import { createContext } from "preact";
import { useCallback, useContext, useMemo, useState } from "preact/hooks";

const ToastContext = createContext(() => {});

// Cung cấp hàm hiển thị snackbar cho toàn bộ cây component
export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);

  const showToast = useCallback((message, type = "info") => {
    const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    setToasts((current) => [...current, { id, message, type }]);
    setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id));
    }, 3600);
  }, []);

  const dismiss = useCallback((id) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const value = useMemo(() => showToast, [showToast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div class="toast-region" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} class={`toast toast--${toast.type}`}>
            <span class="toast__icon" aria-hidden="true">
              {toastIcon(toast.type)}
            </span>
            <span class="toast__message">{toast.message}</span>
            <button
              type="button"
              class="icon-btn icon-btn--sm toast__close"
              aria-label="Đóng thông báo"
              onClick={() => dismiss(toast.id)}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

// Trả về biểu tượng tương ứng với loại thông báo
function toastIcon(type) {
  if (type === "success") return "✓";
  if (type === "error") return "!";
  return "i";
}

// Truy cập hàm hiển thị snackbar từ bất kỳ component con
export function useToast() {
  return useContext(ToastContext);
}
