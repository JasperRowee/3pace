import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import type { Bot, DocItem, FileContextCapsule, InlineDiffHunk } from "@3pace/shared";
import { toLegacyCapsule } from "@3pace/shared";
import { encodePngRgba, IMAGE_FRAME_ID, parseScene } from "@3pace/canvas-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { saveUploadedAttachment } from "../attachments.ts";
import { recordAttachmentSource } from "../runtime/pdf-export-access.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";
import { normalizeIncomingContextCapsule, renderDocSelectionForBot } from "../tool-doc-ops.ts";

/**
 * Track 5 · Astra rework (server):
 *  #2 per-hunk review revert on a design never saves a scene with dangling references (dependent entities share a
 *     hunk; anything else that would orphan / drop an entity is refused atomically with DIFF_STALE);
 *  #3 image revisions run the project content policy, REQUIRE the editing session's base version and fully decode
 *     the PNG (truncated / inconsistent data is refused; the current attachment + version stay);
 *  #5 image file docs join the structured design write-back: capsule head stamping (read ACL), bot selection text,
 *     read_doc summary and reviewable design_apply_ops on the image's edit layers.
 */
const BOT = "bot_design_rework";
let dataDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-design-rework-"));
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
  '{"t":"node","id":"nd_card","type":"rect","parentId":"nd_frame","z":"k","name":"Card","x":40,"y":120,"w":300,"h":200,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#f4f4f4","alpha":1}],"radius":[12,12,12,12]}',
  '{"t":"end"}',
].join("\n");

const docOf = (id: string): DocItem => srv.store.getSnapshotReadOnly().docs.find((d) => d.id === id)!;
const headOf = (id: string): string | null => srv.store.vault?.getHead(id)?.versionId ?? null;
const apply = (docId: string, ops: unknown[], extra: Record<string, unknown> = {}) =>
  invokeRegisteredTool(srv.store, { tool: "design_apply_ops", botId: BOT, ...extra, args: { docId, baseVersionId: headOf(docId), ops } });
const post = (p: string, body: unknown) =>
  fetch(`${srv.baseUrl}${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function pngBytes(w: number, h: number): Buffer {
  return Buffer.from(encodePngRgba({ data: new Uint8ClampedArray(w * h * 4).fill(200), width: w, height: h }));
}

function designDoc(): DocItem {
  return handleAssetAndStudioMutations(srv.store).createDoc({ title: "Landing", kind: "design", content: SCENE }).doc;
}

describe("#2 per-hunk revert never saves dangling references", () => {
  it("a new artboard and its children are ONE hunk; rejecting it restores a valid scene", async () => {
    const doc = designDoc();
    const res = apply(doc.id, [
      { op: "create_node", node: { id: "nd_new", type: "frame", parentId: "pg_1", x: 1600, w: 390, h: 844 } },
      { op: "create_node", node: { id: "nd_kid", type: "rect", parentId: "nd_new", w: 10, h: 10 } },
    ]);
    expect(res.ok).toBe(true);
    const hunks = (res.data as { reviewDiff: { id: string; hunks: InlineDiffHunk[] } }).reviewDiff;
    const withFrame = hunks.hunks.find((h) => h.after.includes('"id":"nd_new"'))!;
    expect(withFrame.after).toContain('"id":"nd_kid"');
    const r = await post(`/api/reviews/${hunks.id}/hunks/${encodeURIComponent(withFrame.id)}`, { decision: "reject" });
    expect(r.status).toBe(200);
    const live = parseScene(docOf(doc.id).content);
    expect(live.report).toMatchObject({ orphans: [], dropped: [] });
    expect(live.scene.nodes.has("nd_new")).toBe(false);
    expect(live.scene.nodes.has("nd_kid")).toBe(false);
  });

  it("an image node whose asset hunk was rejected can never be accepted alone (409, nothing written)", async () => {
    const doc = designDoc();
    const att = saveUploadedAttachment(srv.store, { name: "a.png", mimeType: "image/png", dataBase64: pngBytes(2, 2).toString("base64") }).attachment;
    recordAttachmentSource(srv.store.dataDir, path.basename(att.localPath!), { docId: doc.id });
    const res = apply(doc.id, [
      { op: "add_asset", asset: { id: "as_pic", attachmentId: att.id, name: "a.png", mime: "image/png", w: 2, h: 2 } },
      { op: "create_node", node: { id: "nd_pic", type: "image", parentId: "nd_frame", assetId: "as_pic", w: 20, h: 20 } },
      // an unrelated page sits between the image node and the asset line: they cannot share a contiguous hunk
      { op: "create_page", page: { id: "pg_2", name: "Mobile" } },
    ]);
    expect(res.ok).toBe(true);
    const review = (res.data as { reviewDiff: { id: string; hunks: InlineDiffHunk[] } }).reviewDiff;
    const assetHunk = review.hunks.find((h) => h.after.startsWith('{"t":"asset"'))!;
    expect(assetHunk.after).not.toContain('"t":"node"');
    const before = docOf(doc.id).content;
    const versions = srv.store.vault!.listVersions(doc.id).length;
    // pending proposal (round 3 #6): rejecting the asset alone writes nothing, so it cannot orphan anything …
    const r = await post(`/api/reviews/${review.id}/hunks/${encodeURIComponent(assetHunk.id)}`, { decision: "reject" });
    expect(r.status).toBe(200);
    expect(docOf(doc.id).content).toBe(before);
    expect(srv.store.vault!.listVersions(doc.id).length).toBe(versions);
    // … and the image node can then never be accepted without its bitmap: refused, nothing written
    const nodeHunk = review.hunks.find((h) => h.after.includes('"id":"nd_pic"'))!;
    const acc = await post(`/api/reviews/${review.id}/hunks/${encodeURIComponent(nodeHunk.id)}`, { decision: "accept" });
    expect(acc.status).toBe(409);
    expect(await acc.json()).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(docOf(doc.id).content).toBe(before);
    expect(srv.store.vault!.listVersions(doc.id).length).toBe(versions);
    expect(srv.store.getSnapshotReadOnly().reviewDiffs.find((x) => x.id === review.id)!.hunks!.find((h) => h.id === nodeHunk.id)!.status).toBe("pending");
    expect(parseScene(docOf(doc.id).content).scene.assets.has("as_pic")).toBe(false);
  });
});

describe("#3 image revision: project policy, mandatory base, full decode", () => {
  function imageDoc(projectId?: string): DocItem {
    const png = pngBytes(1, 1);
    const att = saveUploadedAttachment(srv.store, { name: "photo.png", mimeType: "image/png", dataBase64: png.toString("base64") }).attachment;
    const id = `doc_img_${Math.random().toString(36).slice(2, 8)}`;
    srv.store.mutate("img_doc", (snap) => {
      snap.docs.push({
        id, title: "photo.png", kind: "file", content: "", ownerId: snap.me.id, visibility: projectId ? "shared" : "private", grants: [], parentId: null,
        ...(projectId ? { projectId } : {}),
        fileAttachmentId: att.id, fileUrl: att.url, fileMime: "image/png", fileName: "photo.png", fileSizeBytes: att.sizeBytes,
        createdAt: Date.now(), updatedAt: Date.now(),
      } as never);
    });
    return docOf(id);
  }
  const revise = (docId: string, body: Record<string, unknown>) => post(`/api/docs/${encodeURIComponent(docId)}/image-revision`, body);
  const state = (docId: string) => JSON.stringify({ doc: docOf(docId), versions: srv.store.vault!.listVersions(docId).length, files: fs.readdirSync(path.join(dataDir, "attachments")).length });

  it("baseVersionId is required and must equal the head", async () => {
    const doc = imageDoc();
    const before = state(doc.id);
    const data = pngBytes(2, 2).toString("base64");
    const missing = await revise(doc.id, { mime: "image/png", dataBase64: data });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ code: "BASE_REQUIRED" });
    const stale = await revise(doc.id, { mime: "image/png", dataBase64: data, baseVersionId: "ver_stale" });
    expect(stale.status).toBe(409);
    expect(state(doc.id)).toBe(before);
    const ok = await revise(doc.id, { mime: "image/png", dataBase64: data, baseVersionId: headOf(doc.id) });
    expect(ok.status).toBe(200);
  });

  it("truncated or inconsistent PNG data is refused; the current attachment and version stay", async () => {
    const doc = imageDoc();
    const before = state(doc.id);
    const full = pngBytes(4, 4);
    const cut = full.subarray(0, full.length - 20);
    expect((await revise(doc.id, { mime: "image/png", dataBase64: cut.toString("base64"), baseVersionId: headOf(doc.id) })).status).toBe(400);
    // header claims 4×8 but the pixel stream only holds 4×4 (every CRC valid)
    const lying = Buffer.from(full);
    lying.writeUInt32BE(8, 20);
    lying.writeUInt32BE(zlib.crc32(lying.subarray(12, 29)) >>> 0, 29);
    const r = await revise(doc.id, { mime: "image/png", dataBase64: lying.toString("base64"), baseVersionId: headOf(doc.id) });
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ code: "BAD_IMAGE" });
    // trailing junk after IEND
    const junk = Buffer.concat([full, Buffer.from("<script>")]);
    expect((await revise(doc.id, { mime: "image/png", dataBase64: junk.toString("base64"), baseVersionId: headOf(doc.id) })).status).toBe(400);
    expect(state(doc.id)).toBe(before);
  });

  it("a project content policy that forbids doc edits returns an approval card and writes nothing", async () => {
    srv.store.mutate("proj", (snap) => {
      snap.projects.push({
        id: "proj_locked", name: "Locked", ownerId: snap.me.id, memberUserIds: [], memberBotIds: [], createdAt: Date.now(),
        contentPolicy: { allowMemberDocEdit: false, allowMemberSheetWrite: false, allowMemberMiniAppWrite: false, allowMemberExport: true, allowExternalShare: false },
      } as never);
    });
    const doc = imageDoc("proj_locked");
    const before = state(doc.id);
    const r = await revise(doc.id, { mime: "image/png", dataBase64: pngBytes(2, 2).toString("base64"), baseVersionId: headOf(doc.id) });
    const body = (await r.json()) as Record<string, unknown>;
    expect(body.ok).toBe(false);
    expect(JSON.stringify(body)).toContain("PROJECT_CONTENT_POLICY");
    expect(body.actionCard).toBeTruthy();
    expect(state(doc.id)).toBe(before);
  });

  it("a saved revision burns the edit layers in: content is cleared, file is PNG", async () => {
    const doc = imageDoc();
    srv.store.mutate("layers", (snap) => {
      snap.docs.find((d) => d.id === doc.id)!.content = '{"v":1,"kind":"3pace-design","mode":"image","meta":{}}\n{"t":"end"}';
    });
    await new Promise((r) => setTimeout(r, 50)); // let the vault's async baseline backfill settle the head
    const r = await revise(doc.id, { mime: "image/png", dataBase64: pngBytes(3, 3).toString("base64"), baseVersionId: headOf(doc.id) });
    expect(r.status).toBe(200);
    expect(docOf(doc.id)).toMatchObject({ content: "", fileMime: "image/png" });
    expect(docOf(doc.id).fileName).toMatch(/\.png$/);
  });
});

describe("#5 image docs: AI selection → reviewable design_apply_ops write-back", () => {
  function imageDoc(content = "", mime = "image/png"): DocItem {
    const att = saveUploadedAttachment(srv.store, { name: "shot.png", mimeType: "image/png", dataBase64: pngBytes(300, 200).toString("base64") }).attachment;
    const id = `doc_shot_${Math.random().toString(36).slice(2, 8)}`;
    srv.store.mutate("img_doc", (snap) => {
      snap.docs.push({
        id, title: "shot.png", kind: "file", content, ownerId: snap.me.id, visibility: "private", grants: [], parentId: null,
        fileAttachmentId: att.id, fileUrl: att.url, fileMime: mime, fileName: mime === "image/png" ? "shot.png" : "shot.pdf", fileSizeBytes: att.sizeBytes,
        createdAt: Date.now(), updatedAt: Date.now(),
      } as never);
    });
    return docOf(id);
  }
  const capsuleFor = (doc: DocItem): FileContextCapsule =>
    toLegacyCapsule({
      v: 1, editorKind: "design", targetId: doc.id, source: "doc", title: doc.title, baseVersionId: "ver_client",
      anchor: { kind: "nodes", nodeIds: [], pageId: "pg_image", frameId: IMAGE_FRAME_ID, mask: { bbox: { x: 10, y: 20, w: 30, h: 40 } } },
      excerpt: "", label: "",
    });

  it("design_apply_ops proposes the image's layers as a reviewable change; rejecting keeps the plain image", async () => {
    const doc = imageDoc();
    const res = apply(doc.id, [{ op: "create_node", node: { id: "nd_note", type: "rect", parentId: IMAGE_FRAME_ID, x: 10, y: 20, w: 30, h: 40 } }]);
    expect(res).toMatchObject({ ok: true, code: "OK" });
    const live = docOf(doc.id);
    expect(live.fileAttachmentId).toBe(doc.fileAttachmentId); // the bitmap itself is untouched
    expect(live.content).toBe(""); // pending (round 3 #6): the layers are not materialised before accept
    const review = (res.data as { reviewDiff: { id: string; afterText: string; hunks: InlineDiffHunk[] } }).reviewDiff;
    const parsed = parseScene(review.afterText);
    expect(parsed.scene.mode).toBe("image");
    expect(parsed.scene.nodes.get(IMAGE_FRAME_ID)).toMatchObject({ w: 300, h: 200 });
    expect([...parsed.scene.assets.values()][0]!.attachmentId).toBe(doc.fileAttachmentId);
    expect(parsed.scene.nodes.has("nd_note")).toBe(true);
    expect(review.hunks).toHaveLength(1);
    const r = await post(`/api/reviews/${review.id}/hunks/${encodeURIComponent(review.hunks[0]!.id)}`, { decision: "reject" });
    expect(r.status).toBe(200);
    expect(docOf(doc.id).content).toBe("");
  });

  it("a stale base, a non-image file and foreign text content are refused without writing", () => {
    const doc = imageDoc();
    expect(invokeRegisteredTool(srv.store, { tool: "design_apply_ops", botId: BOT, args: { docId: doc.id, baseVersionId: "ver_x", ops: [{ op: "create_node", node: { id: "nd_y", type: "rect", parentId: IMAGE_FRAME_ID } }] } })).toMatchObject({ ok: false, code: "DIFF_STALE" });
    const pdf = imageDoc("", "application/pdf");
    expect(apply(pdf.id, [])).toMatchObject({ ok: false, code: "BAD_OPS" });
    const busy = imageDoc("some notes the user typed");
    expect(apply(busy.id, [{ op: "create_node", node: { id: "nd_x", type: "rect", parentId: IMAGE_FRAME_ID } }])).toMatchObject({ ok: false, code: "IMAGE_CONTENT_IN_USE" });
    expect(docOf(busy.id).content).toBe("some notes the user typed");
    expect(docOf(doc.id).content).toBe("");
  });

  it("a caller who may not write someone else's image gets an approval card", () => {
    const doc = imageDoc();
    srv.store.mutate("foreign", (snap) => {
      const d = snap.docs.find((x) => x.id === doc.id)!;
      d.ownerId = "u_friend";
      d.grants = [];
    });
    const r = apply(doc.id, [{ op: "create_node", node: { id: "nd_x", type: "rect", parentId: IMAGE_FRAME_ID } }], { callerUserId: "u_stranger" });
    expect(r.ok).toBe(false);
    expect(r.actionCard).toBeTruthy();
    expect(docOf(doc.id).content).toBe("");
  });

  it("capsule: the server stamps the image doc's head only for readers; the bot gets the write-back contract", () => {
    const doc = imageDoc();
    const lookup = (canRead: boolean) => ({ getDoc: (id: string) => (id === doc.id ? doc : undefined), headOf: () => "ver_head", canRead: () => canRead });
    const cap = normalizeIncomingContextCapsule(capsuleFor(doc), ["u_me"], lookup(true));
    expect(cap?.serverHeadVersionId).toBe("ver_head");
    const text = renderDocSelectionForBot(doc, cap)!;
    expect(text).toContain("design_apply_ops");
    expect(text).toContain(`docId="${doc.id}"`);
    expect(text).toContain('baseVersionId="ver_head"');
    expect(text).toContain(IMAGE_FRAME_ID);
    expect(text).toContain("x=10 y=20 w=30 h=40");
    const denied = normalizeIncomingContextCapsule(capsuleFor(doc), ["u_stranger"], lookup(false));
    expect(denied?.editor).toBeUndefined();
    expect(renderDocSelectionForBot(doc, denied)).toBeNull();
  });

  it("read_doc on an editable image returns the layer scene summary and head", () => {
    const doc = imageDoc();
    const res = invokeRegisteredTool(srv.store, { tool: "read_doc", botId: BOT, args: { docId: doc.id } });
    expect(res.ok).toBe(true);
    const design = (res.data as { design: { mode: string; headVersionId: string | null; pages: Array<{ frames: Array<{ id: string; w: number; h: number }> }> } }).design;
    expect(design.mode).toBe("image");
    expect(design.pages[0]!.frames[0]).toMatchObject({ id: IMAGE_FRAME_ID, w: 300, h: 200 });
    expect(design.headVersionId).toBe(headOf(doc.id));
  });
});
