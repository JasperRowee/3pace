/**
 * React node views for the doc editor. Math / Mermaid / code previews reuse the same render primitives as the
 * read-only DocRichView (desktop + mobile), so both surfaces render structured content identically.
 */
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import { KatexView } from "./render/KatexView";
import "./render/doc-render.css";
import { MermaidView } from "./render/MermaidView";

function MathEditor({
  latex,
  display,
  onCommit,
  onCancel,
}: {
  latex: string;
  display: boolean;
  onCommit: (v: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(latex);
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <input
      ref={ref}
      className="tp-doc-math-input"
      aria-label={display ? "编辑公式" : "编辑行内公式"}
      value={value}
      spellCheck={false}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          onCommit(value);
        } else if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        }
      }}
      onBlur={() => onCommit(value)}
    />
  );
}

function MathNode({ node, updateAttributes, editor, selected, display }: ReactNodeViewProps & { display: boolean }) {
  const [editing, setEditing] = useState(false);
  const latex = String(node.attrs.latex ?? "");
  const Wrapper = display ? "div" : "span";
  return (
    <NodeViewWrapper
      as={Wrapper}
      className={display ? "tp-doc-node-math" : "tp-doc-node-math-inline"}
      data-selected={selected ? "true" : undefined}
      {...(display ? { "data-tp-math-block": "" } : { "data-tp-math-inline": "" })}
      onDoubleClick={() => editor.isEditable && setEditing(true)}
    >
      {editing ? (
        <MathEditor
          latex={latex}
          display={display}
          onCommit={(v) => {
            setEditing(false);
            if (v !== latex) updateAttributes({ latex: v });
          }}
          onCancel={() => setEditing(false)}
        />
      ) : latex.trim() ? (
        <KatexView latex={latex} display={display} />
      ) : (
        <span className="tp-doc-placeholder">{display ? "双击输入公式" : "公式"}</span>
      )}
    </NodeViewWrapper>
  );
}

function MathBlockNode(p: ReactNodeViewProps) {
  return <MathNode {...p} display />;
}

function MathInlineNode(p: ReactNodeViewProps) {
  return <MathNode {...p} display={false} />;
}

function CodeBlockNode({ node }: ReactNodeViewProps) {
  const language = (node.attrs.language as string | null) ?? null;
  return (
    <NodeViewWrapper className="tp-doc-node-code" data-language={language ?? undefined}>
      {language ? (
        <span className="tp-doc-code-lang" contentEditable={false}>
          {language}
        </span>
      ) : null}
      <pre className="tp-doc-code">
        <NodeViewContent<"code"> as="code" />
      </pre>
      {language === "mermaid" ? (
        <div contentEditable={false}>
          <MermaidView source={node.textContent} />
        </div>
      ) : null}
    </NodeViewWrapper>
  );
}

function RawMarkdownNode({ node, selected }: ReactNodeViewProps) {
  return (
    <NodeViewWrapper className="tp-doc-node-raw" data-selected={selected ? "true" : undefined} data-tp-raw-md="">
      <span className="tp-doc-raw-label" contentEditable={false}>
        原始 Markdown
      </span>
      <pre className="tp-doc-raw">{String(node.attrs.text ?? "")}</pre>
    </NodeViewWrapper>
  );
}

export const docNodeViews = {
  mathBlock: ReactNodeViewRenderer(MathBlockNode),
  mathInline: ReactNodeViewRenderer(MathInlineNode, { as: "span" }),
  codeBlock: ReactNodeViewRenderer(CodeBlockNode),
  rawMarkdown: ReactNodeViewRenderer(RawMarkdownNode),
};
