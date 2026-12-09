import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppBootstrapSnapshot, Bot } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveEffectiveExecutionDirs, resolveThreadExecutionWorkspace } from "../ai/runner.ts";
import { guardExecutionDirs } from "../legacy-paths.ts";

/** Track 0 rework #6: historical config pointing into ~/.harness3 must never become a bot's cwd / addDirs. */
const tempDirs: string[] = [];
const realHome = process.env.HOME;
let home = "";
let legacy = "";
let project = "";

function tmp(prefix: string) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(d);
  return d;
}
beforeEach(() => {
  home = tmp("tp-exec-home-");
  process.env.HOME = home;
  legacy = path.join(home, ".harness3", "workbench");
  fs.mkdirSync(legacy, { recursive: true });
  project = tmp("tp-exec-project-");
});
afterEach(() => {
  process.env.HOME = realHome;
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function snapWith(opts: { workingDir?: string; mounted?: string[] }): AppBootstrapSnapshot {
  return {
    threads: [{ id: "t1", kind: "group", targetId: "g1", projectId: "p1" }],
    groups: [{ id: "g1", threadId: "t1", projectId: "p1", workingDir: opts.workingDir ?? null }],
    mountedFolders: (opts.mounted ?? []).map((rootPath, i) => ({ id: `mf${i}`, projectId: "p1", rootPath })),
  } as unknown as AppBootstrapSnapshot;
}

describe("guardExecutionDirs", () => {
  it("drops legacy dirs and falls back when cwd itself is legacy", () => {
    const fallback = path.join(home, "fallback");
    expect(guardExecutionDirs({ cwd: legacy, addDirs: [legacy, project] }, fallback)).toEqual({
      cwd: fallback,
      addDirs: [project, fallback],
      blocked: [legacy],
    });
    expect(guardExecutionDirs({ cwd: project, addDirs: [project] }, fallback)).toEqual({ cwd: project, addDirs: [project], blocked: [] });
  });
});

describe("resolveThreadExecutionWorkspace with historical config", () => {
  it("ignores a legacy group.workingDir", () => {
    const ws = resolveThreadExecutionWorkspace(snapWith({ workingDir: legacy }));
    expect(ws.cwd).not.toContain(".harness3");
    expect(ws.addDirs.some((d) => d.includes(".harness3"))).toBe(false);
  });

  it("skips legacy mounted folders and keeps the real one", () => {
    const ws = resolveThreadExecutionWorkspace(snapWith({ mounted: [legacy, project] }), "t1");
    expect(ws.cwd).toBe(project);
    expect(ws.addDirs).toEqual([project]);
  });

  it("legacy group.workingDir on the thread falls back to home, never .harness3", () => {
    const ws = resolveThreadExecutionWorkspace(snapWith({ workingDir: path.join(home, ".harness3") }), "t1");
    expect(ws.cwd).toBe(home);
    expect(ws.addDirs).toEqual([home]);
  });
});

describe("resolveEffectiveExecutionDirs (final runner cwd / addDirs)", () => {
  it("overrides a stored legacy opts.cwd / opts.addDirs with the bot workspace", () => {
    const dataDir = tmp("tp-exec-data-");
    const bot = { id: "bot_x" } as Bot;
    const out = resolveEffectiveExecutionDirs({ dataDir, snap: snapWith({}), bot, cwd: legacy, addDirs: [legacy, project] });
    const botWs = path.join(dataDir, "workspaces", "bot_x");
    expect(out.cwd).toBe(botWs);
    expect(fs.existsSync(botWs)).toBe(true);
    expect(out.addDirs).toEqual([project, botWs]);
    expect(out.blocked).toEqual([legacy]);
  });

  it("passes clean explicit dirs through untouched", () => {
    const dataDir = tmp("tp-exec-data-");
    const out = resolveEffectiveExecutionDirs({ dataDir, snap: snapWith({}), bot: { id: "b" } as Bot, cwd: project, addDirs: [project] });
    expect(out).toMatchObject({ cwd: project, addDirs: [project], blocked: [] });
  });
});
