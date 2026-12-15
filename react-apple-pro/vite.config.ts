import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const target = env.SCHOLARPILOT_GATEWAY_URL || "http://127.0.0.1:8765";
  const proxy = Object.fromEntries(
    ["/api", "/webui", "/auth"].map((prefix) => [
      prefix,
      { target, changeOrigin: true },
    ]),
  );
  return {
    plugins: [react()],
    server: { proxy },
    preview: { proxy },
    build: { outDir: "dist", sourcemap: true, chunkSizeWarningLimit: 650 },
  };
});
