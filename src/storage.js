import fs from "node:fs";
import path from "node:path";

// Thư mục dữ liệu cho phép CLI toàn cục dùng vị trí cố định ngoài thư mục chạy
const DATA_DIR = process.env.CODEBUDDY_DATA_DIR
  ? path.resolve(process.env.CODEBUDDY_DATA_DIR)
  : path.resolve(process.cwd(), "data");
const AUTH_FILE = path.join(DATA_DIR, "auth.json");

// Đảm bảo thư mục lưu trữ dữ liệu tồn tại
function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

// Đọc thông tin xác thực từ file
export function loadAuthData() {
  ensureDataDir();
  if (!fs.existsSync(AUTH_FILE)) {
    return null;
  }
  try {
    const raw = fs.readFileSync(AUTH_FILE, "utf-8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// Lưu thông tin xác thực vào file
export function saveAuthData(data) {
  ensureDataDir();
  const tmpPath = `${AUTH_FILE}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf-8");
  fs.renameSync(tmpPath, AUTH_FILE);
}

// Lấy thông tin tài khoản hiện tại
export function getAuth() {
  return loadAuthData();
}

// Cập nhật thông tin tài khoản xác thực
export function saveAuth(authData) {
  const current = loadAuthData() || {};
  const updated = {
    ...current,
    ...authData,
    updatedAt: Date.now()
  };
  saveAuthData(updated);
  return updated;
}

// Xóa thông tin xác thực khi đăng xuất
export function clearAuth() {
  ensureDataDir();
  if (fs.existsSync(AUTH_FILE)) {
    fs.unlinkSync(AUTH_FILE);
  }
}
