import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Browser} from 'playwright';
import {openDashboard} from './dashboard-browser.mjs';

let browser:Browser;
before(async()=>{browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});});
after(async()=>{await browser?.close();});

test('Details leads with telemetry and saves room changes only after an edit',async()=>{
 const page=await openDashboard(browser,'Desktop Chrome',1280,900);
 try{
  await page.locator('[data-action="details:main"]').click();
  await page.waitForURL('**/#details/main');
  const info=page.locator('#app .info-grid').first();
  const room=page.locator('#app .room-assignment');
  const roomHandle=await room.elementHandle();
  assert.ok(roomHandle,'.room-assignment element not found in DOM');
  assert.equal(await info.evaluate((element,section)=>!!(element.compareDocumentPosition(section as Node)&Node.DOCUMENT_POSITION_FOLLOWING),roomHandle),true);
  assert.equal(await info.locator('time[datetime]').count(),1);
  assert.match(await info.locator('.detail-timestamp').innerText(),/just now|ago/);
  const save=page.getByRole('button',{name:'Save room'});
  assert.equal(await save.isDisabled(),true);
  const roomPicker=page.locator('[data-room-choice]');
  await roomPicker.selectOption('unassigned');
  assert.equal(await save.isEnabled(),true);
  await roomPicker.selectOption({label:'Living Room'});
  assert.equal(await save.isDisabled(),true);
  assert.equal(await page.locator('.room-picker__hint').count(),0);
  await page.getByRole('link',{name:'Back to blinds'}).click();
  await page.waitForURL('**/#home');
 }finally{await page.close();}
});
