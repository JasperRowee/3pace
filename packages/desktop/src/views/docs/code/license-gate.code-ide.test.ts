import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** Track 3 open-source red line: every new dependency must be MIT / Apache-2.0 / ISC / BSD. */
const ALLOWED = /^(MIT|Apache-2\.0|ISC|BSD-2-Clause|BSD-3-Clause|0BSD)$/;
const here = path.dirname(fileURLToPath(import.meta.url));
const packagesDir = path.resolve(here, "../../../../..");

const TRACK3_DEPS: Record<"desktop" | "mobile", string[]> = {
  desktop: [
    "@codemirror/autocomplete",
    "@codemirror/commands",
    "@codemirror/lang-css",
    "@codemirror/lang-html",
    "@codemirror/lang-javascript",
    "@codemirror/lang-json",
    "@codemirror/lang-markdown",
    "@codemirror/lang-python",
    "@codemirror/language",
    "@codemirror/lint",
    "@codemirror/merge",
    "@codemirror/search",
    "@codemirror/state",
    "@codemirror/view",
    "@lezer/highlight",
    "@xterm/xterm",
    "@xterm/addon-fit",
    "esbuild-wasm",
  ],
  mobile: [
    "@codemirror/commands",
    "@codemirror/lang-javascript",
    "@codemirror/lang-json",
    "@codemirror/lang-markdown",
    "@codemirror/lang-python",
    "@codemirror/language",
    "@codemirror/state",
    "@codemirror/view",
    "@lezer/highlight",
  ],
};

function licenseOf(pkgDir: string, dep: string): string {
  // pnpm links each declared dependency under the package's own node_modules (exports maps may hide package.json)
  const manifestPath = fs.realpathSync(path.join(pkgDir, "node_modules", dep, "package.json"));
  const json = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { license?: string | { type?: string } };
  return typeof json.license === "string" ? json.license : (json.license?.type ?? "UNKNOWN");
}

describe("code-ide dependency license gate", () => {
  for (const [pkg, deps] of Object.entries(TRACK3_DEPS)) {
    const pkgDir = path.join(packagesDir, pkg);
    const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")) as { dependencies: Record<string, string> };
    for (const dep of deps) {
      it(`${pkg}: ${dep} is declared and permissively licensed`, () => {
        expect(manifest.dependencies[dep], `${dep} missing from ${pkg}/package.json`).toBeTruthy();
        expect(licenseOf(pkgDir, dep)).toMatch(ALLOWED);
      });
    }
  }
});
