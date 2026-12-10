import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  applySlideOps,
  deckPlainText,
  emptyDeck,
  isSlideContent,
  legacyToDeck,
  parseDeck,
  serializeDeck,
  slideFrameOf,
  slideOfNode as slideOfNodeId,
  slideOrder,
  SLIDE_OP_NAMES,
  type SlideDeck,
  type SlideOp,
} from "@3pace/canvas-core";
import type { Bot, DocItem, ReviewDiffItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveUploadedAttachment } from "../attachments.ts";
import { SlideCheckpointUnavailableError, ThreePaceStore } from "../db.ts";
import { createRequestHandler } from "../routes.ts";
import { renderDocToPrintHtml } from "../runtime/pdf-export.ts";
import { recordAttachmentSource } from "../runtime/pdf-export-access.ts";
import { MCP_SESSION_HEADER, issueMcpSessionToken } from "../runtime/mcp-session.ts";
import { RemoteAccessManager } from "../runtime/remote-access.ts";
import { readZip } from "../runtime/xlsx-codec.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";
import { renderSlideSelectionForBot } from "../slide-doc-ops.ts";

/**
 * Track 6 · slide deck server contract (Astra 6.2 standards, all tracks):
 *  - generic PATCH: raw-body whitelist, kind immutable, owner / grants protected, strict canonical body
 *    (400 SLIDE_CONTENT_INVALID, zero writes), bots never write the official deck;
 *  - first legacy → deck write is checkpointed (`slide_migrate_v1`); `doc.slides` is server-derived;
 *  - `slide_apply_ops` makes pending proposals (stale → DIFF_STALE + headVersionId); doc_edit / doc_apply_ops /
 *    update_doc / slide_ops never write the deck directly;
 *  - ONE decision transaction: idempotent same-direction retries, 409 DIFF_STALE / VERSION_NOT_FOUND with the real
 *    head, batch limit (no truncation), DEPENDENCY_MISSING with zero writes;
 *  - read ACL on every generic path; share / transfer / delete; PPTX / PDF export ACL; collab MCP registration.
 */
const BOT_RW = "bot_sl_rw";
const BOT_RO = "bot_sl_ro";
const BOT_BLIND = "bot_sl_blind";
const LAN = { "x-test-remote-ip": "192.168.1.20" };
let tmpDir: string;
let store: ThreePaceStore;
let server: http.Server;
let baseUrl: string;
const saved = { seed: process.env.THREE_PACE_DEMO_SEED, test: process.env.THREE_PACE_TEST_MODE };

function botOf(id: string, name: string, read: boolean, write: boolean): Bot {
  return {
    id,
    name,
    ownerId: store.getSnapshot().me.id,
    dmThreadId: `th_dm_${id}`,
    busy: false,
    skillIds: [],
    callPolicy: { allowedCallers: ["*"], allowChatAndRead: read, allowDocAndSheetWrite: write, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
    createdAt: Date.now(),
  } as unknown as Bot;
}

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-slide-srv-"));
  store = new ThreePaceStore(tmpDir);
  store.mutate("seed_slide", (snap) => {
    snap.bots.push(botOf(BOT_RW, "幻灯片 Bot", true, true), botOf(BOT_RO, "只读 Bot", true, false), botOf(BOT_BLIND, "无权 Bot", false, false));
  });
  let port = 0;
  const remote = new RemoteAccessManager(tmpDir, () => port, { autoStart: false });
  const handler = createRequestHandler(store, () => port, undefined, remote);
  server = http.createServer((req, res) => {
    const spoof = req.headers["x-test-remote-ip"];
    delete (req.socket as unknown as { remoteAddress?: string }).remoteAddress;
    if (typeof spoof === "string") Object.defineProperty(req.socket, "remoteAddress", { value: spoof, configurable: true });
    void handler(req, res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const addr = server.address();
  port = typeof addr === "object" && addr ? addr.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});
afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  for (const [k, v] of [["THREE_PACE_DEMO_SEED", saved.seed], ["THREE_PACE_TEST_MODE", saved.test]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

async function call<T = Record<string, unknown>>(method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${baseUrl}${p}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const buf = Buffer.from(await res.arrayBuffer());
  let json: T = {} as T;
  try {
    json = JSON.parse(buf.toString("utf8")) as T;
  } catch {
    /* binary */
  }
  return { status: res.status, json, buf, type: res.headers.get("content-type") ?? "" };
}
const session = (botId: string) => ({ [MCP_SESSION_HEADER]: issueMcpSessionToken(botId, null) });
const docOf = (id: string) => store.getSnapshot().docs.find((d) => d.id === id)!;
const headOf = (id: string) => store.vault?.getHead(id)?.versionId ?? null;
const reviewOf = (id: string) => store.getSnapshot().reviewDiffs.find((r) => r.id === id)!;
const settle = () => new Promise((r) => setTimeout(r, 40));
const state = (id: string) => ({ title: docOf(id).title, content: docOf(id).content, slides: JSON.stringify(docOf(id).slides ?? null), head: headOf(id), owner: docOf(id).ownerId, grants: JSON.stringify(docOf(id).grants ?? []), kind: docOf(id).kind });

const gen = () => {
  let n = 0;
  return (p: "pg" | "nd") => `${p}_srv${(++n).toString(36)}`;
};
function deckWith(ops: SlideOp[], base: SlideDeck = emptyDeck()): SlideDeck {
  const r = applySlideOps(base, ops, { newId: gen() });
  if (!r.ok) throw new Error(r.reason);
  return r.deck;
}
const DECK = deckWith([{ op: "add_slide", id: "pg_two", layout: "title_content", title: "第二页", bullets: ["机密要点"], notes: "演讲备注" }]);
const DECK_TEXT = serializeDeck(DECK);

async function createDeck(content = DECK_TEXT): Promise<DocItem> {
  const r = await call<{ doc: DocItem }>("POST", "/api/docs", { title: "季度汇报", kind: "slide", content });
  await settle();
  return r.json.doc;
}
async function createLegacy(): Promise<DocItem> {
  const r = await call<{ doc: DocItem }>("POST", "/api/docs", {
    title: "旧版简报",
    kind: "slide",
    content: '<section class="tp-slide" data-id="a"><h1>封面</h1><p class="subtitle">副标题</p><ul><li>x</li></ul></section>',
    slides: [{ id: "a", title: "封面", subtitle: "副标题", bullets: ["x"], notes: "旧备注" }],
  });
  await settle();
  return r.json.doc;
}
function propose(docId: string, ops: SlideOp[], botId = BOT_RW): ReviewDiffItem {
  const res = invokeRegisteredTool(store, { tool: "slide_apply_ops", botId, args: { docId, baseVersionId: headOf(docId), ops } });
  if (!res.ok) throw new Error(`${res.code}: ${res.reason}`);
  return (res.data as { reviewDiff: ReviewDiffItem }).reviewDiff;
}

/* ------------------------------------------------------------------ */

describe("generic PATCH · raw-body whitelist, kind immutable, strict canonical body", () => {
  const forbidden: Array<[string, unknown, string]> = [
    ["docRev", 7, "SLIDE_PATCH_FIELD_FORBIDDEN"],
    ["boardBase", { el: 1 }, "SLIDE_PATCH_FIELD_FORBIDDEN"],
    ["boardTombstones", { el: 1 }, "SLIDE_PATCH_FIELD_FORBIDDEN"],
    ["slides", [{ id: "x", title: "伪造", bullets: [] }], "SLIDE_PATCH_FIELD_FORBIDDEN"],
    ["ownerId", "u_evil", "SLIDE_PATCH_FIELD_FORBIDDEN"],
    ["grants", [{ id: "g", targetKind: "friend", targetId: "u_evil", access: "admin" }], "SLIDE_PATCH_FIELD_FORBIDDEN"],
    ["visibility", "shared", "SLIDE_PATCH_FIELD_FORBIDDEN"],
    ["kind", "doc", "SLIDE_KIND_IMMUTABLE"],
  ];
  for (const [field, value, code] of forbidden) {
    it(`${field} + title → 400 ${code}; title / content / slides / head / owner / grants unchanged`, async () => {
      const doc = await createDeck();
      const before = state(doc.id);
      const r = await call("PATCH", `/api/docs/${doc.id}`, { title: "被偷改的标题", [field]: value });
      expect(r.status, JSON.stringify(r.json)).toBe(400);
      expect(r.json.code).toBe(code);
      expect(state(doc.id)).toEqual(before);
    });
  }

  const bad: Array<[string, (t: string) => string]> = [
    ["deep nesting (stack)", (t) => t.replace('"bg":"paper"}', `"bg":"paper","x":${"[".repeat(20000)}${"]".repeat(20000)}}`)],
    ["duplicate key", (t) => t.replace('"layout":"title_content"', '"layout":"title_content","layout":"blank"')],
    ["1e400 overflow", (t) => t.replace('"x":0,"y":0,"w":1920', '"x":1e400,"y":0,"w":1920')],
    ["precision-losing integer", (t) => t.replace('"x":0,"y":0,"w":1920', '"x":123456789012345678901,"y":0,"w":1920')],
    ["non-canonical key order (loader would rewrite)", (t) => t.replace('{"t":"slide","id":"pg_two","layout":"title_content"', '{"layout":"title_content","t":"slide","id":"pg_two"')],
    ["unknown slide field (loader would drop)", (t) => t.replace('"notes":"演讲备注"', '"notes":"演讲备注","script":"x"')],
    ["orphan element outside the artboard", (t) => t.replace('{"t":"end"}', '{"t":"node","id":"nd_loose","type":"rect","parentId":"pg_two","z":"z","name":"x","x":0,"y":0,"w":1,"h":1,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"radius":[0,0,0,0]}\n{"t":"end"}')],
    ["a design body", () => '{"v":1,"kind":"3pace-design","mode":"design","meta":{}}\n{"t":"end"}'],
    ["legacy HTML", () => "<section><h1>x</h1></section>"],
  ];
  for (const [name, mutate] of bad) {
    it(`content: ${name} → 400 SLIDE_CONTENT_INVALID, zero writes`, async () => {
      const doc = await createDeck();
      const before = state(doc.id);
      const r = await call("PATCH", `/api/docs/${doc.id}`, { content: mutate(DECK_TEXT), title: "新标题" });
      expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(400);
      expect(r.json.code).toBe("SLIDE_CONTENT_INVALID");
      expect(state(doc.id)).toEqual(before);
    });
  }

  it("unpaired caller → 401; a bot writing the deck → 400 SLIDE_PROPOSAL_REQUIRED; a read-only bot → approval card", async () => {
    const doc = await createDeck();
    const before = state(doc.id);
    const next = serializeDeck(deckWith([{ op: "set_slide_meta", id: "pg_two", notes: "改" }], DECK));
    expect((await call("PATCH", `/api/docs/${doc.id}`, { content: next }, LAN)).status).toBe(401);
    const bot = await call("PATCH", `/api/docs/${doc.id}`, { content: next }, session(BOT_RW));
    expect(bot.status).toBe(400);
    expect(bot.json.code).toBe("SLIDE_PROPOSAL_REQUIRED");
    const ro = await call<{ ok: boolean; actionCard?: unknown }>("PATCH", `/api/docs/${doc.id}`, { title: "x" }, session(BOT_RO));
    expect(ro.json.ok).toBe(false);
    expect(ro.json.actionCard).toBeTruthy();
    expect(state(doc.id)).toEqual(before);
  });

  it("another doc can never become a slide deck through PATCH", async () => {
    const r0 = await call<{ doc: DocItem }>("POST", "/api/docs", { title: "文档", kind: "doc", content: "hi" });
    const r = await call("PATCH", `/api/docs/${r0.json.doc.id}`, { kind: "slide", content: DECK_TEXT });
    expect(r.status).toBe(400);
    expect(r.json.code).toBe("SLIDE_KIND_IMMUTABLE");
    expect(docOf(r0.json.doc.id).kind).toBe("doc");
  });

  it("the owner saves a canonical deck: stored as sent, actor stamped by the server, doc.slides server-derived", async () => {
    const doc = await createDeck();
    const next = serializeDeck(deckWith([{ op: "set_slide_meta", id: "pg_two", notes: "新备注" }], DECK));
    const r = await call<{ ok: boolean }>("PATCH", `/api/docs/${doc.id}`, { content: next, actorUserId: "u_spoof", botId: "bot_spoof" });
    expect(r.status).toBe(200);
    expect(docOf(doc.id).content).toBe(next);
    expect(docOf(doc.id).slides?.find((s) => s.id === "two")).toMatchObject({ title: "第二页", bullets: ["机密要点"], notes: "新备注" });
    expect(headOf(doc.id)).not.toBe(null);
  });

  it("Markdown append is refused for decks", async () => {
    const doc = await createDeck();
    const r = await call("POST", `/api/docs/${doc.id}/append`, { heading: "x", content: "y" });
    expect(r.status).toBe(400);
    expect(r.json.code).toBe("SLIDE_APPEND_UNSUPPORTED");
    expect(docOf(doc.id).content).toBe(DECK_TEXT);
  });
});

describe("legacy migration · checkpoint before the first deck write, server-derived slides", () => {
  it("the original legacy body + slides are checkpointed (slide_migrate_v1) and restorable byte for byte", async () => {
    const doc = await createLegacy();
    const original = { content: docOf(doc.id).content, slides: structuredClone(docOf(doc.id).slides) };
    const legacyHead = headOf(doc.id);
    const deck = serializeDeck(parseDeck(serializeDeck(deckWith([{ op: "add_slide", id: "pg_new", title: "新页" }]))).deck);
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: deck });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(isSlideContent(docOf(doc.id).content)).toBe(true);
    const versions = store.vault!.listVersions(doc.id);
    const checkpoint = versions.find((v) => v.reason === "slide_migrate_v1" || v.id === legacyHead);
    expect(checkpoint).toBeTruthy();
    const body = store.vault!.getVersion(doc.id, checkpoint!.id)!.body as { content?: string; slides?: unknown };
    expect(body.content).toBe(original.content);
    expect(body.slides).toEqual(original.slides);
    // the first deck body is its own version (never coalesced into the legacy head)
    expect(headOf(doc.id)).not.toBe(checkpoint!.id);
  });

  const legacyPages = (n: number, notes = (i: number) => `备注 ${i}`) =>
    Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, title: `第 ${i + 1} 页`, subtitle: "", bullets: [`要点 ${i + 1}`], notes: notes(i + 1) }));
  async function legacyDoc(body: Record<string, unknown>): Promise<DocItem> {
    const r = await call<{ doc: DocItem }>("POST", "/api/docs", { title: "旧稿", kind: "slide", ...body });
    await settle();
    return r.json.doc;
  }

  it("200 legacy slides upgrade completely on the first save (checkpointed)", async () => {
    const doc = await legacyDoc({ content: "", slides: legacyPages(200) });
    const original = structuredClone(docOf(doc.id).slides);
    const migrated = legacyToDeck({ content: docOf(doc.id).content, slides: docOf(doc.id).slides });
    expect(migrated.losses).toEqual([]);
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: serializeDeck(migrated.deck) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(docOf(doc.id).slides).toHaveLength(200);
    const kept = store.vault!.listVersions(doc.id).map((v) => store.vault!.getVersion(doc.id, v.id)!.body as { slides?: unknown });
    expect(kept).toContainEqual(expect.objectContaining({ slides: original }));
  });

  for (const [name, body] of [
    ["201 slides", () => ({ content: "", slides: legacyPages(201) })],
    ["a 20,011-character speaker note", () => ({ content: "", slides: legacyPages(2, (i) => (i === 2 ? "备".repeat(20_011) : "")) })],
  ] as const) {
    it(`a legacy doc the deck cannot hold losslessly (${name}): every deck write → 409 SLIDE_MIGRATION_LOSSY, original kept`, async () => {
      const doc = await legacyDoc(body());
      const before = state(doc.id);
      const preview = legacyToDeck({ content: docOf(doc.id).content, slides: docOf(doc.id).slides });
      expect(preview.losses.length).toBeGreaterThan(0);
      const patch = await call("PATCH", `/api/docs/${doc.id}`, { content: serializeDeck(preview.deck) });
      expect(patch.status, JSON.stringify(patch.json)).toBe(409);
      expect(patch.json.code).toBe("SLIDE_MIGRATION_LOSSY");
      const tool = invokeRegisteredTool(store, { tool: "slide_apply_ops", botId: BOT_RW, args: { docId: doc.id, baseVersionId: headOf(doc.id), ops: [{ op: "set_deck", theme: "mono-dark" }] } });
      expect(tool).toMatchObject({ ok: false, code: "SLIDE_MIGRATION_LOSSY" });
      // the store boundary itself refuses any other writer (P2P / sync / internal)
      expect(() =>
        store.mutate("lossy_direct", (snap) => {
          snap.docs.find((d) => d.id === doc.id)!.content = serializeDeck(preview.deck);
        }),
      ).toThrow(/SLIDE_MIGRATION_LOSSY|无法无损/);
      expect(state(doc.id)).toEqual(before);
      expect(store.getSnapshot().reviewDiffs.some((r) => r.docId === doc.id)).toBe(false);
    });
  }

  it("legacy HTML with an inline data: PNG + alt (Astra round 3 probe): first save → 409 SLIDE_MIGRATION_LOSSY, original kept", async () => {
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const doc = await legacyDoc({ content: `<section class="tp-slide" data-id="a"><h1>封面</h1><img src="${png}" alt="季度营收图"><ul><li>x</li></ul></section>` });
    const before = state(doc.id);
    const preview = legacyToDeck({ content: docOf(doc.id).content, slides: docOf(doc.id).slides });
    expect(preview.losses.join()).toMatch(/图片/);
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: serializeDeck(preview.deck) });
    expect(r.status, JSON.stringify(r.json)).toBe(409);
    expect(r.json.code).toBe("SLIDE_MIGRATION_LOSSY");
    expect(state(doc.id)).toEqual(before);
    expect(docOf(doc.id).content).toContain(png);
  });

  it("legacy HTML with an attachment image + alt: the first save keeps an image node on that slide (asset → same attachment, alt kept)", async () => {
    const pngBytes = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c40000000049454e44ae426082", "hex");
    const att = saveUploadedAttachment(store, { name: "chart.png", mimeType: "image/png", dataBase64: pngBytes.toString("base64") }).attachment;
    const src = `/api/attachments/${att.id}/chart.png`;
    const doc = await legacyDoc({ content: `<section class="tp-slide" data-id="a"><h1>封面</h1><img src="${src}" alt="季度营收图" width="400" height="300"></section>` });
    recordAttachmentSource(store.dataDir, path.basename(att.localPath!), { docId: doc.id });
    const preview = legacyToDeck({ content: docOf(doc.id).content, slides: docOf(doc.id).slides });
    expect(preview.losses).toEqual([]);
    const r = await call("PATCH", `/api/docs/${doc.id}`, { content: serializeDeck(preview.deck) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const saved = parseDeck(docOf(doc.id).content).deck;
    const imgs = [...saved.scene.nodes.values()].filter((n) => n.type === "image");
    expect(imgs).toHaveLength(1);
    expect(saved.scene.assets.get((imgs[0] as { assetId: string }).assetId)?.attachmentId).toBe(att.id);
    expect(imgs[0]!.name).toBe("季度营收图");
    // and the image survives into the editable PPTX export
    const pptx = await call("POST", `/api/docs/${doc.id}/export-pptx?download=1`, {});
    expect(pptx.status).toBe(200);
    expect(readZip(pptx.buf).has("ppt/media/image1.png")).toBe(true);
  });

  describe("Astra round 4 probes: every image reference and every page survives the first save, or nothing is written", () => {
    const pngBytes = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c40000000049454e44ae426082", "hex");
    const upload = (name: string) => saveUploadedAttachment(store, { name, mimeType: "image/png", dataBase64: pngBytes.toString("base64") }).attachment;
    const own = (docId: string, att: { localPath?: string }) => recordAttachmentSource(store.dataDir, path.basename(att.localPath!), { docId });
    const imagesOn = (content: string, pageId?: string) => {
      const deck = parseDeck(content).deck;
      const under = (id: string | null | undefined): boolean => !pageId || id === pageId || (id ? under(deck.scene.nodes.get(id)?.parentId) : false);
      return [...deck.scene.nodes.values()].filter((n) => n.type === "image" && under(n.parentId)).map((n) => deck.scene.assets.get((n as { assetId: string }).assetId)?.attachmentId);
    };
    async function firstSave(docId: string) {
      const preview = legacyToDeck({ content: docOf(docId).content, slides: docOf(docId).slides });
      const r = await call("PATCH", `/api/docs/${docId}`, { content: serializeDeck(preview.deck) });
      return { preview, r };
    }

    it("<img src + srcset> (both attachments): the first save keeps both images (the srcset candidate as a hidden node)", async () => {
      const a = upload("a.png");
      const b = upload("b.png");
      const doc = await legacyDoc({ content: `<section class="tp-slide" data-id="a"><h1>封面</h1><img src="/api/attachments/${a.id}/a.png" srcset="/api/attachments/${b.id}/b.png 2x" alt="图"></section>` });
      own(doc.id, a);
      own(doc.id, b);
      const { preview, r } = await firstSave(doc.id);
      expect(preview.losses).toEqual([]);
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      expect(imagesOn(docOf(doc.id).content).sort()).toEqual([a.id, b.id].sort());
    });

    it("<img srcset> with a remote candidate: first save → 409 SLIDE_MIGRATION_LOSSY, original + head unchanged", async () => {
      const a = upload("a.png");
      const doc = await legacyDoc({ content: `<section class="tp-slide" data-id="a"><h1>封面</h1><img src="/api/attachments/${a.id}/a.png" srcset="https://cdn.example/a@2x.png 2x" alt="图"></section>` });
      own(doc.id, a);
      const before = state(doc.id);
      const { preview, r } = await firstSave(doc.id);
      expect(preview.losses.join()).toMatch(/图片/);
      expect(r.status, JSON.stringify(r.json)).toBe(409);
      expect(r.json.code).toBe("SLIDE_MIGRATION_LOSSY");
      expect(state(doc.id)).toEqual(before);
    });

    it("Markdown with HTML fragments + attachment images of both syntaxes: each image node lands on its own page", async () => {
      const a = upload("a.png");
      const b = upload("b.png");
      const md = `# 一\n\n- 甲\n\n![甲图](/api/attachments/${a.id}/a.png)\n\n---\n\n# 二\n\n<p>说明</p>\n<img src="/api/attachments/${b.id}/b.png" alt="乙图">`;
      const doc = await legacyDoc({ content: md, slides: [] });
      own(doc.id, a);
      own(doc.id, b);
      const { preview, r } = await firstSave(doc.id);
      expect(preview.losses).toEqual([]);
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      const saved = docOf(doc.id).content;
      const [p1, p2] = slideOrder(parseDeck(saved).deck);
      expect(imagesOn(saved, p1)).toEqual([a.id]);
      expect(imagesOn(saved, p2)).toEqual([b.id]);
    });

    it("doc.slides has 1 page, the HTML 2: the unmatched HTML page stays its own slide with its text and image", async () => {
      const b = upload("b.png");
      const html = `<section class="tp-slide" data-id="a"><h1>第一页</h1></section><section class="tp-slide" data-id="b"><h1>第二页</h1><p>第二页正文</p><img src="/api/attachments/${b.id}/b.png" alt="第二页图"></section>`;
      const doc = await legacyDoc({ content: html, slides: [{ id: "a", title: "第一页", subtitle: "", bullets: ["只在 slides 里"] }] });
      own(doc.id, b);
      // the server may derive doc.slides on create; force the probe's 1-page structure
      store.mutate("probe_slides", (snap) => {
        snap.docs.find((d) => d.id === doc.id)!.slides = [{ id: "a", title: "第一页", subtitle: "", bullets: ["只在 slides 里"] }] as never;
      });
      const { preview, r } = await firstSave(doc.id);
      expect(preview.losses).toEqual([]);
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      const saved = docOf(doc.id).content;
      const deck = parseDeck(saved).deck;
      const order = slideOrder(deck);
      expect(order).toHaveLength(2);
      expect(imagesOn(saved, order[0])).toEqual([]);
      expect(imagesOn(saved, order[1])).toEqual([b.id]);
      expect(deckPlainText(deck)).toContain("只在 slides 里");
      expect(deckPlainText(deck)).toContain("第二页正文");
      expect(docOf(doc.id).slides).toHaveLength(2);
    });

    describe("Astra round 5: HTML slides inserted around doc.slides keep one slide per page on the first save", () => {
      const A = { id: "a", title: "页A", subtitle: "", bullets: ["A要点"], notes: "备注A" };
      const B = { id: "b", title: "页B", subtitle: "", bullets: ["B要点"], notes: "备注B" };
      const sec = (id: string, title: string, extra = "") => `<section class="tp-slide" data-id="${id}"><h1>${title}</h1>${extra}</section>`;
      async function probe(html: (bSrc: string) => string) {
        const b = upload("b.png");
        const doc = await legacyDoc({ content: html(`<img src="/api/attachments/${b.id}/b.png" alt="B图">`), slides: [A, B] });
        own(doc.id, b);
        store.mutate("probe_slides", (snap) => {
          snap.docs.find((d) => d.id === doc.id)!.slides = [A, B] as never;
        });
        return { doc, b };
      }
      const summary = (content: string) => {
        const deck = parseDeck(content).deck;
        return slideOrder(deck).map((id) => {
          const titles = ["页X", "页Y", "页A", "页B"].filter((t) => [...deck.scene.nodes.values()].some((n) => n.type === "text" && (n as { text: string }).text.includes(t) && slideOfNodeId(deck, n.id) === id));
          return { titles, images: imagesOn(content, id), notes: deck.slides.get(id)!.notes };
        });
      };

      for (const [name, html, expected] of [
        ["prepended [X, A, B]", (img: string) => sec("x", "页X") + sec("a", "页A") + sec("b", "页B", img), [["页X"], ["页A"], ["页B"]]],
        ["inserted [A, X, B]", (img: string) => sec("a", "页A") + sec("x", "页X") + sec("b", "页B", img), [["页A"], ["页X"], ["页B"]]],
        ["several inserts [X, A, Y, B]", (img: string) => sec("x", "页X") + sec("a", "页A") + sec("y", "页Y") + sec("b", "页B", img), [["页X"], ["页A"], ["页Y"], ["页B"]]],
      ] as const) {
        it(`${name}: 200, exact slide order, B's image and notes on the same single slide`, async () => {
          const { doc, b } = await probe(html);
          const { preview, r } = await firstSave(doc.id);
          expect(preview.losses).toEqual([]);
          expect(r.status, JSON.stringify(r.json)).toBe(200);
          const got = summary(docOf(doc.id).content);
          expect(got.map((p) => p.titles)).toEqual(expected);
          expect(got.filter((p) => p.titles.includes("页B"))).toEqual([{ titles: ["页B"], images: [b.id], notes: "备注B" }]);
          expect(got.find((p) => p.titles.includes("页A"))!.notes).toBe("备注A");
          expect(docOf(doc.id).slides).toHaveLength(expected.length);
        });
      }

      const bare = (title: string, extra = "") => `<section class="tp-slide"><h1>${title}</h1>${extra}</section>`;
      async function expectRefused(docId: string, reason: RegExp) {
        const before = state(docId);
        const versions = store.vault!.listVersions(docId).length;
        const { preview, r } = await firstSave(docId);
        expect(preview.losses.join()).toMatch(reason);
        expect(r.status, JSON.stringify(r.json)).toBe(409);
        expect(r.json.code).toBe("SLIDE_MIGRATION_LOSSY");
        expect(state(docId)).toEqual(before);
        expect(store.vault!.listVersions(docId)).toHaveLength(versions);
        expect(store.getSnapshot().reviewDiffs.some((x) => x.docId === docId)).toBe(false);
      }

      it("round 6 probe: id-less HTML [B, A] next to doc.slides [A, B] (same count) → 409, zero writes (never positional)", async () => {
        const { doc } = await probe((img) => bare("页B", img) + bare("页A"));
        await expectRefused(doc.id, /页序/);
      });

      it("round 6 probe: id-less pages of the same count with a shared title → 409, zero writes", async () => {
        const b = upload("b.png");
        const doc = await legacyDoc({ content: bare("同名", `<img src="/api/attachments/${b.id}/b.png" alt="B图">`) + bare("同名") });
        own(doc.id, b);
        store.mutate("probe_slides", (snap) => {
          snap.docs.find((d) => d.id === doc.id)!.slides = [{ ...A, title: "同名" }, { ...B, title: "同名" }] as never;
        });
        await expectRefused(doc.id, /对应/);
      });

      it("round 6 probe: two explicit data-id=\"sl-1\" HTML slides → 409, zero writes", async () => {
        const doc = await legacyDoc({ content: sec("sl-1", "页X") + sec("sl-1", "页Y") });
        await expectRefused(doc.id, /重复/);
      });

      async function reversedProbe(slides: unknown[], html: (img: string) => string) {
        const b = upload("b.png");
        const doc = await legacyDoc({ content: html(`<img src="/api/attachments/${b.id}/b.png" alt="B图">`) });
        own(doc.id, b);
        store.mutate("probe_slides", (snap) => {
          snap.docs.find((d) => d.id === doc.id)!.slides = slides as never;
        });
        return doc;
      }

      it("round 7 probe: untitled id-less pages reversed (notes B, A; image on B) → 409, notes never mixed, zero writes", async () => {
        const untitled = (notes: string, extra = "") => `<section class="tp-slide" data-notes="${notes}">${extra}</section>`;
        const doc = await reversedProbe(
          [{ id: "a", title: "", subtitle: "", bullets: [], notes: "备注A" }, { id: "b", title: "", subtitle: "", bullets: [], notes: "备注B" }],
          (img) => untitled("备注B", img) + untitled("备注A"),
        );
        await expectRefused(doc.id, /对应|页序/);
      });

      it("round 7 probe: renamed id-less pages reversed (bullets B, A; image on B) → 409, zero writes", async () => {
        const doc = await reversedProbe([A, B], (img) => bare("页B（改）", `<ul><li>B要点</li></ul>${img}`) + bare("页A（改）", "<ul><li>A要点</li></ul>"));
        await expectRefused(doc.id, /对应|页序/);
      });

      it("round 7: untitled id-less pages in the original order (confirmed by notes) → 200, one slide per page", async () => {
        const untitled = (notes: string, extra = "") => `<section class="tp-slide" data-notes="${notes}">${extra}</section>`;
        const doc = await reversedProbe(
          [{ id: "a", title: "", subtitle: "", bullets: [], notes: "备注A" }, { id: "b", title: "", subtitle: "", bullets: [], notes: "备注B" }],
          (img) => untitled("备注A") + untitled("备注B", img),
        );
        const { preview, r } = await firstSave(doc.id);
        expect(preview.losses).toEqual([]);
        expect(r.status, JSON.stringify(r.json)).toBe(200);
        const deck = parseDeck(docOf(doc.id).content).deck;
        const [p1, p2] = slideOrder(deck);
        expect(slideOrder(deck)).toHaveLength(2);
        expect([deck.slides.get(p1!)!.notes, deck.slides.get(p2!)!.notes]).toEqual(["备注A", "备注B"]);
        expect(imagesOn(docOf(doc.id).content, p1)).toEqual([]);
        expect(imagesOn(docOf(doc.id).content, p2)).toHaveLength(1);
      });

      it("round 8 probe: id-less image page W + new explicit-id Z next to unmatched [A, B] → 409, W never merged into A, zero writes", async () => {
        const doc = await reversedProbe([A, B], (img) => bare("页W", img) + sec("z", "页Z"));
        await expectRefused(doc.id, /对应/);
      });

      it("round 8: exactly one unmatched page on each side (A by id, renamed B id-less) → 200, forced pair keeps B's notes + image on one slide", async () => {
        const doc = await reversedProbe([A, B], (img) => sec("a", "页A") + bare("页B（改）", img));
        const { preview, r } = await firstSave(doc.id);
        expect(preview.losses).toEqual([]);
        expect(r.status, JSON.stringify(r.json)).toBe(200);
        const deck = parseDeck(docOf(doc.id).content).deck;
        const order = slideOrder(deck);
        expect(order).toHaveLength(2);
        expect(deck.slides.get(order[1]!)!.notes).toBe("备注B");
        expect(imagesOn(docOf(doc.id).content, order[1])).toHaveLength(1);
        expect(imagesOn(docOf(doc.id).content, order[0])).toEqual([]);
      });

      it("reordered [B, A]: no one-to-one merge → 409 SLIDE_MIGRATION_LOSSY, original body, doc.slides and head unchanged", async () => {
        const { doc } = await probe((img) => sec("b", "页B", img) + sec("a", "页A"));
        const before = state(doc.id);
        const head = headOf(doc.id);
        const { preview, r } = await firstSave(doc.id);
        expect(preview.losses.join()).toMatch(/页序/);
        expect(r.status, JSON.stringify(r.json)).toBe(409);
        expect(r.json.code).toBe("SLIDE_MIGRATION_LOSSY");
        expect(state(doc.id)).toEqual(before);
        expect(headOf(doc.id)).toBe(head);
      });
    });
  });

  it("legacy <section> HTML with extra paragraphs: the proposal base and the saved deck keep that text", async () => {
    const html = '<section class="tp-slide" data-id="a"><h1>封面</h1><p class="subtitle">副</p><p>额外段落 不能丢</p><ul><li>x</li></ul></section>';
    const doc = await legacyDoc({ content: html });
    const first = slideOrder(legacyToDeck({ content: docOf(doc.id).content, slides: docOf(doc.id).slides }).deck)[0]!;
    const review = propose(doc.id, [{ op: "set_slide_meta", id: first, notes: "AI" }]);
    expect(reviewOf(review.id).beforeText).toContain("额外段落 不能丢");
    expect((await call("POST", `/api/reviews/${review.id}/resolve`, { action: "accept" })).status).toBe(200);
    expect(docOf(doc.id).content).toContain("额外段落 不能丢");
    expect(isSlideContent(docOf(doc.id).content)).toBe(true);
  });

  it("without a version store the conversion is refused and nothing changes", async () => {
    const doc = await createLegacy();
    const before = state(doc.id);
    const vault = store.vault;
    (store as unknown as { vault: unknown }).vault = null;
    try {
      expect(() =>
        store.mutate("no_vault_migrate", (snap) => {
          snap.docs.find((d) => d.id === doc.id)!.content = DECK_TEXT;
        }),
      ).toThrow(SlideCheckpointUnavailableError);
    } finally {
      (store as unknown as { vault: unknown }).vault = vault;
    }
    expect(state(doc.id)).toEqual(before);
  });
});

describe("slide_apply_ops · pending proposals; no direct-write bypass", () => {
  it("stale base → DIFF_STALE with headVersionId + summary; a proposal never changes the official deck", async () => {
    const doc = await createDeck();
    const stale = invokeRegisteredTool(store, { tool: "slide_apply_ops", botId: BOT_RW, args: { docId: doc.id, baseVersionId: "ver_old", ops: [{ op: "delete_slide", id: "pg_two" }] } });
    expect(stale).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect((stale as { data?: { headVersionId?: string } }).data?.headVersionId).toBe(headOf(doc.id));
    const before = state(doc.id);
    const review = propose(doc.id, [{ op: "generate_outline", replace: true, outline: [{ title: "A" }, { title: "B", bullets: ["b"] }] }]);
    expect(reviewOf(review.id)).toMatchObject({ pendingApply: true, status: "pending", beforeText: DECK_TEXT });
    expect(review.hunks!.length).toBeGreaterThan(1);
    expect(state(doc.id)).toEqual(before);
  });

  it("without a version store no proposal is created (it could never be applied against a trusted base)", async () => {
    const doc = await createDeck();
    const reviews = store.getSnapshot().reviewDiffs.length;
    const vault = store.vault;
    (store as unknown as { vault: unknown }).vault = null;
    try {
      const r = invokeRegisteredTool(store, { tool: "slide_apply_ops", botId: BOT_RW, args: { docId: doc.id, baseVersionId: null, ops: [{ op: "set_slide_meta", id: "pg_two", notes: "x" }] } });
      expect(r).toMatchObject({ ok: false, code: "VERSION_NOT_FOUND" });
    } finally {
      (store as unknown as { vault: unknown }).vault = vault;
    }
    expect(store.getSnapshot().reviewDiffs.length).toBe(reviews);
  });

  it("missing baseVersionId / internal ops / bad ops are refused", async () => {
    const doc = await createDeck();
    expect(invokeRegisteredTool(store, { tool: "slide_apply_ops", botId: BOT_RW, args: { docId: doc.id, ops: [{ op: "set_deck" }] } })).toMatchObject({ ok: false, code: "BAD_OPS" });
    expect(invokeRegisteredTool(store, { tool: "slide_apply_ops", botId: BOT_RW, args: { docId: doc.id, baseVersionId: headOf(doc.id), ops: [{ op: "patch_deck", slides: {} }] } })).toMatchObject({ ok: false });
  });

  it("doc_edit / doc_apply_ops / update_doc → SLIDE_PROPOSAL_REQUIRED; legacy slide_ops becomes a proposal", async () => {
    const doc = await createDeck();
    const before = state(doc.id);
    expect(invokeRegisteredTool(store, { tool: "doc_edit", botId: BOT_RW, args: { docId: doc.id, content: "覆盖" } })).toMatchObject({ ok: false, code: "SLIDE_PROPOSAL_REQUIRED" });
    expect(invokeRegisteredTool(store, { tool: "doc_apply_ops", botId: BOT_RW, args: { docId: doc.id, baseVersionId: headOf(doc.id), ops: [{ op: "replace", blockId: "b", markdown: "x" }] } })).toMatchObject({ ok: false });
    const upd = invokeRegisteredTool(store, { tool: "update_doc", botId: BOT_RW, args: { docId: doc.id, content: "覆盖" } });
    expect(upd.ok).toBe(false);
    expect(JSON.stringify(upd)).toContain("SLIDE_PROPOSAL_REQUIRED");
    const legacy = invokeRegisteredTool(store, { tool: "slide_ops", botId: BOT_RW, args: { docId: doc.id, slide: { title: "旧工具新增", bullets: ["a"] } } });
    expect(legacy).toMatchObject({ ok: true, data: { proposal: true } });
    expect(state(doc.id)).toEqual(before);
  });

  it("bitmap assets: a missing attachment → BAD_ASSET_REF; another doc's private image → ASSET_FORBIDDEN", async () => {
    const doc = await createDeck();
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c40000000049454e44ae426082", "hex");
    const secretDoc = (await call<{ doc: DocItem }>("POST", "/api/docs", { title: "Secret", kind: "doc", content: "x" })).json.doc;
    const secret = saveUploadedAttachment(store, { name: "secret.png", mimeType: "image/png", dataBase64: png.toString("base64") }).attachment;
    recordAttachmentSource(store.dataDir, path.basename(secret.localPath!), { docId: secretDoc.id });
    store.mutate("grant_friend", (snap) => {
      snap.docs.find((d) => d.id === doc.id)!.grants = [{ targetKind: "friend", targetId: "u_friend", access: "write" } as never];
    });
    const asset = (id: string, att: string): SlideOp => ({ op: "scene", ops: [{ op: "add_asset", asset: { id, attachmentId: att, name: "i.png", mime: "image/png", w: 1, h: 1 } }] });
    const as = (ops: SlideOp[]) => invokeRegisteredTool(store, { tool: "slide_apply_ops", botId: BOT_RW, callerUserId: "u_friend", args: { docId: doc.id, baseVersionId: headOf(doc.id), ops } } as never);
    expect(as([asset("as_x", "att_doesnotexist")])).toMatchObject({ ok: false, code: "BAD_ASSET_REF" });
    expect(as([asset("as_s", secret.id)])).toMatchObject({ ok: false, code: "ASSET_FORBIDDEN" });
  });
});

describe("review decisions · one transaction: idempotent, 409 with head, batch limit, dependencies", () => {
  async function setup() {
    const doc = await createDeck();
    const review = propose(doc.id, [
      { op: "set_slide_meta", id: "pg_two", notes: "AI 润色后的备注" },
      { op: "add_slide", id: "pg_ai", title: "AI 新增页", bullets: ["要点"] },
    ]);
    return { doc, review, hunks: reviewOf(review.id).hunks! };
  }
  const decide = (rid: string, hid: string, decision: string, headers: Record<string, string> = {}) => call<Record<string, unknown>>("POST", `/api/reviews/${rid}/hunks/${encodeURIComponent(hid)}`, { decision }, headers);
  const batch = (rid: string, hunkIds: string[], decision: string) => call<Record<string, unknown>>("POST", `/api/reviews/${rid}/hunks-batch`, { hunkIds, decision });

  it("per-hunk accept writes exactly that slide entity as a new version; same-direction retry is 200 with zero writes", async () => {
    const { doc, review, hunks } = await setup();
    const notesHunk = hunks.find((h) => h.after.includes("AI 润色后的备注"))!;
    const h0 = headOf(doc.id);
    const r = await decide(review.id, notesHunk.id, "accept");
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const live = parseDeck(docOf(doc.id).content).deck;
    expect(live.slides.get("pg_two")?.notes).toBe("AI 润色后的备注");
    expect(live.slides.has("pg_ai")).toBe(false);
    const h1 = headOf(doc.id);
    expect(h1).not.toBe(h0);
    const content1 = docOf(doc.id).content;
    const again = await decide(review.id, notesHunk.id, "accept");
    expect(again.status).toBe(200);
    expect(again.json.idempotent).toBe(true);
    expect(headOf(doc.id)).toBe(h1);
    expect(docOf(doc.id).content).toBe(content1);
    // the opposite decision on a settled hunk → 409 DIFF_STALE with the real head, nothing written
    const cross = await decide(review.id, notesHunk.id, "reject");
    expect(cross.status).toBe(409);
    expect(cross.json).toMatchObject({ code: "DIFF_STALE", headVersionId: h1 });
    expect(reviewOf(review.id).hunks!.find((h) => h.id === notesHunk.id)!.status).toBe("accepted");
  });

  it("whole-review accept (resolve route) and batch accept share the same path; the deck becomes the proposal", async () => {
    const { doc, review, hunks } = await setup();
    const r = await batch(review.id, hunks.map((h) => h.id), "accept");
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(docOf(doc.id).content).toBe(reviewOf(review.id).afterText);
    expect(reviewOf(review.id).status).toBe("accepted");
    const again = await call("POST", `/api/reviews/${review.id}/resolve`, { action: "accept" });
    expect(again.status).toBe(200);
    expect(again.json.idempotent).toBe(true);
    const { doc: d2, review: r2 } = await setup();
    const whole = await call("POST", `/api/reviews/${r2.id}/resolve`, { action: "accept" });
    expect(whole.status, JSON.stringify(whole.json)).toBe(200);
    expect(docOf(d2.id).content).toBe(reviewOf(r2.id).afterText);
  });

  it("batch over the limit → 400 BATCH_TOO_LARGE (never truncated); unknown hunk → 400; nothing written", async () => {
    const { doc, review, hunks } = await setup();
    const before = state(doc.id);
    const big = await batch(review.id, Array.from({ length: 5001 }, (_, i) => hunks[i % hunks.length]!.id), "accept");
    expect(big.status).toBe(400);
    expect(big.json.code).toBe("BATCH_TOO_LARGE");
    const unknown = await batch(review.id, [hunks[0]!.id, "h_nope"], "accept");
    expect(unknown.status).toBe(400);
    expect(state(doc.id)).toEqual(before);
    expect(reviewOf(review.id).hunks!.every((h) => h.status === "pending")).toBe(true);
  });

  it("the user edited the slide after the proposal → 409 DIFF_STALE with headVersionId; zero writes", async () => {
    const { doc, review, hunks } = await setup();
    const edited = serializeDeck(deckWith([{ op: "set_slide_meta", id: "pg_two", notes: "用户自己改的" }], parseDeck(docOf(doc.id).content).deck));
    expect((await call("PATCH", `/api/docs/${doc.id}`, { content: edited })).status).toBe(200);
    await settle();
    const before = state(doc.id);
    const notesHunk = hunks.find((h) => h.after.includes("AI 润色后的备注"))!;
    const r = await decide(review.id, notesHunk.id, "accept");
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: "DIFF_STALE", headVersionId: before.head });
    expect(state(doc.id)).toEqual(before);
  });

  it("base version gone → 409 VERSION_NOT_FOUND with the head; zero writes", async () => {
    const { doc, review, hunks } = await setup();
    store.mutate("tamper_base", (snap) => {
      snap.reviewDiffs.find((r) => r.id === review.id)!.baseVersionId = "ver_missing_base";
    });
    const before = state(doc.id);
    const r = await decide(review.id, hunks[0]!.id, "accept");
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: "VERSION_NOT_FOUND", headVersionId: before.head });
    expect(state(doc.id)).toEqual(before);
  });

  for (const base of [null, undefined, ""] as const) {
    it(`untrusted base (${JSON.stringify(base) ?? "absent"}) → 409 VERSION_NOT_FOUND on per-hunk, batch and whole-review accept; zero writes`, async () => {
      const { doc, review, hunks } = await setup();
      store.mutate("tamper_base_missing", (snap) => {
        const r = snap.reviewDiffs.find((x) => x.id === review.id)!;
        if (base === undefined) delete (r as { baseVersionId?: string }).baseVersionId;
        else (r as { baseVersionId?: string | null }).baseVersionId = base;
      });
      const before = state(doc.id);
      const statuses = () => JSON.stringify(reviewOf(review.id).hunks!.map((h) => h.status)) + reviewOf(review.id).status;
      const reviewBefore = statuses();
      const attempts = [
        await decide(review.id, hunks[0]!.id, "accept"),
        await batch(review.id, hunks.map((h) => h.id), "accept"),
        await call<Record<string, unknown>>("POST", `/api/reviews/${review.id}/resolve`, { action: "accept" }),
      ];
      for (const r of attempts) {
        expect(r.status, JSON.stringify(r.json)).toBe(409);
        expect(r.json).toMatchObject({ code: "VERSION_NOT_FOUND", headVersionId: before.head });
      }
      expect(state(doc.id)).toEqual(before);
      expect(statuses()).toBe(reviewBefore);
    });
  }

  it("an image the batch depends on is gone → 409 DEPENDENCY_MISSING, the whole batch writes nothing", async () => {
    const doc = await createDeck();
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c40000000049454e44ae426082", "hex");
    const att = saveUploadedAttachment(store, { name: "p.png", mimeType: "image/png", dataBase64: png.toString("base64") }).attachment;
    recordAttachmentSource(store.dataDir, path.basename(att.localPath!), { docId: doc.id });
    const frame = slideFrameOf(DECK, "pg_two")!.id;
    const review = propose(doc.id, [
      { op: "scene", ops: [{ op: "add_asset", asset: { id: "as_p", attachmentId: att.id, name: "p.png", mime: "image/png", w: 1, h: 1 } }, { op: "create_node", node: { id: "nd_pic", type: "image", parentId: frame, assetId: "as_p", w: 100, h: 100 } }] },
      { op: "set_slide_meta", id: "pg_two", notes: "带图" },
    ]);
    fs.rmSync(att.localPath!);
    const before = state(doc.id);
    const r = await batch(review.id, reviewOf(review.id).hunks!.map((h) => h.id), "accept");
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: "DEPENDENCY_MISSING", headVersionId: before.head });
    expect(state(doc.id)).toEqual(before);
    expect(reviewOf(review.id).hunks!.every((h) => h.status === "pending")).toBe(true);
  });

  it("decisions: unpaired → 401; a bot without write → approval card; nothing written", async () => {
    const { doc, review, hunks } = await setup();
    const before = state(doc.id);
    expect((await decide(review.id, hunks[0]!.id, "accept", LAN)).status).toBe(401);
    const ro = await decide(review.id, hunks[0]!.id, "accept", session(BOT_RO));
    expect(ro.json.ok).toBe(false);
    expect(ro.json.actionCard).toBeTruthy();
    expect(state(doc.id)).toEqual(before);
  });
});

describe("read ACL / owner actions / exports", () => {
  it("a bot without read rights: GET → approval card without the deck; list / bootstrap drop body, slides and reviews", async () => {
    const doc = await createDeck();
    propose(doc.id, [{ op: "set_slide_meta", id: "pg_two", notes: "AI" }]);
    const get = await call<{ ok: boolean; doc?: DocItem; actionCard?: unknown }>("GET", `/api/docs/${doc.id}`, undefined, session(BOT_BLIND));
    expect(get.json.ok).toBe(false);
    expect(get.json.doc).toBeUndefined();
    expect(JSON.stringify(get.json)).not.toContain("机密要点");
    const list = await call<{ docs: DocItem[] }>("GET", "/api/docs", undefined, session(BOT_BLIND));
    const listed = list.json.docs.find((d) => d.id === doc.id);
    if (listed) {
      expect(listed.content ?? "").toBe("");
      expect(listed.slides ?? []).toEqual([]);
    }
    const boot = await call<{ docs?: DocItem[]; reviewDiffs?: ReviewDiffItem[] }>("GET", "/api/bootstrap", undefined, session(BOT_BLIND));
    expect(JSON.stringify(boot.json)).not.toContain("机密要点");
    expect((boot.json.reviewDiffs ?? []).some((r) => r.docId === doc.id)).toBe(false);
    // the owner reads everything
    const own = await call<{ doc: DocItem }>("GET", `/api/docs/${doc.id}`);
    expect(own.json.doc.content).toBe(DECK_TEXT);
  });

  it("share / transfer-owner / DELETE: unpaired → 401, bot → refused; owner, grants and the doc stay", async () => {
    const doc = await createDeck();
    const before = state(doc.id);
    const evil = [{ id: "g", targetKind: "friend", targetId: "u_evil", access: "admin" }];
    expect((await call("POST", `/api/docs/${doc.id}/share`, { grants: evil }, LAN)).status).toBe(401);
    expect((await call("POST", `/api/docs/${doc.id}/share`, { grants: evil, actorUserId: store.getSnapshot().me.id }, session(BOT_RW))).json.ok).toBe(false);
    expect((await call("POST", `/api/docs/${doc.id}/transfer-owner`, { newOwnerFriendId: "u_evil" }, LAN)).status).toBe(401);
    expect((await call("POST", `/api/docs/${doc.id}/transfer-owner`, { newOwnerFriendId: "u_evil" }, session(BOT_RW))).json.ok).toBe(false);
    expect((await call("DELETE", `/api/docs/${doc.id}`, undefined, LAN)).status).toBe(401);
    expect((await call("DELETE", `/api/docs/${doc.id}`, undefined, session(BOT_RO))).json.ok).toBe(false);
    expect(state(doc.id)).toEqual(before);
  });

  it("export-pptx: real editable OOXML (text boxes, notes slides) for the owner; refused for a reader without rights", async () => {
    const doc = await createDeck();
    const r = await call("POST", `/api/docs/${doc.id}/export-pptx?download=1`, {});
    expect(r.status).toBe(200);
    expect(r.type).toContain("presentationml.presentation");
    const zip = readZip(r.buf);
    expect([...zip.keys()]).toEqual(expect.arrayContaining(["[Content_Types].xml", "ppt/presentation.xml", "ppt/slides/slide1.xml", "ppt/slides/slide2.xml", "ppt/notesSlides/notesSlide2.xml"]));
    const slide2 = zip.get("ppt/slides/slide2.xml")!.toString("utf8");
    expect(slide2).toContain('txBox="1"');
    expect(slide2).toContain("<a:t>机密要点</a:t>");
    expect(slide2).not.toContain("<p:pic>");
    expect(zip.get("ppt/notesSlides/notesSlide2.xml")!.toString("utf8")).toContain("演讲备注");
    const denied = await call("POST", `/api/docs/${doc.id}/export-pptx?download=1`, {}, session(BOT_BLIND));
    expect(denied.type).not.toContain("presentationml");
    expect(denied.buf.toString("utf8")).not.toContain("机密要点");
    expect((await call("POST", `/api/docs/${doc.id}/export-pptx?download=1`, {}, LAN)).status).toBe(401);
  });

  it("export-pptx: a missing or symlinked image attachment → 409 DEPENDENCY_MISSING, no file", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c40000000049454e44ae426082", "hex");
    const att = saveUploadedAttachment(store, { name: "p.png", mimeType: "image/png", dataBase64: png.toString("base64") }).attachment;
    const frame = slideFrameOf(DECK, "pg_two")!.id;
    const withImage = serializeDeck(deckWith([{ op: "scene", ops: [{ op: "add_asset", asset: { id: "as_p", attachmentId: att.id, name: "p.png", mime: "image/png", w: 1, h: 1 } }, { op: "create_node", node: { id: "nd_pic", type: "image", parentId: frame, assetId: "as_p", w: 100, h: 100 } }] }], DECK));
    const doc = await createDeck(withImage);
    recordAttachmentSource(store.dataDir, path.basename(att.localPath!), { docId: doc.id });
    const ok = await call("POST", `/api/docs/${doc.id}/export-pptx?download=1`, {});
    expect(ok.status).toBe(200);
    expect(readZip(ok.buf).has("ppt/media/image1.png")).toBe(true);
    // swap the stored file for a symlink to a file outside attachments/
    const outside = path.join(tmpDir, "outside-secret.png");
    fs.writeFileSync(outside, png);
    fs.rmSync(att.localPath!);
    fs.symlinkSync(outside, att.localPath!);
    const before = fs.readdirSync(path.join(store.dataDir, "attachments")).length;
    const sym = await call("POST", `/api/docs/${doc.id}/export-pptx`, {});
    expect(sym.status).toBe(409);
    expect(sym.json.code).toBe("DEPENDENCY_MISSING");
    fs.rmSync(att.localPath!);
    const gone = await call("POST", `/api/docs/${doc.id}/export-pptx`, {});
    expect(gone.status).toBe(409);
    expect(fs.readdirSync(path.join(store.dataDir, "attachments")).length).toBe(before - 1);
  });

  it("PDF of a deck: one inert SVG page per slide sized to the aspect; client HTML ignored; no remote references", async () => {
    const doc = await createDeck();
    const html = renderDocToPrintHtml(docOf(doc.id), { html: "<script>steal()</script>" } as never);
    expect((html.match(/<section class="slide">/g) ?? []).length).toBe(slideOrder(DECK).length);
    expect(html).toContain("@page { size: 297mm 167mm");
    expect(html).toContain("机密要点");
    expect(html).not.toMatch(/<script|https?:\/\/(?!www\.w3\.org)/);
    const denied = await call("POST", `/api/docs/${doc.id}/export-pdf`, {}, session(BOT_BLIND));
    expect(denied.json.ok).not.toBe(true);
    const gated = await call("GET", `/api/docs/${doc.id}/export?format=html`, undefined, session(BOT_BLIND));
    expect(gated.buf.toString("utf8")).not.toContain("机密要点");
  });

  it("read_doc returns the deck summary + headVersionId for slide_apply_ops", async () => {
    const doc = await createDeck();
    const r = invokeRegisteredTool(store, { tool: "read_doc", botId: BOT_RW, args: { docId: doc.id } });
    expect(r.ok).toBe(true);
    const slide = (r.data as { slide: { headVersionId: string | null; slides: Array<{ id: string; title: string; notes: string }> } }).slide;
    expect(slide.headVersionId).toBe(headOf(doc.id));
    expect(slide.slides.map((s) => s.id)).toEqual(slideOrder(DECK));
    expect(slide.slides[1]).toMatchObject({ title: "第二页", notes: "演讲备注" });
  });
});

describe("multi-slide selection capsule (server re-derives the range from the live deck)", () => {
  it("every selected slide is rendered; ids of other docs / unselected slides are stripped", async () => {
    const doc = await createDeck();
    const live = docOf(doc.id);
    const deck = parseDeck(live.content).deck;
    const secret = [...deck.scene.nodes.values()].find((n) => n.type === "text" && slideOfNodeId(deck, n.id) === "pg_two" && n.text.includes("机密要点"))!;
    const capsule = (slideIds: string[], nodeIds?: string[]) =>
      ({ targetKind: "doc", targetId: doc.id, title: doc.title, editor: { v: 1, editorKind: "slide", targetId: doc.id, source: "doc", title: doc.title, baseVersionId: headOf(doc.id), anchor: { kind: "slides", slideIds, ...(nodeIds ? { nodeIds } : {}) }, excerpt: "", label: "第 1、2 页" } }) as never;
    const both = renderSlideSelectionForBot(live, capsule(["pg_s1", "pg_two", "pg_elsewhere"]))!;
    expect(both).toContain('"id":"pg_s1"');
    expect(both).toContain('"id":"pg_two"');
    expect(both).toContain("机密要点");
    expect(both).toContain("其中 1 页已被删除");
    // an element id of a slide that is NOT selected never leaks into the selection
    const only = renderSlideSelectionForBot(live, capsule(["pg_s1"], [secret.id]))!;
    expect(only).not.toContain(secret.id);
    expect(only).not.toContain("机密要点");
  });
});

describe("collab MCP server · slide_apply_ops is declared and forwarded", () => {
  it("tools/list carries slide_apply_ops with its op vocabulary; read_doc → slide_apply_ops yields a pending review", async () => {
    const doc = await createDeck();
    const bot = store.getSnapshot().bots.find((b) => b.id === BOT_RW)!;
    const scriptPath = path.resolve(import.meta.dirname, "../ai/collab-mcp-server.mjs");
    const env: Record<string, string | undefined> = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith("THREEPACE_")) delete env[k];
    const child = spawn(process.execPath, [scriptPath], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...env, THREEPACE_SERVER_URL: baseUrl, THREEPACE_BOT_ID: bot.id, THREEPACE_THREAD_ID: bot.dmThreadId, THREEPACE_MCP_SESSION_TOKEN: issueMcpSessionToken(bot.id, bot.dmThreadId) },
    });
    const out = new Map<number, { result?: { tools?: Array<{ name: string; inputSchema: { properties: { ops: { items: { properties: { op: { enum: string[] } } } } } } }>; content?: Array<{ text: string }> } }>();
    let buf = "";
    child.stdout.on("data", (c: Buffer) => {
      buf += c.toString("utf8");
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) {
          const msg = JSON.parse(line) as { id: number };
          out.set(msg.id, msg as never);
        }
      }
    });
    const send = async (id: number, method: string, params?: unknown) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      for (let t = 0; t < 500 && !out.has(id); t++) await new Promise((r) => setTimeout(r, 20));
      return out.get(id)!;
    };
    try {
      await send(1, "initialize", {});
      const list = await send(2, "tools/list");
      const tool = list.result!.tools!.find((t) => t.name === "slide_apply_ops");
      expect(tool).toBeTruthy();
      expect(tool!.inputSchema.properties.ops.items.properties.op.enum).toEqual([...SLIDE_OP_NAMES]);
      const read = await send(3, "tools/call", { name: "read_doc", arguments: { docId: doc.id } });
      const head = (JSON.parse(read.result!.content![0]!.text) as { data: { slide: { headVersionId: string | null } } }).data.slide.headVersionId;
      expect(head).toBe(headOf(doc.id));
      const applied = await send(4, "tools/call", { name: "slide_apply_ops", arguments: { docId: doc.id, baseVersionId: head, summary: "润色备注", ops: [{ op: "set_slide_meta", id: "pg_two", notes: "MCP 润色" }] } });
      const payload = JSON.parse(applied.result!.content![0]!.text) as { ok: boolean; data: { reviewDiff: ReviewDiffItem } };
      expect(payload.ok).toBe(true);
      expect(reviewOf(payload.data.reviewDiff.id)).toMatchObject({ docId: doc.id, pendingApply: true, botId: bot.id });
      expect(docOf(doc.id).content).toBe(DECK_TEXT);
    } finally {
      child.kill();
    }
  });
});

describe("dependency gate", () => {
  it("PPTX / ZIP are produced without new third-party packages (no pptxgenjs / officegen / jszip)", () => {
    const root = path.resolve(import.meta.dirname, "../../../..");
    for (const pkg of ["package.json", "packages/server/package.json", "packages/canvas-core/package.json", "packages/desktop/package.json", "packages/mobile/package.json", "packages/shared/package.json"]) {
      const json = JSON.parse(fs.readFileSync(path.join(root, pkg), "utf8")) as Record<string, Record<string, string> | undefined>;
      const deps = Object.keys({ ...json.dependencies, ...json.devDependencies, ...json.optionalDependencies });
      for (const banned of ["pptxgenjs", "officegen", "jszip", "pptx-automizer", "node-pptx"]) expect(deps, `${pkg} → ${banned}`).not.toContain(banned);
    }
  });
});
