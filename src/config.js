// Cấu hình các tham số hệ thống và nhà cung cấp CodeBuddy Global

export const PORT = process.env.PORT || 8088;
export const HOST = process.env.HOST || "0.0.0.0";

export const CODEBUDDY_GLOBAL = {
  id: "codebuddy-intl",
  name: "CodeBuddy Global",
  alias: "cbai",
  chatUrl: "https://www.codebuddy.ai/v2/chat/completions",
  stateUrl: "https://www.codebuddy.ai/v2/plugin/auth/state",
  tokenUrl: "https://www.codebuddy.ai/v2/plugin/auth/token",
  refreshUrl: "https://www.codebuddy.ai/v2/plugin/auth/token/refresh",
  usageUrl: "https://www.codebuddy.ai/v2/billing/meter/get-user-resource",
  platform: "ide",
  userAgent: "IDE/2.108.1 CodeBuddy/2.108.1",
  oauthUserAgent: "IDE/2.63.2 CodeBuddy/2.63.2",
  domain: "www.codebuddy.ai",
  pollInterval: 3000,
  headers: {
    "User-Agent": "IDE/2.108.1 CodeBuddy/2.108.1",
    "X-Product": "SaaS",
    "X-IDE-Type": "IDE",
    "X-IDE-Name": "IDE",
    "x-requested-with": "XMLHttpRequest",
    "x-codebuddy-request": "1"
  },
  models: [
    { id: "glm-5.2", name: "GLM-5.2" },
    { id: "glm-5.1", name: "GLM-5.1" },
    { id: "glm-5.0", name: "GLM-5.0" },
    { id: "glm-5.0-turbo", name: "GLM-5.0-Turbo" },
    { id: "glm-5v-turbo", name: "GLM-5v-Turbo" },
    { id: "glm-4.7", name: "GLM-4.7" },
    { id: "minimax-m3", name: "MiniMax-M3" },
    { id: "minimax-m2.7", name: "MiniMax-M2.7" },
    { id: "kimi-k2.7", name: "Kimi-K2.7-Code" },
    { id: "kimi-k2.6", name: "Kimi-K2.6" },
    { id: "kimi-k2.5", name: "Kimi-K2.5" },
    { id: "hy3-preview", name: "Hy3 Preview" },
    { id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro" },
    { id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash" },
    { id: "deepseek-v3-2-volc", name: "DeepSeek-V3.2" }
  ],
  defaultModel: process.env.CODEBUDDY_DEFAULT_MODEL || "glm-5.2",
  gatewayModelPrefix: "codebuddy/claude-"
};

// Lấy thông tin cấu hình CodeBuddy Global
export function getProviderConfig() {
  return CODEBUDDY_GLOBAL;
}
