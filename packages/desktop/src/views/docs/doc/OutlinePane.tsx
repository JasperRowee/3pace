/** Collapsible left outline: headings of the live document (coalesced per animation frame), click to jump. */
import type { Editor } from "@tiptap/core";
import { useEffect, useState } from "react";

export interface OutlineItem {
  level: number;
  text: string;
  pos: number;
}

export function readOutline(editor: Editor): OutlineItem[] {
  const out: OutlineItem[] = [];
  editor.state.doc.forEach((node, pos) => {
    if (node.type.name === "heading") out.push({ level: Number(node.attrs.level) || 1, text: node.textContent, pos });
  });
  return out;
}

export function OutlinePane({ editor }: { editor: Editor }) {
  const [items, setItems] = useState<OutlineItem[]>(() => readOutline(editor));
  useEffect(() => {
    let frame = 0;
    const update = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (!transaction.docChanged || frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        setItems(readOutline(editor));
      });
    };
    editor.on("transaction", update);
    return () => {
      editor.off("transaction", update);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [editor]);

  const minLevel = items.reduce((m, h) => Math.min(m, h.level), 6);
  return (
    <nav aria-label="文档大纲" className="tp-doc-outline">
      <div className="tp-doc-outline-title">大纲</div>
      {items.length === 0 ? (
        <p className="tp-doc-outline-empty">添加标题后，这里会生成可跳转的大纲。</p>
      ) : (
        items.map((h) => (
          <button
            key={h.pos}
            type="button"
            className="tp-doc-outline-item"
            data-level={h.level}
            style={{ paddingLeft: 8 + (h.level - minLevel) * 12 }}
            onClick={() => {
              editor.chain().focus().setTextSelection(h.pos + 1).scrollIntoView().run();
              try {
                const dom = editor.view.nodeDOM(h.pos);
                if (dom instanceof HTMLElement) dom.scrollIntoView?.({ block: "start", behavior: "smooth" });
              } catch {
                // detached view
              }
            }}
          >
            {h.text || "（空标题）"}
          </button>
        ))
      )}
    </nav>
  );
}
