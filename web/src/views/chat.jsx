import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { useToast } from "../components/Toast";
import { copyText } from "../lib/clipboard";
import { renderMarkdown } from "../lib/markdown";
import { requestChat } from "../lib/api";
import { useAppStore } from "../state/app-store";

const WELCOME_TEXT =
  "Xin chào! Cổng proxy CodeBuddy đã sẵn sàng. Chọn mô hình ở trên rồi gửi câu hỏi để kiểm tra phản hồi.";

// Trang thử nghiệm trò chuyện, gọi trực tiếp qua cổng proxy
export function ChatView() {
  const { status, addHistoryEntry } = useAppStore();
  const showToast = useToast();
  const models = status?.models || [];

  const [model, setModel] = useState("");
  const [temperature, setTemperature] = useState(0.7);
  const [stream, setStream] = useState(true);
  const [systemPrompt, setSystemPrompt] = useState("");
  const [showSystemPrompt, setShowSystemPrompt] = useState(false);
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const abortRef = useRef(null);
  const messagesRef = useRef(null);
  const inputRef = useRef(null);

  // Chọn mô hình mặc định khi danh sách mô hình tải xong
  useEffect(() => {
    if (!model && models.length > 0) setModel(models[0].id);
  }, [models, model]);

  // Cuộn xuống cuối mỗi khi hội thoại thay đổi
  useEffect(() => {
    const el = messagesRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const handleCopyMessage = useCallback(
    async (text) => {
      const ok = await copyText(text);
      showToast(ok ? "Đã sao chép câu trả lời" : "Không thể sao chép", ok ? "success" : "error");
    },
    [showToast]
  );

  const send = useCallback(async () => {
    const prompt = draft.trim();
    if (!prompt || busy || !model) return;

    const userMessage = { role: "user", content: prompt, id: `u-${Date.now()}` };
    const history = [...messages, userMessage];
    setMessages(history);
    setDraft("");
    setBusy(true);

    const startedAt = Date.now();
    const assistantId = `a-${Date.now()}`;
    setMessages((current) => [
      ...current,
      { role: "assistant", content: "", id: assistantId, pending: true }
    ]);

    const controller = new AbortController();
    abortRef.current = controller;

    // Chỉ gửi role và content; bỏ các lượt trả lời lỗi hoặc rỗng
    const payloadMessages = history
      .filter((message) => message.role === "user" || (message.content && !message.error))
      .map((message) => ({ role: message.role, content: message.content }));

    if (systemPrompt.trim()) {
      payloadMessages.unshift({ role: "system", content: systemPrompt.trim() });
    }

    const updateAssistant = (patch) => {
      setMessages((current) =>
        current.map((message) => (message.id === assistantId ? { ...message, ...patch } : message))
      );
    };

    try {
      const res = await requestChat({
        model,
        messages: payloadMessages,
        temperature,
        stream,
        signal: controller.signal
      });

      if (!res.ok) {
        const errorBody = await res.json().catch(() => ({}));
        const message = errorBody.error?.message || `Máy chủ trả về HTTP ${res.status}`;
        updateAssistant({ pending: false, error: message, content: "" });
        addHistoryEntry({
          time: new Date().toLocaleTimeString("vi-VN"),
          model,
          prompt: prompt.length > 36 ? `${prompt.slice(0, 36)}...` : prompt,
          latency: `${Date.now() - startedAt}ms`,
          status: `Lỗi ${res.status}`,
          ok: false
        });
        return;
      }

      if (stream) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let fullText = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            const dataStr = trimmed.slice(5).trim();
            if (!dataStr || dataStr === "[DONE]") continue;
            try {
              const chunk = JSON.parse(dataStr);
              const delta = chunk.choices?.[0]?.delta?.content;
              if (delta) {
                fullText += delta;
                updateAssistant({ content: fullText, pending: false });
              }
            } catch {
              // Bỏ qua mảnh dữ liệu không phải JSON hợp lệ
            }
          }
        }

        const latency = Date.now() - startedAt;
        updateAssistant({ content: fullText, pending: false, latency, model });
        addHistoryEntry({
          time: new Date().toLocaleTimeString("vi-VN"),
          model,
          prompt: prompt.length > 36 ? `${prompt.slice(0, 36)}...` : prompt,
          latency: `${latency}ms`,
          status: "Thành công",
          ok: true
        });
      } else {
        const data = await res.json();
        const fullText = data.choices?.[0]?.message?.content || "";
        const latency = Date.now() - startedAt;
        updateAssistant({ content: fullText, pending: false, latency, model });
        addHistoryEntry({
          time: new Date().toLocaleTimeString("vi-VN"),
          model,
          prompt: prompt.length > 36 ? `${prompt.slice(0, 36)}...` : prompt,
          latency: `${latency}ms`,
          status: "Thành công",
          ok: true
        });
      }
    } catch (err) {
      if (err.name === "AbortError") {
        updateAssistant({ pending: false, aborted: true });
        showToast("Đã dừng luồng phản hồi", "info");
      } else {
        updateAssistant({ pending: false, error: err.message || "Kết nối bị gián đoạn" });
        addHistoryEntry({
          time: new Date().toLocaleTimeString("vi-VN"),
          model,
          prompt: prompt.length > 36 ? `${prompt.slice(0, 36)}...` : prompt,
          latency: `${Date.now() - startedAt}ms`,
          status: "Thất bại",
          ok: false
        });
      }
    } finally {
      abortRef.current = null;
      setBusy(false);
      inputRef.current?.focus();
    }
  }, [addHistoryEntry, busy, draft, messages, model, showToast, stream, systemPrompt, temperature]);

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const clear = useCallback(() => {
    setMessages([]);
    showToast("Đã xóa lịch sử trò chuyện", "info");
  }, [showToast]);

  const onKeyDown = (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      send();
    }
  };

  // Uỷ quyền sự kiện sao chép cho nút nằm trong khối mã Markdown
  const onMessagesClick = useCallback(
    async (event) => {
      const button = event.target.closest("[data-md-copy]");
      if (!button) return;
      const code = button.closest(".md-code")?.querySelector("code")?.innerText || "";
      const ok = await copyText(code);
      showToast(ok ? "Đã sao chép đoạn mã" : "Không thể sao chép", ok ? "success" : "error");
    },
    [showToast]
  );

  return (
    <div class="chat">
      <div class="chat__toolbar">
        <div class="field">
          <label class="field__label" for="chat-model">
            Mô hình
          </label>
          <select
            id="chat-model"
            class="field__control"
            value={model}
            onChange={(e) => setModel(e.currentTarget.value)}
            disabled={busy}
          >
            {models.length === 0 ? <option value="">Đang tải danh sách mô hình...</option> : null}
            {models.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name || item.id} ({item.id})
              </option>
            ))}
          </select>
        </div>

        <div class="field">
          <label class="field__label" for="chat-temperature">
            Temperature: {temperature.toFixed(1)}
          </label>
          <input
            id="chat-temperature"
            type="range"
            min="0"
            max="1"
            step="0.1"
            value={temperature}
            onInput={(e) => setTemperature(Number(e.currentTarget.value))}
            aria-valuetext={temperature.toFixed(1)}
          />
        </div>

        <div class="field">
          <label class="field__label" for="chat-stream">
            Chế độ phản hồi
          </label>
          <select
            id="chat-stream"
            class="field__control"
            value={stream ? "stream" : "json"}
            onChange={(e) => setStream(e.currentTarget.value === "stream")}
            disabled={busy}
          >
            <option value="stream">Streaming (SSE)</option>
            <option value="json">JSON đầy đủ</option>
          </select>
        </div>
      </div>

      <div>
        <button
          type="button"
          class="chat__prompt-toggle"
          onClick={() => setShowSystemPrompt((value) => !value)}
          aria-expanded={showSystemPrompt}
          aria-controls="system-prompt-body"
        >
          <span>System prompt</span>
          <span aria-hidden="true">{showSystemPrompt ? "▲" : "▼"}</span>
        </button>
        {showSystemPrompt ? (
          <div class="chat__prompt-body" id="system-prompt-body">
            <div class="field">
              <label class="field__label" for="system-prompt">
                Nội dung hướng dẫn gửi kèm mỗi yêu cầu
              </label>
              <textarea
                id="system-prompt"
                class="field__control"
                rows="2"
                placeholder="Ví dụ: Bạn là trợ lý lập trình trả lời bằng tiếng Việt."
                value={systemPrompt}
                onInput={(e) => setSystemPrompt(e.currentTarget.value)}
              />
            </div>
          </div>
        ) : null}
      </div>

      <div
        class="chat__messages"
        ref={messagesRef}
        onClick={onMessagesClick}
        role="log"
        aria-live="polite"
      >
        <div class="msg msg--assistant">
          <div class="msg__avatar" aria-hidden="true">
            AI
          </div>
          <div class="msg__body">
            <div class="msg__bubble">{WELCOME_TEXT}</div>
          </div>
        </div>

        {messages.map((message) => (
          <ChatMessage key={message.id} message={message} onCopy={handleCopyMessage} />
        ))}
      </div>

      <div class="chat__hint">
        <span aria-hidden="true">↵</span>
        <span>Enter để gửi, Shift + Enter để xuống dòng</span>
        <span style="flex:1" />
        <button
          type="button"
          class="btn btn--text btn--sm"
          onClick={clear}
          disabled={busy || messages.length === 0}
        >
          Xóa hội thoại
        </button>
      </div>

      <div class="chat__composer">
        <label class="visually-hidden" for="chat-input">
          Nhập câu hỏi
        </label>
        <textarea
          id="chat-input"
          ref={inputRef}
          class="chat__input"
          rows="1"
          placeholder="Nhập câu hỏi..."
          value={draft}
          onInput={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={onKeyDown}
          disabled={!model}
        />
        {busy ? (
          <button type="button" class="btn btn--danger chat__send" onClick={stop}>
            Dừng
          </button>
        ) : (
          <button
            type="button"
            class="btn btn--filled chat__send"
            onClick={send}
            disabled={!draft.trim() || !model}
          >
            Gửi
          </button>
        )}
      </div>
    </div>
  );
}

// Hiển thị một lượt tin nhắn kèm trạng thái đang tạo, lỗi hoặc đã dừng
function ChatMessage({ message, onCopy }) {
  const isUser = message.role === "user";

  return (
    <div class={`msg ${isUser ? "msg--user" : "msg--assistant"}`}>
      <div class="msg__avatar" aria-hidden="true">
        {isUser ? "Bạn" : "AI"}
      </div>
      <div class="msg__body">
        {isUser ? (
          <div class="msg__bubble">{message.content}</div>
        ) : message.error ? (
          <div class="msg__bubble msg__bubble--error" role="alert">
            {message.error}
          </div>
        ) : message.pending && !message.content ? (
          <div class="msg__bubble">
            <span class="inline-loading">
              <span class="spinner" aria-hidden="true" /> Đang tạo câu trả lời...
            </span>
          </div>
        ) : (
          <div
            class="msg__bubble"
            dangerouslySetInnerHTML={{ __html: renderMarkdown(message.content) }}
          />
        )}

        {message.aborted ? <div class="msg__meta">Đã dừng theo yêu cầu</div> : null}

        {!isUser && !message.pending && message.content ? (
          <div class="msg__meta">
            <span>
              {message.model || ""}
              {message.latency ? ` · ${message.latency}ms` : ""}
            </span>
            <button
              type="button"
              class="btn btn--text btn--sm"
              onClick={() => onCopy(message.content)}
            >
              Sao chép
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
