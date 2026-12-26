import {test} from 'node:test';
import assert from 'node:assert/strict';
import {batchFeedbackForScope,renderBatchFeedbackMarkup} from '../batch-feedback.mjs';

test('room results only appear in their own scope',()=>{
 const result={action:'open' as const,status:'rejected',roomId:'bedroom',error:'Blind readiness changed.'};
 assert.equal(batchFeedbackForScope(result),null);
 assert.equal(batchFeedbackForScope(result,'living'),null);
 assert.equal(batchFeedbackForScope(result,'bedroom'),result);
});

test('a rejection displays its reason once with a single period',()=>{
 const markup=renderBatchFeedbackMarkup({action:'open',status:'rejected',error:'Blind readiness changed.'},String,()=> '');
 assert.equal((markup.match(/Blind readiness changed/g)||[]).length,1);
 assert.doesNotMatch(markup,/changed\.\./);
});
