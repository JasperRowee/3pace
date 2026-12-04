import { resolve } from "node:path";
import { defineConfig } from "vite";

// Served from https://jasperrowee.github.io/3pace/ (GitHub Pages, project site).
export default defineConfig({
  base: "/3pace/",
  build: {
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, "index.html"),
        privacy: resolve(import.meta.dirname, "privacy.html"),
        support: resolve(import.meta.dirname, "support.html"),
        terms: resolve(import.meta.dirname, "terms.html"),
        notFound: resolve(import.meta.dirname, "404.html"),
      },
    },
  },
});
