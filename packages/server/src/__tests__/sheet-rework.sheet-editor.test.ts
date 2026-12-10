import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import type { Bot, DocItem, FileContextCapsule, ReviewDiffItem, SheetTab } from "@3pace/shared";
import { toLegacyCapsule } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildDynamicTurnContext } from "../ai/runner.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { MCP_SESSION_HEADER, issueMcpSessionToken } from "../runtime/mcp-session.ts";
import { normalizeIncomingContextCapsule } from "../tool-doc-ops.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Track 2 · Astra rework (server):
 *  #1 every read_doc of a sheet (not only range reads) and every XLSX import is authorised for the server-derived
 *     caller (ActionCard, never a silent refusal); body-claimed identities are ignored;
 *  #2 XLSX artifacts are published under a unique stored name, exclusively and root-bound, with their source doc
 *     recorded, and every download re-checks the source sheet; direct downloads never touch the disk;
 *  #3 a real bot turn sees the server-recomputed selection of the SELECTED sheet, and sheet_apply_ops is listed and
 *     forwarded by the collab MCP server, writing back against the base version as a per-cell review.
 */
const SECRET = "机密-毛利率-73%";
let dataDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-sheet-rework-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
});
afterEach(async () => {
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const tab = (id: string, title: string, grid: string[][]): SheetTab => ({ id, title, frozenRows: 1, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))) });
const SHEETS = (): SheetTab[] => [
  tab("sh_cover", "封面", [["说明"], ["首页内容-不应出现"]]),
  tab("sh_data", "数据", [["地区", "金额"], ["华东", "100"], ["华南", SECRET], ["西北", "300"]]),
];

function addBot(id: string, read = true, write = true): Bot {
  return srv.store.mutate("bot", (snap) => {
    const b = {
      id, name: id, ownerId: snap.me.id, dmThreadId: `th_${id}`, busy: false, skillIds: [], createdAt: Date.now(),
      callPolicy: { allowedCallers: ["*"], allowChatAndRead: read, allowDocAndSheetWrite: write, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
    } as unknown as Bot;
    snap.bots.push(b);
    snap.threads.push({ id: b.dmThreadId, kind: "bot_dm", targetId: id, title: id, pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "", lastMessageAt: Date.now() } as never);
    snap.messagesByThread[b.dmThreadId] = [];
    return structuredClone(b);
  });
}
const botHeaders = (bot: Bot) => ({ [MCP_SESSION_HEADER]: issueMcpSessionToken(bot.id, bot.dmThreadId) });

function sheetDoc(owner: "me" | "friend" = "me", grant?: "read" | "write"): DocItem {
  const doc = handleAssetAndStudioMutations(srv.store).createDoc({ title: "经营表", kind: "sheet", sheets: SHEETS() }).doc;
  if (owner === "friend" || grant) {
    srv.store.mutate("acl", (snap) => {
      const d = snap.docs.find((x) => x.id === doc.id)!;
      if (owner === "friend") {
        d.ownerId = "u_friend";
        d.grants = [];
      }
      if (grant) d.grants = [{ targetKind: "friend", targetId: "u_reader", access: grant } as never];
    });
  }
  return srv.store.getSnapshotReadOnly().docs.find((d) => d.id === doc.id)!;
}
const headOf = (id: string) => srv.store.vault?.getHead(id)?.versionId ?? null;
const post = (p: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${srv.baseUrl}${p}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("#1 read_doc on sheets is authorised for the server-derived caller", () => {
  it("a caller without read access gets an approval card and none of the cells", () => {
    const bot = addBot("bot_reader");
    const doc = sheetDoc("friend");
    for (const args of [{ docId: doc.id }, { docId: doc.id, sheetTab: "数据" }, { docId: doc.id, range: "数据!A1:B4" }]) {
      const res = invokeRegisteredTool(srv.store, { tool: "read_doc", botId: bot.id, callerUserId: "u_stranger", args });
      expect(res.ok, JSON.stringify(args)).toBe(false);
      expect(res.actionCard).toBeTruthy();
      expect(JSON.stringify(res)).not.toContain(SECRET);
    }
  });

  it("a bot whose call policy forbids reading is refused even for the owner; a granted reader may read", () => {
    const noRead = addBot("bot_noread", false, false);
    const doc = sheetDoc("me", "read");
    const denied = invokeRegisteredTool(srv.store, { tool: "read_doc", botId: noRead.id, args: { docId: doc.id, sheetTab: "数据" } });
    expect(denied.ok).toBe(false);
    expect(JSON.stringify(denied)).not.toContain(SECRET);
    const reader = addBot("bot_ok");
    const ok = invokeRegisteredTool(srv.store, { tool: "read_doc", botId: reader.id, callerUserId: "u_reader", args: { docId: doc.id, sheetTab: "数据" } });
    expect(ok.ok).toBe(true);
    expect(JSON.stringify(ok)).toContain(SECRET);
    expect((ok.data as { doc: { headVersionId?: string | null } }).doc.headVersionId).toBe(headOf(doc.id));
  });
});

describe("#1 XLSX import is authorised for the request identity", () => {
  async function xlsx(): Promise<string> {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("表1").addRow(["a", 1]);
    return Buffer.from(await wb.xlsx.writeBuffer()).toString("base64");
  }
  const docCount = () => srv.store.getSnapshotReadOnly().docs.length;

  it("a bot session without sheet-write permission gets a card and creates nothing; a forged body identity is ignored", async () => {
    const bot = addBot("bot_import_ro", true, false);
    const before = docCount();
    const r = await post("/api/docs/import-xlsx", { filename: "x.xlsx", base64: await xlsx(), actorUserId: srv.store.getSnapshotReadOnly().me.id, senderUserId: "me", botId: null }, botHeaders(bot));
    const body = (await r.json()) as Record<string, unknown>;
    expect(body.ok).toBe(false);
    expect(body.actionCard).toBeTruthy();
    expect(docCount()).toBe(before);
  });

  it("importing into a project runs its content policy (card) and refuses unknown projects", async () => {
    srv.store.mutate("proj", (snap) => {
      snap.projects.push({
        id: "prj_locked", name: "锁定项目", memberFriendIds: [], createdAt: Date.now(),
        contentPolicy: { allowMemberDocEdit: false, allowMemberSheetWrite: false, allowMemberMiniAppWrite: false, allowMemberExport: true, allowExternalShare: true },
      } as never);
      snap.projects.push({
        id: "prj_open", name: "开放项目", memberFriendIds: [], createdAt: Date.now(),
        contentPolicy: { allowMemberDocEdit: true, allowMemberSheetWrite: true, allowMemberMiniAppWrite: true, allowMemberExport: true, allowExternalShare: true },
      } as never);
    });
    const before = docCount();
    const locked = await post("/api/docs/import-xlsx", { filename: "x.xlsx", base64: await xlsx(), projectId: "prj_locked" });
    const lockedBody = (await locked.json()) as Record<string, unknown>;
    expect(lockedBody.ok).toBe(false);
    expect(JSON.stringify(lockedBody)).toContain("PROJECT_CONTENT_POLICY");
    expect(lockedBody.actionCard).toBeTruthy();
    const unknown = await post("/api/docs/import-xlsx", { filename: "x.xlsx", base64: await xlsx(), projectId: "prj_missing" });
    expect(unknown.status).toBe(404);
    expect(docCount()).toBe(before);
    const ok = await post("/api/docs/import-xlsx", { filename: "x.xlsx", base64: await xlsx(), projectId: "prj_open" });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { doc: DocItem }).doc.projectId).toBe("prj_open");
  });
});

describe("#2 XLSX artifacts: unique, exclusive, source-bound", () => {
  const registry = (): Record<string, { docId?: string }> => {
    const f = path.join(dataDir, "export-artifacts.json");
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {};
  };
  const attFiles = () => (fs.existsSync(path.join(dataDir, "attachments")) ? fs.readdirSync(path.join(dataDir, "attachments")).sort() : []);

  it("same filename twice → two artifacts, both recorded against the source; downloads re-check the source sheet", async () => {
    const doc = sheetDoc();
    const a = (await (await post(`/api/docs/${doc.id}/export-xlsx`, { filename: "报表" })).json()) as { ok: boolean; url: string; filename: string };
    const b = (await (await post(`/api/docs/${doc.id}/export-xlsx`, { filename: "报表" })).json()) as { ok: boolean; url: string };
    expect(a.ok && b.ok).toBe(true);
    expect(a.url).not.toBe(b.url);
    expect(decodeURIComponent(a.url)).toMatch(/^\/api\/attachments\/att_[0-9a-f]+\/报表\.xlsx$/);
    const reg = registry();
    const recorded = Object.entries(reg).filter(([, v]) => v.docId === doc.id).map(([k]) => k);
    expect(recorded).toHaveLength(2);
    for (const name of recorded) expect(attFiles()).toContain(name);
    const owner = await fetch(`${srv.baseUrl}${a.url}`);
    expect(owner.status).toBe(200);
    expect(Buffer.from(await owner.arrayBuffer()).subarray(0, 2).toString("latin1")).toBe("PK");
    const blind = addBot("bot_blind", false, false);
    const refused = await fetch(`${srv.baseUrl}${a.url}`, { headers: botHeaders(blind) });
    expect(refused.status).toBe(403);
  });

  it("?download=1 streams from memory and writes nothing", async () => {
    const doc = sheetDoc();
    const before = attFiles();
    const r = await fetch(`${srv.baseUrl}/api/docs/${doc.id}/export-xlsx?download=1`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(r.status).toBe(200);
    expect(Buffer.from(await r.arrayBuffer()).subarray(0, 2).toString("latin1")).toBe("PK");
    expect(attFiles()).toEqual(before);
    expect(Object.keys(registry())).toHaveLength(0);
  });

  it("an attachments dir redirected by a symlink is never written through", async () => {
    const doc = sheetDoc();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "tp-sheet-outside-"));
    try {
      fs.rmSync(path.join(dataDir, "attachments"), { recursive: true, force: true });
      fs.symlinkSync(outside, path.join(dataDir, "attachments"));
      const r = await post(`/api/docs/${doc.id}/export-xlsx`, { filename: "逃逸" });
      const body = (await r.json()) as Record<string, unknown>;
      expect(body.ok).toBe(false);
      expect(fs.readdirSync(outside)).toEqual([]);
      expect(Object.keys(registry())).toHaveLength(0);
    } finally {
      fs.rmSync(path.join(dataDir, "attachments"), { force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("#3 production bot chain: selected sheet → turn context → MCP sheet_apply_ops → per-cell review", () => {
  const capsuleFor = (doc: DocItem, me: string): FileContextCapsule => {
    const raw = toLegacyCapsule({
      v: 1, editorKind: "sheet", targetId: doc.id, source: "doc", title: doc.title, baseVersionId: "ver_client",
      anchor: { kind: "cells", sheetId: "sh_data", range: "A1:B4" }, excerpt: "CLIENT-FORGED-EXCERPT", label: "forged",
    });
    return normalizeIncomingContextCapsule(raw, [me], {
      getDoc: (id) => srv.store.getSnapshotReadOnly().docs.find((d) => d.id === id),
      headOf,
      canRead: () => true,
    })!;
  };

  it("the turn context carries the server summary of the selected (second) sheet and the write-back contract", () => {
    const bot = addBot("bot_turn");
    const doc = sheetDoc();
    const me = srv.store.getSnapshotReadOnly().me.id;
    const ctx = buildDynamicTurnContext(srv.store.getSnapshot(), bot.dmThreadId, bot, false, capsuleFor(doc, me), { includeHistory: false, requesterUserId: me });
    expect(ctx).toContain(SECRET); // row 3 of 数据
    expect(ctx).toContain("数据");
    expect(ctx).toContain("sheet_apply_ops");
    expect(ctx).toContain(`docId="${doc.id}"`);
    expect(ctx).toContain(`baseVersionId=${JSON.stringify(headOf(doc.id))}`);
    expect(ctx).not.toContain("首页内容-不应出现");
    expect(ctx).not.toContain("CLIENT-FORGED-EXCERPT");
  });

  it("an unauthorised capsule contributes nothing", () => {
    const bot = addBot("bot_turn2");
    const doc = sheetDoc("friend");
    const cap = { ...capsuleFor(doc, "u_stranger"), authorizedReaders: ["u_stranger"] } as FileContextCapsule;
    const ctx = buildDynamicTurnContext(srv.store.getSnapshot(), bot.dmThreadId, bot, false, cap, { includeHistory: false, requesterUserId: "u_stranger" });
    expect(ctx).not.toContain(SECRET);
    expect(ctx).not.toContain("sheet_apply_ops");
  });

  type RpcResult = { result?: { tools?: Array<{ name: string; inputSchema: Record<string, unknown> }>; content?: Array<{ text: string }>; isError?: boolean } };
  async function mcp(bot: Bot, requests: Array<{ method: string; params?: unknown }>): Promise<RpcResult[]> {
    const scriptPath = path.resolve(import.meta.dirname, "../ai/collab-mcp-server.mjs");
    const env: Record<string, string | undefined> = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith("THREEPACE_")) delete env[k];
    const child = spawn(process.execPath, [scriptPath], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...env, THREEPACE_SERVER_URL: srv.baseUrl, THREEPACE_BOT_ID: bot.id, THREEPACE_THREAD_ID: bot.dmThreadId, THREEPACE_MCP_SESSION_TOKEN: issueMcpSessionToken(bot.id, bot.dmThreadId) },
    });
    const out = new Map<number, RpcResult>();
    let buf = "";
    child.stdout.on("data", (c: Buffer) => {
      buf += c.toString("utf8");
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) {
          const msg = JSON.parse(line) as RpcResult & { id: number };
          out.set(msg.id, msg);
        }
      }
    });
    try {
      for (let i = 0; i < requests.length; i++) {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: i + 1, ...requests[i] })}\n`);
        for (let t = 0; t < 500 && !out.has(i + 1); t++) await new Promise((r) => setTimeout(r, 20));
      }
    } finally {
      child.kill();
    }
    return requests.map((_, i) => out.get(i + 1)!);
  }

  it("sheet_apply_ops is listed and forwarded; the write lands on the selected sheet as a pending per-cell review", async () => {
    const bot = addBot("bot_mcp_sheet");
    const doc = sheetDoc();
    const [, list, call] = await mcp(bot, [
      { method: "initialize", params: {} },
      { method: "tools/list" },
      {
        method: "tools/call",
        params: { name: "sheet_apply_ops", arguments: { docId: doc.id, baseVersionId: headOf(doc.id), summary: "补合计", ops: [{ op: "set_cells", sheet: { id: "sh_data" }, range: "A5:B5", values: [["合计", "=SUM(B2:B4)"]] }] } },
      },
    ]);
    const tool = list!.result!.tools!.find((t) => t.name === "sheet_apply_ops");
    expect(tool).toBeTruthy();
    expect((tool!.inputSchema as { required: string[] }).required).toEqual(expect.arrayContaining(["docId", "baseVersionId", "ops"]));
    expect(call!.result?.isError, call!.result?.content?.[0]?.text).toBeFalsy();
    const payload = JSON.parse(call!.result!.content![0]!.text) as { ok: boolean; data: { reviewDiff: ReviewDiffItem } };
    expect(payload.ok).toBe(true);
    const live = srv.store.getSnapshotReadOnly().docs.find((d) => d.id === doc.id)!;
    expect(live.sheets![1]!.rows[4]!.map((c) => c.raw)).toEqual(["合计", "=SUM(B2:B4)"]);
    expect(live.sheets![0]!.rows).toHaveLength(2);
    const review = srv.store.getSnapshotReadOnly().reviewDiffs.find((r) => r.id === payload.data.reviewDiff.id)!;
    expect(review).toMatchObject({ docId: doc.id, status: "pending", botId: bot.id });
    expect(review.hunks!.every((h) => h.anchor.kind === "cells" && (h.anchor as { sheetId: string }).sheetId === "sh_data")).toBe(true);
    // a stale base is an MCP error and writes nothing
    const [, , stale] = await mcp(bot, [
      { method: "initialize", params: {} },
      { method: "tools/list" },
      { method: "tools/call", params: { name: "sheet_apply_ops", arguments: { docId: doc.id, baseVersionId: "ver_gone", ops: [{ op: "set_cells", sheet: { id: "sh_data" }, range: "A6", values: [["x"]] }] } } },
    ]);
    expect(stale!.result?.isError).toBe(true);
    expect(JSON.parse(stale!.result!.content![0]!.text)).toMatchObject({ code: "DIFF_STALE" });
  });
});
