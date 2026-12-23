import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {captureOpenDisclosures,restoreOpenDisclosures,scrollPositionAfterRender,shouldDeferRefreshRender} from '../render-state.mjs';

test('quiet rendering preserves open disclosures by stable label',()=>{
 const {document}=parseHTML('<main><details open><summary>Source and limits</summary><p>Limits</p></details><details><summary>Technical diagnostics</summary></details></main>');
 const open=captureOpenDisclosures(document.querySelector('main')!);
 const replacement=document.createElement('main');
 replacement.innerHTML='<details><summary>Source and limits</summary><p>Updated</p></details><details><summary>Technical diagnostics</summary></details>';
 restoreOpenDisclosures(replacement,open);
 assert.equal(replacement.querySelector('summary')?.parentElement?.hasAttribute('open'),true);
 assert.equal(replacement.querySelectorAll('details')[1].hasAttribute('open'),false);
});

test('quiet telemetry refresh defers rendering for edits and active gestures, not focused actions',()=>{
 assert.equal(shouldDeferRefreshRender({focusedTag:'INPUT'}),true);
 assert.equal(shouldDeferRefreshRender({focusedTag:'TEXTAREA'}),true);
 assert.equal(shouldDeferRefreshRender({focusedTag:'SELECT'}),true);
 assert.equal(shouldDeferRefreshRender({dragging:true}),true);
 assert.equal(shouldDeferRefreshRender({confirmationOpen:true}),true);
 assert.equal(shouldDeferRefreshRender({focusedTag:'BUTTON'}),false);
 assert.equal(shouldDeferRefreshRender({focusedTag:'SUMMARY'}),false);
});

test('same-route settings updates keep scroll while entering settings starts at the heading',()=>{
 assert.equal(scrollPositionAfterRender({settingsRoute:true,routeChanged:false,scrollY:620}),620);
 assert.equal(scrollPositionAfterRender({settingsRoute:true,routeChanged:true,scrollY:620}),0);
 assert.equal(scrollPositionAfterRender({settingsRoute:false,routeChanged:true,scrollY:620}),620);
});
