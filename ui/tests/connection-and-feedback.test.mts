import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Browser,type Route} from 'playwright';
import {openDashboard} from './dashboard-browser.mjs';

let browser:Browser;
before(async()=>{browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});});
after(async()=>{await browser?.close();});

test('losing the connection blocks dashboard actions until a fresh service read succeeds',async()=>{
 const page=await openDashboard(browser,'Desktop Chrome',1280,900);
 try{
  await page.context().setOffline(true);
  await page.getByRole('heading',{name:'Connect to Somaris'}).waitFor();
  assert.equal(await page.getByRole('button',{name:/Open .*Window/}).count(),0);
  assert.equal(await page.getByRole('link',{name:'Settings',exact:true}).count(),0);
  await page.context().setOffline(false);
  await page.locator('[data-device-card]').first().waitFor();
  assert.equal(await page.getByRole('heading',{name:'Connect to Somaris'}).count(),0);
 }finally{await page.close();}
});

test('a blind refresh reports that the blind is still unavailable',async()=>{
 const device={enrollment:{id:'missing',label:'Missing blind',is_simulated:true},availability:'not_seen',capabilities:{}};
 const handle=async(route:Route):Promise<boolean>=>{
  const path=new URL(route.request().url()).pathname;
  if(route.request().method()==='GET'&&path==='/api/control/v1/devices'){
   await route.fulfill({json:{data:[device]}});return true;
  }
  if(route.request().method()==='GET'&&path==='/api/control/v1/devices/missing'){
   await route.fulfill({json:{data:device}});return true;
  }
  return false;
 };
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,handle);
 try{
  await page.getByRole('button',{name:'Refresh blind status'}).click();
  await page.getByText(/Missing blind is still not seen/i).waitFor();
  assert.equal(await page.getByText('Status refreshed for Missing blind.').count(),0);
 }finally{await page.close();}
});
