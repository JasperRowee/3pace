// @vitest-environment happy-dom
import { EditorView } from "@codemirror/view";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { diffLines } from "@3pace/shared";
import { useEditorShellHistoryHost, type EditorShellHistoryRegistration } from "./shell/editorShellBridge.tsx";

const appState = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../../state/AppStateContext.tsx", () => ({ useAppState: () => appState.current }));
const vault = vi.hoisted(() => ({ decideHunk: vi.fn() }));
vi.mock("../../lib/docVaultApi.ts", () => ({ docVaultApi: vault }));

const { CodeInteractiveEditor } = await import("./CodeInteractiveEditor.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let published: EditorShellHistoryRegistration | null = null;

function Harness({ content }: { content: string }) {
  const { history, Provider } = useEditorShellHistoryHost();
  published = history;
  const doc = { id: "d1", title: "Demo", kind: "code", content, createdAt: 0, updatedAt: 0 } as never;
  return (
    <Provider>
      <CodeInteractiveEditor doc={doc} />
    </Provider>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  appState.current = { updateDocOptimistic: vi.fn(async () => {}), setDocsSelectionLabel: vi.fn() };
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

function view(): EditorView {
  const view = EditorView.findFromDOM(host.querySelector(".cm-editor") as HTMLElement);
  if (!view) throw new Error("no CodeMirror view");
  return view;
}

describe("code-ide CodeInteractiveEditor", () => {
  it("edits in CodeMirror (no textarea) and previews in a CSP-locked allow-scripts iframe", () => {
    act(() => root.render(<Harness content="<div>hi</div>" />));
    expect(host.querySelector(".cm-editor")).toBeTruthy();
    expect(host.querySelector("textarea")).toBeNull();
    const iframe = host.querySelector("iframe")!;
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
    expect(iframe.getAttribute("srcdoc")).toContain("connect-src 'none'");
  });

  it("previews through the navigation-blocking wrapper (frame-src 'none' around the user document)", () => {
    act(() => root.render(<Harness content="<script>location.href='https://evil.example'</script>" />));
    const outer = host.querySelector("iframe")!.getAttribute("srcdoc")!;
    const wrapper = new DOMParser().parseFromString(outer, "text/html");
    expect(wrapper.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute("content")).toContain("frame-src 'none'");
    const inner = wrapper.querySelector("iframe")!;
    expect(inner.getAttribute("sandbox")).toBe("allow-scripts");
    expect(inner.getAttribute("srcdoc")).toContain("evil.example");
    expect(wrapper.querySelectorAll("script")).toHaveLength(1);
  });

  it("publishes CodeMirror history to the shell and autosaves after 260ms", () => {
    act(() => root.render(<Harness content="<p>a</p>" />));
    expect(published?.canUndo).toBe(false);
    act(() => view().dispatch({ changes: { from: 0, insert: "<b>x</b>" }, userEvent: "input.type" }));
    expect(published?.canUndo).toBe(true);
    act(() => vi.advanceTimersByTime(260));
    expect(appState.current.updateDocOptimistic).toHaveBeenCalledWith("d1", { content: "<b>x</b><p>a</p>" });
    act(() => published!.onUndo());
    expect(view().state.doc.toString()).toBe("<p>a</p>");
  });

  it("ignores console messages that do not come from its own preview frame", () => {
    act(() => root.render(<Harness content="<p>a</p>" />));
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: { __tpDemoConsole: true, channelId: "demo-d1", level: "error", text: "spoofed" } }),
      );
    });
    expect(host.textContent).not.toContain("spoofed");
  });
});

describe("code-ide CodeInteractiveEditor · Vault per-hunk review (code docs)", () => {
  const BEFORE = "a\nb\nc\nd\ne\n";
  const AFTER = "a\nB\nc\nd\nE\n";
  function reviewFor(over: Record<string, unknown> = {}) {
    return {
      id: "rv", threadId: "t", docId: "d1", targetTitle: "Demo", kind: "code", botId: "b", botName: "Bot", summary: "",
      additions: 2, deletions: 2, beforeText: BEFORE, afterText: AFTER, status: "pending", createdAt: 1,
      hunks: diffLines(BEFORE, AFTER, "rv"),
      ...over,
    };
  }
  function mountWithReview(review: Record<string, unknown>) {
    appState.current = {
      updateDocOptimistic: vi.fn(async () => {}),
      setDocsSelectionLabel: vi.fn(),
      snapshot: { reviewDiffs: [review] },
    };
    act(() => root.render(<Harness content={AFTER} />));
  }

  it("renders per-hunk Accept / Reject inside CodeMirror and sends each decision to the vault", async () => {
    const review = reviewFor();
    expect(review.hunks).toHaveLength(2);
    vault.decideHunk.mockResolvedValue({ ok: true, review });
    mountWithReview(review);
    const actions = host.querySelectorAll(".cm-tp-hunk-actions");
    expect(actions).toHaveLength(2);
    act(() => actions[1]!.querySelector<HTMLElement>('[data-decision="reject"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    await act(async () => {
      await Promise.resolve();
    });
    expect(vault.decideHunk).toHaveBeenCalledWith("rv", review.hunks[1]!.id, "reject");
    expect(view().state.doc.toString()).toBe("a\nB\nc\nd\ne\n");
    // the vault is the writer for decided hunks: no competing autosave of the same text
    act(() => vi.advanceTimersByTime(600));
    expect(appState.current.updateDocOptimistic).not.toHaveBeenCalled();
    act(() => host.querySelector<HTMLElement>('.cm-tp-hunk-actions [data-decision="accept"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    await act(async () => {
      await Promise.resolve();
    });
    expect(vault.decideHunk).toHaveBeenCalledWith("rv", review.hunks[0]!.id, "accept");
  });

  it("DIFF_STALE: shows the vault message and restores the document text instead of keeping the local reject", async () => {
    const review = reviewFor();
    vault.decideHunk.mockResolvedValue({ ok: false, code: "DIFF_STALE", status: 409, error: "stale" });
    mountWithReview(review);
    act(() => host.querySelectorAll(".cm-tp-hunk-actions")[0]!.querySelector<HTMLElement>('[data-decision="reject"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.textContent).toContain("AI 修改后又被编辑过");
    expect(view().state.doc.toString()).toBe(AFTER);
    expect(host.querySelectorAll(".cm-tp-hunk-actions")).toHaveLength(0);
    act(() => vi.advanceTimersByTime(600));
    expect(appState.current.updateDocOptimistic).not.toHaveBeenCalled();
  });

  it("does not show inline hunks when the document no longer matches the AI text", () => {
    mountWithReview(reviewFor({ afterText: "zzz\n" }));
    expect(host.querySelectorAll(".cm-tp-hunk-actions")).toHaveLength(0);
  });

  it("keeps reviewing after the vault answers with a partial review (real server state flow)", async () => {
    const review = reviewFor();
    const [h0, h1] = review.hunks;
    // the real vault: reject → doc content rewritten, hunk marked, review summarised as "partial"
    const afterReject = { ...review, status: "partial", hunks: [h0, { ...h1, status: "rejected" }] };
    vault.decideHunk.mockResolvedValueOnce({ ok: true, review: afterReject });
    mountWithReview(review);
    act(() => host.querySelectorAll(".cm-tp-hunk-actions")[1]!.querySelector<HTMLElement>('[data-decision="reject"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    await act(async () => {
      await Promise.resolve();
    });
    // SSE snapshot refresh: partial review + the vault's content
    appState.current = { ...appState.current, snapshot: { reviewDiffs: [afterReject] } };
    act(() => root.render(<Harness content={"a\nB\nc\nd\ne\n"} />));
    const left = host.querySelectorAll(".cm-tp-hunk-actions");
    expect(left).toHaveLength(1);
    const afterAccept = { ...afterReject, status: "partial", hunks: [{ ...h0, status: "accepted" }, afterReject.hunks[1]] };
    vault.decideHunk.mockResolvedValueOnce({ ok: true, review: afterAccept });
    act(() => left[0]!.querySelector<HTMLElement>('[data-decision="accept"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    await act(async () => {
      await Promise.resolve();
    });
    expect(vault.decideHunk).toHaveBeenLastCalledWith("rv", h0!.id, "accept");
    expect(view().state.doc.toString()).toBe("a\nB\nc\nd\ne\n");
    act(() => vi.advanceTimersByTime(600));
    expect(appState.current.updateDocOptimistic).not.toHaveBeenCalled();
  });

  it("opening a doc whose review is already partial shows only the remaining hunks, re-located", () => {
    const BEFORE2 = "a\nb\nc\nd\ne\n";
    const AFTER2 = "a\nX\nY\nZ\nc\nd\nE\n";
    const hunks = diffLines(BEFORE2, AFTER2, "rv");
    expect(hunks).toHaveLength(2);
    const partial = reviewFor({ beforeText: BEFORE2, afterText: AFTER2, status: "partial", hunks: [{ ...hunks[0], status: "rejected" }, hunks[1]] });
    appState.current = { updateDocOptimistic: vi.fn(async () => {}), setDocsSelectionLabel: vi.fn(), snapshot: { reviewDiffs: [partial] } };
    act(() => root.render(<Harness content={"a\nb\nc\nd\nE\n"} />));
    const actions = host.querySelectorAll(".cm-tp-hunk-actions");
    expect(actions).toHaveLength(1);
    vault.decideHunk.mockResolvedValue({ ok: true, review: partial });
    act(() => actions[0]!.querySelector<HTMLElement>('[data-decision="reject"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    expect(view().state.doc.toString()).toBe("a\nb\nc\nd\ne\n");
    expect(vault.decideHunk).toHaveBeenCalledWith("rv", hunks[1]!.id, "reject");
  });

  it("hunks decided elsewhere (e.g. the shell gutter) disappear from the editor once the vault reports them", () => {
    const review = reviewFor();
    mountWithReview(review);
    expect(host.querySelectorAll(".cm-tp-hunk-actions")).toHaveLength(2);
    const elsewhere = { ...review, status: "partial", hunks: [{ ...review.hunks[0], status: "accepted" }, review.hunks[1]] };
    appState.current = { ...appState.current, snapshot: { reviewDiffs: [elsewhere] } };
    act(() => root.render(<Harness content={AFTER} />));
    expect(host.querySelectorAll(".cm-tp-hunk-actions")).toHaveLength(1);
  });
});
