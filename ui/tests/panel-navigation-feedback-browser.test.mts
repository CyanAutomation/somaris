import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Browser,type Route} from 'playwright';
import {openDashboard} from './dashboard-browser.mjs';

const now=new Date().toISOString();
const panelBlinds=[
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

let browser:Browser;
before(async()=>{browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});});
after(async()=>{await browser?.close();});

type ApiHandler=(route:Route)=>Promise<boolean>;
function panelApi(devices=panelBlinds,extra:ApiHandler=async()=>false,requests:Array<{method:string;path:string;body?:unknown}>=[]):ApiHandler {
 return async route=>{
  const request=route.request(),url=new URL(request.url()),method=request.method(),path=url.pathname;
  requests.push({method,path,...(method==='POST'?{body:request.postDataJSON()}: {})});
  if(method==='GET'&&path==='/api/v1/demo'){await route.fulfill({json:{data:{demo_mode:false}}});return true;}
  if(method==='GET'&&path==='/api/control/v1/devices'){await route.fulfill({json:{data:devices}});return true;}
  if(method==='GET'&&path==='/api/v1/devices'){
   await route.fulfill({json:{data:devices.map(device=>({...device.enrollment,freshness:'fresh',last_seen_at:now}))}});return true;
  }
  if(method==='GET'&&path==='/api/v1/diagnostics'){await route.fulfill({json:{data:{demo_mode:false,scanner:{adapter_available:true}}}});return true;}
  if(method==='GET'&&path==='/api/dev/simulators'){await route.fulfill({json:{data:[]}});return true;}
  if(method==='GET'&&path==='/api/control/v1/audit-log'){await route.fulfill({json:{data:[]}});return true;}
  if(method==='GET'&&path==='/api/control/v1/rooms'){await route.fulfill({json:{data:[]}});return true;}
  if(method==='POST'&&path.endsWith('/commands')){
   const action=(request.postDataJSON() as {action?:string}).action||'stop';
   await route.fulfill({json:{data:{id:`mock-${action}`,action,status:'connecting',accepted_at:now}}});return true;
  }
  return extra(route);
 };
}

async function openPanel(devices=panelBlinds,extra?:ApiHandler,requests?:Array<{method:string;path:string;body?:unknown}>):Promise<import('playwright').Page> {
 const page=await openDashboard(browser,'Desktop Chrome',480,480,panelApi(devices,extra,requests));
 await page.evaluate(()=>{location.hash='#settings';});
 await page.waitForURL('**/#settings');
 await page.locator('[data-display-preference]').selectOption('panel');
 await page.waitForFunction(()=>document.documentElement.dataset.displayMode==='panel');
 await page.evaluate(()=>{location.hash='#home';});
 await page.waitForURL('**/#home');
 await page.locator('[data-device-card]').first().waitFor({state:'visible'});
 return page;
}

test('panel navigation is a full-width two-by-two menu with equal touch tiles and clear active state',async()=>{
 const page=await openPanel();
 try{
  const trigger=page.locator('.panel-navigation summary');
  await trigger.click();
  assert.equal((await trigger.innerText()).trim(),'Close');
  assert.equal(await trigger.getAttribute('aria-expanded'),'true');
  const layout=await page.evaluate(()=>{
   const header=document.querySelector('.topbar')!.getBoundingClientRect();
   const surface=document.querySelector<HTMLElement>('.panel-menu')!.getBoundingClientRect();
   const menu=document.querySelector<HTMLElement>('.panel-menu')!;
   const grid=document.querySelector<HTMLElement>('.panel-menu-navigation')!;
   const tiles=[...grid.querySelectorAll<HTMLElement>('.mobile-tab')].map(tile=>{
    const rect=tile.getBoundingClientRect();
    return {left:rect.left,top:rect.top,width:rect.width,height:rect.height,label:tile.textContent?.trim(),current:tile.getAttribute('aria-current')};
   });
   return {headerBottom:header.bottom,surface:{left:surface.left,right:surface.right,top:surface.top,bottom:surface.bottom},menuScroll:{scrollHeight:menu.scrollHeight,clientHeight:menu.clientHeight},tiles,columns:getComputedStyle(grid).gridTemplateColumns,scrollWidth:document.documentElement.scrollWidth};
  });
  assert.deepEqual(layout.tiles.map(tile=>tile.label),['Blinds','Rooms','Activity','Settings']);
  assert.ok(layout.surface.left<=12&&layout.surface.right>=468);
  assert.ok(layout.surface.top>=layout.headerBottom&&layout.surface.bottom<=480);
  assert.ok(layout.menuScroll.scrollHeight<=layout.menuScroll.clientHeight);
  assert.equal(layout.tiles.filter(tile=>tile.current==='page').length,1);
  assert.equal(layout.tiles[0]?.current,'page');
  assert.ok(layout.tiles.every(tile=>tile.width>=48&&tile.height>=48));
  assert.equal(layout.tiles[0]?.width,layout.tiles[1]?.width);
  assert.equal(layout.tiles[0]?.width,layout.tiles[2]?.width);
  assert.equal(layout.tiles[0]?.height,layout.tiles[1]?.height);
  assert.equal(layout.tiles[0]?.height,layout.tiles[2]?.height);
  assert.ok(layout.tiles[0]!.left<layout.tiles[1]!.left&&layout.tiles[0]!.top===layout.tiles[1]!.top);
  assert.ok(layout.tiles[2]!.left<layout.tiles[3]!.left&&layout.tiles[2]!.top===layout.tiles[3]!.top);
  assert.ok(layout.tiles[2]!.top>layout.tiles[0]!.top);
  assert.ok(layout.scrollWidth<=480);
  assert.equal(await page.locator('.panel-menu [data-action="add"]').count(),0);
  assert.equal(await page.locator('.panel-menu [data-theme-preference]').count(),0);
  assert.equal(await page.locator('.panel-menu [data-action="refresh"]').count(),1);
  const refreshBounds=await page.locator('.panel-menu [data-action="refresh"]').boundingBox();
  assert.ok(refreshBounds&&refreshBounds.width>=48&&refreshBounds.height>=48);
  assert.equal(await page.locator('.panel-menu-stops').count(),0);
  await trigger.focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-current')),'page');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),'Close navigation menu');
 }finally{await page.close();}
});

test('panel menu isolates background commands and exposes a one-tap Stop while a blind is moving',async()=>{
 const moving=panelBlinds.map(device=>device.enrollment.id==='left'?{...device,position:{current_closed_percent:10,target_closed_percent:60}}:device);
 const requests:Array<{method:string;path:string;body?:unknown}>=[];
 const page=await openPanel(moving,undefined,requests);
 try{
  const trigger=page.locator('.panel-navigation summary');
  await trigger.click();
  const stop=page.getByRole('button',{name:'Stop Bedroom · Left0'});
  await stop.waitFor({state:'visible'});
  const stopBounds=await stop.boundingBox();
  assert.ok(stopBounds&&stopBounds.width>=48&&stopBounds.height>=48);
  assert.equal(await page.locator('#app').getAttribute('aria-hidden'),'true');
  assert.equal(await page.locator('#app').evaluate(element=>(element as HTMLElement).inert),true);
  // The ambient Open control is fully covered by the visible Stop button here.
  // Use the moving blind's Open control instead, whose center is under the
  // non-actionable Stop group surface, so this click cannot activate Stop.
  const backgroundOpen=await page.locator('#app [data-action="command:open:left"]').boundingBox();
  assert.ok(backgroundOpen);
  const clickPoint={x:backgroundOpen!.x+backgroundOpen!.width/2,y:backgroundOpen!.y+backgroundOpen!.height/2};
  const hit=await page.evaluate(({x,y})=>{
   const target=document.elementFromPoint(x,y);
   return {
    menuAction:target?.closest('.panel-menu [data-action]')?.getAttribute('data-action')??null,
    backgroundAction:target?.closest('#app [data-action^="command:"]')?.getAttribute('data-action')??null,
   };
  },clickPoint);
  assert.equal(hit.menuAction,null,`background isolation click must not hit a menu action: ${JSON.stringify(hit)}`);
  assert.ok(hit.backgroundAction===null||hit.backgroundAction==='command:open:left',JSON.stringify(hit));
  await page.mouse.click(clickPoint.x,clickPoint.y);
  assert.equal(requests.filter(request=>request.method==='POST'&&request.path.endsWith('/commands')).length,0);
  const stopRequestPromise=page.waitForRequest(request=>request.method()==='POST'&&request.url().includes('/api/control/v1/devices/left/commands'));
  await stop.click();
  const stopRequest=await stopRequestPromise;
  assert.equal((stopRequest.postDataJSON() as {action?:string}).action,'stop');
  await page.locator('[data-panel-menu-backdrop]').click({position:{x:6,y:180}});
  await page.waitForFunction(()=>document.querySelector('.panel-navigation')?.hasAttribute('open')===false);
  assert.equal(await page.locator('#app').evaluate(element=>(element as HTMLElement).inert),false);
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),'Open navigation menu');
  await trigger.click();
  await trigger.click();
  await page.waitForFunction(()=>document.querySelector('.panel-navigation')?.hasAttribute('open')===false);
  await page.waitForFunction(()=>document.querySelector('.panel-navigation summary')?.getAttribute('aria-label')==='Open navigation menu');
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),'Open navigation menu');
  await trigger.click();
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>document.querySelector('.panel-navigation')?.hasAttribute('open')===false);
  await page.waitForFunction(()=>document.querySelector('.panel-navigation summary')?.getAttribute('aria-label')==='Open navigation menu');
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),'Open navigation menu');
  await trigger.click();
  await page.getByRole('link',{name:'Rooms'}).click();
  await page.waitForURL('**/#rooms');
  assert.equal(await page.locator('.panel-navigation').evaluate(element=>(element as HTMLDetailsElement).open),false);
  assert.equal(await page.locator('#app').evaluate(element=>(element as HTMLElement).inert),false);
 }finally{await page.close();}
});

test('panel blind refresh keeps every Open, Stop and Close target fixed and reports inline feedback',async()=>{
 const unavailable={...panelBlinds[1]!,availability:'not_seen',position_freshness:'stale',position_observed_at:'2020-01-01T00:00:00.000Z'};
 const devices=[panelBlinds[0]!,unavailable,...panelBlinds.slice(2)];
 let refreshCount=0;
 let releaseFirst!:()=>void;
 const firstResponse=new Promise<void>(resolve=>{releaseFirst=resolve;});
 const refreshApi:ApiHandler=async route=>{
  const request=route.request();
  if(request.method()!=='GET'||new URL(request.url()).pathname!=='/api/control/v1/devices/left')return false;
  refreshCount++;
  if(refreshCount===1)await firstResponse;
  const refreshed=refreshCount>1?{...unavailable,availability:'ready',position_freshness:'fresh',position_observed_at:now}:unavailable;
  await route.fulfill({json:{data:refreshed}});return true;
 };
 const page=await openPanel(devices,refreshApi);
 try{
  const controls=async()=>page.evaluate(()=>[...document.querySelectorAll<HTMLElement>('[data-device-card]')].flatMap(card=>[...card.querySelectorAll<HTMLElement>('.controls button')].map(button=>{
   const rect=button.getBoundingClientRect();
   return [button.getAttribute('aria-label'),rect.x,rect.y,rect.width,rect.height];
  })));
  const assertStableTargets=(actual:unknown[][],expected:unknown[][])=>{
   assert.equal(actual.length,expected.length);
   for(let index=0;index<actual.length;index++){
    assert.equal(actual[index]![0],expected[index]![0]);
    for(let coordinate=1;coordinate<actual[index]!.length;coordinate++){
     const delta=Math.abs(Number(actual[index]![coordinate])-Number(expected[index]![coordinate]));
     assert.ok(delta<=1,`${String(actual[index]![0])} control coordinate ${coordinate} shifted by ${delta}px`);
    }
   }
  };
  const before=await controls();
  assert.equal(before.length,12);
  const refresh=page.getByRole('button',{name:'Refresh status for Bedroom · Left0'});
  const refreshBounds=await refresh.boundingBox();
  assert.ok(refreshBounds&&refreshBounds.width>=48&&refreshBounds.height>=48);
  await refresh.click();
  await page.locator('[data-device-card="left"] [data-refresh-state="loading"]').waitFor({state:'attached'});
  const during=await controls();
  assertStableTargets(during,before);
  assert.equal(refreshCount,1);
  releaseFirst();
  await page.getByRole('status',{name:/still not seen/i}).waitFor({state:'attached'});
  const afterFailure=await controls();
  assertStableTargets(afterFailure,before);
  assert.equal(await page.locator('#snackbar-region .snackbar').count(),0);
  assert.equal(await page.locator('#app').evaluate(element=>element.scrollHeight<=element.clientHeight),true,JSON.stringify(await page.evaluate(()=>({app:{scrollHeight:document.querySelector('#app')!.scrollHeight,clientHeight:document.querySelector('#app')!.clientHeight},children:[...document.querySelector('#app')!.children].map(child=>({className:(child as HTMLElement).className,top:child.getBoundingClientRect().top,bottom:child.getBoundingClientRect().bottom,height:child.getBoundingClientRect().height})),cards:[...document.querySelectorAll<HTMLElement>('[data-device-card]')].map(card=>({id:card.dataset.deviceCard,top:card.getBoundingClientRect().top,bottom:card.getBoundingClientRect().bottom,height:card.getBoundingClientRect().height,children:[...card.children].map(child=>({className:(child as HTMLElement).className,height:child.getBoundingClientRect().height,top:child.getBoundingClientRect().top,bottom:child.getBoundingClientRect().bottom}))}))}))));
  await page.getByRole('button',{name:'Refresh status for Bedroom · Left0'}).click();
  await page.locator('[data-device-card="left"] [data-refresh-state="success"]').waitFor({state:'attached'});
  const afterSuccess=await controls();
  assertStableTargets(afterSuccess,before);
  assert.equal(refreshCount,2);
 }finally{releaseFirst();await page.close();}
});

test('removing and re-enrolling a blind clears its previous refresh feedback',async()=>{
 const devices=[...panelBlinds];
 let releaseRefresh!:()=>void;
 const pending=new Promise<void>(resolve=>{releaseRefresh=resolve;});
 let refreshCount=0;
 const extra:ApiHandler=async route=>{
  const request=route.request(),path=new URL(request.url()).pathname;
  if(request.method()==='DELETE'&&path==='/api/control/v1/devices/left'){
   devices.splice(devices.findIndex(device=>device.enrollment.id==='left'),1);
   await route.fulfill({status:204,body:''});return true;
  }
  if(request.method()==='GET'&&path==='/api/control/v1/devices/left'){
   refreshCount++;
   if(refreshCount===1)await pending;
   await route.fulfill({json:{data:panelBlinds.find(device=>device.enrollment.id==='left')}});return true;
  }
  return false;
 };
 const page=await openPanel(devices,extra);
 try{
  const refresh=page.getByRole('button',{name:'Refresh status for Bedroom · Left0'});
  await refresh.click();
  await page.locator('[data-device-card="left"] [data-refresh-state="loading"]').waitFor({state:'attached'});
  await page.evaluate(()=>{location.hash='#details/left';});
  await page.waitForURL('**/#details/left');
  await page.locator('[data-action="remove:left"]').click();
  await page.locator('[data-action="remove-confirm:left"]').click();
  await page.waitForURL('**/#home');
  await page.locator('[data-device-card="left"]').waitFor({state:'detached'});
  devices.push(panelBlinds.find(device=>device.enrollment.id==='left')!);
  await page.locator('.panel-navigation summary').click();
  await page.locator('.panel-menu [data-action="refresh"]').click();
  await page.locator('[data-device-card="left"]').waitFor({state:'visible'});
  const reEnrolledRefresh=page.locator('[data-device-card="left"] [data-panel-refresh-device]');
  assert.equal(await reEnrolledRefresh.getAttribute('data-refresh-state'),'idle');
  assert.equal(await reEnrolledRefresh.locator('button').isDisabled(),false);
 }finally{releaseRefresh();await page.close();}
});

test('a refresh completing after its blind disappears does not leave stale loading feedback on re-enrollment',async()=>{
 const devices=[...panelBlinds];
 let releaseRefresh!:()=>void;
 const pending=new Promise<void>(resolve=>{releaseRefresh=resolve;});
 let refreshCount=0;
 const extra:ApiHandler=async route=>{
  const request=route.request(),path=new URL(request.url()).pathname;
  if(request.method()==='GET'&&path==='/api/control/v1/devices/left'){
   refreshCount++;
   if(refreshCount===1)await pending;
   await route.fulfill({json:{data:panelBlinds.find(device=>device.enrollment.id==='left')}});return true;
  }
  return false;
 };
 const page=await openPanel(devices,extra);
 try{
  const refresh=page.getByRole('button',{name:'Refresh status for Bedroom · Left0'});
  const refreshResponse=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/control/v1/devices/left');
  await refresh.click();
  await page.locator('[data-device-card="left"] [data-refresh-state="loading"]').waitFor({state:'attached'});
  devices.splice(devices.findIndex(device=>device.enrollment.id==='left'),1);
  await page.locator('.panel-navigation summary').click();
  await page.locator('.panel-menu [data-action="refresh"]').click();
  await page.locator('[data-device-card="left"]').waitFor({state:'detached'});
  releaseRefresh();
  await refreshResponse;
  devices.push(panelBlinds.find(device=>device.enrollment.id==='left')!);
  await page.locator('.panel-menu [data-action="refresh"]').click();
  await page.locator('[data-device-card="left"]').waitFor({state:'visible'});
  const reEnrolledRefresh=page.locator('[data-device-card="left"] [data-panel-refresh-device]');
  assert.equal(await reEnrolledRefresh.getAttribute('data-refresh-state'),'idle');
  assert.equal(await reEnrolledRefresh.locator('button').isDisabled(),false);
 }finally{releaseRefresh();await page.close();}
});

test('long refresh failures stay visible, bounded, retryable and do not displace other cards',async()=>{
 const longMessage='The blind did not respond after several attempts. Check its local power and radio connection, then retry the status refresh.';
 const extra:ApiHandler=async route=>{
  const request=route.request(),path=new URL(request.url()).pathname;
  if(request.method()!=='GET'||!['/api/control/v1/devices/ambient','/api/control/v1/devices/left'].includes(path))return false;
  await route.fulfill({status:503,json:{error:{message:longMessage}}});return true;
 };
 const page=await openPanel(panelBlinds,extra);
 try{
  const before=await page.evaluate(()=>[...document.querySelectorAll<HTMLElement>('[data-device-card] .controls button')].map(button=>{const rect=button.getBoundingClientRect();return {label:button.getAttribute('aria-label'),x:rect.x,y:rect.y,width:rect.width,height:rect.height};}));
  for(const [id,label] of [['ambient','Master Bedroom · Ambient Light'],['left','Bedroom · Left0']] as const){
   await page.getByRole('button',{name:`Refresh status for ${label}`}).click();
   const feedback=page.locator(`[data-device-card="${id}"] [data-panel-refresh-status]`);
   await feedback.waitFor({state:'visible'});
   await page.waitForFunction(deviceId=>document.querySelector(`[data-device-card="${deviceId}"] [data-refresh-state="error"]`)!==null,id);
   assert.match(await feedback.textContent()||'',/Could not refresh/);
   assert.match(await feedback.getAttribute('title')||'',new RegExp(longMessage.slice(0,32)));
  }
  const bounds=await page.evaluate(()=>[...document.querySelectorAll<HTMLElement>('[data-device-card]')].map(card=>{
   const feedback=card.querySelector<HTMLElement>('[data-panel-refresh-status]')!,cardBounds=card.getBoundingClientRect(),statusBounds=feedback.getBoundingClientRect();
   return {id:card.dataset.deviceCard,card:{left:cardBounds.left,right:cardBounds.right,top:cardBounds.top,bottom:cardBounds.bottom},status:{left:statusBounds.left,right:statusBounds.right,top:statusBounds.top,bottom:statusBounds.bottom,scrollWidth:feedback.scrollWidth,clientWidth:feedback.clientWidth}};
  }));
  for(const item of bounds){assert.ok(item.status.left>=item.card.left&&item.status.right<=item.card.right);assert.ok(item.status.scrollWidth>=item.status.clientWidth);}
  const after=await page.evaluate(()=>[...document.querySelectorAll<HTMLElement>('[data-device-card] .controls button')].map(button=>{const rect=button.getBoundingClientRect();return {label:button.getAttribute('aria-label'),x:rect.x,y:rect.y,width:rect.width,height:rect.height};}));
  assert.deepEqual(after.map(button=>button.label),before.map(button=>button.label));
  assert.ok(after.every((button,index)=>Math.abs(button.x-before[index]!.x)<=1&&Math.abs(button.y-before[index]!.y)<=1&&button.width===before[index]!.width&&button.height===before[index]!.height));
  assert.equal(await page.locator('#app').evaluate(element=>element.scrollHeight<=element.clientHeight),true);
 }finally{await page.close();}
});

test('panel settings keep Add a blind and the saved Theme control discoverable',async()=>{
 const page=await openPanel();
 try{
  await page.locator('.panel-navigation summary').click();
  await page.getByRole('link',{name:'Settings'}).click();
  await page.waitForURL('**/#settings');
  const theme=page.getByRole('combobox',{name:'Theme'});
  await theme.selectOption('light');
  await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');
  assert.equal(await page.evaluate(()=>localStorage.getItem('somaris-theme')),'light');
  const addBlind=page.getByRole('button',{name:'Add a blind'});
  await addBlind.waitFor({state:'visible'});
  await addBlind.click();
  await page.waitForURL('**/#add');
  await page.getByRole('heading',{name:'Add a blind'}).waitFor({state:'visible'});
 }finally{await page.close();}
});
