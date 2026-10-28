// Bật hoặc tắt log vận hành qua biến môi trường, mặc định bật
const LOG_ENABLED = process.env.CODEBUDDY_LOG !== "0";

// Ghi log thông tin kèm tiền tố phạm vi
export function logInfo(scope, message) {
  if (LOG_ENABLED) console.log(`[${scope}] ${message}`);
}

// Ghi log cảnh báo kèm tiền tố phạm vi
export function logWarn(scope, message) {
  if (LOG_ENABLED) console.warn(`[${scope}] ${message}`);
}

// Cắt ngắn nội dung dài trước khi ghi log
export function shorten(text, maxLength = 240) {
  const value = typeof text === "string" ? text : JSON.stringify(text);
  if (!value) return "";
  return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
}
