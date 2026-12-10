// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DocItem, FileContextCapsule } from "@3pace/shared";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Astra rework #4 · Track 0 wiring around the doc editor:
 *  - the docs AI side panel sends the CURRENT editor selection (block anchor + base version) published by
 *    DocEditor, not a capsule rebuilt from a label;
 *  - a doc has exactly one review entry: the in-place inline diff (the shell's legacy review bar is not rendered).
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sendMessage = vi.fn(async () => true);
const state = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../../../state/AppStateContext.tsx", () => ({ useAppState: () => state.current }));
vi.mock("../../../lib/api.ts", () => ({ desktopApi: { subscribeEvents: () => () => {}, stopThread: async () => {} } }));

const { DocsAiSidePanel } = await import("../DocsAiSidePanel");
const { publishDocSelection } = await import("./selectionStore");
const { docUsesInPlaceReview } = await import("./reviewEntry");

const doc = { id: "doc_side", title: "季度计划", kind: "doc", content: "# a\n\nb\n" } as DocItem;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  sendMessage.mockClear();
  state.current = {
    snapshot: { groups: [], projects: [], bots: [{ id: "b1", name: "写作", title: "Writer", engine: "claude", dmThreadId: "th_b1" }], messagesByThread: {} },
    docsAiThreadId: "th_b1",
    setDocsAiThreadId: () => {},
    docsSelectionLabel: "L3 · blk_label_only",
    capsuleDetached: false,
    setCapsuleDetached: () => {},
    sendMessage,
    resolveActionCard: async () => {},
    refreshSnapshot: async () => {},
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  publishDocSelection("doc_side", null);
});

async function typeAndSend(text: string) {
  const ta = host.querySelector("textarea")!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setter.call(ta, text);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const send = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("发送")) ?? [...host.querySelectorAll("button")].at(-1)!;
  await act(async () => {
    send.click();
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("docs AI side panel uses the editor's live selection capsule", () => {
  it("sends the published block anchor and base version (chip + write-back context)", async () => {
    act(() =>
      publishDocSelection("doc_side", {
        v: 1, editorKind: "doc", targetId: "doc_side", source: "doc", title: "季度计划", baseVersionId: "ver_head_7",
        anchor: { kind: "text", from: 4, to: 5, lineStart: 3, lineEnd: 3 }, excerpt: "b", label: "L3 · blk_abc", blockIds: ["blk_abc"],
      }),
    );
    act(() => root.render(<DocsAiSidePanel activeDoc={doc} />));
    await typeAndSend("把这段写得更正式");
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [threadId, text, opts] = sendMessage.mock.calls[0] as unknown as [string, string, { contextCapsule: FileContextCapsule }];
    expect(threadId).toBe("th_b1");
    expect(text).toBe("把这段写得更正式");
    expect(opts.contextCapsule).toMatchObject({ targetKind: "doc", targetId: "doc_side", title: "季度计划", selectionLabel: "L3 · blk_abc" });
    expect(opts.contextCapsule.editor).toMatchObject({ targetId: "doc_side", baseVersionId: "ver_head_7", blockIds: ["blk_abc"], excerpt: "b" });
    expect(JSON.stringify(opts.contextCapsule)).not.toContain("blk_label_only");
  });

  it("never falls back to the first group / bot: without a chosen thread the panel asks and does not send", async () => {
    state.current = { ...state.current, docsAiThreadId: "" };
    act(() => root.render(<DocsAiSidePanel activeDoc={doc} />));
    await typeAndSend("总结全文");
    expect(sendMessage).not.toHaveBeenCalled();
    expect(host.textContent).toContain("选择要协同的群聊或 Bot");
  });

  it("without a live selection it sends the whole doc (no label-derived anchor)", async () => {
    act(() => root.render(<DocsAiSidePanel activeDoc={doc} />));
    await typeAndSend("总结全文");
    const [, text, opts] = sendMessage.mock.calls[0] as unknown as [string, string, { contextCapsule: FileContextCapsule }];
    expect(text).toBe("总结全文");
    expect(opts.contextCapsule).toEqual({ targetKind: "doc", targetId: "doc_side", title: "季度计划", selectionLabel: "全文" });
  });
});

describe("a doc has exactly one review entry", () => {
  it("docs review in place; other editors keep the shell's review bar", () => {
    expect(docUsesInPlaceReview("doc")).toBe(true);
    for (const k of ["sheet", "board", "slide", "pdf_template", "file"] as const) expect(docUsesInPlaceReview(k)).toBe(false);
  });

  it("DocsWorkspaceView gates the legacy InlineDiffGutter with docUsesInPlaceReview", () => {
    const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../DocsWorkspaceView.tsx"), "utf8");
    const line = src.split("\n").find((l) => l.includes("<InlineDiffGutter"))!;
    expect(line).toMatch(/!docUsesInPlaceReview\(activeDoc\.kind\)/);
  });
});
