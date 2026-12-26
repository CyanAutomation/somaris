import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildBatchScopePreview,batchScopeFromServer,sameBatchScope,positionBatchScopeFromServer} from '../batch-scope.mjs';
import type {ManagedDevice} from '../types.mjs';

const device=(id:string,overrides:Partial<ManagedDevice>={}):ManagedDevice=>({enrollment:{id,label:`Blind ${id}`},availability:'ready',...overrides});

test('position review requires an exact partition of the requested targets',()=>{
 const response={targets:['b','a'],ready_targets:['b'],skipped:[{id:'a',reason:'stale'}]};
 assert.deepEqual(positionBatchScopeFromServer(response,['a','b']),{ready:['b'],skipped:response.skipped});
 assert.throws(()=>positionBatchScopeFromServer({...response,targets:['b']},['a','b']),/target list changed/);
 assert.throws(()=>positionBatchScopeFromServer({...response,ready_targets:['a','b']},['a','b']),/incomplete/);
 assert.throws(()=>positionBatchScopeFromServer({...response,skipped:[]},['a','b']),/incomplete/);
});

test('server preview supplies the exact confirmed membership and exclusions',()=>{
 const preview=batchScopeFromServer({action:'open',room_id:'room',targets:['a','b'],ready_targets:['b'],
  skipped:[{id:'a',label:'A',reason:'already_open'}],labels:{a:'A',b:'B'}},'Room');
 assert.deepEqual(preview.targetIds,['a','b']);
 assert.deepEqual(preview.readyTargets,[{id:'b',label:'B'}]);
 assert.deepEqual(preview.excluded,[{id:'a',label:'A',reason:'already_open'}]);
 assert.equal(preview.roomName,'Room');
});

test('server preview accepts Stop while preserving its scope',()=>{
 const preview=batchScopeFromServer({action:'stop',targets:['a'],ready_targets:['a'],skipped:[],labels:{a:'A'}});
 assert.equal(preview.action,'stop');
 assert.deepEqual(preview.readyTargets,[{id:'a',label:'A'}]);
});

test('local movement previews exclude devices requiring position reconciliation',()=>{
 const devices=[device('uncertain',{movement_reconciliation_required:true}),device('ready')];
 for(const action of ['open','close'] as const){
  const preview=buildBatchScopePreview({action,devices});
  assert.deepEqual(preview.expectedReadyIds,['ready']);
  assert.deepEqual(preview.excluded.map(item=>[item.id,item.reason]),[['uncertain','outcome_uncertain']]);
 }
});

test('batch preview records exact membership, ready targets and exclusion reasons',()=>{
 const preview=buildBatchScopePreview({action:'open',devices:[
  device('ready'),
  device('cooldown',{gatt_readiness:{cooldown_until:'2030-01-01T00:00:00.000Z'}}),
  device('stale',{availability:'stale'}),
 ],now:Date.parse('2029-12-31T00:00:00.000Z')});
 assert.deepEqual(preview.targetIds,['cooldown','ready','stale']);
 assert.deepEqual(preview.expectedReadyIds,['ready']);
 assert.deepEqual(preview.excluded.map(item=>[item.id,item.reason]),[['cooldown','cooldown'],['stale','stale']]);
});

test('batch confirmation is invalidated when scope membership or readiness changes',()=>{
 const before=buildBatchScopePreview({action:'close',roomId:'room-a',devices:[device('one'),device('two',{availability:'stale'})]});
 assert.equal(sameBatchScope(before,buildBatchScopePreview({action:'close',roomId:'room-a',devices:[device('one'),device('two',{availability:'stale'})]})),true);
 assert.equal(sameBatchScope(before,buildBatchScopePreview({action:'close',roomId:'room-a',devices:[device('one')]})),false);
 assert.equal(sameBatchScope(before,buildBatchScopePreview({action:'close',roomId:'room-a',devices:[device('one'),device('two')]})),false);
 assert.equal(sameBatchScope(before,buildBatchScopePreview({action:'close',roomId:'room-b',devices:[device('one'),device('two',{availability:'stale'})]})),false);
});

test('batch preview excludes unsupported and already queued movement actions',()=>{
 const preview=buildBatchScopePreview({action:'close',devices:[
  device('unsupported',{capabilities:{close:false}}),
  device('busy',{gatt_readiness:{status:'connecting'}}),
  device('ready'),
 ]});
 assert.deepEqual(preview.expectedReadyIds,['ready']);
 assert.deepEqual(preview.excluded.map(item=>[item.id,item.reason]),[['busy','busy'],['unsupported','unsupported_action']]);
});

test('batch preview excludes uncertain delivery and redundant actions only from fresh position',()=>{
 const devices=[
  device('uncertain',{gatt_readiness:{status:'outcome_unknown'}}),
  device('already-open',{position:{current_closed_percent:0},position_freshness:'fresh'}),
  device('possibly-open',{position:{current_closed_percent:0},position_freshness:'stale'}),
  device('ready'),
 ];
 const open=buildBatchScopePreview({action:'open',devices});
 const close=buildBatchScopePreview({action:'close',devices});
 assert.deepEqual(open.expectedReadyIds,['possibly-open','ready']);
 assert.deepEqual(open.excluded.map(item=>[item.id,item.reason]),[['already-open','already_open'],['uncertain','outcome_uncertain']]);
 assert.deepEqual(close.expectedReadyIds,['already-open','possibly-open','ready']);
 assert.deepEqual(close.excluded.map(item=>[item.id,item.reason]),[['uncertain','outcome_uncertain']]);
});
