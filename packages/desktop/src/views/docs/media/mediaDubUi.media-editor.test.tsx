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
      { op: "insert_clip", clip: { id: "clp_1", trackId: "trk_v1", assetId: "ast_v", startMs: 0, sceneId: "scene-2" } },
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
 * Track 8 · 6.2 Astra closure · #5 (workspace wiring): the AI dub is requested for the SELECTED scene (not the
 * playhead) and comes back as a pending proposal (the notice says so; nothing is adopted as written).
 */
describe("cut workspace · AI dub aligned to the selected scene", () => {
  it("selecting a scene clip sends sceneId (no playhead startMs) and announces a pending proposal", async () => {
    const p = baseProject();
    p.scenes = [{ id: "scene-2", title: "转折", durationSec: 10 }] as typeof p.scenes;
    const plain = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (!String(url).includes("/media/tts")) return plain(url, init);
      fetchCalls.push({ url: String(url), init });
      // server contract: pending review + the UNCHANGED formal project
      return new Response(JSON.stringify({ ok: true, assetId: "ast_tts", reviewDiff: { id: "rv_dub", hunks: [] }, project: p }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    await mount(mediaDoc(p));
    const clip = q('[data-clip-id="clp_1"]')!;
    await act(async () => {
      clip.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 10 }));
      clip.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 10 }));
    });
    const input = [...host.querySelectorAll<HTMLInputElement>("input")].find((i) => i.placeholder.startsWith("配音文本"))!;
    expect(input.placeholder).toContain("分镜 转折");
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(input, "第二幕旁白");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    for (let i = 0; i < 6; i++) await act(async () => await Promise.resolve());
    const call = fetchCalls.find((c) => c.url.includes("/media/tts"));
    expect(call).toBeTruthy();
    const sent = JSON.parse(String(call!.init!.body)) as Record<string, unknown>;
    expect(sent).toEqual({ text: "第二幕旁白", sceneId: "scene-2", clipId: "clp_1" });
    expect(host.textContent).toContain("配音提案已生成");
  });
});

describe("R3 #5 · the latest explicit selection decides the dub target", () => {
  it("scene clip selected first, then a new range dragged on the ruler → the dub goes to that range (no sceneId)", async () => {
    const p = baseProject();
    p.scenes = [{ id: "scene-2", title: "转折", durationSec: 10 }] as typeof p.scenes;
    const plain = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (!String(url).includes("/media/tts")) return plain(url, init);
      fetchCalls.push({ url: String(url), init });
      return new Response(JSON.stringify({ ok: true, assetId: "ast_tts", reviewDiff: { id: "rv_dub", hunks: [] }, project: p }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    await mount(mediaDoc(p));
    const input = () => [...host.querySelectorAll<HTMLInputElement>("input")].find((i) => i.placeholder.startsWith("配音文本"))!;
    // 1. the scene clip
    const clip = q('[data-clip-id="clp_1"]')!;
    await act(async () => {
      clip.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 10 }));
      clip.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 10 }));
    });
    expect(input().placeholder).toContain("分镜 转折");
    // 2. then a range on the ruler (another time span)
    const ruler = q('[data-testid="media-ruler"]')!;
    await act(async () => {
      ruler.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 300 }));
    });
    await act(async () => {
      ruler.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 500 }));
    });
    await act(async () => {
      ruler.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 500 }));
    });
    expect(input().placeholder).toContain("选区");
    expect(input().placeholder).not.toContain("分镜");
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(input(), "选区旁白");
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input().form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    for (let i = 0; i < 6; i++) await act(async () => await Promise.resolve());
    const sent = JSON.parse(String(fetchCalls.find((c) => c.url.includes("/media/tts"))!.init!.body)) as Record<string, unknown>;
    expect(sent.sceneId).toBeUndefined();
    expect(sent.text).toBe("选区旁白");
    expect(typeof sent.startMs).toBe("number");
    expect((sent.endMs as number) > (sent.startMs as number)).toBe(true);
    // 3. picking the clip again makes the scene the target again
    await act(async () => {
      clip.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 10 }));
      clip.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 10 }));
    });
    expect(input().placeholder).toContain("分镜 转折");
  });
});
