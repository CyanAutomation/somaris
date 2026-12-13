import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {
  renderDeviceSourceBadge,
  renderEnrollmentConfirmation,
  renderObservationFreshness,
  suggestDisplayName,
} from '../device-discovery.mjs';

function parse(markup:string) {
 return parseHTML(`<!doctype html><html><body><main>${markup}</main></body></html>`).document.querySelector('main')!;
}

test('display name suggestions remove only a terminal device suffix zero',()=>{
 assert.equal(suggestDisplayName('Bedroom Right0'),'Bedroom Right');
 assert.equal(suggestDisplayName('Hallway Blinds0'),'Hallway Blinds');
 assert.equal(suggestDisplayName('Blind 20'),'Blind 20');
 assert.equal(suggestDisplayName('Somaris Simulator 1'),'Somaris Simulator 1');
});

test('source badges label both Bluetooth hardware and simulators',()=>{
 assert.equal(parse(renderDeviceSourceBadge(false)).textContent,'Bluetooth blind');
 assert.equal(parse(renderDeviceSourceBadge(true)).textContent,'Simulator');
});

test('freshness copy uses plain language and explains stale recovery',()=>{
 const now=Date.UTC(2026,11,13,20,20,0);
 const recent=parse(renderObservationFreshness({freshness:'fresh',lastSeenAt:new Date(now-8_000).toISOString(),now}));
 assert.equal(recent.querySelector('[data-observation-freshness]')?.textContent,'Ready to add');
 assert.match(recent.textContent||'',/Seen just now/);

 const stale=parse(renderObservationFreshness({freshness:'stale',lastSeenAt:new Date(now-120_000).toISOString(),now}));
 assert.equal(stale.querySelector('[data-observation-freshness]')?.textContent,'Not seen recently');
 assert.match(stale.textContent||'',/Use Refresh at the top of this page before adding/);
});

test('enrollment confirmation distinguishes saved enrollment from movement and links to details',()=>{
 const root=parse(renderEnrollmentConfirmation({
  enrollmentId:'blind/1',
  label:'Bedroom Right',
  room:null,
  positionOpenPercent:0,
  positionObservedAt:'2026-12-13T20:19:55.000Z',
  now:Date.UTC(2026,11,13,20,20,0),
 }));

 assert.match(root.querySelector('[role="status"]')?.textContent||'',/Bedroom Right added to Unassigned/);
 assert.match(root.textContent||'',/Last reported position: 0% open · just now/);
 assert.match(root.textContent||'',/Enrollment does not test movement/);
 assert.equal(root.querySelector('a')?.getAttribute('href'),'#details/blind%2F1');
 assert.equal(root.querySelector('[data-action="enrollment-confirmation-dismiss"]')?.textContent,'Dismiss');
 assert.equal(root.querySelector('[data-action^="command:"]'),null);
});

test('enrollment confirmation remains useful before the first position report',()=>{
 const root=parse(renderEnrollmentConfirmation({
  enrollmentId:'blind-2',label:'Study blind',room:'Study',positionOpenPercent:null,positionObservedAt:null,
 }));

 assert.match(root.textContent||'',/No position has been reported yet/);
 assert.match(root.textContent||'',/Enrollment does not test movement/);
});

test('enrollment confirmation heading IDs are unique per enrollment',()=>{
 const root=parse([
  renderEnrollmentConfirmation({enrollmentId:'blind-1',label:'Bedroom blind',room:null,positionOpenPercent:null,positionObservedAt:null}),
  renderEnrollmentConfirmation({enrollmentId:'blind/2',label:'Study blind',room:null,positionOpenPercent:null,positionObservedAt:null}),
 ].join(''));
 const sections=[...root.querySelectorAll<HTMLElement>('.enrollment-confirmation')];
 const headingIds=sections.map(section=>section.querySelector('h2')?.id);

 assert.deepEqual(headingIds,['enrollment-confirmation-title-blind-1','enrollment-confirmation-title-blind%2F2']);
 assert.equal(new Set(headingIds).size,2);
 assert.deepEqual(sections.map(section=>section.getAttribute('aria-labelledby')),headingIds);
});
