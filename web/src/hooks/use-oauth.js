import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { pollOAuthSession, startOAuthSession } from "../lib/api";
import { useToast } from "../components/Toast";
import { useAppStore } from "../state/app-store";

const MAX_POLL_MS = 10 * 60 * 1000;

// Quản lý vòng đời phiên đăng nhập OAuth: tạo phiên, hỏi trạng thái, hủy
export function useOAuth() {
  const showToast = useToast();
  const { refreshStatus } = useAppStore();
  const [phase, setPhase] = useState("idle");
  const [authUrl, setAuthUrl] = useState("");
  const [message, setMessage] = useState("");
  const timerRef = useRef(null);
  const cancelledRef = useRef(false);

  const stopPolling = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const reset = useCallback(() => {
    stopPolling();
    setPhase("idle");
    setMessage("");
    setAuthUrl("");
  }, [stopPolling]);

  const cancel = useCallback(() => {
    cancelledRef.current = true;
    reset();
  }, [reset]);

  const start = useCallback(async () => {
    cancelledRef.current = false;
    stopPolling();
    setPhase("starting");
    setMessage("Đang tạo phiên xác thực với CodeBuddy...");

    try {
      const data = await startOAuthSession();
      if (cancelledRef.current) return;

      setAuthUrl(data.authUrl);
      setPhase("waiting");
      setMessage("Đang chờ bạn cấp quyền trên tab đăng nhập CodeBuddy...");
      window.open(data.authUrl, "_blank", "noopener");

      const startedAt = Date.now();
      timerRef.current = setInterval(async () => {
        if (cancelledRef.current) return;
        if (Date.now() - startedAt > MAX_POLL_MS) {
          cancelledRef.current = true;
          reset();
          showToast("Phiên đăng nhập đã hết thời gian chờ, vui lòng thử lại", "error");
          return;
        }

        try {
          const result = await pollOAuthSession(data.state);
          if (cancelledRef.current) return;

          if (result.success) {
            cancelledRef.current = true;
            reset();
            showToast("Đăng nhập thành công", "success");
            refreshStatus();
          } else if (!result.pending) {
            cancelledRef.current = true;
            reset();
            showToast(`Xác thực thất bại: ${result.error || "không nhận được token"}`, "error");
          }
        } catch {
          // Lỗi mạng tạm thời: giữ nguyên vòng hỏi trạng thái
        }
      }, data.pollInterval || 3000);
    } catch (err) {
      if (cancelledRef.current) return;
      reset();
      showToast(`Không tạo được phiên OAuth: ${err.message}`, "error");
    }
  }, [refreshStatus, reset, showToast, stopPolling]);

  // Dừng vòng hỏi trạng thái khi component bị gỡ
  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      stopPolling();
    };
  }, [stopPolling]);

  return { phase, authUrl, message, start, cancel };
}
