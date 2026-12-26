import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {renderRoomsPage} from '../rooms-page.mjs';

function parseMarkup(markup: string) {
  return parseHTML(`<!doctype html><html><body><main id="fixture">${markup}</main></body></html>`)
    .document.querySelector('#fixture')!;
}

test('rooms page lists room counts and keeps rename and remove actions together', () => {
  const page = parseMarkup(renderRoomsPage({
    rooms:[
      {id:'room-study',name:'Study',blind_count:1},
      {id:'room-living',name:'Living Room',blind_count:2},
    ],
    devices:[
      {id:'blind-main',label:'Main window',room_id:'room-living'},
      {id:'blind-side',label:'Side window',room_id:'room-living'},
    ],
    editingRoomName:null,
    confirmingRoomRemoval:null,
  }));

  assert.equal(page.querySelector('h1')?.textContent, 'Rooms');
  assert.match(page.querySelector('.page-intro')?.textContent || '', /create rooms independently.*assign blinds/i);
  assert.deepEqual([...page.querySelectorAll('.room-management-card h2')].map(node=>node.textContent), ['Living Room','Study']);
  assert.deepEqual([...page.querySelectorAll('[data-room-management-count]')].map(node=>node.textContent), ['2 blinds','1 blind']);
  assert.deepEqual([...page.querySelectorAll('[data-room-blinds] li')].map(node=>node.textContent), ['Main window','Side window']);
  assert.equal(page.querySelectorAll('[data-action^="room-rename:"]').length, 2);
  assert.equal(page.querySelectorAll('[data-action^="room-remove:"]').length, 2);
  assert.equal(page.querySelector('[data-action="room-rename:room-living"]')!==null,true);
  assert.equal(page.querySelector('.back-navigation a')?.textContent, 'Back to blinds');
  assert.equal(page.querySelector('.back-navigation a')?.getAttribute('href'), '#home');
  assert.match(page.querySelector('[data-action^="room-remove:"]')?.getAttribute('class')||'',/secondary/);
  assert.doesNotMatch(page.querySelector('[data-action^="room-remove:"]')?.getAttribute('class')||'',/danger/);
});

test('room page reuses accessible rename forms and remove confirmations', () => {
  const editing = parseMarkup(renderRoomsPage({
    rooms:[{id:'room-living',name:'Living Room',blind_count:2}],
    editingRoomName:'room-living',
    confirmingRoomRemoval:null,
  }));
  assert.equal(editing.querySelector('[data-room-rename] input')?.getAttribute('value'), 'Living Room');
  assert.equal(editing.querySelector('[data-room-rename] [type="submit"]')?.textContent, 'Save room');
  assert.equal(editing.querySelector('[data-action^="room-rename:"]'), null);

  const confirming = parseMarkup(renderRoomsPage({
    rooms:[{id:'room-living',name:'Living Room',blind_count:2}],
    editingRoomName:null,
    confirmingRoomRemoval:'room-living',
  }));
  assert.match(confirming.textContent || '', /2 blinds will move to Unassigned/i);
  assert.match(confirming.textContent || '', /history stays with each blind/i);
  assert.ok(confirming.querySelector('[data-action^="room-remove-confirm:"]'));
  assert.ok(confirming.querySelector('[data-action^="room-remove-cancel:"]'));
});

test('room appearance editor reuses the icon picker and keeps the current selection',()=>{
 const page=parseMarkup(renderRoomsPage({
  rooms:[{id:'room-bedroom',name:'Bedroom',blind_count:1,presentation:{display_order:4,icon:'bedroom',color:'green'}}],
  editingRoomName:null,
  editingRoomPresentationId:'room-bedroom',
  confirmingRoomRemoval:null,
 }));
 const form=page.querySelector<HTMLFormElement>('[data-room-presentation="room-bedroom"]');
 assert.ok(form);
 assert.equal(form.querySelector('legend')?.textContent,'Room icon');
 assert.equal(form.querySelector<HTMLInputElement>('input[name="icon"][value="bedroom"]')?.hasAttribute('checked'),true);
 assert.equal(form.querySelector<HTMLInputElement>('input[name="display_order"]')?.value,'4');
 assert.equal(form.querySelector<HTMLSelectElement>('select[name="color"]')?.value,'green');
 assert.equal(form.querySelector('[data-action="room-appearance-cancel:room-bedroom"]')?.textContent,'Cancel');
 assert.equal(form.querySelector('[type="submit"]')?.textContent,'Save appearance');
});

test('room management creates an empty room without assigning a blind',()=>{
 const page=parseMarkup(renderRoomsPage({
  rooms:[{id:'room-study',name:'Study',blind_count:1},{id:'room-living',name:'Living Room',blind_count:2}],
  creatingRoom:true,
  mobileMode:true,
  editingRoomName:null,
  confirmingRoomRemoval:null,
 }));
 const form=page.querySelector<HTMLFormElement>('[data-room-create]');
 assert.ok(form);
 assert.ok(form.querySelector('input[name="room_name"]'));
 assert.equal(form.querySelector('select'),null);
 assert.equal(form.querySelector('[type="submit"]')?.textContent,'Create room');
 assert.equal(form.querySelector('[data-action="room-create-cancel"]')?.textContent,'Cancel');
 assert.equal(page.querySelector('[data-room-management="Study"]'),null);
 assert.equal(page.querySelector('[data-mobile-room-picker]'),null);
});

test('single-room removal confirmation uses singular history copy',()=>{
 const page=parseMarkup(renderRoomsPage({
  rooms:[{id:'room-study',name:'Study',blind_count:1}],
  editingRoomName:null,
  confirmingRoomRemoval:'room-study',
 }));
 assert.match(page.textContent||'',/1 blind will move to Unassigned\. Its history stays with the blind\./);
});

test('empty room page lets the administrator start with an empty room', () => {
  const page = parseMarkup(renderRoomsPage({
    rooms:[],
    editingRoomName:null,
    confirmingRoomRemoval:null,
  }));
  assert.equal(page.querySelector('.empty h3')?.textContent, 'No rooms yet');
  assert.match(page.querySelector('.empty p')?.textContent || '', /assign blinds at any time/i);
  assert.equal(page.querySelector('[data-action="room-create"]')?.textContent, 'Create room');
});
