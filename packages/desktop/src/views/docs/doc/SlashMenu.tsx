/**
 * "/" block command menu. Opens when "/" is typed at a block start or after a space; filters as you type;
 * ↑ ↓ choose, Enter / Tab run, Esc dismisses (text untouched). Renders in a body portal (never clipped).
 */
import type { Editor } from "@tiptap/core";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Code2,
  GitBranch,
  Heading1,
  Heading2,
  Heading3,
  ImageIcon,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Pilcrow,
  Quote,
  Sigma,
  Sparkles,
  Table2,
} from "lucide-react";
import { DOC_AI_ACTIONS, type DocAiAction } from "./aiCapsule";
import { findSlashMatch, type KeyBridge, type SlashMatch } from "./plugins";

export interface SlashCommand {
  id: string;
  label: string;
  group: "块" | "插入" | "AI";
  keywords: string[];
  icon: ReactNode;
  run: (editor: Editor) => void;
}

export function buildSlashCommands(handlers: { onAi: (a: DocAiAction) => void; onImage: () => void }): SlashCommand[] {
  const ic = (C: typeof Pilcrow) => <C size={14} strokeWidth={1.75} />;
  const ai = (action: DocAiAction, keywords: string[]): SlashCommand => ({
    id: `ai-${action}`,
    label: DOC_AI_ACTIONS[action].label,
    group: "AI",
    keywords: ["ai", ...keywords],
    icon: ic(Sparkles),
    run: () => handlers.onAi(action),
  });
  return [
    { id: "p", label: "正文", group: "块", keywords: ["text", "paragraph", "zw"], icon: ic(Pilcrow), run: (e) => e.chain().focus().setParagraph().run() },
    { id: "h1", label: "标题 1", group: "块", keywords: ["h1", "heading", "bt"], icon: ic(Heading1), run: (e) => e.chain().focus().setHeading({ level: 1 }).run() },
    { id: "h2", label: "标题 2", group: "块", keywords: ["h2", "heading", "bt"], icon: ic(Heading2), run: (e) => e.chain().focus().setHeading({ level: 2 }).run() },
    { id: "h3", label: "标题 3", group: "块", keywords: ["h3", "heading", "bt"], icon: ic(Heading3), run: (e) => e.chain().focus().setHeading({ level: 3 }).run() },
    { id: "ul", label: "无序列表", group: "块", keywords: ["list", "bullet", "lb"], icon: ic(List), run: (e) => e.chain().focus().toggleBulletList().run() },
    { id: "ol", label: "有序列表", group: "块", keywords: ["list", "ordered", "number"], icon: ic(ListOrdered), run: (e) => e.chain().focus().toggleOrderedList().run() },
    { id: "task", label: "任务列表", group: "块", keywords: ["todo", "task", "check"], icon: ic(ListChecks), run: (e) => e.chain().focus().toggleTaskList().run() },
    { id: "quote", label: "引用", group: "块", keywords: ["quote", "blockquote", "yy"], icon: ic(Quote), run: (e) => e.chain().focus().toggleBlockquote().run() },
    { id: "code", label: "代码块", group: "块", keywords: ["code", "pre", "dm"], icon: ic(Code2), run: (e) => e.chain().focus().toggleCodeBlock().run() },
    {
      id: "table",
      label: "表格",
      group: "插入",
      keywords: ["table", "bg"],
      icon: ic(Table2),
      run: (e) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
    },
    {
      id: "math",
      label: "公式",
      group: "插入",
      keywords: ["math", "latex", "katex", "gs"],
      icon: ic(Sigma),
      run: (e) => e.chain().focus().insertContent({ type: "mathBlock", attrs: { latex: "E = mc^2" } }).run(),
    },
    {
      id: "mermaid",
      label: "Mermaid 图表",
      group: "插入",
      keywords: ["mermaid", "diagram", "chart", "流程图", "图表"],
      icon: ic(GitBranch),
      run: (e) =>
        e
          .chain()
          .focus()
          .insertContent({ type: "codeBlock", attrs: { language: "mermaid" }, content: [{ type: "text", text: "graph TD\n  A[开始] --> B[完成]" }] })
          .run(),
    },
    { id: "hr", label: "分割线", group: "插入", keywords: ["hr", "divider", "line", "fgx"], icon: ic(Minus), run: (e) => e.chain().focus().setHorizontalRule().run() },
    { id: "image", label: "图片", group: "插入", keywords: ["image", "img", "picture", "tp"], icon: ic(ImageIcon), run: () => handlers.onImage() },
    ai("continue", ["continue", "write", "xx"]),
    ai("rewrite", ["rewrite", "gx"]),
    ai("expand", ["expand", "kx"]),
    ai("table", ["table", "zbg"]),
  ];
}

export function filterSlashCommands(commands: SlashCommand[], query: string): SlashCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return commands;
  return commands.filter((c) => c.label.toLowerCase().includes(q) || c.keywords.some((k) => k.includes(q)));
}

function caretRect(editor: Editor, pos: number): { left: number; top: number; bottom: number } {
  try {
    return editor.view.coordsAtPos(pos);
  } catch {
    return { left: 0, top: 0, bottom: 0 };
  }
}

export function SlashMenu({ editor, bridge, commands }: { editor: Editor; bridge: KeyBridge; commands: SlashCommand[] }) {
  const [match, setMatch] = useState<SlashMatch | null>(null);
  const [active, setActive] = useState(0);
  const dismissedAt = useRef<number | null>(null);

  useEffect(() => {
    const update = () => {
      const m = editor.isEditable ? findSlashMatch(editor.state) : null;
      if (!m) dismissedAt.current = null;
      const visible = m && dismissedAt.current !== m.slashPos ? m : null;
      setMatch((cur) =>
        cur && visible && cur.slashPos === visible.slashPos && cur.query === visible.query && cur.to === visible.to ? cur : visible,
      );
    };
    editor.on("transaction", update);
    return () => {
      editor.off("transaction", update);
    };
  }, [editor]);

  const items = useMemo(() => (match ? filterSlashCommands(commands, match.query) : []), [commands, match]);
  useEffect(() => setActive(0), [match?.query]);

  const run = (cmd: SlashCommand) => {
    if (!match) return;
    editor.chain().focus().deleteRange({ from: match.deleteFrom, to: match.to }).run();
    setMatch(null);
    cmd.run(editor);
  };
  const runRef = useRef(run);
  runRef.current = run;

  useLayoutEffect(() => {
    if (!match) {
      bridge.current = null;
      return;
    }
    bridge.current = (event) => {
      if (event.key === "Escape") {
        dismissedAt.current = match.slashPos;
        setMatch(null);
        return true;
      }
      if (items.length === 0) return false;
      if (event.key === "ArrowDown") {
        setActive((i) => (i + 1) % items.length);
        return true;
      }
      if (event.key === "ArrowUp") {
        setActive((i) => (i - 1 + items.length) % items.length);
        return true;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        runRef.current(items[Math.min(active, items.length - 1)]!);
        return true;
      }
      return false;
    };
    return () => {
      bridge.current = null;
    };
  }, [bridge, match, items, active]);

  if (!match || items.length === 0) return null;
  const rect = caretRect(editor, match.slashPos);
  let lastGroup = "";
  return createPortal(
    <div
      role="listbox"
      aria-label="块命令"
      className="tp-popover tp-doc-slash"
      style={{ position: "fixed", left: rect.left, top: rect.bottom + 6, zIndex: 9500 }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {items.map((cmd, i) => {
        const header = cmd.group !== lastGroup ? cmd.group : null;
        lastGroup = cmd.group;
        return (
          <div key={cmd.id}>
            {header ? <div className="tp-doc-slash-group">{header}</div> : null}
            <button
              type="button"
              role="option"
              aria-selected={i === active}
              data-highlighted={i === active ? "true" : undefined}
              className="tp-menu-item"
              onMouseEnter={() => setActive(i)}
              onClick={() => run(cmd)}
            >
              <span className="flex items-center gap-2">
                <span className="tp-doc-slash-icon">{cmd.icon}</span>
                {cmd.label}
              </span>
            </button>
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
