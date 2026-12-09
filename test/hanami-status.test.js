const test = require('node:test');
const assert = require('node:assert/strict');
const services = require('../services');

// Shape lấy từ response thật của hanaminikata.com (cookie hợp lệ).
function mockFetch(body) {
    return async () => ({ status: 200, ok: true, text: async () => JSON.stringify(body) });
}

test('fetchHanamiWebStatus: vmoscloud All=true là có máy', async () => {
    const status = await services.fetchHanamiWebStatus({
        service: 'vmoscloud',
        cookie: 'session_token=x',
        fetcher: mockFetch({ code: 0, success: true, message: 'OK', data: { All: true } }),
    });
    assert.equal(status.hasMachine, true);
});

test('fetchHanamiWebStatus: vsphone All=false là hết máy', async () => {
    const status = await services.fetchHanamiWebStatus({
        service: 'vsphone',
        cookie: 'session_token=x',
        fetcher: mockFetch({ code: 0, success: true, message: 'OK', data: { All: false } }),
    });
    assert.equal(status.hasMachine, false);
});

test('fetchHanamiWebStatus: ugphone có ít nhất 1 region true là có máy', async () => {
    const status = await services.fetchHanamiWebStatus({
        service: 'ugphone',
        cookie: 'session_token=x',
        fetcher: mockFetch({
            code: 0,
            success: true,
            message: 'OK',
            data: {
                'Hong Kong': false, HK: true, JP: true, Japan: true,
                DE: true, Germany: true, America: true, US: true, SG: true, Singapore: true,
            },
        }),
    });
    assert.equal(status.hasMachine, true);
});

test('fetchHanamiWebStatus: session hết hạn thì báo lỗi đăng nhập', async () => {
    await assert.rejects(
        () => services.fetchHanamiWebStatus({
            service: 'vsphone',
            cookie: 'session_token=x',
            fetcher: mockFetch({ code: 7, message: 'Phiên đăng nhập không hợp lệ, vui lòng đăng nhập lại', data: null }),
        }),
        /đăng nhập/,
    );
});
