// @vitest-environment happy-dom
/**
 * Track 5 · Astra 6.2 REJECT round 6 (desktop) · #3: the review layer offers what the review's TYPE supports.
 *  - a pending proposal (`pendingApply`): per-hunk buttons AND the atomic artboard batch (「全部接受 / 全部拒绝」);
 *  - a legacy write-first review (already in the body): the batch route does not handle it (404), so no bulk buttons —
 *    its per-hunk decisions (the shared hunk route) stay available.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseScene, serializeScene } from "@3pace/canvas-core";

vi.mock("@3pace/canvas-core/render", () => ({
  mountDesignStage: () => ({ setScene() {}, setHighlight() {}, fit() {}, resize() {}, destroy() {} }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { DesignReviewLayer } = await import("./DesignReviewLayer.tsx");
const { designReviewModel } = await import("./designReview.ts");

const SCENE = [
  '{"v":1,"kind":"3pace-design","mode":"design","meta":{}}',
  '{"t":"page","id":"pg_1","z":"V","name":"Page 1"}',
  '{"t":"node","id":"nd_a","type":"frame","parentId":"pg_1","z":"V","name":"A","x":0,"y":0,"w":400,"h":300,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"clip":true,"radius":[0,0,0,0],"preset":"free"}',
  '{"t":"node","id":"nd_a1","type":"rect","parentId":"nd_a","z":"V","name":"A1","x":0,"y":0,"w":10,"h":10,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[],"radius":[0,0,0,0]}',
  '{"t":"end"}',
].join("\n");
const canon = serializeScene(parseScene(SCENE).scene);
const a1 = canon.split("\n").find((l) => l.includes('"id":"nd_a1"'))!;
const a1ai = a1.replace('"name":"A1"', '"name":"A1-AI"');
const hunk = { id: "h_a1", index: 0, before: a1, after: a1ai, status: "pending", op: "replace", anchor: { kind: "text", from: 0, to: 0, lineStart: 1, lineEnd: 1 }, oldStart: 1, oldLines: 1, newStart: 1, newLines: 1 };

function modelOf(pendingApply: boolean) {
  const review = pendingApply
    ? { id: "rev_p", docId: "doc_d", status: "pending", pendingApply: true, beforeText: canon, afterText: canon.replace(a1, a1ai), hunks: [hunk] }
    : { id: "rev_legacy", docId: "doc_d", status: "pending", beforeText: canon, afterText: canon.replace(a1, a1ai), hunks: [hunk] };
  const live = pendingApply ? canon : canon.replace(a1, a1ai);
  return designReviewModel([review as never], "doc_d", live)!;
}

let host: HTMLDivElement;
let root: Root;
let calls: string[];
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  calls = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ ok: true, review: {} }), { status: 200 });
  }));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function mount(pendingApply: boolean) {
  const onDecided = vi.fn();
  await act(async () => {
    root.render(<DesignReviewLayer model={modelOf(pendingApply)} readOnly={false} urlFor={() => null} assetsVersion={0} onClose={() => {}} onDecided={onDecided} />);
  });
  return onDecided;
}
const buttonByText = (t: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === t);
const buttonByLabel = (l: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${l}"]`);

describe("R6 #3 · review actions follow the review type", () => {
  it("pending proposal: bulk buttons send ONE batch request; per-hunk buttons are there too", async () => {
    await mount(true);
    expect(buttonByText("全部接受")).toBeTruthy();
    expect(buttonByText("全部拒绝")).toBeTruthy();
    expect(buttonByLabel("接受此处")).toBeTruthy();
    await act(async () => buttonByText("全部接受")!.click());
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/\/api\/reviews\/rev_p\/hunks-batch$/);
  });

  it("legacy write-first review: no bulk buttons (never a 404 batch); per-hunk accept / reject use the hunk route", async () => {
    const onDecided = await mount(false);
    expect(buttonByText("全部接受")).toBeUndefined();
    expect(buttonByText("全部拒绝")).toBeUndefined();
    expect(buttonByLabel("接受此处")).toBeTruthy();
    expect(buttonByLabel("拒绝此处")).toBeTruthy();
    await act(async () => buttonByLabel("拒绝此处")!.click());
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/\/api\/reviews\/rev_legacy\/hunks\/h_a1$/);
    expect(calls.some((u) => u.includes("hunks-batch"))).toBe(false);
    expect(onDecided).toHaveBeenCalledWith(null);
  });
});
