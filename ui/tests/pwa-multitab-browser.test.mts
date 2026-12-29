import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http';
import {readFile, readdir} from 'node:fs/promises';
import {basename, extname} from 'node:path';
import {chromium, webkit, type Browser, type BrowserType} from 'playwright';

const uiDirectory=new URL('../',import.meta.url);
const now=new Date().toISOString();
const devices=[{
 enrollment:{id:'bedroom-main',logical_id:'bedroom-main',room:'Bedroom',label:'Bedroom — Main Window',is_simulated:true},
 availability:'ready',last_seen_at:now,position:{current_closed_percent:25},position_freshness:'fresh',position_observed_at:now,
 capabilities:{set_position:true},
}];
const webkitAvailable=existsSync(webkit.executablePath());

function json(response:ServerResponse,data:unknown,status=200):void {
 response.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
 response.end(JSON.stringify({data}));
}

async function releaseAssets(version:'v20'|'v21'):Promise<Map<string,Buffer>> {
 const assets=new Map<string,Buffer>();
 for(const name of await readdir(uiDirectory)){
  const extension=extname(name);
  if(!['.html','.css','.mjs','.js','.svg','.png','.webmanifest'].includes(extension))continue;
  let body=await readFile(new URL(name,uiDirectory));
  if(name==='index.html')body=Buffer.from(body.toString().replace('<head>',`<head><script>globalThis.__shellRelease=${JSON.stringify(version)}</script>`));
  if(name==='sw.js')body=Buffer.from(body.toString().replace(/somaris-shell-v\d+/,`somaris-shell-${version}`));
  if(extension==='.mjs')body=Buffer.from(`${body.toString()}\n;globalThis.__somarisAssetVersions??={};globalThis.__somarisAssetVersions[${JSON.stringify(`/ui/${name}`)}]=${JSON.stringify(version)};\n`);
  assets.set(name,body);
 }
 return assets;
}

async function startServer():Promise<{server:ReturnType<typeof createServer>;origin:string;setRelease:(version:'v20'|'v21')=>void;releaseRoomPost:()=>void;roomPostSeen:Promise<{tab:string|null;name:string}>;rooms:Array<{id:string;name:string;blind_count:number}>;}> {
 const releases=new Map([['v20',await releaseAssets('v20')],['v21',await releaseAssets('v21')]]);
 let activeRelease:'v20'|'v21'='v20';
 const rooms:Array<{id:string;name:string;blind_count:number}>=[];
 let releasePost=()=>{};
 let markPostSeen:(request:{tab:string|null;name:string})=>void=()=>{};
 const roomPostSeen=new Promise<{tab:string|null;name:string}>(resolve=>{markPostSeen=resolve;});
 const server=createServer((request,response)=>{void handle(request,response);});
 const handle=async(request:IncomingMessage,response:ServerResponse):Promise<void>=>{
  const url=new URL(request.url||'/',`http://${request.headers.host||'127.0.0.1'}`);
  const path=url.pathname;
  if(path.startsWith('/api/')){
   if(request.method==='GET'){
    if(path==='/api/v1/demo')return json(response,{demo_mode:true});
    if(path==='/api/control/v1/devices')return json(response,devices);
    if(path==='/api/v1/devices')return json(response,devices.map(device=>({...device.enrollment,freshness:'fresh',last_seen_at:now})));
    if(path==='/api/v1/diagnostics')return json(response,{demo_mode:true,simulator_ready:true});
    if(path==='/api/dev/simulators'||path==='/api/control/v1/audit-log')return json(response,[]);
    if(path==='/api/control/v1/rooms')return json(response,rooms);
    return json(response,[]);
   }
   if(path==='/api/demo/session'&&request.method==='POST')return json(response,{demo_mode:true});
   if(path==='/api/control/v1/rooms'&&request.method==='POST'){
    let raw='';
    for await(const chunk of request)raw+=chunk;
    const payload=JSON.parse(raw) as {name:string};
    markPostSeen({tab:request.headers['x-test-tab']?.toString()||null,name:payload.name});
    await new Promise<void>(resolve=>{releasePost=resolve;});
    const room={id:`room-${rooms.length+1}`,name:payload.name,blind_count:0};
    rooms.push(room);
    return json(response,room,201);
   }
   response.writeHead(204);response.end();return;
  }
  let assetName:string;
  if(path==='/')assetName='index.html';
  else if(path==='/manifest.webmanifest')assetName='manifest.webmanifest';
  else if(path==='/sw.js')assetName='sw.js';
  else if(path.startsWith('/ui/'))assetName=basename(path);
  else {response.writeHead(404);response.end();return;}
  const body=releases.get(activeRelease)?.get(assetName);
  if(!body){response.writeHead(404);response.end();return;}
  const extension=extname(assetName);
  const contentType:Record<string,string>={'.html':'text/html','.css':'text/css','.mjs':'text/javascript','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.webmanifest':'application/manifest+json'};
  response.writeHead(200,{'Content-Type':contentType[extension]||'application/octet-stream',...(path==='/sw.js'?{'Cache-Control':'no-cache','Service-Worker-Allowed':'/'}:{'Cache-Control':'no-store'})});
  response.end(body);
 };
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const address=server.address();
 if(!address||typeof address==='string')throw new Error('Could not start the local PWA test server.');
 return {server,origin:`http://127.0.0.1:${address.port}`,setRelease:version=>{activeRelease=version;},releaseRoomPost:()=>releasePost(),roomPostSeen,rooms};
}

async function runUpdateCase(browserType:BrowserType,browserLabel:string,executablePath?:string):Promise<void> {
 const {server,origin,setRelease,releaseRoomPost,roomPostSeen,rooms}=await startServer();
 let browser:Browser|undefined;
 try{
  browser=await browserType.launch({headless:true,...(executablePath?{executablePath}:{})});
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  try{
   const first=await context.newPage();
   const second=await context.newPage();
   await second.addInitScript(()=>{
    const fetchNative=window.fetch.bind(window);
    window.fetch=(input,init={})=>{
     const url=typeof input==='string'||input instanceof URL?String(input):input.url;
     if(new URL(url,location.href).pathname.startsWith('/api/')){
      const headers=new Headers(input instanceof Request?input.headers:undefined);
      new Headers(init.headers).forEach((value,name)=>headers.set(name,value));
      headers.set('X-Test-Tab','B');
      init={...init,headers};
     }
     return fetchNative(input,init);
    };
   });
   await first.goto(origin);await second.goto(origin);
   await first.locator('[data-device-card]').first().waitFor();
   await second.locator('[data-device-card]').first().waitFor();
   await Promise.all([first.evaluate(()=>navigator.serviceWorker.ready),second.evaluate(()=>navigator.serviceWorker.ready)]);
   assert.equal(await first.evaluate(()=>globalThis.__shellRelease),'v20');
   assert.equal(await second.evaluate(()=>globalThis.__shellRelease),'v20');

   await second.evaluate(()=>{location.hash='#rooms';});
   await second.waitForURL('**/#rooms');
   await second.locator('[data-action="room-create"]').first().click();
   await second.locator('[data-room-create-name]').fill('Deferred Draft Room');
   assert.equal(await second.evaluate(()=>globalThis.__somarisAssetVersions?.['/ui/rooms-page.mjs']),'v20');

   setRelease('v21');
   await first.evaluate(async()=>{const registration=await navigator.serviceWorker.getRegistration('/');if(!registration)throw new Error('No service worker registration.');await registration.update();});
   await first.locator('[data-update-status]').waitFor();
   await first.getByRole('button',{name:'Install update'}).click();
   await first.waitForFunction(()=>globalThis.__shellRelease==='v21');
   await first.evaluate(()=>{location.hash='#rooms';});
   await first.waitForURL('**/#rooms');
   await first.waitForFunction(()=>globalThis.__somarisAssetVersions?.['/ui/rooms-page.mjs']==='v21');
   assert.equal(await second.locator('[data-room-create-name]').inputValue(),'Deferred Draft Room');
   assert.match(await second.locator('[data-update-status]').innerText(),/reload automatically after you save or discard drafts/i);
   assert.equal(await second.evaluate(()=>globalThis.__shellRelease),'v20');

   await second.locator('[data-room-create] button[type="submit"]').click();
   let postTimer:ReturnType<typeof setTimeout>;
   let post:{tab:string|null;name:string};
   try{
    post=await Promise.race([
     roomPostSeen,
     new Promise<never>((_resolve,reject)=>{postTimer=setTimeout(()=>reject(new Error(`${browserLabel} reloaded before the room draft was submitted.`)),5000);}),
    ]);
   }finally{clearTimeout(postTimer!);}
   assert.deepEqual(post,{tab:'B',name:'Deferred Draft Room'});
   assert.equal(await second.evaluate(()=>globalThis.__shellRelease),'v20','B stays on its pinned shell while the save is active');
   releaseRoomPost();
   await second.waitForFunction(()=>globalThis.__shellRelease==='v21',{timeout:20000});
   await second.locator('.room-management-card').getByText('Deferred Draft Room',{exact:true}).waitFor({timeout:10000});
   assert.deepEqual(rooms.map(room=>room.name),['Deferred Draft Room']);
   assert.equal(await second.evaluate(()=>globalThis.__somarisAssetVersions?.['/ui/rooms-page.mjs']),'v21');
  }finally{await context.close();}
 }finally{
  releaseRoomPost();
  await browser?.close();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
 }
}

test('two-tab PWA update keeps Chromium drafts and shell assets coherent',async()=>{
 await runUpdateCase(chromium,'Chromium',process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH);
});

test('two-tab PWA update keeps WebKit drafts and shell assets coherent',{skip:webkitAvailable?false:'WebKit browser binary is unavailable in this environment.'},async()=>{
 await runUpdateCase(webkit,'WebKit');
});

test('installed shell shows only the connection screen after an offline relaunch',async()=>{
 const {server,origin}=await startServer();
 const browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});
 try{
  const context=await browser.newContext();
  const page=await context.newPage();
  await page.goto(origin);
  await page.locator('[data-device-card]').first().waitFor();
  await page.evaluate(async()=>{
   await navigator.serviceWorker.ready;
   if(!navigator.serviceWorker.controller)await new Promise<void>(resolve=>navigator.serviceWorker.addEventListener('controllerchange',()=>resolve(),{once:true}));
  });
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('heading',{name:'Connect to Somaris'}).waitFor();
  assert.equal(await page.getByRole('link',{name:'Settings',exact:true}).count(),0);
  assert.equal(await page.locator('[data-device-card]:visible').count(),0);
  await context.setOffline(false);
  await page.locator('[data-device-card]').first().waitFor();
  await context.close();
 }finally{
  await browser.close();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
 }
});
