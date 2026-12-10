// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import fs from "node:fs";
import path from "node:path";
import {
  applyMediaOps,
  createDefaultMediaProject,
  diffLines,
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
    root.render(<MediaEditorRoot doc={doc} readOnly={false} headVersionId="v_1" {...extra} />);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);

describe("MediaEditorRoot · asset hub (default)", () => {
  it("lands on 素材库 by default with 3-mode switcher, filters, search, inline image editor, and video -> cut navigation", async () => {
    const p = applyMediaOps(
      baseProject(),
      [{ op: "add_asset", asset: { id: "ast_img", kind: "image", src: "/api/attachments/att_img/cover.png", name: "cover.png", durationMs: 0, hasAudio: false, hasVideo: false } }],
      { trusted: true },
    );
    if (!p.ok) throw new Error(p.reason);
    app.snapshot = {
      ...EMPTY_SNAPSHOT,
      reviewDiffs: [],
      docs: [
        {
          id: "doc_img_ws",
          title: "海报草图.png",
          kind: "file",
          fileAttachmentId: "att_ws_1",
          fileMime: "image/png",
          fileName: "poster.png",
          ownerId: "u_me",
          ownerName: "我",
          visibility: "private",
          grants: [],
          content: "",
          createdAt: 1,
          updatedAt: 1,
        } as unknown as DocItem,
      ],
    };
    await mount(mediaDoc(p.project));

    expect(q('[data-media-mode="assets"]')).toBeTruthy();
    expect(q('[data-testid="mode-assets"]')?.textContent).toContain("素材库");
    expect(q('[data-testid="mode-cut"]')?.textContent).toContain("剪辑");
    expect(q('[data-testid="mode-director"]')?.textContent).toContain("导演");
    expect(q('[data-testid="media-asset-hub"]')?.textContent).toContain("talk.mp4");
    expect(q('[data-testid="media-asset-hub"]')?.textContent).toContain("cover.png");
    expect(q('[data-testid="media-asset-hub"]')?.textContent).toContain("海报草图.png");

    // Filter to images only
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="asset-filter-image"]')!.click();
    });
    expect(q('[data-testid="media-asset-hub"]')?.textContent).not.toContain("talk.mp4");
    expect(q('[data-testid="media-asset-hub"]')?.textContent).toContain("cover.png");

    // Click an image opens inline ImageEditor with ← 返回素材库
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="asset-card-image"]')!.click();
    });
    expect(q('[data-testid="media-inline-image-editor"]')).toBeTruthy();
    expect(q('[data-testid="back-to-assets"]')?.textContent).toContain("返回素材库");

    // Return to asset hub
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="back-to-assets"]')!.click();
    });
    expect(q('[data-testid="media-asset-hub"]')).toBeTruthy();

    // Filter back to all and click a video -> switches to cut mode
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="asset-filter-all"]')!.click();
    });
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="asset-card-video"]')!.click();
    });
    expect(q('[data-media-mode="cut"]')).toBeTruthy();
    expect(q('[data-testid="media-cut-workspace"]')).toBeTruthy();
  });
});

describe("MediaEditorRoot · cut mode", () => {
  it("renders library / monitor / inspector / multitrack timeline on one project kernel", async () => {
    await mount(mediaDoc(baseProject()), { initialMode: "cut" });
    expect(q('[data-media-mode="cut"]')).toBeTruthy();
    expect(q('[data-testid="media-library"]')?.textContent).toContain("talk.mp4");
    expect(q('[data-testid="media-monitor"]')).toBeTruthy();
    expect(q('[data-track-id="trk_v1"]')).toBeTruthy();
    expect(q('[data-track-id="trk_a1"]')).toBeTruthy();
    expect(q('[data-track-id="trk_s1"]')).toBeTruthy();
    expect(q('[data-clip-id="clp_1"]')).toBeTruthy();
  });

  it("deleting transcript words cuts the video non-destructively, saves after the debounce, and can be restored", async () => {
    const doc = mediaDoc(baseProject());
    await mount(doc, { initialMode: "cut" });
    const w2 = q('[data-word-id="w_2"]')!;
    await act(async () => {
      w2.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      w2.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      q('[data-testid="media-transcript"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
    });
    expect(q('[data-word-id="w_2"]')!.getAttribute("data-cut")).toBe("true");
    expect(q('[data-cut-id]')).toBeTruthy();
    const save = app.updateDocOptimistic as ReturnType<typeof vi.fn>;
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(650);
    });
    expect(save).toHaveBeenCalledTimes(1);
    const saved = parseMediaContent((save.mock.calls[0]![1] as { content: string }).content).project;
    expect(saved.timeline.cuts).toEqual([expect.objectContaining({ assetId: "ast_v", startMs: 500, endMs: 900, reason: "text_delete", wordIds: ["w_2"] })]);
    // v1 storyboard fields stay at the top level for the director / old parser
    expect(saved.title).toBe("访谈");
    await act(async () => {
      q('[data-word-id="w_2"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="restore-words"]')!.click();
    });
    expect(q('[data-word-id="w_2"]')!.getAttribute("data-cut")).toBeNull();
  });

  it("AI review hunks show as ghost regions on the timeline and are decided per hunk through the vault", async () => {
    const before = baseProject();
    const after = applyMediaOps(before, [{ op: "cut_ranges", assetId: "ast_v", reason: "silence", ranges: [{ startMs: 4000, endMs: 5000 }], cutIds: ["cut_ai1"] }]);
    if (!after.ok) throw new Error(after.reason);
    const hunks = diffLines(serializeMediaProject(before), serializeMediaProject(after.project), "rv_1");
    const review = { id: "rv_1", docId: "doc_m", botId: "bot_a", status: "pending", hunks, summary: "去气口", createdAt: 1 } as unknown as ReviewDiffItem;
    app.snapshot = { ...EMPTY_SNAPSHOT, reviewDiffs: [review] };
    await mount(mediaDoc(after.project), { initialMode: "cut" });
    const ghost = q("[data-ghost-hunk]");
    expect(ghost).toBeTruthy();
    expect(ghost!.textContent).toContain("去气口");
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="hunk-accept"]')!.click();
    });
    expect(fetchCalls.some((c) => c.url.includes(`/api/reviews/rv_1/hunks/${encodeURIComponent(hunks[0]!.id)}`) && c.init?.method === "POST")).toBe(true);
  });

  it("export is disabled with a clear hint when the machine has no ffmpeg", async () => {
    await mount(mediaDoc(baseProject()), { initialMode: "cut" });
    const btn = q<HTMLButtonElement>('[data-testid="media-export"]')!;
    expect(btn.disabled).toBe(true);
    expect(host.textContent).toContain("未检测到 FFmpeg");
  });

  it("a time-range selection publishes a media capsule to the AI panel with the head version", async () => {
    app.docsAiThreadId = "th_ai";
    await mount(mediaDoc(baseProject()), { initialMode: "cut" });
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="ai-ask-selection"]')!.click();
    });
    expect(app.setDocsSelectionLabel).toHaveBeenCalledWith(expect.stringMatching(/^00:00\.0–/));
    const send = app.sendMessage as ReturnType<typeof vi.fn>;
    expect(send).toHaveBeenCalledTimes(1);
    const capsule = (send.mock.calls[0]![2] as { contextCapsule: { editor: { editorKind: string; baseVersionId: string; anchor: { kind: string } } } }).contextCapsule;
    expect(capsule.editor).toMatchObject({ editorKind: "media", baseVersionId: "v_1", anchor: { kind: "media" } });
  });
});

describe("MediaEditorRoot · director mode", () => {
  it("switching to 导演 shows the storyboard studio; its saves keep the multitrack timeline", async () => {
    const doc = mediaDoc(baseProject());
    await mount(doc);
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="mode-director"]')!.click();
    });
    expect(q('[data-media-mode="director"]')).toBeTruthy();
    const add = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("添加分镜"))!;
    await act(async () => {
      add.click();
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    const save = app.updateDocOptimistic as ReturnType<typeof vi.fn>;
    expect(save).toHaveBeenCalled();
    const saved = parseMediaContent((save.mock.calls.at(-1)![1] as { content: string }).content).project;
    expect(saved.scenes.length).toBeGreaterThan(0);
    expect(saved.timeline.clips.map((c) => c.id)).toContain("clp_1");
    expect(saved.timeline.transcripts).toHaveLength(1);
  });
});

describe("Swiss monochrome", () => {
  it("no product blue in the media editor sources", () => {
    const dir = path.dirname(new URL(import.meta.url).pathname);
    const files = fs.readdirSync(dir).filter((f) => /\.(tsx?|css)$/.test(f) && !f.includes(".test."));
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const src = fs.readFileSync(path.join(dir, f), "utf8");
      expect(src, f).not.toMatch(/#1A73E8|#007AFF|#0A84FF|rgb\(\s*26,\s*115,\s*232\)|\bbg-blue-|\btext-blue-/i);
    }
  });
});
