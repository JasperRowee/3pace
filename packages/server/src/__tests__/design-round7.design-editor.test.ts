import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Bot, DocItem, ReviewDiffItem } from "@3pace/shared";
import { encodePngRgba } from "@3pace/canvas-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { saveUploadedAttachment } from "../attachments.ts";
import { IMAGE_REVISION_LIMITS, createRequestHandler, listSystemFontFamilies, verifyLosslessWebp } from "../routes.ts";
import { VP8L_CORRUPT_1x1, VP8L_VALID } from "./fixtures/vp8l.ts";
import { MCP_SESSION_HEADER, issueMcpSessionToken } from "../runtime/mcp-session.ts";
import { RemoteAccessManager } from "../runtime/remote-access.ts";
import { recordAttachmentSource } from "../runtime/pdf-export-access.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";
import { editableImageMime } from "../tool-doc-ops.ts";
import { DESIGN_BATCH_LIMIT } from "../routes.ts";

/**
 * Track 5 · Astra 6.2 final review (round 7, server):
 *  #1 a batch larger than the limit is refused BEFORE the transaction (400), never silently truncated;
 *  #2 a batch accept follows indirect dependencies (mosaic.targetId → image → asset → attachment, transitively);
 *  #3 the image revision route uses the SAME hosted-format decision as the editor (@3pace/shared).
 *
 * Track 5 · Astra 6.2 REJECT round 6 (server):
 *  #1 every attachment a batch depends on must open as a readable REGULAR file (a same-named directory or an
 *     unreadable file is DEPENDENCY_MISSING; existence alone is not enough), zero writes on refusal;
 *  #2 an explicit batch whose hunks are no longer all pending (one decided meanwhile) is 409 DIFF_STALE, zero writes.
 *
 * Round 5 header kept for the shared fixture:
 * Track 5 · Astra 6.2 REJECT round 5 (server):
 *  #1 REJECT of a pending design proposal (whole review, per hunk, batch) is subject to the same project content
 *     policy as accept: a locked project gets an approval card, body / version / review state stay unchanged.
 *  #2 the font scan binds traversal to the verified directory object: an ancestor swapped for a symlink AFTER a
 *     directory was listed and BEFORE its children are registered never redirects the scan outside the anchor.
 *  #3 a batch accept checks EVERY attachment the batch depends on — including an asset record that already existed in
 *     the official scene — inside the same transaction; a missing / unreadable file refuses the whole batch.
 *  #4 a lossless WebP revision is fully decoded (bounded) before anything is written: a stream libwebp refuses to
 *     decode is refused (zero writes); oversized decode budgets answer TOO_LARGE.
 */
const BOT_RW = "bot_design_rw";
const BOT_RO = "bot_design_ro";
const LAN = { "x-test-remote-ip": "192.168.1.20" };
let tmpDir: string;
let store: ThreePaceStore;
let server: http.Server;
let baseUrl: string;
let remote: RemoteAccessManager;
const saved = { seed: process.env.THREE_PACE_DEMO_SEED, test: process.env.THREE_PACE_TEST_MODE };
const tmp: string[] = [];
const mk = (p: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  tmp.push(d);
  return d;
};

function botOf(id: string, name: string, read: boolean, write: boolean): Bot {
  return {
    id, name, ownerId: store.getSnapshot().me.id, dmThreadId: `th_dm_${id}`, busy: false, skillIds: [], createdAt: Date.now(),
    callPolicy: { allowedCallers: ["*"], allowChatAndRead: read, allowDocAndSheetWrite: write, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
  } as unknown as Bot;
}

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-design-r7-"));
  store = new ThreePaceStore(tmpDir);
  store.mutate("seed_bots", (snap) => {
    snap.bots.push(botOf(BOT_RW, "设计 Bot", true, true), botOf(BOT_RO, "只读设计 Bot", true, false));
  });
  let port = 0;
  remote = new RemoteAccessManager(tmpDir, () => port, { autoStart: false });
  const handler = createRequestHandler(store, () => port, undefined, remote);
  server = http.createServer((req, res) => {
    const spoof = req.headers["x-test-remote-ip"];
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
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  for (const [k, v] of [["THREE_PACE_DEMO_SEED", saved.seed], ["THREE_PACE_TEST_MODE", saved.test]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const node = (id: string, parent: string, z: string, extra: string) =>
  `{"t":"node","id":"${id}","type":"rect","parentId":"${parent}","z":"${z}","name":"${id}","x":0,"y":0,"w":10,"h":10,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"radius":[0,0,0,0]${extra}}`;
const frame = (id: string, z: string, name: string) =>
  `{"t":"node","id":"${id}","type":"frame","parentId":"pg_1","z":"${z}","name":"${name}","x":0,"y":0,"w":400,"h":300,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"clip":true,"radius":[0,0,0,0],"preset":"free"}`;
const SCENE = [
  '{"v":1,"kind":"3pace-design","mode":"design","meta":{}}',
  '{"t":"page","id":"pg_1","z":"V","name":"Page 1"}',
  frame("nd_a", "V", "Artboard A"),
  node("nd_a1", "nd_a", "V", ""),
  frame("nd_b", "k", "Artboard B"),
  node("nd_b1", "nd_b", "V", ""),
  '{"t":"end"}',
].join("\n");

async function call<T = Record<string, unknown>>(method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${baseUrl}${p}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as T };
}
const session = (botId: string) => ({ [MCP_SESSION_HEADER]: issueMcpSessionToken(botId, null) });
const docOf = (id: string) => store.getSnapshot().docs.find((d) => d.id === id)!;
const reviewOf = (id: string) => store.getSnapshot().reviewDiffs.find((r) => r.id === id)!;
const headOf = (id: string) => store.vault?.getHead(id)?.versionId ?? null;
const state = (docId: string, reviewId: string) =>
  JSON.stringify({
    content: docOf(docId).content,
    head: headOf(docId),
    versions: store.vault?.listVersions(docId).length ?? 0,
    review: { status: reviewOf(reviewId).status, hunks: (reviewOf(reviewId).hunks ?? []).map((h) => `${h.id}:${h.status}`) },
  });

async function proposal(ops: unknown[], doc?: DocItem): Promise<{ doc: DocItem; review: ReviewDiffItem }> {
  const d = doc ?? handleAssetAndStudioMutations(store).createDoc({ title: "Landing", kind: "design", content: SCENE }).doc;
  await new Promise((r) => setTimeout(r, 50));
  const res = invokeRegisteredTool(store, { tool: "design_apply_ops", botId: BOT_RW, args: { docId: d.id, baseVersionId: headOf(d.id), ops } });
  if (!res.ok) throw new Error(String(res.reason));
  return { doc: d, review: (res.data as { reviewDiff: ReviewDiffItem }).reviewDiff };
}
const TWO_EDITS = [
  { op: "set_props", id: "nd_a1", props: { name: "A1-AI" } },
  { op: "set_props", id: "nd_b1", props: { name: "B1-AI" } },
];
const hunkOf = (r: ReviewDiffItem, nodeId: string) => r.hunks!.find((h) => h.after.includes(`"id":"${nodeId}"`))!;

const WEBP_LOSSLESS_1x1 = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64");

/* ---------------------------------------------------------------- #1 batch size */
describe("R7 #1 · an oversized batch is refused, never truncated", () => {
  it(`${DESIGN_BATCH_LIMIT} copies of a pending hunk + one already rejected hunk → 400, zero writes`, async () => {
    const { doc, review } = await proposal(TWO_EDITS);
    const a = hunkOf(review, "nd_a1").id;
    const b = hunkOf(review, "nd_b1").id;
    expect((await call("POST", `/api/reviews/${review.id}/hunks/${encodeURIComponent(b)}`, { decision: "reject" })).status).toBe(200);
    const before = state(doc.id, review.id);
    const r = await call("POST", `/api/reviews/${review.id}/hunks-batch`, { decision: "accept", hunkIds: [...Array.from({ length: DESIGN_BATCH_LIMIT }, () => a), b] });
    expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(400);
    expect(r.json).toMatchObject({ ok: false, code: "BATCH_TOO_LARGE" });
    expect(state(doc.id, review.id)).toBe(before);
  });

  for (const [name, hunkIds] of [
    ["not an array", "h_1"],
    ["a non-string entry", [1]],
    ["an empty string id", [""]],
  ] as Array<[string, unknown]>) {
    it(`hunkIds ${name} → 400 BAD_REQUEST, zero writes`, async () => {
      const { doc, review } = await proposal(TWO_EDITS);
      const before = state(doc.id, review.id);
      const r = await call("POST", `/api/reviews/${review.id}/hunks-batch`, { decision: "accept", hunkIds });
      expect(r.status).toBe(400);
      expect(r.json.code).toBe("BAD_REQUEST");
      expect(state(doc.id, review.id)).toBe(before);
    });
  }

  it("exactly the limit (duplicates included) is still accepted", async () => {
    const { doc, review } = await proposal(TWO_EDITS);
    const a = hunkOf(review, "nd_a1").id;
    const r = await call("POST", `/api/reviews/${review.id}/hunks-batch`, { decision: "accept", hunkIds: Array.from({ length: DESIGN_BATCH_LIMIT }, () => a) });
    expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(200);
    expect(docOf(doc.id).content).toContain("A1-AI");
  });
});

/* ---------------------------------------------------------------- #2 indirect dependencies */
async function mosaicProposal() {
  const png = Buffer.from(encodePngRgba({ data: new Uint8ClampedArray(16).fill(90), width: 2, height: 2 }));
  const att = saveUploadedAttachment(store, { name: "pic.png", mimeType: "image/png", dataBase64: png.toString("base64") }).attachment;
  const asset = `{"t":"asset","id":"as_pic","attachmentId":"${att.id}","name":"pic.png","mime":"image/png","w":2,"h":2}`;
  const image = `{"t":"node","id":"nd_pic","type":"image","parentId":"nd_a","z":"k","name":"pic","x":0,"y":0,"w":2,"h":2,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"assetId":"as_pic"}`;
  const content = SCENE.replace(frame("nd_b", "k", "Artboard B"), `${image}\n${frame("nd_b", "k", "Artboard B")}`).replace('{"t":"end"}', `${asset}\n{"t":"end"}`);
  const created = handleAssetAndStudioMutations(store).createDoc({ title: "Mosaic", kind: "design", content }).doc;
  recordAttachmentSource(tmpDir, path.basename(att.localPath!), { docId: created.id });
  expect(docOf(created.id).content).toContain('"id":"nd_pic"');
  const out = await proposal(
    [{ op: "create_node", node: { id: "nd_mosaic", type: "mosaic", parentId: "nd_a", name: "打码", x: 0, y: 0, w: 2, h: 2, fills: [], targetId: "nd_pic", cell: 4 } }],
    created,
  );
  // the mosaic hunk itself names no asset: the dependency is only reachable through its target image
  expect(out.review.hunks!.some((h) => h.after.includes("nd_mosaic"))).toBe(true);
  expect(out.review.hunks!.every((h) => !h.after.includes("as_pic") && !h.after.includes(att.id))).toBe(true);
  return { ...out, att, file: att.localPath! };
}

describe("R7 #2 · batch accept follows mosaic.targetId to the target image's attachment", () => {
  const breakers: Array<[string, (file: string) => void]> = [
    ["attachment removed", (f) => fs.rmSync(f, { force: true })],
    ["attachment unreadable (mode 000)", (f) => fs.chmodSync(f, 0o000)],
    // R8: a named pipe without a writer must not block the (synchronous) check — open non-blocking, fstat rejects it
    [
      "attachment replaced by a FIFO without a writer",
      (f) => {
        fs.rmSync(f, { force: true });
        execFileSync("mkfifo", [f]);
      },
    ],
  ];
  for (const [name, breakIt] of breakers) {
    it(`${name}: batch and whole accept → 409 DEPENDENCY_MISSING; body, version and review unchanged`, async () => {
      const { doc, review, att, file } = await mosaicProposal();
      breakIt(file);
      try {
        const before = state(doc.id, review.id);
        const t0 = Date.now();
        const r = await call("POST", `/api/reviews/${review.id}/hunks-batch`, { decision: "accept", hunkIds: review.hunks!.map((h) => h.id) });
        expect(r.status, JSON.stringify(r.json)).toBe(409);
        expect(r.json).toMatchObject({ code: "DEPENDENCY_MISSING", ids: [att.id] });
        expect(state(doc.id, review.id)).toBe(before);
        const w = await call("POST", `/api/reviews/${review.id}/resolve`, { action: "accept" });
        expect(w.status, JSON.stringify(w.json)).toBe(409);
        expect(w.json.code).toBe("DEPENDENCY_MISSING");
        expect(state(doc.id, review.id)).toBe(before);
        const one = await call("POST", `/api/reviews/${review.id}/hunks/${encodeURIComponent(review.hunks![0]!.id)}`, { decision: "accept" });
        expect(one.status, JSON.stringify(one.json)).toBe(409);
        expect(state(doc.id, review.id)).toBe(before);
        expect(Date.now() - t0).toBeLessThan(5_000); // all three answered promptly
      } finally {
        if (fs.existsSync(file) && fs.lstatSync(file).isFile()) fs.chmodSync(file, 0o644);
      }
    });
  }

  it("with the target image's attachment intact the mosaic lands", async () => {
    const { doc, review } = await mosaicProposal();
    const r = await call("POST", `/api/reviews/${review.id}/hunks-batch`, { decision: "accept", hunkIds: review.hunks!.map((h) => h.id) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(docOf(doc.id).content).toContain('"id":"nd_mosaic"');
  });
});

/* ---------------------------------------------------------------- #3 one hosted-format decision */
describe("R7 #3 · the revision route accepts exactly the docs the editor opens", () => {
  function fileDoc(name: string, fileMime: string | null, bytes: Buffer, storeMime = "image/webp"): DocItem {
    const att = saveUploadedAttachment(store, { name, mimeType: storeMime, dataBase64: bytes.toString("base64") }).attachment;
    const id = `doc_img_${Math.random().toString(36).slice(2, 8)}`;
    store.mutate("img_doc", (snap) => {
      snap.docs.push({
        id, title: name, kind: "file", content: "", ownerId: snap.me.id, visibility: "private", grants: [], parentId: null,
        fileAttachmentId: att.id, fileUrl: att.url, ...(fileMime === null ? {} : { fileMime }), fileName: name, fileSizeBytes: att.sizeBytes,
        createdAt: Date.now(), updatedAt: Date.now(),
      } as never);
    });
    return docOf(id);
  }
  const revise = (docId: string, body: Record<string, unknown>) => call("POST", `/api/docs/${encodeURIComponent(docId)}/image-revision`, body);
  const files = () => fs.readdirSync(path.join(tmpDir, "attachments")).length;

  for (const [label, fileMime] of [
    ["no fileMime, .webp name", null],
    ["fileMime IMAGE/WEBP", "IMAGE/WEBP"],
    ["fileMime image/webp; charset=binary", "image/webp; charset=binary"],
  ] as Array<[string, string | null]>) {
    it(`${label}: the editor's format; a lossless WebP revision lands and restoring brings the original back`, async () => {
      const doc = fileDoc("photo.webp", fileMime, WEBP_LOSSLESS_1x1);
      expect(editableImageMime(doc)).toBe("image/webp");
      await new Promise((r) => setTimeout(r, 50));
      const originalAtt = doc.fileAttachmentId!;
      const r = await revise(doc.id, { mime: "image/webp", dataBase64: WEBP_LOSSLESS_1x1.toString("base64"), baseVersionId: headOf(doc.id) });
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      expect(docOf(doc.id).fileAttachmentId).not.toBe(originalAtt);
      const versions = store.vault!.listVersions(doc.id);
      const pre = versions.find((v) => v.reason === "pre_image_revision") ?? versions[versions.length - 1]!;
      expect((await call("POST", `/api/docs/${doc.id}/versions/${pre.id}/restore`, {})).status).toBe(200);
      expect(docOf(doc.id).fileAttachmentId).toBe(originalAtt);
    });
  }

  for (const [label, name, fileMime] of [
    ["SVG (image/svg+xml)", "logo.svg", "image/svg+xml"],
    ["SVG name without fileMime", "logo.svg", null],
    ["SVG name behind a raster mime", "logo.svg", "image/png"],
    ["HEIC", "shot.heic", "image/heic"],
    ["inherited-key extension (photo.constructor)", "photo.constructor", null],
    ["inherited-key extension behind a generic mime", "photo.__proto__", "application/octet-stream"],
    ["inherited-key mime (constructor)", "photo.webp", "constructor"],
    ["inherited-key mime (toString)", "photo.png", "toString"],
    ["inherited-key mime (__proto__)", "photo.png", "__proto__"],
  ] as Array<[string, string, string | null]>) {
    it(`${label}: not an editor format → 400 NOT_IMAGE_DOC, zero writes`, async () => {
      const doc = fileDoc(name, fileMime, Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image/svg+xml");
      expect(editableImageMime(doc)).toBeNull();
      await new Promise((r) => setTimeout(r, 50));
      const snap0 = JSON.stringify({ doc: docOf(doc.id), versions: store.vault!.listVersions(doc.id).length, files: files() });
      const r = await revise(doc.id, { mime: "image/webp", dataBase64: WEBP_LOSSLESS_1x1.toString("base64"), baseVersionId: headOf(doc.id) });
      expect(r.status).toBe(400);
      expect(r.json.code).toBe("NOT_IMAGE_DOC");
      expect(JSON.stringify({ doc: docOf(doc.id), versions: store.vault!.listVersions(doc.id).length, files: files() })).toBe(snap0);
    });
  }
});
