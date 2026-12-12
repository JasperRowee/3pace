import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  ActionCardPayload,
  Bot,
  ChatAttachment,
  DocKind,
  FileContextCapsule,
  Friend,
  InterviewSession,
  LiveTaskCardPayload,
  Message,
  MessageDocRef,
  MessageReaction,
  SkillItem,
  SkillSharePayload,
  ThreadReadReceipt,
  ThreadSummary,
  WorkflowExecutionMode,
} from "@3pace/shared";
import {
  BotAvatar,
  FLUENT_EMOJI_PICKER_LIST,
  FluentEmoji,
  InteractiveUiCard,
  PersonAvatar,
  Switch,
  botInk,
  parseInteractiveUiSpec,
} from "@3pace/ui";
import {
  AlertCircle,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FileDiff,
  FileSpreadsheet,
  FileText,
  Forward,
  Globe,
  Image as ImageIcon,
  ListChecks,
  Loader2,
  Lock,
  Mail,
  Pause,
  Pin,
  Play,
  Repeat,
  Reply,
  Send,
  Shield,
  SlidersHorizontal,
  SmilePlus,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from "lucide-react";
import {
  appendAuthTokenToUrl,
  getAuthHeaders,
  resolveAuthedMediaUrl,
  type ResolveEmailCardPayload,
  type SubmitLoginCardPayload,
} from "../api.ts";
import { formatShortTime } from "../format.ts";
import { resolveMobileFileUrl } from "../lib/nativeShare.ts";
import { copyMobileFilesToClipboard } from "../lib/mobileClipboard.ts";
import { isTtsSupported, speakMessage } from "../lib/tts.ts";
import {
  formatBotPhaseWithActivity,
  getBotTurnPhaseDotColor,
  getBotTurnPhaseLabel,
  isBotTurnActive,
} from "../lib/botTurnPhase.ts";
import {
  MobileInterviewCard,
  type InterviewAnswerSubmission,
} from "./MobileInterviewCard.tsx";
import {
  isTaskCardConfirmed,
  MobileBlindResultCard,
  MobileLiveTaskCard,
  parseWaveStepTitle,
  type TaskCardActionResult,
} from "./MobileLiveTaskCard.tsx";

interface ProducedArtifactChip {
  key: string;
  kind: "file" | "diff" | "web";
  label: string;
  sublabel?: string;
  fileType?: "image" | "pdf" | "doc" | "sheet" | "code" | "file";
  attachment?: ChatAttachment;
  localFilePath?: string;
  docId?: string;
  diffText?: string;
  port?: number;
  webPath?: string;
  proxyPath?: string;
}

const LOCALHOST_URL_EXTRACT_RE = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1):(\d{4,5})(\/[^\s)`"'<>]*)?/gi;
const BLOCKED_PREVIEW_PORTS = new Set([19300, 19310]);

function classifyProducedFileType(
  name: string,
  mime?: string,
  kindHint?: string,
): ProducedArtifactChip["fileType"] {
  const lowerName = name.toLowerCase();
  const lowerMime = (mime ?? "").toLowerCase();
  const lowerKind = (kindHint ?? "").toLowerCase();
  if (lowerKind === "image" || lowerMime.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(lowerName)) {
    return "image";
  }
  if (lowerKind === "pdf" || lowerMime.includes("pdf") || lowerName.endsWith(".pdf")) {
    return "pdf";
  }
  if (lowerKind === "sheet" || /\.(csv|tsv|xlsx?|numbers)$/i.test(lowerName)) {
    return "sheet";
  }
  if (lowerKind === "code" || /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|c|cpp|h|css|scss|html|json|yaml|yml|toml|sh|sql)$/i.test(lowerName)) {
    return "code";
  }
  if (lowerKind === "doc" || /\.(md|markdown|txt|docx?|rtf)$/i.test(lowerName)) {
    return "doc";
  }
  return "file";
}

function extractProducedArtifactChips(
  chainMessages: Message[],
  chainAttachments: ChatAttachment[],
  bodyText: string,
): ProducedArtifactChip[] {
  const chips: ProducedArtifactChip[] = [];
  const seen = new Set<string>();

  const pushChip = (chip: ProducedArtifactChip) => {
    if (seen.has(chip.key)) return;
    seen.add(chip.key);
    chips.push(chip);
  };

  for (const cm of chainMessages) {
    const cmAny = cm as Message & {
      artifacts?: Array<Record<string, unknown>>;
      liveTaskCard?: (LiveTaskCardPayload & { files?: Array<unknown> }) | null;
    };

    // 1. msg.artifacts
    if (Array.isArray(cmAny.artifacts)) {
      for (const raw of cmAny.artifacts) {
        if (!raw || typeof raw !== "object") continue;
        const localFilePath =
          typeof raw.localFilePath === "string"
            ? raw.localFilePath.trim()
            : typeof raw.filePath === "string"
              ? raw.filePath.trim()
              : typeof raw.path === "string"
                ? raw.path.trim()
                : "";
        const docId = typeof raw.docId === "string" ? raw.docId.trim() : "";
        const rawTitle =
          typeof raw.title === "string" && raw.title.trim()
            ? raw.title.trim()
            : typeof raw.name === "string" && raw.name.trim()
              ? raw.name.trim()
              : localFilePath
                ? localFilePath.split("/").pop() || localFilePath
                : "";
        if (!rawTitle && !localFilePath && !docId) continue;
        const label = rawTitle || "产出文件";
        const diffText = typeof raw.diff === "string" && raw.diff.trim() ? raw.diff : undefined;
        const rawKind = typeof raw.kind === "string" ? raw.kind : "";
        const rawMime = typeof raw.mimeType === "string" ? raw.mimeType : "";
        const isDiff = Boolean(diffText) || rawKind === "diff" || rawMime === "text/x-diff" || /\.(diff|patch)$/i.test(label);
        const key = isDiff
          ? `diff:${localFilePath || label}`
          : `file:${docId || localFilePath || (typeof raw.id === "string" ? raw.id : label)}`;
        pushChip({
          key,
          kind: isDiff ? "diff" : "file",
          label,
          fileType: classifyProducedFileType(label, rawMime, rawKind),
          ...(localFilePath ? { localFilePath } : {}),
          ...(docId ? { docId } : {}),
          ...(diffText ? { diffText } : {}),
        });
      }
    }

    // 2. msg.liveTaskCard?.files
    const cardFiles = cmAny.liveTaskCard?.files;
    if (Array.isArray(cardFiles)) {
      for (const rawFile of cardFiles) {
        if (typeof rawFile === "string") {
          const p = rawFile.trim();
          if (!p) continue;
          const label = p.split("/").pop() || p;
          const isDiff = /\.(diff|patch)$/i.test(label);
          pushChip({
            key: `${isDiff ? "diff" : "file"}:${p}`,
            kind: isDiff ? "diff" : "file",
            label,
            fileType: classifyProducedFileType(label),
            localFilePath: p,
          });
          continue;
        }
        if (!rawFile || typeof rawFile !== "object") continue;
        const obj = rawFile as Record<string, unknown>;
        const localFilePath =
          typeof obj.path === "string"
            ? obj.path.trim()
            : typeof obj.filePath === "string"
              ? obj.filePath.trim()
              : typeof obj.localFilePath === "string"
                ? obj.localFilePath.trim()
                : "";
        const label =
          (typeof obj.title === "string" && obj.title.trim()) ||
          (typeof obj.name === "string" && obj.name.trim()) ||
          (localFilePath ? localFilePath.split("/").pop() || localFilePath : "");
        if (!label && !localFilePath) continue;
        const diffText = typeof obj.diff === "string" && obj.diff.trim() ? obj.diff : undefined;
        const additions = typeof obj.additions === "number" && obj.additions > 0 ? obj.additions : 0;
        const deletions = typeof obj.deletions === "number" && obj.deletions > 0 ? obj.deletions : 0;
        const status = typeof obj.status === "string" ? obj.status.toLowerCase() : "";
        const isDiff =
          Boolean(diffText) ||
          additions > 0 ||
          deletions > 0 ||
          status === "modified" ||
          status === "added" ||
          status === "deleted" ||
          /\.(diff|patch)$/i.test(label);
        const sublabel =
          additions > 0 || deletions > 0
            ? [additions > 0 ? `+${additions}` : "", deletions > 0 ? `-${deletions}` : ""].filter(Boolean).join(" ")
            : undefined;
        pushChip({
          key: `${isDiff ? "diff" : "file"}:${localFilePath || label}`,
          kind: isDiff ? "diff" : "file",
          label: label || "代码变更",
          ...(sublabel ? { sublabel } : {}),
          fileType: classifyProducedFileType(label),
          ...(localFilePath ? { localFilePath } : {}),
          ...(diffText ? { diffText } : {}),
        });
      }
    }
  }

  // 3. msg.attachments (chainAttachments)
  for (const att of chainAttachments) {
    const label = (att.name || "").trim() || (att.localPath ? att.localPath.split("/").pop() || "附件" : "附件");
    const isDiff =
      att.mimeType === "text/x-diff" ||
      att.mimeType === "text/x-patch" ||
      /\.(diff|patch)$/i.test(label);
    const key = `${isDiff ? "diff" : "file"}:${att.localPath || att.id || att.url || label}`;
    pushChip({
      key,
      kind: isDiff ? "diff" : "file",
      label,
      fileType: classifyProducedFileType(label, att.mimeType, att.kind),
      attachment: att,
      ...(att.localPath ? { localFilePath: att.localPath } : {}),
      ...(isDiff && att.textPreview ? { diffText: att.textPreview } : {}),
    });
  }

  // 4. Localhost preview URLs in text (http://localhost:<port> or http://127.0.0.1:<port>)
  const combinedTexts = [bodyText, ...chainMessages.map((m) => m.text ?? "")].join("\n");
  LOCALHOST_URL_EXTRACT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LOCALHOST_URL_EXTRACT_RE.exec(combinedTexts)) !== null) {
    const port = Number(m[1]);
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || BLOCKED_PREVIEW_PORTS.has(port)) {
      continue;
    }
    const rawPath = (m[2] ?? "/").replace(/[.,;:!?)\]}，。；：！？]+$/, "") || "/";
    const normalizedPath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
    const proxyPath = `/api/mobile/localhost-preview/${port}${normalizedPath}`;
    const shortLabel =
      normalizedPath !== "/" && normalizedPath.length <= 24
        ? `预览 localhost:${port}${normalizedPath}`
        : `预览 localhost:${port}`;
    pushChip({
      key: `web:${port}${normalizedPath}`,
      kind: "web",
      label: shortLabel,
      port,
      webPath: normalizedPath,
      proxyPath,
    });
  }

  return chips;
}

const QUICK_FLUENT_REACTION_EMOJIS = FLUENT_EMOJI_PICKER_LIST.slice(0, 6);

const LEGACY_EMOJI_MAP: Record<string, string> = {
  thumbs_up: "👍",
  heart: "❤️",
  laugh: "😂",
  fire: "🔥",
  party: "🎉",
  clap: "👏",
  mind_blown: "🤯",
  eyes: "👀",
  pray: "🙏",
  hundred: "💯",
  thinking: "🤔",
  sparkles: "✨",
  rocket: "🚀",
  zap: "⚡",
  muscle: "💪",
  handshake: "🤝",
};

function normalizeNativeEmoji(raw: string): string {
  const key = (raw ?? "").trim();
  return LEGACY_EMOJI_MAP[key] ?? key;
}

const STOPPED_GENERATION_MARKER = "（已手动停止生成）";
const DIGEST_TOOLS_HEADER_RE = /^\s*\[digest\]\s*[·•|/-]?\s*tools?\s*[:：]\s*([^\n]+)(?:\r?\n+|$)/i;

interface RecordedToolCall {
  id: string;
  name: string;
  summary?: string;
  status: "running" | "done";
}

interface RecordedTraceStep {
  id: string;
  kind: "thinking" | "narration" | "trace";
  label: string;
  text: string;
}

type MessageWithTraceFields = Message & {
  toolCalls?: RecordedToolCall[];
  traceSteps?: Array<
    | string
    | {
        id?: string;
        kind?: string;
        title?: string;
        label?: string;
        text?: string;
        summary?: string;
        content?: string;
      }
  >;
  thinkingSteps?: Array<
    | string
    | {
        id?: string;
        kind?: string;
        title?: string;
        label?: string;
        text?: string;
        summary?: string;
        content?: string;
      }
  >;
  narrationSteps?: Array<string | { id?: string; text?: string; summary?: string }>;
  narrationSegments?: Array<string | { id?: string; text?: string; summary?: string }>;
  preToolTexts?: string[];
  intermediateTexts?: string[];
  thinking?: string | null;
  reasoning?: string | null;
};

const INLINE_THINK_TAG_RE = /<(?:thinking|thought)>([\s\S]*?)<\/(?:thinking|thought)>/gi;

function extractTraceStepsFromMessage(msg: Message): RecordedTraceStep[] {
  const ext = msg as MessageWithTraceFields;
  const out: RecordedTraceStep[] = [];
  const pushItem = (
    raw: unknown,
    fallbackKind: RecordedTraceStep["kind"],
    fallbackLabel: string,
    idx: number,
  ) => {
    if (typeof raw === "string") {
      const trimmed = (raw ?? "").trim();
      if (trimmed) {
        out.push({ id: `${fallbackKind}-${idx}`, kind: fallbackKind, label: fallbackLabel, text: trimmed });
      }
      return;
    }
    if (!raw || typeof raw !== "object") return;
    const obj = raw as Record<string, unknown>;
    const text = String(obj.text ?? obj.content ?? obj.summary ?? "").trim();
    const title = String(obj.title ?? obj.label ?? "").trim();
    if (!text && !title) return;
    const rawKind = String(obj.kind ?? "").toLowerCase();
    const kind: RecordedTraceStep["kind"] =
      rawKind.includes("think") || rawKind.includes("reason")
        ? "thinking"
        : rawKind.includes("narrat") || rawKind.includes("draft") || rawKind.includes("interim")
          ? "narration"
          : fallbackKind;
    const label =
      title || (kind === "thinking" ? "思考" : kind === "narration" ? "过程说明" : fallbackLabel);
    out.push({
      id: typeof obj.id === "string" && obj.id ? obj.id : `${kind}-${idx}`,
      kind,
      label,
      text: text || title,
    });
  };

  if (typeof ext.thinking === "string" && ext.thinking.trim()) {
    pushItem(ext.thinking, "thinking", "思考", out.length);
  }
  if (typeof ext.reasoning === "string" && ext.reasoning.trim()) {
    pushItem(ext.reasoning, "thinking", "思考", out.length);
  }
  if (Array.isArray(ext.thinkingSteps)) {
    ext.thinkingSteps.forEach((item, i) => pushItem(item, "thinking", "思考", out.length + i));
  }
  if (Array.isArray(ext.traceSteps)) {
    ext.traceSteps.forEach((item, i) => pushItem(item, "trace", "过程说明", out.length + i));
  }
  if (Array.isArray(ext.narrationSteps)) {
    ext.narrationSteps.forEach((item, i) => pushItem(item, "narration", "过程说明", out.length + i));
  }
  if (Array.isArray(ext.narrationSegments)) {
    ext.narrationSegments.forEach((item, i) => pushItem(item, "narration", "过程说明", out.length + i));
  }
  if (Array.isArray(ext.preToolTexts)) {
    ext.preToolTexts.forEach((item, i) => pushItem(item, "narration", "过程说明", out.length + i));
  }
  if (Array.isArray(ext.intermediateTexts)) {
    ext.intermediateTexts.forEach((item, i) => pushItem(item, "narration", "过程说明", out.length + i));
  }
  return out;
}

function parseBotMessagePresentation(msg: Message): {
  toolCalls: RecordedToolCall[];
  traceSteps: RecordedTraceStep[];
  bodyText: string;
  isStopped: boolean;
} {
  const rawText = msg.text ?? "";
  const recorded = Array.isArray((msg as MessageWithTraceFields).toolCalls)
    ? ((msg as MessageWithTraceFields).toolCalls ?? []).filter(
        (item): item is RecordedToolCall => Boolean(item && typeof item.name === "string" && item.name.trim()),
      )
    : [];

  const traceSteps = extractTraceStepsFromMessage(msg);

  let strippedText = rawText.replace(INLINE_THINK_TAG_RE, (_full, inner: string) => {
    const trimmedInner = (inner ?? "").trim();
    if (trimmedInner) {
      traceSteps.push({
        id: `inline-think-${traceSteps.length}`,
        kind: "thinking",
        label: "思考",
        text: trimmedInner,
      });
    }
    return "";
  });

  let digestToolCalls: RecordedToolCall[] = [];
  const digestMatch = strippedText.match(DIGEST_TOOLS_HEADER_RE);
  if (digestMatch) {
    strippedText = strippedText.slice(digestMatch[0].length);
    const names = (digestMatch[1] ?? "")
      .split(/[,，/·•|]+/)
      .map((s) => (s ?? "").trim())
      .filter(Boolean);
    digestToolCalls = names.map((name, idx) => ({
      id: `digest-${idx}-${name}`,
      name,
      summary: `已调用 ${name}`,
      status: "done",
    }));
  }

  const trimmed = (strippedText ?? "").trim();
  let isStopped = false;
  let bodyText = (strippedText ?? "").trim();
  if (trimmed === STOPPED_GENERATION_MARKER) {
    isStopped = true;
    bodyText = "";
  } else if (trimmed.endsWith(STOPPED_GENERATION_MARKER)) {
    isStopped = true;
    bodyText = trimmed.slice(0, -STOPPED_GENERATION_MARKER.length).trimEnd();
  }

  return {
    toolCalls: recorded.length > 0 ? recorded : digestToolCalls,
    traceSteps,
    bodyText,
    isStopped,
  };
}

const WORKFLOW_MODE_LABELS: Record<WorkflowExecutionMode, string> = {
  solo: "自己做",
  parallel: "并行派单",
  self_claim: "自领任务",
  blind: "盲选",
};

function CompletedSubtaskStatusIcon({
  status,
}: {
  status: "pending" | "running" | "claimed" | "done" | "failed" | "blocked" | "idle";
}) {
  if (status === "done") {
    return <CheckCircle2 size={13} strokeWidth={1.9} style={{ color: "var(--status-online, #16A34A)", flexShrink: 0 }} />;
  }
  if (status === "failed") {
    return <AlertCircle size={13} strokeWidth={1.9} style={{ color: "var(--status-danger, #DC2626)", flexShrink: 0 }} />;
  }
  if (status === "blocked") {
    return <AlertCircle size={13} strokeWidth={1.9} style={{ color: "var(--status-warning, #D97706)", flexShrink: 0 }} />;
  }
  if (status === "running" || status === "claimed") {
    return <Loader2 size={13} strokeWidth={2} className="animate-spin" style={{ color: "var(--m-ink)", flexShrink: 0 }} />;
  }
  return <Circle size={12} strokeWidth={1.7} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />;
}

function areAllTaskCardItemsDone(card: LiveTaskCardPayload | null | undefined): boolean {
  if (!card) return false;
  if (card.steps && card.steps.length > 0) {
    return card.steps.every((s) => s.status === "done");
  }
  if (card.workers && card.workers.length > 0) {
    return card.workers.every((w) => w.status === "done");
  }
  if (card.claimPool?.tasks && card.claimPool.tasks.length > 0) {
    return card.claimPool.tasks.every((t) => t.status === "done");
  }
  return false;
}

/**
 * Completed workflow & subtasks card inside the bot bubble.
 * Auto-collapses by default into a single crisp summary row (expandable on tap)
 * so only the final output dominates the bubble.
 */
function ExpandedCompletedWorkflowCard({
  card: rawCard,
  onAdoptBlind,
  onSaveBlindReference,
}: {
  card: LiveTaskCardPayload;
  onAdoptBlind?: (taskLineId: string, workerId: string) => Promise<boolean> | boolean | void;
  onSaveBlindReference?: (taskLineId: string) => Promise<{ ok: boolean; error?: string } | boolean | void>;
}) {
  const isStaleZombie =
    rawCard.phase !== "completed" &&
    rawCard.phase !== "cancelled" &&
    rawCard.phase !== "awaiting_approval" &&
    Date.now() - (rawCard.updatedAt || rawCard.startedAt || 0) > 30 * 60_000;
  const card: LiveTaskCardPayload = isStaleZombie ? { ...rawCard, phase: "completed" } : rawCard;
  const [expanded, setExpanded] = useState(false);

  const steps = card.steps ?? [];
  const workers = card.workers ?? [];
  const claimTasks = card.claimPool?.tasks ?? [];
  const phaseStr = String(card.phase ?? "");
  const totalCount = steps.length || workers.length || claimTasks.length;
  const doneCount =
    steps.length > 0
      ? steps.filter((s) => s.status === "done").length
      : workers.length > 0
        ? workers.filter((w) => w.status === "done").length
        : claimTasks.filter((t) => t.status === "done").length;
  const isCancelled = phaseStr === "cancelled" || phaseStr === "stopped";
  const isFailed = phaseStr === "failed";
  const isInterrupted =
    isCancelled || (!isFailed && totalCount > 0 && doneCount < totalCount);
  const isCompleted = !isInterrupted && !isFailed;

  const phaseText = isInterrupted ? "已中断" : isFailed ? "执行失败" : "已完成";

  return (
    <div
      className="tp-action-card"
      style={{
        width: "100%",
        padding: expanded ? "9px 11px" : "8px 11px",
        borderRadius: 12,
        border: "0.5px solid rgba(15, 23, 42, 0.08)",
        background: "#FFFFFF",
        display: "flex",
        flexDirection: "column",
        gap: expanded ? 7 : 0,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((v) => !v);
          }}
          style={{
            flex: 1,
            minWidth: 0,
            border: "none",
            background: "transparent",
            padding: 0,
            display: "flex",
            alignItems: "center",
            gap: 7,
            textAlign: "left",
            cursor: "pointer",
          }}
        >
          {isCompleted ? (
            <CheckCircle2 size={14} strokeWidth={1.9} style={{ color: "var(--status-online, #16A34A)", flexShrink: 0 }} />
          ) : isFailed ? (
            <AlertCircle size={14} strokeWidth={1.9} style={{ color: "var(--status-danger, #DC2626)", flexShrink: 0 }} />
          ) : (
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: 999,
                background: "var(--m-ink-3)",
                flexShrink: 0,
              }}
            />
          )}
          <span
            style={{
              fontSize: 13,
              fontWeight: 550,
              color: "var(--m-ink)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {card.title || "执行任务"}
          </span>
        </button>

        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <span
            style={{
              fontSize: 10.5,
              fontWeight: 450,
              padding: "1.5px 7px",
              borderRadius: 999,
              background: "var(--m-subtle)",
              color: "var(--m-ink-2)",
            }}
          >
            {WORKFLOW_MODE_LABELS[card.mode] ?? card.mode}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((v) => !v);
            }}
            style={{
              border: "none",
              background: "transparent",
              padding: 0,
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              cursor: "pointer",
            }}
          >
            <span className="tp-tabular" style={{ fontSize: 11, fontWeight: 500, color: "var(--m-ink-3)" }}>
              {totalCount > 0
                ? isInterrupted
                  ? `已中断 · ${doneCount}/${totalCount}`
                  : `${doneCount}/${totalCount}`
                : phaseText}
            </span>
            {expanded ? (
              <ChevronDown size={13} style={{ color: "var(--m-ink-3)" }} />
            ) : (
              <ChevronRight size={13} style={{ color: "var(--m-ink-3)" }} />
            )}
          </button>
        </div>
      </div>

      {totalCount > 0 && (expanded || !isCompleted) && (
        <div
          style={{
            height: 2,
            borderRadius: 999,
            background: "var(--m-subtle)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              width: `${Math.round((doneCount / totalCount) * 100)}%`,
              height: "100%",
              borderRadius: 999,
              background: isCompleted ? "var(--status-online, #16A34A)" : "var(--m-ink)",
            }}
          />
        </div>
      )}

      {expanded && (steps.length > 0 || (workers.length > 0 && card.mode !== "blind") || claimTasks.length > 0) && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 4,
            borderTop: "0.5px solid rgba(15, 23, 42, 0.06)",
            paddingTop: 6,
          }}
        >
          {steps.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column" }}>
              {steps.map((step, idx) => {
                const parsed = parseWaveStepTitle(step.title);
                const prevWave = idx > 0 ? parseWaveStepTitle(steps[idx - 1]!.title).waveLabel : null;
                const showWaveDivider = Boolean(parsed.waveLabel && parsed.waveLabel !== prevWave);
                return (
                  <React.Fragment key={step.id || `${idx}`}>
                    {showWaveDivider && (
                      <div
                        className={idx > 0 ? "tp-hairline-t" : undefined}
                        style={{
                          padding: "4px 9px",
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          background: "color-mix(in srgb, var(--m-subtle) 65%, transparent)",
                          userSelect: "none",
                        }}
                      >
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            padding: "1px 7px",
                            borderRadius: 999,
                            fontSize: 10.5,
                            fontWeight: 550,
                            letterSpacing: "0.01em",
                            color: "var(--m-ink-2)",
                            background: "var(--m-surface)",
                            border: "0.5px solid var(--m-hairline)",
                            flexShrink: 0,
                          }}
                        >
                          {parsed.waveLabel}
                        </span>
                        <span
                          aria-hidden="true"
                          style={{
                            flex: 1,
                            height: 0.5,
                            background: "var(--m-hairline)",
                          }}
                        />
                      </div>
                    )}
                    <div
                      className={idx > 0 || showWaveDivider ? "tp-hairline-t" : undefined}
                      style={{
                        padding: "6px 9px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        fontSize: 12,
                        color: "var(--m-ink-2)",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, flex: 1 }}>
                        <CompletedSubtaskStatusIcon
                          status={
                            (isCompleted || isInterrupted) && step.status === "running"
                              ? "blocked"
                              : step.status
                          }
                        />
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {parsed.cleanTitle}
                        </span>
                      </div>
                      {step.toolCalls && step.toolCalls.length > 0 && (
                        <span className="tp-tabular" style={{ fontSize: 10.5, color: "var(--m-ink-3)", flexShrink: 0 }}>
                          {step.toolCalls.length} 次工具
                        </span>
                      )}
                    </div>
                  </React.Fragment>
                );
              })}
            </div>
          )}

          {workers.length > 0 && card.mode !== "blind" && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                borderRadius: 10,
                background: "var(--m-card-soft)",
                border: "0.5px solid var(--m-hairline)",
                overflow: "hidden",
              }}
            >
              {workers.map((w, idx) => (
                <div
                  key={w.id}
                  className={idx > 0 ? "tp-hairline-t" : undefined}
                  style={{
                    padding: "6px 9px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
                    <CompletedSubtaskStatusIcon
                      status={
                        (isCompleted || isInterrupted) && w.status === "running"
                          ? "failed"
                          : w.status
                      }
                    />
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 500,
                        color: "var(--m-ink)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {w.role}
                    </span>
                    {(w.summary || w.task) && (
                      <span
                        style={{
                          fontSize: 11.5,
                          color: "var(--m-ink-3)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        · {w.summary || w.task}
                      </span>
                    )}
                  </div>
                  {w.model && (
                    <span
                      style={{
                        fontSize: 10.5,
                        fontFamily: "var(--font-mono)",
                        color: "var(--m-ink-3)",
                        flexShrink: 0,
                      }}
                    >
                      {w.model}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}

          {claimTasks.length > 0 && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                borderRadius: 10,
                background: "var(--m-card-soft)",
                border: "0.5px solid var(--m-hairline)",
                overflow: "hidden",
              }}
            >
              {claimTasks.map((ct, idx) => (
                <div
                  key={ct.id}
                  className={idx > 0 ? "tp-hairline-t" : undefined}
                  style={{
                    padding: "6px 9px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <CompletedSubtaskStatusIcon
                      status={
                        (isCompleted || isInterrupted) && ct.status === "claimed"
                          ? "blocked"
                          : ct.status
                      }
                    />
                    <span
                      style={{
                        fontSize: 12,
                        color: "var(--m-ink)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {ct.title}
                    </span>
                  </div>
                  {ct.claimedByLabel && (
                    <span style={{ fontSize: 11, color: "var(--m-ink-3)", flexShrink: 0 }}>
                      {ct.claimedByLabel}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {card.blindResult && (
        <MobileBlindResultCard
          blindResult={card.blindResult}
          taskLineId={card.taskLineId}
          onAdoptBlind={onAdoptBlind}
          onSaveBlindReference={onSaveBlindReference}
        />
      )}
    </div>
  );
}

function CompactReplyQuote({ quotedMsg, align = "left" }: { quotedMsg: Message; align?: "left" | "right" }) {
  const sender =
    quotedMsg.senderName ??
    (quotedMsg.role === "user" ? "我" : quotedMsg.role === "bot" ? "AI" : "系统");
  const preview = (quotedMsg.text ?? "")
    .replace(DIGEST_TOOLS_HEADER_RE, "")
    .replace(/\s+/g, " ")
    .trim();
  const display = preview || (quotedMsg.attachments?.length ? `[附件] ${quotedMsg.attachments[0]?.name ?? ""}` : "引用消息");

  return (
    <div
      style={{
        maxWidth: 240,
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "2px 8px",
        borderLeft: "2px solid var(--m-border-strong)",
        borderRadius: 4,
        background: "transparent",
        color: "var(--m-ink-3)",
        fontSize: 11.5,
        lineHeight: 1.35,
        alignSelf: align === "right" ? "flex-end" : "flex-start",
        marginBottom: 2,
      }}
    >
      <span
        style={{
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        <span style={{ fontWeight: 600, color: "var(--m-ink-2)" }}>{sender}</span>
        <span>：{display}</span>
      </span>
    </div>
  );
}

const ACTION_CARD_RESOLVED_LABEL: Record<Exclude<ActionCardPayload["status"], "pending">, string> = {
  approved_once: "已允许本次执行",
  approved_session: "已允许本次会话",
  approved_always: "已设为始终允许",
  signed_in: "已完成登录验证",
  denied: "已拒绝本次操作",
};

function getActionCardResolvedLabel(card: ActionCardPayload): string {
  const status = card.status as Exclude<ActionCardPayload["status"], "pending">;
  if (card.kind === "email_send_confirm") {
    return status === "denied" ? "已取消发送" : "已发送邮件";
  }
  if (card.kind === "login_challenge") {
    return status === "denied" ? "已取消登录" : "已完成安全登录";
  }
  return ACTION_CARD_RESOLVED_LABEL[status] ?? "已处理";
}

function MobileEmailSendConfirmCard({
  card,
  readOnlyNotice,
  onResolveEmailCard,
  onFallbackResolve,
}: {
  card: ActionCardPayload;
  readOnlyNotice?: string | null;
  onResolveEmailCard?: (
    cardId: string,
    payload: ResolveEmailCardPayload,
  ) => Promise<{ ok: boolean; error?: string }>;
  onFallbackResolve: (cardId: string, decision: Exclude<ActionCardPayload["status"], "pending">) => void;
}) {
  const draft = card.emailDraft;
  const [to, setTo] = useState(draft?.to ?? "");
  const [cc, setCc] = useState(draft?.cc ?? "");
  const [subject, setSubject] = useState(draft?.subject ?? "");
  const [body, setBody] = useState(draft?.body ?? "");
  const [busy, setBusy] = useState<"send" | "cancel" | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSend = async () => {
    if (busy || !to.trim()) return;
    setBusy("send");
    setErrorMsg(null);
    try {
      if (onResolveEmailCard) {
        const res = await onResolveEmailCard(card.id, {
          action: "send",
          to: to.trim(),
          cc: cc.trim() || undefined,
          subject: subject.trim(),
          body,
          accountId: draft?.accountId,
        });
        if (!res.ok) {
          setErrorMsg(res.error || "发送失败，请重试");
        }
      } else {
        onFallbackResolve(card.id, "approved_once");
      }
    } finally {
      setBusy(null);
    }
  };

  const handleCancel = async () => {
    if (busy) return;
    setBusy("cancel");
    setErrorMsg(null);
    try {
      if (onResolveEmailCard) {
        const res = await onResolveEmailCard(card.id, { action: "cancel" });
        if (!res.ok) {
          setErrorMsg(res.error || "取消失败，请重试");
        }
      } else {
        onFallbackResolve(card.id, "denied");
      }
    } finally {
      setBusy(null);
    }
  };

  const fieldInputStyle: React.CSSProperties = {
    width: "100%",
    boxSizing: "border-box",
    borderRadius: 9,
    border: "0.5px solid var(--m-border)",
    background: "var(--m-surface)",
    color: "var(--m-ink)",
    fontSize: 13,
    lineHeight: 1.4,
    padding: "6px 9px",
    outline: "none",
    fontFamily: "inherit",
  };

  return (
    <div className="tp-msg-bubble-bot-approval" style={{ width: "100%", maxWidth: 332 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Mail size={13} strokeWidth={2} style={{ color: "#B45309", flexShrink: 0 }} />
          <span style={{ fontSize: 11.5, fontWeight: 600, color: "#B45309" }}>
            {readOnlyNotice ? "等待确认发送邮件" : "待确认 · 发送邮件"}
          </span>
        </div>
        {card.targetName && (
          <span
            style={{
              fontSize: 11,
              color: "var(--m-ink-3)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              maxWidth: 140,
            }}
          >
            {card.targetName}
          </span>
        )}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 7, marginTop: 2 }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
          <span style={{ fontSize: 11, fontWeight: 500, color: "var(--m-ink-3)" }}>收件人</span>
          <input
            type="text"
            value={to}
            disabled={Boolean(readOnlyNotice) || busy !== null}
            onChange={(e) => setTo(e.target.value)}
            placeholder="recipient@example.com"
            style={fieldInputStyle}
          />
        </label>

        {Boolean(draft?.cc || cc) && (
          <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <span style={{ fontSize: 11, fontWeight: 500, color: "var(--m-ink-3)" }}>抄送</span>
            <input
              type="text"
              value={cc}
              disabled={Boolean(readOnlyNotice) || busy !== null}
              onChange={(e) => setCc(e.target.value)}
              placeholder="cc@example.com"
              style={fieldInputStyle}
            />
          </label>
        )}

        <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
          <span style={{ fontSize: 11, fontWeight: 500, color: "var(--m-ink-3)" }}>主题</span>
          <input
            type="text"
            value={subject}
            disabled={Boolean(readOnlyNotice) || busy !== null}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="邮件主题"
            style={fieldInputStyle}
          />
        </label>

        <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>
          <span style={{ fontSize: 11, fontWeight: 500, color: "var(--m-ink-3)" }}>正文</span>
          <textarea
            rows={4}
            value={body}
            disabled={Boolean(readOnlyNotice) || busy !== null}
            onChange={(e) => setBody(e.target.value)}
            placeholder="邮件正文"
            style={{
              ...fieldInputStyle,
              resize: "vertical",
              minHeight: 74,
              lineHeight: 1.5,
            }}
          />
        </label>

        {draft?.attachments && draft.attachments.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
            {draft.attachments.map((att, idx) => (
              <span
                key={`${att}-${idx}`}
                style={{
                  fontSize: 11,
                  color: "var(--m-ink-2)",
                  background: "var(--m-subtle)",
                  border: "0.5px solid var(--m-border)",
                  borderRadius: 999,
                  padding: "2px 8px",
                  maxWidth: "100%",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {att.split("/").pop() || att}
              </span>
            ))}
          </div>
        )}
      </div>

      {errorMsg && (
        <div style={{ fontSize: 11.5, color: "#DC2626", lineHeight: 1.4 }}>{errorMsg}</div>
      )}

      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 7, marginTop: 2 }}>
        {readOnlyNotice ? (
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              padding: "4px 10px",
              borderRadius: 999,
              background: "var(--m-subtle)",
              border: "0.5px solid var(--m-border)",
              color: "var(--m-ink-3)",
              fontSize: 12,
              fontWeight: 500,
            }}
          >
            {readOnlyNotice}
          </span>
        ) : (
          <>
            <button
              type="button"
              disabled={busy !== null || !to.trim()}
              onClick={() => void handleSend()}
              className="tp-tap"
              style={{
                height: 32,
                minHeight: 32,
                padding: "0 14px",
                borderRadius: 999,
                border: "none",
                background: "var(--m-capsule-bg)",
                color: "var(--m-capsule-ink)",
                fontSize: 12.5,
                fontWeight: 600,
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                opacity: busy !== null || !to.trim() ? 0.55 : 1,
              }}
            >
              {busy === "send" ? (
                <Loader2 size={12.5} className="animate-spin" />
              ) : (
                <Send size={12} strokeWidth={2} />
              )}
              <span>{busy === "send" ? "发送中…" : "确认发送"}</span>
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleCancel()}
              className="tp-tap"
              style={{
                height: 32,
                minHeight: 32,
                padding: "0 13px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink-2)",
                fontSize: 12.5,
                fontWeight: 500,
                opacity: busy !== null ? 0.55 : 1,
              }}
            >
              {busy === "cancel" ? "取消中…" : "取消"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function MobileLoginChallengeCard({
  card,
  readOnlyNotice,
  onSubmitLoginCard,
  onFallbackResolve,
}: {
  card: ActionCardPayload;
  readOnlyNotice?: string | null;
  onSubmitLoginCard?: (
    cardId: string,
    payload: SubmitLoginCardPayload,
  ) => Promise<{ ok: boolean; otp?: string; message?: string; error?: string }>;
  onFallbackResolve: (cardId: string, decision: Exclude<ActionCardPayload["status"], "pending">) => void;
}) {
  const challenge = card.loginChallenge;
  const fields = challenge?.fields ?? [];
  const [values, setValues] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const f of fields) init[f.name] = "";
    return init;
  });
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<"submit" | "otp" | "cancel" | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const missingRequired = fields.some((f) => f.required !== false && !(values[f.name] ?? "").trim());

  const wipeSensitiveValues = () => {
    setValues({});
    setRevealed({});
  };

  const handleSubmit = async () => {
    if (busy || missingRequired) return;
    setBusy("submit");
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const credentials: Record<string, string> = {};
      for (const f of fields) {
        credentials[f.name] = values[f.name] ?? "";
      }
      if (onSubmitLoginCard) {
        const res = await onSubmitLoginCard(card.id, {
          action: "submit",
          credentials,
          values: credentials,
        });
        if (res.ok) {
          wipeSensitiveValues();
        } else {
          setErrorMsg(res.error || "提交失败，请重试");
        }
      } else {
        wipeSensitiveValues();
        onFallbackResolve(card.id, "signed_in");
      }
    } finally {
      setBusy(null);
    }
  };

  const handleFetchEmailOtp = async () => {
    if (busy || !onSubmitLoginCard) return;
    setBusy("otp");
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await onSubmitLoginCard(card.id, {
        action: "fetch_email_otp",
        authorizeEmailOtp: true,
        credentials: values,
      });
      if (res.ok) {
        if (res.otp) {
          const otpField = fields.find((f) => f.kind === "otp");
          if (otpField) {
            setValues((prev) => ({ ...prev, [otpField.name]: res.otp! }));
          }
          setStatusMsg("已自动填入邮箱验证码");
        } else {
          setStatusMsg(res.message || "已授权查询邮箱验证码");
        }
      } else {
        setErrorMsg(res.error || "获取邮箱验证码失败");
      }
    } finally {
      setBusy(null);
    }
  };

  const handleCancel = async () => {
    if (busy) return;
    setBusy("cancel");
    setErrorMsg(null);
    try {
      wipeSensitiveValues();
      if (onSubmitLoginCard) {
        const res = await onSubmitLoginCard(card.id, { action: "cancel" });
        if (!res.ok) {
          setErrorMsg(res.error || "取消失败，请重试");
        }
      } else {
        onFallbackResolve(card.id, "denied");
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="tp-msg-bubble-bot-approval" style={{ width: "100%", maxWidth: 332 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Lock size={13} strokeWidth={2} style={{ color: "#B45309", flexShrink: 0 }} />
          <span style={{ fontSize: 11.5, fontWeight: 600, color: "#B45309" }}>
            {readOnlyNotice ? "等待登录验证" : "安全登录验证"}
          </span>
        </div>
        <span
          style={{
            fontSize: 10.5,
            color: "var(--m-ink-3)",
            background: "var(--m-subtle)",
            padding: "1px 6px",
            borderRadius: 999,
            flexShrink: 0,
          }}
        >
          不落盘
        </span>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: "var(--m-ink)", lineHeight: 1.35 }}>
          {challenge?.siteName || card.targetName || "登录验证"}
        </div>
        {challenge?.url && (
          <div
            style={{
              fontSize: 11.5,
              color: "var(--m-ink-3)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {challenge.url}
          </div>
        )}
        {card.actionSummary && (
          <div style={{ fontSize: 12, color: "var(--m-ink-2)", lineHeight: 1.45, marginTop: 1 }}>
            {card.actionSummary}
          </div>
        )}
      </div>

      {fields.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 7, marginTop: 2 }}>
          {fields.map((field) => {
            const isPassword = field.kind === "password";
            const isRevealed = Boolean(revealed[field.name]);
            const inputType = isPassword
              ? isRevealed
                ? "text"
                : "password"
              : field.kind === "email"
                ? "email"
                : "text";
            const placeholder =
              field.placeholder ||
              (field.kind === "email" && challenge?.emailHint ? challenge.emailHint : `请输入${field.label}`);
            return (
              <label key={field.name} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                <span style={{ fontSize: 11, fontWeight: 500, color: "var(--m-ink-3)" }}>
                  {field.label}
                  {field.required !== false && (
                    <span style={{ color: "#D97706", marginLeft: 2 }}>*</span>
                  )}
                </span>
                <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
                  <input
                    type={inputType}
                    inputMode={
                      field.kind === "email"
                        ? "email"
                        : field.kind === "otp"
                          ? "numeric"
                          : "text"
                    }
                    autoComplete={
                      isPassword
                        ? "current-password"
                        : field.kind === "email"
                          ? "email"
                          : field.kind === "username"
                            ? "username"
                            : field.kind === "otp"
                              ? "one-time-code"
                              : "off"
                    }
                    value={values[field.name] ?? ""}
                    disabled={Boolean(readOnlyNotice) || busy !== null}
                    onChange={(e) =>
                      setValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                    }
                    placeholder={placeholder}
                    style={{
                      width: "100%",
                      boxSizing: "border-box",
                      borderRadius: 9,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      color: "var(--m-ink)",
                      fontSize: 13,
                      lineHeight: 1.4,
                      padding: isPassword ? "7px 34px 7px 9px" : "7px 9px",
                      outline: "none",
                      fontFamily: "inherit",
                    }}
                  />
                  {isPassword && (
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={isRevealed ? "隐藏密码" : "显示密码"}
                      onClick={() =>
                        setRevealed((prev) => ({ ...prev, [field.name]: !prev[field.name] }))
                      }
                      style={{
                        position: "absolute",
                        right: 6,
                        width: 24,
                        height: 24,
                        border: "none",
                        background: "transparent",
                        color: "var(--m-ink-3)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                        padding: 0,
                      }}
                    >
                      {isRevealed ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  )}
                </div>
              </label>
            );
          })}
        </div>
      )}

      {!readOnlyNotice && challenge?.canFetchEmailOtp && (
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void handleFetchEmailOtp()}
          className="tp-tap"
          style={{
            alignSelf: "flex-start",
            height: 30,
            minHeight: 30,
            padding: "0 11px",
            borderRadius: 999,
            border: "0.5px solid var(--m-border)",
            background: "var(--m-surface)",
            color: "var(--m-ink-2)",
            fontSize: 12,
            fontWeight: 500,
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            opacity: busy !== null ? 0.55 : 1,
          }}
        >
          {busy === "otp" ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <Mail size={12} strokeWidth={1.9} />
          )}
          <span>{busy === "otp" ? "正在查邮箱取码…" : "授权查邮箱取验证码"}</span>
        </button>
      )}

      {statusMsg && (
        <div style={{ fontSize: 11.5, color: "#16A34A", lineHeight: 1.4 }}>{statusMsg}</div>
      )}
      {errorMsg && (
        <div style={{ fontSize: 11.5, color: "#DC2626", lineHeight: 1.4 }}>{errorMsg}</div>
      )}

      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 7, marginTop: 2 }}>
        {readOnlyNotice ? (
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              padding: "4px 10px",
              borderRadius: 999,
              background: "var(--m-subtle)",
              border: "0.5px solid var(--m-border)",
              color: "var(--m-ink-3)",
              fontSize: 12,
              fontWeight: 500,
            }}
          >
            {readOnlyNotice}
          </span>
        ) : (
          <>
            <button
              type="button"
              disabled={busy !== null || missingRequired}
              onClick={() => void handleSubmit()}
              className="tp-tap"
              style={{
                height: 32,
                minHeight: 32,
                padding: "0 14px",
                borderRadius: 999,
                border: "none",
                background: "var(--m-capsule-bg)",
                color: "var(--m-capsule-ink)",
                fontSize: 12.5,
                fontWeight: 600,
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                opacity: busy !== null || missingRequired ? 0.55 : 1,
              }}
            >
              {busy === "submit" ? (
                <Loader2 size={12.5} className="animate-spin" />
              ) : (
                <Lock size={12} strokeWidth={2} />
              )}
              <span>{busy === "submit" ? "提交中…" : "安全提交登录"}</span>
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleCancel()}
              className="tp-tap"
              style={{
                height: 32,
                minHeight: 32,
                padding: "0 13px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink-2)",
                fontSize: 12.5,
                fontWeight: 500,
                opacity: busy !== null ? 0.55 : 1,
              }}
            >
              取消
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function MessageReactionPills({
  reactions,
  localActorIds,
  align = "left",
  onToggleReaction,
}: {
  reactions?: MessageReaction[];
  localActorIds?: Set<string>;
  align?: "left" | "right";
  onToggleReaction?: (emoji: string) => void;
}) {
  const groups = useMemo(() => {
    if (!reactions || reactions.length === 0) return [];
    const map = new Map<string, MessageReaction[]>();
    for (const r of reactions) {
      if (!r?.emoji) continue;
      const list = map.get(r.emoji) ?? [];
      list.push(r);
      map.set(r.emoji, list);
    }
    return Array.from(map.entries()).map(([emoji, items]) => {
      const isMine = Boolean(localActorIds && items.some((it) => localActorIds.has(it.userId)));
      return { emoji, items, isMine };
    });
  }, [reactions, localActorIds]);

  if (groups.length === 0) return null;

  return (
    <div
      className="tp-reaction-row"
      style={{ justifyContent: align === "right" ? "flex-end" : "flex-start" }}
    >
      {groups.map(({ emoji, items, isMine }) => {
        const single = items.length === 1 ? items[0] : null;
        return (
          <button
            key={emoji}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleReaction?.(emoji);
            }}
            className={`tp-reaction-pill ${isMine ? "is-mine" : ""}`}
          >
            <FluentEmoji emoji={normalizeNativeEmoji(emoji)} size={14} />
            {single ? (
              single.avatar ? (
                <img
                  src={single.avatar}
                  alt={single.userName}
                  style={{ width: 14, height: 14, borderRadius: 999, objectFit: "cover" }}
                />
              ) : (
                <span
                  style={{
                    width: 14,
                    height: 14,
                    borderRadius: 999,
                    background: "var(--m-subtle)",
                    color: "var(--m-ink-2)",
                    fontSize: 9.5,
                    fontWeight: 600,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  {(single.userName || "我").trim().slice(0, 1).toUpperCase()}
                </span>
              )
            ) : (
              <span className="tp-tabular" style={{ fontSize: 11 }}>
                {items.length}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function MessageActionPopover({
  open,
  anchorRect,
  msg,
  localActorIds,
  canPickBot,
  effectivePinned,
  isSpeaking,
  copied,
  onClose,
  onToggleReaction,
  onReply,
  onCopy,
  onForward,
  onMultiSelect,
  onOpenPickBot,
  onTogglePin,
  onToggleSpeak,
  onOpenGuardrail,
}: {
  open: boolean;
  anchorRect?: { top: number; bottom: number; left: number; right: number; width: number; height: number } | null;
  msg: Message;
  localActorIds?: Set<string>;
  canPickBot: boolean;
  effectivePinned: boolean;
  isSpeaking: boolean;
  copied: boolean;
  onClose: () => void;
  onToggleReaction?: (emoji: string) => void;
  onReply?: () => void;
  onCopy?: () => void;
  onForward?: () => void;
  onMultiSelect?: () => void;
  onOpenPickBot?: () => void;
  onTogglePin?: () => void;
  onToggleSpeak?: () => void;
  onOpenGuardrail?: () => void;
}) {
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [measuredH, setMeasuredH] = useState<number | null>(null);

  useEffect(() => {
    if (!open) {
      setEmojiPickerOpen(false);
      setMeasuredH(null);
      return;
    }
    const handleScrollDismiss = (e: Event) => {
      if (popoverRef.current && e.target instanceof Node && popoverRef.current.contains(e.target)) {
        return;
      }
      onClose();
    };
    window.addEventListener("scroll", handleScrollDismiss, true);
    return () => {
      window.removeEventListener("scroll", handleScrollDismiss, true);
    };
  }, [open, onClose]);

  useLayoutEffect(() => {
    if (!open || !popoverRef.current) return;
    const h = popoverRef.current.getBoundingClientRect().height;
    if (h > 0) setMeasuredH(h);
  }, [open, emojiPickerOpen]);

  if (!open) return null;

  const myEmojis = new Set(
    (msg.reactions ?? [])
      .filter((r) => localActorIds?.has(r.userId))
      .map((r) => normalizeNativeEmoji(r.emoji)),
  );

  const actions: Array<{ key: string; label: string; icon: React.ReactNode; onClick: () => void; active?: boolean }> = [];
  if (onReply) {
    actions.push({ key: "reply", label: "回复", icon: <Reply size={18} strokeWidth={1.8} />, onClick: onReply });
  }
  if ((msg.text || (msg.attachments && msg.attachments.length > 0)) && onCopy) {
    actions.push({
      key: "copy",
      label: copied ? "已复制" : "复制",
      icon: copied ? <Check size={18} strokeWidth={2} /> : <Copy size={18} strokeWidth={1.8} />,
      onClick: onCopy,
      active: copied,
    });
  }
  if (onForward) {
    actions.push({ key: "forward", label: "转发", icon: <Forward size={18} strokeWidth={1.8} />, onClick: onForward });
  }
  if (onMultiSelect) {
    actions.push({
      key: "multiselect",
      label: "多选",
      icon: <ListChecks size={18} strokeWidth={1.8} />,
      onClick: onMultiSelect,
    });
  }
  if (canPickBot && onOpenPickBot) {
    actions.push({ key: "pick", label: "选 AI", icon: <Sparkles size={18} strokeWidth={1.8} />, onClick: onOpenPickBot });
  }
  if (onTogglePin) {
    actions.push({
      key: "pin",
      label: effectivePinned ? "取消置顶" : "置顶",
      icon: <Pin size={18} strokeWidth={1.8} />,
      onClick: onTogglePin,
      active: effectivePinned,
    });
  }
  if (msg.role === "bot" && onOpenGuardrail) {
    actions.push({
      key: "guardrail",
      label: "立护栏",
      icon: <Shield size={18} strokeWidth={1.8} />,
      onClick: onOpenGuardrail,
    });
  }
  if (isTtsSupported() && msg.text && onToggleSpeak) {
    actions.push({
      key: "speak",
      label: isSpeaking ? "停止" : "朗读",
      icon: isSpeaking ? <VolumeX size={18} strokeWidth={1.8} /> : <Volume2 size={18} strokeWidth={1.8} />,
      onClick: onToggleSpeak,
      active: isSpeaking,
    });
  }

  const vw = typeof window !== "undefined" ? window.innerWidth : 390;
  const vh = typeof window !== "undefined" ? window.innerHeight : 844;
  const cols = actions.length >= 5 ? 5 : Math.max(1, actions.length);
  const popWidth = Math.min(278, vw - 24);
  const fallbackH =
    (onToggleReaction ? (emojiPickerOpen ? 248 : 48) : 0) +
    (actions.length > cols ? 104 : 54) +
    18;
  const estHeight = measuredH ?? fallbackH;
  const bubbleCenterX = anchorRect ? anchorRect.left + anchorRect.width / 2 : vw / 2;
  const popLeft = Math.max(12, Math.min(vw - popWidth - 12, bubbleCenterX - popWidth / 2));
  const caretLeft = Math.max(20, Math.min(popWidth - 20, bubbleCenterX - popLeft));

  const spaceAbove = anchorRect ? anchorRect.top - 64 : vh / 2;
  const placeBelow = anchorRect ? spaceAbove < estHeight && vh - anchorRect.bottom > spaceAbove : false;
  const popTop = anchorRect
    ? placeBelow
      ? Math.min(vh - estHeight - 16, anchorRect.bottom + 10)
      : Math.max(54, anchorRect.top - estHeight - 10)
    : Math.max(80, (vh - estHeight) / 2);

  // Refined WeChat-style dark charcoal anchored popover — crisp, compact, zero gray dim or blur
  const overlay = (
    <div
      onClick={onClose}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        background: "transparent",
        WebkitUserSelect: "none",
        userSelect: "none",
        WebkitTouchCallout: "none",
      }}
    >
      <div
        ref={popoverRef}
        onClick={(e) => e.stopPropagation()}
        style={{
          position: "fixed",
          left: popLeft,
          top: popTop,
          width: popWidth,
          borderRadius: 13,
          background: "#242426",
          border: "0.5px solid rgba(255, 255, 255, 0.11)",
          color: "#ffffff",
          boxShadow: "0 10px 28px rgba(0, 0, 0, 0.30), 0 2px 6px rgba(0, 0, 0, 0.16)",
          padding: "8px 8px 6px",
          display: "flex",
          flexDirection: "column",
          gap: 6,
          transformOrigin: `${caretLeft}px ${placeBelow ? "0%" : "100%"}`,
          animation: "tpPopIn 140ms cubic-bezier(0.2, 0.9, 0.3, 1)",
        }}
      >
        {/* Pointing triangle caret anchored toward the pressed bubble */}
        {anchorRect && (
          <div
            style={{
              position: "absolute",
              left: caretLeft - 5.5,
              ...(placeBelow ? { top: -5 } : { bottom: -5 }),
              width: 11,
              height: 11,
              background: "#242426",
              borderLeft: placeBelow ? "0.5px solid rgba(255, 255, 255, 0.11)" : "none",
              borderTop: placeBelow ? "0.5px solid rgba(255, 255, 255, 0.11)" : "none",
              borderRight: !placeBelow ? "0.5px solid rgba(255, 255, 255, 0.11)" : "none",
              borderBottom: !placeBelow ? "0.5px solid rgba(255, 255, 255, 0.11)" : "none",
              transform: "rotate(45deg)",
              borderRadius: 1.5,
              pointerEvents: "none",
            }}
          />
        )}

        {/* Top Telegram-Style Native Apple Emoji Row + Expandable Grid */}
        {onToggleReaction && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 2,
                paddingBottom: actions.length > 0 && !emojiPickerOpen ? 6 : 0,
                borderBottom:
                  actions.length > 0 && !emojiPickerOpen ? "0.5px solid rgba(255, 255, 255, 0.10)" : "none",
              }}
            >
              {QUICK_FLUENT_REACTION_EMOJIS.map((emoji) => {
                const active = myEmojis.has(emoji);
                return (
                  <button
                    key={emoji}
                    type="button"
                    aria-label={`回应 ${emoji}`}
                    onClick={() => {
                      onToggleReaction(emoji);
                      onClose();
                    }}
                    className={`tp-tap tp-emoji-action-btn ${active ? "is-active" : ""}`}
                    style={{
                      flex: 1,
                      height: 36,
                      minHeight: 36,
                      borderRadius: 9,
                      border: "none",
                      background: active ? "rgba(255, 255, 255, 0.18)" : "transparent",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <FluentEmoji emoji={emoji} size={22} />
                  </button>
                );
              })}
              <button
                type="button"
                aria-label="更多表情"
                title="更多表情"
                onClick={() => setEmojiPickerOpen((v) => !v)}
                className="tp-tap"
                style={{
                  width: 30,
                  minWidth: 30,
                  height: 30,
                  minHeight: 30,
                  borderRadius: 8,
                  border: "none",
                  background: emojiPickerOpen ? "rgba(255, 255, 255, 0.22)" : "rgba(255, 255, 255, 0.09)",
                  color: "rgba(255, 255, 255, 0.9)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                  marginLeft: 2,
                }}
              >
                <SmilePlus size={16} strokeWidth={1.9} />
              </button>
            </div>

            {emojiPickerOpen && (
              <div
                className="grid-cols-6 max-h-[200px] overflow-y-auto tp-no-scrollbar"
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(6, minmax(0, 1fr))",
                  gap: 3,
                  maxHeight: 200,
                  overflowY: "auto",
                  WebkitOverflowScrolling: "touch",
                  overscrollBehavior: "contain",
                  paddingTop: 2,
                  paddingBottom: actions.length > 0 ? 6 : 0,
                  borderBottom: actions.length > 0 ? "0.5px solid rgba(255, 255, 255, 0.10)" : "none",
                }}
              >
                {FLUENT_EMOJI_PICKER_LIST.map((emoji) => {
                  const active = myEmojis.has(emoji);
                  return (
                    <button
                      key={emoji}
                      type="button"
                      aria-label={`回应 ${emoji}`}
                      onClick={() => {
                        onToggleReaction(emoji);
                        onClose();
                      }}
                      className={`tp-tap tp-emoji-action-btn ${active ? "is-active" : ""}`}
                      style={{
                        height: 36,
                        minHeight: 36,
                        borderRadius: 8,
                        border: "none",
                        background: active ? "rgba(255, 255, 255, 0.2)" : "transparent",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <FluentEmoji emoji={emoji} size={21} />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Compact WeChat-style White Icon+Label Grid */}
        {actions.length > 0 && (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
              gap: 2,
              position: "relative",
              zIndex: 1,
            }}
          >
            {actions.map((act) => (
              <button
                key={act.key}
                type="button"
                onClick={() => {
                  act.onClick();
                  onClose();
                }}
                className="tp-tap"
                style={{
                  height: 48,
                  minHeight: 48,
                  borderRadius: 8,
                  border: "none",
                  background: act.active ? "rgba(255, 255, 255, 0.15)" : "transparent",
                  color: "#ffffff",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 4,
                  padding: "3px 2px",
                }}
              >
                <span style={{ color: "#ffffff", display: "inline-flex", alignItems: "center" }}>{act.icon}</span>
                <span style={{ fontSize: 10.5, fontWeight: 450, color: "rgba(255, 255, 255, 0.90)", whiteSpace: "nowrap" }}>
                  {act.label}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  if (typeof document !== "undefined" && document.body) {
    return createPortal(overlay, document.body);
  }
  return overlay;
}

function MobileAttachmentsStrip({
  attachments,
  apiBase = "",
  onPreview,
  onOpenAttachment,
  onSavePdfToDocs,
}: {
  attachments: ChatAttachment[];
  apiBase?: string;
  onPreview: (url: string) => void;
  onOpenAttachment?: (att: ChatAttachment, resolvedUrl: string) => boolean;
  onSavePdfToDocs?: (att: ChatAttachment) => Promise<boolean>;
}) {
  const [copiedAttId, setCopiedAttId] = useState<string | null>(null);
  const [savingPdfIds, setSavingPdfIds] = useState<Record<string, boolean>>({});
  const [savedPdfIds, setSavedPdfIds] = useState<Record<string, boolean>>({});

  const handleSavePdf = async (att: ChatAttachment) => {
    if (!onSavePdfToDocs || savingPdfIds[att.id]) return;
    setSavingPdfIds((prev) => ({ ...prev, [att.id]: true }));
    try {
      const ok = await onSavePdfToDocs(att);
      if (ok) {
        setSavedPdfIds((prev) => ({ ...prev, [att.id]: true }));
        window.setTimeout(() => {
          setSavedPdfIds((prev) => {
            if (!prev[att.id]) return prev;
            const next = { ...prev };
            delete next[att.id];
            return next;
          });
        }, 2600);
      }
    } finally {
      setSavingPdfIds((prev) => {
        if (!prev[att.id]) return prev;
        const next = { ...prev };
        delete next[att.id];
        return next;
      });
    }
  };

  const resolveUrl = (att: ChatAttachment) => {
    const raw = att.url || (att.id ? `/api/files/raw?attachmentId=${encodeURIComponent(att.id)}` : "");
    return resolveMobileFileUrl(raw, apiBase);
  };

  const handleCopyAttachment = async (att: ChatAttachment, fullUrl: string) => {
    try {
      const res = await copyMobileFilesToClipboard(
        [
          {
            url: fullUrl,
            mimeType: att.mimeType,
            fileName: att.name,
            fallbackText: fullUrl || att.name,
          },
        ],
        { apiBase },
      );
      if (res.ok) {
        setCopiedAttId(att.id);
        window.setTimeout(() => setCopiedAttId((c) => (c === att.id ? null : c)), 2000);
      }
    } catch {
      // Ignore clipboard errors in restricted frames
    }
  };

  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, maxWidth: "100%" }}>
      {attachments.map((att) => {
        const fullUrl = resolveUrl(att);
        const isImage =
          att.kind === "image" ||
          Boolean(att.mimeType?.toLowerCase().startsWith("image/")) ||
          /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(att.name || "");
        const isCopied = copiedAttId === att.id;
        if (isImage && fullUrl) {
          return (
            <div
              key={att.id}
              style={{
                position: "relative",
                display: "inline-block",
                borderRadius: 14,
                overflow: "hidden",
              }}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (onOpenAttachment?.(att, fullUrl)) return;
                  onPreview(fullUrl);
                }}
                style={{ border: "none", padding: 0, background: "transparent", cursor: "pointer", display: "block" }}
              >
                <img
                  src={fullUrl}
                  alt={att.name}
                  style={{
                    maxWidth: 200,
                    maxHeight: 200,
                    borderRadius: 14,
                    objectFit: "cover",
                    border: "1px solid var(--m-border)",
                    display: "block",
                  }}
                />
              </button>
              <button
                type="button"
                aria-label="复制图片"
                onClick={(e) => {
                  e.stopPropagation();
                  void handleCopyAttachment(att, fullUrl);
                }}
                className="tp-tap"
                style={{
                  position: "absolute",
                  right: 6,
                  bottom: 6,
                  height: 24,
                  minHeight: 24,
                  padding: "0 8px",
                  borderRadius: 999,
                  border: "0.5px solid rgba(255,255,255,0.22)",
                  background: isCopied ? "rgba(16, 185, 129, 0.92)" : "rgba(15, 23, 42, 0.72)",
                  color: "#FFFFFF",
                  backdropFilter: "blur(8px)",
                  WebkitBackdropFilter: "blur(8px)",
                  fontSize: 11,
                  fontWeight: 600,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 3,
                  cursor: "pointer",
                }}
              >
                {isCopied ? <Check size={11} strokeWidth={2.4} /> : <Copy size={11} strokeWidth={2} />}
                <span>{isCopied ? "已复制" : "复制"}</span>
              </button>
            </div>
          );
        }
        const isPdf =
          att.mimeType?.toLowerCase() === "application/pdf" ||
          /\.pdf$/i.test(att.name || "");
        const isSavingPdf = Boolean(savingPdfIds[att.id]);
        const isSavedPdf = Boolean(savedPdfIds[att.id]);
        return (
          <div
            key={att.id}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "4px 6px 4px 10px",
              borderRadius: 11,
              border: "1px solid var(--m-border)",
              background: "var(--m-card-soft)",
              maxWidth: isPdf ? 320 : 260,
            }}
          >
            <a
              href={fullUrl || "#"}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => {
                e.stopPropagation();
                if (onOpenAttachment?.(att, fullUrl)) {
                  e.preventDefault();
                } else if (!fullUrl) {
                  e.preventDefault();
                }
              }}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                minWidth: 0,
                flex: 1,
                color: "var(--m-ink)",
                fontSize: 12,
                textDecoration: "none",
              }}
            >
              <FileText size={13} style={{ color: isPdf ? "#DC2626" : "var(--m-ink-3)", flexShrink: 0 }} />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{att.name}</span>
            </a>
            {isPdf && onSavePdfToDocs && (
              <button
                type="button"
                disabled={isSavingPdf}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleSavePdf(att);
                }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 3,
                  height: 22,
                  padding: "0 7px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: isSavedPdf ? "rgba(16, 185, 129, 0.14)" : "var(--m-surface)",
                  color: isSavedPdf ? "#059669" : "var(--m-ink)",
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: isSavingPdf ? "default" : "pointer",
                  opacity: isSavingPdf ? 0.6 : 1,
                  flexShrink: 0,
                  whiteSpace: "nowrap",
                }}
              >
                {isSavedPdf ? <Check size={10.5} /> : null}
                <span>{isSavedPdf ? "已存入" : isSavingPdf ? "存入中" : "存入文件"}</span>
              </button>
            )}
            <button
              type="button"
              aria-label="复制文件"
              title={isCopied ? "已复制" : "复制"}
              onClick={(e) => {
                e.stopPropagation();
                void handleCopyAttachment(att, fullUrl);
              }}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 3,
                height: 22,
                padding: "0 7px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: isCopied ? "rgba(16, 185, 129, 0.14)" : "var(--m-surface)",
                color: isCopied ? "#059669" : "var(--m-ink)",
                fontSize: 11,
                fontWeight: 600,
                cursor: "pointer",
                flexShrink: 0,
                whiteSpace: "nowrap",
              }}
            >
              {isCopied ? <Check size={10.5} strokeWidth={2.3} /> : <Copy size={10.5} strokeWidth={2} />}
              <span>{isCopied ? "已复制" : "复制"}</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

function InlineBotPickerStrip({
  bots,
  align = "left",
  onSelect,
}: {
  bots: Bot[];
  align?: "left" | "right";
  onSelect: (bot: Bot) => void;
}) {
  return (
    <div
      className="tp-no-scrollbar"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: align === "right" ? "flex-end" : "flex-start",
        flexWrap: "wrap",
        gap: 6,
        marginTop: 4,
        maxWidth: "100%",
      }}
    >
      {bots.map((b) => (
        <button
          key={b.id}
          type="button"
          onClick={() => onSelect(b)}
          className="tp-tap"
          style={{
            height: 28,
            minHeight: 28,
            padding: "0 9px 0 5px",
            borderRadius: 999,
            border: "1px solid var(--m-border)",
            background: "var(--m-surface)",
            color: "var(--m-ink)",
            fontSize: 11.5,
            fontWeight: 550,
            gap: 5,
          }}
        >
          <BotAvatar bot={b} size={18} />
          <span>{b.name}</span>
        </button>
      ))}
    </div>
  );
}

export interface InlineMentionMember {
  id: string;
  kind: "bot" | "human";
  name: string;
  bot?: Bot;
  avatarUrl?: string | null;
}

export interface LiveStepItem {
  id: string;
  title: string;
  status: "pending" | "running" | "done" | "blocked";
  assigneeName?: string;
}

export function formatLiveElapsedZh(elapsedMs: number): string {
  const sec = Math.max(1, Math.floor(elapsedMs / 1000));
  if (sec < 60) return `已运行 ${sec} 秒`;
  const min = Math.floor(sec / 60);
  return `已运行 ${min} 分钟`;
}

export function MobileLiveStepsChecklist({
  steps,
  accentColor,
}: {
  steps: LiveStepItem[];
  accentColor?: string;
}) {
  if (!steps || steps.length === 0) return null;
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 4,
        borderRadius: 10,
        padding: "6px 9px",
        background: "var(--m-card-soft)",
        border: "0.5px solid var(--m-hairline)",
        width: "100%",
      }}
    >
      {steps.map((step, idx) => {
        const parsed = parseWaveStepTitle(step.title);
        const prevWave = idx > 0 ? parseWaveStepTitle(steps[idx - 1]!.title).waveLabel : null;
        const showWaveDivider = Boolean(parsed.waveLabel && parsed.waveLabel !== prevWave);
        const isDone = step.status === "done";
        const isRunning = step.status === "running";
        const isBlocked = step.status === "blocked";
        const glyph = isDone ? "✓" : isRunning ? "◔" : isBlocked ? "!" : "○";
        const glyphColor = isDone
          ? "var(--status-online, #16A34A)"
          : isRunning
            ? (accentColor ?? "var(--m-ink)")
            : isBlocked
              ? "var(--status-warning, #D97706)"
              : "var(--m-ink-3)";
        return (
          <React.Fragment key={step.id}>
            {showWaveDivider && (
              <div
                style={{
                  marginTop: idx > 0 ? 3 : 0,
                  paddingTop: idx > 0 ? 4 : 0,
                  borderTop: idx > 0 ? "0.5px solid var(--m-hairline)" : "none",
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  userSelect: "none",
                }}
              >
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    padding: "1px 6.5px",
                    borderRadius: 999,
                    fontSize: 10,
                    fontWeight: 550,
                    letterSpacing: "0.01em",
                    color: "var(--m-ink-2)",
                    background: "var(--m-surface)",
                    border: "0.5px solid var(--m-hairline)",
                    flexShrink: 0,
                  }}
                >
                  {parsed.waveLabel}
                </span>
                <span
                  aria-hidden="true"
                  style={{
                    flex: 1,
                    height: 0.5,
                    background: "var(--m-hairline)",
                  }}
                />
              </div>
            )}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                fontSize: 11.5,
                lineHeight: 1.35,
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                <span
                  aria-hidden="true"
                  className={isRunning ? "tp-m-live-dot-glyph" : undefined}
                  style={{
                    width: 12,
                    flexShrink: 0,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: 11,
                    fontWeight: 650,
                    color: glyphColor,
                  }}
                >
                  {glyph}
                </span>
                <span
                  style={{
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    fontWeight: isRunning ? 560 : 450,
                    color: isRunning ? "var(--m-ink)" : "var(--m-ink-2)",
                  }}
                >
                  {parsed.cleanTitle}
                </span>
              </span>
              {step.assigneeName && (
                <span style={{ flexShrink: 0, fontSize: 10.5, color: "var(--m-ink-3)" }}>
                  {step.assigneeName}
                </span>
              )}
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
}

export interface ChatMessageItemProps {
  msg: Message;
  coalescedPriorMessages?: Message[];
  quotedMsg?: Message;
  apiBase?: string;
  botMap: Map<string, Bot>;
  friends?: Friend[];
  groupBots?: Bot[];
  fallbackBot?: Bot;
  conversationMembers?: InlineMentionMember[];
  skills: SkillItem[];
  cardStatusOverrides: Record<string, ActionCardPayload["status"]>;
  localActorIds?: Set<string>;
  installedSkillOverrides: Record<string, boolean>;
  isSpeaking?: boolean;
  isStreaming?: boolean;
  isChainBotActive?: boolean;
  isPinned?: boolean;
  threadKind?: ThreadSummary["kind"];
  threadTargetId?: string;
  readReceipts?: Record<string, ThreadReadReceipt>;
  multiSelectMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (msgId: string) => void;
  onEnterMultiSelect?: (msgId: string) => void;
  onReply?: (msg: Message) => void;
  onForward?: (msg: Message) => void;
  onPickBot?: (messageId: string, botId: string) => void | Promise<void>;
  onToggleSpeak?: (msg: Message) => void;
  onTogglePin?: (msgId: string) => void;
  onToggleReaction?: (msgId: string, emoji: string) => void;
  onResolveCard: (cardId: string, decision: Exclude<ActionCardPayload["status"], "pending">) => void;
  onResolveEmailCard?: (
    cardId: string,
    payload: ResolveEmailCardPayload,
  ) => Promise<{ ok: boolean; error?: string }>;
  onSubmitLoginCard?: (
    cardId: string,
    payload: SubmitLoginCardPayload,
  ) => Promise<{ ok: boolean; otp?: string; message?: string; error?: string }>;
  blindTaskLineId?: string | null;
  onApproveTaskCard?: (taskLineId: string) => Promise<TaskCardActionResult> | TaskCardActionResult;
  onCancelTaskCard?: (taskLineId: string) => Promise<TaskCardActionResult> | TaskCardActionResult;
  onStopTaskCard?: (taskLineId: string) => Promise<TaskCardActionResult> | TaskCardActionResult;
  onAddTaskCard?: (
    taskLineId: string,
    payload: { title: string; assigneeBotId?: string; description?: string },
  ) => Promise<TaskCardActionResult> | TaskCardActionResult;
  onAnswerInterview?: (
    interviewId: string,
    answers: InterviewAnswerSubmission[],
  ) => Promise<{ ok: boolean; session?: InterviewSession; error?: string }>;
  onCancelInterview?: (
    interviewId: string,
  ) => Promise<{ ok: boolean; session?: InterviewSession; error?: string }>;
  onControlThreadLoop?: (action: "pause" | "resume" | "stop") => Promise<boolean> | boolean | void;
  onAdoptBlind?: (taskLineId: string, workerId: string) => Promise<boolean> | boolean | void;
  onSaveBlindReference?: (taskLineId: string) => Promise<{ ok: boolean; error?: string } | boolean | void>;
  onInstallSkill: (skillId: string) => void;
  onImportSharedSkill?: (skillShare: SkillSharePayload, msg: Message) => Promise<boolean> | void;
  onOpenCapsule: (capsule: FileContextCapsule) => void;
  onOpenDoc?: (docId: string) => void;
  onOpenAttachment?: (att: ChatAttachment, resolvedUrl: string) => boolean;
  onSavePdfToDocs?: (att: ChatAttachment) => Promise<boolean>;
  onOpenLocalFileLink?: (filePath: string, label: string) => void;
  onOpenBotProfile?: (botId: string) => void;
  onOpenFriendProfile?: (friendId: string) => void;
  projectId?: string | null;
  onCreateGuardrail?: (payload: {
    scope: "bot" | "project";
    botId?: string;
    mistakeText: string;
    sourceMessageId: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  precedingUserMsgIsMe?: boolean;
  activeTaskLineSteps?: LiveStepItem[];
  onStopGeneration?: () => void;
  onContinueBotMessage?: (messageId: string, botId?: string) => Promise<boolean> | void;
  stopping?: boolean;
  liveNow?: number;
}

const LOCAL_FILE_HREF_RE = /^(?:file:\/\/|\/(?:Users|home|tmp|var|opt|etc|Volumes)\/|~\/)/i;
const CODE_FILE_EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|swift|c|cpp|h|hpp|json|yaml|yml|toml|sh|zsh|bash|css|scss|html?|sql)$/i;
const SKIP_URL_OR_EMAIL_RE = /(https?:\/\/[^\s<>()]+|www\.[^\s<>()]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/gi;
const PLAIN_CODE_SPLIT_RE = /(```[\s\S]*?```|`[^`\n]+`)/g;
const GENERIC_STANDALONE_NAMES = new Set(["me", "you", "i", "ai", "我", "你"]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isAsciiWordChar(ch: string): boolean {
  return ch.length > 0 && /^[A-Za-z0-9_]$/.test(ch);
}

interface CompiledMemberMatcher {
  re: RegExp;
  byLower: Map<string, InlineMentionMember>;
}

function compileMemberMatcher(members: InlineMentionMember[]): CompiledMemberMatcher | null {
  const byLower = new Map<string, InlineMentionMember>();
  const unique: InlineMentionMember[] = [];
  for (const raw of members) {
    const trimmed = (raw.name ?? "").trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (byLower.has(lower)) continue;
    const normalized: InlineMentionMember = { ...raw, name: trimmed };
    byLower.set(lower, normalized);
    unique.push(normalized);
  }
  if (unique.length === 0) return null;
  unique.sort((a, b) => b.name.length - a.name.length);
  const pattern = unique.map((m) => escapeRegExp(m.name)).join("|");
  return {
    re: new RegExp(`(@?)(${pattern})`, "gi"),
    byLower,
  };
}

function InlineMemberChip({
  member,
}: {
  member: InlineMentionMember;
  inUserBubble?: boolean;
}) {
  const nameColor =
    member.kind === "bot"
      ? botInk(member.bot ?? { id: member.id, name: member.name })
      : "var(--m-ink)";
  return (
    <span
      className="inline-flex items-center gap-1.5 align-middle leading-none"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        verticalAlign: "middle",
        lineHeight: 1,
        padding: 0,
        margin: "0 2px",
        color: nameColor,
        fontSize: "inherit",
        fontWeight: 500,
        whiteSpace: "nowrap",
        maxWidth: "100%",
      }}
    >
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
          lineHeight: 0,
        }}
      >
        {member.kind === "bot" ? (
          <BotAvatar
            bot={member.bot ?? { id: member.id, name: member.name }}
            size={19}
            staticOnly
            bleed
          />
        ) : (
          <PersonAvatar name={member.name} avatarUrl={member.avatarUrl} size={17} />
        )}
      </span>
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", lineHeight: 1.2 }}>{member.name}</span>
    </span>
  );
}

function renderTextSegmentWithMentions(
  segment: string,
  matcher: CompiledMemberMatcher | null,
  keyPrefix: string,
  inUserBubble = false,
): React.ReactNode {
  if (!matcher || !segment) return segment;
  const urlParts = segment.split(SKIP_URL_OR_EMAIL_RE);
  const out: React.ReactNode[] = [];
  let matchedAny = false;

  for (let pIdx = 0; pIdx < urlParts.length; pIdx++) {
    const part = urlParts[pIdx] ?? "";
    if (!part) continue;
    // Odd indices are matched URLs or email addresses — keep verbatim
    if (pIdx % 2 === 1) {
      out.push(part);
      continue;
    }

    const re = new RegExp(matcher.re.source, matcher.re.flags);
    let cursor = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(part)) !== null) {
      const fullMatch = m[0];
      const hasAt = m[1] === "@";
      const matchedName = m[2] ?? "";
      const member = matcher.byLower.get(matchedName.toLowerCase());
      if (!member) {
        re.lastIndex = m.index + 1;
        continue;
      }

      if (!hasAt) {
        if (
          member.name.length < 2 ||
          GENERIC_STANDALONE_NAMES.has(member.name.toLowerCase()) ||
          (/[A-Za-z]/.test(member.name) && matchedName !== member.name)
        ) {
          re.lastIndex = m.index + 1;
          continue;
        }
      }

      const charBefore = m.index > 0 ? part[m.index - 1] ?? "" : "";
      const charAfter = m.index + fullMatch.length < part.length ? part[m.index + fullMatch.length] ?? "" : "";
      const startsAscii = /^[A-Za-z0-9_]/.test(member.name);
      const endsAscii = /[A-Za-z0-9_]$/.test(member.name);

      if (hasAt) {
        if (isAsciiWordChar(charBefore)) {
          re.lastIndex = m.index + 1;
          continue;
        }
      } else if (startsAscii && isAsciiWordChar(charBefore)) {
        re.lastIndex = m.index + 1;
        continue;
      }

      if (endsAscii && isAsciiWordChar(charAfter)) {
        re.lastIndex = m.index + 1;
        continue;
      }

      if (m.index > cursor) {
        out.push(part.slice(cursor, m.index));
      }
      matchedAny = true;
      out.push(
        <InlineMemberChip
          key={`${keyPrefix}-${pIdx}-${m.index}`}
          member={member}
          inUserBubble={inUserBubble}
        />,
      );
      cursor = m.index + fullMatch.length;
    }

    if (cursor < part.length) {
      out.push(part.slice(cursor));
    }
  }

  return matchedAny ? out : segment;
}

function renderPlainTextWithMentions(
  text: string,
  matcher: CompiledMemberMatcher | null,
  inUserBubble = false,
): React.ReactNode {
  if (!matcher || !text) return text;
  const parts = text.split(PLAIN_CODE_SPLIT_RE);
  if (parts.length === 1) {
    return renderTextSegmentWithMentions(text, matcher, "plain", inUserBubble);
  }
  return parts.map((part, idx) => {
    if (!part) return null;
    if (
      (part.startsWith("```") && part.endsWith("```")) ||
      (part.startsWith("`") && part.endsWith("`") && part.length >= 2)
    ) {
      return <React.Fragment key={idx}>{part}</React.Fragment>;
    }
    return (
      <React.Fragment key={idx}>
        {renderTextSegmentWithMentions(part, matcher, `plain-${idx}`, inUserBubble)}
      </React.Fragment>
    );
  });
}

function normalizeLocalFilePath(rawHref: string): string {
  const cleaned = (rawHref ?? "").trim().replace(/^file:\/\//i, "").replace(/#L\d+(?:-L?\d+)?$/i, "");
  try {
    return decodeURIComponent(cleaned);
  } catch {
    return cleaned;
  }
}

function renderInlineMarkdown(
  line: string,
  onOpenFileLink?: (href: string, label: string) => void,
  matcher: CompiledMemberMatcher | null = null,
): React.ReactNode[] {
  const tokens = line.split(/(\[[^\]]+\]\([^)]+\)|file:\/\/[^\s<>()"']+|`[^`]+`|\*\*[^*]+\*\*)/g);
  return tokens.map((tok, idx) => {
    const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok);
    if (linkMatch && linkMatch[1] && linkMatch[2]) {
      const label = (linkMatch[1] ?? "").trim();
      const href = (linkMatch[2] ?? "").trim();
      if (LOCAL_FILE_HREF_RE.test(href)) {
        const cleanPath = normalizeLocalFilePath(href);
        const displayName = label || cleanPath.split("/").pop() || "file";
        const isCode = CODE_FILE_EXT_RE.test(cleanPath) || CODE_FILE_EXT_RE.test(displayName);
        const Icon = isCode ? FileCode2 : FileText;
        return (
          <a
            key={idx}
            href={href}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onOpenFileLink?.(href, displayName);
            }}
            className="tp-tap"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4.5,
              verticalAlign: "middle",
              padding: "2px 8px",
              margin: "1px 2px",
              borderRadius: 8,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-card-soft)",
              color: "var(--m-ink)",
              fontSize: 12.5,
              fontWeight: 500,
              lineHeight: 1.35,
              maxWidth: "100%",
              cursor: "pointer",
              textDecoration: "none",
            }}
          >
            <Icon size={12.5} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {displayName}
            </span>
          </a>
        );
      }
      if (/^https?:\/\//i.test(href)) {
        return (
          <a
            key={idx}
            href={href}
            target="_blank"
            rel="noreferrer"
            style={{ color: "var(--m-ink)", textDecoration: "underline", textUnderlineOffset: 2 }}
          >
            {label}
          </a>
        );
      }
      return <React.Fragment key={idx}>{label}</React.Fragment>;
    }
    if (/^file:\/\//i.test(tok)) {
      const href = (tok ?? "").trim();
      const cleanPath = normalizeLocalFilePath(href);
      const displayName = cleanPath.split("/").pop() || "file";
      const isCode = CODE_FILE_EXT_RE.test(cleanPath) || CODE_FILE_EXT_RE.test(displayName);
      const Icon = isCode ? FileCode2 : FileText;
      return (
        <a
          key={idx}
          href={href}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onOpenFileLink?.(href, displayName);
          }}
          className="tp-tap"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4.5,
            verticalAlign: "middle",
            padding: "2px 8px",
            margin: "1px 2px",
            borderRadius: 8,
            border: "0.5px solid var(--m-border)",
            background: "var(--m-card-soft)",
            color: "var(--m-ink)",
            fontSize: 12.5,
            fontWeight: 500,
            lineHeight: 1.35,
            maxWidth: "100%",
            cursor: "pointer",
            textDecoration: "none",
          }}
        >
          <Icon size={12.5} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {displayName}
          </span>
        </a>
      );
    }
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length >= 2) {
      return <code key={idx}>{tok.slice(1, -1)}</code>;
    }
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length >= 4) {
      return (
        <strong key={idx} style={{ fontWeight: 500 }}>
          {renderTextSegmentWithMentions(tok.slice(2, -2), matcher, `strong-${idx}`, false)}
        </strong>
      );
    }
    return (
      <React.Fragment key={idx}>
        {renderTextSegmentWithMentions(tok, matcher, `tok-${idx}`, false)}
      </React.Fragment>
    );
  });
}

function stabilizeStreamingMarkdown(text: string, isStreaming: boolean): string {
  if (!isStreaming || !text) return text;
  const fenceMatches = text.match(/```/g);
  if (fenceMatches && fenceMatches.length % 2 === 1) {
    return text.endsWith("\n") ? `${text}\`\`\`` : `${text}\n\`\`\``;
  }
  return text;
}

function renderBotProse(
  text: string,
  onOpenFileLink?: (href: string, label: string) => void,
  matcher: CompiledMemberMatcher | null = null,
  isStreaming = false,
): React.ReactNode {
  const stableText = stabilizeStreamingMarkdown(text, isStreaming);
  const blocks = stableText.split(/(```[\s\S]*?```)/g);
  return blocks.map((block, bIdx) => {
    if (block.startsWith("```") && block.endsWith("```")) {
      const langMatch = /^```([^\s\n]*)\s*\n?/.exec(block);
      const lang = (langMatch?.[1] ?? "").trim().toLowerCase();
      const cleaned = block.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, "");
      if (lang === "3pace-ui" || lang === "openui") {
        const spec = parseInteractiveUiSpec(cleaned);
        if (spec) {
          return (
            <div key={bIdx} style={{ width: "100%", margin: "4px 0" }}>
              <InteractiveUiCard spec={spec} />
            </div>
          );
        }
      }
      return <pre key={bIdx}>{cleaned}</pre>;
    }
    const lines = block.split("\n");
    return (
      <div key={bIdx} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        {lines.map((ln, lIdx) => {
          const trimmed = (ln ?? "").trim();
          if (!trimmed) return <div key={lIdx} style={{ height: 4 }} />;
          const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
          if (headingMatch && headingMatch[2]) {
            return (
              <div key={lIdx} style={{ fontWeight: 500, fontSize: 15, marginTop: 2 }}>
                {renderInlineMarkdown(headingMatch[2], onOpenFileLink, matcher)}
              </div>
            );
          }
          const bulletMatch = /^[-*•]\s+(.+)$/.exec(trimmed);
          if (bulletMatch && bulletMatch[1]) {
            return (
              <div key={lIdx} style={{ display: "flex", alignItems: "flex-start", gap: 7 }}>
                <span style={{ color: "var(--m-ink-3)", userSelect: "none" }}>•</span>
                <span style={{ flex: 1 }}>{renderInlineMarkdown(bulletMatch[1], onOpenFileLink, matcher)}</span>
              </div>
            );
          }
          return <div key={lIdx}>{renderInlineMarkdown(ln, onOpenFileLink, matcher)}</div>;
        })}
      </div>
    );
  });
}

function MobileProposedWorkflowCard({
  card,
  apiBase,
  disabled = false,
}: {
  card: LiveTaskCardPayload;
  apiBase: string;
  disabled?: boolean;
}) {
  const [starting, setStarting] = useState(false);
  const [started, setStarted] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [parallelMode, setParallelMode] = useState(false);
  const [designFirst, setDesignFirst] = useState<"auto" | "off" | "align_first">("auto");
  const [requireConfirm, setRequireConfirm] = useState(true);
  const [requireVerify, setRequireVerify] = useState(true);
  const steps = card.steps ?? [];

  const handleStart = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (starting || started || disabled || !card.taskLineId) return;
    setStarting(true);
    setErrorMsg(null);
    try {
      const base = apiBase.replace(/\/+$/, "");
      const url = `${base}/api/workflows/proposed/${encodeURIComponent(card.taskLineId)}/start`;
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...getAuthHeaders(),
        },
        body: JSON.stringify({
          parallel: parallelMode,
          designFirst,
          requireConfirm,
          requireVerify,
        }),
      });
      if (res.ok) {
        setStarted(true);
        setEditing(false);
      } else {
        let errText = "启动失败，请重试";
        try {
          const data = (await res.json()) as { error?: string; message?: string };
          if (data?.error || data?.message) errText = data.error || data.message || errText;
        } catch {
          // ignore non-json error body
        }
        setErrorMsg(errText);
      }
    } catch {
      setErrorMsg("网络异常，启动失败");
    } finally {
      setStarting(false);
    }
  };

  return (
    <div
      className="tp-action-card"
      style={{
        width: "100%",
        padding: "10px 12px",
        borderRadius: 13,
        border: "0.5px solid var(--m-border)",
        background: "var(--m-surface)",
        boxShadow: "0 1px 2px rgba(15, 23, 42, 0.03)",
        display: "flex",
        flexDirection: "column",
        gap: 7,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, flex: 1 }}>
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: 999,
              background: started ? "var(--status-online, #16A34A)" : "var(--m-ink)",
              flexShrink: 0,
            }}
          />
          <span
            style={{
              fontSize: 13,
              fontWeight: 550,
              color: "var(--m-ink)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {card.title || "待确认工作流"}
          </span>
        </div>

        <div style={{ display: "inline-flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
          {!started && (
            <button
              type="button"
              disabled={starting || disabled}
              onClick={(e) => {
                e.stopPropagation();
                setEditing((v) => !v);
              }}
              className="tp-tap"
              style={{
                height: 28,
                minHeight: 28,
                padding: "0 9px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: editing ? "var(--m-subtle)" : "var(--m-surface)",
                color: "var(--m-ink-2)",
                fontSize: 11.5,
                fontWeight: 550,
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                cursor: "pointer",
              }}
            >
              {!editing && <SlidersHorizontal size={11} strokeWidth={1.9} />}
              <span>{editing ? "收起" : "编辑"}</span>
            </button>
          )}
          <button
            type="button"
            disabled={starting || started || disabled}
            onClick={(e) => void handleStart(e)}
            className="tp-tap"
            style={{
              height: 28,
              minHeight: 28,
              padding: "0 11px",
              borderRadius: 999,
              border: "none",
              background: started ? "var(--m-subtle)" : "var(--m-capsule-bg)",
              color: started ? "var(--status-online, #16A34A)" : "var(--m-capsule-ink)",
              fontSize: 12,
              fontWeight: 600,
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              flexShrink: 0,
              opacity: disabled ? 0.5 : 1,
              cursor: starting || started || disabled ? "default" : "pointer",
            }}
          >
            {starting ? (
              <>
                <Loader2 size={11.5} className="animate-spin" />
                <span>启动中</span>
              </>
            ) : started ? (
              <>
                <Check size={12} strokeWidth={2.3} />
                <span>已开工</span>
              </>
            ) : (
              <>
                <Play size={10.5} fill="currentColor" strokeWidth={2} />
                <span>开工</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Ultra-simple 4-question workflow editor drawer */}
      {editing && !started && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            borderRadius: 11,
            border: "0.5px solid var(--m-border)",
            background: "var(--m-canvas)",
            padding: "9px 10px",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          {/* 1. 几条线 */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 550, color: "var(--m-ink)" }}>几条线</span>
            <div style={{ display: "inline-flex", gap: 4 }}>
              {(
                [
                  { v: false, label: "单线顺序" },
                  { v: true, label: "多线并行" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => setParallelMode(opt.v)}
                  style={{
                    height: 24,
                    padding: "0 9px",
                    borderRadius: 999,
                    border: parallelMode === opt.v ? "1px solid var(--m-ink)" : "1px solid var(--m-border)",
                    background: parallelMode === opt.v ? "var(--m-capsule-bg)" : "var(--m-surface)",
                    color: parallelMode === opt.v ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                    fontSize: 11,
                    fontWeight: 550,
                    cursor: "pointer",
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* 2. 先设计吗 */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 550, color: "var(--m-ink)" }}>先设计吗</span>
            <div style={{ display: "inline-flex", gap: 4 }}>
              {(
                [
                  { v: "auto", label: "自动" },
                  { v: "off", label: "直接干" },
                  { v: "align_first", label: "先拍板" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.v}
                  type="button"
                  onClick={() => setDesignFirst(opt.v)}
                  style={{
                    height: 24,
                    padding: "0 8px",
                    borderRadius: 999,
                    border: designFirst === opt.v ? "1px solid var(--m-ink)" : "1px solid var(--m-border)",
                    background: designFirst === opt.v ? "var(--m-capsule-bg)" : "var(--m-surface)",
                    color: designFirst === opt.v ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                    fontSize: 11,
                    fontWeight: 550,
                    cursor: "pointer",
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* 3. 要确认吗 */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 550, color: "var(--m-ink)" }}>要确认吗</span>
            <Switch checked={requireConfirm} onChange={setRequireConfirm} />
          </div>

          {/* 4. 要验收吗 */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 550, color: "var(--m-ink)" }}>要验收吗</span>
            <Switch checked={requireVerify} onChange={setRequireVerify} />
          </div>
        </div>
      )}

      {steps.length > 0 && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            borderRadius: 9,
            background: "var(--m-card-soft)",
            border: "0.5px solid var(--m-hairline)",
            overflow: "hidden",
          }}
        >
          {steps.slice(0, 5).map((step, idx) => (
            <div
              key={step.id || `${idx}`}
              className={idx > 0 ? "tp-hairline-t" : undefined}
              style={{
                padding: "5px 9px",
                display: "flex",
                alignItems: "center",
                gap: 6,
                fontSize: 12,
                color: "var(--m-ink-2)",
              }}
            >
              <Circle size={10.5} strokeWidth={1.8} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {step.title}
              </span>
            </div>
          ))}
        </div>
      )}

      {errorMsg && (
        <div
          style={{
            padding: "5px 8px",
            borderRadius: 8,
            border: "0.5px solid rgba(220, 38, 38, 0.28)",
            background: "rgba(220, 38, 38, 0.08)",
            color: "#DC2626",
            fontSize: 11.5,
            display: "flex",
            alignItems: "center",
            gap: 5,
          }}
        >
          <AlertCircle size={12} style={{ flexShrink: 0 }} />
          <span>{errorMsg}</span>
        </div>
      )}
    </div>
  );
}

function capsulePrefix(kind: FileContextCapsule["targetKind"]) {
  if (kind === "sheet") return { label: "表格", Icon: FileSpreadsheet };
  if (kind === "local_file") return { label: "代码", Icon: FileCode2 };
  return { label: "文档", Icon: FileText };
}

export function ChatMessageItem({
  msg,
  coalescedPriorMessages = [],
  quotedMsg,
  apiBase = "",
  botMap,
  friends = [],
  groupBots = [],
  fallbackBot,
  conversationMembers,
  skills,
  cardStatusOverrides,
  localActorIds,
  installedSkillOverrides,
  isSpeaking = false,
  isStreaming = false,
  isChainBotActive = false,
  isPinned = false,
  threadKind,
  threadTargetId,
  readReceipts,
  multiSelectMode = false,
  isSelected = false,
  onToggleSelect,
  onEnterMultiSelect,
  onReply,
  onForward,
  onPickBot,
  onToggleSpeak,
  onTogglePin,
  onToggleReaction,
  onResolveCard,
  onResolveEmailCard,
  onSubmitLoginCard,
  blindTaskLineId,
  onApproveTaskCard,
  onCancelTaskCard,
  onStopTaskCard,
  onAddTaskCard,
  onAnswerInterview,
  onCancelInterview,
  onControlThreadLoop,
  onAdoptBlind,
  onSaveBlindReference,
  onInstallSkill,
  onImportSharedSkill,
  onOpenCapsule,
  onOpenDoc,
  onOpenAttachment,
  onSavePdfToDocs,
  onOpenLocalFileLink,
  onOpenBotProfile,
  onOpenFriendProfile,
  projectId,
  onCreateGuardrail,
  precedingUserMsgIsMe = false,
  activeTaskLineSteps,
  onStopGeneration,
  onContinueBotMessage,
  stopping = false,
  liveNow,
}: ChatMessageItemProps) {
  const [copied, setCopied] = useState(false);
  const [continuingBot, setContinuingBot] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [pickOpen, setPickOpen] = useState(false);
  const [readReceiptOpen, setReadReceiptOpen] = useState(false);
  const [actionSheetOpen, setActionSheetOpen] = useState(false);
  const [guardrailSheetOpen, setGuardrailSheetOpen] = useState(false);
  const [guardrailDraft, setGuardrailDraft] = useState("");
  const [guardrailScope, setGuardrailScope] = useState<"bot" | "project">("bot");
  const [guardrailSaving, setGuardrailSaving] = useState(false);
  const [guardrailFeedback, setGuardrailFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [actionAnchorRect, setActionAnchorRect] = useState<{
    top: number;
    bottom: number;
    left: number;
    right: number;
    width: number;
    height: number;
  } | null>(null);
  const [processExpanded, setProcessExpanded] = useState(false);
  const [approvalDetailsOpen, setApprovalDetailsOpen] = useState(false);
  const [loopControlBusy, setLoopControlBusy] = useState<"pause" | "resume" | "stop" | null>(null);
  const [installingSkill, setInstallingSkill] = useState(false);
  const [skillInstallError, setSkillInstallError] = useState<string | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressFiredRef = useRef(false);

  const memberMatcher = useMemo(() => {
    if (conversationMembers) {
      return compileMemberMatcher(conversationMembers);
    }
    const fallbackMembers: InlineMentionMember[] = [];
    for (const b of groupBots) {
      fallbackMembers.push({ id: `bot-${b.id}`, kind: "bot", name: b.name, bot: b });
    }
    if (fallbackBot && !groupBots.some((b) => b.id === fallbackBot.id)) {
      fallbackMembers.push({ id: `bot-${fallbackBot.id}`, kind: "bot", name: fallbackBot.name, bot: fallbackBot });
    }
    for (const f of friends) {
      fallbackMembers.push({
        id: `friend-${f.id}`,
        kind: "human",
        name: f.name,
        avatarUrl: resolveAuthedMediaUrl(f.avatarUrl, apiBase),
      });
    }
    return compileMemberMatcher(fallbackMembers);
  }, [conversationMembers, groupBots, fallbackBot, friends, apiBase]);

  // Bot Avatar Defense-in-Depth: whenever msg.role === "bot" and a Bot matches senderBotId or senderName,
  // ALWAYS treat it as a Bot and render BotAvatar — never grey human initials even if isRemoteFriend was set.
  const matchedBotIdentity = useMemo<Bot | undefined>(() => {
    if (msg.role === "user" || msg.role === "system") return undefined;
    if (msg.senderBotId) {
      const exact = botMap.get(msg.senderBotId);
      if (exact) return exact;
      for (const candidate of botMap.values()) {
        if (candidate.id.endsWith(`:${msg.senderBotId}`) || msg.senderBotId.endsWith(`:${candidate.id}`)) {
          return candidate;
        }
      }
    }
    if (msg.role === "bot" && msg.senderName) {
      const normalizedName = (msg.senderName ?? "").trim().toLowerCase();
      if (normalizedName) {
        const fromGroup = groupBots.find((b) => (b.name ?? "").trim().toLowerCase() === normalizedName);
        if (fromGroup) return fromGroup;
        for (const candidate of botMap.values()) {
          if ((candidate.name ?? "").trim().toLowerCase() === normalizedName) return candidate;
        }
      }
    }
    return undefined;
  }, [msg.role, msg.senderBotId, msg.senderName, botMap, groupBots]);

  const isDefiniteBotMessage = Boolean(
    msg.role === "bot" && (matchedBotIdentity || msg.senderBotId || (!msg.senderFriendId && !msg.isRemoteFriend)),
  );

  const isRemoteHuman = !isDefiniteBotMessage && Boolean(
    msg.isRemoteFriend ||
      msg.senderFriendId ||
      (!msg.senderBotId && msg.role !== "user" && msg.role !== "system"),
  );

  const matchedFriend = useMemo(() => {
    if (!isRemoteHuman || friends.length === 0) return undefined;
    if (msg.senderFriendId) {
      const byId = friends.find((f) => f.id === msg.senderFriendId);
      if (byId) return byId;
    }
    if (msg.senderName) {
      const needle = (msg.senderName ?? "").trim().toLowerCase();
      if (needle) {
        return friends.find((f) => (f.name ?? "").trim().toLowerCase() === needle);
      }
    }
    return undefined;
  }, [isRemoteHuman, friends, msg.senderFriendId, msg.senderName]);

  const rawSenderBot = useMemo<Bot | undefined>(() => {
    if (msg.role === "user" || msg.role === "system" || isRemoteHuman) return undefined;
    if (matchedBotIdentity) return matchedBotIdentity;
    return fallbackBot;
  }, [msg.role, isRemoteHuman, matchedBotIdentity, fallbackBot]);

  const msgMeta = msg as Message & {
    senderAvatarShape?: string | null;
    senderAvatarColor?: string | null;
    avatarShape?: string | null;
    avatarColor?: string | null;
  };
  const senderBot = useMemo(() => {
    if (msg.role === "user" || msg.role === "system" || isRemoteHuman) return undefined;
    const syncedShape =
      rawSenderBot?.avatarShape?.trim() ||
      msgMeta.senderAvatarShape?.trim() ||
      msgMeta.avatarShape?.trim() ||
      undefined;
    const syncedColor =
      rawSenderBot?.avatarColor?.trim() ||
      msgMeta.senderAvatarColor?.trim() ||
      msgMeta.avatarColor?.trim() ||
      undefined;
    if (rawSenderBot) {
      return {
        ...rawSenderBot,
        avatarShape: syncedShape,
        avatarColor: syncedColor,
      };
    }
    if (syncedShape || syncedColor || msg.senderBotId || msg.senderName) {
      return {
        id: msg.senderBotId || msg.senderName || "remote-bot",
        name: msg.senderName || "AI",
        avatarShape: syncedShape,
        avatarColor: syncedColor,
      };
    }
    return undefined;
  }, [msg.role, isRemoteHuman, rawSenderBot, msgMeta.senderAvatarShape, msgMeta.avatarShape, msgMeta.senderAvatarColor, msgMeta.avatarColor, msg.senderBotId, msg.senderName]);

  const canPickBot = Boolean(onPickBot && groupBots.length > 0 && !msg.id.startsWith("local-"));
  const effectivePinned = isPinned || Boolean(msg.pinned);

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const isInteractiveTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof HTMLElement)) return false;
    return Boolean(target.closest("button, a, input, textarea, select, pre, img"));
  };

  const captureAnchorRect = (el: EventTarget | null) => {
    if (el instanceof HTMLElement) {
      const r = el.getBoundingClientRect();
      setActionAnchorRect({ top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height });
    }
  };

  const touchOriginRef = useRef<{ x: number; y: number } | null>(null);

  const handleBubbleClick = () => {
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
    }
    // Single-tap intentionally does NOT open the WeChat-style action menu to avoid accidental popups while scrolling.
  };

  const handleBubbleTouchStart = (e: React.TouchEvent) => {
    if (multiSelectMode || isStreaming || isInteractiveTarget(e.target)) return;
    const targetEl = e.currentTarget;
    const touch = e.touches[0];
    touchOriginRef.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
    longPressFiredRef.current = false;
    clearLongPress();
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      longPressFiredRef.current = true;
      try {
        window.getSelection?.()?.removeAllRanges();
      } catch {
        // ignore selection clear errors
      }
      try {
        navigator.vibrate?.(10);
      } catch {
        // ignore vibration unsupported
      }
      captureAnchorRect(targetEl);
      setActionSheetOpen(true);
    }, 320);
  };

  const handleBubbleTouchMove = (e: React.TouchEvent) => {
    if (!longPressTimerRef.current || !touchOriginRef.current) return;
    const touch = e.touches[0];
    if (!touch) return;
    const dx = Math.abs(touch.clientX - touchOriginRef.current.x);
    const dy = Math.abs(touch.clientY - touchOriginRef.current.y);
    if (dx > 8 || dy > 8) {
      clearLongPress();
      touchOriginRef.current = null;
    }
  };

  const handleBubbleTouchEnd = () => {
    clearLongPress();
    touchOriginRef.current = null;
  };

  const handleCopy = async () => {
    const text = (msg.text || "").trim();
    if (!text && (!msg.attachments || msg.attachments.length === 0)) return;
    try {
      if (msg.attachments && msg.attachments.length > 0 && !text) {
        const items = msg.attachments.map((att) => {
          const raw = att.url || (att.id ? `/api/files/raw?attachmentId=${encodeURIComponent(att.id)}` : "");
          return {
            url: resolveMobileFileUrl(raw, apiBase),
            mimeType: att.mimeType,
            fileName: att.name,
            fallbackText: resolveMobileFileUrl(raw, apiBase) || att.name,
          };
        });
        await copyMobileFilesToClipboard(items, { apiBase });
      } else if (text) {
        await navigator.clipboard.writeText(msg.text);
      }
    } catch {
      // Ignore in restricted frames
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const handleSelectPickBot = (bot: Bot) => {
    setPickOpen(false);
    void onPickBot?.(msg.id, bot.id);
  };

  const skill = msg.skillShare;
  const isSkillInstalled = skill
    ? (installedSkillOverrides[skill.skillId] ??
      skills.some((s) => (s.id === skill.skillId || s.slug === skill.slug) && s.installed))
    : false;

  const handleInstallSharedSkillClick = async () => {
    if (!skill || isSkillInstalled || installingSkill) return;
    setInstallingSkill(true);
    setSkillInstallError(null);
    try {
      if (onImportSharedSkill) {
        const res = await onImportSharedSkill(skill, msg);
        if (res === false) {
          setSkillInstallError("安装失败，请重试");
        }
      } else {
        onInstallSkill(skill.skillId);
      }
    } finally {
      setInstallingSkill(false);
    }
  };

  const renderSkillShareCard = () => {
    if (!skill) return null;
    return (
      <div
        className="tp-action-card"
        style={{
          width: "100%",
          maxWidth: 320,
          textAlign: "left",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <Sparkles size={13} strokeWidth={1.8} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
            <span
              style={{
                fontSize: 13.5,
                fontWeight: 500,
                color: "var(--m-ink)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {skill.name}
            </span>
          </div>
          <span
            className="tp-tabular"
            style={{
              fontSize: 10.5,
              fontWeight: 500,
              padding: "1.5px 7px",
              borderRadius: 999,
              background: "var(--m-subtle)",
              color: "var(--m-ink-2)",
              flexShrink: 0,
            }}
          >
            v{skill.version || "1.0.0"}
          </span>
        </div>
        {skill.description && (
          <div style={{ fontSize: 12.5, color: "var(--m-ink-2)", lineHeight: 1.5 }}>{skill.description}</div>
        )}
        {skillInstallError && (
          <div style={{ fontSize: 11.5, color: "var(--status-danger, #DC2626)" }}>{skillInstallError}</div>
        )}
        <div
          className="tp-hairline-t"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            paddingTop: 7,
            gap: 8,
          }}
        >
          <span
            style={{
              fontSize: 11.5,
              color: "var(--m-ink-3)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            @{skill.author || "P2P"} · {skill.slug}
          </span>
          <button
            type="button"
            disabled={isSkillInstalled || installingSkill}
            onClick={() => void handleInstallSharedSkillClick()}
            className="tp-tap"
            style={{
              height: 30,
              minHeight: 30,
              padding: "0 12px",
              borderRadius: 9,
              border: isSkillInstalled ? "0.5px solid var(--m-border)" : "none",
              background: isSkillInstalled ? "var(--m-surface)" : "var(--m-capsule-bg)",
              color: isSkillInstalled ? "var(--m-ink-3)" : "var(--m-capsule-ink)",
              fontSize: 12,
              fontWeight: 500,
              gap: 4,
              flexShrink: 0,
            }}
          >
            {installingSkill ? (
              <Loader2 size={12} className="animate-spin" />
            ) : isSkillInstalled ? (
              <Check size={12} />
            ) : (
              <Download size={12} />
            )}
            <span>{installingSkill ? "安装中…" : isSkillInstalled ? "已安装" : "一键安装"}</span>
          </button>
        </div>
      </div>
    );
  };

  const renderLightbox = () =>
    lightboxUrl ? (
      <div
        onClick={() => setLightboxUrl(null)}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 999,
          background: "rgba(0,0,0,0.88)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 16,
        }}
      >
        <button
          type="button"
          onClick={() => setLightboxUrl(null)}
          style={{
            position: "fixed",
            top: "calc(var(--tp-safe-top, 44px) + 12px)",
            right: 16,
            width: 36,
            height: 36,
            borderRadius: 999,
            border: "none",
            background: "rgba(255,255,255,0.18)",
            color: "#fff",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
          }}
        >
          <X size={18} />
        </button>
        <img src={lightboxUrl} alt="" style={{ maxWidth: "100%", maxHeight: "88vh", borderRadius: 10 }} />
      </div>
    ) : null;

  const handleOpenGuardrailSheet = () => {
    setActionSheetOpen(false);
    setGuardrailDraft("");
    setGuardrailScope("bot");
    setGuardrailFeedback(null);
    setGuardrailSheetOpen(true);
  };

  const handleSubmitGuardrail = async () => {
    const trimmed = guardrailDraft.trim();
    if (!trimmed || !onCreateGuardrail || guardrailSaving) return;
    setGuardrailSaving(true);
    setGuardrailFeedback(null);
    try {
      const res = await onCreateGuardrail({
        scope: guardrailScope,
        botId: msg.senderBotId ?? fallbackBot?.id,
        mistakeText: trimmed,
        sourceMessageId: msg.id,
      });
      if (res.ok) {
        setGuardrailFeedback({ tone: "ok", text: "已立好护栏，后续将自动生效" });
        setGuardrailDraft("");
        window.setTimeout(() => {
          setGuardrailSheetOpen(false);
          setGuardrailFeedback(null);
        }, 900);
      } else {
        setGuardrailFeedback({ tone: "err", text: res.error ?? "创建护栏失败，请重试" });
      }
    } catch {
      setGuardrailFeedback({ tone: "err", text: "网络异常，创建失败" });
    } finally {
      setGuardrailSaving(false);
    }
  };

  const renderGuardrailSheet = () => {
    if (!guardrailSheetOpen || typeof document === "undefined") return null;
    return createPortal(
      <div
        className="tp-sheet-backdrop"
        style={{ zIndex: 130 }}
        onClick={() => !guardrailSaving && setGuardrailSheetOpen(false)}
      >
        <div
          className="tp-sheet-panel tp-safe-bottom"
          style={{ padding: "14px 16px 18px", display: "flex", flexDirection: "column", gap: 12 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Shield size={15} strokeWidth={2} style={{ color: "var(--m-ink)" }} />
              <span style={{ fontSize: 15, fontWeight: 650, color: "var(--m-ink)" }}>
                立护栏 · 避免再犯
              </span>
            </div>
            <button
              type="button"
              aria-label="关闭立护栏弹窗"
              disabled={guardrailSaving}
              onClick={() => setGuardrailSheetOpen(false)}
              className="tp-tap"
              style={{ border: "none", background: "transparent", color: "var(--m-ink-3)", minWidth: 28, minHeight: 28 }}
            >
              <X size={16} />
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              autoFocus
              type="text"
              value={guardrailDraft}
              onChange={(e) => setGuardrailDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleSubmitGuardrail();
                }
              }}
              placeholder="用一句话说明以后别再犯什么，如：改库前必须先备份…"
              style={{
                flex: 1,
                height: 38,
                borderRadius: 10,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                padding: "0 11px",
                fontSize: 13,
                outline: "none",
              }}
            />
            <button
              type="button"
              disabled={!guardrailDraft.trim() || guardrailSaving}
              onClick={() => void handleSubmitGuardrail()}
              className="tp-tap"
              style={{
                height: 38,
                minHeight: 38,
                padding: "0 14px",
                borderRadius: 10,
                border: "none",
                background: guardrailDraft.trim() ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                color: guardrailDraft.trim() ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                fontSize: 13,
                fontWeight: 600,
                flexShrink: 0,
              }}
            >
              {guardrailSaving ? "保存中…" : "立护栏"}
            </button>
          </div>

          {projectId && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>生效范围</span>
              <div style={{ display: "inline-flex", padding: 2, borderRadius: 999, background: "var(--m-subtle)" }}>
                {(
                  [
                    { id: "bot" as const, label: "仅此 Bot" },
                    { id: "project" as const, label: "整个项目" },
                  ] as const
                ).map((opt) => {
                  const active = guardrailScope === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setGuardrailScope(opt.id)}
                      style={{
                        height: 24,
                        padding: "0 10px",
                        borderRadius: 999,
                        border: "none",
                        background: active ? "var(--m-surface)" : "transparent",
                        color: active ? "var(--m-ink)" : "var(--m-ink-3)",
                        fontSize: 11,
                        fontWeight: active ? 600 : 450,
                        cursor: "pointer",
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {guardrailFeedback && (
            <div
              style={{
                fontSize: 12,
                color: guardrailFeedback.tone === "ok" ? "var(--status-online, #16a34a)" : "#DC2626",
              }}
            >
              {guardrailFeedback.text}
            </div>
          )}
        </div>
      </div>,
      document.body,
    );
  };

  const renderActionPopover = () => (
    <MessageActionPopover
      open={actionSheetOpen}
      anchorRect={actionAnchorRect}
      msg={msg}
      localActorIds={localActorIds}
      canPickBot={canPickBot}
      effectivePinned={effectivePinned}
      isSpeaking={isSpeaking}
      copied={copied}
      onClose={() => setActionSheetOpen(false)}
      onToggleReaction={onToggleReaction ? (emoji) => onToggleReaction(msg.id, emoji) : undefined}
      onReply={onReply ? () => onReply(msg) : undefined}
      onCopy={msg.text || (msg.attachments && msg.attachments.length > 0) ? () => void handleCopy() : undefined}
      onForward={onForward ? () => onForward(msg) : undefined}
      onMultiSelect={onEnterMultiSelect ? () => onEnterMultiSelect(msg.id) : undefined}
      onOpenPickBot={canPickBot ? () => setPickOpen(true) : undefined}
      onTogglePin={onTogglePin ? () => onTogglePin(msg.id) : undefined}
      onOpenGuardrail={msg.role === "bot" && onCreateGuardrail ? handleOpenGuardrailSheet : undefined}
      onToggleSpeak={
        isTtsSupported() && msg.text
          ? () => (onToggleSpeak ? onToggleSpeak(msg) : speakMessage(msg.id, msg.text, { apiBase }))
          : undefined
      }
    />
  );

  const renderSelectableRow = (rowContent: React.ReactNode) => {
    if (!multiSelectMode) return rowContent;
    return (
      <div
        className={`tp-msg-select-wrap is-selectable ${isSelected ? "is-selected" : ""}`}
        onClick={(e) => {
          e.stopPropagation();
          onToggleSelect?.(msg.id);
        }}
      >
        <span className={`tp-msg-select-check ${isSelected ? "is-checked" : ""}`} aria-checked={isSelected} role="checkbox">
          {isSelected && <Check size={12.5} strokeWidth={2.6} />}
        </span>
        <div style={{ flex: 1, minWidth: 0, pointerEvents: "none" }}>{rowContent}</div>
      </div>
    );
  };

  const hasReactions = Boolean(msg.reactions && msg.reactions.length > 0);

  const readByReaders = useMemo<ThreadReadReceipt[]>(() => {
    if (msg.role !== "user" || msg.id.startsWith("local-") || !readReceipts) return [];
    if (threadKind === "friend_dm") {
      let peerReceipt: ThreadReadReceipt | undefined;
      if (threadTargetId && readReceipts[threadTargetId]) {
        peerReceipt = readReceipts[threadTargetId];
      } else {
        for (const [uid, rec] of Object.entries(readReceipts)) {
          if (!localActorIds?.has(uid) && rec) {
            peerReceipt = rec;
            break;
          }
        }
      }
      if (peerReceipt && peerReceipt.lastReadAt >= msg.createdAt) {
        return [peerReceipt];
      }
      return [];
    }
    if (threadKind === "group") {
      const list: ThreadReadReceipt[] = [];
      for (const [uid, rec] of Object.entries(readReceipts)) {
        if (!localActorIds?.has(uid) && rec && rec.lastReadAt >= msg.createdAt) {
          list.push(rec);
        }
      }
      list.sort((a, b) => b.lastReadAt - a.lastReadAt);
      return list;
    }
    return [];
  }, [msg.role, msg.id, msg.createdAt, readReceipts, threadKind, threadTargetId, localActorIds]);

  const formatReadReceiptTime = (ts: number): string => {
    const d = new Date(ts);
    const now = new Date();
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    if (
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate()
    ) {
      return `${hh}:${mm}`;
    }
    const mo = String(d.getMonth() + 1).padStart(2, "0");
    const da = String(d.getDate()).padStart(2, "0");
    return `${mo}-${da} ${hh}:${mm}`;
  };

  const renderUserReadReceipt = () => {
    if (msg.role !== "user") return null;
    if (threadKind === "friend_dm") {
      if (readByReaders.length > 0) {
        return (
          <button
            type="button"
            aria-label="查看已读时间"
            aria-expanded={readReceiptOpen}
            onTouchStart={(e) => e.stopPropagation()}
            onTouchEnd={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setReadReceiptOpen((prev) => !prev);
            }}
            style={{
              border: "none",
              background: "transparent",
              padding: "0 2px",
              margin: 0,
              color: "inherit",
              fontSize: 10,
              fontWeight: 500,
              display: "inline-flex",
              alignItems: "center",
              gap: 2.5,
              cursor: "pointer",
              lineHeight: 1.2,
              flexShrink: 0,
            }}
          >
            <CheckCheck size={12.5} strokeWidth={2.2} style={{ color: "#16A34A", flexShrink: 0 }} />
            <span>已读</span>
          </button>
        );
      }
      return <Check size={11.5} strokeWidth={2} style={{ opacity: 0.78, flexShrink: 0 }} />;
    }
    if (threadKind === "group" && readByReaders.length >= 1) {
      return (
        <button
          type="button"
          aria-label={`查看 ${readByReaders.length} 人已读详情`}
          aria-expanded={readReceiptOpen}
          onTouchStart={(e) => e.stopPropagation()}
          onTouchEnd={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            setReadReceiptOpen((prev) => !prev);
          }}
          style={{
            border: "none",
            background: "transparent",
            padding: "0 2px",
            margin: 0,
            color: "inherit",
            fontSize: 10,
            fontWeight: 550,
            display: "inline-flex",
            alignItems: "center",
            gap: 2,
            cursor: "pointer",
            textDecoration: readReceiptOpen ? "underline" : "none",
            lineHeight: 1.2,
            flexShrink: 0,
          }}
        >
          <span>{readByReaders.length}人已读</span>
        </button>
      );
    }
    return null;
  };

  const renderReadReceiptPopover = () => {
    if (!readReceiptOpen || readByReaders.length === 0) return null;
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          alignSelf: "flex-end",
          marginTop: 5,
          minWidth: 184,
          maxWidth: 264,
          borderRadius: 12,
          border: "0.5px solid var(--m-border)",
          background: "var(--m-surface)",
          boxShadow: "0 6px 20px rgba(0, 0, 0, 0.08)",
          padding: "7px 10px",
          display: "flex",
          flexDirection: "column",
          gap: 6,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            fontSize: 11,
            fontWeight: 600,
            color: "var(--m-ink-3)",
          }}
        >
          <span>{readByReaders.length > 1 ? `已读 · ${readByReaders.length}人` : "已读详情"}</span>
          <button
            type="button"
            aria-label="收起已读详情"
            onClick={(e) => {
              e.stopPropagation();
              setReadReceiptOpen(false);
            }}
            style={{
              border: "none",
              background: "transparent",
              color: "var(--m-ink-3)",
              padding: 0,
              display: "inline-flex",
              alignItems: "center",
              cursor: "pointer",
            }}
          >
            <X size={12} />
          </button>
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 5,
            maxHeight: 152,
            overflowY: "auto",
          }}
        >
          {readByReaders.map((reader) => {
            const matchedFriend = friends?.find((f) => f.id === reader.userId);
            const displayName = reader.userName?.trim() || matchedFriend?.name || "成员";
            const avatarUrl = resolveAuthedMediaUrl(reader.avatar ?? matchedFriend?.avatarUrl, apiBase);
            return (
              <div
                key={reader.userId}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
                  <PersonAvatar name={displayName} avatarUrl={avatarUrl} size={20} />
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 550,
                      color: "var(--m-ink)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {displayName}
                  </span>
                </div>
                <span
                  className="tp-tabular"
                  style={{
                    fontSize: 11,
                    color: "var(--m-ink-3)",
                    flexShrink: 0,
                  }}
                >
                  {formatReadReceiptTime(reader.lastReadAt)}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const renderUserMeta = (inline: boolean) => (
    <span className={inline ? "tp-msg-meta-inline" : "tp-msg-time"}>
      <span>{formatShortTime(msg.createdAt)}</span>
      {renderUserReadReceipt()}
    </span>
  );

  if (msg.role === "system") {
    return (
      <div style={{ textAlign: "center", fontSize: 11.5, color: "var(--m-ink-3)", padding: "2px 12px" }}>
        {msg.text}
      </div>
    );
  }

  // ── 1. ME (Right-Aligned Crisp Tactile Bubble) ────────────────────────────
  if (msg.role === "user") {
    const capMeta = msg.contextCapsule ? capsulePrefix(msg.contextCapsule.targetKind) : null;
    const CapIcon = capMeta?.Icon ?? FileText;
    return renderSelectableRow(
      <div className="tp-msg-row-user">
        {quotedMsg && <CompactReplyQuote quotedMsg={quotedMsg} align="right" />}

        {msg.contextCapsule && (
          <button
            type="button"
            onClick={() => msg.contextCapsule && onOpenCapsule(msg.contextCapsule)}
            style={{
              marginBottom: 5,
              padding: "4px 10px",
              borderRadius: 999,
              border: "none",
              background: "var(--m-subtle)",
              color: "var(--m-ink-2)",
              fontSize: 11.5,
              fontWeight: 550,
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              cursor: "pointer",
            }}
          >
            <CapIcon size={12} />
            <span>
              关于 {capMeta?.label} · {msg.contextCapsule.title}
              {msg.contextCapsule.selectionLabel ? ` · ${msg.contextCapsule.selectionLabel}` : ""}
            </span>
          </button>
        )}

        {msg.attachments && msg.attachments.length > 0 && (
          <div style={{ marginBottom: msg.text ? 6 : 0 }}>
            <MobileAttachmentsStrip
              attachments={msg.attachments}
              apiBase={apiBase}
              onPreview={setLightboxUrl}
              onOpenAttachment={onOpenAttachment}
              onSavePdfToDocs={onSavePdfToDocs}
            />
          </div>
        )}

        {msg.kind === "skill_share" && skill ? (
          <div
            onClick={handleBubbleClick}
            onTouchStart={handleBubbleTouchStart}
            onTouchMove={handleBubbleTouchMove}
            onTouchEnd={handleBubbleTouchEnd}
            onTouchCancel={handleBubbleTouchEnd}
            onContextMenu={(e) => {
              if (multiSelectMode) return;
              e.preventDefault();
              captureAnchorRect(e.currentTarget);
              setActionSheetOpen(true);
            }}
            style={{ maxWidth: "84%" }}
          >
            {renderSkillShareCard()}
            <div className="tp-msg-bottom-row">
              {hasReactions && (
                <MessageReactionPills
                  reactions={msg.reactions}
                  localActorIds={localActorIds}
                  align="left"
                  onToggleReaction={onToggleReaction ? (emoji) => onToggleReaction(msg.id, emoji) : undefined}
                />
              )}
              {renderUserMeta(false)}
            </div>
          </div>
        ) : msg.text ? (
          <div
            className="tp-msg-bubble-user"
            onClick={handleBubbleClick}
            onTouchStart={handleBubbleTouchStart}
            onTouchMove={handleBubbleTouchMove}
            onTouchEnd={handleBubbleTouchEnd}
            onTouchCancel={handleBubbleTouchEnd}
            onContextMenu={(e) => {
              if (multiSelectMode) return;
              e.preventDefault();
              captureAnchorRect(e.currentTarget);
              setActionSheetOpen(true);
            }}
          >
            {!hasReactions ? (
              <div className="tp-msg-inline-flow">
                <span>{renderPlainTextWithMentions(msg.text, memberMatcher, true)}</span>
                {renderUserMeta(true)}
              </div>
            ) : (
              <>
                <div>{renderPlainTextWithMentions(msg.text, memberMatcher, true)}</div>
                <div className="tp-msg-bottom-row">
                  <MessageReactionPills
                    reactions={msg.reactions}
                    localActorIds={localActorIds}
                    align="left"
                    onToggleReaction={onToggleReaction ? (emoji) => onToggleReaction(msg.id, emoji) : undefined}
                  />
                  {renderUserMeta(false)}
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="tp-msg-bottom-row" style={{ width: "fit-content", maxWidth: "82%" }}>
            {hasReactions && (
              <MessageReactionPills
                reactions={msg.reactions}
                localActorIds={localActorIds}
                align="right"
                onToggleReaction={onToggleReaction ? (emoji) => onToggleReaction(msg.id, emoji) : undefined}
              />
            )}
            {renderUserMeta(false)}
          </div>
        )}

        {pickOpen && canPickBot && (
          <InlineBotPickerStrip bots={groupBots} align="right" onSelect={handleSelectPickBot} />
        )}

        {renderReadReceiptPopover()}

        {renderActionPopover()}
        {renderLightbox()}
      </div>,
    );
  }

  const notifierFields = msg as Message & { isNotifier?: boolean; notifierBadge?: string };
  const isNotifierMsg = Boolean(notifierFields.isNotifier);
  const notifierBadgeText = notifierFields.notifierBadge || "通知器";
  const presentation = parseBotMessagePresentation(msg);
  const senderDisplayName = isRemoteHuman
    ? (matchedFriend?.name ?? msg.senderName ?? "好友")
    : (msg.senderName ?? rawSenderBot?.name ?? "AI");
  const remoteAvatarUrl = resolveAuthedMediaUrl(
    msg.senderAvatarUrl ?? matchedFriend?.avatarUrl ?? null,
    apiBase,
  );

  // ── 2. HUMAN TEAMMATE (Left-Aligned True Elevated IM Chat Bubble) ─────────
  if (isRemoteHuman) {
    const resolvedFriendId =
      matchedFriend?.id ??
      msg.senderFriendId ??
      (threadKind === "friend_dm" ? threadTargetId : undefined);
    return renderSelectableRow(
      <div className="tp-msg-row-human">
        <button
          type="button"
          aria-label={resolvedFriendId ? `查看 ${senderDisplayName} 资料` : senderDisplayName}
          onClick={(e) => {
            e.stopPropagation();
            if (resolvedFriendId && onOpenFriendProfile) {
              onOpenFriendProfile(resolvedFriendId);
            }
          }}
          style={{
            padding: 0,
            paddingTop: 2,
            border: "none",
            background: "transparent",
            flexShrink: 0,
            cursor: resolvedFriendId && onOpenFriendProfile ? "pointer" : "default",
            display: "inline-flex",
            alignSelf: "flex-start",
          }}
        >
          <PersonAvatar
            name={senderDisplayName}
            avatarUrl={remoteAvatarUrl}
            size={36}
            online={matchedFriend?.status === "online"}
          />
        </button>

        <div style={{ flex: 1, minWidth: 0, maxWidth: "82%", display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 4 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, paddingLeft: 2 }}>
            <span style={{ fontSize: 12, fontWeight: 550, color: "var(--m-ink-2)", letterSpacing: "-0.01em" }}>
              {senderDisplayName}
            </span>
            {isNotifierMsg && (
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 550,
                  color: "var(--m-ink-2)",
                  background: "var(--m-subtle)",
                  border: "0.5px solid var(--m-border)",
                  padding: "1px 6.5px",
                  borderRadius: 999,
                  lineHeight: 1.4,
                }}
              >
                {notifierBadgeText}
              </span>
            )}
            {effectivePinned && (
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 600,
                  color: "var(--m-capsule-ink)",
                  background: "var(--m-capsule-bg)",
                  padding: "1px 6px",
                  borderRadius: 999,
                }}
              >
                已置顶
              </span>
            )}
          </div>

          {quotedMsg && <CompactReplyQuote quotedMsg={quotedMsg} align="left" />}

          {msg.attachments && msg.attachments.length > 0 && (
            <MobileAttachmentsStrip
              attachments={msg.attachments}
              apiBase={apiBase}
              onPreview={setLightboxUrl}
              onOpenAttachment={onOpenAttachment}
              onSavePdfToDocs={onSavePdfToDocs}
            />
          )}

          {skill ? (
            <div
              onClick={handleBubbleClick}
              onTouchStart={handleBubbleTouchStart}
              onTouchMove={handleBubbleTouchMove}
              onTouchEnd={handleBubbleTouchEnd}
              onTouchCancel={handleBubbleTouchEnd}
              onContextMenu={(e) => {
                if (multiSelectMode) return;
                e.preventDefault();
                captureAnchorRect(e.currentTarget);
                setActionSheetOpen(true);
              }}
              style={{ width: "100%" }}
            >
              {renderSkillShareCard()}
              <div className="tp-msg-bottom-row">
                {hasReactions && (
                  <MessageReactionPills
                    reactions={msg.reactions}
                    localActorIds={localActorIds}
                    align="left"
                    onToggleReaction={onToggleReaction ? (emoji) => onToggleReaction(msg.id, emoji) : undefined}
                  />
                )}
                <span className="tp-msg-time">{formatShortTime(msg.createdAt)}</span>
              </div>
            </div>
          ) : presentation.bodyText ? (
            <div
              className="tp-msg-bubble-human"
              onClick={handleBubbleClick}
              onTouchStart={handleBubbleTouchStart}
              onTouchMove={handleBubbleTouchMove}
              onTouchEnd={handleBubbleTouchEnd}
              onTouchCancel={handleBubbleTouchEnd}
              onContextMenu={(e) => {
                if (multiSelectMode) return;
                e.preventDefault();
                captureAnchorRect(e.currentTarget);
                setActionSheetOpen(true);
              }}
            >
              {!hasReactions ? (
                <div className="tp-msg-inline-flow">
                  <span>{renderPlainTextWithMentions(presentation.bodyText, memberMatcher, false)}</span>
                  <span className="tp-msg-meta-inline">{formatShortTime(msg.createdAt)}</span>
                </div>
              ) : (
                <>
                  <div>{renderPlainTextWithMentions(presentation.bodyText, memberMatcher, false)}</div>
                  <div className="tp-msg-bottom-row">
                    <MessageReactionPills
                      reactions={msg.reactions}
                      localActorIds={localActorIds}
                      align="left"
                      onToggleReaction={onToggleReaction ? (emoji) => onToggleReaction(msg.id, emoji) : undefined}
                    />
                    <span className="tp-msg-time">{formatShortTime(msg.createdAt)}</span>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="tp-msg-bottom-row" style={{ width: "fit-content", maxWidth: "100%" }}>
              {hasReactions && (
                <MessageReactionPills
                  reactions={msg.reactions}
                  localActorIds={localActorIds}
                  align="left"
                  onToggleReaction={onToggleReaction ? (emoji) => onToggleReaction(msg.id, emoji) : undefined}
                />
              )}
              <span className="tp-msg-time">{formatShortTime(msg.createdAt)}</span>
            </div>
          )}

          {pickOpen && canPickBot && (
            <InlineBotPickerStrip bots={groupBots} align="left" onSelect={handleSelectPickBot} />
          )}
        </div>

        {renderActionPopover()}
        {renderLightbox()}
      </div>,
    );
  }

  const handleOpenFileLink = (href: string, label: string) => {
    const filePath = normalizeLocalFilePath(href);
    const fileName = filePath.split("/").pop() || "file";
    const rawPath =
      rawSenderBot?.isRemoteFriendBot && rawSenderBot.ownerNodeId
        ? `/api/files/raw?path=${encodeURIComponent(filePath)}&peerNodeId=${encodeURIComponent(rawSenderBot.ownerNodeId)}&messageId=${encodeURIComponent(msg.id)}`
        : `/api/files/raw?path=${encodeURIComponent(filePath)}`;
    const resolvedUrl = resolveMobileFileUrl(rawPath, apiBase);
    if (onOpenAttachment) {
      const isImage = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(fileName);
      const syntheticAtt: ChatAttachment = {
        id: "",
        name: fileName,
        mimeType: "",
        sizeBytes: 0,
        kind: isImage ? "image" : "file",
        url: rawPath,
        localPath: filePath,
      };
      if (onOpenAttachment(syntheticAtt, resolvedUrl)) {
        return;
      }
    }
    onOpenLocalFileLink?.(filePath, label || fileName);
  };

  // ── 3. AI BOT (Left-Aligned Unified Hot Bubble) ───────────────────────────
  const chainMessages = coalescedPriorMessages.length > 0 ? [...coalescedPriorMessages, msg] : [msg];

  const card: ActionCardPayload | null = msg.actionCard
    ? { ...msg.actionCard, status: cardStatusOverrides[msg.actionCard.id] ?? msg.actionCard.status }
    : null;

  const resolveBotById = (botId?: string | null): Bot | undefined => {
    if (botId) {
      const exact = botMap.get(botId);
      if (exact) return exact;
      for (const candidate of botMap.values()) {
        if (candidate.id.endsWith(`:${botId}`) || botId.endsWith(`:${candidate.id}`)) {
          return candidate;
        }
      }
    }
    return rawSenderBot;
  };

  const isTerminalPhase = (phaseRaw: unknown): boolean => {
    const p = String(phaseRaw ?? "");
    return p === "cancelled" || p === "stopped" || p === "completed" || p === "done" || p === "failed";
  };

  const isLightweightStepCard = (cm: Message): boolean => {
    const tc = cm.liveTaskCard;
    if (!tc) return false;
    if (cm.kind === "task_card") return false;
    if (tc.phase === "awaiting_approval") return false;
    if ((tc.workers?.length ?? 0) > 0) return false;
    if ((tc.claimPool?.tasks?.length ?? 0) > 0) return false;
    if (tc.blindResult) return false;
    return Boolean(tc.steps && tc.steps.length > 0);
  };

  // Lightweight liveTaskCard.steps attached to a streaming text message (e.g. pushed by /api/p2p/sync/bot-status)
  const chainInlineLiveSteps = useMemo<LiveStepItem[]>(() => {
    for (let i = chainMessages.length - 1; i >= 0; i--) {
      const cm = chainMessages[i];
      if (!cm || !isLightweightStepCard(cm)) continue;
      const steps = cm.liveTaskCard?.steps;
      if (steps && steps.length > 0) {
        return steps.map((s) => ({
          id: s.id,
          title: s.title,
          status: s.status === "failed" ? "blocked" : s.status,
        }));
      }
    }
    return [];
  }, [chainMessages]);

  const anyChainStreaming =
    isStreaming ||
    chainMessages.some((cm) => Boolean((cm as Message & { streaming?: boolean }).streaming));
  const isRedundantTaskCardTitle = Boolean(
    msg.kind === "task_card" &&
      msg.liveTaskCard &&
      (presentation.bodyText ?? "").trim() === (msg.liveTaskCard.title ?? "").trim(),
  );
  const currentBodyText = isRedundantTaskCardTitle ? "" : presentation.bodyText;
  const hasNonEmptyFinalBody = Boolean((currentBodyText ?? "").trim());

  // Aggregate ALL workflow liveTaskCards across the consecutive same-Bot chain (deduped by taskLineId keeping latest)
  const chainTaskCards = useMemo(() => {
    const order: string[] = [];
    const byKey = new Map<
      string,
      {
        key: string;
        messageId: string;
        card: LiveTaskCardPayload;
        isTerminal: boolean;
        isStaleZombie: boolean;
        isAwaitingApproval: boolean;
        isProposed: boolean;
        isActive: boolean;
        hideRemoteApproval: boolean;
        leadBot?: Bot;
      }
    >();
    const now = Date.now();
    for (const cm of chainMessages) {
      if (!cm.liveTaskCard || isLightweightStepCard(cm)) continue;
      const tc = cm.liveTaskCard;
      const key = tc.taskLineId || cm.id;
      if (!byKey.has(key)) order.push(key);
      const isTerm = isTerminalPhase(tc.phase);
      const isProposed = (tc.phase as string) === "proposed";
      const isAwait = tc.phase === "awaiting_approval";
      const isZombie = Boolean(
        !isTerm && !isAwait && now - (tc.updatedAt || tc.startedAt || 0) > 30 * 60_000,
      );
      const isAllDoneTerminal = Boolean(
        !isTerm &&
          !isAwait &&
          hasNonEmptyFinalBody &&
          !anyChainStreaming &&
          !rawSenderBot?.busy &&
          areAllTaskCardItemsDone(tc),
      );
      const effectiveCard: LiveTaskCardPayload = isAllDoneTerminal
        ? { ...tc, phase: "completed" }
        : tc;
      const lead = resolveBotById(tc.leadBotId);
      const hideRemote = Boolean(lead?.isRemoteFriendBot === true && !precedingUserMsgIsMe);
      byKey.set(key, {
        key,
        messageId: cm.id,
        card: effectiveCard,
        isTerminal: isTerm || isZombie || isAllDoneTerminal,
        isStaleZombie: isZombie,
        isAwaitingApproval: isAwait,
        isProposed,
        isActive: !isTerm && !isAwait && !isZombie && !isAllDoneTerminal,
        hideRemoteApproval: hideRemote,
        leadBot: lead,
      });
    }
    return order
      .map((k) => byKey.get(k)!)
      .filter((entry) => {
        if (entry.isTerminal || entry.isAwaitingApproval || entry.isProposed) return true;
        return isTaskCardConfirmed(entry.card, entry.messageId === msg.id ? presentation.bodyText : "");
      });
  }, [
    chainMessages,
    msg.id,
    presentation.bodyText,
    hasNonEmptyFinalBody,
    anyChainStreaming,
    botMap,
    rawSenderBot,
    precedingUserMsgIsMe,
  ]);

  // Aggregate ALL workflowSteps across the chain (deduped by step id keeping latest status)
  const chainWorkflowSteps = useMemo(() => {
    const order: string[] = [];
    const byId = new Map<string, NonNullable<Message["workflowSteps"]>[number]>();
    for (const cm of chainMessages) {
      for (const ws of cm.workflowSteps ?? []) {
        if (!byId.has(ws.id)) order.push(ws.id);
        byId.set(ws.id, ws);
      }
    }
    return order.map((id) => byId.get(id)!);
  }, [chainMessages]);

  // Aggregate ALL pending approval actionCards across the chain so they render inline inside the Unified Hot Bubble
  const chainPendingActionCards = useMemo(() => {
    const out: Array<{ msg: Message; card: ActionCardPayload }> = [];
    for (const cm of chainMessages) {
      if (!cm.actionCard) continue;
      const effStatus = cardStatusOverrides[cm.actionCard.id] ?? cm.actionCard.status;
      if (effStatus === "pending") {
        out.push({ msg: cm, card: { ...cm.actionCard, status: effStatus } });
      }
    }
    return out;
  }, [chainMessages, cardStatusOverrides]);

  // Aggregate attachments across the chain (deduped)
  const chainAttachments = useMemo(() => {
    const out: ChatAttachment[] = [];
    const seen = new Set<string>();
    for (const cm of chainMessages) {
      for (const att of cm.attachments ?? []) {
        const k = att.id || att.url || att.localPath || att.name;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(att);
      }
    }
    return out;
  }, [chainMessages]);

  // Aggregate latest interviewSession across the chain
  const chainInterviewSession = useMemo(() => {
    for (let i = chainMessages.length - 1; i >= 0; i--) {
      if (chainMessages[i]?.interviewSession) return chainMessages[i]!.interviewSession;
    }
    return undefined;
  }, [chainMessages]);

  // Aggregate latest loopState across the chain
  const loopState = useMemo(() => {
    for (let i = chainMessages.length - 1; i >= 0; i--) {
      const ls = chainMessages[i]?.liveTaskCard?.loopState;
      if (ls) return ls;
    }
    return null;
  }, [chainMessages]);

  const taskPhase = String(msg.liveTaskCard?.phase ?? "");
  const isAllDoneMsgTaskCard = Boolean(
    msg.liveTaskCard &&
      !isTerminalPhase(taskPhase) &&
      taskPhase !== "awaiting_approval" &&
      taskPhase !== "proposed" &&
      hasNonEmptyFinalBody &&
      !anyChainStreaming &&
      !rawSenderBot?.busy &&
      areAllTaskCardItemsDone(msg.liveTaskCard),
  );
  const isTerminalTaskCard = isTerminalPhase(taskPhase) || isAllDoneMsgTaskCard;
  const isProposedTaskCard = taskPhase === "proposed";
  const isUnconfirmedTaskCard =
    msg.kind === "task_card" &&
    !isTerminalTaskCard &&
    !isProposedTaskCard &&
    !isTaskCardConfirmed(msg.liveTaskCard, presentation.bodyText);
  const isUnconfirmedEmptyStream =
    isStreaming &&
    !(currentBodyText ?? "").trim() &&
    presentation.toolCalls.length === 0 &&
    chainInlineLiveSteps.length === 0 &&
    chainPendingActionCards.length === 0 &&
    chainTaskCards.length === 0 &&
    chainWorkflowSteps.length === 0 &&
    !chainInterviewSession &&
    !skill &&
    chainAttachments.length === 0;

  const isConfirmBeforeRender =
    coalescedPriorMessages.length === 0 && (isUnconfirmedTaskCard || isUnconfirmedEmptyStream);

  const runningTool = [...presentation.toolCalls].reverse().find((t) => t.status === "running");
  const runningWorkflowStep = chainWorkflowSteps.find((ws) => ws.status === "running");
  const hasActiveLoop = Boolean(
    loopState && loopState.status !== "completed" && loopState.status !== "stopped",
  );
  const hasPendingActionCard = chainPendingActionCards.length > 0;
  const hasPendingTaskApproval = chainTaskCards.some((t) => t.isAwaitingApproval);
  const isApprovalState = hasPendingActionCard || hasPendingTaskApproval;
  const hasActiveTaskCard = chainTaskCards.some((t) => t.isActive);
  const isSenderBotActive = Boolean(
    rawSenderBot &&
      isBotTurnActive(rawSenderBot) &&
      (!rawSenderBot.activeThreadId ||
        rawSenderBot.activeThreadId === msg.threadId ||
        isChainBotActive),
  );
  const hasRunningToolLive =
    Boolean(runningTool) && !presentation.isStopped && anyChainStreaming;
  const isEmptyPendingBotBubble =
    (anyChainStreaming || isChainBotActive) &&
    !isApprovalState &&
    coalescedPriorMessages.length === 0 &&
    !(msg.text ?? "").trim() &&
    chainAttachments.length === 0 &&
    !card &&
    !msg.blindResult &&
    !msg.liveTaskCard &&
    !chainInterviewSession &&
    !skill &&
    !presentation.isStopped;
  const isAllChainTaskCardsTerminal =
    isTerminalTaskCard ||
    (chainTaskCards.length > 0 &&
      chainTaskCards.every(
        (t) => t.card.phase === "completed" || t.card.phase === "cancelled",
      ));
  // Unified Hot Bubble stays hot while ANY item inside the chain is streaming, running a workflow/subtask,
  // running a tool/loop, awaiting approval, or the tail bot is still actively working on this turn.
  const isUnifiedHot =
    !presentation.isStopped &&
    !(isAllChainTaskCardsTerminal && !anyChainStreaming && !hasRunningToolLive && !isApprovalState) &&
    (isConfirmBeforeRender ||
      anyChainStreaming ||
      hasRunningToolLive ||
      isEmptyPendingBotBubble ||
      hasActiveTaskCard ||
      isApprovalState ||
      hasActiveLoop ||
      Boolean(runningWorkflowStep) ||
      isChainBotActive);

  const handleLoopControl = async (action: "pause" | "resume" | "stop") => {
    if (!onControlThreadLoop || loopControlBusy) return;
    setLoopControlBusy(action);
    try {
      await onControlThreadLoop(action);
    } finally {
      setLoopControlBusy(null);
    }
  };

  const renderLoopControlsStrip = () => {
    if (!loopState) return null;
    const isTerminalLoop = loopState.status === "completed" || loopState.status === "stopped";
    const isPausedOrWaitingApproval =
      loopState.status === "paused" || loopState.status === "awaiting_approval";
    const statusLabel =
      loopState.status === "running"
        ? "循环中"
        : loopState.status === "waiting_process"
          ? "等待进程"
          : loopState.status === "paused"
            ? "已暂停"
            : loopState.status === "awaiting_approval"
              ? "待确认继续"
              : loopState.status === "completed"
                ? "已完成"
                : "已停止";
    const roundText = `第 ${loopState.currentRound}${loopState.maxRounds ? `/${loopState.maxRounds}` : ""} 轮`;

    return (
      <div
        style={{
          padding: "7px 9px",
          borderRadius: 10,
          background: "var(--m-card-soft)",
          border: "0.5px solid var(--m-border)",
          display: "flex",
          flexDirection: "column",
          gap: 6,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <Repeat size={12.5} strokeWidth={2} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
            <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 600, color: "var(--m-ink)" }}>
              持续循环 · {roundText}
            </span>
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 550,
                padding: "1px 7px",
                borderRadius: 999,
                background:
                  loopState.status === "running"
                    ? "rgba(22, 163, 74, 0.12)"
                    : isPausedOrWaitingApproval
                      ? "rgba(217, 119, 6, 0.12)"
                      : "var(--m-subtle)",
                color:
                  loopState.status === "running"
                    ? "#16A34A"
                    : isPausedOrWaitingApproval
                      ? "#D97706"
                      : "var(--m-ink-3)",
              }}
            >
              {statusLabel}
            </span>
          </div>

          {!isTerminalLoop && onControlThreadLoop && (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
              {isPausedOrWaitingApproval ? (
                <button
                  type="button"
                  disabled={loopControlBusy !== null}
                  onClick={() => void handleLoopControl("resume")}
                  className="tp-tap"
                  style={{
                    height: 25,
                    minHeight: 25,
                    minWidth: 0,
                    padding: "0 9px",
                    borderRadius: 999,
                    border: "none",
                    background: "var(--m-capsule-bg)",
                    color: "var(--m-capsule-ink)",
                    fontSize: 11,
                    fontWeight: 550,
                    gap: 4,
                    opacity: loopControlBusy ? 0.65 : 1,
                  }}
                >
                  {loopControlBusy === "resume" ? <Loader2 size={10.5} className="animate-spin" /> : <Play size={10} fill="currentColor" />}
                  <span>继续</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={loopControlBusy !== null}
                  onClick={() => void handleLoopControl("pause")}
                  className="tp-tap"
                  style={{
                    height: 25,
                    minHeight: 25,
                    minWidth: 0,
                    padding: "0 9px",
                    borderRadius: 999,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink)",
                    fontSize: 11,
                    fontWeight: 550,
                    gap: 4,
                    opacity: loopControlBusy ? 0.65 : 1,
                  }}
                >
                  {loopControlBusy === "pause" ? <Loader2 size={10.5} className="animate-spin" /> : <Pause size={10} />}
                  <span>暂停</span>
                </button>
              )}

              <button
                type="button"
                disabled={loopControlBusy !== null}
                onClick={() => void handleLoopControl("stop")}
                className="tp-tap"
                style={{
                  height: 25,
                  minHeight: 25,
                  minWidth: 0,
                  padding: "0 9px",
                  borderRadius: 999,
                  border: "0.5px solid rgba(220, 38, 38, 0.28)",
                  background: "rgba(220, 38, 38, 0.08)",
                  color: "#DC2626",
                  fontSize: 11,
                  fontWeight: 550,
                  gap: 4,
                  opacity: loopControlBusy ? 0.65 : 1,
                }}
              >
                {loopControlBusy === "stop" ? <Loader2 size={10.5} className="animate-spin" /> : <Square size={8.5} fill="currentColor" />}
                <span>停止</span>
              </button>
            </div>
          )}
        </div>

        {loopState.waitingReason && (
          <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", lineHeight: 1.4 }}>
            {loopState.waitingReason}
          </div>
        )}
      </div>
    );
  };

  const senderHasActivePhase = isSenderBotActive;
  const senderPhaseLabel = senderHasActivePhase ? getBotTurnPhaseLabel(rawSenderBot) : null;
  const senderPhaseStatus = senderHasActivePhase ? formatBotPhaseWithActivity(rawSenderBot) : null;

  const activeTaskCardEntry = chainTaskCards.find((t) => t.isActive);
  const liveStatusHeader = isApprovalState
    ? hasPendingTaskApproval && !hasPendingActionCard
      ? "待确认执行方案"
      : "待你审批"
    : isConfirmBeforeRender
      ? senderPhaseStatus || "思考中…"
      : runningTool
        ? senderPhaseLabel
          ? `${senderPhaseLabel} · ${runningTool.summary?.startsWith("正在") ? runningTool.summary : `调用 ${runningTool.name}`}`
          : `${runningTool.summary?.startsWith("正在") ? runningTool.summary : `调用 ${runningTool.name}`}`
        : runningWorkflowStep
          ? `${runningWorkflowStep.botName} · ${runningWorkflowStep.title}`
          : activeTaskCardEntry
            ? `${activeTaskCardEntry.card.phase === "summarizing" ? "汇总结果中" : "并行执行中"}`
            : senderPhaseStatus || "思考中…";

  const coalescedPriorItems = useMemo(() => {
    if (!coalescedPriorMessages || coalescedPriorMessages.length === 0) return [];
    const items: Array<
      | { id: string; kind: "text"; text: string; createdAt: number }
      | { id: string; kind: "approval"; targetName: string; statusLabel: string; denied: boolean; summary?: string }
      | { id: string; kind: "tool"; name: string; summary?: string; status: "running" | "done" }
      | { id: string; kind: "trace"; label: string; text: string }
    > = [];
    for (const prior of coalescedPriorMessages) {
      const priorPres = parseBotMessagePresentation(prior);
      for (const tr of priorPres.traceSteps) {
        items.push({ id: `${prior.id}-${tr.id}`, kind: "trace", label: tr.label, text: tr.text });
      }
      for (const tc of priorPres.toolCalls) {
        items.push({
          id: `${prior.id}-${tc.id}`,
          kind: "tool",
          name: tc.name,
          summary: tc.summary,
          status: tc.status,
        });
      }
      if (prior.actionCard) {
        const effStatus = cardStatusOverrides[prior.actionCard.id] ?? prior.actionCard.status;
        // Pending action cards render live inline inside the Unified Hot Bubble; only resolved ones fold here.
        if (effStatus !== "pending") {
          const resolvedPriorCard: ActionCardPayload = { ...prior.actionCard, status: effStatus };
          items.push({
            id: `${prior.id}-card-${prior.actionCard.id}`,
            kind: "approval",
            targetName: prior.actionCard.targetName || "操作审批",
            statusLabel: getActionCardResolvedLabel(resolvedPriorCard),
            denied: effStatus === "denied",
            summary: prior.actionCard.actionSummary,
          });
        }
      }
      const cleanText = (priorPres.bodyText ?? "").trim();
      const isRedundantPriorTaskTitle = Boolean(
        prior.kind === "task_card" &&
          prior.liveTaskCard &&
          cleanText === (prior.liveTaskCard.title ?? "").trim(),
      );
      if (cleanText && !isRedundantPriorTaskTitle) {
        items.push({
          id: `${prior.id}-text`,
          kind: "text",
          text: cleanText,
          createdAt: prior.createdAt,
        });
      }
    }
    return items;
  }, [coalescedPriorMessages, cardStatusOverrides]);

  const effectiveQuotedMsg = useMemo(() => {
    if (!quotedMsg) return undefined;
    if (msg.role === "bot" && quotedMsg.role === "bot") {
      if (quotedMsg.senderBotId && msg.senderBotId && quotedMsg.senderBotId === msg.senderBotId) {
        return undefined;
      }
      if (coalescedPriorMessages.some((pm) => pm.id === quotedMsg.id)) {
        return undefined;
      }
    }
    return quotedMsg;
  }, [quotedMsg, msg.role, msg.senderBotId, coalescedPriorMessages]);

  const resolvedCard = card && card.status !== "pending" ? card : null;
  const settledStepCount =
    presentation.toolCalls.length +
    presentation.traceSteps.length +
    coalescedPriorItems.length +
    (resolvedCard ? 1 : 0);

  const hasFinalOutputText = Boolean((currentBodyText ?? "").trim());
  const hasProposedTaskCard = chainTaskCards.some((t) => t.isProposed);
  const collapseWorkflowsInTerminal = !isUnifiedHot && !isApprovalState && !hasProposedTaskCard && hasFinalOutputText;
  const collapsedWorkflowStepsCount = chainTaskCards.reduce(
    (sum, t) =>
      sum +
      (t.card.steps?.length || t.card.workers?.length || t.card.claimPool?.tasks?.length || 1),
    0,
  ) + chainWorkflowSteps.length;
  const collapsedWorkflowCount = collapseWorkflowsInTerminal ? collapsedWorkflowStepsCount : 0;
  const terminalCollapsedCount = settledStepCount + collapsedWorkflowCount;

  const terminalSummaryLabel = useMemo(() => {
    if (
      !collapseWorkflowsInTerminal &&
      resolvedCard &&
      presentation.toolCalls.length === 0 &&
      presentation.traceSteps.length === 0 &&
      coalescedPriorItems.length === 0
    ) {
      return `${getActionCardResolvedLabel(resolvedCard)}`;
    }
    const parts: string[] = [];
    if (collapsedWorkflowCount > 0) {
      parts.push(`工作流 ${collapsedWorkflowCount} 步`);
    }
    const toolCount =
      presentation.toolCalls.length +
      coalescedPriorItems.filter((it) => it.kind === "tool").length;
    if (toolCount > 0) {
      parts.push(`${toolCount} 次工具`);
    }
    const draftCount =
      presentation.traceSteps.length +
      coalescedPriorItems.filter((it) => it.kind === "trace" || it.kind === "text").length;
    if (draftCount > 0) {
      parts.push(`${draftCount} 条过程`);
    }
    if (parts.length > 0) {
      return `执行过程 · ${parts.join(" · ")}`;
    }
    return `已完成 · 查阅 ${terminalCollapsedCount} 项`;
  }, [
    collapseWorkflowsInTerminal,
    collapsedWorkflowCount,
    coalescedPriorItems,
    presentation.toolCalls.length,
    presentation.traceSteps.length,
    resolvedCard,
    terminalCollapsedCount,
  ]);

  const renderCoalescedPriorRows = () => (
    <>
      {coalescedPriorItems.map((item) => {
        if (item.kind === "approval") {
          return (
            <div
              key={item.id}
              style={{
                fontSize: 11.5,
                color: "var(--m-ink-3)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                padding: "4px 7px",
                borderRadius: 8,
                background: "var(--m-card-soft)",
              }}
            >
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--m-ink-2)" }}>
                {item.targetName}
              </span>
              <span
                style={{
                  flexShrink: 0,
                  fontSize: 10.5,
                  fontWeight: 550,
                  color: item.denied ? "#DC2626" : "var(--m-ink-3)",
                }}
              >
                {item.statusLabel}
              </span>
            </div>
          );
        }
        if (item.kind === "tool") {
          return (
            <div key={item.id} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5 }}>
              <span style={{ color: item.status === "running" ? "#D97706" : "#16A34A", fontWeight: 700, flexShrink: 0 }}>
                {item.status === "running" ? "●" : "✓"}
              </span>
              <span style={{ fontFamily: "var(--font-mono)", fontWeight: 550, color: "var(--m-ink)", flexShrink: 0 }}>
                {item.name}
              </span>
              {item.summary && (
                <span style={{ color: "var(--m-ink-3)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {item.summary}
                </span>
              )}
            </div>
          );
        }
        if (item.kind === "trace") {
          return (
            <div
              key={item.id}
              style={{
                fontSize: 11.5,
                lineHeight: 1.45,
                color: "var(--m-ink-3)",
                padding: "4px 7px",
                borderRadius: 8,
                background: "var(--m-card-soft)",
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              <span style={{ fontWeight: 600, color: "var(--m-ink-2)", marginRight: 5 }}>{item.label}</span>
              {item.text}
            </div>
          );
        }
        return (
          <div
            key={item.id}
            style={{
              fontSize: 11.5,
              lineHeight: 1.48,
              color: "var(--m-ink-2)",
              padding: "5px 8px",
              borderRadius: 8,
              background: "var(--m-card-soft)",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
            }}
          >
            {item.text}
          </div>
        );
      })}
    </>
  );

  const renderCollapsibleProcessDetails = () => (
    <div
      style={{
        marginTop: 4,
        paddingTop: 6,
        borderTop: "0.5px solid var(--m-hairline)",
        display: "flex",
        flexDirection: "column",
        gap: 5,
      }}
    >
      {coalescedPriorItems.length > 0 && renderCoalescedPriorRows()}

      {presentation.traceSteps.map((tr) => (
        <div
          key={tr.id}
          style={{
            fontSize: 11.5,
            lineHeight: 1.45,
            color: "var(--m-ink-3)",
            padding: "4px 7px",
            borderRadius: 8,
            background: "var(--m-card-soft)",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
          }}
        >
          <span style={{ fontWeight: 600, color: "var(--m-ink-2)", marginRight: 5 }}>{tr.label}</span>
          {tr.text}
        </div>
      ))}

      {presentation.toolCalls.map((step) => (
        <div key={step.id} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5 }}>
          <span style={{ color: step.status === "running" ? "#D97706" : "#16A34A", fontWeight: 700, flexShrink: 0 }}>
            {step.status === "running" ? "●" : "✓"}
          </span>
          <span style={{ fontFamily: "var(--font-mono)", fontWeight: 550, color: "var(--m-ink)", flexShrink: 0 }}>
            {step.name}
          </span>
          {step.summary && (
            <span style={{ color: "var(--m-ink-3)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {step.summary}
            </span>
          )}
        </div>
      ))}

      {resolvedCard && (
        <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {resolvedCard.targetName}
          </span>
          <span style={{ flexShrink: 0, color: "var(--m-ink-2)" }}>
            {getActionCardResolvedLabel(resolvedCard)}
          </span>
        </div>
      )}
    </div>
  );

  // Render ALL workflow task_cards & workflowSteps in the chain visibly expanded (NEVER auto-collapsed on completion!)
  const renderChainWorkflows = () => {
    if (chainTaskCards.length === 0 && chainWorkflowSteps.length === 0) return null;
    const taskCardBots = groupBots.length > 0 ? groupBots : fallbackBot ? [fallbackBot] : [];
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 7, width: "100%" }}>
        {chainTaskCards.map((entry) =>
          entry.isProposed ? (
            <MobileProposedWorkflowCard
              key={entry.key}
              card={entry.card}
              apiBase={apiBase}
              disabled={entry.hideRemoteApproval}
            />
          ) : entry.isTerminal ? (
            <ExpandedCompletedWorkflowCard
              key={entry.key}
              card={entry.card}
              onAdoptBlind={onAdoptBlind}
              onSaveBlindReference={onSaveBlindReference}
            />
          ) : (
            <MobileLiveTaskCard
              key={entry.key}
              card={entry.card}
              bots={taskCardBots}
              onApprove={entry.hideRemoteApproval ? undefined : onApproveTaskCard}
              onCancel={entry.hideRemoteApproval ? undefined : onCancelTaskCard}
              onStop={onStopTaskCard}
              onAddTask={onAddTaskCard}
              onAdoptBlind={onAdoptBlind}
              onSaveBlindReference={onSaveBlindReference}
            />
          ),
        )}

        {chainWorkflowSteps.length > 0 && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              borderRadius: 11,
              background: "#FFFFFF",
              border: "0.5px solid rgba(15, 23, 42, 0.08)",
              overflow: "hidden",
            }}
          >
            {chainWorkflowSteps.map((ws, idx) => (
              <div
                key={ws.id}
                className={idx > 0 ? "tp-hairline-t" : undefined}
                style={{
                  padding: "6px 9px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  fontSize: 12,
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0, color: "var(--m-ink-2)" }}>
                  <CompletedSubtaskStatusIcon
                    status={ws.status === "done" ? "done" : ws.status === "running" ? "running" : "pending"}
                  />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {ws.title}
                  </span>
                </span>
                <span style={{ fontSize: 11, color: "var(--m-ink-3)", flexShrink: 0 }}>{ws.botName}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  // Inline Pending Approval Card renderer inside the Unified Hot Bubble
  const renderPendingActionCardInline = (pendingCard: ActionCardPayload, sourceMsg: Message) => {
    const pendingCardBot = resolveBotById(pendingCard.botId);
    const isRemotePendingBot = Boolean(pendingCardBot?.isRemoteFriendBot);
    const isEligibleApprover =
      !pendingCard.eligibleApproverIds ||
      pendingCard.eligibleApproverIds.length === 0 ||
      (localActorIds ? pendingCard.eligibleApproverIds.some((id) => localActorIds.has(id)) : true);
    const isBusinessApproval = pendingCard.approvalScope === "business";
    const isLocalRequester = Boolean(
      pendingCard.requesterUserId && localActorIds?.has(pendingCard.requesterUserId),
    );
    const waitingForBusinessRequester = Boolean(
      isBusinessApproval &&
        pendingCard.requesterName &&
        ((pendingCard.requesterUserId && !isLocalRequester) || !isEligibleApprover),
    );
    const waitingForRemoteOwner = Boolean(isRemotePendingBot && !isBusinessApproval);
    const readOnlyNotice = waitingForBusinessRequester
      ? `等待派单人 ${pendingCard.requesterName} 拍板中…`
      : waitingForRemoteOwner
        ? `等待 ${pendingCardBot?.ownerName || "主人"} 审批中…`
        : !isEligibleApprover
          ? "等待有权限成员审批"
          : null;

    if (pendingCard.kind === "email_send_confirm") {
      return (
        <MobileEmailSendConfirmCard
          key={pendingCard.id}
          card={pendingCard}
          readOnlyNotice={readOnlyNotice}
          onResolveEmailCard={onResolveEmailCard}
          onFallbackResolve={onResolveCard}
        />
      );
    }

    if (pendingCard.kind === "login_challenge") {
      return (
        <MobileLoginChallengeCard
          key={pendingCard.id}
          card={pendingCard}
          readOnlyNotice={readOnlyNotice}
          onSubmitLoginCard={onSubmitLoginCard}
          onFallbackResolve={onResolveCard}
        />
      );
    }

    const requiredApprovals = pendingCard.requiredApprovals ?? 0;
    const isMultisig = requiredApprovals > 1;
    const currentApprovals = pendingCard.approvals?.length ?? 0;
    const hasLocalApproved = Boolean(
      localActorIds && pendingCard.approvals?.some((a) => localActorIds.has(a.actorId)),
    );
    const sourcePres = sourceMsg.id === msg.id ? presentation : parseBotMessagePresentation(sourceMsg);
    const summaryTitle = pendingCard.targetName || sourceMsg.liveTaskCard?.title || "需要你确认执行";
    const summaryBody = pendingCard.actionSummary || sourcePres.bodyText;
    const hasDetails = Boolean(
      (pendingCard.planSteps && pendingCard.planSteps.length > 0) ||
        (pendingCard.planDispatches && pendingCard.planDispatches.length > 0) ||
        (pendingCard.actionSummary && sourcePres.bodyText && sourcePres.bodyText !== pendingCard.actionSummary),
    );

    return (
      <div
        key={pendingCard.id}
        className="tp-msg-bubble-bot-approval"
        style={{ borderRadius: 12 }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span style={{ width: 6.5, height: 6.5, borderRadius: 999, background: "#D97706", flexShrink: 0 }} />
            <span style={{ fontSize: 11.5, fontWeight: 600, color: "#B45309" }}>
              {isRemotePendingBot
                ? "等待审批中"
                : pendingCard.kind === "login_required"
                  ? "待拍板 · 需登录验证"
                  : pendingCard.kind === "execution_plan"
                    ? "待确认执行方案"
                    : "待你审批"}
            </span>
          </div>
          {isMultisig && (
            <span className="tp-tabular" style={{ fontSize: 10.5, color: "var(--m-ink-3)" }}>
              已同意 {currentApprovals}/{requiredApprovals}
            </span>
          )}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: "var(--m-ink)", lineHeight: 1.4 }}>
            {summaryTitle}
          </div>
          {summaryBody && (
            <div
              style={{
                fontSize: 13,
                color: "var(--m-ink-2)",
                lineHeight: 1.5,
                display: "-webkit-box",
                WebkitLineClamp: approvalDetailsOpen ? undefined : 2,
                WebkitBoxOrient: "vertical",
                overflow: approvalDetailsOpen ? "visible" : "hidden",
              }}
            >
              {summaryBody}
            </div>
          )}
        </div>

        {hasDetails && (
          <button
            type="button"
            onClick={() => setApprovalDetailsOpen((v) => !v)}
            style={{
              alignSelf: "flex-start",
              border: "none",
              background: "transparent",
              padding: 0,
              color: "var(--m-ink-3)",
              fontSize: 11.5,
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              cursor: "pointer",
            }}
          >
            <span>{approvalDetailsOpen ? "收起详情" : "查看详情"}</span>
            {approvalDetailsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
        )}

        {approvalDetailsOpen && (
          <div
            style={{
              paddingTop: 6,
              borderTop: "0.5px solid var(--m-hairline)",
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            {pendingCard.planSteps && pendingCard.planSteps.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {pendingCard.planSteps.map((step, idx) => (
                  <div key={idx} style={{ fontSize: 12.5, color: "var(--m-ink-2)", lineHeight: 1.45 }}>
                    <span className="tp-tabular" style={{ color: "var(--m-ink-3)", marginRight: 5 }}>
                      {idx + 1}.
                    </span>
                    {step}
                  </div>
                ))}
              </div>
            )}
            {pendingCard.planDispatches && pendingCard.planDispatches.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {pendingCard.planDispatches.map((d, idx) => (
                  <div key={idx} style={{ fontSize: 12, color: "var(--m-ink-2)" }}>
                    <strong style={{ fontWeight: 600, color: "var(--m-ink)" }}>{d.botName}</strong>：{d.task}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 7, marginTop: 2 }}>
          {waitingForBusinessRequester ? (
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                padding: "4px 10px",
                borderRadius: 999,
                background: "var(--m-subtle)",
                border: "0.5px solid var(--m-border)",
                color: "var(--m-ink-3)",
                fontSize: 12,
                fontWeight: 500,
              }}
            >
              {`等待派单人 ${pendingCard.requesterName} 拍板中…`}
            </span>
          ) : waitingForRemoteOwner ? (
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                padding: "4px 10px",
                borderRadius: 999,
                background: "var(--m-subtle)",
                border: "0.5px solid var(--m-border)",
                color: "var(--m-ink-3)",
                fontSize: 12,
                fontWeight: 500,
              }}
            >
              {`等待 ${pendingCardBot?.ownerName || "主人"} 审批中…`}
            </span>
          ) : !isEligibleApprover ? (
            <span style={{ fontSize: 12, color: "var(--m-ink-3)" }}>等待有权限成员审批</span>
          ) : isMultisig && hasLocalApproved ? (
            <span className="tp-tabular" style={{ fontSize: 12, color: "var(--m-ink-3)" }}>
              你已同意（{currentApprovals}/{requiredApprovals}），等待其他成员
            </span>
          ) : (
            <>
              <button
                type="button"
                onClick={() =>
                  onResolveCard(pendingCard.id, pendingCard.kind === "login_required" ? "signed_in" : "approved_once")
                }
                className="tp-tap"
                style={{
                  height: 32,
                  minHeight: 32,
                  padding: "0 15px",
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 12.5,
                  fontWeight: 600,
                }}
              >
                {pendingCard.kind === "login_required" ? "已登录，继续" : "批准执行"}
              </button>
              {pendingCard.kind === "permission_confirm" && (
                <button
                  type="button"
                  onClick={() => onResolveCard(pendingCard.id, "approved_always")}
                  className="tp-tap"
                  style={{
                    height: 32,
                    minHeight: 32,
                    padding: "0 12px",
                    borderRadius: 999,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink-2)",
                    fontSize: 12,
                    fontWeight: 500,
                  }}
                >
                  始终允许
                </button>
              )}
              <button
                type="button"
                onClick={() => onResolveCard(pendingCard.id, "denied")}
                className="tp-tap"
                style={{
                  height: 32,
                  minHeight: 32,
                  padding: "0 13px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink-2)",
                  fontSize: 12.5,
                  fontWeight: 500,
                }}
              >
                拒绝
              </button>
            </>
          )}
        </div>
      </div>
    );
  };

  const botAccentColor = senderBot ? botInk(senderBot.avatarColor ?? senderBot) : undefined;
  // Keep unified Hot Bubble glowing in Bot's signature color while streaming, running workflow/subtask, or awaiting approval
  const liveHotColor = botAccentColor ?? "#16A34A";

  const chainDocRefs = useMemo<MessageDocRef[]>(() => {
    const byId = new Map<string, MessageDocRef>();
    for (const m of [...coalescedPriorMessages, msg]) {
      const refs = m.docRefs;
      if (!Array.isArray(refs)) continue;
      for (const ref of refs) {
        if (ref && typeof ref.docId === "string" && ref.docId.trim()) {
          byId.set(ref.docId, ref);
        }
      }
    }
    return Array.from(byId.values());
  }, [coalescedPriorMessages, msg]);

  const renderDocRefPills = () => {
    if (chainDocRefs.length === 0) return null;
    const KIND_LABELS: Record<DocKind, string> = {
      doc: "文档",
      sheet: "表格",
      pdf: "PDF",
      pdf_template: "PDF 模板",
      board: "画布",
      slide: "幻灯片",
      design: "设计",
      code: "代码",
      media: "媒体",
      file: "文件",
      folder: "文件夹",
    };
    const ACTION_LABELS: Record<MessageDocRef["action"], string> = {
      created: "已新建",
      updated: "已更新",
      imported: "已导入",
    };
    return (
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
          marginTop: 2,
        }}
      >
        {chainDocRefs.map((ref) => {
          const kindLabel = KIND_LABELS[ref.kind] ?? "文档";
          const actionLabel = ACTION_LABELS[ref.action] ?? "已更新";
          const IconComp =
            ref.kind === "sheet"
              ? FileSpreadsheet
              : ref.kind === "code"
                ? FileCode2
                : FileText;
          return (
            <button
              key={ref.docId}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenDoc?.(ref.docId);
              }}
              className="tp-tap"
              style={{
                maxWidth: "100%",
                height: 28,
                minHeight: 28,
                padding: "0 10px 0 8px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-card-soft)",
                color: "var(--m-ink)",
                fontSize: 12,
                fontWeight: 500,
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                cursor: "pointer",
              }}
            >
              <IconComp size={12.5} strokeWidth={1.9} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
              <span
                style={{
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {kindLabel} · {ref.title} · {actionLabel}
              </span>
              <ChevronRight size={12} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
            </button>
          );
        })}
      </div>
    );
  };

  const hasBlindInsideTaskCards = chainTaskCards.some((t) => Boolean(t.card.blindResult));
  const hasVisibleStandaloneBlind = Boolean(msg.blindResult && !hasBlindInsideTaskCards);
  const hasVisibleResolvedActionCard = Boolean(
    resolvedCard &&
      chainTaskCards.length === 0 &&
      (msg.kind === "action_card" || !(currentBodyText ?? "").trim()),
  );
  const hasChainWorkflows = chainTaskCards.length > 0 || chainWorkflowSteps.length > 0;
  const { topAttachments, bottomDeliveryAttachments } = useMemo(() => {
    const normalizeMatchKey = (raw?: string | null): string => {
      const cleaned = (raw ?? "").trim().replace(/[?#].*$/, "");
      if (!cleaned) return "";
      const base = cleaned.split(/[\\/]/).pop() ?? cleaned;
      return base
        .replace(/\.(pdf|docx?|xlsx?|pptx?|csv|png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i, "")
        .trim()
        .toLowerCase();
    };
    const isDeliveryArtifact = (att: ChatAttachment): boolean => {
      const mime = (att.mimeType ?? "").toLowerCase();
      const name = (att.name ?? "").toLowerCase();
      const isImg =
        att.kind === "image" ||
        mime.startsWith("image/") ||
        /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(name);
      const isPdf = mime === "application/pdf" || /\.pdf$/i.test(name);
      const isOffice =
        mime.includes("officedocument") ||
        mime.includes("msword") ||
        mime.includes("ms-excel") ||
        mime.includes("ms-powerpoint") ||
        /\.(docx?|xlsx?|pptx?|csv)$/i.test(name);
      return isImg || isPdf || isOffice;
    };
    const useBottomStrip = !isUnifiedHot && (hasChainWorkflows || Boolean((currentBodyText ?? "").trim()));
    const bottom: ChatAttachment[] = useBottomStrip ? chainAttachments.filter(isDeliveryArtifact) : [];
    const deliveredKeys = new Set<string>();
    const recordAttKeys = (att: ChatAttachment) => {
      if (att.id) deliveredKeys.add(`id:${att.id}`);
      if (att.url) deliveredKeys.add(`url:${att.url}`);
      if (att.localPath) deliveredKeys.add(`path:${att.localPath}`);
      const lowerName = (att.name ?? "").trim().toLowerCase();
      if (lowerName) deliveredKeys.add(`name:${lowerName}`);
      const norm = normalizeMatchKey(att.name || att.localPath || att.url);
      if (norm) deliveredKeys.add(`norm:${norm}`);
    };
    for (const att of bottom) recordAttKeys(att);
    for (const ref of chainDocRefs) {
      if (ref.docId) deliveredKeys.add(`id:${ref.docId}`);
      const lowerTitle = (ref.title ?? "").trim().toLowerCase();
      if (lowerTitle) deliveredKeys.add(`name:${lowerTitle}`);
      const norm = normalizeMatchKey(ref.title);
      if (norm) deliveredKeys.add(`norm:${norm}`);
    }
    const isMatched = (att: ChatAttachment): boolean => {
      if (att.id && deliveredKeys.has(`id:${att.id}`)) return true;
      if (att.url && deliveredKeys.has(`url:${att.url}`)) return true;
      if (att.localPath && deliveredKeys.has(`path:${att.localPath}`)) return true;
      const lowerName = (att.name ?? "").trim().toLowerCase();
      if (lowerName && deliveredKeys.has(`name:${lowerName}`)) return true;
      const norm = normalizeMatchKey(att.name || att.localPath || att.url);
      if (norm && deliveredKeys.has(`norm:${norm}`)) return true;
      return false;
    };
    const top = chainAttachments.filter((att) => !isMatched(att));
    return { topAttachments: top, bottomDeliveryAttachments: bottom };
  }, [chainAttachments, chainDocRefs, isUnifiedHot, hasChainWorkflows, currentBodyText]);
  const producedArtifactChips = useMemo(
    () => extractProducedArtifactChips(chainMessages, chainAttachments, currentBodyText),
    [chainMessages, chainAttachments, currentBodyText],
  );

  const handleOpenProducedChip = (chip: ProducedArtifactChip) => {
    if (chip.kind === "web" && chip.proxyPath) {
      const resolvedUrl = resolveMobileFileUrl(chip.proxyPath, apiBase);
      const webTitle =
        chip.webPath && chip.webPath !== "/"
          ? `localhost:${chip.port}${chip.webPath}`
          : `localhost:${chip.port}`;
      const syntheticWebAtt: ChatAttachment = {
        id: "",
        name: webTitle,
        mimeType: "text/x-3pace-web-preview",
        sizeBytes: 0,
        kind: "file",
        url: chip.proxyPath,
      };
      onOpenAttachment?.(syntheticWebAtt, resolvedUrl);
      return;
    }
    if (chip.kind === "diff") {
      if (chip.diffText || chip.attachment?.textPreview) {
        const diffText = chip.diffText ?? chip.attachment?.textPreview ?? "";
        const rawPath = chip.attachment?.url || (chip.localFilePath ? `/api/files/raw?path=${encodeURIComponent(chip.localFilePath)}` : "");
        const resolvedUrl = rawPath ? resolveMobileFileUrl(rawPath, apiBase) : "";
        const diffAtt: ChatAttachment = chip.attachment
          ? { ...chip.attachment, mimeType: "text/x-diff", textPreview: diffText }
          : {
              id: "",
              name: chip.label,
              mimeType: "text/x-diff",
              sizeBytes: diffText.length,
              kind: "file",
              url: rawPath,
              localPath: chip.localFilePath,
              textPreview: diffText,
            };
        onOpenAttachment?.(diffAtt, resolvedUrl);
        return;
      }
      if (chip.localFilePath) {
        handleOpenFileLink(chip.localFilePath, chip.label);
        return;
      }
    }
    if (chip.attachment) {
      const resolvedUrl = resolveMobileFileUrl(chip.attachment.url, apiBase);
      onOpenAttachment?.(chip.attachment, resolvedUrl);
      return;
    }
    if (chip.docId && onOpenDoc) {
      onOpenDoc(chip.docId);
      return;
    }
    if (chip.localFilePath) {
      handleOpenFileLink(chip.localFilePath, chip.label);
    }
  };

  const botHasRichBlocks = Boolean(
    chainAttachments.length > 0 ||
      chainDocRefs.length > 0 ||
      producedArtifactChips.length > 0 ||
      hasChainWorkflows ||
      Boolean(loopState) ||
      presentation.isStopped ||
      hasVisibleStandaloneBlind ||
      hasVisibleResolvedActionCard ||
      chainInterviewSession ||
      skill ||
      terminalCollapsedCount > 0 ||
      currentBodyText.includes("```") ||
      /(^|\n)\s*(#{1,3}\s+|[-*•]\s+)/.test(currentBodyText),
  );
  const botInlineTrailingTime = Boolean(currentBodyText && !botHasRichBlocks && !hasReactions);

  const isOrphanedEmptyBotBubble =
    !anyChainStreaming &&
    !isChainBotActive &&
    coalescedPriorMessages.length === 0 &&
    !(msg.text ?? "").trim() &&
    !(currentBodyText ?? "").trim() &&
    chainAttachments.length === 0 &&
    chainDocRefs.length === 0 &&
    !msg.liveTaskCard &&
    !card &&
    !msg.actionCard &&
    !msg.blindResult &&
    !skill &&
    !chainInterviewSession &&
    chainTaskCards.length === 0 &&
    chainWorkflowSteps.length === 0 &&
    chainPendingActionCards.length === 0 &&
    !presentation.isStopped;
  if (isOrphanedEmptyBotBubble) {
    return null;
  }

  return renderSelectableRow(
    <div className="tp-msg-row-bot">
      <button
        type="button"
        aria-label={senderBot ? `查看 ${senderBot.name} 资料` : "AI 成员"}
        onClick={(e) => {
          e.stopPropagation();
          if (senderBot && onOpenBotProfile) {
            onOpenBotProfile(senderBot.id);
          }
        }}
        style={{
          padding: 0,
          paddingBottom: 2,
          border: "none",
          background: "transparent",
          flexShrink: 0,
          cursor: senderBot && onOpenBotProfile ? "pointer" : "default",
          display: "inline-flex",
          alignSelf: "flex-end",
        }}
      >
        <span style={{ display: "inline-flex", pointerEvents: "none" }}>
          <BotAvatar bot={senderBot} size={28} showBusyDot={isUnifiedHot} />
        </span>
      </button>

      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 4 }}>
        {/* Clean Bot Name Header (single header per unified Bot chain) */}
        <div style={{ display: "flex", alignItems: "center", gap: 6, paddingLeft: 2 }}>
          <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--m-ink-2)", letterSpacing: "-0.01em" }}>
            {senderDisplayName}
          </span>
          {(isNotifierMsg || chainMessages.some((cm) => Boolean((cm as Message & { isNotifier?: boolean }).isNotifier))) && (
            <span
              style={{
                fontSize: 10,
                fontWeight: 550,
                color: "var(--m-ink-2)",
                background: "var(--m-subtle)",
                border: "0.5px solid var(--m-border)",
                padding: "1px 6.5px",
                borderRadius: 999,
                lineHeight: 1.4,
              }}
            >
              {(chainMessages.find((cm) => Boolean((cm as Message & { isNotifier?: boolean }).isNotifier)) as (Message & { notifierBadge?: string }) | undefined)?.notifierBadge || notifierBadgeText}
            </span>
          )}
          {effectivePinned && (
            <span
              style={{
                fontSize: 10,
                fontWeight: 600,
                color: "var(--m-capsule-ink)",
                background: "var(--m-capsule-bg)",
                padding: "1px 6px",
                borderRadius: 999,
              }}
            >
              已置顶
            </span>
          )}
        </div>

        {effectiveQuotedMsg && <CompactReplyQuote quotedMsg={effectiveQuotedMsg} align="left" />}

        {isUnifiedHot ? (
          /* Unified Hot Bubble (热聊天气泡 — wraps all consecutive same-Bot content, workflows, subtasks & approvals with Bot-Color Halo) */
          (() => {
            const effectiveInlineSteps =
              chainInlineLiveSteps.length > 0
                ? chainInlineLiveSteps
                : activeTaskLineSteps && activeTaskLineSteps.length > 0
                  ? activeTaskLineSteps
                  : [];
            const chainStartedAt =
              chainMessages[0]?.liveTaskCard?.startedAt ??
              chainMessages[0]?.createdAt ??
              msg.createdAt;
            const liveElapsedMs =
              !isApprovalState && typeof liveNow === "number" && chainStartedAt > 0
                ? Math.max(0, liveNow - chainStartedAt)
                : 0;
            const liveElapsedText =
              liveElapsedMs >= 1000 ? formatLiveElapsedZh(liveElapsedMs) : null;
            return (
          <div
            className="tp-msg-bubble-bot-live-wrap"
            style={{ "--m-bot-ink": liveHotColor } as React.CSSProperties}
          >
            <div className="tp-msg-bubble-bot-live-inner">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
                  <span
                    className="tp-m-live-dot"
                    style={{
                      background: isApprovalState ? "#D97706" : liveHotColor,
                      boxShadow: `0 0 6px color-mix(in srgb, ${isApprovalState ? "#D97706" : liveHotColor} 55%, transparent)`,
                      flexShrink: 0,
                    }}
                  />
                  <span
                    style={{
                      fontSize: 11.5,
                      fontWeight: 550,
                      color: isApprovalState ? "#B45309" : "var(--m-ink-2)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {liveStatusHeader}
                    {liveElapsedText ? `（${liveElapsedText}）` : ""}
                  </span>
                </div>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                  {!isApprovalState && onStopGeneration && (
                    <button
                      type="button"
                      disabled={stopping}
                      onClick={(e) => {
                        e.stopPropagation();
                        onStopGeneration();
                      }}
                      className="tp-tap"
                      style={{
                        height: 22,
                        minHeight: 22,
                        minWidth: 0,
                        padding: "0 8px",
                        borderRadius: 999,
                        border: "0.5px solid var(--m-border)",
                        background: "transparent",
                        color: "var(--m-ink-2)",
                        fontSize: 11,
                        fontWeight: 550,
                        opacity: stopping ? 0.55 : 1,
                        cursor: "pointer",
                      }}
                    >
                      {stopping ? "停止中…" : "停止"}
                    </button>
                  )}
                  {!isConfirmBeforeRender && settledStepCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setProcessExpanded((v) => !v)}
                      style={{
                        border: "none",
                        background: "transparent",
                        padding: 0,
                        color: "var(--m-ink-3)",
                        fontSize: 11,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 2,
                        flexShrink: 0,
                        cursor: "pointer",
                      }}
                    >
                      <span>{processExpanded ? "收起" : "详情"}</span>
                      {processExpanded ? <ChevronDown size={11.5} /> : <ChevronRight size={11.5} />}
                    </button>
                  )}
                </div>
              </div>

              {/* Inline live task steps checklist (e.g. ✓ 修改与实现 / ◔ 排查与定位) */}
              {effectiveInlineSteps.length > 0 && (
                <MobileLiveStepsChecklist steps={effectiveInlineSteps} accentColor={liveHotColor} />
              )}

              {/* Loop Round Progress & Controls inside Unified Hot Bubble */}
              {loopState && renderLoopControlsStrip()}

              {/* Compact folded bar / active live tool ticker (⟳ 正在调用 read_file) */}
              {!isConfirmBeforeRender && settledStepCount > 0 && !processExpanded && (
                <button
                  type="button"
                  onClick={() => setProcessExpanded(true)}
                  style={{
                    width: "100%",
                    border: "none",
                    background: "var(--m-card-soft)",
                    borderRadius: 9,
                    padding: "5px 9px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 6,
                    color: runningTool ? "var(--m-ink-2)" : "var(--m-ink-3)",
                    fontSize: 11.5,
                    textAlign: "left",
                    cursor: "pointer",
                  }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5, minWidth: 0 }}>
                    {runningTool ? (
                      <Loader2
                        size={11.5}
                        className="animate-spin"
                        style={{ flexShrink: 0, color: liveHotColor }}
                      />
                    ) : (
                      <Wrench size={11} style={{ flexShrink: 0, opacity: 0.7 }} />
                    )}
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {runningTool
                        ? runningTool.summary?.trim() || `正在调用 ${runningTool.name}`
                        : `已完成 · 查阅 ${settledStepCount} 项`}
                    </span>
                  </span>
                  <ChevronRight size={11.5} style={{ flexShrink: 0 }} />
                </button>
              )}

              {!isConfirmBeforeRender && processExpanded && settledStepCount > 0 && renderCollapsibleProcessDetails()}

              {/* All Workflows & Subtasks across the chain — ALWAYS visibly expanded inside the Hot Bubble */}
              {!isConfirmBeforeRender && renderChainWorkflows()}

              {/* Any pending approval cards across the chain — rendered inline inside the Unified Hot Bubble */}
              {!isConfirmBeforeRender &&
                chainPendingActionCards.map(({ card: pendingCard, msg: sourceMsg }) =>
                  renderPendingActionCardInline(pendingCard, sourceMsg),
                )}

              {!isConfirmBeforeRender && chainAttachments.length > 0 && (
                <MobileAttachmentsStrip
                  attachments={chainAttachments}
                  apiBase={apiBase}
                  onPreview={setLightboxUrl}
                  onOpenAttachment={onOpenAttachment}
                  onSavePdfToDocs={onSavePdfToDocs}
                />
              )}

              {!isConfirmBeforeRender && currentBodyText && !(hasPendingActionCard && msg.actionCard?.status === "pending") && (
                anyChainStreaming && !presentation.isStopped ? (
                  <div
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "2px 0",
                      fontSize: 12,
                      color: "var(--m-ink-3)",
                    }}
                  >
                    <span
                      aria-hidden="true"
                      className="tp-m-live-dot"
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: 999,
                        background: "var(--m-ink-3)",
                        flexShrink: 0,
                      }}
                    />
                    <span>撰写回复中…</span>
                  </div>
                ) : (
                  <div className="tp-msg-prose-bot">
                    {renderBotProse(currentBodyText, handleOpenFileLink, memberMatcher, false)}
                  </div>
                )
              )}

              {!isConfirmBeforeRender && renderDocRefPills()}

              {hasVisibleStandaloneBlind && msg.blindResult && (
                <MobileBlindResultCard
                  blindResult={msg.blindResult}
                  taskLineId={msg.liveTaskCard?.taskLineId ?? blindTaskLineId ?? null}
                  onAdoptBlind={onAdoptBlind}
                  onSaveBlindReference={onSaveBlindReference}
                />
              )}

              {chainInterviewSession && (
                <MobileInterviewCard
                  session={chainInterviewSession}
                  onAnswer={onAnswerInterview}
                  onCancel={onCancelInterview}
                />
              )}

              {skill && renderSkillShareCard()}

              <div className="tp-msg-bottom-row">
                {hasReactions && (
                  <MessageReactionPills
                    reactions={msg.reactions}
                    localActorIds={localActorIds}
                    align="left"
                    onToggleReaction={onToggleReaction ? (emoji) => onToggleReaction(msg.id, emoji) : undefined}
                  />
                )}
                <span className="tp-msg-time" style={{ marginLeft: "auto" }}>
                  {formatShortTime(msg.createdAt)}
                </span>
              </div>
            </div>
          </div>
            );
          })()
        ) : (
          /* Cooled-down Pure White Unified Bot Bubble (v0.8.15 calm #FFFFFF surface + crisp 0.5px hairline) */
          <div
            className={`tp-msg-bubble-bot ${botHasRichBlocks ? "is-wide" : ""}`}
            style={{
              ...(botAccentColor
                ? ({ "--m-bot-accent": botAccentColor } as React.CSSProperties)
                : {}),
              background: "#FFFFFF",
              border: "0.5px solid rgba(15, 23, 42, 0.08)",
              boxShadow: "0 1px 2px rgba(15, 23, 42, 0.04)",
              borderRadius: "6px 16px 16px 16px",
              padding: "10px 13px 8px",
            }}
            onClick={handleBubbleClick}
            onTouchStart={handleBubbleTouchStart}
            onTouchMove={handleBubbleTouchMove}
            onTouchEnd={handleBubbleTouchEnd}
            onTouchCancel={handleBubbleTouchEnd}
            onContextMenu={(e) => {
              if (multiSelectMode) return;
              e.preventDefault();
              captureAnchorRect(e.currentTarget);
              setActionSheetOpen(true);
            }}
          >
            {botInlineTrailingTime ? (
              <div className="tp-msg-prose-bot tp-msg-inline-flow" style={{ whiteSpace: "pre-wrap" }}>
                <span>{renderInlineMarkdown(currentBodyText, handleOpenFileLink, memberMatcher)}</span>
                <span className="tp-msg-meta-inline">{formatShortTime(msg.createdAt)}</span>
              </div>
            ) : (
              <>
                {!collapseWorkflowsInTerminal && loopState && renderLoopControlsStrip()}

                {!collapseWorkflowsInTerminal && renderChainWorkflows()}

                {topAttachments.length > 0 && (
                  <MobileAttachmentsStrip
                    attachments={topAttachments}
                    apiBase={apiBase}
                    onPreview={setLightboxUrl}
                    onOpenAttachment={onOpenAttachment}
                    onSavePdfToDocs={onSavePdfToDocs}
                  />
                )}

                {currentBodyText && (
                  <div className="tp-msg-prose-bot">
                    {renderBotProse(currentBodyText, handleOpenFileLink, memberMatcher)}
                  </div>
                )}

                {(bottomDeliveryAttachments.length > 0 || chainDocRefs.length > 0) && (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                      paddingTop: currentBodyText ? 7 : 0,
                      marginTop: currentBodyText ? 2 : 0,
                      borderTop: currentBodyText ? "0.5px solid rgba(15, 23, 42, 0.06)" : undefined,
                    }}
                  >
                    {bottomDeliveryAttachments.length > 0 && (
                      <MobileAttachmentsStrip
                        attachments={bottomDeliveryAttachments}
                        apiBase={apiBase}
                        onPreview={setLightboxUrl}
                        onOpenAttachment={onOpenAttachment}
                        onSavePdfToDocs={onSavePdfToDocs}
                      />
                    )}
                    {renderDocRefPills()}
                  </div>
                )}

                {presentation.isStopped && (
                  <div
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      alignSelf: "flex-start",
                      flexWrap: "wrap",
                    }}
                  >
                    <div
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        padding: "3px 9px",
                        borderRadius: 999,
                        background: "var(--m-subtle)",
                        color: "var(--m-ink-3)",
                        fontSize: 11,
                        fontWeight: 500,
                      }}
                    >
                      <Square size={9} fill="currentColor" />
                      <span>已手动停止生成</span>
                    </div>
                    {onContinueBotMessage && (
                      <button
                        type="button"
                        disabled={continuingBot}
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (continuingBot) return;
                          setContinuingBot(true);
                          try {
                            await onContinueBotMessage(
                              msg.id,
                              rawSenderBot?.id ?? msg.senderBotId ?? undefined,
                            );
                          } finally {
                            setContinuingBot(false);
                          }
                        }}
                        className="tp-tap"
                        style={{
                          height: 24,
                          minHeight: 24,
                          minWidth: 0,
                          padding: "0 9px",
                          borderRadius: 999,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-surface)",
                          color: "var(--m-ink)",
                          fontSize: 11,
                          fontWeight: 550,
                          gap: 4,
                          opacity: continuingBot ? 0.6 : 1,
                        }}
                      >
                        {continuingBot ? (
                          <Loader2 size={10} className="animate-spin" />
                        ) : (
                          <Play size={9.5} fill="currentColor" />
                        )}
                        <span>{continuingBot ? "继续中…" : "继续"}</span>
                      </button>
                    )}
                  </div>
                )}

                {/* Resolved ActionCard summary (Apple-flat hairline card when synced action_card has no prose) */}
                {hasVisibleResolvedActionCard && resolvedCard && (
                  <div
                    style={{
                      padding: "8px 10px",
                      borderRadius: 11,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--m-ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {resolvedCard.targetName}
                      </span>
                      <span
                        style={{
                          fontSize: 10.5,
                          fontWeight: 550,
                          padding: "1.5px 7px",
                          borderRadius: 999,
                          background: resolvedCard.status === "denied" ? "rgba(220,38,38,0.09)" : "var(--m-card-soft)",
                          color: resolvedCard.status === "denied" ? "#DC2626" : "var(--m-ink-3)",
                          flexShrink: 0,
                        }}
                      >
                        {getActionCardResolvedLabel(resolvedCard)}
                      </span>
                    </div>
                    {resolvedCard.actionSummary && (
                      <div style={{ fontSize: 12, color: "var(--m-ink-3)", lineHeight: 1.45 }}>
                        {resolvedCard.actionSummary}
                      </div>
                    )}
                  </div>
                )}

                {/* Standalone BlindResult summary & Adopt card */}
                {hasVisibleStandaloneBlind && msg.blindResult && (
                  <MobileBlindResultCard
                    blindResult={msg.blindResult}
                    taskLineId={msg.liveTaskCard?.taskLineId ?? blindTaskLineId ?? null}
                    onAdoptBlind={onAdoptBlind}
                    onSaveBlindReference={onSaveBlindReference}
                  />
                )}

                {/* Paginated Interview Card */}
                {chainInterviewSession && (
                  <MobileInterviewCard
                    session={chainInterviewSession}
                    onAnswer={onAnswerInterview}
                    onCancel={onCancelInterview}
                  />
                )}

                {/* Skill Share Card */}
                {skill && renderSkillShareCard()}

                {/* Produced Artifacts Strip (Files / Diffs / Localhost Web Previews) */}
                {!anyChainStreaming && producedArtifactChips.length > 0 && (
                  <div
                    data-mobile-artifacts-strip
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                      paddingTop: 7,
                      marginTop: 2,
                      borderTop: "0.5px solid var(--m-hairline)",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 5,
                        fontSize: 11,
                        fontWeight: 550,
                        color: "var(--m-ink-3)",
                      }}
                    >
                      <span>本轮产出</span>
                      <span className="tp-tabular" style={{ opacity: 0.8 }}>
                        · {producedArtifactChips.length}
                      </span>
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {producedArtifactChips.map((chip) => {
                        const icon =
                          chip.kind === "web" ? (
                            <Globe size={12.5} strokeWidth={1.9} style={{ color: "#2563EB", flexShrink: 0 }} />
                          ) : chip.kind === "diff" ? (
                            <FileDiff size={12.5} strokeWidth={1.9} style={{ color: "#D97706", flexShrink: 0 }} />
                          ) : chip.fileType === "image" ? (
                            <ImageIcon size={12.5} strokeWidth={1.9} style={{ color: "#189A8D", flexShrink: 0 }} />
                          ) : chip.fileType === "pdf" ? (
                            <FileText size={12.5} strokeWidth={1.9} style={{ color: "#DC2626", flexShrink: 0 }} />
                          ) : chip.fileType === "sheet" ? (
                            <FileSpreadsheet size={12.5} strokeWidth={1.9} style={{ color: "#1F9D55", flexShrink: 0 }} />
                          ) : chip.fileType === "code" ? (
                            <FileCode2 size={12.5} strokeWidth={1.9} style={{ color: "#7C5CFF", flexShrink: 0 }} />
                          ) : (
                            <FileText size={12.5} strokeWidth={1.9} style={{ color: "#2563EB", flexShrink: 0 }} />
                          );
                        return (
                          <button
                            key={chip.key}
                            type="button"
                            data-artifact-chip={chip.kind}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenProducedChip(chip);
                            }}
                            className="tp-tap"
                            style={{
                              maxWidth: "100%",
                              minHeight: 28,
                              padding: "4px 9px",
                              borderRadius: 8,
                              border: "0.5px solid var(--m-border)",
                              background: "var(--m-card-soft)",
                              color: "var(--m-ink)",
                              fontSize: 12,
                              fontWeight: 500,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 5,
                              cursor: "pointer",
                            }}
                          >
                            {icon}
                            <span
                              style={{
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                                maxWidth: 210,
                              }}
                            >
                              {chip.label}
                            </span>
                            {chip.sublabel && (
                              <span
                                className="tp-tabular"
                                style={{
                                  fontSize: 10.5,
                                  color: "var(--m-ink-3)",
                                  flexShrink: 0,
                                }}
                              >
                                {chip.sublabel}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Single Compact Monochrome Collapsible Summary Row (folds workflows/steps, tools & drafts on demand) */}
                {terminalCollapsedCount > 0 && (
                  <div style={{ paddingTop: 6, borderTop: "0.5px solid var(--m-hairline)" }}>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setProcessExpanded((v) => !v);
                      }}
                      style={{
                        width: "100%",
                        border: "none",
                        background: "transparent",
                        padding: 0,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        color: "var(--m-ink-3)",
                        fontSize: 11.5,
                        fontWeight: 500,
                        cursor: "pointer",
                      }}
                    >
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 5,
                          minWidth: 0,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        <ListChecks size={12} strokeWidth={1.8} style={{ flexShrink: 0, opacity: 0.75 }} />
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {terminalSummaryLabel}
                        </span>
                      </span>
                      {processExpanded ? (
                        <ChevronDown size={12} style={{ flexShrink: 0 }} />
                      ) : (
                        <ChevronRight size={12} style={{ flexShrink: 0 }} />
                      )}
                    </button>
                    {processExpanded && (
                      <div style={{ marginTop: 7, display: "flex", flexDirection: "column", gap: 7 }}>
                        {collapseWorkflowsInTerminal && loopState && renderLoopControlsStrip()}
                        {collapseWorkflowsInTerminal && renderChainWorkflows()}
                        {settledStepCount > 0 && renderCollapsibleProcessDetails()}
                      </div>
                    )}
                  </div>
                )}

                <div className="tp-msg-bottom-row">
                  {hasReactions && (
                    <MessageReactionPills
                      reactions={msg.reactions}
                      localActorIds={localActorIds}
                      align="left"
                      onToggleReaction={onToggleReaction ? (emoji) => onToggleReaction(msg.id, emoji) : undefined}
                    />
                  )}
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 8, marginLeft: "auto" }}>
                    {!isStreaming && onCreateGuardrail && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenGuardrailSheet();
                        }}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 3,
                          border: "none",
                          background: "transparent",
                          padding: "1px 4px",
                          color: "var(--m-ink-3)",
                          fontSize: 10.5,
                          fontWeight: 500,
                          cursor: "pointer",
                        }}
                      >
                        <Shield size={10.5} strokeWidth={1.9} />
                        <span>立护栏</span>
                      </button>
                    )}
                    <span className="tp-msg-time">{formatShortTime(msg.createdAt)}</span>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {pickOpen && canPickBot && (
          <InlineBotPickerStrip bots={groupBots} align="left" onSelect={handleSelectPickBot} />
        )}
      </div>

      {renderActionPopover()}
      {renderGuardrailSheet()}
      {renderLightbox()}
    </div>,
  );
}
