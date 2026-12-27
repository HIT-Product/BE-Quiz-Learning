<div align="center">

<h1>Quiz Learning · Backend API</h1>

<p>API cho thư viện thẻ, lộ trình học, ôn tập và phòng học trực tuyến.</p>

<p>
  <img src="https://img.shields.io/badge/Node.js-22-278454?style=flat-square" alt="Node.js 22">
  <img src="https://img.shields.io/badge/Express-5-475569?style=flat-square" alt="Express 5">
  <img src="https://img.shields.io/badge/MongoDB-Mongoose-168050?style=flat-square" alt="MongoDB Mongoose">
  <img src="https://img.shields.io/badge/Redis-BullMQ-C13D37?style=flat-square" alt="Redis BullMQ">
</p>

<p>
  <a href="#setup"><strong>Cài đặt</strong></a> &nbsp; · &nbsp;
  <a href="#run"><strong>Khởi chạy</strong></a> &nbsp; · &nbsp;
  <a href="#api"><strong>Tra cứu API</strong></a> &nbsp; · &nbsp;
  <a href="#postman"><strong>Postman</strong></a> &nbsp; · &nbsp;
  <a href="#deploy"><strong>Triển khai</strong></a>
</p>

</div>

- **API** dùng Node.js, Express, MongoDB và Mongoose.
- **Tác vụ nền** dùng Redis và BullMQ. Worker gửi email chạy riêng với API.
- **Phòng học** dùng Socket.IO để đồng bộ sự kiện và LiveKit cho âm thanh, hình ảnh.
- **Xác thực** dùng JWT, cookie HttpOnly, OTP qua email và Google OAuth.

<a name="setup"></a>

## Cài đặt trên máy cá nhân

Dùng Node.js 22 như trong [Dockerfile](Dockerfile), npm, MongoDB và Redis. Nếu đã có mã nguồn, chạy `npm ci` tại thư mục chứa [package.json](package.json). Nếu cần tải mã nguồn, chạy các lệnh sau.

```bash
git clone --branch development https://github.com/HIT-Product/BE-Quiz-Learning.git
cd BE-Quiz-Learning
npm ci
```

Tạo `.env` từ [tệp mẫu](.env.example) nếu chưa có. Trên PowerShell, dùng lệnh sau.

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Trên Bash, dùng `test -f .env || cp .env.example .env`.

Ví dụ dưới đây dùng MongoDB và Redis trên máy cá nhân. Thay các giá trị `replace-with-...` bằng chuỗi ngẫu nhiên riêng biệt và đặt `REDIS_PASSWORD` theo cấu hình Redis thực tế. Giữ lại các biến khác trong tệp mẫu.

<details>
<summary><strong>Cấu hình .env mẫu cho MongoDB và Redis trên máy cá nhân</strong></summary>

```env
# Server
NODE_ENV=development
HOST=localhost
PORT=3000
CLIENT_URL=http://localhost:5173

# Database
MONGO_URI=mongodb://localhost:27017/quiz-learning
MONGO_HOST=mongo
MONGO_PORT=27017
MONGO_DATABASE=hitproduct
MONGO_USERNAME=hitproduct
MONGO_PASSWORD=

# Bcrypt
SALT_ROUNDS=10

# Email
EMAIL_SMTP_USER=
EMAIL_SMTP_PASS=
EMAIL_USER=
EMAIL_PASS=
EMAIL_SMTP_HOST=smtp.titan.email
EMAIL_SMTP_PORT=465
EMAIL_SMTP_SECURE=true

# JWT
JWT_SECRET_LOGIN=replace-with-a-long-random-secret
JWT_SECRET_OTP=replace-with-a-long-random-secret
JWT_SECRET_REFRESH=replace-with-a-long-random-secret
JWT_EXPIRESIN_LOGIN=15m
JWT_EXPIRESIN_OTP=5m
JWT_EXPIRESIN_REFRESH=7d
OTP_PEPPER=replace-with-a-long-random-pepper

# Redis
REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_USERNAME=
REDIS_PASSWORD=

# Cloudinary
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=

# Google OAuth
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_CALLBACK_URL=http://localhost:3000/api/v1/auth/google-callback
```

Lấy ba giá trị Cloudinary trong **Console > Settings > API Keys** rồi điền vào `.env`.
Chỉ dùng `CLOUDINARY_API_SECRET` ở backend và không commit file `.env`. Các tên biến cũ
`CLOUD_NAME`, `API_KEY`, `API_SECRET` vẫn được hỗ trợ để tương thích với cấu hình hiện tại.

Cloudinary client có thể được dùng trong backend qua:

```js
import { cloudinary, isCloudinaryConfigured } from './configs/index.js'
```

Google Cloud Console phải khai báo chính xác `GOOGLE_CALLBACK_URL` trong **Authorized redirect URIs**.

</details>

### Cấu hình theo tính năng

| Tính năng | Cấu hình |
| --- | --- |
| Email OTP | Điền `EMAIL_SMTP_USER` và `EMAIL_SMTP_PASS`, kiểm tra máy chủ SMTP và chạy worker để gửi thư. |
| Redis từ nhà cung cấp | Dùng `REDIS_URL` với địa chỉ đầy đủ bắt đầu bằng `redis://` hoặc `rediss://`. |
| Phòng học | Đặt `LIVEKIT_URL`, `LIVEKIT_API_KEY` và `LIVEKIT_API_SECRET` để cấp token truy cập media. |
| Chống bot | Khi đặt `TURNSTILE_SECRET_KEY`, các yêu cầu đăng ký, đăng nhập và quên mật khẩu cần header `X-Turnstile-Token`. Đặt `TURNSTILE_HOSTNAMES` nếu cần giới hạn tên miền. |
| AI và tra từ | AI mặc định tắt. Xem [hướng dẫn cấu hình AI và từ điển](docs/flashcard-ai.md) trước khi bật `FLASHCARD_AI_ENABLED` hoặc cấu hình nguồn từ điển. |

<a name="run"></a>

## Chạy ở môi trường phát triển

Khởi động MongoDB và Redis trước khi chạy hai tiến trình bên dưới. Đặt `CLIENT_URL` trùng với địa chỉ frontend, kể cả cổng.

Khởi động API:

```bash
npm run dev
```

Mở terminal khác để khởi động email worker:

```bash
npm run dev:worker
```

Với `PORT=3000`, frontend dùng `VITE_API_URL=http://localhost:3000/api/v1`. Đặt cả `VITE_SOCKET_ORIGIN` và `VITE_SOCKET_URL` thành `http://localhost:3000`.

## Kiểm tra sau khi khởi động

| Địa chỉ | Kết quả cần kiểm tra |
| --- | --- |
| [GET /health/live](http://localhost:3000/health/live) | Tiến trình API phản hồi. |
| [GET /health/ready](http://localhost:3000/health/ready) | HTTP 200 khi API sẵn sàng. Nếu nhận HTTP 503, xem `checks.mongo` và `checks.redis`. |
| [Swagger UI](http://localhost:3000/api-docs) | Tra cứu các API đã được mô tả trong Swagger. |

Chạy `npm test` từ thư mục gốc để thực thi các tệp `test/**/*.test.js` bằng Node.js test runner.

<a name="api"></a>

## Tra cứu API

Tất cả endpoint bên dưới sử dụng prefix `/api/v1`. Những endpoint có xác thực Bearer token yêu cầu header `Authorization: Bearer <accessToken>`.

[Swagger](swagger/swagger.json) · [Postman](postman/HIT-Product.collection.json) · [Router](src/routers/client/index.js)

<details>
<summary><strong>Xác thực và quản lý phiên trên frontend</strong></summary>

- Access token nằm trong `data.accessToken` của response.
- Gửi access token bằng header `Authorization: Bearer <accessToken>`.
- Refresh token được lưu trong cookie `HttpOnly`; không lưu refresh token vào localStorage.
- Request cần cookie phải bật `credentials: 'include'` hoặc Axios `withCredentials: true`.
- Khi API trả `401`, gọi refresh token một lần rồi thử lại request cũ.

Response thành công:

```json
{
  "statusCode": 200,
  "message": "Thông báo",
  "data": {}
}
```

Response lỗi:

```json
{
  "statusCode": 400,
  "message": "Nội dung lỗi"
}
```

</details>

<details>
<summary><strong>Tài khoản · Đăng ký, đăng nhập và hồ sơ</strong></summary>

### Auth

1. Gọi `POST /auth/register` để gửi OTP qua email.
2. Nhập mã và gọi `POST /auth/register/verify-otp` để tạo tài khoản, nhận access token và cookie HttpOnly chứa refresh token.
3. Nếu cần mã mới khi yêu cầu đăng ký còn hiệu lực, gọi `POST /auth/register/resend-otp`.

| Phương thức | Đường dẫn | Xác thực | Chức năng |
| --- | --- | --- | --- |
| POST | `/auth/register` | Không | Gửi OTP đăng ký, chưa tạo tài khoản |
| POST | `/auth/register/verify-otp` | Không | Xác thực OTP, tạo tài khoản và đăng nhập |
| POST | `/auth/register/resend-otp` | Không | Gửi lại OTP đăng ký |
| POST | `/auth/login` | Không | Đăng nhập bằng email và mật khẩu |
| GET | `/auth/google` | Không | Bắt đầu Google OAuth |
| GET | `/auth/google-callback` | Google | Callback Google OAuth |
| POST | `/auth/refresh-token` | Refresh cookie | Làm mới access token |
| POST | `/auth/logout` | Refresh cookie | Đăng xuất phiên hiện tại |
| POST | `/auth/logout-all` | Bearer token | Đăng xuất trên mọi thiết bị |
| POST | `/auth/change-password` | Bearer token | Đổi mật khẩu |
| POST | `/auth/forgot-password` | Không | Gửi OTP khôi phục mật khẩu |
| POST | `/auth/forgot-password/resend` | Không | Gửi lại OTP khôi phục mật khẩu |
| POST | `/auth/reset-password` | Không | Đặt lại mật khẩu bằng OTP |

### Users

| Phương thức | Đường dẫn | Xác thực | Chức năng |
| --- | --- | --- | --- |
| GET | `/users/me` | Bearer token | Lấy hồ sơ hiện tại |
| PUT | `/users/me` | Bearer token | Cập nhật hồ sơ hiện tại |
| POST | `/users/me/avatar` | Bearer token | Upload avatar lên Cloudinary (`multipart/form-data`, field `avatar`, tối đa 5 MB) |
| DELETE | `/users/me/avatar` | Bearer token | Xóa avatar khỏi Cloudinary |

Upload avatar chấp nhận một file JPEG, PNG, WebP hoặc GIF. Backend giữ file trong memory,
upload thẳng lên Cloudinary và cập nhật `avatarUrl` của user; không tạo file tạm trên server.
Upload lại sẽ ghi đè avatar cũ của cùng user.

```bash
curl -X POST "http://localhost:3000/api/v1/users/me/avatar" \
  -H "Authorization: Bearer <accessToken>" \
  -F "avatar=@/path/to/avatar.png"
```

Xóa avatar:

```bash
curl -X DELETE "http://localhost:3000/api/v1/users/me/avatar" \
  -H "Authorization: Bearer <accessToken>"
```

Các lỗi upload thường gặp: `400` khi thiếu/sai loại file, `401` khi token không hợp lệ,
`413` khi file vượt 5 MB và `503` khi backend chưa được cấu hình Cloudinary.

</details>

<details>
<summary><strong>Thư viện · Thư mục, bộ thẻ, flashcard và AI</strong></summary>

### Folders

| Phương thức | Đường dẫn | Xác thực | Chức năng |
| --- | --- | --- | --- |
| GET | `/folders` | Bearer token | Liệt kê thư mục của tôi |
| POST | `/folders` | Bearer token | Tạo thư mục |
| GET | `/folders/:id` | Bearer token | Chi tiết thư mục |
| PUT | `/folders/:id` | Bearer token | Đổi tên thư mục |
| DELETE | `/folders/:id` | Bearer token | Xóa thư mục |

### Decks

| Phương thức | Đường dẫn | Xác thực | Chức năng |
| --- | --- | --- | --- |
| GET | `/decks` | Bearer token | Deck của tôi (lọc theo `?folderId=`) |
| GET | `/decks/public` | Bearer token | Deck công khai |
| GET | `/decks/public/:id` | Bearer token | Chi tiết deck công khai kèm tác giả và danh sách thẻ |
| POST | `/decks` | Bearer token | Tạo deck (có thể kèm `folderId`) |
| GET | `/decks/:id` | Bearer token | Chi tiết deck |
| PUT | `/decks/:id` | Bearer token | Cập nhật deck, xếp/chuyển/bỏ folder |
| DELETE | `/decks/:id` | Bearer token | Xóa deck (kéo theo flashcard) |
| POST | `/decks/:id/copy` | Bearer token | Sao chép deck công khai |

### Flashcards

| Phương thức | Đường dẫn | Xác thực | Chức năng |
| --- | --- | --- | --- |
| GET | `/decks/:deckId/cards` | Bearer token | Liệt kê thẻ trong deck |
| POST | `/decks/:deckId/cards` | Bearer token | Thêm thẻ |
| POST | `/decks/:deckId/cards/import/preview` | Bearer token | Xem trước dữ liệu CSV/TSV và xác định cột |
| POST | `/decks/:deckId/cards/import` | Bearer token | Import nhiều thẻ từ CSV/TSV |
| PUT | `/decks/:deckId/cards/reorder` | Bearer token | Sắp xếp lại thứ tự thẻ |
| PUT | `/decks/:deckId/cards/:cardId` | Bearer token | Sửa thẻ |
| DELETE | `/decks/:deckId/cards/:cardId` | Bearer token | Xóa thẻ |

### Tạo thẻ bằng AI và tra từ

Các đường dẫn trong bảng dùng tiền tố `/decks/:deckId/cards` sau `/api/v1` và yêu cầu Bearer token. Kiểm tra khả năng của máy chủ trước khi hiển thị tùy chọn tải tài liệu.

| Phương thức | Đường dẫn | Chức năng |
| --- | --- | --- |
| GET | `/ai-capabilities` | Kiểm tra tính năng AI khả dụng |
| GET | `/dictionary` | Tra từ |
| POST | `/ai-documents` | Đọc tài liệu để chọn nội dung tạo thẻ |
| POST | `/ai-drafts` | Tạo bản nháp |
| GET | `/ai-drafts/:draftId` | Mở lại bản nháp |
| POST | `/ai-drafts/:draftId/regenerate` | Tạo lại nội dung thẻ |
| POST | `/ai-drafts/:draftId/commit` | Lưu thẻ đã chọn vào bộ |

</details>

<details>
<summary><strong>Học tập · Lộ trình, ôn tập đến hạn, Quiz, Study và Learn</strong></summary>

### Lộ trình học và ôn tập đến hạn

Các API sau yêu cầu Bearer token, kể cả khi xem lộ trình công khai.

| Phương thức | Đường dẫn | Chức năng |
| --- | --- | --- |
| GET, POST | `/learning-paths` | Liệt kê hoặc tạo lộ trình cá nhân |
| GET | `/learning-paths/public` | Khám phá lộ trình công khai |
| GET | `/learning-paths/public/:pathId` | Xem chi tiết lộ trình công khai |
| PUT | `/learning-paths/:pathId/bookmark` | Cập nhật trạng thái đánh dấu |
| GET | `/learning-paths/saved` | Xem các lộ trình đã lưu |
| POST | `/learning-paths/ai-drafts` | Tạo bản nháp lộ trình bằng AI |
| GET | `/reviews/due` | Lấy thẻ đến hạn ôn tập của người đang đăng nhập |

Xem [router bản nháp](src/routers/client/learningPathDraft.route.js) để chỉnh sửa đề cương, tạo thẻ theo bước và lưu lộ trình.

### Quiz — Chế độ Kiểm tra

| Phương thức | Đường dẫn | Xác thực | Chức năng |
| --- | --- | --- | --- |
| POST | `/decks/:deckId/quiz` | Bearer token | Sinh đề quiz |
| POST | `/decks/:deckId/quiz/submit` | Bearer token | Nộp bài, chấm điểm và lưu kết quả |

### Study — Chế độ Lật thẻ

| Phương thức | Đường dẫn | Xác thực | Chức năng |
| --- | --- | --- | --- |
| GET | `/decks/:deckId/study` | Bearer token | Lấy thẻ kèm trạng thái (`?filter=all\|new\|learning`) |
| POST | `/decks/:deckId/study/cards/:cardId/review` | Bearer token | Đánh dấu nhớ / chưa nhớ |

### Learn — Chế độ Học thích ứng

| Phương thức | Đường dẫn | Xác thực | Chức năng |
| --- | --- | --- | --- |
| GET | `/decks/:deckId/learn` | Bearer token | Sinh vòng câu hỏi thích ứng |
| POST | `/decks/:deckId/learn/answer` | Bearer token | Chấm câu trả lời, cập nhật tiến độ |
| POST | `/decks/:deckId/learn/session` | Bearer token | Bắt đầu hoặc tiếp tục Learn Session |
| GET | `/decks/:deckId/learn/session` | Bearer token | Lấy câu hỏi và tiến độ phiên hiện tại |
| POST | `/decks/:deckId/learn/session/answer` | Bearer token | Chấm câu hiện tại và phát bước tiếp theo |
| POST | `/decks/:deckId/learn/session/retype` | Bearer token | Gõ lại đáp án đúng sau một câu sai |
| POST | `/decks/:deckId/learn/session/override` | Bearer token | Ghi nhận câu vừa bị chấm sai là đúng |
| POST | `/decks/:deckId/learn/session/reset` | Bearer token | Reset phiên và tùy chọn reset tiến độ card |

Frontend nên dùng trọn bộ Learn Session, không gọi Legacy `GET /learn` sau khi reset Session. Cấu hình mẫu:

```json
{
  "mode": "master",
  "config": {
    "types": ["multiple_choice", "true_false", "written"],
    "answerSide": "front",
    "writtenGradeMode": "moderate",
    "retypeWrongAnswers": true
  }
}
```

- Thứ tự mastery: `multiple_choice` → `true_false` → `written`.
- `answerSide: "front"`: hỏi mặt trước, trả lời mặt sau.
- `answerSide: "back"`: hỏi mặt sau, trả lời mặt trước.
- Khi `retypeWrongAnswers` bật và trả lời sai, response có `retypeRequired: true`; FE gọi `/session/retype` với `flashcardId` và `typedAnswer` trước khi sang câu tiếp theo.
- `/session/override` chỉ dùng ngay sau câu bị chấm sai và trước khi hoàn tất retype.

Reset và bắt đầu lại toàn bộ tiến độ Learn trong deck:

```json
{
  "restart": true,
  "resetProgress": true,
  "mode": "master",
  "config": {
    "types": ["multiple_choice", "true_false", "written"],
    "retypeWrongAnswers": true
  }
}
```

`resetProgress: true` xóa `CardProgress` của user trong deck; dữ liệu này dùng chung với Study và Quiz nên FE phải yêu cầu người dùng xác nhận trước khi reset.

</details>

<details>
<summary><strong>Thống kê · Dashboard và quản trị</strong></summary>

### Dashboard

| Phương thức | Đường dẫn | Xác thực | Chức năng |
| --- | --- | --- | --- |
| GET | `/dashboard` | Bearer token | Lấy tổng quan học tập và chuỗi ngày học của user hiện tại |

Response trả thêm `studyStreak`:

```json
{
  "statusCode": 200,
  "message": "Lấy tổng quan học tập thành công.",
  "data": {
    "studyStreak": {
      "currentDays": 6,
      "longestDays": 18,
      "lastStudyDate": "2026-07-29",
      "timezone": "Asia/Ho_Chi_Minh"
    }
  }
}
```

Một ngày học được ghi nhận sau khi review thẻ, trả lời trong learn session, nộp quiz hoặc phát sinh thời gian học hợp lệ trong phòng học. Nhiều hoạt động trong cùng ngày chỉ tính một ngày. Nếu ngày học gần nhất là hôm qua thì chuỗi hiện tại vẫn được giữ; nếu cũ hơn hôm qua thì `currentDays` bằng `0`.

Xem [các tuyến API của dashboard](src/routers/client/dashboard.route.js). OpenAPI nằm trong [`swagger/swagger.json`](swagger/swagger.json).

### Admin Analytics

| Phương thức | Đường dẫn | Xác thực | Chức năng |
| --- | --- | --- | --- |
| GET | `/admin/analytics?days=30` | Bearer token + role `admin` | KPI, biểu đồ hằng ngày và top deck |

Admin không có endpoint đăng nhập riêng. Admin vẫn là một tài khoản người dùng bình thường,
nhưng có thêm `role: "admin"` trong MongoDB.

#### 1. Tạo và cấp quyền admin

Đăng ký tài khoản bằng luồng OTP thông thường hoặc dùng một tài khoản đã tồn tại, sau đó nâng quyền bằng email:

```bash
npm run admin:promote -- admin@example.com
```

Trong Docker Compose:

```bash
docker compose -f compose.prod.yaml run --rm --no-deps api npm run admin:promote -- admin@example.com
```

Role được kiểm tra trực tiếp từ database trên mỗi request admin, nên không cần đăng xuất
hoặc cấp lại access token sau khi nâng quyền.

#### 2. Đăng nhập admin

Gọi endpoint đăng nhập chung:

```http
POST /api/v1/auth/login
Content-Type: application/json
```

```json
{
  "email": "admin@example.com",
  "password": "mat-khau-cua-admin"
}
```

Lấy access token tại `data.accessToken` trong response.

#### 3. Gọi API thống kê admin

Gửi access token bằng Bearer header:

```http
GET /api/v1/admin/analytics?days=30
Authorization: Bearer <accessToken>
```

Ví dụ cURL:

```bash
curl "http://localhost:3000/api/v1/admin/analytics?days=30" \
  -H "Authorization: Bearer <accessToken>"
```

`days` chỉ nhận `7`, `30` hoặc `90`. User thường gọi endpoint này sẽ nhận `403 Forbidden`;
token thiếu hoặc hết hạn sẽ nhận `401 Unauthorized`.

</details>

<details>
<summary><strong>Cộng đồng · Bạn bè, chặn tài khoản, tin nhắn và bảng tin</strong></summary>

### Friends

| Phương thức | Đường dẫn | Xác thực | Chức năng |
| --- | --- | --- | --- |
| GET | `/friends` | Bearer token | Danh sách bạn bè (phân trang) |
| GET | `/friends/requests` | Bearer token | Danh sách lời mời chờ xử lý (phân trang) |
| GET | `/friends/presence` | Bearer token | Trạng thái trực tuyến của bạn bè |
| POST | `/friends/requests` | Bearer token | Gửi lời mời kết bạn |
| POST | `/friends/requests/:id/accept` | Bearer token | Chấp nhận lời mời |
| POST | `/friends/requests/:id/decline` | Bearer token | Từ chối lời mời |
| DELETE | `/friends/requests/:id` | Bearer token | Hủy lời mời đã gửi |
| DELETE | `/friends/:id` | Bearer token | Hủy kết bạn |

Mỗi người dùng có tối đa 500 bạn bè và 100 lời mời đang chờ. Nếu hai người cùng gửi lời mời cho nhau, hệ thống tự động chấp nhận.

### Blocks

| Phương thức | Đường dẫn | Xác thực | Chức năng |
| --- | --- | --- | --- |
| GET | `/blocks` | Bearer token | Danh sách tài khoản đã chặn (phân trang) |
| POST | `/blocks` | Bearer token | Chặn người dùng và xóa quan hệ bạn bè hoặc lời mời nếu có |
| DELETE | `/blocks/:id` | Bearer token | Bỏ chặn |

Mỗi người dùng có thể chặn tối đa 500 tài khoản.

### Conversations (DM)

| Phương thức | Đường dẫn | Xác thực | Chức năng |
| --- | --- | --- | --- |
| GET | `/conversations` | Bearer token | Danh sách cuộc trò chuyện và số tin chưa đọc |
| POST | `/conversations/messages` | Bearer token | Gửi tin nhắn trực tiếp |
| GET | `/conversations/:id/messages` | Bearer token | Lịch sử tin nhắn, phân trang bằng `?before=<messageId>` |
| POST | `/conversations/:id/read` | Bearer token | Đánh dấu đã đọc |

Hai bên phải là bạn bè và chưa chặn nhau để nhắn tin. Client dùng `clientMessageId` trong `sendMessage` để loại bỏ tin trùng.

### Feed

| Phương thức | Đường dẫn | Xác thực | Chức năng |
| --- | --- | --- | --- |
| GET | `/feed` | Bearer token | Hoạt động gần đây của bạn bè (phân trang, loại trừ người bị chặn) |

</details>

<details>
<summary><strong>Phòng học · Tham gia, làm bài, xếp hạng và báo cáo</strong></summary>

Các thao tác sau yêu cầu Bearer token. Xem [router phòng học](src/routers/client/studyRoom.route.js) để tra cứu thêm các thao tác duyệt yêu cầu tham gia và kết thúc bài kiểm tra.

| Phương thức | Đường dẫn | Chức năng |
| --- | --- | --- |
| GET, POST | `/study-rooms` | Liệt kê hoặc tạo phòng |
| POST | `/study-rooms/join` | Yêu cầu tham gia phòng |
| GET | `/study-rooms/:id/messages` | Xem tin nhắn trong phòng |
| POST | `/study-rooms/:id/media-token` | Lấy token LiveKit |
| GET, POST | `/study-rooms/:id/quiz` | Xem hoặc tạo bài kiểm tra |
| POST | `/study-rooms/:id/quiz/submit` | Nộp bài |
| GET | `/study-rooms/:id/leaderboard` | Xem bảng xếp hạng |
| POST | `/reports` | Gửi báo cáo vi phạm |

</details>

## Ví dụ gọi API

Ví dụ đăng nhập dưới đây dùng môi trường chưa bật Turnstile. Khi bật, thêm `X-Turnstile-Token` vào `headers`.

```js
const apiUrl = 'http://localhost:3000/api/v1'

export async function login(email, password) {
  const response = await fetch(`${apiUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ email, password })
  })

  const result = await response.json()

  if (!response.ok) {
    throw new Error(result.message)
  }

  return result.data.accessToken
}
```

<a name="postman"></a>

## Postman

Nhập [collection Quiz Learning](postman/HIT-Product.collection.json) vào Postman.

| Biến | Cách sử dụng |
| --- | --- |
| `baseUrl` | `http://localhost:3000/api/v1` |
| `accessToken` | Tự lưu sau khi xác thực OTP đăng ký hoặc đăng nhập |
| `registerEmail` | Email dùng để đăng ký |
| `registerOtp` | Nhập mã đăng ký nhận qua email trước khi xác thực |
| `otp` | Mã đặt lại mật khẩu nhận qua email |
| `folderId`, `deckId`, `cardId` | Tự lưu sau khi tạo từng đối tượng |

Postman tự lưu refresh token trong cookie jar.

### Thử đăng ký bằng OTP

1. Chạy `Gui OTP Xac Thuc Email Dang Ky`.
2. Lấy mã trong email và điền vào `registerOtp`.
3. Chạy `Xac Thuc OTP Dang Ky` để tạo tài khoản và lưu `accessToken`.
4. Khi cần gửi lại mã, dùng `Gui Lai OTP Xac Thuc Email Dang Ky` hoặc `Gui Lai OTP Quen Mat Khau`.

Nếu Postman không tự chuyển hướng khi đăng nhập Google, mở URL trong header `Location` bằng trình duyệt.

<a name="deploy"></a>

## Chạy bằng Docker

[Compose local](compose.yaml) dựng API, worker, MongoDB và Redis. Với dịch vụ API, Compose ghi đè `MONGO_URI` trong `.env` bằng `mongodb://mongo:27017/hitproduct`. API và worker cùng kết nối đến Redis qua tên dịch vụ `redis` khi `REDIS_URL` để trống.

Dù chạy trên máy cá nhân, Compose đặt `NODE_ENV=production`. Kiểm tra [các biến bắt buộc](src/configs/env.config.js) trước khi chạy. Cấu hình Google OAuth, thời hạn JWT và thông tin SMTP nếu bật gửi email. Mỗi giá trị `JWT_SECRET_LOGIN`, `JWT_SECRET_REFRESH` và `OTP_PEPPER` phải dài ít nhất 32 ký tự.

Xem [hướng dẫn triển khai](docs/deployment.md) nếu dùng [Compose production](compose.prod.yaml) với image đã phát hành.

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f api worker redis mongo
```

Chỉ chạy Redis để API/worker tiếp tục chạy bằng npm hoặc PM2:

```bash
docker compose up -d redis
```

<details>
<summary><strong>Docker · Phát hành và chạy image production</strong></summary>

Build và push image lên Docker Hub:

```bash
docker login
docker build -t vanphuoc0443/hitproduct-api:latest .
docker push vanphuoc0443/hitproduct-api:latest
```

Máy nhận chỉ cần Docker, `compose.prod.yaml` và `.env`; không cần cài MongoDB trực tiếp. Trong `.env`, đặt `HITPRODUCT_IMAGE`, `MONGO_USERNAME`, `MONGO_PASSWORD`, `REDIS_PASSWORD` và các secret ứng dụng. Để `MONGO_URI` trống để API dùng MongoDB nội bộ; dùng mật khẩu Mongo URL-safe, sau đó chạy:

```bash
docker compose -f compose.prod.yaml pull
docker compose -f compose.prod.yaml up -d
docker compose -f compose.prod.yaml ps
```

Không commit hoặc chia sẻ file `.env` thật.

</details>

<details>
<summary><strong>PM2 · Quản lý API và worker trên production</strong></summary>

Project có sẵn [ecosystem.config.cjs](./ecosystem.config.cjs) để quản lý hai tiến trình:

- `api`: 1 instance cluster, tự restart khi vượt 300 MB
- `worker`: 1 instance fork, tự restart khi vượt 150 MB

Cài PM2 toàn cục:

```bash
npm install --global pm2
```

Đặt `NODE_ENV=production` và hoàn thiện file `.env`, sau đó khởi chạy:

```bash
pm2 start ecosystem.config.cjs
```

Kiểm tra trạng thái và log:

```bash
pm2 status
pm2 logs
```

Xem log riêng:

```bash
pm2 logs api
pm2 logs worker
```

### Các lệnh PM2 thường dùng

```bash
# Khởi động lại toàn bộ tiến trình
pm2 restart ecosystem.config.cjs

# Nạp lại API theo cơ chế zero-downtime
pm2 reload api

# Khởi động lại worker
pm2 restart worker

# Dừng toàn bộ tiến trình
pm2 stop ecosystem.config.cjs

# Xóa toàn bộ tiến trình khỏi PM2
pm2 delete ecosystem.config.cjs

# Theo dõi CPU và bộ nhớ
pm2 monit
```

Sau khi cập nhật code hoặc thay đổi biến môi trường:

```bash
git pull
npm ci
pm2 restart ecosystem.config.cjs --update-env
```

### Tự khởi động sau khi reboot

Trên Linux/macOS:

```bash
pm2 startup
pm2 save
```

Lệnh `pm2 startup` sẽ in ra một lệnh cần quyền quản trị. Chạy chính xác lệnh đó, sau đó chạy lại `pm2 save`.

Trên Windows, `pm2 startup` không được hỗ trợ trực tiếp như Linux/macOS. Hãy cấu hình PM2 bằng Task Scheduler hoặc startup service phù hợp.

</details>
