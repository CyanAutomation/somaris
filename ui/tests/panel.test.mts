import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {chromium, webkit, type Browser, type Page} from 'playwright';
import {
  renderBatchControls,
  renderBlindActions,
  renderBlindCard,
  renderChoiceField,
  renderDeviceList,
  renderPanelNotice,
  renderTopbarActions,
  renderPanelNavigation,
  renderMobileTabs,
  renderLinkButton,
  renderRoomSection,
  renderRoomCollection,
  renderSnackbarRegion,
} from '../components.mjs';
import {renderClock} from '../clock.mjs';
import {renderRoomsPage} from '../rooms-page.mjs';

const styles = [
  'style.css',
  'components.css',
  'panel.css',
].map(file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')).join('\n');

let browser: Browser;
let webkitBrowser: Browser|undefined;
const webkitAvailable=existsSync(webkit.executablePath());

before(async () => {
  browser = await chromium.launch({
    headless:true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? {executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}
      : {}),
  });
  if(webkitAvailable)webkitBrowser=await webkit.launch();
});

after(async () => {
  await Promise.all([browser?.close(),webkitBrowser?.close()]);
});

function panelMarkup({longLabels = false, notices = false}: {longLabels?: boolean; notices?: boolean} = {}): string {
  const cards = Array.from({length:4}, (_, index) => {
    const id = `blind-${index + 1}`;
    const label = longLabels ? `Bedroom window with long label ${index + 1}` : `Bedroom ${index + 1}`;
    const controls = renderBlindActions({deviceId:id, blindLabel:label, panelMode:true});
    return renderBlindCard({
      id,
      label,
      availabilityLabel:'Observed recently',
      availabilityStatus:'ready',
      positionPercent:50,
      movementStatus:'at_target',
      controlsMarkup:controls,
      messageMarkup:notices ? renderPanelNotice({
        label:'Movement paused',
        details:['Repeated Bluetooth connection failures. Open and Close are paused until the cooldown ends; Stop remains available.'],
        tone:'warn',
      }) : '',
      panelMode:true,
    });
  }).join('');
  const toolbar = renderBatchControls({blindCount:4, eligibleCount:4, panelMode:true});
  const devices = renderDeviceList({count:4, panelMode:true, cardsMarkup:cards, toolbarMarkup:toolbar});
  const topbar = renderTopbarActions({blindCount:4, panelMode:true, demoMode:true});
  const panelNavigation = renderPanelNavigation('home',{demoMode:true,themePreference:'auto'});
  const clock = renderClock(new Date(2026, 10, 19, 17, 42));

  return `<!doctype html><html lang="en" data-display-mode="panel"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style></head><body><div class="app-shell"><header class="topbar"><div class="topbar-brand"><a class="brand" href="#home">somaris.</a></div><div id="primary-navigation-slot">${panelNavigation}</div><div id="header-clock-slot" class="topbar-clock">${clock}</div><div class="top-actions">${topbar}</div></header><main id="app"><section class="demo-banner"><span>Explore a simulated smart home.</span><button class="icon-button">Reset</button></section>${devices}</main></div></body></html>`;
}

async function openPanel(width: number, height: number, options: {longLabels?: boolean; notices?: boolean} = {}, targetBrowser:Browser=browser): Promise<Page> {
  const page = await targetBrowser.newPage({viewport:{width, height}});
  await page.setContent(panelMarkup(options));
  return page;
}

async function openMobile(width: number): Promise<Page> {
  const page = await browser.newPage({viewport:{width, height:844}});
  const controls = renderBlindActions({deviceId:'mobile-blind', blindLabel:'Living Room Main Window', supportsPosition:true});
  const card = renderBlindCard({
    id:'mobile-blind',
    label:'Living Room Main Window',
    availabilityLabel:'Online',
    availabilityStatus:'ready',
    positionPercent:50,
    movementStatus:'at_target',
    controlsMarkup:controls,
    mobileMode:true,
  });
  const chooser = renderChoiceField({
    id:'mobile-blind-select',label:'Choose a blind',name:'blind',selectedValue:'mobile-blind',
    options:[{value:'mobile-blind',label:'Living Room · Main Window'},{value:'blind-2',label:'Bedroom Left'}],
    dataAttribute:'data-mobile-blind-picker',
  });
  const batch = renderBatchControls({blindCount:2,eligibleCount:2,mobileMode:true});
  const focusView=`<div class="mobile-focus-view">${chooser}${batch}${card}</div>`;
  const devices = renderDeviceList({count:2,mobileMode:true,groupsMarkup:focusView});
  const toolbar = renderTopbarActions({blindCount:2,mobileMode:true,demoMode:true});
  const clock = renderClock(new Date(2026, 10, 19, 17, 42));
  await page.setContent(`<!doctype html><html lang="en" data-display-mode="mobile" data-mobile-screen="focus"><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><style>${styles}</style></head><body><div class="app-shell"><header class="topbar"><div class="topbar-brand"><a class="brand" href="#home"><span class="brand-mark"><i></i><i></i><i></i></span><span>somaris<span class="brand-dot">.</span></span></a></div><div id="header-clock-slot" class="topbar-clock">${clock}</div><div class="top-actions">${toolbar}</div></header><div id="snackbar-root">${renderSnackbarRegion([{message:'Command acknowledged. Waiting for position feedback…',tone:'info'}])}</div><main id="app">${devices}${renderMobileTabs('home')}</main></div></body></html>`);
  return page;
}

test('panel view lays out blind cards in two columns at 480px with usable controls', async () => {
  // Contract: UI-PANEL-01 in docs/test-contracts.md.
  const page = await openPanel(480, 640);
  try {
    const layout = await page.locator('.device-list--panel .grid').evaluate(grid => {
      const cards = [...grid.children].map(card => {
        const rect = card.getBoundingClientRect();
        return {left:rect.left, width:rect.width};
      });
      const buttons = [...document.querySelectorAll('.card--panel .controls button')]
        .map(button => button.getBoundingClientRect().height);
      const batchButtons = [...document.querySelectorAll('.all-blinds-actions button')]
        .map(button => button.getBoundingClientRect().height);
      return {cards, buttons, batchButtons, scrollWidth:document.documentElement.scrollWidth};
    });

    assert.equal(layout.cards.length, 4);
    assert.equal(layout.cards[0].left, layout.cards[2].left);
    assert.equal(layout.cards[1].left, layout.cards[3].left);
    assert.ok(layout.cards[0].left < layout.cards[1].left);
    assert.ok(layout.cards.every(card => card.width > 0));
    assert.ok(layout.buttons.every(height => height >= 44));
    assert.ok(layout.batchButtons.every(height => height >= 44));
    assert.ok(layout.scrollWidth <= 480);
  } finally {
    await page.close();
  }
});

test('desktop room sections keep each heading with its own blind grid', async () => {
  // Contract: UI-ROOM-01 in docs/test-contracts.md.
  const card = (id:string,label:string) => renderBlindCard({
    id,label,availabilityLabel:'Online',availabilityStatus:'ready',positionPercent:50,
    movementStatus:'at_target',controlsMarkup:renderBlindActions({deviceId:id,blindLabel:label}),
  });
  const collection = renderRoomCollection({
    groupsMarkup:renderRoomSection({room:'Bedroom',cardsMarkup:card('bedroom','Bedroom blind')})
      +renderRoomSection({room:'Living Room',cardsMarkup:card('left','Left blind')+card('right','Right blind')}),
  });
  const page = await browser.newPage({viewport:{width:1160,height:900}});
  try {
    await page.setContent(`<!doctype html><html><head><style>${styles}</style></head><body><div class="app-shell">${collection}</div></body></html>`);
    const layout = await page.evaluate(() => {
      const groups=[...document.querySelectorAll<HTMLElement>('.room-group')];
      const grids=groups.map(group=>group.querySelector<HTMLElement>('.room-group__grid')!);
      const cards=grids.map(grid=>[...grid.querySelectorAll<HTMLElement>('.card')].map(card=>card.getBoundingClientRect()));
      const headings=groups.map(group=>group.querySelector<HTMLElement>('.room-heading')!.getBoundingClientRect());
      return {
        roomCount:groups.length,
        roomNames:groups.map(group=>group.dataset.roomGroup),
        cardCounts:cards.map(roomCards=>roomCards.length),
        headingBottoms:headings.map(heading=>heading.bottom),
        firstCardTops:cards.map(roomCards=>roomCards[0]?.top),
        secondRoomCardLefts:cards[1]?.map(card=>card.left),
        gridWidths:grids.map(grid=>grid.getBoundingClientRect().width),
      };
    });
    assert.equal(layout.roomCount,2);
    assert.deepEqual(layout.roomNames,['Bedroom','Living Room']);
    assert.deepEqual(layout.cardCounts,[1,2]);
    assert.ok(layout.firstCardTops.every((top,index)=>top!>=layout.headingBottoms[index]!));
    assert.ok(layout.secondRoomCardLefts?.[1]!>layout.secondRoomCardLefts?.[0]!);
    assert.ok(layout.gridWidths.every(width=>width>0));
  } finally {
    await page.close();
  }
});

test('blind position text stays clear of the interactive graphic in narrow cards',async()=>{
  const card=renderBlindCard({
    id:'narrow-blind',label:'Main Window',room:'Living Room',showRoom:true,
    availabilityLabel:'Online',availabilityStatus:'ready',positionPercent:75,
    movementStatus:'at_target',supportsPosition:true,controlsMarkup:renderBlindActions({deviceId:'narrow-blind',blindLabel:'Main Window',supportsPosition:true}),
  });
  const page=await browser.newPage({viewport:{width:990,height:865}});
  try{
    await page.setContent(`<!doctype html><html><head><style>${styles}</style></head><body><div style="width:302px">${card}</div></body></html>`);
    const geometry=await page.evaluate(()=>{
      const status=document.querySelector('.blind-state')!.getBoundingClientRect();
      const graphic=document.querySelector('.blind-art-wrap')!.getBoundingClientRect();
      const label=document.querySelector('.blind-state__label')!.getBoundingClientRect();
      return {status:{left:status.left,right:status.right,top:status.top,bottom:status.bottom},graphic:{left:graphic.left,right:graphic.right,top:graphic.top,bottom:graphic.bottom},label:{right:label.right,bottom:label.bottom}};
    });
    const overlaps=geometry.status.left<geometry.graphic.right&&geometry.graphic.left<geometry.status.right&&geometry.status.top<geometry.graphic.bottom&&geometry.graphic.top<geometry.status.bottom;
    assert.equal(overlaps,false);
    assert.ok(geometry.label.bottom<=geometry.graphic.top||geometry.label.right<=geometry.graphic.left);
  }finally{
    await page.close();
  }
});

test('room management page stacks its actions below the room heading and keeps 44px targets on mobile', async () => {
  const rooms = renderRoomsPage({
    rooms:[{name:'Living Room',blind_count:2}],
    editingRoomName:null,
    confirmingRoomRemoval:null,
  });
  const page = await browser.newPage({viewport:{width:390,height:800}});
  try {
    await page.setContent(`<!doctype html><html><head><style>${styles}</style></head><body><main class="app-shell">${rooms}</main></body></html>`);
    const layout = await page.evaluate(() => {
      const heading = document.querySelector('.room-management-card__summary')!.getBoundingClientRect();
      const actions = document.querySelector('.room-management-card__actions')!.getBoundingClientRect();
      const buttons = [...document.querySelectorAll('.room-management-card__actions button')].map(button => button.getBoundingClientRect());
      return {
        headingBottom:heading.bottom,
        actionsTop:actions.top,
        buttonSizes:buttons.map(button => [button.width,button.height]),
      };
    });
    assert.ok(layout.actionsTop >= layout.headingBottom);
    assert.ok(layout.buttonSizes.every(([width,height]) => width >= 44 && height >= 44));

    const editor = renderRoomsPage({
      rooms:[{name:'Living Room',blind_count:2}],
      editingRoomName:'Living Room',
      confirmingRoomRemoval:null,
    });
    await page.setContent(`<!doctype html><html><head><style>${styles}</style></head><body><main class="app-shell">${editor}</main></body></html>`);
    const editorLayout = await page.evaluate(() => {
      const input = document.querySelector('.room-management-card__editor input')!.getBoundingClientRect();
      const buttons = [...document.querySelectorAll('.room-management-card__editor-actions button')].map(button => button.getBoundingClientRect());
      return {inputSize:[input.width,input.height],buttonSizes:buttons.map(button => [button.width,button.height])};
    });
    assert.ok(editorLayout.inputSize[0] >= 44 && editorLayout.inputSize[1] >= 44);
    assert.ok(editorLayout.buttonSizes.every(([width,height]) => width >= 44 && height >= 44));
  } finally {
    await page.close();
  }
});

test('manage-rooms entry stays reachable beside the blind count on narrow screens', async () => {
  const list = renderDeviceList({
    count:4,
    headingActionsMarkup:renderLinkButton({label:'Manage rooms',href:'#rooms',variant:'secondary'}),
  });
  const page = await browser.newPage({viewport:{width:360,height:800}});
  try {
    await page.setContent(`<!doctype html><html><head><style>${styles}</style></head><body><main class="app-shell">${list}</main></body></html>`);
    const layout = await page.evaluate(() => {
      const title = document.querySelector('.device-list-heading h2')!.getBoundingClientRect();
      const meta = document.querySelector('.device-list-heading__meta')!.getBoundingClientRect();
      const link = document.querySelector('.device-list-heading__actions a')!.getBoundingClientRect();
      return {
        titleRight:title.right,
        metaLeft:meta.left,
        linkSize:[link.width,link.height],
        documentWidth:document.documentElement.scrollWidth,
        viewportWidth:window.innerWidth,
      };
    });
    assert.ok(layout.metaLeft >= layout.titleRight);
    assert.ok(layout.linkSize[0] >= 44 && layout.linkSize[1] >= 44);
    assert.ok(layout.documentWidth <= layout.viewportWidth);
  } finally {
    await page.close();
  }
});

for(const engine of ['Chromium','WebKit'] as const)test(`${engine}: square desk panel keeps all blind cards and controls visible at 480px`, {skip:engine==='WebKit'&&!webkitAvailable?'WebKit browser binary is unavailable in this environment.':false}, async () => {
  // Contract: UI-PANEL-04 in docs/test-contracts.md.
  const page = await openPanel(480, 480, {}, engine==='WebKit'?webkitBrowser!:browser);
  try {
    const menuToggle=page.getByRole('button',{name:'Open navigation menu'});
    await menuToggle.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('link',{name:'Settings'}).waitFor({state:'visible'});
    const layout = await page.evaluate(() => {
      const app = document.querySelector('#app')!;
      const appRect = app.getBoundingClientRect();
      const topbarRect = document.querySelector('.topbar')!.getBoundingClientRect();
      const menu=document.querySelector('.panel-menu')!;
      const menuRect=menu.getBoundingClientRect();
      const cards = [...document.querySelectorAll('.device-list--panel .grid > article')]
        .map(card => {
          const rect = card.getBoundingClientRect();
          return {top:rect.top, bottom:rect.bottom};
        });
      const controls = [...document.querySelectorAll('.card--panel .controls button, .all-blinds-actions button')]
        .map(button => {
          const rect = button.getBoundingClientRect();
          return {left:rect.left, right:rect.right, top:rect.top, bottom:rect.bottom, width:rect.width, height:rect.height};
        });
      const topbarControls = [...document.querySelectorAll('.top-actions button, .top-actions select[data-theme-preference]')].filter(control => control.getClientRects().length > 0)
        .map(control => {
          const rect = control.getBoundingClientRect();
          return {left:rect.left, right:rect.right, top:rect.top, bottom:rect.bottom, width:rect.width, height:rect.height};
        });
      const menuControls=[...menu.querySelectorAll('a,button,select')].map(control=>{
        const rect=control.getBoundingClientRect();
        return {left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom,width:rect.width,height:rect.height};
      });
      return {
        appTop:appRect.top,
        appBottom:appRect.bottom,
        topbarTop:topbarRect.top,
        topbarBottom:topbarRect.bottom,
        topbarLeft:topbarRect.left,
        topbarRight:topbarRect.right,
        appCanScroll:app.scrollHeight > app.clientHeight,
        cards,
        controls,
        topbarControls,
        menuBounds:{left:menuRect.left,right:menuRect.right,top:menuRect.top,bottom:menuRect.bottom},
        menuControls,
        demoBannerHeight:document.querySelector('.demo-banner')!.getBoundingClientRect().height,
        demoResetLabel:document.querySelector('.panel-menu [data-action="demo-reset"]')?.getAttribute('title'),
        documentCanScroll:document.documentElement.scrollHeight > window.innerHeight,
      };
    });

    assert.equal(layout.cards.length, 4);
    assert.ok(layout.cards.every(card => card.top >= layout.appTop && card.bottom <= layout.appBottom));
    assert.ok(layout.controls.every(control => control.top >= layout.appTop && control.bottom <= layout.appBottom));
    assert.ok(layout.controls.every(control => control.width >= 44 && control.height >= 44));
    assert.equal(layout.topbarControls.length, 0);
    assert.equal(layout.demoBannerHeight, 0);
    assert.equal(layout.demoResetLabel,'Reset demo');
    assert.ok(layout.menuBounds.left>=0&&layout.menuBounds.right<=480&&layout.menuBounds.top>=0&&layout.menuBounds.bottom<=480);
    assert.ok(layout.menuControls.length>=6);
    assert.ok(layout.menuControls.every(control=>control.width>=44&&control.height>=44));
    assert.ok(layout.menuControls.every(control=>control.left>=layout.menuBounds.left&&control.right<=layout.menuBounds.right));
    assert.equal(await page.getByRole('link',{name:'Settings'}).count(),1);
    assert.equal(await page.getByRole('button',{name:'Refresh status'}).count(),1);
    assert.equal(await page.getByRole('button',{name:'Reset demo'}).count(),1);
    assert.equal(await page.getByRole('combobox',{name:'Theme'}).count(),0);
    assert.equal(await page.getByRole('button',{name:'Add a blind'}).count(),0);
    assert.equal(layout.appCanScroll, false);
    assert.equal(layout.documentCanScroll, false);
  } finally {
    await page.close();
  }
});

test('square desk panel contains long labels and compact notices without hiding detail from assistive technology', async () => {
  // Contract: UI-PANEL-04 in docs/test-contracts.md.
  const page = await openPanel(480, 480, {longLabels:true, notices:true});
  try {
    const layout = await page.evaluate(() => {
      const app = document.querySelector('#app')!;
      const appRect = app.getBoundingClientRect();
      const cards = [...document.querySelectorAll('.device-list--panel .grid > article')]
        .map(card => {
          const rect = card.getBoundingClientRect();
          return {top:rect.top, bottom:rect.bottom};
        });
      const labels = [...document.querySelectorAll('.card-title')]
        .map(label => ({client:label.clientWidth, scroll:label.scrollWidth}));
      const notices = [...document.querySelectorAll('.panel-notice')]
        .map(notice => ({
          label:notice.querySelector('.panel-notice__label')?.textContent,
          description:notice.getAttribute('aria-label'),
          title:notice.getAttribute('title'),
          bottom:notice.getBoundingClientRect().bottom,
        }));
      return {
        appTop:appRect.top,
        appBottom:appRect.bottom,
        appCanScroll:app.scrollHeight > app.clientHeight,
        cards,
        labels,
        notices,
      };
    });

    assert.ok(layout.cards.every(card => card.top >= layout.appTop && card.bottom <= layout.appBottom));
    assert.equal(layout.appCanScroll, false);
    assert.ok(layout.labels.every(label => label.scroll > label.client));
    assert.equal(layout.notices.length, 4);
    assert.ok(layout.notices.every(notice => notice.label === 'Movement paused'));
    assert.ok(layout.notices.every(notice => notice.description?.includes('Stop remains available')));
    assert.ok(layout.notices.every(notice => notice.title === notice.description));
    assert.ok(layout.notices.every(notice => notice.bottom <= layout.appBottom));
  } finally {
    await page.close();
  }
});

test('panel view keeps its top bar fixed while blind cards scroll inside the viewport', async () => {
  // Contract: UI-PANEL-02 in docs/test-contracts.md.
  const page = await openPanel(480, 360);
  try {
    const layout = await page.evaluate(() => {
      const topbar = document.querySelector('.topbar')!.getBoundingClientRect();
      const app = document.querySelector('#app')!;
      const shell = document.querySelector('.app-shell')!.getBoundingClientRect();
      const topbarTopBeforeScroll = topbar.top;
      app.scrollTop = 200;
      return {
        topbarTopBeforeScroll,
        topbarTopAfterScroll:document.querySelector('.topbar')!.getBoundingClientRect().top,
        appScrollTop:app.scrollTop,
        appCanScroll:app.scrollHeight > app.clientHeight,
        shellHeight:shell.height,
        viewportHeight:window.innerHeight,
        bodyCanScroll:document.documentElement.scrollHeight > window.innerHeight,
      };
    });

    assert.equal(layout.topbarTopAfterScroll, layout.topbarTopBeforeScroll);
    assert.ok(layout.appScrollTop > 0);
    assert.ok(layout.appCanScroll);
    assert.equal(layout.shellHeight, layout.viewportHeight);
    assert.equal(layout.bodyCanScroll, false);
  } finally {
    await page.close();
  }
});

test('narrow panel view stacks blind cards and batch controls without horizontal overflow', async () => {
  // Contract: UI-PANEL-03 in docs/test-contracts.md.
  const page = await openPanel(359, 640);
  try {
    await page.getByRole('button',{name:'Open navigation menu'}).click();
    await page.getByRole('link',{name:'Settings'}).waitFor({state:'visible'});
    const layout = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.device-list--panel .grid > article')]
        .map(card => card.getBoundingClientRect());
      const controls = document.querySelector('.all-blinds-controls')!.getBoundingClientRect();
      const controlsGrid = document.querySelector('.all-blinds-controls')!;
      const copy = document.querySelector('.all-blinds-copy')!.getBoundingClientRect();
      const actions = document.querySelector('.all-blinds-actions')!;
      const actionsRect = actions.getBoundingClientRect();
      const panelButtons = [...document.querySelectorAll('.card--panel .controls button')]
        .map(button => button.getBoundingClientRect().height);
      const actionButtons = [...actions.querySelectorAll('button')]
        .map(button => button.getBoundingClientRect().height);
      return {
        cards,
        controlsWidth:controls.width,
        copyBottom:copy.bottom,
        actionsTop:actionsRect.top,
        controlsColumns:getComputedStyle(controlsGrid).gridTemplateColumns.split(' ').length,
        actionsColumns:getComputedStyle(actions).gridTemplateColumns.split(' ').length,
        panelButtons,
        actionButtons,
        scrollWidth:document.documentElement.scrollWidth,
        topbarRight:document.querySelector('.topbar')!.getBoundingClientRect().right,
        resetLabel:document.querySelector('.panel-menu [data-action="demo-reset"]')?.getAttribute('title'),
        menuBounds:(()=>{const rect=document.querySelector('.panel-menu')!.getBoundingClientRect();return {left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom};})(),
      };
    });

    assert.equal(layout.cards.length, 4);
    assert.ok(layout.cards.every((card, index) => index === 0 || card.top > layout.cards[index - 1].top));
    assert.ok(layout.controlsWidth > 0);
    assert.ok(layout.copyBottom <= layout.actionsTop);
    assert.equal(layout.controlsColumns, 1);
    assert.equal(layout.actionsColumns, 2);
    assert.ok(layout.panelButtons.every(height => height >= 44));
    assert.ok(layout.actionButtons.every(height => height >= 44));
    assert.ok(layout.scrollWidth <= 359);
    assert.ok(layout.topbarRight <= 359);
    assert.equal(layout.resetLabel,'Reset demo');
    assert.ok(layout.menuBounds.left>=0&&layout.menuBounds.right<=359&&layout.menuBounds.top>=0&&layout.menuBounds.bottom<=640);
    assert.equal(await page.getByRole('link',{name:'Settings'}).count(),1);
    assert.equal(await page.getByRole('button',{name:'Refresh status'}).count(),1);
    assert.equal(await page.getByRole('combobox',{name:'Theme'}).count(),0);
  } finally {
    await page.close();
  }
});

test('mobile blind dashboard fits one viewport without scrolling or covering controls', async () => {
  // Contract: UI-MOBILE-01 in docs/test-contracts.md.
  for (const width of [360, 390]) {
    const page = await openMobile(width);
    try {
      const layout = await page.evaluate(() => {
        const shell = document.querySelector('.app-shell')!;
        const shellRect = shell.getBoundingClientRect();
        const shellStyle = getComputedStyle(shell);
        const clock = document.querySelector('.header-clock')!.getBoundingClientRect();
        const actions = document.querySelector('.top-actions')!.getBoundingClientRect();
        const actionRect=document.querySelector('.top-actions')!.getBoundingClientRect();
        return {
          viewport:innerWidth,
          document:document.documentElement.scrollWidth,
          topbarRight:document.querySelector('.topbar')!.getBoundingClientRect().right,
          clockLeft:clock.left,
          clockRight:clock.right,
          clockTop:clock.top,
          clockBottom:clock.bottom,
          clockWidth:clock.width,
          actionsLeft:actions.left,
          actionsTop:actionRect.top,
          actionsBottom:actionRect.bottom,
          actionsRight:actionRect.right,
          shellContentRight:shellRect.right - parseFloat(shellStyle.paddingRight),
          app:(()=>{const r=document.querySelector('#app')!.getBoundingClientRect();return {top:r.top,bottom:r.bottom,height:r.height};})(),
          card:(()=>{const r=document.querySelector('[data-device-card]')!.getBoundingClientRect();return {top:r.top,bottom:r.bottom};})(),
          snackbar:(()=>{const r=document.querySelector('.snackbar')!.getBoundingClientRect();return {top:r.top,bottom:r.bottom};})(),
          bodyScrollHeight:document.documentElement.scrollHeight,
          appScrollHeight:document.querySelector('#app')!.scrollHeight,
          presetsWidth:document.querySelector('.position-presets')!.getBoundingClientRect().width,
          cardWidth:document.querySelector('[data-device-card]')!.getBoundingClientRect().width,
          focusCardCount:document.querySelectorAll('.mobile-focus-view [data-device-card]').length,
          demoResetLabel:document.querySelector('.top-actions [data-action="demo-reset"]')?.getAttribute('aria-label'),
          tabs:[...document.querySelectorAll<HTMLElement>('.mobile-tab')].map(tab=>({label:tab.textContent?.trim(),height:tab.getBoundingClientRect().height})),
        };
      });
      assert.ok(layout.document <= layout.viewport);
      assert.ok(layout.bodyScrollHeight<=844);
      assert.ok(layout.appScrollHeight<=layout.app.height+1);
      assert.equal(layout.focusCardCount,1);
      assert.ok(layout.card.top>=layout.app.top && layout.card.bottom<=layout.app.bottom);
      assert.ok(layout.snackbar.bottom<=layout.app.top || layout.snackbar.top>=layout.card.bottom);
      assert.equal(layout.demoResetLabel,'Reset demo');
      assert.ok(layout.topbarRight <= layout.viewport);
      assert.ok(layout.clockWidth > 0, `${width}px header clock should be visible`);
      const clockAndActionsDisjoint=layout.clockBottom<=layout.actionsTop||layout.clockTop>=layout.actionsBottom||layout.clockRight<=layout.actionsLeft;
      assert.ok(clockAndActionsDisjoint, `${width}px header clock overlaps topbar actions`);
      assert.ok(layout.actionsRight <= layout.shellContentRight, `${width}px topbar actions end at ${layout.actionsRight}px, beyond shell content at ${layout.shellContentRight}px`);
      assert.ok(layout.presetsWidth > layout.cardWidth / 2);
      assert.deepEqual(layout.tabs.map(tab=>tab.label),['Blinds','Activity','Rooms','Settings']);
      assert.ok(layout.tabs.every(tab=>tab.height>=44),`${width}px mobile navigation targets should be at least 44px high`);
    } finally {
      await page.close();
    }
  }
});
