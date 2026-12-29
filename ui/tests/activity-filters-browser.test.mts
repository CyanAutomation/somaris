import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium,type Browser, type Route} from 'playwright';
import {openDashboard} from './dashboard-browser.mjs';

let browser:Browser;
before(async()=>{browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});});
after(async()=>{await browser?.close();});

const activity=[
 {id:'physical-command',kind:'command',subject:'Physical study blind',action:'close',status:'completed',occurred_at:'2026-12-23T10:00:00Z',completed_at:'2026-12-23T10:00:02Z'},
 {id:'batch',kind:'batch',subject:'Simulated bedroom blind',action:'open',status:'completed',occurred_at:'2026-12-23T09:59:00Z',completed_at:'2026-12-23T09:59:02Z'},
 {id:'room',kind:'room_renamed',subject:'Office',occurred_at:'2026-12-23T09:58:00Z'},
 {id:'settings',kind:'settings_changed',subject:'Service settings',occurred_at:'2026-12-23T09:57:00Z'},
 {id:'simulator',kind:'simulator_reset',subject:'Simulator 1',occurred_at:'2026-12-23T09:56:00Z'},
 {id:'simulator-settings',kind:'simulator_settings_changed',subject:'Simulator 1',occurred_at:'2026-12-23T09:55:00Z'},
];

async function auditApi(route:Route):Promise<boolean>{
 const request=route.request();
 if(request.method()==='GET'&&new URL(request.url()).pathname==='/api/control/v1/devices'){
  const now=new Date().toISOString();
  await route.fulfill({json:{data:[
   {enrollment:{id:'physical',logical_id:'physical',label:'Physical study blind',is_simulated:false},availability:'ready',last_seen_at:now,position:{current_closed_percent:30},position_freshness:'fresh',position_observed_at:now,capabilities:{set_position:true}},
   {enrollment:{id:'simulated',logical_id:'simulated',label:'Simulated bedroom blind',is_simulated:true},availability:'ready',last_seen_at:now,position:{current_closed_percent:70},position_freshness:'fresh',position_observed_at:now,capabilities:{set_position:true}},
  ]}});return true;
 }
 if(request.method()==='GET'&&new URL(request.url()).pathname==='/api/control/v1/audit-log'){
  await route.fulfill({json:{data:activity}});return true;
 }
 return false;
}

test('Activity filters keep the audit records and timestamps while separating event types',async()=>{
 const page=await openDashboard(browser,'Desktop Chrome',1280,900,auditApi);
 try{
  page.setDefaultTimeout(5000);
  await page.evaluate(()=>{location.hash='#activity';});
  await page.waitForURL('**/#activity');
  await page.locator('.activity-item').first().waitFor();
  assert.equal(await page.locator('.activity-item').count(),6);
  await page.getByRole('button',{name:'Movement',exact:true}).click();
  assert.equal(await page.locator('.activity-item').count(),2);
  assert.match(await page.locator('.activity-list').innerText(),/movement not confirmed/i);
  assert.match(await page.locator('.activity-list').innerText(),/Physical/);
  assert.match(await page.locator('.activity-list').innerText(),/Simulated/);
  assert.equal(await page.locator('.activity-item time[datetime]').count(),2);
  await page.getByRole('button',{name:'Setup & rooms',exact:true}).click();
  assert.equal(await page.locator('.activity-item').count(),2);
  assert.match(await page.locator('.activity-list').innerText(),/Renamed room/);
  await page.getByRole('button',{name:'Simulator changes',exact:true}).click();
  assert.equal(await page.locator('.activity-item').count(),2);
  assert.match(await page.locator('.activity-list').innerText(),/Simulator/);
  await page.getByRole('button',{name:'All activity',exact:true}).click();
  assert.equal(await page.locator('.activity-item').count(),6);
  const movement=page.getByRole('button',{name:'Movement',exact:true});
  await movement.focus();
  await page.keyboard.press('Enter');
  assert.equal(await movement.getAttribute('aria-pressed'),'true');
  const directory=process.env.SOMARIS_POLISH_SCREENSHOT_DIR;
  if(directory){await mkdir(directory,{recursive:true});await page.screenshot({path:join(directory,'activity-filters-desktop.png'),fullPage:true});}
 }finally{await page.close();}
});

test('phone Activity filters stay reachable by touch without horizontal overflow',async()=>{
 const page=await openDashboard(browser,'Pixel 7',360,800,auditApi);
 try{
  page.setDefaultTimeout(5000);
  await page.evaluate(()=>{location.hash='#activity';});
  await page.waitForURL('**/#activity');
  const movement=page.getByRole('button',{name:'Movement',exact:true});
  const height=await movement.evaluate(element=>element.getBoundingClientRect().height);
  assert.ok(height>=44,`Movement filter is a ${height}px touch target`);
  assert.equal(await movement.evaluate(element=>getComputedStyle(element).userSelect),'none');
  assert.equal(await movement.evaluate(element=>getComputedStyle(element).getPropertyValue('-webkit-tap-highlight-color')),'rgba(0, 0, 0, 0)');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await movement.tap();
  assert.equal(await movement.getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('.activity-item').count(),2);
  const directory=process.env.SOMARIS_POLISH_SCREENSHOT_DIR;
  if(directory){await mkdir(directory,{recursive:true});await page.screenshot({path:join(directory,'activity-filters-phone.png'),fullPage:true});}
 }finally{await page.close();}
});

test('dashboard header reports ready and attention counts on desktop, phone and wall panel in every theme',async()=>{
 const now=new Date().toISOString();
 const managed=[
  {enrollment:{id:'ready-1',logical_id:'ready-1',room:'Bedroom',label:'Bedroom blind',is_simulated:true},availability:'ready',last_seen_at:now,position:{current_closed_percent:30},position_freshness:'fresh',position_observed_at:now,capabilities:{set_position:true}},
  {enrollment:{id:'stale-1',logical_id:'stale-1',room:'Office',label:'Office blind',is_simulated:true},availability:'stale',last_seen_at:now,position:{current_closed_percent:60},position_freshness:'stale',position_observed_at:now,capabilities:{set_position:true}},
 ];
 for(const view of [
  {name:'desktop',device:'Desktop Chrome',width:1280,height:900,mode:'desktop'},
  {name:'phone',device:'Pixel 7',width:360,height:800,mode:'mobile'},
  {name:'wall panel',device:'Desktop Chrome',width:480,height:480,mode:'panel'},
 ] as const){
  const page=await openDashboard(browser,view.device,view.width,view.height,async route=>{
   if(route.request().method()==='GET'&&new URL(route.request().url()).pathname==='/api/control/v1/devices'){
    await route.fulfill({json:{data:managed}});return true;
   }
   return false;
  });
  try{
   page.setDefaultTimeout(5000);
   assert.equal(await page.locator('html').getAttribute('data-display-mode'),view.mode,`${view.name} uses its expected layout`);
   if(view.mode==='panel'){
    assert.equal(await page.locator('.availability-summary').count(),0);
    assert.match((await page.locator('#service-status').innerText()).replace(/\s+/g,' '),/Demo · Online · 1 ready · 1 needs attention/);
   }else{
    const summary=page.locator('.availability-summary');
    await summary.waitFor();
    assert.equal(await summary.innerText(),'1 ready · 1 blind needs attention');
    assert.match(await summary.getAttribute('aria-label')||'',/1 ready, 1 blind needs attention/);
   }
   for(const theme of ['auto','dark','light','high-contrast']){
    if(view.mode==='panel'){
     await page.locator('.panel-navigation summary').click();
     await page.getByRole('link',{name:'Settings'}).click();
     await page.waitForURL('**/#settings');
    }
    const themeControl=page.locator('[data-theme-preference]');
    await themeControl.selectOption(theme);
    await page.waitForFunction(expected=>document.documentElement.dataset.theme===expected,theme);
    assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,`${view.name} has no horizontal overflow in ${theme}`);
   }
   if(view.mode==='panel'){await page.evaluate(()=>{location.hash='#home'});await page.waitForURL('**/#home');}
   const directory=process.env.SOMARIS_POLISH_SCREENSHOT_DIR;
   if(directory){await mkdir(directory,{recursive:true});await page.screenshot({path:join(directory,`${view.name.replaceAll(' ','-')}-availability.png`),fullPage:true});}
  }finally{await page.close();}
 }
});

test('dashboard stays legible from one to six blinds across desktop phone and wall panel',async()=>{
 const now=new Date().toISOString();
 for(const count of [1,2,3,6]){
  const managed=Array.from({length:count},(_,index)=>({
   enrollment:{id:`count-${count}-${index}`,logical_id:`count-${count}-${index}`,room:index%2?'Office':'Bedroom',label:index===0?'Bedroom window with a long descriptive label':index===count-1?undefined:`Blind ${index+1}`,is_simulated:index%2===0},
   availability:index===count-1?'stale':'ready',last_seen_at:now,
   position:{current_closed_percent:25+index*5},position_freshness:index===count-1?'stale':'fresh',position_observed_at:now,
   capabilities:{set_position:index%2===0},
  }));
  for(const view of [
   {device:'Desktop Chrome',width:1280,height:900},
   {device:'Pixel 7',width:360,height:800},
   {device:'Desktop Chrome',width:480,height:480},
  ]){
   const page=await openDashboard(browser,view.device,view.width,view.height,async route=>{
    if(route.request().method()==='GET'&&new URL(route.request().url()).pathname==='/api/control/v1/devices'){
     await route.fulfill({json:{data:managed}});return true;
    }
    return false;
   });
   try{
    page.setDefaultTimeout(5000);
    await page.locator('[data-device-card]').first().waitFor();
    const expectedSummary=`${count-1} ready · 1 blind needs attention`;
    if(view.width===480)assert.match((await page.locator('#service-status').innerText()).replace(/\s+/g,' '),new RegExp(`Demo · Online · ${count-1} ready · 1 needs attention`));
    else assert.equal(await page.locator('.availability-summary').innerText(),expectedSummary);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,`${count} blinds fit ${view.width}px without horizontal overflow`);
    assert.match(await page.locator('[data-device-card]').first().innerText(),/window with a long descriptive label/);
   }finally{await page.close();}
  }
 }
});
