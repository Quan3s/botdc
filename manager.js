/**
 * Lương quản lý: điểm danh 1 lần/ngày (giờ VN) nhận xu.
 *
 * - Lương mặc định 100 xu/ngày, admin đổi qua KV `manager_salary`.
 * - Điểm danh lưu `manager_checkin:<web user id>` = ngày VN đã điểm danh.
 * - Chỉ người có ít nhất 1 role quản lý mới được điểm danh (kiểm tra ở web.js).
 */
const db = require('./database');

const SALARY_KEY = 'manager_salary';
const CHECKIN_PREFIX = 'manager_checkin:';
const DEFAULT_SALARY = 100;

async function getSalary() {
    try {
        const value = parseInt(await db.getKv(SALARY_KEY), 10);
        return Number.isFinite(value) && value >= 0 ? value : DEFAULT_SALARY;
    } catch (e) {
        return DEFAULT_SALARY;
    }
}

async function setSalary(value) {
    const amount = Math.max(0, Math.min(1000000, parseInt(value, 10) || 0));
    await db.setKv(SALARY_KEY, String(amount));
    return amount;
}

async function getCheckin(userId) {
    try { return String((await db.getKv(CHECKIN_PREFIX + String(userId))) || ''); }
    catch (e) { return ''; }
}

/**
 * Điểm danh hôm nay: khoá theo user để 2 request đồng thời không cộng 2 lần.
 * Cộng xu lỗi thì trả lại trạng thái điểm danh cũ.
 */
async function checkin(userId, userKey, today) {
    const checkinKey = CHECKIN_PREFIX + String(userId);
    return await db._withBalanceLock(`manager-checkin:${userId}`, async () => {
        const last = String((await db.getKv(checkinKey)) || '');
        const amount = await getSalary();
        if (last === String(today)) return { ok: false, already: true, amount, date: String(today), lastDate: last };
        await db.setKv(checkinKey, String(today));
        let newBalance;
        try {
            newBalance = await db.updateCoins(userKey, amount);
        } catch (e) {
            await db.setKv(checkinKey, last).catch(() => {});
            throw e;
        }
        return { ok: true, amount, date: String(today), newBalance };
    });
}

module.exports = {
    SALARY_KEY,
    CHECKIN_PREFIX,
    DEFAULT_SALARY,
    getSalary,
    setSalary,
    getCheckin,
    checkin,
};
