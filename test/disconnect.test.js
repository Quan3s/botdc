const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

// DB tạm để test không ghi vào data/local-db.json (database.js đọc env lúc require).
const TMP_DB = path.join(os.tmpdir(), `disconnect-test-${process.pid}-${Date.now()}.json`);
process.env.LOCAL_DB_FILE = TMP_DB;

const express = require('express');
const db = require('../database');
const web = require('../web');
const { sha256, hashPassword } = require('../utils');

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

let seq = 0;
async function makeLinkedUser({ discordCoins = 0, discordAcoin = 0, webCoins = 0, webAcoin = 0 } = {}) {
    seq++;
    const id = `unlink-user-${seq}`;
    const discordId = `60000000000000${String(seq).padStart(4, '0')}`;
    const password = 'secret123';
    await db.createWebUser({
        id, username: `UnlinkUser${seq}`, password_hash: hashPassword(password),
        link_token: crypto.randomBytes(32).toString('hex'), discord_id: discordId,
    });
    const raw = crypto.randomBytes(32).toString('hex');
    await db.createWebSession(sha256(raw), id, new Date(Date.now() + 3600 * 1000).toISOString());
    if (webCoins) await db.updateCoins(`web_${id}`, webCoins);
    if (webAcoin) await db.updateAcoin(`web_${id}`, webAcoin);
    if (discordCoins) await db.updateCoins(discordId, discordCoins);
    if (discordAcoin) await db.updateAcoin(discordId, discordAcoin);
    return { id, discordId, password, cookie: `asynctas_session=${raw}`, webKey: `web_${id}` };
}

async function unlink(user, body) {
    const res = await fetch(`${baseUrl}/api/profile/unlink-discord`, {
        method: 'POST',
        headers: { cookie: user.cookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
    });
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    return { status: res.status, data };
}

test('mặc định: gộp toàn bộ coin + ACOIN về Discord', async () => {
    await startServer();
    const user = await makeLinkedUser({ discordCoins: 50, discordAcoin: 5, webCoins: 100, webAcoin: 20 });
    const before = { coins: 150, acoin: 25 };
    const res = await unlink(user, { password: user.password });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.target, 'discord');
    assert.deepEqual(res.data.moved, { coins: 100, acoin: 20 });
    assert.equal(await db.getCoins(user.discordId), before.coins);
    assert.equal(await db.getAcoin(user.discordId), before.acoin);
    assert.equal(await db.getCoins(user.webKey), 0);
    assert.equal(await db.getAcoin(user.webKey), 0);
});

test('chọn web: gộp toàn bộ coin + ACOIN về ví web, tổng không đổi', async () => {
    const user = await makeLinkedUser({ discordCoins: 70, discordAcoin: 3, webCoins: 30, webAcoin: 7 });
    const res = await unlink(user, { password: user.password, target: 'web' });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.target, 'web');
    assert.deepEqual(res.data.moved, { coins: 70, acoin: 3 });
    assert.equal(await db.getCoins(user.webKey), 100);
    assert.equal(await db.getAcoin(user.webKey), 10);
    assert.equal(await db.getCoins(user.discordId), 0);
    assert.equal(await db.getAcoin(user.discordId), 0);
});

test('một bên 0 coin vẫn gộp đúng, không nhân đôi', async () => {
    const emptyWeb = await makeLinkedUser({ discordCoins: 40, webCoins: 0, webAcoin: 0 });
    let res = await unlink(emptyWeb, { password: emptyWeb.password, target: 'web' });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(await db.getCoins(emptyWeb.webKey), 40);
    assert.equal(await db.getCoins(emptyWeb.discordId), 0);

    const emptyDiscord = await makeLinkedUser({ discordCoins: 0, webCoins: 25 });
    res = await unlink(emptyDiscord, { password: emptyDiscord.password });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(await db.getCoins(emptyDiscord.discordId), 25);
    assert.equal(await db.getCoins(emptyDiscord.webKey), 0);
});

test('sai mật khẩu: không huỷ liên kết, không đổi coin', async () => {
    const user = await makeLinkedUser({ discordCoins: 10, webCoins: 5 });
    const res = await unlink(user, { password: 'sai-mat-khau' });
    assert.equal(res.status, 400);
    assert.equal(await db.getCoins(user.discordId), 10);
    assert.equal(await db.getCoins(user.webKey), 5);
    const stillLinked = await db.getWebUserById(user.id);
    assert.equal(String(stillLinked.discord_id), user.discordId);
});

test('invokeApi nội bộ (/disconnect): không cần mật khẩu vẫn huỷ + gộp coin đúng đích', async () => {
    await startServer();
    const user = await makeLinkedUser({ discordCoins: 10, webCoins: 20, discordAcoin: 1 });
    const webUser = await db.getWebUserById(user.id);
    const data = await web.invokeApi('post', '/api/profile/unlink-discord', {
        webUser, body: { target: 'web' }, internal: true,
    });
    assert.equal(data.ok, true);
    assert.equal(data.target, 'web');
    assert.equal(await db.getCoins(user.webKey), 30);
    assert.equal(await db.getAcoin(user.webKey), 1);
    assert.equal(await db.getCoins(user.discordId), 0);
    assert.equal((await db.getWebUserById(user.id)).discord_id, null);
});

test('HTTP trực tiếp thiếu mật khẩu vẫn bị chặn', async () => {
    await startServer();
    const user = await makeLinkedUser({ discordCoins: 10 });
    const res = await unlink(user, {});
    assert.equal(res.status, 400);
    assert.match(res.data.error, /mật khẩu/i);
    assert.equal(await db.getCoins(user.discordId), 10);
});
