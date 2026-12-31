use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    fs,
    io::{self, Read, Write},
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::{Path, PathBuf},
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    time::{Duration as StdDuration, Instant},
};

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

use self::config_sync_service::ConfigSyncRuntime;
use self::portable_import_service::{PortableImportError, PortableImportService};
use crate::{
    auth::{AdminAuth, AuthFailure},
    ble::{
        BleAdapter, BleAttemptTimings, BleCommandControl, BleFailure, BleFailureCause,
        BleFailureStage, BleObservation, BleScanControl, BtleplugAdapter, MotorSpeedReadbackStatus,
        SOMA_MANUFACTURER_ID, decode_ba71_voltage, encode_soma_payload, parse_soma_payload,
    },
    controller::ServiceAction,
    integration::{
        BlindCommand, BlindDriver, BlindMotion, BlindObservation, DeviceCapabilities,
        DriverFailure, DriverFailureKind, DriverRegistry, StateChange, StateChangePublisher,
    },
    portable_config::{
        MAX_PORTABLE_CONFIG_BYTES, PORTABLE_CONFIG_SUPPORTED_IMPORT_VERSIONS,
        PORTABLE_CONFIG_VERSION, PortableConfig,
    },
    rooms::{Room, RoomDirectory, RoomError, RoomId, RoomPresentation, validate_room_name},
    settings::{self, SettingsDocument},
    simulator::{
        BatteryState, MAX_SIMULATOR_TRAVEL_RATE_PERCENT_PER_SECOND,
        MIN_SIMULATOR_TRAVEL_RATE_PERCENT_PER_SECOND, SimulatorMotor, SimulatorProfile,
        SimulatorScenario, SimulatorWriteOutcome, WirelessProfile, simulator_rssi,
    },
    startup_config::{
        ApplicationMode, DemoScenarioTemplate, StartupConfigStatus,
        load_configured_from_environment, resolved_demo_mode,
    },
};
use axum::{
    Json, Router,
    body::{Body, Bytes},
    extract::{
        ConnectInfo, DefaultBodyLimit, FromRequestParts, OriginalUri, Path as RoutePath, Query,
        State,
        rejection::{JsonRejection, QueryRejection},
    },
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, patch, post, put},
};
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use futures_util::stream::StreamExt;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::sync::{Mutex, RwLock, Semaphore, broadcast, mpsc, watch};
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    trace::TraceLayer,
};
use url::Url;
use uuid::Uuid;

mod config_sync_service;
mod portable_import_service;

const OPENAPI_JSON: &str = include_str!("../openapi.json");
static OPENAPI_JSON_ETAG: OnceLock<String> = OnceLock::new();
static DOCS_ETAG: OnceLock<String> = OnceLock::new();
static OPENAPI_YAML: OnceLock<String> = OnceLock::new();
static OPENAPI_YAML_ETAG: OnceLock<String> = OnceLock::new();
const DOCS_HTML: &str = r##"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Somaris API reference</title>
  <style>
    :root { color-scheme: light dark; font: 16px/1.5 system-ui, sans-serif; }
    body { margin: 0 auto; max-width: 960px; padding: 2rem 1.25rem; }
    h1 { margin-bottom: .25rem; }
    nav { margin: 1rem 0 2rem; }
    a { color: #1683d8; }
    .operation { border-top: 1px solid #8886; padding: 1rem 0; }
    .method { display: inline-block; min-width: 4.5rem; font-weight: 700; }
    code { overflow-wrap: anywhere; }
    .description { margin: .5rem 0 0 5rem; white-space: pre-wrap; }
    #status { color: #a33; }
  </style>
</head>
<body>
  <header>
    <h1>OpenAPI reference</h1>
    <p>Somaris API operations and descriptions.</p>
    <nav><a href="/openapi.json">OpenAPI JSON</a> · <a href="/openapi.yaml">OpenAPI YAML</a></nav>
  </header>
  <p id="status" role="status"></p>
  <main id="operations"></main>
  <script type="module" src="/ui/api-docs.mjs"></script>
</body>
</html>
"##;
const SIMULATOR_ID: &str = "simulator-1";
const SECOND_SIMULATOR_ID: &str = "simulator-2";
const SIMULATOR_NAME: &str = "Somaris Simulator 1";
const SECOND_SIMULATOR_NAME: &str = "Somaris Simulator 2";
const DEMO_SIMULATOR_IDS: [&str; 4] = [
    SIMULATOR_ID,
    SECOND_SIMULATOR_ID,
    "simulator-3",
    "simulator-4",
];
const DEMO_SESSION_COOKIE: &str = "somaris-demo-session";
const MAX_DEMO_SESSIONS: usize = 32;
const DEMO_SESSION_IDLE_TIMEOUT: StdDuration = StdDuration::from_secs(30 * 60);
const DEMO_SESSION_COOKIE_MAX_AGE_SECONDS: u64 = 2 * 60 * 60;
const ADMIN_SESSION_COOKIE: &str = "somaris-admin-session";
const ADMIN_SESSION_COOKIE_MAX_AGE_SECONDS: u64 = 12 * 60 * 60;
type LogLevelReloader = Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>;
const MAX_DEMO_COMMANDS: usize = 128;
const MAX_DEMO_BATCHES: usize = 64;
const MAX_DEMO_HISTORY: usize = 5_000;
const MAX_SIMULATOR_ENROLLMENTS: usize = 2;
const MAX_LAN_INTEGRATION_ENROLLMENTS: usize = 32;
const MAX_CONCURRENT_LAN_ENROLLMENT_PROBES: usize = 4;
const MAX_COMMANDS: usize = 1000;
const MAX_BATCH_TARGETS: usize = MAX_COMMANDS;
const MAX_BATCHES: usize = 1000;
const MAX_DISCOVERED_DEVICES: usize = 1024;
const MAX_AUDIT_ENTRIES: usize = 30;
const SCAN_RESTART_DELAY: std::time::Duration = std::time::Duration::from_millis(50);
const COMMAND_EXECUTION_TIMEOUT: StdDuration = StdDuration::from_secs(45);
const COMMAND_CLEANUP_GRACE: StdDuration = StdDuration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QueueConfig {
    pub max_outstanding_commands: usize,
    pub max_queued_per_device: usize,
    pub adapter_concurrency: usize,
    pub adapter_scan_window_ms: u64,
    pub queue_wait_timeout_seconds: i64,
}

impl Default for QueueConfig {
    fn default() -> Self {
        Self {
            max_outstanding_commands: 1000,
            max_queued_per_device: 32,
            adapter_concurrency: 1,
            adapter_scan_window_ms: 1_000,
            queue_wait_timeout_seconds: 120,
        }
    }
}

impl QueueConfig {
    fn validate(self) -> Result<Self, String> {
        if self.max_outstanding_commands == 0 || self.max_outstanding_commands > MAX_COMMANDS {
            return Err(format!(
                "max_outstanding_commands must be between 1 and {MAX_COMMANDS}"
            ));
        }
        if self.max_queued_per_device == 0
            || self.max_queued_per_device > self.max_outstanding_commands
        {
            return Err(
                "max_queued_per_device must be between 1 and max_outstanding_commands".into(),
            );
        }
        if self.adapter_concurrency == 0 || self.adapter_concurrency > 64 {
            return Err("adapter_concurrency must be between 1 and 64".into());
        }
        if !(100..=10_000).contains(&self.adapter_scan_window_ms) {
            return Err("adapter_scan_window_ms must be between 100 and 10000".into());
        }
        if !(1..=86_400).contains(&self.queue_wait_timeout_seconds) {
            return Err("queue_wait_timeout_seconds must be between 1 and 86400".into());
        }
        Ok(self)
    }
}

fn parse_allowed_origins(value: &str) -> Result<Vec<HeaderValue>, String> {
    if value.trim().is_empty() {
        return Ok(Vec::new());
    }
    value
        .split(',')
        .map(str::trim)
        .map(|origin| {
            if origin.is_empty() {
                return Err("SOMARIS_ALLOWED_ORIGINS cannot contain an empty entry".into());
            }
            let url =
                Url::parse(origin).map_err(|_| format!("Invalid allowed origin: {origin}"))?;
            if !matches!(url.scheme(), "http" | "https")
                || url.host().is_none()
                || !url.username().is_empty()
                || url.password().is_some()
                || url.path() != "/"
                || url.query().is_some()
                || url.fragment().is_some()
            {
                return Err(format!("Allowed origin must be an HTTP origin: {origin}"));
            }
            url.origin()
                .ascii_serialization()
                .parse::<HeaderValue>()
                .map_err(|_| format!("Invalid allowed origin: {origin}"))
        })
        .collect()
}

fn invalid_configuration(message: String) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

fn parse_hardware_disabled_environment() -> io::Result<bool> {
    let Some(value) = std::env::var_os("SOMARIS_HARDWARE_DISABLED") else {
        return Ok(false);
    };
    match value.to_string_lossy().trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "on" => Ok(true),
        "0" | "false" | "off" => Ok(false),
        _ => Err(invalid_configuration(
            "SOMARIS_HARDWARE_DISABLED must be true or false".into(),
        )),
    }
}

#[derive(Clone)]
pub struct AppState {
    inner: Arc<Mutex<Inner>>,
    device_locks: Arc<Mutex<HashMap<String, Arc<Semaphore>>>>,
    command_controls: Arc<Mutex<HashMap<String, BleCommandControl>>>,
    background_read_controls: Arc<Mutex<HashMap<String, Vec<BackgroundReadControl>>>>,
    adapter_slots: Arc<Semaphore>,
    pending_adapter_commands: watch::Sender<usize>,
    scan_window_generation: watch::Sender<u64>,
    ble_adapter: Arc<RwLock<Option<Arc<dyn BleAdapter>>>>,
    blind_drivers: Arc<DriverRegistry>,
    integration_poll_attempts: Arc<Mutex<HashMap<String, Instant>>>,
    integration_enrollment_probes: Arc<Semaphore>,
    ble_enabled: bool,
    queue_config: Arc<std::sync::RwLock<QueueConfig>>,
    allowed_origins: Arc<std::sync::RwLock<Vec<HeaderValue>>>,
    settings_document: Arc<RwLock<SettingsDocument>>,
    configuration_write_lock: Arc<Mutex<()>>,
    configuration_revision: Arc<AtomicU64>,
    settings_environment: Arc<HashMap<String, String>>,
    settings_path: Option<PathBuf>,
    admin_auth: Arc<Mutex<AdminAuth>>,
    log_level_reloader: Arc<std::sync::RwLock<Option<LogLevelReloader>>>,
    started_at: DateTime<Utc>,
    started: Instant,
    history_storage_path: Option<PathBuf>,
    history_persist_lock: Arc<Mutex<()>>,
    history_revision: Arc<AtomicU64>,
    history_persisted_cursor: Arc<AtomicU64>,
    history_persisted_count: Arc<AtomicUsize>,
    history_api_enabled: Arc<AtomicBool>,
    data_path: Option<PathBuf>,
    config_sync: ConfigSyncRuntime,
    state_changes: StateChangePublisher,
    demo_mode: bool,
    hardware_disabled: bool,
    startup_config_status: StartupConfigStatus,
    demo_template: DemoScenarioTemplate,
    demo_sessions: Option<Arc<Mutex<DemoSessionStore>>>,
    background_cancel: watch::Sender<bool>,
    retained_command_limit: usize,
    retained_batch_limit: usize,
    history_limit: Arc<std::sync::RwLock<usize>>,
}

struct AppStartupInputs {
    selection: Option<crate::startup_config::StartupSelection>,
    legacy_demo_override: bool,
    hardware_disabled: bool,
    data_directory: Option<PathBuf>,
    explicit_history_path: Option<PathBuf>,
    settings_environment: HashMap<String, String>,
    driver: Option<Arc<dyn BlindDriver>>,
    ble_adapter: Option<Arc<dyn BleAdapter>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum BackgroundReadKind {
    Battery,
    MotorSettings,
}

struct BackgroundReadControl {
    kind: BackgroundReadKind,
    control: BleCommandControl,
}

#[derive(Default)]
struct DemoSessionStore {
    sessions: HashMap<String, DemoSession>,
}

struct DemoSession {
    state: AppState,
    last_activity: Instant,
}

fn prune_expired_demo_sessions(store: &mut DemoSessionStore, now: Instant) {
    store.sessions.retain(|_, session| {
        let active = now.duration_since(session.last_activity) < DEMO_SESSION_IDLE_TIMEOUT;
        if !active {
            session.state.background_cancel.send_replace(true);
        }
        active
    });
}

/// Request-scoped service state. In demo mode the extractor resolves the
/// visitor's opaque cookie to an isolated in-memory state context.
struct RequestState(AppState);

impl FromRequestParts<AppState> for RequestState {
    type Rejection = Response;

    async fn from_request_parts(
        parts: &mut axum::http::request::Parts,
        app: &AppState,
    ) -> Result<Self, Self::Rejection> {
        if !app.demo_mode {
            return Ok(Self(app.clone()));
        }
        let session_id = demo_cookie_value(&parts.headers).ok_or_else(|| {
            error_response(
                StatusCode::UNAUTHORIZED,
                "demo_session_expired",
                "Your demo session has expired. Reload the page to start a fresh demo.",
            )
        })?;
        app.resolve_demo_session_state(session_id)
            .await
            .map(Self)
            .ok_or_else(|| {
                error_response(
                    StatusCode::UNAUTHORIZED,
                    "demo_session_expired",
                    "Your demo session has expired. Reload the page to start a fresh demo.",
                )
            })
    }
}

struct AuthClientIp(IpAddr);

impl FromRequestParts<AppState> for AuthClientIp {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(
        parts: &mut axum::http::request::Parts,
        _app: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let client_ip = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map_or(IpAddr::V4(Ipv4Addr::LOCALHOST), |ConnectInfo(address)| {
                address.ip()
            });
        Ok(Self(client_ip))
    }
}

struct AdapterCommandWaiter {
    pending: watch::Sender<usize>,
}

impl AdapterCommandWaiter {
    fn new(pending: watch::Sender<usize>) -> Self {
        pending.send_modify(|count| *count = count.saturating_add(1));
        Self { pending }
    }
}

impl Drop for AdapterCommandWaiter {
    fn drop(&mut self) {
        self.pending
            .send_modify(|count| *count = count.saturating_sub(1));
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Inner {
    simulator_enabled: bool,
    simulator: Device,
    simulator_config: SimulatorConfig,
    #[serde(default)]
    simulator_two: Option<Device>,
    #[serde(default)]
    simulator_two_config: Option<SimulatorConfig>,
    #[serde(default)]
    extra_simulators: HashMap<String, ExtraSimulator>,
    #[serde(default)]
    rooms: RoomDirectory,
    enrollments: HashMap<String, Enrollment>,
    commands: HashMap<String, Command>,
    command_idempotency: HashMap<String, String>,
    batches: HashMap<String, Batch>,
    batch_idempotency: HashMap<String, String>,
    #[serde(default)]
    audit_log: VecDeque<AuditEntry>,
    /// Persist calibration status so a restart cannot silently re-enable ordinary movement.
    #[serde(default)]
    calibration_sessions: HashMap<String, CalibrationSessionStatus>,
    // Kept in memory for movement feedback and in an append-only sidecar.
    // Legacy snapshots may still contain it and are migrated on load.
    #[serde(default)]
    history: VecDeque<HistoryObservation>,
    #[serde(skip)]
    latest_history_by_device: HashMap<String, HistoryObservation>,
    next_cursor: u64,
    scanner: ScannerCounters,
    #[serde(skip)]
    devices: HashMap<String, Device>,
    #[serde(skip)]
    integration_observations: HashMap<String, IntegrationObservation>,
}

#[derive(Debug, Clone, Copy)]
struct IntegrationObservation {
    state: BlindObservation,
    observed_at: DateTime<Utc>,
    poll_failed: bool,
}

#[derive(Serialize)]
struct DurableStateSnapshot<'a> {
    simulator_enabled: bool,
    simulator: &'a Device,
    simulator_config: &'a SimulatorConfig,
    simulator_two: &'a Option<Device>,
    simulator_two_config: &'a Option<SimulatorConfig>,
    extra_simulators: &'a HashMap<String, ExtraSimulator>,
    rooms: &'a RoomDirectory,
    enrollments: &'a HashMap<String, Enrollment>,
    commands: &'a HashMap<String, Command>,
    command_idempotency: &'a HashMap<String, String>,
    batches: &'a HashMap<String, Batch>,
    batch_idempotency: &'a HashMap<String, String>,
    audit_log: &'a VecDeque<AuditEntry>,
    calibration_sessions: &'a HashMap<String, CalibrationSessionStatus>,
    next_cursor: u64,
    scanner: &'a ScannerCounters,
}

impl<'a> DurableStateSnapshot<'a> {
    fn without_history(inner: &'a Inner) -> Self {
        Self {
            simulator_enabled: inner.simulator_enabled,
            simulator: &inner.simulator,
            simulator_config: &inner.simulator_config,
            simulator_two: &inner.simulator_two,
            simulator_two_config: &inner.simulator_two_config,
            extra_simulators: &inner.extra_simulators,
            rooms: &inner.rooms,
            enrollments: &inner.enrollments,
            commands: &inner.commands,
            command_idempotency: &inner.command_idempotency,
            batches: &inner.batches,
            batch_idempotency: &inner.batch_idempotency,
            audit_log: &inner.audit_log,
            calibration_sessions: &inner.calibration_sessions,
            next_cursor: inner.next_cursor,
            scanner: &inner.scanner,
        }
    }
}

fn serialize_durable_state(
    inner: &Inner,
    history_is_separate: bool,
) -> Result<Vec<u8>, serde_json::Error> {
    if history_is_separate {
        serde_json::to_vec_pretty(&DurableStateSnapshot::without_history(inner))
    } else {
        serde_json::to_vec_pretty(inner)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ExtraSimulator {
    device: Device,
    config: SimulatorConfig,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum CalibrationSessionStatus {
    Starting,
    Active,
    Stopping,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(default)]
struct SimulatorConfig {
    scenario: SimulatorScenario,
    wireless_profile: WirelessProfile,
    battery_state: BatteryState,
    battery_percent_estimate: u8,
    travel_rate_percent_per_second: u8,
    #[serde(default)]
    motor: SimulatorMotor,
    connection_delay_ms: u64,
    write_response_delay_ms: u64,
    telemetry_paused: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct ScannerCounters {
    #[serde(default)]
    status: String,
    #[serde(default)]
    adapter_available: bool,
    #[serde(default)]
    scan_active: bool,
    #[serde(default)]
    last_scan_started_at: Option<DateTime<Utc>>,
    #[serde(default)]
    last_advertisement_at: Option<DateTime<Utc>>,
    #[serde(default)]
    last_error_at: Option<DateTime<Utc>>,
    #[serde(default)]
    last_error_code: Option<String>,
    retry_count: u64,
    error_count: u64,
    #[serde(default)]
    adapter_recovery_count: u64,
    #[serde(default)]
    last_adapter_recovered_at: Option<DateTime<Utc>>,
    advertisements_seen: u64,
    observations_stored: u64,
    malformed_payload_count: u64,
    unsupported_version_count: u64,
}

impl ScannerCounters {
    fn unavailable() -> Self {
        Self {
            status: "unavailable".into(),
            adapter_available: false,
            scan_active: false,
            last_scan_started_at: None,
            last_advertisement_at: None,
            last_error_at: None,
            last_error_code: Some("adapter_unavailable".into()),
            retry_count: 0,
            error_count: 0,
            adapter_recovery_count: 0,
            last_adapter_recovered_at: None,
            advertisements_seen: 0,
            observations_stored: 0,
            malformed_payload_count: 0,
            unsupported_version_count: 0,
        }
    }
}

impl AppState {
    /// Subscribe to best-effort state-change notifications. A lagged receiver
    /// must resynchronize by reading the managed-device and command APIs.
    pub fn subscribe_state_changes(&self) -> broadcast::Receiver<StateChange> {
        self.state_changes.subscribe()
    }

    /// Read an authoritative, immutable snapshot of enrolled devices.
    pub async fn managed_devices_snapshot(&self) -> Vec<ManagedDevice> {
        let mut inner = self.inner.lock().await;
        let now = Utc::now();
        prune_registry(&mut inner, now);
        let mut devices: Vec<_> = inner
            .enrollments
            .values()
            .cloned()
            .map(|enrollment| managed_with_batch_eligibility(&inner, enrollment, now))
            .collect();
        devices.sort_by(|left, right| left.enrollment.label.cmp(&right.enrollment.label));
        devices
    }

    async fn refresh_integration_observations(&self, only_device_id: Option<&str>, force: bool) {
        if !self.physical_hardware_enabled() {
            return;
        }
        let now = Utc::now();
        let targets = {
            let inner = self.inner.lock().await;
            inner
                .enrollments
                .values()
                .filter(|enrollment| {
                    only_device_id.is_none_or(|id| id == enrollment.id)
                        && enrollment.driver_id.is_some()
                        && enrollment.driver_config.is_some()
                        && (force
                            || inner
                                .integration_observations
                                .get(&enrollment.id)
                                .is_none_or(|observation| {
                                    now.signed_duration_since(observation.observed_at)
                                        >= ChronoDuration::seconds(5)
                                }))
                })
                .filter_map(|enrollment| {
                    Some((
                        enrollment.id.clone(),
                        enrollment.driver_id.clone()?,
                        enrollment.driver_config.clone()?,
                    ))
                })
                .collect::<Vec<_>>()
        };

        let results = futures_util::stream::iter(targets)
            .map(|(device_id, driver_id, config)| async move {
                let should_attempt = {
                    let mut attempts = self.integration_poll_attempts.lock().await;
                    let should_attempt = force
                        || attempts
                            .get(&device_id)
                            .is_none_or(|attempt| attempt.elapsed() >= StdDuration::from_secs(5));
                    if should_attempt {
                        attempts.insert(device_id.clone(), Instant::now());
                    }
                    should_attempt
                };
                if !should_attempt {
                    return None;
                }
                let driver = self.blind_drivers.get(&driver_id)?;
                let result =
                    tokio::time::timeout(StdDuration::from_secs(5), driver.observe(&config)).await;
                Some((device_id, driver_id, config, result))
            })
            .buffer_unordered(8)
            .collect::<Vec<_>>()
            .await;

        for (device_id, driver_id, config, result) in results.into_iter().flatten() {
            let mut inner = self.inner.lock().await;
            let still_same_device = inner.enrollments.get(&device_id).is_some_and(|enrollment| {
                enrollment.driver_id.as_deref() == Some(driver_id.as_str())
                    && enrollment.driver_config.as_ref() == Some(&config)
            });
            if !still_same_device {
                continue;
            }
            let changed = match result {
                Ok(Ok(observation)) => {
                    let changed =
                        inner
                            .integration_observations
                            .get(&device_id)
                            .is_none_or(|previous| {
                                previous.state != observation || previous.poll_failed
                            });
                    inner.integration_observations.insert(
                        device_id,
                        IntegrationObservation {
                            state: observation,
                            observed_at: Utc::now(),
                            poll_failed: false,
                        },
                    );
                    changed
                }
                Ok(Err(_)) | Err(_) => inner
                    .integration_observations
                    .get_mut(&device_id)
                    .is_some_and(|previous| {
                        let changed = !previous.poll_failed;
                        previous.poll_failed = true;
                        changed
                    }),
            };
            if changed {
                self.state_changes.publish();
            }
        }
    }

    fn pending_history(&self, history: &VecDeque<HistoryObservation>) -> Vec<HistoryObservation> {
        let cursor = self.history_persisted_cursor.load(Ordering::Acquire);
        let first = history.partition_point(|record| record.cursor <= cursor);
        history.iter().skip(first).cloned().collect()
    }

    pub fn new() -> Self {
        Self::configured(true, None, None)
    }

    fn queue_config_snapshot(&self) -> QueueConfig {
        *self
            .queue_config
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn history_limit(&self) -> usize {
        *self
            .history_limit
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn allowed_origins_snapshot(&self) -> Vec<HeaderValue> {
        self.allowed_origins
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn with_history_path(path: impl Into<PathBuf>) -> Self {
        Self::configured(true, Some(path.into()), None)
    }

    /// Configure an isolated, simulator-only demo service.
    pub fn with_demo_mode(mut self) -> Self {
        self.demo_mode = true;
        self.ble_enabled = false;
        self.history_storage_path = None;
        self.data_path = None;
        self.retained_command_limit = MAX_DEMO_COMMANDS;
        self.retained_batch_limit = MAX_DEMO_BATCHES;
        *self
            .history_limit
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = MAX_DEMO_HISTORY;
        self.history_api_enabled.store(false, Ordering::Release);
        self.demo_sessions = Some(Arc::new(Mutex::new(DemoSessionStore::default())));
        {
            let mut queue = self
                .queue_config
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            queue.max_outstanding_commands = 32;
            queue.max_queued_per_device = 8;
        }
        self.adapter_slots = Arc::new(Semaphore::new(
            self.queue_config_snapshot().adapter_concurrency,
        ));
        let mut inner = self
            .inner
            .try_lock()
            .expect("new service state is not locked");
        inner.simulator_enabled = true;
        seed_demo_household(&mut inner, Utc::now(), &self.demo_template);
        drop(inner);
        self
    }

    /// Apply a deployment-owned policy that prevents every physical device path.
    /// Simulator operations remain available in standard mode.
    pub fn with_hardware_disabled(mut self) -> Self {
        self.hardware_disabled = true;
        self.ble_enabled = false;
        self
    }

    fn physical_hardware_enabled(&self) -> bool {
        !self.demo_mode && !self.hardware_disabled
    }

    /// Construct a demo-mode service for embedded use and deterministic tests.
    pub fn demo() -> Self {
        Self::new().with_demo_mode()
    }

    pub fn with_queue_config(mut self, config: QueueConfig) -> Result<Self, String> {
        let config = config.validate()?;
        self.adapter_slots = Arc::new(Semaphore::new(config.adapter_concurrency));
        *self
            .queue_config
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = config;
        Ok(self)
    }

    pub fn with_ble_adapter(mut self, adapter: Arc<dyn BleAdapter>) -> Self {
        self.ble_adapter = Arc::new(RwLock::new(Some(adapter)));
        self.ble_enabled = self.physical_hardware_enabled();
        self
    }

    /// Register an additional in-process provider without changing the command
    /// API or queue. A provider with the same ID replaces the built-in one,
    /// which also makes deterministic test doubles possible.
    pub fn with_blind_driver(mut self, driver: Arc<dyn BlindDriver>) -> Self {
        Arc::make_mut(&mut self.blind_drivers).register(driver);
        self
    }

    pub fn with_allowed_origins<I, S>(self, origins: I) -> Result<Self, String>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let values = origins
            .into_iter()
            .map(|origin| origin.as_ref().to_owned())
            .collect::<Vec<_>>();
        *self
            .allowed_origins
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) =
            parse_allowed_origins(&values.join(","))?;
        Ok(self)
    }

    pub async fn from_data_path(path: impl Into<PathBuf>) -> io::Result<Self> {
        Self::from_data_path_with_environment(path.into(), settings::process_environment()).await
    }

    async fn from_data_path_with_environment(
        data_path: PathBuf,
        settings_environment: HashMap<String, String>,
    ) -> io::Result<Self> {
        let settings_path = data_path.with_file_name("settings.json");
        let settings_document = SettingsDocument::load(&settings_path)?;
        let resolved = settings::resolve(&settings_document, &settings_environment)
            .map_err(invalid_configuration)?;
        let values = resolved.values;
        let history_path = values
            .history_api_enabled
            .value
            .then(|| data_path.with_extension("history.jsonl"));
        let mut state = Self::configured(
            values.simulator_enabled.value,
            history_path,
            Some(data_path.clone()),
        );
        state = state
            .with_queue_config(QueueConfig {
                max_outstanding_commands: values.queue_max_outstanding.value,
                max_queued_per_device: values.queue_max_queued_per_device.value,
                adapter_concurrency: values.adapter_concurrency.value,
                adapter_scan_window_ms: values.adapter_scan_window_ms.value,
                queue_wait_timeout_seconds: values.queue_wait_timeout_seconds.value as i64,
            })
            .map_err(invalid_configuration)?;
        state = state
            .with_allowed_origins(values.allowed_origins.value.iter())
            .map_err(invalid_configuration)?;
        *state
            .history_limit
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = values.history_retention.value;
        state.settings_document = Arc::new(RwLock::new(settings_document));
        state.settings_environment = Arc::new(settings_environment);
        state.settings_path = Some(settings_path);
        state.admin_auth = Arc::new(Mutex::new(AdminAuth::load(Some(
            data_path.with_file_name("admin-auth.json"),
        ))?));
        state.load_history_file().await?;
        state.load_durable_state().await?;
        state.resume_queued_commands().await;
        Ok(state)
    }

    pub async fn from_environment() -> io::Result<Self> {
        // Resolve and validate the source before touching persistent settings,
        // authentication state, adapters, or background tasks. A configured
        // but unavailable source is a startup error, never a standard-mode fallback.
        let startup_selection = load_configured_from_environment().await?;
        let legacy_demo_override = std::env::var("SOMARIS_DEMO_MODE")
            .map(|value| {
                matches!(
                    value.trim().to_ascii_lowercase().as_str(),
                    "1" | "true" | "on"
                )
            })
            .unwrap_or(false);
        let hardware_disabled = parse_hardware_disabled_environment()?;
        let data_directory = std::env::var_os("SOMARIS_DATA_DIR").map(PathBuf::from);
        let explicit_history_path = std::env::var_os("SOMARIS_HISTORY_PATH").map(PathBuf::from);
        Self::from_startup_selection(AppStartupInputs {
            selection: startup_selection,
            legacy_demo_override,
            hardware_disabled,
            data_directory,
            explicit_history_path,
            settings_environment: settings::process_environment(),
            driver: None,
            ble_adapter: None,
        })
        .await
    }

    async fn from_startup_selection(inputs: AppStartupInputs) -> io::Result<Self> {
        let AppStartupInputs {
            selection: startup_selection,
            legacy_demo_override,
            hardware_disabled,
            data_directory,
            explicit_history_path,
            settings_environment,
            driver,
            ble_adapter,
        } = inputs;
        let demo_mode = resolved_demo_mode(startup_selection.as_ref(), legacy_demo_override);
        let mut startup_config_status = startup_selection
            .as_ref()
            .map(|selection| selection.status.clone())
            .unwrap_or_else(|| StartupConfigStatus::legacy(legacy_demo_override));
        startup_config_status.legacy_demo_override = legacy_demo_override;
        let demo_template = startup_selection
            .map(|selection| selection.demo_template)
            .unwrap_or_else(DemoScenarioTemplate::built_in);
        let data_path = (!demo_mode).then(|| {
            data_directory
                .as_ref()
                .map(|path| path.join("state.json"))
                .unwrap_or_else(|| PathBuf::from("data/state.json"))
        });
        let settings_path = data_path
            .as_ref()
            .map(|path| path.with_file_name("settings.json"));
        let auth_path = data_path
            .as_ref()
            .map(|path| path.with_file_name("admin-auth.json"));
        let settings_document = settings_path
            .as_deref()
            .map(SettingsDocument::load)
            .transpose()?
            .unwrap_or_default();
        let resolved = settings::resolve(&settings_document, &settings_environment)
            .map_err(invalid_configuration)?;
        let values = resolved.values;
        let simulator_enabled = demo_mode || values.simulator_enabled.value;
        let history_path = (!demo_mode && values.history_api_enabled.value).then(|| {
            explicit_history_path.unwrap_or_else(|| {
                data_path
                    .as_ref()
                    .map(|path| path.with_extension("history.jsonl"))
                    .unwrap_or_else(|| PathBuf::from("data/history.jsonl"))
            })
        });
        let queue_config = QueueConfig {
            max_outstanding_commands: values.queue_max_outstanding.value,
            max_queued_per_device: values.queue_max_queued_per_device.value,
            adapter_concurrency: values.adapter_concurrency.value,
            adapter_scan_window_ms: values.adapter_scan_window_ms.value,
            queue_wait_timeout_seconds: values.queue_wait_timeout_seconds.value as i64,
        };
        let mut state = Self::configured(simulator_enabled, history_path, data_path);
        state.hardware_disabled = hardware_disabled;
        state.startup_config_status = startup_config_status;
        state.demo_template = demo_template;
        state = state
            .with_queue_config(queue_config)
            .map_err(invalid_configuration)?;
        state = state
            .with_allowed_origins(values.allowed_origins.value.iter())
            .map_err(invalid_configuration)?;
        *state
            .history_limit
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = values.history_retention.value;
        state.settings_document = Arc::new(RwLock::new(settings_document));
        state.settings_environment = Arc::new(settings_environment);
        state.settings_path = settings_path;
        state.admin_auth = Arc::new(Mutex::new(AdminAuth::load(auth_path)?));
        if demo_mode {
            state = state.with_demo_mode();
        } else if !hardware_disabled {
            state.ble_enabled = true;
        }
        if let Some(driver) = driver {
            state = state.with_blind_driver(driver);
        }
        if let Some(adapter) = ble_adapter {
            state = state.with_ble_adapter(adapter);
        }
        state.load_history_file().await?;
        state.load_durable_state().await?;
        state.disable_queued_physical_commands().await?;
        state.resume_queued_commands().await;
        Ok(state)
    }

    pub async fn log_admin_setup_code(&self) {
        if let Some(code) = self.admin_auth.lock().await.setup_code() {
            tracing::warn!(setup_code = %code, "Somaris admin setup code; enter it on the Settings page");
        }
    }

    pub async fn install_log_level_reloader<F>(&self, reloader: F)
    where
        F: Fn(&str) -> Result<(), String> + Send + Sync + 'static,
    {
        let reloader: LogLevelReloader = Arc::new(reloader);
        *self
            .log_level_reloader
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(reloader.clone());
        let document = self.settings_document.read().await;
        if let Ok(settings) = settings::resolve(&document, &self.settings_environment)
            && settings.values.log_level.source != settings::SettingSource::Environment
            && let Err(error) = reloader(&settings.values.log_level.value)
        {
            tracing::warn!(%error, "Could not apply configured log level");
        }
    }

    fn configured(
        simulator_enabled: bool,
        history_path: Option<PathBuf>,
        data_path: Option<PathBuf>,
    ) -> Self {
        let started_at = Utc::now();
        let history_api_enabled = history_path.is_some();
        let history_storage_path = history_path.clone().or_else(|| {
            data_path
                .as_ref()
                .map(|path| path.with_extension("history.jsonl"))
        });
        let simulator = make_simulated_device(SIMULATOR_ID, SIMULATOR_NAME, started_at);
        let simulator_two = Some(make_simulated_device(
            SECOND_SIMULATOR_ID,
            SECOND_SIMULATOR_NAME,
            started_at,
        ));
        let mut simulator_config = SimulatorConfig::default();
        simulator_config.motor.reset(100, 100, started_at);
        let mut simulator_two_config = SimulatorConfig::default();
        simulator_two_config.motor.reset(100, 100, started_at);
        let mut inner = Inner {
            simulator_enabled,
            simulator,
            simulator_config,
            simulator_two,
            simulator_two_config: Some(simulator_two_config),
            extra_simulators: HashMap::new(),
            rooms: RoomDirectory::new(),
            enrollments: HashMap::new(),
            commands: HashMap::new(),
            command_idempotency: HashMap::new(),
            batches: HashMap::new(),
            batch_idempotency: HashMap::new(),
            audit_log: VecDeque::new(),
            calibration_sessions: HashMap::new(),
            history: VecDeque::new(),
            latest_history_by_device: HashMap::new(),
            next_cursor: 1,
            scanner: ScannerCounters::unavailable(),
            devices: HashMap::new(),
            integration_observations: HashMap::new(),
        };
        if let Some(path) = &history_storage_path {
            inner.history = read_history(path).unwrap_or_default().into();
            inner.next_cursor = inner
                .history
                .back()
                .map(|record| record.cursor.saturating_add(1))
                .unwrap_or(1);
        }
        inner.latest_history_by_device = inner
            .history
            .iter()
            .map(|record| (record.device_id.clone(), record.clone()))
            .collect();
        let history_persisted_cursor = inner.history.back().map_or(0, |record| record.cursor);
        let history_persisted_count = inner.history.len();
        let queue_config = QueueConfig::default();
        let settings_path = data_path
            .as_ref()
            .map(|path| path.with_file_name("settings.json"));
        let (pending_adapter_commands, _) = watch::channel(0_usize);
        let (scan_window_generation, _) = watch::channel(0_u64);
        let (background_cancel, _) = watch::channel(false);
        let config_sync = ConfigSyncRuntime::new(
            data_path
                .as_ref()
                .map(|path| path.with_file_name("config-sync.json")),
        );
        Self {
            inner: Arc::new(Mutex::new(inner)),
            device_locks: Arc::new(Mutex::new(HashMap::new())),
            command_controls: Arc::new(Mutex::new(HashMap::new())),
            background_read_controls: Arc::new(Mutex::new(HashMap::new())),
            adapter_slots: Arc::new(Semaphore::new(queue_config.adapter_concurrency)),
            pending_adapter_commands,
            scan_window_generation,
            ble_adapter: Arc::new(RwLock::new(None)),
            blind_drivers: Arc::new(DriverRegistry::with_builtins()),
            integration_poll_attempts: Arc::new(Mutex::new(HashMap::new())),
            integration_enrollment_probes: Arc::new(Semaphore::new(
                MAX_CONCURRENT_LAN_ENROLLMENT_PROBES,
            )),
            ble_enabled: false,
            queue_config: Arc::new(std::sync::RwLock::new(queue_config)),
            allowed_origins: Arc::new(std::sync::RwLock::new(Vec::new())),
            settings_document: Arc::new(RwLock::new(SettingsDocument::default())),
            configuration_write_lock: Arc::new(Mutex::new(())),
            configuration_revision: Arc::new(AtomicU64::new(0)),
            settings_environment: Arc::new(HashMap::new()),
            settings_path,
            admin_auth: Arc::new(Mutex::new(AdminAuth::memory())),
            log_level_reloader: Arc::new(std::sync::RwLock::new(None)),
            started_at,
            started: Instant::now(),
            history_storage_path,
            history_persist_lock: Arc::new(Mutex::new(())),
            history_revision: Arc::new(AtomicU64::new(0)),
            history_persisted_cursor: Arc::new(AtomicU64::new(history_persisted_cursor)),
            history_persisted_count: Arc::new(AtomicUsize::new(history_persisted_count)),
            history_api_enabled: Arc::new(AtomicBool::new(history_api_enabled)),
            data_path,
            config_sync,
            state_changes: StateChangePublisher::default(),
            demo_mode: false,
            hardware_disabled: false,
            startup_config_status: StartupConfigStatus::legacy(false),
            demo_template: DemoScenarioTemplate::built_in(),
            demo_sessions: None,
            background_cancel,
            retained_command_limit: MAX_COMMANDS,
            retained_batch_limit: MAX_BATCHES,
            history_limit: Arc::new(std::sync::RwLock::new(50_000)),
        }
    }

    fn new_demo_session_state(&self) -> AppState {
        let mut state = Self::configured(true, None, None);
        state.demo_mode = true;
        state.ble_enabled = false;
        state.hardware_disabled = self.hardware_disabled;
        state.startup_config_status = self.startup_config_status.clone();
        state.demo_template = self.demo_template.clone();
        let queue_config = self.queue_config_snapshot();
        state.queue_config = Arc::new(std::sync::RwLock::new(queue_config));
        state.adapter_slots = Arc::new(Semaphore::new(queue_config.adapter_concurrency));
        state.allowed_origins = Arc::new(std::sync::RwLock::new(self.allowed_origins_snapshot()));
        state.retained_command_limit = MAX_DEMO_COMMANDS;
        state.retained_batch_limit = MAX_DEMO_BATCHES;
        *state
            .history_limit
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = MAX_DEMO_HISTORY;
        state.history_api_enabled.store(false, Ordering::Release);
        let mut inner = state
            .inner
            .try_lock()
            .expect("new session state is not locked");
        seed_demo_household(&mut inner, Utc::now(), &state.demo_template);
        drop(inner);
        state
    }

    async fn resolve_demo_session_state(&self, session_id: &str) -> Option<AppState> {
        let sessions = self.demo_sessions.as_ref()?;
        let now = Instant::now();
        let mut store = sessions.lock().await;
        prune_expired_demo_sessions(&mut store, now);
        let session = store.sessions.get_mut(session_id)?;
        session.last_activity = now;
        Some(session.state.clone())
    }

    async fn create_or_refresh_demo_session(
        &self,
        headers: &HeaderMap,
    ) -> Result<(String, AppState), Box<Response>> {
        let Some(sessions) = &self.demo_sessions else {
            return Err(Box::new(error_response(
                StatusCode::NOT_FOUND,
                "demo_mode_disabled",
                "Demo sessions are not enabled on this service.",
            )));
        };
        let now = Instant::now();
        let requested_id = demo_cookie_value(headers);
        let mut store = sessions.lock().await;
        prune_expired_demo_sessions(&mut store, now);
        if let Some(session_id) = requested_id
            && let Some(session) = store.sessions.get_mut(session_id)
        {
            session.last_activity = now;
            return Ok((session_id.to_owned(), session.state.clone()));
        }
        if store.sessions.len() >= MAX_DEMO_SESSIONS {
            return Err(Box::new(error_response(
                StatusCode::SERVICE_UNAVAILABLE,
                "demo_session_capacity",
                "The demo is busy. Please try again in a few minutes.",
            )));
        }
        let session_id = Uuid::new_v4().to_string();
        let state = self.new_demo_session_state();
        store.sessions.insert(
            session_id.clone(),
            DemoSession {
                state: state.clone(),
                last_activity: now,
            },
        );
        drop(store);
        state.spawn_background_tasks();
        Ok((session_id, state))
    }

    async fn load_durable_state(&self) -> io::Result<()> {
        let Some(path) = &self.data_path else {
            return Ok(());
        };
        if !path.exists() {
            return Ok(());
        }
        let mut file = open_private_file(path, false)?;
        let mut content = Vec::new();
        file.read_to_end(&mut content)?;
        let mut persisted: Inner = serde_json::from_slice(&content)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        migrate_legacy_room_assignments(&mut persisted)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        let now = Utc::now();
        initialize_simulators(&mut persisted, now);
        let mut guard = self.inner.lock().await;
        // The append-only history sidecar is authoritative over the legacy
        // copy embedded in state.json. Import that legacy copy once when the
        // sidecar is empty, then keep it out of all future core snapshots.
        if self.history_storage_path.is_some() && !guard.history.is_empty() {
            persisted.history = std::mem::take(&mut guard.history);
            persisted.next_cursor = guard.next_cursor;
        } else if let Some(history_path) = &self.history_storage_path
            && !persisted.history.is_empty()
        {
            let mut bytes = Vec::new();
            for record in &persisted.history {
                serde_json::to_writer(&mut bytes, record)
                    .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
                bytes.push(b'\n');
            }
            let append_path = history_path.clone();
            tokio::task::spawn_blocking(move || append_and_sync(&append_path, &bytes))
                .await
                .map_err(io::Error::other)??;
            self.history_persisted_cursor.store(
                persisted.history.back().map_or(0, |record| record.cursor),
                Ordering::Release,
            );
            self.history_persisted_count
                .store(persisted.history.len(), Ordering::Release);
        }
        persisted.simulator_enabled = guard.simulator_enabled;
        persisted.scanner = ScannerCounters::unavailable();
        for command in persisted.commands.values_mut() {
            if command.status == CommandStatus::Connecting {
                command.status = CommandStatus::OutcomeUnknown;
                command.write_state = WriteState::PossiblySent;
                command.retryable = false;
                command.error_code = Some("outcome_unknown".into());
                command.failure_stage = Some("service_recovery".into());
                command.completed_at = Some(now);
                if let Some(attempt) = command
                    .attempts
                    .iter_mut()
                    .rev()
                    .find(|attempt| attempt.completed_at.is_none())
                {
                    attempt.phase = "service_recovery".into();
                    attempt.completed_at = Some(now);
                    attempt.duration_ms = Some(
                        now.signed_duration_since(attempt.started_at)
                            .num_milliseconds()
                            .max(0) as u64,
                    );
                    attempt.write_state = WriteState::PossiblySent;
                    attempt.failure_stage = Some("service_recovery".into());
                    attempt.error_code = Some("outcome_unknown".into());
                }
            }
        }
        let calibration_commands: Vec<_> = persisted
            .commands
            .values()
            .filter(|command| {
                matches!(
                    command.action,
                    Action::CalibrationStart | Action::CalibrationStop
                ) && !matches!(
                    command.status,
                    CommandStatus::Queued | CommandStatus::Connecting
                )
            })
            .map(|command| command.id.clone())
            .collect();
        for command_id in calibration_commands {
            update_calibration_session(&mut persisted, &command_id);
        }
        let completed_commands: Vec<_> = persisted
            .commands
            .values()
            .filter_map(|command| {
                command.completed_at.map(|completed_at| {
                    (
                        command.id.clone(),
                        command_status_text(command.status).to_owned(),
                        completed_at,
                    )
                })
            })
            .collect();
        for (id, status, completed_at) in completed_commands {
            update_activity_status(&mut persisted, &id, &status, completed_at);
        }
        trim_audit_log(&mut persisted);
        refresh_simulators_after_start(&mut persisted, now);
        *guard = persisted;
        guard.latest_history_by_device = guard
            .history
            .iter()
            .map(|record| (record.device_id.clone(), record.clone()))
            .collect();
        self.persist(&guard)
            .await
            .map_err(|_| io::Error::other("Could not persist recovered Somaris state."))?;
        Ok(())
    }

    async fn load_history_file(&self) -> io::Result<()> {
        let Some(path) = &self.history_storage_path else {
            return Ok(());
        };
        let mut history = read_history(path)?;
        let original_len = history.len();
        let mut inner = self.inner.lock().await;
        inner.next_cursor = history
            .last()
            .map(|record| record.cursor.saturating_add(1))
            .unwrap_or(1);
        inner.history = history.into();
        prune_history(&mut inner, self.history_limit());
        inner.latest_history_by_device = inner
            .history
            .iter()
            .map(|record| (record.device_id.clone(), record.clone()))
            .collect();
        history = inner.history.iter().cloned().collect();
        let retained_count = history.len();
        drop(inner);
        if retained_count < original_len {
            let path = path.clone();
            let bytes = serialize_history(&history)?;
            tokio::task::spawn_blocking(move || atomic_write(&path, &bytes))
                .await
                .map_err(io::Error::other)??;
        }
        self.history_persisted_cursor.store(
            history.last().map_or(0, |record| record.cursor),
            Ordering::Release,
        );
        self.history_persisted_count
            .store(retained_count, Ordering::Release);
        Ok(())
    }

    async fn persist(&self, inner: &Inner) -> Result<(), ()> {
        self.persist_with_operation(inner, "state_update").await
    }

    async fn persist_with_operation(
        &self,
        inner: &Inner,
        operation: &'static str,
    ) -> Result<(), ()> {
        let Some(path) = &self.data_path else {
            self.state_changes.publish();
            return Ok(());
        };
        let persist_started = Instant::now();
        let serialization_started = Instant::now();
        let serialized = if self.history_storage_path.is_some() {
            serde_json::to_vec_pretty(&DurableStateSnapshot::without_history(inner))
        } else {
            serde_json::to_vec_pretty(inner)
        };
        let bytes = match serialized {
            Ok(bytes) => bytes,
            Err(error) => {
                let serialization_ms = serialization_started.elapsed().as_millis() as u64;
                let total_ms = persist_started.elapsed().as_millis() as u64;
                tracing::warn!(
                    target: "somaris::persistence",
                    operation,
                    serialization_ms,
                    total_ms,
                    %error,
                    "Durable state serialization failed"
                );
                return Err(());
            }
        };
        let serialization_ms = serialization_started.elapsed().as_millis() as u64;
        let state_bytes = bytes.len();
        let path = path.clone();
        let durable_write_started = Instant::now();
        let write_result = tokio::task::spawn_blocking(move || atomic_write(&path, &bytes)).await;
        let durable_write_ms = durable_write_started.elapsed().as_millis() as u64;
        let total_ms = persist_started.elapsed().as_millis() as u64;
        let write_result = match write_result {
            Ok(Ok(())) => Ok(()),
            Ok(Err(error)) => {
                tracing::warn!(
                    target: "somaris::persistence",
                    operation,
                    state_bytes,
                    serialization_ms,
                    durable_write_ms,
                    total_ms,
                    %error,
                    "Durable state write failed"
                );
                Err(())
            }
            Err(error) => {
                tracing::warn!(
                    target: "somaris::persistence",
                    operation,
                    state_bytes,
                    serialization_ms,
                    durable_write_ms,
                    total_ms,
                    %error,
                    "Durable state write task failed"
                );
                Err(())
            }
        };
        write_result?;
        if total_ms >= 500 {
            tracing::warn!(
                target: "somaris::persistence",
                operation,
                state_bytes,
                serialization_ms,
                durable_write_ms,
                total_ms,
                "Durable state persistence was slow"
            );
        } else {
            tracing::debug!(
                target: "somaris::persistence",
                operation,
                state_bytes,
                serialization_ms,
                durable_write_ms,
                total_ms,
                "Durable state persisted"
            );
        }
        self.state_changes.publish();
        Ok(())
    }

    async fn persist_history(
        &self,
        history: &[HistoryObservation],
        revision: u64,
    ) -> Result<(), ()> {
        let Some(path) = &self.history_storage_path else {
            return Ok(());
        };
        // Coalesce nearby scanner and simulator updates. A newer revision owns
        // the flush and carries every not-yet-persisted cursor.
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        let _persist_guard = self.history_persist_lock.lock().await;
        if self.history_revision.load(Ordering::Acquire) != revision {
            return Ok(());
        }
        let persisted_cursor = self.history_persisted_cursor.load(Ordering::Acquire);
        let first_pending = history.partition_point(|record| record.cursor <= persisted_cursor);
        let pending = &history[first_pending..];
        if pending.is_empty() {
            return Ok(());
        }
        let mut bytes = Vec::new();
        for record in pending {
            serde_json::to_writer(&mut bytes, record).map_err(|_| ())?;
            bytes.push(b'\n');
        }
        let path = path.clone();
        let append_path = path.clone();
        tokio::task::spawn_blocking(move || append_and_sync(&append_path, &bytes))
            .await
            .map_err(|_| ())?
            .map_err(|_| ())?;
        let final_cursor = pending
            .last()
            .map_or(persisted_cursor, |record| record.cursor);
        let persisted_count = self
            .history_persisted_count
            .fetch_add(pending.len(), Ordering::AcqRel)
            + pending.len();
        self.history_persisted_cursor
            .store(final_cursor, Ordering::Release);

        // Keep an append-only hot path, and compact only after a bounded amount
        // of history has accumulated beyond the in-memory retention window.
        let retention = self.history_limit();
        if persisted_count > retention.saturating_add(1_000) {
            let compact_path = path.clone();
            let compacted_count = tokio::task::spawn_blocking(move || {
                let mut records = read_history(&compact_path)?;
                if records.len() > retention {
                    let remove = records.len() - retention;
                    records.drain(0..remove);
                    let compacted = serialize_history(&records)?;
                    atomic_write(&compact_path, &compacted)?;
                }
                Ok::<usize, io::Error>(records.len())
            })
            .await
            .map_err(|_| ())?
            .map_err(|_| ())?;
            self.history_persisted_count
                .store(compacted_count, Ordering::Release);
        }
        Ok(())
    }

    async fn resume_queued_commands(&self) {
        let queued: Vec<_> = {
            let inner = self.inner.lock().await;
            inner
                .commands
                .values()
                .filter(|command| {
                    command.status == CommandStatus::Queued
                        && (self.physical_hardware_enabled()
                            || inner
                                .enrollments
                                .get(&command.managed_device_id)
                                .is_some_and(|enrollment| enrollment.is_simulated))
                })
                .map(|command| command.id.clone())
                .collect()
        };
        for id in queued {
            self.command_controls
                .lock()
                .await
                .insert(id.clone(), BleCommandControl::new());
            tokio::spawn(process_command(self.clone(), id));
        }
    }

    async fn disable_queued_physical_commands(&self) -> io::Result<()> {
        if !self.hardware_disabled {
            return Ok(());
        }
        let mut inner = self.inner.lock().await;
        let simulated_enrollments = inner
            .enrollments
            .values()
            .filter(|enrollment| enrollment.is_simulated)
            .map(|enrollment| enrollment.id.clone())
            .collect::<HashSet<_>>();
        let now = Utc::now();
        let command_ids = inner
            .commands
            .values_mut()
            .filter(|command| {
                command.status == CommandStatus::Queued
                    && !simulated_enrollments.contains(&command.managed_device_id)
            })
            .map(|command| {
                command.status = CommandStatus::Cancelled;
                command.completed_at = Some(now);
                command.error_code = Some("hardware_disabled".into());
                command.failure_stage = Some("deployment_policy".into());
                command.write_state = WriteState::NotSent;
                command.retryable = false;
                command.id.clone()
            })
            .collect::<Vec<_>>();
        for command_id in &command_ids {
            update_activity_status(&mut inner, command_id, "cancelled", now);
        }
        if !command_ids.is_empty() {
            self.persist(&inner).await.map_err(|_| {
                io::Error::other("Could not persist the hardware-disabled queue state.")
            })?;
        }
        Ok(())
    }

    pub fn spawn_background_tasks(&self) {
        let state = self.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(1));
            let mut cancelled = state.background_cancel.subscribe();
            let mut last_demo_session_prune = tokio::time::Instant::now();
            loop {
                tokio::select! {
                    _ = interval.tick() => {}
                    changed = cancelled.changed() => {
                        if changed.is_err() || *cancelled.borrow_and_update() {
                            break;
                        }
                        continue;
                    }
                }
                // Keep session cleanup on the simulator task's lifecycle instead of
                // spawning a separate process-lifetime sweeper.
                if state.demo_mode
                    && last_demo_session_prune.elapsed() >= StdDuration::from_secs(60)
                    && let Some(sessions) = &state.demo_sessions
                {
                    let mut store = sessions.lock().await;
                    prune_expired_demo_sessions(&mut store, Instant::now());
                    last_demo_session_prune = tokio::time::Instant::now();
                }
                let history = {
                    let mut inner = state.inner.lock().await;
                    let now = Utc::now();
                    if prune_registry(&mut inner, now) {
                        state.state_changes.publish();
                    }
                    if !inner.simulator_enabled {
                        continue;
                    }
                    let primary_config_before = inner.simulator_config.motor;
                    let primary_before = inner.simulator.position.as_ref().map(|position| {
                        (
                            position.current_closed_percent,
                            position.target_closed_percent,
                        )
                    });
                    {
                        let Inner {
                            simulator,
                            simulator_config,
                            ..
                        } = &mut *inner;
                        advance_simulator(simulator, simulator_config, now);
                    }
                    if !inner.simulator_config.telemetry_paused {
                        inner.simulator.last_seen_at = now;
                    }
                    let second_motor_before = inner.simulator_two_config.map(|config| config.motor);
                    let second_before = inner.simulator_two.as_ref().and_then(|device| {
                        device.position.as_ref().map(|position| {
                            (
                                position.current_closed_percent,
                                position.target_closed_percent,
                            )
                        })
                    });
                    if let Inner {
                        simulator_two: Some(device),
                        simulator_two_config: Some(config),
                        ..
                    } = &mut *inner
                    {
                        advance_simulator(device, config, now);
                        if !config.telemetry_paused {
                            device.last_seen_at = now;
                        }
                    }
                    let mut extra_changed = false;
                    let mut motor_changed = inner
                        .simulator_config
                        .motor
                        .output_state_changed_from(primary_config_before)
                        || inner
                            .simulator_two_config
                            .zip(second_motor_before)
                            .is_some_and(|(config, previous)| {
                                config.motor.output_state_changed_from(previous)
                            });
                    for simulator in inner.extra_simulators.values_mut() {
                        let motor_before = simulator.config.motor;
                        let before = simulator.device.position.as_ref().map(|position| {
                            (
                                position.current_closed_percent,
                                position.target_closed_percent,
                            )
                        });
                        advance_simulator(&mut simulator.device, &mut simulator.config, now);
                        if !simulator.config.telemetry_paused {
                            simulator.device.last_seen_at = now;
                        }
                        motor_changed |= simulator
                            .config
                            .motor
                            .output_state_changed_from(motor_before);
                        let after = simulator.device.position.as_ref().map(|position| {
                            (
                                position.current_closed_percent,
                                position.target_closed_percent,
                            )
                        });
                        extra_changed |= before != after;
                    }
                    let primary_after = inner.simulator.position.as_ref().map(|position| {
                        (
                            position.current_closed_percent,
                            position.target_closed_percent,
                        )
                    });
                    let second_after = inner.simulator_two.as_ref().and_then(|device| {
                        device.position.as_ref().map(|position| {
                            (
                                position.current_closed_percent,
                                position.target_closed_percent,
                            )
                        })
                    });
                    if primary_before != primary_after
                        || second_before != second_after
                        || extra_changed
                        || motor_changed
                    {
                        state.state_changes.publish();
                    }
                    let recorded =
                        record_history(&mut inner, state.history_limit()).unwrap_or(false);
                    if recorded {
                        let revision = state.history_revision.fetch_add(1, Ordering::AcqRel) + 1;
                        Some((state.pending_history(&inner.history), revision))
                    } else {
                        None
                    }
                };
                if let Some((history, revision)) = history {
                    let _ = state.persist_history(&history, revision).await;
                }
            }
        });
        self.config_sync.start_worker(self.clone());
        if self.ble_enabled {
            let scanner_state = self.clone();
            tokio::spawn(async move { scanner_state.scanner_supervisor().await });
            let battery_state = self.clone();
            tokio::spawn(async move { battery_state.battery_poll_loop().await });
        }
    }

    async fn scanner_supervisor(&self) {
        let mut recovering_adapter = false;
        loop {
            let mut adapter = self.ble_adapter.read().await.clone();
            if adapter.is_none() {
                match BtleplugAdapter::new().await {
                    Ok(value) => {
                        let value: Arc<dyn BleAdapter> = Arc::new(value);
                        *self.ble_adapter.write().await = Some(value.clone());
                        adapter = Some(value);
                    }
                    Err(failure) => {
                        let mut inner = self.inner.lock().await;
                        inner.scanner.status = "unavailable".into();
                        inner.scanner.adapter_available = false;
                        inner.scanner.scan_active = false;
                        inner.scanner.retry_count = inner.scanner.retry_count.saturating_add(1);
                        inner.scanner.error_count = inner.scanner.error_count.saturating_add(1);
                        inner.scanner.last_error_at = Some(Utc::now());
                        inner.scanner.last_error_code = Some(ble_failure_code(&failure).into());
                        drop(inner);
                        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                        continue;
                    }
                }
            }

            let Some(adapter) = adapter else { continue };
            let scan_permits = self
                .adapter_slots
                .clone()
                .acquire_many_owned(self.queue_config_snapshot().adapter_concurrency as u32)
                .await;
            let Ok(scan_permit) = scan_permits else {
                tracing::error!("BLE adapter coordination semaphore closed; scanner stopped");
                return;
            };
            let mut command_waiters = self.pending_adapter_commands.subscribe();
            if *command_waiters.borrow_and_update() > 0 {
                drop(scan_permit);
                while *command_waiters.borrow_and_update() > 0 {
                    if command_waiters.changed().await.is_err() {
                        break;
                    }
                }
                continue;
            }
            let (sender, mut receiver) = mpsc::channel(128);
            {
                let mut inner = self.inner.lock().await;
                inner.scanner.status = "scanning".into();
                inner.scanner.adapter_available = true;
                inner.scanner.scan_active = true;
                inner.scanner.last_scan_started_at = Some(Utc::now());
                inner.scanner.last_error_code = None;
            }
            let scan_window = std::time::Duration::from_millis(
                self.queue_config_snapshot().adapter_scan_window_ms,
            );
            let scan_control = BleScanControl::new();
            let scan_task_control = scan_control.clone();
            let mut scan = tokio::spawn(async move {
                adapter
                    .scan_with_control(sender, scan_window, scan_task_control)
                    .await
            });
            let mut scan_result = None;
            loop {
                tokio::select! {
                    biased;
                    result = &mut scan => {
                        scan_result = Some(result);
                        break;
                    }
                    observation = receiver.recv() => match observation {
                        Some(observation) => self.store_ble_observation(observation).await,
                        None => break,
                    },
                    changed = command_waiters.changed() => {
                        if changed.is_err() {
                            break;
                        }
                        if *command_waiters.borrow_and_update() > 0 {
                            scan_control.cancel();
                            break;
                        }
                    }
                }
            }
            if scan_result.is_none() {
                scan_result = Some(scan.await);
            }
            let failure = match scan_result.expect("scan task result should be collected") {
                Ok(Ok(())) => None,
                Ok(Err(failure)) => Some(failure),
                Err(error) => {
                    tracing::error!(%error, "BLE scan task terminated unexpectedly");
                    Some(BleFailure {
                        stage: BleFailureStage::Adapter,
                        cause: None,
                        retryable_before_write: true,
                        write_may_have_been_sent: false,
                        outcome_unknown: false,
                    })
                }
            };
            if failure.is_none() {
                let mut inner = self.inner.lock().await;
                inner.scanner.scan_active = false;
                inner.scanner.status = "available".into();
                inner.scanner.adapter_available = true;
                inner.scanner.last_error_code = None;
                if recovering_adapter {
                    inner.scanner.adapter_recovery_count =
                        inner.scanner.adapter_recovery_count.saturating_add(1);
                    inner.scanner.last_adapter_recovered_at = Some(Utc::now());
                    recovering_adapter = false;
                }
                drop(inner);
                drop(scan_permit);
                self.scan_window_generation
                    .send_modify(|generation| *generation = generation.saturating_add(1));
                tokio::time::sleep(SCAN_RESTART_DELAY).await;
                continue;
            }
            if let Some(failure) = &failure {
                tracing::warn!(
                    stage = failure.stage.as_str(),
                    error_code = ble_failure_code(failure),
                    "BLE scan window failed"
                );
            }
            let adapter_failed = failure
                .as_ref()
                .is_some_and(|failure| failure.stage == BleFailureStage::Adapter);
            if adapter_failed {
                recovering_adapter = true;
            }
            {
                let mut inner = self.inner.lock().await;
                inner.scanner.scan_active = false;
                inner.scanner.status = "unavailable".into();
                inner.scanner.retry_count = inner.scanner.retry_count.saturating_add(1);
                inner.scanner.error_count = inner.scanner.error_count.saturating_add(1);
                inner.scanner.last_error_at = Some(Utc::now());
                inner.scanner.last_error_code = failure
                    .as_ref()
                    .map(|failure| ble_failure_code(failure).to_owned())
                    .or_else(|| Some("scan_ended".into()));
                inner.scanner.adapter_available = false;
            }
            drop(scan_permit);
            if adapter_failed {
                *self.ble_adapter.write().await = None;
            }
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        }
    }

    async fn store_ble_observation(&self, observation: BleObservation) {
        let now = Utc::now();
        let parsed = match parse_soma_payload(&observation.manufacturer_payload) {
            Ok(parsed) => parsed,
            Err(error) => {
                let mut inner = self.inner.lock().await;
                inner.scanner.advertisements_seen =
                    inner.scanner.advertisements_seen.saturating_add(1);
                inner.scanner.last_advertisement_at = Some(now);
                match error {
                    crate::ble::BleDecodeError::UnsupportedVersion(_) => {
                        inner.scanner.unsupported_version_count =
                            inner.scanner.unsupported_version_count.saturating_add(1);
                    }
                    _ => {
                        inner.scanner.malformed_payload_count =
                            inner.scanner.malformed_payload_count.saturating_add(1);
                    }
                }
                return;
            }
        };
        let mut raw_manufacturer_data = SOMA_MANUFACTURER_ID.to_le_bytes().to_vec();
        raw_manufacturer_data.extend_from_slice(&observation.manufacturer_payload);
        let logical_id = logical_id_for_name(&parsed.advertised_name, "soma");
        let persisted_history = {
            let mut inner = self.inner.lock().await;
            inner.scanner.advertisements_seen = inner.scanner.advertisements_seen.saturating_add(1);
            inner.scanner.last_advertisement_at = Some(now);
            prune_registry(&mut inner, now);
            let mut rebound_device = None;
            if !inner.devices.contains_key(&observation.peripheral_id)
                && inner.enrollments.values().any(|enrollment| {
                    !enrollment.is_simulated && enrollment.logical_id == logical_id
                })
            {
                if inner.devices.values().any(|device| {
                    device.freshness == Freshness::Fresh
                        && device.logical_id.as_deref() == Some(logical_id.as_str())
                }) {
                    return;
                }
                let stale_ids: Vec<_> = inner
                    .devices
                    .iter()
                    .filter(|(_, device)| device.logical_id.as_deref() == Some(logical_id.as_str()))
                    .map(|(peripheral_id, _)| peripheral_id.clone())
                    .collect();
                rebound_device = stale_ids
                    .iter()
                    .filter_map(|peripheral_id| inner.devices.get(peripheral_id))
                    .max_by_key(|device| device.last_seen_at)
                    .cloned();
                for peripheral_id in stale_ids {
                    inner.devices.remove(&peripheral_id);
                }
            }
            if inner.devices.len() >= MAX_DISCOVERED_DEVICES
                && !inner.devices.contains_key(&observation.peripheral_id)
            {
                let Some(evicted_ids) = oldest_evictable_devices(&inner, logical_id.as_str())
                else {
                    return;
                };
                for evicted_id in evicted_ids {
                    inner.devices.remove(&evicted_id);
                }
            }
            inner.scanner.observations_stored = inner.scanner.observations_stored.saturating_add(1);
            let previous = inner
                .devices
                .get(&observation.peripheral_id)
                .cloned()
                .or(rebound_device);
            let observation_changed = previous.as_ref().is_none_or(|previous| {
                previous.freshness != Freshness::Fresh
                    || previous.position.as_ref().map(|position| {
                        (
                            position.current_closed_percent,
                            position.target_closed_percent,
                        )
                    }) != Some((parsed.current_closed_percent, parsed.target_closed_percent))
            });
            let id = previous
                .as_ref()
                .map(|device| device.id.clone())
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            let battery =
                previous
                    .map(|device| device.battery)
                    .unwrap_or_else(|| BatteryTelemetry {
                        status: BatteryStatus::NotObserved,
                        voltage_mv: None,
                        percent_estimate: None,
                        observed_at: None,
                        last_attempt_at: None,
                        error_code: None,
                        failure_stage: None,
                        source: None,
                    });
            let device = Device {
                id,
                logical_id: Some(logical_id),
                observed_address: observation.observed_address,
                adapter_device_id: observation.peripheral_id.clone(),
                device_name: observation.device_name,
                advertised_name: parsed.advertised_name,
                rssi_dbm: observation.rssi_dbm,
                last_seen_at: now,
                freshness: Freshness::Fresh,
                source: Source::BleAdvertisement,
                is_simulated: false,
                manufacturer_data_hex: hex::encode(raw_manufacturer_data),
                manufacturer_payload_hex: hex::encode(observation.manufacturer_payload),
                position_status: PositionStatus::Observed,
                position: Some(position_value(
                    parsed.current_closed_percent,
                    parsed.target_closed_percent,
                    now,
                    Source::BleAdvertisement,
                )),
                movement_status: movement_status(
                    parsed.current_closed_percent,
                    parsed.target_closed_percent,
                ),
                battery,
            };
            let mut history_changed = record_history_for_device(&mut inner, &device);
            inner.devices.insert(observation.peripheral_id, device);
            if observation_changed {
                self.state_changes.publish();
            }
            if inner.simulator_enabled {
                let simulators = simulator_snapshots(&inner);
                for simulator in &simulators {
                    history_changed |= record_history_for_device(&mut inner, simulator);
                }
            }
            prune_history(&mut inner, self.history_limit());
            if history_changed {
                let revision = self.history_revision.fetch_add(1, Ordering::AcqRel) + 1;
                Some((self.pending_history(&inner.history), revision))
            } else {
                None
            }
        };
        if let Some((history, revision)) = persisted_history {
            let _ = self.persist_history(&history, revision).await;
        }
    }

    async fn battery_poll_loop(&self) {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(60));
        loop {
            interval.tick().await;
            let adapter = self.ble_adapter.read().await.clone();
            let Some(adapter) = adapter else { continue };
            let now = Utc::now();
            let candidates = {
                let mut inner = self.inner.lock().await;
                prune_registry(&mut inner, now);
                inner
                    .enrollments
                    .values()
                    .filter(|enrollment| !enrollment.is_simulated)
                    .filter_map(|enrollment| {
                        let matches: Vec<_> = inner
                            .devices
                            .values()
                            .filter(|device| {
                                device.logical_id.as_deref() == Some(enrollment.logical_id.as_str())
                                    && device.advertised_name == enrollment.advertised_name
                                    && device.freshness == Freshness::Fresh
                            })
                            .collect();
                        if matches.len() != 1 {
                            return None;
                        }
                        let device = matches[0];
                        let due = battery_read_due(&device.battery, now);
                        due.then(|| {
                            (
                                enrollment.id.clone(),
                                enrollment.logical_id.clone(),
                                enrollment.advertised_name.clone(),
                                device.adapter_device_id.clone(),
                            )
                        })
                    })
                    .collect::<Vec<_>>()
            };
            for (managed_id, logical_id, expected_name, peripheral_id) in candidates {
                if self
                    .poll_battery_candidate(
                        managed_id,
                        logical_id,
                        expected_name,
                        peripheral_id,
                        adapter.clone(),
                    )
                    .await
                {
                    // Let an accepted Stop use the adapter before polling another blind.
                    break;
                }
            }
        }
    }

    async fn poll_battery_candidate(
        &self,
        managed_id: String,
        logical_id: String,
        expected_name: String,
        peripheral_id: String,
        adapter: Arc<dyn BleAdapter>,
    ) -> bool {
        let control = BleCommandControl::new();
        {
            let inner = self.inner.lock().await;
            if inner.commands.values().any(|command| {
                matches!(
                    command.status,
                    CommandStatus::Queued | CommandStatus::Connecting
                ) && inner
                    .enrollments
                    .get(&command.managed_device_id)
                    .is_some_and(|enrollment| {
                        !enrollment.is_simulated && enrollment.driver_id.is_none()
                    })
            }) {
                return true;
            }
            self.register_background_read(&managed_id, &control, BackgroundReadKind::Battery)
                .await;
        }
        let lock = {
            let mut locks = self.device_locks.lock().await;
            locks
                .entry(managed_id.clone())
                .or_insert_with(|| Arc::new(Semaphore::new(1)))
                .clone()
        };
        let preempted = async {
            let _device_permit = tokio::select! {
                biased;
                _ = control.cancelled() => return true,
                permit = lock.acquire_owned() => match permit {
                    Ok(permit) => permit,
                    Err(_) => return false,
                },
            };
            let _adapter_permit = tokio::select! {
                biased;
                _ = control.cancelled() => return true,
                permit = self.adapter_slots.clone().acquire_owned() => match permit {
                    Ok(permit) => permit,
                    Err(_) => return false,
                },
            };
            self.record_battery_attempt(
                &logical_id,
                &peripheral_id,
                expected_name,
                adapter,
                &control,
            )
            .await;
            control.is_cancelled()
        }
        .await;
        self.unregister_background_read(&managed_id, &control).await;
        preempted
    }

    async fn record_battery_attempt(
        &self,
        logical_id: &str,
        peripheral_id: &str,
        expected_name: String,
        adapter: Arc<dyn BleAdapter>,
        control: &BleCommandControl,
    ) {
        let attempted_at = Utc::now();
        let response = adapter
            .read_battery_with_control(peripheral_id, &expected_name, control)
            .await;
        if response
            .as_ref()
            .is_err_and(|failure| failure.stage == BleFailureStage::CommandPreempted)
        {
            return;
        }
        let mut inner = self.inner.lock().await;
        let Some(device) = inner.devices.get_mut(peripheral_id) else {
            return;
        };
        if device.logical_id.as_deref() != Some(logical_id) {
            return;
        }
        device.battery.last_attempt_at = Some(attempted_at);
        device.battery.source = Some(BatterySource::GattBa71);
        match response {
            Ok(bytes) => match decode_ba71_voltage(&bytes) {
                Ok(reading) => {
                    device.battery.status = BatteryStatus::Observed;
                    device.battery.voltage_mv = Some(reading.voltage_mv);
                    device.battery.percent_estimate = Some(reading.percent_estimate);
                    device.battery.observed_at = Some(attempted_at);
                    device.battery.error_code = None;
                    device.battery.failure_stage = None;
                }
                Err(_) => {
                    device.battery.status = BatteryStatus::InvalidValue;
                    device.battery.error_code = Some("invalid_battery_value".into());
                    device.battery.failure_stage = Some("battery_read".into());
                }
            },
            Err(failure) => {
                tracing::warn!(device = %expected_name, stage = failure.stage.as_str(), "Battery telemetry attempt failed");
                device.battery.status = if failure.stage == BleFailureStage::BatteryDiscovery {
                    BatteryStatus::Unsupported
                } else {
                    BatteryStatus::Unavailable
                };
                device.battery.error_code = (device.battery.status == BatteryStatus::Unsupported)
                    .then(|| "ba71_unsupported".into())
                    .or_else(|| Some(ble_failure_code(&failure).into()));
                device.battery.failure_stage = Some(failure.stage.as_str().into());
            }
        }
    }

    async fn preempt_background_read(&self, managed_device_id: &str) {
        let reads = self.background_read_controls.lock().await;
        if let Some(controls) = reads.get(managed_device_id) {
            for control in controls {
                control.control.request_prewrite_cancel();
            }
        }
    }

    async fn preempt_battery_reads(&self) {
        let reads = self.background_read_controls.lock().await;
        for read in reads.values().flatten() {
            if read.kind == BackgroundReadKind::Battery {
                read.control.request_prewrite_cancel();
            }
        }
    }

    async fn register_background_read(
        &self,
        managed_device_id: &str,
        control: &BleCommandControl,
        kind: BackgroundReadKind,
    ) {
        self.background_read_controls
            .lock()
            .await
            .entry(managed_device_id.to_owned())
            .or_default()
            .push(BackgroundReadControl {
                kind,
                control: control.clone(),
            });
    }

    async fn unregister_background_read(
        &self,
        managed_device_id: &str,
        control: &BleCommandControl,
    ) {
        let mut controls = self.background_read_controls.lock().await;
        if let Some(registered) = controls.get_mut(managed_device_id) {
            registered.retain(|candidate| !candidate.control.same_instance(control));
            if registered.is_empty() {
                controls.remove(managed_device_id);
            }
        }
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

impl Default for SimulatorConfig {
    fn default() -> Self {
        let profile = SimulatorProfile::default();
        let (connection_delay_ms, write_response_delay_ms) =
            simulator_profile_delays(profile.wireless_profile);
        Self {
            scenario: profile.scenario,
            wireless_profile: profile.wireless_profile,
            battery_state: profile.battery_state,
            battery_percent_estimate: profile.battery_percent_estimate,
            travel_rate_percent_per_second: profile.travel_rate_percent_per_second,
            motor: SimulatorMotor::uninitialized_with_travel_rate(
                profile.travel_rate_percent_per_second,
            ),
            connection_delay_ms,
            write_response_delay_ms,
            telemetry_paused: profile.scenario == SimulatorScenario::TelemetryPaused,
        }
    }
}

impl SimulatorConfig {
    fn synchronize_motor_rate(&mut self) {
        self.motor
            .set_travel_rate_percent_per_second(self.travel_rate_percent_per_second);
    }

    fn set_travel_rate_percent_per_second(&mut self, rate: u8, now: DateTime<Utc>) {
        self.motor.advance_to(now);
        self.travel_rate_percent_per_second = rate.clamp(
            MIN_SIMULATOR_TRAVEL_RATE_PERCENT_PER_SECOND,
            MAX_SIMULATOR_TRAVEL_RATE_PERCENT_PER_SECOND,
        );
        self.synchronize_motor_rate();
    }
}

impl From<SimulatorProfile> for SimulatorConfig {
    fn from(profile: SimulatorProfile) -> Self {
        let (connection_delay_ms, write_response_delay_ms) =
            simulator_profile_delays(profile.wireless_profile);
        Self {
            scenario: profile.scenario,
            wireless_profile: profile.wireless_profile,
            battery_state: profile.battery_state,
            battery_percent_estimate: profile.battery_percent_estimate,
            travel_rate_percent_per_second: profile.travel_rate_percent_per_second,
            motor: SimulatorMotor::uninitialized_with_travel_rate(
                profile.travel_rate_percent_per_second,
            ),
            connection_delay_ms,
            write_response_delay_ms,
            telemetry_paused: profile.scenario == SimulatorScenario::TelemetryPaused,
        }
    }
}

fn simulator_profile_delays(profile: WirelessProfile) -> (u64, u64) {
    match profile {
        WirelessProfile::Standard => (0, 0),
        WirelessProfile::HallwayObserved => (80, 72),
        WirelessProfile::HallwaySlowLink => (702, 72),
        WirelessProfile::AgentlabRealistic => (1_440, 109),
    }
}

pub fn router(state: AppState) -> Router {
    let allowed_origins = state.allowed_origins.clone();
    let cors_allowed_origins = Arc::clone(&allowed_origins);
    let demo_mode = state.demo_mode;
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(move |origin, _| {
            cors_allowed_origins
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .contains(origin)
        }))
        .allow_methods([
            axum::http::Method::GET,
            axum::http::Method::POST,
            axum::http::Method::PUT,
            axum::http::Method::PATCH,
            axum::http::Method::DELETE,
            axum::http::Method::OPTIONS,
        ])
        .allow_headers([
            header::ACCEPT,
            header::CONTENT_TYPE,
            header::IF_MATCH,
            header::IF_NONE_MATCH,
            header::HeaderName::from_static("idempotency-key"),
        ])
        .expose_headers([header::ETAG]);
    let settings_route = if demo_mode {
        get(get_settings).options(preflight)
    } else {
        get(get_settings).put(update_settings).options(preflight)
    };
    let app = Router::new()
        .route("/", get(ui_index))
        .route("/manifest.webmanifest", get(ui_manifest))
        .route("/sw.js", get(ui_service_worker))
        .route("/ui/style.css", get(ui_style))
        .route("/ui/components.css", get(ui_components_style))
        .route("/ui/panel.css", get(ui_panel_style))
        .route("/ui/app.mjs", get(ui_app))
        .route("/ui/primitives.mjs", get(ui_primitives))
        .route("/ui/blind-control.mjs", get(ui_blind_control))
        .route("/ui/render-state.mjs", get(ui_render_state))
        .route("/ui/batch-scope.mjs", get(ui_batch_scope))
        .route("/ui/admin-auth.mjs", get(ui_admin_auth))
        .route("/ui/add-page.mjs", get(ui_add_page))
        .route("/ui/device-discovery.mjs", get(ui_device_discovery))
        .route("/ui/lan-enrollment.mjs", get(ui_lan_enrollment))
        .route("/ui/lazy-module.mjs", get(ui_lazy_module))
        .route("/ui/pagination.mjs", get(ui_pagination))
        .route(
            "/ui/portable-config-import.mjs",
            get(ui_portable_config_import),
        )
        .route(
            "/ui/remembered-config-url.mjs",
            get(ui_remembered_config_url),
        )
        .route(
            "/ui/config-sync-component.mjs",
            get(ui_config_sync_component),
        )
        .route("/ui/config-sync-settings.mjs", get(ui_config_sync_settings))
        .route("/ui/settings-page.mjs", get(ui_settings_page))
        .route("/ui/rooms-page.mjs", get(ui_rooms_page))
        .route("/ui/clock.mjs", get(ui_clock))
        .route("/ui/api-docs.mjs", get(ui_api_docs))
        .route("/ui/dom-reconcile.mjs", get(ui_dom_reconcile))
        .route("/ui/components.mjs", get(ui_components))
        .route("/ui/escape.mjs", get(ui_escape))
        .route("/ui/batch-feedback.mjs", get(ui_batch_feedback))
        .route("/ui/page-components.mjs", get(ui_page_components))
        .route("/ui/snackbar.mjs", get(ui_snackbar))
        .route("/ui/snackbar-components.mjs", get(ui_snackbar_components))
        .route("/ui/favicon.svg", get(ui_favicon_svg))
        .route("/ui/favicon-32x32.png", get(ui_favicon_png))
        .route("/ui/apple-touch-icon.png", get(ui_apple_touch_icon))
        .route("/ui/pwa-192.png", get(ui_pwa_192))
        .route("/ui/pwa-512.png", get(ui_pwa_512))
        .route("/ui/pwa-maskable-512.png", get(ui_pwa_maskable_512))
        .route("/api/v1/health", get(health).options(preflight))
        .route("/api/v1/ready", get(ready).options(preflight))
        .route("/api/v1/demo", get(demo_info).options(preflight))
        .route("/api/v1/diagnostics", get(diagnostics).options(preflight))
        .route("/api/v1/devices", get(list_devices).options(preflight))
        .route("/api/v1/devices/{id}", get(get_device).options(preflight))
        .route("/api/v1/history", get(get_history).options(preflight))
        .route(
            "/api/control/v1/audit-log",
            get(get_audit_log).options(preflight),
        )
        .route("/api/dev/simulator", get(get_simulator).options(preflight))
        .route(
            "/api/dev/simulator/scenario",
            put(set_simulator_scenario).options(preflight),
        )
        .route(
            "/api/dev/simulator/reset",
            post(reset_simulator).options(preflight),
        )
        .route(
            "/api/dev/simulators",
            get(list_simulators).options(preflight),
        )
        .route(
            "/api/dev/simulators/{id}/scenario",
            put(set_named_simulator_scenario).options(preflight),
        )
        .route(
            "/api/dev/simulators/{id}/reset",
            post(reset_named_simulator).options(preflight),
        )
        .route(
            "/api/control/v1/devices",
            get(list_managed_devices)
                .post(enroll_device)
                .options(preflight),
        )
        .route(
            "/api/control/v1/drivers",
            get(list_blind_drivers).options(preflight),
        )
        .route(
            "/api/control/v1/devices/{id}",
            get(get_managed_device)
                .patch(update_device_room)
                .delete(remove_enrollment)
                .options(preflight),
        )
        .route(
            "/api/control/v1/rooms",
            get(list_rooms).post(create_room).options(preflight),
        )
        .route(
            "/api/control/v1/rooms/{name}",
            patch(rename_room).delete(remove_room).options(preflight),
        )
        .route(
            "/api/control/v1/rooms/{name}/presentation",
            put(update_room_presentation).options(preflight),
        )
        .route(
            "/api/control/v1/config/export",
            get(export_portable_config).options(preflight),
        )
        .route(
            "/api/control/v1/config/capabilities",
            get(portable_config_capabilities).options(preflight),
        )
        .route(
            "/api/control/v1/config/preview",
            post(preview_portable_config)
                .options(preflight)
                .layer(DefaultBodyLimit::max(MAX_PORTABLE_CONFIG_BYTES)),
        )
        .route(
            "/api/control/v1/config/import",
            post(import_portable_config)
                .options(preflight)
                .layer(DefaultBodyLimit::max(MAX_PORTABLE_CONFIG_BYTES)),
        )
        .route(
            "/api/control/v1/devices/{id}/commands",
            get(list_device_commands)
                .post(queue_command)
                .options(preflight),
        )
        .route(
            "/api/control/v1/devices/{id}/motor-settings",
            get(get_motor_settings).options(preflight),
        )
        .route(
            "/api/control/v1/devices/{id}/toggle",
            post(toggle_device).options(preflight),
        )
        .route(
            "/api/control/v1/batches",
            post(queue_batch).options(preflight),
        )
        .route(
            "/api/control/v1/batches/preview",
            post(preview_batch).options(preflight),
        )
        .route(
            "/api/control/v1/batches/{id}",
            get(get_batch).options(preflight),
        )
        .route("/api/control/v1/queue", get(get_queue).options(preflight))
        .route("/api/control/v1/settings", settings_route)
        .route(
            "/api/control/v1/setup-checks",
            get(get_setup_checks).options(preflight),
        )
        .route(
            "/api/control/v1/auth",
            get(get_admin_auth_status).options(preflight),
        )
        .route(
            "/api/control/v1/auth/setup",
            post(setup_admin_auth).options(preflight),
        )
        .route(
            "/api/control/v1/auth/login",
            post(login_admin_auth).options(preflight),
        )
        .route(
            "/api/control/v1/auth/change-passphrase",
            post(change_admin_passphrase).options(preflight),
        )
        .route(
            "/api/control/v1/auth/logout",
            post(logout_admin_auth).options(preflight),
        )
        .route(
            "/api/control/v1/commands/{id}",
            get(get_command).options(preflight),
        )
        .route("/openapi.json", get(openapi_json))
        .route("/openapi.yaml", get(openapi_yaml))
        .route("/docs", get(api_docs));
    let app = if demo_mode {
        app.route("/api/demo/session", post(demo_session).options(preflight))
            .route("/api/demo/reset", post(reset_demo).options(preflight))
    } else {
        app.route(
            "/api/control/v1/settings/reset",
            post(reset_settings).options(preflight),
        )
        .route(
            "/api/control/v1/service/restart",
            post(restart_service).options(preflight),
        )
        .route(
            "/api/control/v1/config-sync",
            get(config_sync_service::get_status)
                .put(config_sync_service::update_policy)
                .options(preflight),
        )
        .route(
            "/api/control/v1/config-sync/preview",
            post(config_sync_service::preview).options(preflight),
        )
        .route(
            "/api/control/v1/config-sync/check",
            post(config_sync_service::check_now).options(preflight),
        )
    };
    app.with_state(state)
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .layer(middleware::from_fn_with_state(
            (allowed_origins, demo_mode),
            enforce_cors_contract,
        ))
}

async fn ui_index() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
        include_str!("../ui/index.html"),
    )
}

async fn ui_manifest() -> impl IntoResponse {
    (
        [(
            header::CONTENT_TYPE,
            "application/manifest+json; charset=utf-8",
        )],
        include_str!("../ui/manifest.webmanifest"),
    )
}

async fn ui_service_worker() -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "text/javascript; charset=utf-8"),
            (
                header::HeaderName::from_static("service-worker-allowed"),
                "/",
            ),
        ],
        include_str!("../ui/sw.js"),
    )
}

async fn ui_style() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
        include_str!("../ui/style.css"),
    )
}

async fn ui_components_style() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
        include_str!("../ui/components.css"),
    )
}

async fn ui_panel_style() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
        include_str!("../ui/panel.css"),
    )
}

async fn ui_app() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/app.mjs"),
    )
}

async fn ui_primitives() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/primitives.mjs"),
    )
}

async fn ui_blind_control() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/blind-control.mjs"),
    )
}

async fn ui_render_state() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/render-state.mjs"),
    )
}

async fn ui_batch_scope() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/batch-scope.mjs"),
    )
}

async fn ui_admin_auth() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/admin-auth.mjs"),
    )
}

async fn ui_add_page() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/add-page.mjs"),
    )
}

async fn ui_device_discovery() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/device-discovery.mjs"),
    )
}

async fn ui_lan_enrollment() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/lan-enrollment.mjs"),
    )
}

async fn ui_lazy_module() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/lazy-module.mjs"),
    )
}

async fn ui_pagination() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/pagination.mjs"),
    )
}

async fn ui_portable_config_import() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/portable-config-import.mjs"),
    )
}

async fn ui_remembered_config_url() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/remembered-config-url.mjs"),
    )
}

async fn ui_config_sync_component() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/config-sync-component.mjs"),
    )
}

async fn ui_config_sync_settings() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/config-sync-settings.mjs"),
    )
}

async fn ui_settings_page() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/settings-page.mjs"),
    )
}

async fn ui_rooms_page() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/rooms-page.mjs"),
    )
}

async fn ui_clock() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/clock.mjs"),
    )
}

async fn ui_api_docs() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/api-docs.mjs"),
    )
}

async fn ui_dom_reconcile() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/dom-reconcile.mjs"),
    )
}

async fn ui_components() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/components.mjs"),
    )
}

async fn ui_escape() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/escape.mjs"),
    )
}

async fn ui_batch_feedback() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/batch-feedback.mjs"),
    )
}

async fn ui_page_components() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/page-components.mjs"),
    )
}

async fn ui_snackbar() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/snackbar.mjs"),
    )
}

async fn ui_snackbar_components() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("../ui/snackbar-components.mjs"),
    )
}

async fn ui_favicon_svg() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "image/svg+xml; charset=utf-8")],
        include_str!("../ui/favicon.svg"),
    )
}

async fn ui_favicon_png() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "image/png")],
        Bytes::from_static(include_bytes!("../ui/favicon-32x32.png")),
    )
}

async fn ui_apple_touch_icon() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "image/png")],
        Bytes::from_static(include_bytes!("../ui/apple-touch-icon.png")),
    )
}

async fn ui_pwa_192() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "image/png")],
        Bytes::from_static(include_bytes!("../ui/pwa-192.png")),
    )
}

async fn ui_pwa_512() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "image/png")],
        Bytes::from_static(include_bytes!("../ui/pwa-512.png")),
    )
}

async fn ui_pwa_maskable_512() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "image/png")],
        Bytes::from_static(include_bytes!("../ui/pwa-maskable-512.png")),
    )
}

async fn preflight() -> StatusCode {
    StatusCode::NO_CONTENT
}

async fn demo_session(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if !state.demo_mode {
        return error_response(
            StatusCode::NOT_FOUND,
            "demo_mode_disabled",
            "Demo sessions are not enabled on this service.",
        );
    }
    let (session_id, _) = match state.create_or_refresh_demo_session(&headers).await {
        Ok(session) => session,
        Err(response) => return *response,
    };
    let cookie = format!(
        "{DEMO_SESSION_COOKIE}={session_id}; Path=/; HttpOnly; SameSite=Strict; Max-Age={DEMO_SESSION_COOKIE_MAX_AGE_SECONDS}{}",
        if request_is_secure(&headers) {
            "; Secure"
        } else {
            ""
        }
    );
    let mut response = Json(envelope(
        DemoSessionInfo {
            demo_mode: true,
            idle_timeout_seconds: DEMO_SESSION_IDLE_TIMEOUT.as_secs(),
        },
        None,
    ))
    .into_response();
    if let Ok(value) = HeaderValue::from_str(&cookie) {
        response.headers_mut().insert(header::SET_COOKIE, value);
    }
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn reset_demo(RequestState(state): RequestState) -> Response {
    if !state.demo_mode {
        return StatusCode::NOT_FOUND.into_response();
    }
    let controls: Vec<_> = state
        .command_controls
        .lock()
        .await
        .values()
        .cloned()
        .collect();
    for control in controls {
        control.request_prewrite_cancel();
    }
    {
        let mut inner = state.inner.lock().await;
        seed_demo_household(&mut inner, Utc::now(), &state.demo_template);
    }
    state.command_controls.lock().await.clear();
    state.background_read_controls.lock().await.clear();
    state.state_changes.publish();
    Json(envelope(
        DemoResetResult {
            reset: true,
            message: "Your demo has been reset to its original household.".into(),
        },
        None,
    ))
    .into_response()
}

fn demo_cookie_value(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .filter_map(|part| part.trim().split_once('='))
        .find_map(|(name, value)| {
            (name == DEMO_SESSION_COOKIE && Uuid::parse_str(value).is_ok()).then_some(value)
        })
}

fn request_is_secure(headers: &HeaderMap) -> bool {
    headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("https"))
}

fn request_has_same_origin(request: &axum::extract::Request) -> bool {
    request_headers_have_same_origin(request.headers(), request.uri())
}

fn request_headers_have_same_origin(headers: &HeaderMap, uri: &axum::http::Uri) -> bool {
    let Some(origin) = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| Url::parse(value).ok())
    else {
        return false;
    };
    if !matches!(origin.scheme(), "http" | "https")
        || origin.host().is_none()
        || origin.path() != "/"
        || origin.query().is_some()
        || origin.fragment().is_some()
    {
        return false;
    }
    let scheme = headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .map(str::trim)
        .filter(|value| matches!(*value, "http" | "https"))
        .or_else(|| uri.scheme_str())
        .unwrap_or("http");
    let authority = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .map(str::trim)
        .or_else(|| uri.authority().map(|authority| authority.as_str()));
    let Some(authority) = authority else {
        return false;
    };
    let Ok(expected) = Url::parse(&format!("{scheme}://{authority}")) else {
        return false;
    };
    origin.origin() == expected.origin()
}

async fn enforce_cors_contract(
    State((allowed_origins, demo_mode)): State<(Arc<std::sync::RwLock<Vec<HeaderValue>>>, bool)>,
    request: axum::extract::Request,
    next: Next,
) -> Response {
    let request_path = request.uri().path().to_owned();
    if demo_mode
        && request_path.starts_with("/api/")
        && matches!(
            *request.method(),
            axum::http::Method::POST
                | axum::http::Method::PUT
                | axum::http::Method::PATCH
                | axum::http::Method::DELETE
        )
        && !request_has_same_origin(&request)
    {
        return error_response(
            StatusCode::FORBIDDEN,
            "demo_origin_denied",
            "Demo changes must come from this Somaris page.",
        );
    }
    let is_preflight = request.method() == axum::http::Method::OPTIONS
        && request
            .headers()
            .contains_key(header::ACCESS_CONTROL_REQUEST_METHOD);
    if is_preflight {
        let origin = request.headers().get(header::ORIGIN);
        let allowed = origin.is_some_and(|origin| {
            allowed_origins
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .contains(origin)
        });
        let requested_method = request
            .headers()
            .get(header::ACCESS_CONTROL_REQUEST_METHOD)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<axum::http::Method>().ok());
        let method_allowed = requested_method.is_some_and(|method| {
            matches!(
                method,
                axum::http::Method::GET
                    | axum::http::Method::POST
                    | axum::http::Method::PUT
                    | axum::http::Method::PATCH
                    | axum::http::Method::DELETE
                    | axum::http::Method::OPTIONS
            )
        });
        if !allowed || !method_allowed {
            let mut response = error_response(
                StatusCode::FORBIDDEN,
                "cors_origin_denied",
                "The request origin or method is not allowed.",
            );
            response
                .headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            response
                .headers_mut()
                .insert(header::VARY, HeaderValue::from_static("Origin"));
            return response;
        }
    }

    let mut response = next.run(request).await;
    if is_preflight && response.status() == StatusCode::OK {
        *response.status_mut() = StatusCode::NO_CONTENT;
    }
    if request_path.starts_with("/api/") && !response.headers().contains_key(header::CACHE_CONTROL)
    {
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    response
}

async fn openapi_json(headers: HeaderMap) -> Response {
    static_response(
        &headers,
        OPENAPI_JSON.as_bytes(),
        "application/json; charset=utf-8",
        OPENAPI_JSON_ETAG.get_or_init(|| strong_etag(OPENAPI_JSON.as_bytes())),
    )
}

async fn api_docs(headers: HeaderMap) -> Response {
    static_response(
        &headers,
        DOCS_HTML.as_bytes(),
        "text/html; charset=utf-8",
        DOCS_ETAG.get_or_init(|| strong_etag(DOCS_HTML.as_bytes())),
    )
}

async fn openapi_yaml(headers: HeaderMap) -> Response {
    let yaml = OPENAPI_YAML.get_or_init(|| {
        serde_json::from_str::<Value>(OPENAPI_JSON)
            .ok()
            .and_then(|value| serde_yaml::to_string(&value).ok())
            .unwrap_or_default()
    });
    if yaml.is_empty() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    static_response(
        &headers,
        yaml.as_bytes(),
        "application/yaml; charset=utf-8",
        OPENAPI_YAML_ETAG.get_or_init(|| strong_etag(yaml.as_bytes())),
    )
}

fn strong_etag(bytes: &[u8]) -> String {
    format!("\"{}\"", hex::encode(Sha256::digest(bytes)))
}

fn static_response(
    headers: &HeaderMap,
    bytes: &'static [u8],
    content_type: &'static str,
    etag: &str,
) -> Response {
    if etag_matches(headers, etag) {
        return Response::builder()
            .status(StatusCode::NOT_MODIFIED)
            .header(header::ETAG, etag)
            .header(header::CACHE_CONTROL, "public, max-age=3600")
            .body(Body::empty())
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::ETAG, etag)
        .header(header::CACHE_CONTROL, "public, max-age=3600")
        .body(Body::from(Bytes::from_static(bytes)))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn health(State(state): State<AppState>) -> Response {
    let inner = state.inner.lock().await;
    let scanner_status = inner.scanner.status.clone();
    let bluetooth_adapter_ready = inner.scanner.adapter_available;
    let simulator_ready = inner.simulator_enabled;
    let ready = if state.physical_hardware_enabled() {
        bluetooth_adapter_ready
    } else {
        simulator_ready
    };
    let status = if ready { "healthy" } else { "degraded" };
    let data = HealthData {
        status: status.to_owned(),
        scanner_status,
        demo_mode: state.demo_mode,
        simulator_ready,
        bluetooth_adapter_ready,
        runtime: runtime_info(&state),
        generated_at: Utc::now(),
    };
    Json(envelope(data, None)).into_response()
}

async fn ready(State(state): State<AppState>) -> Response {
    let inner = state.inner.lock().await;
    let bluetooth_adapter_ready = inner.scanner.adapter_available;
    let simulator_ready = inner.simulator_enabled;
    let ready = if state.physical_hardware_enabled() {
        bluetooth_adapter_ready
    } else {
        simulator_ready
    };
    let data = HealthData {
        status: if ready { "healthy" } else { "degraded" }.to_owned(),
        scanner_status: inner.scanner.status.clone(),
        demo_mode: state.demo_mode,
        simulator_ready,
        bluetooth_adapter_ready,
        runtime: runtime_info(&state),
        generated_at: Utc::now(),
    };
    let status = if ready {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (status, Json(envelope(data, None))).into_response()
}

async fn demo_info(State(state): State<AppState>) -> Response {
    let inner = state.inner.lock().await;
    let data = DemoModeInfo {
        demo_mode: state.demo_mode,
        simulator_ready: inner.simulator_enabled,
        bluetooth_adapter_ready: inner.scanner.adapter_available,
        runtime: runtime_info(&state),
    };
    Json(envelope(data, None)).into_response()
}

async fn diagnostics(RequestState(state): RequestState, headers: HeaderMap) -> Response {
    let mut inner = state.inner.lock().await;
    prune_registry(&mut inner, Utc::now());
    let retained = inner.devices.len()
        + if inner.simulator_enabled {
            simulator_count(&inner)
        } else {
            0
        };
    let stale = inner
        .devices
        .values()
        .filter(|device| device.freshness == Freshness::Stale)
        .count();
    let data = Diagnostics {
        service_started_at: state.started_at,
        uptime_seconds: state.started.elapsed().as_secs_f64(),
        history_enabled: state.history_api_enabled.load(Ordering::Acquire),
        demo_mode: state.demo_mode,
        simulator_ready: inner.simulator_enabled,
        runtime: runtime_info(&state),
        scanner: ScannerDiagnostics {
            status: inner.scanner.status.clone(),
            adapter_available: inner.scanner.adapter_available,
            scan_active: inner.scanner.scan_active,
            last_scan_started_at: inner.scanner.last_scan_started_at,
            last_advertisement_at: inner.scanner.last_advertisement_at,
            last_error_at: inner.scanner.last_error_at,
            last_error_code: inner.scanner.last_error_code.clone(),
            retry_count: inner.scanner.retry_count,
            error_count: inner.scanner.error_count,
            last_adapter_recovered_at: inner.scanner.last_adapter_recovered_at,
            adapter_recovery_count: inner.scanner.adapter_recovery_count,
            soma_advertisements_seen: inner.scanner.advertisements_seen,
            observations_stored: inner.scanner.observations_stored,
            malformed_payload_count: inner.scanner.malformed_payload_count,
            unsupported_version_count: inner.scanner.unsupported_version_count,
        },
        registry: RegistryDiagnostics {
            retained_device_count: retained as u64,
            stale_device_count: stale as u64,
        },
    };
    let validator = DiagnosticsValidator {
        service_started_at: data.service_started_at,
        history_enabled: data.history_enabled,
        demo_mode: data.demo_mode,
        simulator_ready: data.simulator_ready,
        runtime: &data.runtime,
        scanner: &data.scanner,
        registry: &data.registry,
    };
    conditional_json(&headers, validator, envelope(&data, None))
}

async fn list_devices(RequestState(state): RequestState, headers: HeaderMap) -> Response {
    let mut inner = state.inner.lock().await;
    prune_registry(&mut inner, Utc::now());
    let mut devices: Vec<_> = inner.devices.values().cloned().collect();
    if inner.simulator_enabled {
        devices.extend(simulator_snapshots(&inner));
    }
    devices.sort_by_key(|device| std::cmp::Reverse(device.last_seen_at));
    conditional_json(
        &headers,
        devices.clone(),
        envelope(devices.clone(), Some(devices.len() as u64)),
    )
}

async fn get_device(
    RequestState(state): RequestState,
    RoutePath(id): RoutePath<String>,
    headers: HeaderMap,
) -> Response {
    let inner = state.inner.lock().await;
    let Some(device) = inner
        .simulator_enabled
        .then(|| simulator_snapshots(&inner))
        .into_iter()
        .flatten()
        .find(|device| device.id == id)
        .or_else(|| {
            inner
                .devices
                .values()
                .find(|device| device.id == id)
                .cloned()
        })
    else {
        return error_response(
            StatusCode::NOT_FOUND,
            "device_not_found",
            "Device was not found.",
        );
    };
    conditional_json(&headers, device.clone(), envelope(device.clone(), None))
}

async fn get_history(
    RequestState(state): RequestState,
    headers: HeaderMap,
    query: Result<Query<HistoryQuery>, QueryRejection>,
) -> Response {
    if !state.history_api_enabled.load(Ordering::Acquire) {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "history_disabled",
            "Persistent history is not configured.",
        );
    }
    let Query(query) = match query {
        Ok(query) => query,
        Err(_) => {
            return error_response(
                StatusCode::BAD_REQUEST,
                "invalid_query",
                "History query is invalid.",
            );
        }
    };
    if query.limit == 0 || query.limit > 1000 {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_limit",
            "limit must be from 1 to 1000.",
        );
    }
    let since = match query.since.as_deref() {
        Some(value) => match DateTime::parse_from_rfc3339(value) {
            Ok(value) => Some(value.with_timezone(&Utc)),
            Err(_) => {
                return error_response(
                    StatusCode::BAD_REQUEST,
                    "invalid_since",
                    "since must be a date-time.",
                );
            }
        },
        None => None,
    };
    let inner = state.inner.lock().await;
    let latest_cursor = inner
        .history
        .back()
        .map(|record| record.cursor)
        .unwrap_or(0);
    let after = query.after.unwrap_or(0);
    let first = inner
        .history
        .partition_point(|record| record.cursor <= after);
    let records: Vec<_> = inner
        .history
        .iter()
        .skip(first)
        .filter(|record| since.is_none_or(|since| record.observed_at >= since))
        .filter(|record| {
            query
                .device_id
                .as_deref()
                .is_none_or(|id| id == record.device_id || record.logical_id.as_deref() == Some(id))
        })
        .take(query.limit)
        .cloned()
        .collect();
    let next_cursor = records
        .last()
        .map(|record| record.cursor)
        .unwrap_or(query.after.unwrap_or(0));
    let more_start = inner
        .history
        .partition_point(|record| record.cursor <= next_cursor);
    let has_more = inner.history.iter().skip(more_start).any(|record| {
        since.is_none_or(|since| record.observed_at >= since)
            && query
                .device_id
                .as_deref()
                .is_none_or(|id| id == record.device_id || record.logical_id.as_deref() == Some(id))
    });
    let data = HistoryData {
        data: records.clone(),
        meta: HistoryMeta {
            generated_at: Utc::now(),
            count: records.len() as u64,
            next_cursor,
            latest_cursor,
            has_more,
        },
    };
    let validator = HistoryValidator {
        records: &data.data,
        count: data.meta.count,
        next_cursor: data.meta.next_cursor,
        latest_cursor: data.meta.latest_cursor,
        has_more: data.meta.has_more,
    };
    conditional_json(&headers, validator, &data)
}

async fn get_audit_log(RequestState(state): RequestState, headers: HeaderMap) -> Response {
    let inner = state.inner.lock().await;
    let entries: Vec<_> = inner
        .audit_log
        .iter()
        .rev()
        .take(MAX_AUDIT_ENTRIES)
        .cloned()
        .collect();
    conditional_json(
        &headers,
        entries.clone(),
        envelope(entries.clone(), Some(entries.len() as u64)),
    )
}

async fn get_simulator(RequestState(state): RequestState, headers: HeaderMap) -> Response {
    let inner = state.inner.lock().await;
    if !inner.simulator_enabled {
        return error_response(
            StatusCode::NOT_FOUND,
            "simulator_disabled",
            "The simulator is disabled.",
        );
    }
    let data = simulator_by_id(&inner, SIMULATOR_ID)
        .map(|(device, config)| simulator_status(device, config))
        .expect("the primary simulator is configured");
    conditional_json(&headers, data.clone(), envelope(data, None))
}

async fn list_simulators(RequestState(state): RequestState, headers: HeaderMap) -> Response {
    let inner = state.inner.lock().await;
    if !inner.simulator_enabled {
        return error_response(
            StatusCode::NOT_FOUND,
            "simulator_disabled",
            "The simulator is disabled.",
        );
    }
    let simulators = simulator_statuses(&inner);
    conditional_json(
        &headers,
        simulators.clone(),
        envelope(simulators.clone(), Some(simulators.len() as u64)),
    )
}

async fn set_simulator_scenario(
    RequestState(state): RequestState,
    payload: Result<Json<SimulatorScenarioRequest>, JsonRejection>,
) -> Response {
    set_simulator_scenario_for(state, SIMULATOR_ID, payload).await
}

async fn set_named_simulator_scenario(
    RequestState(state): RequestState,
    RoutePath(id): RoutePath<String>,
    payload: Result<Json<SimulatorScenarioRequest>, JsonRejection>,
) -> Response {
    set_simulator_scenario_for(state, &id, payload).await
}

async fn set_simulator_scenario_for(
    state: AppState,
    id: &str,
    payload: Result<Json<SimulatorScenarioRequest>, JsonRejection>,
) -> Response {
    let request = match parse_json(payload) {
        Ok(value) => value,
        Err(response) => return *response,
    };
    if request.travel_rate_percent_per_second.is_some_and(|rate| {
        !is_bounded_simulator_integer(
            rate,
            MIN_SIMULATOR_TRAVEL_RATE_PERCENT_PER_SECOND,
            MAX_SIMULATOR_TRAVEL_RATE_PERCENT_PER_SECOND,
        )
    }) {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_travel_rate",
            "travel_rate_percent_per_second must be from 1 to 10.",
        );
    }
    if request
        .battery_percent_estimate
        .is_some_and(|estimate| !is_bounded_simulator_integer(estimate, 0, 100))
    {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_battery_estimate",
            "battery_percent_estimate must be from 0 to 100.",
        );
    }
    if request.scenario.is_none()
        && request.wireless_profile.is_none()
        && request.battery_state.is_none()
        && request.travel_rate_percent_per_second.is_none()
        && request.battery_percent_estimate.is_none()
    {
        return error_response(
            StatusCode::BAD_REQUEST,
            "empty_scenario",
            "At least one simulator setting is required.",
        );
    }
    let mut inner = state.inner.lock().await;
    if !inner.simulator_enabled {
        return error_response(
            StatusCode::NOT_FOUND,
            "simulator_disabled",
            "The simulator is disabled.",
        );
    }
    let Some((device, config)) = simulator_by_id_mut(&mut inner, id) else {
        return error_response(
            StatusCode::NOT_FOUND,
            "simulator_not_found",
            "The simulator was not found.",
        );
    };
    if let Some(scenario) = request.scenario {
        config.scenario = scenario;
        if scenario == SimulatorScenario::Normal {
            config.telemetry_paused = false;
            config.motor.set_stalled(false, Utc::now());
        } else if scenario == SimulatorScenario::TelemetryPaused {
            config.telemetry_paused = true;
        }
    }
    if let Some(profile) = request.wireless_profile {
        config.wireless_profile = profile;
        (config.connection_delay_ms, config.write_response_delay_ms) =
            simulator_profile_delays(profile);
        device.rssi_dbm = simulator_rssi(profile, Utc::now());
    }
    if let Some(travel_rate) = request.travel_rate_percent_per_second {
        config.set_travel_rate_percent_per_second(travel_rate as u8, Utc::now());
    }
    if let Some(estimate) = request.battery_percent_estimate {
        config.battery_percent_estimate = estimate as u8;
    }
    if let Some(battery_state) = request.battery_state {
        config.battery_state = battery_state;
    }
    if request.battery_state.is_some() || request.battery_percent_estimate.is_some() {
        device.battery = simulator_battery_telemetry(
            config.battery_state,
            config.battery_percent_estimate,
            Utc::now(),
        );
    }
    let subject = device.advertised_name.clone();
    let detail = [
        request
            .scenario
            .map(|value| format!("Scenario: {}", serialized_variant(value))),
        request
            .wireless_profile
            .map(|value| format!("Wireless profile: {}", serialized_variant(value))),
        request
            .battery_state
            .map(|value| format!("Battery: {}", serialized_variant(value))),
        request
            .travel_rate_percent_per_second
            .map(|value| format!("Travel rate: {}% per second", value as u8)),
        request
            .battery_percent_estimate
            .map(|value| format!("Synthetic battery estimate: {}%", value as u8)),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(", ");
    record_activity(
        &mut inner,
        None,
        ActivityKind::SimulatorSettingsChanged,
        Some(subject),
        None,
        None,
        Some(detail),
    );
    if state.persist(&inner).await.is_err() {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "persistence_outcome_unknown",
            "Simulator settings may have changed; refresh simulator status.",
        );
    }
    let data = simulator_by_id(&inner, id)
        .map(|(device, config)| simulator_status(device, config))
        .expect("the simulator remains configured after updating it");
    Json(envelope(data, None)).into_response()
}

async fn reset_simulator(
    RequestState(state): RequestState,
    payload: Result<Json<SimulatorResetRequest>, JsonRejection>,
) -> Response {
    reset_simulator_for(state, SIMULATOR_ID, payload).await
}

async fn reset_named_simulator(
    RequestState(state): RequestState,
    RoutePath(id): RoutePath<String>,
    payload: Result<Json<SimulatorResetRequest>, JsonRejection>,
) -> Response {
    reset_simulator_for(state, &id, payload).await
}

async fn reset_simulator_for(
    state: AppState,
    id: &str,
    payload: Result<Json<SimulatorResetRequest>, JsonRejection>,
) -> Response {
    let request = match parse_json(payload) {
        Ok(value) => value,
        Err(response) => return *response,
    };
    let mut inner = state.inner.lock().await;
    if !inner.simulator_enabled {
        return error_response(
            StatusCode::NOT_FOUND,
            "simulator_disabled",
            "The simulator is disabled.",
        );
    }
    let Some((device, config)) = simulator_by_id_mut(&mut inner, id) else {
        return error_response(
            StatusCode::NOT_FOUND,
            "simulator_not_found",
            "The simulator was not found.",
        );
    };
    let position = request.position_closed_percent.unwrap_or(100);
    if position > 100 {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_position",
            "position_closed_percent must be from 0 to 100.",
        );
    }
    config.scenario = SimulatorScenario::Normal;
    config.telemetry_paused = false;
    let now = Utc::now();
    config.motor.reset(position, position, now);
    config.synchronize_motor_rate();
    device.position = Some(position_value(position, position, now, Source::Simulator));
    device.movement_status = MovementStatus::AtTarget;
    device.last_seen_at = now;
    let subject = device.advertised_name.clone();
    let history_changed = match record_history(&mut inner, state.history_limit()) {
        Ok(changed) => changed,
        Err(record) => {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "history_write_failed",
                &record,
            );
        }
    };
    record_activity(
        &mut inner,
        None,
        ActivityKind::SimulatorReset,
        Some(subject),
        None,
        None,
        Some(format!("Reset to {position}% closed")),
    );
    let history_revision = if history_changed {
        state.history_revision.fetch_add(1, Ordering::AcqRel) + 1
    } else {
        state.history_revision.load(Ordering::Acquire)
    };
    let pending_history = state.pending_history(&inner.history);
    if state
        .persist_history(&pending_history, history_revision)
        .await
        .is_err()
    {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "history_write_failed",
            "Could not persist the simulator history sample.",
        );
    }
    if state.persist(&inner).await.is_err() {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "persistence_outcome_unknown",
            "Simulator state may have changed; refresh simulator status.",
        );
    }
    let data = simulator_by_id(&inner, id)
        .map(|(device, config)| simulator_status(device, config))
        .expect("the simulator remains configured after resetting it");
    Json(envelope(data, None)).into_response()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Freshness {
    Fresh,
    Stale,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    BleAdvertisement,
    Simulator,
    LanIntegration,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PositionStatus {
    Observed,
    Unsupported,
    InvalidPayload,
    NotObserved,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MovementStatus {
    Closing,
    Opening,
    Stopped,
    AtTarget,
    Unavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PositionConfidence {
    ProjectConfirmed,
    Simulated,
    IntegrationReported,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum BatteryStatus {
    Observed,
    Unsupported,
    InvalidValue,
    Unavailable,
    NotObserved,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum BatterySource {
    GattBa71,
    Simulator,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Device {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    logical_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    observed_address: Option<String>,
    #[serde(default, skip_serializing)]
    adapter_device_id: String,
    device_name: Option<String>,
    advertised_name: String,
    rssi_dbm: i16,
    last_seen_at: DateTime<Utc>,
    freshness: Freshness,
    source: Source,
    is_simulated: bool,
    manufacturer_data_hex: String,
    manufacturer_payload_hex: String,
    position_status: PositionStatus,
    position: Option<Position>,
    movement_status: MovementStatus,
    battery: BatteryTelemetry,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Position {
    current_closed_percent: u8,
    target_closed_percent: u8,
    observed_at: DateTime<Utc>,
    source: Source,
    confidence: PositionConfidence,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BatteryTelemetry {
    status: BatteryStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    voltage_mv: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    percent_estimate: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    observed_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_attempt_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    failure_stage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<BatterySource>,
}

fn battery_read_due(battery: &BatteryTelemetry, now: DateTime<Utc>) -> bool {
    let interval = if battery.status == BatteryStatus::Unavailable {
        ChronoDuration::minutes(5)
    } else {
        ChronoDuration::hours(1)
    };
    battery
        .last_attempt_at
        .is_none_or(|attempt| now.signed_duration_since(attempt) >= interval)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Meta {
    generated_at: DateTime<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    count: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Envelope<T> {
    data: T,
    meta: Meta,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ErrorEnvelope {
    error: ApiError,
    meta: Meta,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ApiError {
    code: String,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    phase_timings: Option<BleAttemptTimings>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RuntimeInfo {
    mode: ApplicationMode,
    hardware_enabled: bool,
    hardware_disabled_by_policy: bool,
    startup_config: StartupConfigStatus,
}

fn runtime_info(state: &AppState) -> RuntimeInfo {
    RuntimeInfo {
        mode: if state.demo_mode {
            ApplicationMode::Demo
        } else {
            ApplicationMode::Standard
        },
        hardware_enabled: state.physical_hardware_enabled(),
        hardware_disabled_by_policy: state.hardware_disabled,
        startup_config: state.startup_config_status.clone(),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct HealthData {
    status: String,
    scanner_status: String,
    demo_mode: bool,
    simulator_ready: bool,
    bluetooth_adapter_ready: bool,
    runtime: RuntimeInfo,
    generated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DemoModeInfo {
    demo_mode: bool,
    simulator_ready: bool,
    bluetooth_adapter_ready: bool,
    runtime: RuntimeInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DemoSessionInfo {
    demo_mode: bool,
    idle_timeout_seconds: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DemoResetResult {
    reset: bool,
    message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Diagnostics {
    service_started_at: DateTime<Utc>,
    uptime_seconds: f64,
    history_enabled: bool,
    demo_mode: bool,
    simulator_ready: bool,
    runtime: RuntimeInfo,
    scanner: ScannerDiagnostics,
    registry: RegistryDiagnostics,
}

#[derive(Serialize)]
struct DiagnosticsValidator<'a> {
    service_started_at: DateTime<Utc>,
    history_enabled: bool,
    demo_mode: bool,
    simulator_ready: bool,
    runtime: &'a RuntimeInfo,
    scanner: &'a ScannerDiagnostics,
    registry: &'a RegistryDiagnostics,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ScannerDiagnostics {
    status: String,
    adapter_available: bool,
    scan_active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_scan_started_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_advertisement_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_error_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_error_code: Option<String>,
    retry_count: u64,
    error_count: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_adapter_recovered_at: Option<DateTime<Utc>>,
    adapter_recovery_count: u64,
    soma_advertisements_seen: u64,
    observations_stored: u64,
    malformed_payload_count: u64,
    unsupported_version_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RegistryDiagnostics {
    retained_device_count: u64,
    stale_device_count: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum ActivityKind {
    EnrollmentAdded,
    EnrollmentRemoved,
    RoomAssignmentChanged,
    RoomCreated,
    RoomRenamed,
    RoomRemoved,
    Command,
    Batch,
    SettingsChanged,
    SimulatorSettingsChanged,
    SimulatorReset,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct AuditEntry {
    id: String,
    occurred_at: DateTime<Utc>,
    kind: ActivityKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    action: Option<Action>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    completed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
struct HistoryQuery {
    after: Option<u64>,
    #[serde(default = "default_history_limit")]
    limit: usize,
    since: Option<String>,
    device_id: Option<String>,
}

fn default_history_limit() -> usize {
    500
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct HistoryObservation {
    cursor: u64,
    device_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    logical_id: Option<String>,
    observed_at: DateTime<Utc>,
    rssi_dbm: i16,
    position_status: PositionStatus,
    position: Option<HistoryPosition>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct HistoryPosition {
    current_closed_percent: u8,
    target_closed_percent: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct HistoryMeta {
    generated_at: DateTime<Utc>,
    count: u64,
    next_cursor: u64,
    latest_cursor: u64,
    has_more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct HistoryData {
    data: Vec<HistoryObservation>,
    meta: HistoryMeta,
}

#[derive(Serialize)]
struct HistoryValidator<'a> {
    records: &'a [HistoryObservation],
    count: u64,
    next_cursor: u64,
    latest_cursor: u64,
    has_more: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct SimulatorScenarioRequest {
    scenario: Option<SimulatorScenario>,
    wireless_profile: Option<WirelessProfile>,
    battery_state: Option<BatteryState>,
    travel_rate_percent_per_second: Option<f64>,
    battery_percent_estimate: Option<f64>,
}

fn is_bounded_simulator_integer(value: f64, minimum: u8, maximum: u8) -> bool {
    value.is_finite() && value.fract() == 0.0 && (minimum as f64..=maximum as f64).contains(&value)
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct SimulatorResetRequest {
    position_closed_percent: Option<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SimulatorStatus {
    id: String,
    advertised_name: String,
    scenario: SimulatorScenario,
    wireless_profile: WirelessProfile,
    battery_state: BatteryState,
    battery_percent_estimate: u8,
    travel_rate_percent_per_second: u8,
    connection_delay_ms: u64,
    write_response_delay_ms: u64,
    telemetry_paused: bool,
    current_closed_percent: u8,
    target_closed_percent: u8,
    motor_current_closed_percent: u8,
    motor_target_closed_percent: u8,
    motor_stalled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Enrollment {
    pub id: String,
    pub label: String,
    pub advertised_name: String,
    logical_id: String,
    pub is_simulated: bool,
    pub created_at: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub room_id: Option<RoomId>,
    /// Legacy string assignment read during migration from pre-room-ID snapshots.
    #[serde(default, skip_serializing)]
    room: Option<String>,
    /// Registered provider ID for a LAN or other integrated blind.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub driver_id: Option<String>,
    /// Provider-owned, non-secret endpoint configuration. Credentials are not
    /// accepted in or persisted with enrollment configuration.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub driver_config: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnrollmentView {
    pub id: String,
    pub label: String,
    pub advertised_name: String,
    pub logical_id: String,
    pub is_simulated: bool,
    pub created_at: DateTime<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub room_id: Option<RoomId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub room: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub driver_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub driver_config: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManagedDevice {
    pub enrollment: EnrollmentView,
    pub availability: String,
    pub capabilities: DeviceCapabilities,
    /// Per-action batch exclusion reasons. A null value means eligible.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub batch_eligibility: Option<std::collections::BTreeMap<String, Option<String>>>,
    #[serde(default)]
    pub movement_reconciliation_required: bool,
    pub calibration_mode_active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gatt_readiness: Option<GattReadiness>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_seen_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub advertisement_age_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position: Option<ControlPosition>,
    /// Motor-reported target, separate from Somaris command intent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub movement_status: Option<MovementStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub motion_feedback: Option<MotionFeedback>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position_status: Option<PositionStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position_freshness: Option<Freshness>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position_source: Option<Source>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position_confidence: Option<PositionConfidence>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position_observed_at: Option<DateTime<Utc>>,
    /// Endpoint requested by the latest retained open/close command, whether
    /// or not the motor has yet reported it as its target.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requested_position_closed_percent: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requested_command_status: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct MotorSettingsData {
    firmware_version: String,
    motor_speed_readback_status: MotorSpeedReadbackStatus,
    motor_speed_percent: Option<u8>,
    local_time_offset_minutes: Option<i16>,
    boot_sequence: Option<u32>,
    sunrise_epoch_seconds: Option<u32>,
    sunset_epoch_seconds: Option<u32>,
    phase_timings: BleAttemptTimings,
    observed_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MotionFeedbackStatus {
    AwaitingProgress,
    ProgressObserved,
    Stalled,
    TargetReached,
    Unavailable,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MotionFeedback {
    pub status: MotionFeedbackStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_progress_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimated_travel_rate_percent_per_second: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GattReadiness {
    /// The most recent command outcome; historical evidence, not a live connection probe.
    pub status: String,
    /// A compact interpretation of the latest transport evidence.
    pub transport_evidence: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_command_accepted_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_attempt_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_write_acknowledged_at: Option<DateTime<Utc>>,
    pub attempt_count: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failure_stage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cooldown_until: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ControlPosition {
    pub current_closed_percent: u8,
    pub target_closed_percent: u8,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct EnrollmentRequest {
    #[serde(default)]
    observed_device_id: String,
    label: String,
    #[serde(default)]
    room: Option<String>,
    #[serde(default)]
    room_id: Option<RoomId>,
    #[serde(default)]
    driver_id: Option<String>,
    #[serde(default)]
    driver_config: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct RoomAssignmentRequest {
    #[serde(default, deserialize_with = "deserialize_present_option")]
    room: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_present_option")]
    room_id: Option<Option<RoomId>>,
}

fn deserialize_present_option<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

enum RequestedRoom {
    Name(String),
    Id(RoomId),
    Unassigned,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateRoomRequest {
    name: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct RenameRoomRequest {
    name: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateRoomPresentationRequest {
    #[serde(default, deserialize_with = "deserialize_present_option")]
    display_order: Option<Option<u16>>,
    #[serde(default, deserialize_with = "deserialize_present_option")]
    color: Option<Option<crate::rooms::RoomColor>>,
    #[serde(default, deserialize_with = "deserialize_present_option")]
    icon: Option<Option<crate::rooms::RoomIcon>>,
}

#[derive(Debug, Clone, Serialize)]
struct RoomSummary {
    id: RoomId,
    name: String,
    blind_count: u64,
    #[serde(skip_serializing_if = "RoomPresentation::is_empty")]
    presentation: RoomPresentation,
}

#[derive(Debug, Serialize)]
struct RoomMutationResult {
    room: RoomSummary,
    updated_count: u64,
    unassigned_count: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    Open,
    Close,
    Stop,
    SetPosition,
    SetMotorSpeed,
    CalibrationStart,
    CalibrationStop,
    CalibrationNudgeOpen,
    CalibrationNudgeClosed,
    CalibrationSetOpenLimit,
    CalibrationSetClosedLimit,
}

impl Action {
    fn target_closed_percent(self, current: u8, requested: Option<u8>) -> u8 {
        match self {
            Self::Open => 0,
            Self::Close => 100,
            Self::Stop => current,
            Self::SetPosition => requested.unwrap_or(current),
            Self::SetMotorSpeed
            | Self::CalibrationStart
            | Self::CalibrationStop
            | Self::CalibrationNudgeOpen
            | Self::CalibrationNudgeClosed
            | Self::CalibrationSetOpenLimit
            | Self::CalibrationSetClosedLimit => current,
        }
    }

    fn is_movement(self) -> bool {
        matches!(
            self,
            Self::Open
                | Self::Close
                | Self::SetPosition
                | Self::CalibrationNudgeOpen
                | Self::CalibrationNudgeClosed
        )
    }

    fn is_position_movement(self) -> bool {
        matches!(self, Self::Open | Self::Close | Self::SetPosition)
    }

    fn requires_calibration(self) -> bool {
        matches!(
            self,
            Self::CalibrationNudgeOpen
                | Self::CalibrationNudgeClosed
                | Self::CalibrationSetOpenLimit
                | Self::CalibrationSetClosedLimit
        )
    }

    fn allowed_during_calibration(self) -> bool {
        matches!(
            self,
            Self::Stop
                | Self::CalibrationStart
                | Self::CalibrationStop
                | Self::CalibrationNudgeOpen
                | Self::CalibrationNudgeClosed
                | Self::CalibrationSetOpenLimit
                | Self::CalibrationSetClosedLimit
        )
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CommandRequest {
    action: Action,
    #[serde(default)]
    expected_label: Option<String>,
    #[serde(default)]
    position_closed_percent: Option<u8>,
    #[serde(default)]
    motor_speed_percent: Option<u8>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ToggleRequest {
    #[serde(default)]
    expected_label: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum CommandStatus {
    Queued,
    Connecting,
    Deferred,
    ConnectionFailed,
    WriteAcknowledged,
    WriteFailed,
    OutcomeUnknown,
    Expired,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum WriteState {
    NotSent,
    PossiblySent,
    Acknowledged,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Command {
    id: String,
    managed_device_id: String,
    action: Action,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    target_closed_percent: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    motor_speed_percent: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    toggle_basis: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    toggle_position: Option<ControlPosition>,
    #[serde(skip_serializing_if = "Option::is_none")]
    toggle_observed_at: Option<DateTime<Utc>>,
    status: CommandStatus,
    accepted_at: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    queue_wait_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    started_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    completed_at: Option<DateTime<Utc>>,
    expires_at: DateTime<Utc>,
    attempt: u8,
    #[serde(default)]
    attempts: Vec<CommandAttempt>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    failure_stage: Option<String>,
    write_state: WriteState,
    retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CommandAttempt {
    number: u8,
    phase: String,
    started_at: DateTime<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    completed_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_ms: Option<u64>,
    write_state: WriteState,
    #[serde(default)]
    phase_timings: BleAttemptTimings,
    #[serde(skip_serializing_if = "Option::is_none")]
    advertisement_observed_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    advertisement_age_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    advertisement_rssi_dbm: Option<i16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    failure_stage: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    failure_cause: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_code: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct BatchCommandRequest {
    action: Action,
    #[serde(default)]
    targets: Option<Vec<String>>,
    #[serde(default)]
    expected_ready_targets: Option<Vec<String>>,
    #[serde(default)]
    room_id: Option<RoomId>,
    #[serde(default)]
    positions_closed_percent: Option<BTreeMap<String, u8>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BatchTarget {
    managed_device_id: String,
    label: String,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    command_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    command: Option<Command>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BatchSkipped {
    managed_device_id: String,
    label: String,
    availability: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Batch {
    id: String,
    action: Action,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    requested_targets: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expected_ready_targets: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    room_id: Option<RoomId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    positions_closed_percent: Option<BTreeMap<String, u8>>,
    status: String,
    accepted_at: DateTime<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    started_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    completed_at: Option<DateTime<Utc>>,
    targets: Vec<BatchTarget>,
    skipped: Vec<BatchSkipped>,
    target_count: u64,
    skipped_count: u64,
    acknowledged_count: u64,
    failed_count: u64,
    pending_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct QueueDiagnostics {
    pending_commands: u64,
    running_commands: u64,
    outstanding_commands: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    oldest_queued_at: Option<DateTime<Utc>>,
    oldest_queued_age_seconds: f64,
    max_outstanding_commands: u64,
    max_queued_per_device: u64,
    adapter_concurrency: u64,
    adapter_scan_window_ms: u64,
    command_execution_timeout_seconds: u64,
}

fn envelope<T>(data: T, count: Option<u64>) -> Envelope<T> {
    Envelope {
        data,
        meta: Meta {
            generated_at: Utc::now(),
            count,
        },
    }
}

fn error_response(status: StatusCode, code: &str, message: &str) -> Response {
    error_response_with_phase_timings(status, code, message, None)
}

fn error_response_with_phase_timings(
    status: StatusCode,
    code: &str,
    message: &str,
    phase_timings: Option<BleAttemptTimings>,
) -> Response {
    (
        status,
        Json(ErrorEnvelope {
            error: ApiError {
                code: code.to_owned(),
                message: message.to_owned(),
                phase_timings,
            },
            meta: Meta {
                generated_at: Utc::now(),
                count: None,
            },
        }),
    )
        .into_response()
}

fn parse_json<T: DeserializeOwned>(
    payload: Result<Json<T>, JsonRejection>,
) -> Result<T, Box<Response>> {
    match payload {
        Ok(Json(value)) => Ok(value),
        Err(error) => {
            let status = if error.status() == StatusCode::UNSUPPORTED_MEDIA_TYPE {
                StatusCode::UNSUPPORTED_MEDIA_TYPE
            } else {
                StatusCode::BAD_REQUEST
            };
            Err(Box::new(error_response(
                status,
                "invalid_request_body",
                "Request body must be valid JSON for this operation.",
            )))
        }
    }
}

fn parse_portable_config_json(
    payload: Result<Json<Value>, JsonRejection>,
) -> Result<PortableConfig, Box<Response>> {
    let value = parse_json(payload)?;
    PortableConfig::parse(value).map_err(|message| {
        Box::new(error_response(
            StatusCode::BAD_REQUEST,
            "invalid_portable_config",
            &message,
        ))
    })
}

fn conditional_json<T: Serialize, R: Serialize>(
    headers: &HeaderMap,
    etag_value: T,
    response_value: R,
) -> Response {
    let serialized = serde_json::to_vec(&etag_value).unwrap_or_default();
    // The response envelope includes a fresh generated_at timestamp, while the
    // validator covers only semantic data. It is therefore a weak validator.
    let opaque_etag = format!("\"{}\"", hex::encode(Sha256::digest(serialized)));
    let etag = format!("W/{opaque_etag}");
    if etag_matches(headers, &etag) {
        return Response::builder()
            .status(StatusCode::NOT_MODIFIED)
            .header(header::ETAG, etag)
            .header(header::CACHE_CONTROL, "private, no-cache")
            .body(Body::empty())
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }
    let mut response = Json(response_value).into_response();
    if let Ok(value) = HeaderValue::from_str(&etag) {
        response.headers_mut().insert(header::ETAG, value);
    }
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-cache"),
    );
    response
}

fn etag_matches(headers: &HeaderMap, etag: &str) -> bool {
    let opaque_etag = etag.strip_prefix("W/").unwrap_or(etag);
    headers
        .get(header::IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value.split(',').any(|candidate| {
                let candidate = candidate.trim();
                candidate == "*" || candidate.strip_prefix("W/").unwrap_or(candidate) == opaque_etag
            })
        })
}

pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;
    let mut temporary = path.as_os_str().to_owned();
    temporary.push(format!(".{}.tmp", Uuid::new_v4()));
    let temporary = PathBuf::from(temporary);
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.open(&temporary)?;
    #[cfg(unix)]
    file.set_permissions(fs::Permissions::from_mode(0o600))?;

    let result = (|| {
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, path)?;
        #[cfg(unix)]
        fs::File::open(parent)?.sync_all()?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

struct StagedFileChange {
    target: PathBuf,
    replacement: PathBuf,
    original: Option<PathBuf>,
}

struct StagedFileTransaction {
    changes: Vec<StagedFileChange>,
    preserve_backups: bool,
}

struct StagedFileCleanup {
    paths: Vec<PathBuf>,
}

impl StagedFileTransaction {
    fn prepare(changes: &[(PathBuf, Vec<u8>)]) -> io::Result<Self> {
        let mut transaction = Self {
            changes: Vec::with_capacity(changes.len()),
            preserve_backups: false,
        };
        for (target, bytes) in changes {
            let original_bytes = match fs::read(target) {
                Ok(bytes) => Some(bytes),
                Err(error) if error.kind() == io::ErrorKind::NotFound => None,
                Err(error) => return Err(error),
            };
            let original = original_bytes
                .as_deref()
                .map(|bytes| stage_private_file(target, bytes))
                .transpose()?;
            let replacement = match stage_private_file(target, bytes) {
                Ok(path) => path,
                Err(error) => {
                    if let Some(path) = original {
                        let _ = fs::remove_file(path);
                    }
                    return Err(error);
                }
            };
            transaction.changes.push(StagedFileChange {
                target: target.clone(),
                replacement,
                original,
            });
        }
        Ok(transaction)
    }

    fn commit(self) -> io::Result<StagedFileCleanup> {
        self.commit_with(|parent| fs::File::open(parent)?.sync_all())
    }

    fn commit_with(
        mut self,
        mut sync_directory: impl FnMut(&Path) -> io::Result<()>,
    ) -> io::Result<StagedFileCleanup> {
        for index in 0..self.changes.len() {
            let change = &self.changes[index];
            if let Err(write_error) = fs::rename(&change.replacement, &change.target) {
                return match self.rollback_through(index, &mut sync_directory) {
                    Ok(()) => Err(write_error),
                    Err(rollback_error) => Err(io::Error::other(format!(
                        "write failed ({write_error}); rollback also failed ({rollback_error})"
                    ))),
                };
            }
        }

        for parent in staged_file_parents(&self.changes) {
            if let Err(write_error) = sync_directory(&parent) {
                let last = self.changes.len().saturating_sub(1);
                return match self.rollback_through(last, &mut sync_directory) {
                    Ok(()) => Err(write_error),
                    Err(rollback_error) => Err(io::Error::other(format!(
                        "write failed ({write_error}); rollback also failed ({rollback_error})"
                    ))),
                };
            }
        }

        let original_paths = self
            .changes
            .iter_mut()
            .filter_map(|change| change.original.take())
            .collect();
        Ok(StagedFileCleanup {
            paths: original_paths,
        })
    }

    fn rollback_through(
        &mut self,
        last: usize,
        sync_directory: &mut impl FnMut(&Path) -> io::Result<()>,
    ) -> io::Result<()> {
        let mut rollback_error = None;
        // Include the failing path: a rename may have completed before the
        // following directory sync reported an error.
        for change in self.changes.iter_mut().take(last.saturating_add(1)).rev() {
            let result = match change.original.as_ref() {
                Some(original) => match fs::rename(original, &change.target) {
                    Ok(()) => {
                        change.original = None;
                        Ok(())
                    }
                    Err(error) => Err(error),
                },
                None => match fs::remove_file(&change.target) {
                    Ok(()) => Ok(()),
                    Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
                    Err(error) => Err(error),
                },
            };
            if let Err(error) = result {
                rollback_error.get_or_insert(error);
            }
        }
        let changed_count = last.saturating_add(1).min(self.changes.len());
        for parent in staged_file_parents(&self.changes[..changed_count]) {
            if let Err(error) = sync_directory(&parent) {
                rollback_error.get_or_insert(error);
            }
        }
        match rollback_error {
            Some(error) => {
                self.preserve_backups = true;
                Err(error)
            }
            None => Ok(()),
        }
    }
}

impl Drop for StagedFileTransaction {
    fn drop(&mut self) {
        for change in &self.changes {
            let _ = fs::remove_file(&change.replacement);
            if !self.preserve_backups
                && let Some(original) = &change.original
            {
                let _ = fs::remove_file(original);
            }
        }
    }
}

impl StagedFileCleanup {
    fn cleanup(self) -> io::Result<()> {
        let mut cleanup_error = None;
        let parents = self
            .paths
            .iter()
            .map(|path| transaction_parent(path).to_path_buf())
            .collect::<HashSet<_>>();
        for path in &self.paths {
            if let Err(error) = fs::remove_file(path)
                && error.kind() != io::ErrorKind::NotFound
            {
                cleanup_error.get_or_insert(error);
            }
        }
        for parent in parents {
            if let Err(error) = fs::File::open(parent).and_then(|directory| directory.sync_all()) {
                cleanup_error.get_or_insert(error);
            }
        }
        match cleanup_error {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }
}

fn stage_private_file(target: &Path, bytes: &[u8]) -> io::Result<PathBuf> {
    let parent = transaction_parent(target);
    fs::create_dir_all(parent)?;
    let mut temporary = target.as_os_str().to_owned();
    temporary.push(format!(".{}.tmp", Uuid::new_v4()));
    let temporary = PathBuf::from(temporary);
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let result = (|| {
        let mut file = options.open(&temporary)?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
        file.write_all(bytes)?;
        file.sync_all()
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result.map(|()| temporary)
}

fn transaction_parent(path: &Path) -> &Path {
    path.parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
}

fn staged_file_parents(changes: &[StagedFileChange]) -> Vec<PathBuf> {
    changes
        .iter()
        .map(|change| transaction_parent(&change.target).to_path_buf())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect()
}

fn append_and_sync(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;
    let existed = path.exists();
    {
        let mut options = fs::OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        options.mode(0o600);
        #[cfg(unix)]
        options.custom_flags(libc::O_NOFOLLOW);
        let mut file = options.open(path)?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
        file.write_all(bytes)?;
        file.sync_data()?;
    }
    if !existed {
        fs::File::open(parent)?.sync_all()?;
    }
    Ok(())
}

pub(crate) fn open_private_file(path: &Path, write: bool) -> io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true).write(write);
    #[cfg(unix)]
    options.custom_flags(libc::O_NOFOLLOW);
    let file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "persistent state paths must point to regular files",
        ));
    }
    #[cfg(unix)]
    file.set_permissions(fs::Permissions::from_mode(0o600))?;
    Ok(file)
}

fn serialize_history(records: &[HistoryObservation]) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    for record in records {
        serde_json::to_writer(&mut bytes, record).map_err(io::Error::other)?;
        bytes.push(b'\n');
    }
    Ok(bytes)
}

fn read_history(path: &Path) -> io::Result<Vec<HistoryObservation>> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let mut file = open_private_file(path, true)?;
    let mut content = String::new();
    file.read_to_string(&mut content)?;
    if !content.is_empty() && !content.ends_with('\n') {
        let valid_len = content.rfind('\n').map_or(0, |index| index + 1);
        content.truncate(valid_len);
        file.set_len(valid_len as u64)?;
    }
    content
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| {
            serde_json::from_str(line)
                .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
        })
        .collect()
}

fn make_simulated_device(id: &str, name: &str, now: DateTime<Utc>) -> Device {
    let payload = simulated_manufacturer_payload(name, 100, 100);
    let mut manufacturer_data = SOMA_MANUFACTURER_ID.to_le_bytes().to_vec();
    manufacturer_data.extend_from_slice(&payload);
    Device {
        id: id.to_owned(),
        logical_id: Some(logical_id_for_name(name, "simulator")),
        observed_address: Some(format!("simulator://{id}")),
        adapter_device_id: format!("simulator://{id}"),
        device_name: Some("S".to_owned()),
        advertised_name: name.to_owned(),
        rssi_dbm: -84,
        last_seen_at: now,
        freshness: Freshness::Fresh,
        source: Source::Simulator,
        is_simulated: true,
        manufacturer_data_hex: hex::encode(manufacturer_data),
        manufacturer_payload_hex: hex::encode(payload),
        position_status: PositionStatus::Observed,
        position: Some(position_value(100, 100, now, Source::Simulator)),
        movement_status: MovementStatus::AtTarget,
        battery: simulator_battery_telemetry(BatteryState::Unavailable, 100, now),
    }
}

fn migrate_legacy_room_assignments(inner: &mut Inner) -> Result<(), String> {
    let legacy_assignments = inner
        .enrollments
        .iter()
        .filter_map(|(id, enrollment)| {
            enrollment
                .room
                .as_ref()
                .map(|name| (id.clone(), name.clone(), enrollment.room_id))
        })
        .collect::<Vec<_>>();
    for (enrollment_id, legacy_name, room_id) in legacy_assignments {
        let resolved_id = match room_id {
            Some(id) if inner.rooms.get(id).is_some() => Some(id),
            Some(_) => None,
            None => Some(
                inner
                    .rooms
                    .get_or_create(&legacy_name)
                    .map_err(|error| error.to_string())?
                    .id,
            ),
        };
        if let Some(enrollment) = inner.enrollments.get_mut(&enrollment_id) {
            enrollment.room_id = resolved_id;
            enrollment.room = None;
        }
    }
    for enrollment in inner.enrollments.values_mut() {
        if enrollment
            .room_id
            .is_some_and(|id| inner.rooms.get(id).is_none())
        {
            enrollment.room_id = None;
        }
    }
    Ok(())
}

fn seed_demo_household(inner: &mut Inner, now: DateTime<Utc>, template: &DemoScenarioTemplate) {
    inner.simulator_enabled = true;
    let primary = template
        .devices
        .iter()
        .find(|device| device.id == SIMULATOR_ID)
        .expect("validated demo template includes simulator-1");
    (inner.simulator, inner.simulator_config) = demo_template_device(primary, now);
    let secondary = template
        .devices
        .iter()
        .find(|device| device.id == SECOND_SIMULATOR_ID)
        .expect("validated demo template includes simulator-2");
    let (secondary_device, secondary_config) = demo_template_device(secondary, now);
    inner.simulator_two = Some(secondary_device);
    inner.simulator_two_config = Some(secondary_config);
    inner.extra_simulators.clear();
    for simulator_id in DEMO_SIMULATOR_IDS.iter().skip(2) {
        if let Some(definition) = template
            .devices
            .iter()
            .find(|device| device.id == *simulator_id)
        {
            let (device, config) = demo_template_device(definition, now);
            inner
                .extra_simulators
                .insert(definition.id.clone(), ExtraSimulator { device, config });
        }
    }

    inner.devices.clear();
    inner.rooms = RoomDirectory::new();
    inner
        .rooms
        .merge_imported(&template.rooms)
        .expect("validated demo template rooms merge without conflicts");
    inner.enrollments.clear();
    for definition in &template.devices {
        let Some((device, _)) = simulator_by_id(inner, &definition.id) else {
            continue;
        };
        let Some(logical_id) = device.logical_id.clone() else {
            continue;
        };
        let enrollment = Enrollment {
            id: format!("demo-{}", definition.id),
            label: definition.name.clone(),
            advertised_name: definition.name.clone(),
            logical_id,
            is_simulated: true,
            created_at: now,
            room_id: Some(definition.room_id),
            room: None,
            driver_id: None,
            driver_config: None,
        };
        inner.enrollments.insert(enrollment.id.clone(), enrollment);
    }
    inner.commands.clear();
    inner.command_idempotency.clear();
    inner.batches.clear();
    inner.batch_idempotency.clear();
    inner.audit_log.clear();
    inner.calibration_sessions.clear();
    inner.history.clear();
    inner.latest_history_by_device.clear();
    inner.next_cursor = 1;
    inner.scanner = ScannerCounters::unavailable();
}

fn demo_template_device(
    definition: &crate::startup_config::DemoDeviceTemplate,
    now: DateTime<Utc>,
) -> (Device, SimulatorConfig) {
    let mut config = definition
        .simulator_profile
        .map(SimulatorConfig::from)
        .unwrap_or_default();
    let mut device = make_simulated_device(&definition.id, &definition.name, now);
    set_simulator_position(
        &mut device,
        definition.position_closed_percent,
        definition.position_closed_percent,
        now,
    );
    config.motor.reset(
        definition.position_closed_percent,
        definition.position_closed_percent,
        now,
    );
    config.synchronize_motor_rate();
    if definition.simulator_profile.is_some() {
        device.rssi_dbm = simulator_rssi(config.wireless_profile, now);
    }
    device.battery =
        simulator_battery_telemetry(config.battery_state, config.battery_percent_estimate, now);
    (device, config)
}

fn set_simulator_position(
    device: &mut Device,
    current_closed_percent: u8,
    target_closed_percent: u8,
    observed_at: DateTime<Utc>,
) {
    device.position = Some(position_value(
        current_closed_percent,
        target_closed_percent,
        observed_at,
        Source::Simulator,
    ));
    device.last_seen_at = observed_at;
    device.position_status = PositionStatus::Observed;
    device.movement_status = movement_status(current_closed_percent, target_closed_percent);
    let payload = simulated_manufacturer_payload(
        &device.advertised_name,
        current_closed_percent,
        target_closed_percent,
    );
    let mut manufacturer_data = SOMA_MANUFACTURER_ID.to_le_bytes().to_vec();
    manufacturer_data.extend_from_slice(&payload);
    device.manufacturer_data_hex = hex::encode(manufacturer_data);
    device.manufacturer_payload_hex = hex::encode(payload);
}

fn initialize_simulators(inner: &mut Inner, now: DateTime<Utc>) {
    let previous_primary_logical_id = inner.simulator.logical_id.clone();
    retarget_simulated_device(&mut inner.simulator, SIMULATOR_ID, SIMULATOR_NAME);
    if inner.simulator_two.is_none() {
        inner.simulator_two = Some(make_simulated_device(
            SECOND_SIMULATOR_ID,
            SECOND_SIMULATOR_NAME,
            now,
        ));
    } else if let Some(device) = inner.simulator_two.as_mut() {
        retarget_simulated_device(device, SECOND_SIMULATOR_ID, SECOND_SIMULATOR_NAME);
    }
    if inner.simulator_two_config.is_none() {
        inner.simulator_two_config = Some(SimulatorConfig::default());
    }
    if let Some(previous_logical_id) = previous_primary_logical_id {
        let current_logical_id = logical_id_for_name(SIMULATOR_NAME, "simulator");
        for record in inner
            .history
            .iter_mut()
            .filter(|record| record.device_id == SIMULATOR_ID)
        {
            record.logical_id = Some(current_logical_id.clone());
        }
        for enrollment in inner
            .enrollments
            .values_mut()
            .filter(|entry| entry.is_simulated)
        {
            if enrollment.logical_id == previous_logical_id {
                enrollment.advertised_name = SIMULATOR_NAME.to_owned();
                enrollment.logical_id = current_logical_id.clone();
            }
        }
    }
}

fn retarget_simulated_device(device: &mut Device, id: &str, name: &str) {
    let (current, target) = device
        .position
        .as_ref()
        .map(|position| {
            (
                position.current_closed_percent,
                position.target_closed_percent,
            )
        })
        .unwrap_or((100, 100));
    let payload = simulated_manufacturer_payload(name, current, target);
    let mut manufacturer_data = SOMA_MANUFACTURER_ID.to_le_bytes().to_vec();
    manufacturer_data.extend_from_slice(&payload);
    device.id = id.to_owned();
    device.logical_id = Some(logical_id_for_name(name, "simulator"));
    device.observed_address = Some(format!("simulator://{id}"));
    device.adapter_device_id = format!("simulator://{id}");
    device.advertised_name = name.to_owned();
    device.source = Source::Simulator;
    device.is_simulated = true;
    device.manufacturer_data_hex = hex::encode(manufacturer_data);
    device.manufacturer_payload_hex = hex::encode(payload);
}

fn refresh_simulator_after_start(
    device: &mut Device,
    config: &mut SimulatorConfig,
    now: DateTime<Utc>,
    publish_telemetry: bool,
) {
    if config.motor.is_uninitialized() {
        let (current, target) = device
            .position
            .as_ref()
            .map(|position| {
                (
                    position.current_closed_percent,
                    position.target_closed_percent,
                )
            })
            .unwrap_or((100, 100));
        config.motor.reset(current, target, now);
    } else {
        config.motor.resume_at(now);
    }
    config.synchronize_motor_rate();
    if publish_telemetry && !config.telemetry_paused {
        device.freshness = Freshness::Fresh;
        set_simulator_position(
            device,
            config.motor.current_closed_percent(),
            config.motor.target_closed_percent(),
            now,
        );
    }
    if publish_telemetry {
        device.battery =
            simulator_battery_telemetry(config.battery_state, config.battery_percent_estimate, now);
    }
}

fn refresh_simulators_after_start(inner: &mut Inner, now: DateTime<Utc>) {
    let publish_telemetry = inner.simulator_enabled;
    refresh_simulator_after_start(
        &mut inner.simulator,
        &mut inner.simulator_config,
        now,
        publish_telemetry,
    );
    if let (Some(device), Some(config)) = (
        inner.simulator_two.as_mut(),
        inner.simulator_two_config.as_mut(),
    ) {
        refresh_simulator_after_start(device, config, now, publish_telemetry);
    }
    for extra in inner.extra_simulators.values_mut() {
        refresh_simulator_after_start(&mut extra.device, &mut extra.config, now, publish_telemetry);
    }
}

fn advance_simulators(inner: &mut Inner, now: DateTime<Utc>) {
    advance_simulator(&mut inner.simulator, &mut inner.simulator_config, now);
    if let (Some(device), Some(config)) = (
        inner.simulator_two.as_mut(),
        inner.simulator_two_config.as_mut(),
    ) {
        advance_simulator(device, config, now);
    }
    for extra in inner.extra_simulators.values_mut() {
        advance_simulator(&mut extra.device, &mut extra.config, now);
    }
}

fn set_simulator_enabled(inner: &mut Inner, enabled: bool, now: DateTime<Utc>) -> bool {
    if inner.simulator_enabled == enabled {
        return false;
    }
    if enabled {
        inner.simulator_enabled = true;
        refresh_simulators_after_start(inner, now);
    } else {
        advance_simulators(inner, now);
        inner.simulator_enabled = false;
    }
    true
}

fn position_value(
    current_closed_percent: u8,
    target_closed_percent: u8,
    observed_at: DateTime<Utc>,
    source: Source,
) -> Position {
    Position {
        current_closed_percent,
        target_closed_percent,
        observed_at,
        source,
        confidence: if source == Source::Simulator {
            PositionConfidence::Simulated
        } else {
            PositionConfidence::ProjectConfirmed
        },
    }
}

fn simulator_by_id<'a>(inner: &'a Inner, id: &str) -> Option<(&'a Device, &'a SimulatorConfig)> {
    match id {
        SIMULATOR_ID => Some((&inner.simulator, &inner.simulator_config)),
        SECOND_SIMULATOR_ID => inner
            .simulator_two
            .as_ref()
            .zip(inner.simulator_two_config.as_ref()),
        _ => inner
            .extra_simulators
            .get(id)
            .map(|simulator| (&simulator.device, &simulator.config)),
    }
}

fn simulator_by_id_mut<'a>(
    inner: &'a mut Inner,
    id: &str,
) -> Option<(&'a mut Device, &'a mut SimulatorConfig)> {
    match id {
        SIMULATOR_ID => Some((&mut inner.simulator, &mut inner.simulator_config)),
        SECOND_SIMULATOR_ID => inner
            .simulator_two
            .as_mut()
            .zip(inner.simulator_two_config.as_mut()),
        _ => inner
            .extra_simulators
            .get_mut(id)
            .map(|simulator| (&mut simulator.device, &mut simulator.config)),
    }
}

fn simulator_id_for_logical_id(inner: &Inner, logical_id: &str) -> Option<&'static str> {
    DEMO_SIMULATOR_IDS.into_iter().find(|id| {
        simulator_by_id(inner, id)
            .is_some_and(|(device, _)| device.logical_id.as_deref() == Some(logical_id))
    })
}

fn simulator_count(inner: &Inner) -> usize {
    1 + usize::from(inner.simulator_two.is_some()) + inner.extra_simulators.len()
}

fn simulator_snapshots(inner: &Inner) -> Vec<Device> {
    DEMO_SIMULATOR_IDS
        .into_iter()
        .filter_map(|id| simulator_by_id(inner, id).map(|(device, _)| device_snapshot(device)))
        .collect()
}

fn simulator_statuses(inner: &Inner) -> Vec<SimulatorStatus> {
    DEMO_SIMULATOR_IDS
        .into_iter()
        .filter_map(|id| {
            simulator_by_id(inner, id).map(|(device, config)| simulator_status(device, config))
        })
        .collect()
}

fn simulator_status(device: &Device, config: &SimulatorConfig) -> SimulatorStatus {
    let position = device.position.as_ref();
    SimulatorStatus {
        id: device.id.clone(),
        advertised_name: device.advertised_name.clone(),
        scenario: config.scenario,
        wireless_profile: config.wireless_profile,
        battery_state: config.battery_state,
        battery_percent_estimate: config.battery_percent_estimate,
        travel_rate_percent_per_second: config.travel_rate_percent_per_second,
        connection_delay_ms: config.connection_delay_ms,
        write_response_delay_ms: config.write_response_delay_ms,
        telemetry_paused: config.telemetry_paused,
        current_closed_percent: position
            .map(|value| value.current_closed_percent)
            .unwrap_or(100),
        target_closed_percent: position
            .map(|value| value.target_closed_percent)
            .unwrap_or(100),
        motor_current_closed_percent: config.motor.current_closed_percent(),
        motor_target_closed_percent: config.motor.target_closed_percent(),
        motor_stalled: config.motor.is_stalled(),
    }
}

fn record_history(inner: &mut Inner, history_limit: usize) -> Result<bool, String> {
    let mut devices: Vec<_> = inner.devices.values().cloned().collect();
    if inner.simulator_enabled {
        devices.extend(simulator_snapshots(inner));
    }
    let mut changed = false;
    for device in devices {
        changed |= record_history_for_device(inner, &device);
    }
    prune_history(inner, history_limit);
    Ok(changed)
}

fn record_history_for_device(inner: &mut Inner, device: &Device) -> bool {
    let current_position = device.position.as_ref().map(|position| {
        (
            position.current_closed_percent,
            position.target_closed_percent,
        )
    });
    let latest = inner.latest_history_by_device.get(&device.id);
    let same_position = latest.is_some_and(|last| {
        last.position.as_ref().map(|position| {
            (
                position.current_closed_percent,
                position.target_closed_percent,
            )
        }) == current_position
    });
    if same_position
        && latest.is_some_and(|last| {
            device.last_seen_at.signed_duration_since(last.observed_at) < ChronoDuration::seconds(5)
        })
    {
        return false;
    }
    let record = HistoryObservation {
        cursor: inner.next_cursor,
        device_id: device.id.clone(),
        logical_id: device.logical_id.clone(),
        observed_at: device.last_seen_at,
        rssi_dbm: device.rssi_dbm,
        position_status: device.position_status,
        position: device.position.as_ref().map(|position| HistoryPosition {
            current_closed_percent: position.current_closed_percent,
            target_closed_percent: position.target_closed_percent,
        }),
    };
    inner.history.push_back(record.clone());
    inner
        .latest_history_by_device
        .insert(record.device_id.clone(), record);
    inner.next_cursor = inner.next_cursor.saturating_add(1);
    true
}

fn prune_history(inner: &mut Inner, history_limit: usize) {
    if inner.history.len() > history_limit {
        let remove = inner.history.len() - history_limit;
        for _ in 0..remove {
            let Some(record) = inner.history.pop_front() else {
                break;
            };
            if inner
                .latest_history_by_device
                .get(&record.device_id)
                .is_some_and(|latest| latest.cursor == record.cursor)
            {
                inner.latest_history_by_device.remove(&record.device_id);
            }
        }
    }
}

fn record_activity(
    inner: &mut Inner,
    id: Option<String>,
    kind: ActivityKind,
    subject: Option<String>,
    action: Option<Action>,
    status: Option<String>,
    detail: Option<String>,
) {
    inner.audit_log.push_back(AuditEntry {
        id: id.unwrap_or_else(|| Uuid::new_v4().to_string()),
        occurred_at: Utc::now(),
        kind,
        subject,
        action,
        status,
        detail,
        completed_at: None,
    });
    trim_audit_log(inner);
}

fn serialized_variant<T: Serialize>(value: T) -> String {
    match serde_json::to_value(value) {
        Ok(Value::String(value)) => value,
        _ => "unknown".into(),
    }
}

fn update_activity_status(inner: &mut Inner, id: &str, status: &str, completed_at: DateTime<Utc>) {
    set_activity_status(inner, id, status, Some(completed_at));
}

fn set_activity_status(
    inner: &mut Inner,
    id: &str,
    status: &str,
    completed_at: Option<DateTime<Utc>>,
) {
    if let Some(entry) = inner
        .audit_log
        .iter_mut()
        .rev()
        .find(|entry| entry.id == id)
    {
        entry.status = Some(status.to_owned());
        entry.completed_at = completed_at;
    }
}

fn trim_audit_log(inner: &mut Inner) {
    while inner.audit_log.len() > MAX_AUDIT_ENTRIES {
        inner.audit_log.pop_front();
    }
}

fn advance_simulator(device: &mut Device, config: &mut SimulatorConfig, now: DateTime<Utc>) {
    config.motor.advance_to(now);
    if config.telemetry_paused {
        return;
    }
    let current = config.motor.current_closed_percent();
    let target = config.motor.target_closed_percent();
    set_simulator_position(device, current, target, now);
    device.movement_status = movement_status(current, target);
    device.rssi_dbm = simulator_rssi(config.wireless_profile, now);
}

const AGENTLAB_CONNECT_DELAY_RANGE_MS: std::ops::RangeInclusive<u64> = 1_440..=5_240;
const AGENTLAB_WRITE_DELAY_RANGE_MS: std::ops::RangeInclusive<u64> = 109..=699;

fn simulator_transport_delays(
    profile: WirelessProfile,
    command_id: &str,
    configured_connection_delay_ms: u64,
    configured_write_delay_ms: u64,
) -> (u64, u64) {
    if profile != WirelessProfile::AgentlabRealistic {
        return (configured_connection_delay_ms, configured_write_delay_ms);
    }

    (
        deterministic_simulator_delay(command_id, "connect", AGENTLAB_CONNECT_DELAY_RANGE_MS),
        deterministic_simulator_delay(command_id, "gatt_write", AGENTLAB_WRITE_DELAY_RANGE_MS),
    )
}

fn deterministic_simulator_delay(
    command_id: &str,
    phase: &str,
    range: std::ops::RangeInclusive<u64>,
) -> u64 {
    let start = *range.start();
    let end = *range.end();
    let digest = Sha256::digest(format!("somaris-simulator:{command_id}:{phase}").as_bytes());
    let sample = u64::from_be_bytes(
        digest[..8]
            .try_into()
            .expect("SHA-256 digest includes at least eight bytes"),
    );
    start + sample % (end - start + 1)
}

async fn wait_for_simulator_phase(
    control: &BleCommandControl,
    deadline: tokio::time::Instant,
    delay_ms: u64,
) -> Result<(), BleFailure> {
    let delay = tokio::time::sleep(StdDuration::from_millis(delay_ms));
    tokio::pin!(delay);
    tokio::select! {
        biased;
        _ = control.cancelled() => Err(BleFailure::command_preempted()),
        result = tokio::time::timeout_at(deadline, &mut delay) => match result {
            Ok(()) => Ok(()),
            Err(_) => {
                control.request_deadline_cancel();
                Err(control.cancellation_failure())
            }
        }
    }
}

fn simulated_manufacturer_payload(
    advertised_name: &str,
    current_closed_percent: u8,
    target_closed_percent: u8,
) -> Vec<u8> {
    encode_soma_payload(
        advertised_name,
        current_closed_percent,
        target_closed_percent,
    )
}

fn simulator_battery_telemetry(
    state: BatteryState,
    percent_estimate: u8,
    now: DateTime<Utc>,
) -> BatteryTelemetry {
    match state {
        BatteryState::Unsupported => BatteryTelemetry {
            status: BatteryStatus::Unsupported,
            voltage_mv: None,
            percent_estimate: None,
            observed_at: None,
            last_attempt_at: None,
            error_code: None,
            failure_stage: None,
            source: Some(BatterySource::Simulator),
        },
        BatteryState::Unavailable => BatteryTelemetry {
            status: BatteryStatus::Unavailable,
            voltage_mv: (percent_estimate == 100).then_some(4210),
            percent_estimate: Some(percent_estimate),
            observed_at: Some(now - ChronoDuration::minutes(40)),
            last_attempt_at: Some(now - ChronoDuration::minutes(10)),
            error_code: Some("device_disconnected_during_service_resolution".into()),
            failure_stage: Some("service_resolution".into()),
            source: Some(BatterySource::Simulator),
        },
        BatteryState::ObservedSample => BatteryTelemetry {
            status: BatteryStatus::Observed,
            voltage_mv: (percent_estimate == 100).then_some(4230),
            percent_estimate: Some(percent_estimate),
            observed_at: Some(now),
            last_attempt_at: Some(now),
            error_code: None,
            failure_stage: None,
            source: Some(BatterySource::Simulator),
        },
    }
}

fn prune_registry(inner: &mut Inner, now: DateTime<Utc>) -> bool {
    let mut changed = false;
    inner.devices.retain(|_, device| {
        let age = now.signed_duration_since(device.last_seen_at);
        if age > ChronoDuration::minutes(10) {
            changed = true;
            false
        } else {
            let freshness = if age > ChronoDuration::seconds(60) {
                Freshness::Stale
            } else {
                Freshness::Fresh
            };
            changed |= freshness != device.freshness;
            device.freshness = freshness;
            true
        }
    });
    changed
}

fn oldest_evictable_devices(inner: &Inner, incoming_logical_id: &str) -> Option<Vec<String>> {
    let mut fresh_device_counts = HashMap::new();
    for device in inner
        .devices
        .values()
        .filter(|device| device.freshness == Freshness::Fresh)
    {
        if let Some(logical_id) = device.logical_id.as_deref() {
            *fresh_device_counts.entry(logical_id).or_insert(0usize) += 1;
        }
    }
    let enrolled_logical_ids: HashSet<_> = inner
        .enrollments
        .values()
        .filter(|enrollment| !enrollment.is_simulated)
        .map(|enrollment| enrollment.logical_id.as_str())
        .collect();

    let safe_candidate = inner
        .devices
        .iter()
        .filter(|(_, device)| {
            let Some(logical_id) = device.logical_id.as_deref() else {
                return true;
            };
            if enrolled_logical_ids.contains(logical_id) {
                return false;
            }
            if device.freshness != Freshness::Fresh {
                return true;
            }
            logical_id != incoming_logical_id && fresh_device_counts.get(logical_id) == Some(&1)
        })
        .min_by_key(|(_, device)| device.last_seen_at)
        .map(|(peripheral_id, _)| peripheral_id.clone());
    if let Some(peripheral_id) = safe_candidate {
        return Some(vec![peripheral_id]);
    }

    let mut ambiguous_groups: HashMap<&str, Vec<&str>> = HashMap::new();
    for (peripheral_id, device) in &inner.devices {
        let Some(logical_id) = device.logical_id.as_deref() else {
            continue;
        };
        if device.freshness == Freshness::Fresh
            && logical_id != incoming_logical_id
            && !enrolled_logical_ids.contains(logical_id)
            && fresh_device_counts
                .get(logical_id)
                .is_some_and(|count| *count > 1)
        {
            ambiguous_groups
                .entry(logical_id)
                .or_default()
                .push(peripheral_id);
        }
    }
    ambiguous_groups
        .into_iter()
        .min_by_key(|(_, peripheral_ids)| {
            peripheral_ids
                .iter()
                .filter_map(|peripheral_id| {
                    inner
                        .devices
                        .get(*peripheral_id)
                        .map(|device| device.last_seen_at)
                })
                .min()
        })
        .map(|(_, peripheral_ids)| peripheral_ids.into_iter().map(str::to_owned).collect())
}

fn logical_id_for_name(name: &str, namespace: &str) -> String {
    let digest = Sha256::digest(name.as_bytes());
    format!("{namespace}-{}", hex::encode(digest))
}

fn ble_failure_code(failure: &BleFailure) -> &'static str {
    match failure.stage {
        BleFailureStage::Adapter => "adapter_unavailable",
        BleFailureStage::DeviceConnection => "device_connection_failed",
        BleFailureStage::ServiceResolution => "service_resolution_failed",
        BleFailureStage::GattDiscovery => "gatt_discovery_failed",
        BleFailureStage::IdentityVerification => "identity_verification_failed",
        BleFailureStage::GattWrite => {
            if failure.outcome_unknown {
                "outcome_unknown"
            } else {
                "gatt_write_error"
            }
        }
        BleFailureStage::CommandDeadline => "command_timeout",
        BleFailureStage::CommandPreempted => "preempted_by_stop",
        BleFailureStage::BatteryDiscovery => "ba71_unsupported",
        BleFailureStage::BatteryRead => "battery_read_failed",
        BleFailureStage::FirmwareRead => "firmware_read_failed",
        BleFailureStage::UnsupportedFirmware => "firmware_unsupported",
        BleFailureStage::MotorSettingsDiscovery => "motor_settings_unsupported",
        BleFailureStage::MotorSettingsRead => "motor_settings_read_failed",
    }
}

fn device_snapshot(simulator: &Device) -> Device {
    let mut device = simulator.clone();
    let (current, target) = device
        .position
        .as_ref()
        .map(|position| {
            (
                position.current_closed_percent,
                position.target_closed_percent,
            )
        })
        .unwrap_or((100, 100));
    let payload = simulated_manufacturer_payload(&device.advertised_name, current, target);
    let mut manufacturer_data = SOMA_MANUFACTURER_ID.to_le_bytes().to_vec();
    manufacturer_data.extend_from_slice(&payload);
    device.manufacturer_data_hex = hex::encode(manufacturer_data);
    device.manufacturer_payload_hex = hex::encode(payload);
    device
}

async fn list_managed_devices(RequestState(state): RequestState, headers: HeaderMap) -> Response {
    state.refresh_integration_observations(None, false).await;
    let devices = state.managed_devices_snapshot().await;
    conditional_json(
        &headers,
        devices.clone(),
        envelope(devices.clone(), Some(devices.len() as u64)),
    )
}

async fn get_managed_device(
    RequestState(state): RequestState,
    RoutePath(id): RoutePath<String>,
    headers: HeaderMap,
) -> Response {
    if !state.inner.lock().await.enrollments.contains_key(&id) {
        return error_response(
            StatusCode::NOT_FOUND,
            "enrollment_not_found",
            "Blind is no longer enrolled.",
        );
    }
    state
        .refresh_integration_observations(Some(&id), true)
        .await;
    let inner = state.inner.lock().await;
    match inner.enrollments.get(&id) {
        Some(enrollment) => {
            let device = managed_with_batch_eligibility(&inner, enrollment.clone(), Utc::now());
            conditional_json(&headers, device.clone(), envelope(device, None))
        }
        None => error_response(
            StatusCode::NOT_FOUND,
            "enrollment_not_found",
            "Blind is no longer enrolled.",
        ),
    }
}

async fn list_device_commands(
    RequestState(state): RequestState,
    RoutePath(id): RoutePath<String>,
    headers: HeaderMap,
) -> Response {
    let ids = {
        let inner = state.inner.lock().await;
        if !inner.enrollments.contains_key(&id) {
            return error_response(
                StatusCode::NOT_FOUND,
                "enrollment_not_found",
                "Blind is no longer enrolled.",
            );
        }
        let mut commands: Vec<_> = inner
            .commands
            .values()
            .filter(|command| command.managed_device_id == id)
            .collect();
        commands.sort_by(|left, right| {
            (right.accepted_at, &right.id).cmp(&(left.accepted_at, &left.id))
        });
        commands
            .into_iter()
            .take(20)
            .map(|command| command.id.clone())
            .collect::<Vec<_>>()
    };
    let mut commands = Vec::new();
    for command_id in ids {
        if let Some(command) = command_snapshot(&state, &command_id).await {
            commands.push(command);
        }
    }
    conditional_json(
        &headers,
        commands.clone(),
        envelope(commands.clone(), Some(commands.len() as u64)),
    )
}

async fn list_blind_drivers(RequestState(state): RequestState, headers: HeaderMap) -> Response {
    let drivers = if state.physical_hardware_enabled() {
        state.blind_drivers.driver_ids()
    } else {
        Vec::new()
    };
    conditional_json(
        &headers,
        drivers.clone(),
        envelope(drivers.clone(), Some(drivers.len() as u64)),
    )
}

async fn list_rooms(RequestState(state): RequestState, headers: HeaderMap) -> Response {
    let inner = state.inner.lock().await;
    let rooms = room_summaries(&inner.rooms, &inner.enrollments);
    conditional_json(
        &headers,
        rooms.clone(),
        envelope(rooms.clone(), Some(rooms.len() as u64)),
    )
}

async fn create_room(
    RequestState(state): RequestState,
    payload: Result<Json<CreateRoomRequest>, JsonRejection>,
) -> Response {
    let request = match parse_json(payload) {
        Ok(value) => value,
        Err(response) => return *response,
    };
    let _configuration_guard = state.configuration_write_lock.lock().await;
    let mut inner = state.inner.lock().await;
    let room = match inner.rooms.create(&request.name) {
        Ok(room) => room,
        Err(RoomError::InvalidName) => {
            return error_response(
                StatusCode::BAD_REQUEST,
                "invalid_room",
                "Room names must contain 1 to 40 characters and cannot be named Unassigned.",
            );
        }
        Err(RoomError::NameConflict) => {
            return error_response(
                StatusCode::CONFLICT,
                "room_name_conflict",
                "A room with that name already exists.",
            );
        }
        Err(RoomError::NotFound) => unreachable!("room creation cannot return not found"),
    };
    record_activity(
        &mut inner,
        None,
        ActivityKind::RoomCreated,
        Some(room.name.clone()),
        None,
        None,
        None,
    );
    state.configuration_revision.fetch_add(1, Ordering::AcqRel);
    state.config_sync.notify_configuration_changed();
    if state.persist(&inner).await.is_err() {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "persistence_outcome_unknown",
            "Room creation may have been saved; refresh the room list.",
        );
    }
    let summary = room_summary(&room, &inner.enrollments);
    (StatusCode::CREATED, Json(envelope(summary, None))).into_response()
}

async fn update_device_room(
    RequestState(state): RequestState,
    RoutePath(id): RoutePath<String>,
    payload: Result<Json<RoomAssignmentRequest>, JsonRejection>,
) -> Response {
    let request = match parse_json(payload) {
        Ok(value) => value,
        Err(response) => return *response,
    };
    let requested = match (request.room, request.room_id) {
        (Some(room), None) => match room {
            Some(name) => match validate_room_name(&name) {
                Ok(name) => RequestedRoom::Name(name),
                Err(error) => return room_error_response(error),
            },
            None => RequestedRoom::Unassigned,
        },
        (None, Some(Some(id))) => RequestedRoom::Id(id),
        (None, Some(None)) => RequestedRoom::Unassigned,
        _ => {
            return error_response(
                StatusCode::BAD_REQUEST,
                "invalid_room_assignment",
                "Provide either room or room_id, including null to unassign the blind.",
            );
        }
    };
    let _configuration_guard = state.configuration_write_lock.lock().await;
    let mut inner = state.inner.lock().await;
    let room_count_before = inner.rooms.list().len();
    let Some(current) = inner.enrollments.get(&id).cloned() else {
        return error_response(
            StatusCode::NOT_FOUND,
            "enrollment_not_found",
            "Managed-device enrollment was not found.",
        );
    };
    let room = match requested {
        RequestedRoom::Name(name) => match inner.rooms.get_or_create(&name) {
            Ok(room) => Some(room),
            Err(RoomError::InvalidName) => {
                return error_response(
                    StatusCode::BAD_REQUEST,
                    "invalid_room",
                    "Room names must contain 1 to 40 characters and cannot be named Unassigned.",
                );
            }
            Err(RoomError::NameConflict) => unreachable!("get_or_create preserves names"),
            Err(RoomError::NotFound) => unreachable!("room name lookup cannot return not found"),
        },
        RequestedRoom::Id(id) => match inner.rooms.get(id) {
            Some(room) => Some(room.clone()),
            None => {
                return error_response(
                    StatusCode::NOT_FOUND,
                    "room_not_found",
                    "Room was not found.",
                );
            }
        },
        RequestedRoom::Unassigned => None,
    };
    let room_id = room.as_ref().map(|room| room.id);
    let room_name = room.as_ref().map(|room| room.name.as_str());
    let label = room
        .as_ref()
        .map(|room| strip_room_prefix(&current.label, &room.name))
        .unwrap_or_else(|| current.label.clone());
    let changed = current.room_id != room_id || current.label != label;
    let rooms_changed = inner.rooms.list().len() != room_count_before;
    let Some(enrollment) = inner.enrollments.get_mut(&id) else {
        unreachable!("enrollment was checked while holding the state lock");
    };
    enrollment.room_id = room_id;
    enrollment.label = label;
    let enrollment = enrollment.clone();
    if rooms_changed {
        state.configuration_revision.fetch_add(1, Ordering::AcqRel);
        state.config_sync.notify_configuration_changed();
    }
    if changed {
        let detail = match room_name {
            Some(room) => format!("Room: {room}"),
            None => "Room: Unassigned".to_owned(),
        };
        record_activity(
            &mut inner,
            None,
            ActivityKind::RoomAssignmentChanged,
            Some(enrollment.label.clone()),
            None,
            None,
            Some(detail),
        );
    }
    if changed && state.persist(&inner).await.is_err() {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "persistence_outcome_unknown",
            "Room assignment may have been saved; refresh the managed-device list.",
        );
    }
    let managed = managed_device(&inner, enrollment);
    (StatusCode::OK, Json(envelope(managed, None))).into_response()
}

async fn rename_room(
    RequestState(state): RequestState,
    RoutePath(identifier): RoutePath<String>,
    payload: Result<Json<RenameRoomRequest>, JsonRejection>,
) -> Response {
    let request = match parse_json(payload) {
        Ok(value) => value,
        Err(response) => return *response,
    };
    let _configuration_guard = state.configuration_write_lock.lock().await;
    let mut inner = state.inner.lock().await;
    let Some(room) = room_by_identifier(&inner.rooms, &identifier).cloned() else {
        return error_response(
            StatusCode::NOT_FOUND,
            "room_not_found",
            "Room was not found.",
        );
    };
    let renamed = match inner.rooms.rename(room.id, &request.name) {
        Ok(room) => room,
        Err(RoomError::InvalidName) => {
            return error_response(
                StatusCode::BAD_REQUEST,
                "invalid_room",
                "Room names must contain 1 to 40 characters and cannot be named Unassigned.",
            );
        }
        Err(RoomError::NameConflict) => {
            return error_response(
                StatusCode::CONFLICT,
                "room_name_conflict",
                "A room with that name already exists.",
            );
        }
        Err(RoomError::NotFound) => {
            return error_response(
                StatusCode::NOT_FOUND,
                "room_not_found",
                "Room was not found.",
            );
        }
    };
    let updated_count = inner
        .enrollments
        .values()
        .filter(|enrollment| enrollment.room_id == Some(renamed.id))
        .count() as u64;
    if renamed.name == room.name {
        let summary = room_summary(&renamed, &inner.enrollments);
        return (
            StatusCode::OK,
            Json(envelope(
                RoomMutationResult {
                    room: summary,
                    updated_count: 0,
                    unassigned_count: 0,
                },
                None,
            )),
        )
            .into_response();
    }
    record_activity(
        &mut inner,
        None,
        ActivityKind::RoomRenamed,
        Some(room.name.clone()),
        None,
        None,
        Some(format!(
            "Renamed to {} · {updated_count} blinds",
            renamed.name
        )),
    );
    state.configuration_revision.fetch_add(1, Ordering::AcqRel);
    state.config_sync.notify_configuration_changed();
    if state.persist(&inner).await.is_err() {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "persistence_outcome_unknown",
            "Room rename may have been saved; refresh the managed-device list.",
        );
    }
    (
        StatusCode::OK,
        Json(envelope(
            RoomMutationResult {
                room: room_summary(&renamed, &inner.enrollments),
                updated_count,
                unassigned_count: 0,
            },
            None,
        )),
    )
        .into_response()
}

async fn update_room_presentation(
    RequestState(state): RequestState,
    RoutePath(identifier): RoutePath<String>,
    payload: Result<Json<UpdateRoomPresentationRequest>, JsonRejection>,
) -> Response {
    let request = match parse_json(payload) {
        Ok(value) => value,
        Err(response) => return *response,
    };
    let _configuration_guard = state.configuration_write_lock.lock().await;
    let mut inner = state.inner.lock().await;
    let Some(current) = room_by_identifier(&inner.rooms, &identifier).cloned() else {
        return error_response(
            StatusCode::NOT_FOUND,
            "room_not_found",
            "Room was not found.",
        );
    };
    let presentation = RoomPresentation {
        display_order: request
            .display_order
            .unwrap_or(current.presentation.display_order),
        color: request.color.unwrap_or(current.presentation.color),
        icon: request.icon.unwrap_or(current.presentation.icon),
    };
    if presentation == current.presentation {
        return (
            StatusCode::OK,
            Json(envelope(room_summary(&current, &inner.enrollments), None)),
        )
            .into_response();
    }
    let updated = match inner.rooms.set_presentation(current.id, presentation) {
        Ok(room) => room,
        Err(RoomError::NotFound) => {
            return error_response(
                StatusCode::NOT_FOUND,
                "room_not_found",
                "Room was not found.",
            );
        }
        Err(_) => unreachable!("updating room presentation cannot validate a room name"),
    };
    state.configuration_revision.fetch_add(1, Ordering::AcqRel);
    state.config_sync.notify_configuration_changed();
    if state.persist(&inner).await.is_err() {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "persistence_outcome_unknown",
            "Room appearance may have been saved; refresh the room list.",
        );
    }
    (
        StatusCode::OK,
        Json(envelope(room_summary(&updated, &inner.enrollments), None)),
    )
        .into_response()
}

async fn remove_room(
    RequestState(state): RequestState,
    RoutePath(identifier): RoutePath<String>,
) -> Response {
    let _configuration_guard = state.configuration_write_lock.lock().await;
    let mut inner = state.inner.lock().await;
    let Some(room) = room_by_identifier(&inner.rooms, &identifier).cloned() else {
        return error_response(
            StatusCode::NOT_FOUND,
            "room_not_found",
            "Room was not found.",
        );
    };
    let mut unassigned_count = 0;
    for enrollment in inner.enrollments.values_mut() {
        if enrollment.room_id == Some(room.id) {
            enrollment.room_id = None;
            unassigned_count += 1;
        }
    }
    let removed = match inner.rooms.remove(room.id) {
        Ok(room) => room,
        Err(RoomError::NotFound) => {
            return error_response(
                StatusCode::NOT_FOUND,
                "room_not_found",
                "Room was not found.",
            );
        }
        Err(_) => unreachable!("removing a room does not validate its name"),
    };
    record_activity(
        &mut inner,
        None,
        ActivityKind::RoomRemoved,
        Some(removed.name.clone()),
        None,
        None,
        Some(format!("Unassigned {unassigned_count} blinds")),
    );
    state.configuration_revision.fetch_add(1, Ordering::AcqRel);
    state.config_sync.notify_configuration_changed();
    if state.persist(&inner).await.is_err() {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "persistence_outcome_unknown",
            "Room removal may have been saved; refresh the managed-device list.",
        );
    }
    (
        StatusCode::OK,
        Json(envelope(
            RoomMutationResult {
                room: RoomSummary {
                    id: removed.id,
                    name: removed.name,
                    blind_count: unassigned_count,
                    presentation: removed.presentation,
                },
                updated_count: unassigned_count,
                unassigned_count,
            },
            None,
        )),
    )
        .into_response()
}

fn room_error_response(error: RoomError) -> Response {
    match error {
        RoomError::InvalidName => error_response(
            StatusCode::BAD_REQUEST,
            "invalid_room",
            "Room names must contain 1 to 40 characters and cannot be named Unassigned.",
        ),
        RoomError::NameConflict => error_response(
            StatusCode::CONFLICT,
            "room_name_conflict",
            "A room with that name already exists.",
        ),
        RoomError::NotFound => error_response(
            StatusCode::NOT_FOUND,
            "room_not_found",
            "Room was not found.",
        ),
    }
}

fn room_by_identifier<'a>(rooms: &'a RoomDirectory, identifier: &str) -> Option<&'a Room> {
    RoomId::parse(identifier)
        .and_then(|id| rooms.get(id))
        .or_else(|| rooms.find_by_name(identifier))
}

fn room_summary(room: &Room, enrollments: &HashMap<String, Enrollment>) -> RoomSummary {
    RoomSummary {
        id: room.id,
        name: room.name.clone(),
        blind_count: enrollments
            .values()
            .filter(|enrollment| enrollment.room_id == Some(room.id))
            .count() as u64,
        presentation: room.presentation.clone(),
    }
}

fn room_summaries(
    rooms: &RoomDirectory,
    enrollments: &HashMap<String, Enrollment>,
) -> Vec<RoomSummary> {
    rooms
        .list()
        .iter()
        .map(|room| room_summary(room, enrollments))
        .collect()
}

fn strip_room_prefix(label: &str, room: &str) -> String {
    if room.is_empty() {
        return label.to_owned();
    }
    let mut label_chars = label.char_indices();
    let mut prefix_end = 0;
    for room_char in room.chars() {
        let Some((byte_index, label_char)) = label_chars.next() else {
            return label.to_owned();
        };
        if label_char.to_lowercase().to_string() != room_char.to_lowercase().to_string() {
            return label.to_owned();
        }
        prefix_end = byte_index + label_char.len_utf8();
    }
    let remainder = label[prefix_end..].trim_start();
    for separator in ['—', '–', '-', ':'] {
        if let Some(suffix) = remainder.strip_prefix(separator) {
            let suffix = suffix.trim();
            if !suffix.is_empty() {
                return suffix.to_owned();
            }
        }
    }
    label.to_owned()
}

async fn get_motor_settings(
    RequestState(state): RequestState,
    RoutePath(managed_device_id): RoutePath<String>,
) -> Response {
    if !state.ble_enabled {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "physical_control_disabled",
            "Bluetooth control is disabled.",
        );
    }
    let (expected_name, peripheral_id) = {
        let mut inner = state.inner.lock().await;
        prune_registry(&mut inner, Utc::now());
        let Some(enrollment) = inner.enrollments.get(&managed_device_id).cloned() else {
            return error_response(
                StatusCode::NOT_FOUND,
                "enrollment_not_found",
                "Managed device was not found.",
            );
        };
        if enrollment.is_simulated || enrollment.driver_id.is_some() {
            return error_response(
                StatusCode::CONFLICT,
                "physical_device_required",
                "Motor settings are available only for physical BLE devices.",
            );
        }
        let matches: Vec<_> = inner
            .devices
            .values()
            .filter(|device| {
                !device.is_simulated
                    && device.logical_id.as_deref() == Some(enrollment.logical_id.as_str())
                    && device.advertised_name == enrollment.advertised_name
            })
            .collect();
        if matches.len() > 1 {
            return error_response(
                StatusCode::CONFLICT,
                "device_identity_ambiguous",
                "A unique fresh BLE observation is required to read motor settings.",
            );
        }
        let Some(device) = matches.first().copied() else {
            return error_response(
                StatusCode::CONFLICT,
                "device_not_ready",
                "A fresh BLE observation is required to read motor settings.",
            );
        };
        if device.freshness != Freshness::Fresh
            || Utc::now().signed_duration_since(device.last_seen_at) > ChronoDuration::seconds(60)
        {
            return error_response(
                StatusCode::CONFLICT,
                "device_not_ready",
                "A fresh BLE observation is required to read motor settings.",
            );
        }
        (enrollment.advertised_name, device.adapter_device_id.clone())
    };
    let Some(adapter) = state.ble_adapter.read().await.clone() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "adapter_unavailable",
            "The Bluetooth adapter is unavailable.",
        );
    };

    let control = BleCommandControl::new();
    state
        .register_background_read(
            &managed_device_id,
            &control,
            BackgroundReadKind::MotorSettings,
        )
        .await;
    let lock = {
        let mut locks = state.device_locks.lock().await;
        locks
            .entry(managed_device_id.clone())
            .or_insert_with(|| Arc::new(Semaphore::new(1)))
            .clone()
    };
    let device_permit = tokio::select! {
        biased;
        _ = control.cancelled() => None,
        permit = lock.acquire_owned() => permit.ok(),
    };
    let Some(_device_permit) = device_permit else {
        state
            .unregister_background_read(&managed_device_id, &control)
            .await;
        return error_response(
            StatusCode::CONFLICT,
            "preempted_by_stop",
            "The motor settings read was preempted by Stop.",
        );
    };
    let adapter_permit = tokio::select! {
        biased;
        _ = control.cancelled() => None,
        permit = state.adapter_slots.clone().acquire_owned() => permit.ok(),
    };
    let Some(_adapter_permit) = adapter_permit else {
        state
            .unregister_background_read(&managed_device_id, &control)
            .await;
        return error_response(
            StatusCode::CONFLICT,
            "preempted_by_stop",
            "The motor settings read was preempted by Stop.",
        );
    };
    let response = tokio::time::timeout(
        StdDuration::from_secs(30),
        adapter.read_motor_settings(&peripheral_id, &expected_name, &control),
    )
    .await;
    let phase_timings = control.timings();
    state
        .unregister_background_read(&managed_device_id, &control)
        .await;

    match response {
        Ok(Ok(settings)) => {
            let result = MotorSettingsData {
                firmware_version: settings.firmware_version,
                motor_speed_readback_status: settings.motor_speed_readback_status,
                motor_speed_percent: settings.motor_speed_percent,
                local_time_offset_minutes: settings.local_time_offset_minutes,
                boot_sequence: settings.boot_sequence,
                sunrise_epoch_seconds: settings.sunrise_epoch_seconds,
                sunset_epoch_seconds: settings.sunset_epoch_seconds,
                phase_timings,
                observed_at: Utc::now(),
            };
            (StatusCode::OK, Json(envelope(result, None))).into_response()
        }
        Ok(Err(failure)) => {
            let (status, code, message) = if failure.stage == BleFailureStage::CommandPreempted {
                (
                    StatusCode::CONFLICT,
                    "preempted_by_stop",
                    "The motor settings read was preempted by Stop.",
                )
            } else {
                (
                    StatusCode::SERVICE_UNAVAILABLE,
                    ble_failure_code(&failure),
                    "The motor settings could not be read from the blind.",
                )
            };
            error_response_with_phase_timings(status, code, message, Some(phase_timings))
        }
        Err(_) => error_response_with_phase_timings(
            StatusCode::GATEWAY_TIMEOUT,
            "motor_settings_timeout",
            "Timed out reading motor settings from the blind.",
            Some(phase_timings),
        ),
    }
}

async fn enroll_device(
    RequestState(state): RequestState,
    payload: Result<Json<EnrollmentRequest>, JsonRejection>,
) -> Response {
    let request = match parse_json(payload) {
        Ok(value) => value,
        Err(response) => return *response,
    };
    let label = request.label.trim().to_owned();
    if label.is_empty() || label.chars().count() > 64 {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_label",
            "label must contain 1 to 64 characters.",
        );
    }
    if request.room.is_some() && request.room_id.is_some() {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_room_assignment",
            "Provide either room or room_id.",
        );
    }
    let requested_room = match request.room.as_deref() {
        Some(room) => match validate_room_name(room) {
            Ok(room) => Some(room),
            Err(_) => {
                return error_response(
                    StatusCode::BAD_REQUEST,
                    "invalid_room",
                    "room must contain 1 to 40 characters and cannot be named Unassigned.",
                );
            }
        },
        None => None,
    };
    let requested_room_id = request.room_id;
    if request.driver_id.is_some() || request.driver_config.is_some() {
        return enroll_integrated_device(
            state,
            request,
            label.clone(),
            requested_room,
            requested_room_id,
        )
        .await;
    }
    let mut inner = state.inner.lock().await;
    prune_registry(&mut inner, Utc::now());
    let observed = if inner.simulator_enabled {
        simulator_snapshots(&inner)
            .into_iter()
            .find(|device| device.id == request.observed_device_id)
    } else {
        None
    }
    .or_else(|| {
        inner
            .devices
            .values()
            .find(|device| device.id == request.observed_device_id)
            .cloned()
    });
    let Some(observed) = observed else {
        return error_response(
            StatusCode::NOT_FOUND,
            "device_not_found",
            "The observed device was not found.",
        );
    };
    if state.demo_mode && !observed.is_simulated {
        return error_response(
            StatusCode::FORBIDDEN,
            "physical_control_disabled",
            "Physical devices cannot be enrolled in demo mode.",
        );
    }
    if !state.physical_hardware_enabled() && !observed.is_simulated {
        return error_response(
            StatusCode::FORBIDDEN,
            "hardware_disabled",
            "Physical-device enrollment is disabled by local deployment policy.",
        );
    }
    if observed.freshness != Freshness::Fresh {
        return error_response(
            StatusCode::CONFLICT,
            "device_not_ready",
            "A fresh device observation is required for enrollment.",
        );
    }
    let Some(logical_id) = observed.logical_id.clone() else {
        return error_response(
            StatusCode::CONFLICT,
            "identity_unavailable",
            "The observed device has no stable logical identity.",
        );
    };
    if inner
        .enrollments
        .values()
        .any(|entry| entry.logical_id == logical_id && entry.is_simulated == observed.is_simulated)
    {
        return error_response(
            StatusCode::CONFLICT,
            "duplicate_device",
            "This device is already enrolled.",
        );
    }
    if observed.is_simulated
        && inner
            .enrollments
            .values()
            .filter(|entry| entry.is_simulated)
            .count()
            >= if state.demo_mode {
                DEMO_SIMULATOR_IDS.len()
            } else {
                MAX_SIMULATOR_ENROLLMENTS
            }
    {
        return error_response(
            StatusCode::CONFLICT,
            "simulator_limit_reached",
            if state.demo_mode {
                "A maximum of four demo blinds can be enrolled. Remove one before adding another."
            } else {
                "A maximum of two simulators can be enrolled. Remove a simulator before adding another."
            },
        );
    }
    if !observed.is_simulated
        && inner
            .devices
            .values()
            .filter(|device| {
                !device.is_simulated
                    && device.logical_id.as_deref() == Some(logical_id.as_str())
                    && device.freshness == Freshness::Fresh
            })
            .count()
            != 1
    {
        return error_response(
            StatusCode::CONFLICT,
            "ambiguous_device",
            "The advertised name matches more than one fresh device.",
        );
    }
    let room = match (requested_room_id, requested_room.as_deref()) {
        (Some(id), None) => match inner.rooms.get(id) {
            Some(room) => Some(room.clone()),
            None => {
                return error_response(
                    StatusCode::NOT_FOUND,
                    "room_not_found",
                    "Room was not found.",
                );
            }
        },
        (None, Some(name)) => match inner.rooms.get_or_create(name) {
            Ok(room) => Some(room),
            Err(error) => return room_error_response(error),
        },
        (None, None) => None,
        (Some(_), Some(_)) => unreachable!("room and room_id are mutually exclusive"),
    };
    let label = room
        .as_ref()
        .map(|room| strip_room_prefix(&label, &room.name))
        .unwrap_or(label);
    let enrollment = Enrollment {
        id: Uuid::new_v4().to_string(),
        label,
        advertised_name: observed.advertised_name,
        logical_id,
        is_simulated: observed.is_simulated,
        created_at: Utc::now(),
        room_id: room.map(|room| room.id),
        room: None,
        driver_id: None,
        driver_config: None,
    };
    inner
        .enrollments
        .insert(enrollment.id.clone(), enrollment.clone());
    record_activity(
        &mut inner,
        None,
        ActivityKind::EnrollmentAdded,
        Some(enrollment.label.clone()),
        None,
        None,
        None,
    );
    if state.persist(&inner).await.is_err() {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "persistence_outcome_unknown",
            "Enrollment may have been saved; refresh the managed-device list.",
        );
    }
    let response = enrollment_view(&inner, &enrollment);
    (StatusCode::CREATED, Json(envelope(response, None))).into_response()
}

async fn enroll_integrated_device(
    state: AppState,
    request: EnrollmentRequest,
    requested_label: String,
    requested_room: Option<String>,
    requested_room_id: Option<RoomId>,
) -> Response {
    let (Some(driver_id), Some(driver_config)) = (request.driver_id, request.driver_config) else {
        return error_response(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_driver_config",
            "driver_id and driver_config must be supplied together.",
        );
    };
    if !request.observed_device_id.is_empty() {
        return error_response(
            StatusCode::UNPROCESSABLE_ENTITY,
            "ambiguous_enrollment_request",
            "Use either observed_device_id or driver_id with driver_config.",
        );
    }
    if state.demo_mode {
        return error_response(
            StatusCode::FORBIDDEN,
            "physical_control_disabled",
            "LAN devices cannot be enrolled in demo mode.",
        );
    }
    if !state.physical_hardware_enabled() {
        return error_response(
            StatusCode::FORBIDDEN,
            "hardware_disabled",
            "LAN device enrollment is disabled by local deployment policy.",
        );
    }
    if let Some(room_id) = requested_room_id
        && state.inner.lock().await.rooms.get(room_id).is_none()
    {
        return error_response(
            StatusCode::NOT_FOUND,
            "room_not_found",
            "Room was not found.",
        );
    }
    if config_contains_secret_material(&driver_config) {
        return error_response(
            StatusCode::UNPROCESSABLE_ENTITY,
            "credentials_not_allowed",
            "Store credentials outside enrollment configuration and pass a credential reference instead.",
        );
    }
    let Some(driver) = state.blind_drivers.get(&driver_id) else {
        return error_response(
            StatusCode::UNPROCESSABLE_ENTITY,
            "unknown_driver",
            "The requested blind driver is not registered.",
        );
    };
    let config_bytes = serde_json::to_vec(&driver_config).unwrap_or_default();
    let logical_id = format!("{driver_id}:{}", hex::encode(Sha256::digest(config_bytes)));
    {
        let inner = state.inner.lock().await;
        if let Some(response) = integration_enrollment_guard(&inner, &driver_id, &logical_id) {
            return response;
        }
    }
    // Validate before consuming a scarce network-probe slot. The deployment
    // policy check above remains earlier so hardware-off mode does not invoke
    // driver validation at all.
    if let Err(failure) = driver.validate_config(&driver_config) {
        if failure.code == "destination_not_allowed" {
            return error_response(
                StatusCode::UNPROCESSABLE_ENTITY,
                "destination_not_allowed",
                "The configured destination is not permitted by this driver's network policy.",
            );
        }
        return error_response(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_driver_config",
            "The driver configuration is invalid.",
        );
    }
    let probe_permit = match state
        .integration_enrollment_probes
        .clone()
        .try_acquire_owned()
    {
        Ok(permit) => permit,
        Err(_) => {
            return error_response(
                StatusCode::TOO_MANY_REQUESTS,
                "integration_probe_busy",
                "Too many LAN device enrollments are being checked. Retry shortly.",
            );
        }
    };
    let observation =
        match tokio::time::timeout(StdDuration::from_secs(5), driver.observe(&driver_config)).await
        {
            Ok(Ok(observation)) => observation,
            Ok(Err(_)) => {
                return error_response(
                    StatusCode::BAD_GATEWAY,
                    "integration_unavailable",
                    "The device did not return a valid status response.",
                );
            }
            Err(_) => {
                return error_response(
                    StatusCode::GATEWAY_TIMEOUT,
                    "integration_timeout",
                    "The device did not respond before the enrollment timeout.",
                );
            }
        };
    drop(probe_permit);
    let mut inner = state.inner.lock().await;
    if let Some(response) = integration_enrollment_guard(&inner, &driver_id, &logical_id) {
        return response;
    }
    let room = match (requested_room_id, requested_room.as_deref()) {
        (Some(id), None) => match inner.rooms.get(id) {
            Some(room) => Some(room.clone()),
            None => {
                return error_response(
                    StatusCode::NOT_FOUND,
                    "room_not_found",
                    "Room was not found.",
                );
            }
        },
        (None, Some(name)) => match inner.rooms.get_or_create(name) {
            Ok(room) => Some(room),
            Err(error) => return room_error_response(error),
        },
        (None, None) => None,
        (Some(_), Some(_)) => unreachable!("room and room_id are mutually exclusive"),
    };
    let label = room
        .as_ref()
        .map(|room| strip_room_prefix(&requested_label, &room.name))
        .unwrap_or(requested_label);
    let enrollment = Enrollment {
        id: Uuid::new_v4().to_string(),
        label: label.clone(),
        advertised_name: label.clone(),
        logical_id,
        is_simulated: false,
        created_at: Utc::now(),
        room_id: room.map(|room| room.id),
        room: None,
        driver_id: Some(driver_id),
        driver_config: Some(driver_config),
    };
    inner.integration_observations.insert(
        enrollment.id.clone(),
        IntegrationObservation {
            state: observation,
            observed_at: Utc::now(),
            poll_failed: false,
        },
    );
    inner
        .enrollments
        .insert(enrollment.id.clone(), enrollment.clone());
    record_activity(
        &mut inner,
        None,
        ActivityKind::EnrollmentAdded,
        Some(label),
        None,
        None,
        None,
    );
    state.state_changes.publish();
    if state.persist(&inner).await.is_err() {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "persistence_outcome_unknown",
            "Enrollment may have been saved; refresh the managed-device list.",
        );
    }
    let response = enrollment_view(&inner, &enrollment);
    (StatusCode::CREATED, Json(envelope(response, None))).into_response()
}

fn integration_enrollment_guard(
    inner: &Inner,
    driver_id: &str,
    logical_id: &str,
) -> Option<Response> {
    if inner.enrollments.values().any(|entry| {
        entry.driver_id.as_deref() == Some(driver_id) && entry.logical_id == logical_id
    }) {
        return Some(error_response(
            StatusCode::CONFLICT,
            "duplicate_device",
            "This integrated device is already enrolled.",
        ));
    }
    let count = inner
        .enrollments
        .values()
        .filter(|entry| entry.driver_id.is_some())
        .count();
    (count >= MAX_LAN_INTEGRATION_ENROLLMENTS).then(|| {
        error_response(
            StatusCode::CONFLICT,
            "integration_limit_reached",
            "The LAN integration enrollment limit has been reached.",
        )
    })
}

fn config_contains_secret_material(config: &Value) -> bool {
    match config {
        Value::Object(object) => object.iter().any(|(key, value)| {
            let normalized = key.to_ascii_lowercase().replace(['-', '_'], "");
            let secret_key = [
                "password",
                "passphrase",
                "secret",
                "apikey",
                "authorization",
                "credential",
            ]
            .iter()
            .any(|needle| normalized.contains(needle))
                || (normalized.contains("token") && !normalized.ends_with("id"));
            (secret_key && !normalized.ends_with("ref")) || config_contains_secret_material(value)
        }),
        Value::Array(values) => values.iter().any(config_contains_secret_material),
        _ => false,
    }
}

async fn remove_enrollment(
    RequestState(state): RequestState,
    RoutePath(id): RoutePath<String>,
) -> Response {
    let mut inner = state.inner.lock().await;
    if !inner.enrollments.contains_key(&id) {
        return error_response(
            StatusCode::NOT_FOUND,
            "enrollment_not_found",
            "Managed-device enrollment was not found.",
        );
    }
    if inner.commands.values().any(|command| {
        command.managed_device_id == id
            && matches!(
                command.status,
                CommandStatus::Queued | CommandStatus::Connecting
            )
    }) {
        return error_response(
            StatusCode::CONFLICT,
            "commands_pending",
            "The enrollment has queued or running commands.",
        );
    }
    if inner.calibration_sessions.contains_key(&id) {
        return error_response(
            StatusCode::CONFLICT,
            "calibration_active",
            "End endpoint calibration before removing this enrollment.",
        );
    }
    let enrollment = inner
        .enrollments
        .remove(&id)
        .expect("the enrollment was checked above");
    inner.integration_observations.remove(&id);
    record_activity(
        &mut inner,
        None,
        ActivityKind::EnrollmentRemoved,
        Some(enrollment.label),
        None,
        None,
        None,
    );
    state.integration_poll_attempts.lock().await.remove(&id);
    if state.persist(&inner).await.is_err() {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "persistence_outcome_unknown",
            "Enrollment removal may have completed; refresh the managed-device list.",
        );
    }
    StatusCode::NO_CONTENT.into_response()
}

async fn queue_command(
    RequestState(state): RequestState,
    RoutePath(id): RoutePath<String>,
    headers: HeaderMap,
    payload: Result<Json<CommandRequest>, JsonRejection>,
) -> Response {
    let request = match parse_json(payload) {
        Ok(value) => value,
        Err(response) => return *response,
    };
    state
        .refresh_integration_observations(Some(&id), false)
        .await;
    if request
        .expected_label
        .as_deref()
        .is_some_and(|label| !valid_expected_label(label))
    {
        return error_response(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_expected_label",
            "expected_label must match a current device label and contain 1 to 64 characters.",
        );
    }
    match request.action {
        Action::SetPosition => match request.position_closed_percent {
            Some(0..=100) if request.motor_speed_percent.is_none() => {}
            Some(_) => {
                return error_response(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "invalid_position",
                    "position_closed_percent must be from 0 to 100 and motor_speed_percent must be omitted.",
                );
            }
            None => {
                return error_response(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "position_required",
                    "set_position requires position_closed_percent from 0 to 100.",
                );
            }
        },
        Action::SetMotorSpeed => match request.motor_speed_percent {
            Some(0..=100) if request.position_closed_percent.is_none() => {}
            Some(_) => {
                return error_response(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "invalid_motor_speed",
                    "motor_speed_percent must be from 0 to 100 and position_closed_percent must be omitted.",
                );
            }
            None => {
                return error_response(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "motor_speed_required",
                    "set_motor_speed requires motor_speed_percent from 0 to 100.",
                );
            }
        },
        _ if request.position_closed_percent.is_some() => {
            return error_response(
                StatusCode::UNPROCESSABLE_ENTITY,
                "unexpected_position",
                "position_closed_percent is only valid for set_position.",
            );
        }
        _ if request.motor_speed_percent.is_some() => {
            return error_response(
                StatusCode::UNPROCESSABLE_ENTITY,
                "unexpected_motor_speed",
                "motor_speed_percent is only valid for set_motor_speed.",
            );
        }
        _ => {}
    }
    let Some(key) = idempotency_key(&headers) else {
        return error_response(
            StatusCode::BAD_REQUEST,
            "idempotency_key_required",
            "Idempotency-Key must contain 1 to 128 characters.",
        );
    };
    match submit_command(
        &state,
        CommandSubmission {
            managed_device_id: &id,
            action: request.action,
            target_closed_percent: request.position_closed_percent,
            motor_speed_percent: request.motor_speed_percent,
            expected_label: request.expected_label.as_deref(),
            key,
            toggle: None,
        },
    )
    .await
    {
        Ok((command, is_new)) => {
            if is_new {
                tokio::spawn(process_command(state.clone(), command.id.clone()));
            }
            let command = command_snapshot(&state, &command.id)
                .await
                .unwrap_or(command);
            (StatusCode::ACCEPTED, Json(envelope(command, None))).into_response()
        }
        Err(error) => error.into_response(),
    }
}

async fn toggle_device(
    RequestState(state): RequestState,
    RoutePath(id): RoutePath<String>,
    headers: HeaderMap,
    payload: Option<Json<ToggleRequest>>,
) -> Response {
    let expected_label = payload.and_then(|Json(request)| request.expected_label);
    let Some(key) = idempotency_key(&headers) else {
        return error_response(
            StatusCode::BAD_REQUEST,
            "idempotency_key_required",
            "Idempotency-Key must contain 1 to 128 characters.",
        );
    };
    let idempotency_id = format!("command:{id}:{key}");
    let existing = {
        let inner = state.inner.lock().await;
        if let Some(command_id) = inner.command_idempotency.get(&idempotency_id)
            && let Some(command) = inner.commands.get(command_id)
        {
            Some(command.clone())
        } else {
            None
        }
    };
    if let Some(command) = existing {
        let command = command_snapshot(&state, &command.id)
            .await
            .unwrap_or(command);
        return (StatusCode::ACCEPTED, Json(envelope(command, None))).into_response();
    }
    state
        .refresh_integration_observations(Some(&id), false)
        .await;
    if expected_label
        .as_deref()
        .is_some_and(|label| !valid_expected_label(label))
    {
        return error_response(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_expected_label",
            "expected_label must match a current device label and contain 1 to 64 characters.",
        );
    }
    if let Some(expected_label) = expected_label.as_deref() {
        let inner = state.inner.lock().await;
        let Some(enrollment) = inner.enrollments.get(&id) else {
            return ApiFailure::new(
                StatusCode::NOT_FOUND,
                "enrollment_not_found",
                "Managed-device enrollment was not found.",
            )
            .into_response();
        };
        if expected_label != enrollment.label {
            return ApiFailure::new(
                StatusCode::CONFLICT,
                "device_label_mismatch",
                "The managed-device label changed since the command target was selected. Refresh the device list and confirm the target.",
            )
            .into_response();
        }
    }
    let selected = {
        let inner = state.inner.lock().await;
        resolve_toggle(&inner, &id)
    };
    let (action, basis, position, observed_at) = match selected {
        Ok(value) => value,
        Err(error) => return error.into_response(),
    };
    match submit_command(
        &state,
        CommandSubmission {
            managed_device_id: &id,
            action,
            target_closed_percent: None,
            motor_speed_percent: None,
            expected_label: expected_label.as_deref(),
            key,
            toggle: Some((basis, position, observed_at)),
        },
    )
    .await
    {
        Ok((command, is_new)) => {
            if is_new {
                tokio::spawn(process_command(state.clone(), command.id.clone()));
            }
            let command = command_snapshot(&state, &command.id)
                .await
                .unwrap_or(command);
            (StatusCode::ACCEPTED, Json(envelope(command, None))).into_response()
        }
        Err(error) => error.into_response(),
    }
}

fn valid_expected_label(label: &str) -> bool {
    !label.is_empty() && label.trim() == label && label.chars().count() <= 64
}

fn batch_action_supported(device: &ManagedDevice, action: Action) -> bool {
    match action {
        Action::Open => device.capabilities.open,
        Action::Close => device.capabilities.close,
        Action::Stop => device.capabilities.stop,
        Action::SetPosition => device.capabilities.set_position,
        _ => false,
    }
}

fn managed_with_batch_eligibility(
    inner: &Inner,
    enrollment: Enrollment,
    now: DateTime<Utc>,
) -> ManagedDevice {
    let mut device = managed_device_at(inner, enrollment, now);
    device.movement_reconciliation_required = command_needs_position(inner, &device);
    device.batch_eligibility = Some(
        [
            (
                "open".to_owned(),
                batch_exclusion(inner, &device, Action::Open, now, true),
            ),
            (
                "close".to_owned(),
                batch_exclusion(inner, &device, Action::Close, now, true),
            ),
            (
                "stop".to_owned(),
                batch_exclusion(inner, &device, Action::Stop, now, true),
            ),
        ]
        .into_iter()
        .collect(),
    );
    device
}

fn position_reconciles_command(
    freshness: Option<Freshness>,
    observed_at: Option<DateTime<Utc>>,
    command_finished_at: Option<DateTime<Utc>>,
) -> bool {
    freshness == Some(Freshness::Fresh)
        && observed_at
            .zip(command_finished_at)
            .is_some_and(|(observed, finished)| observed > finished)
}

fn command_needs_position(inner: &Inner, device: &ManagedDevice) -> bool {
    let uncertain = inner
        .commands
        .values()
        .filter(|command| {
            command.managed_device_id == device.enrollment.id
                && matches!(
                    command.status,
                    CommandStatus::WriteFailed | CommandStatus::OutcomeUnknown
                )
        })
        .max_by_key(|command| (command.accepted_at, command.id.as_str()));
    uncertain.is_some_and(|command| {
        !position_reconciles_command(
            device.position_freshness,
            device.position_observed_at,
            Some(command.completed_at.unwrap_or(command.accepted_at)),
        )
    })
}

#[cfg(test)]
mod batch_position_evidence_tests {
    use super::*;

    #[test]
    fn only_fresh_position_after_the_command_reconciles_uncertainty() {
        let finished = Utc::now();
        assert!(!position_reconciles_command(
            Some(Freshness::Fresh),
            Some(finished),
            Some(finished)
        ));
        assert!(!position_reconciles_command(
            Some(Freshness::Fresh),
            Some(finished - ChronoDuration::seconds(1)),
            Some(finished)
        ));
        assert!(!position_reconciles_command(
            Some(Freshness::Stale),
            Some(finished),
            Some(finished)
        ));
        assert!(!position_reconciles_command(
            Some(Freshness::Fresh),
            Some(finished),
            None
        ));
        assert!(position_reconciles_command(
            Some(Freshness::Fresh),
            Some(finished + ChronoDuration::seconds(1)),
            Some(finished)
        ));
    }

    #[tokio::test]
    async fn uncertain_command_blocks_movement_but_allows_stop() {
        let state = AppState::new();
        let id = "test-blind";
        {
            let mut inner = state.inner.lock().await;
            let enrollment = Enrollment {
                id: id.into(),
                label: "Test blind".into(),
                advertised_name: SIMULATOR_NAME.into(),
                logical_id: inner.simulator.logical_id.clone().unwrap(),
                is_simulated: true,
                created_at: Utc::now(),
                room_id: None,
                room: None,
                driver_id: None,
                driver_config: None,
            };
            inner.enrollments.insert(id.into(), enrollment);
            let mut command = make_command(id, Action::Open, 120);
            command.status = CommandStatus::OutcomeUnknown;
            command.completed_at = Some(Utc::now() + ChronoDuration::seconds(1));
            inner.commands.insert(command.id.clone(), command);
            let device =
                managed_with_batch_eligibility(&inner, inner.enrollments[id].clone(), Utc::now());
            assert!(device.movement_reconciliation_required);
            assert_eq!(
                device.batch_eligibility.unwrap()["open"].as_deref(),
                Some("outcome_uncertain")
            );
        }
        let submit = |action, key: &str| CommandSubmission {
            managed_device_id: id,
            action,
            target_closed_percent: None,
            motor_speed_percent: None,
            expected_label: None,
            key: key.into(),
            toggle: None,
        };
        let error = submit_command(&state, submit(Action::Open, "open"))
            .await
            .unwrap_err();
        assert_eq!(error.code, "position_reconciliation_required");
        assert!(
            submit_command(&state, submit(Action::Stop, "stop"))
                .await
                .is_ok()
        );
    }
}

// Preview and scoped submission use the same eligibility rules under the state lock.
fn batch_exclusion(
    inner: &Inner,
    managed: &ManagedDevice,
    action: Action,
    now: DateTime<Utc>,
    scoped: bool,
) -> Option<String> {
    let id = &managed.enrollment.id;
    if !batch_action_supported(managed, action) {
        return Some("unsupported_action".into());
    }
    if managed.availability != "ready" {
        return Some(managed.availability.clone());
    }
    if action != Action::Stop {
        if inner.calibration_sessions.contains_key(id) {
            return Some("calibration_active".into());
        }
        if cooldown_remaining_seconds(inner, id, now).is_some() {
            return Some("cooldown".into());
        }
        if inner.commands.values().any(|command| {
            command.managed_device_id == *id
                && matches!(
                    command.status,
                    CommandStatus::Queued | CommandStatus::Connecting
                )
        }) {
            return Some("busy".into());
        }
        if command_needs_position(inner, managed) {
            return Some("outcome_uncertain".into());
        }
        if scoped && managed.position_freshness == Some(Freshness::Fresh) {
            match (
                action,
                managed
                    .position
                    .as_ref()
                    .map(|position| position.current_closed_percent),
            ) {
                (Action::Open, Some(0)) => return Some("already_open".into()),
                (Action::Close, Some(100)) => return Some("already_closed".into()),
                _ => {}
            }
        }
    }
    None
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct BatchPreviewRequest {
    action: Action,
    #[serde(default)]
    room_id: Option<RoomId>,
    #[serde(default)]
    positions_closed_percent: Option<BTreeMap<String, u8>>,
}

fn validate_batch_positions(
    action: Action,
    room_id: Option<RoomId>,
    positions: Option<&BTreeMap<String, u8>>,
) -> Option<Response> {
    let valid = match action {
        Action::SetPosition => positions.is_some_and(|values| {
            room_id.is_none()
                && !values.is_empty()
                && values.len() <= MAX_BATCH_TARGETS
                && values.values().all(|position| *position <= 100)
        }),
        _ => positions.is_none(),
    };
    (!valid).then(|| error_response(
        StatusCode::BAD_REQUEST,
        "invalid_batch_positions",
        "Set-position batches require 1 to 1000 explicit positions from 0 to 100 and no room_id. Other actions cannot include positions.",
    ))
}

async fn preview_batch(
    RequestState(state): RequestState,
    payload: Result<Json<BatchPreviewRequest>, JsonRejection>,
) -> Response {
    let request = match parse_json(payload) {
        Ok(value) => value,
        Err(response) => return *response,
    };
    if !matches!(
        request.action,
        Action::Open | Action::Close | Action::Stop | Action::SetPosition
    ) {
        return error_response(
            StatusCode::UNPROCESSABLE_ENTITY,
            "batch_action_unsupported",
            "Only open, close, stop, and set_position may target multiple devices.",
        );
    }
    if let Some(response) = validate_batch_positions(
        request.action,
        request.room_id,
        request.positions_closed_percent.as_ref(),
    ) {
        return response;
    }
    state.refresh_integration_observations(None, false).await;
    let inner = state.inner.lock().await;
    if request
        .room_id
        .is_some_and(|id| inner.rooms.get(id).is_none())
    {
        return error_response(
            StatusCode::NOT_FOUND,
            "room_not_found",
            "The requested room does not exist.",
        );
    }
    let now = Utc::now();
    let mut targets = Vec::new();
    let mut ready_targets = Vec::new();
    let mut skipped = Vec::new();
    let mut labels = std::collections::BTreeMap::new();
    let mut members = inner
        .enrollments
        .values()
        .filter(|enrollment| {
            (request.room_id.is_none() || enrollment.room_id == request.room_id)
                && request
                    .positions_closed_percent
                    .as_ref()
                    .is_none_or(|positions| positions.contains_key(&enrollment.id))
        })
        .collect::<Vec<_>>();
    if request
        .positions_closed_percent
        .as_ref()
        .is_some_and(|positions| positions.len() != members.len())
    {
        return error_response(
            StatusCode::NOT_FOUND,
            "enrollment_not_found",
            "A requested batch target is not currently enrolled.",
        );
    }
    members.sort_by(|left, right| left.id.cmp(&right.id));
    for enrollment in members {
        let managed = managed_device_at(&inner, enrollment.clone(), now);
        targets.push(enrollment.id.clone());
        labels.insert(enrollment.id.clone(), enrollment.label.clone());
        if let Some(reason) = batch_exclusion(&inner, &managed, request.action, now, true) {
            skipped.push(serde_json::json!({"id": enrollment.id, "label": enrollment.label, "reason": reason}));
        } else {
            ready_targets.push(enrollment.id.clone());
        }
    }
    Json(envelope(
        serde_json::json!({"action": request.action, "room_id": request.room_id,
        "targets": targets, "ready_targets": ready_targets, "skipped": skipped, "labels": labels}),
        None,
    ))
    .into_response()
}

async fn queue_batch(
    RequestState(state): RequestState,
    headers: HeaderMap,
    payload: Result<Json<BatchCommandRequest>, JsonRejection>,
) -> Response {
    let request = match parse_json(payload) {
        Ok(value) => value,
        Err(response) => return *response,
    };
    state.refresh_integration_observations(None, false).await;
    if !matches!(
        request.action,
        Action::Open | Action::Close | Action::Stop | Action::SetPosition
    ) {
        return error_response(
            StatusCode::UNPROCESSABLE_ENTITY,
            "batch_action_unsupported",
            "Only open, close, stop, and set_position may target multiple devices.",
        );
    }
    if let Some(response) = validate_batch_positions(
        request.action,
        request.room_id,
        request.positions_closed_percent.as_ref(),
    ) {
        return response;
    }
    let requested_targets = match request.targets.as_ref() {
        Some(targets) if targets.is_empty() => {
            return error_response(
                StatusCode::BAD_REQUEST,
                "invalid_batch_targets",
                "targets must contain at least one enrollment ID when provided.",
            );
        }
        Some(targets) if targets.len() > MAX_BATCH_TARGETS => {
            return error_response(
                StatusCode::BAD_REQUEST,
                "invalid_batch_targets",
                "targets must not contain more than 1000 enrollment IDs.",
            );
        }
        Some(targets) => {
            let unique: HashSet<_> = targets.iter().collect();
            if unique.len() != targets.len() {
                return error_response(
                    StatusCode::BAD_REQUEST,
                    "invalid_batch_targets",
                    "targets must not contain duplicate enrollment IDs.",
                );
            }
            let mut sorted = targets.clone();
            sorted.sort();
            Some(sorted)
        }
        None => None,
    };
    let expected_ready_targets = match request.expected_ready_targets.as_ref() {
        Some(targets) if targets.len() > MAX_BATCH_TARGETS => {
            return error_response(
                StatusCode::BAD_REQUEST,
                "invalid_batch_targets",
                "expected_ready_targets must not contain more than 1000 enrollment IDs.",
            );
        }
        Some(targets) => {
            let unique: HashSet<_> = targets.iter().collect();
            if unique.len() != targets.len() {
                return error_response(
                    StatusCode::BAD_REQUEST,
                    "invalid_batch_targets",
                    "expected_ready_targets must not contain duplicate enrollment IDs.",
                );
            }
            let mut sorted = targets.clone();
            sorted.sort();
            Some(sorted)
        }
        None => None,
    };
    if let Some(positions) = request.positions_closed_percent.as_ref()
        && (requested_targets.as_ref().is_none_or(|targets| {
            targets.len() != positions.len() || targets.iter().any(|id| !positions.contains_key(id))
        }) || expected_ready_targets.is_none())
    {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_batch_targets",
            "Set-position batches require targets matching the position keys and expected_ready_targets from the preview.",
        );
    }
    if (request.room_id.is_some() || expected_ready_targets.is_some())
        && requested_targets.is_none()
    {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_batch_targets",
            "Scoped batches must provide the complete targets and expected_ready_targets snapshots.",
        );
    }
    if let (Some(targets), Some(ready_targets)) =
        (requested_targets.as_ref(), expected_ready_targets.as_ref())
        && ready_targets.iter().any(|target| !targets.contains(target))
    {
        return error_response(
            StatusCode::BAD_REQUEST,
            "invalid_batch_targets",
            "expected_ready_targets must be a subset of targets.",
        );
    }
    let Some(key) = idempotency_key(&headers) else {
        return error_response(
            StatusCode::BAD_REQUEST,
            "idempotency_key_required",
            "Idempotency-Key must contain 1 to 128 characters.",
        );
    };
    let (batch, cancelled_movements, preemptible_movements) = {
        let mut inner = state.inner.lock().await;
        let batch_now = Utc::now();
        let key_id = format!("batch:{key}");
        if let Some(existing_id) = inner.batch_idempotency.get(&key_id)
            && let Some(existing) = inner.batches.get(existing_id)
        {
            if existing.action == request.action
                && existing.requested_targets == requested_targets
                && existing.expected_ready_targets == expected_ready_targets
                && existing.room_id == request.room_id
                && existing.positions_closed_percent == request.positions_closed_percent
            {
                return (StatusCode::ACCEPTED, Json(envelope(existing.clone(), None)))
                    .into_response();
            }
            return error_response(
                StatusCode::CONFLICT,
                "idempotency_conflict",
                "Idempotency-Key was already used with a different action, target selection, or positions.",
            );
        }
        prune_journal(&mut inner, state.retained_command_limit);
        prune_batch_journal(&mut inner, state.retained_batch_limit);
        if expected_ready_targets.is_some() {
            let mut current_members: Vec<_> = inner
                .enrollments
                .values()
                .filter(|enrollment| {
                    (request.room_id.is_none() || enrollment.room_id == request.room_id)
                        && request
                            .positions_closed_percent
                            .as_ref()
                            .is_none_or(|positions| positions.contains_key(&enrollment.id))
                })
                .map(|enrollment| enrollment.id.clone())
                .collect();
            current_members.sort();
            if Some(&current_members) != requested_targets.as_ref() {
                return error_response(
                    StatusCode::CONFLICT,
                    "batch_scope_changed",
                    "Blind membership changed after confirmation. Review the updated batch and confirm again.",
                );
            }
            let mut current_ready: Vec<_> = inner
                .enrollments
                .values()
                .filter(|enrollment| {
                    (request.room_id.is_none() || enrollment.room_id == request.room_id)
                        && request
                            .positions_closed_percent
                            .as_ref()
                            .is_none_or(|positions| positions.contains_key(&enrollment.id))
                })
                .filter(|enrollment| {
                    let managed = managed_device_at(&inner, (*enrollment).clone(), batch_now);
                    batch_exclusion(&inner, &managed, request.action, batch_now, true).is_none()
                })
                .map(|enrollment| enrollment.id.clone())
                .collect();
            current_ready.sort();
            if Some(&current_ready) != expected_ready_targets.as_ref() {
                return error_response(
                    StatusCode::CONFLICT,
                    "batch_scope_changed",
                    "Blind readiness changed after confirmation. Review the updated batch and confirm again.",
                );
            }
        }
        let mut enrollments: Vec<_> = if let Some(targets) = requested_targets.as_ref() {
            let mut selected = Vec::new();
            for target_id in targets {
                let Some(enrollment) = inner.enrollments.get(target_id) else {
                    return error_response(
                        StatusCode::NOT_FOUND,
                        "enrollment_not_found",
                        "A requested batch target is not currently enrolled.",
                    );
                };
                selected.push(enrollment.clone());
            }
            selected
        } else {
            inner.enrollments.values().cloned().collect()
        };
        enrollments.sort_by(|a, b| a.label.cmp(&b.label));
        let ready_count = enrollments
            .iter()
            .filter(|enrollment| {
                let managed = managed_device_at(&inner, (*enrollment).clone(), batch_now);
                batch_exclusion(
                    &inner,
                    &managed,
                    request.action,
                    batch_now,
                    expected_ready_targets.is_some(),
                )
                .is_none()
            })
            .count();
        if inner.commands.len().saturating_add(ready_count) > state.retained_command_limit
            || inner.batches.len() >= state.retained_batch_limit
        {
            return error_response(
                StatusCode::SERVICE_UNAVAILABLE,
                "batch_capacity_reached",
                "The command or batch journal is at capacity.",
            );
        }
        let mut targets = Vec::new();
        let mut skipped = Vec::new();
        let mut cancelled_movements = Vec::new();
        let mut preemptible_movements = Vec::new();
        for enrollment in enrollments {
            let managed = managed_device_at(&inner, enrollment.clone(), batch_now);
            let exclusion = batch_exclusion(
                &inner,
                &managed,
                request.action,
                batch_now,
                expected_ready_targets.is_some(),
            );
            if exclusion.is_none() {
                if request.action == Action::Stop {
                    let mut cancelled = Vec::new();
                    for command in inner.commands.values_mut().filter(|command| {
                        command.managed_device_id == enrollment.id
                            && command.status == CommandStatus::Queued
                            && command.action.is_movement()
                    }) {
                        command.status = CommandStatus::Cancelled;
                        command.completed_at = Some(Utc::now());
                        command.error_code = Some("preempted_by_stop".into());
                        command.retryable = false;
                        cancelled_movements.push(command.id.clone());
                        cancelled.push((
                            command.id.clone(),
                            command.completed_at.unwrap_or_else(Utc::now),
                        ));
                    }
                    for (id, completed_at) in cancelled {
                        update_activity_status(&mut inner, &id, "cancelled", completed_at);
                    }
                    preemptible_movements.extend(
                        inner
                            .commands
                            .values()
                            .filter(|command| {
                                command.managed_device_id == enrollment.id
                                    && command.status == CommandStatus::Connecting
                                    && command.write_state == WriteState::NotSent
                                    && command.action.is_movement()
                            })
                            .map(|command| command.id.clone()),
                    );
                }
                let child_key = format!("batch:{key}:{}", enrollment.id);
                let mut command = make_command(
                    &enrollment.id,
                    request.action,
                    state.queue_config_snapshot().queue_wait_timeout_seconds,
                );
                command.target_closed_percent = request
                    .positions_closed_percent
                    .as_ref()
                    .and_then(|positions| positions.get(&enrollment.id).copied());
                let command_id = command.id.clone();
                targets.push(BatchTarget {
                    managed_device_id: enrollment.id.clone(),
                    label: enrollment.label.clone(),
                    status: "pending".into(),
                    command_id: Some(command_id.clone()),
                    command: Some(command.clone()),
                    error_code: None,
                });
                inner.commands.insert(command_id.clone(), command);
                inner
                    .command_idempotency
                    .insert(format!("command:{}:{child_key}", enrollment.id), command_id);
            } else {
                skipped.push(BatchSkipped {
                    managed_device_id: enrollment.id,
                    label: enrollment.label,
                    availability: exclusion.unwrap_or_default(),
                });
            }
        }
        if targets.is_empty() {
            return error_response(
                StatusCode::CONFLICT,
                "no_available_blinds",
                "No enrolled device is eligible for this batch action; devices may be unseen, stale, ambiguous, or cooling down.",
            );
        }
        let now = batch_now;
        let batch = Batch {
            id: Uuid::new_v4().to_string(),
            action: request.action,
            requested_targets,
            expected_ready_targets,
            room_id: request.room_id,
            positions_closed_percent: request.positions_closed_percent,
            status: "queued".into(),
            accepted_at: now,
            started_at: None,
            completed_at: None,
            target_count: targets.len() as u64,
            skipped_count: skipped.len() as u64,
            acknowledged_count: 0,
            failed_count: 0,
            pending_count: targets.len() as u64,
            targets,
            skipped,
        };
        record_activity(
            &mut inner,
            Some(batch.id.clone()),
            ActivityKind::Batch,
            Some(format!("{} ready blinds", batch.target_count)),
            Some(batch.action),
            Some(batch.status.clone()),
            (batch.skipped_count > 0).then(|| {
                format!(
                    "{} unavailable blind{} skipped",
                    batch.skipped_count,
                    if batch.skipped_count == 1 { "" } else { "s" }
                )
            }),
        );
        inner.batch_idempotency.insert(key_id, batch.id.clone());
        inner.batches.insert(batch.id.clone(), batch.clone());
        if state.persist(&inner).await.is_err() {
            return error_response(
                StatusCode::SERVICE_UNAVAILABLE,
                "persistence_outcome_unknown",
                "Batch may have been accepted; refresh the batch list through its returned resource.",
            );
        }
        (batch, cancelled_movements, preemptible_movements)
    };
    if !cancelled_movements.is_empty() || !preemptible_movements.is_empty() {
        let mut controls = state.command_controls.lock().await;
        for id in cancelled_movements {
            controls.remove(&id);
        }
        for id in preemptible_movements {
            if let Some(control) = controls.get(&id) {
                control.request_prewrite_cancel();
            }
        }
    }
    if batch.action == Action::Stop {
        for target in &batch.targets {
            state
                .preempt_background_read(&target.managed_device_id)
                .await;
        }
    }
    tokio::spawn(process_batch(state, batch.id.clone()));
    (StatusCode::ACCEPTED, Json(envelope(batch, None))).into_response()
}

async fn get_batch(
    RequestState(state): RequestState,
    RoutePath(id): RoutePath<String>,
    headers: HeaderMap,
) -> Response {
    let inner = state.inner.lock().await;
    match inner.batches.get(&id) {
        Some(batch) => conditional_json(&headers, batch.clone(), envelope(batch.clone(), None)),
        None => error_response(
            StatusCode::NOT_FOUND,
            "batch_not_found",
            "Batch was not found.",
        ),
    }
}

async fn get_command(
    RequestState(state): RequestState,
    RoutePath(id): RoutePath<String>,
    headers: HeaderMap,
) -> Response {
    match command_snapshot(&state, &id).await {
        Some(command) => conditional_json(&headers, command.clone(), envelope(command, None)),
        None => error_response(
            StatusCode::NOT_FOUND,
            "command_not_found",
            "Command was not found.",
        ),
    }
}

async fn command_snapshot(state: &AppState, command_id: &str) -> Option<Command> {
    let inner = state.inner.lock().await;
    let mut command = inner.commands.get(command_id).cloned()?;
    if command.status == CommandStatus::Connecting {
        // Keep the command state stable while checking whether its live control crossed the write boundary.
        let controls = state.command_controls.lock().await;
        if controls
            .get(command_id)
            .is_some_and(BleCommandControl::write_started)
        {
            command.write_state = WriteState::PossiblySent;
            command.retryable = false;
            if let Some(attempt) = command.attempts.last_mut() {
                attempt.phase = "gatt_write".into();
                attempt.write_state = WriteState::PossiblySent;
            }
        }
    }
    Some(command)
}

async fn get_settings(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let document = state.settings_document.read().await;
    let mut settings = match settings::resolve(&document, &state.settings_environment) {
        Ok(settings) => settings,
        Err(error) => {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "invalid_settings",
                &error,
            );
        }
    };
    add_pending_restart(&state, &mut settings);
    conditional_settings_json(settings, &headers)
}

#[derive(Debug, Deserialize)]
struct PortableConfigExportQuery {
    #[serde(default)]
    version: Option<u32>,
}

#[derive(Serialize)]
struct PortableConfigCapabilities {
    export_version: u32,
    supported_import_versions: &'static [u32],
    features: Vec<&'static str>,
}

fn portable_import_error_response(error: PortableImportError) -> Response {
    match error {
        PortableImportError::Invalid(message) => {
            error_response(StatusCode::BAD_REQUEST, "invalid_portable_config", &message)
        }
        PortableImportError::Room(error) => room_error_response(error),
        PortableImportError::Stale => error_response(
            StatusCode::PRECONDITION_FAILED,
            "settings_changed",
            "Configuration changed since it was exported. Export it again before importing.",
        ),
        PortableImportError::StorageUnavailable => error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "config_storage_unavailable",
            "Persistent settings and state storage are required to import configuration.",
        ),
        PortableImportError::Serialization(error) => error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "config_serialization_failed",
            &error,
        ),
        PortableImportError::Commit(error) => error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "config_write_failed",
            &format!("Configuration import was not applied: {error}"),
        ),
    }
}

async fn export_portable_config(
    RequestState(state): RequestState,
    headers: HeaderMap,
    Query(query): Query<PortableConfigExportQuery>,
) -> Response {
    if state.demo_mode {
        return error_response(
            StatusCode::NOT_FOUND,
            "config_unavailable",
            "Portable configuration is unavailable in demo mode.",
        );
    }
    if !is_admin_authenticated(&state, &headers).await {
        return error_response(
            StatusCode::UNAUTHORIZED,
            "admin_auth_required",
            "Sign in as the Somaris administrator to export configuration.",
        );
    }
    let document = state.settings_document.read().await;
    let inner = state.inner.lock().await;
    let config =
        PortableConfig::from_saved(&document, &state.settings_environment, inner.rooms.list());
    let etag = settings_etag(&config);
    match query.version.unwrap_or(PORTABLE_CONFIG_VERSION) {
        1 => portable_config_json(config.as_v1_export(), etag),
        2 => match config.as_v2_export() {
            Ok(compatibility_config) => portable_config_json(compatibility_config, etag),
            Err(message) => error_response(
                StatusCode::CONFLICT,
                "config_export_version_incompatible",
                &message,
            ),
        },
        PORTABLE_CONFIG_VERSION => portable_config_json(config, etag),
        version => error_response(
            StatusCode::BAD_REQUEST,
            "unsupported_config_export_version",
            &format!(
                "Cannot export schema version {version}; this service exports versions 1, 2, and {PORTABLE_CONFIG_VERSION}."
            ),
        ),
    }
}

async fn portable_config_capabilities(
    RequestState(state): RequestState,
    headers: HeaderMap,
) -> Response {
    if state.demo_mode {
        return error_response(
            StatusCode::NOT_FOUND,
            "config_unavailable",
            "Portable configuration is unavailable in demo mode.",
        );
    }
    if !is_admin_authenticated(&state, &headers).await {
        return error_response(
            StatusCode::UNAUTHORIZED,
            "admin_auth_required",
            "Sign in as the Somaris administrator to view configuration capabilities.",
        );
    }
    let mut response = Json(envelope(
        PortableConfigCapabilities {
            export_version: PORTABLE_CONFIG_VERSION,
            supported_import_versions: PORTABLE_CONFIG_SUPPORTED_IMPORT_VERSIONS,
            features: vec![
                "browser_ui_preferences",
                "room_presentation",
                "expanded_room_icons",
            ],
        },
        None,
    ))
    .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn preview_portable_config(
    RequestState(state): RequestState,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    payload: Result<Json<Value>, JsonRejection>,
) -> Response {
    if let Some(response) = authorize_portable_config_mutation(&state, &headers, &uri).await {
        return response;
    }
    let config = match parse_portable_config_json(payload) {
        Ok(config) => config,
        Err(response) => return *response,
    };
    let Some(if_match) = headers.get(header::IF_MATCH) else {
        return error_response(
            StatusCode::PRECONDITION_REQUIRED,
            "if_match_required",
            "Export the current configuration and send its ETag in If-Match.",
        );
    };
    match PortableImportService::new(&state)
        .preview(&config, if_match)
        .await
    {
        Ok((preview, etag)) => portable_config_json(preview, etag),
        Err(error) => portable_import_error_response(error),
    }
}

async fn import_portable_config(
    RequestState(state): RequestState,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    payload: Result<Json<Value>, JsonRejection>,
) -> Response {
    if let Some(response) = authorize_portable_config_mutation(&state, &headers, &uri).await {
        return response;
    }
    let config = match parse_portable_config_json(payload) {
        Ok(config) => config,
        Err(response) => return *response,
    };
    let Some(if_match) = headers.get(header::IF_MATCH) else {
        return error_response(
            StatusCode::PRECONDITION_REQUIRED,
            "if_match_required",
            "Export the current configuration and send its ETag in If-Match.",
        );
    };
    match PortableImportService::new(&state)
        .import(&config, if_match)
        .await
    {
        Ok((preview, etag)) => portable_config_json(preview, etag),
        Err(error) => portable_import_error_response(error),
    }
}

async fn authorize_portable_config_mutation(
    state: &AppState,
    headers: &HeaderMap,
    uri: &axum::http::Uri,
) -> Option<Response> {
    if state.demo_mode {
        return Some(error_response(
            StatusCode::NOT_FOUND,
            "config_unavailable",
            "Portable configuration is unavailable in demo mode.",
        ));
    }
    if !request_headers_have_same_origin(headers, uri) {
        return Some(error_response(
            StatusCode::FORBIDDEN,
            "same_origin_required",
            "Configuration changes must come from this Somaris page.",
        ));
    }
    if !is_admin_authenticated(state, headers).await {
        return Some(error_response(
            StatusCode::UNAUTHORIZED,
            "admin_auth_required",
            "Sign in as the Somaris administrator to change configuration.",
        ));
    }
    None
}

fn portable_config_json<T: Serialize>(data: T, etag: HeaderValue) -> Response {
    let mut response = Json(envelope(data, None)).into_response();
    response.headers_mut().insert(header::ETAG, etag);
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

#[derive(Serialize)]
struct SetupCheck {
    key: &'static str,
    label: &'static str,
    status: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    fix: Option<&'static str>,
}

#[derive(Serialize)]
struct SetupChecks {
    checks: Vec<SetupCheck>,
}

async fn get_setup_checks(State(state): State<AppState>) -> Response {
    // Compose may source the mount from another host directory, but the
    // container always sees the socket at this target path.
    let dbus_directory = PathBuf::from("/run/dbus");
    let dbus_socket = dbus_directory.join("system_bus_socket");
    let dbus_present = dbus_socket.exists();
    let (adapter_available, simulator_enabled) = {
        let inner = state.inner.lock().await;
        (inner.scanner.adapter_available, inner.simulator_enabled)
    };
    let hardware_checks_applicable = !state.demo_mode && state.ble_enabled;
    let writable = state
        .data_path
        .as_deref()
        .and_then(Path::parent)
        .is_some_and(directory_is_writable);
    let host_ip = std::env::var("SOMARIS_HOST_IP").ok();
    let checks = vec![
        SetupCheck {
            key: "dbus",
            label: "D-Bus system socket",
            status: if !hardware_checks_applicable {
                "not_applicable"
            } else if dbus_present {
                "ok"
            } else {
                "attention"
            },
            message: if !hardware_checks_applicable {
                "Host Bluetooth integration is not enabled in this service mode.".into()
            } else if dbus_present {
                format!(
                    "Found {}. This confirms the path exists, but host D-Bus may still deny Somaris.",
                    dbus_socket.display()
                )
            } else {
                format!(
                    "{} is missing; Somaris cannot reach host BlueZ.",
                    dbus_socket.display()
                )
            },
            fix: (!dbus_present && hardware_checks_applicable).then_some(
                "volumes:\n  - type: bind\n    source: ${SOMARIS_DBUS_DIR:-/run/dbus}\n    target: /run/dbus\n    read_only: true\n    bind:\n      create_host_path: false",
            ),
        },
        SetupCheck {
            key: "bluetooth",
            label: "BlueZ adapter",
            status: if !hardware_checks_applicable {
                "not_applicable"
            } else if adapter_available {
                "ok"
            } else {
                "attention"
            },
            message: if !hardware_checks_applicable {
                "Bluetooth is not used by this service mode.".into()
            } else if adapter_available {
                "A Bluetooth adapter is available.".into()
            } else if simulator_enabled {
                "Somaris cannot access a BlueZ adapter; simulated blinds remain usable.".into()
            } else {
                "Somaris cannot access a BlueZ adapter.".into()
            },
            fix: (hardware_checks_applicable && !adapter_available).then_some(
                concat!(
                    "Host checks: systemctl is-active dbus bluetooth; bluetoothctl list; rfkill ",
                    "list bluetooth.\nSocket: confirm /run/dbus/system_bus_socket is mounted.\n",
                    "UID: rootful Docker without user namespace remapping uses host UID 10001; ",
                    "check getent passwd 10001. If UID 10001 and the somaris name are unused, ",
                    "add the locked host account described in the README.\nFor rootless Docker ",
                    "or user namespace remapping, check the host-mapped UID.",
                ),
            ),
        },
        SetupCheck {
            key: "data_directory",
            label: "Persistent data directory",
            status: if state.data_path.is_none() {
                "not_configured"
            } else if writable {
                "ok"
            } else {
                "attention"
            },
            message: if state.data_path.is_none() {
                "Persistent storage is not configured for this embedded service.".into()
            } else if writable {
                "The directory containing service state is writable.".into()
            } else {
                "The directory containing service state is not writable by Somaris.".into()
            },
            fix: (!writable && state.data_path.is_some()).then_some(
                "For a local bind mount, grant UID 10001 write access to the mounted data directory, for example: `sudo chown 10001:10001 ./data`.",
            ),
        },
        network_scope_setup_check(host_ip.as_deref()),
    ];
    Json(envelope(SetupChecks { checks }, None)).into_response()
}

fn network_scope_setup_check(host_ip: Option<&str>) -> SetupCheck {
    let parsed = host_ip.and_then(|value| value.parse::<IpAddr>().ok());
    match parsed {
        Some(ip) if ip.is_loopback() => SetupCheck {
            key: "network_scope",
            label: "Network access",
            status: "local_only",
            message: format!(
                "Deployment configuration reports a loopback bind address ({ip}). This does not confirm client reachability."
            ),
            fix: None,
        },
        Some(ip) => SetupCheck {
            key: "network_scope",
            label: "Network access",
            status: "attention",
            message: format!(
                "Deployment configuration reports a non-loopback bind address ({ip}). Control routes remain unauthenticated; restrict access to a trusted network. This does not confirm client reachability."
            ),
            fix: None,
        },
        None => SetupCheck {
            key: "network_scope",
            label: "Network access",
            status: "unknown",
            message: "The deployment did not report a published host address. Confirm port publishing and firewall settings; this check does not test client reachability.".into(),
            fix: None,
        },
    }
}

fn directory_is_writable(directory: &Path) -> bool {
    let path = directory.join(format!(".somaris-write-check-{}", Uuid::new_v4()));
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
    {
        Ok(file) => {
            drop(file);
            fs::remove_file(path).is_ok()
        }
        Err(_) => false,
    }
}

#[derive(Serialize)]
struct SettingsMutationResult {
    applied: Vec<String>,
    pending_restart: Vec<String>,
    settings: settings::SettingsSnapshot,
}

async fn update_settings(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    payload: Result<Json<settings::SettingsUpdate>, JsonRejection>,
) -> Response {
    let update = match parse_json(payload) {
        Ok(update) => update,
        Err(response) => return *response,
    };
    mutate_settings(&state, &headers, &uri, Some(update), None).await
}

async fn reset_settings(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    payload: Result<Json<settings::SettingsReset>, JsonRejection>,
) -> Response {
    let reset = match parse_json(payload) {
        Ok(reset) => reset,
        Err(response) => return *response,
    };
    mutate_settings(&state, &headers, &uri, None, Some(reset)).await
}

async fn mutate_settings(
    state: &AppState,
    headers: &HeaderMap,
    uri: &axum::http::Uri,
    update: Option<settings::SettingsUpdate>,
    reset: Option<settings::SettingsReset>,
) -> Response {
    if state.demo_mode {
        return error_response(
            StatusCode::NOT_FOUND,
            "settings_unavailable",
            "Settings changes are unavailable in demo mode.",
        );
    }
    if !request_headers_have_same_origin(headers, uri) {
        return error_response(
            StatusCode::FORBIDDEN,
            "same_origin_required",
            "Settings changes must come from this Somaris page.",
        );
    }
    if !is_admin_authenticated(state, headers).await {
        return error_response(
            StatusCode::UNAUTHORIZED,
            "admin_auth_required",
            "Sign in as the Somaris administrator to change settings.",
        );
    }
    let Some(if_match) = headers.get(header::IF_MATCH) else {
        return error_response(
            StatusCode::PRECONDITION_REQUIRED,
            "if_match_required",
            "Read the current settings and send their ETag in If-Match.",
        );
    };
    let Some(settings_path) = state.settings_path.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "settings_storage_unavailable",
            "Persistent settings storage is not configured.",
        );
    };

    let _configuration_guard = state.configuration_write_lock.lock().await;
    let mut document = state.settings_document.write().await;
    let mut current = match settings::resolve(&document, &state.settings_environment) {
        Ok(settings) => settings,
        Err(error) => {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "invalid_settings",
                &error,
            );
        }
    };
    add_pending_restart(state, &mut current);
    let current_etag = settings_etag(&current);
    if !if_match_satisfies(if_match, &current_etag) {
        return error_response(
            StatusCode::PRECONDITION_FAILED,
            "settings_changed",
            "Settings changed since they were read. Refresh and try again.",
        );
    }

    let mut candidate = document.clone();
    let applied = if let Some(update) = update {
        let requested = update.keys();
        if let Some((key, environment_name)) = requested.iter().find_map(|key| {
            settings::environment_override_for(key, &state.settings_environment)
                .map(|name| (*key, name))
        }) {
            return error_response(
                StatusCode::CONFLICT,
                "setting_locked",
                &format!("{key} is managed by {environment_name} and cannot be changed here."),
            );
        }
        candidate.apply(update)
    } else if let Some(reset) = reset {
        match candidate.reset(reset.key.as_deref()) {
            Ok(keys) => keys,
            Err(error) => {
                return error_response(StatusCode::BAD_REQUEST, "unknown_setting", &error);
            }
        }
    } else {
        Vec::new()
    };
    let mut resolved = match settings::resolve(&candidate, &state.settings_environment) {
        Ok(settings) => settings,
        Err(error) => return error_response(StatusCode::BAD_REQUEST, "invalid_settings", &error),
    };
    add_pending_restart(state, &mut resolved);

    let serialized = match serde_json::to_vec_pretty(&candidate) {
        Ok(serialized) => serialized,
        Err(error) => {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "settings_serialization_failed",
                &error.to_string(),
            );
        }
    };
    let settings_path = settings_path.clone();
    if let Err(error) =
        tokio::task::spawn_blocking(move || atomic_write(&settings_path, &serialized))
            .await
            .unwrap_or_else(|error| Err(io::Error::other(error)))
    {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "settings_write_failed",
            &format!("Could not save settings: {error}"),
        );
    }

    apply_runtime_settings(state, &resolved).await;
    *document = candidate;
    let changed_keys = applied
        .iter()
        .map(|key| (*key).to_owned())
        .collect::<Vec<_>>();
    if !changed_keys.is_empty() {
        state.configuration_revision.fetch_add(1, Ordering::AcqRel);
        state.config_sync.notify_configuration_changed();
        let mut inner = state.inner.lock().await;
        record_activity(
            &mut inner,
            None,
            ActivityKind::SettingsChanged,
            None,
            None,
            Some("updated".into()),
            Some(changed_keys.join(", ")),
        );
        if state.persist(&inner).await.is_err() {
            tracing::warn!(keys = %changed_keys.join(", "), "Settings changed but the settings audit could not be persisted");
        }
    }
    drop(document);
    let mut settings = resolved;
    add_pending_restart(state, &mut settings);
    settings_mutation_response(changed_keys, settings)
}

fn add_pending_restart(state: &AppState, settings: &mut settings::SettingsSnapshot) {
    settings.pending_restart.clear();
    let active = state.queue_config_snapshot().adapter_concurrency;
    if settings.values.adapter_concurrency.value != active {
        settings.pending_restart.push("adapter_concurrency".into());
    }
}

async fn apply_runtime_settings(state: &AppState, settings: &settings::SettingsSnapshot) {
    let active_concurrency = state.queue_config_snapshot().adapter_concurrency;
    let desired = &settings.values;
    let previous_history_limit = state.history_limit();
    let retention_changed = previous_history_limit != desired.history_retention.value;
    let queue = QueueConfig {
        max_outstanding_commands: desired.queue_max_outstanding.value,
        max_queued_per_device: desired.queue_max_queued_per_device.value,
        adapter_concurrency: active_concurrency,
        adapter_scan_window_ms: desired.adapter_scan_window_ms.value,
        queue_wait_timeout_seconds: desired.queue_wait_timeout_seconds.value as i64,
    };
    *state
        .queue_config
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = queue;
    let origins = desired.allowed_origins.value.join(",");
    if let Ok(origins) = parse_allowed_origins(&origins) {
        *state
            .allowed_origins
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = origins;
    }
    *state
        .history_limit
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = desired.history_retention.value;
    state
        .history_api_enabled
        .store(desired.history_api_enabled.value, Ordering::Release);
    if desired.log_level.source != settings::SettingSource::Environment {
        let reloader = state
            .log_level_reloader
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        if let Some(reloader) = reloader
            && let Err(error) = reloader(&desired.log_level.value)
        {
            tracing::warn!(%error, "Could not apply updated log level");
        }
    }
    let mut inner = state.inner.lock().await;
    let simulator_enabled_changed =
        set_simulator_enabled(&mut inner, desired.simulator_enabled.value, Utc::now());
    prune_history(&mut inner, desired.history_retention.value);
    let history = if retention_changed {
        state.history_revision.fetch_add(1, Ordering::AcqRel);
        Some(inner.history.iter().cloned().collect::<Vec<_>>())
    } else {
        None
    };
    if simulator_enabled_changed && state.persist(&inner).await.is_err() {
        tracing::warn!("Could not persist simulator enablement transition.");
    }
    drop(inner);
    if let (Some(path), Some(history)) = (&state.history_storage_path, history) {
        let cursor = history.last().map_or(0, |record| record.cursor);
        let count = history.len();
        match serialize_history(&history) {
            Ok(bytes) => {
                let _persist_guard = state.history_persist_lock.lock().await;
                let path = path.clone();
                match tokio::task::spawn_blocking(move || atomic_write(&path, &bytes)).await {
                    Ok(Ok(())) => {
                        state
                            .history_persisted_cursor
                            .store(cursor, Ordering::Release);
                        state
                            .history_persisted_count
                            .store(count, Ordering::Release);
                    }
                    Ok(Err(error)) => {
                        tracing::warn!(%error, "Could not apply telemetry retention to the history journal")
                    }
                    Err(error) => tracing::warn!(%error, "Could not compact telemetry history"),
                }
            }
            Err(error) => tracing::warn!(%error, "Could not serialize retained telemetry history"),
        }
    }
}

fn settings_mutation_response(
    applied: Vec<String>,
    settings: settings::SettingsSnapshot,
) -> Response {
    let etag = settings_etag(&settings);
    let data = SettingsMutationResult {
        applied,
        pending_restart: settings.pending_restart.clone(),
        settings,
    };
    let mut response = Json(envelope(data, None)).into_response();
    response.headers_mut().insert(header::ETAG, etag);
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn conditional_settings_json(
    settings: settings::SettingsSnapshot,
    headers: &HeaderMap,
) -> Response {
    let etag = settings_etag(&settings);
    let matches = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.split(',').any(|candidate| candidate.trim() == etag));
    if matches {
        return Response::builder()
            .status(StatusCode::NOT_MODIFIED)
            .header(header::ETAG, etag)
            .header(header::CACHE_CONTROL, "private, no-cache")
            .body(Body::empty())
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }
    let mut response = Json(envelope(settings, None)).into_response();
    response.headers_mut().insert(header::ETAG, etag);
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-cache"),
    );
    response
}

fn settings_etag<T: Serialize>(settings: &T) -> HeaderValue {
    let bytes = serde_json::to_vec(settings).unwrap_or_default();
    HeaderValue::from_str(&strong_etag(&bytes))
        .unwrap_or_else(|_| HeaderValue::from_static("\"invalid\""))
}

fn if_match_satisfies(header: &HeaderValue, etag: &HeaderValue) -> bool {
    let Ok(header) = header.to_str() else {
        return false;
    };
    header.split(',').any(|candidate| candidate.trim() == etag)
}

async fn restart_service(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Response {
    if !request_headers_have_same_origin(&headers, &uri) {
        return error_response(
            StatusCode::FORBIDDEN,
            "same_origin_required",
            "Restart must come from this Somaris page.",
        );
    }
    if !is_admin_authenticated(&state, &headers).await {
        return error_response(
            StatusCode::UNAUTHORIZED,
            "admin_auth_required",
            "Sign in as the Somaris administrator to restart the service.",
        );
    }
    tokio::spawn(async {
        tokio::time::sleep(StdDuration::from_millis(250)).await;
        std::process::exit(0);
    });
    let mut response = (
        StatusCode::ACCEPTED,
        Json(envelope(serde_json::json!({ "accepted": true }), None)),
    )
        .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

#[derive(Serialize)]
struct AdminAuthInfo {
    configured: bool,
    authenticated: bool,
    setup_required: bool,
}

#[derive(Deserialize)]
struct AdminSetupRequest {
    code: String,
    passphrase: String,
}

#[derive(Deserialize)]
struct AdminLoginRequest {
    passphrase: String,
}

#[derive(Deserialize)]
struct AdminPassphraseChangeRequest {
    current_passphrase: String,
    new_passphrase: String,
}

async fn get_admin_auth_status(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if state.demo_mode {
        return error_response(
            StatusCode::NOT_FOUND,
            "admin_auth_unavailable",
            "Admin settings are unavailable in demo mode.",
        );
    }
    let mut auth = state.admin_auth.lock().await;
    let configured = auth.is_configured();
    let authenticated = auth.is_authenticated(admin_cookie_value(&headers), Instant::now());
    Json(envelope(
        AdminAuthInfo {
            configured,
            authenticated,
            setup_required: !configured,
        },
        None,
    ))
    .into_response()
}

async fn setup_admin_auth(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    AuthClientIp(client_ip): AuthClientIp,
    headers: HeaderMap,
    payload: Result<Json<AdminSetupRequest>, JsonRejection>,
) -> Response {
    if state.demo_mode {
        return error_response(
            StatusCode::NOT_FOUND,
            "admin_auth_unavailable",
            "Admin settings are unavailable in demo mode.",
        );
    }
    if !request_headers_have_same_origin(&headers, &uri) {
        return error_response(
            StatusCode::FORBIDDEN,
            "same_origin_required",
            "Admin setup must come from this Somaris page.",
        );
    }
    let request = match parse_json(payload) {
        Ok(request) => request,
        Err(response) => return *response,
    };
    let session = match state.admin_auth.lock().await.setup_from(
        client_ip,
        &request.code,
        &request.passphrase,
    ) {
        Ok(session) => session,
        Err(error) => return auth_failure_response(error),
    };
    auth_success_response(
        &headers,
        &session,
        AdminAuthInfo {
            configured: true,
            authenticated: true,
            setup_required: false,
        },
    )
}

async fn login_admin_auth(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    AuthClientIp(client_ip): AuthClientIp,
    headers: HeaderMap,
    payload: Result<Json<AdminLoginRequest>, JsonRejection>,
) -> Response {
    if state.demo_mode {
        return error_response(
            StatusCode::NOT_FOUND,
            "admin_auth_unavailable",
            "Admin settings are unavailable in demo mode.",
        );
    }
    if !request_headers_have_same_origin(&headers, &uri) {
        return error_response(
            StatusCode::FORBIDDEN,
            "same_origin_required",
            "Admin login must come from this Somaris page.",
        );
    }
    let request = match parse_json(payload) {
        Ok(request) => request,
        Err(response) => return *response,
    };
    let session = match state
        .admin_auth
        .lock()
        .await
        .login_from(client_ip, &request.passphrase)
    {
        Ok(session) => session,
        Err(error) => return auth_failure_response(error),
    };
    auth_success_response(
        &headers,
        &session,
        AdminAuthInfo {
            configured: true,
            authenticated: true,
            setup_required: false,
        },
    )
}

async fn change_admin_passphrase(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    AuthClientIp(client_ip): AuthClientIp,
    headers: HeaderMap,
    payload: Result<Json<AdminPassphraseChangeRequest>, JsonRejection>,
) -> Response {
    if state.demo_mode {
        return error_response(
            StatusCode::NOT_FOUND,
            "admin_auth_unavailable",
            "Admin settings are unavailable in demo mode.",
        );
    }
    if !request_headers_have_same_origin(&headers, &uri) {
        return error_response(
            StatusCode::FORBIDDEN,
            "same_origin_required",
            "Changing the administrator passphrase must come from this Somaris page.",
        );
    }
    let request = match parse_json(payload) {
        Ok(request) => request,
        Err(response) => return *response,
    };
    let mut auth = state.admin_auth.lock().await;
    if !auth.is_authenticated(admin_cookie_value(&headers), Instant::now()) {
        return error_response(
            StatusCode::UNAUTHORIZED,
            "admin_auth_required",
            "Sign in as the Somaris administrator to change the passphrase.",
        );
    }
    let session = match auth.change_passphrase_from(
        client_ip,
        &request.current_passphrase,
        &request.new_passphrase,
    ) {
        Ok(session) => session,
        Err(error) => return auth_failure_response(error),
    };
    auth_success_response(
        &headers,
        &session,
        AdminAuthInfo {
            configured: true,
            authenticated: true,
            setup_required: false,
        },
    )
}

async fn logout_admin_auth(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Response {
    if state.demo_mode {
        return error_response(
            StatusCode::NOT_FOUND,
            "admin_auth_unavailable",
            "Admin settings are unavailable in demo mode.",
        );
    }
    if !request_headers_have_same_origin(&headers, &uri) {
        return error_response(
            StatusCode::FORBIDDEN,
            "same_origin_required",
            "Admin logout must come from this Somaris page.",
        );
    }
    state
        .admin_auth
        .lock()
        .await
        .logout(admin_cookie_value(&headers));
    let cookie = format!(
        "{ADMIN_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0{}",
        if request_is_secure(&headers) {
            "; Secure"
        } else {
            ""
        }
    );
    let mut response = Json(envelope(
        AdminAuthInfo {
            configured: true,
            authenticated: false,
            setup_required: false,
        },
        None,
    ))
    .into_response();
    if let Ok(cookie) = HeaderValue::from_str(&cookie) {
        response.headers_mut().insert(header::SET_COOKIE, cookie);
    }
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn auth_success_response(headers: &HeaderMap, session: &str, info: AdminAuthInfo) -> Response {
    let cookie = format!(
        "{ADMIN_SESSION_COOKIE}={session}; Path=/; HttpOnly; SameSite=Strict; Max-Age={ADMIN_SESSION_COOKIE_MAX_AGE_SECONDS}{}",
        if request_is_secure(headers) {
            "; Secure"
        } else {
            ""
        }
    );
    let mut response = Json(envelope(info, None)).into_response();
    if let Ok(cookie) = HeaderValue::from_str(&cookie) {
        response.headers_mut().insert(header::SET_COOKIE, cookie);
    }
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn auth_failure_response(error: AuthFailure) -> Response {
    let (status, code, message) = match error {
        AuthFailure::AlreadyConfigured => (
            StatusCode::CONFLICT,
            "admin_auth_already_configured",
            "Admin authentication is already configured.",
        ),
        AuthFailure::NotConfigured => (
            StatusCode::CONFLICT,
            "admin_setup_required",
            "Complete admin setup before signing in.",
        ),
        AuthFailure::SetupCodeInvalid => (
            StatusCode::FORBIDDEN,
            "admin_setup_code_invalid",
            "The one-time setup code is invalid or has expired.",
        ),
        AuthFailure::PassphraseTooShort => (
            StatusCode::BAD_REQUEST,
            "admin_passphrase_too_short",
            "Use a passphrase with at least 10 characters.",
        ),
        AuthFailure::PassphraseTooLong => (
            StatusCode::BAD_REQUEST,
            "admin_passphrase_too_long",
            "Use a passphrase with at most 256 characters.",
        ),
        AuthFailure::InvalidPassphrase => (
            StatusCode::UNAUTHORIZED,
            "admin_passphrase_invalid",
            "The passphrase is incorrect.",
        ),
        AuthFailure::CurrentPassphraseInvalid => (
            StatusCode::UNAUTHORIZED,
            "admin_current_passphrase_invalid",
            "The current administrator passphrase is incorrect.",
        ),
        AuthFailure::RateLimited(_) => (
            StatusCode::TOO_MANY_REQUESTS,
            "admin_auth_rate_limited",
            "Too many failed admin authentication attempts. Retry after the indicated delay.",
        ),
        AuthFailure::Persistence => (
            StatusCode::INTERNAL_SERVER_ERROR,
            "admin_auth_persistence_failed",
            "Admin authentication could not be saved.",
        ),
    };
    let mut response = error_response(status, code, message);
    if let AuthFailure::RateLimited(retry_after) = error
        && let Ok(value) = HeaderValue::from_str(&retry_after.to_string())
    {
        response.headers_mut().insert(header::RETRY_AFTER, value);
    }
    response
}

fn admin_cookie_value(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .filter_map(|part| part.trim().split_once('='))
        .find_map(|(name, value)| {
            (name == ADMIN_SESSION_COOKIE && Uuid::parse_str(value).is_ok()).then_some(value)
        })
}

async fn is_admin_authenticated(state: &AppState, headers: &HeaderMap) -> bool {
    state
        .admin_auth
        .lock()
        .await
        .is_authenticated(admin_cookie_value(headers), Instant::now())
}

async fn get_queue(RequestState(state): RequestState, headers: HeaderMap) -> Response {
    let inner = state.inner.lock().await;
    let pending: Vec<_> = inner
        .commands
        .values()
        .filter(|command| command.status == CommandStatus::Queued)
        .collect();
    let running = inner
        .commands
        .values()
        .filter(|command| command.status == CommandStatus::Connecting)
        .count();
    let oldest = pending.iter().map(|command| command.accepted_at).min();
    let data = QueueDiagnostics {
        pending_commands: pending.len() as u64,
        running_commands: running as u64,
        outstanding_commands: (pending.len() + running) as u64,
        oldest_queued_at: oldest,
        oldest_queued_age_seconds: oldest
            .map(|value| (Utc::now() - value).num_milliseconds().max(0) as f64 / 1000.0)
            .unwrap_or(0.0),
        max_outstanding_commands: state.queue_config_snapshot().max_outstanding_commands as u64,
        max_queued_per_device: state.queue_config_snapshot().max_queued_per_device as u64,
        adapter_concurrency: state.queue_config_snapshot().adapter_concurrency as u64,
        adapter_scan_window_ms: state.queue_config_snapshot().adapter_scan_window_ms,
        command_execution_timeout_seconds: COMMAND_EXECUTION_TIMEOUT.as_secs(),
    };
    conditional_json(&headers, data.clone(), envelope(data, None))
}

#[derive(Debug)]
struct ApiFailure {
    status: StatusCode,
    code: &'static str,
    message: String,
    retry_after_seconds: Option<u64>,
}

impl ApiFailure {
    fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
            retry_after_seconds: None,
        }
    }

    fn with_retry_after(mut self, seconds: u64) -> Self {
        self.retry_after_seconds = Some(seconds);
        self
    }
}

impl IntoResponse for ApiFailure {
    fn into_response(self) -> Response {
        let mut response = error_response(self.status, self.code, &self.message);
        if let Some(seconds) = self.retry_after_seconds
            && let Ok(value) = HeaderValue::from_str(&seconds.to_string())
        {
            response.headers_mut().insert(header::RETRY_AFTER, value);
        }
        response
    }
}

fn idempotency_key(headers: &HeaderMap) -> Option<String> {
    let key = headers.get("idempotency-key")?.to_str().ok()?.trim();
    (!key.is_empty() && key.chars().count() <= 128).then(|| key.to_owned())
}

fn make_command(
    managed_device_id: &str,
    action: Action,
    queue_wait_timeout_seconds: i64,
) -> Command {
    let now = Utc::now();
    Command {
        id: Uuid::new_v4().to_string(),
        managed_device_id: managed_device_id.to_owned(),
        action,
        target_closed_percent: None,
        motor_speed_percent: None,
        toggle_basis: None,
        toggle_position: None,
        toggle_observed_at: None,
        status: CommandStatus::Queued,
        accepted_at: now,
        queue_wait_ms: None,
        started_at: None,
        completed_at: None,
        expires_at: now + ChronoDuration::seconds(queue_wait_timeout_seconds),
        attempt: 0,
        attempts: Vec::new(),
        error_code: None,
        failure_stage: None,
        write_state: WriteState::NotSent,
        retryable: true,
        duration_ms: None,
    }
}

fn prune_journal(inner: &mut Inner, retained_limit: usize) {
    let cutoff = Utc::now() - ChronoDuration::hours(24);
    let mut terminal: Vec<_> = inner
        .commands
        .values()
        .filter_map(|command| {
            command
                .completed_at
                .filter(|_| {
                    !matches!(
                        command.status,
                        CommandStatus::Queued | CommandStatus::Connecting
                    )
                })
                .map(|completed_at| (completed_at, command.id.clone()))
        })
        .collect();
    terminal.sort_by_key(|(completed_at, _)| *completed_at);
    let mut remove: HashSet<String> = terminal
        .iter()
        .filter(|(completed_at, _)| *completed_at <= cutoff)
        .map(|(_, id)| id.clone())
        .collect();
    let mut remaining = inner.commands.len().saturating_sub(remove.len());
    for (_, id) in terminal {
        if remaining < retained_limit {
            break;
        }
        if remove.insert(id) {
            remaining = remaining.saturating_sub(1);
        }
    }
    for id in &remove {
        inner.commands.remove(id);
    }
    let retained: HashSet<_> = inner.commands.keys().cloned().collect();
    inner
        .command_idempotency
        .retain(|_, command_id| retained.contains(command_id));
}

fn prune_batch_journal(inner: &mut Inner, retained_limit: usize) {
    let cutoff = Utc::now() - ChronoDuration::hours(24);
    let mut terminal: Vec<_> = inner
        .batches
        .values()
        .filter_map(|batch| {
            batch
                .completed_at
                .filter(|_| !matches!(batch.status.as_str(), "queued" | "running"))
                .map(|completed_at| (completed_at, batch.id.clone()))
        })
        .collect();
    terminal.sort_by_key(|(completed_at, _)| *completed_at);
    let mut remove: HashSet<String> = terminal
        .iter()
        .filter(|(completed_at, _)| *completed_at <= cutoff)
        .map(|(_, id)| id.clone())
        .collect();
    let mut remaining = inner.batches.len().saturating_sub(remove.len());
    for (_, id) in terminal {
        if remaining < retained_limit {
            break;
        }
        if remove.insert(id) {
            remaining = remaining.saturating_sub(1);
        }
    }
    for id in &remove {
        inner.batches.remove(id);
    }
    let retained: HashSet<_> = inner.batches.keys().cloned().collect();
    inner
        .batch_idempotency
        .retain(|_, batch_id| retained.contains(batch_id));
}

struct CommandSubmission<'a> {
    managed_device_id: &'a str,
    action: Action,
    target_closed_percent: Option<u8>,
    motor_speed_percent: Option<u8>,
    expected_label: Option<&'a str>,
    key: String,
    toggle: Option<(String, ControlPosition, DateTime<Utc>)>,
}

async fn submit_command(
    state: &AppState,
    submission: CommandSubmission<'_>,
) -> Result<(Command, bool), ApiFailure> {
    let CommandSubmission {
        managed_device_id,
        action,
        target_closed_percent,
        motor_speed_percent,
        expected_label,
        key,
        toggle,
    } = submission;
    let mut inner = state.inner.lock().await;
    let key_id = format!("command:{managed_device_id}:{key}");
    if let Some(command_id) = inner.command_idempotency.get(&key_id)
        && let Some(command) = inner.commands.get(command_id)
    {
        if command.action == action
            && command.target_closed_percent == target_closed_percent
            && command.motor_speed_percent == motor_speed_percent
        {
            return Ok((command.clone(), false));
        }
        return Err(ApiFailure::new(
            StatusCode::CONFLICT,
            "idempotency_conflict",
            "Idempotency-Key was already used with a different action.",
        ));
    }
    let Some(enrollment) = inner.enrollments.get(managed_device_id).cloned() else {
        return Err(ApiFailure::new(
            StatusCode::NOT_FOUND,
            "enrollment_not_found",
            "Managed-device enrollment was not found.",
        ));
    };
    if !state.physical_hardware_enabled() && !enrollment.is_simulated {
        return Err(ApiFailure::new(
            StatusCode::FORBIDDEN,
            "hardware_disabled",
            "Physical-device commands are disabled by local deployment policy.",
        ));
    }
    if expected_label.is_some_and(|expected| expected != enrollment.label) {
        return Err(ApiFailure::new(
            StatusCode::CONFLICT,
            "device_label_mismatch",
            "The managed-device label changed since the command target was selected. Refresh the device list and confirm the target.",
        ));
    }
    prune_journal(&mut inner, state.retained_command_limit);
    if inner.commands.len() >= state.retained_command_limit {
        return Err(ApiFailure::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "command_journal_full",
            "The command journal is at capacity.",
        ));
    }
    if enrollment.is_simulated && !inner.simulator_enabled {
        return Err(ApiFailure::new(
            StatusCode::CONFLICT,
            "device_unavailable",
            "The simulated device is unavailable.",
        ));
    }
    let subject = enrollment.label.clone();
    let managed = managed_device(&inner, enrollment);
    if managed.availability != "ready" {
        let (code, message) = if managed.availability == "ambiguous" {
            (
                "ambiguous_device",
                "The enrolled name matches more than one fresh device.",
            )
        } else {
            (
                "device_not_ready",
                "A unique fresh device observation is required for control.",
            )
        };
        return Err(ApiFailure::new(StatusCode::CONFLICT, code, message));
    }
    let supported = match action {
        Action::Open => managed.capabilities.open,
        Action::Close => managed.capabilities.close,
        Action::Stop => managed.capabilities.stop,
        Action::SetPosition => managed.capabilities.set_position,
        Action::SetMotorSpeed => managed.capabilities.set_motor_speed,
        Action::CalibrationStart
        | Action::CalibrationStop
        | Action::CalibrationNudgeOpen
        | Action::CalibrationNudgeClosed
        | Action::CalibrationSetOpenLimit
        | Action::CalibrationSetClosedLimit => managed.capabilities.calibrate_endpoints,
    };
    if !supported {
        return Err(ApiFailure::new(
            StatusCode::CONFLICT,
            "unsupported_action",
            "This blind does not support the requested action.",
        ));
    }
    if !matches!(action, Action::Stop | Action::CalibrationStop)
        && command_needs_position(&inner, &managed)
    {
        return Err(ApiFailure::new(
            StatusCode::CONFLICT,
            "position_reconciliation_required",
            "A previous command may have been sent. Refresh the reported position before retrying movement.",
        ));
    }
    let calibration_session = inner.calibration_sessions.get(managed_device_id).copied();
    if action == Action::CalibrationStop && calibration_session.is_none() {
        return Err(ApiFailure::new(
            StatusCode::CONFLICT,
            "calibration_not_active",
            "There is no active or uncertain endpoint calibration session to stop.",
        ));
    }
    if action.requires_calibration()
        && calibration_session != Some(CalibrationSessionStatus::Active)
    {
        return Err(ApiFailure::new(
            StatusCode::CONFLICT,
            "calibration_not_active",
            "Start endpoint calibration and wait for its acknowledgement before nudging or setting a limit.",
        ));
    }
    if action == Action::CalibrationStart && calibration_session.is_some() {
        return Err(ApiFailure::new(
            StatusCode::CONFLICT,
            "calibration_active",
            "Endpoint calibration is already active or changing state.",
        ));
    }
    if calibration_session.is_some() && !action.allowed_during_calibration() {
        return Err(ApiFailure::new(
            StatusCode::CONFLICT,
            "calibration_active",
            "Stop endpoint calibration before issuing normal movement or motor-speed commands.",
        ));
    }
    if action != Action::Stop
        && let Some(retry_after) = cooldown_remaining_seconds(&inner, managed_device_id, Utc::now())
    {
        return Err(ApiFailure::new(
            StatusCode::TOO_MANY_REQUESTS,
            "device_cooldown",
            format!("Recent confirmed connection failures; retry in {retry_after} seconds."),
        )
        .with_retry_after(retry_after));
    }
    let outstanding: Vec<_> = inner
        .commands
        .values()
        .filter(|command| {
            matches!(
                command.status,
                CommandStatus::Queued | CommandStatus::Connecting
            )
        })
        .collect();
    if outstanding.len() >= state.queue_config_snapshot().max_outstanding_commands {
        return Err(ApiFailure::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "queue_capacity_reached",
            "The command queue is at capacity.",
        ));
    }
    let per_device = outstanding
        .iter()
        .filter(|command| command.managed_device_id == managed_device_id)
        .count();
    if per_device >= state.queue_config_snapshot().max_queued_per_device {
        return Err(ApiFailure::new(
            StatusCode::CONFLICT,
            "device_queue_full",
            "This device already has the maximum number of outstanding commands.",
        ));
    }
    let mut preempt_in_flight = Vec::new();
    let mut cancelled_queued = Vec::new();
    if action == Action::Stop {
        let mut cancelled = Vec::new();
        for command in inner.commands.values_mut().filter(|command| {
            command.managed_device_id == managed_device_id
                && command.status == CommandStatus::Queued
                && command.action.is_movement()
        }) {
            command.status = CommandStatus::Cancelled;
            command.completed_at = Some(Utc::now());
            command.error_code = Some("preempted_by_stop".into());
            command.retryable = false;
            cancelled_queued.push(command.id.clone());
            cancelled.push((
                command.id.clone(),
                command.completed_at.unwrap_or_else(Utc::now),
            ));
        }
        for (id, completed_at) in cancelled {
            update_activity_status(&mut inner, &id, "cancelled", completed_at);
        }
        preempt_in_flight.extend(
            inner
                .commands
                .values()
                .filter(|command| {
                    command.managed_device_id == managed_device_id
                        && command.status == CommandStatus::Connecting
                        && command.write_state == WriteState::NotSent
                        && command.action.is_movement()
                })
                .map(|command| command.id.clone()),
        );
    }
    let mut command = make_command(
        managed_device_id,
        action,
        state.queue_config_snapshot().queue_wait_timeout_seconds,
    );
    command.target_closed_percent = target_closed_percent;
    command.motor_speed_percent = motor_speed_percent;
    if let Some((basis, position, observed_at)) = toggle {
        command.toggle_basis = Some(basis);
        command.toggle_position = Some(position);
        command.toggle_observed_at = Some(observed_at);
    }
    inner.command_idempotency.insert(key_id, command.id.clone());
    inner.commands.insert(command.id.clone(), command.clone());
    match action {
        Action::CalibrationStart => {
            inner.calibration_sessions.insert(
                managed_device_id.to_owned(),
                CalibrationSessionStatus::Starting,
            );
        }
        Action::CalibrationStop if calibration_session.is_some() => {
            inner.calibration_sessions.insert(
                managed_device_id.to_owned(),
                CalibrationSessionStatus::Stopping,
            );
        }
        Action::CalibrationStop => {}
        _ => {}
    }
    record_activity(
        &mut inner,
        Some(command.id.clone()),
        ActivityKind::Command,
        Some(subject),
        Some(action),
        Some(command_status_text(command.status).to_owned()),
        None,
    );
    if state
        .persist_with_operation(&inner, "command_acceptance")
        .await
        .is_err()
    {
        return Err(ApiFailure::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "persistence_outcome_unknown",
            "The command may have been accepted; query its resource before retrying.",
        ));
    }
    state
        .command_controls
        .lock()
        .await
        .insert(command.id.clone(), BleCommandControl::new());
    drop(inner);
    if !preempt_in_flight.is_empty() || !cancelled_queued.is_empty() {
        let mut controls = state.command_controls.lock().await;
        for id in cancelled_queued {
            controls.remove(&id);
        }
        for id in preempt_in_flight {
            if let Some(control) = controls.get(&id) {
                control.request_prewrite_cancel();
            }
        }
    }
    if action == Action::Stop {
        state.preempt_background_read(managed_device_id).await;
    }
    Ok((command, true))
}

fn resolve_toggle(
    inner: &Inner,
    managed_device_id: &str,
) -> Result<(Action, String, ControlPosition, DateTime<Utc>), ApiFailure> {
    let Some(enrollment) = inner.enrollments.get(managed_device_id) else {
        return Err(ApiFailure::new(
            StatusCode::NOT_FOUND,
            "enrollment_not_found",
            "Managed-device enrollment was not found.",
        ));
    };
    if enrollment.is_simulated && !inner.simulator_enabled {
        return Err(ApiFailure::new(
            StatusCode::CONFLICT,
            "device_unavailable",
            "A unique fresh observation is not available.",
        ));
    }
    if inner.calibration_sessions.contains_key(managed_device_id) {
        return Err(ApiFailure::new(
            StatusCode::CONFLICT,
            "calibration_active",
            "Stop endpoint calibration before toggling normal movement.",
        ));
    }
    let device = if enrollment.is_simulated {
        simulator_id_for_logical_id(inner, &enrollment.logical_id)
            .and_then(|id| simulator_by_id(inner, id).map(|(device, _)| device))
    } else {
        let matching: Vec<_> = inner
            .devices
            .values()
            .filter(|device| {
                !device.is_simulated
                    && device.logical_id.as_deref() == Some(enrollment.logical_id.as_str())
                    && device.advertised_name == enrollment.advertised_name
                    && device.freshness == Freshness::Fresh
            })
            .collect();
        if matching.len() > 1 {
            return Err(ApiFailure::new(
                StatusCode::CONFLICT,
                "ambiguous_device",
                "The enrolled name matches more than one fresh device.",
            ));
        }
        matching.first().copied()
    };
    let Some(device) = device.filter(|device| {
        device.freshness == Freshness::Fresh
            && Utc::now().signed_duration_since(device.last_seen_at) <= ChronoDuration::seconds(60)
    }) else {
        return Err(ApiFailure::new(
            StatusCode::CONFLICT,
            "device_not_ready",
            "A unique fresh observation is required to toggle this blind.",
        ));
    };
    let Some(position) = device.position.as_ref() else {
        return Err(ApiFailure::new(
            StatusCode::CONFLICT,
            "position_unavailable",
            "A position observation is required to select a toggle action.",
        ));
    };
    let position_snapshot = ControlPosition {
        current_closed_percent: position.current_closed_percent,
        target_closed_percent: position.target_closed_percent,
    };
    let observed_at = position.observed_at;
    let mut latest_intent: Option<&Command> = None;
    for command in inner
        .commands
        .values()
        .filter(|command| command.managed_device_id == managed_device_id)
        .filter(|command| {
            matches!(
                command.status,
                CommandStatus::Queued
                    | CommandStatus::Connecting
                    | CommandStatus::WriteAcknowledged
                    | CommandStatus::WriteFailed
                    | CommandStatus::OutcomeUnknown
            )
        })
    {
        if latest_intent.is_none_or(|current| current.accepted_at < command.accepted_at) {
            latest_intent = Some(command);
        }
    }
    if let Some(command) = latest_intent {
        if command.action == Action::Stop
            && matches!(
                command.status,
                CommandStatus::Queued | CommandStatus::Connecting
            )
        {
            return Err(ApiFailure::new(
                StatusCode::CONFLICT,
                "toggle_pending_stop",
                "A stop command is pending.",
            ));
        }
        if matches!(
            command.status,
            CommandStatus::OutcomeUnknown | CommandStatus::WriteFailed
        ) && command.write_state == WriteState::PossiblySent
            && command.accepted_at >= observed_at
        {
            return Err(ApiFailure::new(
                StatusCode::CONFLICT,
                "toggle_outcome_unknown",
                "Check for a newer position observation before toggling again.",
            ));
        }
        if matches!(
            command.status,
            CommandStatus::Queued | CommandStatus::Connecting
        ) && command.action.is_position_movement()
        {
            let next = reverse_command_intent(command);
            return Ok((
                next,
                "command_intent".into(),
                position_snapshot,
                observed_at,
            ));
        }
        if command.status == CommandStatus::WriteAcknowledged
            && position.current_closed_percent != position.target_closed_percent
        {
            let next = reverse_command_intent(command);
            return Ok((
                next,
                "command_intent".into(),
                position_snapshot,
                observed_at,
            ));
        }
    }
    let action = if position.target_closed_percent < 50 {
        Action::Close
    } else {
        Action::Open
    };
    Ok((
        action,
        "observed_target".into(),
        position_snapshot,
        observed_at,
    ))
}

fn reverse_command_intent(command: &Command) -> Action {
    match command.action {
        Action::Open => Action::Close,
        Action::Close => Action::Open,
        Action::SetPosition => {
            if command.target_closed_percent.unwrap_or(50) < 50 {
                Action::Close
            } else {
                Action::Open
            }
        }
        _ => Action::Stop,
    }
}

async fn process_command(state: AppState, command_id: String) {
    process_command_with_retry_budget(state, command_id, 1, false).await;
}

async fn process_command_with_retry_budget(
    state: AppState,
    command_id: String,
    retry_budget: u8,
    adapter_slot_reserved: bool,
) {
    let control = state
        .command_controls
        .lock()
        .await
        .entry(command_id.clone())
        .or_default()
        .clone();
    let target = {
        let inner = state.inner.lock().await;
        inner.commands.get(&command_id).map(|command| {
            let physical = inner
                .enrollments
                .get(&command.managed_device_id)
                .is_some_and(|enrollment| {
                    !enrollment.is_simulated && enrollment.driver_id.is_none()
                });
            (command.managed_device_id.clone(), physical)
        })
    };
    let Some((managed_device_id, physical)) = target else {
        state.command_controls.lock().await.remove(&command_id);
        return;
    };
    if physical {
        // Battery polling must never hold the adapter ahead of a foreground command,
        // including commands for a different blind.
        state.preempt_battery_reads().await;
    }
    let driver_target = {
        let inner = state.inner.lock().await;
        inner
            .enrollments
            .get(&managed_device_id)
            .and_then(|enrollment| {
                Some((
                    enrollment.driver_id.clone()?,
                    enrollment.driver_config.clone()?,
                ))
            })
    };
    let lock = {
        let mut locks = state.device_locks.lock().await;
        locks
            .entry(managed_device_id.clone())
            .or_insert_with(|| Arc::new(Semaphore::new(1)))
            .clone()
    };
    let Ok(_device_permit) = lock.acquire_owned().await else {
        state.command_controls.lock().await.remove(&command_id);
        return;
    };
    let adapter_waiter = (!adapter_slot_reserved && driver_target.is_none())
        .then(|| AdapterCommandWaiter::new(state.pending_adapter_commands.clone()));
    let adapter_permit = if adapter_slot_reserved || driver_target.is_some() {
        None
    } else {
        let Ok(permit) = state.adapter_slots.clone().acquire_owned().await else {
            state.command_controls.lock().await.remove(&command_id);
            return;
        };
        Some(permit)
    };
    drop(adapter_waiter);
    let (
        action,
        command_target_closed_percent,
        simulator_id,
        scenario,
        connection_delay_ms,
        write_delay_ms,
        execution_deadline,
        first_attempt,
        failure_streak,
    ) = {
        let mut inner = state.inner.lock().await;
        let execution_started_at = Utc::now();
        if let Some(command) = inner.commands.get_mut(&command_id)
            && command.status == CommandStatus::Queued
        {
            let queue_wait_ms = execution_started_at
                .signed_duration_since(command.accepted_at)
                .num_milliseconds()
                .max(0) as u64;
            command.queue_wait_ms.get_or_insert(queue_wait_ms);
            command.started_at.get_or_insert(execution_started_at);
        }
        let simulator_id = inner
            .enrollments
            .get(&managed_device_id)
            .filter(|enrollment| enrollment.is_simulated)
            .and_then(|enrollment| simulator_id_for_logical_id(&inner, &enrollment.logical_id));
        let config =
            simulator_id.and_then(|id| simulator_by_id(&inner, id).map(|(_, config)| *config));
        let cooldown = inner
            .commands
            .get(&command_id)
            .filter(|command| {
                command.status == CommandStatus::Queued && command.action != Action::Stop
            })
            .and_then(|_| cooldown_remaining_seconds(&inner, &managed_device_id, Utc::now()));
        if let Some(retry_after) = cooldown {
            if let Some(command) = inner.commands.get_mut(&command_id)
                && command.status == CommandStatus::Queued
            {
                command.status = CommandStatus::Deferred;
                command.completed_at = Some(Utc::now());
                command.attempt = 0;
                command.error_code = Some("device_cooldown".into());
                command.failure_stage = Some("cooldown".into());
                command.write_state = WriteState::NotSent;
                command.retryable = true;
            }
            let completed_at = Utc::now();
            update_activity_status(&mut inner, &command_id, "deferred", completed_at);
            let _ = state.persist(&inner).await;
            drop(inner);
            state.command_controls.lock().await.remove(&command_id);
            tracing::info!(%command_id, retry_after_seconds = retry_after, "Command deferred by per-device cooldown");
            return;
        }
        let failure_streak = prewrite_failure_streak(&inner, &managed_device_id, Utc::now()).0;
        let Some(command) = inner.commands.get_mut(&command_id) else {
            drop(inner);
            state.command_controls.lock().await.remove(&command_id);
            return;
        };
        if command.status != CommandStatus::Queued {
            drop(inner);
            state.command_controls.lock().await.remove(&command_id);
            return;
        }
        if Utc::now() >= command.expires_at {
            command.status = CommandStatus::Expired;
            let completed_at = Utc::now();
            command.completed_at = Some(completed_at);
            command.retryable = true;
            update_activity_status(&mut inner, &command_id, "expired", completed_at);
            let _ = state.persist(&inner).await;
            drop(inner);
            state.command_controls.lock().await.remove(&command_id);
            return;
        }
        command.status = CommandStatus::Connecting;
        let started_at = command.started_at.unwrap_or(execution_started_at);
        command.started_at = Some(started_at);
        let first_attempt = command
            .attempts
            .len()
            .saturating_add(1)
            .min(u8::MAX as usize) as u8;
        command.attempt = first_attempt;
        command.attempts.push(CommandAttempt {
            number: first_attempt,
            phase: "connecting".into(),
            started_at,
            completed_at: None,
            duration_ms: None,
            write_state: WriteState::NotSent,
            phase_timings: BleAttemptTimings::default(),
            advertisement_observed_at: None,
            advertisement_age_ms: None,
            advertisement_rssi_dbm: None,
            failure_stage: None,
            failure_cause: None,
            error_code: None,
        });
        let execution_deadline = tokio::time::Instant::now() + COMMAND_EXECUTION_TIMEOUT;
        let action = command.action;
        let command_target_closed_percent = command.target_closed_percent;
        let scenario = config
            .as_ref()
            .map_or(SimulatorScenario::Normal, |config| config.scenario);
        let wireless_profile = config
            .as_ref()
            .map_or(WirelessProfile::Standard, |config| config.wireless_profile);
        let configured_connection_delay_ms = config
            .as_ref()
            .map_or(0, |config| config.connection_delay_ms);
        let configured_write_delay_ms = config
            .as_ref()
            .map_or(0, |config| config.write_response_delay_ms);
        let (connection_delay_ms, write_delay_ms) = simulator_transport_delays(
            wireless_profile,
            &command_id,
            configured_connection_delay_ms,
            configured_write_delay_ms,
        );
        set_activity_status(&mut inner, &command_id, "connecting", None);
        let _ = state
            .persist_with_operation(&inner, "command_connecting")
            .await;
        (
            action,
            command_target_closed_percent,
            simulator_id,
            scenario,
            connection_delay_ms,
            write_delay_ms,
            execution_deadline,
            first_attempt,
            failure_streak,
        )
    };
    if let Some((driver_id, driver_config)) = driver_target {
        drop(adapter_permit);
        process_integrated_command(
            &state,
            IntegratedCommandExecution {
                command_id: &command_id,
                driver_id: &driver_id,
                driver_config: &driver_config,
                action,
                target_closed_percent: command_target_closed_percent,
                deadline: execution_deadline,
                control,
            },
        )
        .await;
        return;
    }
    let Some(simulator_id) = simulator_id else {
        process_physical_command(
            &state,
            &command_id,
            action,
            command_target_closed_percent,
            PhysicalCommandExecution {
                control,
                deadline: execution_deadline,
                adapter_permit,
            },
            PhysicalCommandRetry {
                first_attempt,
                retry_budget,
                failure_streak,
            },
        )
        .await;
        return;
    };
    drop(adapter_permit);
    let simulation_started = Instant::now();
    let mut phase_timings = BleAttemptTimings::default();
    let connect_started = Instant::now();
    let connect_result =
        wait_for_simulator_phase(&control, execution_deadline, connection_delay_ms).await;
    phase_timings.connect_ms =
        Some(connect_started.elapsed().as_millis().min(u64::MAX as u128) as u64);
    if let Err(failure) = connect_result {
        let error_code = ble_failure_code(&failure);
        finish_command_attempt(
            &state,
            &command_id,
            first_attempt,
            simulation_started.elapsed(),
            phase_timings,
            Err(&failure),
        )
        .await;
        complete_physical_failure(&state, &command_id, failure, error_code).await;
        return;
    }
    if scenario != SimulatorScenario::PreWriteFailure {
        if !control.begin_write() {
            let failure = BleFailure::command_preempted();
            finish_command_attempt(
                &state,
                &command_id,
                first_attempt,
                simulation_started.elapsed(),
                phase_timings,
                Err(&failure),
            )
            .await;
            complete_physical_failure(&state, &command_id, failure, "preempted_by_stop").await;
            return;
        }
        let write_started = Instant::now();
        let write_result =
            wait_for_simulator_phase(&control, execution_deadline, write_delay_ms).await;
        phase_timings.gatt_write_ms =
            Some(write_started.elapsed().as_millis().min(u64::MAX as u128) as u64);
        if let Err(failure) = write_result {
            let error_code = ble_failure_code(&failure);
            finish_command_attempt(
                &state,
                &command_id,
                first_attempt,
                simulation_started.elapsed(),
                phase_timings,
                Err(&failure),
            )
            .await;
            complete_physical_failure(&state, &command_id, failure, error_code).await;
            return;
        }
    }

    if scenario == SimulatorScenario::PreWriteFailure {
        let failure = BleFailure {
            stage: BleFailureStage::DeviceConnection,
            cause: Some(BleFailureCause::ConnectionAbortedByLocal),
            retryable_before_write: true,
            write_may_have_been_sent: false,
            outcome_unknown: false,
        };
        finish_command_attempt(
            &state,
            &command_id,
            first_attempt,
            simulation_started.elapsed(),
            phase_timings,
            Err(&failure),
        )
        .await;
        if retry_budget > 0 && retryable_prewrite_failure(&failure) {
            let mut inner = state.inner.lock().await;
            if let Some((_, config)) = simulator_by_id_mut(&mut inner, simulator_id) {
                config.scenario = SimulatorScenario::Normal;
            }
            if let Some(command) = inner.commands.get_mut(&command_id)
                && command.status == CommandStatus::Connecting
            {
                command.status = CommandStatus::Queued;
                command.completed_at = None;
                command.error_code = None;
                command.failure_stage = None;
                command.write_state = WriteState::NotSent;
                command.retryable = false;
                update_activity_status(&mut inner, &command_id, "queued", Utc::now());
                if state.persist(&inner).await.is_err() {
                    tracing::warn!(%command_id, "Could not persist simulator pre-write recovery.");
                }
                drop(inner);
                drop(_device_permit);
                Box::pin(process_command_with_retry_budget(
                    state.clone(),
                    command_id.clone(),
                    retry_budget - 1,
                    false,
                ))
                .await;
                return;
            }
        }
        complete_physical_failure(&state, &command_id, failure, "connection_aborted_by_local")
            .await;
        return;
    }

    let mut inner = state.inner.lock().await;
    let now = Utc::now();
    if !inner
        .commands
        .get(&command_id)
        .is_some_and(|command| command.status == CommandStatus::Connecting)
    {
        return;
    }
    let simulator_enabled = inner.simulator_enabled;
    let Some((_, config)) = simulator_by_id_mut(&mut inner, simulator_id) else {
        return;
    };
    if matches!(
        scenario,
        SimulatorScenario::PreWriteFailure
            | SimulatorScenario::OutcomeUnknown
            | SimulatorScenario::OutcomeUnknownNotDelivered
            | SimulatorScenario::GattWriteError
    ) {
        config.scenario = SimulatorScenario::Normal;
    }
    if scenario == SimulatorScenario::TelemetryPaused {
        config.telemetry_paused = true;
    }
    let write_outcome = match scenario {
        SimulatorScenario::PreWriteFailure => SimulatorWriteOutcome::PreWriteFailure,
        SimulatorScenario::OutcomeUnknown => SimulatorWriteOutcome::PossiblySentDelivered,
        SimulatorScenario::OutcomeUnknownNotDelivered | SimulatorScenario::GattWriteError => {
            SimulatorWriteOutcome::PossiblySentNotDelivered
        }
        SimulatorScenario::Normal
        | SimulatorScenario::AcknowledgedButStalled
        | SimulatorScenario::TelemetryPaused => SimulatorWriteOutcome::Acknowledged,
    };
    if simulator_enabled {
        config.motor.advance_to(now);
        let target = action.target_closed_percent(
            config.motor.current_closed_percent(),
            command_target_closed_percent,
        );
        if action == Action::Stop && write_outcome == SimulatorWriteOutcome::Acknowledged {
            config.motor.stop_at(now);
        } else {
            config.motor.apply_write(target, write_outcome, now);
        }
        if scenario == SimulatorScenario::AcknowledgedButStalled
            && write_outcome == SimulatorWriteOutcome::Acknowledged
        {
            config.motor.set_stalled(true, now);
        }
    }
    if let Some(command) = inner.commands.get_mut(&command_id) {
        command.duration_ms = Some(
            now.signed_duration_since(command.started_at.unwrap_or(command.accepted_at))
                .num_milliseconds()
                .max(0) as u64,
        );
        command.completed_at = Some(now);
        if let Some(attempt) = command.attempts.last_mut() {
            attempt.completed_at = Some(now);
            attempt.duration_ms = Some(
                now.signed_duration_since(attempt.started_at)
                    .num_milliseconds()
                    .max(0) as u64,
            );
            attempt.phase_timings = phase_timings;
        }
        match scenario {
            SimulatorScenario::PreWriteFailure => {
                command.status = CommandStatus::ConnectionFailed;
                command.error_code = Some("connection_failed".into());
                command.failure_stage = Some("device_connection".into());
                command.write_state = WriteState::NotSent;
                command.retryable = write_outcome.retry_safe();
                if let Some(attempt) = command.attempts.last_mut() {
                    attempt.phase = "device_connection".into();
                    attempt.failure_stage = Some("device_connection".into());
                    attempt.failure_cause =
                        Some(BleFailureCause::ConnectionAbortedByLocal.as_str().into());
                    attempt.error_code = Some("connection_failed".into());
                    attempt.write_state = WriteState::NotSent;
                }
            }
            SimulatorScenario::OutcomeUnknown | SimulatorScenario::OutcomeUnknownNotDelivered => {
                command.status = CommandStatus::OutcomeUnknown;
                command.error_code = Some("outcome_unknown".into());
                command.failure_stage = Some("gatt_write".into());
                command.write_state = WriteState::PossiblySent;
                command.retryable = false;
                if let Some(attempt) = command.attempts.last_mut() {
                    attempt.phase = "gatt_write".into();
                    attempt.failure_stage = Some("gatt_write".into());
                    attempt.error_code = Some("outcome_unknown".into());
                    attempt.write_state = WriteState::PossiblySent;
                }
            }
            SimulatorScenario::GattWriteError => {
                command.status = CommandStatus::WriteFailed;
                command.error_code = Some("gatt_write_error".into());
                command.failure_stage = Some("gatt_write".into());
                command.write_state = WriteState::PossiblySent;
                command.retryable = false;
                if let Some(attempt) = command.attempts.last_mut() {
                    attempt.phase = "gatt_write".into();
                    attempt.failure_stage = Some("gatt_write".into());
                    attempt.error_code = Some("gatt_write_error".into());
                    attempt.write_state = WriteState::PossiblySent;
                }
            }
            SimulatorScenario::Normal
            | SimulatorScenario::AcknowledgedButStalled
            | SimulatorScenario::TelemetryPaused => {
                command.status = CommandStatus::WriteAcknowledged;
                command.write_state = WriteState::Acknowledged;
                command.retryable = false;
                if let Some(attempt) = command.attempts.last_mut() {
                    attempt.phase = "gatt_write_acknowledged".into();
                    attempt.write_state = WriteState::Acknowledged;
                }
            }
        }
    }
    update_calibration_session(&mut inner, &command_id);
    if let Some((status, completed_at)) = inner
        .commands
        .get(&command_id)
        .and_then(|command| command.completed_at.map(|at| (command.status, at)))
    {
        update_activity_status(
            &mut inner,
            &command_id,
            command_status_text(status),
            completed_at,
        );
    }
    if inner.simulator_enabled
        && matches!(
            scenario,
            SimulatorScenario::Normal | SimulatorScenario::OutcomeUnknown
        )
    {
        if record_history(&mut inner, state.history_limit()).unwrap_or(false) {
            state.history_revision.fetch_add(1, Ordering::AcqRel);
        }
        let history_revision = state.history_revision.load(Ordering::Acquire);
        let pending_history = state.pending_history(&inner.history);
        if state
            .persist_history(&pending_history, history_revision)
            .await
            .is_err()
        {
            tracing::warn!("Could not persist simulator telemetry history.");
        }
    }
    if state
        .persist_with_operation(&inner, "simulator_command_completion")
        .await
        .is_err()
    {
        tracing::warn!(%command_id, "Command result could not be persisted.");
    }
    drop(inner);
    state.command_controls.lock().await.remove(&command_id);
}

struct IntegratedCommandExecution<'a> {
    command_id: &'a str,
    driver_id: &'a str,
    driver_config: &'a Value,
    action: Action,
    target_closed_percent: Option<u8>,
    deadline: tokio::time::Instant,
    control: BleCommandControl,
}

async fn process_integrated_command(state: &AppState, execution: IntegratedCommandExecution<'_>) {
    let IntegratedCommandExecution {
        command_id,
        driver_id,
        driver_config,
        action,
        target_closed_percent,
        deadline,
        control,
    } = execution;
    let driver_command = match action {
        Action::Open => Some(BlindCommand::Open),
        Action::Close => Some(BlindCommand::Close),
        Action::Stop => Some(BlindCommand::Stop),
        Action::SetPosition => {
            target_closed_percent.map(|closed_percent| BlindCommand::SetPosition { closed_percent })
        }
        Action::SetMotorSpeed
        | Action::CalibrationStart
        | Action::CalibrationStop
        | Action::CalibrationNudgeOpen
        | Action::CalibrationNudgeClosed
        | Action::CalibrationSetOpenLimit
        | Action::CalibrationSetClosedLimit => None,
    };
    let result = if !state.physical_hardware_enabled() {
        Err(DriverFailure::new(
            DriverFailureKind::NotSent,
            "hardware_disabled",
        ))
    } else if let Some(driver_command) = driver_command {
        if !control.begin_write() {
            Err(DriverFailure::new(
                DriverFailureKind::NotSent,
                "preempted_by_stop",
            ))
        } else if let Some(driver) = state.blind_drivers.get(driver_id) {
            match tokio::time::timeout_at(deadline, driver.execute(driver_config, driver_command))
                .await
            {
                Ok(result) => result,
                Err(_) => Err(DriverFailure::new(
                    DriverFailureKind::OutcomeUnknown,
                    "integration_timeout",
                )),
            }
        } else {
            Err(DriverFailure::new(
                DriverFailureKind::NotSent,
                "driver_unavailable",
            ))
        }
    } else {
        Err(DriverFailure::new(
            DriverFailureKind::NotSent,
            "unsupported_action",
        ))
    };
    let completed_at = Utc::now();
    let mut inner = state.inner.lock().await;
    if !inner
        .commands
        .get(command_id)
        .is_some_and(|command| command.status == CommandStatus::Connecting)
    {
        return;
    }
    let managed_device_id = inner
        .commands
        .get(command_id)
        .map(|command| command.managed_device_id.clone())
        .unwrap_or_default();
    let Some(command) = inner.commands.get_mut(command_id) else {
        return;
    };
    command.completed_at = Some(completed_at);
    command.duration_ms = Some(
        completed_at
            .signed_duration_since(command.started_at.unwrap_or(command.accepted_at))
            .num_milliseconds()
            .max(0) as u64,
    );
    if let Some(attempt) = command.attempts.last_mut() {
        attempt.completed_at = Some(completed_at);
        attempt.duration_ms = Some(
            completed_at
                .signed_duration_since(attempt.started_at)
                .num_milliseconds()
                .max(0) as u64,
        );
    }
    match result {
        Ok(()) => {
            command.status = CommandStatus::WriteAcknowledged;
            command.write_state = WriteState::Acknowledged;
            command.retryable = false;
            if let Some(attempt) = command.attempts.last_mut() {
                attempt.phase = "rpc_acknowledged".into();
                attempt.write_state = WriteState::Acknowledged;
            }
        }
        Err(failure) => {
            let (status, phase, write_state, retryable, stage) = match failure.kind {
                DriverFailureKind::NotSent => (
                    if failure.code == "preempted_by_stop" {
                        CommandStatus::Cancelled
                    } else {
                        CommandStatus::ConnectionFailed
                    },
                    "rpc_not_sent",
                    WriteState::NotSent,
                    failure.code != "preempted_by_stop",
                    "rpc_transport",
                ),
                DriverFailureKind::Rejected => (
                    CommandStatus::WriteFailed,
                    "rpc_rejected",
                    WriteState::PossiblySent,
                    false,
                    "rpc_rejected",
                ),
                DriverFailureKind::OutcomeUnknown => (
                    CommandStatus::OutcomeUnknown,
                    "rpc_outcome_unknown",
                    WriteState::PossiblySent,
                    false,
                    "rpc_outcome_unknown",
                ),
                DriverFailureKind::InvalidResponse => (
                    CommandStatus::WriteFailed,
                    "rpc_invalid_response",
                    WriteState::NotSent,
                    false,
                    "driver_config",
                ),
            };
            command.status = status;
            command.error_code = Some(failure.code.clone());
            command.failure_stage = Some(stage.into());
            command.write_state = write_state;
            command.retryable = retryable;
            if let Some(attempt) = command.attempts.last_mut() {
                attempt.phase = phase.into();
                attempt.failure_stage = Some(stage.into());
                attempt.error_code = Some(failure.code);
                attempt.write_state = write_state;
            }
        }
    }
    let completed_status = command.status;
    update_activity_status(
        &mut inner,
        command_id,
        command_status_text(completed_status),
        completed_at,
    );
    if state
        .persist_with_operation(&inner, "integrated_command_completion")
        .await
        .is_err()
    {
        tracing::warn!(%command_id, "Integrated command result could not be persisted.");
    }
    drop(inner);
    if completed_status == CommandStatus::WriteAcknowledged {
        state
            .refresh_integration_observations(Some(&managed_device_id), true)
            .await;
    }
    state.state_changes.publish();
    state.command_controls.lock().await.remove(command_id);
}

struct PhysicalTarget {
    peripheral_id: String,
    expected_name: String,
    advertisement_observed_at: DateTime<Utc>,
    advertisement_rssi_dbm: i16,
}

async fn record_command_radio_evidence(
    state: &AppState,
    command_id: &str,
    attempt_number: u8,
    target: &PhysicalTarget,
) {
    let mut inner = state.inner.lock().await;
    let now = Utc::now();
    let attempt = inner.commands.get_mut(command_id).and_then(|command| {
        command
            .attempts
            .iter_mut()
            .rev()
            .find(|a| a.number == attempt_number)
    });
    if let Some(attempt) = attempt {
        attempt.advertisement_observed_at = Some(target.advertisement_observed_at);
        attempt.advertisement_age_ms = Some(
            now.signed_duration_since(target.advertisement_observed_at)
                .num_milliseconds()
                .max(0) as u64,
        );
        attempt.advertisement_rssi_dbm = Some(target.advertisement_rssi_dbm);
    }
    if state
        .persist_with_operation(&inner, "command_radio_evidence")
        .await
        .is_err()
    {
        tracing::warn!(%command_id, attempt = attempt_number, "Command radio evidence could not be persisted.");
    }
}

fn physical_target(inner: &Inner, managed_device_id: &str) -> Result<PhysicalTarget, &'static str> {
    let Some(enrollment) = inner.enrollments.get(managed_device_id) else {
        return Err("enrollment_not_found");
    };
    if enrollment.is_simulated || enrollment.driver_id.is_some() {
        return Err("device_not_ready");
    }
    let now = Utc::now();
    let matches: Vec<_> = inner
        .devices
        .values()
        .filter(|device| {
            !device.is_simulated
                && device.logical_id.as_deref() == Some(enrollment.logical_id.as_str())
                && device.advertised_name == enrollment.advertised_name
                && device.freshness == Freshness::Fresh
                && now.signed_duration_since(device.last_seen_at) <= ChronoDuration::seconds(60)
        })
        .collect();
    match matches.as_slice() {
        [] => Err("device_not_ready"),
        [device] => Ok(PhysicalTarget {
            peripheral_id: device.adapter_device_id.clone(),
            expected_name: enrollment.advertised_name.clone(),
            advertisement_observed_at: device.last_seen_at,
            advertisement_rssi_dbm: device.rssi_dbm,
        }),
        _ => Err("ambiguous_device"),
    }
}

fn retryable_prewrite_failure(failure: &BleFailure) -> bool {
    failure.retryable_before_write
        && !failure.write_may_have_been_sent
        && !failure.outcome_unknown
        && matches!(
            failure.stage,
            BleFailureStage::DeviceConnection | BleFailureStage::ServiceResolution
        )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RetryRecoveryPolicy {
    QuickReconnect,
    RefreshScan,
}

fn retry_recovery_policy(failure: &BleFailure) -> RetryRecoveryPolicy {
    if failure.stage == BleFailureStage::DeviceConnection
        && failure.cause == Some(BleFailureCause::ConnectionAbortedByLocal)
    {
        RetryRecoveryPolicy::QuickReconnect
    } else {
        RetryRecoveryPolicy::RefreshScan
    }
}

const PREWRITE_FAILURE_WINDOW: ChronoDuration = ChronoDuration::minutes(10);
const COOLDOWN_FAILURE_THRESHOLD: usize = 4;

fn command_is_safe_prewrite_failure(command: &Command) -> bool {
    command.status == CommandStatus::ConnectionFailed
        && command.retryable
        && command.write_state == WriteState::NotSent
        && matches!(
            command.failure_stage.as_deref(),
            Some("device_connection" | "service_resolution")
        )
}

fn prewrite_failure_streak(
    inner: &Inner,
    managed_device_id: &str,
    now: DateTime<Utc>,
) -> (usize, Option<DateTime<Utc>>) {
    let mut recent: Vec<_> = inner
        .commands
        .values()
        .filter(|command| {
            command.managed_device_id == managed_device_id
                && command.completed_at.is_some_and(|completed_at| {
                    now.signed_duration_since(completed_at) <= PREWRITE_FAILURE_WINDOW
                })
        })
        .collect();
    recent.sort_by_key(|command| command.completed_at);
    let mut attempts = 0usize;
    let mut latest_failure_at = None;
    for command in recent.into_iter().rev() {
        if command.status == CommandStatus::Deferred
            && command.error_code.as_deref() == Some("device_cooldown")
        {
            continue;
        }
        if command.status == CommandStatus::WriteAcknowledged {
            break;
        }
        if !command_is_safe_prewrite_failure(command) {
            break;
        }
        latest_failure_at.get_or_insert(command.completed_at.unwrap());
        attempts = attempts.saturating_add(command.attempt.max(1) as usize);
    }
    (attempts, latest_failure_at)
}

fn cooldown_duration_seconds(failure_streak: usize) -> Option<u64> {
    if failure_streak < COOLDOWN_FAILURE_THRESHOLD {
        return None;
    }
    let exponent = failure_streak
        .saturating_sub(COOLDOWN_FAILURE_THRESHOLD)
        .min(3) as u32;
    Some(15_u64.saturating_mul(1_u64 << exponent).min(120))
}

fn device_cooldown_until(
    inner: &Inner,
    managed_device_id: &str,
    now: DateTime<Utc>,
) -> Option<DateTime<Utc>> {
    let (streak, latest_failure_at) = prewrite_failure_streak(inner, managed_device_id, now);
    let duration = cooldown_duration_seconds(streak)?;
    latest_failure_at
        .map(|failed_at| failed_at + ChronoDuration::seconds(duration as i64))
        .filter(|until| *until > now)
}

fn cooldown_remaining_seconds(
    inner: &Inner,
    managed_device_id: &str,
    now: DateTime<Utc>,
) -> Option<u64> {
    device_cooldown_until(inner, managed_device_id, now).map(|until| {
        until
            .signed_duration_since(now)
            .num_seconds()
            .saturating_add(1)
            .max(1) as u64
    })
}

fn retry_backoff(
    command_id: &str,
    attempt: u8,
    failure_streak: usize,
    failure_cause: Option<BleFailureCause>,
) -> std::time::Duration {
    let exponent = failure_streak
        .saturating_add(attempt.saturating_sub(1) as usize)
        .min(4) as u32;
    let initial_delay_ms: u64 = if failure_cause == Some(BleFailureCause::ConnectionAbortedByLocal)
    {
        750
    } else {
        250
    };
    let base_ms = initial_delay_ms
        .saturating_mul(1_u64 << exponent)
        .min(4_000);
    let digest = Sha256::digest(
        format!("{command_id}:{attempt}:{failure_streak}:{failure_cause:?}").as_bytes(),
    );
    let seed = u16::from_be_bytes([digest[0], digest[1]]) as u64;
    let jitter_ms = seed % (base_ms / 2 + 1);
    std::time::Duration::from_millis(base_ms / 2 + jitter_ms)
}

async fn yield_adapter_for_retry_scan(
    state: &AppState,
    adapter_permit: &mut Option<tokio::sync::OwnedSemaphorePermit>,
    control: &BleCommandControl,
    deadline: tokio::time::Instant,
) -> Result<bool, BleFailure> {
    let Some(permit) = adapter_permit.take() else {
        return Ok(false);
    };
    let mut scan_generation = state.scan_window_generation.subscribe();
    let previous_generation = *scan_generation.borrow_and_update();
    drop(permit);

    let scan_wait =
        std::time::Duration::from_millis(state.queue_config_snapshot().adapter_scan_window_ms)
            .saturating_add(SCAN_RESTART_DELAY)
            .saturating_add(std::time::Duration::from_millis(250));
    let scan_deadline = tokio::time::Instant::now() + scan_wait;
    let scan_refreshed = tokio::select! {
        biased;
        _ = control.cancelled() => return Err(control.cancellation_failure()),
        _ = tokio::time::sleep_until(deadline) => {
            control.request_deadline_cancel();
            return Err(control.cancellation_failure());
        }
        _ = tokio::time::sleep_until(scan_deadline) => false,
        result = scan_generation.changed() => match result {
            Ok(()) => *scan_generation.borrow() > previous_generation,
            Err(_) => false,
        },
    };

    let permit = tokio::select! {
        biased;
        _ = control.cancelled() => return Err(control.cancellation_failure()),
        _ = tokio::time::sleep_until(deadline) => {
            control.request_deadline_cancel();
            return Err(control.cancellation_failure());
        }
        result = state.adapter_slots.clone().acquire_owned() => match result {
            Ok(permit) => permit,
            Err(_) => {
                return Err(BleFailure {
                    stage: BleFailureStage::Adapter,
                    cause: None,
                    retryable_before_write: false,
                    write_may_have_been_sent: false,
                    outcome_unknown: false,
                });
            }
        },
    };
    *adapter_permit = Some(permit);
    Ok(scan_refreshed)
}

struct PhysicalCommandRetry {
    first_attempt: u8,
    retry_budget: u8,
    failure_streak: usize,
}

struct PhysicalCommandExecution {
    control: BleCommandControl,
    deadline: tokio::time::Instant,
    adapter_permit: Option<tokio::sync::OwnedSemaphorePermit>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CommandPayloadError {
    MissingPositionTarget,
    InvalidPositionTarget,
    MissingMotorSpeed,
    InvalidMotorSpeed,
}

impl CommandPayloadError {
    fn error_code(self) -> &'static str {
        match self {
            Self::MissingPositionTarget => "missing_position_target",
            Self::InvalidPositionTarget => "invalid_position_target",
            Self::MissingMotorSpeed => "missing_motor_speed",
            Self::InvalidMotorSpeed => "invalid_motor_speed",
        }
    }
}

fn physical_service_action(
    action: Action,
    target_closed_percent: Option<u8>,
    motor_speed_percent: Option<u8>,
) -> Result<ServiceAction, CommandPayloadError> {
    Ok(match action {
        Action::Open => ServiceAction::Open,
        Action::Close => ServiceAction::Close,
        Action::Stop => ServiceAction::Stop,
        Action::SetPosition => match target_closed_percent {
            Some(percent @ 0..=100) => ServiceAction::SetTargetClosedPercent(percent),
            Some(_) => return Err(CommandPayloadError::InvalidPositionTarget),
            None => return Err(CommandPayloadError::MissingPositionTarget),
        },
        Action::SetMotorSpeed => match motor_speed_percent {
            Some(percent @ 0..=100) => ServiceAction::SetMotorSpeedPercent(percent),
            Some(_) => return Err(CommandPayloadError::InvalidMotorSpeed),
            None => return Err(CommandPayloadError::MissingMotorSpeed),
        },
        Action::CalibrationStart => ServiceAction::CalibrationStart,
        Action::CalibrationStop => ServiceAction::CalibrationStop,
        Action::CalibrationNudgeOpen => ServiceAction::CalibrationNudgeOpen,
        Action::CalibrationNudgeClosed => ServiceAction::CalibrationNudgeClosed,
        Action::CalibrationSetOpenLimit => ServiceAction::CalibrationSetOpenLimit,
        Action::CalibrationSetClosedLimit => ServiceAction::CalibrationSetClosedLimit,
    })
}

async fn process_physical_command(
    state: &AppState,
    command_id: &str,
    action: Action,
    command_target_closed_percent: Option<u8>,
    execution: PhysicalCommandExecution,
    retry: PhysicalCommandRetry,
) {
    let PhysicalCommandExecution {
        control,
        deadline,
        mut adapter_permit,
    } = execution;
    let PhysicalCommandRetry {
        first_attempt,
        retry_budget,
        failure_streak,
    } = retry;
    let (managed_device_id, started_at, motor_speed_percent) = {
        let inner = state.inner.lock().await;
        let Some(command) = inner.commands.get(command_id) else {
            return;
        };
        (
            command.managed_device_id.clone(),
            command.started_at.unwrap_or(command.accepted_at),
            command.motor_speed_percent,
        )
    };
    let service_action = match physical_service_action(
        action,
        command_target_closed_percent,
        motor_speed_percent,
    ) {
        Ok(service_action) => service_action,
        Err(error) => {
            tracing::error!(
                command_id,
                error_code = error.error_code(),
                "Physical command has invalid required parameters; no BLE write will be attempted"
            );
            complete_command_validation_failure(state, command_id, error).await;
            return;
        }
    };
    let mut attempt = first_attempt;
    let mut failure_code_override = None;
    let result = loop {
        if attempt > first_attempt {
            start_command_attempt(state, command_id, attempt).await;
        }
        control.reset_timings();
        let attempt_started = tokio::time::Instant::now();
        let attempt_result = if control.is_cancelled() {
            Err(control.cancellation_failure())
        } else {
            let target = {
                let inner = state.inner.lock().await;
                physical_target(&inner, &managed_device_id)
            };
            match target {
                Err(code) => {
                    failure_code_override = Some(code);
                    Err(BleFailure {
                        stage: BleFailureStage::IdentityVerification,
                        cause: None,
                        retryable_before_write: false,
                        write_may_have_been_sent: false,
                        outcome_unknown: false,
                    })
                }
                Ok(target) => {
                    record_command_radio_evidence(state, command_id, attempt, &target).await;
                    let Some(adapter) = state.ble_adapter.read().await.clone() else {
                        let failure = BleFailure {
                            stage: BleFailureStage::Adapter,
                            cause: None,
                            retryable_before_write: true,
                            write_may_have_been_sent: false,
                            outcome_unknown: false,
                        };
                        finish_command_attempt(
                            state,
                            command_id,
                            attempt,
                            attempt_started.elapsed(),
                            BleAttemptTimings::default(),
                            Err(&failure),
                        )
                        .await;
                        return complete_physical_failure(
                            state,
                            command_id,
                            failure,
                            "adapter_unavailable",
                        )
                        .await;
                    };
                    let write = adapter.write_action_with_attempt(
                        &target.peripheral_id,
                        &target.expected_name,
                        service_action,
                        attempt,
                        &control,
                    );
                    tokio::pin!(write);
                    let completed = tokio::select! {
                        biased;
                        result = &mut write => Some(result),
                        _ = control.cancelled() => None,
                        _ = tokio::time::sleep_until(deadline) => {
                            control.request_deadline_cancel();
                            None
                        }
                    };
                    match completed {
                        Some(result) => result,
                        None => match tokio::time::timeout(COMMAND_CLEANUP_GRACE, &mut write).await
                        {
                            Ok(result) => result,
                            Err(_) => {
                                tracing::warn!(
                                    command_id,
                                    cleanup_grace_ms = COMMAND_CLEANUP_GRACE.as_millis() as u64,
                                    "BLE adapter did not finish cancellation cleanup within the grace period"
                                );
                                Err(control.cancellation_failure())
                            }
                        },
                    }
                }
            }
        };
        finish_command_attempt(
            state,
            command_id,
            attempt,
            attempt_started.elapsed(),
            control.timings(),
            attempt_result.as_ref().map(|_| ()),
        )
        .await;

        if let Err(failure) = &attempt_result
            && attempt < first_attempt.saturating_add(retry_budget)
            && failure_streak.saturating_add(attempt as usize) < COOLDOWN_FAILURE_THRESHOLD
            && retryable_prewrite_failure(failure)
        {
            let delay = retry_backoff(command_id, attempt, failure_streak, failure.cause);
            let recovery = retry_recovery_policy(failure);
            let scan_refreshed = match recovery {
                RetryRecoveryPolicy::QuickReconnect => false,
                RetryRecoveryPolicy::RefreshScan => {
                    match yield_adapter_for_retry_scan(
                        state,
                        &mut adapter_permit,
                        &control,
                        deadline,
                    )
                    .await
                    {
                        Ok(refreshed) => refreshed,
                        Err(cancelled) => break Err(cancelled),
                    }
                }
            };
            tracing::warn!(
                command_id,
                attempt,
                stage = failure.stage.as_str(),
                retry_delay_ms = delay.as_millis() as u64,
                scan_refreshed,
                retry_recovery = match recovery {
                    RetryRecoveryPolicy::QuickReconnect => "quick_reconnect",
                    RetryRecoveryPolicy::RefreshScan => "scan_refresh",
                },
                "Retrying physical command after a confirmed pre-write BLE failure"
            );
            if tokio::time::Instant::now() + delay < deadline {
                tokio::select! {
                    biased;
                    _ = control.cancelled() => break Err(control.cancellation_failure()),
                    _ = tokio::time::sleep(delay) => {}
                }
                attempt = attempt.saturating_add(1);
                continue;
            }
        }
        break attempt_result;
    };

    if let Err(failure) = &result {
        tracing::warn!(
            command_id,
            attempt,
            stage = failure.stage.as_str(),
            write_may_have_been_sent = failure.write_may_have_been_sent,
            outcome_unknown = failure.outcome_unknown,
            "Physical command failed"
        );
    }

    let mut inner = state.inner.lock().await;
    let Some(command) = inner.commands.get_mut(command_id) else {
        return;
    };
    let now = Utc::now();
    command.attempt = attempt;
    command.duration_ms = Some(
        now.signed_duration_since(started_at)
            .num_milliseconds()
            .max(0) as u64,
    );
    command.completed_at = Some(now);
    match result {
        Ok(()) => {
            command.status = CommandStatus::WriteAcknowledged;
            command.write_state = WriteState::Acknowledged;
            command.retryable = false;
            command.error_code = None;
            command.failure_stage = None;
        }
        Err(failure) => {
            command.status = if failure.stage == BleFailureStage::CommandPreempted {
                CommandStatus::Cancelled
            } else if failure.write_may_have_been_sent {
                if failure.outcome_unknown {
                    CommandStatus::OutcomeUnknown
                } else {
                    CommandStatus::WriteFailed
                }
            } else {
                CommandStatus::ConnectionFailed
            };
            command.write_state = if failure.write_may_have_been_sent {
                WriteState::PossiblySent
            } else {
                WriteState::NotSent
            };
            command.retryable = failure.retryable_before_write && !failure.write_may_have_been_sent;
            command.error_code = Some(
                failure_code_override
                    .unwrap_or_else(|| ble_failure_code(&failure))
                    .into(),
            );
            command.failure_stage = Some(failure.stage.as_str().into());
            if failure.stage == BleFailureStage::CommandPreempted {
                command.retryable = false;
            }
        }
    }
    update_calibration_session(&mut inner, command_id);
    if let Some((status, completed_at)) = inner
        .commands
        .get(command_id)
        .and_then(|command| command.completed_at.map(|at| (command.status, at)))
    {
        update_activity_status(
            &mut inner,
            command_id,
            command_status_text(status),
            completed_at,
        );
    }
    if state
        .persist_with_operation(&inner, "command_completion")
        .await
        .is_err()
    {
        tracing::warn!(%command_id, "Physical command result could not be persisted.");
    }
    drop(inner);
    state.command_controls.lock().await.remove(command_id);
}

async fn start_command_attempt(state: &AppState, command_id: &str, number: u8) {
    let mut inner = state.inner.lock().await;
    let now = Utc::now();
    if let Some(command) = inner.commands.get_mut(command_id) {
        command.attempt = number;
        command.attempts.push(CommandAttempt {
            number,
            phase: "connecting".into(),
            started_at: now,
            completed_at: None,
            duration_ms: None,
            write_state: WriteState::NotSent,
            phase_timings: BleAttemptTimings::default(),
            advertisement_observed_at: None,
            advertisement_age_ms: None,
            advertisement_rssi_dbm: None,
            failure_stage: None,
            failure_cause: None,
            error_code: None,
        });
    }
    if state
        .persist_with_operation(&inner, "command_attempt_start")
        .await
        .is_err()
    {
        tracing::warn!(%command_id, attempt = number, "Command attempt start could not be persisted.");
    }
}

async fn finish_command_attempt(
    state: &AppState,
    command_id: &str,
    number: u8,
    elapsed: StdDuration,
    phase_timings: BleAttemptTimings,
    result: Result<(), &BleFailure>,
) {
    let mut inner = state.inner.lock().await;
    let now = Utc::now();
    let attempt = inner.commands.get_mut(command_id).and_then(|command| {
        command
            .attempts
            .iter_mut()
            .rev()
            .find(|attempt| attempt.number == number)
    });
    if let Some(attempt) = attempt {
        attempt.completed_at = Some(now);
        attempt.duration_ms = Some(elapsed.as_millis().min(u64::MAX as u128) as u64);
        attempt.phase_timings = phase_timings;
        match result {
            Ok(()) => {
                attempt.phase = "gatt_write_acknowledged".into();
                attempt.write_state = WriteState::Acknowledged;
            }
            Err(failure) => {
                attempt.phase = failure.stage.as_str().into();
                attempt.failure_stage = Some(failure.stage.as_str().into());
                attempt.failure_cause = failure.cause.map(|cause| cause.as_str().into());
                attempt.error_code = Some(ble_failure_code(failure).into());
                attempt.write_state = if failure.write_may_have_been_sent {
                    WriteState::PossiblySent
                } else {
                    WriteState::NotSent
                };
            }
        }
    }
    if state
        .persist_with_operation(&inner, "command_attempt_result")
        .await
        .is_err()
    {
        tracing::warn!(%command_id, attempt = number, "Command attempt result could not be persisted.");
    }
}

async fn complete_command_validation_failure(
    state: &AppState,
    command_id: &str,
    error: CommandPayloadError,
) {
    let mut inner = state.inner.lock().await;
    let Some(command) = inner.commands.get_mut(command_id) else {
        return;
    };
    let now = Utc::now();
    command.status = CommandStatus::ConnectionFailed;
    command.completed_at = Some(now);
    command.duration_ms = Some(
        now.signed_duration_since(command.started_at.unwrap_or(command.accepted_at))
            .num_milliseconds()
            .max(0) as u64,
    );
    command.error_code = Some(error.error_code().into());
    command.failure_stage = Some("command_validation".into());
    command.write_state = WriteState::NotSent;
    command.retryable = false;
    update_activity_status(&mut inner, command_id, "connection_failed", now);
    if state.persist(&inner).await.is_err() {
        tracing::warn!(%command_id, "Invalid physical command result could not be persisted.");
    }
    drop(inner);
    state.command_controls.lock().await.remove(command_id);
}

async fn complete_physical_failure(
    state: &AppState,
    command_id: &str,
    failure: BleFailure,
    error_code: &str,
) {
    let mut inner = state.inner.lock().await;
    let Some(command) = inner.commands.get_mut(command_id) else {
        return;
    };
    let now = Utc::now();
    command.status = if failure.stage == BleFailureStage::CommandPreempted {
        CommandStatus::Cancelled
    } else if failure.write_may_have_been_sent {
        if failure.outcome_unknown {
            CommandStatus::OutcomeUnknown
        } else {
            CommandStatus::WriteFailed
        }
    } else {
        CommandStatus::ConnectionFailed
    };
    command.completed_at = Some(now);
    command.duration_ms = Some(
        now.signed_duration_since(command.started_at.unwrap_or(command.accepted_at))
            .num_milliseconds()
            .max(0) as u64,
    );
    command.error_code = Some(error_code.to_owned());
    command.failure_stage = Some(failure.stage.as_str().into());
    command.write_state = if failure.write_may_have_been_sent {
        WriteState::PossiblySent
    } else {
        WriteState::NotSent
    };
    command.retryable = failure.retryable_before_write && !failure.write_may_have_been_sent;
    if failure.stage == BleFailureStage::CommandPreempted {
        command.retryable = false;
    }
    let status = command_status_text(command.status);
    update_calibration_session(&mut inner, command_id);
    update_activity_status(&mut inner, command_id, status, now);
    if state.persist(&inner).await.is_err() {
        tracing::warn!(%command_id, "Physical command failure could not be persisted.");
    }
    drop(inner);
    state.command_controls.lock().await.remove(command_id);
}

async fn process_batch(state: AppState, batch_id: String) {
    let (action, command_ids, has_physical_target) = {
        let mut inner = state.inner.lock().await;
        let Some(batch) = inner.batches.get_mut(&batch_id) else {
            return;
        };
        batch.status = "running".into();
        batch.started_at = Some(Utc::now());
        let action = batch.action;
        let ids = batch
            .targets
            .iter()
            .filter_map(|target| target.command_id.clone())
            .collect::<Vec<_>>();
        let has_physical_target = ids.iter().any(|id| {
            inner
                .commands
                .get(id)
                .and_then(|command| inner.enrollments.get(&command.managed_device_id))
                .is_some_and(|enrollment| {
                    !enrollment.is_simulated && enrollment.driver_id.is_none()
                })
        });
        set_activity_status(&mut inner, &batch_id, "running", None);
        let _ = state.persist(&inner).await;
        (action, ids, has_physical_target)
    };
    let _stop_batch_adapter_permits = if action == Action::Stop {
        if has_physical_target {
            state.preempt_battery_reads().await;
        }
        let command_waiter = AdapterCommandWaiter::new(state.pending_adapter_commands.clone());
        let mut permits = Vec::with_capacity(state.queue_config_snapshot().adapter_concurrency);
        for _ in 0..state.queue_config_snapshot().adapter_concurrency {
            let Ok(permit) = state.adapter_slots.clone().acquire_owned().await else {
                return;
            };
            permits.push(permit);
        }
        drop(command_waiter);
        Some(permits)
    } else {
        None
    };
    let retry_budget = u8::from(action != Action::Stop);
    for command_id in &command_ids {
        process_command_with_retry_budget(
            state.clone(),
            command_id.clone(),
            retry_budget,
            action == Action::Stop,
        )
        .await;
        record_batch_target(&state, &batch_id, command_id).await;
    }
    if action == Action::Stop {
        for command_id in &command_ids {
            if reset_safe_batch_retry(&state, command_id).await {
                process_command_with_retry_budget(state.clone(), command_id.clone(), 0, true).await;
                record_batch_target(&state, &batch_id, command_id).await;
            }
        }
    }
    finish_batch(&state, &batch_id).await;
}

async fn reset_safe_batch_retry(state: &AppState, command_id: &str) -> bool {
    let mut inner = state.inner.lock().await;
    let Some(command) = inner.commands.get_mut(command_id) else {
        return false;
    };
    if !command_is_safe_prewrite_failure(command) {
        return false;
    }
    command.status = CommandStatus::Queued;
    command.completed_at = None;
    command.error_code = None;
    command.failure_stage = None;
    command.write_state = WriteState::NotSent;
    command.retryable = false;
    update_activity_status(&mut inner, command_id, "queued", Utc::now());
    if state.persist(&inner).await.is_err() {
        tracing::warn!(%command_id, "Stop batch recovery retry could not be persisted.");
    }
    true
}

async fn record_batch_target(state: &AppState, batch_id: &str, command_id: &str) {
    let mut inner = state.inner.lock().await;
    let command = inner.commands.get(command_id).cloned();
    if let Some(batch) = inner.batches.get_mut(batch_id) {
        if let Some(target) = batch
            .targets
            .iter_mut()
            .find(|target| target.command_id.as_deref() == Some(command_id))
            && let Some(command) = command
        {
            target.status = command_status_text(command.status).into();
            target.error_code = command.error_code.clone();
            target.command = Some(command);
        }
        batch.acknowledged_count = batch
            .targets
            .iter()
            .filter(|target| target.status == "write_acknowledged")
            .count() as u64;
        batch.failed_count = batch
            .targets
            .iter()
            .filter(|target| {
                matches!(
                    target.status.as_str(),
                    "connection_failed"
                        | "deferred"
                        | "write_failed"
                        | "outcome_unknown"
                        | "expired"
                        | "cancelled"
                )
            })
            .count() as u64;
        batch.pending_count = batch
            .targets
            .iter()
            .filter(|target| matches!(target.status.as_str(), "pending" | "queued" | "connecting"))
            .count() as u64;
    }
    let _ = state.persist(&inner).await;
}

async fn finish_batch(state: &AppState, batch_id: &str) {
    let mut inner = state.inner.lock().await;
    let Some(batch) = inner.batches.get_mut(batch_id) else {
        return;
    };
    batch.status = if batch.acknowledged_count == batch.target_count {
        "completed".into()
    } else if batch.acknowledged_count == 0 {
        "failed".into()
    } else {
        "partial".into()
    };
    batch.completed_at = Some(Utc::now());
    let status = batch.status.clone();
    let completed_at = batch.completed_at.unwrap_or_else(Utc::now);
    update_activity_status(&mut inner, batch_id, &status, completed_at);
    let _ = state.persist(&inner).await;
}

fn managed_device(inner: &Inner, enrollment: Enrollment) -> ManagedDevice {
    managed_device_at(inner, enrollment, Utc::now())
}

fn managed_device_at(inner: &Inner, enrollment: Enrollment, now: DateTime<Utc>) -> ManagedDevice {
    let enrollment_view = enrollment_view(inner, &enrollment);
    if enrollment.driver_id.is_some() {
        return integrated_managed_device(inner, enrollment, enrollment_view, now);
    }
    let gatt_readiness = (!enrollment.is_simulated).then(|| gatt_readiness(inner, &enrollment.id));
    let calibration_mode_active = inner.calibration_sessions.contains_key(&enrollment.id);
    let capabilities = if enrollment.is_simulated {
        DeviceCapabilities::SIMULATOR
    } else {
        DeviceCapabilities::WAZOMBI
    };
    let (requested_position_closed_percent, requested_command_status) =
        requested_target(inner, &enrollment.id);
    let matching: Vec<&Device> = if enrollment.is_simulated {
        inner
            .simulator_enabled
            .then(|| simulator_id_for_logical_id(inner, &enrollment.logical_id))
            .flatten()
            .and_then(|id| simulator_by_id(inner, id).map(|(device, _)| device))
            .into_iter()
            .collect()
    } else {
        inner
            .devices
            .values()
            .filter(|device| {
                !device.is_simulated
                    && device.logical_id.as_deref() == Some(enrollment.logical_id.as_str())
                    && device.advertised_name == enrollment.advertised_name
            })
            .collect()
    };
    if matching.len() > 1 {
        return ManagedDevice {
            enrollment: enrollment_view,
            availability: "ambiguous".into(),
            capabilities,
            batch_eligibility: None,
            movement_reconciliation_required: false,
            calibration_mode_active,
            gatt_readiness,
            last_seen_at: matching.iter().map(|device| device.last_seen_at).max(),
            advertisement_age_ms: None,
            position: None,
            movement_status: None,
            motion_feedback: None,
            position_status: None,
            position_freshness: None,
            position_source: None,
            position_confidence: None,
            position_observed_at: None,
            requested_position_closed_percent,
            requested_command_status,
        };
    }
    match matching.first().copied() {
        Some(device) => {
            let fresh = device.freshness == Freshness::Fresh
                && now.signed_duration_since(device.last_seen_at) <= ChronoDuration::seconds(60);
            ManagedDevice {
                enrollment: enrollment_view,
                availability: if fresh { "ready" } else { "stale" }.into(),
                capabilities,
                batch_eligibility: None,
                movement_reconciliation_required: false,
                calibration_mode_active,
                gatt_readiness,
                last_seen_at: Some(device.last_seen_at),
                advertisement_age_ms: Some(
                    now.signed_duration_since(device.last_seen_at)
                        .num_milliseconds()
                        .max(0) as u64,
                ),
                position: device.position.as_ref().map(|position| ControlPosition {
                    current_closed_percent: position.current_closed_percent,
                    target_closed_percent: position.target_closed_percent,
                }),
                movement_status: Some(device.movement_status),
                motion_feedback: motion_feedback(inner, device),
                position_status: Some(device.position_status),
                position_freshness: Some(device.freshness),
                position_source: device.position.as_ref().map(|position| position.source),
                position_confidence: device.position.as_ref().map(|position| position.confidence),
                position_observed_at: device
                    .position
                    .as_ref()
                    .map(|position| position.observed_at),
                requested_position_closed_percent,
                requested_command_status,
            }
        }
        None => ManagedDevice {
            enrollment: enrollment_view,
            availability: "not_seen".into(),
            capabilities,
            batch_eligibility: None,
            movement_reconciliation_required: false,
            calibration_mode_active,
            gatt_readiness,
            last_seen_at: None,
            advertisement_age_ms: None,
            position: None,
            movement_status: None,
            motion_feedback: None,
            position_status: Some(PositionStatus::NotObserved),
            position_freshness: None,
            position_source: None,
            position_confidence: None,
            position_observed_at: None,
            requested_position_closed_percent,
            requested_command_status,
        },
    }
}

fn integrated_managed_device(
    inner: &Inner,
    enrollment: Enrollment,
    enrollment_view: EnrollmentView,
    now: DateTime<Utc>,
) -> ManagedDevice {
    let latest = inner.integration_observations.get(&enrollment.id).copied();
    let (availability, observed_at, observation) = match latest {
        Some(latest) => {
            let age = now.signed_duration_since(latest.observed_at);
            (
                if !latest.poll_failed && age <= ChronoDuration::seconds(60) {
                    "ready"
                } else {
                    "stale"
                },
                Some(latest.observed_at),
                Some(latest.state),
            )
        }
        None => ("not_seen", None, None),
    };
    let capabilities = DeviceCapabilities {
        open: true,
        close: true,
        stop: true,
        set_position: observation.is_some_and(|state| state.position_control),
        set_motor_speed: false,
        calibrate_endpoints: false,
        position_feedback: observation.is_some_and(|state| state.current_closed_percent.is_some()),
    };
    let position = observation.and_then(|state| {
        state
            .current_closed_percent
            .map(|current_closed_percent| ControlPosition {
                current_closed_percent,
                target_closed_percent: state
                    .target_closed_percent
                    .unwrap_or(current_closed_percent),
            })
    });
    let has_position = position.is_some();
    let movement_status = observation.map(|state| match state.motion {
        BlindMotion::Opening => MovementStatus::Opening,
        BlindMotion::Closing => MovementStatus::Closing,
        BlindMotion::AtTarget => MovementStatus::AtTarget,
        BlindMotion::Stopped => MovementStatus::Stopped,
        BlindMotion::Unknown => MovementStatus::Unavailable,
    });
    let position_status = Some(if position.is_some() {
        PositionStatus::Observed
    } else {
        PositionStatus::NotObserved
    });
    let position_freshness = latest.map(|latest| {
        if !latest.poll_failed
            && now.signed_duration_since(latest.observed_at) <= ChronoDuration::seconds(60)
        {
            Freshness::Fresh
        } else {
            Freshness::Stale
        }
    });
    let age_ms = observed_at.map(|observed_at| {
        now.signed_duration_since(observed_at)
            .num_milliseconds()
            .max(0) as u64
    });
    let (requested_position_closed_percent, requested_command_status) =
        requested_target(inner, &enrollment.id);
    ManagedDevice {
        enrollment: enrollment_view,
        availability: availability.into(),
        capabilities,
        batch_eligibility: None,
        movement_reconciliation_required: false,
        calibration_mode_active: false,
        gatt_readiness: None,
        last_seen_at: observed_at,
        advertisement_age_ms: age_ms,
        position,
        movement_status,
        motion_feedback: None,
        position_status,
        position_freshness,
        position_source: has_position.then_some(Source::LanIntegration),
        position_confidence: has_position.then_some(PositionConfidence::IntegrationReported),
        position_observed_at: observed_at.filter(|_| has_position),
        requested_position_closed_percent,
        requested_command_status,
    }
}

fn enrollment_view(inner: &Inner, enrollment: &Enrollment) -> EnrollmentView {
    let room = enrollment
        .room_id
        .and_then(|id| inner.rooms.get(id).map(|room| room.name.clone()));
    EnrollmentView {
        id: enrollment.id.clone(),
        label: enrollment.label.clone(),
        advertised_name: enrollment.advertised_name.clone(),
        logical_id: enrollment.logical_id.clone(),
        is_simulated: enrollment.is_simulated,
        created_at: enrollment.created_at,
        room_id: enrollment.room_id,
        room,
        driver_id: enrollment.driver_id.clone(),
        driver_config: enrollment.driver_config.clone(),
    }
}

fn requested_target(inner: &Inner, managed_device_id: &str) -> (Option<u8>, Option<String>) {
    let latest = inner
        .commands
        .values()
        .filter(|command| {
            command.managed_device_id == managed_device_id && command.action.is_position_movement()
        })
        .max_by_key(|command| (command.accepted_at, command.id.as_str()));
    let Some(command) = latest else {
        return (None, None);
    };
    let requested = match command.action {
        Action::Open => Some(0),
        Action::Close => Some(100),
        Action::Stop => None,
        Action::SetPosition => command.target_closed_percent,
        _ => None,
    };
    (
        requested,
        Some(command_status_text(command.status).to_owned()),
    )
}

fn update_calibration_session(inner: &mut Inner, command_id: &str) {
    let Some(command) = inner.commands.get(command_id) else {
        return;
    };
    let managed_device_id = command.managed_device_id.clone();
    let action = command.action;
    let status = command.status;
    let write_state = command.write_state;
    match action {
        Action::CalibrationStart => match status {
            CommandStatus::WriteAcknowledged => {
                inner
                    .calibration_sessions
                    .insert(managed_device_id, CalibrationSessionStatus::Active);
            }
            CommandStatus::Queued | CommandStatus::Connecting => {}
            _ if write_state == WriteState::PossiblySent => {
                // The start may have reached the motor. Keep movement locked until an explicit stop.
                inner
                    .calibration_sessions
                    .insert(managed_device_id, CalibrationSessionStatus::Active);
            }
            _ => {
                inner.calibration_sessions.remove(&managed_device_id);
            }
        },
        Action::CalibrationStop => {
            if status == CommandStatus::WriteAcknowledged {
                inner.calibration_sessions.remove(&managed_device_id);
            } else if inner.calibration_sessions.contains_key(&managed_device_id) {
                inner
                    .calibration_sessions
                    .insert(managed_device_id, CalibrationSessionStatus::Stopping);
            }
        }
        _ => {}
    }
}

fn motion_feedback(inner: &Inner, device: &Device) -> Option<MotionFeedback> {
    let position = device.position.as_ref()?;
    let now = Utc::now();
    if device.freshness != Freshness::Fresh
        || now.signed_duration_since(device.last_seen_at) > ChronoDuration::seconds(60)
        || now.signed_duration_since(position.observed_at) > ChronoDuration::seconds(15)
    {
        return Some(MotionFeedback {
            status: MotionFeedbackStatus::Unavailable,
            last_progress_at: None,
            estimated_travel_rate_percent_per_second: None,
        });
    }
    let samples: Vec<_> = inner
        .history
        .iter()
        .filter(|sample| {
            sample.device_id == device.id && sample.position_status == PositionStatus::Observed
        })
        .collect();
    Some(motion_feedback_from_samples(
        position.current_closed_percent,
        position.target_closed_percent,
        &samples,
        Utc::now(),
    ))
}

fn motion_feedback_from_samples(
    current: u8,
    target: u8,
    samples: &[&HistoryObservation],
    now: DateTime<Utc>,
) -> MotionFeedback {
    if current == target {
        return MotionFeedback {
            status: MotionFeedbackStatus::TargetReached,
            last_progress_at: None,
            estimated_travel_rate_percent_per_second: estimate_travel_rate(samples, target),
        };
    }

    let mut samples: Vec<_> = samples
        .iter()
        .filter_map(|sample| {
            let position = sample.position.as_ref()?;
            (position.target_closed_percent == target).then_some((*sample, position))
        })
        .collect();
    samples.sort_by_key(|(sample, _)| sample.observed_at);
    let segment_start = samples
        .iter()
        .rposition(|(_, position)| position.current_closed_percent == target)
        .map_or(0, |index| index.saturating_add(1));
    let segment = &samples[segment_start..];
    let mut last_progress_at = None;
    let mut segment_rates = Vec::new();
    for pair in segment.windows(2) {
        let (previous_sample, previous) = pair[0];
        let (sample, position) = pair[1];
        let moved = if target > previous.current_closed_percent {
            position.current_closed_percent > previous.current_closed_percent
        } else {
            position.current_closed_percent < previous.current_closed_percent
        };
        if moved {
            let elapsed = sample
                .observed_at
                .signed_duration_since(previous_sample.observed_at)
                .num_milliseconds();
            if elapsed > 0 {
                segment_rates.push(
                    (position
                        .current_closed_percent
                        .abs_diff(previous.current_closed_percent) as f64)
                        / (elapsed as f64 / 1000.0),
                );
            }
            last_progress_at = Some(sample.observed_at);
        }
    }
    let learned_rate = estimate_travel_rate(
        &samples
            .iter()
            .map(|(sample, _)| *sample)
            .collect::<Vec<_>>(),
        target,
    );
    let rate = median(segment_rates).or(learned_rate);
    let stalled_after_seconds = rate
        .map(|rate| (3.0 / rate.max(0.01)).clamp(15.0, 45.0))
        .unwrap_or(20.0);
    let stalled = segment.len() >= 3
        && segment.last().is_some_and(|(last, _)| {
            now.signed_duration_since(last.observed_at) <= ChronoDuration::seconds(60)
        })
        && segment.first().is_some_and(|(first, _)| {
            now.signed_duration_since(last_progress_at.unwrap_or(first.observed_at))
                .num_milliseconds() as f64
                / 1000.0
                >= stalled_after_seconds
        });

    MotionFeedback {
        status: if stalled {
            MotionFeedbackStatus::Stalled
        } else if last_progress_at.is_some() {
            MotionFeedbackStatus::ProgressObserved
        } else {
            MotionFeedbackStatus::AwaitingProgress
        },
        last_progress_at,
        estimated_travel_rate_percent_per_second: rate,
    }
}

fn estimate_travel_rate(samples: &[&HistoryObservation], target: u8) -> Option<f64> {
    let mut samples: Vec<_> = samples
        .iter()
        .filter_map(|sample| {
            let position = sample.position.as_ref()?;
            (position.target_closed_percent == target).then_some((*sample, position))
        })
        .collect();
    samples.sort_by_key(|(sample, _)| sample.observed_at);
    let rates: Vec<_> = samples
        .windows(2)
        .filter_map(|pair| {
            let (previous_sample, previous) = pair[0];
            let (sample, position) = pair[1];
            let moved_toward_target = if target > previous.current_closed_percent {
                position.current_closed_percent > previous.current_closed_percent
            } else {
                position.current_closed_percent < previous.current_closed_percent
            };
            if !moved_toward_target {
                return None;
            }
            let elapsed_ms = sample
                .observed_at
                .signed_duration_since(previous_sample.observed_at)
                .num_milliseconds();
            (elapsed_ms > 0).then(|| {
                position
                    .current_closed_percent
                    .abs_diff(previous.current_closed_percent) as f64
                    / (elapsed_ms as f64 / 1000.0)
            })
        })
        .collect();
    median(rates)
}

fn median(mut values: Vec<f64>) -> Option<f64> {
    values.retain(|value| value.is_finite() && *value > 0.0);
    if values.is_empty() {
        return None;
    }
    values.sort_by(f64::total_cmp);
    Some(values[values.len() / 2])
}

fn gatt_readiness(inner: &Inner, managed_device_id: &str) -> GattReadiness {
    let now = Utc::now();
    let latest = inner
        .commands
        .values()
        .filter(|command| command.managed_device_id == managed_device_id)
        .max_by_key(|command| (command.accepted_at, command.id.as_str()));
    let last_write_acknowledged_at = inner
        .commands
        .values()
        .filter(|command| {
            command.managed_device_id == managed_device_id
                && command.status == CommandStatus::WriteAcknowledged
        })
        .filter_map(|command| command.completed_at)
        .max();
    match latest {
        Some(command) => GattReadiness {
            status: command_status_text(command.status).to_owned(),
            transport_evidence: if command.failure_stage.as_deref() == Some("command_validation") {
                "no_recent_write".into()
            } else {
                match command.status {
                    CommandStatus::Queued | CommandStatus::Connecting => "command_pending".into(),
                    CommandStatus::Deferred => "cooldown".into(),
                    CommandStatus::WriteAcknowledged => {
                        if command.completed_at.is_some_and(|at| {
                            now.signed_duration_since(at) <= ChronoDuration::minutes(10)
                        }) {
                            "recently_acknowledged".into()
                        } else {
                            "acknowledgement_aged".into()
                        }
                    }
                    CommandStatus::ConnectionFailed => "prewrite_failure".into(),
                    CommandStatus::WriteFailed => "write_failed".into(),
                    CommandStatus::OutcomeUnknown => "outcome_unknown".into(),
                    CommandStatus::Expired | CommandStatus::Cancelled => "no_recent_write".into(),
                }
            },
            last_command_accepted_at: Some(command.accepted_at),
            last_attempt_at: command
                .attempts
                .last()
                .map(|attempt| attempt.started_at)
                .or(command.started_at),
            last_write_acknowledged_at,
            attempt_count: command.attempt,
            failure_stage: command.failure_stage.clone(),
            error_code: command.error_code.clone(),
            cooldown_until: device_cooldown_until(inner, managed_device_id, now),
        },
        None => GattReadiness {
            status: "untested".into(),
            transport_evidence: "untested".into(),
            last_command_accepted_at: None,
            last_attempt_at: None,
            last_write_acknowledged_at: None,
            attempt_count: 0,
            failure_stage: None,
            error_code: None,
            cooldown_until: device_cooldown_until(inner, managed_device_id, now),
        },
    }
}

fn movement_status(current: u8, target: u8) -> MovementStatus {
    if current == target {
        MovementStatus::AtTarget
    } else if target > current {
        MovementStatus::Closing
    } else {
        MovementStatus::Opening
    }
}

fn command_status_text(status: CommandStatus) -> &'static str {
    match status {
        CommandStatus::Queued => "queued",
        CommandStatus::Connecting => "connecting",
        CommandStatus::Deferred => "deferred",
        CommandStatus::ConnectionFailed => "connection_failed",
        CommandStatus::WriteAcknowledged => "write_acknowledged",
        CommandStatus::WriteFailed => "write_failed",
        CommandStatus::OutcomeUnknown => "outcome_unknown",
        CommandStatus::Expired => "expired",
        CommandStatus::Cancelled => "cancelled",
    }
}

#[cfg(test)]
mod security_hardening_tests {
    use super::*;
    use axum::http::Request;
    use tower::ServiceExt;

    async fn call_json(
        app: &Router,
        method: axum::http::Method,
        uri: &str,
        headers: &[(&str, &str)],
        body: Option<Value>,
    ) -> (StatusCode, HeaderMap, Value) {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let body = body.map(|body| body.to_string());
        if body.is_some() {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
        }
        let request = builder
            .body(body.map_or_else(Body::empty, Body::from))
            .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, headers, body)
    }

    async fn authenticated_settings_app(
        settings_path: PathBuf,
        environment: HashMap<String, String>,
    ) -> (Router, String) {
        let mut state = AppState::new();
        state.settings_path = Some(settings_path);
        state.settings_environment = Arc::new(environment);
        let mut auth = AdminAuth::memory();
        let code = auth.setup_code().unwrap().to_owned();
        let session = auth.setup(&code, "correct horse battery staple").unwrap();
        state.admin_auth = Arc::new(Mutex::new(auth));
        (router(state), session)
    }

    async fn state_from_data_path(path: impl Into<PathBuf>) -> AppState {
        AppState::from_data_path_with_environment(path.into(), HashMap::new())
            .await
            .unwrap()
    }

    fn same_origin_headers(session: &str) -> Vec<(&'static str, String)> {
        vec![
            ("host", "somaris.test".into()),
            ("origin", "http://somaris.test".into()),
            ("cookie", format!("{ADMIN_SESSION_COOKIE}={session}")),
        ]
    }

    fn settings_headers<'a>(
        session: &'a str,
        etag: Option<&'a str>,
    ) -> Vec<(&'static str, String)> {
        let mut headers = same_origin_headers(session);
        if let Some(etag) = etag {
            headers.push(("if-match", etag.to_owned()));
        }
        headers
    }

    #[tokio::test]
    async fn legacy_room_names_migrate_to_one_stable_room_record() {
        let state = AppState::new();
        let mut inner = state.inner.lock().await;
        for id in ["legacy-one", "legacy-two"] {
            inner.enrollments.insert(
                id.to_owned(),
                Enrollment {
                    id: id.to_owned(),
                    label: format!("{id} blind"),
                    advertised_name: format!("SOMA_{id}"),
                    logical_id: id.to_owned(),
                    is_simulated: true,
                    created_at: Utc::now(),
                    room_id: None,
                    room: Some("Study".into()),
                    driver_id: None,
                    driver_config: None,
                },
            );
        }

        migrate_legacy_room_assignments(&mut inner).unwrap();
        let rooms = inner.rooms.list();
        assert_eq!(rooms.len(), 1);
        assert_eq!(rooms[0].name, "Study");
        assert!(
            inner
                .enrollments
                .values()
                .all(|enrollment| enrollment.room_id == Some(rooms[0].id))
        );
        let serialized = serde_json::to_value(&*inner).unwrap();
        assert!(
            serialized["enrollments"]["legacy-one"]
                .get("room")
                .is_none()
        );
        assert_eq!(
            serialized["enrollments"]["legacy-one"]["room_id"],
            rooms[0].id.to_string()
        );
    }

    #[tokio::test]
    async fn portable_config_preview_and_import_validate_first_and_preserve_blind_assignments() {
        let directory = tempfile::tempdir().unwrap();
        let state_path = directory.path().join("state.json");
        let mut state = AppState::new();
        state.settings_path = Some(directory.path().join("settings.json"));
        state.data_path = Some(state_path);
        state.settings_environment = Arc::new(HashMap::from([(
            "SOMARIS_SIMULATOR".to_owned(),
            "true".to_owned(),
        )]));
        {
            let mut document = state.settings_document.write().await;
            document.queue_max_outstanding = Some(50);
            document.simulator_enabled = Some(false);
            document.allowed_origins = Some(vec!["http://192.168.1.4:8080".into()]);
            document.unknown.insert(
                "admin_username".into(),
                Value::String("private-name".into()),
            );
        }
        let assigned_room = state
            .inner
            .lock()
            .await
            .rooms
            .create("Living Room")
            .unwrap();
        let enrollment_id = "enrollment-portable-test".to_owned();
        state.inner.lock().await.enrollments.insert(
            enrollment_id.clone(),
            Enrollment {
                id: enrollment_id.clone(),
                label: "Main Window".into(),
                advertised_name: "SOMA_00000001".into(),
                logical_id: "device-identity".into(),
                is_simulated: true,
                created_at: Utc::now(),
                room_id: Some(assigned_room.id),
                room: None,
                driver_id: None,
                driver_config: None,
            },
        );
        let mut auth = AdminAuth::memory();
        let code = auth.setup_code().unwrap().to_owned();
        let session = auth.setup(&code, "correct horse battery staple").unwrap();
        state.admin_auth = Arc::new(Mutex::new(auth));
        let app = router(state.clone());
        let headers = same_origin_headers(&session);
        let headers = headers
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect::<Vec<_>>();

        let (status, export_headers, export) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/config/export",
            &headers,
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(export["data"]["version"], 3);
        assert!(export["data"]["settings"].get("allowed_origins").is_none());
        assert!(
            export["data"]["settings"]
                .get("simulator_enabled")
                .is_none()
        );
        assert!(export["data"].get("demo_mode").is_none());
        assert!(export.to_string().find("private-name").is_none());
        let etag = export_headers[header::ETAG].to_str().unwrap();

        let (status, _, legacy_export) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/config/export?version=1",
            &headers,
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(legacy_export["data"]["version"], 1);
        assert!(legacy_export["data"].get("ui").is_none());

        let (status, _, version_two_export) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/config/export?version=2",
            &headers,
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(version_two_export["data"]["version"], 2);

        let (status, _, capabilities) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/config/capabilities",
            &headers,
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(capabilities["data"]["export_version"], 3);
        assert_eq!(
            capabilities["data"]["supported_import_versions"],
            serde_json::json!([1, 2, 3])
        );
        assert_eq!(
            capabilities["data"]["features"],
            serde_json::json!([
                "browser_ui_preferences",
                "room_presentation",
                "expanded_room_icons"
            ])
        );

        let added_room_id = RoomId::new();
        let portable_v1 = serde_json::json!({
            "format":"somaris-config",
            "version":1,
            "settings":{"log_level":"warn"},
            "rooms":[]
        });
        let mut preview_headers = headers.clone();
        preview_headers.push(("if-match", etag));
        let (status, _, preview_v1) = call_json(
            &app,
            axum::http::Method::POST,
            "/api/control/v1/config/preview",
            &preview_headers,
            Some(portable_v1),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{preview_v1}");
        assert_eq!(preview_v1["data"]["source_schema_version"], 1);

        let portable = serde_json::json!({
            "format":"somaris-config",
            "version":2,
            "settings":{
                "simulator_enabled":false,
                "queue_max_outstanding":20,
                "queue_max_queued_per_device":10,
                "adapter_concurrency":2
            },
            "ui":{"theme":"dark","display_mode":"panel"},
            "rooms":[
                {"id":assigned_room.id,"name":"Family Room","presentation":{"display_order":3,"color":"blue","icon":"home"}},
                {"id":added_room_id,"name":"Study"}
            ]
        });
        let (status, _, preview) = call_json(
            &app,
            axum::http::Method::POST,
            "/api/control/v1/config/preview",
            &preview_headers,
            Some(portable.clone()),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{preview}");
        assert_eq!(preview["data"]["source_schema_version"], 2);
        assert_eq!(preview["data"]["ui_preferences"]["theme"], "dark");
        assert_eq!(
            preview["data"]["configuration_sha256"]
                .as_str()
                .unwrap()
                .len(),
            64
        );
        assert_eq!(preview["data"]["rooms_added"][0]["name"], "Study");
        assert_eq!(
            preview["data"]["rooms_presentation_changed"][0]["name"],
            "Family Room"
        );
        assert_eq!(
            preview["data"]["rooms_presentation_changed"][0]["changes"][0]["key"],
            "display_order"
        );
        assert_eq!(
            preview["data"]["rooms_renamed"][0]["imported_name"],
            "Family Room"
        );
        assert_eq!(
            preview["data"]["skipped_environment_settings"][0],
            "simulator_enabled"
        );
        assert!(
            preview["data"]["pending_restart"]
                .as_array()
                .unwrap()
                .iter()
                .any(|value| value == "adapter_concurrency")
        );

        let (status, _, imported) = call_json(
            &app,
            axum::http::Method::POST,
            "/api/control/v1/config/import",
            &preview_headers,
            Some(portable.clone()),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{imported}");
        assert_eq!(
            imported["data"]["rooms_presentation_changed"][0]["name"],
            "Family Room"
        );
        let document = state.settings_document.read().await;
        assert_eq!(document.queue_max_outstanding, Some(20));
        assert_eq!(document.simulator_enabled, Some(false));
        assert_eq!(document.unknown["admin_username"], "private-name");
        drop(document);
        let inner = state.inner.lock().await;
        assert_eq!(
            inner.rooms.get(assigned_room.id).unwrap().name,
            "Family Room"
        );
        assert_eq!(
            inner.enrollments[&enrollment_id].room_id,
            Some(assigned_room.id)
        );
        assert_eq!(
            inner
                .rooms
                .get(assigned_room.id)
                .unwrap()
                .presentation
                .color,
            Some(crate::rooms::RoomColor::Blue)
        );
        assert!(inner.rooms.get(added_room_id).is_some());
        assert!(
            inner.commands.is_empty(),
            "configuration import must never queue a blind command"
        );
        drop(inner);

        let (status, _, compatibility_export) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/config/export?version=1",
            &headers,
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{compatibility_export}");
        assert_eq!(compatibility_export["data"]["version"], 1);
        assert!(
            compatibility_export["data"]["rooms"][0]
                .get("presentation")
                .is_none()
        );

        let (status, _, stale) = call_json(
            &app,
            axum::http::Method::POST,
            "/api/control/v1/config/import",
            &preview_headers,
            Some(portable),
        )
        .await;
        assert_eq!(status, StatusCode::PRECONDITION_FAILED);
        assert_eq!(stale["error"]["code"], "settings_changed");

        let (status, _, unsupported) = call_json(
            &app,
            axum::http::Method::POST,
            "/api/control/v1/config/preview",
            &preview_headers,
            Some(serde_json::json!({"format":"somaris-config","version":4})),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(unsupported["error"]["code"], "invalid_portable_config");
        assert!(
            unsupported["error"]["message"]
                .as_str()
                .unwrap()
                .contains("versions 1, 2, and 3")
        );

        let (status, current_export_headers, _) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/config/export",
            &headers,
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let current_etag = current_export_headers[header::ETAG].to_str().unwrap();
        let mut v1_headers = headers.clone();
        v1_headers.push(("if-match", current_etag));
        let v1_round_trip = serde_json::json!({
            "format":"somaris-config",
            "version":1,
            "rooms":[{"id":assigned_room.id,"name":"Family Room"}]
        });
        let (status, _, v1_preview) = call_json(
            &app,
            axum::http::Method::POST,
            "/api/control/v1/config/preview",
            &v1_headers,
            Some(v1_round_trip.clone()),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{v1_preview}");
        assert!(
            v1_preview["data"]["rooms_presentation_changed"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        let (status, _, _) = call_json(
            &app,
            axum::http::Method::POST,
            "/api/control/v1/config/import",
            &v1_headers,
            Some(v1_round_trip),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let inner = state.inner.lock().await;
        assert_eq!(
            inner
                .rooms
                .get(assigned_room.id)
                .unwrap()
                .presentation
                .color,
            Some(crate::rooms::RoomColor::Blue)
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn portable_import_serializes_runtime_application_with_a_manual_settings_edit() {
        let directory = tempfile::tempdir().unwrap();
        let mut state = AppState::new();
        state.settings_path = Some(directory.path().join("settings.json"));
        state.data_path = Some(directory.path().join("state.json"));
        let mut auth = AdminAuth::memory();
        let code = auth.setup_code().unwrap().to_owned();
        let session = auth.setup(&code, "correct horse battery staple").unwrap();
        state.admin_auth = Arc::new(Mutex::new(auth));

        let (runtime_entered, runtime_entered_rx) = std::sync::mpsc::channel();
        let (runtime_release_tx, runtime_release_rx) = std::sync::mpsc::channel();
        let runtime_release_rx = Arc::new(std::sync::Mutex::new(runtime_release_rx));
        let first_warning = Arc::new(AtomicBool::new(true));
        let callback_release = runtime_release_rx.clone();
        let callback_entered = runtime_entered.clone();
        let callback_first_warning = first_warning.clone();
        state
            .install_log_level_reloader(move |level| {
                if level == "warn" && callback_first_warning.swap(false, Ordering::AcqRel) {
                    callback_entered.send(()).unwrap();
                    callback_release.lock().unwrap().recv().unwrap();
                }
                Ok(())
            })
            .await;

        let app = router(state.clone());
        let request_headers = same_origin_headers(&session);
        let request_headers = request_headers
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect::<Vec<_>>();
        let (status, export_headers, _) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/config/export",
            &request_headers,
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let import_etag = export_headers[header::ETAG].to_str().unwrap().to_owned();
        let import_headers = same_origin_headers(&session)
            .into_iter()
            .chain(std::iter::once(("if-match", import_etag)))
            .collect::<Vec<_>>();
        let import_app = app.clone();
        let import = tokio::spawn(async move {
            let import_headers = import_headers
                .iter()
                .map(|(name, value)| (*name, value.as_str()))
                .collect::<Vec<_>>();
            call_json(
                &import_app,
                axum::http::Method::POST,
                "/api/control/v1/config/import",
                &import_headers,
                Some(serde_json::json!({
                    "format":"somaris-config",
                    "version":1,
                    "settings":{"log_level":"warn"},
                    "rooms":[]
                })),
            )
            .await
        });

        tokio::task::spawn_blocking(move || {
            runtime_entered_rx
                .recv_timeout(std::time::Duration::from_secs(5))
                .expect("portable import should reach runtime application")
        })
        .await
        .unwrap();

        let (status, current_headers, _) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/settings",
            &[],
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let manual_etag = current_headers[header::ETAG].to_str().unwrap().to_owned();
        let manual_headers = settings_headers(&session, Some(&manual_etag));
        let manual_app = app.clone();
        let manual = tokio::spawn(async move {
            let manual_headers = manual_headers
                .iter()
                .map(|(name, value)| (*name, value.as_str()))
                .collect::<Vec<_>>();
            call_json(
                &manual_app,
                axum::http::Method::PUT,
                "/api/control/v1/settings",
                &manual_headers,
                Some(serde_json::json!({"queue_max_outstanding":37})),
            )
            .await
        });
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        assert!(
            !manual.is_finished(),
            "manual settings writers must wait until the import runtime update completes"
        );

        runtime_release_tx.send(()).unwrap();
        assert_eq!(import.await.unwrap().0, StatusCode::OK);
        let (status, _, _) = manual.await.unwrap();
        assert_eq!(status, StatusCode::OK);
        assert_eq!(state.queue_config_snapshot().max_outstanding_commands, 37);
        assert_eq!(
            state.settings_document.read().await.log_level.as_deref(),
            Some("warn")
        );
    }

    #[tokio::test]
    async fn portable_config_import_routes_reject_oversized_request_bodies() {
        let mut state = AppState::new();
        let mut auth = AdminAuth::memory();
        let code = auth.setup_code().unwrap().to_owned();
        let session = auth.setup(&code, "correct horse battery staple").unwrap();
        state.admin_auth = Arc::new(Mutex::new(auth));
        let app = router(state);
        let body = format!(
            "{{\"format\":\"somaris-config\",\"version\":2,\"settings\":{{\"log_level\":\"{}\"}}}}",
            "x".repeat(1024 * 1024)
        );
        for uri in [
            "/api/control/v1/config/preview",
            "/api/control/v1/config/import",
        ] {
            let mut builder = Request::builder()
                .method(axum::http::Method::POST)
                .uri(uri)
                .header(header::CONTENT_TYPE, "application/json");
            for (name, value) in same_origin_headers(&session) {
                builder = builder.header(name, value);
            }
            let request = builder.body(Body::from(body.clone())).unwrap();

            let response = app.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::BAD_REQUEST);
            let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
                .await
                .unwrap();
            let error: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(error["error"]["code"], "invalid_request_body");
        }
    }

    #[tokio::test]
    async fn portable_config_noop_import_succeeds_without_rewriting_persistent_state() {
        let directory = tempfile::tempdir().unwrap();
        let settings_path = directory.path().join("settings.json");
        let state_path = directory.path().join("state.json");
        let mut state = AppState::new();
        state.settings_path = Some(settings_path.clone());
        state.data_path = Some(state_path.clone());
        let mut auth = AdminAuth::memory();
        let code = auth.setup_code().unwrap().to_owned();
        let session = auth.setup(&code, "correct horse battery staple").unwrap();
        state.admin_auth = Arc::new(Mutex::new(auth));
        let app = router(state.clone());
        let headers = same_origin_headers(&session);
        let headers = headers
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect::<Vec<_>>();
        let (_, export_headers, _) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/config/export",
            &headers,
            None,
        )
        .await;
        let etag = export_headers[header::ETAG].to_str().unwrap();
        let import_headers = headers
            .iter()
            .copied()
            .chain(std::iter::once(("if-match", etag)))
            .collect::<Vec<_>>();

        let settings_reader = state.settings_document.read().await;
        let import = tokio::time::timeout(
            std::time::Duration::from_secs(1),
            call_json(
                &app,
                axum::http::Method::POST,
                "/api/control/v1/config/import",
                &import_headers,
                Some(serde_json::json!({
                    "format":"somaris-config",
                    "version":1,
                    "rooms":[]
                })),
            ),
        )
        .await;
        drop(settings_reader);
        let (status, response_headers, imported) =
            import.expect("no-op imports should not wait for an exclusive settings lock");

        assert_eq!(status, StatusCode::OK, "{imported}");
        assert_eq!(response_headers[header::ETAG], etag);
        assert!(
            imported["data"]["setting_changes"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        assert!(
            imported["data"]["rooms_added"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        assert!(
            !settings_path.exists(),
            "a no-op import must not create settings storage"
        );
        assert!(
            !state_path.exists(),
            "a no-op import must not rewrite durable state"
        );
    }

    #[tokio::test]
    async fn portable_config_failed_two_file_commit_rolls_back_settings_and_memory() {
        let directory = tempfile::tempdir().unwrap();
        let settings_path = directory.path().join("settings.json");
        let blocked_parent = directory.path().join("not-a-directory");
        fs::write(&blocked_parent, b"block").unwrap();
        let mut state = AppState::new();
        state.settings_path = Some(settings_path.clone());
        state.data_path = Some(blocked_parent.join("state.json"));
        let mut auth = AdminAuth::memory();
        let code = auth.setup_code().unwrap().to_owned();
        let session = auth.setup(&code, "correct horse battery staple").unwrap();
        state.admin_auth = Arc::new(Mutex::new(auth));
        let app = router(state.clone());
        let headers = same_origin_headers(&session);
        let headers = headers
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect::<Vec<_>>();
        let (_, export_headers, _) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/config/export",
            &headers,
            None,
        )
        .await;
        let etag = export_headers[header::ETAG].to_str().unwrap();
        let import_headers = headers
            .iter()
            .copied()
            .chain(std::iter::once(("if-match", etag)))
            .collect::<Vec<_>>();
        let room_id = RoomId::new();
        let (status, _, body) = call_json(
            &app,
            axum::http::Method::POST,
            "/api/control/v1/config/import",
            &import_headers,
            Some(serde_json::json!({
                "format":"somaris-config",
                "version":1,
                "settings":{"queue_max_outstanding":12,"queue_max_queued_per_device":10},
                "rooms":[{"id":room_id,"name":"Nursery"}]
            })),
        )
        .await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(body["error"]["code"], "config_write_failed");
        assert!(
            !settings_path.exists(),
            "the first file write should be rolled back"
        );
        assert_eq!(
            state.settings_document.read().await.queue_max_outstanding,
            None
        );
        assert!(state.inner.lock().await.rooms.get(room_id).is_none());
    }

    #[tokio::test]
    async fn admin_auth_setup_requires_same_origin_and_returns_a_strict_session_cookie() {
        let state = AppState::new();
        let setup_code = state
            .admin_auth
            .lock()
            .await
            .setup_code()
            .unwrap()
            .to_owned();
        let uri: axum::http::Uri = "/api/control/v1/auth/setup".parse().unwrap();
        let payload = Ok(Json(AdminSetupRequest {
            code: setup_code,
            passphrase: "correct horse battery staple".into(),
        }));
        let denied = setup_admin_auth(
            State(state.clone()),
            OriginalUri(uri.clone()),
            AuthClientIp(IpAddr::V4(Ipv4Addr::LOCALHOST)),
            HeaderMap::new(),
            payload,
        )
        .await;
        assert_eq!(denied.status(), StatusCode::FORBIDDEN);

        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, HeaderValue::from_static("somaris.test"));
        headers.insert(
            header::ORIGIN,
            HeaderValue::from_static("http://somaris.test"),
        );
        let setup_code = state
            .admin_auth
            .lock()
            .await
            .setup_code()
            .unwrap()
            .to_owned();
        let response = setup_admin_auth(
            State(state.clone()),
            OriginalUri(uri),
            AuthClientIp(IpAddr::V4(Ipv4Addr::LOCALHOST)),
            headers.clone(),
            Ok(Json(AdminSetupRequest {
                code: setup_code,
                passphrase: "correct horse battery staple".into(),
            })),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let cookie = response.headers()[header::SET_COOKIE].to_str().unwrap();
        assert!(cookie.starts_with("somaris-admin-session="));
        assert!(cookie.contains("HttpOnly"));
        assert!(cookie.contains("SameSite=Strict"));
        assert!(cookie.contains("Max-Age=43200"));
        assert!(!cookie.contains("Secure"));

        headers.insert(
            header::COOKIE,
            HeaderValue::from_str(cookie.split(';').next().unwrap()).unwrap(),
        );
        let auth_status = get_admin_auth_status(State(state), headers).await;
        assert_eq!(auth_status.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn admin_passphrase_change_requires_auth_and_rotates_sessions() {
        let directory = tempfile::tempdir().unwrap();
        let (app, session) =
            authenticated_settings_app(directory.path().join("settings.json"), HashMap::new())
                .await;
        let uri = "/api/control/v1/auth/change-passphrase";

        let (status, _, body) = call_json(
            &app,
            axum::http::Method::POST,
            uri,
            &[("host", "somaris.test"), ("origin", "http://somaris.test")],
            Some(serde_json::json!({
                "current_passphrase": "correct horse battery staple",
                "new_passphrase": "ten chars"
            })),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["error"]["code"], "admin_auth_required");

        let headers = same_origin_headers(&session);
        let headers = headers
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect::<Vec<_>>();
        let (status, _, body) = call_json(
            &app,
            axum::http::Method::POST,
            uri,
            &[("cookie", &format!("somaris-admin-session={session}"))],
            Some(serde_json::json!({
                "current_passphrase": "correct horse battery staple",
                "new_passphrase": "another valid passphrase"
            })),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body["error"]["code"], "same_origin_required");

        let (status, _, body) = call_json(
            &app,
            axum::http::Method::POST,
            uri,
            &headers,
            Some(serde_json::json!({
                "current_passphrase": "incorrect current",
                "new_passphrase": "another valid passphrase"
            })),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["error"]["code"], "admin_current_passphrase_invalid");

        let (status, _, body) = call_json(
            &app,
            axum::http::Method::POST,
            uri,
            &headers,
            Some(serde_json::json!({
                "current_passphrase": "correct horse battery staple",
                "new_passphrase": "ninechars"
            })),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["error"]["code"], "admin_passphrase_too_short");

        let (status, response_headers, body) = call_json(
            &app,
            axum::http::Method::POST,
            uri,
            &headers,
            Some(serde_json::json!({
                "current_passphrase": "correct horse battery staple",
                "new_passphrase": "🙂🙂🙂🙂🙂🙂🙂🙂🙂🙂"
            })),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["data"]["authenticated"], true);
        assert!(response_headers[header::CACHE_CONTROL] == "no-store");
        let replacement_cookie = response_headers[header::SET_COOKIE].to_str().unwrap();
        assert!(replacement_cookie.starts_with("somaris-admin-session="));
        let replacement_session = replacement_cookie
            .split(';')
            .next()
            .unwrap()
            .split_once('=')
            .unwrap()
            .1;

        let (status, _, body) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/auth",
            &[("cookie", &format!("somaris-admin-session={session}"))],
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["data"]["authenticated"], false);

        let (status, _, body) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/auth",
            &[(
                "cookie",
                &format!("somaris-admin-session={replacement_session}"),
            )],
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["data"]["authenticated"], true);

        let (status, _, body) = call_json(
            &app,
            axum::http::Method::POST,
            "/api/control/v1/auth/login",
            &[("host", "somaris.test"), ("origin", "http://somaris.test")],
            Some(serde_json::json!({"passphrase": "correct horse battery staple"})),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["error"]["code"], "admin_passphrase_invalid");

        let (status, _, _) = call_json(
            &app,
            axum::http::Method::POST,
            "/api/control/v1/auth/login",
            &[("host", "somaris.test"), ("origin", "http://somaris.test")],
            Some(serde_json::json!({"passphrase": "🙂🙂🙂🙂🙂🙂🙂🙂🙂🙂"})),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
    }

    #[tokio::test]
    async fn settings_updates_require_current_etag_and_persist_only_valid_changes() {
        let directory = tempfile::tempdir().unwrap();
        let settings_path = directory.path().join("settings.json");
        let (app, session) =
            authenticated_settings_app(settings_path.clone(), HashMap::new()).await;
        let (status, headers, current) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/settings",
            &[],
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let etag = headers[header::ETAG].to_str().unwrap().to_owned();
        assert!(!etag.starts_with("W/"));

        let update = serde_json::json!({"queue_max_outstanding": 40});
        let headers = same_origin_headers(&session);
        let headers = headers
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect::<Vec<_>>();
        let (status, _, body) = call_json(
            &app,
            axum::http::Method::PUT,
            "/api/control/v1/settings",
            &headers,
            Some(update.clone()),
        )
        .await;
        assert_eq!(status, StatusCode::PRECONDITION_REQUIRED);
        assert_eq!(body["error"]["code"], "if_match_required");

        let headers = settings_headers(&session, Some("\"old-settings\""));
        let headers = headers
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect::<Vec<_>>();
        let (status, _, body) = call_json(
            &app,
            axum::http::Method::PUT,
            "/api/control/v1/settings",
            &headers,
            Some(update.clone()),
        )
        .await;
        assert_eq!(status, StatusCode::PRECONDITION_FAILED);
        assert_eq!(body["error"]["code"], "settings_changed");

        let headers = settings_headers(&session, Some("*"));
        let headers = headers
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect::<Vec<_>>();
        let (status, _, body) = call_json(
            &app,
            axum::http::Method::PUT,
            "/api/control/v1/settings",
            &headers,
            Some(update.clone()),
        )
        .await;
        assert_eq!(status, StatusCode::PRECONDITION_FAILED);
        assert_eq!(body["error"]["code"], "settings_changed");

        let headers = settings_headers(&session, Some(&etag));
        let headers = headers
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect::<Vec<_>>();
        let (status, headers, body) = call_json(
            &app,
            axum::http::Method::PUT,
            "/api/control/v1/settings",
            &headers,
            Some(update),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            body["data"]["applied"],
            serde_json::json!(["queue_max_outstanding"])
        );
        assert_eq!(
            body["data"]["settings"]["values"]["queue_max_outstanding"]["value"],
            40
        );
        assert_eq!(
            body["data"]["settings"]["pending_restart"],
            serde_json::json!([])
        );
        assert_ne!(headers[header::ETAG], etag);
        let document: Value = serde_json::from_slice(&fs::read(&settings_path).unwrap()).unwrap();
        assert_eq!(document["version"], 1);
        assert_eq!(document["queue_max_outstanding"], 40);
        let etag = headers[header::ETAG].to_str().unwrap();
        let headers = settings_headers(&session, Some(etag));
        let headers = headers
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect::<Vec<_>>();
        let (status, reset_headers, body) = call_json(
            &app,
            axum::http::Method::POST,
            "/api/control/v1/settings/reset",
            &headers,
            Some(serde_json::json!({})),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            body["data"]["applied"],
            serde_json::json!(["queue_max_outstanding"])
        );
        assert_eq!(
            body["data"]["settings"]["values"]["queue_max_outstanding"]["value"],
            1000
        );
        let etag = reset_headers[header::ETAG].to_str().unwrap();
        let headers = settings_headers(&session, Some(etag));
        let headers = headers
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect::<Vec<_>>();
        let (status, _, _) = call_json(
            &app,
            axum::http::Method::PUT,
            "/api/control/v1/settings",
            &headers,
            Some(serde_json::json!({
                "queue_max_outstanding": 12,
                "queue_max_queued_per_device": 32
            })),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        let document: Value = serde_json::from_slice(&fs::read(settings_path).unwrap()).unwrap();
        assert!(document.get("queue_max_outstanding").is_none());
        let _ = current;
    }

    #[tokio::test]
    async fn admin_auth_setup_and_login_limit_failed_attempts() {
        let state = AppState::new();
        let setup_headers = [("host", "somaris.test"), ("origin", "http://somaris.test")];
        let unconfigured_app = router(state.clone());
        let (status, _, body) = call_json(
            &unconfigured_app,
            axum::http::Method::POST,
            "/api/control/v1/auth/login",
            &setup_headers,
            Some(serde_json::json!({"passphrase": "correct horse battery staple"})),
        )
        .await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body["error"]["code"], "admin_setup_required");

        let setup_app = router(state);
        for attempt in 0..6 {
            let (status, response_headers, body) = call_json(
                &setup_app,
                axum::http::Method::POST,
                "/api/control/v1/auth/setup",
                &setup_headers,
                Some(serde_json::json!({
                    "code": "invalid",
                    "passphrase": "correct horse battery staple"
                })),
            )
            .await;
            if attempt < 5 {
                assert_eq!(status, StatusCode::FORBIDDEN);
                assert_eq!(body["error"]["code"], "admin_setup_code_invalid");
            } else {
                assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
                assert_eq!(body["error"]["code"], "admin_auth_rate_limited");
                assert!(response_headers.contains_key(header::RETRY_AFTER));
            }
        }

        let mut auth = AdminAuth::memory();
        let code = auth.setup_code().unwrap().to_owned();
        auth.setup(&code, "correct horse battery staple").unwrap();
        let mut state = AppState::new();
        state.admin_auth = Arc::new(Mutex::new(auth));
        let login_app = router(state);
        for attempt in 0..6 {
            let (status, response_headers, body) = call_json(
                &login_app,
                axum::http::Method::POST,
                "/api/control/v1/auth/login",
                &setup_headers,
                Some(serde_json::json!({"passphrase": "incorrect passphrase"})),
            )
            .await;
            if attempt < 5 {
                assert_eq!(status, StatusCode::UNAUTHORIZED);
                assert_eq!(body["error"]["code"], "admin_passphrase_invalid");
            } else {
                assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
                assert_eq!(body["error"]["code"], "admin_auth_rate_limited");
                assert!(response_headers.contains_key(header::RETRY_AFTER));
            }
        }
    }

    #[tokio::test]
    async fn from_data_path_resolves_settings_with_supplied_process_environment() {
        let directory = tempfile::tempdir().unwrap();
        let state_path = directory.path().join("state.json");
        let environment = HashMap::from([
            ("SOMARIS_SIMULATOR".into(), "false".into()),
            (
                "SOMARIS_ALLOWED_ORIGINS".into(),
                "https://override.example".into(),
            ),
            ("RUST_LOG".into(), "warn,somaris::api=debug".into()),
        ]);
        let state = AppState::from_data_path_with_environment(state_path, environment.clone())
            .await
            .unwrap();

        assert!(!state.inner.lock().await.simulator_enabled);
        assert!(
            state
                .allowed_origins_snapshot()
                .contains(&HeaderValue::from_static("https://override.example"))
        );
        assert_eq!(&*state.settings_environment, &environment);
    }

    #[tokio::test]
    async fn environment_settings_are_locked_and_demo_does_not_register_write_routes() {
        let directory = tempfile::tempdir().unwrap();
        let environment = HashMap::from([("SOMARIS_SIMULATOR".into(), "true".into())]);
        let (app, session) =
            authenticated_settings_app(directory.path().join("settings.json"), environment).await;
        let (_, headers, _) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/settings",
            &[],
            None,
        )
        .await;
        let etag = headers[header::ETAG].to_str().unwrap();
        let headers = settings_headers(&session, Some(etag));
        let headers = headers
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect::<Vec<_>>();
        let (status, _, body) = call_json(
            &app,
            axum::http::Method::PUT,
            "/api/control/v1/settings",
            &headers,
            Some(serde_json::json!({"simulator_enabled": false})),
        )
        .await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body["error"]["code"], "setting_locked");
        assert!(
            body["error"]["message"]
                .as_str()
                .unwrap()
                .contains("SOMARIS_SIMULATOR")
        );

        let demo = router(AppState::demo());
        let (status, _, _) = call_json(
            &demo,
            axum::http::Method::PUT,
            "/api/control/v1/settings",
            &[("host", "somaris.test"), ("origin", "http://somaris.test")],
            Some(serde_json::json!({"simulator_enabled": false})),
        )
        .await;
        assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);
    }

    #[tokio::test]
    async fn live_settings_update_queue_simulator_history_and_cors_and_defer_concurrency() {
        let directory = tempfile::tempdir().unwrap();
        let state_path = directory.path().join("state.json");
        let history_path = state_path.with_extension("history.jsonl");
        let history = (1..=150)
            .map(|cursor| HistoryObservation {
                cursor,
                device_id: "simulator-1".into(),
                logical_id: Some("simulator:simulator-1".into()),
                observed_at: Utc::now(),
                rssi_dbm: -70,
                position_status: PositionStatus::Observed,
                position: Some(HistoryPosition {
                    current_closed_percent: 50,
                    target_closed_percent: 50,
                }),
            })
            .collect::<Vec<_>>();
        fs::write(&history_path, serialize_history(&history).unwrap()).unwrap();
        let settings_path = directory.path().join("settings.json");
        let mut state = state_from_data_path(&state_path).await;
        let applied_log_levels = Arc::new(std::sync::Mutex::new(Vec::new()));
        let reloaded_log_levels = Arc::clone(&applied_log_levels);
        state
            .install_log_level_reloader(move |level| {
                reloaded_log_levels
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .push(level.to_owned());
                Ok(())
            })
            .await;
        let mut auth = AdminAuth::memory();
        let setup_code = auth.setup_code().unwrap().to_owned();
        let session = auth
            .setup(&setup_code, "correct horse battery staple")
            .unwrap();
        state.admin_auth = Arc::new(Mutex::new(auth));
        assert_eq!(
            state.settings_path.as_deref(),
            Some(settings_path.as_path())
        );
        let app = router(state);
        let (_, headers, _) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/settings",
            &[],
            None,
        )
        .await;
        let etag = headers[header::ETAG].to_str().unwrap().to_owned();
        let headers = settings_headers(&session, Some(&etag));
        let headers = headers
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect::<Vec<_>>();
        let (status, _, body) = call_json(
            &app,
            axum::http::Method::PUT,
            "/api/control/v1/settings",
            &headers,
            Some(serde_json::json!({
                "simulator_enabled": false,
                "allowed_origins": ["https://client.example"],
                "history_api_enabled": true,
                "history_retention": 100,
                "log_level": "debug",
                "queue_max_outstanding": 9,
                "queue_max_queued_per_device": 9,
                "adapter_concurrency": 3
            })),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            applied_log_levels
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .last()
                .map(String::as_str),
            Some("debug")
        );
        assert_eq!(
            body["data"]["settings"]["pending_restart"],
            serde_json::json!(["adapter_concurrency"])
        );

        let (_, _, queue) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/queue",
            &[],
            None,
        )
        .await;
        assert_eq!(queue["data"]["max_outstanding_commands"], 9);
        assert_eq!(queue["data"]["adapter_concurrency"], 1);
        let (_, _, diagnostics) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/v1/diagnostics",
            &[],
            None,
        )
        .await;
        assert_eq!(diagnostics["data"]["simulator_ready"], false);
        assert_eq!(diagnostics["data"]["history_enabled"], true);
        let (status, _, history_response) =
            call_json(&app, axum::http::Method::GET, "/api/v1/history", &[], None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(history_response["meta"]["count"], 100);
        let (status, headers, _) = call_json(
            &app,
            axum::http::Method::OPTIONS,
            "/api/v1/health",
            &[
                ("origin", "https://client.example"),
                ("access-control-request-method", "GET"),
            ],
            None,
        )
        .await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert_eq!(
            headers[header::ACCESS_CONTROL_ALLOW_ORIGIN],
            "https://client.example"
        );
        drop(app);
        assert_eq!(read_history(&history_path).unwrap().len(), 100);
        let restarted = state_from_data_path(&state_path).await;
        assert_eq!(restarted.queue_config_snapshot().adapter_concurrency, 3);
        assert!(
            restarted
                .settings_document
                .read()
                .await
                .adapter_concurrency
                .is_some()
        );
    }

    #[tokio::test]
    async fn setup_checks_report_storage_and_network_guidance() {
        let directory = tempfile::tempdir().unwrap();
        let state_path = directory.path().join("state.json");
        let app = router(state_from_data_path(&state_path).await);
        let (status, _, body) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/setup-checks",
            &[],
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let checks = body["data"]["checks"].as_array().unwrap();
        assert!(
            checks
                .iter()
                .any(|check| { check["key"] == "data_directory" && check["status"] == "ok" })
        );
        assert!(checks.iter().any(|check| {
            check["key"] == "network_scope"
                && check["message"]
                    .as_str()
                    .is_some_and(|message| message.contains("client reachability"))
        }));
    }

    #[test]
    fn network_scope_reports_unknown_or_configured_bind_without_claiming_reachability() {
        let unknown = network_scope_setup_check(None);
        assert_eq!(unknown.status, "unknown");
        assert!(
            unknown
                .message
                .contains("does not test client reachability")
        );

        let invalid = network_scope_setup_check(Some("not-an-ip"));
        assert_eq!(invalid.status, "unknown");
        assert!(
            invalid
                .message
                .contains("did not report a published host address")
        );

        let loopback = network_scope_setup_check(Some("127.0.0.1"));
        assert_eq!(loopback.status, "local_only");
        assert!(loopback.message.contains("loopback bind address"));
        assert!(
            loopback
                .message
                .contains("does not confirm client reachability")
        );

        let lan = network_scope_setup_check(Some("192.168.1.14"));
        assert_eq!(lan.status, "attention");
        assert!(lan.message.contains("non-loopback bind address"));
        assert!(lan.message.contains("does not confirm client reachability"));
    }

    #[tokio::test]
    async fn setup_checks_mark_host_bluetooth_checks_not_applicable_in_demo_mode() {
        let app = router(AppState::demo());
        let (status, _, body) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/setup-checks",
            &[],
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let checks = body["data"]["checks"].as_array().unwrap();
        for key in ["dbus", "bluetooth"] {
            assert!(
                checks
                    .iter()
                    .any(|check| { check["key"] == key && check["status"] == "not_applicable" })
            );
        }
    }

    struct UnavailableDriver;

    #[async_trait::async_trait]
    impl BlindDriver for UnavailableDriver {
        fn id(&self) -> &'static str {
            "unavailable_test"
        }

        fn validate_config(&self, _config: &Value) -> Result<(), DriverFailure> {
            Ok(())
        }

        async fn observe(&self, _config: &Value) -> Result<BlindObservation, DriverFailure> {
            Err(DriverFailure::new(
                DriverFailureKind::NotSent,
                "test_device_unavailable",
            ))
        }

        async fn execute(
            &self,
            _config: &Value,
            _command: BlindCommand,
        ) -> Result<(), DriverFailure> {
            Ok(())
        }
    }

    struct CountingDriver(Arc<AtomicUsize>);

    #[async_trait::async_trait]
    impl BlindDriver for CountingDriver {
        fn id(&self) -> &'static str {
            "counting_test"
        }

        fn validate_config(&self, _config: &Value) -> Result<(), DriverFailure> {
            self.0.fetch_add(1, Ordering::Relaxed);
            Ok(())
        }

        async fn observe(&self, _config: &Value) -> Result<BlindObservation, DriverFailure> {
            self.0.fetch_add(1, Ordering::Relaxed);
            Ok(BlindObservation {
                current_closed_percent: Some(50),
                target_closed_percent: Some(50),
                motion: BlindMotion::AtTarget,
                position_control: true,
            })
        }

        async fn execute(
            &self,
            _config: &Value,
            _command: BlindCommand,
        ) -> Result<(), DriverFailure> {
            self.0.fetch_add(1, Ordering::Relaxed);
            Ok(())
        }
    }

    struct SemaphoreTestDriver {
        validations: Arc<AtomicUsize>,
        observations: Arc<AtomicUsize>,
    }

    #[async_trait::async_trait]
    impl BlindDriver for SemaphoreTestDriver {
        fn id(&self) -> &'static str {
            "counting_test"
        }

        fn validate_config(&self, _config: &Value) -> Result<(), DriverFailure> {
            self.validations.fetch_add(1, Ordering::Relaxed);
            Ok(())
        }

        async fn observe(&self, _config: &Value) -> Result<BlindObservation, DriverFailure> {
            self.observations.fetch_add(1, Ordering::Relaxed);
            Err(DriverFailure::new(
                DriverFailureKind::NotSent,
                "should_not_probe",
            ))
        }

        async fn execute(
            &self,
            _config: &Value,
            _command: BlindCommand,
        ) -> Result<(), DriverFailure> {
            Ok(())
        }
    }

    struct CountingBleAdapter(Arc<AtomicUsize>);

    #[async_trait::async_trait]
    impl BleAdapter for CountingBleAdapter {
        async fn scan(
            &self,
            _observations: mpsc::Sender<BleObservation>,
            _window: StdDuration,
        ) -> Result<(), BleFailure> {
            self.0.fetch_add(1, Ordering::Relaxed);
            Err(BleFailure::command_deadline(false))
        }

        async fn write_action(
            &self,
            _peripheral_id: &str,
            _expected_name: &str,
            _action: ServiceAction,
            _control: &BleCommandControl,
        ) -> Result<(), BleFailure> {
            self.0.fetch_add(1, Ordering::Relaxed);
            Err(BleFailure::command_deadline(false))
        }

        async fn read_battery(
            &self,
            _peripheral_id: &str,
            _expected_name: &str,
        ) -> Result<Vec<u8>, BleFailure> {
            self.0.fetch_add(1, Ordering::Relaxed);
            Err(BleFailure::command_deadline(false))
        }

        async fn read_motor_settings(
            &self,
            _peripheral_id: &str,
            _expected_name: &str,
            _control: &BleCommandControl,
        ) -> Result<crate::ble::MotorSettingsReadback, BleFailure> {
            self.0.fetch_add(1, Ordering::Relaxed);
            Err(BleFailure::command_deadline(false))
        }
    }

    #[tokio::test]
    async fn standard_hardware_disabled_exposes_readonly_capability_and_keeps_simulator_ready() {
        let state = AppState::new().with_hardware_disabled();
        assert!(!state.ble_enabled);
        assert!(state.data_path.is_none());
        let app = router(state);
        let (status, _, health) =
            call_json(&app, axum::http::Method::GET, "/api/v1/health", &[], None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(health["data"]["runtime"]["mode"], "standard");
        assert_eq!(health["data"]["runtime"]["hardware_enabled"], false);
        assert_eq!(
            health["data"]["runtime"]["hardware_disabled_by_policy"],
            true
        );
        assert_eq!(
            health["data"]["runtime"]["startup_config"]["source"],
            "legacy_environment"
        );
        let (status, _, drivers) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/drivers",
            &[],
            None,
        )
        .await;
        assert!(status.is_success());
        assert_eq!(drivers["data"], serde_json::json!([]));
    }

    #[tokio::test]
    async fn hardware_disabled_blocks_lan_validation_and_physical_command_queueing() {
        let calls = Arc::new(AtomicUsize::new(0));
        let state = AppState::new()
            .with_blind_driver(Arc::new(CountingDriver(calls.clone())))
            .with_hardware_disabled();
        let response = enroll_integrated_device(
            state.clone(),
            EnrollmentRequest {
                observed_device_id: String::new(),
                label: "LAN blind".into(),
                room: None,
                room_id: None,
                driver_id: Some("counting_test".into()),
                driver_config: Some(serde_json::json!({"device":"fake"})),
            },
            "LAN blind".into(),
            None,
            None,
        )
        .await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);

        let enrollment_id = "physical-hardware-disabled";
        {
            let mut inner = state.inner.lock().await;
            inner.enrollments.insert(
                enrollment_id.into(),
                Enrollment {
                    id: enrollment_id.into(),
                    label: "Physical blind".into(),
                    advertised_name: "SOMA_Test".into(),
                    logical_id: "physical-test-id".into(),
                    is_simulated: false,
                    created_at: Utc::now(),
                    room_id: None,
                    room: None,
                    driver_id: None,
                    driver_config: None,
                },
            );
        }
        let command = submit_command(
            &state,
            CommandSubmission {
                managed_device_id: enrollment_id,
                action: Action::Close,
                target_closed_percent: None,
                motor_speed_percent: None,
                expected_label: None,
                key: "hardware-policy-test".into(),
                toggle: None,
            },
        )
        .await;
        assert_eq!(command.unwrap_err().code, "hardware_disabled");
        state
            .refresh_integration_observations(Some(enrollment_id), true)
            .await;
        assert_eq!(calls.load(Ordering::Relaxed), 0);
        assert!(state.inner.lock().await.commands.is_empty());
    }

    #[tokio::test]
    async fn startup_hardware_policy_cancels_all_physical_replay_and_blocks_driver_paths() {
        let directory = tempfile::tempdir().unwrap();
        let state_path = directory.path().join("state.json");
        let persisted_state = state_from_data_path(&state_path).await;
        let now = Utc::now();
        let make_command = |id: &str, managed_device_id: &str| Command {
            id: id.into(),
            managed_device_id: managed_device_id.into(),
            action: Action::Close,
            target_closed_percent: None,
            motor_speed_percent: None,
            toggle_basis: None,
            toggle_position: None,
            toggle_observed_at: None,
            status: CommandStatus::Queued,
            accepted_at: now,
            queue_wait_ms: None,
            started_at: None,
            completed_at: None,
            expires_at: now + ChronoDuration::minutes(2),
            attempt: 0,
            attempts: Vec::new(),
            error_code: None,
            failure_stage: None,
            write_state: WriteState::NotSent,
            retryable: false,
            duration_ms: None,
        };
        {
            let mut inner = persisted_state.inner.lock().await;
            inner.enrollments.insert(
                "physical-queue-item".into(),
                Enrollment {
                    id: "physical-queue-item".into(),
                    label: "Physical blind".into(),
                    advertised_name: "SOMA_Test".into(),
                    logical_id: "physical-test-id".into(),
                    is_simulated: false,
                    created_at: now,
                    room_id: None,
                    room: None,
                    driver_id: None,
                    driver_config: None,
                },
            );
            inner.enrollments.insert(
                "integrated-queue-item".into(),
                Enrollment {
                    id: "integrated-queue-item".into(),
                    label: "Integrated blind".into(),
                    advertised_name: "LAN blind".into(),
                    logical_id: "integrated-test-id".into(),
                    is_simulated: false,
                    created_at: now,
                    room_id: None,
                    room: None,
                    driver_id: Some("counting_test".into()),
                    driver_config: Some(serde_json::json!({"device":"mock"})),
                },
            );
            inner.commands.insert(
                "queued-physical-command".into(),
                make_command("queued-physical-command", "physical-queue-item"),
            );
            inner.commands.insert(
                "queued-integrated-command".into(),
                make_command("queued-integrated-command", "integrated-queue-item"),
            );
            inner.commands.insert(
                "queued-orphan-command".into(),
                make_command("queued-orphan-command", "missing-enrollment"),
            );
            persisted_state.persist(&inner).await.unwrap();
        }

        let driver_calls = Arc::new(AtomicUsize::new(0));
        let ble_calls = Arc::new(AtomicUsize::new(0));
        let selection = crate::startup_config::StartupSelection {
            mode: ApplicationMode::Standard,
            demo_template: DemoScenarioTemplate::built_in(),
            status: StartupConfigStatus {
                source: crate::startup_config::StartupSource::MountedFile,
                revision: Some("hardware-off-test".into()),
                sha256: Some("a".repeat(64)),
                template_status: crate::startup_config::TemplateStatus::BuiltInDefault,
                legacy_demo_override: false,
            },
        };
        let state = AppState::from_startup_selection(AppStartupInputs {
            selection: Some(selection),
            legacy_demo_override: false,
            hardware_disabled: true,
            data_directory: Some(directory.path().to_path_buf()),
            explicit_history_path: None,
            settings_environment: HashMap::new(),
            driver: Some(Arc::new(CountingDriver(driver_calls.clone()))),
            ble_adapter: Some(Arc::new(CountingBleAdapter(ble_calls.clone()))),
        })
        .await
        .unwrap();
        assert!(!state.demo_mode);
        assert!(state.data_path.is_some());
        assert!(state.settings_path.is_some());
        assert!(state.admin_auth.lock().await.setup_code().is_some());
        assert!(!state.ble_enabled);

        state
            .refresh_integration_observations(Some("integrated-queue-item"), true)
            .await;
        let app = router(state.clone());
        let (status, _, _) = call_json(
            &app,
            axum::http::Method::GET,
            "/api/control/v1/devices/physical-queue-item/motor-settings",
            &[],
            None,
        )
        .await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        let enrollment_response = enroll_integrated_device(
            state.clone(),
            EnrollmentRequest {
                observed_device_id: String::new(),
                label: "Rejected LAN blind".into(),
                room: None,
                room_id: None,
                driver_id: Some("counting_test".into()),
                driver_config: Some(serde_json::json!({"device":"mock"})),
            },
            "Rejected LAN blind".into(),
            None,
            None,
        )
        .await;
        assert_eq!(enrollment_response.status(), StatusCode::FORBIDDEN);

        state.spawn_background_tasks();
        tokio::time::sleep(StdDuration::from_millis(50)).await;
        state.background_cancel.send_replace(true);
        assert_eq!(driver_calls.load(Ordering::Relaxed), 0);
        assert_eq!(ble_calls.load(Ordering::Relaxed), 0);

        let inner = state.inner.lock().await;
        for id in [
            "queued-physical-command",
            "queued-integrated-command",
            "queued-orphan-command",
        ] {
            let command = &inner.commands[id];
            assert_eq!(command.status, CommandStatus::Cancelled, "{id}");
            assert_eq!(command.error_code.as_deref(), Some("hardware_disabled"));
            assert_eq!(command.write_state, WriteState::NotSent);
        }
        assert!(state.command_controls.lock().await.is_empty());
        assert!(state.data_path.is_some());
        assert!(state.settings_path.is_some());
        let persisted: Value = serde_json::from_slice(&fs::read(&state_path).unwrap()).unwrap();
        assert_eq!(
            persisted["commands"]["queued-physical-command"]["status"],
            "cancelled"
        );
        assert_eq!(
            persisted["commands"]["queued-integrated-command"]["status"],
            "cancelled"
        );
        assert_eq!(
            persisted["commands"]["queued-orphan-command"]["status"],
            "cancelled"
        );
        assert_eq!(
            persisted["commands"]["queued-physical-command"]["error_code"],
            "hardware_disabled"
        );
    }

    #[tokio::test]
    async fn configured_demo_template_is_cloned_for_each_session_and_used_by_reset() {
        let mut template = DemoScenarioTemplate::built_in();
        let (legacy_device, _) = demo_template_device(&template.devices[0], Utc::now());
        assert_eq!(legacy_device.rssi_dbm, -84);
        template.scenario_id = "qa-household".into();
        template.devices[0].name = "QA Living Room Window".into();
        template.devices[0].position_closed_percent = 20;
        template.devices[0].simulator_profile = Some(SimulatorProfile {
            scenario: SimulatorScenario::TelemetryPaused,
            wireless_profile: WirelessProfile::Standard,
            battery_state: BatteryState::ObservedSample,
            battery_percent_estimate: 42,
            travel_rate_percent_per_second: 3,
        });
        template.devices[1].simulator_profile = Some(SimulatorProfile {
            wireless_profile: WirelessProfile::AgentlabRealistic,
            battery_percent_estimate: 76,
            travel_rate_percent_per_second: 5,
            ..SimulatorProfile::default()
        });
        template.rooms[0].name = "QA Living Room".into();
        template.validate().unwrap();
        let mut service = AppState::new();
        service.demo_template = template.clone();
        service.demo_mode = true;
        service.demo_sessions = Some(Arc::new(Mutex::new(DemoSessionStore::default())));
        let first = service.new_demo_session_state();
        let second = service.new_demo_session_state();

        {
            let first_inner = first.inner.lock().await;
            let second_inner = second.inner.lock().await;
            assert_eq!(
                first_inner.simulator.advertised_name,
                "QA Living Room Window"
            );
            assert_eq!(
                first_inner
                    .simulator
                    .position
                    .as_ref()
                    .unwrap()
                    .current_closed_percent,
                20
            );
            assert_eq!(first_inner.rooms.list()[0].name, "QA Living Room");
            assert_eq!(
                first_inner.simulator_config.wireless_profile,
                WirelessProfile::Standard
            );
            assert!(first_inner.simulator_config.telemetry_paused);
            assert_eq!(first_inner.simulator.rssi_dbm, -60);
            assert_eq!(
                first_inner.simulator_config.travel_rate_percent_per_second,
                3
            );
            assert_eq!(
                first_inner.simulator_config.motor.current_closed_percent(),
                20
            );
            assert_eq!(
                first_inner.simulator_config.motor.target_closed_percent(),
                20
            );
            assert_eq!(first_inner.simulator.battery.percent_estimate, Some(42));
            assert_eq!(
                second_inner
                    .simulator
                    .position
                    .as_ref()
                    .unwrap()
                    .current_closed_percent,
                20
            );
            assert_eq!(
                second_inner.simulator_config.wireless_profile,
                WirelessProfile::Standard
            );
            assert_eq!(
                second_inner
                    .simulator_two_config
                    .as_ref()
                    .unwrap()
                    .wireless_profile,
                WirelessProfile::AgentlabRealistic
            );
            assert_eq!(
                second_inner
                    .simulator_two_config
                    .as_ref()
                    .unwrap()
                    .travel_rate_percent_per_second,
                5
            );
            assert_eq!(
                second_inner
                    .simulator_two
                    .as_ref()
                    .unwrap()
                    .battery
                    .percent_estimate,
                Some(76)
            );
        }
        {
            let mut first_inner = first.inner.lock().await;
            set_simulator_position(&mut first_inner.simulator, 0, 0, Utc::now());
            first_inner.simulator_config.motor.reset(0, 0, Utc::now());
            first_inner
                .simulator_config
                .set_travel_rate_percent_per_second(9, Utc::now());
        }
        assert_eq!(
            second
                .inner
                .lock()
                .await
                .simulator
                .position
                .as_ref()
                .unwrap()
                .current_closed_percent,
            20
        );
        assert_eq!(
            second
                .inner
                .lock()
                .await
                .simulator_config
                .travel_rate_percent_per_second,
            3
        );
        assert_eq!(
            second
                .inner
                .lock()
                .await
                .simulator_config
                .motor
                .current_closed_percent(),
            20
        );

        let response = reset_demo(RequestState(first.clone())).await;
        assert_eq!(response.status(), StatusCode::OK);
        let first_inner = first.inner.lock().await;
        assert_eq!(
            first_inner
                .simulator
                .position
                .as_ref()
                .unwrap()
                .current_closed_percent,
            20
        );
        assert_eq!(
            first_inner.simulator.advertised_name,
            "QA Living Room Window"
        );
        assert_eq!(first_inner.rooms.list()[0].name, "QA Living Room");
        assert_eq!(first_inner.enrollments.len(), DEMO_SIMULATOR_IDS.len());
        assert_eq!(
            first_inner.simulator_config.wireless_profile,
            WirelessProfile::Standard
        );
        assert!(first_inner.simulator_config.telemetry_paused);
        assert_eq!(
            first_inner.simulator_config.travel_rate_percent_per_second,
            3
        );
        assert_eq!(
            first_inner.simulator_config.motor.current_closed_percent(),
            20
        );
        assert_eq!(
            first_inner.simulator_config.motor.target_closed_percent(),
            20
        );
        assert_eq!(first_inner.simulator.battery.percent_estimate, Some(42));
        assert_eq!(
            first_inner
                .simulator_two_config
                .as_ref()
                .unwrap()
                .wireless_profile,
            WirelessProfile::AgentlabRealistic
        );
        assert_eq!(
            first_inner
                .simulator_two_config
                .as_ref()
                .unwrap()
                .travel_rate_percent_per_second,
            5
        );
    }

    #[test]
    fn config_secret_guard_allows_identifiers_and_rejects_secret_values() {
        assert!(!config_contains_secret_material(&serde_json::json!({
            "component_id": 0,
            "token_id": "shelly-token-id",
            "api_key_ref": "vault://shelly/api-key"
        })));
        assert!(config_contains_secret_material(&serde_json::json!({
            "access_token": "actual-secret"
        })));
    }

    #[tokio::test]
    async fn failed_integration_poll_marks_the_last_observation_stale() {
        let state = AppState::new().with_blind_driver(Arc::new(UnavailableDriver));
        let id = "integration-failure-test";
        let enrollment = Enrollment {
            id: id.into(),
            label: "Test blind".into(),
            advertised_name: "Test blind".into(),
            logical_id: "unavailable_test:device".into(),
            is_simulated: false,
            created_at: Utc::now(),
            room: None,
            room_id: None,
            driver_id: Some("unavailable_test".into()),
            driver_config: Some(serde_json::json!({})),
        };
        {
            let mut inner = state.inner.lock().await;
            inner.enrollments.insert(id.into(), enrollment.clone());
            inner.integration_observations.insert(
                id.into(),
                IntegrationObservation {
                    state: BlindObservation {
                        current_closed_percent: Some(50),
                        target_closed_percent: Some(50),
                        motion: BlindMotion::AtTarget,
                        position_control: true,
                    },
                    observed_at: Utc::now(),
                    poll_failed: false,
                },
            );
        }

        state.refresh_integration_observations(Some(id), true).await;

        let inner = state.inner.lock().await;
        assert_eq!(managed_device(&inner, enrollment).availability, "stale");
    }

    #[tokio::test]
    async fn lan_enrollment_limit_is_checked_before_the_network_probe() {
        let probes = Arc::new(AtomicUsize::new(0));
        let state = AppState::new().with_blind_driver(Arc::new(CountingDriver(probes.clone())));
        {
            let mut inner = state.inner.lock().await;
            for index in 0..MAX_LAN_INTEGRATION_ENROLLMENTS {
                let id = format!("integration-limit-{index}");
                inner.enrollments.insert(
                    id.clone(),
                    Enrollment {
                        id,
                        label: "Existing blind".into(),
                        advertised_name: "Existing blind".into(),
                        logical_id: format!("counting_test:{index}"),
                        is_simulated: false,
                        created_at: Utc::now(),
                        room: None,
                        room_id: None,
                        driver_id: Some("counting_test".into()),
                        driver_config: Some(serde_json::json!({"device": index})),
                    },
                );
            }
        }

        let response = enroll_integrated_device(
            state,
            EnrollmentRequest {
                observed_device_id: String::new(),
                label: "New blind".into(),
                room: None,
                room_id: None,
                driver_id: Some("counting_test".into()),
                driver_config: Some(serde_json::json!({"device": "new"})),
            },
            "New blind".into(),
            None,
            None,
        )
        .await;

        assert_eq!(response.status(), StatusCode::CONFLICT);
        assert_eq!(probes.load(Ordering::Relaxed), 0);
    }

    #[tokio::test]
    async fn lan_enrollment_probes_are_bounded_and_do_not_queue() {
        let validations = Arc::new(AtomicUsize::new(0));
        let observations = Arc::new(AtomicUsize::new(0));
        let state = AppState::new().with_blind_driver(Arc::new(SemaphoreTestDriver {
            validations: validations.clone(),
            observations: observations.clone(),
        }));
        let permits = (0..MAX_CONCURRENT_LAN_ENROLLMENT_PROBES)
            .map(|_| {
                state
                    .integration_enrollment_probes
                    .clone()
                    .try_acquire_owned()
                    .unwrap()
            })
            .collect::<Vec<_>>();

        let response = enroll_integrated_device(
            state,
            EnrollmentRequest {
                observed_device_id: String::new(),
                label: "New blind".into(),
                room: None,
                room_id: None,
                driver_id: Some("counting_test".into()),
                driver_config: Some(serde_json::json!({"device": "new"})),
            },
            "New blind".into(),
            None,
            None,
        )
        .await;

        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(validations.load(Ordering::Relaxed), 1);
        assert_eq!(observations.load(Ordering::Relaxed), 0);
        drop(permits);
    }

    #[tokio::test]
    async fn removal_clears_poll_cache_when_state_persistence_fails() {
        let directory = tempfile::tempdir().unwrap();
        let blocked_parent = directory.path().join("not-a-directory");
        std::fs::write(&blocked_parent, "block").unwrap();
        let data_path = blocked_parent.join("state.json");
        let state = AppState::configured(true, None, Some(data_path));
        let id = "integration-removal-test";
        {
            let mut inner = state.inner.lock().await;
            inner.enrollments.insert(
                id.into(),
                Enrollment {
                    id: id.into(),
                    label: "Test blind".into(),
                    advertised_name: "Test blind".into(),
                    logical_id: "shelly_cover:test".into(),
                    is_simulated: false,
                    created_at: Utc::now(),
                    room: None,
                    room_id: None,
                    driver_id: Some("shelly_cover".into()),
                    driver_config: Some(serde_json::json!({})),
                },
            );
        }
        state
            .integration_poll_attempts
            .lock()
            .await
            .insert(id.into(), Instant::now());

        let response = remove_enrollment(RequestState(state.clone()), RoutePath(id.into())).await;

        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert!(
            !state
                .integration_poll_attempts
                .lock()
                .await
                .contains_key(id)
        );
    }

    #[test]
    fn secure_cookie_flag_uses_forwarded_transport_not_origin_scheme() {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::ORIGIN,
            HeaderValue::from_static("https://somaris.test"),
        );
        headers.insert("x-forwarded-proto", HeaderValue::from_static("http"));
        assert!(!request_is_secure(&headers));

        headers.insert("x-forwarded-proto", HeaderValue::from_static("https"));
        assert!(request_is_secure(&headers));

        headers.remove("x-forwarded-proto");
        assert!(!request_is_secure(&headers));
    }

    #[tokio::test]
    async fn expired_demo_session_signals_its_simulator_task_to_stop() {
        let service = AppState::demo();
        let session = service.new_demo_session_state();
        let mut cancellation = session.background_cancel.subscribe();
        session.spawn_background_tasks();

        let mut store = DemoSessionStore::default();
        store.sessions.insert(
            "expired".into(),
            DemoSession {
                state: session,
                last_activity: Instant::now()
                    - DEMO_SESSION_IDLE_TIMEOUT
                    - StdDuration::from_secs(1),
            },
        );
        prune_expired_demo_sessions(&mut store, Instant::now());

        assert!(store.sessions.is_empty());
        tokio::time::timeout(StdDuration::from_secs(1), cancellation.changed())
            .await
            .expect("expired session cancellation should be delivered")
            .expect("cancellation sender remains alive through the task");
        assert!(*cancellation.borrow_and_update());
    }

    #[tokio::test(start_paused = true)]
    async fn demo_background_ticker_prunes_expired_sessions() {
        let service = AppState::demo();
        let session = service.new_demo_session_state();
        let sessions = service.demo_sessions.as_ref().unwrap().clone();
        sessions.lock().await.sessions.insert(
            "expired".into(),
            DemoSession {
                state: session,
                last_activity: Instant::now()
                    - DEMO_SESSION_IDLE_TIMEOUT
                    - StdDuration::from_secs(1),
            },
        );

        service.spawn_background_tasks();
        for _ in 0..=61 {
            tokio::time::advance(StdDuration::from_secs(1)).await;
            tokio::task::yield_now().await;
            if sessions.lock().await.sessions.is_empty() {
                break;
            }
        }

        assert!(sessions.lock().await.sessions.is_empty());
    }

    fn history_sample(
        cursor: u64,
        seconds_ago: i64,
        current: u8,
        target: u8,
    ) -> HistoryObservation {
        HistoryObservation {
            cursor,
            device_id: "blind-one".into(),
            logical_id: Some("blind-one".into()),
            observed_at: Utc::now() - ChronoDuration::seconds(seconds_ago),
            rssi_dbm: -55,
            position_status: PositionStatus::Observed,
            position: Some(HistoryPosition {
                current_closed_percent: current,
                target_closed_percent: target,
            }),
        }
    }

    #[test]
    fn agentlab_simulator_delays_are_repeatable_and_vary_with_command_id() {
        let sample = |command_id| {
            simulator_transport_delays(WirelessProfile::AgentlabRealistic, command_id, 0, 0)
        };
        let first = sample("command-1");
        assert!((1_440..=5_240).contains(&first.0));
        assert!((109..=699).contains(&first.1));
        assert_eq!(first, sample("command-1"));

        let mut samples = HashSet::new();
        for index in 0..32 {
            let command_id = format!("command-{index}");
            samples.insert(simulator_transport_delays(
                WirelessProfile::AgentlabRealistic,
                &command_id,
                0,
                0,
            ));
        }
        assert!(samples.len() > 1, "the profile should vary by command ID");
    }

    #[test]
    fn retry_backoff_is_stable_jittered_and_grows_with_failure_history() {
        let first = retry_backoff("command-1", 1, 0, None);
        assert_eq!(first, retry_backoff("command-1", 1, 0, None));
        let later = retry_backoff("command-1", 1, 2, None);
        assert!(later >= first);
        assert!(first >= StdDuration::from_millis(125));
        assert!(later <= StdDuration::from_millis(1_000));
        assert_eq!(cooldown_duration_seconds(3), None);
        assert_eq!(cooldown_duration_seconds(4), Some(15));
        assert_eq!(cooldown_duration_seconds(20), Some(120));
    }

    #[test]
    fn local_abort_reconnect_backoff_is_longer_and_still_bounded() {
        let generic = retry_backoff("command-1", 1, 0, None);
        let local_abort = retry_backoff(
            "command-1",
            1,
            0,
            Some(BleFailureCause::ConnectionAbortedByLocal),
        );
        assert!(local_abort > generic);
        assert!(local_abort >= StdDuration::from_millis(375));
        // The inclusive jitter formula can produce the configured 750 ms ceiling.
        assert!(local_abort <= StdDuration::from_millis(750));
        assert_eq!(
            local_abort,
            retry_backoff(
                "command-1",
                1,
                0,
                Some(BleFailureCause::ConnectionAbortedByLocal)
            )
        );
    }

    #[test]
    fn local_connection_aborts_take_a_short_reconnect_path_but_timeouts_refresh_scan() {
        let local_abort = BleFailure {
            stage: BleFailureStage::DeviceConnection,
            cause: Some(BleFailureCause::ConnectionAbortedByLocal),
            retryable_before_write: true,
            write_may_have_been_sent: false,
            outcome_unknown: false,
        };
        let timeout = BleFailure {
            cause: Some(BleFailureCause::ConnectionTimeout),
            ..local_abort.clone()
        };
        let service_resolution = BleFailure {
            stage: BleFailureStage::ServiceResolution,
            cause: None,
            ..local_abort.clone()
        };

        assert_eq!(
            retry_recovery_policy(&local_abort),
            RetryRecoveryPolicy::QuickReconnect
        );
        assert_eq!(
            retry_recovery_policy(&timeout),
            RetryRecoveryPolicy::RefreshScan
        );
        assert_eq!(
            retry_recovery_policy(&service_resolution),
            RetryRecoveryPolicy::RefreshScan
        );
    }

    #[test]
    fn physical_service_actions_reject_missing_or_out_of_range_parameters() {
        assert_eq!(
            physical_service_action(Action::SetPosition, None, None),
            Err(CommandPayloadError::MissingPositionTarget)
        );
        assert_eq!(
            physical_service_action(Action::SetPosition, Some(101), None),
            Err(CommandPayloadError::InvalidPositionTarget)
        );
        assert_eq!(
            physical_service_action(Action::SetMotorSpeed, None, None),
            Err(CommandPayloadError::MissingMotorSpeed)
        );
        assert_eq!(
            physical_service_action(Action::SetMotorSpeed, None, Some(101)),
            Err(CommandPayloadError::InvalidMotorSpeed)
        );
        assert_eq!(
            physical_service_action(Action::SetPosition, Some(50), None),
            Ok(ServiceAction::SetTargetClosedPercent(50))
        );
        assert_eq!(
            physical_service_action(Action::SetMotorSpeed, None, Some(37)),
            Ok(ServiceAction::SetMotorSpeedPercent(37))
        );
    }

    #[tokio::test]
    async fn missing_physical_command_parameters_fail_without_recording_a_write() {
        let state = AppState::new();
        let mut command = make_command(
            "managed-1",
            Action::SetPosition,
            state.queue_config_snapshot().queue_wait_timeout_seconds,
        );
        command.status = CommandStatus::Connecting;
        command.started_at = Some(Utc::now());
        let command_id = command.id.clone();
        state
            .inner
            .lock()
            .await
            .commands
            .insert(command_id.clone(), command);

        complete_command_validation_failure(
            &state,
            &command_id,
            CommandPayloadError::MissingPositionTarget,
        )
        .await;

        let inner = state.inner.lock().await;
        let command = inner.commands.get(&command_id).unwrap();
        assert_eq!(command.status, CommandStatus::ConnectionFailed);
        assert_eq!(command.write_state, WriteState::NotSent);
        assert!(!command.retryable);
        assert_eq!(
            command.error_code.as_deref(),
            Some("missing_position_target")
        );
        assert_eq!(command.failure_stage.as_deref(), Some("command_validation"));
        assert!(command.completed_at.is_some());
        assert_eq!(
            gatt_readiness(&inner, "managed-1").transport_evidence,
            "no_recent_write"
        );
    }

    #[tokio::test]
    async fn simulator_enrollment_is_limited_to_two_without_blocking_physical_blinds() {
        let state = AppState::new();
        let third_name = "Somaris Simulator 3";
        {
            let mut inner = state.inner.lock().await;
            let mut third = make_simulated_device("simulator-3", third_name, Utc::now());
            third.adapter_device_id = "simulator://simulator-3".into();
            inner.devices.insert(third.adapter_device_id.clone(), third);

            let mut physical = make_simulated_device("physical-1", "Physical Blind", Utc::now());
            physical.logical_id = Some(logical_id_for_name("Physical Blind", "soma"));
            physical.adapter_device_id = "physical-peripheral-1".into();
            physical.source = Source::BleAdvertisement;
            physical.is_simulated = false;
            inner
                .devices
                .insert(physical.adapter_device_id.clone(), physical);
        }

        for (id, label) in [
            (SIMULATOR_ID, "Simulator 1"),
            (SECOND_SIMULATOR_ID, "Simulator 2"),
        ] {
            let response = enroll_device(
                RequestState(state.clone()),
                Ok(Json(EnrollmentRequest {
                    observed_device_id: id.into(),
                    label: label.into(),
                    room: None,
                    room_id: None,
                    driver_id: None,
                    driver_config: None,
                })),
            )
            .await;
            assert_eq!(response.status(), StatusCode::CREATED);
        }

        let rejected = enroll_device(
            RequestState(state.clone()),
            Ok(Json(EnrollmentRequest {
                observed_device_id: "simulator-3".into(),
                label: third_name.into(),
                room: None,
                room_id: None,
                driver_id: None,
                driver_config: None,
            })),
        )
        .await;
        assert_eq!(rejected.status(), StatusCode::CONFLICT);
        let bytes = axum::body::to_bytes(rejected.into_body(), usize::MAX)
            .await
            .unwrap();
        let error: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(error["error"]["code"], "simulator_limit_reached");

        let physical = enroll_device(
            RequestState(state.clone()),
            Ok(Json(EnrollmentRequest {
                observed_device_id: "physical-1".into(),
                label: "Physical Blind".into(),
                room: None,
                room_id: None,
                driver_id: None,
                driver_config: None,
            })),
        )
        .await;
        assert_eq!(physical.status(), StatusCode::CREATED);

        let inner = state.inner.lock().await;
        assert_eq!(
            inner
                .enrollments
                .values()
                .filter(|enrollment| enrollment.is_simulated)
                .count(),
            2
        );
        assert_eq!(inner.enrollments.len(), 3);
        let removable_simulator_id = inner
            .enrollments
            .values()
            .find(|enrollment| {
                enrollment.is_simulated
                    && enrollment.logical_id == logical_id_for_name(SIMULATOR_NAME, "simulator")
            })
            .unwrap()
            .id
            .clone();
        drop(inner);

        let removed = remove_enrollment(
            RequestState(state.clone()),
            RoutePath(removable_simulator_id),
        )
        .await;
        assert_eq!(removed.status(), StatusCode::NO_CONTENT);

        let replacement = enroll_device(
            RequestState(state.clone()),
            Ok(Json(EnrollmentRequest {
                observed_device_id: "simulator-3".into(),
                label: third_name.into(),
                room: None,
                room_id: None,
                driver_id: None,
                driver_config: None,
            })),
        )
        .await;
        assert_eq!(replacement.status(), StatusCode::CREATED);
        let inner = state.inner.lock().await;
        assert_eq!(
            inner
                .enrollments
                .values()
                .filter(|enrollment| enrollment.is_simulated)
                .count(),
            2
        );
        assert_eq!(inner.enrollments.len(), 3);
    }

    #[test]
    fn movement_cooldown_errors_include_retry_after() {
        let response = ApiFailure::new(
            StatusCode::TOO_MANY_REQUESTS,
            "device_cooldown",
            "Try again later.",
        )
        .with_retry_after(15)
        .into_response();
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(response.headers()[header::RETRY_AFTER], "15");
    }

    #[test]
    fn motion_feedback_learns_rate_and_reports_progress_and_stall_separately() {
        let now = Utc::now();
        let moving = [
            history_sample(1, 10, 10, 100),
            history_sample(2, 8, 20, 100),
        ];
        let moving_refs: Vec<_> = moving.iter().collect();
        let progress = motion_feedback_from_samples(20, 100, &moving_refs, now);
        assert_eq!(progress.status, MotionFeedbackStatus::ProgressObserved);
        assert_eq!(progress.estimated_travel_rate_percent_per_second, Some(5.0));

        let stationary = [
            history_sample(3, 50, 35, 100),
            history_sample(4, 40, 35, 100),
            history_sample(5, 30, 35, 100),
        ];
        let stationary_refs: Vec<_> = stationary.iter().collect();
        let stalled = motion_feedback_from_samples(35, 100, &stationary_refs, now);
        assert_eq!(stalled.status, MotionFeedbackStatus::Stalled);

        let reached = motion_feedback_from_samples(100, 100, &stationary_refs, now);
        assert_eq!(reached.status, MotionFeedbackStatus::TargetReached);
    }

    #[tokio::test]
    async fn stale_position_feedback_is_unavailable_instead_of_reported_as_stalled() {
        let state = AppState::new();
        let mut device = make_simulated_device("blind-one", "Blind One", Utc::now());
        let observed_at = Utc::now() - ChronoDuration::seconds(20);
        device.position = Some(position_value(
            40,
            100,
            observed_at,
            Source::BleAdvertisement,
        ));
        device.movement_status = MovementStatus::Closing;
        let inner = state.inner.lock().await;
        let feedback = motion_feedback(&inner, &device).unwrap();
        assert_eq!(feedback.status, MotionFeedbackStatus::Unavailable);
    }

    #[tokio::test]
    async fn persisted_single_simulator_state_keeps_primary_and_adds_second() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.json");
        let state = AppState::new();
        let old_name = "Hallway Blinds0";
        let old_logical_id = logical_id_for_name(old_name, "simulator");
        {
            let mut inner = state.inner.lock().await;
            retarget_simulated_device(&mut inner.simulator, SIMULATOR_ID, old_name);
            inner.simulator.position = Some(position_value(42, 42, Utc::now(), Source::Simulator));
            inner.simulator_config.scenario = SimulatorScenario::TelemetryPaused;
            inner.simulator_config.telemetry_paused = true;
            let old_snapshot = device_snapshot(&inner.simulator);
            assert!(record_history_for_device(&mut inner, &old_snapshot));
            inner.enrollments.insert(
                "existing-simulator-enrollment".into(),
                Enrollment {
                    id: "existing-simulator-enrollment".into(),
                    label: "My simulator".into(),
                    advertised_name: old_name.into(),
                    logical_id: old_logical_id,
                    is_simulated: true,
                    created_at: Utc::now(),
                    room: None,
                    room_id: None,
                    driver_id: None,
                    driver_config: None,
                },
            );
            let mut persisted = serde_json::to_value(&*inner).unwrap();
            let object = persisted.as_object_mut().unwrap();
            // Preserve the history field found in state files written before it
            // moved to its separate telemetry journal.
            object.insert(
                "history".into(),
                serde_json::to_value(&inner.history).unwrap(),
            );
            object.remove("simulator_two");
            object.remove("simulator_two_config");
            std::fs::write(&path, serde_json::to_vec(&persisted).unwrap()).unwrap();
        }

        let restored = state_from_data_path(&path).await;
        let inner = restored.inner.lock().await;
        assert_eq!(inner.simulator.advertised_name, SIMULATOR_NAME);
        assert_eq!(
            inner
                .simulator
                .position
                .as_ref()
                .unwrap()
                .current_closed_percent,
            42
        );
        assert_eq!(
            inner.simulator_config.scenario,
            SimulatorScenario::TelemetryPaused
        );
        assert_eq!(
            inner.history[0].logical_id.as_deref(),
            Some(logical_id_for_name(SIMULATOR_NAME, "simulator").as_str())
        );
        let second = inner.simulator_two.as_ref().unwrap();
        assert_eq!(second.id, SECOND_SIMULATOR_ID);
        assert_eq!(second.advertised_name, SECOND_SIMULATOR_NAME);
        assert_eq!(
            second.position.as_ref().unwrap().current_closed_percent,
            100
        );
        let enrollment = inner
            .enrollments
            .get("existing-simulator-enrollment")
            .unwrap()
            .clone();
        assert_eq!(enrollment.advertised_name, SIMULATOR_NAME);
        assert_eq!(
            enrollment.logical_id,
            logical_id_for_name(SIMULATOR_NAME, "simulator")
        );
        assert_eq!(managed_device(&inner, enrollment).availability, "ready");
    }

    #[tokio::test]
    async fn managed_device_freshness_uses_the_supplied_snapshot_time() {
        let state = AppState::new();
        let now = Utc::now();
        let mut inner = state.inner.lock().await;
        inner.simulator.last_seen_at = now - ChronoDuration::seconds(60);
        inner.simulator.freshness = Freshness::Fresh;
        let enrollment = Enrollment {
            id: "boundary-enrollment".into(),
            label: "Boundary blind".into(),
            advertised_name: SIMULATOR_NAME.into(),
            logical_id: inner.simulator.logical_id.clone().unwrap(),
            is_simulated: true,
            created_at: now,
            room_id: None,
            room: None,
            driver_id: None,
            driver_config: None,
        };

        let at_boundary = managed_device_at(&inner, enrollment.clone(), now);
        assert_eq!(at_boundary.availability, "ready");
        assert_eq!(at_boundary.advertisement_age_ms, Some(60_000));

        let after_boundary =
            managed_device_at(&inner, enrollment, now + ChronoDuration::milliseconds(1));
        assert_eq!(after_boundary.availability, "stale");
        assert_eq!(after_boundary.advertisement_age_ms, Some(60_001));
    }

    #[tokio::test]
    async fn durable_state_snapshot_does_not_include_volatile_history() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.json");
        let state = AppState::configured(true, None, Some(path.clone()));
        let history_path = path.with_extension("history.jsonl");
        let history;
        {
            let mut inner = state.inner.lock().await;
            inner.history.push_back(history_sample(1, 0, 50, 100));
            inner.next_cursor = 2;
            history = inner.history.iter().cloned().collect::<Vec<_>>();
            state
                .persist_history(&history, state.history_revision.load(Ordering::Acquire))
                .await
                .unwrap();
            state.persist(&inner).await.unwrap();
        }

        let persisted: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(
            !persisted.as_object().unwrap().contains_key("history"),
            "high-churn telemetry must not be copied into every durable state snapshot"
        );
        assert_eq!(
            persisted["simulator_config"]["motor"]["clock_initialized"], true,
            "durable simulator snapshots retain motor state without embedding telemetry history"
        );
        assert_eq!(
            persisted["simulator_config"]["motor"]["current_closed_percent"],
            100
        );
        assert_eq!(read_history(&history_path).unwrap().len(), 1);

        let restored = AppState::configured(true, None, Some(path.clone()));
        restored.load_history_file().await.unwrap();
        restored.load_durable_state().await.unwrap();
        assert_eq!(restored.inner.lock().await.history.len(), 1);
    }

    #[tokio::test]
    async fn legacy_simulator_motor_is_migrated_while_disabled_then_resumes_without_offline_time() {
        let directory = tempfile::tempdir().unwrap();
        let state_path = directory.path().join("state.json");
        let seed = AppState::configured(true, None, Some(state_path.clone()));
        {
            let mut inner = seed.inner.lock().await;
            let observed_at = Utc::now() - ChronoDuration::minutes(10);
            set_simulator_position(&mut inner.simulator, 42, 0, observed_at);
            inner.simulator_config.travel_rate_percent_per_second = 4;
            let mut legacy = serde_json::to_value(&*inner).unwrap();
            legacy["simulator_enabled"] = Value::Bool(true);
            legacy["simulator_config"]
                .as_object_mut()
                .unwrap()
                .remove("motor");
            fs::write(&state_path, serde_json::to_vec(&legacy).unwrap()).unwrap();
        }

        let restored = AppState::configured(false, None, Some(state_path.clone()));
        restored.load_durable_state().await.unwrap();
        {
            let mut inner = restored.inner.lock().await;
            assert!(!inner.simulator_enabled);
            assert_eq!(inner.simulator_config.motor.current_closed_percent(), 42);
            assert_eq!(inner.simulator_config.motor.target_closed_percent(), 0);
            assert_eq!(
                inner
                    .simulator_config
                    .motor
                    .travel_rate_percent_per_second(),
                4
            );

            let enabled_at = Utc::now() + ChronoDuration::seconds(30);
            assert!(set_simulator_enabled(&mut inner, true, enabled_at));
            assert_eq!(inner.simulator_config.motor.current_closed_percent(), 42);
            advance_simulators(&mut inner, enabled_at + ChronoDuration::seconds(1));
            assert_eq!(inner.simulator_config.motor.current_closed_percent(), 38);
        }

        let persisted: Value = serde_json::from_slice(&fs::read(&state_path).unwrap()).unwrap();
        assert_eq!(
            persisted["simulator_config"]["motor"]["travel_rate_percent_per_second"],
            4
        );
        assert_eq!(
            persisted["simulator_config"]["motor"]["current_closed_percent"], 42,
            "advancing the in-memory motor does not add a whole-state write every tick"
        );
    }

    #[tokio::test]
    async fn legacy_snapshot_history_is_migrated_to_the_history_sidecar() {
        let directory = tempfile::tempdir().unwrap();
        let state_path = directory.path().join("state.json");
        let history_path = state_path.with_extension("history.jsonl");
        let legacy_state = AppState::configured(true, None, Some(state_path.clone()));
        {
            let mut inner = legacy_state.inner.lock().await;
            inner.history.push_back(history_sample(1, 0, 50, 100));
            inner.next_cursor = 2;
            let mut persisted = serde_json::to_value(&*inner).unwrap();
            persisted.as_object_mut().unwrap().insert(
                "history".into(),
                serde_json::to_value(&inner.history).unwrap(),
            );
            fs::write(&state_path, serde_json::to_vec(&persisted).unwrap()).unwrap();
        }

        let restored = AppState::configured(true, None, Some(state_path));
        restored.load_history_file().await.unwrap();
        restored.load_durable_state().await.unwrap();

        let migrated = read_history(&history_path).unwrap();
        assert_eq!(migrated.len(), 1);
        assert_eq!(migrated[0].cursor, 1);
        assert_eq!(restored.inner.lock().await.history.len(), 1);
    }

    #[tokio::test]
    async fn history_journal_remains_authoritative_over_core_state_snapshot() {
        let directory = tempfile::tempdir().unwrap();
        let history_path = directory.path().join("history.jsonl");
        let state_path = directory.path().join("state.json");
        let core_state = AppState::configured(true, None, Some(state_path.clone()));
        {
            let inner = core_state.inner.lock().await;
            core_state.persist(&inner).await.unwrap();
        }

        let mut legacy_snapshot: Value =
            serde_json::from_slice(&fs::read(&state_path).unwrap()).unwrap();
        let legacy_history = vec![history_sample(2, 0, 10, 100)];
        legacy_snapshot.as_object_mut().unwrap().insert(
            "history".into(),
            serde_json::to_value(legacy_history).unwrap(),
        );
        legacy_snapshot["next_cursor"] = Value::from(3);
        fs::write(&state_path, serde_json::to_vec(&legacy_snapshot).unwrap()).unwrap();

        let record = history_sample(1, 0, 50, 100);
        let mut history_line = serde_json::to_vec(&record).unwrap();
        history_line.push(b'\n');
        append_and_sync(&history_path, &history_line).unwrap();

        let restored = AppState::configured(true, Some(history_path), Some(state_path));
        restored.load_history_file().await.unwrap();
        restored.load_durable_state().await.unwrap();

        let inner = restored.inner.lock().await;
        assert_eq!(inner.history.len(), 1);
        assert_eq!(inner.history[0].cursor, 1);
        assert_eq!(
            inner.history[0]
                .position
                .as_ref()
                .unwrap()
                .current_closed_percent,
            50
        );
    }

    #[test]
    fn battery_retry_schedule_distinguishes_unavailable_from_success() {
        let now = Utc::now();
        let mut battery = simulator_battery_telemetry(BatteryState::Unavailable, 100, now);
        battery.last_attempt_at = None;
        assert!(battery_read_due(&battery, now));
        battery.last_attempt_at = Some(now);
        assert!(!battery_read_due(
            &battery,
            now + ChronoDuration::minutes(4)
        ));
        assert!(battery_read_due(&battery, now + ChronoDuration::minutes(5)));
        battery.status = BatteryStatus::Observed;
        assert!(!battery_read_due(
            &battery,
            now + ChronoDuration::minutes(59)
        ));
        assert!(battery_read_due(&battery, now + ChronoDuration::hours(1)));
        battery.status = BatteryStatus::Unsupported;
        assert!(!battery_read_due(
            &battery,
            now + ChronoDuration::minutes(5)
        ));
    }

    fn observation(peripheral_id: &str, advertised_name: &str) -> BleObservation {
        BleObservation {
            peripheral_id: peripheral_id.to_owned(),
            observed_address: None,
            device_name: Some("S".into()),
            rssi_dbm: -40,
            manufacturer_payload: simulated_manufacturer_payload(advertised_name, 50, 50),
        }
    }

    #[test]
    fn simulator_advertisements_follow_the_device_name_and_position_contract() {
        let payload = simulated_manufacturer_payload("Study Blinds1", 23, 57);
        let decoded = parse_soma_payload(&payload).unwrap();

        assert_eq!(decoded.advertised_name, "Study Blinds1");
        assert_eq!(decoded.current_closed_percent, 23);
        assert_eq!(decoded.target_closed_percent, 57);
    }

    #[test]
    fn simulator_uses_the_configured_travel_rate_for_each_tick() {
        let now = Utc::now();
        let mut device = make_simulated_device(SIMULATOR_ID, SIMULATOR_NAME, now);
        set_simulator_position(&mut device, 100, 89, now);
        let mut config = SimulatorConfig {
            travel_rate_percent_per_second: 3,
            motor: SimulatorMotor::new(100, 89, 3, now),
            ..SimulatorConfig::default()
        };

        advance_simulator(&mut device, &mut config, now + ChronoDuration::seconds(1));

        let position = device
            .position
            .expect("simulator position remains available");
        assert_eq!(position.current_closed_percent, 97);
        assert_eq!(position.target_closed_percent, 89);
    }

    #[test]
    fn simulator_profile_conversion_seeds_the_motor_with_the_profile_rate() {
        let profile = SimulatorProfile {
            travel_rate_percent_per_second: 7,
            ..SimulatorProfile::default()
        };

        let mut config = SimulatorConfig::from(profile);

        assert_eq!(config.travel_rate_percent_per_second, 7);
        assert_eq!(config.motor.travel_rate_percent_per_second(), 7);
        config.set_travel_rate_percent_per_second(
            9,
            DateTime::<Utc>::from_timestamp(1_750_000_000, 0).unwrap(),
        );
        assert_eq!(config.travel_rate_percent_per_second, 9);
        assert_eq!(config.motor.travel_rate_percent_per_second(), 9);
    }

    #[test]
    fn simulator_disabled_startup_migrates_legacy_rate_and_rebases_initialized_motors() {
        let now = DateTime::<Utc>::from_timestamp(1_750_000_000, 0).unwrap();
        let app = AppState::configured(false, None, None);
        let mut inner = app.inner.try_lock().unwrap();
        set_simulator_position(
            &mut inner.simulator,
            42,
            0,
            now - ChronoDuration::minutes(10),
        );
        inner.simulator_config.travel_rate_percent_per_second = 4;
        inner.simulator_config.motor = SimulatorMotor::uninitialized_with_travel_rate(1);

        let secondary = inner.simulator_two.as_mut().unwrap();
        set_simulator_position(secondary, 70, 10, now - ChronoDuration::minutes(20));
        let secondary_config = inner.simulator_two_config.as_mut().unwrap();
        secondary_config.travel_rate_percent_per_second = 3;
        secondary_config.motor = SimulatorMotor::new(70, 10, 3, now - ChronoDuration::minutes(20));

        refresh_simulators_after_start(&mut inner, now);

        assert!(!inner.simulator_enabled);
        assert_eq!(inner.simulator_config.motor.current_closed_percent(), 42);
        assert_eq!(inner.simulator_config.motor.target_closed_percent(), 0);
        assert_eq!(
            inner
                .simulator_config
                .motor
                .travel_rate_percent_per_second(),
            4
        );
        assert_eq!(
            inner.simulator.last_seen_at,
            now - ChronoDuration::minutes(10)
        );
        let secondary_config = inner.simulator_two_config.as_ref().unwrap();
        assert_eq!(secondary_config.motor.current_closed_percent(), 70);
        assert_eq!(secondary_config.motor.target_closed_percent(), 10);
        assert_eq!(secondary_config.motor.travel_rate_percent_per_second(), 3);

        assert!(set_simulator_enabled(
            &mut inner,
            true,
            now + ChronoDuration::seconds(30)
        ));
        assert_eq!(inner.simulator_config.motor.current_closed_percent(), 42);
        assert_eq!(
            inner
                .simulator_two_config
                .as_ref()
                .unwrap()
                .motor
                .current_closed_percent(),
            70
        );

        advance_simulators(&mut inner, now + ChronoDuration::seconds(31));
        assert_eq!(inner.simulator_config.motor.current_closed_percent(), 38);
        assert_eq!(
            inner
                .simulator_two_config
                .as_ref()
                .unwrap()
                .motor
                .current_closed_percent(),
            67
        );
    }

    #[test]
    fn simulator_disable_and_reenable_does_not_replay_the_disabled_gap() {
        let now = DateTime::<Utc>::from_timestamp(1_750_000_000, 0).unwrap();
        let app = AppState::configured(true, None, None);
        let mut inner = app.inner.try_lock().unwrap();
        inner.simulator_config.travel_rate_percent_per_second = 2;
        inner.simulator_config.motor = SimulatorMotor::new(100, 0, 2, now);
        inner
            .simulator_two_config
            .as_mut()
            .unwrap()
            .travel_rate_percent_per_second = 3;
        inner.simulator_two_config.as_mut().unwrap().motor = SimulatorMotor::new(50, 100, 3, now);

        assert!(set_simulator_enabled(
            &mut inner,
            false,
            now + ChronoDuration::seconds(3)
        ));
        assert_eq!(inner.simulator_config.motor.current_closed_percent(), 94);
        assert_eq!(
            inner
                .simulator_two_config
                .as_ref()
                .unwrap()
                .motor
                .current_closed_percent(),
            59
        );

        assert!(set_simulator_enabled(
            &mut inner,
            true,
            now + ChronoDuration::seconds(30)
        ));
        assert_eq!(inner.simulator_config.motor.current_closed_percent(), 94);
        assert_eq!(
            inner
                .simulator_two_config
                .as_ref()
                .unwrap()
                .motor
                .current_closed_percent(),
            59
        );

        advance_simulators(&mut inner, now + ChronoDuration::seconds(31));
        assert_eq!(inner.simulator_config.motor.current_closed_percent(), 92);
        assert_eq!(
            inner
                .simulator_two_config
                .as_ref()
                .unwrap()
                .motor
                .current_closed_percent(),
            62
        );
    }

    #[test]
    fn paused_telemetry_does_not_pause_the_motor_and_resume_publishes_a_fresh_snapshot() {
        let now = Utc::now();
        let mut device = make_simulated_device(SIMULATOR_ID, SIMULATOR_NAME, now);
        let mut config = SimulatorConfig {
            travel_rate_percent_per_second: 5,
            telemetry_paused: true,
            motor: SimulatorMotor::new(100, 0, 5, now),
            ..SimulatorConfig::default()
        };

        advance_simulator(&mut device, &mut config, now + ChronoDuration::seconds(4));
        assert_eq!(config.motor.current_closed_percent(), 80);
        assert_eq!(config.motor.target_closed_percent(), 0);
        assert_eq!(device.last_seen_at, now);
        assert_eq!(
            device.position.as_ref().unwrap().current_closed_percent,
            100
        );
        assert_eq!(device.position.as_ref().unwrap().target_closed_percent, 100);

        config.telemetry_paused = false;
        advance_simulator(&mut device, &mut config, now + ChronoDuration::seconds(5));
        assert_eq!(config.motor.current_closed_percent(), 75);
        assert_eq!(device.last_seen_at, now + ChronoDuration::seconds(5));
        assert_eq!(device.position.as_ref().unwrap().current_closed_percent, 75);
        assert_eq!(device.position.as_ref().unwrap().target_closed_percent, 0);
    }

    #[test]
    fn simulator_numeric_settings_require_finite_integers_within_bounds() {
        assert!(is_bounded_simulator_integer(0.0, 0, 100));
        assert!(is_bounded_simulator_integer(10.0, 1, 10));
        assert!(!is_bounded_simulator_integer(f64::NAN, 0, 100));
        assert!(!is_bounded_simulator_integer(f64::INFINITY, 0, 100));
        assert!(!is_bounded_simulator_integer(42.5, 0, 100));
        assert!(!is_bounded_simulator_integer(11.0, 1, 10));
    }

    async fn fill_registry(state: &AppState) {
        let mut inner = state.inner.lock().await;
        let now = Utc::now();
        for index in 0..MAX_DISCOVERED_DEVICES {
            let key = format!("peripheral-{index}");
            let mut device = make_simulated_device(SIMULATOR_ID, SIMULATOR_NAME, now);
            device.id = format!("device-{index}");
            device.logical_id = Some(format!("soma-{index}"));
            device.adapter_device_id = key.clone();
            device.advertised_name = format!("Blind {index}");
            device.last_seen_at = now - ChronoDuration::milliseconds(index as i64);
            inner.devices.insert(key, device);
        }
    }

    #[tokio::test]
    async fn ble_registry_replaces_the_oldest_unambiguous_device_at_capacity() {
        let state = AppState::new();
        fill_registry(&state).await;

        state
            .store_ble_observation(observation("peripheral-overflow", "Overflow blind"))
            .await;

        let inner = state.inner.lock().await;
        assert_eq!(inner.devices.len(), MAX_DISCOVERED_DEVICES);
        assert!(inner.devices.contains_key("peripheral-overflow"));
        assert!(!inner.devices.contains_key("peripheral-1023"));
    }

    #[tokio::test]
    async fn ble_registry_preserves_stale_enrolled_devices_at_capacity() {
        let state = AppState::new();
        fill_registry(&state).await;
        {
            let mut inner = state.inner.lock().await;
            let stale_enrolled = inner.devices.get_mut("peripheral-1023").unwrap();
            stale_enrolled.last_seen_at = Utc::now() - ChronoDuration::seconds(61);
            stale_enrolled.freshness = Freshness::Stale;
            inner.enrollments.insert(
                "enrollment-1023".into(),
                Enrollment {
                    id: "enrollment-1023".into(),
                    label: "Blind 1023".into(),
                    advertised_name: "Blind 1023".into(),
                    logical_id: "soma-1023".into(),
                    is_simulated: false,
                    created_at: Utc::now(),
                    room: None,
                    room_id: None,
                    driver_id: None,
                    driver_config: None,
                },
            );
        }

        state
            .store_ble_observation(observation("peripheral-overflow", "Overflow blind"))
            .await;

        let inner = state.inner.lock().await;
        assert!(inner.devices.contains_key("peripheral-1023"));
        assert!(inner.devices.contains_key("peripheral-overflow"));
        assert!(!inner.devices.contains_key("peripheral-1022"));
    }

    #[tokio::test]
    async fn ble_registry_rejects_a_new_peripheral_claiming_a_retained_enrolled_identity() {
        let state = AppState::new();
        fill_registry(&state).await;
        let logical_id = logical_id_for_name("Enrolled blind", "soma");
        {
            let mut inner = state.inner.lock().await;
            let existing = inner.devices.get_mut("peripheral-0").unwrap();
            existing.logical_id = Some(logical_id.clone());
            existing.advertised_name = "Enrolled blind".into();
            inner.enrollments.insert(
                "enrollment-0".into(),
                Enrollment {
                    id: "enrollment-0".into(),
                    label: "Enrolled blind".into(),
                    advertised_name: "Enrolled blind".into(),
                    logical_id,
                    is_simulated: false,
                    created_at: Utc::now(),
                    room: None,
                    room_id: None,
                    driver_id: None,
                    driver_config: None,
                },
            );
        }

        state
            .store_ble_observation(observation("peripheral-impersonator", "Enrolled blind"))
            .await;

        let inner = state.inner.lock().await;
        assert_eq!(inner.devices.len(), MAX_DISCOVERED_DEVICES);
        assert!(inner.devices.contains_key("peripheral-0"));
        assert!(!inner.devices.contains_key("peripheral-impersonator"));
    }

    #[tokio::test]
    async fn ble_registry_rebinds_a_stale_enrolled_identity_to_a_new_peripheral_id() {
        let state = AppState::new();
        fill_registry(&state).await;
        let logical_id = logical_id_for_name("Enrolled blind", "soma");
        {
            let mut inner = state.inner.lock().await;
            let existing = inner.devices.get_mut("peripheral-0").unwrap();
            existing.logical_id = Some(logical_id.clone());
            existing.advertised_name = "Enrolled blind".into();
            existing.last_seen_at = Utc::now() - ChronoDuration::seconds(61);
            existing.freshness = Freshness::Stale;
            existing.is_simulated = false;
            existing.source = Source::BleAdvertisement;
            inner.enrollments.insert(
                "enrollment-0".into(),
                Enrollment {
                    id: "enrollment-0".into(),
                    label: "Enrolled blind".into(),
                    advertised_name: "Enrolled blind".into(),
                    logical_id,
                    is_simulated: false,
                    created_at: Utc::now(),
                    room: None,
                    room_id: None,
                    driver_id: None,
                    driver_config: None,
                },
            );
        }

        state
            .store_ble_observation(observation("peripheral-rotated", "Enrolled blind"))
            .await;

        let inner = state.inner.lock().await;
        assert!(!inner.devices.contains_key("peripheral-0"));
        assert!(inner.devices.contains_key("peripheral-rotated"));
        assert_eq!(
            physical_target(&inner, "enrollment-0")
                .unwrap()
                .peripheral_id,
            "peripheral-rotated"
        );
        assert_eq!(
            managed_device(&inner, inner.enrollments["enrollment-0"].clone()).availability,
            "ready"
        );
    }

    #[tokio::test]
    async fn ble_registry_rebinds_stale_enrolled_device_when_every_slot_is_enrolled() {
        let state = AppState::new();
        fill_registry(&state).await;
        let target_name = "Blind 1023";
        let target_logical_id = logical_id_for_name(target_name, "soma");
        {
            let mut inner = state.inner.lock().await;
            for index in 0..MAX_DISCOVERED_DEVICES {
                let key = format!("peripheral-{index}");
                let device = &inner.devices[&key];
                let enrollment = Enrollment {
                    id: format!("enrollment-{index}"),
                    label: device.advertised_name.clone(),
                    advertised_name: device.advertised_name.clone(),
                    logical_id: device.logical_id.clone().unwrap(),
                    is_simulated: false,
                    created_at: Utc::now(),
                    room: None,
                    room_id: None,
                    driver_id: None,
                    driver_config: None,
                };
                inner.enrollments.insert(enrollment.id.clone(), enrollment);
            }
            let target = inner.devices.get_mut("peripheral-1023").unwrap();
            target.logical_id = Some(target_logical_id.clone());
            target.advertised_name = target_name.into();
            target.last_seen_at = Utc::now() - ChronoDuration::seconds(61);
            target.freshness = Freshness::Stale;
            target.is_simulated = false;
            target.source = Source::BleAdvertisement;
            let target_enrollment = inner.enrollments.get_mut("enrollment-1023").unwrap();
            target_enrollment.logical_id = target_logical_id;
            target_enrollment.advertised_name = target_name.into();
        }

        state
            .store_ble_observation(observation("peripheral-rotated", target_name))
            .await;

        let inner = state.inner.lock().await;
        assert_eq!(inner.devices.len(), MAX_DISCOVERED_DEVICES);
        assert!(!inner.devices.contains_key("peripheral-1023"));
        assert!(inner.devices.contains_key("peripheral-rotated"));
        assert_eq!(
            physical_target(&inner, "enrollment-1023")
                .unwrap()
                .peripheral_id,
            "peripheral-rotated"
        );
    }

    #[tokio::test]
    async fn ble_registry_still_refreshes_known_devices_at_capacity() {
        let state = AppState::new();
        fill_registry(&state).await;

        state
            .store_ble_observation(observation("peripheral-0", "Updated blind"))
            .await;

        let inner = state.inner.lock().await;
        assert_eq!(inner.devices.len(), MAX_DISCOVERED_DEVICES);
        assert_eq!(
            inner.devices["peripheral-0"].advertised_name,
            "Updated blind"
        );
        assert_eq!(inner.history.len(), 3);
    }

    #[tokio::test]
    async fn ble_registry_keeps_existing_candidates_when_a_new_device_shares_their_name() {
        let state = AppState::new();
        fill_registry(&state).await;
        let logical_id = logical_id_for_name("Shared name", "soma");
        {
            let mut inner = state.inner.lock().await;
            let existing = inner.devices.get_mut("peripheral-0").unwrap();
            existing.logical_id = Some(logical_id.clone());
            existing.advertised_name = "Shared name".into();
        }

        state
            .store_ble_observation(observation("peripheral-shared", "Shared name"))
            .await;

        let inner = state.inner.lock().await;
        assert!(inner.devices.contains_key("peripheral-0"));
        assert!(inner.devices.contains_key("peripheral-shared"));
        assert_eq!(
            inner
                .devices
                .values()
                .filter(|device| device.logical_id.as_deref() == Some(logical_id.as_str()))
                .count(),
            2
        );
    }

    #[tokio::test]
    async fn ble_registry_drops_an_unenrolled_ambiguous_group_as_a_unit() {
        let state = AppState::new();
        fill_registry(&state).await;
        {
            let mut inner = state.inner.lock().await;
            for device in inner.devices.values_mut() {
                device.logical_id = Some("soma-ambiguous".into());
                device.advertised_name = "Ambiguous".into();
            }
        }

        state
            .store_ble_observation(observation("peripheral-overflow", "Overflow blind"))
            .await;

        let inner = state.inner.lock().await;
        assert_eq!(inner.devices.len(), 1);
        assert!(inner.devices.contains_key("peripheral-overflow"));
        assert!(
            inner
                .devices
                .values()
                .all(|device| device.logical_id.as_deref() != Some("soma-ambiguous"))
        );
    }

    #[tokio::test]
    async fn ble_registry_preserves_enrolled_ambiguous_groups_at_capacity() {
        let state = AppState::new();
        fill_registry(&state).await;
        {
            let mut inner = state.inner.lock().await;
            for device in inner.devices.values_mut() {
                device.logical_id = Some("soma-enrolled-ambiguous".into());
                device.advertised_name = "Enrolled ambiguous".into();
            }
            inner.enrollments.insert(
                "enrollment-ambiguous".into(),
                Enrollment {
                    id: "enrollment-ambiguous".into(),
                    label: "Enrolled ambiguous".into(),
                    advertised_name: "Enrolled ambiguous".into(),
                    logical_id: "soma-enrolled-ambiguous".into(),
                    is_simulated: false,
                    created_at: Utc::now(),
                    room: None,
                    room_id: None,
                    driver_id: None,
                    driver_config: None,
                },
            );
        }

        state
            .store_ble_observation(observation("peripheral-overflow", "Overflow blind"))
            .await;

        let inner = state.inner.lock().await;
        assert_eq!(inner.devices.len(), MAX_DISCOVERED_DEVICES);
        assert!(!inner.devices.contains_key("peripheral-overflow"));
        assert_eq!(
            inner
                .devices
                .values()
                .filter(|device| {
                    device.logical_id.as_deref() == Some("soma-enrolled-ambiguous")
                })
                .count(),
            MAX_DISCOVERED_DEVICES
        );
    }

    #[tokio::test]
    async fn history_pruning_preserves_latest_index_for_retained_device_records() {
        let state = AppState::new();
        let mut inner = state.inner.lock().await;
        let now = Utc::now();
        for cursor in 1..=50_001 {
            let device_id = if cursor == 50_001 {
                "device-1".to_string()
            } else {
                format!("device-{cursor}")
            };
            let record = HistoryObservation {
                cursor,
                device_id,
                logical_id: Some(format!("soma-{cursor}")),
                observed_at: now - ChronoDuration::seconds(cursor as i64),
                rssi_dbm: -40,
                position_status: PositionStatus::Observed,
                position: None,
            };
            inner
                .latest_history_by_device
                .insert(record.device_id.clone(), record.clone());
            inner.history.push_back(record);
        }

        prune_history(&mut inner, 50_000);

        assert_eq!(inner.history.len(), 50_000);
        assert_eq!(inner.history.front().unwrap().cursor, 2);
        assert_eq!(
            inner
                .latest_history_by_device
                .get("device-1")
                .map(|record| record.cursor),
            Some(50_001)
        );
        assert!(
            inner
                .history
                .iter()
                .any(|record| record.device_id == "device-1" && record.cursor == 50_001)
        );
    }

    #[cfg(unix)]
    #[test]
    fn atomic_state_writes_use_private_permissions_and_replace_destination_symlinks() {
        use std::os::unix::fs::MetadataExt;

        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.json");
        let sentinel = directory.path().join("sentinel");
        fs::write(&sentinel, b"keep me private").unwrap();
        std::os::unix::fs::symlink(&sentinel, &path).unwrap();

        atomic_write(&path, b"state").unwrap();

        assert_eq!(fs::read(&sentinel).unwrap(), b"keep me private");
        assert_eq!(fs::read(&path).unwrap(), b"state");
        assert!(fs::symlink_metadata(&path).unwrap().file_type().is_file());
        assert_eq!(
            fs::metadata(&path).unwrap().mode() & 0o777,
            0o600,
            "state file must only be readable and writable by its owner"
        );
    }

    #[test]
    fn file_transaction_rolls_back_a_failing_write_that_already_renamed() {
        let directory = tempfile::tempdir().unwrap();
        let first = directory.path().join("settings.json");
        let second = directory.path().join("state.json");
        fs::write(&first, b"old settings").unwrap();
        let changes = vec![
            (first.clone(), b"new settings".to_vec()),
            (second.clone(), b"new state".to_vec()),
        ];
        let transaction = StagedFileTransaction::prepare(&changes).unwrap();
        assert_eq!(fs::read(&first).unwrap(), b"old settings");
        assert!(!second.exists(), "staging does not commit either file");
        let mut syncs = 0;

        let result = transaction.commit_with(|parent| {
            syncs += 1;
            if syncs == 1 {
                Err(io::Error::other("simulated directory sync failure"))
            } else {
                fs::File::open(parent)?.sync_all()
            }
        });

        assert!(result.is_err());
        assert_eq!(fs::read(&first).unwrap(), b"old settings");
        assert!(!second.exists());
        assert_eq!(syncs, 2, "rollback syncs the restored files");
    }

    #[cfg(unix)]
    #[test]
    fn history_append_tightens_permissions_of_existing_files() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};

        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("history.jsonl");
        fs::write(&path, b"old\n").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();

        append_and_sync(&path, b"new\n").unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"old\nnew\n");
        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o600);
    }

    #[cfg(unix)]
    #[test]
    fn history_read_tightens_permissions_of_existing_files() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};

        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("history.jsonl");
        fs::write(&path, b"").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();

        assert!(read_history(&path).unwrap().is_empty());

        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o600);
    }

    #[cfg(unix)]
    #[test]
    fn private_file_open_does_not_change_directory_permissions() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};

        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.json");
        fs::create_dir(&path).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();

        assert!(open_private_file(&path, false).is_err());

        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o755);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn durable_state_load_does_not_follow_symlink_targets() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.json");
        let sentinel = directory.path().join("sentinel");
        let state = AppState::new();
        let contents = serde_json::to_vec(&*state.inner.lock().await).unwrap();
        fs::write(&sentinel, &contents).unwrap();
        std::os::unix::fs::symlink(&sentinel, &path).unwrap();
        let mut state = state;
        state.data_path = Some(path.clone());

        assert!(state.load_durable_state().await.is_err());

        assert_eq!(fs::read(&sentinel).unwrap(), contents);
        assert!(
            fs::symlink_metadata(&path)
                .unwrap()
                .file_type()
                .is_symlink()
        );
    }

    #[tokio::test]
    async fn recovered_connecting_command_closes_its_attempt_as_outcome_unknown() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.json");
        let state = AppState::configured(true, None, Some(path.clone()));
        let started_at = Utc::now() - ChronoDuration::seconds(5);
        let mut command = make_command("managed-physical", Action::Open, 120);
        command.status = CommandStatus::Connecting;
        command.started_at = Some(started_at);
        command.attempt = 1;
        command.attempts.push(CommandAttempt {
            number: 1,
            phase: "gatt_write".into(),
            started_at,
            completed_at: None,
            duration_ms: None,
            write_state: WriteState::NotSent,
            phase_timings: BleAttemptTimings::default(),
            advertisement_observed_at: None,
            advertisement_age_ms: None,
            advertisement_rssi_dbm: None,
            failure_stage: None,
            failure_cause: None,
            error_code: None,
        });
        let command_id = command.id.clone();
        {
            let mut inner = state.inner.lock().await;
            inner.commands.insert(command_id.clone(), command);
            state.persist(&inner).await.unwrap();
        }

        let recovered = state_from_data_path(&path).await;
        let inner = recovered.inner.lock().await;
        let command = inner.commands.get(&command_id).unwrap();
        assert_eq!(command.status, CommandStatus::OutcomeUnknown);
        assert_eq!(command.write_state, WriteState::PossiblySent);
        assert_eq!(command.attempts[0].phase, "service_recovery");
        assert_eq!(command.attempts[0].write_state, WriteState::PossiblySent);
        assert_eq!(
            command.attempts[0].error_code.as_deref(),
            Some("outcome_unknown")
        );
        assert!(command.attempts[0].duration_ms.is_some());
    }

    #[cfg(unix)]
    #[test]
    fn history_append_does_not_follow_symlink_targets() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("history.jsonl");
        let sentinel = directory.path().join("sentinel");
        fs::write(&sentinel, b"keep me private\n").unwrap();
        std::os::unix::fs::symlink(&sentinel, &path).unwrap();

        assert!(append_and_sync(&path, b"attacker data\n").is_err());

        assert_eq!(fs::read(&sentinel).unwrap(), b"keep me private\n");
    }

    #[cfg(unix)]
    #[test]
    fn history_repair_does_not_follow_symlink_targets() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("history.jsonl");
        let sentinel = directory.path().join("sentinel");
        fs::write(&sentinel, b"preserve this incomplete journal").unwrap();
        std::os::unix::fs::symlink(&sentinel, &path).unwrap();

        assert!(read_history(&path).is_err());

        assert_eq!(
            fs::read(&sentinel).unwrap(),
            b"preserve this incomplete journal"
        );
    }
}

#[cfg(test)]
mod stateful_ble_adapter_tests {
    use super::*;
    use crate::ble::test_adapter::{StatefulTestBleAdapter, TestWriteGatePoint, TestWriteOutcome};
    use axum::{body::Body, http::Request};
    use http_body_util::BodyExt;
    use serde_json::json;
    use tower::ServiceExt;

    fn profile(
        scenario: SimulatorScenario,
        wireless_profile: WirelessProfile,
        battery_state: BatteryState,
        travel_rate_percent_per_second: u8,
    ) -> SimulatorProfile {
        SimulatorProfile {
            scenario,
            wireless_profile,
            battery_state,
            battery_percent_estimate: 42,
            travel_rate_percent_per_second,
        }
    }

    fn app_with_adapter(adapter: Arc<StatefulTestBleAdapter>) -> (AppState, Router) {
        let state = AppState::new()
            .with_ble_adapter(adapter)
            .with_queue_config(QueueConfig {
                adapter_scan_window_ms: 100,
                ..QueueConfig::default()
            })
            .unwrap();
        state.spawn_background_tasks();
        let app = router(state.clone());
        (state, app)
    }

    async fn call(
        app: &Router,
        method: axum::http::Method,
        uri: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut request = Request::builder().method(method).uri(uri);
        let request_body = match body {
            Some(value) => {
                request = request.header("content-type", "application/json");
                Body::from(value.to_string())
            }
            None => Body::empty(),
        };
        let response = app
            .clone()
            .oneshot(request.body(request_body).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, value)
    }

    async fn wait_until_discovered(state: &AppState, peripheral_id: &str) -> Device {
        tokio::time::timeout(StdDuration::from_secs(3), async {
            loop {
                if let Some(device) = state.inner.lock().await.devices.get(peripheral_id).cloned() {
                    return device;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("stateful adapter scan should reach the API discovery registry")
    }

    async fn enroll(app: &Router, device: &Device, label: &str) -> String {
        let (status, body) = call(
            app,
            axum::http::Method::POST,
            "/api/control/v1/devices",
            Some(json!({
                "observed_device_id": device.id,
                "label": label
            })),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        body["data"]["id"].as_str().unwrap().to_owned()
    }

    async fn submit_command(
        app: &Router,
        managed_id: &str,
        key: &str,
        action: &str,
        position: Option<u8>,
    ) -> Value {
        let mut payload = json!({"action": action});
        if let Some(position) = position {
            payload["position_closed_percent"] = json!(position);
        }
        let request = Request::builder()
            .method(axum::http::Method::POST)
            .uri(format!("/api/control/v1/devices/{managed_id}/commands"))
            .header("content-type", "application/json")
            .header("idempotency-key", key);
        let response = app
            .clone()
            .oneshot(request.body(Body::from(payload.to_string())).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::ACCEPTED);
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let accepted: Value = serde_json::from_slice(&bytes).unwrap();
        let command_id = accepted["data"]["id"].as_str().unwrap().to_owned();
        tokio::time::timeout(StdDuration::from_secs(3), async {
            loop {
                let (_, body) = call(
                    app,
                    axum::http::Method::GET,
                    &format!("/api/control/v1/commands/{command_id}"),
                    None,
                )
                .await;
                let command = body["data"].clone();
                if !matches!(command["status"].as_str(), Some("queued" | "connecting")) {
                    return command;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("stateful BLE command should reach a terminal API result")
    }

    async fn fixture(
        scenario: SimulatorScenario,
        wireless: WirelessProfile,
    ) -> (Arc<StatefulTestBleAdapter>, AppState, Router, String) {
        let adapter = Arc::new(StatefulTestBleAdapter::new(
            DateTime::from_timestamp(0, 0).unwrap(),
        ));
        adapter.add_peripheral(
            "stateful-peripheral-1",
            "Bedroom Right0",
            profile(scenario, wireless, BatteryState::ObservedSample, 10),
            100,
            100,
        );
        let (state, app) = app_with_adapter(adapter.clone());
        let device = wait_until_discovered(&state, "stateful-peripheral-1").await;
        let managed_id = enroll(&app, &device, "Bedroom Right").await;
        (adapter, state, app, managed_id)
    }

    async fn observe_once(adapter: &StatefulTestBleAdapter, state: &AppState) {
        for observation in adapter.observations_now() {
            state.store_ble_observation(observation).await;
        }
    }

    #[tokio::test]
    async fn real_api_discovery_and_command_use_the_test_motor_and_wire_format() {
        let (adapter, state, app, managed_id) =
            fixture(SimulatorScenario::Normal, WirelessProfile::HallwayObserved).await;
        let before = {
            let inner = state.inner.lock().await;
            inner.devices["stateful-peripheral-1"].rssi_dbm
        };
        let command =
            submit_command(&app, &managed_id, "stateful-close", "set_position", Some(0)).await;

        assert_eq!(command["status"], "write_acknowledged");
        let records = adapter.write_records();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].action, ServiceAction::SetTargetClosedPercent(0));
        assert_eq!(records[0].encoded_action, [0]);
        assert!(records[0].write_started);
        assert_eq!(
            adapter
                .motor_snapshot("stateful-peripheral-1")
                .unwrap()
                .target_closed_percent(),
            0
        );

        adapter.advance_clock(StdDuration::from_secs(4));
        observe_once(&adapter, &state).await;
        let after = {
            let inner = state.inner.lock().await;
            let device = &inner.devices["stateful-peripheral-1"];
            assert_eq!(device.position.as_ref().unwrap().current_closed_percent, 60);
            assert_eq!(device.position.as_ref().unwrap().target_closed_percent, 0);
            device.rssi_dbm
        };
        assert_ne!(
            before, after,
            "synthetic RSSI should follow the controlled clock"
        );
        assert!(!adapter.scan_gatt_overlap());
        assert!(adapter.scan_count() > 0);
    }

    #[tokio::test]
    async fn prewrite_retry_is_safe_and_uncertain_delivery_is_never_replayed() {
        let (adapter, _, app, managed_id) = fixture(
            SimulatorScenario::PreWriteFailure,
            WirelessProfile::Standard,
        )
        .await;
        let command = submit_command(&app, &managed_id, "safe-retry", "close", None).await;
        assert_eq!(command["status"], "write_acknowledged");
        assert_eq!(command["attempts"].as_array().unwrap().len(), 2);
        let records = adapter.write_records();
        assert_eq!(records.len(), 2);
        assert_eq!(records[0].outcome, TestWriteOutcome::PreWriteFailure);
        assert!(!records[0].write_started);
        assert_eq!(records[1].outcome, TestWriteOutcome::Acknowledged);
        assert!(records[1].write_started);
        assert!(!adapter.scan_gatt_overlap());

        for (scenario, delivered, suffix) in [
            (SimulatorScenario::OutcomeUnknown, true, "delivered"),
            (
                SimulatorScenario::OutcomeUnknownNotDelivered,
                false,
                "not-delivered",
            ),
        ] {
            let (uncertain_adapter, _, uncertain_app, uncertain_id) =
                fixture(scenario, WirelessProfile::Standard).await;
            let command = submit_command(
                &uncertain_app,
                &uncertain_id,
                &format!("uncertain-{suffix}"),
                "set_position",
                Some(0),
            )
            .await;
            assert_eq!(command["status"], "outcome_unknown");
            assert_eq!(command["attempts"].as_array().unwrap().len(), 1);
            assert_eq!(uncertain_adapter.write_records().len(), 1);
            let motor = uncertain_adapter
                .motor_snapshot("stateful-peripheral-1")
                .unwrap();
            assert_eq!(motor.target_closed_percent() == 0, delivered);
        }

        let (write_error_adapter, _, write_error_app, write_error_id) =
            fixture(SimulatorScenario::GattWriteError, WirelessProfile::Standard).await;
        let write_error = submit_command(
            &write_error_app,
            &write_error_id,
            "gatt-write-error",
            "set_position",
            Some(0),
        )
        .await;
        assert_eq!(write_error["status"], "write_failed");
        assert_eq!(write_error["attempts"].as_array().unwrap().len(), 1);
        assert_eq!(write_error_adapter.write_records().len(), 1);
        assert_eq!(
            write_error_adapter
                .motor_snapshot("stateful-peripheral-1")
                .unwrap()
                .target_closed_percent(),
            100
        );
    }

    #[tokio::test]
    async fn stop_preempts_before_write_and_waits_after_write_has_started() {
        let (adapter, _, app, managed_id) =
            fixture(SimulatorScenario::Normal, WirelessProfile::Standard).await;
        let before_gate = adapter.pause_next_write(TestWriteGatePoint::BeforeBeginWrite);
        let movement_app = app.clone();
        let movement_id = managed_id.clone();
        let movement = tokio::spawn(async move {
            submit_command(
                &movement_app,
                &movement_id,
                "prewrite-movement",
                "close",
                None,
            )
            .await
        });
        before_gate.wait_until_entered().await;
        let stop = submit_command(&app, &managed_id, "prewrite-stop", "stop", None).await;
        assert_eq!(stop["status"], "write_acknowledged");
        let movement = movement.await.unwrap();
        assert!(matches!(
            movement["status"].as_str(),
            Some("cancelled" | "connection_failed")
        ));
        assert_eq!(
            adapter.write_records().len(),
            1,
            "only Stop reached a GATT write"
        );
        assert_eq!(adapter.write_records()[0].action, ServiceAction::Stop);

        let after_gate = adapter.pause_next_write(TestWriteGatePoint::AfterBeginWrite);
        let movement_app = app.clone();
        let movement_id = managed_id.clone();
        let movement = tokio::spawn(async move {
            submit_command(
                &movement_app,
                &movement_id,
                "postwrite-movement",
                "close",
                None,
            )
            .await
        });
        after_gate.wait_until_entered().await;
        let stop_app = app.clone();
        let stop_id = managed_id.clone();
        let stop_request = tokio::spawn(async move {
            submit_command(&stop_app, &stop_id, "postwrite-stop", "stop", None).await
        });
        for _ in 0..100 {
            tokio::task::yield_now().await;
        }
        assert!(
            !stop_request.is_finished(),
            "Stop must queue behind an in-flight write"
        );
        after_gate.release();
        assert_eq!(movement.await.unwrap()["status"], "write_acknowledged");
        assert_eq!(stop_request.await.unwrap()["status"], "write_acknowledged");
        assert_eq!(adapter.write_records().len(), 3);
        assert!(!adapter.scan_gatt_overlap());
        assert_eq!(adapter.gatt_active_count(), 0);
    }

    #[tokio::test]
    async fn reconnect_preserves_motor_and_battery_reads_use_ba71_decoder() {
        let (adapter, state, app, managed_id) =
            fixture(SimulatorScenario::Normal, WirelessProfile::Standard).await;
        let movement =
            submit_command(&app, &managed_id, "reconnect-move", "set_position", Some(0)).await;
        assert_eq!(movement["status"], "write_acknowledged");
        adapter.advance_clock(StdDuration::from_secs(3));
        {
            let mut inner = state.inner.lock().await;
            inner
                .devices
                .get_mut("stateful-peripheral-1")
                .unwrap()
                .last_seen_at = Utc::now() - ChronoDuration::seconds(61);
            prune_registry(&mut inner, Utc::now());
        }
        assert!(adapter.reconnect("stateful-peripheral-1", "stateful-peripheral-2"));
        observe_once(&adapter, &state).await;
        assert_eq!(
            adapter
                .motor_snapshot("stateful-peripheral-2")
                .unwrap()
                .current_closed_percent(),
            70
        );
        let (logical_id, peripheral_id, expected_name) = {
            let inner = state.inner.lock().await;
            let enrollment = &inner.enrollments[&managed_id];
            let device = &inner.devices["stateful-peripheral-2"];
            (
                enrollment.logical_id.clone(),
                device.adapter_device_id.clone(),
                enrollment.advertised_name.clone(),
            )
        };
        state
            .record_battery_attempt(
                &logical_id,
                &peripheral_id,
                expected_name,
                adapter.clone(),
                &BleCommandControl::new(),
            )
            .await;
        let inner = state.inner.lock().await;
        let battery = &inner.devices["stateful-peripheral-2"].battery;
        assert_eq!(battery.status, BatteryStatus::Observed);
        assert_eq!(battery.percent_estimate, Some(42));
        assert_eq!(battery.voltage_mv, Some(3_810));
        drop(inner);
        adapter.set_profile(
            "stateful-peripheral-2",
            profile(
                SimulatorScenario::Normal,
                WirelessProfile::Standard,
                BatteryState::ObservedSample,
                10,
            ),
        );
        adapter.set_battery_percent_estimate("stateful-peripheral-2", 76);
        state
            .record_battery_attempt(
                &logical_id,
                &peripheral_id,
                "Bedroom Right0".to_owned(),
                adapter.clone(),
                &BleCommandControl::new(),
            )
            .await;
        let inner = state.inner.lock().await;
        let battery = &inner.devices["stateful-peripheral-2"].battery;
        assert_eq!(battery.percent_estimate, Some(76));
        assert_eq!(battery.voltage_mv, Some(3_980));
    }

    #[tokio::test]
    async fn paused_advertisements_do_not_stop_motor_and_stale_reconnect_rebinds_identity() {
        let (adapter, state, app, managed_id) =
            fixture(SimulatorScenario::Normal, WirelessProfile::HallwayObserved).await;
        let initial_id = state.inner.lock().await.devices["stateful-peripheral-1"]
            .id
            .clone();
        let command = submit_command(
            &app,
            &managed_id,
            "pause-telemetry-movement",
            "set_position",
            Some(0),
        )
        .await;
        assert_eq!(command["status"], "write_acknowledged");

        {
            let mut inner = state.inner.lock().await;
            inner
                .devices
                .get_mut("stateful-peripheral-1")
                .unwrap()
                .last_seen_at = Utc::now() - ChronoDuration::seconds(61);
            prune_registry(&mut inner, Utc::now());
            assert_eq!(
                inner.devices["stateful-peripheral-1"].freshness,
                Freshness::Stale
            );
        }
        adapter.set_profile(
            "stateful-peripheral-1",
            profile(
                SimulatorScenario::TelemetryPaused,
                WirelessProfile::HallwayObserved,
                BatteryState::ObservedSample,
                10,
            ),
        );
        adapter.advance_clock(StdDuration::from_secs(4));
        observe_once(&adapter, &state).await;
        assert_eq!(
            adapter
                .motor_snapshot("stateful-peripheral-1")
                .unwrap()
                .current_closed_percent(),
            60,
            "motor travel follows the controlled clock while advertisements are absent"
        );
        assert_eq!(
            state.inner.lock().await.devices["stateful-peripheral-1"].freshness,
            Freshness::Stale
        );

        adapter.set_profile(
            "stateful-peripheral-1",
            profile(
                SimulatorScenario::Normal,
                WirelessProfile::HallwayObserved,
                BatteryState::ObservedSample,
                10,
            ),
        );
        assert!(adapter.reconnect("stateful-peripheral-1", "stateful-peripheral-2"));
        observe_once(&adapter, &state).await;
        let inner = state.inner.lock().await;
        assert!(!inner.devices.contains_key("stateful-peripheral-1"));
        let rebound = &inner.devices["stateful-peripheral-2"];
        assert_eq!(rebound.id, initial_id);
        assert_eq!(rebound.freshness, Freshness::Fresh);
        assert_eq!(
            rebound.position.as_ref().unwrap().current_closed_percent,
            60
        );
    }

    #[tokio::test]
    async fn disconnected_peripheral_fails_before_any_gatt_write() {
        let (adapter, _, app, managed_id) =
            fixture(SimulatorScenario::Normal, WirelessProfile::Standard).await;
        adapter.set_online("stateful-peripheral-1", false);
        let command = submit_command(&app, &managed_id, "disconnected", "close", None).await;

        assert_eq!(command["status"], "connection_failed");
        assert_eq!(command["attempts"].as_array().unwrap().len(), 2);
        assert!(adapter.write_records().is_empty());
    }

    #[tokio::test]
    async fn changed_advertised_identity_is_rejected_before_write() {
        let (adapter, _, app, managed_id) =
            fixture(SimulatorScenario::Normal, WirelessProfile::Standard).await;
        adapter.set_advertised_name("stateful-peripheral-1", "Imposter blind");
        let command = submit_command(&app, &managed_id, "changed-identity", "close", None).await;

        assert_eq!(command["status"], "connection_failed");
        assert_eq!(command["failure_stage"], "identity_verification");
        assert_eq!(command["attempts"].as_array().unwrap().len(), 1);
        assert!(adapter.write_records().is_empty());
    }

    #[tokio::test]
    async fn acknowledged_stall_holds_and_resumes_the_same_motor() {
        let (adapter, _, app, managed_id) = fixture(
            SimulatorScenario::AcknowledgedButStalled,
            WirelessProfile::Standard,
        )
        .await;
        let command =
            submit_command(&app, &managed_id, "stalled-target", "set_position", Some(0)).await;
        assert_eq!(command["status"], "write_acknowledged");
        adapter.advance_clock(StdDuration::from_secs(5));
        let stalled = adapter.motor_snapshot("stateful-peripheral-1").unwrap();
        assert!(stalled.is_stalled());
        assert_eq!(stalled.current_closed_percent(), 100);
        assert_eq!(stalled.target_closed_percent(), 0);

        adapter.set_profile(
            "stateful-peripheral-1",
            profile(
                SimulatorScenario::Normal,
                WirelessProfile::Standard,
                BatteryState::ObservedSample,
                10,
            ),
        );
        adapter.advance_clock(StdDuration::from_secs(2));
        let resumed = adapter.motor_snapshot("stateful-peripheral-1").unwrap();
        assert!(!resumed.is_stalled());
        assert_eq!(resumed.current_closed_percent(), 80);
    }

    #[tokio::test]
    async fn agentlab_test_timings_are_illustrative_values_from_documented_ranges() {
        let (_, _, app, managed_id) = fixture(
            SimulatorScenario::Normal,
            WirelessProfile::AgentlabRealistic,
        )
        .await;
        let command = submit_command(&app, &managed_id, "agentlab-timing", "close", None).await;

        assert_eq!(command["status"], "write_acknowledged");
        assert_eq!(command["attempts"][0]["phase_timings"]["connect_ms"], 1_440);
        assert_eq!(
            command["attempts"][0]["phase_timings"]["gatt_write_ms"],
            109
        );
    }
}
