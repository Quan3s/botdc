/**
 * Quên mật khẩu (chỉ tài khoản đã liên kết Discord).
 *
 * KV `pwreset:<web user id>` = { codeHash, expiresAt, sentAt, attempts }.
 * - Mã 6 chữ số, hết hạn 15 phút, dùng 1 lần.
 * - Sai 3 lần: tự sinh mã mới + gửi lại, reset attempts.
 * - Gửi lại thủ công chỉ sau 60 giây.
 *
 * Module không tự gửi Discord: web.js truyền hàm `send(code)` để test được.
 */
const crypto = require('crypto');
const db = require('./database');

const PREFIX = 'pwreset:';
const TTL_MS = 15 * 60 * 1000;
const RESEND_MS = 60 * 1000;
const MAX_ATTEMPTS = 3;

function hashCode(userId, code) {
    return crypto.createHash('sha256').update(`${String(userId)}:${String(code)}`).digest('hex');
}

function generateCode() {
    return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

async function readState(userId) {
    try {
        const raw = await db.getKv(PREFIX + String(userId));
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (e) {
        return null;
    }
}

async function writeState(userId, state) {
    await db.setKv(PREFIX + String(userId), JSON.stringify(state));
}

async function clearState(userId) {
    await db.setKv(PREFIX + String(userId), '');
}

/** Tạo mã mới, gửi qua Discord rồi mới lưu (gửi lỗi không để lại mã chết). */
async function issueCode(userId, send, now = Date.now()) {
    const code = generateCode();
    await send(code);
    const state = {
        codeHash: hashCode(userId, code),
        expiresAt: now + TTL_MS,
        sentAt: now,
        attempts: 0,
    };
    await writeState(userId, state);
    return { expiresAt: state.expiresAt, sentAt: state.sentAt };
}

/** Còn được gửi lại chưa (60 giây kể từ sentAt). */
async function canResend(userId, now = Date.now()) {
    const state = await readState(userId);
    if (!state) return { ok: true, waitMs: 0 };
    const waitMs = Math.max(0, RESEND_MS - (now - (Number(state.sentAt) || 0)));
    return { ok: waitMs === 0, waitMs };
}

/**
 * Kiểm mã:
 * - { ok:true } mã đúng (state đã xoá, dùng 1 lần).
 * - { ok:false, reason:'missing'|'expired'|'wrong'|'too_many', attemptsLeft?, regenerated? }
 * Sai đủ 3 lần -> gọi send() gửi mã mới và reset attempts.
 */
async function verifyCode(userId, code, send, now = Date.now()) {
    const state = await readState(userId);
    if (!state) return { ok: false, reason: 'missing' };
    if (now > Number(state.expiresAt)) {
        await clearState(userId);
        return { ok: false, reason: 'expired' };
    }
    if (hashCode(userId, String(code || '').trim()) !== state.codeHash) {
        state.attempts = Number(state.attempts || 0) + 1;
        if (state.attempts >= MAX_ATTEMPTS) {
            await clearState(userId);
            const sent = await issueCode(userId, send, now);
            return { ok: false, reason: 'too_many', regenerated: true, ...sent };
        }
        await writeState(userId, state);
        return { ok: false, reason: 'wrong', attemptsLeft: MAX_ATTEMPTS - state.attempts };
    }
    await clearState(userId);
    return { ok: true };
}

module.exports = {
    PREFIX,
    TTL_MS,
    RESEND_MS,
    MAX_ATTEMPTS,
    hashCode,
    generateCode,
    readState,
    issueCode,
    canResend,
    verifyCode,
};
