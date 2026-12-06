import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "src",
  publicDir: path.resolve(__dirname, "public"),
  plugins: [react()],
  base: "./",
  build: {
    outDir: "../dist",
    emptyOutDir: true,
  },
  server: {
    port: 3100,
    strictPort: true,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  // 窗口右下角显示的构建时间和发布标签（package-macos.sh 构建时设置 AI_HELPER_RELEASE_TAG）
  define: {
    __APP_BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    __APP_RELEASE_TAG__: JSON.stringify(process.env.AI_HELPER_RELEASE_TAG ?? ""),
  },
  clearScreen: false,
  envPrefix: ["VITE_", "TAURI_"],
});
