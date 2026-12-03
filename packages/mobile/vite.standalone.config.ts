import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, "dist-ios");

function loadReactPlugin() {
  const candidates = [
    path.resolve(__dirname, "package.json"),
    path.resolve(__dirname, "../desktop/package.json"),
  ];
  for (const pkgPath of candidates) {
    if (!fs.existsSync(pkgPath)) continue;
    try {
      const req = createRequire(pkgPath);
      const mod = req("@vitejs/plugin-react");
      return typeof mod === "function" ? mod : mod.default;
    } catch {
      // try next candidate
    }
  }
  throw new Error("Could not resolve @vitejs/plugin-react");
}

function renameStandaloneHtmlToIndex() {
  return {
    name: "rename-standalone-html-to-index",
    closeBundle() {
      const srcHtml = path.join(outDir, "standalone.html");
      const dstHtml = path.join(outDir, "index.html");
      if (fs.existsSync(srcHtml)) {
        fs.renameSync(srcHtml, dstHtml);
      }
    },
  };
}

const react = loadReactPlugin();

export default {
  root: __dirname,
  base: "./",
  plugins: [react(), renameStandaloneHtmlToIndex()],
  build: {
    outDir,
    emptyOutDir: true,
    target: "es2020",
    rollupOptions: {
      input: {
        index: path.resolve(__dirname, "standalone.html"),
      },
      output: {
        manualChunks(id: string) {
          if (id.includes("grok-avatar-engine")) return "avatar-engine";
          if (id.includes("lucide-react")) return "icons";
          return undefined;
        },
      },
    },
  },
};
