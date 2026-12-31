use std::{
    collections::{BTreeSet, HashMap},
    io::{self, Read},
    path::Path,
    time::Duration,
};

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use futures_util::StreamExt;
use reqwest::{Client, StatusCode, Url, header};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use crate::{
    portable_config::{
        MAX_PORTABLE_CONFIG_BYTES, PORTABLE_CONFIG_SUPPORTED_IMPORT_VERSIONS, PortableConfig,
    },
    rooms::RoomDirectory,
    settings::SettingsDocument,
};

pub const CONFIG_SYNC_STATE_VERSION: u32 = 1;
pub const CONFIG_SYNC_TIMEOUT: Duration = Duration::from_secs(15);
const CONFIG_SYNC_STATE_MAX_BYTES: usize = 2 * 1024 * 1024;
const SOURCE_SCHEMA_VERSION_FIELD: &str = "source_schema_version";
const PORTABLE_SETTINGS: &[&str] = &[
    "simulator_enabled",
    "log_level",
    "history_api_enabled",
    "history_retention",
    "queue_max_outstanding",
    "queue_max_queued_per_device",
    "adapter_concurrency",
    "adapter_scan_window_ms",
    "queue_wait_timeout_seconds",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawConfigSource {
    url: Url,
}

impl RawConfigSource {
    pub fn parse(input: &str) -> Result<Self, ConfigSyncError> {
        let url = Url::parse(input).map_err(|_| ConfigSyncError::InvalidSource)?;
        let (authority, raw_path) = input
            .strip_prefix("https://")
            .and_then(|value| value.split_once('/'))
            .ok_or(ConfigSyncError::InvalidSource)?;
        if !input.starts_with("https://")
            || url.scheme() != "https"
            || url.host_str() != Some("raw.githubusercontent.com")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.port().is_some()
            || authority.contains(':')
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(ConfigSyncError::InvalidSource);
        }
        let segments = raw_path.split('/').collect::<Vec<_>>();
        if segments.len() < 4
            || segments
                .iter()
                .any(|segment| !is_safe_path_segment(segment))
        {
            return Err(ConfigSyncError::InvalidSource);
        }
        Ok(Self { url })
    }

    pub fn as_str(&self) -> &str {
        self.url.as_str()
    }

    fn url(&self) -> &Url {
        &self.url
    }
}

fn is_safe_path_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && segment
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConfigSyncError {
    InvalidSource,
    Network,
    Redirect,
    HttpStatus,
    ContentType,
    TooLarge,
    InvalidUtf8,
    InvalidConfiguration,
    InvalidScope,
    InvalidState,
    Storage,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawHttpResponse {
    pub status: u16,
    pub content_type: Option<String>,
    pub retry_after: Option<String>,
    pub body: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigSyncFetchFailure {
    pub error: ConfigSyncError,
    pub status: Option<u16>,
    pub retry_after_seconds: Option<u64>,
}

#[async_trait]
pub trait ConfigHttpTransport: Send + Sync {
    async fn get(&self, url: &Url) -> Result<RawHttpResponse, ConfigSyncError>;
}

pub struct ReqwestConfigTransport {
    client: Client,
    max_bytes: usize,
}

impl ReqwestConfigTransport {
    pub fn new() -> Result<Self, ConfigSyncError> {
        Self::with_max_bytes(MAX_PORTABLE_CONFIG_BYTES)
    }

    pub fn with_max_bytes(max_bytes: usize) -> Result<Self, ConfigSyncError> {
        if max_bytes == 0 || max_bytes > MAX_PORTABLE_CONFIG_BYTES {
            return Err(ConfigSyncError::TooLarge);
        }
        let client = Client::builder()
            .timeout(CONFIG_SYNC_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .map_err(|_| ConfigSyncError::Network)?;
        Ok(Self { client, max_bytes })
    }
}

#[async_trait]
impl ConfigHttpTransport for ReqwestConfigTransport {
    async fn get(&self, url: &Url) -> Result<RawHttpResponse, ConfigSyncError> {
        let response = self
            .client
            .get(url.clone())
            .header(header::ACCEPT, "application/json")
            .send()
            .await
            .map_err(|_| ConfigSyncError::Network)?;
        let status = response.status();
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        let retry_after = response
            .headers()
            .get(header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        if !status.is_success() {
            return Ok(RawHttpResponse {
                status: status.as_u16(),
                content_type,
                retry_after,
                body: Vec::new(),
            });
        }
        if !is_supported_config_content_type(url, content_type.as_deref()) {
            return Err(ConfigSyncError::ContentType);
        }
        let mut body = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| ConfigSyncError::Network)?;
            if body.len().saturating_add(chunk.len()) > self.max_bytes {
                return Err(ConfigSyncError::TooLarge);
            }
            body.extend_from_slice(&chunk);
        }
        Ok(RawHttpResponse {
            status: status.as_u16(),
            content_type,
            retry_after,
            body,
        })
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FetchedConfiguration {
    pub config: PortableConfig,
    pub source_schema_version: u32,
    pub raw_sha256: String,
    pub service_sha256: String,
}

pub async fn fetch_configuration<T: ConfigHttpTransport + ?Sized>(
    source: &RawConfigSource,
    transport: &T,
) -> Result<FetchedConfiguration, ConfigSyncError> {
    fetch_configuration_detailed(source, transport)
        .await
        .map_err(|failure| failure.error)
}

pub async fn fetch_configuration_detailed<T: ConfigHttpTransport + ?Sized>(
    source: &RawConfigSource,
    transport: &T,
) -> Result<FetchedConfiguration, ConfigSyncFetchFailure> {
    let response = transport
        .get(source.url())
        .await
        .map_err(|error| ConfigSyncFetchFailure {
            error,
            status: None,
            retry_after_seconds: None,
        })?;
    if response.status >= 300 && response.status < 400 {
        return Err(ConfigSyncFetchFailure {
            error: ConfigSyncError::Redirect,
            status: Some(response.status),
            retry_after_seconds: None,
        });
    }
    if response.status != StatusCode::OK.as_u16() {
        return Err(ConfigSyncFetchFailure {
            error: ConfigSyncError::HttpStatus,
            status: Some(response.status),
            retry_after_seconds: response.retry_after.as_deref().and_then(parse_retry_after),
        });
    }
    if response.body.len() > MAX_PORTABLE_CONFIG_BYTES {
        return Err(ConfigSyncFetchFailure {
            error: ConfigSyncError::TooLarge,
            status: Some(response.status),
            retry_after_seconds: None,
        });
    }
    if !is_supported_config_content_type(source.url(), response.content_type.as_deref()) {
        return Err(ConfigSyncFetchFailure {
            error: ConfigSyncError::ContentType,
            status: Some(response.status),
            retry_after_seconds: None,
        });
    }
    std::str::from_utf8(&response.body).map_err(|_| ConfigSyncFetchFailure {
        error: ConfigSyncError::InvalidUtf8,
        status: Some(response.status),
        retry_after_seconds: None,
    })?;
    let config =
        PortableConfig::parse_bytes(&response.body).map_err(|_| ConfigSyncFetchFailure {
            error: ConfigSyncError::InvalidConfiguration,
            status: Some(response.status),
            retry_after_seconds: None,
        })?;
    let source_schema_version = config.source_version();
    let raw_sha256 = hex::encode(Sha256::digest(&response.body));
    let service_sha256 = service_digest(&config).map_err(|error| ConfigSyncFetchFailure {
        error,
        status: Some(response.status),
        retry_after_seconds: None,
    })?;
    Ok(FetchedConfiguration {
        config,
        source_schema_version,
        raw_sha256,
        service_sha256,
    })
}

fn parse_retry_after(value: &str) -> Option<u64> {
    let value = value.trim();
    if let Ok(seconds) = value.parse::<u64>() {
        return Some(seconds.clamp(1, 3_600));
    }
    let retry_at = DateTime::parse_from_rfc2822(value)
        .ok()?
        .with_timezone(&Utc);
    Some(
        retry_at
            .signed_duration_since(Utc::now())
            .num_seconds()
            .clamp(1, 3_600) as u64,
    )
}

fn is_supported_config_content_type(url: &Url, value: Option<&str>) -> bool {
    let Some(value) = value else {
        return false;
    };
    let mut parts = value.split(';');
    let media_type = parts.next().unwrap_or_default().trim();
    let media_type_lowercase = media_type.to_ascii_lowercase();
    if media_type.eq_ignore_ascii_case("application/json")
        || media_type_lowercase
            .strip_prefix("application/")
            .is_some_and(|subtype| subtype.ends_with("+json"))
    {
        return true;
    }

    // GitHub raw can label repository JSON as plain text. Production fetches
    // reach this host only through RawConfigSource's strict URL validation.
    if url.host_str() != Some("raw.githubusercontent.com")
        || !media_type.eq_ignore_ascii_case("text/plain")
    {
        return false;
    }

    let Some(charset) = parts.next() else {
        return true;
    };
    let Some((name, value)) = charset.trim().split_once('=') else {
        return false;
    };
    name.trim().eq_ignore_ascii_case("charset")
        && value.trim().trim_matches('"').eq_ignore_ascii_case("utf-8")
        && parts.next().is_none()
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct SyncWriteScope {
    pub settings: BTreeSet<String>,
    pub room_configuration: bool,
}

impl SyncWriteScope {
    pub fn all_portable() -> Self {
        Self {
            settings: PORTABLE_SETTINGS
                .iter()
                .map(|key| (*key).to_owned())
                .collect(),
            room_configuration: true,
        }
    }

    pub fn validate(&self) -> Result<(), ConfigSyncError> {
        if self
            .settings
            .iter()
            .any(|key| !PORTABLE_SETTINGS.contains(&key.as_str()))
        {
            return Err(ConfigSyncError::InvalidScope);
        }
        Ok(())
    }

    /// Only the complete portable configuration can be approved for new sync policies.
    pub fn is_all_portable(&self) -> bool {
        *self == Self::all_portable()
    }
}

pub fn service_digest(config: &PortableConfig) -> Result<String, ConfigSyncError> {
    let payload = service_payload(config, &SyncWriteScope::all_portable())?;
    let bytes = serde_json::to_vec(&payload).map_err(|_| ConfigSyncError::InvalidConfiguration)?;
    Ok(hex::encode(Sha256::digest(bytes)))
}

pub fn scoped_service_digest(
    config: &PortableConfig,
    scope: &SyncWriteScope,
) -> Result<String, ConfigSyncError> {
    let payload = scoped_service_payload(config, scope)?;
    let bytes = serde_json::to_vec(&payload).map_err(|_| ConfigSyncError::InvalidConfiguration)?;
    Ok(hex::encode(Sha256::digest(bytes)))
}

/// Returns the scoped canonical source payload used to calculate service digests.
/// Its shape includes `source_schema_version`; [`managed_projection`] keeps the
/// same metadata alongside the smaller persisted settings-and-rooms shape.
pub fn scoped_service_payload(
    config: &PortableConfig,
    scope: &SyncWriteScope,
) -> Result<Value, ConfigSyncError> {
    scope.validate()?;
    service_payload(config, scope)
}

fn service_payload(
    config: &PortableConfig,
    scope: &SyncWriteScope,
) -> Result<Value, ConfigSyncError> {
    let unique_room_ids = config
        .rooms
        .iter()
        .map(|room| room.id)
        .collect::<BTreeSet<_>>();
    if unique_room_ids.len() != config.rooms.len() {
        return Err(ConfigSyncError::InvalidConfiguration);
    }
    let mut payload =
        serde_json::to_value(config).map_err(|_| ConfigSyncError::InvalidConfiguration)?;
    let object = payload
        .as_object_mut()
        .ok_or(ConfigSyncError::InvalidConfiguration)?;
    object.remove("ui");
    object.insert(
        SOURCE_SCHEMA_VERSION_FIELD.to_owned(),
        json!(config.source_version()),
    );
    let settings = object
        .get_mut("settings")
        .and_then(Value::as_object_mut)
        .ok_or(ConfigSyncError::InvalidConfiguration)?;
    settings.retain(|key, _| scope.settings.contains(key));
    let rooms = if scope.room_configuration {
        let mut rooms = object
            .remove("rooms")
            .and_then(|rooms| rooms.as_array().cloned())
            .ok_or(ConfigSyncError::InvalidConfiguration)?;
        rooms.sort_by(|left, right| {
            left.get("id")
                .and_then(Value::as_str)
                .cmp(&right.get("id").and_then(Value::as_str))
        });
        Value::Array(rooms)
    } else {
        Value::Array(Vec::new())
    };
    object.insert("rooms".to_owned(), rooms);
    Ok(payload)
}

pub fn managed_projection(
    config: &PortableConfig,
    scope: &SyncWriteScope,
) -> Result<Value, ConfigSyncError> {
    projection_from_payload(scoped_service_payload(config, scope)?)
}

/// Fills omitted source keys and rooms from the previous baseline, then from
/// the current configuration for values that have never been managed. Portable
/// imports retain omitted values, so an upstream omission is not a deletion.
pub fn preserve_omitted_projection_values(
    baseline: &Value,
    current: &Value,
    incoming: &Value,
) -> Result<Value, ConfigSyncError> {
    let mut effective = incoming.clone();
    let Some(effective_object) = effective.as_object_mut() else {
        return Err(ConfigSyncError::InvalidConfiguration);
    };
    for section in ["settings", "rooms"] {
        let Some(values) = effective_object
            .get_mut(section)
            .and_then(Value::as_object_mut)
        else {
            return Err(ConfigSyncError::InvalidConfiguration);
        };
        for fallback in [
            baseline.get(section).and_then(Value::as_object),
            current.get(section).and_then(Value::as_object),
        ]
        .into_iter()
        .flatten()
        {
            for (key, value) in fallback {
                values.entry(key.clone()).or_insert_with(|| value.clone());
            }
        }
    }
    Ok(effective)
}

pub fn current_managed_projection(
    document: &SettingsDocument,
    environment: &HashMap<String, String>,
    rooms: &RoomDirectory,
    scope: &SyncWriteScope,
) -> Result<Value, ConfigSyncError> {
    let config = PortableConfig::from_saved(document, environment, rooms.list());
    managed_projection(&config, scope)
}

fn projection_from_payload(mut payload: Value) -> Result<Value, ConfigSyncError> {
    let object = payload
        .as_object_mut()
        .ok_or(ConfigSyncError::InvalidConfiguration)?;
    let source_schema_version = object
        .remove(SOURCE_SCHEMA_VERSION_FIELD)
        .ok_or(ConfigSyncError::InvalidConfiguration)?;
    let rooms = object
        .remove("rooms")
        .and_then(|rooms| rooms.as_array().cloned())
        .ok_or(ConfigSyncError::InvalidConfiguration)?;
    let mut room_map = Map::new();
    for room in rooms {
        let id = room
            .get("id")
            .and_then(Value::as_str)
            .ok_or(ConfigSyncError::InvalidConfiguration)?;
        room_map.insert(id.to_owned(), room);
    }
    let settings = object
        .remove("settings")
        .ok_or(ConfigSyncError::InvalidConfiguration)?;
    Ok(json!({
        "source_schema_version":source_schema_version,
        "settings":settings,
        "rooms":room_map
    }))
}

pub fn managed_projection_as_config(projection: &Value) -> Result<PortableConfig, ConfigSyncError> {
    let object = projection
        .as_object()
        .ok_or(ConfigSyncError::InvalidConfiguration)?;
    if object.len() < 2
        || object.len() > 3
        || object
            .keys()
            .any(|key| key != "settings" && key != "rooms" && key != SOURCE_SCHEMA_VERSION_FIELD)
    {
        return Err(ConfigSyncError::InvalidConfiguration);
    }
    let source_schema_version = projection_source_schema_version(object)?;
    let settings = object
        .get("settings")
        .and_then(Value::as_object)
        .ok_or(ConfigSyncError::InvalidConfiguration)?;
    let room_map = object
        .get("rooms")
        .and_then(Value::as_object)
        .ok_or(ConfigSyncError::InvalidConfiguration)?;
    let mut rooms = room_map.values().cloned().collect::<Vec<_>>();
    rooms.sort_by(|left, right| {
        left.get("id")
            .and_then(Value::as_str)
            .cmp(&right.get("id").and_then(Value::as_str))
    });
    // Parse the merged shape with the latest schema because it can preserve
    // local values newer than the upstream source. Restore the source version
    // separately so service digests retain their original schema identity.
    PortableConfig::parse(json!({
        "format":"somaris-config",
        "version":3,
        "settings":settings,
        "rooms":rooms
    }))
    .map_err(|_| ConfigSyncError::InvalidConfiguration)
    .and_then(|config| {
        config
            .with_source_version(source_schema_version)
            .map_err(|_| ConfigSyncError::InvalidConfiguration)
    })
}

fn projection_source_schema_version(
    projection: &Map<String, Value>,
) -> Result<u32, ConfigSyncError> {
    // Projections written before source-version metadata was added used v2
    // when rehydrated. Keep that behavior for existing persisted sync state.
    let version = match projection.get(SOURCE_SCHEMA_VERSION_FIELD) {
        Some(value) => value
            .as_u64()
            .and_then(|version| u32::try_from(version).ok())
            .ok_or(ConfigSyncError::InvalidConfiguration)?,
        None => 2,
    };
    if PORTABLE_CONFIG_SUPPORTED_IMPORT_VERSIONS.contains(&version) {
        Ok(version)
    } else {
        Err(ConfigSyncError::InvalidConfiguration)
    }
}

/// Compares managed settings and rooms while ignoring source-schema metadata.
pub fn managed_projection_values_equal(left: &Value, right: &Value) -> bool {
    fn content(value: &Value) -> Option<Map<String, Value>> {
        let mut object = value.as_object()?.clone();
        object.remove(SOURCE_SCHEMA_VERSION_FIELD);
        Some(object)
    }
    match (content(left), content(right)) {
        (Some(left), Some(right)) => left == right,
        _ => false,
    }
}

pub fn merge_managed_projection(
    base: &Value,
    local: &Value,
    incoming: &Value,
) -> Result<Value, Vec<String>> {
    let result = analyze_managed_projection(base, local, incoming);
    if result.conflicts.is_empty() {
        Ok(result.merged)
    } else {
        Err(result.conflicts)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ManagedProjectionMerge {
    pub merged: Value,
    pub local_changes: Vec<String>,
    pub conflicts: Vec<String>,
}

pub fn analyze_managed_projection(
    base: &Value,
    local: &Value,
    incoming: &Value,
) -> ManagedProjectionMerge {
    let (Some(base), Some(local), Some(incoming)) =
        (base.as_object(), local.as_object(), incoming.as_object())
    else {
        return ManagedProjectionMerge {
            merged: local
                .as_object()
                .cloned()
                .map(Value::Object)
                .unwrap_or(Value::Null),
            local_changes: Vec::new(),
            conflicts: vec!["projection".to_owned()],
        };
    };
    let source_schema_version = incoming
        .get(SOURCE_SCHEMA_VERSION_FIELD)
        .or_else(|| base.get(SOURCE_SCHEMA_VERSION_FIELD))
        .or_else(|| local.get(SOURCE_SCHEMA_VERSION_FIELD))
        .cloned();
    let projection_content = |projection: &Map<String, Value>| {
        let mut content = projection.clone();
        content.remove(SOURCE_SCHEMA_VERSION_FIELD);
        content
    };
    let base_content = projection_content(base);
    let local_content = projection_content(local);
    let incoming_content = projection_content(incoming);
    let mut local_changes = Vec::new();
    let mut conflicts = Vec::new();
    let mut merged = merge_map(
        &base_content,
        &local_content,
        &incoming_content,
        "",
        &mut local_changes,
        &mut conflicts,
    );
    if let Some(source_schema_version) = source_schema_version {
        merged.insert(
            SOURCE_SCHEMA_VERSION_FIELD.to_owned(),
            source_schema_version,
        );
    }
    local_changes.sort();
    local_changes.dedup();
    conflicts.sort();
    conflicts.dedup();
    ManagedProjectionMerge {
        merged: Value::Object(merged),
        local_changes,
        conflicts,
    }
}

fn merge_map(
    base: &Map<String, Value>,
    local: &Map<String, Value>,
    incoming: &Map<String, Value>,
    parent: &str,
    local_changes: &mut Vec<String>,
    conflicts: &mut Vec<String>,
) -> Map<String, Value> {
    let mut keys = BTreeSet::new();
    keys.extend(base.keys().cloned());
    keys.extend(local.keys().cloned());
    keys.extend(incoming.keys().cloned());
    let mut merged = Map::new();
    for key in keys {
        let path = if parent.is_empty() {
            key.clone()
        } else {
            format!("{parent}.{key}")
        };
        if let Some(value) = merge_value(
            base.get(&key),
            local.get(&key),
            incoming.get(&key),
            &path,
            local_changes,
            conflicts,
        ) {
            merged.insert(key, value);
        }
    }
    merged
}

fn merge_value(
    base: Option<&Value>,
    local: Option<&Value>,
    incoming: Option<&Value>,
    path: &str,
    local_changes: &mut Vec<String>,
    conflicts: &mut Vec<String>,
) -> Option<Value> {
    let Some(incoming) = incoming else {
        if local != base {
            collect_local_changes(base, local, path, local_changes);
        }
        // Portable imports do not delete settings or rooms when they are
        // omitted. Keep the current value and report drift when it changed.
        return local.cloned();
    };
    if local == Some(incoming) {
        return local.cloned();
    }
    if let (Some(base), Some(local)) = (base, local)
        && let (Some(base), Some(local), Some(incoming)) =
            (base.as_object(), local.as_object(), incoming.as_object())
    {
        return Some(Value::Object(merge_map(
            base,
            local,
            incoming,
            path,
            local_changes,
            conflicts,
        )));
    }
    if local == base {
        return Some(incoming.clone());
    }
    if base == Some(incoming) {
        collect_local_changes(base, local, path, local_changes);
        return local.cloned();
    }
    conflicts.push(path.to_owned());
    local.cloned()
}

fn collect_local_changes(
    base: Option<&Value>,
    local: Option<&Value>,
    path: &str,
    changes: &mut Vec<String>,
) {
    if base == local {
        return;
    }
    if let (Some(base), Some(local)) = (base, local)
        && let (Some(base), Some(local)) = (base.as_object(), local.as_object())
    {
        let mut keys = BTreeSet::new();
        keys.extend(base.keys().cloned());
        keys.extend(local.keys().cloned());
        for key in keys {
            let nested_path = if path.is_empty() {
                key.clone()
            } else {
                format!("{path}.{key}")
            };
            collect_local_changes(base.get(&key), local.get(&key), &nested_path, changes);
        }
    } else {
        changes.push(path.to_owned());
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConfigSyncApproval {
    pub source_sha256: String,
    pub service_sha256: String,
    /// Settings revision checked against the fresh server preview when enabled.
    /// Later local edits are handled through baseline drift detection.
    pub settings_revision: u64,
    pub management_revision: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConfigSyncPolicy {
    pub enabled: bool,
    pub source_url: Option<String>,
    pub scope: SyncWriteScope,
    pub approval: Option<ConfigSyncApproval>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConfigSyncStatus {
    #[default]
    Disabled,
    Checking,
    UpToDate,
    Applied,
    LocalConflict,
    Failed,
    Paused,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConfigSyncApplyIntent {
    pub source_sha256: String,
    pub service_sha256: String,
    pub managed_projection: Value,
    pub baseline_projection: Value,
    pub settings_revision: u64,
    pub management_revision: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConfigSyncState {
    pub version: u32,
    pub management_revision: u64,
    pub policy: ConfigSyncPolicy,
    pub status: ConfigSyncStatus,
    pub baseline: Option<Value>,
    pub last_source_sha256: Option<String>,
    pub last_service_sha256: Option<String>,
    #[serde(default)]
    pub retry_attempt: u32,
    pub last_checked_at: Option<DateTime<Utc>>,
    pub last_successful_apply_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub next_check_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub last_error_code: Option<String>,
    pub pending_intent: Option<ConfigSyncApplyIntent>,
}

impl Default for ConfigSyncState {
    fn default() -> Self {
        Self {
            version: CONFIG_SYNC_STATE_VERSION,
            management_revision: 0,
            policy: ConfigSyncPolicy::default(),
            status: ConfigSyncStatus::Disabled,
            baseline: None,
            last_source_sha256: None,
            last_service_sha256: None,
            retry_attempt: 0,
            last_checked_at: None,
            last_successful_apply_at: None,
            next_check_at: None,
            last_error_code: None,
            pending_intent: None,
        }
    }
}

impl ConfigSyncState {
    pub fn validate(&self) -> Result<(), ConfigSyncError> {
        if self.version != CONFIG_SYNC_STATE_VERSION {
            return Err(ConfigSyncError::InvalidState);
        }
        self.policy.scope.validate()?;
        if let Some(source) = &self.policy.source_url {
            RawConfigSource::parse(source)?;
        }
        if let Some(baseline) = &self.baseline
            && !is_managed_projection(baseline, &self.policy.scope)
        {
            return Err(ConfigSyncError::InvalidState);
        }
        if let Some(intent) = &self.pending_intent
            && (!is_digest(&intent.source_sha256)
                || !is_digest(&intent.service_sha256)
                || !is_managed_projection(&intent.managed_projection, &self.policy.scope)
                || !is_managed_projection(&intent.baseline_projection, &self.policy.scope))
        {
            return Err(ConfigSyncError::InvalidState);
        }
        if let Some(approval) = &self.policy.approval
            && (!is_digest(&approval.source_sha256) || !is_digest(&approval.service_sha256))
        {
            return Err(ConfigSyncError::InvalidState);
        }
        if self
            .last_source_sha256
            .as_deref()
            .is_some_and(|digest| !is_digest(digest))
            || self
                .last_service_sha256
                .as_deref()
                .is_some_and(|digest| !is_digest(digest))
        {
            return Err(ConfigSyncError::InvalidState);
        }
        if self.retry_attempt > 8
            || self.last_error_code.as_deref().is_some_and(|code| {
                code.is_empty()
                    || code.len() > 48
                    || !code
                        .bytes()
                        .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
            })
        {
            return Err(ConfigSyncError::InvalidState);
        }
        if let Some(intent) = &self.pending_intent {
            let unknown_outcome = !self.policy.enabled
                && self.status == ConfigSyncStatus::Paused
                && self.last_error_code.as_deref() == Some("commit_outcome_unknown");
            if intent.management_revision != self.management_revision
                || (!self.policy.enabled && !unknown_outcome)
            {
                return Err(ConfigSyncError::InvalidState);
            }
        }
        if self.policy.enabled {
            let Some(approval) = self.policy.approval.as_ref() else {
                return Err(ConfigSyncError::InvalidState);
            };
            if self.policy.source_url.is_none()
                || approval.management_revision != self.management_revision
            {
                return Err(ConfigSyncError::InvalidState);
            }
        }
        Ok(())
    }

    pub fn load(path: &Path) -> Result<Self, ConfigSyncError> {
        let file = match crate::api::open_private_file(path, false) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(_) => return Err(ConfigSyncError::Storage),
        };
        let mut bytes = Vec::new();
        file.take((CONFIG_SYNC_STATE_MAX_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| ConfigSyncError::Storage)?;
        if bytes.len() > CONFIG_SYNC_STATE_MAX_BYTES {
            return Err(ConfigSyncError::InvalidState);
        }
        let state: Self =
            serde_json::from_slice(&bytes).map_err(|_| ConfigSyncError::InvalidState)?;
        state.validate()?;
        Ok(state)
    }

    pub fn save(&self, path: &Path) -> Result<(), ConfigSyncError> {
        self.validate()?;
        let bytes = serde_json::to_vec_pretty(self).map_err(|_| ConfigSyncError::Storage)?;
        crate::api::atomic_write(path, &bytes).map_err(|_| ConfigSyncError::Storage)
    }
}

fn is_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn is_managed_projection(value: &Value, scope: &SyncWriteScope) -> bool {
    let Some(object) = value.as_object() else {
        return false;
    };
    let Some(settings) = object.get("settings").and_then(Value::as_object) else {
        return false;
    };
    let Some(rooms) = object.get("rooms").and_then(Value::as_object) else {
        return false;
    };
    (object.len() == 2 || object.len() == 3)
        && object
            .keys()
            .all(|key| key == "settings" || key == "rooms" || key == SOURCE_SCHEMA_VERSION_FIELD)
        && settings.keys().all(|key| scope.settings.contains(key))
        && (scope.room_configuration || rooms.is_empty())
        && rooms
            .iter()
            .all(|(key, room)| room.get("id").and_then(Value::as_str) == Some(key.as_str()))
        && managed_projection_as_config(value).is_ok()
}

#[cfg(test)]
mod tests {
    use std::{fs, sync::Mutex};

    use serde_json::json;

    use super::*;

    struct FixtureTransport {
        response: Mutex<Option<RawHttpResponse>>,
        requested_url: Mutex<Option<String>>,
    }

    impl FixtureTransport {
        fn new(response: RawHttpResponse) -> Self {
            Self {
                response: Mutex::new(Some(response)),
                requested_url: Mutex::new(None),
            }
        }
    }

    #[async_trait]
    impl ConfigHttpTransport for FixtureTransport {
        async fn get(&self, url: &Url) -> Result<RawHttpResponse, ConfigSyncError> {
            *self.requested_url.lock().unwrap() = Some(url.to_string());
            self.response
                .lock()
                .unwrap()
                .take()
                .ok_or(ConfigSyncError::Network)
        }
    }

    fn v2_config(rooms: Value, ui: Value) -> PortableConfig {
        PortableConfig::parse(json!({
            "format":"somaris-config",
            "version":2,
            "settings":{"log_level":"warn"},
            "rooms":rooms,
            "ui":ui
        }))
        .unwrap()
    }

    fn response(status: u16, content_type: Option<&str>, body: Vec<u8>) -> RawHttpResponse {
        RawHttpResponse {
            status,
            content_type: content_type.map(str::to_owned),
            retry_after: None,
            body,
        }
    }

    #[test]
    fn source_validator_accepts_only_safe_raw_github_file_urls() {
        let source = RawConfigSource::parse(
            "https://raw.githubusercontent.com/example/config/main/somaris.json",
        )
        .unwrap();
        assert_eq!(
            source.as_str(),
            "https://raw.githubusercontent.com/example/config/main/somaris.json"
        );
        for invalid in [
            "http://raw.githubusercontent.com/example/config/main/file.json",
            "https://github.com/example/config/raw/main/file.json",
            "https://raw.githubusercontent.com.evil.test/example/config/main/file.json",
            "https://user:password@raw.githubusercontent.com/example/config/main/file.json",
            "https://raw.githubusercontent.com:443/example/config/main/file.json",
            "https://raw.githubusercontent.com/example/config/main/file.json?x=1",
            "https://raw.githubusercontent.com/example/config/main/file.json#fragment",
            "https://raw.githubusercontent.com/example/config/main%2Fsecret/file.json",
            "https://raw.githubusercontent.com/example/config/main/../secret.json",
            "https://raw.githubusercontent.com/example/config/main",
        ] {
            assert!(RawConfigSource::parse(invalid).is_err(), "{invalid}");
        }
    }

    #[tokio::test]
    async fn fetch_uses_injected_transport_and_reports_source_and_service_digests() {
        let body = br#"{"format":"somaris-config","version":1,"settings":{"log_level":"warn"},"rooms":[]}"#.to_vec();
        let fixture =
            FixtureTransport::new(response(200, Some("application/json; charset=utf-8"), body));
        let source = RawConfigSource::parse(
            "https://raw.githubusercontent.com/example/config/main/somaris.json",
        )
        .unwrap();

        let fetched = fetch_configuration(&source, &fixture).await.unwrap();
        assert_eq!(fetched.source_schema_version, 1);
        assert_eq!(fetched.raw_sha256.len(), 64);
        assert_eq!(fetched.service_sha256.len(), 64);
        assert_eq!(
            fixture.requested_url.lock().unwrap().as_deref(),
            Some(source.as_str())
        );
    }

    #[tokio::test]
    async fn fetch_accepts_text_plain_portable_v2_json_from_raw_github() {
        let source = RawConfigSource::parse(
            "https://raw.githubusercontent.com/example/config/commit/examples/portable-config-v2.json",
        )
        .unwrap();
        let body = include_bytes!("../examples/portable-config-v2.json").to_vec();

        for content_type in ["text/plain", "text/plain; charset=utf-8"] {
            let fixture = FixtureTransport::new(response(200, Some(content_type), body.clone()));
            let fetched = fetch_configuration(&source, &fixture).await.unwrap();
            assert_eq!(fetched.source_schema_version, 2);
            assert_eq!(fetched.config.source_version(), 2);
        }
    }

    #[tokio::test]
    async fn reqwest_transport_accepts_text_plain_v2_from_raw_host() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let body = include_bytes!("../examples/portable-config-v2.json").to_vec();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server_body = body.clone();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = [0_u8; 4096];
            let length = stream.read(&mut request).await.unwrap();
            let request = String::from_utf8_lossy(&request[..length]);
            assert!(
                request
                    .to_ascii_lowercase()
                    .contains("accept: application/json")
            );
            let headers = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                server_body.len()
            );
            stream.write_all(headers.as_bytes()).await.unwrap();
            stream.write_all(&server_body).await.unwrap();
        });
        let client = Client::builder()
            .timeout(CONFIG_SYNC_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .resolve_to_addrs("raw.githubusercontent.com", &[address])
            .build()
            .unwrap();
        let transport = ReqwestConfigTransport {
            client,
            max_bytes: MAX_PORTABLE_CONFIG_BYTES,
        };
        let url = Url::parse(&format!(
            "http://raw.githubusercontent.com:{}/example/config/commit/config.json",
            address.port()
        ))
        .unwrap();

        let response = transport.get(&url).await.unwrap();
        assert_eq!(response.status, StatusCode::OK.as_u16());
        assert_eq!(
            response.content_type.as_deref(),
            Some("text/plain; charset=utf-8")
        );
        assert_eq!(response.body, body);
        assert!(RawConfigSource::parse(url.as_str()).is_err());
        server.await.unwrap();
    }

    #[test]
    fn text_plain_is_limited_to_raw_github_and_utf8_charset() {
        let raw = Url::parse("https://raw.githubusercontent.com/example/config/commit/config.json")
            .unwrap();
        let other = Url::parse("https://example.com/config.json").unwrap();

        assert!(is_supported_config_content_type(&raw, Some("text/plain")));
        assert!(is_supported_config_content_type(
            &raw,
            Some("text/plain; charset=utf-8")
        ));
        assert!(is_supported_config_content_type(
            &raw,
            Some("text/plain; charset=\"UTF-8\"")
        ));
        assert!(!is_supported_config_content_type(
            &raw,
            Some("text/plain; charset=iso-8859-1")
        ));
        assert!(!is_supported_config_content_type(
            &raw,
            Some("text/plain; format=flowed")
        ));
        assert!(!is_supported_config_content_type(
            &other,
            Some("text/plain")
        ));
        assert!(!is_supported_config_content_type(
            &raw,
            Some("text/html; charset=utf-8")
        ));
    }

    #[tokio::test]
    async fn fetch_fails_closed_for_redirect_html_and_oversized_fixture_responses() {
        let source = RawConfigSource::parse(
            "https://raw.githubusercontent.com/example/config/main/somaris.json",
        )
        .unwrap();
        let fixture = FixtureTransport::new(response(302, Some("application/json"), Vec::new()));
        assert_eq!(
            fetch_configuration(&source, &fixture).await.unwrap_err(),
            ConfigSyncError::Redirect
        );
        let fixture = FixtureTransport::new(response(200, Some("text/html"), Vec::new()));
        assert_eq!(
            fetch_configuration(&source, &fixture).await.unwrap_err(),
            ConfigSyncError::ContentType
        );
        let fixture = FixtureTransport::new(response(
            200,
            Some("text/plain; charset=utf-8"),
            b"<html><body>not JSON</body></html>".to_vec(),
        ));
        assert_eq!(
            fetch_configuration(&source, &fixture).await.unwrap_err(),
            ConfigSyncError::InvalidConfiguration
        );
        let fixture = FixtureTransport::new(response(
            200,
            Some("text/plain"),
            vec![0xff, 0xfe, b'{', b'}'],
        ));
        assert_eq!(
            fetch_configuration(&source, &fixture).await.unwrap_err(),
            ConfigSyncError::InvalidUtf8
        );
        let fixture = FixtureTransport::new(response(
            200,
            Some("application/json"),
            vec![b' '; MAX_PORTABLE_CONFIG_BYTES + 1],
        ));
        assert_eq!(
            fetch_configuration(&source, &fixture).await.unwrap_err(),
            ConfigSyncError::TooLarge
        );
    }

    #[tokio::test]
    async fn fetch_exposes_transient_status_and_bounded_retry_after() {
        let source = RawConfigSource::parse(
            "https://raw.githubusercontent.com/example/config/main/somaris.json",
        )
        .unwrap();
        let fixture = FixtureTransport::new(RawHttpResponse {
            status: 503,
            content_type: Some("application/json".to_owned()),
            retry_after: Some("999999".to_owned()),
            body: Vec::new(),
        });

        let failure = fetch_configuration_detailed(&source, &fixture)
            .await
            .unwrap_err();
        assert_eq!(failure.error, ConfigSyncError::HttpStatus);
        assert_eq!(failure.status, Some(503));
        assert_eq!(failure.retry_after_seconds, Some(3_600));
    }

    #[tokio::test]
    async fn fetch_bounds_http_date_retry_after() {
        let source = RawConfigSource::parse(
            "https://raw.githubusercontent.com/example/config/main/somaris.json",
        )
        .unwrap();
        let fixture = FixtureTransport::new(RawHttpResponse {
            status: 503,
            content_type: Some("application/json".to_owned()),
            retry_after: Some("Wed, 21 Oct 2099 07:28:00 GMT".to_owned()),
            body: Vec::new(),
        });

        let failure = fetch_configuration_detailed(&source, &fixture)
            .await
            .unwrap_err();
        assert_eq!(failure.retry_after_seconds, Some(3_600));
    }

    #[test]
    fn service_digest_is_stable_across_room_order_and_ignores_browser_preferences() {
        let first = v2_config(
            json!([
                {"id":"00000000-0000-4000-8000-000000000002","name":"Study"},
                {"id":"00000000-0000-4000-8000-000000000001","name":"Office"}
            ]),
            json!({"theme":"dark"}),
        );
        let second = v2_config(
            json!([
                {"id":"00000000-0000-4000-8000-000000000001","name":"Office"},
                {"id":"00000000-0000-4000-8000-000000000002","name":"Study"}
            ]),
            json!({"theme":"light","display_mode":"panel"}),
        );
        assert_eq!(
            service_digest(&first).unwrap(),
            service_digest(&second).unwrap()
        );
    }

    #[test]
    fn service_digest_rejects_duplicate_room_ids() {
        let config = v2_config(
            json!([
                {"id":"00000000-0000-4000-8000-000000000001","name":"Office"},
                {"id":"00000000-0000-4000-8000-000000000001","name":"Study"}
            ]),
            Value::Null,
        );

        assert_eq!(
            service_digest(&config).unwrap_err(),
            ConfigSyncError::InvalidConfiguration
        );
    }

    #[test]
    fn scope_defaults_to_no_writes_and_merge_preserves_local_only_values() {
        let config = v2_config(
            json!([{"id":"00000000-0000-4000-8000-000000000001","name":"Office"}]),
            Value::Null,
        );
        let empty = scoped_service_payload(&config, &SyncWriteScope::default()).unwrap();
        assert_eq!(empty["settings"], json!({}));
        assert_eq!(empty["rooms"], json!([]));

        let scope = SyncWriteScope {
            settings: BTreeSet::from(["log_level".to_owned()]),
            room_configuration: true,
        };
        let base = json!({
            "settings":{"log_level":"info"},
            "rooms":{"room-one":{"id":"room-one","name":"Office"}}
        });
        let local = json!({
            "settings":{"log_level":"info","queue_max_outstanding":47},
            "rooms":{"room-one":{"id":"room-one","name":"Office"},"room-two":{"id":"room-two","name":"Guest"}}
        });
        let incoming = json!({
            "settings":{"log_level":"warn"},
            "rooms":{"room-one":{"id":"room-one","name":"Office"}}
        });
        let merged = merge_managed_projection(&base, &local, &incoming).unwrap();
        assert_eq!(merged["settings"]["log_level"], "warn");
        assert_eq!(merged["settings"]["queue_max_outstanding"], 47);
        assert!(merged["rooms"].get("room-two").is_some());
        assert!(scope.validate().is_ok());
    }

    #[test]
    fn overlapping_local_drift_is_reported_as_field_paths() {
        let base = json!({"settings":{"log_level":"info"},"rooms":{}});
        let local = json!({"settings":{"log_level":"error"},"rooms":{}});
        let incoming = json!({"settings":{"log_level":"warn"},"rooms":{}});
        assert_eq!(
            merge_managed_projection(&base, &local, &incoming).unwrap_err(),
            vec!["settings.log_level"]
        );
    }

    #[test]
    fn unchanged_source_still_reports_local_changes_against_the_last_baseline() {
        let base = json!({"settings":{"log_level":"info"},"rooms":{}});
        let local = json!({"settings":{"log_level":"error"},"rooms":{}});
        let incoming = base.clone();
        let result = analyze_managed_projection(&base, &local, &incoming);
        assert_eq!(result.local_changes, vec!["settings.log_level"]);
        assert!(result.conflicts.is_empty());
        assert_eq!(result.merged, local);
    }

    #[test]
    fn omitted_source_values_retain_baseline_and_new_local_values() {
        let baseline = json!({
            "settings":{"log_level":"info"},
            "rooms":{"room-one":{"id":"room-one","name":"Office"}}
        });
        let current = json!({
            "settings":{"log_level":"error","queue_max_outstanding":47},
            "rooms":{
                "room-one":{"id":"room-one","name":"Study"},
                "room-two":{"id":"room-two","name":"Guest"}
            }
        });
        let incoming = json!({"settings":{},"rooms":{}});

        let effective = preserve_omitted_projection_values(&baseline, &current, &incoming).unwrap();
        assert_eq!(effective["settings"]["log_level"], "info");
        assert_eq!(effective["settings"]["queue_max_outstanding"], 47);
        assert_eq!(effective["rooms"]["room-one"]["name"], "Office");
        assert_eq!(effective["rooms"]["room-two"]["name"], "Guest");

        let merge = analyze_managed_projection(&baseline, &current, &effective);
        assert_eq!(merge.merged, current);
        assert!(merge.conflicts.is_empty());
        assert_eq!(
            merge.local_changes,
            vec!["rooms.room-one.name", "settings.log_level"]
        );
    }

    #[test]
    fn omitted_upstream_fields_and_rooms_preserve_local_values() {
        let base = json!({"settings":{"log_level":"info","history_retention":30},"rooms":{}});
        let local = json!({"settings":{"log_level":"info","history_retention":45},"rooms":{}});
        let incoming = json!({"settings":{"history_retention":30},"rooms":{}});

        let result = analyze_managed_projection(&base, &base, &incoming);
        assert_eq!(result.merged, base);
        assert!(result.local_changes.is_empty());
        assert!(result.conflicts.is_empty());

        let locally_edited_result = analyze_managed_projection(&base, &local, &incoming);
        assert_eq!(
            locally_edited_result.merged["settings"]["history_retention"],
            45
        );
        assert_eq!(
            locally_edited_result.local_changes,
            vec!["settings.history_retention"]
        );
        assert!(locally_edited_result.conflicts.is_empty());
    }

    #[test]
    fn canonical_service_payload_and_managed_projection_have_distinct_shapes() {
        let config = v2_config(json!([]), Value::Null);
        let payload = scoped_service_payload(&config, &SyncWriteScope::all_portable()).unwrap();
        let projection = managed_projection(&config, &SyncWriteScope::all_portable()).unwrap();

        assert_eq!(payload["source_schema_version"], config.source_version());
        assert_eq!(projection.as_object().unwrap().len(), 3);
        assert_eq!(projection["source_schema_version"], config.source_version());
        assert!(managed_projection_as_config(&projection).is_ok());

        let legacy_projection = json!({"settings":{"log_level":"warn"},"rooms":{}});
        assert_eq!(
            managed_projection_as_config(&legacy_projection)
                .unwrap()
                .source_version(),
            2
        );
    }

    #[test]
    fn projection_merge_ignores_source_version_metadata() {
        let base = json!({
            "source_schema_version":3,
            "settings":{"log_level":"info"},
            "rooms":{}
        });
        let incoming = json!({
            "source_schema_version":2,
            "settings":{"log_level":"warn"},
            "rooms":{}
        });

        let result = analyze_managed_projection(&base, &base, &incoming);

        assert!(result.local_changes.is_empty());
        assert!(result.conflicts.is_empty());
        assert_eq!(result.merged["source_schema_version"], 2);
        assert_eq!(result.merged["settings"]["log_level"], "warn");
        assert!(managed_projection_values_equal(
            &base,
            &json!({
                "source_schema_version":2,
                "settings":{"log_level":"info"},
                "rooms":{}
            })
        ));
    }

    #[test]
    fn managed_projection_round_trips_expanded_v3_room_icons() {
        let source = PortableConfig::parse(json!({
            "format":"somaris-config",
            "version":3,
            "settings":{"log_level":"info"},
            "rooms":[
                {
                    "id":"72cda742-9097-4481-b638-7b89beea9ea9",
                    "name":"Hallway",
                    "presentation":{"display_order":0,"color":"blue","icon":"entryway"}
                },
                {
                    "id":"31d0083d-e817-4df2-ab57-29e6418d5cb1",
                    "name":"Master Bedroom",
                    "presentation":{"display_order":1,"color":"amber","icon":"bedroom"}
                }
            ],
            "ui":{"theme":"auto","display_mode":"auto"}
        }))
        .unwrap();
        let projection = managed_projection(&source, &SyncWriteScope::all_portable()).unwrap();

        let restored = managed_projection_as_config(&projection)
            .expect("schema v3 room icons should survive the managed projection round-trip");

        assert_eq!(restored.source_version(), 3);
        assert!(restored.rooms.iter().any(|room| {
            room.name == "Hallway"
                && room.presentation.icon == Some(crate::rooms::RoomIcon::Entryway)
        }));
        assert!(restored.rooms.iter().any(|room| {
            room.name == "Master Bedroom"
                && room.presentation.icon == Some(crate::rooms::RoomIcon::Bedroom)
        }));
    }

    #[test]
    fn managed_projection_round_trip_preserves_legacy_source_digests() {
        let sources = [
            PortableConfig::parse(json!({
                "format":"somaris-config",
                "version":1,
                "settings":{"log_level":"warn"},
                "rooms":[{"id":"72cda742-9097-4481-b638-7b89beea9ea9","name":"Office"}]
            }))
            .unwrap(),
            v2_config(
                json!([{
                    "id":"31d0083d-e817-4df2-ab57-29e6418d5cb1",
                    "name":"Master Bedroom",
                    "presentation":{"display_order":1,"color":"green","icon":"rooms"}
                }]),
                json!({"theme":"dark"}),
            ),
        ];

        for source in sources {
            let expected_digest = service_digest(&source).unwrap();
            let projection = managed_projection(&source, &SyncWriteScope::all_portable()).unwrap();
            let restored = managed_projection_as_config(&projection).unwrap();

            assert_eq!(restored.source_version(), source.source_version());
            assert_eq!(service_digest(&restored).unwrap(), expected_digest);
        }
    }

    #[test]
    fn state_digests_require_canonical_lowercase_hex() {
        assert!(is_digest(&"abcdef0123456789".repeat(4)));
        assert!(!is_digest(&"ABCDEF0123456789".repeat(4)));
    }

    #[test]
    fn write_scope_rejects_unknown_setting_keys() {
        let scope = SyncWriteScope {
            settings: BTreeSet::from(["allowed_origins".to_owned()]),
            room_configuration: false,
        };
        assert_eq!(scope.validate(), Err(ConfigSyncError::InvalidScope));
    }

    #[test]
    fn durable_sync_state_is_versioned_and_fails_closed_when_corrupt() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("config-sync.json");
        let missing = ConfigSyncState::load(&path).unwrap();
        assert!(!missing.policy.enabled);
        missing.save(&path).unwrap();
        assert_eq!(ConfigSyncState::load(&path).unwrap(), missing);

        fs::write(
            &path,
            br#"{"version":2,"management_revision":0,"policy":{"enabled":false,"source_url":null,"scope":{"settings":[],"room_configuration":false},"approval":null},"status":"disabled","baseline":null,"last_source_sha256":null,"last_service_sha256":null,"last_checked_at":null,"last_successful_apply_at":null,"pending_intent":null}"#,
        )
        .unwrap();
        assert_eq!(
            ConfigSyncState::load(&path).unwrap_err(),
            ConfigSyncError::InvalidState
        );
    }

    #[cfg(unix)]
    #[test]
    fn durable_sync_state_load_does_not_follow_symlinks() {
        use std::os::unix::fs::symlink;

        let directory = tempfile::tempdir().unwrap();
        let target = directory.path().join("target.json");
        let link = directory.path().join("config-sync.json");
        fs::write(
            &target,
            serde_json::to_vec(&ConfigSyncState::default()).unwrap(),
        )
        .unwrap();
        symlink(&target, &link).unwrap();

        assert!(ConfigSyncState::load(&link).is_err());
    }

    #[test]
    fn durable_state_source_must_be_a_valid_public_raw_url_before_enable() {
        let state = ConfigSyncState {
            policy: ConfigSyncPolicy {
                enabled: true,
                source_url: Some("https://github.com/example/config".to_owned()),
                scope: SyncWriteScope::default(),
                approval: Some(ConfigSyncApproval {
                    source_sha256: "a".repeat(64),
                    service_sha256: "b".repeat(64),
                    settings_revision: 1,
                    management_revision: 1,
                }),
            },
            ..ConfigSyncState::default()
        };
        assert_eq!(
            state.validate().unwrap_err(),
            ConfigSyncError::InvalidSource
        );
    }

    #[test]
    fn durable_state_rejects_projection_values_outside_its_write_scope() {
        let state = ConfigSyncState {
            policy: ConfigSyncPolicy {
                scope: SyncWriteScope {
                    settings: BTreeSet::from(["log_level".to_owned()]),
                    room_configuration: false,
                },
                ..ConfigSyncPolicy::default()
            },
            baseline: Some(json!({
                "settings":{"log_level":"info","queue_max_outstanding":32},
                "rooms":{}
            })),
            ..ConfigSyncState::default()
        };

        assert_eq!(state.validate(), Err(ConfigSyncError::InvalidState));
    }

    #[test]
    fn durable_state_rejects_room_projection_id_mismatches() {
        let state = ConfigSyncState {
            policy: ConfigSyncPolicy {
                scope: SyncWriteScope {
                    settings: BTreeSet::new(),
                    room_configuration: true,
                },
                ..ConfigSyncPolicy::default()
            },
            baseline: Some(json!({
                "settings":{},
                "rooms":{"00000000-0000-4000-8000-000000000001":{
                    "id":"00000000-0000-4000-8000-000000000002",
                    "name":"Office"
                }}
            })),
            ..ConfigSyncState::default()
        };

        assert_eq!(state.validate(), Err(ConfigSyncError::InvalidState));
    }

    #[test]
    fn durable_state_rejects_malformed_digests_and_stale_pending_intents() {
        let malformed = ConfigSyncState {
            last_service_sha256: Some("not-a-sha256".to_owned()),
            ..ConfigSyncState::default()
        };
        assert_eq!(malformed.validate(), Err(ConfigSyncError::InvalidState));

        let stale_intent = ConfigSyncState {
            management_revision: 2,
            policy: ConfigSyncPolicy {
                enabled: true,
                source_url: Some(
                    "https://raw.githubusercontent.com/example/config/main/somaris.json".to_owned(),
                ),
                scope: SyncWriteScope::default(),
                approval: Some(ConfigSyncApproval {
                    source_sha256: "a".repeat(64),
                    service_sha256: "b".repeat(64),
                    settings_revision: 1,
                    management_revision: 2,
                }),
            },
            pending_intent: Some(ConfigSyncApplyIntent {
                source_sha256: "a".repeat(64),
                service_sha256: "b".repeat(64),
                managed_projection: json!({"settings":{},"rooms":{}}),
                baseline_projection: json!({"settings":{},"rooms":{}}),
                settings_revision: 1,
                management_revision: 1,
            }),
            ..ConfigSyncState::default()
        };
        assert_eq!(stale_intent.validate(), Err(ConfigSyncError::InvalidState));
    }
}
