import { describe, expect, it } from "vitest";
import { STARTER_HTML_FINGERPRINTS, htmlFingerprint, parseScene, serializeScene } from "@3pace/canvas-core";
import { sanitizeEditorCapsule as sanitizeEditorCapsuleForTest } from "@3pace/shared";
import { getDefaultDocCreatePayload } from "../docTemplates.ts";
import { DesignSession, openDesignContent } from "./designSession.ts";
import { buildDesignCapsule } from "./designCapsule.ts";
import { resolveDesignShortcut, textEditKeyAction } from "./designKeys.ts";
import { designReviewModel } from "./designReview.ts";
import { editableImageOf, imageEditorScene, imageSaveMime, resizeArtboardOps, rotateArtboardOps } from "./imageModel.ts";
import { newVectorCopyContent } from "./newDesignScene.ts";

const SCENE = [
  '{"v":1,"kind":"3pace-design","mode":"design","meta":{}}',
  '{"t":"page","id":"pg_1","z":"V","name":"Page 1"}',
  '{"t":"node","id":"nd_frame","type":"frame","parentId":"pg_1","z":"V","name":"Hero","x":0,"y":0,"w":1440,"h":900,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#ffffff","alpha":1}],"clip":true,"radius":[0,0,0,0],"preset":"desktop-1440"}',
  '{"t":"node","id":"nd_card","type":"rect","parentId":"nd_frame","z":"V","name":"Card","x":40,"y":120,"w":300,"h":200,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#f4f4f4","alpha":1}],"radius":[12,12,12,12]}',
  '{"t":"node","id":"nd_lock","type":"rect","parentId":"nd_frame","z":"k","name":"Locked","x":400,"y":120,"w":100,"h":100,"rotation":0,"opacity":1,"visible":true,"locked":true,"fills":[],"radius":[0,0,0,0]}',
  '{"t":"end"}',
].join("\n");

describe("design doc opening (no DOMParser; legacy kept read-only)", () => {
  it("the starter HTML the app creates is pinned and opens as an empty vector design", () => {
    const starter = getDefaultDocCreatePayload("design").content!;
    expect(STARTER_HTML_FINGERPRINTS).toContain(htmlFingerprint(starter));
    const opened = openDesignContent(starter);
    expect(opened.kind).toBe("scene");
    expect(opened.kind === "scene" && opened.converted).toBe(true);
    expect(opened.kind === "scene" && [...opened.scene.nodes.values()].some((n) => n.type === "frame")).toBe(true);
    expect(openDesignContent("").kind).toBe("scene");
  });

  it("user-edited legacy HTML is never rewritten: it opens as legacy (read-only)", () => {
    const opened = openDesignContent("<!doctype html><html><body><h1>My landing</h1><script>alert(1)</script></body></html>");
    expect(opened.kind).toBe("legacy");
  });

  it("canonical JSONL opens as-is", () => {
    const opened = openDesignContent(SCENE);
    expect(opened.kind === "scene" && opened.converted).toBe(false);
    expect(opened.kind === "scene" && serializeScene(opened.scene)).toBe(SCENE);
  });
});

describe("DesignSession · ops + undo / redo + autosave content", () => {
  it("applies ops, merges a gesture into one undo step and round-trips undo / redo", () => {
    const s = new DesignSession(parseScene(SCENE).scene);
    expect(s.apply([{ op: "set_props", id: "nd_card", props: { x: 50 } }], { label: "移动", mergeKey: "drag:nd_card" }).ok).toBe(true);
    expect(s.apply([{ op: "set_props", id: "nd_card", props: { x: 60 } }], { label: "移动", mergeKey: "drag:nd_card" }).ok).toBe(true);
    s.sealGesture();
    expect(s.apply([{ op: "set_props", id: "nd_card", props: { fills: [{ type: "solid", color: "#0d0d0d", alpha: 1 }] } }], { label: "填充" }).ok).toBe(true);
    expect(s.history().size).toBe(2);
    s.undo();
    expect(s.scene.nodes.get("nd_card")).toMatchObject({ x: 60, fills: [{ color: "#f4f4f4" }] });
    s.undo();
    expect(s.scene.nodes.get("nd_card")!.x).toBe(40);
    expect(s.content()).toBe(SCENE);
    s.redo();
    expect(s.scene.nodes.get("nd_card")!.x).toBe(60);
    expect(s.dirty()).toBe(true);
  });

  it("invalid ops change nothing and report the reason; locked nodes are protected", () => {
    const s = new DesignSession(parseScene(SCENE).scene);
    const bad = s.apply([{ op: "set_props", id: "nd_card", props: { fills: [{ type: "solid", color: "red", alpha: 1 }] } }], { label: "x" });
    expect(bad.ok).toBe(false);
    expect(s.apply([{ op: "set_props", id: "nd_lock", props: { x: 1 } }], { label: "x" })).toMatchObject({ ok: false, code: "LOCKED" });
    expect(s.history().size).toBe(0);
    expect(s.content()).toBe(SCENE);
  });

  it("external content (AI write / other device) replaces the scene and clears history; own echoes are ignored", () => {
    const s = new DesignSession(parseScene(SCENE).scene);
    s.apply([{ op: "set_props", id: "nd_card", props: { x: 70 } }], { label: "移动" });
    const own = s.content();
    s.markSaved(own);
    expect(s.receiveExternal(own)).toBe(false);
    const ai = SCENE.replace('"name":"Card"', '"name":"AI Card"');
    expect(s.receiveExternal(ai)).toBe(true);
    expect(s.scene.nodes.get("nd_card")!.name).toBe("AI Card");
    expect(s.history().canUndo).toBe(false);
  });
});

describe("design selection capsule", () => {
  const scene = parseScene(SCENE).scene;
  const doc = { id: "doc_d", title: "Landing" };

  it("layers → nodes anchor with artboard + page, sanitized by the shared contract", () => {
    const cap = buildDesignCapsule({ doc, scene, pageId: "pg_1", selection: ["nd_card"], headVersionId: "ver_1" })!;
    expect(cap).toMatchObject({ editorKind: "design", targetId: "doc_d", baseVersionId: "ver_1", anchor: { kind: "nodes", nodeIds: ["nd_card"], pageId: "pg_1", frameId: "nd_frame" } });
    expect(cap.label).toContain("Card");
    expect(sanitizeEditorCapsuleForTest(cap)).toEqual(cap);
    expect(cap.excerpt).toContain('"id":"nd_card"');
  });

  it("a frame selection names the artboard; an empty selection is null", () => {
    expect(buildDesignCapsule({ doc, scene, pageId: "pg_1", selection: ["nd_frame"], headVersionId: null })!.label).toContain("画板 Hero");
    expect(buildDesignCapsule({ doc, scene, pageId: "pg_1", selection: [], headVersionId: null })).toBeNull();
  });

  it("brush selection masks travel as a page-space bbox (+ outline), not as a layer to edit", () => {
    const withMask = parseScene(
      SCENE.replace(
        '{"t":"end"}',
        '{"t":"node","id":"nd_mask","type":"brush","parentId":"nd_frame","z":"r","name":"选区","x":100,"y":200,"w":50,"h":40,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"d":"M0 0 L50 40","vw":50,"vh":40,"width":12,"role":"selection-mask"}\n{"t":"end"}',
      ),
    ).scene;
    const cap = buildDesignCapsule({ doc, scene: withMask, pageId: "pg_1", selection: ["nd_mask"], headVersionId: null })!;
    expect(cap.anchor).toMatchObject({ kind: "nodes", nodeIds: [], frameId: "nd_frame", mask: { bbox: { x: 94, y: 194, w: 62, h: 52 }, pathD: "M0 0 L50 40" } });
    expect(cap.label).toContain("画笔选区");
  });
});

describe("keyboard: IME-safe text editing and tool shortcuts", () => {
  const ev = (over: Partial<KeyboardEvent> & { key: string }) => ({ isComposing: false, keyCode: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...over }) as KeyboardEvent;

  it("never commits / cancels while an IME composition is active", () => {
    expect(textEditKeyAction(ev({ key: "Enter", isComposing: true }))).toBeNull();
    expect(textEditKeyAction(ev({ key: "Enter", keyCode: 229 }))).toBeNull();
    expect(textEditKeyAction(ev({ key: "Escape", isComposing: true }))).toBeNull();
    expect(textEditKeyAction(ev({ key: "Enter", metaKey: true }))).toBe("commit");
    expect(textEditKeyAction(ev({ key: "Escape" }))).toBe("cancel");
    expect(textEditKeyAction(ev({ key: "Enter" }))).toBeNull(); // newline stays in the textarea
  });

  it("tool shortcuts ignore typing targets and compositions", () => {
    expect(resolveDesignShortcut(ev({ key: "r" }), { typing: false })).toEqual({ kind: "tool", tool: "rect" });
    expect(resolveDesignShortcut(ev({ key: "L", shiftKey: true }), { typing: false })).toEqual({ kind: "tool", tool: "arrow" });
    expect(resolveDesignShortcut(ev({ key: "d", metaKey: true }), { typing: false })).toEqual({ kind: "duplicate" });
    expect(resolveDesignShortcut(ev({ key: "g", metaKey: true }), { typing: false })).toEqual({ kind: "group" });
    expect(resolveDesignShortcut(ev({ key: "Backspace" }), { typing: false })).toEqual({ kind: "delete" });
    expect(resolveDesignShortcut(ev({ key: "r" }), { typing: true })).toBeNull();
    expect(resolveDesignShortcut(ev({ key: "r", isComposing: true }), { typing: false })).toBeNull();
    // ⌘Z belongs to the shell history (never handled twice)
    expect(resolveDesignShortcut(ev({ key: "z", metaKey: true }), { typing: false })).toBeNull();
  });
});

describe("Before / After review model", () => {
  it("parses the review's before / after, groups pending hunks per artboard and lists changed nodes", () => {
    const after = SCENE.replace('"name":"Card"', '"name":"Card v2"');
    const review = {
      id: "rev_1",
      docId: "doc_d",
      status: "pending",
      beforeText: SCENE,
      afterText: after,
      hunks: [{ id: "rev_1:0", index: 0, anchor: { kind: "text", from: 0, to: 0, lineStart: 4, lineEnd: 4 }, op: "replace", before: SCENE.split("\n")[3], after: after.split("\n")[3], oldStart: 4, oldLines: 1, newStart: 4, newLines: 1, status: "pending" }],
    };
    const m = designReviewModel([review as never], "doc_d", after)!;
    expect(m.before.nodes.get("nd_card")!.name).toBe("Card");
    expect(m.after.nodes.get("nd_card")!.name).toBe("Card v2");
    expect(m.groups).toEqual([{ frameId: "nd_frame", hunkIds: ["rev_1:0"], nodeIds: ["nd_card"] }]);
    expect(m.changedNodeIds).toEqual(["nd_card"]);
    expect(designReviewModel([{ ...review, status: "accepted" } as never], "doc_d", after)).toBeNull();
  });
});

describe("image editor model", () => {
  it("an image becomes an image-mode scene: one artboard sized to the bitmap holding the bitmap", () => {
    const s = imageEditorScene({ attachmentId: "att_photo", name: "photo.png", mime: "image/png", w: 800, h: 600 });
    expect(s.mode).toBe("image");
    const frame = [...s.nodes.values()].find((n) => n.type === "frame")!;
    const img = [...s.nodes.values()].find((n) => n.type === "image")!;
    expect(frame).toMatchObject({ w: 800, h: 600, clip: true });
    expect(img).toMatchObject({ parentId: frame.id, w: 800, h: 600 });
    expect([...s.assets.values()][0]).toMatchObject({ attachmentId: "att_photo", w: 800, h: 600 });
  });

  it("rotate 90° swaps the artboard and re-centres the content; resize scales everything", () => {
    const s = imageEditorScene({ attachmentId: "att_photo", name: "photo.png", mime: "image/png", w: 800, h: 600 });
    const session = new DesignSession(s);
    expect(session.apply(rotateArtboardOps(session.scene, 90), { label: "旋转" }).ok).toBe(true);
    const frame = [...session.scene.nodes.values()].find((n) => n.type === "frame")!;
    const img = [...session.scene.nodes.values()].find((n) => n.type === "image")!;
    expect([frame.w, frame.h]).toEqual([600, 800]);
    expect(img.rotation).toBe(90);
    expect(session.apply(resizeArtboardOps(session.scene, 300, 400), { label: "尺寸" }).ok).toBe(true);
    const f2 = session.scene.nodes.get(frame.id)!;
    expect([f2.w, f2.h]).toEqual([300, 400]);
    session.undo();
    session.undo();
    expect(session.scene.nodes.get(frame.id)).toMatchObject({ w: 800, h: 600 });
  });
});

describe("image editing mode routing", () => {
  const file = (p: Record<string, unknown>) => ({ id: "d1", kind: "file", title: "x", ...p }) as never;
  it("opens hosted raster image files (png / jpeg / webp / gif / bmp / avif), never svg / other files", () => {
    expect(editableImageOf(file({ fileAttachmentId: "att_1", fileMime: "image/png", fileName: "a.png" }))).toMatchObject({ attachmentId: "att_1", mime: "image/png" });
    expect(editableImageOf(file({ fileAttachmentId: "att_1", fileMime: "", fileName: "a.JPG" }))).toMatchObject({ mime: "image/jpeg" });
    expect(editableImageOf(file({ fileAttachmentId: "att_1", fileMime: "image/webp", fileName: "a" }))).toMatchObject({ mime: "image/webp" });
    expect(editableImageOf(file({ fileAttachmentId: "att_1", fileMime: "image/svg+xml", fileName: "a.svg" }))).toBeNull();
    expect(editableImageOf(file({ fileAttachmentId: "att_1", fileMime: "image/gif", fileName: "a.gif" }))).toMatchObject({ mime: "image/gif" });
    expect(editableImageOf(file({ fileAttachmentId: "att_1", fileMime: "application/zip", fileName: "a.zip" }))).toBeNull();
    expect(editableImageOf(file({ fileMime: "image/png", fileName: "a.png" }))).toBeNull();
    expect(editableImageOf({ id: "d", kind: "doc", fileAttachmentId: "att_1", fileMime: "image/png" } as never)).toBeNull();
  });
  it("saves losslessly: WebP sources as lossless WebP, everything else as PNG (the server verifies both)", () => {
    expect(imageSaveMime("image/webp")).toBe("image/webp");
    expect(imageSaveMime("image/jpeg")).toBe("image/png");
    expect(imageSaveMime("image/png")).toBe("image/png");
  });
  it("a vector copy of a legacy design is a valid empty scene that links its source (ids sanitised)", () => {
    const s = parseScene(newVectorCopyContent("doc_legacy1")).scene;
    expect(s.meta).toMatchObject({ sourceDocId: "doc_legacy1" });
    expect(s.pages.size).toBe(1);
    expect(parseScene(newVectorCopyContent('x"><script>')).scene.meta.sourceDocId).toBeUndefined();
  });
});
