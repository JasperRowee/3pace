// @vitest-environment happy-dom
/**
 * Track 6 slide editor UI (happy-dom, konva stage mocked): rail / notes / inspector / presenter / export / review,
 * the autosave payload, and the Swiss mono colour rule for every slide file.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applySlideOps, emptyDeck, parseDeck, serializeDeck, slideOrder } from "@3pace/canvas-core";

vi.mock("@3pace/canvas-core/render", () => ({
  mountDesignStage: () => ({ setScene() {}, setHighlight() {}, setSelection() {}, setReadOnly() {}, setTool() {}, setTheme() {}, fit() {}, resize() {}, destroy() {}, getViewport: () => ({ x: 0, y: 0, zoom: 1 }), cancelDraft() {} }),
}));
const app = { snapshot: { reviewDiffs: [] as unknown[] }, docsAiPanelOpen: false, setDocsAiPanelOpen: vi.fn(), refreshSnapshot: vi.fn(async () => {}) };
vi.mock("../../../state/AppStateContext.tsx", () => ({ useAppState: () => app }));
vi.mock("../shell/headVersion.ts", () => ({ useHeadVersionId: () => "ver_1" }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { SlideEditorRoot } = await import("./SlideEditorRoot.tsx");
const { SlideReviewLayer } = await import("./SlideReviewLayer.tsx");
const { PresenterMode } = await import("./PresenterMode.tsx");
const { slideReviewModel } = await import("./slideReview.ts");
const { getSlideSelection } = await import("./slideSelectionStore.ts");

const here = path.dirname(fileURLToPath(import.meta.url));
const DECK = (() => {
  const r = applySlideOps(emptyDeck(), [
    { op: "apply_layout", id: "pg_s1", layout: "title", title: "封面标题" },
    { op: "set_slide_meta", id: "pg_s1", notes: "开场备注" },
    { op: "add_slide", id: "pg_2", title: "第二页", bullets: ["要点"], notes: "第二页备注" },
    { op: "add_slide", id: "pg_3", title: "第三页" },
  ]);
  if (!r.ok) throw new Error(r.reason);
  return serializeDeck(r.deck);
})();
const doc = (content = DECK) => ({ id: "doc_s", kind: "slide", title: "简报", ownerId: "u", ownerName: "我", visibility: "private", grants: [], content, docRev: 1, createdAt: 1, updatedAt: 1 }) as never;

let host: HTMLDivElement;
let root: Root;
let calls: Array<{ url: string; method: string; body: unknown }>;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  calls = [];
  app.snapshot.reviewDiffs = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ ok: true, fonts: [], doc: { docRev: 2 } }), { status: 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const q = <T extends Element = HTMLElement>(sel: string, el: ParentNode = document) => el.querySelector<T>(sel)!;
const btn = (label: string) => q<HTMLButtonElement>(`button[aria-label="${label}"]`);
const key = (el: Element, k: string, extra: KeyboardEventInit = {}) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...extra }));
const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));

describe("SlideEditorRoot", () => {
  it("rail: thumbnails, select, ⌘D duplicate, Delete, keyboard ↓; AI capsule follows the slide", async () => {
    await act(async () => root.render(<SlideEditorRoot doc={doc()} />));
    const thumbs = () => [...document.querySelectorAll("[data-thumb]")].map((e) => e.getAttribute("data-thumb"));
    expect(thumbs()).toEqual(["pg_s1", "pg_2", "pg_3"]);
    expect(q("[data-thumb] svg")).toBeTruthy();
    expect(q("[data-slide-page]").textContent).toBe("1 / 3");
    await act(async () => q('[data-thumb="pg_2"]').dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 })));
    await act(async () => window.dispatchEvent(new PointerEvent("pointerup")));
    expect(q("[data-slide-page]").textContent).toBe("2 / 3");
    expect(getSlideSelection("doc_s")?.anchor).toEqual({ kind: "slides", slideIds: ["pg_2"] });
    expect(getSlideSelection("doc_s")?.editorKind).toBe("slide");
    const list = q('[role="listbox"][aria-label="幻灯片"]');
    await act(async () => key(list, "d", { metaKey: true }));
    expect(thumbs()).toHaveLength(4);
    expect(q("[data-slide-page]").textContent).toBe("3 / 4");
    await act(async () => key(list, "Delete"));
    expect(thumbs()).toEqual(["pg_s1", "pg_2", "pg_3"]);
    await act(async () => key(list, "ArrowDown"));
    expect(q("[data-slide-page]").textContent).toBe("3 / 3");
  });

  it("rail multi-select: ⌘-click / Shift-click select several slides; the AI capsule carries all of them; Delete removes them", async () => {
    await act(async () => root.render(<SlideEditorRoot doc={doc()} />));
    const down = (id: string, extra: PointerEventInit = {}) =>
      act(async () => {
        q(`[data-thumb="${id}"]`).dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, ...extra }));
        window.dispatchEvent(new PointerEvent("pointerup"));
      });
    const selected = () => [...document.querySelectorAll('[data-thumb][aria-selected="true"]')].map((e) => e.getAttribute("data-thumb"));
    await down("pg_2");
    await down("pg_3", { metaKey: true });
    expect(selected()).toEqual(["pg_2", "pg_3"]);
    expect(getSlideSelection("doc_s")?.anchor).toEqual({ kind: "slides", slideIds: ["pg_2", "pg_3"] });
    expect(getSlideSelection("doc_s")?.label).toContain("第 2、3 页");
    // Shift extends from the anchor (the last ⌘-clicked slide, pg_3) — Keynote / Finder convention
    await down("pg_s1", { shiftKey: true });
    expect(selected()).toEqual(["pg_s1", "pg_2", "pg_3"]);
    expect(getSlideSelection("doc_s")?.anchor).toEqual({ kind: "slides", slideIds: ["pg_s1", "pg_2", "pg_3"] });
    await down("pg_s1", { ctrlKey: true });
    expect(selected()).toEqual(["pg_2", "pg_3"]);
    await act(async () => key(q('[role="listbox"][aria-label="幻灯片"]'), "Delete"));
    expect([...document.querySelectorAll("[data-thumb]")].map((e) => e.getAttribute("data-thumb"))).toEqual(["pg_s1"]);
    expect(getSlideSelection("doc_s")?.anchor).toEqual({ kind: "slides", slideIds: ["pg_s1"] });
    // a plain click collapses back to one slide
    await down("pg_s1");
    expect(selected()).toEqual(["pg_s1"]);
  });

  it("autosave PATCHes only {content, baseFingerprint}; notes commit after IME composition ends", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => root.render(<SlideEditorRoot doc={doc()} />));
    const ta = q<HTMLTextAreaElement>('textarea[aria-label="编辑演讲者备注"]');
    expect(ta.value).toBe("开场备注");
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      ta.focus();
      ta.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      setValue.call(ta, "开场备注 zhong");
      ta.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
      vi.advanceTimersByTime(2000);
    });
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(0);
    await act(async () => {
      setValue.call(ta, "开场备注 中文");
      ta.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "中文" }));
      vi.advanceTimersByTime(450);
    });
    await act(async () => {
      vi.advanceTimersByTime(700);
    });
    vi.useRealTimers();
    await flush();
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch?.url).toMatch(/\/api\/docs\/doc_s$/);
    expect(Object.keys(patch!.body as object).sort()).toEqual(["baseFingerprint", "content"]);
    expect(parseDeck((patch!.body as { content: string }).content).deck.slides.get("pg_s1")?.notes).toBe("开场备注 中文");
  });

  it("notes collapse; inspector switches the layout; export menu offers PPTX and PDF", async () => {
    await act(async () => root.render(<SlideEditorRoot doc={doc()} />));
    const toggle = q<HTMLButtonElement>('section[aria-label="演讲者备注"] > button');
    await act(async () => toggle.click());
    expect(document.querySelector('textarea[aria-label="编辑演讲者备注"]')).toBeNull();
    const radio = [...document.querySelectorAll<HTMLButtonElement>('[data-slide-inspector] [role="radio"]')].find((b) => b.textContent === "空白")!;
    await act(async () => radio.click());
    expect(radio.getAttribute("aria-checked")).toBe("true");
    const exportBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label")?.startsWith("导出") || b.title?.startsWith("导出"))!;
    await act(async () => exportBtn.click());
    expect([...document.querySelectorAll('[role="menuitem"][data-export]')].map((e) => e.textContent)).toEqual([expect.stringContaining("导出 PPTX"), expect.stringContaining("导出 PDF")]);
  });

  it("legacy bodies open as a deck in memory and are not written until edited", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const legacy = { ...(doc("") as object), content: "<section><h1>旧版</h1></section>", slides: [{ id: "s1", title: "旧版", bullets: ["a"] }] } as never;
    await act(async () => root.render(<SlideEditorRoot doc={legacy} />));
    await act(async () => vi.advanceTimersByTime(2000));
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(0);
    expect(document.querySelectorAll("[data-thumb]").length).toBe(1);
  });
});

describe("SlideEditorRoot · lossy legacy docs (Astra 6.2 round 2)", () => {
  it("a legacy doc the deck cannot hold opens read-only with the reason; nothing is ever written", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const slides = Array.from({ length: 201 }, (_, i) => ({ id: `p${i + 1}`, title: `第 ${i + 1} 页`, bullets: ["x"] }));
    const legacy = { ...(doc("") as object), content: "", slides } as never;
    await act(async () => root.render(<SlideEditorRoot doc={legacy} />));
    const banner = q('[role="status"][data-slide-lossy]');
    expect(banner.textContent).toContain("201");
    expect(banner.textContent).toContain("只读");
    expect(btn("新建幻灯片")?.disabled ?? true).toBe(true);
    expect(document.querySelector('textarea[aria-label="编辑演讲者备注"]')?.hasAttribute("readonly") ?? true).toBe(true);
    await act(async () => key(q('[role="listbox"][aria-label="幻灯片"]'), "d", { metaKey: true }));
    await act(async () => vi.advanceTimersByTime(3000));
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(0);
    expect(document.querySelectorAll("[data-thumb]").length).toBe(200);
  });
});

describe("PresenterMode", () => {
  it("→ / digits + Enter / End / Esc; presenter view shows next + notes + timer controls; strip jumps", async () => {
    const deck = parseDeck(DECK).deck;
    const onExit = vi.fn();
    await act(async () => root.render(<PresenterMode deck={deck} order={slideOrder(deck)} start={0} onExit={onExit} />));
    const page = () => q("[data-presenter-page]").textContent;
    expect(page()).toBe("1 / 3");
    await act(async () => key(window as never, "ArrowRight"));
    expect(page()).toBe("2 / 3");
    await act(async () => {
      key(window as never, "3");
      key(window as never, "Enter");
    });
    expect(page()).toBe("3 / 3");
    await act(async () => key(window as never, "Home"));
    await act(async () => btn("演讲者视图").click());
    expect(q("[data-present-next]").getAttribute("data-present-next")).toBe("pg_2");
    expect(q("[data-presenter-notes]").textContent).toBe("开场备注");
    expect(q("[data-presenter-timer]").textContent).toMatch(/^\d\d:\d\d$/);
    await act(async () => btn("暂停计时").click());
    expect(btn("开始计时")).toBeTruthy();
    await act(async () => btn("重置计时").click());
    expect(q("[data-presenter-timer]").textContent).toBe("00:00");
    await act(async () => btn("缩略图").click());
    await act(async () => btn("跳到第 3 页").click());
    expect(page()).toBe("3 / 3");
    await act(async () => key(window as never, "Escape"));
    expect(onExit).toHaveBeenCalledWith(2);
  });
});

describe("SlideReviewLayer", () => {
  const lines = DECK.split("\n");
  const titleLine = lines.find((l) => l.includes("封面标题"))!;
  const after = DECK.replace(titleLine, titleLine.replace("封面标题", "AI 新标题"));
  const idx = lines.indexOf(titleLine);
  const hunk = { id: "h_1", index: 0, before: titleLine, after: titleLine.replace("封面标题", "AI 新标题"), status: "pending", op: "replace", anchor: { kind: "text", from: 0, to: 0, lineStart: idx + 1, lineEnd: idx + 1 }, oldStart: idx + 1, oldLines: 1, newStart: idx + 1, newLines: 1 };
  const review = { id: "rev_1", docId: "doc_s", status: "pending", pendingApply: true, botName: "Nova", beforeText: DECK, afterText: after, hunks: [hunk] };

  it("Before / After SVG of the slide; accept one hunk; whole review batch", async () => {
    const model = slideReviewModel([review as never], "doc_s", DECK)!;
    expect(model.groups.map((g) => g.slideId)).toEqual(["pg_s1"]);
    const onDecided = vi.fn();
    await act(async () => root.render(<SlideReviewLayer model={model} readOnly={false} onClose={() => {}} onDecided={onDecided} />));
    expect(q('[data-review-pane="Before"]').textContent).toContain("封面标题");
    expect(q('[data-review-pane="After"]').textContent).toContain("AI 新标题");
    await act(async () => btn("接受此处").click());
    await flush();
    expect(calls.at(-1)).toMatchObject({ url: expect.stringMatching(/\/api\/reviews\/rev_1\/hunks\/h_1$/), method: "POST", body: { decision: "accept" } });
    const all = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "全部接受")!;
    await act(async () => all.click());
    await flush();
    expect(calls.at(-1)).toMatchObject({ url: expect.stringMatching(/\/api\/reviews\/rev_1\/hunks-batch$/), body: { hunkIds: ["h_1"], decision: "accept" } });
    expect(onDecided).toHaveBeenCalledWith(null);
  });
});

describe("Swiss mono", () => {
  it("no Apple / Google blue anywhere in the slide editor", () => {
    const dir = here;
    const files = [...fs.readdirSync(dir).filter((f) => /\.(tsx?|mjs|html)$/.test(f) && !f.includes(".test.")).map((f) => path.join(dir, f))];
    const vp = path.join(dir, "viewport");
    if (fs.existsSync(vp)) files.push(...fs.readdirSync(vp).filter((f) => /\.(tsx?|html)$/.test(f)).map((f) => path.join(vp, f)));
    for (const f of files) expect(fs.readFileSync(f, "utf8"), f).not.toMatch(/#1a73e8|#007aff|rgb\(\s*26,\s*115,\s*232\)|rgb\(\s*0,\s*122,\s*255\)/i);
  });
});
