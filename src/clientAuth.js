import { timingSafeEqual } from "node:crypto";
import { CLIENT_API_KEY } from "./config.js";

// Lấy API key của client theo các định dạng header phổ biến.
export function extractClientApiKey(req) {
  const authorization = req.get?.("authorization") || req.headers?.authorization || "";
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(authorization);
  if (bearerMatch) return bearerMatch[1].trim();

  const headerKey = req.get?.("x-api-key") || req.headers?.["x-api-key"];
  if (typeof headerKey === "string" && headerKey.trim()) return headerKey.trim();

  const googleKey = req.get?.("x-goog-api-key") || req.headers?.["x-goog-api-key"];
  if (typeof googleKey === "string" && googleKey.trim()) return googleKey.trim();

  const queryKey = req.query?.key;
  return typeof queryKey === "string" && queryKey.trim() ? queryKey.trim() : null;
}

// So sánh khóa theo thời gian hằng định để tránh rò rỉ qua thời gian phản hồi.
export function isValidClientApiKey(candidate, expected = CLIENT_API_KEY) {
  if (typeof candidate !== "string" || typeof expected !== "string" || !candidate || !expected) return false;
  const candidateBuffer = Buffer.from(candidate);
  const expectedBuffer = Buffer.from(expected);
  return candidateBuffer.length === expectedBuffer.length && timingSafeEqual(candidateBuffer, expectedBuffer);
}

// Bảo vệ endpoint tương thích bằng một API key dùng chung.
export function requireClientApiKey(req, res, next) {
  if (isValidClientApiKey(extractClientApiKey(req))) return next();

  const anthropicRequest = Boolean(req.get?.("anthropic-version") || req.headers?.["anthropic-version"] || req.get?.("x-api-key"));
  if (anthropicRequest) {
    return res.status(401).json({
      type: "error",
      error: { type: "authentication_error", message: "Invalid or missing API key" }
    });
  }

  return res.status(401).json({
    error: { type: "invalid_api_key", message: "Invalid or missing API key", code: "invalid_api_key" }
  });
}
