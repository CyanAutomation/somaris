import { normalizeGitHubConfigUrl } from './portable-config-import.mjs';
const REMEMBERED_CONFIG_URL_KEY = 'somaris-config-import-url';
function storageFor(storage) {
    try {
        return storage ?? globalThis.localStorage ?? null;
    }
    catch {
        return null;
    }
}
export function readRememberedConfigUrl(storage) {
    const target = storageFor(storage);
    if (!target)
        return '';
    try {
        const value = target.getItem(REMEMBERED_CONFIG_URL_KEY)?.trim() ?? '';
        if (!value)
            return '';
        try {
            normalizeGitHubConfigUrl(value);
            return value;
        }
        catch {
            target.removeItem(REMEMBERED_CONFIG_URL_KEY);
            return '';
        }
    }
    catch {
        return '';
    }
}
export function rememberConfigUrl(input, storage) {
    const value = input.trim();
    const target = storageFor(storage);
    if (!target)
        return false;
    try {
        if (value) {
            normalizeGitHubConfigUrl(value);
            target.setItem(REMEMBERED_CONFIG_URL_KEY, value);
        }
        else
            target.removeItem(REMEMBERED_CONFIG_URL_KEY);
        return true;
    }
    catch {
        return false;
    }
}
export function clearRememberedConfigUrl(storage) {
    const target = storageFor(storage);
    if (!target)
        return false;
    try {
        target.removeItem(REMEMBERED_CONFIG_URL_KEY);
        return true;
    }
    catch {
        return false;
    }
}
