import express from "express";
import cors from "cors";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PORT, HOST, CODEBUDDY_GLOBAL } from "./config.js";
import { getAuth, clearAuth } from "./storage.js";
import { requestOAuthState, pollOAuthToken } from "./oauth.js";
import { fetchCodeBuddyUsage } from "./usage.js";
import { executeChatProxy, callCodeBuddyUpstream, aggregateSseStream, parseCodeBuddyError } from "./executor.js";
import {
  translateClaudeToOpenAI,
  translateOpenAIToClaudeJson,
  streamOpenAIToClaudeSse,
  estimateAnthropicInputTokens
} from "./translator.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();

app.use(cors());
app.use(express.json({ limit: "50mb" }));

// Bỏ tiền tố /v1 bị lặp khi client cấu hình base URL kèm /v1
app.use((req, res, next) => {
  if (/^\/v1\/v1(?=\/|\?|$)/.test(req.url)) {
    req.url = req.url.slice(3);
  }
  next();
});

app.use(express.static(path.join(__dirname, "..", "public")));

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
  const gatewayEntries = CODEBUDDY_GLOBAL.models.map((m) => buildModelEntry(
    `${CODEBUDDY_GLOBAL.gatewayModelPrefix}${m.id}`,
    `${m.name || m.id} (CodeBuddy)`
  ));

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
    const parsed = parseCodeBuddyError(upstream.status, upstream.errorText);
    return res.status(parsed.status).json({
      type: "error",
      error: { type: "api_error", message: parsed.message }
    });
  }

  const response = upstream.response;
  if (!response.body) {
    return res.status(502).json({
      type: "error",
      error: { type: "api_error", message: "Không nhận được dữ liệu phản hồi từ máy chủ" }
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
      res.status(500).json({
        type: "error",
        error: { type: "api_error", message: `Lỗi xử lý phản hồi: ${err.message}` }
      });
    }
  }
});

// Khởi chạy máy chủ HTTP lắng nghe các kết nối tới
const server = app.listen(PORT, HOST, () => {
  console.log(`[CodeBuddy Proxy] Đang chạy tại http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`);
  console.log(`[CodeBuddy Proxy] Giao diện đăng nhập OAuth: http://localhost:${PORT}`);
  console.log(`[CodeBuddy Proxy] OpenAI Endpoint: http://localhost:${PORT}/v1/chat/completions`);
  console.log(`[CodeBuddy Proxy] Anthropic Endpoint: http://localhost:${PORT}/v1/messages`);
});

// Báo lỗi rõ ràng khi không thể mở cổng máy chủ
server.on("error", (err) => {
  console.error(`[CodeBuddy Proxy] Không thể khởi chạy máy chủ: ${err.message}`);
  process.exitCode = 1;
});
