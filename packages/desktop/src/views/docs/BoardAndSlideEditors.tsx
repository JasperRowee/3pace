import type { DocItem, SlidePage } from "@3pace/shared";
import { Button } from "@3pace/ui";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";

export { BoardEditor } from "./BoardEditor.tsx";

const FALLBACK_SLIDES: SlidePage[] = [
  {
    id: "s1",
    title: "3pace 双端协同阶段复盘",
    subtitle: "极简黑白高质感 · 本地优先 P2P 架构",
    bullets: ["桌面端与手机端实时互联", "群聊、表格、轻 IDE 统一单色工作台", "双层权限护栏，零静默 403"],
    notes: "开场强调为什么不照搬云端 IM 权限，而以本机与共享文件为边界。",
  },
];

export function SlideEditor({ doc }: { doc: DocItem }) {
  const { updateDocOptimistic, setDocsSelectionLabel } = useAppState();
  const slides = doc.slides && doc.slides.length > 0 ? doc.slides : FALLBACK_SLIDES;
  const [idx, setIdx] = useState(0);
  const current = slides[idx] ?? slides[0]!;

  useEffect(() => {
    setDocsSelectionLabel(`第 ${idx + 1} 页`);
  }, [idx, setDocsSelectionLabel]);

  const patchSlide = (patch: Partial<SlidePage>) => {
    void updateDocOptimistic(doc.id, {
      slides: slides.map((s, i) => (i === idx ? { ...s, ...patch } : s)),
    });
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
              background: i === idx ? "var(--bg-elevated)" : "var(--bg-subtle)",
              border: i === idx ? "1.5px solid var(--ink-primary)" : "0.5px solid var(--edge-hairline)",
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
            void updateDocOptimistic(doc.id, { slides: [...slides, next] });
            setIdx(slides.length);
          }}
        >
          <Plus size={12} /> 新建页
        </Button>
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
              onChange={(e) => patchSlide({ title: e.target.value })}
              className="w-full border-0 bg-transparent outline-none"
              style={{ fontSize: 26, fontWeight: 700, letterSpacing: "-0.02em", color: "var(--ink-primary)" }}
            />
            <input
              type="text"
              value={current.subtitle ?? ""}
              onChange={(e) => patchSlide({ subtitle: e.target.value })}
              placeholder="添加副标题…"
              className="mt-2 w-full border-0 bg-transparent outline-none"
              style={{ fontSize: 14.5, color: "var(--ink-tertiary)" }}
            />
            <textarea
              rows={5}
              value={current.bullets.join("\n")}
              onChange={(e) => patchSlide({ bullets: e.target.value.split("\n") })}
              className="mt-6 w-full resize-none border-0 bg-transparent outline-none"
              style={{ fontSize: 15, lineHeight: 1.85, color: "var(--ink-secondary)" }}
            />
          </div>
          <div className="flex items-center justify-between pt-3" style={{ borderTop: "0.5px solid var(--edge-hairline)", fontSize: 11, color: "var(--ink-muted)" }}>
            <span>3pace Monochrome Deck</span>
            <span className="tp-tabular">
              {idx + 1} / {slides.length}
            </span>
          </div>
        </div>

        <div className="mx-auto w-full max-w-[740px] rounded-lg p-3" style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: "var(--ink-tertiary)", marginBottom: 4 }}>演讲者备注 (Speaker Notes)</div>
          <textarea
            rows={2}
            value={current.notes ?? ""}
            onChange={(e) => patchSlide({ notes: e.target.value })}
            placeholder="记录本页讲解要点…"
            className="w-full resize-none border-0 bg-transparent outline-none"
            style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}
          />
        </div>
      </div>
    </div>
  );
}
