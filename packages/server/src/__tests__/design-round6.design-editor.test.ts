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

/**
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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-design-r6-"));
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

async function reusedAssetProposal() {
  const png = Buffer.from(encodePngRgba({ data: new Uint8ClampedArray(16).fill(90), width: 2, height: 2 }));
  const att = saveUploadedAttachment(store, { name: "pic.png", mimeType: "image/png", dataBase64: png.toString("base64") }).attachment;
  const asset = `{"t":"asset","id":"as_old","attachmentId":"${att.id}","name":"pic.png","mime":"image/png","w":2,"h":2}`;
  const created = handleAssetAndStudioMutations(store).createDoc({ title: "Assets", kind: "design", content: SCENE.replace('{"t":"end"}', `${asset}\n{"t":"end"}`) }).doc;
  recordAttachmentSource(tmpDir, path.basename(att.localPath!), { docId: created.id });
  const out = await proposal(
    [{ op: "create_node", node: { id: "nd_pic2", type: "image", parentId: "nd_a", name: "Pic", x: 0, y: 0, w: 2, h: 2, fills: [], assetId: "as_old" } }],
    created,
  );
  return { ...out, att, file: att.localPath! };
}

describe("R6 #1 · a batch dependency must be a readable regular file", () => {
  const breakers: Array<[string, (file: string) => void]> = [
    ["replaced by a same-named directory", (f) => {
      fs.rmSync(f, { force: true });
      fs.mkdirSync(f);
      fs.writeFileSync(path.join(f, "inner.png"), "x");
    }],
    ["present but unreadable (mode 000)", (f) => fs.chmodSync(f, 0o000)],
    ["replaced by a symlink to a readable file elsewhere", (f) => {
      const elsewhere = path.join(mk("3pace-design-r6-out-"), "x.png");
      fs.copyFileSync(f, elsewhere);
      fs.rmSync(f, { force: true });
      fs.symlinkSync(elsewhere, f);
    }],
  ];
  for (const [name, breakIt] of breakers) {
    it(`${name}: batch and whole accept → 409 DEPENDENCY_MISSING; body, version and review unchanged`, async () => {
      const { doc, review, att, file } = await reusedAssetProposal();
      breakIt(file);
      try {
        const before = state(doc.id, review.id);
        const r = await call("POST", `/api/reviews/${review.id}/hunks-batch`, { decision: "accept", hunkIds: review.hunks!.map((h) => h.id) });
        expect(r.status, JSON.stringify(r.json)).toBe(409);
        expect(r.json).toMatchObject({ code: "DEPENDENCY_MISSING", ids: [att.id] });
        expect(state(doc.id, review.id)).toBe(before);
        const w = await call("POST", `/api/reviews/${review.id}/resolve`, { action: "accept" });
        expect(w.status, JSON.stringify(w.json)).toBe(409);
        expect(w.json.code).toBe("DEPENDENCY_MISSING");
        expect(state(doc.id, review.id)).toBe(before);
      } finally {
        // undo the planted breakage so the temp data dir can be removed
        const st = fs.lstatSync(file, { throwIfNoEntry: false });
        if (st?.isDirectory()) fs.rmSync(file, { recursive: true, force: true });
        else if (st?.isFile()) fs.chmodSync(file, 0o644);
      }
    });
  }

  it("the intact regular file still lands", async () => {
    const { doc, review } = await reusedAssetProposal();
    const r = await call("POST", `/api/reviews/${review.id}/hunks-batch`, { decision: "accept", hunkIds: review.hunks!.map((h) => h.id) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(docOf(doc.id).content).toContain('"id":"nd_pic2"');
  });
});

describe("R6 #2 · an explicit batch must be entirely pending", () => {
  for (const decided of ["rejected", "accepted"] as const) {
    for (const decision of ["accept", "reject"] as const) {
      it(`one hunk already ${decided}, batch ${decision} of both → 409 DIFF_STALE, zero writes`, async () => {
        const { doc, review } = await proposal(TWO_EDITS);
        const a = hunkOf(review, "nd_a1");
        const b = hunkOf(review, "nd_b1");
        const first = await call("POST", `/api/reviews/${review.id}/hunks/${encodeURIComponent(a.id)}`, { decision: decided === "rejected" ? "reject" : "accept" });
        expect(first.status, JSON.stringify(first.json)).toBe(200);
        const before = state(doc.id, review.id);
        const r = await call("POST", `/api/reviews/${review.id}/hunks-batch`, { decision, hunkIds: [a.id, b.id] });
        expect(r.status, JSON.stringify(r.json)).toBe(409);
        expect(r.json).toMatchObject({ code: "DIFF_STALE", ids: [a.id] });
        expect(state(doc.id, review.id)).toBe(before);
        expect(reviewOf(review.id).hunks!.find((h) => h.id === b.id)!.status).toBe("pending");
      });
    }
  }

  it("an all-pending batch still settles", async () => {
    const { doc, review } = await proposal(TWO_EDITS);
    const r = await call("POST", `/api/reviews/${review.id}/hunks-batch`, { decision: "accept", hunkIds: review.hunks!.map((h) => h.id) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(docOf(doc.id).content).toContain("A1-AI");
    expect(docOf(doc.id).content).toContain("B1-AI");
  });
});

describe("R6 #3 · a legacy write-first design review keeps its per-hunk decisions", () => {
  it("batch → 404 with zero writes (the UI no longer offers it); per-hunk reject reverts just that entity", async () => {
    const { doc, review } = await proposal(TWO_EDITS);
    store.mutate("write_first", (snap) => {
      const r = snap.reviewDiffs.find((x) => x.id === review.id)!;
      r.pendingApply = false;
      snap.docs.find((x) => x.id === doc.id)!.content = r.afterText;
    });
    await new Promise((r) => setTimeout(r, 30));
    const before = state(doc.id, review.id);
    const batch = await call("POST", `/api/reviews/${review.id}/hunks-batch`, { decision: "accept", hunkIds: review.hunks!.map((h) => h.id) });
    expect(batch.status).toBe(404);
    expect(state(doc.id, review.id)).toBe(before);
    const a = hunkOf(review, "nd_a1");
    const one = await call("POST", `/api/reviews/${review.id}/hunks/${encodeURIComponent(a.id)}`, { decision: "reject" });
    expect(one.status, JSON.stringify(one.json)).toBe(200);
    expect(docOf(doc.id).content).not.toContain("A1-AI");
    expect(docOf(doc.id).content).toContain("B1-AI");
    expect(reviewOf(review.id).hunks!.find((h) => h.id === a.id)!.status).toBe("rejected");
  });
});
