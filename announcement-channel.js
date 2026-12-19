/**
 * Chọn đúng 1 kênh Discord để gửi thông báo (không gửi mọi kênh, không DM hàng loạt).
 *
 * Thứ tự:
 * 1. ANNOUNCEMENT_CHANNEL_ID (nếu tìm thấy kênh).
 * 2. Kênh text có tên chứa "thông báo"/"thong bao"/"announcement" (bỏ dấu),
 *    ưu tiên kênh có 📢.
 * 3. Không có -> null (caller fallback ANNOUNCEMENT_WEBHOOK_URL hoặc báo lỗi).
 */

/**
 * Bỏ dấu tiếng Việt, lowercase, đổi mọi ký tự phân cách (・, -, _, emoji...)
 * thành khoảng trắng để so tên kênh.
 */
function normalizeName(value) {
    return String(value == null ? '' : value)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D')
        .toLowerCase()
        .replace(/[^a-z0-9\s]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function isAnnouncementName(name) {
    const normalized = normalizeName(name);
    return normalized.includes('thong bao') || normalized.includes('announcement');
}

/**
 * Chọn kênh từ danh sách { id, name }.
 * Kênh có id trong env được ưu tiên; sau đó theo tên, ưu tiên 📢.
 */
function pickAnnouncementChannel(channels, channelId = '') {
    const list = (Array.isArray(channels) ? channels : []).filter(Boolean);
    const wanted = String(channelId || '').trim();
    if (wanted) {
        const byId = list.find(ch => String(ch.id) === wanted);
        if (byId) return byId;
    }
    const candidates = list.filter(ch => isAnnouncementName(ch.name));
    if (!candidates.length) return null;
    return candidates.find(ch => String(ch.name).includes('📢')) || candidates[0];
}

/**
 * Quyết định đích gửi: { channel } | { webhook } | { error }.
 * `canSend` kiểm tra quyền gửi (mặc định coi như được).
 */
function chooseAnnouncementTarget({ channels = [], channelId = '', webhookUrl = '', canSend = () => true } = {}) {
    const channel = pickAnnouncementChannel(channels, channelId);
    if (channel && canSend(channel)) return { channel };
    const webhook = String(webhookUrl || '').trim();
    if (webhook) return { webhook };
    return {
        error: 'Chưa có kênh thông báo: đặt ANNOUNCEMENT_CHANNEL_ID, tạo kênh tên "thông báo" hoặc đặt ANNOUNCEMENT_WEBHOOK_URL.',
    };
}

module.exports = { normalizeName, isAnnouncementName, pickAnnouncementChannel, chooseAnnouncementTarget };
