import {escapeHtml} from './escape.mjs';

type StatusTone = ''|'warn'|'bad'|'good'|'success'|'error';

export function connectionIsBlocked(serviceError:string|null,online:boolean):boolean {
 return !online||!!serviceError;
}

export function blindRefreshFeedback(label:string,availability:string|undefined):{message:string;tone:'success'|'warning'} {
 if(availability==='ready')return {message:`Status refreshed for ${label}.`,tone:'success'};
 const reason=availability==='not_seen'?'still not seen':availability==='stale'?'still reporting stale discovery data':'still unavailable';
 return {message:`${label} is ${reason}. Check the blind locally or try again.`,tone:'warning'};
}

export function failureWasSuperseded(failedAt:string|null|undefined,acknowledgedAt:string|null|undefined):boolean {
 const failed=Date.parse(failedAt||'');
 const acknowledged=Date.parse(acknowledgedAt||'');
 return Number.isFinite(failed)&&Number.isFinite(acknowledged)&&acknowledged>failed;
}

export function renderBatchUndoReview(scope:string,rows:readonly {label:string;position:number;reason?:string}[],checking=false,notice=''):string {
 const ready=rows.filter(row=>!row.reason).length;
 const list=rows.map(row=>`<li><strong>${escapeHtml(row.label)}</strong> · ${row.position}% closed${row.reason?` · Skipped: ${escapeHtml(row.reason.replaceAll('_',' '))}`:''}</li>`).join('');
 const retry=notice&&!rows.length&&!checking?'<button type="button" class="button secondary" data-action="batch-undo-recheck">Recheck targets</button>':'';
 return `<div class="review-dialog__body"><h1 id="batch-undo-heading" tabindex="-1">Restore previous targets</h1><p>Review the previous targets for ${escapeHtml(scope)}. Sending these commands may move the blinds.</p>${checking?'<p role="status">Checking current availability…</p>':`<ul>${list}</ul>`}${notice?`<p class="message warn" role="status">${escapeHtml(notice)}</p>`:''}<div class="review-dialog__actions"><button type="button" class="button secondary" data-action="batch-undo-cancel">Cancel</button>${retry}<button type="button" class="button" data-action="batch-undo-confirm"${checking||!ready?' disabled':''}>Restore ${ready} targets</button></div></div>`;
}

export interface PwaStatus {
 registration:'insecure'|'unsupported'|'registering'|'ready'|'failed';
 standalone:boolean;
 installAvailable:boolean;
 ios:boolean;
 updateFailed?:boolean;
}

export function renderPwaStatus(status:PwaStatus):string {
 const descriptions:Record<PwaStatus['registration'],string>={
  insecure:'This address is not a secure context. Use a trusted HTTPS address to enable installation.',
  unsupported:'This browser does not support service workers.',
  registering:'Checking installation support…',
  ready:'The application shell is registered. Controls require a live connection to Somaris.',
  failed:'The application shell could not be registered. Check the connection and try again.',
 };
 const install=status.standalone?'<p>Somaris is running as an installed app.</p>':
  status.installAvailable?'<button type="button" class="button" data-action="pwa-install">Install Somaris</button>':
  status.registration==='ready'?`<p>${status.ios?'In Safari, use Share, then Add to Home Screen.':'Use your browser’s install or Add to Home Screen option when available.'}</p>`:'';
 const retry=status.registration==='failed'||status.updateFailed?'<button type="button" class="button secondary" data-action="pwa-retry">Retry installation setup</button>':'';
 const update=status.updateFailed?'<p class="message warn" role="status">The latest app update could not be installed. The current shell remains available.</p>':'';
 return `<section class="settings-network-note pwa-status" aria-labelledby="pwa-heading"><h3 id="pwa-heading">App installation</h3><p role="status">${escapeHtml(descriptions[status.registration])}</p>${update}${install}${retry}</section>`;
}

export function renderEvidenceTimeline(items:readonly {label:string;detail?:string;at?:string|null}[]):string {
 if(!items.length)return '<p class="subtle">No command history is available.</p>';
 return `<ol class="evidence-timeline">${items.map(item=>{
  const time=item.at&&Number.isFinite(Date.parse(item.at))?new Date(item.at):null;
  return `<li><strong>${escapeHtml(item.label)}</strong>${item.detail?`<span>${escapeHtml(item.detail)}</span>`:''}${time?`<time datetime="${time.toISOString()}">${escapeHtml(time.toLocaleString())}</time>`:''}</li>`;
 }).join('')}</ol>`;
}

export function renderDiagnosticDisclosure(items:readonly {id:string;label:string;value:string}[]):string {
 const rows=items.filter(item=>/^[a-z][a-z0-9-]*$/.test(item.id)).map(item=>
  `<div class="diagnostic-row"><span>${escapeHtml(item.label)}</span><code id="${item.id}">${escapeHtml(item.value)}</code><button type="button" class="button secondary" data-action="copy-diagnostic:${item.id}" aria-label="Copy ${escapeHtml(item.label)}">Copy</button></div>`);
 return rows.length?`<details class="disclosure diagnostic-disclosure"><summary class="disclosure__trigger">Technical identifiers</summary><div class="disclosure__content">${rows.join('')}</div></details>`:'';
}

export function renderStatusMessage({message,role='status',tone='',dataAttribute}: {
 message:string;
 role?:'status'|'alert';
 tone?:StatusTone;
 dataAttribute?:string;
}):string {
 const safeDataAttribute=dataAttribute&&/^data-[a-z0-9-]+$/.test(dataAttribute)?` ${dataAttribute}=""`:'';
 const safeTone=tone?` message ${escapeHtml(tone)}`:'';
 return `<p class="notice${safeTone}" role="${role}"${safeDataAttribute}>${escapeHtml(message)}</p>`;
}

export function renderSharedDescription({id,message,className='control-reason'}:{id:string;message:string;className?:string}):string {
 const classes=className.split(/\s+/).filter(Boolean).map(escapeHtml).join(' ');
 return `<span class="${classes}" id="${escapeHtml(id)}">${escapeHtml(message)}</span>`;
}

export function renderFreshness({label,value,error,attribute,now=Date.now()}: {
 label:string;
 value:string|null;
 error:string|null;
 attribute:string;
 now?:number;
}):string {
 const timestamp=value&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
 const status=timestamp
  ?`Last successful update <time datetime="${escapeHtml(timestamp)}" data-freshness="${escapeHtml(attribute)}">${escapeHtml(new Date(timestamp).toLocaleString())}</time>.`
  :`No successful ${escapeHtml(label.toLowerCase())} update has been recorded.`;
 const age=timestamp?` <span class="health-freshness__age">${escapeHtml(relativeTimeLabel(timestamp,now))}</span>`:'';
 const failure=error?` <span class="health-refresh-error">Latest check failed: ${escapeHtml(error)}</span>`:'';
 return `<span class="health-freshness__label">${escapeHtml(label)}:</span> ${status}${age}${failure}`;
}

function relativeTimeLabel(value:string,now:number):string {
 const seconds=Math.max(0,Math.floor((now-Date.parse(value))/1000));
 if(!Number.isFinite(seconds))return 'Time unavailable';
 if(seconds<60)return 'just now';
 if(seconds<3600){const minutes=Math.floor(seconds/60);return `${minutes} min ago`;}
 if(seconds<86400){const hours=Math.floor(seconds/3600);return `${hours} ${hours===1?'hour':'hours'} ago`;}
 const days=Math.floor(seconds/86400);
 return `${days} ${days===1?'day':'days'} ago`;
}
