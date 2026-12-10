// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_SNAPSHOT } from "../../../state/appTypes";

/**
 * Real editors mounted inside the shell: their tools must land in the single 44px bar and no second
 * toolbar row may remain above the editing surface.
 */
vi.mock("../../../state/AppStateContext.tsx", () => {
  const base: Record<string, unknown> = { snapshot: EMPTY_SNAPSHOT, theme: "light" };
  const state = new Proxy(base, {
    get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve(undefined)),
  });
  return { useAppState: () => state };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { EditorShell } = await import("./EditorShell");
const { BoardEditor } = await import("../BoardEditor");
const { SlideEditor } = await import("../BoardAndSlideEditors");
const { SheetEditor } = await import("../SheetEditor");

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
});

function doc(over: Partial<DocItem>): DocItem {
  return {
    id: "doc_x",
    title: "测试",
    kind: "doc",
    ownerId: "u_me",
    ownerName: "我",
    visibility: "private",
    grants: [],
    content: "",
    createdAt: 1,
    updatedAt: 1,
    ...over,
  } as DocItem;
}

function mountInShell(editor: ReactNode) {
  act(() =>
    root.render(
      <EditorShell
        docId="doc_x"
        editorKind="doc"
        title="测试"
        titleEditable
        readOnly={false}
        save={{ status: "saved" }}
        history={{ canUndo: false, canRedo: false, onUndo: () => {}, onRedo: () => {} }}
        headVersionId={null}
        pendingReviewCount={0}
        aiPanelOpen={false}
        treeOpen
        onTitleCommit={() => {}}
        onToggleTree={() => {}}
        onBack={() => {}}
        onToggleAi={() => {}}
        onOpenVersions={() => {}}
        moreActions={[]}
      >
        <div data-testid="editor-root">{editor}</div>
      </EditorShell>,
    ),
  );
  const bar = host.querySelector<HTMLElement>("[data-editor-shell-bar]")!;
  const toolbarBar = host.querySelector<HTMLElement>("[data-editor-shell-toolbar-bar]")!;
  const editorRoot = host.querySelector<HTMLElement>('[data-testid="editor-root"]')!;
  return { bar, toolbarBar, editorRoot };
}

function expectToolInBarOnly(bar: HTMLElement, toolbarBar: HTMLElement, editorRoot: HTMLElement, label: string) {
  const tools = toolbarBar.querySelector("[data-editor-shell-tools]");
  expect(tools?.textContent ?? "").toContain(label);
  const buttonsBelow = [...editorRoot.querySelectorAll("button")].filter((b) => (b.textContent ?? "").includes(label));
  expect(buttonsBelow).toHaveLength(0);
  expect(host.querySelectorAll("[data-editor-shell-bar]")).toHaveLength(1);
  expect(getComputedStyle(bar).height).toBe("44px");
  expect(getComputedStyle(toolbarBar).height).toBe("38px");
}

describe("real editors inside EditorShell", () => {
  it("BoardEditor tools live in the shell bar", () => {
    const { bar, toolbarBar, editorRoot } = mountInShell(<BoardEditor doc={doc({ kind: "board", boardNodes: [] })} />);
    expectToolInBarOnly(bar, toolbarBar, editorRoot, "添加节点");
  });

  it("SlideEditor tools live in the shell bar", () => {
    const { bar, toolbarBar, editorRoot } = mountInShell(<SlideEditor doc={doc({ kind: "slide" })} />);
    expectToolInBarOnly(bar, toolbarBar, editorRoot, "可视化编辑");
  });

  it("SheetEditor tools live in the shell bar; only the fx cell input stays with the grid", () => {
    const { bar, toolbarBar, editorRoot } = mountInShell(
      <SheetEditor
        doc={doc({
          kind: "sheet",
          sheets: [{ id: "s1", title: "Sheet1", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: [[{ raw: "a" }]] }],
        })}
      />,
    );
    expectToolInBarOnly(bar, toolbarBar, editorRoot, "表格视图");
    expect(editorRoot.textContent ?? "").toContain("fx");
  });

  it("SheetEditor: the rightmost 导出 menu opens outside the scrolling slot and survives an in-menu pointerdown", () => {
    const { toolbarBar } = mountInShell(
      <SheetEditor
        doc={doc({
          kind: "sheet",
          sheets: [{ id: "s1", title: "Sheet1", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: [[{ raw: "a" }]] }],
        })}
      />,
    );
    const slot = toolbarBar.querySelector<HTMLElement>("[data-editor-shell-slot]")!;
    expect(slot.style.overflowX).toBe("auto");
    const trigger = [...slot.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.title === "导出、导入与转发")!;
    expect(trigger).toBeTruthy();
    act(() => trigger.focus());
    expect(document.activeElement).toBe(trigger);
    act(() => trigger.click());
    const menu = host.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu).toBeTruthy();
    expect(slot.contains(menu)).toBe(false);
    expect(host.querySelector("[data-editor-shell-popover-layer]")!.contains(menu)).toBe(true);
    const item = menu.querySelector<HTMLElement>("button")!;
    act(() => {
      item.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(host.querySelector('[role="menu"]')).toBeTruthy();
    act(() => {
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(host.querySelector('[role="menu"]')).toBeNull();
  });
});
