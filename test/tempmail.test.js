const test = require('node:test');
const assert = require('node:assert/strict');
const tm = require('../tempmail');

test('normalizeAddress: lowercase, rỗng/sai rõ ràng', () => {
    assert.equal(tm.normalizeAddress(' A@B.COM '), 'a@b.com');
    assert.equal(tm.normalizeAddress(''), '');
    assert.equal(tm.normalizeAddress('khong-phai-mail'), null);
});

test('parseProvider: chỉ cloudflare/inboxkitten', () => {
    assert.equal(tm.parseProvider('Cloudflare'), 'cloudflare');
    assert.equal(tm.parseProvider('inboxkitten'), 'inboxkitten');
    assert.equal(tm.parseProvider('provider-la'), '');
    assert.equal(tm.PROVIDER_IDS.length, 2);
});

test('parseHubMail: parse raw MIME từ WS hub', () => {
    const mail = tm.parseHubMail({
        to: 'x@hquaml.de5.net', received_at: 1000,
        raw: 'From: a@b.c\nSubject: OTP\nContent-Type: text/plain\n\nMa cua ban la 123456',
    });
    assert.equal(mail.subject, 'OTP');
    assert.match(mail.text, /123456/);
    assert.ok(mail.id);
    assert.equal(tm.parseHubMail({}), null);
});

test('stripHtml: bỏ tag, giải entity', () => {
    assert.equal(tm.stripHtml('<b>Xin</b> chào &amp; test'), 'Xin chào & test');
    assert.equal(tm.stripHtml('<script>x()</script><p>ok</p>'), 'ok');
});

test('parseInboxKitten list/get', () => {
    const list = tm.parseInboxKittenList({ data: [{ id: 'm1', subject: 'S', from: 'a@b.c', timestamp: 5 }] });
    assert.deepEqual(list, [{ id: 'm1', subject: 'S', from: 'a@b.c', receivedAt: 5 }]);
    const mail = tm.parseInboxKittenMail({ data: { subject: 'S', from: 'a@b.c', text: 'noi dung' } });
    assert.equal(mail.text, 'noi dung');
    assert.equal(mail.subject, 'S');
});

test('hubUrl dùng env, mặc định hub asynctas', () => {
    delete process.env.TEMPMAIL_WS_URL;
    process.env.WS_KEY = 'k-test';
    try { assert.equal(tm.hubUrl(), 'wss://snowy-cloud-f577.qu4n5s.workers.dev/ws?key=k-test'); }
    finally { delete process.env.WS_KEY; }
});
