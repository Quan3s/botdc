/**
 * Acapcha: captcha tự làm, không gọi API ngoài, không dependency ngoài crypto + database.
 * Bài trace gồm 3 điểm trên bàn 300x120; token chỉ được lưu dưới dạng hash trong KV.
 */
'use strict';
const crypto = require('crypto');
const db = require('./database');

const KV_PREFIX = 'acapcha:';
/** Thời hạn challenge: 3 phút. */
const TTL_MS = 3 * 60 * 1000;

const BOARD_WIDTH = 300;
const BOARD_HEIGHT = 120;
const TARGET_COUNT = 3;
const HIT_RADIUS = 26;
const AUTOMATION_UA_RE = /HeadlessChrome|PhantomJS|Playwright|Puppeteer|SlimerJS/i;

function sha256(value) {
    return crypto.createHash('sha256').update(String(value == null ? '' : value)).digest('hex');
}

/** Sinh 3 mục tiêu có x tăng dần (các dải không chồng nhau để tránh nhầm khi xác minh). */
function makeTargets() {
    const bands = [
        [Math.round(BOARD_WIDTH * 0.10), Math.round(BOARD_WIDTH * 0.24)],
        [Math.round(BOARD_WIDTH * 0.43), Math.round(BOARD_WIDTH * 0.57)],
        [Math.round(BOARD_WIDTH * 0.76), Math.round(BOARD_WIDTH * 0.90)],
    ];
    const yMin = Math.round(BOARD_HEIGHT * 0.30);
    const yMax = Math.round(BOARD_HEIGHT * 0.70);
    return bands.map(([lo, hi]) => ({
        x: crypto.randomInt(lo, hi + 1),
        y: crypto.randomInt(yMin, yMax + 1),
    }));
}

/** Tạo challenge mới; trả về token + các field công khai (không trả hash hay deviceId). */
async function createChallenge(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const purpose = opts.purpose == null ? 'login' : String(opts.purpose);
    const ip = opts.ip == null ? '' : String(opts.ip);
    const deviceId = opts.deviceId == null ? '' : String(opts.deviceId);
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const record = {
        purpose,
        ipHash: sha256(ip),
        deviceId,
        targets: makeTargets(),
        mode: 'trace',
        createdAt: now,
        expiresAt: now + TTL_MS,
        used: false,
    };
    await db.setKv(KV_PREFIX + sha256(token), JSON.stringify(record));
    return {
        token,
        expiresAt: record.expiresAt,
        targets: record.targets,
        mode: record.mode,
    };
}

function fail(reason) {
    return { ok: false, reason: reason || 'Captcha không hợp lệ' };
}

/** Chặn headless/automation; chỉ dùng tổ hợp tín hiệu khi xét plugins (tránh từ chối nhầm). */
function signalReason(signals) {
    const s = signals && typeof signals === 'object' ? signals : {};
    if (s.webdriver === true) return 'Trình duyệt tự động bị từ chối';
    if (AUTOMATION_UA_RE.test(String(s.userAgent || ''))) return 'Trình duyệt tự động bị từ chối';
    if (s.headless === true) return 'Trình duyệt headless bị từ chối';
    const languages = Array.isArray(s.languages) ? s.languages : [];
    if (s.plugins === 0 && languages.length <= 1 && !s.chrome && !s.firefox) return 'Thiếu dấu hiệu trình duyệt thật';
    return null;
}

/** Kiểm tra hình dạng đường vẽ và thứ tự đi qua 3 mục tiêu. */
function traceReason(trace, targets) {
    if (!Array.isArray(trace)) return 'Dữ liệu đường vẽ không hợp lệ';
    const points = [];
    for (const item of trace) {
        if (!item || typeof item !== 'object') continue;
        const x = Number(item.x);
        const y = Number(item.y);
        const t = Number(item.t);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(t)) continue;
        points.push({ x, y, t });
    }
    if (points.length < 10) return 'Đường vẽ quá ngắn';

    const xs = new Set();
    const ys = new Set();
    let minT = Infinity;
    let maxT = -Infinity;
    for (const p of points) {
        xs.add(p.x);
        ys.add(p.y);
        if (p.t < minT) minT = p.t;
        if (p.t > maxT) maxT = p.t;
    }
    const duration = maxT - minT;
    if (duration < 500 || duration > 20000) return 'Thời gian vẽ không hợp lệ';
    if (xs.size < 6 || ys.size < 4) return 'Đường vẽ không đa dạng';

    let total = 0;
    let directionChanges = 0;
    let previousSign = 0;
    for (let i = 1; i < points.length; i++) {
        const dx = points[i].x - points[i - 1].x;
        const dy = points[i].y - points[i - 1].y;
        const step = Math.hypot(dx, dy);
        if (step > 250) return 'Đường vẽ có đoạn nhảy quá lớn';
        total += step;
        const sign = dy > 0 ? 1 : dy < 0 ? -1 : 0;
        if (sign !== 0) {
            if (previousSign !== 0 && sign !== previousSign) directionChanges++;
            previousSign = sign;
        }
    }
    if (total < 350) return 'Đường vẽ quá ngắn';
    const averageStep = total / (points.length - 1);
    if (averageStep < 3 || averageStep > 120) return 'Tốc độ vẽ bất thường';
    if (directionChanges < 3) return 'Đường vẽ quá thẳng';

    if (!Array.isArray(targets) || targets.length !== TARGET_COUNT) return 'Captcha không hợp lệ';
    let previousHit = -1;
    for (const target of targets) {
        if (!target) return 'Captcha không hợp lệ';
        const tx = Number(target.x);
        const ty = Number(target.y);
        if (!Number.isFinite(tx) || !Number.isFinite(ty)) return 'Captcha không hợp lệ';
        let hit = -1;
        for (let i = 0; i < points.length; i++) {
            if (Math.hypot(points[i].x - tx, points[i].y - ty) <= HIT_RADIUS) {
                hit = i;
                break;
            }
        }
        if (hit < 0) return 'Chưa đi qua các điểm mục tiêu';
        if (hit <= previousHit) return 'Thứ tự điểm mục tiêu không đúng';
        previousHit = hit;
    }
    return null;
}

/** Xác minh challenge; mọi đầu vào xấu chỉ trả { ok:false, reason }, không ném lỗi. */
async function verifyChallenge(options = {}) {
    try {
        const opts = options && typeof options === 'object' ? options : {};
        const token = opts.token == null ? '' : String(opts.token);
        if (!token) return fail('Thiếu token captcha');

        const key = KV_PREFIX + sha256(token);
        const raw = await db.getKv(key);
        if (!raw) return fail('Mã captcha không tồn tại');

        let record;
        try {
            record = JSON.parse(raw);
        } catch (e) {
            return fail('Dữ liệu captcha không hợp lệ');
        }
        if (!record || typeof record !== 'object') return fail('Dữ liệu captcha không hợp lệ');
        if (record.used === true) return fail('Mã captcha đã được sử dụng');

        const purpose = opts.purpose == null ? 'login' : String(opts.purpose);
        if (String(record.purpose) !== purpose) return fail('Sai mục đích captcha');
        const ip = opts.ip == null ? '' : String(opts.ip);
        if (record.ipHash !== sha256(ip)) return fail('Sai địa chỉ IP');
        const expiresAt = Number(record.expiresAt);
        if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return fail('Mã captcha đã hết hạn');

        const automation = signalReason(opts.signals);
        if (automation) return fail(automation);
        const invalidTrace = traceReason(opts.trace, record.targets);
        if (invalidTrace) return fail(invalidTrace);

        // Chỉ đánh dấu đã dùng khi mọi kiểm tra đều qua.
        record.used = true;
        await db.setKv(key, JSON.stringify(record));
        return { ok: true };
    } catch (e) {
        return fail('Lỗi xác minh captcha');
    }
}

module.exports = {
    KV_PREFIX,
    TTL_MS,
    createChallenge,
    verifyChallenge,
};
