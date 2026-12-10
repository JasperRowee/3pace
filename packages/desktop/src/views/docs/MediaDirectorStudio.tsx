import { checkMediaContentIntegrity, mergeStoryboardIntoMediaContent, MEDIA_LIMITS, type DocItem } from "@3pace/shared";
import { useEditorShellHistory, EditorShellToolbar } from "./shell/editorShellBridge.tsx";
import { Button, cn } from "@3pace/ui";
import {
  ArrowDown,
  ArrowUp,
  Clapperboard,
  Cpu,
  Download,
  Film,
  ImageOff,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
  Users,
  Video,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";
import {
  parseMediaStoryboard,
  type MediaCharacter,
  type MediaRenderedVideo,
  type MediaStoryboardData,
  type MediaStoryboardScene,
} from "./docTemplates.ts";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

interface MediaCapabilitiesResponse {
  ok?: boolean;
  ffmpegAvailable?: boolean;
  ffmpegPath?: string | null;
  hardwareEncoder?: string | null;
  softwareEncoder?: string | null;
  providers?: unknown;
}

interface GenerateFrameResponse {
  ok?: boolean;
  imageDataUrl?: string;
  dataUrl?: string;
  imageUrl?: string;
  provider?: string;
  error?: string;
}

interface RenderVideoResponse {
  ok?: boolean;
  filename?: string;
  url?: string;
  bytes?: number;
  durationSec?: number;
  encoder?: string;
  sceneCount?: number;
  error?: string;
}

/**
 * The storyboard is the director view of a v2 media project: saving merges the board into the current content
 * (timeline, assets, transcripts and cuts are kept; director renders land on the "导演出片" track).
 */
function boardContent(currentContent: string, board: MediaStoryboardData): string {
  return mergeStoryboardIntoMediaContent(currentContent, board as unknown as Record<string, unknown>);
}

const THEME_SWATCHES = ["#0F172A", "#1E3A8A", "#312E81", "#134E4A", "#4C1D95", "#7C2D12", "#3F1D2B", "#27272A"];
// Character identity swatches (like Bot avatar colors) — no product blue.
const CHAR_SWATCHES = ["#4F46E5", "#7C3AED", "#059669", "#D97706", "#E11D48", "#0891B2"];

const SHOT_TYPE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "Close-Up", label: "特写" },
  { value: "Medium Shot", label: "中景" },
  { value: "Wide Shot", label: "全景" },
  { value: "Aerial Shot", label: "航拍" },
];

const STYLE_PRESET_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "cinematic", label: "电影感" },
  { value: "anime", label: "动漫" },
  { value: "minimal", label: "极简" },
  { value: "cyberpunk", label: "赛博朋克" },
  { value: "documentary", label: "纪录片" },
];

const FPS_OPTIONS = [24, 30] as const;

function resolveMediaUrl(rawUrl: string): string {
  if (!rawUrl) return "";
  if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://") || rawUrl.startsWith("data:")) {
    return rawUrl;
  }
  return `${API_ORIGIN}${rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`}`;
}

function formatTimecode(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const whole = Math.floor(rem);
  const tenths = Math.floor((rem - whole) * 10);
  return `${String(mins).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${tenths}`;
}

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "—";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function getAspectDimensions(aspectRatio: MediaStoryboardData["aspectRatio"]): { width: number; height: number; cssRatio: string } {
  if (aspectRatio === "9:16") return { width: 720, height: 1280, cssRatio: "9 / 16" };
  if (aspectRatio === "1:1") return { width: 1080, height: 1080, cssRatio: "1 / 1" };
  if (aspectRatio === "2.39:1") return { width: 1280, height: 536, cssRatio: "2.39 / 1" };
  return { width: 1280, height: 720, cssRatio: "16 / 9" };
}

export function MediaDirectorStudio({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const { updateDocOptimistic, setDocsSelectionLabel } = useAppState();
  const [board, setBoard] = useState<MediaStoryboardData>(() => parseMediaStoryboard(doc.content, doc.title));
  const [caps, setCaps] = useState<MediaCapabilitiesResponse | null>(null);
  const [capsLoading, setCapsLoading] = useState(true);

  // Timeline playback state
  const [selectedSceneId, setSelectedSceneId] = useState<string>(() => board.scenes[0]?.id ?? "");
  const [playheadSec, setPlayheadSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  // Character editor state
  const [charFormOpen, setCharFormOpen] = useState(false);
  const [editingCharId, setEditingCharId] = useState<string | null>(null);
  const [charName, setCharName] = useState("");
  const [charTraits, setCharTraits] = useState("");
  const [charColor, setCharColor] = useState(CHAR_SWATCHES[0]!);
  const [activeCharName, setActiveCharName] = useState<string | undefined>(undefined);

  // Async frame gen / video render states
  const [generatingSceneIds, setGeneratingSceneIds] = useState<Record<string, boolean>>({});
  const [sceneProviders, setSceneProviders] = useState<Record<string, string>>({});
  const [renderingVideo, setRenderingVideo] = useState(false);
  const [studioNotice, setStudioNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [showVideoCard, setShowVideoCard] = useState(true);
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving">("saved");
  const [durationDrafts, setDurationDrafts] = useState<Record<string, string>>({});
  const [historyState, setHistoryState] = useState<{
    past: MediaStoryboardData[];
    future: MediaStoryboardData[];
  }>({ past: [], future: [] });

  const containerRef = useRef<HTMLDivElement | null>(null);
  const docIdRef = useRef(doc.id);
  const lastCommittedRef = useRef(doc.content);
  const boardRef = useRef(board);
  boardRef.current = board;
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setDocsSelectionLabel("媒体导演工作室");
  }, [setDocsSelectionLabel]);

  // Fetch FFmpeg & media capabilities on mount
  useEffect(() => {
    let active = true;
    setCapsLoading(true);
    fetch(`${API_ORIGIN}/api/media/capabilities`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: MediaCapabilitiesResponse | null) => {
        if (active) setCaps(data);
      })
      .catch(() => {
        if (active) setCaps(null);
      })
      .finally(() => {
        if (active) setCapsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Sync doc switch or external update
  useEffect(() => {
    if (docIdRef.current !== doc.id) {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        if (!readOnly) {
          void updateDocOptimistic(docIdRef.current, { content: boardContent(lastCommittedRef.current, boardRef.current) });
        }
      }
      docIdRef.current = doc.id;
      lastCommittedRef.current = doc.content;
      const next = parseMediaStoryboard(doc.content, doc.title);
      setBoard(next);
      setSelectedSceneId(next.scenes[0]?.id ?? "");
      setPlayheadSec(0);
      setIsPlaying(false);
      setStudioNotice(null);
      setDurationDrafts({});
      setHistoryState({ past: [], future: [] });
      setSaveStatus("saved");
      return;
    }
    if (doc.content !== lastCommittedRef.current && saveTimerRef.current === null) {
      lastCommittedRef.current = doc.content;
      const next = parseMediaStoryboard(doc.content, doc.title);
      setBoard(next);
    }
  }, [doc.id, doc.content, doc.title, readOnly, updateDocOptimistic]);

  // Flush save on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        if (!readOnly) {
          void updateDocOptimistic(docIdRef.current, { content: boardContent(lastCommittedRef.current, boardRef.current) });
        }
      }
    };
  }, [readOnly, updateDocOptimistic]);

  /**
   * Applies a storyboard change. The merged project content is checked with the SAME validation every server save
   * entry runs BEFORE anything is committed: a change the server would refuse (e.g. a director render that pushes the
   * director track past the 12 h cap) leaves the board, history and saved content untouched, sends no PATCH, and
   * tells the user why. Returns whether the change was committed.
   */
  const commitBoard = useCallback(
    (updater: (prev: MediaStoryboardData) => MediaStoryboardData, immediate = false, recordHistory = true): boolean => {
      if (readOnly) return false;
      const prev = boardRef.current;
      const next = updater(prev);
      const serialized = boardContent(lastCommittedRef.current, next);
      const check = checkMediaContentIntegrity(serialized);
      if (!check.ok) {
        const hours = MEDIA_LIMITS.durationMaxMs / 3_600_000;
        setStudioNotice({
          tone: "err",
          text:
            check.code === "LIMIT"
              ? `未保存：工程时长上限为 ${hours} 小时，本次改动会超出上限（${check.reason}），已保留原工程`
              : `未保存：改动不符合媒体工程格式（${check.reason}），已保留原工程`,
        });
        return false;
      }
      if (recordHistory) {
        setHistoryState((h) => ({
          past: [...h.past.slice(-39), prev],
          future: [],
        }));
      }
      boardRef.current = next;
      lastCommittedRef.current = serialized;
      setBoard(next);
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      const targetDocId = doc.id;
      if (immediate) {
        saveTimerRef.current = null;
        void updateDocOptimistic(targetDocId, { content: serialized });
        setSaveStatus("saved");
      } else {
        setSaveStatus("saving");
        saveTimerRef.current = window.setTimeout(() => {
          saveTimerRef.current = null;
          void updateDocOptimistic(targetDocId, { content: serialized });
          setSaveStatus("saved");
        }, 240);
      }
      return true;
    },
    [doc.id, readOnly, updateDocOptimistic],
  );

  const handleUndo = useCallback(() => {
    if (readOnly) return;
    setHistoryState((h) => {
      if (h.past.length === 0) return h;
      const prev = h.past[h.past.length - 1]!;
      const cur = boardRef.current;
      commitBoard(() => prev, false, false);
      setDurationDrafts({});
      return { past: h.past.slice(0, -1), future: [cur, ...h.future.slice(0, 39)] };
    });
  }, [readOnly, commitBoard]);

  const handleRedo = useCallback(() => {
    if (readOnly) return;
    setHistoryState((h) => {
      if (h.future.length === 0) return h;
      const next = h.future[0]!;
      const cur = boardRef.current;
      commitBoard(() => next, false, false);
      setDurationDrafts({});
      return { past: [...h.past.slice(-39), cur], future: h.future.slice(1) };
    });
  }, [readOnly, commitBoard]);
  useEditorShellHistory({
    canUndo: !readOnly && historyState.past.length > 0,
    canRedo: !readOnly && historyState.future.length > 0,
    onUndo: handleUndo,
    onRedo: handleRedo,
    saving: saveStatus === "saving",
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // EditorShell may have already applied this ⌘Z (listener order flips after remount)
      if (readOnly || e.defaultPrevented) return;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.key.toLowerCase() !== "z") return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (containerRef.current && target && !containerRef.current.contains(target) && target !== document.body) {
        return;
      }
      e.preventDefault();
      if (e.shiftKey) handleRedo();
      else handleUndo();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [readOnly, handleUndo, handleRedo]);

  // Build cumulative scene timeline windows
  const sceneTimeline = useMemo(() => {
    let cursor = 0;
    return board.scenes.map((scene, index) => {
      const dur = Math.max(0.5, Number(scene.durationSec) || 4);
      const start = cursor;
      const end = cursor + dur;
      cursor = end;
      return { scene, index, start, end, duration: dur };
    });
  }, [board.scenes]);

  const totalDurationSec = useMemo(
    () => Math.max(0.5, sceneTimeline.reduce((acc, item) => acc + item.duration, 0)),
    [sceneTimeline],
  );

  // Clamp playhead when total duration shrinks
  useEffect(() => {
    setPlayheadSec((prev) => Math.min(prev, totalDurationSec));
  }, [totalDurationSec]);

  // Real-time requestAnimationFrame playback loop
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    let lastTs = performance.now();
    const tick = (now: number) => {
      const dt = (now - lastTs) / 1000;
      lastTs = now;
      setPlayheadSec((prev) => {
        const next = prev + dt;
        if (next >= totalDurationSec) {
          setIsPlaying(false);
          return 0;
        }
        return next;
      });
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, totalDurationSec]);

  const activeTimelineItem = useMemo(() => {
    return (
      sceneTimeline.find((item) => playheadSec >= item.start && playheadSec < item.end) ??
      sceneTimeline[sceneTimeline.length - 1] ??
      null
    );
  }, [sceneTimeline, playheadSec]);

  // Smooth fade opacity near scene boundaries (0.28s fade in/out)
  const stageOpacity = useMemo(() => {
    if (!activeTimelineItem) return 1;
    const localTime = playheadSec - activeTimelineItem.start;
    const remain = activeTimelineItem.duration - localTime;
    const fadeWindow = Math.min(0.28, activeTimelineItem.duration / 4);
    if (localTime < fadeWindow) return Math.max(0.15, localTime / fadeWindow);
    if (remain < fadeWindow) return Math.max(0.15, remain / fadeWindow);
    return 1;
  }, [activeTimelineItem, playheadSec]);

  const stageProgressRatio = useMemo(() => {
    if (!activeTimelineItem) return 0;
    return Math.min(1, Math.max(0, (playheadSec - activeTimelineItem.start) / activeTimelineItem.duration));
  }, [activeTimelineItem, playheadSec]);

  const focusScene = (sceneId: string) => {
    setSelectedSceneId(sceneId);
    const entry = sceneTimeline.find((t) => t.scene.id === sceneId);
    if (entry) {
      setPlayheadSec(entry.start + 0.01);
    }
  };

  // Character CRUD & prompt insertion
  const characters = board.characters ?? [];

  const handleOpenNewChar = () => {
    setEditingCharId(null);
    setCharName("");
    setCharTraits("");
    setCharColor(CHAR_SWATCHES[characters.length % CHAR_SWATCHES.length]!);
    setCharFormOpen(true);
  };

  const handleOpenEditChar = (ch: MediaCharacter) => {
    setEditingCharId(ch.id);
    setCharName(ch.name);
    setCharTraits(ch.traits);
    setCharColor(ch.color);
    setCharFormOpen(true);
  };

  const handleSaveCharacter = () => {
    const trimmedName = charName.trim();
    if (!trimmedName || readOnly) return;
    commitBoard((prev) => {
      const list = prev.characters ?? [];
      if (editingCharId) {
        return {
          ...prev,
          characters: list.map((c) =>
            c.id === editingCharId ? { ...c, name: trimmedName, traits: charTraits.trim(), color: charColor } : c,
          ),
        };
      }
      return {
        ...prev,
        characters: [
          ...list,
          { id: `char-${Date.now()}`, name: trimmedName, traits: charTraits.trim(), color: charColor },
        ],
      };
    }, true);
    setCharFormOpen(false);
    setEditingCharId(null);
  };

  const handleDeleteCharacter = (charId: string) => {
    if (readOnly) return;
    commitBoard((prev) => ({
      ...prev,
      characters: (prev.characters ?? []).filter((c) => c.id !== charId),
    }), true);
  };

  const handleInsertCharacterIntoScene = (ch: MediaCharacter) => {
    if (readOnly) return;
    const targetId = selectedSceneId || activeTimelineItem?.scene.id || board.scenes[0]?.id;
    if (!targetId) return;
    setActiveCharName(ch.name);
    const snippet = ch.traits ? `[${ch.name}: ${ch.traits}]` : `[${ch.name}]`;
    commitBoard((prev) => ({
      ...prev,
      scenes: prev.scenes.map((sc) => {
        if (sc.id !== targetId) return sc;
        const base = sc.visualPrompt.trim();
        if (base.includes(snippet)) return sc;
        return { ...sc, visualPrompt: base ? `${base}, ${snippet}` : snippet };
      }),
    }));
    setStudioNotice({ tone: "ok", text: `已将角色「${ch.name}」标签注入当前镜头 Prompt` });
    window.setTimeout(() => setStudioNotice(null), 2000);
  };

  // Scene CRUD
  const handleAddScene = () => {
    if (readOnly) return;
    const idx = board.scenes.length;
    const nextScene: MediaStoryboardScene = {
      id: `scene-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      title: `分镜 ${idx + 1}`,
      durationSec: 4,
      shotType: "Medium Shot",
      visualPrompt: "",
      narration: "",
      assetUrl: null,
      themeColor: THEME_SWATCHES[idx % THEME_SWATCHES.length]!,
    };
    commitBoard((prev) => ({ ...prev, scenes: [...prev.scenes, nextScene] }), true);
    setSelectedSceneId(nextScene.id);
  };

  const handleMoveScene = (idx: number, delta: -1 | 1) => {
    if (readOnly) return;
    const dest = idx + delta;
    if (dest < 0 || dest >= board.scenes.length) return;
    commitBoard((prev) => {
      const next = [...prev.scenes];
      const [moved] = next.splice(idx, 1);
      if (!moved) return prev;
      next.splice(dest, 0, moved);
      return { ...prev, scenes: next };
    }, true);
  };

  const handleDeleteScene = (sceneId: string) => {
    if (readOnly || board.scenes.length <= 1) return;
    const removedIdx = board.scenes.findIndex((s) => s.id === sceneId);
    const remaining = board.scenes.filter((s) => s.id !== sceneId);
    if (selectedSceneId === sceneId) {
      const fallback = remaining[Math.min(removedIdx, remaining.length - 1)] ?? remaining[0];
      setSelectedSceneId(fallback?.id ?? "");
    }
    setDurationDrafts((prev) => {
      if (!(sceneId in prev)) return prev;
      const copy = { ...prev };
      delete copy[sceneId];
      return copy;
    });
    commitBoard((prev) => ({
      ...prev,
      scenes: prev.scenes.filter((s) => s.id !== sceneId),
    }), true);
  };

  const handleUploadSceneImage = (sceneId: string, file: File | null) => {
    if (!file || readOnly) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) return;
      commitBoard(
        (prev) => ({
          ...prev,
          scenes: prev.scenes.map((s) => (s.id === sceneId ? { ...s, assetUrl: dataUrl } : s)),
        }),
        true,
      );
      setSceneProviders((prev) => ({ ...prev, [sceneId]: "本地上传" }));
      setStudioNotice({ tone: "ok", text: `已为分镜上传本地图片「${file.name}」` });
      window.setTimeout(() => setStudioNotice(null), 2200);
    };
    reader.readAsDataURL(file);
  };

  const handleClearSceneImage = (sceneId: string) => {
    if (readOnly) return;
    commitBoard(
      (prev) => ({
        ...prev,
        scenes: prev.scenes.map((s) => (s.id === sceneId ? { ...s, assetUrl: null } : s)),
      }),
      true,
    );
    setSceneProviders((prev) => {
      if (!(sceneId in prev)) return prev;
      const copy = { ...prev };
      delete copy[sceneId];
      return copy;
    });
  };

  // Wave 4A API: POST /api/media/generate-frame
  const handleGenerateFrame = async (scene: MediaStoryboardScene) => {
    if (readOnly || generatingSceneIds[scene.id]) return;
    setGeneratingSceneIds((prev) => ({ ...prev, [scene.id]: true }));
    setStudioNotice(null);
    try {
      const matchedChar =
        characters.find((c) => scene.visualPrompt.includes(c.name))?.name ?? activeCharName;
      const res = await fetch(`${API_ORIGIN}/api/media/generate-frame`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // bound to this doc: the server requires write access to it (bots / paired devices)
          docId: doc.id,
          prompt: scene.visualPrompt.trim() || `${scene.title} - ${scene.narration || "cinematic storyboard frame"}`,
          style: board.stylePreset || "cinematic",
          aspect: board.aspectRatio,
          ...(matchedChar ? { characterName: matchedChar } : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as GenerateFrameResponse | null;
      const frameUrl = data?.imageDataUrl || data?.dataUrl || data?.imageUrl;
      if (res.ok && data?.ok && frameUrl) {
        commitBoard(
          (prev) => ({
            ...prev,
            scenes: prev.scenes.map((s) => (s.id === scene.id ? { ...s, assetUrl: frameUrl } : s)),
          }),
          true,
        );
        if (data.provider) {
          setSceneProviders((prev) => ({ ...prev, [scene.id]: data.provider! }));
        }
        focusScene(scene.id);
        setStudioNotice({
          tone: "ok",
          text: `分镜「${scene.title}」画面已生成${data.provider ? ` (${data.provider})` : ""}`,
        });
      } else {
        setStudioNotice({
          tone: "err",
          text: data?.error || `生成分镜图失败 (HTTP ${res.status})`,
        });
      }
    } catch (err) {
      setStudioNotice({
        tone: "err",
        text: err instanceof Error ? err.message : "无法连接本机媒体生成服务",
      });
    } finally {
      setGeneratingSceneIds((prev) => ({ ...prev, [scene.id]: false }));
    }
  };

  // Wave 4A API: POST /api/media/render-video
  const handleRenderVideo = async () => {
    if (renderingVideo || board.scenes.length === 0) return;
    setRenderingVideo(true);
    setStudioNotice(null);
    try {
      const { width, height } = getAspectDimensions(board.aspectRatio);
      const payload = {
        // bound to this doc: its export policy applies, the MP4 is recorded with it as provenance, and scene
        // animations are taken from the doc itself
        docId: doc.id,
        title: doc.title || board.title || "3pace-video",
        width,
        height,
        fps: board.fps || 24,
        scenes: board.scenes.map((s) => {
          const asset = s.assetUrl?.trim() || "";
          const isDataUrl = asset.startsWith("data:");
          return {
            id: s.id,
            title: s.title,
            subtitle: s.narration,
            narration: s.narration,
            prompt: s.visualPrompt,
            durationSec: Math.max(0.5, Number(s.durationSec) || 4),
            bgColor: s.themeColor || "#0F172A",
            themeColor: s.themeColor || "#0F172A",
            ...(isDataUrl ? { imageBase64: asset } : asset ? { imageUrl: asset } : {}),
          };
        }),
      };
      const res = await fetch(`${API_ORIGIN}/api/media/render-video`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => null)) as RenderVideoResponse | null;
      if (res.ok && data?.ok && data.url) {
        const rendered: MediaRenderedVideo = {
          url: data.url,
          filename: data.filename || `${(doc.title || "video").trim()}.mp4`,
          bytes: data.bytes,
          durationSec: data.durationSec ?? totalDurationSec,
          encoder: data.encoder,
          sceneCount: data.sceneCount ?? board.scenes.length,
          renderedAt: Date.now(),
        };
        if (!readOnly) {
          // refused (e.g. 12 h cap): the notice set by commitBoard stays; nothing was committed or saved
          if (!commitBoard((prev) => ({ ...prev, renderedVideo: rendered }), true)) return;
        } else {
          setBoard((prev) => ({ ...prev, renderedVideo: rendered }));
        }
        setShowVideoCard(true);
        setStudioNotice({
          tone: "ok",
          text: `MP4 渲染完成 · ${formatFileSize(rendered.bytes)}${rendered.encoder ? ` · ${rendered.encoder}` : ""}`,
        });
      } else {
        setStudioNotice({
          tone: "err",
          text: data?.error || `渲染导出 MP4 失败 (HTTP ${res.status})`,
        });
      }
    } catch (err) {
      setStudioNotice({
        tone: "err",
        text: err instanceof Error ? err.message : "无法连接本机 FFmpeg 渲染服务",
      });
    } finally {
      setRenderingVideo(false);
    }
  };

  const encoderLabel = useMemo(() => {
    if (capsLoading) return "探测 FFmpeg…";
    if (!caps?.ffmpegAvailable) return "FFmpeg 未就绪";
    return `FFmpeg · ${caps.hardwareEncoder || caps.softwareEncoder || "libx264"}`;
  }, [caps, capsLoading]);

  const aspectSpec = getAspectDimensions(board.aspectRatio);
  const renderedVideo = board.renderedVideo ?? null;
  const renderedVideoFullUrl = renderedVideo ? resolveMediaUrl(renderedVideo.url) : "";
  const ffmpegMissing = Boolean(caps && !caps.ffmpegAvailable);

  return (
    <div ref={containerRef} className="flex flex-1 min-h-0 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      {/* Top tools — portaled into the 44px EditorShell bar when hosted by the shell */}
      <EditorShellToolbar
        className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 px-4 py-2"
        style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2">
            <Clapperboard size={15} style={{ color: "var(--ink-primary)" }} />
            <span style={{ fontSize: 13, fontWeight: 650, color: "var(--ink-primary)" }}>
              AI 漫剧 / 视频导演台
            </span>
          </div>


          {/* Live FFmpeg Encoder Badge */}
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
            title={caps?.ffmpegPath || (ffmpegMissing ? "需安装 FFmpeg" : undefined)}
            style={{
              background: caps?.ffmpegAvailable ? "rgba(16,185,129,0.12)" : "var(--bg-subtle)",
              color: caps?.ffmpegAvailable ? "#059669" : "var(--ink-tertiary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <Cpu size={11.5} />
            <span>{encoderLabel}</span>
          </span>

          {studioNotice ? (
            <span
              className="rounded-full px-2.5 py-0.5 text-[11px] font-medium"
              style={{
                background: studioNotice.tone === "ok" ? "var(--selection-bg)" : "rgba(239,68,68,0.12)",
                color: studioNotice.tone === "ok" ? "var(--ink-primary)" : "#DC2626",
              }}
            >
              {studioNotice.text}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Style Preset Selector */}
          <select
            aria-label="画面风格预设"
            disabled={readOnly}
            value={board.stylePreset || "cinematic"}
            onChange={(e) => commitBoard((p) => ({ ...p, stylePreset: e.target.value }), true)}
            className="tp-input h-7 rounded-[8px] px-2 text-[11.5px] cursor-pointer"
            title="画面风格预设"
          >
            {STYLE_PRESET_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                风格: {opt.label}
              </option>
            ))}
          </select>

          {/* FPS Switcher (24 / 30) */}
          <div
            className="inline-flex items-center rounded-[9px] p-0.5"
            style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
          >
            {FPS_OPTIONS.map((fpsVal) => {
              const active = (board.fps || 24) === fpsVal;
              return (
                <button
                  key={fpsVal}
                  type="button"
                  disabled={readOnly}
                  onClick={() => commitBoard((p) => ({ ...p, fps: fpsVal }), true)}
                  className="tp-tabular h-7 rounded-[7px] px-2 text-[11px] cursor-pointer border-0 disabled:cursor-default"
                  style={{
                    background: active ? "var(--bg-elevated)" : "transparent",
                    color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                    fontWeight: active ? 600 : 450,
                  }}
                >
                  {fpsVal}fps
                </button>
              );
            })}
          </div>

          {/* Aspect Ratio Switcher (16:9 / 9:16 / 1:1 / 2.39:1) */}
          <div
            className="inline-flex items-center rounded-[9px] p-0.5"
            style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
          >
            {(["16:9", "9:16", "1:1", "2.39:1"] as const).map((ratio) => {
              const active = board.aspectRatio === ratio;
              return (
                <button
                  key={ratio}
                  type="button"
                  disabled={readOnly}
                  onClick={() => commitBoard((p) => ({ ...p, aspectRatio: ratio }), true)}
                  className="tp-tabular h-7 rounded-[7px] px-2 text-[11.5px] cursor-pointer border-0 disabled:cursor-default"
                  style={{
                    background: active ? "var(--bg-elevated)" : "transparent",
                    color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                    fontWeight: active ? 600 : 450,
                  }}
                >
                  {ratio}
                </button>
              );
            })}
          </div>

          {/* Primary CTA: Render MP4 */}
          <span title={ffmpegMissing ? "需安装 FFmpeg" : undefined}>
            <Button
              size="sm"
              variant="primary"
              disabled={renderingVideo || board.scenes.length === 0 || ffmpegMissing}
              onClick={() => void handleRenderVideo()}
            >
              {renderingVideo ? <Loader2 size={13} className="animate-spin" /> : <Video size={13} />}
              <span>{renderingVideo ? "渲染中…" : "渲染导出 MP4"}</span>
            </Button>
          </span>
        </div>
      </EditorShellToolbar>

      {/* Main Scrollable Studio Canvas */}
      <div className="flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto flex w-full max-w-[1060px] flex-col gap-4">
          {/* 1. Character Consistency Strip */}
          <section
            className="rounded-[14px] p-3.5"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Users size={14} style={{ color: "var(--ink-secondary)" }} />
                <span className="text-[12.5px] font-semibold" style={{ color: "var(--ink-primary)" }}>
                  角色一致性资产库 (Characters)
                </span>
                <span className="text-[11px]" style={{ color: "var(--ink-muted)" }}>
                  点击角色标签可快速注入当前分镜 Prompt
                </span>
              </div>
              {!readOnly ? (
                <button
                  type="button"
                  onClick={handleOpenNewChar}
                  className="tp-press inline-flex h-7 items-center gap-1 rounded-[7px] px-2.5 text-[11.5px] font-medium cursor-pointer"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                    color: "var(--ink-primary)",
                  }}
                >
                  <UserPlus size={12} /> 添加角色
                </button>
              ) : null}
            </div>

            <div className="mt-2.5 flex flex-wrap gap-2">
              {characters.length === 0 ? (
                <span className="text-[11.5px]" style={{ color: "var(--ink-muted)" }}>
                  暂无角色设定，点击右上角「添加角色」固定人物外貌与配色。
                </span>
              ) : (
                characters.map((ch) => (
                  <div
                    key={ch.id}
                    className="flex items-center gap-2 rounded-[10px] px-2.5 py-1.5"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <span
                      className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ background: ch.color }}
                    />
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => handleInsertCharacterIntoScene(ch)}
                      title={`点击将「${ch.name}」插入当前镜头 Prompt`}
                      className="flex flex-col text-left border-0 bg-transparent p-0 cursor-pointer disabled:cursor-default"
                    >
                      <span className="text-[12px] font-semibold leading-tight" style={{ color: "var(--ink-primary)" }}>
                        {ch.name}
                      </span>
                      {ch.traits ? (
                        <span className="max-w-[180px] truncate text-[10.5px]" style={{ color: "var(--ink-tertiary)" }}>
                          {ch.traits}
                        </span>
                      ) : null}
                    </button>
                    {!readOnly ? (
                      <div className="ml-1 flex items-center gap-0.5">
                        <button
                          type="button"
                          title="编辑角色"
                          onClick={() => handleOpenEditChar(ch)}
                          className="rounded px-1 text-[10.5px] border-0 bg-transparent cursor-pointer hover:bg-[var(--bg-hover)]"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          title="移除角色"
                          onClick={() => handleDeleteCharacter(ch.id)}
                          className="inline-flex h-5 w-5 items-center justify-center rounded border-0 bg-transparent cursor-pointer hover:bg-[var(--bg-hover)]"
                          style={{ color: "var(--ink-muted)" }}
                        >
                          <X size={11} />
                        </button>
                      </div>
                    ) : null}
                  </div>
                ))
              )}
            </div>

            {charFormOpen && !readOnly ? (
              <div
                className="mt-3 flex flex-wrap items-center gap-2 rounded-[10px] p-2.5"
                style={{ background: "var(--bg-canvas)", border: "0.5px solid var(--edge-strong)" }}
              >
                <input
                  type="text"
                  value={charName}
                  onChange={(e) => setCharName(e.target.value)}
                  placeholder="角色名称（如 林汐）"
                  className="tp-input h-7 w-[140px] px-2 text-[12px]"
                />
                <input
                  type="text"
                  value={charTraits}
                  onChange={(e) => setCharTraits(e.target.value)}
                  placeholder="外貌与服饰特征（如 短发、银框眼镜、极简深灰针织衫）"
                  className="tp-input h-7 min-w-[240px] flex-1 px-2 text-[12px]"
                />
                <div className="flex items-center gap-1">
                  {CHAR_SWATCHES.map((sw) => (
                    <button
                      key={sw}
                      type="button"
                      onClick={() => setCharColor(sw)}
                      className="h-5 w-5 rounded-full border-0 cursor-pointer"
                      style={{
                        background: sw,
                        outline: charColor === sw ? "2px solid var(--ink-primary)" : "none",
                        outlineOffset: 1,
                      }}
                    />
                  ))}
                </div>
                <Button size="xs" variant="primary" onClick={handleSaveCharacter}>
                  保存
                </Button>
                <Button size="xs" variant="secondary" onClick={() => setCharFormOpen(false)}>
                  取消
                </Button>
              </div>
            ) : null}
          </section>

          {/* 2. Remotion-Style Live Timeline Stage */}
          <section
            className="overflow-hidden rounded-[16px]"
            style={{ background: "#0B0D12", border: "0.5px solid var(--edge-strong)", color: "#F8FAFC" }}
          >
            {/* Stage Viewport */}
            <div className="flex items-center justify-center p-5" style={{ minHeight: 280 }}>
              <div
                className="relative flex w-full flex-col justify-between overflow-hidden rounded-[12px] transition-opacity duration-150"
                style={{
                  aspectRatio: aspectSpec.cssRatio,
                  maxHeight: 340,
                  maxWidth: board.aspectRatio === "9:16" ? 210 : board.aspectRatio === "1:1" ? 340 : 620,
                  background: activeTimelineItem?.scene.themeColor
                    ? `linear-gradient(145deg, ${activeTimelineItem.scene.themeColor} 0%, #090B10 100%)`
                    : "#111827",
                  opacity: stageOpacity,
                  boxShadow: "0 20px 50px rgba(0,0,0,0.5)",
                  border: "1px solid rgba(255,255,255,0.12)",
                }}
              >
                {activeTimelineItem?.scene.assetUrl ? (
                  <img
                    src={resolveMediaUrl(activeTimelineItem.scene.assetUrl)}
                    alt={activeTimelineItem.scene.title}
                    className="absolute inset-0 h-full w-full object-cover"
                    style={{
                      transform: `scale(${1 + stageProgressRatio * 0.06})`,
                      transition: "transform 120ms linear",
                    }}
                  />
                ) : null}

                {/* Subtle dark vignette for legibility */}
                <div
                  className="pointer-events-none absolute inset-0"
                  style={{
                    background:
                      "linear-gradient(180deg, rgba(0,0,0,0.45) 0%, rgba(0,0,0,0.08) 45%, rgba(0,0,0,0.72) 100%)",
                  }}
                />

                {/* Top Overlay Info */}
                <div className="relative z-10 flex items-center justify-between px-3.5 py-2.5 text-[11px]">
                  <span
                    className="rounded-full px-2 py-0.5 font-semibold"
                    style={{ background: "rgba(0,0,0,0.55)", backdropFilter: "blur(8px)", color: "#F8FAFC" }}
                  >
                    Shot {String((activeTimelineItem?.index ?? 0) + 1).padStart(2, "0")} · {activeTimelineItem?.scene.title || "未命名"}
                  </span>
                  <span
                    className="tp-tabular rounded-full px-2 py-0.5"
                    style={{ background: "rgba(0,0,0,0.5)", color: "rgba(255,255,255,0.78)" }}
                  >
                    {board.aspectRatio} · {board.fps}fps
                  </span>
                </div>

                {/* Center Prompt Slate (when no generated image yet) */}
                {!activeTimelineItem?.scene.assetUrl ? (
                  <div className="relative z-10 px-6 text-center">
                    <div className="text-[15px] font-semibold tracking-tight text-white">
                      {activeTimelineItem?.scene.title}
                    </div>
                    {activeTimelineItem?.scene.visualPrompt ? (
                      <p className="mx-auto mt-1.5 line-clamp-2 max-w-[460px] text-[11.5px] leading-relaxed" style={{ color: "rgba(255,255,255,0.72)" }}>
                        {activeTimelineItem.scene.visualPrompt}
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <div />
                )}

                {/* Bottom Synchronized Subtitle Bar */}
                <div className="relative z-10 px-4 pb-3.5 text-center">
                  {activeTimelineItem?.scene.narration?.trim() ? (
                    <span
                      className="inline-block rounded-[8px] px-3 py-1 text-[13px] font-medium leading-snug"
                      style={{ background: "rgba(0,0,0,0.68)", backdropFilter: "blur(8px)", color: "#FFFFFF" }}
                    >
                      {activeTimelineItem.scene.narration}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>

            {/* Transport + Multi-Segment Timeline Scrubber */}
            <div
              className="flex flex-col gap-2.5 px-4 py-3"
              style={{ background: "#12151D", borderTop: "1px solid rgba(255,255,255,0.08)" }}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsPlaying((v) => !v)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-semibold cursor-pointer border-0"
                    style={{ background: "#FFFFFF", color: "#0F172A" }}
                  >
                    {isPlaying ? <Pause size={13} /> : <Play size={13} />}
                    <span>{isPlaying ? "暂停" : "播放预演"}</span>
                  </button>
                  <button
                    type="button"
                    title="回到开头"
                    onClick={() => {
                      setIsPlaying(false);
                      setPlayheadSec(0);
                    }}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full border-0 cursor-pointer"
                    style={{ background: "rgba(255,255,255,0.1)", color: "#E2E8F0" }}
                  >
                    <RotateCcw size={13} />
                  </button>
                </div>

                <div className="font-mono-code tp-tabular text-[12px]" style={{ color: "#CBD5E1" }}>
                  {formatTimecode(playheadSec)} <span style={{ color: "#64748B" }}>/</span> {formatTimecode(totalDurationSec)}
                </div>
              </div>

              {/* Scrubber Track */}
              <div className="relative flex flex-col gap-1.5">
                <div className="relative flex h-7 w-full overflow-x-auto overflow-y-hidden rounded-[8px] bg-black/40 p-0.5 gap-0.5">
                  {sceneTimeline.map((item) => {
                    const widthPct = (item.duration / totalDurationSec) * 100;
                    const isCurrent = activeTimelineItem?.scene.id === item.scene.id;
                    return (
                      <button
                        key={item.scene.id}
                        type="button"
                        onClick={() => {
                          setSelectedSceneId(item.scene.id);
                          setPlayheadSec(item.start + 0.01);
                        }}
                        className="flex h-full min-w-[24px] items-center justify-between overflow-hidden rounded-[6px] px-2 text-left text-[10.5px] border-0 cursor-pointer transition-opacity"
                        style={{
                          width: `${widthPct}%`,
                          background: item.scene.themeColor || "#1E293B",
                          color: "#F8FAFC",
                          opacity: isCurrent ? 1 : 0.65,
                          outline: isCurrent ? "1.5px solid #FFFFFF" : "none",
                        }}
                      >
                        <span className="truncate font-medium">
                          {item.index + 1}. {item.scene.title}
                        </span>
                        <span className="tp-tabular ml-1 shrink-0 opacity-75">{item.duration}s</span>
                      </button>
                    );
                  })}

                  {/* Playhead Indicator Line */}
                  <div
                    className="pointer-events-none absolute top-0 bottom-0 w-[2px]"
                    style={{
                      left: `${Math.min(100, (playheadSec / totalDurationSec) * 100)}%`,
                      background: "#38BDF8",
                      boxShadow: "0 0 8px rgba(56,189,248,0.8)",
                    }}
                  />
                </div>

                <input
                  type="range"
                  min={0}
                  max={totalDurationSec}
                  step={0.05}
                  value={playheadSec}
                  onChange={(e) => {
                    setPlayheadSec(Number(e.target.value));
                  }}
                  aria-label="时间轴进度条"
                  className="w-full cursor-pointer accent-[var(--ink-primary)]"
                  style={{ height: 4 }}
                />
              </div>
            </div>
          </section>

          {/* 3. Rendered Video Preview Card (when MP4 rendered) */}
          {renderedVideo && showVideoCard ? (
            <section
              className="rounded-[14px] p-4"
              style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)" }}
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Video size={15} style={{ color: "#10B981" }} />
                  <span className="text-[13px] font-semibold" style={{ color: "var(--ink-primary)" }}>
                    已导出成片预览
                  </span>
                  <span
                    className="tp-tabular rounded-full px-2 py-0.5 text-[11px]"
                    style={{ background: "var(--bg-subtle)", color: "var(--ink-secondary)" }}
                  >
                    {renderedVideo.filename || "output.mp4"} · {formatFileSize(renderedVideo.bytes)}
                    {renderedVideo.encoder ? ` · ${renderedVideo.encoder}` : ""}
                    {renderedVideo.durationSec ? ` · ${renderedVideo.durationSec.toFixed(1)}s` : ""}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <a
                    href={renderedVideoFullUrl}
                    download={renderedVideo.filename || `${doc.title || "video"}.mp4`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="tp-press inline-flex h-7 items-center gap-1.5 rounded-[7px] px-3 text-[12px] font-medium no-underline"
                    style={{ background: "var(--ink-primary)", color: "var(--bg-canvas)" }}
                  >
                    <Download size={12.5} />
                    <span>下载 MP4</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => setShowVideoCard(false)}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer hover:bg-[var(--bg-subtle)]"
                    style={{ color: "var(--ink-muted)" }}
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>
              <div className="overflow-hidden rounded-[10px] bg-black">
                <video
                  key={renderedVideoFullUrl}
                  src={renderedVideoFullUrl}
                  controls
                  playsInline
                  className="mx-auto max-h-[340px] w-full"
                />
              </div>
            </section>
          ) : renderedVideo ? (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowVideoCard(true)}
                className="inline-flex h-7 items-center gap-1.5 rounded-[8px] px-2.5 text-[11.5px] cursor-pointer"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-secondary)",
                }}
              >
                <Video size={12} /> 显示已渲染 MP4 ({renderedVideo.filename || "video.mp4"})
              </button>
            </div>
          ) : null}

          {/* 4. Storyboard Table */}
          <section className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Film size={14} style={{ color: "var(--ink-secondary)" }} />
                <span className="text-[13px] font-semibold" style={{ color: "var(--ink-primary)" }}>
                  分镜脚本表 (Storyboard)
                </span>
                <span className="tp-tabular text-[11.5px]" style={{ color: "var(--ink-muted)" }}>
                  {board.scenes.length} 镜头 · 总时长 {totalDurationSec.toFixed(1)}s
                </span>
              </div>
              {!readOnly ? (
                <Button size="xs" variant="secondary" onClick={handleAddScene}>
                  <Plus size={12} /> 添加分镜
                </Button>
              ) : null}
            </div>

            {board.scenes.map((scene, idx) => {
              const isSelected = scene.id === selectedSceneId || activeTimelineItem?.scene.id === scene.id;
              const isGenerating = Boolean(generatingSceneIds[scene.id]);
              return (
                <div
                  key={scene.id}
                  onClick={() => focusScene(scene.id)}
                  className={cn("flex flex-col gap-3 rounded-[14px] p-3.5 transition-all sm:flex-row")}
                  style={{
                    background: "var(--bg-elevated)",
                    border: isSelected ? "1px solid var(--ink-primary)" : "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {/* Thumbnail + AI Generate Frame Button */}
                  <div className="flex w-full shrink-0 flex-col gap-2 sm:w-[208px]">
                    <div
                      className="relative flex h-[116px] w-full flex-col items-center justify-center overflow-hidden rounded-[10px]"
                      style={{
                        background: scene.themeColor || "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                        color: "#FFFFFF",
                      }}
                    >
                      {scene.assetUrl ? (
                        <img
                          src={resolveMediaUrl(scene.assetUrl)}
                          alt={scene.title}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <>
                          <Film size={20} strokeWidth={1.5} className="opacity-80" />
                          <span className="tp-tabular mt-1 text-[11px] opacity-85">
                            Shot {String(idx + 1).padStart(2, "0")} · {scene.durationSec}s
                          </span>
                        </>
                      )}
                      {sceneProviders[scene.id] ? (
                        <span
                          className="absolute right-1.5 bottom-1.5 rounded px-1.5 py-0.5 text-[9.5px] font-medium"
                          style={{ background: "rgba(0,0,0,0.68)", color: "#fff" }}
                        >
                          {sceneProviders[scene.id]}
                        </span>
                      ) : null}
                    </div>

                    {!readOnly ? (
                      <div className="flex flex-col gap-1.5" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          disabled={isGenerating}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleGenerateFrame(scene);
                          }}
                          className="tp-press inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-[8px] text-[11.5px] font-medium cursor-pointer disabled:opacity-55"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-strong)",
                            color: "var(--ink-primary)",
                          }}
                        >
                          {isGenerating ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                          <span>{isGenerating ? "生成中…" : "AI 生成分镜图"}</span>
                        </button>
                        <div className="flex items-center gap-1.5">
                          <label
                            className="tp-press inline-flex h-6 flex-1 items-center justify-center gap-1 rounded-[7px] text-[11px] font-medium cursor-pointer"
                            style={{
                              background: "var(--bg-canvas)",
                              border: "0.5px solid var(--edge-hairline)",
                              color: "var(--ink-secondary)",
                            }}
                          >
                            <Upload size={11} />
                            <span>上传本地图</span>
                            <input
                              type="file"
                              accept="image/*"
                              className="hidden"
                              onChange={(e) => {
                                const file = e.target.files?.[0] ?? null;
                                handleUploadSceneImage(scene.id, file);
                                e.target.value = "";
                              }}
                            />
                          </label>
                          {scene.assetUrl ? (
                            <button
                              type="button"
                              title="清除分镜图"
                              onClick={() => handleClearSceneImage(scene.id)}
                              className="inline-flex h-6 items-center gap-1 rounded-[7px] px-2 text-[11px] cursor-pointer"
                              style={{
                                background: "var(--bg-canvas)",
                                border: "0.5px solid var(--edge-hairline)",
                                color: "var(--ink-tertiary)",
                              }}
                            >
                              <ImageOff size={11} />
                              <span>清除</span>
                            </button>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </div>

                  {/* Editable Fields */}
                  <div className="flex min-w-0 flex-1 flex-col gap-2" onClick={(e) => e.stopPropagation()}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="tp-tabular rounded px-1.5 py-0.5 text-[10.5px] font-semibold"
                        style={{ background: "var(--bg-subtle)", color: "var(--ink-tertiary)" }}
                      >
                        #{String(idx + 1).padStart(2, "0")}
                      </span>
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
                        placeholder="镜头标题"
                        className="tp-input h-7 min-w-[120px] flex-1 px-2 text-[13px] font-medium"
                      />
                      <select
                        aria-label="景别"
                        disabled={readOnly}
                        value={
                          SHOT_TYPE_OPTIONS.some((o) => o.value === scene.shotType)
                            ? scene.shotType
                            : "Medium Shot"
                        }
                        onChange={(e) =>
                          commitBoard((p) => ({
                            ...p,
                            scenes: p.scenes.map((s) =>
                              s.id === scene.id ? { ...s, shotType: e.target.value } : s,
                            ),
                          }), true)
                        }
                        className="tp-input h-7 rounded-[7px] px-2 text-[11.5px] cursor-pointer"
                        title="镜头景别"
                      >
                        {SHOT_TYPE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          min={0.5}
                          max={60}
                          step={0.5}
                          disabled={readOnly}
                          value={durationDrafts[scene.id] ?? String(scene.durationSec)}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setDurationDrafts((prev) => ({ ...prev, [scene.id]: raw }));
                            const parsed = Number.parseFloat(raw);
                            if (Number.isFinite(parsed) && parsed >= 0.5 && parsed <= 60) {
                              commitBoard((p) => ({
                                ...p,
                                scenes: p.scenes.map((s) =>
                                  s.id === scene.id ? { ...s, durationSec: parsed } : s,
                                ),
                              }));
                            }
                          }}
                          onBlur={() => {
                            const raw = durationDrafts[scene.id];
                            if (raw === undefined) return;
                            const parsed = Number.parseFloat(raw);
                            const clamped = Number.isFinite(parsed)
                              ? Math.min(60, Math.max(0.5, Math.round(parsed * 2) / 2))
                              : scene.durationSec;
                            setDurationDrafts((prev) => {
                              const copy = { ...prev };
                              delete copy[scene.id];
                              return copy;
                            });
                            if (clamped !== scene.durationSec) {
                              commitBoard((p) => ({
                                ...p,
                                scenes: p.scenes.map((s) =>
                                  s.id === scene.id ? { ...s, durationSec: clamped } : s,
                                ),
                              }), true);
                            }
                          }}
                          className="tp-input tp-tabular h-7 w-16 px-2 text-right text-[12px]"
                          title="时长（秒，支持 0.5s 步进）"
                        />
                        <span className="text-[11px]" style={{ color: "var(--ink-muted)" }}>
                          s
                        </span>
                      </div>

                      {!readOnly ? (
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            title="上移镜头"
                            disabled={idx === 0}
                            onClick={() => handleMoveScene(idx, -1)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer disabled:opacity-30 hover:bg-[var(--bg-subtle)]"
                            style={{ color: "var(--ink-secondary)" }}
                          >
                            <ArrowUp size={12.5} />
                          </button>
                          <button
                            type="button"
                            title="下移镜头"
                            disabled={idx === board.scenes.length - 1}
                            onClick={() => handleMoveScene(idx, 1)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer disabled:opacity-30 hover:bg-[var(--bg-subtle)]"
                            style={{ color: "var(--ink-secondary)" }}
                          >
                            <ArrowDown size={12.5} />
                          </button>
                          {board.scenes.length > 1 ? (
                            <button
                              type="button"
                              title="删除分镜"
                              onClick={() => handleDeleteScene(scene.id)}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer hover:bg-[var(--bg-subtle)]"
                              style={{ color: "var(--ink-tertiary)" }}
                            >
                              <Trash2 size={12.5} />
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    <textarea
                      rows={2}
                      disabled={readOnly}
                      value={scene.visualPrompt}
                      onFocus={() => setSelectedSceneId(scene.id)}
                      onChange={(e) =>
                        commitBoard((p) => ({
                          ...p,
                          scenes: p.scenes.map((s) =>
                            s.id === scene.id ? { ...s, visualPrompt: e.target.value } : s,
                          ),
                        }))
                      }
                      placeholder="画面 Shot Prompt / 运镜描述（可点击上方角色资产快速插入）…"
                      className="tp-input w-full resize-none px-2.5 py-1.5 text-[12px]"
                    />

                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        disabled={readOnly}
                        value={scene.narration}
                        onFocus={() => setSelectedSceneId(scene.id)}
                        onChange={(e) =>
                          commitBoard((p) => ({
                            ...p,
                            scenes: p.scenes.map((s) => (s.id === scene.id ? { ...s, narration: e.target.value } : s)),
                          }))
                        }
                        placeholder="台词 / 旁白字幕…"
                        className="tp-input h-7 min-w-[200px] flex-1 px-2.5 text-[12px]"
                      />

                      {/* Theme Color Swatches */}
                      <div className="flex items-center gap-1" title="镜头主题基调色">
                        {THEME_SWATCHES.slice(0, 6).map((sw) => (
                          <button
                            key={sw}
                            type="button"
                            disabled={readOnly}
                            onClick={() =>
                              commitBoard((p) => ({
                                ...p,
                                scenes: p.scenes.map((s) => (s.id === scene.id ? { ...s, themeColor: sw } : s)),
                              }))
                            }
                            className="h-4 w-4 rounded-full border-0 cursor-pointer disabled:cursor-default"
                            style={{
                              background: sw,
                              outline: (scene.themeColor || THEME_SWATCHES[0]) === sw ? "2px solid var(--ink-primary)" : "none",
                              outlineOffset: 1,
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </section>
        </div>
      </div>
    </div>
  );
}
