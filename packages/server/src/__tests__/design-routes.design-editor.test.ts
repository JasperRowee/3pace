import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";
import { imageDimensions, listSystemFontFamilies } from "../routes.ts";
import { encodePngRgba } from "@3pace/canvas-core";

/**
 * Track 5 server routes:
 *  - GET /api/system/fonts — trusted readers only; three fixed macOS font roots; no symlinks followed / escaping;
 *    bounded files; families only (no paths); no child processes.
 *  - POST /api/docs/:docId/image-revision — write ACL (approval card, never a silent refusal); PNG / WebP magic
 *    bytes; size + dimension limits; checkpoint first, then a NEW attachment (the original is kept).
 */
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

const tmp: string[] = [];
const mk = (p: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  tmp.push(d);
  return d;
};
afterEach(() => {
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("listSystemFontFamilies (pure scan over fixed roots)", () => {
  it("collects families from ttf / otf / ttc, recursing real dirs only; never follows or escapes via symlinks", async () => {
    const root = mk("tp-fonts-");
    const outside = mk("tp-fonts-out-");
    fs.writeFileSync(path.join(root, "Geist.ttf"), sfnt("Geist"));
    fs.mkdirSync(path.join(root, "Sub"));
    fs.writeFileSync(path.join(root, "Sub", "Inter.otf"), sfnt("Inter"));
    fs.writeFileSync(path.join(root, "readme.txt"), "Not a font");
    fs.writeFileSync(path.join(root, "Broken.ttf"), Buffer.from("garbage"));
    fs.writeFileSync(path.join(outside, "Secret.ttf"), sfnt("Secret Family"));
    fs.symlinkSync(path.join(outside, "Secret.ttf"), path.join(root, "Linked.ttf"));
    fs.symlinkSync(outside, path.join(root, "LinkedDir"));
    fs.writeFileSync(path.join(root, "Huge.ttf"), Buffer.concat([sfnt("Huge"), Buffer.alloc(4096)]));
    const out = await listSystemFontFamilies([{ anchor: root, rel: "" }, { anchor: root, rel: "missing" }], { maxFileBytes: 2048 });
    expect(out.families).toEqual(["Geist", "Inter"]);
    expect(JSON.stringify(out)).not.toContain(root);
    expect(out.truncated).toBe(false);
  });

  it("caps the number of files scanned", async () => {
    const root = mk("tp-fonts-cap-");
    for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(root, `F${i}.ttf`), sfnt(`Fam ${i}`));
    const out = await listSystemFontFamilies([{ anchor: root, rel: "" }], { maxFiles: 3 });
    expect(out.families).toHaveLength(3);
    expect(out.truncated).toBe(true);
  });
});

describe("imageDimensions (magic bytes)", () => {
  it("reads PNG and WebP (VP8 / VP8L / VP8X) sizes; anything else is null", () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d494844520000012c000000c80806000000", "hex");
    expect(imageDimensions(png)).toEqual({ mime: "image/png", w: 300, h: 200 });
    const vp8x = Buffer.alloc(30);
    vp8x.write("RIFF", 0, "latin1");
    vp8x.write("WEBPVP8X", 8, "latin1");
    vp8x.writeUIntLE(1023, 24, 3);
    vp8x.writeUIntLE(767, 27, 3);
    expect(imageDimensions(vp8x)).toEqual({ mime: "image/webp", w: 1024, h: 768 });
    const vp8l = Buffer.alloc(30);
    vp8l.write("RIFF", 0, "latin1");
    vp8l.write("WEBPVP8L", 8, "latin1");
    vp8l[20] = 0x2f;
    const bits = (640 - 1) | ((480 - 1) << 14);
    vp8l.writeUInt32LE(bits, 21);
    expect(imageDimensions(vp8l)).toEqual({ mime: "image/webp", w: 640, h: 480 });
    expect(imageDimensions(Buffer.from("<svg onload=alert(1)>"))).toBeNull();
    expect(imageDimensions(Buffer.from("GIF89a"))).toBeNull();
    expect(imageDimensions(Buffer.alloc(0))).toBeNull();
  });
});

describe("design routes over HTTP", () => {
  let dataDir: string;
  let srv: RunningThreePaceServer;
  beforeEach(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-design-routes-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  });
  afterEach(async () => {
    await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  function addBot(id: string, read: boolean, write: boolean): Record<string, string> {
    srv.store.mutate("bot", (snap) => {
      snap.bots.push({
        id, name: id, ownerId: snap.me.id, dmThreadId: `th_${id}`, busy: false, skillIds: [], createdAt: Date.now(),
        callPolicy: { allowedCallers: ["*"], allowChatAndRead: read, allowDocAndSheetWrite: write, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
      } as never);
    });
    return { [MCP_SESSION_HEADER]: issueMcpSessionToken(id, "") };
  }

  it("GET /api/system/fonts: the local owner gets family names only; a bot without read permission gets a card, no list", async () => {
    const ok = (await (await fetch(`${srv.baseUrl}/api/system/fonts`)).json()) as { ok: boolean; families: string[] };
    expect(ok.ok).toBe(true);
    expect(Array.isArray(ok.families)).toBe(true);
    expect(ok.families.every((f) => !f.includes("/"))).toBe(true);
    const res = await fetch(`${srv.baseUrl}/api/system/fonts`, { headers: addBot("bot_fonts_noread", false, false) });
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(false);
    expect(body.families).toBeUndefined();
    expect(JSON.stringify(body)).toMatch(/actionCard|needsYou|card/);
  });

  async function imageDoc(): Promise<DocItem> {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c40000000049454e44ae426082", "hex");
    const up = (await (await fetch(`${srv.baseUrl}/api/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "photo.png", mimeType: "image/png", dataBase64: png.toString("base64") }),
    })).json()) as { attachment: { id: string; url: string; sizeBytes: number } };
    const id = `doc_img_${Math.random().toString(36).slice(2, 8)}`;
    srv.store.mutate("img_doc", (snap) => {
      snap.docs.push({
        id, title: "photo.png", kind: "file", content: "", ownerId: snap.me.id, visibility: "private", grants: [], parentId: null,
        fileAttachmentId: up.attachment.id, fileUrl: up.attachment.url, fileMime: "image/png", fileName: "photo.png", fileSizeBytes: up.attachment.sizeBytes,
        createdAt: Date.now(), updatedAt: Date.now(),
      } as never);
    });
    return structuredClone(srv.store.getSnapshotReadOnly().docs.find((d) => d.id === id)!);
  }

  const revise = (docId: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    fetch(`${srv.baseUrl}/api/docs/${encodeURIComponent(docId)}/image-revision`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  // a real, fully decodable 2×2 RGBA PNG (the revision route decodes every chunk now)
  const PNG_2x2 = Buffer.from(encodePngRgba({ data: new Uint8ClampedArray(16).fill(128), width: 2, height: 2 })).toString("base64");

  it("saves a lossless revision as a NEW attachment after a checkpoint; the original attachment stays", async () => {
    const doc = await imageDoc();
    await new Promise((r) => setTimeout(r, 50)); // vault baseline backfill settles the head
    const before = srv.store.vault!.listVersions(doc.id).length;
    const res = await revise(doc.id, { mime: "image/png", dataBase64: PNG_2x2, baseVersionId: srv.store.vault!.getHead(doc.id)?.versionId ?? null });
    const body = (await res.json()) as { ok: boolean; doc: DocItem; attachmentId: string };
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.attachmentId).not.toBe(doc.fileAttachmentId);
    const live = srv.store.getSnapshotReadOnly().docs.find((d) => d.id === doc.id)!;
    expect(live.fileAttachmentId).toBe(body.attachmentId);
    expect(live.fileMime).toBe("image/png");
    expect(srv.store.vault!.listVersions(doc.id).length).toBeGreaterThan(before);
    const old = await fetch(`${srv.baseUrl}${doc.fileUrl}`);
    expect(old.status).toBe(200);
  });

  it("rejects non-PNG/WebP bytes, oversize data and huge dimensions without touching the doc", async () => {
    const doc = await imageDoc();
    const snap = () => JSON.stringify(srv.store.getSnapshotReadOnly().docs.find((d) => d.id === doc.id));
    const before = snap();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>').toString("base64");
    expect((await revise(doc.id, { mime: "image/png", dataBase64: svg })).status).toBe(400);
    const huge = Buffer.from("89504e470d0a1a0a0000000d494844520000ffff0000ffff0806000000", "hex").toString("base64");
    expect((await revise(doc.id, { mime: "image/png", dataBase64: huge })).status).toBe(400);
    expect((await revise(doc.id, { mime: "image/gif", dataBase64: PNG_2x2 })).status).toBe(400);
    expect((await revise("doc_missing", { mime: "image/png", dataBase64: PNG_2x2 })).status).toBe(404);
    expect(snap()).toBe(before);
  });

  it("a bot without write permission gets an approval card and nothing is written", async () => {
    const doc = await imageDoc();
    const before = JSON.stringify(srv.store.getSnapshotReadOnly().docs.find((d) => d.id === doc.id));
    const files = fs.readdirSync(path.join(dataDir, "attachments")).length;
    const res = await revise(doc.id, { mime: "image/png", dataBase64: PNG_2x2 }, addBot("bot_img_ro", true, false));
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(false);
    expect(JSON.stringify(body)).toMatch(/actionCard|needsYou|card/);
    expect(JSON.stringify(srv.store.getSnapshotReadOnly().docs.find((d) => d.id === doc.id))).toBe(before);
    expect(fs.readdirSync(path.join(dataDir, "attachments")).length).toBe(files);
  });
});
