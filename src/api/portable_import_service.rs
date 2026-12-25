use std::{collections::HashSet, io, path::PathBuf, sync::atomic::Ordering};

use axum::http::HeaderValue;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::sync::OwnedMutexGuard;

use crate::{
    portable_config::{PortableConfig, PortableUiPreferences},
    rooms::{Room, RoomDirectory, RoomError, RoomId},
    settings::{self, SettingsDocument, SettingsSnapshot},
};

use super::{
    ActivityKind, AppState, Inner, StagedFileTransaction, add_pending_restart,
    apply_runtime_settings, record_activity, serialize_durable_state, settings_etag,
};

#[derive(Debug, Clone, Serialize)]
pub(super) struct PortableConfigPreview {
    pub(super) source_schema_version: u32,
    pub(super) configuration_sha256: String,
    pub(super) setting_changes: Vec<PortableSettingChange>,
    pub(super) rooms_added: Vec<Room>,
    pub(super) rooms_renamed: Vec<PortableRoomRename>,
    pub(super) rooms_presentation_changed: Vec<PortableRoomPresentationChange>,
    pub(super) skipped_environment_settings: Vec<String>,
    pub(super) pending_restart: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) ui_preferences: Option<PortableUiPreferences>,
}

#[derive(Debug, Clone, Serialize)]
pub(super) struct PortableRoomPresentationChange {
    pub(super) id: RoomId,
    pub(super) name: String,
    pub(super) changes: Vec<PortableRoomPresentationFieldChange>,
}

#[derive(Debug, Clone, Serialize)]
pub(super) struct PortableRoomPresentationFieldChange {
    pub(super) key: String,
    pub(super) current: Value,
    pub(super) imported: Value,
}

#[derive(Debug, Clone, Serialize)]
pub(super) struct PortableSettingChange {
    pub(super) key: String,
    pub(super) current: Value,
    pub(super) imported: Value,
    pub(super) requires_restart: bool,
}

#[derive(Debug, Clone, Serialize)]
pub(super) struct PortableRoomRename {
    pub(super) id: RoomId,
    pub(super) current_name: String,
    pub(super) imported_name: String,
}

struct PreparedPortableImport {
    document: SettingsDocument,
    rooms: RoomDirectory,
    preview: PortableConfigPreview,
    settings: SettingsSnapshot,
}

struct PortableImportCommit {
    _configuration_guard: OwnedMutexGuard<()>,
    document: tokio::sync::OwnedRwLockWriteGuard<SettingsDocument>,
    inner: tokio::sync::OwnedMutexGuard<Inner>,
    imported_document: SettingsDocument,
    candidate_inner: Inner,
    preview: PortableConfigPreview,
    settings: SettingsSnapshot,
    files: Vec<(PathBuf, Vec<u8>)>,
    schedule_config_sync_check: bool,
}

#[derive(Debug)]
pub(super) enum PortableImportError {
    Invalid(String),
    Room(RoomError),
    Stale,
    StorageUnavailable,
    Serialization(String),
    Commit(io::Error),
}

pub(super) struct PortableImportService<'a> {
    state: &'a AppState,
}

impl<'a> PortableImportService<'a> {
    pub(super) fn new(state: &'a AppState) -> Self {
        Self { state }
    }

    pub(super) async fn preview(
        &self,
        config: &PortableConfig,
        if_match: &HeaderValue,
    ) -> Result<(PortableConfigPreview, HeaderValue), PortableImportError> {
        let document = self.state.settings_document.read().await;
        let inner = self.state.inner.lock().await;
        let current_config = PortableConfig::from_saved(
            &document,
            &self.state.settings_environment,
            inner.rooms.list(),
        );
        let etag = settings_etag(&current_config);
        if !super::if_match_satisfies(if_match, &etag) {
            return Err(PortableImportError::Stale);
        }
        let prepared = self.prepare(config, &document, &inner.rooms)?;
        Ok((prepared.preview, etag))
    }

    pub(super) async fn import(
        &self,
        config: &PortableConfig,
        if_match: &HeaderValue,
    ) -> Result<(PortableConfigPreview, HeaderValue), PortableImportError> {
        self.import_if(config, if_match, || true).await
    }

    pub(super) async fn import_if<F>(
        &self,
        config: &PortableConfig,
        if_match: &HeaderValue,
        can_commit: F,
    ) -> Result<(PortableConfigPreview, HeaderValue), PortableImportError>
    where
        F: Fn() -> bool,
    {
        self.import_if_internal(config, if_match, can_commit, false, true)
            .await
    }

    pub(super) async fn import_if_serialized_for_sync_apply<F>(
        &self,
        config: &PortableConfig,
        if_match: &HeaderValue,
        can_commit: F,
    ) -> Result<(PortableConfigPreview, HeaderValue), PortableImportError>
    where
        F: Fn() -> bool,
    {
        self.import_if_internal(config, if_match, can_commit, true, false)
            .await
    }

    async fn import_if_internal<F>(
        &self,
        config: &PortableConfig,
        if_match: &HeaderValue,
        can_commit: F,
        serialize_noop: bool,
        schedule_config_sync_check: bool,
    ) -> Result<(PortableConfigPreview, HeaderValue), PortableImportError>
    where
        F: Fn() -> bool,
    {
        let prepared = {
            let document = self.state.settings_document.read().await;
            let inner = self.state.inner.lock().await;
            let current_config = PortableConfig::from_saved(
                &document,
                &self.state.settings_environment,
                inner.rooms.list(),
            );
            let etag = settings_etag(&current_config);
            if !super::if_match_satisfies(if_match, &etag) {
                return Err(PortableImportError::Stale);
            }
            self.prepare(config, &document, &inner.rooms)?
        };
        self.commit_prepared(
            config,
            if_match,
            prepared,
            &can_commit,
            serialize_noop,
            schedule_config_sync_check,
        )
        .await
    }

    async fn commit_prepared<F>(
        &self,
        config: &PortableConfig,
        if_match: &HeaderValue,
        _prepared: PreparedPortableImport,
        can_commit: &F,
        serialize_noop: bool,
        schedule_config_sync_check: bool,
    ) -> Result<(PortableConfigPreview, HeaderValue), PortableImportError>
    where
        F: Fn() -> bool,
    {
        if !serialize_noop && !has_service_changes(&_prepared.preview) {
            if !can_commit() {
                return Err(PortableImportError::Stale);
            }
            let document = self.state.settings_document.read().await;
            let inner = self.state.inner.lock().await;
            let current_config = PortableConfig::from_saved(
                &document,
                &self.state.settings_environment,
                inner.rooms.list(),
            );
            let etag = settings_etag(&current_config);
            if !super::if_match_satisfies(if_match, &etag) {
                return Err(PortableImportError::Stale);
            }
            let current = self.prepare(config, &document, &inner.rooms)?;
            if has_service_changes(&current.preview) {
                return Err(PortableImportError::Stale);
            }
            return Ok((current.preview, etag));
        }

        // Every writer that can update persistent settings or runtime settings
        // takes this guard first. The settings and room snapshots are then
        // re-read together while their write locks are held.
        let configuration_guard = self
            .state
            .configuration_write_lock
            .clone()
            .lock_owned()
            .await;
        if !can_commit() {
            return Err(PortableImportError::Stale);
        }
        let document = self.state.settings_document.clone().write_owned().await;
        let inner = self.state.inner.clone().lock_owned().await;
        let current_config = PortableConfig::from_saved(
            &document,
            &self.state.settings_environment,
            inner.rooms.list(),
        );
        let current_etag = settings_etag(&current_config);
        if !super::if_match_satisfies(if_match, &current_etag) {
            return Err(PortableImportError::Stale);
        }

        // The portable ETag deliberately excludes non-portable settings. Rebuild
        // the candidate from the full, current document so those values survive
        // an edit that raced with the initial preview.
        let PreparedPortableImport {
            document: imported_document,
            rooms,
            preview,
            settings,
        } = self.prepare(config, &document, &inner.rooms)?;
        if !has_service_changes(&preview) {
            let next_config = PortableConfig::from_saved(
                &document,
                &self.state.settings_environment,
                inner.rooms.list(),
            );
            return Ok((preview, settings_etag(&next_config)));
        }

        let (Some(settings_path), Some(data_path)) =
            (&self.state.settings_path, &self.state.data_path)
        else {
            return Err(PortableImportError::StorageUnavailable);
        };
        let settings_bytes = serde_json::to_vec_pretty(&imported_document)
            .map_err(|error| PortableImportError::Serialization(error.to_string()))?;
        let mut candidate_inner = inner.clone();
        candidate_inner.rooms = rooms;
        candidate_inner.simulator_enabled = settings.values.simulator_enabled.value;
        record_portable_import_activity(&mut candidate_inner, &preview);
        let state_bytes =
            serialize_durable_state(&candidate_inner, self.state.history_storage_path.is_some())
                .map_err(|error| PortableImportError::Serialization(error.to_string()))?;
        let files = vec![
            (settings_path.clone(), settings_bytes),
            (data_path.clone(), state_bytes),
        ];

        // Keep the service snapshot stable through staging and commit. Move the
        // owned guards into a detached task so a disconnected HTTP client cannot
        // leave committed files out of sync with in-memory state.
        let state = self.state.clone();
        let commit = tokio::spawn(commit_portable_import_transaction(
            state,
            PortableImportCommit {
                _configuration_guard: configuration_guard,
                document,
                inner,
                imported_document,
                candidate_inner,
                preview,
                settings,
                files,
                schedule_config_sync_check,
            },
        ));
        match commit.await {
            Ok(Ok(result)) => Ok(result),
            Ok(Err(error)) => Err(PortableImportError::Commit(error)),
            Err(error) => Err(PortableImportError::Commit(io::Error::other(error))),
        }
    }

    fn prepare(
        &self,
        config: &PortableConfig,
        document: &SettingsDocument,
        current_rooms: &RoomDirectory,
    ) -> Result<PreparedPortableImport, PortableImportError> {
        let settings_import = config
            .apply_saved_settings(document, &self.state.settings_environment)
            .map_err(PortableImportError::Invalid)?;
        let mut imported_ids = HashSet::new();
        if config
            .rooms
            .iter()
            .any(|room| !imported_ids.insert(room.id))
        {
            return Err(PortableImportError::Invalid(
                "The configuration contains duplicate room IDs.".to_owned(),
            ));
        }
        let mut rooms = current_rooms.clone();
        rooms
            .merge_imported(&config.rooms)
            .map_err(PortableImportError::Room)?;
        let imported_settings = serde_json::to_value(&config.settings)
            .ok()
            .and_then(|value| value.as_object().cloned())
            .unwrap_or_default();
        let current_config = PortableConfig::from_saved(
            document,
            &self.state.settings_environment,
            current_rooms.list(),
        );
        let current_settings = serde_json::to_value(current_config.settings)
            .ok()
            .and_then(|value| value.as_object().cloned())
            .unwrap_or_default();
        let mut settings =
            settings::resolve(&settings_import.candidate, &self.state.settings_environment)
                .map_err(PortableImportError::Invalid)?;
        add_pending_restart(self.state, &mut settings);
        let setting_changes = imported_settings
            .iter()
            .filter(|(key, imported)| {
                !settings_import
                    .skipped_environment_settings
                    .iter()
                    .any(|skipped| skipped == *key)
                    && current_settings.get(*key) != Some(*imported)
            })
            .map(|(key, imported)| PortableSettingChange {
                key: key.clone(),
                current: current_settings.get(key).cloned().unwrap_or(Value::Null),
                imported: imported.clone(),
                requires_restart: settings.pending_restart.contains(key),
            })
            .collect::<Vec<_>>();
        let mut rooms_added = Vec::new();
        let mut rooms_renamed = Vec::new();
        let mut rooms_presentation_changed = Vec::new();
        for imported in &config.rooms {
            match current_rooms.get(imported.id) {
                None => rooms_added.push(imported.clone()),
                Some(current) => {
                    if current.name != imported.name {
                        rooms_renamed.push(PortableRoomRename {
                            id: imported.id,
                            current_name: current.name.clone(),
                            imported_name: imported.name.clone(),
                        });
                    }
                    let mut changes = Vec::new();
                    let merged_presentation = &rooms
                        .get(imported.id)
                        .expect("room exists after merge")
                        .presentation;
                    for (key, current, imported) in [
                        (
                            "display_order",
                            serde_json::to_value(current.presentation.display_order)
                                .unwrap_or(Value::Null),
                            serde_json::to_value(merged_presentation.display_order)
                                .unwrap_or(Value::Null),
                        ),
                        (
                            "color",
                            serde_json::to_value(current.presentation.color).unwrap_or(Value::Null),
                            serde_json::to_value(merged_presentation.color).unwrap_or(Value::Null),
                        ),
                        (
                            "icon",
                            serde_json::to_value(current.presentation.icon).unwrap_or(Value::Null),
                            serde_json::to_value(merged_presentation.icon).unwrap_or(Value::Null),
                        ),
                    ] {
                        if imported != current {
                            changes.push(PortableRoomPresentationFieldChange {
                                key: key.to_owned(),
                                current,
                                imported,
                            });
                        }
                    }
                    if !changes.is_empty() {
                        rooms_presentation_changed.push(PortableRoomPresentationChange {
                            id: imported.id,
                            name: rooms
                                .get(imported.id)
                                .expect("room exists after merge")
                                .name
                                .clone(),
                            changes,
                        });
                    }
                }
            }
        }
        rooms_added.sort_by(|left, right| left.name.cmp(&right.name));
        rooms_renamed.sort_by(|left, right| left.current_name.cmp(&right.current_name));
        rooms_presentation_changed.sort_by(|left, right| left.name.cmp(&right.name));
        let preview = PortableConfigPreview {
            source_schema_version: config.source_version(),
            configuration_sha256: hex::encode(Sha256::digest(
                serde_json::to_vec(config).unwrap_or_default(),
            )),
            setting_changes,
            rooms_added,
            rooms_renamed,
            rooms_presentation_changed,
            skipped_environment_settings: settings_import.skipped_environment_settings,
            pending_restart: settings.pending_restart.clone(),
            ui_preferences: config.ui.clone(),
        };
        Ok(PreparedPortableImport {
            document: settings_import.candidate,
            rooms,
            preview,
            settings,
        })
    }
}

fn has_service_changes(preview: &PortableConfigPreview) -> bool {
    !preview.setting_changes.is_empty()
        || !preview.rooms_added.is_empty()
        || !preview.rooms_renamed.is_empty()
        || !preview.rooms_presentation_changed.is_empty()
}

fn record_portable_import_activity(inner: &mut Inner, preview: &PortableConfigPreview) {
    for room in &preview.rooms_added {
        record_activity(
            inner,
            None,
            ActivityKind::RoomCreated,
            Some(room.name.clone()),
            None,
            None,
            Some("Imported configuration".into()),
        );
    }
    for room in &preview.rooms_renamed {
        record_activity(
            inner,
            None,
            ActivityKind::RoomRenamed,
            Some(room.current_name.clone()),
            None,
            None,
            Some(format!(
                "Renamed to {} · imported configuration",
                room.imported_name
            )),
        );
    }
    if !preview.setting_changes.is_empty() {
        record_activity(
            inner,
            None,
            ActivityKind::SettingsChanged,
            None,
            None,
            Some("updated".into()),
            Some(
                preview
                    .setting_changes
                    .iter()
                    .map(|change| change.key.as_str())
                    .collect::<Vec<_>>()
                    .join(", "),
            ),
        );
    }
}

async fn commit_portable_import_transaction(
    state: AppState,
    commit: PortableImportCommit,
) -> Result<(PortableConfigPreview, HeaderValue), io::Error> {
    let PortableImportCommit {
        _configuration_guard,
        mut document,
        mut inner,
        imported_document,
        candidate_inner,
        preview,
        settings,
        files,
        schedule_config_sync_check,
    } = commit;
    let cleanup =
        tokio::task::spawn_blocking(move || StagedFileTransaction::prepare(&files)?.commit())
            .await
            .map_err(io::Error::other)??;

    *document = imported_document;
    *inner = candidate_inner;
    let next_config =
        PortableConfig::from_saved(&document, &state.settings_environment, inner.rooms.list());
    let next_etag = settings_etag(&next_config);
    drop(inner);
    drop(document);
    state.state_changes.publish();
    apply_runtime_settings(&state, &settings).await;
    state.configuration_revision.fetch_add(1, Ordering::AcqRel);
    if schedule_config_sync_check {
        state.config_sync.notify_configuration_changed();
    } else {
        state
            .config_sync
            .notify_configuration_changed_from_sync_apply();
    }
    if let Err(error) = tokio::task::spawn_blocking(move || cleanup.cleanup()).await {
        tracing::warn!(%error, "Could not clean up committed portable configuration staging files");
    }
    Ok((preview, next_etag))
}

#[cfg(test)]
mod tests {
    use std::{collections::HashMap, fs};

    use serde_json::json;

    use super::*;

    async fn current_portable_etag(state: &AppState) -> HeaderValue {
        let document = state.settings_document.read().await;
        let inner = state.inner.lock().await;
        let config =
            PortableConfig::from_saved(&document, &state.settings_environment, inner.rooms.list());
        settings_etag(&config)
    }

    #[tokio::test]
    async fn import_reprepares_from_current_full_settings_after_a_manual_edit() {
        let directory = tempfile::tempdir().unwrap();
        let mut state = AppState::new();
        state.settings_path = Some(directory.path().join("settings.json"));
        state.data_path = Some(directory.path().join("state.json"));
        let config = PortableConfig::parse(json!({
            "format":"somaris-config",
            "version":1,
            "settings":{"queue_max_outstanding":41},
            "rooms":[]
        }))
        .unwrap();
        let service = PortableImportService::new(&state);
        let (etag, prepared) = {
            let document = state.settings_document.read().await;
            let inner = state.inner.lock().await;
            let current = PortableConfig::from_saved(
                &document,
                &state.settings_environment,
                inner.rooms.list(),
            );
            let etag = settings_etag(&current);
            let prepared = service.prepare(&config, &document, &inner.rooms).unwrap();
            (etag, prepared)
        };

        // This edit is not part of portable configuration and therefore does not alter
        // the portable ETag. The commit must merge against this current value.
        let allowed_origins = vec!["http://192.168.10.20:8080".to_owned()];
        state.settings_document.write().await.allowed_origins = Some(allowed_origins.clone());

        let (preview, _) = service
            .commit_prepared(&config, &etag, prepared, &|| true, false, true)
            .await
            .unwrap();
        assert_eq!(preview.setting_changes[0].imported, json!(41));
        let document = state.settings_document.read().await;
        assert_eq!(document.queue_max_outstanding, Some(41));
        assert_eq!(document.allowed_origins, Some(allowed_origins.clone()));
        let saved: Value =
            serde_json::from_slice(&fs::read(state.settings_path.as_ref().unwrap()).unwrap())
                .unwrap();
        assert_eq!(saved["allowed_origins"], json!(allowed_origins));
    }

    #[tokio::test]
    async fn committed_import_is_loaded_consistently_after_service_restart() {
        let directory = tempfile::tempdir().unwrap();
        let data_path = directory.path().join("state.json");
        let settings_path = directory.path().join("settings.json");
        let mut state = AppState::new();
        state.settings_path = Some(settings_path.clone());
        state.data_path = Some(data_path.clone());
        let room_id = RoomId::new();
        let config = PortableConfig::parse(json!({
            "format":"somaris-config",
            "version":2,
            "settings":{"queue_max_outstanding":43},
            "rooms":[{"id":room_id,"name":"Office"}]
        }))
        .unwrap();
        let etag = current_portable_etag(&state).await;

        PortableImportService::new(&state)
            .import(&config, &etag)
            .await
            .unwrap();

        let restarted = AppState::from_data_path_with_environment(data_path, HashMap::new())
            .await
            .unwrap();
        assert_eq!(
            restarted
                .settings_document
                .read()
                .await
                .queue_max_outstanding,
            Some(43)
        );
        assert_eq!(
            restarted
                .inner
                .lock()
                .await
                .rooms
                .get(room_id)
                .unwrap()
                .name,
            "Office"
        );
    }
}
