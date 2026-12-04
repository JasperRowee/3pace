import type { DocItem, SlidePage } from "@3pace/shared";
import { Button } from "@3pace/ui";
import { Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";

export { BoardEditor } from "./BoardEditor.tsx";

const FALLBACK_SLIDES: SlidePage[] = [
  {
    id: "s1",
    title: "未命名幻灯片",
    subtitle: "点击编辑副标题",
    bullets: ["要点一", "要点二"],
    notes: "",
  },
];

export function SlideEditor({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const { updateDocOptimistic, setDocsSelectionLabel } = useAppState();
  const initialSlides = doc.slides && doc.slides.length > 0 ? doc.slides : FALLBACK_SLIDES;
  const [slides, setSlides] = useState<SlidePage[]>(initialSlides);
  const [idx, setIdx] = useState(0);
  const slidesRef = useRef<SlidePage[]>(slides);
  slidesRef.current = slides;
  const docIdRef = useRef(doc.id);
  const prevReadOnlyRef = useRef(readOnly);
  const saveTimerRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);

  const flushSave = useCallback(
    (targetDocId: string, payload: SlidePage[]) => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      dirtyRef.current = false;
      void updateDocOptimistic(targetDocId, { slides: payload });
    },
    [updateDocOptimistic],
  );

  // Reset idx to 0 whenever doc.id changes, and sync incoming slides cleanly
  useEffect(() => {
    const incoming = doc.slides && doc.slides.length > 0 ? doc.slides : FALLBACK_SLIDES;
    if (docIdRef.current !== doc.id) {
      if (dirtyRef.current && !prevReadOnlyRef.current) {
        flushSave(docIdRef.current, slidesRef.current);
      } else if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        dirtyRef.current = false;
      }
      docIdRef.current = doc.id;
      prevReadOnlyRef.current = readOnly;
      setSlides(incoming);
      setIdx(0);
      return;
    }
    if (readOnly && !prevReadOnlyRef.current && dirtyRef.current) {
      flushSave(docIdRef.current, slidesRef.current);
    }
    prevReadOnlyRef.current = readOnly;
    if (!dirtyRef.current && saveTimerRef.current === null) {
      setSlides(incoming);
      setIdx((prev) => (prev >= incoming.length ? 0 : prev));
    }
  }, [doc.id, doc.slides, flushSave, readOnly]);

  useEffect(() => {
    return () => {
      if (dirtyRef.current && !prevReadOnlyRef.current) {
        flushSave(docIdRef.current, slidesRef.current);
      } else if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [flushSave]);

  const safeIdx = Math.min(idx, Math.max(0, slides.length - 1));
  const current = slides[safeIdx] ?? slides[0]!;

  useEffect(() => {
    setDocsSelectionLabel(`第 ${safeIdx + 1} 页`);
  }, [safeIdx, setDocsSelectionLabel]);

  const patchSlide = (patch: Partial<SlidePage>) => {
    if (readOnly) return;
    const nextSlides = slidesRef.current.map((s, i) => (i === safeIdx ? { ...s, ...patch } : s));
    setSlides(nextSlides);
    slidesRef.current = nextSlides;
    dirtyRef.current = true;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    const targetDocId = doc.id;
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      dirtyRef.current = false;
      void updateDocOptimistic(targetDocId, { slides: slidesRef.current });
    }, 250);
  };

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <div
        className="flex w-[168px] shrink-0 flex-col gap-2 overflow-y-auto p-2.5"
        style={{ background: "var(--bg-panel)", borderRight: "0.5px solid var(--edge-hairline)" }}
      >
        {slides.map((sl, i) => (
          <button
            key={sl.id}
            type="button"
            onClick={() => setIdx(i)}
            className="rounded-lg p-2.5 text-left"
            style={{
              background: i === safeIdx ? "var(--bg-elevated)" : "var(--bg-subtle)",
              border: i === safeIdx ? "1.5px solid var(--ink-primary)" : "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="tp-tabular" style={{ fontSize: 10, color: "var(--ink-muted)" }}>
              0{i + 1}
            </div>
            <div className="mt-1 line-clamp-2" style={{ fontSize: 11.5, fontWeight: 600 }}>
              {sl.title}
            </div>
          </button>
        ))}
        {!readOnly ? (
          <Button
            size="xs"
            variant="secondary"
            onClick={() => {
              const next: SlidePage = {
                id: `sl-${Date.now()}`,
                title: `新幻灯片 ${slides.length + 1}`,
                subtitle: "点击编辑副标题",
                bullets: ["核心结论一", "核心结论二"],
                notes: "",
              };
              const updated = [...slidesRef.current, next];
              setSlides(updated);
              slidesRef.current = updated;
              flushSave(doc.id, updated);
              setIdx(updated.length - 1);
            }}
          >
            <Plus size={12} /> 新建页
          </Button>
        ) : null}
      </div>

      <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-6" style={{ background: "var(--bg-subtle)" }}>
        <div
          className="mx-auto flex w-full max-w-[740px] flex-col justify-between rounded-xl p-10"
          style={{
            aspectRatio: "16 / 9",
            background: "var(--bg-canvas)",
            border: "0.5px solid var(--edge-strong)",
            boxShadow: "var(--shadow-popover)",
          }}
        >
          <div>
            <input
              type="text"
              value={current.title}
              readOnly={readOnly}
              onChange={(e) => patchSlide({ title: e.target.value })}
              className="w-full border-0 bg-transparent outline-none"
              style={{ fontSize: 26, fontWeight: 700, letterSpacing: "-0.02em", color: "var(--ink-primary)" }}
            />
            <input
              type="text"
              value={current.subtitle ?? ""}
              readOnly={readOnly}
              onChange={(e) => patchSlide({ subtitle: e.target.value })}
              placeholder={readOnly ? "" : "添加副标题…"}
              className="mt-2 w-full border-0 bg-transparent outline-none"
              style={{ fontSize: 14.5, color: "var(--ink-tertiary)" }}
            />
            <textarea
              rows={5}
              value={current.bullets.join("\n")}
              readOnly={readOnly}
              onChange={(e) => patchSlide({ bullets: e.target.value.split("\n") })}
              className="mt-6 w-full resize-none border-0 bg-transparent outline-none"
              style={{ fontSize: 15, lineHeight: 1.85, color: "var(--ink-secondary)" }}
            />
          </div>
          <div className="flex items-center justify-between pt-3" style={{ borderTop: "0.5px solid var(--edge-hairline)", fontSize: 11, color: "var(--ink-muted)" }}>
            <span>{readOnly ? "3pace Monochrome Deck · 只读" : "3pace Monochrome Deck"}</span>
            <span className="tp-tabular">
              {safeIdx + 1} / {slides.length}
            </span>
          </div>
        </div>

        <div className="mx-auto w-full max-w-[740px] rounded-lg p-3" style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: "var(--ink-tertiary)", marginBottom: 4 }}>演讲者备注 (Speaker Notes)</div>
          <textarea
            rows={2}
            value={current.notes ?? ""}
            readOnly={readOnly}
            onChange={(e) => patchSlide({ notes: e.target.value })}
            placeholder={readOnly ? "无备注" : "记录本页讲解要点…"}
            className="w-full resize-none border-0 bg-transparent outline-none"
            style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}
          />
        </div>
      </div>
    </div>
  );
}
