import type {BatchOperation, BatchResponse} from './types.mjs';

export interface BatchFeedbackView {
  id?: string | null;
  action?: BatchOperation;
  status?: string;
  data?: Partial<BatchResponse> | null;
  error?: string | null;
  roomId?:string;
  submittedAt?:string;
  target_count?: number;
  acknowledged_count?: number;
  failed_count?: number;
  pending_count?: number;
  skipped_count?: number;
  skipped?: BatchResponse['skipped'];
  targets?: BatchResponse['targets'];
}

export function batchFeedbackForScope<T extends BatchFeedbackView>(batch:T|null|undefined,roomId?:string):T|null {
 return batch&&(batch.roomId||undefined)===(roomId||undefined)?batch:null;
}

interface BatchFeedbackMessage {
  text: string;
  tone: 'warn' | '';
}

type EscapeHtml = (value: unknown) => string;
type RetryButtonRenderer = (options: {label: string; action: string; variant?: string}) => string;

const batchFailureStatuses = new Set(['connection_failed', 'deferred', 'write_failed', 'outcome_unknown', 'expired', 'cancelled']);
const batchSkipLabels: Record<string, string> = {
  not_seen:'not seen recently',
  stale:'stale observation',
  ambiguous:'ambiguous device',
  cooldown:'movement cooldown',
  calibration_active:'calibration active',
  busy:'command in progress',
  unsupported_action:'action unavailable',
};

function runningBatchFeedback(action: BatchOperation | undefined, data: BatchFeedbackView): BatchFeedbackMessage {
  const acknowledged = data.acknowledged_count || 0;
  const total = data.target_count || 0;
  const failedCount = data.failed_count || 0;
  const pending = data.pending_count || 0;
  const movement = action === 'set_position' ? 'Position' : action === 'close' ? 'Close' : 'Open';
  const failed = failedCount ? `${failedCount} failed, ` : '';
  return {
    text:`${movement} commands acknowledged for ${acknowledged} of ${total} ready blinds; ${failed}${pending} pending. Movement may continue until position feedback confirms each blind's state.`,
    tone:'',
  };
}

function batchFeedbackMessage(
  action: BatchOperation | undefined,
  status: string | undefined,
  data: BatchFeedbackView,
): BatchFeedbackMessage | null {
  const actionLabel = action === 'set_position' ? 'Position' : action === 'close' ? 'Close' : 'Open';
 return terminalBatchFeedback(actionLabel,status,data)||progressBatchFeedback(action,actionLabel,status,data);
}

function terminalBatchFeedback(actionLabel:string,status:string|undefined,data:BatchFeedbackView):BatchFeedbackMessage|null {
 const acknowledged=data.acknowledged_count||0;
 const total=data.target_count||0;
 const failed=data.failed_count||0;
 if(status==='completed')return {text:`${actionLabel} commands acknowledged for ${acknowledged} of ${total} ready blinds. Position feedback is still needed to confirm movement.`,tone:''};
 if(status==='partial')return {text:`${actionLabel} commands acknowledged for ${acknowledged} of ${total} ready blinds; ${failed} failed. Check each reported position before trying again.`,tone:'warn'};
 if(status==='failed')return {text:`${actionLabel} batch had ${failed} failed commands and ${acknowledged} of ${total} acknowledgements. No movement is confirmed by the command result.`,tone:'warn'};
 return null;
}

function progressBatchFeedback(action:BatchOperation|undefined,actionLabel:string,status:string|undefined,data:BatchFeedbackView):BatchFeedbackMessage|null {
 switch(status){
  case 'submitting':return {text:`Sending ${actionLabel.toLowerCase()} commands to ready blinds…`,tone:''};
  case 'checking':return {text:`Checking the ${actionLabel.toLowerCase()} batch…`,tone:''};
  case 'outcome_unknown':return {text:`The ${actionLabel.toLowerCase()} batch result is unknown. Check its status before starting another batch.`,tone:'warn'};
  case 'queued':return {text:`${actionLabel} batch queued for ${data.target_count||0} ready blinds.`,tone:''};
  case 'running':return runningBatchFeedback(action,data);
  case 'rejected':return {text:`Could not start the ${actionLabel.toLowerCase()} batch${batchErrorSuffix(data)}.`,tone:'warn'};
  default:return null;
 }
}

function batchErrorSuffix(data:BatchFeedbackView):string {
 return data.error?`: ${data.error.trim().replace(/[.!?]+$/,'')}`:'';
}

function skippedBatchMarkup(items: BatchFeedbackView['skipped'], escapeHtml: EscapeHtml): string {
  if (!items?.length) return '';
  const rows = items.map(item => {
    const status = batchSkipLabels[item.availability ?? ''] || item.availability || 'unavailable';
    return `<li>${escapeHtml(item.label)} · ${escapeHtml(status)}</li>`;
  }).join('');
  return `<div class="batch-skipped"><span>Skipped blinds</span><ul>${rows}</ul></div>`;
}

function failedBatchMarkup(targets: BatchFeedbackView['targets'], escapeHtml: EscapeHtml): string {
  const failures = targets?.filter(target => batchFailureStatuses.has(target.status)) ?? [];
  if (!failures.length) return '';
  const rows = failures.map(item => `<li>${escapeHtml(item.label)} · ${escapeHtml(item.status.replaceAll('_', ' '))}</li>`).join('');
  return `<div class="batch-failures"><span>Unsuccessful blinds</span><ul>${rows}</ul></div>`;
}

function batchFeedbackActions(batch:BatchFeedbackView,status:string|undefined,renderButton:RetryButtonRenderer):string {
 if(status==='outcome_unknown')return renderButton({label:batch.id?'Check batch status':'Retry original request',action:'batch:check',variant:'secondary'});
 if(status==='rejected'||status==='failed')return renderButton({label:'Dismiss result',action:'dismiss-batch',variant:'secondary'});
 return '';
}

function batchFeedbackTimestamp(at:string|undefined,status:string|undefined,escapeHtml:EscapeHtml):string {
 if(!at||!Number.isFinite(Date.parse(at))||!['rejected','failed','outcome_unknown'].includes(status||''))return '';
 const date=new Date(at);
 return `<time class="subtle" datetime="${date.toISOString()}">Requested ${escapeHtml(date.toLocaleString())}</time>`;
}

function batchErrorDetail(error:string|null|undefined,status:string|undefined,escapeHtml:EscapeHtml):string {
 if(!error||!['outcome_unknown','failed'].includes(status||''))return '';
 return `<span class="subtle">${escapeHtml(error)}</span>`;
}

export function renderBatchFeedbackMarkup(
  batch: BatchFeedbackView | null | undefined,
  escapeHtml: EscapeHtml,
  renderButton: RetryButtonRenderer,
): string {
  if (!batch) return '';
  const data: BatchFeedbackView = {...batch,...batch.data,error:batch.error||batch.data?.error};
  const action = batch.action || data.action;
  const status = batch.status || data.status;
  const content = batchFeedbackMessage(action, status, data);
  if (!content) return '';
  const timestamp=batchFeedbackTimestamp(batch.submittedAt,status,escapeHtml);
  const errorDetail=batchErrorDetail(batch.error||data.error,status,escapeHtml);
  const actions=batchFeedbackActions(batch,status,renderButton);
  return `<div class="batch-feedback${content.tone ? ` batch-feedback--${content.tone}` : ''}" role="status" aria-live="polite"><p>${escapeHtml(content.text)}</p>${timestamp}${errorDetail}${skippedBatchMarkup(data.skipped,escapeHtml)}${failedBatchMarkup(data.targets,escapeHtml)}${actions}</div>`;
}
