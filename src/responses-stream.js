import { randomUUID } from "node:crypto";
import { extractSseErrorFrame, parseCodeBuddyError, isNonEmptyString } from "./executor.js";
import { logInfo, logWarn, shorten } from "./logger.js";
import { convertResponsesUsage, mapResponsesErrorType } from "./responses.js";

// Tạo đối tượng response rút gọn dùng cho các sự kiện SSE
function buildStreamResponse(base, overrides) {
  return { ...base, ...overrides };
}

// Gửi một sự kiện SSE theo chuẩn Responses API
function sendResponsesEvent(res, state, eventName, payload) {
  if (res.writableEnded || res.destroyed) return;
  state.sequence += 1;
  const body = { type: eventName, sequence_number: state.sequence, ...payload };
  res.write(`event: ${eventName}\ndata: ${JSON.stringify(body)}\n\n`);
}

// Ghi phản hồi lỗi theo định dạng chuẩn của Responses API
export function sendResponsesError(res, status, parsed) {
  const message = parsed?.message || `HTTP ${status}`;
  const retryable =
    parsed?.retryable === true ||
    (parsed?.retryable !== false && [500, 502, 503, 504, 529].includes(status));
  res.setHeader("x-should-retry", retryable ? "true" : "false");
  if (parsed?.retryAfterMs > 0) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil(parsed.retryAfterMs / 1000))));
  }
  logWarn("Responses", `${status} ${mapResponsesErrorType(status)} · ${shorten(message, 200)}`);
  res.status(status).json({
    error: {
      message,
      type: mapResponsesErrorType(status),
      code: parsed?.code ? String(parsed.code) : null,
      param: null
    }
  });
}

// Chuyển luồng SSE chat completions của CodeBuddy sang sự kiện Responses API
export async function streamOpenAIToResponsesSse(
  req,
  res,
  upstreamStream,
  modelName,
  requestInfo = {}
) {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  if (typeof res.flushHeaders === "function") res.flushHeaders();

  const state = { sequence: 0 };
  const base = {
    id: `resp_${randomUUID()}`,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    model: modelName,
    parallel_tool_calls: requestInfo.parallelToolCalls !== false,
    tool_choice: requestInfo.toolChoice ?? "auto"
  };

  sendResponsesEvent(res, state, "response.created", {
    response: buildStreamResponse(base, {
      status: "in_progress",
      output: [],
      error: null,
      incomplete_details: null,
      usage: null,
      instructions: requestInfo.instructions ?? null,
      tools: requestInfo.tools ?? []
    })
  });

  const reader = upstreamStream.getReader();
  const decoder = new TextDecoder();
  const output = [];
  const toolCalls = new Map();
  const usage = { prompt_tokens: 0, completion_tokens: 0 };
  let buffer = "";
  let textItem = null;
  let textContent = "";
  let finishReason = "stop";

  // Khởi tạo mục tin nhắn văn bản khi có nội dung đầu tiên
  const openTextItem = () => {
    if (textItem) return;
    textItem = {
      id: `msg_${randomUUID()}`,
      type: "message",
      status: "in_progress",
      role: "assistant",
      content: []
    };
    const outputIndex = output.length;
    output.push(textItem);
    sendResponsesEvent(res, state, "response.output_item.added", {
      output_index: outputIndex,
      item: textItem
    });
    sendResponsesEvent(res, state, "response.content_part.added", {
      item_id: textItem.id,
      output_index: outputIndex,
      content_index: 0,
      part: { type: "output_text", text: "", annotations: [] }
    });
    textItem.outputIndex = outputIndex;
  };

  // Gửi các sự kiện kết thúc cho mục tin nhắn văn bản
  const closeTextItem = () => {
    if (!textItem || textItem.status === "completed") return;
    const outputIndex = textItem.outputIndex;
    sendResponsesEvent(res, state, "response.output_text.done", {
      item_id: textItem.id,
      output_index: outputIndex,
      content_index: 0,
      text: textContent
    });
    sendResponsesEvent(res, state, "response.content_part.done", {
      item_id: textItem.id,
      output_index: outputIndex,
      content_index: 0,
      part: { type: "output_text", text: textContent, annotations: [] }
    });
    const completed = {
      id: textItem.id,
      type: "message",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text: textContent, annotations: [] }]
    };
    output[outputIndex] = completed;
    sendResponsesEvent(res, state, "response.output_item.done", {
      output_index: outputIndex,
      item: completed
    });
    textItem = completed;
  };

  const heartbeat = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) res.write(": keep-alive\n\n");
  }, 15000);

  const abortUpstream = () => {
    reader.cancel().catch(() => {});
  };
  res.on("close", abortUpstream);

  try {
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

        let chunk;
        try {
          chunk = JSON.parse(dataStr);
        } catch {
          continue;
        }

        const errorFrame = extractSseErrorFrame(chunk);
        if (errorFrame) {
          const parsed = parseCodeBuddyError(200, JSON.stringify(errorFrame));
          clearInterval(heartbeat);
          sendResponsesEvent(res, state, "response.failed", {
            response: buildStreamResponse(base, {
              status: "failed",
              output,
              error: { code: mapResponsesErrorType(parsed.status), message: parsed.message }
            })
          });
          logWarn("Responses", `Lỗi từ upstream: ${shorten(parsed.message)}`);
          res.end();
          return;
        }

        if (chunk.usage && typeof chunk.usage === "object") {
          if (Number.isFinite(chunk.usage.prompt_tokens))
            usage.prompt_tokens = chunk.usage.prompt_tokens;
          if (Number.isFinite(chunk.usage.completion_tokens))
            usage.completion_tokens = chunk.usage.completion_tokens;
          if (Number.isFinite(chunk.usage.total_tokens))
            usage.total_tokens = chunk.usage.total_tokens;
        }

        const choice = chunk.choices?.[0];
        if (!choice) continue;
        if (isNonEmptyString(choice.finish_reason)) finishReason = choice.finish_reason;

        const delta = choice.delta || {};
        if (typeof delta.content === "string" && delta.content.length > 0) {
          openTextItem();
          textContent += delta.content;
          sendResponsesEvent(res, state, "response.output_text.delta", {
            item_id: textItem.id,
            output_index: textItem.outputIndex,
            content_index: 0,
            delta: delta.content
          });
        }

        if (Array.isArray(delta.tool_calls)) {
          for (const toolCall of delta.tool_calls) {
            const index = toolCall.index ?? 0;
            if (!toolCalls.has(index)) {
              toolCalls.set(index, {
                id: toolCall.id || `call_${randomUUID().slice(0, 8)}`,
                name: "",
                arguments: ""
              });
            }
            const target = toolCalls.get(index);
            if (toolCall.id) target.id = toolCall.id;
            if (toolCall.function?.name) target.name += toolCall.function.name;
            if (toolCall.function?.arguments) target.arguments += toolCall.function.arguments;
          }
        }
      }
    }
  } catch (err) {
    clearInterval(heartbeat);
    logWarn("Responses", `Ngắt kết nối SSE: ${err.message}`);
    if (!res.writableEnded && !res.destroyed) {
      sendResponsesEvent(res, state, "response.failed", {
        response: buildStreamResponse(base, {
          status: "failed",
          output,
          error: { code: "server_error", message: err.message }
        })
      });
      res.end();
    }
    return;
  }

  clearInterval(heartbeat);
  if (res.writableEnded || res.destroyed) return;

  closeTextItem();

  const orderedToolCalls = Array.from(toolCalls.entries()).sort((a, b) => a[0] - b[0]);
  for (const [, toolCall] of orderedToolCalls) {
    const outputIndex = output.length;
    const item = {
      id: `fc_${randomUUID()}`,
      type: "function_call",
      status: "in_progress",
      call_id: toolCall.id,
      name: toolCall.name,
      arguments: ""
    };
    output.push(item);
    sendResponsesEvent(res, state, "response.output_item.added", {
      output_index: outputIndex,
      item
    });
    if (toolCall.arguments) {
      sendResponsesEvent(res, state, "response.function_call_arguments.delta", {
        item_id: item.id,
        output_index: outputIndex,
        delta: toolCall.arguments
      });
    }
    sendResponsesEvent(res, state, "response.function_call_arguments.done", {
      item_id: item.id,
      output_index: outputIndex,
      arguments: toolCall.arguments
    });
    const completed = { ...item, status: "completed", arguments: toolCall.arguments };
    output[outputIndex] = completed;
    sendResponsesEvent(res, state, "response.output_item.done", {
      output_index: outputIndex,
      item: completed
    });
  }

  if (output.length === 0) {
    const outputIndex = 0;
    const empty = {
      id: `msg_${randomUUID()}`,
      type: "message",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text: "", annotations: [] }]
    };
    output.push(empty);
    sendResponsesEvent(res, state, "response.output_item.added", {
      output_index: outputIndex,
      item: empty
    });
    sendResponsesEvent(res, state, "response.output_item.done", {
      output_index: outputIndex,
      item: empty
    });
  }

  const truncated = finishReason === "length";
  const finalOutput = output.map(({ outputIndex, ...item }) => item);
  sendResponsesEvent(res, state, "response.completed", {
    response: buildStreamResponse(base, {
      status: truncated ? "incomplete" : "completed",
      incomplete_details: truncated ? { reason: "max_output_tokens" } : null,
      error: null,
      output: finalOutput,
      output_text: textContent,
      usage: convertResponsesUsage(usage)
    })
  });
  res.end();
  logInfo(
    "Responses",
    `${modelName} · ${finishReason} · in=${usage.prompt_tokens} out=${usage.completion_tokens}`
  );
}
