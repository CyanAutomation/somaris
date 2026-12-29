import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createServer,type ServerResponse} from 'node:http';
import {readFile} from 'node:fs/promises';
import {chromium,webkit,type Browser,type Page} from 'playwright';

const settings={values:{
 simulator_enabled:{value:true,default:false,source:'env',locked:true,requires_restart:true,constraints:['true','false']},
 allowed_origins:{value:[],default:[],source:'env',locked:true,requires_restart:true,constraints:[]},
 log_level:{value:'info',default:'info',source:'default',locked:false,requires_restart:true,constraints:['error','warn','info','debug']},
 history_api_enabled:{value:false,default:false,source:'default',locked:false,requires_restart:false,constraints:['true','false']},
 history_retention:{value:50000,default:50000,source:'default',locked:false,requires_restart:false,constraints:['100..500000 samples']},
 queue_max_outstanding:{value:100,default:100,source:'env',locked:true,requires_restart:true,constraints:[]},
 queue_max_queued_per_device:{value:32,default:32,source:'env',locked:true,requires_restart:true,constraints:[]},
 adapter_concurrency:{value:1,default:1,source:'env',locked:true,requires_restart:true,constraints:[]},
 adapter_scan_window_ms:{value:1000,default:1000,source:'env',locked:true,requires_restart:true,constraints:[]},
 queue_wait_timeout_seconds:{value:120,default:120,source:'env',locked:true,requires_restart:true,constraints:[]},
},pending_restart:[]};
const webkitAvailable=existsSync(webkit.executablePath());

function mockData(path:string){
 const responses=new Map<string,unknown>([
  ['/api/v1/demo',{demo_mode:false}],
  ['/api/v1/diagnostics',{demo_mode:false,simulator_ready:true}],
  ['/api/control/v1/settings',settings],
  ['/api/control/v1/auth',{configured:true,authenticated:true,setup_required:false}],
  ['/api/control/v1/setup-checks',{checks:[]}],
 ]);
 return responses.get(path)??[];
}

function workerForVersion(worker:string,version:number):string{
 if(version!==1)return worker.replace(/somaris-shell-v\d+/,`somaris-shell-v${19+version}`);
 // Model the currently deployed v19 worker for the first release.
 const manifest=worker.slice(worker.indexOf('const PRECACHE'),worker.indexOf('const STATIC_PATHS'));
 return `const CACHE_NAME = 'somaris-shell-v19';\n${manifest}
  self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE_NAME).then(cache=>cache.addAll(PRECACHE))));
  self.addEventListener('activate',event=>event.waitUntil((async()=>{
   const old=(await caches.keys()).filter(key=>key.startsWith('somaris-shell-')&&key!==CACHE_NAME);
   await Promise.all(old.map(key=>caches.delete(key)));
   await self.clients.claim();
   if(old.length)for(const client of await self.clients.matchAll({type:'window',includeUncontrolled:true}))
    client.postMessage({type:'SHELL_UPDATED',cacheName:CACHE_NAME});
  })()));
  self.addEventListener('message',event=>{if(event.data?.type==='SKIP_WAITING')self.skipWaiting();});
  self.addEventListener('fetch',event=>{
   const request=event.request,url=new URL(request.url);
   if(request.method!=='GET'||url.origin!==self.location.origin||!PRECACHE.includes(url.pathname))return;
   event.respondWith(caches.open(CACHE_NAME).then(async cache=>await cache.match(request,{ignoreSearch:true})||fetch(request)));
  });`;
}

function contentType(file:string):string{
 const types:Record<string,string>={mjs:'text/javascript',js:'text/javascript',css:'text/css',html:'text/html',webmanifest:'application/manifest+json',svg:'image/svg+xml',png:'image/png'};
 return types[file.split('.').at(-1)||'']||'application/octet-stream';
}

function assetFile(path:string):string|undefined{
 const roots:Record<string,string>={'/':'index.html','/sw.js':'sw.js','/manifest.webmanifest':'manifest.webmanifest'};
 return roots[path]??/^\/ui\/([a-z0-9.-]+)$/.exec(path)?.[1];
}

async function serveAsset(path:string,version:number,failPrecache:boolean,res:ServerResponse){
 if(failPrecache&&path==='/ui/rooms-page.mjs'){
  res.writeHead(503);res.end('fixture precache failure');return;
 }
 const file=assetFile(path);
 if(!file){res.writeHead(404);res.end();return;}
 try{
  let body=await readFile(new URL('../'+file,import.meta.url));
  if(file==='sw.js')body=Buffer.from(workerForVersion(body.toString(),version));
  if(['app.mjs','rooms-page.mjs','settings-page.mjs','add-page.mjs'].includes(file)){
   body=Buffer.concat([body,Buffer.from('\n;globalThis.__shellVersions??={};globalThis.__shellVersions['+JSON.stringify(file)+']='+version+';\n')]);
  }
  res.writeHead(200,{'content-type':contentType(file),'cache-control':'no-store'});
  res.end(body);
 }catch{res.writeHead(404);res.end();}
}

async function serveShell(){
 let version=1;
 let failPrecache=false;
 const writes:string[]=[];
 const apiReads:string[]=[];
 const server=createServer(async(req,res)=>{
  const path=new URL(req.url||'/','http://localhost').pathname;
  if(path.startsWith('/api/')){
   if(req.method!=='GET')writes.push(req.method+' '+path);
   else apiReads.push(path);
   res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
   res.end(JSON.stringify({data:mockData(path)}));
   return;
  }
  await serveAsset(path,version,failPrecache,res);
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const address=server.address();
 assert.ok(address&&typeof address!=='string');
 return {origin:'http://127.0.0.1:'+address.port,writes,apiReads,
  deploy:(next:number,fail=false)=>{version=next;failPrecache=fail;},
  close:()=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))};
}

async function waitControlled(page:Page){
 await page.waitForFunction(()=>!!navigator.serviceWorker.controller,undefined,{timeout:12000});
}

for(const [name,engine] of [['Chromium',chromium],['WebKit',webkit]] as const){
 test(name+' keeps the old shell coherent in a dirty tab across another tab’s update',{timeout:45000,skip:engine===webkit&&!webkitAvailable?'WebKit browser binary is unavailable in this environment.':false},async()=>{
  const server=await serveShell();
  let browser:Browser|undefined;
  let context:Awaited<ReturnType<Browser['newContext']>>|undefined;
  try{
   const executablePath=engine===chromium?process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH:undefined;
   browser=await engine.launch({headless:true,...(executablePath?{executablePath}:{})});
   context=await browser.newContext();
   const a=await context.newPage();
   await a.goto(server.origin);
   await waitControlled(a);
   const b=await context.newPage();
   b.setDefaultTimeout(7000);
   await b.goto(server.origin+'/#settings/service');
   await b.locator('#setting-log_level').waitFor();
   await b.locator('#setting-log_level').selectOption('debug');
   await b.keyboard.press('Tab');
   await b.locator('.settings-draft-status').getByText('Unsaved changes').waitFor();
   assert.equal(await b.evaluate(()=> (globalThis as unknown as {__shellVersions:Record<string,number>}).__shellVersions['app.mjs']),1);
   server.deploy(2);
   await a.evaluate(async()=>{const reg=await navigator.serviceWorker.getRegistration('/');if(!reg)throw Error('No registration');await reg.update();});
   await a.locator('[data-action="pwa-update"]').waitFor();
   await a.locator('[data-action="pwa-update"]').click();
   await a.waitForFunction(()=> (globalThis as unknown as {__shellVersions?:Record<string,number>}).__shellVersions?.['app.mjs']===2);
   await b.locator('[data-update-status]').getByText(/save or discard/i).waitFor();
   assert.equal(await b.locator('#setting-log_level').inputValue(),'debug');
   await b.evaluate(()=>{location.hash='#rooms';});
   await b.waitForFunction(()=>document.title==='Rooms · Somaris');
   const versions=await b.evaluate(()=> (globalThis as unknown as {__shellVersions:Record<string,number>}).__shellVersions);
   assert.equal(versions['rooms-page.mjs'],1,'old tab must load its own version of a previously unused lazy module; observed '+JSON.stringify(versions));
   await context.setOffline(true);
   const offlineModule=await b.evaluate(async()=>await (await fetch('/ui/rooms-page.mjs?offline')).text());
   assert.match(offlineModule,/"rooms-page\.mjs"/);
   assert.match(offlineModule,/=1;/);
   await context.setOffline(false);
   // A second activation must retain the still-open first release as well.
   server.deploy(3);
   await a.evaluate(async()=>{const reg=await navigator.serviceWorker.getRegistration('/');if(!reg)throw Error('No registration');await reg.update();});
   await a.locator('[data-action="pwa-update"]').click();
   await a.waitForFunction(()=> (globalThis as unknown as {__shellVersions?:Record<string,number>}).__shellVersions?.['app.mjs']===3);
   await b.evaluate(()=>{location.hash='#add';});
   await b.waitForFunction(()=>document.title==='Add a blind · Somaris');
   assert.equal(await b.evaluate(()=> (globalThis as unknown as {__shellVersions:Record<string,number>}).__shellVersions['add-page.mjs']),1);
   await b.evaluate(()=>{location.hash='#settings/service';});
   await b.locator('#setting-log_level').waitFor();
   assert.equal(await b.locator('#setting-log_level').inputValue(),'debug');
   await b.locator('[data-action="settings-discard"]').click();
   await b.waitForFunction(()=> (globalThis as unknown as {__shellVersions?:Record<string,number>}).__shellVersions?.['app.mjs']===3);
   assert.equal(await b.locator('#setting-log_level').inputValue(),'info');
   assert.deepEqual(server.writes,[]);
   const reads=server.apiReads.length;
   await b.evaluate(async()=>{await fetch('/api/test-read');await fetch('/api/test-read');});
   assert.equal(server.apiReads.length,reads+2,'API reads must bypass the shell cache');
   const api=await b.evaluate(async()=>await (await fetch('/api/test-write',{method:'POST',body:'synthetic'})).status);
   assert.equal(api,200);
   await b.reload();
   assert.deepEqual(server.writes,['POST /api/test-write'],'reload must not replay writes');
  }finally{await context?.close();await browser?.close();await server.close();}
 });

 test(name+' keeps the working shell after a failed precache and recovers on retry',{timeout:45000,skip:engine===webkit&&!webkitAvailable?'WebKit browser binary is unavailable in this environment.':false},async()=>{
  const server=await serveShell();
  let browser:Browser|undefined;
  let context:Awaited<ReturnType<Browser['newContext']>>|undefined;
  try{
   const executablePath=engine===chromium?process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH:undefined;
   browser=await engine.launch({headless:true,...(executablePath?{executablePath}:{})});
   context=await browser.newContext();
   const page=await context.newPage();
   await page.goto(server.origin);
   await waitControlled(page);
   server.deploy(2,true);
   const failed=await page.evaluate(async()=>{
    const registration=await navigator.serviceWorker.getRegistration('/');
    if(!registration)throw Error('No registration');
    const terminal=new Promise<string>((resolve,reject)=>{
     const timer=setTimeout(()=>reject(Error('Update did not finish')),12000);
     registration.addEventListener('updatefound',()=>{
      const worker=registration.installing;
      if(!worker)return;
      const check=()=>{
       if(worker.state==='redundant'||worker.state==='installed'){
        clearTimeout(timer);
        resolve(worker.state);
       }
      };
      worker.addEventListener('statechange',check);
      check();
     },{once:true});
    });
    await registration.update();
    return terminal;
   });
   assert.equal(failed,'redundant');
   const cached=await page.evaluate(()=>caches.keys());
   assert.ok(cached.includes('somaris-shell-v19'));
   assert.ok(!cached.includes('somaris-shell-v21'));
   await context.setOffline(true);
   await page.reload();
   await page.waitForFunction(()=> (globalThis as unknown as {__shellVersions?:Record<string,number>}).__shellVersions?.['app.mjs']===1);
   await context.setOffline(false);
   server.deploy(2);
   await page.evaluate(async()=>{
    const registration=await navigator.serviceWorker.getRegistration('/');
    if(!registration)throw Error('No registration');
    await registration.update();
   });
   await page.locator('[data-action="pwa-update"]').click();
   await page.waitForFunction(()=> (globalThis as unknown as {__shellVersions?:Record<string,number>}).__shellVersions?.['app.mjs']===2);
   assert.deepEqual(server.writes,[]);
  }finally{await context?.close();await browser?.close();await server.close();}
 });
}
