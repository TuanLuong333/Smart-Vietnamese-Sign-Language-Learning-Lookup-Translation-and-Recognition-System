# Kết quả kiểm thử Smart Sign Language — 11/12/2026

Đối chiếu bản tích hợp đang có trong workspace với [kế hoạch T25 của nhóm](https://coreach.ai/app/reaches/8809f29d-bf68-467b-9069-985dd1b750db/tasks/39acc9d4-136d-4121-92b4-e84ed65a06cf). Kiểm thử dùng bản build production cục bộ, Chrome headless, k6 1.0.0, SQLite tạm và tài khoản giả. Camera cấp quyền, từ chối và thiếu thiết bị được mô phỏng. Các ca chức năng nội dung dùng danh mục ASL hiện có. VSL Beta được kiểm tra luồng tích hợp, chất lượng nhận diện người ký thật cần dữ liệu đánh giá riêng.

## T25 — 29 ca chức năng

**22 PASS, 4 FAIL, 1 PARTIAL, 2 BLOCKED.** PARTIAL là mới xác minh một phần yêu cầu. BLOCKED là thiếu dữ liệu hoặc chức năng cần thiết để chạy đúng kịch bản.

| Ca | Mức | Kết quả | Quan sát |
|---|---|---|---|
| LEARN-01 | P1 | PASS | Chrome hiển thị danh sách từ API gồm 16 bài published với ID duy nhất. |
| LEARN-02 | P1 | PASS | Mở Greetings, thấy thẻ Answer, thao tác lật thẻ hiển thị trình phát. |
| LEARN-03 | P2 | PASS | Bài published không có thẻ trong DB thử hiện thông báo trống. |
| SEARCH-01 | P1 | PASS | Tìm `school` hiện `School`. |
| SEARCH-02 | P2 | BLOCKED | Chưa có alias được cấu hình để thử. `please find school` hoạt động qua bộ lọc từ đệm. |
| SEARCH-03 | P1 | PASS | Chuỗi `zzzzqxz` hiện thông báo không có kết quả. |
| SEARCH-04 | P2 | FAIL | Rỗng hoặc khoảng trắng hiện cả 165 từ. Chuỗi 1.000 ký tự thiếu thông báo giới hạn. |
| TTS-01 | P1 | PASS | Phát video công khai Hello trong danh mục ASL. Trang Translate cũng phát hết mẫu ASL `0 1 2`. |
| TTS-02 | P1 | BLOCKED | Chưa có mục published thiếu media trong Lookup để chạy đúng ca. Translate báo `No playable signs` khi nhập `unlisted`. |
| TTS-03 | P1 | PASS | Chặn tải video Hello trong Chrome thấy thông báo lỗi. Bỏ chặn và bấm Retry phát lại được. |
| TTS-04 | P2 | PASS | Video Hello dừng, tua đến giữa và phát lại từ đầu. |
| AUTH-01 | P1 | PASS | Đăng ký qua UI thành công, API trả 201 và phiên giữ sau reload. |
| AUTH-02 | P2 | PASS | Email lỗi, trường bắt buộc bị thiếu và mật khẩu ngắn đều trả 400. |
| AUTH-03 | P0 | PASS | Đăng nhập trả 200, phiên đọc được `/api/auth/me`. |
| AUTH-04 | P1 | PASS | Mật khẩu sai trả 401 và không cấp phiên. |
| AUTH-05 | P1 | FAIL | Đăng xuất xóa phiên phía client. Kiểm tra mã xác nhận server không thu hồi JWT đã cấp, khác tiêu chí yêu cầu vô hiệu hóa phiên cũ. Xác minh truy cập thiếu phiên trả 401. |
| PROG-01 | P0 | PASS | Sau `Got It`, thẻ xuất hiện trong dữ liệu đã lưu. API giữ đúng bài học, điểm và thời điểm cập nhật. |
| PROG-02 | P1 | PASS | Xóa dữ liệu trình duyệt, đăng nhập lại và thấy điểm 87% đã lưu. |
| PROG-03 | P0 | FAIL | Truy cập Learn hoặc Recognition giữ nguyên dữ liệu. Chọn mở Greetings tự tạo tiến độ `in-progress` trước thao tác lưu. |
| PROG-04 | P1 | PASS | Gửi lại yêu cầu đồng bộ tiến độ giữ đúng một bản ghi bài học. Retry lưu lịch sử nhận diện được đo riêng trong FLOW-07. |
| PROG-05 | P0 | PASS | Hai tài khoản có tiến độ riêng. Tài khoản B cập nhật cùng bài không làm đổi điểm của A. |
| CAM-01 | P1 | PASS | Camera giả lập có preview và Stop dừng track. |
| CAM-02 | P2 | PASS | Mô phỏng từ chối cấp quyền hiện lỗi camera và nút chuyển sang upload. |
| CAM-03 | P2 | PASS | Mô phỏng thiếu thiết bị hiện lỗi camera và vẫn có upload. |
| MEDIA-01 | P1 | PASS | PNG trích từ clip ASL `one.mp4` hiện preview và trả đúng số 1. |
| MEDIA-02 | P2 | PARTIAL | Tệp sai định dạng bị từ chối. Chưa có ngưỡng dung lượng ảnh được công bố để thử điều kiện vượt giới hạn. |
| MEDIA-03 | P1 | PASS | Tải `one.mp4` hiện đang xử lý và trả số 1 với confidence khoảng 79,6% trong lần chạy UI. |
| MEDIA-04 | P2 | PASS | MP4 hỏng hiện lỗi rõ ràng, trang vẫn hoạt động. Mã HTTP đo riêng theo tiêu chí T30. |
| MEDIA-05 | P1 | FAIL | Bấm Stop khi video đang xử lý. Phản hồi muộn vẫn ghi vào Latest Result và Recognition History cục bộ. Lịch sử trên server giữ nguyên. |

## T25 — Sáu kiểm tra dữ liệu bổ sung

**3 PASS, 2 FAIL, 1 BLOCKED.**

| Ca | Kết quả | Quan sát |
|---|---|---|
| DATA-01 | FAIL | Mục nháp thiếu video trả 200 và mục không tồn tại trả 404. Chi tiết mục nháp vẫn trả `videoUrl: ""`. |
| DATA-02 | PASS | Mô phỏng dự đoán cùng nhãn ở confidence 1%. Luồng luyện tập chưa hoàn thành và lịch sử server không tăng. |
| DATA-03 | BLOCKED | API ghi lịch sử dùng tài khoản từ phiên xác thực. API chưa có trường hoặc hợp đồng xác minh quyền sở hữu prediction/session. |
| DATA-04 | FAIL | Mô phỏng mất mạng khi `Got It`. UI hiện 10% đã học, chuyển thẻ và chưa báo lỗi dù server chưa lưu. Lần lưu kế tiếp sau khi nối lại đồng bộ được cả hai thẻ. |
| DATA-05 | PASS | Sau reload trình duyệt, tiến độ từ server vẫn hiện đúng. |
| DATA-06 | PASS | Tên thử `Nguyễn O’Connor & Bảo` được lưu và trả nguyên vẹn. Bằng chứng giới hạn ở ký tự đặc biệt thông thường. |

## Các bộ kiểm thử khác của nhóm

| Bộ | Kết quả | Bằng chứng hoặc giới hạn |
|---|---|---|
| Vitest và TypeScript | PASS | 5/5 kiểm thử Vitest, `npm run typecheck` thành công. |
| k6 Smoke | PASS | 2/2 check, đạt các ngưỡng của suite. |
| k6 Recognition | PASS | 18/18 check, gồm health, request ảnh và video. Suite kiểm tra hợp đồng và phản hồi. |
| k6 App API, bật hết tùy chọn | FAIL | Dừng sớm ở `combined_avg_landmarks.json`. Tệp vắng và server trả HTML thay cho JSON. Script xuất exit 0 sau 29 check đã chạy, nhưng log ghi lỗi và các nhóm sau chưa thực thi. |
| k6 App API, bỏ riêng bộ landmark đầy đủ | FAIL | 44/45 check. Check CSV tự dựng trong k6 trượt. Kiểm tra lại trên Chrome cho thấy nút Export Users tải CSV có 12 cột đúng, bắt đầu `id,email,username,fullName`. Nguyên nhân lệch của assertion k6 chưa được xác minh. |
| T08 — API skeleton | Khác hợp đồng | Bộ test trong ZIP nhắm API skeleton với `model_loaded=false`, `input_type` trong phản hồi và HTTP 415 cho media không hỗ trợ. Bản tích hợp nạp mô hình thật và dùng hợp đồng hiện tại. k6 Recognition kiểm tra luồng API đang chạy. |
| T22 — Ổn định webcam | 8 PASS, 1 FAIL | Chuyển chín ca sang lớp VSL hiện tại bằng dự đoán giả định. Đạt bỏ phiếu, confidence, đổi nhãn, cooldown, mất tay, tách phiên và hết hạn. Khi mô phỏng request nối tiếp cách 2,25 giây do suy luận chậm, mỗi lượt lại `warming_up`. |
| T30 — Ảnh và video | 3 PASS, 3 FAIL | JPEG số 1, PNG không có tay và MP4 số 1 đạt. JPEG và MP4 hỏng trả HTTP 200 kèm `error`, thay vì 400. `sample_count=0` trả 200, thay vì 422. Chưa tái lập số đo FPS/latency trong báo cáo T30 vì thiếu script và dữ liệu đo gốc. |
| T31 — Sao lưu | 5 PASS | BKP-01–05 đạt. Backup SQLite tạm 331.776 byte, khôi phục vào file mới, khớp số hàng sáu bảng, `integrity_check` OK, không lỗi khóa ngoại, hai tài khoản thử đăng nhập và đọc lại dữ liệu đúng. |
| T31 — Luồng nghiệp vụ | 6 PASS, 1 FAIL, 1 BLOCKED | FLOW-01–06 đạt trong phạm vi API hiện có và Chrome. Quiz 0% giữ `in-progress`, quiz 100% thành `completed`. FLOW-07 gửi lại cùng lượt lưu tạo hàng thứ hai. FLOW-08 yêu cầu lỗi giữa một transaction bao gồm lịch sử và tiến độ, trong khi bản hiện tại ghi qua hai endpoint riêng. |
| T34/T35 — Demo | Một phần | Đã xác minh build web, API/health, học, tra cứu, đường xử lý camera mô phỏng và upload số 1. Câu `Hello Thank you` thiếu landmark để chạy như báo cáo. Chưa chạy được bộ HTML offline được dẫn trong tài liệu hoặc test webcam vật lý. |
| T27/T29/T32 — Đánh giá thực địa | BLOCKED | Thiếu người tham gia và video VSL người dùng mới. Báo cáo SUS T32 ghi dữ liệu mô phỏng. |

Lượt kiểm thử này ghi kết quả và giữ nguyên mã ứng dụng. Các thao tác ghi kiểm thử dùng cơ sở dữ liệu tạm.
