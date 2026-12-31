import type {
  Availability,
  BatchResponse,
  BatchState,
  BatteryReading,
  DisplayPreference,
  PortableConfigPreview,
  RoomPresentation,
  Simulator,
  VisualTone,
  RoomIconName,
} from './types.mjs';
import {escapeHtml} from './escape.mjs';
import {renderBatchFeedbackMarkup} from './batch-feedback.mjs';
import type {BatchFeedbackView} from './batch-feedback.mjs';
import {renderInfoGrid} from './page-components.mjs';
import {renderSharedDescription,renderStatusMessage} from './primitives.mjs';
import {blindActionAllowed,blindActionReason,blindControlReasonId,createBlindControlPolicy} from './blind-control.mjs';
import type {BlindControlPolicy} from './blind-control.mjs';
import type {BatchScopePreview} from './batch-scope.mjs';

export {escapeHtml};
export {renderDeviceList, renderHomeSupportingSections, renderInfoGrid, renderPageHeader} from './page-components.mjs';
export {renderSnackbar, renderSnackbarRegion} from './snackbar-components.mjs';
export {renderDeviceDiscoveryGroup, renderDeviceSourceBadge, renderEnrollmentConfirmation, renderObservationFreshness, renderObservationIdentity, suggestDisplayName} from './device-discovery.mjs';

const icons: Record<string, string> = {
  add:'<path d="M12 5v14M5 12h14"/>',
  activity:'<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  service:'<path d="M4 5h16v14H4z"/><path d="M8 9h8m-8 4h5"/>',
  settings:'<path d="M10 2h4l.5 2.2 1.5.8 2.1-.8 2 3.5-1.7 1.4v1.8l1.7 1.4-2 3.5-2.1-.8-1.5.8L14 18h-4l-.5-2.2-1.5-.8-2.1.8-2-3.5 1.7-1.4V9.1L3.9 7.7l2-3.5 2.1.8 1.5-.8L10 2Z"/><circle cx="12" cy="10" r="2.1"/>',
  sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/>',
  moon:'<path d="M20.5 15.5A8.5 8.5 0 0 1 8.5 3.5 8.5 8.5 0 1 0 20.5 15.5Z"/>',
  contrast:'<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18z"/>',
  mobile:'<rect x="6" y="2.5" width="12" height="19" rx="2"/><path d="M10 18.5h4"/>',
  desktop:'<rect x="3" y="4" width="18" height="13" rx="1.5"/><path d="M8 21h8m-4-4v4"/>',
  panel:'<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 3v18M3 12h18"/>',
  chevron:'<path d="m7 10 5 5 5-5"/>',
  undo:'<path d="M9 14 4 9l5-5"/><path d="M4 9h9a7 7 0 0 1 0 14h-2" transform="translate(0 -2)"/>',
  reset:'<path d="M4 7v5h5M5.5 12a7 7 0 1 0 2.1-5"/><path d="M12 8v4l3 2"/>',
  spinner:'<path d="M20 12a8 8 0 1 1-2.34-5.66"/>',
  check:'<circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16.5 9"/>',
  warning:'<path d="M12 3 22 20H2L12 3Z"/><path d="M12 9v5m0 3h.01"/>',
  home:'<path d="m3 11 9-8 9 8v10h-6v-6H9v6H3z"/>',
  rooms:'<rect x="3" y="4" width="8" height="7" rx="1.5"/><rect x="13" y="4" width="8" height="7" rx="1.5"/><rect x="3" y="13" width="8" height="7" rx="1.5"/><rect x="13" y="13" width="8" height="7" rx="1.5"/>',
  position0:'<rect x="4" y="3" width="16" height="18" rx="1.5"/>',
  position1:'<rect x="4" y="3" width="16" height="18" rx="1.5"/><path d="M5 8h14"/>',
  position2:'<rect x="4" y="3" width="16" height="18" rx="1.5"/><path d="M5 8h14m-14 5h14"/>',
  position3:'<rect x="4" y="3" width="16" height="18" rx="1.5"/><path d="M5 7h14m-14 5h14m-14 5h14"/>',
  position4:'<rect x="4" y="3" width="16" height="18" rx="1.5"/><path d="M5 6h14m-14 4h14m-14 4h14m-14 4h14"/>',
  back:'<path d="M19 12H5m7 7-7-7 7-7"/>',
  display:'<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>',
  bedroom:'<path d="M3 19v-8h18v8M3 15h18M6 11V8a2 2 0 0 1 2-2h2a3 3 0 0 1 3 3v2m0 0V9a3 3 0 0 1 3-3h2a2 2 0 0 1 2 2v3"/>',
  living_room:'<path d="M5 13V9a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v4M4 13a2 2 0 0 0-2 2v4h20v-4a2 2 0 0 0-2-2M4 16h16m-14 3v2m12-2v2"/>',
  kitchen:'<path d="M4 11h16l-1 9H5l-1-9Zm2 0V8h12v3M12 8V5m-2 0h4M2 11h2m16 0h2"/>',
  bathroom:'<path d="M3 12h18v3a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4v-3Zm2 7v2m14-2v2M6 12V8a3 3 0 0 1 6 0v1"/>',
  office:'<path d="M4 13h16v3H4zM6 16v5m12-5v5M9 13V9l2-3 2 3v4m-3-4h2"/>',
  entryway:'<path d="M5 21V4l12-2v19M5 21h15m-5-9h.01"/>',
  info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  battery:'<rect x="3" y="7" width="17" height="10" rx="2"/><path d="M22 10v4M7 10v4m4-4v4m4-4v4"/>',
  chevron_right:'<path d="m9 18 6-6-6-6"/>',
  observed:'<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12 2.3 2.3 4.8-5"/>',
  clock:'<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/>',
  stale:'<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/>',
  not_seen:'<circle cx="12" cy="12" r="8.5"/><path d="m9 9 6 6m0-6-6 6"/>',
  ambiguous:'<path d="M12 3.5 22 20H2L12 3.5Z"/><path d="M12 9v5m0 3h.01"/>',
  unavailable:'<circle cx="12" cy="12" r="8.5"/><path d="M9.8 9a2.3 2.3 0 1 1 3.9 1.7c-1 .8-1.7 1.2-1.7 2.8m0 3h.01"/>',
  refresh:'<path d="M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4"/>',
  open:'<path d="M12 19V5M5 12l7-7 7 7"/>',
  stop:'<rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none"/>',
  close:'<path d="M12 5v14m7-7-7 7-7-7"/>',
  close_small:'<path d="m6 6 12 12M18 6 6 18"/>',
  target:'<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3"/><path d="M12 1v3m0 16v3M1 12h3m16 0h3"/>',
  trash:'<path d="M4 7h16M10 11v6m4-6v6M5 7l1 14h12l1-14M9 7V4h6v3"/>',
};
type IconName = keyof typeof icons;
const availabilityIcons: Partial<Record<Availability, IconName>> = {ready:'observed', stale:'stale', not_seen:'not_seen', ambiguous:'ambiguous'};

export const DISPLAY_MODE_OPTIONS = [
  ['auto', 'Automatic'],
  ['mobile', 'Mobile'],
  ['panel', 'Compact'],
  ['desktop', 'Desktop'],
] as const satisfies readonly (readonly [DisplayPreference, string])[];

interface BlindStatusOptions {
  positionPercent: number | null | undefined;
  movementStatus: MovementStatus;
  compact?: boolean;
  panelMode?: boolean;
  positionFreshness?: 'fresh'|'stale'|'unknown';
  positionObservedAt?: string|null;
  now?: number;
}
interface PanelNoticeOptions {
  label: string;
  details: string[];
  tone?: VisualTone;
}

type MovementStatus = 'opening' | 'closing' | 'stopped' | 'at_target' | 'unavailable' | 'stop_queued' | 'stopping';

interface BadgeOptions {
  label: string;
  tone?: VisualTone;
}

interface StatusIndicatorOptions {
  label?: string;
  tone?: VisualTone;
  status?: Availability;
}

interface DeviceCardHeaderOptions {
  id: string;
  label: string;
  availabilityLabel: string;
  availabilityTone?: VisualTone;
  availabilityStatus?: Availability;
  isSimulated?: boolean;
  room?: string;
  showRoom?: boolean;
  lastSeen?: string;
  panelMode?: boolean;
}

interface RoomPickerOptions {
  id: string;
  rooms: string[];
  selectedRoom?: string | null;
  helperText?: string;
}

interface LanEnrollmentDriverOption {
  id:string;
  label:string;
  componentHint:string;
  maxComponentId:number|null;
}

interface ButtonOptions {
  label: string;
  action?: string;
  dataAttribute?: string;
  type?: 'button' | 'submit';
  variant?: string;
  disabled?: boolean;
  icon?: string | null;
  iconOnly?: boolean;
  accessibleLabel?: string;
  title?: string;
  describedBy?: string;
}

interface TextFieldOptions {
  name: string;
  label: string;
  id?: string;
  autocomplete?: string;
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  hint?: string;
  value?: string;
  dataAttribute?: string;
  validation?: FieldValidationOptions;
}

interface UrlFieldOptions {
  id:string;
  name:string;
  label:string;
  value?:string;
  autocomplete?:string;
  hint?:string;
  dataAttribute?:string;
  disabled?:boolean;
}

interface FieldValidationOptions {
  errorId: string;
  dataAttribute?: string;
}

interface ActivitySectionOptions {
  count: number;
  expanded: boolean;
  listMarkup: string;
  heading?: string;
  viewAllHref?: string;
  filter?: 'all'|'movement'|'setup'|'simulator';
  filteredCount?: number;
}

interface TopbarActionsOptions {
  blindCount?: number;
  panelMode?: boolean;
  demoMode?: boolean;
  serviceLabel?: string;
  serviceShortLabel?: string;
  serviceTone?: VisualTone;
  themePreference?: string;
  route?: string;
  mobileMode?: boolean;
}

interface BlindActionsOptions {
  deviceId: string;
  blindLabel: string;
  panelMode?: boolean;
  disabled?: boolean;
  busy?: boolean;
  movementDisabled?: boolean;
  supportsPosition?: boolean;
  positionClosedPercent?: number;
  currentClosedPercent?: number | null;
  currentPositionFresh?: boolean;
  disabledReason?: string;
  positionDisclosure?: boolean;
  policy?:BlindControlPolicy;
}

interface IconButtonOptions {
  label: string;
  accessibleLabel?: string;
  title?: string;
  action: string;
  icon: string;
  variant?: string;
  disabled?: boolean;
}

interface BlindCardOptions extends DeviceCardHeaderOptions, BlindStatusOptions {
  blindLines?: number;
  controlsMarkup: string;
  messageMarkup?: string;
  refreshActionMarkup?: string;
  footerMarkup?: string;
  supportsPosition?: boolean;
  showPositionCue?: boolean;
  mobileMode?: boolean;
  desktopOverview?: boolean;
  targetPositionPercent?: number | null;
  positionDisabled?:boolean;
  positionReasonId?:string;
}

interface BatchControlsOptions {
  blindCount?: number;
  eligibleCount?: number;
  openReadyCount?:number;
  closeReadyCount?:number;
  disabled?: boolean;
  busy?: boolean;
  panelMode?: boolean;
  batch?: BatchState | BatchResponse | null;
  confirmingAction?: 'open'|'close'|null;
  mobileMode?: boolean;
}

interface NavigationItemOptions {
  href: string;
  label: string;
  icon?: string;
  active?: boolean;
  className?: string;
  labelClass?: string;
}

function iconMarkup(name: string | null | undefined): string {
  if (!name) return '';
  const paths = icons[name];
  return paths
    ? `<svg class="ui-icon" data-icon="${escapeHtml(name)}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${paths}</svg>`
    : '';
}
export function renderIcon(name: string): string { return iconMarkup(name); }

export function blindState(positionPercent: number | null | undefined, movementStatus: MovementStatus): {label: string; percentOpen: number | null} {
  const percentClosed = isPercent(positionPercent)
    ? positionPercent
    : null;
  const percentOpen=percentClosed===null?null:100-percentClosed;
  if (movementStatus === 'opening') return {label:'Opening…', percentOpen};
  if (movementStatus === 'closing') return {label:'Closing…', percentOpen};
  if (movementStatus === 'stop_queued') return {label:'Stop queued', percentOpen};
  if (movementStatus === 'stopping') return {label:'Stopping', percentOpen};
  if (percentOpen === null) return {label:'Position unavailable', percentOpen:null};
  if (percentOpen === 100) return {label:'Open', percentOpen};
  if (percentOpen === 0) return {label:'Closed', percentOpen};
  return {label:'Partially open', percentOpen};
}

export function renderPositionReadout({currentClosedPercent,targetClosedPercent}: {currentClosedPercent:number|null|undefined;targetClosedPercent:number|null|undefined}):string {
  if(!isPercent(currentClosedPercent)||!isPercent(targetClosedPercent)||currentClosedPercent===targetClosedPercent)return '';
  const currentOpen=100-currentClosedPercent;
  const targetOpen=100-targetClosedPercent;
  return `<div class="position-readout" role="group" aria-label="Position feedback"><div class="position-readout__item"><span class="position-readout__label">Last reported</span><strong class="position-readout__value">${currentOpen}% open</strong></div><div class="position-readout__item"><span class="position-readout__label">Target</span><strong class="position-readout__value">${targetOpen}% open</strong></div></div>`;
}

function renderPositionMeter({deviceId,blindLabel,positionClosedPercent}: {
  deviceId:string;blindLabel:string;positionClosedPercent:number|null|undefined;
}):string {
  if(!isPercent(positionClosedPercent))return '';
  const percentOpen=100-positionClosedPercent;
  return `<div class="blind-position-meter" data-position-meter="${escapeHtml(deviceId)}" role="meter" aria-label="Last reported position for ${escapeHtml(blindLabel)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percentOpen}" aria-valuetext="${percentOpen}% open"><span class="blind-position-meter__fill" style="--position-fill:${percentOpen}%"></span></div>`;
}

function renderOverviewGraphic({desktopOverview,supportsPosition,graphic,deviceId,blindLabel,positionPercent}: {
  desktopOverview:boolean;supportsPosition:boolean;graphic:string;deviceId:string;blindLabel:string;positionPercent:number|null|undefined;
}):string {
  if(!desktopOverview)return graphic;
  return supportsPosition?renderPositionMeter({deviceId,blindLabel,positionClosedPercent:positionPercent}):graphic;
}

function renderControlReason({id,message}: {id:string;message:string}):string {
  return renderSharedDescription({id,message,className:'control-reason visually-hidden'});
}

export function movementStatusFromPositions(currentPercent: number | null | undefined, targetPercent: number | null | undefined): MovementStatus {
  const validCurrent = isPercent(currentPercent);
  const validTarget = isPercent(targetPercent);
  if (!validCurrent || !validTarget) return 'unavailable';
  if (currentPercent === targetPercent) return 'at_target';
  return targetPercent > currentPercent ? 'closing' : 'opening';
}

function isPercent(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100;
}

function renderBlindFreshness(stale:boolean,positionObservedAt:string|null,now:number):string {
  if(!stale&&!positionObservedAt)return '';
  const age=positionObservedAt?`Reported ${renderRelativeTime(positionObservedAt,now)}`:'Observation time unavailable';
  return positionObservedAt&&Number.isFinite(Date.parse(positionObservedAt))
   ?`<time class="blind-state__freshness" datetime="${escapeHtml(positionObservedAt)}" title="${escapeHtml(new Date(positionObservedAt).toLocaleString())}">${age}</time>`
   :`<span class="blind-state__freshness">${age}</span>`;
}

export function renderBlindStatus({positionPercent, movementStatus, compact = false, panelMode = false,positionFreshness,positionObservedAt=null,now=Date.now()}: BlindStatusOptions): string {
  const {label, percentOpen} = blindState(positionPercent, movementStatus);
  const variants = [compact && 'blind-state--compact', panelMode && 'blind-state--panel'].filter(Boolean).join(' ');
  const stale= (positionFreshness==='stale'||positionFreshness==='unknown')&&percentOpen!==null;
  const moving=!stale&&(movementStatus==='opening'||movementStatus==='closing');
  const progress=percentOpen!==null&&moving?`<div class="blind-progress" role="progressbar" aria-label="${escapeHtml(label)} ${percentOpen}% open" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percentOpen}"><span style="--progress:${percentOpen}%"></span></div>`:'';
  const percent=percentOpen===null?'':`<span class="blind-state__percent">${percentOpen}% open</span>`;
  const statusLabel=stale?`Last reported · ${label}`:label;
  const age=panelMode&&!stale?'':renderBlindFreshness(stale,positionObservedAt,now);
  return `<div class="blind-state${variants ? ` ${variants}` : ''}"><strong class="blind-state__label">${escapeHtml(statusLabel)}${moving&&percentOpen!==null?` ${percentOpen}%`:''}</strong>${percent}${age}${progress}</div>`;
}

export function renderSimulatorPosition(simulator:Simulator):string {
 const current=simulator.current_closed_percent??100;
 const target=simulator.target_closed_percent??100;
 const motorCurrent=simulator.motor_current_closed_percent??current;
 const motorTarget=simulator.motor_target_closed_percent??target;
 const stalled=simulator.motor_stalled?' (stalled)':'';
 const movementStatus=movementStatusFromPositions(simulator.current_closed_percent,simulator.target_closed_percent);
 return `${renderBlindStatus({positionPercent:simulator.current_closed_percent,movementStatus,compact:true})}<span class="subtle">Observed telemetry: ${current}% current, ${target}% target</span><span class="subtle" data-simulator-motor>Synthetic motor: ${motorCurrent}% current, ${motorTarget}% target${stalled}</span><span class="subtle">Simulator ID ${escapeHtml(simulator.id)}</span>`;
}

export function renderPanelNotice({label, details, tone = 'warn'}: PanelNoticeOptions): string {
  const safeTone = tone === 'bad' || tone === 'error' ? 'bad' : tone === 'good' || tone === 'success' ? 'good' : 'warn';
  const description = [label, ...details].filter(Boolean).join('. ');
  return `<p class="panel-notice panel-notice--${safeTone}" role="status" aria-label="${escapeHtml(description)}" title="${escapeHtml(description)}"><span class="panel-notice__marker" aria-hidden="true">!</span><span class="panel-notice__label">${escapeHtml(label)}</span></p>`;
}

export function renderBadge({label, tone = ''}: BadgeOptions): string {
  const variant = tone ? ` ${escapeHtml(tone)}` : '';
  return `<span class="badge${variant}">${escapeHtml(label)}</span>`;
}

export function renderStatusIndicator({label, tone = '', status = 'unavailable'}: StatusIndicatorOptions = {}): string {
  const icon = availabilityIcons[status] || 'unavailable';
  const toneClass = tone ? ` ${escapeHtml(tone)}` : '';
  const name = escapeHtml(label || 'Availability unavailable');
  return `<span class="status-indicator${toneClass}" role="img" aria-label="${name}" title="${name}">${iconMarkup(icon)}</span>`;
}

export function relativeTimeLabel(date: string | null | undefined, now = Date.now()): string {
  if (!date || !Number.isFinite(Date.parse(date))) return 'Time unavailable';
  const timestamp=Date.parse(date);
  const seconds=Math.max(0,Math.floor((now-timestamp)/1000));
  if(seconds<60)return 'just now';
  if(seconds<3600)return `${Math.floor(seconds/60)} min ago`;
  if(seconds<86400)return `${Math.floor(seconds/3600)} h ago`;
  const days=Math.floor(seconds/86400);
  return `${days} ${days===1?'day':'days'} ago`;
}

export function renderRelativeTime(date: string | null | undefined, now = Date.now()): string {
  if (!date || !Number.isFinite(Date.parse(date))) return '<time>Time unavailable</time>';
  const timestamp=Date.parse(date);
  const label=relativeTimeLabel(date,now);
  const absolute=new Date(timestamp).toLocaleString();
  return `<time datetime="${escapeHtml(new Date(timestamp).toISOString())}" title="${escapeHtml(absolute)}">${label}</time>`;
}

export function renderBatteryReading({battery,now=Date.now()}: {battery:BatteryReading|null|undefined;now?:number}): string {
  const percentage=battery?.percent_estimate;
  if(typeof percentage!=='number'||!Number.isInteger(percentage)||percentage<0||percentage>100)return '<span class="battery-reading subtle">Battery unavailable</span>';
  const reading=battery?.observed_at?`<span class="battery-reading__age">Battery reading ${renderRelativeTime(battery.observed_at,now)}</span>`:'';
  return `<div class="battery-reading" aria-label="Estimated battery ${percentage}%"><span class="battery-reading__icon">${iconMarkup('battery')}</span><span class="battery-reading__value">~${percentage}%</span>${reading}</div>`;
}

export function renderChoiceField({id,label,name,options,selectedValue,dataAttribute,required=false,validation}: {
  id:string;
  label:string;
  name:string;
  options:readonly {value:string;label:string}[];
  selectedValue:string;
  dataAttribute?:string;
  required?:boolean;
  validation?:FieldValidationOptions;
}):string {
  const safeId=escapeHtml(id);
  const safeDataAttribute=dataAttribute&&/^data-[a-z0-9-]+$/.test(dataAttribute)?` ${dataAttribute}`:'';
  const validationAttributes=validation?` data-error="${escapeHtml(validation.errorId)}" aria-invalid="false"`:'';
  const validationMarkup=validation?renderFieldValidation(validation):'';
  const optionMarkup=options.map(option=>`<option value="${escapeHtml(option.value)}"${option.value===selectedValue?' selected':''}>${escapeHtml(option.label)}</option>`).join('');
  return `<label class="field choice-field" for="${safeId}"><span>${escapeHtml(label)}</span><select id="${safeId}" name="${escapeHtml(name)}"${safeDataAttribute}${required?' required':''}${validationAttributes}>${optionMarkup}</select>${validationMarkup}</label>`;
}

export function renderNumberField({id,name,label,value,min,max,step=1,dataAttribute,hint}: {
 id:string;
 name:string;
 label:string;
 value?:number|null;
 min:number;
 max:number;
 step?:number;
 dataAttribute?:string;
 hint?:string;
}):string {
 const safeId=escapeHtml(id);
 const safeDataAttribute=dataAttribute&&/^data-[a-z0-9-]+$/.test(dataAttribute)?` ${dataAttribute}`:'';
 const hintMarkup=hint?`<span class="field-hint" id="${safeId}-hint">${escapeHtml(hint)}</span>`:'';
 const describedBy=hint?` aria-describedby="${safeId}-hint"`:'';
 const valueAttribute=Number.isInteger(value)?` value="${value}"`:'';
 return `<label class="field" for="${safeId}"><span>${escapeHtml(label)}</span><input id="${safeId}" name="${escapeHtml(name)}" type="number" inputmode="numeric" min="${min}" max="${max}" step="${step}"${valueAttribute}${safeDataAttribute}${describedBy}>${hintMarkup}</label>`;
}

function renderThemeControl({themePreference='auto',id='theme-preference'}:{themePreference?:string;id?:string}={}):string {
  return `<label class="topbar-theme-control" for="${escapeHtml(id)}"><span class="visually-hidden topbar-theme-label">Theme</span>${renderThemeSelect(themePreference,id,true)}</label>`;
}

export function renderThemePreferenceControl(themePreference='auto',displayPreference?:string,includeHeading=true):string {
  const displayOptions=DISPLAY_MODE_OPTIONS.map(([value,label])=>`<option value="${value}"${value===displayPreference?' selected':''}>${label}</option>`).join('');
  const displayControl=displayPreference===undefined?'':`<label class="field" for="display-preference">Display mode<select id="display-preference" name="display_mode" aria-label="Display mode" data-display-preference>${displayOptions}</select></label>`;
  const heading=includeHeading?`<h2>${displayPreference===undefined?'Appearance':'This device'}</h2>`:'';
  return `<section id="settings-appearance" class="panel appearance-settings">${heading}${displayControl}<label class="field" for="theme-preference"><span>Theme</span>${renderThemeSelect(themePreference,'theme-preference')}</label><p class="subtle">Display mode and theme are saved on this device.</p></section>`;
}

function renderThemeSelect(themePreference:string,id:string,compact=false):string {
  const choices=[['auto','Automatic'],['dark','Dark'],['light','Light'],['high-contrast','High contrast']] as const;
  const selected=choices.some(([value])=>value===themePreference)?themePreference:'auto';
  const options=choices.map(([value,label])=>`<option value="${value}"${value===selected?' selected':''}>${compact&&value==='auto'?'Auto':compact&&value==='high-contrast'?'Contrast':label}</option>`).join('');
  return `<select id="${escapeHtml(id)}" name="theme" aria-label="Theme" data-theme-preference>${options}</select>`;
}

function renderFreshnessIndicator(label: string): string {
  const name=escapeHtml(label || 'Last heard time unavailable');
  return `<span class="freshness-indicator" role="img" aria-label="${name}" title="${name}">${iconMarkup('clock')}</span>`;
}

export function blindLabelWithoutRoom(label:string,room?:string):string {
  const roomPrefix=room?.trim();
  if(!roomPrefix)return label;
  let concise=label.trim();
  const normalizedRoom=roomPrefix.toLowerCase();
  while(concise.slice(0,roomPrefix.length).toLowerCase()===normalizedRoom){
    const suffix=concise.slice(roomPrefix.length);
    const match=suffix.match(/^\s*(?:[:—–-]\s*|\s+)(\S[\s\S]*)$/);
    if(!match)break;
    concise=match[1]!.trim();
  }
  return concise||label;
}

export function renderDeviceCardHeader({label, availabilityLabel, availabilityTone = '', availabilityStatus = 'unavailable', isSimulated=false, room, showRoom = false, lastSeen = '', panelMode = false}: DeviceCardHeaderOptions): string {
  const title=escapeHtml(blindLabelWithoutRoom(label,room));
  const freshness=lastSeen ? panelMode ? renderFreshnessIndicator(lastSeen) : `<div class="subtle last-seen">${escapeHtml(lastSeen)}</div>` : '';
  const roomLabel=showRoom||panelMode?`<span class="room-label">${escapeHtml(room||'Unassigned')}</span>`:'';
  const indicators=panelMode
    ? `${freshness}${availabilityStatus==='ready'?'':renderStatusIndicator({label:availabilityLabel,tone:availabilityTone,status:availabilityStatus})}`
    : renderStatusIndicator({label:availabilityLabel,tone:availabilityTone,status:availabilityStatus});
  return `<div class="card-top device-card-header"><div class="device-card-heading">${roomLabel}<h3 class="card-title">${title}</h3>${!panelMode&&freshness ? freshness : ''}</div><div class="device-card-indicators">${indicators}</div></div>`;
}

export function renderButton({
  label,
  action,
  dataAttribute,
  type = 'button',
  variant = '',
  disabled = false,
  icon = null,
  iconOnly = false,
  accessibleLabel,
  title = '',
  describedBy,
}: ButtonOptions): string {
  const classes = ['button', variant, iconOnly ? 'icon-action' : ''].filter(Boolean).map(escapeHtml).join(' ');
  const a11yName=accessibleLabel||label;
  const accessibility = iconOnly || accessibleLabel ? ` aria-label="${escapeHtml(a11yName)}"` : '';
  const tooltipLabel = title || (iconOnly ? a11yName : '');
  const titleAttribute = tooltipLabel
    ? ` title="${escapeHtml(tooltipLabel)}"`
    : '';
  const tooltipAttribute = tooltipLabel
    ? ` data-tooltip="${escapeHtml(tooltipLabel)}"`
    : '';
  const iconContent = iconMarkup(icon);
  const labelContent = iconOnly ? '' : `<span class="button-label">${escapeHtml(label)}</span>`;
  const actionAttribute = action === undefined ? '' : ` data-action="${escapeHtml(action)}"`;
  const safeDataAttribute=dataAttribute&&/^data-[a-z0-9-]+$/.test(dataAttribute)?` ${dataAttribute}=""`:'';
  const descriptionAttribute=describedBy?` aria-describedby="${escapeHtml(describedBy)}"`:'';
  return `<button type="${escapeHtml(type)}" class="${classes}"${actionAttribute}${safeDataAttribute}${accessibility}${descriptionAttribute}${titleAttribute}${tooltipAttribute}${disabled ? ' disabled' : ''}>${iconContent}${labelContent}</button>`;
}

export function renderLinkButton({label, href, variant = '', icon = null, accessibleLabel}: {
  label: string;
  href: string;
  variant?: string;
  icon?: string | null;
  accessibleLabel?: string;
}): string {
  const safeHref = href.startsWith('#') || (href.startsWith('/') && !href.startsWith('//')) ? href : '#home';
  const classes = ['button', variant].filter(Boolean).map(escapeHtml).join(' ');
  const accessibility = accessibleLabel ? ` aria-label="${escapeHtml(accessibleLabel)}"` : '';
  return `<a class="${classes}" href="${escapeHtml(safeHref)}"${accessibility}>${iconMarkup(icon)}<span class="button-label">${escapeHtml(label)}</span></a>`;
}
function renderInputField({
  name,
  label,
  id = `field-${name}`,
  autocomplete,
  required = false,
  minLength,
  maxLength,
  hint,
  value,
  dataAttribute,
  validation,
  type,
}: TextFieldOptions & {type: 'text' | 'password'}): string {
  const safeId = escapeHtml(id);
  const hintId = `${safeId}-hint`;
  const hintMarkup = hint ? `<span class="field-hint" id="${hintId}">${escapeHtml(hint)}</span>` : '';
  const describedBy = hint ? ` aria-describedby="${hintId}"` : '';
  const safeName = escapeHtml(name);
  const autoComplete = autocomplete ? ` autocomplete="${escapeHtml(autocomplete)}"` : '';
  const safeDataAttribute = dataAttribute && /^data-[a-z0-9-]+$/.test(dataAttribute) ? ` ${dataAttribute}` : '';
  const validationAttributes = validation ? ` data-error="${escapeHtml(validation.errorId)}" aria-invalid="false"` : '';
  const validationMarkup = validation ? renderFieldValidation(validation) : '';
  const valueAttribute = type === 'text' && value !== undefined ? ` value="${escapeHtml(value)}"` : '';
  const minAttribute = minLength === undefined ? '' : ` minlength="${minLength}" data-codepoint-min="${minLength}"`;
  // HTML maxlength counts UTF-16 code units; allow the largest valid representation,
  // then enforce the documented Unicode code-point limit in the shared form handler.
  const maxAttribute = maxLength === undefined
    ? ''
    : ` maxlength="${type === 'password' ? maxLength * 2 : maxLength}"${type === 'password' ? ` data-codepoint-max="${maxLength}"` : ''}`;
  return `<label class="field" for="${safeId}"><span>${escapeHtml(label)}</span><input id="${safeId}" name="${safeName}" type="${type}"${autoComplete}${required ? ' required' : ''}${minAttribute}${maxAttribute}${valueAttribute}${safeDataAttribute}${validationAttributes}${describedBy}>${hintMarkup}${validationMarkup}</label>`;
}

function renderFieldValidation({errorId,dataAttribute}:FieldValidationOptions):string {
  const safeDataAttribute=dataAttribute&&/^data-[a-z0-9-]+$/.test(dataAttribute)?` ${dataAttribute}`:'';
  return `<span id="${escapeHtml(errorId)}" class="field-error"${safeDataAttribute} hidden role="alert"></span>`;
}

export function renderTextField(options: TextFieldOptions): string {
  return renderInputField({...options, type:'text'});
}

export function renderUrlField({id,name,label,value='',autocomplete='url',hint,dataAttribute,disabled=false}:UrlFieldOptions):string {
 const safeId=escapeHtml(id);
 const safeDataAttribute=dataAttribute&&/^data-[a-z0-9-]+$/.test(dataAttribute)?` ${dataAttribute}=""`:'';
 const hintMarkup=hint?`<span class="field-hint" id="${safeId}-hint">${escapeHtml(hint)}</span>`:'';
 const describedBy=hint?` aria-describedby="${safeId}-hint"`:'';
 return `<label class="field" for="${safeId}"><span>${escapeHtml(label)}</span><input id="${safeId}" name="${escapeHtml(name)}" type="url" inputmode="url" value="${escapeHtml(value)}" autocomplete="${escapeHtml(autocomplete)}" autocorrect="off" autocapitalize="none" spellcheck="false"${safeDataAttribute}${describedBy}${disabled?' disabled':''}>${hintMarkup}</label>`;
}

export function renderPasswordField(options: TextFieldOptions): string {
  return renderInputField({...options, type:'password'});
}

export function renderFileField({id,label,accept,dataAttribute,hint,disabled=false}: {
  id:string;
  label:string;
  accept:string;
  dataAttribute?:string;
  hint?:string;
 disabled?:boolean;
}):string {
  const safeId=escapeHtml(id);
  const safeDataAttribute=dataAttribute&&/^data-[a-z0-9-]+$/.test(dataAttribute)?` ${dataAttribute}`:'';
  const describedBy=hint?` aria-describedby="${safeId}-hint"`:'';
  const hintMarkup=hint?`<span class="field-hint" id="${safeId}-hint">${escapeHtml(hint)}</span>`:'';
  return `<label class="field file-field" for="${safeId}"><span>${escapeHtml(label)}</span><input id="${safeId}" type="file" accept="${escapeHtml(accept)}"${safeDataAttribute}${describedBy}${disabled?' disabled':''}>${hintMarkup}</label>`;
}

export function renderInlineNotice({message,role='status',dataAttribute}: {
 message:string;
 role?:'status'|'alert';
 dataAttribute?:string;
}):string {
 return renderStatusMessage({message,role,dataAttribute});
}

export function renderPortableConfigPreview(preview:PortableConfigPreview):string {
  const serviceItems=renderPortableServiceItems(preview.setting_changes);
  const roomItems=renderPortableRoomItems(preview.rooms_added,preview.rooms_renamed);
  const presentationItems=renderPortablePresentationItems(preview.rooms_presentation_changed||[],preview.ui_changes||[]);
  const hasChanges=!!(serviceItems||roomItems||presentationItems);
  const changesMarkup=renderPortableChangeGroups(serviceItems,roomItems,presentationItems,hasChanges);
  return `<section class="portable-config-preview" aria-label="Configuration import preview"><h3>Changes to apply</h3>${renderPortablePreviewMetadata(preview)}<p class="subtle">Import merges settings and rooms. Omitted values stay as they are.</p>${changesMarkup}${renderSkippedEnvironmentSettings(preview.skipped_environment_settings)}${renderPendingRestart(preview.pending_restart)}</section>`;
}

function renderPortableServiceItems(changes:PortableConfigPreview['setting_changes']):string {
 return changes.map(change=>`<li><strong>${escapeHtml(portableSettingLabel(change.key))}</strong><span>${escapeHtml(portableSettingValue(change.key,change.current,true))} → ${escapeHtml(portableSettingValue(change.key,change.imported,false))}</span>${change.requires_restart?'<span class="message warn">Restart required</span>':''}</li>`).join('');
}

function renderPortableRoomItems(added:PortableConfigPreview['rooms_added'],renamed:PortableConfigPreview['rooms_renamed']):string {
 const addedItems=added.map(room=>{
  const details=room.presentation?Object.entries(room.presentation).map(([key,value])=>`${portablePresentationLabel(key)}: ${portablePreviewValue(value,key)}`).join(', '):'';
  return `<li><strong>Added room</strong><span>${escapeHtml(room.name)}${details?` · ${escapeHtml(details)}`:''}</span></li>`;
 });
 const renamedItems=renamed.map(room=>`<li><strong>Renamed room</strong><span>${escapeHtml(room.current_name)} → ${escapeHtml(room.imported_name)}</span></li>`);
 return [...addedItems,...renamedItems].join('');
}

function renderPortablePresentationItems(rooms:NonNullable<PortableConfigPreview['rooms_presentation_changed']>,changes:NonNullable<PortableConfigPreview['ui_changes']>):string {
 const roomItems=rooms.map(room=>{
  const details=room.changes.map(change=>`${portablePresentationLabel(change.key)}: ${portablePreviewValue(change.current,change.key)} → ${portablePreviewValue(change.imported,change.key)}`).join(', ');
  return `<li><strong>${escapeHtml(room.name)} appearance</strong><span>${escapeHtml(details)}</span></li>`;
 });
 const uiItems=changes.map(change=>`<li><strong>${escapeHtml(portablePresentationLabel(change.key))}</strong><span>${escapeHtml(portableUiValue(change.key,change.current))} → ${escapeHtml(portableUiValue(change.key,change.imported))}</span><span>Saved on this device</span></li>`);
 return [...roomItems,...uiItems].join('');
}

function renderPortableChangeGroups(serviceItems:string,roomItems:string,presentationItems:string,hasChanges:boolean):string {
 if(!hasChanges)return renderInlineNotice({message:'No changes detected. Apply is disabled until the file contains a service, room, or appearance change.',dataAttribute:'data-config-no-changes'});
 return `${serviceItems?renderPortablePreviewGroup('service','Service settings',serviceItems):''}${roomItems?renderPortablePreviewGroup('rooms','Rooms',roomItems):''}${presentationItems?renderPortablePreviewGroup('presentation','Presentation',presentationItems):''}`;
}

function renderPortablePreviewMetadata(preview:PortableConfigPreview):string {
 const hasMetadata=preview.source_schema_version!==undefined||!!preview.configuration_sha256;
 if(!hasMetadata)return '';
 const version=preview.source_schema_version!==undefined?`Schema version ${preview.source_schema_version}`:'';
 const hash=preview.configuration_sha256?`${version?' · ':''}SHA-256 ${escapeHtml(preview.configuration_sha256)}`:'';
 return `<details class="portable-config-preview__metadata" data-preview-metadata><summary>File details</summary><p class="subtle">${version}${hash}</p></details>`;
}

function renderSkippedEnvironmentSettings(keys:readonly string[]):string {
 if(!keys.length)return '';
 const messages=keys.map(key=>`${escapeHtml(portableSettingLabel(key))} is managed by this service's environment and will be left unchanged.`).join(' ');
 return `<p class="notice">${messages}</p>`;
}

function renderPendingRestart(keys:readonly string[]):string {
 if(!keys.length)return '';
 return `<p class="message warn">Restart required to apply: ${escapeHtml(keys.map(portableSettingLabel).join(', '))}.</p>`;
}

function renderPortablePreviewGroup(id:string,label:string,items:string):string {
 return `<section class="portable-config-preview__group" data-preview-group="${id}" aria-labelledby="preview-group-${id}"><h4 id="preview-group-${id}">${escapeHtml(label)}</h4><ul class="portable-config-preview__changes">${items}</ul></section>`;
}

function portableSettingLabel(key:string):string {
 const labels:Record<string,string>={simulator_enabled:'Simulated blinds',log_level:'Log level',history_api_enabled:'Keep blind history',history_retention:'History retention',queue_max_outstanding:'Maximum outstanding commands',queue_max_queued_per_device:'Maximum queued commands per blind',adapter_concurrency:'Simultaneous Bluetooth operations',adapter_scan_window_ms:'Bluetooth scan window',queue_wait_timeout_seconds:'Queue wait timeout'};
 return labels[key]||key.replaceAll('_',' ').replace(/^./,letter=>letter.toUpperCase());
}

function portableSettingValue(key:string,value:unknown,current:boolean):string {
 if(value===null)return current?'Built-in default':'null';
 return portableValueByType(key,value);
}

function portableValueByType(key:string,value:unknown):string {
 if(typeof value==='boolean')return value?'On':'Off';
 if(typeof value==='number'){
  const units:Record<string,string>={history_retention:'samples',queue_max_outstanding:'commands',queue_max_queued_per_device:'commands',adapter_concurrency:'operations',adapter_scan_window_ms:'ms',queue_wait_timeout_seconds:'seconds'};
  const unit=units[key];
  return `${new Intl.NumberFormat('en-US').format(value)}${unit?` ${portableUnit(unit,value)}`:''}`;
 }
 if(typeof value==='string')return value;
 if(Array.isArray(value))return value.join(', ');
 return JSON.stringify(value)??String(value);
}

function portableUnit(unit:string,value:number):string {
 if(value!==1)return unit;
 return ({samples:'sample',commands:'command',operations:'operation',seconds:'second'} as Record<string,string>)[unit]||unit;
}

function portablePresentationLabel(key:string):string {
 const labels:Record<string,string>={color:'Room color',icon:'Room icon',display_order:'Display order',theme:'Theme',display_mode:'Display layout'};
 return labels[key]||key.replaceAll('_',' ').replace(/^./,letter=>letter.toUpperCase());
}

function portableUiValue(key:string,value:string):string {
 const labels:Record<string,Record<string,string>>={
  theme:{auto:'Automatic',dark:'Dark',light:'Light',high_contrast:'High contrast'},
  display_mode:{auto:'Automatic',desktop:'Desktop',mobile:'Mobile',panel:'Wall panel'},
 };
 return labels[key]?.[value]||value.replaceAll('_',' ').replace(/^./,letter=>letter.toUpperCase());
}

function portablePreviewValue(value:unknown,key=''):string {
  if(value===null)return 'not set';
  if(key==='color'||key==='icon')return typeof value==='string'?value.replaceAll('_',' ').replace(/^./,letter=>letter.toUpperCase()):String(value);
  return typeof value==='string'?value:JSON.stringify(value)??String(value);
}

export function renderPortableConfigImport({fileName,sourceUrl='',sourceMode,preview,error,previewPending=false,previewReady=false,canApply=false,applying=false,state='idle',resultMessage=null,blocked=false}: {
 fileName:string|null;
 sourceUrl?:string;
 sourceMode?:'file'|'url';
 preview:PortableConfigPreview|null;
 error:string|null;
 previewPending?:boolean;
 previewReady?:boolean;
 canApply?:boolean;
 applying?:boolean;
 state?:'idle'|'selected'|'preparing'|'preview'|'applying'|'applied'|'failed'|'session-expired';
 resultMessage?:string|null;
 blocked?:boolean;
}):string {
  const useUrl=sourceMode?sourceMode==='url':!!sourceUrl&&!fileName;
  const field=renderFileField({
    id:'portable-config-file',label:'Configuration file',accept:'.json,application/json',
    dataAttribute:'data-config-import-file',hint:'Choose a Somaris JSON configuration to preview.',disabled:applying||blocked,
  });
  const remoteField=renderUrlField({
    id:'portable-config-url',name:'configuration_url',label:'GitHub configuration URL',value:sourceUrl,
    dataAttribute:'data-config-import-url',disabled:applying||blocked,
    hint:'Paste a GitHub file link or raw URL. This URL is remembered in this browser when previewed; clear or edit it to change sources. A commit-pinned URL is repeatable.',
  });
  const selected=fileName
    ? `<p class="subtle" data-config-selected>Selected: ${escapeHtml(fileName)}</p>`
    : '<p class="subtle" data-config-selected hidden></p>';
  const currentPreview=previewReady&&preview?preview:null;
  const previewMarkup=currentPreview
    ? `<p class="subtle" data-config-preview-ready role="status">Preview ready for ${escapeHtml(fileName||'the selected file')}. ${canApply?'Review changes before applying.':'There are no changes to apply.'}</p>${renderPortableConfigPreview(currentPreview)}`
    : '';
  const errorMarkup=error?`<p class="message warn" role="alert">${escapeHtml(error)}</p>`:'';
  const resultMarkup=state==='applied'&&resultMessage?`<p class="portable-config-result" role="status">${escapeHtml(resultMessage)}</p>`:'';
  const previewAction=renderButton({
    label:previewPending?'Preparing preview…':'Preview import',
    action:'config-preview',dataAttribute:'data-config-preview',variant:'secondary',disabled:blocked||(!fileName&&!sourceUrl)||previewPending||applying,
  });
  const applyAction=renderButton({
    label:applying?'Applying import…':'Apply import',
    action:'config-import',dataAttribute:'data-config-import',disabled:blocked||!canApply||applying,
  });
  const exportAction=renderButton({label:'Export configuration',action:'config-export',dataAttribute:'data-config-export',variant:'secondary',disabled:blocked});
  const exportVersion=`<label class="field" for="portable-config-export-version"><span>Export schema</span><select id="portable-config-export-version" name="export_version" data-config-export-version${blocked?' disabled':''}><option value="3" selected>Current schema (v3)</option><option value="2">Older Somaris (v2, fails if newer room icons are used)</option><option value="1">Older Somaris (v1, omits room and browser appearance)</option></select></label>`;
  return `<section class="portable-config-tools" aria-labelledby="portable-config-heading"><h3 id="portable-config-heading">Portable configuration</h3><p class="subtle">This is a partial migration aid. Import merges settings and room names; it does not restore physical device assignments. Values omitted from the file stay unchanged. V3 supports the expanded room icon set, room presentation, and this device’s appearance preferences. V2 supports the original room icons; v1 omits room presentation and browser appearance. Review room names before sharing an export because they may be sensitive.</p><div class="portable-config-tools__actions">${exportVersion}${exportAction}</div><form data-portable-config-import novalidate><fieldset class="config-source-choice"><legend>Choose one source</legend><label for="config-source-file"><input id="config-source-file" type="radio" name="config_source" value="file" data-config-source${useUrl?'':' checked'}${applying||blocked?' disabled':''}>Configuration file</label><label for="config-source-url"><input id="config-source-url" type="radio" name="config_source" value="url" data-config-source${useUrl?' checked':''}${applying||blocked?' disabled':''}>Public GitHub raw URL</label></fieldset><div data-config-file-section${useUrl?' hidden':''}>${field}</div><div data-config-url-section${useUrl?'':' hidden'}>${remoteField}<p class="field-hint">Or <a href="https://raw.githubusercontent.com/CyanAutomation/somaris/main/somaris-config-example.json" target="_blank" rel="noreferrer">view the example configuration</a>.</p></div><div class="portable-config-tools__actions">${previewAction}</div></form>${selected}${errorMarkup}${previewMarkup}${resultMarkup}<div class="portable-config-tools__actions">${applyAction}</div></section>`;
}

export function renderIconButton({label, accessibleLabel, title, action, icon, variant = '', disabled = false}: IconButtonOptions): string {
  return renderButton({
    label,
    accessibleLabel:accessibleLabel||label,
    title:title||label,
    action,
    variant:['icon-button', variant].filter(Boolean).join(' '),
    disabled,
    icon,
    iconOnly:true,
  });
}

function renderUtilityIconButton({label, action, icon, variant = '', disabled = false}: IconButtonOptions): string {
  return renderIconButton({
    label,
    action,
    icon,
    variant:['utility-icon-button',variant].filter(Boolean).join(' '),
    disabled,
  });
}

export function renderDismissButton({label, action, variant = '', disabled = false}: {label:string; action:string; variant?:string; disabled?:boolean}): string {
  return renderUtilityIconButton({
    label,
    action,
    icon:'close_small',
    variant:['dismiss-button',variant].filter(Boolean).join(' '),
    disabled,
  });
}

export function renderServiceSummary(summary: string): string {
  const action=renderLinkButton({label:'View system health',href:'#settings/health',icon:'info',variant:'secondary service-status-action'});
  return `<div class="section-heading service-summary"><h2>Somaris service</h2>${action}</div><p class="subtle">${escapeHtml(summary)}</p>`;
}

export function renderServiceHealthSummary({summary,fields,notUsedMarkup=''}:{summary:string;fields:{label:string;value:string|number}[];notUsedMarkup?:string}):string {
  const unused=notUsedMarkup?`<details class="service-unused"><summary>Not used in demo</summary>${notUsedMarkup}</details>`:'';
  return `<section class="service-health"><h2 class="service-health__summary">${escapeHtml(summary)}</h2><div class="service-health__details">${renderInfoGrid(fields)}</div>${unused}</section>`;
}

export function renderActivitySection({count,expanded,listMarkup,heading='Last 30 changes',viewAllHref,filter,filteredCount=count}:ActivitySectionOptions):string {
  const collapsed=!expanded;
  const countMarkup=renderActivityCount(count,filter,filteredCount);
  const safeViewAllHref=viewAllHref?.startsWith('#')?viewAllHref:'';
  const viewAll=safeViewAllHref?`<a class="text-button activity-view-all" href="${escapeHtml(safeViewAllHref)}">View all activity</a>`:'';
  const toggle=renderActivityToggle(collapsed,Boolean(filter));
  const filters=filter?renderActivityFilters(filter,count,filteredCount):'';
  return `<section class="activity-section" id="activity"><div class="section-heading"><h2>${escapeHtml(heading)}</h2><div class="activity-actions">${countMarkup}${viewAll}${toggle}</div></div>${filters}<div id="activity-list"${collapsed?' hidden':''}>${listMarkup}</div></section>`;
}

function renderActivityCount(count:number,filter:ActivitySectionOptions['filter'],filteredCount:number):string {
 if(count===0)return '';
 const label=filter&&filter!=='all'?`${filteredCount} of ${count} changes`:`${count} ${count===1?'change':'changes'}`;
 return `<span class="count">${label}</span>`;
}

function renderActivityToggle(collapsed:boolean,filtered:boolean):string {
 if(filtered)return '';
 const label=collapsed?'Show':'Hide';
 return renderButton({label,accessibleLabel:`${label} recent activity`,action:'activity-toggle',icon:'chevron',variant:`utility-button activity-toggle${collapsed?' is-collapsed':''}`}).replace('<button ',`<button aria-expanded="${!collapsed}" aria-controls="activity-list" `);
}

function renderActivityFilters(filter:NonNullable<ActivitySectionOptions['filter']>,count:number,filteredCount:number):string {
 const options=[['all','All activity'],['movement','Movement'],['setup','Setup &amp; rooms'],['simulator','Simulator changes']] as const;
 const buttons=options.map(([value,title])=>`<button class="button secondary activity-filter" type="button" data-action="activity-filter:${value}" aria-pressed="${filter===value}">${title}</button>`).join('');
 return `<div class="activity-filters" role="group" aria-label="Filter activity">${buttons}</div><p class="activity-filter-summary" role="status">Showing ${filteredCount} of ${count} retained changes.</p>`;
}

export function renderDemoBanner(): string {
  const reset=renderButton({
    label:'Reset demo',
    accessibleLabel:'Reset demo',
    action:'demo-reset',
    icon:'reset',
    title:'Reset demo',
    variant:'secondary demo-banner__reset',
  });
  return `<section class="demo-banner" aria-label="Demo"><div><p class="eyebrow">Demo</p><p>Four simulated blinds. Changes stay in this session.</p></div>${reset}</section>`;
}

export function renderIconLinkButton({label, action, icon, disabled = false}: IconButtonOptions): string {
  return renderButton({
    label,
    accessibleLabel:label,
    title:label,
    action,
    variant:'icon-link-button',
    disabled,
    icon,
    iconOnly:true,
  });
}

function renderIconAnchor({label,href,icon,variant=''}:{label:string;href:string;icon:string;variant?:string}):string {
  const safeHref=href.startsWith('#')||(href.startsWith('/')&&!href.startsWith('//'))?href:'#home';
  return `<a class="button icon-button icon-link-button ${escapeHtml(variant)}" href="${escapeHtml(safeHref)}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}" data-tooltip="${escapeHtml(label)}">${iconMarkup(icon)}<span class="visually-hidden">${escapeHtml(label)}</span></a>`;
}

export function renderBackButton():string {
  return `<div class="back-navigation">${renderLinkButton({label:'Back to blinds',href:'#home',icon:'back',variant:'secondary back-button'})}</div>`;
}

export function renderDestructiveButton({label, action, disabled = false, icon = 'trash'}: {label: string; action: string; disabled?: boolean; icon?: string}): string {
  return renderButton({label, action, variant:'danger', disabled, icon});
}

export function renderMotorSpeedControl({deviceId, busy = false, calibrationActive = false}: {deviceId: string; busy?: boolean; calibrationActive?: boolean}): string {
  const id = escapeHtml(deviceId);
  const disabled = busy || calibrationActive;
  return `<section class="panel device-settings"><h2>Motor speed</h2><p>Set the motor speed from 0% to 100%. SOMA controllers need firmware 2.2.0 or later. The current setting is not read by Somaris yet.</p><form data-motor-speed="${id}"><label class="field">Speed (%)<input name="motor_speed_percent" type="number" min="0" max="100" step="1" required placeholder="0–100"${disabled ? ' disabled' : ''}></label><button class="button"${disabled ? ' disabled' : ''}>Set speed</button></form></section>`;
}

export function renderCalibrationControls({deviceId, active = false, busy = false}: {deviceId: string; active?: boolean; busy?: boolean}): string {
  const id = String(deviceId ?? '');
  if (!active) {
    return renderButton({
      label:'Start endpoint calibration',
      action:`command:calibration_start:${id}`,
      variant:'secondary',
      disabled:busy,
    });
  }
  const controls = [
    ['Nudge open', 'calibration_nudge_open'],
    ['Set open limit', 'calibration_set_open_limit'],
    ['Nudge closed', 'calibration_nudge_closed'],
    ['Set closed limit', 'calibration_set_closed_limit'],
    ['Stop movement', 'stop'],
    ['End calibration', 'calibration_stop'],
  ] as const;
  return `<div class="calibration-actions">${controls.map(([label, action]) => renderButton({
    label,
    action:`command:${action}:${id}`,
    variant:action === 'calibration_stop' ? 'danger' : 'secondary',
    disabled:busy,
  })).join('')}</div>`;
}

export function renderConfirmationPanel({
  title,
  message,
  confirmLabel = 'Confirm',
  confirmAction,
  cancelAction,
  disabled = false,
  confirmVariant='danger',
}: {title: string; message: string; confirmLabel?: string; confirmAction: string; cancelAction: string; disabled?: boolean; confirmVariant?:'primary'|'secondary'|'danger'}): string {
  const confirmButton=confirmVariant==='danger'
    ? renderDestructiveButton({label:confirmLabel,action:confirmAction,disabled})
    : renderButton({label:confirmLabel,action:confirmAction,disabled,variant:confirmVariant});
  return `<section class="confirmation-panel panel" role="group" aria-label="${escapeHtml(title)}"><div class="confirmation-copy"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(message)}</p></div><div class="confirmation-actions">${renderButton({label:'Cancel', action:cancelAction, variant:'secondary', disabled})}${confirmButton}</div></section>`;
}

export function renderAddBlindButton({variant = ''}: {variant?: string} = {}): string {
  return renderButton({
    label:'Add a blind', accessibleLabel:'Add a blind',
    action:'add',
    variant:['topbar-action', 'topbar-add', variant].filter(Boolean).join(' '),
    icon:'add',
  });
}

export function renderRoomGroup({room}: {room:string}): string {
  return `<section class="room-group" data-room-group="${escapeHtml(room)}" aria-label="${escapeHtml(room)} room"><h3 class="room-heading">${escapeHtml(room)}</h3></section>`;
}

const roomColors=new Set(['slate','blue','green','amber','rose','violet']);
const ROOM_ICON_OPTIONS:readonly {value:RoomIconName;label:string}[]=[
  {value:'bedroom',label:'Bedroom'},
  {value:'living_room',label:'Living room'},
  {value:'kitchen',label:'Kitchen'},
  {value:'bathroom',label:'Bathroom'},
  {value:'office',label:'Office'},
  {value:'entryway',label:'Entryway'},
  {value:'home',label:'Home'},
  {value:'rooms',label:'Rooms'},
  {value:'activity',label:'Activity'},
  {value:'service',label:'Service'},
  {value:'display',label:'Display'},
];
const roomIcons=new Set<string>(ROOM_ICON_OPTIONS.map(option=>option.value));

export function renderRoomIconPicker({name,selectedValue}:{name:string;selectedValue:RoomIconName|''}):string {
  const options=[{value:'',label:'None'},...ROOM_ICON_OPTIONS];
  const markup=options.map(option=>{
    const symbol=option.value
      ? iconMarkup(option.value)
      : '<span class="room-icon-picker__empty" aria-hidden="true">—</span>';
    return `<label class="room-icon-picker__option"><input type="radio" name="${escapeHtml(name)}" value="${escapeHtml(option.value)}"${option.value===selectedValue?' checked':''}><span class="room-icon-picker__symbol">${symbol}</span><span class="room-icon-picker__label">${escapeHtml(option.label)}</span></label>`;
  }).join('');
  return `<fieldset class="room-icon-picker"><legend>Room icon</legend><div class="room-icon-picker__options">${markup}</div></fieldset>`;
}

function roomPresentationAttributes(presentation:RoomPresentation|undefined):{attributes:string;icon:string} {
  const color=presentation?.color&&roomColors.has(presentation.color)?presentation.color:'';
  const order=Number.isInteger(presentation?.display_order)&&presentation!.display_order!>=0&&presentation!.display_order!<=65535
    ?String(presentation!.display_order):'';
  const iconName=presentation?.icon&&roomIcons.has(presentation.icon)?presentation.icon:'';
  const attributes=`${color?` data-room-color="${color}"`:''}${order!==''?` data-room-order="${order}"`:''}`;
  const icon=iconName?`<span class="room-heading__icon">${iconMarkup(iconName)}</span>`:'';
  return {attributes,icon};
}

export function renderRoomSection({room,roomId,cardsMarkup,presentation,batchMarkup=''}:{room:string;roomId?:string;cardsMarkup:string;presentation?:RoomPresentation;batchMarkup?:string}):string {
  const safeRoom=escapeHtml(room);
  const metadata=roomPresentationAttributes(presentation);
  const stableId=roomId?` data-room-id="${escapeHtml(roomId)}"`:'';
  return `<section class="room-group" data-room-group="${safeRoom}"${stableId} aria-label="${safeRoom} room"><h3 class="room-heading"${metadata.attributes}>${metadata.icon}<span class="room-heading__label">${safeRoom}</span></h3>${batchMarkup}<div class="grid room-group__grid">${cardsMarkup}</div></section>`;
}

export function renderRoomSections(groups:readonly {room:string;roomId?:string;cardsMarkup:string;presentation?:RoomPresentation;batchMarkup?:string}[]):string {
  return groups.map(group=>renderRoomSection(group)).join('');
}

export function renderRoomManagementCard({name, blindCount, actionsMarkup = '', managementMarkup = '',presentation}: {
  name: string;
  blindCount: number;
  actionsMarkup?: string;
  managementMarkup?: string;
  presentation?:RoomPresentation;
}): string {
  const count = Number.isFinite(blindCount) ? Math.max(0, Math.floor(blindCount)) : 0;
  const countLabel = `${count} ${count === 1 ? 'blind' : 'blinds'}`;
  const headingId = `room-management-${encodeURIComponent(name)}`;
  const metadata=roomPresentationAttributes(presentation);
  return `<section class="room-management-card" data-room-management="${escapeHtml(name)}" aria-labelledby="${escapeHtml(headingId)}"><div class="room-management-card__header"><div class="room-management-card__summary"><h2 class="room-management-card__title"${metadata.attributes} id="${escapeHtml(headingId)}">${metadata.icon}<span>${escapeHtml(name)}</span></h2><span class="count" data-room-management-count>${countLabel}</span></div>${actionsMarkup ? `<div class="room-management-card__actions">${actionsMarkup}</div>` : ''}</div>${managementMarkup}</section>`;
}

export function renderRoomBlindList({roomName,labels}:{roomName:string;labels:string[]}):string {
  const room=escapeHtml(roomName);
  if(!labels.length)return `<div class="room-blind-list"><h3>Blinds in ${room}</h3><p class="subtle">No blinds assigned. Open a blind’s Details page to assign it here.</p></div>`;
  return `<div class="room-blind-list"><h3>Blinds in ${room}</h3><ul data-room-blinds>${labels.map(label=>`<li>${escapeHtml(label)}</li>`).join('')}</ul></div>`;
}

export function renderRoomCollection({groupsMarkup,cardsMarkup=''}:{groupsMarkup:string;cardsMarkup?:string}):string {
  const legacyCards=cardsMarkup?`<div class="grid room-collection__grid">${cardsMarkup}</div>`:'';
  return `<div class="room-collection">${groupsMarkup}${legacyCards}</div>`;
}

function roomChoiceValue(room: string): string {
  return `existing:${encodeURIComponent(room)}`;
}

export function roomFromChoice(choice: string, customName = ''): string | null {
  if (choice === 'custom') return customName.trim();
  if (choice === 'unassigned' || !choice) return null;
  if (!choice.startsWith('existing:')) return null;
  try {
    return decodeURIComponent(choice.slice('existing:'.length));
  } catch {
    return null;
  }
}

export function renderRoomPicker({id, rooms, selectedRoom = null, helperText = 'Optional. You can assign a room later from blind details.'}: RoomPickerOptions): string {
  const optionMarkup = rooms.map(room => {
    const value = roomChoiceValue(room);
    const selected = selectedRoom?.toLowerCase() === room.toLowerCase() ? ' selected' : '';
    return `<option value="${escapeHtml(value)}"${selected}>${escapeHtml(room)}</option>`;
  }).join('');
  const selectedValue = selectedRoom
    ? roomChoiceValue(selectedRoom)
    : 'unassigned';
  const customId = `${id}-custom`;
  const safeId=escapeHtml(id);
  const hint=helperText?`<span id="${safeId}-hint" class="field-hint room-picker__hint" data-room-hint>${escapeHtml(helperText)}</span>`:'';
  const describedBy=[helperText?`${safeId}-hint`:'',`${safeId}-error`].filter(Boolean).join(' ');
  return `<div class="room-picker"><label class="field" for="${safeId}">Room<select id="${safeId}" name="room_choice" data-room-choice aria-label="Room" aria-describedby="${escapeHtml(describedBy)}"><option value="unassigned"${selectedValue === 'unassigned' ? ' selected' : ''}>Unassigned</option>${optionMarkup}<option value="custom">Create a room…</option></select></label>${hint}<div class="room-picker__custom-field" data-room-custom-field hidden><label class="field" for="${escapeHtml(customId)}">New room name<input id="${escapeHtml(customId)}" name="room_custom" maxlength="40" autocomplete="off" placeholder="e.g. Living Room" data-room-custom-input aria-invalid="false" aria-describedby="${escapeHtml(customId)}-error"></label><span id="${escapeHtml(customId)}-error" class="field-error" data-room-error hidden role="alert"></span></div><span id="${safeId}-error" class="field-error" data-room-choice-error hidden role="alert"></span></div>`;
}

export function renderLanEnrollmentForm({drivers,rooms}: {drivers:readonly LanEnrollmentDriverOption[];rooms:string[]}):string{
  const firstDriver=drivers[0];
  if(!firstDriver)return '';
  const driverOptions=drivers.map((driver,index)=>`<option value="${escapeHtml(driver.id)}" data-component-hint="${escapeHtml(driver.componentHint)}" data-component-max="${driver.maxComponentId??''}"${index===0?' selected':''}>${escapeHtml(driver.label)}</option>`).join('');
  const componentMax=firstDriver.maxComponentId===null?'':` max="${firstDriver.maxComponentId}"`;
  return `<section class="lan-enrollment"><h2 id="lan-enrollment-heading">Add a Shelly blind</h2><p class="message">Shelly controllers do not appear in Bluetooth discovery. Add one by its LAN address. Use a private LAN IP; no per-device server configuration is needed.</p><form class="lan-enrollment__form" data-enroll-lan aria-labelledby="lan-enrollment-heading" novalidate><label class="field" for="lan-driver-id"><span>Shelly model</span><select id="lan-driver-id" name="driver_id" data-lan-driver required>${driverOptions}</select></label><label class="field" for="lan-base-url"><span>Device IP origin</span><input id="lan-base-url" type="url" name="base_url" inputmode="url" autocomplete="url" required placeholder="http://192.168.1.20" data-lan-base-url aria-invalid="false" aria-describedby="lan-base-url-hint lan-base-url-error"><span id="lan-base-url-hint" class="field-hint">Enter a bare HTTP(S) private LAN IP address.</span><span id="lan-base-url-error" class="field-error" data-lan-base-url-error hidden role="alert"></span></label><label class="field" for="lan-component-id"><span>Component ID</span><input id="lan-component-id" type="number" name="component_id" min="0"${componentMax} step="1" value="0" required data-lan-component-id aria-invalid="false" aria-describedby="lan-component-id-hint lan-component-id-error"><span id="lan-component-id-hint" class="field-hint" data-lan-component-hint>${escapeHtml(firstDriver.componentHint)}</span><span id="lan-component-id-error" class="field-error" data-lan-component-id-error hidden role="alert"></span></label><label class="field" for="lan-display-name"><span>Display name</span><input id="lan-display-name" type="text" name="label" maxlength="64" required data-display-name aria-invalid="false" aria-describedby="lan-display-name-error"><span id="lan-display-name-error" class="field-error" data-lan-label-error hidden role="alert"></span></label>${renderRoomPicker({id:'lan-room-choice',rooms})}<div class="lan-enrollment__actions">${renderButton({label:'Add Shelly blind',type:'submit',icon:'add',variant:'secondary'})}</div></form></section>`;
}

export function syncLanComponentField(form:HTMLElement):void{
  const driverSelect=form.querySelector<HTMLSelectElement>('[data-lan-driver]');
  const componentInput=form.querySelector<HTMLInputElement>('[data-lan-component-id]');
  const hint=form.querySelector<HTMLElement>('[data-lan-component-hint]');
  const selected=driverSelect?Array.from(driverSelect.options).find(option=>option.selected):undefined;
  if(!componentInput||!selected)return;
  const max=selected.dataset.componentMax;
  if(max)componentInput.setAttribute('max',max);
  else componentInput.removeAttribute('max');
  if(hint)hint.textContent=selected.dataset.componentHint||'';
}

export function renderPositionPreset({deviceId, blindLabel, position, selectedPosition, disabled = false, disabledReasonId}: {
  deviceId:string;
  blindLabel:string;
  position:0|25|50|75|100;
  selectedPosition:number;
  disabled?:boolean;
  disabledReasonId?:string;
}): string {
  const label=`Move ${blindLabel} to ${position}% open`;
  const encodedId=encodeURIComponent(deviceId);
  const markup=renderButton({
    label:`${position}%`,
    accessibleLabel:label,
    title:label,
    action:`position:${encodedId}:${position}`,
    variant:'position-preset',
    disabled,
    describedBy:disabled?disabledReasonId:undefined,
  });
  return markup
    .replace('<button ',`<button data-selected="${position===selectedPosition}" `)
    .replace(' data-action=',` data-position-preset="${escapeHtml(encodedId)}:${position}" data-action=`);
}

function renderPositionControl({deviceId, blindLabel, positionClosedPercent, disabled = false, disabledReasonId}: {
  deviceId:string;
  blindLabel:string;
  positionClosedPercent:number;
  disabled?:boolean;
  disabledReasonId?:string;
}): string {
  const id=escapeHtml(deviceId);
  const positionOpenPercent=100-positionClosedPercent;
  const presets=([0,25,50,75,100] as const)
    .map(position=>renderPositionPreset({deviceId,blindLabel,position,selectedPosition:positionOpenPercent,disabled,disabledReasonId}))
    .join('');
  const describedBy=disabled&&disabledReasonId?` aria-describedby="${escapeHtml(disabledReasonId)}"`:'';
  return `<div class="position-control" role="group" aria-label="Set position for ${escapeHtml(blindLabel)}"><div class="position-control__label"><label for="position-${id}">Set position</label><span><output data-position-output="${id}">${positionOpenPercent}%</output> open</span></div><div class="position-range"><span class="position-end position-end--closed">Closed · 0%</span><input id="position-${id}" type="range" min="0" max="100" step="1" value="${positionOpenPercent}" data-position-input="${id}" aria-label="Target position for ${escapeHtml(blindLabel)} in percent open"${describedBy}${disabled ? ' disabled' : ''}><span class="position-end position-end--open">Open · 100%</span></div><div class="position-presets" role="group" aria-label="Position presets for ${escapeHtml(blindLabel)}">${presets}</div><p class="subtle position-preset-hint">Choose a preset to move immediately.</p></div>`;
}

function renderServiceStatus(serviceLabel:string,serviceShortLabel:string,serviceTone:string,panelMode:boolean):string {
  const panelStatusAttributes=panelMode?` role="status" aria-label="${escapeHtml(serviceLabel)}" title="${escapeHtml(serviceLabel)}"`:'';
  return `<span id="service-status" class="service-status"${panelStatusAttributes}><span class="status-dot${serviceTone ? ` ${escapeHtml(serviceTone)}` : ''}" aria-hidden="true"></span><span class="service-status__full">${escapeHtml(serviceLabel)}</span><span class="service-status__short">${escapeHtml(serviceShortLabel)}</span></span>`;
}

export function renderTopbarActions({
  blindCount = 0,
  panelMode = false,
  mobileMode = false,
  demoMode = false,
  serviceLabel = 'Connecting',
  serviceTone = '',
  themePreference = 'auto',
  serviceShortLabel,
  route = 'home',
}: TopbarActionsOptions = {}): string {
  const count = Number.isInteger(blindCount) && blindCount >= 0 ? blindCount : 0;
  const countLabel = `${count} ${count === 1 ? 'blind' : 'blinds'}`;
  const shortLabel=serviceShortLabel||(serviceTone==='good'?'Somaris Ready':serviceTone==='bad'?'Offline':'Check');
  const status=renderServiceStatus(serviceLabel,shortLabel,serviceTone,panelMode);
  if(panelMode)return status;
  const panelCount = panelMode ? `<span class="topbar-device-count">${escapeHtml(countLabel)}</span>` : '';
  const inSettings=route.startsWith('settings/')||route==='service';
  const themeControl=inSettings?'':renderThemeControl({themePreference});
  const refreshButton = inSettings?'':renderButton({label:'Refresh',accessibleLabel:'Refresh',action:'refresh',icon:'refresh',variant:'topbar-action topbar-icon-button topbar-action--compact-label'});
  const settingsButton = '';
  const demoReset = (panelMode || mobileMode) && demoMode ? renderIconButton({label:'Reset demo',action:'demo-reset',icon:'reset',variant:'topbar-action topbar-icon-button'}) : '';
  const demoBadge=demoMode?renderBadge({label:'Demo',tone:'warn'}):'';
  const addAction=demoMode||inSettings?'':renderAddBlindButton();
  return `${status}${panelCount}${demoBadge}${settingsButton}${demoReset}${addAction}${themeControl}${refreshButton}`;
}

export function renderAvailabilitySummary({readyCount,totalCount,available}: {readyCount:number;totalCount:number;available:boolean}):string {
 const total=Math.max(0,Math.floor(totalCount));
 if(!available){
  const label=`Ready status unavailable; ${total} ${total===1?'blind':'blinds'} last known`;
  return `<p class="availability-summary availability-summary--unknown" role="status" aria-label="${escapeHtml(label)}">Ready status unavailable · ${total} last known</p>`;
 }
 const ready=Math.max(0,Math.min(total,Math.floor(readyCount)));
 const attention=total-ready;
 const attentionText=`${attention} ${attention===1?'blind needs':'blinds need'} attention`;
 return `<p class="availability-summary" role="status" aria-label="${escapeHtml(`${ready} ready, ${attentionText}`)}">${ready} ready · ${attentionText}</p>`;
}

interface RefreshIssueView {label:string;error:string;lastSuccessAt:string|null}

export function renderRefreshStatus({disconnected,issues,lastSuccessfulRefreshAt,now=Date.now()}: {
 disconnected:boolean;
 issues:readonly RefreshIssueView[];
 lastSuccessfulRefreshAt:string|null;
 now?:number;
}):string {
 const heading=disconnected?'Disconnected · showing last known data':'Some data could not be refreshed';
 const message=disconnected
  ?'Control actions are paused until the blind list can be refreshed.'
  :'Showing successful sections and last known values for sections that could not be refreshed.';
 const issueMarkup=issues.length?`<ul class="refresh-status__issues">${issues.map(issue=>`<li><strong>${escapeHtml(issue.label)}:</strong> ${escapeHtml(issue.error)} ${issue.lastSuccessAt?`Last successful read ${renderRelativeTime(issue.lastSuccessAt,now)}.`:'No successful read yet.'}</li>`).join('')}</ul>`:'';
 const lastSuccess=lastSuccessfulRefreshAt
  ?`Last successful refresh: ${renderRelativeTime(lastSuccessfulRefreshAt,now)}.`
  :'No complete refresh has succeeded yet.';
 return `<section class="refresh-status refresh-status--${disconnected?'disconnected':'partial'}" role="status" aria-label="${disconnected?'Connection status':'Refresh status'}" data-refresh-status><div class="refresh-status__copy"><h2>${heading}</h2><p>${message}</p><p class="refresh-status__last-success">${lastSuccess}</p>${issueMarkup}</div>${renderButton({label:'Retry refresh',action:'refresh',variant:'secondary refresh-status__retry',icon:'refresh'})}</section>`;
}
export function renderUpdateStatus({busy,activationPending,reloadPending}: {
 busy:boolean;
 activationPending:boolean;
 reloadPending:boolean;
}):string {
 const message=reloadPending
  ?'This tab will reload automatically after you save or discard drafts and active operations finish.'
  :activationPending
   ?'Somaris will install the update and reload after the current work is safe.'
   :busy
    ?'An update is ready. You can keep working; installing waits for drafts and active operations to finish.'
    :'An update is ready. Install it when you are ready; Somaris will protect active work.';
 return `<section class="update-status" role="status" aria-label="Somaris update" data-update-status><div class="update-status__copy"><h2>Dashboard update ${reloadPending?'installed':'ready'}</h2><p>${message}</p></div>${reloadPending?'':renderButton({label:busy?'Install when safe':'Install update',action:'pwa-update',variant:'secondary update-status__install',icon:'refresh'})}</section>`;
}

function renderNavigationItem({href,label,icon,active=false,className='navigation-item',labelClass=''}:NavigationItemOptions):string {
  const safeLabelClass=labelClass?` class="${escapeHtml(labelClass)}"`:'';
  return `<a class="${escapeHtml(className)}" href="${escapeHtml(href)}" aria-label="${escapeHtml(label)}"${active?' aria-current="page"':''}>${icon?iconMarkup(icon):''}<span${safeLabelClass}>${escapeHtml(label)}</span></a>`;
}

export function renderSectionNavigation({label,items,className='section-navigation',activeHref}:{
  label:string;
  items:readonly {href:string;label:string;icon?:string;active?:boolean}[];
  className?:string;
  activeHref?:string;
}):string {
  const links=items.map(item=>`<li>${renderNavigationItem({...item,active:item.active??item.href===activeHref,className:`${className}__link`})}</li>`).join('');
  return `<nav class="${escapeHtml(className)}" aria-label="${escapeHtml(label)}"><ul>${links}</ul></nav>`;
}

export function renderMobileTabs(route = 'home'): string {
  return renderPrimaryNavigation(route,'mobile');
}

export function renderDesktopTabs(route = 'home'): string {
  return renderPrimaryNavigation(route,'desktop');
}

export function renderPanelNavigation(route='home',options:{demoMode?:boolean;movingBlinds?:readonly {id:string;label:string}[]}={}):string {
 const active=route.startsWith('details/')||route==='add'?'home':route.startsWith('settings/')||route==='service'?'settings':route;
 const items=[
  ['home','Blinds','home'],['rooms','Rooms','rooms'],['activity','Activity','activity'],['settings','Settings','settings'],
 ] as const;
 const tiles=items.map(([id,label,icon])=>renderNavigationItem({href:`#${id}`,label,icon,active:active===id,className:'mobile-tab panel-navigation-tile',labelClass:'mobile-tab__label'})).join('');
 const stopActions=(options.movingBlinds||[]).map(blind=>renderButton({
  label:`Stop ${blind.label}`,action:`command:stop:${encodeURIComponent(blind.id)}`,icon:'stop',variant:'danger panel-menu-stop',
 })).join('');
 const stopMarkup=stopActions?`<div class="panel-menu-stops" role="group" aria-label="Stop moving blinds">${stopActions}</div>`:'';
 const demoReset=options.demoMode?renderButton({label:'Reset demo',title:'Reset demo',action:'demo-reset',icon:'reset',variant:'secondary panel-menu-utility'}):'';
 const utilities=`<div class="panel-menu-actions" role="group" aria-label="Panel tools">${renderButton({label:'Refresh status',action:'refresh',icon:'refresh',variant:'secondary panel-menu-utility'})}${demoReset}</div>`;
 return `<details class="panel-navigation" data-preserve-open="panel-navigation"><summary role="button" aria-label="Open navigation menu" aria-controls="panel-menu" aria-expanded="false"><span class="panel-menu-trigger__open">Menu</span><span class="panel-menu-trigger__close">Close</span></summary><div class="panel-menu-backdrop" data-panel-menu-backdrop aria-hidden="true"></div><section class="panel-menu" id="panel-menu" aria-label="Panel navigation"><nav class="panel-menu-navigation" aria-label="Main navigation">${tiles}</nav>${stopMarkup}${utilities}</section></details>`;
}

export function renderPanelRefreshControl({deviceId,label,feedback}: {
 deviceId:string;
 label:string;
 feedback?:{state:'loading'|'unavailable'|'success'|'error';message:string};
}):string {
 const state=feedback?.state||'idle';
 const status=feedback?.message||'';
 const action=renderButton({label:`Refresh status for ${label}`,accessibleLabel:`Refresh status for ${label}`,action:`refresh-blind:${encodeURIComponent(deviceId)}`,icon:state==='loading'?'spinner':'refresh',iconOnly:true,title:`Refresh status for ${label}`,variant:'panel-refresh-button',disabled:state==='loading'});
 return `<div class="panel-refresh-slot" data-panel-refresh-device="${escapeHtml(deviceId)}" data-refresh-state="${state}"><span class="panel-refresh-feedback panel-refresh-feedback--${state}" data-panel-refresh-status role="status" aria-live="polite" aria-atomic="true" title="${escapeHtml(status)}">${escapeHtml(status)}</span>${action}</div>`;
}

function renderPrimaryNavigation(route:string,mode:'desktop'|'mobile'):string {
  const active = route.startsWith('details/') || route === 'add' ? 'home' : route.startsWith('settings/') || route === 'service' ? 'settings' : route;
  const tabs = [
    ['home','Blinds','home'],['activity','Activity','activity'],['rooms','Rooms','rooms'],['settings','Settings','settings'],
  ] as const;
  const links=tabs.map(([id,label,icon])=>renderNavigationItem({href:`#${id}`,label,icon,active:active===id,className:'mobile-tab',labelClass:'mobile-tab__label'})).join('');
  return `<nav class="primary-navigation ${mode==='mobile'?'mobile-tabs':'desktop-tabs'}" aria-label="Main navigation">${links}</nav>`;
}

export function renderEmptyState({title, description, icon = null, actionMarkup = ''}: {
  title: string;
  description: string;
  icon?: string | null;
  actionMarkup?: string;
}): string {
  const illustration=icon ? `<div class="empty-icon empty-illustration">${iconMarkup(icon)}</div>` : '';
  return `<div class="panel empty">${illustration}<h3>${escapeHtml(title)}</h3><p>${escapeHtml(description)}</p>${actionMarkup}</div>`;
}

export function renderAddDeviceEmptyState({demoMode, adapterAvailable}: {demoMode: boolean; adapterAvailable: boolean}): string {
  if (demoMode) {
    return renderEmptyState({
      title:'Demo devices are ready',
      description:'This demo uses four simulated blinds. Adding Bluetooth devices is unavailable here.',
      icon:'home',
    });
  }
  const description=adapterAvailable
    ? 'Keep your blind nearby and refresh in a moment.'
    : 'The Bluetooth adapter is unavailable. Check the service status and try again.';
  return renderEmptyState({
    title:'No new blinds found',
    description,
    icon:'home',
    actionMarkup:renderIconButton({label:'Refresh devices',action:'refresh',icon:'refresh',variant:'secondary'}),
  });
}

export function renderHomeContent({deviceListMarkup, demoHintMarkup = '', enrollmentConfirmationMarkup = '', supportingMarkup = ''}: {
  deviceListMarkup: string;
  demoHintMarkup?: string;
  enrollmentConfirmationMarkup?: string;
  supportingMarkup?: string;
}): string {
  return `${demoHintMarkup}${enrollmentConfirmationMarkup}${deviceListMarkup}${supportingMarkup}`;
}

export function renderDisclosure({label, contentMarkup, variant = ''}: {label: string; contentMarkup: string; variant?: string}): string {
  const classes=['disclosure',variant].filter(Boolean).map(escapeHtml).join(' ');
  const name=escapeHtml(label);
  return `<details class="${classes}"><summary class="disclosure__trigger"><span class="disclosure__label">${name}</span>${iconMarkup('chevron')}</summary><div class="disclosure__content">${contentMarkup}</div></details>`;
}

export function renderBlindActions({deviceId, blindLabel, panelMode = false, disabled = false, busy = false, movementDisabled = false, supportsPosition = false, positionClosedPercent = 100, currentClosedPercent, currentPositionFresh = false,disabledReason='',positionDisclosure=false,policy:providedPolicy}: BlindActionsOptions): string {
  const policy=providedPolicy||createBlindControlPolicy({
    serviceAvailable:!disabled,
    deviceAvailable:!disabled,
    serviceReason:disabledReason,
    availabilityReason:disabledReason,
    busy,
    batchLocked:movementDisabled,
    restrictionReason:disabledReason,
    currentPositionFresh,
    currentClosedPercent,
  });
  const redundantAction=policy.redundantAction;
  const primaryAction=!policy.canMove?'stop':redundantAction==='open'?'close':'open';
  const actions = [
    ['open', 'Open'],
    ['stop', 'Stop'],
    ['close', 'Close'],
  ] as const;
  const idPart=deviceId.replace(/[^A-Za-z0-9_-]/g,'-');
  const reasons=new Map<string,string>();
  const sharedReason=policy.movementReason;
  const sharedReasonId=sharedReason?blindControlReasonId(deviceId):undefined;
  if(sharedReason&&sharedReasonId)reasons.set(sharedReasonId,sharedReason);
  const disabledPosition=!policy.canMove;
  const positionReasonId=disabledPosition?sharedReasonId:undefined;
  let positionControls=supportsPosition && !panelMode
    ? renderPositionControl({deviceId,blindLabel,positionClosedPercent,disabled:disabledPosition,disabledReasonId:positionReasonId})
    : '';
  if(positionControls&&positionDisclosure)positionControls=renderDisclosure({label:'Set position',contentMarkup:positionControls,variant:'position-disclosure'});
  const buttons=actions.map(([action, label]) => {
    const accessibleLabel = `${label} ${blindLabel}`;
    const variant=[action===primaryAction?'button--primary':'secondary',panelMode?'panel-target':''].filter(Boolean).join(' ');
    const buttonDisabled=!blindActionAllowed(policy,action);
    const reason=buttonDisabled?blindActionReason(policy,action):'';
    const separateStopReason=action==='stop'&&!policy.canStop&&policy.stopReason!==sharedReason;
    const reasonId=reason?(separateStopReason?`control-reason-${idPart}-stop`:sharedReasonId||`control-reason-${idPart}-${action}`):undefined;
    if(reason&&reasonId&&(separateStopReason||!sharedReason))reasons.set(reasonId,reason);
    return renderButton({
      label,
      accessibleLabel,
      action:`command:${action}:${deviceId}`,
      variant,
      disabled:buttonDisabled,
      icon:action,
      iconOnly:panelMode,
      title:panelMode ? accessibleLabel : '',
      describedBy:reasonId,
    });
  }).join('');
  const reasonMarkup=[...reasons].map(([id,message])=>renderControlReason({id,message})).join('');
  return `<div class="controls" role="group" aria-label="${escapeHtml(blindLabel)} controls">${buttons}${positionControls}${reasonMarkup}</div>`;
}

export function renderBatchFeedback(batch: BatchFeedbackView | null | undefined): string {
  return renderBatchFeedbackMarkup(batch,escapeHtml,renderButton);
}

const batchExclusionLabels:Record<string,string>={not_seen:'not seen recently',stale:'stale observation',ambiguous:'ambiguous identity',unavailable:'unavailable',cooldown:'movement cooldown',calibration_active:'calibration active',busy:'command in progress',outcome_uncertain:'command outcome uncertain',unsupported_action:'action unavailable',already_open:'already reported open',already_closed:'already reported closed'};
export function renderBatchScopeConfirmation(preview:BatchScopePreview,scopeKey:string,disabled=false):string {
 const actionLabel=preview.action==='open'?'Open':'Close';
 const scopeName=preview.roomName||'all blinds';
 if(preview.checking)return `<section class="confirmation-panel panel batch-preview" role="group" aria-label="${actionLabel} ${escapeHtml(scopeName)}?"><div class="confirmation-copy"><h2 tabindex="-1" data-batch-heading>${actionLabel} ${escapeHtml(scopeName)}?</h2><p role="status">Checking current blind availability…</p></div><div class="confirmation-actions">${renderButton({label:'Cancel',action:'batch-action-cancel',variant:'secondary'})}</div></section>`;
 const readyCount=preview.expectedReadyIds.length;
 const excluded=preview.excluded.length?`<ul class="batch-preview__excluded">${preview.excluded.map(item=>`<li>${escapeHtml(item.label)} · ${escapeHtml(batchExclusionLabels[item.reason]||item.reason.replaceAll('_',' '))}</li>`).join('')}</ul>`:'';
 const message=readyCount===0
  ?`No blinds in ${scopeName} are ready for this ${actionLabel.toLowerCase()} command. Review the skipped list or cancel.`
  :readyCount===1?`Send one ${actionLabel.toLowerCase()} command to the ready blind in ${scopeName}.`
   :`Send ${actionLabel.toLowerCase()} commands to ${readyCount} ready blinds in ${scopeName}.`;
 const memberSummary=`<p class="batch-preview__members">${preview.targetIds.length} ${preview.targetIds.length===1?'blind':'blinds'} in this scope · ${readyCount} ready${preview.excluded.length?` · ${preview.excluded.length} skipped`:''}</p>`;
 const ready=preview.readyTargets.length?`<div class="batch-preview__ready"><strong>Ready for this command</strong><ul>${preview.readyTargets.map(item=>`<li>${escapeHtml(item.label)}</li>`).join('')}</ul></div>`:'';
 const skipped=preview.excluded.length?`<div class="batch-preview__skipped"><strong>Skipped from this command</strong>${excluded}</div>`:'';
 return `<section class="confirmation-panel panel batch-preview" role="group" aria-label="${actionLabel} ${escapeHtml(scopeName)}?"><div class="confirmation-copy"><h2 tabindex="-1" data-batch-heading>${actionLabel} ${escapeHtml(scopeName)}?</h2><p>${escapeHtml(message)}</p>${preview.notice?`<p class="message warn" role="status">${escapeHtml(preview.notice)}</p>`:''}${memberSummary}${ready}${skipped}</div><div class="confirmation-actions">${renderButton({label:'Cancel',action:'batch-action-cancel',variant:'secondary'})}${renderButton({label:`${actionLabel} ${preview.roomName?'room':'all'}`,action:`batch-scope-confirm:${encodeURIComponent(scopeKey)}`,variant:preview.action==='open'?'primary':'danger',disabled:disabled||readyCount===0})}</div></section>`;
}

export function renderRoomBatchControls({room,roomId,memberCount,openReadyCount,closeReadyCount,preview,disabled=false,busy=false}:{room:string;roomId:string;memberCount:number;openReadyCount:number;closeReadyCount:number;preview?:BatchScopePreview|null;disabled?:boolean;busy?:boolean}):string {
 const openUnavailable=disabled||busy||openReadyCount<1;
 const closeUnavailable=disabled||busy||closeReadyCount<1;
 const action=preview?.roomId===roomId?preview:null;
 const scopeKey=`room~${roomId}`;
 const actions=action?'':`<div class="room-batch-controls__actions">${renderButton({label:'Open room',action:`room-batch:open:${encodeURIComponent(roomId)}`,variant:'secondary',disabled:openUnavailable})}${renderButton({label:'Close room',action:`room-batch:close:${encodeURIComponent(roomId)}`,variant:'secondary',disabled:closeUnavailable})}</div>`;
 const confirmation=action?renderBatchScopeConfirmation(action,scopeKey,disabled||busy):'';
 return `<div class="room-batch-controls" data-room-batch-id="${escapeHtml(roomId)}" data-batch-scope-heading tabindex="-1" role="group" aria-label="${escapeHtml(room)} controls"><p><span>Open: ${openReadyCount} ready</span> · <span>Close: ${closeReadyCount} ready</span> of ${memberCount} ${memberCount===1?'blind':'blinds'}</p>${actions}${confirmation}</div>`;
}

function renderAllBlindsAction(action:'open'|'close',ready:number,disabled:boolean,panelMode:boolean):string {
 const verb=action==='open'?'Open':'Close';
 const label=`${verb} all`;
 const accessibleLabel=`${verb} all blinds · ${ready} ready`;
 const variant=panelMode?(action==='open'?'panel-target':'secondary panel-target'):(action==='open'?'':'secondary');
 return renderButton({label:panelMode?label:`${label} · ${ready} ready`,accessibleLabel,action:`batch:${action}`,
  icon:action,iconOnly:panelMode,title:panelMode?accessibleLabel:'',variant,disabled});
}

export function renderBatchControls({blindCount = 0, eligibleCount = 0,openReadyCount=eligibleCount,closeReadyCount=eligibleCount, disabled = false, busy = false, panelMode = false, mobileMode = false, batch = null,confirmingAction=null,preview=null}: BatchControlsOptions & {preview?:BatchScopePreview|null} = {}): string {
  if (blindCount < 1 && !batch) return '';
  const openUnavailable=disabled||busy||openReadyCount<1;
  const closeUnavailable=disabled||busy||closeReadyCount<1;
  const description=`Open: ${openReadyCount} ready · Close: ${closeReadyCount} ready.`;
  const panelVariant = panelMode ? ' all-blinds-controls--panel' : mobileMode ? ' all-blinds-controls--mobile' : '';
  const confirmedAction=confirmingAction;
  const actionButtons=confirmedAction?'':renderAllBlindsAction('open',openReadyCount,openUnavailable,panelMode)+renderAllBlindsAction('close',closeReadyCount,closeUnavailable,panelMode);
  const actionMarkup=confirmedAction||preview?'':`<div class="all-blinds-actions">${actionButtons}</div>`;
  const confirmedReadyCount=confirmedAction==='open'?openReadyCount:closeReadyCount;
  const confirmation=preview?renderBatchScopeConfirmation(preview,'global',disabled||busy):confirmedAction?renderConfirmationPanel({
    title:`${confirmedAction==='open'?'Open':'Close'} all blinds?`,
    message:`This will send a ${confirmedAction} command to all ${confirmedReadyCount} ready blinds. You can stop an individual blind while it moves.`,
    confirmLabel:`${confirmedAction==='open'?'Open':'Close'} all`,
    confirmAction:`batch-${confirmedAction}-confirm`,
    cancelAction:'batch-action-cancel',
    disabled:disabled||busy||confirmedReadyCount<1,
    confirmVariant:confirmedAction==='open'?'primary':'danger',
  }):'';
  const controls = blindCount > 0
    ? `<section class="all-blinds-controls${panelVariant}" data-batch-scope-heading tabindex="-1" aria-label="All blinds controls"${busy ? ' aria-busy="true"' : ''}><div class="all-blinds-copy${mobileMode?' visually-hidden':''}"><h2>All blinds</h2><p>${escapeHtml(description)}</p></div>${actionMarkup}${confirmation}${renderBatchFeedback(batch)}</section>`
    : '';
  return `${controls}${blindCount < 1 ? renderBatchFeedback(batch) : ''}`;
}

export function renderBlindCard({
  id,
  label,
  isSimulated=false,
  room,
  lastSeen,
  availabilityLabel,
  availabilityTone = '',
  availabilityStatus = 'unavailable',
  positionPercent,
  movementStatus,
  blindLines = 0,
  controlsMarkup,
  messageMarkup = '',
  refreshActionMarkup = '',
  footerMarkup = '',
  panelMode = false,
  mobileMode = false,
  desktopOverview=false,
  targetPositionPercent,
  supportsPosition = false,
  showPositionCue = false,
  showRoom = false,
  positionDisabled=false,
  positionReasonId,
  positionFreshness,
  positionObservedAt,
  now=Date.now(),
}: BlindCardOptions): string {
  const slats = '<i></i>'.repeat(Math.max(0, Math.min(11, blindLines)));
  const fill=`<span class="blind-art__fill" style="--blind-fill:${Math.max(0,Math.min(100,positionPercent??0))}%">${slats}</span>`;
  const cardVariant = [panelMode&&'card--panel',mobileMode&&'card--mobile-focus',desktopOverview&&'card--overview'].filter(Boolean).map(value=>` ${value}`).join('');
  const displayVariant = panelMode ? ' blind-display--panel' : '';
  const header = renderDeviceCardHeader({id, label, availabilityLabel, availabilityTone, availabilityStatus, isSimulated, room, showRoom, lastSeen, panelMode});
  const status = renderBlindStatus({positionPercent, movementStatus, panelMode,positionFreshness,positionObservedAt,now});
  const positionReadout=!panelMode?renderPositionReadout({currentClosedPercent:positionPercent,targetClosedPercent:targetPositionPercent}):'';
  const percentOpen=positionPercent===null||positionPercent===undefined?null:100-positionPercent;
  const graphic = supportsPosition && !panelMode && !desktopOverview
    ? `<div class="blind-art-wrap"><div class="blind-art blind-art--interactive" data-position-graphic="${escapeHtml(id)}" role="slider" tabindex="${positionDisabled?-1:0}" aria-disabled="${positionDisabled}"${positionDisabled&&positionReasonId?` aria-describedby="${escapeHtml(positionReasonId)}"`:''} aria-valuemin="0" aria-valuemax="100" aria-valuenow="${escapeHtml(percentOpen ?? 0)}" aria-valuetext="${escapeHtml(percentOpen===null?'Position unavailable':`${percentOpen}% open`)}" aria-label="Blind position for ${escapeHtml(label)}, percent open" data-movement="${escapeHtml(movementStatus)}">${fill}</div>${showPositionCue?'<span class="position-cue">Drag to set position</span>':''}</div>`
    : `<div class="blind-art" data-movement="${escapeHtml(movementStatus)}" aria-hidden="true">${fill}</div>`;
  const overviewGraphic=renderOverviewGraphic({desktopOverview,supportsPosition,graphic,deviceId:id,blindLabel:label,positionPercent});
  return `<article class="card${cardVariant}" data-device-card="${escapeHtml(id)}" data-room="${escapeHtml(room||'')}">${header}<div class="blind-display${displayVariant}">${status}${positionReadout}${overviewGraphic}${refreshActionMarkup}</div>${controlsMarkup}<div class="card-messages" data-card-messages="${escapeHtml(id)}">${messageMarkup}</div><div class="card-foot">${footerMarkup}</div></article>`;
}
