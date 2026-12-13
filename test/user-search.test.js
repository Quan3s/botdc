const test = require('node:test');
const assert = require('node:assert/strict');
const search = require('../user-search');

function candidate(id, name, extra = {}) {
    return { id, kind: 'web', label: name, sub: '', name, display: '', recentAt: 0, ...extra };
}

test('normalizeText: bỏ dấu tiếng Việt, lowercase, gộp khoảng trắng', () => {
    assert.equal(search.normalizeText('  Nguyễn   Văn Đức '), 'nguyen van duc');
    assert.equal(search.normalizeText('Đặng Thị Hà'), 'dang thi ha');
    assert.equal(search.normalizeText(null), '');
});

test('levenshtein: khoảng cách sửa đổi cơ bản', () => {
    assert.equal(search.levenshtein('abc', 'abc'), 0);
    assert.equal(search.levenshtein('abc', 'abd'), 1);
    assert.equal(search.levenshtein('kitten', 'sitting'), 3);
    assert.equal(search.levenshtein('', 'abc'), 3);
});

test('xếp hạng: id trùng tuyệt đối đứng đầu, rồi tiền tố id', () => {
    const rows = search.rankCandidates('12345', [
        candidate('999', 'nguyen van a'),
        candidate('12345', 'tran b', { kind: 'discord' }),
        candidate('123456789', 'le c', { kind: 'discord' }),
    ]);
    assert.equal(rows[0].id, '12345');
    assert.equal(rows[0].score, 100);
    assert.equal(rows[1].id, '123456789');
    assert.equal(rows[1].score, 90);
});

test('xếp hạng: username chứa query thắng khớp mờ', () => {
    const rows = search.rankCandidates('alice', [
        candidate('1', 'alise'),
        candidate('2', 'alice nguyen'),
        candidate('3', 'bob'),
    ]);
    assert.equal(rows[0].id, '2');
    assert.equal(rows[0].score, 70); // bắt đầu bằng query
    assert.equal(rows[1].id, '1');  // tương đồng chuỗi
    assert.equal(rows.some(r => r.id === '3'), false); // không khớp thì bị loại
});

test('xếp hạng: khớp token (Jaccard) với query nhiều từ', () => {
    const rows = search.rankCandidates('nguyen duc', [
        candidate('1', 'duc nguyen'),
        candidate('2', 'nguyen van duc'),
        candidate('3', 'tran thi'),
    ]);
    const ids = rows.map(r => r.id);
    assert.ok(ids.includes('1'));
    assert.ok(ids.includes('2'));
    assert.equal(ids.includes('3'), false);
});

test('xếp hạng: khớp mờ khi gõ sai chính tả', () => {
    const rows = search.rankCandidates('nguyen', [
        candidate('1', 'nguyn'),
        candidate('2', 'nguyen van a'),
    ]);
    assert.equal(rows[0].id, '2');
    assert.ok(rows.some(r => r.id === '1'), 'chuỗi gần đúng vẫn phải xuất hiện');
});

test('dedupe theo id: cùng id giữ 1 kết quả, hoà điểm ưu tiên discord', () => {
    const rows = search.rankCandidates('alice', [
        candidate('42', 'alice', { kind: 'web' }),
        candidate('42', 'alice', { kind: 'discord', sub: 'Discord' }),
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, '42');
    assert.equal(rows[0].kind, 'discord');
});

test('dedupe theo id: giữ bản điểm cao hơn', () => {
    const rows = search.rankCandidates('alice', [
        candidate('42', 'alise', { kind: 'discord' }),
        candidate('42', 'alice nguyen', { kind: 'web' }),
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, 'web');
    assert.equal(rows[0].score, 70);
});

test('query rỗng: trả danh sách gần đây/nhất định, ưu tiên recentAt', () => {
    const rows = search.rankCandidates('', [
        candidate('1', 'cu', { recentAt: 100 }),
        candidate('2', 'moi', { recentAt: 300 }),
        candidate('3', 'giua', { recentAt: 200 }),
    ]);
    assert.deepEqual(rows.map(r => r.id), ['2', '3', '1']);
    assert.ok(rows.every(r => r.score === 0));
});

test('query rỗng: vẫn tôn trọng limit', () => {
    const many = Array.from({ length: 30 }, (_, i) => candidate(String(i), `user${i}`, { recentAt: i }));
    assert.equal(search.rankCandidates('', many, 20).length, 20);
    assert.equal(search.rankCandidates('', many, 5).length, 5);
});

test('candidate thiếu id bị bỏ qua', () => {
    const rows = search.rankCandidates('a', [{ id: '', name: 'a' }, null, candidate('1', 'a')]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, '1');
});
