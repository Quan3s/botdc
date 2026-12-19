/**
 * Tách token cuối của dòng lệnh Admin Terminal để gợi ý user.
 * Dùng chung cho browser (window.ASYNCTAS_TERMINAL_TOKEN) và node:test.
 */
(function (global) {
    'use strict';

    // Các lệnh mà token cuối cùng là user / Discord ID.
    const USER_COMMANDS = ['op', 'unop', 'coins', 'ban', 'tban', 'uban', 'seller'];

    /**
     * Trả { command, prefix, token } hoặc null nếu dòng lệnh không cần gợi ý user.
     * - "op 123"         -> { command: 'op', prefix: 'op ', token: '123' }
     * - "op "            -> { command: 'op', prefix: 'op ', token: '' }
     * - "seller trust x" -> { command: 'seller', prefix: 'seller trust ', token: 'x' }
     */
    function parseTerminalTarget(line) {
        const text = String(line == null ? '' : line);
        const match = /^(.*?)(\S*)$/.exec(text);
        if (!match) return null;
        const prefix = match[1];
        const token = match[2];
        const words = prefix.trim().split(/\s+/).filter(Boolean);
        if (!words.length) return null;
        const command = words[0].toLowerCase();
        if (!USER_COMMANDS.includes(command)) return null;
        // /seller chỉ gợi ý user khi là "seller trust".
        if (command === 'seller' && String(words[1] || '').toLowerCase() !== 'trust') return null;
        return { command, prefix, token };
    }

    /** Ghép ID đã chọn vào đúng token cuối, giữ nguyên phần lệnh phía trước. */
    function applyTerminalTarget(line, id) {
        const parsed = parseTerminalTarget(line);
        if (!parsed) return String(line == null ? '' : line);
        return parsed.prefix + String(id == null ? '' : id);
    }

    const api = { USER_COMMANDS, parseTerminalTarget, applyTerminalTarget };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.ASYNCTAS_TERMINAL_TOKEN = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
