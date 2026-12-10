/**
 * Bundler aliases that keep the licence shims effective in browser builds.
 *
 * `jszip` (← mammoth) maps its entry to the prebuilt `dist/jszip.min.js` through its `browser` field, and that
 * file inlines the original pako (MIT AND Zlib), which bypasses the `pako` override. Pointing bundlers at jszip's
 * CommonJS sources makes it `require("pako")`, which resolves to the 3pace MIT shim (vendor/pako).
 *
 * Shared by packages/desktop/vite.config.ts and the doc viewport build, so dev, production and acceptance
 * bundles resolve identically. Plain erasable TypeScript: also loadable by Node's type stripping.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

export function docLicenceAliases(desktopDir: string): Array<{ find: RegExp; replacement: string }> {
  const mammothDir = fs.realpathSync(path.join(desktopDir, "node_modules", "mammoth"));
  const fromMammoth = createRequire(path.join(mammothDir, "package.json"));
  const jszipDir = path.dirname(fromMammoth.resolve("jszip/package.json"));
  return [{ find: /^jszip$/, replacement: path.join(jszipDir, "lib", "index.js") }];
}
