export function positionBatchScopeFromServer(response, expectedIds) {
    const expected = [...expectedIds].sort();
    if (!Array.isArray(response.targets) || !Array.isArray(response.ready_targets) || !Array.isArray(response.skipped)
        || JSON.stringify([...response.targets].sort()) !== JSON.stringify(expected))
        throw new Error('The target list changed.');
    const ready = [...response.ready_targets].sort();
    const accounted = [...ready, ...response.skipped.map(item => item.id)].sort();
    if (accounted.length !== expected.length || accounted.some((id, index) => id !== expected[index])
        || new Set(accounted).size !== accounted.length)
        throw new Error('The availability response is incomplete.');
    return { ready, skipped: response.skipped };
}
export function batchScopeFromServer(scope, roomName) {
    if (!['open', 'close', 'stop'].includes(scope.action) || !Array.isArray(scope.targets) || !Array.isArray(scope.ready_targets)
        || !Array.isArray(scope.skipped) || !scope.labels)
        throw new Error('Invalid batch preview.');
    const targetIds = [...scope.targets].sort();
    const expectedReadyIds = [...scope.ready_targets].sort();
    const accounted = [...expectedReadyIds, ...scope.skipped.map(item => item.id)].sort();
    if (new Set(targetIds).size !== targetIds.length || accounted.length !== targetIds.length
        || accounted.some((id, index) => id !== targetIds[index]) || new Set(accounted).size !== accounted.length)
        throw new Error('Invalid batch preview membership.');
    return { action: scope.action, roomId: scope.room_id || undefined, roomName, targetIds, expectedReadyIds,
        readyTargets: expectedReadyIds.map(id => ({ id, label: scope.labels[id] || id })), excluded: [...scope.skipped].sort((a, b) => a.id.localeCompare(b.id)) };
}
function exclusionReason(device, action, now) {
    if (device.batch_eligibility && action in device.batch_eligibility)
        return device.batch_eligibility[action] || '';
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
    if (device.movement_reconciliation_required)
        return 'outcome_uncertain';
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
