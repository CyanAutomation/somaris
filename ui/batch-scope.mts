import type {BatchAction,ManagedDevice} from './types.mjs';

interface BatchScopeExclusion {
 id:string;
 label:string;
 reason:string;
}

type BatchScopeAction=BatchAction|'stop';

export interface PositionBatchScope {
 ready:string[];
 skipped:Array<{id:string;reason:string}>;
}

export function positionBatchScopeFromServer(
 response:{targets:string[];ready_targets:string[];skipped:Array<{id:string;reason:string}>},
 expectedIds:readonly string[],
):PositionBatchScope {
 const expected=[...expectedIds].sort();
 if(!Array.isArray(response.targets)||!Array.isArray(response.ready_targets)||!Array.isArray(response.skipped)
   ||JSON.stringify([...response.targets].sort())!==JSON.stringify(expected))throw new Error('The target list changed.');
 const ready=[...response.ready_targets].sort();
 const accounted=[...ready,...response.skipped.map(item=>item.id)].sort();
 if(accounted.length!==expected.length||accounted.some((id,index)=>id!==expected[index])
   ||new Set(accounted).size!==accounted.length)throw new Error('The availability response is incomplete.');
 return {ready,skipped:response.skipped};
}

export interface BatchScopePreview<Action extends BatchScopeAction=BatchAction> {
 action:Action;
 roomId?:string;
 roomName?:string;
 targetIds:string[];
 expectedReadyIds:string[];
 readyTargets:Array<{id:string;label:string}>;
 excluded:BatchScopeExclusion[];
 checking?:boolean;
 notice?:string;
}

export interface ServerBatchScope<Action extends BatchScopeAction=BatchScopeAction> {
 action:Action;
 room_id?:string|null;
 targets:string[];
 ready_targets:string[];
 skipped:BatchScopeExclusion[];
 labels:Record<string,string>;
}

export function batchScopeFromServer<Action extends BatchScopeAction>(scope:ServerBatchScope<Action>,roomName?:string):BatchScopePreview<Action> {
 if(!['open','close','stop'].includes(scope.action)||!Array.isArray(scope.targets)||!Array.isArray(scope.ready_targets)
  ||!Array.isArray(scope.skipped)||!scope.labels)throw new Error('Invalid batch preview.');
 const targetIds=[...scope.targets].sort();
 const expectedReadyIds=[...scope.ready_targets].sort();
 const accounted=[...expectedReadyIds,...scope.skipped.map(item=>item.id)].sort();
 if(new Set(targetIds).size!==targetIds.length||accounted.length!==targetIds.length
  ||accounted.some((id,index)=>id!==targetIds[index])||new Set(accounted).size!==accounted.length)throw new Error('Invalid batch preview membership.');
 return {action:scope.action,roomId:scope.room_id||undefined,roomName,targetIds,expectedReadyIds,
  readyTargets:expectedReadyIds.map(id=>({id,label:scope.labels[id]||id})),excluded:[...scope.skipped].sort((a,b)=>a.id.localeCompare(b.id))};
}

function exclusionReason(device:ManagedDevice,action:BatchAction,now:number):string {
 if(device.batch_eligibility&&action in device.batch_eligibility)return device.batch_eligibility[action]||'';
 const restrictions=[
  availabilityRestriction(device),
  actionRestriction(device,action),
  readinessRestriction(device),
  calibrationRestriction(device),
  cooldownRestriction(device,now),
  redundantActionRestriction(device,action),
 ];
 return restrictions.find(Boolean)||'';
}

function availabilityRestriction(device:ManagedDevice):string {
 return device.availability==='ready'?'':device.availability||'unavailable';
}

function actionRestriction(device:ManagedDevice,action:BatchAction):string {
 return device.capabilities?.[action]===false?'unsupported_action':'';
}

function readinessRestriction(device:ManagedDevice):string {
 if(device.movement_reconciliation_required)return 'outcome_uncertain';
 const status=device.gatt_readiness?.status;
 if(status==='outcome_unknown'||status==='write_failed')return 'outcome_uncertain';
 return status==='queued'||status==='connecting'?'busy':'';
}

function calibrationRestriction(device:ManagedDevice):string {
 return device.calibration_mode_active===true?'calibration_active':'';
}

function cooldownRestriction(device:ManagedDevice,now:number):string {
 const cooldownUntil=Date.parse(device.gatt_readiness?.cooldown_until||'');
 return Number.isFinite(cooldownUntil)&&cooldownUntil>now?'cooldown':'';
}

function redundantActionRestriction(device:ManagedDevice,action:BatchAction):string {
 if(device.position_freshness!=='fresh')return '';
 const current=device.position?.current_closed_percent;
 if(action==='open'&&current===0)return 'already_open';
 if(action==='close'&&current===100)return 'already_closed';
 return '';
}

export function buildBatchScopePreview({action,devices,roomId,roomName,now=Date.now()}:{action:BatchAction;devices:readonly ManagedDevice[];roomId?:string;roomName?:string;now?:number}):BatchScopePreview {
 const members=[...devices].sort((left,right)=>left.enrollment.id.localeCompare(right.enrollment.id));
 const targetIds=members.map(device=>device.enrollment.id);
 const expectedReadyIds:string[]=[];
 const readyTargets:Array<{id:string;label:string}>=[];
 const excluded:BatchScopeExclusion[]=[];
 for(const device of members){
  const reason=exclusionReason(device,action,now);
  if(reason)excluded.push({id:device.enrollment.id,label:device.enrollment.label||'Blind',reason});
  else {expectedReadyIds.push(device.enrollment.id);readyTargets.push({id:device.enrollment.id,label:device.enrollment.label||'Blind'});}
 }
 return {action,roomId,roomName,targetIds,expectedReadyIds,readyTargets,excluded};
}

export function sameBatchScope(left:BatchScopePreview<BatchScopeAction>,right:BatchScopePreview<BatchScopeAction>):boolean {
 return left.action===right.action&&left.roomId===right.roomId&&left.targetIds.length===right.targetIds.length&&
  left.expectedReadyIds.length===right.expectedReadyIds.length&&
  left.targetIds.every((id,index)=>id===right.targetIds[index])&&
  left.expectedReadyIds.every((id,index)=>id===right.expectedReadyIds[index]);
}
