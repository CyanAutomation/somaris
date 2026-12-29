import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {
  renderActivitySection,
  renderBlindCard,
  renderRoomSection,
  renderPanelNavigation,
  renderServiceSummary,
  renderTopbarActions,
  relativeTimeLabel,
} from '../components.mjs';
import {renderSettingsPage} from '../settings-page.mjs';
import type {SettingsSnapshot} from '../types.mjs';

function parseMarkup(markup:string) {
  return parseHTML(`<!doctype html><html><body><main id="fixture">${markup}</main></body></html>`)
    .document.querySelector('#fixture')!;
}

function setting<T>(value:T,source:'env'|'file'|'default'='default',locked=false,requires_restart=false,constraints:string[]=[]){
  return {value,default:value,source,locked,requires_restart,constraints};
}

function settings(simulatorEnabled=true,pending_restart:string[]=[],historyEnabled=false):SettingsSnapshot {
  return {
    values:{
      simulator_enabled:setting(simulatorEnabled,'env',true,true,['true','false']),
      allowed_origins:setting<string[]>([],'env',true,true,['comma-separated HTTP or HTTPS origins']),
      log_level:setting('info','default',false,true,['error','warn','info','debug']),
      history_api_enabled:setting(historyEnabled,'default',false,false,['true','false']),
      history_retention:setting(50000,'default',false,false,['100..500000 samples']),
      queue_max_outstanding:setting(1000,'env',true,true,['1..1000 commands']),
      queue_max_queued_per_device:setting(32,'env',true,true,['1..queue_max_outstanding commands']),
      adapter_concurrency:setting(1,'env',true,true,['1..64 operations']),
      adapter_scan_window_ms:setting(1000,'env',true,true,['100..10000 milliseconds']),
      queue_wait_timeout_seconds:setting(120,'env',true,true,['1..86400 seconds']),
    },
    pending_restart,
  };
}

const settingsBase={
  themePreference:'auto',displayPreference:'auto',demoMode:false,diagnostics:null,simulators:null,
  managedCount:0,serviceError:null,serverSettingsError:null,adminAuth:{configured:true,authenticated:true,setup_required:false},
  adminAuthError:null,setupChecks:null,
} as const;

test('desktop overview uses a compact noninteractive meter for the last reported position',()=>{
  const card=parseMarkup(renderBlindCard({
    id:'blind-1',label:'Bedroom blind',room:'Bedroom',lastSeen:'Last heard from 2 hr ago',
    availabilityLabel:'Online',availabilityStatus:'ready',positionPercent:35,movementStatus:'at_target',
    supportsPosition:true,desktopOverview:true,controlsMarkup:'',
  }));
  const meter=card.querySelector('[data-position-meter="blind-1"]');
  assert.equal(meter?.getAttribute('role'),'meter');
  assert.equal(meter?.getAttribute('aria-valuetext'),'65% open');
  assert.match(meter?.getAttribute('aria-label')||'',/last reported position/i);
  assert.equal(card.querySelector('[data-position-graphic]'),null);
  assert.equal(card.querySelector('[data-position-meter] input, [data-position-meter] button'),null);
});

test('desktop overview keeps the blind graphic when position control is unsupported',()=>{
  const card=parseMarkup(renderBlindCard({
    id:'blind-fixed',label:'Fixed blind',availabilityLabel:'Online',availabilityStatus:'ready',
    positionPercent:20,movementStatus:'at_target',supportsPosition:false,desktopOverview:true,controlsMarkup:'',
  }));
  const graphic=card.querySelector('.blind-art');
  assert.ok(graphic);
  assert.equal(graphic.getAttribute('aria-hidden'),'true');
  assert.equal(card.querySelector('[data-position-meter]'),null);
});

test('room sections expose stable room identity for grouped overview cards',()=>{
  const section=parseMarkup(renderRoomSection({
    room:'Bedroom',roomId:'room-bedroom',cardsMarkup:'<article class="card"></article>',
  }));
  assert.equal(section.querySelector('.room-group')?.getAttribute('data-room-id'),'room-bedroom');
  assert.equal(section.querySelectorAll('.room-heading').length,1);
});

test('home activity can link to all activity while keeping the retained total',()=>{
  const section=parseMarkup(renderActivitySection({
    count:30,expanded:true,listMarkup:'<ol><li>Recent change</li></ol>',
    heading:'Recent activity',viewAllHref:'#activity',
  }));
  assert.equal(section.querySelector('h2')?.textContent,'Recent activity');
  assert.equal(section.querySelector('.count')?.textContent,'30 changes');
  assert.equal(section.querySelector('a[href="#activity"]')?.textContent,'View all activity');
});

test('one-day age labels use singular wording',()=>{
  const now=Date.parse('2026-11-20T12:00:00.000Z');
  assert.equal(relativeTimeLabel('2026-11-19T12:00:00.000Z',now),'1 day ago');
});

test('service summary links to system health as its contextual destination',()=>{
  const summary=parseMarkup(renderServiceSummary('Somaris is connected'));
  assert.equal(summary.querySelector('a[href="#settings/health"]')?.textContent,'View system health');
  assert.equal(summary.querySelector('[data-action="settings"]'),null);
});

test('theme choices live in settings while the panel menu keeps navigation focused',()=>{
  const topbar=parseMarkup(renderTopbarActions({themePreference:'high-contrast'}));
  const select=topbar.querySelector<HTMLSelectElement>('[data-theme-preference]');
  assert.ok(select);
  assert.equal(select.getAttribute('aria-label'),'Theme');
  assert.equal(select.value,'high-contrast');
  assert.deepEqual([...select.options].map(option=>option.value),['auto','dark','light','high-contrast']);
  assert.equal(select.options[0]?.textContent,'Auto');
  assert.equal(topbar.querySelector('[data-action="theme-toggle"]'),null);
  const panelMenu=parseMarkup(renderPanelNavigation('home',{themePreference:'high-contrast'}));
  assert.equal(panelMenu.querySelector('[data-theme-preference]'),null);
  const settingsPage=parseMarkup(renderSettingsPage({...settingsBase,view:'device',panelMode:true,serverSettings:null}));
  assert.equal(settingsPage.querySelector('.settings-view [data-theme-preference] option')?.textContent,'Automatic');
  assert.equal(settingsPage.querySelector('.panel-device-management [data-action="add"]')?.getAttribute('aria-label'),'Add a blind');
});

test('service settings show readable limits once and explain inactive history retention',()=>{
  const service=parseMarkup(renderSettingsPage({...settingsBase,view:'service',serverSettings:settings()}));
  const history=service.querySelector('[data-setting="history_retention"]')!;
  assert.equal((history.textContent?.match(/History retention/g)||[]).length,1);
  assert.match(history.querySelector('.setting-help')?.textContent||'',/100 to 500,000 samples/i);
  assert.match(history.querySelector('.setting-help')?.textContent||'',/inactive while blind history is off/i);
  assert.match(history.querySelector('input')?.getAttribute('aria-describedby')||'',/setting-help-history_retention/);
  assert.equal(history.querySelector<HTMLInputElement>('input')?.disabled,true);
  assert.equal(history.querySelector('.field-number-unit__suffix')?.textContent,'samples');
  const managed=service.querySelector('[data-setting="queue_max_outstanding"]')!;
  assert.match(managed.querySelector('.setting-help')?.textContent||'',/1 to 1,000 commands/i);
  assert.match(managed.textContent||'',/Managed by deployment/);
  assert.equal(managed.querySelector('.setting-value')?.textContent,'1,000 commands');
  const active=parseMarkup(renderSettingsPage({...settingsBase,view:'service',serverSettings:settings(true,[],true)}));
  assert.equal(active.querySelector<HTMLInputElement>('#setting-history_retention')?.disabled,false);
  assert.equal(active.querySelector('[data-setting="history_retention"] .field-number-unit__suffix')?.textContent,'samples');
  const level=service.querySelector('[data-setting="log_level"] select')!;
  assert.match(level.getAttribute('aria-labelledby')||'',/setting-label-log_level/);
  assert.match(level.getAttribute('aria-describedby')||'',/setting-help-log_level/);
});

test('disabled simulator hides its navigation item but keeps a useful direct route',()=>{
  const options={...settingsBase,serverSettings:settings(false)};
  const service=parseMarkup(renderSettingsPage({...options,view:'service'}));
  assert.equal(service.querySelector('.settings-section-nav a[href="#settings/developer"]'),null);
  const developer=parseMarkup(renderSettingsPage({...options,view:'developer'}));
  assert.equal(developer.querySelector('[data-settings-heading]')?.textContent,'Developer');
  assert.match(developer.textContent||'',/Enable simulated blinds in Service/);
  assert.equal(developer.querySelector('.settings-view a[href="#settings/service"]')?.textContent,'Open Service settings');
});

test('restart is secondary unless a service setting is waiting for restart',()=>{
  const adminAuth=settingsBase.adminAuth;
  const idle=parseMarkup(renderSettingsPage({...settingsBase,view:'maintenance',serverSettings:settings(),adminAuth}));
  assert.ok(idle.querySelector('[data-action="service-restart"].secondary'));
  const pending=parseMarkup(renderSettingsPage({...settingsBase,view:'maintenance',serverSettings:settings(true,['log_level']),adminAuth}));
  assert.ok(pending.querySelector('[data-action="service-restart"].primary'));
});
