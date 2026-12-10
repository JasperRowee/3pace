/**
 * Director side deck: the storyboard as selectable scenes, the code-driven animation preview of the focused scene,
 * and "问 AI" for the picked scenes. The selection travels as an EditorSelectionCapsule (`nodes` anchor = scene ids,
 * head version); the server re-checks the doc ACL, and the AI writes back with media_apply_ops (`upsert_scene`
 * with an `animation`), which lands as a per-entity review like every other AI edit.
 */
import { toLegacyCapsule, type DocItem, type MediaProjectV2 } from "@3pace/shared";
import { cn } from "@3pace/ui";
import { Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { useAppState } from "../../../../state/AppStateContext.tsx";
import { buildMediaCapsule } from "../mediaCapsule.ts";
import { MEDIA_CINEMA_VARS } from "../MediaCutWorkspace.tsx";
import { SceneAnimationPreview } from "./SceneAnimationPreview.tsx";

export const ANIMATION_CONTRACT =
  "动画写在分镜的 animation 字段（纯数据，不执行代码）：{ durationMs, background?: \"#RRGGBB\", layers: [{ id, kind: \"text\"|\"rect\"|\"ellipse\", text?, fill: \"#RRGGBB\", fontSize?, w?, h?, keyframes: [{ atMs, x, y, opacity?, scale?, rotate?, ease?: \"linear\"|\"in\"|\"out\" }] }] }，坐标为画面像素（中心对齐）。";

export function directorPrompt(text: string, label: string): string {
  return `${text || "为这些分镜设计动画与节奏"}（${label}）。请先用 media_read_project 读取工程与 headVersionId，再用 media_apply_ops（带 baseVersionId）的 upsert_scene 提交修改；${ANIMATION_CONTRACT}所有修改会进入审阅，不要直接覆盖。`;
}

export function DirectorDeck({ doc, project, headVersionId }: { doc: DocItem; project: MediaProjectV2; headVersionId: string | null; readOnly: boolean }) {
  const app = useAppState();
  const scenes = project.scenes;
  const [focus, setFocus] = useState<string | null>(scenes[0]?.id ?? null);
  const [picked, setPicked] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    if (!focus || !scenes.some((s) => s.id === focus)) setFocus(scenes[0]?.id ?? null);
    setPicked((cur) => cur.filter((id) => scenes.some((s) => s.id === id)));
  }, [scenes, focus]);
  const scene = scenes.find((s) => s.id === focus) ?? null;
  const { width, height } = project.timeline.settings;
  const previewW = 320;
  const previewH = Math.max(1, Math.round((previewW * height) / Math.max(1, width)));

  const ask = async () => {
    const ids = picked.length ? picked : focus ? [focus] : [];
    if (!ids.length) return setNotice("先在左侧添加分镜，再选择要交给 AI 的分镜");
    const threadId = app.docsAiThreadId || "";
    if (!threadId) return setNotice("请先在 AI 面板选择群聊或 Bot，再发送分镜");
    const cap = buildMediaCapsule({ doc, headVersionId, project, selection: { kind: "scenes", sceneIds: ids } });
    setSending(true);
    try {
      app.setDocsSelectionLabel(cap.label);
      app.setCapsuleDetached(false);
      app.setDocsAiPanelOpen(true);
      await app.sendMessage(threadId, directorPrompt(text.trim(), cap.label), { contextCapsule: toLegacyCapsule(cap) });
      setText("");
      setNotice(`已把 ${cap.label} 交给 AI，修改会以审阅形式回到工程`);
    } finally {
      setSending(false);
    }
  };

  return (
    <aside data-testid="director-deck" aria-label="分镜动画与 AI 导演" className="flex w-[340px] shrink-0 flex-col gap-3 overflow-y-auto border-l-[0.5px] border-[var(--m-line)] bg-[var(--m-panel)] p-3 text-[var(--m-ink-1)]" style={MEDIA_CINEMA_VARS}>
      <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--m-ink-3)]">分镜动画预览</span>
      {scene ? <SceneAnimationPreview scene={scene} width={previewW} height={previewH} /> : <p className="m-0 text-[12px] text-[var(--m-ink-3)]">还没有分镜</p>}
      <ol className="m-0 flex list-none flex-col gap-0.5 p-0" aria-label="分镜">
        {scenes.map((s, i) => (
          <li key={s.id} className={cn("flex h-8 items-center gap-2 rounded-[10px] px-2", s.id === focus ? "bg-[var(--m-raise)]" : "hover:bg-[var(--m-raise)]")}>
            <input
              data-testid={`scene-pick-${s.id}`}
              type="checkbox"
              aria-label={`选择分镜 ${i + 1}`}
              checked={picked.includes(s.id)}
              onChange={() => setPicked((cur) => (cur.includes(s.id) ? cur.filter((x) => x !== s.id) : [...cur, s.id]))}
              className="accent-[var(--m-ink-1)]"
            />
            <button type="button" data-testid={`scene-row-${s.id}`} onClick={() => setFocus(s.id)} className="flex min-w-0 flex-1 items-center gap-2 text-left text-[12px]">
              <span className="tp-tabular w-5 shrink-0 text-[var(--m-ink-3)]">{String(i + 1).padStart(2, "0")}</span>
              <span className="truncate">{s.title || s.id}</span>
              <span className="tp-tabular ml-auto shrink-0 text-[10.5px] text-[var(--m-ink-3)]">{s.animation ? "动画 · " : ""}{Number(s.durationSec) || 0}s</span>
            </button>
          </li>
        ))}
      </ol>
      <div className="flex flex-col gap-1.5 rounded-[12px] border-[0.5px] border-[var(--m-line-strong)] p-2">
        <textarea
          data-testid="director-ask-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void ask();
            }
          }}
          rows={3}
          aria-label="给 AI 导演的要求"
          placeholder="例如：开场标题从左侧飞入并淡入，结尾加一条字幕条"
          className="w-full resize-none bg-transparent text-[12px] text-[var(--m-ink-1)] outline-none placeholder:text-[var(--m-ink-3)]"
        />
        <div className="flex items-center justify-between">
          <span className="text-[10.5px] text-[var(--m-ink-3)]">{picked.length ? `已选 ${picked.length} 个分镜` : "未勾选时发送当前分镜"} · ⌘↩</span>
          <button type="button" data-testid="director-ask" disabled={sending} onClick={() => void ask()} className="tp-press inline-flex h-7 items-center gap-1 rounded-full bg-[var(--m-ink-1)] px-3 text-[12px] font-medium text-[var(--m-bg)] disabled:opacity-40">
            <Sparkles size={12} /> 问 AI
          </button>
        </div>
      </div>
      {notice ? <p role="status" className="m-0 text-[11px] leading-snug text-[var(--m-ink-2)]">{notice}</p> : null}
    </aside>
  );
}
