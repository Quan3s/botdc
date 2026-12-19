/**
 * Matching mờ cho bộ chọn user (nhập ID thủ công).
 *
 * Hàm thuần, không đọc DB/Discord: web.js dựng candidate từ DB + botControl
 * rồi gọi rankCandidates(). Nhờ vậy test được toàn bộ phần chấm điểm/sắp xếp.
 *
 * Candidate: { id, kind: 'discord'|'web', label, sub, name, display, recentAt }
 */

/** Bỏ dấu tiếng Việt, lowercase, gộp khoảng trắng thừa. */
function normalizeText(value) {
    return String(value == null ? '' : value)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

/** Khoảng cách sửa đổi Levenshtein (đủ dùng cho chuỗi ngắn). */
function levenshtein(a, b) {
    const left = String(a == null ? '' : a);
    const right = String(b == null ? '' : b);
    if (left === right) return 0;
    if (!left.length) return right.length;
    if (!right.length) return left.length;
    let prev = Array.from({ length: right.length + 1 }, (_, i) => i);
    for (let i = 1; i <= left.length; i++) {
        const row = [i];
        for (let j = 1; j <= right.length; j++) {
            row[j] = Math.min(
                prev[j] + 1,
                row[j - 1] + 1,
                prev[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1),
            );
        }
        prev = row;
    }
    return prev[right.length];
}

/** Độ tương đồng tập token (Jaccard) 0..1. */
function jaccard(aTokens, bTokens) {
    const a = new Set((aTokens || []).filter(Boolean));
    const b = new Set((bTokens || []).filter(Boolean));
    if (!a.size && !b.size) return 0;
    let common = 0;
    for (const token of a) if (b.has(token)) common++;
    return common / (a.size + b.size - common);
}

/**
 * Điểm khớp 0..100 của 1 candidate với query đã chuẩn hoá.
 * Ưu tiên: id trùng > tiền tố id > tên/display trùng > chứa > token > tương đồng chuỗi.
 */
function scoreCandidate(query, candidate) {
    const q = normalizeText(query);
    if (!q || !candidate) return 0;
    const id = normalizeText(candidate.id);
    if (id && id === q) return 100;
    if (id && id.startsWith(q)) return 90;

    const texts = [candidate.name, candidate.display, candidate.label]
        .map(normalizeText)
        .filter(Boolean);
    const qTokens = q.split(' ');
    let score = 0;
    for (const text of texts) {
        if (text === q) score = Math.max(score, 85);
        else if (text.startsWith(q)) score = Math.max(score, 70);
        else if (text.includes(q)) score = Math.max(score, 60);

        const similarity = jaccard(qTokens, text.split(' '));
        if (similarity > 0) score = Math.max(score, Math.round(30 + similarity * 25));

        const maxLen = Math.max(q.length, text.length) || 1;
        const ratio = 1 - levenshtein(q, text) / maxLen;
        if (ratio > 0.4) score = Math.max(score, Math.round(ratio * 45));
    }
    return score;
}

/**
 * Lọc danh sách user (admin) theo username / web id / Discord id.
 * Bỏ dấu + lowercase để so, KHÔNG strip ký tự đặc biệt khỏi dữ liệu.
 */
function filterUserRows(users, query) {
    const q = normalizeText(query);
    const rows = Array.isArray(users) ? users : [];
    if (!q) return rows.slice();
    return rows.filter(u => u && [u.username, u.id, u.discord_id || u.discordId]
        .some(value => normalizeText(value).includes(q)));
}

/**
 * Gộp candidate cùng id (Discord ID) thành 1 kết quả giàu danh tính:
 * giữ webUserId/username/discordId của cả bản web lẫn bản Discord.
 */
function mergeIdentities(candidates) {
    const map = new Map();
    for (const item of candidates || []) {
        if (!item || item.id == null) continue;
        const id = String(item.id);
        const current = map.get(id);
        if (!current) {
            map.set(id, {
                ...item,
                id,
                webUserId: item.webUserId ? String(item.webUserId) : '',
                username: item.username ? String(item.username) : '',
                discordId: item.discordId ? String(item.discordId) : '',
            });
            continue;
        }
        current.webUserId = current.webUserId || (item.webUserId ? String(item.webUserId) : '');
        current.username = current.username || (item.username ? String(item.username) : '');
        current.discordId = current.discordId || (item.discordId ? String(item.discordId) : '');
    }
    return [...map.values()];
}

/**
 * Gộp + dedupe theo id (Discord ID nếu có), chấm điểm và sắp xếp giảm dần.
 * Query rỗng: trả danh sách gần đây/nhất định (ưu tiên recentAt rồi tên).
 * Cùng id: giữ điểm cao hơn; hoà điểm thì ưu tiên bản discord.
 */
function rankCandidates(query, candidates, limit = 20) {
    const q = normalizeText(query);
    const byId = new Map();
    for (const item of candidates || []) {
        if (!item || item.id == null || String(item.id) === '') continue;
        const scored = { ...item, id: String(item.id), score: scoreCandidate(q, item) };
        const key = scored.id;
        const current = byId.get(key);
        if (!current
            || scored.score > current.score
            || (scored.score === current.score && scored.kind === 'discord' && current.kind !== 'discord')) {
            byId.set(key, scored);
        }
    }
    let list = [...byId.values()];
    if (!q) {
        list.sort((a, b) => (Number(b.recentAt) || 0) - (Number(a.recentAt) || 0)
            || String(a.label).localeCompare(String(b.label)));
    } else {
        list = list.filter(item => item.score > 0);
        list.sort((a, b) => b.score - a.score || String(a.label).localeCompare(String(b.label)));
    }
    const max = Math.max(1, Math.min(50, Number(limit) || 20));
    return list.slice(0, max);
}

module.exports = {
    normalizeText,
    levenshtein,
    jaccard,
    scoreCandidate,
    filterUserRows,
    mergeIdentities,
    rankCandidates,
};
