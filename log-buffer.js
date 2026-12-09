/**
 * Giữ log gần nhất của tiến trình trong bộ nhớ để xem từ Admin → Discord.
 * Chỉ là buffer tạm (mất khi restart); log gốc vẫn nằm ở Render.
 */
'use strict';

const MAX_LINES = 800;
const lines = [];
const original = { log: console.log, warn: console.warn, error: console.error };

function formatArg(value) {
    if (typeof value === 'string') return value;
    if (value instanceof Error) return value.stack || value.message;
    try { return JSON.stringify(value); } catch (e) { return String(value); }
}

function push(level, args) {
    const stamp = new Date().toISOString();
    const text = args.map(formatArg).join(' ');
    for (const line of String(text).split('\n')) lines.push(`[${stamp}] [${level}] ${line}`);
    if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
}

for (const level of ['log', 'warn', 'error']) {
    console[level] = (...args) => {
        push(level, args);
        original[level].apply(console, args);
    };
}

/** Raw log, mới nhất ở cuối. */
function read(limit = 300) {
    const count = Math.max(1, Number(limit) || 300);
    return lines.slice(-count).join('\n');
}

function clear() {
    lines.length = 0;
}

module.exports = { read, clear, MAX_LINES };
