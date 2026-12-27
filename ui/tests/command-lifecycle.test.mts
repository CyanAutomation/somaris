import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Browser,type Route} from 'playwright';
import {openDashboard,batchPreviewForDevices} from './dashboard-browser.mjs';

const now=new Date().toISOString();
let browser:Browser;

before(async()=>{
  browser=await chromium.launch({
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{}),
  });
});

after(async()=>{await browser?.close();});

test('blind status and command timeline use individual API resources',async()=>{
 const reads:string[]=[];
 const device={enrollment:{id:'main',logical_id:'main',label:'Main blind',is_simulated:true},availability:'stale',
  position:{current_closed_percent:25},position_freshness:'fresh',position_observed_at:now,capabilities:{open:true,close:true,stop:true}};
 const api=async(route:Route):Promise<boolean>=>{
  const request=route.request(),path=new URL(request.url()).pathname;
  if(request.method()!=='GET')return false;
  if(path==='/api/control/v1/devices'){await route.fulfill({json:{data:[device]}});return true;}
  if(path==='/api/control/v1/devices/main'){
   reads.push(path);await route.fulfill({json:{data:{...device,availability:'ready'}}});return true;
  }
  if(path==='/api/control/v1/devices/main/commands'){
   reads.push(path);await route.fulfill({json:{data:[{id:'cmd',action:'open',status:'write_acknowledged',accepted_at:now,started_at:now,completed_at:now}]}});return true;
  }
  return false;
 };
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,api);
 try{
  await page.getByRole('button',{name:'Refresh blind status'}).click();
  await page.getByText('Status refreshed for Main blind.').waitFor();
  await page.getByRole('button',{name:'View details for Main blind'}).click();
  await page.locator('.command-history-panel summary').click();
  await page.getByText('Write acknowledged',{exact:true}).waitFor();
  await page.getByText('75% open reported',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Refresh timeline'}).click();
  await page.waitForFunction(()=>!document.querySelector('.command-history-panel [role="status"]'));
  assert.deepEqual(reads,['/api/control/v1/devices/main','/api/control/v1/devices/main/commands','/api/control/v1/devices/main/commands']);
 }finally{await page.close();}
});

test('server-reported uncertainty locks movement after a dashboard reload while Stop remains available',async()=>{
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,async route=>{
  if(route.request().method()!=='GET'||new URL(route.request().url()).pathname!=='/api/control/v1/devices')return false;
  await route.fulfill({json:{data:[{enrollment:{id:'main',label:'Main blind',is_simulated:true},availability:'ready',movement_reconciliation_required:true,position:{current_closed_percent:50},position_freshness:'fresh',capabilities:{open:true,close:true,stop:true,set_position:true}}]}});
  return true;
 });
 try{
  const card=page.locator('[data-device-card="main"]');
  assert.equal(await card.getByRole('button',{name:'Open Main blind',exact:true}).isDisabled(),true);
  assert.equal(await card.getByRole('button',{name:'Stop Main blind',exact:true}).isEnabled(),true);
  await card.locator('.card-messages').getByText(/outcome is uncertain/i).waitFor();
 }finally{await page.close();}
});

function commandServer(terminalStatus:'write_acknowledged'|'outcome_unknown'='write_acknowledged'){
  let acknowledge=false;
  let nextId=0;
  let firstPollSeen=false;
  const pollStatuses:string[]=[];
  let resolveFirstPoll!:()=>void;
  const firstPoll=new Promise<void>(resolve=>{resolveFirstPoll=resolve;});
  let resolveTerminalPoll!:()=>void;
  const terminalPoll=new Promise<void>(resolve=>{resolveTerminalPoll=resolve;});
  const commands=new Map<string,{id:string;action:string;accepted_at:string}>();
  const postedActions:string[]=[];
  const postWaiters=new Map<number,()=>void>();

  const waitForPosts=(count:number):Promise<void>=>new Promise(resolve=>{
    if(commands.size>=count)resolve();
    else postWaiters.set(count,resolve);
  });

  const handle=async(route:Route):Promise<boolean>=>{
    const request=route.request();
    const url=new URL(request.url());
    if(request.method()==='POST'&&/^\/api\/control\/v1\/devices\/[^/]+\/commands$/.test(url.pathname)){
      const body=request.postDataJSON() as {action:string};
      postedActions.push(body.action);
      const id=`command-${++nextId}`;
      const command={id,action:body.action,accepted_at:now};
      commands.set(id,command);
      await route.fulfill({json:{data:{...command,status:'queued',write_state:'not_sent',retryable:false}}});
      for(const [count,resolve] of postWaiters){if(commands.size>=count){postWaiters.delete(count);resolve();}}
      return true;
    }
    const match=request.method()==='GET'&&/^\/api\/control\/v1\/commands\/([^/]+)$/.exec(url.pathname);
    if(match){
      const command=commands.get(decodeURIComponent(match[1]));
      if(!command)return false;
      const status=acknowledge?terminalStatus:'connecting';
      pollStatuses.push(status);
      const writeState=status==='outcome_unknown'?'possibly_sent':status==='write_acknowledged'?'acknowledged':'not_sent';
      await route.fulfill({json:{data:{...command,status,write_state:writeState,retryable:false}}});
      if(!firstPollSeen){firstPollSeen=true;resolveFirstPoll();}
      if(acknowledge)resolveTerminalPoll();
      return true;
    }
    return false;
  };
  return {handle,firstPoll,terminalPoll,waitForPosts,pollStatuses,postedActions,acknowledge:()=>{acknowledge=true;}};
}

test('acknowledged Stop unlocks controls without refresh or blur',async()=>{
  const server=commandServer();
  const api=async(route:Route):Promise<boolean>=>{
    if(route.request().method()==='GET'&&new URL(route.request().url()).pathname==='/api/control/v1/devices'){
      await route.fulfill({json:{data:[{enrollment:{id:'main',logical_id:'main',advertised_name:'Living Room — Main Window',label:'Living Room — Main Window',is_simulated:true},availability:'ready',position:{current_closed_percent:25},position_freshness:'fresh',position_observed_at:now,capabilities:{open:true,close:true,stop:true,set_position:true}}]}});
      return true;
    }
    if(route.request().method()==='GET'&&new URL(route.request().url()).pathname==='/api/v1/devices'){
      await route.fulfill({json:{data:[{id:'main',logical_id:'main',advertised_name:'Living Room — Main Window',is_simulated:true,freshness:'fresh',last_seen_at:now,movement_status:'opening'}]}});
      return true;
    }
    return server.handle(route);
  };
  const page=await openDashboard(browser,'iPhone SE',375,667,api);
  try{
    const card=page.locator('[data-device-card="main"]');
    const observedStatus=await card.locator('.blind-state__label').innerText();
    const stop=card.getByRole('button',{name:'Stop Living Room — Main Window',exact:true});
    await stop.focus();
    await stop.press('Enter');
    await server.firstPoll;
    await page.waitForFunction(()=>document.querySelector<HTMLButtonElement>('[data-action="command:open:main"]')?.disabled===true);
    assert.equal(await stop.evaluate(element=>document.activeElement===element),true);

    server.acknowledge();
    await server.terminalPoll;
    assert.deepEqual(server.pollStatuses,['connecting','write_acknowledged']);
    await page.getByText(/Stop command acknowledged/i).waitFor({state:'visible'});
    assert.equal(await card.locator('.blind-state__label').innerText(),observedStatus);
    assert.doesNotMatch(await card.locator('.blind-state__label').innerText(),/Stopped/);
    assert.equal(await stop.evaluate(element=>document.activeElement===element),true);
    assert.equal(await card.getByRole('button',{name:'Open Living Room — Main Window',exact:true}).isEnabled(),true);
    assert.equal(await card.getByRole('button',{name:'Close Living Room — Main Window',exact:true}).isEnabled(),true);

    await stop.press('Enter');
    await server.waitForPosts(2);
  }finally{await page.close();}
});

test('acknowledged position unlocks the target control before telemetry changes',async()=>{
  const server=commandServer();
  const page=await openDashboard(browser,'iPhone SE',375,667,server.handle);
  try{
    const card=page.locator('[data-device-card="main"]');
    const preset=card.getByRole('button',{name:'Move Living Room — Main Window to 50% open',exact:true});
    await preset.focus();
    await preset.press('Enter');
    await server.firstPoll;
    server.acknowledge();
    await server.terminalPoll;
    assert.deepEqual(server.pollStatuses,['connecting','write_acknowledged']);
    assert.deepEqual(server.postedActions,['set_position']);
    await page.locator('.snackbar').waitFor({state:'visible'});
    assert.match((await page.locator('.snackbar').allInnerTexts()).join('\n'),/Command acknowledged.*waiting for position feedback/i);

    assert.equal(await preset.evaluate(element=>document.activeElement===element),true);
    assert.equal(await preset.isEnabled(),true);
    assert.match(await card.innerText(),/25% open/);
    assert.match(await page.locator('.snackbar').innerText(),/Command acknowledged.*waiting for position feedback/i);

    await preset.press('Enter');
    await server.waitForPosts(2);
  }finally{await page.close();}
});

test('possibly-sent command keeps movement locked and Stop available',async()=>{
  const server=commandServer('outcome_unknown');
  const page=await openDashboard(browser,'iPhone SE',375,667,server.handle);
  try{
    const card=page.locator('[data-device-card="main"]');
    const open=card.getByRole('button',{name:'Open Living Room — Main Window',exact:true});
    await open.focus();
    await open.press('Enter');
    await server.firstPoll;
    server.acknowledge();

    await card.locator('.card-messages').getByText(/outcome is uncertain/i).waitFor({state:'visible'});
    assert.equal(await open.isDisabled(),true);
    assert.equal(await card.getByRole('button',{name:'Close Living Room — Main Window',exact:true}).isDisabled(),true);
    assert.equal(await card.getByRole('button',{name:'Stop Living Room — Main Window',exact:true}).isEnabled(),true);
    const reasonId=await open.getAttribute('aria-describedby');
    assert.ok(reasonId);
    assert.match(await card.locator(`#${reasonId}`).innerText(),/outcome is uncertain.*locked/i);
  }finally{await page.close();}
});

test('panel command polling reconciles the complete card movement state',async()=>{
 const server=commandServer();
 const api=async(route:Route):Promise<boolean>=>{
  const request=route.request();
  if(request.method()==='GET'&&new URL(request.url()).pathname==='/api/v1/devices'){
   await route.fulfill({json:{data:[{
    id:'main',logical_id:'main',is_simulated:true,
    freshness:'fresh',last_seen_at:now,movement_status:'opening',
   }]}});
   return true;
  }
  return server.handle(route);
 };
 const page=await openDashboard(browser,'Desktop Chrome',800,800,api);
 try{
  assert.equal(await page.locator('html').getAttribute('data-display-mode'),'panel');
  const graphic=page.locator('[data-device-card="main"] .blind-art');
  assert.equal(await graphic.getAttribute('data-movement'),'opening');
  await page.getByRole('button',{name:'Stop Living Room · Main Window',exact:true}).click();
  await server.firstPoll;
  await page.waitForTimeout(50);
  assert.equal(await graphic.getAttribute('data-movement'),'stopping');
 }finally{await page.close();}
});

test('phone puts the selected blind controls before whole-home actions',async()=>{
 const page=await openDashboard(browser,'iPhone SE',375,667);
 try{
  const markup=await page.locator('.mobile-focus-view').innerText();
  assert.ok(markup.indexOf('Open Living Room — Main Window')<markup.indexOf('Open all'));
 }finally{await page.close();}
});

test('desktop overview groups cards by room and expands positioning',async()=>{
 const page=await openDashboard(browser,'Desktop Chrome',1440,900);
 try{
  assert.equal(await page.locator('html').getAttribute('data-display-mode'),'desktop');
  assert.equal(await page.locator('[data-device-card]').count(),4);
  const groups=page.locator('.room-collection [data-room-id]');
  assert.deepEqual(await groups.locator('.room-heading__label').allTextContents(),['Bedroom','Living Room','Study']);
  assert.equal(await groups.nth(0).locator('[data-device-card]').count(),1);
  assert.equal(await groups.nth(1).locator('[data-device-card]').count(),2);
  assert.equal(await groups.nth(2).locator('[data-device-card]').count(),1);
  for(const card of await page.locator('[data-device-card]').all()){
   assert.equal(await card.locator('.controls [data-action^="command:open:"]').isVisible(),true);
   assert.equal(await card.locator('.position-control input[type="range"]').count(),1);
   assert.equal(await card.locator('.position-control input[type="range"]').isVisible(),false);
  }
  const first=page.locator('[data-device-card]').first();
  await first.locator('details.position-disclosure summary').click();
  assert.equal(await first.locator('.position-control input[type="range"]').isVisible(),true);
 }finally{await page.close();}
});

test('whole-home Open and Close ask before batch requests are sent',async()=>{
 const page=await openDashboard(browser,'Desktop Chrome',1440,900);
 const requests:string[]=[];
 page.on('request',request=>{
  if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/control/v1/batches')requests.push(request.url());
 });
 try{
  for(const action of ['Open','Close'] as const){
   await page.getByRole('button',{name:new RegExp(`${action} all blinds`)}).click();
   const confirmation=page.getByRole('group',{name:`${action} all blinds?`,exact:true});
   await confirmation.waitFor({state:'visible'});
   await confirmation.getByRole('button',{name:'Cancel',exact:true}).click();
   await confirmation.waitFor({state:'detached'});
   assert.equal(await page.getByRole('button',{name:new RegExp(`${action} all blinds`)}).evaluate(element=>document.activeElement===element),true);
  }
  assert.deepEqual(requests,[]);
 }finally{await page.close();}
});

test('a rejected scope returns to review without duplicate notifications or automatic resubmission',async()=>{
 let posts=0;
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,async route=>{
  const request=route.request();
  if(request.method()!=='POST'||new URL(request.url()).pathname!=='/api/control/v1/batches')return false;
  posts++;
  await route.fulfill({status:409,json:{error:{code:'batch_scope_changed',message:'Blind readiness changed after confirmation.'}}});
  return true;
 });
 try{
  await page.getByRole('button',{name:/Open all blinds/}).click();
  const review=page.getByRole('group',{name:'Open all blinds?',exact:true});
  await review.getByRole('button',{name:'Open all',exact:true}).click();
  await review.getByText(/membership or readiness changed/i).waitFor();
  assert.equal(posts,1);
  assert.equal(await page.locator('.snackbar').count(),0);
  await review.getByRole('button',{name:'Cancel'}).click();
  assert.equal(await review.count(),0);
 }finally{await page.close();}
});

test('batch Cancel stays available when readiness disappears during review',async()=>{
 let unavailable=false;
 let batchPosts=0;
 const api=async(route:Route):Promise<boolean>=>{
  const request=route.request();
  const path=new URL(request.url()).pathname;
  if(request.method()==='POST'&&path==='/api/control/v1/batches/preview'){
   const body=request.postDataJSON() as {action:'open'|'close';room_id?:string};
   await route.fulfill({json:{data:batchPreviewForDevices(body.action,[{
    enrollment:{id:'main',label:'Main',room_id:'room-a'},availability:unavailable?'stale':'ready',
    position:{current_closed_percent:50},position_freshness:'fresh',capabilities:{open:true,close:true},
   }],body.room_id)}});return true;
  }
  if(request.method()==='POST'&&path==='/api/control/v1/batches'){
   batchPosts++;
   await route.fulfill({json:{data:{id:'unexpected-batch',action:'open',status:'queued',target_count:1}}});
   return true;
  }
  if(request.method()!=='GET')return false;
  if(path==='/api/v1/demo'){await route.fulfill({json:{data:{demo_mode:false}}});return true;}
  if(path==='/api/control/v1/devices'){
   await route.fulfill({json:{data:[{
    enrollment:{id:'main',logical_id:'main',label:'Main',room_id:'room-a'},availability:unavailable?'stale':'ready',
    position:{current_closed_percent:50},position_freshness:'fresh',capabilities:{open:true,close:true},
   }]}});return true;
  }
  if(path==='/api/v1/devices'){await route.fulfill({json:{data:[]}});return true;}
  if(path==='/api/v1/diagnostics'){await route.fulfill({json:{data:{demo_mode:false,scanner:{adapter_available:false,status:'adapter_not_found'}}}});return true;}
  if(path==='/api/dev/simulators'){await route.fulfill({json:{data:[]}});return true;}
  if(path==='/api/control/v1/audit-log'){await route.fulfill({json:{data:[]}});return true;}
  if(path==='/api/control/v1/rooms'){await route.fulfill({json:{data:[{id:'room-a',name:'Living Room',blind_count:1}]}});return true;}
  return false;
 };
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,api);
 try{
  await page.getByRole('button',{name:/Open all blinds/}).click();
  const confirmation=page.getByRole('group',{name:'Open all blinds?',exact:true});
  await confirmation.waitFor({state:'visible'});
  assert.equal(await confirmation.getByRole('heading',{name:'Open all blinds?'}).evaluate(element=>document.activeElement===element),true);
  unavailable=true;
  await confirmation.getByRole('button',{name:'Open all',exact:true}).click();
  await page.locator('.batch-preview__members').filter({hasText:/0 ready/}).waitFor();
  const cancel=page.getByRole('button',{name:'Cancel',exact:true});
  assert.equal(await cancel.isEnabled(),true);
  await cancel.click();
  assert.equal(await page.getByRole('group',{name:'Open all blinds?',exact:true}).count(),0);
  assert.equal(await page.locator('.all-blinds-controls').evaluate(element=>document.activeElement===element),true);
  assert.equal(batchPosts,0);
 }finally{await page.close();}
});

test('dashboard batch counts follow each action and fresh endpoint positions',async()=>{
 const api=async(route:Route):Promise<boolean>=>{
  const request=route.request();
  const path=new URL(request.url()).pathname;
  if(request.method()!=='GET')return false;
  if(path==='/api/v1/demo'){await route.fulfill({json:{data:{demo_mode:false}}});return true;}
  if(path==='/api/control/v1/devices'){
   await route.fulfill({json:{data:[
    {enrollment:{id:'already-open',logical_id:'open',label:'Already open',room:'Office',room_id:'room-a',is_simulated:false},availability:'ready',position:{current_closed_percent:0},position_freshness:'fresh',capabilities:{open:true,close:true}},
    {enrollment:{id:'close-only',logical_id:'close',label:'Close only',room:'Office',room_id:'room-a',is_simulated:false},availability:'ready',position:{current_closed_percent:50},position_freshness:'fresh',capabilities:{open:false,close:true}},
   ]}});return true;
  }
  if(path==='/api/v1/devices'){await route.fulfill({json:{data:[]}});return true;}
  if(path==='/api/v1/diagnostics'){await route.fulfill({json:{data:{demo_mode:false,scanner:{adapter_available:false,status:'adapter_not_found'}}}});return true;}
  if(path==='/api/dev/simulators'){await route.fulfill({json:{data:[]}});return true;}
  if(path==='/api/control/v1/audit-log'){await route.fulfill({json:{data:[]}});return true;}
  if(path==='/api/control/v1/rooms'){await route.fulfill({json:{data:[{id:'room-a',name:'Office',blind_count:2}]}});return true;}
  return false;
 };
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,api);
 try{
  const controls=page.locator('.all-blinds-controls');
  assert.match(await controls.locator('.all-blinds-copy').innerText(),/Open: 0 ready · Close: 2 ready/);
  assert.equal(await controls.locator('[data-action="batch:open"]').isDisabled(),true);
  assert.equal(await controls.locator('[data-action="batch:close"]').isEnabled(),true);
  const room=page.locator('.room-batch-controls');
  assert.match(await room.innerText(),/Open: 0 ready · Close: 2 ready of 2 blinds/);
  assert.equal(await room.locator('[data-action="room-batch:open:room-a"]').isDisabled(),true);
  assert.equal(await room.locator('[data-action="room-batch:close:room-a"]').isEnabled(),true);
 }finally{await page.close();}
});

test('compact demo controls remove per-card source badges and keep reset in the menu',async()=>{
 const page=await openDashboard(browser,'iPhone SE',480,480);
 try{
  assert.equal(await page.locator('html').getAttribute('data-display-mode'),'panel');
  assert.equal(await page.locator('.card-source').count(),0);
  assert.equal(await page.getByRole('button',{name:'Add a blind',exact:true}).count(),0);
  await page.locator('.panel-navigation summary').click();
  assert.equal(await page.getByRole('button',{name:'Reset demo',exact:true}).count(),1);
  assert.match((await page.locator('#service-status').innerText()).replace(/\s+/g,' '),/Demo · Online · 4 ready/);
 }finally{await page.close();}
});
