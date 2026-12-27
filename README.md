# Smart Parking Management (Node.js + SQLite)

Phiên bản đã tích hợp **Backend (Node.js / Express)** và **Database (SQLite)**. Dữ liệu được lưu bền vững vào tệp `parking.db`.

## Cách chạy (3 bước)
1. Cài đặt [Node.js](https://nodejs.org/) (bản LTS) nếu máy bạn chưa có.
2. Mở Terminal tại thư mục `Smart-Parking-Management/` và chạy:
   ```bash
   npm install
   npm start
   ```
   Lần chạy đầu, Terminal in ra mật khẩu của hai tài khoản `quanly` và `nhanvien` (chỉ hiện một lần).
   Muốn tự đặt mật khẩu, khai báo biến môi trường `MANAGER_PASSWORD` và `STAFF_PASSWORD` trước khi chạy.
3. Mở trình duyệt và truy cập: **`http://localhost:3000`**

*(File `parking.db` sẽ tự động được tạo ra ngay khi server chạy lần đầu).*

## Cấu trúc thư mục
```text
Smart-Parking-Management/
├── public/
│   ├── index.html
│   ├── css/style.css
│   └── js/script.js
├── server.js
├── auth.js
├── package.json
└── README.md
```
