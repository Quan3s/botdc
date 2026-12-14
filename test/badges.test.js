const test = require('node:test');
const assert = require('node:assert/strict');
const badges = require('../badges');

test('tier nạp: thang đồng -> bạc -> vàng -> ngọc -> ruby -> kim cương', () => {
    assert.equal(badges.tierForTotal(0), null);
    assert.equal(badges.tierForTotal(9999), null);
    assert.equal(badges.tierForTotal(10000).tier, 'bronze');
    assert.equal(badges.tierForTotal(99999).tier, 'bronze');
    assert.equal(badges.tierForTotal(100000).tier, 'silver');
    assert.equal(badges.tierForTotal(500000).tier, 'gold');
    assert.equal(badges.tierForTotal(1000000).tier, 'jade');
    assert.equal(badges.tierForTotal(5000000).tier, 'ruby');
    assert.equal(badges.tierForTotal(10000000).tier, 'diamond');
    assert.equal(badges.tierForTotal(99999999).tier, 'diamond');
});

test('badge admin: chỉ tín hiệu admin env, có vương miện', () => {
    const badge = badges.pickBadge({ isEnvAdmin: true });
    assert.equal(badge.type, 'admin');
    assert.equal(badge.crown, true);
});

test('badge topup: tier theo tổng nạp, top nạp có vương miện', () => {
    const normal = badges.pickBadge({ topupTotal: 120000 });
    assert.equal(normal.type, 'topup');
    assert.equal(normal.tier, 'silver');
    assert.equal(normal.crown, false);

    const top = badges.pickBadge({ topupTotal: 120000, isTopDepositor: true });
    assert.equal(top.crown, true);
    assert.match(top.label, /Top nạp/);
});

test('badge coin_top1 và link_top1', () => {
    assert.equal(badges.pickBadge({ isTopCoin: true }).type, 'coin_top1');
    assert.equal(badges.pickBadge({ isTopLink: true }).type, 'link_top1');
});

test('ưu tiên khi trùng: admin > coin_top1 > link_top1 > topup', () => {
    const all = { isEnvAdmin: true, isTopCoin: true, isTopLink: true, topupTotal: 20000000, isTopDepositor: true };
    assert.equal(badges.pickBadge(all).type, 'admin');
    assert.equal(badges.pickBadge({ ...all, isEnvAdmin: false }).type, 'coin_top1');
    assert.equal(badges.pickBadge({ ...all, isEnvAdmin: false, isTopCoin: false }).type, 'link_top1');
    assert.equal(badges.pickBadge({ ...all, isEnvAdmin: false, isTopCoin: false, isTopLink: false }).type, 'topup');
});

test('không có tín hiệu: không badge', () => {
    assert.equal(badges.pickBadge({}), null);
    assert.equal(badges.pickBadge(), null);
    assert.equal(badges.pickBadge({ topupTotal: 5000 }), null);
});

test('identityKey: Discord ID nếu có, fallback web_<id>', () => {
    assert.equal(badges.identityKey({ id: 'u1', discord_id: '123' }), '123');
    assert.equal(badges.identityKey({ id: 'u1' }), 'web_u1');
    assert.equal(badges.identityKey(null), '');
});
