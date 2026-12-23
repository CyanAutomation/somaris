const GITHUB_RAW_HOST = 'raw.githubusercontent.com';
const GITHUB_WEB_HOST = 'github.com';
const MAX_REMOTE_CONFIG_BYTES = 1_048_576;
const REMOTE_CONFIG_TIMEOUT_MS = 15_000;
function parseGitHubConfigUrl(input) {
    const value = input.trim();
    if (!value || value.length > 2048)
        throw new Error('Enter a GitHub configuration file URL under 2,048 characters.');
    let url;
    try {
        url = new URL(value);
    }
    catch {
        throw new Error('Enter a valid GitHub configuration file URL.');
    }
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) {
        throw new Error('Use a public HTTPS GitHub file URL without credentials or a fragment.');
    }
    return url;
}
function hasSafeGitHubPath(parts) {
    return !parts.some(part => /%2f|%5c/i.test(part));
}
function normalizeRawGitHubConfigUrl(url) {
    const pathParts = url.pathname.split('/').filter(Boolean);
    if (url.search || pathParts.length < 4 || !hasSafeGitHubPath(pathParts)) {
        throw new Error('Use a direct raw.githubusercontent.com file URL without a query or fragment.');
    }
    return url.toString();
}
function normalizeGitHubWebFileUrl(url) {
    const pathParts = url.pathname.split('/').filter(Boolean);
    if (pathParts.length < 5 || !hasSafeGitHubPath(pathParts)) {
        throw new Error('Use a GitHub file link with a blob or raw path, or a raw.githubusercontent.com URL.');
    }
    const [owner, repository, kind, reference, ...filePath] = pathParts;
    const isRawQuery = url.searchParams.size === 1 && url.searchParams.get('raw') === '1';
    if (!owner || !repository || !reference || !filePath.length || !['blob', 'raw'].includes(kind || '') || (url.search && !isRawQuery)) {
        throw new Error('Use a GitHub file link with a blob or raw path, or a raw.githubusercontent.com URL.');
    }
    const rawPath = [owner, repository, reference, ...filePath].join('/');
    return new URL(`/${rawPath}`, 'https://raw.githubusercontent.com').toString();
}
export function normalizeGitHubConfigUrl(input) {
    const url = parseGitHubConfigUrl(input);
    if (url.hostname === GITHUB_RAW_HOST)
        return normalizeRawGitHubConfigUrl(url);
    if (url.hostname === GITHUB_WEB_HOST)
        return normalizeGitHubWebFileUrl(url);
    throw new Error('Use a GitHub file link with a blob or raw path, or a raw.githubusercontent.com URL.');
}
export function createGitHubRawConfigSource(input, fetchConfiguration = globalThis.fetch) {
    const normalizedUrl = normalizeGitHubConfigUrl(input);
    return {
        name: normalizedUrl,
        async text() {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), REMOTE_CONFIG_TIMEOUT_MS);
            try {
                const response = await fetchConfiguration(normalizedUrl, {
                    method: 'GET', mode: 'cors', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal: controller.signal,
                });
                if (!response.ok)
                    throw new Error(`GitHub returned HTTP ${response.status}.`);
                const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
                if (contentType && !['application/json', 'text/plain', 'application/octet-stream'].includes(contentType)) {
                    throw new Error('GitHub URL did not return a JSON or plain-text file.');
                }
                const contentLength = Number(response.headers.get('content-length'));
                if (Number.isFinite(contentLength) && contentLength > MAX_REMOTE_CONFIG_BYTES)
                    throw new Error('Configuration file exceeds 1 MiB.');
                const reader = response.body?.getReader();
                if (!reader) {
                    const text = await response.text();
                    if (new TextEncoder().encode(text).byteLength > MAX_REMOTE_CONFIG_BYTES)
                        throw new Error('Configuration file exceeds 1 MiB.');
                    return text;
                }
                const chunks = [];
                let total = 0;
                try {
                    while (true) {
                        const part = await reader.read();
                        if (part.done)
                            break;
                        total += part.value.byteLength;
                        if (total > MAX_REMOTE_CONFIG_BYTES) {
                            await reader.cancel();
                            throw new Error('Configuration file exceeds 1 MiB.');
                        }
                        chunks.push(part.value);
                    }
                }
                finally {
                    reader.releaseLock();
                }
                const bytes = new Uint8Array(total);
                let offset = 0;
                for (const chunk of chunks) {
                    bytes.set(chunk, offset);
                    offset += chunk.byteLength;
                }
                try {
                    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
                }
                catch {
                    throw new Error('GitHub configuration must be valid UTF-8 JSON text.');
                }
            }
            catch (error) {
                if (error instanceof Error && error.name === 'AbortError')
                    throw new Error('GitHub configuration request timed out.');
                if (error instanceof TypeError)
                    throw new Error('Could not read that GitHub URL. Check that it is a public raw file URL and browser access is allowed.');
                throw error;
            }
            finally {
                clearTimeout(timeout);
            }
        },
    };
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export class PortableConfigImportSession {
    #generation = 0;
    #file = null;
    #preview = null;
    #configuration = null;
    #etag = null;
    #previewGeneration = null;
    #pending = false;
    #error = null;
    #applying = false;
    #applied = false;
    #sessionExpired = false;
    #resultMessage = null;
    get #previewIsCurrent() {
        return this.#previewGeneration === this.#generation && !!this.#preview && !!this.#configuration && !!this.#etag;
    }
    get snapshot() {
        const previewReady = this.#previewIsCurrent;
        const canApply = previewReady && portableConfigPreviewHasChanges(this.#preview);
        return {
            fileName: this.#file?.name || null,
            preview: previewReady ? this.#preview : null,
            error: this.#error,
            pending: this.#pending,
            previewReady,
            canApply,
            state: this.#pending ? 'preparing' : this.#applying ? 'applying' : this.#applied ? 'applied' : this.#sessionExpired ? 'session-expired' : this.#error ? 'failed' : previewReady ? 'preview' : this.#file ? 'selected' : 'idle',
            resultMessage: this.#resultMessage,
        };
    }
    selectFile(file) {
        this.selectSource(file);
    }
    selectSource(source) {
        this.#generation++;
        this.#file = source;
        this.#applied = false;
        this.#sessionExpired = false;
        this.#resultMessage = null;
        this.#clearPreview();
        this.#error = null;
    }
    async preview(readCurrentEtag, requestPreview, formatError) {
        const file = this.#file;
        if (!file) {
            this.#error = 'Choose a configuration file to preview.';
            return 'no-file';
        }
        const generation = ++this.#generation;
        this.#applied = false;
        this.#sessionExpired = false;
        this.#resultMessage = null;
        this.#clearPreview();
        this.#pending = true;
        this.#error = null;
        const isCurrent = () => this.#generation === generation && this.#file === file;
        try {
            const parsed = JSON.parse(await file.text());
            if (!isCurrent())
                return 'stale';
            if (!isRecord(parsed) || parsed.format !== 'somaris-config' || typeof parsed.version !== 'number' || !Number.isInteger(parsed.version) || parsed.version < 1) {
                throw new Error('Choose a Somaris configuration file with a numeric schema version.');
            }
            const currentEtag = await readCurrentEtag();
            if (!isCurrent())
                return 'stale';
            if (!currentEtag)
                throw new Error('The service did not provide a configuration version. Refresh and try again.');
            const response = await requestPreview(parsed, currentEtag);
            if (!isCurrent())
                return 'stale';
            if (!isRecord(response.data))
                throw new Error('The service returned an invalid import preview.');
            this.#configuration = parsed;
            this.#preview = response.data;
            this.#etag = response.etag || currentEtag;
            this.#previewGeneration = generation;
            return 'ready';
        }
        catch (error) {
            if (!isCurrent())
                return 'stale';
            this.#error = `Configuration preview failed: ${formatError(error)}`;
            return 'failed';
        }
        finally {
            if (isCurrent())
                this.#pending = false;
        }
    }
    currentApply() {
        if (!this.snapshot.canApply || !this.#configuration || !this.#etag || !this.#file)
            return null;
        return { configuration: this.#configuration, etag: this.#etag, fileName: this.#file.name };
    }
    beginApply() {
        if (this.#applying || !this.currentApply())
            return false;
        this.#applying = true;
        return true;
    }
    completeApply(resultMessage = 'Configuration import completed.') {
        this.#generation++;
        this.#file = null;
        this.#clearPreview();
        this.#error = null;
        this.#applied = true;
        this.#resultMessage = resultMessage;
    }
    setError(message, sessionExpired = false) {
        this.#generation++;
        this.#clearPreview();
        this.#applied = false;
        this.#sessionExpired = sessionExpired;
        this.#resultMessage = null;
        this.#error = message;
    }
    invalidatePreview(message) {
        this.#generation++;
        this.#clearPreview();
        this.#applied = false;
        this.#sessionExpired = false;
        this.#resultMessage = null;
        if (message !== undefined)
            this.#error = message;
    }
    #clearPreview() {
        this.#preview = null;
        this.#configuration = null;
        this.#etag = null;
        this.#previewGeneration = null;
        this.#pending = false;
        this.#applying = false;
    }
}
export function portableConfigPreviewHasChanges(preview) {
    return preview !== null && (preview.setting_changes.length > 0
        || preview.rooms_added.length > 0
        || preview.rooms_renamed.length > 0
        || (preview.rooms_presentation_changed?.length ?? 0) > 0
        || (preview.ui_changes?.length ?? 0) > 0);
}
