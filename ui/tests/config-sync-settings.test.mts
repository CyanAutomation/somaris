import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ConfigSyncManagementSession, normalizeRawSyncSource} from '../config-sync-settings.mjs';
import type {ConfigSyncManagementTransport} from '../config-sync-settings.mjs';
import type {ConfigSyncPreview, ConfigSyncStatus} from '../types.mjs';

const status:ConfigSyncStatus={
 enabled:false,source_url:null,scope:{settings:[],room_configuration:false},status:'disabled',management_revision:0,
 last_source_sha256:null,last_service_sha256:null,last_checked_at:null,last_successful_apply_at:null,next_check_at:null,last_error_code:null,
};

const preview:ConfigSyncPreview={
 source_url:'https://raw.githubusercontent.com/example/config/main/somaris.json',source_schema_version:2,
 source_sha256:'a'.repeat(64),service_sha256:'b'.repeat(64),settings_revision:4,configuration_sha256:'c'.repeat(64),management_revision:0,
 scope:{settings:['log_level'],room_configuration:false},setting_changes:[{key:'log_level',current:'info',imported:'warn',requires_restart:false}],
 rooms_added:[],rooms_renamed:[],rooms_presentation_changed:[],skipped_environment_settings:[],excluded_source_settings:[],pending_restart:[],local_changes:[],conflicts:[],ignored_browser_preferences:true,
};

function transport(overrides:Partial<ConfigSyncManagementTransport>={}):ConfigSyncManagementTransport {
 return {
  readStatus:async()=>({data:status,etag:'"config-sync-0"'}),
  preview:async()=>({data:preview}),
  updatePolicy:async()=>({data:{...status,enabled:true,status:'checking',management_revision:1},etag:'"config-sync-1"'}),
  checkNow:async()=>({data:{...status,status:'checking'},etag:'"config-sync-0"'}),
  ...overrides,
 };
}

test('raw sync source accepts only a public raw GitHub file URL',()=>{
 assert.equal(normalizeRawSyncSource(' https://raw.githubusercontent.com/example/config/main/somaris.json '),preview.source_url);
 for(const value of [
  'https://github.com/example/config/blob/main/somaris.json',
  'https://user@raw.githubusercontent.com/example/config/main/somaris.json',
  'https://raw.githubusercontent.com/example/config/main/somaris.json?token=secret',
  'https://raw.githubusercontent.com/example/config/main%2Fprivate/somaris.json',
  'http://raw.githubusercontent.com/example/config/main/somaris.json',
 ])assert.throws(()=>normalizeRawSyncSource(value));
});

test('preview binds enable to the server digests and exact selected scope',async()=>{
 const session=new ConfigSyncManagementSession();
 const requests:unknown[]=[];
 const api=transport({
  preview:async request=>{requests.push(request);return {data:preview};},
  updatePolicy:async(request,etag)=>{requests.push({request,etag});return {data:{...status,enabled:true,status:'checking',management_revision:1},etag:'"config-sync-1"'};},
 });
 session.setDraft(preview.source_url,{settings:['log_level'],room_configuration:false});
 await session.refreshStatus(api);
 assert.equal(await session.preview(api),'ready');
 assert.equal(session.snapshot.canEnable,true);
 assert.equal(await session.enable(api),true);
 assert.deepEqual(requests[0],{source_url:preview.source_url,scope:{settings:['log_level'],room_configuration:false}});
 assert.deepEqual(requests[1],{
  request:{enabled:true,source_url:preview.source_url,scope:preview.scope,source_sha256:preview.source_sha256,service_sha256:preview.service_sha256,settings_revision:preview.settings_revision,configuration_sha256:preview.configuration_sha256},
  etag:'"config-sync-0"',
 });
});

test('scope edits invalidate preview and a stale enable keeps the draft for review',async()=>{
 const session=new ConfigSyncManagementSession();
 session.setDraft(preview.source_url,{settings:['log_level'],room_configuration:false});
 await session.refreshStatus(transport());
 assert.equal(await session.preview(transport()),'ready');
 session.setDraft(preview.source_url,{settings:['history_retention'],room_configuration:false});
 assert.equal(session.snapshot.preview,null);
 assert.equal(session.snapshot.canEnable,false);

 session.setDraft(preview.source_url,{settings:['log_level'],room_configuration:false});
 await session.preview(transport());
 const result=await session.enable(transport({updatePolicy:async()=>{const error=new Error('stale') as Error&{status?:number};error.status=412;throw error;}}));
 assert.equal(result,false);
 assert.equal(session.snapshot.preview,null);
 assert.equal(session.snapshot.sourceUrl,preview.source_url);
 assert.match(session.snapshot.error||'',/preview again/i);
});

test('status polling keeps an edited source and write scope while refreshing server status',async()=>{
 const session=new ConfigSyncManagementSession();
 await session.refreshStatus(transport({readStatus:async()=>({data:{...status,source_url:preview.source_url,scope:preview.scope},etag:'"config-sync-0"'})}));
 session.setDraft('https://raw.githubusercontent.com/example/other/main/somaris.json',{settings:['history_retention'],room_configuration:true});
 await session.refreshStatus(transport({readStatus:async()=>({data:{...status,enabled:true,status:'checking',management_revision:1,source_url:preview.source_url,scope:preview.scope},etag:'"config-sync-1"'})}));
 assert.equal(session.snapshot.sourceUrl,'https://raw.githubusercontent.com/example/other/main/somaris.json');
 assert.deepEqual(session.snapshot.scope,{settings:['history_retention'],room_configuration:true});
 assert.equal(session.snapshot.status?.enabled,true);
 assert.equal(session.snapshot.preview,null);
});

test('preview fails closed when status reconciliation is superseded by a failed refresh',async()=>{
 const session=new ConfigSyncManagementSession();
 await session.refreshStatus(transport());
 session.setDraft(preview.source_url,{settings:['log_level'],room_configuration:false});
 let markRefreshStarted!:()=>void;
 let rejectStatusRead!:(error:Error)=>void;
 const refreshStarted=new Promise<void>(resolve=>{markRefreshStarted=resolve;});
 const pendingStatus=new Promise<{data:ConfigSyncStatus;etag:string|null}>((_,reject)=>{rejectStatusRead=reject;});
 const api=transport({
  preview:async()=>({data:{...preview,management_revision:1}}),
  readStatus:()=>{markRefreshStarted();return pendingStatus;},
 });
 const pendingPreview=session.preview(api);
 await refreshStarted;
 await session.refreshStatus(transport({readStatus:async()=>({data:{...status,management_revision:1},etag:'"config-sync-1"'})}));
 rejectStatusRead(new Error('temporary status failure'));

 assert.equal(await pendingPreview,'failed');
 assert.equal(session.snapshot.preview,null);
 assert.equal(session.snapshot.canEnable,false);
 assert.match(session.snapshot.error||'',/status could not be verified/i);
});
