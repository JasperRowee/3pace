import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { EditorShell, SaveIndicator, describeSaveState, resolveShellShortcut, type EditorShellViewProps } from "./EditorShell";

function baseProps(over: Partial<EditorShellViewProps> = {}): EditorShellViewProps {
  return {
    docId: "doc_1",
    editorKind: "doc",
    title: "需求文档",
    titleEditable: true,
    readOnly: false,
    save: { status: "saved" },
    history: { canUndo: true, canRedo: false, onUndo: () => {}, onRedo: () => {} },
    headVersionId: null,
    pendingReviewCount: 0,
    aiPanelOpen: false,
    treeOpen: true,
    onTitleCommit: () => {},
    onToggleTree: () => {},
    onBack: () => {},
    onToggleAi: () => {},
    onOpenVersions: () => {},
    onOpenShare: () => {},
    moreActions: [],
    kindLabel: "文档",
    ...over,
  };
}

const render = (p: EditorShellViewProps) => renderToStaticMarkup(<EditorShell {...p}>body</EditorShell>);

function findAll(node: ReactNode, pred: (el: ReactElement<Record<string, unknown>>) => boolean, out: ReactElement<Record<string, unknown>>[] = []) {
  if (Array.isArray(node)) {
    for (const n of node) findAll(n, pred, out);
  } else if (isValidElement(node)) {
    const el = node as ReactElement<Record<string, unknown>>;
    if (pred(el)) out.push(el);
    findAll(el.props.children as ReactNode, pred, out);
  }
  return out;
}

describe("EditorShell (44px single-row Swiss chrome)", () => {
  it("renders a single 44px bar followed by the editor body", () => {
    const html = render(baseProps());
    expect(html).toContain('data-editor-shell-bar="true"');
    expect(html).toMatch(/class="[^"]*\bh-11\b/);
    expect(html.match(/data-editor-shell-bar/g)).toHaveLength(1);
    expect(html).toContain("需求文档");
    expect(html).toContain(">body<");
  });

  it("omits the share button when onOpenShare is not provided and shows a read-only chip", () => {
    expect(render(baseProps())).toContain('aria-label="分享 / 权限"');
    const html = render(baseProps({ onOpenShare: undefined, readOnly: true, readOnlyReason: "shared_viewer", titleEditable: false }));
    expect(html).not.toContain('aria-label="分享 / 权限"');
    expect(html).toContain("只读");
    expect(html).not.toContain("<input");
  });

  it("disables undo / redo according to history state", () => {
    const html = render(baseProps({ history: { canUndo: false, canRedo: true, onUndo: () => {}, onRedo: () => {} } }));
    expect(html).toMatch(/<button[^>]*aria-label="撤销[^"]*"[^>]*disabled=""/);
    expect(html).not.toMatch(/<button[^>]*aria-label="重做[^"]*"[^>]*disabled=""/);
  });

  it("shows the pending AI review count on the AI button", () => {
    const html = render(baseProps({ pendingReviewCount: 3 }));
    expect(html).toMatch(/aria-label="问 AI[^"]*"/);
    expect(html).toMatch(/tp-tabular[^>]*>3</);
  });

  it("never uses hardcoded blue", () => {
    const html = render(baseProps({ pendingReviewCount: 2, aiPanelOpen: true, save: { status: "error", error: "x" } }));
    expect(html).not.toMatch(/#(1a73e8|2563eb|007aff|0a84ff|0071e3|3b82f6)/i);
  });
});

describe("SaveIndicator", () => {
  it("maps save states to monochrome labels", () => {
    expect(describeSaveState({ status: "saving" })).toMatchObject({ label: "保存中…", tone: "var(--ink-muted)", retry: false });
    expect(describeSaveState({ status: "saved" })).toMatchObject({ label: "已保存", tone: "var(--ink-tertiary)" });
    expect(describeSaveState({ status: "idle" })).toMatchObject({ label: "已保存" });
    expect(describeSaveState({ status: "error" })).toMatchObject({ label: "保存失败", tone: "var(--status-danger)", retry: true });
  });

  it("calls onRetry from the retry button when saving failed", () => {
    const onRetry = vi.fn();
    const tree = SaveIndicator({ save: { status: "error", error: "boom" }, onRetry });
    const buttons = findAll(tree, (el) => el.type === "button");
    expect(buttons).toHaveLength(1);
    expect(renderToStaticMarkup(tree)).toContain("重试");
    (buttons[0]!.props.onClick as () => void)();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("resolveShellShortcut", () => {
  const ev = (over: Partial<Parameters<typeof resolveShellShortcut>[0]>) => ({
    key: "z",
    metaKey: true,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    isComposing: false,
    targetIsTextInput: false,
    ...over,
  });

  it("maps ⌘Z / ⇧⌘Z / ⌘Y / ⌘⇧H / Esc", () => {
    expect(resolveShellShortcut(ev({}))).toBe("undo");
    expect(resolveShellShortcut(ev({ shiftKey: true, key: "Z" }))).toBe("redo");
    expect(resolveShellShortcut(ev({ key: "y" }))).toBe("redo");
    expect(resolveShellShortcut(ev({ key: "h", shiftKey: true }))).toBe("versions");
    expect(resolveShellShortcut(ev({ key: "Escape", metaKey: false }))).toBe("close_ai");
  });

  it("defers to editors and native text undo", () => {
    expect(resolveShellShortcut(ev({ defaultPrevented: true }))).toBeNull();
    expect(resolveShellShortcut(ev({ targetIsTextInput: true }))).toBeNull();
    expect(resolveShellShortcut(ev({ isComposing: true }))).toBeNull();
    expect(resolveShellShortcut(ev({ metaKey: false }))).toBeNull();
  });
});
