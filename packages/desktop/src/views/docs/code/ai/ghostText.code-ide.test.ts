// @vitest-environment happy-dom
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acceptGhostText, dismissGhostText, ghostSuggestion, ghostText, type GhostTextProvider } from "./ghostText.ts";

let parent: HTMLDivElement;
let view: EditorView | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  parent = document.createElement("div");
  document.body.appendChild(parent);
});
afterEach(() => {
  view?.destroy();
  view = null;
  parent.remove();
  vi.useRealTimers();
});

function mount(provider: GhostTextProvider | null, doc = "Hello ") {
  view = new EditorView({
    state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [ghostText({ provider, debounceMs: 350 })] }),
    parent,
  });
  return view;
}

function type(v: EditorView, text: string) {
  const pos = v.state.selection.main.head;
  v.dispatch({ changes: { from: pos, insert: text }, selection: { anchor: pos + text.length }, userEvent: "input.type" });
}

describe("code-ide Tab ghost-text completion", () => {
  it("debounces 350ms after typing, then shows the suggestion as a plain-text widget", async () => {
    const provider = vi.fn<GhostTextProvider>(async () => "World<script>");
    const v = mount(provider);
    type(v, "x");
    await vi.advanceTimersByTimeAsync(349);
    expect(provider).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(provider.mock.calls[0]![0]).toMatchObject({ prefix: "Hello x", suffix: "" });
    await vi.advanceTimersByTimeAsync(0);
    expect(ghostSuggestion(v.state)?.text).toBe("World<script>");
    const ghost = parent.querySelector(".cm-tp-ghost");
    expect(ghost?.textContent).toBe("World<script>");
    expect(ghost?.querySelector("script")).toBeNull();
  });

  it("Tab accepts the suggestion; Escape dismisses it", async () => {
    const v = mount(async () => "World");
    type(v, "x");
    await vi.advanceTimersByTimeAsync(360);
    expect(acceptGhostText(v)).toBe(true);
    expect(v.state.doc.toString()).toBe("Hello xWorld");
    expect(ghostSuggestion(v.state)).toBeNull();
    expect(acceptGhostText(v)).toBe(false);

    type(v, "!");
    await vi.advanceTimersByTimeAsync(360);
    expect(ghostSuggestion(v.state)).not.toBeNull();
    expect(dismissGhostText(v)).toBe(true);
    expect(ghostSuggestion(v.state)).toBeNull();
  });

  it("aborts the in-flight request as soon as the document changes", async () => {
    const signals: AbortSignal[] = [];
    const v = mount(
      (ctx) =>
        new Promise((resolve) => {
          signals.push(ctx.signal);
          setTimeout(() => resolve("late"), 1000);
        }),
    );
    type(v, "a");
    await vi.advanceTimersByTimeAsync(360);
    expect(signals).toHaveLength(1);
    type(v, "b");
    expect(signals[0]!.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ghostSuggestion(v.state)).toBeNull();
  });

  it("is a no-op extension without a provider", async () => {
    const v = mount(null);
    type(v, "x");
    await vi.advanceTimersByTimeAsync(1000);
    expect(ghostSuggestion(v.state)).toBeNull();
    expect(acceptGhostText(v)).toBe(false);
  });
});
