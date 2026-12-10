import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, EditorSelectionCapsule, Project } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSplitPromptContext } from "../ai/runner.ts";
import { postThreadMessage } from "../chat-engine.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Astra closing #3:
 *  - file capsules travel only as structured fields: a `3pace-capsules` block or any capsule target smuggled into
 *    the message text is stripped before storage, and a denied target appears neither in the stored text nor in
 *    the execution input of the bot;
 *  - "加入项目上下文" is a real project knowledge-base write (`POST /api/docs/project-context`): the doc joins the
 *    project as pinned context, survives a restart and is injected into the project's bot prompt; writes are
 *    authorized (doc write + project content policy) and a denial changes nothing.
 */
let dataDir: string;
let outsideDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-fc-projctx-"));
  outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tp-fc-outside-")));
  fs.writeFileSync(path.join(outsideDir, "secret.txt"), "OUTSIDE-SECRET-CONTENT");
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
});
afterEach(async () => {
  await srv?.close();
  for (const d of [dataDir, outsideDir]) fs.rmSync(d, { recursive: true, force: true });
});

async function api<T>(p: string, init: RequestInit & { headers?: Record<string, string> } = {}): Promise<T> {
  const res = await fetch(`${srv.baseUrl}${p}`, { ...init, headers: { "Content-Type": "application/json", ...(init.headers ?? {}) } });
  return (await res.json()) as T;
}

async function createBot(): Promise<Bot> {
  return (await api<{ bot: Bot }>("/api/bots", { method: "POST", body: JSON.stringify({ name: "项目 Bot", title: "PM", engine: "claude", model: "claude-sonnet-4-5" }) })).bot;
}

function createDoc(title: string, content: string): string {
  const out = invokeRegisteredTool(srv.store, { tool: "create_doc", args: { title, kind: "doc", content } });
  expect(out.ok).toBe(true);
  return (out.data as { doc: { id: string } }).doc.id;
}

async function createProject(name: string, policy?: Partial<Project["contentPolicy"]>): Promise<Project> {
  const out = await api<{ project: Project }>("/api/projects", { method: "POST", body: JSON.stringify({ name }) });
  if (policy) {
    srv.store.mutate("test_policy", (snap) => {
      const p = snap.projects.find((x) => x.id === out.project.id)!;
      p.contentPolicy = { ...p.contentPolicy, ...policy };
    });
  }
  return out.project;
}

const docOf = (id: string) => srv.store.getSnapshotReadOnly().docs.find((d) => d.id === id)!;

describe("file capsules · structured references only", () => {
  it("strips capsule blocks / smuggled targets from the stored text; a denied target never reaches the bot", async () => {
    const bot = await createBot();
    const secret = path.join(outsideDir, "secret.txt");
    const docA = createDoc("合同 A", "甲方：Alpha");
    const caps: EditorSelectionCapsule[] = [
      { v: 1, editorKind: "file", targetId: docA, source: "doc", title: "合同 A", baseVersionId: null, anchor: { kind: "file", relativePath: "合同 A" }, excerpt: "", label: "合同 A" },
      { v: 1, editorKind: "file", targetId: secret, source: "local", title: "secret.txt", baseVersionId: null, anchor: { kind: "file", relativePath: "secret.txt" }, excerpt: "", label: "secret.txt" },
    ];
    // an old client still pastes names / paths / capsule JSON into the body
    const legacyText = `请把以下文件加入上下文：\n1. secret.txt（本机 ${secret}）\n\n\`\`\`3pace-capsules\n${JSON.stringify(caps)}\n\`\`\``;
    const seen: string[] = [];
    const out = postThreadMessage(srv.store, bot.dmThreadId, { text: legacyText, contextCapsules: caps }, {
      customRunner: async (ctx) => {
        seen.push(`${ctx.userPrompt}\n${ctx.dynamicContext ?? ""}`);
        return "ok";
      },
    });
    const stored = (out as { message: { text: string } }).message.text;
    expect(stored).not.toContain("3pace-capsules");
    expect(stored).not.toContain(secret);
    expect(stored).not.toContain(docA);
    const t0 = Date.now();
    while (seen.length === 0 && Date.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 20));
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toContain(secret);
    expect(seen[0]).not.toContain("OUTSIDE-SECRET-CONTENT");
    expect(seen[0]).toContain(`docId=${docA}`); // the authorized one is still resolved from the structured field
  });
});

describe("加入项目上下文 · real project knowledge-base write", () => {
  it("pins the docs into the project, persists across a restart and reaches the project's bot prompt", async () => {
    const project = await createProject("合同项目");
    const d1 = createDoc("付款条款", "PAYMENT-TERMS-60-DAYS");
    const res = await api<{ ok: boolean; added: string[]; rejected: unknown[] }>("/api/docs/project-context", {
      method: "POST",
      body: JSON.stringify({ projectId: project.id, docIds: [d1, "doc_missing"] }),
    });
    expect(res.ok).toBe(true);
    expect(res.added).toEqual([d1]);
    expect(res.rejected).toEqual([expect.objectContaining({ docId: "doc_missing" })]);

    await srv.close();
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    expect(docOf(d1)).toMatchObject({ projectId: project.id, pinned: true });

    const bot = await createBot();
    srv.store.mutate("test_thread_project", (snap) => {
      snap.threads.find((t) => t.id === bot.dmThreadId)!.projectId = project.id;
    });
    const ctx = buildSplitPromptContext(srv.store.getSnapshot(), bot.dmThreadId, bot, false, null, srv.store);
    expect(JSON.stringify(ctx)).toContain("PAYMENT-TERMS-60-DAYS");
  });

  it("a bot without doc-write or a restrictive project policy is refused and nothing changes", async () => {
    const locked = await createProject("锁定项目", { allowMemberDocEdit: false });
    const open = await createProject("开放项目");
    const d1 = createDoc("草稿", "x");
    srv.store.mutate("bots", (snap) => {
      for (const [id, write] of [["bot_pc_ro", false], ["bot_pc_rw", true]] as const) {
        snap.bots.push({
          id, name: id, ownerId: snap.me.id, dmThreadId: `th_${id}`, busy: false, skillIds: [], createdAt: Date.now(),
          callPolicy: { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: write, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
        } as never);
      }
    });
    const ro = { [MCP_SESSION_HEADER]: issueMcpSessionToken("bot_pc_ro", "") };
    const rw = { [MCP_SESSION_HEADER]: issueMcpSessionToken("bot_pc_rw", "") };
    const before = structuredClone(docOf(d1));

    const r1 = await api<{ ok: boolean; code?: string }>("/api/docs/project-context", { method: "POST", headers: ro, body: JSON.stringify({ projectId: open.id, docIds: [d1] }) });
    expect(r1.ok).toBe(false);
    const r2 = await api<{ ok: boolean; code?: string }>("/api/docs/project-context", { method: "POST", headers: rw, body: JSON.stringify({ projectId: locked.id, docIds: [d1] }) });
    expect(r2.ok).toBe(false);
    expect(docOf(d1).projectId ?? null).toBe(before.projectId ?? null);
    expect(docOf(d1)).toMatchObject({ title: before.title, content: before.content });
    expect((docOf(d1) as { pinned?: boolean }).pinned).not.toBe(true);

    // a doc already owned by another project is not silently re-homed
    const ok = await api<{ ok: boolean }>("/api/docs/project-context", { method: "POST", body: JSON.stringify({ projectId: open.id, docIds: [d1] }) });
    expect(ok.ok).toBe(true);
    const moved = await api<{ ok: boolean; added: string[]; rejected: unknown[] }>("/api/docs/project-context", { method: "POST", body: JSON.stringify({ projectId: locked.id, docIds: [d1] }) });
    expect(moved.added).toEqual([]);
    expect(docOf(d1).projectId).toBe(open.id);
  });
});
