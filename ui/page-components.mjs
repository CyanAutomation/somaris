import { escapeHtml } from './escape.mjs';
export function renderDeviceList({ count, panelMode = false, mobileMode = false, cardsMarkup = '', emptyMarkup = '', toolbarMarkup = '', paginationMarkup = '', groupsMarkup = '', headingActionsMarkup = '', statusSummaryMarkup = '', title = 'Your blinds', headingLevel = 2 }) {
    const titleContent = renderDeviceListTitle(title, headingLevel, panelMode);
    const countLabel = panelMode ? '' : `<span class="count">${count} ${count === 1 ? 'blind' : 'blinds'}</span>`;
    const content = groupsMarkup || (cardsMarkup ? `<div class="grid">${cardsMarkup}</div>` : emptyMarkup);
    const headingMeta = `${countLabel}${headingActionsMarkup ? `<div class="device-list-heading__actions">${headingActionsMarkup}</div>` : ''}`;
    const heading = panelMode ? titleContent : `<div class="section-heading device-list-heading${mobileMode ? ' visually-hidden' : ''}">${titleContent}<div class="device-list-heading__meta">${headingMeta}</div></div>`;
    return `<section class="device-list${panelMode ? ' device-list--panel' : ''}${mobileMode ? ' device-list--mobile' : ''}" aria-label="${escapeHtml(title)}">${heading}${statusSummaryMarkup}${toolbarMarkup}${content}${paginationMarkup}</section>`;
}
function renderDeviceListTitle(title, headingLevel, panelMode) {
    if (headingLevel === 1)
        return `<h1${panelMode ? ' class="visually-hidden"' : ''} data-route-heading tabindex="-1">${escapeHtml(title)}</h1>`;
    return panelMode ? '' : `<h2>${escapeHtml(title)}</h2>`;
}
export function renderPageHeader({ title, description = '', backMarkup = '', actionsMarkup = '' }) {
    const descriptionMarkup = description ? `<p class="page-intro">${escapeHtml(description)}</p>` : '';
    const actions = actionsMarkup ? `<div class="page-header__actions">${actionsMarkup}</div>` : '';
    return `${backMarkup}<header class="page-header"><div class="page-header__copy"><h1 class="page-title" data-page-heading tabindex="-1">${escapeHtml(title)}</h1>${descriptionMarkup}</div>${actions}</header>`;
}
export function renderHomeSupportingSections({ panelMode = false, mobileMode = false, activityMarkup = '', serviceMarkup = '' }) {
    return panelMode || mobileMode ? '' : `${activityMarkup}${serviceMarkup}`;
}
function renderInfoItem({ label, value, contentMarkup }) {
    const content = contentMarkup === undefined ? `<strong>${escapeHtml(value)}</strong>` : contentMarkup;
    return `<div class="info-item"><span class="meta-label subtle">${escapeHtml(label)}</span>${content}</div>`;
}
export function renderInfoGrid(items) {
    return `<div class="info-grid">${items.map(renderInfoItem).join('')}</div>`;
}
