const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// DB tạm để test không ghi vào data/local-db.json (database.js đọc env lúc require).
const TMP_DB = path.join(os.tmpdir(), `buy-device-test-${process.pid}-${Date.now()}.json`);
process.env.LOCAL_DB_FILE = TMP_DB;

const services = require('../services');
const autobuy = require('../autobuy');

after(() => {
    try { fs.rmSync(TMP_DB, { force: true }); } catch (e) { /* ignore */ }
});

test('backend mapping: Hanami chỉ cho VM/VS, UG không còn trong buy_device', () => {
    assert.deepEqual([...services.BUY_CLOUD_BACKENDS.VM], ['ctvm', 'autobuy', 'hanami']);
    assert.deepEqual([...services.BUY_CLOUD_BACKENDS.VS], ['autobuy', 'hanami']);
    assert.deepEqual([...services.BUY_CLOUD_BACKENDS.UMO], ['autobuy']);

    assert.equal(services.parseBuyCloudChoice('UG', 'hanami'), null);
    assert.equal(services.parseBuyCloudChoice('', ''), null);

    const vm = services.parseBuyCloudChoice('vm', 'HANAMI');
    assert.equal(vm.provider, 'VM');
    assert.equal(vm.backend, 'hanami');

    const vs = services.parseBuyCloudChoice('VS', 'hanami');
    assert.equal(vs.backend, 'hanami');

    // Backend không hợp lệ -> rỗng để caller chọn mặc định.
    assert.equal(services.parseBuyCloudChoice('UMO', 'hanami').backend, '');
    assert.equal(services.parseBuyCloudChoice('VM', 'xyz').backend, '');

    assert.equal(services.hanamiCloudId('VM'), 'VM');
    assert.equal(services.hanamiCloudId('VS'), 'VS');
    assert.equal(services.hanamiCloudId('UMO'), null);
    assert.equal(services.hanamiCloudId('UG'), null);
});

test('giá buy device dùng chung 10 xu cho mọi provider', () => {
    assert.equal(autobuy.cloudBuyCost({}), 10);
    assert.equal(autobuy.cloudBuyCost({ BUYCLOUD: 12 }), 12);
});

test('parse response Hanami: code 0 là thành công, lỗi/hết máy là thất bại', () => {
    assert.equal(services.hanamiLooksSuccess({ code: 0 }), true);
    assert.equal(services.hanamiLooksSuccess({ code: '0' }), true);
    assert.equal(services.hanamiLooksSuccess({ success: true }), true);
    assert.equal(services.hanamiLooksSuccess({ ok: true }), true);
    assert.equal(services.hanamiLooksSuccess({ data: { account: 'a|b' } }), true);

    assert.equal(services.hanamiLooksSuccess({ code: 1, message: 'lỗi' }), false);
    assert.equal(services.hanamiLooksSuccess(null), false);
    assert.equal(services.hanamiLooksSuccess({ message: services.HANAMI_OUT_OF_STOCK }), false);
});
