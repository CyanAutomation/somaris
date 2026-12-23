export function shouldDeferRefreshRender({ dragging = false, focusedTag = '', confirmationOpen = false, documentHidden = false } = {}) {
    return documentHidden || dragging || confirmationOpen || ['INPUT', 'SELECT', 'TEXTAREA'].includes(focusedTag.toUpperCase());
}
export function scrollPositionAfterRender({ settingsRoute, routeChanged, scrollY }) {
    return settingsRoute && routeChanged ? 0 : scrollY;
}
function disclosureKeys(root) {
    const counts = new Map();
    return [...root.querySelectorAll('details')].map((element, index) => {
        const explicit = element.dataset.preserveOpen || element.id;
        const label = element.querySelector('summary')?.textContent?.trim().replace(/\s+/g, ' ') || `details-${index}`;
        const count = counts.get(label) || 0;
        counts.set(label, count + 1);
        return { element, key: explicit ? `explicit:${explicit}` : `label:${label}:${count}` };
    });
}
export function captureOpenDisclosures(root) {
    return disclosureKeys(root).filter(item => item.element.hasAttribute('open')).map(item => item.key);
}
export function restoreOpenDisclosures(root, openKeys) {
    const open = new Set(openKeys);
    for (const item of disclosureKeys(root)) {
        if (open.has(item.key))
            item.element.setAttribute('open', '');
        else
            item.element.removeAttribute('open');
    }
}
