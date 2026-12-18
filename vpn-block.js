/**
 * Chặn VPN / Tor / WARP (1.1.1.1) theo IP public của request.
 *
 * - Tra ip-api.com (free) 1 lần / IP, cache KV 24h, timeout 5s.
 * - Fail-open: dịch vụ lỗi hoặc không rõ thì cho qua (không chặn oan).
 * - Bật/tắt bằng KV `vpn_block_enabled` (mặc định bật).
 */
const db = require('./database');

const CACHE_PREFIX = 'ip_lookup:';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const ENABLED_KEY = 'vpn_block_enabled';
const LOOKUP_URL = 'http://ip-api.com/json/';
const LOOKUP_FIELDS = 'status,query,proxy,hosting,tor,as,isp';
const TIMEOUT_MS = 5000;

/** IPv4/IPv6 private, loopback, link-local, CGNAT... -> miễn kiểm tra (dev nội bộ). */
function isPrivateIp(value) {
    const ip = String(value || '').trim().replace(/^::ffff:/i, '');
    if (!ip || ip === 'localhost' || ip === '::1') return true;
    if (/^(10\.|127\.|0\.0\.0\.0$)/.test(ip)) return true;
    if (/^192\.168\./.test(ip)) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
    if (/^169\.254\./.test(ip)) return true;
    if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) return true; // CGNAT
    if (/^(fc|fd|fe80)/i.test(ip)) return true; // IPv6 ULA / link-local
    return false;
}

/**
 * Phân loại kết quả ip-api -> { blocked, reason }.
 * status 'fail' coi như không chặn (fail-open).
 */
function classifyLookup(data) {
    if (!data || String(data.status || '').toLowerCase() === 'fail') return { blocked: false, reason: '' };
    const reasons = [];
    if (data.proxy) reasons.push('vpn');
    if (data.tor) reasons.push('tor');
    if (data.hosting) reasons.push('datacenter');
    const org = `${data.as || ''} ${data.isp || ''}`;
    if (/cloudflare/i.test(org)) reasons.push('warp');
    return { blocked: reasons.length > 0, reason: reasons.join(',') };
}

async function isEnabled() {
    try {
        const raw = await db.getKv(ENABLED_KEY);
        return raw == null || raw === '' ? true : String(raw) !== 'false';
    } catch (e) {
        return true;
    }
}

async function setEnabled(value) {
    const enabled = value !== false;
    await db.setKv(ENABLED_KEY, enabled ? 'true' : 'false');
    return enabled;
}

async function readCache(ip) {
    try {
        const raw = await db.getKv(CACHE_PREFIX + ip);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || Date.now() - Number(parsed.at || 0) > CACHE_TTL_MS) return null;
        return parsed.value || null;
    } catch (e) {
        return null;
    }
}

async function writeCache(ip, value) {
    try {
        await db.setKv(CACHE_PREFIX + ip, JSON.stringify({ at: Date.now(), value }));
    } catch (e) { /* cache lỗi không ảnh hưởng quyết định */ }
}

/**
 * Kiểm tra 1 IP. `fetcher` mặc định là fetch thật (test inject để không gọi mạng).
 * Không bao giờ ném lỗi: lỗi mạng/dịch vụ -> fail-open.
 */
async function check(ip, { fetcher = fetch } = {}) {
    const address = String(ip || '').trim();
    if (!address || isPrivateIp(address)) return { blocked: false, reason: 'private' };
    const cached = await readCache(address);
    if (cached) return cached;
    try {
        const res = await fetcher(
            `${LOOKUP_URL}${encodeURIComponent(address)}?fields=${LOOKUP_FIELDS}`,
            { signal: AbortSignal.timeout(TIMEOUT_MS) },
        );
        const data = await res.json();
        const verdict = classifyLookup(data);
        await writeCache(address, verdict);
        return verdict;
    } catch (e) {
        return { blocked: false, reason: 'lookup-failed' };
    }
}

module.exports = {
    CACHE_PREFIX,
    CACHE_TTL_MS,
    ENABLED_KEY,
    LOOKUP_URL,
    isPrivateIp,
    classifyLookup,
    isEnabled,
    setEnabled,
    check,
    _readCache: readCache,
};
