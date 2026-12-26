import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Browser,type Route} from 'playwright';
import {openDashboard} from './dashboard-browser.mjs';

let browser:Browser;
before(async()=>{browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});});
after(async()=>{await browser?.close();});

test('empty Activity filters explain the result and offer a clear action',async()=>{
 const onlyMovement=async(route:Route):Promise<boolean>=>{
  if(route.request().method()==='GET'&&new URL(route.request().url()).pathname==='/api/control/v1/audit-log'){
   await route.fulfill({json:{data:[{id:'movement-1',kind:'command',subject:'Main Window',action:'open',status:'completed',occurred_at:new Date().toISOString()}]}});
   return true;
  }
  return false;
 };
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,onlyMovement);
 try{
  await page.goto('http://somaris.test/#activity');
  await page.locator('.activity-item').first().waitFor({state:'visible'});
  await page.getByRole('button',{name:'Setup & rooms'}).click();
  assert.match(await page.locator('.activity-empty').innerText(),/No setup or room activity/);
  const clear=page.getByRole('button',{name:'Clear filters'});
  assert.ok(await clear.isVisible());
  assert.equal(await clear.isEnabled(),true);
  assert.equal(await page.getByRole('button',{name:'Setup & rooms'}).getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('.activity-item').count(),0);
  await clear.click();
  assert.equal(await page.locator('.activity-item').count(),1);
  assert.equal(await page.getByRole('button',{name:'All activity'}).getAttribute('aria-pressed'),'true');
 }finally{await page.close();}
});
