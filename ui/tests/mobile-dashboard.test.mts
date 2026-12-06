import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium, devices, webkit, type Browser, type Locator, type Page} from 'playwright';

const origin = 'http://somaris.test';
const now = new Date().toISOString();
const blinds = [
  ['main', 'Living Room', 'Living Room — Main Window', 75],
  ['side', 'Living Room', 'Living Room — Side Window', 50],
  ['bed', 'Bedroom', 'Bedroom — Blackout Blind', 100],
  ['study', 'Study', 'Study — A longer desk window blind name', 25],
].map(([id, room, label, position]) => ({
  enrollment:{id, logical_id:id, room, label, is_simulated:true},
  availability:'ready',
  last_seen_at:now,
  position:{current_closed_percent:position},
  position_freshness:'fresh',
  position_observed_at:now,
  capabilities:{set_position:true},
}));

const fixtures = new Map<string, unknown>([
  ['GET /api/v1/demo', {demo_mode:true}],
  ['POST /api/demo/session', {demo_mode:true}],
  ['GET /api/control/v1/devices', blinds],
  ['GET /api/v1/devices', blinds.map(({enrollment})=>({...enrollment, freshness:'fresh', last_seen_at:now}))],
  ['GET /api/v1/diagnostics', {demo_mode:true, simulator_ready:true}],
  ['GET /api/dev/simulators', []],
  ['GET /api/control/v1/audit-log', []],
]);
const contentTypes = {html:'text/html', css:'text/css', mjs:'text/javascript'};
let ios: Browser;
let android: Browser;

before(async () => {
  ios = await webkit.launch();
  android = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    ? {executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH} : {});
});
after(async () => {
  await Promise.all([ios?.close(), android?.close()]);
});

async function openDashboard(browser: Browser, device: string, width: number, height: number): Promise<Page> {
  const {defaultBrowserType: _browserType, ...preset} = devices[device];
  const viewport = {width, height};
  const page = await browser.newPage({...preset, viewport, screen:viewport, serviceWorkers:'block'});
  try {
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin!==origin) return route.abort();
      const key = `${request.method()} ${url.pathname}`;
      if (fixtures.has(key)) return route.fulfill({json:{data:fixtures.get(key)}});
      if (request.method()!=='GET') return route.abort();
      const pathname = url.pathname==='/' ? 'index.html' : /^\/ui\/([a-z0-9.-]+)$/.exec(url.pathname)?.[1];
      const contentType = pathname && contentTypes[pathname.split('.').at(-1)];
      if (!contentType) return route.fulfill({status:404, body:''});
      const body = await readFile(new URL(`../${pathname}`, import.meta.url));
      return route.fulfill({body, contentType});
    });
    await page.goto(origin);
    await page.locator('[data-device-card]').first().waitFor({state:'visible'});
    return page;
  } catch (error) {
    await page.close();
    throw error;
  }
}

async function hitTarget(control: Locator, label: string): Promise<void> {
  const actual = await control.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const hit = [rect.top+2,rect.top+rect.height/2,rect.bottom-2].every(y=>{
      const target=document.elementFromPoint(rect.x+rect.width/2,y);
      return target!==null&&(target===element||element.contains(target));
    });
    return {width:rect.width, height:rect.height, hit};
  });
  assert.ok(actual.width>=44&&actual.height>=44, `${label} should be at least 44×44 CSS pixels`);
  assert.ok(actual.hit, `${label} should be reachable by touch`);
}

async function assertFitsHorizontally(page: Page): Promise<void> {
  const fits = await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth);
  assert.ok(fits, 'dashboard must not overflow horizontally');
}

for (const [width,height] of [[375,667],[320,568],[375,500]]) {
  test(`WebKit: ${width}×${height} phone can reach presets and Details without losing its tabs`, async () => {
    const page = await openDashboard(ios,'iPhone SE',width,height);
    try {
      assert.equal(await page.locator('html').getAttribute('data-display-mode'),'mobile', 'short phones should use the mobile layout');
      await assertFitsHorizontally(page);
      const homeTab=page.getByRole('link',{name:'Blinds',exact:true});
      const card = page.locator('[data-device-card]').first();
      const details = card.getByRole('button',{name:/View details for/}).last();
      const preset = card.getByRole('button',{name:/to 50% open/i});
      for (const [control,label] of [[preset,'50% preset'],[details,'Details']] as const) {
        await control.evaluate(element=>{
          // Never scroll an overflow:hidden container programmatically: a
          // person would not be able to perform that scroll on a phone.
          const area=element.closest<HTMLElement>('.device-list--mobile');
          if(!area)return;
          const rect=element.getBoundingClientRect();
          const bounds=area.getBoundingClientRect();
          if(rect.bottom>bounds.bottom&&['auto','scroll'].includes(getComputedStyle(area).overflowY)) {
            area.scrollTop+=rect.bottom-bounds.bottom+2;
          }
        });
        await hitTarget(control,label);
        await hitTarget(homeTab,'Blinds tab');
      }
    } finally {await page.close();}
  });
}

test('WebKit: rotating an iPhone preserves mobile navigation and the selected blind', async () => {
  const page = await openDashboard(ios,'iPhone SE',375,667);
  try {
    await page.locator('[data-mobile-blind-picker]').selectOption('bed');
    assert.match(await page.locator('[data-device-card]').innerText(),/Blackout Blind/);
    await page.setViewportSize({width:667,height:375});
    // Wait for the resize handler and its render, not merely the new viewport.
    await page.evaluate(()=>new Promise<void>(resolve=>{
      requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()));
    }));
    assert.equal(await page.locator('html').getAttribute('data-display-mode'),'mobile');
    assert.equal(await page.locator('[data-mobile-blind-picker]').inputValue(),'bed');
    await assertFitsHorizontally(page);
    await hitTarget(page.getByRole('link',{name:'Blinds',exact:true}),'landscape Blinds tab');
  } finally {await page.close();}
});

test('WebKit: short-phone bulk Close still requires an explicit confirmation', async () => {
  const page = await openDashboard(ios,'iPhone SE',375,500);
  const commandRequests:string[] = [];
  page.on('request',request=>{
    if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/control/v1/batches')commandRequests.push(request.url());
  });
  try {
    await page.getByRole('button',{name:'Close all blinds',exact:true}).tap();
    const confirmation = page.getByRole('group',{name:'Close all blinds?',exact:true});
    await confirmation.waitFor({state:'visible'});
    const cancel = confirmation.getByRole('button',{name:'Cancel',exact:true});
    await cancel.tap();
    await confirmation.waitFor({state:'detached'});
    assert.deepEqual(commandRequests,[]);
    await hitTarget(page.getByRole('link',{name:'Blinds',exact:true}),'Blinds tab');
  } finally {await page.close();}
});

for (const [engine,device,width,height] of [
  ['WebKit','iPhone 13',390,844],
  ['WebKit','iPhone 15 Pro Max',430,932],
  ['Chromium','Pixel 7',360,800],
] as const) {
  test(`${engine}: ${width}×${height} phone keeps presets and details on the first screen`, async () => {
    const page = await openDashboard(engine==='WebKit'?ios:android,device,width,height);
    try {
      const card = page.locator('[data-device-card]').first();
      await assertFitsHorizontally(page);
      await hitTarget(card.getByRole('button',{name:/to 50% open/i}),'50% preset');
      await hitTarget(card.getByRole('button',{name:/View details for/}).last(),'Details');
    } finally {await page.close();}
  });
}

for (const engine of ['WebKit','Chromium']) {
  test(`${engine}: 480×480 remains a four-blind desk panel`, async () => {
    const page = await openDashboard(engine==='WebKit'?ios:android,'iPhone SE',480,480);
    try {
      assert.equal(await page.locator('html').getAttribute('data-display-mode'),'panel');
      assert.equal(await page.locator('.mobile-tabs').count(),0);
      await assertFitsHorizontally(page);
      const cards = await page.locator('[data-device-card]').evaluateAll(nodes=>nodes.map(node=>{
        const {top,left,bottom}=node.getBoundingClientRect();
        return {top,left,bottom};
      }));
      assert.equal(cards.length,4);
      assert.equal(new Set(cards.map(card=>card.top)).size,2);
      assert.equal(new Set(cards.map(card=>card.left)).size,2);
      assert.ok(cards.every(card=>card.bottom<=480));
      const controls=await page.locator('[data-device-card] .controls button,.all-blinds-actions button').all();
      assert.equal(controls.length,14);
      for (const control of controls) await hitTarget(control,'desk-panel movement control');
    } finally {await page.close();}
  });
}
