# CodeBuddy Global Proxy & OAuth Gateway

Cổng proxy chuyển tiếp nhẹ cho CodeBuddy Global (`www.codebuddy.ai`) với giao diện web 1 trang đơn giản để thực hiện đăng nhập OAuth và quản lý token.

## Tính năng chính

- **OAuth 1 chạm**: Trang web tinh gọn duy nhất để đăng nhập tài khoản CodeBuddy Global qua trình duyệt.
- **Tự động làm mới Token**: Tự động lưu trữ và gia hạn token khi sắp hết hạn mà không cần đăng nhập lại.
- **OpenAI-Compatible Endpoint**: Hỗ trợ `/v1/chat/completions` và `/v1/models` (tương thích mọi SDK và công cụ OpenAI).
- **Anthropic-Compatible Endpoint**: Hỗ trợ `/v1/messages` cho Claude Code, Cursor, Cline, OpenCode...
- **Xử lý Streaming & Non-Streaming**: Hỗ trợ đầy đủ SSE real-time và gom dữ liệu trả lời JSON.
- **Theo dõi hạn mức (Quota)**: Xem chi tiết dung lượng và ngày làm mới gói cước của tài khoản.

## Cài đặt & Khởi chạy

```bash
# Cài đặt dependency
npm install

# Khởi chạy máy chủ
npm start

# Hoặc chế độ dev (tự reload khi sửa code)
npm run dev
```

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

### 2. Cursor / Cline / Windsurf / Aider
- **Base URL / API Base**: `http://localhost:8088/v1`
- **API Key**: `sk-codebuddy` (hoặc bất kỳ chuỗi ký tự nào)
- **Model**: `glm-5.2`, `minimax-m3`, `deepseek-v4-pro`, `deepseek-v4.1-flash`, `kimi-k2.7`...

### 3. Curl
```bash
curl http://localhost:8088/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "glm-5.2",
    "messages": [{"role": "user", "content": "Xin chào"}],
    "stream": false
  }'
```
