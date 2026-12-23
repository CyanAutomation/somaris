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

test('reconciliation preserves the active position preview through a refresh',()=>{
 const root=fixture('<article><div data-position-graphic="blind-1" data-preview="42"><span class="blind-art__fill" style="--blind-fill:42%"></span></div><input type="range" data-position-input="blind-1" value="42"><output data-position-output="blind-1">42%</output></article>');
 const graphic=root.querySelector<HTMLElement>('[data-position-graphic="blind-1"]')!;
 const range=root.querySelector<HTMLInputElement>('[data-position-input="blind-1"]')!;
 const output=root.querySelector<HTMLOutputElement>('[data-position-output="blind-1"]')!;
 range.value='42';
 output.value='42%';

 reconcileMarkup(root,'<article><div data-position-graphic="blind-1"><span class="blind-art__fill" style="--blind-fill:10%"></span></div><input type="range" data-position-input="blind-1" value="10"><output data-position-output="blind-1">10%</output></article>',{preservePositionId:'blind-1'});

 assert.strictEqual(root.querySelector('[data-position-graphic="blind-1"]'),graphic);
 assert.equal(graphic.getAttribute('data-preview'),'42');
 assert.equal(graphic.querySelector('.blind-art__fill')?.getAttribute('style'),'--blind-fill:42%');
 assert.equal(range.value,'42');
 assert.equal(output.value,'42%');
});
