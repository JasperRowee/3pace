import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { chromeKeychainArgs } from "../runtime/live-browser.ts";

/**
 * Closing #4 — every HEADLESS Chrome launch carries `--use-mock-keychain --password-store=basic`, so no run (tests,
 * exports, viewport runners, headless live browser) can ever raise a macOS keychain prompt.
 */
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const ROOTS = ["packages/server/src", "packages/desktop/src", "packages/desktop/scripts", "packages/desktop/electron", "scripts"];

function sources(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "dist" || e.name === "vendor") continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx|mjs|cjs|js)$/.test(e.name)) out.push(p);
    }
  };
  for (const r of ROOTS) walk(path.join(repo, r));
  return out;
}

describe("headless Chrome launch flags", () => {
  it("every literal headless launch lists both keychain flags in the same argument list", () => {
    const offenders: string[] = [];
    let launches = 0;
    for (const file of sources()) {
      // the audits themselves (this one and Track 7's twin) only mention the flag
      if (file.endsWith("chrome-headless-flags.doc-editor.test.ts") || file.endsWith("headless-chrome-flags.pdf-editor.test.ts")) continue;
      const text = fs.readFileSync(file, "utf8");
      for (const m of text.matchAll(/["'`]--headless(?:=new)?["'`]/g)) {
        // an assertion on a captured argv (`toContain("--headless=new")`) is not a launch
        if (/toContain\(\s*$/.test(text.slice(Math.max(0, m.index! - 20), m.index!))) continue;
        launches += 1;
        // the argument list around the flag (same array literal / push call)
        const start = text.lastIndexOf("[", m.index!);
        const end = text.indexOf("]", m.index!);
        const args = text.slice(start, end);
        const inList = args.includes("--use-mock-keychain") && args.includes("--password-store=basic");
        // live-browser builds its list in two steps: headless push must add the keychain args too
        const viaHelper = /chromeKeychainArgs\(\{[^}]*headless/.test(text.slice(Math.max(0, m.index! - 800), m.index! + 400));
        if (!inList && !viaHelper) offenders.push(`${path.relative(repo, file)}:${text.slice(0, m.index!).split("\n").length}`);
      }
    }
    expect(launches).toBeGreaterThan(3);
    expect(offenders).toEqual([]);
  });

  it("live browser: headless always mocks the keychain; headed keeps the real one when a login keychain exists", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "kc-flags-"));
    fs.mkdirSync(path.join(home, "Library", "Keychains"), { recursive: true });
    fs.writeFileSync(path.join(home, "Library", "Keychains", "login.keychain-db"), "");
    expect(chromeKeychainArgs({ home, platform: "darwin", headless: true })).toEqual(["--use-mock-keychain", "--password-store=basic"]);
    expect(chromeKeychainArgs({ home, platform: "linux", headless: true })).toEqual(["--use-mock-keychain", "--password-store=basic"]);
    expect(chromeKeychainArgs({ home, platform: "darwin", headless: false })).toEqual([]);
    fs.rmSync(home, { recursive: true, force: true });
  });
});
