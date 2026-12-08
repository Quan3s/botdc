const test = require('node:test');
const assert = require('node:assert/strict');
const giftcodes = require('../giftcodes');

test('event giftcode: mỗi user 1 lần và giới hạn số user', async () => {
    const code = `EVENTTEST${Date.now()}`;
    const event = await giftcodes.createEvent({ code, amount: 50, maxUses: 2 });
    assert.equal(event.code, code);
    assert.equal(event.used, 0);
    assert.equal(event.maxUses, 2);

    const first = await giftcodes.redeem('user-1', code);
    assert.equal(first.amount, 50);
    assert.equal(first.kind, 'event');
    await assert.rejects(() => giftcodes.redeem('user-1', code), /đã dùng/);

    const second = await giftcodes.redeem('user-2', code);
    assert.equal(second.amount, 50);
    await assert.rejects(() => giftcodes.redeem('user-3', code), /hết lượt/);

    const list = await giftcodes.listEvents();
    const saved = list.find((item) => item.code === code);
    assert.equal(saved.used, 2);
    assert.equal(saved.active, false);

    assert.equal(await giftcodes.removeEvent(code), true);
    assert.equal(await giftcodes.redeem('user-4', code), null);
});

test('event giftcode: mã trùng thì báo lỗi', async () => {
    const code = `EVENTDUP${Date.now()}`;
    await giftcodes.createEvent({ code, amount: 10 });
    await assert.rejects(() => giftcodes.createEvent({ code, amount: 10 }), /đã tồn tại/);
    await giftcodes.removeEvent(code);
});
