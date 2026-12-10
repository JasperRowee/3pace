import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toLegacyCapsule, type Bot, type EditorSelectionCapsule } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { postThreadMessage } from "../chat-engine.ts";
import { ThreePaceStore } from "../db.ts";

/**
 * Astra round 2 · #4 (server): the structured EditorSelectionCapsule of a PDF question (page range, base version,
 * excerpt) or a template fill-in request must reach the bot's execution chain — not just be stored on the message.
 * It is re-validated at intake, bound to the legacy chip's target, stamped with the server-side head and rendered
 * into the bot turn's dynamic context (page-cited answer contract / JSON fill-in contract).
 */
const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];
beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const ANNOTATIONS = JSON.stringify({ v: 1, kind: "pdf-annotations", items: [] });

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-pdf-ai-ctx-"));
  tempDirs.push(dir);
  const store = new ThreePaceStore(dir);
  stores.push(store);
  const bot = {
    id: "bot_pdf", name: "阅读 Bot", ownerId: "", dmThreadId: "th_dm_bot_pdf", busy: false, skillIds: [],
    callPolicy: { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
    createdAt: Date.now(),
  } as unknown as Bot;
  store.mutate("seed", (snap) => {
    snap.bots.push({ ...bot, ownerId: snap.me.id });
    snap.threads.push({ id: bot.dmThreadId, kind: "bot_dm", title: bot.name, botId: bot.id, createdAt: Date.now(), updatedAt: Date.now() } as never);
    snap.messagesByThread[bot.dmThreadId] = [];
    const now = Date.now();
    snap.docs.unshift(
      { id: "doc_pdf", kind: "pdf", title: "采购合同", ownerId: snap.me.id, content: ANNOTATIONS, createdAt: now, updatedAt: now, grants: [], visibility: "private" } as never,
      {
        id: "doc_tpl", kind: "pdf_template", title: "报价单模板", ownerId: snap.me.id, content: "{}", createdAt: now, updatedAt: now, grants: [], visibility: "private",
      } as never,
    );
  });
  return { store, bot };
}

const pdfCapsule = (extra: Partial<EditorSelectionCapsule> = {}): EditorSelectionCapsule => ({
  v: 1, editorKind: "file", targetId: "doc_pdf", source: "doc", title: "采购合同", baseVersionId: null,
  anchor: { kind: "file", relativePath: "contract.pdf#page=2-3", lineStart: 2, lineEnd: 3 },
  excerpt: "[P2]\n第二条 付款方式：分三期支付。\n[P3]\n第三条 违约责任。", label: "P2–3", ...extra,
});
const tplCapsule = (): EditorSelectionCapsule => ({
  v: 1, editorKind: "pdf_template", targetId: "doc_tpl", source: "doc", title: "报价单模板", baseVersionId: null,
  anchor: { kind: "file", relativePath: "报价单模板#fields" },
  excerpt: "客户名称\n金额\n日期", label: "3 个字段",
});

async function runTurn(store: ThreePaceStore, bot: Bot, body: Record<string, unknown>) {
  let dynamicContext = "";
  let userPrompt = "";
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("turn timeout")), 8000);
    postThreadMessage(store, bot.dmThreadId, { text: "这两页讲了什么？", ...body } as never, {
      customRunner: async (ctx) => {
        dynamicContext = ctx.dynamicContext ?? "";
        userPrompt = ctx.userPrompt;
        clearTimeout(timer);
        resolve();
        return "ok";
      },
    });
  });
  return { dynamicContext, userPrompt };
}

describe("PDF selection capsule reaches the bot execution chain", () => {
  it("renders page range, docId, verified head, excerpt and the [P页码] citation contract — not the annotation JSON", async () => {
    const { store, bot } = setup();
    const cap = pdfCapsule({ baseVersionId: store.vault?.getHead("doc_pdf")?.versionId ?? null });
    const { dynamicContext } = await runTurn(store, bot, { contextCapsule: toLegacyCapsule(cap), contextCapsules: [cap] });
    expect(dynamicContext).toContain("[PDF 选区");
    expect(dynamicContext).toContain("P2–3");
    expect(dynamicContext).toContain('docId="doc_pdf"');
    expect(dynamicContext).toContain("第二条 付款方式");
    expect(dynamicContext).toContain("[P页码]");
    expect(dynamicContext).not.toContain("pdf-annotations");
    const userMsg = store.getSnapshot().messagesByThread[bot.dmThreadId]!.find((m) => m.role === "user")!;
    expect(userMsg.contextCapsule?.editor).toMatchObject({ targetId: "doc_pdf", anchor: { lineStart: 2, lineEnd: 3 } });
  });

  it("a capsule whose base version differs from the server head is flagged", async () => {
    const { store, bot } = setup();
    const cap = pdfCapsule({ baseVersionId: "ver_stale_123" });
    const { dynamicContext } = await runTurn(store, bot, { contextCapsule: toLegacyCapsule(cap), contextCapsules: [cap] });
    expect(dynamicContext).toMatch(/已变化/);
    expect(dynamicContext).toContain("ver_stale_123");
  });

  it("ignores a structured capsule for another target and any client-supplied server head", async () => {
    const { store, bot } = setup();
    const forged = pdfCapsule({ targetId: "doc_secret_other" });
    // Track 1's toLegacyCapsule also carries the matching structured capsule; drop it so only the forged one is offered
    const { editor: _ownEditor, ...legacyBase } = toLegacyCapsule(pdfCapsule());
    const legacy = { ...legacyBase, serverHeadVersionId: "forged_head" };
    const { dynamicContext } = await runTurn(store, bot, { contextCapsule: legacy, contextCapsules: [forged] });
    expect(dynamicContext).not.toContain("doc_secret_other");
    expect(dynamicContext).not.toContain("forged_head");
    const userMsg = store.getSnapshot().messagesByThread[bot.dmThreadId]!.find((m) => m.role === "user")!;
    expect(userMsg.contextCapsule?.editor).toBeUndefined();
    expect((userMsg.contextCapsule as { serverHeadVersionId?: unknown }).serverHeadVersionId ?? null).not.toBe("forged_head");
  });

  it("a pdf_template fill-in capsule gives the bot the field list and the JSON-array reply contract", async () => {
    const { store, bot } = setup();
    const cap = tplCapsule();
    const { dynamicContext } = await runTurn(store, bot, { text: "给 ACME 和 Globex 各出一份报价", contextCapsule: toLegacyCapsule(cap), contextCapsules: [cap] });
    expect(dynamicContext).toContain("[PDF 模板 · 对话填数]");
    expect(dynamicContext).toContain("报价单模板");
    for (const f of ["客户名称", "金额", "日期"]) expect(dynamicContext).toContain(f);
    expect(dynamicContext).toContain("```json");
  });
});
