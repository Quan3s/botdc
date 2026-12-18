const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// DB tạm để test không ghi vào data/local-db.json (database.js đọc env lúc require).
const TMP_DB = path.join(os.tmpdir(), `money-safety-test-${process.pid}-${Date.now()}.json`);
process.env.LOCAL_DB_FILE = TMP_DB;

const db = require('../database');
const giftcodes = require('../giftcodes');

after(() => {
    try { fs.rmSync(TMP_DB, { force: true }); } catch (e) { /* ignore */ }
});

test('tryDebitCoins: thiếu số dư thì không trừ, đủ thì trừ đúng', async () => {
    await db.updateCoins('debit-1', 50);
    const poor = await db.tryDebitCoins('debit-1', 80);
    assert.equal(poor.ok, false);
    assert.equal(await db.getCoins('debit-1'), 50);
    const good = await db.tryDebitCoins('debit-1', 30);
    assert.equal(good.ok, true);
    assert.equal(await db.getCoins('debit-1'), 20);
});

test('tryDebitCoins: 5 lần trừ đồng thời không âm / không vượt số dư', async () => {
    await db.updateCoins('debit-2', 10);
    const results = await Promise.all(Array.from({ length: 5 }, () => db.tryDebitCoins('debit-2', 3)));
    assert.equal(results.filter(r => r.ok).length, 3); // 3 lần thành công = 9 xu
    assert.equal(await db.getCoins('debit-2'), 1);
});

test('tryDebitAcoin: cùng cơ chế với ACOIN', async () => {
    await db.updateAcoin('debit-a', 5);
    assert.equal((await db.tryDebitAcoin('debit-a', 6)).ok, false);
    assert.equal((await db.tryDebitAcoin('debit-a', 4)).ok, true);
    assert.equal(await db.getAcoin('debit-a'), 1);
});

test('patchOrderIf: 2 lần claim đồng thời chỉ 1 lần thắng', async () => {
    await db.createOrder({
        id: 'claim-order', buyer_id: 'b1', seller_id: 's1', shop_id: 'sh1',
        product_id: 'p1', item_name: 'X', quantity: 1, total: 10, currency: 'coin',
        status: 'pending', payout_state: 'pending', seller_amount: 9,
    });
    const [a, b] = await Promise.all([
        db.patchOrderIf('claim-order', { payout_state: 'pending' }, { payout_state: 'releasing' }),
        db.patchOrderIf('claim-order', { payout_state: 'pending' }, { payout_state: 'releasing' }),
    ]);
    assert.equal([a, b].filter(Boolean).length, 1);
});

test('getAndDeleteSession: claim session 1 lần (local)', async () => {
    await db.createSession('sid-money', 'user-1', 'test');
    const first = await db.getAndDeleteSession('sid-money');
    assert.ok(first);
    assert.equal(await db.getAndDeleteSession('sid-money'), null);
});

test('giftcode restore: mã thường dùng lại được sau khi cộng xu lỗi', async () => {
    await db.createGiftCode('RESTORE-1', 25);
    const redeemed = await giftcodes.redeem('user-1', 'RESTORE-1');
    assert.equal(redeemed.amount, 25);
    assert.equal(await giftcodes.redeem('user-2', 'RESTORE-1'), null);
    await giftcodes.restore(redeemed);
    const again = await giftcodes.redeem('user-2', 'RESTORE-1');
    assert.equal(again.amount, 25);
});

test('giftcode restore: event trả lại lượt của đúng user', async () => {
    await giftcodes.createEvent({ code: 'EVENT-RESTORE', amount: 40, maxUses: 5 });
    const redeemed = await giftcodes.redeem('user-3', 'EVENT-RESTORE');
    assert.equal(redeemed.kind, 'event');
    await assert.rejects(() => giftcodes.redeem('user-3', 'EVENT-RESTORE'), /đã dùng/);
    await giftcodes.restore(redeemed);
    const again = await giftcodes.redeem('user-3', 'EVENT-RESTORE');
    assert.equal(again.amount, 40);
});

test('decreaseDailyLimit: rollback lượt đã đánh dấu', async () => {
    const today = '2026-12-17';
    await db.increaseDailyLimit('limit-user', 'daily', today);
    assert.equal(await db.checkDailyLimit('limit-user', 'daily', today), 1);
    await db.decreaseDailyLimit('limit-user', 'daily', today);
    assert.equal(await db.checkDailyLimit('limit-user', 'daily', today), 0);
});
