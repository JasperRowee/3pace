import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, DocItem, InlineDiffHunk, ReviewDiffItem } from "@3pace/shared";
import { encodePngRgba, IMAGE_FRAME_ID, parseScene, sceneToSvg, serializeScene } from "@3pace/canvas-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { saveUploadedAttachment } from "../attachments.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";
import { recordAttachmentSource } from "../runtime/pdf-export-access.ts";
import { docContentFingerprint } from "@3pace/shared";

/**
 * Track 5 · Astra round 3 (#6): an AI design change never replaces the official scene before the user accepts it.
 * design_apply_ops stores the After as a PENDING proposal (review.afterText + per-entity hunks, base snapshot kept);
 * accepting a hunk writes exactly that entity change atomically into the official body (new version, stale check
 * per entity); rejecting writes nothing. While pending / rejected the official body — and therefore every export —
 * stays the original.
 */
const BOT = "bot_design_pending";
let dataDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-design-pending-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  srv.store.mutate("seed_bot", (snap) => {
    snap.bots.push({
      id: BOT, name: "设计 Bot", ownerId: snap.me.id, dmThreadId: `th_dm_${BOT}`, busy: false, skillIds: [], createdAt: Date.now(),
      callPolicy: { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
    } as unknown as Bot);
  });
});
afterEach(async () => {
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const SCENE = [
  '{"v":1,"kind":"3pace-design","mode":"design","meta":{}}',
  '{"t":"page","id":"pg_1","z":"V","name":"Page 1"}',
  '{"t":"node","id":"nd_frame","type":"frame","parentId":"pg_1","z":"V","name":"Hero","x":0,"y":0,"w":1440,"h":900,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#ffffff","alpha":1}],"clip":true,"radius":[0,0,0,0],"preset":"desktop-1440"}',
  '{"t":"node","id":"nd_title","type":"text","parentId":"nd_frame","z":"V","name":"Title","x":40,"y":40,"w":400,"h":40,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#0d0d0d","alpha":1}],"text":"Hello","fontFamily":"Geist","fontSize":32,"fontWeight":600,"italic":false,"lineHeight":1.2,"letterSpacing":0,"align":"left"}',
  '{"t":"node","id":"nd_card","type":"rect","parentId":"nd_frame","z":"k","name":"Card","x":40,"y":120,"w":300,"h":200,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#f4f4f4","alpha":1}],"radius":[12,12,12,12]}',
  '{"t":"end"}',
].join("\n");
const ORIGINAL = serializeScene(parseScene(SCENE).scene);

const docOf = (id: string): DocItem => srv.store.getSnapshotReadOnly().docs.find((d) => d.id === id)!;
const reviewOf = (id: string): ReviewDiffItem => srv.store.getSnapshotReadOnly().reviewDiffs.find((r) => r.id === id)!;
const headOf = (id: string): string | null => srv.store.vault?.getHead(id)?.versionId ?? null;
const apply = (docId: string, ops: unknown[]) =>
  invokeRegisteredTool(srv.store, { tool: "design_apply_ops", botId: BOT, args: { docId, baseVersionId: headOf(docId), ops } });
const post = (p: string, body: unknown) =>
  fetch(`${srv.baseUrl}${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const decide = (r: ReviewDiffItem, h: InlineDiffHunk, decision: "accept" | "reject") =>
  post(`/api/reviews/${r.id}/hunks/${encodeURIComponent(h.id)}`, { decision });
const liveBody = async (id: string) => ((await (await fetch(`${srv.baseUrl}/api/docs/${id}`)).json()) as { doc: DocItem }).doc.content;
const svgOf = (text: string) => sceneToSvg(parseScene(text).scene, { frameId: "nd_frame", assetHref: () => null });

function designDoc(): DocItem {
  return handleAssetAndStudioMutations(srv.store).createDoc({ title: "Landing", kind: "design", content: SCENE }).doc;
}
function proposal(docId: string) {
  const res = apply(docId, [
    { op: "set_props", id: "nd_title", props: { text: "Ship faster" } },
    { op: "set_props", id: "nd_card", props: { x: 400 } },
  ]);
  expect(res).toMatchObject({ ok: true, code: "OK" });
  const review = (res.data as { reviewDiff: ReviewDiffItem }).reviewDiff;
  const hunk = (id: string) => review.hunks!.find((h) => h.after.includes(`"id":"${id}"`))!;
  return { res, review, title: hunk("nd_title"), card: hunk("nd_card") };
}

describe("#6 AI design changes stay pending until accepted", () => {
  it("design_apply_ops keeps the official body (and its export) as the original; the After is the pending proposal", async () => {
    const doc = designDoc();
    const head0 = headOf(doc.id);
    const { review } = proposal(doc.id);
    expect(docOf(doc.id).content).toBe(ORIGINAL);
    expect(await liveBody(doc.id)).toBe(ORIGINAL);
    expect(svgOf(await liveBody(doc.id))).toBe(svgOf(ORIGINAL));
    expect(svgOf(await liveBody(doc.id))).not.toContain("Ship faster");
    const stored = reviewOf(review.id);
    expect(stored).toMatchObject({ status: "pending", pendingApply: true, beforeText: ORIGINAL });
    expect(parseScene(stored.afterText).scene.nodes.get("nd_title")).toMatchObject({ text: "Ship faster" });
    expect(stored.hunks).toHaveLength(2);
    // the automatic pre-AI snapshot is kept; nothing new became the official head
    expect(stored.baseVersionId).toBe(head0);
    expect(headOf(doc.id)).toBe(head0);
  });

  it("rejecting a hunk writes nothing: body, head and export stay the original", async () => {
    const doc = designDoc();
    const { review, title } = proposal(doc.id);
    const head = headOf(doc.id);
    const r = await decide(review, title, "reject");
    expect(r.status).toBe(200);
    expect(docOf(doc.id).content).toBe(ORIGINAL);
    expect(headOf(doc.id)).toBe(head);
    expect(reviewOf(review.id).hunks!.find((h) => h.id === title.id)!.status).toBe("rejected");
    expect(svgOf(await liveBody(doc.id))).toBe(svgOf(ORIGINAL));
  });

  it("accepting a hunk writes exactly that entity atomically into the official scene, as a new version", async () => {
    const doc = designDoc();
    const { review, title } = proposal(doc.id);
    const head = headOf(doc.id);
    const r = await decide(review, title, "accept");
    expect(r.status).toBe(200);
    const live = parseScene(docOf(doc.id).content).scene;
    expect(live.nodes.get("nd_title")).toMatchObject({ text: "Ship faster" });
    expect(live.nodes.get("nd_card")).toMatchObject({ x: 40 }); // still pending → not written
    expect(headOf(doc.id)).not.toBe(head);
    const versions = srv.store.vault!.listVersions(doc.id);
    expect(versions.some((v) => v.id === head)).toBe(true); // pre-accept snapshot retained
    const after = reviewOf(review.id);
    expect(after.hunks!.find((h) => h.id === title.id)!.status).toBe("accepted");
    expect(after.status).toBe("pending");
  });

  it("accept after a concurrent edit to the same entity → 409 DIFF_STALE, nothing written; other entities still accept", async () => {
    const doc = designDoc();
    const { review, title, card } = proposal(doc.id);
    const mine = serializeScene(
      (() => {
        const s = parseScene(ORIGINAL).scene;
        s.nodes.set("nd_title", { ...s.nodes.get("nd_title")!, text: "Mine" } as never);
        return s;
      })(),
    );
    const p = await fetch(`${srv.baseUrl}/api/docs/${doc.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: mine, baseFingerprint: docContentFingerprint(ORIGINAL) }),
    });
    expect(p.status).toBe(200);
    const head = headOf(doc.id);
    const r = await decide(review, title, "accept");
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(docOf(doc.id).content).toBe(mine);
    expect(headOf(doc.id)).toBe(head);
    expect(reviewOf(review.id).hunks!.find((h) => h.id === title.id)!.status).toBe("pending");
    // the card was not touched concurrently: accepting it merges onto the user's edit
    expect((await decide(review, card, "accept")).status).toBe(200);
    const live = parseScene(docOf(doc.id).content).scene;
    expect(live.nodes.get("nd_title")).toMatchObject({ text: "Mine" });
    expect(live.nodes.get("nd_card")).toMatchObject({ x: 400 });
  });

  it("a hunk that depends on a not-accepted one (image node without its asset) is refused (409) without writing", async () => {
    const doc = designDoc();
    const png = Buffer.from(encodePngRgba({ data: new Uint8ClampedArray(16).fill(200), width: 2, height: 2 }));
    const att = saveUploadedAttachment(srv.store, { name: "a.png", mimeType: "image/png", dataBase64: png.toString("base64") }).attachment;
    recordAttachmentSource(srv.store.dataDir, path.basename(att.localPath!), { docId: doc.id });
    const res = apply(doc.id, [
      { op: "add_asset", asset: { id: "as_pic", attachmentId: att.id, name: "a.png", mime: "image/png", w: 2, h: 2 } },
      { op: "create_node", node: { id: "nd_pic", type: "image", parentId: "nd_frame", assetId: "as_pic", w: 20, h: 20 } },
      { op: "create_page", page: { id: "pg_2", name: "Mobile" } },
    ]);
    expect(res.ok).toBe(true);
    const review = (res.data as { reviewDiff: ReviewDiffItem }).reviewDiff;
    const nodeHunk = review.hunks!.find((h) => h.after.includes('"id":"nd_pic"'))!;
    const assetHunk = review.hunks!.find((h) => h.after.startsWith('{"t":"asset"'))!;
    expect(nodeHunk.id).not.toBe(assetHunk.id);
    const head = headOf(doc.id);
    const r = await decide(review, nodeHunk, "accept");
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(docOf(doc.id).content).toBe(ORIGINAL);
    expect(headOf(doc.id)).toBe(head);
    expect(reviewOf(review.id).hunks!.find((h) => h.id === nodeHunk.id)!.status).toBe("pending");
    // asset first, then the node: both land
    expect((await decide(review, assetHunk, "accept")).status).toBe(200);
    expect((await decide(review, nodeHunk, "accept")).status).toBe(200);
    expect(parseScene(docOf(doc.id).content).scene.nodes.get("nd_pic")).toMatchObject({ assetId: "as_pic" });
  });

  it("whole-review resolve: revert writes nothing; accept applies every pending hunk at once", async () => {
    const a = designDoc();
    const pa = proposal(a.id);
    const head = headOf(a.id);
    expect((await post(`/api/reviews/${pa.review.id}/resolve`, { action: "revert" })).status).toBe(200);
    expect(docOf(a.id).content).toBe(ORIGINAL);
    expect(headOf(a.id)).toBe(head);
    expect(reviewOf(pa.review.id).status).toBe("reverted");

    const b = designDoc();
    const pb = proposal(b.id);
    expect((await post(`/api/reviews/${pb.review.id}/resolve`, { action: "accept" })).status).toBe(200);
    const live = parseScene(docOf(b.id).content).scene;
    expect(live.nodes.get("nd_title")).toMatchObject({ text: "Ship faster" });
    expect(live.nodes.get("nd_card")).toMatchObject({ x: 400 });
    expect(reviewOf(pb.review.id).status).toBe("accepted");
  });

  it("image docs: the edit layers are not materialised while pending; accept materialises them against the same bitmap", async () => {
    const png = Buffer.from(encodePngRgba({ data: new Uint8ClampedArray(300 * 200 * 4).fill(200), width: 300, height: 200 }));
    const att = saveUploadedAttachment(srv.store, { name: "shot.png", mimeType: "image/png", dataBase64: png.toString("base64") }).attachment;
    const id = "doc_shot_pending";
    srv.store.mutate("img_doc", (snap) => {
      snap.docs.push({
        id, title: "shot.png", kind: "file", content: "", ownerId: snap.me.id, visibility: "private", grants: [], parentId: null,
        fileAttachmentId: att.id, fileUrl: att.url, fileMime: "image/png", fileName: "shot.png", fileSizeBytes: att.sizeBytes,
        createdAt: Date.now(), updatedAt: Date.now(),
      } as never);
    });
    const res = apply(id, [{ op: "create_node", node: { id: "nd_note", type: "rect", parentId: IMAGE_FRAME_ID, x: 10, y: 20, w: 30, h: 40 } }]);
    expect(res).toMatchObject({ ok: true, code: "OK" });
    expect(docOf(id).content).toBe("");
    const review = (res.data as { reviewDiff: ReviewDiffItem }).reviewDiff;
    expect((await decide(review, review.hunks![0]!, "accept")).status).toBe(200);
    const live = parseScene(docOf(id).content).scene;
    expect(live.mode).toBe("image");
    expect(live.nodes.has("nd_note")).toBe(true);
    expect([...live.assets.values()][0]!.attachmentId).toBe(att.id);
  });
});

describe("#6 no write-first bypass", () => {
  it("doc_edit on a design doc is refused (use design_apply_ops); the body stays the original", () => {
    const doc = designDoc();
    const res = invokeRegisteredTool(srv.store, { tool: "doc_edit", botId: BOT, args: { docId: doc.id, content: SCENE.replace("Hello", "Hijack") } });
    expect(res).toMatchObject({ ok: false, code: "BAD_OPS" });
    expect(docOf(doc.id).content).toBe(ORIGINAL);
    expect(srv.store.getSnapshotReadOnly().reviewDiffs.filter((r) => r.docId === doc.id)).toHaveLength(0);
  });
});
