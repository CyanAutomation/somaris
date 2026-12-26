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
  assert.equal(await page.getByRole('navigation',{name:'Main navigation'}).count(),0);
  await page.getByRole('link',{name:'Settings'}).click();
  await page.waitForURL('**/#settings/device');
  assert.equal(await page.getByRole('link',{name:'Back to blinds'}).innerText(),'Back to blinds');
  await page.getByRole('link',{name:'Back to blinds'}).click();
  await page.waitForURL('**/#home');
  await page.waitForFunction(()=>document.querySelector('#top-actions a[aria-label="Settings"]')!==null);
  assert.equal(await page.getByRole('link',{name:'Settings'}).count(),1);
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
