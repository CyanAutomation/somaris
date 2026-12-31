import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {readFileSync} from 'node:fs';
import {renderEvidenceTimeline,renderDiagnosticDisclosure} from '../primitives.mjs';
import type {PortableConfigPreview,SettingsSnapshot} from '../types.mjs';
import {
  blindState,
  movementStatusFromPositions,
  renderBlindActions,
  renderBlindCard,
  renderCalibrationControls,
  renderBlindStatus,
  renderSimulatorPosition,
  renderPositionReadout,
  renderPanelNotice,
  renderMotorSpeedControl,
  renderBadge,
  renderStatusIndicator,
  renderDeviceCardHeader,
  renderButton,
  renderTextField,
  renderPasswordField,
  renderIconButton,
  renderLinkButton,
  renderIconLinkButton,
  renderAddBlindButton,
  renderRoomPicker,
  renderRoomGroup,
  renderRoomCollection,
  renderRoomSection,
  renderThemePreferenceControl,
  renderDemoBanner,
  renderDesktopTabs,
  renderPanelNavigation,
  renderPanelRefreshControl,
  blindLabelWithoutRoom,
  renderPositionPreset,
  renderServiceSummary,
  renderConfirmationPanel,
  renderEmptyState,
  renderAddDeviceEmptyState,
  renderLanEnrollmentForm,
  syncLanComponentField,
  renderHomeContent,
  renderDisclosure,
  renderDeviceList,
  renderPageHeader,
  renderBackButton,
  renderEnrollmentConfirmation,
  renderRoomManagementCard,
  renderRoomIconPicker,
  renderNumberField,
  renderMobileTabs,
  renderBatchControls,
  renderRoomBatchControls,
  renderBatchScopeConfirmation,
  renderBatchFeedback,
  renderSnackbar,
  renderSnackbarRegion,
  renderTopbarActions,
  renderHomeSupportingSections,
  renderInfoGrid,
  renderBatteryReading,
  renderRelativeTime,
  renderActivitySection,
  renderServiceHealthSummary,
  renderChoiceField,
  renderFileField,
  renderUrlField,
  renderInlineNotice,
  renderPortableConfigPreview,
  renderPortableConfigImport,
} from '../components.mjs';

function parseMarkup(markup: string) {
  return parseHTML(`<!doctype html><html><body><main id="fixture">${markup}</main></body></html>`)
    .document.querySelector('#fixture')!;
}

test('Somaris keeps the original orange stacked-bar brand glyph', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const styles = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  const mark = html.match(/<span class="brand-mark"[^>]*>[\s\S]*?<\/span>/)?.[0] || '';

  assert.equal((mark.match(/<i><\/i>/g) || []).length, 3);
  assert.doesNotMatch(mark, /cord/);
  const brand = html.match(/<div class="topbar-brand">([\s\S]*?)<\/div>/)?.[1] || '';
  assert.doesNotMatch(brand, /header-clock-slot/);
  assert.match(html, /<div id="header-clock-slot" class="topbar-clock"><\/div>/);
  assert.match(styles, /\.brand-mark\{width:32px;height:32px;background:var\(--color-accent\);border-radius:10px;/);
  assert.match(styles, /\.brand-mark i\{height:3px;border-radius:3px;background:var\(--token-brand-ink\)\}/);
});

test('blind state prioritizes reported movement and otherwise describes current position', () => {
  assert.deepEqual(blindState(100, 'opening'), {label:'Opening…', percentOpen:0});
  assert.deepEqual(blindState(0, 'closing'), {label:'Closing…', percentOpen:100});
  assert.deepEqual(blindState(0, 'at_target'), {label:'Open', percentOpen:100});
  assert.deepEqual(blindState(100, 'at_target'), {label:'Closed', percentOpen:0});
  assert.deepEqual(blindState(42, 'at_target'), {label:'Partially open', percentOpen:58});
  assert.deepEqual(blindState(null, 'unavailable'), {label:'Position unavailable', percentOpen:null});
  assert.deepEqual(blindState(101, 'at_target'), {label:'Position unavailable', percentOpen:null});
});

test('movement direction follows the unchanged current and target closed percentages', () => {
  assert.equal(movementStatusFromPositions(20, 80), 'closing');
  assert.equal(movementStatusFromPositions(80, 20), 'opening');
  assert.equal(movementStatusFromPositions(40, 40), 'at_target');
  assert.equal(movementStatusFromPositions(null, 40), 'unavailable');
});

test('simulator position keeps observed telemetry separate from synthetic motor state',()=>{
 const markup=renderSimulatorPosition({
  id:'sim<&',advertised_name:'Test simulator',current_closed_percent:40,target_closed_percent:60,
  motor_current_closed_percent:38,motor_target_closed_percent:50,motor_stalled:true,
 });
 assert.match(markup,/Observed telemetry: 40% current, 60% target/);
 assert.match(markup,/Synthetic motor: 38% current, 50% target \(stalled\)/);
 assert.match(markup,/Simulator ID sim&lt;&amp;/);

 const defaults=renderSimulatorPosition({
  id:'sim-defaults',advertised_name:'Default simulator',motor_current_closed_percent:0,motor_target_closed_percent:0,
 });
 assert.match(defaults,/Observed telemetry: 100% current, 100% target/);
 assert.match(defaults,/Synthetic motor: 0% current, 0% target/);
});

test('blind status renders the state and percentage-open progress', () => {
  const markup = renderBlindStatus({positionPercent:42, movementStatus:'at_target'});
  assert.match(markup, /blind-state__label">Partially open/);
  assert.match(markup, /blind-state__percent">58% open/);
  assert.ok(markup.indexOf('Partially open') < markup.indexOf('58% open'));
  assert.match(renderBlindStatus({positionPercent:40,movementStatus:'opening'}),/Opening… 60%/);
  assert.match(renderBlindStatus({positionPercent:40,movementStatus:'opening'}),/role="progressbar"[^>]*aria-valuenow="60"/);
  assert.doesNotMatch(renderBlindStatus({positionPercent:null, movementStatus:'unavailable'}), /% closed/);
  assert.match(renderBlindStatus({positionPercent:50,movementStatus:'stop_queued'}), /Stop queued/);
  assert.match(renderBlindStatus({positionPercent:50,movementStatus:'stopping'}), /Stopping/);
});

test('stale position stays visibly labelled as a last report with its observation age',()=>{
 const now=Date.parse('2026-12-23T12:00:00Z');
 const stale=parseMarkup(renderBlindStatus({positionPercent:25,movementStatus:'at_target',positionFreshness:'stale',positionObservedAt:'2026-12-23T11:52:00Z',now}));
 assert.match(stale.querySelector('.blind-state__label')?.textContent||'',/Last reported · Partially open/);
 assert.equal(stale.querySelector('.blind-state__percent')?.textContent,'75% open');
 assert.match(stale.querySelector('.blind-state__freshness')?.textContent||'',/8 min ago/);
 const staleMotion=parseMarkup(renderBlindStatus({positionPercent:25,movementStatus:'opening',positionFreshness:'stale',positionObservedAt:'2026-12-23T11:52:00Z',now}));
 assert.match(staleMotion.querySelector('.blind-state__label')?.textContent||'',/Last reported · Opening/);
 assert.equal(staleMotion.querySelector('[role="progressbar"]'),null);
 const unknownTime=parseMarkup(renderBlindStatus({positionPercent:25,movementStatus:'at_target',positionFreshness:'unknown'}));
 assert.match(unknownTime.querySelector('.blind-state__freshness')?.textContent||'',/Observation time unavailable/);
 const fresh=renderBlindStatus({positionPercent:25,movementStatus:'at_target',positionFreshness:'fresh'});
 assert.doesNotMatch(fresh,/Last reported/);
});

test('position readout pairs the last reported and target percentages during movement',()=>{
 const root=parseMarkup(renderPositionReadout({currentClosedPercent:25,targetClosedPercent:60}));
 assert.deepEqual([...root.querySelectorAll('.position-readout__value')].map(value=>value.textContent),['75% open','40% open']);
 assert.deepEqual([...root.querySelectorAll('.position-readout__label')].map(value=>value.textContent),['Last reported','Target']);
 assert.equal(renderPositionReadout({currentClosedPercent:50,targetClosedPercent:50}),'');
});

test('shared empty states explain demo enrollment and reuse icon actions', () => {
  const empty = parseMarkup(renderEmptyState({
    title:'No blinds yet', description:'Add a nearby blind.', icon:'home',
    actionMarkup:renderIconButton({label:'Add a blind', action:'add', icon:'add'}),
  }));
  assert.equal(empty.querySelector('.empty h3')?.textContent, 'No blinds yet');
  assert.equal(empty.querySelector('.empty p')?.textContent, 'Add a nearby blind.');
  assert.equal(empty.querySelector('[data-action="add"]')?.getAttribute('aria-label'), 'Add a blind');

  const demo = parseMarkup(renderAddDeviceEmptyState({demoMode:true, adapterAvailable:false}));
  assert.match(demo.textContent || '', /four simulated blinds/i);
  assert.match(demo.textContent || '', /adding bluetooth devices is unavailable/i);
  assert.equal(demo.querySelector('[data-action="refresh"]'), null);
  assert.doesNotMatch(demo.textContent || '', /bluetooth adapter is unavailable/i);

  const normal = parseMarkup(renderAddDeviceEmptyState({demoMode:false, adapterAvailable:false}));
  assert.match(normal.textContent || '', /bluetooth adapter is unavailable/i);
  assert.equal(normal.querySelector('[data-action="refresh"]')?.getAttribute('aria-label'), 'Refresh devices');
});

test('reusable LAN enrollment form updates component bounds and guidance by driver',()=>{
 const form=parseMarkup(renderLanEnrollmentForm({
  drivers:[
   {id:'shelly_cover',label:'Shelly 2 Cover profile',componentHint:'Use the Cover component ID.',maxComponentId:null},
   {id:'shelly_rgbw_pm_light',label:'Shelly RGBW PM light profile',componentHint:'Use a Light output from 0 to 3.',maxComponentId:3},
  ],
  rooms:['Office'],
 })).querySelector<HTMLFormElement>('[data-enroll-lan]')!;
 const driver=form.querySelector<HTMLSelectElement>('[data-lan-driver]')!;
 const component=form.querySelector<HTMLInputElement>('[data-lan-component-id]')!;
 const hint=form.querySelector<HTMLElement>('[data-lan-component-hint]')!;

 assert.equal(driver.getAttribute('name'),'driver_id');
 assert.equal(form.querySelector<HTMLInputElement>('[data-lan-base-url]')?.getAttribute('required')!==null,true);
 assert.equal(component.getAttribute('max'),null);
 driver.options[1]!.selected=true;
 syncLanComponentField(form as HTMLElement);
 assert.equal(component.getAttribute('max'),'3');
 assert.equal(hint.textContent,'Use a Light output from 0 to 3.');
 driver.options[0]!.selected=true;
 syncLanComponentField(form as HTMLElement);
 assert.equal(component.getAttribute('max'),null);
 assert.equal(hint.textContent,'Use the Cover component ID.');
 assert.match(form.textContent||'',/Office/);
});

test('home composition puts the demo guidance before the blinds and omits the duplicated hero', () => {
  const root = parseMarkup(renderHomeContent({
    deviceListMarkup:'<section id="devices"></section>',
    demoHintMarkup:'<aside id="hint"></aside>',
    supportingMarkup:'<section id="supporting"></section>',
  }));
  assert.deepEqual([...root.children].map(child => child.id), ['hint','devices','supporting']);
});

test('home keeps a dismissible enrollment summary ahead of blind controls',()=>{
 const summary=renderEnrollmentConfirmation({
  enrollmentId:'blind-1',label:'Bedroom Right',room:'Bedroom',positionOpenPercent:0,
  positionObservedAt:'2026-12-13T20:19:55.000Z',now:Date.UTC(2026,11,13,20,20,0),
 });
 const root=parseMarkup(renderHomeContent({
  enrollmentConfirmationMarkup:summary,
  deviceListMarkup:'<section id="devices"></section>',
 }));

 assert.deepEqual([...root.children].map(child=>child.id||child.className),['panel enrollment-confirmation','devices']);
 assert.equal(root.querySelector('[data-action="enrollment-confirmation-dismiss"]')?.textContent,'Dismiss');
});

test('icon-only blind actions have named controls, visible glyphs and disabled states', () => {
  const actions = renderBlindActions({deviceId:'blind-1', blindLabel:'Bedroom Left', panelMode:true, disabled:false});
  assert.match(actions, /role="group" aria-label="Bedroom Left controls"/);
  assert.match(actions, /aria-label="Open Bedroom Left"/);
  assert.match(actions, /title="Open Bedroom Left"/);
  assert.match(actions, /data-tooltip="Open Bedroom Left"/);
  assert.match(actions, /data-action="command:open:blind-1"/);
  assert.match(actions, /data-icon="open"/);
  assert.match(actions, /aria-label="Stop Bedroom Left"/);
  assert.match(actions, /aria-label="Close Bedroom Left"/);
  assert.doesNotMatch(actions, /<span class="button-label">Open<\/span>/);

  const disabled = renderBlindActions({deviceId:'blind-1', blindLabel:'Bedroom Left', panelMode:true, disabled:true});
  assert.equal((disabled.match(/ disabled/g) || []).length, 3);
});

test('movement cooldown disables Open and Close while leaving Stop available', () => {
  const controls = renderBlindActions({
    deviceId:'blind-1', blindLabel:'Bedroom Left', movementDisabled:true,disabledReason:'Movement is paused while Bluetooth cools down.',
  });
  assert.match(controls, /data-action="command:open:blind-1"[^>]*disabled/);
  assert.match(controls, /data-action="command:close:blind-1"[^>]*disabled/);
  assert.match(controls, /data-action="command:stop:blind-1"[^>]*>/);
  assert.doesNotMatch(controls, /data-action="command:stop:blind-1"[^>]*disabled/);
  const root=parseMarkup(controls);
  const open=root.querySelector('[data-action="command:open:blind-1"]');
  const reasonId=open?.getAttribute('aria-describedby');
  assert.ok(reasonId);
  assert.match(root.querySelector(`#${reasonId}`)?.textContent||'',/paused while bluetooth cools down/i);
});

test('unavailable blind controls share one accessible explanation',()=>{
 const root=parseMarkup(renderBlindActions({
  deviceId:'blind-1',blindLabel:'Bedroom Left',disabled:true,supportsPosition:true,
  disabledReason:'Somaris is disconnected. Reconnect before sending commands.',
 }));
 const reasons=[...root.querySelectorAll('.control-reason')];
 assert.equal(reasons.length,1);
 const reasonId=reasons[0].id;
 assert.ok(reasons[0].classList.contains('visually-hidden'));
 assert.match(reasons[0].textContent||'',/Somaris is disconnected/);
 assert.ok([...root.querySelectorAll('button[disabled],input[disabled]')]
  .every(control=>control.getAttribute('aria-describedby')===reasonId));
});

test('fully open or closed blinds mute the redundant action and emphasize the next action', () => {
  const open = parseMarkup(renderBlindActions({deviceId:'blind-1',blindLabel:'Hallway',currentClosedPercent:0,currentPositionFresh:true}));
  assert.equal(open.querySelector('[data-action="command:open:blind-1"]')?.hasAttribute('disabled'), true);
  assert.match(open.querySelector('[data-action="command:close:blind-1"]')?.getAttribute('class')||'', /button--primary/);
  const closed = parseMarkup(renderBlindActions({deviceId:'blind-1',blindLabel:'Hallway',currentClosedPercent:100,currentPositionFresh:true}));
  assert.equal(closed.querySelector('[data-action="command:close:blind-1"]')?.hasAttribute('disabled'), true);
  assert.match(closed.querySelector('[data-action="command:open:blind-1"]')?.getAttribute('class')||'', /button--primary/);
  const stale = parseMarkup(renderBlindActions({deviceId:'blind-1',blindLabel:'Hallway',currentClosedPercent:100}));
  assert.equal(stale.querySelector('[data-action="command:close:blind-1"]')?.hasAttribute('disabled'), false);
});

test('percentage-position control consistently uses percent open while preserving the closed API boundary', () => {
  const controls = renderBlindActions({
    deviceId:'blind-1', blindLabel:'Hallway', supportsPosition:true,
    positionClosedPercent:47,
  });
  assert.match(controls, /type="range" min="0" max="100" step="1" value="53"/);
  assert.match(controls, /aria-label="Target position for Hallway in percent open"/);
  assert.match(controls, /data-position-output="blind-1">53%/);
  assert.match(controls, /<span class="position-end position-end--closed">Closed · 0%<\/span>/);
  assert.match(controls, /<span class="position-end position-end--open">Open · 100%<\/span>/);
  assert.match(controls, /data-position-preset="blind-1:50"/);
  assert.match(controls, /aria-label="Move Hallway to 50% open"/);
  assert.doesNotMatch(controls, /position-submit|Move to selected position/);
  assert.deepEqual(
    [...parseMarkup(controls).querySelectorAll('.position-preset .button-label')].map(label=>label.textContent),
    ['0%','25%','50%','75%','100%'],
  );
  assert.ok(controls.indexOf('data-action="command:close:blind-1"') < controls.indexOf('class="position-control"'));
  for (const preset of [0, 25, 50, 75, 100]) assert.match(controls, new RegExp(`data-position-preset="blind-1:${preset}"`));

  const disabled = renderBlindActions({
    deviceId:'blind-1', blindLabel:'Hallway', supportsPosition:true,
    positionClosedPercent:47, movementDisabled:true,
  });
  assert.match(disabled, /data-position-input="blind-1"[^>]*disabled/);
  assert.match(disabled, /data-position-preset="blind-1:50"[^>]*disabled/);
});

test('service summary names its action and renders status as text', () => {
  // Contract: UI-SERVICE-01 in docs/test-contracts.md.
  const summary = parseMarkup(renderServiceSummary('Demo <ready>'));
  const action = summary.querySelector('a');
  assert.equal(summary.querySelector('h2')?.textContent, 'Somaris service');
  assert.equal(action?.textContent, 'View system health');
  assert.equal(action?.getAttribute('href'), '#settings/health');
  assert.equal(summary.querySelector('.subtle')?.textContent, 'Demo <ready>');
  assert.equal(summary.querySelector('.subtle img'), null);
});

test('demo banner exposes a named reset action', () => {
  const banner = parseMarkup(renderDemoBanner());
  const reset = banner.querySelector('[data-action="demo-reset"]');
  assert.equal(reset?.getAttribute('aria-label'), 'Reset demo');
  assert.equal(reset?.textContent?.trim(), 'Reset demo');
  assert.equal(reset?.querySelector('svg')?.getAttribute('data-icon'), 'reset');
  assert.equal(reset?.getAttribute('title'), 'Reset demo');
});

test('position presets expose the selected target and its accessible action', () => {
  // Contract: UI-POSITION-01 in docs/test-contracts.md.
  const selected = parseMarkup(renderPositionPreset({
    deviceId:'blind-1', blindLabel:'Hallway', position:50, selectedPosition:50,
  })).querySelector('button');
  assert.equal(selected?.textContent, '50%');
  assert.equal(selected?.getAttribute('aria-label'), 'Move Hallway to 50% open');
  assert.equal(selected?.getAttribute('data-selected'), 'true');
  assert.equal(selected?.hasAttribute('aria-pressed'), false);
  assert.equal(selected?.getAttribute('data-action'), 'position:blind-1:50');

  const disabled = parseMarkup(renderPositionPreset({
    deviceId:'blind-1', blindLabel:'Hallway', position:25, selectedPosition:50, disabled:true,
  })).querySelector('button');
  assert.equal(disabled?.getAttribute('data-selected'), 'false');
  assert.equal(disabled?.hasAttribute('disabled'), true);
});

test('unavailable position controls share one accessible reason',()=>{
 const unavailable=parseMarkup(renderBlindActions({
  deviceId:'blind-1',blindLabel:'Hallway',supportsPosition:true,disabled:true,
  disabledReason:'Somaris is disconnected. Reconnect before sending commands.',
 }));
 const reasons=[...unavailable.querySelectorAll<HTMLElement>('.control-reason')];
 assert.equal(reasons.length,1);
 const reasonId=reasons[0]?.id;
 assert.ok(reasonId);
 assert.ok(reasons[0]?.classList.contains('visually-hidden'));
 assert.equal(reasons[0]?.textContent,'Somaris is disconnected. Reconnect before sending commands.');
 for(const control of unavailable.querySelectorAll<HTMLElement>('.controls button, [data-position-input]')){
  assert.equal(control.getAttribute('aria-describedby'),reasonId);
  assert.equal(control.hasAttribute('disabled'),true);
 }
});

test('moving blind cards pair the reported position with the requested target',()=>{
 const card=parseMarkup(renderBlindCard({
  id:'blind-1',label:'Hallway',availabilityLabel:'Moving',availabilityStatus:'ready',
  positionPercent:45,movementStatus:'closing',targetPositionPercent:30,
  controlsMarkup:renderBlindActions({deviceId:'blind-1',blindLabel:'Hallway'}),
 }));
 assert.deepEqual([...card.querySelectorAll('.position-readout__value')].map(value=>value.textContent),['55% open','70% open']);
 assert.equal(card.querySelector('.position-readout')?.getAttribute('aria-label'),'Position feedback');
 assert.match(card.querySelector('.blind-state__label')?.textContent||'',/Closing/);
});

test('unavailable position graphics expose a disabled accessible slider',()=>{
 const card=parseMarkup(renderBlindCard({
  id:'blind-1',label:'Hallway',availabilityLabel:'Offline',availabilityStatus:'unavailable',
  positionPercent:null,movementStatus:'unavailable',supportsPosition:true,positionDisabled:true,
  positionReasonId:'position-unavailable',
  controlsMarkup:renderBlindActions({deviceId:'blind-1',blindLabel:'Hallway',supportsPosition:true,disabled:true}),
 }));
 const graphic=card.querySelector<HTMLElement>('[data-position-graphic="blind-1"]');
 assert.equal(graphic?.getAttribute('role'),'slider');
 assert.equal(graphic?.getAttribute('aria-disabled'),'true');
 assert.equal(graphic?.getAttribute('tabindex'),'-1');
 assert.equal(graphic?.getAttribute('aria-describedby'),'position-unavailable');
 assert.equal(graphic?.getAttribute('aria-valuetext'),'Position unavailable');
 assert.equal(graphic?.getAttribute('aria-label'),'Blind position for Hallway, percent open');
});

test('direct blind graphic is a keyboard accessible percent-open slider with a drag cue', () => {
  const regular = renderBlindCard({
    id:'blind-1', label:'Hallway', availabilityLabel:'Online', availabilityStatus:'ready',
    positionPercent:42, movementStatus:'at_target', supportsPosition:true,
    showPositionCue:true,
    controlsMarkup:renderBlindActions({deviceId:'blind-1',blindLabel:'Hallway',supportsPosition:true}),
  });
  assert.match(regular, /class="blind-art[^\"]*"[^>]*role="slider"/);
  assert.match(regular, /aria-valuemin="0" aria-valuemax="100" aria-valuenow="58"/);
  assert.match(regular, /aria-label="Blind position for Hallway, percent open"/);
  assert.match(regular, /Drag to set position/);

  const panel = renderBlindCard({
    id:'blind-1', label:'Hallway', availabilityLabel:'Online', availabilityStatus:'ready',
    positionPercent:42, movementStatus:'at_target', supportsPosition:true, panelMode:true,
    controlsMarkup:renderBlindActions({deviceId:'blind-1',blindLabel:'Hallway',supportsPosition:true,panelMode:true}),
  });
  assert.doesNotMatch(panel, /role="slider"/);
});

test('mobile tabs show labels below their icons and expose the current route', () => {
  const root = parseMarkup(renderMobileTabs('service'));
  const tabs = [...root.querySelectorAll('.mobile-tab')];
  assert.equal(tabs.length, 4);
  assert.deepEqual(tabs.map(tab => tab.getAttribute('aria-label')), ['Blinds', 'Activity', 'Rooms', 'Settings']);
  assert.equal(tabs[3]?.getAttribute('aria-current'), 'page');
  assert.deepEqual(tabs.map(tab => tab.querySelector('.mobile-tab__label')?.textContent), ['Blinds', 'Activity', 'Rooms', 'Settings']);
  assert.equal(tabs[3]?.getAttribute('href'),'#settings');
  const sectionTabs=parseMarkup(renderMobileTabs('settings/backup'));
  assert.equal(sectionTabs.querySelector('[href="#settings"]')?.getAttribute('aria-current'),'page');
});

test('rooms has its own mobile navigation destination', () => {
  const tabs = parseMarkup(renderMobileTabs('rooms'));
  assert.equal(tabs.querySelector('[href="#rooms"]')?.getAttribute('aria-current'), 'page');
  assert.equal(tabs.querySelector('[href="#home"]')?.getAttribute('aria-current'), null);
});

test('room sections keep each room heading with only that room’s blind cards', async () => {
  const collection=parseMarkup(renderRoomCollection({
    groupsMarkup:renderRoomSection({room:'Bedroom',cardsMarkup:'<article class="card" data-device-card="bedroom"></article>'})
      +renderRoomSection({room:'Living Room',cardsMarkup:'<article class="card" data-device-card="living"></article>'}),
  }));
  const groups=[...collection.querySelectorAll('[data-room-group]')];
  assert.equal(groups.length,2);
  assert.equal(groups[0]?.querySelector('.room-heading')?.textContent,'Bedroom');
  assert.deepEqual([...groups[0]?.querySelectorAll('[data-device-card]')||[]].map(card=>card.getAttribute('data-device-card')),['bedroom']);
  assert.equal(groups[1]?.querySelector('.room-heading')?.textContent,'Living Room');
  assert.deepEqual([...groups[1]?.querySelectorAll('[data-device-card]')||[]].map(card=>card.getAttribute('data-device-card')),['living']);
});

test('mobile ready status uses the Somaris product name',()=>{
  const topbar=parseMarkup(renderTopbarActions({serviceLabel:'Connected',serviceShortLabel:'Somaris Ready',serviceTone:'good'}));
  assert.equal(topbar.querySelector('.service-status__short')?.textContent,'Somaris Ready');
});

test('device list heading can compose a reusable page action beside its count', () => {
  const list = parseMarkup(renderDeviceList({
    count:4,
    headingActionsMarkup:renderLinkButton({label:'Manage rooms',href:'#rooms'}),
  }));
  assert.equal(list.querySelector('.device-list-heading h2')?.textContent, 'Your blinds');
  assert.equal(list.querySelector('.device-list-heading .count')?.textContent, '4 blinds');
  assert.equal(list.querySelector('.device-list-heading a')?.textContent, 'Manage rooms');
  assert.equal(list.querySelector('.device-list-heading a')?.getAttribute('href'), '#rooms');
  const link = parseMarkup(renderLinkButton({label:'<unsafe>',href:'javascript:alert(1)'})).querySelector('a');
  assert.equal(link?.getAttribute('href'), '#home');
  assert.equal(link?.textContent, '<unsafe>');
  assert.match(link?.outerHTML || '', /&lt;unsafe&gt;/);
});

test('page header and room management card compose shared accessible primitives', () => {
  const header = parseMarkup(renderPageHeader({
    title:'Rooms & zones',
    description:'Organize your blinds.',
    backMarkup:'<a href="#home">Back</a>',
    actionsMarkup:renderLinkButton({label:'Add room',href:'#add'}),
  }));
  assert.equal(header.querySelector('h1')?.textContent, 'Rooms & zones');
  assert.equal(header.querySelector('.page-intro')?.textContent, 'Organize your blinds.');
  assert.equal(header.querySelector('.page-header__actions a')?.getAttribute('href'), '#add');
  assert.match(renderPageHeader({title:'<unsafe>'}), /&lt;unsafe&gt;/);

  const room = parseMarkup(renderRoomManagementCard({
    name:'Living Room',
    blindCount:2,
    actionsMarkup:'<button>Rename</button>',
    presentation:{display_order:4,color:'green',icon:'rooms'},
  }));
  assert.equal(room.querySelector('h2')?.textContent, 'Living Room');
  assert.equal(room.querySelector('h2')?.getAttribute('data-room-order'),'4');
  assert.equal(room.querySelector('h2')?.getAttribute('data-room-color'),'green');
  assert.equal(room.querySelector('h2 [data-icon="rooms"]')?.getAttribute('aria-hidden'),'true');
  assert.equal(room.querySelector('[data-room-management-count]')?.textContent, '2 blinds');
  assert.equal(room.querySelector('.room-management-card__actions button')?.textContent, 'Rename');
  assert.equal(room.querySelector('[aria-labelledby]')?.getAttribute('aria-labelledby'), room.querySelector('h2')?.getAttribute('id'));
});

test('back navigation keeps its visible label in a regular link layout', () => {
  const back = parseMarkup(renderBackButton()).querySelector('a');
  assert.equal(back?.textContent?.trim(), 'Back to blinds');
  assert.equal(back?.getAttribute('href'), '#home');
  assert.doesNotMatch(back?.getAttribute('class') || '', /icon-link-button/);
});

test('file input and portable configuration preview reuse accessible UI primitives',()=>{
 const field=parseMarkup(renderFileField({
  id:'portable-config-file',label:'Configuration file',accept:'.json,application/json',
  dataAttribute:'data-config-file',hint:'Choose a Somaris JSON file.',
 }));
 const input=field.querySelector<HTMLInputElement>('#portable-config-file');
 assert.equal(input?.type,'file');
 assert.equal(input?.getAttribute('accept'),'.json,application/json');
 assert.equal(input?.getAttribute('aria-describedby'),'portable-config-file-hint');
 assert.equal(field.querySelector('#portable-config-file-hint')?.textContent,'Choose a Somaris JSON file.');
 const preview=parseMarkup(renderPortableConfigPreview({
  setting_changes:[{key:'adapter_concurrency',current:1,imported:2,requires_restart:true}],
  rooms_added:[{id:'room-new',name:'Study',presentation:{display_order:2,color:'green',icon:'home'}}],
  rooms_renamed:[{id:'room-old',current_name:'Lounge',imported_name:'Family Room'}],
  rooms_presentation_changed:[{id:'room-old',name:'Family Room',changes:[{key:'color',current:null,imported:'blue'}]}],
  skipped_environment_settings:['simulator_enabled'],pending_restart:['adapter_concurrency'],
 }));
 assert.match(preview.textContent||'',/Simultaneous Bluetooth operations/i);
 assert.match(preview.querySelector('[data-preview-group="service"]')?.textContent||'',/1 operation → 2 operations/i);
 assert.match(preview.textContent||'',/Restart required/i);
 assert.match(preview.textContent||'',/Lounge.*Family Room/);
 assert.match(preview.textContent||'',/Study/);
 assert.match(preview.querySelector('[data-preview-group="rooms"]')?.textContent||'',/Display order: 2.*Room color: Green.*Room icon: Home/);
 assert.match(preview.querySelector('[data-preview-group="presentation"]')?.textContent||'',/Family Room appearance.*Room color: not set.*Blue/);
 assert.match(preview.textContent||'',/managed by this service's environment/i);
});

test('portable configuration import component only enables Apply for its current preview',()=>{
 const previewValue={
  setting_changes:[{key:'log_level',current:'info',imported:'debug',requires_restart:false}],
  rooms_added:[],rooms_renamed:[],skipped_environment_settings:[],pending_restart:[],
 };
 const selected=parseMarkup(renderPortableConfigImport({
  fileName:'second.json',preview:null,error:null,previewPending:false,canApply:false,applying:false,
 }));
 assert.equal(selected.querySelector('[data-config-preview]')?.hasAttribute('disabled'),false);
 assert.equal(selected.querySelector('[data-config-import]')?.hasAttribute('disabled'),true);
 assert.equal(selected.querySelector('.portable-config-preview'),null);

 const ready=parseMarkup(renderPortableConfigImport({
  fileName:'second.json',preview:previewValue,error:null,previewPending:false,previewReady:true,canApply:true,applying:false,
 }));
 assert.equal(ready.querySelector('[data-config-import]')?.hasAttribute('disabled'),false);
 assert.match(ready.querySelector('[data-config-preview-ready]')?.textContent||'',/Preview ready for second\.json/i);
 assert.match(ready.querySelector('.portable-config-preview')?.textContent||'',/debug/);

 const applying=parseMarkup(renderPortableConfigImport({
  fileName:'second.json',preview:previewValue,error:null,previewPending:false,previewReady:true,canApply:true,applying:true,
 }));
 assert.equal(applying.querySelector<HTMLInputElement>('[data-config-import-file]')?.disabled,true);
 assert.equal(applying.querySelector('[data-config-import]')?.hasAttribute('disabled'),true);
});

test('portable configuration import keeps a no-change preview reviewable but disables Apply',()=>{
 const markup=parseMarkup(renderPortableConfigImport({
  fileName:'same-config.json',
  preview:{setting_changes:[],rooms_added:[],rooms_renamed:[],skipped_environment_settings:[],pending_restart:[]},
  error:null,previewReady:true,canApply:false,
 }));
 const noChanges=markup.querySelector('[data-config-no-changes]');
 assert.equal(noChanges?.getAttribute('role'),'status');
 assert.match(noChanges?.textContent||'',/no changes detected/i);
 assert.equal(markup.querySelector('[data-config-preview-ready]')?.getAttribute('role'),'status');
 assert.equal(markup.querySelector('[data-config-import]')?.hasAttribute('disabled'),true);
});

test('expired import sessions keep the source and error visible while blocking another apply',()=>{
 const markup=parseMarkup(renderPortableConfigImport({
  fileName:'selected.json',sourceMode:'file',preview:null,error:'Your administrator session expired. Sign in again, then preview this file again.',
  state:'session-expired',blocked:true,
 }));
 assert.equal(markup.querySelector('[data-config-selected]')?.textContent,'Selected: selected.json');
 assert.equal(markup.querySelector('[role="alert"]')?.textContent,'Your administrator session expired. Sign in again, then preview this file again.');
 assert.equal(markup.querySelector('[data-config-preview]')?.hasAttribute('disabled'),true);
 assert.equal(markup.querySelector('[data-config-import]')?.hasAttribute('disabled'),true);
});

test('shared URL and inline notice primitives escape content and keep accessible descriptions',()=>{
 const field=parseMarkup(renderUrlField({
  id:'source-url',name:'source_url',label:'Configuration source',value:'https://example.test/a?b=1&c=2',
  hint:'Edit or clear this remembered URL.',dataAttribute:'data-source-url',autocomplete:'url',
 }));
 const input=field.querySelector<HTMLInputElement>('[data-source-url]');
 assert.equal(input?.value,'https://example.test/a?b=1&c=2');
 assert.equal(input?.getAttribute('aria-describedby'),'source-url-hint');
 assert.match(field.textContent||'',/Edit or clear this remembered URL/);
 const notice=parseMarkup(renderInlineNotice({message:'No changes <yet>.',dataAttribute:'data-test-notice'}));
 assert.equal(notice.querySelector('[data-test-notice]')?.getAttribute('role'),'status');
 assert.equal(notice.textContent,'No changes <yet>.');
});

test('portable configuration import exposes GitHub URL and compatibility export controls',()=>{
 const markup=parseMarkup(renderPortableConfigImport({fileName:null,sourceUrl:'https://raw.githubusercontent.com/example/repo/abc/config.json',preview:null,error:null}));
 const url=markup.querySelector<HTMLInputElement>('[data-config-import-url]');
 const exportVersion=markup.querySelector<HTMLSelectElement>('[data-config-export-version]');
 assert.equal(url?.type,'url');
 assert.equal(url?.value,'https://raw.githubusercontent.com/example/repo/abc/config.json');
 assert.equal(url?.getAttribute('aria-describedby'),'portable-config-url-hint');
 assert.equal(exportVersion?.name,'export_version');
 assert.equal(exportVersion?.value,'3');
 assert.match(markup.textContent||'',/Current schema \(v3\)/i);
 assert.match(markup.textContent||'',/Older Somaris \(v2, fails if newer room icons are used\)/i);
 assert.match(markup.textContent||'',/commit-pinned URL is repeatable/i);
 assert.match(markup.textContent||'',/Older Somaris \(v1, omits room and browser appearance\)/i);
});

test('portable configuration preview explains merge behavior and labels imported device appearance preferences',()=>{
 const preview=parseMarkup(renderPortableConfigPreview({
  source_schema_version:2,configuration_sha256:'abc123',
  setting_changes:[],rooms_added:[],rooms_renamed:[],skipped_environment_settings:[],pending_restart:[],
  ui_changes:[{key:'display_mode',current:'auto',imported:'panel'}],
 }));
 assert.match(preview.textContent||'',/Schema version 2/);
 assert.match(preview.textContent||'',/SHA-256 abc123/);
 assert.match(preview.textContent||'',/omitted values stay as they are/i);
 assert.match(preview.querySelector('[data-preview-group="presentation"]')?.textContent||'',/Display layout.*Automatic.*Wall panel.*Saved on this device/i);
 assert.equal(preview.querySelector('[data-preview-metadata]')?.hasAttribute('open'),false);
});

test('panel blind controls omit percentage positioning while other views retain it', () => {
  const panel = renderBlindActions({
    deviceId:'blind-1', blindLabel:'Hallway', panelMode:true,
    supportsPosition:true, positionClosedPercent:47,
  });
  assert.doesNotMatch(panel, /position-control|position-input|position-submit|Move to position/);
  assert.match(panel, /data-action="command:open:blind-1"/);
  assert.match(panel, /data-action="command:stop:blind-1"/);
  assert.match(panel, /data-action="command:close:blind-1"/);

  const regular = renderBlindActions({
    deviceId:'blind-1', blindLabel:'Hallway', supportsPosition:true,
    positionClosedPercent:47,
  });
  assert.match(regular, /data-position-preset="blind-1:50"/);
});

test('motor speed control uses a typed percentage and disables during calibration', () => {
  const html = renderMotorSpeedControl({deviceId:'managed-1', calibrationActive:true});
  assert.match(html, /data-motor-speed="managed-1"/);
  assert.match(html, /min="0" max="100"/);
  assert.match(html, /current setting is not read/);
  assert.match(html, /<input[^>]* disabled/);
  assert.match(html, /<button[^>]* disabled/);
});

test('endpoint calibration controls expose only Start until an explicit calibration start', () => {
  const start = renderCalibrationControls({deviceId:'managed-1'});
  assert.match(start, /command:calibration_start:managed-1/);
  assert.doesNotMatch(start, /calibration_nudge_open/);

  const active = renderCalibrationControls({deviceId:'managed-1', active:true});
  for (const action of [
    'calibration_nudge_open', 'calibration_set_open_limit',
    'calibration_nudge_closed', 'calibration_set_closed_limit',
    'stop', 'calibration_stop',
  ]) {
    assert.match(active, new RegExp(`command:${action}:managed-1`));
  }
});

test('shared button primitive escapes user text and supports icon-only accessible labels', () => {
  const markup = renderButton({
    label:'Open', accessibleLabel:'Open <Bedroom>', action:'command:open:<id>',
    icon:'open', iconOnly:true,
  });
  assert.match(markup, /aria-label="Open &lt;Bedroom&gt;"/);
  assert.match(markup, /data-action="command:open:&lt;id&gt;"/);
  assert.match(markup, /aria-hidden="true"/);
  assert.doesNotMatch(markup, /<span class="button-label">Open<\/span>/);

  const submit = parseMarkup(renderButton({
    label:'Add blind', accessibleLabel:'Add Bedroom Left', type:'submit', icon:'add', iconOnly:true,
  })).querySelector('button');
  assert.equal(submit?.getAttribute('type'), 'submit');
  assert.equal(submit?.getAttribute('aria-label'), 'Add Bedroom Left');
  assert.equal(submit?.getAttribute('data-action'), null);

  const unsafeType = 'button" onclick="alert(1)' as unknown as 'button';
  const escapedType = parseMarkup(renderButton({label:'Unsafe type', type:unsafeType})).querySelector('button');
  assert.equal(escapedType?.getAttribute('onclick'), null);
});

test('shared text and password field primitives escape labels and expose code-point limits accessibly', () => {
  const textField = parseMarkup(renderTextField({name:'code',label:'<Setup code>',required:true,autocomplete:'one-time-code'}));
  assert.equal(textField.querySelector('label')?.textContent,'<Setup code>');
  assert.equal(textField.querySelector('input')?.getAttribute('autocomplete'),'one-time-code');
  assert.equal(textField.querySelector('input')?.hasAttribute('required'),true);

  const passwordField = parseMarkup(renderPasswordField({
    name:'new_passphrase',label:'New passphrase',required:true,autocomplete:'new-password',
    minLength:10,maxLength:256,hint:'Symbols are optional.',
  }));
  const input = passwordField.querySelector('input');
  assert.equal(input?.getAttribute('type'),'password');
  assert.equal(input?.getAttribute('minlength'),'10');
  assert.equal(input?.getAttribute('maxlength'),'512');
  assert.equal(input?.dataset.codepointMin,'10');
  assert.equal(input?.dataset.codepointMax,'256');
  assert.equal(input?.getAttribute('aria-describedby'),'field-new_passphrase-hint');
  assert.equal(passwordField.querySelector('#field-new_passphrase-hint')?.textContent,'Symbols are optional.');
});

test('shared text fields render opt-in validation errors without announcing hidden errors', () => {
  const root = parseMarkup(renderTextField({
    id:'room-create-name',name:'room_name',label:'New room name',maxLength:40,
    dataAttribute:'data-room-create-name',
    validation:{errorId:'room-create-error',dataAttribute:'data-room-create-error'},
  }));
  const input = root.querySelector('input');
  const error = root.querySelector('[data-room-create-error]');
  assert.equal(input?.getAttribute('data-error'),'room-create-error');
  assert.equal(input?.getAttribute('data-room-create-name'), '');
  assert.equal(input?.getAttribute('aria-invalid'),'false');
  assert.equal(input?.hasAttribute('aria-describedby'),false);
  assert.equal(error?.id,'room-create-error');
  assert.equal(error?.getAttribute('role'),'alert');
  assert.equal(error?.hasAttribute('hidden'),true);
});

test('room icon picker exposes every icon as an accessible named choice',()=>{
 const root=parseMarkup(renderRoomIconPicker({name:'icon',selectedValue:'bedroom'}));
 const radios=[...root.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
 assert.deepEqual(radios.map(radio=>radio.value),[
  '', 'bedroom', 'living_room', 'kitchen', 'bathroom', 'office', 'entryway',
  'home', 'rooms', 'activity', 'service', 'display',
 ]);
 assert.equal(root.querySelector('legend')?.textContent,'Room icon');
 assert.equal(radios.find(radio=>radio.value==='bedroom')?.hasAttribute('checked'),true);
 assert.equal(root.querySelector('[data-icon="bedroom"]')?.getAttribute('aria-hidden'),'true');
 assert.equal(root.querySelector('[data-icon="living_room"]')?.getAttribute('aria-hidden'),'true');
 assert.equal([...root.querySelectorAll('label')].find(label=>label.textContent?.includes('Bedroom'))?.textContent?.trim(),'Bedroom');
});

test('shared number field exposes a labelled bounded integer control',()=>{
 const root=parseMarkup(renderNumberField({id:'room-order',name:'display_order',label:'Display order',value:4,min:0,max:65535,dataAttribute:'data-room-order'}));
 const input=root.querySelector<HTMLInputElement>('input[type="number"]');
 assert.equal(input?.getAttribute('aria-label'),null);
 assert.equal(input?.getAttribute('min'),'0');
 assert.equal(input?.getAttribute('max'),'65535');
 assert.equal(input?.getAttribute('step'),'1');
 assert.equal(input?.value,'4');
 assert.equal(input?.getAttribute('data-room-order'),'');
 assert.equal(root.querySelector('label')?.textContent?.trim(),'Display order');
});

test('icon-only actions expose an accessible name and an actionable enabled state', () => {
  // Contract: UI-CONTROL-01 in docs/test-contracts.md.
  const root = parseMarkup(renderIconButton({label:'Refresh', action:'refresh', icon:'refresh'}));
  const button = root.querySelector('button');
  assert.ok(button);
  assert.equal(button.getAttribute('aria-label'), 'Refresh');
  assert.equal(button.getAttribute('title'), 'Refresh');
  assert.equal(button.getAttribute('data-tooltip'), 'Refresh');
  assert.equal(button.getAttribute('data-action'), 'refresh');
  assert.equal(button.textContent, '');
  assert.equal(button.querySelector('svg')?.getAttribute('aria-hidden'), 'true');

  const disabled = parseMarkup(renderIconButton({label:'Refresh', action:'refresh', icon:'refresh', disabled:true}));
  assert.notEqual(disabled.querySelector('button')?.getAttribute('disabled'), null);
});

test('icon link buttons keep a descriptive accessible name without visible label text', () => {
  const root = parseMarkup(renderIconLinkButton({
    label:'View details for Bedroom Left', action:'details:blind-1', icon:'info',
  }));
  const button = root.querySelector('button');
  assert.equal(button?.getAttribute('aria-label'), 'View details for Bedroom Left');
  assert.equal(button?.getAttribute('title'), 'View details for Bedroom Left');
  assert.equal(button?.getAttribute('data-tooltip'), 'View details for Bedroom Left');
  assert.ok(button?.classList.contains('icon-link-button'));
  assert.equal(button?.getAttribute('data-action'), 'details:blind-1');
  assert.equal(button?.querySelector('svg')?.getAttribute('data-icon'), 'info');
  assert.equal(button?.textContent, '');
});

test('confirmation panel exposes an escaped destructive choice with cancellation', () => {
  // Contract: UI-CONTROL-01 in docs/test-contracts.md.
  const markup = renderConfirmationPanel({
    title:'Remove <img src=x onerror=alert(1)>?', message:'This removes <Hallway> from Somaris.',
    confirmLabel:'Remove blind', confirmAction:'remove-confirm:blind-1',
    cancelAction:'remove-cancel:blind-1',
  });

  const root = parseMarkup(markup);
  const panel = root.querySelector('[role="group"]');
  assert.ok(panel);
  assert.equal(panel.getAttribute('aria-label'), 'Remove <img src=x onerror=alert(1)>?');
  assert.equal(panel.querySelector('h2')?.textContent, 'Remove <img src=x onerror=alert(1)>?');
  assert.equal(panel.querySelector('p')?.textContent, 'This removes <Hallway> from Somaris.');
  assert.equal(panel.querySelector('img'), null);
  const buttons = [...panel.querySelectorAll('button')];
  assert.equal(buttons.length, 2);
  assert.deepEqual(buttons.map(button => button.textContent), ['Cancel', 'Remove blind']);
  assert.deepEqual(buttons.map(button => button.getAttribute('data-action')),
    ['remove-cancel:blind-1', 'remove-confirm:blind-1']);

  const disabled = parseMarkup(renderConfirmationPanel({
    title:'Remove blind?', message:'Confirm removal.', confirmLabel:'Remove blind',
    confirmAction:'remove-confirm:blind-1', cancelAction:'remove-cancel:blind-1', disabled:true,
  }));
  assert.ok([...disabled.querySelectorAll('button')].every(button => button.hasAttribute('disabled')));
});

test('device badge and header expose escaped labels and accessible device details', () => {
  // Contract: UI-CONTROL-01 in docs/test-contracts.md.
  const badge = parseMarkup(renderBadge({label:'Stale <img src=x>', tone:'warn'}));
  assert.equal(badge.querySelector('span')?.textContent, 'Stale <img src=x>');
  assert.equal(badge.querySelector('img'), null);

  const header = parseMarkup(renderDeviceCardHeader({
    id:'blind-<1>', label:'Bedroom <Left>', availabilityLabel:'Ready',
    availabilityTone:'', availabilityStatus:'ready', isSimulated:false, lastSeen:'Seen just now',
  }));
  const details = header.querySelector('h3');
  assert.equal(details?.textContent, 'Bedroom <Left>');
  assert.equal(details?.getAttribute('aria-label'), null);
  assert.equal(details?.getAttribute('data-action'), null);
  const status = header.querySelector('[role="img"]');
  assert.equal(status?.getAttribute('aria-label'), 'Ready');
  assert.equal(header.querySelector('img'), null);
});

test('compact device headers show an icon-only freshness cue without hiding its meaning', () => {
  const panel = parseMarkup(renderDeviceCardHeader({
    id:'blind-1', label:'Hallway', availabilityLabel:'Online', availabilityStatus:'ready',
    panelMode:true, lastSeen:'Last heard from 3 min ago',
  }));
  const freshness = panel.querySelector('.freshness-indicator');
  assert.equal(freshness?.getAttribute('role'), 'img');
  assert.equal(freshness?.getAttribute('aria-label'), 'Last heard from 3 min ago');
  assert.equal(freshness?.getAttribute('title'), 'Last heard from 3 min ago');
  assert.equal(freshness?.querySelector('svg')?.getAttribute('data-icon'), 'clock');
  assert.equal(freshness?.textContent, '');
  assert.doesNotMatch(panel.textContent || '', /Last heard from 3 min ago/);

  const unavailable = parseMarkup(renderDeviceCardHeader({
    id:'blind-1', label:'Hallway', availabilityLabel:'Bluetooth unavailable', availabilityStatus:'unavailable',
    panelMode:true, lastSeen:'Last heard from 3 min ago',
  }));
  assert.equal(unavailable.querySelector('.freshness-indicator')?.getAttribute('aria-label'), 'Last heard from 3 min ago');
  assert.equal(unavailable.querySelector('.status-indicator')?.getAttribute('aria-label'), 'Bluetooth unavailable');

  const wide = parseMarkup(renderDeviceCardHeader({
    id:'blind-1', label:'Hallway', availabilityLabel:'Online', availabilityStatus:'ready',
    lastSeen:'Last heard from 3 min ago',
  }));
  assert.equal(wide.querySelector('.freshness-indicator'), null);
  assert.match(wide.textContent || '', /Last heard from 3 min ago/);
});

test('native disclosure primitive is icon-first and exposes a named keyboard target', () => {
  const root = parseMarkup(renderDisclosure({
    label:'Advanced device diagnostics',
    contentMarkup:'<h2>Advanced diagnostics</h2><p>Telemetry details</p>',
    variant:'advanced-disclosure',
  }));
  const details = root.querySelector('details');
  const summary = details?.querySelector('summary');
  assert.ok(details);
  assert.equal(summary?.getAttribute('aria-label'), null);
  assert.equal(summary?.querySelector('.disclosure__label')?.textContent, 'Advanced device diagnostics');
  assert.equal(summary?.querySelector('svg')?.getAttribute('data-icon'), 'chevron');
  assert.equal(details?.querySelector('.disclosure__content h2')?.textContent, 'Advanced diagnostics');
});

test('availability is a compact reusable icon indicator with an accessible status name', () => {
  const ready = parseMarkup(renderStatusIndicator({label:'Online', status:'ready'}));
  const indicator = ready.querySelector('[role="img"]');
  assert.equal(indicator?.getAttribute('aria-label'), 'Online');
  assert.equal(indicator?.getAttribute('title'), 'Online');
  assert.equal(indicator?.textContent, '');
  const stale = parseMarkup(renderStatusIndicator({label:'Stale', tone:'warn', status:'stale'}));
  assert.equal(stale.querySelector('[role="img"]')?.getAttribute('aria-label'), 'Stale');
});

test('compact panel notice shows a short label and retains full accessible detail', () => {
  const detail = 'Repeated Bluetooth connection failures. Open and Close are paused until the cooldown ends; Stop remains available.';
  const notice = parseMarkup(renderPanelNotice({label:'Movement paused', details:[detail], tone:'warn'}))
    .querySelector('.panel-notice');
  assert.equal(notice?.querySelector('.panel-notice__label')?.textContent, 'Movement paused');
  assert.match(notice?.getAttribute('aria-label') || '', /Movement paused/);
  assert.match(notice?.getAttribute('aria-label') || '', /Stop remains available/);
  assert.equal(notice?.getAttribute('title'), notice?.getAttribute('aria-label'));
  assert.equal(notice?.getAttribute('role'), 'status');
});

test('add-blind action shows its label and has an accessible name', () => {
  const markup = renderAddBlindButton({variant:'secondary panel-add'});
  assert.match(markup, /aria-label="Add a blind"/);
  assert.match(markup, /data-action="add"/);
  assert.match(markup, /data-icon="add"/);
  assert.match(markup, /class="button-label">Add a blind<\/span>/);
});

test('device cards expose blind identity, reported status, and named actions in both views', () => {
  // Contract: UI-CONTROL-01 in docs/test-contracts.md.
  for (const panelMode of [false, true]) {
    const card = parseMarkup(renderBlindCard({
      id:'blind-1', label:'Bedroom Left', isSimulated:false, lastSeen:'Seen just now',
      availabilityLabel:'Online', availabilityStatus:'ready', positionPercent:100,
      movementStatus:'opening',
      controlsMarkup:renderBlindActions({deviceId:'blind-1', blindLabel:'Bedroom Left', panelMode}),
      footerMarkup:renderButton({label:'Details',accessibleLabel:'View details for Bedroom Left',action:'details:blind-1'}),
      panelMode,
    }));

    assert.equal(card.querySelector('article h3')?.textContent, 'Bedroom Left');
    assert.equal(card.querySelector('article h3 button'), null);
    assert.equal(card.querySelectorAll('[data-action="details:blind-1"]').length,1);
    assert.equal(card.querySelector('.blind-state__label')?.textContent, 'Opening… 0%');
    assert.equal(card.querySelector('.blind-state__percent')?.textContent, '0% open');
    const statusIndicator=card.querySelector('.status-indicator[role="img"]');
    if(panelMode)assert.equal(statusIndicator,null);
    else assert.equal(statusIndicator?.getAttribute('aria-label'),'Online');
    assert.deepEqual([...card.querySelectorAll('.controls button')]
      .map(button => button.getAttribute('aria-label')),
    ['Open Bedroom Left', 'Stop Bedroom Left', 'Close Bedroom Left']);
    assert.ok([...card.querySelectorAll('.controls button')]
      .every(button => button.classList.contains('panel-target') === panelMode));
  }
});

test('panel device list omits its heading because panel count and add action live in the topbar', () => {
  const panel = renderDeviceList({
    count:3, panelMode:true, cardsMarkup:'<article>Blind</article>',
    emptyMarkup:'<div>No blinds</div>',
  });
  assert.doesNotMatch(panel, /3 blinds|<button>\+ Add<\/button>/);
  assert.doesNotMatch(panel, /<h2[^>]*>Your blinds<\/h2>/);
  assert.match(panel, /<article>Blind<\/article>/);

  const regular = renderDeviceList({count:1, panelMode:false, cardsMarkup:'<article>Blind</article>', emptyMarkup:''});
  assert.match(regular, /<h2>Your blinds<\/h2>/);
});

test('all-blinds batch controls are reusable, accessible, and disabled while unavailable or busy', () => {
  const controls = renderBatchControls({blindCount:3, eligibleCount:2});
  assert.match(controls, /aria-label="All blinds controls"/);
  assert.match(controls, /data-action="batch:open"/);
  assert.match(controls, /aria-label="Open all blinds · 2 ready"/);
  assert.match(controls, /data-action="batch:close"/);
  assert.match(controls, /aria-label="Close all blinds · 2 ready"/);
  assert.match(controls, /Open: 2 ready · Close: 2 ready/);

  const unavailable = renderBatchControls({blindCount:3, eligibleCount:0});
  assert.match(unavailable, /data-action="batch:open"[^>]*disabled/);
  assert.match(unavailable, /data-action="batch:close"[^>]*disabled/);
  const busy = renderBatchControls({blindCount:3, eligibleCount:2, busy:true, panelMode:true});
  assert.match(busy, /all-blinds-controls--panel/);
  assert.match(busy, /data-action="batch:open"[^>]*disabled/);
  const panelControls = parseMarkup(renderBatchControls({blindCount:3, eligibleCount:2, panelMode:true}));
  assert.equal(panelControls.querySelectorAll('.all-blinds-actions .panel-target').length, 2);
  assert.deepEqual([...panelControls.querySelectorAll('.all-blinds-actions button')].map(button => button.textContent), ['', '']);
  assert.deepEqual([...panelControls.querySelectorAll('.all-blinds-actions button')].map(button => button.getAttribute('title')),
    ['Open all blinds · 2 ready', 'Close all blinds · 2 ready']);
  const regularControls = parseMarkup(renderBatchControls({blindCount:3, eligibleCount:2}));
  assert.deepEqual([...regularControls.querySelectorAll('.all-blinds-actions button')].map(button => button.textContent), ['Open all · 2 ready', 'Close all · 2 ready']);
  assert.match(renderBatchControls({blindCount:1, eligibleCount:1}), /Open: 1 ready · Close: 1 ready/);

  const panelList = renderDeviceList({count:3, panelMode:true, toolbarMarkup:controls, cardsMarkup:'<article>Blind</article>'});
  const regularList = renderDeviceList({count:3, panelMode:false, toolbarMarkup:controls, cardsMarkup:'<article>Blind</article>'});
  for (const list of [panelList, regularList]) {
    assert.ok(list.indexOf('data-action="batch:open"') < list.indexOf('<article>Blind</article>'));
    assert.match(list, /data-action="batch:close"/);
  }
});

test('all-blinds controls report and enable each action from its own ready count',()=>{
 const controls=parseMarkup(renderBatchControls({blindCount:2,openReadyCount:1,closeReadyCount:2} as never));
 assert.match(controls.querySelector('.all-blinds-copy')?.textContent||'',/Open: 1 ready.*Close: 2 ready/i);
 assert.equal(controls.querySelector('[data-action="batch:open"]')?.hasAttribute('disabled'),false);
 assert.equal(controls.querySelector('[data-action="batch:close"]')?.hasAttribute('disabled'),false);
 const noOpen=parseMarkup(renderBatchControls({blindCount:2,openReadyCount:0,closeReadyCount:2} as never));
 assert.equal(noOpen.querySelector('[data-action="batch:open"]')?.hasAttribute('disabled'),true);
 assert.equal(noOpen.querySelector('[data-action="batch:close"]')?.hasAttribute('disabled'),false);
});

test('room batch controls report and enable Open and Close from separate counts',()=>{
 const controls=parseMarkup(renderRoomBatchControls({room:'Office',roomId:'room-1',memberCount:3,openReadyCount:1,closeReadyCount:2}));
 assert.match(controls.querySelector('p')?.textContent||'',/Open: 1 ready · Close: 2 ready of 3 blinds/);
 assert.equal(controls.querySelector('[data-action="room-batch:open:room-1"]')?.hasAttribute('disabled'),false);
 assert.equal(controls.querySelector('[data-action="room-batch:close:room-1"]')?.hasAttribute('disabled'),false);
 const noClose=parseMarkup(renderRoomBatchControls({room:'Office',roomId:'room-1',memberCount:3,openReadyCount:1,closeReadyCount:0}));
 assert.equal(noClose.querySelector('[data-action="room-batch:open:room-1"]')?.hasAttribute('disabled'),false);
 assert.equal(noClose.querySelector('[data-action="room-batch:close:room-1"]')?.hasAttribute('disabled'),true);
});

test('whole-home Open and Close both require confirmation before sending commands',()=>{
  for(const [action,label,actionId] of [['open','Open all','batch-open-confirm'],['close','Close all','batch-close-confirm']] as const){
   const controls=parseMarkup(renderBatchControls({blindCount:3,eligibleCount:2,confirmingAction:action}));
   assert.equal(controls.querySelector(`[data-action="batch:${action}"]`),null);
   assert.equal(controls.querySelector(`[data-action="${actionId}"]`)?.textContent?.trim(),label);
   assert.equal(controls.querySelector('[data-action="batch-action-cancel"]')?.textContent?.trim(),'Cancel');
   assert.match(controls.querySelector('.confirmation-copy p')?.textContent||'',/all 2 ready blinds/i);
   assert.equal(controls.querySelector(`[data-action="${actionId}"]`)?.classList.contains(action==='open'?'primary':'danger'),true);
  }
});

test('batch feedback distinguishes progress, acknowledgements, failures, and skipped blinds', () => {
  const running = renderBatchFeedback({
    action:'open', status:'running', target_count:3, acknowledged_count:1,
    pending_count:2, failed_count:0, skipped_count:1,
    skipped:[{label:'Back room', availability:'stale'}], targets:[],
  });
  assert.match(running, /Open commands acknowledged/);
  assert.match(running, /1 of 3/);
  assert.match(running, /Movement may continue until position feedback confirms/);
  assert.match(running, /Back room/);
  assert.match(running, /stale/i);

  const unknown = renderBatchFeedback({action:'open',status:'outcome_unknown',error:'Network unavailable'});
  assert.match(unknown, /Retry original request/);
  assert.match(unknown, /Network unavailable/);
  const completed=renderBatchFeedback({action:'open',status:'completed',target_count:3,acknowledged_count:3});
  assert.match(completed,/commands acknowledged for 3 of 3/);
  assert.match(completed,/position feedback/i);
  assert.doesNotMatch(completed,/blinds opened/i);
  const partial=renderBatchFeedback({action:'open',status:'partial',target_count:3,acknowledged_count:2,failed_count:1});
  assert.match(partial,/2 of 3/);
  assert.match(partial,/1 failed/i);
  assert.match(partial,/position/i);
  const failed=renderBatchFeedback({action:'open',status:'failed',target_count:3,failed_count:3});
  assert.match(failed,/3 failed/i);
});

test('batch feedback covers each active queue stage and escapes blind details', () => {
  assert.match(renderBatchFeedback({action:'close',status:'submitting'}), /Sending close commands/);
  assert.match(renderBatchFeedback({action:'close',status:'checking'}), /Checking the close batch/);
  assert.match(renderBatchFeedback({action:'close',status:'queued',target_count:2}), /Close batch queued for 2 ready blinds/);

  const running = renderBatchFeedback({
    action:'close', status:'running', target_count:2, acknowledged_count:0,
    failed_count:1, pending_count:1,
    skipped:[{label:'<Kitchen>',availability:'stale'}],
    targets:[{label:'<Bedroom>',status:'connection_failed'}],
  });
  assert.match(running, /1 failed, 1 pending/);
  assert.match(running, /&lt;Kitchen&gt;/);
  assert.match(running, /&lt;Bedroom&gt;/);
  assert.doesNotMatch(running, /<Kitchen>|<Bedroom>/);
});

test('snackbar primitives escape content, announce by tone, and render an optional action', () => {
  const markup = renderSnackbar({
    id:'snack-1', message:'Could not add <Hallway>', tone:'error',
    action:{label:'Try again', action:'refresh'},
    details:['Skipped <Kitchen>'],
  });
  assert.match(markup, /role="alert"/);
  assert.match(markup, /aria-live="assertive"/);
  assert.match(markup, /Could not add &lt;Hallway&gt;/);
  assert.match(markup, /data-action="refresh"/);
  assert.match(markup, /aria-label="Dismiss notification"/);
  assert.match(markup, /Skipped &lt;Kitchen&gt;/);
  assert.doesNotMatch(markup, /<Hallway>/);

  const region = renderSnackbarRegion([
    {id:'snack-1',message:'Saved',tone:'success'},
    {id:'snack-2',message:'Working',tone:'info'},
  ]);
  assert.match(region, /id="snackbar-region"/);
  assert.match(region, /role="status"/);
  assert.match(region, /Saved/);
  assert.match(region, /Working/);
});

test('undo snackbar actions are icon-only and remain named',()=>{
 const root=parseMarkup(renderSnackbar({message:'Target changed',action:{label:'Undo position',action:'undo-position:blind-1:42',icon:'undo'}}));
 const action=root.querySelector('[data-snackbar-control="action"]');
 assert.equal(action?.textContent,'');
 assert.equal(action?.getAttribute('aria-label'),'Undo position');
 assert.equal(action?.getAttribute('title'),'Undo position');
 assert.equal(action?.querySelector('svg')?.getAttribute('data-icon'),'undo');
});

test('theme control stays in the topbar and display preference lives in Settings',()=>{
 const root=parseMarkup(renderTopbarActions({panelMode:false,themePreference:'dark'}));
 const theme=root.querySelector<HTMLSelectElement>('#theme-preference');
 assert.equal(root.querySelector('#layout-mode-toggle'),null);
 assert.equal(theme?.getAttribute('aria-label'),'Theme');
 assert.equal(theme?.value,'dark');
 assert.deepEqual([...theme?.options||[]].map(option=>option.value),['auto','dark','light','high-contrast']);
 assert.equal(root.querySelector('#theme-menu-toggle'),null);
 assert.equal(root.querySelector('#theme-menu'),null);
 assert.equal(root.querySelector('[data-action="settings"]'),null);
 assert.equal(parseMarkup(renderDesktopTabs('home')).querySelector('a[href="#settings"]')?.textContent?.trim(),'Settings');
 const light=parseMarkup(renderTopbarActions({themePreference:'light'})).querySelector<HTMLSelectElement>('#theme-preference');
 assert.equal(light?.value,'light');
 const settingsChrome=parseMarkup(renderTopbarActions({route:'settings/service'}));
 assert.equal(settingsChrome.querySelector('[data-theme-preference]'),null);
 assert.equal(settingsChrome.querySelector('[data-action="refresh"]'),null);
 assert.equal(settingsChrome.querySelector('[data-action="add"]'),null);
});

test('theme preferences remain available as a native settings control',()=>{
 const settings=parseMarkup(renderThemePreferenceControl('high-contrast'));
 const select=settings.querySelector('select[name="theme"]');
 assert.equal(settings.querySelector('h2')?.textContent,'Appearance');
 assert.equal(select?.getAttribute('aria-label'),'Theme');
 assert.equal(select?.querySelector('option:checked')?.getAttribute('value'),'high-contrast');
 assert.deepEqual([...select?.querySelectorAll('option')||[]].map(option=>option.getAttribute('value')),
  ['auto','dark','light','high-contrast']);
});

test('settings navigation renders one deep-linkable view and keeps demo settings read-only',async()=>{
 const {renderSettingsPage}=await import('../settings-page.mjs');
 const setting=<T,>(value:T,source:'env'|'file'|'default'='default',locked=false,requires_restart=false)=>({value,default:value,source,locked,requires_restart,constraints:[]});
 const serverSettings:SettingsSnapshot={
  values:{
   simulator_enabled:setting(true,'env',true),allowed_origins:setting([]),log_level:setting('info'),
   history_api_enabled:setting(false),history_retention:setting(50000),queue_max_outstanding:setting(1000),
   queue_max_queued_per_device:setting(32),adapter_concurrency:setting(1,'default',false,true),
   adapter_scan_window_ms:setting(1000),queue_wait_timeout_seconds:setting(120),
  },pending_restart:[],
 };
 const base={
  themePreference:'dark',displayPreference:'panel',demoMode:true,diagnostics:{demo_mode:true,simulator_ready:true},simulators:[{id:'simulator-1',advertised_name:'Demo blind'}],managedCount:1,serviceError:null,serverSettings,serverSettingsError:null,
  adminAuth:null,adminAuthError:null,setupChecks:{checks:[{key:'network_scope',label:'Network access',status:'local_only' as const,message:'Local only'}]},
 };
 const page=parseMarkup(renderSettingsPage({...base,view:'device'}));
 assert.equal(page.querySelector('h1')?.textContent,'Settings');
 const back=page.querySelector('.back-navigation a');
 assert.equal(back?.getAttribute('aria-label'),null);
 assert.equal(back?.textContent,'Back to blinds');
 assert.equal(back?.classList.contains('icon-link-button'),false);
 assert.equal(back?.getAttribute('href'),'#home');
 assert.equal(back?.querySelector('svg')?.getAttribute('data-icon'),'back');
 assert.equal(page.querySelector('[data-settings-heading]')?.textContent,'This device');
 assert.equal(page.querySelector('[data-display-preference] option[selected]')?.getAttribute('value'),'panel');
 assert.equal(page.querySelectorAll('[data-settings-heading]').length,1);
 assert.equal(page.querySelector('[data-service-settings]'),null);
 assert.equal(page.querySelector('[data-config-export]'),null);
 assert.equal(page.querySelector('.settings-section-nav')?.getAttribute('aria-label'),'Settings sections');
 assert.deepEqual([...page.querySelectorAll('.settings-section-nav a')].map(link=>link.getAttribute('href')),
  ['#settings/device','#settings/service','#settings/health','#settings/backup','#settings/account','#settings/maintenance','#settings/developer']);
 assert.equal(page.querySelector('[href="#settings/device"]')?.getAttribute('aria-current'),'page');

 const service=parseMarkup(renderSettingsPage({...base,view:'service'}));
 assert.equal(service.querySelector('[data-settings-heading]')?.textContent,'Service');
 assert.match(service.querySelector('.settings-service-config')?.textContent||'',/hosted demo is read-only/i);
 assert.equal(service.querySelector('[data-service-settings]'),null);
 assert.match(service.querySelector('[data-setting="simulator_enabled"]')?.textContent||'',/Managed by deployment/);
 assert.match(service.querySelector('[data-setting="simulator_enabled"]')?.textContent||'',/SOMARIS_SIMULATOR/);
 assert.equal(service.querySelector('.settings-advanced')?.hasAttribute('open'),false);

 const health=parseMarkup(renderSettingsPage({...base,view:'health',lastCheckedAt:new Date().toISOString()}));
 assert.equal(health.querySelector('[data-settings-heading]')?.textContent,'System health');
 assert.match(health.querySelector('.settings-health-card')?.textContent||'',/Simulator available/);
 assert.doesNotMatch(health.textContent||'',/Everything is working/);
 assert.match(health.querySelector('.settings-setup-checks')?.textContent||'',/not used in this demo/i);
 assert.doesNotMatch(health.querySelector('.settings-setup-checks')?.textContent||'',/Network access/);
 const warning=parseMarkup(renderSettingsPage({...base,demoMode:false,view:'health',diagnostics:{demo_mode:false,scanner:{adapter_available:true}},setupChecks:{checks:[
  {key:'network_scope',label:'Network access',status:'local_only' as const,message:'Published on localhost'},
  {key:'dbus',label:'D-Bus socket',status:'attention' as const,message:'Missing socket'},
 ]},lastCheckedAt:new Date().toISOString(),setupChecksCheckedAt:new Date().toISOString()}));
 assert.match(warning.querySelector('.settings-health-card')?.textContent||'',/Service setup problem/);
 assert.match(warning.querySelector('.settings-section-nav a[aria-current="page"]')?.textContent||'',/Needs attention/);
 assert.equal(warning.querySelector('.setup-checks article')?.getAttribute('data-check-status'),'attention');
 assert.match(warning.querySelector('.settings-network-note')?.textContent||'',/does not authenticate requests to the physical blind-control API/i);
 assert.match(warning.querySelector('.settings-network-note a')?.getAttribute('href')||'',/#api$/);
});

test('health distinguishes unknown publishing configuration and independent check freshness',async()=>{
 const {renderSettingsPage}=await import('../settings-page.mjs');
 const diagnosticsCheckedAt=new Date(Date.now()-2000).toISOString();
 const setupChecksCheckedAt=new Date(Date.now()-1000).toISOString();
 const page=parseMarkup(renderSettingsPage({
  themePreference:'auto',displayPreference:'auto',demoMode:false,
  diagnostics:{demo_mode:false,scanner:{adapter_available:true}},simulators:null,managedCount:0,
  serviceError:null,serverSettings:null,serverSettingsError:null,adminAuth:null,adminAuthError:null,
  setupChecks:{checks:[
   {key:'dbus',label:'D-Bus system socket',status:'ok',message:'Socket path exists.'},
   {key:'bluetooth',label:'BlueZ adapter',status:'ok',message:'Adapter available.'},
   {key:'data_directory',label:'Persistent data directory',status:'ok',message:'Writable.'},
   {key:'network_scope',label:'Network access',status:'unknown',message:'Published host address not reported.'},
  ]} as never,
  view:'health',
  diagnosticsCheckedAt,
  setupChecksCheckedAt,
 } as Parameters<typeof renderSettingsPage>[0]));
 const summary=page.querySelector('.settings-health-card')?.textContent||'';
 assert.match(summary,/Publishing configuration unconfirmed/);
 assert.equal(page.querySelector('[data-freshness="service-status"]')?.getAttribute('datetime'),diagnosticsCheckedAt);
 assert.equal(page.querySelector('[data-freshness="setup-checks"]')?.getAttribute('datetime'),setupChecksCheckedAt);
 assert.match(page.querySelector('[data-check-status="unknown"]')?.textContent||'',/Not reported/);
});

test('health treats missing freshness as unverified, local-only as informational, and failed setup checks as bad',async()=>{
 const {renderSettingsPage}=await import('../settings-page.mjs');
 const base={
  themePreference:'auto' as const,displayPreference:'desktop' as const,demoMode:false,
  diagnostics:{demo_mode:false,scanner:{adapter_available:true}},simulators:null,managedCount:0,
  serviceError:null,serverSettings:null,serverSettingsError:null,adminAuth:null,adminAuthError:null,
  setupChecks:{checks:[
   {key:'dbus',label:'D-Bus system socket',status:'ok' as const,message:'Socket path exists.'},
   {key:'bluetooth',label:'BlueZ adapter',status:'ok' as const,message:'Adapter available.'},
   {key:'data_directory',label:'Persistent data directory',status:'ok' as const,message:'Writable.'},
   {key:'network_scope',label:'Network access',status:'local_only' as const,message:'Loopback bind configured.'},
  ]},view:'health' as const,
 };
 const unknownTime=parseMarkup(renderSettingsPage({...base,diagnosticsCheckedAt:'not-a-time',setupChecksCheckedAt:null}));
 assert.match(unknownTime.querySelector('.settings-health-card')?.textContent||'',/freshness unverified/i);
 const loopback=parseMarkup(renderSettingsPage({...base,diagnosticsCheckedAt:new Date().toISOString(),setupChecksCheckedAt:new Date().toISOString()}));
 assert.match(loopback.querySelector('.settings-health-card')?.textContent||'',/local-only bind configured/i);
 assert.match(loopback.querySelector('.settings-health-card')?.className||'',/settings-health-card--good/);
 assert.doesNotMatch(loopback.querySelector('.settings-section-nav a[href="#settings/health"]')?.textContent||'',/Needs attention/);
 const bad=parseMarkup(renderSettingsPage({...base,setupChecks:{checks:[
  {key:'dbus',label:'D-Bus system socket',status:'attention',message:'Missing socket.'},
  ...base.setupChecks.checks.slice(1),
 ]},diagnosticsCheckedAt:new Date().toISOString(),setupChecksCheckedAt:new Date().toISOString()}));
 assert.match(bad.querySelector('.settings-health-card')?.className||'',/settings-health-card--bad/);
 assert.match(bad.querySelector('.settings-section-nav a[href="#settings/health"]')?.textContent||'',/Needs attention/);
 const networkRisk=parseMarkup(renderSettingsPage({...base,setupChecks:{checks:[
  ...base.setupChecks.checks.slice(0,3),
  {key:'network_scope',label:'Network access',status:'attention',message:'Non-loopback address configured.'},
 ]},diagnosticsCheckedAt:new Date().toISOString(),setupChecksCheckedAt:new Date().toISOString()}));
 assert.match(networkRisk.querySelector('.settings-health-card')?.textContent||'',/Network exposure needs review/);
 assert.match(networkRisk.querySelector('.settings-health-card')?.className||'',/settings-health-card--warn/);
});

test('health does not report Bluetooth unavailable when hardware checks do not apply',async()=>{
 const {renderSettingsPage}=await import('../settings-page.mjs');
 const page=parseMarkup(renderSettingsPage({
  themePreference:'auto',displayPreference:'auto',demoMode:false,
  diagnostics:{demo_mode:false,scanner:{adapter_available:false}},simulators:null,managedCount:0,
  serviceError:null,serverSettings:null,serverSettingsError:null,adminAuth:null,adminAuthError:null,
  setupChecks:{checks:[
   {key:'dbus',label:'D-Bus system socket',status:'not_applicable',message:'Bluetooth integration disabled.'},
   {key:'bluetooth',label:'BlueZ adapter',status:'not_applicable',message:'Bluetooth integration disabled.'},
   {key:'data_directory',label:'Persistent data directory',status:'ok',message:'Writable.'},
   {key:'network_scope',label:'Network access',status:'local_only',message:'Loopback bind configured.'},
  ]},
  view:'health',
 }));
 assert.match(page.querySelector('.settings-bluetooth')?.textContent||'',/Bluetooth is not used in this service mode/);
 assert.doesNotMatch(page.querySelector('.settings-bluetooth')?.textContent||'',/adapter is reported unavailable/i);
});

test('demo health ignores host-only setup failures while real service failures remain visible',async()=>{
 const {renderSettingsPage}=await import('../settings-page.mjs');
 const setupChecks={checks:[
  {key:'bluetooth',label:'Bluetooth connection',status:'not_configured' as const,message:'No host adapter configured.'},
  {key:'dbus',label:'D-Bus socket',status:'attention' as const,message:'No host socket found.'},
 ]};
 const demo=parseMarkup(renderSettingsPage({
  themePreference:'auto',displayPreference:'auto',demoMode:true,
  diagnostics:{demo_mode:true,simulator_ready:true},simulators:null,managedCount:4,
  serviceError:null,serverSettings:null,serverSettingsError:null,adminAuth:null,adminAuthError:null,
  setupChecks,view:'health',diagnosticsCheckedAt:new Date().toISOString(),setupChecksCheckedAt:new Date().toISOString(),
 }));
 assert.match(demo.querySelector('.settings-health-card')?.textContent||'',/Simulator available/);
 assert.equal(Boolean(demo.querySelector('.health-problem-count')),false);
 assert.equal(Boolean(demo.querySelector('.setup-checks article')),false);
 assert.match(demo.querySelector('.settings-setup-checks')?.textContent||'',/not used in this demo/i);

 const live=parseMarkup(renderSettingsPage({
  themePreference:'auto',displayPreference:'auto',demoMode:false,
  diagnostics:{demo_mode:false,scanner:{adapter_available:true}},simulators:null,managedCount:0,
  serviceError:null,serverSettings:null,serverSettingsError:null,adminAuth:null,adminAuthError:null,
  setupChecks,view:'health',diagnosticsCheckedAt:new Date().toISOString(),setupChecksCheckedAt:new Date().toISOString(),
 }));
 assert.match(live.querySelector('.settings-health-card')?.textContent||'',/Service setup problem/);
 assert.match(live.querySelector('.health-problem-count')?.textContent||'',/2 checks need attention/);
 assert.equal(live.querySelectorAll('.setup-checks article').length,2);
});

test('health distinguishes reported adapter absence from unknown hardware applicability',async()=>{
 const {renderSettingsPage}=await import('../settings-page.mjs');
 const page=parseMarkup(renderSettingsPage({
  themePreference:'auto',displayPreference:'auto',demoMode:false,
  diagnostics:{demo_mode:false,scanner:{adapter_available:false}},simulators:null,managedCount:0,
  serviceError:null,serverSettings:null,serverSettingsError:null,adminAuth:null,adminAuthError:null,
  setupChecks:null,view:'health',
 }));
 const status=page.querySelector('.settings-bluetooth')?.textContent||'';
 assert.match(status,/A BlueZ adapter is not reported available/);
 assert.match(status,/setup checks have not confirmed whether Bluetooth is applicable/i);
});

test('account, service, backup and maintenance remain separated while service settings stay guarded',async()=>{
 const {renderSettingsPage}=await import('../settings-page.mjs');
 const setting=<T,>(value:T,source:'env'|'file'|'default'='default',locked=false,requires_restart=false)=>({value,default:value,source,locked,requires_restart,constraints:[]});
 const serverSettings:SettingsSnapshot={values:{
  simulator_enabled:setting(true),allowed_origins:setting([]),log_level:setting('info'),history_api_enabled:setting(false),
  history_retention:setting(50000),queue_max_outstanding:setting(1000),queue_max_queued_per_device:setting(32),
  adapter_concurrency:setting(1,'default',false,true),adapter_scan_window_ms:setting(1000),queue_wait_timeout_seconds:setting(120),
 },pending_restart:[]};
 const base={themePreference:'auto',displayPreference:'auto',demoMode:false,diagnostics:null,simulators:null,managedCount:0,serviceError:null,serverSettings,serverSettingsError:null,adminAuthError:null,setupChecks:null};
 const locked=parseMarkup(renderSettingsPage({...base,view:'account',adminAuth:{configured:false,authenticated:false,setup_required:true}}));
 assert.equal(locked.querySelector('[data-admin-setup] input[name="code"]')!==null,true);
 assert.equal(locked.querySelector<HTMLInputElement>('[data-admin-setup] input[name="passphrase"]')?.dataset.codepointMin,'10');
 assert.match(locked.querySelector('.settings-auth')?.textContent||'',/Symbols and character types are not required/);
 assert.equal(locked.querySelector('[data-service-settings] input'),null);
 assert.equal(locked.querySelector('[data-admin-change-passphrase]'),null);
 const signIn=parseMarkup(renderSettingsPage({...base,view:'account',adminAuth:{configured:true,authenticated:false,setup_required:false}}));
 assert.equal(signIn.querySelector<HTMLInputElement>('[data-admin-login] input[name="passphrase"]')?.hasAttribute('minlength'),false);
 assert.equal(signIn.querySelector<HTMLInputElement>('[data-admin-login] input[name="passphrase"]')?.getAttribute('maxlength'),'512');
 const open=parseMarkup(renderSettingsPage({...base,view:'service',adminAuth:{configured:true,authenticated:true,setup_required:false}}));
 assert.equal(open.querySelector('[data-service-settings] input[type="checkbox"][name="simulator_enabled"]')?.getAttribute('name'),'simulator_enabled');
 assert.equal(open.querySelector('[data-service-settings] input[name="adapter_scan_window_ms"]')?.getAttribute('max'),'10000');
 assert.equal(open.querySelector('[data-service-save]')?.hasAttribute('disabled'),true);
 assert.equal(open.querySelector('[data-action="settings-reset"]'),null);
 assert.equal(open.querySelector('[data-action="service-restart"]'),null);
 assert.equal(open.querySelector('[data-config-export]'),null);
 assert.equal(open.querySelector('.settings-advanced')?.hasAttribute('open'),false);
 const backup=parseMarkup(renderSettingsPage({...base,view:'backup',adminAuth:{configured:true,authenticated:true,setup_required:false},portableConfigSourceMode:'url'}));
 assert.ok(backup.querySelector('[data-config-export]'));
 assert.ok(backup.querySelector('[data-config-import-file]'));
 assert.ok(backup.querySelector('[data-config-preview]'));
 assert.equal(backup.querySelector('#config-source-url')?.hasAttribute('checked'),true);
 assert.match(backup.textContent||'',/does not restore physical device assignments/i);
 const maintenance=parseMarkup(renderSettingsPage({...base,view:'maintenance',adminAuth:{configured:true,authenticated:true,setup_required:false}}));
 assert.equal(maintenance.querySelector('[data-action="settings-reset"]')!==null,true);
 assert.equal(maintenance.querySelector('[data-action="service-restart"]')!==null,true);
 assert.match(maintenance.textContent||'',/restart policy or supervisor/);
 const account=parseMarkup(renderSettingsPage({...base,view:'account',adminAuth:{configured:true,authenticated:true,setup_required:false}}));
 assert.equal(account.querySelector<HTMLInputElement>('[data-admin-change-passphrase] input[name="current_passphrase"]')?.getAttribute('autocomplete'),'current-password');
 assert.equal(account.querySelector<HTMLInputElement>('[data-admin-change-passphrase] input[name="new_passphrase"]')?.dataset.codepointMin,'10');
 assert.equal(account.querySelector<HTMLInputElement>('[data-admin-change-passphrase] input[name="confirm_new_passphrase"]')?.getAttribute('autocomplete'),'new-password');
});

test('editable service settings keep field labels, help text, and inactive state attached',async()=>{
 const {renderSettingsPage}=await import('../settings-page.mjs');
 const setting=<T,>(value:T)=>({value,default:value,source:'default' as const,locked:false,requires_restart:false,constraints:[]});
 const serverSettings:SettingsSnapshot={values:{
  simulator_enabled:setting(true),allowed_origins:setting([]),log_level:setting('info'),history_api_enabled:setting(false),
  history_retention:setting(50000),queue_max_outstanding:setting(1000),queue_max_queued_per_device:setting(32),
  adapter_concurrency:setting(1),adapter_scan_window_ms:setting(1000),queue_wait_timeout_seconds:setting(120),
 },pending_restart:[]};
 const page=parseMarkup(renderSettingsPage({
  themePreference:'auto',displayPreference:'auto',demoMode:false,diagnostics:null,simulators:null,managedCount:0,
  serviceError:null,serverSettings,serverSettingsError:null,adminAuth:{configured:true,authenticated:true,setup_required:false},
  adminAuthError:null,setupChecks:null,view:'service',
 }));
 const origins=page.querySelector<HTMLInputElement>('#setting-allowed_origins');
 assert.equal(origins?.getAttribute('type'),'text');
 assert.equal(origins?.getAttribute('aria-labelledby'),'setting-label-allowed_origins');
 assert.equal(origins?.getAttribute('aria-describedby'),'setting-help-allowed_origins');
 assert.equal(page.querySelector<HTMLSelectElement>('#setting-log_level')?.value,'info');
 assert.equal(page.querySelector<HTMLInputElement>('#setting-history_retention')?.disabled,true);
 assert.equal(page.querySelector('[data-setting="history_retention"]')?.getAttribute('data-inactive'),'true');
 assert.equal(page.querySelector('[data-service-settings] input[name="adapter_scan_window_ms"]')?.getAttribute('max'),'10000');
 assert.equal(page.querySelector('[data-service-settings] input[name="adapter_scan_window_ms"]')?.getAttribute('aria-describedby'),'setting-help-adapter_scan_window_ms setting-unit-adapter_scan_window_ms');
});

test('backup uses the explicit preview-ready state instead of preview object presence',async()=>{
 const {renderSettingsPage}=await import('../settings-page.mjs');
 const preview:PortableConfigPreview={
  setting_changes:[{key:'log_level',current:'info',imported:'debug',requires_restart:false}],
  rooms_added:[],rooms_renamed:[],skipped_environment_settings:[],pending_restart:[],
 };
 const options={
  themePreference:'auto',displayPreference:'auto',demoMode:false,diagnostics:null,simulators:null,managedCount:0,
  serviceError:null,serverSettings:null,serverSettingsError:null,
  adminAuth:{configured:true,authenticated:true,setup_required:false},adminAuthError:null,setupChecks:null,
  view:'backup' as const,portableConfigPreview:preview,portableConfigPreviewReady:false,portableConfigCanApply:false,
 };
 const backup=parseMarkup(renderSettingsPage(options));
 assert.equal(backup.querySelector('[data-config-preview-ready]'),null);
 assert.equal(backup.querySelector('.portable-config-preview'),null);
});

test('battery and relative-time primitives show the last reading without cached jargon or duplicate info controls',()=>{
 const now=Date.parse('2026-11-19T12:00:00.000Z');
 const battery=parseMarkup(renderBatteryReading({battery:{status:'unavailable',percent_estimate:76,voltage_mv:3980,observed_at:'2026-11-19T10:00:00.000Z'},now}));
 assert.equal(battery.querySelector('[data-icon="battery"]')!==null,true);
 assert.match(battery.textContent||'',/76%/);
 assert.match(battery.textContent||'',/Battery reading 2 h ago/);
 assert.equal(battery.querySelector('button'),null);
 assert.equal(battery.querySelector('[popover]'),null);
 assert.doesNotMatch(battery.textContent||'',/cached/i);
 const time=parseMarkup(renderRelativeTime('2026-11-19T11:58:00.000Z',now)).querySelector('time');
 assert.equal(time?.textContent,'2 min ago');
 assert.ok(time?.getAttribute('title'));
});

test('reusable choice field renders a labelled native select with selected option',()=>{
 const root=parseMarkup(renderChoiceField({
  id:'mobile-blind-select',label:'Choose a blind',name:'blind',selectedValue:'blind-2',
  options:[{value:'blind-1',label:'Hallway'},{value:'blind-2',label:'Bedroom Left'}],
  dataAttribute:'data-mobile-blind-picker',
 }));
 const select=root.querySelector<HTMLSelectElement>('#mobile-blind-select');
 assert.ok(select);
 assert.equal(select.getAttribute('data-mobile-blind-picker'),'');
 assert.equal(root.querySelector('.choice-field > span')?.textContent,'Choose a blind');
 assert.deepEqual([...select.options].map(option=>[option.value,option.textContent,option.selected]),[
  ['blind-1','Hallway',false],['blind-2','Bedroom Left',true],
 ]);
});

test('activity section describes the retained window, hides the empty count, and labels its utility toggle',()=>{
 const empty=parseMarkup(renderActivitySection({count:0,expanded:true,listMarkup:'<p>Changes you make will show up here.</p>'}));
 assert.equal(empty.querySelector('h2')?.textContent,'Last 30 changes');
 assert.equal(empty.querySelector('.count'),null);
 assert.equal(empty.querySelector('p')?.textContent,'Changes you make will show up here.');
 assert.equal(empty.querySelector('[data-action="activity-toggle"]')?.textContent?.trim(),'Hide');
 const filled=parseMarkup(renderActivitySection({count:4,expanded:false,listMarkup:'<ol></ol>'}));
 assert.equal(filled.querySelector('.count')?.textContent,'4 changes');
 assert.equal(filled.querySelector('[data-action="activity-toggle"]')?.textContent?.trim(),'Show');
 const singular=parseMarkup(renderActivitySection({count:1,expanded:true,listMarkup:'<ol></ol>'}));
 assert.equal(singular.querySelector('.count')?.textContent,'1 change');
 const filtered=parseMarkup(renderActivitySection({count:8,filteredCount:3,filter:'movement',expanded:true,listMarkup:'<ol></ol>'}));
 assert.equal(filtered.querySelectorAll('.activity-filter').length,4);
 assert.equal(filtered.querySelector('[data-action="activity-filter:movement"]')?.getAttribute('aria-pressed'),'true');
 assert.equal(filtered.querySelector('.count')?.textContent,'3 of 8 changes');
 assert.equal(filtered.querySelector('[data-action="activity-toggle"]'),null);
});

test('batch confirmation lists the exact ready and excluded members in its scope',()=>{
 const root=parseMarkup(renderBatchScopeConfirmation({
  action:'close',roomId:'room-1',roomName:'Office',targetIds:['a','b'],
  expectedReadyIds:['a'],readyTargets:[{id:'a',label:'Office blind'}],
  excluded:[{id:'b',label:'Guest blind',reason:'stale'}],
 },'room~room-1'));
 assert.equal(root.querySelector('h2')?.textContent,'Close Office?');
 assert.deepEqual([...root.querySelectorAll('.batch-preview__ready li')].map(item=>item.textContent),['Office blind']);
 assert.deepEqual([...root.querySelectorAll('.batch-preview__excluded li')].map(item=>item.textContent),['Guest blind · stale observation']);
 assert.equal(root.querySelector('[data-action="batch-scope-confirm:room~room-1"]')?.textContent?.trim(),'Close room');
});

test('batch confirmation leaves Cancel available when no targets are ready',()=>{
 const root=parseMarkup(renderBatchScopeConfirmation({
  action:'open',targetIds:['blind-1'],expectedReadyIds:[],readyTargets:[],
  excluded:[{id:'blind-1',label:'Hallway',reason:'unavailable'}],
 },'global'));
 assert.equal(root.querySelector('[data-action="batch-scope-confirm:global"]')?.hasAttribute('disabled'),true);
 assert.equal(root.querySelector('[data-action="batch-action-cancel"]')?.hasAttribute('disabled'),false);
 const offline=parseMarkup(renderBatchScopeConfirmation({action:'close',targetIds:['blind-1'],expectedReadyIds:['blind-1'],readyTargets:[{id:'blind-1',label:'Hallway'}],excluded:[]},'global',true));
 assert.equal(offline.querySelector('[data-action="batch-scope-confirm:global"]')?.hasAttribute('disabled'),true);
 assert.equal(offline.querySelector('[data-action="batch-action-cancel"]')?.hasAttribute('disabled'),false);
});

test('service health summary has a plain-language lead and demo-only details can be grouped',()=>{
 const page=parseMarkup(renderServiceHealthSummary({summary:'Everything is working',fields:[{label:'Simulated blinds',value:4}],notUsedMarkup:renderInfoGrid([{label:'Bluetooth adapter',value:'Not used in demo'}])}));
 assert.equal(page.querySelector('.service-health__summary')?.textContent,'Everything is working');
 assert.equal(page.querySelector('.service-health__details .info-item strong')?.textContent,'4');
 assert.equal(page.querySelector('details summary')?.textContent,'Not used in demo');
});

test('dark muted and footer token colors exceed AA text contrast',()=>{
 const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
 const token=(name:string)=>css.match(new RegExp(`${name}:(#[0-9a-fA-F]{6})`))?.[1]||'';
 const luminance=(hex:string)=>{
  const channels=[1,3,5].map(index=>parseInt(hex.slice(index,index+2),16)/255).map(value=>value<=.04045?value/12.92:((value+.055)/1.055)**2.4);
  return channels[0]!*0.2126+channels[1]!*0.7152+channels[2]!*0.0722;
 };
 const ratio=(foreground:string,background:string)=>{const [high,low]=[luminance(foreground),luminance(background)].sort((a,b)=>b-a);return(high+.05)/(low+.05);};
 const background=token('--token-bg');
 assert.ok(ratio(token('--token-muted'),background)>=4.5);
 assert.ok(ratio(token('--token-footer'),background)>=4.5);
});

test('shared control tokens replace invalid slider CSS and panel size patches',()=>{
 const style=readFileSync(new URL('../style.css',import.meta.url),'utf8');
 const components=readFileSync(new URL('../components.css',import.meta.url),'utf8');
 const panel=readFileSync(new URL('../panel.css',import.meta.url),'utf8');
 assert.match(style,/--control-target-size:44px/);
 assert.match(style,/--status-indicator-size:32px/);
 assert.doesNotMatch(style,/aria-valuenow\s*:/);
 assert.match(components,/\.icon-button,\.topbar-icon-button\{width:var\(--control-target-size\)/);
 assert.doesNotMatch(panel,/\.icon-button\s*\{\s*(?:width|height):|\.topbar-add\s*\{[^}]*\b(?:width|height):|\.status-indicator\s*\{[^}]*\b(?:width|height):/);
 assert.match(components,/\.snackbar--info/);
});

test('topbar reuses named icon controls for settings, theme, reset, and refresh', () => {
  const panel = renderTopbarActions({blindCount:3, panelMode:true, demoMode:true});
  assert.doesNotMatch(panel, /topbar-device-count/);
  assert.doesNotMatch(panel,/data-action="add"/);
  assert.doesNotMatch(panel,/Demo/);
  assert.doesNotMatch(panel, /layout-mode-toggle|layout-cycle/);
  assert.doesNotMatch(panel, /data-theme-preference/);
  assert.doesNotMatch(panel, /id="layout-menu"|id="theme-menu"|More themes/);
  assert.doesNotMatch(panel, /data-action="refresh"|data-action="demo-reset"/);
  const regular=renderTopbarActions({panelMode:false});
  assert.doesNotMatch(regular,/data-action="settings"/);
  assert.match(renderTopbarActions({panelMode:false,demoMode:true}),/Demo/);
  const mobile=renderTopbarActions({mobileMode:true});
  assert.doesNotMatch(mobile,/data-action="settings"/);
  assert.match(mobile,/data-action="add"/);
  assert.doesNotMatch(renderTopbarActions({mobileMode:true,demoMode:true}),/data-action="add"/);

  const regularWithManyBlinds=renderTopbarActions({blindCount:3,panelMode:false});
  assert.doesNotMatch(regularWithManyBlinds, /topbar-device-count/);
  assert.match(regularWithManyBlinds, /data-action="add"/);
  assert.match(regularWithManyBlinds, /data-icon="add"/);
  assert.match(regularWithManyBlinds, />Add a blind<\/span>/);
});

test('compact navigation exposes all primary routes through a labelled disclosure',()=>{
 const home=parseMarkup(renderPanelNavigation('home'));
 assert.equal(home.querySelector('summary')?.textContent,'MenuClose');
 assert.equal(home.querySelector('summary')?.getAttribute('role'),'button');
 assert.equal(home.querySelector('summary')?.getAttribute('aria-label'),'Open navigation menu');
 assert.deepEqual([...home.querySelectorAll('nav a')].map(link=>link.getAttribute('href')),['#home','#rooms','#activity','#settings']);
 assert.equal(home.querySelector('[data-action="add"]'),null);
 assert.ok(home.querySelector('[data-action="refresh"]'));
 assert.equal(home.querySelector('[data-theme-preference]'),null);
 assert.deepEqual([...home.querySelectorAll('.panel-navigation-tile[aria-current="page"]')].map(link=>link.textContent?.trim()),['Blinds']);
});

test('panel refresh control reserves a bounded live status and keeps retry available',()=>{
 const refresh=parseMarkup(renderPanelRefreshControl({deviceId:'blind-1',label:'Bedroom blind',feedback:{state:'error',message:'Could not refresh Bedroom blind: the status request timed out.'}}));
 const status=refresh.querySelector('[data-panel-refresh-status]');
 const button=refresh.querySelector<HTMLButtonElement>('[data-action="refresh-blind:blind-1"]');
 assert.equal(status?.getAttribute('role'),'status');
 assert.equal(status?.getAttribute('aria-live'),'polite');
 assert.match(status?.textContent||'',/status request timed out/);
 assert.equal(button?.getAttribute('aria-label'),'Refresh status for Bedroom blind');
 assert.equal(button?.disabled,false);
 const loading=parseMarkup(renderPanelRefreshControl({deviceId:'blind-1',label:'Bedroom blind',feedback:{state:'loading',message:'Refreshing status for Bedroom blind.'}}));
 assert.equal(loading.querySelector<HTMLButtonElement>('button')?.disabled,true);
 assert.equal(loading.querySelector('.panel-refresh-slot')?.getAttribute('data-refresh-state'),'loading');
});

test('Panel navigation options no longer advertise a theme control',()=>{
 // @ts-expect-error Theme is a Panel Settings control, not a menu option.
 renderPanelNavigation('home',{themePreference:'dark'});
});

test('desktop navigation uses native links and marks every primary route',()=>{
 const nav=parseMarkup(renderDesktopTabs('details/bedroom'));
 const navigation=nav.querySelector('nav');
 assert.equal(navigation?.getAttribute('aria-label'),'Main navigation');
 assert.deepEqual([...navigation?.querySelectorAll('a')||[]].map(link=>link.getAttribute('href')),['#home','#activity','#rooms','#settings']);
 assert.equal(navigation?.querySelector('[href="#home"]')?.getAttribute('aria-current'),'page');
 assert.equal(navigation?.querySelector('[href="#activity"]')?.getAttribute('aria-current'),null);
});

test('room-aware labels remove repeated room prefixes without changing a room-only name',()=>{
 assert.equal(blindLabelWithoutRoom('Bedroom — Bedroom blackout','Bedroom'),'blackout');
 assert.equal(blindLabelWithoutRoom('Bedroom Main Window','Bedroom'),'Main Window');
 assert.equal(blindLabelWithoutRoom('Bedroom','Bedroom'),'Bedroom');
 assert.equal(blindLabelWithoutRoom('Office Main Window','Bedroom'),'Office Main Window');
});

test('panel menu keeps an accessible demo reset button when the banner is compacted away', () => {
  const panel = renderPanelNavigation('home',{demoMode:true});
  const reset = parseMarkup(panel).querySelector('[data-action="demo-reset"]');
  assert.ok(reset);
  assert.equal(reset.textContent?.trim(),'Reset demo');
  assert.equal(reset.querySelector('svg')?.getAttribute('data-icon'),'reset');
  assert.equal(reset.getAttribute('title'),'Reset demo');
});

test('compact cards avoid a redundant source badge and ready checkmark',()=>{
 for(const [isSimulated,label] of [[true,'Demo'],[false,'Hardware']] as const){
  const root=parseMarkup(renderBlindCard({
   id:'blind-1',label:'Hallway',isSimulated,availabilityLabel:'Online',availabilityStatus:'ready',positionPercent:50,movementStatus:'at_target',panelMode:true,
   controlsMarkup:renderBlindActions({deviceId:'blind-1',blindLabel:'Hallway',panelMode:true}),
  }));
  assert.equal(root.querySelector('.card-source'),null);
  assert.equal(root.querySelector('.status-indicator'),null);
 }
});

test('compact cards show room identity when duplicate blind names appear in different rooms',()=>{
 const card=(room:string)=>parseMarkup(renderBlindCard({
  id:room,label:'Main Window',room,isSimulated:true,availabilityLabel:'Online',positionPercent:50,
  movementStatus:'at_target',panelMode:true,
  controlsMarkup:renderBlindActions({deviceId:room,blindLabel:'Main Window',panelMode:true}),
 }));
 const bedroom=card('Bedroom');
 const living=card('Living Room');
 assert.equal(bedroom.querySelector('.card-title')?.textContent,'Main Window');
 assert.equal(living.querySelector('.card-title')?.textContent,'Main Window');
 assert.equal(bedroom.querySelector('.room-label')?.textContent,'Bedroom');
 assert.equal(living.querySelector('.room-label')?.textContent,'Living Room');
});

test('desktop overview keeps movement actions visible and expands the full position slider',()=>{
 const card=parseMarkup(renderBlindCard({
  id:'blind-1',label:'Hallway',availabilityLabel:'Online',positionPercent:50,targetPositionPercent:30,movementStatus:'closing',supportsPosition:true,desktopOverview:true,
  controlsMarkup:renderBlindActions({deviceId:'blind-1',blindLabel:'Hallway',supportsPosition:true,positionClosedPercent:30,positionDisclosure:true}),
 }));
 assert.ok(card.querySelector('[data-action="command:open:blind-1"]'));
 assert.ok(card.querySelector('[data-action="command:stop:blind-1"]'));
 assert.ok(card.querySelector('[data-action="command:close:blind-1"]'));
 assert.equal(card.querySelector('.position-disclosure input[type="range"]')?.closest('details')?.querySelector('summary')?.textContent?.includes('Set position'),true);
 assert.deepEqual([...card.querySelectorAll('.position-readout__value')].map(value=>value.textContent),['50% open','70% open']);
});

test('room-aware cards show their room label inside their own room section', () => {
  // Contract: UI-ROOM-01 in docs/test-contracts.md.
  const markup = renderBlindCard({
    id:'demo-living', label:'Living Room — Main Window', room:'Living Room', isSimulated:true,
    lastSeen:'', availabilityLabel:'Online', positionPercent:75, showRoom:true,
    movementStatus:'at_target', controlsMarkup:renderBlindActions({
      deviceId:'demo-living', blindLabel:'Living Room — Main Window',
    }),
  });
  const card = parseMarkup(markup);
  assert.equal(card.querySelector('.card-title')?.textContent, 'Main Window');
  assert.equal(card.querySelector('.room-label')?.textContent, 'Living Room');
  assert.equal(card.querySelector('.device-kind'), null);
  assert.equal(card.querySelector('.last-seen'), null);
  assert.equal(card.querySelector('.card-title-chevron'),null);
  assert.equal(card.querySelector('.blind-state__label')?.textContent, 'Partially open');
  const caseVariant = parseMarkup(renderBlindCard({
    id:'demo-living-side', label:'living room - Side Window', room:'Living Room', isSimulated:true,
    lastSeen:'', availabilityLabel:'Online', positionPercent:50,
    movementStatus:'at_target', controlsMarkup:'',
  }));
  assert.equal(caseVariant.querySelector('.card-title')?.textContent, 'Side Window');
  const bedroomCard=renderBlindCard({
    id:'bedroom',label:'Blackout Blind',room:'Bedroom',showRoom:true,availabilityLabel:'Online',positionPercent:0,
    movementStatus:'at_target',controlsMarkup:'',
  });
  const collection=parseMarkup(renderRoomCollection({groupsMarkup:renderRoomSection({room:'Bedroom',cardsMarkup:bedroomCard})+renderRoomSection({room:'Living Room',cardsMarkup:markup})}));
  assert.equal(collection.querySelectorAll('.room-group__grid').length,2);
  assert.equal(collection.querySelector('.room-group[data-room-group="Bedroom"] .card')?.getAttribute('data-device-card'),'bedroom');
  assert.equal(collection.querySelector('.room-group[data-room-group="Living Room"] .card')?.getAttribute('data-device-card'),'demo-living');
  assert.deepEqual([...collection.querySelectorAll('.room-heading')].map(heading=>heading.textContent),['Bedroom','Living Room']);
  assert.deepEqual(
    [...card.querySelectorAll('.controls button')].map(button => [
      button.getAttribute('aria-label'), button.getAttribute('data-action'),
    ]),
    [
      ['Open Living Room — Main Window', 'command:open:demo-living'],
      ['Stop Living Room — Main Window', 'command:stop:demo-living'],
      ['Close Living Room — Main Window', 'command:close:demo-living'],
    ],
  );
});

test('room picker offers Unassigned, existing names, and a custom room field', () => {
  const picker = parseMarkup(renderRoomPicker({
    id:'blind-room',
    rooms:['Living Room','Study'],
    selectedRoom:'Study',
  }));
  const select = picker.querySelector<HTMLSelectElement>('[data-room-choice]');
  assert.ok(select);
  assert.deepEqual([...select.options].map(option => option.textContent), [
    'Unassigned','Living Room','Study','Create a room…',
  ]);
  assert.equal(select.options[2]?.getAttribute('selected'), '');
  assert.equal(select.getAttribute('aria-label'), 'Room');
  assert.deepEqual(select.getAttribute('aria-describedby')?.split(/\s+/), ['blind-room-hint','blind-room-error']);
  const custom = picker.querySelector<HTMLInputElement>('[name="room_custom"]');
  assert.equal(custom?.getAttribute('maxlength'), '40');
  assert.equal(custom?.getAttribute('aria-describedby'), 'blind-room-custom-error');
  assert.equal(custom?.closest('[data-room-custom-field]')?.hasAttribute('hidden'), true);
});

test('dashboard room group is a presentation component without management controls', () => {
  const group = parseMarkup(renderRoomGroup({room:'Unassigned'}));
  assert.equal(group.querySelector('.room-heading')?.textContent, 'Unassigned');
  assert.match(group.querySelector('[data-room-group]')?.getAttribute('data-room-group') || '', /Unassigned/);
  assert.equal(group.querySelector('[data-action]'), null);
  assert.equal(group.querySelector('.room-group__actions'), null);
});

test('room section renders allowlisted imported color and icon metadata',()=>{
 const room=parseMarkup(renderRoomSection({
  room:'Study',cardsMarkup:'',presentation:{display_order:2,color:'blue',icon:'home'},
 }));
 assert.equal(room.querySelector('[data-room-group]')?.getAttribute('aria-label'),'Study room');
 assert.equal(room.querySelector('[data-room-color="blue"]')?.textContent,'Study');
 assert.equal(room.querySelector('[data-icon="home"]')?.getAttribute('aria-hidden'),'true');
 assert.equal(room.querySelector('[data-room-order]')?.getAttribute('data-room-order'),'2');
});

test('panel home omits supporting sections while regular view retains activity and service', () => {
  assert.equal(renderHomeSupportingSections({panelMode:true, activityMarkup:'ACTIVITY', serviceMarkup:'SERVICE'}), '');
  assert.equal(
    renderHomeSupportingSections({panelMode:false, activityMarkup:'ACTIVITY', serviceMarkup:'SERVICE'}),
    'ACTIVITYSERVICE',
  );
});

test('info grid component supports both escaped values and reusable position markup', () => {
  const markup = renderInfoGrid([
    {label:'Availability', value:'Ready'},
    {label:'Position', contentMarkup:renderBlindStatus({positionPercent:25, movementStatus:'at_target', compact:true})},
  ]);
  assert.match(markup, /Availability/);
  assert.match(markup, /Ready/);
  assert.match(markup, /Partially open/);
  assert.match(markup, /75% open/);
  assert.match(renderInfoGrid([{label:'Name', value:'<Hallway>'}]), /&lt;Hallway&gt;/);
});

test('evidence and diagnostic primitives preserve accessible text and escape values',()=>{
 const timeline=renderEvidenceTimeline([{label:'Write acknowledged',detail:'<not movement>',at:'2026-12-26T10:00:00Z'}]);
 assert.match(timeline,/<ol/);
 assert.match(timeline,/&lt;not movement&gt;/);
 assert.match(timeline,/<time datetime="2026-12-26T10:00:00.000Z"/);
 const disclosure=renderDiagnosticDisclosure([{id:'digest',label:'Source SHA-256',value:'<hash>'}]);
 assert.match(disclosure,/<details/);
 assert.match(disclosure,/data-action="copy-diagnostic:digest"/);
 assert.match(disclosure,/&lt;hash&gt;/);
});
