// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createDefaultMediaProject, serializeMediaProject, type DocItem, type MediaProjectV2 } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_SNAPSHOT } from "../../../state/appTypes";

/**
 * Track 8 · 6.2 Astra R7 #2: a director render that would push the director track past the 12 h project cap is
 * refused BEFORE anything is committed — the local project stays as it was, no PATCH is sent, and the user is told
 * why (the server would answer 400 MEDIA_CONTENT_INVALID anyway; the desktop must not first show it as saved).
 */
const app: Record<string, unknown> = {};
vi.mock("../../../state/AppStateContext.tsx", () => {
  const state = new Proxy(app, { get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve(undefined)) });
  return { useAppState: () => state };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { MediaEditorRoot } = await import("./MediaEditorRoot");

const H12_MS = 12 * 60 * 60 * 1000;
function project(full: boolean): MediaProjectV2 {
  const p = createDefaultMediaProject("短片");
  p.scenes = [{ id: "s1", title: "开场", durationSec: 3, narration: "雨夜城市" }] as never;
  if (full) {
    p.timeline.tracks.push({ id: "trk_director", kind: "video", name: "导演出片", muted: false, locked: false });
    p.timeline.assets.push({ id: "ast_full", kind: "render", src: "/api/attachments/att_full/full.mp4", name: "full.mp4", durationMs: H12_MS, hasAudio: false, hasVideo: true });
    p.timeline.clips.push({ id: "clp_full", trackId: "trk_director", assetId: "ast_full", startMs: 0, inMs: 0, outMs: H12_MS, gainDb: 0 });
    p.renderedVideo = { url: "/api/attachments/att_full/full.mp4", filename: "full.mp4", durationSec: H12_MS / 1000 } as never;
  }
  return p;
}
const docOf = (full: boolean): DocItem =>
  ({ id: "doc_d", title: "短片", kind: "media", ownerId: "u_me", ownerName: "我", visibility: "private", grants: [], content: serializeMediaProject(project(full)), createdAt: 1, updatedAt: 1 }) as unknown as DocItem;

let host: HTMLDivElement;
let root: Root;
let update: ReturnType<typeof vi.fn>;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const body = url.includes("/api/media/render-video")
      ? { ok: true, url: "/api/attachments/att_more/more.mp4", filename: "more.mp4", bytes: 1024, durationSec: 5, sceneCount: 1 }
      : { ok: true, ffmpegAvailable: true };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  for (const k of Object.keys(app)) delete app[k];
  update = vi.fn(async () => {});
  Object.assign(app, {
    snapshot: { ...EMPTY_SNAPSHOT, reviewDiffs: [] },
    theme: "dark",
    updateDocOptimistic: update,
    setDocsSelectionLabel: vi.fn(),
    setDocsAiPanelOpen: vi.fn(),
    setCapsuleDetached: vi.fn(),
    sendMessage: vi.fn(async () => true),
    docsAiThreadId: "th_ai",
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);

async function renderOnce(full: boolean) {
  await act(async () => {
    root.render(<MediaEditorRoot doc={docOf(full)} readOnly={false} headVersionId="v_9" />);
  });
  if (!q('[data-media-mode="director"]')) {
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="mode-director"]')!.click();
    });
  }
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  const btn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("渲染导出 MP4"));
  expect(btn, "render button").toBeTruthy();
  update.mockClear();
  await act(async () => {
    btn!.click();
    await new Promise((r) => setTimeout(r, 50));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 300)); // past the debounced save window
  });
}
const savedContents = () => update.mock.calls.map((c) => String((c[1] as { content?: string })?.content ?? ""));

describe("director render past the 12 h cap is refused before commit", () => {
  it("full 12 h director track + 5 s render → no PATCH, project unchanged, clear error notice", async () => {
    await renderOnce(true);
    expect(savedContents()).toEqual([]);
    expect(host.textContent).toMatch(/12 小时/);
    expect(host.textContent).not.toMatch(/MP4 渲染完成/);
  });

  it("control: a project with room → the render is committed and saved (with the new render on the timeline)", async () => {
    await renderOnce(false);
    const saved = savedContents();
    expect(saved.length).toBeGreaterThan(0);
    expect(saved.at(-1)).toContain("att_more");
  });
});
