import { useMemo, useState } from "preact/hooks";
import { CodeBlock } from "../components/CodeBlock";
import { useAppStore } from "../state/app-store";

const CLIENT_TABS = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex CLI" },
  { id: "cursor", label: "Cursor / Cline" },
  { id: "aider", label: "Aider" },
  { id: "sdk", label: "SDK / cURL" }
];

const SHELLS = [
  { id: "bash", label: "Bash / Zsh" },
  { id: "powershell", label: "PowerShell" },
  { id: "cmd", label: "CMD" }
];

// Tạo đoạn lệnh thiết lập biến môi trường theo từng shell
function buildClaudeSnippet(shell, baseUrl) {
  if (shell === "powershell") {
    return `$env:ANTHROPIC_BASE_URL="${baseUrl}"
$env:ANTHROPIC_AUTH_TOKEN="sk-codebuddy"
$env:CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY="1"
claude`;
  }
  if (shell === "cmd") {
    return `set ANTHROPIC_BASE_URL=${baseUrl}
set ANTHROPIC_AUTH_TOKEN=sk-codebuddy
set CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1
claude`;
  }
  return `export ANTHROPIC_BASE_URL="${baseUrl}"
export ANTHROPIC_AUTH_TOKEN="sk-codebuddy"
export CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1
claude`;
}

// Trang hướng dẫn cấu hình các công cụ AI phổ biến
export function ClientsView() {
  const { status } = useAppStore();
  const [client, setClient] = useState("claude");
  const [shell, setShell] = useState("bash");

  const origin = window.location.origin;
  const baseUrl = `${origin}/v1`;
  const defaultModel = status?.models?.[0]?.id || "glm-5.2";

  const snippets = useMemo(
    () => ({
      codexConfig: `model = "${defaultModel}"
model_provider = "codebuddy"
model_reasoning_effort = "medium"
model_context_window = 200000

[model_providers.codebuddy]
name = "CodeBuddy Proxy"
base_url = "${baseUrl}"
wire_api = "responses"`,
      codexRun: `codex -p codebuddy
# hoặc chỉ định mô hình trực tiếp
codex -p codebuddy -m ${defaultModel}`,
      aider: `export OPENAI_API_BASE="${baseUrl}"
export OPENAI_API_KEY="sk-codebuddy"
aider --model openai/${defaultModel}`,
      python: `from openai import OpenAI

client = OpenAI(
    base_url="${baseUrl}",
    api_key="sk-codebuddy",
)

stream = client.chat.completions.create(
    model="${defaultModel}",
    messages=[{"role": "user", "content": "Hello CodeBuddy!"}],
    stream=True,
)

for chunk in stream:
    print(chunk.choices[0].delta.content or "", end="")`,
      curl: `curl ${baseUrl}/chat/completions \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer sk-codebuddy" \\
  -d '{
    "model": "${defaultModel}",
    "messages": [{"role": "user", "content": "Xin chào"}]
  }'`
    }),
    [baseUrl, defaultModel]
  );

  return (
    <div class="clients">
      <div class="stack gap-1">
        <h2 class="view__title">Tích hợp công cụ</h2>
        <p class="view__description">
          Cấu hình các trợ lý lập trình và SDK để dùng chung một cổng proxy CodeBuddy.
        </p>
      </div>

      <section class="card card--outlined">
        <div class="segmented" role="tablist" aria-label="Chọn công cụ cần cấu hình">
          {CLIENT_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              class="segmented__item"
              aria-selected={client === tab.id}
              aria-controls={`panel-${tab.id}`}
              id={`tab-${tab.id}`}
              onClick={() => setClient(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div
          id={`panel-${client}`}
          role="tabpanel"
          aria-labelledby={`tab-${client}`}
          class="client-panel"
          style="margin-top: var(--md-space-4)"
        >
          {client === "claude" ? (
            <>
              <p class="client-panel__desc">
                Claude Code gọi thẳng vào cổng Anthropic của proxy. Proxy tự chuyển prompt, tool
                call và SSE sang định dạng CodeBuddy.
              </p>
              <div class="shell-switch" role="group" aria-label="Chọn shell">
                {SHELLS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    class={`btn btn--sm ${shell === item.id ? "btn--tonal" : "btn--outlined"}`}
                    aria-pressed={shell === item.id}
                    onClick={() => setShell(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <CodeBlock
                label={SHELLS.find((item) => item.id === shell)?.label || "Shell"}
                code={buildClaudeSnippet(shell, baseUrl)}
                copyLabel="Sao chép lệnh"
              />
            </>
          ) : null}

          {client === "codex" ? (
            <>
              <p class="client-panel__desc">
                Tạo tệp cấu hình dưới đây rồi chạy <code>codex -p codebuddy</code>. Proxy phục vụ
                Responses API nên Codex dùng được đầy đủ tool calling.
              </p>
              <CodeBlock label="~/.codex/codebuddy.config.toml" code={snippets.codexConfig} />
              <CodeBlock label="Lệnh chạy" code={snippets.codexRun} />
            </>
          ) : null}

          {client === "cursor" ? (
            <>
              <p class="client-panel__desc">
                Mở <strong>Cursor Settings → Models</strong> hoặc cấu hình extension{" "}
                <strong>Roo Code / Cline</strong> trong VS Code với các thông số sau.
              </p>
              <dl class="spec-list">
                <dt>OpenAI Base URL</dt>
                <dd>{baseUrl}</dd>
                <dt>OpenAI API Key</dt>
                <dd>sk-codebuddy</dd>
                <dt>Model</dt>
                <dd>{defaultModel}</dd>
              </dl>
            </>
          ) : null}

          {client === "aider" ? (
            <>
              <p class="client-panel__desc">
                Thiết lập biến môi trường rồi khởi động Aider qua cổng tương thích OpenAI của proxy.
              </p>
              <CodeBlock label="Lệnh khởi động Aider" code={snippets.aider} />
            </>
          ) : null}

          {client === "sdk" ? (
            <>
              <p class="client-panel__desc">
                Ví dụ gọi API bằng thư viện <strong>openai-python</strong> hoặc{" "}
                <strong>cURL</strong>.
              </p>
              <CodeBlock label="Python" code={snippets.python} />
              <CodeBlock label="cURL" code={snippets.curl} />
            </>
          ) : null}
        </div>
      </section>
    </div>
  );
}
