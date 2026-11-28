import type {ApiRequest} from './types.mjs';

export function passphraseLengthError(value:string,minimum?:number,maximum?:number):string {
  const length=Array.from(value).length;
  if(minimum!==undefined&&length<minimum)return `Use at least ${minimum} characters.`;
  if(maximum!==undefined&&length>maximum)return `Use ${maximum} characters or fewer.`;
  return '';
}

export function passphraseConfirmationError(newPassphrase:string,confirmation:string):string {
  return confirmation&&confirmation!==newPassphrase?'New passphrases do not match.':'';
}

export async function changeAdministratorPassphrase(
  request: ApiRequest,
  currentPassphrase: string,
  newPassphrase: string,
): Promise<void> {
  await request('/api/control/v1/auth/change-passphrase', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({current_passphrase:currentPassphrase,new_passphrase:newPassphrase}),
  });
}
