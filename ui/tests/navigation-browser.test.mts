import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium,webkit,type Browser,type Route} from 'playwright';
import {openDashboard} from './dashboard-browser.mjs';

let chromiumBrowser:Browser;
let webkitBrowser:Browser|undefined;
const webkitAvailable=existsSync(webkit.executablePath());
before(async()=>{
 chromiumBrowser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});
 if(webkitAvailable)webkitBrowser=await webkit.launch();
});
after(async()=>{await Promise.all([chromiumBrowser?.close(),webkitBrowser?.close()]);});

for(const engine of ['Chromium','WebKit'] as const){

test(engine+' route titles, skip-to-main, and keyboard route focus follow dashboard navigation',{skip:engine==='WebKit'&&!webkitAvailable?'WebKit browser binary is unavailable in this environment.':false},async()=>{
 const page=await openDashboard(engine==='Chromium'?chromiumBrowser:webkitBrowser!,engine==='Chromium'?'Desktop Chrome':'Desktop Safari',1280,560);
 try{
  assert.equal(await page.title(),'Your blinds · Somaris');
  assert.equal(await page.locator('main h1').count(),1,'the home view exposes one primary heading');
  assert.equal(await page.locator('main h1').innerText(),'Your blinds');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(()=>document.activeElement?.classList.contains('skip-link')),true,'the first tab stop skips repeated header content');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'app','skip link moves focus into the main landmark');
  assert.equal(new URL(page.url()).hash,'','skip-to-main does not change the SPA route');

  await page.evaluate(()=>window.scrollTo(0,450));
  await page.evaluate(()=>{location.hash='#activity';});
  await page.locator('[data-page-heading]',{hasText:'Activity'}).waitFor();
  assert.equal(await page.title(),'Activity · Somaris');
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('data-page-heading')),'','route change focuses its heading');
  assert.equal(await page.evaluate(()=>window.scrollY),0,'route focus keeps its heading in view');
  await page.evaluate(()=>window.scrollTo(0,360));
  const activityScroll=await page.evaluate(()=>window.scrollY);

  await page.evaluate(()=>{location.hash='#details/main';});
  await page.locator('[data-page-heading]',{hasText:'Living Room — Main Window'}).waitFor();
  assert.equal(await page.title(),'Living Room — Main Window · Blind details · Somaris');
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('data-page-heading')),'','detail route focus moves to the new heading');
  await page.goBack();
  await page.locator('[data-page-heading]',{hasText:'Activity'}).waitFor();
  assert.equal(await page.title(),'Activity · Somaris');
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('data-page-heading')),'','browser history restores route focus');
  assert.equal(await page.evaluate(()=>window.scrollY),activityScroll,'browser history restores the prior route scroll position');

  const routeTitles=[
   ['#rooms','Rooms · Somaris'],
   ['#add','Add a blind · Somaris'],
   ['#settings/service','Service · Settings · Somaris'],
   ['#settings/health','System health · Settings · Somaris'],
   ['#settings/backup','Backup & restore · Settings · Somaris'],
   ['#settings/account','Account · Settings · Somaris'],
   ['#settings/maintenance','Maintenance · Settings · Somaris'],
   ['#settings/developer','Developer · Settings · Somaris'],
   ['#home','Your blinds · Somaris'],
  ] as const;
  for(const [hash,title] of routeTitles){
   await page.evaluate(nextHash=>{location.hash=nextHash;},hash);
   await page.waitForFunction(expected=>document.title===expected,title);
   assert.equal(await page.title(),title,`${hash} has a specific document title`);
   assert.ok(await page.evaluate(()=>document.activeElement?.hasAttribute('data-page-heading')||document.activeElement?.hasAttribute('data-route-heading')||document.activeElement?.id==='app'),`${hash} moves focus to the new view`);
  }
 }finally{await page.close();}
});

test(engine+' compact panel keeps a single hidden route heading and a keyboard-accessible main landmark',{skip:engine==='WebKit'&&!webkitAvailable?'WebKit browser binary is unavailable in this environment.':false},async()=>{
 const page=await openDashboard(engine==='Chromium'?chromiumBrowser:webkitBrowser!,engine==='Chromium'?'Desktop Chrome':'Desktop Safari',480,480);
 try{
  assert.equal(await page.locator('html').getAttribute('data-display-mode'),'panel');
  assert.equal(await page.title(),'Your blinds · Somaris');
  assert.equal(await page.locator('main h1').count(),1);
  assert.equal(await page.locator('main h1').evaluate(element=>element.classList.contains('visually-hidden')),true,'panel heading stays available to assistive technology without adding visual clutter');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(()=>document.activeElement?.classList.contains('skip-link')),true);
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'app');
  assert.equal(await page.locator('#app').evaluate(element=>getComputedStyle(element).outlineStyle),'solid','programmatic main focus remains visible');
  await page.evaluate(()=>{location.hash='#rooms';});
  await page.waitForFunction(()=>document.title==='Rooms · Somaris');
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('data-page-heading')),'','route heading receives focus after navigation');
 }finally{await page.close();}
});

test(engine+' abandons a pending lazy page after navigation and keeps the loading state accessible',{skip:engine==='WebKit'&&!webkitAvailable?'WebKit browser binary is unavailable in this environment.':false},async()=>{
 let releaseModule!:()=>void;
 let reportModuleRequest!:()=>void;
 const moduleGate=new Promise<void>(resolve=>{releaseModule=resolve;});
 const moduleRequested=new Promise<void>(resolve=>{reportModuleRequest=resolve;});
 const holdRoomsModule=async(route:Route):Promise<boolean>=>{
  if(new URL(route.request().url()).pathname!=='/ui/rooms-page.mjs')return false;
  reportModuleRequest();
  await moduleGate;
  return false;
 };
 const page=await openDashboard(engine==='Chromium'?chromiumBrowser:webkitBrowser!,engine==='Chromium'?'Desktop Chrome':'Desktop Safari',1280,560,holdRoomsModule);
 try{
  await page.evaluate(()=>{location.hash='#rooms';});
  await moduleRequested;
  await page.locator('#app[aria-busy="true"] .page-loading[role="status"]').waitFor();
  await page.evaluate(()=>{location.hash='#activity';});
  await page.locator('[data-page-heading]',{hasText:'Activity'}).waitFor();
  assert.equal(await page.title(),'Activity · Somaris');
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('data-page-heading')),'','the replacement route receives keyboard focus');
  releaseModule();
  await page.waitForTimeout(50);
  assert.equal(await page.locator('#app[aria-busy="true"]').count(),0,'the obsolete loading state is removed');
  assert.equal(await page.locator('[data-page-heading]').innerText(),'Activity','the late page result cannot replace the current route');
 }finally{
  releaseModule();
  await page.close();
 }
});
}
