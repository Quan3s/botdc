const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

// DB tạm để test không ghi vào data/local-db.json (database.js đọc env lúc require).
const TMP_DB = path.join(os.tmpdir(), `acapcha-proof-test-${process.pid}-${Date.now()}.json`);
process.env.LOCAL_DB_FILE = TMP_DB;
delete process.env.CAPTCHA_HMAC_KEY;
delete process.env.CAPTCHA_PROOF_ENFORCE;

const express = require('express');
const acapcha = require('../acapcha');
const db = require('../database');
const { hashPassword, sha256 } = require('../utils');
const { router, COOKIE_NAME } = require('../web');

let server = null;
let baseUrl = '';

after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    try { fs.rmSync(TMP_DB, { force: true }); } catch (e) { /* ignore */ }
});

async function startServer() {
    if (server) return baseUrl;
    const app = express();
    app.use(router);
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    return baseUrl;
}

let userSeq = 0;
/** Tạo user web + session thật trong DB tạm, trả cookie và link_token. */
async function makeUser() {
    userSeq++;
    const id = `proof-user-${userSeq}`;
    const password = 'secret123';
    const linkToken = crypto.randomBytes(32).toString('hex');
    await db.createWebUser({
        id,
        username: `ProofUser${userSeq}`,
        password_hash: hashPassword(password),
        link_token: linkToken,
    });
    const rawSession = crypto.randomBytes(32).toString('hex');
    await db.createWebSession(sha256(rawSession), id, new Date(Date.now() + 3600 * 1000).toISOString());
    return { id, password, linkToken, cookie: `${COOKIE_NAME}=${rawSession}` };
}

async function makeProof(purpose = 'login') {
    return acapcha._issueToken({ deviceHash: sha256('device-x'), kid: 'kid-x', purpose });
}

async function call(method, routePath, options = {}) {
    const headers = { 'content-type': 'application/json' };
    if (options.cookie) headers.cookie = options.cookie;
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    if (options.proof) headers['x-captcha-proof'] = options.proof;
    const res = await fetch(baseUrl + routePath, {
        method,
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    return { status: res.status, data, headers: res.headers };
}

// ==================== PROOF 1 LẦN ====================

test('consumeToken: proof chỉ dùng 1 lần, verifyToken vẫn kiểm tra được chữ ký', async () => {
    const proof = await makeProof();
    const first = await acapcha.consumeToken(proof);
    assert.ok(first);
    assert.equal(await acapcha.consumeToken(proof), null);
    // verifyToken không quản lý jti: chữ ký vẫn đúng cho tới khi hết 120s.
    assert.ok(await acapcha.verifyToken(proof));
});

test('consumeToken: consume:false chỉ kiểm tra, không đánh dấu đã dùng', async () => {
    const proof = await makeProof();
    assert.ok(await acapcha.consumeToken(proof, { consume: false }));
    assert.ok(await acapcha.consumeToken(proof));
    assert.equal(await acapcha.consumeToken(proof), null);
});

// ==================== TRUST ====================

test('trust: liên kết Discord cộng 5 điểm', () => {
    assert.equal(acapcha.computeTrust({}), 50);
    assert.equal(acapcha.computeTrust({ discordLinked: true }), 55);
    assert.equal(acapcha.challengeLevel(55), 'standard');
});

// ==================== MIDDLEWARE PROOF TRONG WEB ====================

test('proof middleware: enforce=1 chặn route nhạy cảm khi thiếu proof', async () => {
    await startServer();
    process.env.CAPTCHA_PROOF_ENFORCE = '1';
    const user = await makeUser();
    const res = await call('POST', '/api/profile/password', {
        cookie: user.cookie,
        body: { currentPassword: user.password, newPassword: 'newsecret1' },
    });
    assert.equal(res.status, 403);
    assert.equal(res.data.captchaProofRequired, true);
});

test('proof middleware: proof hợp lệ cho qua 1 lần rồi bị chặn replay', async () => {
    process.env.CAPTCHA_PROOF_ENFORCE = '1';
    const user = await makeUser();
    const proof = await makeProof();
    const first = await call('POST', '/api/profile/password', {
        cookie: user.cookie, proof,
        body: { currentPassword: user.password, newPassword: 'newsecret1' },
    });
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(first.headers.get('x-captcha-proof-consumed'), '1');

    const again = await call('POST', '/api/profile/password', {
        cookie: user.cookie, proof,
        body: { currentPassword: 'newsecret1', newPassword: 'newsecret2' },
    });
    assert.equal(again.status, 403);
    assert.match(again.data.error, /đã được dùng/);
});

test('proof middleware: Developer API token không cần proof dù enforce=1', async () => {
    process.env.CAPTCHA_PROOF_ENFORCE = '1';
    const user = await makeUser();
    const res = await call('POST', '/api/profile/password', {
        token: user.linkToken,
        body: { currentPassword: user.password, newPassword: 'newsecret1' },
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
});

test('proof middleware: enforce tắt thì route nhạy cảm vẫn chạy khi thiếu proof', async () => {
    delete process.env.CAPTCHA_PROOF_ENFORCE;
    const user = await makeUser();
    const res = await call('POST', '/api/profile/password', {
        cookie: user.cookie,
        body: { currentPassword: user.password, newPassword: 'newsecret1' },
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
});

test('proof middleware: proof sai ở route thường chỉ log, không chặn', async () => {
    process.env.CAPTCHA_PROOF_ENFORCE = '1';
    const res = await call('GET', '/api/background', { proof: 'garbage.token' });
    assert.equal(res.status, 200);
    delete process.env.CAPTCHA_PROOF_ENFORCE;
});
