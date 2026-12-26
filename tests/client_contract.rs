use std::sync::Arc;

use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::State,
    http::{HeaderMap, Request, StatusCode},
    response::IntoResponse,
    routing::any,
};
use serde_json::{Value, json};
use somaris::client::{
    CalibrationAction, ClientOptions, RemoteAction, RemoteApiClient, RemoteBatchAction,
    validate_device_id,
};
use tokio::sync::Mutex;

type CapturedRequest = (String, String, HeaderMap, Value);
type Requests = Arc<Mutex<Vec<CapturedRequest>>>;

async fn mock_handler(
    State(requests): State<Requests>,
    request: Request<Body>,
) -> impl IntoResponse {
    let method = request.method().to_string();
    let path = request.uri().path().to_owned();
    let headers = request.headers().clone();
    let bytes = to_bytes(request.into_body(), usize::MAX).await.unwrap();
    let body = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    };
    requests
        .lock()
        .await
        .push((method.clone(), path.clone(), headers.clone(), body));

    if method == "GET"
        && path == "/api/v1/diagnostics"
        && headers
            .get("if-none-match")
            .is_some_and(|value| value == "\"v1\"")
    {
        return axum::http::Response::builder()
            .status(StatusCode::NOT_MODIFIED)
            .header("etag", "\"v1\"")
            .body(Body::empty())
            .unwrap();
    }

    if method == "DELETE" {
        return (StatusCode::NO_CONTENT, Body::empty()).into_response();
    }
    let response = if path == "/api/v1/diagnostics" {
        json!({"data": {"scanner_status": "scanning", "soma_advertisements_seen": 5}})
    } else {
        json!({"ok": true})
    };
    if path == "/api/v1/diagnostics" {
        axum::http::Response::builder()
            .status(StatusCode::OK)
            .header("etag", "\"v1\"")
            .header("content-type", "application/json")
            .body(Body::from(response.to_string()))
            .unwrap()
    } else {
        Json(response).into_response()
    }
}

fn mock_router(requests: Requests) -> Router {
    Router::new()
        .fallback(any(mock_handler))
        .with_state(requests)
}

#[test]
fn client_uses_a_finite_timeout_and_validates_tls_by_default() {
    let client = RemoteApiClient::new("https://example.invalid/api").unwrap();
    assert_eq!(client.options().timeout.as_secs(), 30);
    assert!(client.options().reject_unauthorized);

    let options = ClientOptions {
        timeout: std::time::Duration::from_secs(7),
        reject_unauthorized: false,
    };
    let configured = RemoteApiClient::with_options("http://127.0.0.1:8080", options).unwrap();
    assert_eq!(configured.options(), options);
}

#[tokio::test]
async fn telemetry_client_uses_documented_v1_paths() {
    let requests: Requests = Arc::default();
    let client = test_client(requests.clone()).await;
    client.get_device_status("Device A").await.unwrap();
    client.get_device_list().await.unwrap();
    let diagnostics = client.get_diagnostics().await.unwrap();
    assert_eq!(diagnostics["data"]["scanner_status"], "scanning");

    let requests = requests.lock().await;
    assert_eq!(requests[0].0, "GET");
    assert_eq!(requests[0].1, "/api/v1/devices/Device%20A");
    assert_eq!(requests[1].1, "/api/v1/devices");
    assert_eq!(requests[2].1, "/api/v1/diagnostics");
}

#[tokio::test]
async fn telemetry_client_revalidates_cached_etag_responses() {
    let requests: Requests = Arc::default();
    let client = test_client(requests.clone()).await;
    let first = client.get_diagnostics().await.unwrap();
    let second = client.get_diagnostics().await.unwrap();
    assert_eq!(first, second);

    let requests = requests.lock().await;
    assert_eq!(requests.len(), 2);
    assert!(requests[0].2.get("if-none-match").is_none());
    assert_eq!(requests[1].2.get("if-none-match").unwrap(), "\"v1\"");
}

#[tokio::test]
async fn control_client_posts_only_fixed_actions_with_idempotency_key() {
    let requests: Requests = Arc::default();
    let client = test_client(requests.clone()).await;
    client
        .submit_command("managed A", RemoteAction::Open, "open-1")
        .await
        .unwrap();
    client.submit_toggle("managed A", "toggle-1").await.unwrap();
    client.get_command("cmd-123").await.unwrap();

    let requests = requests.lock().await;
    assert_eq!(requests[0].0, "POST");
    assert_eq!(
        requests[0].1,
        "/api/control/v1/devices/managed%20A/commands"
    );
    assert_eq!(requests[0].2.get("idempotency-key").unwrap(), "open-1");
    assert_eq!(requests[0].3, json!({"action": "open"}));
    assert_eq!(requests[1].0, "POST");
    assert_eq!(requests[1].1, "/api/control/v1/devices/managed%20A/toggle");
    assert_eq!(requests[1].2.get("idempotency-key").unwrap(), "toggle-1");
    assert_eq!(requests[2].0, "GET");
    assert_eq!(requests[2].1, "/api/control/v1/commands/cmd-123");
}

#[tokio::test]
async fn client_lists_registered_drivers_and_enrolls_an_integration_device() {
    let requests: Requests = Arc::default();
    let client = test_client(requests.clone()).await;
    client.get_blind_drivers().await.unwrap();
    client
        .enroll_integration_device(
            "shelly_cover",
            &json!({
                "base_url": "http://192.168.1.20",
                "component_id": 0
            }),
            "Office Shade",
            Some("Office"),
        )
        .await
        .unwrap();

    let requests = requests.lock().await;
    assert_eq!(requests[0].0, "GET");
    assert_eq!(requests[0].1, "/api/control/v1/drivers");
    assert_eq!(requests[1].0, "POST");
    assert_eq!(requests[1].1, "/api/control/v1/devices");
    assert_eq!(
        requests[1].3,
        json!({
            "driver_id": "shelly_cover",
            "driver_config": {
                "base_url": "http://192.168.1.20",
                "component_id": 0
            },
            "label": "Office Shade",
            "room": "Office"
        })
    );
}

#[tokio::test]
async fn control_client_sets_validated_closed_percent_targets() {
    let requests: Requests = Arc::default();
    let client = test_client(requests.clone()).await;
    client
        .submit_position("managed A", 50, "position-1")
        .await
        .unwrap();
    assert!(
        client
            .submit_position("managed A", 101, "position-invalid")
            .await
            .is_err()
    );

    let requests = requests.lock().await;
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].0, "POST");
    assert_eq!(
        requests[0].1,
        "/api/control/v1/devices/managed%20A/commands"
    );
    assert_eq!(requests[0].2.get("idempotency-key").unwrap(), "position-1");
    assert_eq!(
        requests[0].3,
        json!({"action": "set_position", "position_closed_percent": 50})
    );
}

#[tokio::test]
async fn control_client_sets_motor_speed_and_uses_fixed_calibration_actions() {
    let requests: Requests = Arc::default();
    let client = test_client(requests.clone()).await;
    client
        .submit_motor_speed("managed A", 37, "speed-1")
        .await
        .unwrap();
    client
        .submit_motor_speed("managed A", 0, "speed-zero")
        .await
        .unwrap();
    assert!(
        client
            .submit_motor_speed("managed A", 101, "speed-invalid")
            .await
            .is_err()
    );
    client
        .submit_calibration_action("managed A", CalibrationAction::Start, "cal-start")
        .await
        .unwrap();
    client
        .submit_calibration_action("managed A", CalibrationAction::NudgeOpen, "cal-nudge-open")
        .await
        .unwrap();

    let requests = requests.lock().await;
    assert_eq!(requests.len(), 4);
    assert_eq!(
        requests[0].3,
        json!({"action": "set_motor_speed", "motor_speed_percent": 37})
    );
    assert_eq!(
        requests[1].3,
        json!({"action": "set_motor_speed", "motor_speed_percent": 0})
    );
    assert_eq!(requests[2].3, json!({"action": "calibration_start"}));
    assert_eq!(requests[3].3, json!({"action": "calibration_nudge_open"}));
}

#[tokio::test]
async fn enrollment_client_matches_control_api_and_handles_no_content_removal() {
    let requests: Requests = Arc::default();
    let client = test_client(requests.clone()).await;
    client.get_managed_devices().await.unwrap();
    client
        .enroll_device("observed-1", "Bedroom Right")
        .await
        .unwrap();
    client.remove_enrollment("managed-1").await.unwrap();

    let requests = requests.lock().await;
    assert_eq!(requests[0].0, "GET");
    assert_eq!(requests[0].1, "/api/control/v1/devices");
    assert_eq!(requests[1].0, "POST");
    assert_eq!(requests[1].1, "/api/control/v1/devices");
    assert_eq!(
        requests[1].3,
        json!({"observed_device_id": "observed-1", "label": "Bedroom Right"})
    );
    assert_eq!(requests[2].0, "DELETE");
    assert_eq!(requests[2].1, "/api/control/v1/devices/managed-1");
}

#[tokio::test]
async fn client_covers_room_lifecycle_and_selected_batch_targets() {
    let requests: Requests = Arc::default();
    let client = test_client(requests.clone()).await;
    client.get_rooms().await.unwrap();
    client
        .enroll_device_in_room("observed-1", "Main Window", Some("Living Room"))
        .await
        .unwrap();
    client
        .update_device_room("managed-1", Some("Study"))
        .await
        .unwrap();
    client.rename_room("Living Room", "Lounge").await.unwrap();
    client.remove_room("Lounge").await.unwrap();
    let selected_targets = vec!["managed-1".to_owned(), "managed-2".to_owned()];
    client
        .submit_batch(
            RemoteBatchAction::Close,
            Some(&selected_targets),
            "room-close",
        )
        .await
        .unwrap();

    let requests = requests.lock().await;
    assert_eq!(requests[0].0, "GET");
    assert_eq!(requests[0].1, "/api/control/v1/rooms");
    assert_eq!(requests[1].3["room"], "Living Room");
    assert_eq!(requests[2].0, "PATCH");
    assert_eq!(requests[2].3, json!({"room":"Study"}));
    assert_eq!(requests[3].1, "/api/control/v1/rooms/Living%20Room");
    assert_eq!(requests[4].0, "DELETE");
    assert_eq!(requests[5].0, "POST");
    assert_eq!(requests[5].3["action"], "close");
    assert_eq!(requests[5].3["targets"], json!(["managed-1", "managed-2"]));
    assert_eq!(requests[5].2["idempotency-key"], "room-close");
}

#[tokio::test]
async fn client_submits_confirmation_safe_room_batch_snapshots() {
    let requests: Requests = Arc::default();
    let client = test_client(requests.clone()).await;
    let targets = vec!["managed-1".to_owned(), "managed-2".to_owned()];
    let ready = vec!["managed-1".to_owned()];
    client
        .submit_batch_in_scope(
            RemoteBatchAction::Open,
            Some(&targets),
            Some(&ready),
            Some("room-uuid"),
            "room-open-reviewed",
        )
        .await
        .unwrap();

    let requests = requests.lock().await;
    assert_eq!(requests[0].0, "POST");
    assert_eq!(
        requests[0].3,
        json!({
            "action": "open",
            "targets": ["managed-1", "managed-2"],
            "expected_ready_targets": ["managed-1"],
            "room_id": "room-uuid"
        })
    );
    assert_eq!(requests[0].2["idempotency-key"], "room-open-reviewed");
}

#[tokio::test]
async fn client_reviews_and_submits_explicit_position_batches() {
    let requests: Requests = Arc::default();
    let client = test_client(requests.clone()).await;
    let positions = std::collections::BTreeMap::from([
        ("managed-1".to_owned(), 25),
        ("managed-2".to_owned(), 75),
    ]);
    client.preview_position_batch(&positions).await.unwrap();
    client
        .submit_position_batch(
            &positions,
            &["managed-2".to_owned(), "managed-1".to_owned()],
            "restore-positions",
        )
        .await
        .unwrap();
    assert!(
        client
            .submit_position_batch(&positions, &["other".to_owned()], "bad-scope")
            .await
            .is_err()
    );
    let requests = requests.lock().await;
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[0].1, "/api/control/v1/batches/preview");
    assert_eq!(requests[0].3["action"], "set_position");
    assert_eq!(requests[0].3["positions_closed_percent"], json!(positions));
    assert_eq!(requests[1].3["targets"], json!(["managed-1", "managed-2"]));
    assert_eq!(
        requests[1].3["expected_ready_targets"],
        json!(["managed-1", "managed-2"])
    );
    assert_eq!(requests[1].2["idempotency-key"], "restore-positions");
}

#[tokio::test]
async fn client_rejects_unsafe_ids_and_invalid_idempotency_keys_before_sending() {
    for invalid in [
        "", "  ", " edge", "edge ", "a/b", "a\\b", "a?b", "a#b", "a..b",
    ] {
        assert!(validate_device_id(invalid).is_err(), "accepted {invalid:?}");
    }
    for valid in ["blind-1", "zone:west", "Device A"] {
        assert!(validate_device_id(valid).is_ok(), "rejected {valid:?}");
    }

    let requests: Requests = Arc::default();
    let client = test_client(requests.clone()).await;
    assert!(client.get_device_status("bad/id").await.is_err());
    assert!(
        client
            .submit_command("blind-1", RemoteAction::Stop, "")
            .await
            .is_err()
    );
    assert!(
        client
            .submit_toggle("blind-1", &"x".repeat(129))
            .await
            .is_err()
    );
    assert!(requests.lock().await.is_empty());
}

async fn test_client(requests: Requests) -> RemoteApiClient {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, mock_router(requests)).await.unwrap();
    });
    RemoteApiClient::new(&format!("http://{address}")).unwrap()
}
