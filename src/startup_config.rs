use std::{
    collections::BTreeSet,
    fs::OpenOptions,
    io::{self, Read},
    path::Path,
};

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use url::Url;

use crate::{
    config_sync::{ConfigHttpTransport, ConfigSyncError, RawConfigSource, ReqwestConfigTransport},
    rooms::{Room, RoomDirectory, RoomId, validate_room_name},
    simulator::SimulatorProfile,
};

pub const MAX_STARTUP_CONFIG_BYTES: usize = 64 * 1024;
const MAX_TEMPLATE_ROOMS: usize = 16;
const MAX_TEMPLATE_DEVICES: usize = 4;
const DEMO_DEVICE_IDS: [&str; MAX_TEMPLATE_DEVICES] =
    ["simulator-1", "simulator-2", "simulator-3", "simulator-4"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApplicationMode {
    Demo,
    Standard,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StartupSource {
    LegacyEnvironment,
    RemoteUrl,
    MountedFile,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TemplateStatus {
    BuiltInDefault,
    Configured,
    InvalidFallback,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StartupConfigStatus {
    pub source: StartupSource,
    pub revision: Option<String>,
    pub sha256: Option<String>,
    pub template_status: TemplateStatus,
    pub legacy_demo_override: bool,
}

impl StartupConfigStatus {
    pub fn legacy(legacy_demo_override: bool) -> Self {
        Self {
            source: StartupSource::LegacyEnvironment,
            revision: None,
            sha256: None,
            template_status: TemplateStatus::BuiltInDefault,
            legacy_demo_override,
        }
    }
}

#[derive(Debug, Clone)]
pub struct StartupSelection {
    pub mode: ApplicationMode,
    pub demo_template: DemoScenarioTemplate,
    pub status: StartupConfigStatus,
}

impl StartupSelection {
    pub fn demo_mode(&self, legacy_force_demo: bool) -> bool {
        legacy_force_demo || self.mode == ApplicationMode::Demo
    }
}

pub fn resolved_demo_mode(selection: Option<&StartupSelection>, legacy_force_demo: bool) -> bool {
    selection.map_or(legacy_force_demo, |selection| {
        selection.demo_mode(legacy_force_demo)
    })
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DemoScenarioTemplate {
    pub scenario_id: String,
    pub rooms: Vec<Room>,
    pub devices: Vec<DemoDeviceTemplate>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DemoDeviceTemplate {
    pub id: String,
    pub name: String,
    pub room_id: RoomId,
    pub position_closed_percent: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub simulator_profile: Option<SimulatorProfile>,
}

impl DemoScenarioTemplate {
    pub fn built_in() -> Self {
        let template: Self =
            serde_json::from_str(include_str!("../examples/demo-household-v1.json"))
                .expect("bundled demo household JSON must be valid");
        template
            .validate()
            .expect("bundled demo household JSON must satisfy its limits");
        template
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.scenario_id.is_empty()
            || self.scenario_id.len() > 64
            || !self
                .scenario_id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        {
            return Err("scenario_id must be a short stable identifier".into());
        }
        if self.rooms.is_empty() || self.rooms.len() > MAX_TEMPLATE_ROOMS {
            return Err(format!(
                "demo template must contain 1 to {MAX_TEMPLATE_ROOMS} rooms"
            ));
        }
        if self.devices.len() != MAX_TEMPLATE_DEVICES {
            return Err(format!(
                "demo template must define exactly {MAX_TEMPLATE_DEVICES} stable simulator IDs"
            ));
        }

        let mut room_ids = BTreeSet::new();
        let mut rooms = RoomDirectory::new();
        for room in &self.rooms {
            if !room_ids.insert(room.id) {
                return Err("demo template room IDs must be unique".into());
            }
            validate_room_name(&room.name).map_err(|error| error.to_string())?;
        }
        rooms
            .merge_imported(&self.rooms)
            .map_err(|error| error.to_string())?;

        let mut device_ids = BTreeSet::new();
        let mut names = BTreeSet::new();
        for device in &self.devices {
            if !DEMO_DEVICE_IDS.contains(&device.id.as_str()) || !device_ids.insert(&device.id) {
                return Err("demo template must use each stable simulator ID exactly once".into());
            }
            if device.name.trim().is_empty()
                || device.name.trim() != device.name
                || device.name.chars().count() > 64
                || device.name.chars().any(char::is_control)
            {
                return Err("demo device names must contain 1 to 64 printable characters".into());
            }
            if device.position_closed_percent > 100 {
                return Err("demo positions must stay between 0 and 100 percent closed".into());
            }
            if let Some(profile) = device.simulator_profile {
                profile.validate()?;
            }
            if !names.insert(device.name.to_lowercase()) {
                return Err("demo device names must be unique".into());
            }
            if !room_ids.contains(&device.room_id) {
                return Err("every demo device must refer to a template room".into());
            }
        }
        if device_ids.len() != DEMO_DEVICE_IDS.len() {
            return Err("demo template is missing a stable simulator ID".into());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct StartupConfigDocument {
    format: String,
    version: u32,
    revision: String,
    mode: ApplicationMode,
    #[serde(default)]
    demo_template: Option<Value>,
}

pub async fn load_configured_from_environment() -> io::Result<Option<StartupSelection>> {
    load_configured_source(
        std::env::var("SOMARIS_STARTUP_CONFIG_URL"),
        std::env::var_os("SOMARIS_STARTUP_CONFIG_FILE"),
    )
    .await
}

async fn load_configured_source(
    url_value: Result<String, std::env::VarError>,
    file: Option<std::ffi::OsString>,
) -> io::Result<Option<StartupSelection>> {
    let url = configured_startup_url(url_value)?;
    match (url, file) {
        (Some(_), Some(_)) => Err(invalid_config(
            "SOMARIS_STARTUP_CONFIG_URL and SOMARIS_STARTUP_CONFIG_FILE cannot both be set",
        )),
        (Some(url), None) => {
            let source = RawConfigSource::parse(&url).map_err(|_| {
                invalid_config("startup config URL is not an approved raw GitHub URL")
            })?;
            let transport = ReqwestConfigTransport::with_max_bytes(MAX_STARTUP_CONFIG_BYTES)
                .map_err(|_| {
                    invalid_config("could not configure bounded startup config transport")
                })?;
            load_remote(&source, &transport).await.map(Some)
        }
        (None, Some(path)) => load_file(Path::new(&path)).map(Some),
        (None, None) => Ok(None),
    }
}

fn configured_startup_url(value: Result<String, std::env::VarError>) -> io::Result<Option<String>> {
    match value {
        Ok(value) => Ok(Some(value)),
        Err(std::env::VarError::NotPresent) => Ok(None),
        Err(std::env::VarError::NotUnicode(_)) => Err(invalid_config(
            "SOMARIS_STARTUP_CONFIG_URL must be valid Unicode",
        )),
    }
}

pub async fn load_remote<T: ConfigHttpTransport + ?Sized>(
    source: &RawConfigSource,
    transport: &T,
) -> io::Result<StartupSelection> {
    if source.as_str().len() > 2_048
        || !source
            .as_str()
            .rsplit('/')
            .next()
            .is_some_and(|segment| segment.ends_with(".json"))
    {
        return Err(invalid_config(
            "startup config path must be a bounded JSON file URL",
        ));
    }
    let url =
        Url::parse(source.as_str()).map_err(|_| invalid_config("startup config URL is invalid"))?;
    let response = transport.get(&url).await.map_err(map_transport_error)?;
    if (300..400).contains(&response.status) {
        return Err(invalid_config("startup config redirects are not allowed"));
    }
    if response.status != 200 {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "required startup config did not return HTTP 200",
        ));
    }
    if !response
        .content_type
        .as_deref()
        .is_some_and(supported_json_content_type)
    {
        return Err(invalid_config(
            "startup config response is not JSON content",
        ));
    }
    parse_document(&response.body, StartupSource::RemoteUrl)
}

fn supported_json_content_type(value: &str) -> bool {
    let mut parts = value.split(';');
    let media_type = parts.next().unwrap_or_default().trim();
    if media_type.eq_ignore_ascii_case("application/json")
        || media_type
            .to_ascii_lowercase()
            .strip_prefix("application/")
            .is_some_and(|subtype| subtype.ends_with("+json"))
    {
        return parts.all(|part| {
            let Some((name, charset)) = part.trim().split_once('=') else {
                return false;
            };
            name.trim().eq_ignore_ascii_case("charset")
                && charset
                    .trim()
                    .trim_matches('"')
                    .eq_ignore_ascii_case("utf-8")
        });
    }
    media_type.eq_ignore_ascii_case("text/plain")
        && parts.all(|part| {
            let Some((name, charset)) = part.trim().split_once('=') else {
                return false;
            };
            name.trim().eq_ignore_ascii_case("charset")
                && charset
                    .trim()
                    .trim_matches('"')
                    .eq_ignore_ascii_case("utf-8")
        })
}

pub fn load_file(path: &Path) -> io::Result<StartupSelection> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    let mut file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return Err(invalid_config("startup config file must be a regular file"));
    }
    let mut bytes = Vec::new();
    file.by_ref()
        .take((MAX_STARTUP_CONFIG_BYTES + 1) as u64)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_STARTUP_CONFIG_BYTES {
        return Err(invalid_config("startup config exceeds the 64 KiB limit"));
    }
    parse_document(&bytes, StartupSource::MountedFile)
}

fn parse_document(bytes: &[u8], source: StartupSource) -> io::Result<StartupSelection> {
    if bytes.len() > MAX_STARTUP_CONFIG_BYTES {
        return Err(invalid_config("startup config exceeds the 64 KiB limit"));
    }
    let document: StartupConfigDocument = serde_json::from_slice(bytes)
        .map_err(|_| invalid_config("startup config JSON is malformed or has unknown fields"))?;
    if document.format != "somaris-startup-config" || document.version != 1 {
        return Err(invalid_config(
            "unsupported startup config format or version",
        ));
    }
    if document.revision.is_empty()
        || document.revision.len() > 64
        || !document
            .revision
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
    {
        return Err(invalid_config("startup config revision is invalid"));
    }
    let (demo_template, template_status) = match document.demo_template {
        Some(value) => {
            match serde_json::from_value::<DemoScenarioTemplate>(value).and_then(|template| {
                template
                    .validate()
                    .map_err(serde::de::Error::custom)
                    .map(|()| template)
            }) {
                Ok(template) => (template, TemplateStatus::Configured),
                Err(error) => {
                    tracing::warn!(%error, "Startup demo template is invalid; using the safe built-in template");
                    (
                        DemoScenarioTemplate::built_in(),
                        TemplateStatus::InvalidFallback,
                    )
                }
            }
        }
        None => (
            DemoScenarioTemplate::built_in(),
            TemplateStatus::BuiltInDefault,
        ),
    };
    let sha256 = hex::encode(Sha256::digest(bytes));
    Ok(StartupSelection {
        mode: document.mode,
        demo_template,
        status: StartupConfigStatus {
            source,
            revision: Some(document.revision),
            sha256: Some(sha256),
            template_status,
            legacy_demo_override: false,
        },
    })
}

fn map_transport_error(error: ConfigSyncError) -> io::Error {
    match error {
        ConfigSyncError::Network => io::Error::new(
            io::ErrorKind::TimedOut,
            "required startup config could not be fetched",
        ),
        ConfigSyncError::Redirect => invalid_config("startup config redirects are not allowed"),
        ConfigSyncError::TooLarge => invalid_config("startup config exceeds the 64 KiB limit"),
        _ => invalid_config("required startup config response was not valid JSON content"),
    }
}

fn invalid_config(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use std::ffi::OsString;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use crate::config_sync::RawHttpResponse;

    #[tokio::test]
    async fn absent_startup_source_is_legacy_but_non_unicode_url_fails_closed() {
        assert!(
            load_configured_source(Err(std::env::VarError::NotPresent), None)
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            load_configured_source(
                Err(std::env::VarError::NotUnicode(OsString::from(
                    "non-unicode environment value"
                ))),
                None,
            )
            .await
            .is_err()
        );
        assert_eq!(
            configured_startup_url(Ok(
                "https://raw.githubusercontent.com/org/repo/main/startup.json".into()
            ))
            .unwrap()
            .as_deref(),
            Some("https://raw.githubusercontent.com/org/repo/main/startup.json")
        );
    }

    fn document(mode: &str, template: &str) -> Vec<u8> {
        format!(
            r#"{{"format":"somaris-startup-config","version":1,"revision":"rev-42","mode":"{mode}","demo_template":{template}}}"#
        )
        .into_bytes()
    }

    struct StubTransport(Result<RawHttpResponse, ConfigSyncError>);

    #[async_trait]
    impl ConfigHttpTransport for StubTransport {
        async fn get(&self, _url: &Url) -> Result<RawHttpResponse, ConfigSyncError> {
            self.0.clone()
        }
    }

    fn response(status: u16, body: Vec<u8>) -> StubTransport {
        StubTransport(Ok(RawHttpResponse {
            status,
            content_type: Some("application/json".into()),
            retry_after: None,
            body,
        }))
    }

    struct CountingStartupTransport {
        calls: AtomicUsize,
        body: Vec<u8>,
    }

    #[async_trait]
    impl ConfigHttpTransport for CountingStartupTransport {
        async fn get(&self, _url: &Url) -> Result<RawHttpResponse, ConfigSyncError> {
            self.calls.fetch_add(1, Ordering::Relaxed);
            Ok(RawHttpResponse {
                status: 200,
                content_type: Some("application/json".into()),
                retry_after: None,
                body: self.body.clone(),
            })
        }
    }

    #[tokio::test]
    async fn startup_source_is_fetched_again_on_each_load_even_with_an_old_revision() {
        let source = RawConfigSource::parse(
            "https://raw.githubusercontent.com/CyanAutomation/somaris/main/startup.json",
        )
        .unwrap();
        let transport = CountingStartupTransport {
            calls: AtomicUsize::new(0),
            body: br#"{"format":"somaris-startup-config","version":1,"revision":"revision-from-years-ago","mode":"standard"}"#.to_vec(),
        };
        for _ in 0..2 {
            let selection = load_remote(&source, &transport).await.unwrap();
            assert_eq!(selection.mode, ApplicationMode::Standard);
            assert_eq!(
                selection.status.revision.as_deref(),
                Some("revision-from-years-ago")
            );
        }
        assert_eq!(transport.calls.load(Ordering::Relaxed), 2);
    }

    #[tokio::test]
    async fn accepts_demo_and_standard_modes_from_a_valid_remote_document() {
        let source = RawConfigSource::parse(
            "https://raw.githubusercontent.com/CyanAutomation/somaris/main/examples/somaris-startup-config-v1.json",
        )
        .unwrap();
        for (mode, expected) in [
            ("demo", ApplicationMode::Demo),
            ("standard", ApplicationMode::Standard),
        ] {
            let transport = response(200, document(mode, "null"));
            let selection = load_remote(&source, &transport).await.unwrap();
            assert_eq!(selection.mode, expected);
            assert_eq!(selection.status.revision.as_deref(), Some("rev-42"));
            assert_eq!(selection.status.sha256.as_deref().unwrap().len(), 64);
        }
    }

    #[tokio::test]
    async fn legacy_force_demo_wins_over_standard_startup_mode() {
        let selection = StartupSelection {
            mode: ApplicationMode::Standard,
            demo_template: DemoScenarioTemplate::built_in(),
            status: StartupConfigStatus::legacy(false),
        };
        assert!(selection.demo_mode(true));
        assert!(!selection.demo_mode(false));
    }

    #[test]
    fn absent_source_keeps_legacy_mode_behavior_and_startup_mode_is_restart_selection() {
        assert!(!resolved_demo_mode(None, false));
        assert!(resolved_demo_mode(None, true));
        let demo = StartupSelection {
            mode: ApplicationMode::Demo,
            demo_template: DemoScenarioTemplate::built_in(),
            status: StartupConfigStatus::legacy(false),
        };
        let standard = StartupSelection {
            mode: ApplicationMode::Standard,
            demo_template: DemoScenarioTemplate::built_in(),
            status: StartupConfigStatus::legacy(false),
        };
        assert!(resolved_demo_mode(Some(&demo), false));
        assert!(!resolved_demo_mode(Some(&standard), false));
        assert!(resolved_demo_mode(Some(&standard), true));
    }

    #[tokio::test]
    async fn rejects_redirects_offline_bad_status_and_oversized_responses() {
        let source = RawConfigSource::parse(
            "https://raw.githubusercontent.com/CyanAutomation/somaris/main/startup.json",
        )
        .unwrap();
        assert!(
            load_remote(&source, &response(302, Vec::new()))
                .await
                .is_err()
        );
        assert!(
            load_remote(&source, &response(503, Vec::new()))
                .await
                .is_err()
        );
        let mut wrong_content_type = response(200, document("standard", "null"));
        if let StubTransport(Ok(response)) = &mut wrong_content_type {
            response.content_type = Some("text/html".into());
        }
        assert!(load_remote(&source, &wrong_content_type).await.is_err());
        assert!(
            load_remote(&source, &StubTransport(Err(ConfigSyncError::Network)),)
                .await
                .is_err()
        );
        assert!(
            load_remote(
                &source,
                &response(200, vec![b' '; MAX_STARTUP_CONFIG_BYTES + 1]),
            )
            .await
            .is_err()
        );
    }

    #[test]
    fn timeless_documents_accept_old_revisions_and_reject_unknown_metadata_or_modes() {
        assert!(RawConfigSource::parse("https://example.com/user/repo/main/startup.json").is_err());
        assert!(
            RawConfigSource::parse(
                "https://raw.githubusercontent.com/CyanAutomation/somaris/main/../startup.json"
            )
            .is_err()
        );
        let old_revision = br#"{"format":"somaris-startup-config","version":1,"revision":"revision-from-years-ago","mode":"standard"}"#;
        let selection = parse_document(old_revision, StartupSource::MountedFile).unwrap();
        assert_eq!(selection.mode, ApplicationMode::Standard);
        assert_eq!(
            selection.status.revision.as_deref(),
            Some("revision-from-years-ago")
        );

        let removed_expiry_fields = br#"{"format":"somaris-startup-config","version":1,"revision":"rev-42","mode":"standard","issued_at":"2026-10-01T00:00:00Z","expires_at":"2026-10-02T00:00:00Z"}"#;
        assert!(parse_document(removed_expiry_fields, StartupSource::MountedFile).is_err());
        let unknown_field = br#"{"format":"somaris-startup-config","version":1,"revision":"rev-42","mode":"standard","hardware_enabled":true}"#;
        assert!(parse_document(unknown_field, StartupSource::MountedFile).is_err());
        let unknown_mode = br#"{"format":"somaris-startup-config","version":1,"revision":"rev-42","mode":"hardware_enabled"}"#;
        assert!(parse_document(unknown_mode, StartupSource::MountedFile).is_err());
        assert!(parse_document(b"{\"format\":", StartupSource::MountedFile).is_err());
    }

    #[test]
    fn invalid_optional_template_falls_back_without_changing_selected_mode() {
        let bytes = document(
            "standard",
            r#"{"scenario_id":"bad","rooms":[],"devices":[]}"#,
        );
        let selection = parse_document(&bytes, StartupSource::MountedFile).unwrap();
        assert_eq!(selection.mode, ApplicationMode::Standard);
        assert_eq!(
            selection.status.template_status,
            TemplateStatus::InvalidFallback
        );
        assert_eq!(selection.demo_template.devices.len(), MAX_TEMPLATE_DEVICES);
    }

    #[test]
    fn built_in_template_keeps_the_four_stable_devices_and_bounded_positions() {
        let template = DemoScenarioTemplate::built_in();
        template.validate().unwrap();
        assert_eq!(template.devices.len(), 4);
        assert!(
            template
                .devices
                .iter()
                .all(|device| device.simulator_profile.is_none())
        );
        assert_eq!(
            template
                .devices
                .iter()
                .map(|device| device.position_closed_percent)
                .collect::<Vec<_>>(),
            [75, 50, 100, 25]
        );
    }

    #[test]
    fn optional_simulator_profiles_are_typed_bounded_and_round_trip() {
        let mut template = DemoScenarioTemplate::built_in();
        template.devices[0].simulator_profile = Some(SimulatorProfile {
            wireless_profile: crate::simulator::WirelessProfile::AgentlabRealistic,
            battery_state: crate::simulator::BatteryState::ObservedSample,
            battery_percent_estimate: 42,
            travel_rate_percent_per_second: 3,
            ..SimulatorProfile::default()
        });
        template.validate().unwrap();

        let encoded = serde_json::to_value(&template).unwrap();
        let decoded: DemoScenarioTemplate = serde_json::from_value(encoded).unwrap();
        assert_eq!(
            decoded.devices[0].simulator_profile,
            template.devices[0].simulator_profile
        );
        assert!(decoded.devices[1].simulator_profile.is_none());

        template.devices[0]
            .simulator_profile
            .as_mut()
            .unwrap()
            .travel_rate_percent_per_second = 11;
        assert!(template.validate().is_err());
    }

    #[test]
    fn reads_a_mounted_file_and_reports_its_digest_and_revision() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("startup.json");
        let bytes = document("demo", "null");
        std::fs::write(&path, &bytes).unwrap();
        let selection = load_file(&path).unwrap();
        assert_eq!(selection.mode, ApplicationMode::Demo);
        assert_eq!(selection.status.source, StartupSource::MountedFile);
        assert_eq!(selection.status.revision.as_deref(), Some("rev-42"));
        assert_eq!(
            selection.status.sha256.as_deref(),
            Some(hex::encode(Sha256::digest(bytes)).as_str())
        );
    }

    #[cfg(unix)]
    #[test]
    fn mounted_file_rejects_symlinks_and_fifo_without_blocking() {
        use std::{ffi::CString, os::unix::ffi::OsStrExt, sync::mpsc, thread, time::Duration};

        let directory = tempfile::tempdir().unwrap();
        let regular = directory.path().join("regular.json");
        let link = directory.path().join("link.json");
        std::fs::write(&regular, document("standard", "null")).unwrap();
        std::os::unix::fs::symlink(&regular, &link).unwrap();
        assert!(load_file(&link).is_err());

        let fifo = directory.path().join("startup.fifo");
        let fifo_c = CString::new(fifo.as_os_str().as_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(fifo_c.as_ptr(), 0o600) }, 0);
        let worker_fifo = fifo.clone();
        let (send, receive) = mpsc::channel();
        let worker = thread::spawn(move || {
            send.send(load_file(&worker_fifo).map(|_| ())).unwrap();
        });
        match receive.recv_timeout(Duration::from_millis(250)) {
            Ok(result) => assert!(result.is_err()),
            Err(_) => {
                let writer = OpenOptions::new().write(true).open(&fifo).unwrap();
                drop(writer);
                let _ = receive
                    .recv_timeout(Duration::from_secs(1))
                    .expect("writer should unblock a FIFO open without O_NONBLOCK");
                worker.join().unwrap();
                panic!("mounted FIFO startup source blocked instead of failing promptly");
            }
        }
        worker.join().unwrap();
    }
}
