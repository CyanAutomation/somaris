use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::{rooms::Room, settings::SettingsDocument};

pub const PORTABLE_CONFIG_FORMAT: &str = "somaris-config";
pub const PORTABLE_CONFIG_VERSION: u32 = 1;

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
#[serde(deny_unknown_fields)]
pub struct PortableConfig {
    pub format: String,
    pub version: u32,
    #[serde(default)]
    pub settings: PortableSettings,
    #[serde(default)]
    pub rooms: Vec<Room>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SettingsImport {
    pub candidate: SettingsDocument,
    pub skipped_environment_settings: Vec<String>,
}

impl PortableConfig {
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
        }
    }

    pub fn validate_header(&self) -> Result<(), String> {
        if self.format != PORTABLE_CONFIG_FORMAT {
            return Err("This is not a Somaris configuration file.".to_owned());
        }
        if self.version != PORTABLE_CONFIG_VERSION {
            return Err(format!(
                "Unsupported Somaris configuration version {}; this service supports version {}",
                self.version, PORTABLE_CONFIG_VERSION
            ));
        }
        Ok(())
    }

    pub fn apply_saved_settings(
        &self,
        document: &SettingsDocument,
        environment: &HashMap<String, String>,
    ) -> Result<SettingsImport, String> {
        self.validate_header()?;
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

    use serde_json::json;

    use crate::{portable_config::PortableConfig, settings::SettingsDocument};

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
            assert!(serde_json::from_value::<PortableConfig>(value).is_err());
            assert!(baseline.is_empty());
        }
    }

    #[test]
    fn import_skips_destination_environment_values_and_validates_all_saved_values() {
        let config: PortableConfig = serde_json::from_value(json!({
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

        let valid: PortableConfig = serde_json::from_value(json!({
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
}
