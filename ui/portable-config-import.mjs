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
    get snapshot() {
        const canApply = this.#previewGeneration === this.#generation && !!this.#preview && !!this.#configuration && !!this.#etag;
        return {
            fileName: this.#file?.name || null,
            preview: canApply ? this.#preview : null,
            error: this.#error,
            pending: this.#pending,
            canApply,
        };
    }
    selectFile(file) {
        this.#generation++;
        this.#file = file;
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
        this.#clearPreview();
        this.#pending = true;
        this.#error = null;
        const isCurrent = () => this.#generation === generation && this.#file === file;
        try {
            const parsed = JSON.parse(await file.text());
            if (!isCurrent())
                return 'stale';
            if (!isRecord(parsed) || parsed.format !== 'somaris-config' || parsed.version !== 1) {
                throw new Error('Choose a supported Somaris configuration file.');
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
    setError(message) {
        this.#error = message;
    }
    invalidatePreview(message) {
        this.#generation++;
        this.#clearPreview();
        if (message !== undefined)
            this.#error = message;
    }
    clear() {
        this.#generation++;
        this.#file = null;
        this.#clearPreview();
        this.#error = null;
    }
    #clearPreview() {
        this.#preview = null;
        this.#configuration = null;
        this.#etag = null;
        this.#previewGeneration = null;
        this.#pending = false;
    }
}
