const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// DB tạm để test không ghi vào data/local-db.json (database.js đọc env lúc require).
const TMP_DB = path.join(os.tmpdir(), `password-reset-test-${process.pid}-${Date.now()}.json`);
process.env.LOCAL_DB_FILE = TMP_DB;

const express = require('express');
const reset = require('../password-reset');
const db = require('../database');
const web = require('../web');
const { hashPassword, verifyPassword } = require('../utils');

let server = null;
let baseUrl = '';

after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    try { fs.rmSync(TMP_DB, { force: true }); } catch (e) { /* ignore */ }
});

function sender() {
    const sent = [];
    const send = async code => { sent.push(code); };
    send.sent = sent;
    return send;
}

function wrongCode(code) {
    return code === '000000' ? '111111' : '000000';
}

test('mã 6 chữ số, chỉ lưu hash + TTL 15 phút', async () => {
    const send = sender();
    const info = await reset.issueCode('u1', send);
    assert.equal(send.sent.length, 1);
    assert.match(send.sent[0], /^\d{6}$/);
    const state = JSON.parse(await db.getKv(reset.PREFIX + 'u1'));
    assert.equal(state.codeHash.length, 64);
    assert.equal(JSON.stringify(state).includes(send.sent[0]), false);
    assert.equal(state.attempts, 0);
    assert.ok(state.expiresAt > Date.now());
    assert.equal(info.expiresAt, state.expiresAt);
});

test('mã dùng 1 lần', async () => {
    const send = sender();
    await reset.issueCode('u2', send);
    assert.deepEqual(await reset.verifyCode('u2', send.sent[0], send), { ok: true });
    assert.equal((await reset.verifyCode('u2', send.sent[0], send)).reason, 'missing');
});

test('sai 3 lần: tự sinh mã mới, gửi lại, reset attempts; mã cũ vô hiệu', async () => {
    const send = sender();
    await reset.issueCode('u3', send);
    const first = send.sent[0];
    const wrong = wrongCode(first);

    const one = await reset.verifyCode('u3', wrong, send);
    assert.equal(one.reason, 'wrong');
    assert.equal(one.attemptsLeft, 2);
    await reset.verifyCode('u3', wrong, send);
    const third = await reset.verifyCode('u3', wrong, send);
    assert.equal(third.reason, 'too_many');
    assert.equal(third.regenerated, true);
    assert.equal(send.sent.length, 2, 'phải gửi mã mới');

    const regenerated = send.sent[1];
    assert.notEqual(regenerated, first);
    const state = JSON.parse(await db.getKv(reset.PREFIX + 'u3'));
    assert.equal(state.attempts, 0);

    // Mã cũ không còn dùng được.
    assert.equal((await reset.verifyCode('u3', first, send)).reason, 'wrong');
    // Mã mới dùng được.
    assert.deepEqual(await reset.verifyCode('u3', regenerated, send), { ok: true });
});

test('mã hết hạn bị từ chối', async () => {
    const send = sender();
    await reset.issueCode('u4', send);
    const state = JSON.parse(await db.getKv(reset.PREFIX + 'u4'));
    state.expiresAt = Date.now() - 1;
    await db.setKv(reset.PREFIX + 'u4', JSON.stringify(state));
    assert.equal((await reset.verifyCode('u4', send.sent[0], send)).reason, 'expired');
});

test('resend chỉ sau 60 giây', async () => {
    const send = sender();
    const info = await reset.issueCode('u5', send);
    const blocked = await reset.canResend('u5');
    assert.equal(blocked.ok, false);
    assert.ok(blocked.waitMs > 0);
    const later = await reset.canResend('u5', info.sentAt + reset.RESEND_MS + 1);
    assert.equal(later.ok, true);
});

// ==================== ROUTE: CHỈ ACCOUNT CÓ DISCORD ====================

async function startServer() {
    if (server) return baseUrl;
    const app = express();
    app.use(web.router);
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    return baseUrl;
}

async function post(routePath, body) {
    const res = await fetch(baseUrl + routePath, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
    });
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    return { status: res.status, data };
}

test('route forgot: chặn account không có Discord, gửi DM và đổi mật khẩu được', async () => {
    await startServer();
    const sent = [];
    web.setBotControl({ sendDm: async (id, content) => { sent.push({ id, content }); return true; } });

    await db.createWebUser({ id: 'pw-no-discord', username: 'NoDiscord', password_hash: hashPassword('oldpass1'), link_token: 'e'.repeat(64) });
    let res = await post('/api/auth/forgot', { username: 'NoDiscord' });
    assert.equal(res.status, 400);
    assert.match(res.data.error, /chưa liên kết Discord/);

    await db.createWebUser({ id: 'pw-linked', username: 'LinkedUser', password_hash: hashPassword('oldpass1'), link_token: 'f'.repeat(64), discord_id: '910000000000000001' });
    res = await post('/api/auth/forgot', { username: 'LinkedUser' });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].id, '910000000000000001');
    const code = (sent[0].content.match(/(\d{6})/) || [])[1];
    assert.ok(code, 'DM phải có mã 6 số');

    res = await post('/api/auth/forgot/verify', { username: 'LinkedUser', code, newPassword: 'newpass123' });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const saved = await db.getWebUserByUsername('LinkedUser');
    assert.equal(verifyPassword('newpass123', saved.password_hash), true);

    // Mã dùng 1 lần: lần 2 không còn hiệu lực.
    res = await post('/api/auth/forgot/verify', { username: 'LinkedUser', code, newPassword: 'another123' });
    assert.equal(res.status, 400);
});
