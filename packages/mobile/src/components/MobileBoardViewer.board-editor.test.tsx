// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { boardNodesToElements, elementsToBoardNodes, makeElement, type BoardNode, type DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileApiClient } from "../api.ts";
import { DocAndCodeViewer } from "../screens/DocAndCodeViewer.tsx";
import { MobileBoardViewer, boardSvgShapes, fitViewport, pinchViewport } from "./MobileBoardViewer.tsx";

/**
 * Track 4 · mobile board: no longer blank — the board renders as vector shapes, pinch zoom (0.25–4×) / pan /
 * double-tap fit, and light annotation (ink, text) that goes through the ACL-checked annotate route.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SEED: BoardNode[] = [
  { id: "n_a", kind: "rect", x: 0, y: 0, w: 160, h: 60, label: "网关", connectToIds: ["n_b"] },
  { id: "n_b", kind: "note", x: 300, y: 0, w: 160, h: 60, label: "服务" },
];
const board = (over: Partial<DocItem> = {}): DocItem =>
  ({
    id: "doc_b",
    kind: "board",
    title: "架构",
    ownerId: "u_me",
    ownerName: "我",
    visibility: "private",
    grants: [],
    content: "",
    boardNodes: SEED,
    createdAt: 1,
    updatedAt: 1,
    ...over,
  }) as DocItem;

const api = new Proxy({ baseUrl: "http://127.0.0.1:19300" } as Record<string, unknown>, {
  get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve(null)),
}) as unknown as MobileApiClient;

let host: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn(async (_u: string, _i?: RequestInit) => new Response(JSON.stringify({ ok: true, added: ["x"] }), { status: 200 }));
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("board → vector shapes", () => {
  it("containers, labels, arrows and ink are drawn; ghosts are dashed and translucent", () => {
    const ghost = { ...makeElement("rectangle", "g1", { x: 600, y: 0, width: 100, height: 40 }), customData: { ghost: { reviewId: "r", hunkId: "r:0", op: "add" as const } } };
    const ink = makeElement("freedraw", "ink_1", { x: 0, y: 200, width: 40, height: 20, points: [[0, 0], [40, 20]], pressures: [], simulatePressure: true });
    const shapes = boardSvgShapes([...boardNodesToElements(SEED), ghost, ink]);
    expect(shapes.filter((s) => s.kind === "rect").map((s) => s.id)).toEqual(["n_a", "n_b", "g1"]);
    expect(shapes.find((s) => s.kind === "text" && s.text === "网关")).toBeTruthy();
    expect(shapes.filter((s) => s.kind === "arrow")).toHaveLength(1);
    expect(shapes.find((s) => s.id === "ink_1")?.kind).toBe("path");
    expect(shapes.find((s) => s.id === "g1")).toMatchObject({ dashed: true, opacity: 0.4 });
  });
});

describe("viewport math", () => {
  it("fit centres the content inside the screen with padding", () => {
    const v = fitViewport({ minX: 0, minY: 0, maxX: 400, maxY: 200 }, { width: 400, height: 800 }, 20);
    expect(v.scale).toBeCloseTo(0.9);
    expect(v.tx + 200 * v.scale).toBeCloseTo(200);
    expect(v.ty + 100 * v.scale).toBeCloseTo(400);
  });

  it("pinch zooms around the finger midpoint and clamps to 0.25–4×", () => {
    const start = { scale: 1, tx: 0, ty: 0 };
    const v = pinchViewport(start, [{ x: 100, y: 100 }, { x: 200, y: 100 }], [{ x: 50, y: 100 }, { x: 250, y: 100 }]);
    expect(v.scale).toBeCloseTo(2);
    // the scene point under the midpoint stays under it
    expect((150 - v.tx) / v.scale).toBeCloseTo(150);
    expect(pinchViewport(start, [{ x: 0, y: 0 }, { x: 10, y: 0 }], [{ x: 0, y: 0 }, { x: 1000, y: 0 }]).scale).toBe(4);
    expect(pinchViewport(start, [{ x: 0, y: 0 }, { x: 1000, y: 0 }], [{ x: 0, y: 0 }, { x: 10, y: 0 }]).scale).toBe(0.25);
  });
});

describe("MobileBoardViewer", () => {
  it("renders the board (not blank) and the annotation tools with ≥44pt targets", async () => {
    await act(async () => root.render(<MobileBoardViewer doc={board()} api={api} readOnly={false} />));
    const svg = host.querySelector("[data-board-svg]")!;
    expect(svg).toBeTruthy();
    expect(svg.textContent).toContain("网关");
    const pen = host.querySelector<HTMLButtonElement>('button[aria-label="批注"]')!;
    expect(pen).toBeTruthy();
    expect(parseInt(pen.style.minWidth, 10)).toBeGreaterThanOrEqual(44);
    expect(parseInt(pen.style.minHeight, 10)).toBeGreaterThanOrEqual(44);
  });

  it("ink annotation posts a freedraw element to the annotate route", async () => {
    await act(async () => root.render(<MobileBoardViewer doc={board()} api={api} readOnly={false} />));
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="批注"]')!.click());
    const surface = host.querySelector<HTMLElement>("[data-board-surface]")!;
    const ev = (type: string, x: number, y: number) => {
      const e = new PointerEvent(type, { pointerId: 1, clientX: x, clientY: y, bubbles: true, pointerType: "touch" });
      surface.dispatchEvent(e);
    };
    await act(async () => {
      ev("pointerdown", 10, 10);
      ev("pointermove", 30, 20);
      ev("pointermove", 60, 40);
      ev("pointerup", 60, 40);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:19300/api/docs/doc_b/board/annotate");
    const body = JSON.parse(String(init!.body)) as { elements: Array<Record<string, unknown>> };
    expect(body.elements).toHaveLength(1);
    expect(body.elements[0]).toMatchObject({ type: "freedraw" });
    expect((body.elements[0]!.points as unknown[]).length).toBeGreaterThanOrEqual(3);
    expect(String(body.elements[0]!.id)).toMatch(/^ink_/);
  });

  it("round 3 · a synced connector whose endpoint is missing stays in the data but is not drawn", async () => {
    const els = boardNodesToElements(SEED).filter((e) => e.id !== "n_b" && e.containerId !== "n_b");
    expect(els.some((e) => e.type === "arrow")).toBe(true);
    await act(async () => root.render(<MobileBoardViewer doc={board({ boardNodes: elementsToBoardNodes(els) })} api={api} readOnly />));
    const svg = host.querySelector("[data-board-svg]")!;
    expect(svg.textContent).toContain("网关");
    expect(svg.querySelectorAll("[data-shape-kind='arrow']")).toHaveLength(0);
    // with both endpoints the same data draws the arrow
    await act(async () => root.render(<MobileBoardViewer doc={board()} api={api} readOnly />));
    expect(host.querySelectorAll("[data-board-svg] [data-shape-kind='arrow']").length).toBe(1);
  });

  it("read-only boards show no annotation tools", async () => {
    await act(async () => root.render(<MobileBoardViewer doc={board()} api={api} readOnly />));
    expect(host.querySelector('button[aria-label="批注"]')).toBeNull();
    expect(host.querySelector("[data-board-svg]")).toBeTruthy();
  });

  it("a slim doc (no boardNodes) is fetched in full", async () => {
    const full = board({ boardNodes: elementsToBoardNodes(boardNodesToElements(SEED)) });
    const fetchDoc = vi.fn(async () => full);
    const a = new Proxy({ baseUrl: "http://x", fetchDoc } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve(null)) }) as unknown as MobileApiClient;
    await act(async () => root.render(<MobileBoardViewer doc={board({ boardNodes: undefined })} api={a} readOnly />));
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(fetchDoc).toHaveBeenCalledWith("doc_b");
    expect(host.querySelector("[data-board-svg]")!.textContent).toContain("服务");
  });
});

describe("DocAndCodeViewer · board branch", () => {
  it("opens boards in the board viewer with the 白板 badge", async () => {
    await act(async () =>
      root.render(<DocAndCodeViewer doc={board()} api={api} currentUserId="u_me" onSaveDocLocal={() => {}} onRevertDiffLocal={() => {}} onBack={() => {}} />),
    );
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(host.querySelector("[data-board-svg]")).toBeTruthy();
    expect(host.textContent).toContain("白板");
    expect(host.textContent).not.toContain("UI 画布");
  });
});
