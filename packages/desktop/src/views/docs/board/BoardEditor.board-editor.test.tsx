// @vitest-environment happy-dom
import { act, forwardRef, useImperativeHandle } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  boardNodesToElements,
  elementsToBoardNodes,
  makeElement,
  type BoardElement,
  type BoardNode,
  type DocItem,
  type ReviewDiffItem,
} from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_SNAPSHOT } from "../../../state/appTypes";

/**
 * BoardEditor wiring: tools live in the shell bar (one toolbar, no own undo / redo), read-only hides editing,
 * the ghost layer lands / discards AI hunks through the server route, and the AI capsule carries the selection
 * topology. The Excalidraw canvas is replaced by a recording stub (the kernel itself is covered by the viewport run).
 */
const calls = {
  replaced: [] as BoardElement[][],
  tools: [] as string[],
  selected: {} as Record<string, boolean>,
  scene: [] as BoardElement[],
  undo: 0,
  props: null as null | Record<string, unknown>,
};

let lastSceneProp: unknown = null;
vi.mock("./canvasSupport.ts", () => ({ isCanvasSupported: () => true }));
vi.mock("./BoardCanvas.tsx", () => ({
  default: forwardRef(function StubCanvas(props: Record<string, unknown>, ref) {
    calls.props = props;
    // like the kernel: `scene` is initial data; later changes arrive via replaceScene (or the user's edits)
    if (props.scene !== lastSceneProp) {
      lastSceneProp = props.scene;
      calls.scene = props.scene as BoardElement[];
    }
    useImperativeHandle(ref, () => ({
      setTool: (t: string) => calls.tools.push(t),
      getScene: () => calls.scene,
      getSelectedIds: () => calls.selected,
      replaceScene: (els: BoardElement[]) => {
        calls.replaced.push(els);
        calls.scene = els;
      },
      viewportCenter: () => ({ x: 400, y: 300 }),
      scrollToContent: () => {},
      undo: () => (calls.undo += 1),
      redo: () => {},
      exportSvg: async () => "<svg/>",
      exportPng: async () => new Blob(),
      importMermaid: async () => ({ ok: true as const, count: 0 }),
    }));
    return <div data-testid="board-canvas" />;
  }),
}));

const app = {
  snapshot: { ...EMPTY_SNAPSHOT, reviewDiffs: [] as ReviewDiffItem[] },
  theme: "light",
  docsAiThreadId: "th_ai",
  updateDocOptimistic: vi.fn(async () => undefined),
  sendMessage: vi.fn(async () => undefined),
  setDocsSelectionLabel: vi.fn(),
  setDocsAiPanelOpen: vi.fn(),
  setCapsuleDetached: vi.fn(),
};
vi.mock("../../../state/AppStateContext.tsx", () => ({
  useAppState: () => new Proxy(app as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve(undefined)) }),
}));
vi.mock("../shell/headVersion.ts", () => ({ useHeadVersionId: () => "v_head" }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { BoardEditor } = await import("../BoardEditor.tsx");
const { useEditorShellHistoryHost } = await import("../shell/editorShellBridge.tsx");
type EditorShellHistoryRegistration = import("../shell/editorShellBridge.tsx").EditorShellHistoryRegistration;

const SEED: BoardNode[] = [
  { id: "n_a", kind: "rect", x: 0, y: 0, w: 160, h: 60, label: "网关", connectToIds: ["n_b"] },
  { id: "n_b", kind: "rect", x: 300, y: 0, w: 160, h: 60, label: "服务" },
];
const board = (nodes: BoardNode[] = SEED): DocItem =>
  ({ id: "doc_b", kind: "board", title: "架构", boardNodes: nodes, ownerId: "me", grants: [], createdAt: 0, updatedAt: 0 }) as unknown as DocItem;

function ghostBoard(): { doc: DocItem; review: ReviewDiffItem } {
  const ghost = {
    ...makeElement("rectangle", "g_new", { x: 600, y: 0, width: 160, height: 60 }),
    customData: { ghost: { reviewId: "rev_1", hunkId: "rev_1:0", op: "add" as const } },
  };
  const review = {
    id: "rev_1",
    kind: "board",
    docId: "doc_b",
    summary: "加一个缓存层",
    botName: "Nova",
    status: "pending",
    hunks: [{ id: "rev_1:0", index: 0, anchor: { kind: "nodes", nodeIds: ["g_new"] }, op: "insert", before: "", after: '#g_new rect "缓存"', oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, status: "pending" }],
  } as unknown as ReviewDiffItem;
  return { doc: board(elementsToBoardNodes([...boardNodesToElements(SEED), ghost])), review };
}

let host: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ ok: true, applied: ["rev_1:0"] }), { status: 200 }));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  calls.replaced = [];
  calls.tools = [];
  calls.selected = {};
  calls.undo = 0;
  app.snapshot.reviewDiffs = [];
  app.updateDocOptimistic.mockClear();
  app.sendMessage.mockClear();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mount(doc: DocItem, readOnly = false) {
  await act(async () => {
    root.render(<BoardEditor doc={doc} readOnly={readOnly} />);
  });
  // lazy canvas
  await act(async () => {
    await Promise.resolve();
  });
}
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").includes(label));

describe("BoardEditor · toolbar", () => {
  it("one toolbar: tools + 添加节点, no own undo / redo; tool buttons drive the canvas", async () => {
    await mount(board());
    expect(button("添加节点")).toBeTruthy();
    for (const t of ["选择", "抓手", "矩形", "椭圆", "菱形", "箭头", "直线", "画笔", "文本", "手绘", "吸附", "自动布局", "Mermaid", "导出"]) expect(button(t), t).toBeTruthy();
    expect(button("撤销")).toBeUndefined();
    expect(button("重做")).toBeUndefined();
    act(() => button("矩形")!.click());
    act(() => button("画笔")!.click());
    expect(calls.tools).toEqual(["rectangle", "freedraw"]);
  });

  it("添加节点 → a labelled node at the viewport centre, saved through the legacy-compatible projection", async () => {
    await mount(board());
    act(() => button("添加节点")!.click());
    const scene = calls.replaced.at(-1)!;
    const box = scene.find((e) => e.type === "rectangle" && !["n_a", "n_b"].includes(e.id))!;
    expect(box.x + box.width / 2).toBe(400);
    act(() => (calls.props!.onSceneChange as (els: BoardElement[]) => void)(scene));
    act(() => vi.advanceTimersByTime(1000));
    expect(app.updateDocOptimistic).toHaveBeenCalledTimes(1);
    const [docId, patch] = app.updateDocOptimistic.mock.calls[0] as unknown as [string, { boardNodes: BoardNode[] }];
    expect(docId).toBe("doc_b");
    expect(patch.boardNodes.find((n) => n.id === box.id)).toMatchObject({ kind: "rect", label: expect.stringContaining("节点") });
    expect(patch.boardNodes.find((n) => n.id === "n_a")).toMatchObject({ connectToIds: ["n_b"] });
  });

  it("every save carries the element versions it was based on (server merges per element; concurrent edits survive)", async () => {
    await mount(board());
    const loaded = calls.scene.map((e) => ({ ...e }));
    const loadedBase = Object.fromEntries(loaded.map((e) => [e.id, e.version]));
    const report = calls.props!.onSceneChange as (els: BoardElement[]) => void;
    const first = loaded.map((e) => (e.id === "n_b" ? { ...e, x: e.x + 10, version: e.version + 1 } : e));
    act(() => report(first));
    act(() => vi.advanceTimersByTime(1000));
    const [, p1] = app.updateDocOptimistic.mock.calls[0] as unknown as [string, { boardBase: Record<string, number> }];
    expect(p1.boardBase).toEqual(loadedBase);
    // the next save is based on what this client last sent
    const second = first.map((e) => (e.id === "n_a" ? { ...e, y: e.y + 5, version: e.version + 1 } : e));
    act(() => report(second));
    act(() => vi.advanceTimersByTime(1000));
    const [, p2] = app.updateDocOptimistic.mock.calls[1] as unknown as [string, { boardBase: Record<string, number> }];
    expect(p2.boardBase).toEqual(Object.fromEntries(first.map((e) => [e.id, e.version])));
  });

  it("an unchanged scene (e.g. selection only) never saves", async () => {
    await mount(board());
    act(() => (calls.props!.onSceneChange as (els: BoardElement[]) => void)(calls.scene.map((e) => ({ ...e }))));
    act(() => vi.advanceTimersByTime(1000));
    expect(app.updateDocOptimistic).not.toHaveBeenCalled();
  });

  it("repeated identical change events (the kernel reports on every render) never re-render the editor — also after an undo", async () => {
    let history: EditorShellHistoryRegistration | null = null;
    function Host() {
      const h = useEditorShellHistoryHost();
      history = h.history;
      return (
        <h.Provider>
          <BoardEditor doc={board()} />
        </h.Provider>
      );
    }
    await act(async () => root.render(<Host />));
    await act(async () => Promise.resolve());
    const report = calls.props!.onSceneChange as (els: BoardElement[]) => void;
    const edited = calls.scene.map((e) => (e.id === "n_b" ? { ...e, x: e.x + 10, version: e.version + 1 } : e));
    act(() => report(edited));
    expect(history!.canUndo).toBe(true);
    act(() => history!.onUndo());
    expect(calls.undo).toBe(1);
    // the kernel answers the undo with the original scene, then keeps echoing it on every render
    const reverted = calls.scene.map((e) => ({ ...e, version: e.version + 2 }));
    act(() => report(reverted));
    const settled = calls.props;
    act(() => {
      for (let i = 0; i < 50; i++) report(reverted.map((e) => ({ ...e })));
    });
    expect(calls.props).toBe(settled);
    expect(history!.canRedo).toBe(true);
  });

  it("read-only: no editing tools, canvas in view mode", async () => {
    await mount(board(), true);
    expect(button("添加节点")).toBeUndefined();
    expect(button("矩形")).toBeUndefined();
    expect(calls.props!.readOnly).toBe(true);
  });

  it("auto layout rearranges overlapping nodes", async () => {
    await mount(board([...SEED.map((n) => ({ ...n, x: 0, y: 0 }))]));
    act(() => button("自动布局")!.click());
    const scene = calls.replaced.at(-1)!;
    const a = scene.find((e) => e.id === "n_a")!;
    const b = scene.find((e) => e.id === "n_b")!;
    expect(a.x === b.x && a.y === b.y).toBe(false);
  });
});

describe("BoardEditor · ghost layer", () => {
  it("lists pending AI hunks; 落图 posts the decision to the board review route", async () => {
    const { doc, review } = ghostBoard();
    app.snapshot.reviewDiffs = [review];
    await mount(doc);
    const layer = host.querySelector("[data-board-ghost-layer]")!;
    expect(layer.textContent).toContain("加一个缓存层");
    expect(layer.textContent).toContain("缓存");
    await act(async () => {
      button("落图")!.click();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toMatch(/\/api\/docs\/doc_b\/board\/reviews\/rev_1$/);
    expect(JSON.parse(String(init!.body))).toEqual({ decision: "accept", hunkIds: ["rev_1:0"] });
  });

  it("全部拒绝 discards the whole proposal; a permission card answer is surfaced, not swallowed", async () => {
    const { doc, review } = ghostBoard();
    app.snapshot.reviewDiffs = [review];
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, code: "FORBIDDEN_NEEDS_APPROVAL", message: "需要审批" }), { status: 200 }));
    await mount(doc);
    await act(async () => {
      button("全部拒绝")!.click();
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toEqual({ decision: "reject", scope: "all" });
    expect(host.textContent).toContain("审批");
  });

  it("no ghosts → no ghost layer", async () => {
    await mount(board());
    expect(host.querySelector("[data-board-ghost-layer]")).toBeNull();
  });
});

describe("BoardEditor · AI capsule", () => {
  it("marquee selection → structured board capsule sent with the AI action", async () => {
    await mount(board());
    calls.selected = { n_a: true };
    act(() => (calls.props!.onSelectionChange as (ids: Record<string, boolean>) => void)({ n_a: true }));
    act(() => button("AI")!.click());
    await act(async () => {
      button("整理成思维导图")!.click();
    });
    expect(app.sendMessage).toHaveBeenCalledTimes(1);
    const [threadId, text, opts] = app.sendMessage.mock.calls[0] as unknown as [string, string, { contextCapsule: { editor?: unknown }; contextCapsules: unknown[] }];
    expect(threadId).toBe("th_ai");
    expect(text).toContain("board_apply_ops");
    expect(opts.contextCapsules[0]).toMatchObject({ editorKind: "board", baseVersionId: "v_head", anchor: { kind: "nodes", nodeIds: ["n_a"] } });
    expect(opts.contextCapsule.editor).toMatchObject({ editorKind: "board" });
  });

  it("the marquee selection is published as a structured capsule for the side panel, and cleared when deselected", async () => {
    const { getBoardSelection } = await import("./boardSelectionStore.ts");
    await mount(board());
    calls.selected = { n_a: true };
    act(() => (calls.props!.onSelectionChange as (ids: Record<string, boolean>) => void)({ n_a: true }));
    expect(getBoardSelection("doc_b")).toMatchObject({ editorKind: "board", baseVersionId: "v_head", anchor: { kind: "nodes", nodeIds: ["n_a"] } });
    calls.selected = {};
    act(() => (calls.props!.onSelectionChange as (ids: Record<string, boolean>) => void)({}));
    expect(getBoardSelection("doc_b")).toBeNull();
  });
});

const { mergeClientBoardScene, mergeBoardReplicas, boardLayerOrder } = await import("@3pace/shared");
const { boardPersistNodes } = await import("./boardModel.ts");

describe("BoardEditor · change identity follows the server merge rule (versionNonce + layer order)", () => {
  const liveOf = (doc: DocItem) => boardNodesToElements(doc.boardNodes);
  const rerender = async (doc: DocItem) => {
    await act(async () => root.render(<BoardEditor doc={doc} />));
  };
  /** what the canvas shows / would export, against what the server holds */
  const sameAsServer = (server: DocItem) => {
    expect(calls.scene.map((e) => [e.id, e.version, e.versionNonce, e.x])).toEqual(liveOf(server).map((e) => [e.id, e.version, e.versionNonce, e.x]));
    expect(boardPersistNodes(calls.scene)).toEqual(boardPersistNodes(liveOf(server)));
  };

  it("same-version conflict: the server keeps the other copy (lower versionNonce) → the canvas converges to it", async () => {
    const seed = board();
    await mount(seed);
    const base = Object.fromEntries(liveOf(seed).map((e) => [e.id, e.version]));
    const a0 = liveOf(seed).find((e) => e.id === "n_a")!;
    // this desktop and another device both edit n_a once: same version, different nonces
    const mine = liveOf(seed).map((e) => (e.id === "n_a" ? { ...e, x: 11, version: a0.version + 1, versionNonce: 900_000 } : e));
    const theirs = liveOf(seed).map((e) => (e.id === "n_a" ? { ...e, x: 77, version: a0.version + 1, versionNonce: 7 } : e));
    calls.scene = mine; // the canvas now holds this desktop's copy
    act(() => (calls.props!.onSceneChange as (els: BoardElement[]) => void)(mine));
    act(() => vi.advanceTimersByTime(1000)); // saved
    // server: per-element merge of this save onto the other device's state (tie → lower nonce = theirs)
    const merged = mergeClientBoardScene(theirs, mine, base);
    expect(merged.find((e) => e.id === "n_a")!.x).toBe(77);
    const serverDoc = board(elementsToBoardNodes(merged));
    await rerender(serverDoc);
    sameAsServer(serverDoc);
  });

  it("R5 #4 · same id/version/nonce/index, different content: the server's content tie-break reaches the canvas", async () => {
    const seed = board();
    await mount(seed);
    const a0 = liveOf(seed).find((e) => e.id === "n_a")!;
    // both copies: identical (id, version, versionNonce, index); only x differs (20 here, 10 on the other device)
    const mine = boardLayerOrder(liveOf(seed).map((e) => (e.id === "n_a" ? { ...e, x: 20, version: a0.version + 1, versionNonce: 4242 } : e)));
    const theirs = boardLayerOrder(liveOf(seed).map((e) => (e.id === "n_a" ? { ...e, x: 10, version: a0.version + 1, versionNonce: 4242 } : e)));
    calls.scene = mine;
    act(() => (calls.props!.onSceneChange as (els: BoardElement[]) => void)(mine));
    act(() => vi.advanceTimersByTime(1000)); // saved
    const merged = boardNodesToElements(mergeBoardReplicas({ boardNodes: elementsToBoardNodes(theirs) }, { boardNodes: elementsToBoardNodes(mine) }).boardNodes);
    expect(merged.find((e) => e.id === "n_a")!.x).toBe(10); // the server's deterministic content tie-break
    const serverDoc = board(elementsToBoardNodes(merged));
    // precondition: the server copy differs from the canvas ONLY in content (same ids, versions, nonces, order)
    const ident = (els: BoardElement[]) => els.map((e) => `${e.id}:${e.version}:${e.versionNonce}:${e.index ?? ""}`);
    expect(ident(liveOf(serverDoc))).toEqual(ident(mine));
    await rerender(serverDoc);
    sameAsServer(serverDoc);
    expect(calls.scene.find((e) => e.id === "n_a")!.x).toBe(10);
  });

  it("R6 #2 · same id/version/nonce/index, only the seed differs: the server's content tie-break reaches the canvas", async () => {
    const seed = board();
    await mount(seed);
    const a0 = liveOf(seed).find((e) => e.id === "n_a")!;
    // both copies: identical (id, version, versionNonce, index); only x differs (20 here, 10 on the other device)
    const mine = boardLayerOrder(liveOf(seed).map((e) => (e.id === "n_a" ? { ...e, seed: 4_000_001, version: a0.version + 1, versionNonce: 4242 } : e)));
    const theirs = boardLayerOrder(liveOf(seed).map((e) => (e.id === "n_a" ? { ...e, seed: 4_000_000, version: a0.version + 1, versionNonce: 4242 } : e)));
    calls.scene = mine;
    act(() => (calls.props!.onSceneChange as (els: BoardElement[]) => void)(mine));
    act(() => vi.advanceTimersByTime(1000)); // saved
    const merged = boardNodesToElements(mergeBoardReplicas({ boardNodes: elementsToBoardNodes(theirs) }, { boardNodes: elementsToBoardNodes(mine) }).boardNodes);
    expect(merged.find((e) => e.id === "n_a")!.seed).toBe(4_000_000); // the server's deterministic content tie-break
    const serverDoc = board(elementsToBoardNodes(merged));
    // precondition: the server copy differs from the canvas ONLY in content (same ids, versions, nonces, order)
    const ident = (els: BoardElement[]) => els.map((e) => `${e.id}:${e.version}:${e.versionNonce}:${e.index ?? ""}`);
    expect(ident(liveOf(serverDoc))).toEqual(ident(mine));
    await rerender(serverDoc);
    sameAsServer(serverDoc);
    expect(calls.scene.find((e) => e.id === "n_a")!.seed).toBe(4_000_000);
  });

  for (const [field, mineV, theirsV] of [
    ["pressures", [0.5, 0.5, 0.5, 0.5], [0.2, 0.9, 0.4, 0.1]],
    ["simulatePressure", true, false],
  ] as const) {
    it(`R7 #3 · freedraw copies differing only in ${field}: the server's content tie-break reaches the canvas`, async () => {
      const penOf = (v: unknown) =>
        ({ ...makeElement("freedraw", "pen_r7", { x: 10, y: 200, width: 30, height: 30 }), points: [[0, 0], [10, 10], [20, 5], [30, 30]], pressures: [0.5, 0.5, 0.5, 0.5], simulatePressure: false, version: 4, versionNonce: 4242, [field]: v }) as BoardElement;
      const start = board(elementsToBoardNodes([...liveOf(board()), penOf(mineV)]));
      await mount(start);
      const mine = boardLayerOrder(liveOf(start));
      calls.scene = mine;
      act(() => (calls.props!.onSceneChange as (els: BoardElement[]) => void)(mine));
      act(() => vi.advanceTimersByTime(1000));
      const theirs = mine.map((e) => (e.id === "pen_r7" ? { ...e, [field]: theirsV } : e));
      const merged = boardNodesToElements(mergeBoardReplicas({ boardNodes: elementsToBoardNodes(theirs) }, { boardNodes: elementsToBoardNodes(mine) }).boardNodes);
      const won = merged.find((e) => e.id === "pen_r7")!;
      const kept = JSON.stringify(won[field]) === JSON.stringify(mineV) ? null : won[field];
      // the merge keeps whichever copy sorts lower; make sure the server copy is the OTHER one
      const serverEls = kept === null ? boardLayerOrder(mine.map((e) => (e.id === "pen_r7" ? { ...e, [field]: theirsV } : e))) : merged;
      const serverDoc = board(elementsToBoardNodes(serverEls));
      const ident = (els: BoardElement[]) => els.map((e) => `${e.id}:${e.version}:${e.versionNonce}:${e.index ?? ""}`);
      expect(ident(liveOf(serverDoc))).toEqual(ident(mine));
      expect(JSON.stringify(liveOf(serverDoc).find((e) => e.id === "pen_r7")![field])).toBe(JSON.stringify(theirsV));
      const replaced = calls.replaced.length;
      await rerender(serverDoc);
      expect(calls.replaced.length).toBe(replaced + 1);
      expect(JSON.stringify(calls.scene.find((e) => e.id === "pen_r7")![field])).toBe(JSON.stringify(theirsV));
    });
  }

  it("a pure layer-order change (same ids, versions) from the server reaches the canvas", async () => {
    const seed = board();
    await mount(seed);
    const els = liveOf(seed);
    const reordered = [...els].reverse();
    const serverDoc = board(elementsToBoardNodes(reordered));
    // precondition: same ids + versions, different order
    expect(liveOf(serverDoc).map((e) => `${e.id}:${e.version}`).sort()).toEqual(els.map((e) => `${e.id}:${e.version}`).sort());
    expect(liveOf(serverDoc).map((e) => e.id)).not.toEqual(els.map((e) => e.id));
    await rerender(serverDoc);
    sameAsServer(serverDoc);
  });

  it("a local reorder (same versions) is a change to save", async () => {
    await mount(board());
    const reversed = [...calls.scene].reverse().map((e) => ({ ...e }));
    act(() => (calls.props!.onSceneChange as (els: BoardElement[]) => void)(reversed));
    act(() => vi.advanceTimersByTime(1000));
    expect(app.updateDocOptimistic).toHaveBeenCalledTimes(1);
  });
});
