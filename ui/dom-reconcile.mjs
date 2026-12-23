const statefulAttributes = new Set(['open']);
const identityAttributes = [
    'id',
    'data-action',
    'data-device-card',
    'data-setting',
    'data-mobile-blind-picker',
    'data-position-input',
    'data-position-graphic',
    'data-config-import-file',
];
function identity(node) {
    if (node.nodeType !== 1)
        return null;
    const element = node;
    for (const name of identityAttributes) {
        const value = element.getAttribute(name);
        if (value !== null)
            return `${name}:${value}`;
    }
    return null;
}
function compatible(current, desired) {
    if (!current || current.nodeType !== desired.nodeType)
        return false;
    if (current.nodeType !== 1)
        return true;
    const currentElement = current;
    const desiredElement = desired;
    if (currentElement.tagName !== desiredElement.tagName)
        return false;
    const currentIdentity = identity(current);
    const desiredIdentity = identity(desired);
    return !currentIdentity && !desiredIdentity || currentIdentity === desiredIdentity;
}
function copyAttributes(current, desired) {
    const fileInput = current.tagName === 'INPUT' && current.type === 'file';
    for (const attribute of [...current.attributes]) {
        if (skipAttribute(attribute.name, fileInput))
            continue;
        if (!desired.hasAttribute(attribute.name))
            current.removeAttribute(attribute.name);
    }
    for (const attribute of [...desired.attributes]) {
        if (skipAttribute(attribute.name, fileInput))
            continue;
        if (current.getAttribute(attribute.name) !== attribute.value)
            current.setAttribute(attribute.name, attribute.value);
    }
}
function skipAttribute(name, fileInput) {
    return statefulAttributes.has(name) || (fileInput && name === 'value');
}
function syncChildren(current, desired, preservePositionId) {
    let cursor = current.firstChild;
    for (const desiredChild of [...desired.childNodes]) {
        if (compatible(cursor, desiredChild)) {
            syncNode(cursor, desiredChild, preservePositionId);
            cursor = cursor.nextSibling;
            continue;
        }
        const replacement = desiredChild.cloneNode(true);
        current.insertBefore(replacement, cursor);
    }
    while (cursor) {
        const next = cursor.nextSibling;
        cursor.remove();
        cursor = next;
    }
}
function supportsTextSelection(input) {
    return ['text', 'search', 'url', 'tel', 'password'].includes(input.type);
}
function selectionOf(element) {
    return { start: element.selectionStart, end: element.selectionEnd, direction: element.selectionDirection };
}
function captureInput(input, active, preservePositionId) {
    const keepValue = input.type !== 'range' || active || input.dataset.positionInput === preservePositionId;
    const keepSelection = active && supportsTextSelection(input);
    return {
        value: keepValue && input.type !== 'file' ? input.value : undefined,
        checked: input.checked,
        selection: keepSelection ? selectionOf(input) : null,
    };
}
function captureFormState(element, active, preservePositionId, state) {
    switch (element.tagName) {
        case 'INPUT':
            state.input = captureInput(element, active, preservePositionId);
            break;
        case 'TEXTAREA': {
            const textarea = element;
            state.textarea = { value: textarea.value, selection: active ? selectionOf(textarea) : null };
            break;
        }
        case 'SELECT':
            state.selectValue = element.value;
            break;
        case 'OUTPUT':
            if (element.dataset.positionOutput === preservePositionId)
                state.outputValue = element.value;
            break;
    }
}
function capturePositionPreview(element, preservePositionId, state) {
    if (element.getAttribute('data-position-graphic') !== preservePositionId)
        return;
    state.positionPreview = element.getAttribute('data-preview');
    state.positionFillStyle = element.querySelector('.blind-art__fill')?.getAttribute('style');
}
function captureElementState(element, preservePositionId) {
    const active = element.ownerDocument.activeElement === element;
    const state = { popoverOpen: element.hasAttribute('popover') && element.matches(':popover-open') };
    captureFormState(element, active, preservePositionId, state);
    if (element.tagName === 'DETAILS')
        state.detailsOpen = element.open;
    capturePositionPreview(element, preservePositionId, state);
    return state;
}
function restoreSelection(element, selection) {
    if (!selection)
        return;
    const length = element.value.length;
    element.setSelectionRange(Math.min(selection.start ?? length, length), Math.min(selection.end ?? length, length), selection.direction ?? undefined);
}
function restoreInput(input, desired, snapshot) {
    if (input.type !== 'file') {
        const value = snapshot.value ?? desired.value;
        if (input.value !== value)
            input.value = value;
    }
    input.checked = snapshot.checked;
    restoreSelection(input, snapshot.selection);
}
function restoreTextarea(textarea, snapshot) {
    textarea.value = snapshot.value;
    restoreSelection(textarea, snapshot.selection);
}
function restoreSelectValue(select, state) {
    if (state.selectValue !== undefined && [...select.options].some(option => option.value === state.selectValue))
        select.value = state.selectValue;
}
function restoreLiveFormState(current, desired, state) {
    switch (current.tagName) {
        case 'INPUT':
            if (desired.tagName === 'INPUT' && state.input)
                restoreInput(current, desired, state.input);
            break;
        case 'TEXTAREA':
            if (state.textarea)
                restoreTextarea(current, state.textarea);
            break;
        case 'SELECT':
            restoreSelectValue(current, state);
            break;
        case 'OUTPUT':
            if (state.outputValue !== undefined)
                current.value = state.outputValue;
            break;
    }
}
function restorePositionPreview(current, state) {
    if (state.positionPreview === undefined)
        return;
    if (state.positionPreview === null)
        current.removeAttribute('data-preview');
    else
        current.setAttribute('data-preview', state.positionPreview);
    const fill = current.querySelector('.blind-art__fill');
    if (fill && state.positionFillStyle !== undefined && state.positionFillStyle !== null)
        fill.setAttribute('style', state.positionFillStyle);
}
function restoreDisclosureState(current, state) {
    if (state.detailsOpen !== undefined)
        current.open = state.detailsOpen;
    if (!state.popoverOpen || !current.hasAttribute('popover') || current.matches(':popover-open'))
        return;
    try {
        current.showPopover?.();
    }
    catch { /* A disconnected or unsupported popover stays closed. */ }
}
function restoreLiveElementState(current, desired, state) {
    restoreLiveFormState(current, desired, state);
    restorePositionPreview(current, state);
    restoreDisclosureState(current, state);
}
function syncNode(current, desired, preservePositionId) {
    if (current.nodeType === 3) {
        if (current.nodeValue !== desired.nodeValue)
            current.nodeValue = desired.nodeValue;
        return;
    }
    if (current.nodeType !== 1 || desired.nodeType !== 1)
        return;
    const currentElement = current;
    const desiredElement = desired;
    const state = captureElementState(currentElement, preservePositionId);
    copyAttributes(currentElement, desiredElement);
    syncChildren(currentElement, desiredElement, preservePositionId);
    restoreLiveElementState(currentElement, desiredElement, state);
}
/** Update rendered markup while keeping matching controls and their live state. */
export function reconcileMarkup(target, markup, options = {}) {
    const template = target.ownerDocument.createElement('template');
    template.innerHTML = markup;
    syncChildren(target, template.content, options.preservePositionId);
}
