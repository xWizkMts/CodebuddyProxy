import test from "node:test";
import assert from "node:assert";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.join(__dirname, "..", "bin", "cbdprx.js");

// Chạy CLI với tham số và trả về kết quả
function runCli(args) {
  return spawnSync(process.execPath, [cliPath, ...args], { encoding: "utf8" });
}

// Kiểm tra lệnh --version in đúng phiên bản gói
test("CLI in phiên bản khi dùng --version", () => {
  const result = runCli(["--version"]);
  assert.strictEqual(result.status, 0);
  assert.match(result.stdout.trim(), /^\d+\.\d+\.\d+$/);
});

// Kiểm tra lệnh --help in hướng dẫn sử dụng
test("CLI in hướng dẫn khi dùng --help", () => {
  const result = runCli(["--help"]);
  assert.strictEqual(result.status, 0);
  assert.ok(result.stdout.includes("cbdprx"));
  assert.ok(result.stdout.includes("--port"));
  assert.ok(result.stdout.includes("--data-dir"));
});

// Kiểm tra CLI từ chối cổng không hợp lệ
test("CLI báo lỗi khi cổng không hợp lệ", () => {
  const result = runCli(["--port", "70000"]);
  assert.strictEqual(result.status, 1);
  assert.ok(result.stderr.includes("Cổng không hợp lệ"));
});

// Kiểm tra CLI từ chối tùy chọn không tồn tại
test("CLI báo lỗi khi gặp tùy chọn không hợp lệ", () => {
  const result = runCli(["--khong-ton-tai"]);
  assert.strictEqual(result.status, 1);
  assert.ok(result.stderr.includes("Tùy chọn không hợp lệ"));
});
