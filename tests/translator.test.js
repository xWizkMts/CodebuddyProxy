import test from "node:test";
import assert from "node:assert";
import { EventEmitter } from "node:events";
import {
  translateClaudeToOpenAI,
  translateOpenAIToClaudeJson,
  streamOpenAIToClaudeSse,
  estimateAnthropicInputTokens
} from "../src/translator.js";

// Kiểm tra chuyển đổi từ định dạng Anthropic sang OpenAI
test("Chuyển đổi yêu cầu từ Claude sang OpenAI chuẩn xác", () => {
  const claudeReq = {
    model: "claude-3-7-sonnet-20250219",
    system: "Bạn là một lập trình viên giỏi.",
    messages: [
      { role: "user", content: "Xin chào" },
      { role: "assistant", content: "Chào bạn!" },
      {
        role: "user",
        content: [{ type: "text", text: "Kiểm tra khối dữ liệu" }]
      }
    ],
    max_tokens: 1024,
    temperature: 0.7
  };

  const openAIReq = translateClaudeToOpenAI(claudeReq);
  assert.strictEqual(openAIReq.model, "claude-3-7-sonnet-20250219");
  assert.strictEqual(openAIReq.max_tokens, 1024);
  assert.strictEqual(openAIReq.temperature, 0.7);
  assert.strictEqual(openAIReq.messages[0].role, "system");
  assert.strictEqual(openAIReq.messages[0].content, "Bạn là một lập trình viên giỏi.");
  assert.strictEqual(openAIReq.messages[1].role, "user");
  assert.strictEqual(openAIReq.messages[1].content, "Xin chào");
  assert.strictEqual(openAIReq.messages[2].role, "assistant");
  assert.strictEqual(openAIReq.messages[3].role, "user");
  assert.strictEqual(openAIReq.messages[3].content, "Kiểm tra khối dữ liệu");
});

// Kiểm tra chuyển đổi phản hồi từ OpenAI sang Anthropic JSON
test("Chuyển đổi phản hồi từ OpenAI sang Anthropic chuẩn xác", () => {
  const openAIRes = {
    id: "chatcmpl-test-123",
    model: "glm-5.2",
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: "Xin chào, tôi là mô hình AI."
        },
        finish_reason: "stop"
      }
    ],
    usage: {
      prompt_tokens: 15,
      completion_tokens: 25,
      total_tokens: 40
    }
  };

  const claudeRes = translateOpenAIToClaudeJson(openAIRes);
  assert.strictEqual(claudeRes.type, "message");
  assert.strictEqual(claudeRes.role, "assistant");
  assert.strictEqual(claudeRes.stop_reason, "end_turn");
  assert.strictEqual(claudeRes.content[0].type, "text");
  assert.strictEqual(claudeRes.content[0].text, "Xin chào, tôi là mô hình AI.");
  assert.strictEqual(claudeRes.usage.input_tokens, 15);
  assert.strictEqual(claudeRes.usage.output_tokens, 25);
});

// Tạo phản hồi HTTP giả để thu thập dữ liệu SSE
function createMockResponse() {
  const emitter = new EventEmitter();
  const chunks = [];
  return {
    writableEnded: false,
    destroyed: false,
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
    flushHeaders() {},
    write(chunk) {
      chunks.push(String(chunk));
      return true;
    },
    end() {
      this.writableEnded = true;
    },
    on(event, handler) {
      emitter.on(event, handler);
    },
    output() {
      return chunks.join("");
    }
  };
}

// Tạo luồng SSE OpenAI giả từ danh sách gói dữ liệu
function createSseStream(chunks) {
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

// Tách các sự kiện SSE trong phản hồi giả
function parseSseEvents(output) {
  return output
    .split("\n\n")
    .filter(Boolean)
    .map((block) => {
      const lines = block.split("\n");
      return {
        event: lines[0].replace("event: ", ""),
        data: JSON.parse(lines[1].replace("data: ", ""))
      };
    });
}

// Kiểm tra thứ tự tool_result trước nội dung người dùng và ánh xạ tool_choice
test("Chuyển tool_result và tool_choice sang định dạng OpenAI đúng thứ tự", () => {
  const body = {
    model: "claude-sonnet-4-5",
    system: [{ type: "text", text: "x-anthropic-billing-header: abc\nBạn là trợ lý." }],
    tool_choice: { type: "any" },
    stop_sequences: ["STOP"],
    messages: [
      {
        role: "assistant",
        content: [
          { type: "text", text: "Gọi công cụ" },
          { type: "tool_use", id: "tool-1", name: "Read", input: { file_path: "/tmp/a" } }
        ]
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "tool-1", content: "nội dung tệp" },
          { type: "text", text: "Tiếp tục" }
        ]
      }
    ]
  };

  const result = translateClaudeToOpenAI(body);
  assert.strictEqual(result.messages[0].content, "Bạn là trợ lý.");
  assert.strictEqual(result.messages[1].content, "Gọi công cụ");
  assert.strictEqual(result.messages[1].tool_calls[0].function.name, "Read");
  assert.strictEqual(result.messages[2].role, "tool");
  assert.strictEqual(result.messages[2].content, "nội dung tệp");
  assert.strictEqual(result.messages[3].role, "user");
  assert.strictEqual(result.messages[3].content, "Tiếp tục");
  assert.strictEqual(result.tool_choice, "required");
  assert.deepStrictEqual(result.stop, ["STOP"]);
});

// Kiểm tra tự bổ sung phản hồi cho tool_call bị thiếu
test("Bổ sung phản hồi giả cho tool_call chưa được trả lời", () => {
  const result = translateClaudeToOpenAI({
    messages: [
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "tool-1", name: "Read", input: {} },
          { type: "tool_use", id: "tool-2", name: "Bash", input: {} }
        ]
      },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "tool-1", content: "xong" }]
      }
    ]
  });

  const toolMessages = result.messages.filter((msg) => msg.role === "tool");
  assert.strictEqual(toolMessages.length, 2);
  assert.strictEqual(toolMessages[1].tool_call_id, "tool-2");
  assert.strictEqual(toolMessages[1].content, "[No response received]");
});

// Kiểm tra chuyển ảnh base64 sang image_url
test("Chuyển ảnh Anthropic sang image_url chuẩn OpenAI", () => {
  const result = translateClaudeToOpenAI({
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "Xem ảnh" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "YWJj" } }
        ]
      }
    ]
  });

  assert.strictEqual(result.messages[0].content[0].text, "Xem ảnh");
  assert.strictEqual(result.messages[0].content[1].type, "image_url");
  assert.strictEqual(result.messages[0].content[1].image_url.url, "data:image/png;base64,YWJj");
});

// Kiểm tra phản hồi JSON giữ model gốc và lý do kết thúc max_tokens
test("Phản hồi JSON giữ model được yêu cầu và ánh xạ max_tokens", () => {
  const result = translateOpenAIToClaudeJson(
    {
      id: "chatcmpl-1",
      model: "glm-5.2",
      choices: [{ message: { content: "một phần" }, finish_reason: "length" }],
      usage: { prompt_tokens: 5, completion_tokens: 9 }
    },
    "claude-sonnet-4-5"
  );

  assert.strictEqual(result.model, "claude-sonnet-4-5");
  assert.strictEqual(result.stop_reason, "max_tokens");
  assert.strictEqual(result.usage.input_tokens, 5);
  assert.strictEqual(result.usage.output_tokens, 9);
});

// Kiểm tra phản hồi có finish_reason rỗng vẫn ánh xạ thành end_turn
test("Anthropic không nhận finish_reason rỗng từ phản hồi JSON", () => {
  for (const reason of ["", " ", "end_turn", "null", undefined]) {
    const result = translateOpenAIToClaudeJson(
      { choices: [{ message: { content: "x" }, finish_reason: reason }] },
      "claude-sonnet-4-5"
    );
    assert.strictEqual(result.stop_reason, "end_turn");
  }
});

// Kiểm tra luồng SSE có finish_reason rỗng vẫn kết thúc bằng end_turn
test("Luồng SSE bỏ qua finish_reason rỗng", async () => {
  const res = createMockResponse();
  const stream = createSseStream([
    { choices: [{ index: 0, delta: { content: "Chào" }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { content: " bạn" }, finish_reason: " " }] }
  ]);

  await streamOpenAIToClaudeSse({ on() {} }, res, stream, "claude-sonnet-4-5");
  const messageDelta = parseSseEvents(res.output()).find((item) => item.event === "message_delta");
  assert.strictEqual(messageDelta.data.delta.stop_reason, "end_turn");
});

// Kiểm tra ước lượng token đầu vào luôn trả về số dương
test("Ước lượng token đầu vào từ nội dung Anthropic", () => {
  const tokens = estimateAnthropicInputTokens({
    system: "Bạn là trợ lý lập trình.",
    messages: [{ role: "user", content: "Xin chào" }]
  });
  assert.ok(tokens > 0);
  assert.strictEqual(estimateAnthropicInputTokens({}), 0);
});

// Kiểm tra luồng SSE sinh đầy đủ text, tool_use và usage
test("Chuyển luồng SSE OpenAI có tool_calls sang SSE Anthropic", async () => {
  const res = createMockResponse();
  const stream = createSseStream([
    {
      id: "c1",
      choices: [{ index: 0, delta: { content: "Đang kiểm tra. " }, finish_reason: null }]
    },
    {
      id: "c1",
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [{ index: 0, id: "call_1", function: { name: "Read", arguments: "" } }]
          }
        }
      ]
    },
    {
      id: "c1",
      choices: [
        {
          index: 0,
          delta: { tool_calls: [{ index: 0, function: { arguments: '{"file_path":' } }] }
        }
      ]
    },
    {
      id: "c1",
      choices: [
        { index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"/tmp/x"}' } }] } }
      ]
    },
    {
      id: "c1",
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 12, completion_tokens: 7 }
    }
  ]);

  await streamOpenAIToClaudeSse({ on() {} }, res, stream, "claude-sonnet-4-5");
  const events = parseSseEvents(res.output());

  const textStart = events.find(
    (item) => item.event === "content_block_start" && item.data.content_block.type === "text"
  );
  assert.ok(textStart);
  assert.strictEqual(textStart.data.index, 0);

  const toolStart = events.find(
    (item) => item.event === "content_block_start" && item.data.content_block.type === "tool_use"
  );
  assert.ok(toolStart);
  assert.strictEqual(toolStart.data.index, 1);
  assert.strictEqual(toolStart.data.content_block.name, "Read");

  const toolDelta = events.find(
    (item) => item.event === "content_block_delta" && item.data.delta.type === "input_json_delta"
  );
  assert.strictEqual(toolDelta.data.delta.partial_json, '{"file_path":"/tmp/x"}');

  const messageDelta = events.find((item) => item.event === "message_delta");
  assert.strictEqual(messageDelta.data.delta.stop_reason, "tool_use");
  assert.strictEqual(messageDelta.data.usage.input_tokens, 12);
  assert.strictEqual(messageDelta.data.usage.output_tokens, 7);
  assert.ok(events.some((item) => item.event === "message_stop"));
});

// Kiểm tra luồng SSE phát sự kiện error khi upstream báo mô hình bận
test("Phát sự kiện error khi upstream báo mô hình bận", async () => {
  const res = createMockResponse();
  const stream = createSseStream([{ code: 6021, msg: "模型繁忙，请稍后重试" }]);

  await streamOpenAIToClaudeSse({ on() {} }, res, stream, "claude-sonnet-4-5");
  const events = parseSseEvents(res.output());

  const errorEvent = events.find((item) => item.event === "error");
  assert.ok(errorEvent);
  assert.strictEqual(errorEvent.data.error.type, "overloaded_error");
  assert.ok(!events.some((item) => item.event === "message_stop"));
});
