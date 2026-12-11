import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  base: "./",
  build: {
    outDir: "dist",
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        editors: resolve(__dirname, "editors.html"),
        privacy: resolve(__dirname, "privacy.html"),
        terms: resolve(__dirname, "terms.html"),
        support: resolve(__dirname, "support.html"),
        mobilePreview: resolve(__dirname, "mobile-preview.html"),
        dualPreview: resolve(__dirname, "dual-preview.html"),
      },
    },
  },
});
