import { randomUUID } from "node:crypto";
import {
  extractSseErrorFrame,
  parseCodeBuddyError,
  mapAnthropicErrorType,
  isNonEmptyString
} from "./executor.js";
import { logInfo, logWarn, shorten } from "./logger.js";

// Loại bỏ dòng tiêu đề thanh toán mà Anthropic SDK chèn vào system prompt
function stripAnthropicBillingHeader(text) {
  if (typeof text !== "string") return "";
  return text.replace(/^x-anthropic-billing-header:[^\n]*(?:\r?\n)?/i, "");
}

// Gộp các khối nội dung thành chuỗi hoặc mảng part chuẩn OpenAI
function collapseContentParts(parts) {
  if (parts.every((part) => part.type === "text")) {
    return parts.map((part) => part.text).join("\n");
  }
  return parts;
}

// Chuyển một ảnh base64 của Anthropic sang image_url chuẩn OpenAI
function toOpenAIImageUrl(block) {
  if (block?.source?.type !== "base64" || !block.source.data) return null;
  return {
    type: "image_url",
    image_url: {
      url: `data:${block.source.media_type || "image/png"};base64,${block.source.data}`
    }
  };
}

// Chuyển đổi nội dung tool_result của Anthropic sang nội dung tool của OpenAI
function convertToolResult(block, parts) {
  let resultContent = "";
  const resultImages = [];

  if (typeof block.content === "string") {
    resultContent = block.content;
  } else if (Array.isArray(block.content)) {
    const textParts = [];
    for (const item of block.content) {
      if (item?.type === "text" && typeof item.text === "string") {
        textParts.push(item.text);
      } else if (item?.type === "image") {
        const image = toOpenAIImageUrl(item);
        if (image) resultImages.push(image);
      }
    }
    resultContent =
      textParts.join("\n") || (resultImages.length > 0 ? "" : JSON.stringify(block.content));
  } else if (block.content !== undefined && block.content !== null) {
    resultContent = JSON.stringify(block.content);
  }

  if (resultImages.length > 0) {
    parts.push({ type: "text", text: `[Image from tool result ${block.tool_use_id}]` });
    parts.push(...resultImages);
  }

  return {
    role: "tool",
    tool_call_id: block.tool_use_id,
    content: resultContent
  };
}

// Chuyển đổi một tin nhắn Anthropic sang một hoặc nhiều tin nhắn OpenAI
function convertClaudeMessage(msg) {
  if (!msg || typeof msg !== "object") return null;

  if (msg.content && typeof msg.content === "object" && !Array.isArray(msg.content)) {
    msg.content = [msg.content];
  }

  const role = msg.role === "assistant" ? "assistant" : "user";
  if (typeof msg.content === "string") {
    return { role, content: msg.content };
  }
  if (!Array.isArray(msg.content)) return null;

  const parts = [];
  const toolCalls = [];
  const toolResults = [];

  for (const block of msg.content) {
    if (!block || typeof block !== "object") continue;

    if (block.type === "text") {
      if (typeof block.text === "string") parts.push({ type: "text", text: block.text });
    } else if (block.type === "image") {
      const image = toOpenAIImageUrl(block);
      if (image) parts.push(image);
    } else if (block.type === "tool_use") {
      toolCalls.push({
        id: block.id,
        type: "function",
        function: {
          name: block.name,
          arguments:
            typeof block.input === "string" ? block.input : JSON.stringify(block.input || {})
        }
      });
    } else if (block.type === "tool_result") {
      toolResults.push(convertToolResult(block, parts));
    }
  }

  if (toolResults.length > 0) {
    if (parts.length > 0) {
      return [...toolResults, { role: "user", content: collapseContentParts(parts) }];
    }
    return toolResults;
  }

  if (toolCalls.length > 0) {
    const result = { role: "assistant", tool_calls: toolCalls };
    if (parts.length > 0) result.content = collapseContentParts(parts);
    return result;
  }

  if (parts.length > 0) return { role, content: collapseContentParts(parts) };
  if (msg.content.length === 0) return { role, content: "" };
  return null;
}

// Bổ sung phản hồi giả cho các tool_call chưa được trả lời
function fixMissingToolResponses(messages) {
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role !== "assistant" || !Array.isArray(msg.tool_calls) || msg.tool_calls.length === 0)
      continue;

    const respondedIds = new Set();
    let insertPosition = i + 1;
    for (let j = i + 1; j < messages.length; j++) {
      const nextMsg = messages[j];
      if (nextMsg.role === "tool" && nextMsg.tool_call_id) {
        respondedIds.add(nextMsg.tool_call_id);
        insertPosition = j + 1;
      } else {
        break;
      }
    }

    const missingIds = msg.tool_calls
      .map((call) => call.id)
      .filter((id) => id && !respondedIds.has(id));

    if (missingIds.length > 0) {
      const missingResponses = missingIds.map((id) => ({
        role: "tool",
        tool_call_id: id,
        content: "[No response received]"
      }));
      messages.splice(insertPosition, 0, ...missingResponses);
      i = insertPosition + missingResponses.length - 1;
    }
  }
}

// Chuyển đổi lựa chọn công cụ của Anthropic sang chuẩn OpenAI
function convertToolChoice(choice) {
  if (!choice) return "auto";
  if (typeof choice === "string") return choice;
  if (choice.type === "any") return "required";
  if (choice.type === "tool" && choice.name) {
    return { type: "function", function: { name: choice.name } };
  }
  return "auto";
}

// Chuyển đổi yêu cầu từ định dạng Anthropic sang chuẩn OpenAI
export function translateClaudeToOpenAI(claudeBody) {
  const openAIBody = {
    model: claudeBody.model || "glm-5.2",
    messages: [],
    stream: Boolean(claudeBody.stream)
  };

  if (claudeBody.max_tokens) openAIBody.max_tokens = claudeBody.max_tokens;
  if (claudeBody.temperature !== undefined) openAIBody.temperature = claudeBody.temperature;
  if (claudeBody.top_p !== undefined) openAIBody.top_p = claudeBody.top_p;
  if (Array.isArray(claudeBody.stop_sequences) && claudeBody.stop_sequences.length > 0) {
    openAIBody.stop = claudeBody.stop_sequences;
  }

  if (claudeBody.system) {
    const systemText = Array.isArray(claudeBody.system)
      ? claudeBody.system
          .map((block) => stripAnthropicBillingHeader(block.text || ""))
          .filter(Boolean)
          .join("\n")
      : stripAnthropicBillingHeader(claudeBody.system);
    if (systemText) openAIBody.messages.push({ role: "system", content: systemText });
  }

  if (Array.isArray(claudeBody.messages)) {
    for (const msg of claudeBody.messages) {
      const converted = convertClaudeMessage(msg);
      if (!converted) continue;
      if (Array.isArray(converted)) {
        openAIBody.messages.push(...converted);
      } else {
        openAIBody.messages.push(converted);
      }
    }
  }

  fixMissingToolResponses(openAIBody.messages);

  if (Array.isArray(claudeBody.tools) && claudeBody.tools.length > 0) {
    openAIBody.tools = claudeBody.tools.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: String(tool.description || ""),
        parameters: tool.input_schema || { type: "object", properties: {} }
      }
    }));
  }

  if (claudeBody.tool_choice) {
    openAIBody.tool_choice = convertToolChoice(claudeBody.tool_choice);
  }

  return openAIBody;
}

// Ánh xạ lý do kết thúc của OpenAI sang lý do kết thúc của Anthropic
function mapFinishReason(reason) {
  if (!isNonEmptyString(reason)) return "end_turn";
  const normalized = reason.trim();
  if (normalized === "length") return "max_tokens";
  if (normalized === "tool_calls" || normalized === "function_call") return "tool_use";
  return "end_turn";
}

// Chuyển đổi phản hồi JSON từ chuẩn OpenAI sang chuẩn Anthropic
export function translateOpenAIToClaudeJson(openAIJson, requestedModel) {
  const choice = openAIJson.choices?.[0] || {};
  const message = choice.message || {};
  const content = [];

  if (typeof message.content === "string" && message.content.length > 0) {
    content.push({ type: "text", text: message.content });
  } else if (Array.isArray(message.content)) {
    for (const part of message.content) {
      if (part?.type === "text" && typeof part.text === "string") {
        content.push({ type: "text", text: part.text });
      }
    }
  }

  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  for (const toolCall of toolCalls) {
    let parsedInput = {};
    try {
      parsedInput = JSON.parse(toolCall.function?.arguments || "{}");
    } catch {
      parsedInput = { raw: toolCall.function?.arguments };
    }
    content.push({
      type: "tool_use",
      id: toolCall.id || `call_${randomUUID().slice(0, 8)}`,
      name: toolCall.function?.name || "",
      input: parsedInput
    });
  }

  const stopReason = toolCalls.length > 0 ? "tool_use" : mapFinishReason(choice.finish_reason);
  const usage = openAIJson.usage || {};

  return {
    id: `msg_${openAIJson.id || randomUUID()}`,
    type: "message",
    role: "assistant",
    content: content.length > 0 ? content : [{ type: "text", text: "" }],
    model: requestedModel || openAIJson.model || "glm-5.2",
    stop_reason: stopReason,
    stop_sequence: null,
    usage: {
      input_tokens: usage.prompt_tokens || usage.input_tokens || 0,
      output_tokens: usage.completion_tokens || usage.output_tokens || 0
    }
  };
}

// Gửi một sự kiện SSE theo chuẩn giao thức Anthropic
function sendClaudeSseEvent(res, eventName, data) {
  if (res.writableEnded) return;
  res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
}

// Đếm số ký tự của một giá trị bất kỳ để ước lượng số token
function countValueChars(value) {
  if (value === null || value === undefined) return 0;
  if (typeof value === "string") return value.length;
  if (typeof value === "number" || typeof value === "boolean") return String(value).length;
  if (Array.isArray(value)) {
    return value.reduce((total, item) => total + countValueChars(item), 0);
  }
  if (typeof value === "object") {
    return Object.entries(value).reduce(
      (total, [key, item]) => total + key.length + countValueChars(item),
      0
    );
  }
  return 0;
}

// Đếm số ký tự nội dung của một khối Anthropic
function countContentBlockChars(block) {
  if (block === null || block === undefined) return 0;
  if (typeof block === "string") return block.length;
  if (typeof block !== "object") return countValueChars(block);

  if (block.type === "text") return countValueChars(block.text);
  if (block.type === "tool_use") return countValueChars(block.name) + countValueChars(block.input);
  if (block.type === "tool_result") return countValueChars(block.content);
  if (block.type === "thinking") return countValueChars(block.thinking);
  return countValueChars(block);
}

// Đếm số ký tự nội dung của một tin nhắn Anthropic
function countMessageChars(message) {
  if (!message || typeof message !== "object") return 0;
  if (typeof message.content === "string") return message.content.length;
  if (Array.isArray(message.content)) {
    return message.content.reduce((total, block) => total + countContentBlockChars(block), 0);
  }
  return countValueChars(message.content);
}

// Ước lượng số token đầu vào từ yêu cầu Anthropic
export function estimateAnthropicInputTokens(body = {}) {
  let totalChars = countValueChars(body.system) + countValueChars(body.tools);
  const messages = Array.isArray(body.messages) ? body.messages : [];
  for (const message of messages) {
    totalChars += countMessageChars(message);
  }
  return Math.ceil(totalChars / 4);
}

// Chuyển đổi luồng dữ liệu SSE từ OpenAI sang định dạng SSE của Anthropic
export async function streamOpenAIToClaudeSse(req, res, upstreamStream, modelName) {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  if (typeof res.flushHeaders === "function") res.flushHeaders();

  const messageId = `msg_${randomUUID()}`;
  sendClaudeSseEvent(res, "message_start", {
    type: "message_start",
    message: {
      id: messageId,
      type: "message",
      role: "assistant",
      content: [],
      model: modelName,
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 }
    }
  });

  const reader = upstreamStream.getReader();
  const decoder = new TextDecoder();
  const toolCalls = new Map();
  let buffer = "";
  let nextBlockIndex = 0;
  let textBlockIndex = -1;
  let textBlockOpen = false;
  let stopReason = "end_turn";
  const usage = { input_tokens: 0, output_tokens: 0 };

  res.on("close", () => {
    if (!res.writableEnded) reader.cancel().catch(() => {});
  });

  // Gửi ping định kỳ để Claude Code không ngắt luồng khi upstream im lặng
  const heartbeat = setInterval(() => {
    sendClaudeSseEvent(res, "ping", { type: "ping" });
  }, 15000);

  const closeTextBlock = () => {
    if (!textBlockOpen) return;
    sendClaudeSseEvent(res, "content_block_stop", {
      type: "content_block_stop",
      index: textBlockIndex
    });
    textBlockOpen = false;
  };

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

        try {
          const chunk = JSON.parse(dataStr);
          const errorFrame = extractSseErrorFrame(chunk);
          if (errorFrame) {
            const parsed = parseCodeBuddyError(200, JSON.stringify(errorFrame));
            logWarn("Stream", `Lỗi từ upstream: ${shorten(parsed.message)}`);
            clearInterval(heartbeat);
            closeTextBlock();
            if (!res.writableEnded && !res.destroyed) {
              sendClaudeSseEvent(res, "error", {
                type: "error",
                error: { type: mapAnthropicErrorType(parsed.status), message: parsed.message }
              });
              res.end();
            }
            return;
          }

          if (chunk.usage && typeof chunk.usage === "object") {
            if (Number.isFinite(chunk.usage.prompt_tokens)) {
              usage.input_tokens = chunk.usage.prompt_tokens;
            }
            if (Number.isFinite(chunk.usage.completion_tokens)) {
              usage.output_tokens = chunk.usage.completion_tokens;
            }
          }

          const choice = chunk.choices?.[0];
          if (!choice) continue;
          if (isNonEmptyString(choice.finish_reason))
            stopReason = mapFinishReason(choice.finish_reason);

          const delta = choice.delta || {};
          if (typeof delta.content === "string" && delta.content.length > 0) {
            if (!textBlockOpen) {
              textBlockIndex = nextBlockIndex++;
              textBlockOpen = true;
              sendClaudeSseEvent(res, "content_block_start", {
                type: "content_block_start",
                index: textBlockIndex,
                content_block: { type: "text", text: "" }
              });
            }
            sendClaudeSseEvent(res, "content_block_delta", {
              type: "content_block_delta",
              index: textBlockIndex,
              delta: { type: "text_delta", text: delta.content }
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
              if (toolCall.function?.name && !target.name) target.name = toolCall.function.name;
              if (toolCall.function?.arguments) target.arguments += toolCall.function.arguments;
            }
          }
        } catch {}
      }
    }
  } catch (err) {
    clearInterval(heartbeat);
    console.warn("[Translator] Ngắt kết nối SSE:", err.message);
    if (!res.writableEnded && !res.destroyed) {
      closeTextBlock();
      sendClaudeSseEvent(res, "error", {
        type: "error",
        error: { type: "api_error", message: err.message }
      });
      res.end();
    }
    return;
  }

  clearInterval(heartbeat);
  if (res.writableEnded || res.destroyed) return;
  closeTextBlock();

  const orderedToolCalls = Array.from(toolCalls.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, toolCall]) => toolCall);
  if (orderedToolCalls.length > 0) stopReason = "tool_use";

  for (const toolCall of orderedToolCalls) {
    const blockIndex = nextBlockIndex++;
    sendClaudeSseEvent(res, "content_block_start", {
      type: "content_block_start",
      index: blockIndex,
      content_block: {
        type: "tool_use",
        id: toolCall.id,
        name: toolCall.name,
        input: {}
      }
    });
    if (toolCall.arguments.trim()) {
      sendClaudeSseEvent(res, "content_block_delta", {
        type: "content_block_delta",
        index: blockIndex,
        delta: { type: "input_json_delta", partial_json: toolCall.arguments }
      });
    }
    sendClaudeSseEvent(res, "content_block_stop", {
      type: "content_block_stop",
      index: blockIndex
    });
  }

  if (nextBlockIndex === 0) {
    sendClaudeSseEvent(res, "content_block_start", {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" }
    });
    sendClaudeSseEvent(res, "content_block_stop", {
      type: "content_block_stop",
      index: 0
    });
  }

  sendClaudeSseEvent(res, "message_delta", {
    type: "message_delta",
    delta: { stop_reason: stopReason, stop_sequence: null },
    usage
  });

  sendClaudeSseEvent(res, "message_stop", { type: "message_stop" });
  res.end();
  logInfo(
    "Stream",
    `${modelName} · ${stopReason} · in=${usage.input_tokens} out=${usage.output_tokens}`
  );
}
