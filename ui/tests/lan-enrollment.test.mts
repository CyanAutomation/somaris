import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseShellyOrigin,validateShellyComponentId} from '../lan-enrollment.mjs';

test('Shelly enrollment accepts only bare HTTP(S) IP origins',()=>{
 assert.deepEqual(parseShellyOrigin('http://192.168.1.20:8123/'),{origin:'http://192.168.1.20:8123'});
 assert.deepEqual(parseShellyOrigin('https://[fd00::20]'),{origin:'https://[fd00::20]'});
 for(const value of [
  'shelly.local',
  'http://shelly.local',
  'http://192.168.1.20/rpc',
  'http://user:password@192.168.1.20',
  'http://192.168.1.20?mode=light',
  'ftp://192.168.1.20',
 ])assert.ok(parseShellyOrigin(value).error,value);
});

test('Shelly component validation enforces RGBW light output IDs and unsigned cover IDs',()=>{
 assert.equal(validateShellyComponentId('shelly_cover','0'),'');
 assert.equal(validateShellyComponentId('shelly_cover','4294967295'),'');
 assert.match(validateShellyComponentId('shelly_cover','-1'),/whole-number/);
 assert.equal(validateShellyComponentId('shelly_rgbw_pm_light','3'),'');
 assert.match(validateShellyComponentId('shelly_rgbw_pm_light','4'),/0 to 3/);
});
