const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

// DB tạm để test không ghi vào data/local-db.json (database.js đọc env lúc require).
const TMP_DB = path.join(os.tmpdir(), `admin-roles-test-${process.pid}-${Date.now()}.json`);
process.env.LOCAL_DB_FILE = TMP_DB;
process.env.ADMIN_DISCORD_ID = '900000000000000001';
delete process.env.CAPTCHA_PROOF_ENFORCE;

const express = require('express');
const roles = require('../admin-roles');
const db = require('../database');
const web = require('../web');
const { sha256 } = require('../utils');

let server = null;
let baseUrl = '';

after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    try { fs.rmSync(TMP_DB, { force: true }); } catch (e) { /* ignore */ }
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
async function makeUser(discordId = null) {
    userSeq++;
    const id = `role-user-${userSeq}`;
    await db.createWebUser({
        id,
        username: `RoleUser${userSeq}`,
        password_hash: 'x',
        link_token: crypto.randomBytes(32).toString('hex'),
        discord_id: discordId,
    });
    const raw = crypto.randomBytes(32).toString('hex');
    await db.createWebSession(sha256(raw), id, new Date(Date.now() + 3600 * 1000).toISOString());
    return { id, discordId, cookie: `asynctas_session=${raw}` };
}

async function call(method, routePath, options = {}) {
    const headers = { 'content-type': 'application/json' };
    if (options.cookie) headers.cookie = options.cookie;
    const res = await fetch(baseUrl + routePath, {
        method,
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    return { status: res.status, data };
}

// ==================== REGISTRY / LỌC ROLE ====================

test('registry: 4 role, lọc role lạ và bỏ trùng', () => {
    assert.deepEqual([...roles.VALID_ROLES], ['seller_manager', 'giftcode_manager', 'appeal_manager', 'topup_manager']);
    assert.deepEqual(
        roles.normalizeRoles(['topup_manager', 'fake_role', 'seller_manager', 'seller_manager']),
        ['seller_manager', 'topup_manager'],
    );
    assert.deepEqual(roles.normalizeRoles('appeal_manager, topup_manager'), ['appeal_manager', 'topup_manager']);
    assert.deepEqual(roles.permissionsFor(['appeal_manager', 'topup_manager']), ['appeal', 'topup']);
});

test('identity: ưu tiên Discord ID, fallback web user id', () => {
    assert.equal(roles.identityId({ id: 'web-1', discord_id: '123' }), '123');
    assert.equal(roles.identityId({ id: 'web-1' }), 'web-1');
    assert.equal(roles.identityId(null), '');
});

// ==================== hasAdminRole ====================

test('hasAdminRole: từng role và nhiều role cùng một người', async () => {
    await roles.setRoles('111', ['seller_manager', 'appeal_manager'], 'Multi');
    const user = { id: 'w-multi', discord_id: '111' };
    assert.equal(await web.hasAdminRole(user, 'seller_manager'), true);
    assert.equal(await web.hasAdminRole(user, 'appeal_manager'), true);
    assert.equal(await web.hasAdminRole(user, 'giftcode_manager'), false);
    assert.equal(await web.hasAdminRole(user, 'topup_manager'), false);
});

test('hasAdminRole: người có role nhưng không phải admin thật', async () => {
    await roles.setRoles('112', ['giftcode_manager'], 'Gift');
    const user = { id: 'w-gift', discord_id: '112' };
    assert.equal(await web.isDiscordAdmin('112'), false);
    assert.equal(await web.hasAdminRole(user, 'giftcode_manager'), true);
    assert.equal(await web.hasAdminRole(user, 'seller_manager'), false);
});

test('hasAdminRole: admin thật luôn có mọi role', async () => {
    const admin = { id: 'w-admin', discord_id: '900000000000000001' };
    for (const role of roles.VALID_ROLES) assert.equal(await web.hasAdminRole(admin, role), true);
});

test('hasAdminRole: role không chuyển sang tài khoản khác khi đổi danh tính', async () => {
    await roles.setRoles('web-77', ['seller_manager'], 'WebOnly');
    // Cùng web id nhưng đã liên kết Discord -> danh tính là Discord ID, không thấy role cũ.
    assert.equal(await web.hasAdminRole({ id: 'web-77', discord_id: '222' }, 'seller_manager'), false);
    assert.equal(await web.hasAdminRole({ id: 'web-77' }, 'seller_manager'), true);
    assert.equal(await web.hasAdminRole(null, 'seller_manager'), false);
});

test('setRoles: lọc role, xoá khi rỗng, giữ name/updatedAt', async () => {
    const entry = await roles.setRoles('333', ['fake_role', 'giftcode_manager'], 'Gift Manager');
    assert.deepEqual(entry.roles, ['giftcode_manager']);
    assert.equal(entry.name, 'Gift Manager');
    assert.ok(entry.updatedAt);
    assert.equal(await roles.removeRoles('333'), true);
    assert.equal(await roles.removeRoles('333'), false);
    assert.equal((await roles.listRoles()).some(item => item.id === '333'), false);
});

// ==================== ROUTE BỊ CHẶN KHI THIẾU ROLE ====================

test('route: topup_manager được qua guard, thiếu role thì 403', async () => {
    await startServer();
    const user = await makeUser();
    let res = await call('POST', '/api/admin/topup/orders/khong-ton-tai/credit', { cookie: user.cookie, body: { coins: 10 } });
    assert.equal(res.status, 403);
    await roles.setRoles(user.id, ['topup_manager']);
    res = await call('POST', '/api/admin/topup/orders/khong-ton-tai/credit', { cookie: user.cookie, body: { coins: 10 } });
    assert.equal(res.status, 404, 'qua guard rồi mới tới handler báo không thấy đơn');
});

test('route: seller_manager được xem danh sách seller, thiếu role thì 403', async () => {
    const user = await makeUser();
    let res = await call('GET', '/api/admin/sellers', { cookie: user.cookie });
    assert.equal(res.status, 403);
    await roles.setRoles(user.id, ['seller_manager']);
    res = await call('GET', '/api/admin/sellers', { cookie: user.cookie });
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.data.sellers));
});

test('route: giftcode_manager được xem event giftcode, thiếu role thì 403', async () => {
    const user = await makeUser();
    let res = await call('GET', '/api/admin/giftcodes/events', { cookie: user.cookie });
    assert.equal(res.status, 403);
    await roles.setRoles(user.id, ['giftcode_manager']);
    res = await call('GET', '/api/admin/giftcodes/events', { cookie: user.cookie });
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.data.events));
});

test('route: appeal_manager được quyết định review, thiếu role thì 403', async () => {
    const user = await makeUser();
    let res = await call('POST', '/api/admin/reviews/khong-ton-tai/decision', { cookie: user.cookie, body: { approve: true } });
    assert.equal(res.status, 403);
    await roles.setRoles(user.id, ['appeal_manager']);
    res = await call('POST', '/api/admin/reviews/khong-ton-tai/decision', { cookie: user.cookie, body: { approve: true } });
    assert.equal(res.status, 404, 'qua guard rồi mới tới handler báo không thấy review');
});

test('route: người có role không tự gán role cho mình qua API admin', async () => {
    const user = await makeUser();
    await roles.setRoles(user.id, ['seller_manager']);
    const res = await call('POST', '/api/admin/roles', { cookie: user.cookie, body: { id: user.id, roles: ['giftcode_manager', 'topup_manager'] } });
    assert.equal(res.status, 403);
});

test('toggleRole: bật/tắt role, bỏ role lạ, không phụ thuộc thứ tự', () => {
    assert.deepEqual(roles.toggleRole([], 'seller_manager'), ['seller_manager']);
    assert.deepEqual(roles.toggleRole(['seller_manager'], 'seller_manager'), []);
    assert.deepEqual(roles.toggleRole(['seller_manager'], 'topup_manager', true), ['seller_manager', 'topup_manager']);
    assert.deepEqual(roles.toggleRole(['seller_manager', 'topup_manager'], 'seller_manager', false), ['topup_manager']);
    assert.deepEqual(roles.toggleRole(['seller_manager'], 'role-la'), ['seller_manager']);
    assert.deepEqual(roles.toggleRole(['topup_manager', 'seller_manager'], 'seller_manager'), ['topup_manager']);
});
