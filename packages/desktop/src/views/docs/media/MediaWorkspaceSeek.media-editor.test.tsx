// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import fs from "node:fs";
import path from "node:path";
import {
  applyMediaOps,
  createDefaultMediaProject,
  parseMediaContent,
  serializeMediaProject,
  type DocItem,
  type MediaProjectV2,
  type ReviewDiffItem,
} from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_SNAPSHOT } from "../../../state/appTypes";

const app: Record<string, unknown> = {};
vi.mock("../../../state/AppStateContext.tsx", () => {
  const state = new Proxy(app, { get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve(undefined)) });
  return { useAppState: () => state };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { MediaEditorRoot } = await import("./MediaEditorRoot");

function baseProject(): MediaProjectV2 {
  const r = applyMediaOps(
    createDefaultMediaProject("访谈"),
    [
      { op: "add_asset", asset: { id: "ast_v", kind: "video", src: "/api/attachments/att_v/talk.mp4", name: "talk.mp4", durationMs: 10_000, hasAudio: true, hasVideo: true } },
      { op: "insert_clip", clip: { id: "clp_1", trackId: "trk_v1", assetId: "ast_v", startMs: 0 } },
      {
        op: "set_transcript",
        transcript: {
          assetId: "ast_v",
          lang: "zh",
          engine: "t",
          precision: "word",
          words: [
            { id: "w_1", text: "大家", startMs: 0, endMs: 400 },
            { id: "w_2", text: "嗯", startMs: 500, endMs: 900 },
            { id: "w_3", text: "好", startMs: 1000, endMs: 1400 },
          ],
        },
      },
    ],
    { trusted: true },
  );
  if (!r.ok) throw new Error(r.reason);
  return r.project;
}

function mediaDoc(p: MediaProjectV2, over: Partial<DocItem> = {}): DocItem {
  return { id: "doc_m", title: "访谈", kind: "media", ownerId: "u_me", ownerName: "我", visibility: "private", grants: [], content: serializeMediaProject(p), createdAt: 1, updatedAt: 1, ...over } as DocItem;
}

let host: HTMLDivElement;
let root: Root;
let fetchCalls: Array<{ url: string; init?: RequestInit }>;
let caps: Record<string, unknown>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  fetchCalls = [];
  caps = { ok: true, ffmpegAvailable: false, ffmpegPath: null };
  globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    fetchCalls.push({ url: u, init });
    const body = u.includes("/api/media/capabilities") ? caps : { ok: true, review: { id: "rv_1", hunks: [] } };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  for (const k of Object.keys(app)) delete app[k];
  Object.assign(app, {
    snapshot: { ...EMPTY_SNAPSHOT, reviewDiffs: [] },
    theme: "dark",
    updateDocOptimistic: vi.fn(async () => {}),
    setDocsSelectionLabel: vi.fn(),
    setDocsAiPanelOpen: vi.fn(),
    setCapsuleDetached: vi.fn(),
    sendMessage: vi.fn(async () => true),
    docsAiThreadId: "",
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

async function mount(doc: DocItem, extra: Record<string, unknown> = {}) {
  await act(async () => {
    root.render(<MediaEditorRoot doc={doc} readOnly={false} headVersionId="v_1" initialMode="cut" {...extra} />);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);

/**
 * Track 8 · Astra REJECT round 2 · #5 (workspace wiring): a keyboard frame step / jump while playing moves the
 * audio master clock; a clock report from before the seek never pulls the playhead back.
 */
class FakeAudioContext {
  static last: FakeAudioContext | null = null;
  currentTime = 10;
  destination = {};
  constructor() {
    FakeAudioContext.last = this;
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
  decodeAudioData() {
    return new Promise<AudioBuffer>(() => {});
  }
  createGain() {
    return { gain: { value: 1 }, connect: () => ({}) };
  }
  createBufferSource() {
    return { buffer: null, connect: (g: unknown) => g, start: () => {}, stop: () => {}, disconnect: () => {} };
  }
}
let rafQueue: FrameRequestCallback[] = [];
const flushRaf = () => {
  const qq = rafQueue;
  rafQueue = [];
  for (const cb of qq) cb(0);
};
const timecode = () => q('[data-testid="media-timecode"]')!.textContent ?? "";

describe("cut workspace · seek while playing", () => {
  beforeEach(() => {
    rafQueue = [];
    (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    window.requestAnimationFrame = (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    window.cancelAnimationFrame = () => {};
    HTMLMediaElement.prototype.play = function play() {
      Object.defineProperty(this, "paused", { value: false, configurable: true });
      return Promise.resolve();
    };
    HTMLMediaElement.prototype.pause = function pause() {
      Object.defineProperty(this, "paused", { value: true, configurable: true });
    };
  });

  it("⇧→ (10 frames) while playing at ~0.9 s lands at ~1.25 s and keeps running from there", async () => {
    await mount(mediaDoc(baseProject()));
    const ws = q('[data-testid="media-cut-workspace"]')!;
    const key = async (k: string, shiftKey = false) =>
      act(async () => {
        (q('[data-testid="media-timeline"]') ?? ws).dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey, bubbles: true }));
      });
    await key(" ");
    for (let i = 0; i < 4; i++) await act(async () => await Promise.resolve());
    const ctx = FakeAudioContext.last!;
    ctx.currentTime += 0.08 + 0.9;
    act(() => flushRaf());
    const before = timecode();
    expect(before.startsWith("00:00:00")).toBe(true); // ≈ 0.9 s
    await key("ArrowRight", true);
    // a frame already in flight from the old clock generation must not move the playhead back
    act(() => flushRaf());
    for (let i = 0; i < 4; i++) await act(async () => await Promise.resolve());
    ctx.currentTime += 0.08;
    act(() => flushRaf());
    const after = timecode();
    expect(after).not.toBe(before);
    // 0.9 s + 10 frames ≥ 1.2 s: past one second, and it kept running from there
    expect(after.startsWith("00:00:01")).toBe(true);
  });
});
