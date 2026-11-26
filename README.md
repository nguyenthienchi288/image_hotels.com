# Hotels.com Categorized Image Downloader (Monorepo)

Ứng dụng Web tải ảnh khách sạn/tòa nhà từ **Hotels.com** tự động chia thư mục theo từng Tab danh mục (`Tất cả ảnh`, `Mặt tiền - ngoại thất`, `Phòng ngủ`, `Phòng tắm`, `Bếp`, ...), hiển thị Chrome trực quan (`headless: false`), cập nhật Live Browser View & Terminal Log qua Socket.IO và đóng gói tải xuống dạng `.zip`.

## Cấu trúc thư mục
- `/backend`: NestJS + Playwright + Socket.IO + Axios + Archiver (Port `3001`)
- `/frontend`: React + Vite + TypeScript + Tailwind CSS + Lucide Icons + Socket.IO Client (Port `5173`)

## Cài đặt & Khởi chạy
```bash
# 1. Cài dependencies cho backend và frontend
npm --prefix backend install
npm --prefix frontend install

# 2. Cài trình duyệt Playwright (nếu cần fallback)
cd backend && npx playwright install chromium

# 3. Build backend & frontend
npm --prefix backend run build
npm --prefix frontend run build

# 4. Khởi chạy
npm --prefix backend run start:prod
npm --prefix frontend run dev
```

Truy cập giao diện tại `http://localhost:5173`. Ảnh tải về được lưu trực tiếp trong `backend/downloads/<Ten_Toa_Nha>/<Ten_Tab>/`.
