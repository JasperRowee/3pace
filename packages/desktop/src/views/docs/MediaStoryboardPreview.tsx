import type { DocItem } from "@3pace/shared";
import { Button } from "@3pace/ui";
import { Clapperboard, Film, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";
import {
  parseMediaStoryboard,
  type MediaStoryboardData,
  type MediaStoryboardScene,
} from "./docTemplates.ts";

export function MediaStoryboardPreview({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const { updateDocOptimistic, setDocsSelectionLabel } = useAppState();
  const [board, setBoard] = useState<MediaStoryboardData>(() => parseMediaStoryboard(doc.content, doc.title));
  const docIdRef = useRef(doc.id);
  const lastCommittedRef = useRef(doc.content);
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setDocsSelectionLabel("媒体分镜脚本");
  }, [setDocsSelectionLabel]);

  useEffect(() => {
    if (docIdRef.current !== doc.id) {
      docIdRef.current = doc.id;
      lastCommittedRef.current = doc.content;
      setBoard(parseMediaStoryboard(doc.content, doc.title));
      return;
    }
    if (doc.content !== lastCommittedRef.current && saveTimerRef.current === null) {
      lastCommittedRef.current = doc.content;
      setBoard(parseMediaStoryboard(doc.content, doc.title));
    }
  }, [doc.id, doc.content, doc.title]);

  const commitBoard = useCallback(
    (updater: (prev: MediaStoryboardData) => MediaStoryboardData) => {
      if (readOnly) return;
      setBoard((prev) => {
        const next = updater(prev);
        const serialized = JSON.stringify(next, null, 2);
        lastCommittedRef.current = serialized;
        if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
        const targetDocId = doc.id;
        saveTimerRef.current = window.setTimeout(() => {
          saveTimerRef.current = null;
          void updateDocOptimistic(targetDocId, { content: serialized });
        }, 240);
        return next;
      });
    },
    [doc.id, readOnly, updateDocOptimistic],
  );

  const totalSec = board.scenes.reduce((acc, s) => acc + (Number(s.durationSec) || 0), 0);

  const handleAddScene = () => {
    const nextScene: MediaStoryboardScene = {
      id: `scene-${Date.now()}`,
      title: `分镜 ${board.scenes.length + 1}`,
      durationSec: 4,
      shotType: "Medium Shot",
      visualPrompt: "",
      narration: "",
      assetUrl: null,
    };
    commitBoard((prev) => ({ ...prev, scenes: [...prev.scenes, nextScene] }));
  };

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-5 py-2.5"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center gap-2.5">
          <Clapperboard size={15} style={{ color: "var(--ink-secondary)" }} />
          <span style={{ fontSize: 13, fontWeight: 600, color: "var(--ink-primary)" }}>
            媒体导演分镜台
          </span>
          <span
            className="tp-tabular rounded-full px-2 py-0.5 text-[11px]"
            style={{ background: "var(--bg-subtle)", color: "var(--ink-secondary)" }}
          >
            {board.aspectRatio} · {board.fps} fps · {board.scenes.length} 镜头 / {totalSec}s
          </span>
        </div>
        <div className="flex items-center gap-2">
          <select
            disabled={readOnly}
            value={board.aspectRatio}
            onChange={(e) =>
              commitBoard((p) => ({ ...p, aspectRatio: e.target.value as MediaStoryboardData["aspectRatio"] }))
            }
            className="tp-input h-7 px-2 text-[12px]"
          >
            <option value="16:9">16:9 横屏</option>
            <option value="9:16">9:16 竖屏</option>
            <option value="1:1">1:1 方形</option>
            <option value="2.39:1">2.39:1 电影宽银幕</option>
          </select>
          {!readOnly ? (
            <Button size="sm" variant="primary" onClick={handleAddScene}>
              <Plus size={13} /> 添加分镜
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto flex w-full max-w-[960px] flex-col gap-3">
          {board.scenes.map((scene, idx) => (
            <div
              key={scene.id}
              className="flex flex-col gap-3 rounded-[14px] p-4 sm:flex-row"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div
                className="flex h-[108px] w-full shrink-0 flex-col items-center justify-center gap-1 rounded-[10px] sm:w-[192px]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-muted)",
                }}
              >
                <Film size={20} strokeWidth={1.5} />
                <span className="tp-tabular text-[11px]">
                  Shot {String(idx + 1).padStart(2, "0")} · {scene.durationSec}s
                </span>
              </div>

              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <input
                    type="text"
                    disabled={readOnly}
                    value={scene.title}
                    onChange={(e) =>
                      commitBoard((p) => ({
                        ...p,
                        scenes: p.scenes.map((s) => (s.id === scene.id ? { ...s, title: e.target.value } : s)),
                      }))
                    }
                    className="tp-input h-7 flex-1 px-2 text-[13px] font-medium"
                  />
                  <input
                    type="number"
                    min={1}
                    max={120}
                    disabled={readOnly}
                    value={scene.durationSec}
                    onChange={(e) =>
                      commitBoard((p) => ({
                        ...p,
                        scenes: p.scenes.map((s) =>
                          s.id === scene.id ? { ...s, durationSec: Math.max(1, Number(e.target.value) || 1) } : s,
                        ),
                      }))
                    }
                    className="tp-input tp-tabular h-7 w-16 px-2 text-right text-[12px]"
                    title="时长（秒）"
                  />
                  <span className="text-[11px]" style={{ color: "var(--ink-muted)" }}>秒</span>
                  {!readOnly && board.scenes.length > 1 ? (
                    <button
                      type="button"
                      title="删除分镜"
                      onClick={() =>
                        commitBoard((p) => ({ ...p, scenes: p.scenes.filter((s) => s.id !== scene.id) }))
                      }
                      className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] hover:bg-[var(--bg-subtle)] cursor-pointer border-0 bg-transparent"
                      style={{ color: "var(--ink-tertiary)" }}
                    >
                      <Trash2 size={13} />
                    </button>
                  ) : null}
                </div>

                <textarea
                  rows={2}
                  disabled={readOnly}
                  value={scene.visualPrompt}
                  onChange={(e) =>
                    commitBoard((p) => ({
                      ...p,
                      scenes: p.scenes.map((s) => (s.id === scene.id ? { ...s, visualPrompt: e.target.value } : s)),
                    }))
                  }
                  placeholder="画面 Prompt / 镜头运镜描述…"
                  className="tp-input w-full resize-none px-2.5 py-1.5 text-[12px]"
                />
                <input
                  type="text"
                  disabled={readOnly}
                  value={scene.narration}
                  onChange={(e) =>
                    commitBoard((p) => ({
                      ...p,
                      scenes: p.scenes.map((s) => (s.id === scene.id ? { ...s, narration: e.target.value } : s)),
                    }))
                  }
                  placeholder="旁白 / 字幕文案…"
                  className="tp-input h-7 w-full px-2.5 text-[12px]"
                />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
