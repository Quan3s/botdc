#!/usr/bin/env node
/**
 * Rà tĩnh các slash command trong server.js:
 * - tên lệnh/option lowercase, không dấu, không trùng
 * - option required phải đứng trước optional (Discord lỗi 50035)
 * - không trùng option trong cùng lệnh
 * Chạy: node scripts/check-commands.js
 */
'use strict';
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'server.js');
const source = fs.readFileSync(file, 'utf8');

const start = source.indexOf('const commands = [');
if (start < 0) {
    console.error('Không tìm thấy "const commands = [" trong server.js');
    process.exit(1);
}
const end = source.indexOf('\n    ];', start);
if (end < 0) {
    console.error('Không tìm thấy cuối mảng commands.');
    process.exit(1);
}
const block = source.slice(start, end);

const NAME_RE = /^[a-z0-9_-]{1,32}$/;
const errors = [];
const list = [];
const seenCommands = new Set();

for (const chunk of block.split('new SlashCommandBuilder()').slice(1)) {
    const names = [...chunk.matchAll(/\.setName\('([^']*)'\)/g)].map(m => m[1]);
    const command = names[0] || '';
    const options = names.slice(1);
    if (!command) { errors.push('Có lệnh không có setName.'); continue; }
    if (!NAME_RE.test(command)) errors.push(`Tên lệnh không hợp lệ: "${command}"`);
    if (seenCommands.has(command)) errors.push(`Trùng tên lệnh: ${command}`);
    seenCommands.add(command);

    const seenOptions = new Set();
    let sawOptional = false;
    for (const option of options) {
        if (!NAME_RE.test(option)) errors.push(`/${command}: tên option không hợp lệ "${option}"`);
        if (seenOptions.has(option)) errors.push(`/${command}: trùng option "${option}"`);
        seenOptions.add(option);

        // Đoạn từ setName của option này tới setName của option kế tiếp.
        const from = chunk.indexOf(`.setName('${option}')`);
        const nextAt = options[options.indexOf(option) + 1];
        const to = nextAt ? chunk.indexOf(`.setName('${nextAt}')`, from + 1) : chunk.length;
        const segment = chunk.slice(from, to > from ? to : chunk.length);
        const required = /\.setRequired\(true\)/.test(segment);
        if (required && sawOptional) errors.push(`/${command}: option bắt buộc "${option}" đứng sau option tuỳ chọn (Discord 50035)`);
        if (!required) sawOptional = true;
    }
    list.push({ command, options: options.map(name => ({ name })) });
}

console.log(`Tổng ${list.length} lệnh:`);
for (const item of list) {
    console.log(`  /${item.command}${item.options.length ? ` (${item.options.map(o => o.name).join(', ')})` : ''}`);
}
if (errors.length) {
    console.error(`\n${errors.length} lỗi:`);
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
}
console.log('\nKhông phát hiện lỗi.');
