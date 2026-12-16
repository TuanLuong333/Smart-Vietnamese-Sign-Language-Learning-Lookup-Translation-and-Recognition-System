# Kiểm thử hồi quy T25 — 12/12/2026

Đã kiểm tra 29 ca chức năng T25 và 6 ca dữ liệu trên bản tích hợp. Web dùng bản build cục bộ, Chrome headless và SQLite tạm. Chức năng học, từ điển và player dùng cả video ASL hiện có và mẫu VSL thực tế. Các ca quyền camera sử dụng thiết bị mô phỏng. Ca xác minh tài khoản và confidence dùng máy chủ test với phản hồi inference có kiểm soát. [Kế hoạch T25](https://coreach.ai/app/reaches/8809f29d-bf68-467b-9069-985dd1b750db/tasks/39acc9d4-136d-4121-92b4-e84ed65a06cf)

## Kết quả theo mã ca

| Mã | Kết quả | Bằng chứng |
|---|---|---|
| LEARN-01–03 | 3 PASS | Danh sách có ID duy nhất. Greetings hiển thị nội dung và trình phát. Bài xuất bản trống hiển thị empty state. |
| SEARCH-01–04 | 4 PASS | `school` tìm đúng, `good bye` khớp alias, từ lạ không có kết quả. Chuỗi rỗng, khoảng trắng và chuỗi 121 ký tự hiển thị hướng dẫn phù hợp mà không truy vấn. |
| TTS-01–04 | 4 PASS | Video Hello phát được. Mục thiếu media hiện thông báo, không tạo player. Chặn tải video rồi Retry phát lại được. Đã kiểm tra play, pause, seek và replay. |
| AUTH-01–05 | 5 PASS | Đăng ký, validation, đăng nhập, từ chối mật khẩu sai và đăng xuất đã kiểm tra. Sign Out xóa phiên Chrome. SQLite ghi đúng digest token bị thu hồi. |
| PROG-01–05 | 5 PASS | Lưu rõ ràng, khôi phục sau tải lại và đăng nhập, mở bài không tự ghi, lưu lại không tăng số bản ghi. Hai tài khoản có tiến độ riêng. |
| CAM-01–03 | 3 PASS | Mô phỏng cấp quyền, từ chối và thiếu thiết bị. Preview khởi động và dừng được, đường tải tệp vẫn sử dụng được. |
| MEDIA-01–05 | 5 PASS | PNG và MP4 số 1 cho kết quả mong đợi. Từ chối định dạng sai, PNG trên 15 MiB, MP4 trên 100 MiB và MP4 hỏng. Stop hủy request ở trình duyệt. Phản hồi thật được cố tình trì hoãn trong ca riêng không cập nhật UI hay lịch sử sau Stop. |
| DATA-01 | PASS | Mục thiếu media trả 200 với `videoUrl: null`, ID không tồn tại trả 404. |
| DATA-02 | PASS | Dự đoán 1% có biên nhận hợp lệ chỉ ghi nhận lần chưa đạt. `recognitionCorrect` giữ 0 và bài học không hoàn thành. |
| DATA-03 | PASS | Hai tài khoản thử nhận dữ liệu riêng. B dùng biên nhận thử của A trả 403. Lưu lại cùng lượt của A chỉ tạo một hàng lịch sử. |
| DATA-04 | PASS | Khi chặn request lưu tiến độ, UI hiện trạng thái chỉ lưu trên thiết bị. Bỏ chặn và Retry lưu một thẻ và một hàng bài học. |
| DATA-05 | PASS | Tải lại trang giữ tiến độ từ server. |
| DATA-06 | PASS | Tên thử có dấu tiếng Việt, dấu nháy cong và `&` được đọc lại nguyên vẹn. Đây là bài kiểm tra encoding với đầu vào thông thường. |

## Kiểm thử bổ sung

- Typecheck và build production đạt. Vitest **5/5**. k6 Smoke **2/2**, App API **48/48** với video, bộ landmark và quyền admin, Recognition **18/18**.
- Mẫu ASL `Hello Thank you` phát đến 100%. Chrome phát clip VSL gốc qua Learn, Lookup và Translate. Learn lưu đánh dấu đã học theo tài khoản và khôi phục sau tải lại. Catalog local có **50/50 video**.
- FastAPI trả 400 cho media không đọc được, 413 cho tệp quá lớn, 415 cho định dạng không hỗ trợ và 422 cho `sample_count` ngoài 1–240. Webcam ASL và VSL áp dụng xác nhận theo phiên dựa trên T22.
- Năm clip VSL có nhãn từ tập test T14 đều xử lý được. Top-1 đúng **2/5** và top-5 đúng **3/5**. Mẫu nhỏ giới hạn ở nhận diện video. Chưa kiểm chứng webcam vật lý, benchmark T30, bộ offline gốc T34/T35 hay đánh giá người dùng thật T27/T29/T32.

Catalog video VSL lấy clip gốc từ nguồn ghi trong T03 và lưu cục bộ. Giấy phép của nguồn ghi `Unknown`. Video và bộ landmark mẫu tải từ các nguồn dự án được giữ ngoài Git. [Hướng dẫn catalog VSL](vsl-catalog.md)
