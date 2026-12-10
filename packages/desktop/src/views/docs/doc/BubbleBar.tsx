/**
 * Selection bubble: monochrome inline formatting + AI actions on the selected blocks. Body portal, fixed above
 * the selection; hidden while the slash menu is open or the selection is empty / not text.
 */
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { Bold, Code, Heading2, Italic, Link2, MessageSquarePlus, Sparkles, Strikethrough, WandSparkles } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@3pace/ui";
import type { DocAiAction } from "./aiCapsule";
import { isSafeHref } from "@3pace/ui/doc";
import { findSlashMatch } from "./plugins";

interface BubbleState {
  from: number;
  to: number;
  marks: Record<string, boolean>;
}

function readState(editor: Editor): BubbleState | null {
  const sel = editor.state.selection;
  if (sel.empty || !(sel instanceof TextSelection) || findSlashMatch(editor.state)) return null;
  if (editor.state.doc.textBetween(sel.from, sel.to, " ").trim() === "") return null;
  return {
    from: sel.from,
    to: sel.to,
    marks: {
      bold: editor.isActive("bold"),
      italic: editor.isActive("italic"),
      strike: editor.isActive("strike"),
      code: editor.isActive("code"),
      link: editor.isActive("link"),
      h2: editor.isActive("heading", { level: 2 }),
    },
  };
}

function Btn({ label, active, onClick, children }: { label: string; active?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={cn("tp-doc-bubble-btn", active && "is-active")}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function BubbleBar({
  editor,
  onAi,
  onAskAi,
}: {
  editor: Editor;
  onAi: (action: DocAiAction) => void;
  /** attach the selection capsule to the AI panel without a preset instruction */
  onAskAi: () => void;
}) {
  const [state, setState] = useState<BubbleState | null>(() => readState(editor));
  const [linkMode, setLinkMode] = useState(false);
  const [href, setHref] = useState("");
  const [linkError, setLinkError] = useState(false);

  useEffect(() => {
    const update = () => {
      const next = readState(editor);
      setState(next);
      if (!next) setLinkMode(false);
    };
    editor.on("transaction", update);
    return () => {
      editor.off("transaction", update);
    };
  }, [editor]);

  if (!state) return null;
  let rect = { left: 0, top: 0 };
  try {
    rect = editor.view.coordsAtPos(state.from);
  } catch {
    // no layout (tests / detached view)
  }
  const editable = editor.isEditable;
  const chain = () => editor.chain().focus();

  const applyLink = () => {
    const url = href.trim();
    if (!url) {
      chain().unsetLink().run();
      setLinkMode(false);
      return;
    }
    if (!isSafeHref(url)) {
      setLinkError(true);
      return;
    }
    chain().extendMarkRange("link").setLink({ href: url }).run();
    setLinkMode(false);
  };

  return createPortal(
    <div
      role="toolbar"
      aria-label="文字格式"
      className="tp-doc-bubble"
      style={{ position: "fixed", left: rect.left, top: Math.max(8, rect.top - 44), zIndex: 9500 }}
      onMouseDown={(e) => {
        if ((e.target as HTMLElement).tagName !== "INPUT") e.preventDefault();
      }}
    >
      {linkMode ? (
        <span className="flex items-center gap-1 px-1">
          <input
            autoFocus
            aria-label="链接地址"
            className="tp-doc-bubble-input"
            placeholder="https://"
            value={href}
            aria-invalid={linkError}
            onChange={(e) => {
              setHref(e.target.value);
              setLinkError(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                applyLink();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setLinkMode(false);
              }
            }}
          />
          {linkError ? <span className="tp-doc-bubble-hint">仅支持 http(s) / mailto 链接</span> : null}
        </span>
      ) : (
        <>
          {editable ? (
            <>
              <Btn label="加粗" active={state.marks.bold} onClick={() => chain().toggleBold().run()}>
                <Bold size={14} strokeWidth={2} />
              </Btn>
              <Btn label="斜体" active={state.marks.italic} onClick={() => chain().toggleItalic().run()}>
                <Italic size={14} strokeWidth={2} />
              </Btn>
              <Btn label="删除线" active={state.marks.strike} onClick={() => chain().toggleStrike().run()}>
                <Strikethrough size={14} strokeWidth={2} />
              </Btn>
              <Btn label="行内代码" active={state.marks.code} onClick={() => chain().toggleCode().run()}>
                <Code size={14} strokeWidth={2} />
              </Btn>
              <Btn
                label="链接"
                active={state.marks.link}
                onClick={() => {
                  setHref(String(editor.getAttributes("link").href ?? ""));
                  setLinkError(false);
                  setLinkMode(true);
                }}
              >
                <Link2 size={14} strokeWidth={2} />
              </Btn>
              <Btn label="标题" active={state.marks.h2} onClick={() => chain().toggleHeading({ level: 2 }).run()}>
                <Heading2 size={14} strokeWidth={2} />
              </Btn>
              <span className="tp-doc-bubble-sep" />
              <Btn label="AI 改写" onClick={() => onAi("rewrite")}>
                <WandSparkles size={14} strokeWidth={1.75} />
                <span>改写</span>
              </Btn>
              <Btn label="AI 扩写" onClick={() => onAi("expand")}>
                <Sparkles size={14} strokeWidth={1.75} />
                <span>扩写</span>
              </Btn>
            </>
          ) : null}
          <Btn label="问 AI" onClick={onAskAi}>
            <MessageSquarePlus size={14} strokeWidth={1.75} />
            <span>问 AI</span>
          </Btn>
        </>
      )}
    </div>,
    document.body,
  );
}
