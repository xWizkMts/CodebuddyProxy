import test from "node:test";
import assert from "node:assert";
import {
  translateResponsesToOpenAI,
  translateOpenAIToResponses,
  convertResponsesInput,
  convertResponsesTools,
  convertResponsesToolChoice,
  convertResponsesUsage,
  mapResponsesErrorType
} from "../src/responses.js";
import { streamOpenAIToResponsesSse } from "../src/responses-stream.js";

// Dựng response giả lập để thu lại toàn bộ dữ liệu SSE đã ghi
function createCaptureResponse() {
  const chunks = [];
  return {
    headers: {},
    writableEnded: false,
    destroyed: false,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    flushHeaders() {},
    write(chunk) {
      chunks.push(chunk);
      return true;
    },
    end() {
      this.writableEnded = true;
    },
    on() {},
    get text() {
      return chunks.join("");
    }
  };
}

// Dựng luồng đọc giả lập từ danh sách khung SSE
function streamFrom(chunks) {
  const encoder = new TextEncoder();
  let index = 0;
  return {
    getReader() {
      return {
        async read() {
          if (index >= chunks.length) return { done: true, value: undefined };
          return { done: false, value: encoder.encode(chunks[index++]) };
        },
        async cancel() {}
      };
    }
  };
}

// Tách các sự kiện SSE đã ghi thành cặp tên sự kiện và dữ liệu
function parseEvents(text) {
  return text
    .split("\n\n")
    .filter((block) => block.includes("event: "))
    .map((block) => {
      const lines = block.split("\n");
      const event = lines[0].replace("event: ", "");
      const data = JSON.parse(lines[1].replace("data: ", ""));
      return { event, data };
    });
}

// Kiểm tra chuyển input dạng chuỗi và dạng mảng mục hội thoại
test("Chuyển input của Responses API sang tin nhắn OpenAI", () => {
  assert.deepStrictEqual(convertResponsesInput("Xin chào"), [
    { role: "user", content: "Xin chào" }
  ]);

  const items = convertResponsesInput([
    { role: "user", content: [{ type: "input_text", text: "Đọc tệp" }] },
    { type: "function_call", call_id: "call_1", name: "Read", arguments: '{"path":"/tmp/a"}' },
    { type: "function_call_output", call_id: "call_1", output: "nội dung" }
  ]);

  assert.strictEqual(items[0].role, "user");
  assert.strictEqual(items[0].content, "Đọc tệp");
  assert.strictEqual(items[1].role, "assistant");
  assert.strictEqual(items[1].tool_calls[0].function.name, "Read");
  assert.strictEqual(items[2].role, "tool");
  assert.strictEqual(items[2].tool_call_id, "call_1");
  assert.strictEqual(items[2].content, "nội dung");
});

// Kiểm tra gộp nhiều function_call liên tiếp vào một tin nhắn assistant
test("Gộp nhiều function_call liên tiếp vào một tin nhắn assistant", () => {
  const items = convertResponsesInput([
    { role: "user", content: "Chạy hai lệnh" },
    { type: "function_call", call_id: "c1", name: "A", arguments: "{}" },
    { type: "function_call", call_id: "c2", name: "B", arguments: "{}" }
  ]);
  assert.strictEqual(items.length, 2);
  assert.strictEqual(items[1].tool_calls.length, 2);
});

// Kiểm tra chuyển đổi công cụ và lựa chọn công cụ
test("Chuyển công cụ và tool_choice của Responses sang OpenAI", () => {
  const tools = convertResponsesTools([
    { type: "function", name: "Read", description: "Đọc tệp", parameters: { type: "object" } },
    { type: "web_search" }
  ]);
  assert.strictEqual(tools.length, 1);
  assert.strictEqual(tools[0].function.name, "Read");
  assert.strictEqual(tools[0].function.parameters.type, "object");

  assert.strictEqual(convertResponsesToolChoice("auto"), "auto");
  assert.strictEqual(convertResponsesToolChoice({ type: "required" }), "required");
  assert.deepStrictEqual(convertResponsesToolChoice({ type: "function", name: "Read" }), {
    type: "function",
    function: { name: "Read" }
  });
  assert.strictEqual(convertResponsesToolChoice(undefined), undefined);
});

// Kiểm tra dịch đầy đủ yêu cầu Responses sang yêu cầu chat completions
test("Dịch yêu cầu Responses sang chat completions", () => {
  const result = translateResponsesToOpenAI({
    model: "glm-5.2",
    instructions: "Bạn là trợ lý.",
    input: "Xin chào",
    max_output_tokens: 256,
    temperature: 0.3,
    stream: true,
    reasoning: { effort: "medium" },
    tools: [{ type: "function", name: "Read", parameters: { type: "object" } }],
    tool_choice: "required",
    text: { format: { type: "json_schema", name: "Kết quả", schema: { type: "object" } } }
  });

  assert.strictEqual(result.model, "glm-5.2");
  assert.strictEqual(result.stream, true);
  assert.strictEqual(result.messages[0].role, "system");
  assert.strictEqual(result.messages[0].content, "Bạn là trợ lý.");
  assert.strictEqual(result.messages[1].content, "Xin chào");
  assert.strictEqual(result.max_tokens, 256);
  assert.strictEqual(result.temperature, 0.3);
  assert.strictEqual(result.reasoning_effort, "medium");
  assert.strictEqual(result.tools[0].function.name, "Read");
  assert.strictEqual(result.tool_choice, "required");
  assert.strictEqual(result.response_format.type, "json_schema");
  assert.strictEqual(result.response_format.json_schema.name, "Kết quả");
});

// Kiểm tra chuyển phản hồi OpenAI sang đối tượng response
test("Chuyển phản hồi OpenAI sang đối tượng Responses", () => {
  const result = translateOpenAIToResponses(
    {
      id: "chatcmpl-1",
      created: 1700000000,
      model: "glm-5.2",
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content: "Đang đọc tệp",
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: { name: "Read", arguments: '{"p":"/a"}' }
              }
            ]
          }
        }
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    },
    "glm-5.2"
  );

  assert.strictEqual(result.object, "response");
  assert.strictEqual(result.status, "completed");
  assert.strictEqual(result.model, "glm-5.2");
  assert.strictEqual(result.output_text, "Đang đọc tệp");
  assert.strictEqual(result.output[0].type, "message");
  assert.strictEqual(result.output[0].content[0].type, "output_text");
  assert.strictEqual(result.output[1].type, "function_call");
  assert.strictEqual(result.output[1].name, "Read");
  assert.strictEqual(result.usage.input_tokens, 10);
  assert.strictEqual(result.usage.output_tokens, 5);
  assert.strictEqual(result.usage.total_tokens, 15);
});

// Kiểm tra phản hồi bị cắt do giới hạn token được đánh dấu incomplete
test("Phản hồi chạm giới hạn token được đánh dấu incomplete", () => {
  const result = translateOpenAIToResponses(
    {
      choices: [{ finish_reason: "length", message: { content: "một phần" } }],
      usage: { prompt_tokens: 1, completion_tokens: 2 }
    },
    "glm-5.2"
  );
  assert.strictEqual(result.status, "incomplete");
  assert.strictEqual(result.incomplete_details.reason, "max_output_tokens");
});

// Kiểm tra chuyển đổi số liệu sử dụng token
test("Chuyển đổi số liệu token sang định dạng Responses", () => {
  const usage = convertResponsesUsage({
    prompt_tokens: 12,
    completion_tokens: 8,
    total_tokens: 20,
    prompt_tokens_details: { cached_tokens: 4 },
    completion_tokens_details: { reasoning_tokens: 2 }
  });
  assert.strictEqual(usage.input_tokens, 12);
  assert.strictEqual(usage.output_tokens, 8);
  assert.strictEqual(usage.total_tokens, 20);
  assert.strictEqual(usage.input_tokens_details.cached_tokens, 4);
  assert.strictEqual(usage.output_tokens_details.reasoning_tokens, 2);
});

// Kiểm tra ánh xạ mã lỗi HTTP sang loại lỗi Responses
test("Ánh xạ mã lỗi HTTP sang loại lỗi Responses", () => {
  assert.strictEqual(mapResponsesErrorType(401), "authentication_error");
  assert.strictEqual(mapResponsesErrorType(429), "rate_limit_error");
  assert.strictEqual(mapResponsesErrorType(400), "invalid_request_error");
  assert.strictEqual(mapResponsesErrorType(529), "server_error");
});

// Kiểm tra luồng SSE phát đủ các sự kiện văn bản theo thứ tự chuẩn
test("Luồng SSE Responses phát sự kiện văn bản đúng thứ tự", async () => {
  const upstream = streamFrom([
    'data: {"id":"c1","choices":[{"index":0,"delta":{"role":"assistant","content":"Xin "},"finish_reason":null}]}\n\n',
    'data: {"id":"c1","choices":[{"index":0,"delta":{"content":"chào"},"finish_reason":null}]}\n\n',
    'data: {"id":"c1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":2}}\n\n',
    "data: [DONE]\n\n"
  ]);
  const res = createCaptureResponse();

  await streamOpenAIToResponsesSse({ on() {} }, res, upstream, "glm-5.2", {});

  const events = parseEvents(res.text);
  const names = events.map((e) => e.event);
  assert.deepStrictEqual(names, [
    "response.created",
    "response.output_item.added",
    "response.content_part.added",
    "response.output_text.delta",
    "response.output_text.delta",
    "response.output_text.done",
    "response.content_part.done",
    "response.output_item.done",
    "response.completed"
  ]);

  const deltas = events
    .filter((e) => e.event === "response.output_text.delta")
    .map((e) => e.data.delta);
  assert.deepStrictEqual(deltas, ["Xin ", "chào"]);

  const completed = events.at(-1).data.response;
  assert.strictEqual(completed.status, "completed");
  assert.strictEqual(completed.output_text, "Xin chào");
  assert.strictEqual(completed.usage.input_tokens, 7);
  assert.strictEqual(completed.usage.output_tokens, 2);

  const sequenceNumbers = events.map((e) => e.data.sequence_number);
  assert.deepStrictEqual(
    sequenceNumbers,
    sequenceNumbers.map((_, i) => i + 1)
  );
});

// Kiểm tra luồng SSE phát sự kiện function_call khi mô hình gọi công cụ
test("Luồng SSE Responses phát sự kiện function_call", async () => {
  const upstream = streamFrom([
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"Read","arguments":"{\\"p\\":"}}]},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"/a\\"}"}}]},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
    "data: [DONE]\n\n"
  ]);
  const res = createCaptureResponse();

  await streamOpenAIToResponsesSse({ on() {} }, res, upstream, "glm-5.2", {});

  const events = parseEvents(res.text);
  const names = events.map((e) => e.event);
  assert.ok(names.includes("response.function_call_arguments.delta"));
  assert.ok(names.includes("response.function_call_arguments.done"));

  const completed = events.at(-1).data.response;
  assert.strictEqual(completed.status, "completed");
  assert.strictEqual(completed.output[0].type, "function_call");
  assert.strictEqual(completed.output[0].name, "Read");
  assert.strictEqual(completed.output[0].arguments, '{"p":"/a"}');
});

// Kiểm tra luồng SSE phát response.failed khi upstream báo mô hình bận
test("Luồng SSE Responses phát response.failed khi mô hình bận", async () => {
  const upstream = streamFrom(['data: {"code":6021,"msg":"模型繁忙，请稍后重试"}\n\n']);
  const res = createCaptureResponse();

  await streamOpenAIToResponsesSse({ on() {} }, res, upstream, "glm-5.2", {});

  const events = parseEvents(res.text);
  const failed = events.find((e) => e.event === "response.failed");
  assert.ok(failed);
  assert.strictEqual(failed.data.response.status, "failed");
  assert.ok(failed.data.response.error.message.includes("busy"));
});
