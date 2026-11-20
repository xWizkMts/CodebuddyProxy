import express from "express";
import cors from "cors";
import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PORT, HOST, CODEBUDDY_GLOBAL } from "./config.js";
import { getAuth, clearAuth } from "./storage.js";
import { requestOAuthState, pollOAuthToken } from "./oauth.js";
import { fetchCodeBuddyUsage } from "./usage.js";
import {
  executeChatProxy,
  callCodeBuddyUpstream,
  aggregateSseStream,
  parseCodeBuddyError,
  mapAnthropicErrorType
} from "./executor.js";
import { logInfo, logWarn, shorten } from "./logger.js";
import {
  translateClaudeToOpenAI,
  translateOpenAIToClaudeJson,
  streamOpenAIToClaudeSse,
  estimateAnthropicInputTokens
} from "./translator.js";
import { translateResponsesToOpenAI, translateOpenAIToResponses } from "./responses.js";
import { sendResponsesError, streamOpenAIToResponsesSse } from "./responses-stream.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();

// Đọc phiên bản gói để hiển thị trên giao diện
const PACKAGE_VERSION = (() => {
  try {
    const raw = readFileSync(path.join(__dirname, "..", "package.json"), "utf8");
    return JSON.parse(raw).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
})();

app.use(cors());
app.use(express.json({ limit: "50mb" }));

// Bỏ tiền tố /v1 bị lặp khi client cấu hình base URL kèm /v1
app.use((req, res, next) => {
  if (/^\/v1\/v1(?=\/|\?|$)/.test(req.url)) {
    req.url = req.url.slice(3);
  }
  next();
});

app.use(express.static(path.join(__dirname, "..", "dist")));

// Báo lỗi rõ ràng khi giao diện chưa được build
app.get("/", (req, res) => {
  res
    .status(503)
    .type("text/plain")
    .send("Giao diện chưa được build. Chạy `npm run build` rồi khởi động lại máy chủ.");
});

// Tóm tắt yêu cầu để ghi log mà không lộ nội dung hội thoại
function summarizeRequestBody(body) {
  if (!body || typeof body !== "object") return "";
  const parts = [];
  if (body.model) parts.push(`model=${body.model}`);
  if (Array.isArray(body.messages)) parts.push(`messages=${body.messages.length}`);
  if (Array.isArray(body.tools)) parts.push(`tools=${body.tools.length}`);
  if (body.stream) parts.push("stream");
  return parts.join(" ");
}

// Ghi log tóm tắt cho các yêu cầu và phản hồi thuộc API proxy
app.use((req, res, next) => {
  if (!/^\/(?:v1|models)(?:\/|$)/.test(req.path)) return next();
  const startedAt = Date.now();
  const summary = summarizeRequestBody(req.body);
  logInfo("Request", `${req.method} ${req.path}${summary ? ` · ${summary}` : ""}`);
  res.on("finish", () => {
    logInfo(
      "Response",
      `${req.method} ${req.path} · ${res.statusCode} · ${Date.now() - startedAt}ms`
    );
  });
  next();
});

// Gắn các header gợi ý thời điểm thử lại cho phản hồi lỗi
function applyRetryHeaders(res, status, parsed) {
  const retryable =
    parsed?.retryable === true ||
    (parsed?.retryable !== false && [500, 502, 503, 504, 529].includes(status));
  res.setHeader("x-should-retry", retryable ? "true" : "false");

  let retryAfterMs = parsed?.retryAfterMs;
  if (!retryAfterMs && parsed?.resetsAtMs) retryAfterMs = parsed.resetsAtMs - Date.now();
  if (!retryAfterMs && status === 529) retryAfterMs = 2000;
  if (retryAfterMs > 0) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
  }
  if (parsed?.resetsAtMs) {
    res.setHeader("anthropic-ratelimit-unified-reset", String(Math.ceil(parsed.resetsAtMs / 1000)));
  }
}

// Gửi phản hồi lỗi đúng định dạng Anthropic cho Claude Code
function sendAnthropicError(res, status, parsed) {
  const message = parsed?.message || `HTTP ${status}`;
  applyRetryHeaders(res, status, parsed);
  logWarn("Proxy", `${status} ${mapAnthropicErrorType(status)} · ${shorten(message, 200)}`);
  res.status(status).json({
    type: "error",
    error: { type: mapAnthropicErrorType(status), message }
  });
}

// Lấy thông tin trạng thái hoạt động của hệ thống
app.get("/health", (req, res) => {
  res.json({ status: "ok", provider: CODEBUDDY_GLOBAL.name });
});

// Lấy trạng thái đăng nhập và danh sách mô hình
app.get("/api/status", (req, res) => {
  const auth = getAuth();
  const authenticated = Boolean(auth && auth.accessToken);
  res.json({
    authenticated,
    provider: CODEBUDDY_GLOBAL.name,
    domain: CODEBUDDY_GLOBAL.domain,
    version: PACKAGE_VERSION,
    port: PORT,
    expiresAt: auth?.expiresAt || null,
    models: CODEBUDDY_GLOBAL.models
  });
});

// Khởi tạo luồng xác thực OAuth và trả về đường dẫn đăng nhập
app.post("/api/oauth/start", async (req, res) => {
  try {
    const data = await requestOAuthState();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Kiểm tra trạng thái cấp quyền OAuth theo chu kỳ
app.post("/api/oauth/poll", async (req, res) => {
  const { state } = req.body || {};
  if (!state) {
    return res.status(400).json({ error: "Thiếu tham số state định danh" });
  }
  try {
    const result = await pollOAuthToken(state);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Tra cứu thông tin hạn mức gói cước người dùng
app.get("/api/usage", async (req, res) => {
  try {
    const usage = await fetchCodeBuddyUsage();
    res.json(usage);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Xóa phiên xác thực hiện tại khi người dùng đăng xuất
app.post("/api/logout", (req, res) => {
  clearAuth();
  res.json({ success: true, message: "Đã đăng xuất thành công" });
});

// Tạo một mục model theo định dạng chung cho API danh sách
function buildModelEntry(id, displayName) {
  return {
    id,
    object: "model",
    type: "model",
    display_name: displayName,
    description: "CodeBuddy Global",
    created: 1700000000,
    created_at: "2023-11-14T22:13:20Z",
    owned_by: "codebuddy"
  };
}

// Trả về danh sách mô hình theo chuẩn OpenAI cho Claude Code và các SDK
function handleModelsList(req, res) {
  const entries = CODEBUDDY_GLOBAL.models.map((m) => buildModelEntry(m.id, m.name || m.id));
  const gatewayEntries = CODEBUDDY_GLOBAL.models.map((m) =>
    buildModelEntry(
      `${CODEBUDDY_GLOBAL.gatewayModelPrefix}${m.id}`,
      `${m.name || m.id} (CodeBuddy)`
    )
  );

  res.json({ object: "list", data: [...entries, ...gatewayEntries] });
}

app.get("/v1", handleModelsList);
app.get("/v1/models", handleModelsList);
app.get("/models", handleModelsList);

// Ước lượng số token của yêu cầu Anthropic để Claude Code tính ngữ cảnh
app.post("/v1/messages/count_tokens", (req, res) => {
  res.json({ input_tokens: estimateAnthropicInputTokens(req.body || {}) });
});

// Xử lý cổng chuyển tiếp yêu cầu trò chuyện chuẩn OpenAI
app.post("/v1/chat/completions", async (req, res) => {
  const body = req.body || {};
  if (!body.model) {
    body.model = CODEBUDDY_GLOBAL.defaultModel;
  }
  const wantsStream = Boolean(body.stream);
  await executeChatProxy(req, res, wantsStream, body);
});

// Xử lý cổng chuyển tiếp yêu cầu trò chuyện chuẩn Anthropic
app.post("/v1/messages", async (req, res) => {
  const body = req.body || {};
  const requestedModel = body.model || CODEBUDDY_GLOBAL.defaultModel;
  const openAIBody = translateClaudeToOpenAI(body);
  const wantsStream = Boolean(body.stream);

  const upstream = await callCodeBuddyUpstream(openAIBody);
  if (!upstream.ok) {
    const parsed = upstream.parsed || parseCodeBuddyError(upstream.status, upstream.errorText);
    return sendAnthropicError(res, parsed.status, parsed);
  }

  const response = upstream.response;
  if (!response.body) {
    return sendAnthropicError(res, 502, {
      retryable: true,
      message: "Không nhận được dữ liệu phản hồi từ máy chủ CodeBuddy"
    });
  }

  if (wantsStream) {
    await streamOpenAIToClaudeSse(req, res, response.body, requestedModel);
  } else {
    try {
      const openAIJson = await aggregateSseStream(response.body, requestedModel);
      const claudeJson = translateOpenAIToClaudeJson(openAIJson, requestedModel);
      res.json(claudeJson);
    } catch (err) {
      const status = err?.status || 502;
      return sendAnthropicError(res, status, {
        retryable: err?.retryable === true,
        resetsAtMs: err?.resetsAtMs,
        message: err?.status ? err.message : `Lỗi xử lý phản hồi: ${err.message}`
      });
    }
  }
});

// Xử lý cổng chuyển tiếp yêu cầu theo chuẩn OpenAI Responses API
app.post("/v1/responses", async (req, res) => {
  const body = req.body || {};
  const requestedModel = body.model || CODEBUDDY_GLOBAL.defaultModel;
  const openAIBody = translateResponsesToOpenAI(body);
  const wantsStream = Boolean(body.stream);

  const hasContent = openAIBody.messages.some((message) => message.role !== "system");
  if (!hasContent) {
    return sendResponsesError(res, 400, {
      retryable: false,
      message: "Thiếu trường input chứa nội dung hội thoại"
    });
  }

  const upstream = await callCodeBuddyUpstream(openAIBody);
  if (!upstream.ok) {
    const parsed = upstream.parsed || parseCodeBuddyError(upstream.status, upstream.errorText);
    return sendResponsesError(res, parsed.status, parsed);
  }

  const response = upstream.response;
  if (!response.body) {
    return sendResponsesError(res, 502, {
      retryable: true,
      message: "Không nhận được dữ liệu phản hồi từ máy chủ CodeBuddy"
    });
  }

  if (wantsStream) {
    await streamOpenAIToResponsesSse(req, res, response.body, requestedModel, {
      instructions: typeof body.instructions === "string" ? body.instructions : null,
      tools: body.tools || [],
      toolChoice: body.tool_choice,
      parallelToolCalls: body.parallel_tool_calls
    });
    return;
  }

  try {
    const openAIJson = await aggregateSseStream(response.body, requestedModel);
    res.json(
      translateOpenAIToResponses(openAIJson, requestedModel, {
        instructions: typeof body.instructions === "string" ? body.instructions : null,
        tools: body.tools || [],
        toolChoice: body.tool_choice,
        parallelToolCalls: body.parallel_tool_calls
      })
    );
  } catch (err) {
    const status = err?.status || 502;
    return sendResponsesError(res, status, {
      retryable: err?.retryable === true,
      resetsAtMs: err?.resetsAtMs,
      message: err?.status ? err.message : `Lỗi xử lý phản hồi: ${err.message}`
    });
  }
});

// Khởi chạy máy chủ HTTP lắng nghe các kết nối tới
const server = app.listen(PORT, HOST, () => {
  console.log(
    `[CodeBuddy Proxy] Đang chạy tại http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`
  );
  console.log(`[CodeBuddy Proxy] Giao diện đăng nhập OAuth: http://localhost:${PORT}`);
  console.log(`[CodeBuddy Proxy] OpenAI Endpoint: http://localhost:${PORT}/v1/chat/completions`);
  console.log(`[CodeBuddy Proxy] Anthropic Endpoint: http://localhost:${PORT}/v1/messages`);
  console.log(`[CodeBuddy Proxy] OpenAI Responses Endpoint: http://localhost:${PORT}/v1/responses`);
  console.log("[CodeBuddy Proxy] Nhật ký yêu cầu đang bật (đặt CODEBUDDY_LOG=0 để tắt)");
});

// Báo lỗi rõ ràng khi không thể mở cổng máy chủ
server.on("error", (err) => {
  console.error(`[CodeBuddy Proxy] Không thể khởi chạy máy chủ: ${err.message}`);
  process.exitCode = 1;
});
