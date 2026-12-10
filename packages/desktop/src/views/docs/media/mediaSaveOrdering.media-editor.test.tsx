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
import { docSaves } from "../../../state/docSaves";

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
 * Track 8 · Astra REJECT round 2 · #4: server routes (export / transcribe / AI ops / hunk decisions) run only after
 * the pending local save has been CONFIRMED by the server; a failed save aborts them with a notice.
 */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

async function deleteWordW2() {
  const w2 = q('[data-word-id="w_2"]')!;
  await act(async () => {
    w2.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    w2.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => {
    q('[data-testid="media-transcript"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
  });
}
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => await Promise.resolve());
};
const renders = () => fetchCalls.filter((c) => c.url.includes("/media/render"));

describe("save → server route ordering", () => {
  it("delete words then export immediately: the render is requested only after the PATCH with the new cut is confirmed", async () => {
    caps = { ok: true, ffmpegAvailable: true, ffmpegPath: "/usr/bin/ffmpeg" };
    const gate = deferred();
    const order: string[] = [];
    app.updateDocOptimistic = vi.fn(async (_id: string, patch: { content: string }) => {
      order.push(`save:${parseMediaContent(patch.content).project.timeline.cuts.length}`);
      await gate.promise;
      order.push("saved");
    });
    await mount(mediaDoc(baseProject()));
    await deleteWordW2();
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="media-export"]')!.click();
    });
    await settle();
    // the save carrying the cut started, but the export waits for its confirmation
    expect(order).toEqual(["save:1"]);
    expect(renders()).toHaveLength(0);
    gate.resolve();
    await settle();
    expect(order).toEqual(["save:1", "saved"]);
    expect(renders()).toHaveLength(1);
  });

  it("a failed save aborts the export (nothing is rendered from the stale project) and says so", async () => {
    caps = { ok: true, ffmpegAvailable: true, ffmpegPath: "/usr/bin/ffmpeg" };
    app.updateDocOptimistic = vi.fn(async (id: string, patch: { content: string }) => {
      await docSaves.write(id, patch, async () => false);
    });
    await mount(mediaDoc(baseProject(), { id: "doc_fail" }));
    await deleteWordW2();
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="media-export"]')!.click();
    });
    await settle();
    expect(renders()).toHaveLength(0);
    expect(host.textContent).toMatch(/保存失败/);
  });

  it("deciding an AI hunk also waits for the pending save", async () => {
    const gate = deferred();
    app.updateDocOptimistic = vi.fn(async () => {
      await gate.promise;
    });
    const review = {
      id: "rv_1", docId: "doc_m", botId: "bot_a", status: "pending", summary: "去气口", createdAt: 1, mediaProposal: { refs: {} },
      hunks: [{ id: "rv_1:0", index: 0, anchor: { kind: "media", trackId: "trk_v1", startMs: 4000, endMs: 5000 }, op: "insert", before: "", after: '{"assetId":"ast_v","endMs":5000,"id":"cut_ai1","reason":"silence","startMs":4000}', oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, status: "pending" }],
    } as unknown as ReviewDiffItem;
    app.snapshot = { ...EMPTY_SNAPSHOT, reviewDiffs: [review] };
    await mount(mediaDoc(baseProject()));
    await deleteWordW2();
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="hunk-accept"]')!.click();
    });
    await settle();
    const decided = () => fetchCalls.filter((c) => c.url.includes("/api/reviews/rv_1/hunks/"));
    expect(decided()).toHaveLength(0);
    gate.resolve();
    await settle();
    expect(decided()).toHaveLength(1);
  });
});
