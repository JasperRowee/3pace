/** Collapsible speaker-notes panel under the canvas. IME-safe: nothing is committed during a composition. */
import { ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { NotesDraft } from "./slideModel.ts";

const COMMIT_MS = 400;

export function NotesPanel({ pageId, notes, open, readOnly, onToggle, onCommit }: { pageId: string; notes: string; open: boolean; readOnly: boolean; onToggle: () => void; onCommit: (pageId: string, value: string) => void }) {
  const [value, setValue] = useState(notes);
  const focused = useRef(false);
  const timer = useRef<number | null>(null);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  const draft = useMemo(() => new NotesDraft(notes, (v) => commitRef.current(pageId, v)), [pageId]); // eslint-disable-line react-hooks/exhaustive-deps

  // a different slide, or the deck changed underneath (undo, AI accept) while the field is not being edited
  useEffect(() => {
    if (!focused.current) setValue(notes);
  }, [notes, pageId]);
  useEffect(
    () => () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
        draft.flush();
      }
    },
    [draft],
  );

  const scheduleCommit = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      draft.flush();
    }, COMMIT_MS);
  };

  return (
    <section aria-label="演讲者备注" className="flex shrink-0 flex-col" style={{ borderTop: "0.5px solid var(--edge-hairline)", background: "var(--bg-panel)", height: open ? 140 : 32 }}>
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex h-8 shrink-0 items-center gap-1.5 border-0 bg-transparent px-3 text-left text-[11px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
        {open ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
        演讲者备注
        {!open && notes ? (
          <span className="min-w-0 flex-1 truncate font-normal" style={{ color: "var(--ink-muted)" }}>
            {notes.split("\n")[0]}
          </span>
        ) : null}
      </button>
      {open ? (
        <textarea
          aria-label="编辑演讲者备注"
          value={value}
          readOnly={readOnly}
          placeholder={readOnly ? "" : "为这一页写演讲者备注…"}
          className="min-h-0 flex-1 resize-none border-0 bg-transparent px-3 pb-2 text-[13px] leading-[1.6] outline-none"
          style={{ color: "var(--ink-primary)" }}
          onFocus={() => (focused.current = true)}
          onBlur={() => {
            focused.current = false;
            if (timer.current !== null) window.clearTimeout(timer.current);
            timer.current = null;
            if (!readOnly && draft.current !== notes) draft.flush();
          }}
          onCompositionStart={() => draft.compositionStart()}
          onCompositionEnd={(e) => {
            draft.compositionEnd(e.currentTarget.value);
            setValue(e.currentTarget.value);
            if (!readOnly) scheduleCommit();
          }}
          onChange={(e) => {
            setValue(e.target.value);
            if (!readOnly && draft.input(e.target.value, (e.nativeEvent as InputEvent).isComposing === true)) scheduleCommit();
          }}
          onKeyDown={(e) => e.stopPropagation()}
        />
      ) : null}
    </section>
  );
}
