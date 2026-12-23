# Flashcard AI và tra từ Anh–Việt

Thiết lập các biến `FLASHCARD_*` trong `.env.example` cho môi trường được chỉ định. Bật AI sau khi xác nhận giá bằng 0, điều khoản phù hợp với nhóm người học và kết nối trả được JSON qua 9Router. Cấu hình URL đầy đủ đến `/v1/chat/completions`, một khóa backend và một hoặc hai mã model cụ thể. Kiểm tra cả các tuyến dự phòng của 9Router. AI mặc định tắt. Đặt `FLASHCARD_AI_DAILY_REQUEST_LIMIT` theo hạn mức chung của các tuyến đã xác minh. Mỗi lần gọi 9Router từ backend, kể cả khi thử model dự phòng, tính một lượt vào ngân sách theo ngày UTC.

Dùng văn bản học tập không nhạy cảm khi thử kết nối. Tạo thẻ từ một ghi chú tiếng Việt dài, một ghi chú ngắn và yêu cầu từ vựng phỏng vấn B1. Đối chiếu thủ công đáp án, câu ví dụ, đoạn nguồn, số thẻ và độ trễ. Với tài liệu, chọn một đoạn TXT, một mục DOCX và các trang 4–6 trong PDF có văn bản.

## Dữ liệu tra từ

Backend lập chỉ mục JSONL trong bộ nhớ và tra offline. Có thể dùng English Wiktionary JSONL của [Kaikki](https://kaikki.org/dictionary/English/) hoặc dựng bộ phối hợp từ hai nguồn sau.

- [Từ điển Anh–Việt thichhoc-dict v0.9.0](https://github.com/thichhoc-org/thichhoc-dict/releases/tag/v0.9.0), dữ liệu CC BY-SA 4.0. Nguồn gốc WordNet 3.1 (Princeton), CMUdict (CMU) và Wiktionary. Bản chuyển đổi đã tách nghĩa, thay đổi thứ tự và giữ các dạng biến thể tiếng Anh để dẫn về mục từ gốc. Phân phối bản chuyển đổi theo cùng giấy phép và giữ nguyên phần ghi nguồn. Nguồn bổ sung nghĩa ở trạng thái beta.
- [PanLex 2019-10-01 qua ACoLi Dicts](https://github.com/acoli-repo/acoli-dicts/tree/master/stable/panlex), dữ liệu CC0 1.0. Dùng gói `vi.zip` dưới `biling-tsv/panlex-20191001-csv-tsv`. Kết quả có ít nhất ba nguồn xác nhận có thể xuất hiện sau tối đa hai kết quả từ điển chính.

Tải hai gói nguồn và dựng snapshot bên ngoài kho Git.

```sh
python scripts/build-flashcard-dictionary.py thichhoc-dict-v0.9.0.tar.gz vi.zip path/to/snapshot.jsonl
node scripts/check-flashcard-dictionary.js path/to/snapshot.jsonl
```

Bật từng chiều trong `FLASHCARD_DICTIONARY_DIRECTIONS` khi đạt tối thiểu 20/25 ở bộ chuẩn và 12/15 ở bộ bổ sung, đều tính trong ba kết quả đầu. Đặt đường dẫn snapshot ở `FLASHCARD_DICTIONARY_JSONL` và phiên bản nguồn ở `FLASHCARD_DICTIONARY_VERSION`. Nếu chạy Docker, gắn tệp vào container ở chế độ chỉ đọc.

Tra cứu ưu tiên các cụm khớp nguyên văn. Có thể tra tiếng Việt không dấu và cụm tiếng Anh có hoặc thiếu dấu gạch nối. Nếu một từ có dạng gốc trong thichhoc-dict, danh sách gợi ý hiển thị dạng gốc cùng các nghĩa khớp nguyên văn. Các cụm tại `scripts/flashcard-study-glossary.json` được biên soạn cho Quiz Learning, kèm nhãn nghĩa với một số từ đa nghĩa.

## Tài liệu và bản nháp

Tải tài liệu khả dụng khi AI hoạt động. Đặt `FLASHCARD_AI_DOCUMENTS_ENABLED=false` để tắt. Mỗi lượt có thể chọn một tệp TXT UTF-8, DOCX hoặc PDF, hoặc tối đa 25 ảnh JPG, PNG và WebP. Mỗi tệp tối đa 10 MB. Hệ thống đọc từng ảnh theo thứ tự và báo rõ ảnh nào đọc lỗi. Với ảnh và PDF scan, người học đồng ý trước khi gửi ảnh qua dịch vụ AI. Có thể đặt `FLASHCARD_AI_VISION_MODEL` nếu model sinh văn bản không đọc được ảnh. Mỗi lượt xử lý tối đa 5 trang PDF cần nhận dạng chữ. Các trang có lớp văn bản được trích xuất trực tiếp.

Liên kết có `draftId` cho phép chủ bộ thẻ mở lại bản nháp. Chỉnh sửa đang duyệt được giữ trong phiên của tab. Bản nháp thẻ hết hạn sau 24 giờ và bản văn bản trích xuất hết hạn sau một giờ. Redis dùng cho giới hạn lượt và khóa lưu theo deck. Tệp tải lên được xử lý trong bộ nhớ.
