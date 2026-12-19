/**
 * Role quản lý cho admin dashboard.
 *
 * Lưu trong KV `admin_roles` dạng map:
 *   { "<id>": { "roles": ["seller_manager"], "name": "...", "updatedAt": "ISO" } }
 * `<id>` là Discord ID nếu có, fallback web user id.
 * Admin thật (isDiscordAdmin) luôn có mọi role; module này chỉ xử lý phần
 * chuẩn hoá + đọc/ghi KV, không biết gì về admin thật.
 */
const db = require('./database');

const KV_KEY = 'admin_roles';

/**
 * Registry role: thêm role mới chỉ cần thêm 1 entry ở đây rồi enforce quyền
 * tương ứng ở route/lệnh. `permissions` dùng cho Manager Dashboard lọc tab/mục.
 */
const ROLE_REGISTRY = Object.freeze({
    seller_manager: Object.freeze({ label: 'Quản lý seller', permissions: Object.freeze(['seller']) }),
    giftcode_manager: Object.freeze({ label: 'Quản lý giftcode', permissions: Object.freeze(['giftcode']) }),
    appeal_manager: Object.freeze({ label: 'Quản lý kháng nghị', permissions: Object.freeze(['appeal']) }),
    topup_manager: Object.freeze({ label: 'Quản lý nạp coin', permissions: Object.freeze(['topup']) }),
});
const VALID_ROLES = Object.freeze(Object.keys(ROLE_REGISTRY));

/** Lọc role hợp lệ, bỏ trùng, giữ thứ tự chuẩn của registry. */
function normalizeRoles(input) {
    const list = Array.isArray(input)
        ? input
        : String(input == null ? '' : input).split(/[\s,;|]+/);
    const wanted = new Set(list.map(role => String(role || '').trim()).filter(Boolean));
    return VALID_ROLES.filter(role => wanted.has(role));
}

/**
 * Bật/tắt 1 role trong danh sách (dùng cho thẻ toggle UI và test).
 * `on` bỏ trống = đảo trạng thái; role lạ bị bỏ qua.
 */
function toggleRole(roles, role, on) {
    const current = new Set(normalizeRoles(roles));
    const name = String(role || '').trim();
    if (!VALID_ROLES.includes(name)) return VALID_ROLES.filter(r => current.has(r));
    const enable = on === undefined ? !current.has(name) : !!on;
    if (enable) current.add(name); else current.delete(name);
    return VALID_ROLES.filter(r => current.has(r));
}

/** Hợp quyền của nhiều role (dùng để lọc UI Manager Dashboard). */
function permissionsFor(roles) {
    const out = new Set();
    for (const role of normalizeRoles(roles)) {
        for (const permission of ROLE_REGISTRY[role].permissions) out.add(permission);
    }
    return [...out];
}

/** ID định danh của web user: Discord ID nếu đã liên kết, ngược lại web user id. */
function identityId(webUser) {
    if (!webUser) return '';
    return webUser.discord_id ? String(webUser.discord_id) : String(webUser.id || '');
}

function parseRoleMap(raw) {
    if (!raw) return {};
    try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (e) {
        return {};
    }
}

/** Chuẩn hoá 1 entry; entry không còn role hợp lệ thì coi như không tồn tại. */
function entryFor(map, id) {
    const entry = map[String(id)];
    if (!entry || typeof entry !== 'object') return null;
    const roles = normalizeRoles(entry.roles);
    if (!roles.length) return null;
    return {
        id: String(id),
        roles,
        name: String(entry.name || ''),
        updatedAt: String(entry.updatedAt || ''),
    };
}

// Khoá trong process cho read-modify-write của KV admin_roles.
// GIỚI HẠN: multi-instance cần khoá DB.
let roleLock = Promise.resolve();
function withRoleLock(fn) {
    const run = roleLock.then(fn, fn);
    roleLock = run.catch(() => {});
    return run;
}

function listFromMap(map) {
    return Object.keys(map)
        .map(id => entryFor(map, id))
        .filter(Boolean)
        .sort((a, b) => a.id.localeCompare(b.id));
}

async function readRoleMap() {
    return parseRoleMap(await db.getKv(KV_KEY));
}

async function writeRoleMap(map) {
    await db.setKv(KV_KEY, JSON.stringify(map));
    return listFromMap(map);
}

async function listRoles() {
    return listFromMap(await readRoleMap());
}

/** Gán roles cho 1 id; roles rỗng thì xoá entry. */
async function setRoles(id, roles, name = '') {
    const key = String(id || '').trim();
    if (!key) throw new Error('Thiếu ID Discord hoặc web user id.');
    const normalized = normalizeRoles(roles);
    return await withRoleLock(async () => {
        const map = await readRoleMap();
        if (!normalized.length) {
            delete map[key];
            await writeRoleMap(map);
            return null;
        }
        map[key] = {
            roles: normalized,
            name: String(name || (map[key] && map[key].name) || '').slice(0, 80),
            updatedAt: new Date().toISOString(),
        };
        await writeRoleMap(map);
        return entryFor(map, key);
    });
}

async function removeRoles(id) {
    const key = String(id || '').trim();
    return await withRoleLock(async () => {
        const map = await readRoleMap();
        const existed = !!map[key];
        delete map[key];
        if (existed) await writeRoleMap(map);
        return existed;
    });
}

/**
 * Kiểm tra role đã gán cho đúng danh tính của web user (KHÔNG xét admin thật).
 * Role gắn với id tại thời điểm gán nên không tự chuyển sang tài khoản khác.
 */
async function hasRole(webUser, role) {
    if (!webUser || !VALID_ROLES.includes(String(role))) return false;
    const id = identityId(webUser);
    if (!id) return false;
    const entry = entryFor(await readRoleMap(), id);
    return !!(entry && entry.roles.includes(String(role)));
}

module.exports = {
    KV_KEY,
    ROLE_REGISTRY,
    VALID_ROLES,
    normalizeRoles,
    toggleRole,
    permissionsFor,
    identityId,
    parseRoleMap,
    listRoles,
    setRoles,
    removeRoles,
    hasRole,
};
