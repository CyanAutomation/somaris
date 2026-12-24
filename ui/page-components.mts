import {escapeHtml} from './escape.mjs';

interface DeviceListOptions {
  count: number;
  panelMode?: boolean;
  mobileMode?: boolean;
  cardsMarkup?: string;
  emptyMarkup?: string;
  toolbarMarkup?: string;
  paginationMarkup?: string;
  groupsMarkup?: string;
  headingActionsMarkup?: string;
  statusSummaryMarkup?: string;
  title?: string;
  headingLevel?:1|2;
}

interface InfoItemOptions {
  label: string;
  value?: string | number | null;
  contentMarkup?: string;
}

export function renderDeviceList({count, panelMode = false, mobileMode = false, cardsMarkup = '', emptyMarkup = '', toolbarMarkup = '', paginationMarkup = '', groupsMarkup = '', headingActionsMarkup = '', statusSummaryMarkup='', title = 'Your blinds',headingLevel=2}: DeviceListOptions): string {
  const titleContent=renderDeviceListTitle(title,headingLevel,panelMode);
  const countLabel = panelMode ? '' : `<span class="count">${count} ${count === 1 ? 'blind' : 'blinds'}</span>`;
  const content = groupsMarkup || (cardsMarkup ? `<div class="grid">${cardsMarkup}</div>` : emptyMarkup);
  const headingMeta = `${countLabel}${headingActionsMarkup ? `<div class="device-list-heading__actions">${headingActionsMarkup}</div>` : ''}`;
  const heading = panelMode ? titleContent : `<div class="section-heading device-list-heading${mobileMode?' visually-hidden':''}">${titleContent}<div class="device-list-heading__meta">${headingMeta}</div></div>`;
  return `<section class="device-list${panelMode ? ' device-list--panel' : ''}${mobileMode ? ' device-list--mobile' : ''}" aria-label="${escapeHtml(title)}">${heading}${statusSummaryMarkup}${toolbarMarkup}${content}${paginationMarkup}</section>`;
}

function renderDeviceListTitle(title:string,headingLevel:1|2,panelMode:boolean):string {
  if(headingLevel===1)return `<h1${panelMode?' class="visually-hidden"':''} data-route-heading tabindex="-1">${escapeHtml(title)}</h1>`;
  return panelMode?'':`<h2>${escapeHtml(title)}</h2>`;
}

export function renderPageHeader({title, description = '', backMarkup = '', actionsMarkup = ''}: {
  title: string;
  description?: string;
  backMarkup?: string;
  actionsMarkup?: string;
}): string {
  const descriptionMarkup = description ? `<p class="page-intro">${escapeHtml(description)}</p>` : '';
  const actions = actionsMarkup ? `<div class="page-header__actions">${actionsMarkup}</div>` : '';
  return `${backMarkup}<header class="page-header"><div class="page-header__copy"><h1 class="page-title" data-page-heading tabindex="-1">${escapeHtml(title)}</h1>${descriptionMarkup}</div>${actions}</header>`;
}

export function renderHomeSupportingSections({panelMode = false, mobileMode = false, activityMarkup = '', serviceMarkup = ''}: {panelMode?: boolean; mobileMode?:boolean; activityMarkup?: string; serviceMarkup?: string}): string {
  return panelMode || mobileMode ? '' : `${activityMarkup}${serviceMarkup}`;
}

function renderInfoItem({label, value, contentMarkup}: InfoItemOptions): string {
  const content = contentMarkup === undefined ? `<strong>${escapeHtml(value)}</strong>` : contentMarkup;
  return `<div class="info-item"><span class="meta-label subtle">${escapeHtml(label)}</span>${content}</div>`;
}

export function renderInfoGrid(items: InfoItemOptions[]): string {
  return `<div class="info-grid">${items.map(renderInfoItem).join('')}</div>`;
}
