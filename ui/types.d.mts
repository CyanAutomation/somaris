export type Tone = 'info' | 'success' | 'warning' | 'error';

export type VisualTone = '' | 'warn' | 'bad' | 'good' | 'success' | 'error';

export type DisplayPreference = 'auto' | 'mobile' | 'panel' | 'desktop';

export type Availability = 'ready' | 'stale' | 'not_seen' | 'ambiguous' | 'unavailable';

export type BlindAction = 'open' | 'close' | 'stop' | 'toggle' | 'set_position' | 'set_motor_speed'
  | 'calibration_start' | 'calibration_nudge_open' | 'calibration_set_open_limit'
  | 'calibration_nudge_closed' | 'calibration_set_closed_limit' | 'calibration_stop';

export type CommandStatus =
  | 'queued'
  | 'connecting'
  | 'deferred'
  | 'write_acknowledged'
  | 'outcome_unknown'
  | 'write_failed'
  | 'connection_failed'
  | 'expired'
  | 'cancelled';

export type BatchStatus = 'submitting' | 'checking' | 'outcome_unknown' | 'queued' | 'running'
  | 'completed' | 'partial' | 'failed' | 'rejected';

export type BatchAction = 'open' | 'close';
export type BatchOperation = BatchAction | 'set_position';

export interface Position {
  current_closed_percent?: number | null;
  target_closed_percent?: number | null;
}

export interface Enrollment {
  id: string;
  logical_id?: string;
  advertised_name?: string | null;
  label?: string;
  is_simulated?: boolean;
  driver_id?: string | null;
  room?: string;
  room_id?: string;
}

export interface ManagedDevice {
  enrollment: Enrollment;
  availability?: Availability;
  position?: Position | null;
  position_freshness?: string;
  position_observed_at?: string | null;
  last_seen_at?: string | null;
  advertisement_age_ms?: number | null;
  gatt_readiness?: GattReadiness | null;
  motion_feedback?: MotionFeedback | null;
  capabilities?: Record<string, boolean>;
  batch_eligibility?: Partial<Record<'open'|'close'|'stop',string|null>>;
  movement_reconciliation_required?: boolean;
  calibration_mode_active?: boolean;
  battery?: BatteryReading | null;
}

export interface RoomSummary {
  id?: string;
  name: string;
  blind_count: number;
  presentation?: RoomPresentation;
}

export interface RoomPresentation {
  display_order?: number;
  color?: 'slate'|'blue'|'green'|'amber'|'rose'|'violet';
  icon?: RoomIconName;
}

export type RoomIconName = 'home'|'rooms'|'activity'|'service'|'display'
  | 'bedroom'|'living_room'|'kitchen'|'bathroom'|'office'|'entryway';

export interface PortableConfiguration {
  format: 'somaris-config';
  version: number;
  settings: {
    simulator_enabled?: boolean;
    log_level?: string;
    history_api_enabled?: boolean;
    history_retention?: number;
    queue_max_outstanding?: number;
    queue_max_queued_per_device?: number;
    adapter_concurrency?: number;
    adapter_scan_window_ms?: number;
    queue_wait_timeout_seconds?: number;
  };
  rooms: Array<{id:string;name:string;presentation?:RoomPresentation}>;
  ui?: {
    theme?: 'auto'|'dark'|'light'|'high_contrast';
    display_mode?: DisplayPreference;
  };
}

export interface ConfigurationChangeSet {
  setting_changes: Array<{key:string;current:unknown;imported:unknown;requires_restart:boolean}>;
  rooms_added: Array<{id:string;name:string;presentation?:RoomPresentation}>;
  rooms_renamed: Array<{id:string;current_name:string;imported_name:string}>;
  skipped_environment_settings: string[];
}

export interface PortableConfigPreview extends ConfigurationChangeSet {
  source_schema_version?:number;
  configuration_sha256?:string;
  rooms_presentation_changed?:Array<{id:string;name:string;changes:Array<{key:string;current:unknown;imported:unknown}>}>;
  pending_restart: string[];
  ui_preferences?:PortableConfiguration['ui'];
  ui_changes?:Array<{key:string;current:string;imported:string}>;
}

export type ConfigSyncSettingKey='simulator_enabled'|'log_level'|'history_api_enabled'|'history_retention'
 |'queue_max_outstanding'|'queue_max_queued_per_device'|'adapter_concurrency'|'adapter_scan_window_ms'|'queue_wait_timeout_seconds';

export interface ConfigSyncWriteScope {
 settings:ConfigSyncSettingKey[];
 room_configuration:boolean;
}

export interface ConfigSyncStatus {
 enabled:boolean;
 source_url:string|null;
 scope:ConfigSyncWriteScope;
 status:'disabled'|'checking'|'up_to_date'|'applied'|'local_conflict'|'failed'|'paused';
 management_revision:number;
 last_source_sha256:string|null;
 last_service_sha256:string|null;
 last_checked_at:string|null;
 last_successful_apply_at:string|null;
 next_check_at:string|null;
 last_error_code:string|null;
}

export interface ConfigSyncPreview extends ConfigurationChangeSet {
 source_url:string;
 source_schema_version:1|2|3;
 source_sha256:string;
 service_sha256:string;
 settings_revision:number;
 configuration_sha256:string;
 management_revision:number;
 scope:ConfigSyncWriteScope;
 rooms_presentation_changed:Array<{id:string;name:string;changes:Array<{key:string;current:unknown;imported:unknown}>}>;
 excluded_source_settings:string[];
 pending_restart:string[];
 local_changes:string[];
 conflicts:string[];
 ignored_browser_preferences:boolean;
}

export interface Observation {
  id: string;
  logical_id?: string;
  advertised_name?: string | null;
  device_name?: string | null;
  is_simulated?: boolean;
  freshness?: string;
  last_seen_at?: string | null;
  advertisement_age_ms?: number | null;
  movement_status?: 'opening' | 'closing' | 'stopped' | 'at_target' | 'unavailable';
  rssi_dbm?: number | null;
  battery?: BatteryReading | null;
}

export type ObservationIdentity = Pick<Observation, 'logical_id' | 'advertised_name' | 'is_simulated'>
  & Partial<Omit<Observation, 'logical_id' | 'advertised_name' | 'is_simulated'>>;

export interface GattReadiness {
  status?: CommandStatus | 'untested';
  cooldown_until?: string | null;
  transport_evidence?: string;
  last_write_at?: string | null;
  last_attempt_at?: string | null;
  last_write_acknowledged_at?: string | null;
  failure_code?: string | null;
  error_code?: string | null;
  failure_stage?: string | null;
}

export interface MotionFeedback {
  status?: 'awaiting_progress' | 'progress_observed' | 'stalled' | 'target_reached' | 'unavailable';
  estimated_travel_rate_percent_per_second?: number | null;
  [key: string]: unknown;
}

export interface BatteryReading {
  percent_estimate?: number | null;
  status?: string;
  voltage_mv?: number | null;
  observed_at?: string | null;
}

export interface CommandRecord {
  id?: string;
  status: CommandStatus;
  action?: BlindAction;
  accepted_at?: string;
  retryable?: boolean;
  failure_stage?: string;
  [key: string]: unknown;
}

export interface ActivityEntry {
  kind: string;
  subject?: string;
  action?: string;
  status?: string;
  detail?: string;
  occurred_at?: string;
  completed_at?: string;
}

export interface SkippedBlind {
  label?: string;
  availability?: string;
}

export interface BatchTarget {
  managed_device_id?: string;
  label?: string;
  status: CommandStatus;
}

export interface BatchResponse {
  id: string;
  action: BatchOperation;
  status: Exclude<BatchStatus, 'submitting' | 'checking' | 'outcome_unknown'>;
  target_count?: number;
  acknowledged_count?: number;
  failed_count?: number;
  pending_count?: number;
  skipped_count?: number;
  skipped?: SkippedBlind[];
  targets?: BatchTarget[];
  error?: string;
  [key: string]: unknown;
}

export interface BatchState {
  id?: string | null;
  action: BatchOperation;
  status: BatchStatus;
  idempotencyKey?: string;
  targetIds?: string[];
  expectedReadyTargetIds?: string[];
  roomId?: string;
  positionsClosedPercent?:Record<string,number>;
  submittedAt?:string;
  data?: Partial<BatchResponse> | null;
  error?: string | null;
  errorCode?: string | null;
  target_count?: number;
  acknowledged_count?: number;
  failed_count?: number;
  pending_count?: number;
  skipped_count?: number;
  skipped?: SkippedBlind[];
  targets?: BatchTarget[];
}

export interface Diagnostics {
  demo_mode?: boolean;
  simulator_ready?: boolean;
  runtime?: RuntimeInfo;
  scanner?: {
    adapter_available?: boolean;
    scan_active?: boolean;
    status?: string;
    soma_advertisements_seen?: number;
    last_error_code?: string | null;
  };
  history_enabled?: boolean;
}

export interface RuntimeInfo {
  mode: 'demo'|'standard';
  hardware_enabled: boolean;
  hardware_disabled_by_policy: boolean;
  startup_config: {
    source: 'legacy_environment'|'remote_url'|'mounted_file';
    revision: string|null;
    sha256: string|null;
    template_status: 'built_in_default'|'configured'|'invalid_fallback';
    legacy_demo_override: boolean;
  };
}

export type RefreshSectionName = 'managed'|'observations'|'diagnostics'|'simulators'|'activity'|'rooms';

export interface RefreshSectionStatus {
  lastSuccessAt: string|null;
  error: string|null;
}

export type RefreshSections = Record<RefreshSectionName,RefreshSectionStatus>;

export interface SettingValue<T> {
  value: T;
  default: T;
  source: 'env' | 'file' | 'default';
  locked: boolean;
  requires_restart: boolean;
  constraints: string[];
}

export interface SettingsSnapshot {
  values: {
    simulator_enabled: SettingValue<boolean>;
    allowed_origins: SettingValue<string[]>;
    log_level: SettingValue<string>;
    history_api_enabled: SettingValue<boolean>;
    history_retention: SettingValue<number>;
    queue_max_outstanding: SettingValue<number>;
    queue_max_queued_per_device: SettingValue<number>;
    adapter_concurrency: SettingValue<number>;
    adapter_scan_window_ms: SettingValue<number>;
    queue_wait_timeout_seconds: SettingValue<number>;
  };
  pending_restart: string[];
}

export interface AdminAuthStatus {
  configured: boolean;
  authenticated: boolean;
  setup_required: boolean;
}

export interface SetupCheck {
  key: string;
  label: string;
  status: 'ok' | 'attention' | 'not_applicable' | 'not_configured' | 'local_only' | 'unknown';
  message: string;
  fix?: string;
}

export interface SetupChecks {
  checks: SetupCheck[];
}

export interface Simulator {
  id: string;
  advertised_name: string;
  current_closed_percent?: number;
  target_closed_percent?: number;
  motor_current_closed_percent?: number;
  motor_target_closed_percent?: number;
  motor_stalled?: boolean;
  scenario?: string;
  wireless_profile?: string;
  battery_state?: string;
  battery_percent_estimate?: number;
  travel_rate_percent_per_second?: number;
}

export interface SnackbarAction {
  label: string;
  action: string;
  icon?: string;
}

export interface Notification {
  message: string;
  tone?: Tone;
  key?: string | null;
  action?: SnackbarAction | null;
  duration?: number;
  details?: string[];
}

export interface Scheduler {
  now(): number;
  setTimeout(callback: () => void, delay: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface SnackbarItem extends Notification {
  id: string;
  tone: Tone;
  key: string | null;
  action: SnackbarAction | null;
  duration: number;
}

export interface ApiError extends Error {
  status?: number;
  code?: string;
}

export type ApiRequest = (path: string, options?: RequestInit) => Promise<unknown>;

export interface DashboardData {
  demoMode: boolean;
  managed: ManagedDevice[];
  rooms: RoomSummary[];
  observations: Observation[];
  diagnostics: Diagnostics | null;
  activity: ActivityEntry[];
  commands: Record<string, CommandRecord>;
  batch: BatchState | null;
  serviceError: string | null;
  confirmingRemovalId: string | null;
  pendingRemovalFocusId: string | null;
  removingEnrollmentId: string | null;
  busy: Set<string>;
  reconciliationRequired: Set<string>;
  tokens: Record<string, symbol>;
  simulators: Simulator[] | null;
  lastSuccessfulRefreshAt: string|null;
  refreshSections: RefreshSections;
  notifications?: Notification[];
}

export interface RefreshTarget extends Partial<DashboardData> {
  notify?: (item: Notification) => unknown;
  dismissNotification?: (key: string) => unknown;
}

export interface DashboardState extends DashboardData {
  notify: (item: Notification) => unknown;
  dismissNotification: (key: string) => unknown;
}
