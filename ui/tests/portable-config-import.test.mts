import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PortableConfigImportSession} from '../portable-config-import.mjs';
import type {PortableConfigPreview, PortableConfiguration} from '../types.mjs';
import type {PortableConfigImportFile} from '../portable-config-import.mjs';

const firstConfiguration:PortableConfiguration={
 format:'somaris-config',version:1,settings:{log_level:'warn'},rooms:[{id:'room-a',name:'First room'}],
};
const secondConfiguration:PortableConfiguration={
 format:'somaris-config',version:1,settings:{log_level:'debug'},rooms:[{id:'room-b',name:'Second room'}],
};

function file(name:string,configuration:PortableConfiguration):PortableConfigImportFile {
 return {name,text:async()=>JSON.stringify(configuration)};
}

function previewFor(name:string):PortableConfigPreview {
 return {
  setting_changes:[{key:'log_level',current:'info',imported:name,requires_restart:false}],
  rooms_added:[],rooms_renamed:[],skipped_environment_settings:[],pending_restart:[],
 };
}

function deferred<T>() {
 let resolve!:(value:T)=>void;
 let reject!:(reason?:unknown)=>void;
 const promise=new Promise<T>((done,fail)=>{resolve=done;reject=fail;});
 return {promise,resolve,reject};
}

test('a delayed preview for the first file cannot replace or apply after selecting the second file',async()=>{
 const session=new PortableConfigImportSession();
 const delayedFirstPreview=deferred<{data:unknown;etag:string|null}>();
 let firstPreviewStarted!:()=>void;
 const firstStarted=new Promise<void>(resolve=>{firstPreviewStarted=resolve;});

 session.selectFile(file('first.json',firstConfiguration));
 const firstAttempt=session.preview(
  async()=>'etag-current-first',
  async()=>{firstPreviewStarted();return delayedFirstPreview.promise;},
  error=>String(error),
 );
 await firstStarted;

 session.selectFile(file('second.json',secondConfiguration));
 assert.equal(session.snapshot.canApply,false);
 assert.equal(session.snapshot.preview,null);

 const secondOutcome=await session.preview(
  async()=>'etag-current-second',
  async configuration=>{
   assert.deepEqual(configuration,secondConfiguration);
   return {data:previewFor('debug'),etag:'etag-preview-second'};
  },
  error=>String(error),
 );
 assert.equal(secondOutcome,'ready');
 assert.equal(session.snapshot.canApply,true);
 assert.equal(session.snapshot.fileName,'second.json');
 assert.equal(session.snapshot.preview?.setting_changes[0]?.imported,'debug');

 delayedFirstPreview.resolve({data:previewFor('warn'),etag:'etag-preview-first'});
 assert.equal(await firstAttempt,'stale');
 assert.equal(session.snapshot.fileName,'second.json');
 assert.equal(session.snapshot.preview?.setting_changes[0]?.imported,'debug');
 assert.deepEqual(session.currentApply(),{
  configuration:secondConfiguration,
  etag:'etag-preview-second',
  fileName:'second.json',
 });
});

test('selecting another file clears a ready preview and apply request',async()=>{
 const session=new PortableConfigImportSession();
 session.selectFile(file('first.json',firstConfiguration));
 assert.equal(await session.preview(
  async()=>'etag-current-first',
  async()=>({data:previewFor('warn'),etag:'etag-preview-first'}),
  error=>String(error),
 ),'ready');
 assert.equal(session.snapshot.canApply,true);

 session.selectFile(file('second.json',secondConfiguration));
 assert.equal(session.snapshot.preview,null);
 assert.equal(session.snapshot.canApply,false);
 assert.equal(session.currentApply(),null);
});

test('an old preview error cannot override the newer file state',async()=>{
 const session=new PortableConfigImportSession();
 const delayedFailure=deferred<{data:unknown;etag:string|null}>();
 let firstPreviewStarted!:()=>void;
 const firstStarted=new Promise<void>(resolve=>{firstPreviewStarted=resolve;});

 session.selectFile(file('first.json',firstConfiguration));
 const firstAttempt=session.preview(
  async()=>'etag-current-first',
  async()=>{firstPreviewStarted();return delayedFailure.promise;},
  error=>String(error),
 );
 await firstStarted;

 session.selectFile(file('second.json',secondConfiguration));
 delayedFailure.reject(new Error('old request failed'));
 assert.equal(await firstAttempt,'stale');
 assert.equal(session.snapshot.error,null);
 assert.equal(session.snapshot.canApply,false);
});
