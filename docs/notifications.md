# Thông báo và cài Quiz Learning

## Chạy thử

Dùng cùng MongoDB và Redis cho tiến trình API và worker của `be-ai-flashcards`. Chạy `npm run dev` và `npm run dev:worker` trong hai terminal. Worker xử lý cả email, nhắc học, đợt gửi từ trang quản trị và Web Push. Khi worker dừng, thông báo đẩy và các đợt gửi đang đợi chưa được xử lý.

Trong `fe-ai-flashcards/hit-fe-base`, cấu hình `VITE_API_URL` trỏ tới API có hậu tố `/api/v1` và chạy `npm run dev`. Với điện thoại, dùng địa chỉ HTTPS đã được thiết bị tin cậy. Máy chủ web cần trả trực tiếp `/quiz-sw.js`, `/manifest.webmanifest`, các icon PNG và trả ứng dụng React khi mở liên kết sâu `/notifications/:id`.

## Bật Web Push

Tạo một cặp khóa cho mỗi môi trường bằng `npx --no-install web-push generate-vapid-keys` ở backend. Không đưa khóa riêng vào mã nguồn, bản build client hoặc nhật ký. Dùng cùng bộ biến môi trường cho API và worker.

| Biến | Giá trị |
|---|---|
| `VAPID_PUBLIC_KEY` | Khóa công khai dạng Base64 URL |
| `VAPID_PRIVATE_KEY` | Khóa riêng trong kho bí mật của backend |
| `VAPID_SUBJECT` | Địa chỉ liên hệ của đơn vị vận hành, ví dụ `mailto:admin@example.org` |

Giữ cặp khóa ổn định. Nếu đổi khóa, cần gỡ đăng ký cũ trên từng thiết bị rồi đăng ký lại. Chuông trong ứng dụng dùng được độc lập với VAPID.

## Kiểm tra trên điện thoại

1. Đăng nhập bằng tài khoản thử nghiệm. Mở **Cài đặt → Thông báo → Cài Quiz Learning**. Trên iPhone dùng Safari, chọn Chia sẻ, Thêm vào Màn hình chính rồi mở từ biểu tượng mới trên iOS 16.4 trở lên.
2. Chọn các nhóm ở cột Đẩy, nhấn **Bật thông báo trên thiết bị này** và cho phép nhận tin. Quyền của trình duyệt áp dụng cho từng thiết bị. Các lựa chọn nhóm áp dụng cho tài khoản.
3. Dùng tài khoản bạn bè gửi tin khi ứng dụng mở, chạy nền và đóng. Khi bật cả hai kênh, chỉ hai trường hợp sau có thông báo đẩy. Chạm thông báo để kiểm tra đích đến và trạng thái đọc.
4. Tắt một kênh, kiểm tra lại. Thử đổi tài khoản và đăng xuất. Đảm bảo không nhận tin của phiên cũ. Từ Admin chỉ thử gửi cho một tài khoản thử nghiệm trong môi trường kiểm thử.
5. Kiểm tra nhắc học lúc giờ đã chọn theo giờ Việt Nam. Nhắc Premium chạy lúc 09:00 trước ngày hết hạn 3 ngày và 1 ngày. Không dùng số tài khoản đã xử lý làm số người đã đọc.

## Test tự động

Chạy `npm test` ở backend và `npm run check` ở frontend. Để chạy kiểm thử tích hợp, đặt `NOTICE_TEST_MONGO_PORT` bằng cổng của MongoDB thử nghiệm trên 127.0.0.1 rồi chạy `node --test test/social/notifications.integration.test.js`. Bài test tạo cơ sở dữ liệu có tên ngẫu nhiên và dọn cơ sở dữ liệu đó khi kết thúc. Redis và dịch vụ đẩy được mô phỏng trong bài test này.
