import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("simple-icons")) return "brand-icons";
          if (id.includes("grok-avatar-engine")) return "avatar-engine";
          return undefined;
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 15300,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:19300",
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 15300,
    strictPort: true,
  },
});
