const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// DB tạm để test không ghi vào data/local-db.json (database.js đọc env lúc require).
const TMP_DB = path.join(os.tmpdir(), `giftcode-limits-test-${process.pid}-${Date.now()}.json`);
process.env.LOCAL_DB_FILE = TMP_DB;

const limits = require('../giftcode-limits');
const db = require('../database');

after(() => {
    try { fs.rmSync(TMP_DB, { force: true }); } catch (e) { /* ignore */ }
});

test('mặc định không giới hạn nhưng vẫn ghi nhận đã dùng', async () => {
    await db.setKv(limits.CAP_KEY, '');
    const result = await limits.reserve({ userId: 'u1', amount: 100, date: '2026-12-20' });
    assert.equal(result.ok, true);
    assert.equal(result.cap, 0);
    assert.equal(result.remaining, null);
    assert.equal(await limits.getUsed('u1', '2026-12-20'), 100);
});

test('cap trừ dần và chặn khi hết', async () => {
    await limits.setCap(3000);
    await db.setKv(limits.usedKey('u2', '2026-12-20'), '');

    let result = await limits.reserve({ userId: 'u2', amount: 100, date: '2026-12-20' });
    assert.equal(result.ok, true);
    assert.equal(result.remaining, 2900);

    result = await limits.reserve({ userId: 'u2', amount: 2900, date: '2026-12-20' });
    assert.equal(result.ok, true);
    assert.equal(result.remaining, 0);

    result = await limits.reserve({ userId: 'u2', amount: 1, date: '2026-12-20' });
    assert.equal(result.ok, false);
    assert.equal(result.need, 1);
});

test('tổng giá trị amount × count được tính chung', async () => {
    await limits.setCap(1000);
    const result = await limits.reserve({ userId: 'u5', amount: 250 * 4, date: '2026-12-20' });
    assert.equal(result.ok, true);
    assert.equal(result.remaining, 0);
});

test('sang ngày mới (00:00 VN) tự reset', async () => {
    await limits.setCap(3000);
    assert.equal((await limits.reserve({ userId: 'u3', amount: 3000, date: '2026-12-20' })).ok, true);
    assert.equal((await limits.reserve({ userId: 'u3', amount: 1, date: '2026-12-20' })).ok, false);
    const next = await limits.reserve({ userId: 'u3', amount: 3000, date: '2026-12-21' });
    assert.equal(next.ok, true);
    assert.equal(next.remaining, 0);
});

test('admin thật không bị cap và không ghi used', async () => {
    await limits.setCap(10);
    await db.setKv(limits.usedKey('admin1', '2026-12-20'), '10');
    const result = await limits.reserve({ userId: 'admin1', amount: 999999, isAdmin: true, date: '2026-12-20' });
    assert.equal(result.ok, true);
    assert.equal(result.bypass, true);
    assert.equal(await limits.getUsed('admin1', '2026-12-20'), 10);
});

test('event code: manager bị chặn, admin được phép', () => {
    assert.throws(() => limits.assertCanCreateEvent(false), /không được tạo event/);
    assert.doesNotThrow(() => limits.assertCanCreateEvent(true));
});

test('release hoàn phần đã giữ', async () => {
    await limits.setCap(1000);
    await limits.reserve({ userId: 'u4', amount: 500, date: '2026-12-20' });
    await limits.release({ userId: 'u4', amount: 200, date: '2026-12-20' });
    assert.equal(await limits.getUsed('u4', '2026-12-20'), 300);
});
