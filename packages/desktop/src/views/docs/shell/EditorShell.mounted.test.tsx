// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorShell, type EditorShellViewProps } from "./EditorShell";
import { EditorShellToolbar } from "./editorShellBridge";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function props(over: Partial<EditorShellViewProps> = {}): EditorShellViewProps {
  return {
    docId: "doc_1",
    editorKind: "doc",
    title: "需求文档",
    titleEditable: true,
    readOnly: false,
    save: { status: "saved" },
    history: { canUndo: true, canRedo: true, onUndo: vi.fn(), onRedo: vi.fn() },
    headVersionId: "v1",
    pendingReviewCount: 0,
    aiPanelOpen: false,
    treeOpen: true,
    onTitleCommit: vi.fn(),
    onToggleTree: vi.fn(),
    onBack: vi.fn(),
    onToggleAi: vi.fn(),
    onOpenVersions: vi.fn(),
    moreActions: [],
    ...over,
  };
}

function mount(p: EditorShellViewProps, body: React.ReactNode = <div data-testid="body">body</div>) {
  act(() => root.render(<EditorShell {...p}>{body}</EditorShell>));
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("EditorShell (mounted)", () => {
  it("renders exactly one bar, 44px tall", () => {
    mount(props());
    const bars = host.querySelectorAll<HTMLElement>("[data-editor-shell-bar]");
    expect(bars).toHaveLength(1);
    expect(getComputedStyle(bars[0]!).height).toBe("44px");
  });

  it("⌘Z / ⇧⌘Z call the editor history; ignored while typing in an input or read-only", () => {
    const p = props();
    mount(p);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true }));
    });
    expect(p.history.onUndo).toHaveBeenCalledTimes(1);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, shiftKey: true, bubbles: true }));
    });
    expect(p.history.onRedo).toHaveBeenCalledTimes(1);

    const input = host.querySelector<HTMLInputElement>('input[aria-label="标题"]')!;
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true }));
    });
    expect(p.history.onUndo).toHaveBeenCalledTimes(1);

    const ro = props({ readOnly: true });
    mount(ro);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true }));
    });
    expect(ro.history.onUndo).not.toHaveBeenCalled();
  });

  it("clicking 重试 on a failed save calls onRetrySave", () => {
    const onRetrySave = vi.fn();
    mount(props({ save: { status: "error", error: "network" }, onRetrySave }));
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent === "重试")!;
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存失败");
    act(() => retry.click());
    expect(onRetrySave).toHaveBeenCalledTimes(1);
  });

  it("editor tools are portaled into the single bar instead of a second row", () => {
    mount(
      props(),
      <div data-testid="editor">
        <EditorShellToolbar className="second-row">
          <button type="button">添加节点</button>
        </EditorShellToolbar>
      </div>,
    );
    const bar = host.querySelector("[data-editor-shell-bar]")!;
    expect(bar.querySelector("[data-editor-shell-tools]")?.textContent).toContain("添加节点");
    expect(host.querySelector('[data-testid="editor"] .second-row')).toBeNull();
    expect(host.querySelectorAll("[data-editor-shell-bar]")).toHaveLength(1);
  });

  it("outside a shell the toolbar falls back to a normal row", () => {
    act(() =>
      root.render(
        <EditorShellToolbar className="standalone-row">
          <span>工具</span>
        </EditorShellToolbar>,
      ),
    );
    expect(host.querySelector(".standalone-row")?.textContent).toBe("工具");
  });
});
