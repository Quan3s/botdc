const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

// DB + thư mục chat tạm để test không ghi vào data/ của repo.
const TMP_DIR = path.join(os.tmpdir(), `security-fixes-test-${process.pid}-${Date.now()}`);
const TMP_DB = path.join(TMP_DIR, 'local-db.json');
fs.mkdirSync(TMP_DIR, { recursive: true });
process.env.LOCAL_DB_FILE = TMP_DB;
process.env.MARKETPLACE_DATA_DIR = TMP_DIR;
process.env.ADMIN_DISCORD_ID = '900000000000000001';
delete process.env.GITHUB_TOKEN;
delete process.env.CAPTCHA_PROOF_ENFORCE;

const express = require('express');
const db = require('../database');
const web = require('../web');
const gmailTasks = require('../gmail-tasks');
const { sha256 } = require('../utils');

let server = null;
let baseUrl = '';

after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch (e) { /* ignore */ }
});

async function startServer() {
    if (server) return baseUrl;
    const app = express();
    app.use(web.router);
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    return baseUrl;
}

let userSeq = 0;
async function makeUser() {
    userSeq++;
    const id = `sec-user-${userSeq}`;
    await db.createWebUser({ id, username: `SecUser${userSeq}`, password_hash: 'x', link_token: crypto.randomBytes(32).toString('hex') });
    const raw = crypto.randomBytes(32).toString('hex');
    await db.createWebSession(sha256(raw), id, new Date(Date.now() + 3600 * 1000).toISOString());
    return { id, key: `web_${id}`, cookie: `asynctas_session=${raw}` };
}

async function post(routePath, body, cookie) {
    const res = await fetch(baseUrl + routePath, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
        body: JSON.stringify(body || {}),
    });
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    return { status: res.status, data };
}

// ==================== ITEM 1: KHOÁ SỐ DƯ THEO KEY ====================

test('khoá số dư: 20 lần read-modify-write đồng thời không mất delta', async () => {
    let value = 0;
    await Promise.all(Array.from({ length: 20 }, () => db._withBalanceLock('test-key', async () => {
        const current = value;
        await Promise.resolve(); // nhường event loop để lộ race nếu không khoá
        value = current + 1;
    })));
    assert.equal(value, 20);
});

test('khoá số dư: key khác nhau không chặn nhau', async () => {
    const order = [];
    await Promise.all([
        db._withBalanceLock('key-a', async () => { await Promise.resolve(); order.push('a'); }),
        db._withBalanceLock('key-b', async () => { order.push('b'); }),
    ]);
    assert.deepEqual(order.sort(), ['a', 'b']);
});

// ==================== ITEM 2/3: CLAIM ĐƠN TRƯỚC KHI CỘNG XU ====================

test('claim đơn thẻ: 2 lần claim đồng thời chỉ 1 lần thắng', async () => {
    await db.createCardOrder({
        id: 'claim-order-1', request_id: 'req-1', user_key: 'u-claim',
        status: 'pending', amount: 10000, created_at: new Date().toISOString(),
    });
    const [a, b] = await Promise.all([db.claimCardOrder('claim-order-1'), db.claimCardOrder('claim-order-1')]);
    assert.equal([a, b].filter(Boolean).length, 1);
});

test('claim deposit: 2 lần claim đồng thời chỉ 1 lần thắng', async () => {
    await db.createCardDeposit({
        id: 'claim-dep-1', code: 'NAP1', user_key: 'u-claim', status: 'pending',
        paid_amount: 0, coins: 0, created_at: new Date().toISOString(),
    });
    const [a, b] = await Promise.all([db.claimCardDeposit('claim-dep-1'), db.claimCardDeposit('claim-dep-1')]);
    assert.equal([a, b].filter(Boolean).length, 1);
});

// ==================== ITEM 4: HOÀN XU KHI LƯU ĐƠN SHOP LỖI ====================

test('mua shop web: lỗi lưu đơn thì hoàn xu', async () => {
    await startServer();
    const user = await makeUser();
    await db.updateCoins(user.key, 100);
    await db.createShopItem({
        id: 'rollback-item', name: 'Rollback', price: 25, stock: 2,
        stock_content: 'acc1|pass1\nacc2|pass2', active: true,
    });
    const original = db.createPurchase;
    db.createPurchase = async () => { throw new Error('DB ghi đơn lỗi'); };
    try {
        const res = await post('/api/shop/buy', { itemId: 'rollback-item', quantity: 1 }, user.cookie);
        assert.equal(res.status, 500);
        assert.equal(await db.getCoins(user.key), 100, 'phải hoàn đủ 25 xu');
    } finally {
        db.createPurchase = original;
    }
});

// ==================== ITEM 5: HOÀN XU KHI TẠO ORDER USER-SHOP LỖI ====================

test('mua user-shop: lỗi tạo order thì hoàn xu', async () => {
    await startServer();
    const user = await makeUser();
    await db.updateCoins(user.key, 50);
    await db.upsertSeller({ user_id: 'seller-owner', status: 'active', note: '' });
    await db.createShop({ id: 'shop-1', owner_id: 'seller-owner', name: 'Shop Test' });
    await db.createShopItem({
        id: 'prod-1', shop_id: 'shop-1', name: 'Sản phẩm', price: 20, stock: 1, line_count: 1,
        stock_content: 'acc9|pass9', active: true,
    });
    const original = db.createOrder;
    db.createOrder = async () => { throw new Error('DB tạo order lỗi'); };
    try {
        const res = await post('/api/user-shop/shop-1/buy', { productId: 'prod-1', quantity: 1 }, user.cookie);
        assert.equal(res.status, 500, JSON.stringify(res.data));
        assert.equal(await db.getCoins(user.key), 50, 'phải hoàn đủ 20 xu');
    } finally {
        db.createOrder = original;
    }
});

// ==================== ITEM 6: DUYỆT GMAIL KHÔNG CỘNG 2 LẦN ====================

test('duyệt Gmail: marker đã trả thưởng thì không cộng xu lần 2', async () => {
    const id = 'gmail-retry-1';
    await db.addGmailTask({
        id, user_id: 'gmail-user', user_key: 'gmail-user', username: 'GmailUser',
        email: 'retry1@gmail.com', password: gmailTasks.PASSWORD, reward: 2000,
        status: 'pending', created_at: new Date().toISOString(),
    });
    await db.setKv(`gmail_reward:${id}`, JSON.stringify({ status: 'paid', amount: 2000, balance: 500 }));
    const before = await db.getCoins('gmail-user');
    const task = await gmailTasks.approve(id, 'admin-test');
    assert.equal(task.status, 'approved');
    assert.equal(await db.getCoins('gmail-user'), before);
});

// ==================== ITEM 9: COOKIE HỎNG KHÔNG 500 ====================

test('cookie hỏng (%E0...) không làm 500 request', async () => {
    await startServer();
    const res = await fetch(`${baseUrl}/api/background`, { headers: { cookie: 'asynctas_session=%E0%A4%A' } });
    assert.equal(res.status, 200);
});

// ==================== ITEM 11: DEBUG ROUTES CHỈ ADMIN ====================

test('debug routes: 401 khi chưa đăng nhập, 403 với user thường', async () => {
    await startServer();
    let res = await fetch(`${baseUrl}/api/debug/meows-post`);
    assert.equal(res.status, 401);
    const user = await makeUser();
    res = await fetch(`${baseUrl}/api/debug/meows-post`, { headers: { cookie: user.cookie } });
    assert.equal(res.status, 403);
    res = await fetch(`${baseUrl}/api/debug/github`, { headers: { cookie: user.cookie } });
    assert.equal(res.status, 403);
});

// ==================== ITEM 12: DỌN BUCKET BỘ NHỚ ====================

test('prune bucket: xoá entry hết hạn, giữ entry còn hạn', () => {
    web._rateBuckets.set('prune-test', { count: 1, reset: Date.now() - 1000 });
    web._rateBuckets.set('keep-test', { count: 1, reset: Date.now() + 60000 });
    web._pruneRateBuckets();
    assert.equal(web._rateBuckets.has('prune-test'), false);
    assert.equal(web._rateBuckets.has('keep-test'), true);
    web._rateBuckets.delete('keep-test');
});
