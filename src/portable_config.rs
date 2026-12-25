use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    rooms::{Room, RoomColor, RoomIcon, RoomPresentation},
    settings::SettingsDocument,
};

pub const PORTABLE_CONFIG_FORMAT: &str = "somaris-config";
pub const PORTABLE_CONFIG_VERSION: u32 = 3;
pub const PORTABLE_CONFIG_SUPPORTED_IMPORT_VERSIONS: &[u32] = &[1, 2, 3];
pub const MAX_PORTABLE_CONFIG_BYTES: usize = 1024 * 1024;
pub const MAX_PORTABLE_CONFIG_ROOMS: usize = 1_000;

/// Portable settings deliberately omit deployment and device-specific values.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct PortableSettings {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub simulator_enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub log_level: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub history_api_enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub history_retention: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queue_max_outstanding: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queue_max_queued_per_device: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub adapter_concurrency: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub adapter_scan_window_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queue_wait_timeout_seconds: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PortableTheme {
    Auto,
    Dark,
    Light,
    HighContrast,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PortableDisplayMode {
    Auto,
    Mobile,
    Panel,
    Desktop,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct PortableUiPreferences {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub theme: Option<PortableTheme>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_mode: Option<PortableDisplayMode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PortableConfig {
    pub format: String,
    pub version: u32,
    #[serde(default)]
    pub settings: PortableSettings,
    #[serde(default)]
    pub rooms: Vec<Room>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ui: Option<PortableUiPreferences>,
    #[serde(skip_serializing)]
    source_version: u32,
}

#[derive(Debug, Clone, Deserialize)]
struct PortableConfigHeader {
    format: String,
    version: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct PortableConfigV1 {
    format: String,
    version: u32,
    #[serde(default)]
    settings: PortableSettings,
    #[serde(default, deserialize_with = "deserialize_bounded_rooms")]
    rooms: Vec<PortableRoomV1>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct PortableConfigV2 {
    format: String,
    version: u32,
    #[serde(default)]
    settings: PortableSettings,
    #[serde(default, deserialize_with = "deserialize_bounded_rooms")]
    rooms: Vec<PortableRoomV2>,
    #[serde(default)]
    ui: Option<PortableUiPreferences>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct PortableConfigV3 {
    format: String,
    version: u32,
    #[serde(default)]
    settings: PortableSettings,
    #[serde(default, deserialize_with = "deserialize_bounded_rooms")]
    rooms: Vec<Room>,
    #[serde(default)]
    ui: Option<PortableUiPreferences>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PortableRoomIconV2 {
    Home,
    Rooms,
    Activity,
    Service,
    Display,
}

impl From<PortableRoomIconV2> for RoomIcon {
    fn from(value: PortableRoomIconV2) -> Self {
        match value {
            PortableRoomIconV2::Home => Self::Home,
            PortableRoomIconV2::Rooms => Self::Rooms,
            PortableRoomIconV2::Activity => Self::Activity,
            PortableRoomIconV2::Service => Self::Service,
            PortableRoomIconV2::Display => Self::Display,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct PortableRoomPresentationV2 {
    display_order: Option<u16>,
    color: Option<RoomColor>,
    icon: Option<PortableRoomIconV2>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct PortableRoomV2 {
    id: crate::rooms::RoomId,
    name: String,
    #[serde(default)]
    presentation: PortableRoomPresentationV2,
}

#[derive(Debug, Clone, Serialize)]
pub struct PortableConfigV2Export {
    pub format: String,
    pub version: u32,
    pub settings: PortableSettings,
    pub rooms: Vec<PortableRoomV2Export>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ui: Option<PortableUiPreferences>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PortableRoomV2Export {
    pub id: crate::rooms::RoomId,
    pub name: String,
    #[serde(skip_serializing_if = "portable_room_presentation_v2_export_is_empty")]
    pub presentation: PortableRoomPresentationV2Export,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct PortableRoomPresentationV2Export {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_order: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<RoomColor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<PortableRoomIconV2>,
}

fn portable_room_presentation_v2_export_is_empty(
    presentation: &PortableRoomPresentationV2Export,
) -> bool {
    presentation.display_order.is_none()
        && presentation.color.is_none()
        && presentation.icon.is_none()
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct PortableRoomV1 {
    id: crate::rooms::RoomId,
    name: String,
}

fn deserialize_bounded_rooms<'de, D, T>(deserializer: D) -> Result<Vec<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    let rooms = Vec::<T>::deserialize(deserializer)?;
    if rooms.len() > MAX_PORTABLE_CONFIG_ROOMS {
        return Err(serde::de::Error::custom(
            "configuration contains too many rooms",
        ));
    }
    Ok(rooms)
}

#[derive(Debug, Clone, Serialize)]
pub struct PortableConfigV1Export {
    pub format: String,
    pub version: u32,
    pub settings: PortableSettings,
    pub rooms: Vec<PortableRoomV1Export>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PortableRoomV1Export {
    pub id: crate::rooms::RoomId,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SettingsImport {
    pub candidate: SettingsDocument,
    pub skipped_environment_settings: Vec<String>,
}

impl PortableConfig {
    pub fn parse(value: Value) -> Result<Self, String> {
        let bytes = serde_json::to_vec(&value)
            .map_err(|_| "Configuration file must be valid JSON.".to_owned())?;
        Self::parse_bytes(&bytes)
    }

    pub fn parse_bytes(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() > MAX_PORTABLE_CONFIG_BYTES {
            return Err("Configuration file exceeds the 1 MiB import limit.".to_owned());
        }
        let header: PortableConfigHeader = serde_json::from_slice(bytes).map_err(|_| {
            "Configuration file must include a format and schema version.".to_owned()
        })?;
        if header.format != PORTABLE_CONFIG_FORMAT {
            return Err("This is not a Somaris configuration file.".to_owned());
        }

        match header.version {
            1 => {
                let parsed: PortableConfigV1 = serde_json::from_slice(bytes).map_err(|_| {
                    "The version 1 configuration contains unsupported or invalid fields.".to_owned()
                })?;
                if parsed.format != PORTABLE_CONFIG_FORMAT || parsed.version != 1 {
                    return Err(
                        "This is not a valid version 1 Somaris configuration file.".to_owned()
                    );
                }
                Ok(Self {
                    format: PORTABLE_CONFIG_FORMAT.to_owned(),
                    version: PORTABLE_CONFIG_VERSION,
                    settings: parsed.settings,
                    rooms: parsed
                        .rooms
                        .into_iter()
                        .map(|room| Room {
                            id: room.id,
                            name: room.name,
                            presentation: Default::default(),
                        })
                        .collect(),
                    ui: None,
                    source_version: 1,
                })
            }
            2 => {
                let parsed: PortableConfigV2 = serde_json::from_slice(bytes).map_err(|_| {
                    "The version 2 configuration contains unsupported or invalid fields.".to_owned()
                })?;
                if parsed.format != PORTABLE_CONFIG_FORMAT || parsed.version != 2 {
                    return Err(
                        "This is not a valid version 2 Somaris configuration file.".to_owned()
                    );
                }
                Ok(Self {
                    format: PORTABLE_CONFIG_FORMAT.to_owned(),
                    version: PORTABLE_CONFIG_VERSION,
                    settings: parsed.settings,
                    rooms: parsed
                        .rooms
                        .into_iter()
                        .map(|room| Room {
                            id: room.id,
                            name: room.name,
                            presentation: RoomPresentation {
                                display_order: room.presentation.display_order,
                                color: room.presentation.color,
                                icon: room.presentation.icon.map(Into::into),
                            },
                        })
                        .collect(),
                    ui: parsed.ui,
                    source_version: 2,
                })
            }
            3 => {
                let parsed: PortableConfigV3 = serde_json::from_slice(bytes).map_err(|_| {
                    "The version 3 configuration contains unsupported or invalid fields.".to_owned()
                })?;
                if parsed.format != PORTABLE_CONFIG_FORMAT || parsed.version != 3 {
                    return Err(
                        "This is not a valid version 3 Somaris configuration file.".to_owned()
                    );
                }
                Ok(Self {
                    format: PORTABLE_CONFIG_FORMAT.to_owned(),
                    version: PORTABLE_CONFIG_VERSION,
                    settings: parsed.settings,
                    rooms: parsed.rooms,
                    ui: parsed.ui,
                    source_version: 3,
                })
            }
            version => Err(format!(
                "Unsupported Somaris configuration schema version {version}; this service supports versions 1, 2, and 3."
            )),
        }
    }

    pub fn from_saved(
        document: &SettingsDocument,
        environment: &HashMap<String, String>,
        rooms: Vec<Room>,
    ) -> Self {
        macro_rules! saved_if_unmanaged {
            ($field:ident) => {
                if crate::settings::environment_override_for(stringify!($field), environment)
                    .is_none()
                {
                    document.$field.clone()
                } else {
                    None
                }
            };
        }
        Self {
            format: PORTABLE_CONFIG_FORMAT.to_owned(),
            version: PORTABLE_CONFIG_VERSION,
            settings: PortableSettings {
                simulator_enabled: saved_if_unmanaged!(simulator_enabled),
                log_level: saved_if_unmanaged!(log_level),
                history_api_enabled: saved_if_unmanaged!(history_api_enabled),
                history_retention: saved_if_unmanaged!(history_retention),
                queue_max_outstanding: saved_if_unmanaged!(queue_max_outstanding),
                queue_max_queued_per_device: saved_if_unmanaged!(queue_max_queued_per_device),
                adapter_concurrency: saved_if_unmanaged!(adapter_concurrency),
                adapter_scan_window_ms: saved_if_unmanaged!(adapter_scan_window_ms),
                queue_wait_timeout_seconds: saved_if_unmanaged!(queue_wait_timeout_seconds),
            },
            rooms,
            ui: None,
            source_version: PORTABLE_CONFIG_VERSION,
        }
    }

    pub fn source_version(&self) -> u32 {
        self.source_version
    }

    pub(crate) fn with_source_version(mut self, source_version: u32) -> Result<Self, String> {
        if !PORTABLE_CONFIG_SUPPORTED_IMPORT_VERSIONS.contains(&source_version) {
            return Err(format!(
                "Unsupported Somaris configuration schema version {source_version}."
            ));
        }
        self.source_version = source_version;
        Ok(self)
    }

    pub fn as_v1_export(&self) -> PortableConfigV1Export {
        PortableConfigV1Export {
            format: PORTABLE_CONFIG_FORMAT.to_owned(),
            version: 1,
            settings: self.settings.clone(),
            rooms: self
                .rooms
                .iter()
                .map(|room| PortableRoomV1Export {
                    id: room.id,
                    name: room.name.clone(),
                })
                .collect(),
        }
    }

    pub fn as_v2_export(&self) -> Result<PortableConfigV2Export, String> {
        let mut rooms = Vec::with_capacity(self.rooms.len());
        for room in &self.rooms {
            let icon = match room.presentation.icon {
                Some(RoomIcon::Home) => Some(PortableRoomIconV2::Home),
                Some(RoomIcon::Rooms) => Some(PortableRoomIconV2::Rooms),
                Some(RoomIcon::Activity) => Some(PortableRoomIconV2::Activity),
                Some(RoomIcon::Service) => Some(PortableRoomIconV2::Service),
                Some(RoomIcon::Display) => Some(PortableRoomIconV2::Display),
                Some(icon) => {
                    return Err(format!(
                        "Schema version 2 cannot represent the room icon {icon:?}; export schema version 3 instead."
                    ));
                }
                None => None,
            };
            rooms.push(PortableRoomV2Export {
                id: room.id,
                name: room.name.clone(),
                presentation: PortableRoomPresentationV2Export {
                    display_order: room.presentation.display_order,
                    color: room.presentation.color,
                    icon,
                },
            });
        }
        Ok(PortableConfigV2Export {
            format: PORTABLE_CONFIG_FORMAT.to_owned(),
            version: 2,
            settings: self.settings.clone(),
            rooms,
            ui: self.ui.clone(),
        })
    }

    pub fn apply_saved_settings(
        &self,
        document: &SettingsDocument,
        environment: &HashMap<String, String>,
    ) -> Result<SettingsImport, String> {
        let mut candidate = document.clone();
        let mut skipped = Vec::new();
        macro_rules! apply_if_unmanaged {
            ($field:ident) => {
                if let Some(value) = self.settings.$field.clone() {
                    if crate::settings::environment_override_for(stringify!($field), environment)
                        .is_some()
                    {
                        skipped.push(stringify!($field).to_owned());
                    } else {
                        candidate.$field = Some(value);
                    }
                }
            };
        }
        apply_if_unmanaged!(simulator_enabled);
        apply_if_unmanaged!(log_level);
        apply_if_unmanaged!(history_api_enabled);
        apply_if_unmanaged!(history_retention);
        apply_if_unmanaged!(queue_max_outstanding);
        apply_if_unmanaged!(queue_max_queued_per_device);
        apply_if_unmanaged!(adapter_concurrency);
        apply_if_unmanaged!(adapter_scan_window_ms);
        apply_if_unmanaged!(queue_wait_timeout_seconds);
        crate::settings::resolve(&candidate, environment)?;
        skipped.sort();
        Ok(SettingsImport {
            candidate,
            skipped_environment_settings: skipped,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use serde_json::{Value, json};

    use crate::{
        portable_config::PortableConfig,
        rooms::{RoomColor, RoomIcon},
        settings::SettingsDocument,
    };

    #[test]
    fn export_contains_only_saved_allowlisted_settings_and_room_records() {
        let document: SettingsDocument = serde_json::from_value(json!({
            "version": 1,
            "simulator_enabled": false,
            "allowed_origins": ["http://192.168.1.40:8080"],
            "log_level": "debug",
            "admin_username": "person@example.test",
            "api_token": "secret-token"
        }))
        .unwrap();
        let config = PortableConfig::from_saved(&document, &HashMap::new(), Vec::new());
        let value = serde_json::to_value(config).unwrap();
        assert_eq!(value["version"], 3);
        assert_eq!(value["settings"]["simulator_enabled"], false);
        assert_eq!(value["settings"]["log_level"], "debug");
        assert!(value["settings"].get("allowed_origins").is_none());
        assert!(value.get("admin_username").is_none());
        assert!(value.get("api_token").is_none());
        assert!(value.get("demo_mode").is_none());
    }

    #[test]
    fn export_omits_saved_values_controlled_by_the_source_environment() {
        let document: SettingsDocument = serde_json::from_value(json!({
            "version": 1,
            "simulator_enabled": false,
            "queue_max_outstanding": 200
        }))
        .unwrap();
        let environment = HashMap::from([("SOMARIS_SIMULATOR".to_owned(), "true".to_owned())]);
        let value = serde_json::to_value(PortableConfig::from_saved(
            &document,
            &environment,
            Vec::new(),
        ))
        .unwrap();
        assert!(value["settings"].get("simulator_enabled").is_none());
        assert_eq!(value["settings"]["queue_max_outstanding"], 200);
    }

    #[test]
    fn imports_reject_unknown_or_deployment_fields_before_any_settings_change() {
        let baseline = SettingsDocument::default();
        for value in [
            json!({"format":"somaris-config","version":1,"demo_mode":true}),
            json!({"format":"somaris-config","version":1,"settings":{"allowed_origins":["http://10.0.0.1"]}}),
            json!({"format":"somaris-config","version":1,"rooms":[{"id":"c7c1972a-9eb8-4bd5-b0bd-21feac1d8255","name":"Office","ip_address":"10.0.0.2"}]}),
        ] {
            assert!(PortableConfig::parse(value).is_err());
            assert!(baseline.is_empty());
        }
    }

    #[test]
    fn import_skips_destination_environment_values_and_validates_all_saved_values() {
        let config = PortableConfig::parse(json!({
            "format":"somaris-config",
            "version":1,
            "settings":{"simulator_enabled":false,"queue_max_outstanding":2000}
        }))
        .unwrap();
        let environment = HashMap::from([("SOMARIS_SIMULATOR".to_owned(), "true".to_owned())]);
        let result = config
            .apply_saved_settings(&SettingsDocument::default(), &environment)
            .unwrap_err();
        assert!(result.contains("queue_max_outstanding"));

        let valid = PortableConfig::parse(json!({
            "format":"somaris-config",
            "version":1,
            "settings":{"simulator_enabled":false,"queue_max_outstanding":200}
        }))
        .unwrap();
        let imported = valid
            .apply_saved_settings(&SettingsDocument::default(), &environment)
            .unwrap();
        assert_eq!(
            imported.skipped_environment_settings,
            vec!["simulator_enabled"]
        );
        assert_eq!(imported.candidate.simulator_enabled, None);
        assert_eq!(imported.candidate.queue_max_outstanding, Some(200));
    }

    #[test]
    fn v1_and_v2_schemas_normalize_and_keep_their_schema_specific_fields() {
        let v1 = PortableConfig::parse(json!({
            "format":"somaris-config",
            "version":1,
            "settings":{"log_level":"warn"},
            "rooms":[{"id":"c7c1972a-9eb8-4bd5-b0bd-21feac1d8255","name":"Office"}]
        }))
        .unwrap();
        assert_eq!(v1.source_version(), 1);
        assert_eq!(v1.version, 3);
        assert!(v1.ui.is_none());
        assert_eq!(v1.rooms[0].name, "Office");

        let v2 = PortableConfig::parse(json!({
            "format":"somaris-config",
            "version":2,
            "ui":{"theme":"high_contrast","display_mode":"panel"},
            "rooms":[{"id":"c7c1972a-9eb8-4bd5-b0bd-21feac1d8255","name":"Office","presentation":{"display_order":4,"color":"blue","icon":"home"}}]
        }))
        .unwrap();
        assert_eq!(v2.source_version(), 2);
        assert_eq!(v2.version, 3);
        assert_eq!(
            v2.ui.as_ref().unwrap().theme,
            Some(crate::portable_config::PortableTheme::HighContrast)
        );
        assert_eq!(
            v2.ui.as_ref().unwrap().display_mode,
            Some(crate::portable_config::PortableDisplayMode::Panel)
        );
        assert_eq!(v2.rooms[0].presentation.display_order, Some(4));
        assert_eq!(v2.rooms[0].presentation.color, Some(RoomColor::Blue));
        assert_eq!(v2.rooms[0].presentation.icon, Some(RoomIcon::Home));
        let v1_export = serde_json::to_value(v2.as_v1_export()).unwrap();
        assert!(v1_export["rooms"][0].get("presentation").is_none());
        let v2_export = serde_json::to_value(v2.as_v2_export().unwrap()).unwrap();
        assert_eq!(v2_export["version"], 2);
        assert_eq!(v2_export["rooms"][0]["presentation"]["icon"], "home");
        assert!(PortableConfig::parse(json!({
            "format":"somaris-config","version":1,
            "rooms":[{"id":"c7c1972a-9eb8-4bd5-b0bd-21feac1d8255","name":"Office","presentation":{"color":"blue"}}]
        })).is_err());
    }

    #[test]
    fn golden_config_fixtures_cover_v1_v2_and_invalid_room_metadata() {
        let v1_minimal: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/portable-config/v1-minimal.json"
        ))
        .unwrap();
        let v1_populated: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/portable-config/v1-populated.json"
        ))
        .unwrap();
        let v2_example: Value =
            serde_json::from_str(include_str!("../examples/portable-config-v2.json")).unwrap();
        let v3_example: Value =
            serde_json::from_str(include_str!("../examples/portable-config-v3.json")).unwrap();
        let invalid_room_metadata: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/portable-config/v2-invalid-room-field.json"
        ))
        .unwrap();

        assert_eq!(
            PortableConfig::parse(v1_minimal).unwrap().source_version(),
            1
        );
        let populated_v1 = PortableConfig::parse(v1_populated).unwrap();
        assert_eq!(populated_v1.source_version(), 1);
        assert_eq!(populated_v1.rooms[0].name, "Office");
        let populated_v2 = PortableConfig::parse(v2_example).unwrap();
        assert_eq!(populated_v2.source_version(), 2);
        assert_eq!(populated_v2.rooms.len(), 2);
        assert_eq!(populated_v2.rooms[0].presentation.display_order, Some(0));
        let populated_v3 = PortableConfig::parse(v3_example).unwrap();
        assert_eq!(populated_v3.source_version(), 3);
        assert_eq!(populated_v3.rooms.len(), 6);
        assert_eq!(
            populated_v3.rooms[0].presentation.icon,
            Some(RoomIcon::Bedroom)
        );
        assert!(PortableConfig::parse(invalid_room_metadata).is_err());
    }

    #[test]
    fn v3_accepts_room_icons_while_v2_keeps_its_original_enum() {
        let icons = [
            "bedroom",
            "living_room",
            "kitchen",
            "bathroom",
            "office",
            "entryway",
        ];
        let rooms = icons
            .iter()
            .enumerate()
            .map(|(index, icon)| {
                json!({
                    "id":format!("c7c1972a-9eb8-4bd5-b0bd-21feac1d82{index:02x}"),
                    "name":format!("Example {index}"),
                    "presentation":{"icon":icon}
                })
            })
            .collect::<Vec<_>>();
        let v3 = PortableConfig::parse(json!({
            "format":"somaris-config",
            "version":3,
            "rooms":rooms
        }))
        .unwrap();
        assert_eq!(v3.source_version(), 3);
        assert_eq!(v3.version, 3);
        assert_eq!(v3.rooms.len(), icons.len());

        let v2_with_new_icon = PortableConfig::parse(json!({
            "format":"somaris-config",
            "version":2,
            "rooms":[{
                "id":"c7c1972a-9eb8-4bd5-b0bd-21feac1d8255",
                "name":"Bedroom",
                "presentation":{"icon":"bedroom"}
            }]
        }));
        assert!(v2_with_new_icon.is_err());
        assert!(v3.as_v2_export().is_err());
    }

    #[test]
    fn unsupported_schema_versions_name_the_supported_versions() {
        let error = PortableConfig::parse(json!({
            "format":"somaris-config",
            "version":4,
            "settings":{"future_setting":true}
        }))
        .unwrap_err();
        assert!(error.contains("schema version 4"));
        assert!(error.contains("versions 1, 2, and 3"));
    }

    #[test]
    fn portable_config_rejects_oversized_json_before_schema_deserialization() {
        let value = json!({
            "format":"somaris-config",
            "version":3,
            "settings":{"log_level":"x".repeat(1024 * 1024 + 1)}
        });

        assert!(PortableConfig::parse(value).is_err());
    }

    #[test]
    fn portable_config_rejects_room_lists_over_the_import_limit() {
        let room = json!({
            "id":"c7c1972a-9eb8-4bd5-b0bd-21feac1d8255",
            "name":"Office"
        });
        for version in [1, 2] {
            let accepted = PortableConfig::parse(json!({
                "format":"somaris-config",
                "version":version,
                "rooms":vec![room.clone(); 1000]
            }))
            .unwrap();
            assert_eq!(accepted.rooms.len(), 1000);

            let rejected = PortableConfig::parse(json!({
                "format":"somaris-config",
                "version":version,
                "rooms":vec![room.clone(); 1001]
            }));
            assert!(rejected.is_err());
        }
    }

    #[test]
    fn schema_versions_remain_strict_and_validate_ui_enums() {
        for value in [
            json!({"format":"somaris-config","version":1,"ui":{"theme":"dark"}}),
            json!({"format":"somaris-config","version":2,"ui":{"theme":"ultraviolet"}}),
            json!({"format":"somaris-config","version":2,"ui":{"theme":"dark","future":true}}),
            json!({"format":"somaris-config","version":2,"future":true}),
            json!({"format":"somaris-config","version":2,"rooms":[{"id":"c7c1972a-9eb8-4bd5-b0bd-21feac1d8255","name":"Office","presentation":{"color":"chartreuse"}}]}),
            json!({"format":"somaris-config","version":2,"rooms":[{"id":"c7c1972a-9eb8-4bd5-b0bd-21feac1d8255","name":"Office","presentation":{"display_order":65536}}]}),
            json!({"format":"somaris-config","version":2,"rooms":[{"id":"c7c1972a-9eb8-4bd5-b0bd-21feac1d8255","name":"Office","presentation":{"future":true}}]}),
        ] {
            assert!(PortableConfig::parse(value).is_err());
        }
    }
}
