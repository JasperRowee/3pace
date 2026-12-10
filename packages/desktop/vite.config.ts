import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { docLicenceAliases } from "./src/views/docs/doc/vendor/bundle-aliases";

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  // licence shims (doc editor): bundle jszip from sources so it uses the MIT pako shim
  resolve: { alias: docLicenceAliases(fileURLToPath(new URL(".", import.meta.url))) },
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
