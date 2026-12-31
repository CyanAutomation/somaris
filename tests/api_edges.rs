use axum::{
    Router,
    body::Body,
    http::{Method, Request, StatusCode, header},
};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use somaris::api::QueueConfig;
use somaris::api::{AppState, router};
use tower::ServiceExt;

async fn request(
    app: &Router,
    method: Method,
    uri: &str,
    headers: &[(&str, &str)],
    body: Option<Value>,
) -> (StatusCode, axum::http::HeaderMap, Option<Value>) {
    let mut builder = Request::builder().method(method).uri(uri);
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    let payload = body.map(|value| value.to_string()).unwrap_or_default();
    if !payload.is_empty() {
        builder = builder.header(header::CONTENT_TYPE, "application/json");
    }
    let response = app
        .clone()
        .oneshot(builder.body(Body::from(payload)).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let value = if bytes.is_empty() {
        None
    } else {
        Some(
            serde_json::from_slice(&bytes)
                .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned())),
        )
    };
    (status, headers, value)
}

async fn enroll_device(app: &Router, label: &str) -> String {
    enroll_device_at(app, label, 0).await
}

async fn enroll_device_at(app: &Router, label: &str, observed_index: usize) -> String {
    let (_, _, devices) = request(app, Method::GET, "/api/v1/devices", &[], None).await;
    let observed_id = devices.unwrap()["data"][observed_index]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let (status, _, enrollment) = request(
        app,
        Method::POST,
        "/api/control/v1/devices",
        &[],
        Some(json!({"observed_device_id": observed_id, "label": label})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    enrollment.unwrap()["data"]["id"]
        .as_str()
        .unwrap()
        .to_owned()
}

async fn wait_for_command(app: &Router, command_id: &str) -> Value {
    for _ in 0..500 {
        let (_, _, body) = request(
            app,
            Method::GET,
            &format!("/api/control/v1/commands/{command_id}"),
            &[],
            None,
        )
        .await;
        let command = body.unwrap()["data"].clone();
        if !matches!(command["status"].as_str(), Some("queued" | "connecting")) {
            return command;
        }
        tokio::time::sleep(std::time::Duration::from_millis(1)).await;
    }
    panic!("command did not reach a terminal state");
}

async fn wait_for_batch(app: &Router, batch_id: &str) -> Value {
    for _ in 0..500 {
        let (_, _, body) = request(
            app,
            Method::GET,
            &format!("/api/control/v1/batches/{batch_id}"),
            &[],
            None,
        )
        .await;
        let batch = body.unwrap()["data"].clone();
        if !matches!(batch["status"].as_str(), Some("queued" | "running")) {
            return batch;
        }
        tokio::time::sleep(std::time::Duration::from_millis(1)).await;
    }
    panic!("batch did not reach a terminal state");
}

#[tokio::test]
async fn simulator_retries_one_confirmed_prewrite_failure() {
    let app = router(AppState::new());
    let managed_id = enroll_device(&app, "Test window").await;
    let (status, _, _) = request(
        &app,
        Method::PUT,
        "/api/dev/simulator/scenario",
        &[],
        Some(json!({"scenario": "pre_write_failure"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, _, command) = request(
        &app,
        Method::POST,
        &format!("/api/control/v1/devices/{managed_id}/commands"),
        &[("idempotency-key", "prewrite-1")],
        Some(json!({"action": "open"})),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let id = command.unwrap()["data"]["id"].as_str().unwrap().to_owned();
    let command = wait_for_command(&app, &id).await;
    assert_eq!(command["status"], "write_acknowledged");
    assert_eq!(command["write_state"], "acknowledged");
    assert_eq!(command["retryable"], false);
    assert_eq!(command["attempt"], 2);
    assert_eq!(command["attempts"].as_array().unwrap().len(), 2);
    assert_eq!(
        command["attempts"][0]["failure_cause"],
        "connection_aborted_by_local"
    );
    assert!(command["attempts"][0]["phase_timings"]["connect_ms"].is_number());
    assert!(command["attempts"][0]["phase_timings"]["gatt_write_ms"].is_null());
    assert_eq!(command["attempts"][0]["write_state"], "not_sent");
    assert_eq!(command["attempts"][1]["write_state"], "acknowledged");
}

#[tokio::test]
async fn room_presentation_api_sets_and_clears_an_icon_without_changing_the_room_name() {
    let app = router(AppState::new());
    let (status, _, created) = request(
        &app,
        Method::POST,
        "/api/control/v1/rooms",
        &[],
        Some(json!({"name":"Bedroom"})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let room_id = created.unwrap()["data"]["id"].as_str().unwrap().to_owned();

    let (status, _, updated) = request(
        &app,
        Method::PUT,
        &format!("/api/control/v1/rooms/{room_id}/presentation"),
        &[],
        Some(json!({"display_order":4,"icon":"bedroom","color":"green"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let updated = updated.unwrap()["data"].clone();
    assert_eq!(updated["id"], room_id);
    assert_eq!(updated["name"], "Bedroom");
    assert_eq!(updated["presentation"]["display_order"], 4);
    assert_eq!(updated["presentation"]["icon"], "bedroom");
    assert_eq!(updated["presentation"]["color"], "green");

    let (status, _, cleared) = request(
        &app,
        Method::PUT,
        &format!("/api/control/v1/rooms/{room_id}/presentation"),
        &[],
        Some(json!({"icon":null})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let cleared = cleared.unwrap()["data"].clone();
    assert_eq!(cleared["name"], "Bedroom");
    assert!(cleared["presentation"].get("icon").is_none());
    assert_eq!(cleared["presentation"]["display_order"], 4);
    assert_eq!(cleared["presentation"]["color"], "green");

    let (status, _, order_cleared) = request(
        &app,
        Method::PUT,
        &format!("/api/control/v1/rooms/{room_id}/presentation"),
        &[],
        Some(json!({"display_order":null})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        order_cleared.unwrap()["data"]["presentation"]
            .get("display_order")
            .is_none()
    );
}

#[tokio::test]
async fn simulator_write_error_is_uncertain_and_not_retryable() {
    let app = router(AppState::new());
    let managed_id = enroll_device(&app, "Test window").await;
    let (status, _, _) = request(
        &app,
        Method::PUT,
        "/api/dev/simulator/scenario",
        &[],
        Some(json!({"scenario": "gatt_write_error"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _, command) = request(
        &app,
        Method::POST,
        &format!("/api/control/v1/devices/{managed_id}/commands"),
        &[("idempotency-key", "write-error-1")],
        Some(json!({"action": "close"})),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let id = command.unwrap()["data"]["id"].as_str().unwrap().to_owned();
    let command = wait_for_command(&app, &id).await;
    assert_eq!(command["status"], "write_failed");
    assert_eq!(command["write_state"], "possibly_sent");
    assert_eq!(command["retryable"], false);
    assert_eq!(command["attempt"], 1);
}

#[tokio::test]
async fn toggle_uses_observed_closed_percent_and_returns_its_basis() {
    let app = router(AppState::new());
    let managed_id = enroll_device(&app, "Test window").await;
    let (status, _, toggle) = request(
        &app,
        Method::POST,
        &format!("/api/control/v1/devices/{managed_id}/toggle"),
        &[("idempotency-key", "toggle-1")],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let toggle = toggle.unwrap()["data"].clone();
    assert_eq!(toggle["action"], "open");
    assert_eq!(toggle["toggle_basis"], "observed_target");
    assert_eq!(toggle["toggle_position"]["target_closed_percent"], 100);
    let id = toggle["id"].as_str().unwrap().to_owned();
    let _ = wait_for_command(&app, &id).await;

    let (status, _, toggle) = request(
        &app,
        Method::POST,
        &format!("/api/control/v1/devices/{managed_id}/toggle"),
        &[("idempotency-key", "toggle-2")],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let toggle = toggle.unwrap()["data"].clone();
    assert_eq!(toggle["action"], "open");
    assert_eq!(toggle["toggle_basis"], "observed_target");
    assert_eq!(toggle["toggle_position"]["target_closed_percent"], 100);
}

#[tokio::test]
async fn batches_are_idempotent_and_report_child_command_results() {
    let app = router(AppState::new());
    let _managed_id = enroll_device(&app, "Test window").await;
    let (status, _, batch) = request(
        &app,
        Method::POST,
        "/api/control/v1/batches",
        &[("idempotency-key", "batch-close-1")],
        Some(json!({"action": "close"})),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let batch_id = batch.unwrap()["data"]["id"].as_str().unwrap().to_owned();
    let final_batch = wait_for_batch(&app, &batch_id).await;
    assert_eq!(final_batch["status"], "completed");
    assert_eq!(final_batch["acknowledged_count"], 1);
    assert_eq!(
        final_batch["targets"][0]["command"]["status"],
        "write_acknowledged"
    );

    let (status, _, repeated) = request(
        &app,
        Method::POST,
        "/api/control/v1/batches",
        &[("idempotency-key", "batch-close-1")],
        Some(json!({"action": "close"})),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(repeated.unwrap()["data"]["id"], batch_id);

    let (status, _, _) = request(
        &app,
        Method::POST,
        "/api/control/v1/batches",
        &[("idempotency-key", "batch-close-1")],
        Some(json!({"action": "open"})),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
}

#[tokio::test]
async fn device_status_and_command_history_are_available_individually() {
    let app = router(AppState::new());
    let id = enroll_device(&app, "Window").await;
    let (status, _, device) = request(
        &app,
        Method::GET,
        &format!("/api/control/v1/devices/{id}"),
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(device.unwrap()["data"]["enrollment"]["id"], id);
    let (status, _, command) = request(
        &app,
        Method::POST,
        &format!("/api/control/v1/devices/{id}/commands"),
        &[("idempotency-key", "history-open")],
        Some(json!({"action":"open"})),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let command_id = command.unwrap()["data"]["id"].clone();
    let (status, _, history) = request(
        &app,
        Method::GET,
        &format!("/api/control/v1/devices/{id}/commands"),
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(history.unwrap()["data"][0]["id"], command_id);
}

#[tokio::test]
async fn batch_preview_and_submission_agree_on_fresh_endpoint_positions() {
    let app = router(AppState::new());
    let id = enroll_device(&app, "Window").await;
    let (status, _, preview) = request(
        &app,
        Method::POST,
        "/api/control/v1/batches/preview",
        &[],
        Some(json!({"action": "close"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let preview = preview.unwrap();
    assert_eq!(preview["data"]["targets"], json!([id.clone()]));
    assert_eq!(preview["data"]["ready_targets"], json!([]));
    assert_eq!(preview["data"]["skipped"][0]["reason"], "already_closed");

    let (status, _, preview) = request(
        &app,
        Method::POST,
        "/api/control/v1/batches/preview",
        &[],
        Some(json!({"action": "open"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let preview = preview.unwrap();
    assert_eq!(preview["data"]["ready_targets"], json!([id.clone()]));
    let (status, _, _) = request(
        &app,
        Method::POST,
        "/api/control/v1/batches",
        &[("idempotency-key", "preview-open")],
        Some(json!({"action": "open", "targets": [id.clone()], "expected_ready_targets": [id]})),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
}

#[tokio::test]
async fn position_batch_reviews_explicit_targets_and_replays_only_the_same_positions() {
    let app = router(AppState::new());
    let first = enroll_device(&app, "First").await;
    let second = enroll_device_at(&app, "Second", 1).await;
    let positions = json!({(first.clone()): 25, (second.clone()): 75});
    let (status, _, preview) = request(
        &app,
        Method::POST,
        "/api/control/v1/batches/preview",
        &[],
        Some(json!({"action":"set_position", "positions_closed_percent":positions})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let preview = preview.unwrap();
    let targets = preview["data"]["targets"].clone();
    let ready = preview["data"]["ready_targets"].clone();
    assert_eq!(ready.as_array().unwrap().len(), 2);
    let body = json!({"action":"set_position", "targets":targets,
        "expected_ready_targets":ready, "positions_closed_percent":positions});
    let (status, _, batch) = request(
        &app,
        Method::POST,
        "/api/control/v1/batches",
        &[("idempotency-key", "restore-positions")],
        Some(body.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let batch = batch.unwrap();
    assert_eq!(batch["data"]["positions_closed_percent"], positions);
    for target in batch["data"]["targets"].as_array().unwrap() {
        let id = target["managed_device_id"].as_str().unwrap();
        assert_eq!(target["command"]["target_closed_percent"], positions[id]);
    }
    let (status, _, replay) = request(
        &app,
        Method::POST,
        "/api/control/v1/batches",
        &[("idempotency-key", "restore-positions")],
        Some(body.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(replay.unwrap()["data"]["id"], batch["data"]["id"]);
    let mut changed = body;
    changed["positions_closed_percent"][first.as_str()] = json!(50);
    let (status, _, _) = request(
        &app,
        Method::POST,
        "/api/control/v1/batches",
        &[("idempotency-key", "restore-positions")],
        Some(changed),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, _, _) = request(
        &app,
        Method::POST,
        "/api/control/v1/batches/preview",
        &[],
        Some(json!({"action":"set_position", "positions_closed_percent":{(first):101}})),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn scoped_room_batch_rejects_membership_changes_after_confirmation() {
    let app = router(AppState::new());
    let first = enroll_device(&app, "Office blind one").await;
    let second = enroll_device_at(&app, "Office blind two", 1).await;
    let (status, _, room) = request(
        &app,
        Method::POST,
        "/api/control/v1/rooms",
        &[],
        Some(json!({"name": "Office"})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let room_id = room.unwrap()["data"]["id"].as_str().unwrap().to_owned();
    for managed_id in [&first, &second] {
        let (status, _, _) = request(
            &app,
            Method::PATCH,
            &format!("/api/control/v1/devices/{managed_id}"),
            &[],
            Some(json!({"room_id": room_id.clone()})),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
    }
    let snapshot = json!({
        "action": "open",
        "room_id": room_id.clone(),
        "targets": [first.clone(), second.clone()],
        "expected_ready_targets": [first.clone(), second.clone()]
    });
    let stale_readiness = json!({
        "action": "open",
        "room_id": room_id.clone(),
        "targets": [first.clone(), second.clone()],
        "expected_ready_targets": [first.clone()]
    });
    let (status, _, changed) = request(
        &app,
        Method::POST,
        "/api/control/v1/batches",
        &[("idempotency-key", "office-batch-stale-readiness")],
        Some(stale_readiness),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(changed.unwrap()["error"]["code"], "batch_scope_changed");

    let (status, _, batch) = request(
        &app,
        Method::POST,
        "/api/control/v1/batches",
        &[("idempotency-key", "office-batch-1")],
        Some(snapshot.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(batch.unwrap()["data"]["room_id"], room_id);

    let (status, _, _) = request(
        &app,
        Method::PATCH,
        &format!("/api/control/v1/devices/{second}"),
        &[],
        Some(json!({"room_id": null})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _, changed) = request(
        &app,
        Method::POST,
        "/api/control/v1/batches",
        &[("idempotency-key", "office-batch-2")],
        Some(snapshot),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(changed.unwrap()["error"]["code"], "batch_scope_changed");
}

#[tokio::test]
async fn history_can_be_enabled_and_paged_from_a_persistent_file() {
    let directory = tempfile::tempdir().unwrap();
    let history_path = directory.path().join("history.jsonl");
    let mut app = router(AppState::with_history_path(&history_path));

    let (status, _, first_page) = request(
        &app,
        Method::GET,
        "/api/v1/history?after=0&limit=10",
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first_page.unwrap()["data"], json!([]));

    let (status, _, _) = request(
        &app,
        Method::POST,
        "/api/dev/simulator/reset",
        &[],
        Some(json!({"position_closed_percent": 0})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(history_path.exists());

    use std::io::Write;
    std::fs::OpenOptions::new()
        .append(true)
        .open(&history_path)
        .unwrap()
        .write_all(b"{\"partial\"")
        .unwrap();
    app = router(AppState::with_history_path(&history_path));

    for position in [20, 40] {
        let (status, _, _) = request(
            &app,
            Method::POST,
            "/api/dev/simulator/reset",
            &[],
            Some(json!({"position_closed_percent": position})),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
    }

    let (status, _, page) = request(
        &app,
        Method::GET,
        "/api/v1/history?after=0&limit=1",
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let page = page.unwrap();
    assert_eq!(page["data"][0]["position"]["current_closed_percent"], 0);
    assert_eq!(page["meta"]["next_cursor"], 1);
    let saved_lines = std::fs::read_to_string(&history_path).unwrap();
    let records: Vec<Value> = saved_lines
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(records.len(), 4);
    assert!(
        records
            .iter()
            .any(|record| record["device_id"] == "simulator-1")
    );
    assert!(
        records
            .iter()
            .any(|record| record["device_id"] == "simulator-2")
    );
}

#[tokio::test]
async fn history_etag_ignores_the_response_generation_timestamp() {
    let directory = tempfile::tempdir().unwrap();
    let history_path = directory.path().join("history.jsonl");
    let app = router(AppState::with_history_path(&history_path));
    let (status, headers, _) = request(
        &app,
        Method::GET,
        "/api/v1/history?after=0&limit=10",
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let etag = headers.get(header::ETAG).unwrap().to_str().unwrap();
    let (status, headers, _) = request(
        &app,
        Method::GET,
        "/api/v1/history?after=0&limit=10",
        &[("if-none-match", etag)],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_MODIFIED);
    assert_eq!(
        headers.get(header::CACHE_CONTROL).unwrap(),
        "private, no-cache"
    );
}

#[tokio::test]
async fn filtered_history_does_not_advertise_an_empty_next_page() {
    let directory = tempfile::tempdir().unwrap();
    let history_path = directory.path().join("history.jsonl");
    let app = router(AppState::with_history_path(&history_path));
    let (status, _, _) = request(
        &app,
        Method::POST,
        "/api/dev/simulator/reset",
        &[],
        Some(json!({"position_closed_percent": 0})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, _, page) = request(
        &app,
        Method::GET,
        "/api/v1/history?after=0&limit=1&device_id=not-a-device",
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let page = page.unwrap();
    assert_eq!(page["data"], json!([]));
    assert_eq!(page["meta"]["has_more"], false);
    assert_eq!(page["meta"]["next_cursor"], 0);
}

#[tokio::test]
async fn conditional_get_accepts_weak_form_of_its_etag() {
    let app = router(AppState::new());
    let (status, headers, _) = request(&app, Method::GET, "/api/v1/devices", &[], None).await;
    assert_eq!(status, StatusCode::OK);
    let etag = headers.get(header::ETAG).unwrap().to_str().unwrap();
    assert!(etag.starts_with("W/"));
    let weak_etag = if etag.starts_with("W/") {
        etag.to_owned()
    } else {
        format!("W/{etag}")
    };

    let (status, headers, _) = request(
        &app,
        Method::GET,
        "/api/v1/devices",
        &[("if-none-match", &weak_etag)],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_MODIFIED);
    assert_eq!(
        headers.get(header::CACHE_CONTROL).unwrap(),
        "private, no-cache"
    );
}

#[tokio::test]
async fn mutable_api_gets_have_explicit_cache_policies_and_command_etags() {
    let app = router(AppState::new());
    let (status, headers, _) = request(&app, Method::GET, "/api/v1/health", &[], None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers.get(header::CACHE_CONTROL).unwrap(), "no-store");

    let (status, _, devices) = request(&app, Method::GET, "/api/v1/devices", &[], None).await;
    assert_eq!(status, StatusCode::OK);
    let device_id = devices.unwrap()["data"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let (status, _, enrollment) = request(
        &app,
        Method::POST,
        "/api/control/v1/devices",
        &[],
        Some(json!({"observed_device_id": device_id, "label": "Test"})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let managed_id = enrollment.unwrap()["data"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let (status, _, command) = request(
        &app,
        Method::POST,
        &format!("/api/control/v1/devices/{managed_id}/commands"),
        &[("idempotency-key", "cache-test")],
        Some(json!({"action": "open"})),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let command_id = command.unwrap()["data"]["id"].as_str().unwrap().to_owned();
    let path = format!("/api/control/v1/commands/{command_id}");
    let (status, headers, _) = request(&app, Method::GET, &path, &[], None).await;
    assert_eq!(status, StatusCode::OK);
    let etag = headers.get(header::ETAG).unwrap().to_str().unwrap();
    assert_eq!(
        headers.get(header::CACHE_CONTROL).unwrap(),
        "private, no-cache"
    );
    let (status, headers, _) =
        request(&app, Method::GET, &path, &[("if-none-match", etag)], None).await;
    assert_eq!(status, StatusCode::NOT_MODIFIED);
    assert_eq!(
        headers.get(header::CACHE_CONTROL).unwrap(),
        "private, no-cache"
    );
}

#[tokio::test]
async fn static_api_documents_are_cacheable() {
    let app = router(AppState::new());
    for path in ["/docs", "/openapi.json", "/openapi.yaml"] {
        let (status, headers, _) = request(&app, Method::GET, path, &[], None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            headers.get(header::CACHE_CONTROL).unwrap(),
            "public, max-age=3600"
        );
        let etag = headers.get(header::ETAG).unwrap().to_str().unwrap();
        let (status, headers, _) =
            request(&app, Method::GET, path, &[("if-none-match", etag)], None).await;
        assert_eq!(status, StatusCode::NOT_MODIFIED);
        assert_eq!(
            headers.get(header::CACHE_CONTROL).unwrap(),
            "public, max-age=3600"
        );
    }
}

#[tokio::test]
async fn simulator_profiles_drive_battery_and_wireless_snapshots() {
    let app = router(AppState::new());
    let (status, _, _) = request(
        &app,
        Method::PUT,
        "/api/dev/simulator/scenario",
        &[],
        Some(json!({
            "wireless_profile": "hallway_observed",
            "battery_state": "observed_sample"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, _, simulator) = request(&app, Method::GET, "/api/dev/simulator", &[], None).await;
    assert_eq!(status, StatusCode::OK);
    let simulator = simulator.unwrap()["data"].clone();
    assert_eq!(simulator["wireless_profile"], "hallway_observed");
    assert_eq!(simulator["battery_state"], "observed_sample");
    assert_eq!(simulator["connection_delay_ms"], 80);
    let (status, _, devices) = request(&app, Method::GET, "/api/v1/devices", &[], None).await;
    assert_eq!(status, StatusCode::OK);
    let device = &devices.unwrap()["data"][0];
    assert_eq!(device["battery"]["status"], "observed");
    assert_eq!(device["battery"]["voltage_mv"], 4230);
    assert_eq!(device["battery"]["percent_estimate"], 100);
    assert_eq!(device["battery"]["source"], "simulator");

    let (status, _, reset) = request(
        &app,
        Method::POST,
        "/api/dev/simulator/reset",
        &[],
        Some(json!({"position_closed_percent": 100})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(reset.unwrap()["data"]["scenario"], "normal");
}

#[tokio::test]
async fn simulator_profiles_accept_a_bounded_per_device_rate_and_synthetic_battery_estimate() {
    let app = router(AppState::new());
    let (status, _, response) = request(
        &app,
        Method::PUT,
        "/api/dev/simulators/simulator-1/scenario",
        &[],
        Some(json!({
            "wireless_profile": "agentlab_realistic",
            "scenario": "pre_write_failure",
            "travel_rate_percent_per_second": 3,
            "battery_state": "observed_sample",
            "battery_percent_estimate": 42
        })),
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    let simulator = response.unwrap()["data"].clone();
    assert_eq!(simulator["wireless_profile"], "agentlab_realistic");
    assert_eq!(simulator["scenario"], "pre_write_failure");
    assert_eq!(simulator["travel_rate_percent_per_second"], 3);
    assert_eq!(simulator["battery_percent_estimate"], 42);

    let (status, _, devices) = request(&app, Method::GET, "/api/v1/devices", &[], None).await;
    assert_eq!(status, StatusCode::OK);
    let battery = &devices.unwrap()["data"][0]["battery"];
    assert_eq!(battery["status"], "observed");
    assert_eq!(battery["percent_estimate"], 42);
    assert_eq!(battery["voltage_mv"], serde_json::Value::Null);
    assert_eq!(battery["source"], "simulator");

    let (status, _, simulators) =
        request(&app, Method::GET, "/api/dev/simulators", &[], None).await;
    assert_eq!(status, StatusCode::OK);
    let simulators = simulators.unwrap();
    let second = simulators["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|simulator| simulator["id"] == "simulator-2")
        .unwrap();
    assert_eq!(second["wireless_profile"], "hallway_observed");
    assert_eq!(second["battery_percent_estimate"], 100);
    assert_eq!(second["travel_rate_percent_per_second"], 1);
}

#[tokio::test]
async fn simulator_profile_numeric_fields_are_bounded() {
    let app = router(AppState::new());
    for (body, error_code) in [
        (
            json!({"travel_rate_percent_per_second": 0}),
            "invalid_travel_rate",
        ),
        (
            json!({"travel_rate_percent_per_second": 3.5}),
            "invalid_travel_rate",
        ),
        (
            json!({"travel_rate_percent_per_second": 11}),
            "invalid_travel_rate",
        ),
        (
            json!({"battery_percent_estimate": 42.5}),
            "invalid_battery_estimate",
        ),
        (
            json!({"battery_percent_estimate": 101}),
            "invalid_battery_estimate",
        ),
    ] {
        let (status, _, error) = request(
            &app,
            Method::PUT,
            "/api/dev/simulator/scenario",
            &[],
            Some(body),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(error.unwrap()["error"]["code"], error_code);
    }

    let (status, _, response) = request(
        &app,
        Method::PUT,
        "/api/dev/simulator/scenario",
        &[],
        Some(json!({"battery_percent_estimate": 0})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(response.unwrap()["data"]["battery_percent_estimate"], 0);
}

#[tokio::test]
async fn agentlab_realistic_profile_is_selectable_and_reports_its_baseline_delays() {
    let app = router(AppState::new());
    let (status, _, response) = request(
        &app,
        Method::PUT,
        "/api/dev/simulator/scenario",
        &[],
        Some(json!({"wireless_profile": "agentlab_realistic"})),
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    let simulator = response.unwrap()["data"].clone();
    assert_eq!(simulator["wireless_profile"], "agentlab_realistic");
    assert_eq!(simulator["connection_delay_ms"], 1440);
    assert_eq!(simulator["write_response_delay_ms"], 109);
}

#[tokio::test(start_paused = true)]
async fn agentlab_realistic_simulator_commands_report_transport_phase_timings() {
    let app = router(AppState::new());
    let managed_id = enroll_device(&app, "Agentlab profile window").await;
    let (status, _, _) = request(
        &app,
        Method::PUT,
        "/api/dev/simulator/scenario",
        &[],
        Some(json!({"wireless_profile": "agentlab_realistic"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, _, command) = request(
        &app,
        Method::POST,
        &format!("/api/control/v1/devices/{managed_id}/commands"),
        &[("idempotency-key", "agentlab-profile-open")],
        Some(json!({"action": "open"})),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let id = command.unwrap()["data"]["id"].as_str().unwrap().to_owned();

    for _ in 0..8 {
        tokio::task::yield_now().await;
        tokio::time::advance(std::time::Duration::from_secs(1)).await;
    }
    let command = wait_for_command(&app, &id).await;
    assert_eq!(command["status"], "write_acknowledged");
    assert!(command["attempts"][0]["phase_timings"]["connect_ms"].is_number());
    assert!(command["attempts"][0]["phase_timings"]["gatt_write_ms"].is_number());
}

#[tokio::test]
async fn simulator_reset_restores_position_and_reports_at_target() {
    let app = router(AppState::new());
    let (status, _, reset) = request(
        &app,
        Method::POST,
        "/api/dev/simulator/reset",
        &[],
        Some(json!({"position_closed_percent": 35})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let reset = reset.unwrap()["data"].clone();
    assert_eq!(reset["current_closed_percent"], 35);
    assert_eq!(reset["target_closed_percent"], 35);

    let (status, _, devices) = request(&app, Method::GET, "/api/v1/devices", &[], None).await;
    assert_eq!(status, StatusCode::OK);
    let device = &devices.unwrap()["data"][0];
    assert_eq!(device["position"]["current_closed_percent"], 35);
    assert_eq!(device["position"]["target_closed_percent"], 35);
}

#[tokio::test]
async fn invalid_simulator_values_are_rejected_with_json_errors() {
    let app = router(AppState::new());
    let (status, _, body) = request(
        &app,
        Method::PUT,
        "/api/dev/simulator/scenario",
        &[],
        Some(json!({"wireless_profile": "impossible"})),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body.unwrap()["error"]["code"], "invalid_request_body");

    let (status, _, body) = request(
        &app,
        Method::POST,
        "/api/dev/simulator/reset",
        &[],
        Some(json!({"position_closed_percent": 101})),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body.unwrap()["error"]["code"], "invalid_position");
}

#[tokio::test]
async fn openapi_yaml_matches_the_json_api_contract() {
    let app = router(AppState::new());
    let (status, headers, body) = request(&app, Method::GET, "/openapi.yaml", &[], None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("yaml")
    );
    let yaml: serde_yaml::Value = serde_yaml::from_str(body.unwrap().as_str().unwrap()).unwrap();
    let yaml: Value = serde_json::to_value(yaml).unwrap();
    let (_, _, json_contract) = request(&app, Method::GET, "/openapi.json", &[], None).await;
    let json_contract = json_contract.unwrap();
    assert_eq!(yaml["info"]["title"], "Somaris API");
    assert_eq!(yaml["paths"], json_contract["paths"]);
    assert_eq!(yaml, json_contract);
}

#[tokio::test]
async fn api_docs_page_serves_html_with_json_and_yaml_contract_links() {
    let app = router(AppState::new());
    let (status, headers, body) = request(&app, Method::GET, "/docs", &[], None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("text/html")
    );
    let html = body.unwrap().as_str().unwrap().to_owned();
    assert!(html.contains("OpenAPI reference"));
    assert!(html.contains("/openapi.json"));
    assert!(html.contains("/openapi.yaml"));
    assert!(html.contains("<script type=\"module\" src=\"/ui/api-docs.mjs\"></script>"));
}

#[tokio::test]
async fn cors_preflight_requires_an_explicit_allowed_origin() {
    let app = router(
        AppState::new()
            .with_allowed_origins(["https://console.example"])
            .unwrap(),
    );
    let (status, headers, _) = request(
        &app,
        Method::OPTIONS,
        "/api/control/v1/devices/probe",
        &[
            ("origin", "https://console.example"),
            ("access-control-request-method", "PATCH"),
        ],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(
        headers
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .unwrap()
            .to_str()
            .unwrap(),
        "https://console.example"
    );
    assert!(
        headers
            .get(header::ACCESS_CONTROL_ALLOW_METHODS)
            .unwrap()
            .to_str()
            .unwrap()
            .split(',')
            .any(|method| method.trim() == "PATCH")
    );

    let (status, headers, _) = request(
        &app,
        Method::OPTIONS,
        "/api/v1/devices",
        &[
            ("origin", "https://unlisted.example"),
            ("access-control-request-method", "GET"),
        ],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(headers.get(header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none());
}

#[tokio::test]
async fn queue_limits_match_documented_defaults_and_can_be_configured() {
    let default_app = router(AppState::new());
    let (status, _, body) = request(
        &default_app,
        Method::GET,
        "/api/control/v1/queue",
        &[],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let queue = body.unwrap()["data"].clone();
    assert_eq!(queue["max_outstanding_commands"], 1000);
    assert_eq!(queue["max_queued_per_device"], 32);
    assert_eq!(queue["adapter_concurrency"], 1);
    assert_eq!(queue["adapter_scan_window_ms"], 1000);
    assert_eq!(queue["command_execution_timeout_seconds"], 45);
    let environment_template = include_str!("../.env.example")
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(|line| {
            line.split_once('=')
                .expect("environment entries use KEY=VALUE")
                .0
        })
        .collect::<Vec<_>>();
    assert!(environment_template.iter().all(|key| matches!(
        *key,
        "SOMARIS_HOST_IP" | "SOMARIS_HOST_PORT" | "SOMARIS_DBUS_DIR"
    )));
    assert!(environment_template.contains(&"SOMARIS_HOST_IP"));
    assert!(environment_template.contains(&"SOMARIS_HOST_PORT"));

    let compose = include_str!("../docker-compose.yaml");
    assert!(compose.contains("environment:\n      SOMARIS_HOST_IP: ${SOMARIS_HOST_IP:-127.0.0.1}"));
    assert!(compose.contains("${SOMARIS_HOST_IP:-127.0.0.1}:${SOMARIS_HOST_PORT:-8080}"));
    assert!(compose.contains("- path: .env\n        required: false"));

    let configured_app = router(
        AppState::new()
            .with_queue_config(QueueConfig {
                max_outstanding_commands: 7,
                max_queued_per_device: 3,
                adapter_concurrency: 2,
                adapter_scan_window_ms: 250,
                queue_wait_timeout_seconds: 90,
            })
            .unwrap(),
    );
    let (_, _, body) = request(
        &configured_app,
        Method::GET,
        "/api/control/v1/queue",
        &[],
        None,
    )
    .await;
    let queue = body.unwrap()["data"].clone();
    assert_eq!(queue["max_outstanding_commands"], 7);
    assert_eq!(queue["max_queued_per_device"], 3);
    assert_eq!(queue["adapter_concurrency"], 2);
    assert_eq!(queue["adapter_scan_window_ms"], 250);
}

#[tokio::test]
async fn settings_reports_effective_defaults_and_source_metadata() {
    let app = router(AppState::new());
    let (status, _, body) = request(&app, Method::GET, "/api/control/v1/settings", &[], None).await;

    assert_eq!(status, StatusCode::OK);
    let settings = body.unwrap()["data"].clone();
    assert_eq!(settings["values"]["simulator_enabled"]["value"], true);
    assert_eq!(settings["values"]["simulator_enabled"]["source"], "default");
    assert_eq!(settings["values"]["simulator_enabled"]["locked"], false);
    assert_eq!(settings["values"]["history_api_enabled"]["value"], false);
    assert_eq!(settings["values"]["log_level"]["value"], "info");
    assert_eq!(settings["values"]["queue_max_outstanding"]["value"], 1000);
    assert_eq!(
        settings["values"]["adapter_concurrency"]["requires_restart"],
        true
    );
    assert_eq!(settings["pending_restart"], serde_json::json!([]));
}

#[tokio::test]
async fn settings_mutations_require_same_origin_admin_authentication() {
    let app = router(AppState::new());
    let headers = [("origin", "http://somaris.test"), ("host", "somaris.test")];
    for (method, path, body) in [
        (
            Method::PUT,
            "/api/control/v1/settings",
            Some(json!({"simulator_enabled": false})),
        ),
        (
            Method::POST,
            "/api/control/v1/settings/reset",
            Some(json!({})),
        ),
    ] {
        let (status, _, body) = request(&app, method, path, &headers, body).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body.unwrap()["error"]["code"], "admin_auth_required");
    }
}

#[test]
fn adapter_scan_window_must_stay_within_bounded_limits() {
    for invalid_window in [99, 10_001] {
        assert!(
            AppState::new()
                .with_queue_config(QueueConfig {
                    adapter_scan_window_ms: invalid_window,
                    ..QueueConfig::default()
                })
                .is_err()
        );
    }
}
