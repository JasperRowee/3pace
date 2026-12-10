// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { applySlideOps, emptyDeck, serializeDeck } from "@3pace/canvas-core";
import type { DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileApiClient } from "../api.ts";
import { DocAndCodeViewer } from "../screens/DocAndCodeViewer.tsx";
import { MobileSlideViewer, clampSlide, swipeStep } from "./MobileSlideViewer.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const here = path.dirname(fileURLToPath(import.meta.url));

const deck = (() => {
  const r = applySlideOps(emptyDeck(), [
    { op: "apply_layout", id: "pg_s1", layout: "title", title: "封面标题" },
    { op: "set_slide_meta", id: "pg_s1", notes: "开场备注" },
    { op: "add_slide", id: "pg_2", title: "第二页标题", bullets: ["要点"], notes: "第二页备注" },
  ]);
  if (!r.ok) throw new Error(r.reason);
  return serializeDeck(r.deck);
})();
const slideDoc = (content: string, over: Partial<DocItem> = {}): DocItem =>
  ({ id: "doc_s", kind: "slide", title: "简报", ownerId: "u_me", ownerName: "我", visibility: "private", grants: [], content, createdAt: 1, updatedAt: 1, ...over }) as DocItem;
const api = new Proxy({ baseUrl: "http://127.0.0.1:19300" } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve(null)) }) as unknown as MobileApiClient;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const touch = (el: Element, type: "touchstart" | "touchend", x: number, y = 100) => {
  const t = { clientX: x, clientY: y, identifier: 1, target: el };
  const ev = new Event(type, { bubbles: true }) as Event & { touches: unknown[]; changedTouches: unknown[] };
  ev.touches = type === "touchstart" ? [t] : [];
  ev.changedTouches = [t];
  el.dispatchEvent(ev);
};

describe("swipe logic", () => {
  it("±40 px horizontal swipes change slides; short or vertical swipes do not", () => {
    expect(swipeStep(200, 100)).toBe(1);
    expect(swipeStep(100, 200)).toBe(-1);
    expect(swipeStep(100, 130)).toBe(0);
    expect(swipeStep(100, 160, 0, 300)).toBe(0);
    expect(clampSlide(5, 2)).toBe(1);
    expect(clampSlide(-1, 2)).toBe(0);
  });
});

describe("MobileSlideViewer", () => {
  it("renders the slide SVG, swipes to the next slide and shows its speaker notes; 44pt targets", async () => {
    await act(async () => root.render(<MobileSlideViewer doc={slideDoc(deck)} />));
    expect(host.querySelector("[data-slide-svg] svg")).toBeTruthy();
    expect(host.textContent).toContain("封面标题");
    const stage = host.querySelector("[data-slide-stage]")!;
    await act(async () => {
      touch(stage, "touchstart", 300);
      touch(stage, "touchend", 200);
    });
    expect(host.querySelector("[data-slide-svg]")!.textContent).toContain("第二页标题");
    const notesBtn = host.querySelector<HTMLButtonElement>('button[aria-label="演讲者备注"]')!;
    await act(async () => notesBtn.click());
    expect(host.querySelector("[data-slide-notes]")!.textContent).toBe("第二页备注");
    for (const b of host.querySelectorAll<HTMLButtonElement>("button")) {
      expect(parseInt(b.style.minHeight, 10)).toBeGreaterThanOrEqual(44);
    }
  });

  it("DocAndCodeViewer: deck bodies open the new viewer, legacy slides keep the old view", async () => {
    await act(async () => root.render(<DocAndCodeViewer doc={slideDoc(deck)} api={api} currentUserId="u_me" onSaveDocLocal={() => {}} onRevertDiffLocal={() => {}} onBack={() => {}} />));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(host.querySelector("[data-slide-viewer]")).toBeTruthy();
    const legacy = slideDoc("<section>旧</section>", { slides: [{ id: "s1", title: "旧版标题", bullets: ["旧要点"] }] });
    await act(async () => root.render(<DocAndCodeViewer doc={legacy} api={api} currentUserId="u_me" onSaveDocLocal={() => {}} onRevertDiffLocal={() => {}} onBack={() => {}} />));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(host.querySelector("[data-slide-viewer]")).toBeNull();
    expect(host.textContent).toContain("旧版标题");
  });

  it("mobile imports only the pure canvas-core entry (no konva renderer)", () => {
    const src = fs.readFileSync(path.join(here, "MobileSlideViewer.tsx"), "utf8") + fs.readFileSync(path.join(here, "../screens/DocAndCodeViewer.tsx"), "utf8");
    expect(src).not.toMatch(/canvas-core\/render|from "konva"/);
    expect(src).not.toMatch(/#1a73e8|#007aff/i);
  });
});
