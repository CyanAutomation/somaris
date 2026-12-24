import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {renderConfigSyncSection} from '../config-sync-component.mjs';
import type {ConfigSyncManagementSnapshot} from '../config-sync-settings.mjs';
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

function snapshot(overrides:Partial<ConfigSyncManagementSnapshot>={}):ConfigSyncManagementSnapshot {
 return {sourceUrl:'',scope:{settings:[],room_configuration:false},status,preview:null,previewReady:false,canEnable:false,pendingAction:null,error:null,...overrides};
}

function markup(value:ConfigSyncManagementSnapshot,demoMode=false,authenticated=true){
 return parseHTML(`<!doctype html><html><body>${renderConfigSyncSection({snapshot:value,demoMode,authenticated,authError:null})}</body></html>`).document;
}

function textAt(root:ParentNode,selector:string):string {
 return root.querySelector(selector)!.textContent!;
}

test('sync controls start with no write scope and expose labels for source and scope',()=>{
 const section=markup(snapshot());
 assert.equal(section.querySelector('[data-config-sync-preview]')!==null,true);
 assert.equal(section.querySelector('#config-sync-source')?.getAttribute('aria-label'),null);
 assert.equal(section.querySelector('label[for="config-sync-source"]')?.textContent?.includes('Public raw GitHub file URL'),true);
 assert.equal(section.querySelector('fieldset legend')?.textContent,'Allowed write scope');
 assert.deepEqual([...section.querySelectorAll<HTMLInputElement>('[data-config-sync-setting], [data-config-sync-rooms]')].filter(input=>input.checked),[]);
 assert.equal(section.querySelector<HTMLButtonElement>('[data-config-sync-preview-submit]')?.disabled,true);
});

test('demo and unauthenticated views never expose sync write controls',()=>{
 const demo=markup(snapshot(),true,true);
 assert.match(demo.body?.textContent||'',/unavailable in the hosted demo/i);
 assert.equal(demo.querySelector('[data-config-sync-preview]'),null);
 const signedOut=markup(snapshot(),false,false);
 assert.match(signedOut.body?.textContent||'',/Sign in as the Somaris administrator/i);
 assert.equal(signedOut.querySelector('[data-config-sync-preview]'),null);
});

test('server preview shows its digests, proposed changes, and unresolved conflicts',()=>{
 const section=markup(snapshot({preview,previewReady:true,canEnable:false}));
 assert.equal(section.querySelector('[data-config-sync-preview]')?.getAttribute('aria-labelledby'),null);
 const previewText=textAt(section,'.config-sync-preview');
 assert.match(previewText,/Server preview/);
 assert.match(previewText,/Raw source SHA-256/);
 assert.match(previewText,/Service SHA-256/);
 assert.match(previewText,/Log level: info → warn/);
 const conflicted={...preview,conflicts:['log_level changed locally']};
 const conflictSection=markup(snapshot({preview:conflicted,previewReady:true}));
 assert.match(textAt(conflictSection,'.config-sync-preview'),/Resolve local conflicts before enabling automatic sync/);
 assert.equal(conflictSection.querySelector('[data-action="config-sync-enable"]'),null);
});

test('sync status renders its source, timing, digests, and local drift explanation',()=>{
 const detailedStatus:ConfigSyncStatus={
  ...status,enabled:true,source_url:preview.source_url,scope:preview.scope,status:'local_conflict',
  last_source_sha256:preview.source_sha256,last_service_sha256:preview.service_sha256,
  last_checked_at:'2026-12-24T20:00:00Z',last_successful_apply_at:'2026-12-24T19:00:00Z',next_check_at:'2026-12-25T20:00:00Z',
  last_error_code:'local_drift',
 };
 const statusText=textAt(markup(snapshot({status:detailedStatus})),'.config-sync-status');
 assert.match(statusText,/Saved source/);
 assert.match(statusText,/Last source SHA-256/);
 assert.match(statusText,/Last service SHA-256/);
 assert.match(statusText,/Local managed settings or rooms changed/);
});

test('untrusted status and preview values remain escaped in rendered markup',()=>{
 const hostileStatus={...status,status:'disabled" data-pwned="yes' as ConfigSyncStatus['status']};
 const statusSection=markup(snapshot({status:hostileStatus}));
 const statusNode=statusSection.querySelector('[data-config-sync-status]');
 assert.ok(statusNode);
 assert.equal(statusNode.getAttribute('data-pwned'),null);

 const hostilePreview={
  ...preview,
  source_schema_version:'2"><img src=x onerror=alert(1)>' as unknown as number,
  settings_revision:'4"><img src=x onerror=alert(1)>' as unknown as number,
  rooms_presentation_changed:[{
   id:'room-1',name:'Living room',changes:[{key:'color"><img src=x onerror=alert(1)>',current:'black',imported:'rose'}],
  }],
 } as ConfigSyncPreview;
 const previewSection=markup(snapshot({preview:hostilePreview,previewReady:true}));
 assert.equal(previewSection.querySelector('.config-sync-preview img'),null);
 assert.equal(previewSection.querySelector('.config-sync-preview [onerror]'),null);
});
