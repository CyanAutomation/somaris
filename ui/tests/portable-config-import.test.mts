import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PortableConfigImportSession, createGitHubRawConfigSource} from '../portable-config-import.mjs';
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

test('a version 2 file is previewed and its exact parsed configuration is retained for apply',async()=>{
 const session=new PortableConfigImportSession();
 const configuration={
  format:'somaris-config',version:2,settings:{log_level:'debug'},rooms:[],
  ui:{theme:'dark',display_mode:'panel'},
 } as const;
 session.selectFile(file('somaris-config-v2.json',configuration as unknown as PortableConfiguration));
 assert.equal(await session.preview(
  async()=>'etag-v2',
  async imported=>({data:previewFor('debug'),etag:'etag-v2-preview'}),
  error=>String(error),
 ),'ready');
 assert.deepEqual(session.currentApply()?.configuration,configuration);
});

test('GitHub file links normalize to public raw HTTPS URLs and fetch without credentials or redirects',async()=>{
 const urls=[
  ['https://github.com/example/somaris-config/blob/main/config.json','https://raw.githubusercontent.com/example/somaris-config/main/config.json'],
  ['https://github.com/example/somaris-config/blob/0123456789abcdef/config/somaris.json?raw=1','https://raw.githubusercontent.com/example/somaris-config/0123456789abcdef/config/somaris.json'],
  ['https://github.com/example/somaris-config/raw/main/config.json','https://raw.githubusercontent.com/example/somaris-config/main/config.json'],
  ['https://raw.githubusercontent.com/example/somaris-config/main/config.json','https://raw.githubusercontent.com/example/somaris-config/main/config.json'],
 ] as const;
 for(const [input,expectedUrl] of urls){
  let receivedUrl='';
  let receivedOptions:RequestInit|undefined;
  const source=createGitHubRawConfigSource(input,async(request,init)=>{
   receivedUrl=String(request);
   receivedOptions=init;
   return new Response('{"format":"somaris-config","version":2}',{
    status:200,headers:{'Content-Type':'text/plain','Content-Length':'39'},
   });
  });
  assert.equal(source.name,expectedUrl);
  assert.equal(await source.text(),'{"format":"somaris-config","version":2}');
  assert.equal(receivedUrl,expectedUrl);
  assert.equal(receivedOptions?.mode,'cors');
  assert.equal(receivedOptions?.credentials,'omit');
  assert.equal(receivedOptions?.redirect,'error');
  assert.equal(receivedOptions?.referrerPolicy,'no-referrer');
 }
});

test('GitHub source rejects local, insecure, credentialed, ambiguous, and unsafe URLs before fetching',()=>{
 for(const url of [
  'http://raw.githubusercontent.com/example/repo/main/config.json',
  'https://user@raw.githubusercontent.com/example/repo/main/config.json',
  'https://raw.githubusercontent.com/example/repo/main/config.json?token=secret',
  'https://github.com/example/repo/blob/main/config.json?token=secret',
  'https://github.com/example/repo/tree/main/config.json',
  'https://github.com.example.invalid/example/repo/blob/main/config.json',
  'https://raw.githubusercontent.com.example.invalid/example/repo/main/config.json',
 ]){
  assert.throws(()=>createGitHubRawConfigSource(url,async()=>new Response('{}')));
 }
});

test('GitHub raw source enforces the response size bound',async()=>{
 const source=createGitHubRawConfigSource(
  'https://raw.githubusercontent.com/example/repo/main/config.json',
  async()=>new Response('x'.repeat(1_048_577),{status:200}),
 );
 await assert.rejects(source.text(),/exceeds 1 MiB/i);
});

test('GitHub raw source rejects an HTML response before parsing it as configuration',async()=>{
 const source=createGitHubRawConfigSource(
  'https://raw.githubusercontent.com/example/repo/main/config.json',
  async()=>new Response('<html>Not found</html>',{headers:{'content-type':'text/html; charset=utf-8'}}),
 );
 await assert.rejects(source.text(),/did not return a JSON or plain-text file/i);
});

test('a no-op preview remains reviewable but cannot be applied',async()=>{
 const session=new PortableConfigImportSession();
 const noChanges:PortableConfigPreview={
  setting_changes:[],rooms_added:[],rooms_renamed:[],skipped_environment_settings:['simulator_enabled'],
  pending_restart:['adapter_concurrency'],
 };
 session.selectFile(file('no-op.json',firstConfiguration));
 assert.equal(await session.preview(
  async()=>'etag-no-op',
  async()=>({data:noChanges,etag:'etag-preview-no-op'}),
  error=>String(error),
 ),'ready');
 assert.ok(session.snapshot.preview);
 assert.equal(session.snapshot.canApply,false);
 assert.equal(session.snapshot.state,'preview');
 assert.equal(session.currentApply(),null);
});

test('browser-only appearance changes make an otherwise empty preview applicable',async()=>{
 const session=new PortableConfigImportSession();
 const browserOnly:PortableConfigPreview={
  setting_changes:[],rooms_added:[],rooms_renamed:[],skipped_environment_settings:[],pending_restart:[],
  ui_changes:[{key:'theme',current:'auto',imported:'dark'}],
 };
 session.selectFile(file('appearance.json',firstConfiguration));
 assert.equal(await session.preview(
  async()=>'etag-browser-only',
  async()=>({data:browserOnly,etag:'etag-preview-browser-only'}),
  error=>String(error),
 ),'ready');
 assert.equal(session.snapshot.canApply,true);
 assert.equal(session.currentApply()?.fileName,'appearance.json');
});

test('a failure after preview clears stale applicability while keeping the selected source',async()=>{
 const session=new PortableConfigImportSession();
 session.selectFile(file('selected.json',firstConfiguration));
 assert.equal(await session.preview(
  async()=>'etag-current',
  async()=>({data:previewFor('debug'),etag:'etag-preview'}),
  error=>String(error),
 ),'ready');
 assert.equal(session.snapshot.canApply,true);

 session.setError('Configuration import failed: Sign in as the Somaris administrator.');

 assert.equal(session.snapshot.fileName,'selected.json');
 assert.equal(session.snapshot.preview,null);
 assert.equal(session.snapshot.canApply,false);
 assert.equal(session.snapshot.state,'failed');
 assert.equal(session.currentApply(),null);
});

test('import session follows applying and applied states and reports its result',async()=>{
 const session=new PortableConfigImportSession();
 session.selectFile(file('change.json',firstConfiguration));
 await session.preview(async()=>'etag',async()=>({data:previewFor('debug'),etag:'etag-preview'}),error=>String(error));
 assert.equal(session.beginApply(),true);
 assert.equal(session.snapshot.state,'applying');
 assert.equal(session.beginApply(),false,'an import already in flight cannot start again');
 assert.equal(session.snapshot.state,'applying');
 assert.equal(session.currentApply()?.etag,'etag-preview','the approved preview survives the duplicate attempt');
 session.completeApply('Service settings imported.');
 assert.equal(session.snapshot.state,'applied');
 assert.equal(session.snapshot.fileName,null);
 assert.equal(session.snapshot.resultMessage,'Service settings imported.');
});

test('expired administrator sessions clear preview capability but retain the selected source',async()=>{
 const session=new PortableConfigImportSession();
 session.selectFile(file('kept.json',firstConfiguration));
 await session.preview(async()=>'etag',async()=>({data:previewFor('debug'),etag:'etag-preview'}),error=>String(error));
 session.setError('Your administrator session expired.',true);
 assert.equal(session.snapshot.state,'session-expired');
 assert.equal(session.snapshot.fileName,'kept.json');
 assert.equal(session.snapshot.preview,null);
 assert.equal(session.currentApply(),null);
});
