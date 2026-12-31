import { escapeHtml, renderBlindActions, renderBlindCard, renderBlindStatus, movementStatusFromPositions, renderIcon, renderButton, renderIconButton, renderLinkButton, renderDismissButton, renderDemoBanner, renderRoomGroup, renderRoomSections, renderRoomCollection, renderRoomPicker, roomFromChoice, renderServiceSummary, renderIconLinkButton, renderDestructiveButton, renderConfirmationPanel, renderDeviceList, renderChoiceField, renderTopbarActions, renderAvailabilitySummary, renderRefreshStatus, DISPLAY_MODE_OPTIONS, renderHomeSupportingSections, syncLanComponentField, renderBatchControls, renderBatchFeedback, renderRoomBatchControls, renderPanelNotice, renderInfoGrid, renderBatteryReading, renderRelativeTime, relativeTimeLabel, renderActivitySection, renderBackButton, renderMotorSpeedControl, renderCalibrationControls, renderEmptyState, renderHomeContent, renderEnrollmentConfirmation, renderPageHeader, renderDisclosure, renderMobileTabs, renderDesktopTabs, renderPanelNavigation, renderPanelRefreshControl, blindLabelWithoutRoom, renderSnackbar, renderSnackbarRegion, renderUpdateStatus, } from './components.mjs';
import { UI_PAGE_SIZE, windowPage, renderLoadMore } from './pagination.mjs';
import { changeAdministratorPassphrase, passphraseConfirmationError, passphraseLengthError } from './admin-auth.mjs';
import { createLazyModule } from './lazy-module.mjs';
import { SHELLY_LAN_DRIVERS, parseShellyOrigin, validateShellyComponentId } from './lan-enrollment.mjs';
import { SnackbarQueue } from './snackbar.mjs';
import { PortableConfigImportSession, createGitHubRawConfigSource, portableConfigPreviewHasChanges } from './portable-config-import.mjs';
import { clearRememberedConfigUrl, readRememberedConfigUrl, rememberConfigUrl } from './remembered-config-url.mjs';
import { mountClock } from './clock.mjs';
import { blindActionReason, blindCommandAllowed, blindControlReasonId, createBlindControlPolicy, positionKeyboardValue } from './blind-control.mjs';
import { captureOpenDisclosures, restoreOpenDisclosures, scrollPositionAfterRender, shouldDeferRefreshRender } from './render-state.mjs';
import { reconcileMarkup } from './dom-reconcile.mjs';
import { renderEvidenceTimeline, connectionIsBlocked, blindRefreshFeedback, renderBatchUndoReview, failureWasSuperseded } from './primitives.mjs';
import { batchFeedbackForScope } from './batch-feedback.mjs';
import { buildBatchScopePreview, batchScopeFromServer, sameBatchScope, positionBatchScopeFromServer } from './batch-scope.mjs';
import { ConfigSyncManagementSession } from './config-sync-settings.mjs';
export { shouldDeferRefreshRender };
export { escapeHtml };
const displayModes = new Set(DISPLAY_MODE_OPTIONS.map(([value]) => value));
const themeModes = new Set(['auto', 'dark', 'light', 'high-contrast']);
export function isThemePreference(preference) { return themeModes.has(preference); }
export function portableThemeFromPreference(preference) {
    return preference === 'high-contrast' ? 'high_contrast' : preference;
}
export function themePreferenceFromPortable(theme) {
    return theme === 'high_contrast' ? 'high-contrast' : theme;
}
const displayPreferenceCycle = DISPLAY_MODE_OPTIONS.map(([value]) => value);
export function nextDisplayPreference(preference) {
    const index = displayPreferenceCycle.indexOf(preference);
    return displayPreferenceCycle[(index + 1 + displayPreferenceCycle.length) % displayPreferenceCycle.length] ?? 'auto';
}
export function resolveDisplayMode(preference, width, height, touchPrimary = false) {
    if (displayModes.has(preference) && preference !== 'auto')
        return preference;
    const viewportWidth = Number.isFinite(width) ? Math.max(0, width) : 0;
    const viewportHeight = Number.isFinite(height) ? Math.max(0, height) : 0;
    const aspectRatio = viewportHeight ? viewportWidth / viewportHeight : 0;
    if (viewportWidth > 0 && viewportHeight > 0 && Math.max(viewportWidth, viewportHeight) <= 1100 && aspectRatio >= 0.82 && aspectRatio <= 1.22)
        return 'panel';
    const phoneLandscape = touchPrimary && viewportWidth > viewportHeight
        && viewportWidth <= 1000 && viewportHeight > 0 && viewportHeight <= 600;
    return viewportWidth <= 600 || phoneLandscape ? 'mobile' : 'desktop';
}
export function displayPreferenceFrom(search, saved) {
    const requested = new URLSearchParams(search || '').get('view');
    if (requested && displayModes.has(requested))
        return requested;
    return saved && displayModes.has(saved) ? saved : 'auto';
}
export function resolveActionFocus({ focusedAction = null, pendingConfirmationId = null, confirmingRemovalId = null, availableActions = [], }) {
    if (pendingConfirmationId && pendingConfirmationId === confirmingRemovalId) {
        const cancelAction = `remove-cancel:${encodeURIComponent(pendingConfirmationId)}`;
        if (availableActions.includes(cancelAction))
            return cancelAction;
    }
    if (focusedAction && availableActions.includes(focusedAction))
        return focusedAction;
    if (focusedAction?.startsWith('remove-cancel:')) {
        const removeAction = `remove:${focusedAction.slice('remove-cancel:'.length)}`;
        if (availableActions.includes(removeAction))
            return removeAction;
    }
    return null;
}
function storedDisplayPreference() {
    let saved;
    try {
        saved = globalThis.localStorage?.getItem('somaris-display-mode');
    }
    catch { /* Storage can be unavailable in private browsing contexts. */ }
    return displayPreferenceFrom(globalThis.location?.search, saved);
}
export function commandMessage(command) {
    switch (command.status) {
        case 'queued': return command.action === 'stop' ? ['Stop queued. Waiting for the blind…', ''] : ['Queued. Waiting for the blind…', ''];
        case 'connecting': return command.action === 'stop' ? ['Sending stop command to the blind…', ''] : ['Sending command to the blind…', ''];
        case 'deferred': return ['Movement paused by the Bluetooth cooldown. Stop remains available.', 'warn'];
        case 'write_acknowledged': return command.action === 'stop'
            ? ['Stop command acknowledged. Position will update when reported by the blind.', '']
            : ['Command acknowledged. Movement is shown when reported by the blind.', ''];
        case 'outcome_unknown':
        case 'write_failed': return ['The outcome is uncertain. Check the reported position before trying again.', 'warn'];
        case 'connection_failed':
            if (command.failure_stage === 'command_validation')
                return ['Command data is missing or invalid. No Bluetooth write was attempted.', 'bad'];
            return [command.action === 'stop' ? 'Stop could not connect. Check the blind locally if it is still moving.' : command.retryable ? 'Could not connect. No command was sent. You can try again.' : 'Could not connect to the blind.', 'bad'];
        case 'expired': return ['The command expired before it could be sent.', 'bad'];
        case 'cancelled': return ['The command was cancelled.', 'warn'];
        default: return ['Checking command status…', ''];
    }
}
export function commandAwareMovementStatus(observed, command) {
    if (command?.action !== 'stop')
        return observed;
    if (command.status === 'queued')
        return 'stop_queued';
    if (command.status === 'connecting')
        return 'stopping';
    return observed;
}
export function activityMessage(activity) {
    const subject = activity.subject || 'Somaris';
    const actionLabels = {
        open: 'Open', close: 'Close', stop: 'Stop', set_position: 'Position', set_motor_speed: 'Motor speed change',
        calibration_start: 'Start calibration', calibration_nudge_open: 'Nudge open', calibration_set_open_limit: 'Set open limit',
        calibration_nudge_closed: 'Nudge closed', calibration_set_closed_limit: 'Set closed limit', calibration_stop: 'End calibration',
    };
    const statusLabels = {
        queued: 'queued', connecting: 'being sent', deferred: 'paused by the Bluetooth cooldown',
        write_acknowledged: 'sent · movement not confirmed', connection_failed: 'not sent · could not connect',
        write_failed: 'delivery uncertain · check reported position', outcome_unknown: 'delivery uncertain · check reported position',
        expired: 'expired before sending', cancelled: 'cancelled before sending', completed: 'completed · movement not confirmed',
        partial: 'partly completed · some blinds may not have moved', failed: 'failed · no movement confirmed', rejected: 'could not be started',
    };
    const action = activity.action ? actionLabels[activity.action] || activity.action.replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase()) : '';
    const status = activity.status ? statusLabels[activity.status] || activity.status.replaceAll('_', ' ') : '';
    switch (activity.kind) {
        case 'enrollment_added': return `Added ${subject}`;
        case 'enrollment_removed': return `Removed ${subject}`;
        case 'room_created': return `Created room · ${subject}`;
        case 'room_assignment_changed': return `Updated room assignment · ${subject}`;
        case 'room_renamed': return `Renamed room · ${subject}`;
        case 'room_removed': return `Removed room · ${subject}`;
        case 'command': return `${action} command${status ? ` ${status}` : ''} · ${subject}`;
        case 'batch': return `${action} batch${status ? ` · ${status}` : ''} · ${subject}`;
        case 'simulator_settings_changed': return `Updated simulator settings · ${subject}${activity.detail ? ` · ${activity.detail}` : ''}`;
        case 'simulator_reset': return `Reset simulator · ${subject}${activity.detail ? ` · ${activity.detail}` : ''}`;
        default: return `Changed ${subject}`;
    }
}
function activityDeviceType(activity) {
    if (activity.kind !== 'command' && activity.kind !== 'batch')
        return null;
    const subject = activity.subject?.trim().toLocaleLowerCase();
    if (!subject)
        return 'Device type unavailable';
    const matches = state.managed.filter(device => device.enrollment.label?.trim().toLocaleLowerCase() === subject);
    if (matches.length !== 1)
        return 'Device type unavailable';
    return matches[0]?.enrollment.is_simulated ? 'Simulated' : 'Physical';
}
export function observationFor(managed, observations) {
    const e = managed.enrollment;
    let match = null;
    for (const observation of observations) {
        if (observation.logical_id !== e.logical_id
            || observation.advertised_name !== e.advertised_name
            || !!observation.is_simulated !== !!e.is_simulated)
            continue;
        if (match)
            return null;
        match = observation;
    }
    return match;
}
export function batteryDisplay(battery, now = Date.now()) {
    return renderBatteryReading({ battery, now });
}
const terminal = new Set(['write_acknowledged', 'connection_failed', 'write_failed', 'outcome_unknown', 'expired', 'cancelled', 'deferred']);
const app = typeof document === 'undefined' ? null : document.querySelector('#app');
const snackbarRoot = typeof document === 'undefined' ? null : document.querySelector('#snackbar-root');
let renderSnackbars = () => { };
const snackbarQueue = new SnackbarQueue({ onChange: items => renderSnackbars(items) });
function emptyRefreshSections() {
    const section = () => ({ lastSuccessAt: null, error: null });
    return { managed: section(), observations: section(), diagnostics: section(), simulators: section(), activity: section(), rooms: section() };
}
export const API_READ_TIMEOUT_MS = 5000;
export async function requestRead(request, path, timeoutMs = API_READ_TIMEOUT_MS) {
    return request(path, { signal: AbortSignal.timeout(timeoutMs) });
}
function readArray(value, section) {
    if (!Array.isArray(value))
        throw new Error(`The service returned an invalid ${section} response.`);
    return value;
}
const state = { demoMode: false, managed: [], rooms: [], observations: [], diagnostics: null, activity: [], commands: {}, batch: null, serviceError: null, confirmingRemovalId: null, pendingRemovalFocusId: null, removingEnrollmentId: null, busy: new Set(), reconciliationRequired: new Set(), tokens: {}, simulators: null, lastSuccessfulRefreshAt: null, refreshSections: emptyRefreshSections(), notify: item => snackbarQueue.push(item), dismissNotification: key => snackbarQueue.dismissByKey(key) };
const panelRefreshFeedback = new Map();
const panelRefreshRequestTokens = new Map();
let pendingApiOperations = 0;
let serviceWorkerUpdateAvailable = false;
let serviceWorkerUpdateHandler = null;
let recentEnrollmentConfirmation = null;
const commandHistories = new Map();
let visibleManagedCount = UI_PAGE_SIZE;
let visibleNearbyCount = UI_PAGE_SIZE;
let demoSessionRecovery = null;
let displayPreference = storedDisplayPreference();
function storedPreference(key, fallback) {
    try {
        return globalThis.localStorage?.getItem(key) || fallback;
    }
    catch {
        return fallback;
    }
}
function storedFlag(key) {
    try {
        return globalThis.localStorage?.getItem(key) === 'true';
    }
    catch {
        return false;
    }
}
let themePreference = storedPreference('somaris-theme', 'auto');
let hintDismissed = storedFlag('somaris-demo-hint-dismissed');
let positionCueDismissed = storedFlag('somaris-position-cue-dismissed');
let activityCollapsedByUser = null;
let activityFilter = 'all';
let confirmingBatchAction = null;
let editingRoomName = null;
let editingRoomPresentationId = null;
let confirmingRoomRemoval = null;
let creatingRoom = false;
let selectedMobileBlindId = null;
let selectedMobileRoomName = null;
let positionInteraction = false;
let pendingQuietRender = false;
const positionStartValues = new Map();
let positionInteractionId = null;
const lastPositionCommit = new Map();
let positionUndo = null;
const positionFeedback = new Map();
const pendingCommandFocus = new Map();
let batchUndo = null;
let undoReview = null;
let installPrompt = null;
let pwaRegistration = 'registering';
let pwaUpdateFailed = false;
let workerListenersInstalled = false;
const watchedRegistrations = new WeakSet();
function pwaStatus() {
    const registration = !window.isSecureContext ? 'insecure' : !('serviceWorker' in navigator) ? 'unsupported' : pwaRegistration;
    return { registration, standalone: window.matchMedia?.('(display-mode: standalone)').matches === true || navigator.standalone === true,
        installAvailable: !!installPrompt, updateFailed: pwaUpdateFailed, ios: /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) };
}
function refreshPwaStatus() {
    if (page() === 'settings/device')
        render();
}
let lastRenderedRoute = typeof location === 'undefined' ? 'home' : pageRouteFromHash(location.hash);
const routeScrollPositions = new Map();
const esc = escapeHtml;
export function relativeAt(date, now) {
    if (!date)
        return 'No observation recorded';
    const seconds = Math.max(0, Math.floor((now - new Date(date).getTime()) / 1000));
    if (!Number.isFinite(seconds))
        return 'Time unavailable';
    if (seconds < 60)
        return 'Last heard from just now';
    if (seconds < 3600)
        return `Last heard from ${Math.floor(seconds / 60)} min ago`;
    if (seconds < 86400)
        return `Last heard from ${Math.floor(seconds / 3600)} hr ago`;
    const days = Math.floor(seconds / 86400);
    return `Last heard from ${days} ${days === 1 ? 'day' : 'days'} ago`;
}
export function openPercentFromClosedPercent(value) {
    return 100 - Math.max(0, Math.min(100, Math.round(value)));
}
export function closedPercentFromOpenPercent(value) {
    return 100 - Math.max(0, Math.min(100, Math.round(value)));
}
export function positionCommandMessage(openPercent) {
    return `Requested ${Math.max(0, Math.min(100, Math.round(openPercent)))}% open. Waiting for command status…`;
}
const relative = (date) => relativeAt(date, Date.now());
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function apiError(error) {
    if (error instanceof Error)
        return error;
    return new Error(String(error));
}
function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
function apiRequestSettled() {
    pendingApiOperations = Math.max(0, pendingApiOperations - 1);
    serviceWorkerUpdateHandler?.onSafeStateChange();
    if (serviceWorkerUpdateAvailable || serviceWorkerUpdateHandler?.activationPending || serviceWorkerUpdateHandler?.reloadPending)
        render();
}
async function trackedFetchResponse(input, init) {
    pendingApiOperations++;
    try {
        const response = await fetch(input, init);
        const body = await response.json().catch(() => ({}));
        return { response, body };
    }
    finally {
        apiRequestSettled();
    }
}
function requireConnectionForMutation(path, options) {
    const method = (options.method || 'GET').toUpperCase();
    if (method !== 'GET' && connectionIsBlocked(state.serviceError, globalThis.navigator?.onLine !== false)
        && !(path === '/api/demo/session' && globalThis.navigator?.onLine !== false)) {
        throw new Error('Reconnect to Somaris before using controls. The request was not sent.');
    }
}
async function api(path, options = {}, recoverExpiredSession = true) {
    requireConnectionForMutation(path, options);
    const { response, body } = await trackedFetchResponse(path, { cache: 'no-store', credentials: 'same-origin', ...options });
    const envelope = isRecord(body) ? body : {};
    const errorValue = isRecord(envelope.error) ? envelope.error : {};
    if (!response.ok) {
        const error = new Error(String(errorValue.message ?? envelope.message ?? `Request failed (${response.status})`));
        error.status = response.status;
        if (typeof errorValue.code === 'string')
            error.code = errorValue.code;
        if (recoverExpiredSession && state.demoMode && error.code === 'demo_session_expired' && path !== '/api/demo/session') {
            if (!demoSessionRecovery) {
                demoSessionRecovery = api('/api/demo/session', { method: 'POST' }, false)
                    .then(() => {
                    state.commands = {};
                    state.batch = null;
                    state.busy.clear();
                    state.reconciliationRequired.clear();
                    snackbarQueue.push({ message: 'Your demo session expired. A fresh demonstration was started.', tone: 'warning' });
                })
                    .finally(() => { demoSessionRecovery = null; });
            }
            await demoSessionRecovery;
            if (!options.method || options.method.toUpperCase() === 'GET')
                return api(path, options, false);
            error.message = 'Your demo session expired and a fresh demo was started. Review the reset demo before continuing.';
        }
        throw error;
    }
    return envelope.data;
}
function notifyTarget(target, notification) {
    if (typeof target?.notify === 'function')
        target.notify(notification);
    else {
        target.notifications ??= [];
        target.notifications.push(notification);
    }
}
function dismissTargetNotification(target, key) { target.dismissNotification?.(key); }
function refreshSectionsFor(target) {
    if (!target.refreshSections)
        target.refreshSections = emptyRefreshSections();
    return target.refreshSections;
}
function recordRefreshResult(target, section, result, apply, checkedAt) {
    const status = refreshSectionsFor(target)[section];
    if (result.status === 'fulfilled') {
        apply(result.value);
        status.lastSuccessAt = checkedAt;
        status.error = null;
        return true;
    }
    status.error = errorMessage(result.reason);
    return false;
}
function serviceFailure(target, error) {
    const message = `Could not refresh Somaris: ${errorMessage(error)}`;
    refreshSectionsFor(target).managed.error = errorMessage(error);
    if (!target.serviceError) {
        notifyTarget(target, { key: 'service-refresh', message, tone: 'error' });
    }
    else if (target.serviceError !== message) {
        dismissTargetNotification(target, 'service-refresh');
        notifyTarget(target, { key: 'service-refresh', message, tone: 'error' });
    }
    target.serviceError = message;
}
function serviceRecovered(target) {
    const recovered = !!target.serviceError;
    target.serviceError = null;
    refreshSectionsFor(target).managed.error = null;
    if (recovered) {
        dismissTargetNotification(target, 'service-refresh');
        notifyTarget(target, { key: 'service-restored', message: 'The connection to Somaris is back.', tone: 'success' });
    }
}
renderSnackbars = (items) => {
    if (!snackbarRoot)
        return;
    const focused = snackbarRoot.contains(document.activeElement) ? document.activeElement : null;
    const focusedId = focused?.closest('[data-snackbar-id]')?.dataset.snackbarId;
    const focusedControl = focused?.dataset.snackbarControl;
    if (!snackbarRoot.querySelector('#snackbar-region'))
        snackbarRoot.innerHTML = renderSnackbarRegion([]);
    const region = snackbarRoot.querySelector('#snackbar-region');
    if (!region)
        return;
    const visibleIds = new Set(items.map(item => item.id));
    for (const item of [...region.querySelectorAll('[data-snackbar-id]')]) {
        if (!visibleIds.has(item.dataset.snackbarId ?? ''))
            item.remove();
    }
    for (const item of items) {
        const template = document.createElement('template');
        template.innerHTML = renderSnackbar(item);
        const snackbar = template.content.firstElementChild;
        if (!snackbar)
            continue;
        const current = region.querySelector(`[data-snackbar-id="${CSS.escape(item.id)}"]`);
        if (current)
            current.replaceWith(snackbar);
        else
            region.append(snackbar);
    }
    if (focusedId && focusedControl) {
        const itemSelector = `[data-snackbar-id="${CSS.escape(focusedId)}"] [data-snackbar-control="${CSS.escape(focusedControl)}"]`;
        snackbarRoot.querySelector(itemSelector)?.focus({ preventScroll: true });
    }
};
if (snackbarRoot)
    renderSnackbars(snackbarQueue.visibleItems);
const availabilityLabels = {
    ready: ['Online', ''], stale: ['Not responding', 'warn'], not_seen: ['Not found', 'warn'],
    ambiguous: ['Needs attention', 'bad'], unavailable: ['Unavailable', 'warn'],
};
export function availability(value) {
    return value ? availabilityLabels[value] : availabilityLabels.unavailable;
}
export function shouldPauseRefresh({ dragging = false, focusedTag = '', confirmationOpen = false, documentHidden = false } = {}) {
    return shouldDeferRefreshRender({ documentHidden, dragging, confirmationOpen, focusedTag });
}
export function validateDisplayName(value) {
    const label = value.trim();
    if (!label)
        return 'Enter a name for this blind.';
    if (label.length > 64)
        return 'Use 64 characters or fewer.';
    return '';
}
export function validateRoomName(value) {
    const room = value.trim();
    if (!room)
        return 'Enter a room name.';
    if ([...room].length > 40)
        return 'Use 40 characters or fewer.';
    if (room.toLowerCase() === 'unassigned')
        return 'Choose another name; Unassigned is reserved.';
    return '';
}
export function validateNewRoomName(value, existingRooms) {
    const validation = validateRoomName(value);
    if (validation)
        return validation;
    const normalized = value.trim().toLowerCase();
    return existingRooms.some(room => room.trim().toLowerCase() === normalized)
        ? 'A room with this name already exists.'
        : '';
}
export function roomNamesFromDevices(devices, savedRooms = []) {
    return roomSummariesFromDevices(devices, savedRooms).map(room => room.name);
}
export function roomSummariesFromDevices(devices, savedRooms = []) {
    const rooms = new Map();
    const roomNames = new Map();
    for (const room of savedRooms) {
        const key = room.id || `legacy:${room.name.toLowerCase()}`;
        const summary = { name: room.name, blind_count: 0 };
        if (room.id)
            summary.id = room.id;
        if (room.presentation)
            summary.presentation = { ...room.presentation };
        rooms.set(key, summary);
        roomNames.set(room.name.trim().toLowerCase(), key);
    }
    for (const device of devices) {
        const name = device.enrollment.room?.trim();
        if (!name || name.toLowerCase() === 'unassigned')
            continue;
        const byId = device.enrollment.room_id ? rooms.get(device.enrollment.room_id) : undefined;
        const key = byId ? device.enrollment.room_id : roomNames.get(name.toLowerCase()) || `legacy:${name.toLowerCase()}`;
        const existing = rooms.get(key);
        if (existing)
            existing.blind_count++;
        else {
            const summary = { name, blind_count: 1 };
            if (device.enrollment.room_id)
                summary.id = device.enrollment.room_id;
            rooms.set(key, summary);
            roomNames.set(name.toLowerCase(), key);
        }
    }
    return [...rooms.values()].sort((left, right) => {
        const leftOrder = left.presentation?.display_order;
        const rightOrder = right.presentation?.display_order;
        if (leftOrder !== undefined && rightOrder === undefined)
            return -1;
        if (leftOrder === undefined && rightOrder !== undefined)
            return 1;
        if (leftOrder !== undefined && rightOrder !== undefined && leftOrder !== rightOrder)
            return leftOrder - rightOrder;
        return left.name.localeCompare(right.name, undefined, { sensitivity: 'base' });
    });
}
function savedRoomForDevice(device, savedRooms) {
    const roomId = device.enrollment.room_id;
    const savedById = roomId ? savedRooms.find(room => room.id === roomId) : undefined;
    const roomName = device.enrollment.room?.trim().toLowerCase();
    return savedById || (roomName ? savedRooms.find(room => room.name.trim().toLowerCase() === roomName) : undefined);
}
function managedRoomGroups(devices, savedRooms) {
    const groups = new Map();
    const unassigned = [];
    for (const device of devices) {
        const enrollment = device.enrollment;
        const roomName = enrollment.room?.trim();
        if (!roomName) {
            unassigned.push(device);
            continue;
        }
        const saved = savedRoomForDevice(device, savedRooms);
        const room = saved?.name.trim() || roomName;
        const roomId = saved?.id || `name:${room.toLowerCase()}`;
        let group = groups.get(roomId);
        if (!group) {
            group = { room, roomId, devices: [], presentation: saved?.presentation };
            groups.set(roomId, group);
        }
        group.devices.push(device);
    }
    const order = new Map(roomSummariesFromDevices(devices, savedRooms).map((room, index) => [
        room.id || `name:${room.name.trim().toLowerCase()}`, index,
    ]));
    const assigned = [...groups.values()].sort((left, right) => (order.get(left.roomId) ?? 0) - (order.get(right.roomId) ?? 0));
    return [...assigned, ...(unassigned.length ? [{ room: 'Unassigned', roomId: 'unassigned', devices: unassigned }] : [])];
}
export function renderDashboardRoomHeading(room) {
    return renderRoomGroup({ room });
}
function roomBatchMarkup(group, management = false) {
    if (!management && !roomBatchAvailable(group) && !batchFeedbackForScope(state.batch, group.roomId))
        return '';
    if (management && (group.roomId === 'unassigned' || group.roomId.startsWith('name:') || !group.devices.length))
        return '';
    const preview = confirmingBatchAction?.roomId === group.roomId ? confirmingBatchAction : null;
    const authoritative = roomCatalogIsAuthoritative(state);
    const openReadyCount = authoritative ? batchEligibleCount(group.devices, 'open') : 0;
    const closeReadyCount = authoritative ? batchEligibleCount(group.devices, 'close') : 0;
    return renderRoomBatchControls({ room: group.room, roomId: group.roomId, memberCount: group.devices.length, openReadyCount, closeReadyCount, preview, disabled: !authoritative || !!state.serviceError || globalThis.navigator?.onLine === false, busy: roomBatchLocked(preview) }) + renderBatchFeedback(batchFeedbackForScope(state.batch, group.roomId));
}
function roomManagementBatchMarkup(id) {
    const group = managedRoomGroups(state.managed, state.rooms).find(item => item.roomId === id);
    return group ? roomBatchMarkup(group, true) : '';
}
function roomCatalogIsAuthoritative(target) {
    const status = target.refreshSections?.rooms;
    return !!status?.lastSuccessAt && !status.error;
}
function roomBatchAvailable(group) {
    return group.devices.length >= 2 && !group.roomId.startsWith('name:') && group.roomId !== 'unassigned' && document.documentElement.dataset.displayMode !== 'panel';
}
function roomBatchLocked(preview) {
    return blindBatchIsLocked(state.batch) || state.busy.size > 0 || !!confirmingBatchAction && !preview;
}
const terminalBatchStatuses = new Set(['completed', 'partial', 'failed', 'rejected']);
function blindBatchIsLocked(batch) {
    return !!batch && !terminalBatchStatuses.has(batch.status);
}
export function batchEligibleCount(managed, action = 'open', now = Date.now()) {
    return buildBatchScopePreview({ action, devices: managed || [], now }).expectedReadyIds.length;
}
function newIdempotencyKey() {
    return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
function batchRequestOptions(batch) {
    const body = { action: batch.action };
    if (batch.targetIds)
        body.targets = batch.targetIds;
    if (batch.expectedReadyTargetIds)
        body.expected_ready_targets = batch.expectedReadyTargetIds;
    if (batch.positionsClosedPercent)
        body.positions_closed_percent = batch.positionsClosedPercent;
    else if (batch.roomId)
        body.room_id = batch.roomId;
    return {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': batch.idempotencyKey ?? '' },
        body: JSON.stringify(body),
    };
}
const batchFailureStatuses = new Set(['connection_failed', 'deferred', 'write_failed', 'outcome_unknown', 'expired', 'cancelled']);
function batchNotificationCopy(label, status, acknowledged, total, failed, skipped, error) {
    const unavailable = skipped ? `; ${skipped} unavailable` : '';
    switch (status) {
        case 'completed':
            return {
                message: `${label} commands acknowledged for ${acknowledged} of ${total} ready blinds${unavailable}. Movement may still be underway; position feedback confirms the result.`,
                tone: skipped ? 'warning' : 'success',
            };
        case 'partial':
            return { message: `${label} commands acknowledged for ${acknowledged} of ${total} ready blinds; ${failed} failed${unavailable}. Movement may continue for acknowledged blinds.`, tone: 'warning' };
        case 'failed':
            return { message: `No ${label.toLowerCase()} commands were acknowledged; ${failed} failed${unavailable}.`, tone: 'error' };
        case 'rejected':
            return { message: `Could not start the ${label.toLowerCase()} batch: ${error || 'The request was rejected.'}`, tone: 'error' };
        default:
            return null;
    }
}
function batchNotificationDetails(data) {
    const skipped = (data.skipped || []).map(item => `Skipped ${item.label || 'blind'} · ${(item.availability || 'unavailable').replaceAll('_', ' ')}`);
    const failures = (data.targets || [])
        .filter(target => batchFailureStatuses.has(target.status))
        .map(target => `${target.label || 'Blind'} · ${target.status.replaceAll('_', ' ')}`);
    return [...skipped, ...failures];
}
function batchResultNotification(batch) {
    const data = batch.data || batch;
    const label = batch.action === 'set_position' ? 'Position' : batch.action === 'close' ? 'Close' : 'Open';
    const status = batch.status || data.status;
    const skipped = data.skipped?.length ?? 0;
    const copy = batchNotificationCopy(label, status, data.acknowledged_count || 0, data.target_count || 0, data.failed_count || 0, skipped, batch.error || data.error);
    if (!copy)
        return null;
    const details = batchNotificationDetails(data);
    const visibleDetails = details.slice(0, 4);
    if (details.length > visibleDetails.length)
        visibleDetails.push(`${details.length - visibleDetails.length} more details`);
    return { key: `batch:${batch.id || batch.idempotencyKey || 'current'}:result`, ...copy, details: visibleDetails };
}
function applyBatchResult(target, batch, result, onChange) {
    if (target.batch !== batch)
        return false;
    batch.id = result.id || batch.id;
    batch.data = result;
    batch.status = result.status;
    batch.error = result.error || null;
    const notification = batch.status === 'rejected' && target === state ? null : batchResultNotification(batch);
    if (notification) {
        dismissTargetNotification(target, `batch:${batch.id || batch.idempotencyKey || 'current'}:unknown`);
        notifyTarget(target, notification);
    }
    onChange();
    return true;
}
function restoreLastBatch() {
    try {
        globalThis.localStorage?.removeItem('somaris-last-batch');
    }
    catch { /* Ignore unavailable or invalid local storage. */ }
}
export async function submitBlindBatch(target, request, action, onChange = () => { }, createKey = newIdempotencyKey, targetIds, scope) {
    if (!['open', 'close', 'set_position'].includes(action) || blindBatchIsLocked(target.batch))
        return false;
    if (action === 'set_position' && !scope?.positionsClosedPercent)
        return false;
    if (targetIds && (!targetIds.length || new Set(targetIds).size !== targetIds.length))
        return false;
    const batch = { action, status: 'submitting', submittedAt: new Date().toISOString(), idempotencyKey: createKey(), id: null, data: null, error: null, targetIds: targetIds ? [...targetIds] : undefined, roomId: scope?.roomId, expectedReadyTargetIds: scope?.expectedReadyIds ? [...scope.expectedReadyIds] : undefined, positionsClosedPercent: scope?.positionsClosedPercent };
    target.batch = batch;
    onChange();
    try {
        const result = await request('/api/control/v1/batches', batchRequestOptions(batch));
        return applyBatchResult(target, batch, result, onChange);
    }
    catch (error) {
        if (target.batch !== batch)
            return false;
        handleBatchSubmissionFailure(target, batch, error);
        onChange();
        return false;
    }
}
function handleBatchSubmissionFailure(target, batch, error) {
    const failure = apiError(error);
    batch.error = String(failure.message || error);
    batch.errorCode = failure.code || null;
    const status = failure.status ?? 0;
    batch.status = status >= 400 && status < 500 ? 'rejected' : 'outcome_unknown';
    if (batch.errorCode === 'batch_scope_changed')
        return;
    if (batch.status === 'rejected') {
        const notification = target === state ? null : batchResultNotification(batch);
        if (notification)
            notifyTarget(target, notification);
        return;
    }
    notifyTarget(target, { key: `batch:${batch.id || batch.idempotencyKey}:unknown`, message: `The ${batch.action} batch result is unknown. Check its status before starting another batch.`, tone: 'warning', action: { label: 'Check status', action: 'batch:check', icon: 'refresh' } });
}
export async function checkBlindBatch(target, request, onChange = () => { }) {
    const batch = target.batch;
    if (!batch || terminalBatchStatuses.has(batch.status))
        return false;
    const previousStatus = batch.status;
    batch.status = 'checking';
    batch.error = null;
    onChange();
    try {
        const result = batch.id
            ? await requestRead(request, `/api/control/v1/batches/${encodeURIComponent(batch.id)}`)
            : await request('/api/control/v1/batches', batchRequestOptions(batch));
        return applyBatchResult(target, batch, result, onChange);
    }
    catch (error) {
        if (target.batch !== batch)
            return false;
        batch.status = 'outcome_unknown';
        batch.error = errorMessage(error);
        if (previousStatus !== 'outcome_unknown')
            notifyTarget(target, { key: `batch:${batch.id || batch.idempotencyKey}:unknown`, message: `The ${batch.action} batch result is unknown. Check its status before starting another batch.`, tone: 'warning', action: { label: 'Check status', action: 'batch:check', icon: 'refresh' } });
        onChange();
        return false;
    }
}
export function gattReadinessLabel(readiness) {
    switch (readiness?.status) {
        case 'untested': return 'No command sent yet';
        case 'queued': return 'Command queued';
        case 'connecting': return 'Command in progress';
        case 'deferred': return 'Paused by Bluetooth cooldown';
        case 'connection_failed': return 'Could not connect; no write sent';
        case 'write_acknowledged': return 'GATT write acknowledged';
        case 'write_failed': return 'Write failed; delivery uncertain';
        case 'outcome_unknown': return 'Write outcome unknown';
        case 'expired': return 'Expired before attempt';
        case 'cancelled': return 'Cancelled before write';
        default: return 'No command result available';
    }
}
export function gattTransportEvidenceLabel(evidence) {
    const labels = {
        untested: 'No transport evidence yet',
        command_pending: 'A command is in progress',
        recently_acknowledged: 'A GATT write was recently acknowledged',
        acknowledgement_aged: 'The last GATT acknowledgement is old',
        prewrite_failure: 'The latest command failed before a write',
        write_failed: 'The latest write failed; delivery may be uncertain',
        outcome_unknown: 'The latest write outcome is unknown',
        no_recent_write: 'No recent write evidence',
        cooldown: 'Movement command cooldown is active',
    };
    return (evidence ? labels[evidence] : undefined) || 'Transport evidence unavailable';
}
export function motionFeedbackLabel(feedback) {
    const labels = {
        awaiting_progress: 'Waiting for position progress',
        progress_observed: 'Position progress observed',
        stalled: 'No recent position progress',
        target_reached: 'Motor reports the target position',
        unavailable: 'Position feedback unavailable',
    };
    const status = feedback?.status;
    return (status ? labels[status] : undefined) || 'No movement feedback';
}
function dateTimeLabel(value, fallback) {
    if (!value)
        return fallback;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Time unavailable' : date.toLocaleString();
}
function cardCommandMessage(command) {
    if (!command)
        return ['', ''];
    const contextual = !terminal.has(command.status)
        || ['outcome_unknown', 'write_failed', 'deferred', 'connection_failed'].includes(command.status);
    return contextual ? commandMessage(command) : ['', ''];
}
function cardAvailabilityDetail(device) {
    if (device.availability === 'ready')
        return '';
    const lanIntegrated = !!device.enrollment.driver_id;
    if (device.availability === 'stale')
        return `The last ${lanIntegrated ? 'LAN status' : 'Bluetooth observation'} is stale. Controls stay paused until Somaris receives a fresh report.`;
    if (device.availability === 'not_seen')
        return 'Somaris has not seen this Bluetooth blind recently. Refresh discovery and verify its identity before movement.';
    if (device.availability === 'ambiguous')
        return 'More than one nearby Bluetooth device matches this enrollment. Movement stays paused until the identity is unique.';
    if (device.availability === 'unavailable')
        return lanIntegrated
            ? 'This LAN-integrated blind is unavailable. Check its configured device address and local network, then refresh status.'
            : 'This blind is unavailable over Bluetooth. Refresh status; movement stays locked until the blind is ready.';
    return 'This blind is unavailable. Refresh status before trying again.';
}
function cardCooldownDetail(cooldownUntil, now) {
    if (!cooldownUntil || !(new Date(cooldownUntil).getTime() > now))
        return '';
    return `Repeated Bluetooth connection failures. Open and Close are paused until ${dateTimeLabel(cooldownUntil, 'the cooldown ends')}; Stop remains available.`;
}
function cardCalibrationDetail(device) {
    return device.calibration_mode_active
        ? 'Endpoint calibration is active. Normal movement is paused until calibration ends.'
        : '';
}
function controlPolicyFor(device, dashboard, now = Date.now()) {
    const id = device.enrollment.id;
    const serviceAvailable = !dashboard.serviceError && globalThis.navigator?.onLine !== false;
    const cooldownReason = cardCooldownDetail(device.gatt_readiness?.cooldown_until, now);
    const calibrationReason = cardCalibrationDetail(device);
    const command = dashboard.commands[id];
    return createBlindControlPolicy({
        serviceAvailable,
        deviceAvailable: device.availability === 'ready',
        serviceReason: serviceAvailable ? '' : 'Somaris is disconnected. Reconnect before sending commands.',
        availabilityReason: cardAvailabilityDetail(device),
        uncertain: device.movement_reconciliation_required || dashboard.reconciliationRequired.has(id) || (['outcome_unknown', 'write_failed'].includes(command?.status || '') && !hasPostCommandFreshPosition(command, device)),
        busy: dashboard.busy.has(id),
        coolingDown: !!cooldownReason,
        cooldownReason,
        calibrationActive: device.calibration_mode_active === true,
        calibrationReason,
        batchLocked: blindBatchIsLocked(dashboard.batch),
        currentPositionFresh: device.position_freshness === 'fresh',
        currentClosedPercent: device.position?.current_closed_percent,
    });
}
export function cardMessageMarkup(panelMode, message, tone, availabilityDetail, cooldownDetail, calibrationDetail, showRefreshAction = false, deviceId) {
    if (!panelMode)
        return regularCardMessageMarkup(message, tone, availabilityDetail, cooldownDetail, calibrationDetail, showRefreshAction, deviceId);
    const details = [message, availabilityDetail, cooldownDetail, calibrationDetail].filter(Boolean);
    if (!details.length)
        return '';
    return renderPanelNotice({
        label: panelCardNoticeLabel(message, availabilityDetail, cooldownDetail, calibrationDetail),
        details,
        tone: panelCardNoticeTone(tone, availabilityDetail, cooldownDetail, calibrationDetail),
    });
}
function panelCardNoticeLabel(message, availability, cooldown, calibration) {
    if (cooldown)
        return 'Movement paused';
    if (calibration)
        return 'Calibration active';
    const reason = (availability || message).toLowerCase();
    if (reason.includes('outcome is uncertain'))
        return 'Command uncertain';
    if (reason.includes('command is in progress'))
        return 'Command in progress';
    if (reason.includes('cooldown'))
        return 'Movement paused';
    if (reason.includes('unavailable') || reason.includes('stale') || reason.includes('not seen') || reason.includes('ambiguous'))
        return 'Blind unavailable';
    if (availability)
        return 'Blind unavailable';
    return message ? 'Command update' : '';
}
function panelCardNoticeTone(tone, availability, cooldown, calibration) {
    if (tone)
        return tone;
    return availability || cooldown || calibration ? 'warn' : 'good';
}
function regularCardMessageMarkup(message, tone, availability, cooldown, calibration, showRefreshAction = false, deviceId) {
    const notes = [...new Set([message, availability, cooldown, calibration].filter(Boolean))];
    const messageMarkup = notes.map((note, index) => `<p class="message ${index === 0 && message ? tone : 'warn'}" role="status">${esc(note)}</p>`).join('');
    const recovery = showRefreshAction ? renderButton({ label: 'Refresh blind status', action: deviceId ? `refresh-blind:${encodeURIComponent(deviceId)}` : 'refresh', variant: 'secondary card-message-action' }) : '';
    return `${messageMarkup}${recovery}`;
}
function currentCardCommandFeedback(device, command) {
    const commandAt = typeof command?.completed_at === 'string' ? command.completed_at : command?.accepted_at;
    const superseded = command?.status === 'connection_failed' && failureWasSuperseded(commandAt, device.gatt_readiness?.last_write_acknowledged_at);
    const [rawMessage, tone] = cardCommandMessage(superseded ? undefined : command);
    const message = rawMessage && command?.status === 'connection_failed' && commandAt
        ? `${rawMessage} Attempted ${dateTimeLabel(commandAt, 'at an unknown time')}.` : rawMessage;
    return [message, tone];
}
function cardConnectionFailure(device) {
    const readiness = device.gatt_readiness;
    return readiness?.transport_evidence === 'prewrite_failure'
        && !failureWasSuperseded(readiness.last_attempt_at, readiness.last_write_acknowledged_at);
}
function managedCardFeedback(device, policy, command, panelMode, now) {
    const [message, tone] = currentCardCommandFeedback(device, command);
    const visible = policy.movementReason && /outcome is uncertain/i.test(message) ? '' : message;
    const failed = cardConnectionFailure(device);
    const attemptedAt = device.gatt_readiness?.last_attempt_at;
    const connectionNote = failed && !visible ? `Last connection failed${attemptedAt ? ` ${relativeTimeLabel(attemptedAt, now)}` : ''}. Check the blind locally if Stop could not be sent.` : '';
    const warning = policy.movementReason || visible || connectionNote;
    const warningTone = policy.movementReason ? (device.availability === 'ambiguous' ? 'bad' : 'warn') : tone || (connectionNote ? 'warn' : '');
    const refresh = !policy.canStop || !!policy.movementReason || failed || ['outcome_unknown', 'write_failed'].includes(command?.status || '');
    return cardMessageMarkup(panelMode, warning, warningTone, '', '', '', refresh, device.enrollment.id);
}
export function renderManagedDeviceCard(device, dashboard, panelMode, now = Date.now(), showRoom = false, mobileMode = false, desktopOverview = false, refreshFeedback) {
    const e = device.enrollment, o = observationFor(device, dashboard.observations), [availabilityLabel, tone] = availability(device.availability), p = device.position?.current_closed_percent;
    const label = device.availability === 'ready' && !e.is_simulated && !e.driver_id ? 'Bluetooth advertisement seen' : availabilityLabel;
    const blindLabel = e.label ?? 'Blind';
    const cooldownDetail = cardCooldownDetail(device.gatt_readiness?.cooldown_until, now);
    const targetPercent = device.position?.target_closed_percent ?? p ?? 100;
    const lines = typeof p === 'number' && Number.isInteger(p) ? 11 : 0;
    const disabled = !!dashboard.serviceError || globalThis.navigator?.onLine === false || device.availability !== 'ready';
    const desktopOverviewMode = !panelMode && !mobileMode && desktopOverview;
    const command = dashboard.commands[e.id];
    const policy = controlPolicyFor(device, dashboard, now);
    const controlsMarkup = renderBlindActions({
        deviceId: e.id, blindLabel: panelMode && e.room ? `${e.room} · ${blindLabelWithoutRoom(blindLabel, e.room)}` : blindLabel,
        panelMode,
        disabled, busy: dashboard.busy.has(e.id),
        movementDisabled: !!cooldownDetail || device.calibration_mode_active === true || blindBatchIsLocked(dashboard.batch),
        supportsPosition: device.capabilities?.set_position === true,
        positionClosedPercent: targetPercent,
        currentClosedPercent: p,
        currentPositionFresh: device.position_freshness === 'fresh',
        policy,
        positionDisclosure: desktopOverviewMode,
    });
    const messageMarkup = managedCardFeedback(device, policy, command, panelMode, now);
    const refreshActionMarkup = panelRefreshActionMarkup(device, panelMode, refreshFeedback);
    const detailsButton = renderButton({ label: 'Details ›', accessibleLabel: `View details for ${blindLabel}`, action: `details:${e.id}`, variant: 'details-link-button' });
    const footerMarkup = `${batteryDisplay(o?.battery, now)}${detailsButton}`;
    return renderBlindCard({
        id: e.id, label: blindLabel, isSimulated: e.is_simulated, room: e.room, lastSeen: device.availability === 'ready' ? '' : relativeAt(device.last_seen_at, now),
        availabilityLabel: label, availabilityTone: tone,
        availabilityStatus: device.availability,
        positionPercent: p, targetPositionPercent: device.position?.target_closed_percent ?? p,
        positionFreshness: device.position_freshness === 'fresh' ? 'fresh' : device.position_freshness === 'stale' ? 'stale' : 'unknown',
        positionObservedAt: device.position_observed_at,
        now,
        movementStatus: commandAwareMovementStatus(o?.movement_status ?? 'unavailable', command), blindLines: lines,
        controlsMarkup, messageMarkup, refreshActionMarkup, footerMarkup, panelMode, mobileMode, desktopOverview: desktopOverviewMode,
        supportsPosition: device.capabilities?.set_position === true,
        positionDisabled: !policy.canMove,
        positionReasonId: policy.movementReason ? blindControlReasonId(e.id) : undefined,
        showPositionCue: !positionCueDismissed && dashboard.managed.find(item => item.capabilities?.set_position === true)?.enrollment.id === e.id,
        showRoom: showRoom && !panelMode,
    });
}
function panelRefreshActionMarkup(device, panelMode, feedback) {
    if (!panelMode)
        return '';
    const id = device.enrollment.id;
    const room = device.enrollment.room?.trim();
    const blindLabel = device.enrollment.label || 'Blind';
    const label = room ? `${room} · ${blindLabelWithoutRoom(blindLabel, room)}` : blindLabel;
    return renderPanelRefreshControl({ deviceId: id, label, feedback });
}
function card(device, showRoom = false, mobileMode = false, desktopOverview = false) {
    return renderManagedDeviceCard(device, state, document.documentElement.dataset.displayMode === 'panel', Date.now(), showRoom, mobileMode, desktopOverview, panelRefreshFeedback.get(device.enrollment.id));
}
function activityEntriesForFilter(entries, filter) {
    if (filter === 'all')
        return entries;
    if (filter === 'movement')
        return entries.filter(entry => entry.kind === 'command' || entry.kind === 'batch');
    if (filter === 'simulator')
        return entries.filter(entry => entry.kind === 'simulator_settings_changed' || entry.kind === 'simulator_reset');
    return entries.filter(entry => entry.kind !== 'command' && entry.kind !== 'batch' && entry.kind !== 'simulator_settings_changed' && entry.kind !== 'simulator_reset');
}
function activityEntryMarkup(entry) {
    const occurredAt = entry.completed_at || entry.occurred_at;
    const deviceType = activityDeviceType(entry);
    const source = deviceType ? `<span class="activity-origin">${esc(deviceType)}</span>` : '';
    const hasDetail = entry.detail && entry.kind !== 'command' && entry.kind !== 'simulator_settings_changed' && entry.kind !== 'simulator_reset';
    const detail = hasDetail ? `<span class="subtle">${esc(entry.detail)}</span>` : '';
    return `<li class="activity-item"><span class="activity-copy">${source}${esc(activityMessage(entry))}${detail}</span>${renderRelativeTime(occurredAt, Date.now())}</li>`;
}
function activityEmptyMarkup(entries, filter) {
    if (!entries.length)
        return '<div class="panel activity-empty"><p>Changes you make will show up here.</p></div>';
    const names = { all: 'matching', movement: 'movement', setup: 'setup or room', simulator: 'simulator' };
    const clear = filter === 'all' ? '' : renderButton({ label: 'Clear filters', action: 'activity-filter:all', variant: 'secondary' });
    return `<div class="panel activity-empty"><p>No ${names[filter]} activity in the retained history.</p>${clear}</div>`;
}
function activityPanel(expandedOverride) {
    const entries = state.activity || [];
    const activityRoute = expandedOverride === true;
    const filter = activityRoute ? activityFilter : 'all';
    const filteredEntries = activityEntriesForFilter(entries, filter);
    const visibleEntries = activityRoute ? filteredEntries : filteredEntries.slice(0, 5);
    const list = visibleEntries.length ? `<ol class="activity-list">${visibleEntries.map(activityEntryMarkup).join('')}</ol>` : activityEmptyMarkup(entries, filter);
    const expanded = expandedOverride ?? activityCollapsedByUser ?? document.documentElement.dataset.displayMode !== 'mobile';
    return renderActivitySection({ count: entries.length, expanded, listMarkup: list, heading: 'Recent activity', viewAllHref: activityRoute ? undefined : '#activity', filter: activityRoute ? filter : undefined, filteredCount: filteredEntries.length });
}
function desktopDemoHintText(desktopOverview) {
    return desktopOverview ? 'Expand Set position to choose a target. Open, Stop, and Close stay available for quick moves.' : 'Drag a blind graphic to set its position, or use Open, Stop, and Close for quick moves.';
}
function home() {
    const panelMode = document.documentElement.dataset.displayMode === 'panel';
    const mobileMode = document.documentElement.dataset.displayMode === 'mobile';
    const desktopOverview = !panelMode && !mobileMode;
    const empty = state.serviceError && !state.managed.length
        ? renderEmptyState({ title: 'Blind data unavailable', description: 'The last known blind list is unavailable for control. Retry the refresh to restore current status.' })
        : panelMode
            ? renderEmptyState({ title: 'No blinds yet', description: 'Add a nearby blind to see its status and controls here.' })
            : renderEmptyState({ title: 'Let’s bring your blinds in.', description: 'When a blind is nearby and discovered, add it here to see its status and control it.', icon: 'home', actionMarkup: renderIconButton({ label: 'Add a blind', action: 'add', icon: 'add' }) });
    const managedAvailable = !state.serviceError && globalThis.navigator?.onLine !== false;
    const batchControls = renderBatchControls({
        blindCount: state.managed.length,
        openReadyCount: managedAvailable ? batchEligibleCount(state.managed, 'open') : 0,
        closeReadyCount: managedAvailable ? batchEligibleCount(state.managed, 'close') : 0,
        disabled: !managedAvailable || state.busy.size > 0,
        busy: blindBatchIsLocked(state.batch), panelMode, mobileMode, batch: batchFeedbackForScope(state.batch),
        preview: confirmingBatchAction?.roomId ? null : confirmingBatchAction,
    });
    const loadingError = state.serviceError && !state.managed.length ? `<div class="panel error-state" role="alert"><span class="error-state__icon" role="img" aria-label="Connection problem">${renderIcon('warning')}</span><h3>Somaris is disconnected</h3><p>${esc(globalThis.navigator?.onLine === false ? 'You are offline. Reconnect and try again.' : 'Could not load your blinds. Check the connection and try again.')}</p>${renderIconButton({ label: 'Retry loading blinds', action: 'refresh', icon: 'refresh', variant: 'secondary' })}</div>` : '';
    const page = desktopOverview ? { items: state.managed, total: state.managed.length } : windowPage(state.managed, visibleManagedCount);
    const mobileDevice = mobileMode ? state.managed.find(device => device.enrollment.id === selectedMobileBlindId) || state.managed[0] || null : null;
    if (mobileDevice)
        selectedMobileBlindId = mobileDevice.enrollment.id;
    const groupsMarkup = mobileMode ? renderMobileHomeGroups({ mobileDevice, empty, loadingError, batchControls }) : renderHomeRoomGroups({ panelMode, desktopOverview, page });
    const statusSummaryMarkup = state.managed.length && !panelMode ? renderAvailabilitySummary({ readyCount: state.managed.filter(device => device.availability === 'ready').length, totalCount: state.managed.length, available: managedAvailable }) : '';
    const listMarkup = renderDeviceList({
        count: state.managed.length, panelMode, mobileMode, headingLevel: 1,
        cardsMarkup: panelMode ? page.items.map(device => card(device)).join('') : '', emptyMarkup: loadingError || empty, toolbarMarkup: mobileMode ? '' : batchControls,
        paginationMarkup: mobileMode || desktopOverview ? '' : renderLoadMore({ shown: page.items.length, total: page.total, action: 'more-managed', singular: 'blind', plural: 'blinds' }),
        headingActionsMarkup: state.managed.length && !panelMode ? renderLinkButton({ label: 'Manage rooms', href: '#rooms', variant: 'secondary' }) : '',
        statusSummaryMarkup, groupsMarkup,
    });
    const demoHintText = desktopDemoHintText(desktopOverview);
    const demoHint = state.demoMode && !hintDismissed && !panelMode && !mobileMode ? `<aside class="demo-hint"><span>${renderIcon('target')} ${demoHintText}</span>${renderDismissButton({ label: 'Dismiss demo hint', action: 'demo-hint-dismiss', variant: 'demo-hint-dismiss' })}</aside>` : '';
    const supportingSections = renderHomeSupportingSections({ panelMode, mobileMode, activityMarkup: panelMode ? '' : activityPanel(), serviceMarkup: panelMode ? '' : renderServiceSummary(scannerSummary()) });
    return renderHomeContent({ deviceListMarkup: listMarkup, demoHintMarkup: demoHint, enrollmentConfirmationMarkup: recentEnrollmentMarkup(), supportingMarkup: supportingSections });
}
function renderHomeRoomGroups({ panelMode, desktopOverview, page }) {
    const visibleIds = new Set(page.items.map(device => device.enrollment.id));
    const roomGroups = !panelMode && state.managed.length ? managedRoomGroups(state.managed, state.rooms) : [];
    const visibleRoomGroups = roomGroups.filter(group => group.devices.some(device => visibleIds.has(device.enrollment.id)));
    const roomSectionsMarkup = renderRoomSections(visibleRoomGroups.map(group => ({
        room: group.room, roomId: group.roomId, presentation: group.presentation, batchMarkup: roomBatchMarkup(group),
        cardsMarkup: group.devices.filter(device => visibleIds.has(device.enrollment.id)).map(device => card(device, !desktopOverview, false, desktopOverview)).join(''),
    })));
    return desktopOverview && state.managed.length > 0 || visibleRoomGroups.length > 0 ? renderRoomCollection({ groupsMarkup: roomSectionsMarkup }) : '';
}
function renderMobileHomeGroups({ mobileDevice, empty, loadingError, batchControls }) {
    const mobilePicker = state.managed.length > 1 ? renderChoiceField({
        id: 'mobile-blind-picker', label: 'Choose a blind', name: 'blind', selectedValue: mobileDevice?.enrollment.id || '',
        options: state.managed.map(device => ({ value: device.enrollment.id, label: `${device.enrollment.room || 'Unassigned'} · ${blindLabelWithoutRoom(device.enrollment.label || 'Blind', device.enrollment.room)}` })),
        dataAttribute: 'data-mobile-blind-picker',
    }) : '';
    const mobileContent = mobileDevice ? `<div class="mobile-focus-device">${card(mobileDevice, true, true)}</div>` : `<div class="mobile-focus-empty">${loadingError || empty}</div>`;
    return `<div class="mobile-focus-view">${mobilePicker}${mobileContent}${batchControls}</div>`;
}
function recentEnrollmentMarkup() {
    if (!recentEnrollmentConfirmation)
        return '';
    const enrollment = recentEnrollmentConfirmation;
    const device = state.managed.find(item => item.enrollment.id === enrollment.id);
    if (!device) {
        recentEnrollmentConfirmation = null;
        return '';
    }
    const closedPercent = device?.position?.current_closed_percent;
    const openPercent = typeof closedPercent === 'number' && Number.isInteger(closedPercent) && closedPercent >= 0 && closedPercent <= 100 ? 100 - closedPercent : null;
    return renderEnrollmentConfirmation({
        enrollmentId: enrollment.id,
        label: device?.enrollment.label || enrollment.label,
        room: device?.enrollment.room || enrollment.room,
        positionOpenPercent: openPercent,
        positionObservedAt: device?.position_observed_at,
    });
}
function scannerSummary() { const s = state.diagnostics?.scanner; if (state.demoMode)
    return state.diagnostics?.simulator_ready ? 'Everything is working' : 'Simulator unavailable'; if (!s)
    return 'Service status unavailable'; return s.adapter_available ? (s.scan_active ? 'Bluetooth adapter available · scanning' : 'Bluetooth adapter available') : 'Bluetooth adapter unavailable · retrying'; }
function back() { return renderBackButton(); }
export function deviceDetailFields(device, observation, now = Date.now()) {
    const fields = [
        { label: 'Availability', value: availability(device.availability)[0] },
        { label: 'Position', contentMarkup: renderBlindStatus({ positionPercent: device.position?.current_closed_percent, movementStatus: observation?.movement_status ?? 'unavailable', compact: true }) },
        { label: 'Last heard from', contentMarkup: device.last_seen_at ? renderDetailTimestamp(device.last_seen_at, now) : '<span>Never</span>' },
        { label: 'Advertisement age', value: typeof device.advertisement_age_ms === 'number' && Number.isFinite(device.advertisement_age_ms) ? `${Math.floor(device.advertisement_age_ms / 1000)} seconds` : 'Unavailable', advanced: true },
        { label: 'Reported target', value: device.position ? `${device.position.target_closed_percent}% closed` : 'Unavailable', advanced: true },
        { label: 'Movement feedback', value: motionFeedbackLabel(device.motion_feedback), advanced: true },
    ];
    const travelRate = device.motion_feedback?.estimated_travel_rate_percent_per_second;
    if (typeof travelRate === 'number' && Number.isFinite(travelRate)) {
        fields.push({ label: 'Learned travel rate', value: `${travelRate.toFixed(2)}% per second`, advanced: true });
    }
    fields.push({ label: 'Signal strength', value: observation?.rssi_dbm != null ? `${observation.rssi_dbm} dBm` : 'Unavailable' }, { label: 'Battery', value: observation?.battery?.percent_estimate != null ? `~${observation.battery.percent_estimate}%${observation.battery.observed_at ? ` · Battery reading ${relativeTimeLabel(observation.battery.observed_at, now)}` : ''}` : 'Unavailable' }, { label: 'Battery voltage', value: observation?.battery?.voltage_mv != null ? `${observation.battery.voltage_mv} mV${observation.battery.observed_at ? ` · Battery reading ${relativeTimeLabel(observation.battery.observed_at, now)}` : ''}` : 'Unavailable', advanced: true }, { label: 'Source', value: device.enrollment.is_simulated ? 'Simulator' : 'Bluetooth' });
    if (device.gatt_readiness)
        fields.push(...gattDetailFields(device.gatt_readiness, now));
    return fields;
}
function renderDetailTimestamp(value, now) {
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp))
        return '<span>Time unavailable</span>';
    const date = new Date(timestamp);
    const absolute = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
    return `<span class="detail-timestamp"><time datetime="${date.toISOString()}" title="${escapeHtml(absolute)}">${escapeHtml(absolute)}</time><span class="detail-timestamp__relative subtle">${escapeHtml(relativeTimeLabel(value, now))}</span></span>`;
}
async function copyDiagnostic(id) {
    const source = document.getElementById(id);
    if (!source)
        return;
    const value = source.textContent || '';
    try {
        if (!navigator.clipboard?.writeText)
            throw new Error('Clipboard unavailable');
        await navigator.clipboard.writeText(value);
    }
    catch {
        const previous = document.activeElement;
        const field = document.createElement('textarea');
        field.value = value;
        field.className = 'clipboard-fallback';
        document.body.append(field);
        field.select();
        let copied = false;
        try {
            copied = document.execCommand('copy');
        }
        catch { /* Manual copying remains available. */ }
        finally {
            field.remove();
            previous?.focus({ preventScroll: true });
        }
        if (!copied) {
            snackbarQueue.push({ message: 'Could not copy. Select the value and copy it manually.', tone: 'warning' });
            return;
        }
    }
    snackbarQueue.push({ message: 'Copied to clipboard.', tone: 'success' });
}
async function refreshBlind(encodedId) {
    const id = decodeURIComponent(encodedId);
    const panelMode = document.documentElement.dataset.displayMode === 'panel';
    const label = state.managed.find(item => item.enrollment.id === id)?.enrollment.label || 'The blind';
    const requestToken = beginBlindStatusRefresh(id, label, panelMode);
    if (!requestToken)
        return;
    try {
        const device = await api(`/api/control/v1/devices/${encodeURIComponent(id)}`);
        if (panelRefreshRequestTokens.get(id) !== requestToken)
            return;
        const index = state.managed.findIndex(item => item.enrollment.id === id);
        if (index < 0) {
            panelRefreshFeedback.delete(id);
            return;
        }
        state.managed[index] = device;
        finishBlindStatusRefresh(id, device, label, panelMode);
    }
    catch (error) {
        if (panelRefreshRequestTokens.get(id) === requestToken)
            failBlindStatusRefresh(id, label, error, panelMode);
    }
    finally {
        if (panelRefreshRequestTokens.get(id) === requestToken)
            panelRefreshRequestTokens.delete(id);
        render();
    }
}
function beginBlindStatusRefresh(id, label, panelMode) {
    if (panelRefreshRequestTokens.has(id))
        return null;
    const requestToken = Symbol(id);
    panelRefreshRequestTokens.set(id, requestToken);
    if (panelMode) {
        panelRefreshFeedback.set(id, { state: 'loading', message: `Refreshing status for ${label}.` });
        render();
    }
    return requestToken;
}
function finishBlindStatusRefresh(id, device, label, panelMode) {
    const result = blindRefreshFeedback(device.enrollment.label || label, device.availability);
    if (panelMode)
        panelRefreshFeedback.set(id, { state: device.availability === 'ready' ? 'success' : 'unavailable', message: result.message });
    else
        snackbarQueue.push(result);
}
function failBlindStatusRefresh(id, label, error, panelMode) {
    const detail = errorMessage(error);
    if (panelMode)
        panelRefreshFeedback.set(id, { state: 'error', message: `Could not refresh ${label}: ${detail}` });
    else
        snackbarQueue.push({ message: `Could not refresh this blind. ${detail}`, tone: 'error' });
}
async function loadCommandHistory(id) {
    if (commandHistories.get(id)?.loading)
        return;
    commandHistories.set(id, { loading: true, commands: commandHistories.get(id)?.commands || [] });
    render();
    try {
        const commands = await api(`/api/control/v1/devices/${encodeURIComponent(id)}/commands`);
        commandHistories.set(id, { loading: false, commands });
    }
    catch (error) {
        commandHistories.set(id, { loading: false, commands: [], error: errorMessage(error) });
    }
    if (page() === `details/${id}`)
        render();
}
function renderCommandHistory(id) {
    const history = commandHistories.get(id);
    const device = state.managed.find(item => item.enrollment.id === id);
    const closed = device?.position?.current_closed_percent;
    const positionEvidence = typeof closed === 'number' && device?.position_observed_at
        ? `<h3>Latest position observation</h3>${renderEvidenceTimeline([{ label: `${openPercentFromClosedPercent(closed)}% open reported`, at: device.position_observed_at }])}` : '';
    const content = history?.loading ? '<p role="status">Loading command history…</p>' : history?.error
        ? `<p class="message warn" role="status">${esc(history.error)}</p>`
        : history?.commands.length ? history.commands.slice(0, 5).map(command => {
            const [detail] = commandMessage(command);
            const action = (command.action || 'command').replaceAll('_', ' ');
            const events = [{ label: `${action} requested`, at: command.accepted_at },
                ...(command.status === 'queued' ? [{ label: 'Queued', at: command.accepted_at }] : []),
                ...(typeof command.started_at === 'string' ? [{ label: 'Connection started', at: command.started_at }] : []),
                ...(typeof command.completed_at === 'string' ? [{ label: command.status === 'write_acknowledged' ? 'Write acknowledged' : command.status.replaceAll('_', ' '), detail, at: command.completed_at }] : [])];
            return `<li>${renderEvidenceTimeline(events)}</li>`;
        }).join('') : '';
    const timeline = history?.commands.length && !history.loading && !history.error ? `<ol class="command-history">${content}</ol>` : content || '<p class="subtle">No retained commands are available.</p>';
    return `<details class="disclosure command-history-panel" data-command-history="${esc(id)}" data-preserve-open="command-history-${esc(id)}"><summary class="disclosure__trigger">Recent command timeline</summary><div class="disclosure__content"><p class="subtle">A write acknowledgement confirms the write response. Position is reported separately and may have changed for another reason.</p>${timeline}${positionEvidence}${renderButton({ label: 'Refresh timeline', action: `refresh-command-history:${encodeURIComponent(id)}`, variant: 'secondary' })}</div></details>`;
}
function gattDetailFields(readiness, now) {
    const fields = [
        { label: 'Last GATT command', value: gattReadinessLabel(readiness), advanced: true },
        { label: 'Transport evidence', value: gattTransportEvidenceLabel(readiness.transport_evidence), advanced: true },
        { label: 'Last command attempt', value: dateTimeLabel(readiness.last_attempt_at, 'Not attempted yet'), advanced: true },
        { label: 'Last acknowledged GATT write', value: dateTimeLabel(readiness.last_write_acknowledged_at, 'None recorded'), advanced: true },
    ];
    if (readiness.cooldown_until && new Date(readiness.cooldown_until).getTime() > now) {
        fields.push({ label: 'Movement cooldown until', value: dateTimeLabel(readiness.cooldown_until, 'None'), advanced: true });
    }
    fields.push({ label: 'Latest failure', value: readiness.error_code ? `${readiness.error_code} · ${readiness.failure_stage || 'unknown phase'}` : 'None recorded', advanced: true });
    return fields;
}
function enrollmentConfirmation(id, device) {
    const encodedId = encodeURIComponent(id);
    if (state.confirmingRemovalId !== id) {
        return renderDestructiveButton({ label: 'Remove blind', action: `remove:${encodedId}` });
    }
    return renderConfirmationPanel({
        title: `Remove ${device.enrollment.label ?? 'Blind'}?`,
        message: 'This removes the enrollment from Somaris. It does not reset or change the physical blind, and the blind can be added again when it is nearby. Removal is blocked while a command is queued or running.',
        confirmLabel: 'Remove blind',
        confirmAction: `remove-confirm:${encodedId}`,
        cancelAction: `remove-cancel:${encodedId}`,
        disabled: state.removingEnrollmentId === id,
    });
}
function calibrationSection(id, device, busy) {
    if (!device.capabilities?.calibrate_endpoints)
        return '';
    const warning = device.calibration_mode_active
        ? '<p class="message warn" role="status">Calibration mode is active. Watch the blind while nudging it, then mark each endpoint.</p>'
        : '';
    return `<section class="panel device-settings"><h2>Endpoint calibration</h2><p>Calibration changes the blind’s stored open and closed limits. Stay with the blind while adjusting it. Use the small nudges to reach each endpoint, mark both limits, then end calibration.</p>${warning}${renderCalibrationControls({ deviceId: id, active: device.calibration_mode_active === true, busy })}</section>`;
}
function roomAssignmentSection(device) {
    const id = device.enrollment.id;
    const encodedId = encodeURIComponent(id);
    const originalRoomChoice = device.enrollment.room ? `existing:${encodeURIComponent(device.enrollment.room)}` : 'unassigned';
    return `<section class="panel room-assignment"><h2>Room</h2><p>Choose where this blind belongs. Choose Unassigned to remove it from a room.</p><form data-room-assignment="${esc(encodedId)}" data-original-room-choice="${esc(originalRoomChoice)}" novalidate>${renderRoomPicker({ id: `device-room-${encodedId}`, rooms: roomNamesFromDevices(state.managed, state.rooms), selectedRoom: device.enrollment.room || null, helperText: '' })}<div class="room-assignment__actions">${renderButton({ label: 'Save room', type: 'submit', disabled: true, dataAttribute: 'data-room-assignment-save' })}</div></form></section>`;
}
function detailPage(id) {
    const device = state.managed.find(item => item.enrollment.id === id);
    if (!device)
        return `${back()}<div class="notice">This blind is no longer enrolled.</div>`;
    const observation = observationFor(device, state.observations);
    const busy = state.busy.has(id);
    const detailFields = deviceDetailFields(device, observation);
    const fields = renderInfoGrid(detailFields.filter(field => !field.advanced));
    const advancedFields = detailFields.filter(field => field.advanced);
    const advanced = advancedFields.length ? renderDisclosure({ label: 'Advanced device diagnostics', variant: 'advanced-disclosure', contentMarkup: `<h2>Advanced diagnostics</h2>${renderInfoGrid(advancedFields)}` }) : '';
    const motorSettings = device.capabilities?.set_motor_speed
        ? renderMotorSpeedControl({ deviceId: id, busy, calibrationActive: device.calibration_mode_active === true })
        : '';
    const calibration = calibrationSection(id, device, busy);
    const enrollment = enrollmentConfirmation(id, device);
    return `${renderPageHeader({ title: device.enrollment.label ?? 'Blind', description: 'The latest observations reported by your blind.', backMarkup: back() })}${fields}<p class="message">Position is observed telemetry and may differ from the current physical position.</p>${renderCommandHistory(id)}${roomAssignmentSection(device)}${advanced}${motorSettings}${calibration}<section class="panel enrollment-actions"><h2>Manage enrollment</h2><p>Remove this blind from your Somaris dashboard. If it is still nearby, it will remain discoverable and can be added again.</p>${enrollment}</section>`;
}
export function pageRouteFromHash(hash) {
    const route = hash.replace(/^#/, '') || 'home';
    const legacyRoutes = {
        'settings-appearance': 'device', 'settings-service': 'service', 'settings-checks': 'health', 'settings-health': 'health',
    };
    if (route === 'settings' || route === 'settings/')
        return 'settings/device';
    if (route === 'service')
        return 'settings/service';
    if (route.startsWith('settings-'))
        return `settings/${legacyRoutes[route] || 'device'}`;
    if (route.startsWith('settings/')) {
        const view = route.slice('settings/'.length);
        return ['device', 'service', 'health', 'backup', 'account', 'maintenance', 'developer'].includes(view) ? route : 'settings/device';
    }
    return route;
}
function isSettingsRoute(route) { return route.startsWith('settings/'); }
function page() { return pageRouteFromHash(location.hash); }
export function documentTitleForRoute(route) {
    if (route === 'home')
        return 'Your blinds · Somaris';
    if (route === 'activity')
        return 'Activity · Somaris';
    if (route === 'rooms')
        return 'Rooms · Somaris';
    if (route === 'add')
        return 'Add a blind · Somaris';
    if (isSettingsRoute(route)) {
        const view = route.slice('settings/'.length);
        const names = { device: 'This device', service: 'Service', health: 'System health', backup: 'Backup & restore', account: 'Account', maintenance: 'Maintenance', developer: 'Developer' };
        return `${names[view] || 'Settings'} · Settings · Somaris`;
    }
    if (route.startsWith('details/')) {
        let id = '';
        try {
            id = decodeURIComponent(route.slice('details/'.length));
        }
        catch {
            return 'Blind details · Somaris';
        }
        const label = state.managed.find(device => device.enrollment.id === id)?.enrollment.label?.trim();
        return `${label || 'Blind details'} · Blind details · Somaris`;
    }
    return 'Your blinds · Somaris';
}
function pageContent(route) {
    if (route.startsWith('details/'))
        return detailPage(decodeURIComponent(route.slice(8)));
    if (route === 'activity')
        return `${renderPageHeader({ title: 'Activity', description: 'Recent changes across your blinds.' })}${activityPanel(true)}`;
    return home();
}
function topbarStatus(panelMode = false) {
    const status = serviceConnectionStatus();
    return panelMode ? panelReadinessStatus(status) : status;
}
function serviceConnectionStatus() {
    const diagnostics = state.diagnostics;
    if (globalThis.navigator?.onLine === false || state.serviceError)
        return { serviceLabel: 'Disconnected', serviceShortLabel: 'Offline', serviceTone: 'bad' };
    if (Object.values(state.refreshSections).some(section => section.error))
        return { serviceLabel: 'Partial data', serviceShortLabel: 'Partial', serviceTone: 'warn' };
    if (!diagnostics)
        return { serviceLabel: 'Connecting', serviceShortLabel: 'Loading', serviceTone: '' };
    const bluetoothAvailable = (diagnostics.demo_mode && diagnostics.simulator_ready) || diagnostics.scanner?.adapter_available;
    return bluetoothAvailable
        ? { serviceLabel: 'Service responding', serviceShortLabel: 'Online', serviceTone: 'good' }
        : { serviceLabel: 'Service responding · Bluetooth unavailable', serviceShortLabel: 'Bluetooth unavailable', serviceTone: 'warn' };
}
function panelReadinessStatus(status) {
    const total = state.managed.length;
    const ready = state.managed.filter(device => device.availability === 'ready').length;
    const attention = total - ready;
    const offline = globalThis.navigator?.onLine === false || Boolean(state.serviceError);
    const readiness = panelReadinessLabel(total, ready, attention, offline);
    const label = `${state.demoMode ? 'Demo · ' : ''}${status.serviceShortLabel} · ${readiness}`;
    return { serviceLabel: label, serviceShortLabel: label, serviceTone: attention > 0 && status.serviceTone === 'good' ? 'warn' : status.serviceTone };
}
function panelReadinessLabel(total, ready, attention, offline) {
    if (offline)
        return `${total} ${total === 1 ? 'blind' : 'blinds'} last known`;
    return `${ready} ready${attention > 0 ? ` · ${attention} ${attention === 1 ? 'needs' : 'need'} attention` : ''}`;
}
function updatePrimaryNavigation() {
    const navigation = document.querySelector('#primary-navigation-slot');
    if (!navigation)
        return;
    const displayMode = document.documentElement.dataset.displayMode;
    const movingBlinds = displayMode === 'panel' ? panelMovingBlinds() : [];
    const navigationMarkup = displayMode === 'panel' ? renderPanelNavigation(page(), { demoMode: state.demoMode, movingBlinds }) : displayMode === 'mobile' ? renderMobileTabs(page()) : renderDesktopTabs(page());
    const key = `${displayMode}:${page()}:${displayMode === 'panel' ? `${state.demoMode}:${movingBlinds.map(blind => `${blind.id}:${blind.label}`).join('|')}` : ''}`;
    if (navigation.dataset.navigationKey === key)
        return;
    replacePrimaryNavigation(navigation, navigationMarkup, key);
}
function replacePrimaryNavigation(navigation, markup, key) {
    const focus = navigationFocusState(navigation);
    navigation.innerHTML = markup;
    const menu = navigation.querySelector('.panel-navigation');
    if (menu)
        restorePanelNavigationFocus(menu, focus);
    else
        setPanelBackgroundIsolation(false);
    navigation.dataset.navigationKey = key;
}
function navigationFocusState(navigation) {
    const currentMenu = navigation.querySelector('.panel-navigation');
    const menuWasOpen = !!currentMenu?.open && page() === lastCommittedRoute;
    const activeElement = document.activeElement instanceof HTMLElement && navigation.contains(document.activeElement) ? document.activeElement : null;
    const focusSelector = activeElement?.dataset.action
        ? `[data-action="${CSS.escape(activeElement.dataset.action)}"]`
        : activeElement instanceof HTMLAnchorElement ? `a[href="${CSS.escape(activeElement.getAttribute('href') || '')}"]` : null;
    return { menuWasOpen, selector: focusSelector };
}
function restorePanelNavigationFocus(menu, focus) {
    menu.open = focus.menuWasOpen;
    syncPanelNavigationState(menu);
    if (focus.menuWasOpen)
        menu.querySelector(focus.selector || 'summary')?.focus({ preventScroll: true });
}
const knownPanelMovementStatuses = new Set(['opening', 'closing', 'at_target', 'stopped', 'unavailable']);
const activePanelMovementStatuses = new Set(['opening', 'closing', 'stop_queued', 'stopping']);
function isKnownPanelMovementStatus(status) {
    return typeof status === 'string' && knownPanelMovementStatuses.has(status);
}
function panelMovingBlinds() {
    return state.managed.map(panelMovingBlind).filter((device) => device !== null);
}
function panelMovingBlind(device) {
    const id = device.enrollment.id;
    const observation = observationFor(device, state.observations);
    const fallback = movementStatusFromPositions(device.position?.current_closed_percent, device.position?.target_closed_percent);
    const observedMovement = observation?.movement_status ?? observedPanelMovementStatus(fallback);
    const movement = commandAwareMovementStatus(observedMovement, state.commands[id]);
    if (!activePanelMovementStatuses.has(movement))
        return null;
    return { id, label: panelMovingBlindLabel(device) };
}
function observedPanelMovementStatus(fallback) {
    return isKnownPanelMovementStatus(fallback) ? fallback : 'unavailable';
}
function panelMovingBlindLabel(device) {
    const room = device.enrollment.room?.trim();
    const label = device.enrollment.label || 'Blind';
    return room ? `${room} · ${blindLabelWithoutRoom(label, room)}` : label;
}
function syncPanelNavigationState(menu) {
    const navigation = menu || document.querySelector('.panel-navigation');
    const open = !!navigation?.open && document.documentElement.dataset.displayMode === 'panel';
    const summary = navigation?.querySelector('summary');
    if (summary) {
        summary.setAttribute('aria-expanded', String(open));
        summary.setAttribute('aria-label', open ? 'Close navigation menu' : 'Open navigation menu');
    }
    setPanelBackgroundIsolation(open);
}
function setPanelBackgroundIsolation(open) {
    const background = document.querySelectorAll('.skip-link,#app,#snackbar-root,#batch-undo-dialog,.topbar-brand,.topbar-clock,.top-actions,.app-shell > footer');
    for (const element of background) {
        if (open) {
            element.inert = true;
            element.setAttribute('aria-hidden', 'true');
            element.dataset.panelIsolated = '';
        }
        else if (element.hasAttribute('data-panel-isolated')) {
            element.inert = false;
            element.removeAttribute('aria-hidden');
            delete element.dataset.panelIsolated;
        }
    }
}
function setPanelNavigationOpen(menu, open, restoreFocus = false) {
    menu.open = open;
    syncPanelNavigationState(menu);
    if (!open && restoreFocus)
        menu.querySelector('summary')?.focus({ preventScroll: true });
}
function trapPanelNavigationTab(event, menu) {
    const focusable = [...menu.querySelectorAll('summary,a[href],button:not(:disabled)')].filter(element => element.getClientRects().length > 0);
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (!first || !last)
        return;
    if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
    }
    else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
    }
    else if (!menu.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
    }
}
function handlePanelNavigationKeydown(event) {
    const menu = document.querySelector('.panel-navigation[open]');
    if (event.key !== 'Tab' || !menu || document.documentElement.dataset.displayMode !== 'panel')
        return;
    trapPanelNavigationTab(event, menu);
}
function handlePanelNavigationToggle(event) {
    const menu = event.target;
    if (menu instanceof HTMLDetailsElement && menu.matches('.panel-navigation'))
        syncPanelNavigationState(menu);
}
function updateTopbar() {
    updatePrimaryNavigation();
    const displayMode = document.documentElement.dataset.displayMode;
    const topActions = document.querySelector('#top-actions');
    if (!topActions)
        return;
    const markup = renderTopbarActions({
        blindCount: state.managed.length,
        panelMode: displayMode === 'panel',
        mobileMode: displayMode === 'mobile',
        demoMode: state.demoMode,
        themePreference,
        route: page(),
        ...topbarStatus(displayMode === 'panel'),
    });
    if (topActions.innerHTML === markup)
        return;
    const activeElement = document.activeElement;
    const active = activeElement instanceof HTMLElement && topActions.contains(activeElement) ? activeElement : null;
    const focusId = active?.id || '';
    const focusLabel = active?.getAttribute('aria-label') || '';
    topActions.innerHTML = markup;
    const replacement = focusId ? document.getElementById(focusId)
        : focusLabel ? [...topActions.querySelectorAll('[aria-label]')].find(el => el.getAttribute('aria-label') === focusLabel)
            : null;
    replacement?.focus({ preventScroll: true });
}
function restoreAppFocus(appRoot, focusedAction) {
    const actionTargets = [...appRoot.querySelectorAll('[data-action]')];
    const preferredAction = resolveActionFocus({
        focusedAction,
        pendingConfirmationId: state.pendingRemovalFocusId,
        confirmingRemovalId: state.confirmingRemovalId,
        availableActions: actionTargets.map(el => el.dataset.action ?? ''),
    });
    state.pendingRemovalFocusId = null;
    if (!preferredAction)
        return;
    actionTargets.find(element => element.dataset.action === preferredAction)?.focus({ preventScroll: true });
}
let pageRenderRevision = 0;
function syncPassphraseLengthValidity(input) {
    if (!input.value) {
        input.setCustomValidity('');
        return;
    }
    const minimum = input.dataset.codepointMin === undefined ? null : Number(input.dataset.codepointMin);
    const maximum = input.dataset.codepointMax === undefined ? null : Number(input.dataset.codepointMax);
    input.setCustomValidity(passphraseLengthError(input.value, minimum ?? undefined, maximum ?? undefined));
}
function syncAdminPassphraseConfirmation(form) {
    const newPassphrase = form.elements.namedItem('new_passphrase');
    const confirmation = form.elements.namedItem('confirm_new_passphrase');
    if (!(newPassphrase instanceof HTMLInputElement) || !(confirmation instanceof HTMLInputElement))
        return;
    const confirmationError = passphraseConfirmationError(newPassphrase.value, confirmation.value);
    if (confirmationError) {
        confirmation.setCustomValidity(confirmationError);
        return;
    }
    syncPassphraseLengthValidity(confirmation);
}
const addPageModule = createLazyModule(() => import('./add-page.mjs'));
const settingsPageModule = createLazyModule(() => import('./settings-page.mjs'));
const roomsPageModule = createLazyModule(() => import('./rooms-page.mjs'));
let serverSettings = null;
let serverSettingsError = null;
let serverSettingsLoad = null;
let serverSettingsEtag = null;
let adminAuth = null;
let adminAuthError = null;
let setupChecks = null;
let diagnosticsCheckedAt = null;
let diagnosticsCheckError = null;
let setupChecksCheckedAt = null;
let setupChecksError = null;
const serviceSettingsDraftKey = 'somaris-service-settings-draft';
const serviceSettingsDraftKeys = ['simulator_enabled', 'allowed_origins', 'log_level', 'history_api_enabled', 'history_retention', 'queue_max_outstanding', 'queue_max_queued_per_device', 'adapter_concurrency', 'adapter_scan_window_ms', 'queue_wait_timeout_seconds'];
function readServiceSettingsDraft() {
    try {
        const value = JSON.parse(globalThis.sessionStorage?.getItem(serviceSettingsDraftKey) || 'null');
        if (!isRecord(value))
            return null;
        const draft = {};
        for (const key of serviceSettingsDraftKeys)
            if (typeof value[key] === 'string')
                draft[key] = value[key];
        return Object.keys(draft).length ? draft : null;
    }
    catch {
        return null;
    }
}
let serviceSettingsDraft = readServiceSettingsDraft();
let serviceSettingsSaveStatus = null;
let serviceSettingsSaving = false;
let serviceSettingsAdvancedExpanded = false;
let lastCommittedRoute = 'home';
let portableConfigSelectedFile = null;
const portableConfigImport = new PortableConfigImportSession();
let portableConfigImporting = false;
let portableConfigSourceUrl = readRememberedConfigUrl();
let portableConfigSourceMode = portableConfigSourceUrl ? 'url' : 'file';
const portableConfigPreviewNoticeKey = 'portable-config-preview-ready';
const configSyncManagement = new ConfigSyncManagementSession();
let configSyncStatusLoaded = false;
let configSyncStatusLoad = null;
let configSyncPollTimer = null;
const configSyncTransport = {
    readStatus: () => configSyncRequest('/api/control/v1/config-sync'),
    preview: request => configSyncRequest('/api/control/v1/config-sync/preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
    }),
    updatePolicy: (request, etag) => configSyncRequest('/api/control/v1/config-sync', {
        method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': etag }, body: JSON.stringify(request),
    }),
    checkNow: etag => configSyncRequest('/api/control/v1/config-sync/check', {
        method: 'POST', headers: { 'If-Match': etag },
    }),
};
function portableConfigRenderProps() {
    const snapshot = portableConfigImport.snapshot;
    return {
        portableConfigPreview: snapshot.preview,
        portableConfigPreviewReady: snapshot.previewReady,
        portableConfigFileName: snapshot.fileName,
        portableConfigSourceUrl,
        portableConfigSourceMode,
        portableConfigError: snapshot.error,
        portableConfigPreviewPending: snapshot.pending,
        portableConfigCanApply: snapshot.canApply,
        portableConfigState: snapshot.state,
        portableConfigResult: snapshot.resultMessage,
        portableConfigImporting,
    };
}
function configSyncRenderProps() { return { configSyncSnapshot: configSyncManagement.snapshot }; }
function serviceSettingsUpdate(draft, settings) {
    const update = {};
    if (!draft || !settings)
        return update;
    for (const key of serviceSettingsDraftKeys) {
        const current = settings.values[key];
        const currentValue = current.value;
        if (current.locked || current.source === 'env' || draft[key] === undefined)
            continue;
        const raw = draft[key] || '';
        let value = raw;
        if (key === 'simulator_enabled' || key === 'history_api_enabled')
            value = raw === 'true';
        else if (key === 'allowed_origins')
            value = raw.split(',').map(origin => origin.trim()).filter(Boolean);
        else if (key !== 'log_level') {
            const numeric = Number(raw);
            if (!Number.isSafeInteger(numeric))
                continue;
            value = numeric;
        }
        const same = Array.isArray(value) && Array.isArray(currentValue)
            ? value.length === currentValue.length && value.every((item, index) => item === currentValue[index])
            : value === currentValue;
        if (!same)
            update[key] = value;
    }
    return update;
}
function serviceSettingsHasChanges(draft, settings) {
    return Object.keys(serviceSettingsUpdate(draft, settings)).length > 0;
}
function serviceSettingsDraftIsInvalid(draft, settings) {
    if (!draft || !settings)
        return false;
    const numbers = serviceSettingsDraftKeys.filter(key => !['simulator_enabled', 'allowed_origins', 'log_level', 'history_api_enabled'].includes(key));
    const limits = { history_retention: [100, 500000], queue_max_outstanding: [1, 1000], queue_max_queued_per_device: [1, 1000], adapter_concurrency: [1, 64], adapter_scan_window_ms: [100, 10000], queue_wait_timeout_seconds: [1, 86400] };
    for (const key of numbers) {
        if (draft[key] === undefined)
            continue;
        const value = Number(draft[key]);
        if (!Number.isSafeInteger(value))
            return true;
        const [minimum, maximum] = limits[key] || [1, 1000];
        if (value < minimum || value > maximum)
            return true;
    }
    return false;
}
function serviceSettingsDraftFromForm(form) {
    const values = new FormData(form);
    const draft = {};
    for (const key of serviceSettingsDraftKeys) {
        const entries = values.getAll(key);
        if (entries.length)
            draft[key] = String(entries.at(-1) || '');
    }
    const inactiveRetention = form.querySelector('#setting-history_retention:disabled');
    if (inactiveRetention)
        draft.history_retention = inactiveRetention.value;
    return draft;
}
function persistServiceSettingsDraft(draft) {
    try {
        if (!draft)
            globalThis.sessionStorage?.removeItem(serviceSettingsDraftKey);
        else
            globalThis.sessionStorage?.setItem(serviceSettingsDraftKey, JSON.stringify(draft));
    }
    catch { /* Keep the draft in memory when browser storage is unavailable. */ }
}
function updateServiceSettingsDraftStatus(form) {
    serviceSettingsDraft = serviceSettingsDraftFromForm(form);
    serviceSettingsSaveStatus = null;
    persistServiceSettingsDraft(serviceSettingsDraft);
    syncHistoryRetentionAvailability(form);
    const changed = serviceSettingsHasChanges(serviceSettingsDraft, serverSettings);
    const invalid = !form.checkValidity() || serviceSettingsDraftIsInvalid(serviceSettingsDraft, serverSettings);
    const save = form.querySelector('[data-service-save]');
    const discard = form.querySelector('[data-action="settings-discard"]');
    if (save)
        save.disabled = !changed || invalid || serviceSettingsSaving;
    if (discard)
        discard.disabled = !changed;
    const status = form.querySelector('.settings-draft-status');
    if (status)
        status.textContent = changed ? 'Unsaved changes' : invalid ? 'Enter values within the allowed ranges.' : '';
}
function syncHistoryRetentionAvailability(form) {
    const history = form.querySelector('#setting-history_api_enabled');
    const retention = form.querySelector('#setting-history_retention');
    const row = form.querySelector('[data-setting="history_retention"]');
    const help = form.querySelector('[data-history-retention-help]');
    if (!history || !retention || !row || !help)
        return;
    const inactive = !history.checked;
    retention.disabled = inactive;
    row.classList.toggle('settings-row--inactive', inactive);
    row.toggleAttribute('data-inactive', inactive);
    help.textContent = inactive ? help.dataset.helpInactive || help.textContent : help.dataset.helpActive || help.textContent;
}
function syncSimulatorPicker(select) {
    const simulator = state.simulators?.find(item => item.id === select.value);
    if (!simulator)
        return;
    const form = app?.querySelector('form[data-simulator]');
    if (!form)
        return;
    syncSimulatorForm(form, simulator);
    const reset = app?.querySelector('[data-action^="sim-reset:"]');
    if (reset)
        reset.dataset.action = `sim-reset:${encodeURIComponent(simulator.id)}`;
    const position = app?.querySelector('[data-simulator-position]');
    if (position) {
        const movement = movementStatusFromPositions(simulator.current_closed_percent, simulator.target_closed_percent);
        const motorCurrent = simulator.motor_current_closed_percent ?? simulator.current_closed_percent ?? 100;
        const motorTarget = simulator.motor_target_closed_percent ?? simulator.target_closed_percent ?? 100;
        const stalled = simulator.motor_stalled ? ' (stalled)' : '';
        position.innerHTML = `${renderBlindStatus({ positionPercent: simulator.current_closed_percent, movementStatus: movement, compact: true })}<span class="subtle">Observed telemetry: ${simulator.current_closed_percent ?? 100}% current, ${simulator.target_closed_percent ?? 100}% target</span><span class="subtle" data-simulator-motor>Synthetic motor: ${motorCurrent}% current, ${motorTarget}% target${stalled}</span><span class="subtle">Simulator ID ${escapeHtml(simulator.id)}</span>`;
    }
}
function syncSimulatorForm(form, simulator) {
    form.dataset.simulator = simulator.id;
    for (const [name, value] of [['scenario', simulator.scenario || 'normal'], ['wireless_profile', simulator.wireless_profile || 'standard'], ['battery_state', simulator.battery_state || 'unsupported']]) {
        const control = form.elements.namedItem(name);
        if (control instanceof HTMLSelectElement)
            control.value = value;
    }
    setSimulatorNumberInput(form, 'travel_rate_percent_per_second', simulator.travel_rate_percent_per_second ?? 1);
    setSimulatorNumberInput(form, 'battery_percent_estimate', simulator.battery_percent_estimate ?? 100);
}
function setSimulatorNumberInput(form, name, value) {
    const input = form.elements.namedItem(name);
    if (input instanceof HTMLInputElement)
        input.value = String(value);
}
function persistPortableConfigUrl(input) {
    if (portableConfigImporting)
        return;
    const value = input.value.trim();
    portableConfigSourceMode = 'url';
    portableConfigSourceUrl = value;
    if (!value) {
        clearRememberedConfigUrl();
        return;
    }
    try {
        createGitHubRawConfigSource(value);
        rememberConfigUrl(value);
    }
    catch { /* Keep the last valid URL so an unfinished edit survives a reload. */ }
}
function portableConfigApplyError(error) {
    const apiError = error;
    if (apiError?.code === 'configuration_state_busy') {
        return { message: 'Somaris is busy saving live state. The selected file is kept; preview it again after a moment.', stale: false };
    }
    if (apiError?.status === 412) {
        return { message: 'Somaris configuration changed after preview. Preview the import again before applying it.', stale: true };
    }
    return { message: `Configuration import failed: ${errorMessage(error)}`, stale: false };
}
// Both preview and import must refresh the administrator session after a service rejection.
async function reconcilePortableConfigAdminAccess() {
    try {
        adminAuth = await api('/api/control/v1/auth');
        adminAuthError = null;
        return adminAuth.authenticated
            ? { message: 'The service rejected administrator access. Sign out and sign in again, then preview this file again.', sessionExpired: false }
            : { message: 'Your administrator session expired. Sign in again, then preview this file again.', sessionExpired: true };
    }
    catch (authError) {
        adminAuth = null;
        adminAuthError = `Administrator access could not be checked: ${errorMessage(authError)}`;
        return { message: 'Administrator access could not be confirmed. Sign in again, then preview this file again.', sessionExpired: true };
    }
}
function portableConfigApplySuccessMessage(appearanceSaved, hasChanges) {
    if (!appearanceSaved)
        return 'Service configuration imported, but appearance preferences could not be saved on this device.';
    if (!hasChanges)
        return 'Configuration import completed. No changes were needed.';
    return 'Portable configuration imported.';
}
function handlePortableConfigSourceChange(target) {
    const sourceChoice = closestHtmlElement(target, '[data-config-source]');
    if (sourceChoice instanceof HTMLInputElement && sourceChoice.checked) {
        portableConfigSourceMode = sourceChoice.value === 'url' ? 'url' : 'file';
        if (sourceChoice.value === 'url') {
            portableConfigSelectedFile = null;
            portableConfigImport.selectSource(null);
        }
        else {
            portableConfigSourceUrl = '';
            clearRememberedConfigUrl();
            portableConfigImport.selectSource(portableConfigSelectedFile);
        }
        snackbarQueue.dismissByKey(portableConfigPreviewNoticeKey);
        render();
        return true;
    }
    const portableUrl = closestHtmlElement(target, '[data-config-import-url]');
    if (portableUrl instanceof HTMLInputElement) {
        persistPortableConfigUrl(portableUrl);
        portableConfigSelectedFile = null;
        portableConfigImport.selectSource(null);
        snackbarQueue.dismissByKey(portableConfigPreviewNoticeKey);
        return true;
    }
    const portableFile = closestHtmlElement(target, '[data-config-import-file]');
    if (!(portableFile instanceof HTMLInputElement))
        return false;
    if (portableConfigImporting)
        return true;
    portableConfigSourceUrl = '';
    portableConfigSourceMode = 'file';
    portableConfigSelectedFile = portableFile.files?.[0] || null;
    clearRememberedConfigUrl();
    const urlInput = portableFile.closest('.portable-config-tools')?.querySelector('[data-config-import-url]');
    if (urlInput)
        urlInput.value = '';
    portableConfigImport.selectFile(portableConfigSelectedFile);
    snackbarQueue.dismissByKey(portableConfigPreviewNoticeKey);
    render();
    return true;
}
function loadServerSettings(force = false) {
    if (serverSettingsLoad)
        return serverSettingsLoad;
    if (!force && (serverSettings || serverSettingsError))
        return Promise.resolve();
    const previousEtag = serverSettingsEtag;
    const previousAuthenticated = adminAuth?.authenticated;
    if (force) {
        serverSettings = null;
        serverSettingsError = null;
        serverSettingsEtag = null;
        adminAuthError = null;
    }
    serverSettingsLoad = (async () => {
        try {
            const { response, body } = await trackedFetchResponse('/api/control/v1/settings', { cache: 'no-store', credentials: 'same-origin' });
            if (!response.ok) {
                const error = isRecord(body) && isRecord(body.error) ? body.error : {};
                throw new Error(String(error.message ?? `Request failed (${response.status})`));
            }
            if (!isRecord(body) || !isRecord(body.data))
                throw new Error('The service returned invalid settings.');
            serverSettings = body.data;
            serverSettingsEtag = response.headers.get('ETag');
            if (previousEtag && serverSettingsEtag && previousEtag !== serverSettingsEtag && portableConfigImport.snapshot.previewReady) {
                portableConfigImport.invalidatePreview('Service configuration changed. Review the current settings, then preview this file again.');
            }
        }
        catch (error) {
            serverSettingsError = `Service settings could not be loaded: ${errorMessage(error)}`;
        }
        const [authResult, checksResult] = await Promise.allSettled([
            api('/api/control/v1/auth'),
            api('/api/control/v1/setup-checks'),
        ]);
        if (authResult.status === 'fulfilled') {
            adminAuth = authResult.value;
            adminAuthError = null;
        }
        else {
            adminAuth = null;
            adminAuthError = state.demoMode ? null : `Administrator access could not be checked: ${errorMessage(authResult.reason)}`;
        }
        const currentAuthenticated = adminAuth?.authenticated === true;
        configSyncAuthenticationChanged(previousAuthenticated, currentAuthenticated);
        if (previousAuthenticated !== undefined && previousAuthenticated !== currentAuthenticated && portableConfigImport.snapshot.previewReady) {
            portableConfigImport.invalidatePreview('Administrator session changed. Sign in if needed, then preview this file again.');
        }
        rememberSetupChecksResult(checksResult);
    })().finally(() => { serverSettingsLoad = null; if (isSettingsRoute(page()))
        render(); });
    return serverSettingsLoad;
}
function rememberSetupChecksResult(result) {
    if (result.status === 'fulfilled') {
        setupChecks = result.value;
        setupChecksCheckedAt = new Date().toISOString();
        setupChecksError = null;
    }
    else
        setupChecksError = errorMessage(result.reason);
}
function configSyncAuthenticationChanged(previousAuthenticated, currentAuthenticated) {
    if (previousAuthenticated !== undefined && previousAuthenticated !== currentAuthenticated)
        configSyncStatusLoaded = false;
}
function restoreRenderFocus(app, focus) {
    restoreAppFocus(app, focus.action);
    if (focus.positionGraphic) {
        app.querySelector(`[data-position-graphic="${CSS.escape(focus.positionGraphic)}"]`)?.focus({ preventScroll: true });
        return;
    }
    if (focus.positionInput) {
        app.querySelector(`[data-position-input="${CSS.escape(focus.positionInput)}"]`)?.focus({ preventScroll: true });
        return;
    }
    if (focus.inputId) {
        document.getElementById(focus.inputId)?.focus({ preventScroll: true });
        return;
    }
    if (!focus.routeChanged && focus.summaryIndex >= 0)
        app.querySelectorAll('summary')[focus.summaryIndex]?.focus({ preventScroll: true });
}
function focusRouteHeading(target) {
    const heading = target.querySelector('[data-route-heading]') || target.querySelector('[data-page-heading]');
    (heading?.closest('.visually-hidden') ? target : heading || target).focus({ preventScroll: true });
}
function healthFreshnessRenderProps() {
    return { diagnosticsCheckedAt, diagnosticsCheckError, setupChecksCheckedAt, setupChecksError };
}
function commitMarkup(target, markup, forceReplace, routeChanged) {
    if (!forceReplace && !routeChanged)
        reconcileMarkup(target, markup, { preservePositionId: positionInteractionId });
    else
        target.innerHTML = markup;
}
function refreshStatusMarkup() {
    const labels = { managed: 'Blind list', observations: 'Nearby devices', diagnostics: 'Service diagnostics', simulators: 'Simulator status', activity: 'Recent activity', rooms: 'Room catalog' };
    const issues = Object.entries(state.refreshSections)
        .filter(([, section]) => section.error)
        .map(([section, status]) => ({ label: labels[section], error: status.error || 'Read failed', lastSuccessAt: status.lastSuccessAt }));
    const disconnected = !!state.serviceError || globalThis.navigator?.onLine === false;
    return disconnected || issues.length ? renderRefreshStatus({ disconnected, issues, lastSuccessfulRefreshAt: state.lastSuccessfulRefreshAt }) : '';
}
export function serviceWorkerUpdateIsSafe(snapshot) {
    return snapshot.pendingApiOperations === 0
        && !snapshot.serverSettingsLoadPending
        && snapshot.busyCommandCount === 0
        && !snapshot.batchLocked
        && !snapshot.serviceSettingsSaving
        && !snapshot.serviceSettingsDirty
        && !snapshot.portableConfigImporting
        && !snapshot.portableConfigPreviewPending
        && !snapshot.portableConfigPreviewReady
        && !snapshot.portableConfigFileSelected
        && !snapshot.positionInteraction
        && !snapshot.reviewOpen
        && !snapshot.focusedEditable;
}
function serviceWorkerUpdateSafe() {
    const active = document.activeElement;
    const focusedEditable = active instanceof HTMLElement && !!app?.contains(active)
        && (active.matches('input,select,textarea') || active.isContentEditable);
    const portableSnapshot = portableConfigImport.snapshot;
    return serviceWorkerUpdateIsSafe({
        pendingApiOperations,
        serverSettingsLoadPending: serverSettingsLoad !== null,
        busyCommandCount: state.busy.size,
        batchLocked: blindBatchIsLocked(state.batch),
        serviceSettingsSaving,
        serviceSettingsDirty: serviceSettingsHasChanges(serviceSettingsDraft, serverSettings),
        portableConfigImporting,
        portableConfigPreviewPending: portableSnapshot.pending,
        portableConfigPreviewReady: portableSnapshot.previewReady,
        portableConfigFileSelected: portableConfigSelectedFile !== null,
        positionInteraction,
        reviewOpen: !!document.querySelector('dialog[open]'),
        focusedEditable,
    });
}
function updateStatusMarkup() {
    if (!serviceWorkerUpdateAvailable && !serviceWorkerUpdateHandler?.activationPending && !serviceWorkerUpdateHandler?.reloadPending)
        return '';
    return renderUpdateStatus({ busy: !serviceWorkerUpdateSafe(), activationPending: !!serviceWorkerUpdateHandler?.activationPending, reloadPending: !!serviceWorkerUpdateHandler?.reloadPending });
}
function maintainConfigSyncPolling(route) {
    if (route === 'settings/backup' && adminAuth?.authenticated === true && !state.demoMode) {
        if (!configSyncStatusLoaded)
            void loadConfigSyncStatus();
        else
            scheduleConfigSyncStatusPoll();
    }
    else if (configSyncPollTimer !== null) {
        clearTimeout(configSyncPollTimer);
        configSyncPollTimer = null;
    }
}
function syncConnectionScreen() {
    const blocked = connectionIsBlocked(state.serviceError, globalThis.navigator?.onLine !== false);
    const shell = document.querySelector('.app-shell');
    const screen = document.querySelector('#connection-screen');
    if (!shell || !screen)
        return blocked;
    const entering = blocked && screen.hidden;
    const leaving = !blocked && !screen.hidden;
    if (blocked) {
        const dialog = document.querySelector('#batch-undo-dialog');
        if (dialog?.open)
            dialog.close();
        undoReview = null;
    }
    shell.hidden = blocked;
    screen.hidden = !blocked;
    const message = document.querySelector('#connection-message');
    if (message)
        message.textContent = globalThis.navigator?.onLine === false
            ? 'This device is offline. Connect to the Somaris network to continue.'
            : 'The Somaris controller could not be reached. Check the network and try again.';
    if (entering)
        document.querySelector('#connection-heading')?.focus();
    if (leaving)
        app?.focus({ preventScroll: true });
    return blocked;
}
function render(forceReplace = false) {
    if (!app)
        return;
    if (syncConnectionScreen())
        return;
    pendingQuietRender = false;
    const route = page();
    document.documentElement.dataset.mobileScreen = document.documentElement.dataset.displayMode === 'mobile' && route === 'home' ? 'focus' : 'scroll';
    maintainConfigSyncPolling(route);
    if (isSettingsRoute(route) && !serverSettings && !serverSettingsError)
        loadServerSettings();
    else if (route === 'settings/health' && lastCommittedRoute !== route)
        loadServerSettings(true);
    const revision = ++pageRenderRevision;
    const routeChanged = route !== lastCommittedRoute;
    const scrollY = window.scrollY;
    const openDisclosures = !routeChanged ? captureOpenDisclosures(app) : [];
    const mobileScrollTop = app.querySelector('.device-list--mobile')?.scrollTop ?? 0;
    const activeElement = document.activeElement;
    const focusedBatchHeading = activeElement instanceof HTMLElement && activeElement.hasAttribute('data-batch-heading');
    const focusedSummaryIndex = activeElement instanceof HTMLElement && activeElement.tagName === 'SUMMARY' && app.contains(activeElement)
        ? [...app.querySelectorAll('summary')].indexOf(activeElement)
        : -1;
    const advancedSettings = app.querySelector('[data-settings-advanced]');
    if (advancedSettings)
        serviceSettingsAdvancedExpanded = advancedSettings.open;
    const focusedPositionGraphic = activeElement instanceof HTMLElement ? activeElement.dataset.positionGraphic : null;
    const focusedPositionInput = activeElement instanceof HTMLElement ? activeElement.dataset.positionInput : null;
    const focusedInputId = activeElement instanceof HTMLElement && activeElement.matches('input,select,textarea') ? activeElement.id : '';
    const focusedAction = activeElement instanceof HTMLElement && app.contains(activeElement)
        ? activeElement.dataset.action ?? null
        : null;
    document.documentElement.dataset.theme = themePreference;
    const commit = (content) => {
        if (!app || revision !== pageRenderRevision || route !== page())
            return;
        app.removeAttribute('aria-busy');
        app.removeAttribute('aria-label');
        const markup = `${updateStatusMarkup()}${state.demoMode ? renderDemoBanner() : ''}${refreshStatusMarkup()}${content}`;
        commitMarkup(app, markup, forceReplace, routeChanged);
        restoreOpenDisclosures(app, openDisclosures);
        for (const input of app.querySelectorAll('[data-codepoint-min], [data-codepoint-max]'))
            syncPassphraseLengthValidity(input);
        updateTopbar();
        const mobileScroll = app.querySelector('.device-list--mobile');
        if (mobileScroll)
            mobileScroll.scrollTop = mobileScrollTop;
        restoreRenderFocus(app, { action: focusedAction, positionGraphic: focusedPositionGraphic, positionInput: focusedPositionInput, inputId: focusedInputId, summaryIndex: focusedSummaryIndex, routeChanged });
        if (!routeChanged && focusedBatchHeading)
            app.querySelector('[data-batch-heading]')?.focus({ preventScroll: true });
        document.title = documentTitleForRoute(route);
        if (routeChanged)
            focusRouteHeading(app);
        serviceWorkerUpdateHandler?.onSafeStateChange();
        window.scrollTo({ top: scrollPositionAfterRender({ routeChanged, scrollY, routeScrollY: routeScrollPositions.get(route) }), behavior: 'instant' });
        lastCommittedRoute = route;
    };
    if (route === 'add' && addPageModule.loaded) {
        commit(addPageModule.loaded.renderAddDevicePage({
            observations: state.observations,
            managed: state.managed,
            rooms: roomNamesFromDevices(state.managed, state.rooms),
            demoMode: state.demoMode,
            adapterAvailable: state.diagnostics?.scanner?.adapter_available === true,
            visibleCount: visibleNearbyCount,
        }));
        return;
    }
    if (isSettingsRoute(route) && settingsPageModule.loaded) {
        commit(settingsPageModule.loaded.renderSettingsPage({
            themePreference,
            displayPreference,
            panelMode: document.documentElement.dataset.displayMode === 'panel',
            pwaStatus: pwaStatus(),
            demoMode: state.demoMode,
            diagnostics: state.diagnostics,
            simulators: state.simulators,
            managedCount: state.managed.length,
            serviceError: state.serviceError,
            serverSettings,
            serverSettingsError,
            adminAuth,
            adminAuthError,
            setupChecks,
            view: route.slice('settings/'.length),
            serviceDraft: serviceSettingsDraft,
            serviceHasChanges: serviceSettingsHasChanges(serviceSettingsDraft, serverSettings),
            serviceFormInvalid: serviceSettingsDraftIsInvalid(serviceSettingsDraft, serverSettings),
            serviceSaveStatus: serviceSettingsSaveStatus,
            serviceSaving: serviceSettingsSaving,
            advancedExpanded: serviceSettingsAdvancedExpanded,
            ...healthFreshnessRenderProps(),
            ...portableConfigRenderProps(),
            ...configSyncRenderProps(),
        }));
        return;
    }
    if (route === 'rooms' && roomsPageModule.loaded) {
        const rooms = roomSummariesFromDevices(state.managed, state.rooms);
        if (!selectedMobileRoomName || !rooms.some(room => room.name === selectedMobileRoomName))
            selectedMobileRoomName = rooms[0]?.name || null;
        commit(roomsPageModule.loaded.renderRoomsPage({
            rooms,
            devices: state.managed.map(device => ({ id: device.enrollment.id, label: device.enrollment.label || 'Blind', room: device.enrollment.room, room_id: device.enrollment.room_id })),
            editingRoomName,
            editingRoomPresentationId,
            confirmingRoomRemoval,
            creatingRoom,
            selectedRoomName: selectedMobileRoomName,
            mobileMode: document.documentElement.dataset.displayMode === 'mobile',
            batchMarkupForRoom: roomManagementBatchMarkup,
        }));
        return;
    }
    if (route === 'add' || isSettingsRoute(route) || route === 'rooms') {
        app.setAttribute('aria-busy', 'true');
        app.innerHTML = '<p class="page-loading" role="status">Loading page…</p>';
        updateTopbar();
        const content = route === 'add'
            ? addPageModule.load().then(({ renderAddDevicePage }) => renderAddDevicePage({
                observations: state.observations,
                managed: state.managed,
                rooms: roomNamesFromDevices(state.managed, state.rooms),
                demoMode: state.demoMode,
                adapterAvailable: state.diagnostics?.scanner?.adapter_available === true,
                visibleCount: visibleNearbyCount,
            }))
            : route === 'rooms'
                ? roomsPageModule.load().then(({ renderRoomsPage }) => {
                    const rooms = roomSummariesFromDevices(state.managed, state.rooms);
                    if (!selectedMobileRoomName || !rooms.some(room => room.name === selectedMobileRoomName))
                        selectedMobileRoomName = rooms[0]?.name || null;
                    return renderRoomsPage({
                        rooms,
                        devices: state.managed.map(device => ({ id: device.enrollment.id, label: device.enrollment.label || 'Blind', room: device.enrollment.room, room_id: device.enrollment.room_id })),
                        editingRoomName,
                        editingRoomPresentationId,
                        confirmingRoomRemoval,
                        creatingRoom,
                        selectedRoomName: selectedMobileRoomName,
                        mobileMode: document.documentElement.dataset.displayMode === 'mobile',
                        batchMarkupForRoom: roomManagementBatchMarkup,
                    });
                })
                : settingsPageModule.load().then(({ renderSettingsPage }) => renderSettingsPage({
                    themePreference,
                    displayPreference,
                    panelMode: document.documentElement.dataset.displayMode === 'panel',
                    pwaStatus: pwaStatus(),
                    demoMode: state.demoMode,
                    diagnostics: state.diagnostics,
                    simulators: state.simulators,
                    managedCount: state.managed.length,
                    serviceError: state.serviceError,
                    serverSettings,
                    serverSettingsError,
                    adminAuth,
                    adminAuthError,
                    setupChecks,
                    view: route.slice('settings/'.length),
                    serviceDraft: serviceSettingsDraft,
                    serviceHasChanges: serviceSettingsHasChanges(serviceSettingsDraft, serverSettings),
                    serviceFormInvalid: serviceSettingsDraftIsInvalid(serviceSettingsDraft, serverSettings),
                    serviceSaveStatus: serviceSettingsSaveStatus,
                    serviceSaving: serviceSettingsSaving,
                    advancedExpanded: serviceSettingsAdvancedExpanded,
                    ...healthFreshnessRenderProps(),
                    ...portableConfigRenderProps(),
                    ...configSyncRenderProps(),
                }));
        void content.then(commit).catch(() => commit('<div class="notice" role="alert">This page could not be loaded. Try opening it again.</div>'));
        return;
    }
    commit(pageContent(route));
}
const inFlightRefreshes = new WeakMap();
export function refreshService(target, request, options = {}) {
    const inFlight = inFlightRefreshes.get(target);
    if (inFlight) {
        if (!options.forceFresh)
            return inFlight;
        return inFlight.then(() => {
            if (inFlightRefreshes.get(target) === inFlight)
                inFlightRefreshes.delete(target);
            return refreshService(target, request, { forceFresh: true });
        });
    }
    const refreshPromise = (async () => {
        const [managedResult, observationsResult, diagnosticsResult, simulatorsResult, activityResult, roomsResult] = await Promise.allSettled([
            requestRead(request, '/api/control/v1/devices').then(value => readArray(value, 'managed-device')),
            requestRead(request, '/api/v1/devices').then(value => readArray(value, 'observation')),
            requestRead(request, '/api/v1/diagnostics').then(value => {
                if (!isRecord(value))
                    throw new Error('The service returned an invalid diagnostics response.');
                return value;
            }),
            requestRead(request, '/api/dev/simulators').then(value => readArray(value, 'simulator')),
            requestRead(request, '/api/control/v1/audit-log').then(value => readArray(value, 'activity')),
            requestRead(request, '/api/control/v1/rooms').then(value => readArray(value, 'room')),
        ]);
        const checkedAt = new Date().toISOString();
        const successfulSections = [
            recordRefreshResult(target, 'managed', managedResult, value => { target.managed = value; }, checkedAt),
            recordRefreshResult(target, 'observations', observationsResult, value => { target.observations = value; }, checkedAt),
            recordRefreshResult(target, 'diagnostics', diagnosticsResult, value => { target.diagnostics = value; target.demoMode = value.demo_mode === true; }, checkedAt),
            recordRefreshResult(target, 'simulators', simulatorsResult, value => { target.simulators = value; }, checkedAt),
            recordRefreshResult(target, 'activity', activityResult, value => { target.activity = value; }, checkedAt),
            recordRefreshResult(target, 'rooms', roomsResult, value => { target.rooms = value; }, checkedAt),
        ];
        if (target === state) {
            if (diagnosticsResult.status === 'fulfilled') {
                diagnosticsCheckedAt = checkedAt;
                diagnosticsCheckError = null;
            }
            else
                diagnosticsCheckError = errorMessage(diagnosticsResult.reason);
        }
        if (managedResult.status === 'fulfilled')
            serviceRecovered(target);
        else
            serviceFailure(target, managedResult.reason);
        if (successfulSections.every(Boolean))
            target.lastSuccessfulRefreshAt = checkedAt;
        if (managedResult.status === 'fulfilled') {
            const released = releaseReconciledCommandLocks(target);
            if (released)
                notifyTarget(target, { message: 'A fresh position is available. Verify it before trying again.', tone: 'warning' });
        }
        // Keep failed section data intact; only a fresh room response is authoritative.
    })();
    inFlightRefreshes.set(target, refreshPromise);
    void refreshPromise.then(() => { if (inFlightRefreshes.get(target) === refreshPromise)
        inFlightRefreshes.delete(target); }, () => { if (inFlightRefreshes.get(target) === refreshPromise)
        inFlightRefreshes.delete(target); });
    return refreshPromise;
}
export async function resetDemo(target, request, refreshData, confirmReset = () => true) {
    if (!confirmReset())
        return false;
    try {
        await request('/api/demo/reset', { method: 'POST' });
        if (target.commands)
            target.commands = {};
        if (target.batch !== undefined)
            target.batch = null;
        target.busy?.clear();
        target.reconciliationRequired?.clear();
        if (target.tokens)
            target.tokens = {};
        await refreshData({ forceFresh: true });
        notifyTarget(target, { message: 'Your demo was reset to the original household.', tone: 'success' });
        return true;
    }
    catch (error) {
        notifyTarget(target, { message: `Could not reset the demo: ${errorMessage(error)}`, tone: 'error' });
        return false;
    }
}
function hasPostCommandFreshPosition(command, device) {
    const acceptedAt = Date.parse((typeof command?.completed_at === 'string' ? command.completed_at : undefined) || command?.accepted_at || '');
    const observedAt = Date.parse(device?.position_observed_at || '');
    return device?.availability === 'ready'
        && device.position_freshness === 'fresh'
        && Number.isFinite(acceptedAt)
        && Number.isFinite(observedAt)
        && observedAt > acceptedAt;
}
function releaseReconciledCommandLocks(target) {
    const required = target.reconciliationRequired;
    if (!(required instanceof Set))
        return false;
    let released = false;
    for (const id of required) {
        const command = target.commands?.[id];
        if (command && ['queued', 'connecting'].includes(command.status))
            continue;
        const device = target.managed?.find(item => item.enrollment?.id === id);
        if (!hasPostCommandFreshPosition(command, device))
            continue;
        required.delete(id);
        target.busy?.delete(id);
        released = true;
    }
    return released;
}
export async function refreshCommandTelemetry(target, request, managedDeviceId) {
    const [managedResult, observationsResult] = await Promise.allSettled([
        Promise.resolve().then(() => requestRead(request, '/api/control/v1/devices')).then(value => readArray(value, 'managed-device')),
        Promise.resolve().then(() => requestRead(request, '/api/v1/devices')).then(value => readArray(value, 'observation')),
    ]);
    const failures = [];
    const checkedAt = new Date().toISOString();
    if (managedResult.status === 'fulfilled') {
        target.managed = managedResult.value;
        const status = refreshSectionsFor(target).managed;
        status.lastSuccessAt = checkedAt;
        status.error = null;
        serviceRecovered(target);
    }
    else {
        refreshSectionsFor(target).managed.error = errorMessage(managedResult.reason);
        serviceFailure(target, managedResult.reason);
        failures.push(`Managed devices: ${errorMessage(managedResult.reason)}`);
    }
    if (observationsResult.status === 'fulfilled') {
        target.observations = observationsResult.value;
        const status = refreshSectionsFor(target).observations;
        status.lastSuccessAt = checkedAt;
        status.error = null;
    }
    else {
        refreshSectionsFor(target).observations.error = errorMessage(observationsResult.reason);
        failures.push(`Observations: ${errorMessage(observationsResult.reason)}`);
    }
    const device = managedResult.status === 'fulfilled'
        ? managedResult.value.find(item => item.enrollment?.id === managedDeviceId)
        : null;
    return {
        positionFresh: hasPostCommandFreshPosition(target.commands?.[managedDeviceId], device),
        errors: failures,
    };
}
export async function handleCommandPollFailure(target, id, token, error, refreshData, onChange = () => { }) {
    if (target.tokens?.[id] !== token)
        return false;
    const reason = errorMessage(error).replace(/[.!?]+$/, '');
    target.commands[id] = { ...target.commands[id], status: 'outcome_unknown' };
    target.reconciliationRequired ??= new Set();
    target.reconciliationRequired.add(id);
    onChange();
    const refreshResult = await refreshData();
    if (target.tokens?.[id] !== token)
        return false;
    const errors = refreshResult && refreshResult.errors?.length ? ` Some telemetry could not be refreshed: ${refreshResult.errors.join('; ')}.` : '';
    if (refreshResult && refreshResult.positionFresh === true) {
        target.reconciliationRequired.delete(id);
        target.busy?.delete(id);
        notifyTarget(target, { key: `command-status:${id}`, message: `Could not check command status: ${reason}. Check the latest reported position before trying again.${errors}`, tone: 'warning', action: { label: 'Refresh position', action: 'refresh', icon: 'refresh' } });
    }
    else {
        notifyTarget(target, { key: `command-status:${id}`, message: `Could not check command status: ${reason}. A fresh managed-device position is unavailable; movement controls remain locked. Refresh and verify the position before trying again.${errors}`, tone: 'warning', action: { label: 'Refresh position', action: 'refresh', icon: 'refresh' } });
    }
    onChange();
    return true;
}
async function submitEnrollmentRequest(target, request, refreshData, body, label) {
    try {
        await request('/api/control/v1/devices', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }
    catch (error) {
        try {
            await refreshData();
        }
        catch (refreshError) {
            serviceFailure(target, refreshError);
        }
        const failure = apiError(error);
        const message = failure.code === 'simulator_limit_reached'
            ? 'Could not add simulator: You can add up to two simulators. Remove one from your managed blinds before adding another.'
            : failure.code === 'destination_not_allowed'
                ? `Could not add blind: Use a private LAN IP address for the Shelly device. ${failure.message.replace(/[.!?]+$/, "")}. Refresh and check the list before retrying.`
                : failure.code === 'invalid_driver_config'
                    ? `Could not add blind: Check the component ID and Shelly connection details. ${failure.message.replace(/[.!?]+$/, "")}. Refresh and check the list before retrying.`
                    : `Could not add blind: ${failure.message.replace(/[.!?]+$/, "")}. Refresh and check the list before retrying.`;
        notifyTarget(target, { message, tone: 'error' });
        return false;
    }
    try {
        await refreshData();
    }
    catch (refreshError) {
        serviceFailure(target, refreshError);
    }
    notifyTarget(target, { message: `${label} added.`, tone: 'success' });
    return true;
}
export async function enrollBlind(target, request, refreshData, observedDeviceId, label, room) {
    const body = { observed_device_id: observedDeviceId, label };
    if (room !== undefined)
        body.room = room;
    return submitEnrollmentRequest(target, request, refreshData, body, label);
}
export async function enrollLanBlind(target, request, refreshData, driverId, driverConfig, label, room) {
    const body = { label, driver_id: driverId, driver_config: driverConfig };
    if (room !== undefined)
        body.room = room;
    return submitEnrollmentRequest(target, request, refreshData, body, label);
}
async function executeRoomMutation(target, request, refreshData, path, method, body, successMessage) {
    try {
        await request(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    }
    catch (error) {
        try {
            await refreshData();
        }
        catch (refreshError) {
            serviceFailure(target, refreshError);
        }
        notifyTarget(target, { message: `Room change failed: ${errorMessage(error)}`, tone: 'error' });
        return false;
    }
    try {
        await refreshData();
    }
    catch (refreshError) {
        serviceFailure(target, refreshError);
    }
    notifyTarget(target, { message: successMessage, tone: 'success' });
    return true;
}
export async function updateBlindRoom(target, request, refreshData, managedDeviceId, room) {
    if (room !== null) {
        const validation = validateRoomName(room);
        if (validation) {
            notifyTarget(target, { message: validation, tone: 'error' });
            return false;
        }
    }
    return executeRoomMutation(target, request, refreshData, `/api/control/v1/devices/${encodeURIComponent(managedDeviceId)}`, 'PATCH', { room }, 'Room assignment saved.');
}
export async function createRoom(target, request, refreshData, name) {
    const validation = validateNewRoomName(name, (target.rooms || []).map(room => room.name));
    if (validation) {
        notifyTarget(target, { message: validation, tone: 'error' });
        return false;
    }
    return executeRoomMutation(target, request, refreshData, '/api/control/v1/rooms', 'POST', { name: name.trim() }, `Created ${name.trim()}.`);
}
export async function renameRoom(target, request, refreshData, room, newName, currentName = room) {
    const validation = validateRoomName(newName);
    if (validation) {
        notifyTarget(target, { message: validation, tone: 'error' });
        return false;
    }
    return executeRoomMutation(target, request, refreshData, `/api/control/v1/rooms/${encodeURIComponent(room)}`, 'PATCH', { name: newName.trim() }, `Renamed ${currentName} to ${newName.trim()}.`);
}
export async function updateRoomPresentation(target, request, refreshData, room, presentation, displayName = room) {
    return executeRoomMutation(target, request, refreshData, `/api/control/v1/rooms/${encodeURIComponent(room)}/presentation`, 'PUT', presentation, `Saved appearance for ${displayName}.`);
}
export async function removeRoom(target, request, refreshData, room, displayName = room) {
    return executeRoomMutation(target, request, refreshData, `/api/control/v1/rooms/${encodeURIComponent(room)}`, 'DELETE', undefined, `Removed ${displayName}; its blinds are now Unassigned.`);
}
export async function removeEnrolledBlind(target, request, refreshData, managedDeviceId) {
    if (target.removingEnrollmentId === managedDeviceId)
        return false;
    target.removingEnrollmentId = managedDeviceId;
    try {
        await request(`/api/control/v1/devices/${encodeURIComponent(managedDeviceId)}`, { method: 'DELETE' });
    }
    catch (error) {
        try {
            await refreshData();
        }
        catch (refreshError) {
            serviceFailure(target, refreshError);
        }
        const reason = errorMessage(error).replace(/[.!?]+$/, '');
        notifyTarget(target, { message: `Could not remove blind: ${reason}. Refresh the list and check the enrollment before retrying.`, tone: 'error' });
        target.removingEnrollmentId = null;
        return false;
    }
    const removed = target.managed?.find(device => device.enrollment.id === managedDeviceId);
    if (Array.isArray(target.managed)) {
        target.managed = target.managed.filter(device => device.enrollment.id !== managedDeviceId);
    }
    notifyTarget(target, { message: `${removed?.enrollment.label || 'Blind'} removed.`, tone: 'success' });
    if (target.commands)
        delete target.commands[managedDeviceId];
    target.busy?.delete(managedDeviceId);
    if (target.tokens)
        delete target.tokens[managedDeviceId];
    target.confirmingRemovalId = null;
    target.removingEnrollmentId = null;
    try {
        await refreshData();
    }
    catch (error) {
        serviceFailure(target, error);
    }
    return true;
}
function quietRefreshShouldWait() {
    const active = document.activeElement;
    return shouldPauseRefresh({ dragging: positionInteraction, focusedTag: active?.tagName || '', confirmationOpen: !!state.confirmingRemovalId || !!confirmingRoomRemoval || !!confirmingBatchAction, documentHidden: document.hidden });
}
function flushPendingQuietRender() {
    if (!pendingQuietRender || quietRefreshShouldWait())
        return;
    updatePositionFeedback();
    render();
    pendingQuietRender = false;
}
async function refresh(quiet = false) {
    const wasBlocked = connectionIsBlocked(state.serviceError, globalThis.navigator?.onLine !== false);
    try {
        await ensureDashboardSession();
        await refreshService(state, api);
    }
    catch (error) {
        serviceFailure(state, error);
    }
    if (wasBlocked || connectionIsBlocked(state.serviceError, globalThis.navigator?.onLine !== false)) {
        render();
        return;
    }
    if (quiet && quietRefreshShouldWait()) {
        pendingQuietRender = true;
        cancelLockedPositionInteraction();
        flushPendingQuietRender();
        return;
    }
    if (document.hidden)
        return;
    updatePositionFeedback();
    render();
    pendingQuietRender = false;
}
let dashboardSessionReady = false;
let dashboardSessionPending = null;
function ensureDashboardSession() {
    if (dashboardSessionReady)
        return Promise.resolve();
    if (!dashboardSessionPending) {
        dashboardSessionPending = (async () => {
            const mode = await api('/api/v1/demo');
            state.demoMode = mode.demo_mode === true;
            if (state.demoMode)
                await api('/api/demo/session', { method: 'POST' });
            dashboardSessionReady = true;
        })().finally(() => { dashboardSessionPending = null; });
    }
    return dashboardSessionPending;
}
function cancelLockedPositionInteraction() {
    if (!positionInteractionId)
        return;
    const id = positionInteractionId;
    const device = state.managed.find(item => item.enrollment.id === id);
    if (!device || controlPolicyFor(device, state).canMove)
        return;
    cancelPositionInteraction(id);
}
function beginPositionInteraction(id, initial) {
    dismissPositionCue();
    positionInteraction = true;
    positionInteractionId = id;
    positionStartValues.set(id, initial);
}
function previewPosition(id, value) {
    const position = Math.max(0, Math.min(100, Math.round(value)));
    const positionClosedPercent = closedPercentFromOpenPercent(position);
    const output = app?.querySelector(`[data-position-output="${CSS.escape(id)}"]`);
    if (output)
        output.value = `${position}%`;
    const graphic = app?.querySelector(`[data-position-graphic="${CSS.escape(id)}"]`);
    if (graphic) {
        graphic.setAttribute('aria-valuenow', String(position));
        graphic.setAttribute('aria-valuetext', `${position}% open`);
        graphic.dataset.preview = String(position);
        graphic.querySelector('.blind-art__fill')?.style.setProperty('--blind-fill', `${positionClosedPercent}%`);
    }
    const range = app?.querySelector(`[data-position-input="${CSS.escape(id)}"]`);
    if (range && document.activeElement !== range)
        range.value = String(position);
}
function commitPosition(id, value) {
    const position = Math.max(0, Math.min(100, Math.round(value)));
    const previous = positionStartValues.get(id);
    positionStartValues.delete(id);
    positionInteraction = false;
    positionInteractionId = null;
    if (previous === undefined || previous === position)
        return;
    const last = lastPositionCommit.get(id);
    if (last?.value === position && Date.now() - last.at < 500)
        return;
    lastPositionCommit.set(id, { value: position, at: Date.now() });
    const device = state.managed.find(item => item.enrollment.id === id);
    if (!device || device.capabilities?.set_position !== true)
        return;
    if (!controlPolicyFor(device, state).canMove) {
        if (previous !== undefined)
            previewPosition(id, previous);
        return;
    }
    void sendCommand(id, 'set_position', closedPercentFromOpenPercent(position));
}
function cancelPositionInteraction(id) {
    const previous = positionStartValues.get(id);
    positionStartValues.delete(id);
    positionInteraction = false;
    positionInteractionId = null;
    if (previous !== undefined)
        previewPosition(id, previous);
}
function graphicValueFromPointer(graphic, clientY) {
    const rect = graphic.getBoundingClientRect();
    return rect.height > 0 ? Math.round((1 - Math.max(0, Math.min(1, (clientY - rect.top) / rect.height))) * 100) : 100;
}
function dismissPositionCue() {
    if (positionCueDismissed)
        return;
    positionCueDismissed = true;
    try {
        globalThis.localStorage?.setItem('somaris-position-cue-dismissed', 'true');
    }
    catch { }
    for (const cue of app?.querySelectorAll('.position-cue') || [])
        cue.hidden = true;
}
function invalidateUndoFor(id) {
    const feedback = positionFeedback.get(id);
    if (feedback) {
        positionFeedback.delete(id);
        snackbarQueue.dismissByKey(feedback.key);
    }
    if (positionUndo?.id === id) {
        positionUndo = null;
        const button = document.querySelector(`[data-action^="undo-position:${CSS.escape(encodeURIComponent(id))}:"]`);
        if (button)
            button.disabled = true;
    }
    if (batchUndo?.previous.has(id)) {
        snackbarQueue.dismissByKey(`batch-undo:${batchUndo.id}`);
        batchUndo = null;
        closeBatchUndoReview();
        const button = document.querySelector('[data-action="undo-batch"]');
        if (button)
            button.disabled = true;
    }
}
async function undoBatchTargets() {
    const snapshot = batchUndo;
    if (!snapshot || snapshot.expires < Date.now() || connectionIsBlocked(state.serviceError, navigator.onLine))
        return;
    const dialog = document.querySelector('#batch-undo-dialog');
    if (!dialog)
        return;
    undoReview = null;
    dialog.innerHTML = renderBatchUndoReview(snapshot.scope, [], true);
    if (!dialog.open)
        dialog.showModal();
    dialog.querySelector('#batch-undo-heading')?.focus();
    await refreshUndoReview(snapshot);
}
async function refreshUndoReview(snapshot, confirm = false) {
    const dialog = document.querySelector('#batch-undo-dialog');
    if (!dialog?.open || batchUndo !== snapshot)
        return;
    const previous = undoReview;
    dialog.innerHTML = renderBatchUndoReview(snapshot.scope, [], true);
    try {
        const scope = await loadUndoScope(snapshot);
        if (!dialog.open || batchUndo !== snapshot)
            return;
        if (snapshot.expires < Date.now()) {
            dialog.close();
            batchUndo = null;
            return;
        }
        const unchanged = previous?.snapshot === snapshot && JSON.stringify(previous.ready) === JSON.stringify(scope.ready);
        undoReview = { snapshot, ...scope };
        if (confirm && unchanged && scope.ready.length && !blindBatchIsLocked(state.batch)) {
            await submitUndoReview(dialog, snapshot, scope);
            return;
        }
        showUndoReview(dialog, snapshot, scope, confirm);
    }
    catch (error) {
        if (dialog.open) {
            dialog.innerHTML = renderBatchUndoReview(snapshot.scope, [], false, `Could not check targets. ${errorMessage(error)}`);
            dialog.querySelector('#batch-undo-heading')?.focus();
        }
    }
}
async function loadUndoScope(snapshot) {
    const positions = Object.fromEntries(snapshot.previous);
    const result = await api('/api/control/v1/batches/preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'set_position', positions_closed_percent: positions }),
    });
    return positionBatchScopeFromServer(result, [...snapshot.previous.keys()]);
}
function showUndoReview(dialog, snapshot, scope, confirm) {
    const rows = [...snapshot.previous].map(([id, position]) => ({
        label: state.managed.find(device => device.enrollment.id === id)?.enrollment.label || id, position,
        reason: scope.skipped.find(item => item.id === id)?.reason,
    }));
    dialog.innerHTML = renderBatchUndoReview(snapshot.scope, rows, false, confirm ? 'Availability changed. Review the updated targets before restoring.' : '');
    dialog.querySelector('#batch-undo-heading')?.focus();
}
async function submitUndoReview(dialog, snapshot, scope) {
    dialog.close();
    batchUndo = null;
    snackbarQueue.dismissByKey(`batch-undo:${snapshot.id}`);
    const accepted = await submitBlindBatch(state, api, 'set_position', render, newIdempotencyKey, [...snapshot.previous.keys()].sort(), {
        roomId: snapshot.roomId, expectedReadyIds: scope.ready, positionsClosedPercent: Object.fromEntries(snapshot.previous),
    });
    if (accepted && state.batch?.id && blindBatchIsLocked(state.batch))
        pollBlindBatch(state.batch);
    else if (accepted)
        await refresh();
}
function closeBatchUndoReview() {
    document.querySelector('#batch-undo-dialog')?.close();
    undoReview = null;
}
export function createServiceWorkerUpdateHandler(reload, isSafeToReload = () => true) {
    let pendingWorker = null;
    let activationRequested = false;
    let reloadIsPending = false;
    let reloadStarted = false;
    const tryReload = () => {
        if (reloadStarted) {
            reloadIsPending = false;
            return;
        }
        if (!reloadIsPending || !isSafeToReload())
            return;
        reloadIsPending = false;
        reloadStarted = true;
        reload();
    };
    const handler = {
        requestActivation(worker) {
            if (!worker)
                return;
            if (!isSafeToReload()) {
                pendingWorker = worker;
                return;
            }
            pendingWorker = null;
            activationRequested = true;
            worker.postMessage({ type: 'SKIP_WAITING' });
        },
        onControllerChange() {
            if (!activationRequested)
                return;
            activationRequested = false;
            reloadIsPending = true;
            tryReload();
        },
        onUpdateActivated() { reloadIsPending = true; tryReload(); },
        onSafeStateChange() {
            if (pendingWorker && isSafeToReload()) {
                const worker = pendingWorker;
                pendingWorker = null;
                activationRequested = true;
                worker.postMessage({ type: 'SKIP_WAITING' });
            }
            tryReload();
        },
        get activationPending() { return pendingWorker !== null || activationRequested; },
        get reloadPending() { return reloadIsPending; },
    };
    return handler;
}
serviceWorkerUpdateHandler = createServiceWorkerUpdateHandler(() => globalThis.location.reload(), serviceWorkerUpdateSafe);
async function activateWaitingWorker() {
    const registration = await navigator.serviceWorker?.getRegistration('/');
    serviceWorkerUpdateHandler?.requestActivation(registration?.waiting);
    render();
}
async function registerServiceWorker() {
    if (!window.isSecureContext || !('serviceWorker' in navigator)) {
        refreshPwaStatus();
        return;
    }
    const updateHandler = serviceWorkerUpdateHandler;
    if (!updateHandler)
        return;
    try {
        const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        pwaRegistration = registration.active || registration.waiting ? 'ready' : 'registering';
        refreshPwaStatus();
        const announce = () => { serviceWorkerUpdateAvailable = true; render(); };
        if (registration.waiting && navigator.serviceWorker.controller)
            announce();
        const watchWorker = () => {
            const worker = registration.installing;
            if (!worker)
                return;
            const changed = () => {
                if (worker.state === 'installed' || worker.state === 'activated') {
                    pwaRegistration = 'ready';
                    pwaUpdateFailed = false;
                    refreshPwaStatus();
                    if (worker.state === 'installed' && navigator.serviceWorker.controller)
                        announce();
                }
                else if (worker.state === 'redundant') {
                    if (registration.active)
                        pwaUpdateFailed = true;
                    else
                        pwaRegistration = 'failed';
                    refreshPwaStatus();
                }
            };
            worker.addEventListener('statechange', changed);
            changed();
        };
        if (!watchedRegistrations.has(registration)) {
            watchedRegistrations.add(registration);
            registration.addEventListener('updatefound', watchWorker);
            watchWorker();
        }
        if (workerListenersInstalled)
            return;
        workerListenersInstalled = true;
        navigator.serviceWorker.addEventListener('controllerchange', updateHandler.onControllerChange);
        navigator.serviceWorker.addEventListener('message', event => {
            if (event.data?.type !== 'SHELL_UPDATED')
                return;
            serviceWorkerUpdateAvailable = false;
            serviceWorkerUpdateHandler?.onUpdateActivated();
            render();
        });
        let submitGesturePending = false;
        const updateSafetyChanged = () => {
            if (submitGesturePending)
                return;
            serviceWorkerUpdateHandler?.onSafeStateChange();
            if (serviceWorkerUpdateAvailable || serviceWorkerUpdateHandler?.activationPending || serviceWorkerUpdateHandler?.reloadPending)
                render();
        };
        const isSubmitControl = (target) => target instanceof Element && target.closest('button[type="submit"],input[type="submit"]') !== null;
        app?.addEventListener('pointerdown', event => { if (isSubmitControl(event.target))
            submitGesturePending = true; });
        app?.addEventListener('click', event => {
            if (!submitGesturePending || !isSubmitControl(event.target))
                return;
            setTimeout(() => { submitGesturePending = false; updateSafetyChanged(); }, 0);
        });
        app?.addEventListener('submit', () => {
            submitGesturePending = false;
            setTimeout(updateSafetyChanged, 0);
        });
        app?.addEventListener('pointercancel', () => {
            if (!submitGesturePending)
                return;
            submitGesturePending = false;
            setTimeout(updateSafetyChanged, 0);
        });
        app?.addEventListener('focusout', event => {
            if (isSubmitControl(event.relatedTarget))
                submitGesturePending = true;
            else if (isSubmitControl(event.target))
                submitGesturePending = false;
            if (!submitGesturePending)
                setTimeout(updateSafetyChanged, 0);
        });
        app?.addEventListener('change', updateSafetyChanged);
    }
    catch {
        pwaRegistration = 'failed';
        refreshPwaStatus();
    }
}
async function installSomaris() {
    const prompt = installPrompt;
    if (!prompt || connectionIsBlocked(state.serviceError, navigator.onLine))
        return;
    installPrompt = null;
    try {
        await prompt.prompt();
        await prompt.userChoice;
    }
    catch {
        snackbarQueue.push({ message: 'Installation could not be started. Use the browser install menu if available.', tone: 'warning' });
    }
    refreshPwaStatus();
}
async function retryPwaSetup() {
    await registerServiceWorker();
    if (pwaRegistration !== 'ready')
        return;
    try {
        await (await navigator.serviceWorker.getRegistration('/'))?.update();
        pwaUpdateFailed = false;
    }
    catch {
        pwaUpdateFailed = true;
    }
    refreshPwaStatus();
}
function reconcileCommandFeedback() {
    // Use the keyed renderer so every command-dependent card field stays in sync.
    // reconcileMarkup preserves focused controls and an active position gesture.
    render();
}
function notifyCommandResult(id, command) {
    const [message] = commandMessage(command);
    const target = state.managed.find(device => device.enrollment.id === id);
    const label = target?.enrollment.label;
    const tone = command.status === 'write_acknowledged' ? 'success' : ['connection_failed', 'expired'].includes(command.status) ? 'error' : 'warning';
    const feedback = positionFeedback.get(id);
    if (command.action === 'set_position' && feedback) {
        if (command.status === 'write_acknowledged') {
            snackbarQueue.updateByKey(feedback.key, { message: 'Command acknowledged. Waiting for position feedback…', tone: 'info', duration: 0 });
        }
        else {
            snackbarQueue.updateByKey(feedback.key, { message: label ? `${label}: ${message}` : message, tone, duration: 10000, action: ['outcome_unknown', 'write_failed'].includes(command.status) ? { label: 'Refresh position', action: 'refresh' } : null });
            positionFeedback.delete(id);
        }
        return;
    }
    const notification = { key: `command:${command.id || id}:${command.status}`, message: label ? `${label}: ${message}` : message, tone };
    if (['outcome_unknown', 'write_failed'].includes(command.status))
        notification.action = { label: 'Refresh position', action: 'refresh' };
    snackbarQueue.push(notification);
}
function updatePositionFeedback() {
    for (const [id, feedback] of positionFeedback) {
        const device = state.managed.find(item => item.enrollment.id === id);
        const observedAt = Date.parse(device?.position_observed_at || '');
        if (!device || device.position_freshness !== 'fresh' || !Number.isFinite(observedAt) || observedAt < feedback.acceptedAt)
            continue;
        if (device.position?.current_closed_percent !== feedback.targetClosedPercent)
            continue;
        snackbarQueue.updateByKey(feedback.key, { message: `${feedback.label} reports ${feedback.openPercent}% open. Observed ${new Date(observedAt).toLocaleTimeString()}.`, tone: 'success', duration: 10000 });
        if (positionUndo?.id === id)
            positionUndo.expires = Date.now() + 10000;
        positionFeedback.delete(id);
    }
}
export function buildCommandRequestBody(device, action, positionClosedPercent, motorSpeedPercent) {
    const expectedLabel = device.enrollment.label;
    if (typeof expectedLabel !== 'string' || !expectedLabel.trim() || expectedLabel.length > 64)
        throw new Error('Refresh the device list before sending a command.');
    const body = { action, expected_label: expectedLabel };
    if (action === 'set_position')
        body.position_closed_percent = positionClosedPercent;
    if (action === 'set_motor_speed')
        body.motor_speed_percent = motorSpeedPercent;
    return body;
}
async function sendCommand(id, action, positionClosedPercent, motorSpeedPercent) {
    const target = state.managed.find(device => device.enrollment.id === id);
    if (!target?.enrollment.label) {
        snackbarQueue.push({ key: `command-target:${id}`, message: 'Refresh the blind list before sending a command.', tone: 'warning' });
        render();
        return;
    }
    const policy = controlPolicyFor(target, state);
    if (!blindCommandAllowed(policy, action, target.capabilities?.set_position === true, state.busy.has(id)))
        return;
    const previousTarget = target.position?.target_closed_percent ?? target.position?.current_closed_percent;
    const requestStartedAt = Date.now();
    const activeAction = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.action : null;
    const activeCard = document.activeElement instanceof HTMLElement ? document.activeElement.closest('[data-device-card]') : null;
    if (activeAction && activeCard?.dataset.deviceCard === id)
        pendingCommandFocus.set(id, activeAction);
    invalidateUndoFor(id);
    const token = Symbol();
    state.busy.add(id);
    state.tokens[id] = token;
    state.commands[id] = { action, status: 'queued' };
    render();
    try {
        const key = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const body = buildCommandRequestBody(target, action, positionClosedPercent, motorSpeedPercent);
        const command = await api(`/api/control/v1/devices/${encodeURIComponent(id)}/commands`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(body) });
        if (!command.id)
            throw new Error('The service returned a command without an ID.');
        if (state.tokens[id] !== token)
            return;
        state.commands[id] = command;
        if (action === 'set_position' && typeof positionClosedPercent === 'number') {
            const openPercent = openPercentFromClosedPercent(positionClosedPercent);
            const key = `position-feedback:${id}`;
            const acceptedAt = Date.parse(command.accepted_at || '') || requestStartedAt;
            positionFeedback.set(id, { key, targetClosedPercent: positionClosedPercent, openPercent, label: target.enrollment.label, acceptedAt });
            const canUndo = typeof previousTarget === 'number' && Number.isInteger(previousTarget) && previousTarget >= 0 && previousTarget <= 100;
            const expires = Date.now() + 10000;
            if (canUndo)
                positionUndo = { id, previous: previousTarget, commandToken: token, expires };
            snackbarQueue.push({ key, message: positionCommandMessage(openPercent), tone: 'info', duration: 0, action: canUndo ? { label: `Undo position for ${target.enrollment.label}`, action: `undo-position:${encodeURIComponent(id)}:${previousTarget}`, icon: 'undo' } : null });
            updatePositionFeedback();
        }
        render();
        pollCommand(id, command.id, token);
    }
    catch (error) {
        if (state.tokens[id] !== token)
            return;
        state.commands[id] = { status: 'outcome_unknown', accepted_at: new Date(requestStartedAt).toISOString() };
        state.reconciliationRequired.add(id);
        state.busy.add(id);
        positionUndo = null;
        snackbarQueue.push({ key: `command-request:${id}`, message: `Command request failed: ${errorMessage(error)}. Its outcome may be unknown; check telemetry before trying again.`, tone: 'warning', action: { label: 'Refresh position', action: 'refresh', icon: 'refresh' } });
        render();
        void refreshCommandTelemetry(state, api, id).then(result => {
            if (state.tokens[id] !== token)
                return;
            if (result.positionFresh) {
                state.reconciliationRequired.delete(id);
                state.busy.delete(id);
            }
            reconcileCommandFeedback();
            restorePendingCommandFocus(id);
        }).catch(() => { });
    }
}
function restorePendingCommandFocus(id) {
    const action = pendingCommandFocus.get(id);
    if (!action || !app)
        return;
    pendingCommandFocus.delete(id);
    if (document.activeElement !== document.body && document.activeElement !== app)
        return;
    const card = [...app.querySelectorAll('[data-device-card]')].find(element => element.dataset.deviceCard === id);
    if (!card)
        return;
    const preferred = [...card.querySelectorAll('[data-action]')].find(element => element.dataset.action === action);
    if (preferred && !preferred.disabled) {
        preferred.focus({ preventScroll: true });
        return;
    }
    const stop = [...card.querySelectorAll('[data-action]')].find(element => element.dataset.action === `command:stop:${id}`);
    stop?.focus({ preventScroll: true });
}
async function pollCommand(id, commandId, token) {
    let command;
    try {
        command = await requestRead(api, `/api/control/v1/commands/${encodeURIComponent(commandId)}`);
    }
    catch (error) {
        let updates = 0;
        await handleCommandPollFailure(state, id, token, error, () => refreshCommandTelemetry(state, api, id), () => {
            render();
            updates++;
            if (updates > 1)
                restorePendingCommandFocus(id);
        });
        return;
    }
    if (state.tokens[id] !== token)
        return;
    state.commands[id] = command;
    if (!terminal.has(command.status)) {
        reconcileCommandFeedback();
        setTimeout(() => pollCommand(id, commandId, token), 1500);
        return;
    }
    if (['outcome_unknown', 'write_failed'].includes(command.status))
        state.reconciliationRequired.add(id);
    if (!state.reconciliationRequired.has(id))
        state.busy.delete(id);
    notifyCommandResult(id, command);
    reconcileCommandFeedback();
    restorePendingCommandFocus(id);
    void refresh(true).catch(() => { });
}
function pollBlindBatch(batch) {
    setTimeout(async () => {
        if (state.batch !== batch || !batch.id || !blindBatchIsLocked(batch))
            return;
        const updated = await checkBlindBatch(state, api, render);
        if (!updated || state.batch !== batch)
            return;
        if (!blindBatchIsLocked(batch)) {
            completeBatchUndo(batch);
            await refresh();
            return;
        }
        pollBlindBatch(batch);
    }, 1500);
}
async function startBlindBatch(preview) {
    if (batchUndo)
        snackbarQueue.dismissByKey(`batch-undo:${batchUndo.id}`);
    closeBatchUndoReview();
    batchUndo = { id: 'pending', previous: captureBatchUndoTargets(preview), expires: Date.now() + 120000, scope: preview.roomName || 'all blinds', roomId: preview.roomId };
    const accepted = await submitBlindBatch(state, api, preview.action, render, newIdempotencyKey, preview.targetIds, { roomId: preview.roomId, expectedReadyIds: preview.expectedReadyIds });
    if (!accepted) {
        await recoverRejectedBatchStart(preview);
        return;
    }
    const batch = state.batch;
    if (batch?.id && blindBatchIsLocked(batch))
        pollBlindBatch(batch);
    else {
        if (batch)
            completeBatchUndo(batch);
        await refresh();
    }
}
function captureBatchUndoTargets(preview) {
    const selected = new Set(preview.expectedReadyIds);
    const previous = new Map();
    for (const device of state.managed) {
        if (!selected.has(device.enrollment.id))
            continue;
        const position = batchUndoPosition(device);
        if (position !== null)
            previous.set(device.enrollment.id, position);
    }
    return previous;
}
function batchUndoPosition(device) {
    if (device.availability !== 'ready' || device.calibration_mode_active === true || device.capabilities?.set_position !== true || device.position_freshness !== 'fresh')
        return null;
    const position = device.position?.target_closed_percent ?? device.position?.current_closed_percent;
    return isValidBatchUndoPosition(position) ? position : null;
}
function isValidBatchUndoPosition(position) {
    return typeof position === 'number' && Number.isInteger(position) && position >= 0 && position <= 100;
}
async function recoverRejectedBatchStart(preview) {
    if (state.batch?.errorCode === 'batch_scope_changed') {
        state.batch = null;
        batchUndo = null;
        await refreshService(state, api);
        if (state.serviceError)
            return;
        await openBatchPreview(preview.action, preview.roomId, preview.roomName, 'Blind membership or readiness changed. Review the updated batch before confirming.');
    }
    else if (state.batch?.status === 'rejected')
        await refresh();
}
async function retryBlindBatchCheck() {
    const batch = state.batch;
    if (!batch)
        return;
    const updated = await checkBlindBatch(state, api, render);
    if (!updated || state.batch !== batch)
        return;
    if (blindBatchIsLocked(batch) && batch.id)
        pollBlindBatch(batch);
    else if (!blindBatchIsLocked(batch)) {
        completeBatchUndo(batch);
        await refresh();
    }
}
function completeBatchUndo(batch) {
    if (!['completed', 'partial'].includes(batch.status) || !batchUndo?.previous.size)
        return;
    const result = batch.data || batch;
    const acknowledged = new Set((result.targets || []).filter(target => target.status === 'write_acknowledged').map(target => target.managed_device_id).filter((id) => typeof id === 'string'));
    const previous = new Map([...batchUndo.previous].filter(([id]) => acknowledged.has(id)));
    if (!previous.size)
        return;
    const expires = Date.now() + 120000;
    batchUndo = { ...batchUndo, id: batch.id || 'last', previous, expires };
    state.notify({ key: `batch-undo:${batchUndo.id}`, message: `${batch.action === 'open' ? 'Open' : 'Close'} commands for ${batchUndo.scope} were acknowledged. Movement may continue. Review previous targets?`, tone: 'success', duration: 120000, action: { label: `Review ${batchUndo.scope} targets`, action: 'undo-batch', icon: 'undo' } });
}
async function simulatorReset(id) { try {
    await api(`/api/dev/simulators/${encodeURIComponent(id)}/reset`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ position_closed_percent: 100 }) });
    await refresh();
    snackbarQueue.push({ message: 'Simulator reset.', tone: 'success' });
}
catch (error) {
    snackbarQueue.push({ message: `Simulator reset failed: ${errorMessage(error)}`, tone: 'error' });
    render();
} }
async function confirmEnrollmentRemoval(id) {
    if (state.removingEnrollmentId === id)
        return;
    const removal = removeEnrolledBlind(state, api, () => refreshService(state, api), id);
    render();
    if (await removal) {
        clearPanelRefreshForDevice(id);
        location.hash = 'home';
        return;
    }
    render();
}
function clearPanelRefreshForDevice(id) {
    panelRefreshFeedback.delete(id);
    panelRefreshRequestTokens.delete(id);
}
function closestHtmlElement(target, selector) {
    return target instanceof Element ? target.closest(selector) : null;
}
function containsRelatedTarget(element, target) {
    return target instanceof Node && element.contains(target);
}
export function parseActionValue(value) {
    const [action = '', argument = '', id = ''] = value?.split(':') ?? [];
    return [action, argument, id];
}
function isBlindAction(action) {
    return action !== undefined && [
        'open', 'close', 'stop', 'toggle', 'set_position', 'set_motor_speed',
        'calibration_start', 'calibration_nudge_open', 'calibration_set_open_limit',
        'calibration_nudge_closed', 'calibration_set_closed_limit', 'calibration_stop',
    ].includes(action);
}
export function dispatchBlindCommand(action, encodedId, send = sendCommand) {
    if (!encodedId || !isBlindAction(action))
        return false;
    void send(decodeURIComponent(encodedId), action);
    return true;
}
function changeDisplayMode(preference, applyDisplayMode, focusTargetId = 'layout-mode-toggle') {
    if (!displayModes.has(preference))
        return;
    displayPreference = preference;
    try {
        globalThis.localStorage?.setItem('somaris-display-mode', displayPreference);
    }
    catch { /* The current selection still applies until the page reloads. */ }
    applyDisplayMode();
    render();
    document.getElementById(focusTargetId)?.focus({ preventScroll: true });
}
function changeTheme(preference, focusTargetId = 'theme-preference') {
    if (!isThemePreference(preference))
        return;
    themePreference = preference;
    try {
        globalThis.localStorage?.setItem('somaris-theme', themePreference);
    }
    catch { /* Current selection still applies for this page. */ }
    render();
    document.getElementById(focusTargetId)?.focus({ preventScroll: true });
}
function handleBatchClick(argument) {
    if (argument === 'check')
        void retryBlindBatchCheck();
    else if (argument === 'open' || argument === 'close') {
        if (!state.busy.size && !blindBatchIsLocked(state.batch)) {
            void openBatchPreview(argument);
        }
    }
    return true;
}
function handleRoomBatchClick(action, encodedRoomId) {
    if (!['open', 'close'].includes(action) || state.busy.size || blindBatchIsLocked(state.batch) || !roomCatalogIsAuthoritative(state) || !!state.serviceError || globalThis.navigator?.onLine === false)
        return true;
    const roomId = decodeURIComponent(encodedRoomId);
    const group = managedRoomGroups(state.managed, state.rooms).find(item => item.roomId === roomId);
    if (!group)
        return true;
    void openBatchPreview(action, roomId, group.room);
    return true;
}
async function fetchBatchPreview(action, roomId, roomName) {
    const result = await api('/api/control/v1/batches/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...(roomId ? { room_id: roomId } : {}) }) });
    if (result.action !== action || (result.room_id || undefined) !== roomId)
        throw new Error('The batch preview does not match the requested scope.');
    return batchScopeFromServer(result, roomName);
}
async function openBatchPreview(action, roomId, roomName, notice) {
    if (state.batch && ['rejected', 'failed'].includes(state.batch.status) && state.batch.roomId === roomId)
        state.batch = null;
    const pending = { action, roomId, roomName, targetIds: [], expectedReadyIds: [], readyTargets: [], excluded: [], checking: true };
    confirmingBatchAction = pending;
    render();
    app?.querySelector('[data-batch-heading]')?.focus({ preventScroll: true });
    try {
        const preview = await fetchBatchPreview(action, roomId, roomName);
        if (confirmingBatchAction !== pending)
            return;
        confirmingBatchAction = { ...preview, notice };
    }
    catch (error) {
        if (confirmingBatchAction !== pending)
            return;
        confirmingBatchAction = null;
        snackbarQueue.push({ message: `Could not check blind availability. ${errorMessage(error)}`, tone: 'error' });
    }
    render();
}
function cancelBatchPreview() {
    const previous = confirmingBatchAction;
    confirmingBatchAction = null;
    render();
    if (!previous)
        return;
    const action = previous.roomId ? `room-batch:${previous.action}:${encodeURIComponent(previous.roomId)}` : `batch:${previous.action}`;
    const trigger = app?.querySelector(`[data-action="${CSS.escape(action)}"]`);
    if (trigger && !trigger.disabled)
        trigger.focus({ preventScroll: true });
    else {
        const selector = previous.roomId ? `[data-room-batch-id="${CSS.escape(previous.roomId)}"]` : '[data-batch-scope-heading]';
        app?.querySelector(selector)?.focus({ preventScroll: true });
    }
}
async function confirmBatchScope(scopeKey) {
    const requested = confirmingBatchAction;
    if (!requested || requested.checking)
        return;
    if (decodeURIComponent(scopeKey) !== batchScopeKey(requested))
        return;
    await refreshService(state, api);
    if (confirmingBatchAction !== requested || !['home', 'rooms'].includes(page()))
        return;
    if (!batchScopeRefreshReady(requested))
        return;
    const current = await refreshBatchReview(requested);
    if (!current || !['home', 'rooms'].includes(page()))
        return;
    if (!acceptUpdatedBatchScope(requested, current))
        return;
    confirmingBatchAction = null;
    render();
    await startBlindBatch(current);
}
async function refreshBatchReview(requested) {
    const pending = { ...requested, checking: true };
    confirmingBatchAction = pending;
    render();
    try {
        const current = await fetchBatchPreview(requested.action, requested.roomId, requested.roomName);
        return confirmingBatchAction === pending ? current : null;
    }
    catch (error) {
        if (confirmingBatchAction === pending) {
            confirmingBatchAction = { ...requested, notice: `Could not refresh availability. ${errorMessage(error)}` };
            render();
        }
        return null;
    }
}
function acceptUpdatedBatchScope(requested, current) {
    if (requested.roomId && !current.targetIds.length) {
        confirmingBatchAction = null;
        snackbarQueue.push({ message: `${requested.roomName || 'Room'} is no longer available. The batch was cancelled; review the current rooms before starting again.`, tone: 'warning' });
        render();
        return false;
    }
    if (!sameBatchScope(requested, current)) {
        showChangedBatchScope(current);
        return false;
    }
    if (!current.expectedReadyIds.length) {
        confirmingBatchAction = current;
        render();
        return false;
    }
    return true;
}
function batchScopeRefreshReady(requested) {
    if (state.serviceError) {
        snackbarQueue.push({ message: 'Somaris could not refresh the batch scope. Reconnect and review the blinds before trying again.', tone: 'error' });
        render();
        return false;
    }
    if (requested.roomId && !roomCatalogIsAuthoritative(state)) {
        snackbarQueue.push({ message: 'The room catalog could not be refreshed. The batch was cancelled; retry after room data is available.', tone: 'error' });
        confirmingBatchAction = null;
        render();
        return false;
    }
    return true;
}
function batchScopeKey(scope) {
    return scope.roomId ? `room~${scope.roomId}` : 'global';
}
function showChangedBatchScope(scope) {
    confirmingBatchAction = { ...scope, notice: 'Blind membership or readiness changed. Review the updated batch before confirming.' };
    render();
}
function handlePositionClick(argument, id) {
    if (document.documentElement.dataset.displayMode === 'panel')
        return false;
    const position = Number(id);
    if (Number.isInteger(position) && position >= 0 && position <= 100) {
        dismissPositionCue();
        void sendCommand(argument, 'set_position', closedPercentFromOpenPercent(position));
    }
    return true;
}
function handleRemovalClick(action, deviceId) {
    if (action === 'remove') {
        state.confirmingRemovalId = deviceId;
        state.pendingRemovalFocusId = deviceId;
        render();
        return true;
    }
    if (action === 'remove-confirm') {
        void confirmEnrollmentRemoval(deviceId);
        return true;
    }
    if (action === 'remove-cancel' && state.removingEnrollmentId !== deviceId) {
        state.confirmingRemovalId = null;
        state.pendingRemovalFocusId = null;
        render();
    }
    return true;
}
function handleRoomRemovalClick(room, confirm) {
    const roomName = state.rooms.find(item => item.id === room)?.name || room;
    if (!confirm) {
        confirmingRoomRemoval = room;
        editingRoomName = null;
        editingRoomPresentationId = null;
        render();
        return;
    }
    void removeRoom(state, api, () => refreshService(state, api), room, roomName).then(removed => {
        if (removed)
            confirmingRoomRemoval = null;
        render();
    });
}
const clickActionHandlers = {
    'settings-health-check': key => { const check = document.getElementById(`setup-check-${key}`); check?.focus(); check?.scrollIntoView({ block: 'center' }); return true; },
    'refresh-command-history': id => { void loadCommandHistory(decodeURIComponent(id)); return true; },
    'copy-diagnostic': id => { void copyDiagnostic(id); return true; },
    'refresh-blind': id => { void refreshBlind(id); return true; },
    'snackbar-dismiss': (_argument, _id, deviceId) => { snackbarQueue.dismiss(deviceId); return true; },
    command: (argument, id) => dispatchBlindCommand(argument, id),
    batch: argument => handleBatchClick(argument),
    'room-batch': (argument, id) => handleRoomBatchClick(argument, id),
    'batch-scope-confirm': argument => { void confirmBatchScope(argument); return true; },
    'batch-open-confirm': () => {
        if (confirmingBatchAction?.action === 'open')
            void confirmBatchScope('global');
        return true;
    },
    'batch-close-confirm': () => {
        if (confirmingBatchAction?.action === 'close')
            void confirmBatchScope('global');
        return true;
    },
    'batch-action-cancel': () => { cancelBatchPreview(); return true; },
    position: (_argument, id, deviceId) => handlePositionClick(deviceId, id),
    'activity-toggle': () => { const expanded = activityCollapsedByUser ?? document.documentElement.dataset.displayMode !== 'mobile'; activityCollapsedByUser = !expanded; render(); return true; },
    'activity-filter': argument => { if (argument === 'all' || argument === 'movement' || argument === 'setup' || argument === 'simulator') {
        activityFilter = argument;
        render();
    } return true; },
    'more-managed': () => { visibleManagedCount += UI_PAGE_SIZE; render(); return true; },
    'more-nearby': () => { visibleNearbyCount += UI_PAGE_SIZE; render(); return true; },
    'enrollment-confirmation-dismiss': () => { recentEnrollmentConfirmation = null; render(); return true; },
    'demo-hint-dismiss': () => { hintDismissed = true; try {
        globalThis.localStorage?.setItem('somaris-demo-hint-dismissed', 'true');
    }
    catch { } render(); return true; },
    'undo-position': (_argument, id, deviceId) => { const position = Number(id); if (positionUndo && positionUndo.id === deviceId && positionUndo.expires > Date.now() && state.tokens[deviceId] === positionUndo.commandToken)
        void sendCommand(deviceId, 'set_position', position); return true; },
    'undo-batch': () => { void undoBatchTargets(); return true; },
    'batch-undo-cancel': () => { closeBatchUndoReview(); return true; },
    'batch-undo-recheck': () => { if (batchUndo)
        void refreshUndoReview(batchUndo); return true; },
    'batch-undo-confirm': () => { if (batchUndo)
        void refreshUndoReview(batchUndo, true); return true; },
    'dismiss-batch': () => { if (state.batch && ['rejected', 'failed'].includes(state.batch.status)) {
        state.batch = null;
        render();
    } return true; },
    'pwa-install': () => { void installSomaris(); return true; },
    'pwa-retry': () => { void retryPwaSetup(); return true; },
    'pwa-update': () => { void activateWaitingWorker(); return true; },
    details: argument => {
        if (!argument)
            return false;
        location.hash = `details/${encodeURIComponent(argument)}`;
        return true;
    },
    refresh: () => { void refresh(); return true; },
    'sim-reset': argument => {
        if (!argument)
            return false;
        void simulatorReset(argument);
        return true;
    },
    'demo-reset': () => {
        void resetDemo(state, api, options => refreshService(state, api, options), () => globalThis.confirm('Reset your demo? This restores all four blinds and clears this session’s activity.')).then(() => render());
        return true;
    },
    'admin-logout': () => { void logoutAdmin(); return true; },
    'settings-reset': () => { void resetServiceSettings(); return true; },
    'service-restart': () => { void restartService(); return true; },
    'settings-discard': () => { serviceSettingsDraft = null; persistServiceSettingsDraft(null); serviceSettingsSaveStatus = 'Draft discarded.'; render(true); return true; },
    'settings-health-refresh': () => { void refresh(true).finally(() => loadServerSettings(true)); return true; },
    'config-export': () => { void exportPortableConfig(); return true; },
    'config-preview': () => { void previewPortableConfig(); return true; },
    'config-import': () => { void applyPortableConfig(); return true; },
    'config-sync-enable': () => { void enableConfigSync(); return true; },
    'config-sync-pause': () => { void pauseConfigSync(); return true; },
    'config-sync-check': () => { void checkConfigSyncNow(); return true; },
    remove: (_argument, _id, deviceId) => handleRemovalClick('remove', deviceId),
    'remove-confirm': (_argument, _id, deviceId) => handleRemovalClick('remove-confirm', deviceId),
    'remove-cancel': (_argument, _id, deviceId) => handleRemovalClick('remove-cancel', deviceId),
    'room-rename': (_argument, _id, room) => {
        editingRoomName = room;
        editingRoomPresentationId = null;
        confirmingRoomRemoval = null;
        creatingRoom = false;
        render();
        app?.querySelector('[data-room-name-input]')?.focus();
        return true;
    },
    'room-create': () => {
        editingRoomName = null;
        editingRoomPresentationId = null;
        confirmingRoomRemoval = null;
        creatingRoom = true;
        render();
        app?.querySelector('[data-room-create-name]')?.focus();
        return true;
    },
    'room-create-cancel': () => { creatingRoom = false; render(); return true; },
    'room-edit-cancel': () => { editingRoomName = null; render(); return true; },
    'room-appearance': (_argument, _id, room) => {
        editingRoomName = null;
        editingRoomPresentationId = room;
        confirmingRoomRemoval = null;
        creatingRoom = false;
        render();
        app?.querySelector('[data-room-presentation] input[type="radio"]:checked')?.focus();
        return true;
    },
    'room-appearance-cancel': () => { editingRoomPresentationId = null; render(); return true; },
    'room-remove': (_argument, _id, room) => { handleRoomRemovalClick(room, false); return true; },
    'room-remove-confirm': (_argument, _id, room) => { handleRoomRemovalClick(room, true); return true; },
    'room-remove-cancel': () => { confirmingRoomRemoval = null; render(); return true; },
};
function dispatchClickAction(action, argument, id, applyDisplayMode) {
    const deviceId = argument ? decodeURIComponent(argument) : '';
    const handler = clickActionHandlers[action];
    if (!handler || !handler(argument, id, deviceId, applyDisplayMode))
        location.hash = action;
}
async function saveSimulatorSettings(form) {
    const id = form.dataset.simulator;
    if (!id)
        return;
    const travelRate = simulatorIntegerInput(form, 'travel_rate_percent_per_second', 1, 10);
    const batteryEstimate = simulatorIntegerInput(form, 'battery_percent_estimate', 0, 100);
    if (travelRate === null || batteryEstimate === null)
        return;
    const formValues = Object.fromEntries(new FormData(form).entries());
    const values = {
        ...formValues,
        travel_rate_percent_per_second: travelRate,
        battery_percent_estimate: batteryEstimate,
    };
    try {
        await api(`/api/dev/simulators/${encodeURIComponent(id)}/scenario`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values) });
        await refresh();
        const picker = app?.querySelector('[data-simulator-picker]');
        if (picker && state.simulators?.some(simulator => simulator.id === id)) {
            picker.value = id;
            syncSimulatorPicker(picker);
        }
        snackbarQueue.push({ message: 'Simulator settings saved.', tone: 'success' });
    }
    catch (error) {
        snackbarQueue.push({ message: `Simulator settings could not be saved: ${errorMessage(error)}`, tone: 'error' });
        render();
    }
}
function simulatorIntegerInput(form, name, minimum, maximum) {
    const input = form.elements.namedItem(name);
    if (!(input instanceof HTMLInputElement))
        return null;
    const raw = input.value.trim();
    const value = Number(raw);
    let message = '';
    if (!raw)
        message = 'Enter a value.';
    else if (!Number.isFinite(value) || !Number.isInteger(value))
        message = 'Enter a whole number.';
    else if (value < minimum || value > maximum)
        message = `Enter a value from ${minimum} to ${maximum}.`;
    input.setCustomValidity(message);
    if (message) {
        input.reportValidity();
        input.focus();
        return null;
    }
    return value;
}
function clearSimulatorIntegerValidity(target) {
    if (target instanceof HTMLInputElement && target.matches('[data-simulator-integer]'))
        target.setCustomValidity('');
}
function submitMotorSpeed(form) {
    const id = form.dataset.motorSpeed;
    if (!id)
        return;
    const speed = Number(new FormData(form).get('motor_speed_percent'));
    if (Number.isInteger(speed) && speed >= 0 && speed <= 100)
        void sendCommand(id, 'set_motor_speed', undefined, speed);
}
async function submitEnrollmentForm(form) {
    const button = form.querySelector('button');
    const id = form.dataset.enroll;
    const input = form.querySelector('[data-display-name]');
    const labelValue = new FormData(form).get('label');
    const label = typeof labelValue === 'string' ? labelValue.trim() : '';
    const validation = validateDisplayName(label);
    const error = input?.parentElement?.querySelector('.field-error');
    if (validation) {
        input?.setAttribute('aria-invalid', 'true');
        if (error) {
            error.textContent = validation;
            error.hidden = false;
        }
        input?.focus();
        return;
    }
    const roomValue = roomValueFromForm(form);
    showRoomValueError(form, roomValue.error);
    if (roomValue.error) {
        const input = form.querySelector('[data-room-custom-input]');
        const select = form.querySelector('[data-room-choice]');
        (select?.value === 'custom' ? input : select)?.focus();
        return;
    }
    input?.setAttribute('aria-invalid', 'false');
    if (error) {
        error.textContent = '';
        error.hidden = true;
    }
    if (!id || !label)
        return;
    if (button) {
        button.disabled = true;
        button.innerHTML = renderIcon('spinner');
        button.setAttribute('aria-label', `Adding ${label}`);
        button.title = `Adding ${label}`;
    }
    const added = await enrollBlind(state, api, () => refreshService(state, api), id, label, roomValue.room);
    if (added) {
        const observation = state.observations.find(item => item.id === id);
        const enrolled = state.managed.find(item => item.enrollment.label === label && (!observation || (item.enrollment.logical_id === observation.logical_id && !!item.enrollment.is_simulated === !!observation.is_simulated)));
        recentEnrollmentConfirmation = enrolled ? { id: enrolled.enrollment.id, label, room: roomValue.room } : null;
        location.hash = 'home';
    }
    render();
}
async function submitLanEnrollmentForm(form) {
    const driverValue = form.querySelector('[data-lan-driver]')?.value || '';
    const driver = SHELLY_LAN_DRIVERS.find(option => option.id === driverValue);
    const baseUrlInput = form.querySelector('[data-lan-base-url]');
    const componentInput = form.querySelector('[data-lan-component-id]');
    const labelInput = form.querySelector('[data-display-name]');
    if (!driver || !baseUrlInput || !componentInput || !labelInput)
        return;
    const values = new FormData(form);
    const label = String(values.get('label') || '').trim();
    const labelError = form.querySelector('[data-lan-label-error]');
    const labelValidation = validateDisplayName(label);
    updateFieldError(labelInput, labelError, labelValidation);
    if (labelValidation) {
        labelInput.focus();
        return;
    }
    const parsedOrigin = parseShellyOrigin(baseUrlInput.value);
    const baseUrlError = form.querySelector('[data-lan-base-url-error]');
    updateFieldError(baseUrlInput, baseUrlError, parsedOrigin.error || '');
    if (parsedOrigin.error || !parsedOrigin.origin) {
        baseUrlInput.focus();
        return;
    }
    const componentValidation = validateShellyComponentId(driver.id, componentInput.value);
    const componentError = form.querySelector('[data-lan-component-id-error]');
    updateFieldError(componentInput, componentError, componentValidation);
    if (componentValidation) {
        componentInput.focus();
        return;
    }
    const roomValue = roomValueFromForm(form);
    showRoomValueError(form, roomValue.error);
    if (roomValue.error) {
        const input = form.querySelector('[data-room-custom-input]');
        const select = form.querySelector('[data-room-choice]');
        (select?.value === 'custom' ? input : select)?.focus();
        return;
    }
    const button = form.querySelector('button[type="submit"]');
    if (button) {
        button.disabled = true;
        button.innerHTML = renderIcon('spinner');
        button.setAttribute('aria-label', `Adding ${label}`);
        button.title = `Adding ${label}`;
    }
    const added = await enrollLanBlind(state, api, () => refreshService(state, api), driver.id, { base_url: parsedOrigin.origin, component_id: Number(componentInput.value) }, label, roomValue.room);
    if (added) {
        const enrolled = state.managed.find(item => item.enrollment.label === label && (item.enrollment.room || null) === roomValue.room);
        recentEnrollmentConfirmation = enrolled ? { id: enrolled.enrollment.id, label, room: roomValue.room } : null;
        location.hash = 'home';
    }
    render();
}
function roomValueFromForm(form) {
    const data = new FormData(form);
    const choice = String(data.get('room_choice') || 'unassigned');
    const custom = String(data.get('room_custom') || '');
    if (choice === 'unassigned')
        return { room: null, error: '' };
    const room = roomFromChoice(choice, custom);
    if (room === null)
        return { room: null, error: 'Choose a room or Unassigned.' };
    return { room: room.trim(), error: validateRoomName(room) };
}
function showRoomValueError(form, message) {
    const input = form.querySelector('[data-room-custom-input]');
    const error = form.querySelector('[data-room-error]');
    const customSelected = form.querySelector('[data-room-choice]')?.value === 'custom';
    input?.setAttribute('aria-invalid', String(customSelected && !!message));
    if (error) {
        error.textContent = message;
        error.hidden = !message;
    }
}
export function updateFieldError(input, error, message) {
    if (error) {
        error.textContent = message;
        error.hidden = !message;
    }
    if (!input)
        return;
    input.setAttribute('aria-invalid', String(!!message));
    const errorId = error?.id || input.getAttribute('data-error');
    if (!errorId)
        return;
    const describedBy = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== errorId);
    if (message)
        describedBy.push(errorId);
    if (describedBy.length)
        input.setAttribute('aria-describedby', describedBy.join(' '));
    else
        input.removeAttribute('aria-describedby');
}
async function submitRoomAssignmentForm(form) {
    const encodedId = form.dataset.roomAssignment;
    if (!encodedId)
        return;
    const selected = roomValueFromForm(form);
    showRoomValueError(form, selected.error);
    if (selected.error) {
        const input = form.querySelector('[data-room-custom-input]');
        const select = form.querySelector('[data-room-choice]');
        (select?.value === 'custom' ? input : select)?.focus();
        return;
    }
    const button = form.querySelector('button[type="submit"]');
    if (button)
        button.disabled = true;
    await updateBlindRoom(state, api, () => refreshService(state, api), decodeURIComponent(encodedId), selected.room);
    render();
}
async function submitRoomCreateForm(form) {
    const nameInput = form.querySelector('[data-room-create-name]');
    const nameError = form.querySelector('[data-room-create-error]');
    const roomName = nameInput?.value.trim() || '';
    const roomError = validateNewRoomName(roomName, roomNamesFromDevices(state.managed, state.rooms));
    updateFieldError(nameInput || null, nameError, roomError);
    if (roomError) {
        nameInput?.focus();
        return;
    }
    const button = form.querySelector('button[type="submit"]');
    if (button)
        button.disabled = true;
    const created = await createRoom(state, api, () => refreshService(state, api), roomName);
    if (created) {
        creatingRoom = false;
        selectedMobileRoomName = roomName;
    }
    render();
}
async function submitRoomRenameForm(form) {
    const encodedRoom = form.dataset.roomRename;
    const input = form.querySelector('[data-room-name-input]');
    const name = input?.value.trim() || '';
    const validation = validateRoomName(name);
    const error = form.querySelector('[data-room-name-error]');
    updateFieldError(input || null, error, validation);
    if (validation) {
        input?.focus();
        return;
    }
    const button = form.querySelector('button[type="submit"]');
    if (button)
        button.disabled = true;
    const roomId = decodeURIComponent(encodedRoom || '');
    const currentName = state.rooms.find(room => room.id === roomId)?.name || roomId;
    const renamed = await renameRoom(state, api, () => refreshService(state, api), roomId, name, currentName);
    if (renamed)
        editingRoomName = null;
    render();
}
function roomPresentationFromForm(form) {
    const values = new FormData(form);
    const displayOrder = readRoomDisplayOrder(values.get('display_order'));
    if (displayOrder === undefined) {
        notifyTarget(state, { message: 'Display order must be a whole number from 0 to 65535.', tone: 'error' });
        return null;
    }
    return {
        display_order: displayOrder,
        icon: String(values.get('icon') || '') || null,
        color: String(values.get('color') || '') || null,
    };
}
function readRoomDisplayOrder(value) {
    const text = String(value || '').trim();
    if (!text)
        return null;
    const number = Number(text);
    return Number.isInteger(number) && number >= 0 && number <= 65535 ? number : undefined;
}
async function submitRoomPresentationForm(form) {
    const encodedRoom = form.dataset.roomPresentation;
    if (!encodedRoom)
        return;
    const presentation = roomPresentationFromForm(form);
    if (!presentation)
        return;
    const button = form.querySelector('button[type="submit"]');
    if (button)
        button.disabled = true;
    const roomId = decodeURIComponent(encodedRoom);
    const roomName = state.rooms.find(room => room.id === roomId)?.name || roomId;
    const updated = await updateRoomPresentation(state, api, () => refreshService(state, api), roomId, presentation, roomName);
    if (updated)
        editingRoomPresentationId = null;
    render();
}
function handleRoomPresentationFormSubmit(event) {
    const form = event.target instanceof HTMLFormElement ? event.target : null;
    if (!form?.matches('[data-room-presentation]'))
        return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void submitRoomPresentationForm(form);
}
async function handleFormSubmit(event) {
    const form = event.target instanceof HTMLFormElement ? event.target : null;
    if (!form)
        return;
    if (form.matches('[data-admin-setup]')) {
        event.preventDefault();
        await submitAdminSetup(form);
        return;
    }
    if (form.matches('[data-admin-login]')) {
        event.preventDefault();
        await submitAdminLogin(form);
        return;
    }
    if (form.matches('[data-admin-change-passphrase]')) {
        event.preventDefault();
        await submitAdminPassphraseChange(form);
        return;
    }
    if (form.matches('[data-service-settings]')) {
        event.preventDefault();
        await submitServiceSettings(form);
        return;
    }
    if (form.matches('[data-simulator]')) {
        event.preventDefault();
        await saveSimulatorSettings(form);
        return;
    }
    if (form.matches('[data-motor-speed]')) {
        event.preventDefault();
        submitMotorSpeed(form);
        return;
    }
    if (form.matches('[data-room-assignment]')) {
        event.preventDefault();
        await submitRoomAssignmentForm(form);
        return;
    }
    if (form.matches('[data-room-create]')) {
        event.preventDefault();
        await submitRoomCreateForm(form);
        return;
    }
    if (form.matches('[data-room-rename]')) {
        event.preventDefault();
        await submitRoomRenameForm(form);
        return;
    }
    if (form.matches('[data-enroll-lan]')) {
        event.preventDefault();
        await submitLanEnrollmentForm(form);
        return;
    }
    if (!form.matches('[data-enroll]'))
        return;
    event.preventDefault();
    await submitEnrollmentForm(form);
}
function settingsFailure(body, status) {
    const value = isRecord(body) && isRecord(body.error) ? body.error : {};
    const error = new Error(String(value.message ?? `Request failed (${status})`));
    error.status = status;
    if (typeof value.code === 'string')
        error.code = value.code;
    return error;
}
async function configSyncRequest(path, options = {}) {
    const { response, body } = await trackedFetchResponse(path, { cache: 'no-store', credentials: 'same-origin', ...options });
    if (!response.ok)
        throw settingsFailure(body, response.status);
    if (!isRecord(body) || !isRecord(body.data))
        throw new Error('The configuration sync service returned invalid data.');
    return { data: body.data, etag: response.headers.get('ETag') };
}
function readConfigSyncDraft(form) {
    const source = form.querySelector('[data-config-sync-source]')?.value || '';
    configSyncManagement.setDraft(source);
}
function handleConfigSyncFormSubmit(event) {
    const form = event.target instanceof HTMLFormElement ? event.target : null;
    if (!form?.matches('[data-config-sync-preview]'))
        return;
    event.preventDefault();
    readConfigSyncDraft(form);
    void previewConfigSync();
}
function handleConfigSyncInputChange(target) {
    const configSyncInput = closestHtmlElement(target, '[data-config-sync-source]');
    const configSyncForm = configSyncInput?.closest('[data-config-sync-preview]');
    if (!configSyncForm)
        return false;
    readConfigSyncDraft(configSyncForm);
    render();
    return true;
}
async function loadConfigSyncStatus(force = false) {
    if (state.demoMode || adminAuth?.authenticated !== true)
        return;
    if (configSyncStatusLoad)
        return configSyncStatusLoad;
    if (configSyncStatusLoaded && !force)
        return;
    let load;
    load = configSyncManagement.refreshStatus(configSyncTransport).then(() => undefined).finally(() => {
        if (configSyncStatusLoad === load)
            configSyncStatusLoad = null;
        configSyncStatusLoaded = true;
        if (page() === 'settings/backup')
            render();
    });
    configSyncStatusLoad = load;
    return load;
}
function scheduleConfigSyncStatusPoll() {
    if (configSyncPollTimer !== null) {
        clearTimeout(configSyncPollTimer);
        configSyncPollTimer = null;
    }
    if (page() !== 'settings/backup' || state.demoMode || adminAuth?.authenticated !== true)
        return;
    configSyncPollTimer = window.setTimeout(() => {
        configSyncPollTimer = null;
        void loadConfigSyncStatus(true);
    }, 15_000);
}
async function previewConfigSync() {
    if (state.demoMode || adminAuth?.authenticated !== true)
        return;
    const pending = configSyncManagement.preview(configSyncTransport);
    render();
    const result = await pending;
    render();
    if (result === 'ready')
        snackbarQueue.push({ message: 'Server configuration preview ready. Review every change before enabling sync.', tone: 'success' });
}
async function enableConfigSync() {
    if (state.demoMode || adminAuth?.authenticated !== true)
        return;
    const pending = configSyncManagement.enable(configSyncTransport);
    render();
    const enabled = await pending;
    render();
    if (enabled) {
        snackbarQueue.push({ message: 'Automatic configuration sync enabled.', tone: 'success' });
        scheduleConfigSyncStatusPoll();
    }
}
async function pauseConfigSync() {
    if (state.demoMode || adminAuth?.authenticated !== true)
        return;
    const pending = configSyncManagement.pause(configSyncTransport);
    render();
    const paused = await pending;
    render();
    if (paused)
        snackbarQueue.push({ message: 'Automatic configuration sync paused.', tone: 'success' });
}
async function checkConfigSyncNow() {
    if (state.demoMode || adminAuth?.authenticated !== true)
        return;
    const pending = configSyncManagement.checkNow(configSyncTransport);
    render();
    const queued = await pending;
    render();
    if (queued) {
        snackbarQueue.push({ message: 'Configuration sync check queued.', tone: 'info' });
        scheduleConfigSyncStatusPoll();
    }
}
async function settingsMutation(path, method, payload) {
    if (!serverSettingsEtag)
        await loadServerSettings(true);
    if (!serverSettingsEtag)
        throw new Error('Refresh the settings before saving changes.');
    const { response, body } = await trackedFetchResponse(path, {
        method,
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'If-Match': serverSettingsEtag },
        body: JSON.stringify(payload),
    });
    if (!response.ok) {
        const error = settingsFailure(body, response.status);
        if (response.status === 412)
            await loadServerSettings(true);
        throw error;
    }
    if (!isRecord(body) || !isRecord(body.data) || !isRecord(body.data.settings))
        throw new Error('The service returned invalid settings.');
    serverSettings = body.data.settings;
    serverSettingsEtag = response.headers.get('ETag');
    if (portableConfigImport.snapshot.previewReady)
        portableConfigImport.invalidatePreview('Service settings changed. Preview this file again before applying it.');
}
async function submitServiceSettings(form) {
    if (!form.reportValidity())
        return;
    const draft = serviceSettingsDraftFromForm(form);
    const update = serviceSettingsUpdate(draft, serverSettings);
    if (!Object.keys(update).length) {
        serviceSettingsDraft = null;
        persistServiceSettingsDraft(null);
        serviceSettingsSaveStatus = 'No changes to save.';
        render(true);
        return;
    }
    serviceSettingsDraft = draft;
    persistServiceSettingsDraft(draft);
    serviceSettingsSaving = true;
    serviceSettingsSaveStatus = null;
    let replaceControlsAfterSave = false;
    render();
    try {
        await settingsMutation('/api/control/v1/settings', 'PUT', update);
        replaceControlsAfterSave = true;
        serviceSettingsDraft = null;
        persistServiceSettingsDraft(null);
        serviceSettingsSaveStatus = 'Changes saved.';
        await refresh();
        snackbarQueue.push({ message: 'Service settings saved.', tone: 'success' });
    }
    catch (error) {
        if (error?.status === 412) {
            serviceSettingsSaveStatus = 'Settings changed elsewhere. Your draft is kept; review the refreshed values, then save again or discard it.';
        }
        else
            serviceSettingsSaveStatus = `Settings could not be saved: ${errorMessage(error)}`;
        snackbarQueue.push({ message: serviceSettingsSaveStatus, tone: 'error' });
    }
    finally {
        serviceSettingsSaving = false;
        render(replaceControlsAfterSave);
    }
}
async function submitAdminSetup(form) {
    const values = new FormData(form);
    const payload = { code: String(values.get('code') || ''), passphrase: String(values.get('passphrase') || '') };
    try {
        await api('/api/control/v1/auth/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        form.reset();
        await loadServerSettings(true);
        snackbarQueue.push({ message: 'Administrator passphrase set.', tone: 'success' });
    }
    catch (error) {
        snackbarQueue.push({ message: `Could not set the passphrase: ${errorMessage(error)}`, tone: 'error' });
        render();
    }
}
async function submitAdminLogin(form) {
    const values = new FormData(form);
    const passphrase = String(values.get('passphrase') || '');
    form.reset();
    try {
        await api('/api/control/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passphrase }) });
        await loadServerSettings(true);
        snackbarQueue.push({ message: 'Signed in to service settings.', tone: 'success' });
    }
    catch (error) {
        snackbarQueue.push({ message: `Sign in failed: ${errorMessage(error)}`, tone: 'error' });
        render();
    }
}
async function submitAdminPassphraseChange(form) {
    for (const input of form.querySelectorAll('[data-codepoint-min], [data-codepoint-max]'))
        syncPassphraseLengthValidity(input);
    syncAdminPassphraseConfirmation(form);
    if (!form.reportValidity())
        return;
    const values = new FormData(form);
    const currentPassphrase = String(values.get('current_passphrase') || '');
    const newPassphrase = String(values.get('new_passphrase') || '');
    form.reset();
    for (const input of form.querySelectorAll('[data-codepoint-min], [data-codepoint-max]'))
        syncPassphraseLengthValidity(input);
    syncAdminPassphraseConfirmation(form);
    const button = form.querySelector('button[type="submit"]');
    if (button)
        button.disabled = true;
    try {
        await changeAdministratorPassphrase(api, currentPassphrase, newPassphrase);
        form.reset();
        for (const input of form.querySelectorAll('[data-codepoint-min], [data-codepoint-max]'))
            syncPassphraseLengthValidity(input);
        syncAdminPassphraseConfirmation(form);
        snackbarQueue.push({ message: 'Administrator passphrase changed. Other administrator sessions were signed out.', tone: 'success' });
        await loadServerSettings(true);
    }
    catch (error) {
        snackbarQueue.push({ message: `Could not change the administrator passphrase: ${errorMessage(error)}`, tone: 'error' });
    }
    finally {
        if (button)
            button.disabled = false;
    }
}
async function logoutAdmin() {
    for (const input of app?.querySelectorAll('input[type="password"]') || [])
        input.value = '';
    try {
        await api('/api/control/v1/auth/logout', { method: 'POST' });
        await loadServerSettings(true);
    }
    catch (error) {
        snackbarQueue.push({ message: `Could not sign out: ${errorMessage(error)}`, tone: 'error' });
        render();
    }
}
async function resetServiceSettings() {
    if (!globalThis.confirm('Reset service settings to their built-in defaults? Environment overrides will remain active.'))
        return;
    try {
        await settingsMutation('/api/control/v1/settings/reset', 'POST', {});
        await refresh();
        render(true);
        snackbarQueue.push({ message: 'Service settings reset.', tone: 'success' });
    }
    catch (error) {
        snackbarQueue.push({ message: `Settings could not be reset: ${errorMessage(error)}`, tone: 'error' });
        render();
    }
}
function applyStoredDisplayMode() {
    const previous = document.documentElement.dataset.displayMode;
    const touchPrimary = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    document.documentElement.dataset.displayMode = resolveDisplayMode(displayPreference, window.innerWidth, window.innerHeight, touchPrimary);
    return previous !== document.documentElement.dataset.displayMode;
}
function selectedPortableExportVersion() {
    const value = document.querySelector('[data-config-export-version]')?.value;
    if (value === '1')
        return 1;
    if (value === '2')
        return 2;
    return 3;
}
function portableExportSuccessMessage(version) {
    const messages = {
        1: 'Portable configuration exported for older Somaris versions. Room and browser appearance preferences were omitted.',
        2: 'Portable configuration exported for older Somaris versions. The export includes only room icons supported by schema v2.',
        3: 'Portable configuration exported.',
    };
    return messages[version];
}
async function exportPortableConfig() {
    try {
        const version = selectedPortableExportVersion();
        const { response, body } = await trackedFetchResponse(`/api/control/v1/config/export?version=${version}`, { cache: 'no-store', credentials: 'same-origin' });
        if (!response.ok)
            throw settingsFailure(body, response.status);
        if (!isRecord(body) || !isRecord(body.data))
            throw new Error('The service returned invalid configuration.');
        const configuration = { ...body.data };
        if (version !== 1)
            configuration.ui = { theme: portableThemeFromPreference(themePreference), display_mode: displayPreference };
        const blob = new Blob([JSON.stringify(configuration, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `somaris-config-${new Date().toISOString().slice(0, 10)}.json`;
        anchor.click();
        URL.revokeObjectURL(url);
        snackbarQueue.push({ message: portableExportSuccessMessage(version), tone: 'success' });
    }
    catch (error) {
        snackbarQueue.push({ message: `Configuration export failed: ${errorMessage(error)}`, tone: 'error' });
    }
}
async function previewPortableConfig() {
    const urlInput = document.querySelector('[data-config-import-url]');
    const fileInput = document.querySelector('[data-config-import-file]');
    const url = urlInput?.value.trim() || portableConfigSourceUrl.trim();
    let previewFailure = null;
    try {
        if (url) {
            portableConfigSourceMode = 'url';
            portableConfigSelectedFile = null;
            portableConfigImport.selectSource(createGitHubRawConfigSource(url));
            portableConfigSourceUrl = url;
            rememberConfigUrl(url);
        }
        else {
            portableConfigSourceMode = 'file';
            portableConfigImport.selectFile(portableConfigSelectedFile || fileInput?.files?.[0] || null);
        }
    }
    catch (error) {
        portableConfigImport.selectSource(null);
        portableConfigImport.setError(`Configuration preview failed: ${errorMessage(error)}`);
        render();
        return;
    }
    const outcome = await portableConfigImport.preview(async () => {
        const { response, body } = await trackedFetchResponse('/api/control/v1/config/export', { cache: 'no-store', credentials: 'same-origin' });
        if (!response.ok)
            throw settingsFailure(body, response.status);
        if (!isRecord(body) || !isRecord(body.data))
            throw new Error('The service returned invalid configuration.');
        return response.headers.get('ETag');
    }, async (configuration, etag) => {
        const { response, body } = await trackedFetchResponse('/api/control/v1/config/preview', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'If-Match': etag },
            body: JSON.stringify(configuration),
        });
        if (!response.ok)
            throw settingsFailure(body, response.status);
        const uiChanges = [];
        const currentUi = { theme: portableThemeFromPreference(themePreference), display_mode: displayPreference };
        for (const key of ['theme', 'display_mode']) {
            const imported = configuration.ui?.[key];
            if (imported !== undefined && imported !== currentUi[key])
                uiChanges.push({ key, current: currentUi[key], imported });
        }
        const data = isRecord(body) && isRecord(body.data) ? { ...body.data, ui_changes: uiChanges } : null;
        return { data, etag: response.headers.get('ETag') };
    }, error => { previewFailure = error; return errorMessage(error); });
    if (outcome === 'failed' && (previewFailure?.status === 401 || previewFailure?.status === 403)) {
        const { message, sessionExpired } = await reconcilePortableConfigAdminAccess();
        portableConfigImport.setError(message, sessionExpired);
    }
    render();
    if (outcome === 'ready') {
        const fileName = portableConfigImport.snapshot.fileName || 'the selected file';
        const message = `Configuration preview ready for ${fileName}. Review changes before applying.`;
        const notice = { key: portableConfigPreviewNoticeKey, message, tone: 'success', duration: 8000 };
        if (!snackbarQueue.updateByKey(portableConfigPreviewNoticeKey, notice))
            snackbarQueue.push(notice);
    }
}
async function applyPortableConfig() {
    const currentApply = portableConfigImport.currentApply();
    if (!currentApply) {
        portableConfigImport.setError('Preview the selected configuration before applying it.');
        render();
        return;
    }
    if (!portableConfigImport.beginApply())
        return;
    portableConfigImporting = true;
    render();
    try {
        const { response, body } = await trackedFetchResponse('/api/control/v1/config/import', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'If-Match': currentApply.etag },
            body: JSON.stringify(currentApply.configuration),
        });
        if (!response.ok)
            throw settingsFailure(body, response.status);
        const uiPreferences = currentApply.configuration.ui;
        let uiPreferencesSaved = true;
        if (uiPreferences) {
            try {
                const storage = globalThis.localStorage;
                if (!storage)
                    throw new Error('Local storage is unavailable.');
                const theme = uiPreferences.theme === undefined ? undefined : themePreferenceFromPortable(uiPreferences.theme);
                if (theme !== undefined)
                    storage.setItem('somaris-theme', theme);
                if (uiPreferences.display_mode !== undefined)
                    storage.setItem('somaris-display-mode', uiPreferences.display_mode);
                if (theme !== undefined)
                    themePreference = theme;
                if (uiPreferences.display_mode !== undefined)
                    displayPreference = uiPreferences.display_mode;
                document.documentElement.dataset.theme = themePreference;
                applyStoredDisplayMode();
            }
            catch {
                uiPreferencesSaved = false;
            }
        }
        const noChanges = !portableConfigPreviewHasChanges(portableConfigImport.snapshot.preview);
        const resultMessage = portableConfigApplySuccessMessage(uiPreferencesSaved, !noChanges);
        portableConfigImport.completeApply(resultMessage);
        portableConfigSelectedFile = null;
        portableConfigSourceUrl = '';
        portableConfigSourceMode = 'file';
        clearRememberedConfigUrl();
        snackbarQueue.dismissByKey(portableConfigPreviewNoticeKey);
        await Promise.all([refresh(), loadServerSettings(true)]);
        snackbarQueue.push({ message: resultMessage, tone: uiPreferencesSaved ? 'success' : 'warning' });
    }
    catch (error) {
        const status = error?.status;
        if (status === 401 || status === 403) {
            const { message, sessionExpired } = await reconcilePortableConfigAdminAccess();
            portableConfigImport.setError(message, sessionExpired);
        }
        else {
            const failure = portableConfigApplyError(error);
            if (failure.stale)
                portableConfigImport.invalidatePreview(failure.message);
            else
                portableConfigImport.setError(failure.message);
        }
        render();
    }
    finally {
        portableConfigImporting = false;
        render();
    }
}
async function restartService() {
    if (!globalThis.confirm('Request a Somaris restart now? The dashboard may disconnect. A restart policy or supervisor must start the service again.'))
        return;
    try {
        await api('/api/control/v1/service/restart', { method: 'POST' });
        snackbarQueue.push({ message: 'Restart request accepted. Checking whether Somaris returns…', tone: 'info', duration: 10000 });
        for (let attempt = 0; attempt < 8; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 750));
            try {
                const { response } = await trackedFetchResponse('/api/v1/diagnostics', { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(2000) });
                if (!response.ok)
                    continue;
                await refresh(true);
                snackbarQueue.push({ message: 'Somaris responded after the restart request.', tone: 'success' });
                return;
            }
            catch { /* A restart may briefly close the connection; continue bounded checks. */ }
        }
        snackbarQueue.push({ message: 'The restart request was accepted, but Somaris did not respond within six seconds. Check the deployment restart policy and service logs.', tone: 'warning' });
    }
    catch (error) {
        snackbarQueue.push({ message: `Restart failed: ${errorMessage(error)}`, tone: 'error' });
    }
}
function handleChangedSimulator(target) {
    const control = closestHtmlElement(target, '[data-simulator-picker]');
    if (!(control instanceof HTMLSelectElement))
        return false;
    syncSimulatorPicker(control);
    return true;
}
function handleChangedServiceDraft(target) {
    const control = closestHtmlElement(target, '[data-service-draft]');
    const form = control?.closest('[data-service-settings]');
    if (!form)
        return false;
    updateServiceSettingsDraftStatus(form);
    return true;
}
function handleChangedLanDriver(target) {
    const control = closestHtmlElement(target, '[data-lan-driver]');
    if (!(control instanceof HTMLSelectElement))
        return false;
    const form = control.closest('[data-enroll-lan]');
    if (form)
        syncLanComponentField(form);
    return true;
}
function handleChangedMobilePicker(target) {
    const blind = closestHtmlElement(target, '[data-mobile-blind-picker]');
    if (blind instanceof HTMLSelectElement) {
        selectedMobileBlindId = blind.value;
        render();
        return true;
    }
    const room = closestHtmlElement(target, '[data-mobile-room-picker]');
    if (room instanceof HTMLSelectElement) {
        selectedMobileRoomName = room.value;
        render();
        return true;
    }
    return false;
}
function handleChangedAppearance(target, applyDisplayMode) {
    const display = closestHtmlElement(target, '[data-display-preference]');
    if (display instanceof HTMLSelectElement) {
        changeDisplayMode(display.value, applyDisplayMode, display.id);
        return true;
    }
    const theme = closestHtmlElement(target, '[data-theme-preference]');
    if (theme instanceof HTMLSelectElement) {
        changeTheme(theme.value, theme.id);
        return true;
    }
    return false;
}
function handleChangedRoomChoice(target) {
    const room = closestHtmlElement(target, '[data-room-choice]');
    if (!(room instanceof HTMLSelectElement))
        return false;
    const picker = room.closest('.room-picker');
    const customField = picker?.querySelector('[data-room-custom-field]');
    if (customField)
        customField.hidden = room.value !== 'custom';
    syncRoomAssignmentSaveButton(room.closest('[data-room-assignment]'));
    if (room.value === 'custom')
        return true;
    picker?.querySelector('[data-room-custom-input]')?.setAttribute('aria-invalid', 'false');
    const error = picker?.querySelector('[data-room-error]');
    if (error) {
        error.textContent = '';
        error.hidden = true;
    }
    return true;
}
function syncRoomAssignmentSaveButton(form) {
    if (!form)
        return;
    const room = form.querySelector('[data-room-choice]');
    const button = form.querySelector('[data-room-assignment-save]');
    if (!room || !button)
        return;
    const custom = form.querySelector('[data-room-custom-input]')?.value.trim() || '';
    const changed = room.value === 'custom' ? custom.length > 0 : room.value !== form.dataset.originalRoomChoice;
    button.disabled = !changed;
}
function handleChangedPosition(target) {
    const control = closestHtmlElement(target, '[data-position-input]');
    if (!(control instanceof HTMLInputElement))
        return false;
    const id = control.dataset.positionInput || '';
    if (!positionInteraction)
        beginPositionInteraction(id, Number(control.value));
    commitPosition(id, Number(control.value));
    return true;
}
if (app) {
    const actionRoot = document.querySelector('.app-shell');
    if (actionRoot) {
        document.querySelector('#batch-undo-dialog')?.addEventListener('close', () => {
            undoReview = null;
            if (document.activeElement === document.body)
                app?.focus({ preventScroll: true });
            serviceWorkerUpdateHandler?.onSafeStateChange();
        });
        window.addEventListener('beforeinstallprompt', event => {
            event.preventDefault();
            installPrompt = event;
            refreshPwaStatus();
        });
        window.addEventListener('appinstalled', () => { installPrompt = null; refreshPwaStatus(); });
        document.querySelector('#connection-retry')?.addEventListener('click', async () => {
            const button = document.querySelector('#connection-retry');
            if (!button || button.disabled)
                return;
            button.disabled = true;
            button.textContent = 'Connecting…';
            try {
                await refresh();
            }
            finally {
                button.disabled = false;
                button.textContent = 'Try again';
            }
        });
        const skipLink = document.querySelector('.skip-link');
        skipLink?.addEventListener('click', event => { event.preventDefault(); app?.focus(); });
        const clockSlot = document.querySelector('#header-clock-slot');
        if (clockSlot)
            mountClock(clockSlot);
        const applyDisplayMode = () => {
            const previous = document.documentElement.dataset.displayMode;
            const touchPrimary = window.matchMedia?.('(pointer: coarse)').matches ?? false;
            document.documentElement.dataset.displayMode = resolveDisplayMode(displayPreference, window.innerWidth, window.innerHeight, touchPrimary);
            return previous !== document.documentElement.dataset.displayMode;
        };
        applyDisplayMode();
        void registerServiceWorker();
        let initialized = false;
        let refreshTimer = null;
        const stopPeriodicRefresh = () => {
            if (refreshTimer !== null)
                clearTimeout(refreshTimer);
            refreshTimer = null;
        };
        const schedulePeriodicRefresh = () => {
            if (!initialized || document.hidden || refreshTimer !== null)
                return;
            refreshTimer = setTimeout(() => {
                refreshTimer = null;
                void refresh(true).finally(schedulePeriodicRefresh);
            }, 5000);
        };
        window.addEventListener('resize', () => { if (applyDisplayMode() && initialized)
            render(); });
        window.addEventListener('hashchange', () => {
            routeScrollPositions.set(lastRenderedRoute, window.scrollY);
            const next = page();
            if (next !== 'home')
                confirmingBatchAction = null;
            if (initialized)
                render();
            lastRenderedRoute = next;
        });
        window.addEventListener('offline', () => { serviceFailure(state, new Error('Network unavailable')); render(); });
        window.addEventListener('online', () => { void refresh(); });
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) {
                stopPeriodicRefresh();
                return;
            }
            if (initialized) {
                stopPeriodicRefresh();
                void refresh(true).finally(schedulePeriodicRefresh);
            }
        });
        document.addEventListener('focusout', () => {
            setTimeout(() => {
                flushPendingQuietRender();
            }, 0);
        });
        document.addEventListener('keydown', handlePanelNavigationKeydown);
        document.addEventListener('keydown', (event) => {
            const openPanel = document.querySelector('.panel-navigation[open]');
            if (event.key === 'Escape' && openPanel) {
                setPanelNavigationOpen(openPanel, false, true);
                event.preventDefault();
                return;
            }
            const graphic = closestHtmlElement(event.target, '[data-position-graphic]');
            const range = closestHtmlElement(event.target, '[data-position-input]');
            if (!graphic && !(range instanceof HTMLInputElement))
                return;
            const id = graphic?.dataset.positionGraphic || (range.dataset.positionInput) || '';
            const device = state.managed.find(item => item.enrollment.id === id);
            if (!device || !controlPolicyFor(device, state).canMove) {
                event.preventDefault();
                return;
            }
            const current = graphic ? Number(graphic.getAttribute('aria-valuenow') || 0) : Number(range.value);
            const next = positionKeyboardValue(current, event.key, event.shiftKey);
            if (next === null) {
                if (event.key === 'Enter' && graphic) {
                    event.preventDefault();
                    commitPosition(id, current);
                }
                return;
            }
            if (range instanceof HTMLInputElement) {
                if (!positionInteraction)
                    beginPositionInteraction(id, current);
                return;
            }
            event.preventDefault();
            if (graphic)
                dismissPositionCue();
            if (!positionInteraction)
                beginPositionInteraction(id, current);
            if (graphic)
                previewPosition(id, next);
        });
        document.addEventListener('click', (event) => {
            const summary = closestHtmlElement(event.target, '.panel-navigation > summary');
            const summaryMenu = summary?.parentElement;
            if (summaryMenu instanceof HTMLDetailsElement && summaryMenu.matches('.panel-navigation')) {
                event.preventDefault();
                setPanelNavigationOpen(summaryMenu, !summaryMenu.open);
                return;
            }
            const navigation = document.querySelector('.panel-navigation[open]');
            if (!navigation)
                return;
            if (event.target instanceof Element && event.target.closest('[data-panel-menu-backdrop]')) {
                setPanelNavigationOpen(navigation, false, true);
                return;
            }
            if (!(event.target instanceof Node) || !navigation.contains(event.target)) {
                setPanelNavigationOpen(navigation, false);
                return;
            }
            if (closestHtmlElement(event.target, 'a'))
                setPanelNavigationOpen(navigation, false);
        });
        document.addEventListener('keyup', (event) => {
            if (!['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'Home', 'End'].includes(event.key))
                return;
            const graphic = closestHtmlElement(event.target, '[data-position-graphic]');
            const range = closestHtmlElement(event.target, '[data-position-input]');
            if (graphic) {
                const id = graphic.dataset.positionGraphic || '';
                commitPosition(id, Number(graphic.getAttribute('aria-valuenow') || 0));
            }
            else if (range instanceof HTMLInputElement) {
                const id = range.dataset.positionInput || '';
                commitPosition(id, Number(range.value));
            }
        });
        actionRoot.addEventListener('click', (event) => {
            const target = closestHtmlElement(event.target, '[data-action]');
            if (!target)
                return;
            const actionValue = target.dataset.action;
            const [action, argument, id] = parseActionValue(actionValue);
            dispatchClickAction(action, argument, id, applyDisplayMode);
        });
        actionRoot.addEventListener('pointerdown', (event) => {
            const graphic = closestHtmlElement(event.target, '[data-position-graphic]');
            const range = closestHtmlElement(event.target, '[data-position-input]');
            if (graphic) {
                const id = graphic.dataset.positionGraphic || '';
                const device = state.managed.find(item => item.enrollment.id === id);
                if (!device || !controlPolicyFor(device, state).canMove)
                    return;
                const value = Number(graphic.getAttribute('aria-valuenow') || 0);
                dismissPositionCue();
                beginPositionInteraction(id, value);
                graphic.setPointerCapture?.(event.pointerId);
                previewPosition(id, graphicValueFromPointer(graphic, event.clientY));
            }
            else if (range instanceof HTMLInputElement) {
                const id = range.dataset.positionInput || '';
                const device = state.managed.find(item => item.enrollment.id === id);
                if (!device || !controlPolicyFor(device, state).canMove)
                    return;
                const closed = device.position?.target_closed_percent ?? device.position?.current_closed_percent;
                range.setPointerCapture?.(event.pointerId);
                beginPositionInteraction(id, typeof closed === 'number' ? openPercentFromClosedPercent(closed) : Number(range.value));
            }
        });
        actionRoot.addEventListener('pointermove', (event) => {
            if (!positionInteraction || !positionInteractionId)
                return;
            const id = positionInteractionId;
            const graphic = app?.querySelector(`[data-position-graphic="${CSS.escape(id)}"]`);
            const range = app?.querySelector(`[data-position-input="${CSS.escape(id)}"]`);
            if (graphic)
                previewPosition(id, graphicValueFromPointer(graphic, event.clientY));
            else if (range)
                previewPosition(id, Number(range.value));
        });
        actionRoot.addEventListener('pointerup', (event) => {
            if (!positionInteraction || !positionInteractionId)
                return;
            const id = positionInteractionId;
            const graphic = app?.querySelector(`[data-position-graphic="${CSS.escape(id)}"]`);
            const range = app?.querySelector(`[data-position-input="${CSS.escape(id)}"]`);
            const value = graphic ? graphicValueFromPointer(graphic, event.clientY) : Number(range?.value || 0);
            previewPosition(id, value);
            commitPosition(id, value);
        });
        actionRoot.addEventListener('pointercancel', () => { if (positionInteractionId)
            cancelPositionInteraction(positionInteractionId); });
        snackbarRoot?.addEventListener('pointerover', (event) => {
            const item = closestHtmlElement(event.target, '[data-snackbar-id]');
            if (item && !containsRelatedTarget(item, event.relatedTarget))
                snackbarQueue.pause(item.dataset.snackbarId ?? '', 'pointer');
        });
        snackbarRoot?.addEventListener('pointerout', (event) => {
            const item = closestHtmlElement(event.target, '[data-snackbar-id]');
            if (item && !containsRelatedTarget(item, event.relatedTarget))
                snackbarQueue.resume(item.dataset.snackbarId ?? '', 'pointer');
        });
        snackbarRoot?.addEventListener('focusin', (event) => {
            const item = closestHtmlElement(event.target, '[data-snackbar-id]');
            if (item)
                snackbarQueue.pause(item.dataset.snackbarId ?? '', 'focus');
        });
        snackbarRoot?.addEventListener('focusout', (event) => {
            const item = closestHtmlElement(event.target, '[data-snackbar-id]');
            if (item && !containsRelatedTarget(item, event.relatedTarget))
                snackbarQueue.resume(item.dataset.snackbarId ?? '', 'focus');
        });
        actionRoot.addEventListener('input', (event) => {
            const serviceDraftInput = closestHtmlElement(event.target, '[data-service-draft]');
            const serviceForm = serviceDraftInput?.closest('[data-service-settings]');
            if (serviceForm) {
                updateServiceSettingsDraftStatus(serviceForm);
                return;
            }
            clearSimulatorIntegerValidity(event.target);
            const passphraseInput = closestHtmlElement(event.target, '[data-codepoint-min], [data-codepoint-max]');
            if (passphraseInput instanceof HTMLInputElement) {
                syncPassphraseLengthValidity(passphraseInput);
                const form = passphraseInput.closest('form[data-admin-change-passphrase]');
                if (form instanceof HTMLFormElement)
                    syncAdminPassphraseConfirmation(form);
                return;
            }
            const nameInput = closestHtmlElement(event.target, '[data-display-name]');
            if (nameInput instanceof HTMLInputElement) {
                if (nameInput.getAttribute('aria-invalid') === 'true') {
                    const validation = validateDisplayName(nameInput.value);
                    const error = nameInput.parentElement?.querySelector('.field-error');
                    if (error) {
                        error.textContent = validation;
                        error.hidden = !validation;
                    }
                    nameInput.setAttribute('aria-invalid', String(!!validation));
                }
                return;
            }
            const customRoomInput = closestHtmlElement(event.target, '[data-room-custom-input]');
            if (customRoomInput instanceof HTMLInputElement) {
                syncRoomAssignmentSaveButton(customRoomInput.closest('[data-room-assignment]'));
                if (customRoomInput.getAttribute('aria-invalid') === 'true') {
                    const form = customRoomInput.closest('form');
                    if (form)
                        showRoomValueError(form, validateRoomName(customRoomInput.value));
                }
                return;
            }
            const roomCreateNameInput = closestHtmlElement(event.target, '[data-room-create-name]');
            if (roomCreateNameInput instanceof HTMLInputElement && roomCreateNameInput.getAttribute('aria-invalid') === 'true') {
                const form = roomCreateNameInput.closest('form');
                const error = form?.querySelector('[data-room-create-error]') || null;
                updateFieldError(roomCreateNameInput, error, validateNewRoomName(roomCreateNameInput.value, roomNamesFromDevices(state.managed, state.rooms)));
                return;
            }
            const renamedRoomInput = closestHtmlElement(event.target, '[data-room-name-input]');
            if (renamedRoomInput instanceof HTMLInputElement && renamedRoomInput.getAttribute('aria-invalid') === 'true') {
                const validation = validateRoomName(renamedRoomInput.value);
                const error = renamedRoomInput.parentElement?.querySelector('[data-room-name-error]');
                updateFieldError(renamedRoomInput, error || null, validation);
                return;
            }
            const portableUrl = closestHtmlElement(event.target, '[data-config-import-url]');
            if (portableUrl instanceof HTMLInputElement) {
                if (portableConfigImporting)
                    return;
                const value = portableUrl.value.trim();
                portableConfigSourceUrl = value;
                const section = portableUrl.closest('.portable-config-tools');
                const fileInput = section?.querySelector('[data-config-import-file]');
                if (value && fileInput)
                    fileInput.value = '';
                portableConfigImport.selectSource(value ? { name: value, text: async () => '' } : null);
                snackbarQueue.dismissByKey(portableConfigPreviewNoticeKey);
                section?.querySelector('[data-config-preview-ready]')?.remove();
                section?.querySelector('.portable-config-preview')?.remove();
                const selected = section?.querySelector('[data-config-selected]');
                if (selected) {
                    selected.hidden = !value;
                    selected.textContent = value ? `Selected: ${value}` : '';
                }
                const apply = section?.querySelector('[data-config-import]');
                if (apply)
                    apply.disabled = true;
                const preview = section?.querySelector('[data-config-preview]');
                if (preview)
                    preview.disabled = !value && !fileInput?.files?.length;
                return;
            }
            const input = closestHtmlElement(event.target, '[data-position-input]');
            if (!input)
                return;
            const range = input instanceof HTMLInputElement ? input : null;
            if (!range)
                return;
            const id = range.dataset.positionInput || '';
            if (!positionInteraction) {
                const device = state.managed.find(item => item.enrollment.id === id);
                const closed = device?.position?.target_closed_percent ?? device?.position?.current_closed_percent;
                beginPositionInteraction(id, typeof closed === 'number' ? openPercentFromClosedPercent(closed) : Number(range.value));
            }
            previewPosition(id, Number(range.value));
        });
        const changeHandlers = [
            target => handlePortableConfigSourceChange(target),
            handleChangedSimulator,
            handleChangedServiceDraft,
            handleChangedLanDriver,
            handleChangedMobilePicker,
            target => handleChangedAppearance(target, applyDisplayMode),
            handleChangedRoomChoice,
            handleChangedPosition,
            handleConfigSyncInputChange,
        ];
        actionRoot.addEventListener('change', (event) => {
            for (const handle of changeHandlers)
                if (handle(event.target))
                    return;
        });
        actionRoot.addEventListener('toggle', handlePanelNavigationToggle, true);
        actionRoot.addEventListener('toggle', (event) => {
            const popover = event.target;
            if (popover instanceof HTMLDetailsElement && popover.open && popover.dataset.commandHistory) {
                const id = popover.dataset.commandHistory;
                if (!commandHistories.has(id))
                    void loadCommandHistory(id);
                return;
            }
            if (!(popover instanceof HTMLElement) || !popover.hasAttribute('popover'))
                return;
            const trigger = actionRoot.querySelector(`[aria-controls="${CSS.escape(popover.id)}"]`);
            trigger?.setAttribute('aria-expanded', String(popover.matches(':popover-open')));
        }, true);
        app.addEventListener('submit', handleConfigSyncFormSubmit);
        app.addEventListener('submit', handleRoomPresentationFormSubmit);
        app.addEventListener('submit', (event) => void handleFormSubmit(event));
        const initializeDashboard = async () => {
            restoreLastBatch();
            render();
            try {
                await refresh();
            }
            finally {
                initialized = true;
                schedulePeriodicRefresh();
            }
        };
        void initializeDashboard();
    }
}
