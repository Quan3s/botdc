/**
 * Tempmail 2 provider. Server giữ mọi secret/token; client chỉ gọi /api/tempmail/*.
 *
 * 1. cloudflare (giá deviceCosts.TEMPMAIL_CF, mặc định 10 xu khi TẠO địa chỉ):
 *    - Domain nhận mail: hquaml.de5.net (env TEMPMAIL_CF_DOMAIN).
 *    - Đọc mail qua WebSocket hub của Cloudflare Worker:
 *      wss://snowy-cloud-f577.qu4n5s.workers.dev/ws?key=<WS_KEY>
 *      (env TEMPMAIL_WS_URL / WS_KEY; key mặc định 'asynctas' như bmh-buff).
 *    - Hub đẩy JSON { to, from, raw, received_at }; server buffer rồi trả text đã parse.
 *    - Không có endpoint HTTP list/get công khai - đúng như code bmh-buff.
 * 2. inboxkitten (free): API công khai https://api.inboxkitten.com/api/v1
 *    - list: /mail/list?recipient=<address>, get: /mail/get?mailId=<id>.
 */
const crypto = require('crypto');

const PROVIDERS = Object.freeze({
    cloudflare: Object.freeze({
        id: 'cloudflare', label: 'Cloudflare (tự host)', domain: 'hquaml.de5.net',
        costKey: 'TEMPMAIL_CF', free: false,
    }),
    inboxkitten: Object.freeze({
        id: 'inboxkitten', label: 'InboxKitten (free)', domain: 'inboxkitten.com',
        costKey: null, free: true,
    }),
});
const PROVIDER_IDS = Object.keys(PROVIDERS);
const IK_BASE = 'https://api.inboxkitten.com/api/v1';

/** '' = rỗng, null = sai, còn lại là địa chỉ chuẩn hoá. */
function normalizeAddress(value) {
    const raw = String(value == null ? '' : value).trim().toLowerCase();
    if (!raw) return '';
    return /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(raw) ? raw : null;
}

function randomAddress(domain) {
    const host = String(domain || '').trim() || 'inboxkitten.com';
    return `u${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}@${host}`;
}

/** '' = không hợp lệ, còn lại là provider id. */
function parseProvider(value) {
    const id = String(value || '').trim().toLowerCase();
    return PROVIDERS[id] ? id : '';
}

/** Bỏ HTML, giải entity cơ bản - client chỉ nhận text thuần. */
function stripHtml(html) {
    return String(html || '')
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/\s+/g, ' ')
        .trim();
}

/** Parse raw MIME đơn giản: subject/from + text/plain (fallback bỏ HTML). */
function parseRawMail(raw) {
    const text = String(raw || '');
    const splitAt = text.search(/\r?\n\r?\n/);
    const head = splitAt >= 0 ? text.slice(0, splitAt) : text;
    const body = splitAt >= 0 ? text.slice(splitAt).trim() : '';
    const header = name => {
        const m = head.match(new RegExp(`^${name}:\\s*(.+)$`, 'im'));
        return m ? m[1].trim() : '';
    };
    const subject = header('Subject');
    const from = header('From');
    const isHtml = /content-type:\s*text\/html/i.test(head);
    const content = isHtml ? stripHtml(body) : body.replace(/\r/g, '');
    return { subject, from, text: content.slice(0, 8000) };
}

/** Tin nhắn từ WS hub -> shape thống nhất (id ổn định theo nội dung). */
function parseHubMail(message) {
    if (!message || !message.to) return null;
    const parsed = parseRawMail(message.raw);
    const receivedAt = Number(message.received_at) || Date.now();
    const id = crypto.createHash('sha1').update(`${message.to}|${receivedAt}|${message.raw || ''}`).digest('hex').slice(0, 16);
    return {
        id,
        to: String(message.to),
        from: parsed.from || String(message.from || ''),
        subject: parsed.subject,
        text: parsed.text,
        receivedAt,
    };
}

function pickList(data) {
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.data)) return data.data;
    if (data && Array.isArray(data.mails)) return data.mails;
    if (data && Array.isArray(data.mail_list)) return data.mail_list;
    return [];
}

/** Chuẩn hoá list inboxkitten -> [{ id, subject, from, receivedAt }]. */
function parseInboxKittenList(data) {
    return pickList(data).map(row => ({
        id: String((row && (row.id || row.mailId || row.mail_id)) || ''),
        subject: String((row && (row.subject || row.mail_subject)) || ''),
        from: String((row && (row.from || row.mail_from)) || ''),
        receivedAt: Number(row && (row.timestamp || row.receivedAt || row.createdAt)) || 0,
    })).filter(row => row.id);
}

/** Chuẩn hoá chi tiết mail inboxkitten -> text thuần. */
function parseInboxKittenMail(data) {
    const row = data && (data.data || data.mail || data) || {};
    const raw = row.raw || row.body || row.content || '';
    const parsed = raw ? parseRawMail(raw) : { subject: '', from: '', text: '' };
    return {
        subject: String(row.subject || parsed.subject || ''),
        from: String(row.from || parsed.from || ''),
        text: stripHtml(row.text || row.body_text || parsed.text || row.html || row.body_html || '').slice(0, 8000),
    };
}

async function requestJson(url, { fetcher = fetch, timeoutMs = 15000 } = {}) {
    const res = await fetcher(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    const raw = await res.text();
    if (!res.ok) throw new Error(`Dịch vụ mail lỗi HTTP ${res.status}.`);
    try { return JSON.parse(raw); } catch (e) { throw new Error('Dịch vụ mail trả dữ liệu không hợp lệ.'); }
}

async function listInboxKitten(address, { fetcher = fetch } = {}) {
    const data = await requestJson(`${IK_BASE}/mail/list?recipient=${encodeURIComponent(address)}`, { fetcher });
    return parseInboxKittenList(data);
}

async function readInboxKitten(id, { fetcher = fetch } = {}) {
    const data = await requestJson(`${IK_BASE}/mail/get?mailId=${encodeURIComponent(id)}`, { fetcher });
    return parseInboxKittenMail(data);
}

// ==================== CLOUDFLARE WS HUB ====================
const hub = { socket: null, connected: false, mails: [], retry: null };

function hubUrl() {
    const url = String(process.env.TEMPMAIL_WS_URL || 'wss://snowy-cloud-f577.qu4n5s.workers.dev/ws').trim();
    const key = String(process.env.WS_KEY || 'asynctas').trim();
    return `${url}${url.includes('?') ? '&' : '?'}key=${encodeURIComponent(key)}`;
}

/** Mở 1 kết nối WS dùng chung (buffer 500 mail gần nhất). */
function ensureHub() {
    if (hub.socket) return hub;
    const WS = globalThis.WebSocket;
    if (!WS) throw new Error('Môi trường không hỗ trợ WebSocket để đọc tempmail Cloudflare.');
    const socket = new WS(hubUrl());
    hub.socket = socket;
    hub.connected = false;
    socket.onopen = () => { hub.connected = true; };
    socket.onmessage = event => {
        const data = typeof event.data === 'string' ? event.data : '';
        if (!data || data === 'pong') return;
        try {
            const parsed = parseHubMail(JSON.parse(data));
            if (!parsed) return;
            hub.mails.push(parsed);
            if (hub.mails.length > 500) hub.mails.splice(0, hub.mails.length - 500);
        } catch (e) { /* bỏ mail hỏng */ }
    };
    const drop = () => {
        if (hub.socket !== socket) return;
        hub.socket = null;
        hub.connected = false;
        clearTimeout(hub.retry);
        hub.retry = setTimeout(ensureHub, 3000);
        if (hub.retry.unref) hub.retry.unref();
    };
    socket.onclose = drop;
    socket.onerror = () => { try { socket.close(); } catch (e) { /* ignore */ } drop(); };
    return hub;
}

function listCloudflare(address) {
    const box = ensureHub();
    const needle = String(address || '').toLowerCase();
    return box.mails
        .filter(mail => String(mail.to).toLowerCase().includes(needle))
        .sort((a, b) => b.receivedAt - a.receivedAt);
}

function readCloudflare(id) {
    const mail = hub.mails.find(item => String(item.id) === String(id));
    if (!mail) throw new Error('Không tìm thấy mail trong bộ đệm (mail cũ có thể đã bị xoá).');
    return { subject: mail.subject, from: mail.from, text: mail.text };
}

module.exports = {
    PROVIDERS,
    PROVIDER_IDS,
    IK_BASE,
    normalizeAddress,
    randomAddress,
    parseProvider,
    stripHtml,
    parseRawMail,
    parseHubMail,
    parseInboxKittenList,
    parseInboxKittenMail,
    hubUrl,
    listInboxKitten,
    readInboxKitten,
    listCloudflare,
    readCloudflare,
};
