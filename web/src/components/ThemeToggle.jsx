import { useEffect, useState } from "preact/hooks";
import { useToast } from "./Toast";

// Nút chuyển chế độ sáng tối, lưu lựa chọn vào localStorage
export function ThemeToggle() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme || "dark");
  const showToast = useToast();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("cb-theme", theme);
    } catch {
      // Bỏ qua khi trình duyệt chặn localStorage
    }
  }, [theme]);

  const toggle = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    showToast(`Đã chuyển sang giao diện ${next === "dark" ? "tối" : "sáng"}`);
  };

  const label = `Chuyển sang giao diện ${theme === "dark" ? "sáng" : "tối"}`;

  return (
    <button type="button" class="icon-btn" onClick={toggle} aria-label={label} title={label}>
      <span aria-hidden="true">{theme === "dark" ? "☀" : "☾"}</span>
    </button>
  );
}
