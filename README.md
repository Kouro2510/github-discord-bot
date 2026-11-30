# GitHub → Discord bot

Bot gọi GitHub REST API theo chu kỳ và thông báo vào một kênh Discord:

- **CI/CD**: workflow GitHub Actions chạy xong (thành công / thất bại / bị huỷ…), tuỳ chọn báo cả lúc bắt đầu
- **Push**: ai push code lên nhánh nào, kèm danh sách commit
- **Pull Request**: mở mới, đóng, merge
- **Issue**: mở mới, đóng

Slash command: `/ci`, `/prs`, `/issues` (có tuỳ chọn `repo`).

## Cài đặt

1. Tạo bot tại <https://discord.com/developers/applications> → **New Application** → tab **Bot** → **Reset Token** để lấy token.
2. Mời bot vào server: tab **OAuth2 → URL Generator**, chọn scope `bot` + `applications.commands`, quyền `View Channels`, `Send Messages`, `Embed Links`, rồi mở URL được tạo.
3. Tạo GitHub token tại <https://github.com/settings/personal-access-tokens> (fine-grained, quyền Read-only cho **Actions**, **Pull requests**, **Issues**, **Contents**).
4. Cấu hình và chạy:

```bash
cp .env.example .env   # rồi điền các giá trị
npm install
npm start
```

## Ghi chú

- Lần đầu chạy bot chỉ đặt mốc thời gian, không gửi lại lịch sử cũ. Thông báo bắt đầu từ sự kiện kế tiếp.
- Mốc được lưu trong `state.json`, nên khi khởi động lại bot sẽ báo bù các sự kiện xảy ra lúc tắt (trong phạm vi 30 mục mới nhất mỗi loại).
- Bot dùng polling nên không cần mở cổng hay cấu hình webhook; độ trễ tối đa bằng `POLL_INTERVAL_SECONDS`.
- Thông báo push cần quyền **Contents** (Read-only) với repo private; thiếu quyền này bot sẽ báo lỗi 403/404 khi kiểm tra repo.
