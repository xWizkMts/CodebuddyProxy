// Lớp gọi API nội bộ tới máy chủ proxy

// Lấy trạng thái đăng nhập, phiên bản và danh sách mô hình
export async function fetchStatus() {
  const res = await fetch("/api/status");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// Đo độ trễ của máy chủ cục bộ
export async function pingServer() {
  const startedAt = performance.now();
  const res = await fetch("/health");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Math.round(performance.now() - startedAt);
}

// Tạo phiên OAuth mới, trả về state và đường dẫn cấp quyền
export async function startOAuthSession() {
  const res = await fetch("/api/oauth/start", { method: "POST" });
  const data = await res.json();
  if (data.error) throw new Error(data.error);
  return data;
}

// Kiểm tra một lần trạng thái cấp quyền của phiên OAuth
export async function pollOAuthSession(state) {
  const res = await fetch("/api/oauth/poll", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ state })
  });
  return res.json();
}

// Xóa phiên đăng nhập hiện tại
export async function logoutSession() {
  const res = await fetch("/api/logout", { method: "POST" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// Lấy thông tin gói cước và hạn mức tài nguyên
export async function fetchUsage() {
  const res = await fetch("/api/usage");
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// Gửi yêu cầu trò chuyện qua cổng tương thích OpenAI
export function requestChat({ model, messages, temperature, stream, signal }) {
  return fetch("/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal,
    body: JSON.stringify({ model, messages, temperature, stream })
  });
}
