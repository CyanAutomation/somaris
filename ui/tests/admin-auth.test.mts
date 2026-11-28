import {test} from 'node:test';
import assert from 'node:assert/strict';
import {changeAdministratorPassphrase,passphraseConfirmationError,passphraseLengthError} from '../admin-auth.mjs';
import type {ApiRequest} from '../types.mjs';

test('administrator passphrase changes use the authenticated settings API', async () => {
  const requests: {path:string;options?:RequestInit}[] = [];
  const request: ApiRequest = async (path,options) => {
    requests.push({path,options});
    return {};
  };

  await changeAdministratorPassphrase(request,'current passphrase','new passphrase');

  assert.equal(requests.length,1);
  assert.equal(requests[0].path,'/api/control/v1/auth/change-passphrase');
  assert.equal(requests[0].options?.method,'POST');
  assert.equal(new Headers(requests[0].options?.headers).get('content-type'),'application/json');
  assert.deepEqual(JSON.parse(String(requests[0].options?.body)),{
    current_passphrase:'current passphrase',
    new_passphrase:'new passphrase',
  });
});

test('passphrase limits count Unicode code points for both minimum and maximum', () => {
  assert.equal(passphraseLengthError('🙂'.repeat(9),10,256),'Use at least 10 characters.');
  assert.equal(passphraseLengthError('🙂'.repeat(10),10,256),'');
  assert.equal(passphraseLengthError('🙂'.repeat(256),10,256),'');
  assert.equal(passphraseLengthError('🙂'.repeat(257),10,256),'Use 256 characters or fewer.');
});

test('passphrase confirmation requires an exact match and remains optional until entered', () => {
  assert.equal(passphraseConfirmationError('new passphrase','new passphrase'),'');
  assert.equal(passphraseConfirmationError('new passphrase','different passphrase'),'New passphrases do not match.');
  assert.equal(passphraseConfirmationError('new passphrase',''),'');
});
