import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {renderAddDevicePage} from '../add-page.mjs';

const pageOptions={
 observations:[],
 managed:[],
 rooms:['Living Room'],
 demoMode:false,
 adapterAvailable:false,
 visibleCount:24,
};

test('add page offers manual LAN enrollment for both built-in Shelly drivers',()=>{
 const page=renderAddDevicePage(pageOptions);

 assert.match(page,/data-enroll-lan/);
 assert.match(page,/Shelly 2/);
 assert.match(page,/Shelly Plus RGBW PM/);
 assert.match(page,/name="base_url"/);
 assert.match(page,/name="component_id"/);
 assert.match(page,/private LAN IP/);
 assert.doesNotMatch(page,/SOMARIS_LAN_DRIVER_ALLOWED_ORIGINS/);
 assert.match(page,/Living Room/);
});

test('demo add page does not offer physical Shelly enrollment',()=>{
 const page=renderAddDevicePage({...pageOptions,demoMode:true});

 assert.doesNotMatch(page,/data-enroll-lan/);
 assert.doesNotMatch(page,/Shelly Plus RGBW PM/);
});

function parsePage(markup:string) {
 return parseHTML(`<!doctype html><html><body><main>${markup}</main></body></html>`).document.querySelector('main')!;
}

const now=Date.UTC(2026,11,13,20,20,0);

test('nearby devices are grouped by source with per-group counts',()=>{
 const root=parsePage(renderAddDevicePage({
  ...pageOptions,
  now,
  adapterAvailable:true,
  observations:[
   {id:'hardware-1',logical_id:'somaris-abc123def456',advertised_name:'Bedroom Right0',freshness:'fresh',last_seen_at:new Date(now-8_000).toISOString(),rssi_dbm:-62},
   {id:'hardware-2',logical_id:'somaris-abc123abc789',advertised_name:'Hallway blind',freshness:'fresh',last_seen_at:new Date(now-12_000).toISOString(),rssi_dbm:-71},
   {id:'simulator-1',logical_id:'simulator-1',advertised_name:'Somaris Simulator 1',is_simulated:true,freshness:'fresh',last_seen_at:new Date(now-2_000).toISOString()},
  ],
 }));

 const groups=[...root.querySelectorAll<HTMLElement>('[data-discovery-group]')];
 assert.deepEqual(groups.map(group=>group.querySelector('h2')?.textContent),['Nearby Bluetooth blinds','Nearby simulators']);
 assert.deepEqual(groups.map(group=>group.querySelector('[data-discovery-count]')?.textContent),['2 found','1 found']);
 assert.equal(groups[0]?.querySelectorAll('[data-discovery-card]').length,2);
 assert.equal(groups[1]?.querySelectorAll('[data-discovery-card]').length,1);
});

test('discovery groups without cards in the current page window are omitted',()=>{
 const root=parsePage(renderAddDevicePage({
  ...pageOptions,
  visibleCount:1,
  observations:[
   {id:'hardware-1',logical_id:'somaris-abc123',advertised_name:'Bedroom blind',freshness:'fresh'},
   {id:'simulator-1',logical_id:'simulator-1',advertised_name:'Somaris Simulator 1',is_simulated:true,freshness:'fresh'},
  ],
 }));

 assert.ok(root.querySelector('[data-discovery-group="bluetooth"]'));
 assert.equal(root.querySelector('[data-discovery-group="simulator"]')!==null,false);
 assert.doesNotMatch(root.textContent||'',/More devices in this group are available below/);
});

test('device cards preserve the detected name, suggest a clean display name, and show useful identity details',()=>{
 const root=parsePage(renderAddDevicePage({
  ...pageOptions,
  now,
  observations:[{
   id:'hardware-1',logical_id:'somaris-abc123def456',advertised_name:'Bedroom Right0',freshness:'fresh',
   last_seen_at:new Date(now-8_000).toISOString(),rssi_dbm:-62,
  }],
 }));
 const card=root.querySelector<HTMLElement>('[data-discovery-card]')!;
 const name=card.querySelector<HTMLInputElement>('[data-display-name]')!;

 assert.equal(card.querySelector('.device-advertised-name')?.textContent,'Detected as Bedroom Right0');
 assert.equal(name.value,'Bedroom Right');
 assert.match(card.textContent||'',/Bluetooth blind/);
 assert.match(card.textContent||'',/Device ID …f456/);
 assert.match(card.textContent||'',/Signal -62 dBm/);
 assert.match(card.textContent||'',/Seen just now/);
 assert.equal(card.querySelector('[data-observation-freshness]')?.textContent,'Ready to add');
});

test('room assignment is explained as optional and changeable later',()=>{
 const root=parsePage(renderAddDevicePage({
  ...pageOptions,
  observations:[{id:'hardware-1',advertised_name:'Study blind',freshness:'fresh'}],
 }));
 const select=root.querySelector<HTMLSelectElement>('[data-room-choice]')!;
 const hintId=select.getAttribute('aria-describedby')?.split(/\s+/).find(id=>id.endsWith('-hint'));

 assert.ok(hintId);
 assert.equal(root.querySelector(`#${hintId}`)?.textContent,'Optional. You can assign a room later from blind details.');
});

test('stale nearby devices explain why Add is unavailable and how to refresh',()=>{
 const root=parsePage(renderAddDevicePage({
  ...pageOptions,
  adapterAvailable:true,
  observations:[{id:'stale-1',advertised_name:'Study blind',freshness:'stale',last_seen_at:new Date(now-120_000).toISOString()}],
  now,
 }));
 const card=root.querySelector<HTMLElement>('[data-discovery-card]')!;

 assert.match(card.textContent||'',/Not seen recently/);
 assert.match(card.textContent||'',/Use Refresh at the top of this page before adding/);
 assert.equal(card.querySelector('button[type="submit"]')?.hasAttribute('disabled'),true);
});

test('manual Shelly enrollment stays available in a collapsed advanced section',()=>{
 const root=parsePage(renderAddDevicePage(pageOptions));
 const disclosure=root.querySelector<HTMLDetailsElement>('.lan-enrollment-disclosure');

 assert.ok(disclosure);
 assert.equal(disclosure.hasAttribute('open'),false);
 assert.equal(disclosure.querySelector('summary')?.textContent,'Add a Shelly device over LAN');
 assert.ok(disclosure.querySelector('[data-enroll-lan]'));
});
