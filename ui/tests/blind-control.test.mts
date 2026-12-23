import {test} from 'node:test';
import assert from 'node:assert/strict';
import {blindActionAllowed,blindCommandAllowed,createBlindControlPolicy,positionKeyboardValue} from '../blind-control.mjs';

const ready={serviceAvailable:true,deviceAvailable:true,currentPositionFresh:false,currentClosedPercent:null};

test('movement restrictions block movement while preserving Stop when the service can control the blind',()=>{
 for(const input of [
  {...ready,busy:true},
  {...ready,uncertain:true},
  {...ready,coolingDown:true},
  {...ready,calibrationActive:true},
  {...ready,batchLocked:true},
 ]){
  const policy=createBlindControlPolicy(input);
  assert.equal(blindActionAllowed(policy,'open'),false);
  assert.equal(blindActionAllowed(policy,'set_position'),false);
  assert.equal(blindActionAllowed(policy,'stop'),true);
 }
});

test('fresh position alone disables only the redundant endpoint action',()=>{
 const open=createBlindControlPolicy({...ready,currentPositionFresh:true,currentClosedPercent:0});
 assert.equal(blindActionAllowed(open,'open'),false);
 assert.equal(blindActionAllowed(open,'close'),true);
 const stale=createBlindControlPolicy({...ready,currentPositionFresh:false,currentClosedPercent:0});
 assert.equal(blindActionAllowed(stale,'open'),true);
});

test('Stop is unavailable only when Somaris or the device cannot accept controls',()=>{
 assert.equal(blindActionAllowed(createBlindControlPolicy({...ready,serviceAvailable:false}), 'stop'),false);
 assert.equal(blindActionAllowed(createBlindControlPolicy({...ready,deviceAvailable:false}), 'stop'),false);
});

test('uncertain command status takes priority over availability while Stop keeps its availability reason',()=>{
 const policy=createBlindControlPolicy({...ready,deviceAvailable:false,availabilityReason:'The last Bluetooth observation is stale.',uncertain:true});
 assert.equal(policy.canMove,false);
 assert.equal(policy.canStop,false);
 assert.match(policy.movementReason,/outcome is uncertain/i);
 assert.match(policy.stopReason,/last Bluetooth observation is stale/i);
});

test('command gate applies capability and calibration rules without blocking Stop',()=>{
 const policy=createBlindControlPolicy(ready);
 assert.equal(blindCommandAllowed(policy,'set_position',false,false),false);
 assert.equal(blindCommandAllowed(policy,'set_position',true,false),true);
 assert.equal(blindCommandAllowed(policy,'calibration_start',true,true),false);
 assert.equal(blindCommandAllowed(policy,'calibration_start',true,false),true);
 assert.equal(blindCommandAllowed(createBlindControlPolicy({...ready,busy:true}),'stop',false,true),true);
});

test('position keyboard helper maps supported keys and modifiers',()=>{
 assert.equal(positionKeyboardValue(20,'ArrowRight',false),21);
 assert.equal(positionKeyboardValue(20,'ArrowLeft',true),10);
 assert.equal(positionKeyboardValue(20,'Home',false),0);
 assert.equal(positionKeyboardValue(20,'End',false),100);
 assert.equal(positionKeyboardValue(20,'Escape',false),null);
});
