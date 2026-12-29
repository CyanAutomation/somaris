import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Browser} from 'playwright';
import {openDashboard} from './dashboard-browser.mjs';

const now=new Date().toISOString();
const fourBlinds=[
 {id:'ambient',room:'Master Bedroom',label:'Ambient Light',position:100},
 {id:'left',room:'Bedroom',label:'Left0',position:0},
 {id:'right',room:'Bedroom',label:'Right0',position:0},
 {id:'hall',room:'Hallway',label:'Blinds0',position:0},
].map(({id,room,label,position})=>({
 enrollment:{id,logical_id:id,room,label,is_simulated:true},
 availability:'ready',last_seen_at:now,
 position:{current_closed_percent:position},position_freshness:'fresh',position_observed_at:now,
 capabilities:{open:true,close:true,stop:true,set_position:true},
}));

type ApiRequest={method:string;url:string};
type PanelApiHandler=((route:import('playwright').Route)=>Promise<boolean>)&{onRequest?:(request:ApiRequest)=>void};
interface CommandLatch {started:Promise<void>;release:()=>void;markStarted:()=>void;response:Promise<void>;fail?:boolean}
function createCommandLatch(fail=false):CommandLatch{
 let start!:()=>void,release!:()=>void;
 const started=new Promise<void>(resolve=>{start=resolve;});
 const response=new Promise<void>(resolve=>{release=resolve;});
 return {started,response,release,markStarted:start,fail};
}

async function respondToPanelCommand(route:import('playwright').Route,commandLatch:CommandLatch):Promise<void>{
 commandLatch.markStarted();
 await commandLatch.response;
 if(commandLatch.fail){
  await route.fulfill({status:503,json:{error:{message:'Synthetic command service failure.'}}});
  return;
 }
 await route.fulfill({json:{data:{id:'mock-command',action:'open',status:'connecting',accepted_at:now}}});
}

function panelApi(devices=fourBlinds,overrides:Record<string,unknown>={},commandLatch?:CommandLatch,requests?:ApiRequest[]):PanelApiHandler{
 const handler:PanelApiHandler=async(route:import('playwright').Route)=>{
  const request=route.request(),url=new URL(request.url());
  if(request.method()==='POST'&&url.pathname.endsWith('/commands')&&commandLatch){
   await respondToPanelCommand(route,commandLatch);
   return true;
  }
  if(request.method()==='GET'&&url.pathname==='/api/v1/demo'){
   await route.fulfill({json:{data:{demo_mode:false}}});return true;
  }
  if(request.method()==='GET'&&url.pathname==='/api/control/v1/devices'){
   await route.fulfill({json:{data:devices}});return true;
  }
  if(request.method()==='GET'&&url.pathname==='/api/v1/diagnostics'){
   await route.fulfill({json:{data:{demo_mode:false,scanner:{adapter_available:true},...overrides}}});return true;
  }
  if(request.method()==='GET'&&url.pathname==='/api/v1/devices'){
   await route.fulfill({json:{data:devices.map(({enrollment})=>({...enrollment,freshness:'fresh',last_seen_at:now}))}});return true;
  }
  return false;
 };
 handler.onRequest=request=>requests?.push(request);
 return handler;
}

async function openPanel(browser:Browser,width=480,height=480,devices=fourBlinds,overrides:Record<string,unknown>={},commandLatch?:CommandLatch,requests?:ApiRequest[]){
 const page=await openDashboard(browser,'Desktop Chrome',width,height,panelApi(devices,overrides,commandLatch,requests));
 await page.evaluate(()=>{location.hash='#settings'});
 await page.waitForURL('**/#settings');
 await page.locator('[data-display-preference]').selectOption('panel');
 await page.waitForFunction(()=>document.documentElement.dataset.displayMode==='panel');
 await page.evaluate(()=>{location.hash='#home'});
 await page.waitForURL('**/#home');
 await page.locator('[data-device-card]').first().waitFor({state:'visible'});
 return page;
}

let browser:Browser;
before(async()=>{browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});});
after(async()=>{await browser?.close();});

test('480 square panel has a dedicated navigation surface and one truthful service readiness summary',async()=>{
 const page=await openPanel(browser);
 try{
  assert.equal(await page.locator('.panel-navigation summary').innerText(),'Menu');
  const headerStatus=(await page.locator('#service-status').innerText()).replace(/\s+/g,' ').trim();
  assert.match(headerStatus,/Online/i);
  assert.match(headerStatus,/4 ready/i);
  assert.equal(await page.locator('.availability-summary').count(),0);
  assert.equal(await page.locator('#top-actions [data-action="add"]').count(),0);
  assert.equal(await page.locator('#top-actions [data-action="refresh"]').count(),0);
  assert.equal(await page.locator('#top-actions [data-theme-preference]').count(),0);
  await page.locator('.panel-navigation summary').click();
  const menu=page.locator('.panel-navigation');
  const menuBounds=await menu.locator('.panel-menu').boundingBox();
  assert.ok(menuBounds&&menuBounds.x>=0&&menuBounds.x+menuBounds.width<=480&&menuBounds.y>=52&&menuBounds.y+menuBounds.height<=480);
  assert.equal(await menu.getByRole('button',{name:'Add a blind'}).count(),0);
  assert.equal(await menu.getByRole('combobox',{name:'Theme'}).count(),0);
  assert.equal(await menu.getByRole('button',{name:'Refresh status'}).count(),1);
  assert.equal(await menu.getByRole('link',{name:'Settings'}).count(),1);
  assert.deepEqual(await menu.locator('.panel-menu-navigation a').allTextContents(),['Blinds','Rooms','Activity','Settings']);
 }finally{await page.close();}
});

test('panel API fixtures stay on the local test origin and use fallback data for secondary endpoints',async()=>{
 const requests:Array<{method:string;url:string}>=[];
 const page=await openPanel(browser,480,480,fourBlinds,{},undefined,requests);
 try{
  await page.waitForFunction(()=>document.querySelector('#service-status')?.textContent?.includes('4 ready'));
  assert.ok(requests.length>0);
  assert.ok(requests.every(request=>new URL(request.url).origin==='http://somaris.test'));
  const apiPaths=new Set(requests.filter(request=>new URL(request.url).pathname.startsWith('/api/')).map(request=>`${request.method} ${new URL(request.url).pathname}`));
  assert.ok(apiPaths.has('GET /api/dev/simulators'));
  assert.ok(apiPaths.has('GET /api/control/v1/audit-log'));
  assert.ok(apiPaths.has('GET /api/control/v1/rooms'));
 }finally{await page.close();}
});

test('four panel cards and their independent controls fit in aligned rows at 480 square',async()=>{
 const page=await openPanel(browser);
 try{
  const layout=await page.evaluate(()=>{
   const cards=[...document.querySelectorAll<HTMLElement>('[data-device-card]')].map(card=>{
    const rect=card.getBoundingClientRect(),controls=card.querySelector('.controls')!.getBoundingClientRect();
    return {left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom,height:rect.height,
      room:card.querySelector('.room-label')?.textContent?.trim(),name:card.querySelector('.card-title')?.textContent?.trim(),
      controlsTop:controls.top,controlsBottom:controls.bottom,
      controlTargets:[...card.querySelectorAll<HTMLElement>('.controls button')].map(button=>{const box=button.getBoundingClientRect();return [box.width,box.height];}),
      labels:[...card.querySelectorAll<HTMLButtonElement>('.controls button')].map(button=>button.getAttribute('aria-label'))};
   });
   const app=document.querySelector<HTMLElement>('#app')!,grid=document.querySelector<HTMLElement>('.device-list--panel .grid')!.getBoundingClientRect();
   return {cards,appHeight:app.clientHeight,appScroll:app.scrollHeight,gridBottom:grid.bottom,viewport:innerHeight,
    globalTargets:[...document.querySelectorAll<HTMLButtonElement>('.all-blinds-actions button')].map(button=>{const box=button.getBoundingClientRect();return {width:box.width,height:box.height,disabled:button.disabled};})};
  });
  assert.equal(layout.cards.length,4);
  assert.equal(await page.locator('.blind-state__freshness').count(),0);
  assert.deepEqual(layout.cards.map(card=>[card.room,card.name]),[['Master Bedroom','Ambient Light'],['Bedroom','Left0'],['Bedroom','Right0'],['Hallway','Blinds0']]);
  assert.equal(layout.cards[0]!.left,layout.cards[2]!.left);
  assert.equal(layout.cards[1]!.left,layout.cards[3]!.left);
  assert.ok(layout.cards.every(card=>card.height===layout.cards[0]!.height));
  assert.equal(layout.cards[0]!.controlsBottom,layout.cards[1]!.controlsBottom);
  assert.equal(layout.cards[2]!.controlsBottom,layout.cards[3]!.controlsBottom);
  assert.ok(layout.cards.every(card=>card.bottom<=layout.viewport));
  assert.ok(layout.cards.flatMap(card=>card.controlTargets).every(([width,height])=>width>=44&&height>=44));
  assert.ok(layout.globalTargets.length>=2&&layout.globalTargets.every(({width,height,disabled})=>width>=44&&height>=44&&!disabled));
  assert.ok(layout.appScroll<=layout.appHeight);
  assert.ok(layout.gridBottom<=layout.viewport);
  assert.deepEqual(layout.cards.map(card=>card.labels),[
   ['Open Master Bedroom · Ambient Light','Stop Master Bedroom · Ambient Light','Close Master Bedroom · Ambient Light'],
   ['Open Bedroom · Left0','Stop Bedroom · Left0','Close Bedroom · Left0'],
   ['Open Bedroom · Right0','Stop Bedroom · Right0','Close Bedroom · Right0'],
   ['Open Hallway · Blinds0','Stop Hallway · Blinds0','Close Hallway · Blinds0'],
  ]);
 }finally{await page.close();}
});

test('adjoining square sizes keep the two-column cards readable and controls reachable',async()=>{
 for(const size of [420,520]){
  const page=await openPanel(browser,size,size);
  try{
   const layout=await page.evaluate(()=>({
    width:document.documentElement.scrollWidth,viewport:innerWidth,
    cards:[...document.querySelectorAll<HTMLElement>('[data-device-card]')].map(card=>{
     const rect=card.getBoundingClientRect();
     const controls=[...card.querySelectorAll<HTMLElement>('.controls button')].map(button=>{const box=button.getBoundingClientRect();return [box.width,box.height];});
     return {left:rect.left,width:rect.width,controls};
    }),
    appScroll:document.querySelector<HTMLElement>('#app')!.scrollHeight,appClient:document.querySelector<HTMLElement>('#app')!.clientHeight,
   }));
   assert.equal(layout.cards.length,4);
   assert.equal(layout.cards[0]!.left,layout.cards[2]!.left);
   assert.equal(layout.cards[1]!.left,layout.cards[3]!.left);
   assert.ok(layout.cards.every(card=>card.width>0&&card.controls.length===3));
   assert.ok(layout.cards.flatMap(card=>card.controls).every(([width,height])=>width>=44&&height>=44));
   assert.ok(layout.width<=layout.viewport);
   assert.ok(layout.appScroll>=layout.appClient);
  }finally{await page.close();}
 }
});

test('settings keep theme reachable; an unavailable panel blind keeps its warning and retry',async()=>{
 const unavailable={...fourBlinds[0]!,availability:'stale',position_freshness:'stale',position_observed_at:'2020-01-01T00:00:00.000Z'};
 const page=await openPanel(browser,480,480,[unavailable]);
 try{
  await page.locator('.panel-navigation summary').click();
  await page.getByRole('link',{name:'Settings'}).click();
  await page.waitForURL('**/#settings');
  const theme=page.getByRole('combobox',{name:'Theme'});
  await theme.selectOption('light');
  await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');
  await theme.selectOption('dark');
  await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
  const backToBlinds=page.getByRole('link',{name:'Back to blinds'});
  await backToBlinds.waitFor({state:'visible'});
  assert.equal(await backToBlinds.count(),1);
  await backToBlinds.click();
  await page.waitForURL('**/#home');
  assert.match((await page.locator('#service-status').innerText()).replace(/\s+/g,' '),/Online · 0 ready · 1 needs attention/);
  const card=page.locator('[data-device-card]').first();
  assert.equal(await card.locator('.card-source').count(),0);
  const availabilityWarning=card.locator('.status-indicator');
  await availabilityWarning.waitFor({state:'visible'});
  assert.equal(await availabilityWarning.count(),1);
  assert.equal(await availabilityWarning.getAttribute('aria-label'),'Not responding');
  assert.match(await card.locator('.blind-state').innerText(),/Last reported · Closed/i);
  assert.match(await card.locator('.blind-state__freshness').innerText(),/Reported/i);
  assert.match(await card.locator('.panel-notice').getAttribute('aria-label')||'',/Blind unavailable/i);
  assert.equal(await card.getByRole('button',{name:'Refresh status for Master Bedroom · Ambient Light'}).count(),1);
  assert.equal(await card.locator('.controls button:disabled').count(),3);
  assert.equal(await page.locator('.all-blinds-actions button:disabled').count(),2);
  await page.locator('.panel-navigation summary').click();
  await page.locator('.panel-menu-actions [data-action="refresh"]').click();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('#service-status').count(),1);
 }finally{await page.close();}
});

test('offline state explains the connection loss and blocks the panel controls',async()=>{
 const page=await openPanel(browser,480,480,[fourBlinds[0]!]);
 try{
  await page.context().setOffline(true);
  await page.locator('#connection-screen').waitFor({state:'visible'});
  assert.match(await page.locator('#connection-message').innerText(),/This device is offline/i);
  assert.equal(await page.locator('.app-shell').isHidden(),true);
  assert.equal(await page.locator('#connection-retry').isEnabled(),true);
 }finally{await page.context().setOffline(false);await page.close();}
});

test('Bluetooth and blind-attention warnings remain full and discoverable at 480 square',async()=>{
 const unavailable={...fourBlinds[0]!,availability:'stale',position_freshness:'stale',position_observed_at:'2020-01-01T00:00:00.000Z'};
 const devices=[unavailable,...fourBlinds.slice(1)];
 const page=await openPanel(browser,480,480,devices,{scanner:{adapter_available:false}});
 try{
  const label='Bluetooth unavailable · 3 ready · 1 needs attention';
  const status=page.getByRole('status',{name:label});
  await status.waitFor({state:'visible'});
  const text=await status.locator('.service-status__short').innerText();
  const geometry=await status.evaluate(element=>({
   box:element.getBoundingClientRect().toJSON(),
   clientWidth:element.clientWidth,scrollWidth:element.scrollWidth,
   clientHeight:element.clientHeight,scrollHeight:element.scrollHeight,
   visibleText:element.querySelector('.service-status__short')?.textContent?.trim(),
  }));
  assert.equal(text,label);
  assert.equal(geometry.visibleText,label);
  assert.equal(await status.getAttribute('aria-label'),label);
  assert.equal(await status.getAttribute('title'),label);
  assert.equal(await page.locator('#service-status .status-dot.warn').count(),1);
  assert.equal(await page.locator('.availability-summary').count(),0);
  assert.ok(geometry.box.x>=0&&geometry.box.right<=480);
  assert.ok(geometry.clientWidth>0&&geometry.scrollWidth<=geometry.clientWidth);
  assert.ok(geometry.clientHeight>0&&geometry.scrollHeight<=geometry.clientHeight+1,JSON.stringify(geometry));
 }finally{await page.close();}
});

test('Stop stays accessible while a simulated command request is pending',async()=>{
 const latch=createCommandLatch();
 const page=await openPanel(browser,480,480,fourBlinds,{},latch);
 try{
  const card=page.locator('[data-device-card="ambient"]');
  await card.getByRole('button',{name:'Open Master Bedroom · Ambient Light'}).click();
  await latch.started;
  await page.waitForFunction(()=>{
   const open=document.querySelector<HTMLButtonElement>('[data-action="command:open:ambient"]');
   const stop=document.querySelector<HTMLButtonElement>('[data-action="command:stop:ambient"]');
   return open?.disabled===true&&stop?.disabled===false;
  });
  assert.equal(await card.getByRole('button',{name:'Stop Master Bedroom · Ambient Light'}).isEnabled(),true);
  assert.equal(await card.getByRole('button',{name:'Close Master Bedroom · Ambient Light'}).isEnabled(),false);
 }finally{latch.release();await page.close();}
});

test('a command service error stays visible and offers telemetry refresh',async()=>{
 const latch=createCommandLatch(true);
 const page=await openPanel(browser,480,480,fourBlinds,{},latch);
 try{
  const card=page.locator('[data-device-card="ambient"]');
  await card.getByRole('button',{name:'Open Master Bedroom · Ambient Light'}).click();
  await latch.started;
  latch.release();
  const error=page.locator('.snackbar-message').filter({hasText:'Command request failed:'});
  await error.waitFor({state:'visible'});
  assert.match(await error.innerText(),/outcome may be unknown/i);
  assert.equal(await page.getByRole('button',{name:'Refresh position'}).count(),1);
  assert.equal(await card.getByRole('button',{name:'Stop Master Bedroom · Ambient Light'}).isEnabled(),true);
 }finally{latch.release();await page.close();}
});

test('many long names scroll safely on a tiny panel while preserving room and touch targets',async()=>{
 const many=[...fourBlinds,...[5,6].map(index=>({
  enrollment:{id:`extra-${index}`,logical_id:`extra-${index}`,room:`Room ${index}`,label:`Very long shade name ${'west window '.repeat(5)}${index}`,is_simulated:true},
  availability:'ready',last_seen_at:now,position:{current_closed_percent:45},position_freshness:'fresh',position_observed_at:now,
  capabilities:{open:true,close:true,stop:true,set_position:true},
 }))];
 const page=await openPanel(browser,320,568,many);
 try{
  await page.evaluate(()=>{document.documentElement.style.fontSize='200%';});
  const geometry=await page.evaluate(()=>({
   cards:[...document.querySelectorAll<HTMLElement>('[data-device-card]')].map(card=>({
    room:card.querySelector('.room-label')?.textContent?.trim(),name:card.querySelector('.card-title')?.textContent?.trim(),
    top:card.getBoundingClientRect().top,
    controls:[...card.querySelectorAll<HTMLElement>('.controls button')].map(button=>{const rect=button.getBoundingClientRect();return [rect.width,rect.height];}),
   })),
   viewport:innerWidth,documentWidth:document.documentElement.scrollWidth,
   appScroll:document.querySelector<HTMLElement>('#app')!.scrollHeight,appClient:document.querySelector<HTMLElement>('#app')!.clientHeight,
  }));
  assert.equal(geometry.cards.length,6);
  assert.equal(geometry.cards[0]!.room,'Master Bedroom');
  assert.match(geometry.cards[4]!.name||'',/west window/);
  assert.ok(geometry.cards.every((card,index)=>index===0||card.top>geometry.cards[index-1]!.top));
  assert.ok(geometry.cards.flatMap(card=>card.controls).every(([width,height])=>width>=44&&height>=44));
  assert.ok(geometry.documentWidth<=geometry.viewport);
  assert.ok(geometry.appScroll>geometry.appClient);
 }finally{await page.close();}
});
