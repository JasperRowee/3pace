// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import fs from "node:fs";
import path from "node:path";
import { createDefaultMediaProject, serializeMediaProject, type DocItem, type MediaProjectV2 } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_SNAPSHOT } from "../../../state/appTypes";

/**
 * Track 8 · Astra rework (director entry): the 导演 mode shows the code-driven scene animation preview, and a
 * storyboard selection (one or more scenes) becomes an EditorSelectionCapsule sent to the AI conversation.
 */
const app: Record<string, unknown> = {};
vi.mock("../../../state/AppStateContext.tsx", () => {
  const state = new Proxy(app, { get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve(undefined)) });
  return { useAppState: () => state };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { MediaEditorRoot } = await import("./MediaEditorRoot");

function directorProject(): MediaProjectV2 {
  const p = createDefaultMediaProject("短片");
  p.scenes = [
    {
      id: "s1",
      title: "开场",
      durationSec: 3,
      narration: "雨夜城市",
      animation: { v: 1, durationMs: 3000, layers: [{ id: "title", kind: "text", text: "开场", fill: "#FFFFFF", fontSize: 64, w: 100, h: 100, keyframes: [{ atMs: 0, x: 100, y: 360, opacity: 0, scale: 1, rotate: 0, ease: "linear" }, { atMs: 1000, x: 640, y: 360, opacity: 1, scale: 1, rotate: 0, ease: "out" }] }] },
    },
    { id: "s2", title: "追逐", durationSec: 2, narration: "街角" },
  ];
  return p;
}

const doc = (): DocItem => ({ id: "doc_d", title: "短片", kind: "media", ownerId: "u_me", ownerName: "我", visibility: "private", grants: [], content: serializeMediaProject(directorProject()), createdAt: 1, updatedAt: 1 }) as unknown as DocItem;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true, ffmpegAvailable: true }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  for (const k of Object.keys(app)) delete app[k];
  Object.assign(app, {
    snapshot: { ...EMPTY_SNAPSHOT, reviewDiffs: [] },
    theme: "dark",
    updateDocOptimistic: vi.fn(async () => {}),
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

async function mountDirector() {
  await act(async () => {
    root.render(<MediaEditorRoot doc={doc()} readOnly={false} headVersionId="v_9" />);
  });
  if (!q('[data-media-mode="director"]')) {
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="mode-director"]')!.click();
    });
  }
}

describe("director entry", () => {
  it("previews the scene's code-driven animation (sampled from the same model the render burns)", async () => {
    await mountDirector();
    const canvas = q<HTMLCanvasElement>('[data-testid="scene-anim-preview"]');
    expect(canvas).toBeTruthy();
    expect(canvas!.dataset.sceneId).toBe("s1");
    expect(q('[data-testid="scene-anim-layers"]')!.textContent).toMatch(/1 层/);
    const scrub = q<HTMLInputElement>('[data-testid="scene-anim-scrub"]')!;
    expect(scrub.max).toBe("3000");
    // the scene without an animation says so instead of a blank preview
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="scene-row-s2"]')!.click();
    });
    expect(q('[data-testid="scene-anim-preview"]')!.dataset.sceneId).toBe("s2");
    expect(host.textContent).toMatch(/还没有动画/);
  });

  it("sends the picked scenes as a media EditorSelectionCapsule (nodes anchor, head version) to the AI conversation", async () => {
    await mountDirector();
    await act(async () => {
      q<HTMLInputElement>('[data-testid="scene-pick-s1"]')!.click();
    });
    await act(async () => {
      q<HTMLInputElement>('[data-testid="scene-pick-s2"]')!.click();
    });
    const input = q<HTMLTextAreaElement>('[data-testid="director-ask-input"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(input, "给开场加一个标题飞入动画");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="director-ask"]')!.click();
    });
    const send = app.sendMessage as ReturnType<typeof vi.fn>;
    expect(send).toHaveBeenCalledTimes(1);
    const [threadId, text, opts] = send.mock.calls[0]! as [string, string, { contextCapsule: { editor: { editorKind: string; targetId: string; baseVersionId: string; anchor: { kind: string; nodeIds: string[] }; excerpt: string; label: string } } }];
    expect(threadId).toBe("th_ai");
    expect(text).toMatch(/给开场加一个标题飞入动画/);
    expect(text).toMatch(/upsert_scene/);
    expect(opts.contextCapsule.editor).toMatchObject({ editorKind: "media", targetId: "doc_d", baseVersionId: "v_9", anchor: { kind: "nodes", nodeIds: ["s1", "s2"] } });
    expect(opts.contextCapsule.editor.excerpt).toMatch(/开场/);
    expect(opts.contextCapsule.editor.excerpt).toMatch(/动画 1 层/);
    expect(opts.contextCapsule.editor.label).toMatch(/2 个分镜/);
    expect(app.setDocsAiPanelOpen).toHaveBeenCalledWith(true);
  });

  it("without an AI conversation chosen it explains instead of sending", async () => {
    app.docsAiThreadId = "";
    await mountDirector();
    await act(async () => {
      q<HTMLButtonElement>('[data-testid="director-ask"]')!.click();
    });
    expect(app.sendMessage).not.toHaveBeenCalled();
    expect(host.textContent).toMatch(/先在 AI 面板选择/);
  });
});

describe("wiring (static)", () => {
  const dir = path.dirname(new URL(import.meta.url).pathname);
  const read = (f: string) => fs.readFileSync(path.join(dir, f), "utf8");

  it("the monitor runs on the AudioContext clock with 40 ms correction, the shared picture rule and WebCodecs frames", () => {
    const src = read("MediaMonitor.tsx");
    expect(src).not.toMatch(/performance\.now/);
    expect(src).toMatch(/audioContextTime\(/);
    expect(src).toMatch(/PlaybackClock/);
    expect(src).toMatch(/driftCorrection\(/);
    expect(src).toMatch(/flattenVideoSpans\(/);
    expect(src).toMatch(/planAudioPlayback\(/);
    expect(src).toMatch(/WebCodecsVideoSource/);
    expect(src).not.toMatch(/DRIFT_MS\s*=\s*80/);
  });

  it("the legacy studio binds its director requests to the doc", () => {
    const src = fs.readFileSync(path.join(dir, "..", "MediaDirectorStudio.tsx"), "utf8");
    expect(src).toMatch(/generate-frame[\s\S]{0,400}docId: doc\.id/);
    expect(src).toMatch(/const payload = \{[\s\S]{0,400}docId: doc\.id/);
  });

  it("no product blue anywhere under media/ (subfolders included)", () => {
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.(tsx?|css)$/.test(e.name) && !e.name.includes(".test.") ? [path.join(d, e.name)] : []));
    const files = walk(dir);
    expect(files.some((f) => f.includes(`${path.sep}decode${path.sep}`))).toBe(true);
    for (const f of files) expect(fs.readFileSync(f, "utf8"), f).not.toMatch(/#1A73E8|#007AFF|#0A84FF|rgb\(\s*26,\s*115,\s*232\)|\bbg-blue-|\btext-blue-/i);
  });
});
