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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-design-r5-"));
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

function lockedProject(): string {
  store.mutate("proj", (snap) => {
    snap.projects.push({
      id: "proj_locked", name: "Locked", ownerId: snap.me.id, memberUserIds: [], memberBotIds: [], createdAt: Date.now(),
      contentPolicy: { allowMemberDocEdit: false, allowMemberSheetWrite: false, allowMemberMiniAppWrite: false, allowMemberExport: true, allowExternalShare: false },
    } as never);
  });
  return "proj_locked";
}
/** a friend's design shared with me read-only, carrying a pending AI proposal */
function readOnlyMemberCopy(src: DocItem, review: ReviewDiffItem): { doc: DocItem; review: ReviewDiffItem } {
  store.mutate("ro_member", (snap) => {
    snap.docs.push({
      ...structuredClone(snap.docs.find((d) => d.id === src.id)!), id: "doc_ro_member", ownerId: "u_friend", ownerName: "Mia", isRemoteShared: true, visibility: "shared",
      grants: [{ id: "gr_ro", targetKind: "friend", targetId: snap.me.id, targetName: snap.me.name, access: "read" }],
    } as DocItem);
    const r = structuredClone(snap.reviewDiffs.find((x) => x.id === review.id)!);
    r.id = "rv_ro_member";
    r.docId = "doc_ro_member";
    r.hunks = r.hunks!.map((h) => ({ ...h, id: h.id.replace(review.id, "rv_ro_member") }));
    snap.reviewDiffs.unshift(r);
  });
  return { doc: docOf("doc_ro_member"), review: reviewOf("rv_ro_member") };
}

/* ---------------------------------------------------------------- #1 reject + project policy */
describe("#1 rejecting a pending proposal in a locked project needs approval like accepting it", () => {
  async function lockedProposal() {
    const pid = lockedProject();
    const created = handleAssetAndStudioMutations(store).createDoc({ title: "Locked", kind: "design", content: SCENE }).doc;
    const { doc, review } = await proposal(TWO_EDITS, created);
    store.mutate("lock", (snap) => {
      snap.docs.find((d) => d.id === doc.id)!.projectId = pid;
    });
    return { doc, review };
  }

  it("whole revert: approval card, nothing changes", async () => {
    const { doc, review } = await lockedProposal();
    const before = state(doc.id, review.id);
    const r = await call("POST", `/api/reviews/${review.id}/resolve`, { action: "revert" });
    expect(r.json).toMatchObject({ ok: false, code: "PROJECT_CONTENT_POLICY" });
    expect(r.json.actionCard).toBeTruthy();
    expect(state(doc.id, review.id)).toBe(before);
    expect(reviewOf(review.id).status).toBe("pending");
  });

  it("per-hunk reject and batch reject: approval card, nothing changes", async () => {
    const { doc, review } = await lockedProposal();
    const before = state(doc.id, review.id);
    const one = await call("POST", `/api/reviews/${review.id}/hunks/${encodeURIComponent(review.hunks![0]!.id)}`, { decision: "reject" });
    expect(one.json).toMatchObject({ ok: false, code: "PROJECT_CONTENT_POLICY" });
    const batch = await call("POST", `/api/reviews/${review.id}/hunks-batch`, { decision: "reject", hunkIds: review.hunks!.map((h) => h.id) });
    expect(batch.json).toMatchObject({ ok: false, code: "PROJECT_CONTENT_POLICY" });
    expect(batch.json.actionCard).toBeTruthy();
    expect(state(doc.id, review.id)).toBe(before);
  });

  it("a write-first (already applied) design review in a locked project: whole revert and per-hunk reject need approval too", async () => {
    const pid = lockedProject();
    const created = handleAssetAndStudioMutations(store).createDoc({ title: "Applied", kind: "design", content: SCENE }).doc;
    const { doc, review } = await proposal(TWO_EDITS, created);
    store.mutate("write_first", (snap) => {
      const r = snap.reviewDiffs.find((x) => x.id === review.id)!;
      r.pendingApply = false;
      const d = snap.docs.find((x) => x.id === doc.id)!;
      d.content = r.afterText;
      d.projectId = pid;
    });
    const before = state(doc.id, review.id);
    const whole = await call("POST", `/api/reviews/${review.id}/resolve`, { action: "revert" });
    expect(whole.json).toMatchObject({ ok: false, code: "PROJECT_CONTENT_POLICY" });
    const one = await call("POST", `/api/reviews/${review.id}/hunks/${encodeURIComponent(review.hunks![0]!.id)}`, { decision: "reject" });
    expect(one.json).toMatchObject({ ok: false, code: "PROJECT_CONTENT_POLICY" });
    expect((await call("POST", `/api/reviews/${review.id}/resolve`, { action: "revert" }, LAN)).status).toBe(401);
    expect(state(doc.id, review.id)).toBe(before);
  });

  it("an unlocked project still rejects normally (body untouched, review reverted)", async () => {
    const { doc, review } = await proposal(TWO_EDITS);
    const content0 = docOf(doc.id).content;
    const r = await call("POST", `/api/reviews/${review.id}/resolve`, { action: "revert" });
    expect(r.json.ok).toBe(true);
    expect(docOf(doc.id).content).toBe(content0);
    expect(reviewOf(review.id).status).toBe("reverted");
  });
});

/* ---------------------------------------------------------------- #3 existing asset dependency */
describe("#3 a batch that reuses an existing asset record checks its attachment too", () => {
  it("the asset's file is gone → 409 DEPENDENCY_MISSING, zero writes; with the file present the same batch lands", async () => {
    for (const removeFile of [true, false]) {
      const png = Buffer.from(encodePngRgba({ data: new Uint8ClampedArray(16).fill(90), width: 2, height: 2 }));
      const att = saveUploadedAttachment(store, { name: "pic.png", mimeType: "image/png", dataBase64: png.toString("base64") }).attachment;
      const asset = `{"t":"asset","id":"as_old","attachmentId":"${att.id}","name":"pic.png","mime":"image/png","w":2,"h":2}`;
      const withAsset = SCENE.replace('{"t":"end"}', `${asset}\n{"t":"end"}`);
      const created = handleAssetAndStudioMutations(store).createDoc({ title: "Assets", kind: "design", content: withAsset }).doc;
      recordAttachmentSource(tmpDir, path.basename(att.localPath!), { docId: created.id });
      expect(docOf(created.id).content).toContain('"id":"as_old"');
      const { doc, review } = await proposal(
        [{ op: "create_node", node: { id: "nd_pic2", type: "image", parentId: "nd_a", name: "Pic", x: 0, y: 0, w: 2, h: 2, fills: [], assetId: "as_old" } }],
        created,
      );
      if (removeFile) fs.rmSync(att.localPath!, { force: true });
      const before = state(doc.id, review.id);
      const r = await call("POST", `/api/reviews/${review.id}/hunks-batch`, { decision: "accept", hunkIds: review.hunks!.map((h) => h.id) });
      if (removeFile) {
        expect(r.status).toBe(409);
        expect(r.json).toMatchObject({ code: "DEPENDENCY_MISSING", ids: [att.id] });
        expect(state(doc.id, review.id)).toBe(before);
        // the whole-review accept goes through the same check
        expect((await call("POST", `/api/reviews/${review.id}/resolve`, { action: "accept" })).status).toBe(409);
        expect(state(doc.id, review.id)).toBe(before);
      } else {
        expect(r.status).toBe(200);
        expect(docOf(doc.id).content).toContain('"id":"nd_pic2"');
      }
    }
  });
});

/* ---------------------------------------------------------------- #4 full WebP decode */
describe("#4 lossless WebP revisions are fully decoded before anything is written", () => {
  it("real libwebp lossless samples (palette, predictor, cache, back-references, alpha) decode with their size", () => {
    for (const [name, s] of Object.entries(VP8L_VALID)) {
      expect(verifyLosslessWebp(Buffer.from(s.b64, "base64")), name).toEqual({ ok: true, w: s.w, h: s.h });
    }
  });

  it("corrupted 1×1 streams that libwebp refuses (header and container intact) are BAD_IMAGE", () => {
    for (const b64 of VP8L_CORRUPT_1x1) {
      expect(verifyLosslessWebp(Buffer.from(b64, "base64")), b64).toMatchObject({ ok: false, code: "BAD_IMAGE" });
    }
  });

  it("a header claiming more pixels than the decode budget is TOO_LARGE without allocating it", () => {
    // VP8L 16384×16384, no transform, then nothing: refused by the pixel budget before any pixel is read
    const side = IMAGE_REVISION_LIMITS.maxSide;
    const bits = (side - 1) | ((side - 1) << 14);
    const l = Buffer.alloc(6);
    l[0] = 0x2f;
    l.writeUInt32LE(bits >>> 0, 1);
    const chunk = Buffer.concat([Buffer.from("VP8L"), Buffer.alloc(4), l]);
    chunk.writeUInt32LE(l.length, 4);
    const riff = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), chunk]);
    riff.writeUInt32LE(riff.length - 8, 4);
    const t0 = performance.now();
    expect(verifyLosslessWebp(riff)).toMatchObject({ ok: false, code: "TOO_LARGE" });
    expect(performance.now() - t0).toBeLessThan(200);
  });

  it("the revision route refuses a corrupted stream with zero writes and accepts a real one", async () => {
    const original = Buffer.from(VP8L_VALID["pal40.webp"]!.b64, "base64");
    const att = saveUploadedAttachment(store, { name: "p.webp", mimeType: "image/webp", dataBase64: original.toString("base64") }).attachment;
    const id = "doc_img_r5";
    store.mutate("img_doc", (snap) => {
      snap.docs.push({
        id, title: "p.webp", kind: "file", content: "", ownerId: snap.me.id, visibility: "private", grants: [], parentId: null,
        fileAttachmentId: att.id, fileUrl: att.url, fileMime: "image/webp", fileName: "p.webp", fileSizeBytes: att.sizeBytes, createdAt: Date.now(), updatedAt: Date.now(),
      } as never);
    });
    await new Promise((r) => setTimeout(r, 50));
    const files = () => fs.readdirSync(path.join(tmpDir, "attachments")).length;
    const snap0 = JSON.stringify({ doc: docOf(id), versions: store.vault!.listVersions(id).length, files: files() });
    for (const b64 of VP8L_CORRUPT_1x1) {
      const r = await call("POST", `/api/docs/${id}/image-revision`, { mime: "image/webp", dataBase64: b64, baseVersionId: headOf(id) });
      expect(r.status).toBe(400);
      expect(r.json.code).toBe("BAD_IMAGE");
    }
    expect(JSON.stringify({ doc: docOf(id), versions: store.vault!.listVersions(id).length, files: files() })).toBe(snap0);
    const good = VP8L_VALID["repeat6.webp"]!;
    const ok = await call("POST", `/api/docs/${id}/image-revision`, { mime: "image/webp", dataBase64: good.b64, baseVersionId: headOf(id) });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ ok: true, width: good.w, height: good.h });
  });
});

/* ---------------------------------------------------------------- #2 ancestor swap after listing */
describe("#2 font scan: traversal is bound to the verified directory, not to a re-resolved path", () => {
  function sfnt(family: string): Buffer {
    const str = Buffer.from(family, "utf16le").swap16();
    const nameHeader = 6 + 12;
    const nameLen = nameHeader + str.length;
    const dirLen = 12 + 16;
    const buf = Buffer.alloc(dirLen + nameLen);
    buf.writeUInt32BE(0x00010000, 0);
    buf.writeUInt16BE(1, 4);
    buf.write("name", 12, "latin1");
    buf.writeUInt32BE(dirLen, 20);
    buf.writeUInt32BE(nameLen, 24);
    buf.writeUInt16BE(1, dirLen + 2);
    buf.writeUInt16BE(nameHeader, dirLen + 4);
    const q = dirLen + 6;
    buf.writeUInt16BE(3, q);
    buf.writeUInt16BE(1, q + 2);
    buf.writeUInt16BE(0x409, q + 4);
    buf.writeUInt16BE(1, q + 6);
    buf.writeUInt16BE(str.length, q + 8);
    str.copy(buf, dirLen + nameHeader);
    return buf;
  }

  it("an ancestor swapped for a symlink after the listing and before the child is registered: nothing outside is read", async () => {
    const root = mk("tp-fonts-anc-");
    const outside = mk("tp-fonts-anc-out-");
    fs.mkdirSync(path.join(root, "A", "Sub"), { recursive: true });
    fs.writeFileSync(path.join(root, "A", "Sub", "Inter.otf"), sfnt("Inter"));
    fs.writeFileSync(path.join(root, "A", "Geist.ttf"), sfnt("Geist"));
    fs.mkdirSync(path.join(outside, "Sub"));
    fs.writeFileSync(path.join(outside, "Sub", "Secret.ttf"), sfnt("Secret Family"));
    fs.writeFileSync(path.join(outside, "Geist.ttf"), sfnt("Outside Geist"));
    const listed: string[] = [];
    const out = await listSystemFontFamilies([{ anchor: root, rel: "" }], {
      hooks: {
        afterReadDir: (dir) => {
          listed.push(path.basename(dir));
          if (path.basename(dir) === "A" && !fs.lstatSync(dir).isSymbolicLink()) {
            fs.renameSync(dir, `${dir}_old`);
            fs.symlinkSync(outside, dir);
          }
        },
      },
    });
    expect(listed).toContain("A");
    expect(out.families).not.toContain("Secret Family");
    expect(out.families).not.toContain("Outside Geist");
  });

  it("the root's own path swapped right after it was anchored: nothing outside is read", async () => {
    const base = mk("tp-fonts-root-");
    const outside = mk("tp-fonts-root-out-");
    fs.mkdirSync(path.join(base, "Fonts"));
    fs.writeFileSync(path.join(base, "Fonts", "Good.ttf"), sfnt("Good"));
    fs.writeFileSync(path.join(outside, "Bad.ttf"), sfnt("Secret Family"));
    let swapped = false;
    const out = await listSystemFontFamilies([{ anchor: base, rel: "Fonts" }], {
      hooks: {
        beforeReadDir: (dir) => {
          if (swapped) return;
          swapped = true;
          fs.renameSync(dir, `${dir}_old`);
          fs.symlinkSync(outside, dir);
        },
      },
    });
    expect(out.families).not.toContain("Secret Family");
  });

  it("an untouched tree is scanned completely and the process cwd is restored", async () => {
    const root = mk("tp-fonts-plain-");
    fs.mkdirSync(path.join(root, "A", "B"), { recursive: true });
    fs.writeFileSync(path.join(root, "One.ttf"), sfnt("One"));
    fs.writeFileSync(path.join(root, "A", "Two.otf"), sfnt("Two"));
    fs.writeFileSync(path.join(root, "A", "B", "Three.ttf"), sfnt("Three"));
    const cwd = process.cwd();
    const out = await listSystemFontFamilies([{ anchor: root, rel: "" }]);
    expect(out.families).toEqual(["One", "Three", "Two"]);
    expect(process.cwd()).toBe(cwd);
  });
});
