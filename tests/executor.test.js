import test from "node:test";
import assert from "node:assert";
import {
  withConversationHeaders,
  buildHeaders,
  transformCodeBuddyRequest,
  parseCodeBuddyError
} from "../src/executor.js";

// Kiểm tra việc tạo header định danh hội thoại cho CodeBuddy Global
test("Tạo đầy đủ họ header X-Conversation-* cho CodeBuddy Global", () => {
  const body = {
    model: "glm-5.2",
    session_id: "test-session-12345",
    messages: [{ role: "user", content: "Viết đoạn mã JavaScript" }]
  };

  const headers = withConversationHeaders({}, body);
  assert.ok(headers["X-Conversation-ID"]);
  assert.ok(headers["X-Conversation-Request-ID"]);
  assert.ok(headers["X-Conversation-Message-ID"]);
  assert.ok(headers["X-Request-ID"]);
  assert.strictEqual(headers["X-Conversation-Message-ID"], headers["X-Request-ID"]);
});

// Kiểm tra hàm buildHeaders khớp định dạng chuẩn của 9router
test("buildHeaders chứa đầy đủ các header theo dõi và token xác thực", () => {
  const body = { messages: [{ role: "user", content: "Xin chào" }] };
  const headers = buildHeaders("test-token", true, body);

  assert.strictEqual(headers["Authorization"], "Bearer test-token");
  assert.strictEqual(headers["Content-Type"], "application/json");
  assert.strictEqual(headers["Accept"], "text/event-stream");
  assert.strictEqual(headers["User-Agent"], "IDE/2.108.1 CodeBuddy/2.108.1");
  assert.strictEqual(headers["X-Product"], "SaaS");
  assert.strictEqual(headers["X-IDE-Type"], "IDE");
  assert.strictEqual(headers["X-IDE-Name"], "IDE");
  assert.strictEqual(headers["x-requested-with"], "XMLHttpRequest");
  assert.strictEqual(headers["x-codebuddy-request"], "1");
  assert.ok(headers["X-Conversation-ID"]);
  assert.ok(headers["X-Conversation-Request-ID"]);
  assert.ok(headers["X-Conversation-Message-ID"]);
});

// Kiểm tra chuẩn hóa yêu cầu và loại bỏ tiền tố mô hình
test("Chuẩn hóa định dạng request cho CodeBuddy Global", () => {
  const body = {
    model: "cbai/glm-5.2",
    stream: false,
    reasoning_effort: "medium",
    messages: [
      { role: "system", content: "Chỉ dẫn hệ thống cũ" },
      { role: "user", content: "Xin chào" }
    ]
  };

  const transformed = transformCodeBuddyRequest(body);
  assert.strictEqual(transformed.stream, true);
  assert.strictEqual(transformed.model, "glm-5.2");
  assert.strictEqual(transformed.reasoning_summary, "auto");
  assert.strictEqual(transformed.messages[0].role, "system");
  assert.strictEqual(transformed.messages[0].content, "You are CodeBuddy Code.");
  assert.strictEqual(transformed.messages[1].role, "user");
  assert.deepStrictEqual(transformed.messages[1].content, [{ type: "text", text: "Xin chào" }]);
});

// Kiểm tra phân tích mã lỗi từ CodeBuddy
test("Phân tích đúng các mã lỗi đặc thù của CodeBuddy", () => {
  const rateLimitErr = parseCodeBuddyError(400, JSON.stringify({ code: 6004, msg: "超出频率限制" }));
  assert.strictEqual(rateLimitErr.status, 429);

  const convErr = parseCodeBuddyError(400, JSON.stringify({ code: 11128, msg: "conversation id missing" }));
  assert.strictEqual(convErr.status, 400);
  assert.ok(convErr.message.includes("11128"));

  const restrictedErr = parseCodeBuddyError(403, JSON.stringify({ code: 11140, displayMsg: { en: "Your account has been restricted" } }));
  assert.strictEqual(restrictedErr.status, 403);
  assert.ok(restrictedErr.message.includes("11140"));
});

import { resolveUpstreamModel } from "../src/executor.js";

// Kiểm tra ánh xạ model Claude Code sang model CodeBuddy phù hợp
test("Ánh xạ model Claude Code sang model CodeBuddy", () => {
  assert.strictEqual(resolveUpstreamModel("glm-5.2"), "glm-5.2");
  assert.strictEqual(resolveUpstreamModel("codebuddy/claude-glm-5.2"), "glm-5.2");
  assert.strictEqual(resolveUpstreamModel("cbai/kimi-k2.7"), "kimi-k2.7");
  assert.strictEqual(resolveUpstreamModel("claude-sonnet-4-5-20250929"), "glm-5.2");
  assert.strictEqual(resolveUpstreamModel("claude-opus-4-5[1m]"), "glm-5.2");
  assert.strictEqual(resolveUpstreamModel("opus"), "glm-5.2");
  assert.strictEqual(resolveUpstreamModel(""), "glm-5.2");
});
