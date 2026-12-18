/**
 * IP public của máy chủ chạy web.
 *
 * - Ưu tiên env `PUBLIC_IP` / `HOST_PUBLIC_IP` (nguồn "env ...").
 * - Nếu không có, đọc cache KV `host_public_ip` do server.js ghi **1 lần lúc khởi động**
 *   từ api.ipify.org - không gọi lại dịch vụ IP mỗi request.
 */
const db = require('./database');

const KV_KEY = 'host_public_ip';

/** IP cấu hình tay qua env (nếu có). */
function fromEnv() {
    const name = process.env.PUBLIC_IP != null ? 'PUBLIC_IP' : process.env.HOST_PUBLIC_IP != null ? 'HOST_PUBLIC_IP' : '';
    const ip = String(name ? process.env[name] : '').trim();
    return ip ? { ip, source: `env ${name}`, checkedAt: null } : null;
}

/** Đọc IP public: env trước, rồi cache KV; không gọi mạng. */
async function read() {
    const env = fromEnv();
    if (env) return env;
    let raw = null;
    try { raw = await db.getKv(KV_KEY); } catch (e) { raw = null; }
    if (!raw) return { ip: '', source: '', checkedAt: null };
    try {
        const parsed = JSON.parse(raw);
        return {
            ip: String(parsed.ip || ''),
            source: String(parsed.source || 'cache'),
            checkedAt: parsed.checkedAt || null,
        };
    } catch (e) {
        return { ip: '', source: '', checkedAt: null };
    }
}

/** Lưu IP lấy lúc khởi động (server.js gọi 1 lần). */
async function remember(ip, source = 'api.ipify.org') {
    const value = String(ip || '').trim();
    if (!value) return null;
    const info = { ip: value, source, checkedAt: new Date().toISOString() };
    await db.setKv(KV_KEY, JSON.stringify(info));
    return info;
}

module.exports = { KV_KEY, fromEnv, read, remember };
