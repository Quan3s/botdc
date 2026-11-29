/**
 * Thông báo hệ thống: admin gửi 1 lần -> web user nhận toast/menu, bot đăng lên mọi kênh.
 * Dùng KV để mọi instance Render cùng thấy một thông báo đang hoạt động.
 */
'use strict';
const db = require('./database');

const KV_KEY = 'admin_notification';
const DEFAULT_TTL_MS = 10 * 60 * 1000;
const MAX_MESSAGE_LENGTH = 500;

let discordSender = null;

/** Bot (server.js) đăng ký sender: gửi thông báo lên mọi kênh text có quyền. */
function setDiscordSender(fn) {
    discordSender = typeof fn === 'function' ? fn : null;
}

function normalizeMessage(value) {
    return String(value == null ? '' : value)
        .replace(/\r/g, '')
        .replace(/[\u0000-\u001F\u007F]/g, ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
}

function validateMessage(value, maxLength = MAX_MESSAGE_LENGTH) {
    const message = normalizeMessage(value);
    if (!message) {
        const err = new Error('Nội dung thông báo không được để trống.');
        err.status = 400;
        throw err;
    }
    if (message.length > maxLength) {
        const err = new Error(`Nội dung thông báo tối đa ${maxLength} ký tự.`);
        err.status = 400;
        throw err;
    }
    return message;
}

/** Gửi sang Discord qua bot (không dùng webhook). Không làm hỏng thông báo web nếu bot lỗi. */
async function sendToDiscord(message) {
    if (!discordSender) return { ok: false, error: 'Bot chưa sẵn sàng để gửi thông báo.' };
    try {
        const result = await discordSender(message);
        return { ok: true, channel: 'bot', ...(result && typeof result === 'object' ? result : {}) };
    } catch (e) {
        return { ok: false, error: String(e && e.message || e).slice(0, 300) };
    }
}

/** Lưu thông báo đang hoạt động rồi đẩy sang Discord. */
async function publish({ message, by = '', ttlMs = DEFAULT_TTL_MS } = {}) {
    const text = validateMessage(message);
    const now = Date.now();
    const lifetime = Math.max(1000, Number(ttlMs) || DEFAULT_TTL_MS);
    const notification = {
        id: `n-${now}-${Math.random().toString(36).slice(2, 8)}`,
        message: text,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + lifetime).toISOString(),
        by: String(by || ''),
    };
    await db.setKv(KV_KEY, JSON.stringify(notification));
    const discord = await sendToDiscord(text);
    return { notification, discord };
}

/** Thông báo hiện tại (null nếu hết hạn/chưa có). */
async function current() {
    const raw = await db.getKv(KV_KEY);
    if (!raw) return null;
    let notification;
    try { notification = JSON.parse(raw); } catch (e) { return null; }
    if (!notification || !notification.id || !notification.message) return null;
    if (notification.expiresAt && Date.parse(notification.expiresAt) <= Date.now()) return null;
    return notification;
}

async function clear() {
    await db.setKv(KV_KEY, '');
}

module.exports = {
    KV_KEY,
    DEFAULT_TTL_MS,
    MAX_MESSAGE_LENGTH,
    setDiscordSender,
    normalizeMessage,
    validateMessage,
    sendToDiscord,
    publish,
    current,
    clear,
};
