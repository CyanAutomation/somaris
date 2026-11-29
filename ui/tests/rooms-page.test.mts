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
      {name:'Study',blind_count:1},
      {name:'Living Room',blind_count:2},
    ],
    editingRoomName:null,
    confirmingRoomRemoval:null,
  }));

  assert.equal(page.querySelector('h1')?.textContent, 'Rooms');
  assert.match(page.querySelector('.page-intro')?.textContent || '', /create a room by assigning a blind/i);
  assert.deepEqual([...page.querySelectorAll('.room-management-card h2')].map(node=>node.textContent), ['Living Room','Study']);
  assert.deepEqual([...page.querySelectorAll('[data-room-management-count]')].map(node=>node.textContent), ['2 blinds','1 blind']);
  assert.equal(page.querySelectorAll('[data-action^="room-rename:"]').length, 2);
  assert.equal(page.querySelectorAll('[data-action^="room-remove:"]').length, 2);
  assert.equal(page.querySelector('.back-navigation [data-action="home"]')?.getAttribute('aria-label'), 'Back to blinds');
});

test('room page reuses accessible rename forms and remove confirmations', () => {
  const editing = parseMarkup(renderRoomsPage({
    rooms:[{name:'Living Room',blind_count:2}],
    editingRoomName:'Living Room',
    confirmingRoomRemoval:null,
  }));
  assert.equal(editing.querySelector('[data-room-rename] input')?.getAttribute('value'), 'Living Room');
  assert.equal(editing.querySelector('[data-room-rename] [type="submit"]')?.textContent, 'Save room');
  assert.equal(editing.querySelector('[data-action^="room-rename:"]'), null);

  const confirming = parseMarkup(renderRoomsPage({
    rooms:[{name:'Living Room',blind_count:2}],
    editingRoomName:null,
    confirmingRoomRemoval:'Living Room',
  }));
  assert.match(confirming.textContent || '', /2 blinds will move to Unassigned/i);
  assert.match(confirming.textContent || '', /history stays with each blind/i);
  assert.ok(confirming.querySelector('[data-action^="room-remove-confirm:"]'));
  assert.ok(confirming.querySelector('[data-action^="room-remove-cancel:"]'));
});

test('room management offers an explicit create-room flow by assigning a blind',()=>{
 const page=parseMarkup(renderRoomsPage({
  rooms:[{name:'Study',blind_count:1},{name:'Living Room',blind_count:2}],
  devices:[{id:'blind-1',label:'Hallway Blind',room:null}],
  creatingRoom:true,
  mobileMode:true,
  editingRoomName:null,
  confirmingRoomRemoval:null,
 }));
 const form=page.querySelector<HTMLFormElement>('[data-room-create]');
 assert.ok(form);
 assert.equal(form.querySelector<HTMLSelectElement>('select[name="device_id"]')?.options[1]?.textContent,'Hallway Blind · Unassigned');
 assert.ok(form.querySelector<HTMLSelectElement>('select[name="device_id"]')?.hasAttribute('required'));
 assert.ok(form.querySelector('input[name="room_name"]'));
 assert.equal(form.querySelector('[type="submit"]')?.textContent,'Create room');
 assert.equal(form.querySelector('[data-action="room-create-cancel"]')?.textContent,'Cancel');
 assert.equal(page.querySelector('[data-room-management="Study"]'),null);
 assert.equal(page.querySelector('[data-mobile-room-picker]'),null);
});

test('single-room removal confirmation uses singular history copy',()=>{
 const page=parseMarkup(renderRoomsPage({
  rooms:[{name:'Study',blind_count:1}],
  editingRoomName:null,
  confirmingRoomRemoval:'Study',
 }));
 assert.match(page.textContent||'',/1 blind will move to Unassigned\. Its history stays with the blind\./);
});

test('empty room page explains how rooms are created and links back to blinds', () => {
  const page = parseMarkup(renderRoomsPage({
    rooms:[],
    editingRoomName:null,
    confirmingRoomRemoval:null,
  }));
  assert.equal(page.querySelector('.empty h3')?.textContent, 'No rooms yet');
  assert.match(page.querySelector('.empty p')?.textContent || '', /blind before creating a room/i);
  assert.equal(page.querySelector('.empty a')?.getAttribute('href'), '#home');
});
