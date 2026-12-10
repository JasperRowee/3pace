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
import { createRequestHandler, listSystemFontFamilies, systemFontRoots } from "../routes.ts";
import { MCP_SESSION_HEADER, issueMcpSessionToken } from "../runtime/mcp-session.ts";
import { RemoteAccessManager } from "../runtime/remote-access.ts";
import { recordAttachmentSource } from "../runtime/pdf-export-access.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Track 5 · Astra 6.2 closing round (server):
 *  #1 whole-review accept / reject of a pending design proposal goes through the same server identity, resource write
 *     ACL and project-policy / approval checks as a per-hunk decision; a refused caller changes nothing.
 *  #2 the font scan validates every path component from a trusted anchor (no ancestor symlink) and re-verifies each
 *     directory / file at the moment it is read (a directory swapped for a symlink mid-scan is never followed).
 *  #3 atomic batch accept of an explicit hunk scope (artboard + the hunks it depends on): ACL / policy checked; any
 *     missing dependency or stale hunk refuses the whole batch with zero writes.
 *  #4 image revisions: lossless WebP (VP8L) is a first-class revision format next to PNG; lossy / malformed WebP is
 *     refused; the original attachment stays and is restored with the previous version.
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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-design-r4-"));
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

describe("#1 whole-review resolve of a pending design proposal: same identity / ACL / policy as per-hunk", () => {
  it("unpaired LAN: 401; body, version and review state unchanged", async () => {
    const { doc, review } = await proposal(TWO_EDITS);
    const before = state(doc.id, review.id);
    for (const action of ["accept", "revert"]) {
      const r = await call("POST", `/api/reviews/${review.id}/resolve`, { action }, LAN);
      expect(r.status).toBe(401);
      expect(state(doc.id, review.id)).toBe(before);
    }
  });

  it("a bot session without write rights gets an approval card; nothing changes", async () => {
    const { doc, review } = await proposal(TWO_EDITS);
    const before = state(doc.id, review.id);
    const r = await call("POST", `/api/reviews/${review.id}/resolve`, { action: "accept" }, session(BOT_RO));
    expect(r.json.ok).toBe(false);
    expect(r.json.actionCard).toBeTruthy();
    expect(state(doc.id, review.id)).toBe(before);
  });

  it("a read-only member (friend's design shared read-only) cannot accept or reject the whole review", async () => {
    const mine = await proposal(TWO_EDITS);
    const { doc, review } = readOnlyMemberCopy(mine.doc, mine.review);
    const before = state(doc.id, review.id);
    for (const action of ["accept", "revert"]) {
      const r = await call("POST", `/api/reviews/${review.id}/resolve`, { action });
      expect(r.json.ok, action).toBe(false);
      expect(state(doc.id, review.id), action).toBe(before);
    }
  });

  it("a project policy forbidding doc edits: approval card on accept, zero writes", async () => {
    const pid = lockedProject();
    const created = handleAssetAndStudioMutations(store).createDoc({ title: "Locked", kind: "design", content: SCENE }).doc;
    // the AI proposal was made before the project locked down
    store.mutate("move", (snap) => {
      snap.docs.find((d) => d.id === created.id)!.projectId = undefined;
    });
    const { doc, review } = await proposal(TWO_EDITS, created);
    store.mutate("lock", (snap) => {
      snap.docs.find((d) => d.id === doc.id)!.projectId = pid;
    });
    const before = state(doc.id, review.id);
    const whole = await call("POST", `/api/reviews/${review.id}/resolve`, { action: "accept" });
    expect(whole.json).toMatchObject({ ok: false, code: "PROJECT_CONTENT_POLICY" });
    expect(whole.json.actionCard).toBeTruthy();
    // the per-hunk route enforces the same policy
    const one = await call("POST", `/api/reviews/${review.id}/hunks/${encodeURIComponent(review.hunks![0]!.id)}`, { decision: "accept" });
    expect(one.json).toMatchObject({ ok: false, code: "PROJECT_CONTENT_POLICY" });
    expect(state(doc.id, review.id)).toBe(before);
  });

  it("the owner (loopback) still accepts the whole proposal atomically", async () => {
    const { doc, review } = await proposal(TWO_EDITS);
    const r = await call("POST", `/api/reviews/${review.id}/resolve`, { action: "accept" });
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    expect(docOf(doc.id).content).toContain("A1-AI");
    expect(docOf(doc.id).content).toContain("B1-AI");
    expect(reviewOf(review.id).status).toBe("accepted");
  });
});

describe("#3 atomic batch accept of an explicit scope (artboard + its dependencies)", () => {
  const batch = (reviewId: string, body: unknown, headers: Record<string, string> = {}) => call("POST", `/api/reviews/${reviewId}/hunks-batch`, body, headers);

  it("accepts exactly the scope in ONE version; other artboards stay pending", async () => {
    const { doc, review } = await proposal(TWO_EDITS);
    const versions0 = store.vault!.listVersions(doc.id).length;
    const r = await batch(review.id, { decision: "accept", hunkIds: [hunkOf(review, "nd_a1").id] });
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    expect(docOf(doc.id).content).toContain("A1-AI");
    expect(docOf(doc.id).content).not.toContain("B1-AI");
    expect(store.vault!.listVersions(doc.id).length).toBe(versions0 + 1);
    expect(reviewOf(review.id).hunks!.map((h) => h.status).sort()).toEqual(["accepted", "pending"]);
  });

  it("an artboard whose new child is accepted without the artboard itself (missing dependency): whole batch refused, zero writes", async () => {
    const { doc, review } = await proposal([
      { op: "create_node", node: { id: "nd_c", type: "frame", parentId: "pg_1", name: "Artboard C", x: 500, y: 0, w: 200, h: 200, fills: [], clip: true, radius: [0, 0, 0, 0], preset: "free" } },
      { op: "create_node", node: { id: "nd_c1", type: "rect", parentId: "nd_c", name: "C1", x: 0, y: 0, w: 10, h: 10, fills: [], radius: [0, 0, 0, 0] } },
      { op: "set_props", id: "nd_a1", props: { name: "A1-AI" } },
    ]);
    const child = review.hunks!.find((h) => h.after.includes('"id":"nd_c1"') && !h.after.includes('"id":"nd_c"'));
    const a1 = hunkOf(review, "nd_a1");
    const before = state(doc.id, review.id);
    // only meaningful when the child is its own hunk; otherwise the artboard + child are already one unit
    if (child) {
      const r = await batch(review.id, { decision: "accept", hunkIds: [a1.id, child.id] });
      expect(r.status).toBe(409);
      expect(r.json.code).toBe("DIFF_STALE");
      expect(state(doc.id, review.id)).toBe(before);
    }
    // a hunk id that does not belong to the review: refused, zero writes
    const bad = await batch(review.id, { decision: "accept", hunkIds: [a1.id, "rv_other:h9"] });
    expect(bad.status).toBe(400);
    expect(state(doc.id, review.id)).toBe(before);
  });

  it("a stale hunk anywhere in the batch refuses the whole batch (zero writes)", async () => {
    const { doc, review } = await proposal(TWO_EDITS);
    // the user edits B1 after the AI proposal
    await call("PATCH", `/api/docs/${doc.id}`, { content: docOf(doc.id).content!.replace('"name":"nd_b1"', '"name":"B1-human"') });
    const before = state(doc.id, review.id);
    const r = await batch(review.id, { decision: "accept", hunkIds: [hunkOf(review, "nd_a1").id, hunkOf(review, "nd_b1").id] });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("DIFF_STALE");
    expect(state(doc.id, review.id)).toBe(before);
    expect(docOf(doc.id).content).not.toContain("A1-AI");
  });

  it("a bitmap asset whose attachment is gone: the artboard batch is refused, zero writes", async () => {
    const png = Buffer.from(encodePngRgba({ data: new Uint8ClampedArray(16).fill(90), width: 2, height: 2 }));
    const att = saveUploadedAttachment(store, { name: "pic.png", mimeType: "image/png", dataBase64: png.toString("base64") }).attachment;
    // a readable source first: the image was uploaded for this design (provenance), so the AI may reference it
    const created = handleAssetAndStudioMutations(store).createDoc({ title: "Landing", kind: "design", content: SCENE }).doc;
    recordAttachmentSource(tmpDir, path.basename(att.localPath!), { docId: created.id });
    const { doc, review } = await proposal(
      [
        { op: "add_asset", asset: { id: "as_pic", attachmentId: att.id, name: "pic.png", mime: "image/png", w: 2, h: 2 } },
        { op: "create_node", node: { id: "nd_pic", type: "image", parentId: "nd_a", name: "Pic", x: 0, y: 0, w: 2, h: 2, fills: [], assetId: "as_pic" } },
      ],
      created,
    );
    fs.rmSync(att.localPath!, { force: true });
    const before = state(doc.id, review.id);
    const r = await batch(review.id, { decision: "accept", hunkIds: review.hunks!.map((h) => h.id) });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("DEPENDENCY_MISSING");
    expect(state(doc.id, review.id)).toBe(before);
  });

  it("explicit scope required; unpaired / read-only callers refused; nothing written", async () => {
    const { doc, review } = await proposal(TWO_EDITS);
    const before = state(doc.id, review.id);
    expect((await batch(review.id, { decision: "accept", hunkIds: [] })).status).toBe(400);
    expect((await batch(review.id, { decision: "accept" })).status).toBe(400);
    expect((await batch(review.id, { decision: "maybe", hunkIds: [review.hunks![0]!.id] })).status).toBe(400);
    expect((await batch(review.id, { decision: "accept", hunkIds: [review.hunks![0]!.id] }, LAN)).status).toBe(401);
    const ro = await batch(review.id, { decision: "accept", hunkIds: [review.hunks![0]!.id] }, session(BOT_RO));
    expect(ro.json.ok).toBe(false);
    expect(state(doc.id, review.id)).toBe(before);
  });

  it("batch reject marks exactly the scope; the body is never written", async () => {
    const { doc, review } = await proposal(TWO_EDITS);
    const content0 = docOf(doc.id).content;
    const r = await batch(review.id, { decision: "reject", hunkIds: [hunkOf(review, "nd_b1").id] });
    expect(r.json.ok).toBe(true);
    expect(docOf(doc.id).content).toBe(content0);
    expect(hunkOf(reviewOf(review.id), "nd_b1").status).toBe("rejected");
    expect(hunkOf(reviewOf(review.id), "nd_a1").status).toBe("pending");
  });
});

/* ---------------------------------------------------------------- #2 fonts */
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
  buf.writeUInt16BE(0, dirLen);
  buf.writeUInt16BE(1, dirLen + 2);
  buf.writeUInt16BE(nameHeader, dirLen + 4);
  const q = dirLen + 6;
  buf.writeUInt16BE(3, q);
  buf.writeUInt16BE(1, q + 2);
  buf.writeUInt16BE(0x409, q + 4);
  buf.writeUInt16BE(1, q + 6);
  buf.writeUInt16BE(str.length, q + 8);
  buf.writeUInt16BE(0, q + 10);
  str.copy(buf, dirLen + nameHeader);
  return buf;
}

describe("#2 font scan: every component validated from a trusted anchor", () => {
  it("system roots are anchored at / and the home directory (no free-form paths)", () => {
    const roots = systemFontRoots();
    expect(roots).toEqual([
      { anchor: "/", rel: "System/Library/Fonts" },
      { anchor: "/", rel: "Library/Fonts" },
      { anchor: os.homedir(), rel: "Library/Fonts" },
    ]);
  });

  it("an ancestor of the font root that is a symlink is never followed", async () => {
    const base = mk("tp-fonts-anchor-");
    const outside = mk("tp-fonts-outside-");
    fs.mkdirSync(path.join(base, "home", "Library", "Fonts"), { recursive: true });
    fs.writeFileSync(path.join(base, "home", "Library", "Fonts", "Good.ttf"), sfnt("Good"));
    fs.mkdirSync(path.join(outside, "Fonts"));
    fs.writeFileSync(path.join(outside, "Fonts", "Secret.ttf"), sfnt("Secret Family"));
    fs.mkdirSync(path.join(base, "evil"));
    fs.symlinkSync(outside, path.join(base, "evil", "Library")); // evil/Library → outside (the root's PARENT)
    const out = await listSystemFontFamilies([
      { anchor: path.join(base, "home"), rel: "Library/Fonts" },
      { anchor: path.join(base, "evil"), rel: "Library/Fonts" },
      { anchor: path.join(base, "home"), rel: "../evil/Library/Fonts" },
    ]);
    expect(out.families).toEqual(["Good"]);
  });

  it("a directory swapped for a symlink during the scan is not followed", async () => {
    const root = mk("tp-fonts-swapdir-");
    const outside = mk("tp-fonts-swapdir-out-");
    fs.writeFileSync(path.join(outside, "Secret.ttf"), sfnt("Secret Family"));
    fs.mkdirSync(path.join(outside, "Nested"));
    fs.writeFileSync(path.join(outside, "Nested", "Deep.ttf"), sfnt("Deep Secret"));
    fs.writeFileSync(path.join(root, "Geist.ttf"), sfnt("Geist"));
    fs.mkdirSync(path.join(root, "Sub"));
    fs.writeFileSync(path.join(root, "Sub", "Inter.otf"), sfnt("Inter"));
    const seen: string[] = [];
    const out = await listSystemFontFamilies([{ anchor: root, rel: "" }], {
      hooks: {
        beforeReadDir: (dir) => {
          seen.push(path.basename(dir));
          if (path.basename(dir) === "Sub") {
            fs.renameSync(dir, `${dir}_old`);
            fs.symlinkSync(outside, dir);
          }
        },
      },
    });
    expect(seen).toContain("Sub");
    expect(out.families).toEqual(["Geist"]);
  });

  it("a parent directory swapped between the path check and the open is detected (the opened file is not the checked one)", async () => {
    const root = mk("tp-fonts-swapfile-");
    const outside = mk("tp-fonts-swapfile-out-");
    fs.writeFileSync(path.join(outside, "Inter.otf"), sfnt("Secret Family"));
    fs.mkdirSync(path.join(root, "Sub"));
    fs.writeFileSync(path.join(root, "Sub", "Inter.otf"), sfnt("Inter"));
    const opened: string[] = [];
    const out = await listSystemFontFamilies([{ anchor: root, rel: "" }], {
      hooks: {
        beforeOpenFile: (file) => {
          opened.push(path.basename(file));
          const dir = path.dirname(file);
          if (path.basename(dir) === "Sub") {
            fs.renameSync(dir, `${dir}_old`);
            fs.symlinkSync(outside, dir);
          }
        },
      },
    });
    expect(opened).toContain("Inter.otf");
    expect(out.families).not.toContain("Secret Family");
  });
});

/* ---------------------------------------------------------------- #4 image revisions */
// 1×1 lossless WebP (VP8L)
const WEBP_LOSSLESS_1x1 = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64");
function lossyWebp(w: number, h: number): Buffer {
  const payload = Buffer.alloc(10);
  payload.writeUIntLE(0x000000, 0, 3); // frame tag (key frame)
  payload[3] = 0x9d;
  payload[4] = 0x01;
  payload[5] = 0x2a;
  payload.writeUInt16LE(w, 6);
  payload.writeUInt16LE(h, 8);
  const chunk = Buffer.concat([Buffer.from("VP8 "), Buffer.alloc(4), payload]);
  chunk.writeUInt32LE(payload.length, 4);
  const riff = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), chunk]);
  riff.writeUInt32LE(riff.length - 8, 4);
  return riff;
}

describe("#4 image revisions: lossless WebP path, original restorable", () => {
  function imageDoc(name: string, mime: string, bytes: Buffer): DocItem {
    const att = saveUploadedAttachment(store, { name, mimeType: mime, dataBase64: bytes.toString("base64") }).attachment;
    const id = `doc_img_${Math.random().toString(36).slice(2, 8)}`;
    store.mutate("img_doc", (snap) => {
      snap.docs.push({
        id, title: name, kind: "file", content: "", ownerId: snap.me.id, visibility: "private", grants: [], parentId: null,
        fileAttachmentId: att.id, fileUrl: att.url, fileMime: mime, fileName: name, fileSizeBytes: att.sizeBytes,
        createdAt: Date.now(), updatedAt: Date.now(),
      } as never);
    });
    return docOf(id);
  }
  const revise = (docId: string, body: Record<string, unknown>) => call("POST", `/api/docs/${encodeURIComponent(docId)}/image-revision`, body);
  const files = () => fs.readdirSync(path.join(tmpDir, "attachments")).length;

  it("a lossless WebP revision is saved as WebP (new attachment); restoring the previous version brings the original back", async () => {
    const doc = imageDoc("photo.webp", "image/webp", WEBP_LOSSLESS_1x1);
    await new Promise((r) => setTimeout(r, 50));
    const originalAtt = doc.fileAttachmentId!;
    const base = headOf(doc.id);
    const r = await revise(doc.id, { mime: "image/webp", dataBase64: WEBP_LOSSLESS_1x1.toString("base64"), baseVersionId: base });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, width: 1, height: 1 });
    const after = docOf(doc.id);
    expect(after.fileMime).toBe("image/webp");
    expect(after.fileName).toMatch(/\.webp$/);
    expect(after.fileAttachmentId).not.toBe(originalAtt);
    // the original attachment file is kept
    const origFile = fs.readdirSync(path.join(tmpDir, "attachments")).find((f) => f.startsWith(originalAtt));
    expect(origFile).toBeTruthy();
    // restore the pre-revision version → the doc points at the original attachment again
    const versions = store.vault!.listVersions(doc.id);
    const pre = versions.find((v) => v.reason === "pre_image_revision") ?? versions[versions.length - 1]!;
    const restored = await call("POST", `/api/docs/${doc.id}/versions/${pre.id}/restore`, {});
    expect(restored.status).toBe(200);
    expect(docOf(doc.id).fileAttachmentId).toBe(originalAtt);
    expect(docOf(doc.id).fileMime).toBe("image/webp");
  });

  it("lossy (VP8) or malformed WebP revisions are refused; attachment, version and files unchanged", async () => {
    const doc = imageDoc("photo.webp", "image/webp", WEBP_LOSSLESS_1x1);
    await new Promise((r) => setTimeout(r, 50));
    const snap0 = JSON.stringify({ doc: docOf(doc.id), versions: store.vault!.listVersions(doc.id).length, files: files() });
    const base = headOf(doc.id);
    const lossy = await revise(doc.id, { mime: "image/webp", dataBase64: lossyWebp(4, 4).toString("base64"), baseVersionId: base });
    expect(lossy.status).toBe(400);
    expect(lossy.json.code).toBe("LOSSY_WEBP");
    const cut = WEBP_LOSSLESS_1x1.subarray(0, WEBP_LOSSLESS_1x1.length - 3);
    expect((await revise(doc.id, { mime: "image/webp", dataBase64: cut.toString("base64"), baseVersionId: base })).status).toBe(400);
    const junk = Buffer.concat([WEBP_LOSSLESS_1x1, Buffer.from("<script>")]);
    expect((await revise(doc.id, { mime: "image/webp", dataBase64: junk.toString("base64"), baseVersionId: base })).status).toBe(400);
    // mime / bytes mismatch
    const png = Buffer.from(encodePngRgba({ data: new Uint8ClampedArray(4).fill(1), width: 1, height: 1 }));
    expect((await revise(doc.id, { mime: "image/webp", dataBase64: png.toString("base64"), baseVersionId: base })).status).toBe(400);
    expect(JSON.stringify({ doc: docOf(doc.id), versions: store.vault!.listVersions(doc.id).length, files: files() })).toBe(snap0);
  });

  it("hosted GIF / BMP image docs are design targets: the AI edit-layer path builds their image scene", async () => {
    const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
    const bmp = Buffer.alloc(58);
    bmp.write("BM", 0, "latin1");
    bmp.writeUInt32LE(58, 2);
    bmp.writeUInt32LE(54, 10);
    bmp.writeUInt32LE(40, 14);
    bmp.writeInt32LE(3, 18);
    bmp.writeInt32LE(2, 22);
    bmp.writeUInt16LE(1, 26);
    bmp.writeUInt16LE(24, 28);
    for (const [name, mime, bytes, w, h] of [["a.gif", "image/gif", gif, 1, 1], ["b.bmp", "image/bmp", bmp, 3, 2]] as const) {
      const doc = imageDoc(name, mime, bytes);
      await new Promise((r) => setTimeout(r, 30));
      const res = invokeRegisteredTool(store, {
        tool: "design_apply_ops",
        botId: BOT_RW,
        args: { docId: doc.id, baseVersionId: headOf(doc.id), ops: [{ op: "create_node", node: { id: "nd_note", type: "rect", parentId: "nd_artboard", name: "Note", x: 0, y: 0, w: 1, h: 1, fills: [] } }] },
      });
      expect(res.ok, `${mime}: ${String(res.reason)}`).toBe(true);
      const after = (res.data as { reviewDiff: ReviewDiffItem }).reviewDiff.afterText;
      expect(after, mime).toContain(`"mime":"${mime}"`);
      expect(after, mime).toContain(`"w":${w},"h":${h}`);
    }
  });

  it("PNG revisions still work for every hosted raster format (GIF / BMP source → PNG revision)", async () => {
    const bmp = Buffer.alloc(58);
    bmp.write("BM", 0, "latin1");
    bmp.writeUInt32LE(58, 2);
    bmp.writeUInt32LE(54, 10);
    bmp.writeUInt32LE(40, 14);
    bmp.writeInt32LE(1, 18);
    bmp.writeInt32LE(1, 22);
    bmp.writeUInt16LE(1, 26);
    bmp.writeUInt16LE(24, 28);
    const doc = imageDoc("scan.bmp", "image/bmp", bmp);
    await new Promise((r) => setTimeout(r, 50));
    const png = Buffer.from(encodePngRgba({ data: new Uint8ClampedArray(4).fill(1), width: 1, height: 1 }));
    const r = await revise(doc.id, { mime: "image/png", dataBase64: png.toString("base64"), baseVersionId: headOf(doc.id) });
    expect(r.status).toBe(200);
    expect(docOf(doc.id)).toMatchObject({ fileMime: "image/png" });
    expect(docOf(doc.id).fileName).toBe("scan.png");
  });
});
