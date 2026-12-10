// @vitest-environment happy-dom
import { EditorView } from "@codemirror/view";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const appState = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../../state/AppStateContext.tsx", () => ({ useAppState: () => appState.current }));
vi.mock("../../lib/docVaultApi.ts", () => ({ docVaultApi: { decideHunk: vi.fn() } }));

const { CodeInteractiveEditor } = await import("./CodeInteractiveEditor.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CONTENT = "<div>\n<p>hello</p>\n</div>\n";
let host: HTMLDivElement;
let root: Root;

function render(headVersionId: string | null, readOnly = false, content = CONTENT) {
  const doc = { id: "d1", title: "Demo", kind: "code", content, createdAt: 0, updatedAt: 0 } as never;
  act(() => root.render(<CodeInteractiveEditor doc={doc} readOnly={readOnly} headVersionId={headVersionId} />));
}

function view(): EditorView {
  const v = EditorView.findFromDOM(host.querySelector(".cm-editor") as HTMLElement);
  if (!v) throw new Error("no CodeMirror view");
  return v;
}

function pressModK(target: Element) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
  });
}

function selectLine2() {
  const from = CONTENT.indexOf("<p>");
  const to = CONTENT.indexOf("</p>") + 4;
  act(() => view().dispatch({ selection: { anchor: from, head: to } }));
}

async function submit(text: string) {
  const input = host.querySelector<HTMLInputElement>('[data-testid="code-doc-ai-input"]')!;
  expect(input).toBeTruthy();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  appState.current = {
    updateDocOptimistic: vi.fn(async () => {}),
    setDocsSelectionLabel: vi.fn(),
    setDocsAiPanelOpen: vi.fn(),
    setCapsuleDetached: vi.fn(),
    sendMessage: vi.fn(async () => {}),
    docsAiThreadId: "t-ai",
    snapshot: { reviewDiffs: [], groups: [], bots: [], threads: [] },
  };
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("code-ide CodeInteractiveEditor · Track 0 selection capsule + ⌘K", () => {
  it("⌘K inside the editor opens the inline instruction bar (and does not reach the global palette)", () => {
    render("v42");
    expect(host.querySelector('[data-testid="code-doc-ai-input"]')).toBeNull();
    const outer = vi.fn();
    window.addEventListener("keydown", outer);
    pressModK(host.querySelector(".cm-content")!);
    window.removeEventListener("keydown", outer);
    expect(host.querySelector('[data-testid="code-doc-ai-input"]')).toBeTruthy();
    expect(outer).not.toHaveBeenCalled();
  });

  it("⌘K outside the code doc is left alone", () => {
    render("v42");
    const outside = document.createElement("input");
    document.body.appendChild(outside);
    pressModK(outside);
    outside.remove();
    expect(host.querySelector('[data-testid="code-doc-ai-input"]')).toBeNull();
  });

  it("selection → doc capsule carrying the current head version, sent with the instruction", async () => {
    render("v42");
    selectLine2();
    pressModK(host.querySelector(".cm-content")!);
    const chip = host.querySelector('[data-testid="code-doc-ai-capsule"]')!;
    expect(chip.getAttribute("data-base-version")).toBe("v42");
    expect(chip.textContent).toContain("L2");
    await submit("改成标题");
    const send = appState.current.sendMessage as ReturnType<typeof vi.fn>;
    expect(send).toHaveBeenCalledTimes(1);
    const [threadId, prompt, opts] = send.mock.calls[0]!;
    expect(threadId).toBe("t-ai");
    expect(prompt).toContain("改成标题");
    expect(prompt).toContain("<p>hello</p>");
    expect(prompt).toContain("v42");
    expect(opts).toEqual({ contextCapsule: { targetKind: "doc", targetId: "d1", title: "Demo", selectionLabel: "L2", editor: expect.objectContaining({ targetId: "d1", baseVersionId: "v42" }) } });
    expect(appState.current.setDocsAiPanelOpen).toHaveBeenCalledWith(true);
    // bar closes after a successful send
    expect(host.querySelector('[data-testid="code-doc-ai-input"]')).toBeNull();
  });

  it("follows the head: a newer version id is used for the next capsule", async () => {
    render("v42");
    render("v43");
    selectLine2();
    pressModK(host.querySelector(".cm-content")!);
    expect(host.querySelector('[data-testid="code-doc-ai-capsule"]')!.getAttribute("data-base-version")).toBe("v43");
    await submit("解释");
    const prompt = (appState.current.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string;
    expect(prompt).toContain("v43");
    expect(prompt).not.toContain("v42");
  });

  it("head advances while the ⌘K bar is open: submits the open-time snapshot with its ORIGINAL baseVersionId", async () => {
    render("v1");
    selectLine2();
    pressModK(host.querySelector(".cm-content")!);
    expect(host.querySelector('[data-testid="code-doc-ai-capsule"]')!.getAttribute("data-base-version")).toBe("v1");
    // a remote save lands while the user is still typing the instruction
    const NEXT = "<div>\n<h1>CHANGED</h1>\n<p>other</p>\n</div>\n";
    render("v2", false, NEXT);
    expect(view().state.doc.toString()).toBe(NEXT);
    expect(host.querySelector('[data-testid="code-doc-ai-capsule"]')!.getAttribute("data-base-version")).toBe("v1");
    await submit("改成标题");
    const send = appState.current.sendMessage as ReturnType<typeof vi.fn>;
    expect(send).toHaveBeenCalledTimes(1);
    const prompt = send.mock.calls[0]![1] as string;
    // excerpt is what was selected at open time, labelled with the version it was taken from
    expect(prompt).toContain("基线版本：`v1`");
    expect(prompt).not.toContain("v2");
    expect(prompt).toMatch(/```\w*\n<p>hello<\/p>\n```$/);
    expect(prompt).not.toContain("CHANGED");
    expect(send.mock.calls[0]![2]).toEqual({ contextCapsule: { targetKind: "doc", targetId: "d1", title: "Demo", selectionLabel: "L2", editor: expect.objectContaining({ targetId: "d1", baseVersionId: "v1" }) } });
  });

  it("quick prompts also submit the open-time snapshot unchanged", async () => {
    render("v1");
    selectLine2();
    pressModK(host.querySelector(".cm-content")!);
    render("v2", false, "<div>\n<h1>CHANGED</h1>\n</div>\n");
    const quick = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("解释这段代码"));
    expect(quick).toBeTruthy();
    await act(async () => {
      quick!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    const prompt = (appState.current.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string;
    expect(prompt).toContain("基线版本：`v1`");
    expect(prompt).toContain("<p>hello</p>");
    expect(prompt).not.toContain("v2");
    expect(prompt).not.toContain("CHANGED");
  });
});
