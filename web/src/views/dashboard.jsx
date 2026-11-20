import { useCallback } from "preact/hooks";
import { CodeBlock } from "../components/CodeBlock";
import { useToast } from "../components/Toast";
import { logoutSession } from "../lib/api";
import { useOAuth } from "../hooks/use-oauth";
import { useAppStore } from "../state/app-store";

// Định dạng thời điểm hết hạn token kèm thời lượng còn lại
function formatExpiry(expiresAt) {
  if (!expiresAt) return "Chưa có thông tin hạn dùng";
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return "Hạn dùng không hợp lệ";
  const hours = Math.round((date.getTime() - Date.now()) / 3600000);
  const suffix = hours > 0 ? `còn khoảng ${hours} giờ` : "sắp hết hạn";
  return `Hạn dùng ${date.toLocaleString("vi-VN")} · ${suffix}`;
}

// Trang tổng quan: trạng thái đăng nhập, hạn mức tài nguyên và địa chỉ cổng proxy
export function DashboardView() {
  const { status, statusError, usage, usageError, usageLoading, refreshStatus, refreshUsage } =
    useAppStore();
  const showToast = useToast();
  const oauth = useOAuth();

  const authenticated = Boolean(status?.authenticated);
  const origin = window.location.origin;
  const baseUrl = `${origin}/v1`;

  const handleLogout = useCallback(async () => {
    if (!window.confirm("Bạn có chắc chắn muốn đăng xuất khỏi CodeBuddy?")) return;
    try {
      await logoutSession();
      showToast("Đã đăng xuất", "info");
      await refreshStatus();
    } catch (err) {
      showToast(`Không đăng xuất được: ${err.message}`, "error");
    }
  }, [refreshStatus, showToast]);

  const handleRefreshUsage = useCallback(async () => {
    const data = await refreshUsage();
    if (data) showToast("Đã cập nhật hạn mức tài nguyên", "success");
    else showToast("Không tải được hạn mức", "error");
  }, [refreshUsage, showToast]);

  return (
    <div class="view">
      <div class="stack gap-1">
        <h2 class="view__title">Tổng quan</h2>
        <p class="view__description">
          Kết nối tài khoản CodeBuddy Global, theo dõi hạn mức và lấy địa chỉ cổng proxy để cấu hình
          công cụ AI.
        </p>
      </div>

      <section class="card card--outlined" aria-labelledby="auth-heading">
        <div class="card__header">
          <div>
            <h3 class="card__title" id="auth-heading">
              <span aria-hidden="true">◍</span> Xác thực CodeBuddy Global
            </h3>
            <p class="card__subtitle">
              Token được lưu cục bộ trên máy chủ proxy và tự động làm mới khi gần hết hạn.
            </p>
          </div>
          {statusError ? <span class="chip chip--error">Mất kết nối máy chủ</span> : null}
        </div>

        {oauth.phase !== "idle" ? (
          <div class="auth-panel auth-panel--pending">
            <div class="auth-panel__info">
              <div class="auth-panel__headline">
                <span class="spinner" aria-hidden="true" />
                <span>{oauth.message}</span>
              </div>
              <p class="auth-panel__detail">
                Trình duyệt đã mở tab cấp quyền. Hoàn tất đăng nhập ở đó để proxy nhận token tự
                động.
              </p>
            </div>
            <div class="auth-panel__actions">
              <a
                class="btn btn--filled"
                href={oauth.authUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Mở lại trang đăng nhập
              </a>
              <button type="button" class="btn btn--outlined" onClick={oauth.cancel}>
                Hủy bỏ
              </button>
            </div>
          </div>
        ) : authenticated ? (
          <div class="auth-panel">
            <div class="auth-panel__info">
              <div class="auth-panel__headline">
                <span class="status-dot" style="color: var(--md-success)" aria-hidden="true" />
                <span>Đã kết nối với {status.provider || "CodeBuddy Global"}</span>
              </div>
              <p class="auth-panel__detail">{formatExpiry(status.expiresAt)}</p>
            </div>
            <div class="auth-panel__actions">
              <button
                type="button"
                class="btn btn--tonal"
                onClick={handleRefreshUsage}
                disabled={usageLoading}
              >
                {usageLoading ? <span class="spinner" aria-hidden="true" /> : null}
                Cập nhật hạn mức
              </button>
              <button type="button" class="btn btn--danger" onClick={handleLogout}>
                Đăng xuất
              </button>
            </div>
          </div>
        ) : (
          <div class="auth-panel">
            <div class="auth-panel__info">
              <div class="auth-panel__headline">
                <span class="status-dot" style="color: var(--md-error)" aria-hidden="true" />
                <span>Chưa có phiên đăng nhập</span>
              </div>
              <p class="auth-panel__detail">
                Đăng nhập bằng tài khoản CodeBuddy Global để proxy có thể gọi mô hình thay bạn.
              </p>
            </div>
            <div class="auth-panel__actions">
              <button type="button" class="btn btn--filled" onClick={oauth.start}>
                Đăng nhập CodeBuddy
              </button>
            </div>
          </div>
        )}
      </section>

      {authenticated ? (
        <section class="card card--outlined" aria-labelledby="usage-heading">
          <div class="card__header">
            <div>
              <h3 class="card__title" id="usage-heading">
                <span aria-hidden="true">◧</span> Hạn mức tài nguyên
              </h3>
              <p class="card__subtitle">
                {usage?.plan
                  ? `Gói cước: ${usage.plan}`
                  : usageLoading
                    ? "Đang tải thông tin gói cước..."
                    : "Chưa có dữ liệu gói cước"}
              </p>
            </div>
            <button
              type="button"
              class="icon-btn"
              onClick={handleRefreshUsage}
              disabled={usageLoading}
              aria-label="Làm mới hạn mức"
              title="Làm mới hạn mức"
            >
              {usageLoading ? <span class="spinner" aria-hidden="true" /> : "↻"}
            </button>
          </div>

          {usageError ? (
            <div class="state">
              <div class="state__icon" aria-hidden="true">
                !
              </div>
              <div class="state__title">Không tải được hạn mức</div>
              <p class="state__body">{usageError}</p>
              <button type="button" class="btn btn--outlined btn--sm" onClick={handleRefreshUsage}>
                Thử lại
              </button>
            </div>
          ) : !usage?.quotas?.length ? (
            <div class="state">
              {usageLoading ? (
                <div class="inline-loading">
                  <span class="spinner" aria-hidden="true" /> Đang tải hạn mức...
                </div>
              ) : (
                <>
                  <div class="state__icon" aria-hidden="true">
                    ◌
                  </div>
                  <div class="state__title">Chưa có dữ liệu hạn mức</div>
                  <p class="state__body">Máy chủ chưa trả về hạn mức nào cho tài khoản này.</p>
                </>
              )}
            </div>
          ) : (
            <div class="grid-2">
              {usage.quotas.map((quota) => (
                <QuotaCard key={quota.name} quota={quota} />
              ))}
            </div>
          )}
        </section>
      ) : null}

      <section class="card card--outlined" aria-labelledby="endpoint-heading">
        <div class="card__header">
          <div>
            <h3 class="card__title" id="endpoint-heading">
              <span aria-hidden="true">⇄</span> Địa chỉ cổng proxy cục bộ
            </h3>
            <p class="card__subtitle">Trỏ Base URL của công cụ AI về các địa chỉ dưới đây.</p>
          </div>
        </div>

        <div class="endpoint-grid">
          <CodeBlock label="OpenAI Chat Completions" code={baseUrl} />
          <CodeBlock label="OpenAI Responses (Codex)" code={baseUrl} />
          <CodeBlock label="Anthropic Messages" code={baseUrl} />
          <CodeBlock label="API Key (giá trị bất kỳ)" code="sk-codebuddy" />
        </div>
      </section>
    </div>
  );
}

// Hiển thị một mục hạn mức kèm thanh tiến trình và mức cảnh báo
function QuotaCard({ quota }) {
  const percentage = Number.isFinite(quota.percentage)
    ? Math.min(100, Math.max(0, quota.percentage))
    : 0;
  const used = Number.isFinite(quota.used) ? quota.used.toFixed(2) : "—";
  const total = Number.isFinite(quota.total) ? quota.total.toFixed(2) : "—";

  let barClass = "progress__bar";
  let level = "bình thường";
  if (percentage > 85) {
    barClass += " progress__bar--error";
    level = "sắp cạn";
  } else if (percentage > 65) {
    barClass += " progress__bar--warning";
    level = "đang tăng";
  }

  const resetLabel = quota.resetAt
    ? `Làm mới ${new Date(quota.resetAt).toLocaleDateString("vi-VN")}`
    : "Chưa rõ ngày làm mới";

  return (
    <div class="quota">
      <div class="quota__top">
        <span class="quota__name">{quota.name}</span>
        <span class="quota__reset">{resetLabel}</span>
      </div>
      <div class="quota__stats">
        <span>
          {used} / {total}
        </span>
        <span class="quota__percent">{percentage}%</span>
      </div>
      <div
        class="progress"
        role="progressbar"
        aria-valuenow={percentage}
        aria-valuemin="0"
        aria-valuemax="100"
        aria-label={`${quota.name}: đã dùng ${percentage}%, mức ${level}`}
      >
        <div class={barClass} style={{ width: `${percentage}%` }} />
      </div>
    </div>
  );
}
