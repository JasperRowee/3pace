import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sanitizeEditorCapsule, toLegacyCapsule, type Bot, type EditorSelectionCapsule } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { postThreadMessage } from "../chat-engine.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { docBlocksWithIds } from "../tool-doc-ops.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Astra round 3 · #1: the structured EditorSelectionCapsule (doc id, base version, block ids, excerpt) travels to
 * the server inside `contextCapsule.editor`, is sanitised there, stamped with the server-side head and rendered
 * into the bot's turn context. The visible prompt no longer has to carry ids / versions.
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

const CONTENT = "# 标题\n\n第一段。\n\n第二段。\n";

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-doc-capsule-"));
  tempDirs.push(dir);
  const store = new ThreePaceStore(dir);
  stores.push(store);
  const bot = {
    id: "bot_cap", name: "文档 Bot", ownerId: "", dmThreadId: "th_dm_bot_cap", busy: false, skillIds: [],
    callPolicy: { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
    createdAt: Date.now(),
  } as unknown as Bot;
  store.mutate("seed", (snap) => {
    snap.bots.push({ ...bot, ownerId: snap.me.id });
    snap.threads.push({ id: bot.dmThreadId, kind: "bot_dm", title: bot.name, botId: bot.id, createdAt: Date.now(), updatedAt: Date.now() } as never);
    snap.messagesByThread[bot.dmThreadId] = [];
  });
  const doc = handleAssetAndStudioMutations(store).createDoc({ title: "方案", kind: "doc", content: CONTENT }).doc;
  return { store, doc, bot };
}

function capsuleFor(docId: string, baseVersionId: string | null, blockIds: string[], extra: Partial<EditorSelectionCapsule> = {}): EditorSelectionCapsule {
  return {
    v: 1, editorKind: "doc", targetId: docId, source: "doc", title: "方案", baseVersionId,
    anchor: { kind: "text", from: 6, to: 10, lineStart: 3, lineEnd: 3 }, excerpt: "第一段。", label: "L3", blockIds, ...extra,
  };
}

async function runTurn(store: ThreePaceStore, bot: Bot, cap: EditorSelectionCapsule | Record<string, unknown>) {
  let dynamicContext = "";
  let userPrompt = "";
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("turn timeout")), 8000);
    postThreadMessage(
      store,
      bot.dmThreadId,
      { text: "请改写选中的段落", contextCapsule: { ...toLegacyCapsule(capsuleFor("x", null, [])), editor: cap as EditorSelectionCapsule, targetId: (cap as EditorSelectionCapsule).targetId } },
      {
        customRunner: async (ctx) => {
          dynamicContext = ctx.dynamicContext ?? "";
          userPrompt = ctx.userPrompt;
          clearTimeout(timer);
          resolve();
          return "ok";
        },
      },
    );
  });
  return { dynamicContext, userPrompt };
}

describe("structured doc selection capsule · shared contract", () => {
  it("toLegacyCapsule keeps the structured capsule (block ids + base version) for the server", () => {
    const legacy = toLegacyCapsule(capsuleFor("doc_1", "dv_1", ["blk_a1", "blk_b2"]));
    expect(legacy).toMatchObject({ targetKind: "doc", targetId: "doc_1", title: "方案" });
    expect(legacy.editor).toMatchObject({ targetId: "doc_1", baseVersionId: "dv_1", blockIds: ["blk_a1", "blk_b2"], excerpt: "第一段。" });
  });

  it("sanitizeEditorCapsule rejects malformed input and bounds every field", () => {
    expect(sanitizeEditorCapsule(null)).toBeNull();
    expect(sanitizeEditorCapsule({ v: 2 })).toBeNull();
    expect(sanitizeEditorCapsule({ ...capsuleFor("d", null, []), targetId: "" })).toBeNull();
    expect(sanitizeEditorCapsule({ ...capsuleFor("d", null, []), editorKind: "evil" })).toBeNull();
    const big = sanitizeEditorCapsule({
      ...capsuleFor("d", "v".repeat(500), Array.from({ length: 500 }, (_, i) => `blk_${i}`).concat(["bad id\n", 42 as unknown as string])),
      excerpt: "x".repeat(10_000),
      label: "L".repeat(1000),
      title: "t".repeat(1000),
    })!;
    expect(big.excerpt.length).toBe(4000);
    expect(big.label.length).toBeLessThanOrEqual(200);
    expect(big.title.length).toBeLessThanOrEqual(300);
    expect(big.baseVersionId).toBeNull();
    expect(big.blockIds!.length).toBe(200);
    expect(big.blockIds!.every((id) => /^blk_[A-Za-z0-9_-]+$/.test(id))).toBe(true);
    expect(Object.keys(sanitizeEditorCapsule({ ...capsuleFor("d", null, []), injected: "x" })!)).not.toContain("injected");
  });
});

describe("structured doc selection capsule · server execution chain", () => {
  it("the bot turn gets docId, the verified head version and the live block ids from the capsule, not from the prompt", async () => {
    const { store, doc, bot } = setup();
    const [, first] = docBlocksWithIds(CONTENT);
    const head = store.vault?.getHead(doc.id)?.versionId ?? null;
    const { dynamicContext, userPrompt } = await runTurn(store, bot, capsuleFor(doc.id, head, [first!.id]));
    expect(userPrompt).not.toContain(first!.id);
    expect(dynamicContext).toContain("doc_apply_ops");
    expect(dynamicContext).toContain(`docId="${doc.id}"`);
    expect(dynamicContext).toContain(`baseVersionId=${JSON.stringify(head)}`);
    expect(dynamicContext).toContain(first!.id);
    expect(dynamicContext).toContain("第一段。");
    // the stored message keeps the structured capsule
    const userMsg = store.getSnapshot().messagesByThread[bot.dmThreadId]!.find((m) => m.role === "user")!;
    expect(userMsg.contextCapsule?.editor).toMatchObject({ targetId: doc.id, blockIds: [first!.id] });
  });

  it("a capsule taken before the doc changed is flagged and the bot is pointed at the current head and blocks", async () => {
    const { store, doc, bot } = setup();
    const [, first, second] = docBlocksWithIds(CONTENT);
    const oldHead = store.vault?.getHead(doc.id)?.versionId ?? null;
    expect(
      invokeRegisteredTool(store, {
        tool: "doc_apply_ops", botId: bot.id,
        args: { docId: doc.id, baseVersionId: oldHead, ops: [{ op: "replace", blockId: second!.id, markdown: "第二段新。" }] },
      }).ok,
    ).toBe(true);
    const newHead = store.vault!.getHead(doc.id)!.versionId;
    const { dynamicContext } = await runTurn(store, bot, capsuleFor(doc.id, oldHead ?? "dv_gone", [first!.id, second!.id]));
    expect(dynamicContext).toContain(`baseVersionId=${JSON.stringify(newHead)}`);
    expect(dynamicContext).toMatch(/已变化|已被修改/);
    expect(dynamicContext).toContain(first!.id);
    expect(dynamicContext).not.toContain(`"${second!.id}"`);
  });

  it("a capsule for a doc the sender cannot see or that does not exist adds nothing", async () => {
    const a = setup();
    const { dynamicContext } = await runTurn(a.store, a.bot, capsuleFor("doc_missing", null, ["blk_x"]));
    expect(dynamicContext).not.toContain("doc_missing");
    const b = setup();
    const forged = await runTurn(b.store, b.bot, { ...capsuleFor(b.doc.id, null, []), v: 9 });
    expect(forged.dynamicContext).not.toContain("doc_apply_ops 写回");
  });
});
