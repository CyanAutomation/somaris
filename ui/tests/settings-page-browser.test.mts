import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium,type Browser,type Route} from 'playwright';
import type {Page} from 'playwright';
import {openDashboard} from './dashboard-browser.mjs';

let browser:Browser;
before(async()=>{
 browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});
});
after(async()=>{await browser?.close();});

const settings={values:{
 simulator_enabled:{value:true,default:false,source:'env',locked:true,requires_restart:true,constraints:['true','false']},
 allowed_origins:{value:[],default:[],source:'env',locked:true,requires_restart:true,constraints:['comma-separated HTTP or HTTPS origins']},
 log_level:{value:'info',default:'info',source:'default',locked:false,requires_restart:true,constraints:['error','warn','info','debug']},
 history_api_enabled:{value:false,default:false,source:'default',locked:false,requires_restart:false,constraints:['true','false']},
 history_retention:{value:50000,default:50000,source:'default',locked:false,requires_restart:false,constraints:['100..500000 samples']},
 queue_max_outstanding:{value:100,default:100,source:'env',locked:true,requires_restart:true,constraints:['1..1000 commands']},
 queue_max_queued_per_device:{value:32,default:32,source:'env',locked:true,requires_restart:true,constraints:['1..queue_max_outstanding commands']},
 adapter_concurrency:{value:1,default:1,source:'env',locked:true,requires_restart:true,constraints:['1..64 operations']},
 adapter_scan_window_ms:{value:1000,default:1000,source:'env',locked:true,requires_restart:true,constraints:['100..10000 milliseconds']},
 queue_wait_timeout_seconds:{value:120,default:120,source:'env',locked:true,requires_restart:true,constraints:['1..86400 seconds']},
},pending_restart:[]};
const checks={checks:[
 {key:'dbus',label:'D-Bus system socket',status:'ok',message:'Socket path is present.'},
 {key:'bluetooth',label:'BlueZ adapter',status:'attention',message:'No BlueZ adapter is available.'},
 {key:'storage',label:'Persistent data directory',status:'ok',message:'Writable.'},
 {key:'network',label:'Network access',status:'local_only',message:'Published on localhost only.'},
]};
const diagnostics={demo_mode:false,simulator_ready:true,runtime:{mode:'standard',hardware_enabled:false,hardware_disabled_by_policy:true,startup_config:{source:'remote_url',revision:'cloud-test-7',sha256:'a'.repeat(64),template_status:'configured',legacy_demo_override:false}},scanner:{adapter_available:false,status:'adapter_not_found',last_error_code:'adapter_missing',soma_advertisements_seen:0},history_enabled:false};
const setupChecksRequests:number[]=[];

function fail(message:string,status:number){return {error:{message},status};}
async function fixtureApi(route:Route):Promise<boolean>{
 const request=route.request();
 const url=new URL(request.url());
 const method=request.method();
 if(method==='GET'&&url.pathname==='/api/v1/demo'){
  await route.fulfill({json:{data:{demo_mode:false}}});return true;
 }
 if(method==='GET'&&url.pathname==='/api/v1/diagnostics'){
  await route.fulfill({json:{data:diagnostics}});return true;
 }
 if(method==='GET'&&url.pathname==='/api/control/v1/settings'){
  await route.fulfill({json:{data:settings},headers:{ETag:'"settings-fixture-v1"'}});return true;
 }
 if(method==='GET'&&url.pathname==='/api/control/v1/auth'){
  await route.fulfill({json:{data:{configured:true,authenticated:true,setup_required:false}}});return true;
 }
 if(method==='GET'&&url.pathname==='/api/control/v1/setup-checks'){
  setupChecksRequests.push(Date.now());
  await route.fulfill({json:{data:checks}});return true;
 }
 return false;
}

async function openSettings(width=1280,height=900,device='Desktop Chrome',route='health',api=fixtureApi){
 const page=await openDashboard(browser,device,width,height,api);
 page.setDefaultTimeout(5000);
 page.setDefaultNavigationTimeout(5000);
 await page.goto(`http://somaris.test/#settings/${route}`);
 await page.locator('[data-settings-heading]').waitFor();
 return page;
}

async function installWaitingWorkerMock(page:Page):Promise<void>{
 await page.addInitScript(()=>{
  Object.defineProperty(window,'isSecureContext',{configurable:true,value:true});
  const messages:unknown[]=[];
  const listeners:Record<string,((event:unknown)=>void)|undefined>={};
  const waiting={postMessage:(message:unknown)=>messages.push(message)};
  const registration={waiting,installing:null,addEventListener:()=>{}};
  const container={controller:{},register:async()=>registration,getRegistration:async()=>registration,addEventListener:(type:string,listener:(event:unknown)=>void)=>{listeners[type]=listener;}};
  Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:container});
  Object.assign(window,{__swHarness:{messages,listeners}});
 });
}

test('app defers a waiting service worker while the service settings draft is unsaved',async()=>{
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,fixtureApi);
 try{
  await installWaitingWorkerMock(page);
  await page.reload();
  await page.goto('http://somaris.test/#settings/service');
  await page.locator('#setting-log_level').waitFor();
  await page.locator('[data-update-status]').waitFor();
  await page.locator('#setting-log_level').selectOption('debug');
  await page.keyboard.press('Tab');
  await page.locator('.settings-draft-status').getByText('Unsaved changes').waitFor();
  await page.locator('[data-action="pwa-update"]').evaluate(element=>(element as HTMLButtonElement).click());
  assert.deepEqual(await page.evaluate(()=>((window as unknown as Window&{__swHarness:{messages:unknown[]}}).__swHarness.messages)),[]);
  assert.match(await page.locator('[data-update-status]').innerText(),/reload after the current work is safe/i);
 }finally{await page.close();}
});

test('app defers waiting-worker activation until mocked dashboard reads finish',async()=>{
 let holdNextRead=false;
 let resolveHeldRead!:()=>void;
 let releaseRead!:()=>void;
 const heldRead=new Promise<void>(resolve=>{resolveHeldRead=resolve;});
 const readGate=new Promise<void>(resolve=>{releaseRead=resolve;});
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,async route=>{
  const request=route.request();
  if(holdNextRead&&request.method()==='GET'&&new URL(request.url()).pathname==='/api/control/v1/devices'){
   holdNextRead=false;
   resolveHeldRead();
   await readGate;
   await route.fulfill({json:{data:[]}});
   return true;
  }
  return false;
 });
 try{
  await installWaitingWorkerMock(page);
  await page.reload();
  await page.locator('[data-device-card]').first().waitFor();
  await page.locator('[data-update-status]').waitFor();
  holdNextRead=true;
  await page.getByRole('button',{name:'Refresh'}).click();
  await heldRead;
  await page.locator('[data-action="pwa-update"]').evaluate(element=>(element as HTMLButtonElement).click());
  assert.deepEqual(await page.evaluate(()=>((window as unknown as Window&{__swHarness:{messages:unknown[]}}).__swHarness.messages)),[]);
  releaseRead();
  await page.waitForFunction(()=>((window as unknown as Window&{__swHarness:{messages:unknown[]}}).__swHarness.messages).length===1);
  assert.deepEqual(await page.evaluate(()=>((window as unknown as Window&{__swHarness:{messages:unknown[]}}).__swHarness.messages)),[{type:'SKIP_WAITING'}]);
 }finally{releaseRead();await page.close();}
});

test('settings sections deep-link, update navigation state, and support browser history and keyboard focus',async()=>{
 const page=await openSettings();
 try{
  const expected=[
   ['device','This device'],['service','Service'],['health','System health'],['backup','Backup & restore'],
   ['account','Account'],['maintenance','Maintenance'],['developer','Developer'],
  ] as const;
  assert.equal(await page.locator('.settings-view').count(),1);
  for(const [view,title] of expected){
   await page.getByRole('link',{name:new RegExp(view==='device'?'This device':title)}).click();
   await page.waitForURL(`**/#settings/${view}`);
   await page.locator('[data-settings-heading]',{hasText:title}).waitFor();
   assert.equal(await page.locator('[data-settings-heading]').innerText(),title);
   assert.equal(await page.title(),`${title} · Settings · Somaris`);
   assert.equal(await page.evaluate(()=>document.activeElement?.id),'settings-view-heading');
   assert.equal(await page.locator(`.settings-section-nav a[href="#settings/${view}"]`).getAttribute('aria-current'),'page');
   assert.equal(await page.locator('.settings-view').count(),1);
  }
  await page.goBack();
  await page.waitForURL('**/#settings/maintenance');
  await page.locator('[data-settings-heading]',{hasText:'Maintenance'}).waitFor();
  await page.goForward();
  await page.waitForURL('**/#settings/developer');
  await page.locator('[data-settings-heading]',{hasText:'Developer'}).waitFor();
  const serviceLink=page.locator('.settings-section-nav a[href="#settings/service"]');
  await serviceLink.focus();
  await page.keyboard.press('Enter');
  await page.waitForURL('**/#settings/service');
  await page.locator('[data-settings-heading]',{hasText:'Service'}).waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('data-settings-heading')),'');
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'settings-view-heading');
  assert.equal(await page.title(),'Service · Settings · Somaris');
 }finally{await page.close();}
});

test('configuration sync previews the complete configuration and enables with its digests',async()=>{
 const calls:Array<{method:string;path:string;body:unknown;etag:string|null}> = [];
 const syncStatus={enabled:false,source_url:null,scope:{settings:[],room_configuration:false},status:'disabled',management_revision:0,
  last_source_sha256:null,last_service_sha256:null,last_checked_at:null,last_successful_apply_at:null,next_check_at:null,last_error_code:null};
 const syncPreview={source_url:'https://raw.githubusercontent.com/example/config/main/somaris.json',source_schema_version:2,
  source_sha256:'a'.repeat(64),service_sha256:'b'.repeat(64),settings_revision:4,configuration_sha256:'c'.repeat(64),management_revision:0,
  scope:{settings:['log_level'],room_configuration:false},setting_changes:[{key:'log_level',current:'info',imported:'warn',requires_restart:false}],
  rooms_added:[],rooms_renamed:[],rooms_presentation_changed:[],skipped_environment_settings:[],excluded_source_settings:[],pending_restart:[],local_changes:[],conflicts:[],ignored_browser_preferences:true};
 const api=async(route:Route):Promise<boolean>=>{
  const request=route.request();
  const url=new URL(request.url());
  if(url.pathname.startsWith('/api/control/v1/config-sync')){
   const body=request.method()==='GET'?null:request.postDataJSON();
   calls.push({method:request.method(),path:url.pathname,body,etag:request.headers()['if-match']||null});
   if(request.method()==='GET')await route.fulfill({json:{data:syncStatus},headers:{ETag:'"config-sync-0"'}});
   else if(request.method()==='PUT')await route.fulfill({json:{data:{...syncStatus,...body,enabled:true,status:'checking',management_revision:1}},headers:{ETag:'"config-sync-1"'}});
   else await route.fulfill({json:{data:syncPreview}});
   return true;
  }
  return fixtureApi(route);
 };
 const page=await openSettings(1280,900,'Desktop Chrome','backup',api);
 try{
  const source=page.getByLabel('Public raw GitHub file URL');
  await source.waitFor();
  assert.deepEqual(await page.locator('[data-config-sync-setting]:checked, [data-config-sync-rooms]:checked').count(),0);
  assert.equal(await page.locator('[data-config-sync-preview-submit]').isEnabled(),true);
  await source.fill(syncPreview.source_url);
  await page.getByRole('button',{name:'Preview source'}).click();
  await page.getByRole('heading',{name:'Server preview'}).waitFor();
  await page.locator('.config-sync-preview .diagnostic-disclosure summary').click();
  assert.match(await page.locator('.config-sync-preview').innerText(),/Raw source SHA-256/);
  assert.match(await page.locator('.config-sync-preview').innerText(),/Log level: info → warn/);
  await page.getByRole('button',{name:'Enable automatic sync'}).click();
  await page.getByText('Automatic configuration sync enabled.').waitFor();
  const previewCall=calls.find(call=>call.path.endsWith('/preview'));
  const enableCall=calls.find(call=>call.method==='PUT');
  assert.deepEqual(previewCall?.body,{source_url:syncPreview.source_url});
  assert.deepEqual(enableCall?.body,{enabled:true,source_url:syncPreview.source_url,source_sha256:syncPreview.source_sha256,
   service_sha256:syncPreview.service_sha256,settings_revision:syncPreview.settings_revision,configuration_sha256:syncPreview.configuration_sha256});
  assert.equal(enableCall?.etag,'"config-sync-0"');
 }finally{await page.close();}
});

test('configuration sync does not request status in hosted demo mode',async()=>{
 const configSyncRequests:string[]=[];
 const api=async(route:Route):Promise<boolean>=>{
  const url=new URL(route.request().url());
  if(url.pathname.startsWith('/api/control/v1/config-sync'))configSyncRequests.push(`${route.request().method()} ${url.pathname}`);
  return false;
 };
 const page=await openSettings(1280,900,'Desktop Chrome','backup',api);
 try{
  await page.getByText('Portable configuration is unavailable in the hosted demo.').waitFor();
  assert.equal(await page.locator('[data-config-sync-preview]').count(),0);
  assert.deepEqual(configSyncRequests,[]);
 }finally{await page.close();}
});

test('system health reports synthetic adapter problems and network caveats without claiming everything works',async()=>{
 const page=await openSettings();
 try{
  assert.match(await page.locator('.settings-health-card').innerText(),/Service setup problem/);
  assert.match(await page.locator('.settings-setup-checks').innerText(),/No BlueZ adapter is available/);
  assert.doesNotMatch(await page.locator('.settings-view').innerText(),/Everything is working/);
  assert.match(await page.locator('.settings-network-note').innerText(),/does not authenticate requests to the physical blind-control API/);
  assert.match(await page.locator('.settings-bluetooth').innerText(),/not reported available/);
  assert.match(await page.locator('.settings-runtime').innerText(),/Application mode\s+Standard/i);
  assert.match(await page.locator('.settings-runtime').innerText(),/Physical hardware\s+Disabled/i);
  assert.match(await page.locator('.settings-runtime').innerText(),/Disabled by local deployment policy/i);
  assert.match(await page.locator('.settings-runtime').innerText(),/cloud-test-7/);
  assert.match(await page.locator('.settings-runtime').innerText(),/a{64}/);
  const before=setupChecksRequests.length;
  const refreshedChecks=page.waitForResponse(response=>response.request().method()==='GET'&&new URL(response.url()).pathname==='/api/control/v1/setup-checks');
  await page.getByRole('button',{name:'Refresh checks'}).click();
  await refreshedChecks;
  assert.ok(setupChecksRequests.length>before,'Refresh checks reloads the service setup checks');
 }finally{await page.close();}
});

test('entering Health refreshes setup checks and recovers after a failed request',async()=>{
 let setupCheckRequests=0;
 let finishFirstCheck!:()=>void;
 const firstCheck=new Promise<void>(resolve=>{finishFirstCheck=resolve;});
 const healthy={checks:[
  {key:'dbus',label:'D-Bus system socket',status:'ok',message:'Socket path exists.'},
  {key:'bluetooth',label:'BlueZ adapter',status:'ok',message:'Adapter available.'},
  {key:'data_directory',label:'Persistent data directory',status:'ok',message:'Writable.'},
  {key:'network_scope',label:'Network access',status:'local_only',message:'Loopback bind configured.'},
 ]};
 const page=await openSettings(1280,900,'Desktop Chrome','service',async route=>{
  const request=route.request();
  if(request.method()==='GET'&&new URL(request.url()).pathname==='/api/control/v1/setup-checks'){
   setupCheckRequests++;
   if(setupCheckRequests===1){await route.fulfill({status:503,json:{error:{message:'synthetic setup-check failure'}}});finishFirstCheck();return true;}
   await route.fulfill({json:{data:healthy}});return true;
  }
  return fixtureApi(route);
 });
 try{
  await firstCheck;
  await page.locator('#setting-history_retention').waitFor();
  assert.equal(setupCheckRequests,1);
  await page.locator('.settings-section-nav a[href="#settings/health"]').click();
  await page.waitForURL('**/#settings/health');
  await page.getByText(/local-only bind configured/i).waitFor();
  assert.ok(setupCheckRequests>=2,'Health entry retries setup checks after the earlier request failed');
  assert.match(await page.locator('.settings-health-card').innerText(),/Local-only bind configured/);
  assert.doesNotMatch(await page.locator('.settings-health-card').innerText(),/unavailable|failed/i);
 }finally{await page.close();}
});

test('unknown publishing is explicit and setup-check freshness is independent in Chromium',async()=>{
 const page=await openSettings(1280,900,'Desktop Chrome','health',async route=>{
  const url=new URL(route.request().url());
  if(route.request().method()==='GET'&&url.pathname==='/api/control/v1/setup-checks'){
   await new Promise(resolve=>setTimeout(resolve,80));
   await route.fulfill({json:{data:{checks:[
    {key:'dbus',label:'D-Bus system socket',status:'ok',message:'Socket path exists.'},
    {key:'bluetooth',label:'BlueZ adapter',status:'ok',message:'Adapter available.'},
    {key:'data_directory',label:'Persistent data directory',status:'ok',message:'Writable.'},
    {key:'network_scope',label:'Network access',status:'unknown',message:'Published host address not reported.'},
   ]}}});
   return true;
  }
  return fixtureApi(route);
 });
 try{
  await page.locator('[data-check-status="unknown"]').waitFor();
  assert.match(await page.locator('.settings-health-card').innerText(),/Publishing configuration unconfirmed/);
  const serviceStatus=await page.locator('[data-freshness="service-status"]').getAttribute('datetime');
  const setupChecks=await page.locator('[data-freshness="setup-checks"]').getAttribute('datetime');
  assert.ok(serviceStatus&&setupChecks,'both resources show their own successful check time');
  assert.notEqual(serviceStatus,setupChecks,'the timestamps are recorded independently');
  assert.ok(Date.parse(setupChecks)>Date.parse(serviceStatus),'delayed setup checks do not inherit the earlier service timestamp');
  const directory=process.env.SOMARIS_SETTINGS_SCREENSHOT_DIR;
  if(directory){await mkdir(directory,{recursive:true});await page.screenshot({path:join(directory,'health-desktop.png'),fullPage:true});}
 }finally{await page.close();}
});

test('service drafts survive section navigation and refresh while managed fields stay locked',async()=>{
 const page=await openSettings();
 try{
  await page.locator('.settings-section-nav a[href="#settings/service"]').click();
  await page.waitForURL('**/#settings/service');
  assert.equal(await page.locator('[data-settings-advanced]').evaluate(node=>(node as HTMLDetailsElement).open),false);
  assert.equal(await page.locator('[data-setting="simulator_enabled"] input[type=checkbox]').count(),0);
  assert.match(await page.locator('[data-setting="simulator_enabled"]').innerText(),/Managed by deployment/);
  await page.locator('#setting-history_api_enabled').check();
  await page.waitForFunction(()=>!document.querySelector<HTMLInputElement>('#setting-history_retention')?.disabled);
  const retention=page.locator('#setting-history_retention');
  await retention.fill('60000');
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('[data-service-save]').isDisabled(),false);
  assert.match(await page.locator('.settings-draft-status').innerText(),/Unsaved changes/);
  await page.locator('.settings-section-nav a[href="#settings/health"]').click();
  await page.waitForURL('**/#settings/health');
  await page.locator('.settings-section-nav a[href="#settings/service"]').click();
  await page.waitForURL('**/#settings/service');
  assert.equal(await page.locator('#setting-history_retention').inputValue(),'60000');
  await page.reload();
  await page.locator('[data-settings-heading]').waitFor();
  assert.equal(await page.locator('#setting-history_retention').inputValue(),'60000');
 }finally{await page.close();}
});

test('history retention becomes inactive when history is off and keeps its value through save',async()=>{
 let saved:Record<string,unknown>|null=null;
 const page=await openSettings(1280,900,'Desktop Chrome','service',async route=>{
  const request=route.request();
  if(request.method()==='PUT'&&new URL(request.url()).pathname==='/api/control/v1/settings'){
   saved=request.postDataJSON() as Record<string,unknown>;
   const next={...settings,values:{...settings.values,history_retention:{...settings.values.history_retention,value:61000},history_api_enabled:{...settings.values.history_api_enabled,value:false}}};
   await route.fulfill({json:{data:{settings:next}},headers:{ETag:'"settings-fixture-v2"'}});return true;
  }
  return fixtureApi(route);
 });
 try{
  const retention=page.locator('#setting-history_retention');
  const history=page.locator('#setting-history_api_enabled');
  assert.equal(await retention.isDisabled(),true);
  assert.equal(await retention.inputValue(),'50000');
  await history.check();
  await page.waitForFunction(()=>!document.querySelector<HTMLInputElement>('#setting-history_retention')?.disabled);
  await retention.fill('61000');
  await history.uncheck();
  await page.waitForFunction(()=>document.querySelector<HTMLInputElement>('#setting-history_retention')?.disabled);
  assert.equal(await retention.inputValue(),'61000');
  await page.getByRole('button',{name:'Save changes'}).click();
  await page.getByText('Changes saved.').waitFor();
  assert.deepEqual(saved,{history_retention:61000});
  await history.check();
  await page.waitForFunction(()=>!document.querySelector<HTMLInputElement>('#setting-history_retention')?.disabled);
  assert.equal(await retention.inputValue(),'61000');
 }finally{await page.close();}
});

test('portable import preview groups service, room and presentation changes with collapsible file details',async()=>{
 const page=await openSettings(1280,900,'Desktop Chrome','backup',async route=>{
  const request=route.request();
  if(request.method()==='GET'&&new URL(request.url()).pathname==='/api/control/v1/config/export'){
   await route.fulfill({json:{data:{format:'somaris-config',version:2,settings:{},rooms:[]}},headers:{ETag:'"config-fixture-v1"'}});return true;
  }
  if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/control/v1/config/preview'){
   await route.fulfill({json:{data:{source_schema_version:2,configuration_sha256:'abcd1234',setting_changes:[{key:'history_retention',current:50000,imported:60000,requires_restart:true}],rooms_added:[{id:'room-new',name:'Guest room',presentation:{color:'blue',icon:'home'}}],rooms_renamed:[{id:'room-old',current_name:'Den',imported_name:'Office'}],rooms_presentation_changed:[{id:'room-existing',name:'Bedroom',changes:[{key:'color',current:'slate',imported:'rose'}]}],skipped_environment_settings:['queue_max_outstanding'],pending_restart:['history_retention'],ui_changes:[{key:'theme',current:'Light',imported:'Dark'}]}},headers:{ETag:'"preview-fixture-v1"'}});return true;
  }
  return fixtureApi(route);
 });
 try{
  await page.locator('[data-config-import-file]').setInputFiles({name:'portable-settings.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({format:'somaris-config',version:2,settings:{history_retention:60000},rooms:[],ui:{theme:'dark'}}))});
  await page.getByRole('button',{name:'Preview import'}).click();
  await page.getByText(/Preview ready for portable-settings.json/).waitFor();
  assert.match(await page.locator('[data-preview-group="service"]').innerText(),/History retention.*50,000 samples.*60,000 samples/s);
  assert.match(await page.locator('[data-preview-group="rooms"]').innerText(),/Guest room.*Den.*Office/s);
  assert.match(await page.locator('[data-preview-group="presentation"]').innerText(),/Bedroom appearance/);
  assert.match(await page.locator('[data-preview-group="presentation"]').innerText(),/Theme.*Automatic.*Dark/s);
  assert.equal(await page.locator('[data-preview-metadata]').evaluate(node=>(node as HTMLDetailsElement).open),false);
  await page.locator('[data-preview-metadata] summary').click();
  assert.match(await page.locator('[data-preview-metadata]').innerText(),/Schema version 2.*SHA-256 abcd1234/s);
  assert.match(await page.locator('.portable-config-preview').innerText(),/Restart required/);
  const directory=process.env.SOMARIS_POLISH_SCREENSHOT_DIR;
  if(directory){await mkdir(directory,{recursive:true});await page.screenshot({path:join(directory,'portable-preview-desktop.png'),fullPage:true});}
 }finally{await page.close();}
});

test('maintenance confirmations can be cancelled without sending service mutations',async()=>{
 const mutationRequests:string[]=[];
 const page=await openSettings(1280,900,'Desktop Chrome','maintenance',async route=>{
  if(route.request().method()==='POST')mutationRequests.push(new URL(route.request().url()).pathname);
  return fixtureApi(route);
 });
 const dialogs:string[]=[];
 page.on('dialog',async dialog=>{dialogs.push(dialog.message());await dialog.dismiss();});
 try{
  await page.getByRole('button',{name:'Restore service defaults'}).click();
  await page.getByRole('button',{name:'Restart service'}).click();
  assert.match(dialogs[0]||'',/Reset service settings/);
  assert.match(dialogs[1]||'',/restart now/);
  assert.deepEqual(mutationRequests,[]);
 }finally{await page.close();}
});

test('developer simulator picker switches all controls and reset identity to the selected simulator',async()=>{
 let applied:Record<string,unknown>|null=null;
 const submissions:Record<string,unknown>[]=[];
 const simulators=[
  {id:'sim-1',advertised_name:'Living room simulator',current_closed_percent:100,target_closed_percent:100,scenario:'normal',wireless_profile:'standard',battery_state:'unavailable',travel_rate_percent_per_second:2,battery_percent_estimate:0},
  {id:'sim-2',advertised_name:'Guest room simulator',current_closed_percent:40,target_closed_percent:40,motor_current_closed_percent:38,motor_target_closed_percent:10,motor_stalled:true,scenario:'outcome_unknown',wireless_profile:'agentlab_realistic',battery_state:'observed_sample',travel_rate_percent_per_second:3,battery_percent_estimate:42},
 ];
 const page=await openSettings(1280,900,'Desktop Chrome','developer',async route=>{
  if(route.request().method()==='GET'&&new URL(route.request().url()).pathname==='/api/dev/simulators'){
   await route.fulfill({json:{data:simulators}});return true;
  }
  if(route.request().method()==='PUT'&&new URL(route.request().url()).pathname==='/api/dev/simulators/sim-2/scenario'){
   const body=route.request().postDataJSON() as Record<string,unknown>;
   submissions.push(body);
   applied=body;
   await route.fulfill({json:{data:simulators[1]}});return true;
  }
  return fixtureApi(route);
 });
 try{
  const picker=page.locator('[data-simulator-picker]');
  assert.equal(await picker.count(),1);
  const position=page.locator('[data-simulator-position]');
  assert.match(await position.innerText(),/Observed telemetry: 100% current, 100% target/);
  assert.match(await position.locator('[data-simulator-motor]').innerText(),/Synthetic motor: 100% current, 100% target/);
  await picker.selectOption('sim-2');
  const form=page.locator('form[data-simulator]');
  assert.equal(await form.getAttribute('data-simulator'),'sim-2');
  assert.equal(await form.locator('[name="scenario"]').inputValue(),'outcome_unknown');
  assert.match(await position.innerText(),/Observed telemetry: 40% current, 40% target/);
  assert.match(await position.locator('[data-simulator-motor]').innerText(),/Synthetic motor: 38% current, 10% target \(stalled\)/);
  assert.equal(await form.locator('[name="scenario"] option[value="outcome_unknown_not_delivered"]').count(),1);
  assert.equal(await form.locator('[name="scenario"] option[value="acknowledged_but_stalled"]').count(),1);
  assert.equal(await form.locator('[name="wireless_profile"]').inputValue(),'agentlab_realistic');
  assert.equal(await form.locator('[name="battery_state"]').inputValue(),'observed_sample');
  assert.equal(await form.locator('[name="travel_rate_percent_per_second"]').inputValue(),'3');
  assert.equal(await form.locator('[name="battery_percent_estimate"]').inputValue(),'42');

  await picker.selectOption('sim-1');
  assert.equal(await form.getAttribute('data-simulator'),'sim-1');
  assert.match(await position.innerText(),/Observed telemetry: 100% current, 100% target/);
  assert.match(await position.locator('[data-simulator-motor]').innerText(),/Synthetic motor: 100% current, 100% target/);
  assert.equal(await form.locator('[name="travel_rate_percent_per_second"]').inputValue(),'2');
  assert.equal(await form.locator('[name="battery_percent_estimate"]').inputValue(),'0');
  await picker.selectOption('sim-2');
  assert.equal(await form.locator('[name="scenario"]').inputValue(),'outcome_unknown');
  assert.equal(await form.locator('[name="travel_rate_percent_per_second"]').inputValue(),'3');
  assert.equal(await form.locator('[name="battery_percent_estimate"]').inputValue(),'42');

  const estimate=form.locator('[name="battery_percent_estimate"]');
  const rate=form.locator('[name="travel_rate_percent_per_second"]');
  assert.equal(await estimate.getAttribute('required'),'');
  assert.equal(await estimate.getAttribute('min'),'0');
  assert.equal(await estimate.getAttribute('max'),'100');
  assert.equal(await estimate.getAttribute('step'),'1');
  assert.equal(await rate.getAttribute('required'),'');
  assert.equal(await rate.getAttribute('min'),'1');
  assert.equal(await rate.getAttribute('max'),'10');
  assert.equal(await rate.getAttribute('step'),'1');
  assert.equal(await estimate.evaluate(node=>(node as HTMLInputElement).checkValidity()),true);
  await estimate.fill('');
  await form.evaluate(node=>node.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  await page.waitForTimeout(50);
  assert.equal(submissions.length,0);
  assert.notEqual(await estimate.evaluate(node=>(node as HTMLInputElement).validationMessage),'');
  await estimate.fill('42.5');
  await form.evaluate(node=>node.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  await page.waitForTimeout(50);
  assert.equal(submissions.length,0);
  assert.notEqual(await estimate.evaluate(node=>(node as HTMLInputElement).validationMessage),'');
  await estimate.fill('42');
  await form.getByRole('button',{name:'Apply settings to selected simulator'}).click();
  await page.getByRole('status').filter({hasText:'Simulator settings saved.'}).waitFor();
  assert.deepEqual(applied,{
   scenario:'outcome_unknown',
   wireless_profile:'agentlab_realistic',
   battery_state:'observed_sample',
   travel_rate_percent_per_second:3,
   battery_percent_estimate:42,
  });
  assert.equal(submissions.length,1);
  assert.equal(await page.locator('[data-action="sim-reset:sim-2"]').count(),1);
 }finally{await page.close();}
});

test('an apply-time 401 clears a stale preview, keeps the selected file, and reconciles administrator status',async()=>{
 let authenticated=true;
 const mutationPaths:string[]=[];
 const api=async(route:Route):Promise<boolean>=>{
  const request=route.request();const url=new URL(request.url());const method=request.method();
  if(method==='GET'&&url.pathname==='/api/v1/demo'){await route.fulfill({json:{data:{demo_mode:false}}});return true;}
  if(method==='GET'&&url.pathname==='/api/v1/diagnostics'){await route.fulfill({json:{data:diagnostics}});return true;}
  if(method==='GET'&&url.pathname==='/api/control/v1/settings'){await route.fulfill({json:{data:settings},headers:{ETag:'"settings-fixture-v1"'}});return true;}
  if(method==='GET'&&url.pathname==='/api/control/v1/auth'){await route.fulfill({json:{data:{configured:true,authenticated,setup_required:false}}});return true;}
  if(method==='GET'&&url.pathname==='/api/control/v1/setup-checks'){await route.fulfill({json:{data:checks}});return true;}
  if(method==='GET'&&url.pathname==='/api/control/v1/config/export'){await route.fulfill({json:{data:{format:'somaris-config',version:2,settings:{},rooms:[]}},headers:{ETag:'"config-fixture-v1"'}});return true;}
  if(method==='POST'&&url.pathname==='/api/control/v1/config/preview'){
   mutationPaths.push(url.pathname);
   await route.fulfill({json:{data:{setting_changes:[{key:'history_retention',current:50000,imported:60000,requires_restart:false}],rooms_added:[],rooms_renamed:[],skipped_environment_settings:[],pending_restart:[]}},headers:{ETag:'"preview-fixture-v1"'}});return true;
  }
  if(method==='POST'&&url.pathname==='/api/control/v1/config/import'){
   mutationPaths.push(url.pathname);authenticated=false;
   await route.fulfill({status:401,json:{error:{message:'Sign in as the Somaris administrator to change configuration.'}}});return true;
  }
  return fixtureApi(route);
 };
 const page=await openSettings(1280,900,'Desktop Chrome','backup',api);
 try{
  await page.locator('[data-config-import-file]').setInputFiles({name:'portable-settings.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({format:'somaris-config',version:2,settings:{history_retention:60000},rooms:[]}))});
  await page.getByRole('button',{name:'Preview import'}).click();
  await page.getByText(/Preview ready for portable-settings.json/).waitFor();
  assert.equal(await page.locator('[data-config-import]').isDisabled(),false);
  await page.locator('[data-config-import]').click();
  await page.getByRole('alert').filter({hasText:'session expired'}).waitFor();
  assert.match(await page.locator('[data-config-selected]').innerText(),/portable-settings.json/);
  assert.equal(await page.locator('[data-config-preview-ready]').count(),0);
  assert.equal(await page.locator('[data-config-import]').isDisabled(),true);
  assert.equal(await page.locator('[data-config-import-file]').isDisabled(),true);
  assert.deepEqual(mutationPaths,['/api/control/v1/config/preview','/api/control/v1/config/import']);
 }finally{await page.close();}
});

// The preview and apply paths share administrator reconciliation. Preserve the
// different guidance for a rejected but active session, expiry, and a failed check.
const previewAuthCases=[
 {name:'active session',authenticated:true,authFails:false,message:'The service rejected administrator access.'},
 {name:'expired session',authenticated:false,authFails:false,message:'Your administrator session expired.'},
 {name:'failed auth check',authenticated:false,authFails:true,message:'Administrator access could not be confirmed.'},
] as const;
for(const authCase of previewAuthCases){
 test(`a preview-time 403 reconciles administrator access: ${authCase.name}`,async()=>{
  let rejected=false;
  const mutationPaths:string[]=[];
  const api=async(route:Route):Promise<boolean>=>{
   const request=route.request();
   const path=new URL(request.url()).pathname;
   if(request.method()==='GET'&&path==='/api/control/v1/config/export'){
    await route.fulfill({json:{data:{format:'somaris-config',version:2,settings:{},rooms:[]}},headers:{ETag:'"config-fixture-v1"'}});return true;
   }
   if(request.method()==='POST'&&path==='/api/control/v1/config/preview'){
    rejected=true;
    mutationPaths.push(path);
    await route.fulfill({status:403,json:{error:{message:'Administrator access denied.'}}});return true;
   }
   if(request.method()==='GET'&&path==='/api/control/v1/auth'&&rejected){
    if(authCase.authFails){
     await route.fulfill({status:503,json:{error:{message:'Auth unavailable.'}}});return true;
    }
    await route.fulfill({json:{data:{configured:true,authenticated:authCase.authenticated,setup_required:false}}});return true;
   }
   return fixtureApi(route);
  };
  const page=await openSettings(1280,900,'Desktop Chrome','backup',api);
  try{
   await page.locator('[data-config-import-file]').setInputFiles({name:'portable-settings.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({format:'somaris-config',version:2,settings:{history_retention:60000},rooms:[]}))});
   await page.getByRole('button',{name:'Preview import'}).click();
   await page.getByRole('alert').filter({hasText:authCase.message}).waitFor();
   assert.match(await page.locator('[data-config-selected]').innerText(),/portable-settings.json/);
   assert.equal(await page.locator('[data-config-preview-ready]').count(),0);
   assert.equal(await page.locator('[data-config-import]').isDisabled(),true);
   assert.equal(await page.locator('[data-config-import-file]').isDisabled(),!authCase.authenticated);
   assert.deepEqual(mutationPaths,['/api/control/v1/config/preview']);
  }finally{await page.close();}
 });
}

const responsiveCases=[
 {name:'desktop',device:'Desktop Chrome',width:1280,height:900},
 {name:'phone',device:'iPhone SE',width:390,height:844},
 {name:'panel',device:'Desktop Chrome',width:480,height:480},
] as const;
for(const viewport of responsiveCases)for(const theme of ['light','dark'] as const){
 test(`settings ${viewport.name} layout has no overflow in ${theme} theme`,async()=>{
  const page=await openSettings(viewport.width,viewport.height,viewport.device,'device');
  try{
   await page.locator('.appearance-settings [data-theme-preference]').selectOption(theme);
   await page.locator('.settings-section-nav').waitFor();
   assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
   const geometry=await page.evaluate(()=>({
    viewport:innerWidth,scroll:document.documentElement.scrollWidth,
    navHeight:document.querySelector<HTMLElement>('.settings-section-nav')?.getBoundingClientRect().height||0,
    sectionLinks:[...document.querySelectorAll<HTMLElement>('.settings-section-nav a')].map(link=>({width:link.getBoundingClientRect().width,height:link.getBoundingClientRect().height})),
    mobileTabs:document.querySelectorAll('.mobile-tabs').length,
    panel:document.documentElement.dataset.displayMode==='panel',
   }));
   assert.ok(geometry.scroll<=geometry.viewport,`no horizontal overflow (${geometry.scroll}px > ${geometry.viewport}px)`);
   assert.ok(geometry.sectionLinks.every(link=>link.height>=44),'section links meet the 44px target height');
   if(viewport.name==='phone')assert.equal(geometry.mobileTabs,1);
   if(viewport.name==='panel')assert.equal(geometry.panel,true);
   const directory=process.env.SOMARIS_SETTINGS_SCREENSHOT_DIR;
   if(directory){await mkdir(directory,{recursive:true});await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();});await page.screenshot({path:join(directory,`after-${viewport.name}-${theme}.png`),fullPage:true});}
  }finally{await page.close();}
 });
}

test('desktop home groups cards by room and shows only a noninteractive position meter',async()=>{
 const page=await openDashboard(browser,'Desktop Chrome',1280,900);
 try{
  const headings=await page.locator('.room-group .room-heading__label').allTextContents();
  assert.deepEqual(headings,['Bedroom','Living Room','Study']);
  assert.equal(await page.locator('[data-room-group="Living Room"] [data-device-card]').count(),2);
  assert.equal(await page.locator('.room-group [data-device-card] .room-label').count(),0);
  assert.equal(await page.locator('[data-position-meter]').count(),4);
  assert.equal(await page.locator('[data-position-graphic]').count(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  const directory=process.env.SOMARIS_PRESENTATION_SCREENSHOT_DIR;
  if(directory){await mkdir(directory,{recursive:true});await page.screenshot({path:join(directory,'after-home-desktop.png'),fullPage:true});}
 }finally{await page.close();}
});

test('home activity shows five recent changes and links to the full retained list',async()=>{
 const entries=Array.from({length:7},(_,index)=>({
  id:`activity-${index+1}`,kind:'command',subject:`Blind ${index+1}`,action:'open',status:'succeeded',
  occurred_at:new Date(Date.now()-index*60_000).toISOString(),
 }));
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,async route=>{
  const url=new URL(route.request().url());
  if(route.request().method()==='GET'&&url.pathname==='/api/control/v1/audit-log'){
   await route.fulfill({json:{data:entries}});return true;
  }
  return false;
 });
 try{
  assert.equal(await page.locator('.activity-list li').count(),5);
  await page.getByRole('link',{name:'View all activity'}).click();
  await page.waitForURL('**/#activity');
  await page.waitForFunction(()=>document.querySelectorAll('.activity-list li').length===7);
  assert.equal(await page.locator('.activity-list li').count(),7);
 }finally{await page.close();}
});

test('appearance stays keyboard usable at 200 percent zoom and in forced colors',async()=>{
 const page=await openSettings(1280,900,'Desktop Chrome','device');
 try{
  const theme=page.locator('.settings-view [data-theme-preference]');
  await theme.focus();
  // Native select arrow keys can open a platform menu without committing.
  await theme.press('d');
  await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
  assert.equal(await theme.evaluate(element=>document.activeElement===element),true);
  await theme.selectOption('high-contrast');
  assert.equal(await page.locator('html').getAttribute('data-theme'),'high-contrast');

  // A 1280px desktop viewport at 200% zoom has the same CSS width as 640px.
  await page.setViewportSize({width:640,height:450});
  const geometry=await page.evaluate(()=>({
   width:innerWidth,scroll:document.documentElement.scrollWidth,
   links:[...document.querySelectorAll<HTMLElement>('.settings-section-nav a')].map(link=>link.getBoundingClientRect().height),
  }));
  assert.ok(geometry.scroll<=geometry.width,`200% zoom must not create horizontal document overflow (${geometry.scroll}px > ${geometry.width}px)`);
  assert.ok(geometry.links.every(height=>height>=44),'keyboard navigation links stay large enough at 200% zoom');

  await page.emulateMedia({forcedColors:'active'});
  assert.equal(await page.evaluate(()=>matchMedia('(forced-colors: active)').matches),true);
  assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector<HTMLElement>('.settings-section-nav__link[aria-current="page"]')!).outlineStyle),'solid');
 }finally{await page.close();}
});

test('reduced motion disables the moving slat animation',async()=>{
 const page=await openDashboard(browser,'iPhone SE',375,667);
 try{
  await page.locator('.blind-art').first().evaluate(element=>element.setAttribute('data-movement','opening'));
  await page.emulateMedia({reducedMotion:'reduce'});
  const slat=page.locator('.blind-art i').first();
  assert.equal(await slat.evaluate(element=>getComputedStyle(element).animationName),'none');
 }finally{await page.close();}
});

for(const viewport of [
 {name:'phone',device:'iPhone SE',width:390,height:844},
 {name:'panel',device:'Desktop Chrome',width:480,height:480},
] as const){
 test(`${viewport.name} dashboard retains compact navigation and fits without overflow`,async()=>{
  const page=await openDashboard(browser,viewport.device,viewport.width,viewport.height);
  try{
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   const mode=await page.locator('html').getAttribute('data-display-mode');
   assert.equal(mode,viewport.name==='phone'?'mobile':'panel');
   const directory=process.env.SOMARIS_PRESENTATION_SCREENSHOT_DIR;
   if(directory){await mkdir(directory,{recursive:true});await page.screenshot({path:join(directory,`after-home-${viewport.name}.png`),fullPage:true});}
  }finally{await page.close();}
 });
}
