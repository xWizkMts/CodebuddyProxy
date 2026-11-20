import { useAppStore } from "../state/app-store";

// Trang nhật ký các lần gọi chat thực hiện trên giao diện
export function HistoryView() {
  const { history, clearHistory } = useAppStore();

  return (
    <div class="view">
      <div class="stack gap-1">
        <h2 class="view__title">Lịch sử yêu cầu</h2>
        <p class="view__description">
          Nhật ký các lần gọi chat trực tiếp từ trang thử nghiệm. Dữ liệu chỉ lưu trong phiên trình
          duyệt hiện tại.
        </p>
      </div>

      <section class="card card--outlined">
        <div class="card__header">
          <div>
            <h3 class="card__title">
              <span aria-hidden="true">≡</span> Yêu cầu gần đây
            </h3>
            <p class="card__subtitle">
              {history.length > 0
                ? `${history.length} yêu cầu, mới nhất ở trên`
                : "Chưa có yêu cầu nào"}
            </p>
          </div>
          <button
            type="button"
            class="btn btn--outlined btn--sm"
            onClick={clearHistory}
            disabled={history.length === 0}
          >
            Xóa nhật ký
          </button>
        </div>

        {history.length === 0 ? (
          <div class="state">
            <div class="state__icon" aria-hidden="true">
              ◌
            </div>
            <div class="state__title">Chưa có yêu cầu nào</div>
            <p class="state__body">
              Mở trang Chat, gửi một câu hỏi rồi quay lại đây để xem độ trễ và trạng thái từng lần
              gọi.
            </p>
          </div>
        ) : (
          <div class="history-table__scroll">
            <table class="history-table">
              <caption class="visually-hidden">Danh sách yêu cầu chat gần đây</caption>
              <thead>
                <tr>
                  <th scope="col">Thời gian</th>
                  <th scope="col">Mô hình</th>
                  <th scope="col">Yêu cầu</th>
                  <th scope="col">Độ trễ</th>
                  <th scope="col">Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {history.map((entry, index) => (
                  <tr key={`${entry.time}-${index}`}>
                    <td class="history-table__time" data-label="Thời gian">
                      {entry.time}
                    </td>
                    <td data-label="Mô hình">
                      <code>{entry.model}</code>
                    </td>
                    <td class="history-table__prompt" data-label="Yêu cầu">
                      {entry.prompt}
                    </td>
                    <td class="history-table__latency" data-label="Độ trễ">
                      {entry.latency}
                    </td>
                    <td data-label="Trạng thái">
                      <span class={`chip ${entry.ok ? "chip--success" : "chip--error"}`}>
                        <span class="status-dot" aria-hidden="true" />
                        {entry.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
