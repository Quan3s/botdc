const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// DB tạm để test không ghi vào data/local-db.json (database.js đọc env lúc require).
const TMP_DB = path.join(os.tmpdir(), `host-ip-test-${process.pid}-${Date.now()}.json`);
process.env.LOCAL_DB_FILE = TMP_DB;
delete process.env.PUBLIC_IP;
delete process.env.HOST_PUBLIC_IP;

const db = require('../database');
const hostIp = require('../host-ip');

after(() => {
    try { fs.rmSync(TMP_DB, { force: true }); } catch (e) { /* ignore */ }
});

test('IP public: env ưu tiên hơn cache KV', async () => {
    await hostIp.remember('198.51.100.7');
    process.env.PUBLIC_IP = '203.0.113.50';
    try {
        const info = await hostIp.read();
        assert.equal(info.ip, '203.0.113.50');
        assert.match(info.source, /PUBLIC_IP/);
    } finally {
        delete process.env.PUBLIC_IP;
    }
});

test('IP public: không có env thì đọc cache đã lưu lúc khởi động', async () => {
    const info = await hostIp.read();
    assert.equal(info.ip, '198.51.100.7');
    assert.equal(info.source, 'api.ipify.org');
    assert.ok(info.checkedAt);
});

test('IP public: chưa có cache thì trả rỗng', async () => {
    await db.setKv(hostIp.KV_KEY, '');
    const info = await hostIp.read();
    assert.equal(info.ip, '');
    assert.equal(info.source, '');
});
