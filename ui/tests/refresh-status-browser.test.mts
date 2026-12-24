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

function roomDevices(room='Old room',roomId='room-old'){
 return ['first','second'].map((id,index)=>({
  enrollment:{id,logical_id:id,label:`${room} blind ${index+1}`,room,room_id:roomId,is_simulated:true},
  availability:'ready',position:{current_closed_percent:50},position_freshness:'fresh',
  position_observed_at:now,capabilities:{open:true,close:true,stop:true,set_position:true},
 }));
}

async function respond(route:Route,data:unknown,status=200):Promise<void>{
 await route.fulfill({status,json:status<400?{data}:{error:{message:String(data)}}});
}

test('a failed managed read shows last known data, suppresses ready counts, and recovers on Retry',{timeout:15000},async()=>{
 let failManaged=false;
 const devices=roomDevices();
 const api=async(route:Route):Promise<boolean>=>{
  const request=route.request();
  const path=new URL(request.url()).pathname;
  if(request.method()==='GET'&&path==='/api/control/v1/devices'){
   if(failManaged){await respond(route,'Managed status unavailable',503);return true;}
   await respond(route,devices);return true;
  }
  if(request.method()==='GET'&&path==='/api/v1/devices'){await respond(route,[]);return true;}
  if(request.method()==='GET'&&path==='/api/control/v1/rooms'){await respond(route,[{id:'room-old',name:'Old room',blind_count:2}]);return true;}
  return false;
 };
 const page=await openDashboard(browser,'iPhone 13',390,844,api);
 try{
  failManaged=true;
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[data-refresh-status]')!==null,undefined,{timeout:1000});
  const status=page.locator('[data-refresh-status]');
  assert.match(await status.innerText(),/Disconnected.*last known data/i);
  assert.match(await status.innerText(),/Last successful refresh/i);
  assert.equal(await status.locator('.refresh-status__last-success time').count(),1);
  assert.match(await page.locator('.availability-summary').innerText(),/ready status unavailable.*2 last known/i);
  assert.equal(await page.getByRole('button',{name:'Open Old room blind 1',exact:true}).isDisabled(),true);

  failManaged=false;
  await status.getByRole('button',{name:'Retry refresh',exact:true}).click();
  await status.waitFor({state:'detached'});
  assert.equal(await page.getByRole('button',{name:'Open Old room blind 1',exact:true}).isEnabled(),true);
 }finally{await page.close();}
});

test('partial audit and room failures keep controls safe and block room batches until authority returns',{timeout:15000},async()=>{
 let failRooms=false;
 let failAudit=false;
 const api=async(route:Route):Promise<boolean>=>{
  const request=route.request();
  const path=new URL(request.url()).pathname;
  if(request.method()!=='GET')return false;
  if(path==='/api/control/v1/devices'){
   await respond(route,roomDevices());return true;
  }
  if(path==='/api/v1/devices'){await respond(route,[]);return true;}
  if(path==='/api/control/v1/rooms'){
   if(failRooms){await respond(route,'Room catalog unavailable',503);return true;}
   await respond(route,[{id:'room-old',name:'Old room',blind_count:2}]);return true;
  }
  if(path==='/api/control/v1/audit-log'&&failAudit){await respond(route,'Audit history unavailable',503);return true;}
  return false;
 };
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,api);
 try{
  failRooms=true;
  failAudit=true;
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[data-refresh-status]')!==null,undefined,{timeout:1000});
  const status=page.locator('[data-refresh-status]');
  assert.match(await status.innerText(),/Room catalog/i);
  assert.match(await status.innerText(),/Recent activity/i);
  assert.doesNotMatch(await status.innerText(),/Disconnected/i);
  assert.equal(await page.getByRole('button',{name:'Open Old room blind 1',exact:true}).isEnabled(),true);

  const openRoom=page.getByRole('button',{name:'Open room',exact:true});
  assert.equal(await openRoom.isDisabled(),true);
  await openRoom.evaluate(button=>button.dispatchEvent(new MouseEvent('click',{bubbles:true})));
  assert.equal(await page.locator('.batch-preview').count(),0);

  failRooms=false;
  failAudit=false;
  await status.getByRole('button',{name:'Retry refresh',exact:true}).click();
  await status.waitFor({state:'detached'});
  assert.equal(await page.getByRole('button',{name:'Open room',exact:true}).isEnabled(),true);
 }finally{await page.close();}
});
