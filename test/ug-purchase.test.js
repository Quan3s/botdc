const test = require('node:test');
const assert = require('node:assert/strict');
const services = require('../services');

test('parseUgPurchase: nhận Local Storage UGPhone hợp lệ', () => {
    const raw = JSON.stringify({
        message: 'ok',
        data: {
            'nội dung chính': JSON.stringify({
                'UGPHONE-ID': '123',
                'UGPHONE-Token': 'abc',
                'UGPHONE-PUBLICKEY': 'pk',
            }),
        },
    });
    const { payload, ug } = services.parseUgPurchase(null, raw);
    assert.equal(ug.id, '123');
    assert.equal(ug.token, 'abc');
    assert.equal(payload['UGPHONE-ID'], '123');
});

test('parseUgPurchase: envelope thành công nhưng không có Local Storage thì báo lỗi', () => {
    const raw = JSON.stringify({ code: 200, success: true, message: 'Mua thành công', data: null });
    assert.throws(
        () => services.parseUgPurchase(JSON.parse(raw), raw),
        /không trả Local Storage UGPhone hợp lệ/,
    );
});

test('ugTrialRegion: nhận mã SG hoặc chuỗi hiển thị đầy đủ', () => {
    assert.equal(services.ugTrialRegion('SG'), '🇸🇬 | Singapore');
    assert.equal(services.ugTrialRegion(''), '🇸🇬 | Singapore');
    assert.equal(services.ugTrialRegion('🇭🇰 | Hong Kong'), '🇭🇰 | Hong Kong');
});

test('buyMeowsUgTrial: gửi đúng region + cookie và đọc order_id', async () => {
    let sent = null;
    const request = async (url, options) => {
        sent = { url, body: JSON.parse(options.body), headers: options.headers };
        return {
            ok: true,
            status: 200,
            source: 'test',
            raw: JSON.stringify({
                code: 200,
                success: true,
                message: 'Gửi thành công',
                network: 'Singapore',
                order_id: 'CA123',
                step: 'payment',
            }),
        };
    };
    const account = { 'UGPHONE-Token': 't', 'UGPHONE-ID': 'i' };
    const result = await services.buyMeowsUgTrial(account, 'SG', {
        request,
        meowsCookie: '.COOKIESECURITY=x',
    });
    assert.equal(sent.url, 'https://meows.vn/api/ugphone/buy-trial');
    assert.equal(sent.body.region, '🇸🇬 | Singapore');
    assert.deepEqual(sent.body.cookie, account);
    assert.equal(sent.headers.Cookie, '.COOKIESECURITY=x');
    assert.equal(result.orderId, 'CA123');
    assert.equal(result.step, 'payment');
    assert.equal(result.network, 'Singapore');
});

test('buyHanamiProduct: gửi đúng body create_order và đọc order_id', async () => {
    let sent = null;
    const request = async (url, options) => {
        sent = { url, body: JSON.parse(options.body) };
        return {
            ok: true, status: 200, source: 'test',
            raw: JSON.stringify({ code: 0, message: 'Đơn hàng đã được tạo.', data: { order_id: 'abc123' } }),
        };
    };
    const result = await services.buyHanamiProduct({ productId: '14', quantity: 2, token: 'tk', request });
    assert.equal(sent.url, 'https://www.hanaminikata.com/dev/create_order');
    assert.deepEqual(sent.body, { token: 'tk', product_id: '14', quantity: 2 });
    assert.equal(result.orderId, 'abc123');
});

test('buyHanamiProduct: Hanami báo lỗi thì throw', async () => {
    const request = async () => ({
        ok: true, status: 200, source: 'test',
        raw: JSON.stringify({ code: 1, message: 'Sản phẩm không tồn tại' }),
    });
    await assert.rejects(
        () => services.buyHanamiProduct({ productId: '14', token: 'tk', request }),
        /Sản phẩm không tồn tại/,
    );
});

test('buyMeowsUgTrial: envelope lỗi thì throw', async () => {
    const request = async () => ({
        ok: true,
        status: 200,
        source: 'test',
        raw: JSON.stringify({ code: 500, success: false, message: 'Hết máy' }),
    });
    await assert.rejects(
        () => services.buyMeowsUgTrial({}, 'SG', { request, meowsCookie: 'x' }),
        /Hết máy/,
    );
});
