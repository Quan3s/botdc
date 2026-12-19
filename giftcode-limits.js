/**
 * Giới hạn giftcode cho quản lý (admin thật không bị áp dụng).
 *
 * - Cap coin/ngày: KV `giftcode_manager_daily_cap` (0 = không giới hạn).
 * - Đã dùng theo ngày VN: KV `giftcode_manager_used:<userId>:<YYYY-MM-DD>`,
 *   sang ngày mới tự reset vì key đổi (00:00 giờ VN).
 * - Khoá trong process cho read-modify-write; multi-instance cần khoá DB.
 */
const db = require('./database');
const { getTodayString } = require('./utils');

const CAP_KEY = 'giftcode_manager_daily_cap';
const USED_PREFIX = 'giftcode_manager_used:';
const MAX_CAP = 1000000000;

const locks = new Map();
function withLock(fn) {
    const name = 'giftcode-cap';
    const previous = locks.get(name) || Promise.resolve();
    const run = previous.catch(() => {}).then(fn);
    const tail = run.catch(() => {});
    locks.set(name, tail);
    return run.finally(() => { if (locks.get(name) === tail) locks.delete(name); });
}

/** Cap hiện tại; 0 = không giới hạn. */
async function getCap() {
    try {
        const value = parseInt(await db.getKv(CAP_KEY), 10);
        return Number.isFinite(value) && value > 0 ? Math.min(MAX_CAP, value) : 0;
    } catch (e) {
        return 0;
    }
}

async function setCap(value) {
    const cap = Math.max(0, Math.min(MAX_CAP, parseInt(value, 10) || 0));
    await db.setKv(CAP_KEY, String(cap));
    return cap;
}

function usedKey(userId, date) {
    return `${USED_PREFIX}${String(userId)}:${String(date)}`;
}

async function getUsed(userId, date = getTodayString()) {
    try {
        const value = parseInt(await db.getKv(usedKey(userId, date)), 10);
        return Number.isFinite(value) && value > 0 ? value : 0;
    } catch (e) {
        return 0;
    }
}

/** { cap, used, remaining (null nếu không giới hạn), date }. */
async function usage(userId, date = getTodayString()) {
    const cap = await getCap();
    const used = await getUsed(userId, date);
    return { cap, used, remaining: cap > 0 ? Math.max(0, cap - used) : null, date };
}

/**
 * Giữ trước `amount` coin vào cap của ngày.
 * - isAdmin: bỏ qua hoàn toàn (admin thật không cap).
 * - cap 0: không giới hạn nhưng vẫn ghi nhận đã dùng để hiển thị.
 * Trả { ok, cap, used, remaining, need? }.
 */
async function reserve({ userId, amount, isAdmin = false, date = getTodayString() } = {}) {
    const value = Math.max(0, Math.floor(Number(amount) || 0));
    const id = String(userId || '');
    if (!id) throw new Error('Thiếu user id.');
    if (isAdmin) {
        return { ok: true, ...(await usage(id, date)), bypass: true };
    }
    return await withLock(async () => {
        const cap = await getCap();
        const used = await getUsed(id, date);
        if (cap > 0 && used + value > cap) {
            return { ok: false, cap, used, remaining: Math.max(0, cap - used), need: value, date };
        }
        const next = used + value;
        await db.setKv(usedKey(id, date), String(next));
        return { ok: true, cap, used: next, remaining: cap > 0 ? Math.max(0, cap - next) : null, date };
    });
}

/** Hoàn lại phần đã giữ khi tạo giftcode thất bại. */
async function release({ userId, amount, isAdmin = false, date = getTodayString() } = {}) {
    if (isAdmin) return;
    const value = Math.max(0, Math.floor(Number(amount) || 0));
    if (!value) return;
    await withLock(async () => {
        const used = await getUsed(userId, date);
        await db.setKv(usedKey(userId, date), String(Math.max(0, used - value)));
    });
}

/** Chặn event code với người không phải admin thật (server-side, không chỉ UI). */
function assertCanCreateEvent(isAdmin) {
    if (isAdmin) return;
    const error = new Error('Quản lý giftcode không được tạo event code.');
    error.status = 403;
    throw error;
}

module.exports = {
    CAP_KEY,
    USED_PREFIX,
    MAX_CAP,
    getCap,
    setCap,
    usedKey,
    getUsed,
    usage,
    reserve,
    release,
    assertCanCreateEvent,
};
