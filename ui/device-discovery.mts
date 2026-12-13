import {escapeHtml} from './escape.mjs';
import type {Observation} from './types.mjs';

export function suggestDisplayName(name:string):string {
  if (!name.endsWith('0')) return name;
  const candidate=name.slice(0,-1).trimEnd();
  const lastCharacter=Array.from(candidate).at(-1) ?? '';
  return /\p{L}/u.test(lastCharacter) ? candidate : name;
}

export function renderDeviceSourceBadge(isSimulated:boolean):string {
  const label=isSimulated?'Simulator':'Bluetooth blind';
  const tone=isSimulated?' device-source-badge--simulator':' device-source-badge--bluetooth';
  return `<span class="device-source-badge${tone}">${label}</span>`;
}

export function renderObservationFreshness({freshness,lastSeenAt,now=Date.now(),id=''}:{
  freshness:string|undefined;
  lastSeenAt:string|null|undefined;
  now?:number;
  id?:string;
}):string {
  const safeId=id?` id="${escapeHtml(id)}"`:'';
  const parsed=lastSeenAt?Date.parse(lastSeenAt):NaN;
  const seen=Number.isFinite(parsed)
    ? `<time datetime="${escapeHtml(new Date(parsed).toISOString())}">${escapeHtml(formatSeenAgo(now-parsed))}</time>`
    : '<span>Last seen time unavailable</span>';
  if (freshness==='fresh') {
    return `<div class="device-discovery-freshness device-discovery-freshness--ready"${safeId}><span class="device-discovery-freshness__state" data-observation-freshness>Ready to add</span><span class="device-discovery-freshness__age">${seen}</span></div>`;
  }
  if (freshness==='stale') {
    return `<div class="device-discovery-freshness device-discovery-freshness--stale"${safeId}><span class="device-discovery-freshness__state" data-observation-freshness>Not seen recently</span><span class="device-discovery-freshness__age">${seen}</span><p class="field-hint">Use Refresh at the top of this page before adding.</p></div>`;
  }
  if (freshness==='ambiguous') {
    return `<div class="device-discovery-freshness device-discovery-freshness--stale"${safeId}><span class="device-discovery-freshness__state" data-observation-freshness>Device identity is unclear</span><p class="field-hint">Wait for Somaris to identify one nearby device, then refresh.</p></div>`;
  }
  return `<div class="device-discovery-freshness device-discovery-freshness--stale"${safeId}><span class="device-discovery-freshness__state" data-observation-freshness>Status unavailable</span><p class="field-hint">Check Bluetooth service status, then refresh before adding.</p></div>`;
}

export function renderObservationIdentity(observation:Observation):string {
  const details:string[]=[];
  if(!observation.is_simulated&&observation.logical_id){
    const logicalId=observation.logical_id.trim();
    if(logicalId)details.push(`Device ID …${escapeHtml(Array.from(logicalId).slice(-4).join(''))}`);
  }
  if(typeof observation.rssi_dbm==='number'&&Number.isFinite(observation.rssi_dbm)){
    details.push(`Signal ${escapeHtml(String(Math.round(observation.rssi_dbm)))} dBm`);
  }
  return details.length?`<p class="device-discovery-identity">${details.map(detail=>`<span>${detail}</span>`).join('')}</p>`:'';
}

export function renderDeviceDiscoveryGroup({source,count,cardsMarkup}:{
  source:'bluetooth'|'simulator';
  count:number;
  cardsMarkup:string;
}):string {
  if(count<=0)return '';
  const isSimulator=source==='simulator';
  const name=isSimulator?'Nearby simulators':'Nearby Bluetooth blinds';
  const id=isSimulator?'nearby-simulators':'nearby-bluetooth-blinds';
  const cards=cardsMarkup||'<p class="device-discovery-group__more">More devices in this group are available below. Use Show more devices to view them.</p>';
  return `<section class="discovery-group" data-discovery-group="${source}" aria-labelledby="${id}"><div class="section-heading discovery-group__heading"><h2 id="${id}">${name}</h2><span class="count" data-discovery-count>${count} found</span></div><div class="stack device-discovery-group__cards">${cards}</div></section>`;
}

export function renderEnrollmentConfirmation({enrollmentId,label,room,positionOpenPercent,positionObservedAt,now=Date.now()}:{
  enrollmentId:string;
  label:string;
  room:string|null|undefined;
  positionOpenPercent:number|null|undefined;
  positionObservedAt:string|null|undefined;
  now?:number;
}):string {
  const safeLabel=escapeHtml(label);
  const safeRoom=escapeHtml(room?.trim()||'Unassigned');
  const status=`<p class="enrollment-confirmation__status" role="status"><strong>${safeLabel}</strong> added to <strong>${safeRoom}</strong>.</p>`;
  const hasPosition=typeof positionOpenPercent==='number'
    && Number.isInteger(positionOpenPercent)&&positionOpenPercent>=0&&positionOpenPercent<=100;
  const observed=positionObservedAt?Date.parse(positionObservedAt):NaN;
  const position=hasPosition&&Number.isFinite(observed)
    ? `<p class="enrollment-confirmation__position">Last reported position: ${positionOpenPercent}% open · <time datetime="${escapeHtml(new Date(observed).toISOString())}" title="${escapeHtml(new Date(observed).toLocaleString())}">${escapeHtml(formatSeenAgo(now-observed).replace(/^Seen /,''))}</time></p>`
    : '<p class="enrollment-confirmation__position">No position has been reported yet.</p>';
  const detailsHref=`#details/${encodeURIComponent(enrollmentId)}`;
  return `<section class="panel enrollment-confirmation" aria-labelledby="enrollment-confirmation-title"><div class="enrollment-confirmation__layout"><div class="enrollment-confirmation__copy"><h2 id="enrollment-confirmation-title">Blind added</h2>${status}${position}<p class="field-hint">Enrollment does not test movement.</p></div><div class="enrollment-confirmation__actions"><a class="button secondary" href="${escapeHtml(detailsHref)}">View details</a><button type="button" class="button secondary" data-action="enrollment-confirmation-dismiss">Dismiss</button></div></div></section>`;
}

function formatSeenAgo(elapsedMs:number):string {
  const seconds=Math.max(0,Math.floor(elapsedMs/1000));
  if(seconds<10)return 'Seen just now';
  if(seconds<60)return `Seen ${seconds} seconds ago`;
  const minutes=Math.floor(seconds/60);
  if(minutes<60)return `Seen ${minutes} ${minutes===1?'minute':'minutes'} ago`;
  const hours=Math.floor(minutes/60);
  if(hours<24)return `Seen ${hours} ${hours===1?'hour':'hours'} ago`;
  const days=Math.floor(hours/24);
  return `Seen ${days} ${days===1?'day':'days'} ago`;
}
