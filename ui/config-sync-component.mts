import {escapeHtml} from './escape.mjs';
import {renderButton} from './components.mjs';
import type {ConfigSyncManagementSnapshot} from './config-sync-settings.mjs';
import type {ConfigSyncSettingKey, ConfigSyncStatus} from './types.mjs';

const settingLabels:readonly {key:ConfigSyncSettingKey;label:string;note:string}[]=[
 {key:'simulator_enabled',label:'Simulators',note:'Changes simulated device availability.'},
 {key:'log_level',label:'Log level',note:'Controls service logging.'},
 {key:'history_api_enabled',label:'Blind history',note:'Enables or disables saved blind history.'},
 {key:'history_retention',label:'History retention',note:'Can prune older history when reduced.'},
 {key:'queue_max_outstanding',label:'Maximum outstanding commands',note:'Changes command queue capacity.'},
 {key:'queue_max_queued_per_device',label:'Queued commands per blind',note:'Changes per-device command queue capacity.'},
 {key:'adapter_concurrency',label:'Bluetooth concurrency',note:'Requires a service restart to take effect.'},
 {key:'adapter_scan_window_ms',label:'Bluetooth scan window',note:'Changes device discovery timing.'},
 {key:'queue_wait_timeout_seconds',label:'Queue wait timeout',note:'Changes how long commands can wait.'},
];

const statusLabels:Record<NonNullable<ConfigSyncManagementSnapshot['status']>['status'],string>={
 disabled:'Disabled',checking:'Checking',up_to_date:'Up to date',applied:'Applied',local_conflict:'Local changes',failed:'Failed',paused:'Paused',
};

const errorMessages:Record<string,string>={
 local_drift:'Local managed settings or rooms changed after the last applied baseline. They were kept.',
 local_conflict:'The source overlaps with local changes. Nothing was applied.',
 local_changes_preserved:'Git changes were applied. Other local changes were kept.',
 network_failed:'The source could not be reached. Somaris will retry later.',
 http_status:'The source returned an unsuccessful response. Somaris will retry when appropriate.',
 redirect_rejected:'The source redirected. Choose a direct raw file URL.',
 source_invalid_config:'The source is not a supported portable configuration.',
 commit_outcome_unknown:'A previous write has an unknown outcome. Sync is paused for manual reconciliation.',
};

export function renderConfigSyncSection({snapshot,demoMode,authenticated,authError}: {
 snapshot:ConfigSyncManagementSnapshot;demoMode:boolean;authenticated:boolean;authError:string|null;
}):string {
 const id='config-sync-heading';
 if(demoMode)return renderDemoSyncSection(id);
 if(!authenticated)return renderSignedOutSyncSection(id,authError);
 return renderAuthenticatedSyncSection(id,snapshot);
}

function renderDemoSyncSection(id:string):string {
 return `<section class="panel config-sync" aria-labelledby="${id}"><h3 id="${id}">Git configuration sync</h3><p class="notice">Configuration sync is unavailable in the hosted demo.</p></section>`;
}

function renderSignedOutSyncSection(id:string,authError:string|null):string {
 const error=authError?`<p class="message warn" role="alert">${escapeHtml(authError)}</p>`:'';
 return `<section class="panel config-sync" aria-labelledby="${id}"><h3 id="${id}">Git configuration sync</h3><p class="notice">Sign in as the Somaris administrator to preview and manage configuration sync. <a href="#settings/account">Open Account</a>.</p>${error}</section>`;
}

function renderAuthenticatedSyncSection(id:string,snapshot:ConfigSyncManagementSnapshot):string {
 const status=snapshot.status?renderStatus(snapshot):'<p class="subtle" role="status">Loading local sync status…</p>';
 const error=snapshot.error?`<p class="message warn" role="alert">${escapeHtml(snapshot.error)}</p>`:'';
 const preview=snapshot.preview?renderPreview(snapshot):'';
 return `<section class="panel config-sync" aria-labelledby="${id}">
  <h3 id="${id}">Git configuration sync</h3>
  <p class="subtle">Preview a public raw GitHub file and explicitly choose the settings or room configuration Somaris may apply. Omitted source values keep their current local values. This never moves blinds or restarts the service.</p>
  ${status}${error}${renderConfigSyncForm(snapshot)}${preview}${renderConfigSyncActions(snapshot)}
 </section>`;
}

function renderConfigSyncForm(snapshot:ConfigSyncManagementSnapshot):string {
 const scope=snapshot.scope;
 const source=escapeHtml(snapshot.sourceUrl);
 const pending=snapshot.pendingAction!==null;
 const disabled=pending?' disabled':'';
 const scopeInputs=settingLabels.map(({key,label,note})=>`<label class="config-sync-scope-item"><input type="checkbox" name="settings" value="${key}" data-config-sync-setting${scope.settings.includes(key)?' checked':''}${disabled}><span><strong>${label}</strong><small>${note}</small></span></label>`).join('');
 const noScope=scope.settings.length===0&&!scope.room_configuration;
 return `<form data-config-sync-preview>
   <label class="field" for="config-sync-source"><span>Public raw GitHub file URL</span><input id="config-sync-source" name="source_url" type="url" maxlength="2048" autocomplete="off" spellcheck="false" placeholder="https://raw.githubusercontent.com/owner/repo/main/somaris.json" value="${source}" required data-config-sync-source${disabled}></label>
   <fieldset class="config-sync-scope"${disabled}><legend>Allowed write scope</legend><p class="subtle">Nothing is selected by default. Deployment-managed settings are skipped by the server.</p><div class="config-sync-scope-grid">${scopeInputs}<label class="config-sync-scope-item"><input type="checkbox" name="room_configuration" value="true" data-config-sync-rooms${scope.room_configuration?' checked':''}${disabled}><span><strong>Room names and presentation</strong><small>Allows room creation, rename, color, icon, and display order. Existing assignments are unchanged.</small></span></label></div></fieldset>
   ${renderButton({label:pending&&snapshot.pendingAction==='preview'?'Previewing…':'Preview source',type:'submit',disabled:pending||noScope,dataAttribute:'data-config-sync-preview-submit'})}
  </form>`;
}

function renderConfigSyncActions(snapshot:ConfigSyncManagementSnapshot):string {
 const pending=snapshot.pendingAction!==null;
 return `${renderEnabledSyncActions(snapshot.status,pending,snapshot.pendingAction)}${renderEnableSyncAction(snapshot.canEnable,pending,snapshot.pendingAction)}`;
}

function renderEnabledSyncActions(status:ConfigSyncStatus|null,pending:boolean,action:ConfigSyncManagementSnapshot['pendingAction']):string {
 if(!status?.enabled)return '';
 const checkLabel=pending&&action==='checking'?'Queueing check…':'Check now';
 const pauseLabel=pending&&action==='pausing'?'Pausing…':'Pause sync';
 return `<div class="config-sync-actions">${renderButton({label:checkLabel,action:'config-sync-check',disabled:pending||status.status==='checking'})}${renderButton({label:pauseLabel,action:'config-sync-pause',variant:'secondary',disabled:pending})}</div>`;
}

function renderEnableSyncAction(canEnable:boolean,pending:boolean,action:ConfigSyncManagementSnapshot['pendingAction']):string {
 if(!canEnable)return '';
 const label=pending&&action==='enabling'?'Enabling…':'Enable automatic sync';
 return `<div class="config-sync-actions">${renderButton({label,action:'config-sync-enable',disabled:pending})}</div>`;
}

function renderStatus(snapshot:ConfigSyncManagementSnapshot):string {
 const status=snapshot.status;
 if(!status)return '<p class="subtle" role="status">Loading local sync status…</p>';
 return `<section class="config-sync-status" aria-label="Configuration sync status">${renderStatusLabel(status)}${renderStatusSource(status)}<p><strong>Allowed scope:</strong> ${escapeHtml(renderScopeLabel(status))}</p>${renderStatusTimes(status)}${renderStatusDigests(status)}${renderStatusNote(status)}</section>`;
}

function renderStatusLabel(status:ConfigSyncStatus):string {
 const label=statusLabels[status.status]||'Unknown';
 return `<p class="config-sync-status__state" data-config-sync-status="${escapeHtml(status.status)}"><strong>Status:</strong> ${label}</p>`;
}

function renderStatusSource(status:ConfigSyncStatus):string {
 if(!status.source_url)return '';
 return `<p><strong>Saved source:</strong> <code>${escapeHtml(status.source_url)}</code></p>`;
}

function renderScopeLabel(status:ConfigSyncStatus):string {
 const settings=status.scope.settings.map(key=>settingLabels.find(item=>item.key===key)?.label||key).join(', ')||'No settings';
 const rooms=status.scope.room_configuration?`${status.scope.settings.length?', ':''}room configuration`:'';
 return `${settings}${rooms}`;
}

function renderStatusTimes(status:ConfigSyncStatus):string {
 return `${timeRow('Last check',status.last_checked_at)}${timeRow('Last applied',status.last_successful_apply_at)}${timeRow('Next check',status.next_check_at)}`;
}

function renderStatusDigests(status:ConfigSyncStatus):string {
 return `${digestRow('Last source SHA-256',status.last_source_sha256)}${digestRow('Last service SHA-256',status.last_service_sha256)}`;
}

function digestRow(label:string,digest:string|null):string {
 if(!digest)return '';
 return `<p><strong>${label}:</strong> <code>${escapeHtml(digest)}</code></p>`;
}

function renderStatusNote(status:ConfigSyncStatus):string {
 if(!status.last_error_code)return '';
 const note=errorMessages[status.last_error_code]||'The last sync check did not complete. Review the source and try again.';
 return `<p class="message warn" role="status">${escapeHtml(note)}</p>`;
}

function timeRow(label:string,value:string|null):string {
 return `<p><strong>${label}:</strong> ${value?escapeHtml(new Date(value).toLocaleString()):'Not recorded'}</p>`;
}

function renderPreview(snapshot:ConfigSyncManagementSnapshot):string {
 const preview=snapshot.preview;
 if(!preview)return '';
 const changes=[
  ...preview.setting_changes.map(change=>`<li><strong>${escapeHtml(labelForSetting(change.key))}:</strong> ${escapeHtml(displayValue(change.current))} → ${escapeHtml(displayValue(change.imported))}${change.requires_restart?' <span class="badge warn">Restart pending</span>':''}</li>`),
  ...preview.rooms_added.map(room=>`<li><strong>Room added:</strong> ${escapeHtml(room.name)}</li>`),
  ...preview.rooms_renamed.map(room=>`<li><strong>Room renamed:</strong> ${escapeHtml(room.current_name)} → ${escapeHtml(room.imported_name)}</li>`),
  ...preview.rooms_presentation_changed.map(room=>`<li><strong>${escapeHtml(room.name)} presentation:</strong> ${room.changes.map(change=>`${escapeHtml(change.key)} ${escapeHtml(displayValue(change.current))} → ${escapeHtml(displayValue(change.imported))}`).join(', ')}</li>`),
 ];
 const lists=[
  listSection('Skipped deployment-managed settings',preview.skipped_environment_settings),
  listSection('Settings outside this write scope',preview.excluded_source_settings),
  listSection('Pending restart',preview.pending_restart),
  listSection('Local changes preserved',preview.local_changes),
  listSection('Conflicts',preview.conflicts,'warn'),
 ];
 const conflict=preview.conflicts.length>0;
 return `<section class="config-sync-preview" aria-labelledby="config-sync-preview-heading"><h4 id="config-sync-preview-heading">Server preview</h4><p><strong>Source schema:</strong> v${escapeHtml(String(preview.source_schema_version))}</p><p><strong>Raw source SHA-256:</strong> <code>${escapeHtml(preview.source_sha256)}</code></p><p><strong>Service SHA-256:</strong> <code>${escapeHtml(preview.service_sha256)}</code></p><p><strong>Configuration revision:</strong> ${escapeHtml(String(preview.settings_revision))}</p>${changes.length?`<h5>Changes (${changes.length})</h5><ul>${changes.join('')}</ul>`:'<p class="subtle">No service changes are needed for this scope.</p>'}${lists.join('')}${preview.ignored_browser_preferences?'<p class="subtle">Browser appearance preferences are ignored by service sync.</p>':''}${conflict?'<p class="message warn" role="status">Resolve local conflicts before enabling automatic sync.</p>':''}</section>`;
}

function listSection(label:string,values:readonly string[],tone=''):string {
 if(!values.length)return '';
 return `<section class="config-sync-preview__list${tone?` config-sync-preview__list--${tone}`:''}"><h5>${label}</h5><ul>${values.map(value=>`<li>${escapeHtml(value)}</li>`).join('')}</ul></section>`;
}

function labelForSetting(key:string):string {
 return settingLabels.find(item=>item.key===key)?.label||key;
}

function displayValue(value:unknown):string {
 if(value===null||value===undefined)return 'Not set';
 if(typeof value==='string')return value;
 if(typeof value==='number'||typeof value==='boolean')return String(value);
 return JSON.stringify(value);
}
