import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppBootstrapSnapshot, DocItem, LocalFileNode } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, checkProjectContentPolicy, startThreePaceServer } from "./index.ts";
import { invokeRegisteredTool } from "./tool-registry.ts";

describe("@3pace/server", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;

  beforeEach(async () => {
    process.env.THREE_PACE_DEMO_SEED = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-server-test-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function api<T = Record<string, unknown>>(pathname: string, init?: RequestInit): Promise<{ status: number; headers: Headers; body: T }> {
    const res = await fetch(`${srv.baseUrl}${pathname}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:15300",
        ...(init?.headers ?? {}),
      },
    });
    const body = (await res.json()) as T;
    return { status: res.status, headers: res.headers, body };
  }

  it("boots SQLite WAL seed data, sets CORS headers, and streams SSE ready event", async () => {
    const health = await api<{ ok: boolean; journalMode: string }>("/api/health");
    expect(health.status).toBe(200);
    expect(health.body.ok).toBe(true);
    expect(health.body.journalMode).toBe("wal");
    expect(health.headers.get("access-control-allow-origin")).toBe("http://localhost:15300");

    const boot = await api<AppBootstrapSnapshot>("/api/bootstrap");
    expect(boot.status).toBe(200);
    const snap = boot.body;

    expect(snap.me.name).toBe("Demo User");
    expect(snap.me.pairedDevices[0]?.name).toBe("Demo iPhone");
    expect(snap.projects.map((p) => p.name)).toEqual(["Acme Ops", "3pace", "Rhythm"]);
    expect(snap.friends.map((f) => f.name)).toEqual(["Sam", "Lena", "Marco"]);
    expect(snap.bots.map((b) => b.name)).toEqual(["Simon", "Iris", "Mingo", "Alex"]);

    const vaSheet = snap.docs.find((d) => d.id === "doc_va_sheet")!;
    expect(vaSheet.createdBy).toBe("bot");
    expect(vaSheet.createdByBotId).toBe("bot_simon");
    expect(vaSheet.sheets?.[0]?.rows[1]?.[6]?.raw).toBe("=D2-F2");

    const hiddenArchive = snap.threads.find((t) => t.id === "thr_grp_archive")!;
    expect(hiddenArchive.hidden).toBe(true);
    expect(snap.needsYou.length).toBeGreaterThanOrEqual(1);
    expect(snap.reviewDiffs.length).toBe(2);
    expect(snap.taskLines[0]?.subagents.length).toBe(2);

    const ac = new AbortController();
    const sseRes = await fetch(`${srv.baseUrl}/api/events`, { signal: ac.signal });
    const reader = sseRes.body!.getReader();
    const firstChunk = new TextDecoder().decode((await reader.read()).value);
    expect(firstChunk).toContain('"type":"ready"');
    ac.abort();
  });

  it("centers sheet cells via contextual chat message and reverts both sheet and code ReviewDiffs", async () => {
    const revSeed = await api<{ ok: boolean; doc: DocItem }>("/api/reviews/rev_va_sheet/resolve", {
      method: "POST", body: JSON.stringify({ action: "revert" }),
    });
    expect(revSeed.body.ok).toBe(true);
    expect(revSeed.body.doc.sheets?.[0]?.rows[1]?.[0]?.align).toBe("left");
    expect(revSeed.body.doc.sheets?.[0]?.rows[1]?.[6]?.raw).toBe("47814.4");

    const msgRes = await api<{ ok: boolean; reviewDiff: { id: string } }>("/api/threads/thr_grp_ops/messages", {
      method: "POST",
      body: JSON.stringify({
        text: "请帮我把这张表所有数据居中对齐",
        contextCapsule: { targetKind: "sheet", targetId: "doc_va_sheet", title: "线下VA账本", selectionLabel: "A1:H6" },
      }),
    });
    expect(msgRes.status).toBe(200);
    expect(msgRes.body.reviewDiff.id).toBeTruthy();

    let snap = (await api<AppBootstrapSnapshot>("/api/bootstrap")).body;
    let sheet = snap.docs.find((d) => d.id === "doc_va_sheet")!;
    for (const row of sheet.sheets![0]!.rows) for (const cell of row) expect(cell.align).toBe("center");

    await api(`/api/reviews/${msgRes.body.reviewDiff.id}/resolve`, { method: "POST", body: JSON.stringify({ action: "revert" }) });
    snap = (await api<AppBootstrapSnapshot>("/api/bootstrap")).body;
    sheet = snap.docs.find((d) => d.id === "doc_va_sheet")!;
    expect(sheet.sheets?.[0]?.rows[1]?.[0]?.align).toBe("left");

    const codeRev = snap.reviewDiffs.find((r) => r.id === "rev_code_guard")!;
    await api("/api/reviews/rev_code_guard/resolve", { method: "POST", body: JSON.stringify({ action: "revert" }) });
    expect(fs.readFileSync(codeRev.localFilePath!, "utf8")).toBe(codeRev.beforeText);
  });

  it("resolves ActionCards and never returns silent 403 on restricted operations", async () => {
    const res = await api<{ ok: boolean; actionCard: { status: string }; continuationMessage: { text: string } }>(
      "/api/action-cards/card_mgmt_settle/resolve",
      { method: "POST", body: JSON.stringify({ resolution: "approved_once" }) },
    );
    expect(res.status).toBe(200);
    expect(res.body.actionCard.status).toBe("approved_once");
    expect(res.body.continuationMessage.text).toContain("允许本次");

    const snap = (await api<AppBootstrapSnapshot>("/api/bootstrap")).body;
    expect(snap.needsYou.some((n) => n.actionCardId === "card_mgmt_settle")).toBe(false);
    expect(snap.taskLines[0]?.steps.find((s) => s.id === "st_3")?.status).toBe("done");

    // Unsigned-in mini-app read creates login_required ActionCard with HTTP 200 (zero silent 403)
    const loginCheck = await api<{ ok: boolean; status: string; actionCard: { kind: string } }>("/api/tools/invoke", {
      method: "POST",
      body: JSON.stringify({
        tool: "mini_app_read",
        botId: "bot_simon",
        threadId: "thr_grp_ops",
        args: { appId: "app_merchant" },
      }),
    });
    expect(loginCheck.status).toBe(200);
    expect(loginCheck.body.ok).toBe(false);
    expect(loginCheck.body.status).toBe("login_required");
    expect(loginCheck.body.actionCard.kind).toBe("login_required");
  });

  it("enforces ProjectContentPolicy even when a project member uses their OWN Bot", async () => {
    const snap = (await api<AppBootstrapSnapshot>("/api/bootstrap")).body;
    const rhythm = snap.projects.find((p) => p.id === "proj_rhythm")!;
    const alex = snap.bots.find((b) => b.id === "bot_alex")!;
    expect(alex.ownerId).toBe("u_me");

    // Direct engine check: Sen ('u_me') using his OWN bot ('bot_alex') on Rhythm sheet where allowMemberSheetWrite=false
    const decision = checkProjectContentPolicy({
      project: rhythm,
      actorUserId: "u_me",
      bot: alex,
      action: "sheet_write",
    });
    expect(decision.allowed).toBe(false);
    expect(decision.code).toBe("PROJECT_CONTENT_POLICY");

    // Create a shared sheet inside Rhythm owned by Sen, then invoke sheet_ops as Sen with his own bot Alex
    const createdDoc = await api<{ doc: DocItem }>("/api/docs", {
      method: "POST",
      body: JSON.stringify({ title: "Rhythm 采样预算表", kind: "sheet", projectId: "proj_rhythm" }),
    });

    const invokeRes = await api<{ ok: boolean; status: string; code: string; actionCard: { id: string } }>("/api/tools/invoke", {
      method: "POST",
      body: JSON.stringify({
        tool: "sheet_ops",
        botId: "bot_alex",
        callerUserId: "u_me",
        projectId: "proj_rhythm",
        args: { docId: createdDoc.body.doc.id, align: "center" },
      }),
    });
    expect(invokeRes.status).toBe(200);
    expect(invokeRes.body.ok).toBe(false);
    expect(invokeRes.body.code).toBe("PROJECT_CONTENT_POLICY");
    expect(invokeRes.body.actionCard.id).toBeTruthy();
  });

  it("enforces Google Workspace private-by-default file access and explicit grants", async () => {
    const created = await api<{ doc: DocItem }>("/api/docs", {
      method: "POST",
      body: JSON.stringify({ title: "Sen 私密路线图", kind: "doc", content: "初始机密内容" }),
    });
    const docId = created.body.doc.id;
    expect(created.body.doc.visibility).toBe("private");
    expect(created.body.doc.grants).toEqual([]);

    // Friend Lena attempts to edit via Iris (Lena is allowed caller of Iris, but lacks file grant!)
    // Lena's identity is server-derived (the bot run's requester); an HTTP body cannot claim it
    const blocked = {
      status: 200,
      body: invokeRegisteredTool(srv.store, {
        tool: "doc_edit",
        botId: "bot_iris",
        callerUserId: "fr_lena",
        threadId: "thr_grp_3pace_dev",
        args: { docId, append: "Lena 补充段落" },
      }) as unknown as { ok: boolean; code: string; actionCard: { id: string } },
    };
    expect(blocked.status).toBe(200);
    expect(blocked.body.ok).toBe(false);
    expect(blocked.body.code).toBe("FILE_ACCESS_REQUIRED");

    // Owner Sen grants Lena write access
    const granted = await api<{ ok: boolean; data: { doc: DocItem } }>("/api/tools/invoke", {
      method: "POST",
      body: JSON.stringify({
        tool: "file_share_grant",
        botId: "bot_iris",
        callerUserId: "u_me",
        args: { docId, targetKind: "friend", targetId: "fr_lena", targetName: "Lena", access: "write" },
      }),
    });
    expect(granted.body.ok).toBe(true);
    // 1:1 friend grant keeps visibility "private" so project/group docs never leak to ungranted members
    expect(granted.body.data.doc.visibility).toBe("private");
    expect(granted.body.data.doc.grants.some((g) => g.targetKind === "friend" && g.targetId === "fr_lena" && g.access === "write")).toBe(true);

    // Lena can now edit the granted document
    const succeeded = {
      status: 200,
      body: invokeRegisteredTool(srv.store, {
        tool: "doc_edit",
        botId: "bot_iris",
        callerUserId: "fr_lena",
        threadId: "thr_grp_3pace_dev",
        args: { docId, append: "Lena 授权后补充内容" },
      }) as unknown as { ok: boolean; data: { doc: DocItem } },
    };
    expect(succeeded.body.ok).toBe(true);
    expect(succeeded.body.data.doc.content).toContain("Lena 授权后补充内容");
  });

  it("supports hiding/unhiding chats, skill sharing, mounted folder scanning, and secret-redacted export", async () => {
    // Hide 3pace dev group thread
    await api("/api/threads/thr_grp_3pace_dev", { method: "PATCH", body: JSON.stringify({ hidden: true }) });
    let snap = (await api<AppBootstrapSnapshot>("/api/bootstrap")).body;
    expect(snap.threads.find((t) => t.id === "thr_grp_3pace_dev")?.hidden).toBe(true);

    // Sharing a skill into hidden thr_grp_archive un-hides it and posts skill_share message
    const shareRes = await api<{ ok: boolean; message: { kind: string } }>("/api/skills/sk_swiss_slide/share", {
      method: "POST",
      body: JSON.stringify({ threadId: "thr_grp_archive" }),
    });
    expect(shareRes.body.ok).toBe(true);
    expect(shareRes.body.message.kind).toBe("skill_share");

    snap = (await api<AppBootstrapSnapshot>("/api/bootstrap")).body;
    expect(snap.threads.find((t) => t.id === "thr_grp_archive")?.hidden).toBe(false);

    // Mount a temporary workspace folder and verify node_modules / .git are ignored
    const repoDir = path.join(tmpDir, "mini-repo");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, "node_modules/pkg"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, ".git"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "src/hello.ts"), "export const x = 1;\n");
    fs.writeFileSync(path.join(repoDir, "node_modules/pkg/index.js"), "module.exports = {};\n");
    fs.writeFileSync(path.join(repoDir, ".git/HEAD"), "ref: refs/heads/main\n");

    const mounted = await api<{ folder: { id: string } }>("/api/folders", {
      method: "POST",
      body: JSON.stringify({ name: "mini-repo", rootPath: repoDir }),
    });
    const treeRes = await api<{ tree: LocalFileNode[] }>(`/api/folders/${mounted.body.folder.id}/tree`);
    expect(treeRes.body.tree.map((n) => n.name)).toEqual(["src"]);
    await api(`/api/folders/${mounted.body.folder.id}/file`, { method: "PUT", body: JSON.stringify({ path: "src/hello.ts", content: "export const x = 42;\n" }) });
    const fileRead = await api<{ content: string }>(`/api/folders/${mounted.body.folder.id}/file?path=src/hello.ts`);
    expect(fileRead.body.content).toBe("export const x = 42;\n");

    const execRes = await api<{ ok: boolean; output: string }>("/api/processes/exec", { method: "POST", body: JSON.stringify({ command: "node -v" }) });
    expect(execRes.body.ok).toBe(true);
    expect(execRes.body.output).toContain("v24");

    // Verify SQLite WAL persistence across restart
    await srv.close();
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
    const rebootSnap = (await api<AppBootstrapSnapshot>("/api/bootstrap")).body;
    expect(rebootSnap.mountedFolders.some((f) => f.name === "mini-repo")).toBe(true);

    // Selective export with secrets redacted
    const exp = await api<{ ok: boolean; redactedCount: number; bundle: Record<string, unknown> }>("/api/export", {
      method: "POST",
      body: JSON.stringify({
        includeBots: true,
        includeMcpServers: true,
        includeProjects: false,
        extraSecrets: { customApiToken: "sk-super-secret-token-999999" },
      }),
    });
    expect(exp.body.ok).toBe(true);
    expect(exp.body.redactedCount).toBeGreaterThan(0);
    expect(exp.body.bundle.projects).toBeUndefined();
    const serialized = JSON.stringify(exp.body.bundle);
    expect(serialized).not.toContain("sk-ledger-secret-4410");
    expect(serialized).not.toContain("sk-bridge-live-8829");
    expect(serialized).not.toContain("sk-simon-private-vault-9012");
    expect(serialized).not.toContain("sk-super-secret-token-999999");
    expect(serialized).toContain("[REDACTED]");
  });
});
