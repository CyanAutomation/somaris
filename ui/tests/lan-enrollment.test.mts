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

test('Shelly enrollment accepts private LAN addresses and rejects other address scopes',()=>{
 for(const value of [
  'http://10.1.2.3',
  'http://172.20.1.2',
  'http://172.31.255.254',
  'http://192.168.1.20',
  'https://[fd12:3456:789a::20]',
  'https://[fc00::1]',
 ])assert.ok(parseShellyOrigin(value).origin,value);

 for(const value of [
  'http://8.8.8.8',
  'http://127.0.0.1',
  'http://169.254.169.254',
  'http://100.64.0.1',
  'http://172.15.255.1',
  'http://172.32.0.1',
  'http://192.0.2.10',
  'http://224.0.0.1',
  'http://0.0.0.0',
  'https://[::1]',
  'https://[fe80::1]',
  'https://[2001:4860:4860::8888]',
  'https://[ff02::1]',
 ])assert.ok(parseShellyOrigin(value).error,value);
});

test('Shelly component validation enforces RGBW light output IDs and unsigned cover IDs',()=>{
 assert.equal(validateShellyComponentId('shelly_cover','0'),'');
 assert.equal(validateShellyComponentId('shelly_cover','4294967295'),'');
 assert.match(validateShellyComponentId('shelly_cover','-1'),/whole-number/);
 assert.equal(validateShellyComponentId('shelly_rgbw_pm_light','3'),'');
 assert.match(validateShellyComponentId('shelly_rgbw_pm_light','4'),/0 to 3/);
});
