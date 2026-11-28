export function passphraseLengthError(value, minimum, maximum) {
    const length = Array.from(value).length;
    if (minimum !== undefined && length < minimum)
        return `Use at least ${minimum} characters.`;
    if (maximum !== undefined && length > maximum)
        return `Use ${maximum} characters or fewer.`;
    return '';
}
export function passphraseConfirmationError(newPassphrase, confirmation) {
    return confirmation && confirmation !== newPassphrase ? 'New passphrases do not match.' : '';
}
export async function changeAdministratorPassphrase(request, currentPassphrase, newPassphrase) {
    await request('/api/control/v1/auth/change-passphrase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current_passphrase: currentPassphrase, new_passphrase: newPassphrase }),
    });
}
