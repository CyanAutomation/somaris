use std::{
    path::PathBuf,
    sync::{
        Arc, RwLock,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use axum::{
    Json,
    extract::{OriginalUri, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::{
    config_sync::{
        ConfigHttpTransport, ConfigSyncApplyIntent, ConfigSyncApproval, ConfigSyncError,
        ConfigSyncFetchFailure, ConfigSyncState, ConfigSyncStatus, FetchedConfiguration,
        RawConfigSource, ReqwestConfigTransport, SyncWriteScope, analyze_managed_projection,
        fetch_configuration_detailed, managed_projection, managed_projection_as_config,
        managed_projection_values_equal, preserve_omitted_projection_values,
    },
    portable_config::PortableConfig,
    rooms::Room,
};
use tokio::sync::{Mutex, watch};

use super::{
    AppState, PortableImportService, envelope, error_response, if_match_satisfies,
    is_admin_authenticated, request_headers_have_same_origin, settings_etag,
};

#[derive(Clone)]
pub(super) struct ConfigSyncRuntime {
    inner: Arc<ConfigSyncRuntimeInner>,
}

struct ConfigSyncRuntimeInner {
    path: Option<PathBuf>,
    state: Mutex<ConfigSyncState>,
    load_error: Option<ConfigSyncError>,
    transport: RwLock<Option<Arc<dyn ConfigHttpTransport>>>,
    wake: watch::Sender<u64>,
    check_requested: std::sync::atomic::AtomicU64,
    check_handled: std::sync::atomic::AtomicU64,
    check_running: AtomicBool,
    worker_started: AtomicBool,
    management_revision: std::sync::atomic::AtomicU64,
    policy_enabled: AtomicBool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ConfigSyncRuntimeError {
    Unavailable,
    Stale,
    Storage,
    InvalidState,
}

impl ConfigSyncRuntime {
    pub(super) fn new(path: Option<PathBuf>) -> Self {
        let (state, load_error) = match path.as_deref() {
            Some(path) => match ConfigSyncState::load(path) {
                Ok(state) => (state, None),
                Err(error) => (ConfigSyncState::default(), Some(error)),
            },
            None => (ConfigSyncState::default(), None),
        };
        let transport = path.as_ref().and_then(|_| {
            ReqwestConfigTransport::new()
                .ok()
                .map(|transport| Arc::new(transport) as Arc<dyn ConfigHttpTransport>)
        });
        let (wake, _) = watch::channel(state.management_revision);
        let management_revision = state.management_revision;
        let policy_enabled = state.policy.enabled;
        Self {
            inner: Arc::new(ConfigSyncRuntimeInner {
                path,
                state: Mutex::new(state),
                load_error,
                transport: RwLock::new(transport),
                wake,
                check_requested: std::sync::atomic::AtomicU64::new(0),
                check_handled: std::sync::atomic::AtomicU64::new(0),
                check_running: AtomicBool::new(false),
                worker_started: AtomicBool::new(false),
                management_revision: std::sync::atomic::AtomicU64::new(management_revision),
                policy_enabled: AtomicBool::new(policy_enabled),
            }),
        }
    }

    pub(super) fn has_persistent_storage(&self) -> bool {
        self.inner.path.is_some() && self.inner.load_error.is_none()
    }

    pub(super) fn management_revision(&self) -> u64 {
        self.inner.management_revision.load(Ordering::Acquire)
    }

    pub(super) fn policy_enabled(&self) -> bool {
        self.inner.policy_enabled.load(Ordering::Acquire)
    }

    pub(super) fn notify_configuration_changed(&self) {
        self.notify_configuration_changed_with_check(true);
    }

    pub(super) fn notify_configuration_changed_from_sync_apply(&self) {
        self.notify_configuration_changed_with_check(false);
    }

    fn notify_configuration_changed_with_check(&self, schedule_check: bool) {
        if schedule_check && self.policy_enabled() {
            self.request_check_generation();
        }
        self.inner.wake.send_replace(self.management_revision());
    }

    fn request_check_generation(&self) {
        let mut generation = self.inner.check_requested.load(Ordering::Acquire);
        loop {
            let Some(next_generation) = generation.checked_add(1) else {
                return;
            };
            match self.inner.check_requested.compare_exchange_weak(
                generation,
                next_generation,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => return,
                Err(current_generation) => generation = current_generation,
            }
        }
    }

    fn discard_pending_checks(&self) {
        let requested = self.inner.check_requested.load(Ordering::Acquire);
        self.inner
            .check_handled
            .fetch_max(requested, Ordering::AcqRel);
    }

    pub(super) async fn snapshot(&self) -> Result<ConfigSyncState, ConfigSyncRuntimeError> {
        if self.inner.load_error.is_some() {
            return Err(ConfigSyncRuntimeError::Unavailable);
        }
        Ok(self.inner.state.lock().await.clone())
    }

    #[cfg(test)]
    pub(super) fn set_transport(&self, transport: Arc<dyn ConfigHttpTransport>) {
        *self
            .inner
            .transport
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(transport);
    }

    fn transport(&self) -> Option<Arc<dyn ConfigHttpTransport>> {
        self.inner
            .transport
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub(super) async fn save_candidate(
        &self,
        candidate: ConfigSyncState,
        expected_revision: Option<u64>,
    ) -> Result<ConfigSyncState, ConfigSyncRuntimeError> {
        if self.inner.load_error.is_some() || self.inner.path.is_none() {
            return Err(ConfigSyncRuntimeError::Unavailable);
        }
        candidate
            .validate()
            .map_err(|_| ConfigSyncRuntimeError::InvalidState)?;
        let mut state = self.inner.state.lock().await;
        if expected_revision.is_some_and(|revision| revision != state.management_revision) {
            return Err(ConfigSyncRuntimeError::Stale);
        }
        if candidate.management_revision < state.management_revision {
            return Err(ConfigSyncRuntimeError::Stale);
        }
        let path = self
            .inner
            .path
            .clone()
            .ok_or(ConfigSyncRuntimeError::Unavailable)?;
        let save_candidate = candidate.clone();
        let result = tokio::task::spawn_blocking(move || save_candidate.save(&path))
            .await
            .map_err(|_| ConfigSyncRuntimeError::Storage)
            .and_then(|result| result.map_err(|_| ConfigSyncRuntimeError::Storage));
        result?;
        let revision = candidate.management_revision;
        let enabled = candidate.policy.enabled;
        *state = candidate.clone();
        self.inner
            .management_revision
            .store(revision, Ordering::Release);
        self.inner.policy_enabled.store(enabled, Ordering::Release);
        self.inner.wake.send_replace(revision);
        Ok(candidate)
    }

    pub(super) async fn request_check(&self) -> Result<(), ConfigSyncRuntimeError> {
        if !self.has_persistent_storage() || self.transport().is_none() {
            return Err(ConfigSyncRuntimeError::Unavailable);
        }
        let path = self
            .inner
            .path
            .clone()
            .ok_or(ConfigSyncRuntimeError::Unavailable)?;
        let (previous_request, request_generation) = self.claim_check_request()?;
        let mut state = self.inner.state.lock().await;
        if !state.policy.enabled {
            self.rollback_check_request(previous_request, request_generation);
            self.release_check_request();
            return Err(ConfigSyncRuntimeError::InvalidState);
        }
        let mut candidate = state.clone();
        candidate.status = ConfigSyncStatus::Checking;
        candidate.last_error_code = None;
        candidate.next_check_at = None;
        let save_candidate = candidate.clone();
        let result = tokio::task::spawn_blocking(move || save_candidate.save(&path))
            .await
            .map_err(|_| ConfigSyncRuntimeError::Storage)
            .and_then(|result| result.map_err(|_| ConfigSyncRuntimeError::Storage));
        if let Err(error) = result {
            self.rollback_check_request(previous_request, request_generation);
            self.release_check_request();
            return Err(error);
        }
        let revision = candidate.management_revision;
        *state = candidate;
        drop(state);
        self.inner
            .management_revision
            .store(revision, Ordering::Release);
        self.release_check_request();
        Ok(())
    }

    fn claim_check_request(&self) -> Result<(u64, u64), ConfigSyncRuntimeError> {
        if self
            .inner
            .check_running
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return Err(ConfigSyncRuntimeError::Stale);
        }
        loop {
            let requested = self.inner.check_requested.load(Ordering::Acquire);
            let handled = self.inner.check_handled.load(Ordering::Acquire);
            if requested != handled {
                self.release_check_request();
                return Err(ConfigSyncRuntimeError::Stale);
            }
            let Some(next) = requested.checked_add(1) else {
                self.release_check_request();
                return Err(ConfigSyncRuntimeError::Stale);
            };
            if self
                .inner
                .check_requested
                .compare_exchange(requested, next, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
            {
                return Ok((requested, next));
            }
        }
    }

    fn rollback_check_request(&self, previous_request: u64, request_generation: u64) {
        let _ = self.inner.check_requested.compare_exchange(
            request_generation,
            previous_request,
            Ordering::AcqRel,
            Ordering::Acquire,
        );
    }

    fn release_check_request(&self) {
        self.inner.check_running.store(false, Ordering::Release);
        self.inner.wake.send_replace(self.management_revision());
    }

    fn has_pending_check(&self) -> bool {
        self.inner.check_requested.load(Ordering::Acquire)
            != self.inner.check_handled.load(Ordering::Acquire)
    }

    pub(super) fn start_worker(&self, state: AppState) {
        if state.demo_mode || state.data_path.is_none() || !self.has_persistent_storage() {
            return;
        }
        if self
            .inner
            .worker_started
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return;
        }
        tokio::spawn(async move {
            let runtime = state.config_sync.clone();
            run_worker(state).await;
            runtime.inner.worker_started.store(false, Ordering::Release);
        });
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ConfigSyncPreviewRequest {
    source_url: String,
    #[serde(default)]
    scope: Option<SyncWriteScope>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ConfigSyncUpdateRequest {
    enabled: bool,
    #[serde(default)]
    source_url: Option<String>,
    #[serde(default)]
    scope: Option<SyncWriteScope>,
    #[serde(default)]
    source_sha256: Option<String>,
    #[serde(default)]
    service_sha256: Option<String>,
    #[serde(default)]
    settings_revision: Option<u64>,
    #[serde(default)]
    configuration_sha256: Option<String>,
}

#[derive(Serialize)]
struct ConfigSyncStatusView {
    enabled: bool,
    source_url: Option<String>,
    scope: SyncWriteScope,
    status: ConfigSyncStatus,
    management_revision: u64,
    last_source_sha256: Option<String>,
    last_service_sha256: Option<String>,
    last_checked_at: Option<DateTime<Utc>>,
    last_successful_apply_at: Option<DateTime<Utc>>,
    next_check_at: Option<DateTime<Utc>>,
    last_error_code: Option<String>,
}

#[derive(Serialize)]
struct ConfigSyncPreviewView {
    source_url: String,
    source_schema_version: u32,
    source_sha256: String,
    service_sha256: String,
    settings_revision: u64,
    configuration_sha256: String,
    management_revision: u64,
    scope: SyncWriteScope,
    setting_changes: Vec<super::portable_import_service::PortableSettingChange>,
    rooms_added: Vec<Room>,
    rooms_renamed: Vec<super::portable_import_service::PortableRoomRename>,
    rooms_presentation_changed: Vec<super::portable_import_service::PortableRoomPresentationChange>,
    skipped_environment_settings: Vec<String>,
    excluded_source_settings: Vec<String>,
    pending_restart: Vec<String>,
    local_changes: Vec<String>,
    conflicts: Vec<String>,
    ignored_browser_preferences: bool,
}

struct ConfigurationSnapshot {
    portable: PortableConfig,
    etag: HeaderValue,
    digest: String,
    revision: u64,
}

struct PreviewComputation {
    view: ConfigSyncPreviewView,
    current_projection: Value,
    incoming_projection: Value,
    merged_projection: Value,
    etag: HeaderValue,
}

pub(super) async fn get_status(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if !is_admin_authenticated(&state, &headers).await {
        return error_response(
            StatusCode::UNAUTHORIZED,
            "admin_auth_required",
            "Sign in as the Somaris administrator to view configuration sync status.",
        );
    }
    if !state.config_sync.has_persistent_storage() {
        return config_sync_storage_unavailable();
    }
    let sync_state = match state.config_sync.snapshot().await {
        Ok(value) => value,
        Err(_) => {
            return error_response(
                StatusCode::SERVICE_UNAVAILABLE,
                "config_sync_state_unavailable",
                "Configuration sync state is unavailable. Check the local state file before enabling sync.",
            );
        }
    };
    status_response(sync_state)
}

fn status_response(state: ConfigSyncState) -> Response {
    let revision = state.management_revision;
    let mut response = Json(envelope(
        ConfigSyncStatusView {
            enabled: state.policy.enabled,
            source_url: state.policy.source_url,
            scope: state.policy.scope,
            status: state.status,
            management_revision: state.management_revision,
            last_source_sha256: state.last_source_sha256,
            last_service_sha256: state.last_service_sha256,
            last_checked_at: state.last_checked_at,
            last_successful_apply_at: state.last_successful_apply_at,
            next_check_at: state.next_check_at,
            last_error_code: state.last_error_code,
        },
        None,
    ))
    .into_response();
    response
        .headers_mut()
        .insert(header::ETAG, sync_etag(revision));
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

pub(super) async fn preview(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    payload: Result<Json<ConfigSyncPreviewRequest>, axum::extract::rejection::JsonRejection>,
) -> Response {
    if let Some(response) = authorize_mutation(&state, &headers, &uri).await {
        return response;
    }
    let request = match payload {
        Ok(Json(request)) => request,
        Err(error) => {
            return super::error_response(
                StatusCode::BAD_REQUEST,
                "invalid_json",
                &error.to_string(),
            );
        }
    };
    if !state.config_sync.has_persistent_storage() {
        return config_sync_storage_unavailable();
    }
    if request
        .scope
        .as_ref()
        .is_some_and(|scope| !scope.is_all_portable())
    {
        return config_sync_error_response(ConfigSyncError::InvalidScope);
    }
    let source = match RawConfigSource::parse(&request.source_url) {
        Ok(source) => source,
        Err(error) => return config_sync_error_response(error),
    };
    let Some(transport) = state.config_sync.transport() else {
        return config_sync_storage_unavailable();
    };
    let sync_state = match state.config_sync.snapshot().await {
        Ok(value) => value,
        Err(_) => return config_sync_storage_unavailable(),
    };
    let fetched = match fetch_configuration_detailed(&source, transport.as_ref()).await {
        Ok(value) => value,
        Err(error) => return fetch_error_response(error),
    };
    match compute_preview(
        &state,
        &sync_state,
        &fetched,
        source.as_str(),
        SyncWriteScope::all_portable(),
    )
    .await
    {
        Ok(computation) => Json(envelope(computation.view, None)).into_response(),
        Err(response) => *response,
    }
}

pub(super) async fn update_policy(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    payload: Result<Json<ConfigSyncUpdateRequest>, axum::extract::rejection::JsonRejection>,
) -> Response {
    if let Some(response) = authorize_mutation(&state, &headers, &uri).await {
        return response;
    }
    let request = match payload {
        Ok(Json(request)) => request,
        Err(error) => {
            return super::error_response(
                StatusCode::BAD_REQUEST,
                "invalid_json",
                &error.to_string(),
            );
        }
    };
    if !state.config_sync.has_persistent_storage() {
        return config_sync_storage_unavailable();
    }
    let Some(if_match) = headers.get(header::IF_MATCH) else {
        return error_response(
            StatusCode::PRECONDITION_REQUIRED,
            "if_match_required",
            "Read configuration sync status and send its ETag in If-Match.",
        );
    };
    let current = match state.config_sync.snapshot().await {
        Ok(value) => value,
        Err(_) => return config_sync_storage_unavailable(),
    };
    if !if_match_satisfies(if_match, &sync_etag(current.management_revision)) {
        return config_sync_stale();
    }
    if !request.enabled {
        let source_url = request
            .source_url
            .unwrap_or_else(|| current.policy.source_url.clone().unwrap_or_default());
        if !source_url.is_empty() && RawConfigSource::parse(&source_url).is_err() {
            return config_sync_error_response(ConfigSyncError::InvalidSource);
        }
        if request
            .scope
            .as_ref()
            .is_some_and(|scope| scope.validate().is_err())
        {
            return config_sync_error_response(ConfigSyncError::InvalidScope);
        }
        let Some(next_revision) = current.management_revision.checked_add(1) else {
            return config_sync_storage_unavailable();
        };
        let expected_revision = current.management_revision;
        let mut candidate = current;
        candidate.management_revision = next_revision;
        candidate.policy.enabled = false;
        candidate.policy.source_url = (!source_url.is_empty()).then_some(source_url);
        candidate.policy.approval = None;
        candidate.pending_intent = None;
        candidate.status = ConfigSyncStatus::Paused;
        candidate.next_check_at = None;
        candidate.last_error_code = None;
        candidate.retry_attempt = 0;
        let _configuration_guard = state.configuration_write_lock.lock().await;
        let saved = match state
            .config_sync
            .save_candidate(candidate, Some(expected_revision))
            .await
        {
            Ok(value) => value,
            Err(error) => return runtime_error_response(error),
        };
        state.config_sync.discard_pending_checks();
        return status_response_with_etag(saved);
    }

    let (
        Some(source_url),
        Some(source_sha256),
        Some(service_sha256),
        Some(settings_revision),
        Some(configuration_sha256),
    ) = (
        request.source_url,
        request.source_sha256,
        request.service_sha256,
        request.settings_revision,
        request.configuration_sha256,
    )
    else {
        return error_response(
            StatusCode::BAD_REQUEST,
            "config_sync_preview_required",
            "Enable requires the source digests and settings revision from a current server preview.",
        );
    };
    if request
        .scope
        .as_ref()
        .is_some_and(|scope| !scope.is_all_portable())
    {
        return config_sync_error_response(ConfigSyncError::InvalidScope);
    }
    let scope = SyncWriteScope::all_portable();
    let source = match RawConfigSource::parse(&source_url) {
        Ok(value) => value,
        Err(error) => return config_sync_error_response(error),
    };
    if !is_digest(&source_sha256)
        || !is_digest(&service_sha256)
        || !is_digest(&configuration_sha256)
    {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_config_sync_digest",
            "The preview digest is invalid.",
        );
    }
    let Some(transport) = state.config_sync.transport() else {
        return config_sync_storage_unavailable();
    };
    let fetched = match fetch_configuration_detailed(&source, transport.as_ref()).await {
        Ok(value) => value,
        Err(error) => return fetch_error_response(error),
    };
    if fetched.raw_sha256 != source_sha256 || fetched.service_sha256 != service_sha256 {
        return error_response(
            StatusCode::PRECONDITION_FAILED,
            "config_sync_source_changed",
            "The source changed after preview. Preview the current source again before enabling sync.",
        );
    }
    let current_snapshot = match configuration_snapshot(&state).await {
        Ok(value) => value,
        Err(response) => return *response,
    };
    if current_snapshot.revision != settings_revision
        || current_snapshot.digest != configuration_sha256
    {
        return error_response(
            StatusCode::PRECONDITION_FAILED,
            "config_sync_settings_changed",
            "Settings or rooms changed after preview. Preview the current configuration again before enabling sync.",
        );
    }
    let computation =
        match compute_preview(&state, &current, &fetched, source.as_str(), scope.clone()).await {
            Ok(value) => value,
            Err(response) => return *response,
        };
    if !computation.view.conflicts.is_empty() {
        return error_response(
            StatusCode::CONFLICT,
            "config_sync_local_conflict",
            "Resolve the listed local configuration conflicts before enabling sync.",
        );
    }
    let Some(next_revision) = current.management_revision.checked_add(1) else {
        return config_sync_storage_unavailable();
    };
    let expected_revision = current.management_revision;
    let mut candidate = current;
    candidate.management_revision = next_revision;
    candidate.policy.enabled = true;
    candidate.policy.source_url = Some(source.as_str().to_owned());
    candidate.policy.scope = scope;
    candidate.policy.approval = Some(ConfigSyncApproval {
        source_sha256,
        service_sha256,
        settings_revision,
        management_revision: next_revision,
    });
    candidate.baseline = Some(computation.current_projection);
    candidate.pending_intent = None;
    candidate.status = ConfigSyncStatus::Checking;
    candidate.next_check_at = None;
    candidate.retry_attempt = 0;
    candidate.last_error_code = None;
    let _configuration_guard = state.configuration_write_lock.lock().await;
    let final_snapshot = match configuration_snapshot_locked(&state).await {
        Ok(value) => value,
        Err(response) => return *response,
    };
    if final_snapshot.revision != settings_revision || final_snapshot.digest != configuration_sha256
    {
        return error_response(
            StatusCode::PRECONDITION_FAILED,
            "config_sync_settings_changed",
            "Settings or rooms changed after preview. Preview the current configuration again before enabling sync.",
        );
    }
    let saved = match state
        .config_sync
        .save_candidate(candidate, Some(expected_revision))
        .await
    {
        Ok(value) => value,
        Err(error) => return runtime_error_response(error),
    };
    state.config_sync.start_worker(state.clone());
    status_response_with_etag(saved)
}

pub(super) async fn check_now(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Response {
    if let Some(response) = authorize_mutation(&state, &headers, &uri).await {
        return response;
    }
    if !state.config_sync.has_persistent_storage() {
        return config_sync_storage_unavailable();
    }
    let current = match state.config_sync.snapshot().await {
        Ok(value) => value,
        Err(_) => return config_sync_storage_unavailable(),
    };
    let Some(if_match) = headers.get(header::IF_MATCH) else {
        return error_response(
            StatusCode::PRECONDITION_REQUIRED,
            "if_match_required",
            "Read configuration sync status and send its ETag in If-Match.",
        );
    };
    if !if_match_satisfies(if_match, &sync_etag(current.management_revision)) {
        return config_sync_stale();
    }
    if !current.policy.enabled {
        return error_response(
            StatusCode::CONFLICT,
            "config_sync_disabled",
            "Enable configuration sync before requesting a check.",
        );
    }
    state.config_sync.start_worker(state.clone());
    match state.config_sync.request_check().await {
        Ok(()) => {
            let updated = state.config_sync.snapshot().await.unwrap_or(current);
            let mut response = status_response_with_etag(updated);
            *response.status_mut() = StatusCode::ACCEPTED;
            response
        }
        Err(error) => runtime_error_response(error),
    }
}

async fn authorize_mutation(
    state: &AppState,
    headers: &HeaderMap,
    uri: &axum::http::Uri,
) -> Option<Response> {
    if state.demo_mode {
        return Some(error_response(
            StatusCode::NOT_FOUND,
            "config_sync_unavailable",
            "Configuration sync is unavailable in demo mode.",
        ));
    }
    if !request_headers_have_same_origin(headers, uri) {
        return Some(error_response(
            StatusCode::FORBIDDEN,
            "same_origin_required",
            "Configuration sync changes must come from this Somaris page.",
        ));
    }
    if !is_admin_authenticated(state, headers).await {
        return Some(error_response(
            StatusCode::UNAUTHORIZED,
            "admin_auth_required",
            "Sign in as the Somaris administrator to change configuration sync.",
        ));
    }
    None
}

async fn configuration_snapshot(state: &AppState) -> Result<ConfigurationSnapshot, Box<Response>> {
    let _configuration_guard = state.configuration_write_lock.lock().await;
    configuration_snapshot_locked(state).await
}

async fn configuration_snapshot_locked(
    state: &AppState,
) -> Result<ConfigurationSnapshot, Box<Response>> {
    let document = state.settings_document.read().await;
    let inner = state.inner.lock().await;
    let rooms = inner.rooms.list();
    let mut rooms_by_id = rooms.clone();
    rooms_by_id.sort_by_key(|room| room.id);
    let digest_bytes = serde_json::to_vec(&(&*document, &rooms_by_id)).map_err(|_| {
        Box::new(error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "config_sync_snapshot_failed",
            "Could not prepare the current configuration snapshot.",
        ))
    })?;
    let digest = hex::encode(Sha256::digest(digest_bytes));
    let portable = PortableConfig::from_saved(&document, &state.settings_environment, rooms);
    let etag = settings_etag(&portable);
    Ok(ConfigurationSnapshot {
        portable,
        etag,
        digest,
        revision: state.configuration_revision.load(Ordering::Acquire),
    })
}

async fn compute_preview(
    state: &AppState,
    sync_state: &ConfigSyncState,
    fetched: &FetchedConfiguration,
    source_url: &str,
    requested_scope: SyncWriteScope,
) -> Result<PreviewComputation, Box<Response>> {
    let snapshot = configuration_snapshot(state).await?;
    let mut effective_scope = requested_scope.clone();
    effective_scope.settings.retain(|key| {
        crate::settings::environment_override_for(key, &state.settings_environment).is_none()
    });
    let incoming = managed_projection(&fetched.config, &effective_scope)
        .map_err(|error| Box::new(config_sync_error_response(error)))?;
    let current_projection = managed_projection(&snapshot.portable, &effective_scope)
        .map_err(|error| Box::new(config_sync_error_response(error)))?;
    let baseline = if sync_state.policy.enabled {
        sync_state
            .baseline
            .as_ref()
            .map(|baseline| project_to_scope(baseline, &effective_scope))
            .unwrap_or_else(|| current_projection.clone())
    } else {
        current_projection.clone()
    };
    let incoming_projection =
        preserve_omitted_projection_values(&baseline, &current_projection, &incoming)
            .map_err(|error| Box::new(config_sync_error_response(error)))?;
    let mut merge =
        analyze_managed_projection(&baseline, &current_projection, &incoming_projection);
    // A locally edited value explicitly supplied by Git blocks the whole apply,
    // even if that value itself did not change upstream. Omitted values remain
    // local and do not block other portable changes.
    let (controlled_drift, local_changes): (Vec<_>, Vec<_>) =
        merge.local_changes.into_iter().partition(|path| {
            path.split('.')
                .try_fold(&incoming, |value, key| value.get(key))
                .is_some()
        });
    merge.local_changes = local_changes;
    merge.conflicts.extend(controlled_drift);
    merge.conflicts.sort();
    merge.conflicts.dedup();
    let candidate_config = managed_projection_as_config(&merge.merged)
        .map_err(|error| Box::new(config_sync_error_response(error)))?;
    let import_preview = match PortableImportService::new(state)
        .preview(&candidate_config, &snapshot.etag)
        .await
    {
        Ok((preview, _)) => preview,
        Err(error) => return Err(Box::new(super::portable_import_error_response(error))),
    };
    let source_settings = serde_json::to_value(&fetched.config.settings)
        .ok()
        .and_then(|value| value.as_object().cloned())
        .unwrap_or_default();
    let mut excluded_source_settings = source_settings
        .keys()
        .filter(|key| !requested_scope.settings.contains(*key))
        .cloned()
        .collect::<Vec<_>>();
    excluded_source_settings.sort();
    let mut skipped_environment_settings = source_settings
        .keys()
        .filter(|key| {
            requested_scope.settings.contains(*key)
                && crate::settings::environment_override_for(key, &state.settings_environment)
                    .is_some()
        })
        .cloned()
        .collect::<Vec<_>>();
    skipped_environment_settings.sort();
    Ok(PreviewComputation {
        view: ConfigSyncPreviewView {
            source_url: source_url.to_owned(),
            source_schema_version: fetched.source_schema_version,
            source_sha256: fetched.raw_sha256.clone(),
            service_sha256: fetched.service_sha256.clone(),
            settings_revision: snapshot.revision,
            configuration_sha256: snapshot.digest,
            management_revision: sync_state.management_revision,
            scope: requested_scope,
            setting_changes: import_preview.setting_changes,
            rooms_added: import_preview.rooms_added,
            rooms_renamed: import_preview.rooms_renamed,
            rooms_presentation_changed: import_preview.rooms_presentation_changed,
            skipped_environment_settings,
            excluded_source_settings,
            pending_restart: import_preview.pending_restart,
            local_changes: merge.local_changes,
            conflicts: merge.conflicts,
            ignored_browser_preferences: fetched.config.ui.is_some(),
        },
        current_projection,
        incoming_projection,
        merged_projection: merge.merged,
        etag: snapshot.etag,
    })
}

fn project_to_scope(projection: &Value, scope: &SyncWriteScope) -> Value {
    let mut projection = projection.clone();
    if let Some(settings) = projection
        .get_mut("settings")
        .and_then(Value::as_object_mut)
    {
        settings.retain(|key, _| scope.settings.contains(key));
    }
    if !scope.room_configuration
        && let Some(rooms) = projection.get_mut("rooms").and_then(Value::as_object_mut)
    {
        rooms.clear();
    }
    projection
}

fn status_response_with_etag(state: ConfigSyncState) -> Response {
    let revision = state.management_revision;
    let mut response = status_response(state);
    response
        .headers_mut()
        .insert(header::ETAG, sync_etag(revision));
    response
}

fn sync_etag(revision: u64) -> HeaderValue {
    HeaderValue::from_str(&format!("\"config-sync-{revision}\""))
        .unwrap_or_else(|_| HeaderValue::from_static("\"config-sync-invalid\""))
}

fn config_sync_storage_unavailable() -> Response {
    error_response(
        StatusCode::SERVICE_UNAVAILABLE,
        "config_sync_storage_unavailable",
        "Persistent configuration sync state is unavailable; sync cannot fetch or apply a source.",
    )
}

fn config_sync_stale() -> Response {
    error_response(
        StatusCode::PRECONDITION_FAILED,
        "config_sync_changed",
        "Configuration sync settings changed since they were read. Refresh and try again.",
    )
}

fn runtime_error_response(error: ConfigSyncRuntimeError) -> Response {
    match error {
        ConfigSyncRuntimeError::Stale => config_sync_stale(),
        ConfigSyncRuntimeError::Unavailable => config_sync_storage_unavailable(),
        ConfigSyncRuntimeError::Storage => error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "config_sync_write_failed",
            "Could not persist configuration sync state.",
        ),
        ConfigSyncRuntimeError::InvalidState => error_response(
            StatusCode::BAD_REQUEST,
            "invalid_config_sync_state",
            "The configuration sync policy is invalid.",
        ),
    }
}

fn config_sync_error_response(error: ConfigSyncError) -> Response {
    match error {
        ConfigSyncError::InvalidSource => error_response(
            StatusCode::BAD_REQUEST,
            "config_sync_source_invalid",
            "Use an HTTPS raw.githubusercontent.com URL with a safe owner, repository, ref, and file path.",
        ),
        ConfigSyncError::InvalidScope => error_response(
            StatusCode::BAD_REQUEST,
            "config_sync_scope_invalid",
            "Configuration sync applies the complete portable configuration. Preview and approve it again.",
        ),
        ConfigSyncError::InvalidState => error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "config_sync_state_unavailable",
            "The local configuration sync state is invalid.",
        ),
        ConfigSyncError::Storage => error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "config_sync_storage_unavailable",
            "Could not access local configuration sync state.",
        ),
        ConfigSyncError::Redirect => error_response(
            StatusCode::BAD_GATEWAY,
            "config_sync_redirect_rejected",
            "The configuration source redirected; redirects are not followed.",
        ),
        ConfigSyncError::HttpStatus => error_response(
            StatusCode::BAD_GATEWAY,
            "config_sync_source_unavailable",
            "The configuration source returned an unsuccessful HTTP status.",
        ),
        ConfigSyncError::ContentType => error_response(
            StatusCode::BAD_GATEWAY,
            "config_sync_content_type_invalid",
            "The configuration source did not return JSON content.",
        ),
        ConfigSyncError::TooLarge => error_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            "config_sync_source_too_large",
            "The configuration source exceeded the 1 MiB limit.",
        ),
        ConfigSyncError::InvalidUtf8 => error_response(
            StatusCode::BAD_GATEWAY,
            "config_sync_source_invalid_utf8",
            "The configuration source was not valid UTF-8.",
        ),
        ConfigSyncError::InvalidConfiguration => error_response(
            StatusCode::UNPROCESSABLE_ENTITY,
            "config_sync_source_invalid_config",
            "The source does not contain a supported portable configuration.",
        ),
        ConfigSyncError::Network => error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "config_sync_network_failed",
            "Could not fetch the configuration source.",
        ),
    }
}

fn fetch_error_response(error: ConfigSyncFetchFailure) -> Response {
    let upstream_status = error.status;
    let retry_after = error.retry_after_seconds;
    let mut response = config_sync_error_response(error.error);
    match upstream_status {
        Some(429) => *response.status_mut() = StatusCode::TOO_MANY_REQUESTS,
        Some(500..=599) => *response.status_mut() = StatusCode::SERVICE_UNAVAILABLE,
        _ => {}
    }
    if let Some(seconds) = retry_after
        && let Ok(value) = HeaderValue::try_from(seconds.min(3_600).to_string())
    {
        response.headers_mut().insert(header::RETRY_AFTER, value);
    }
    response
}

fn is_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

async fn run_worker(state: AppState) {
    if state.demo_mode || state.data_path.is_none() || !state.config_sync.has_persistent_storage() {
        return;
    }
    let mut wake = state.config_sync.inner.wake.subscribe();
    let mut cancelled = state.background_cancel.subscribe();
    if *cancelled.borrow_and_update()
        || !reconcile_pending_intent(&state).await
        || !pause_partial_scope_policy(&state).await
    {
        return;
    }

    loop {
        if *cancelled.borrow_and_update() {
            return;
        }
        let sync_state = match state.config_sync.snapshot().await {
            Ok(value) => value,
            Err(_) => return,
        };
        if !sync_state.policy.enabled {
            tokio::select! {
                changed = wake.changed() => {
                    if changed.is_err() { return; }
                    wake.borrow_and_update();
                }
                changed = cancelled.changed() => {
                    if changed.is_err() || *cancelled.borrow_and_update() { return; }
                }
            }
            continue;
        }

        let due = state.config_sync.has_pending_check()
            || sync_state.status == ConfigSyncStatus::Checking
            || sync_state
                .next_check_at
                .is_some_and(|due| due <= Utc::now());
        if !due {
            let delay = sync_state
                .next_check_at
                .map(|due| (due - Utc::now()).to_std().unwrap_or_default())
                .unwrap_or(Duration::from_secs(365 * 24 * 60 * 60));
            tokio::select! {
                _ = tokio::time::sleep(delay) => {}
                changed = wake.changed() => {
                    if changed.is_err() { return; }
                    wake.borrow_and_update();
                }
                changed = cancelled.changed() => {
                    if changed.is_err() || *cancelled.borrow_and_update() { return; }
                }
            }
            continue;
        }
        if state
            .config_sync
            .inner
            .check_running
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            if !wait_for_check_slot(&mut wake, &mut cancelled).await {
                return;
            }
            continue;
        }
        let check_generation = state
            .config_sync
            .inner
            .check_requested
            .load(Ordering::Acquire);
        let continue_worker =
            run_scheduled_check(&state, sync_state, &mut wake, &mut cancelled).await;
        state
            .config_sync
            .inner
            .check_handled
            .fetch_max(check_generation, Ordering::AcqRel);
        state
            .config_sync
            .inner
            .check_running
            .store(false, Ordering::Release);
        state
            .config_sync
            .inner
            .wake
            .send_replace(state.config_sync.management_revision());
        if !continue_worker {
            return;
        }
    }
}

// A previous approval for a subset must never authorize writes to the rest.
// Reconcile any durable apply intent first, using its original scope.
async fn pause_partial_scope_policy(state: &AppState) -> bool {
    loop {
        let Ok(mut sync_state) = state.config_sync.snapshot().await else {
            return false;
        };
        if !sync_state.policy.enabled || sync_state.policy.scope.is_all_portable() {
            return true;
        }
        let revision = sync_state.management_revision;
        let Some(next_revision) = revision.checked_add(1) else {
            return false;
        };
        sync_state.management_revision = next_revision;
        sync_state.policy.enabled = false;
        sync_state.policy.approval = None;
        sync_state.status = ConfigSyncStatus::Paused;
        sync_state.next_check_at = None;
        sync_state.last_error_code = Some("scope_review_required".to_owned());
        match state
            .config_sync
            .save_candidate(sync_state, Some(revision))
            .await
        {
            Ok(_) => return true,
            Err(ConfigSyncRuntimeError::Stale) => continue,
            Err(_) => return false,
        }
    }
}

async fn wait_for_check_slot(
    wake: &mut watch::Receiver<u64>,
    cancelled: &mut watch::Receiver<bool>,
) -> bool {
    tokio::select! {
        _ = tokio::time::sleep(Duration::from_millis(250)) => true,
        changed = wake.changed() => {
            if changed.is_err() {
                false
            } else {
                wake.borrow_and_update();
                true
            }
        }
        changed = cancelled.changed() => {
            changed.is_ok() && !*cancelled.borrow_and_update()
        }
    }
}

async fn reconcile_pending_intent(state: &AppState) -> bool {
    let Ok(sync_state) = state.config_sync.snapshot().await else {
        return false;
    };
    let Some(intent) = sync_state.pending_intent.clone() else {
        return true;
    };
    let Ok(snapshot) = configuration_snapshot(state).await else {
        return false;
    };
    let current = match managed_projection(&snapshot.portable, &sync_state.policy.scope) {
        Ok(value) => value,
        Err(_) => return false,
    };
    let now = Utc::now();
    let mut candidate = sync_state.clone();
    if managed_projection_values_equal(&current, &intent.managed_projection) {
        candidate.baseline = Some(intent.baseline_projection);
        candidate.last_source_sha256 = Some(intent.source_sha256);
        candidate.last_service_sha256 = Some(intent.service_sha256);
        candidate.status = ConfigSyncStatus::Applied;
        candidate.last_checked_at = Some(now);
        candidate.last_successful_apply_at = Some(now);
        candidate.next_check_at = Some(now + chrono::Duration::hours(24));
        candidate.pending_intent = None;
        candidate.last_error_code = None;
        candidate.retry_attempt = 0;
    } else if sync_state
        .baseline
        .as_ref()
        .is_some_and(|baseline| managed_projection_values_equal(baseline, &current))
    {
        candidate.status = ConfigSyncStatus::Failed;
        candidate.last_checked_at = Some(now);
        candidate.next_check_at = Some(now + chrono::Duration::seconds(30));
        candidate.pending_intent = None;
        candidate.last_error_code = Some("apply_not_committed".to_owned());
    } else {
        let Some(next_revision) = sync_state.management_revision.checked_add(1) else {
            return false;
        };
        candidate.management_revision = next_revision;
        candidate.policy.enabled = false;
        candidate.policy.approval = None;
        candidate.status = ConfigSyncStatus::Paused;
        candidate.next_check_at = None;
        candidate.last_error_code = Some("commit_outcome_unknown".to_owned());
        if let Some(pending) = candidate.pending_intent.as_mut() {
            pending.management_revision = next_revision;
        }
    }
    state
        .config_sync
        .save_candidate(candidate, Some(sync_state.management_revision))
        .await
        .map_or_else(|error| error == ConfigSyncRuntimeError::Stale, |_| true)
}

async fn run_scheduled_check(
    state: &AppState,
    sync_state: ConfigSyncState,
    wake: &mut watch::Receiver<u64>,
    cancelled: &mut watch::Receiver<bool>,
) -> bool {
    let management_revision = sync_state.management_revision;
    if state.config_sync.management_revision() != management_revision || !sync_state.policy.enabled
    {
        return true;
    }
    let Some(source_url) = sync_state.policy.source_url.as_deref() else {
        return fail_check(state, sync_state, ConfigSyncError::InvalidSource, None).await;
    };
    let source = match RawConfigSource::parse(source_url) {
        Ok(value) => value,
        Err(error) => return fail_check(state, sync_state, error, None).await,
    };
    let Some(transport) = state.config_sync.transport() else {
        return fail_check(state, sync_state, ConfigSyncError::Network, None).await;
    };
    let configuration_revision = state.configuration_revision.load(Ordering::Acquire);
    let mut checking = sync_state.clone();
    checking.status = ConfigSyncStatus::Checking;
    checking.last_checked_at = Some(Utc::now());
    checking.next_check_at = None;
    checking.last_error_code = None;
    if !state_save_allows_continue(
        state
            .config_sync
            .save_candidate(checking.clone(), Some(management_revision))
            .await,
    ) {
        return false;
    }
    wake.borrow_and_update();

    let fetched = tokio::select! {
        result = fetch_configuration_detailed(&source, transport.as_ref()) => match result {
            Ok(value) => value,
            Err(failure) => return fail_check(state, checking, failure.error, Some(failure)).await,
        },
        changed = wake.changed() => {
            if changed.is_err() { return false; }
            wake.borrow_and_update();
            return true;
        }
        changed = cancelled.changed() => {
            if changed.is_err() || *cancelled.borrow_and_update() { return false; }
            return true;
        }
    };
    if state.config_sync.management_revision() != management_revision
        || !state.config_sync.policy_enabled()
        || state.configuration_revision.load(Ordering::Acquire) != configuration_revision
    {
        return true;
    }

    let computation = match compute_preview(
        state,
        &checking,
        &fetched,
        source.as_str(),
        checking.policy.scope.clone(),
    )
    .await
    {
        Ok(value) => value,
        Err(_) => {
            return fail_check(state, checking, ConfigSyncError::InvalidConfiguration, None).await;
        }
    };
    if computation.view.settings_revision != configuration_revision
        || state.config_sync.management_revision() != management_revision
        || !state.config_sync.policy_enabled()
    {
        return true;
    }
    if !computation.view.conflicts.is_empty() {
        let mut candidate = checking;
        candidate.status = ConfigSyncStatus::LocalConflict;
        candidate.last_source_sha256 = Some(fetched.raw_sha256);
        candidate.last_service_sha256 = Some(fetched.service_sha256);
        candidate.last_error_code = Some("local_conflict".to_owned());
        candidate.next_check_at = None;
        candidate.retry_attempt = 0;
        return state_save_allows_continue(
            state
                .config_sync
                .save_candidate(candidate, Some(management_revision))
                .await,
        );
    }

    let now = Utc::now();
    let mut complete = checking.clone();
    complete.baseline = Some(computation.incoming_projection.clone());
    complete.last_source_sha256 = Some(fetched.raw_sha256.clone());
    complete.last_service_sha256 = Some(fetched.service_sha256.clone());
    complete.last_checked_at = Some(now);
    complete.next_check_at = Some(now + chrono::Duration::hours(24));
    complete.retry_attempt = 0;
    complete.last_error_code = None;
    if managed_projection_values_equal(
        &computation.merged_projection,
        &computation.current_projection,
    ) {
        if computation.view.local_changes.is_empty() {
            complete.status = ConfigSyncStatus::UpToDate;
        } else {
            complete.status = ConfigSyncStatus::LocalConflict;
            complete.last_error_code = Some("local_drift".to_owned());
        }
        complete.pending_intent = None;
        return state_save_allows_continue(
            state
                .config_sync
                .save_candidate(complete, Some(management_revision))
                .await,
        );
    }

    let mut pending = checking.clone();
    pending.pending_intent = Some(ConfigSyncApplyIntent {
        source_sha256: fetched.raw_sha256.clone(),
        service_sha256: fetched.service_sha256.clone(),
        managed_projection: computation.merged_projection.clone(),
        baseline_projection: computation.incoming_projection.clone(),
        settings_revision: computation.view.settings_revision,
        management_revision,
    });
    if !state_save_allows_continue(
        state
            .config_sync
            .save_candidate(pending, Some(management_revision))
            .await,
    ) {
        return false;
    }
    wake.borrow_and_update();

    let config = match managed_projection_as_config(&computation.merged_projection) {
        Ok(value) => value,
        Err(_) => return pause_unknown_outcome(state, management_revision).await,
    };
    let configuration_revision_guard = state.configuration_revision.clone();
    let runtime = state.config_sync.clone();
    let expected_configuration_revision = computation.view.settings_revision;
    let import_result = PortableImportService::new(state)
        .import_if_serialized_for_sync_apply(&config, &computation.etag, move || {
            runtime.management_revision() == management_revision
                && runtime.policy_enabled()
                && configuration_revision_guard.load(Ordering::Acquire)
                    == expected_configuration_revision
        })
        .await;
    match import_result {
        Ok(_) => {
            complete.status = ConfigSyncStatus::Applied;
            if !computation.view.local_changes.is_empty() {
                complete.last_error_code = Some("local_changes_preserved".to_owned());
            }
            complete.last_successful_apply_at = Some(Utc::now());
            complete.pending_intent = None;
            state_save_allows_continue(
                state
                    .config_sync
                    .save_candidate(complete, Some(management_revision))
                    .await,
            )
        }
        Err(super::PortableImportError::Stale) => {
            let mut retry = checking;
            retry.pending_intent = None;
            retry.status = ConfigSyncStatus::Checking;
            retry.next_check_at = None;
            state_save_allows_continue(
                state
                    .config_sync
                    .save_candidate(retry, Some(management_revision))
                    .await,
            )
        }
        Err(_) => pause_unknown_outcome(state, management_revision).await,
    }
}

async fn fail_check(
    state: &AppState,
    mut candidate: ConfigSyncState,
    error: ConfigSyncError,
    failure: Option<ConfigSyncFetchFailure>,
) -> bool {
    if state.config_sync.management_revision() != candidate.management_revision
        || !state.config_sync.policy_enabled()
    {
        return true;
    }
    let now = Utc::now();
    candidate.status = ConfigSyncStatus::Failed;
    candidate.last_checked_at = Some(now);
    candidate.last_error_code = Some(error_code(error).to_owned());
    candidate.pending_intent = None;
    let retry_after = failure
        .as_ref()
        .and_then(|failure| failure.retry_after_seconds);
    let retryable = error == ConfigSyncError::Network
        || failure
            .as_ref()
            .is_some_and(|failure| matches!(failure.status, Some(429 | 500..=599)));
    if retryable {
        candidate.retry_attempt = candidate.retry_attempt.saturating_add(1).min(8);
        let delay = retry_delay_seconds(
            candidate.policy.source_url.as_deref().unwrap_or_default(),
            candidate.retry_attempt,
            retry_after,
        );
        candidate.next_check_at = Some(now + chrono::Duration::seconds(delay as i64));
    } else {
        candidate.next_check_at = None;
        candidate.retry_attempt = 0;
    }
    state_save_allows_continue(
        state
            .config_sync
            .save_candidate(candidate.clone(), Some(candidate.management_revision))
            .await,
    )
}

fn retry_delay_seconds(source: &str, attempt: u32, retry_after: Option<u64>) -> u64 {
    let exponent = attempt.saturating_sub(1).min(7);
    let base = 30_u64.saturating_mul(1_u64 << exponent).min(3_600);
    let digest = Sha256::digest(format!("{source}:{attempt}").as_bytes());
    let seed = u16::from_be_bytes([digest[0], digest[1]]) as u64;
    let jitter = seed % (base / 2 + 1);
    let exponential = (base / 2 + jitter).clamp(1, 3_600);
    retry_after.map_or(exponential, |minimum| {
        minimum.clamp(1, 3_600).max(exponential)
    })
}

async fn pause_unknown_outcome(state: &AppState, expected_revision: u64) -> bool {
    let Ok(current) = state.config_sync.snapshot().await else {
        return false;
    };
    if current.management_revision != expected_revision {
        return true;
    }
    let Some(next_revision) = expected_revision.checked_add(1) else {
        return false;
    };
    let mut candidate = current;
    candidate.management_revision = next_revision;
    candidate.policy.enabled = false;
    candidate.policy.approval = None;
    candidate.status = ConfigSyncStatus::Paused;
    candidate.last_error_code = Some("commit_outcome_unknown".to_owned());
    candidate.next_check_at = None;
    if let Some(intent) = candidate.pending_intent.as_mut() {
        intent.management_revision = next_revision;
    }
    state_save_allows_continue(
        state
            .config_sync
            .save_candidate(candidate, Some(expected_revision))
            .await,
    )
}

fn state_save_allows_continue(result: Result<ConfigSyncState, ConfigSyncRuntimeError>) -> bool {
    matches!(result, Ok(_) | Err(ConfigSyncRuntimeError::Stale))
}

fn error_code(error: ConfigSyncError) -> &'static str {
    match error {
        ConfigSyncError::InvalidSource => "invalid_source",
        ConfigSyncError::Network => "network_failed",
        ConfigSyncError::Redirect => "redirect_rejected",
        ConfigSyncError::HttpStatus => "http_status",
        ConfigSyncError::ContentType => "content_type_invalid",
        ConfigSyncError::TooLarge => "source_too_large",
        ConfigSyncError::InvalidUtf8 => "source_invalid_utf8",
        ConfigSyncError::InvalidConfiguration => "source_invalid_config",
        ConfigSyncError::InvalidScope => "scope_invalid",
        ConfigSyncError::InvalidState => "state_invalid",
        ConfigSyncError::Storage => "storage_failed",
    }
}

#[cfg(test)]
mod tests {
    use std::{collections::HashMap, sync::atomic::AtomicUsize};

    use axum::body::Body;
    use serde_json::{Value, json};
    use tower::ServiceExt;

    use super::*;
    use crate::config_sync::{RawHttpResponse, service_digest};

    #[test]
    fn retry_delay_is_deterministic_jittered_and_respects_retry_after() {
        let first = retry_delay_seconds("source", 1, None);
        assert_eq!(first, retry_delay_seconds("source", 1, None));
        assert!((15..=30).contains(&first));
        assert!((30..=60).contains(&retry_delay_seconds("source", 2, None)));
        assert_eq!(retry_delay_seconds("source", 2, Some(1_200)), 1_200);
        assert_eq!(retry_delay_seconds("source", 2, Some(5_000)), 3_600);
    }

    #[test]
    fn digest_validation_requires_canonical_lowercase_hex() {
        assert!(is_digest(&"a".repeat(64)));
        assert!(!is_digest(&"A".repeat(64)));
    }

    #[test]
    fn fetch_error_response_preserves_upstream_rate_limit_and_retry_after() {
        let response = fetch_error_response(ConfigSyncFetchFailure {
            error: ConfigSyncError::HttpStatus,
            status: Some(429),
            retry_after_seconds: Some(120),
        });

        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(response.headers()[header::RETRY_AFTER], "120");
    }

    #[test]
    fn sync_apply_notification_wakes_without_scheduling_another_check() {
        let runtime = ConfigSyncRuntime::new(None);
        runtime.inner.policy_enabled.store(true, Ordering::Release);

        runtime.notify_configuration_changed_from_sync_apply();

        assert!(!runtime.has_pending_check());
        runtime.notify_configuration_changed();
        assert!(runtime.has_pending_check());
    }

    #[test]
    fn failed_manual_check_rollback_preserves_a_concurrent_change() {
        let runtime = ConfigSyncRuntime::new(None);
        runtime.inner.policy_enabled.store(true, Ordering::Release);
        let (previous, claimed) = runtime.claim_check_request().unwrap();

        runtime.notify_configuration_changed();
        runtime.rollback_check_request(previous, claimed);
        runtime.release_check_request();

        assert!(runtime.has_pending_check());
    }

    #[tokio::test]
    async fn worker_check_slot_waits_for_wake_and_honors_cancellation() {
        let (wake_sender, mut wake) = watch::channel(0_u64);
        let (cancel_sender, mut cancelled) = watch::channel(false);
        {
            let waiting = wait_for_check_slot(&mut wake, &mut cancelled);
            tokio::pin!(waiting);

            assert!(
                tokio::time::timeout(Duration::from_millis(20), &mut waiting)
                    .await
                    .is_err()
            );
            wake_sender.send_replace(1);
            assert!(
                tokio::time::timeout(Duration::from_millis(100), &mut waiting)
                    .await
                    .unwrap()
            );
        }

        cancel_sender.send_replace(true);
        assert!(!wait_for_check_slot(&mut wake, &mut cancelled).await);
    }

    struct FixtureTransport {
        response: std::sync::Mutex<RawHttpResponse>,
        calls: AtomicUsize,
    }

    struct BlockingFixtureTransport {
        response: RawHttpResponse,
        calls: AtomicUsize,
        first_request_started: tokio::sync::Notify,
        release_first_request: tokio::sync::Notify,
    }

    impl FixtureTransport {
        fn new(response: RawHttpResponse) -> Self {
            Self {
                response: std::sync::Mutex::new(response),
                calls: AtomicUsize::new(0),
            }
        }

        fn set_response(&self, response: RawHttpResponse) {
            *self.response.lock().unwrap() = response;
        }

        fn calls(&self) -> usize {
            self.calls.load(Ordering::Acquire)
        }
    }

    impl BlockingFixtureTransport {
        fn new(response: RawHttpResponse) -> Self {
            Self {
                response,
                calls: AtomicUsize::new(0),
                first_request_started: tokio::sync::Notify::new(),
                release_first_request: tokio::sync::Notify::new(),
            }
        }
    }

    #[async_trait::async_trait]
    impl ConfigHttpTransport for FixtureTransport {
        async fn get(&self, _url: &reqwest::Url) -> Result<RawHttpResponse, ConfigSyncError> {
            self.calls.fetch_add(1, Ordering::AcqRel);
            Ok(self.response.lock().unwrap().clone())
        }
    }

    #[async_trait::async_trait]
    impl ConfigHttpTransport for BlockingFixtureTransport {
        async fn get(&self, _url: &reqwest::Url) -> Result<RawHttpResponse, ConfigSyncError> {
            if self.calls.fetch_add(1, Ordering::AcqRel) == 0 {
                self.first_request_started.notify_one();
                self.release_first_request.notified().await;
            }
            Ok(self.response.clone())
        }
    }

    fn fixture(level: &str) -> RawHttpResponse {
        RawHttpResponse {
            status: 200,
            content_type: Some("application/json".to_owned()),
            retry_after: None,
            body: json!({
                "format":"somaris-config",
                "version":2,
                "settings":{"log_level":level},
                "rooms":[]
            })
            .to_string()
            .into_bytes(),
        }
    }

    async fn authenticated_state(mut state: AppState) -> (AppState, String) {
        let mut auth = super::super::AdminAuth::memory();
        let code = auth.setup_code().unwrap().to_owned();
        let session = auth.setup(&code, "correct horse battery staple").unwrap();
        state.admin_auth = Arc::new(Mutex::new(auth));
        (state, session)
    }

    async fn request(
        app: &axum::Router,
        method: &str,
        path: &str,
        session: Option<&str>,
        if_match: Option<&str>,
        body: Option<String>,
    ) -> (StatusCode, HeaderMap, Value) {
        let mut builder = axum::http::Request::builder()
            .method(method)
            .uri(path)
            .header("host", "somaris.test")
            .header("origin", "http://somaris.test");
        if let Some(session) = session {
            builder = builder.header(
                header::COOKIE,
                format!("{}={session}", super::super::ADMIN_SESSION_COOKIE),
            );
        }
        if let Some(if_match) = if_match {
            builder = builder.header(header::IF_MATCH, if_match);
        }
        if body.is_some() {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
        }
        let response = app
            .clone()
            .oneshot(
                builder
                    .body(body.map_or_else(Body::empty, Body::from))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, headers, body)
    }

    fn preview_body() -> String {
        json!({
            "source_url":"https://raw.githubusercontent.com/example/somaris-config/main/config.json"
        })
        .to_string()
    }

    #[tokio::test]
    async fn config_sync_preview_requires_admin_and_never_fetches_without_persistent_state() {
        let state = AppState::new();
        let transport = Arc::new(FixtureTransport::new(fixture("warn")));
        state.config_sync.set_transport(transport.clone());
        let (state, session) = authenticated_state(state).await;
        let app = super::super::router(state);

        let (status, _, _) = request(
            &app,
            "POST",
            "/api/control/v1/config-sync/preview",
            None,
            None,
            Some(preview_body()),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);

        let (status, _, _) = request(
            &app,
            "POST",
            "/api/control/v1/config-sync/preview",
            Some(&session),
            None,
            Some(preview_body()),
        )
        .await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(transport.calls(), 0);

        let mut demo_state = AppState::new();
        demo_state.demo_mode = true;
        demo_state.config_sync.set_transport(transport.clone());
        let demo_app = super::super::router(demo_state);
        let (status, _, _) = request(
            &demo_app,
            "POST",
            "/api/control/v1/config-sync/preview",
            None,
            None,
            Some(preview_body()),
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(transport.calls(), 0);
    }

    #[tokio::test]
    async fn demo_mode_does_not_start_the_persistent_config_sync_worker() {
        let directory = tempfile::tempdir().unwrap();
        let mut state = AppState::from_data_path_with_environment(
            directory.path().join("state.json"),
            HashMap::new(),
        )
        .await
        .unwrap();
        let transport = Arc::new(FixtureTransport::new(fixture("warn")));
        state.config_sync.set_transport(transport.clone());
        state.demo_mode = true;

        state.config_sync.start_worker(state.clone());

        assert_eq!(transport.calls(), 0);
    }

    #[tokio::test]
    async fn server_preview_accepts_text_plain_portable_v2_example() {
        let directory = tempfile::tempdir().unwrap();
        let state = AppState::from_data_path_with_environment(
            directory.path().join("state.json"),
            HashMap::new(),
        )
        .await
        .unwrap();
        let transport = Arc::new(FixtureTransport::new(RawHttpResponse {
            status: 200,
            content_type: Some("text/plain; charset=utf-8".to_owned()),
            retry_after: None,
            body: include_bytes!("../../examples/portable-config-v2.json").to_vec(),
        }));
        state.config_sync.set_transport(transport.clone());
        let (state, session) = authenticated_state(state).await;
        let app = super::super::router(state);
        let source_url =
            "https://raw.githubusercontent.com/example/somaris-config/commit/config.json";
        let body = json!({
            "source_url": source_url
        })
        .to_string();

        let (status, _, preview) = request(
            &app,
            "POST",
            "/api/control/v1/config-sync/preview",
            Some(&session),
            None,
            Some(body),
        )
        .await;

        assert_eq!(status, StatusCode::OK);
        assert_eq!(preview["data"]["source_schema_version"], 2);
        assert_eq!(preview["data"]["source_url"], source_url);
        assert_eq!(transport.calls(), 1);
    }

    #[tokio::test]
    async fn preview_is_server_digest_bound_and_enable_rejects_source_drift() {
        let directory = tempfile::tempdir().unwrap();
        let data_path = directory.path().join("state.json");
        let state = AppState::from_data_path_with_environment(data_path, HashMap::new())
            .await
            .unwrap();
        let transport = Arc::new(FixtureTransport::new(fixture("info")));
        state.config_sync.set_transport(transport.clone());
        let (state, session) = authenticated_state(state).await;
        let app = super::super::router(state);

        let (status, _, preview) = request(
            &app,
            "POST",
            "/api/control/v1/config-sync/preview",
            Some(&session),
            None,
            Some(preview_body()),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(transport.calls(), 1);
        assert_eq!(
            preview["data"]["service_sha256"],
            service_digest(&PortableConfig::parse_bytes(&fixture("info").body).unwrap()).unwrap()
        );

        let (status, status_headers, _) = request(
            &app,
            "GET",
            "/api/control/v1/config-sync",
            Some(&session),
            None,
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let etag = status_headers[header::ETAG].to_str().unwrap().to_owned();
        transport.set_response(fixture("warn"));
        let enable = json!({
            "enabled":true,
            "source_url":"https://raw.githubusercontent.com/example/somaris-config/main/config.json",
            "source_sha256":preview["data"]["source_sha256"],
            "service_sha256":preview["data"]["service_sha256"],
            "settings_revision":preview["data"]["settings_revision"],
            "configuration_sha256":preview["data"]["configuration_sha256"]
        })
        .to_string();
        let (status, _, body) = request(
            &app,
            "PUT",
            "/api/control/v1/config-sync",
            Some(&session),
            Some(&etag),
            Some(enable),
        )
        .await;
        assert_eq!(status, StatusCode::PRECONDITION_FAILED);
        assert_eq!(body["error"]["code"], "config_sync_source_changed");
        assert_eq!(transport.calls(), 2);
    }

    #[tokio::test]
    async fn persistent_worker_applies_one_fixture_and_records_its_baseline() {
        let directory = tempfile::tempdir().unwrap();
        let data_path = directory.path().join("state.json");
        let state = AppState::from_data_path_with_environment(data_path, HashMap::new())
            .await
            .unwrap();
        let response = fixture("warn");
        let config = PortableConfig::parse_bytes(&response.body).unwrap();
        let source_sha256 = hex::encode(Sha256::digest(&response.body));
        let service_sha256 = service_digest(&config).unwrap();
        let scope = SyncWriteScope::all_portable();
        let snapshot = configuration_snapshot(&state).await.unwrap();
        let baseline = managed_projection(&snapshot.portable, &scope).unwrap();
        let transport = Arc::new(FixtureTransport::new(response));
        state.config_sync.set_transport(transport.clone());
        let candidate = ConfigSyncState {
            management_revision: 1,
            status: ConfigSyncStatus::Checking,
            baseline: Some(baseline),
            policy: crate::config_sync::ConfigSyncPolicy {
                enabled: true,
                source_url: Some(
                    "https://raw.githubusercontent.com/example/somaris-config/main/config.json"
                        .to_owned(),
                ),
                scope: scope.clone(),
                approval: Some(ConfigSyncApproval {
                    source_sha256,
                    service_sha256,
                    settings_revision: snapshot.revision,
                    management_revision: 1,
                }),
            },
            ..ConfigSyncState::default()
        };
        state
            .config_sync
            .save_candidate(candidate, Some(0))
            .await
            .unwrap();

        state.config_sync.start_worker(state.clone());
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let status = state.config_sync.snapshot().await.unwrap().status;
                if status == ConfigSyncStatus::Applied || status == ConfigSyncStatus::UpToDate {
                    break status;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the fixture worker should complete one check");

        let current = configuration_snapshot(&state).await.unwrap();
        let current_config = serde_json::to_value(current.portable).unwrap();
        assert_eq!(current_config["settings"]["log_level"], "warn");
        assert_eq!(transport.calls(), 1);
        let sync_state = state.config_sync.snapshot().await.unwrap();
        assert_eq!(sync_state.status, ConfigSyncStatus::Applied);
        assert!(sync_state.pending_intent.is_none());
        let checked_at = sync_state.last_checked_at.expect("successful check time");
        assert_eq!(
            sync_state.next_check_at,
            Some(checked_at + chrono::Duration::hours(24))
        );
        assert_eq!(
            sync_state.baseline.as_ref().unwrap()["settings"]["log_level"],
            "warn"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
        assert_eq!(transport.calls(), 1, "a fresh check is not repeated early");
    }

    #[tokio::test]
    async fn failed_state_save_keeps_a_pending_configuration_change_check() {
        let directory = tempfile::tempdir().unwrap();
        let data_path = directory.path().join("state.json");
        let state = AppState::from_data_path_with_environment(data_path.clone(), HashMap::new())
            .await
            .unwrap();
        let response = fixture("info");
        let config = PortableConfig::parse_bytes(&response.body).unwrap();
        let scope = SyncWriteScope::all_portable();
        let snapshot = configuration_snapshot(&state).await.unwrap();
        let source_sha256 = hex::encode(Sha256::digest(&response.body));
        let service_sha256 = service_digest(&config).unwrap();
        let candidate = ConfigSyncState {
            management_revision: 1,
            status: ConfigSyncStatus::UpToDate,
            next_check_at: Some(Utc::now() + chrono::Duration::hours(1)),
            baseline: Some(managed_projection(&snapshot.portable, &scope).unwrap()),
            last_source_sha256: Some(source_sha256.clone()),
            last_service_sha256: Some(service_sha256.clone()),
            policy: crate::config_sync::ConfigSyncPolicy {
                enabled: true,
                source_url: Some(
                    "https://raw.githubusercontent.com/example/somaris-config/main/config.json"
                        .to_owned(),
                ),
                scope,
                approval: Some(ConfigSyncApproval {
                    source_sha256,
                    service_sha256,
                    settings_revision: snapshot.revision,
                    management_revision: 1,
                }),
            },
            ..ConfigSyncState::default()
        };
        state
            .config_sync
            .save_candidate(candidate, Some(0))
            .await
            .unwrap();

        state.config_sync.notify_configuration_changed();
        let sync_path = data_path.with_file_name("config-sync.json");
        std::fs::remove_file(&sync_path).unwrap();
        std::fs::create_dir(&sync_path).unwrap();
        let current = state.config_sync.snapshot().await.unwrap();
        assert_eq!(
            state
                .config_sync
                .save_candidate(current, Some(1))
                .await
                .unwrap_err(),
            ConfigSyncRuntimeError::Storage
        );

        assert!(state.config_sync.has_pending_check());
    }

    #[tokio::test]
    async fn unchanged_source_surfaces_local_drift_instead_of_reporting_up_to_date() {
        let directory = tempfile::tempdir().unwrap();
        let data_path = directory.path().join("state.json");
        let document = crate::settings::SettingsDocument {
            log_level: Some("error".to_owned()),
            history_api_enabled: Some(true),
            ..crate::settings::SettingsDocument::default()
        };
        std::fs::write(
            directory.path().join("settings.json"),
            serde_json::to_vec_pretty(&document).unwrap(),
        )
        .unwrap();
        let state = AppState::from_data_path_with_environment(data_path, HashMap::new())
            .await
            .unwrap();
        let mut response = fixture("info");
        let mut source: serde_json::Value = serde_json::from_slice(&response.body).unwrap();
        source["settings"]["history_api_enabled"] = json!(false);
        response.body = serde_json::to_vec(&source).unwrap();
        let config = PortableConfig::parse_bytes(&response.body).unwrap();
        let scope = SyncWriteScope::all_portable();
        let transport = Arc::new(FixtureTransport::new(response.clone()));
        state.config_sync.set_transport(transport.clone());
        let candidate = ConfigSyncState {
            management_revision: 1,
            status: ConfigSyncStatus::Checking,
            baseline: Some(
                json!({"settings":{"log_level":"info","history_api_enabled":true},"rooms":{}}),
            ),
            policy: crate::config_sync::ConfigSyncPolicy {
                enabled: true,
                source_url: Some(
                    "https://raw.githubusercontent.com/example/somaris-config/main/config.json"
                        .to_owned(),
                ),
                scope,
                approval: Some(ConfigSyncApproval {
                    source_sha256: hex::encode(Sha256::digest(&response.body)),
                    service_sha256: service_digest(&config).unwrap(),
                    settings_revision: 0,
                    management_revision: 1,
                }),
            },
            ..ConfigSyncState::default()
        };
        state
            .config_sync
            .save_candidate(candidate, Some(0))
            .await
            .unwrap();

        state.config_sync.start_worker(state.clone());
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let sync_state = state.config_sync.snapshot().await.unwrap();
                if sync_state.status == ConfigSyncStatus::LocalConflict {
                    break sync_state;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("unchanged upstream must not hide a manual managed-field edit");

        let sync_state = state.config_sync.snapshot().await.unwrap();
        assert_eq!(
            sync_state.last_error_code.as_deref(),
            Some("local_conflict")
        );
        assert_eq!(transport.calls(), 1);
        let snapshot = configuration_snapshot(&state).await.unwrap();
        assert_eq!(
            snapshot.portable.settings.log_level.as_deref(),
            Some("error")
        );
        assert_eq!(snapshot.portable.settings.history_api_enabled, Some(true));
    }

    async fn state_with_pending_intent(
        log_level: &str,
        baseline_level: &str,
        target_level: &str,
    ) -> (tempfile::TempDir, AppState) {
        let directory = tempfile::tempdir().unwrap();
        let data_path = directory.path().join("state.json");
        let document = crate::settings::SettingsDocument {
            log_level: Some(log_level.to_owned()),
            ..crate::settings::SettingsDocument::default()
        };
        std::fs::write(
            directory.path().join("settings.json"),
            serde_json::to_vec_pretty(&document).unwrap(),
        )
        .unwrap();
        let state = AppState::from_data_path_with_environment(data_path, HashMap::new())
            .await
            .unwrap();
        let scope = SyncWriteScope {
            settings: std::collections::BTreeSet::from(["log_level".to_owned()]),
            room_configuration: false,
        };
        let baseline = json!({"settings":{"log_level":baseline_level},"rooms":{}});
        let target = json!({"settings":{"log_level":target_level},"rooms":{}});
        let candidate = ConfigSyncState {
            management_revision: 1,
            status: ConfigSyncStatus::Checking,
            baseline: Some(baseline.clone()),
            policy: crate::config_sync::ConfigSyncPolicy {
                enabled: true,
                source_url: Some(
                    "https://raw.githubusercontent.com/example/somaris-config/main/config.json"
                        .to_owned(),
                ),
                scope: scope.clone(),
                approval: Some(ConfigSyncApproval {
                    source_sha256: "a".repeat(64),
                    service_sha256: "b".repeat(64),
                    settings_revision: 0,
                    management_revision: 1,
                }),
            },
            pending_intent: Some(ConfigSyncApplyIntent {
                source_sha256: "a".repeat(64),
                service_sha256: "b".repeat(64),
                managed_projection: target.clone(),
                baseline_projection: target,
                settings_revision: 0,
                management_revision: 1,
            }),
            ..ConfigSyncState::default()
        };
        state
            .config_sync
            .save_candidate(candidate, Some(0))
            .await
            .unwrap();
        (directory, state)
    }

    #[tokio::test]
    async fn restart_reconciles_a_committed_legacy_intent_before_pausing() {
        let (_directory, state) = state_with_pending_intent("warn", "info", "warn").await;
        let transport = Arc::new(FixtureTransport::new(fixture("warn")));
        state.config_sync.set_transport(transport.clone());
        state.config_sync.start_worker(state.clone());

        tokio::time::timeout(Duration::from_secs(1), async {
            loop {
                let sync_state = state.config_sync.snapshot().await.unwrap();
                if sync_state.status == ConfigSyncStatus::Paused
                    && sync_state.pending_intent.is_none()
                    && sync_state.last_error_code.as_deref() == Some("scope_review_required")
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the startup worker should reconcile and pause the legacy policy");
        assert_eq!(transport.calls(), 0);
    }

    #[tokio::test]
    async fn restart_pauses_and_retains_intent_when_durable_files_are_mixed() {
        let (_directory, state) = state_with_pending_intent("error", "info", "warn").await;
        let transport = Arc::new(FixtureTransport::new(fixture("warn")));
        state.config_sync.set_transport(transport.clone());
        state.config_sync.start_worker(state.clone());

        tokio::time::timeout(Duration::from_secs(1), async {
            loop {
                let sync_state = state.config_sync.snapshot().await.unwrap();
                if sync_state.status == ConfigSyncStatus::Paused {
                    break sync_state;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the startup worker should fail closed on an unknown outcome");
        let sync_state = state.config_sync.snapshot().await.unwrap();
        assert!(!sync_state.policy.enabled);
        assert!(sync_state.pending_intent.is_some());
        assert_eq!(
            sync_state.last_error_code.as_deref(),
            Some("commit_outcome_unknown")
        );
        assert_eq!(transport.calls(), 0);
    }

    #[tokio::test]
    async fn manual_edit_during_fetch_cancels_stale_result_and_reports_drift_conflict() {
        let directory = tempfile::tempdir().unwrap();
        let data_path = directory.path().join("state.json");
        let document = crate::settings::SettingsDocument {
            log_level: Some("info".to_owned()),
            ..crate::settings::SettingsDocument::default()
        };
        std::fs::write(
            directory.path().join("settings.json"),
            serde_json::to_vec_pretty(&document).unwrap(),
        )
        .unwrap();
        let state = AppState::from_data_path_with_environment(data_path, HashMap::new())
            .await
            .unwrap();
        let response = fixture("warn");
        let config = PortableConfig::parse_bytes(&response.body).unwrap();
        let scope = SyncWriteScope::all_portable();
        let snapshot = configuration_snapshot(&state).await.unwrap();
        let baseline = managed_projection(&snapshot.portable, &scope).unwrap();
        let transport = Arc::new(BlockingFixtureTransport::new(response.clone()));
        state.config_sync.set_transport(transport.clone());
        let candidate = ConfigSyncState {
            management_revision: 1,
            status: ConfigSyncStatus::Checking,
            baseline: Some(baseline),
            policy: crate::config_sync::ConfigSyncPolicy {
                enabled: true,
                source_url: Some(
                    "https://raw.githubusercontent.com/example/somaris-config/main/config.json"
                        .to_owned(),
                ),
                scope,
                approval: Some(ConfigSyncApproval {
                    source_sha256: hex::encode(Sha256::digest(&response.body)),
                    service_sha256: service_digest(&config).unwrap(),
                    settings_revision: snapshot.revision,
                    management_revision: 1,
                }),
            },
            ..ConfigSyncState::default()
        };
        state
            .config_sync
            .save_candidate(candidate, Some(0))
            .await
            .unwrap();
        let (state, session) = authenticated_state(state).await;
        state.config_sync.start_worker(state.clone());
        tokio::time::timeout(
            Duration::from_secs(1),
            transport.first_request_started.notified(),
        )
        .await
        .expect("the first synthetic fetch should start");

        let app = super::super::router(state.clone());
        let (status, settings_headers, _) = request(
            &app,
            "GET",
            "/api/control/v1/settings",
            Some(&session),
            None,
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let (status, _, _) = request(
            &app,
            "PUT",
            "/api/control/v1/settings",
            Some(&session),
            Some(settings_headers[header::ETAG].to_str().unwrap()),
            Some(json!({"log_level":"error"}).to_string()),
        )
        .await;
        assert_eq!(status, StatusCode::OK);

        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if state.config_sync.snapshot().await.unwrap().status
                    == ConfigSyncStatus::LocalConflict
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the worker should recheck and detect overlapping local drift");
        let current = configuration_snapshot(&state).await.unwrap();
        assert_eq!(
            serde_json::to_value(current.portable).unwrap()["settings"]["log_level"],
            "error"
        );
        assert_eq!(transport.calls.load(Ordering::Acquire), 2);
    }
}
