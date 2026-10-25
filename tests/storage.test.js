import test from "node:test";
import assert from "node:assert";
import { saveAuth, getAuth, clearAuth } from "../src/storage.js";

// Kiểm tra các thao tác lưu và đọc thông tin xác thực an toàn
test("Lưu và xóa dữ liệu xác thực hoạt động đúng", () => {
  const existingBackup = getAuth();

  try {
    clearAuth();
    assert.strictEqual(getAuth(), null);

    const sampleToken = {
      accessToken: "test-token-123",
      refreshToken: "test-refresh-456",
      expiresIn: 3600,
      expiresAt: Date.now() + 3600000
    };

    saveAuth(sampleToken);
    const loaded = getAuth();
    assert.strictEqual(loaded.accessToken, "test-token-123");
    assert.strictEqual(loaded.refreshToken, "test-refresh-456");

    clearAuth();
    assert.strictEqual(getAuth(), null);
  } finally {
    if (existingBackup) {
      saveAuth(existingBackup);
    }
  }
});
