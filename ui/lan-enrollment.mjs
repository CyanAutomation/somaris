export const SHELLY_LAN_DRIVERS = [
    {
        id: 'shelly_cover',
        label: 'Shelly 2 / 2PM · Cover profile',
        componentHint: 'Use the Cover component ID provided by the Shelly device.',
        maxComponentId: null,
    },
    {
        id: 'shelly_rgbw_pm_light',
        label: 'Shelly Plus RGBW PM · light profile',
        componentHint: 'Choose a Light output from 0 to 3, configured in light profile.',
        maxComponentId: 3,
    },
];
export function parseShellyOrigin(value) {
    let url;
    try {
        url = new URL(value.trim());
    }
    catch {
        return { error: 'Enter a complete HTTP or HTTPS IP address, such as http://192.168.1.20.' };
    }
    const host = url.hostname;
    const isIpv4 = host.split('.').length === 4 && host.split('.').every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255);
    const isIpv6 = host.startsWith('[') && host.endsWith(']');
    if (!['http:', 'https:'].includes(url.protocol) || (!isIpv4 && !isIpv6) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
        return { error: 'Enter a bare HTTP(S) IP origin without a path or credentials.' };
    }
    if (!isPrivateLanIp(host))
        return { error: 'Enter a private LAN IPv4 or unique-local IPv6 address.' };
    return { origin: url.origin };
}
/** Checks a URL.hostname value for RFC1918 IPv4 or unique-local IPv6 scope. */
export function isPrivateLanIp(host) {
    const ipv4 = host.split('.');
    if (ipv4.length === 4 && ipv4.every(part => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255)) {
        const [first = 0, second = 0] = ipv4.map(Number);
        return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
    }
    if (!host.startsWith('[') || !host.endsWith(']'))
        return false;
    const firstSegment = host.slice(1, -1).split(':')[0];
    if (firstSegment && !/^[0-9a-f]{1,4}$/i.test(firstSegment))
        return false;
    const firstValue = Number.parseInt(firstSegment || '0', 16);
    return Number.isInteger(firstValue) && firstValue >= 0xfc00 && firstValue <= 0xfdff;
}
export function validateShellyComponentId(driverId, value) {
    const raw = value.trim();
    if (!/^\d+$/.test(raw))
        return 'Enter a whole-number component ID.';
    const componentId = Number(raw);
    if (!Number.isSafeInteger(componentId) || componentId < 0 || componentId > 4_294_967_295) {
        return 'Component ID must be between 0 and 4294967295.';
    }
    if (driverId === 'shelly_rgbw_pm_light' && componentId > 3) {
        return 'The RGBW PM light profile supports component IDs 0 to 3.';
    }
    return '';
}
