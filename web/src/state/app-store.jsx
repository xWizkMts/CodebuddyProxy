import { createContext } from "preact";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { fetchStatus, fetchUsage, pingServer } from "../lib/api";

const AppStoreContext = createContext(null);

// Giữ trạng thái dùng chung: phiên đăng nhập, hạn mức, độ trễ và lịch sử yêu cầu
export function AppStoreProvider({ children }) {
  const [status, setStatus] = useState(null);
  const [statusError, setStatusError] = useState(null);
  const [usage, setUsage] = useState(null);
  const [usageError, setUsageError] = useState(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [latency, setLatency] = useState(null);
  const [pingError, setPingError] = useState(false);
  const [history, setHistory] = useState([]);
  const statusRequestId = useRef(0);

  const refreshStatus = useCallback(async () => {
    const requestId = ++statusRequestId.current;
    try {
      const data = await fetchStatus();
      if (requestId !== statusRequestId.current) return null;
      setStatus(data);
      setStatusError(null);
      return data;
    } catch (err) {
      if (requestId !== statusRequestId.current) return null;
      setStatusError(err.message || "Không tải được trạng thái");
      return null;
    }
  }, []);

  const refreshUsage = useCallback(async () => {
    setUsageLoading(true);
    try {
      const data = await fetchUsage();
      if (!data.success) throw new Error("Máy chủ không trả về dữ liệu hạn mức");
      setUsage(data);
      setUsageError(null);
      return data;
    } catch (err) {
      setUsageError(err.message || "Không tải được hạn mức");
      return null;
    } finally {
      setUsageLoading(false);
    }
  }, []);

  const addHistoryEntry = useCallback((entry) => {
    setHistory((current) => [entry, ...current].slice(0, 25));
  }, []);

  const clearHistory = useCallback(() => setHistory([]), []);

  // Đo độ trễ máy chủ ngay khi mở trang và lặp lại mỗi 10 giây
  useEffect(() => {
    let cancelled = false;

    const runPing = async () => {
      try {
        const ms = await pingServer();
        if (cancelled) return;
        setLatency(ms);
        setPingError(false);
      } catch {
        if (cancelled) return;
        setPingError(true);
        setLatency(null);
      }
    };

    runPing();
    const timer = setInterval(runPing, 10000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  // Tự nạp hạn mức khi đã đăng nhập
  useEffect(() => {
    if (status?.authenticated) refreshUsage();
    else setUsage(null);
  }, [status?.authenticated, refreshUsage]);

  const value = useMemo(
    () => ({
      status,
      statusError,
      usage,
      usageError,
      usageLoading,
      latency,
      pingError,
      history,
      refreshStatus,
      refreshUsage,
      addHistoryEntry,
      clearHistory
    }),
    [
      status,
      statusError,
      usage,
      usageError,
      usageLoading,
      latency,
      pingError,
      history,
      refreshStatus,
      refreshUsage,
      addHistoryEntry,
      clearHistory
    ]
  );

  return <AppStoreContext.Provider value={value}>{children}</AppStoreContext.Provider>;
}

// Truy cập kho trạng thái dùng chung
export function useAppStore() {
  const store = useContext(AppStoreContext);
  if (!store) throw new Error("useAppStore phải nằm trong AppStoreProvider");
  return store;
}
