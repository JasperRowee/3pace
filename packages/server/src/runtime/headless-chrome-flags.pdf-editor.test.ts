import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Track 7 #5 — every headless Chrome launch in the repo (server runtime + desktop viewport scripts) must carry
 * --use-mock-keychain AND --password-store=basic, so an isolated HOME never blocks on a macOS keychain prompt.
 * Audits the source: each `--headless` launch site must have both flags in the same argument list.
 */
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const ROOTS = ["packages/server/src", "packages/desktop/scripts", "packages/desktop/src", "packages/desktop/electron"];

function* walk(dir: string): Generator<string> {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (/\.(m?js|tsx?)$/.test(e.name) && !/\.test\.|__tests__/.test(p)) yield p;
  }
}

describe("headless Chrome launches are keychain-safe", () => {
  it("every --headless argument list also passes --use-mock-keychain and --password-store=basic", () => {
    const offenders: string[] = [];
    let sites = 0;
    for (const root of ROOTS) {
      for (const file of walk(path.join(repo, root))) {
        const lines = fs.readFileSync(file, "utf8").split("\n");
        lines.forEach((line, i) => {
          if (!/["'`]--headless(=new)?["'`]/.test(line)) return;
          sites += 1;
          const win = lines.slice(Math.max(0, i - 25), i + 25).join("\n");
          if (!win.includes("--use-mock-keychain") || !win.includes("--password-store=basic")) offenders.push(`${path.relative(repo, file)}:${i + 1}`);
        });
      }
    }
    expect(sites).toBeGreaterThanOrEqual(4);
    expect(offenders).toEqual([]);
  });
});
