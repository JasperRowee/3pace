/**
 * Runtime guard (loaded before every test file): a Chrome process may only be started from the serial `chrome`
 * vitest project. A static scan of test sources cannot see every entry point — Chrome is also started through HTTP
 * routes (`/api/browser/launch`, export), MCP tools or helpers — so the process start itself is checked here.
 *
 * Outside the `chrome` project a Chrome-like spawn is refused (it never starts) and the running test fails in
 * `afterEach`, even when the code under test swallows the spawn error.
 */
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach } from "vitest";

const CHROME_BIN_RE = /(?:^|[\s/\\-])(?:google[\s-]?chrome|chrome|chromium|chromium-browser|headless[_-]shell)(?:[\s.-]|$)|fake-chrome|linger-(?:no)?pdf/i;
const CHROME_ARG_RE = /^--(?:headless(?:=|$)|remote-debugging-(?:port|pipe)(?:=|$)|print-to-pdf(?:=|$)|dump-dom$)/;

/** True when a process start looks like (real or fake) Chrome: by binary name or by Chrome-only flags. */
export function looksLikeChromeLaunch(command: unknown, args: unknown): boolean {
  const cmd = typeof command === "string" ? command : "";
  const argv = Array.isArray(args) ? args.filter((a): a is string => typeof a === "string") : [];
  if (cmd && CHROME_BIN_RE.test(path.basename(cmd))) return true;
  if (cmd && /Google Chrome|Chromium\.app/.test(cmd)) return true;
  return argv.some((a) => CHROME_ARG_RE.test(a));
}

export const CHROME_SPAWN_REFUSED = "CHROME_OUTSIDE_SERIAL_PROJECT";
// one guard per worker even if this module is evaluated twice (setupFiles + a test importing it)
const state = ((globalThis as Record<string, unknown>).__threePaceChromeSpawnGuard ??= { violations: [] as string[], installed: false }) as {
  violations: string[];
  installed: boolean;
};
const violations = state.violations;

/** For the guard's own test: take (and clear) the recorded violations so the deliberate one does not fail it. */
export function takeChromeSpawnViolations(): string[] {
  return violations.splice(0);
}
/** Whether the refusing patch is active in this worker (true in every project except `chrome`). */
export function chromeSpawnGuardActive(): boolean {
  return state.installed;
}

/** A shell command line (exec / execSync): the program token, Chrome app paths anywhere, or Chrome-only flags. */
export function looksLikeChromeShellLine(line: unknown): boolean {
  if (typeof line !== "string") return false;
  if (/Google Chrome|Chromium\.app/.test(line)) return true;
  const tokens = line.trim().split(/\s+/).map((t) => t.replace(/^['"]|['"]$/g, ""));
  return looksLikeChromeLaunch(tokens[0] ?? "", tokens.slice(1));
}

type Kind = "file" | "shell";

/** The one check every entry runs. Returns the refusal (and records the violation) or null when the start is fine. */
function refuse(name: string, kind: Kind, command: unknown, rest: unknown[]): (Error & { code: string }) | null {
  const args = kind === "file" && Array.isArray(rest[0]) ? (rest[0] as unknown[]) : [];
  const hit = kind === "shell" ? looksLikeChromeShellLine(command) : looksLikeChromeLaunch(command, args);
  if (!hit) return null;
  const what = `${name}(${String(command)} ${args.map(String).join(" ")})`.trim().slice(0, 300);
  violations.push(what);
  const err = new Error(
    `${CHROME_SPAWN_REFUSED}: ${what} — tests that start Chrome must be listed in CHROME_PROCESS_TESTS (vitest.config.ts)`,
  ) as Error & { code: string };
  err.code = CHROME_SPAWN_REFUSED;
  return err;
}

type AnyFn = (...a: unknown[]) => unknown;

function guard<F extends (...a: never[]) => unknown>(name: string, kind: Kind, original: F): F {
  const call = original as unknown as AnyFn;
  const guarded = function guarded(this: unknown, command: unknown, ...rest: unknown[]) {
    const err = refuse(name, kind, command, rest);
    if (err) throw err;
    return call.call(this, command, ...rest);
  } as unknown as F;
  for (const key of Reflect.ownKeys(original)) {
    // promisify.custom is replaced by the guarded Promise entry below (the original is non-configurable)
    if (key === "length" || key === "name" || key === "prototype" || key === promisify.custom) continue;
    const desc = Object.getOwnPropertyDescriptor(original, key);
    if (desc) Object.defineProperty(guarded, key, desc);
  }
  // Node's execFile / exec carry `util.promisify.custom`, which calls the ORIGINAL function from a closure — so the
  // Promise entry must run the same check itself. The original custom keeps the `{ stdout, stderr }` contract.
  const custom = (original as unknown as Record<symbol, unknown>)[promisify.custom];
  if (typeof custom === "function") {
    Object.defineProperty(guarded, promisify.custom, {
      configurable: true,
      enumerable: false,
      writable: true,
      value: function guardedPromise(this: unknown, command: unknown, ...rest: unknown[]) {
        const err = refuse(`promisify(${name})`, kind, command, rest);
        if (err) return Promise.reject(err);
        return (custom as AnyFn).call(this, command, ...rest);
      },
    });
  }
  return guarded;
}

/** Every child_process entry that can start a program, with how its command is given. */
const ENTRIES: Array<[string, Kind]> = [
  ["spawn", "file"],
  ["spawnSync", "file"],
  ["execFile", "file"],
  ["execFileSync", "file"],
  ["exec", "shell"],
  ["execSync", "shell"],
];

const project = process.env.THREE_PACE_TEST_PROJECT;
if (project && project !== "chrome") {
  if (!state.installed) {
    // child_process is a process-wide builtin: patch it once per worker process
    state.installed = true;
    const cp = childProcess as unknown as Record<string, (...a: never[]) => unknown>;
    for (const [name, kind] of ENTRIES) cp[name] = guard(name, kind, cp[name]!);
    // keep `import { spawn } from "node:child_process"` bindings in sync with the patched functions
    syncBuiltinESMExports();
  }
  // the hook belongs to the current test file's runner: register it for every file
  afterEach(() => {
    if (violations.length === 0) return;
    const seen = violations.splice(0);
    throw new Error(
      `${CHROME_SPAWN_REFUSED}: this test started Chrome outside the serial \`chrome\` project:\n  ${seen.join("\n  ")}\n` +
        "Add the test file to CHROME_PROCESS_TESTS in vitest.config.ts.",
    );
  });
}
