import { useCallback } from "preact/hooks";
import { copyText } from "../lib/clipboard";
import { useToast } from "./Toast";

// Khối mã có nhãn và nút sao chép
export function CodeBlock({ label, code, copyLabel = "Sao chép" }) {
  const showToast = useToast();

  const handleCopy = useCallback(async () => {
    const ok = await copyText(code);
    showToast(ok ? "Đã sao chép vào bộ nhớ tạm" : "Không thể sao chép", ok ? "success" : "error");
  }, [code, showToast]);

  return (
    <div class="code-block">
      <div class="code-block__header">
        <span class="code-block__label">{label}</span>
        <button type="button" class="btn btn--text btn--sm" onClick={handleCopy}>
          {copyLabel}
        </button>
      </div>
      <pre class="code-block__content">{code}</pre>
    </div>
  );
}
