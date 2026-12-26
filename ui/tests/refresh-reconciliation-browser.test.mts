import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Browser,type Route} from 'playwright';
import {openDashboard} from './dashboard-browser.mjs';

const now=new Date().toISOString();
let browser:Browser;

before(async()=>{
 browser=await chromium.launch({
  ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{}),
 });
});

after(async()=>{await browser?.close();});

function managedDevice(stale=false){
 return {
  enrollment:{id:'main',logical_id:'main',room:'Living Room',label:'Living Room — Main Window',is_simulated:true},
  availability:stale?'stale':'ready',
  last_seen_at:stale?'2026-01-01T00:00:00.000Z':now,
  position:{current_closed_percent:stale?20:75},
  position_freshness:stale?'stale':'fresh',
  position_observed_at:stale?'2026-01-01T00:00:00.000Z':now,
  capabilities:{set_position:true},
  battery:{percent_estimate:stale?35:80,status:stale?'stale':'fresh',voltage_mv:stale?3600:4000,observed_at:stale?'2026-01-01T00:00:00.000Z':now},
 };
}

async function respond(route:Route,data:unknown):Promise<void>{
 await route.fulfill({json:{data}});
}

const diagnostics={demo_mode:false,simulator_ready:true,history_enabled:false,scanner:{adapter_available:false,status:'adapter_not_found',last_error_code:'adapter_missing',soma_advertisements_seen:0}};

test('quiet dashboard polling refreshes same-ID control readiness through the normal app renderer',{timeout:15000},async()=>{
 let changed=false;
 let requestsAfterChange=0;
 let finishChangedRefresh!:()=>void;
 const changedRefresh=new Promise<void>(resolve=>{finishChangedRefresh=resolve;});
 const refreshPaths=new Set(['/api/control/v1/devices','/api/v1/devices','/api/v1/diagnostics','/api/dev/simulators','/api/control/v1/audit-log','/api/control/v1/rooms']);
 const api=async(route:Route):Promise<boolean>=>{
  const request=route.request();
  const path=new URL(request.url()).pathname;
  if(changed&&request.method()==='GET'&&refreshPaths.has(path)&&++requestsAfterChange===refreshPaths.size)finishChangedRefresh();
  if(request.method()!=='GET')return false;
  if(path==='/api/v1/demo'){await respond(route,{demo_mode:false});return true;}
  if(path==='/api/control/v1/devices'){await respond(route,[managedDevice(changed)]);return true;}
  if(path==='/api/v1/devices'){
   await respond(route,[{logical_id:'main',advertised_name:'Living Room Main Window',is_simulated:true,freshness:changed?'stale':'fresh',last_seen_at:changed?'2026-01-01T00:00:00.000Z':now}]);
   return true;
  }
  if(path==='/api/v1/diagnostics'){
   await respond(route,{demo_mode:false,simulator_ready:true,scanner:{adapter_available:false,status:'adapter_not_found',soma_advertisements_seen:1}});
   return true;
  }
  if(path==='/api/dev/simulators'){await respond(route,[]);return true;}
  if(path==='/api/control/v1/rooms'){await respond(route,[{id:'living',name:'Living Room',blind_count:1}]);return true;}
  if(path==='/api/control/v1/audit-log'){
   await respond(route,changed?[{kind:'room_created',subject:'Study',occurred_at:now}]:[]);
   return true;
  }
  return false;
 };
 const page=await openDashboard(browser,'iPhone 13',390,844,api);
 try{
  const graphic=page.locator('[data-position-graphic="main"]');
  assert.equal(await graphic.getAttribute('aria-disabled'),'false');
  changed=true;
  await changedRefresh;
  await page.waitForTimeout(50);
  assert.equal(await page.locator('[data-position-graphic="main"]').getAttribute('aria-disabled'),'true');
  assert.equal(await page.locator('[data-position-graphic="main"]').getAttribute('tabindex'),'-1');
 }finally{await page.close();}
});

test('a quiet poll cancels a newly unsafe position gesture without sending a command',{timeout:15000},async()=>{
 let stale=false;
 let requestsAfterChange=0;
 let finishChangedRefresh!:()=>void;
 const changedRefresh=new Promise<void>(resolve=>{finishChangedRefresh=resolve;});
 const refreshPaths=new Set(['/api/control/v1/devices','/api/v1/devices','/api/v1/diagnostics','/api/dev/simulators','/api/control/v1/audit-log','/api/control/v1/rooms']);
 const commands:string[]=[];
 const api=async(route:Route):Promise<boolean>=>{
  const request=route.request();
  const path=new URL(request.url()).pathname;
  if(stale&&request.method()==='GET'&&refreshPaths.has(path)&&++requestsAfterChange===refreshPaths.size)finishChangedRefresh();
  if(request.method()==='POST'&&path==='/api/control/v1/devices/main/commands'){
   commands.push(request.postData()||'');
   await respond(route,{id:'unexpected-command',status:'queued'});
   return true;
  }
  if(request.method()!=='GET')return false;
  if(path==='/api/v1/demo'){await respond(route,{demo_mode:false});return true;}
  if(path==='/api/control/v1/devices'){await respond(route,[managedDevice(stale)]);return true;}
  if(path==='/api/v1/devices'){await respond(route,[]);return true;}
  if(path==='/api/v1/diagnostics'){await respond(route,{demo_mode:false,simulator_ready:true,scanner:{adapter_available:false,status:'adapter_not_found',soma_advertisements_seen:1}});return true;}
  if(path==='/api/dev/simulators'){await respond(route,[]);return true;}
  if(path==='/api/control/v1/rooms'){await respond(route,[{id:'living',name:'Living Room',blind_count:1}]);return true;}
  if(path==='/api/control/v1/audit-log'){await respond(route,[]);return true;}
  return false;
 };
 const page=await openDashboard(browser,'iPhone 13',390,844,api);
 try{
  const graphic=page.locator('[data-position-graphic="main"]');
  const rect=await graphic.boundingBox();
  assert.ok(rect);
  const original=Number(await graphic.getAttribute('aria-valuenow'));
  await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);
  await page.mouse.down();
  await page.mouse.move(rect.x+rect.width/2,rect.y+2);
  const dragged=Number(await graphic.getAttribute('data-preview'));
  assert.notEqual(dragged,original);
  stale=true;
  await changedRefresh;
  await page.waitForTimeout(50);
  assert.equal(await graphic.getAttribute('aria-disabled'),'true');
  assert.equal(await graphic.getAttribute('data-preview'),null);
  await page.mouse.up();
  assert.deepEqual(commands,[]);
 }finally{await page.close();}
});

test('quiet Activity polling refreshes retained entries on the same route',{timeout:15000},async()=>{
 let changed=false;
 let requestsAfterChange=0;
 let finishChangedRefresh!:()=>void;
 const changedRefresh=new Promise<void>(resolve=>{finishChangedRefresh=resolve;});
 const refreshPaths=new Set(['/api/control/v1/devices','/api/v1/devices','/api/v1/diagnostics','/api/dev/simulators','/api/control/v1/audit-log','/api/control/v1/rooms']);
 const api=async(route:Route):Promise<boolean>=>{
  const request=route.request();
  const path=new URL(request.url()).pathname;
  if(changed&&request.method()==='GET'&&refreshPaths.has(path)&&++requestsAfterChange===refreshPaths.size)finishChangedRefresh();
  if(request.method()!=='GET')return false;
  if(path==='/api/v1/demo'){await respond(route,{demo_mode:false});return true;}
  if(path==='/api/control/v1/devices'){await respond(route,[managedDevice()]);return true;}
  if(path==='/api/v1/devices'){await respond(route,[]);return true;}
  if(path==='/api/v1/diagnostics'){await respond(route,{demo_mode:false,simulator_ready:true,scanner:{adapter_available:false,status:'adapter_not_found',soma_advertisements_seen:1}});return true;}
  if(path==='/api/dev/simulators'){await respond(route,[]);return true;}
  if(path==='/api/control/v1/rooms'){await respond(route,[{id:'living',name:'Living Room',blind_count:1}]);return true;}
  if(path==='/api/control/v1/audit-log'){
   await respond(route,changed?[{kind:'room_created',subject:'Study',occurred_at:now}]:[]);
   return true;
  }
  return false;
 };
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,api);
 try{
  await page.goto('http://somaris.test/#activity');
  await page.locator('#activity').waitFor();
  changed=true;
  await changedRefresh;
  await page.waitForTimeout(50);
  const activityText=await page.evaluate(()=>document.querySelector('#activity')?.textContent||'');
  assert.match(activityText,/Created room · Study/);
 }finally{await page.close();}
});

test('quiet Settings polling preserves selected import files and focused controls through same-route reconciliation',{timeout:15000},async()=>{
 let diagnosticsChanged=false;
 let requestsAfterChange=0;
 let finishChangedRefresh!:()=>void;
 const changedRefresh=new Promise<void>(resolve=>{finishChangedRefresh=resolve;});
 const refreshPaths=new Set(['/api/control/v1/devices','/api/v1/devices','/api/v1/diagnostics','/api/dev/simulators','/api/control/v1/audit-log','/api/control/v1/rooms']);
 const api=async(route:Route):Promise<boolean>=>{
  const request=route.request();
  const path=new URL(request.url()).pathname;
  if(diagnosticsChanged&&request.method()==='GET'&&refreshPaths.has(path)&&++requestsAfterChange===refreshPaths.size)finishChangedRefresh();
  if(request.method()==='GET'&&path==='/api/v1/diagnostics'&&diagnosticsChanged){
   await respond(route,{...diagnostics,scanner:{...diagnostics.scanner,adapter_available:true,status:'adapter_available'}});
   return true;
  }
  return fixtureApi(route);
 };
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,api);
 page.setDefaultTimeout(12000);
 page.setDefaultNavigationTimeout(12000);
 try{
  await page.goto('http://somaris.test/#settings/backup');
  await page.locator('[data-settings-heading]').waitFor();
  const file=page.locator('[data-config-import-file]');
  await file.setInputFiles({
   name:'refresh-settings.json',mimeType:'application/json',
   buffer:Buffer.from(JSON.stringify({format:'somaris-config',version:2,settings:{history_retention:60000},rooms:[]})),
  });
  const preview=page.locator('[data-config-preview]');
  await preview.focus();
  await page.evaluate(()=>{
   (window as unknown as {__refreshProbe?:{file:Element|null;preview:Element|null}}).__refreshProbe={
    file:document.querySelector('[data-config-import-file]'),
    preview:document.querySelector('[data-config-preview]'),
   };
  });
  diagnosticsChanged=true;
  await changedRefresh;
  await page.locator('.service-status__full').filter({hasText:/^Service responding$/}).waitFor();
  const preserved=await page.evaluate(()=>{
   const probe=(window as unknown as {__refreshProbe?:{file:Element|null;preview:Element|null}}).__refreshProbe;
   return {
    sameFileInput:probe?.file===document.querySelector('[data-config-import-file]'),
    sameFocusedControl:probe?.preview===document.querySelector('[data-config-preview]'),
    selectedFileCount:document.querySelector<HTMLInputElement>('[data-config-import-file]')?.files?.length??0,
    focused:document.activeElement===document.querySelector('[data-config-preview]'),
   };
  });
  assert.deepEqual(preserved,{sameFileInput:true,sameFocusedControl:true,selectedFileCount:1,focused:true});
 }finally{await page.close();}
});

test('deferred Settings polling flushes the current draft after focus leaves its editor',{timeout:15000},async()=>{
 let diagnosticsChanged=false;
 let requestsAfterChange=0;
 let finishChangedRefresh!:()=>void;
 const changedRefresh=new Promise<void>(resolve=>{finishChangedRefresh=resolve;});
 const refreshPaths=new Set(['/api/control/v1/devices','/api/v1/devices','/api/v1/diagnostics','/api/dev/simulators','/api/control/v1/audit-log','/api/control/v1/rooms']);
 const api=async(route:Route):Promise<boolean>=>{
  const request=route.request();
  const path=new URL(request.url()).pathname;
  if(diagnosticsChanged&&request.method()==='GET'&&refreshPaths.has(path)&&++requestsAfterChange===refreshPaths.size)finishChangedRefresh();
  if(request.method()==='GET'&&path==='/api/v1/diagnostics'&&diagnosticsChanged){
   await respond(route,{...diagnostics,scanner:{...diagnostics.scanner,adapter_available:true,status:'adapter_available'}});
   return true;
  }
  return fixtureApi(route);
 };
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,api);
 page.setDefaultTimeout(12000);
 try{
  await page.goto('http://somaris.test/#settings/service');
  await page.locator('[data-settings-heading]').waitFor();
  await page.locator('#setting-history_api_enabled').check();
  await page.waitForFunction(()=>!document.querySelector<HTMLInputElement>('#setting-history_retention')?.disabled);
  const retention=page.locator('#setting-history_retention');
  await retention.fill('60000');
  await page.evaluate(()=>{
   (window as unknown as {__deferredProbe?:{input:Element|null;heading:Element|null}}).__deferredProbe={
    input:document.querySelector('#setting-history_retention'),
    heading:document.querySelector('[data-settings-heading]'),
   };
  });
  diagnosticsChanged=true;
  await changedRefresh;
  await page.waitForTimeout(50);
  assert.equal(await page.locator('#setting-history_retention').inputValue(),'60000');
  assert.equal(await page.locator('#setting-history_retention').evaluate(element=>document.activeElement===element),true);
  assert.match((await page.locator('.service-status__full').innerText()).toLowerCase(),/bluetooth unavailable/);
  await page.locator('[data-settings-heading]').focus();
  await page.locator('.service-status__full').filter({hasText:/^Service responding$/}).waitFor();
  const preserved=await page.evaluate(()=>{
   const probe=(window as unknown as {__deferredProbe?:{input:Element|null;heading:Element|null}}).__deferredProbe;
   return {
    sameInput:probe?.input===document.querySelector('#setting-history_retention'),
    sameHeading:probe?.heading===document.querySelector('[data-settings-heading]'),
    value:document.querySelector<HTMLInputElement>('#setting-history_retention')?.value,
    saveEnabled:document.querySelector<HTMLButtonElement>('[data-service-save]')?.disabled===false,
   };
  });
  assert.deepEqual(preserved,{sameInput:true,sameHeading:true,value:'60000',saveEnabled:true});
 }finally{await page.close();}
});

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
}};
const checks={checks:[]};
const auth={configured:true,authenticated:true,setup_required:false};

const fixtureGetHandlers:Record<string,(route:Route)=>Promise<void>>={
 '/api/v1/demo':route=>respond(route,{demo_mode:false}),
 '/api/control/v1/devices':route=>respond(route,[managedDevice()]),
 '/api/v1/devices':route=>respond(route,[{logical_id:'main',advertised_name:'Living Room Main Window',is_simulated:true,freshness:'fresh',last_seen_at:now}]),
 '/api/v1/diagnostics':route=>respond(route,diagnostics),
 '/api/dev/simulators':route=>respond(route,[]),
 '/api/control/v1/audit-log':route=>respond(route,[]),
 '/api/control/v1/rooms':route=>respond(route,[]),
 '/api/control/v1/settings':route=>route.fulfill({json:{data:settings},headers:{ETag:'"refresh-settings-fixture"'}}),
 '/api/control/v1/auth':route=>respond(route,auth),
 '/api/control/v1/setup-checks':route=>respond(route,checks),
};

async function fixtureApi(route:Route):Promise<boolean>{
 const request=route.request();
 const path=new URL(request.url()).pathname;
 const handler=request.method()==='GET'?fixtureGetHandlers[path]:undefined;
 if(handler){await handler(route);return true;}
 if(path.startsWith('/api/')){
  await route.fulfill({status:501,json:{error:{message:`Unexpected test API request: ${request.method()} ${path}`}}});
  return true;
 }
 return false;
}

test('same-route reconciliation clears a submitted passphrase after an authentication error',{timeout:10000},async()=>{
 const api=async(route:Route):Promise<boolean>=>{
  const request=route.request();
  const path=new URL(request.url()).pathname;
  if(request.method()==='GET'&&path==='/api/control/v1/auth'){
   await respond(route,{configured:true,authenticated:false,setup_required:false});
   return true;
  }
  if(request.method()==='POST'&&path==='/api/control/v1/auth/login'){
   await route.fulfill({status:401,json:{error:{message:'The passphrase was not accepted.'}}});
   return true;
  }
  return fixtureApi(route);
 };
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,api);
 try{
  await page.goto('http://somaris.test/#settings/account');
  await page.locator('[data-admin-login]').waitFor();
  const passphrase=page.locator('[data-admin-login] input[type="password"]');
  await passphrase.fill('synthetic-secret-value');
  await page.getByRole('button',{name:'Sign in'}).click();
  await page.getByText(/Sign in failed/).waitFor();
  assert.equal(await passphrase.inputValue(),'');
 }finally{await page.close();}
});

test('a rejected administrator setup keeps its one-time code available for retry',{timeout:10000},async()=>{
 const api=async(route:Route):Promise<boolean>=>{
  const request=route.request();
  const path=new URL(request.url()).pathname;
  if(request.method()==='GET'&&path==='/api/control/v1/auth'){
   await respond(route,{configured:false,authenticated:false,setup_required:true});
   return true;
  }
  if(request.method()==='POST'&&path==='/api/control/v1/auth/setup'){
   await route.fulfill({status:400,json:{error:{message:'The setup code was not accepted.'}}});
   return true;
  }
  return fixtureApi(route);
 };
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,api);
 try{
  await page.goto('http://somaris.test/#settings/account');
  await page.locator('[data-admin-setup]').waitFor();
  const code=page.locator('[data-admin-setup] input[name="code"]');
  const passphrase=page.locator('[data-admin-setup] input[name="passphrase"]');
  await code.fill('synthetic-one-time-code');
  await passphrase.fill('synthetic-secret-value');
  await page.getByRole('button',{name:'Set passphrase'}).click();
  await page.getByText(/Could not set the passphrase/).waitFor();
  assert.equal(await code.inputValue(),'synthetic-one-time-code');
  assert.equal(await passphrase.inputValue(),'synthetic-secret-value');
 }finally{await page.close();}
});

test('Save and Discard replace service fields with the confirmed server snapshot',{timeout:10000},async()=>{
 let savedRetention=50000;
 let settingsVersion=1;
 const snapshot=()=>({
  ...settings,
  values:{...settings.values,history_api_enabled:{...settings.values.history_api_enabled,value:true},history_retention:{...settings.values.history_retention,value:savedRetention}},
 });
 const api=async(route:Route):Promise<boolean>=>{
  const request=route.request();
  const path=new URL(request.url()).pathname;
  if(request.method()==='GET'&&path==='/api/control/v1/settings'){
   await route.fulfill({json:{data:snapshot()},headers:{ETag:`"service-settings-${settingsVersion}"`}});
   return true;
  }
  if(request.method()==='PUT'&&path==='/api/control/v1/settings'){
   const update=request.postDataJSON() as {history_retention?:number};
   savedRetention=(update.history_retention??0)+1000;
   settingsVersion++;
   await route.fulfill({json:{data:{settings:snapshot()}},headers:{ETag:`"service-settings-${settingsVersion}"`}});
   return true;
  }
  return fixtureApi(route);
 };
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,api);
 try{
  await page.goto('http://somaris.test/#settings/service');
  await page.locator('[data-settings-heading]').waitFor();
  const retention=page.locator('#setting-history_retention');
  await retention.fill('60000');
  await page.locator('[data-service-save]').click();
  await page.waitForFunction(()=>document.querySelector<HTMLInputElement>('#setting-history_retention')?.value==='61000');
  assert.equal(await page.locator('[data-service-save]').isDisabled(),true);
  await retention.fill('70000');
  await page.locator('[data-action="settings-discard"]').click();
  assert.equal(await retention.inputValue(),'61000');
  assert.equal(await page.locator('[data-service-save]').isDisabled(),true);
 }finally{await page.close();}
});

test('a fresh Settings ETag invalidates an older portable-config preview',{timeout:12000},async()=>{
 let settingsEtag='"settings-before-refresh"';
 const api=async(route:Route):Promise<boolean>=>{
  const request=route.request();
  const path=new URL(request.url()).pathname;
  if(request.method()==='GET'&&path==='/api/control/v1/settings'){
   await route.fulfill({json:{data:settings},headers:{ETag:settingsEtag}});
   return true;
  }
  if(request.method()==='GET'&&path==='/api/control/v1/config/export'){
   await route.fulfill({json:{data:{format:'somaris-config',version:2,settings:{},rooms:[]}},headers:{ETag:'"config-fixture"'}});
   return true;
  }
  if(request.method()==='POST'&&path==='/api/control/v1/config/preview'){
   await route.fulfill({json:{data:{
    setting_changes:[{key:'history_retention',current:50000,imported:60000,requires_restart:false}],
    rooms_added:[],rooms_renamed:[],skipped_environment_settings:[],pending_restart:[],
   }},headers:{ETag:'"preview-before-refresh"'}});
   return true;
  }
  return fixtureApi(route);
 };
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,api);
 page.setDefaultTimeout(10000);
 try{
  await page.goto('http://somaris.test/#settings/backup');
  await page.locator('[data-settings-heading]').waitFor();
  await page.locator('[data-config-import-file]').setInputFiles({
   name:'etag-settings.json',mimeType:'application/json',
   buffer:Buffer.from(JSON.stringify({format:'somaris-config',version:2,settings:{history_retention:60000},rooms:[]})),
  });
  await page.locator('[data-config-preview]').click();
  await page.getByText(/Preview ready for etag-settings.json/).waitFor();
  assert.equal(await page.locator('[data-config-preview-ready]').count(),1);
  await page.locator('.settings-section-nav a[href="#settings/health"]').click();
  await page.waitForURL('**/#settings/health');
  settingsEtag='"settings-after-refresh"';
  const refreshedSettings=page.waitForResponse(response=>
   response.request().method()==='GET'
    &&new URL(response.url()).pathname==='/api/control/v1/settings'
    &&response.headers()['etag']==='"settings-after-refresh"',
  );
  await page.getByRole('button',{name:'Refresh checks'}).click();
  await refreshedSettings;
  await page.locator('.settings-section-nav a[href="#settings/backup"]').click();
  await page.waitForURL('**/#settings/backup');
  assert.equal(await page.locator('[data-config-preview-ready]').count(),0);
  assert.equal(await page.locator('[data-config-import]').isDisabled(),true);
 }finally{await page.close();}
});
