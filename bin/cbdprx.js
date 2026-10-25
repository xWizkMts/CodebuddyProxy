#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageJsonPath = path.join(__dirname, "..", "package.json");

// In hướng dẫn sử dụng lệnh cbdprx
function printHelp() {
  console.log(`cbdprx - Chạy CodeBuddy Proxy ở chế độ foreground

Cách dùng:
  cbdprx [tùy chọn]

Tùy chọn:
  -p, --port <cổng>        Cổng HTTP (mặc định: 8088)
      --host <địa chỉ>     Địa chỉ lắng nghe (mặc định: 0.0.0.0)
      --data-dir <thư mục> Thư mục lưu token (mặc định: ~/.codebuddy-proxy)
  -v, --version            In phiên bản
  -h, --help               In hướng dẫn này

Máy chủ chạy ngay tại terminal. Nhấn Ctrl+C để dừng.`);
}

// Đọc phiên bản gói từ package.json
function readVersion() {
  try {
    const data = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
    return data.version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

// Lấy giá trị của một tùy chọn dòng lệnh
function readOptionValue(argv, index, flag, inlineValue) {
  if (inlineValue !== undefined) {
    return { value: inlineValue, nextIndex: index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("-")) {
    throw new Error(`Thiếu giá trị cho ${flag}`);
  }
  return { value: next, nextIndex: index + 1 };
}

// Phân tích tham số dòng lệnh thành cấu hình máy chủ
function parseArgs(argv) {
  const envPort = Number(process.env.PORT);
  const options = {
    port: Number.isInteger(envPort) && envPort >= 1 && envPort <= 65535 ? envPort : 8088,
    host: process.env.HOST || "0.0.0.0",
    dataDir: process.env.CODEBUDDY_DATA_DIR
      ? path.resolve(process.env.CODEBUDDY_DATA_DIR)
      : path.join(os.homedir(), ".codebuddy-proxy"),
    action: "run"
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === "-h" || arg === "--help") {
      options.action = "help";
      return options;
    }
    if (arg === "-v" || arg === "--version") {
      options.action = "version";
      return options;
    }
    if (arg === "-p" || arg === "--port" || arg.startsWith("--port=")) {
      const inline = arg.startsWith("--port=") ? arg.slice("--port=".length) : undefined;
      const parsed = readOptionValue(argv, i, "--port", inline);
      i = parsed.nextIndex;
      const port = Number(parsed.value);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`Cổng không hợp lệ: ${parsed.value}`);
      }
      options.port = port;
      continue;
    }
    if (arg === "--host" || arg.startsWith("--host=")) {
      const inline = arg.startsWith("--host=") ? arg.slice("--host=".length) : undefined;
      const parsed = readOptionValue(argv, i, "--host", inline);
      i = parsed.nextIndex;
      if (!parsed.value.trim()) throw new Error("Địa chỉ host không được để trống");
      options.host = parsed.value.trim();
      continue;
    }
    if (arg === "--data-dir" || arg.startsWith("--data-dir=")) {
      const inline = arg.startsWith("--data-dir=") ? arg.slice("--data-dir=".length) : undefined;
      const parsed = readOptionValue(argv, i, "--data-dir", inline);
      i = parsed.nextIndex;
      if (!parsed.value.trim()) throw new Error("Thư mục dữ liệu không được để trống");
      options.dataDir = path.resolve(parsed.value.trim());
      continue;
    }

    throw new Error(`Tùy chọn không hợp lệ: ${arg}`);
  }

  return options;
}

// Chạy CLI và khởi động máy chủ proxy ở foreground
async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[cbdprx] ${err.message}`);
    console.error("[cbdprx] Dùng --help để xem hướng dẫn.");
    process.exitCode = 1;
    return;
  }

  if (options.action === "help") {
    printHelp();
    return;
  }
  if (options.action === "version") {
    console.log(readVersion());
    return;
  }

  process.env.PORT = String(options.port);
  process.env.HOST = options.host;
  process.env.CODEBUDDY_DATA_DIR = options.dataDir;

  fs.mkdirSync(options.dataDir, { recursive: true });
  console.log(`[cbdprx] Thư mục dữ liệu: ${options.dataDir}`);

  await import("../src/server.js");
}

main().catch((err) => {
  console.error(`[cbdprx] Lỗi: ${err.message}`);
  process.exitCode = 1;
});
