import { defineConfig } from "vite";
import preact from "@preact/preset-vite";

// Cấu hình build giao diện Preact, xuất tĩnh vào dist/ để Express phục vụ
export default defineConfig({
  root: "web",
  plugins: [preact()],
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    target: "es2020"
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:8088",
      "/health": "http://localhost:8088",
      "/v1": "http://localhost:8088"
    }
  }
});
