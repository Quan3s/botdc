/**
 * Sản phẩm Shop lấy từ API Meows (meows.vn/api/accounts).
 *
 * Luồng mua:
 *   POST /api/buy/<group_id>  -> orderId
 *   lưu orderId + purchase tạm (accounts rỗng)
 *   GET /api/history-order-accounts/<orderId> tới khi có account_info
 *   cập nhật đúng purchase đó bằng mail|pass, không tạo đơn trùng.
 *
 * OrderId luôn được lưu trong KV để client có thể poll lại sau khi tải trang,
 * và `/api/purchases` cũng tự đồng bộ các đơn API còn treo.
 */
'use strict';
const crypto = require('crypto');
const db = require('./database');
const services = require('./services');

const API_BASE = String(process.env.MEOWS_SHOP_API_BASE || 'https://meows.vn').replace(/\/+$/, '');
const ITEM_ID = 'meows_gmail_domain';
const GROUP_ID = 2;
const PRODUCT_ID = '3673';
// subType của API phải giữ nguyên service_name gốc (có emoji).
const SERVICE_NAME = 'Gmail Domain live 1h-2h✔️có hộp thư/box/gmail✔️';
const ITEM_NAME = 'Gmail Domain live 1h-2h (có hộp thư/box)';
// Mô tả hiển thị trong Shop (chỉ là text, không ảnh hưởng luồng mua).
const ITEM_DESCRIPTION = [
    'Tài khoản Google Workspace.',
    'Định dạng: Email|Mật khẩu.',
    'Sau khi thanh toán, hệ thống chờ API trả tài khoản rồi lưu vào Lịch sử đơn hàng.',
].join('\n');
const LEGACY_DESCRIPTIONS = [
    [
        'Hàng tự động lấy từ API Meows.',
        'Tài khoản trả về theo định dạng: Email|Mật khẩu.',
        'Sau khi thanh toán, hệ thống chờ API trả tài khoản rồi lưu vào Lịch sử đơn hàng.',
    ].join('\n'),
];
const PRICE = 300;
const LOGO_URL = 'https://www.gstatic.com/images/branding/product/2x/gmail_2020q4_48dp.png';
const ORDER_PREFIX = 'meows_api_order:';
const STOCK_TTL_MS = 15 * 1000;
const DEFAULT_WAIT_MS = 4 * 1000;
const POLL_MS = 1200;
const UA = 'Mozilla/5.0 (Linux; Android 10; S28 Ultra Build/QP1A.190711.020) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.8103.52 Mobile Safari/537.36';

let stockCache = { at: 0, value: null };
let productInfoCache = { at: 0, value: null };

function isApiItem(item) {
    return !!item && String(item.id) === ITEM_ID;
}

function isApiItemId(id) {
    return String(id || '') === ITEM_ID;
}

function rowsFrom(data) {
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.data)) return data.data;
    if (data && Array.isArray(data.items)) return data.items;
    return [];
}

function findProductRow(rows) {
    return rows.find(row => String(row && (row.api_product_id ?? row.product_id) || '') === PRODUCT_ID)
        || rows.find(row => String(row && row.service_name || '') === SERVICE_NAME)
        || null;
}

function parseCount(value) {
    if (value === 'inf' || value === 'INF' || value === Infinity) return 9999;
    const count = Number(value);
    return Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
}

async function cookieHeader() {
    const raw = await services.getMeowsCookie().catch(() => '');
    return raw ? services.normalizeMeowsCookie(raw) : '';
}

/**
 * Gọi API Meows. `/api/accounts` là public; mua/history dùng đúng cookie admin
 * đã lưu (giống luồng mua UGPhone/VSPhone), thiếu cookie thì báo lỗi ngay.
 */
async function apiRequest(pathname, { method = 'GET', body = null, auth = true, timeout = 30000, includeReader = false } = {}) {
    const headers = {
        Accept: 'application/json',
        Origin: API_BASE,
        Referer: `${API_BASE}/client/cloud-manager`,
        'User-Agent': UA,
    };
    if (body) headers['Content-Type'] = 'application/json';
    if (auth) {
        const cookie = await cookieHeader();
        if (!cookie) throw new Error('Admin chưa lưu cookie Meows (Quản trị → Cookie).');
        headers.Cookie = cookie;
    }

    const result = await services.requestWithFallback(`${API_BASE}${pathname}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeout),
        timeout,
    }, { includeReader, includeWww: true });

    let data = null;
    try { data = JSON.parse(result.raw); } catch (e) { /* giữ raw để báo lỗi */ }
    if (!result.ok) {
        const message = (data && (data.error || data.message || data.msg))
            || `API Meows trả HTTP ${result.status}`;
        throw new Error(String(message));
    }
    if (data && (data.success === false || data.ok === false)) {
        throw new Error(String(data.error || data.message || data.msg || 'API Meows báo lỗi'));
    }
    if (!data) throw new Error('API Meows trả về dữ liệu không hợp lệ.');
    return data;
}

async function getProductInfo(force = false) {
    if (!force && productInfoCache.value && Date.now() - productInfoCache.at < STOCK_TTL_MS) {
        return productInfoCache.value;
    }
    const data = await apiRequest('/api/accounts', { auth: false, includeReader: true, timeout: 12000 });
    const row = findProductRow(rowsFrom(data));
    if (!row) throw new Error('Không tìm thấy sản phẩm Gmail trên API Meows.');
    const info = {
        row,
        stock: parseCount(row.count),
        name: String(row.service_name || SERVICE_NAME),
        note: String(row.note || ''),
        groupId: Number(row.group_id) || GROUP_ID,
        productId: String(row.api_product_id ?? row.product_id ?? PRODUCT_ID),
    };
    productInfoCache = { at: Date.now(), value: info };
    stockCache = { at: Date.now(), value: info.stock };
    return info;
}

async function getStock(force = false) {
    if (!force && stockCache.value != null && Date.now() - stockCache.at < STOCK_TTL_MS) {
        return stockCache.value;
    }
    const info = await getProductInfo(true);
    return info.stock;
}

/** Đổi mô tả cũ sang mô tả mới; giữ nguyên nếu admin đã sửa thành text khác. */
async function syncDescription(item) {
    if (!isApiItem(item)) return item;
    const current = String(item.description || '').trim();
    if (current && !LEGACY_DESCRIPTIONS.includes(current)) return item;
    const updated = await db.updateShopItem(ITEM_ID, { description: ITEM_DESCRIPTION }).catch(() => null);
    return { ...item, ...(updated || {}), description: ITEM_DESCRIPTION };
}

/** Đọc tồn kho mới nhất rồi trả về bản copy item để trang shop hiển thị đúng. */
async function withLiveStock(item, { force = false } = {}) {
    if (!isApiItem(item)) return item;
    item = await syncDescription(item);
    try {
        const info = await getProductInfo(force);
        await db.updateShopItem(ITEM_ID, { stock: info.stock }).catch(() => null);
        return { ...item, stock: info.stock, api: true };
    } catch (e) {
        return { ...item, api: true, stockError: e.message };
    }
}

/** Tạo item hệ thống nếu chưa có; không ghi đè giá/tên admin đã sửa. */
async function ensureItem() {
    let item = await db.getShopItem(ITEM_ID).catch(() => null);
    if (item) return syncDescription(item);

    const description = ITEM_DESCRIPTION;

    const record = {
        id: ITEM_ID,
        name: ITEM_NAME,
        description,
        price: PRICE,
        logo_url: LOGO_URL,
        category: 'shop',
        stock: 0,
        active: true,
        created_by: 'system',
    };
    try {
        item = await db.createShopItem(record);
    } catch (e) {
        item = await db.getShopItem(ITEM_ID).catch(() => null);
    }
    return item || record;
}

/** Ghi tồn kho mới vào DB để trang admin cũng thấy (best-effort). */
async function syncStock(stock) {
    return db.updateShopItem(ITEM_ID, { stock: parseCount(stock) }).catch(() => null);
}

function orderKey(orderId) {
    return `${ORDER_PREFIX}${orderId}`;
}

async function saveOrder(record) {
    await db.setKv(orderKey(record.orderId), JSON.stringify(record));
    return record;
}

async function getOrder(orderId) {
    const raw = await db.getKv(orderKey(orderId));
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
}

async function placeBuy(quantity, serviceName) {
    const data = await apiRequest(`/api/buy/${GROUP_ID}`, {
        method: 'POST',
        body: { quantity, subType: String(serviceName || SERVICE_NAME) },
        timeout: 60000,
    });
    const orderId = String((data && (data.orderId || data.order_id || data.id)) || '').trim();
    if (!orderId) throw new Error('API Meows không trả orderId.');
    return { orderId, data };
}

function accountsFromBuy(data) {
    const rows = rowsFrom(data);
    const accounts = rows
        .map(row => String(row && (row.account_info || row.account) || '').trim())
        .filter(Boolean);
    const single = data && (data.account_info || data.account);
    if (!accounts.length && single) accounts.push(String(single).trim());
    return accounts;
}

async function fetchHistory(orderId) {
    const data = await apiRequest(`/api/history-order-accounts/${encodeURIComponent(orderId)}`, {
        timeout: 30000,
        includeReader: true,
    });
    const rows = rowsFrom(data);
    const accounts = rows
        .map(row => String(row && (row.account_info || row.account) || '').trim())
        .filter(Boolean);
    return { rows, accounts, data };
}

async function waitForHistory(orderId, expected, { timeoutMs = DEFAULT_WAIT_MS, intervalMs = POLL_MS } = {}) {
    const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
    let last = { rows: [], accounts: [] };
    for (;;) {
        last = await fetchHistory(orderId);
        if (last.accounts.length >= expected) return { ready: true, ...last };
        if (Date.now() >= deadline) break;
        await new Promise(resolve => setTimeout(resolve, Math.max(100, Number(intervalMs) || POLL_MS)));
    }
    return { ready: false, ...last };
}

async function purchaseExists(id) {
    try {
        const rows = await db.getAllPurchases(1000);
        return (rows || []).some(row => String(row.id) === String(id));
    } catch (e) {
        return false;
    }
}

/** Tạo purchase; DB cũ chưa có cột api_order_id vẫn lưu được đơn. */
async function createPurchaseSafe(record) {
    try {
        return await db.createPurchase(record);
    } catch (e) {
        const { api_order_id, ...legacy } = record;
        return db.createPurchase(legacy);
    }
}

/** Cập nhật purchase; nếu DB cũ chưa có cột api_order_id thì chỉ cập nhật accounts. */
async function updatePurchaseSafe(id, patch) {
    if (typeof db.updatePurchase !== 'function') return null;
    try {
        return await db.updatePurchase(id, patch);
    } catch (e) {
        if (patch && patch.accounts !== undefined) {
            try { return await db.updatePurchase(id, { accounts: patch.accounts }); } catch (e2) { /* ignore */ }
        }
        return null;
    }
}

/** Tạo purchase đúng 1 lần rồi đánh dấu order hoàn tất. */
async function finalizeOrder(record, accounts, rows) {
    if (record.status === 'done') return record;
    if (!Array.isArray(accounts) || !accounts.length) return record;

    const accountsText = accounts.join('\n');
    const updated = await updatePurchaseSafe(record.purchaseId, {
        accounts: accountsText,
        api_order_id: record.orderId,
    });
    if (!updated && !(await purchaseExists(record.purchaseId))) {
        const purchase = {
            id: record.purchaseId,
            web_user_id: record.userId,
            item_id: record.itemId,
            item_name: record.itemName,
            quantity: record.quantity,
            unit_price: record.unitPrice,
            total_price: record.totalPrice,
            accounts: accountsText,
            api_order_id: record.orderId,
        };
        try {
            await createPurchaseSafe(purchase);
        } catch (e) {
            if (!(await purchaseExists(record.purchaseId))) throw e;
        }
    }

    record.status = 'done';
    record.accounts = accounts;
    record.rows = Array.isArray(rows) ? rows : [];
    record.updatedAt = new Date().toISOString();
    record.lastError = null;
    await saveOrder(record).catch(() => {});
    return record;
}

function pendingPurchase(record) {
    return {
        id: record.purchaseId,
        web_user_id: record.userId,
        item_id: record.itemId,
        item_name: record.itemName,
        quantity: record.quantity,
        unit_price: record.unitPrice,
        total_price: record.totalPrice,
        accounts: '',
        api_order_id: record.orderId,
    };
}

/**
 * Mua hàng API. Trả { orderId, pending, accounts, record, error }.
 * Sau khi API mua trả orderId thì KHÔNG ném lỗi nữa (tránh hoàn coin oan),
 * mọi lỗi lấy history chỉ được lưu vào record để client poll tiếp.
 */
async function startPurchase({ item, quantity, user, total, unitPrice, serviceName, timeoutMs, intervalMs } = {}) {
    const qty = Math.max(1, parseInt(quantity, 10) || 1);
    const buy = await placeBuy(qty, serviceName);
    const orderId = buy.orderId;
    const record = {
        purchaseId: crypto.randomUUID(),
        orderId,
        userId: String(user && user.id || ''),
        username: String(user && user.username || ''),
        itemId: String(item && item.id || ITEM_ID),
        itemName: String(item && item.name || ITEM_NAME),
        quantity: qty,
        unitPrice: Math.max(1, Number(unitPrice) || PRICE),
        totalPrice: Math.max(0, Number(total) || 0),
        status: 'pending',
        accounts: [],
        rows: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        lastError: null,
    };

    // Lưu đơn tạm ngay sau khi có orderId: user tải lại trang vẫn đồng bộ được.
    try {
        await createPurchaseSafe(pendingPurchase(record));
    } catch (e) {
        record.createError = e.message;
    }
    await saveOrder(record).catch(() => {});

    try {
        // Một số đơn trả account ngay trong response mua.
        const immediate = accountsFromBuy(buy.data);
        if (immediate.length >= qty) {
            const done = await finalizeOrder(record, immediate, []);
            return { orderId, pending: false, accounts: immediate, record: done };
        }

        const history = await waitForHistory(orderId, qty, { timeoutMs, intervalMs });
        if (history.ready) {
            const done = await finalizeOrder(record, history.accounts, history.rows);
            return { orderId, pending: false, accounts: history.accounts, record: done };
        }
        if (history.accounts.length) {
            record.accounts = history.accounts;
            record.rows = history.rows;
        }
        record.lastError = 'API chưa trả đủ tài khoản.';
        record.updatedAt = new Date().toISOString();
        await saveOrder(record).catch(() => {});
        return { orderId, pending: true, accounts: [], record };
    } catch (e) {
        record.lastError = e.message;
        record.updatedAt = new Date().toISOString();
        await saveOrder(record).catch(() => {});
        return { orderId, pending: true, accounts: [], record, error: e.message };
    }
}

/** Poll 1 lần cho client; tự cập nhật purchase khi history đã trả đủ tài khoản. */
async function refreshOrder(orderId) {
    const record = await getOrder(orderId);
    if (!record) return null;
    if (record.status !== 'pending') return record;
    try {
        const history = await fetchHistory(orderId);
        if (history.accounts.length >= Math.max(1, Number(record.quantity) || 1)) {
            return finalizeOrder(record, history.accounts, history.rows);
        }
        if (history.accounts.length) {
            record.accounts = history.accounts;
            record.rows = history.rows;
        }
        record.lastError = null;
    } catch (e) {
        record.lastError = e.message;
    }
    record.updatedAt = new Date().toISOString();
    await saveOrder(record).catch(() => {});
    return record;
}

/**
 * Đồng bộ 1 purchase API còn treo. Dùng khi user mở Lịch sử đơn hàng
 * (kể cả đã đóng trình duyệt trước khi API kịp trả tài khoản).
 */
async function refreshPurchase(purchase) {
    const orderId = String(purchase && purchase.api_order_id || '').trim();
    if (!orderId || !isApiItemId(purchase.item_id)) return purchase;
    let record = await getOrder(orderId);
    if (!record) {
        record = {
            purchaseId: purchase.id,
            orderId,
            userId: String(purchase.web_user_id || ''),
            username: '',
            itemId: String(purchase.item_id || ITEM_ID),
            itemName: String(purchase.item_name || ITEM_NAME),
            quantity: Math.max(1, Number(purchase.quantity) || 1),
            unitPrice: Number(purchase.unit_price) || PRICE,
            totalPrice: Number(purchase.total_price) || 0,
            status: 'pending',
            accounts: [],
            rows: [],
            createdAt: purchase.created_at || new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            lastError: null,
        };
        await saveOrder(record).catch(() => {});
    }
    await refreshOrder(orderId);
    return purchase;
}

function isApiPurchase(purchase) {
    return !!purchase && isApiItemId(purchase.item_id) && !!String(purchase.api_order_id || '').trim();
}

module.exports = {
    API_BASE,
    ITEM_ID,
    GROUP_ID,
    PRODUCT_ID,
    SERVICE_NAME,
    ITEM_NAME,
    ITEM_DESCRIPTION,
    PRICE,
    LOGO_URL,
    ORDER_PREFIX,
    isApiItem,
    isApiItemId,
    isApiPurchase,
    getStock,
    getProductInfo,
    withLiveStock,
    ensureItem,
    syncStock,
    startPurchase,
    refreshOrder,
    refreshPurchase,
    getOrder,
    fetchHistory,
    parseCount,
};
