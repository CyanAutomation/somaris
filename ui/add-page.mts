import {renderAddDeviceEmptyState, renderBackButton, renderButton, renderDisclosure, renderLanEnrollmentForm, renderPageHeader, renderRoomPicker} from './components.mjs';
import {renderDeviceDiscoveryGroup, renderDeviceSourceBadge, renderObservationFreshness, renderObservationIdentity, suggestDisplayName} from './device-discovery.mjs';
import {escapeHtml} from './escape.mjs';
import {SHELLY_LAN_DRIVERS} from './lan-enrollment.mjs';
import {windowPage, renderLoadMore} from './pagination.mjs';
import type {ManagedDevice, Observation} from './types.mjs';

export function renderAddDevicePage({
  observations,
  managed,
  rooms,
  demoMode,
  adapterAvailable,
  visibleCount,
  now = Date.now(),
}: {
  observations: Observation[];
  managed: ManagedDevice[];
  rooms: string[];
  demoMode: boolean;
  adapterAvailable: boolean;
  visibleCount: number;
  now?: number;
}): string {
  const intro = demoMode
    ? 'This demo lists simulated blinds only; Bluetooth discovery is unavailable here.'
    : 'Add a nearby Bluetooth blind or connect a supported Shelly controller over your LAN.';
  const enrolled = new Set(managed.map(device => `${device.enrollment.logical_id}\\u0000${!!device.enrollment.is_simulated}`));
  const available = observations.filter(observation => !enrolled.has(`${observation.logical_id}\\u0000${!!observation.is_simulated}`));
  const page = windowPage(available, visibleCount);
  const bluetooth=page.items.filter(observation=>!observation.is_simulated);
  const simulators=page.items.filter(observation=>observation.is_simulated);
  const bluetoothCount=available.filter(observation=>!observation.is_simulated).length;
  const simulatorCount=available.filter(observation=>observation.is_simulated).length;
  const nearby = page.total
    ? `${renderDeviceDiscoveryGroup({source:'bluetooth',count:bluetoothCount,cardsMarkup:bluetooth.map(observation=>renderObservationCard(observation,rooms,now)).join('')})}${renderDeviceDiscoveryGroup({source:'simulator',count:simulatorCount,cardsMarkup:simulators.map(observation=>renderObservationCard(observation,rooms,now)).join('')})}${renderLoadMore({shown:page.items.length,total:page.total,action:'more-nearby',singular:'device',plural:'devices'})}`
    : demoMode
      ? renderAddDeviceEmptyState({demoMode:true,adapterAvailable:false})
      : `<div class="section-heading"><h2>Nearby devices</h2><span class="count">0 found</span></div>${renderAddDeviceEmptyState({demoMode:false,adapterAvailable})}`;
  const lanEnrollment=demoMode?'':renderDisclosure({
    label:'Add a Shelly device over LAN',
    variant:'lan-enrollment-disclosure',
    contentMarkup:renderLanEnrollmentForm({drivers:SHELLY_LAN_DRIVERS,rooms}),
  });
  return `${renderPageHeader({title:'Add a blind',description:intro,backMarkup:renderBackButton()})}${nearby}${lanEnrollment}`;
}

function renderObservationCard(observation:Observation,rooms:string[],now:number):string {
  const deviceName=observation.advertised_name||observation.device_name||'Unnamed blind';
  const safeName=escapeHtml(deviceName);
  const safeId=escapeHtml(observation.id);
  const fieldId=`display-name-${encodeURIComponent(observation.id)}`;
  const safeFieldId=escapeHtml(fieldId);
  const headingId=`discovered-device-${encodeURIComponent(observation.id)}`;
  const safeHeadingId=escapeHtml(headingId);
  const errorId=`${fieldId}-error`;
  const safeErrorId=escapeHtml(errorId);
  const freshnessId=`${fieldId}-freshness`;
  const freshnessStatus=renderObservationFreshness({freshness:observation.freshness,lastSeenAt:observation.last_seen_at,now,id:freshnessId});
  const descriptionId=`${fieldId}-hint ${safeErrorId}`;
  const addDescription=observation.freshness==='fresh'?undefined:freshnessId;
  const roomId=`room-choice-${encodeURIComponent(observation.id)}`;
  return `<form class="panel device-row device-discovery-card" data-enroll="${safeId}" data-discovery-card aria-labelledby="${safeHeadingId}" novalidate><div class="device-discovery-card__fields"><div class="device-discovery-card__identity"><div class="device-discovery-card__name"><h3 id="${safeHeadingId}">${safeName}</h3>${renderDeviceSourceBadge(!!observation.is_simulated)}</div><p class="device-advertised-name">Detected as ${safeName}</p>${freshnessStatus}${renderObservationIdentity(observation)}</div><label class="field" for="${safeFieldId}">Display name <span class="field-required">Required</span><input id="${safeFieldId}" name="label" maxlength="64" required value="${escapeHtml(suggestDisplayName(deviceName))}" aria-describedby="${descriptionId}" aria-invalid="false" data-display-name><span class="field-hint" id="${fieldId}-hint">Shown in Somaris. You can change this name later.</span><span class="field-error" id="${safeErrorId}" hidden role="alert"></span></label>${renderRoomPicker({id:roomId,rooms,helperText:'Optional. You can assign a room later from blind details.'})}</div>${renderButton({label:'Add blind',accessibleLabel:`Add ${deviceName}`,title:`Add ${deviceName}`,type:'submit',icon:'add',iconOnly:true,variant:'secondary',disabled:observation.freshness!=='fresh',describedBy:addDescription})}</form>`;
}
