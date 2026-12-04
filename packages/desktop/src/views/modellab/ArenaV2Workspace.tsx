import {
  AVATAR_COLORS,
  GROK_PICKABLE_SHAPES,
  type AiEngineId,
  type ArenaContestantRunState,
  type ArenaContestantSpec,
  type ArenaContestantWorkflowConfig,
  type ArenaJudgeSpec,
  type ArenaMediaKind,
  type ArenaV2Session,
  type Bot,
  type EngineAccountStatus,
  type SkillItem,
} from "@3pace/shared";
import { BotAvatar, Button, PersonAvatar, Switch, cn } from "@3pace/ui";
import {
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Code2,
  Copy,
  Dices,
  Eye,
  FileText,
  Film,
  History,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Minimize2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Trash2,
  User,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { desktopApi } from "../../lib/api.ts";
import { BOT_NAME_POOL } from "../contacts/nameRegistry.ts";
import { StreamingMarkdown } from "../messages/StreamingMarkdown.tsx";
import { BrandLogo } from "../studio/BrandLogo.tsx";

export interface ArenaV2ModelOption {
  id: string;
  engine: AiEngineId;
  model: string;
  label: string;
  vendor?: string | null;
  available: boolean;
  accountProfileId?: string | null;
}

export interface ArenaV2WorkspaceProps {
  engineStatuses: readonly EngineAccountStatus[];
  selectableModels: readonly ArenaV2ModelOption[];
  skills: readonly SkillItem[];
  currentUser?: {
    name?: string | null;
    avatarUrl?: string | null;
  };
}

type EffortLevel = NonNullable<Bot["effortLevel"]>;
type WorkMode = NonNullable<ArenaContestantWorkflowConfig["workMode"]>;
type ExecutionStyle = NonNullable<ArenaContestantWorkflowConfig["executionStyle"]>;
type VerificationMode = NonNullable<ArenaContestantWorkflowConfig["verificationMode"]>;

const EFFORT_OPTIONS: ReadonlyArray<{ value: EffortLevel; label: string }> = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "max", label: "最高" },
];

const WORK_MODE_OPTIONS: ReadonlyArray<{ value: WorkMode; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "solo", label: "自己做" },
  { value: "parallel", label: "并行" },
  { value: "self_claim", label: "自领" },
  { value: "blind", label: "盲选" },
];

const EXECUTION_STYLE_OPTIONS: ReadonlyArray<{ value: ExecutionStyle; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "direct", label: "直出" },
  { value: "tdd", label: "测试先行" },
  { value: "verify_as_you_go", label: "边改边验" },
];

const VERIFICATION_MODE_OPTIONS: ReadonlyArray<{ value: VerificationMode; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "off", label: "关闭" },
  { value: "basic", label: "基础校验" },
  { value: "full", label: "全量测试" },
];

const MEDIA_KIND_OPTIONS: ReadonlyArray<{
  id: ArenaMediaKind;
  label: string;
  hint: string;
}> = [
  { id: "text", label: "文字", hint: "方案分析、写作与深度问答" },
  { id: "code", label: "代码", hint: "独立沙箱生成代码，支持实时预览与源码 Diff" },
  { id: "image", label: "图片", hint: "视觉生成与图像放大对比" },
  { id: "video", label: "视频", hint: "动态视频生成，支持倍速与全屏播放" },
];

const PRESET_TOPICS: Record<ArenaMediaKind, ReadonlyArray<{ title: string; prompt: string }>> = {
  text: [
    {
      title: "本地优先同步架构对比",
      prompt:
        "设计一套面向桌面与移动端离线协作的本地优先数据同步方案，比较 CRDT 与操作日志（OT）在冲突解决、存储开销与端到端加密下的权衡，并给出可落地的演进路线。",
    },
    {
      title: "极简产品发布稿",
      prompt:
        "为一款主打「静默协作、多模型并行」的桌面效率工具撰写一版克制、有质感的产品发布说明，避免浮夸营销词，字数 500 字以内。",
    },
    {
      title: "复杂故障复盘框架",
      prompt:
        "假设线上 WebSocket 连接在高峰期出现周期性断连与重连风暴，请给出一份从现象定位、止血策略到根因修复的系统性排查清单。",
    },
  ],
  code: [
    {
      title: "瑞士极简番茄钟网页",
      prompt:
        "编写一个单文件可运行的 HTML/CSS/JS 瑞士极简黑白风格番茄钟应用，支持专注/短休/长休切换、圆形进度环、键盘空格暂停、以及今日专注记录列表。",
    },
    {
      title: "交互式双栏 Markdown 编辑器",
      prompt:
        "实现一个单文件 HTML/CSS/JS 双栏 Markdown 实时预览器，支持标题、代码块、表格、任务列表解析、字数统计与暗黑模式一键切换。",
    },
    {
      title: "高并发令牌桶限流器",
      prompt:
        "使用 TypeScript 实现一个支持突发流量与多租户隔离的令牌桶限流器，附带完整的边界测试用例以及可运行的 HTML 可视化模拟演示页面。",
    },
  ],
  image: [
    {
      title: "瑞士网格建筑海报",
      prompt:
        "A minimalist Swiss graphic design poster of a brutalist concrete gallery bathed in soft morning sunlight, clean geometric shadows, monochrome palette with a single warm ochre accent, ultra crisp composition.",
    },
    {
      title: "极简工业桌面静物",
      prompt:
        "An overhead studio photograph of an anodized aluminum mechanical keyboard, a matte ceramic espresso cup, and a linen notebook on a pale travertine desk, soft diffused daylight, architectural minimalism.",
    },
    {
      title: "等距微型温室空间",
      prompt:
        "An isometric architectural diorama of a serene glass conservatory with slender black steel frames, bonsai olive tree, and warm diffused skylight on a pure off-white background.",
    },
  ],
  video: [
    {
      title: "极简几何光影转场",
      prompt:
        "Slow, meditative camera glide across minimalist white architectural arches as crisp afternoon sunlight casts moving geometric shadows across concrete walls, 24fps cinematic monochrome aesthetic.",
    },
    {
      title: "雨夜城市静谧延时",
      prompt:
        "Steady tripod shot looking down a quiet Tokyo side street in gentle evening rain, soft reflections on wet asphalt, subtle drifting steam, calm atmospheric pacing.",
    },
    {
      title: "工业产品旋转展示",
      prompt:
        "Smooth macro turntable shot of a precision brushed-titanium audio dial rotating slowly in studio key light, shallow depth of field, refined minimal commercial look.",
    },
  ],
};

const QUICK_SCORES: readonly number[] = [6, 7, 7.5, 8, 8.5, 9, 9.5, 10];
const VIDEO_SPEEDS: readonly number[] = [0.5, 1, 1.5, 2];

interface DraftContestant {
  id: string;
  codename: string;
  avatarColor: string;
  avatarShape: string;
  engine: AiEngineId;
  model: string;
  accountProfileId?: string | null;
  effortLevel: EffortLevel;
  useSystemPrompt: boolean;
  workflow: ArenaContestantWorkflowConfig;
}

interface DraftJudge {
  id: string;
  codename: string;
  avatarColor: string;
  avatarShape: string;
  kind: "human" | "ai";
  engine?: AiEngineId;
  model?: string;
  accountProfileId?: string | null;
  effortLevel: EffortLevel;
}

function makeUid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function pickRandomItem<T>(arr: readonly T[], fallback: T): T {
  if (arr.length === 0) return fallback;
  const idx = Math.floor(Math.random() * arr.length);
  return arr[idx] ?? fallback;
}

function generateRandomPersona(usedCodenames: ReadonlySet<string>): {
  codename: string;
  avatarShape: string;
  avatarColor: string;
} {
  const available = BOT_NAME_POOL.filter((name) => !usedCodenames.has(name));
  let codename: string;
  if (available.length > 0) {
    codename = pickRandomItem(available, "Nova");
  } else {
    const base = pickRandomItem(BOT_NAME_POOL, "Nova");
    let suffix = 2;
    while (usedCodenames.has(`${base}${suffix}`)) {
      suffix += 1;
    }
    codename = `${base}${suffix}`;
  }
  const avatarShape = pickRandomItem(GROK_PICKABLE_SHAPES, "squircle");
  const avatarColor = pickRandomItem(AVATAR_COLORS, "blue");
  return { codename, avatarShape, avatarColor };
}

function resolveBrandSlug(model: string, engine?: string | null, vendor?: string | null): string {
  const hay = `${vendor ?? ""} ${model} ${engine ?? ""}`.toLowerCase();
  if (hay.includes("claude") || hay.includes("anthropic") || hay.includes("fable") || hay.includes("sonnet") || hay.includes("opus") || hay.includes("haiku")) {
    return "claude";
  }
  if (hay.includes("gemini") || hay.includes("google") || hay.includes("antigravity")) {
    return "gemini";
  }
  if (hay.includes("deepseek")) return "deepseek";
  if (hay.includes("qwen") || hay.includes("alibaba") || hay.includes("tongyi")) return "qwen";
  if (hay.includes("kimi") || hay.includes("moonshot")) return "kimi";
  if (hay.includes("grok") || hay.includes("xai")) return "grok";
  if (hay.includes("glm") || hay.includes("zhipu")) return "glm";
  if (hay.includes("minimax") || hay.includes("hailuo")) return "minimax";
  if (hay.includes("doubao") || hay.includes("bytedance") || hay.includes("seed")) return "bytedance";
  if (hay.includes("hunyuan") || hay.includes("tencent")) return "tencenthy";
  if (hay.includes("step")) return "step";
  if (hay.includes("muse")) return "muse";
  if (hay.includes("gpt") || hay.includes("codex") || hay.includes("openai") || /\bo[134]\b/.test(hay)) {
    return "openai";
  }
  return engine || "openai";
}

function formatEffortLabel(effort?: Bot["effortLevel"]): string {
  switch (effort) {
    case "low":
      return "低";
    case "medium":
      return "中";
    case "high":
      return "高";
    case "max":
      return "最高";
    default:
      return "中";
  }
}

function formatWorkModeLabel(mode?: WorkMode): string {
  return WORK_MODE_OPTIONS.find((o) => o.value === mode)?.label ?? "自动";
}

function formatExecutionStyleLabel(style?: ExecutionStyle): string {
  return EXECUTION_STYLE_OPTIONS.find((o) => o.value === style)?.label ?? "自动";
}

function formatVerificationModeLabel(mode?: VerificationMode): string {
  return VERIFICATION_MODE_OPTIONS.find((o) => o.value === mode)?.label ?? "自动";
}

function formatMediaKindLabel(kind: ArenaMediaKind): string {
  return MEDIA_KIND_OPTIONS.find((m) => m.id === kind)?.label ?? "文字";
}

function slotLetter(index: number): string {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  return letters[index] ?? String(index + 1);
}

function formatTimerClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatDurationShort(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0.0s";
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

function formatTokensCompact(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0 tok";
  if (tokens >= 10_000) return `${(tokens / 1000).toFixed(1)}k tok`;
  return `${Math.round(tokens).toLocaleString()} tok`;
}

function formatCostUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(3)}`;
}

function formatTimeAgo(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins} 分钟前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} 小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function resolveArenaMediaUrl(url?: string | null): string | null {
  if (!url || !url.trim()) return null;
  const trimmed = url.trim();
  if (trimmed.startsWith("/") && typeof window !== "undefined" && window.location.protocol === "file:") {
    return `http://127.0.0.1:19300${trimmed}`;
  }
  return trimmed;
}

function extractPreviewHtmlFallback(outputText: string): string | null {
  if (!outputText) return null;
  const htmlBlock = outputText.match(/```html\s*\n([\s\S]*?)```/i);
  if (htmlBlock?.[1]?.trim()) return htmlBlock[1].trim();
  if (/<!doctype\s+html/i.test(outputText) || /<html[\s>]/i.test(outputText)) {
    const startIdx = outputText.search(/<!doctype\s+html|<html[\s>]/i);
    if (startIdx >= 0) return outputText.slice(startIdx).trim();
  }
  return null;
}

function defaultWorkflowConfig(): ArenaContestantWorkflowConfig {
  return {
    skillIds: [],
    workMode: "auto",
    specEnabled: false,
    approvalRequired: false,
    dispatchEffort: "medium",
    executionStyle: "auto",
    verificationMode: "basic",
    verifierModel: null,
  };
}

function MediaKindIcon({ kind, size = 13 }: { kind: ArenaMediaKind; size?: number }) {
  switch (kind) {
    case "code":
      return <Code2 size={size} />;
    case "image":
      return <ImageIcon size={size} />;
    case "video":
      return <Film size={size} />;
    default:
      return <FileText size={size} />;
  }
}

function AdaptiveVideoPlayer({
  src,
  title,
  compact = false,
}: {
  src: string;
  title?: string;
  compact?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [speed, setSpeed] = useState<number>(1);
  const [muted, setMuted] = useState<boolean>(false);

  const handleSpeed = (nextSpeed: number) => {
    setSpeed(nextSpeed);
    if (videoRef.current) {
      videoRef.current.playbackRate = nextSpeed;
    }
  };

  const handleToggleMute = () => {
    const next = !muted;
    setMuted(next);
    if (videoRef.current) {
      videoRef.current.muted = next;
    }
  };

  const handleFullscreen = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.requestFullscreen) {
      void el.requestFullscreen();
    }
  };

  return (
    <div
      className="flex flex-col overflow-hidden rounded-[12px]"
      style={{
        background: "#0B0C0E",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      <video
        ref={videoRef}
        src={src}
        controls
        playsInline
        muted={muted}
        aria-label={title || "视频作品播放器"}
        className="w-full"
        style={{
          maxHeight: compact ? 260 : "62vh",
          background: "#0B0C0E",
          objectFit: "contain",
        }}
      />
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
        style={{
          background: "var(--bg-card)",
          borderTop: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex items-center gap-1">
          <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)", marginRight: 4 }}>
            倍速
          </span>
          {VIDEO_SPEEDS.map((sp) => (
            <button
              key={sp}
              type="button"
              onClick={() => handleSpeed(sp)}
              className="tp-press rounded-md px-1.5 py-0.5 transition-colors"
              style={{
                fontSize: 11,
                fontWeight: speed === sp ? 500 : 400,
                background: speed === sp ? "var(--ink-primary)" : "transparent",
                color: speed === sp ? "var(--bg-card)" : "var(--ink-secondary)",
                border: speed === sp ? "0.5px solid var(--ink-primary)" : "0.5px solid var(--edge-hairline)",
              }}
            >
              {sp}x
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleToggleMute}
            className="tp-press inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              fontSize: 11.5,
              fontWeight: 400,
              color: "var(--ink-secondary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {muted ? <VolumeX size={12} /> : <Volume2 size={12} />}
            <span>{muted ? "已静音" : "静音"}</span>
          </button>
          <button
            type="button"
            onClick={handleFullscreen}
            className="tp-press inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              fontSize: 11.5,
              fontWeight: 400,
              color: "var(--ink-secondary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <Maximize2 size={12} />
            <span>全屏播放</span>
          </button>
        </div>
      </div>
    </div>
  );
}

function CodeDiffView({ diff }: { diff: string }) {
  const lines = diff.split("\n");
  return (
    <pre
      className="font-mono-code overflow-x-auto rounded-[10px] p-3 text-[12px] leading-[1.6]"
      style={{
        background: "var(--bg-subtle)",
        border: "0.5px solid var(--edge-hairline)",
        margin: 0,
      }}
    >
      {lines.map((line, i) => {
        const isAdd = line.startsWith("+") && !line.startsWith("+++");
        const isDel = line.startsWith("-") && !line.startsWith("---");
        const isHunk = line.startsWith("@@") || line.startsWith("diff ") || line.startsWith("+++") || line.startsWith("---");
        return (
          <div
            key={i}
            style={{
              padding: "0 6px",
              borderRadius: 3,
              background: isAdd
                ? "rgba(22, 163, 74, 0.10)"
                : isDel
                  ? "rgba(220, 38, 38, 0.10)"
                  : "transparent",
              color: isAdd
                ? "#15803D"
                : isDel
                  ? "#B91C1C"
                  : isHunk
                    ? "var(--ink-muted)"
                    : "var(--ink-primary)",
            }}
          >
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}

function AdaptiveSubmissionBody({
  mediaKind,
  run,
  compact = false,
  onOpenFullscreen,
}: {
  mediaKind: ArenaMediaKind;
  run: ArenaContestantRunState | undefined;
  compact?: boolean;
  onOpenFullscreen?: () => void;
}) {
  const effectivePreviewHtml = useMemo(() => {
    if (!run) return null;
    if (run.previewHtml && run.previewHtml.trim()) return run.previewHtml;
    if (mediaKind === "code") return extractPreviewHtmlFallback(run.outputText);
    return null;
  }, [mediaKind, run]);

  const hasCodeDiff = Boolean(run?.codeDiff && run.codeDiff.trim());
  const isCodeArtifact = mediaKind === "code" || Boolean(effectivePreviewHtml) || hasCodeDiff;

  const [codeTab, setCodeTab] = useState<"preview" | "source" | "notes">(() =>
    effectivePreviewHtml ? "preview" : hasCodeDiff ? "source" : "notes",
  );
  const [imageZoom, setImageZoom] = useState<number>(1);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCodeTab(effectivePreviewHtml ? "preview" : hasCodeDiff ? "source" : "notes");
    setImageZoom(1);
  }, [run?.contestantId, effectivePreviewHtml, hasCodeDiff]);

  if (!run) {
    return (
      <div className="py-10 text-center" style={{ fontSize: 13, color: "var(--ink-muted)" }}>
        暂无作品内容
      </div>
    );
  }

  const resolvedMedia = resolveArenaMediaUrl(run.mediaUrl);

  const handleCopy = async () => {
    const content = run.codeDiff || effectivePreviewHtml || run.outputText || "";
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  if (mediaKind === "video") {
    return (
      <div className="flex flex-col gap-3">
        {resolvedMedia ? (
          <AdaptiveVideoPlayer src={resolvedMedia} title={run.title} compact={compact} />
        ) : (
          <div
            className="flex flex-col items-center justify-center gap-2 rounded-[12px] px-4 py-8 text-center"
            style={{
              background: run.error ? "rgba(220, 38, 38, 0.05)" : "var(--bg-subtle)",
              border: run.error
                ? "0.5px solid rgba(220, 38, 38, 0.24)"
                : "0.5px solid var(--edge-hairline)",
              color: run.error ? "#B91C1C" : "var(--ink-muted)",
            }}
          >
            {run.error ? <AlertCircle size={18} /> : <Film size={18} />}
            <span style={{ fontSize: 12.5, lineHeight: 1.5 }}>
              {run.error ? run.error : "未返回可播放的视频地址"}
            </span>
          </div>
        )}
        {run.outputText.trim() ? (
          <div
            className="rounded-[12px] p-3.5"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <StreamingMarkdown text={run.outputText} />
          </div>
        ) : null}
      </div>
    );
  }

  if (mediaKind === "image") {
    return (
      <div className="flex flex-col gap-3">
        {resolvedMedia ? (
          <div
            className="flex flex-col overflow-hidden rounded-[12px]"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {!compact ? (
              <div
                className="flex items-center justify-between px-3 py-2"
                style={{
                  background: "var(--bg-card)",
                  borderBottom: "0.5px solid var(--edge-hairline)",
                }}
              >
                <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                  缩放 {Math.round(imageZoom * 100)}%
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setImageZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                    className="tp-press inline-flex h-6 w-6 items-center justify-center rounded-md hover:bg-[var(--bg-hover)]"
                    style={{ color: "var(--ink-secondary)", border: "0.5px solid var(--edge-hairline)" }}
                    aria-label="缩小图片"
                  >
                    <ZoomOut size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setImageZoom(1)}
                    className="tp-press rounded-md px-2 py-0.5 hover:bg-[var(--bg-hover)]"
                    style={{ fontSize: 11, color: "var(--ink-secondary)", border: "0.5px solid var(--edge-hairline)" }}
                  >
                    100%
                  </button>
                  <button
                    type="button"
                    onClick={() => setImageZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))}
                    className="tp-press inline-flex h-6 w-6 items-center justify-center rounded-md hover:bg-[var(--bg-hover)]"
                    style={{ color: "var(--ink-secondary)", border: "0.5px solid var(--edge-hairline)" }}
                    aria-label="放大图片"
                  >
                    <ZoomIn size={12} />
                  </button>
                </div>
              </div>
            ) : null}
            <div
              className="flex items-center justify-center overflow-auto p-3"
              style={{ maxHeight: compact ? 300 : "64vh" }}
            >
              <img
                src={resolvedMedia}
                alt={run.title || "图片作品"}
                onClick={() => {
                  if (compact && onOpenFullscreen) {
                    onOpenFullscreen();
                  } else {
                    setImageZoom((z) => (z === 1 ? 1.5 : 1));
                  }
                }}
                style={{
                  transform: compact ? undefined : `scale(${imageZoom})`,
                  transformOrigin: "center center",
                  transition: "transform 160ms ease",
                  maxHeight: compact ? 276 : "58vh",
                  maxWidth: "100%",
                  borderRadius: 8,
                  cursor: compact && onOpenFullscreen ? "zoom-in" : imageZoom === 1 ? "zoom-in" : "zoom-out",
                }}
              />
            </div>
          </div>
        ) : (
          <div
            className="flex flex-col items-center justify-center gap-2 rounded-[12px] px-4 py-8 text-center"
            style={{
              background: run.error ? "rgba(220, 38, 38, 0.05)" : "var(--bg-subtle)",
              border: run.error
                ? "0.5px solid rgba(220, 38, 38, 0.24)"
                : "0.5px solid var(--edge-hairline)",
              color: run.error ? "#B91C1C" : "var(--ink-muted)",
            }}
          >
            {run.error ? <AlertCircle size={18} /> : <ImageIcon size={18} />}
            <span style={{ fontSize: 12.5, lineHeight: 1.5 }}>
              {run.error ? run.error : "未返回可展示的图片地址"}
            </span>
          </div>
        )}
        {run.outputText.trim() ? (
          <div
            className="rounded-[12px] p-3.5"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <StreamingMarkdown text={run.outputText} />
          </div>
        ) : null}
      </div>
    );
  }

  if (isCodeArtifact) {
    const hasAnyArtifact = Boolean(effectivePreviewHtml || hasCodeDiff || run.outputText.trim());
    if (run.error && !hasAnyArtifact) {
      return (
        <div
          className="flex items-start gap-2 rounded-[10px] px-3.5 py-3"
          style={{
            background: "rgba(220, 38, 38, 0.06)",
            border: "0.5px solid rgba(220, 38, 38, 0.24)",
            fontSize: 12.5,
            lineHeight: 1.55,
            color: "#B91C1C",
          }}
        >
          <AlertCircle size={15} className="mt-0.5 shrink-0" />
          <span>{run.error}</span>
        </div>
      );
    }

    return (
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            className="inline-flex items-center rounded-[9px] p-0.5"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {effectivePreviewHtml ? (
              <button
                type="button"
                onClick={() => setCodeTab("preview")}
                className="tp-press rounded-[7px] px-2.5 py-1 transition-colors"
                style={{
                  fontSize: 11.5,
                  fontWeight: codeTab === "preview" ? 500 : 400,
                  background: codeTab === "preview" ? "var(--bg-card)" : "transparent",
                  color: codeTab === "preview" ? "var(--ink-primary)" : "var(--ink-secondary)",
                }}
              >
                在线预览
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setCodeTab("source")}
              className="tp-press rounded-[7px] px-2.5 py-1 transition-colors"
              style={{
                fontSize: 11.5,
                fontWeight: codeTab === "source" ? 500 : 400,
                background: codeTab === "source" ? "var(--bg-card)" : "transparent",
                color: codeTab === "source" ? "var(--ink-primary)" : "var(--ink-secondary)",
              }}
            >
              代码 / Diff
            </button>
            <button
              type="button"
              onClick={() => setCodeTab("notes")}
              className="tp-press rounded-[7px] px-2.5 py-1 transition-colors"
              style={{
                fontSize: 11.5,
                fontWeight: codeTab === "notes" ? 500 : 400,
                background: codeTab === "notes" ? "var(--bg-card)" : "transparent",
                color: codeTab === "notes" ? "var(--ink-primary)" : "var(--ink-secondary)",
              }}
            >
              执行说明
            </button>
          </div>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="tp-press inline-flex items-center gap-1 rounded-[8px] px-2.5 py-1 transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              fontSize: 11.5,
              color: "var(--ink-secondary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? "已复制" : "复制源码"}</span>
          </button>
        </div>

        {run.error ? (
          <div
            className="flex items-start gap-2 rounded-[9px] px-3 py-2"
            style={{
              background: "rgba(220, 38, 38, 0.06)",
              border: "0.5px solid rgba(220, 38, 38, 0.22)",
              fontSize: 12,
              color: "#B91C1C",
            }}
          >
            <AlertCircle size={13.5} className="mt-0.5 shrink-0" />
            <span>{run.error}</span>
          </div>
        ) : null}

        {codeTab === "preview" && effectivePreviewHtml ? (
          <div
            className="overflow-hidden rounded-[12px]"
            style={{
              background: "#ffffff",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <iframe
              sandbox="allow-scripts allow-forms allow-modals"
              srcDoc={effectivePreviewHtml}
              title={run.title || "代码在线预览"}
              className="w-full border-0"
              style={{ height: compact ? 360 : "64vh", background: "#ffffff" }}
            />
          </div>
        ) : codeTab === "source" ? (
          <div
            className="flex flex-col gap-3 overflow-y-auto"
            style={{ maxHeight: compact ? 360 : "64vh" }}
          >
            {hasCodeDiff && run.codeDiff ? (
              <div className="flex flex-col gap-1.5">
                <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                  工作区变更 Diff
                </span>
                <CodeDiffView diff={run.codeDiff} />
              </div>
            ) : null}
            {effectivePreviewHtml ? (
              <pre
                className="font-mono-code overflow-x-auto rounded-[10px] p-3 text-[12px] leading-[1.6]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-primary)",
                  margin: 0,
                }}
              >
                <code>{effectivePreviewHtml}</code>
              </pre>
            ) : !hasCodeDiff && run.outputText.trim() ? (
              <pre
                className="font-mono-code overflow-x-auto rounded-[10px] p-3 text-[12px] leading-[1.6]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-primary)",
                  margin: 0,
                }}
              >
                <code>{run.outputText}</code>
              </pre>
            ) : !hasCodeDiff ? (
              <div className="py-6 text-center" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                暂无代码输出
              </div>
            ) : null}
          </div>
        ) : (
          <div
            className="flex flex-col gap-3 overflow-y-auto"
            style={{ maxHeight: compact ? 360 : "64vh" }}
          >
            {run.stepsLog.length > 0 ? (
              <div
                className="flex flex-col gap-1.5 rounded-[10px] px-3 py-2.5"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                {run.stepsLog.map((step) => (
                  <div key={step.id} className="flex items-start gap-2" style={{ fontSize: 11.5 }}>
                    <span className="mt-0.5 shrink-0">
                      {step.status === "failed" ? (
                        <AlertCircle size={11.5} style={{ color: "#B91C1C" }} />
                      ) : (
                        <Check size={11.5} style={{ color: "#15803D" }} />
                      )}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                      <span style={{ fontWeight: 500, color: "var(--ink-primary)" }}>{step.label}</span>
                      {step.detail ? (
                        <span style={{ color: "var(--ink-muted)" }}>{step.detail}</span>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
            {run.outputText.trim() ? (
              <div
                className="rounded-[12px] p-4"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <StreamingMarkdown text={run.outputText} />
              </div>
            ) : (
              <div className="py-6 text-center" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                暂无执行说明
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // Default: text Markdown reader
  return (
    <div className="flex flex-col gap-2.5">
      {!compact ? (
        <div className="flex items-center justify-end">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="tp-press inline-flex items-center gap-1 rounded-[8px] px-2.5 py-1 transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              fontSize: 11.5,
              color: "var(--ink-secondary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? "已复制" : "复制全文"}</span>
          </button>
        </div>
      ) : null}
      {run.error ? (
        <div
          className="flex items-start gap-2 rounded-[10px] px-3.5 py-2.5"
          style={{
            background: "rgba(220, 38, 38, 0.06)",
            border: "0.5px solid rgba(220, 38, 38, 0.22)",
            fontSize: 12.5,
            lineHeight: 1.5,
            color: "#B91C1C",
          }}
        >
          <AlertCircle size={14} className="mt-0.5 shrink-0" />
          <span>{run.error}</span>
        </div>
      ) : null}
      {run.outputText.trim() ? (
        <div
          className="overflow-y-auto rounded-[12px] p-4"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
            maxHeight: compact ? 340 : undefined,
          }}
        >
          <StreamingMarkdown text={run.outputText} />
        </div>
      ) : !run.error ? (
        <div
          className="rounded-[12px] p-5 text-center"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
            fontSize: 12.5,
            color: "var(--ink-muted)",
          }}
        >
          （空输出）
        </div>
      ) : null}
    </div>
  );
}

export function ArenaV2Workspace({
  engineStatuses,
  selectableModels,
  skills,
  currentUser,
}: ArenaV2WorkspaceProps) {
  const realUserName = currentUser?.name?.trim() || "我";
  const realUserAvatarUrl = currentUser?.avatarUrl ?? undefined;
  // Build clean connected models list (fall back to all selectable models if none marked available)
  const modelOptions = useMemo<ArenaV2ModelOption[]>(() => {
    const map = new Map<string, ArenaV2ModelOption>();
    for (const item of selectableModels) {
      const key = `${item.engine}::${item.model.toLowerCase()}`;
      if (!map.has(key)) map.set(key, item);
    }
    for (const eng of engineStatuses) {
      const list =
        eng.models && eng.models.length > 0
          ? eng.models
          : eng.defaultModel
            ? [{ id: eng.defaultModel, label: eng.defaultModelLabel || eng.defaultModel }]
            : [];
      for (const m of list) {
        const key = `${eng.engine}::${m.id.toLowerCase()}`;
        if (!map.has(key)) {
          map.set(key, {
            id: `eng_${eng.engine}_${m.id}`,
            engine: eng.engine,
            model: m.id,
            label: m.label || m.id,
            vendor: eng.label || eng.engine,
            available: eng.available,
            accountProfileId: eng.activeAccountId ?? null,
          });
        }
      }
    }
    const all = Array.from(map.values());
    const connected = all.filter((m) => m.available);
    const pool = connected.length > 0 ? connected : all;
    return pool.sort((a, b) => {
      if (a.available !== b.available) return a.available ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
  }, [engineStatuses, selectableModels]);

  // Sessions & history
  const [sessions, setSessions] = useState<ArenaV2Session[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [activeSession, setActiveSession] = useState<ArenaV2Session | null>(null);

  // Setup state (starts from 0: empty contestants & empty judges)
  const [contestants, setContestants] = useState<DraftContestant[]>([]);
  const [judges, setJudges] = useState<DraftJudge[]>([]);
  const [mediaKind, setMediaKind] = useState<ArenaMediaKind>("text");
  const [prompt, setPrompt] = useState("");
  const [starting, setStarting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [workflowModalContestantId, setWorkflowModalContestantId] = useState<string | null>(null);
  const [skillSearch, setSkillSearch] = useState("");

  // Running phase UI state
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [zoomedPaneId, setZoomedPaneId] = useState<string | null>(null);
  const [approvingIds, setApprovingIds] = useState<Record<string, boolean>>({});
  const [stoppingIds, setStoppingIds] = useState<Record<string, boolean>>({});

  // Judging phase UI state
  const [expandedBlindCardId, setExpandedBlindCardId] = useState<string | null>(null);
  const [viewerContestantId, setViewerContestantId] = useState<string | null>(null);
  const [humanDraftScores, setHumanDraftScores] = useState<Record<string, number>>({});
  const [humanDraftComments, setHumanDraftComments] = useState<Record<string, string>>({});
  const [submittingHuman, setSubmittingHuman] = useState(false);
  const [revealing, setRevealing] = useState(false);

  // Revealed settlement phase UI state
  const [activeSettlementJudgeIds, setActiveSettlementJudgeIds] = useState<string[]>([]);
  const [removedSettlementJudgeIds, setRemovedSettlementJudgeIds] = useState<string[]>([]);

  const loadSessions = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const list = await desktopApi.fetchArenaV2Sessions();
      setSessions(list);
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  // Poll active session every 1.2s while running or judging
  useEffect(() => {
    if (!activeSession) return;
    if (activeSession.phase !== "running" && activeSession.phase !== "judging") return;

    let cancelled = false;
    const poll = async () => {
      const fresh = await desktopApi.fetchArenaV2Session(activeSession.id);
      if (cancelled || !fresh) return;
      setActiveSession(fresh);
      setSessions((prev) => {
        const idx = prev.findIndex((s) => s.id === fresh.id);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = fresh;
          return next;
        }
        return [fresh, ...prev];
      });
    };

    const interval = window.setInterval(() => {
      void poll();
    }, 1200);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [activeSession?.id, activeSession?.phase]);

  // Smooth 1s ticking clock during running phase
  useEffect(() => {
    if (activeSession?.phase !== "running") return;
    setNowTick(Date.now());
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [activeSession?.id, activeSession?.phase]);

  // Reset settlement judge selection & human drafts when switching sessions
  const activeSessionId = activeSession?.id ?? null;
  const activeSessionPhase = activeSession?.phase ?? null;
  useEffect(() => {
    if (!activeSession) return;
    setActiveSettlementJudgeIds(activeSession.judges.map((j) => j.id));
    setRemovedSettlementJudgeIds([]);
  }, [activeSessionId, activeSessionPhase === "revealed"]);

  useEffect(() => {
    if (!activeSession) return;
    setZoomedPaneId(null);
    setExpandedBlindCardId(null);
    setViewerContestantId(null);
    // Pre-populate human draft scores from existing scores if any
    const humanJudge = activeSession.judges.find((j) => j.kind === "human");
    const nextScores: Record<string, number> = {};
    const nextComments: Record<string, string> = {};
    if (humanJudge) {
      for (const sc of activeSession.scores) {
        if (sc.judgeId === humanJudge.id) {
          nextScores[sc.contestantId] = sc.score;
          nextComments[sc.contestantId] = sc.comment;
        }
      }
    }
    setHumanDraftScores(nextScores);
    setHumanDraftComments(nextComments);
  }, [activeSessionId]);

  // Escape closes modals or pane zoom
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (workflowModalContestantId) setWorkflowModalContestantId(null);
        else if (viewerContestantId) setViewerContestantId(null);
        else if (zoomedPaneId) setZoomedPaneId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [workflowModalContestantId, viewerContestantId, zoomedPaneId]);

  // Setup mutations
  const collectUsedCodenames = (): Set<string> => {
    const used = new Set<string>();
    for (const c of contestants) used.add(c.codename);
    for (const j of judges) used.add(j.codename);
    return used;
  };

  const handleAddContestant = () => {
    if (contestants.length >= 12) return;
    const used = collectUsedCodenames();
    const persona = generateRandomPersona(used);
    const defaultOpt = modelOptions[contestants.length % Math.max(1, modelOptions.length)];
    setContestants((prev) => [
      ...prev,
      {
        id: makeUid("cont"),
        codename: persona.codename,
        avatarColor: persona.avatarColor,
        avatarShape: persona.avatarShape,
        engine: defaultOpt?.engine ?? "openai",
        model: defaultOpt?.model ?? "gpt-4o",
        accountProfileId: defaultOpt?.accountProfileId ?? null,
        effortLevel: "medium",
        useSystemPrompt: false,
        workflow: defaultWorkflowConfig(),
      },
    ]);
  };

  const handleRerollContestantPersona = (id: string) => {
    const used = collectUsedCodenames();
    const persona = generateRandomPersona(used);
    setContestants((prev) =>
      prev.map((c) =>
        c.id === id
          ? {
              ...c,
              codename: persona.codename,
              avatarColor: persona.avatarColor,
              avatarShape: persona.avatarShape,
            }
          : c,
      ),
    );
  };

  const handleUpdateContestant = (id: string, patch: Partial<DraftContestant>) => {
    setContestants((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  };

  const handleUpdateContestantWorkflow = (id: string, patch: Partial<ArenaContestantWorkflowConfig>) => {
    setContestants((prev) =>
      prev.map((c) => (c.id === id ? { ...c, workflow: { ...c.workflow, ...patch } } : c)),
    );
  };

  const handleToggleContestantSkill = (id: string, skillId: string) => {
    setContestants((prev) =>
      prev.map((c) => {
        if (c.id !== id) return c;
        const curr = c.workflow.skillIds ?? [];
        const next = curr.includes(skillId) ? curr.filter((x) => x !== skillId) : [...curr, skillId];
        return { ...c, workflow: { ...c.workflow, skillIds: next } };
      }),
    );
  };

  const handleRemoveContestant = (id: string) => {
    setContestants((prev) => prev.filter((c) => c.id !== id));
    if (workflowModalContestantId === id) {
      setWorkflowModalContestantId(null);
    }
  };

  const hasHumanJudgeInDraft = judges.some((j) => j.kind === "human");

  const handleAddJudge = (kind: "human" | "ai") => {
    if (judges.length >= 8) return;
    if (kind === "human" && hasHumanJudgeInDraft) return;
    if (kind === "human") {
      setJudges((prev) => [
        ...prev,
        {
          id: makeUid("jdg_me"),
          codename: realUserName,
          avatarColor: "",
          avatarShape: "",
          kind: "human",
          effortLevel: "medium",
        },
      ]);
      return;
    }
    const used = collectUsedCodenames();
    const persona = generateRandomPersona(used);
    const defaultOpt = modelOptions[0];
    setJudges((prev) => [
      ...prev,
      {
        id: makeUid("jdg_ai"),
        codename: persona.codename,
        avatarColor: persona.avatarColor,
        avatarShape: persona.avatarShape,
        kind: "ai",
        engine: defaultOpt?.engine ?? "openai",
        model: defaultOpt?.model ?? "gpt-4o",
        accountProfileId: defaultOpt?.accountProfileId ?? null,
        effortLevel: "high",
      },
    ]);
  };

  const handleRerollJudgePersona = (id: string) => {
    const used = collectUsedCodenames();
    const persona = generateRandomPersona(used);
    setJudges((prev) =>
      prev.map((j) =>
        j.id === id
          ? {
              ...j,
              codename: persona.codename,
              avatarColor: persona.avatarColor,
              avatarShape: persona.avatarShape,
            }
          : j,
      ),
    );
  };

  const handleUpdateJudge = (id: string, patch: Partial<DraftJudge>) => {
    setJudges((prev) => prev.map((j) => (j.id === id ? { ...j, ...patch } : j)));
  };

  const handleRemoveJudge = (id: string) => {
    setJudges((prev) => prev.filter((j) => j.id !== id));
  };

  const handleStartArena = async () => {
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt) {
      setErrorMsg("请输入本轮竞技题目或提示词。");
      return;
    }
    if (contestants.length === 0) {
      setErrorMsg("请至少添加一位参赛选手。");
      return;
    }
    setErrorMsg(null);
    setStarting(true);

    try {
      const payloadContestants: ArenaContestantSpec[] = contestants.map((c) => ({
        id: c.id,
        codename: c.codename.trim() || "Nova",
        avatarColor: c.avatarColor,
        avatarShape: c.avatarShape,
        engine: c.engine,
        model: c.model,
        effortLevel: c.effortLevel,
        useSystemPrompt: c.useSystemPrompt,
        workflow: c.useSystemPrompt ? c.workflow : null,
      }));

      const payloadJudges: ArenaJudgeSpec[] = judges.map((j) => ({
        id: j.id,
        codename: j.kind === "human" ? realUserName : j.codename.trim() || "Judge",
        avatarColor: j.kind === "human" ? "" : j.avatarColor,
        avatarShape: j.kind === "human" ? "" : j.avatarShape,
        kind: j.kind,
        ...(j.kind === "ai"
          ? {
              engine: j.engine ?? modelOptions[0]?.engine ?? "openai",
              model: j.model ?? modelOptions[0]?.model ?? "gpt-4o",
              effortLevel: j.effortLevel,
            }
          : {}),
      }));

      const res = await desktopApi.createArenaV2Session({
        prompt: cleanPrompt,
        mediaKind,
        contestants: payloadContestants,
        judges: payloadJudges,
      });

      if (!res.ok || !res.session) {
        setErrorMsg(res.error || "启动竞技失败，请检查已连接的模型引擎状态。");
        return;
      }

      setActiveSession(res.session);
      setSessions((prev) => [res.session!, ...prev.filter((s) => s.id !== res.session!.id)]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "启动竞技失败");
    } finally {
      setStarting(false);
    }
  };

  const handleApproveContestant = async (sessionId: string, contestantId: string) => {
    setApprovingIds((prev) => ({ ...prev, [contestantId]: true }));
    try {
      const res = await desktopApi.approveArenaV2Contestant(sessionId, contestantId);
      if (res.ok && res.session) {
        setActiveSession(res.session);
      }
    } finally {
      setApprovingIds((prev) => ({ ...prev, [contestantId]: false }));
    }
  };

  const handleStopContestant = async (sessionId: string, contestantId: string) => {
    setStoppingIds((prev) => ({ ...prev, [contestantId]: true }));
    try {
      const res = await desktopApi.stopArenaV2Contestant(sessionId, contestantId);
      if (res.ok && res.session) {
        setActiveSession(res.session);
        setSessions((prev) => prev.map((s) => (s.id === res.session!.id ? res.session! : s)));
      }
    } finally {
      setStoppingIds((prev) => ({ ...prev, [contestantId]: false }));
    }
  };

  const handleSubmitHumanScores = async () => {
    if (!activeSession) return;
    const scoreItems = activeSession.contestants
      .map((c) => {
        const val = humanDraftScores[c.id];
        if (typeof val !== "number" || !Number.isFinite(val)) return null;
        return {
          contestantId: c.id,
          score: val,
          comment: (humanDraftComments[c.id] ?? "").trim(),
        };
      })
      .filter((x): x is { contestantId: string; score: number; comment: string } => Boolean(x));

    if (scoreItems.length === 0) return;
    setSubmittingHuman(true);
    try {
      const res = await desktopApi.submitArenaV2HumanScores(activeSession.id, scoreItems);
      if (res.ok && res.session) {
        setActiveSession(res.session);
        setSessions((prev) => prev.map((s) => (s.id === res.session!.id ? res.session! : s)));
      }
    } finally {
      setSubmittingHuman(false);
    }
  };

  const handleRevealNow = async () => {
    if (!activeSession) return;
    setRevealing(true);
    try {
      const res = await desktopApi.revealArenaV2Session(activeSession.id);
      if (res.ok && res.session) {
        setActiveSession(res.session);
        setSessions((prev) => prev.map((s) => (s.id === res.session!.id ? res.session! : s)));
      }
    } finally {
      setRevealing(false);
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    const ok = await desktopApi.deleteArenaV2Session(sessionId);
    if (!ok) return;
    setSessions((prev) => prev.filter((s) => s.id !== sessionId));
    if (activeSession?.id === sessionId) {
      setActiveSession(null);
    }
  };

  // Helper to lookup model label
  const lookupModelLabel = useCallback(
    (modelSlug: string, engine?: string): string => {
      const found = modelOptions.find(
        (m) => m.model.toLowerCase() === modelSlug.toLowerCase() && (!engine || m.engine === engine),
      );
      if (found) return found.label;
      const loose = modelOptions.find((m) => m.model.toLowerCase() === modelSlug.toLowerCase());
      return loose?.label ?? modelSlug;
    },
    [modelOptions],
  );

  // Derived settlement leaderboard (sorted dynamically by selected judges)
  const revealedLeaderboard = useMemo(() => {
    if (!activeSession || activeSession.phase !== "revealed") return [];
    const selectedSet = new Set(activeSettlementJudgeIds);
    const items = activeSession.contestants.map((contestant, originalIdx) => {
      const run = activeSession.runs[contestant.id];
      const matchingScores = activeSession.scores.filter(
        (s) => s.contestantId === contestant.id && selectedSet.has(s.judgeId),
      );
      const avg =
        matchingScores.length > 0
          ? matchingScores.reduce((acc, s) => acc + s.score, 0) / matchingScores.length
          : null;
      return {
        contestant,
        originalIdx,
        slot: slotLetter(originalIdx),
        run,
        matchingScores,
        avgScore: avg,
      };
    });

    items.sort((a, b) => {
      if (a.avgScore !== null && b.avgScore !== null && b.avgScore !== a.avgScore) {
        return b.avgScore - a.avgScore;
      }
      if (a.avgScore !== null && b.avgScore === null) return -1;
      if (a.avgScore === null && b.avgScore !== null) return 1;
      return a.originalIdx - b.originalIdx;
    });
    return items;
  }, [activeSession, activeSettlementJudgeIds]);

  const humanJudgeInActive = activeSession?.judges.find((j) => j.kind === "human") ?? null;
  const humanJudgeSubmitted = humanJudgeInActive
    ? activeSession?.judgeStatuses[humanJudgeInActive.id] === "done"
    : false;
  const allSubmissionsScoredByHuman =
    Boolean(activeSession) &&
    activeSession!.contestants.every((c) => typeof humanDraftScores[c.id] === "number");

  // Full-screen viewer context
  const viewerIndex = activeSession
    ? activeSession.contestants.findIndex((c) => c.id === viewerContestantId)
    : -1;
  const viewerContestant =
    activeSession && viewerIndex >= 0 ? activeSession.contestants[viewerIndex] ?? null : null;
  const viewerRun =
    activeSession && viewerContestant ? activeSession.runs[viewerContestant.id] : undefined;
  const isViewerBlind = activeSession?.phase === "judging";

  const splitGridClass = useMemo(() => {
    const count = activeSession?.contestants.length ?? 2;
    if (zoomedPaneId) return "grid-cols-1";
    if (count <= 1) return "grid-cols-1";
    if (count === 2) return "grid-cols-1 lg:grid-cols-2";
    if (count === 3) return "grid-cols-1 md:grid-cols-2 xl:grid-cols-3";
    return "grid-cols-1 md:grid-cols-2 xl:grid-cols-4";
  }, [activeSession?.contestants.length, zoomedPaneId]);

  return (
    <div className="flex flex-col gap-5">
      {/* Top Arena Workspace Control Strip */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-4 py-3"
        style={{
          background: "var(--bg-card)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex min-w-0 items-center gap-3">
          {activeSession ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setActiveSession(null);
                  setContestants([]);
                  setJudges([]);
                  setPrompt("");
                  setErrorMsg(null);
                  setZoomedPaneId(null);
                  setViewerContestantId(null);
                  setWorkflowModalContestantId(null);
                }}
                className="tp-press inline-flex items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  fontSize: 12,
                  fontWeight: 500,
                  color: "var(--ink-primary)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <ChevronLeft size={13} />
                <span>新建竞技</span>
              </button>
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5"
                style={{
                  fontSize: 11.5,
                  fontWeight: 500,
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-primary)",
                }}
              >
                <span
                  className={cn(
                    "inline-block h-1.5 w-1.5 rounded-full",
                    activeSession.phase === "running" || activeSession.phase === "judging"
                      ? "animate-pulse"
                      : "",
                  )}
                  style={{
                    background:
                      activeSession.phase === "revealed"
                        ? "#16A34A"
                        : activeSession.phase === "judging"
                          ? "#D97706"
                          : "var(--ink-primary)",
                  }}
                />
                <span>
                  {activeSession.phase === "running"
                    ? "分屏执行中"
                    : activeSession.phase === "judging"
                      ? "盲评验收中"
                      : "已揭晓结算"}
                </span>
              </span>
              <span
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                style={{
                  fontSize: 11.5,
                  fontWeight: 400,
                  color: "var(--ink-secondary)",
                  background: "var(--bg-subtle)",
                }}
              >
                <MediaKindIcon kind={activeSession.mediaKind} size={11.5} />
                <span>{formatMediaKindLabel(activeSession.mediaKind)}</span>
              </span>
              <span
                className="truncate"
                style={{
                  fontSize: 12.5,
                  fontWeight: 400,
                  color: "var(--ink-secondary)",
                  maxWidth: 440,
                }}
                title={activeSession.prompt}
              >
                {activeSession.prompt}
              </span>
            </>
          ) : (
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <span style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                  多模型盲测竞技场
                </span>
                <span
                  className="rounded-full px-2 py-0.5"
                  style={{
                    fontSize: 11,
                    fontWeight: 400,
                    background: "var(--bg-subtle)",
                    color: "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  10 分制 · 分屏盲评
                </span>
              </div>
              <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
                自由搭配原生模型与 3pace 工作流选手，实时分屏执行、匿名卡片评审与灵活多评委结算
              </span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setHistoryOpen((v) => !v);
              if (!historyOpen) void loadSessions();
            }}
            className="tp-press inline-flex items-center gap-1.5 rounded-[9px] px-3 py-1.5 transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              fontSize: 12,
              fontWeight: historyOpen ? 500 : 400,
              background: historyOpen ? "var(--bg-subtle)" : "transparent",
              color: "var(--ink-primary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <History size={13} />
            <span>历史记录</span>
            {sessions.length > 0 ? (
              <span
                className="tp-tabular rounded-full px-1.5"
                style={{
                  fontSize: 10.5,
                  background: "var(--bg-subtle)",
                  color: "var(--ink-secondary)",
                }}
              >
                {sessions.length}
              </span>
            ) : null}
          </button>
        </div>
      </div>

      {/* Collapsible History Strip */}
      {historyOpen ? (
        <section
          className="flex flex-col gap-2.5 rounded-[14px] p-4"
          style={{
            background: "var(--bg-card)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex items-center justify-between">
            <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
              最近盲测竞技记录
            </span>
            <button
              type="button"
              onClick={() => void loadSessions()}
              className="tp-press inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-[var(--bg-hover)]"
              style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}
            >
              <RefreshCw size={11.5} className={loadingHistory ? "animate-spin" : ""} />
              <span>刷新</span>
            </button>
          </div>

          {sessions.length === 0 ? (
            <div className="py-5 text-center" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
              暂无盲测竞技记录
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
              {sessions.slice(0, 12).map((s) => {
                const selected = activeSession?.id === s.id;
                return (
                  <div
                    key={s.id}
                    className="group flex items-center justify-between gap-2 rounded-[11px] px-3 py-2.5 transition-colors"
                    style={{
                      background: selected ? "var(--bg-subtle)" : "var(--bg-card)",
                      border: selected
                        ? "1px solid var(--ink-primary)"
                        : "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveSession(s);
                        setHistoryOpen(false);
                      }}
                      className="flex min-w-0 flex-1 flex-col gap-1 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{
                            background:
                              s.phase === "revealed"
                                ? "#16A34A"
                                : s.phase === "judging"
                                  ? "#D97706"
                                  : "var(--ink-primary)",
                          }}
                        />
                        <span
                          className="truncate"
                          style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}
                        >
                          {s.prompt}
                        </span>
                      </div>
                      <div
                        className="flex flex-wrap items-center gap-2"
                        style={{ fontSize: 11, color: "var(--ink-muted)" }}
                      >
                        <span>{formatMediaKindLabel(s.mediaKind)}</span>
                        <span>·</span>
                        <span>{s.contestants.length} 选手</span>
                        <span>·</span>
                        <span>{s.judges.length} 评委</span>
                        <span>·</span>
                        <span>{formatTimeAgo(s.createdAt)}</span>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteSession(s.id)}
                      className="tp-press inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md opacity-60 transition-opacity hover:bg-[var(--bg-hover)] hover:opacity-100"
                      style={{ color: "var(--ink-muted)" }}
                      aria-label="删除记录"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : null}

      {/* ================================================================= */}
      {/* PHASE 1: MINIMALIST SETUP VIEW                                    */}
      {/* ================================================================= */}
      {!activeSession ? (
        <div className="mx-auto flex w-full max-w-[1160px] flex-col gap-5">
          {/* 1. Contestants Card */}
          <section
            className="flex flex-col gap-3.5 rounded-[15px] p-5"
            style={{
              background: "var(--bg-card)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 style={{ margin: 0, fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                  参赛选手
                </h3>
                <span
                  className="tp-tabular rounded-full px-2 py-0.5"
                  style={{
                    fontSize: 11,
                    background: "var(--bg-subtle)",
                    color: "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {contestants.length} 位
                </span>
                <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                  从零自由添加选手，可按需开启系统提示词定制 3pace 工作流
                </span>
              </div>
              <Button
                size="xs"
                variant="secondary"
                disabled={contestants.length >= 12}
                onClick={handleAddContestant}
              >
                <Plus size={12.5} />
                <span>添加选手</span>
              </Button>
            </div>

            {contestants.length === 0 ? (
              <div
                className="flex flex-col items-center justify-center gap-2.5 rounded-[12px] py-8"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px dashed var(--edge-hairline)",
                }}
              >
                <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                  暂无参赛选手，点击添加开始组建你的盲测阵容
                </span>
                <Button size="xs" variant="primary" onClick={handleAddContestant}>
                  <Plus size={12} />
                  <span>添加选手</span>
                </Button>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {contestants.map((c) => {
                  const brandSlug = resolveBrandSlug(c.model, c.engine);
                  const modelLabel = lookupModelLabel(c.model, c.engine);
                  const selectedSkillCount = c.workflow.skillIds?.length ?? 0;
                  return (
                    <div
                      key={c.id}
                      className="flex flex-col gap-3 rounded-[13px] p-3.5 transition-colors"
                      style={{
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      {/* Card Top Row: Avatar + English Name + Reroll + Delete */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <BotAvatar
                            bot={{
                              id: c.id,
                              name: c.codename,
                              avatarShape: c.avatarShape,
                              avatarColor: c.avatarColor,
                            }}
                            size={26}
                            staticOnly
                            bleed={false}
                          />
                          <span
                            className="truncate"
                            style={{
                              fontSize: 13.5,
                              fontWeight: 500,
                              color: "var(--ink-primary)",
                            }}
                          >
                            {c.codename}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRerollContestantPersona(c.id)}
                            className="tp-press inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md opacity-55 transition-opacity hover:bg-[var(--bg-hover)] hover:opacity-100"
                            style={{ color: "var(--ink-secondary)" }}
                            title="随机更换英文代号与形象"
                            aria-label="随机更换英文代号与形象"
                          >
                            <Dices size={11.5} />
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleRemoveContestant(c.id)}
                          className="tp-press inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-hover)]"
                          style={{ color: "var(--ink-muted)" }}
                          aria-label="移除选手"
                        >
                          <Trash2 size={12.5} />
                        </button>
                      </div>

                      {/* Model Selector */}
                      <div className="flex items-center gap-2">
                        <BrandLogo slug={brandSlug} name={modelLabel} size={22} iconSize={13} />
                        <select
                          value={`${c.engine}::${c.model}`}
                          onChange={(e) => {
                            const [eng, ...rest] = e.target.value.split("::");
                            const mod = rest.join("::");
                            const matched = modelOptions.find(
                              (o) => o.engine === eng && o.model === mod,
                            );
                            handleUpdateContestant(c.id, {
                              engine: (eng as AiEngineId) || c.engine,
                              model: mod || c.model,
                              accountProfileId: matched?.accountProfileId ?? null,
                            });
                          }}
                          className="tp-input min-w-0 flex-1"
                          style={{ height: 30, fontSize: 12 }}
                        >
                          {modelOptions.map((opt) => (
                            <option key={`${opt.engine}::${opt.model}`} value={`${opt.engine}::${opt.model}`}>
                              {opt.label} ({opt.vendor || opt.engine})
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Thinking Effort */}
                      <div className="flex items-center justify-between gap-2">
                        <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-secondary)" }}>
                          思考强度
                        </span>
                        <div className="flex items-center gap-1">
                          {EFFORT_OPTIONS.map((opt) => {
                            const active = c.effortLevel === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() => handleUpdateContestant(c.id, { effortLevel: opt.value })}
                                className="tp-press rounded-[6px] px-2 py-0.5 transition-colors"
                                style={{
                                  fontSize: 11,
                                  fontWeight: active ? 500 : 400,
                                  background: active ? "var(--ink-primary)" : "var(--bg-card)",
                                  color: active ? "var(--bg-card)" : "var(--ink-secondary)",
                                  border: active
                                    ? "0.5px solid var(--ink-primary)"
                                    : "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* System Prompt Switch */}
                      <div
                        className="flex items-center justify-between gap-2 pt-2.5"
                        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                      >
                        <div className="flex items-center gap-1.5">
                          <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}>
                            系统提示词
                          </span>
                          <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                            {c.useSystemPrompt ? "3pace 工作流" : "原生模式"}
                          </span>
                        </div>
                        <Switch
                          checked={c.useSystemPrompt}
                          onChange={(next) => handleUpdateContestant(c.id, { useSystemPrompt: next })}
                        />
                      </div>

                      {/* Compact 1-Line Workflow Summary + Modal Trigger */}
                      {c.useSystemPrompt ? (
                        <div
                          className="flex items-center justify-between gap-2 rounded-[9px] px-2.5 py-2"
                          style={{
                            background: "var(--bg-card)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <span
                            className="truncate"
                            style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-secondary)" }}
                            title={`工作流配置 · 技能 (已选 ${selectedSkillCount}) · ${formatWorkModeLabel(c.workflow.workMode)}`}
                          >
                            工作流配置 · 技能 (已选 {selectedSkillCount}) ·{" "}
                            {formatWorkModeLabel(c.workflow.workMode)}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setSkillSearch("");
                              setWorkflowModalContestantId(c.id);
                            }}
                            className="tp-press inline-flex shrink-0 items-center gap-1 rounded-[7px] px-2 py-1 transition-colors hover:bg-[var(--bg-hover)]"
                            style={{
                              fontSize: 11,
                              fontWeight: 500,
                              color: "var(--ink-primary)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            <SlidersHorizontal size={11} />
                            <span>配置工作流</span>
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 2. Judges Card */}
          <section
            className="flex flex-col gap-3.5 rounded-[15px] p-5"
            style={{
              background: "var(--bg-card)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 style={{ margin: 0, fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                  评审评委
                </h3>
                <span
                  className="tp-tabular rounded-full px-2 py-0.5"
                  style={{
                    fontSize: 11,
                    background: "var(--bg-subtle)",
                    color: "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {judges.length} 位
                </span>
                <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                  {hasHumanJudgeInDraft
                    ? "含自己参与评审：全部完成后等你盲评打分，再统一揭晓"
                    : judges.length > 0
                      ? "纯 AI 评审：全部 AI 评委打分完成后自动揭晓与结算"
                      : "按需添加自己或 AI 评委"}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                {!hasHumanJudgeInDraft ? (
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={judges.length >= 8}
                    onClick={() => handleAddJudge("human")}
                  >
                    <User size={12} />
                    <span>添加自己为评委</span>
                  </Button>
                ) : null}
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={judges.length >= 8}
                  onClick={() => handleAddJudge("ai")}
                >
                  <Plus size={12.5} />
                  <span>添加 AI 评委</span>
                </Button>
              </div>
            </div>

            {judges.length === 0 ? (
              <div
                className="rounded-[11px] px-4 py-4 text-center"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px dashed var(--edge-hairline)",
                  fontSize: 12,
                  color: "var(--ink-muted)",
                }}
              >
                未配置评委时，所有选手完成后将直接揭晓作品结果。你也可以随时添加自己或 AI 评委。
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {judges.map((j) => {
                  const isHuman = j.kind === "human";
                  const brandSlug = !isHuman ? resolveBrandSlug(j.model ?? "", j.engine) : "";
                  const modelLabel = !isHuman ? lookupModelLabel(j.model ?? "", j.engine) : "";

                  return (
                    <div
                      key={j.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-[11px] px-3.5 py-2.5"
                      style={{
                        background: "var(--bg-card)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <div className="flex flex-wrap items-center gap-2.5">
                        {isHuman ? (
                          <>
                            <PersonAvatar
                              name={realUserName}
                              avatarUrl={realUserAvatarUrl}
                              size={26}
                            />
                            <div className="flex items-center gap-1.5">
                              <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                                {realUserName}
                              </span>
                              <span
                                className="rounded-full px-2 py-0.5"
                                style={{
                                  fontSize: 10.5,
                                  fontWeight: 500,
                                  background: "var(--bg-subtle)",
                                  color: "var(--ink-secondary)",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                自己
                              </span>
                            </div>
                          </>
                        ) : (
                          <>
                            <BotAvatar
                              bot={{
                                id: j.id,
                                name: j.codename,
                                avatarShape: j.avatarShape,
                                avatarColor: j.avatarColor,
                              }}
                              size={26}
                              staticOnly
                              bleed={false}
                            />
                            <div className="flex items-center gap-1">
                              <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                                {j.codename}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleRerollJudgePersona(j.id)}
                                className="tp-press inline-flex h-5 w-5 items-center justify-center rounded-md opacity-55 hover:bg-[var(--bg-hover)] hover:opacity-100"
                                style={{ color: "var(--ink-secondary)" }}
                                title="随机更换评委代号与形象"
                                aria-label="随机更换评委代号与形象"
                              >
                                <Dices size={11.5} />
                              </button>
                            </div>
                          </>
                        )}

                        {!isHuman ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <div className="flex items-center gap-1.5">
                              <BrandLogo slug={brandSlug} name={modelLabel} size={20} iconSize={12} />
                              <select
                                value={`${j.engine ?? "openai"}::${j.model ?? ""}`}
                                onChange={(e) => {
                                  const [eng, ...rest] = e.target.value.split("::");
                                  const mod = rest.join("::");
                                  handleUpdateJudge(j.id, {
                                    engine: (eng as AiEngineId) || j.engine,
                                    model: mod || j.model,
                                  });
                                }}
                                className="tp-input"
                                style={{ height: 28, fontSize: 12, minWidth: 165 }}
                              >
                                {modelOptions.map((opt) => (
                                  <option
                                    key={`jm_${opt.engine}_${opt.model}`}
                                    value={`${opt.engine}::${opt.model}`}
                                  >
                                    {opt.label} ({opt.vendor || opt.engine})
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="flex items-center gap-1">
                              {EFFORT_OPTIONS.map((opt) => {
                                const active = j.effortLevel === opt.value;
                                return (
                                  <button
                                    key={opt.value}
                                    type="button"
                                    onClick={() => handleUpdateJudge(j.id, { effortLevel: opt.value })}
                                    className="tp-press rounded-[6px] px-2 py-0.5"
                                    style={{
                                      fontSize: 11,
                                      fontWeight: active ? 500 : 400,
                                      background: active ? "var(--ink-primary)" : "var(--bg-subtle)",
                                      color: active ? "var(--bg-card)" : "var(--ink-secondary)",
                                      border: "0.5px solid var(--edge-hairline)",
                                    }}
                                  >
                                    {opt.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        ) : (
                          <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                            人类盲评裁判（10 分制手动打分）
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => handleRemoveJudge(j.id)}
                        className="tp-press inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-hover)]"
                        style={{ color: "var(--ink-muted)" }}
                        aria-label="移除评委"
                      >
                        <X size={13.5} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 3. Topic & Media Kind Card */}
          <section
            className="flex flex-col gap-3.5 rounded-[15px] p-5"
            style={{
              background: "var(--bg-card)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 style={{ margin: 0, fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                选择题目与产物类型
              </h3>
              <div className="flex flex-wrap items-center gap-1.5">
                {MEDIA_KIND_OPTIONS.map((mk) => {
                  const active = mediaKind === mk.id;
                  return (
                    <button
                      key={mk.id}
                      type="button"
                      onClick={() => setMediaKind(mk.id)}
                      className="tp-press inline-flex items-center gap-1.5 rounded-full px-3 py-1 transition-colors"
                      style={{
                        fontSize: 12,
                        fontWeight: active ? 500 : 400,
                        background: active ? "var(--ink-primary)" : "var(--bg-subtle)",
                        color: active ? "var(--bg-card)" : "var(--ink-secondary)",
                        border: active
                          ? "0.5px solid var(--ink-primary)"
                          : "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <MediaKindIcon kind={mk.id} size={12.5} />
                      <span>{mk.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Quick Preset Topic Chips */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span style={{ fontSize: 11.5, color: "var(--ink-muted)", marginRight: 2 }}>
                精选预设：
              </span>
              {PRESET_TOPICS[mediaKind].map((preset) => (
                <button
                  key={preset.title}
                  type="button"
                  onClick={() => setPrompt(preset.prompt)}
                  className="tp-press rounded-full px-2.5 py-1 transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    fontSize: 11.5,
                    fontWeight: 400,
                    background: "var(--bg-subtle)",
                    color: "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {preset.title}
                </button>
              ))}
            </div>

            <textarea
              value={prompt}
              onChange={(e) => {
                setPrompt(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void handleStartArena();
                }
              }}
              rows={4}
              placeholder={
                MEDIA_KIND_OPTIONS.find((m) => m.id === mediaKind)?.hint ??
                "输入你想测试的题目或任务描述…"
              }
              className="tp-input w-full resize-y"
              style={{
                padding: "12px 14px",
                fontSize: 13.5,
                lineHeight: 1.6,
                minHeight: 104,
              }}
            />

            {errorMsg ? (
              <div
                className="flex items-center gap-2 rounded-[9px] px-3 py-2"
                style={{
                  background: "rgba(220, 38, 38, 0.06)",
                  border: "0.5px solid rgba(220, 38, 38, 0.22)",
                  fontSize: 12,
                  color: "#B91C1C",
                }}
              >
                <AlertCircle size={13.5} />
                <span>{errorMsg}</span>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                共 {contestants.length} 位选手分屏并行 · {judges.length} 位评委（⌘ + Enter 快速开始）
              </span>
              <Button
                size="md"
                variant="primary"
                disabled={starting || contestants.length === 0 || !prompt.trim()}
                onClick={() => void handleStartArena()}
              >
                {starting ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Play size={13.5} />
                )}
                <span>{starting ? "正在启动分屏竞技…" : "开始竞技"}</span>
              </Button>
            </div>
          </section>
        </div>
      ) : null}

      {/* ================================================================= */}
      {/* PHASE 2: LIVE SPLIT-SCREEN EXECUTION VIEW                         */}
      {/* ================================================================= */}
      {activeSession && activeSession.phase === "running" ? (
        <div className="flex flex-col gap-4">
          {/* Progress Summary Bar */}
          {(() => {
            const doneCount = activeSession.contestants.filter((c) => {
              const st = activeSession.runs[c.id]?.status;
              return st === "done" || st === "failed";
            }).length;
            const awaitingCount = activeSession.contestants.filter(
              (c) => activeSession.runs[c.id]?.status === "awaiting_approval",
            ).length;
            return (
              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] px-4 py-2.5"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                  fontSize: 12,
                  color: "var(--ink-secondary)",
                }}
              >
                <div className="flex items-center gap-3">
                  <Loader2 size={13} className="animate-spin" style={{ color: "var(--ink-primary)" }} />
                  <span style={{ fontWeight: 500, color: "var(--ink-primary)" }}>
                    已完成 {doneCount} / {activeSession.contestants.length}
                  </span>
                  {awaitingCount > 0 ? (
                    <span
                      className="rounded-full px-2 py-0.5"
                      style={{
                        fontSize: 11,
                        fontWeight: 500,
                        background: "rgba(217, 119, 6, 0.12)",
                        color: "#B45309",
                      }}
                    >
                      {awaitingCount} 位等待审批
                    </span>
                  ) : null}
                </div>
                <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                  全部选手完成后自动隐藏身份并进入盲评验收阶段
                </span>
              </div>
            );
          })()}

          {/* Split-Screen Panes */}
          <div className={cn("grid gap-3.5", splitGridClass)}>
            {activeSession.contestants
              .filter((c) => !zoomedPaneId || zoomedPaneId === c.id)
              .map((c) => {
                const run = activeSession.runs[c.id];
                const status = run?.status ?? "pending";
                const liveMs =
                  status === "running" || status === "awaiting_approval"
                    ? Math.max(run?.durationMs ?? 0, run?.startedAt ? nowTick - run.startedAt : 0)
                    : run?.durationMs ?? 0;
                const isZoomed = zoomedPaneId === c.id;
                const resolvedMedia = resolveArenaMediaUrl(run?.mediaUrl);

                return (
                  <article
                    key={c.id}
                    className="flex flex-col overflow-hidden rounded-[14px]"
                    style={{
                      background: "var(--bg-card)",
                      border:
                        status === "awaiting_approval"
                          ? "1px solid rgba(217, 119, 6, 0.5)"
                          : "0.5px solid var(--edge-hairline)",
                      minHeight: isZoomed ? 560 : 440,
                      maxHeight: isZoomed ? "78vh" : 600,
                    }}
                  >
                    {/* Pane Header */}
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5"
                      style={{
                        borderBottom: "0.5px solid var(--edge-hairline)",
                        background: "var(--bg-card)",
                      }}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <BotAvatar
                          bot={{
                            id: c.id,
                            name: c.codename,
                            avatarShape: c.avatarShape,
                            avatarColor: c.avatarColor,
                          }}
                          size={24}
                          staticOnly
                          bleed={false}
                        />
                        <span
                          className="truncate"
                          style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
                        >
                          {c.codename}
                        </span>
                        <span
                          className="rounded-full px-2 py-0.5"
                          style={{
                            fontSize: 10.5,
                            fontWeight: 400,
                            background: "var(--bg-subtle)",
                            color: "var(--ink-secondary)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          {c.useSystemPrompt ? "工作流" : "原生"}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <div
                          className="tp-tabular flex items-center gap-2"
                          style={{ fontSize: 11, color: "var(--ink-muted)" }}
                        >
                          <span className="inline-flex items-center gap-1">
                            <Clock size={11} />
                            {formatTimerClock(liveMs)}
                          </span>
                          <span>{formatTokensCompact(run?.tokens ?? 0)}</span>
                          <span>{formatCostUsd(run?.estimatedUsd ?? 0)}</span>
                        </div>

                        <span
                          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                          style={{
                            fontSize: 10.5,
                            fontWeight: 500,
                            background:
                              status === "done"
                                ? "rgba(22, 163, 74, 0.10)"
                                : status === "awaiting_approval"
                                  ? "rgba(217, 119, 6, 0.12)"
                                  : status === "failed"
                                    ? "rgba(220, 38, 38, 0.10)"
                                    : "var(--bg-subtle)",
                            color:
                              status === "done"
                                ? "#15803D"
                                : status === "awaiting_approval"
                                  ? "#B45309"
                                  : status === "failed"
                                    ? "#B91C1C"
                                    : "var(--ink-secondary)",
                          }}
                        >
                          {status === "running" ? (
                            <Loader2 size={10} className="animate-spin" />
                          ) : status === "done" ? (
                            <Check size={10} />
                          ) : null}
                          <span>
                            {status === "done"
                              ? "已完成"
                              : status === "awaiting_approval"
                                ? "待审批"
                                : status === "failed"
                                  ? "失败"
                                  : "进行中"}
                          </span>
                        </span>

                        {status === "running" || status === "pending" || status === "awaiting_approval" ? (
                          <button
                            type="button"
                            disabled={Boolean(stoppingIds[c.id])}
                            onClick={() => void handleStopContestant(activeSession.id, c.id)}
                            className="tp-press inline-flex items-center gap-1 rounded-[7px] px-2 py-0.5 transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                            style={{
                              fontSize: 10.5,
                              fontWeight: 400,
                              color: "var(--ink-secondary)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                            title="提前结束此选手并收集当前已生成产物"
                          >
                            {stoppingIds[c.id] ? (
                              <Loader2 size={10} className="animate-spin" />
                            ) : (
                              <Square size={9} />
                            )}
                            <span>提前结束</span>
                          </button>
                        ) : null}

                        <button
                          type="button"
                          onClick={() => setZoomedPaneId(isZoomed ? null : c.id)}
                          className="tp-press inline-flex h-6 w-6 items-center justify-center rounded-md hover:bg-[var(--bg-hover)]"
                          style={{ color: "var(--ink-muted)" }}
                          title={isZoomed ? "恢复分屏" : "放大此分屏"}
                          aria-label={isZoomed ? "恢复分屏" : "放大此分屏"}
                        >
                          {isZoomed ? <Minimize2 size={12.5} /> : <Maximize2 size={12.5} />}
                        </button>
                      </div>
                    </div>

                    {/* Pane Body */}
                    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3.5">
                      {/* Inline Approval Gate Card */}
                      {status === "awaiting_approval" ? (
                        <div
                          className="flex flex-col gap-3 rounded-[12px] p-3.5"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid rgba(217, 119, 6, 0.45)",
                          }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <ShieldCheck size={14} style={{ color: "#B45309" }} />
                              <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                                执行方案待审批
                              </span>
                            </div>
                            <Button
                              size="xs"
                              variant="primary"
                              disabled={Boolean(approvingIds[c.id])}
                              onClick={() => void handleApproveContestant(activeSession.id, c.id)}
                            >
                              {approvingIds[c.id] ? (
                                <Loader2 size={12} className="animate-spin" />
                              ) : (
                                <Check size={12} />
                              )}
                              <span>批准继续执行</span>
                            </Button>
                          </div>
                          {run?.approvalNote ? (
                            <div
                              className="rounded-[9px] p-3"
                              style={{
                                background: "var(--bg-card)",
                                border: "0.5px solid var(--edge-hairline)",
                                fontSize: 12.5,
                              }}
                            >
                              <StreamingMarkdown text={run.approvalNote} />
                            </div>
                          ) : null}
                        </div>
                      ) : null}

                      {/* Live Steps Log Timeline */}
                      {run && run.stepsLog.length > 0 ? (
                        <div
                          className="flex flex-col gap-1.5 rounded-[10px] px-3 py-2.5"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          {run.stepsLog.map((step) => (
                            <div key={step.id} className="flex items-start gap-2" style={{ fontSize: 11.5 }}>
                              <span className="mt-0.5 shrink-0">
                                {step.status === "running" ? (
                                  <Loader2 size={11.5} className="animate-spin" style={{ color: "var(--ink-primary)" }} />
                                ) : step.status === "failed" ? (
                                  <AlertCircle size={11.5} style={{ color: "#B91C1C" }} />
                                ) : (
                                  <Check size={11.5} style={{ color: "#15803D" }} />
                                )}
                              </span>
                              <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                                <span style={{ fontWeight: 500, color: "var(--ink-primary)" }}>
                                  {step.label}
                                </span>
                                {step.detail ? (
                                  <span style={{ color: "var(--ink-muted)" }}>{step.detail}</span>
                                ) : null}
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : null}

                      {/* Live Media Preview if ready */}
                      {resolvedMedia && activeSession.mediaKind === "video" ? (
                        <AdaptiveVideoPlayer src={resolvedMedia} title={run?.title} compact />
                      ) : resolvedMedia && activeSession.mediaKind === "image" ? (
                        <div
                          className="flex items-center justify-center rounded-[10px] p-2"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <img
                            src={resolvedMedia}
                            alt={run?.title || c.codename}
                            style={{ maxHeight: 240, maxWidth: "100%", borderRadius: 8 }}
                          />
                        </div>
                      ) : null}

                      {/* Live Streaming Markdown Output */}
                      {run?.outputText ? (
                        <div className="min-w-0 flex-1">
                          <StreamingMarkdown text={run.outputText} isStreaming={status === "running"} />
                        </div>
                      ) : status === "running" ? (
                        <div
                          className="flex flex-1 items-center justify-center py-8"
                          style={{ fontSize: 12, color: "var(--ink-muted)" }}
                        >
                          等待模型输出…
                        </div>
                      ) : null}

                      {status === "failed" && run?.error ? (
                        <div
                          className="flex items-center gap-2 rounded-[9px] px-3 py-2"
                          style={{
                            background: "rgba(220, 38, 38, 0.06)",
                            border: "0.5px solid rgba(220, 38, 38, 0.22)",
                            fontSize: 12,
                            color: "#B91C1C",
                          }}
                        >
                          <AlertCircle size={13} />
                          <span>{run.error}</span>
                        </div>
                      ) : null}

                      {status === "done" ? (
                        <div
                          className="mt-auto flex items-center justify-between rounded-[9px] px-3 py-2"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                            fontSize: 11.5,
                            color: "var(--ink-secondary)",
                          }}
                        >
                          <span>已完成 · 等待其余选手完成后统一进入盲评</span>
                          <span className="tp-tabular">{formatDurationShort(liveMs)}</span>
                        </div>
                      ) : null}
                    </div>
                  </article>
                );
              })}
          </div>
        </div>
      ) : null}

      {/* ================================================================= */}
      {/* PHASE 3: BLIND JUDGING VIEW (STRICTLY ANONYMIZED)                 */}
      {/* ================================================================= */}
      {activeSession && activeSession.phase === "judging" ? (
        <div className="flex flex-col gap-5">
          {/* Top Judge Status Bar — ONLY Completion Status, NEVER Leaking Scores */}
          <section
            className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-4 py-3"
            style={{
              background: "var(--bg-card)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)", marginRight: 4 }}>
                评委状态
              </span>
              {activeSession.judges.map((j) => {
                const st = activeSession.judgeStatuses[j.id] ?? "pending";
                const isDone = st === "done";
                const isFailed = st === "failed";
                return (
                  <div
                    key={j.id}
                    className="inline-flex items-center gap-2 rounded-full px-3 py-1"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    {j.kind === "human" ? (
                      <PersonAvatar
                        name={realUserName}
                        avatarUrl={realUserAvatarUrl}
                        size={18}
                      />
                    ) : (
                      <BotAvatar
                        bot={{
                          id: j.id,
                          name: j.codename,
                          avatarShape: j.avatarShape,
                          avatarColor: j.avatarColor,
                        }}
                        size={18}
                        staticOnly
                        bleed={false}
                      />
                    )}
                    <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}>
                      {j.kind === "human" ? realUserName : j.codename}
                    </span>
                    <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                      {j.kind === "human" ? "自己" : "AI 评委"}
                    </span>
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5"
                      style={{
                        fontSize: 10.5,
                        fontWeight: 500,
                        background: isDone
                          ? "rgba(22, 163, 74, 0.12)"
                          : isFailed
                            ? "rgba(220, 38, 38, 0.10)"
                            : "var(--bg-card)",
                        color: isDone
                          ? "#15803D"
                          : isFailed
                            ? "#B91C1C"
                            : "var(--ink-secondary)",
                      }}
                    >
                      {isDone ? (
                        <Check size={10} />
                      ) : isFailed ? (
                        <AlertCircle size={10} />
                      ) : (
                        <span
                          className="inline-block h-1.5 w-1.5 animate-pulse rounded-full"
                          style={{ background: "#D97706" }}
                        />
                      )}
                      <span>
                        {isDone
                          ? "已完成"
                          : isFailed
                            ? "异常"
                            : j.kind === "human"
                              ? "待你打分"
                              : "评审中…"}
                      </span>
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center gap-2.5">
              {!humanJudgeInActive ? (
                <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                  所有 AI 评委完成后将自动揭晓
                </span>
              ) : null}
              <button
                type="button"
                disabled={revealing}
                onClick={() => void handleRevealNow()}
                className="tp-press inline-flex items-center gap-1 rounded-[8px] px-2.5 py-1 transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  fontSize: 11.5,
                  fontWeight: 400,
                  color: "var(--ink-secondary)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <Eye size={12} />
                <span>{revealing ? "揭晓中…" : "直接揭晓"}</span>
              </button>
            </div>
          </section>

          {/* Anonymized Blind Submission Cards Grid */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {activeSession.contestants.map((c, idx) => {
              const slot = slotLetter(idx);
              const run = activeSession.runs[c.id];
              const isWide = expandedBlindCardId === c.id;
              const currentScore = humanDraftScores[c.id];

              return (
                <article
                  key={c.id}
                  className={cn(
                    "flex flex-col overflow-hidden rounded-[15px] transition-colors",
                    isWide ? "md:col-span-2" : "",
                  )}
                  style={{
                    background: "var(--bg-card)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {/* Card Top — Strictly Anonymous */}
                  <div
                    className="flex items-center justify-between gap-2 px-4 py-3"
                    style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="shrink-0 rounded-full px-2.5 py-0.5"
                        style={{
                          fontSize: 11.5,
                          fontWeight: 500,
                          background: "var(--ink-primary)",
                          color: "var(--bg-card)",
                        }}
                      >
                        作品 {slot}
                      </span>
                      <span
                        className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5"
                        style={{
                          fontSize: 11,
                          background: "var(--bg-subtle)",
                          color: "var(--ink-secondary)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <MediaKindIcon kind={activeSession.mediaKind} size={11} />
                        <span>{formatMediaKindLabel(activeSession.mediaKind)}</span>
                      </span>
                      <span
                        className="truncate"
                        style={{
                          fontSize: 13,
                          fontWeight: 500,
                          color: "var(--ink-primary)",
                        }}
                        title={run?.title || `匿名作品 ${slot}`}
                      >
                        {run?.title || `匿名作品 ${slot}`}
                      </span>
                      {run?.status === "failed" ? (
                        <span
                          className="shrink-0 rounded-full px-2 py-0.5"
                          style={{
                            fontSize: 11,
                            background: "rgba(220, 38, 38, 0.08)",
                            color: "#B91C1C",
                          }}
                        >
                          执行失败
                        </span>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setExpandedBlindCardId(isWide ? null : c.id)}
                        className="tp-press inline-flex items-center gap-1 rounded-[8px] px-2.5 py-1 transition-colors hover:bg-[var(--bg-hover)]"
                        style={{
                          fontSize: 11.5,
                          fontWeight: 400,
                          color: "var(--ink-secondary)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <span>{isWide ? "双栏" : "宽屏"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewerContestantId(c.id)}
                        className="tp-press inline-flex items-center gap-1 rounded-[8px] px-2.5 py-1 transition-colors hover:bg-[var(--bg-hover)]"
                        style={{
                          fontSize: 11.5,
                          fontWeight: 400,
                          color: "var(--ink-primary)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <Maximize2 size={11.5} />
                        <span>全屏</span>
                      </button>
                    </div>
                  </div>

                  {/* Direct Front-and-Center Adaptive Artifact Preview */}
                  <div className="flex flex-1 flex-col gap-3 p-4">
                    <AdaptiveSubmissionBody
                      mediaKind={activeSession.mediaKind}
                      run={run}
                      compact
                      onOpenFullscreen={() => setViewerContestantId(c.id)}
                    />
                  </div>

                  {/* Human 10-Point Scoring Control */}
                  {humanJudgeInActive && !humanJudgeSubmitted ? (
                    <div
                      className="flex flex-col gap-2.5 px-4 py-3"
                      style={{
                        background: "var(--bg-subtle)",
                        borderTop: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                          我的评分（10 分制）
                        </span>
                        <span
                          className="tp-tabular"
                          style={{
                            fontSize: 14,
                            fontWeight: 500,
                            color: typeof currentScore === "number" ? "var(--ink-primary)" : "var(--ink-muted)",
                          }}
                        >
                          {typeof currentScore === "number" ? `${currentScore.toFixed(1)} / 10` : "未打分"}
                        </span>
                      </div>

                      <div className="flex items-center gap-3">
                        <input
                          type="range"
                          min={0}
                          max={10}
                          step={0.5}
                          value={typeof currentScore === "number" ? currentScore : 7.5}
                          onChange={(e) =>
                            setHumanDraftScores((prev) => ({
                              ...prev,
                              [c.id]: Number(e.target.value),
                            }))
                          }
                          className="flex-1 accent-[var(--ink-primary)]"
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-1">
                        {QUICK_SCORES.map((val) => {
                          const active = currentScore === val;
                          return (
                            <button
                              key={val}
                              type="button"
                              onClick={() =>
                                setHumanDraftScores((prev) => ({
                                  ...prev,
                                  [c.id]: val,
                                }))
                              }
                              className="tp-press tp-tabular rounded-[7px] px-2 py-0.5 transition-colors"
                              style={{
                                fontSize: 11,
                                fontWeight: active ? 500 : 400,
                                background: active ? "var(--ink-primary)" : "var(--bg-card)",
                                color: active ? "var(--bg-card)" : "var(--ink-secondary)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            >
                              {val.toFixed(1)}
                            </button>
                          );
                        })}
                      </div>

                      <input
                        type="text"
                        value={humanDraftComments[c.id] ?? ""}
                        onChange={(e) =>
                          setHumanDraftComments((prev) => ({
                            ...prev,
                            [c.id]: e.target.value,
                          }))
                        }
                        placeholder="写一句简短评语（可选）"
                        className="tp-input w-full"
                        style={{ height: 30, fontSize: 12 }}
                      />
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>

          {/* Human Submission Footer Bar */}
          {humanJudgeInActive ? (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-4 py-3"
              style={{
                background: "var(--bg-card)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              {humanJudgeSubmitted ? (
                <>
                  <div className="flex items-center gap-2" style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                    <Check size={14} style={{ color: "#15803D" }} />
                    <span>你已完成评分，正在等待其余 AI 评委评审完毕后自动揭晓…</span>
                  </div>
                  <Button size="xs" variant="secondary" disabled={revealing} onClick={() => void handleRevealNow()}>
                    立即揭晓
                  </Button>
                </>
              ) : (
                <>
                  <span className="tp-tabular" style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                    已打分{" "}
                    <strong style={{ fontWeight: 500, color: "var(--ink-primary)" }}>
                      {Object.keys(humanDraftScores).length} / {activeSession.contestants.length}
                    </strong>{" "}
                    件作品（完成全部作品评分后提交并揭晓选手身份）
                  </span>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={submittingHuman || !allSubmissionsScoredByHuman}
                    onClick={() => void handleSubmitHumanScores()}
                  >
                    {submittingHuman ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <Check size={13} />
                    )}
                    <span>提交我的评分并揭晓</span>
                  </Button>
                </>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* ================================================================= */}
      {/* PHASE 4: REVEALED & FLEXIBLE MULTI-JUDGE SETTLEMENT VIEW          */}
      {/* ================================================================= */}
      {activeSession && activeSession.phase === "revealed" ? (
        <div className="flex flex-col gap-5">
          {/* Top Flexible Multi-Judge Selector Bar */}
          <section
            className="flex flex-col gap-3 rounded-[15px] p-4"
            style={{
              background: "var(--bg-card)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-col gap-0.5">
                <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                  多评委灵活结算
                </span>
                <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                  可自由勾选或移除任意评委（支持移除全部 AI 评委仅保留自己的评分），榜单均分实时重算
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {humanJudgeInActive ? (
                  <button
                    type="button"
                    onClick={() => {
                      const aiIds = activeSession.judges
                        .filter((j) => j.kind !== "human")
                        .map((j) => j.id);
                      setRemovedSettlementJudgeIds(aiIds);
                      setActiveSettlementJudgeIds([humanJudgeInActive.id]);
                    }}
                    className="tp-press rounded-[8px] px-2.5 py-1 transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      fontSize: 11.5,
                      color: "var(--ink-primary)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    仅保留我的评分
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    setRemovedSettlementJudgeIds([]);
                    setActiveSettlementJudgeIds(activeSession.judges.map((j) => j.id));
                  }}
                  className="tp-press inline-flex items-center gap-1 rounded-[8px] px-2.5 py-1 transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    fontSize: 11.5,
                    color: "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <RotateCcw size={11.5} />
                  <span>恢复全部评委</span>
                </button>
              </div>
            </div>

            {activeSession.judges.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                本轮未配置评委，下方直接展示各选手揭晓后的身份与作品。
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {activeSession.judges
                  .filter((j) => !removedSettlementJudgeIds.includes(j.id))
                  .map((j) => {
                    const checked = activeSettlementJudgeIds.includes(j.id);
                    const brandSlug = j.kind === "ai" ? resolveBrandSlug(j.model ?? "", j.engine) : "";
                    const jModelLabel = j.kind === "ai" ? lookupModelLabel(j.model ?? "", j.engine) : "";

                    return (
                      <div
                        key={j.id}
                        className="inline-flex items-center gap-1.5 rounded-full py-1 pl-2.5 pr-1.5 transition-colors"
                        style={{
                          background: checked ? "var(--ink-primary)" : "var(--bg-subtle)",
                          color: checked ? "var(--bg-card)" : "var(--ink-secondary)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setActiveSettlementJudgeIds((prev) =>
                              prev.includes(j.id) ? prev.filter((x) => x !== j.id) : [...prev, j.id],
                            )
                          }
                          className="inline-flex items-center gap-1.5"
                        >
                          <span
                            className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-[4px]"
                            style={{
                              background: checked ? "var(--bg-card)" : "transparent",
                              color: checked ? "var(--ink-primary)" : "transparent",
                              border: checked
                                ? "0.5px solid var(--bg-card)"
                                : "0.5px solid var(--ink-muted)",
                            }}
                          >
                            <Check size={9.5} strokeWidth={2.5} />
                          </span>
                          {j.kind === "human" ? (
                            <PersonAvatar
                              name={realUserName}
                              avatarUrl={realUserAvatarUrl}
                              size={17}
                            />
                          ) : (
                            <BotAvatar
                              bot={{
                                id: j.id,
                                name: j.codename,
                                avatarShape: j.avatarShape,
                                avatarColor: j.avatarColor,
                              }}
                              size={17}
                              staticOnly
                              bleed={false}
                            />
                          )}
                          <span style={{ fontSize: 12, fontWeight: 500 }}>
                            {j.kind === "human" ? realUserName : j.codename}
                          </span>
                          {j.kind === "human" ? (
                            <span style={{ fontSize: 11, opacity: 0.78 }}>自己</span>
                          ) : (
                            <span className="inline-flex items-center gap-1" style={{ fontSize: 11, opacity: 0.82 }}>
                              <BrandLogo slug={brandSlug} name={jModelLabel} size={15} iconSize={9} />
                              <span>{jModelLabel}</span>
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRemovedSettlementJudgeIds((prev) => [...prev, j.id]);
                            setActiveSettlementJudgeIds((prev) => prev.filter((x) => x !== j.id));
                          }}
                          className="tp-press inline-flex h-5 w-5 items-center justify-center rounded-full opacity-70 transition-opacity hover:opacity-100"
                          title="从结算中移除此评委"
                          aria-label={`移除评委 ${j.codename}`}
                        >
                          <X size={11} />
                        </button>
                      </div>
                    );
                  })}
              </div>
            )}
          </section>

          {/* Revealed Leaderboard Cards */}
          <div className="flex flex-col gap-3.5">
            {revealedLeaderboard.map((entry, rankIdx) => {
              const { contestant: c, slot, run, matchingScores, avgScore } = entry;
              const brandSlug = resolveBrandSlug(c.model, c.engine);
              const modelLabel = lookupModelLabel(c.model, c.engine);
              const isWinner = rankIdx === 0 && avgScore !== null;

              return (
                <article
                  key={c.id}
                  className="flex flex-col gap-3.5 rounded-[15px] p-5"
                  style={{
                    background: "var(--bg-card)",
                    border: isWinner
                      ? "1px solid var(--ink-primary)"
                      : "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {/* Top Row: Rank + Real Identity + Prominent 10-Point Avg */}
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="flex min-w-0 items-start gap-3">
                      <span
                        className="tp-tabular mt-0.5 inline-flex h-7 min-w-7 items-center justify-center rounded-[8px] px-2"
                        style={{
                          fontSize: 12.5,
                          fontWeight: 500,
                          background: isWinner ? "var(--ink-primary)" : "var(--bg-subtle)",
                          color: isWinner ? "var(--bg-card)" : "var(--ink-secondary)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        #{rankIdx + 1}
                      </span>

                      <BotAvatar
                        bot={{
                          id: c.id,
                          name: c.codename,
                          avatarShape: c.avatarShape,
                          avatarColor: c.avatarColor,
                        }}
                        size={36}
                        staticOnly
                        bleed={false}
                      />

                      <div className="flex min-w-0 flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span style={{ fontSize: 14.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                            {c.codename}
                          </span>
                          <span
                            className="rounded-full px-2 py-0.5"
                            style={{
                              fontSize: 11,
                              background: "var(--bg-subtle)",
                              color: "var(--ink-muted)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            原 作品 {slot}
                          </span>
                          <div className="inline-flex items-center gap-1.5">
                            <BrandLogo slug={brandSlug} name={modelLabel} size={20} iconSize={12} />
                            <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                              {modelLabel}
                            </span>
                          </div>
                          <span
                            className="rounded-full px-2 py-0.5"
                            style={{
                              fontSize: 11,
                              background: "var(--bg-subtle)",
                              color: "var(--ink-secondary)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            思考 · {formatEffortLabel(c.effortLevel)}
                          </span>
                          <span
                            className="rounded-full px-2 py-0.5"
                            style={{
                              fontSize: 11,
                              background: c.useSystemPrompt ? "var(--ink-primary)" : "var(--bg-subtle)",
                              color: c.useSystemPrompt ? "var(--bg-card)" : "var(--ink-secondary)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            {c.useSystemPrompt
                              ? `3pace 工作流 · ${formatWorkModeLabel(c.workflow?.workMode)}`
                              : "原生模式"}
                          </span>
                        </div>

                        <div
                          className="tp-tabular flex flex-wrap items-center gap-2.5"
                          style={{ fontSize: 11.5, color: "var(--ink-muted)" }}
                        >
                          <span>标题：{run?.title || `作品 ${slot}`}</span>
                          <span>·</span>
                          <span>耗时 {formatDurationShort(run?.durationMs ?? 0)}</span>
                          <span>·</span>
                          <span>{formatTokensCompact(run?.tokens ?? 0)}</span>
                          <span>·</span>
                          <span>{formatCostUsd(run?.estimatedUsd ?? 0)}</span>
                          {c.useSystemPrompt && c.workflow ? (
                            <>
                              <span>·</span>
                              <span>
                                {formatExecutionStyleLabel(c.workflow.executionStyle)} / 验收{" "}
                                {formatVerificationModeLabel(c.workflow.verificationMode)}
                              </span>
                            </>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    {/* Prominent Computed Score & View Action */}
                    <div className="flex items-center gap-4">
                      <div className="flex flex-col items-end">
                        <div className="tp-tabular flex items-baseline gap-1">
                          <span
                            style={{
                              fontSize: 24,
                              fontWeight: 500,
                              color: "var(--ink-primary)",
                              lineHeight: 1,
                            }}
                          >
                            {avgScore !== null ? avgScore.toFixed(1) : "--"}
                          </span>
                          <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>/ 10</span>
                        </div>
                        <div
                          className="mt-1.5 h-1 w-20 overflow-hidden rounded-full"
                          style={{ background: "var(--bg-subtle)" }}
                        >
                          <div
                            style={{
                              height: "100%",
                              width: `${avgScore !== null ? Math.max(0, Math.min(100, avgScore * 10)) : 0}%`,
                              background: "var(--ink-primary)",
                              transition: "width 240ms ease",
                            }}
                          />
                        </div>
                      </div>

                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => setViewerContestantId(c.id)}
                      >
                        <Maximize2 size={12} />
                        <span>查看作品</span>
                      </Button>
                    </div>
                  </div>

                  {/* Individual Selected Judge Scores */}
                  {matchingScores.length > 0 ? (
                    <div
                      className="grid grid-cols-1 gap-2 pt-3 md:grid-cols-2 xl:grid-cols-3"
                      style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                    >
                      {matchingScores.map((sc) => {
                        const judge = activeSession.judges.find((j) => j.id === sc.judgeId);
                        if (!judge) return null;
                        return (
                          <div
                            key={`${sc.judgeId}_${sc.contestantId}`}
                            className="flex flex-col gap-1 rounded-[10px] px-3 py-2.5"
                            style={{
                              background: "var(--bg-subtle)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-1.5">
                                {judge.kind === "human" ? (
                                  <PersonAvatar
                                    name={realUserName}
                                    avatarUrl={realUserAvatarUrl}
                                    size={18}
                                  />
                                ) : (
                                  <BotAvatar
                                    bot={{
                                      id: judge.id,
                                      name: judge.codename,
                                      avatarShape: judge.avatarShape,
                                      avatarColor: judge.avatarColor,
                                    }}
                                    size={18}
                                    staticOnly
                                    bleed={false}
                                  />
                                )}
                                <span
                                  className="truncate"
                                  style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}
                                >
                                  {judge.kind === "human" ? realUserName : judge.codename}
                                </span>
                                <span style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                                  {judge.kind === "human"
                                    ? "自己"
                                    : lookupModelLabel(judge.model ?? "", judge.engine)}
                                </span>
                              </div>
                              <span
                                className="tp-tabular shrink-0"
                                style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
                              >
                                {sc.score.toFixed(1)}
                              </span>
                            </div>
                            {sc.comment ? (
                              <p
                                style={{
                                  margin: 0,
                                  fontSize: 11.5,
                                  fontWeight: 400,
                                  color: "var(--ink-secondary)",
                                  lineHeight: 1.5,
                                }}
                              >
                                {sc.comment}
                              </p>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div
                      className="pt-2.5"
                      style={{
                        borderTop: "0.5px solid var(--edge-hairline)",
                        fontSize: 12,
                        color: "var(--ink-muted)",
                      }}
                    >
                      当前所选评委暂无对此作品的评分
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* ================================================================= */}
      {/* FULL-SCREEN ADAPTIVE VIEWER MODAL (BLIND OR REVEALED)             */}
      {/* ================================================================= */}
      {activeSession && viewerContestant && typeof document !== "undefined"
        ? createPortal(
            <div
              className="app-no-drag fixed inset-0 z-[9999] flex items-center justify-center px-4 pb-5 pt-11 md:px-6"
              style={{
                background: "rgba(13, 13, 13, 0.56)",
                backdropFilter: "blur(6px)",
              }}
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) setViewerContestantId(null);
              }}
            >
              <div
                className="app-no-drag flex h-[88vh] w-full max-w-[1200px] flex-col overflow-hidden rounded-[16px]"
                style={{
                  background: "var(--bg-card)",
                  border: "0.5px solid var(--edge-hairline)",
                  boxShadow: "0 24px 64px rgba(0, 0, 0, 0.28)",
                }}
              >
                {/* Viewer Header */}
                <div
                  className="app-no-drag flex shrink-0 items-center justify-between gap-3 px-5 py-3.5"
                  style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
                {isViewerBlind ? (
                  <>
                    <span
                      className="rounded-full px-2.5 py-0.5"
                      style={{
                        fontSize: 12,
                        fontWeight: 500,
                        background: "var(--ink-primary)",
                        color: "var(--bg-card)",
                      }}
                    >
                      作品 {slotLetter(viewerIndex)}
                    </span>
                    <span
                      className="truncate"
                      style={{ fontSize: 14.5, fontWeight: 500, color: "var(--ink-primary)" }}
                    >
                      {viewerRun?.title || `匿名作品 ${slotLetter(viewerIndex)}`}
                    </span>
                  </>
                ) : (
                  <>
                    <BotAvatar
                      bot={{
                        id: viewerContestant.id,
                        name: viewerContestant.codename,
                        avatarShape: viewerContestant.avatarShape,
                        avatarColor: viewerContestant.avatarColor,
                      }}
                      size={26}
                      staticOnly
                      bleed={false}
                    />
                    <span style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                      {viewerContestant.codename}
                    </span>
                    <BrandLogo
                      slug={resolveBrandSlug(viewerContestant.model, viewerContestant.engine)}
                      name={lookupModelLabel(viewerContestant.model, viewerContestant.engine)}
                      size={20}
                      iconSize={12}
                    />
                    <span style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                      {lookupModelLabel(viewerContestant.model, viewerContestant.engine)}
                    </span>
                    <span style={{ color: "var(--ink-muted)" }}>·</span>
                    <span
                      className="truncate"
                      style={{ fontSize: 13, color: "var(--ink-secondary)" }}
                    >
                      {viewerRun?.title || `作品 ${slotLetter(viewerIndex)}`}
                    </span>
                  </>
                )}
              </div>

              <div className="app-no-drag flex shrink-0 items-center gap-1.5">
                {activeSession.contestants.length > 1 ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const prevIdx =
                          (viewerIndex - 1 + activeSession.contestants.length) %
                          activeSession.contestants.length;
                        const target = activeSession.contestants[prevIdx];
                        if (target) setViewerContestantId(target.id);
                      }}
                      className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-[8px] px-2 py-1 hover:bg-[var(--bg-hover)]"
                      style={{
                        fontSize: 11.5,
                        color: "var(--ink-secondary)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <ChevronLeft size={13} />
                      <span>上一个</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const nextIdx = (viewerIndex + 1) % activeSession.contestants.length;
                        const target = activeSession.contestants[nextIdx];
                        if (target) setViewerContestantId(target.id);
                      }}
                      className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-[8px] px-2 py-1 hover:bg-[var(--bg-hover)]"
                      style={{
                        fontSize: 11.5,
                        color: "var(--ink-secondary)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <span>下一个</span>
                      <ChevronRight size={13} />
                    </button>
                  </>
                ) : null}

                <button
                  type="button"
                  onClick={() => setViewerContestantId(null)}
                  className="app-no-drag tp-press inline-flex h-8 cursor-pointer items-center gap-1 rounded-[8px] px-2.5 hover:bg-[var(--bg-hover)]"
                  style={{
                    fontSize: 12,
                    fontWeight: 500,
                    color: "var(--ink-primary)",
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                  aria-label="关闭全屏查看"
                >
                  <X size={14} />
                  <span>关闭</span>
                </button>
              </div>
            </div>

            {/* Viewer Adaptive Content Area */}
            <div className="flex-1 overflow-y-auto p-5">
              <AdaptiveSubmissionBody mediaKind={activeSession.mediaKind} run={viewerRun} />
            </div>

            {/* In-Viewer Blind Scoring Footer when Human is Judging */}
            {isViewerBlind && humanJudgeInActive && !humanJudgeSubmitted ? (
              <div
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-3"
                style={{
                  background: "var(--bg-subtle)",
                  borderTop: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                    给「作品 {slotLetter(viewerIndex)}」打分：
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    {QUICK_SCORES.map((val) => {
                      const active = humanDraftScores[viewerContestant.id] === val;
                      return (
                        <button
                          key={val}
                          type="button"
                          onClick={() =>
                            setHumanDraftScores((prev) => ({
                              ...prev,
                              [viewerContestant.id]: val,
                            }))
                          }
                          className="tp-press tp-tabular rounded-[7px] px-2 py-1"
                          style={{
                            fontSize: 11.5,
                            fontWeight: active ? 500 : 400,
                            background: active ? "var(--ink-primary)" : "var(--bg-card)",
                            color: active ? "var(--bg-card)" : "var(--ink-secondary)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          {val.toFixed(1)}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <input
                  type="text"
                  value={humanDraftComments[viewerContestant.id] ?? ""}
                  onChange={(e) =>
                    setHumanDraftComments((prev) => ({
                      ...prev,
                      [viewerContestant.id]: e.target.value,
                    }))
                  }
                  placeholder="简短评语（可选）"
                  className="tp-input"
                  style={{ height: 30, fontSize: 12, minWidth: 220 }}
                />
              </div>
            ) : null}
          </div>
        </div>,
            document.body,
          )
        : null}

      {/* ================================================================= */}
      {/* COMPACT WORKFLOW CONFIGURATION MODAL                              */}
      {/* ================================================================= */}
      {(() => {
        const targetContestant = workflowModalContestantId
          ? contestants.find((c) => c.id === workflowModalContestantId) ?? null
          : null;
        if (!targetContestant || typeof document === "undefined") return null;

        const selectedSkillIds = targetContestant.workflow.skillIds ?? [];
        const q = skillSearch.trim().toLowerCase();
        const filteredSkills = q
          ? skills.filter(
              (sk) =>
                sk.name.toLowerCase().includes(q) ||
                (sk.description ?? "").toLowerCase().includes(q),
            )
          : skills;

        return createPortal(
          <div
            className="app-no-drag fixed inset-0 z-[9999] flex items-center justify-center p-4"
            style={{ background: "rgba(13, 13, 13, 0.48)", backdropFilter: "blur(4px)" }}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setWorkflowModalContestantId(null);
            }}
          >
            <div
              className="flex max-h-[85vh] w-full max-w-[600px] flex-col overflow-hidden rounded-[16px]"
              style={{
                background: "var(--bg-card)",
                border: "0.5px solid var(--edge-hairline)",
                boxShadow: "0 20px 56px rgba(0, 0, 0, 0.24)",
              }}
            >
              {/* Modal Header */}
              <div
                className="flex items-center justify-between gap-3 px-5 py-3.5"
                style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <BotAvatar
                    bot={{
                      id: targetContestant.id,
                      name: targetContestant.codename,
                      avatarShape: targetContestant.avatarShape,
                      avatarColor: targetContestant.avatarColor,
                    }}
                    size={24}
                    staticOnly
                    bleed={false}
                  />
                  <span style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                    {targetContestant.codename}
                  </span>
                  <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>3pace 工作流配置</span>
                </div>
                <button
                  type="button"
                  onClick={() => setWorkflowModalContestantId(null)}
                  className="tp-press inline-flex h-7 w-7 items-center justify-center rounded-[8px] hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--ink-secondary)" }}
                  aria-label="关闭工作流配置"
                >
                  <X size={15} />
                </button>
              </div>

              {/* Modal Body */}
              <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-5">
                {/* Searchable, Scrollable Compact Skill Picker */}
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}>
                      技能选择
                      <span
                        className="tp-tabular ml-1.5"
                        style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
                      >
                        已选 {selectedSkillIds.length} / {skills.length}
                      </span>
                    </span>
                    {selectedSkillIds.length > 0 ? (
                      <button
                        type="button"
                        onClick={() =>
                          handleUpdateContestantWorkflow(targetContestant.id, { skillIds: [] })
                        }
                        className="tp-press rounded-md px-1.5 py-0.5 hover:bg-[var(--bg-hover)]"
                        style={{ fontSize: 11, color: "var(--ink-muted)" }}
                      >
                        清空已选
                      </button>
                    ) : null}
                  </div>

                  {skills.length === 0 ? (
                    <div
                      className="rounded-[10px] px-3 py-4 text-center"
                      style={{
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                        fontSize: 12,
                        color: "var(--ink-muted)",
                      }}
                    >
                      当前工作区暂无可用技能，可在「技能」页添加后于此处勾选
                    </div>
                  ) : (
                    <>
                      <div className="relative">
                        <Search
                          size={13}
                          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
                          style={{ color: "var(--ink-muted)" }}
                        />
                        <input
                          type="text"
                          value={skillSearch}
                          onChange={(e) => setSkillSearch(e.target.value)}
                          placeholder="搜索技能名称或描述…"
                          className="tp-input w-full"
                          style={{ height: 30, paddingLeft: 28, fontSize: 12 }}
                        />
                      </div>

                      <div
                        className="flex max-h-[180px] flex-col divide-y overflow-y-auto rounded-[10px]"
                        style={{
                          background: "var(--bg-subtle)",
                          border: "0.5px solid var(--edge-hairline)",
                          borderColor: "var(--edge-hairline)",
                        }}
                      >
                        {filteredSkills.length === 0 ? (
                          <div
                            className="py-5 text-center"
                            style={{ fontSize: 12, color: "var(--ink-muted)" }}
                          >
                            未找到匹配的技能
                          </div>
                        ) : (
                          filteredSkills.map((sk) => {
                            const checked = selectedSkillIds.includes(sk.id);
                            return (
                              <button
                                key={sk.id}
                                type="button"
                                onClick={() =>
                                  handleToggleContestantSkill(targetContestant.id, sk.id)
                                }
                                className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                                style={{ borderColor: "var(--edge-hairline)" }}
                              >
                                <span
                                  className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px]"
                                  style={{
                                    background: checked ? "var(--ink-primary)" : "var(--bg-card)",
                                    color: checked ? "var(--bg-card)" : "transparent",
                                    border: checked
                                      ? "0.5px solid var(--ink-primary)"
                                      : "0.5px solid var(--edge-hairline)",
                                  }}
                                >
                                  <Check size={10} strokeWidth={2.5} />
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div
                                    className="truncate"
                                    style={{
                                      fontSize: 12,
                                      fontWeight: checked ? 500 : 400,
                                      color: "var(--ink-primary)",
                                    }}
                                  >
                                    {sk.name}
                                  </div>
                                  {sk.description ? (
                                    <div
                                      className="truncate"
                                      style={{ fontSize: 11, color: "var(--ink-muted)" }}
                                    >
                                      {sk.description}
                                    </div>
                                  ) : null}
                                </div>
                              </button>
                            );
                          })
                        )}
                      </div>
                    </>
                  )}
                </div>

                {/* 2-Column Compact Workflow Grid */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {/* Work Mode */}
                  <div className="flex flex-col gap-1.5">
                    <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                      工作方式
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {WORK_MODE_OPTIONS.map((opt) => {
                        const active = (targetContestant.workflow.workMode ?? "auto") === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() =>
                              handleUpdateContestantWorkflow(targetContestant.id, {
                                workMode: opt.value,
                              })
                            }
                            className="tp-press rounded-[7px] px-2 py-1"
                            style={{
                              fontSize: 11.5,
                              fontWeight: active ? 500 : 400,
                              background: active ? "var(--ink-primary)" : "var(--bg-subtle)",
                              color: active ? "var(--bg-card)" : "var(--ink-secondary)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Execution Style */}
                  <div className="flex flex-col gap-1.5">
                    <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                      执行方式
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {EXECUTION_STYLE_OPTIONS.map((opt) => {
                        const active =
                          (targetContestant.workflow.executionStyle ?? "auto") === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() =>
                              handleUpdateContestantWorkflow(targetContestant.id, {
                                executionStyle: opt.value,
                              })
                            }
                            className="tp-press rounded-[7px] px-2 py-1"
                            style={{
                              fontSize: 11.5,
                              fontWeight: active ? 500 : 400,
                              background: active ? "var(--ink-primary)" : "var(--bg-subtle)",
                              color: active ? "var(--bg-card)" : "var(--ink-secondary)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Spec Toggle */}
                  <div
                    className="flex items-center justify-between rounded-[9px] px-3 py-2"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-primary)" }}>
                      规格拆分
                    </span>
                    <Switch
                      checked={Boolean(targetContestant.workflow.specEnabled)}
                      onChange={(next) =>
                        handleUpdateContestantWorkflow(targetContestant.id, { specEnabled: next })
                      }
                    />
                  </div>

                  {/* Approval Toggle */}
                  <div
                    className="flex items-center justify-between rounded-[9px] px-3 py-2"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="flex flex-col">
                      <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-primary)" }}>
                        执行审批
                      </span>
                      <span style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                        执行前暂停交由你确认方案
                      </span>
                    </div>
                    <Switch
                      checked={Boolean(targetContestant.workflow.approvalRequired)}
                      onChange={(next) =>
                        handleUpdateContestantWorkflow(targetContestant.id, {
                          approvalRequired: next,
                        })
                      }
                    />
                  </div>

                  {/* Dispatch Effort */}
                  <div className="flex flex-col gap-1.5">
                    <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                      派单思考强度
                    </span>
                    <div className="flex items-center gap-1">
                      {EFFORT_OPTIONS.map((opt) => {
                        const active =
                          (targetContestant.workflow.dispatchEffort ?? "medium") === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() =>
                              handleUpdateContestantWorkflow(targetContestant.id, {
                                dispatchEffort: opt.value,
                              })
                            }
                            className="tp-press flex-1 rounded-[7px] py-1"
                            style={{
                              fontSize: 11.5,
                              fontWeight: active ? 500 : 400,
                              background: active ? "var(--ink-primary)" : "var(--bg-subtle)",
                              color: active ? "var(--bg-card)" : "var(--ink-secondary)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Verification Mode */}
                  <div className="flex flex-col gap-1.5">
                    <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                      验收方式
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {VERIFICATION_MODE_OPTIONS.map((opt) => {
                        const active =
                          (targetContestant.workflow.verificationMode ?? "basic") === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() =>
                              handleUpdateContestantWorkflow(targetContestant.id, {
                                verificationMode: opt.value,
                              })
                            }
                            className="tp-press rounded-[7px] px-2 py-1"
                            style={{
                              fontSize: 11.5,
                              fontWeight: active ? 500 : 400,
                              background: active ? "var(--ink-primary)" : "var(--bg-subtle)",
                              color: active ? "var(--bg-card)" : "var(--ink-secondary)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Verifier Model */}
                  <label className="flex flex-col gap-1.5 sm:col-span-2">
                    <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                      验收模型
                    </span>
                    <select
                      value={targetContestant.workflow.verifierModel ?? ""}
                      onChange={(e) =>
                        handleUpdateContestantWorkflow(targetContestant.id, {
                          verifierModel: e.target.value || null,
                        })
                      }
                      className="tp-input"
                      style={{ height: 30, fontSize: 12 }}
                    >
                      <option value="">跟随默认（同选手模型）</option>
                      {modelOptions.map((opt) => (
                        <option key={`v_${opt.engine}_${opt.model}`} value={opt.model}>
                          {opt.label} ({opt.vendor || opt.engine})
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>

              {/* Modal Footer */}
              <div
                className="flex items-center justify-end px-5 py-3"
                style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
              >
                <Button
                  size="xs"
                  variant="primary"
                  onClick={() => setWorkflowModalContestantId(null)}
                >
                  完成
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        );
      })()}
    </div>
  );
}
