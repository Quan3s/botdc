const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

// DB tạm để test không ghi vào data/local-db.json (database.js đọc env lúc require).
const TMP_DB = path.join(os.tmpdir(), `gmail-tasks-test-${process.pid}-${Date.now()}.json`);
process.env.LOCAL_DB_FILE = TMP_DB;
delete process.env.LEADERBOARD_WEBHOOK_URL;

const gmail = require('../gmail-tasks');
const db = require('../database');
const weekly = require('../weekly');
const { getTodayString } = require('../utils');

after(() => {
    try { fs.rmSync(TMP_DB, { force: true }); } catch (e) { /* ignore */ }
});

let taskSeq = 0;
async function addTask(overrides = {}) {
    taskSeq++;
    const id = `gtest-${process.pid}-${taskSeq}`;
    const now = new Date().toISOString();
    return db.addGmailTask({
        id,
        user_id: 'w1',
        user_key: 'u-week',
        username: 'WeekUser',
        email: `t${id}@gmail.com`,
        password: gmail.PASSWORD,
        reward: gmail.REWARD,
        status: 'approved',
        reviewed_at: now,
        created_at: now,
        ...overrides,
    });
}

// ==================== MẬT KHẨU ====================

test('mật khẩu Gmail: đúng thì qua, sai thì báo lỗi', () => {
    assert.equal(gmail.PASSWORD, 'Domixi3667khoga@');
    const ok = gmail.parseSubmission('Abc123@gmail.com|Domixi3667khoga@');
    assert.equal(ok.email, 'abc123@gmail.com');
    assert.equal(ok.password, 'Domixi3667khoga@');
    assert.throws(() => gmail.parseSubmission('abc123@gmail.com|KingDevShop@1'), /Domixi3667khoga@/);
    assert.throws(() => gmail.parseSubmission('abc123@gmail.com|sai-mat-khau'), /Mật khẩu bắt buộc/);
});

// ==================== CHỌN TOP 1 ====================

test('top 1 Gmail: người đầu tiên đủ điều kiện thì thắng', () => {
    const board = [{ user_id: 'u1', count: 5 }, { user_id: 'u2', count: 4 }];
    const winner = gmail.pickWeeklyWinner(board, { u1: 3, u2: 10 });
    assert.equal(winner.user_id, 'u1');
    assert.equal(winner.links, 3);
});

test('top 1 Gmail: top thiếu link thì xét người tiếp theo', () => {
    const board = [{ user_id: 'u1', count: 9 }, { user_id: 'u2', count: 4 }, { user_id: 'u3', count: 1 }];
    const winner = gmail.pickWeeklyWinner(board, { u1: 2, u2: 3, u3: 20 });
    assert.equal(winner.user_id, 'u2');
});

test('top 1 Gmail: top thiếu mail thì xét người tiếp theo', () => {
    const board = [{ user_id: 'u1', count: 1 }, { user_id: 'u2', count: 2 }];
    const winner = gmail.pickWeeklyWinner(board, { u1: 10, u2: 3 });
    assert.equal(winner.user_id, 'u2');
});

test('top 1 Gmail: không ai đủ điều kiện thì không có thưởng', () => {
    assert.equal(gmail.pickWeeklyWinner([{ user_id: 'u1', count: 9 }], { u1: 2 }), null);
    assert.equal(gmail.pickWeeklyWinner([], {}), null);
});

// ==================== BXH TUẦN ====================

test('BXH Gmail tuần: chỉ đếm mail đã duyệt trong kỳ', async () => {
    const today = getTodayString();
    const period = '2020-01-01';
    await addTask({ user_id: 'w1', user_key: 'u-week-a' });
    await addTask({ user_id: 'w1', user_key: 'u-week-a' });
    await addTask({ user_id: 'w2', user_key: 'u-week-b', status: 'pending' });
    await addTask({ user_id: 'w3', user_key: 'u-week-c', reviewed_at: '2000-01-01T00:00:00.000Z' });

    const board = await gmail.weeklyLeaderboard(period, today);
    const row = board.find(r => r.user_id === 'u-week-a');
    assert.equal(row.count, 2);
    assert.equal(board.some(r => r.user_id === 'u-week-b'), false);
    assert.equal(board.some(r => r.user_id === 'u-week-c'), false);
});

// ==================== IDEMPOTENT THEO KỲ ====================

test('thưởng Gmail tuần: trả 1 lần/kỳ, chạy lại không cộng thêm', async () => {
    const period = '2026-01-01';
    const today = '2026-01-07';
    await addTask({ user_id: 'p1', user_key: 'u-pay', reviewed_at: '2026-01-03T05:00:00.000Z' });
    await addTask({ user_id: 'p1', user_key: 'u-pay', reviewed_at: '2026-01-04T05:00:00.000Z' });

    const originalLinkCount = weekly.userLinkCount;
    weekly.userLinkCount = async () => 3;
    try {
        const before = await db.getCoins('u-pay');
        const first = await gmail.runWeeklyGmailPayout({ force: true, period, today });
        assert.equal(first.reward, gmail.WEEKLY_TOP_REWARD);
        assert.equal(first.winner.user_id, 'u-pay');
        assert.equal(first.winner.count, 2);
        const afterFirst = await db.getCoins('u-pay');
        assert.equal(afterFirst, before + gmail.WEEKLY_TOP_REWARD);

        const second = await gmail.runWeeklyGmailPayout({ force: true, period, today });
        assert.equal(second.skipped, 'already-paid');
        assert.equal(await db.getCoins('u-pay'), afterFirst);

        const state = JSON.parse(await db.getKv(gmail.WEEKLY_STATE_PREFIX + period));
        assert.equal(state.status, 'paid');
    } finally {
        weekly.userLinkCount = originalLinkCount;
    }
});
