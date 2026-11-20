import { useEffect, useState } from "preact/hooks";
import { ThemeToggle } from "./components/ThemeToggle";
import { useAppStore } from "./state/app-store";
import { DashboardView } from "./views/dashboard";
import { ChatView } from "./views/chat";
import { ClientsView } from "./views/clients";
import { HistoryView } from "./views/history";

const TABS = [
  { id: "dashboard", label: "Tổng quan", icon: "◫" },
  { id: "chat", label: "Chat", icon: "◌" },
  { id: "clients", label: "Tích hợp", icon: "⌘" },
  { id: "history", label: "Lịch sử", icon: "≡" }
];

// Đọc tab hiện tại từ hash của URL
function readTabFromHash() {
  const id = window.location.hash.replace(/^#\/?/, "");
  return TABS.some((tab) => tab.id === id) ? id : "dashboard";
}

export function App() {
  const [tab, setTab] = useState(readTabFromHash);
  const { status, latency, pingError } = useAppStore();

  // Đồng bộ tab với hash để hỗ trợ nút back/forward và liên kết trực tiếp
  useEffect(() => {
    const onHashChange = () => setTab(readTabFromHash());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const selectTab = (id) => {
    window.location.hash = `#/${id}`;
    setTab(id);
  };

  const authenticated = Boolean(status?.authenticated);
  const pingLabel = pingError
    ? "Mất kết nối"
    : latency === null
      ? "Đang kiểm tra"
      : `Trực tuyến · ${latency}ms`;
  const pingClass = pingError ? "status-chip--error" : latency === null ? "" : "status-chip--ok";

  return (
    <div class="app">
      <header class="app__bar">
        <div class="app__brand">
          <div class="app__logo" aria-hidden="true">
            CB
          </div>
          <div class="app__titles">
            <div class="app__title">
              <span>CodeBuddy Proxy</span>
              {status?.version ? <span class="app__version">v{status.version}</span> : null}
            </div>
            <div class="app__subtitle">
              Cổng AI Gateway cho Claude Code, Cursor, Cline và công cụ tương thích OpenAI
            </div>
          </div>
        </div>

        <div class="app__actions">
          <span class={`status-chip ${pingClass}`} title="Độ trễ máy chủ cục bộ">
            <span class="status-dot" aria-hidden="true" />
            <span class="status-chip__text">{pingLabel}</span>
            <span class="visually-hidden">Trạng thái máy chủ: {pingLabel}</span>
          </span>

          <span
            class={`status-chip ${authenticated ? "status-chip--ok" : "status-chip--error"}`}
            title={authenticated ? "Đã kết nối CodeBuddy Global" : "Chưa đăng nhập CodeBuddy"}
          >
            <span class="status-dot" aria-hidden="true" />
            <span class="status-chip__text">{authenticated ? "Đã kết nối" : "Chưa đăng nhập"}</span>
            <span class="visually-hidden">
              Trạng thái đăng nhập: {authenticated ? "đã kết nối" : "chưa đăng nhập"}
            </span>
          </span>

          <ThemeToggle />
        </div>
      </header>

      <div class="app__body">
        <nav class="nav-rail" aria-label="Điều hướng chính">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              class="nav-rail__item"
              aria-current={tab === item.id ? "page" : undefined}
              onClick={() => selectTab(item.id)}
            >
              <span class="nav-rail__icon" aria-hidden="true">
                {item.icon}
              </span>
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <main class="app__main" id="main-content">
          {tab === "dashboard" && <DashboardView />}
          {tab === "chat" && <ChatView />}
          {tab === "clients" && <ClientsView />}
          {tab === "history" && <HistoryView />}
        </main>
      </div>

      <nav class="nav-bar" aria-label="Điều hướng chính">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            class="nav-bar__item"
            aria-current={tab === item.id ? "page" : undefined}
            onClick={() => selectTab(item.id)}
          >
            <span class="nav-bar__icon" aria-hidden="true">
              {item.icon}
            </span>
            <span class="nav-bar__label">{item.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
