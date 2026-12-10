/**
 * Track 5 · Astra rework (desktop):
 *  #4 autosave saves against the editing base (fingerprint); an AI / remote body that lands inside the debounce
 *     window is merged per entity, a conflicting one keeps the local draft unsaved until the user decides;
 *  #1 SVG export embeds only baked (cropped / pixelated) bitmaps — never the full source;
 *  #5 image docs keep their edit layers in `content` (image-mode scene over the CURRENT bitmap).
 */
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { docContentFingerprint } from "@3pace/shared";
import { IMAGE_FRAME_ID, IMAGE_NODE_ID, parseScene, serializeScene, type DesignScene, type RgbaImage } from "@3pace/canvas-core";
import { DesignSession } from "./designSession.ts";
import { DesignSync, type DesignSaveResult } from "./designSync.ts";
import { bakedImageHrefs } from "./exportDesign.ts";
import { imageEditorScene, imageLayersScene, imageSaveMime } from "./imageModel.ts";

const SCENE = [
  '{"v":1,"kind":"3pace-design","mode":"design","meta":{}}',
  '{"t":"page","id":"pg_1","z":"V","name":"Page 1"}',
  '{"t":"node","id":"nd_frame","type":"frame","parentId":"pg_1","z":"V","name":"Hero","x":0,"y":0,"w":1440,"h":900,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#ffffff","alpha":1}],"clip":true,"radius":[0,0,0,0],"preset":"desktop-1440"}',
  '{"t":"node","id":"nd_a","type":"rect","parentId":"nd_frame","z":"V","name":"A","x":0,"y":0,"w":10,"h":10,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"radius":[0,0,0,0]}',
  '{"t":"node","id":"nd_b","type":"rect","parentId":"nd_frame","z":"k","name":"B","x":0,"y":0,"w":10,"h":10,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"radius":[0,0,0,0]}',
  '{"t":"end"}',
].join("\n");

const edit = (text: string, id: string, props: Record<string, unknown>) => {
  const s = parseScene(text).scene;
  s.nodes.set(id, { ...s.nodes.get(id)!, ...props } as never);
  return serializeScene(s);
};

/** a fake server holding one doc body with the crud PATCH fingerprint guard */
function fakeServer(initial: string) {
  const srv = {
    content: initial,
    saves: [] as Array<{ content: string; baseFingerprint: string }>,
    async save(content: string, baseFingerprint: string): Promise<DesignSaveResult> {
      srv.saves.push({ content, baseFingerprint });
      if (docContentFingerprint(srv.content) !== baseFingerprint) return { kind: "stale", serverContent: srv.content };
      srv.content = content;
      return { kind: "saved" };
    },
  };
  return srv;
}

describe("#4 DesignSync: fingerprinted autosave + 3-way merge", () => {
  it("saves with the fingerprint of the server body the edit started from", async () => {
    const srv = fakeServer(SCENE);
    const session = new DesignSession(parseScene(SCENE).scene, SCENE);
    const sync = new DesignSync(session, SCENE, { save: (c, f) => srv.save(c, f) });
    session.apply([{ op: "set_props", id: "nd_a", props: { x: 5 } }], { label: "move" });
    expect(await sync.flush()).toBe("saved");
    expect(srv.saves[0]!.baseFingerprint).toBe(docContentFingerprint(SCENE));
    expect(parseScene(srv.content).scene.nodes.get("nd_a")!.x).toBe(5);
    expect(session.dirty()).toBe(false);
    // the echo of our own save is not an external change
    expect(sync.receive(srv.content)).toBe("ignored");
  });

  it("an AI update that lands inside the debounce window is merged, then saved on top of it (nothing overwritten)", async () => {
    const srv = fakeServer(SCENE);
    const session = new DesignSession(parseScene(SCENE).scene, SCENE);
    const sync = new DesignSync(session, SCENE, { save: (c, f) => srv.save(c, f) });
    session.apply([{ op: "set_props", id: "nd_a", props: { x: 5 } }], { label: "move" }); // local, pending
    srv.content = edit(SCENE, "nd_b", { y: 70 }); // AI design_apply_ops landed
    expect(sync.receive(srv.content)).toBe("merged");
    expect(session.scene.nodes.get("nd_a")!.x).toBe(5);
    expect(session.scene.nodes.get("nd_b")!.y).toBe(70);
    expect(await sync.flush()).toBe("saved");
    const saved = parseScene(srv.content).scene;
    expect([saved.nodes.get("nd_a")!.x, saved.nodes.get("nd_b")!.y]).toEqual([5, 70]);
  });

  it("a remote update the client has not seen yet makes the save stale → merge with the server body → resave", async () => {
    const srv = fakeServer(SCENE);
    const session = new DesignSession(parseScene(SCENE).scene, SCENE);
    const sync = new DesignSync(session, SCENE, { save: (c, f) => srv.save(c, f) });
    session.apply([{ op: "set_props", id: "nd_a", props: { x: 5 } }], { label: "move" });
    srv.content = edit(SCENE, "nd_b", { y: 70 }); // another device, not yet delivered to us
    expect(await sync.flush()).toBe("saved");
    expect(srv.saves).toHaveLength(2);
    const saved = parseScene(srv.content).scene;
    expect([saved.nodes.get("nd_a")!.x, saved.nodes.get("nd_b")!.y]).toEqual([5, 70]);
  });

  it("conflicting edits keep the local draft unsaved until the user chooses; nothing is overwritten meanwhile", async () => {
    const srv = fakeServer(SCENE);
    const session = new DesignSession(parseScene(SCENE).scene, SCENE);
    const sync = new DesignSync(session, SCENE, { save: (c, f) => srv.save(c, f) });
    session.apply([{ op: "set_props", id: "nd_a", props: { x: 5 } }], { label: "move" });
    const remote = edit(SCENE, "nd_a", { x: 9 });
    srv.content = remote;
    expect(await sync.flush()).toBe("conflict");
    expect(sync.conflict).toMatchObject({ keys: ["node:nd_a"] });
    expect(srv.content).toBe(remote);
    expect(session.scene.nodes.get("nd_a")!.x).toBe(5); // draft kept
    expect(await sync.flush()).toBe("conflict"); // autosave stays paused
    expect(srv.content).toBe(remote);
    // keep mine: saved on top of the server body it was compared with
    sync.resolve("mine");
    expect(await sync.flush()).toBe("saved");
    expect(parseScene(srv.content).scene.nodes.get("nd_a")!.x).toBe(5);
  });

  it("take theirs: the draft is replaced by the server body", async () => {
    const srv = fakeServer(SCENE);
    const session = new DesignSession(parseScene(SCENE).scene, SCENE);
    const sync = new DesignSync(session, SCENE, { save: (c, f) => srv.save(c, f) });
    session.apply([{ op: "set_props", id: "nd_a", props: { x: 5 } }], { label: "move" });
    const remote = edit(SCENE, "nd_a", { x: 9 });
    expect(sync.receive(remote)).toBe("conflict");
    sync.resolve("theirs");
    expect(session.scene.nodes.get("nd_a")!.x).toBe(9);
    expect(session.dirty()).toBe(false);
    expect(await sync.flush()).toBe("clean");
  });

  it("without local edits an external body simply replaces the scene; a late echo of an older own save is ignored", async () => {
    const srv = fakeServer(SCENE);
    const session = new DesignSession(parseScene(SCENE).scene, SCENE);
    const sync = new DesignSync(session, SCENE, { save: (c, f) => srv.save(c, f) });
    session.apply([{ op: "set_props", id: "nd_a", props: { x: 1 } }], { label: "1" });
    await sync.flush();
    const first = srv.content;
    session.apply([{ op: "set_props", id: "nd_a", props: { x: 2 } }], { label: "2" });
    await sync.flush();
    expect(sync.receive(first)).toBe("ignored");
    expect(session.scene.nodes.get("nd_a")!.x).toBe(2);
    const remote = edit(srv.content, "nd_b", { w: 99 });
    expect(sync.receive(remote)).toBe("replaced");
    expect(session.scene.nodes.get("nd_b")!.w).toBe(99);
  });
});

/** 40×40 source: SECRET red outside the 20×20 crop, a black / white checker inside */
function source(): RgbaImage {
  const data = new Uint8ClampedArray(40 * 40 * 4);
  for (let y = 0; y < 40; y++)
    for (let x = 0; x < 40; x++) {
      const inCrop = x >= 10 && x < 30 && y >= 10 && y < 30;
      const v = (x + y) % 2 ? 255 : 0;
      data.set(inCrop ? [v, v, v, 255] : [251, 7, 3, 255], (y * 40 + x) * 4);
    }
  return { data, width: 40, height: 40 };
}

function pngPixels(dataUrl: string): number[][] {
  const b = Buffer.from(dataUrl.split(",")[1]!, "base64");
  const w = b.readUInt32BE(16);
  const h = b.readUInt32BE(20);
  const idat: Buffer[] = [];
  for (let off = 8; off < b.length; ) {
    const len = b.readUInt32BE(off);
    if (b.toString("latin1", off + 4, off + 8) === "IDAT") idat.push(b.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const px: number[][] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.push([...raw.subarray(y * (w * 4 + 1) + 1 + x * 4, y * (w * 4 + 1) + 5 + x * 4)]);
  return px;
}

describe("#1 SVG export bakes crop + mosaic into the embedded bitmap", () => {
  it("only the visible, pixelated pixels are embedded", async () => {
    const s: DesignScene = imageEditorScene({ attachmentId: "att_1", name: "a.png", mime: "image/png", w: 40, h: 40 });
    s.nodes.set(IMAGE_FRAME_ID, { ...s.nodes.get(IMAGE_FRAME_ID)!, w: 20, h: 20 } as never);
    s.nodes.set(IMAGE_NODE_ID, { ...s.nodes.get(IMAGE_NODE_ID)!, w: 20, h: 20, crop: { x: 10, y: 10, w: 20, h: 20 } } as never);
    s.nodes.set("nd_mz", { id: "nd_mz", type: "mosaic", parentId: IMAGE_FRAME_ID, z: "k", name: "m", x: 0, y: 0, w: 20, h: 20, rotation: 0, opacity: 1, visible: true, locked: false, fills: [], targetId: IMAGE_NODE_ID, cell: 10 } as never);
    const hrefs = await bakedImageHrefs(s, async () => source());
    const href = hrefs.get(IMAGE_NODE_ID)!;
    expect(href).toMatch(/^data:image\/png;base64,/);
    const px = pngPixels(href);
    expect(px).toHaveLength(400);
    expect(px.some((p) => p[0] === 251 && p[1] === 7 && p[2] === 3)).toBe(false);
    expect(px.some((p) => p[0] === 0 || p[0] === 255)).toBe(false); // the whole image is under the mosaic
  });

  it("an image whose source cannot be decoded gets no href (it is then left out, never embedded in full)", async () => {
    const s = imageEditorScene({ attachmentId: "att_1", name: "a.png", mime: "image/png", w: 40, h: 40 });
    s.nodes.set(IMAGE_NODE_ID, { ...s.nodes.get(IMAGE_NODE_ID)!, crop: { x: 0, y: 0, w: 10, h: 10 } } as never);
    expect((await bakedImageHrefs(s, async () => null)).size).toBe(0);
  });
});

describe("#5 image docs keep their edit layers", () => {
  const src = { attachmentId: "att_now", name: "a.png", mime: "image/png" as const, w: 300, h: 200 };
  it("stored layers over the current bitmap are reopened; stale or foreign content starts fresh", () => {
    const layered = imageEditorScene(src);
    layered.nodes.set("nd_note", { id: "nd_note", type: "rect", parentId: IMAGE_FRAME_ID, z: "k", name: "n", x: 1, y: 1, w: 5, h: 5, rotation: 0, opacity: 1, visible: true, locked: false, fills: [], radius: [0, 0, 0, 0] } as never);
    expect(imageLayersScene(serializeScene(layered), src).nodes.has("nd_note")).toBe(true);
    const old = imageEditorScene({ ...src, attachmentId: "att_old" });
    old.nodes.set("nd_note", layered.nodes.get("nd_note")!);
    expect(imageLayersScene(serializeScene(old), src).nodes.has("nd_note")).toBe(false);
    expect(imageLayersScene("", src).nodes.has(IMAGE_NODE_ID)).toBe(true);
  });

  it("revisions are lossless: PNG, or lossless WebP for a WebP source (Astra 6.2 #4)", () => {
    expect(imageSaveMime("image/webp")).toBe("image/webp");
    expect(imageSaveMime("image/jpeg")).toBe("image/png");
  });
});
