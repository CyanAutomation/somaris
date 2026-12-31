import {
  movementStatusFromPositions,
  renderBackButton,
  renderBlindStatus,
  renderInfoGrid,
  renderPageHeader,
  renderPasswordField,
  renderTextField,
  renderPortableConfigImport,
  renderButton,
  renderSectionNavigation,
  renderServiceHealthSummary,
  renderThemePreferenceControl,
} from './components.mjs';
import {escapeHtml} from './escape.mjs';
import {renderFreshness,renderPwaStatus,type PwaStatus} from './primitives.mjs';
import {renderConfigSyncSection} from './config-sync-component.mjs';
import type {ConfigSyncManagementSnapshot} from './config-sync-settings.mjs';
import type {AdminAuthStatus, Diagnostics, PortableConfigPreview, SettingsSnapshot, SetupChecks, Simulator} from './types.mjs';

export type SettingsView='device'|'service'|'health'|'backup'|'account'|'maintenance'|'developer';

const sectionItems:readonly {view:SettingsView;label:string}[]=[
 {view:'device',label:'This device'},
 {view:'service',label:'Service'},
 {view:'health',label:'System health'},
 {view:'backup',label:'Backup & restore'},
 {view:'account',label:'Account'},
 {view:'maintenance',label:'Maintenance'},
 {view:'developer',label:'Developer'},
];

export function renderSettingsPage({
  themePreference,
  displayPreference,
  pwaStatus=null,
  demoMode,
  panelMode=false,
  diagnostics,
  simulators,
  managedCount,
  serviceError,
  serverSettings,
  serverSettingsError,
  adminAuth,
  adminAuthError,
  setupChecks,
  portableConfigPreview = null,
  portableConfigPreviewReady = false,
  portableConfigFileName = null,
  portableConfigSourceUrl = '',
  portableConfigSourceMode='file',
  portableConfigError = null,
  portableConfigPreviewPending = false,
  portableConfigCanApply = false,
  portableConfigImporting = false,
  portableConfigState='idle',
  portableConfigResult=null,
  configSyncSnapshot=null,
  view='device',
  serviceDraft=null,
  serviceHasChanges=false,
  serviceFormInvalid=false,
  serviceSaveStatus=null,
  serviceSaving=false,
  advancedExpanded=false,
  lastCheckedAt=null,
  diagnosticsCheckedAt=null,
  diagnosticsCheckError=null,
  setupChecksCheckedAt=null,
  setupChecksError=null,
}: {
  themePreference: string;
  displayPreference: string;
  pwaStatus?:PwaStatus|null;
  demoMode: boolean;
  panelMode?:boolean;
  diagnostics: Diagnostics | null;
  simulators: Simulator[] | null;
  managedCount: number;
  serviceError: string | null;
  serverSettings: SettingsSnapshot | null;
  serverSettingsError: string | null;
  adminAuth: AdminAuthStatus | null;
  adminAuthError: string | null;
  setupChecks: SetupChecks | null;
  portableConfigPreview?:PortableConfigPreview|null;
  portableConfigPreviewReady?:boolean;
  portableConfigFileName?:string|null;
  portableConfigSourceUrl?:string;
  portableConfigSourceMode?:'file'|'url';
  portableConfigError?:string|null;
  portableConfigPreviewPending?:boolean;
  portableConfigCanApply?:boolean;
  portableConfigImporting?:boolean;
  portableConfigState?:'idle'|'selected'|'preparing'|'preview'|'applying'|'applied'|'failed'|'session-expired';
  portableConfigResult?:string|null;
  configSyncSnapshot?:ConfigSyncManagementSnapshot|null;
  view?:SettingsView;
  serviceDraft?:Record<string,string>|null;
  serviceHasChanges?:boolean;
  serviceFormInvalid?:boolean;
  serviceSaveStatus?:string|null;
  serviceSaving?:boolean;
  advancedExpanded?:boolean;
  /** Backward-compatible alias used by older callers. */
  lastCheckedAt?:string|null;
  diagnosticsCheckedAt?:string|null;
  diagnosticsCheckError?:string|null;
  setupChecksCheckedAt?:string|null;
  setupChecksError?:string|null;
}): string {
  const serviceStatusCheckedAt=diagnosticsCheckedAt??lastCheckedAt;
  const health=healthSummary({demoMode,diagnostics,serviceError,setupChecks,diagnosticsCheckedAt:serviceStatusCheckedAt,setupChecksCheckedAt,setupChecksError});
  const sectionNavigation=renderSectionNavigation({
    label:'Settings sections',
    className:'settings-section-nav',
    activeHref:`#settings/${view}`,
    items:sectionItems.filter(item=>item.view!=='developer'||serverSettings?.values.simulator_enabled.value!==false).map(item=>({
      href:`#settings/${item.view}`,
      label:item.view==='health'&&health.label==='Publishing configuration unconfirmed'?'System health · Publishing unknown':item.view==='health'&&health.tone!=='good'?'System health · Needs attention':item.label,
      icon:item.view==='health'&&health.tone!=='good'?'warning':undefined,
    })),
  });
  const views:Record<SettingsView,{title:string;description:string;content:string}>={
   device:{title:'This device',description:'Choose a theme and display layout for this screen.',content:renderThemePreferenceControl(themePreference,displayPreference,false)+(panelMode&&!demoMode?`<section class="panel panel-device-management" aria-labelledby="panel-device-management-heading"><div><h2 id="panel-device-management-heading">Blind management</h2><p>Add a blind to this Somaris controller.</p></div>${renderButton({label:'Add a blind',accessibleLabel:'Add a blind',action:'add',icon:'add'})}</section>`:'')+(pwaStatus?renderPwaStatus(pwaStatus):'')},
   service:{title:'Service',description:'Review effective settings. Deployment-managed values are read-only here.',content:renderServiceSettings({settings:serverSettings,demoMode,adminAuth,serverSettingsError,draft:serviceDraft,hasChanges:serviceHasChanges,invalid:serviceFormInvalid,saveStatus:serviceSaveStatus,saving:serviceSaving,advancedExpanded})},
   health:{title:'System health',description:'Review recent service responses and host setup checks. Passing checks do not prove that a blind control path is reachable.',content:renderSystemHealth({demoMode,diagnostics,setupChecks,diagnosticsCheckedAt:serviceStatusCheckedAt,diagnosticsCheckError,setupChecksCheckedAt,setupChecksError,summary:health})},
   backup:{title:'Backup & restore',description:'Export or preview portable settings and room names. Physical assignments are not included.',content:renderBackup({demoMode,adminAuth,adminAuthError,portableConfigPreview,portableConfigPreviewReady,portableConfigFileName,portableConfigSourceUrl,portableConfigSourceMode,portableConfigError,portableConfigPreviewPending,portableConfigCanApply,portableConfigImporting,portableConfigState,portableConfigResult,configSyncSnapshot})},
   account:{title:'Account',description:'Set or update access to service settings.',content:renderAccount({demoMode,adminAuth,adminAuthError})},
   maintenance:{title:'Maintenance',description:'Restore settings managed in Somaris or request a supervised restart.',content:renderMaintenance({demoMode,adminAuth,serverSettings})},
   developer:{title:'Developer',description:'Use simulator controls when this service has simulated blinds enabled.',content:renderDeveloper({demoMode,simulators,serverSettings})},
  };
  const selected=views[view]??views.device;
  return `${renderPageHeader({title:'Settings',description:'Device appearance and Somaris service controls.',backMarkup:renderBackButton()})}<div class="settings-layout">${sectionNavigation}<section class="settings-view" aria-labelledby="settings-view-heading"><h2 id="settings-view-heading" tabindex="-1" data-settings-heading data-route-heading>${escapeHtml(selected.title)}</h2><p class="settings-view__intro">${escapeHtml(selected.description)}</p>${selected.content}</section></div>`;
}

function renderServiceSettings({settings,demoMode,adminAuth,serverSettingsError,draft,hasChanges,invalid,saveStatus,saving,advancedExpanded}: {
 settings:SettingsSnapshot|null;demoMode:boolean;adminAuth:AdminAuthStatus|null;serverSettingsError:string|null;
 draft:Record<string,string>|null;hasChanges:boolean;invalid:boolean;saveStatus:string|null;saving:boolean;advancedExpanded:boolean;
}): string {
  if(serverSettingsError)return `<p class="message warn" role="alert">${escapeHtml(serverSettingsError)}</p>`;
  if(!settings)return '<p class="subtle" role="status">Loading service settings…</p>';
  const rows = [
    ['simulator_enabled','Simulated blinds',settings.values.simulator_enabled,'boolean'],
    ['allowed_origins','Allowed browser origins',settings.values.allowed_origins,'origins'],
    ['log_level','Log level',settings.values.log_level,'log_level'],
    ['history_api_enabled','Keep blind history',settings.values.history_api_enabled,'boolean'],
    ['history_retention','History retention',settings.values.history_retention,'number'],
    ['queue_max_outstanding','Maximum outstanding commands',settings.values.queue_max_outstanding,'number'],
    ['queue_max_queued_per_device','Maximum queued commands per blind',settings.values.queue_max_queued_per_device,'number'],
    ['adapter_concurrency','Simultaneous Bluetooth operations',settings.values.adapter_concurrency,'number'],
    ['adapter_scan_window_ms','Bluetooth scan window',settings.values.adapter_scan_window_ms,'number'],
    ['queue_wait_timeout_seconds','Queue wait timeout',settings.values.queue_wait_timeout_seconds,'number'],
  ] as const;
  const authenticated = adminAuth?.authenticated === true;
  const renderRow = ([key,label,setting,kind]: typeof rows[number]): string => renderServiceSettingsRow({
    key,label,setting,kind,draft,authenticated,demoMode,historyEnabledValue:settings.values.history_api_enabled.value,
  });
  const lockedCount=rows.filter(([, ,setting])=>setting.locked||setting.source==='env').length;
  const summary=lockedCount?`${lockedCount} ${lockedCount===1?'setting is':'settings are'} managed by this deployment.`:'All service settings are managed from this page.';
  const statusText=saveStatus||(hasChanges?'Unsaved changes':'');
  const status=`<p class="settings-draft-status" role="status">${escapeHtml(statusText)}</p>`;
  const content=demoMode?'<p class="notice">The hosted demo is read-only. These service values are shown for reference and cannot be changed here.</p>':!authenticated?'<p class="notice">Sign in as the Somaris administrator to edit service settings. <a href="#settings/account">Open Account</a>.</p>':'';
  const group=(label:string,items:readonly (typeof rows[number])[])=>`<section class="settings-group"><h3>${label}</h3><div class="settings-rows">${items.map(renderRow).join('')}</div></section>`;
  const settingsRows=`${group('Service and access',rows.slice(0,3))}${group('Blind history',rows.slice(3,5))}<details class="settings-advanced" data-settings-advanced${advancedExpanded?' open':''}><summary>Advanced settings</summary>${group('Command queue', [rows[5],rows[6],rows[9]])}${group('Bluetooth',rows.slice(7,9))}</details>`;
  const form=authenticated&&!demoMode?`<form data-service-settings>${settingsRows}<div class="settings-save-bar">${status}<div class="settings-actions"><button class="button" type="submit" data-service-save${!hasChanges||invalid||saving?' disabled':''}>${saving?'Saving…':'Save changes'}</button><button class="button secondary" type="button" data-action="settings-discard"${!hasChanges?' disabled':''}>Discard</button></div></div></form>`:`<div class="settings-rows">${settingsRows}</div>`;
  return `<section class="panel settings-service-config">${content}<p class="settings-lock-summary">${escapeHtml(summary)} <a href="#settings/maintenance">Maintenance actions</a> are separate.</p>${form}</section>`;
}

type ServiceSettingKey=keyof SettingsSnapshot['values'];
type ServiceSetting=SettingsSnapshot['values'][ServiceSettingKey];
function renderServiceSettingsRow({key,label,setting,kind,draft,authenticated,demoMode,historyEnabledValue}: {
 key:ServiceSettingKey;label:string;setting:ServiceSetting;kind:string;draft:Record<string,string>|null;
 authenticated:boolean;demoMode:boolean;historyEnabledValue:boolean;
}):string {
 const editable=authenticated&&!demoMode&&!setting.locked;
 const value=draft?.[key]??setting.value;
 const historyEnabled=valueAsBoolean(draft?.history_api_enabled??historyEnabledValue);
 const retentionInactive=key==='history_retention'&&!historyEnabled;
 const labelId=`setting-label-${key}`;
 const helpId=`setting-help-${key}`;
 const helpText=settingHelpText(key,setting.constraints,draft?.history_api_enabled??historyEnabledValue);
 const lock=renderServiceSettingLock(setting);
 const className=`settings-row${editable?' settings-row--editable':''}${retentionInactive?' settings-row--inactive':''}`;
 const stateAttributes=`${setting.locked?' data-locked="true"':''}${retentionInactive?' data-inactive="true"':''}`;
 return `<div class="${className}" data-setting="${key}"${stateAttributes}><div><div class="settings-row__heading" id="${labelId}"><strong>${escapeHtml(label)}</strong>${lock}</div>${renderServiceSettingControl({editable,key,kind,value,labelId,helpId,unit:serviceSettingUnit(key),disabled:retentionInactive,setting})}${renderServiceSettingHelpMarkup({key,helpId,helpText,setting})}${renderSettingSourceDetails(key,setting)}</div></div>`;
}

function renderServiceSettingLock(setting:ServiceSetting):string {
 return setting.locked||setting.source==='env'?'<span class="setting-lock"><span aria-hidden="true">🔒</span> Managed by deployment · change the service environment</span>':'';
}

function renderServiceSettingControl({editable,key,kind,value,labelId,helpId,unit,disabled,setting}: {
 editable:boolean;key:ServiceSettingKey;kind:string;value:unknown;labelId:string;helpId:string;unit:string;disabled:boolean;setting:ServiceSetting;
}):string {
 if(!editable)return `<span class="setting-value" aria-labelledby="${labelId}" aria-describedby="${helpId}">${escapeHtml(settingDisplayValue(setting,key))}</span>`;
 return renderSettingControl(key,kind,value,labelId,helpId,unit,disabled);
}

function renderServiceSettingHelpMarkup({key,helpId,helpText,setting}: {key:ServiceSettingKey;helpId:string;helpText:string;setting:ServiceSetting}):string {
 const content=escapeHtml(helpText);
 if(key!=='history_retention')return `<p class="setting-help" id="${helpId}">${content}</p>`;
 const activeText=escapeHtml(humanReadableSettingLimit(key,setting.constraints));
 return `<p class="setting-help" id="${helpId}" data-history-retention-help data-help-active="${activeText}" data-help-inactive="${content}">${content}</p>`;
}

function valueAsBoolean(value:unknown):boolean{return value===true||value==='true';}
function serviceSettingUnit(key:ServiceSettingKey):string {
 const units:Partial<Record<ServiceSettingKey,string>>={history_retention:'samples',queue_max_outstanding:'commands',queue_max_queued_per_device:'commands',adapter_concurrency:'operations',adapter_scan_window_ms:'ms',queue_wait_timeout_seconds:'seconds'};
 return units[key]||'';
}
function settingDisplayValue(setting:ServiceSetting,key:ServiceSettingKey):string {
 const value=setting.value;
 if(Array.isArray(value))return value.join(', ')||'None';
 if(typeof value==='boolean')return value?'On':'Off';
 const unit=serviceSettingUnit(key);
 return `${typeof value==='number'?new Intl.NumberFormat('en-US').format(value):String(value)}${unit?` ${unitForValue(unit,Number(value))}`:''}`;
}

function unitForValue(unit:string,value:number):string {
 if(value!==1)return unit;
 return ({samples:'sample',commands:'command',operations:'operation',seconds:'second'} as Record<string,string>)[unit]||unit;
}

function renderSettingSourceDetails(key:ServiceSettingKey,setting:ServiceSetting):string {
 const source=setting.source==='env'?`Set by ${environmentVariableFor(key)}. Remove the environment override to manage it here.`:setting.source==='file'?'Saved in the service settings file.':'Built-in default.';
 const restart=setting.requires_restart?' A service restart is required after a change.':'';
 const constraints=setting.constraints.length?`<p>Accepted values: ${escapeHtml(setting.constraints.join(', '))}</p>`:'';
 return `<details class="setting-source"><summary>Configuration details</summary><p>${escapeHtml(source)}${restart}</p>${constraints}<code>${escapeHtml(key)}</code></details>`;
}

type HealthSummary={label:string;tone:'good'|'warn'|'bad';message:string;stale:boolean};

function healthSummary({demoMode,diagnostics,serviceError,setupChecks,diagnosticsCheckedAt,setupChecksCheckedAt,setupChecksError}: {
 demoMode:boolean;diagnostics:Diagnostics|null;serviceError:string|null;setupChecks:SetupChecks|null;diagnosticsCheckedAt:string|null;setupChecksCheckedAt:string|null;setupChecksError:string|null;
}):HealthSummary {
 if(serviceError)return {label:'Service response incomplete',tone:'bad',message:'At least one service request failed. Check the separate update times below, then refresh.',stale:true};
 if(!diagnostics)return {label:'Checking service',tone:'warn',message:'Waiting for the first service response.',stale:false};
 const stale=healthFreshnessSummary(diagnosticsCheckedAt,setupChecksCheckedAt,!demoMode);
 if(stale)return stale;
 if(demoMode)return demoHealthSummary(diagnostics.simulator_ready===true);
 if(!setupChecks)return missingSetupChecksSummary(!!setupChecksError);
 if(setupChecksError)return {label:'Setup check refresh failed',tone:'warn',message:'The latest setup check failed. Showing the last successful results below.',stale:false};
 return configuredChecksSummary(applicableSetupChecks(setupChecks,demoMode));
}

function applicableSetupChecks(checks:SetupChecks|null,demoMode:boolean):SetupChecks['checks'] {
 return demoMode?[]:checks?.checks??[];
}

function healthFreshnessSummary(diagnosticsCheckedAt:string|null,setupChecksCheckedAt:string|null,includeSetupChecks=true):HealthSummary|null {
 const now=Date.now();
 const diagnosticsStale=isTimestampStale(diagnosticsCheckedAt,now);
 const setupChecksStale=includeSetupChecks&&isTimestampStale(setupChecksCheckedAt,now);
 if(!diagnosticsStale&&!setupChecksStale)return null;
 const staleSources=[diagnosticsStale?'service status':'',setupChecksStale?'setup checks':''].filter(Boolean).join(' and ');
 const plural=staleSources.includes(' and ');
 const unavailableSources=[!validTimestamp(diagnosticsCheckedAt,now)?'service status':'',includeSetupChecks&&!validTimestamp(setupChecksCheckedAt,now)?'setup checks':''].filter(Boolean).join(' and ');
 if(unavailableSources)return {label:'Status freshness unverified',tone:'warn',message:`A valid check time is missing or invalid for ${unavailableSources}.`,stale:true};
 return {label:'Status may be stale',tone:'warn',message:`The ${staleSources} ${plural?'updates are':'update is'} more than a minute old.`,stale:true};
}

function demoHealthSummary(simulatorReady:boolean):HealthSummary {
 return simulatorReady
  ?{label:'Simulator available',tone:'good',message:'This hosted demo uses simulated blinds; Bluetooth checks do not apply.',stale:false}
  :{label:'Simulator unavailable',tone:'bad',message:'The hosted demo simulator did not report ready.',stale:false};
}

function missingSetupChecksSummary(failed:boolean):HealthSummary {
 return failed
  ?{label:'Health checks unavailable',tone:'warn',message:'The service responded, but setup checks could not be loaded.',stale:false}
  :{label:'Health checks unavailable',tone:'warn',message:'The service responded; setup checks are still loading.',stale:false};
}

function configuredChecksSummary(checks:SetupChecks['checks']):HealthSummary {
 const networkScope=checks.find(check=>check.key==='network_scope');
 if(checks.some(check=>check.status==='attention'&&check.key!=='network_scope'))return {label:'Service setup problem',tone:'bad',message:'A required host or service setup check failed. Review the affected check below.',stale:false};
 if(checks.some(check=>check.status==='not_configured'))return {label:'Setup incomplete',tone:'warn',message:'A required service setting is not configured. Review the affected check below.',stale:false};
 if(networkScope?.status==='unknown')return {label:'Publishing configuration unconfirmed',tone:'warn',message:'The service has not reported its configured published address. This check does not establish network reachability.',stale:false};
 if(networkScope?.status==='attention')return {label:'Network exposure needs review',tone:'warn',message:'The deployment reports a non-loopback bind address. Restrict unauthenticated control routes to a trusted network; this check does not establish reachability.',stale:false};
 if(networkScope?.status==='local_only'){
  const otherChecksPass=checks.filter(check=>check!==networkScope).every(check=>check.status==='ok'||check.status==='not_applicable');
  if(otherChecksPass)return {label:'Local-only bind configured',tone:'good',message:'Loopback-only publishing is configured. Other setup checks pass; this confirms configuration, not client reachability.',stale:false};
  return {label:'Status incomplete',tone:'warn',message:'The loopback bind is configured, but one or more other setup checks are not confirmed.',stale:false};
 }
 if(checks.some(check=>check.status==='local_only'))return {label:'Local-only setting needs review',tone:'warn',message:'A service setting is local-only. Review its setup check below.',stale:false};
 if(checks.some(check=>check.status==='attention'))return {label:'Needs attention',tone:'warn',message:'One or more setup checks need attention. Review the first item below.',stale:false};
 if(checks.length&&checks.every(check=>check.status==='ok'||check.status==='not_applicable'))return {label:'Checks passed',tone:'good',message:'The returned setup checks passed or do not apply to this service mode.',stale:false};
 return {label:'Status incomplete',tone:'warn',message:'Some setup checks returned an unrecognized status.',stale:false};
}

function validTimestamp(value:string|null,now=Date.now()):boolean {
 if(!value)return false;
 const timestamp=Date.parse(value);
 return Number.isFinite(timestamp)&&timestamp<=now;
}

function isTimestampStale(value:string|null,now=Date.now()):boolean {
 if(!validTimestamp(value,now))return true;
 return now-Date.parse(value!)>60_000;
}

function renderSystemHealth({demoMode,diagnostics,setupChecks,diagnosticsCheckedAt,diagnosticsCheckError,setupChecksCheckedAt,setupChecksError,summary}: {
 demoMode:boolean;diagnostics:Diagnostics|null;setupChecks:SetupChecks|null;diagnosticsCheckedAt:string|null;diagnosticsCheckError:string|null;setupChecksCheckedAt:string|null;setupChecksError:string|null;
 summary:HealthSummary;
}):string {
 const applicableChecks=applicableSetupChecks(setupChecks,demoMode);
 return `${renderHealthStatusCard(summary,diagnosticsCheckedAt,diagnosticsCheckError)}${renderStartupRuntime(diagnostics)}${renderHealthProblemNote(applicableChecks)}${renderBluetoothStatus(demoMode,diagnostics,setupChecks)}${renderSetupChecks(setupChecks,demoMode,setupChecksCheckedAt,setupChecksError)}${renderTechnicalDiagnostics(demoMode,diagnostics)}${renderNetworkAccessNote()}`;
}

function renderStartupRuntime(diagnostics:Diagnostics|null):string {
 const runtime=diagnostics?.runtime;
 if(!runtime)return '<section class="settings-runtime" aria-label="Runtime configuration"><h3>Runtime configuration</h3><p>Runtime mode and hardware policy are unavailable.</p></section>';
 return `<section class="settings-runtime" aria-label="Runtime configuration"><h3>Runtime configuration</h3>${renderInfoGrid(startupRuntimeFields(runtime))}</section>`;
}

function startupRuntimeFields(runtime:NonNullable<Diagnostics['runtime']>):Array<{label:string;value:string}> {
 const config=runtime.startup_config;
 const sourceLabels={legacy_environment:'Legacy environment settings',remote_url:'Trusted remote startup file',mounted_file:'Mounted startup file'} as const;
 const templateLabels={built_in_default:'Built-in safe template',configured:'Configured template',invalid_fallback:'Invalid template; built-in fallback'} as const;
 const fields:Array<{label:string;value:string}>=[
  {label:'Application mode',value:runtime.mode==='demo'?'Demo':'Standard'},
  {label:'Physical hardware',value:runtime.hardware_enabled?'Enabled':'Disabled'},
  {label:'Hardware policy',value:runtime.hardware_disabled_by_policy?'Disabled by local deployment policy':'No local hardware block'},
  {label:'Startup source',value:sourceLabels[config.source]},
  {label:'Startup revision',value:config.revision||'No external revision'},
  {label:'Startup SHA-256',value:config.sha256||'Not available'},
  {label:'Demo template',value:templateLabels[config.template_status]},
  {label:'Legacy demo override',value:config.legacy_demo_override?'Active':'Inactive'},
 ];
 return fields;
}

function renderHealthStatusCard(summary:HealthSummary,checkedAt:string|null,error:string|null):string {
 const icon=summary.tone==='good'?'✓':summary.tone==='bad'?'×':'!';
 const next=summary.label==='Publishing configuration unconfirmed'?renderButton({label:'View publishing check',action:'settings-health-check:network_scope',variant:'secondary'}):'';
 return `<section class="settings-health-card settings-health-card--${summary.tone}" role="status"><div class="settings-health-card__icon" aria-hidden="true">${icon}</div><div class="settings-health-card__copy"><p class="eyebrow">Current status</p><h3>${escapeHtml(summary.label)}</h3><p>${escapeHtml(summary.message)}</p><p class="subtle" data-health-freshness="service-status">${renderFreshness({label:'Service status',value:checkedAt,error,attribute:'service-status'})}</p>${next}</div>${renderButton({label:'Refresh checks',action:'settings-health-refresh',icon:'refresh',variant:'secondary settings-health-refresh'})}</section>`;
}

function renderHealthProblemNote(checks:SetupChecks['checks']):string {
 const problemCount=checks.filter(check=>check.status==='attention'||check.status==='not_configured').length;
 if(!problemCount)return '';
 return `<p class="health-problem-count">${problemCount} ${problemCount===1?'check needs':'checks need'} attention.</p>`;
}

function renderBluetoothStatus(demoMode:boolean,diagnostics:Diagnostics|null,setupChecks:SetupChecks|null):string {
 const adapter=diagnostics?.scanner?.adapter_available;
 const bluetoothCheck=setupChecks?.checks.find(check=>check.key==='bluetooth');
 if(demoMode||bluetoothCheck?.status==='not_applicable')return '<div class="settings-bluetooth"><div><h3>Bluetooth connection</h3><p>Bluetooth is not used in this service mode.</p></div></div>';
 const status=adapter===true
  ?'A BlueZ adapter is reported available.'
  :adapter===false&&bluetoothCheck
   ?'A BlueZ adapter is not reported available.'
   :adapter===false
    ?'A BlueZ adapter is not reported available. The setup checks have not confirmed whether Bluetooth is applicable.'
    :'Adapter status is unavailable.';
 return `<div class="settings-bluetooth"><div><h3>Bluetooth connection</h3><p>${status}</p></div><details><summary>Socket and adapter details</summary><p>D-Bus socket presence does not prove that the host authorizes Somaris to access BlueZ.</p><p>${escapeHtml(diagnostics?.scanner?.status||'Scanner status unavailable.')}</p></details></div>`;
}

function renderTechnicalDiagnostics(demoMode:boolean,diagnostics:Diagnostics|null):string {
 if(demoMode)return '';
 return `<details class="settings-diagnostics"><summary>Technical diagnostics</summary>${renderInfoGrid([
  {label:'Scanner status',value:diagnostics?.scanner?.status||'Unavailable'},
  {label:'Signals observed',value:diagnostics?.scanner?.soma_advertisements_seen??'Not reported'},
  {label:'Last scanner error code',value:diagnostics?.scanner?.last_error_code||'None reported'},
  {label:'Blind history',value:diagnostics?.history_enabled?'Enabled':'Disabled'},
 ])}</details>`;
}

function renderNetworkAccessNote():string {
 return '<section class="settings-network-note"><h3>Network access</h3><p>The bind address is deployment configuration. This status cannot verify routing, firewall rules, or client reachability. Administrator sign-in protects service settings; it does not authenticate requests to the physical blind-control API, and CORS does not authenticate every client.</p><a href="https://github.com/CyanAutomation/somaris#api" target="_blank" rel="noreferrer">Read the trusted-network guidance</a></section>';
}

function renderBackup({demoMode,adminAuth,adminAuthError,portableConfigPreview,portableConfigPreviewReady,portableConfigFileName,portableConfigSourceUrl,portableConfigSourceMode,portableConfigError,portableConfigPreviewPending,portableConfigCanApply,portableConfigImporting,portableConfigState,portableConfigResult,configSyncSnapshot}: {
 demoMode:boolean;adminAuth:AdminAuthStatus|null;adminAuthError:string|null;portableConfigPreview:PortableConfigPreview|null;portableConfigFileName:string|null;portableConfigSourceUrl:string;portableConfigSourceMode:'file'|'url';
 portableConfigPreviewReady:boolean;
 portableConfigError:string|null;portableConfigPreviewPending:boolean;portableConfigCanApply:boolean;portableConfigImporting:boolean;
 portableConfigState:'idle'|'selected'|'preparing'|'preview'|'applying'|'applied'|'failed'|'session-expired';portableConfigResult:string|null;
 configSyncSnapshot:ConfigSyncManagementSnapshot|null;
}):string {
 if(demoMode)return '<section class="panel"><p class="notice">Portable configuration is unavailable in the hosted demo. The demo does not write service settings or portable configuration.</p></section>';
 const blocked=!adminAuth?.authenticated;
 const access=blocked?`<p class="notice">Administrator sign-in is required to export or import configuration. <a href="#settings/account">Open Account</a>. After signing in, preview the selected file again.</p>${adminAuthError?`<p class="message warn" role="alert">${escapeHtml(adminAuthError)}</p>`:''}`:'';
 return `<div class="settings-backup-view">${access}<section class="panel settings-backup">${renderPortableConfigImport({fileName:portableConfigFileName,sourceUrl:portableConfigSourceUrl,sourceMode:portableConfigSourceMode,preview:portableConfigPreview,error:portableConfigError,previewPending:portableConfigPreviewPending,previewReady:portableConfigPreviewReady,canApply:portableConfigCanApply,applying:portableConfigImporting,state:portableConfigState,resultMessage:portableConfigResult,blocked})}</section>${configSyncSnapshot?renderConfigSyncSection({snapshot:configSyncSnapshot,demoMode,authenticated:adminAuth?.authenticated===true,authError:adminAuthError}):''}</div>`;
}

function renderAccount({demoMode,adminAuth,adminAuthError}: {demoMode:boolean;adminAuth:AdminAuthStatus|null;adminAuthError:string|null}):string {
 if(demoMode)return '<section class="panel"><p class="notice">The hosted demo has no administrator account or service settings to manage.</p></section>';
 return `<section class="panel settings-account">${renderAdminAuth(false,adminAuth,adminAuthError,adminAuth?.authenticated===true)}</section>`;
}

function renderMaintenance({demoMode,adminAuth,serverSettings}: {demoMode:boolean;adminAuth:AdminAuthStatus|null;serverSettings:SettingsSnapshot|null}):string {
 if(demoMode)return '<section class="panel"><p class="notice">Maintenance actions are unavailable in the read-only hosted demo.</p></section>';
 if(!adminAuth?.authenticated)return '<section class="panel"><p class="notice">Sign in as the Somaris administrator to use maintenance actions. <a href="#settings/account">Open Account</a>.</p></section>';
 const pending=serverSettings?.pending_restart||[];
 const restartStatus=pending.length?`<p class="message warn">Restart pending for: ${escapeHtml(pending.join(', '))}.</p>`:'<p class="subtle">No restart-required setting changes are pending.</p>';
    return `<section class="panel settings-maintenance"><article><h3>Restore service defaults</h3><p>Reset settings that Somaris manages in its settings file to built-in defaults. Deployment environment overrides remain in control and are not removed.</p>${renderButton({label:'Restore service defaults',action:'settings-reset',variant:'secondary'})}</article><article><h3>Restart service</h3><p>A restart request can disconnect the dashboard briefly. Somaris needs a restart policy or supervisor to come back online; an accepted request does not confirm recovery.</p>${restartStatus}${renderButton({label:'Restart service',action:'service-restart',variant:pending.length?'primary':'secondary'})}</article></section>`;
}

function renderDeveloper({demoMode,simulators,serverSettings}: {demoMode:boolean;simulators:Simulator[]|null;serverSettings:SettingsSnapshot|null}):string {
 if(demoMode)return '<section class="panel"><p class="notice">Developer simulator controls are hidden in the hosted demo.</p></section>';
 if(serverSettings?.values.simulator_enabled.value!==true)return '<section class="panel"><p class="subtle">Enable simulated blinds in Service to use developer controls.</p><a href="#settings/service">Open Service settings</a></section>';
 if(!simulators?.length)return '<section class="panel"><p class="subtle">No simulator instances are available.</p></section>';
 return renderSimulatorControls(simulators);
}

const logLevelChoices=['error','warn','info','debug'] as const;
const numericSettingRanges:Record<string,[number,number,number]>={history_retention:[100,500000,1],queue_max_outstanding:[1,1000,1],queue_max_queued_per_device:[1,1000,1],adapter_concurrency:[1,64,1],adapter_scan_window_ms:[100,10000,1],queue_wait_timeout_seconds:[1,86400,1]};

function renderSettingControl(key:string,kind:string,value:unknown,labelId:string,helpId:string,unit='',disabled=false):string {
 const id=`setting-${key}`;
 const unitId=`setting-unit-${key}`;
 const accessible=`aria-labelledby="${labelId}" aria-describedby="${helpId}${unit?` ${unitId}`:''}"`;
 if(kind==='boolean')return renderBooleanSettingControl({key,id,accessible,value});
 if(kind==='log_level')return renderLogLevelSettingControl({key,id,accessible,value});
 if(kind==='origins')return renderOriginsSettingControl({key,id,accessible,value});
 return renderNumericSettingControl({key,id,unitId,accessible,value,unit,disabled});
}

function renderBooleanSettingControl({key,id,accessible,value}: {key:string;id:string;accessible:string;value:unknown}):string {
 const selected=value===true||value==='true';
 return `<label class="settings-toggle" for="${id}"><input type="hidden" name="${key}" value="false"><input id="${id}" name="${key}" type="checkbox" value="true" ${accessible} data-service-draft${selected?' checked':''}><span class="visually-hidden">Toggle setting</span></label>`;
}

function renderLogLevelSettingControl({key,id,accessible,value}: {key:string;id:string;accessible:string;value:unknown}):string {
 const current=String(value);
 const options=logLevelChoices.map(level=>`<option value="${level}"${current===level?' selected':''}>${level}</option>`).join('');
 return `<label class="field" for="${id}"><span class="visually-hidden">Log level</span><select id="${id}" name="${key}" ${accessible} data-service-draft>${options}</select></label>`;
}

function renderOriginsSettingControl({key,id,accessible,value}: {key:string;id:string;accessible:string;value:unknown}):string {
 const origins=Array.isArray(value)?value.join(', '):'';
 const text=typeof value==='string'?value:origins;
 return `<label class="field" for="${id}"><span class="visually-hidden">Allowed browser origins</span><input id="${id}" name="${key}" type="text" value="${escapeHtml(text)}" placeholder="https://dashboard.example" autocomplete="off" ${accessible} data-service-draft></label>`;
}

function renderNumericSettingControl({key,id,unitId,accessible,value,unit,disabled}: {
 key:string;id:string;unitId:string;accessible:string;value:unknown;unit:string;disabled:boolean;
}):string {
 const [min,max,step]=numericSettingRanges[key]||[1,1000,1];
 const text=typeof value==='string'?value:String(Number(value));
 const input=`<input id="${id}" name="${key}" type="number" min="${min}" max="${max}" step="${step}" value="${escapeHtml(text)}" required ${accessible} data-service-draft${disabled?' disabled':''}>`;
 const control=unit?`<span class="field-number-unit">${input}<span id="${unitId}" class="field-number-unit__suffix">${escapeHtml(unit)}</span></span>`:input;
 return `<label class="field" for="${id}"><span class="visually-hidden">${escapeHtml(key.replaceAll('_',' '))}</span>${control}</label>`;
}

function humanReadableSettingLimit(key:string,constraints:readonly string[]):string {
 const readable:Record<string,string>={
  simulator_enabled:'On or off.',
  allowed_origins:'Comma-separated HTTP or HTTPS origins.',
  log_level:'error, warn, info, or debug.',
  history_api_enabled:'On or off.',
  history_retention:'100 to 500,000 samples.',
  queue_max_outstanding:'1 to 1,000 commands.',
  queue_max_queued_per_device:'1 to the configured outstanding-command limit per blind.',
  adapter_concurrency:'1 to 64 operations.',
  adapter_scan_window_ms:'100 to 10,000 ms.',
  queue_wait_timeout_seconds:'1 to 86,400 seconds.',
 };
 return readable[key]||constraints.join(', ');
}

function settingHelpText(key:string,constraints:readonly string[],historyEnabledValue:unknown):string {
 const limit=humanReadableSettingLimit(key,constraints);
 const historyEnabled=historyEnabledValue===true||historyEnabledValue==='true';
 return key==='history_retention'&&!historyEnabled
  ?`${limit} Inactive while blind history is off. The saved value remains in configuration.`
  :limit;
}

function environmentVariableFor(key:string):string {
  const names:Record<string,string>={
    simulator_enabled:'SOMARIS_SIMULATOR',allowed_origins:'SOMARIS_ALLOWED_ORIGINS',log_level:'RUST_LOG',
    history_api_enabled:'SOMARIS_HISTORY_API_ENABLED or SOMARIS_HISTORY_PATH',history_retention:'SOMARIS_HISTORY_RETENTION',
    queue_max_outstanding:'SOMARIS_COMMAND_MAX_OUTSTANDING',queue_max_queued_per_device:'SOMARIS_COMMAND_MAX_QUEUED_PER_DEVICE',
    adapter_concurrency:'SOMARIS_ADAPTER_CONCURRENCY',adapter_scan_window_ms:'SOMARIS_ADAPTER_SCAN_WINDOW_MS',
    queue_wait_timeout_seconds:'SOMARIS_COMMAND_QUEUE_WAIT_TIMEOUT_SECONDS',
  };
  return names[key]||'an environment variable';
}

function renderAdminAuth(demoMode:boolean,auth:AdminAuthStatus|null,error:string|null,authenticated:boolean):string {
  if(demoMode)return '';
  if(error)return `<p class="message warn" role="alert">${escapeHtml(error)}</p>`;
  if(!auth)return '<p class="subtle" role="status">Checking administrator access…</p>';
  if(auth.setup_required)return `<section class="settings-auth"><h3>Set administrator passphrase</h3><p>Read the one-time setup code from <code>docker compose logs somaris</code>, then choose a passphrase with 10 to 256 characters. Symbols and character types are not required.</p><form data-admin-setup>${renderTextField({name:'code',label:'Setup code',autocomplete:'one-time-code',required:true})}${renderPasswordField({name:'passphrase',label:'New passphrase',autocomplete:'new-password',required:true,minLength:10,maxLength:256})}${renderButton({label:'Set passphrase',type:'submit'})}</form></section>`;
  if(!authenticated)return `<section class="settings-auth"><h3>Administrator sign in</h3><form data-admin-login>${renderPasswordField({name:'passphrase',label:'Passphrase',autocomplete:'current-password',required:true,maxLength:256})}${renderButton({label:'Sign in',type:'submit'})}</form></section>`;
  return `<section class="settings-auth"><div class="settings-auth__header"><p class="subtle">Signed in as the Somaris administrator.</p>${renderButton({label:'Sign out',action:'admin-logout',variant:'secondary'})}</div><div class="settings-auth__change"><h3 id="admin-passphrase-heading">Change administrator passphrase</h3><p class="subtle">Use 10 to 256 characters. Symbols and character types are not required.</p><form data-admin-change-passphrase aria-labelledby="admin-passphrase-heading" novalidate>${renderPasswordField({name:'current_passphrase',label:'Current passphrase',autocomplete:'current-password',required:true,maxLength:256})}${renderPasswordField({name:'new_passphrase',label:'New passphrase',autocomplete:'new-password',required:true,minLength:10,maxLength:256})}${renderPasswordField({name:'confirm_new_passphrase',label:'Confirm new passphrase',autocomplete:'new-password',required:true,minLength:10,maxLength:256,hint:'Enter the new passphrase again.'})}${renderButton({label:'Change passphrase',type:'submit'})}</form></div></section>`;
}

function renderSetupChecks(checks:SetupChecks|null,demoMode=false,checkedAt:string|null=null,error:string|null=null):string {
  if(demoMode)return '<section id="settings-checks" class="panel settings-setup-checks"><h2>Setup checks</h2><p class="subtle">Self-hosted deployment checks are not used in this demo.</p></section>';
  const freshness=`<p class="subtle" data-health-freshness="setup-checks">${renderFreshness({label:'Setup checks',value:checkedAt,error,attribute:'setup-checks'})}</p>`;
  if(!checks)return `<section id="settings-checks" class="panel settings-setup-checks"><h2>Setup checks</h2>${freshness}<p class="subtle" ${error?'role="alert"':'role="status"'}>${error?`Setup checks could not be loaded: ${escapeHtml(error)}`:'Checking Bluetooth and storage…'}</p></section>`;
  const priority:Record<string,number>={attention:0,not_configured:0,local_only:1,ok:2,not_applicable:3};
  const labels:Record<string,string>={attention:'Needs attention',not_configured:'Not configured',local_only:'Local only',ok:'Passed',not_applicable:'Not applicable',unknown:'Not reported'};
  const ordered=[...checks.checks].sort((a,b)=>(priority[a.status]??4)-(priority[b.status]??4));
  const rows=ordered.map(check=>`<article class="setup-check setup-check--${escapeHtml(check.status)}" id="setup-check-${escapeHtml(check.key)}" tabindex="-1" data-check-status="${escapeHtml(check.status)}"><div><div class="setup-check__heading"><strong>${escapeHtml(check.label)}</strong><span>${escapeHtml(labels[check.status]||'Status unavailable')}</span></div><p>${escapeHtml(check.message)}</p>${check.fix?`<details><summary>Suggested next steps</summary><pre><code>${escapeHtml(check.fix)}</code></pre></details>`:''}</div></article>`).join('');
  return `<section id="settings-checks" class="settings-setup-checks"><h3>Setup checks</h3>${freshness}<p class="subtle">Checks describe service and deployment conditions. They do not confirm that a client can reach the published address.</p><div class="setup-checks">${rows}</div></section>`;
}

function renderSimulatorControls(simulators: Simulator[] | null): string {
  if (!simulators?.length) return '';
  type SimulatorOption = readonly [string,string];
  const options = (values: readonly SimulatorOption[], current: string): string => values
    .map(([value,label]) => `<option value="${escapeHtml(value)}"${value===current?' selected':''}>${escapeHtml(label)}</option>`)
    .join('');
  const scenarios = [['normal','Normal'],['pre_write_failure','Connection failure'],['outcome_unknown','Unknown outcome, write delivered'],['outcome_unknown_not_delivered','Unknown outcome, write not delivered'],['gatt_write_error','Write error'],['acknowledged_but_stalled','Acknowledged, motor stalled'],['telemetry_paused','Telemetry paused']] as const;
  const profiles = [['standard','Standard'],['hallway_observed','Hallway observed'],['hallway_slow_link','Hallway slow link'],['agentlab_realistic','Agentlab realistic']] as const;
  const batteries = [['unsupported','Unsupported'],['unavailable','Unavailable'],['observed_sample','Synthetic sample']] as const;
  const selected=simulators[0]!;
  const movementStatus=movementStatusFromPositions(selected.current_closed_percent,selected.target_closed_percent);
  const position=renderBlindStatus({positionPercent:selected.current_closed_percent,movementStatus,compact:true});
  const simulatorOptions=simulators.map(simulator=>`<option value="${escapeHtml(simulator.id)}"${simulator.id===selected.id?' selected':''}>${escapeHtml(simulator.advertised_name)}</option>`).join('');
  const travelRate=selected.travel_rate_percent_per_second??1;
  const batteryEstimate=selected.battery_percent_estimate??100;
  const motorCurrent=selected.motor_current_closed_percent??selected.current_closed_percent??100;
  const motorTarget=selected.motor_target_closed_percent??selected.target_closed_percent??100;
  const motorState=`Synthetic motor: ${motorCurrent}% current, ${motorTarget}% target${selected.motor_stalled?' (stalled)':''}`;
  return `<section class="panel simulator-settings"><p class="eyebrow">Development</p><h3>Simulator controls</h3><p class="subtle">These controls affect synthetic simulator data only. Select one simulator before changing its scenario or resetting it. Observed position is the last synthetic advertisement; the motor model continues while telemetry is paused. Battery percentages are illustrative estimates and are not physical measurements.</p><label class="field" for="simulator-picker"><span>Simulator</span><select id="simulator-picker" data-simulator-picker>${simulatorOptions}</select></label><div class="simulator-position" data-simulator-position>${position}<span class="subtle">Observed telemetry: ${selected.current_closed_percent??100}% current, ${selected.target_closed_percent??100}% target</span><span class="subtle" data-simulator-motor>${escapeHtml(motorState)}</span><span class="subtle">Simulator ID ${escapeHtml(selected.id)}</span></div><form data-simulator="${escapeHtml(selected.id)}"><label class="field" for="simulator-scenario"><span>Scenario</span><select id="simulator-scenario" name="scenario">${options(scenarios,selected.scenario??'normal')}</select></label><label class="field" for="simulator-profile"><span>Wireless profile</span><select id="simulator-profile" name="wireless_profile">${options(profiles,selected.wireless_profile??'standard')}</select></label><label class="field" for="simulator-battery"><span>Battery read outcome</span><select id="simulator-battery" name="battery_state">${options(batteries,selected.battery_state??'unsupported')}</select></label><label class="field" for="simulator-battery-estimate"><span>Synthetic battery estimate (%)</span><input id="simulator-battery-estimate" name="battery_percent_estimate" type="number" min="0" max="100" step="1" required data-simulator-integer value="${batteryEstimate}"></label><label class="field" for="simulator-travel-rate"><span>Travel rate (% closed per second)</span><input id="simulator-travel-rate" name="travel_rate_percent_per_second" type="number" min="1" max="10" step="1" required data-simulator-integer value="${travelRate}"></label><button class="button" type="submit">Apply settings to selected simulator</button></form><button class="button secondary" type="button" data-action="sim-reset:${encodeURIComponent(selected.id)}">Reset selected simulator to closed</button></section>`;
}
