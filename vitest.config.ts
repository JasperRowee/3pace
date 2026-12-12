import { configDefaults, defineConfig } from "vitest/config";

/**
 * Test files that start a Chrome process (real headless Chrome or a fake Chrome script). They run in the serial
 * `chrome` project — one file at a time, launch-tolerant timeouts — so a fully loaded default run (every worker busy)
 * cannot starve their process start-up / CDP windows. Guarded by `chrome-test-isolation.test.ts`: a new
 * Chrome-launching test must be listed here.
 */
const CHROME_PROCESS_TESTS = [
  "packages/desktop/scripts/__tests__/cdp-bounded.file-center.test.ts",
  "packages/desktop/scripts/__tests__/viewport-cleanup.code-ide.test.ts",
  "packages/desktop/scripts/cdp-harness.pdf-editor.test.ts",
  "packages/desktop/src/views/docs/code/preview/navigationLock.chrome.code-ide.test.ts",
  "packages/desktop/src/views/docs/doc/pdf-isolation-browser.doc-editor.test.ts",
  "packages/server/src/__tests__/chrome-headless-flags.code-ide.test.ts",
  "packages/server/src/__tests__/chrome-launch.file-center.test.ts",
  "packages/server/src/__tests__/export-final-closeout.doc-editor.test.ts",
  "packages/server/src/__tests__/export-isolation-acl.doc-editor.test.ts",
  "packages/server/src/__tests__/pdf-chrome-diagnostics.code-ide.test.ts",
  "packages/server/src/__tests__/pdf-chrome-exit.doc-editor.test.ts",
  "packages/server/src/__tests__/pdf-export-egress-real.doc-editor.test.ts",
  "packages/server/src/__tests__/pdf-export-isolated-profile.test.ts",
  "packages/server/src/__tests__/pdf-template-csp-controlled-head.doc-editor.test.ts",
  "packages/server/src/__tests__/pdf-template-fallback.doc-editor.test.ts",
  "packages/server/src/__tests__/v030-wave2.test.ts",
  // real Chrome via the HTTP entry POST /api/browser/launch (→ launchLiveBrowser)
  "packages/server/src/__tests__/v033-upgrade.test.ts",
  // /api/browser/navigate|action (bridged here, but the same live-browser entry family)
  "packages/server/src/__tests__/v041-upgrade.test.ts",
  "packages/server/src/__tests__/w1b-browser-auth-otp.test.ts",
  "packages/server/src/runtime/chrome-bounded.pdf-editor.test.ts",
  "packages/server/src/runtime/doc-pdf-publish.pdf-editor.test.ts",
  "packages/server/src/runtime/export-final.pdf-editor.test.ts",
  "packages/server/src/runtime/export-publish-auth.pdf-editor.test.ts",
  "packages/server/src/runtime/export-route.pdf-editor.test.ts",
  "packages/server/src/runtime/pdf-template-render.pdf-editor.test.ts",
  "packages/server/src/runtime/publish-bound.pdf-editor.test.ts",
];

/**
 * Timing benchmarks with absolute thresholds. They run in the `bench` project: a LATER sequence group (after
 * `default` and `chrome` finished) in a single fork, so a fully loaded parallel run cannot inflate the measurement.
 */
export const BENCH_TESTS = ["packages/canvas-core/src/serialize/canonical.perf.design-editor.test.ts"];

const BASE_EXCLUDE = [...configDefaults.exclude, "dist-release/**", "release/**"];

export default defineConfig({
  test: {
    // Strip the live app's bridge credentials / identity before any test module loads.
    // isolate-env: strip live-app credentials; chrome-spawn-guard: Chrome may only start in the `chrome` project
    setupFiles: ["./test/isolate-env.ts", "./test/chrome-spawn-guard.ts"],
    // Release staging (unpacked .app bundles from `pnpm build:dmg`) is not part of the test suite.
    exclude: BASE_EXCLUDE,
    projects: [
      {
        extends: true,
        test: { name: "default", exclude: [...BASE_EXCLUDE, ...CHROME_PROCESS_TESTS, ...BENCH_TESTS], env: { THREE_PACE_TEST_PROJECT: "default" } },
      },
      {
        extends: true,
        test: {
          name: "chrome",
          env: { THREE_PACE_TEST_PROJECT: "chrome" },
          include: CHROME_PROCESS_TESTS,
          // one fork runs this project's files one after another (each file still isolated)
          pool: "forks",
          poolOptions: { forks: { singleFork: true, isolate: true } },
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
      {
        extends: true,
        test: {
          name: "bench",
          env: { THREE_PACE_TEST_PROJECT: "bench" },
          include: BENCH_TESTS,
          pool: "forks",
          poolOptions: { forks: { singleFork: true, isolate: true } },
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
