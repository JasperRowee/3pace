import {
  boardNodesToElements,
  elementsToBoardNodes,
  ghostMark,
  makeElement,
  sanitizeEditorCapsule,
  toLegacyCapsule,
  type BoardElement,
  type BoardNode,
  type DocItem,
  type ReviewDiffItem,
} from "@3pace/shared";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildBoardCapsule, selectionNodeIds } from "./boardCapsule.ts";
import { addNodeAt, boardPersistNodes, boardSceneFromDoc, boardSceneKey, normalizeImportedElements, pendingGhostGroups, styleGhost } from "./boardModel.ts";
import { BOARD_EXCALIDRAW_CSS, stripFontFaces } from "./excalidrawTheme.ts";
import { isAllowedFontSource } from "./fontGuard.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

const SEED: BoardNode[] = [
  { id: "n_a", kind: "rect", x: 0, y: 0, w: 160, h: 60, label: "网关", connectToIds: ["n_b"] },
  { id: "n_b", kind: "note", x: 300, y: 0, w: 160, h: 60, label: "服务", sublabel: "Go" },
];

const board = (nodes: BoardNode[] = SEED): DocItem =>
  ({ id: "doc_b", kind: "board", title: "架构", boardNodes: nodes, ownerId: "me", createdAt: 0, updatedAt: 0 }) as unknown as DocItem;

function withGhost(): { doc: DocItem; review: ReviewDiffItem } {
  const live = boardNodesToElements(SEED);
  const ghost = { ...makeElement("rectangle", "g_new", { x: 600, y: 0, width: 160, height: 60 }), customData: { ghost: { reviewId: "rev_1", hunkId: "rev_1:0", op: "add" as const } } };
  const doc = board(elementsToBoardNodes([...live, ghost]));
  const review = {
    id: "rev_1",
    kind: "board",
    docId: "doc_b",
    summary: "AI 白板提案",
    status: "pending",
    hunks: [
      { id: "rev_1:0", index: 0, anchor: { kind: "nodes", nodeIds: ["g_new"] }, op: "insert", before: "", after: '#g_new rect "缓存"', oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, status: "pending" },
    ],
  } as unknown as ReviewDiffItem;
  return { doc, review };
}

describe("board scene ⇄ doc", () => {
  it("a legacy board opens losslessly and saves back to the same legacy projection", () => {
    const scene = boardSceneFromDoc(board(), []);
    expect(scene.filter((e) => e.type === "arrow")).toHaveLength(1);
    const nodes = boardPersistNodes(scene);
    const a = nodes.find((n) => n.id === "n_a")!;
    const b = nodes.find((n) => n.id === "n_b")!;
    expect(a).toMatchObject({ kind: "rect", x: 0, y: 0, w: 160, h: 60, label: "网关", connectToIds: ["n_b"] });
    expect(b).toMatchObject({ kind: "note", label: "服务", sublabel: "Go" });
  });

  it("ghosts render dashed, translucent and locked; settled reviews drop their ghosts", () => {
    const { doc, review } = withGhost();
    const pending = boardSceneFromDoc(doc, [review]);
    const g = pending.find((e) => e.id === "g_new")!;
    expect(g).toMatchObject({ strokeStyle: "dashed", locked: true });
    expect(g.opacity).toBeLessThanOrEqual(45);
    const rejected = boardSceneFromDoc(doc, [{ ...review, status: "reverted", hunks: review.hunks!.map((h) => ({ ...h, status: "rejected" as const })) }]);
    expect(rejected.some((e) => e.id === "g_new")).toBe(false);
  });

  it("persisting strips ghosts, deleted and unsafe elements and pins the system font", () => {
    const { doc, review } = withGhost();
    const scene = boardSceneFromDoc(doc, [review]);
    const extra = [
      { ...makeElement("rectangle", "gone", { x: 0, y: 300, width: 10, height: 10 }), isDeleted: true },
      { ...makeElement("rectangle", "img", { x: 0, y: 300, width: 10, height: 10 }), type: "image" } as unknown as BoardElement,
      { ...makeElement("rectangle", "emb", {}), type: "embeddable", link: "javascript:alert(1)" } as unknown as BoardElement,
      makeElement("text", "free_t", { text: "随手", originalText: "随手", fontFamily: 5, fontSize: 20, width: 40, height: 24 }),
    ];
    const nodes = boardPersistNodes([...scene, ...extra]);
    const ids = nodes.map((n) => n.id);
    expect(ids).not.toContain("g_new");
    expect(ids).not.toContain("gone");
    expect(ids).not.toContain("img");
    expect(ids).not.toContain("emb");
    expect(nodes.every((n) => !n.el || !ghostMark(n.el))).toBe(true);
    expect(nodes.find((n) => n.id === "free_t")!.el!.fontFamily).toBe(2);
  });

  it("the scene key ignores ghosts and changes on every live edit (save-loop guard)", () => {
    const scene = boardSceneFromDoc(board(), []);
    const k = boardSceneKey(scene);
    expect(boardSceneKey(scene.map((e) => structuredClone(e)))).toBe(k);
    expect(boardSceneKey([...scene, styleGhost({ ...makeElement("rectangle", "gx", {}), customData: { ghost: { reviewId: "r", hunkId: "r:0", op: "add" } } })])).toBe(k);
    expect(boardSceneKey(scene.map((e) => (e.id === "n_a" ? { ...e, x: 5, version: e.version + 1 } : e)))).not.toBe(k);
  });

  it("pending ghost groups list only pending hunks of board reviews for this doc", () => {
    const { doc, review } = withGhost();
    const groups = pendingGhostGroups(boardSceneFromDoc(doc, [review]), [review, { ...review, id: "rev_other", docId: "doc_x" }]);
    expect(groups).toEqual([{ reviewId: "rev_1", title: "AI 白板提案", hunks: [{ id: "rev_1:0", op: "insert", summary: '#g_new rect "缓存"' }] }]);
  });

  it("“添加节点” drops a labelled container centred on the viewport", () => {
    const scene = boardSceneFromDoc(board(), []);
    const next = addNodeAt(scene, { x: 500, y: 400 }, "新节点", () => "node_x");
    const box = next.find((e) => e.id === "node_x")!;
    expect(box.type).toBe("rectangle");
    expect(box.x + box.width / 2).toBe(500);
    expect(box.y + box.height / 2).toBe(400);
    expect(next.find((e) => e.type === "text" && e.containerId === "node_x")?.text).toBe("新节点");
    expect(boardPersistNodes(next).find((n) => n.id === "node_x")).toMatchObject({ kind: "rect", label: "新节点" });
  });

  it("imported (Mermaid) elements are normalised: monochrome ink, system font, safe unique ids", () => {
    const raw = [
      { ...makeElement("rectangle", "A", { x: 0, y: 0, width: 100, height: 40, strokeColor: "#1971c2", backgroundColor: "#a5d8ff" }) },
      { ...makeElement("text", "bad id!", { text: "x", originalText: "x", fontFamily: 1, fontSize: 16, width: 10, height: 20 }) },
    ];
    const out = normalizeImportedElements(raw as unknown as BoardElement[], new Set(["A"]), (i) => `mm_${i}`);
    expect(out.map((e) => e.id)).toEqual(["mm_0", "mm_1"]);
    expect(out.every((e) => e.strokeColor === "#0d0d0d")).toBe(true);
    expect(out[0]!.backgroundColor).toBe("transparent");
    expect(out[1]!.fontFamily).toBe(2);
  });
});

describe("board AI capsule", () => {
  const scene = boardSceneFromDoc(board(), []);
  it("marquee selection → node anchor + structured topology excerpt", () => {
    const label = scene.find((e) => e.type === "text" && e.containerId === "n_a")!;
    const ids = selectionNodeIds(scene, { [label.id]: true, n_b: true });
    expect(ids.sort()).toEqual(["n_a", "n_b"]);
    const c = buildBoardCapsule({ doc: board(), scene, selectedIds: { n_a: true }, headVersionId: "v_1" });
    expect(c).toMatchObject({ v: 1, editorKind: "board", source: "doc", targetId: "doc_b", baseVersionId: "v_1", anchor: { kind: "nodes", nodeIds: ["n_a"] } });
    expect(c.excerpt).toContain('#n_a rect "网关"');
    expect(c.excerpt).toContain("(选区外)");
    expect(sanitizeEditorCapsule(c)).toEqual(c);
    expect(toLegacyCapsule(c)).toMatchObject({ targetKind: "doc", targetId: "doc_b", selectionLabel: "1 个节点" });
  });

  it("no selection → whole board; ghosts never leak into the capsule", () => {
    const { doc, review } = withGhost();
    const s = boardSceneFromDoc(doc, [review]);
    const c = buildBoardCapsule({ doc, scene: s, selectedIds: { g_new: true }, headVersionId: null });
    expect(c.anchor).toEqual({ kind: "nodes", nodeIds: [] });
    expect(c.excerpt).toContain("[board] 2 个节点");
    expect(c.excerpt).not.toContain("g_new");
  });
});

describe("board chrome: monochrome theme, no font egress", () => {
  it("theme overrides Excalidraw primary / selection colours with app tokens only", () => {
    for (const v of ["--color-primary", "--color-primary-darker", "--color-primary-light", "--color-selection", "--color-surface-primary-container"]) {
      expect(BOARD_EXCALIDRAW_CSS).toMatch(new RegExp(`${v}:\\s*var\\(--`));
    }
    expect(BOARD_EXCALIDRAW_CSS).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    // Excalidraw's own undo / redo, menu, library and help are hidden (the shell owns history; one toolbar only)
    for (const sel of [".undo-redo-buttons", ".main-menu-trigger", ".App-toolbar", ".help-icon", ".sidebar-trigger"]) expect(BOARD_EXCALIDRAW_CSS).toContain(sel);
  });

  it("kernel stylesheet ships without its @font-face rules (no bundled third-party font files)", () => {
    const css = '.a{color:red}@font-face{font-family:Assistant;src:url("./fonts/Assistant/Assistant-Bold.woff2") format("woff2")}.b{x:url(data:image/png;base64,AA)}@font-face{font-family:X;src:url(x.woff2)}';
    const out = stripFontFaces(css);
    expect(out).toBe(".a{color:red}.b{x:url(data:image/png;base64,AA)}");
    const real = fs.readFileSync(path.resolve(here, "../../../../node_modules/@excalidraw/excalidraw/dist/prod/index.css"), "utf8");
    expect(real).toMatch(/@font-face/);
    expect(stripFontFaces(real)).not.toMatch(/@font-face|\.woff2/);
  });

  it("the canvas imports the kernel stylesheet as raw text, never as a processed asset", () => {
    const src = fs.readFileSync(path.join(here, "BoardCanvas.tsx"), "utf8");
    expect(src).toMatch(/@excalidraw\/excalidraw\/index\.css\?raw/);
    expect(src).not.toMatch(/import\s+["']@excalidraw\/excalidraw\/index\.css["']/);
  });

  it("font sources: only local(), data: and same-origin URLs are allowed", () => {
    const origin = "http://127.0.0.1:15300";
    expect(isAllowedFontSource("local(Helvetica)", origin)).toBe(true);
    expect(isAllowedFontSource("url(data:font/woff2;base64,AAAA)", origin)).toBe(true);
    expect(isAllowedFontSource("url(/assets/x.woff2)", origin)).toBe(true);
    expect(isAllowedFontSource('url("http://127.0.0.1:15300/f.woff2")', origin)).toBe(true);
    expect(isAllowedFontSource("url(https://esm.sh/@excalidraw/excalidraw@0.18.1/dist/prod/fonts/Excalifont.woff2)", origin)).toBe(false);
    expect(isAllowedFontSource("url(https://fonts.gstatic.com/x.woff2), local(A)", origin)).toBe(false);
    expect(isAllowedFontSource("url(//cdn.example.com/x.woff2)", origin)).toBe(false);
  });
});

describe("change keys · versionNonce and layer order are part of the identity", async () => {
  const { boardFullKey, boardSceneKey } = await import("./boardModel.ts");
  const { boardNodesToElements: toEls, makeElement: mk } = await import("@3pace/shared");
  const scene = [mk("rectangle", "k_a", { x: 0, y: 0, width: 10, height: 10 }), mk("rectangle", "k_b", { x: 20, y: 0, width: 10, height: 10 })];
  void toEls;
  it("same id + version, different versionNonce → different keys", () => {
    const other = scene.map((e) => (e.id === "k_a" ? { ...e, versionNonce: e.versionNonce + 1 } : e));
    expect(boardSceneKey(other)).not.toBe(boardSceneKey(scene));
    expect(boardFullKey(other)).not.toBe(boardFullKey(scene));
  });
  it("same elements in another layer order → different keys", () => {
    const rev = [...scene].reverse();
    expect(boardSceneKey(rev)).not.toBe(boardSceneKey(scene));
    expect(boardFullKey(rev)).not.toBe(boardFullKey(scene));
  });
  it("R5 #4 · same id / version / versionNonce / index but different content → different full key (server content tie-break)", () => {
    const other = scene.map((e) => (e.id === "k_a" ? { ...e, x: e.x + 10 } : e));
    expect(boardFullKey(other)).not.toBe(boardFullKey(scene));
    for (const patch of [{ text: "x" }, { strokeColor: "#ff0000" }, { width: 99 }, { points: [[0, 0], [5, 5]] as [number, number][] }, { groupIds: ["g"] }]) {
      expect(boardFullKey(scene.map((e) => (e.id === "k_b" ? { ...e, ...patch } : e)))).not.toBe(boardFullKey(scene));
    }
    // R6 #2 · the Rough.js seed is drawn: a seed-only winner must reach the canvas
    expect(boardFullKey(scene.map((e) => (e.id === "k_a" ? { ...e, seed: e.seed + 1 } : e)))).not.toBe(boardFullKey(scene));
    // R7 #3 · freedraw pressure is drawn too (stroke width along the path)
    const pen = mk("freedraw", "k_pen", { x: 0, y: 0, width: 10, height: 10, points: [[0, 0], [5, 5], [10, 10]], pressures: [0.5, 0.5, 0.5], simulatePressure: false } as never);
    const ink = [...scene, pen];
    expect(boardFullKey(ink.map((e) => (e.id === "k_pen" ? { ...e, pressures: [0.5, 0.9, 0.2] } : e)))).not.toBe(boardFullKey(ink));
    expect(boardFullKey(ink.map((e) => (e.id === "k_pen" ? { ...e, simulatePressure: true } : e)))).not.toBe(boardFullKey(ink));
    expect(boardFullKey(ink.map((e) => (e.id === "k_pen" ? { ...e, autoResize: false } : e)))).not.toBe(boardFullKey(ink));
    // bookkeeping that the server neither merges on nor renders does not count
    expect(boardFullKey(scene.map((e) => ({ ...e, updated: e.updated + 5 })))).toBe(boardFullKey(scene));
  });
  it("structurally identical copies → equal keys", () => {
    expect(boardFullKey(scene.map((e) => structuredClone(e)))).toBe(boardFullKey(scene));
    expect(boardSceneKey(scene.map((e) => structuredClone(e)))).toBe(boardSceneKey(scene));
  });
});
