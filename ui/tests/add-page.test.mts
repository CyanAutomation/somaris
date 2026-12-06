import {test} from 'node:test';
import assert from 'node:assert/strict';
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
