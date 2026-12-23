import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {reconcileMarkup} from '../dom-reconcile.mjs';

function fixture(markup:string):HTMLElement {
 return parseHTML(`<!doctype html><html><body><main id="fixture">${markup}</main></body></html>`)
  .document.querySelector<HTMLElement>('#fixture')!;
}

test('reconciliation retains live input values and disclosure state while refreshing surrounding markup',()=>{
 const root=fixture('<section><input id="draft" value="server"><details id="limits"><summary>Limits</summary><p>Old</p></details></section>');
 const input=root.querySelector<HTMLInputElement>('#draft')!;
 const details=root.querySelector<HTMLDetailsElement>('#limits')!;
 input.value='unsaved draft';
 details.open=true;

 reconcileMarkup(root,'<section><input id="draft" value="server"><details id="limits"><summary>Limits</summary><p>Updated</p></details><p id="status">Fresh</p></section>');

 assert.equal(root.querySelector('#draft'),input);
 assert.equal(input.value,'unsaved draft');
 assert.equal(root.querySelector('#limits'),details);
 assert.equal(details.open,true);
 assert.equal(root.querySelector('#limits p')?.textContent,'Updated');
 assert.equal(root.querySelector('#status')?.textContent,'Fresh');
});

test('reconciliation updates attributes and removes obsolete children without replacing keyed controls',()=>{
 const root=fixture('<button data-action="open" class="secondary">Open</button><p id="old">Old</p>');
 const button=root.querySelector<HTMLButtonElement>('[data-action="open"]')!;

 reconcileMarkup(root,'<button data-action="open" class="primary" disabled>Open now</button><p id="fresh">Fresh</p>');

 assert.equal(root.querySelector('[data-action="open"]'),button);
 assert.equal(button.className,'primary');
 assert.equal(button.disabled,true);
 assert.equal(button.textContent,'Open now');
 assert.equal(root.querySelector('#old'),null);
 assert.equal(root.querySelector('#fresh')?.textContent,'Fresh');
});
