const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// DB tạm để test không ghi vào data/local-db.json (database.js đọc env lúc require).
const TMP_DB = path.join(os.tmpdir(), `bypass-test-${process.pid}-${Date.now()}.json`);
process.env.LOCAL_DB_FILE = TMP_DB;

const express = require('express');
const bypass = require('../bypass');
const db = require('../database');
const web = require('../web');

after(() => {
    try { fs.rmSync(TMP_DB, { force: true }); } catch (e) { /* ignore */ }
});

function fakeFetch(response) {
    const calls = [];
    const fetcher = async (url, options) => {
        calls.push({ url, options });
        return response;
    };
    fetcher.calls = calls;
    return fetcher;
}

function jsonResponse(body, status = 200) {
    return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

test('registry: đủ provider, id duy nhất, needsUrl đúng mẫu, path giữ nguyên case', () => {
    assert.equal(bypass.PROVIDERS.length, 27);
    assert.equal(new Set(bypass.PROVIDERS.map(p => p.id)).size, 27);
    const needs = Object.fromEntries(bypass.PROVIDERS.map(p => [p.id, p.needsUrl]));
    assert.equal(needs['link-unlock'], true);
    assert.equal(needs.voidpath, false);
    assert.equal(needs.delta, true);
    assert.equal(needs['luarmor-org'], false);
    assert.equal(needs['yui-asset-shop'], false);
    assert.equal(bypass.findProvider('lds-hub').path, '/LDS-HUB');
    assert.equal(bypass.findProvider('khong-ton-tai'), null);
});

test('provider lạ bị chặn', async () => {
    const result = await bypass.bypass({ provider: 'khong-ton-tai', url: 'https://a.com' });
    assert.equal(result.ok, false);
    assert.match(result.error, /không hợp lệ/);
});

test('provider cần URL: thiếu URL hoặc URL không http(s) bị chặn', async () => {
    const fetcher = fakeFetch(jsonResponse({}));
    const missing = await bypass.bypass({ provider: 'delta', fetcher });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /cần URL/);

    const invalid = await bypass.bypass({ provider: 'delta', url: 'ftp://a.com/x', fetcher });
    assert.equal(invalid.ok, false);
    assert.match(invalid.error, /http/);

    const javascript = await bypass.bypass({ provider: 'delta', url: 'javascript:alert(1)', fetcher });
    assert.equal(javascript.ok, false);
    assert.equal(fetcher.calls.length, 0, 'không gọi API khi URL sai');
});

test('provider không cần URL: không gắn query url', async () => {
    const fetcher = fakeFetch(jsonResponse({ text: 'done' }));
    const result = await bypass.bypass({ provider: 'voidpath', url: 'https://a.com', fetcher });
    assert.equal(result.ok, true);
    assert.equal(fetcher.calls[0].url, `${bypass.API_BASE}/voidpath`);
});

test('gọi đúng endpoint + parse text/link, lỗi HTTP trả ok:false', async () => {
    const fetcher = fakeFetch(jsonResponse({ url: 'https://dest.test/key', text: 'Key: ABC' }));
    const result = await bypass.bypass({ provider: 'link-unlock', url: 'https://src.test/a b', fetcher });
    assert.equal(result.ok, true);
    assert.equal(result.text, 'Key: ABC');
    assert.equal(result.url, 'https://dest.test/key');
    assert.equal(
        fetcher.calls[0].url,
        `${bypass.API_BASE}/link-unlock?url=${encodeURIComponent('https://src.test/a%20b')}`,
    );

    const failed = await bypass.bypass({ provider: 'voidpath', fetcher: fakeFetch(jsonResponse({ error: 'x' }, 500)) });
    assert.equal(failed.ok, false);
    assert.match(failed.error, /HTTP 500/);
});

test('trừ xu CHỈ khi bypass thành công', async () => {
    await db.updateCoins('bypass-user-1', 25);

    const ok = await bypass.bypassAndCharge({
        provider: 'voidpath', userKey: 'bypass-user-1', cost: 10,
        fetcher: fakeFetch(jsonResponse({ text: 'ok' })),
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.cost, 10);
    assert.equal(await db.getCoins('bypass-user-1'), 15);

    const before = await db.getCoins('bypass-user-1');
    const failed = await bypass.bypassAndCharge({
        provider: 'voidpath', userKey: 'bypass-user-1', cost: 10,
        fetcher: fakeFetch(jsonResponse({ error: 'fail' }, 503)),
    });
    assert.equal(failed.ok, false);
    assert.equal(await db.getCoins('bypass-user-1'), before, 'thất bại không trừ xu');
});

test('không đủ xu: không gọi API', async () => {
    await db.updateCoins('bypass-user-2', 5);
    const fetcher = fakeFetch(jsonResponse({ text: 'ok' }));
    const result = await bypass.bypassAndCharge({ provider: 'voidpath', userKey: 'bypass-user-2', cost: 10, fetcher });
    assert.equal(result.ok, false);
    assert.match(result.error, /không đủ xu/);
    assert.equal(fetcher.calls.length, 0);
    assert.equal(await db.getCoins('bypass-user-2'), 5);
});

// ==================== DEVELOPER API TOKEN ====================

let server = null;
let baseUrl = '';

async function startServer() {
    if (server) return baseUrl;
    const app = express();
    app.use(web.router);
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    return baseUrl;
}
after(async () => { if (server) await new Promise(resolve => server.close(resolve)); });

test('Developer API token: bypass chạy được, provider lạ/thiếu URL bị 400', async () => {
    await startServer();
    const token = 'a'.repeat(64);
    await db.createWebUser({ id: 'devapi-bypass', username: 'DevBypass', password_hash: 'x', link_token: token });
    await db.updateCoins('web_devapi-bypass', 100);
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const call = (body) => fetch(`${baseUrl}/api/bypass`, { method: 'POST', headers, body: JSON.stringify(body) });

    // Provider lạ.
    let res = await call({ provider: 'khong-co', url: 'https://a.com' });
    assert.equal(res.status, 400);

    // Provider cần URL nhưng thiếu -> 400, không gọi mạng.
    res = await call({ provider: 'delta' });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /cần URL/);

    // Danh sách provider cũng gọi được bằng token.
    res = await fetch(`${baseUrl}/api/bypass/providers`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(res.status, 200);
    const providers = await res.json();
    assert.equal(providers.providers.length, 27);
    assert.equal(providers.cost, 10);

    // Stub lời gọi API bypass cho case thành công (không gọi mạng thật).
    const original = bypass.bypassAndCharge;
    bypass.bypassAndCharge = async () => ({ ok: true, text: 'done', url: 'https://x.test/r', cost: 10, newBalance: 90 });
    try {
        res = await call({ provider: 'voidpath' });
        assert.equal(res.status, 200);
        const data = await res.json();
        assert.equal(data.ok, true);
        assert.equal(data.provider, 'voidpath');
        assert.equal(data.text, 'done');
        assert.equal(data.cost, 10);
        assert.equal(data.newBalance, 90);
    } finally {
        bypass.bypassAndCharge = original;
    }
});

test('response thật voidpath: status success + key, follow redirect', async () => {
    const sample = '{"status":"success","key":"VOIDPATH-MTE0LJEZNC4X","Made By":"LATstudio","Discord":"https://discord.gg/jEaY4etBTY","time":"0.284230947495"}';
    const parsed = bypass.parseResponse(sample);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.key, 'VOIDPATH-MTE0LJEZNC4X');
    assert.match(parsed.text, /VOIDPATH-MTE0LJEZNC4X/);
    assert.match(parsed.text, /Discord: https:\/\/discord\.gg\/jEaY4etBTY/);

    let init = null;
    const result = await bypass.bypass({
        provider: 'voidpath',
        fetcher: async (url, options) => { init = options; return { ok: true, status: 200, text: async () => sample }; },
    });
    assert.equal(result.ok, true);
    assert.equal(result.key, 'VOIDPATH-MTE0LJEZNC4X');
    assert.equal(init.redirect, 'follow');
});

test('status khác success hoặc có error -> thất bại, không trừ xu', async () => {
    const failed = bypass.parseResponse('{"status":"error","error":"hết máy"}');
    assert.equal(failed.ok, false);
    assert.match(failed.error, /hết máy/);

    await db.updateCoins('bypass-user-3', 20);
    const result = await bypass.bypassAndCharge({
        provider: 'voidpath', userKey: 'bypass-user-3', cost: 10,
        fetcher: async () => ({ ok: true, status: 200, text: async () => '{"status":"error","error":"hết máy"}' }),
    });
    assert.equal(result.ok, false);
    assert.equal(await db.getCoins('bypass-user-3'), 20);
});

test('timeout -> lỗi rõ ràng, không trừ xu', async () => {
    await db.updateCoins('bypass-user-4', 20);
    const result = await bypass.bypassAndCharge({
        provider: 'trigon', userKey: 'bypass-user-4', cost: 10,
        fetcher: async () => { const e = new Error('The operation was aborted due to timeout'); e.name = 'TimeoutError'; throw e; },
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /thời gian chờ/);
    assert.equal(await db.getCoins('bypass-user-4'), 20);
});
