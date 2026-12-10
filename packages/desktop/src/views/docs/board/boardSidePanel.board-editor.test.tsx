// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DocItem, EditorSelectionCapsule, FileContextCapsule } from "@3pace/shared";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Astra REJECT round 2 · #3 (desktop): the marquee selection reaches the bot from EVERY AI entry — the docs AI side
 * panel's plain send carries the board's structured capsule (node anchor + base version), not just a label; and the
 * workspace's shared review bar lists board hunks too (both entries decide through the same server service).
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sendMessage = vi.fn(async () => true);
const state = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../../../state/AppStateContext.tsx", () => ({ useAppState: () => state.current }));
vi.mock("../../../lib/api.ts", () => ({ desktopApi: { subscribeEvents: () => () => {}, stopThread: async () => {} } }));

const { DocsAiSidePanel } = await import("../DocsAiSidePanel");
const { publishBoardSelection, getBoardSelection } = await import("./boardSelectionStore");

const doc = { id: "doc_board_side", title: "系统架构", kind: "board", content: "" } as DocItem;
const CAP: EditorSelectionCapsule = {
  v: 1,
  editorKind: "board",
  targetId: "doc_board_side",
  source: "doc",
  title: "系统架构",
  baseVersionId: "ver_head_3",
  anchor: { kind: "nodes", nodeIds: ["n_api", "n_db"] },
  excerpt: '[board] 2 个节点\nN1 rect "API"',
  label: "2 个节点",
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  sendMessage.mockClear();
  state.current = {
    snapshot: { groups: [], projects: [], bots: [{ id: "b1", name: "架构", title: "Architect", engine: "claude", dmThreadId: "th_b1" }], messagesByThread: {} },
    docsAiThreadId: "th_b1",
    setDocsAiThreadId: () => {},
    docsSelectionLabel: "2 个节点",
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
  publishBoardSelection("doc_board_side", null);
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

describe("docs AI side panel · board selection capsule", () => {
  it("a plain send carries the published marquee capsule (node anchor + base version) as structured context", async () => {
    act(() => publishBoardSelection("doc_board_side", CAP));
    act(() => root.render(<DocsAiSidePanel activeDoc={doc} />));
    await typeAndSend("把选中的服务拆成微服务");
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [, text, opts] = sendMessage.mock.calls[0] as unknown as [string, string, { contextCapsule: FileContextCapsule; contextCapsules?: EditorSelectionCapsule[] }];
    expect(text).toBe("把选中的服务拆成微服务");
    expect(opts.contextCapsule).toMatchObject({ targetKind: "doc", targetId: "doc_board_side", selectionLabel: "2 个节点" });
    expect(opts.contextCapsule.editor).toMatchObject({ editorKind: "board", baseVersionId: "ver_head_3", anchor: { kind: "nodes", nodeIds: ["n_api", "n_db"] } });
    expect(opts.contextCapsules?.[0]).toMatchObject({ editorKind: "board", anchor: { kind: "nodes", nodeIds: ["n_api", "n_db"] } });
  });

  it("without a marquee selection it sends the whole board (no label-only node claim)", async () => {
    act(() => root.render(<DocsAiSidePanel activeDoc={doc} />));
    await typeAndSend("总结白板");
    const [, , opts] = sendMessage.mock.calls[0] as unknown as [string, string, { contextCapsule: FileContextCapsule }];
    expect(opts.contextCapsule).toEqual({ targetKind: "doc", targetId: "doc_board_side", title: "系统架构", selectionLabel: "整个白板" });
  });

  it("the store is per board and cleared by publishing null", () => {
    publishBoardSelection("doc_board_side", CAP);
    expect(getBoardSelection("doc_board_side")).toEqual(CAP);
    expect(getBoardSelection("doc_other")).toBeNull();
    publishBoardSelection("doc_board_side", null);
    expect(getBoardSelection("doc_board_side")).toBeNull();
  });
});

describe("workspace review bar", () => {
  it("DocsWorkspaceView no longer excludes boards from the shared review bar", () => {
    const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../DocsWorkspaceView.tsx"), "utf8");
    const line = src.split("\n").find((l) => l.includes("<InlineDiffGutter"))!;
    expect(line).not.toMatch(/kind\s*!==\s*"board"/);
  });
});
