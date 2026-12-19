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

test('ký tự đặc biệt: chỉ normalize để so, không strip khỏi dữ liệu', () => {
    assert.equal(search.normalizeText('Nguyễn_Văn.Đức-01'), 'nguyen_van.duc-01');
    const rows = search.rankCandidates('foo_bar', [candidate('1', 'foo_bar'), candidate('2', 'foobar')]);
    assert.equal(rows[0].id, '1');
    assert.equal(rows[0].score, 85); // khớp chính xác username có gạch dưới
    assert.ok(rows.some(r => r.id === '2'), 'bản không gạch dưới vẫn gần đúng');
});

test('mergeIdentities: gộp web + Discord cùng người, giữ đủ danh tính', () => {
    const merged = search.mergeIdentities([
        { id: '123', kind: 'web', label: 'alice', webUserId: 'web-1', username: 'alice', discordId: '' },
        { id: '123', kind: 'discord', label: 'Alice D', webUserId: '', username: 'alice_d', discordId: '123' },
        { id: '456', kind: 'discord', label: 'bob', webUserId: '', username: 'bob', discordId: '456' },
    ]);
    assert.equal(merged.length, 2);
    const alice = merged.find(r => r.id === '123');
    assert.equal(alice.webUserId, 'web-1');
    assert.equal(alice.discordId, '123');
    assert.equal(alice.username, 'alice');
    const bob = merged.find(r => r.id === '456');
    assert.equal(bob.webUserId, '');
});

test('filterUserRows: lọc theo username/web id/discord id, bỏ dấu, giữ ký tự đặc biệt', () => {
    const users = [
        { id: 'web-1', username: 'Nguyễn_Văn.A', discord_id: '123' },
        { id: 'web-2', username: 'bob', discord_id: '456' },
    ];
    assert.deepEqual(search.filterUserRows(users, 'nguyen').map(u => u.id), ['web-1']);
    assert.deepEqual(search.filterUserRows(users, 'WEB-2').map(u => u.id), ['web-2']);
    assert.deepEqual(search.filterUserRows(users, '456').map(u => u.id), ['web-2']);
    assert.deepEqual(search.filterUserRows(users, '_van.').map(u => u.id), ['web-1']);
    assert.equal(search.filterUserRows(users, '').length, 2);
});

test('filter reset: gõ có kết quả -> xoá hết query -> trả lại đầy đủ', () => {
    const users = [
        { id: 'web-1', username: 'alice', discord_id: '111' },
        { id: 'web-2', username: 'bob', discord_id: '222' },
        { id: 'web-3', username: 'carol', discord_id: '333' },
    ];
    assert.equal(search.filterUserRows(users, 'alice').length, 1);
    assert.equal(search.filterUserRows(users, 'zzz').length, 0);
    // Xoá hết (chuỗi rỗng/khoảng trắng) phải trả lại toàn bộ, không giữ kết quả cũ.
    assert.equal(search.filterUserRows(users, '').length, 3);
    assert.equal(search.filterUserRows(users, '   ').length, 3);
});
