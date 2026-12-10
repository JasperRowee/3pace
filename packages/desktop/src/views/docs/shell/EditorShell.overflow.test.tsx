// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorShell, type EditorShellViewProps } from "./EditorShell";
import { EditorShellPopover, EditorShellToolbar, isInEditorShellPopover } from "./editorShellBridge";

/**
 * 44px bar overflow (Track 0 round 4, defect 3): with a narrow window / long title the editor tools must stay
 * reachable — the slot scrolls horizontally, focusing a clipped tool scrolls it into view, and tool popovers
 * render outside the scroll container so they are never clipped by it.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const LONG_TITLE = "非常长的标题".repeat(40);

function props(over: Partial<EditorShellViewProps> = {}): EditorShellViewProps {
  return {
    docId: "doc_1",
    editorKind: "sheet",
    title: LONG_TITLE,
    titleEditable: true,
    readOnly: false,
    save: { status: "saved" },
    history: { canUndo: false, canRedo: false, onUndo: () => {}, onRedo: () => {} },
    headVersionId: null,
    pendingReviewCount: 0,
    aiPanelOpen: false,
    treeOpen: true,
    onTitleCommit: () => {},
    onToggleTree: () => {},
    onBack: () => {},
    onToggleAi: () => {},
    onOpenVersions: () => {},
    moreActions: [],
    ...over,
  };
}

function rect(left: number, width: number, top = 0, height = 28): DOMRect {
  return { left, right: left + width, width, top, bottom: top + height, height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

function ManyTools({ onLast }: { onLast: () => void }) {
  return (
    <EditorShellToolbar>
      <div className="flex items-center gap-1">
        {Array.from({ length: 24 }, (_, i) => (
          <button key={i} type="button">
            工具{i}
          </button>
        ))}
      </div>
      <button type="button" data-testid="last-tool" onClick={onLast}>
        导出 / 更多
      </button>
    </EditorShellToolbar>
  );
}

function mount(p: EditorShellViewProps, body: React.ReactNode) {
  act(() => root.render(<EditorShell {...p}>{body}</EditorShell>));
  const slot = host.querySelector<HTMLElement>("[data-editor-shell-slot]")!;
  return { slot };
}

describe("EditorShell toolbar overflow", () => {
  it("narrow window + long title: the dedicated 38px sub-bar scrolls horizontally (never clips) and the title is width-capped", () => {
    for (const readOnly of [false, true]) {
      const { slot } = mount(props({ readOnly }), <ManyTools onLast={() => {}} />);
      const subBar = host.querySelector<HTMLElement>("[data-editor-shell-toolbar-bar]")!;
      expect(subBar).toBeTruthy();
      expect(subBar.className).not.toContain("hidden");
      expect(subBar.style.height).toBe("38px");
      expect(slot.style.overflowX).toBe("auto");
      expect(slot.style.overflowX).not.toBe("clip");
      // every tool is inside the scrollable slot (reachable by scrolling), none in a hidden overflow row
      expect(slot.querySelectorAll("button")).toHaveLength(25);
      const title = host.querySelector<HTMLElement>("[data-editor-shell-title]")!;
      expect(title.style.maxWidth).not.toBe("");
      expect(title.contains(slot)).toBe(false);
    }
  });

  it("hides the 38px toolbar sub-bar when no editor toolbar is mounted or passed", () => {
    mount(props(), <div>empty body</div>);
    const subBar = host.querySelector<HTMLElement>("[data-editor-shell-toolbar-bar]")!;
    expect(subBar.className).toContain("hidden");
  });

  it("keyboard: focusing the clipped rightmost tool scrolls the slot so it is fully visible", () => {
    const { slot } = mount(props(), <ManyTools onLast={() => {}} />);
    const last = host.querySelector<HTMLElement>('[data-testid="last-tool"]')!;
    vi.spyOn(slot, "getBoundingClientRect").mockReturnValue(rect(300, 200));
    vi.spyOn(last, "getBoundingClientRect").mockReturnValue(rect(900, 80));
    slot.scrollLeft = 0;
    expect(last.tabIndex).not.toBe(-1);
    act(() => last.focus());
    expect(document.activeElement).toBe(last);
    // right edge 980 vs slot right 500 → scrolled by at least 480
    expect(slot.scrollLeft).toBeGreaterThanOrEqual(480);
  });

  it("keyboard: focusing a tool left of the visible area scrolls back", () => {
    const { slot } = mount(props(), <ManyTools onLast={() => {}} />);
    const first = slot.querySelector<HTMLElement>("button")!;
    slot.scrollLeft = 400;
    vi.spyOn(slot, "getBoundingClientRect").mockReturnValue(rect(300, 200));
    vi.spyOn(first, "getBoundingClientRect").mockReturnValue(rect(-100, 60));
    act(() => first.focus());
    expect(slot.scrollLeft).toBeLessThanOrEqual(0);
  });

  it("click: the rightmost tool fires its handler", () => {
    const onLast = vi.fn();
    mount(props(), <ManyTools onLast={onLast} />);
    act(() => host.querySelector<HTMLElement>('[data-testid="last-tool"]')!.click());
    expect(onLast).toHaveBeenCalledTimes(1);
  });

  it("popovers render in the shell popover layer, outside the scroll container, anchored to their trigger", () => {
    function WithMenu() {
      const [open, setOpen] = useState(false);
      return (
        <EditorShellToolbar>
          <div className="relative" data-testid="anchor">
            <button type="button" data-testid="trigger" onClick={() => setOpen((v) => !v)}>
              导出 / 更多
            </button>
            {open ? (
              <EditorShellPopover align="right" role="menu" className="w-48">
                <button type="button" data-testid="menu-item">
                  导出 PDF
                </button>
              </EditorShellPopover>
            ) : null}
          </div>
        </EditorShellToolbar>
      );
    }
    const { slot } = mount(props(), <WithMenu />);
    const anchor = host.querySelector<HTMLElement>('[data-testid="anchor"]')!;
    const layer = host.querySelector<HTMLElement>("[data-editor-shell-popover-layer]")!;
    expect(layer).toBeTruthy();
    expect(slot.contains(layer)).toBe(false);
    vi.spyOn(anchor, "getBoundingClientRect").mockReturnValue(rect(700, 120, 49, 28));
    vi.spyOn(layer, "getBoundingClientRect").mockReturnValue(rect(0, 1000, 0, 800));
    const subBar = host.querySelector<HTMLElement>("[data-editor-shell-toolbar-bar]")!;
    vi.spyOn(subBar, "getBoundingClientRect").mockReturnValue(rect(0, 1000, 44, 38));
    act(() => host.querySelector<HTMLElement>('[data-testid="trigger"]')!.click());

    const menu = host.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu).toBeTruthy();
    expect(slot.contains(menu)).toBe(false);
    expect(layer.contains(menu)).toBe(true);
    expect(menu.style.position).toBe("absolute");
    // right-aligned to the anchor's right edge (820) and dropped below the 38px sub-bar (bottom 82 + gap)
    expect(menu.style.right).toBe(`${1000 - 820}px`);
    // anchor bottom is 77 (28px button centred in the 38px sub-bar): the menu clears the sub-bar's bottom edge (82)
    expect(Number.parseFloat(menu.style.top)).toBeGreaterThanOrEqual(82 + 4);
    // outside-click handlers can recognise clicks inside the portaled popover
    expect(isInEditorShellPopover(host.querySelector('[data-testid="menu-item"]'))).toBe(true);
    expect(isInEditorShellPopover(anchor)).toBe(false);
  });

  it("outside the shell the popover falls back to an inline absolutely positioned element", () => {
    act(() =>
      root.render(
        <EditorShellToolbar>
          <div className="relative" data-testid="anchor">
            <EditorShellPopover align="left" role="menu">
              x
            </EditorShellPopover>
          </div>
        </EditorShellToolbar>,
      ),
    );
    const menu = host.querySelector<HTMLElement>('[role="menu"]')!;
    expect(host.querySelector('[data-testid="anchor"]')!.contains(menu)).toBe(true);
    expect(menu.className).toContain("absolute");
    expect(menu.className).toContain("left-0");
  });
});
