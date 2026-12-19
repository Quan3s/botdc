const test = require('node:test');
const assert = require('node:assert/strict');
const token = require('../public/terminal-token.js');

test('parse: lệnh user, tách đúng token cuối', () => {
    assert.deepEqual(token.parseTerminalTarget('op 123'), { command: 'op', prefix: 'op ', token: '123' });
    assert.deepEqual(token.parseTerminalTarget('op '), { command: 'op', prefix: 'op ', token: '' });
    assert.deepEqual(token.parseTerminalTarget('ban 111 222'), { command: 'ban', prefix: 'ban 111 ', token: '222' });
    assert.deepEqual(token.parseTerminalTarget('seller trust abc'), { command: 'seller', prefix: 'seller trust ', token: 'abc' });
});

test('parse: lệnh không phải user -> null', () => {
    assert.equal(token.parseTerminalTarget('status'), null);
    assert.equal(token.parseTerminalTarget('seller list'), null);
    assert.equal(token.parseTerminalTarget(''), null);
    assert.equal(token.parseTerminalTarget('help op'), null);
});

test('apply: chỉ thay token cuối, giữ nguyên phần lệnh phía trước', () => {
    assert.equal(token.applyTerminalTarget('op ', '123456789012345678'), 'op 123456789012345678');
    assert.equal(token.applyTerminalTarget('coins 999', '42'), 'coins 42');
    assert.equal(token.applyTerminalTarget('seller trust abc', '777'), 'seller trust 777');
});

test('ký tự đặc biệt được giữ nguyên khi parse/token hoá', () => {
    const parsed = token.parseTerminalTarget('op nguyen.van_a-b@x');
    assert.equal(parsed.token, 'nguyen.van_a-b@x');
    assert.equal(token.applyTerminalTarget('op nguyen.van_a-b@x', '123'), 'op 123');
});
