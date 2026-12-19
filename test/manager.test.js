const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// DB tạm để test không ghi vào data/local-db.json (database.js đọc env lúc require).
const TMP_DB = path.join(os.tmpdir(), `manager-test-${process.pid}-${Date.now()}.json`);
process.env.LOCAL_DB_FILE = TMP_DB;

const manager = require('../manager');
const db = require('../database');

after(() => {
    try { fs.rmSync(TMP_DB, { force: true }); } catch (e) { /* ignore */ }
});

test('lương mặc định 100 khi chưa cấu hình', async () => {
    await db.setKv(manager.SALARY_KEY, '');
    assert.equal(await manager.getSalary(), 100);
});

test('đổi lương rồi điểm danh nhận đúng số mới', async () => {
    await manager.setSalary(250);
    const result = await manager.checkin('m1', 'web-m1', '2026-12-19');
    assert.equal(result.ok, true);
    assert.equal(result.amount, 250);
    assert.equal(await db.getCoins('web-m1'), 250);
});

test('điểm danh 1 lần/ngày, hôm sau điểm danh lại được', async () => {
    await manager.setSalary(100);
    const first = await manager.checkin('m2', 'web-m2', '2026-12-19');
    assert.equal(first.ok, true);
    assert.equal(first.amount, 100);

    const second = await manager.checkin('m2', 'web-m2', '2026-12-19');
    assert.equal(second.ok, false);
    assert.equal(second.already, true);
    assert.equal(await db.getCoins('web-m2'), 100);

    const nextDay = await manager.checkin('m2', 'web-m2', '2026-12-20');
    assert.equal(nextDay.ok, true);
    assert.equal(await db.getCoins('web-m2'), 200);
});
