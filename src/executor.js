import { createHash, randomUUID } from "node:crypto";
import { CODEBUDDY_GLOBAL } from "./config.js";
import { getValidAccessToken, refreshOAuthToken } from "./oauth.js";
import { logInfo, logWarn, shorten } from "./logger.js";

// Tạo chuỗi UUID v5 chuẩn RFC-4122 dựa trên khóa phiên làm việc
function stableUuidFrom(key) {
  const hash = createHash("sha1").update(key).digest("hex");
  const timeHigh = ((parseInt(hash.slice(12, 16), 16) & 0x0fff) | 0x5000)
    .toString(16)
    .padStart(4, "0");
  const clockSeq = ((parseInt(hash.slice(16, 20), 16) & 0x3fff) | 0x8000)
    .toString(16)
    .padStart(4, "0");
  return [hash.slice(0, 8), hash.slice(8, 12), timeHigh, clockSeq, hash.slice(20, 32)].join("-");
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
  const sessionKey =
    (typeof body?.session_id === "string" && body.session_id) ||
    (typeof body?.prompt_cache_key === "string" && body.prompt_cache_key) ||
    (typeof body?.conversation_id === "string" && body.conversation_id) ||
    null;

  const firstUser = Array.isArray(body?.messages)
    ? body.messages.find((m) => m?.role === "user")
    : null;

  const userText =
    typeof firstUser?.content === "string"
      ? firstUser.content
      : Array.isArray(firstUser?.content)
        ? firstUser.content.map((b) => (b && typeof b.text === "string" ? b.text : "")).join("\n")
        : "";

  const conversationKey = sessionKey || (userText ? `cbai:${userText}` : null);

  if (!readHeader(headers, "X-Conversation-ID")) {
    writeHeader(
      headers,
      "X-Conversation-ID",
      conversationKey ? stableUuidFrom(conversationKey) : randomUUID()
    );
  }
  if (!readHeader(headers, "X-Conversation-Request-ID")) {
    writeHeader(headers, "X-Conversation-Request-ID", randomUUID());
  }
  const messageId =
    readHeader(headers, "X-Conversation-Message-ID") ||
    readHeader(headers, "X-Request-ID") ||
    randomUUID();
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

// Các giá trị tool_choice dạng chuỗi mà máy chủ CodeBuddy chấp nhận
const SUPPORTED_TOOL_CHOICES = new Set(["auto", "none", "required"]);

// Quy đổi tool_choice dạng đối tượng của OpenAI/Anthropic về chuỗi CodeBuddy chấp nhận
export function normalizeToolChoice(choice) {
  if (typeof choice === "string") {
    const normalized = choice.trim().toLowerCase();
    if (SUPPORTED_TOOL_CHOICES.has(normalized)) return normalized;
    if (normalized === "any") return "required";
    return null;
  }
  if (!choice || typeof choice !== "object") return null;

  if (choice.type === "none") return "none";
  if (choice.type === "auto") return "auto";
  if (choice.type === "any" || choice.type === "required") return "required";
  // Ép gọi một công cụ cụ thể được quy về "required" vì upstream chỉ nhận chuỗi
  if (choice.type === "function" || choice.type === "tool") return "required";
  return null;
}

// Chuẩn hóa định dạng request body gửi tới máy chủ CodeBuddy
export function transformCodeBuddyRequest(body) {
  const transformed = { ...body };
  transformed.stream = true;

  if (typeof transformed.model === "string") {
    transformed.model = resolveUpstreamModel(transformed.model);
  }

  if ("tool_choice" in transformed) {
    const toolChoice = normalizeToolChoice(transformed.tool_choice);
    if (toolChoice) {
      transformed.tool_choice = toolChoice;
    } else {
      delete transformed.tool_choice;
    }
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
    if (!message || typeof message !== "object" || ["system", "developer"].includes(message.role))
      continue;
    if (message.role === "user" && typeof message.content === "string") {
      transformed.messages.push({ ...message, content: [{ type: "text", text: message.content }] });
    } else {
      transformed.messages.push({ ...message });
    }
  }

  return transformed;
}

// Mã lỗi CodeBuddy báo mô hình đang bận hoặc phải xếp hàng chờ
const BUSY_ERROR_CODES = new Set([6020, 6021, 6022]);
const BUSY_MESSAGE_PATTERN =
  /模型繁忙|繁忙|繁忙度|排队|队列已满|当前使用人数过多|人数较多|负载较高|模型负载|model\s*(?:is\s*)?(?:currently\s*)?busy|server\s*busy|system\s*busy|queue\s*(?:is\s*)?full|too\s*many\s*(?:requests|users)|temporarily\s*unavailable|overloaded|please\s+try\s+again\s+later/i;
const RETRYABLE_HTTP_STATUSES = new Set([500, 502, 503, 504, 529]);

// Đọc số lần thử upstream tối đa từ biến môi trường
function resolveMaxAttempts() {
  const configured = Number(process.env.CODEBUDDY_MAX_ATTEMPTS);
  if (Number.isFinite(configured) && configured >= 1) return Math.floor(configured);
  return 4;
}

// Chờ trong khoảng thời gian chỉ định trước khi thử lại
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Trích xuất khung báo lỗi nằm trong một gói SSE của CodeBuddy
export function extractSseErrorFrame(chunk) {
  if (!chunk || typeof chunk !== "object") return null;
  if (chunk.error) {
    const error = typeof chunk.error === "string" ? { message: chunk.error } : chunk.error;
    return {
      code: error?.code ?? chunk.code,
      msg: error?.message || error?.msg || chunk.msg,
      displayMsg: error?.displayMsg || chunk.displayMsg,
      displayTips: error?.displayTips || chunk.displayTips
    };
  }
  const code =
    typeof chunk.code === "string" && /^\d+$/.test(chunk.code) ? Number(chunk.code) : chunk.code;
  if (!chunk.choices && Number.isFinite(code) && code !== 0 && code !== 200) return chunk;
  if (!chunk.choices && typeof chunk.msg === "string" && BUSY_MESSAGE_PATTERN.test(chunk.msg))
    return chunk;
  return null;
}

// Tìm khung lỗi trong đoạn văn bản SSE đã đọc trước
function findErrorFrameInText(text) {
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) continue;
    const dataStr = line.slice(5).trim();
    if (!dataStr || dataStr === "[DONE]") continue;
    try {
      const frame = extractSseErrorFrame(JSON.parse(dataStr));
      if (frame) return frame;
    } catch {
      // Dòng chưa hoàn chỉnh sẽ được xử lý ở lần đọc kế tiếp
    }
  }
  return null;
}

// Dựng lại luồng phản hồi sau khi đã đọc trước gói dữ liệu đầu tiên
function rebuildResponseStream(response, reader, firstRead) {
  let pendingRead = firstRead;
  const stream = new ReadableStream({
    async pull(controller) {
      const { done, value } = pendingRead ? await pendingRead : await reader.read();
      pendingRead = null;
      if (done) {
        controller.close();
        return;
      }
      controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    }
  });
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers
  });
}

// Đọc trước luồng 200 OK để phát hiện lỗi mô hình bận trả trong thân SSE
async function inspectResponseBody(response, timeoutMs = 8000) {
  if (!response.body) return { response };

  const reader = response.body.getReader();
  const firstRead = reader.read();
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
  });
  const first = await Promise.race([firstRead, timeout]);
  clearTimeout(timer);

  if (first.timedOut) {
    return { response: rebuildResponseStream(response, reader, firstRead) };
  }

  if (first.done) {
    return {
      errorText: JSON.stringify({ msg: "CodeBuddy trả về luồng dữ liệu rỗng" }),
      errorStatus: 502
    };
  }

  const frame = findErrorFrameInText(new TextDecoder().decode(first.value, { stream: true }));
  if (frame) {
    reader.cancel().catch(() => {});
    return { errorText: JSON.stringify(frame), errorFrame: frame, errorStatus: 200 };
  }

  return { response: rebuildResponseStream(response, reader, firstRead) };
}

// Phân tích mã lỗi và diễn giải thông báo từ máy chủ CodeBuddy
export function parseCodeBuddyError(status, bodyText) {
  if (bodyText) {
    try {
      const data = JSON.parse(bodyText);
      const msg = data?.msg || data?.message || data?.error?.message || "";
      const displayMsg = data?.displayMsg?.en || data?.displayMsg?.zh || "";
      const displayTip = data?.displayTips?.en || data?.displayTips?.zh || "";
      const rawCode = data?.code ?? data?.error?.code;
      const code = typeof rawCode === "string" && /^\d+$/.test(rawCode) ? Number(rawCode) : rawCode;

      if (code === 6004 || /超出频率限制|frequency limit|限额/i.test(msg)) {
        let resetsAtMs = null;
        const match = /(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})(?:\s*UTC\+?([0-9:]+))?/i.exec(msg);
        if (match) {
          const tz = match[3]
            ? match[3].includes(":")
              ? match[3].startsWith("+")
                ? match[3]
                : `+${match[3]}`
              : `+${match[3].padStart(2, "0")}:00`
            : "+08:00";
          const resetDate = new Date(`${match[1]}T${match[2]}${tz}`);
          if (!Number.isNaN(resetDate.getTime())) resetsAtMs = resetDate.getTime();
        }
        return {
          status: 429,
          code: 6004,
          retryable: false,
          resetsAtMs,
          retryAfterMs: resetsAtMs ? Math.max(0, resetsAtMs - Date.now()) : null,
          message: msg || "CodeBuddy frequency limit (6004)"
        };
      }
      if (code === 11128 && /conversation id missing/i.test(msg)) {
        return {
          status: 400,
          code,
          retryable: false,
          message: `CodeBuddy channel verification failed (11128 "conversation id missing"). ${displayTip || msg}`
        };
      }
      if (code === 11140 || /restricted|unusual activity|异常行为/i.test(displayMsg)) {
        return {
          status: 403,
          code: 11140,
          retryable: false,
          message: `CodeBuddy (11140): ${displayMsg || "Your account has been restricted due to unusual activity"}. (${displayTip || "Please appeal or use a non-restricted account"})`
        };
      }
      if (BUSY_ERROR_CODES.has(code) || BUSY_MESSAGE_PATTERN.test(`${msg} ${displayMsg}`)) {
        return {
          status: 529,
          code,
          retryable: true,
          message: `CodeBuddy model is busy (${code || "queue"}): ${displayMsg || msg || "please retry shortly"}`
        };
      }
      return {
        status: status === 200 ? 502 : status,
        code,
        retryable: status === 200 ? true : RETRYABLE_HTTP_STATUSES.has(status),
        message: displayMsg ? `${msg}: ${displayMsg}` : msg || `HTTP ${status}: ${bodyText}`
      };
    } catch {}
  }
  const effectiveStatus = status === 200 ? 502 : status;
  return {
    status: effectiveStatus,
    retryable: RETRYABLE_HTTP_STATUSES.has(effectiveStatus),
    message: bodyText || `HTTP ${status}`
  };
}

// Xác định lỗi upstream có được phép thử lại hay không
export function shouldRetryUpstream(status, parsed) {
  if (parsed?.retryable === true) return true;
  if (parsed?.retryable === false) return false;
  return RETRYABLE_HTTP_STATUSES.has(status);
}

// Tính thời gian chờ trước lần thử lại kế tiếp theo cấp số nhân
export function resolveRetryDelayMs(attempt, retryAfterMs = 0) {
  if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) return Math.min(retryAfterMs, 10000);
  return Math.min(600 * 2 ** Math.max(0, attempt - 1), 5000);
}

// Gửi yêu cầu HTTP đến CodeBuddy, tự thử lại khi mô hình bận hoặc lỗi tạm thời
export async function callCodeBuddyUpstream(openAIBody) {
  const config = CODEBUDDY_GLOBAL;
  const transformedBody = transformCodeBuddyRequest(openAIBody);
  const headers = buildHeaders("", true, openAIBody);
  const maxAttempts = resolveMaxAttempts();
  const model = openAIBody?.model || config.defaultModel;
  let token = await getValidAccessToken();
  let refreshed = false;
  let lastResult = null;

  if (!token) {
    return {
      ok: false,
      status: 401,
      errorText: JSON.stringify({ msg: "Chưa đăng nhập tài khoản CodeBuddy Global" })
    };
  }

  const executeFetch = async (authToken) => {
    headers["Authorization"] = `Bearer ${authToken}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);
    try {
      return await fetch(config.chatUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(transformedBody),
        signal: controller.signal
      });
    } finally {
      clearTimeout(timer);
    }
  };

  let attemptsMade = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    attemptsMade = attempt;
    const startedAt = Date.now();
    try {
      let response = await executeFetch(token);
      if (response.status === 401 && !refreshed) {
        refreshed = true;
        try {
          const next = await refreshOAuthToken();
          token = next.accessToken;
          response = await executeFetch(token);
        } catch (err) {
          logWarn("Upstream", `Làm mới token thất bại: ${err.message}`);
        }
      }

      if (!response.ok) {
        const errorText = await response.text();
        const parsed = parseCodeBuddyError(response.status, errorText);
        lastResult = { ok: false, status: parsed.status, errorText, parsed };
        logWarn(
          "Upstream",
          `${model} · lần ${attempt}/${maxAttempts} · HTTP ${response.status} · ${shorten(parsed.message, 160)}`
        );
      } else {
        const inspected = await inspectResponseBody(response);
        if (inspected.errorText) {
          const parsed = parseCodeBuddyError(inspected.errorStatus || 200, inspected.errorText);
          lastResult = { ok: false, status: parsed.status, errorText: inspected.errorText, parsed };
          logWarn(
            "Upstream",
            `${model} · lần ${attempt}/${maxAttempts} · lỗi trong luồng SSE · ${shorten(parsed.message, 160)}`
          );
        } else {
          logInfo(
            "Upstream",
            `${model} · lần ${attempt}/${maxAttempts} · 200 OK · ${Date.now() - startedAt}ms`
          );
          return { ok: true, response: inspected.response, attempts: attempt };
        }
      }
    } catch (err) {
      const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
      const message = timedOut ? "CodeBuddy không phản hồi sau 120 giây" : err.message;
      const parsed = {
        status: timedOut ? 504 : 502,
        retryable: true,
        message: `Không kết nối được CodeBuddy: ${message}`
      };
      lastResult = {
        ok: false,
        status: parsed.status,
        errorText: JSON.stringify({ msg: message }),
        parsed
      };
      logWarn("Upstream", `${model} · lần ${attempt}/${maxAttempts} · ${message}`);
    }

    if (attempt >= maxAttempts || !shouldRetryUpstream(lastResult.status, lastResult.parsed)) break;
    const delayMs = resolveRetryDelayMs(attempt, lastResult.parsed?.retryAfterMs);
    logInfo("Upstream", `${model} · thử lại sau ${delayMs}ms`);
    await sleep(delayMs);
  }

  return { ...lastResult, ok: false, attempts: attemptsMade };
}

// Kiểm tra giá trị finish_reason có phải chuỗi không rỗng
export function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

// Danh sách lý do kết thúc hợp lệ theo chuẩn OpenAI
const VALID_FINISH_REASONS = new Set([
  "stop",
  "length",
  "tool_calls",
  "content_filter",
  "function_call"
]);

// Chuẩn hóa lý do kết thúc về tập giá trị hợp lệ của OpenAI, mặc định "stop"
export function normalizeFinishReason(value) {
  return isNonEmptyString(value) && VALID_FINISH_REASONS.has(value.trim()) ? value.trim() : "stop";
}

// Chuẩn hóa finish_reason của một gói SSE: rỗng hoặc không hợp lệ thành null
export function normalizeChunkFinishReason(value) {
  if (!isNonEmptyString(value)) return null;
  const normalized = value.trim();
  return VALID_FINISH_REASONS.has(normalized) ? normalized : "stop";
}

// Các trường phụ không thuộc chuẩn OpenAI mà CodeBuddy gắn vào mỗi delta
const NON_STANDARD_DELTA_FIELDS = ["function_call", "refusal", "extra_fields"];

// Làm sạch một delta: bỏ tool_calls rỗng, thêm index còn thiếu, xoá trường không chuẩn
function normalizeDelta(delta) {
  if (!delta || typeof delta !== "object") return false;
  let changed = false;

  for (const field of NON_STANDARD_DELTA_FIELDS) {
    if (!(field in delta)) continue;
    const value = delta[field];
    const isEmpty =
      value === null ||
      value === undefined ||
      value === "" ||
      (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);
    if (isEmpty) {
      delete delta[field];
      changed = true;
    }
  }

  if (Array.isArray(delta.tool_calls)) {
    if (delta.tool_calls.length === 0) {
      delete delta.tool_calls;
      changed = true;
    } else {
      delta.tool_calls.forEach((call, position) => {
        if (!call || typeof call !== "object") return;
        if (!Number.isInteger(call.index)) {
          call.index = position;
          changed = true;
        }
        if (call.function && typeof call.function === "object" && call.function.name === "") {
          delete call.function.name;
          changed = true;
        }
        if (
          call.function &&
          typeof call.function === "object" &&
          Object.keys(call.function).length === 0
        ) {
          delete call.function;
          changed = true;
        }
        if (call.id === "" || call.id === null) {
          delete call.id;
          changed = true;
        }
      });
    }
  }

  return changed;
}

// Chuyển một khung SSE upstream thành khung đã chuẩn hóa, trả null nếu không đổi
export function normalizeSseDataLine(dataStr) {
  let chunk;
  try {
    chunk = JSON.parse(dataStr);
  } catch {
    return null;
  }
  if (!Array.isArray(chunk?.choices)) return null;

  let changed = false;
  for (const choice of chunk.choices) {
    if (!choice || typeof choice !== "object") continue;
    const raw = choice.finish_reason;
    const normalized = normalizeChunkFinishReason(raw);
    if (raw !== normalized) {
      choice.finish_reason = normalized;
      changed = true;
    }
    if (normalizeDelta(choice.delta)) changed = true;
  }
  return changed ? JSON.stringify(chunk) : null;
}

// Ánh xạ mã trạng thái lỗi sang loại lỗi chuẩn Anthropic
export function mapAnthropicErrorType(status) {
  if (status === 529 || status === 502 || status === 503 || status === 504)
    return "overloaded_error";
  if (status === 429) return "rate_limit_error";
  if (status === 401) return "authentication_error";
  if (status === 403) return "permission_error";
  if (status === 404) return "not_found_error";
  if (status === 400 || status === 413 || status === 422) return "invalid_request_error";
  return "api_error";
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
        const errorFrame = extractSseErrorFrame(chunk);
        if (errorFrame) {
          const parsed = parseCodeBuddyError(200, JSON.stringify(errorFrame));
          logWarn("Aggregate", `Lỗi trong luồng SSE: ${shorten(parsed.message)}`);
          const error = new Error(parsed.message);
          error.status = parsed.status;
          error.retryable = parsed.retryable;
          error.resetsAtMs = parsed.resetsAtMs;
          throw error;
        }
        if (chunk.id) completionId = chunk.id;
        if (chunk.created) created = chunk.created;
        if (chunk.usage) usage = chunk.usage;

        const choice = chunk.choices?.[0];
        if (choice) {
          if (isNonEmptyString(choice.finish_reason)) finishReason = choice.finish_reason;
          const delta = choice.delta;
          if (delta) {
            if (delta.content) fullContent += delta.content;
            if (delta.reasoning_content) fullReasoning += delta.reasoning_content;
            if (Array.isArray(delta.tool_calls)) {
              for (const tc of delta.tool_calls) {
                const idx = tc.index ?? 0;
                if (!toolCallsMap.has(idx)) {
                  toolCallsMap.set(idx, {
                    id: tc.id || `call_${randomUUID().slice(0, 8)}`,
                    type: "function",
                    function: { name: "", arguments: "" }
                  });
                }
                const target = toolCallsMap.get(idx);
                if (tc.id) target.id = tc.id;
                if (tc.function?.name) target.function.name += tc.function.name;
                if (tc.function?.arguments) target.function.arguments += tc.function.arguments;
              }
            }
          }
        }
      } catch (err) {
        if (err?.status) throw err;
      }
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
        finish_reason: normalizeFinishReason(finishReason)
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
    const parsed = upstream.parsed || parseCodeBuddyError(upstream.status, upstream.errorText);
    res.status(parsed.status);
    res.setHeader("x-should-retry", parsed.retryable ? "true" : "false");
    if (parsed.retryAfterMs) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(parsed.retryAfterMs / 1000))));
    }
    logWarn(
      "Proxy",
      `OpenAI ${req.path} · HTTP ${parsed.status} · ${shorten(parsed.message, 160)}`
    );
    return res.json({
      error: {
        message: parsed.message,
        type: parsed.status === 529 ? "server_error" : "upstream_error",
        code: parsed.code || parsed.status
      }
    });
  }

  const response = upstream.response;
  if (!response.body) {
    res.setHeader("x-should-retry", "true");
    return res.status(502).json({
      error: { message: "Không nhận được luồng dữ liệu từ CodeBuddy", type: "bad_gateway" }
    });
  }

  if (clientWantsStream) {
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = "";
    req.on("close", () => {
      reader.cancel().catch(() => {});
    });

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
        const lines = sseBuffer.split("\n");
        sseBuffer = lines.pop() || "";
        for (const rawLine of lines) {
          const trimmed = rawLine.trim();
          if (!trimmed.startsWith("data:")) {
            res.write(rawLine + "\n");
            continue;
          }
          const dataStr = trimmed.slice(5).trim();
          const rewritten = dataStr && dataStr !== "[DONE]" ? normalizeSseDataLine(dataStr) : null;
          res.write(rewritten ? `data: ${rewritten}\n` : rawLine + "\n");
        }
      }
      if (sseBuffer) res.write(sseBuffer);
    } catch (err) {
      logWarn("Proxy", `Ngắt kết nối truyền dữ liệu stream: ${err.message}`);
    } finally {
      res.end();
    }
  } else {
    try {
      const jsonResponse = await aggregateSseStream(
        response.body,
        requestedBody.model || "glm-5.2"
      );
      res.json(jsonResponse);
    } catch (err) {
      const status = err?.status || 502;
      logWarn(
        "Proxy",
        `Tổng hợp phản hồi thất bại · HTTP ${status} · ${shorten(err.message, 160)}`
      );
      res.status(status);
      res.setHeader("x-should-retry", err?.retryable === true ? "true" : "false");
      if (err?.resetsAtMs) {
        res.setHeader(
          "Retry-After",
          String(Math.max(1, Math.ceil((err.resetsAtMs - Date.now()) / 1000)))
        );
      }
      res.json({
        error: {
          message: `Lỗi tổng hợp phản hồi: ${err.message}`,
          type: status === 529 ? "server_error" : "aggregation_error",
          code: status
        }
      });
    }
  }
}
