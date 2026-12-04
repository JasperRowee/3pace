import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppBootstrapSnapshot, EngineAccountStatus, LocalFileNode } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";
import { matchesCronInTimezone } from "./runtime/scheduler.ts";

describe("@3pace/server production subsystems", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;

  beforeEach(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-prod-test-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function api<T = Record<string, unknown>>(pathname: string, init?: RequestInit): Promise<{ status: number; body: T }> {
    const res = await fetch(`${srv.baseUrl}${pathname}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    return { status: res.status, body: (await res.json()) as T };
  }

  it("discovers AI engines, saves masked API config with 0600 permissions, and supports stop endpoint", async () => {
    const statusRes = await api<{ ok: boolean; engines: EngineAccountStatus[] }>("/api/engines/status");
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.engines.map((e) => e.engine)).toEqual([
      "codex",
      "claude",
      "gemini",
      "openai",
      "antigravity",
      "antigravity-acp",
      "grok",
      "deepseek",
      "kimi",
      "qwen",
      "glm",
      "minimax",
      "muse",
      "step",
      "hunyuan",
      "doubao",
    ]);

    const saveRes = await api<{ ok: boolean; engines: EngineAccountStatus[] }>("/api/engines/config", {
      method: "POST",
      body: JSON.stringify({ engine: "openai", apiKey: "sk-test-secret-do-not-expose", baseUrl: "https://api.example.com/v1", defaultModel: "gpt-4.1-mini" }),
    });
    expect(saveRes.status).toBe(200);
    const openai = saveRes.body.engines.find((e) => e.engine === "openai")!;
    expect(openai.apiKeyConfigured).toBe(true);
    expect(openai.baseUrl).toBe("https://api.example.com/v1");
    expect(JSON.stringify(saveRes.body)).not.toContain("sk-test-secret-do-not-expose");

    const mode = fs.statSync(path.join(tmpDir, "engines.json")).mode & 0o777;
    expect(mode).toBe(0o600);

    const stopRes = await api<{ ok: boolean; stopped: boolean }>("/api/threads/thr_grp_3pace_dev/stop", { method: "POST" });
    expect(stopRes.status).toBe(200);
    expect(stopRes.body.ok).toBe(true);
  });

  it("returns real gitStatus on mounted folder tree and real gitDiff on file read", async () => {
    const gitRepo = path.join(tmpDir, "git-repo");
    fs.mkdirSync(gitRepo, { recursive: true });
    execFileSync("git", ["init"], { cwd: gitRepo, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@3pace.local"], { cwd: gitRepo, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: gitRepo, stdio: "ignore" });
    fs.writeFileSync(path.join(gitRepo, "app.ts"), "export const v = 1;\n");
    execFileSync("git", ["add", "app.ts"], { cwd: gitRepo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: gitRepo, stdio: "ignore" });

    fs.writeFileSync(path.join(gitRepo, "app.ts"), "export const v = 2;\n");
    fs.writeFileSync(path.join(gitRepo, "untracked.ts"), "export const u = true;\n");

    const mounted = await api<{ folder: { id: string } }>("/api/folders", {
      method: "POST",
      body: JSON.stringify({ name: "git-repo", rootPath: gitRepo }),
    });
    const treeRes = await api<{ tree: LocalFileNode[] }>(`/api/folders/${mounted.body.folder.id}/tree`);
    const appNode = treeRes.body.tree.find((n) => n.name === "app.ts")!;
    const untrackedNode = treeRes.body.tree.find((n) => n.name === "untracked.ts")!;
    expect(appNode.gitStatus).toBe("M");
    expect(untrackedNode.gitStatus).toBe("U");

    const fileRes = await api<{ content: string; gitDiff: string }>(`/api/folders/${mounted.body.folder.id}/file?path=app.ts`);
    expect(fileRes.body.content).toBe("export const v = 2;\n");
    expect(fileRes.body.gitDiff).toContain("-export const v = 1;");
    expect(fileRes.body.gitDiff).toContain("+export const v = 2;");
  });

  it("runs read-only workspace backup dry-run and idempotent CSV/bot/group/mini-app import", async () => {
    const fakeBackup = path.join(tmpDir, "fake-backup");
    fs.mkdirSync(path.join(fakeBackup, "mini-apps", "ma_test1"), { recursive: true });
    fs.mkdirSync(path.join(fakeBackup, "workbench", "项目", "proj1", "账本"), { recursive: true });
    fs.writeFileSync(path.join(fakeBackup, "bots.json"), JSON.stringify([{ id: "b1", name: "BackupBot", title: "Ops", soul: "Be helpful", modelSelection: { instanceId: "claude", model: "claude-opus-4-6" } }]));
    fs.writeFileSync(path.join(fakeBackup, "groups.json"), JSON.stringify([{ id: "g1", name: "BackupGroup", memberIds: ["b1"], defaultResponder: { kind: "member", botId: "b1" } }]));
    fs.writeFileSync(path.join(fakeBackup, "mini-apps", "ma_test1", "app.json"), JSON.stringify({ id: "ma_test1", name: "BackupAdmin", kind: "url", url: "https://example.com" }));
    fs.writeFileSync(path.join(fakeBackup, "workbench", "项目", "proj1", "账本", "线下VA财务.csv"), "日期,入账,出账,净额\n2026-12-01,1000,200,=B2-C2\n");

    const dry = await api<{ ok: boolean; dryRun: boolean; importedBots: number; importedGroups: number; importedMiniApps: number; importedDocs: number }>("/api/migrate/import", {
      method: "POST",
      body: JSON.stringify({ sourceDir: fakeBackup, dryRun: true }),
    });
    expect(dry.body).toMatchObject({ ok: true, dryRun: true, importedBots: 1, importedGroups: 1, importedMiniApps: 1, importedDocs: 1 });

    // Real import + second idempotent run
    const run1 = await api<{ importedBots: number; importedDocs: number }>("/api/migrate/import", {
      method: "POST",
      body: JSON.stringify({ sourceDir: fakeBackup, dryRun: false }),
    });
    expect(run1.body.importedBots).toBe(1);
    expect(run1.body.importedDocs).toBe(1);

    const run2 = await api<{ importedBots: number; importedGroups: number; importedMiniApps: number; importedDocs: number }>("/api/migrate/import", {
      method: "POST",
      body: JSON.stringify({ sourceDir: fakeBackup, dryRun: false }),
    });
    expect(run2.body).toMatchObject({ importedBots: 0, importedGroups: 0, importedMiniApps: 0, importedDocs: 0 });

    const snap = (await api<AppBootstrapSnapshot>("/api/bootstrap")).body;
    const sheetDoc = snap.docs.find((d) => d.title === "线下VA财务")!;
    expect(sheetDoc.sheets?.[0]?.rows[1]?.[3]?.raw).toBe("=B2-C2");
  });

  it("matches timezone cron expressions and responds to P2P status/ping", async () => {
    // 2026-12-01T01:00:00Z is 09:00 in Asia/Singapore (UTC+8)
    const sg9am = new Date("2026-12-01T01:00:00Z");
    expect(matchesCronInTimezone("0 9 * * *", "Asia/Singapore", sg9am).matched).toBe(true);
    expect(matchesCronInTimezone("0 10 * * *", "Asia/Singapore", sg9am).matched).toBe(false);

    const p2pStatus = await api<{ ok: boolean; nodeId: string; peerCount: number }>("/api/p2p/status");
    expect(p2pStatus.status).toBe(200);
    expect(p2pStatus.body.nodeId).toContain("iroh://");

    const ping = await api<{ ok: boolean; pong: boolean }>("/api/p2p/ping", {
      method: "POST",
      body: JSON.stringify({ fromNodeId: "iroh://peer-test-1" }),
    });
    expect(ping.body.pong).toBe(true);
  });
});
