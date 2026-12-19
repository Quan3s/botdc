const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// DB tạm để test không ghi vào data/local-db.json (database.js đọc env lúc require).
const TMP_DB = path.join(os.tmpdir(), `ug-regions-test-${process.pid}-${Date.now()}.json`);
process.env.LOCAL_DB_FILE = TMP_DB;

const services = require('../services');

after(() => {
    try { fs.rmSync(TMP_DB, { force: true }); } catch (e) { /* ignore */ }
});

test('map vùng UGPhone: ưu tiên mã vùng, fallback tên', () => {
    const regions = services.parseUgRegions({
        'Hong Kong': false, HK: true, JP: true, Japan: true, DE: true, Germany: true,
        America: true, US: true, SG: true, Singapore: true,
    });
    assert.deepEqual(regions, { SG: true, HK: true, JP: true, DE: true, US: true });
});

test('mã vùng có mặt thì thắng key tên', () => {
    const regions = services.parseUgRegions({ HK: false, 'Hong Kong': true });
    assert.equal(regions.HK, false);
});

test('fallback tên đầy đủ khi không có mã vùng', () => {
    const regions = services.parseUgRegions({ Singapore: true, Japan: true, America: true });
    assert.equal(regions.SG, true);
    assert.equal(regions.JP, true);
    assert.equal(regions.US, true);
    assert.equal(regions.HK, false);
    assert.equal(regions.DE, false);
});

test('không có vùng nào (kể cả chỉ có All) -> coi như hết máy', () => {
    assert.equal(services.hasAnyUgRegion(services.parseUgRegions({})), false);
    assert.equal(services.hasAnyUgRegion(services.parseUgRegions({ All: true })), false);
    assert.equal(services.hasAnyUgRegion(services.parseUgRegions({ SG: true })), true);
});
