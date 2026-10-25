import test from "node:test";
import assert from "node:assert";
import { CODEBUDDY_GLOBAL, getProviderConfig } from "../src/config.js";

// Kiểm tra cấu hình và danh sách mô hình của CodeBuddy Global
test("Cấu hình CodeBuddy Global chính xác", () => {
  const config = getProviderConfig();
  assert.strictEqual(config.id, "codebuddy-intl");
  assert.strictEqual(config.domain, "www.codebuddy.ai");
  assert.strictEqual(config.platform, "ide");
  assert.ok(config.chatUrl.includes("codebuddy.ai"));
  assert.ok(config.models.length > 5);

  const hasGlm = config.models.some((m) => m.id === "glm-5.2");
  const hasDeepseek = config.models.some((m) => m.id === "deepseek-v4-pro");
  assert.ok(hasGlm);
  assert.ok(hasDeepseek);
});
