# Developer API

API cho user gọi bằng chính danh tính của mình qua **token**, không cần cookie phiên.

## 1. Tạo token

Web → **Hồ sơ → Developer API**:

- Đặt tên token.
- Nhập **IP được phép** (mỗi dòng 1 IP hoặc CIDR IPv4, ví dụ `1.2.3.4`, `203.0.113.0/24`).
  Để trống = cho phép **mọi IP** (`0.0.0.0/0`).
- Token chỉ hiện **một lần** khi tạo; server chỉ lưu hash. Mất token thì tạo token mới.
- Thu hồi token ngay trong mục đó.

Token gọi API với **đúng quyền của user sở hữu** (kể cả admin nếu user là admin).

## 2. Gửi request

```bash
curl -H "Authorization: Bearer asynctas_xxx" https://your-domain/api/me
# hoặc
curl -H "x-api-key: asynctas_xxx" https://your-domain/api/me
```

- Giới hạn: **120 request/phút/token**.
- IP kiểm tra là IP public phía server thấy (đúng khi bạn ở sau NAT).
- **Không dùng được** cho `POST /api/device/buycloud` (mua device/cloud). Mua account vẫn được.

Lỗi trả JSON `{ "error": "..." }` với HTTP 4xx/5xx.

## 3. Endpoint chính

| Method | Path | Ghi chú |
|---|---|---|
| GET | `/api/me` | Thông tin user, số dư, cấu hình |
| GET | `/api/version` | Phiên bản app |
| GET | `/api/background` | Ảnh nền |
| GET | `/api/notification` | Thông báo hệ thống + thông báo riêng |
| POST | `/api/profile/username` | Đổi username |
| POST | `/api/profile/password` | Đổi mật khẩu |
| POST | `/api/profile/theme` | Đổi giao diện |
| POST | `/api/profile/token` | Reset token liên kết Discord |
| GET | `/api/2fa/status` / POST `/api/2fa/setup` / GET `/api/2fa/code` / POST `/api/2fa/enable` / POST `/api/2fa/disable` | 2FA |
| GET | `/api/shop` | Danh sách sản phẩm shop |
| POST | `/api/shop/buy` | Mua hàng `{ itemId, quantity }` |
| GET | `/api/purchases` | Lịch sử mua (gồm đơn marketplace) |
| GET | `/api/shop/order/:orderId` | Trạng thái đơn shop API |
| POST | `/api/giftcode` | Nhập giftcode `{ code }` |
| GET | `/api/tasks` | Nhiệm vụ + tiến độ hôm nay |
| POST | `/api/tasks/link` | Gửi link đã vượt |
| GET | `/api/tasks/link-history` | Lịch sử vượt link |
| POST | `/api/tasks/gmail` | Gửi Gmail `{ account }` |
| GET | `/api/leaderboard/:type` | `coins`, `acoin`, `links`, `links/week`, `links/all`, `gmail`, `topup` |
| POST | `/api/transfers` | Chuyển xu `{ to, amount }` |
| GET | `/api/transfers` | Lịch sử chuyển xu |
| POST | `/api/daily/claim` | Nhận quà ngày |
| POST | `/api/device/vmos-free` | Nhận VMOS free (cần đủ điều kiện) |
| POST | `/api/device/reg` | Mua account VMOS `{ service: "vmos" }` |
| POST | `/api/device/meows` | Mua account `{ provider }` (`UG`, `VS`) |
| POST | `/api/device/vsphone/getss` | Tạo link VSPhone `{ inputData }` |
| GET | `/api/status/cloud` | Trạng thái cloud (VMOS/VSPhone/UGPhone) |
| GET | `/api/topup/config` | Cấu hình nạp coin |
| POST | `/api/topup/cards` | Gửi thẻ cào |
| POST | `/api/topup/bank/request` | Tạo mã nạp ngân hàng |
| GET | `/api/topup/bank/status` | Trạng thái mã nạp |
| GET | `/api/topup/history` | Lịch sử nạp |
| GET/POST | `/api/devapi/tokens` | Danh sách / tạo token |
| DELETE | `/api/devapi/tokens/:id` | Thu hồi token |

Các route `/api/admin/*` dùng được nếu user của token là admin.

## 4. Ví dụ

```bash
TOKEN=asynctas_xxx
BASE=https://your-domain

curl -H "Authorization: Bearer $TOKEN" "$BASE/api/me"

curl -X POST "$BASE/api/giftcode" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"code":"GIFT-ABC123"}'

curl -X POST "$BASE/api/shop/buy" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"itemId":"<id>","quantity":1}'
```

## 5. Lưu ý

- Token là quyền truy cập đầy đủ của user: đừng dán vào code public hay log.
- IP whitelist nên dùng cho tool chạy trên server có IP cố định.
- Các route webhook nạp coin (`/api/topup/webhook`, `/api/topup/callback`) dành cho nhà cung cấp, không dùng bằng token user.
