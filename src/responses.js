import { randomUUID } from "node:crypto";

// Ánh xạ mã trạng thái HTTP sang loại lỗi chuẩn OpenAI Responses
export function mapResponsesErrorType(status) {
  if (status === 401) return "authentication_error";
  if (status === 403) return "permission_error";
  if (status === 404) return "not_found_error";
  if (status === 429) return "rate_limit_error";
  if (status === 400 || status === 413 || status === 422) return "invalid_request_error";
  return "server_error";
}

// Chuyển một phần nội dung của Responses API sang phần nội dung chuẩn OpenAI
function convertInputPart(part) {
  if (!part || typeof part !== "object") return null;
  if (part.type === "input_text" || part.type === "output_text" || part.type === "text") {
    return typeof part.text === "string" ? { type: "text", text: part.text } : null;
  }
  if (part.type === "input_image" && part.image_url) {
    const url = typeof part.image_url === "string" ? part.image_url : part.image_url.url;
    return url ? { type: "image_url", image_url: { url } } : null;
  }
  return null;
}

// Gộp các phần nội dung thành chuỗi hoặc mảng part chuẩn OpenAI
function collapseInputContent(parts) {
  if (parts.length === 0) return "";
  if (parts.every((part) => part.type === "text")) {
    return parts.map((part) => part.text).join("\n");
  }
  return parts;
}

// Chuyển nội dung của một mục đầu vào sang dạng nội dung tin nhắn OpenAI
function convertInputContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = content.map(convertInputPart).filter(Boolean);
  return collapseInputContent(parts);
}

// Chuyển danh sách đầu vào của Responses API thành danh sách tin nhắn OpenAI
export function convertResponsesInput(input) {
  if (typeof input === "string") {
    return [{ role: "user", content: input }];
  }
  if (!Array.isArray(input)) return [];

  const messages = [];
  for (const item of input) {
    if (!item || typeof item !== "object") continue;

    if (item.type === "function_call") {
      const call = {
        id: item.call_id || item.id || `call_${randomUUID().slice(0, 8)}`,
        type: "function",
        function: {
          name: item.name || "",
          arguments:
            typeof item.arguments === "string"
              ? item.arguments
              : JSON.stringify(item.arguments || {})
        }
      };
      const last = messages[messages.length - 1];
      if (last && last.role === "assistant" && Array.isArray(last.tool_calls)) {
        last.tool_calls.push(call);
      } else {
        messages.push({ role: "assistant", tool_calls: [call] });
      }
      continue;
    }

    if (item.type === "function_call_output") {
      const output =
        typeof item.output === "string" ? item.output : JSON.stringify(item.output ?? "");
      messages.push({ role: "tool", tool_call_id: item.call_id, content: output });
      continue;
    }

    if (item.type === "reasoning") continue;

    if (item.role) {
      messages.push({
        role: item.role === "developer" ? "system" : item.role,
        content: convertInputContent(item.content)
      });
    }
  }
  return messages;
}

// Chuyển danh sách công cụ của Responses API sang chuẩn OpenAI
export function convertResponsesTools(tools) {
  if (!Array.isArray(tools)) return undefined;
  const converted = tools
    .filter((tool) => tool && tool.type === "function" && tool.name)
    .map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: String(tool.description || ""),
        parameters: tool.parameters || { type: "object", properties: {} }
      }
    }));
  return converted.length > 0 ? converted : undefined;
}

// Chuyển lựa chọn công cụ của Responses API sang chuẩn OpenAI
export function convertResponsesToolChoice(choice) {
  if (!choice) return undefined;
  if (typeof choice === "string") return choice;
  if (choice.type === "function" && choice.name) {
    return { type: "function", function: { name: choice.name } };
  }
  if (choice.type === "allowed_tools") return undefined;
  return choice.type || undefined;
}

// Chuyển định dạng đầu ra có cấu trúc của Responses API sang response_format
function convertTextFormat(text) {
  const format = text?.format;
  if (!format || format.type !== "json_schema" || !format.schema) return undefined;
  return {
    type: "json_schema",
    json_schema: {
      name: format.name || "response",
      schema: format.schema,
      strict: format.strict === true
    }
  };
}

// Chuyển yêu cầu Responses API sang yêu cầu chat completions của OpenAI
export function translateResponsesToOpenAI(body) {
  const source = body && typeof body === "object" ? body : {};
  const messages = [];

  if (typeof source.instructions === "string" && source.instructions.trim()) {
    messages.push({ role: "system", content: source.instructions });
  }
  messages.push(...convertResponsesInput(source.input));

  const openAIBody = {
    model: source.model || "glm-5.2",
    messages,
    stream: Boolean(source.stream)
  };

  const maxTokens = source.max_output_tokens ?? source.max_tokens;
  if (Number.isFinite(maxTokens)) openAIBody.max_tokens = maxTokens;
  if (Number.isFinite(source.temperature)) openAIBody.temperature = source.temperature;
  if (Number.isFinite(source.top_p)) openAIBody.top_p = source.top_p;
  if (Number.isFinite(source.top_logprobs)) openAIBody.top_logprobs = source.top_logprobs;
  if (typeof source.parallel_tool_calls === "boolean") {
    openAIBody.parallel_tool_calls = source.parallel_tool_calls;
  }
  if (typeof source.user === "string" && source.user) openAIBody.user = source.user;

  const effort = source.reasoning?.effort;
  if (typeof effort === "string" && effort) openAIBody.reasoning_effort = effort;

  const tools = convertResponsesTools(source.tools);
  if (tools) openAIBody.tools = tools;

  const toolChoice = convertResponsesToolChoice(source.tool_choice);
  if (toolChoice) openAIBody.tool_choice = toolChoice;

  const responseFormat = convertTextFormat(source.text);
  if (responseFormat) openAIBody.response_format = responseFormat;

  return openAIBody;
}

// Chuyển số liệu sử dụng token sang định dạng của Responses API
export function convertResponsesUsage(usage) {
  const inputTokens = usage?.prompt_tokens ?? usage?.input_tokens ?? 0;
  const outputTokens = usage?.completion_tokens ?? usage?.output_tokens ?? 0;
  return {
    input_tokens: inputTokens,
    input_tokens_details: { cached_tokens: usage?.prompt_tokens_details?.cached_tokens || 0 },
    output_tokens: outputTokens,
    output_tokens_details: {
      reasoning_tokens: usage?.completion_tokens_details?.reasoning_tokens || 0
    },
    total_tokens: usage?.total_tokens ?? inputTokens + outputTokens
  };
}

// Tạo khung phản hồi Responses API từ phản hồi chat completions của OpenAI
export function translateOpenAIToResponses(openAIJson, requestedModel, requestInfo = {}) {
  const choice = openAIJson?.choices?.[0] || {};
  const message = choice.message || {};
  const output = [];

  const text =
    typeof message.content === "string"
      ? message.content
      : Array.isArray(message.content)
        ? message.content.map((part) => (part?.type === "text" ? part.text : "")).join("")
        : "";

  if (text) {
    output.push({
      id: `msg_${randomUUID()}`,
      type: "message",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text, annotations: [] }]
    });
  }

  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  for (const toolCall of toolCalls) {
    output.push({
      id: `fc_${randomUUID()}`,
      type: "function_call",
      status: "completed",
      call_id: toolCall.id || `call_${randomUUID().slice(0, 8)}`,
      name: toolCall.function?.name || "",
      arguments: toolCall.function?.arguments || "{}"
    });
  }

  if (output.length === 0) {
    output.push({
      id: `msg_${randomUUID()}`,
      type: "message",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text: "", annotations: [] }]
    });
  }

  const truncated = choice.finish_reason === "length";
  return {
    id: `resp_${randomUUID()}`,
    object: "response",
    created_at: openAIJson?.created || Math.floor(Date.now() / 1000),
    status: truncated ? "incomplete" : "completed",
    incomplete_details: truncated ? { reason: "max_output_tokens" } : null,
    error: null,
    model: requestedModel || openAIJson?.model || "glm-5.2",
    output,
    output_text: text,
    parallel_tool_calls: requestInfo.parallelToolCalls !== false,
    tool_choice: requestInfo.toolChoice ?? "auto",
    tools: requestInfo.tools ?? [],
    instructions: requestInfo.instructions ?? null,
    usage: convertResponsesUsage(openAIJson?.usage)
  };
}
