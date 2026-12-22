import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
 clearRememberedConfigUrl,
 readRememberedConfigUrl,
 rememberConfigUrl,
 type ConfigUrlStorage,
} from '../remembered-config-url.mjs';

function storage():ConfigUrlStorage {
 const values=new Map<string,string>();
 return {
  getItem:key=>values.get(key)??null,
  setItem:(key,value)=>{values.set(key,value);},
  removeItem:key=>{values.delete(key);},
 };
}

test('remembered configuration URL survives reads and can be replaced',()=>{
 const saved=storage();
 assert.equal(rememberConfigUrl(' https://github.com/example/repo/blob/main/config.json ',saved),true);
 assert.equal(readRememberedConfigUrl(saved),'https://github.com/example/repo/blob/main/config.json');
 assert.equal(rememberConfigUrl('https://github.com/example/repo/blob/main/other.json',saved),true);
 assert.equal(readRememberedConfigUrl(saved),'https://github.com/example/repo/blob/main/other.json');
});

test('clearing a remembered configuration URL removes it and storage failures stay non-fatal',()=>{
 const saved=storage();
 rememberConfigUrl('https://github.com/example/repo/blob/main/config.json',saved);
 clearRememberedConfigUrl(saved);
 assert.equal(readRememberedConfigUrl(saved),'');

 const unavailable:ConfigUrlStorage={
  getItem(){throw new Error('storage blocked');},
  setItem(){throw new Error('storage blocked');},
  removeItem(){throw new Error('storage blocked');},
 };
 assert.equal(readRememberedConfigUrl(unavailable),'');
 assert.equal(rememberConfigUrl('https://github.com/example/repo/blob/main/config.json',unavailable),false);
 assert.equal(clearRememberedConfigUrl(unavailable),false);
});

test('remembered URLs are limited to safe public GitHub file links',()=>{
 const saved=storage();
 const original='https://github.com/example/repo/blob/main/config.json';
 assert.equal(rememberConfigUrl(original,saved),true);
 assert.equal(rememberConfigUrl('https://github.com/example/repo/blob/main/config.json?token=secret',saved),false);
 assert.equal(rememberConfigUrl('https://not-github.example/config.json',saved),false);
 assert.equal(readRememberedConfigUrl(saved),original);
});
