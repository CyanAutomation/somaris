import { escapeHtml } from './escape.mjs';
export function renderEvidenceTimeline(items) {
    if (!items.length)
        return '<p class="subtle">No command history is available.</p>';
    return `<ol class="evidence-timeline">${items.map(item => {
        const time = item.at && Number.isFinite(Date.parse(item.at)) ? new Date(item.at) : null;
        return `<li><strong>${escapeHtml(item.label)}</strong>${item.detail ? `<span>${escapeHtml(item.detail)}</span>` : ''}${time ? `<time datetime="${time.toISOString()}">${escapeHtml(time.toLocaleString())}</time>` : ''}</li>`;
    }).join('')}</ol>`;
}
export function renderDiagnosticDisclosure(items) {
    const rows = items.filter(item => /^[a-z][a-z0-9-]*$/.test(item.id)).map(item => `<div class="diagnostic-row"><span>${escapeHtml(item.label)}</span><code id="${item.id}">${escapeHtml(item.value)}</code><button type="button" class="button secondary" data-action="copy-diagnostic:${item.id}" aria-label="Copy ${escapeHtml(item.label)}">Copy</button></div>`);
    return rows.length ? `<details class="disclosure diagnostic-disclosure"><summary class="disclosure__trigger">Technical identifiers</summary><div class="disclosure__content">${rows.join('')}</div></details>` : '';
}
export function renderStatusMessage({ message, role = 'status', tone = '', dataAttribute }) {
    const safeDataAttribute = dataAttribute && /^data-[a-z0-9-]+$/.test(dataAttribute) ? ` ${dataAttribute}=""` : '';
    const safeTone = tone ? ` message ${escapeHtml(tone)}` : '';
    return `<p class="notice${safeTone}" role="${role}"${safeDataAttribute}>${escapeHtml(message)}</p>`;
}
export function renderSharedDescription({ id, message, className = 'control-reason' }) {
    const classes = className.split(/\s+/).filter(Boolean).map(escapeHtml).join(' ');
    return `<span class="${classes}" id="${escapeHtml(id)}">${escapeHtml(message)}</span>`;
}
export function renderFreshness({ label, value, error, attribute, now = Date.now() }) {
    const timestamp = value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
    const status = timestamp
        ? `Last successful update <time datetime="${escapeHtml(timestamp)}" data-freshness="${escapeHtml(attribute)}">${escapeHtml(new Date(timestamp).toLocaleString())}</time>.`
        : `No successful ${escapeHtml(label.toLowerCase())} update has been recorded.`;
    const age = timestamp ? ` <span class="health-freshness__age">${escapeHtml(relativeTimeLabel(timestamp, now))}</span>` : '';
    const failure = error ? ` <span class="health-refresh-error">Latest check failed: ${escapeHtml(error)}</span>` : '';
    return `<span class="health-freshness__label">${escapeHtml(label)}:</span> ${status}${age}${failure}`;
}
function relativeTimeLabel(value, now) {
    const seconds = Math.max(0, Math.floor((now - Date.parse(value)) / 1000));
    if (!Number.isFinite(seconds))
        return 'Time unavailable';
    if (seconds < 60)
        return 'just now';
    if (seconds < 3600) {
        const minutes = Math.floor(seconds / 60);
        return `${minutes} min ago`;
    }
    if (seconds < 86400) {
        const hours = Math.floor(seconds / 3600);
        return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
    }
    const days = Math.floor(seconds / 86400);
    return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}
