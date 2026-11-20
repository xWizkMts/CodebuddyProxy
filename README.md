# CodeBuddy Global Proxy & OAuth Gateway

Cổng proxy chuyển tiếp nhẹ cho CodeBuddy Global (`www.codebuddy.ai`) với giao diện web 1 trang đơn giản để thực hiện đăng nhập OAuth và quản lý token.

## Tính năng chính

- **OAuth 1 chạm**: Trang web tinh gọn duy nhất để đăng nhập tài khoản CodeBuddy Global qua trình duyệt.
- **Tự động làm mới Token**: Tự động lưu trữ và gia hạn token khi sắp hết hạn mà không cần đăng nhập lại.
- **OpenAI-Compatible Endpoint**: Hỗ trợ `/v1/chat/completions` và `/v1/models` (tương thích mọi SDK và công cụ OpenAI).
- **Anthropic-Compatible Endpoint**: Hỗ trợ `/v1/messages` cho Claude Code, Cursor, Cline, OpenCode...
- **OpenAI Responses Endpoint**: Hỗ trợ `/v1/responses` cho Codex CLI và các công cụ dùng Responses API.
- **Xử lý Streaming & Non-Streaming**: Hỗ trợ đầy đủ SSE real-time và gom dữ liệu trả lời JSON.
- **Tự thử lại khi mô hình bận**: Lỗi xếp hàng/mô hình bận của CodeBuddy (`6020`, `6021`, `6022`) được quy về `529 overloaded_error`, tự động thử lại vài lần trước khi trả lỗi cho client.
- **Nhật ký vận hành**: Ghi log yêu cầu, phản hồi, các lần thử lại và lỗi upstream mà không in nội dung hội thoại hay khóa API.
- **Theo dõi hạn mức (Quota)**: Xem chi tiết dung lượng và ngày làm mới gói cước của tài khoản.
- **Giao diện Preact + Material Design 3**: Bảng điều khiển dạng ứng dụng web với design token ngữ nghĩa, chế độ sáng/tối và bố cục thích ứng (navigation bar trên mobile, navigation rail trên màn rộng).

## Cài đặt & Khởi chạy

```bash
# Cài đặt dependency
npm install

# Build giao diện web (bắt buộc trước lần chạy đầu)
npm run build

# Khởi chạy máy chủ
npm start

# Hoặc chế độ dev (tự reload khi sửa code máy chủ)
npm run dev
```

Phát triển giao diện: chạy `npm run dev:web` để mở Vite dev server tại `http://localhost:5173`,
proxy tự động chuyển tiếp các yêu cầu `/api`, `/v1` và `/health` sang máy chủ cổng `8088`.

Mặc định máy chủ lắng nghe tại cổng `8088`. Mở trình duyệt tại:
👉 `http://localhost:8088`

## Hướng dẫn tích hợp

### 1. Claude Code CLI

```bash
export ANTHROPIC_BASE_URL="http://localhost:8088/v1"
export ANTHROPIC_AUTH_TOKEN="sk-codebuddy"
export CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1
claude
```

- Base URL có hoặc không có `/v1` đều được (`http://localhost:8088` hoặc `http://localhost:8088/v1`).
- `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1` giúp lệnh `/model` hiển thị danh sách model CodeBuddy lấy từ `/v1/models` (các dòng có hậu tố `(CodeBuddy)`).
- Có thể ghim model cho từng alias của Claude Code:
  ```bash
  export ANTHROPIC_DEFAULT_OPUS_MODEL="glm-5.2"
  export ANTHROPIC_DEFAULT_SONNET_MODEL="deepseek-v4.1-flash"
  export ANTHROPIC_DEFAULT_HAIKU_MODEL="deepseek-v4.1-flash"
  ```
- Model Claude mặc định (`claude-*`, `opus`, `sonnet`, `haiku`) tự động được chuyển sang model CodeBuddy mặc định (`glm-5.2`), có thể đổi bằng `CODEBUDDY_DEFAULT_MODEL`.

### Biến môi trường

| Biến                      | Mặc định  | Ý nghĩa                                    |
| ------------------------- | --------- | ------------------------------------------ |
| `PORT`                    | `8088`    | Cổng máy chủ                               |
| `HOST`                    | `0.0.0.0` | Địa chỉ lắng nghe                          |
| `CODEBUDDY_DEFAULT_MODEL` | `glm-5.2` | Model dùng cho tên Claude không xác định   |
| `CODEBUDDY_MAX_ATTEMPTS`  | `4`       | Số lần gọi upstream tối đa cho mỗi yêu cầu |
| `CODEBUDDY_LOG`           | bật       | Đặt `0` để tắt log vận hành                |

Khi upstream báo mô hình bận, proxy trả HTTP `529` kèm `x-should-retry: true` để Claude Code tự thử lại. Lỗi hết hạn mức `6004` trả HTTP `429` kèm `Retry-After` và không thử lại.

### 2. Cursor / Cline / Windsurf / Aider

- **Base URL / API Base**: `http://localhost:8088/v1`
- **API Key**: `sk-codebuddy` (hoặc bất kỳ chuỗi ký tự nào)
- **Model**: `glm-5.2`, `minimax-m3`, `deepseek-v4-pro`, `deepseek-v4.1-flash`, `kimi-k2.7`...

### 3. Codex CLI (Responses API)

Tạo profile trong `~/.codex/codebuddy.config.toml`:

```toml
model = "glm-5.2"
model_provider = "codebuddy"
model_reasoning_effort = "medium"
model_context_window = 200000

[model_providers.codebuddy]
name = "CodeBuddy Proxy"
base_url = "http://localhost:8088/v1"
wire_api = "responses"
```

Chạy: `codex -p codebuddy`

- Proxy hỗ trợ `POST /v1/responses` với `input` dạng chuỗi hoặc mảng mục hội thoại (`message`, `function_call`, `function_call_output`, `input_image`).
- Hỗ trợ đầy đủ `instructions`, `tools`, `tool_choice`, `text.format` (json_schema), `reasoning.effort`, `max_output_tokens` và streaming SSE.
- Luồng SSE phát các sự kiện chuẩn `response.created`, `response.output_text.delta`, `response.function_call_arguments.delta`, `response.completed`, `response.failed`.
- Đã kiểm chứng với Codex CLI `0.167.0`: đọc/ghi tệp, gọi shell, `apply_patch`, multi-turn và `codex exec resume`.

### 4. Curl

```bash
curl http://localhost:8088/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "glm-5.2",
    "messages": [{"role": "user", "content": "Xin chào"}],
    "stream": false
  }'
```

```bash
curl http://localhost:8088/v1/responses \
  -H "Content-Type: application/json" \
  -d '{
    "model": "glm-5.2",
    "input": "Xin chào",
    "stream": false
  }'
```
