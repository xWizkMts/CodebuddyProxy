import test from "node:test";
import assert from "node:assert";
import {
  withConversationHeaders,
  buildHeaders,
  transformCodeBuddyRequest,
  parseCodeBuddyError,
  extractSseErrorFrame,
  shouldRetryUpstream,
  resolveRetryDelayMs,
  aggregateSseStream,
  mapAnthropicErrorType,
  normalizeToolChoice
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
  const rateLimitErr = parseCodeBuddyError(
    400,
    JSON.stringify({ code: 6004, msg: "超出频率限制" })
  );
  assert.strictEqual(rateLimitErr.status, 429);
  assert.strictEqual(rateLimitErr.retryable, false);

  const convErr = parseCodeBuddyError(
    400,
    JSON.stringify({ code: 11128, msg: "conversation id missing" })
  );
  assert.strictEqual(convErr.status, 400);
  assert.ok(convErr.message.includes("11128"));

  const restrictedErr = parseCodeBuddyError(
    403,
    JSON.stringify({ code: 11140, displayMsg: { en: "Your account has been restricted" } })
  );
  assert.strictEqual(restrictedErr.status, 403);
  assert.ok(restrictedErr.message.includes("11140"));
});

// Kiểm tra lỗi mô hình bận được quy về 529 và cho phép thử lại
test("Lỗi mô hình bận của CodeBuddy được quy về 529", () => {
  for (const code of [6020, 6021, 6022]) {
    const parsed = parseCodeBuddyError(400, JSON.stringify({ code, msg: "系统繁忙，请稍后重试" }));
    assert.strictEqual(parsed.status, 529);
    assert.strictEqual(parsed.retryable, true);
    assert.strictEqual(parsed.code, code);
  }

  const byText = parseCodeBuddyError(
    400,
    JSON.stringify({ code: 11101, msg: "The model is busy, please retry later" })
  );
  assert.strictEqual(byText.status, 529);
  assert.strictEqual(byText.retryable, true);

  const queueFull = extractSseErrorFrame({ code: 6021, msg: "queue is full" });
  assert.ok(queueFull);
  assert.strictEqual(parseCodeBuddyError(200, JSON.stringify(queueFull)).status, 529);
});

// Kiểm tra lỗi 6004 trích xuất thời điểm đặt lại hạn mức
test("Lỗi 6004 trích xuất thời điểm đặt lại hạn mức", () => {
  const parsed = parseCodeBuddyError(
    400,
    JSON.stringify({
      code: 6004,
      msg: "超出频率限制，请于 2026-10-26 14:30:00 UTC+8 后再试"
    })
  );
  assert.strictEqual(parsed.status, 429);
  assert.strictEqual(parsed.retryable, false);
  assert.strictEqual(parsed.resetsAtMs, Date.parse("2026-10-26T14:30:00+08:00"));
  assert.ok(Number.isFinite(parsed.retryAfterMs));
});

// Kiểm tra nhận diện khung lỗi nằm trong luồng SSE
test("Nhận diện khung lỗi trong luồng SSE", () => {
  assert.strictEqual(extractSseErrorFrame({ choices: [{ delta: { content: "ok" } }] }), null);
  assert.strictEqual(extractSseErrorFrame({ code: 0, msg: "success" }), null);

  const errorFrame = extractSseErrorFrame({ error: { code: 6022, message: "模型繁忙" } });
  assert.strictEqual(errorFrame.code, 6022);
  assert.strictEqual(errorFrame.msg, "模型繁忙");
});

// Kiểm tra quyết định thử lại và thời gian chờ động
test("Quyết định thử lại và thời gian chờ động", () => {
  assert.strictEqual(shouldRetryUpstream(529, { retryable: true }), true);
  assert.strictEqual(shouldRetryUpstream(429, { retryable: false }), false);
  assert.strictEqual(shouldRetryUpstream(503, undefined), true);
  assert.strictEqual(shouldRetryUpstream(400, undefined), false);

  assert.strictEqual(resolveRetryDelayMs(1), 600);
  assert.strictEqual(resolveRetryDelayMs(2), 1200);
  assert.strictEqual(resolveRetryDelayMs(10), 5000);
  assert.strictEqual(resolveRetryDelayMs(1, 3000), 3000);
  assert.strictEqual(resolveRetryDelayMs(1, 60000), 10000);

  assert.strictEqual(mapAnthropicErrorType(529), "overloaded_error");
  assert.strictEqual(mapAnthropicErrorType(429), "rate_limit_error");
});

// Kiểm tra tổng hợp luồng ném lỗi khi gặp khung báo bận
test("Tổng hợp luồng ném lỗi khi gặp khung báo bận", async () => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"code":6021,"msg":"模型繁忙"}\n\n'));
      controller.close();
    }
  });

  await assert.rejects(
    () => aggregateSseStream(stream, "glm-5.2"),
    (err) => err.status === 529 && err.retryable === true
  );
});

import {
  resolveUpstreamModel,
  normalizeFinishReason,
  normalizeSseDataLine
} from "../src/executor.js";

// Tạo luồng SSE giả từ các gói dữ liệu OpenAI
function createStreamFromChunks(chunks) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      }
      controller.close();
    }
  });
}

// Kiểm tra finish_reason rỗng hoặc không hợp lệ được chuẩn hóa về "stop"
test("Chuẩn hóa finish_reason rỗng hoặc không hợp lệ về stop", async () => {
  assert.strictEqual(normalizeFinishReason(""), "stop");
  assert.strictEqual(normalizeFinishReason("  "), "stop");
  assert.strictEqual(normalizeFinishReason(null), "stop");
  assert.strictEqual(normalizeFinishReason(undefined), "stop");
  assert.strictEqual(normalizeFinishReason("null"), "stop");
  assert.strictEqual(normalizeFinishReason("end_turn"), "stop");
  assert.strictEqual(normalizeFinishReason("tool_calls"), "tool_calls");
  assert.strictEqual(normalizeFinishReason("stop"), "stop");

  const out = await aggregateSseStream(
    createStreamFromChunks([
      { id: "c1", choices: [{ index: 0, delta: { content: "Chào" }, finish_reason: "" }] },
      { id: "c1", choices: [{ index: 0, delta: { content: " bạn" }, finish_reason: " " }] }
    ]),
    "grok-4"
  );
  assert.strictEqual(out.choices[0].finish_reason, "stop");

  const invalid = await aggregateSseStream(
    createStreamFromChunks([
      { id: "c2", choices: [{ index: 0, delta: { content: "x" }, finish_reason: "end_turn" }] }
    ]),
    "grok-4"
  );
  assert.strictEqual(invalid.choices[0].finish_reason, "stop");

  const tool = await aggregateSseStream(
    createStreamFromChunks([
      { id: "c3", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }
    ]),
    "grok-4"
  );
  assert.strictEqual(tool.choices[0].finish_reason, "tool_calls");
});

// Kiểm tra khung SSE stream được chuẩn hóa finish_reason rỗng thành null
test("Chuẩn hóa finish_reason trong khung SSE stream", () => {
  const empty = normalizeSseDataLine(
    JSON.stringify({ choices: [{ index: 0, delta: { content: "x" }, finish_reason: "" }] })
  );
  assert.strictEqual(JSON.parse(empty).choices[0].finish_reason, null);

  const blank = normalizeSseDataLine(
    JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: " " }] })
  );
  assert.strictEqual(JSON.parse(blank).choices[0].finish_reason, null);

  const invalid = normalizeSseDataLine(
    JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "end_turn" }] })
  );
  assert.strictEqual(JSON.parse(invalid).choices[0].finish_reason, "stop");

  const keep = normalizeSseDataLine(
    JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
  );
  assert.strictEqual(keep, null);

  assert.strictEqual(
    normalizeSseDataLine(
      JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: null }] })
    ),
    null
  );
  assert.strictEqual(normalizeSseDataLine(JSON.stringify({ usage: { prompt_tokens: 1 } })), null);
  assert.strictEqual(normalizeSseDataLine("{bad json"), null);
});

// Kiểm tra dọn tool_calls rỗng và trường phụ không chuẩn trong khung SSE
test("Dọn tool_calls rỗng và trường phụ trong khung SSE", () => {
  const empty = normalizeSseDataLine(
    JSON.stringify({
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            content: "",
            reasoning_content: "",
            function_call: { name: "", arguments: "" },
            refusal: "",
            tool_calls: [],
            extra_fields: null
          },
          finish_reason: null
        }
      ]
    })
  );
  const emptyDelta = JSON.parse(empty).choices[0].delta;
  assert.strictEqual(emptyDelta.tool_calls, undefined);
  assert.strictEqual(emptyDelta.refusal, undefined);
  assert.strictEqual(emptyDelta.extra_fields, undefined);
  assert.strictEqual(emptyDelta.role, "assistant");

  const noIndex = normalizeSseDataLine(
    JSON.stringify({
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              { id: "call_1", type: "function", function: { name: "Read", arguments: "{}" } }
            ]
          },
          finish_reason: null
        }
      ]
    })
  );
  assert.strictEqual(JSON.parse(noIndex).choices[0].delta.tool_calls[0].index, 0);

  const emptyName = normalizeSseDataLine(
    JSON.stringify({
      choices: [
        {
          index: 0,
          delta: { tool_calls: [{ index: 0, function: { name: "", arguments: '{"' } }] },
          finish_reason: null
        }
      ]
    })
  );
  const cleanedCall = JSON.parse(emptyName).choices[0].delta.tool_calls[0];
  assert.strictEqual(cleanedCall.function.name, undefined);
  assert.strictEqual(cleanedCall.function.arguments, '{"');

  const final = normalizeSseDataLine(
    JSON.stringify({
      choices: [{ index: 0, delta: { tool_calls: [] }, finish_reason: "tool_calls" }]
    })
  );
  assert.strictEqual(JSON.parse(final).choices[0].finish_reason, "tool_calls");
  assert.strictEqual(JSON.parse(final).choices[0].delta.tool_calls, undefined);
});

// Kiểm tra quy đổi tool_choice về chuỗi mà CodeBuddy chấp nhận
test("Quy đổi tool_choice dạng đối tượng về chuỗi CodeBuddy chấp nhận", () => {
  assert.strictEqual(normalizeToolChoice("auto"), "auto");
  assert.strictEqual(normalizeToolChoice("none"), "none");
  assert.strictEqual(normalizeToolChoice("required"), "required");
  assert.strictEqual(normalizeToolChoice("any"), "required");
  assert.strictEqual(normalizeToolChoice({ type: "auto" }), "auto");
  assert.strictEqual(normalizeToolChoice({ type: "none" }), "none");
  assert.strictEqual(normalizeToolChoice({ type: "any" }), "required");
  assert.strictEqual(normalizeToolChoice({ type: "tool", name: "Read" }), "required");
  assert.strictEqual(
    normalizeToolChoice({ type: "function", function: { name: "Read" } }),
    "required"
  );
  assert.strictEqual(normalizeToolChoice(undefined), null);
  assert.strictEqual(normalizeToolChoice(null), null);
  assert.strictEqual(normalizeToolChoice("không-hợp-lệ"), null);
});

// Kiểm tra transform gửi tool_choice dạng chuỗi và loại bỏ giá trị không hỗ trợ
test("Chuyển yêu cầu giữ tool_choice dạng chuỗi khi gọi CodeBuddy", () => {
  const forced = transformCodeBuddyRequest({
    model: "glm-5.2",
    messages: [{ role: "user", content: "Xin chào" }],
    tools: [{ type: "function", function: { name: "Read", parameters: {} } }],
    tool_choice: { type: "function", function: { name: "Read" } }
  });
  assert.strictEqual(forced.tool_choice, "required");

  const unsupported = transformCodeBuddyRequest({
    model: "glm-5.2",
    messages: [{ role: "user", content: "Xin chào" }],
    tool_choice: { type: "không-hợp-lệ" }
  });
  assert.strictEqual("tool_choice" in unsupported, false);
});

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
