/** ⌘F find & replace over the rich document (decorations, no text re-parse). */
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { ChevronDown, ChevronUp, Replace, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { findKey, type FindState } from "./plugins";

export function FindBar({ editor, readOnly, onClose }: { editor: Editor; readOnly: boolean; onClose: () => void }) {
  const [find, setFind] = useState<FindState>({ query: "", caseSensitive: false, active: 0 });
  const [replacement, setReplacement] = useState("");
  const [count, setCount] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    return () => {
      if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(findKey, { query: "", caseSensitive: false, active: 0 }).setMeta("addToHistory", false));
    };
  }, [editor]);

  const push = (next: FindState) => {
    setFind(next);
    editor.view.dispatch(editor.state.tr.setMeta(findKey, next).setMeta("addToHistory", false));
    setCount(findKey.getState(editor.state)?.matches.length ?? 0);
  };

  const go = (delta: number) => {
    const matches = findKey.getState(editor.state)?.matches ?? [];
    if (matches.length === 0) return;
    const active = (find.active + delta + matches.length) % matches.length;
    push({ ...find, active });
    const m = matches[active]!;
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, m.from, m.to)).scrollIntoView());
  };

  const replaceCurrent = () => {
    const matches = findKey.getState(editor.state)?.matches ?? [];
    const m = matches[Math.min(find.active, matches.length - 1)];
    if (!m || readOnly) return;
    editor.chain().insertContentAt({ from: m.from, to: m.to }, replacement).run();
    setCount(findKey.getState(editor.state)?.matches.length ?? 0);
  };

  const replaceAll = () => {
    const matches = findKey.getState(editor.state)?.matches ?? [];
    if (matches.length === 0 || readOnly) return;
    const tr = editor.state.tr;
    for (const m of [...matches].reverse()) {
      if (replacement) tr.insertText(replacement, m.from, m.to);
      else tr.delete(m.from, m.to);
    }
    editor.view.dispatch(tr);
    setCount(findKey.getState(editor.state)?.matches.length ?? 0);
  };

  return (
    <div className="tp-doc-findbar" role="search" aria-label="查找替换">
      <label className="tp-doc-find-field">
        <Search size={12.5} />
        <input
          ref={inputRef}
          aria-label="查找内容"
          placeholder="查找…"
          value={find.query}
          onChange={(e) => push({ ...find, query: e.target.value, active: 0 })}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              go(e.shiftKey ? -1 : 1);
            } else if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            }
          }}
        />
        <span className="tp-tabular tp-doc-find-count">{find.query ? `${count ? find.active + 1 : 0}/${count}` : ""}</span>
      </label>
      <button
        type="button"
        className="tp-doc-tool"
        aria-pressed={find.caseSensitive}
        aria-label="区分大小写"
        onClick={() => push({ ...find, caseSensitive: !find.caseSensitive, active: 0 })}
      >
        Aa
      </button>
      <button type="button" className="tp-doc-tool" aria-label="上一个" disabled={!count} onClick={() => go(-1)}>
        <ChevronUp size={14} />
      </button>
      <button type="button" className="tp-doc-tool" aria-label="下一个" disabled={!count} onClick={() => go(1)}>
        <ChevronDown size={14} />
      </button>
      {!readOnly ? (
        <>
          <label className="tp-doc-find-field">
            <Replace size={12.5} />
            <input aria-label="替换为" placeholder="替换为…" value={replacement} onChange={(e) => setReplacement(e.target.value)} />
          </label>
          <button type="button" className="tp-doc-text-btn" disabled={!count} onClick={replaceCurrent}>
            替换
          </button>
          <button type="button" className="tp-doc-text-btn" disabled={!count} onClick={replaceAll}>
            全部替换
          </button>
        </>
      ) : null}
      <span className="flex-1" />
      <button type="button" className="tp-doc-tool" aria-label="关闭查找" onClick={onClose}>
        <X size={14} />
      </button>
    </div>
  );
}
