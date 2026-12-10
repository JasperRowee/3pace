import { exec, execFile, execSync, spawn, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  CHROME_SPAWN_REFUSED,
  chromeSpawnGuardActive,
  looksLikeChromeLaunch,
  takeChromeSpawnViolations,
} from "../../../../test/chrome-spawn-guard.ts";

/**
 * The runtime half of the serial-Chrome rule: outside the `chrome` vitest project any Chrome-like process start —
 * whether from the test, a helper, an HTTP route (`/api/browser/launch`) or an MCP tool — is refused and fails the
 * test. This file runs in the default project, so the guard must be live here.
 */
describe("chrome spawn guard (default project)", () => {
  afterEach(() => {
    takeChromeSpawnViolations();
  });

  it("is active outside the chrome project", () => {
    expect(process.env.THREE_PACE_TEST_PROJECT).toBe("default");
    expect(chromeSpawnGuardActive()).toBe(true);
  });

  it("classifies real and fake Chrome starts, not ordinary tools", () => {
    expect(looksLikeChromeLaunch("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", "--use-mock-keychain", "--password-store=basic"])).toBe(true);
    expect(looksLikeChromeLaunch("/usr/bin/chromium", [])).toBe(true);
    expect(looksLikeChromeLaunch("/tmp/x/fake-chrome.sh", [])).toBe(true);
    expect(looksLikeChromeLaunch("/usr/bin/env", ["node", "x.js", "--remote-debugging-port=0"])).toBe(true);
    expect(looksLikeChromeLaunch("/bin/sh", ["-c", "x", "--print-to-pdf=/tmp/a.pdf"])).toBe(true);
    expect(looksLikeChromeLaunch("git", ["status"])).toBe(false);
    expect(looksLikeChromeLaunch("unzip", ["-l", "a.zip"])).toBe(false);
    expect(looksLikeChromeLaunch("textutil", ["-convert", "html", "a.rtf"])).toBe(false);
  });

  it("refuses the start through the ESM named import (the path product code uses) and records it", () => {
    expect(() => spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", "--use-mock-keychain", "--password-store=basic"])).toThrow(CHROME_SPAWN_REFUSED);
    expect(() => spawnSync("/opt/chromium", ["--remote-debugging-pipe"])).toThrow(CHROME_SPAWN_REFUSED);
    expect(takeChromeSpawnViolations()).toHaveLength(2);
  });

  it("refuses the Promise entry promisify(execFile) too, with the same error and a recorded violation", async () => {
    const fake = "/nonexistent-3pace-probe/fake-chrome";
    await expect(promisify(execFile)(fake, ["--headless=new", "--use-mock-keychain", "--password-store=basic"])).rejects.toMatchObject({
      code: CHROME_SPAWN_REFUSED,
    });
    await expect(promisify(execFile)("/nonexistent-3pace-probe/tool", ["--remote-debugging-port=0"])).rejects.toMatchObject({
      code: CHROME_SPAWN_REFUSED,
    });
    expect(takeChromeSpawnViolations()).toHaveLength(2);
  });

  it("refuses shell-string starts: exec, execSync and promisify(exec)", async () => {
    const line = "'/nonexistent-3pace-probe/Google Chrome' --headless=new --use-mock-keychain --password-store=basic";
    expect(() => execSync(line)).toThrow(CHROME_SPAWN_REFUSED);
    expect(() => exec(line)).toThrow(CHROME_SPAWN_REFUSED);
    await expect(promisify(exec)("/nonexistent-3pace-probe/chromium --dump-dom about:blank")).rejects.toMatchObject({
      code: CHROME_SPAWN_REFUSED,
    });
    expect(takeChromeSpawnViolations()).toHaveLength(3);
  });

  it("leaves ordinary process starts intact, including promisify(execFile) → { stdout, stderr }", async () => {
    const { stdout } = await promisify(execFile)(process.execPath, ["-e", "process.stdout.write('ok')"]);
    expect(stdout).toBe("ok");
    expect(spawnSync(process.execPath, ["-e", "process.exit(3)"]).status).toBe(3);
    const viaExec = await promisify(exec)(`"${process.execPath}" -e "process.stdout.write('sh')"`);
    expect(viaExec).toMatchObject({ stdout: "sh", stderr: "" });
    expect(String(execSync(`"${process.execPath}" -e "process.stdout.write('x')"`))).toBe("x");
    expect(takeChromeSpawnViolations()).toEqual([]);
  });
});
