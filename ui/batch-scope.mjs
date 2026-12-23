function exclusionReason(device, action, now) {
    const restrictions = [
        availabilityRestriction(device),
        actionRestriction(device, action),
        readinessRestriction(device),
        calibrationRestriction(device),
        cooldownRestriction(device, now),
        redundantActionRestriction(device, action),
    ];
    return restrictions.find(Boolean) || '';
}
function availabilityRestriction(device) {
    return device.availability === 'ready' ? '' : device.availability || 'unavailable';
}
function actionRestriction(device, action) {
    return device.capabilities?.[action] === false ? 'unsupported_action' : '';
}
function readinessRestriction(device) {
    const status = device.gatt_readiness?.status;
    if (status === 'outcome_unknown' || status === 'write_failed')
        return 'outcome_uncertain';
    return status === 'queued' || status === 'connecting' ? 'busy' : '';
}
function calibrationRestriction(device) {
    return device.calibration_mode_active === true ? 'calibration_active' : '';
}
function cooldownRestriction(device, now) {
    const cooldownUntil = Date.parse(device.gatt_readiness?.cooldown_until || '');
    return Number.isFinite(cooldownUntil) && cooldownUntil > now ? 'cooldown' : '';
}
function redundantActionRestriction(device, action) {
    if (device.position_freshness !== 'fresh')
        return '';
    const current = device.position?.current_closed_percent;
    if (action === 'open' && current === 0)
        return 'already_open';
    if (action === 'close' && current === 100)
        return 'already_closed';
    return '';
}
export function buildBatchScopePreview({ action, devices, roomId, roomName, now = Date.now() }) {
    const members = [...devices].sort((left, right) => left.enrollment.id.localeCompare(right.enrollment.id));
    const targetIds = members.map(device => device.enrollment.id);
    const expectedReadyIds = [];
    const readyTargets = [];
    const excluded = [];
    for (const device of members) {
        const reason = exclusionReason(device, action, now);
        if (reason)
            excluded.push({ id: device.enrollment.id, label: device.enrollment.label || 'Blind', reason });
        else {
            expectedReadyIds.push(device.enrollment.id);
            readyTargets.push({ id: device.enrollment.id, label: device.enrollment.label || 'Blind' });
        }
    }
    return { action, roomId, roomName, targetIds, expectedReadyIds, readyTargets, excluded };
}
export function sameBatchScope(left, right) {
    return left.action === right.action && left.roomId === right.roomId && left.targetIds.length === right.targetIds.length &&
        left.expectedReadyIds.length === right.expectedReadyIds.length &&
        left.targetIds.every((id, index) => id === right.targetIds[index]) &&
        left.expectedReadyIds.every((id, index) => id === right.expectedReadyIds[index]);
}
