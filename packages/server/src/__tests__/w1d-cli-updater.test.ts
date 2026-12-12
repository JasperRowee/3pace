import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CliAutoUpdater,
  compareSemver,
  detectInstallMethodFromPath,
  extractSemver,
  getCliAutoUpdater,
  getCliUpdaterStatePath,
  inferBrewFormula,
  stopCliAutoUpdater,
  type ExecCommandResult,
  type ManagedCliId,
} from "../ai/cli-updater.ts";
import type { ThreePaceStore } from "../db.ts";
import { handleCliUpdateRoute } from "../routes/cli-update.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";
import type { RemoteAccessConfig } from "../runtime/remote-access.ts";

function fakeReq(remoteAddress: string, headers: Record<string, string> = {}): IncomingMessage {
  return {
    socket: { remoteAddress },
    headers,
    url: "/api/engines/cli-update",
  } as unknown as IncomingMessage;
}

function makeRemoteAccessCfg(pairToken = "test-pair-token-0123456789abcdef"): RemoteAccessConfig {
  return {
    tunnelEnabled: false,
    customDomain: "",
    pairToken,
    requireLanAuth: false,
    remoteControlEnabled: false,
    pairTokenCreatedAt: Date.now(),
    pairTokenRotatedAt: null,
    pairedDevices: [],
    revokedDeviceIds: [],
  };
}

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-w1d-cli-updater-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  stopCliAutoUpdater();
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

describe("Track 1D: CLI auto-updater helpers", () => {
  it("detects homebrew Cellar vs npm package paths strictly and classifies everything else as unknown", () => {
    expect(detectInstallMethodFromPath("/opt/homebrew/Cellar/codex/0.42.0/bin/codex")).toBe("homebrew");
    expect(detectInstallMethodFromPath("/usr/local/Cellar/codex/0.42.0/bin/codex")).toBe("homebrew");
    expect(detectInstallMethodFromPath("/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js")).toBe("npm");
    expect(detectInstallMethodFromPath("/usr/local/lib/node_modules/@openai/codex/bin/codex.js")).toBe("npm");
    expect(
      detectInstallMethodFromPath("/Users/dev/.nvm/versions/node/v22.14.0/lib/node_modules/@anthropic-ai/claude-code/cli.js"),
    ).toBe("npm");
    // Paths under /opt/homebrew/bin or arbitrary directories without Cellar / managed node_modules are unknown
    expect(detectInstallMethodFromPath("/opt/homebrew/bin/claude")).toBe("unknown");
    expect(detectInstallMethodFromPath("/usr/local/bin/codex")).toBe("unknown");
    expect(detectInstallMethodFromPath("/Users/dev/.local/bin/claude")).toBe("unknown");
    expect(detectInstallMethodFromPath(null)).toBe("unknown");
  });

  it("infers brew formula from Cellar path and falls back cleanly", () => {
    expect(inferBrewFormula("/opt/homebrew/Cellar/codex-cli/0.42.0/bin/codex", "codex")).toBe("codex-cli");
    expect(inferBrewFormula("/opt/homebrew/bin/claude", "claude-code")).toBe("claude-code");
  });

  it("extracts and compares semver strings accurately", () => {
    expect(extractSemver("codex-cli 0.42.0\n")).toBe("0.42.0");
    expect(extractSemver("1.0.35 (Claude Code)")).toBe("1.0.35");
    expect(compareSemver("0.45.0", "0.42.0")).toBeGreaterThan(0);
    expect(compareSemver("1.0.35", "1.0.35")).toBe(0);
    expect(compareSemver("1.0.35-beta.1", "1.0.35")).toBeLessThan(0);
  });
});

describe("Track 1D: CliAutoUpdater core behavior", () => {
  it("detects brew for codex and npm for claude, upgrades when idle, and refreshes model cache", async () => {
    const dataDir = makeTempDir();
    const spawned: Array<{ cmd: string; args: string[] }> = [];
    let codexVersion = "0.42.0";
    let claudeVersion = "1.0.30";

    const execCommand = async (cmd: string, args: string[]): Promise<ExecCommandResult> => {
      spawned.push({ cmd, args });
      if (cmd === "/bin/sh" && args[2] === "--") {
        if (args[3] === "codex") return { exitCode: 0, stdout: "/opt/homebrew/bin/codex\n", stderr: "" };
        if (args[3] === "claude") return { exitCode: 0, stdout: "/usr/local/bin/claude\n", stderr: "" };
      }
      if (cmd === "/opt/homebrew/bin/codex" && args[0] === "--version") {
        return { exitCode: 0, stdout: `codex-cli ${codexVersion}\n`, stderr: "" };
      }
      if (cmd === "/usr/local/bin/claude" && args[0] === "--version") {
        return { exitCode: 0, stdout: `${claudeVersion} (Claude Code)\n`, stderr: "" };
      }
      if (cmd === "npm" && args[0] === "view" && args[1] === "@openai/codex") {
        return { exitCode: 0, stdout: "0.45.0\n", stderr: "" };
      }
      if (cmd === "npm" && args[0] === "view" && args[1] === "@anthropic-ai/claude-code") {
        return { exitCode: 0, stdout: "1.0.35\n", stderr: "" };
      }
      if (cmd === "brew" && args[0] === "upgrade" && args[1] === "codex") {
        codexVersion = "0.45.0";
        return { exitCode: 0, stdout: "Upgraded codex\n", stderr: "" };
      }
      if (cmd === "npm" && args[0] === "i" && args[1] === "-g" && args[2] === "@anthropic-ai/claude-code@latest") {
        claudeVersion = "1.0.35";
        return { exitCode: 0, stdout: "added 1 package\n", stderr: "" };
      }
      return { exitCode: 1, stdout: "", stderr: `Unexpected command: ${cmd} ${args.join(" ")}` };
    };

    const realpathSync = (p: string) => {
      if (p === "/opt/homebrew/bin/codex") return "/opt/homebrew/Cellar/codex/0.42.0/bin/codex";
      if (p === "/usr/local/bin/claude") return "/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js";
      return p;
    };

    const refreshed: ManagedCliId[][] = [];
    const updater = new CliAutoUpdater(dataDir, {
      execCommand,
      realpathSync,
      getActiveAiRunCount: () => 0,
      refreshModelCache: (clis) => {
        refreshed.push(clis);
      },
      now: () => 1_700_000_000_000,
    });

    const checked = await updater.checkUpdates();
    expect(checked.perCli.codex.method).toBe("homebrew");
    expect(checked.perCli.codex.current).toBe("0.42.0");
    expect(checked.perCli.codex.latest).toBe("0.45.0");
    expect(checked.perCli.codex.updateAvailable).toBe(true);

    expect(checked.perCli.claude.method).toBe("npm");
    expect(checked.perCli.claude.current).toBe("1.0.30");
    expect(checked.perCli.claude.latest).toBe("1.0.35");
    expect(checked.perCli.claude.updateAvailable).toBe(true);

    const summary = await updater.upgrade({ trigger: "manual" });
    expect(summary.deferred).toBe(false);
    expect(summary.upgraded).toEqual(["codex", "claude"]);
    expect(summary.errors).toEqual([]);
    expect(refreshed).toEqual([["codex", "claude"]]);

    // Confirm exact upgrade commands spawned
    expect(spawned.some((s) => s.cmd === "brew" && s.args.join(" ") === "upgrade codex")).toBe(true);
    expect(
      spawned.some((s) => s.cmd === "npm" && s.args.join(" ") === "i -g @anthropic-ai/claude-code@latest"),
    ).toBe(true);

    expect(summary.status.perCli.codex.current).toBe("0.45.0");
    expect(summary.status.perCli.codex.lastResult).toBe("upgraded");
    expect(summary.status.perCli.claude.current).toBe("1.0.35");
    expect(summary.status.perCli.claude.lastResult).toBe("upgraded");

    // Verify persistence to <dataDir>/cli-updater.json
    const stateFile = getCliUpdaterStatePath(dataDir);
    expect(fs.existsSync(stateFile)).toBe(true);
    const persisted = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    expect(persisted.enabled).toBe(true);
    expect(persisted.lastCheckAt).toBe(1_700_000_000_000);
    expect(persisted.perCli.codex.method).toBe("homebrew");
    expect(persisted.perCli.codex.lastResult).toBe("upgraded");
    expect(persisted.perCli.claude.method).toBe("npm");
    expect(persisted.perCli.claude.lastResult).toBe("upgraded");

    // Verify a fresh instance rehydrates from cli-updater.json
    const rehydrated = new CliAutoUpdater(dataDir, { execCommand, realpathSync, getActiveAiRunCount: () => 0 });
    const reStatus = rehydrated.getStatus();
    expect(reStatus.enabled).toBe(true);
    expect(reStatus.lastCheckAt).toBe(1_700_000_000_000);
    expect(reStatus.perCli.codex.current).toBe("0.45.0");
    expect(reStatus.perCli.claude.current).toBe("1.0.35");
  });

  it("defers upgrades when active AI runs > 0 and retries once idle", async () => {
    vi.useFakeTimers();
    const dataDir = makeTempDir();
    let activeRuns = 2;
    let upgradeSpawnCount = 0;

    const execCommand = async (cmd: string, args: string[]): Promise<ExecCommandResult> => {
      if (cmd === "/bin/sh" && args[3] === "codex") {
        return { exitCode: 0, stdout: "/usr/local/bin/codex\n", stderr: "" };
      }
      if (cmd === "/bin/sh" && args[3] === "claude") {
        return { exitCode: 1, stdout: "", stderr: "" };
      }
      if (cmd === "/usr/local/bin/codex" && args[0] === "--version") {
        return { exitCode: 0, stdout: upgradeSpawnCount > 0 ? "0.45.0\n" : "0.42.0\n", stderr: "" };
      }
      if (cmd === "npm" && args[0] === "view" && args[1] === "@openai/codex") {
        return { exitCode: 0, stdout: "0.45.0\n", stderr: "" };
      }
      if (cmd === "npm" && args[0] === "i" && args[1] === "-g") {
        upgradeSpawnCount += 1;
        return { exitCode: 0, stdout: "ok\n", stderr: "" };
      }
      return { exitCode: 1, stdout: "", stderr: "not found" };
    };

    const updater = new CliAutoUpdater(dataDir, {
      execCommand,
      realpathSync: (p) =>
        p === "/usr/local/bin/codex" ? "/usr/local/lib/node_modules/@openai/codex/bin/codex.js" : p,
      getActiveAiRunCount: () => activeRuns,
      refreshModelCache: () => {},
      deferRetryIntervalMs: 5 * 60 * 1000,
      deferMaxWindowMs: 60 * 60 * 1000,
    });

    await updater.checkUpdates();
    const deferredRes = await updater.upgrade({ trigger: "manual" });
    expect(deferredRes.deferred).toBe(true);
    expect(deferredRes.reason).toBe("active_ai_runs");
    expect(deferredRes.activeRuns).toBe(2);
    expect(upgradeSpawnCount).toBe(0);
    expect(deferredRes.status.perCli.codex.lastResult).toBe("deferred_busy");
    expect(deferredRes.status.deferredAttempts).toBe(1);
    expect(deferredRes.status.deferredUntil).not.toBeNull();

    // Now become idle and advance 5 minutes to trigger deferred retry
    activeRuns = 0;
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);

    expect(upgradeSpawnCount).toBe(1);
    const afterStatus = updater.getStatus();
    expect(afterStatus.perCli.codex.lastResult).toBe("upgraded");
    expect(afterStatus.perCli.codex.current).toBe("0.45.0");
    expect(afterStatus.deferredUntil).toBeNull();

    updater.stop();
  });

  it("skips automatic upgrades cleanly when install method is unknown and verifies brew list --formula for non-Cellar /opt/homebrew paths", async () => {
    const dataDir = makeTempDir();
    const spawned: Array<{ cmd: string; args: string[] }> = [];
    let brewFormulas = "git\nnode\n";

    const execCommand = async (cmd: string, args: string[]): Promise<ExecCommandResult> => {
      spawned.push({ cmd, args });
      if (cmd === "/bin/sh" && args[3] === "codex") {
        return { exitCode: 0, stdout: "/Users/dev/.local/bin/codex\n", stderr: "" };
      }
      if (cmd === "/bin/sh" && args[3] === "claude") {
        return { exitCode: 0, stdout: "/opt/homebrew/bin/claude\n", stderr: "" };
      }
      if (cmd === "/Users/dev/.local/bin/codex" && args[0] === "--version") {
        return { exitCode: 0, stdout: "0.42.0\n", stderr: "" };
      }
      if (cmd === "/opt/homebrew/bin/claude" && args[0] === "--version") {
        return { exitCode: 0, stdout: "1.0.30\n", stderr: "" };
      }
      if (cmd === "npm" && args[0] === "view" && args[1] === "@openai/codex") {
        return { exitCode: 0, stdout: "0.45.0\n", stderr: "" };
      }
      if (cmd === "npm" && args[0] === "view" && args[1] === "@anthropic-ai/claude-code") {
        return { exitCode: 0, stdout: "1.0.35\n", stderr: "" };
      }
      if (cmd === "brew" && args[0] === "list" && args[1] === "--formula") {
        return { exitCode: 0, stdout: brewFormulas, stderr: "" };
      }
      return { exitCode: 1, stdout: "", stderr: `Unexpected command: ${cmd} ${args.join(" ")}` };
    };

    const updater = new CliAutoUpdater(dataDir, {
      execCommand,
      realpathSync: (p) => p,
      getActiveAiRunCount: () => 0,
      refreshModelCache: () => {},
    });

    const checked = await updater.checkUpdates();
    expect(checked.perCli.codex.method).toBe("unknown");
    expect(checked.perCli.claude.method).toBe("unknown");

    const summary = await updater.upgrade({ trigger: "manual" });
    expect(summary.upgraded).toEqual([]);
    expect(summary.errors).toEqual([]);
    expect(summary.status.perCli.codex.method).toBe("unknown");
    expect(summary.status.perCli.claude.method).toBe("unknown");
    // Confirm neither brew upgrade nor npm i -g was spawned
    expect(spawned.some((s) => s.cmd === "brew" && s.args[0] === "upgrade")).toBe(false);
    expect(spawned.some((s) => s.cmd === "npm" && s.args[0] === "i")).toBe(false);

    // Now if brew list --formula actually owns claude-code, /opt/homebrew/bin/claude classifies as homebrew
    brewFormulas = "git\nclaude-code\nnode\n";
    const rechecked = await updater.checkUpdates();
    expect(rechecked.perCli.codex.method).toBe("unknown");
    expect(rechecked.perCli.claude.method).toBe("homebrew");
  });

  it("reports unchanged/error instead of upgraded when post-upgrade --version does not advance", async () => {
    const dataDir = makeTempDir();
    const refreshed: ManagedCliId[][] = [];
    let claudeVersionExit = 0;

    const execCommand = async (cmd: string, args: string[]): Promise<ExecCommandResult> => {
      if (cmd === "/bin/sh" && args[3] === "codex") {
        return { exitCode: 0, stdout: "/usr/local/bin/codex\n", stderr: "" };
      }
      if (cmd === "/bin/sh" && args[3] === "claude") {
        return { exitCode: 0, stdout: "/usr/local/bin/claude\n", stderr: "" };
      }
      if (cmd === "/usr/local/bin/codex" && args[0] === "--version") {
        // Stays stuck on 0.42.0 even after npm i -g returns 0
        return { exitCode: 0, stdout: "0.42.0\n", stderr: "" };
      }
      if (cmd === "/usr/local/bin/claude" && args[0] === "--version") {
        if (claudeVersionExit !== 0) {
          return { exitCode: claudeVersionExit, stdout: "", stderr: "broken binary" };
        }
        return { exitCode: 0, stdout: "1.0.30\n", stderr: "" };
      }
      if (cmd === "npm" && args[0] === "view" && args[1] === "@openai/codex") {
        return { exitCode: 0, stdout: "0.45.0\n", stderr: "" };
      }
      if (cmd === "npm" && args[0] === "view" && args[1] === "@anthropic-ai/claude-code") {
        return { exitCode: 0, stdout: "1.0.35\n", stderr: "" };
      }
      if (cmd === "npm" && args[0] === "i" && args[1] === "-g" && args[2] === "@openai/codex@latest") {
        return { exitCode: 0, stdout: "changed 0 packages\n", stderr: "" };
      }
      if (cmd === "npm" && args[0] === "i" && args[1] === "-g" && args[2] === "@anthropic-ai/claude-code@latest") {
        // Simulate post-upgrade --version failing
        claudeVersionExit = 1;
        return { exitCode: 0, stdout: "added 1 package\n", stderr: "" };
      }
      return { exitCode: 1, stdout: "", stderr: "unexpected" };
    };

    const updater = new CliAutoUpdater(dataDir, {
      execCommand,
      realpathSync: (p) => {
        if (p === "/usr/local/bin/codex") return "/usr/local/lib/node_modules/@openai/codex/bin/codex.js";
        if (p === "/usr/local/bin/claude") return "/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js";
        return p;
      },
      getActiveAiRunCount: () => 0,
      refreshModelCache: (clis) => {
        refreshed.push(clis);
      },
    });

    await updater.checkUpdates();
    const summary = await updater.upgrade({ trigger: "manual" });

    expect(summary.upgraded).toEqual([]);
    expect(refreshed).toEqual([]);
    expect(summary.status.perCli.codex.current).toBe("0.42.0");
    expect(summary.status.perCli.codex.lastResult).toBe("unchanged");
    expect(summary.status.perCli.codex.updateAvailable).toBe(true);
    expect(summary.status.perCli.claude.lastResult).toBe("error");
    expect(summary.errors.map((e) => e.cli)).toEqual(["codex", "claude"]);
  });
});

describe("Track 1D: GET/POST /api/engines/cli-update routes", () => {
  it("handles GET status, POST setEnabled, check, upgrade (with idle guard), and invalid action", async () => {
    const dataDir = makeTempDir();
    let activeRuns = 1;
    let npmUpgrades = 0;

    // Seed the singleton for this temp dataDir with mock deps before calling routes
    getCliAutoUpdater(dataDir, {
      execCommand: async (cmd, args) => {
        if (cmd === "/bin/sh" && args[3] === "codex") {
          return { exitCode: 0, stdout: "/usr/local/bin/codex\n", stderr: "" };
        }
        if (cmd === "/bin/sh" && args[3] === "claude") {
          return { exitCode: 0, stdout: "/usr/local/bin/claude\n", stderr: "" };
        }
        if (cmd === "/usr/local/bin/codex" && args[0] === "--version") {
          return { exitCode: 0, stdout: npmUpgrades > 0 ? "0.45.0\n" : "0.42.0\n", stderr: "" };
        }
        if (cmd === "/usr/local/bin/claude" && args[0] === "--version") {
          return { exitCode: 0, stdout: "1.0.35\n", stderr: "" };
        }
        if (cmd === "npm" && args[0] === "view" && args[1] === "@openai/codex") {
          return { exitCode: 0, stdout: "0.45.0\n", stderr: "" };
        }
        if (cmd === "npm" && args[0] === "view" && args[1] === "@anthropic-ai/claude-code") {
          return { exitCode: 0, stdout: "1.0.35\n", stderr: "" };
        }
        if (cmd === "npm" && args[0] === "i" && args[1] === "-g") {
          npmUpgrades += 1;
          return { exitCode: 0, stdout: "updated\n", stderr: "" };
        }
        return { exitCode: 1, stdout: "", stderr: "unexpected" };
      },
      realpathSync: (p) => {
        if (p === "/usr/local/bin/codex") return "/usr/local/lib/node_modules/@openai/codex/bin/codex.js";
        if (p === "/usr/local/bin/claude") return "/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js";
        return p;
      },
      getActiveAiRunCount: () => activeRuns,
      refreshModelCache: () => {},
    });

    const mockStore = { dataDir } as unknown as ThreePaceStore;
    const remoteAccess = makeRemoteAccessCfg();
    const localReq = fakeReq("127.0.0.1");

    // Unrelated route returns null
    const unrelated = await handleCliUpdateRoute("GET", "/api/other", null, {
      store: mockStore,
      req: localReq,
      remoteAccess,
    });
    expect(unrelated).toBeNull();

    // GET /api/engines/cli-update
    const getRes = await handleCliUpdateRoute("GET", "/api/engines/cli-update", null, {
      store: mockStore,
      req: localReq,
      remoteAccess,
    });
    expect(getRes?.handled).toBe(true);
    expect(getRes?.status).toBe(200);
    expect((getRes?.payload as { ok: boolean; enabled: boolean }).ok).toBe(true);
    expect((getRes?.payload as { enabled: boolean }).enabled).toBe(true);

    // POST setEnabled -> false
    const disableRes = await handleCliUpdateRoute(
      "POST",
      "/api/engines/cli-update",
      { action: "setEnabled", enabled: false },
      { store: mockStore, req: localReq, remoteAccess },
    );
    expect(disableRes?.status).toBe(200);
    expect((disableRes?.payload as { enabled: boolean }).enabled).toBe(false);
    const persisted = JSON.parse(fs.readFileSync(getCliUpdaterStatePath(dataDir), "utf8"));
    expect(persisted.enabled).toBe(false);

    // POST check
    const checkRes = await handleCliUpdateRoute(
      "POST",
      "/api/engines/cli-update",
      { action: "check" },
      { store: mockStore, req: localReq, remoteAccess },
    );
    expect(checkRes?.status).toBe(200);
    const checkPayload = checkRes?.payload as {
      ok: boolean;
      lastCheckAt: number | null;
      perCli: { codex: { updateAvailable: boolean }; claude: { updateAvailable: boolean } };
    };
    expect(checkPayload.ok).toBe(true);
    expect(checkPayload.lastCheckAt).not.toBeNull();
    expect(checkPayload.perCli.codex.updateAvailable).toBe(true);
    expect(checkPayload.perCli.claude.updateAvailable).toBe(false);

    // POST upgrade while activeRuns = 1 -> deferred
    const busyUpgrade = await handleCliUpdateRoute(
      "POST",
      "/api/engines/cli-update",
      { action: "upgrade" },
      { store: mockStore, req: localReq, remoteAccess },
    );
    expect(busyUpgrade?.status).toBe(200);
    expect((busyUpgrade?.payload as { deferred: boolean }).deferred).toBe(true);
    expect(npmUpgrades).toBe(0);

    // POST upgrade while activeRuns = 0 -> upgrades codex
    activeRuns = 0;
    const idleUpgrade = await handleCliUpdateRoute(
      "POST",
      "/api/engines/cli-update",
      { action: "upgrade", cli: "codex" },
      { store: mockStore, req: localReq, remoteAccess },
    );
    expect(idleUpgrade?.status).toBe(200);
    expect((idleUpgrade?.payload as { deferred: boolean; upgraded: string[] }).deferred).toBe(false);
    expect((idleUpgrade?.payload as { upgraded: string[] }).upgraded).toEqual(["codex"]);
    expect(npmUpgrades).toBe(1);

    // POST invalid action -> 400
    const badRes = await handleCliUpdateRoute(
      "POST",
      "/api/engines/cli-update",
      { action: "bogus" },
      { store: mockStore, req: localReq, remoteAccess },
    );
    expect(badRes?.status).toBe(400);
    expect((badRes?.payload as { ok: boolean }).ok).toBe(false);
  });

  it("enforces trusted local owner auth (rejects unpaired LAN, proxied, missing req, and bot MCP sessions with 403)", async () => {
    const dataDir = makeTempDir();
    let upgradeSpawned = 0;

    getCliAutoUpdater(dataDir, {
      execCommand: async (cmd, args) => {
        if (cmd === "npm" && args[0] === "i") {
          upgradeSpawned += 1;
        }
        return { exitCode: 1, stdout: "", stderr: "not found" };
      },
      realpathSync: (p) => p,
      getActiveAiRunCount: () => 0,
      refreshModelCache: () => {},
    });

    const mockStore = { dataDir } as unknown as ThreePaceStore;
    const pairToken = "pair-token-secret-1234567890abcd";
    const remoteAccess = makeRemoteAccessCfg(pairToken);

    // 1. Unpaired LAN caller -> 403 on both GET and POST
    const lanReq = fakeReq("192.168.1.42");
    const lanGet = await handleCliUpdateRoute("GET", "/api/engines/cli-update", null, {
      store: mockStore,
      req: lanReq,
      remoteAccess,
    });
    expect(lanGet).toEqual({ handled: true, status: 403, payload: { ok: false, error: "Forbidden" } });

    const lanPost = await handleCliUpdateRoute(
      "POST",
      "/api/engines/cli-update",
      { action: "upgrade" },
      { store: mockStore, req: lanReq, remoteAccess },
    );
    expect(lanPost).toEqual({ handled: true, status: 403, payload: { ok: false, error: "Forbidden" } });

    // 2. Proxied / external caller (even if remoteAddress is 127.0.0.1) -> 403
    const proxiedReq = fakeReq("127.0.0.1", { "x-forwarded-for": "8.8.8.8" });
    const proxiedGet = await handleCliUpdateRoute("GET", "/api/engines/cli-update", null, {
      store: mockStore,
      req: proxiedReq,
      remoteAccess,
    });
    expect(proxiedGet).toEqual({ handled: true, status: 403, payload: { ok: false, error: "Forbidden" } });

    const proxiedPost = await handleCliUpdateRoute(
      "POST",
      "/api/engines/cli-update",
      { action: "setEnabled", enabled: false },
      { store: mockStore, req: proxiedReq, remoteAccess },
    );
    expect(proxiedPost).toEqual({ handled: true, status: 403, payload: { ok: false, error: "Forbidden" } });

    // 3. Missing req -> fail closed with 403
    const noReqGet = await handleCliUpdateRoute("GET", "/api/engines/cli-update", null, {
      store: mockStore,
      remoteAccess,
    });
    expect(noReqGet).toEqual({ handled: true, status: 403, payload: { ok: false, error: "Forbidden" } });

    // 4. Bot MCP session (even over loopback) -> 403 (owner only, not bot)
    const botSessionToken = issueMcpSessionToken("bot_1", "th_1");
    const botReq = fakeReq("127.0.0.1", { [MCP_SESSION_HEADER]: botSessionToken });
    const botGet = await handleCliUpdateRoute("GET", "/api/engines/cli-update", null, {
      store: mockStore,
      req: botReq,
      remoteAccess,
    });
    expect(botGet).toEqual({ handled: true, status: 403, payload: { ok: false, error: "Forbidden" } });

    const botPost = await handleCliUpdateRoute(
      "POST",
      "/api/engines/cli-update",
      { action: "upgrade" },
      { store: mockStore, req: botReq, remoteAccess },
    );
    expect(botPost).toEqual({ handled: true, status: 403, payload: { ok: false, error: "Forbidden" } });

    // 5. Paired remote owner with valid Bearer token -> 200 allowed
    const pairedReq = fakeReq("192.168.1.42", { authorization: `Bearer ${pairToken}` });
    const pairedGet = await handleCliUpdateRoute("GET", "/api/engines/cli-update", null, {
      store: mockStore,
      req: pairedReq,
      remoteAccess,
    });
    expect(pairedGet?.status).toBe(200);
    expect((pairedGet?.payload as { ok: boolean }).ok).toBe(true);

    expect(upgradeSpawned).toBe(0);
  });
});
