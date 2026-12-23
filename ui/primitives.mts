import {escapeHtml} from './escape.mjs';

type StatusTone = ''|'warn'|'bad'|'good'|'success'|'error';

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
