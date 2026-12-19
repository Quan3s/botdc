const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// DB tạm để test không ghi vào data/local-db.json (database.js đọc env lúc require).
const TMP_DB = path.join(os.tmpdir(), `donate-test-${process.pid}-${Date.now()}.json`);
process.env.LOCAL_DB_FILE = TMP_DB;

const donate = require('../donate');
const db = require('../database');

after(() => {
    try { fs.rmSync(TMP_DB, { force: true }); } catch (e) { /* ignore */ }
});

const user = id => ({ id, username: `User${id}` });
const key = id => `web_${id}`;
async function reset() { await db.setKv(donate.REQUESTS_KEY, '[]'); }
async function fund(id, coins) { await db.updateCoins(key(id), coins); }

test('phí donate 5% làm tròn lên', () => {
    assert.deepEqual(donate.computeDonation(100), { amount: 100, fee: 5, total: 105 });
    assert.deepEqual(donate.computeDonation(101), { amount: 101, fee: 6, total: 107 }); // ceil(5.05)
    assert.deepEqual(donate.computeDonation(1), { amount: 1, fee: 1, total: 2 });
    assert.deepEqual(donate.computeDonation(0), { amount: 0, fee: 0, total: 0 });
});

test('tạo yêu cầu: tối thiểu 1 coin, không giới hạn tối đa', async () => {
    await reset();
    await assert.rejects(() => donate.createRequest({ webUser: user('a1'), userKey: key('a1'), amount: 0 }), /tối thiểu/);
    await assert.rejects(() => donate.createRequest({ webUser: user('a1'), userKey: key('a1'), amount: -5 }), /tối thiểu/);
    const big = await donate.createRequest({ webUser: user('a1'), userKey: key('a1'), amount: 1000000000 });
    assert.equal(big.amount, 1000000000);
});

test('tối đa 5 yêu cầu đang mở; huỷ 1 thì tạo tiếp được', async () => {
    await reset();
    for (let i = 0; i < 5; i++) {
        await donate.createRequest({ webUser: user('a2'), userKey: key('a2'), amount: 10 });
    }
    await assert.rejects(() => donate.createRequest({ webUser: user('a2'), userKey: key('a2'), amount: 10 }), /5 yêu cầu/);
    const list = await donate.listRequests();
    const mine = list.filter(r => String(r.userId) === 'a2' && r.status === 'open');
    await donate.cancelRequest(mine[0].id, 'a2');
    const again = await donate.createRequest({ webUser: user('a2'), userKey: key('a2'), amount: 10 });
    assert.equal(again.status, 'open');
});

test('không tự donate cho chính mình', async () => {
    await reset();
    await fund('a3', 1000);
    const row = await donate.createRequest({ webUser: user('a3'), userKey: key('a3'), amount: 100 });
    await assert.rejects(
        () => donate.donate(row.id, { donorUser: user('a3'), donorKey: key('a3'), amount: 100 }),
        /tự donate/,
    );
});

test('donate: trừ người gửi (amount + phí), cộng đúng amount cho chủ, done khi đủ', async () => {
    await reset();
    await fund('owner1', 0);
    await fund('donor1', 1000);
    const row = await donate.createRequest({ webUser: user('owner1'), userKey: key('owner1'), amount: 100 });
    const donorBefore = await db.getCoins(key('donor1'));

    const result = await donate.donate(row.id, { donorUser: user('donor1'), donorKey: key('donor1'), amount: 100 });
    assert.equal(result.fee, 5);
    assert.equal(result.total, 105);
    assert.equal(await db.getCoins(key('donor1')), donorBefore - 105);
    assert.equal(await db.getCoins(key('owner1')), 100);
    assert.equal(result.request.status, 'done');
    assert.equal(result.request.donated, 100);
    assert.equal(result.request.donors.length, 1);
});

test('donate một phần: cộng dồn tới khi đủ, mỗi lần có phí riêng', async () => {
    await reset();
    await fund('owner2', 0);
    await fund('donor2', 1000);
    const row = await donate.createRequest({ webUser: user('owner2'), userKey: key('owner2'), amount: 100 });
    const first = await donate.donate(row.id, { donorUser: user('donor2'), donorKey: key('donor2'), amount: 40 });
    assert.equal(first.request.status, 'open');
    assert.equal(first.request.remaining, 60);
    const second = await donate.donate(row.id, { donorUser: user('donor2'), donorKey: key('donor2'), amount: 60 });
    assert.equal(second.request.status, 'done');
    assert.equal(await db.getCoins(key('owner2')), 100);
});

test('donate: vượt phần còn lại / thiếu coin / yêu cầu đã đóng đều bị chặn', async () => {
    await reset();
    await fund('owner3', 0);
    await fund('donor3', 50);
    const row = await donate.createRequest({ webUser: user('owner3'), userKey: key('owner3'), amount: 100 });

    await assert.rejects(
        () => donate.donate(row.id, { donorUser: user('donor3'), donorKey: key('donor3'), amount: 101 }),
        /chỉ cần thêm/,
    );
    await assert.rejects(
        () => donate.donate(row.id, { donorUser: user('donor3'), donorKey: key('donor3'), amount: 100 }),
        /không đủ coin/,
    );
    assert.equal(await db.getCoins(key('donor3')), 50, 'lỗi thì không trừ coin');

    await fund('donor4', 200);
    await donate.donate(row.id, { donorUser: user('donor4'), donorKey: key('donor4'), amount: 100 });
    await assert.rejects(
        () => donate.donate(row.id, { donorUser: user('donor3'), donorKey: key('donor3'), amount: 1 }),
        /đã đóng|nhận đủ/,
    );
});

test('huỷ: chỉ chủ yêu cầu mới huỷ được', async () => {
    await reset();
    const row = await donate.createRequest({ webUser: user('owner4'), userKey: key('owner4'), amount: 10 });
    await assert.rejects(() => donate.cancelRequest(row.id, 'nguoi-khac'), /Chỉ chủ/i);
    const cancelled = await donate.cancelRequest(row.id, 'owner4');
    assert.equal(cancelled.status, 'cancelled');
    await assert.rejects(() => donate.cancelRequest(row.id, 'owner4'), /không còn mở/);
});
