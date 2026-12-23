import type {BlindAction} from './types.mjs';

type BlindControlAction='open'|'close'|'stop'|'set_position'|'set_motor_speed';

interface BlindControlPolicyInput {
 serviceAvailable:boolean;
 deviceAvailable:boolean;
 serviceReason?:string;
 availabilityReason?:string;
 uncertain?:boolean;
 busy?:boolean;
 coolingDown?:boolean;
 cooldownReason?:string;
 calibrationActive?:boolean;
 calibrationReason?:string;
 batchLocked?:boolean;
 restrictionReason?:string;
 currentPositionFresh?:boolean;
 currentClosedPercent?:number|null;
}

export interface BlindControlPolicy {
 canMove:boolean;
 canStop:boolean;
 movementReason:string;
 stopReason:string;
 redundantAction:'open'|'close'|null;
}

export function blindControlReasonId(deviceId:string):string {
 return `control-reason-${deviceId.replace(/[^A-Za-z0-9_-]/g,'-')}-shared`;
}

export function createBlindControlPolicy(input:BlindControlPolicyInput):BlindControlPolicy {
 const canStop=input.serviceAvailable&&input.deviceAvailable;
 const stopReason=unavailableReason(input);
 const redundantAction=input.currentPositionFresh&&input.currentClosedPercent===0
  ?'open'
  :input.currentPositionFresh&&input.currentClosedPercent===100
   ?'close'
   :null;
 const movementReason=input.uncertain?movementRestriction(input):stopReason||movementRestriction(input);
 return {canMove:canStop&&!movementReason,canStop,movementReason,stopReason,redundantAction};
}

function unavailableReason(input:BlindControlPolicyInput):string {
 if(!input.serviceAvailable)return input.serviceReason||'Somaris is disconnected. Reconnect before sending commands.';
 if(!input.deviceAvailable)return input.availabilityReason||'Controls are unavailable until this blind is ready.';
 return '';
}

function movementRestriction(input:BlindControlPolicyInput):string {
 const priorityReasons:Array<[boolean|undefined,string]>=[
  [input.uncertain,'The command outcome is uncertain. Movement is locked until a newer position is reported.'],
  [input.busy,input.restrictionReason||'A command is in progress. Stop remains available.'],
  [input.coolingDown,input.cooldownReason||'Movement is paused until the Bluetooth cooldown ends. Stop remains available.'],
  [input.calibrationActive,input.calibrationReason||'Endpoint calibration is active. Normal movement is paused until calibration ends.'],
  [input.batchLocked,input.restrictionReason||'Movement is paused while the whole-home command finishes.'],
 ];
 return priorityReasons.find(([active])=>active)?.[1]||'';
}

export function blindActionAllowed(policy:BlindControlPolicy,action:BlindControlAction):boolean {
 if(action==='stop')return policy.canStop;
 if(!policy.canMove)return false;
 return action!=='open'&&action!=='close'||policy.redundantAction!==action;
}

export function blindCommandAllowed(policy:BlindControlPolicy,action:BlindAction,canSetPosition:boolean,busy:boolean):boolean {
 if(action==='open'||action==='close')return blindActionAllowed(policy,action);
 if(action==='stop')return policy.canStop;
 if(action.startsWith('calibration_'))return policy.canStop&&!busy;
 if(action==='set_position')return policy.canMove&&canSetPosition;
 return policy.canMove;
}

export function positionKeyboardValue(current:number,key:string,shift:boolean):number|null {
 const step=shift?10:1;
 if(key==='ArrowUp'||key==='ArrowRight')return current+step;
 if(key==='ArrowDown'||key==='ArrowLeft')return current-step;
 if(key==='Home')return 0;
 if(key==='End')return 100;
 return null;
}

export function blindActionReason(policy:BlindControlPolicy,action:BlindControlAction):string {
 if(action==='stop')return policy.canStop?'':policy.stopReason;
 if(policy.movementReason)return policy.movementReason;
 return action===policy.redundantAction?`Already reported ${action==='open'?'open':'closed'}.`:'';
}
