# Quiz Learning Backend API

Backend của Quiz Learning quản lý tài khoản, bộ thẻ, lộ trình học và tiến độ ôn tập. API hỗ trợ tạo thẻ bằng AI, làm bài kiểm tra, học nhóm và nhắn tin theo thời gian thực.

- **API** dùng Node.js, Express, MongoDB và Mongoose.
- **Tác vụ nền** dùng Redis và BullMQ. Worker gửi email chạy riêng với API.
- **Phòng học** dùng Socket.IO để đồng bộ sự kiện và LiveKit cho âm thanh, hình ảnh.
- **Xác thực** dùng JWT, cookie HttpOnly, OTP qua email và Google OAuth.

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

### Cấu hình theo tính năng

| Tính năng | Cấu hình |
| --- | --- |
| Email OTP | Điền `EMAIL_SMTP_USER` và `EMAIL_SMTP_PASS`, kiểm tra máy chủ SMTP và chạy worker để gửi thư. |
| Redis từ nhà cung cấp | Dùng `REDIS_URL` với địa chỉ đầy đủ bắt đầu bằng `redis://` hoặc `rediss://`. |
| Phòng học | Đặt `LIVEKIT_URL`, `LIVEKIT_API_KEY` và `LIVEKIT_API_SECRET` để cấp token truy cập media. |
| Chống bot | Khi đặt `TURNSTILE_SECRET_KEY`, các yêu cầu đăng ký, đăng nhập và quên mật khẩu cần header `X-Turnstile-Token`. Đặt `TURNSTILE_HOSTNAMES` nếu cần giới hạn tên miền. |
| AI và tra từ | AI mặc định tắt. Xem [hướng dẫn cấu hình AI và từ điển](docs/flashcard-ai.md) trước khi bật `FLASHCARD_AI_ENABLED` hoặc cấu hình nguồn từ điển. |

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

### Publish và chạy image production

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

## Chạy production bằng PM2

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

## Quy ước xác thực cho Frontend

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

## API hiện có

Tất cả endpoint bên dưới sử dụng prefix `/api/v1`. Những endpoint có xác thực Bearer token yêu cầu header `Authorization: Bearer <accessToken>`.

### Auth

Luong dang ky hien tai dung OTP email:

1. Goi `POST /auth/register` de gui OTP va luu pending registration.
2. Nguoi dung nhap OTP tu email.
3. Goi `POST /auth/register/verify-otp` de tao tai khoan, nhan `accessToken` va refresh token trong cookie HttpOnly.
4. Neu can gui lai OTP khi pending con han, goi `POST /auth/register/resend-otp`.

| Method | Endpoint | Xac thuc | Chuc nang |
| --- | --- | --- | --- |
| POST | `/auth/register` | Khong | Gui OTP dang ky, chua tao tai khoan |
| POST | `/auth/register/verify-otp` | Khong | Xac thuc OTP, tao tai khoan va dang nhap |
| POST | `/auth/register/resend-otp` | Khong | Gui lai OTP dang ky |
| POST | `/auth/login` | Khong | Dang nhap bang email va mat khau |
| GET | `/auth/google` | Khong | Bat dau Google OAuth |
| GET | `/auth/google-callback` | Google | Callback Google OAuth |
| POST | `/auth/refresh-token` | Refresh cookie | Lam moi access token |
| POST | `/auth/logout` | Refresh cookie | Dang xuat phien hien tai |
| POST | `/auth/logout-all` | Bearer token | Dang xuat moi thiet bi |
| POST | `/auth/change-password` | Bearer token | Doi mat khau |
| POST | `/auth/forgot-password` | Khong | Gui OTP khoi phuc mat khau |
| POST | `/auth/forgot-password/resend` | Khong | Gui lai OTP khoi phuc mat khau |
| POST | `/auth/reset-password` | Khong | Dat lai mat khau bang OTP |

### Users

| Method | Endpoint | Xác thực | Chức năng |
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

### Folders

| Method | Endpoint | Xác thực | Chức năng |
| --- | --- | --- | --- |
| GET | `/folders` | Bearer token | Liệt kê thư mục của tôi |
| POST | `/folders` | Bearer token | Tạo thư mục |
| GET | `/folders/:id` | Bearer token | Chi tiết thư mục |
| PUT | `/folders/:id` | Bearer token | Đổi tên thư mục |
| DELETE | `/folders/:id` | Bearer token | Xóa thư mục |

### Decks

| Method | Endpoint | Xác thực | Chức năng |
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

| Method | Endpoint | Xác thực | Chức năng |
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

| Method | Endpoint | Xác thực | Chức năng |
| --- | --- | --- | --- |
| POST | `/decks/:deckId/quiz` | Bearer token | Sinh đề quiz |
| POST | `/decks/:deckId/quiz/submit` | Bearer token | Nộp bài, chấm điểm và lưu kết quả |

### Study — Chế độ Lật thẻ

| Method | Endpoint | Xác thực | Chức năng |
| --- | --- | --- | --- |
| GET | `/decks/:deckId/study` | Bearer token | Lấy thẻ kèm trạng thái (`?filter=all\|new\|learning`) |
| POST | `/decks/:deckId/study/cards/:cardId/review` | Bearer token | Đánh dấu nhớ / chưa nhớ |

### Learn — Chế độ Học thích ứng

| Method | Endpoint | Xác thực | Chức năng |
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

### Dashboard

| Method | Endpoint | Xác thực | Chức năng |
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

| Method | Endpoint | Xác thực | Chức năng |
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

### Friends

| Method | Endpoint | Xac thuc | Chuc nang |
| --- | --- | --- | --- |
| GET | `/friends` | Bearer token | Danh sach ban be (phan trang) |
| GET | `/friends/requests` | Bearer token | Danh sach loi moi cho xu ly (phan trang) |
| GET | `/friends/presence` | Bearer token | Trang thai truc tuyen cua ban be |
| POST | `/friends/requests` | Bearer token | Gui loi moi ket ban |
| POST | `/friends/requests/:id/accept` | Bearer token | Chap nhan loi moi |
| POST | `/friends/requests/:id/decline` | Bearer token | Tu choi loi moi |
| DELETE | `/friends/requests/:id` | Bearer token | Huy loi moi da gui |
| DELETE | `/friends/:id` | Bearer token | Huy ket ban |

Moi nguoi dung toi da 500 ban be va 100 loi moi dang cho. Khi ca hai deu gui loi moi cho nhau, he thong tu dong chap nhan.

### Blocks

| Method | Endpoint | Xac thuc | Chuc nang |
| --- | --- | --- | --- |
| GET | `/blocks` | Bearer token | Danh sach tai khoan da chan (phan trang) |
| POST | `/blocks` | Bearer token | Chan mot nguoi dung (tu dong xoa ket ban/loi moi neu co) |
| DELETE | `/blocks/:id` | Bearer token | Bo chan |

Moi nguoi dung toi da 500 tai khoan bi chan.

### Conversations (DM)

| Method | Endpoint | Xac thuc | Chuc nang |
| --- | --- | --- | --- |
| GET | `/conversations` | Bearer token | Danh sach cuoc tro chuyen voi unread count |
| POST | `/conversations/messages` | Bearer token | Gui tin nhan truc tiep |
| GET | `/conversations/:id/messages` | Bearer token | Lich su tin nhan (cursor pagination bang `?before=<messageId>`) |
| POST | `/conversations/:id/read` | Bearer token | Danh dau da doc |

Chi co the nhan tin khi hai ben la ban be va chua chan nhau. `clientMessageId` trong body `sendMessage` dung de dedup phia client.

### Feed

| Method | Endpoint | Xac thuc | Chuc nang |
| --- | --- | --- | --- |
| GET | `/feed` | Bearer token | Hoat dong gan day cua ban be (phan trang, loai tru nguoi bi chan) |

### Phòng học và báo cáo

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

## Postman

Import collection:

```text
postman/HIT-Product.collection.json
```

Các biến chính trong collection

- `baseUrl`: `http://localhost:3000/api/v1`
- `accessToken`: tu luu sau khi xac thuc OTP dang ky hoac dang nhap
- `registerEmail`: email dung cho luong dang ky bang OTP
- `registerOtp`: OTP dang ky nhan qua email, can dien thu cong truoc khi goi request xac thuc
- `otp`: OTP nhan qua email de dat lai mat khau
- `folderId`, `deckId`, `cardId`: tu luu sau khi tao tuong ung
- Cookie jar cua Postman tu luu refresh token

Thử luồng đăng ký trong Postman

1. Chay `Gui OTP Xac Thuc Email Dang Ky`.
2. Lay OTP trong email va dien vao bien `registerOtp`.
3. Chay `Xac Thuc OTP Dang Ky` de tao tai khoan va luu `accessToken`.
4. Dung `Gui Lai OTP Xac Thuc Email Dang Ky` hoac `Gui Lai OTP Quen Mat Khau` khi can gui lai ma.

Nếu Postman không tự chuyển hướng khi đăng nhập Google, mở URL trong header `Location` bằng trình duyệt.
