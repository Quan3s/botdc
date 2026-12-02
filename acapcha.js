/**
 * Acapcha: captcha tự làm, không gọi API ngoài, không dependency ngoài crypto + database.
 * Bài trace gồm 3 điểm trên bàn 300x120; token chỉ được lưu dưới dạng hash trong KV.
 */
'use strict';
const crypto = require('crypto');
const zlib = require('zlib');
const db = require('./database');

const KV_PREFIX = 'acapcha:';
/** Thời hạn challenge: 3 phút. */
const TTL_MS = 3 * 60 * 1000;

const BOARD_WIDTH = 300;
const BOARD_HEIGHT = 120;
const TARGET_COUNT = 3;
const HIT_RADIUS = 26;

function sha256(value) {
    return crypto.createHash('sha256').update(String(value == null ? '' : value)).digest('hex');
}

const CRC_TABLE = Array.from({ length: 256 }, (_, value) => {
    let crc = value;
    for (let bit = 0; bit < 8; bit++) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
    return crc >>> 0;
});

function pngChunk(type, data) {
    const name = Buffer.from(type, 'ascii');
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    let crc = 0xffffffff;
    for (const byte of Buffer.concat([name, data])) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, name, data, checksum]);
}

/** Render target locations into pixels so the challenge response contains no coordinate data. */
function renderTargets(targets) {
    const pixels = Buffer.alloc(BOARD_WIDTH * BOARD_HEIGHT * 4);
    const setPixel = (x, y, color) => {
        if (x < 0 || x >= BOARD_WIDTH || y < 0 || y >= BOARD_HEIGHT) return;
        const offset = (y * BOARD_WIDTH + x) * 4;
        pixels[offset] = color[0];
        pixels[offset + 1] = color[1];
        pixels[offset + 2] = color[2];
        pixels[offset + 3] = color[3];
    };
    const digit = [
        [[0, 0], [1, 0], [2, 0], [2, 1], [2, 2], [2, 3], [2, 4], [1, 4], [0, 4], [0, 3], [0, 2], [0, 1]],
        [[1, 0], [0, 1], [1, 1], [1, 2], [1, 3], [1, 4], [0, 4], [2, 4]],
        [[0, 0], [1, 0], [2, 0], [2, 1], [2, 2], [1, 2], [0, 2], [0, 3], [0, 4], [1, 4], [2, 4]],
    ];
    for (let index = 0; index < targets.length; index++) {
        const { x, y } = targets[index];
        for (let py = Math.floor(y) - 13; py <= Math.ceil(y) + 13; py++) {
            for (let px = Math.floor(x) - 13; px <= Math.ceil(x) + 13; px++) {
                const distance = Math.hypot(px - x, py - y);
                if (distance <= 12 && distance >= 10) setPixel(px, py, [57, 245, 138, 255]);
                else if (distance < 9) setPixel(px, py, [57, 245, 138, 38]);
            }
        }
        const glyph = digit[index];
        for (const [gx, gy] of glyph) setPixel(Math.round(x) + gx - 1, Math.round(y) + gy - 2, [57, 245, 138, 255]);
    }

    const scanlines = Buffer.alloc((BOARD_WIDTH * 4 + 1) * BOARD_HEIGHT);
    for (let y = 0; y < BOARD_HEIGHT; y++) {
        const row = y * (BOARD_WIDTH * 4 + 1);
        pixels.copy(scanlines, row + 1, y * BOARD_WIDTH * 4, (y + 1) * BOARD_WIDTH * 4);
    }
    const header = Buffer.alloc(13);
    header.writeUInt32BE(BOARD_WIDTH, 0);
    header.writeUInt32BE(BOARD_HEIGHT, 4);
    header[8] = 8;
    header[9] = 6;
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        pngChunk('IHDR', header),
        pngChunk('IDAT', zlib.deflateSync(scanlines)),
        pngChunk('IEND', Buffer.alloc(0)),
    ]).toString('base64');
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

/** Tạo challenge mới; mục tiêu chỉ được lưu server-side và hiển thị dưới dạng ảnh raster. */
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
        deviceIdHash: sha256(deviceId),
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
        image: `data:image/png;base64,${renderTargets(record.targets)}`,
        mode: record.mode,
    };
}

function fail(reason) {
    return { ok: false, reason: reason || 'Captcha không hợp lệ' };
}

/** Kiểm tra hình dạng đường vẽ và thứ tự đi qua 3 mục tiêu. */
function traceReason(trace, targets) {
    if (!Array.isArray(trace) || trace.length > 300) return 'Dữ liệu đường vẽ không hợp lệ';
    const points = [];
    for (const item of trace) {
        if (!item || typeof item !== 'object'
            || !Number.isFinite(item.x) || !Number.isFinite(item.y) || !Number.isFinite(item.t)
            || item.x < 0 || item.x > BOARD_WIDTH || item.y < 0 || item.y > BOARD_HEIGHT) {
            return 'Dữ liệu đường vẽ không hợp lệ';
        }
        const { x, y, t } = item;
        points.push({ x, y, t });
    }
    if (points.length < 10) return 'Đường vẽ quá ngắn';

    const xs = new Set();
    const ys = new Set();
    const stepLengths = [];
    let minT = Infinity;
    let maxT = -Infinity;
    for (const p of points) {
        xs.add(p.x);
        ys.add(p.y);
        if (p.t < minT) minT = p.t;
        if (p.t > maxT) maxT = p.t;
    }
    const duration = maxT - minT;
    if (duration < 700 || duration > 20000) return 'Thời gian vẽ không hợp lệ';
    if (xs.size < 6 || ys.size < 4) return 'Đường vẽ không đa dạng';

    let total = 0;
    let directionChanges = 0;
    let previousSign = 0;
    for (let i = 1; i < points.length; i++) {
        const dx = points[i].x - points[i - 1].x;
        const dy = points[i].y - points[i - 1].y;
        const step = Math.hypot(dx, dy);
        const elapsed = points[i].t - points[i - 1].t;
        if (elapsed < 4 || elapsed > 2000 || (step / elapsed) * 1000 > 2500) {
            return 'Thời gian giữa các điểm không hợp lệ';
        }
        if (step > 100) return 'Đường vẽ có đoạn nhảy quá lớn';
        if (step > 0) stepLengths.push(step);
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
    const meanStep = stepLengths.reduce((sum, step) => sum + step, 0) / stepLengths.length;
    const variance = stepLengths.reduce((sum, step) => sum + ((step - meanStep) ** 2), 0) / stepLengths.length;
    if (!meanStep || Math.sqrt(variance) / meanStep < 0.15) return 'Đường vẽ quá đều';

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
        const deviceId = opts.deviceId == null ? '' : String(opts.deviceId);
        if (!deviceId || record.deviceIdHash !== sha256(deviceId)) return fail('Sai thiết bị captcha');
        const expiresAt = Number(record.expiresAt);
        if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return fail('Mã captcha đã hết hạn');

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
