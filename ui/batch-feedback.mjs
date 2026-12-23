const batchFailureStatuses = new Set(['connection_failed', 'deferred', 'write_failed', 'outcome_unknown', 'expired', 'cancelled']);
const batchSkipLabels = {
    not_seen: 'not seen recently',
    stale: 'stale observation',
    ambiguous: 'ambiguous device',
    cooldown: 'movement cooldown',
    calibration_active: 'calibration active',
    busy: 'command in progress',
    unsupported_action: 'action unavailable',
};
function runningBatchFeedback(action, data) {
    const acknowledged = data.acknowledged_count || 0;
    const total = data.target_count || 0;
    const failedCount = data.failed_count || 0;
    const pending = data.pending_count || 0;
    const movement = action === 'close' ? 'Close' : 'Open';
    const failed = failedCount ? `${failedCount} failed, ` : '';
    return {
        text: `${movement} commands acknowledged for ${acknowledged} of ${total} ready blinds; ${failed}${pending} pending. Movement may continue until position feedback confirms each blind's state.`,
        tone: '',
    };
}
function batchFeedbackMessage(action, status, data) {
    const actionLabel = action === 'close' ? 'Close' : 'Open';
    return terminalBatchFeedback(actionLabel, status, data) || progressBatchFeedback(action, actionLabel, status, data);
}
function terminalBatchFeedback(actionLabel, status, data) {
    const acknowledged = data.acknowledged_count || 0;
    const total = data.target_count || 0;
    const failed = data.failed_count || 0;
    if (status === 'completed')
        return { text: `${actionLabel} commands acknowledged for ${acknowledged} of ${total} ready blinds. Position feedback is still needed to confirm movement.`, tone: '' };
    if (status === 'partial')
        return { text: `${actionLabel} commands acknowledged for ${acknowledged} of ${total} ready blinds; ${failed} failed. Check each reported position before trying again.`, tone: 'warn' };
    if (status === 'failed')
        return { text: `${actionLabel} batch had ${failed} failed commands and ${acknowledged} of ${total} acknowledgements. No movement is confirmed by the command result.`, tone: 'warn' };
    return null;
}
function progressBatchFeedback(action, actionLabel, status, data) {
    switch (status) {
        case 'submitting': return { text: `Sending ${actionLabel.toLowerCase()} commands to ready blinds…`, tone: '' };
        case 'checking': return { text: `Checking the ${actionLabel.toLowerCase()} batch…`, tone: '' };
        case 'outcome_unknown': return { text: `The ${actionLabel.toLowerCase()} batch result is unknown. Check its status before starting another batch.`, tone: 'warn' };
        case 'queued': return { text: `${actionLabel} batch queued for ${data.target_count || 0} ready blinds.`, tone: '' };
        case 'running': return runningBatchFeedback(action, data);
        case 'rejected': return { text: `Could not start the ${actionLabel.toLowerCase()} batch${batchErrorSuffix(data)}.`, tone: 'warn' };
        default: return null;
    }
}
function batchErrorSuffix(data) {
    return data.error ? `: ${data.error}` : '';
}
function skippedBatchMarkup(items, escapeHtml) {
    if (!items?.length)
        return '';
    const rows = items.map(item => {
        const status = batchSkipLabels[item.availability ?? ''] || item.availability || 'unavailable';
        return `<li>${escapeHtml(item.label)} · ${escapeHtml(status)}</li>`;
    }).join('');
    return `<div class="batch-skipped"><span>Skipped blinds</span><ul>${rows}</ul></div>`;
}
function failedBatchMarkup(targets, escapeHtml) {
    const failures = targets?.filter(target => batchFailureStatuses.has(target.status)) ?? [];
    if (!failures.length)
        return '';
    const rows = failures.map(item => `<li>${escapeHtml(item.label)} · ${escapeHtml(item.status.replaceAll('_', ' '))}</li>`).join('');
    return `<div class="batch-failures"><span>Unsuccessful blinds</span><ul>${rows}</ul></div>`;
}
export function renderBatchFeedbackMarkup(batch, escapeHtml, renderButton) {
    if (!batch)
        return '';
    const data = batch.data || batch;
    const action = batch.action || data.action;
    const status = batch.status || data.status;
    const content = batchFeedbackMessage(action, status, data);
    if (!content)
        return '';
    const retry = status === 'outcome_unknown'
        ? renderButton({ label: batch.id ? 'Check batch status' : 'Retry original request', action: 'batch:check', variant: 'secondary' })
        : '';
    const errorDetail = ['outcome_unknown', 'rejected', 'failed'].includes(status || '') && (batch.error || data.error)
        ? `<span class="subtle">${escapeHtml(batch.error || data.error || '')}</span>`
        : '';
    return `<div class="batch-feedback${content.tone ? ` batch-feedback--${content.tone}` : ''}" role="status" aria-live="polite"><p>${escapeHtml(content.text)}</p>${errorDetail}${skippedBatchMarkup(data.skipped, escapeHtml)}${failedBatchMarkup(data.targets, escapeHtml)}${retry}</div>`;
}
