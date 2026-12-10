import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Every test file that starts a Chrome process (real headless Chrome or a fake Chrome script) runs in the serial
 * `chrome` vitest project: one such file at a time, with a launch-tolerant timeout. Under a fully loaded default run
 * (all workers busy) parallel Chrome launches otherwise miss fixed CDP / startup windows.
 */
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const ROOTS = ["packages", "scripts"];
/**
 * A Chrome (or fake Chrome) process is started by the test itself or by the code under test — including the live
 * browser HTTP entries (`/api/browser/launch|navigate|action` → `launchLiveBrowser`). Entries this scan cannot see
 * are caught at runtime by test/chrome-spawn-guard.ts.
 */
const SPAWNS_CHROME =
  /spawn\(CHROME|launchHeadlessChrome\(|launchChrome\(|runChromePrintBounded\(|renderHtmlToPdf(?:Buffer|File)\(|THREE_PACE_CHROME_PATH\s*=|stopProcessAndRemoveDir\(|CHROME_BIN|chromePath:\s*fake|Google Chrome\.app|resolveChromeBinaryPath\(|detectHeadlessChromePath\(|\/api\/browser\/(?:launch|navigate|action)\b|launchLiveBrowser\(/;

/** These name Chrome only to test the guards; they never start it (the runtime guard refuses it) and run in default. */
const GUARD_SELF_TESTS = [
  "packages/server/src/__tests__/chrome-test-isolation.test.ts",
  "packages/server/src/__tests__/chrome-spawn-guard.test.ts",
];

function testFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "dist" || e.name.startsWith(".")) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.test\.(ts|tsx|mjs)$/.test(e.name)) out.push(path.relative(repo, p));
    }
  };
  for (const r of ROOTS) walk(path.join(repo, r));
  return out;
}

describe("Chrome-launching tests run serially", () => {
  it("the root config defines a serial `chrome` project and the default project excludes its files", async () => {
    const config = (await import("../../../../vitest.config.ts")).default as {
      test?: {
        projects?: Array<{
          test?: {
            name?: string;
            include?: string[];
            exclude?: string[];
            pool?: string;
            poolOptions?: { forks?: { singleFork?: boolean } };
            testTimeout?: number;
            env?: Record<string, string>;
          };
        }>;
        setupFiles?: string[];
      };
    };
    const projects = config.test?.projects ?? [];
    const chrome = projects.find((p) => p.test?.name === "chrome")?.test;
    const def = projects.find((p) => p.test?.name === "default")?.test;
    expect(chrome, "chrome project").toBeDefined();
    expect(def, "default project").toBeDefined();
    expect(chrome!.pool).toBe("forks");
    expect(chrome!.poolOptions?.forks?.singleFork).toBe(true);
    expect(chrome!.testTimeout ?? 0).toBeGreaterThanOrEqual(60_000);
    // runtime half: every project loads the spawn guard and names itself, so a Chrome start the static scan below
    // misses (HTTP route, MCP tool, helper) still fails the test outside the serial project
    expect(config.test?.setupFiles ?? []).toContain("./test/chrome-spawn-guard.ts");
    expect(chrome!.env?.THREE_PACE_TEST_PROJECT).toBe("chrome");
    expect(def!.env?.THREE_PACE_TEST_PROJECT).toBe("default");

    const spawning = testFiles().filter((f) => !GUARD_SELF_TESTS.includes(f) && SPAWNS_CHROME.test(fs.readFileSync(path.join(repo, f), "utf8")));
    expect(spawning.length).toBeGreaterThan(10);
    const missing = spawning.filter((f) => !chrome!.include?.includes(f));
    expect(missing, "Chrome-launching test files outside the serial project").toEqual([]);
    for (const f of chrome!.include ?? []) {
      expect(fs.existsSync(path.join(repo, f)), `${f} exists`).toBe(true);
      expect(def!.exclude ?? [], `${f} excluded from the default project`).toContain(f);
    }
  });
});
