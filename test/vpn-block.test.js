const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// DB tạm để test không ghi vào data/local-db.json (database.js đọc env lúc require).
const TMP_DB = path.join(os.tmpdir(), `vpn-block-test-${process.pid}-${Date.now()}.json`);
process.env.LOCAL_DB_FILE = TMP_DB;

const vpnBlock = require('../vpn-block');
const web = require('../web');

after(() => {
    try { fs.rmSync(TMP_DB, { force: true }); } catch (e) { /* ignore */ }
});

test('IP private/loopback được miễn', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.5', '172.16.0.1', '172.31.255.1', '169.254.1.1', '::1', 'fe80::1', '']) {
        assert.equal(vpnBlock.isPrivateIp(ip), true, ip);
    }
    assert.equal(vpnBlock.isPrivateIp('8.8.8.8'), false);
    assert.equal(vpnBlock.isPrivateIp('172.32.0.1'), false);
});

test('phân loại: proxy/tor/hosting/cloudflare, sạch, fail-open', () => {
    assert.deepEqual(vpnBlock.classifyLookup({ status: 'success', proxy: true }), { blocked: true, reason: 'vpn' });
    assert.deepEqual(vpnBlock.classifyLookup({ status: 'success', tor: true }), { blocked: true, reason: 'tor' });
    assert.deepEqual(vpnBlock.classifyLookup({ status: 'success', hosting: true }), { blocked: true, reason: 'datacenter' });
    assert.deepEqual(vpnBlock.classifyLookup({ status: 'success', as: 'AS13335 Cloudflare, Inc.' }), { blocked: true, reason: 'warp' });
    assert.deepEqual(vpnBlock.classifyLookup({ status: 'success', as: 'AS1 Viettel', isp: 'Viettel' }), { blocked: false, reason: '' });
    // Dịch vụ trả fail -> không chặn oan.
    assert.deepEqual(vpnBlock.classifyLookup({ status: 'fail' }), { blocked: false, reason: '' });
    assert.deepEqual(vpnBlock.classifyLookup(null), { blocked: false, reason: '' });
});

test('check: cache 24h, không gọi lại dịch vụ IP', async () => {
    let calls = 0;
    const fetcher = async () => {
        calls++;
        return { json: async () => ({ status: 'success', query: '8.8.4.4', proxy: false, hosting: false, tor: false, as: 'AS1 Test', isp: 'Test' }) };
    };
    const first = await vpnBlock.check('8.8.4.4', { fetcher });
    assert.equal(first.blocked, false);
    assert.equal(calls, 1);
    const second = await vpnBlock.check('8.8.4.4', { fetcher });
    assert.equal(second.blocked, false);
    assert.equal(calls, 1, 'lần 2 phải đọc cache');
});

test('check: dịch vụ lỗi thì fail-open', async () => {
    const result = await vpnBlock.check('4.4.4.4', { fetcher: async () => { throw new Error('mạng lỗi'); } });
    assert.equal(result.blocked, false);
    assert.equal(result.reason, 'lookup-failed');
});

test('check: IP private không gọi dịch vụ', async () => {
    let calls = 0;
    const result = await vpnBlock.check('127.0.0.1', { fetcher: async () => { calls++; return { json: async () => ({}) }; } });
    assert.equal(result.blocked, false);
    assert.equal(calls, 0);
});

test('bật/tắt: mặc định bật, admin tắt được', async () => {
    assert.equal(await vpnBlock.isEnabled(), true);
    await vpnBlock.setEnabled(false);
    assert.equal(await vpnBlock.isEnabled(), false);
    await vpnBlock.setEnabled(true);
    assert.equal(await vpnBlock.isEnabled(), true);
});

test('route miễn: webhook nạp coin và network-check vẫn đi qua', () => {
    const exempt = web._VPN_BLOCK_EXEMPT;
    for (const routePath of ['/api/topup/webhook', '/api/topup/callback', '/api/network-check']) {
        assert.ok(exempt.some(re => re.test(routePath)), routePath);
    }
    assert.equal(exempt.some(re => re.test('/api/me')), false);
    assert.equal(exempt.some(re => re.test('/api/topup/cards')), false);
});
