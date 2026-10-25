import { createHash, randomUUID } from "node:crypto";
import { CODEBUDDY_GLOBAL } from "./config.js";
import { getValidAccessToken, refreshOAuthToken } from "./oauth.js";

// Tạo chuỗi UUID v5 chuẩn RFC-4122 dựa trên khóa phiên làm việc
function stableUuidFrom(key) {
  const hash = createHash("sha1").update(key).digest("hex");
  const timeHigh = ((parseInt(hash.slice(12, 16), 16) & 0x0fff) | 0x5000).toString(16).padStart(4, "0");
  const clockSeq = ((parseInt(hash.slice(16, 20), 16) & 0x3fff) | 0x8000).toString(16).padStart(4, "0");
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    timeHigh,
    clockSeq,
    hash.slice(20, 32)
  ].join("-");
}

// Đọc giá trị header không phân biệt chữ hoa chữ thường
function readHeader(headers, name) {
  if (typeof headers?.get === "function") {
    const value = headers.get(name);
    return typeof value === "string" ? value.trim() : "";
  }
  if (!headers || typeof headers !== "object") return "";
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  const value = key ? headers[key] : undefined;
  return typeof value === "string" ? value.trim() : "";
}

// Ghi đè hoặc thêm mới header không phân biệt chữ hoa chữ thường
function writeHeader(headers, name, value) {
  if (typeof headers?.set === "function") {
    headers.set(name, value);
    return;
  }
  if (!headers || typeof headers !== "object") return;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  headers[key || name] = value;
}

// Gắn đầy đủ họ header xác thực kênh X-Conversation-* chuẩn 9router
export function withConversationHeaders(headers, body = null) {
  const sessionKey = (typeof body?.session_id === "string" && body.session_id) ||
    (typeof body?.prompt_cache_key === "string" && body.prompt_cache_key) ||
    (typeof body?.conversation_id === "string" && body.conversation_id) ||
    null;

  const firstUser = Array.isArray(body?.messages)
    ? body.messages.find((m) => m?.role === "user")
    : null;

  const userText = typeof firstUser?.content === "string"
    ? firstUser.content
    : Array.isArray(firstUser?.content)
      ? firstUser.content.map((b) => (b && typeof b.text === "string" ? b.text : "")).join("\n")
      : "";

  const conversationKey = sessionKey || (userText ? `cbai:${userText}` : null);

  if (!readHeader(headers, "X-Conversation-ID")) {
    writeHeader(headers, "X-Conversation-ID", conversationKey ? stableUuidFrom(conversationKey) : randomUUID());
  }
  if (!readHeader(headers, "X-Conversation-Request-ID")) {
    writeHeader(headers, "X-Conversation-Request-ID", randomUUID());
  }
  const messageId = readHeader(headers, "X-Conversation-Message-ID") || readHeader(headers, "X-Request-ID") || randomUUID();
  if (!readHeader(headers, "X-Conversation-Message-ID")) {
    writeHeader(headers, "X-Conversation-Message-ID", messageId);
  }
  if (!readHeader(headers, "X-Request-ID")) {
    writeHeader(headers, "X-Request-ID", messageId);
  }

  return headers;
}

// Xây dựng bộ headers gửi tới CodeBuddy Global khớp 9router
export function buildHeaders(token, stream = true, body = null) {
  const headers = {
    "Content-Type": "application/json",
    ...CODEBUDDY_GLOBAL.headers,
    Authorization: `Bearer ${token}`
  };
  if (stream) {
    headers["Accept"] = "text/event-stream";
  }
  return withConversationHeaders(headers, body);
}

// Xác định mô hình CodeBuddy đích từ tên mô hình do client gửi lên
export function resolveUpstreamModel(model) {
  const raw = typeof model === "string" ? model.trim() : "";
  if (!raw) return CODEBUDDY_GLOBAL.defaultModel;

  const gatewayPrefix = CODEBUDDY_GLOBAL.gatewayModelPrefix;
  if (raw.startsWith(gatewayPrefix)) {
    const candidate = raw.slice(gatewayPrefix.length);
    if (CODEBUDDY_GLOBAL.models.some((item) => item.id === candidate)) return candidate;
  }

  const stripped = raw.replace(/^(cbai|codebuddy-intl|cbcn|codebuddy-cn)\//i, "");
  if (CODEBUDDY_GLOBAL.models.some((item) => item.id === stripped)) return stripped;

  if (/claude|^(opus|sonnet|haiku|opusplan)$/i.test(stripped)) {
    return CODEBUDDY_GLOBAL.defaultModel;
  }

  return stripped;
}

// Chuẩn hóa định dạng request body gửi tới máy chủ CodeBuddy
export function transformCodeBuddyRequest(body) {
  const transformed = { ...body };
  transformed.stream = true;

  if (typeof transformed.model === "string") {
    transformed.model = resolveUpstreamModel(transformed.model);
  }

  const eff = transformed.reasoning_effort;
  if (eff === "none" || eff === "off") {
    delete transformed.reasoning_effort;
  } else if (eff) {
    transformed.reasoning_summary = "auto";
  }

  const source = Array.isArray(transformed.messages) ? transformed.messages : [];
  transformed.messages = [{ role: "system", content: "You are CodeBuddy Code." }];

  for (const message of source) {
    if (!message || typeof message !== "object" || ["system", "developer"].includes(message.role)) continue;
    if (message.role === "user" && typeof message.content === "string") {
      transformed.messages.push({ ...message, content: [{ type: "text", text: message.content }] });
    } else {
      transformed.messages.push({ ...message });
    }
  }

  return transformed;
}

// Phân tích mã lỗi và diễn giải thông báo từ máy chủ CodeBuddy
export function parseCodeBuddyError(status, bodyText) {
  if (bodyText) {
    try {
      const data = JSON.parse(bodyText);
      const msg = data?.msg || data?.message || data?.error?.message || "";
      const displayMsg = data?.displayMsg?.en || data?.displayMsg?.zh || "";
      const displayTip = data?.displayTips?.en || data?.displayTips?.zh || "";

      if (data?.code === 6004 || /超出频率限制|frequency limit|限额/i.test(msg)) {
        return { status: 429, message: msg || "CodeBuddy frequency limit (6004)" };
      }
      if (data?.code === 11128 && /conversation id missing/i.test(msg)) {
        return {
          status: 400,
          message: `CodeBuddy channel verification failed (11128 "conversation id missing"). ${displayTip || msg}`
        };
      }
      if (data?.code === 11140 || /restricted|unusual activity|异常行为/i.test(displayMsg)) {
        return {
          status: 403,
          message: `CodeBuddy (11140): ${displayMsg || "Your account has been restricted due to unusual activity"}. (${displayTip || "Please appeal or use a non-restricted account"})`
        };
      }
      return { status, message: displayMsg ? `${msg}: ${displayMsg}` : (msg || `HTTP ${status}: ${bodyText}`) };
    } catch {}
  }
  return { status, message: bodyText || `HTTP ${status}` };
}

// Gửi yêu cầu HTTP đến máy chủ CodeBuddy kèm cơ chế thử lại khi token hết hạn
export async function callCodeBuddyUpstream(openAIBody) {
  let token = await getValidAccessToken();
  if (!token) {
    return { ok: false, status: 401, errorText: JSON.stringify({ msg: "Chưa đăng nhập tài khoản CodeBuddy Global" }) };
  }

  const config = CODEBUDDY_GLOBAL;
  const transformedBody = transformCodeBuddyRequest(openAIBody);
  const headers = buildHeaders(token, true, openAIBody);

  const executeFetch = async (authToken) => {
    headers["Authorization"] = `Bearer ${authToken}`;
    return await fetch(config.chatUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(transformedBody)
    });
  };

  let response = await executeFetch(token);
  if (response.status === 401) {
    try {
      const refreshed = await refreshOAuthToken();
      token = refreshed.accessToken;
      response = await executeFetch(token);
    } catch {}
  }

  if (!response.ok) {
    const errorText = await response.text();
    return { ok: false, status: response.status, errorText };
  }

  return { ok: true, response };
}

// Gom các mảnh SSE thành một gói dữ liệu phản hồi JSON hoàn chỉnh
export async function aggregateSseStream(responseStream, originalModel) {
  const reader = responseStream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullContent = "";
  let fullReasoning = "";
  let completionId = "chatcmpl-" + randomUUID();
  let created = Math.floor(Date.now() / 1000);
  let finishReason = "stop";
  let usage = null;
  const toolCallsMap = new Map();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || !line.startsWith("data:")) continue;
      const dataStr = line.slice(5).trim();
      if (dataStr === "[DONE]") continue;

      try {
        const chunk = JSON.parse(dataStr);
        if (chunk.id) completionId = chunk.id;
        if (chunk.created) created = chunk.created;
        if (chunk.usage) usage = chunk.usage;

        const choice = chunk.choices?.[0];
        if (choice) {
          if (choice.finish_reason) finishReason = choice.finish_reason;
          const delta = choice.delta;
          if (delta) {
            if (delta.content) fullContent += delta.content;
            if (delta.reasoning_content) fullReasoning += delta.reasoning_content;
            if (Array.isArray(delta.tool_calls)) {
              for (const tc of delta.tool_calls) {
                const idx = tc.index ?? 0;
                if (!toolCallsMap.has(idx)) {
                  toolCallsMap.set(idx, { id: tc.id || `call_${randomUUID().slice(0, 8)}`, type: "function", function: { name: "", arguments: "" } });
                }
                const target = toolCallsMap.get(idx);
                if (tc.id) target.id = tc.id;
                if (tc.function?.name) target.function.name += tc.function.name;
                if (tc.function?.arguments) target.function.arguments += tc.function.arguments;
              }
            }
          }
        }
      } catch {}
    }
  }

  const toolCalls = Array.from(toolCallsMap.values());
  return {
    id: completionId,
    object: "chat.completion",
    created,
    model: originalModel,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: fullContent,
          ...(fullReasoning ? { reasoning_content: fullReasoning } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
        },
        finish_reason: finishReason
      }
    ],
    usage: usage || {
      prompt_tokens: 0,
      completion_tokens: fullContent.length,
      total_tokens: fullContent.length
    }
  };
}

// Xử lý chuyển tiếp yêu cầu trò chuyện theo định dạng OpenAI
export async function executeChatProxy(req, res, clientWantsStream, requestedBody) {
  const upstream = await callCodeBuddyUpstream(requestedBody);
  if (!upstream.ok) {
    const parsed = parseCodeBuddyError(upstream.status, upstream.errorText);
    return res.status(parsed.status).json({
      error: { message: parsed.message, type: "upstream_error", code: parsed.status }
    });
  }

  const response = upstream.response;
  if (!response.body) {
    return res.status(502).json({ error: { message: "Không nhận được luồng dữ liệu từ CodeBuddy", type: "bad_gateway" } });
  }

  if (clientWantsStream) {
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");

    const reader = response.body.getReader();
    req.on("close", () => {
      reader.cancel().catch(() => {});
    });

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(value);
      }
    } catch (err) {
      console.warn("[Proxy] Ngắt kết nối truyền dữ liệu stream:", err.message);
    } finally {
      res.end();
    }
  } else {
    try {
      const jsonResponse = await aggregateSseStream(response.body, requestedBody.model || "glm-5.2");
      res.json(jsonResponse);
    } catch (err) {
      res.status(500).json({ error: { message: `Lỗi tổng hợp phản hồi: ${err.message}`, type: "aggregation_error" } });
    }
  }
}
