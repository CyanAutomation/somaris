import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Browser} from 'playwright';
import {openDashboard} from './dashboard-browser.mjs';

let browser:Browser;
before(async()=>{browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});});
after(async()=>{await browser?.close();});

test('desktop navigation uses real links and compact Settings exits to a visible route',async()=>{
 const page=await openDashboard(browser,'Desktop Chrome',1280,900);
 try{
  const nav=page.getByRole('navigation',{name:'Main navigation'});
  assert.equal(await nav.getByRole('link',{name:'Blinds'}).getAttribute('aria-current'),'page');
  await nav.getByRole('link',{name:'Activity'}).click();
  await page.waitForURL('**/#activity');
  await page.waitForFunction(()=>document.querySelector('nav[aria-label="Main navigation"] a[href="#activity"]')?.getAttribute('aria-current')==='page');
  assert.equal(await nav.getByRole('link',{name:'Activity'}).getAttribute('aria-current'),'page');
  await nav.getByRole('link',{name:'Settings'}).click();
  await page.waitForURL('**/#settings');
  await page.locator('[data-display-preference]').selectOption('panel');
  await page.waitForFunction(()=>document.documentElement.dataset.displayMode==='panel');
  await page.getByRole('link',{name:'Back to blinds'}).click();
  await page.waitForURL('**/#home');
  await page.locator('.panel-navigation summary').click();
  assert.equal(await page.getByRole('navigation',{name:'Main navigation'}).count(),1);
  await page.getByRole('link',{name:'Settings'}).focus();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.panel-navigation summary').evaluate(element=>element===document.activeElement),true);
  await page.locator('.panel-navigation summary').click();
  await page.getByRole('link',{name:'Settings'}).click();
  await page.waitForURL('**/#settings');
  assert.equal(await page.getByRole('link',{name:'Back to blinds'}).innerText(),'Back to blinds');
  await page.getByRole('link',{name:'Back to blinds'}).click();
  await page.waitForURL('**/#home');
  await page.locator('.panel-navigation summary').click();
  assert.equal(await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:'Settings'}).count(),1);
 }finally{await page.close();}
});

test('desktop room sections use available width without separating room actions from cards',async()=>{
 const page=await openDashboard(browser,'Desktop Chrome',1280,900);
 try{
  const groups=page.locator('.room-collection > .room-group');
  assert.equal(await groups.count(),3);
  const boxes=await groups.evaluateAll(elements=>elements.map(element=>{
   const rect=element.getBoundingClientRect();
   return {left:rect.left,top:rect.top,width:rect.width};
  }));
  assert.ok(boxes[0]!.width>=480);
  assert.notEqual(boxes[0]!.left,boxes[1]!.left);
  assert.equal(boxes[0]!.top,boxes[1]!.top);
  assert.ok(boxes[2]!.top>boxes[0]!.top);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  for(const group of await groups.all()){
   assert.equal(await group.locator('.room-heading').count(),1);
   assert.ok(await group.locator('.room-group__grid [data-device-card]').count()>0);
  }
 }finally{await page.close();}
});

test('narrow layouts keep long room and blind names within the viewport at enlarged text size',async()=>{
 const room='LongRoomName'.repeat(3),label='LongBlindName'.repeat(5);
 const page=await openDashboard(browser,'iPhone SE',320,568,async route=>{
  if(route.request().method()!=='GET'||new URL(route.request().url()).pathname!=='/api/control/v1/devices')return false;
  await route.fulfill({json:{data:[{enrollment:{id:'long',label,room,is_simulated:true},availability:'ready',position:{current_closed_percent:50},position_freshness:'fresh',capabilities:{open:true,close:true,stop:true,set_position:true}}]}});
  return true;
 });
 try{
  await page.evaluate(()=>{document.documentElement.style.fontSize='200%';});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.getByRole('link',{name:'Rooms',exact:true}).click();
  await page.getByText(room,{exact:true}).first().waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 }finally{await page.close();}
});
