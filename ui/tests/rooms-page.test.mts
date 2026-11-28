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

  assert.equal(page.querySelector('h1')?.textContent, 'Manage rooms');
  assert.match(page.querySelector('.page-intro')?.textContent || '', /rename rooms.*remove a room/i);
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
  assert.match(confirming.textContent || '', /history will stay with each blind/i);
  assert.ok(confirming.querySelector('[data-action^="room-remove-confirm:"]'));
  assert.ok(confirming.querySelector('[data-action^="room-remove-cancel:"]'));
});

test('empty room page explains how rooms are created and links back to blinds', () => {
  const page = parseMarkup(renderRoomsPage({
    rooms:[],
    editingRoomName:null,
    confirmingRoomRemoval:null,
  }));
  assert.equal(page.querySelector('.empty h3')?.textContent, 'No rooms yet');
  assert.match(page.querySelector('.empty p')?.textContent || '', /assign a blind/i);
  assert.equal(page.querySelector('.empty a')?.getAttribute('href'), '#home');
});
