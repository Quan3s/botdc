/**
 * Acapcha: captcha tự làm, không gọi API ngoài, không dependency ngoài crypto + zlib + database.
 * Server tự vẽ 3 điểm mục tiêu vào ảnh PNG 300x120 và chỉ trả ảnh + token.
 * Toạ độ 3 điểm không bao giờ rời khỏi server; client chỉ gửi lại đường vẽ.
 */
'use strict';
const crypto = require('crypto');
const zlib = require('zlib');
const db = require('./database');

const KV_PREFIX = 'acapcha:';
/** Thử thách chỉ sống 90 giây: đủ để kéo, quá ngắn để dò/brute-force. */
const TTL_MS = 90 * 1000;

const BOARD_WIDTH = 300;
const BOARD_HEIGHT = 120;
const TARGET_COUNT = 3;
/** Dung sai 11/300 đơn vị: vẫn trúng vòng tròn vẽ nhưng đòi độ chính xác cao hơn. */
const HIT_RADIUS = 11;
const MIN_TRACE_POINTS = 14;
/** Mode kéo-mảnh-vào-lỗ: sai số cho phép khi thả. */
const DRAG_TOLERANCE = 10;
const MIN_TRACE_LENGTH = 250;
const MAX_STEP = 250;

function sha256(value) {
    return crypto.createHash('sha256').update(String(value == null ? '' : value)).digest('hex');
}

/** Sinh 3 mục tiêu ngẫu nhiên toàn bàn, x tăng dần và cách nhau đủ xa để thứ tự rõ ràng. */
function makeTargets() {
    const minX = 20;
    const maxX = BOARD_WIDTH - 20;
    const minY = 20;
    const maxY = BOARD_HEIGHT - 20;
    for (let attempt = 0; attempt < 100; attempt++) {
        const xs = [
            crypto.randomInt(minX, maxX + 1),
            crypto.randomInt(minX, maxX + 1),
            crypto.randomInt(minX, maxX + 1),
        ].sort((a, b) => a - b);
        if (xs[1] - xs[0] < 55 || xs[2] - xs[1] < 55) continue;
        return xs.map(x => ({ x, y: crypto.randomInt(minY, maxY + 1) }));
    }
    // Dự phòng cực hiếm: 3 dải cố định, vẫn không trả toạ độ ra ngoài.
    return [35, 150, 265].map(x => ({ x, y: crypto.randomInt(minY, maxY + 1) }));
}

// ==================== PNG tối giản (không dependency) ====================

const CRC_TABLE = (() => {
    const table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c;
    }
    return table;
})();

function crc32(buf) {
    let c = 0xffffffff;
    for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const name = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
    return Buffer.concat([length, name, data, crc]);
}

function encodePng(width, height, rgba) {
    const stride = width * 4;
    const raw = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        raw[y * (stride + 1)] = 0; // filter: none
        rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;  // bit depth
    ihdr[9] = 6;  // RGBA
    ihdr[10] = 0; // compression
    ihdr[11] = 0; // filter
    ihdr[12] = 0; // interlace
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

const DIGITS = {
    '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
    '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
    '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
};

/** Bộ vẽ pixel đơn giản trên buffer RGBA. */
function makeCanvas(width, height, scale) {
    const rgba = Buffer.alloc(width * height * 4);
    const px = (x, y, r, g, b, a) => {
        const ix = Math.round(x);
        const iy = Math.round(y);
        if (ix < 0 || iy < 0 || ix >= width || iy >= height) return;
        const off = (iy * width + ix) * 4;
        const alpha = Math.max(0, Math.min(255, a)) / 255;
        const inv = 1 - alpha;
        rgba[off] = Math.round(r * alpha + rgba[off] * inv);
        rgba[off + 1] = Math.round(g * alpha + rgba[off + 1] * inv);
        rgba[off + 2] = Math.round(b * alpha + rgba[off + 2] * inv);
        rgba[off + 3] = Math.min(255, Math.round(255 * alpha + rgba[off + 3] * inv));
    };
    const disc = (cx, cy, radius, r, g, b, a) => {
        const rad = Math.max(0.5, radius);
        const x0 = Math.floor(cx - rad);
        const x1 = Math.ceil(cx + rad);
        const y0 = Math.floor(cy - rad);
        const y1 = Math.ceil(cy + rad);
        const rad2 = rad * rad;
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                const dx = x - cx;
                const dy = y - cy;
                if (dx * dx + dy * dy <= rad2) px(x, y, r, g, b, a);
            }
        }
    };
    const ring = (cx, cy, radius, thickness, r, g, b, a) => {
        const outer = Math.max(0.5, radius);
        const inner = Math.max(0, radius - Math.max(0.5, thickness));
        const x0 = Math.floor(cx - outer);
        const x1 = Math.ceil(cx + outer);
        const y0 = Math.floor(cy - outer);
        const y1 = Math.ceil(cy + outer);
        const outer2 = outer * outer;
        const inner2 = inner * inner;
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                const dx = x - cx;
                const dy = y - cy;
                const d = dx * dx + dy * dy;
                if (d <= outer2 && d >= inner2) px(x, y, r, g, b, a);
            }
        }
    };
    const line = (x0, y0, x1, y1, r, g, b, a) => {
        x0 = Math.round(x0); y0 = Math.round(y0);
        x1 = Math.round(x1); y1 = Math.round(y1);
        const dx = Math.abs(x1 - x0);
        const dy = -Math.abs(y1 - y0);
        const sx = x0 < x1 ? 1 : -1;
        const sy = y0 < y1 ? 1 : -1;
        let err = dx + dy;
        for (;;) {
            px(x0, y0, r, g, b, a);
            if (x0 === x1 && y0 === y1) break;
            const e2 = 2 * err;
            if (e2 >= dy) { err += dy; x0 += sx; }
            if (e2 <= dx) { err += dx; y0 += sy; }
        }
    };
    const digit = (cx, cy, value, size, r, g, b, a) => {
        const rows = DIGITS[String(value)];
        if (!rows) return;
        const totalW = rows[0].length * size;
        const totalH = rows.length * size;
        const left = cx - totalW / 2;
        const top = cy - totalH / 2;
        rows.forEach((row, ry) => {
            for (let rx = 0; rx < row.length; rx++) {
                if (row[rx] !== '1') continue;
                for (let oy = 0; oy < size; oy++) {
                    for (let ox = 0; ox < size; ox++) {
                        px(left + rx * size + ox, top + ry * size + oy, r, g, b, a);
                    }
                }
            }
        });
    };
    return { rgba, width, height, scale, px, disc, ring, line, digit };
}

/** Vẽ bàn 300x120 (nhân scale để nét không bị nhoè khi phóng to). */
function renderBoard(targets) {
    const scale = 2;
    const width = BOARD_WIDTH * scale;
    const height = BOARD_HEIGHT * scale;
    const c = makeCanvas(width, height, scale);
    const S = scale;

    // Nền tối mờ để hoà với theme, vẫn đủ tương phản cho vòng xanh.
    c.px(0, 0, 0, 0, 0, 0);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) c.px(x, y, 8, 13, 18, 220);
    }

    // Lưới mờ.
    for (let i = 1; i < 6; i++) {
        const x = (width * i) / 6;
        c.line(x, 0, x, height, 255, 255, 255, 18);
    }
    for (let i = 1; i < 3; i++) {
        const y = (height * i) / 3;
        c.line(0, y, width, y, 255, 255, 255, 18);
    }

    // Nhiễu nhẹ: chấm trắng rải rác, không ảnh hưởng người nhìn.
    for (let i = 0; i < 90; i++) {
        c.px(crypto.randomInt(width), crypto.randomInt(height), 255, 255, 255, 10 + crypto.randomInt(14));
    }

    // Vòng giả mờ (cùng màu nhưng alpha thấp, không số) để phá threshold pixel đơn giản.
    const decoys = 4;
    let guard = 0;
    let placed = 0;
    while (placed < decoys && guard++ < 80) {
        const x = crypto.randomInt(16, width - 16);
        const y = crypto.randomInt(12, height - 12);
        const logicalX = x / S;
        const logicalY = y / S;
        if (targets.some(t => Math.hypot(t.x - logicalX, t.y - logicalY) < 42)) continue;
        c.ring(x, y, crypto.randomInt(5, 8) * S, 1.5 * S, 57, 245, 138, 38);
        c.disc(x, y, 1.5 * S, 57, 245, 138, 30);
        placed++;
    }

    // 3 mục tiêu thật: vòng sáng + số thứ tự.
    targets.forEach((target, index) => {
        const x = target.x * S;
        const y = target.y * S;
        c.disc(x, y, 11 * S, 57, 245, 138, 40);
        c.ring(x, y, 11 * S, 2 * S, 57, 245, 138, 255);
        c.disc(x, y, 1.8 * S, 57, 245, 138, 255);
        c.digit(x, y, index + 1, 3 * S / 2, 3, 17, 10, 235);
    });

    return encodePng(width, height, c.rgba);
}

function challengeImage(targets) {
    return 'data:image/png;base64,' + renderBoard(targets).toString('base64');
}

// ==================== SINH / XÁC MINH ====================

/** Tạo challenge mới; chỉ trả token + ảnh, tuyệt đối không trả toạ độ mục tiêu. */
async function createChallenge(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const purpose = opts.purpose == null ? 'login' : String(opts.purpose);
    const ip = opts.ip == null ? '' : String(opts.ip);
    const deviceId = opts.deviceId == null ? '' : String(opts.deviceId);
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    // 'drag' = kéo mảnh vào lỗ (1 mục tiêu); 'trace' = nối 3 điểm như cũ.
    const mode = opts.mode === 'drag' ? 'drag' : 'trace';
    const targets = mode === 'drag' ? makeTargets().slice(0, 1) : makeTargets();
    const record = {
        purpose,
        ipHash: sha256(ip),
        deviceHash: sha256(deviceId),
        targets,
        mode,
        createdAt: now,
        expiresAt: now + TTL_MS,
        used: false,
    };
    await db.setKv(KV_PREFIX + sha256(token), JSON.stringify(record));
    return {
        token,
        expiresAt: record.expiresAt,
        image: challengeImage(targets),
        width: BOARD_WIDTH,
        height: BOARD_HEIGHT,
        mode: record.mode,
    };
}

function fail(reason) {
    return { ok: false, reason: reason || 'Captcha không hợp lệ' };
}

/** Kiểm tra hình dạng đường vẽ + khớp đủ 3 mục tiêu theo thứ tự, mỗi mục tiêu đúng 1 lần. */
function traceReason(trace, targets) {
    if (!Array.isArray(trace) || trace.length > 300) return 'Dữ liệu đường vẽ không hợp lệ';
    const points = [];
    for (const item of trace) {
        if (!item || typeof item !== 'object') return 'Dữ liệu đường vẽ không hợp lệ';
        const x = Number(item.x);
        const y = Number(item.y);
        const t = Number(item.t);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(t)) return 'Dữ liệu đường vẽ không hợp lệ';
        if (x < 0 || x > BOARD_WIDTH || y < 0 || y > BOARD_HEIGHT) return 'Dữ liệu đường vẽ không hợp lệ';
        points.push({ x, y, t });
    }
    if (points.length < MIN_TRACE_POINTS) return 'Đường vẽ quá ngắn';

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
    if (duration < 400 || duration > 20000) return 'Thời gian vẽ không hợp lệ';
    if (xs.size < 6 || ys.size < 4) return 'Đường vẽ không đa dạng';

    let total = 0;
    let directionChanges = 0;
    let previousSign = 0;
    const stepLengths = [];
    for (let i = 1; i < points.length; i++) {
        const dx = points[i].x - points[i - 1].x;
        const dy = points[i].y - points[i - 1].y;
        const step = Math.hypot(dx, dy);
        const elapsed = points[i].t - points[i - 1].t;
        if (!(elapsed > 0) || elapsed > 5000) return 'Thời gian giữa các điểm không hợp lệ';
        if (step > MAX_STEP) return 'Đường vẽ có đoạn nhảy quá lớn';
        if (step > 0) stepLengths.push(step);
        total += step;
        const sign = dy > 0 ? 1 : dy < 0 ? -1 : 0;
        if (sign !== 0) {
            if (previousSign !== 0 && sign !== previousSign) directionChanges++;
            previousSign = sign;
        }
    }
    if (total < MIN_TRACE_LENGTH) return 'Đường vẽ quá ngắn';
    const averageStep = total / (points.length - 1);
    if (averageStep < 2 || averageStep > 120) return 'Tốc độ vẽ bất thường';
    // Tay người luôn có rung/không đều; bot kéo thẳng đều rất dễ nhận ra.
    if (stepLengths.length > 1) {
        const meanStep = total / stepLengths.length;
        const variance = stepLengths.reduce((sum, step) => sum + (step - meanStep) ** 2, 0) / stepLengths.length;
        const coefficient = meanStep > 0 ? Math.sqrt(variance) / meanStep : 0;
        if (coefficient < 0.1 && directionChanges < 2) return 'Đường vẽ quá đều';
    }

    // Tốc độ tay người luôn tăng/giảm; nét máy thường giữ tốc độ hằng.
    const speeds = [];
    for (let i = 1; i < points.length; i++) {
        const dt = points[i].t - points[i - 1].t;
        if (!(dt > 0)) continue;
        speeds.push(Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y) / dt);
    }
    if (speeds.length > 8) {
        const meanSpeed = speeds.reduce((sum, value) => sum + value, 0) / speeds.length;
        const speedVar = speeds.reduce((sum, value) => sum + (value - meanSpeed) ** 2, 0) / speeds.length;
        const speedCv = meanSpeed > 0 ? Math.sqrt(speedVar) / meanSpeed : 0;
        if (speedCv < 0.12) return 'Tốc độ vẽ quá đều';

        // Tốc độ phải đổi liên tục (gia tốc của tay), không hằng trong từng đoạn thẳng.
        let changed = 0;
        for (let i = 1; i < speeds.length; i++) {
            if (Math.abs(speeds[i] - speeds[i - 1]) > meanSpeed * 0.02) changed++;
        }
        if (changed / (speeds.length - 1) < 0.15) return 'Tốc độ vẽ quá đều';
    }

    if (!Array.isArray(targets) || targets.length !== TARGET_COUNT) return 'Captcha không hợp lệ';
    let previousHit = -1;
    for (let ti = 0; ti < targets.length; ti++) {
        const target = targets[ti];
        if (!target) return 'Captcha không hợp lệ';
        const tx = Number(target.x);
        const ty = Number(target.y);
        if (!Number.isFinite(tx) || !Number.isFinite(ty)) return 'Captcha không hợp lệ';

        // Chỉ tìm trong các điểm SAU lần khớp trước → mỗi mục tiêu khớp đúng 1 lần,
        // chỉ số tăng dần, không thể quay lại dùng lại một đoạn.
        let hit = -1;
        let minDistance = Infinity;
        let nearby = 0;
        for (let i = previousHit + 1; i < points.length; i++) {
            const distance = Math.hypot(points[i].x - tx, points[i].y - ty);
            if (distance < minDistance) minDistance = distance;
            if (distance <= HIT_RADIUS + 6) nearby++;
            if (distance <= HIT_RADIUS && hit < 0) hit = i;
        }
        if (hit < 0 || minDistance > HIT_RADIUS) {
            // Nếu mục tiêu này từng được chạm trước đó thì đây là đi sai thứ tự, không phải bỏ sót.
            const hitEarlier = points.some(p => Math.hypot(p.x - tx, p.y - ty) <= HIT_RADIUS);
            if (hitEarlier && previousHit >= 0) return 'Thứ tự điểm mục tiêu không đúng';
            return ti === 0 ? 'Chưa đi qua điểm mục tiêu nào' : `Chưa đi qua điểm mục tiêu ${ti + 1}`;
        }
        // Đường vẽ phải thực sự đi vào vùng tâm, không chỉ lướt qua mép.
        if (nearby < 2 && minDistance > HIT_RADIUS / 2) {
            return `Đường vẽ không đi vào tâm điểm mục tiêu ${ti + 1}`;
        }

        // Phải chậm lại/ở lại quanh tâm một chút như tay người, không lướt 1 điểm rồi bỏ.
        let dwell = 0;
        for (let i = previousHit + 1; i < points.length; i++) {
            if (Math.hypot(points[i].x - tx, points[i].y - ty) > HIT_RADIUS + 8) continue;
            if (i > previousHit + 1) dwell += Math.max(0, points[i].t - points[i - 1].t);
            if (dwell >= 16) break;
        }
        if (dwell < 16) return `Đường vẽ lướt quá nhanh qua điểm mục tiêu ${ti + 1}`;
        previousHit = hit;
    }
    return null;
}

/**
 * Mode 'drag': kiểm tra đường kéo cơ bản và điểm thả (điểm cuối) có trúng lỗ không.
 * Toạ độ lỗ chỉ nằm ở server; client chỉ gửi trail.
 */
function dragReason(trace, targets) {
    if (!Array.isArray(trace) || trace.length < MIN_TRACE_POINTS || trace.length > 300) return 'Dữ liệu đường kéo không hợp lệ';
    const points = [];
    for (const item of trace) {
        if (!item || typeof item !== 'object') return 'Dữ liệu đường kéo không hợp lệ';
        const x = Number(item.x);
        const y = Number(item.y);
        const t = Number(item.t);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(t)) return 'Dữ liệu đường kéo không hợp lệ';
        if (x < 0 || x > BOARD_WIDTH || y < 0 || y > BOARD_HEIGHT) return 'Dữ liệu đường kéo không hợp lệ';
        points.push({ x, y, t });
    }

    const duration = points[points.length - 1].t - points[0].t;
    if (duration < 250 || duration > 20000) return 'Thời gian kéo không hợp lệ';

    let total = 0;
    for (let i = 1; i < points.length; i++) {
        const dt = points[i].t - points[i - 1].t;
        if (!(dt > 0) || dt > 5000) return 'Thời gian giữa các điểm không hợp lệ';
        const step = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
        if (step > MAX_STEP) return 'Đường kéo có đoạn nhảy quá lớn';
        total += step;
    }
    if (total < 80) return 'Đường kéo quá ngắn';

    const target = Array.isArray(targets) ? targets[0] : null;
    if (!target) return 'Captcha không hợp lệ';
    const last = points[points.length - 1];
    if (Math.hypot(last.x - Number(target.x), last.y - Number(target.y)) > DRAG_TOLERANCE) {
        return 'Thả không đúng vị trí lỗ';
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
        if (record.deviceHash !== sha256(deviceId)) return fail('Sai thiết bị captcha');
        const expiresAt = Number(record.expiresAt);
        if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return fail('Mã captcha đã hết hạn');

        // Token chỉ dùng 1 lần: đánh dấu ngay khi bắt đầu xác minh để không thể thử nhiều đường
        // vẽ trên cùng một challenge (kể cả khi đường vẽ sai).
        record.used = true;
        await db.setKv(key, JSON.stringify(record));

        const invalidTrace = record.mode === 'drag'
            ? dragReason(opts.trace, record.targets)
            : traceReason(opts.trace, record.targets);
        if (invalidTrace) return fail(invalidTrace);
        return { ok: true };
    } catch (e) {
        return fail('Lỗi xác minh captcha');
    }
}

module.exports = {
    KV_PREFIX,
    TTL_MS,
    BOARD_WIDTH,
    BOARD_HEIGHT,
    TARGET_COUNT,
    HIT_RADIUS,
    createChallenge,
    verifyChallenge,
    // Dùng cho test nội bộ, không trả ra API.
    _traceReason: traceReason,
    _dragReason: dragReason,
    _renderBoard: renderBoard,
};
