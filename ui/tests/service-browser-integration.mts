import {after,before,describe,test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,readdir,readFile,readlink,rm} from 'node:fs/promises';
import {spawn,type ChildProcess} from 'node:child_process';
import {createServer,type AddressInfo,type Server} from 'node:net';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {chromium,webkit,type Browser,type BrowserContext,type BrowserType,type Page} from 'playwright';

type Envelope<T>={data:T};
type Simulator={
 id:string;
 current_closed_percent:number;
 target_closed_percent:number;
 motor_current_closed_percent:number;
 motor_target_closed_percent:number;
 motor_stalled:boolean;
 telemetry_paused:boolean;
 scenario:string;
 battery_state:string;
 battery_percent_estimate:number;
};
type CommandAttempt={write_state:string;failure_cause?:string|null};
type Command={
 id:string;
 status:string;
 write_state:string;
 retryable:boolean;
 attempts:CommandAttempt[];
};
type ManagedDevice={
 enrollment:{id:string;label:string;logical_id:string;is_simulated:boolean};
 availability:string;
 movement_reconciliation_required?:boolean;
};
type Observation={id:string;battery?:{status?:string;percent_estimate?:number|null;observed_at?:string|null}|null};
type SimulatorSettings={
 scenario?:string;
 wireless_profile?:string;
 battery_state?:string;
 battery_percent_estimate?:number;
 travel_rate_percent_per_second?:number;
};
type RunningService={origin:string;dataDirectory:string;child:ChildProcess;stop:()=>Promise<void>};

class AddressInUseError extends Error{}

const label='Browser Integration Blind';
const engines:Array<{name:string;engine:BrowserType}>=[
 {name:'Chromium',engine:chromium},
 {name:'WebKit',engine:webkit},
];

async function json<T>(origin:string,path:string,method='GET',body?:unknown):Promise<T>{
 const response=await fetch(`${origin}${path}`,{
  method,
  headers:body===undefined?undefined:{'Content-Type':'application/json'},
  body:body===undefined?undefined:JSON.stringify(body),
  signal:AbortSignal.timeout(3_000),
 });
 if(!response.ok)throw new Error(`${method} ${path} returned ${response.status}: ${await response.text()}`);
 const payload=await response.json() as Envelope<T>;
 if(!('data' in payload))throw new Error(`${method} ${path} returned no data envelope`);
 return payload.data;
}

async function waitUntil<T>(description:string,read:()=>Promise<T>,ready:(value:T)=>boolean,timeoutMs=12_000):Promise<T>{
 const deadline=Date.now()+timeoutMs;
 let latest:T|undefined;
 let lastError:unknown;
 while(Date.now()<deadline){
  try{
   latest=await read();
   if(ready(latest))return latest;
  }catch(error){lastError=error;}
  await new Promise(resolveDelay=>setTimeout(resolveDelay,25));
 }
 const last=lastError?`; last error: ${String(lastError)}`:latest===undefined?'':`; last value: ${JSON.stringify(latest)}`;
 throw new Error(`Timed out waiting for ${description}${last}`);
}

// This is a port candidate, not a reservation; startService retries immediately if the OS reuses it.
async function candidatePort():Promise<number>{
 const listener=createServer();
 const port=await listenLoopbackServer(listener);
 await closeServer(listener);
 return port;
}

async function listenLoopbackServer(listener:Server):Promise<number>{
 await new Promise<void>((resolveListen,reject)=>{
  listener.once('error',reject);
  listener.listen(0,'127.0.0.1',resolveListen);
 });
 const address=listener.address();
 if(!address||typeof address==='string')throw new Error('Could not reserve an ephemeral loopback port.');
 return (address as AddressInfo).port;
}

async function closeServer(listener:Server):Promise<void>{
 await new Promise<void>((resolveClose,reject)=>listener.close(error=>error?reject(error):resolveClose()));
}

type StopTimeouts={graceMs?:number;forceMs?:number};

function isAlreadyStopped(child:ChildProcess):boolean{
 return child.pid===undefined||child.exitCode!==null||child.signalCode!==null;
}

function waitForChildStop(child:ChildProcess,timeoutMs:number):Promise<boolean>{
 if(isAlreadyStopped(child))return Promise.resolve(true);
 return new Promise(resolveStop=>{
  let timer:NodeJS.Timeout|undefined;
  let settled=false;
  const finish=(stopped:boolean)=>{
   if(settled)return;
   settled=true;
   if(timer)clearTimeout(timer);
   child.off('exit',onExit);
   child.off('error',onError);
   resolveStop(stopped);
  };
  const onExit=()=>finish(true);
  const onError=()=>finish(isAlreadyStopped(child));
  child.once('exit',onExit);
  child.once('error',onError);
  timer=setTimeout(()=>finish(isAlreadyStopped(child)),timeoutMs);
  if(isAlreadyStopped(child))finish(true);
 });
}

async function signalAndWaitForStop(child:ChildProcess,signal:NodeJS.Signals,timeoutMs:number):Promise<boolean>{
 if(isAlreadyStopped(child))return true;
 if(!child.kill(signal))return isAlreadyStopped(child);
 return waitForChildStop(child,timeoutMs);
}

async function stopChild(child:ChildProcess,timeouts:StopTimeouts={}):Promise<void>{
 if(isAlreadyStopped(child))return;
 if(await signalAndWaitForStop(child,'SIGTERM',timeouts.graceMs??3_000))return;
 if(await signalAndWaitForStop(child,'SIGKILL',timeouts.forceMs??3_000))return;
 throw new Error('Somaris did not exit after SIGKILL during cleanup.');
}

async function startSignalTestChild(onTerminate:'exit'|'ignore'):Promise<ChildProcess>{
 const terminate=onTerminate==='exit'?'process.exit(0)':'void 0';
 const source=`process.on('SIGTERM',()=>${terminate});process.send?.('ready');setInterval(()=>{},60_000);`;
 const child=spawn(process.execPath,['-e',source],{stdio:['ignore','ignore','ignore','ipc']});
 await new Promise<void>((resolveReady,reject)=>{
  const onError=(error:Error)=>reject(error);
  child.once('error',onError);
  child.once('message',message=>{
   child.off('error',onError);
   if(message==='ready')resolveReady();
   else reject(new Error('Signal test process did not report readiness.'));
  });
 });
 return child;
}

describe('test service process cleanup',()=>{
 test('an already exited child needs no signal',async()=>{
  const child=spawn(process.execPath,['-e','process.exit(0)'],{stdio:'ignore'});
  await new Promise<void>((resolveExit,reject)=>{
   child.once('error',reject);
   child.once('exit',()=>resolveExit());
  });
  let signalCount=0;
  child.kill=()=>{signalCount++;return false;};
  await stopChild(child);
  assert.equal(child.exitCode,0);
  assert.equal(child.signalCode,null);
  assert.equal(signalCount,0);
 });

 test('a graceful termination handler exits cleanly',async()=>{
  const child=await startSignalTestChild('exit');
  await stopChild(child);
  assert.equal(child.exitCode,0);
  assert.equal(child.signalCode,null);
 });

 test('an unresponsive child is force-stopped',async()=>{
  const child=await startSignalTestChild('ignore');
  try{
   await stopChild(child,{graceMs:0});
   assert.equal(child.signalCode,'SIGKILL');
  }finally{
   if(child.exitCode===null&&child.signalCode===null)await stopChild(child);
  }
 });

 test('a spawn error without an exit event is already stopped',async()=>{
  const child=spawn(`${process.execPath}.missing`,[],{stdio:'ignore'});
  await new Promise<void>(resolveError=>child.once('error',()=>resolveError()));
  await stopChild(child);
  assert.equal(child.pid,undefined);
 });

 test('cleanup reports when even the force-stop signal times out',async()=>{
  const child=await startSignalTestChild('ignore');
  const sendSignal=child.kill.bind(child);
  child.kill=(signal?:NodeJS.Signals)=>signal==='SIGKILL'?true:sendSignal(signal);
  try{
   await assert.rejects(stopChild(child,{graceMs:0,forceMs:0}),/did not exit after SIGKILL/);
  }finally{
   child.kill=sendSignal;
   if(child.exitCode===null&&child.signalCode===null){
    const exited=new Promise<void>(resolveExit=>child.once('exit',()=>resolveExit()));
    sendSignal('SIGKILL');
    await exited;
   }
  }
 });
});

async function listeningSocketInodes(port:number):Promise<Set<string>>{
 const endpoint=`0100007F:${port.toString(16).padStart(4,'0').toUpperCase()}`;
 try{
  const tcpTable=await readFile('/proc/net/tcp','utf8');
  return new Set(tcpTable.split('\n').slice(1).flatMap(line=>{
   const fields=line.trim().split(/\s+/);
   return fields[1]===endpoint&&fields[3]==='0A'&&fields[9]?[fields[9]]:[];
  }));
 }catch{return new Set();}
}

async function processSocketInodes(pid:number):Promise<Set<string>>{
 try{
  const descriptors=await readdir(`/proc/${pid}/fd`);
  const inodes=await Promise.all(descriptors.map(async descriptor=>{
   try{
    const target=await readlink(`/proc/${pid}/fd/${descriptor}`);
    return /^socket:\[(\d+)\]$/.exec(target)?.[1];
   }catch{return undefined;}
  }));
  return new Set(inodes.filter((inode):inode is string=>inode!==undefined));
 }catch{return new Set();}
}

async function processOwnsLoopbackPort(child:ChildProcess,port:number):Promise<boolean>{
 if(process.platform!=='linux')throw new Error('The service browser integration harness currently requires Linux process socket ownership checks.');
 if(child.pid===undefined)return false;
 const [listening,owned]=await Promise.all([listeningSocketInodes(port),processSocketInodes(child.pid)]);
 return [...listening].some(inode=>owned.has(inode));
}

async function serviceIsReady(origin:string,port:number,child:ChildProcess):Promise<boolean>{
 let response:Response;
 try{response=await fetch(`${origin}/api/v1/health`,{signal:AbortSignal.timeout(500)});}catch{return false;}
 return response.status===200&&await processOwnsLoopbackPort(child,port);
}

async function waitForService(origin:string,port:number,child:ChildProcess,spawnError:()=>Error|undefined,startupOutput:()=>string):Promise<void>{
 const deadline=Date.now()+20_000;
 while(Date.now()<deadline){
  const processError=spawnError();
  if(processError)throw processError;
  if(isAlreadyStopped(child))throw new Error(`Somaris exited before becoming ready: ${startupOutput().trim()||`exit ${child.exitCode??child.signalCode??'no process'}`}`);
  if(await serviceIsReady(origin,port,child))return;
  await new Promise(resolveDelay=>setTimeout(resolveDelay,25));
 }
 throw new Error(`Timed out waiting for the loopback Somaris health endpoint at ${origin}.`);
}

test('a health response from another process cannot establish service readiness',async()=>{
 const listener=createServer(socket=>socket.once('data',()=>socket.end('HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nhealthy')));
 const port=await listenLoopbackServer(listener);
 const unrelatedChild=spawn(process.execPath,['-e','setInterval(()=>{},60_000)'],{stdio:'ignore'});
 try{
  await new Promise<void>((resolveSpawn,reject)=>{
   unrelatedChild.once('spawn',resolveSpawn);
   unrelatedChild.once('error',reject);
  });
  const health=await fetch(`http://127.0.0.1:${port}/api/v1/health`,{signal:AbortSignal.timeout(1_000)});
  assert.equal(health.status,200);
  assert.equal(await processOwnsLoopbackPort(unrelatedChild,port),false);
 }finally{
  const cleanup=await Promise.allSettled([
   stopChild(unrelatedChild),
   closeServer(listener),
  ]);
  const failures=cleanup.filter((result):result is PromiseRejectedResult=>result.status==='rejected');
  if(failures.length)throw new AggregateError(failures.map(failure=>failure.reason),'False-readiness regression test cleanup failed.');
 }
});

async function startServiceAtPort(binary:string,port:number):Promise<RunningService>{
 const origin=`http://127.0.0.1:${port}`;
 const dataDirectory=await mkdtemp(join(tmpdir(),'somaris-browser-service-'));
 const childEnvironment:NodeJS.ProcessEnv={
  PATH:process.env.PATH||'/usr/bin:/bin',
  HOME:dataDirectory,
  LANG:process.env.LANG||'C.UTF-8',
  RUST_LOG:'error',
  SOMARIS_LISTEN:`127.0.0.1:${port}`,
  SOMARIS_DATA_DIR:dataDirectory,
  SOMARIS_HARDWARE_DISABLED:'true',
  SOMARIS_SIMULATOR:'true',
 };
 const child=spawn(binary,[],{cwd:process.cwd(),env:childEnvironment,stdio:['ignore','ignore','pipe']});
 let spawnError:Error|undefined;
 let startupOutput='';
 child.stderr?.setEncoding('utf8');
 child.stderr?.on('data',chunk=>{startupOutput+=String(chunk);});
 child.once('error',error=>{spawnError=error;});
 try{
  await waitForService(origin,port,child,()=>spawnError,()=>startupOutput);
  return {origin,dataDirectory,child,stop:async()=>{try{await stopChild(child);}finally{await rm(dataDirectory,{recursive:true,force:true});}}};
 }catch(error){
  try{await stopChild(child);}finally{await rm(dataDirectory,{recursive:true,force:true});}
  if(/address already in use|AddrInUse|EADDRINUSE/i.test(startupOutput))throw new AddressInUseError(startupOutput);
  throw error;
 }
}

async function startService():Promise<RunningService>{
 const binary=process.env.SOMARIS_BROWSER_TEST_BINARY||resolve(process.cwd(),'target/debug/somaris');
 if(!existsSync(binary))throw new Error(`Build the real service first: cargo build --locked --bin somaris (missing ${binary}).`);
 for(let attempt=0;attempt<5;attempt++){
  try{return await startServiceAtPort(binary,await candidatePort());}
  catch(error){if(!(error instanceof AddressInUseError))throw error;}
 }
 throw new Error('Could not start the isolated Somaris service after five port-allocation attempts.');
}

async function setSimulator(origin:string,settings:SimulatorSettings):Promise<Simulator>{
 return json<Simulator>(origin,'/api/dev/simulators/simulator-1/scenario','PUT',settings);
}

async function resetSimulator(origin:string,positionClosedPercent=100):Promise<Simulator>{
 return json<Simulator>(origin,'/api/dev/simulators/simulator-1/reset','POST',{position_closed_percent:positionClosedPercent});
}

async function readSimulator(origin:string):Promise<Simulator>{
 const simulators=await json<Simulator[]>(origin,'/api/dev/simulators');
 const simulator=simulators.find(value=>value.id==='simulator-1');
 assert.ok(simulator,'primary synthetic simulator is available');
 return simulator;
}

async function readCommand(origin:string,id:string):Promise<Command>{
 return json<Command>(origin,`/api/control/v1/commands/${encodeURIComponent(id)}`);
}

async function waitForCommand(origin:string,id:string,status:string):Promise<Command>{
 return waitUntil(`command ${id} to reach ${status}`,()=>readCommand(origin,id),command=>command.status===status);
}

async function postCommand(page:Page,deviceId:string,action:'open'|'close'|'stop'):Promise<string>{
 const path=`/api/control/v1/devices/${encodeURIComponent(deviceId)}/commands`;
 const responsePromise=page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname===path);
 await page.getByRole('button',{name:`${action[0]!.toUpperCase()}${action.slice(1)} ${label}`,exact:true}).click();
 const response=await responsePromise;
 assert.equal(response.ok(),true,`real command request returned ${response.status()}`);
 const payload=await response.json() as Envelope<{id:string}>;
 assert.ok(payload.data.id,'real command response includes its ID');
 return payload.data.id;
}

async function enrollThroughDashboard(page:Page,origin:string):Promise<string>{
 await page.goto(`${origin}/`);
 await page.locator('#top-actions').getByRole('button',{name:'Add a blind',exact:true}).click();
 const candidate=page.locator('form[data-enroll="simulator-1"]');
 await candidate.waitFor({state:'visible'});
 assert.match(await candidate.innerText(),/Somaris Simulator 1/);
 assert.match(await candidate.innerText(),/simulator/i);
 await candidate.locator('[data-display-name]').fill(label);
 const enrollmentResponse=page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname==='/api/control/v1/devices');
 await candidate.locator('button[type="submit"]').click();
 const response=await enrollmentResponse;
 assert.equal(response.ok(),true,`real enrollment returned ${response.status()}`);
 await page.waitForFunction(()=>location.hash==='#home');
 const devices=await waitUntil('the new simulator enrollment',()=>json<ManagedDevice[]>(origin,'/api/control/v1/devices'),values=>values.some(device=>device.enrollment.label===label));
 const enrolled=devices.find(device=>device.enrollment.label===label);
 assert.ok(enrolled,'enrolled device was not found after enrollment');
 assert.ok(enrolled.enrollment.is_simulated,'the selected observation remains identified as a simulator');
 await page.locator(`[data-device-card="${enrolled.enrollment.id}"]`).waitFor({state:'visible'});
 return enrolled.enrollment.id;
}

async function prepareDashboard(page:Page,context:BrowserContext,origin:string,deviceId:string):Promise<void>{
 await context.setOffline(false);
 await page.setViewportSize({width:1280,height:900});
 await page.goto(`${origin}/`);
 await page.locator(`[data-device-card="${deviceId}"]`).waitFor({state:'visible'});
}

async function refreshDashboard(page:Page):Promise<void>{
 const refreshed=page.waitForResponse(response=>response.request().method()==='GET'&&new URL(response.url()).pathname==='/api/control/v1/devices');
 await page.locator('[data-action="refresh"]').first().click();
 const response=await refreshed;
 assert.ok(response.ok()||response.status()===304,'dashboard refresh reaches the real managed-device API');
}

for(const {name,engine} of engines){
 describe(`${name} against a running hardware-disabled Somaris service`,{timeout:120_000},()=>{
  let service:RunningService;
  let browser:Browser;
  let context:BrowserContext;
  let page:Page;
  let deviceId:string|undefined;
  const pageOrigins=new Set<string>();

  before(async()=>{
   service=await startService();
   browser=await engine.launch({headless:true,...(name==='Chromium'&&process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});
   context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'});
   page=await context.newPage();
   page.on('request',request=>pageOrigins.add(new URL(request.url()).origin));
   const diagnostics=await json<{demo_mode:boolean;runtime:{hardware_enabled:boolean;hardware_disabled_by_policy:boolean}}>(service.origin,'/api/v1/diagnostics');
   assert.equal(diagnostics.demo_mode,false);
   assert.equal(diagnostics.runtime.hardware_enabled,false);
   assert.equal(diagnostics.runtime.hardware_disabled_by_policy,true);
  });

  after(async()=>{
   const failures:unknown[]=[];
   for(const close of [()=>page?.close(),()=>context?.close(),()=>browser?.close()]){
    try{await close();}catch(error){failures.push(error);}
   }
   try{if(service)await service.stop();}catch(error){failures.push(error);}
   if(failures.length)throw new AggregateError(failures,'Browser integration resources failed to close.');
  });

  test('real discovery and enrollment drive desktop, mobile, and 480 square panel layouts',async()=>{
   await setSimulator(service.origin,{scenario:'normal',wireless_profile:'standard',battery_state:'observed_sample',battery_percent_estimate:42,travel_rate_percent_per_second:10});
   await resetSimulator(service.origin,100);
   deviceId=await enrollThroughDashboard(page,service.origin);
   assert.ok(pageOrigins.size>0);
   assert.ok([...pageOrigins].every(origin=>origin===service.origin),`browser used only the real local service: ${[...pageOrigins].join(', ')}`);

   await page.setViewportSize({width:480,height:480});
   await page.waitForFunction(()=>document.documentElement.dataset.displayMode==='panel');
   const enrollmentConfirmation=page.locator('.enrollment-confirmation');
   if(await enrollmentConfirmation.count()){
    await enrollmentConfirmation.getByRole('button',{name:'Dismiss',exact:true}).click();
    await enrollmentConfirmation.waitFor({state:'detached'});
   }
   await page.locator(`[data-device-card="${deviceId}"]`).waitFor({state:'visible'});
   const panel=await page.evaluate(()=>{
    const app=document.querySelector<HTMLElement>('#app')!;
    const card=document.querySelector<HTMLElement>('[data-device-card]')!;
    return {
     width:document.documentElement.scrollWidth,
     appHeight:app.clientHeight,
     appScrollHeight:app.scrollHeight,
     appScrollTop:app.scrollTop,
     appTop:app.getBoundingClientRect().top,
     cardCount:document.querySelectorAll('[data-device-card]').length,
     controls:[...card.querySelectorAll<HTMLButtonElement>('.controls button')].map(button=>{
      const box=button.getBoundingClientRect();
      return {left:box.left,right:box.right,top:box.top,bottom:box.bottom,width:box.width,height:box.height};
     }),
    };
   });
   assert.equal(panel.cardCount,1);
   assert.ok(panel.width<=480,'panel has no horizontal overflow');
   assert.ok(panel.appScrollHeight<=panel.appHeight,`panel content fits without vertical scrolling: ${JSON.stringify(panel)}`);
   assert.ok(panel.controls.length>=3);
   assert.ok(panel.controls.every(box=>box.left>=0&&box.right<=480&&box.top>=0&&box.bottom<=480&&box.width>=44&&box.height>=44));

   await page.setViewportSize({width:390,height:844});
   await page.waitForFunction(()=>document.documentElement.dataset.displayMode==='mobile');
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile layout has no horizontal overflow');
   assert.equal(await page.locator(`[data-device-card="${deviceId}"]`).count(),1);
   const mobileControls=await page.locator(`[data-device-card="${deviceId}"] .controls button`).evaluateAll(buttons=>buttons.map(button=>{
    const box=button.getBoundingClientRect();
    return {left:box.left,right:box.right,top:box.top,bottom:box.bottom,width:box.width,height:box.height};
   }));
   assert.ok(mobileControls.length>=3&&mobileControls.every(box=>box.left>=0&&box.right<=390&&box.top>=0&&box.bottom<=844&&box.width>=44&&box.height>=44));

   await page.setViewportSize({width:1280,height:900});
   await page.waitForFunction(()=>document.documentElement.dataset.displayMode==='desktop');
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'desktop layout has no horizontal overflow');
  });

  test('real position, reversal, Stop, stalled motion, and telemetry reconciliation stay honest',async()=>{
   assert.ok(deviceId,'discovery/enrollment test supplies a managed simulator');
   await setSimulator(service.origin,{scenario:'normal',wireless_profile:'standard',travel_rate_percent_per_second:10});
   await resetSimulator(service.origin,100);
   await prepareDashboard(page,context,service.origin,deviceId);
   const card=page.locator(`[data-device-card="${deviceId}"]`);

   await card.locator('.position-disclosure summary').click();
   const positionResponse=page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname===`/api/control/v1/devices/${encodeURIComponent(deviceId)}/commands`);
   await card.getByRole('button',{name:`Move ${label} to 50% open`,exact:true}).click();
   const positionCommandResponse=await positionResponse;
   assert.equal(positionCommandResponse.ok(),true,`real position request returned ${positionCommandResponse.status()}`);
   const positionCommand=(await positionCommandResponse.json()) as Envelope<{id:string}>;
   const positionCommandId=positionCommand.data.id;
   await waitForCommand(service.origin,positionCommandId,'write_acknowledged');
   const halfway=await waitUntil('synthetic motor and observed telemetry to reach the requested 50 percent closed target',()=>readSimulator(service.origin),simulator=>simulator.motor_current_closed_percent===50&&simulator.current_closed_percent===50&&simulator.motor_target_closed_percent===50);
   await refreshDashboard(page);
   const midpointMeter=await waitUntil('the desktop meter to render the refreshed 50 percent position',()=>card.locator('[data-position-meter]').getAttribute('aria-valuenow'),value=>value==='50');
   assert.equal(midpointMeter,'50');
   assert.equal(halfway.target_closed_percent,50);

   const openId=await postCommand(page,deviceId,'open');
   await waitForCommand(service.origin,openId,'write_acknowledged');
   const opening=await waitUntil('open movement to advance from the midpoint',()=>readSimulator(service.origin),simulator=>simulator.motor_target_closed_percent===0&&simulator.motor_current_closed_percent<50);
   const closeId=await postCommand(page,deviceId,'close');
   await waitForCommand(service.origin,closeId,'write_acknowledged');
   const reversed=await waitUntil('the reversed close movement to advance',()=>readSimulator(service.origin),simulator=>simulator.motor_target_closed_percent===100&&simulator.motor_current_closed_percent>opening.motor_current_closed_percent);
   assert.ok(reversed.motor_current_closed_percent<100);
   const stopId=await postCommand(page,deviceId,'stop');
   const stopped=await waitForCommand(service.origin,stopId,'write_acknowledged');
   assert.equal(stopped.write_state,'acknowledged');
   const held=await waitUntil('Stop to hold the synthetic motor mid-travel',()=>readSimulator(service.origin),simulator=>simulator.motor_current_closed_percent===simulator.motor_target_closed_percent);
   assert.ok(held.motor_current_closed_percent>0&&held.motor_current_closed_percent<100);

   await resetSimulator(service.origin,100);
   await setSimulator(service.origin,{scenario:'telemetry_paused',travel_rate_percent_per_second:10});
   await prepareDashboard(page,context,service.origin,deviceId);
   const pausedOpenId=await postCommand(page,deviceId,'open');
   await waitForCommand(service.origin,pausedOpenId,'write_acknowledged');
   const paused=await waitUntil('actual motor progress while advertisements are paused',()=>readSimulator(service.origin),simulator=>simulator.telemetry_paused&&simulator.motor_current_closed_percent<100&&simulator.current_closed_percent===100&&simulator.motor_target_closed_percent===0);
   assert.notEqual(paused.motor_current_closed_percent,paused.current_closed_percent);
   await setSimulator(service.origin,{scenario:'normal'});
   const reconciled=await waitUntil('fresh synthetic advertisements to reconcile with settled actual motor state',()=>readSimulator(service.origin),simulator=>simulator.current_closed_percent===simulator.motor_current_closed_percent&&simulator.target_closed_percent===simulator.motor_target_closed_percent&&simulator.current_closed_percent===0&&simulator.motor_current_closed_percent===0&&simulator.target_closed_percent===0&&simulator.motor_target_closed_percent===0);
   await refreshDashboard(page);
   const reconciledMeter=String(100-reconciled.current_closed_percent);
   assert.equal(await waitUntil('the desktop meter to render reconciled telemetry',()=>card.locator('[data-position-meter]').getAttribute('aria-valuenow'),value=>value===reconciledMeter),reconciledMeter);
  });

  test('stalled, unavailable, battery, offline reconnect, and retry outcomes use real API feedback',async()=>{
   assert.ok(deviceId,'discovery/enrollment test supplies a managed simulator');
   await setSimulator(service.origin,{scenario:'normal',wireless_profile:'standard',battery_state:'observed_sample',battery_percent_estimate:42,travel_rate_percent_per_second:10});
   await resetSimulator(service.origin,100);
   await prepareDashboard(page,context,service.origin,deviceId);
   const card=page.locator(`[data-device-card="${deviceId}"]`);
   await card.locator('.battery-reading').getByText('~42%',{exact:true}).waitFor({state:'visible'});

   await setSimulator(service.origin,{scenario:'acknowledged_but_stalled'});
   const stalledId=await postCommand(page,deviceId,'open');
   await waitForCommand(service.origin,stalledId,'write_acknowledged');
   const stalled=await waitUntil('acknowledged stalled scenario to retain its synthetic target',()=>readSimulator(service.origin),simulator=>simulator.motor_stalled&&simulator.motor_current_closed_percent===100&&simulator.motor_target_closed_percent===0);
   assert.equal(stalled.current_closed_percent,100);
   await page.locator('.snackbar').getByText(/Command acknowledged\. Movement is shown when reported by the blind\./i).waitFor({state:'visible'});
   await refreshDashboard(page);
   assert.equal(await card.locator('[data-position-meter]').getAttribute('aria-valuenow'),'0','the UI retains last observed position when an acknowledged motor is stalled');

   await setSimulator(service.origin,{battery_state:'unavailable'});
   await waitUntil('the API to retain the simulator battery estimate with an unavailable refresh',()=>json<Observation[]>(service.origin,'/api/v1/devices'),values=>values.some(observation=>observation.id==='simulator-1'&&observation.battery?.status==='unavailable'&&observation.battery.percent_estimate===42));
   await refreshDashboard(page);
   await card.locator('.battery-reading').getByText('~42%',{exact:true}).waitFor({state:'visible'});
   await card.locator('.battery-reading__age').waitFor({state:'visible'});
   await setSimulator(service.origin,{battery_state:'unsupported'});
   await waitUntil('the API to report battery reads as unsupported',()=>json<Observation[]>(service.origin,'/api/v1/devices'),values=>values.some(observation=>observation.id==='simulator-1'&&observation.battery?.status==='unsupported'));
   await refreshDashboard(page);
   await card.locator('.battery-reading').getByText('Battery unavailable',{exact:true}).waitFor({state:'visible'});

   await context.setOffline(true);
   await page.locator('#connection-screen').waitFor({state:'visible'});
   assert.match(await page.locator('#connection-message').innerText(),/This device is offline/i);
   assert.equal(await page.locator('.app-shell').isHidden(),true,'offline controls are hidden behind the connection screen');
   assert.equal((await fetch(`${service.origin}/api/v1/health`)).status,200,'the local service remains reachable outside the offline browser context');
   await context.setOffline(false);
   await page.locator('#connection-screen').waitFor({state:'hidden'});
   await card.getByRole('button',{name:`Open ${label}`,exact:true}).waitFor({state:'visible'});
   assert.equal(await card.getByRole('button',{name:`Open ${label}`,exact:true}).isEnabled(),true,'reconnection restores controls after fresh service state');
   await refreshDashboard(page);

   await setSimulator(service.origin,{scenario:'pre_write_failure'});
   const retryId=await postCommand(page,deviceId,'open');
   const retried=await waitForCommand(service.origin,retryId,'write_acknowledged');
   assert.equal(retried.attempts.length,2,'only the confirmed pre-write failure is automatically retried');
   assert.equal(retried.attempts[0]?.write_state,'not_sent');
   assert.equal(retried.attempts[1]?.write_state,'acknowledged');

   await resetSimulator(service.origin,100);
   await setSimulator(service.origin,{scenario:'outcome_unknown'});
   await prepareDashboard(page,context,service.origin,deviceId);
   const uncertainId=await postCommand(page,deviceId,'open');
   const uncertain=await waitForCommand(service.origin,uncertainId,'outcome_unknown');
   assert.equal(uncertain.write_state,'possibly_sent');
   assert.equal(uncertain.retryable,false);
   assert.equal(uncertain.attempts.length,1,'a possibly sent write is never replayed');
   assert.equal(await card.getByRole('button',{name:`Open ${label}`,exact:true}).isDisabled(),true);
   const stopRecoveryId=await postCommand(page,deviceId,'stop');
   await waitForCommand(service.origin,stopRecoveryId,'write_acknowledged');
   assert.equal((await readCommand(service.origin,uncertainId)).attempts.length,1,'explicit Stop safely recovers without retrying the uncertain movement');
   assert.ok([...pageOrigins].every(origin=>origin===service.origin),`browser used only the real local service: ${[...pageOrigins].join(', ')}`);
  });
 });
}
