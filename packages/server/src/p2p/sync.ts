import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ActionCardPayload,
  type Bot,
  type BotTurnPhase,
  type ChatAttachment,
  type DocItem,
  type FileAccessGrant,
  type Friend,
  type Group,
  type InboxItem,
  type LiveTaskCardPayload,
  type LiveTaskWorkerSlot,
  type Message,
  type MiniAppItem,
  type NeedsYouItem,
  type Project,
  type ProjectNormDoc,
  type RemoteBotRuntimeSnapshot,
  type RemoteDebugApprovalRule,
  type RemoteDebugPolicy,
  type TeamCustomPermission,
  type ThreadReadReceipt,
  type ThreadSummary,
  type WorkflowExecutionMode,
  canFileAccessManage,
  canFileAccessWrite,
  normalizeFileAccessLevel,
  mergeIncomingBoard,
  sanitizeBoardTombstones,
} from "@3pace/shared";
import { getEngineStatuses } from "../ai/engines.ts";
import {
  clearBotCliSessions,
  getLocalBotRuntimeDebug,
  listActiveLocalBotProcesses,
  reconcileGhostBusyBots,
  sanitizeDebugLine,
  stopLocalBotTurn,
} from "../ai/runner.ts";
import { externalizeInlineAvatar } from "../attachments.ts";
import { renderBotAvatarSvg } from "../avatar-svg.ts";
import {
  dispatchIncomingPeerMessageToLocalBots,
  executeGreenlightedPlanForBot,
  pickMessageForBot,
  type P2pBotTurnStatusPayload,
  type P2pBotTurnStatusStep,
  type P2pBotTurnStatusToolCall,
  type P2pPeerRunContext,
  type P2pRemoteWakeupPayload,
  unlockThreadOneShotGreenlight,
} from "../chat-engine.ts";
import { type ThreePaceStore, settleStaleRunningLiveTaskCard } from "../db.ts";
import {
  localizeTeamPermissionsFromP2p,
  makeId,
  resolveTeamMemberRole,
  serializeTeamPermissionsForP2p,
} from "../permissions.ts";
import {
  approveLiveTaskCard,
  cancelLiveTaskCard,
  patchLiveTaskCard,
  stopTaskLineById,
} from "../runtime/assignments.ts";
import { registerWorkflowRemoteBotStopper } from "../runtime/workflow-net.ts";
import {
  classifyMessagePushKind,
  formatTaskCardPreview,
  formatTaskCardPushNotification,
  notifyPairedMobiles,
  shouldSkipMutedGroupNotification,
} from "../runtime/push-notify.ts";
import {
  RemoteControlManager,
  type RemoteControlActionResult,
  type ScreenCaptureResult,
} from "../runtime/remote-control.ts";
import {
  remoteWebRtcSignaling,
  type WebRtcSignalKind,
  type WebRtcSignalRole,
} from "../runtime/remote-webrtc-signaling.ts";
import { stampPeerCapsule } from "../tool-doc-ops.ts";
import { type IrohP2pEngine, parsePeerCard } from "./iroh.ts";

/**
 * Local-Bot Authority Iron Rule:
 * Returns true when `msg` is a bot message owned by a local (non-remote-friend) bot.
 * Incoming P2P sync MUST NEVER overwrite liveTaskCard, text, toolCalls, or streaming on such messages.
 */
export function isLocalOwnedBotMessage(
  snap: { bots: ReadonlyArray<Pick<Bot, "id" | "isRemoteFriendBot">> },
  msg: Pick<Message, "role" | "senderBotId"> | null | undefined,
): boolean {
  if (!msg || msg.role !== "bot" || !msg.senderBotId) return false;
  return snap.bots.some((b) => b.id === msg.senderBotId && b.isRemoteFriendBot !== true);
}

const REMOTE_CONTROL_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const REMOTE_BOT_BUSY_TTL_MS = 5 * 60 * 1000;
const REMOTE_BOT_WATCHDOG_INTERVAL_MS = 60_000;
const STALE_RUNNING_CARD_TIMEOUT_MS = 45 * 60 * 1000;
const ALLOWED_P2P_REMOTE_CONTROL_ACTIONS = new Set([
  "click",
  "double_click",
  "right_click",
  "move",
  "drag",
  "mouse_down",
  "mouse_up",
  "scroll",
  "type",
  "type_text",
  "key",
  "hotkey",
  "media",
  "media_toggle",
]);

const MAX_INLINE_ATTACHMENT_BYTES = 16 * 1024;
const MAX_INLINE_DATA_URL_CHARS = Math.ceil((MAX_INLINE_ATTACHMENT_BYTES * 4) / 3) + 128;

/**
 * Strip approver-only fields from an ActionCard before it leaves this node. The internal AI judgement
 * `emailDraft.reason` must only ever be visible to the local approver — never to shared-chat peers
 * (who may be the very customer the email is addressed to).
 */
export function stripApproverOnlyActionCardFields(
  card: Message["actionCard"],
): Message["actionCard"] {
  if (!card || !card.emailDraft || card.emailDraft.reason === undefined) return card;
  const { reason: _approverOnlyReason, ...peerSafeDraft } = card.emailDraft;
  return { ...card, emailDraft: peerSafeDraft };
}

/**
 * Scrubs approver-only ActionCard fields (emailDraft.reason) from a queued/retried P2P request body.
 * Outbox entries persisted by a pre-upgrade build may still carry the private reason; when an envelope
 * is rewritten it is re-signed so the peer receives a consistent, freshly signed envelope.
 * Returns the same object reference when nothing needed scrubbing.
 */
export function sanitizeQueuedP2pEnvelopeBody(
  body: Record<string, unknown>,
  resign: (unsigned: Omit<P2pMessageEnvelope, "signature">) => string | null,
): Record<string, unknown> {
  const message = body?.message as Message | undefined;
  if (!message || typeof message !== "object" || !message.actionCard) return body;
  const card = message.actionCard;
  if (!card.emailDraft || card.emailDraft.reason === undefined) return body;
  const scrubbed: Record<string, unknown> = {
    ...body,
    message: { ...message, actionCard: stripApproverOnlyActionCardFields(card) },
  };
  if (typeof scrubbed.signature === "string" && typeof scrubbed.envelopeId === "string") {
    const { signature: _staleSignature, ...unsigned } = scrubbed as unknown as P2pMessageEnvelope;
    const fresh = resign(unsigned);
    if (fresh) scrubbed.signature = fresh;
  }
  return scrubbed;
}

/** Merge a peer-supplied ActionCard into a local one while keeping approver-only fields that peers never see. */
function mergeIncomingActionCard(
  existing: Message["actionCard"],
  incoming: NonNullable<Message["actionCard"]>,
): NonNullable<Message["actionCard"]> {
  const localReason = existing?.emailDraft?.reason;
  if (localReason === undefined || !incoming.emailDraft || existing?.id !== incoming.id) return incoming;
  return { ...incoming, emailDraft: { ...incoming.emailDraft, reason: localReason } };
}

const TERMINAL_TASK_CARD_PHASES = new Set(["completed", "failed", "cancelled"]);

function mergeLiveTaskCardPayloads(
  existing: LiveTaskCardPayload | null | undefined,
  incoming: LiveTaskCardPayload,
): LiveTaskCardPayload {
  if (!existing) return structuredClone(incoming);
  const existingTerminal = TERMINAL_TASK_CARD_PHASES.has(String(existing.phase));
  const incomingTerminal = TERMINAL_TASK_CARD_PHASES.has(String(incoming.phase));
  const keepExistingTerminal = existingTerminal && !incomingTerminal;
  const mergedPhase = keepExistingTerminal ? existing.phase : incoming.phase;
  const existingUpdated = existing.updatedAt || 0;
  const incomingUpdated = incoming.updatedAt || 0;
  return {
    ...existing,
    ...incoming,
    phase: mergedPhase,
    startedAt: existing.startedAt || incoming.startedAt,
    updatedAt: Math.max(existingUpdated, incomingUpdated),
    steps:
      keepExistingTerminal && existing.steps && existing.steps.length > 0
        ? existing.steps
        : incoming.steps && incoming.steps.length > 0
          ? incoming.steps
          : existing.steps,
    workers:
      keepExistingTerminal && existing.workers && existing.workers.length > 0
        ? existing.workers
        : incoming.workers && incoming.workers.length > 0
          ? incoming.workers
          : existing.workers,
  };
}

function syncRemoteBotActivityToLeadWorkflowCards(
  snap: {
    bots: Bot[];
    messagesByThread: Record<string, Message[]>;
    taskLines?: Array<{
      id: string;
      cardMessageId?: string | null;
      status?: string;
      updatedAt?: number;
      steps?: Array<{
        id: string;
        title?: string;
        status: "pending" | "running" | "done" | "blocked";
        assigneeName?: string;
        botName?: string;
        detail?: string;
      }>;
    }>;
  },
  helpers: { emitMessage: (msg: Message) => void },
  threadId: string,
  opts: {
    botId?: string | null;
    botName?: string | null;
    state: "running" | "done" | "failed";
    activityText?: string | null;
    now?: number;
  },
): void {
  const threadMsgs = snap.messagesByThread[threadId];
  if (!Array.isArray(threadMsgs) || threadMsgs.length === 0) return;

  const rawBotId = opts.botId?.trim() || "";
  const matchedBot =
    (rawBotId ? snap.bots.find((b) => b.id === rawBotId) : undefined) ??
    (opts.botName?.trim()
      ? snap.bots.find((b) => b.name.toLowerCase() === opts.botName!.trim().toLowerCase())
      : undefined) ??
    null;
  const botId = matchedBot?.id || rawBotId;
  const botName = (matchedBot?.name || opts.botName || "").trim();
  const botNameLower = botName.toLowerCase();
  if (!botId && !botNameLower) return;

  const now = opts.now ?? Date.now();
  const cleanSnippet = (opts.activityText || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
  const label =
    opts.state === "running"
      ? `已接单（执行中）· @${botName || "远端成员"}${cleanSnippet ? `：${cleanSnippet}` : ""}`
      : opts.state === "done"
        ? `已完成 · @${botName || "远端成员"}${cleanSnippet ? `：${cleanSnippet}` : ""}`
        : `远端执行失败 · @${botName || "远端成员"}${cleanSnippet ? `：${cleanSnippet}` : ""}`;

  for (let i = threadMsgs.length - 1; i >= 0; i -= 1) {
    const wfCardMsg = threadMsgs[i]!;
    if (!wfCardMsg.id.startsWith("msg_wfcard_") || !wfCardMsg.liveTaskCard) continue;
    const card = wfCardMsg.liveTaskCard;
    if (card.phase === "cancelled" || (card.phase as string) === "failed") continue;
    const cardAgeMs = now - (card.updatedAt || card.startedAt || wfCardMsg.createdAt || 0);
    if (cardAgeMs > 4 * 60 * 60 * 1000) continue;

    const linkedTaskLine = (snap.taskLines ?? []).find(
      (tl) => tl.cardMessageId === wfCardMsg.id || (card.taskLineId && tl.id === card.taskLineId),
    );
    const tlStepById = new Map((linkedTaskLine?.steps ?? []).map((st) => [st.id, st]));

    let matchedAny = false;
    const matchedStepIds = new Set<string>();
    const steps = card.steps ?? [];
    for (const st of steps) {
      const metaStep = st as typeof st & {
        remoteBotId?: string;
        remoteBotName?: string;
        remoteState?: string;
      };
      const tlStep = tlStepById.get(st.id);
      const promptLower = (st.prompt || "").toLowerCase();
      const titleLower = (st.title || "").toLowerCase();
      const refsBot =
        (Boolean(botId) && metaStep.remoteBotId === botId) ||
        (Boolean(botNameLower) &&
          (metaStep.remoteBotName?.toLowerCase() === botNameLower ||
            promptLower.includes(`@${botNameLower}`) ||
            titleLower.includes(botNameLower) ||
            tlStep?.assigneeName?.toLowerCase() === botNameLower ||
            tlStep?.botName?.toLowerCase() === botNameLower));
      if (!refsBot) continue;

      const isAwaitingRemote = /已派单|等待对方接单|派发节点|已接单/.test(st.prompt || "") || metaStep.remoteState === "dispatched" || metaStep.remoteState === "accepted";
      // Avoid overwriting a genuinely completed step with a stray running ping unless it was awaiting remote execution
      if (opts.state === "running" && st.status === "done" && !isAwaitingRemote) continue;

      matchedAny = true;
      matchedStepIds.add(st.id);
      if (opts.state === "running") {
        st.status = "running";
        st.startedAt = st.startedAt ?? now;
        st.completedAt = undefined;
        st.prompt = label;
        metaStep.remoteState = "accepted";
      } else if (opts.state === "done") {
        st.status = "done";
        st.completedAt = now;
        st.prompt = label;
        metaStep.remoteState = "completed";
      } else {
        st.status = "failed";
        st.completedAt = now;
        st.prompt = label;
        metaStep.remoteState = "failed";
      }
      if (botId && !metaStep.remoteBotId) metaStep.remoteBotId = botId;
      if (botName && !metaStep.remoteBotName) metaStep.remoteBotName = botName;

      if (tlStep) {
        tlStep.status = opts.state === "running" ? "running" : opts.state === "done" ? "done" : "blocked";
        tlStep.detail = label;
        if (botName && !tlStep.assigneeName) tlStep.assigneeName = botName;
      }
    }

    if (Array.isArray(card.workers)) {
      for (const w of card.workers) {
        const wMatches =
          matchedStepIds.has(w.id) ||
          (Boolean(botNameLower) &&
            ((w.summary || "").toLowerCase().includes(`@${botNameLower}`) ||
              (w.role || "").toLowerCase().includes(botNameLower)));
        if (!wMatches) continue;
        const isAwaitingRemote = /已派单|等待对方接单|派发节点|已接单/.test(w.summary || "");
        if (opts.state === "running" && w.status === "done" && !isAwaitingRemote) continue;
        matchedAny = true;
        w.status = opts.state === "running" ? "running" : opts.state === "done" ? "done" : "failed";
        w.summary = label;
        if (opts.state === "running") {
          w.startedAt = w.startedAt ?? now;
          w.completedAt = undefined;
        } else {
          w.completedAt = now;
        }
      }
    }

    if (!matchedAny) continue;

    if (opts.state === "running") {
      card.phase = "running";
    } else if (opts.state === "done" && steps.length > 0 && steps.every((s) => s.status === "done")) {
      card.phase = "completed";
    }
    card.updatedAt = now;
    if (linkedTaskLine) {
      linkedTaskLine.updatedAt = now;
    }
    helpers.emitMessage(wfCardMsg);
    break;
  }
}

let cachedLocalAppVersion: string | null | undefined;

function getLocalAppVersion(): string | null {
  if (cachedLocalAppVersion !== undefined) return cachedLocalAppVersion;
  const envVer = process.env.THREE_PACE_APP_VERSION?.trim();
  if (envVer) {
    cachedLocalAppVersion = envVer.replace(/^v/i, "");
    return cachedLocalAppVersion;
  }
  try {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.resolve(thisDir, "../../package.json"),
      path.resolve(thisDir, "../../../../package.json"),
      path.resolve(process.cwd(), "package.json"),
    ];
    for (const pkgPath of candidates) {
      if (!fs.existsSync(pkgPath)) continue;
      const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: unknown };
      if (typeof parsed.version === "string" && parsed.version.trim()) {
        cachedLocalAppVersion = parsed.version.trim().replace(/^v/i, "");
        return cachedLocalAppVersion;
      }
    }
  } catch {
    // ignore
  }
  cachedLocalAppVersion = null;
  return cachedLocalAppVersion;
}

function normalizeIncomingAppVersion(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/^v/i, "");
  if (!trimmed || trimmed.length > 32) return null;
  return trimmed;
}
const MAX_P2P_ATTACHMENT_BLOB_BYTES = 20 * 1024 * 1024;
const MAX_P2P_PROXY_RESPONSE_BYTES = 15 * 1024 * 1024;
const MAX_P2P_PEER_FILE_BYTES = 15 * 1024 * 1024;
const P2P_PROXY_HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
]);
const PEER_FILE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".tsx": "text/plain; charset=utf-8",
  ".py": "text/plain; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".zip": "application/zip",
};

function inferPeerFileMime(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  return (ext && PEER_FILE_MIME_BY_EXT[ext]) || "application/octet-stream";
}
const PEER_STALE_MS = 60_000;
const PEER_OFFLINE_FAILURE_THRESHOLD = 2;
const OUTBOX_BACKOFF_MS = [5_000, 15_000, 45_000, 120_000, 600_000] as const;
const OUTBOX_OFFLINE_MIN_BACKOFF_MS = 10 * 60_000;
const OUTBOX_MAX_ATTEMPTS = 15;
const OUTBOX_MAX_AGE_MS = 30 * 60 * 1000;
const MAX_OUTBOX_ENTRIES = 500;
const TEXT_PREVIEW_EXTENSIONS = new Set([
  ".md",
  ".txt",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".json",
  ".csv",
  ".yaml",
  ".yml",
  ".toml",
  ".html",
  ".css",
  ".sql",
  ".sh",
  ".log",
  ".xml",
]);

type WireAttachment = ChatAttachment & {
  storagePath?: string;
  inlineDataUrl?: string;
  dataUrl?: string;
};

const DEFAULT_INCOMING_PROJECT_POLICY: Project["contentPolicy"] = {
  allowMemberDocEdit: true,
  allowMemberSheetWrite: true,
  allowMemberMiniAppWrite: false,
  allowMemberExport: false,
  allowExternalShare: false,
};

function sanitizeIncomingNormDocs(raw: unknown, prefixId: string, now: number): ProjectNormDoc[] {
  if (!Array.isArray(raw)) return [];
  const out: ProjectNormDoc[] = [];
  raw.forEach((entry, idx) => {
    if (!entry || typeof entry !== "object") return;
    const item = entry as Partial<ProjectNormDoc>;
    const slot = String(item.slot ?? "").trim() || `规范 ${idx + 1}`;
    const title = String(item.title ?? "").trim() || slot;
    out.push({
      id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : makeId(`norm_${prefixId}`),
      slot,
      title,
      content: typeof item.content === "string" ? item.content : "",
      alwaysLoad: typeof item.alwaysLoad === "boolean" ? item.alwaysLoad : true,
      order: typeof item.order === "number" && Number.isFinite(item.order) ? item.order : idx,
      updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : now,
    });
  });
  out.sort((a, b) => a.order - b.order);
  return out.map((doc, idx) => ({ ...doc, order: idx }));
}

function sanitizeAttachmentFilename(raw: string): string {
  const base = path.basename(raw || "attachment").replace(/[^\w.\-\u4e00-\u9fa5]+/g, "_");
  return base.slice(0, 96) || "attachment";
}

function normalizeRawNodeId(nodeId?: string | null): string {
  if (!nodeId) return "";
  return parsePeerCard(nodeId).rawNodeId;
}

function mergeRelayIntoNodeId(
  nodeId: string,
  relayUrl?: string | null,
  directAddrs?: string[] | null,
): string {
  const parsed = parsePeerCard(nodeId);
  if (!parsed.rawNodeId) return nodeId.trim();
  const effectiveRelay = parsed.relayUrl || relayUrl?.trim() || null;
  const mergedAddrs = Array.from(
    new Set([
      ...parsed.directAddrs,
      ...(Array.isArray(directAddrs) ? directAddrs.map((a) => a.trim()).filter(Boolean) : []),
    ]),
  ).slice(0, 6);
  const parts: string[] = [];
  if (effectiveRelay) parts.push(`relay=${encodeURIComponent(effectiveRelay)}`);
  if (mergedAddrs.length > 0) parts.push(`addrs=${encodeURIComponent(mergedAddrs.join(","))}`);
  if (parsed.name) parts.push(`name=${encodeURIComponent(parsed.name)}`);
  const base = `iroh://${parsed.rawNodeId}`;
  return parts.length > 0 ? `${base}?${parts.join("&")}` : base;
}

export interface P2pBotProfile {
  id: string;
  name: string;
  title?: string;
  ownerId: string;
  ownerName: string;
  ownerNodeId?: string | null;
  ownerDeviceName?: string;
  engine?: Bot["engine"];
  model?: string;
  avatarShape?: string | null;
  avatarColor?: string | null;
  avatarUrl?: string | null;
  mascotExpression?: Bot["mascotExpression"];
  ownerAvailableModels?: Bot["ownerAvailableModels"];
}

export interface P2pMessageEnvelope {
  version: 1;
  envelopeId: string;
  fromNodeId: string;
  senderNodeId?: string;
  fromUserId?: string;
  fromName?: string;
  threadId: string;
  threadKind?: "friend_dm" | "group";
  groupId?: string | null;
  message: Message;
  botProfile?: P2pBotProfile | null;
  peerRunContext?: P2pPeerRunContext | null;
  sentAt: number;
  signature: string;
}

export interface PeerProbeHealth {
  consecutiveFailures: number;
  lastSeenAt: number | null;
  lastProbeAt: number | null;
}

export interface PeerSyncCursor {
  peerNodeId: string;
  peerUrl?: string | null;
  lastPullAt: number;
  lastPushAt: number;
  lastSyncAt: number;
  deliveredCount: number;
  receivedCount: number;
  lastError?: string | null;
  friendId?: string | null;
  friendName?: string | null;
  status?: Friend["status"];
  online?: boolean;
  lastSeenAt?: number | null;
  lastProbeAt?: number | null;
  consecutiveFailures?: number;
  outboxCount?: number;
}

export interface P2pAttachmentBlobResponse {
  ok: boolean;
  attachmentId?: string;
  filename?: string;
  mimeType?: string;
  sizeBytes?: number;
  base64?: string;
  error?: string;
}

export interface AttachmentSyncResult {
  ok: boolean;
  attachmentId: string;
  alreadyLocal?: boolean;
  localPath?: string;
  url?: string;
  filename?: string;
  mimeType?: string;
  sizeBytes?: number;
  peerNodeId?: string;
  error?: string;
}

export interface OutboxEntry {
  id: string;
  peerNodeId: string;
  peerRawId: string;
  reqPath: string;
  dedupeKey: string;
  body: Record<string, unknown>;
  attempts: number;
  nextRetryAt: number;
  createdAt: number;
  lastError?: string;
}

export interface OutboxFlushResult {
  attempted: number;
  delivered: number;
  remaining: number;
}

export interface P2pReconcileBundle {
  ok: boolean;
  fromNodeId: string;
  serverTime: number;
  profile: P2pPeerProfilePayload;
  isFriend: boolean;
  pendingIncomingFriendRequest?: boolean;
  groups: P2pGroupInvitePayload[];
  projects: P2pProjectInvitePayload[];
  miniApps?: Partial<MiniAppItem>[];
  messages: P2pMessageEnvelope[];
  botProfiles: P2pBotProfile[];
}

export interface ReconcileResult {
  ok: boolean;
  peerNodeId: string;
  transport: "iroh" | "http" | "none";
  profileUpdated: boolean;
  syncedGroups: number;
  syncedProjects: number;
  syncedMiniApps?: number;
  pulledMessages: number;
  deduplicated: number;
  syncedBots: number;
  outboxDelivered: number;
  lastSyncAt: number;
  error?: string;
}

export interface P2pSyncStatus {
  nodeId: string;
  online: boolean;
  backgroundPullRunning: boolean;
  lastPullAt: number | null;
  deliveredCount: number;
  receivedCount: number;
  deduplicatedCount: number;
  outboxCount?: number;
  peers: PeerSyncCursor[];
}

export interface BotAvatarPayload {
  ok: boolean;
  botId: string;
  name: string;
  avatarShape: string | null;
  avatarColor: string | null;
  avatarUrl: string | null;
  svg: string;
  updatedAt: number;
}

export interface PushPeerDeliveryResult {
  peerNodeId: string;
  transport: "iroh" | "http" | "none";
  ok: boolean;
  deduplicated?: boolean;
  error?: string;
}

export interface PushResult {
  ok: boolean;
  envelopeId: string;
  attempted: number;
  delivered: number;
  results: PushPeerDeliveryResult[];
}

export interface HandleEnvelopeResult {
  ok: boolean;
  deduplicated: boolean;
  threadId?: string;
  message?: Message;
  error?: string;
}

export interface PullExportPayload {
  ok: boolean;
  fromNodeId: string;
  serverTime: number;
  messages: P2pMessageEnvelope[];
  botProfiles: P2pBotProfile[];
}

export interface PullResult {
  ok: boolean;
  peerNodeId: string;
  transport: "iroh" | "http" | "none";
  pulledMessages: number;
  deduplicated: number;
  syncedBots: number;
  lastSyncAt: number;
  error?: string;
}

export interface AvatarSyncResult {
  ok: boolean;
  peerNodeId: string;
  synced: number;
  botIds: string[];
  error?: string;
}

export interface P2pPeerProfilePayload {
  ok: boolean;
  nodeId: string;
  shareCard: string;
  name: string;
  bio: string;
  avatarUrl: string | null;
  presence: "online" | "focus" | "busy";
  appVersion?: string | null;
  publicBots: P2pBotProfile[];
}

export interface P2pMemberProfile {
  nodeId: string;
  name: string;
  avatarUrl?: string | null;
  bio?: string;
}

export interface P2pGroupInvitePayload {
  inviter: {
    nodeId: string;
    name: string;
    relayUrl: string | null;
    directAddrs: string[];
  };
  group: {
    id: string;
    name: string;
    threadId: string;
    projectId?: string | null;
    ownerNodeId?: string | null;
    memberBotIds: string[];
    normDocs?: ProjectNormDoc[];
    updatedAt?: number;
  };
  project?: {
    id: string;
    name: string;
    description: string;
    sharedMarkdown: string;
    ownerNodeId?: string | null;
    permissions?: Project["permissions"];
    customPermissions?: TeamCustomPermission[];
    contentPolicy?: Project["contentPolicy"];
    normDocs?: ProjectNormDoc[];
    updatedAt?: number;
  } | null;
  memberProfiles?: P2pMemberProfile[];
  botProfiles: P2pBotProfile[];
  docs?: Partial<DocItem>[];
  miniApps?: Partial<MiniAppItem>[];
}

export interface P2pProjectInvitePayload {
  inviter: {
    nodeId: string;
    name: string;
    avatarUrl?: string | null;
    relayUrl: string | null;
    directAddrs: string[];
  };
  project: {
    id: string;
    name: string;
    description: string;
    sharedMarkdown: string;
    ownerNodeId?: string | null;
    permissions?: Project["permissions"];
    customPermissions?: TeamCustomPermission[];
    contentPolicy?: Project["contentPolicy"];
    normDocs?: ProjectNormDoc[];
    botIds?: string[];
    updatedAt?: number;
  };
  memberProfiles?: P2pMemberProfile[];
  groups: Array<{
    id: string;
    name: string;
    threadId: string;
    projectId?: string | null;
    memberBotIds: string[];
    normDocs?: ProjectNormDoc[];
  }>;
  botProfiles: P2pBotProfile[];
  docs?: Partial<DocItem>[];
  miniApps?: Partial<MiniAppItem>[];
}

export interface P2pProjectRemovePayload {
  fromNodeId: string;
  fromName?: string;
  projectId: string;
  projectName?: string;
  groupIds?: string[];
  selfLeave?: boolean;
  action?: "kick" | "dissolve" | "leave";
}

export interface P2pProfileUpdatePayload {
  fromNodeId: string;
  name: string;
  bio: string;
  avatarUrl: string | null;
  presence: "online" | "focus" | "busy";
  appVersion?: string | null;
  relayUrl: string | null;
  directAddrs: string[];
  updatedAt: number;
}

export interface P2pBotProfileUpdatePayload {
  fromNodeId: string;
  ownerName: string;
  botProfile: P2pBotProfile;
  updatedAt: number;
}

function isDocLocallyOwned(
  snap: ReturnType<ThreePaceStore["getSnapshot"]>,
  doc: DocItem,
): boolean {
  if (doc.isRemoteShared === true) return false;
  const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
  const ownerNodeRaw = normalizeRawNodeId(doc.ownerNodeId ?? "");
  if (ownerNodeRaw) {
    return Boolean(myRawId && ownerNodeRaw === myRawId);
  }
  return (
    doc.ownerId === snap.me.id ||
    doc.ownerId === "me" ||
    doc.ownerId === "u_me" ||
    Boolean(myRawId && normalizeRawNodeId(doc.ownerId) === myRawId)
  );
}

export function canPeerWriteExistingDoc(
  snap: ReturnType<ThreePaceStore["getSnapshot"]>,
  existingDoc: DocItem,
  senderFriend: Friend,
  senderRawNodeId: string,
): boolean {
  const localOwned = isDocLocallyOwned(snap, existingDoc);
  const ownerNodeRaw = normalizeRawNodeId(existingDoc.ownerNodeId ?? "");
  const ownerIdRaw = normalizeRawNodeId(existingDoc.ownerId ?? "");
  const senderIsDocOwner =
    !localOwned &&
    (existingDoc.ownerId === senderFriend.id ||
      (Boolean(senderRawNodeId) && (ownerNodeRaw === senderRawNodeId || ownerIdRaw === senderRawNodeId)));

  if (senderIsDocOwner) return true;

  const explicitFriendGrants = Array.isArray(existingDoc.grants)
    ? existingDoc.grants.filter(
        (g) =>
          g.targetKind === "friend" &&
          (g.targetId === senderFriend.id ||
            (Boolean(senderRawNodeId) && normalizeRawNodeId(g.targetId) === senderRawNodeId)),
      )
    : [];
  const hasExplicitReadOnlyFriendGrant =
    explicitFriendGrants.length > 0 && !explicitFriendGrants.some((g) => canFileAccessWrite(g.access));
  if (hasExplicitReadOnlyFriendGrant) return false;

  const senderHasWriteGrant =
    Array.isArray(existingDoc.grants) &&
    existingDoc.grants.some(
      (g) =>
        canFileAccessWrite(g.access) &&
        ((g.targetKind === "friend" &&
          (g.targetId === senderFriend.id ||
            (Boolean(senderRawNodeId) && normalizeRawNodeId(g.targetId) === senderRawNodeId))) ||
          (g.targetKind === "project" &&
            snap.projects.some((p) => p.id === g.targetId && p.memberFriendIds.includes(senderFriend.id)))),
    );

  const targetProject = existingDoc.projectId
    ? snap.projects.find((p) => p.id === existingDoc.projectId)
    : undefined;
  const targetGroup = existingDoc.groupId
    ? snap.groups.find((g) => g.id === existingDoc.groupId && !g.removedByPeer)
    : undefined;
  const senderInProject = Boolean(
    targetProject &&
      (targetProject.memberFriendIds.includes(senderFriend.id) ||
        snap.groups.some(
          (g) => !g.removedByPeer && g.projectId === targetProject.id && g.memberFriendIds.includes(senderFriend.id),
        )),
  );
  const senderInGroup = Boolean(targetGroup && targetGroup.memberFriendIds.includes(senderFriend.id));
  const projectPolicyPermits = targetProject
    ? existingDoc.kind === "sheet"
      ? targetProject.contentPolicy.allowMemberSheetWrite
      : targetProject.contentPolicy.allowMemberDocEdit
    : true;

  const permittedBySharedScope =
    existingDoc.visibility !== "private" &&
    projectPolicyPermits &&
    ((Boolean(existingDoc.groupId) && senderInGroup) ||
      (!existingDoc.groupId && Boolean(existingDoc.projectId) && senderInProject));

  return senderHasWriteGrant || permittedBySharedScope;
}

function isFriendInProject(
  snap: ReturnType<ThreePaceStore["getSnapshot"]>,
  projectId: string,
  friendId: string,
): boolean {
  const proj = snap.projects.find((p) => p.id === projectId);
  if (!proj) return false;
  if (proj.memberFriendIds.includes(friendId)) return true;
  return snap.groups.some(
    (g) => !g.removedByPeer && g.projectId === proj.id && g.memberFriendIds.includes(friendId),
  );
}

function isFriendInGroup(
  snap: ReturnType<ThreePaceStore["getSnapshot"]>,
  groupId: string,
  friendId: string,
): boolean {
  const grp = snap.groups.find((g) => g.id === groupId && !g.removedByPeer);
  return Boolean(grp && grp.memberFriendIds.includes(friendId));
}

function getMatchingMiniAppGrantsForFriend(
  snap: ReturnType<ThreePaceStore["getSnapshot"]>,
  app: MiniAppItem,
  friend: Friend,
  rawNodeId?: string,
): FileAccessGrant[] {
  if (!Array.isArray(app.accessGrants) || app.accessGrants.length === 0) return [];
  const friendRaw = normalizeRawNodeId(rawNodeId || friend.irohNodeId);
  return app.accessGrants.filter((g) => {
    if (!g || !g.targetId) return false;
    if (g.targetKind === "friend") {
      return (
        g.targetId === friend.id ||
        (Boolean(friendRaw) && normalizeRawNodeId(g.targetId) === friendRaw)
      );
    }
    if (g.targetKind === "project") {
      return isFriendInProject(snap, g.targetId, friend.id);
    }
    if ((g.targetKind as string) === "group") {
      return isFriendInGroup(snap, g.targetId, friend.id);
    }
    return false;
  });
}

export function canPeerReadMiniApp(
  snap: ReturnType<ThreePaceStore["getSnapshot"]>,
  app: MiniAppItem,
  friend: Friend,
): boolean {
  if (!friend || friend.removedByPeer || friend.status === "pending_in" || friend.status === "pending_out") {
    return false;
  }
  const appWithOwner = app as MiniAppItem & { ownerId?: string | null; ownerFriendId?: string | null; ownerNodeId?: string | null };
  const friendRaw = normalizeRawNodeId(friend.irohNodeId);
  const ownerNodeRaw = normalizeRawNodeId(appWithOwner.ownerNodeId ?? "");
  if (
    appWithOwner.ownerFriendId === friend.id ||
    appWithOwner.ownerId === friend.id ||
    (Boolean(friendRaw) && Boolean(ownerNodeRaw) && friendRaw === ownerNodeRaw)
  ) {
    return true;
  }
  const matchingGrants = getMatchingMiniAppGrantsForFriend(snap, app, friend);
  if (app.visibility === "private") {
    return matchingGrants.length > 0;
  }
  if (matchingGrants.length > 0) return true;
  if (app.projectId && isFriendInProject(snap, app.projectId, friend.id)) {
    return true;
  }
  return false;
}

export function canPeerWriteMiniApp(
  snap: ReturnType<ThreePaceStore["getSnapshot"]>,
  app: MiniAppItem,
  friend: Friend,
  rawNodeId: string,
): boolean {
  if (!friend || friend.removedByPeer || friend.status === "pending_in" || friend.status === "pending_out") {
    return false;
  }
  const friendRaw = normalizeRawNodeId(rawNodeId || friend.irohNodeId);
  const appWithOwner = app as MiniAppItem & { ownerId?: string | null; ownerFriendId?: string | null; ownerNodeId?: string | null };
  const ownerNodeRaw = normalizeRawNodeId(appWithOwner.ownerNodeId ?? "");
  if (
    appWithOwner.ownerFriendId === friend.id ||
    appWithOwner.ownerId === friend.id ||
    (Boolean(friendRaw) && Boolean(ownerNodeRaw) && friendRaw === ownerNodeRaw)
  ) {
    return true;
  }
  const explicitFriendGrants = Array.isArray(app.accessGrants)
    ? app.accessGrants.filter(
        (g) =>
          g.targetKind === "friend" &&
          (g.targetId === friend.id ||
            (Boolean(friendRaw) && normalizeRawNodeId(g.targetId) === friendRaw)),
      )
    : [];
  const hasExplicitReadOnlyFriendGrant =
    explicitFriendGrants.length > 0 && !explicitFriendGrants.some((g) => canFileAccessWrite(g.access));
  if (hasExplicitReadOnlyFriendGrant) return false;

  const matchingGrants = getMatchingMiniAppGrantsForFriend(snap, app, friend, rawNodeId);
  const hasExplicitWriteGrant = matchingGrants.some((g) => canFileAccessWrite(g.access));
  const hasOnlyReadGrants = matchingGrants.length > 0 && !hasExplicitWriteGrant;

  if (app.visibility === "private") {
    return hasExplicitWriteGrant;
  }

  if (hasExplicitWriteGrant) return true;
  if (hasOnlyReadGrants) return false;

  if (app.projectId) {
    const project = snap.projects.find((p) => p.id === app.projectId);
    if (!project || !isFriendInProject(snap, project.id, friend.id)) return false;
    const senderRole = resolveTeamMemberRole(project, friend.id, snap.me.irohNodeId, snap.friends);
    return (
      senderRole === "owner" ||
      senderRole === "admin" ||
      project.contentPolicy?.allowMemberMiniAppWrite !== false
    );
  }
  return false;
}

export function resolveAuthorizedMiniAppFriendIds(
  snap: ReturnType<ThreePaceStore["getSnapshot"]>,
  app: MiniAppItem,
): string[] {
  const authorized: string[] = [];
  for (const friend of snap.friends) {
    if (canPeerReadMiniApp(snap, app, friend)) {
      authorized.push(friend.id);
    }
  }
  return authorized;
}

export function resolveAuthorizedDocFriendIds(
  snap: ReturnType<ThreePaceStore["getSnapshot"]>,
  doc: DocItem,
): string[] {
  const targetFriendIds = new Set<string>();
  const isPrivateDoc = doc.visibility === "private";

  if (!isPrivateDoc) {
    if (doc.projectId && !doc.groupId) {
      const proj = snap.projects.find((p) => p.id === doc.projectId);
      if (proj) {
        for (const fid of proj.memberFriendIds) targetFriendIds.add(fid);
      }
      for (const grp of snap.groups) {
        if (!grp.removedByPeer && grp.projectId === doc.projectId) {
          for (const fid of grp.memberFriendIds) targetFriendIds.add(fid);
        }
      }
    }
    if (doc.groupId) {
      const grp = snap.groups.find((g) => g.id === doc.groupId && !g.removedByPeer);
      if (grp) {
        for (const fid of grp.memberFriendIds) targetFriendIds.add(fid);
      }
    }
  }

  if (Array.isArray(doc.grants)) {
    for (const grant of doc.grants) {
      if (grant.targetKind === "friend" && grant.targetId) {
        const matched = snap.friends.find(
          (f) =>
            f.id === grant.targetId ||
            (normalizeRawNodeId(grant.targetId) &&
              normalizeRawNodeId(f.irohNodeId) === normalizeRawNodeId(grant.targetId)),
        );
        if (matched) targetFriendIds.add(matched.id);
      } else if (grant.targetKind === "project" && grant.targetId) {
        const proj = snap.projects.find((p) => p.id === grant.targetId);
        if (proj) {
          for (const fid of proj.memberFriendIds) targetFriendIds.add(fid);
        }
      } else if ((grant.targetKind as string) === "group" && grant.targetId) {
        const grp = snap.groups.find((g) => g.id === grant.targetId && !g.removedByPeer);
        if (grp) {
          for (const fid of grp.memberFriendIds) targetFriendIds.add(fid);
        }
      }
    }
  }

  if (doc.ownerId || doc.ownerNodeId) {
    const ownerNodeRaw = normalizeRawNodeId(doc.ownerNodeId ?? "");
    const ownerFriend = snap.friends.find(
      (f) =>
        f.id === doc.ownerId ||
        (Boolean(ownerNodeRaw) && normalizeRawNodeId(f.irohNodeId) === ownerNodeRaw),
    );
    if (ownerFriend) targetFriendIds.add(ownerFriend.id);
  }

  return Array.from(targetFriendIds).filter((fid) => {
    const f = snap.friends.find((x) => x.id === fid);
    return Boolean(f && !f.removedByPeer && f.status !== "pending_in" && f.status !== "pending_out");
  });
}

function serializeCustomPermissionsForP2p(
  customPermissions: TeamCustomPermission[] | undefined,
  myNodeId: string,
  friends: Friend[],
  myId: string,
): TeamCustomPermission[] | undefined {
  if (!Array.isArray(customPermissions)) return undefined;
  const myRaw = normalizeRawNodeId(myNodeId);
  const myCanonical = myRaw ? `iroh://${myRaw}` : myNodeId;
  return customPermissions.map((rule) => {
    let serializedOverrides: Record<string, "allow" | "confirm" | "deny"> | undefined;
    if (rule.memberOverrides && typeof rule.memberOverrides === "object") {
      serializedOverrides = {};
      for (const [k, policy] of Object.entries(rule.memberOverrides)) {
        if (policy !== "allow" && policy !== "confirm" && policy !== "deny") continue;
        if (k === "me" || k === myId || k === "u_me") {
          if (myCanonical) serializedOverrides[myCanonical] = policy;
        } else {
          const fr = friends.find(
            (f) => f.id === k || (normalizeRawNodeId(k) && normalizeRawNodeId(f.irohNodeId) === normalizeRawNodeId(k)),
          );
          const frRaw = fr ? normalizeRawNodeId(fr.irohNodeId) : normalizeRawNodeId(k);
          serializedOverrides[frRaw ? `iroh://${frRaw}` : k] = policy;
        }
      }
    }
    return {
      id: rule.id,
      name: rule.name,
      ...(rule.description ? { description: rule.description } : {}),
      defaultPolicy: rule.defaultPolicy,
      ...(serializedOverrides ? { memberOverrides: serializedOverrides } : {}),
      createdAt: rule.createdAt,
    };
  });
}

function localizeCustomPermissionsFromP2p(
  rawCustomPermissions: unknown,
  myNodeId: string | undefined,
  friends: Friend[],
  senderRawId: string,
): TeamCustomPermission[] | undefined {
  if (!Array.isArray(rawCustomPermissions)) return undefined;
  const myRaw = normalizeRawNodeId(myNodeId ?? "");
  const out: TeamCustomPermission[] = [];
  for (const item of rawCustomPermissions) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Partial<TeamCustomPermission>;
    const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : "";
    const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : "";
    if (!id || !name) continue;
    const defaultPolicy: "allow" | "confirm" | "deny" =
      rec.defaultPolicy === "allow" || rec.defaultPolicy === "deny" ? rec.defaultPolicy : "confirm";
    let localizedOverrides: Record<string, "allow" | "confirm" | "deny"> | undefined;
    if (rec.memberOverrides && typeof rec.memberOverrides === "object") {
      localizedOverrides = {};
      for (const [k, policy] of Object.entries(rec.memberOverrides)) {
        if (policy !== "allow" && policy !== "confirm" && policy !== "deny") continue;
        const kRaw = normalizeRawNodeId(k);
        if (kRaw && myRaw && kRaw === myRaw) {
          localizedOverrides["me"] = policy;
        } else if (k === "me" && senderRawId) {
          const senderFr = friends.find((f) => normalizeRawNodeId(f.irohNodeId) === senderRawId);
          localizedOverrides[senderFr ? senderFr.id : `iroh://${senderRawId}`] = policy;
        } else if (kRaw) {
          const fr = friends.find((f) => normalizeRawNodeId(f.irohNodeId) === kRaw);
          localizedOverrides[fr ? fr.id : `iroh://${kRaw}`] = policy;
        } else {
          localizedOverrides[k] = policy;
        }
      }
    }
    out.push({
      id,
      name,
      ...(typeof rec.description === "string" && rec.description.trim() ? { description: rec.description.trim() } : {}),
      defaultPolicy,
      ...(localizedOverrides ? { memberOverrides: localizedOverrides } : {}),
      createdAt: typeof rec.createdAt === "number" && Number.isFinite(rec.createdAt) ? rec.createdAt : Date.now(),
    });
  }
  return out;
}

function sanitizeDocForP2p(
  doc: DocItem,
  snap?: ReturnType<ThreePaceStore["getSnapshot"]>,
  targetFriend?: Friend,
): Partial<DocItem> {
  let canonicalOwnerId = doc.ownerId;
  let canonicalOwnerNodeId: string | null = null;

  if (snap) {
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const myCanonicalNode = myRawId ? `iroh://${myRawId}` : (snap.me.irohNodeId || "");
    const existingOwnerNodeRaw = normalizeRawNodeId(doc.ownerNodeId ?? "");
    const ownerIdRaw = normalizeRawNodeId(doc.ownerId ?? "");

    if (existingOwnerNodeRaw) {
      canonicalOwnerNodeId = `iroh://${existingOwnerNodeRaw}`;
      canonicalOwnerId = canonicalOwnerNodeId;
    } else if (
      !doc.isRemoteShared &&
      (doc.ownerId === snap.me.id ||
        doc.ownerId === "me" ||
        doc.ownerId === "u_me" ||
        (myRawId && ownerIdRaw === myRawId))
    ) {
      if (myCanonicalNode) {
        canonicalOwnerNodeId = myCanonicalNode;
        canonicalOwnerId = myCanonicalNode;
      }
    } else {
      const matchedFriend = snap.friends.find(
        (f) => f.id === doc.ownerId || (ownerIdRaw && normalizeRawNodeId(f.irohNodeId) === ownerIdRaw),
      );
      if (matchedFriend?.irohNodeId) {
        const friendRaw = normalizeRawNodeId(matchedFriend.irohNodeId);
        if (friendRaw) {
          canonicalOwnerNodeId = `iroh://${friendRaw}`;
          canonicalOwnerId = canonicalOwnerNodeId;
        }
      } else if (doc.ownerId?.startsWith("iroh://") && ownerIdRaw) {
        canonicalOwnerNodeId = `iroh://${ownerIdRaw}`;
        canonicalOwnerId = canonicalOwnerNodeId;
      }
    }
  } else if (doc.ownerNodeId) {
    const raw = normalizeRawNodeId(doc.ownerNodeId);
    if (raw) {
      canonicalOwnerNodeId = `iroh://${raw}`;
      canonicalOwnerId = canonicalOwnerNodeId;
    }
  }

  // Include only recipient-scoped friend grants (canonicalized to target's node ID)
  // so 1:1 shared docs preserve explicit read/write permissions without leaking other peers.
  const scopedGrants: DocItem["grants"] = [];
  if (targetFriend && Array.isArray(doc.grants) && doc.grants.length > 0) {
    const targetRaw = normalizeRawNodeId(targetFriend.irohNodeId);
    const targetCanonicalNode = targetRaw ? `iroh://${targetRaw}` : targetFriend.irohNodeId?.trim() || "";
    if (targetCanonicalNode) {
      for (const g of doc.grants) {
        if (!g || g.targetKind !== "friend") continue;
        const gRaw = normalizeRawNodeId(g.targetId);
        const matchesTarget =
          g.targetId === targetFriend.id || (Boolean(targetRaw) && gRaw === targetRaw);
        if (!matchesTarget) continue;
        scopedGrants.push({
          id: typeof g.id === "string" && g.id.trim() ? g.id : `gr_p2p_${targetRaw.slice(0, 8)}`,
          targetKind: "friend",
          targetId: targetCanonicalNode,
          targetName: targetFriend.name,
          access: normalizeFileAccessLevel(g.access),
        });
      }
    }
  }

  return {
    id: doc.id,
    title: doc.title,
    kind: doc.kind,
    ownerId: canonicalOwnerId,
    ...(canonicalOwnerNodeId ? { ownerNodeId: canonicalOwnerNodeId } : {}),
    ownerName: doc.ownerName || snap?.me.name || "",
    ...(doc.sharedByName ?? snap?.me.name ? { sharedByName: doc.sharedByName ?? snap?.me.name } : {}),
    projectId: doc.projectId ?? null,
    groupId: doc.groupId ?? null,
    parentId: doc.parentId ?? null,
    visibility: doc.visibility === "private" ? "private" : "shared",
    grants: scopedGrants,
    content: doc.content,
    ...(doc.sheets ? { sheets: doc.sheets } : {}),
    ...(doc.boardNodes ? { boardNodes: doc.boardNodes } : {}),
    ...(doc.kind === "board" ? { boardTombstones: doc.boardTombstones ?? {} } : {}),
    ...(doc.slides ? { slides: doc.slides } : {}),
    createdBy: doc.createdBy,
    createdByBotId: doc.createdByBotId ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function sanitizeMiniAppForP2p(
  app: MiniAppItem,
  snapOrMeName?: ReturnType<ThreePaceStore["getSnapshot"]> | string,
  targetFriend?: Friend,
): Partial<MiniAppItem> & { ownerId?: string | null; ownerFriendId?: string | null; ownerNodeId?: string | null } {
  const snap = typeof snapOrMeName === "object" && snapOrMeName !== null ? snapOrMeName : undefined;
  const meName = typeof snapOrMeName === "string" ? snapOrMeName : snap?.me.name;
  const appWithOwner = app as MiniAppItem & {
    ownerId?: string | null;
    ownerFriendId?: string | null;
    ownerNodeId?: string | null;
  };

  let canonicalOwnerId: string | null = appWithOwner.ownerId ?? null;
  let canonicalOwnerNodeId: string | null = null;
  const existingOwnerNodeRaw = normalizeRawNodeId(appWithOwner.ownerNodeId ?? "");
  const ownerIdRaw = normalizeRawNodeId(appWithOwner.ownerId ?? "");

  if (snap) {
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const myCanonicalNode = myRawId ? `iroh://${myRawId}` : (snap.me.irohNodeId || "");
    if (existingOwnerNodeRaw) {
      canonicalOwnerNodeId = `iroh://${existingOwnerNodeRaw}`;
      canonicalOwnerId = canonicalOwnerNodeId;
    } else if (
      (!appWithOwner.ownerFriendId || appWithOwner.ownerFriendId === snap.me.id) &&
      (!appWithOwner.ownerId ||
        appWithOwner.ownerId === snap.me.id ||
        appWithOwner.ownerId === "me" ||
        appWithOwner.ownerId === "u_me" ||
        (myRawId && ownerIdRaw === myRawId))
    ) {
      if (myCanonicalNode) {
        canonicalOwnerNodeId = myCanonicalNode;
        canonicalOwnerId = myCanonicalNode;
      }
    } else {
      const matchedFriend = snap.friends.find(
        (f) =>
          f.id === appWithOwner.ownerFriendId ||
          f.id === appWithOwner.ownerId ||
          (ownerIdRaw && normalizeRawNodeId(f.irohNodeId) === ownerIdRaw),
      );
      if (matchedFriend?.irohNodeId) {
        const friendRaw = normalizeRawNodeId(matchedFriend.irohNodeId);
        if (friendRaw) {
          canonicalOwnerNodeId = `iroh://${friendRaw}`;
          canonicalOwnerId = canonicalOwnerNodeId;
        }
      } else if (appWithOwner.ownerId?.startsWith("iroh://") && ownerIdRaw) {
        canonicalOwnerNodeId = `iroh://${ownerIdRaw}`;
        canonicalOwnerId = canonicalOwnerNodeId;
      }
    }
  } else if (existingOwnerNodeRaw) {
    canonicalOwnerNodeId = `iroh://${existingOwnerNodeRaw}`;
    canonicalOwnerId = canonicalOwnerNodeId;
  }

  // Canonicalize recipient-scoped friend grants (mirroring sanitizeDocForP2p) so admin/maintainer/viewer peers receive grants cleanly
  const scopedGrants: NonNullable<MiniAppItem["accessGrants"]> = [];
  if (targetFriend && Array.isArray(app.accessGrants) && app.accessGrants.length > 0) {
    const targetRaw = normalizeRawNodeId(targetFriend.irohNodeId);
    const targetCanonicalNode = targetRaw ? `iroh://${targetRaw}` : targetFriend.irohNodeId?.trim() || "";
    const myRawId = snap ? normalizeRawNodeId(snap.me.irohNodeId) : "";
    const myCanonicalNode = myRawId ? `iroh://${myRawId}` : (snap?.me.irohNodeId?.trim() || "");
    const targetIsNewOwner = Boolean(
      targetRaw && canonicalOwnerNodeId && normalizeRawNodeId(canonicalOwnerNodeId) === targetRaw,
    );
    for (const g of app.accessGrants) {
      if (!g || g.targetKind !== "friend") continue;
      const gRaw = normalizeRawNodeId(g.targetId);
      const matchesTarget =
        Boolean(targetCanonicalNode) &&
        (g.targetId === targetFriend.id || (Boolean(targetRaw) && gRaw === targetRaw));
      if (matchesTarget) {
        scopedGrants.push({
          id: typeof g.id === "string" && g.id.trim() ? g.id : `gr_p2p_${targetRaw.slice(0, 8)}`,
          targetKind: "friend",
          targetId: targetCanonicalNode,
          targetName: targetFriend.name,
          access: normalizeFileAccessLevel(g.access),
        });
        continue;
      }
      if (
        targetIsNewOwner &&
        snap &&
        myCanonicalNode &&
        (g.targetId === snap.me.id || g.targetId === "me" || (Boolean(myRawId) && gRaw === myRawId))
      ) {
        scopedGrants.push({
          id: typeof g.id === "string" && g.id.trim() ? g.id : `gr_p2p_${myRawId.slice(0, 8)}`,
          targetKind: "friend",
          targetId: myCanonicalNode,
          targetName: snap.me.name,
          access: normalizeFileAccessLevel(g.access),
        });
      }
    }
  }

  return {
    id: app.id,
    name: app.name,
    description: app.description,
    kind: app.kind,
    ...(app.url ? { url: app.url } : {}),
    ...(app.htmlContent !== undefined ? { htmlContent: app.htmlContent } : {}),
    projectId: app.projectId ?? null,
    ...(app.appKind ? { appKind: app.appKind } : {}),
    ...(app.iconMode ? { iconMode: app.iconMode } : {}),
    ...(app.iconPreset ? { iconPreset: app.iconPreset } : {}),
    ...(app.cachedIconDataUrl ? { cachedIconDataUrl: app.cachedIconDataUrl } : {}),
    readDefaultAllow: app.readDefaultAllow,
    writeRequiresConfirmCard: app.writeRequiresConfirmCard,
    ...(app.permissions ? { permissions: { ...app.permissions } } : {}),
    visibility: app.visibility === "private" ? "private" : "shared",
    accessGrants: scopedGrants,
    ...(app.ownerName || meName ? { ownerName: app.ownerName || meName } : {}),
    ...(app.sharedByName || meName ? { sharedByName: app.sharedByName || meName } : {}),
    ...(canonicalOwnerId ? { ownerId: canonicalOwnerId } : {}),
    ...(canonicalOwnerNodeId ? { ownerNodeId: canonicalOwnerNodeId } : {}),
    ...(app.stateData && typeof app.stateData === "object" && !Array.isArray(app.stateData)
      ? { stateData: structuredClone(app.stateData) }
      : {}),
    ...(typeof app.stateUpdatedAt === "number" && Number.isFinite(app.stateUpdatedAt)
      ? { stateUpdatedAt: app.stateUpdatedAt }
      : {}),
    sessionSignedIn: false,
    updatedAt: app.updatedAt,
  };
}

interface UpsertIncomingDocOptions {
  senderFriend: Friend;
  senderRawNodeId: string;
  inviteScope?: {
    projectId?: string | null;
    groupId?: string | null;
  };
  docTombstones?: Record<string, number>;
}

export function upsertIncomingDocIntoSnapshot(
  snap: ReturnType<ThreePaceStore["getSnapshot"]>,
  raw: unknown,
  fallbackProjectId: string | null,
  fallbackGroupId: string | null,
  now: number,
  opts?: UpsertIncomingDocOptions,
): DocItem | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<DocItem>;
  const id = typeof item.id === "string" ? item.id.trim() : "";
  const title = typeof item.title === "string" ? item.title.trim() : "";
  if (!id || !title) return null;

  const explicitProjectId = typeof item.projectId === "string" && item.projectId.trim() ? item.projectId.trim() : null;
  const explicitGroupId = typeof item.groupId === "string" && item.groupId.trim() ? item.groupId.trim() : null;
  const projectId = explicitProjectId ?? fallbackProjectId;
  const groupId = explicitGroupId ?? fallbackGroupId;

  // Strict privacy & scope enforcement for group/project invites
  if (opts?.inviteScope) {
    if (item.visibility === "private") return null;
    const scopeGroupId = opts.inviteScope.groupId ?? null;
    const scopeProjectId = opts.inviteScope.projectId ?? null;
    if (scopeGroupId) {
      if (explicitGroupId && explicitGroupId !== scopeGroupId) return null;
      if (explicitProjectId && scopeProjectId && explicitProjectId !== scopeProjectId) return null;
      const inGroupScope =
        groupId === scopeGroupId || (!explicitGroupId && Boolean(scopeProjectId && projectId === scopeProjectId));
      if (!inGroupScope) return null;
    } else if (scopeProjectId) {
      if (explicitGroupId) return null;
      if (explicitProjectId && explicitProjectId !== scopeProjectId) return null;
      if (projectId !== scopeProjectId) return null;
    }
  }

  const validKinds = new Set<DocItem["kind"]>(["doc", "sheet", "pdf", "pdf_template", "board", "slide", "design", "code", "media", "file", "folder"]);
  const kind: DocItem["kind"] = validKinds.has(item.kind as DocItem["kind"]) ? (item.kind as DocItem["kind"]) : "doc";
  const updatedAt = typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : now;

  const tombstoneAt = opts?.docTombstones?.[id];
  if (typeof tombstoneAt === "number" && Number.isFinite(tombstoneAt) && updatedAt <= tombstoneAt) {
    return null;
  }

  const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
  const incomingSelfGrants: DocItem["grants"] = [];
  if (Array.isArray(item.grants) && item.grants.length > 0 && myRawId) {
    for (const g of item.grants) {
      if (!g || typeof g !== "object" || g.targetKind !== "friend") continue;
      const gRaw = normalizeRawNodeId(g.targetId);
      if (!gRaw || gRaw !== myRawId) continue;
      incomingSelfGrants.push({
        id: typeof g.id === "string" && g.id.trim() ? g.id : `gr_p2p_${myRawId.slice(0, 8)}`,
        targetKind: "friend",
        targetId: snap.me.id,
        targetName: snap.me.name,
        access: normalizeFileAccessLevel(g.access),
      });
    }
  }

  const existing = snap.docs.find((d) => d.id === id);
  if (existing) {
    // Enforce write authorization before mutating an existing doc (never overwrite a local owner's doc without permission)
    if (opts?.senderFriend) {
      if (!canPeerWriteExistingDoc(snap, existing, opts.senderFriend, opts.senderRawNodeId)) {
        return null;
      }
    }
    // Track 4 · board: merge the board per element (with delete records) BEFORE the whole-doc clock gate, so an
    // older snapshot still contributes its element edits and replicas converge in any arrival order.
    const board =
      existing.kind === "board" && kind === "board" ? mergeIncomingBoard(existing, { boardNodes: item.boardNodes, boardTombstones: item.boardTombstones, updatedAt }) : null;
    if (board) {
      existing.boardNodes = board.boardNodes;
      existing.boardTombstones = board.boardTombstones;
    }
    if (typeof existing.updatedAt === "number" && Number.isFinite(existing.updatedAt) && updatedAt < existing.updatedAt) {
      return board ? existing : null;
    }
    existing.title = title;
    existing.kind = kind;
    existing.projectId = projectId;
    existing.groupId = groupId;
    // Preserve existing private visibility instead of blindly flipping private docs to "shared"
    if (existing.visibility !== "private" && (item.visibility === "private" || item.visibility === "shared")) {
      existing.visibility = item.visibility;
    }
    // Only accept grant/ownership updates from the verified doc owner or admin collaborator
    if (opts?.senderFriend) {
      const existingOwnerNodeRaw = normalizeRawNodeId(existing.ownerNodeId ?? "");
      const existingOwnerIdRaw = normalizeRawNodeId(existing.ownerId ?? "");
      const senderIsDocOwner =
        existing.ownerId === opts.senderFriend.id ||
        (Boolean(existingOwnerNodeRaw) && existingOwnerNodeRaw === opts.senderRawNodeId) ||
        (Boolean(existingOwnerIdRaw) && existingOwnerIdRaw === opts.senderRawNodeId);
      const senderIsDocAdmin = (existing.grants ?? []).some(
        (g) =>
          g.targetKind === "friend" &&
          canFileAccessManage(g.access) &&
          (g.targetId === opts.senderFriend.id ||
            (Boolean(opts.senderRawNodeId) && normalizeRawNodeId(g.targetId) === opts.senderRawNodeId)),
      );
      if ((senderIsDocOwner || senderIsDocAdmin) && Array.isArray(item.grants)) {
        existing.grants = incomingSelfGrants;
      }
      if (senderIsDocOwner && typeof item.ownerNodeId === "string" && item.ownerNodeId.trim()) {
        const nextOwnerRaw = normalizeRawNodeId(item.ownerNodeId);
        if (nextOwnerRaw && nextOwnerRaw !== existingOwnerNodeRaw) {
          if (myRawId && nextOwnerRaw === myRawId) {
            existing.ownerId = snap.me.id;
            existing.ownerName = snap.me.name;
            existing.ownerNodeId = `iroh://${myRawId}`;
            existing.isRemoteShared = false;
          } else {
            const matchedFriend = snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === nextOwnerRaw);
            existing.ownerId = matchedFriend?.id ?? `iroh://${nextOwnerRaw}`;
            existing.ownerName = matchedFriend?.name ?? (typeof item.ownerName === "string" ? item.ownerName : existing.ownerName);
            existing.ownerNodeId = `iroh://${nextOwnerRaw}`;
            existing.isRemoteShared = true;
          }
        }
      }
      const existingOwnedByMe =
        existing.ownerId === "me" ||
        existing.ownerId === snap.me.id ||
        existing.ownerId === "u_me" ||
        (Boolean(myRawId) && normalizeRawNodeId(existing.ownerNodeId ?? "") === myRawId) ||
        !existing.isRemoteShared;
      if (existingOwnedByMe) {
        delete existing.sharedByName;
        delete existing.sharedByFriendId;
      } else {
        if (!existing.sharedByName) existing.sharedByName = opts.senderFriend.name;
        if (!existing.sharedByFriendId) existing.sharedByFriendId = opts.senderFriend.id;
      }
    }
    if (Object.prototype.hasOwnProperty.call(item, "parentId")) {
      existing.parentId =
        typeof item.parentId === "string" && item.parentId.trim() ? item.parentId.trim() : null;
    }
    if (typeof item.content === "string") existing.content = item.content;
    if (Array.isArray(item.sheets)) existing.sheets = item.sheets;
    if (Array.isArray(item.boardNodes) && existing.kind !== "board") existing.boardNodes = item.boardNodes; // boards: merged above
    if (Array.isArray(item.slides)) existing.slides = item.slides;
    existing.updatedAt = Math.max(existing.updatedAt, updatedAt);
    return existing;
  }

  const rawIncomingOwnerNode =
    normalizeRawNodeId(item.ownerNodeId ?? "") ||
    (typeof item.ownerId === "string" && item.ownerId.trim().startsWith("iroh://")
      ? normalizeRawNodeId(item.ownerId)
      : "");
  const isActuallyMyDoc = Boolean(myRawId && rawIncomingOwnerNode && rawIncomingOwnerNode === myRawId);

  let resolvedOwnerId: string;
  let resolvedOwnerNodeId: string | null;
  let isRemoteShared: boolean;

  if (isActuallyMyDoc) {
    resolvedOwnerId = snap.me.id;
    resolvedOwnerNodeId = `iroh://${myRawId}`;
    isRemoteShared = false;
  } else {
    isRemoteShared = true;
    const ownerNodeRaw = rawIncomingOwnerNode || opts?.senderRawNodeId || "";
    resolvedOwnerNodeId = ownerNodeRaw ? `iroh://${ownerNodeRaw}` : null;
    const matchedOwnerFriend = ownerNodeRaw
      ? snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === ownerNodeRaw)
      : undefined;
    const rawOwnerIdStr = typeof item.ownerId === "string" ? item.ownerId.trim() : "";
    const isLocalSentinel =
      !rawOwnerIdStr ||
      rawOwnerIdStr === "u_me" ||
      rawOwnerIdStr === "me" ||
      rawOwnerIdStr === snap.me.id;
    if (matchedOwnerFriend) {
      resolvedOwnerId = matchedOwnerFriend.id;
    } else if (!isLocalSentinel) {
      resolvedOwnerId = rawOwnerIdStr;
    } else if (resolvedOwnerNodeId) {
      resolvedOwnerId = resolvedOwnerNodeId;
    } else {
      resolvedOwnerId = opts?.senderFriend?.id ?? "remote_peer";
    }
  }

  const created: DocItem = {
    id,
    title,
    kind,
    ownerId: resolvedOwnerId,
    ...(resolvedOwnerNodeId ? { ownerNodeId: resolvedOwnerNodeId } : {}),
    isRemoteShared,
    ownerName:
      typeof item.ownerName === "string" && item.ownerName.trim()
        ? item.ownerName.trim()
        : (opts?.senderFriend?.name || "P2P 好友"),
    ...(isActuallyMyDoc
      ? {}
      : {
          sharedByName:
            opts?.senderFriend?.name ??
            (typeof item.sharedByName === "string" && item.sharedByName.trim() ? item.sharedByName.trim() : null),
          sharedByFriendId: opts?.senderFriend?.id ?? null,
        }),
    projectId,
    groupId,
    parentId: typeof item.parentId === "string" && item.parentId.trim() ? item.parentId.trim() : null,
    visibility: item.visibility === "private" ? "private" : "shared",
    grants: isActuallyMyDoc ? [] : incomingSelfGrants,
    content: typeof item.content === "string" ? item.content : "",
    ...(Array.isArray(item.sheets) ? { sheets: item.sheets } : {}),
    ...(Array.isArray(item.boardNodes) ? { boardNodes: item.boardNodes } : {}),
    ...(kind === "board" && item.boardTombstones ? { boardTombstones: sanitizeBoardTombstones(item.boardTombstones) } : {}),
    ...(Array.isArray(item.slides) ? { slides: item.slides } : {}),
    createdBy: item.createdBy === "bot" ? "bot" : "person",
    createdByBotId: typeof item.createdByBotId === "string" ? item.createdByBotId : null,
    createdAt: typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : now,
    updatedAt,
  };
  snap.docs.unshift(created);
  return created;
}

function upsertIncomingMiniAppIntoSnapshot(
  snap: ReturnType<ThreePaceStore["getSnapshot"]>,
  raw: unknown,
  fallbackProjectId: string | null,
  now: number,
  senderFriend?: Friend | null,
  senderRawNodeId?: string,
): MiniAppItem | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<MiniAppItem> & { ownerId?: string | null; ownerFriendId?: string | null; ownerNodeId?: string | null };
  const id = typeof item.id === "string" ? item.id.trim() : "";
  const name = typeof item.name === "string" ? item.name.trim() : "";
  if (!id || !name) return null;

  const kind: MiniAppItem["kind"] = item.kind === "html" ? "html" : "url";
  const projectId = typeof item.projectId === "string" && item.projectId.trim() ? item.projectId.trim() : fallbackProjectId;
  const updatedAt = typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : now;

  const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
  const resolvedSenderRaw = normalizeRawNodeId(senderRawNodeId || senderFriend?.irohNodeId || "");
  const rawIncomingOwnerNode =
    normalizeRawNodeId(item.ownerNodeId ?? "") ||
    (typeof item.ownerId === "string" && item.ownerId.trim().startsWith("iroh://")
      ? normalizeRawNodeId(item.ownerId)
      : "");
  const incomingTargetsMeAsOwner = Boolean(myRawId && rawIncomingOwnerNode && rawIncomingOwnerNode === myRawId);

  const incomingGrants: NonNullable<MiniAppItem["accessGrants"]> = [];
  if (Array.isArray(item.accessGrants) && item.accessGrants.length > 0) {
    for (const g of item.accessGrants) {
      if (!g || typeof g !== "object" || g.targetKind !== "friend") continue;
      const gRaw = normalizeRawNodeId(g.targetId);
      if (myRawId && gRaw && gRaw === myRawId) {
        incomingGrants.push({
          id: typeof g.id === "string" && g.id.trim() ? g.id : `gr_p2p_${myRawId.slice(0, 8)}`,
          targetKind: "friend",
          targetId: snap.me.id,
          targetName: snap.me.name,
          access: normalizeFileAccessLevel(g.access),
        });
      } else if (
        incomingTargetsMeAsOwner &&
        senderFriend &&
        resolvedSenderRaw &&
        gRaw &&
        gRaw === resolvedSenderRaw
      ) {
        incomingGrants.push({
          id: typeof g.id === "string" && g.id.trim() ? g.id : `gr_p2p_${resolvedSenderRaw.slice(0, 8)}`,
          targetKind: "friend",
          targetId: senderFriend.id,
          targetName: senderFriend.name,
          access: normalizeFileAccessLevel(g.access),
        });
      }
    }
  }

  const existing = snap.miniApps.find((a) => a.id === id) as
    | (MiniAppItem & { ownerId?: string | null; ownerFriendId?: string | null; ownerNodeId?: string | null })
    | undefined;
  if (existing) {
    // Enforce write authorization before mutating an existing MiniApp
    if (senderFriend && !canPeerWriteMiniApp(snap, existing, senderFriend, resolvedSenderRaw)) {
      return null;
    }
    // Respect updatedAt LWW: ignore strictly older incoming snapshots
    if (typeof existing.updatedAt === "number" && Number.isFinite(existing.updatedAt) && updatedAt < existing.updatedAt) {
      return null;
    }
    existing.name = name;
    existing.description = typeof item.description === "string" ? item.description : existing.description;
    existing.kind = kind;
    if (typeof item.url === "string") existing.url = item.url;
    if (typeof item.htmlContent === "string") existing.htmlContent = item.htmlContent;
    existing.projectId = projectId;
    if (item.appKind) existing.appKind = item.appKind;
    if (item.iconMode) existing.iconMode = item.iconMode;
    if (item.iconPreset) existing.iconPreset = item.iconPreset;
    if (item.cachedIconDataUrl) existing.cachedIconDataUrl = item.cachedIconDataUrl;

    // Only accept ownership / grant / visibility updates from verified owner or admin collaborator
    const existingOwnerNodeRaw = normalizeRawNodeId(existing.ownerNodeId ?? "");
    const existingOwnerIdRaw = normalizeRawNodeId(existing.ownerId ?? "");
    const existingIsLocalOwner =
      (!existing.ownerFriendId || existing.ownerFriendId === snap.me.id) &&
      (!existing.ownerId ||
        existing.ownerId === snap.me.id ||
        existing.ownerId === "me" ||
        existing.ownerId === "u_me") &&
      (!existingOwnerNodeRaw || (Boolean(myRawId) && existingOwnerNodeRaw === myRawId));

    const senderIsAppOwner = Boolean(
      senderFriend &&
        !existingIsLocalOwner &&
        (existing.ownerFriendId === senderFriend.id ||
          existing.ownerId === senderFriend.id ||
          (Boolean(existingOwnerNodeRaw) && Boolean(resolvedSenderRaw) && existingOwnerNodeRaw === resolvedSenderRaw) ||
          (Boolean(existingOwnerIdRaw) && Boolean(resolvedSenderRaw) && existingOwnerIdRaw === resolvedSenderRaw)),
    );
    const senderIsAppAdmin = Boolean(
      senderFriend &&
        (existing.accessGrants ?? []).some(
          (g) =>
            g.targetKind === "friend" &&
            canFileAccessManage(g.access) &&
            (g.targetId === senderFriend.id ||
              (Boolean(resolvedSenderRaw) && normalizeRawNodeId(g.targetId) === resolvedSenderRaw)),
        ),
    );

    let transferredToMe = false;
    if (senderIsAppOwner) {
      if (rawIncomingOwnerNode && rawIncomingOwnerNode !== existingOwnerNodeRaw) {
        if (myRawId && rawIncomingOwnerNode === myRawId) {
          existing.ownerId = snap.me.id;
          existing.ownerFriendId = null;
          existing.ownerNodeId = `iroh://${myRawId}`;
          existing.ownerName = snap.me.name;
          existing.sharedByName = null;
          existing.sharedByFriendId = null;
          transferredToMe = true;
        } else {
          const matchedFriend = snap.friends.find(
            (f) => normalizeRawNodeId(f.irohNodeId) === rawIncomingOwnerNode,
          );
          existing.ownerId = matchedFriend?.id ?? `iroh://${rawIncomingOwnerNode}`;
          existing.ownerFriendId = matchedFriend?.id ?? null;
          existing.ownerNodeId = `iroh://${rawIncomingOwnerNode}`;
          existing.ownerName =
            matchedFriend?.name ??
            (typeof item.ownerName === "string" && item.ownerName.trim()
              ? item.ownerName.trim()
              : existing.ownerName);
          if (matchedFriend) {
            existing.sharedByName = matchedFriend.name;
            existing.sharedByFriendId = matchedFriend.id;
          }
        }
      } else if (typeof item.ownerName === "string" && item.ownerName.trim()) {
        existing.ownerName = item.ownerName.trim();
      }
    }

    if (senderIsAppOwner || senderIsAppAdmin) {
      if (Array.isArray(item.accessGrants)) {
        existing.accessGrants = incomingGrants;
      }
      if (item.visibility === "private" || item.visibility === "shared") {
        existing.visibility = item.visibility;
      }
    }

    if (transferredToMe || existingIsLocalOwner) {
      delete existing.sharedByName;
      delete existing.sharedByFriendId;
    } else if (senderFriend) {
      if (!existing.sharedByName) existing.sharedByName = senderFriend.name;
      if (!existing.sharedByFriendId) existing.sharedByFriendId = senderFriend.id;
    }

    if (typeof item.readDefaultAllow === "boolean") existing.readDefaultAllow = item.readDefaultAllow;
    if (typeof item.writeRequiresConfirmCard === "boolean") existing.writeRequiresConfirmCard = item.writeRequiresConfirmCard;
    if (item.permissions) existing.permissions = { ...item.permissions };
    if (item.stateData && typeof item.stateData === "object" && !Array.isArray(item.stateData)) {
      const incomingStateTs =
        typeof item.stateUpdatedAt === "number" && Number.isFinite(item.stateUpdatedAt)
          ? item.stateUpdatedAt
          : updatedAt;
      const existingStateTs =
        typeof existing.stateUpdatedAt === "number" && Number.isFinite(existing.stateUpdatedAt)
          ? existing.stateUpdatedAt
          : 0;
      if (incomingStateTs >= existingStateTs) {
        existing.stateData = structuredClone(item.stateData as Record<string, unknown>);
        existing.stateUpdatedAt = incomingStateTs;
      }
    }
    existing.updatedAt = Math.max(existing.updatedAt, updatedAt);
    return existing;
  }

  let resolvedOwnerId: string | null = null;
  let resolvedOwnerFriendId: string | null = null;
  let resolvedOwnerNodeId: string | null = null;
  let resolvedOwnerName: string | null = null;
  let resolvedSharedByName: string | null = null;
  let resolvedSharedByFriendId: string | null = null;

  if (incomingTargetsMeAsOwner) {
    resolvedOwnerId = snap.me.id;
    resolvedOwnerFriendId = null;
    resolvedOwnerNodeId = `iroh://${myRawId}`;
    resolvedOwnerName = snap.me.name;
    resolvedSharedByName = null;
    resolvedSharedByFriendId = null;
  } else {
    const ownerNodeRaw = rawIncomingOwnerNode || resolvedSenderRaw || "";
    resolvedOwnerNodeId = ownerNodeRaw ? `iroh://${ownerNodeRaw}` : null;
    const matchedOwnerFriend = ownerNodeRaw
      ? snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === ownerNodeRaw)
      : undefined;
    resolvedOwnerId = matchedOwnerFriend?.id ?? resolvedOwnerNodeId ?? senderFriend?.id ?? null;
    resolvedOwnerFriendId = matchedOwnerFriend?.id ?? senderFriend?.id ?? null;
    resolvedOwnerName =
      typeof item.ownerName === "string" && item.ownerName.trim()
        ? item.ownerName.trim()
        : (matchedOwnerFriend?.name ?? senderFriend?.name ?? null);
    resolvedSharedByName =
      senderFriend?.name ??
      (typeof item.sharedByName === "string" && item.sharedByName.trim() ? item.sharedByName.trim() : null);
    resolvedSharedByFriendId = senderFriend?.id ?? null;
  }

  const created: MiniAppItem & { ownerId?: string | null; ownerFriendId?: string | null; ownerNodeId?: string | null } = {
    id,
    name,
    description: typeof item.description === "string" ? item.description : "",
    kind,
    ...(typeof item.url === "string" ? { url: item.url } : {}),
    ...(typeof item.htmlContent === "string" ? { htmlContent: item.htmlContent } : {}),
    projectId,
    ...(item.appKind ? { appKind: item.appKind } : {}),
    ...(item.iconMode ? { iconMode: item.iconMode } : {}),
    ...(item.iconPreset ? { iconPreset: item.iconPreset } : {}),
    ...(item.cachedIconDataUrl ? { cachedIconDataUrl: item.cachedIconDataUrl } : {}),
    readDefaultAllow: typeof item.readDefaultAllow === "boolean" ? item.readDefaultAllow : true,
    writeRequiresConfirmCard: typeof item.writeRequiresConfirmCard === "boolean" ? item.writeRequiresConfirmCard : true,
    ...(item.permissions ? { permissions: { ...item.permissions } } : {}),
    visibility: item.visibility === "private" ? "private" : "shared",
    ...(incomingGrants.length > 0 ? { accessGrants: incomingGrants } : {}),
    ...(item.stateData && typeof item.stateData === "object" && !Array.isArray(item.stateData)
      ? {
          stateData: structuredClone(item.stateData as Record<string, unknown>),
          stateUpdatedAt:
            typeof item.stateUpdatedAt === "number" && Number.isFinite(item.stateUpdatedAt)
              ? item.stateUpdatedAt
              : updatedAt,
        }
      : {}),
    sessionSignedIn: false,
    ...(resolvedOwnerId ? { ownerId: resolvedOwnerId } : {}),
    ...(resolvedOwnerFriendId ? { ownerFriendId: resolvedOwnerFriendId } : {}),
    ...(resolvedOwnerNodeId ? { ownerNodeId: resolvedOwnerNodeId } : {}),
    ownerName: resolvedOwnerName,
    sharedByName: resolvedSharedByName,
    sharedByFriendId: resolvedSharedByFriendId,
    updatedAt,
  };
  snap.miniApps.push(created);
  return created;
}

export interface P2pGroupRemovePayload {
  fromNodeId: string;
  fromName?: string;
  groupId: string;
  selfLeave?: boolean;
  action?: "kick" | "dissolve" | "leave";
}

export interface GroupSyncDispatchResult {
  ok: boolean;
  attempted: number;
  delivered: number;
  results: PushPeerDeliveryResult[];
}

export type IncomingRemoteControlSessionStatus = "pending" | "active" | "denied" | "ended";

export interface IncomingRemoteControlSession {
  sessionId: string;
  friendId: string;
  friendName: string;
  fromNodeId: string;
  status: IncomingRemoteControlSessionStatus;
  policy: "ask" | "direct";
  createdAt: number;
  approvedAt: number | null;
  lastActivityAt: number;
}

export interface RemoteControlExecutorLike {
  captureScreen: (options?: {
    display?: number;
    scale?: number;
    maxWidth?: number;
    quality?: number;
  }) => Promise<ScreenCaptureResult>;
  executeAction: (body: Record<string, unknown>) => Promise<RemoteControlActionResult>;
}

function extractHttpUrl(candidate?: string | null): string | null {
  if (!candidate) return null;
  const trimmed = candidate.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/\/+$/, "");
  const match = trimmed.match(/https?:\/\/[^\s,)]+/i);
  return match ? match[0].replace(/\/+$/, "") : null;
}

function collectOwnerAvailableModels(
  store: ThreePaceStore,
): NonNullable<Bot["ownerAvailableModels"]> {
  try {
    const engines = getEngineStatuses(store.dataDir, store);
    const seen = new Set<string>();
    const out: NonNullable<Bot["ownerAvailableModels"]> = [];
    for (const eng of engines) {
      const connected =
        eng.available ||
        eng.apiKeyConfigured ||
        Boolean(eng.accounts?.some((a) => a.authenticated || a.apiKeyConfigured));
      if (!connected) continue;
      const list =
        eng.models && eng.models.length > 0
          ? eng.models
          : eng.defaultModel
            ? [{ id: eng.defaultModel, label: eng.defaultModelLabel ?? eng.defaultModel }]
            : [];
      for (const m of list) {
        const modelId = m.id?.trim();
        if (!modelId) continue;
        const key = `${eng.engine}:${modelId.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ engine: eng.engine, model: modelId, label: m.label || modelId });
      }
    }
    return out;
  } catch {
    return [];
  }
}

function toBotProfile(
  bot: Bot,
  fallbackOwnerNodeId?: string | null,
  fallbackOwnerName?: string,
  ownerAvailableModels?: Bot["ownerAvailableModels"],
): P2pBotProfile {
  const existingOwnerNode =
    typeof bot.ownerNodeId === "string" && bot.ownerNodeId.trim() ? normalizeRawNodeId(bot.ownerNodeId) || bot.ownerNodeId.trim() : null;
  const fallbackRawNode =
    typeof fallbackOwnerNodeId === "string" && fallbackOwnerNodeId.trim()
      ? normalizeRawNodeId(fallbackOwnerNodeId) || fallbackOwnerNodeId.trim()
      : null;
  const resolvedOwnerNodeId = existingOwnerNode ?? fallbackRawNode;
  const resolvedOwnerName =
    (typeof bot.ownerName === "string" && bot.ownerName.trim() ? bot.ownerName.trim() : "") ||
    (typeof fallbackOwnerName === "string" ? fallbackOwnerName.trim() : "");
  const effectiveAvailableModels =
    !bot.isRemoteFriendBot && Array.isArray(ownerAvailableModels) && ownerAvailableModels.length > 0
      ? ownerAvailableModels
      : bot.ownerAvailableModels;
  return {
    id: bot.id,
    name: bot.name,
    title: bot.title,
    ownerId: bot.ownerId,
    ownerName: resolvedOwnerName,
    ownerNodeId: resolvedOwnerNodeId,
    ownerDeviceName: bot.ownerDeviceName,
    engine: bot.engine,
    model: bot.model,
    avatarShape: bot.avatarShape ?? null,
    avatarColor: bot.avatarColor ?? null,
    avatarUrl: bot.avatarUrl ?? null,
    mascotExpression: bot.mascotExpression ?? null,
    ...(effectiveAvailableModels && effectiveAvailableModels.length > 0
      ? { ownerAvailableModels: effectiveAvailableModels }
      : {}),
  };
}

function canonicalEnvelopePayload(env: Omit<P2pMessageEnvelope, "signature">): string {
  return [
    env.version,
    env.envelopeId,
    env.fromNodeId,
    env.threadId,
    env.message.id,
    env.message.createdAt,
    env.message.text,
  ].join("|");
}

function signEnvelopeFallback(nodeId: string, payload: string): string {
  return crypto.createHmac("sha256", nodeId || "3pace-node").update(payload, "utf8").digest("hex");
}

export class P2pSyncCoordinator {
  private readonly store: ThreePaceStore;
  private p2p?: IrohP2pEngine;
  private readonly cursors = new Map<string, PeerSyncCursor>();
  private readonly peerUrls = new Map<string, string>();
  private readonly peerHealth = new Map<string, PeerProbeHealth>();
  private readonly inFlightAttachmentFetches = new Set<string>();
  private readonly avatarCache = new Map<string, BotAvatarPayload>();
  private readonly seenMessageIds = new Set<string>();
  private readonly deletedMessageIds = new Set<string>();
  private static readonly DELETED_MESSAGE_IDS_KV_KEY = "deleted_message_ids";
  private static readonly MAX_DELETED_MESSAGE_IDS = 5000;
  private readonly pendingRequestMeta = new Map<string, { bio?: string; note?: string }>();
  private readonly incomingRemoteSessions = new Map<string, IncomingRemoteControlSession>();
  private remoteControlMgr: RemoteControlExecutorLike = new RemoteControlManager();
  private outbox: OutboxEntry[] = [];
  private readonly inFlightOutboxIds = new Set<string>();
  private docTombstones: Record<string, number> = {};
  private startupSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private backgroundTimer: ReturnType<typeof setInterval> | null = null;
  private remoteBotWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  private readonly miniAppOwnerPeerCache = new Map<string, string>();
  private readonly lastRemoteStatusAt = new Map<string, number>();
  private readonly startedAt = Date.now();
  private backgroundSyncInFlight = false;
  private lastPullAt: number | null = null;
  private deliveredCount = 0;
  private receivedCount = 0;
  private deduplicatedCount = 0;

  constructor(store: ThreePaceStore, p2p?: IrohP2pEngine) {
    this.store = store;
    this.p2p = p2p;
    this.loadCursors();
    this.loadOutbox();
    this.loadDocTombstones();
    this.loadDeletedMessageIds();
    this.hydrateSeenMessages();
    this.hydratePeerHealth();
    this.attachIrohHandler();
    registerWorkflowRemoteBotStopper(store, (botId) => this.stopRemoteBotTurn(botId));
  }

  private getDocTombstonesPath(): string {
    return path.join(this.store.dataDir, "deleted-docs.json");
  }

  private loadDocTombstones(): void {
    const filePath = this.getDocTombstonesPath();
    if (!fs.existsSync(filePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      for (const [docId, ts] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof docId === "string" && docId.trim() && typeof ts === "number" && Number.isFinite(ts) && ts > 0) {
          this.docTombstones[docId.trim()] = ts;
        }
      }
    } catch {
      // Ignore corrupt tombstone file
    }
  }

  public recordDocTombstone(docId: string, deletedAt = Date.now()): void {
    const cleanId = docId.trim();
    if (!cleanId) return;
    const ts = typeof deletedAt === "number" && Number.isFinite(deletedAt) && deletedAt > 0 ? deletedAt : Date.now();
    const prev = this.docTombstones[cleanId] ?? 0;
    if (ts >= prev) {
      this.docTombstones[cleanId] = ts;
      this.atomicWriteJson(this.getDocTombstonesPath(), this.docTombstones);
    }
  }

  /** Track 0: a doc restored from the local trash is alive again — drop its delete tombstone. */
  public clearDocTombstone(docId: string): void {
    const cleanId = docId.trim();
    if (!cleanId || !(cleanId in this.docTombstones)) return;
    delete this.docTombstones[cleanId];
    this.atomicWriteJson(this.getDocTombstonesPath(), this.docTombstones);
  }

  public getDocTombstones(): Record<string, number> {
    return { ...this.docTombstones };
  }

  private loadDeletedMessageIds(): void {
    try {
      const raw = this.store.getKv<unknown>(P2pSyncCoordinator.DELETED_MESSAGE_IDS_KV_KEY);
      if (!Array.isArray(raw)) return;
      const valid = raw.filter((id): id is string => typeof id === "string" && id.trim().length > 0);
      const slice =
        valid.length > P2pSyncCoordinator.MAX_DELETED_MESSAGE_IDS
          ? valid.slice(-P2pSyncCoordinator.MAX_DELETED_MESSAGE_IDS)
          : valid;
      for (const id of slice) {
        this.deletedMessageIds.add(id.trim());
      }
    } catch {
      // Ignore corrupt KV data
    }
  }

  public recordDeletedMessageId(messageId: string): void {
    const cleanId = messageId.trim();
    if (!cleanId) return;
    if (this.deletedMessageIds.has(cleanId)) {
      this.deletedMessageIds.delete(cleanId);
    }
    this.deletedMessageIds.add(cleanId);
    while (this.deletedMessageIds.size > P2pSyncCoordinator.MAX_DELETED_MESSAGE_IDS) {
      const oldest = this.deletedMessageIds.values().next().value;
      if (oldest !== undefined) {
        this.deletedMessageIds.delete(oldest);
      } else {
        break;
      }
    }
    try {
      this.store.setKv(P2pSyncCoordinator.DELETED_MESSAGE_IDS_KV_KEY, Array.from(this.deletedMessageIds));
    } catch {
      // Never crash on KV persistence failure
    }
  }

  public isMessageDeleted(messageId: string): boolean {
    return this.deletedMessageIds.has(messageId.trim());
  }

  public getDeletedMessageIds(): string[] {
    return Array.from(this.deletedMessageIds);
  }

  private getOutboxPath(): string {
    return path.join(this.store.dataDir, "p2p-outbox.json");
  }

  private getCursorsPath(): string {
    return path.join(this.store.dataDir, "p2p-cursors.json");
  }

  private atomicWriteJson(filePath: string, data: unknown): void {
    try {
      const dir = path.dirname(filePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`;
      fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
      fs.renameSync(tmpPath, filePath);
    } catch {
      // Ignore transient disk write failures so sync never crashes
    }
  }

  private loadCursors(): void {
    const filePath = this.getCursorsPath();
    if (!fs.existsSync(filePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
      if (!Array.isArray(parsed)) return;
      for (const raw of parsed) {
        if (!raw || typeof raw !== "object") continue;
        const c = raw as Partial<PeerSyncCursor>;
        if (typeof c.peerNodeId !== "string" || !c.peerNodeId.trim()) continue;
        const cursor: PeerSyncCursor = {
          peerNodeId: c.peerNodeId.trim(),
          peerUrl: typeof c.peerUrl === "string" && c.peerUrl.trim() ? c.peerUrl.trim() : null,
          lastPullAt: typeof c.lastPullAt === "number" && Number.isFinite(c.lastPullAt) ? c.lastPullAt : 0,
          lastPushAt: typeof c.lastPushAt === "number" && Number.isFinite(c.lastPushAt) ? c.lastPushAt : 0,
          lastSyncAt: typeof c.lastSyncAt === "number" && Number.isFinite(c.lastSyncAt) ? c.lastSyncAt : 0,
          deliveredCount: typeof c.deliveredCount === "number" && Number.isFinite(c.deliveredCount) ? c.deliveredCount : 0,
          receivedCount: typeof c.receivedCount === "number" && Number.isFinite(c.receivedCount) ? c.receivedCount : 0,
          lastError: typeof c.lastError === "string" ? c.lastError : null,
        };
        this.cursors.set(cursor.peerNodeId, cursor);
        if (cursor.peerUrl) {
          this.peerUrls.set(cursor.peerNodeId, cursor.peerUrl);
        }
      }
    } catch {
      // Ignore malformed cursor file
    }
  }

  private persistCursors(): void {
    this.atomicWriteJson(this.getCursorsPath(), Array.from(this.cursors.values()));
  }

  private loadOutbox(): void {
    const filePath = this.getOutboxPath();
    if (!fs.existsSync(filePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
      if (!Array.isArray(parsed)) return;
      const loaded: OutboxEntry[] = [];
      for (const raw of parsed) {
        if (!raw || typeof raw !== "object") continue;
        const e = raw as Partial<OutboxEntry>;
        if (
          typeof e.id !== "string" ||
          typeof e.peerNodeId !== "string" ||
          typeof e.reqPath !== "string" ||
          typeof e.dedupeKey !== "string" ||
          !e.body ||
          typeof e.body !== "object"
        ) {
          continue;
        }
        const peerRawId =
          typeof e.peerRawId === "string" && e.peerRawId.trim()
            ? e.peerRawId.trim()
            : (normalizeRawNodeId(e.peerNodeId) || e.peerNodeId.trim());
        loaded.push({
          id: e.id,
          peerNodeId: e.peerNodeId,
          peerRawId,
          reqPath: e.reqPath,
          dedupeKey: e.dedupeKey,
          body: this.sanitizeOutboxBody(e.body as Record<string, unknown>),
          attempts: typeof e.attempts === "number" && Number.isFinite(e.attempts) ? Math.max(0, e.attempts) : 1,
          nextRetryAt: typeof e.nextRetryAt === "number" && Number.isFinite(e.nextRetryAt) ? e.nextRetryAt : Date.now(),
          createdAt: typeof e.createdAt === "number" && Number.isFinite(e.createdAt) ? e.createdAt : Date.now(),
          ...(typeof e.lastError === "string" ? { lastError: e.lastError } : {}),
        });
      }
      this.outbox = loaded.slice(-MAX_OUTBOX_ENTRIES);
    } catch {
      // Ignore malformed outbox file
    }
  }

  private persistOutbox(): void {
    this.atomicWriteJson(this.getOutboxPath(), this.outbox);
  }

  /** Strips approver-only ActionCard fields from a queued body and re-signs envelopes we authored. */
  private sanitizeOutboxBody(body: Record<string, unknown>): Record<string, unknown> {
    return sanitizeQueuedP2pEnvelopeBody(body, (unsigned) => {
      const myNodeId = this.store.getSnapshot().me.irohNodeId || "iroh://local";
      // Only re-sign envelopes this node authored; relayed envelopes keep the origin signature.
      if (unsigned.fromNodeId !== myNodeId) return null;
      const canonical = canonicalEnvelopePayload(unsigned);
      return this.p2p ? this.p2p.signPayload(canonical) : signEnvelopeFallback(unsigned.fromNodeId, canonical);
    });
  }

  private enqueueOutbox(params: {
    peerNodeId: string;
    reqPath: string;
    dedupeKey: string;
    body: Record<string, unknown>;
    lastError?: string;
  }): OutboxEntry {
    params = { ...params, body: this.sanitizeOutboxBody(params.body) };
    const now = Date.now();
    const peerRawId = normalizeRawNodeId(params.peerNodeId) || params.peerNodeId.trim();
    const existing = this.outbox.find(
      (e) =>
        e.peerRawId === peerRawId &&
        e.reqPath === params.reqPath &&
        e.dedupeKey === params.dedupeKey,
    );
    if (existing) {
      existing.peerNodeId = params.peerNodeId;
      existing.body = params.body;
      existing.nextRetryAt = now + OUTBOX_BACKOFF_MS[0];
      if (params.lastError) existing.lastError = params.lastError;
      this.persistOutbox();
      return existing;
    }

    const entry: OutboxEntry = {
      id: makeId("out"),
      peerNodeId: params.peerNodeId,
      peerRawId,
      reqPath: params.reqPath,
      dedupeKey: params.dedupeKey,
      body: params.body,
      attempts: 1,
      nextRetryAt: now + OUTBOX_BACKOFF_MS[0],
      createdAt: now,
      ...(params.lastError ? { lastError: params.lastError } : {}),
    };
    this.outbox.push(entry);
    if (this.outbox.length > MAX_OUTBOX_ENTRIES) {
      this.outbox = this.outbox.slice(-MAX_OUTBOX_ENTRIES);
    }
    this.persistOutbox();
    return entry;
  }

  public getOutboxEntries(): OutboxEntry[] {
    return this.outbox.map((e) => ({ ...e }));
  }

  public async flushOutbox(targetPeerRawId?: string): Promise<OutboxFlushResult> {
    if (this.outbox.length === 0) {
      return { attempted: 0, delivered: 0, remaining: 0 };
    }
    const normalizedTarget = targetPeerRawId
      ? (normalizeRawNodeId(targetPeerRawId) || targetPeerRawId.trim())
      : null;
    const now = Date.now();
    // Prune dead-letter outbox entries so one stale/poisoned item never blocks fresh messages.
    const beforePruneLen = this.outbox.length;
    this.outbox = this.outbox.filter((entry) => {
      if (this.inFlightOutboxIds.has(entry.id)) return true;
      const ageMs = now - (entry.createdAt || 0);
      return entry.attempts < OUTBOX_MAX_ATTEMPTS && ageMs < OUTBOX_MAX_AGE_MS;
    });
    let dirty = this.outbox.length !== beforePruneLen;
    if (this.outbox.length === 0) {
      if (dirty) this.persistOutbox();
      return { attempted: 0, delivered: 0, remaining: 0 };
    }

    const candidates = this.outbox.filter((entry) => {
      if (this.inFlightOutboxIds.has(entry.id)) return false;
      if (normalizedTarget) {
        return entry.peerRawId === normalizedTarget;
      }
      return entry.nextRetryAt <= now;
    });

    if (candidates.length === 0) {
      if (dirty) this.persistOutbox();
      return { attempted: 0, delivered: 0, remaining: this.outbox.length };
    }

    let attempted = 0;
    let delivered = 0;
    const deliveredIds = new Set<string>();
    const deadLetterIds = new Set<string>();
    const snap = this.store.getSnapshotReadOnly();

    for (const entry of candidates) {
      if (this.inFlightOutboxIds.has(entry.id)) continue;
      this.inFlightOutboxIds.add(entry.id);
      attempted += 1;
      try {
        const latestFriend = snap.friends.find(
          (f) => normalizeRawNodeId(f.irohNodeId) === entry.peerRawId,
        );
        const effectivePeerNodeId = latestFriend?.irohNodeId?.trim() || entry.peerNodeId;
        const peerUrl = this.resolvePeerHttpUrl(effectivePeerNodeId, latestFriend?.note);
        // Never deliver a stale queued envelope that still carries approver-only fields.
        const sanitizedBody = this.sanitizeOutboxBody(entry.body);
        if (sanitizedBody !== entry.body) {
          entry.body = sanitizedBody;
          dirty = true;
        }
        const res = await this.sendPeerRequest(
          effectivePeerNodeId,
          entry.reqPath,
          entry.body,
          { peerUrl, timeoutMs: 12_000 },
        );
        if (res.ok) {
          delivered += 1;
          deliveredIds.add(entry.id);
          dirty = true;
          if (entry.reqPath === "/api/p2p/friend-request" && res.data?.ok && latestFriend) {
            this.applyFriendRequestAck(latestFriend.id, res.data);
          }
        } else {
          entry.attempts += 1;
          entry.lastError = res.error ?? "Outbox delivery failed";
          const attemptNow = Date.now();
          if (entry.attempts >= OUTBOX_MAX_ATTEMPTS || attemptNow - (entry.createdAt || 0) >= OUTBOX_MAX_AGE_MS) {
            deadLetterIds.add(entry.id);
          } else {
            const backoffIdx = Math.min(entry.attempts - 1, OUTBOX_BACKOFF_MS.length - 1);
            const delayMs =
              entry.attempts >= 5
                ? Math.max(OUTBOX_BACKOFF_MS[backoffIdx]!, OUTBOX_OFFLINE_MIN_BACKOFF_MS)
                : OUTBOX_BACKOFF_MS[backoffIdx]!;
            entry.nextRetryAt = attemptNow + delayMs;
          }
          dirty = true;
        }
      } catch (err) {
        entry.attempts += 1;
        entry.lastError = err instanceof Error ? err.message : String(err);
        const attemptNow = Date.now();
        if (entry.attempts >= OUTBOX_MAX_ATTEMPTS || attemptNow - (entry.createdAt || 0) >= OUTBOX_MAX_AGE_MS) {
          deadLetterIds.add(entry.id);
        } else {
          const backoffIdx = Math.min(entry.attempts - 1, OUTBOX_BACKOFF_MS.length - 1);
          const delayMs =
            entry.attempts >= 5
              ? Math.max(OUTBOX_BACKOFF_MS[backoffIdx]!, OUTBOX_OFFLINE_MIN_BACKOFF_MS)
              : OUTBOX_BACKOFF_MS[backoffIdx]!;
          entry.nextRetryAt = attemptNow + delayMs;
        }
        dirty = true;
      } finally {
        this.inFlightOutboxIds.delete(entry.id);
      }
    }

    if (deliveredIds.size > 0 || deadLetterIds.size > 0) {
      this.outbox = this.outbox.filter((e) => !deliveredIds.has(e.id) && !deadLetterIds.has(e.id));
    }
    if (dirty) {
      this.persistOutbox();
    }

    return {
      attempted,
      delivered,
      remaining: this.outbox.length,
    };
  }

  public attachP2pEngine(p2p?: IrohP2pEngine): void {
    this.p2p = p2p;
    this.attachIrohHandler();
  }

  public registerPeerUrl(peerNodeId: string, httpBaseUrl: string): void {
    const clean = extractHttpUrl(httpBaseUrl);
    if (peerNodeId && clean) {
      this.peerUrls.set(peerNodeId, clean);
      const cursor = this.ensureCursor(peerNodeId);
      cursor.peerUrl = clean;
      this.persistCursors();
    }
  }

  public forgetPeer(nodeId: string, opts?: { keepFriendRemoveOutbox?: boolean }): void {
    const trimmed = (nodeId || "").trim();
    if (!trimmed) return;
    const targetRaw = normalizeRawNodeId(trimmed);
    const keepFriendRemove = opts?.keepFriendRemoveOutbox !== false;
    let cursorsChanged = false;
    for (const key of Array.from(this.cursors.keys())) {
      if (key === trimmed || (targetRaw && normalizeRawNodeId(key) === targetRaw)) {
        this.cursors.delete(key);
        cursorsChanged = true;
      }
    }
    for (const key of Array.from(this.peerUrls.keys())) {
      if (key === trimmed || (targetRaw && normalizeRawNodeId(key) === targetRaw)) {
        this.peerUrls.delete(key);
      }
    }
    if (targetRaw) {
      this.peerHealth.delete(targetRaw);
    }
    this.peerHealth.delete(trimmed);
    const prevOutboxLen = this.outbox.length;
    this.outbox = this.outbox.filter((e) => {
      const matchesPeer = e.peerNodeId === trimmed || Boolean(targetRaw && e.peerRawId === targetRaw);
      if (!matchesPeer) return true;
      if (keepFriendRemove && e.reqPath === "/api/p2p/friend-remove") return true;
      return false;
    });
    if (cursorsChanged) this.persistCursors();
    if (this.outbox.length !== prevOutboxLen) this.persistOutbox();
  }

  private hydrateSeenMessages(): void {
    const snap = this.store.getSnapshot();
    for (const msgs of Object.values(snap.messagesByThread)) {
      for (const m of msgs) {
        if (m?.id) this.seenMessageIds.add(m.id);
      }
    }
  }

  private hydratePeerHealth(): void {
    const snap = this.store.getSnapshot();
    for (const f of snap.friends) {
      if (f.removedByPeer) continue;
      const rawId = normalizeRawNodeId(f.irohNodeId) || f.irohNodeId?.trim();
      if (!rawId) continue;
      if (!this.peerHealth.has(rawId)) {
        this.peerHealth.set(rawId, {
          consecutiveFailures: 0,
          lastSeenAt: typeof f.lastSeenAt === "number" && Number.isFinite(f.lastSeenAt) ? f.lastSeenAt : null,
          lastProbeAt: null,
        });
      }
    }
  }

  private getOrCreatePeerHealth(rawId: string): PeerProbeHealth {
    let h = this.peerHealth.get(rawId);
    if (!h) {
      const friend = this.store
        .getSnapshot()
        .friends.find((f) => normalizeRawNodeId(f.irohNodeId) === rawId && !f.removedByPeer);
      h = {
        consecutiveFailures: 0,
        lastSeenAt:
          friend && typeof friend.lastSeenAt === "number" && Number.isFinite(friend.lastSeenAt)
            ? friend.lastSeenAt
            : null,
        lastProbeAt: null,
      };
      this.peerHealth.set(rawId, h);
    }
    return h;
  }

  public getPeerHealth(peerNodeId: string): PeerProbeHealth {
    const rawId = normalizeRawNodeId(peerNodeId) || peerNodeId.trim();
    if (!rawId) return { consecutiveFailures: 0, lastSeenAt: null, lastProbeAt: null };
    return { ...this.getOrCreatePeerHealth(rawId) };
  }

  public markPeerOnline(peerNodeId: string, opts?: { skipStoreMutation?: boolean }): void {
    const trimmed = (peerNodeId || "").trim();
    if (!trimmed) return;
    const rawId = normalizeRawNodeId(trimmed) || trimmed;
    const snap = this.store.getSnapshot();
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    if (myRawId && rawId === myRawId) return;

    const now = Date.now();
    const health = this.getOrCreatePeerHealth(rawId);
    health.consecutiveFailures = 0;
    health.lastSeenAt = now;
    health.lastProbeAt = now;

    for (const cursor of this.cursors.values()) {
      const cRaw = normalizeRawNodeId(cursor.peerNodeId) || cursor.peerNodeId.trim();
      if (cRaw === rawId) {
        cursor.lastSeenAt = now;
        cursor.lastProbeAt = now;
        cursor.consecutiveFailures = 0;
        cursor.lastError = null;
      }
    }

    if (opts?.skipStoreMutation) return;

    const friend = snap.friends.find(
      (f) => normalizeRawNodeId(f.irohNodeId) === rawId && !f.removedByPeer,
    );
    if (!friend || friend.status === "pending_in" || friend.status === "pending_out") {
      return;
    }

    this.store.mutate("p2p_peer_online", (draft) => {
      const target = draft.friends.find((x) => x.id === friend.id);
      if (
        target &&
        !target.removedByPeer &&
        target.status !== "pending_in" &&
        target.status !== "pending_out"
      ) {
        target.status = "online";
        target.lastSeenAt = now;
      }
    });
  }

  public recordPeerProbeFailure(
    peerNodeId: string,
    opts?: { isStartup?: boolean; error?: string | null },
  ): { flippedOffline: boolean; consecutiveFailures: number } {
    const trimmed = (peerNodeId || "").trim();
    if (!trimmed) return { flippedOffline: false, consecutiveFailures: 0 };
    const rawId = normalizeRawNodeId(trimmed) || trimmed;
    const snap = this.store.getSnapshot();
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    if (myRawId && rawId === myRawId) return { flippedOffline: false, consecutiveFailures: 0 };

    const now = Date.now();
    const health = this.getOrCreatePeerHealth(rawId);
    health.consecutiveFailures += 1;
    health.lastProbeAt = now;

    for (const cursor of this.cursors.values()) {
      const cRaw = normalizeRawNodeId(cursor.peerNodeId) || cursor.peerNodeId.trim();
      if (cRaw === rawId) {
        cursor.lastProbeAt = now;
        cursor.consecutiveFailures = health.consecutiveFailures;
        if (opts?.error) cursor.lastError = opts.error;
      }
    }

    const friend = snap.friends.find(
      (f) => normalizeRawNodeId(f.irohNodeId) === rawId && !f.removedByPeer,
    );
    if (!friend || friend.status === "pending_in" || friend.status === "pending_out") {
      return { flippedOffline: false, consecutiveFailures: health.consecutiveFailures };
    }

    const effectiveLastSeen =
      health.lastSeenAt ??
      (typeof friend.lastSeenAt === "number" && Number.isFinite(friend.lastSeenAt) ? friend.lastSeenAt : null);
    const isStale = effectiveLastSeen === null || now - effectiveLastSeen > PEER_STALE_MS;
    const shouldFlipOffline =
      Boolean(opts?.isStartup) ||
      health.consecutiveFailures >= PEER_OFFLINE_FAILURE_THRESHOLD ||
      isStale;

    let flippedOffline = false;
    if (shouldFlipOffline && friend.status !== "offline") {
      this.store.mutate("p2p_peer_offline", (draft) => {
        const target = draft.friends.find((x) => x.id === friend.id);
        if (
          target &&
          !target.removedByPeer &&
          target.status !== "pending_in" &&
          target.status !== "pending_out" &&
          target.status !== "offline"
        ) {
          target.status = "offline";
          flippedOffline = true;
        }
      });
    }

    return { flippedOffline, consecutiveFailures: health.consecutiveFailures };
  }

  private attachIrohHandler(): void {
    if (!this.p2p) return;
    this.p2p.setSyncHandler(async (reqPath, body, remoteNodeId) => {
      if (remoteNodeId && reqPath !== "/api/p2p/friend-remove") {
        this.markPeerOnline(remoteNodeId);
      }
      if (reqPath === "/api/p2p/profile") {
        return this.getLocalProfilePayload() as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/friend-request") {
        return this.handleIncomingFriendRequest(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/friend-accept") {
        return this.handleIncomingFriendAccept(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/friend-remove") {
        return this.handleIncomingFriendRemove(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/group-invite") {
        return this.handleIncomingGroupInvite(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/group-remove") {
        return this.handleIncomingGroupRemove(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/project-invite") {
        return this.handleIncomingProjectInvite(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/project-remove") {
        return this.handleIncomingProjectRemove(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/profile-update") {
        return this.handleIncomingProfileUpdate(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/bot-profile-update") {
        return this.handleIncomingBotProfileUpdate(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/sync/doc") {
        return this.handleIncomingDocSync(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/sync/read-receipt") {
        return this.handleIncomingReadReceipt(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/sync/typing" || body.type === "typing") {
        return this.handleIncomingTypingSignal(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/sync/bot-status") {
        return this.handleIncomingBotTurnStatus(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/sync/wakeup") {
        return this.handleIncomingWakeup(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/sync/miniapp") {
        return this.handleIncomingMiniAppSync(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/sync/miniapp-state") {
        return this.handleIncomingMiniAppStateSync(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/attachment-blob") {
        return this.handleIncomingAttachmentBlobRequest(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/miniapp-proxy") {
        return (await this.handleIncomingMiniAppProxy(body, remoteNodeId)) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/peer-file") {
        return this.handleIncomingPeerFileRequest(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/sync/envelope") {
        const envelope = (body.envelope ?? body) as P2pMessageEnvelope;
        return this.handleIncomingEnvelope({
          ...envelope,
          fromNodeId: envelope.fromNodeId || remoteNodeId,
        }) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/sync/pull") {
        const sinceTs = typeof body.sinceTs === "number" ? body.sinceTs : Number(body.sinceTs ?? 0) || 0;
        const threadIds = Array.isArray(body.threadIds) ? body.threadIds.map(String) : undefined;
        return this.exportMissedSince(sinceTs, {
          fromNodeId: remoteNodeId,
          threadIds,
        }) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/sync/reconcile") {
        return this.handleIncomingReconcile(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/remote-control/request") {
        return this.handleIncomingRemoteControlRequest(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (
        reqPath === "/api/p2p/remote-control/session-status" ||
        reqPath.startsWith("/api/p2p/remote-control/session-status?")
      ) {
        let sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
        if (!sessionId && reqPath.includes("?")) {
          const qs = new URLSearchParams(reqPath.slice(reqPath.indexOf("?") + 1));
          sessionId = qs.get("sessionId") ?? "";
        }
        return this.handleIncomingRemoteControlStatus(
          { ...body, ...(sessionId ? { sessionId } : {}) },
          remoteNodeId,
        ) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/remote-control/screen") {
        return (await this.handleIncomingRemoteControlScreen(body, remoteNodeId)) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/remote-control/action") {
        return (await this.handleIncomingRemoteControlAction(body, remoteNodeId)) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/remote-control/end") {
        return this.handleIncomingRemoteControlEnd(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/remote-control/rtc-signal") {
        return (await this.handleIncomingRemoteControlRtcSignal(body, remoteNodeId)) as unknown as Record<
          string,
          unknown
        >;
      }
      if (reqPath === "/api/p2p/task-card-action") {
        return this.handleIncomingTaskCardAction(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/debug/bot-runtime") {
        return this.handleIncomingRemoteDebugRuntime(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/debug/bot-stop") {
        return this.handleIncomingRemoteDebugStop(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/debug/exec") {
        return (await this.handleIncomingRemoteDebugExec(body, remoteNodeId)) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/debug/processes") {
        return this.handleIncomingRemoteDebugProcesses(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/debug/server-logs") {
        return this.handleIncomingRemoteDebugServerLogs(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/debug/bot-reset") {
        return this.handleIncomingRemoteDebugBotReset(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      const avatarPrefix = "/api/p2p/avatar/";
      if (reqPath.startsWith(avatarPrefix)) {
        const botId = decodeURIComponent(reqPath.slice(avatarPrefix.length).split("?")[0] || "");
        const size = typeof body.size === "number" ? body.size : 96;
        const payload = this.getBotAvatarPayload(botId, size);
        return (payload ?? { ok: false, error: `Bot not found: ${botId}` }) as unknown as Record<string, unknown>;
      }
      return null;
    });
  }

  public getLocalProfilePayload(): P2pPeerProfilePayload {
    const snap = this.store.getSnapshotReadOnly();
    const status = this.p2p?.getStatus();
    const nodeId = status?.nodeId || snap.me.irohNodeId;
    const shareCard = status?.shareCard || nodeId;
    const publicIds = Array.isArray(snap.me.publicBotIds) ? new Set(snap.me.publicBotIds) : null;
    const matchingPublicBots = publicIds ? snap.bots.filter((b) => publicIds.has(b.id)) : [];
    const ownerAvailableModels =
      matchingPublicBots.length > 0 ? collectOwnerAvailableModels(this.store) : undefined;
    const publicBots = matchingPublicBots.map((b) =>
      toBotProfile(b, nodeId, snap.me.name, ownerAvailableModels),
    );
    return {
      ok: true,
      nodeId,
      shareCard,
      name: snap.me.name,
      bio: snap.me.bio ?? "",
      avatarUrl: snap.me.avatarUrl ?? null,
      presence: snap.me.presence ?? "online",
      appVersion: getLocalAppVersion(),
      publicBots,
    };
  }

  public async lookupPeerProfile(
    nodeCard: string,
    opts?: { peerUrl?: string | null; timeoutMs?: number },
  ): Promise<
    Partial<P2pPeerProfilePayload> & {
      ok: boolean;
      transport?: "iroh" | "http" | "none";
      error?: string;
      fallbackName?: string | null;
      profile?: {
        nodeId: string;
        name: string;
        bio: string;
        avatarUrl: string | null;
        presence: "online" | "focus" | "busy";
        appVersion?: string | null;
        online: boolean;
        publicBots: P2pBotProfile[];
      };
    }
  > {
    const trimmed = (nodeCard || "").trim();
    const parsed = parsePeerCard(trimmed);
    if (!parsed.rawNodeId) {
      return { ok: false, error: "Invalid node card" };
    }
    const snap = this.store.getSnapshot();
    const res = await this.sendPeerRequest(
      trimmed,
      "/api/p2p/profile",
      { fromNodeId: snap.me.irohNodeId },
      { peerUrl: opts?.peerUrl, timeoutMs: opts?.timeoutMs ?? 5_000 },
    );
    if (!res.ok || !res.data || res.data.ok === false) {
      const errMsg = res.error ?? (typeof res.data?.error === "string" ? res.data.error : "Peer profile lookup failed");
      this.recordPeerProbeFailure(trimmed, { error: errMsg });
      return {
        ok: false,
        transport: res.transport,
        nodeId: `iroh://${parsed.rawNodeId}`,
        fallbackName: parsed.name,
        error: errMsg,
      };
    }
    this.markPeerOnline(trimmed);
    const nodeId = typeof res.data.nodeId === "string" ? res.data.nodeId : `iroh://${parsed.rawNodeId}`;
    const shareCard = typeof res.data.shareCard === "string" ? res.data.shareCard : trimmed;
    const name =
      typeof res.data.name === "string" && res.data.name.trim()
        ? res.data.name.trim()
        : (parsed.name || "P2P 好友");
    const bio = typeof res.data.bio === "string" ? res.data.bio : "";
    const avatarUrl = typeof res.data.avatarUrl === "string" ? res.data.avatarUrl : null;
    const presence: "online" | "focus" | "busy" =
      res.data.presence === "focus" || res.data.presence === "busy" ? res.data.presence : "online";
    const appVersion = normalizeIncomingAppVersion(res.data.appVersion);
    const publicBots = Array.isArray(res.data.publicBots) ? (res.data.publicBots as P2pBotProfile[]) : [];
    return {
      ok: true,
      transport: res.transport,
      nodeId,
      shareCard,
      name,
      bio,
      avatarUrl,
      presence,
      appVersion,
      publicBots,
      profile: {
        nodeId,
        name,
        bio,
        avatarUrl,
        presence,
        appVersion,
        online: presence === "online",
        publicBots,
      },
    };
  }

  public handleIncomingFriendRequest(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): {
    ok: boolean;
    accepted?: boolean;
    pending?: boolean;
    inboxId?: string;
    nodeId?: string;
    name?: string;
    bio?: string;
    avatarUrl?: string | null;
    relayUrl?: string | null;
    directAddrs?: string[];
    error?: string;
  } {
    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const parsedInput = parsePeerCard(rawFromInput);
    const rawId = parsedInput.rawNodeId || normalizeRawNodeId(remoteNodeId);
    if (!rawId) {
      return { ok: false, error: "Invalid friend-request: missing fromNodeId" };
    }

    const fromRelayUrl =
      typeof body.fromRelayUrl === "string" && body.fromRelayUrl.trim()
        ? body.fromRelayUrl.trim()
        : parsedInput.relayUrl;
    const fromDirectAddrs = Array.isArray(body.fromDirectAddrs)
      ? body.fromDirectAddrs
          .filter((a): a is string => typeof a === "string" && a.trim().length > 0)
          .map((a) => a.trim())
      : parsedInput.directAddrs;
    const fromName =
      typeof body.fromName === "string" && body.fromName.trim()
        ? body.fromName.trim()
        : (parsedInput.name || "P2P 好友");
    const fromBio = typeof body.fromBio === "string" ? body.fromBio.trim() : "";
    const fromAvatarUrl = externalizeInlineAvatar(
      this.store.dataDir,
      typeof body.fromAvatarUrl === "string" && body.fromAvatarUrl.trim() ? body.fromAvatarUrl.trim() : null,
    );
    const fromAppVersion = normalizeIncomingAppVersion(body.fromAppVersion ?? body.appVersion);
    const greeting =
      typeof body.greeting === "string" && body.greeting.trim()
        ? body.greeting.trim()
        : typeof body.note === "string"
          ? body.note.trim()
          : "";
    const storedNodeId = mergeRelayIntoNodeId(`iroh://${rawId}`, fromRelayUrl, fromDirectAddrs);

    this.p2p?.registerPeer(`iroh://${rawId}`);

    let addedInboxItem = false;
    const outcome = this.store.mutate("p2p_friend_request_received", (snap) => {
      const now = Date.now();
      const p2pStatus = this.p2p?.getStatus();
      const existingFriend = snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === rawId);

      // Already active friends (not removedByPeer): refresh profile & relay only
      if (existingFriend && !existingFriend.removedByPeer && existingFriend.status !== "pending_in") {
        existingFriend.status = "online";
        existingFriend.lastSeenAt = now;
        this.markPeerOnline(rawFromInput || remoteNodeId || `iroh://${rawId}`, { skipStoreMutation: true });
        existingFriend.irohNodeId = mergeRelayIntoNodeId(
          existingFriend.irohNodeId || `iroh://${rawId}`,
          fromRelayUrl,
          fromDirectAddrs,
        );
        if (fromName && (!existingFriend.name || existingFriend.name === "新联系人" || existingFriend.name === "P2P 好友")) {
          existingFriend.name = fromName;
          const dm = snap.threads.find((t) => t.id === existingFriend.dmThreadId);
          if (dm) dm.title = fromName;
        }
        if (fromBio) existingFriend.bio = fromBio;
        if (fromAvatarUrl) existingFriend.avatarUrl = fromAvatarUrl;
        if (fromAppVersion) existingFriend.appVersion = fromAppVersion;
        return {
          ok: true,
          accepted: true,
          nodeId: snap.me.irohNodeId,
          name: snap.me.name,
          bio: snap.me.bio ?? "",
          avatarUrl: snap.me.avatarUrl ?? null,
          appVersion: getLocalAppVersion(),
          relayUrl: p2pStatus?.relayUrl ?? null,
          directAddrs: p2pStatus?.directAddrs ?? [],
        };
      }

      const inbox = (snap.inbox ??= []);
      let item = inbox.find(
        (entry) =>
          entry.kind === "friend_request" &&
          entry.status === "pending" &&
          normalizeRawNodeId(entry.fromNodeId) === rawId,
      );
      const bodyText = greeting || fromBio || `${fromName} 请求添加你为好友`;
      if (item) {
        item.title = `${fromName} 请求添加你为好友`;
        item.body = bodyText;
        item.fromNodeId = storedNodeId;
        item.fromName = fromName;
        if (fromAvatarUrl) item.fromAvatarUrl = fromAvatarUrl;
        if (greeting) item.greeting = greeting;
        item.read = false;
        item.createdAt = now;
      } else {
        item = {
          id: makeId("inb"),
          kind: "friend_request",
          title: `${fromName} 请求添加你为好友`,
          body: bodyText,
          fromNodeId: storedNodeId,
          fromName,
          fromAvatarUrl,
          ...(greeting ? { greeting } : {}),
          status: "pending",
          read: false,
          createdAt: now,
        };
        inbox.unshift(item);
        addedInboxItem = true;
      }

      const prevMeta = this.pendingRequestMeta.get(item.id) ?? this.pendingRequestMeta.get(rawId);
      const mergedMeta = {
        bio: fromBio || prevMeta?.bio,
        note: greeting || prevMeta?.note,
      };
      this.pendingRequestMeta.set(item.id, mergedMeta);
      this.pendingRequestMeta.set(rawId, mergedMeta);

      return {
        ok: true,
        accepted: false,
        pending: true,
        inboxId: item.id,
        nodeId: snap.me.irohNodeId,
        name: snap.me.name,
        bio: snap.me.bio ?? "",
        avatarUrl: snap.me.avatarUrl ?? null,
        relayUrl: p2pStatus?.relayUrl ?? null,
        directAddrs: p2pStatus?.directAddrs ?? [],
      };
    });

    if (addedInboxItem) {
      void notifyPairedMobiles({ kind: "inbox" }, { baseDir: this.store.dataDir }).catch(() => {});
    }

    return outcome;
  }

  public async respondInboxItem(
    inboxId: string,
    action: "accept" | "ignore" | "read",
  ): Promise<{ ok: boolean; item?: InboxItem; friend?: Friend; threadId?: string; error?: string }> {
    const tx = this.store.mutate("inbox_item_responded", (snap, helpers) => {
      const inbox = (snap.inbox ??= []);
      const item = inbox.find((x) => x.id === inboxId);
      if (!item) {
        return { ok: false as const, error: `InboxItem not found: ${inboxId}` };
      }

      if (action === "read") {
        item.read = true;
        return { ok: true as const, item };
      }

      if (action === "ignore") {
        item.status = "ignored";
        item.read = true;
        return { ok: true as const, item };
      }

      // action === "accept"
      item.status = "accepted";
      item.read = true;

      if (item.kind !== "friend_request") {
        return { ok: true as const, item };
      }

      const now = Date.now();
      const parsed = parsePeerCard(item.fromNodeId);
      const rawId = parsed.rawNodeId;
      const meta = this.pendingRequestMeta.get(item.id) ?? (rawId ? this.pendingRequestMeta.get(rawId) : undefined);

      let friend = rawId
        ? snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === rawId)
        : snap.friends.find((f) => f.irohNodeId === item.fromNodeId);

      if (!friend) {
        const id = makeId("fr");
        const dmThreadId = `thr_dm_${id}`;
        friend = {
          id,
          name: item.fromName || parsed.name || "P2P 好友",
          note: item.greeting ?? meta?.note ?? "",
          ...(meta?.bio ? { bio: meta.bio } : {}),
          avatarUrl: item.fromAvatarUrl ?? null,
          irohNodeId: item.fromNodeId,
          status: "online",
          removedByPeer: false,
          dmThreadId,
          addedAt: now,
        };
        snap.friends.push(friend);
      } else {
        friend.removedByPeer = false;
        friend.removedAt = undefined;
        friend.status = "online";
        if (item.fromName) friend.name = item.fromName;
        if (item.fromAvatarUrl !== undefined) friend.avatarUrl = item.fromAvatarUrl;
        if (meta?.bio) friend.bio = meta.bio;
        if (item.fromNodeId) {
          friend.irohNodeId = mergeRelayIntoNodeId(
            friend.irohNodeId || item.fromNodeId,
            parsed.relayUrl,
            parsed.directAddrs,
          );
        }
      }

      let thread = snap.threads.find((t) => t.id === friend!.dmThreadId);
      if (!thread) {
        thread = {
          id: friend.dmThreadId,
          kind: "friend_dm",
          targetId: friend.id,
          title: friend.name,
          subtitle: friend.note,
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "已通过好友请求",
          lastMessageAt: now,
        };
        snap.threads.push(thread);
      } else {
        thread.title = friend.name;
        thread.hidden = false;
      }

      const threadMsgs = (snap.messagesByThread[friend.dmThreadId] ??= []);
      const welcomeText = `你已通过 ${friend.name} 的好友请求，现在可以开始发消息了`;
      const dedupMsgId = `msg_fr_acc_${(rawId || friend.id).slice(0, 24)}`;
      if (!threadMsgs.some((m) => m.id === dedupMsgId || m.text === welcomeText)) {
        const msg: Message = {
          id: dedupMsgId,
          threadId: friend.dmThreadId,
          role: "system",
          kind: "text",
          text: welcomeText,
          createdAt: now,
        };
        threadMsgs.push(msg);
        this.seenMessageIds.add(msg.id);
        thread.lastMessagePreview = welcomeText;
        thread.lastMessageAt = now;
        helpers.emitMessage(msg);
      }

      return { ok: true as const, item, friend: structuredClone(friend), threadId: friend.dmThreadId };
    });

    if (!tx.ok) return tx;

    if (action === "accept" && tx.friend) {
      void this.sendFriendAccept(tx.friend).catch(() => {});
    }

    return tx;
  }

  public markAllInboxRead(): { ok: boolean; updatedCount: number } {
    return this.store.mutate("inbox_mark_all_read", (snap) => {
      let updatedCount = 0;
      for (const item of snap.inbox ?? []) {
        if (!item.read) {
          item.read = true;
          updatedCount += 1;
        }
      }
      return { ok: true, updatedCount };
    });
  }

  public async sendFriendAccept(
    friend: Friend,
    opts?: { timeoutMs?: number },
  ): Promise<{ ok: boolean; transport: "iroh" | "http" | "none"; error?: string }> {
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const peerUrl = this.resolvePeerHttpUrl(friend.irohNodeId, friend.note);
    const payload = {
      fromNodeId: snap.me.irohNodeId || status?.nodeId || "iroh://local",
      fromName: snap.me.name,
      fromBio: snap.me.bio ?? "",
      fromAvatarUrl: snap.me.avatarUrl ?? null,
      fromAppVersion: getLocalAppVersion(),
      fromRelayUrl: status?.relayUrl ?? null,
      fromDirectAddrs: status?.directAddrs ?? [],
    };
    const res = await this.sendPeerRequest(
      friend.irohNodeId,
      "/api/p2p/friend-accept",
      payload,
      { peerUrl, timeoutMs: opts?.timeoutMs ?? 5_000 },
    );
    if (!res.ok) {
      this.enqueueOutbox({
        peerNodeId: friend.irohNodeId,
        reqPath: "/api/p2p/friend-accept",
        dedupeKey: "friend-accept",
        body: payload,
        lastError: res.error,
      });
    }
    return { ok: res.ok, transport: res.transport, error: res.error };
  }

  public handleIncomingFriendAccept(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): { ok: boolean; friendId?: string; threadId?: string; error?: string } {
    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const parsedInput = parsePeerCard(rawFromInput);
    const rawId = parsedInput.rawNodeId || normalizeRawNodeId(remoteNodeId);
    if (!rawId) {
      return { ok: false, error: "Invalid friend-accept: missing fromNodeId" };
    }

    const fromRelayUrl =
      typeof body.fromRelayUrl === "string" && body.fromRelayUrl.trim()
        ? body.fromRelayUrl.trim()
        : typeof body.relayUrl === "string" && body.relayUrl.trim()
          ? body.relayUrl.trim()
          : parsedInput.relayUrl;
    const rawAddrs = Array.isArray(body.fromDirectAddrs)
      ? body.fromDirectAddrs
      : Array.isArray(body.directAddrs)
        ? body.directAddrs
        : [];
    const fromDirectAddrs = rawAddrs.length > 0
      ? rawAddrs.filter((a): a is string => typeof a === "string" && a.trim().length > 0).map((a) => a.trim())
      : parsedInput.directAddrs;
    const fromName =
      typeof body.fromName === "string" && body.fromName.trim()
        ? body.fromName.trim()
        : typeof body.name === "string" && body.name.trim()
          ? body.name.trim()
          : (parsedInput.name || "P2P 好友");
    const fromBio =
      typeof body.fromBio === "string"
        ? body.fromBio.trim()
        : typeof body.bio === "string"
          ? body.bio.trim()
          : "";
    const fromAvatarUrl = externalizeInlineAvatar(
      this.store.dataDir,
      typeof body.fromAvatarUrl === "string" && body.fromAvatarUrl.trim()
        ? body.fromAvatarUrl.trim()
        : typeof body.avatarUrl === "string" && body.avatarUrl.trim()
          ? body.avatarUrl.trim()
          : null,
    );
    const fromAppVersion = normalizeIncomingAppVersion(body.fromAppVersion ?? body.appVersion);
    const storedNodeId = mergeRelayIntoNodeId(`iroh://${rawId}`, fromRelayUrl, fromDirectAddrs);

    this.p2p?.registerPeer(`iroh://${rawId}`);

    return this.store.mutate("p2p_friend_accept_received", (snap, helpers) => {
      const now = Date.now();
      let friend = snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === rawId);
      if (!friend) {
        const id = makeId("fr");
        const dmThreadId = `thr_dm_${id}`;
        friend = {
          id,
          name: fromName,
          note: "",
          ...(fromBio ? { bio: fromBio } : {}),
          ...(fromAppVersion ? { appVersion: fromAppVersion } : {}),
          avatarUrl: fromAvatarUrl,
          irohNodeId: storedNodeId,
          status: "online",
          lastSeenAt: now,
          removedByPeer: false,
          dmThreadId,
          addedAt: now,
        };
        snap.friends.push(friend);
      } else {
        if (fromName) friend.name = fromName;
        if (fromBio) friend.bio = fromBio;
        if (fromAvatarUrl !== null) friend.avatarUrl = fromAvatarUrl;
        if (fromAppVersion) friend.appVersion = fromAppVersion;
        friend.status = "online";
        friend.lastSeenAt = now;
        friend.removedByPeer = false;
        friend.removedAt = undefined;
        friend.irohNodeId = mergeRelayIntoNodeId(
          friend.irohNodeId || `iroh://${rawId}`,
          fromRelayUrl,
          fromDirectAddrs,
        );
      }
      this.markPeerOnline(rawFromInput || remoteNodeId || `iroh://${rawId}`, { skipStoreMutation: true });

      let thread = snap.threads.find((t) => t.id === friend!.dmThreadId);
      if (!thread) {
        thread = {
          id: friend.dmThreadId,
          kind: "friend_dm",
          targetId: friend.id,
          title: friend.name,
          subtitle: friend.note,
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "对方已通过好友请求",
          lastMessageAt: now,
        };
        snap.threads.push(thread);
      } else {
        thread.title = friend.name;
        thread.hidden = false;
      }

      const threadMsgs = (snap.messagesByThread[friend.dmThreadId] ??= []);
      const welcomeText = `${friend.name} 已通过你的好友请求，现在可以开始发消息了`;
      const dedupMsgId = `msg_fr_accepted_${rawId.slice(0, 24)}`;
      if (!threadMsgs.some((m) => m.id === dedupMsgId || m.text === welcomeText)) {
        const msg: Message = {
          id: dedupMsgId,
          threadId: friend.dmThreadId,
          role: "system",
          kind: "text",
          text: welcomeText,
          createdAt: now,
        };
        threadMsgs.push(msg);
        this.seenMessageIds.add(msg.id);
        thread.unreadCount += 1;
        thread.lastMessagePreview = welcomeText;
        thread.lastMessageAt = now;
        helpers.emitMessage(msg);
      }

      return { ok: true, friendId: friend.id, threadId: friend.dmThreadId };
    });
  }

  public async sendFriendRemove(
    friend: Friend,
    opts?: { timeoutMs?: number },
  ): Promise<{ ok: boolean; transport: "iroh" | "http" | "none"; error?: string }> {
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const peerUrl = this.resolvePeerHttpUrl(friend.irohNodeId, friend.note);
    const payload = {
      fromNodeId: snap.me.irohNodeId || status?.nodeId || "iroh://local",
      fromName: snap.me.name,
    };
    const res = await this.sendPeerRequest(
      friend.irohNodeId,
      "/api/p2p/friend-remove",
      payload,
      { peerUrl, timeoutMs: opts?.timeoutMs ?? 4_000 },
    );
    if (!res.ok) {
      this.enqueueOutbox({
        peerNodeId: friend.irohNodeId,
        reqPath: "/api/p2p/friend-remove",
        dedupeKey: "friend-remove",
        body: payload,
        lastError: res.error,
      });
    }
    return { ok: res.ok, transport: res.transport, error: res.error };
  }

  public handleIncomingFriendRemove(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): { ok: boolean; removed?: boolean; friendId?: string; error?: string } {
    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const rawId = normalizeRawNodeId(rawFromInput);
    if (!rawId) {
      return { ok: false, error: "Invalid friend-remove: missing fromNodeId" };
    }

    const outcome = this.store.mutate("p2p_friend_remove_received", (snap, helpers) => {
      const friend = snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === rawId);
      if (!friend) {
        return { ok: true, removed: false };
      }

      const now = Date.now();
      friend.removedByPeer = true;
      friend.removedAt = now;
      friend.status = "offline";

      const thread = snap.threads.find((t) => t.id === friend.dmThreadId);
      const noticeText = "对方已与你解除好友关系";
      const dedupMsgId = `msg_fr_rem_${rawId.slice(0, 20)}_${Math.floor(now / 1000)}`;
      const threadMsgs = (snap.messagesByThread[friend.dmThreadId] ??= []);
      const lastMsg = threadMsgs[threadMsgs.length - 1];
      if (!lastMsg || lastMsg.text !== noticeText) {
        const msg: Message = {
          id: dedupMsgId,
          threadId: friend.dmThreadId,
          role: "system",
          kind: "text",
          text: noticeText,
          createdAt: now,
        };
        threadMsgs.push(msg);
        this.seenMessageIds.add(msg.id);
        if (thread) {
          thread.lastMessagePreview = noticeText;
          thread.lastMessageAt = now;
        }
        helpers.emitMessage(msg);
      }

      const inbox = (snap.inbox ??= []);
      inbox.unshift({
        id: makeId("inb"),
        kind: "friend_removed",
        title: `${friend.name} 已与你解除好友关系`,
        body: "历史聊天记录已保留，无法继续向对方发送消息。",
        fromNodeId: friend.irohNodeId,
        fromName: friend.name,
        fromAvatarUrl: friend.avatarUrl ?? null,
        status: "info",
        read: false,
        createdAt: now,
      });

      return { ok: true, removed: true, friendId: friend.id };
    });

    if (outcome.removed) {
      if (outcome.friendId) {
        this.endIncomingRemoteControlSessionsForFriend(outcome.friendId);
      }
      void notifyPairedMobiles({ kind: "inbox" }, { baseDir: this.store.dataDir }).catch(() => {});
    }

    return outcome;
  }

  private applyFriendRequestAck(friendId: string, response: Record<string, unknown>): void {
    const remoteName =
      typeof response.name === "string" && response.name.trim()
        ? response.name.trim()
        : null;
    const remoteBio =
      typeof response.bio === "string" && response.bio.trim()
        ? response.bio.trim()
        : null;
    const remoteAvatarUrl =
      typeof response.avatarUrl === "string" && response.avatarUrl.trim()
        ? response.avatarUrl.trim()
        : null;
    const remoteAppVersion = normalizeIncomingAppVersion(response.appVersion ?? response.fromAppVersion);
    const remoteRelayUrl =
      typeof response.relayUrl === "string" && response.relayUrl.trim()
        ? response.relayUrl.trim()
        : null;
    const remoteDirectAddrs = Array.isArray(response.directAddrs)
      ? response.directAddrs
          .filter((a): a is string => typeof a === "string" && a.trim().length > 0)
          .map((a) => a.trim())
      : null;
    const isPending = response.pending === true && response.accepted !== true;
    this.store.mutate("p2p_friend_request_ack", (s) => {
      const target = s.friends.find((f) => f.id === friendId);
      if (!target) return;
      target.removedByPeer = false;
      target.removedAt = undefined;
      target.status = isPending ? "pending_out" : "online";
      if (remoteBio) target.bio = remoteBio;
      if (remoteAvatarUrl) target.avatarUrl = remoteAvatarUrl;
      if (remoteAppVersion) target.appVersion = remoteAppVersion;
      if (remoteRelayUrl || (remoteDirectAddrs && remoteDirectAddrs.length > 0)) {
        target.irohNodeId = mergeRelayIntoNodeId(target.irohNodeId, remoteRelayUrl, remoteDirectAddrs);
      }
      if (remoteName && (!target.name || target.name === "新联系人")) {
        target.name = remoteName;
        const dm = s.threads.find((t) => t.id === target.dmThreadId);
        if (dm) dm.title = remoteName;
      }
    });
  }

  public async sendFriendRequest(
    friend: Friend,
    opts?: { timeoutMs?: number; greeting?: string; peerUrl?: string | null },
  ): Promise<{ ok: boolean; transport?: "iroh" | "http" | "none"; response?: Record<string, unknown>; error?: string }> {
    const parsed = parsePeerCard(friend.irohNodeId);
    if (!parsed.rawNodeId) {
      return { ok: false, error: `Invalid friend nodeId: ${friend.irohNodeId}` };
    }
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const greeting = typeof opts?.greeting === "string" ? opts.greeting.trim() : (friend.note ?? "");
    const payload = {
      fromNodeId: snap.me.irohNodeId,
      fromName: snap.me.name,
      fromBio: snap.me.bio ?? "",
      fromAvatarUrl: snap.me.avatarUrl ?? null,
      fromAppVersion: getLocalAppVersion(),
      greeting,
      fromRelayUrl: status?.relayUrl ?? null,
      fromDirectAddrs: status?.directAddrs ?? [],
      note: friend.note,
    };

    const peerUrl = this.resolvePeerHttpUrl(friend.irohNodeId, opts?.peerUrl ?? friend.note);
    const res = await this.sendPeerRequest(
      friend.irohNodeId,
      "/api/p2p/friend-request",
      payload,
      {
        peerUrl,
        timeoutMs: opts?.timeoutMs ?? 4_000,
      },
    );

    if (res.ok && res.data?.ok) {
      this.applyFriendRequestAck(friend.id, res.data);
    }

    const ok = Boolean(res.ok && res.data?.ok !== false);
    if (!ok) {
      this.enqueueOutbox({
        peerNodeId: friend.irohNodeId,
        reqPath: "/api/p2p/friend-request",
        dedupeKey: "friend-request",
        body: payload,
        lastError: res.error ?? "Friend request delivery failed",
      });
    }

    return {
      ok,
      transport: res.transport,
      response: res.data,
      error: res.error,
    };
  }

  private buildMemberProfilesForIds(
    snap: ReturnType<ThreePaceStore["getSnapshot"]>,
    friendIds: string[],
  ): P2pMemberProfile[] {
    const status = this.p2p?.getStatus();
    const myNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";
    const myRaw = normalizeRawNodeId(myNodeId);
    const seen = new Set<string>();
    const profiles: P2pMemberProfile[] = [];

    if (myRaw) {
      seen.add(myRaw);
      profiles.push({
        nodeId: mergeRelayIntoNodeId(`iroh://${myRaw}`, status?.relayUrl ?? null, status?.directAddrs ?? []),
        name: snap.me.name || "P2P 好友",
        avatarUrl: snap.me.avatarUrl ?? null,
        bio: snap.me.bio ?? "",
      });
    }

    for (const fid of friendIds) {
      const fr = snap.friends.find((f) => f.id === fid);
      if (!fr || fr.removedByPeer) continue;
      const nodeId = fr.irohNodeId?.trim();
      const raw = normalizeRawNodeId(nodeId);
      if (!nodeId || !raw || seen.has(raw)) continue;
      seen.add(raw);
      profiles.push({
        nodeId,
        name: fr.name || "P2P 好友",
        avatarUrl: fr.avatarUrl ?? null,
        ...(fr.bio ? { bio: fr.bio } : {}),
      });
    }
    return profiles;
  }

  private upsertMemberProfilesIntoSnapshot(
    snap: ReturnType<ThreePaceStore["getSnapshot"]>,
    rawProfiles: unknown,
    myRawId: string,
    now: number,
  ): string[] {
    if (!Array.isArray(rawProfiles)) return [];
    const memberFriendIds: string[] = [];
    for (const entry of rawProfiles) {
      if (!entry || typeof entry !== "object") continue;
      const mp = entry as Partial<P2pMemberProfile>;
      const rawNodeStr = typeof mp.nodeId === "string" ? mp.nodeId.trim() : "";
      const parsed = parsePeerCard(rawNodeStr);
      const rawId = parsed.rawNodeId;
      if (!rawId || (myRawId && rawId === myRawId)) continue;

      const memberName =
        typeof mp.name === "string" && mp.name.trim()
          ? mp.name.trim()
          : (parsed.name || `成员 ${rawId.slice(0, 8)}`);
      const memberAvatar = typeof mp.avatarUrl === "string" && mp.avatarUrl.trim() ? mp.avatarUrl.trim() : null;
      const memberBio = typeof mp.bio === "string" ? mp.bio.trim() : "";
      const storedNodeId = mergeRelayIntoNodeId(`iroh://${rawId}`, parsed.relayUrl, parsed.directAddrs);

      let friend = snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === rawId);
      if (!friend) {
        const id = makeId("fr");
        const dmThreadId = `thr_dm_${id}`;
        friend = {
          id,
          name: memberName,
          note: "",
          ...(memberBio ? { bio: memberBio } : {}),
          avatarUrl: memberAvatar,
          irohNodeId: storedNodeId,
          status: "offline",
          dmThreadId,
          addedAt: now,
        };
        snap.friends.push(friend);
        if (!snap.threads.some((t) => t.id === dmThreadId)) {
          snap.threads.push({
            id: dmThreadId,
            kind: "friend_dm",
            targetId: friend.id,
            title: friend.name,
            subtitle: "",
            pinned: false,
            hidden: true,
            unreadCount: 0,
            lastMessagePreview: "团队成员",
            lastMessageAt: now,
          });
        }
        snap.messagesByThread[dmThreadId] ??= [];
      } else {
        if (parsed.relayUrl || parsed.directAddrs.length > 0) {
          friend.irohNodeId = mergeRelayIntoNodeId(
            friend.irohNodeId || `iroh://${rawId}`,
            parsed.relayUrl,
            parsed.directAddrs,
          );
        }
        if (memberName && (!friend.name || friend.name === "新联系人" || friend.name === "P2P 好友")) {
          friend.name = memberName;
        }
        if (memberAvatar && !friend.avatarUrl) friend.avatarUrl = memberAvatar;
        if (memberBio && !friend.bio) friend.bio = memberBio;
      }

      if (!memberFriendIds.includes(friend.id)) {
        memberFriendIds.push(friend.id);
      }
    }
    return memberFriendIds;
  }

  private hasExplicitFriendDocGrant(doc: DocItem, targetFriendId?: string): boolean {
    if (!targetFriendId || !Array.isArray(doc.grants)) return false;
    return doc.grants.some((g) => g.targetKind === "friend" && g.targetId === targetFriendId);
  }

  private buildGroupInvitePayload(
    snap: ReturnType<ThreePaceStore["getSnapshot"]>,
    group: Group,
    targetFriendId?: string,
  ): P2pGroupInvitePayload {
    const status = this.p2p?.getStatus();
    const myNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";
    const project = group.projectId ? snap.projects.find((p) => p.id === group.projectId) ?? null : null;

    const sharedDocs = snap.docs
      .filter((d) => {
        // Never leak docs belonging to OTHER groups in the same project
        if (d.groupId && d.groupId !== group.id) return false;
        const inScope =
          (group.projectId && d.projectId === group.projectId && !d.groupId) ||
          d.groupId === group.id ||
          (Array.isArray(d.grants) &&
            d.grants.some(
              (g) =>
                (g.targetKind === "project" && group.projectId && g.targetId === group.projectId) ||
                ((g.targetKind as string) === "group" && g.targetId === group.id),
            ));
        if (!inScope) return false;
        // Strictly skip private docs unless the target friend has an explicit grant
        if (d.visibility === "private" && !this.hasExplicitFriendDocGrant(d, targetFriendId)) {
          return false;
        }
        return true;
      })
      .map((d) => sanitizeDocForP2p(d, snap));

    const targetFriend = targetFriendId
      ? snap.friends.find((f) => f.id === targetFriendId)
      : undefined;
    const sharedMiniApps = group.projectId
      ? snap.miniApps
          .filter((a) => {
            if (a.projectId !== group.projectId) return false;
            if (targetFriend) return canPeerReadMiniApp(snap, a, targetFriend);
            return a.visibility !== "private";
          })
          .map((a) => sanitizeMiniAppForP2p(a, snap, targetFriend))
      : [];

    const memberProfiles = this.buildMemberProfilesForIds(snap, group.memberFriendIds);
    const serializedPerms = project?.permissions
      ? serializeTeamPermissionsForP2p(project.permissions, myNodeId, snap.friends, snap.me.id)
      : undefined;
    const serializedCustomPerms = project?.customPermissions
      ? serializeCustomPermissionsForP2p(project.customPermissions, myNodeId, snap.friends, snap.me.id)
      : undefined;

    return {
      inviter: {
        nodeId: myNodeId,
        name: snap.me.name,
        relayUrl: status?.relayUrl ?? null,
        directAddrs: status?.directAddrs ?? [],
      },
      group: {
        id: group.id,
        name: group.name,
        threadId: group.threadId,
        projectId: group.projectId ?? null,
        ownerNodeId: group.ownerNodeId ?? (myNodeId || null),
        memberBotIds: [...group.memberBotIds],
        ...(Array.isArray(group.normDocs) ? { normDocs: group.normDocs } : {}),
        updatedAt: group.updatedAt ?? group.createdAt,
      },
      project: project
        ? {
            id: project.id,
            name: project.name,
            description: project.description,
            sharedMarkdown: project.sharedMarkdown,
            ownerNodeId: project.ownerNodeId ?? (myNodeId || null),
            ...(serializedPerms ? { permissions: serializedPerms } : {}),
            ...(serializedCustomPerms ? { customPermissions: serializedCustomPerms } : {}),
            ...(project.contentPolicy ? { contentPolicy: { ...project.contentPolicy } } : {}),
            ...(Array.isArray(project.normDocs) ? { normDocs: project.normDocs } : {}),
            updatedAt: project.updatedAt,
          }
        : null,
      memberProfiles,
      botProfiles: snap.bots
        .filter((b) => group.memberBotIds.includes(b.id))
        .map((b) =>
          toBotProfile(b, myNodeId, snap.me.name, collectOwnerAvailableModels(this.store)),
        ),
      ...(sharedDocs.length > 0 ? { docs: sharedDocs } : {}),
      ...(sharedMiniApps.length > 0 ? { miniApps: sharedMiniApps } : {}),
    };
  }

  public async sendGroupInvite(
    group: Group,
    targetFriendIds?: string[],
    opts?: { timeoutMs?: number },
  ): Promise<GroupSyncDispatchResult> {
    const snap = this.store.getSnapshot();

    const friendIdList =
      targetFriendIds && targetFriendIds.length > 0 ? targetFriendIds : group.memberFriendIds;
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const seen = new Set<string>();
    const targets: Array<{ friendId: string; peerNodeId: string; peerUrl?: string | null }> = [];
    for (const fid of friendIdList) {
      const friend = snap.friends.find((f) => f.id === fid);
      if (!friend || friend.removedByPeer) continue;
      const nodeId = friend.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const dedupKey = rawId || nodeId;
      if (!nodeId || !dedupKey || (myRawId && rawId === myRawId) || nodeId === snap.me.irohNodeId || seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);
      targets.push({ friendId: friend.id, peerNodeId: nodeId, peerUrl: this.resolvePeerHttpUrl(nodeId, friend.note) });
    }

    const results: PushPeerDeliveryResult[] = [];
    let delivered = 0;
    for (const target of targets) {
      const payload = this.buildGroupInvitePayload(snap, group, target.friendId);
      const cursor = this.ensureCursor(target.peerNodeId, target.peerUrl);
      const res = await this.sendPeerRequest(
        target.peerNodeId,
        "/api/p2p/group-invite",
        payload as unknown as Record<string, unknown>,
        { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs ?? 6_000 },
      );
      if (res.ok) {
        delivered += 1;
        cursor.lastError = null;
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: true });
      } else {
        cursor.lastError = res.error ?? "Group invite delivery failed";
        this.enqueueOutbox({
          peerNodeId: target.peerNodeId,
          reqPath: "/api/p2p/group-invite",
          dedupeKey: `group-invite:${group.id}`,
          body: payload as unknown as Record<string, unknown>,
          lastError: cursor.lastError,
        });
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: false, error: res.error });
      }
    }

    return {
      ok: targets.length === 0 || delivered > 0,
      attempted: targets.length,
      delivered,
      results,
    };
  }

  public handleIncomingGroupInvite(
    body: Record<string, unknown>,
    remoteNodeId?: string,
    opts?: { suppressInboxIfExisting?: boolean; fromReconcile?: boolean },
  ): { ok: boolean; groupId?: string; threadId?: string; projectId?: string | null; error?: string } {
    const rawInviter = (body.inviter && typeof body.inviter === "object" ? body.inviter : {}) as Record<string, unknown>;
    const rawGroup = (body.group && typeof body.group === "object" ? body.group : null) as Record<string, unknown> | null;
    const rawProject = (body.project && typeof body.project === "object" ? body.project : null) as Record<string, unknown> | null;
    const rawBotProfiles = Array.isArray(body.botProfiles) ? (body.botProfiles as P2pBotProfile[]) : [];

    const groupId = typeof rawGroup?.id === "string" ? rawGroup.id.trim() : "";
    const groupName = typeof rawGroup?.name === "string" ? rawGroup.name.trim() : "";
    if (!rawGroup || !groupId || !groupName || groupName === "协作群") {
      return { ok: false, error: "Invalid group-invite: missing group.id or group.name" };
    }

    const rawFromInput =
      typeof rawInviter.nodeId === "string" && rawInviter.nodeId.trim()
        ? rawInviter.nodeId.trim()
        : (remoteNodeId ?? "");
    const parsedInput = parsePeerCard(rawFromInput);
    const rawId = parsedInput.rawNodeId || normalizeRawNodeId(remoteNodeId);
    if (!rawId) {
      return { ok: false, error: "Invalid group-invite: missing inviter nodeId" };
    }
    const preAuthSnap = this.store.getSnapshotReadOnly();
    const myRawNodeId = normalizeRawNodeId(preAuthSnap.me.irohNodeId);
    if (myRawNodeId && rawId === myRawNodeId) {
      return { ok: false, error: "Ignored self-loopback group-invite" };
    }

    // Strict peer auth BEFORE registering peer or mutating state: reject strangers, pending, or removed peers
    const preAuthFriend = preAuthSnap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === rawId);
    if (
      !preAuthFriend ||
      preAuthFriend.removedByPeer ||
      preAuthFriend.status === "pending_in" ||
      preAuthFriend.status === "pending_out"
    ) {
      return { ok: false, error: "Rejected group-invite from unknown, unaccepted, or removed peer" };
    }

    const inviterRelayUrl =
      typeof rawInviter.relayUrl === "string" && rawInviter.relayUrl.trim()
        ? rawInviter.relayUrl.trim()
        : parsedInput.relayUrl;
    const inviterDirectAddrs = Array.isArray(rawInviter.directAddrs)
      ? rawInviter.directAddrs
          .filter((a): a is string => typeof a === "string" && a.trim().length > 0)
          .map((a) => a.trim())
      : parsedInput.directAddrs;
    const inviterName =
      typeof rawInviter.name === "string" && rawInviter.name.trim()
        ? rawInviter.name.trim()
        : (parsedInput.name || "P2P 好友");
    const storedNodeId = mergeRelayIntoNodeId(`iroh://${rawId}`, inviterRelayUrl, inviterDirectAddrs);

    this.p2p?.registerPeer(`iroh://${rawId}`);

    let addedInboxItem = false;
    const outcome = this.store.mutate("p2p_group_invite_received", (snap, helpers) => {
      const now = Date.now();

      // 1. Verify inviter is an accepted, non-removed Friend (NEVER auto-create/promote strangers)
      const friend = snap.friends.find(
        (f) =>
          normalizeRawNodeId(f.irohNodeId) === rawId &&
          !f.removedByPeer &&
          f.status !== "pending_in" &&
          f.status !== "pending_out",
      );
      if (!friend) {
        return { ok: false, error: "Rejected group-invite from unknown, unaccepted, or removed peer" };
      }
      friend.status = "online";
      friend.lastSeenAt = now;
      friend.irohNodeId = mergeRelayIntoNodeId(
        friend.irohNodeId || `iroh://${rawId}`,
        inviterRelayUrl,
        inviterDirectAddrs,
      );
      if (inviterName && (!friend.name || friend.name === "新联系人" || friend.name === "P2P 好友")) {
        friend.name = inviterName;
      }
      this.markPeerOnline(rawFromInput || remoteNodeId || `iroh://${rawId}`, { skipStoreMutation: true });

      const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
      const hasMemberProfiles = Array.isArray(body.memberProfiles);
      const rosterMemberFriendIds = this.upsertMemberProfilesIntoSnapshot(snap, body.memberProfiles, myRawId, now);
      const allGroupMemberFriendIds = [...new Set([friend.id, ...rosterMemberFriendIds])];

      const incomingMemberBotIds = Array.isArray(rawGroup.memberBotIds)
        ? [...new Set(rawGroup.memberBotIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0))]
        : [];

      // 2. Upsert Project (if present in payload; ONLY shared metadata & normDocs)
      let upsertedProject: Project | null = null;
      if (rawProject) {
        const projId = typeof rawProject.id === "string" ? rawProject.id.trim() : "";
        const projName = typeof rawProject.name === "string" ? rawProject.name.trim() : "";
        if (projId && projName) {
          const projDesc = typeof rawProject.description === "string" ? rawProject.description : "";
          const projSharedMd = typeof rawProject.sharedMarkdown === "string" ? rawProject.sharedMarkdown : "";
          const incomingNorms = Array.isArray(rawProject.normDocs)
            ? sanitizeIncomingNormDocs(rawProject.normDocs, projId, now)
            : undefined;
          const localizedPerms =
            rawProject.permissions && typeof rawProject.permissions === "object"
              ? localizeTeamPermissionsFromP2p(
                  rawProject.permissions as Project["permissions"],
                  snap.me.irohNodeId,
                  snap.friends,
                  rawId,
                )
              : undefined;
          const localizedCustomPerms = Array.isArray(rawProject.customPermissions)
            ? localizeCustomPermissionsFromP2p(
                rawProject.customPermissions,
                snap.me.irohNodeId,
                snap.friends,
                rawId,
              )
            : undefined;
          const incomingProjUpdatedAt =
            typeof rawProject.updatedAt === "number" && Number.isFinite(rawProject.updatedAt)
              ? rawProject.updatedAt
              : null;

          const incomingProjOwner =
            typeof rawProject.ownerNodeId === "string" && rawProject.ownerNodeId.trim()
              ? rawProject.ownerNodeId.trim()
              : (rawId ? `iroh://${rawId}` : null);
          const existingProj = snap.projects.find((p) => p.id === projId);
          if (existingProj) {
            const existingOwnerRaw = normalizeRawNodeId(existingProj.ownerNodeId ?? "");
            const localOwnsProj = Boolean(myRawId && existingOwnerRaw && existingOwnerRaw === myRawId);
            const projSenderRole = resolveTeamMemberRole(existingProj, friend.id, snap.me.irohNodeId, snap.friends);
            const senderIsProjAuthority =
              !localOwnsProj &&
              ((Boolean(existingOwnerRaw) && rawId === existingOwnerRaw) ||
                projSenderRole === "owner" ||
                projSenderRole === "admin");

            const isStaleProj = Boolean(
              incomingProjUpdatedAt !== null &&
                typeof existingProj.updatedAt === "number" &&
                Number.isFinite(existingProj.updatedAt) &&
                incomingProjUpdatedAt < existingProj.updatedAt,
            );
            if (senderIsProjAuthority && !isStaleProj) {
              existingProj.name = projName;
              existingProj.description = projDesc;
              existingProj.sharedMarkdown = projSharedMd;
              if (incomingNorms) existingProj.normDocs = incomingNorms;
              if (rawProject.contentPolicy && typeof rawProject.contentPolicy === "object") {
                existingProj.contentPolicy = {
                  ...existingProj.contentPolicy,
                  ...(rawProject.contentPolicy as Partial<Project["contentPolicy"]>),
                };
              }
              if (localizedPerms) {
                existingProj.permissions = localizedPerms;
              }
              if (localizedCustomPerms) {
                existingProj.customPermissions = localizedCustomPerms;
              }
              for (const mFid of allGroupMemberFriendIds) {
                if (!existingProj.memberFriendIds.includes(mFid)) {
                  existingProj.memberFriendIds.push(mFid);
                }
              }
              const mergedBots = [...new Set([...(existingProj.botIds ?? []), ...(existingProj.memberBotIds ?? []), ...incomingMemberBotIds])];
              existingProj.botIds = mergedBots;
              existingProj.memberBotIds = mergedBots;
              existingProj.updatedAt = Math.max(existingProj.updatedAt, incomingProjUpdatedAt ?? now);
            }
            upsertedProject = existingProj;
          } else {
            const newProj: Project = {
              id: projId,
              name: projName,
              description: projDesc,
              sharedMarkdown: projSharedMd,
              ownerNodeId: incomingProjOwner,
              ...(localizedPerms ? { permissions: localizedPerms } : {}),
              ...(localizedCustomPerms ? { customPermissions: localizedCustomPerms } : {}),
              ...(incomingNorms ? { normDocs: incomingNorms } : {}),
              memberFriendIds: [...allGroupMemberFriendIds],
              botIds: [...incomingMemberBotIds],
              memberBotIds: [...incomingMemberBotIds],
              contentPolicy: {
                ...DEFAULT_INCOMING_PROJECT_POLICY,
                ...(rawProject.contentPolicy && typeof rawProject.contentPolicy === "object"
                  ? (rawProject.contentPolicy as Partial<Project["contentPolicy"]>)
                  : {}),
              },
              createdAt: now,
              updatedAt: incomingProjUpdatedAt ?? now,
            };
            snap.projects.push(newProj);
            upsertedProject = newProj;
          }
        }
      }

      // 3. Merge shared botProfiles (upserts remote friend bots as read-only)
      for (const profile of rawBotProfiles) {
        if (profile && typeof profile.id === "string" && profile.id.trim()) {
          this.mergeRemoteBotProfileIntoSnapshot(snap, profile, rawId, inviterName);
        }
      }

      // 4. Upsert Group & Group Thread
      const groupThreadId =
        typeof rawGroup.threadId === "string" && rawGroup.threadId.trim()
          ? rawGroup.threadId.trim()
          : `thr_${groupId}`;
      const groupProjectId =
        typeof rawGroup.projectId === "string" && rawGroup.projectId.trim()
          ? rawGroup.projectId.trim()
          : (upsertedProject?.id ?? null);
      const incomingGroupNorms = Array.isArray(rawGroup.normDocs)
        ? sanitizeIncomingNormDocs(rawGroup.normDocs, groupId, now)
        : undefined;
      const incomingGroupUpdatedAt =
        typeof rawGroup.updatedAt === "number" && Number.isFinite(rawGroup.updatedAt)
          ? rawGroup.updatedAt
          : null;

      const incomingGroupOwner =
        typeof rawGroup.ownerNodeId === "string" && rawGroup.ownerNodeId.trim()
          ? rawGroup.ownerNodeId.trim()
          : (rawId ? `iroh://${rawId}` : null);
      let group = snap.groups.find((g) => g.id === groupId || g.threadId === groupThreadId);
      const groupExistedLocally = Boolean(group);
      const wasRemovedByPeer = Boolean(group?.removedByPeer);
      if (group) {
        const existingGroupOwnerRaw = normalizeRawNodeId(group.ownerNodeId ?? "");
        const parentProjForAuth = (group.projectId ?? groupProjectId)
          ? snap.projects.find((p) => p.id === (group!.projectId ?? groupProjectId))
          : null;
        const parentProjOwnerRaw = normalizeRawNodeId(parentProjForAuth?.ownerNodeId ?? "");
        const localOwnsGroup = Boolean(
          myRawId &&
            ((existingGroupOwnerRaw && existingGroupOwnerRaw === myRawId) ||
              (!existingGroupOwnerRaw && parentProjOwnerRaw && parentProjOwnerRaw === myRawId)),
        );
        const parentRole = parentProjForAuth
          ? resolveTeamMemberRole(parentProjForAuth, friend.id, snap.me.irohNodeId, snap.friends)
          : "member";
        const senderIsGroupAuthority =
          !localOwnsGroup &&
          ((Boolean(existingGroupOwnerRaw) && rawId === existingGroupOwnerRaw) ||
            (Boolean(parentProjOwnerRaw) && rawId === parentProjOwnerRaw) ||
            parentRole === "owner" ||
            parentRole === "admin");

        const existingGroupUpdatedAt =
          typeof group.updatedAt === "number" && Number.isFinite(group.updatedAt)
            ? group.updatedAt
            : (group.createdAt ?? 0);
        const isStaleGroup = Boolean(
          incomingGroupUpdatedAt !== null && incomingGroupUpdatedAt < existingGroupUpdatedAt,
        );

        if (senderIsGroupAuthority) {
          group.removedByPeer = false;
          group.removedAt = undefined;
          if (!isStaleGroup) {
            group.name = groupName;
            group.projectId = groupProjectId;
            if (incomingGroupNorms) {
              group.normDocs = incomingGroupNorms;
            }
            if (incomingGroupUpdatedAt !== null && incomingGroupUpdatedAt >= existingGroupUpdatedAt) {
              // Authoritative owner/admin snapshot with newer/equal updatedAt: REPLACE membership so removals propagate
              if (Array.isArray(rawGroup.memberBotIds)) {
                group.memberBotIds = [...incomingMemberBotIds];
              }
              if (hasMemberProfiles) {
                group.memberFriendIds = [...allGroupMemberFriendIds];
              } else {
                for (const mFid of allGroupMemberFriendIds) {
                  if (!group.memberFriendIds.includes(mFid)) {
                    group.memberFriendIds.push(mFid);
                  }
                }
              }
            } else {
              for (const mFid of allGroupMemberFriendIds) {
                if (!group.memberFriendIds.includes(mFid)) {
                  group.memberFriendIds.push(mFid);
                }
              }
              group.memberBotIds = [...new Set([...(group.memberBotIds ?? []), ...incomingMemberBotIds])];
            }
            group.updatedAt = Math.max(existingGroupUpdatedAt, incomingGroupUpdatedAt ?? now);
          }
        } else {
          // Non-owner/non-admin peer: NEVER overwrite group metadata, normDocs, removedByPeer, or remove members/bots.
          // Only allow adding remote bots actually owned by the sender peer (e.g. peer adding their own bot to a shared group).
          const senderOwnedIncomingBots = incomingMemberBotIds.filter((bid) => {
            const b = snap.bots.find((x) => x.id === bid);
            return Boolean(b?.isRemoteFriendBot && normalizeRawNodeId(b.ownerNodeId ?? "") === rawId);
          });
          if (senderOwnedIncomingBots.length > 0) {
            group.memberBotIds = [...new Set([...(group.memberBotIds ?? []), ...senderOwnedIncomingBots])];
          }
        }
        if (group.memberFriendIds.length > 0) {
          group.defaultResponder = { kind: "mention_only" };
          if (!group.recipientRouting || group.recipientRouting === "auto") {
            group.recipientRouting = "by_member";
          }
        }
      } else {
        group = {
          id: groupId,
          name: groupName,
          projectId: groupProjectId,
          ownerNodeId: incomingGroupOwner,
          memberFriendIds: [...allGroupMemberFriendIds],
          memberBotIds: [...incomingMemberBotIds],
          defaultResponder: { kind: "mention_only" },
          recipientRouting: "by_member",
          workflowMode: "chat",
          ...(incomingGroupNorms ? { normDocs: incomingGroupNorms } : {}),
          threadId: groupThreadId,
          createdAt: now,
          updatedAt: incomingGroupUpdatedAt ?? now,
        };
        snap.groups.push(group);
      }

      // Root ghost-bot cleanup: strip any memberBotIds that do not exist in snap.bots
      const validBotIdsAfterMerge = new Set(snap.bots.map((b) => b.id));
      group.memberBotIds = [...new Set((group.memberBotIds ?? []).filter((id) => validBotIdsAfterMerge.has(id)))];

      const projectName = group.projectId
        ? (snap.projects.find((p) => p.id === group!.projectId)?.name ?? upsertedProject?.name ?? null)
        : null;

      let thread = snap.threads.find((t) => t.id === group!.threadId);
      if (!thread) {
        thread = {
          id: group.threadId,
          kind: "group",
          targetId: group.id,
          title: group.name,
          projectId: group.projectId ?? null,
          projectName,
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "",
          lastMessageAt: now,
        };
        snap.threads.unshift(thread);
      } else {
        thread.kind = "group";
        thread.targetId = group.id;
        thread.title = group.name;
        thread.projectId = group.projectId ?? null;
        thread.projectName = projectName;
      }

      // 5. Upsert shared project/group docs and sanitized miniApps (with strict privacy/scope/owner checks)
      const rawDocs = Array.isArray(body.docs) ? body.docs : [];
      let syncedDocsCount = 0;
      for (const rawDoc of rawDocs) {
        if (
          upsertIncomingDocIntoSnapshot(snap, rawDoc, group.projectId ?? null, group.id, now, {
            senderFriend: friend,
            senderRawNodeId: rawId,
            inviteScope: { projectId: group.projectId ?? null, groupId: group.id },
            docTombstones: this.docTombstones,
          })
        ) {
          syncedDocsCount += 1;
        }
      }

      const rawMiniApps = Array.isArray(body.miniApps) ? body.miniApps : [];
      let syncedMiniAppsCount = 0;
      for (const rawApp of rawMiniApps) {
        if (upsertIncomingMiniAppIntoSnapshot(snap, rawApp, group.projectId ?? null, now, friend, rawId)) {
          syncedMiniAppsCount += 1;
        }
      }

      const summaryParts: string[] = [];
      if (upsertedProject) summaryParts.push(`项目「${upsertedProject.name}」`);
      if (syncedDocsCount > 0) summaryParts.push(`${syncedDocsCount} 份文档`);
      if (syncedMiniAppsCount > 0) summaryParts.push(`${syncedMiniAppsCount} 个应用`);
      const syncedSummary =
        summaryParts.length > 0 ? `已同步 ${summaryParts.join("、")}` : `已加入群聊「${group.name}」`;

      // 6. Create/deduplicate group_invite InboxItem ONLY when the group did NOT already exist locally
      const shouldNotifyInvite =
        (!groupExistedLocally || (wasRemovedByPeer && !group.removedByPeer && !opts?.fromReconcile)) &&
        !opts?.suppressInboxIfExisting;
      if (shouldNotifyInvite) {
        const inbox = (snap.inbox ??= []);
        const existingInviteNotice = inbox.find(
          (entry) =>
            entry.kind === "group_invite" &&
            entry.groupId === group!.id &&
            normalizeRawNodeId(entry.fromNodeId) === rawId,
        );
        if (existingInviteNotice) {
          if (existingInviteNotice.syncedSummary !== syncedSummary) {
            existingInviteNotice.syncedSummary = syncedSummary;
            existingInviteNotice.body = syncedSummary;
            existingInviteNotice.createdAt = now;
          }
        } else {
          inbox.unshift({
            id: makeId("inb"),
            kind: "group_invite",
            title: `${inviterName} 邀请你加入群聊「${group.name}」`,
            body: syncedSummary,
            fromNodeId: storedNodeId,
            fromName: inviterName,
            fromAvatarUrl: friend.avatarUrl ?? null,
            groupId: group.id,
            projectId: group.projectId ?? null,
            syncedSummary,
            status: "info",
            read: false,
            createdAt: now,
          });
          addedInboxItem = true;
        }

        // 7. Append deduplicated welcome message & emit SSE update
        const threadMsgs = (snap.messagesByThread[group.threadId] ??= []);
        const welcomeText = `${inviterName} 邀请你加入了群聊「${group.name}」`;
        const dedupMsgId = `msg_grp_inv_${group.id}_${rawId.slice(0, 16)}`;
        const alreadyHasWelcome = threadMsgs.some(
          (m) => m.id === dedupMsgId || m.text === welcomeText,
        );
        if (!alreadyHasWelcome) {
          const msg: Message = {
            id: dedupMsgId,
            threadId: group.threadId,
            role: "system",
            senderUserId: friend.id,
            senderName: inviterName,
            kind: "text",
            text: welcomeText,
            createdAt: now,
          };
          threadMsgs.push(msg);
          this.seenMessageIds.add(msg.id);
          thread.hidden = false;
          thread.unreadCount += 1;
          thread.lastMessagePreview = welcomeText;
          thread.lastMessageAt = now;
          helpers.emitMessage(msg);
        }
      }

      return {
        ok: true,
        groupId: group.id,
        threadId: group.threadId,
        projectId: group.projectId ?? null,
        syncedDocsCount,
        syncedMiniAppsCount,
      };
    });

    if (addedInboxItem) {
      void notifyPairedMobiles({ kind: "inbox" }, { baseDir: this.store.dataDir }).catch(() => {});
    }

    return outcome;
  }

  public async sendGroupRemove(
    groupId: string,
    removedFriendIds: string[],
    opts?: { timeoutMs?: number; selfLeave?: boolean },
  ): Promise<GroupSyncDispatchResult> {
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const payload: P2pGroupRemovePayload = {
      fromNodeId: snap.me.irohNodeId || status?.nodeId || "iroh://local",
      fromName: snap.me.name,
      groupId,
      ...(opts?.selfLeave ? { selfLeave: true, action: "leave" } : {}),
    };

    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const seen = new Set<string>();
    const targets: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
    for (const fid of removedFriendIds) {
      const friend = snap.friends.find((f) => f.id === fid);
      const nodeId = friend?.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const dedupKey = rawId || nodeId;
      if (!friend || !nodeId || !dedupKey || (myRawId && rawId === myRawId) || nodeId === snap.me.irohNodeId || seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);
      targets.push({ peerNodeId: nodeId, peerUrl: this.resolvePeerHttpUrl(nodeId, friend.note) });
    }

    const results: PushPeerDeliveryResult[] = [];
    let delivered = 0;
    for (const target of targets) {
      const cursor = this.ensureCursor(target.peerNodeId, target.peerUrl);
      const res = await this.sendPeerRequest(
        target.peerNodeId,
        "/api/p2p/group-remove",
        payload as unknown as Record<string, unknown>,
        { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs ?? 6_000 },
      );
      if (res.ok) {
        delivered += 1;
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: true });
      } else {
        this.enqueueOutbox({
          peerNodeId: target.peerNodeId,
          reqPath: "/api/p2p/group-remove",
          dedupeKey: `group-remove:${groupId}`,
          body: payload as unknown as Record<string, unknown>,
          lastError: res.error ?? "Group remove delivery failed",
        });
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: false, error: res.error });
      }
    }

    return {
      ok: targets.length === 0 || delivered > 0,
      attempted: targets.length,
      delivered,
      results,
    };
  }

  public handleIncomingGroupRemove(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): { ok: boolean; removed?: boolean; groupId?: string; error?: string } {
    const groupId = typeof body.groupId === "string" ? body.groupId.trim() : "";
    if (!groupId) {
      return { ok: false, error: "Invalid group-remove: missing groupId" };
    }
    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const rawId = normalizeRawNodeId(rawFromInput);
    if (!rawId) {
      return { ok: false, error: "Invalid group-remove: missing fromNodeId" };
    }
    const isSelfLeave = body.selfLeave === true || body.action === "leave";

    const outcome = this.store.mutate("p2p_group_remove_received", (snap, helpers) => {
      const group = snap.groups.find((g) => g.id === groupId);
      if (!group) {
        return { ok: true, removed: false, groupId, shouldForgetPeer: false };
      }

      const senderFriend = snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === rawId);

      // Self-leave: a teammate voluntarily left the group -> only remove them from memberFriendIds
      if (isSelfLeave) {
        if (!senderFriend || !group.memberFriendIds.includes(senderFriend.id)) {
          return { ok: true, removed: false, groupId, shouldForgetPeer: false };
        }
        const leaverName =
          typeof body.fromName === "string" && body.fromName.trim()
            ? body.fromName.trim()
            : (senderFriend.name || "群成员");
        const now = Date.now();
        group.memberFriendIds = group.memberFriendIds.filter((id) => id !== senderFriend.id);
        const thread = snap.threads.find((t) => t.id === group.threadId);
        const noticeText = `${leaverName} 已退出群聊「${group.name}」`;
        const dedupMsgId = `msg_grp_leave_${group.id}_${rawId.slice(0, 16)}_${Math.floor(now / 1000)}`;
        const threadMsgs = (snap.messagesByThread[group.threadId] ??= []);
        const lastMsg = threadMsgs[threadMsgs.length - 1];
        if (!lastMsg || lastMsg.text !== noticeText) {
          const msg: Message = {
            id: dedupMsgId,
            threadId: group.threadId,
            role: "system",
            kind: "text",
            text: noticeText,
            createdAt: now,
          };
          threadMsgs.push(msg);
          this.seenMessageIds.add(msg.id);
          if (thread) {
            thread.lastMessagePreview = noticeText;
            thread.lastMessageAt = now;
          }
          helpers.emitMessage(msg);
        }
        return { ok: true, removed: true, groupId, shouldForgetPeer: false };
      }

      // Guard: verify sender is group/project owner or admin, and NEVER allow kicking local owner
      const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
      const parentProject = group.projectId ? snap.projects.find((p) => p.id === group.projectId) : null;
      const groupOwnerRaw = normalizeRawNodeId(group.ownerNodeId ?? "");
      const projectOwnerRaw = normalizeRawNodeId(parentProject?.ownerNodeId ?? "");
      const localOwnsGroup = Boolean(
        myRawId &&
          ((groupOwnerRaw && groupOwnerRaw === myRawId) || (!groupOwnerRaw && projectOwnerRaw && projectOwnerRaw === myRawId)),
      );
      if (localOwnsGroup && rawId !== myRawId) {
        return {
          ok: false,
          removed: false,
          groupId,
          shouldForgetPeer: false,
          error: "无权移出群主或解散对方拥有的群聊",
        };
      }

      const senderRole = parentProject
        ? resolveTeamMemberRole(parentProject, senderFriend?.id ?? rawId, snap.me.irohNodeId, snap.friends)
        : "member";
      const hasKnownOwner = Boolean(groupOwnerRaw || projectOwnerRaw);
      const senderAuthorized =
        (Boolean(groupOwnerRaw) && rawId === groupOwnerRaw) ||
        (Boolean(projectOwnerRaw) && rawId === projectOwnerRaw) ||
        senderRole === "owner" ||
        senderRole === "admin" ||
        (!hasKnownOwner && Boolean(senderFriend && group.memberFriendIds.includes(senderFriend.id)));
      if (!senderAuthorized) {
        return {
          ok: false,
          removed: false,
          groupId,
          shouldForgetPeer: false,
          error: "仅群主或团队管理员可移出成员或解散群聊",
        };
      }

      if (senderFriend) {
        group.memberFriendIds = group.memberFriendIds.filter((id) => id !== senderFriend.id);
      } else {
        group.memberFriendIds = [];
      }

      const now = Date.now();
      group.removedByPeer = true;
      group.removedAt = now;

      const thread = snap.threads.find((t) => t.id === group.threadId);
      const noticeText = `你已被移出群聊「${group.name}」`;
      const dedupMsgId = `msg_grp_rem_${group.id}_${(rawId || "peer").slice(0, 16)}`;
      const threadMsgs = (snap.messagesByThread[group.threadId] ??= []);
      if (!threadMsgs.some((m) => m.id === dedupMsgId || m.text === noticeText)) {
        const msg: Message = {
          id: dedupMsgId,
          threadId: group.threadId,
          role: "system",
          kind: "text",
          text: noticeText,
          createdAt: now,
        };
        threadMsgs.push(msg);
        this.seenMessageIds.add(msg.id);
        if (thread) {
          thread.lastMessagePreview = noticeText;
          thread.lastMessageAt = now;
        }
        helpers.emitMessage(msg);
      }

      const fromName =
        typeof body.fromName === "string" && body.fromName.trim()
          ? body.fromName.trim()
          : (senderFriend?.name ?? "群管理员");
      const inbox = (snap.inbox ??= []);
      inbox.unshift({
        id: makeId("inb"),
        kind: "group_removed",
        title: `已移出群聊「${group.name}」`,
        body: `你已被移出群聊「${group.name}」，历史记录已保留。`,
        fromNodeId: rawFromInput || remoteNodeId || "",
        fromName,
        fromAvatarUrl: senderFriend?.avatarUrl ?? null,
        groupId: group.id,
        projectId: group.projectId ?? null,
        status: "info",
        read: false,
        createdAt: now,
      });

      const shouldForgetPeer = Boolean(rawId && !senderFriend);
      return { ok: true, removed: true, groupId, shouldForgetPeer };
    });

    if (outcome.shouldForgetPeer && rawFromInput) {
      this.forgetPeer(rawFromInput);
    }

    if (outcome.removed) {
      void notifyPairedMobiles({ kind: "inbox" }, { baseDir: this.store.dataDir }).catch(() => {});
    }

    return {
      ok: outcome.ok,
      removed: outcome.removed,
      groupId: outcome.groupId,
      ...(outcome.error ? { error: outcome.error } : {}),
    };
  }

  private buildProjectInvitePayload(
    snap: ReturnType<ThreePaceStore["getSnapshot"]>,
    project: Project,
    targetFriendId?: string,
  ): P2pProjectInvitePayload {
    const status = this.p2p?.getStatus();
    const myNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";

    // Project/team invite only shares project-level bots as a read-only roster;
    // it NEVER bundles or force-joins project groups.
    const botById = new Map(snap.bots.map((b) => [b.id, b]));
    const rawCandidateIds = new Set<string>([
      ...(project.botIds ?? []),
      ...(project.memberBotIds ?? []),
    ]);
    const sharedBotIdSet = new Set<string>();
    for (const botId of rawCandidateIds) {
      const bot = botById.get(botId);
      if (!bot) continue;
      sharedBotIdSet.add(botId);
    }

    const sharedDocs = snap.docs
      .filter((d) => {
        if (d.groupId) return false;
        const inScope =
          d.projectId === project.id ||
          (Array.isArray(d.grants) &&
            d.grants.some((g) => g.targetKind === "project" && g.targetId === project.id));
        if (!inScope) return false;
        // Strictly skip private docs unless the target friend has an explicit grant
        if (d.visibility === "private" && !this.hasExplicitFriendDocGrant(d, targetFriendId)) {
          return false;
        }
        return true;
      })
      .map((d) => sanitizeDocForP2p(d, snap));

    const targetFriend = targetFriendId
      ? snap.friends.find((f) => f.id === targetFriendId)
      : undefined;
    const sharedMiniApps = snap.miniApps
      .filter((a) => {
        const inProjectScope =
          a.projectId === project.id ||
          (Array.isArray(a.accessGrants) &&
            a.accessGrants.some((g) => g.targetKind === "project" && g.targetId === project.id));
        if (!inProjectScope) return false;
        if (targetFriend) return canPeerReadMiniApp(snap, a, targetFriend);
        return a.visibility !== "private";
      })
      .map((a) => sanitizeMiniAppForP2p(a, snap, targetFriend));

    const memberProfiles = this.buildMemberProfilesForIds(snap, project.memberFriendIds);
    const serializedPerms = project.permissions
      ? serializeTeamPermissionsForP2p(project.permissions, myNodeId, snap.friends, snap.me.id)
      : undefined;
    const serializedCustomPerms = project.customPermissions
      ? serializeCustomPermissionsForP2p(project.customPermissions, myNodeId, snap.friends, snap.me.id)
      : undefined;

    return {
      inviter: {
        nodeId: myNodeId,
        name: snap.me.name,
        avatarUrl: snap.me.avatarUrl ?? null,
        relayUrl: status?.relayUrl ?? null,
        directAddrs: status?.directAddrs ?? [],
      },
      project: {
        id: project.id,
        name: project.name,
        description: project.description,
        sharedMarkdown: project.sharedMarkdown,
        ownerNodeId: project.ownerNodeId ?? (myNodeId || null),
        ...(serializedPerms ? { permissions: serializedPerms } : {}),
        ...(serializedCustomPerms ? { customPermissions: serializedCustomPerms } : {}),
        ...(project.contentPolicy ? { contentPolicy: { ...project.contentPolicy } } : {}),
        ...(Array.isArray(project.normDocs) ? { normDocs: project.normDocs } : {}),
        botIds: Array.from(sharedBotIdSet),
        updatedAt: project.updatedAt,
      },
      memberProfiles,
      groups: [],
      botProfiles: snap.bots
        .filter((b) => sharedBotIdSet.has(b.id))
        .map((b) => toBotProfile(b, myNodeId, snap.me.name, collectOwnerAvailableModels(this.store))),
      ...(sharedDocs.length > 0 ? { docs: sharedDocs } : {}),
      ...(sharedMiniApps.length > 0 ? { miniApps: sharedMiniApps } : {}),
    };
  }

  public async sendProjectInvite(
    project: Project,
    targetFriendIds?: string[],
    opts?: { timeoutMs?: number },
  ): Promise<GroupSyncDispatchResult> {
    const snap = this.store.getSnapshot();

    const friendIdList =
      targetFriendIds && targetFriendIds.length > 0 ? targetFriendIds : project.memberFriendIds;
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const seen = new Set<string>();
    const targets: Array<{ friendId: string; peerNodeId: string; peerUrl?: string | null }> = [];
    for (const fid of friendIdList) {
      const friend = snap.friends.find((f) => f.id === fid);
      if (!friend || friend.removedByPeer) continue;
      const nodeId = friend.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const dedupKey = rawId || nodeId;
      if (!nodeId || !dedupKey || (myRawId && rawId === myRawId) || nodeId === snap.me.irohNodeId || seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);
      targets.push({ friendId: friend.id, peerNodeId: nodeId, peerUrl: this.resolvePeerHttpUrl(nodeId, friend.note) });
    }

    const results: PushPeerDeliveryResult[] = [];
    let delivered = 0;
    for (const target of targets) {
      const payload = this.buildProjectInvitePayload(snap, project, target.friendId);
      const cursor = this.ensureCursor(target.peerNodeId, target.peerUrl);
      const res = await this.sendPeerRequest(
        target.peerNodeId,
        "/api/p2p/project-invite",
        payload as unknown as Record<string, unknown>,
        { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs ?? 6_000 },
      );
      if (res.ok) {
        delivered += 1;
        cursor.lastError = null;
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: true });
      } else {
        cursor.lastError = res.error ?? "Project invite delivery failed";
        this.enqueueOutbox({
          peerNodeId: target.peerNodeId,
          reqPath: "/api/p2p/project-invite",
          dedupeKey: `project-invite:${project.id}`,
          body: payload as unknown as Record<string, unknown>,
          lastError: cursor.lastError,
        });
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: false, error: res.error });
      }
    }

    return {
      ok: targets.length === 0 || delivered > 0,
      attempted: targets.length,
      delivered,
      results,
    };
  }

  public handleIncomingProjectInvite(
    body: Record<string, unknown>,
    remoteNodeId?: string,
    opts?: { suppressInboxIfExisting?: boolean; fromReconcile?: boolean },
  ): {
    ok: boolean;
    projectId?: string;
    groupIds?: string[];
    syncedDocsCount?: number;
    syncedMiniAppsCount?: number;
    error?: string;
  } {
    const rawInviter = (body.inviter && typeof body.inviter === "object" ? body.inviter : {}) as Record<string, unknown>;
    const rawProject = (body.project && typeof body.project === "object" ? body.project : null) as Record<string, unknown> | null;
    const rawBotProfiles = Array.isArray(body.botProfiles) ? (body.botProfiles as P2pBotProfile[]) : [];

    const projId = typeof rawProject?.id === "string" ? rawProject.id.trim() : "";
    const projName = typeof rawProject?.name === "string" ? rawProject.name.trim() : "";
    if (!rawProject || !projId || !projName) {
      return { ok: false, error: "Invalid project-invite: missing project.id or project.name" };
    }

    const rawFromInput =
      typeof rawInviter.nodeId === "string" && rawInviter.nodeId.trim()
        ? rawInviter.nodeId.trim()
        : (remoteNodeId ?? "");
    const parsedInput = parsePeerCard(rawFromInput);
    const rawId = parsedInput.rawNodeId || normalizeRawNodeId(remoteNodeId);
    if (!rawId) {
      return { ok: false, error: "Invalid project-invite: missing inviter nodeId" };
    }
    const preAuthSnap = this.store.getSnapshotReadOnly();
    const myRawNodeId = normalizeRawNodeId(preAuthSnap.me.irohNodeId);
    if (myRawNodeId && rawId === myRawNodeId) {
      return { ok: false, error: "Ignored self-loopback project-invite" };
    }

    // Strict peer auth BEFORE registering peer or mutating state: reject strangers, pending, or removed peers
    const preAuthFriend = preAuthSnap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === rawId);
    if (
      !preAuthFriend ||
      preAuthFriend.removedByPeer ||
      preAuthFriend.status === "pending_in" ||
      preAuthFriend.status === "pending_out"
    ) {
      return { ok: false, error: "Rejected project-invite from unknown, unaccepted, or removed peer" };
    }

    const inviterRelayUrl =
      typeof rawInviter.relayUrl === "string" && rawInviter.relayUrl.trim()
        ? rawInviter.relayUrl.trim()
        : parsedInput.relayUrl;
    const inviterDirectAddrs = Array.isArray(rawInviter.directAddrs)
      ? rawInviter.directAddrs
          .filter((a): a is string => typeof a === "string" && a.trim().length > 0)
          .map((a) => a.trim())
      : parsedInput.directAddrs;
    const inviterName =
      typeof rawInviter.name === "string" && rawInviter.name.trim()
        ? rawInviter.name.trim()
        : (parsedInput.name || "P2P 好友");
    const inviterAvatarUrl =
      typeof rawInviter.avatarUrl === "string" && rawInviter.avatarUrl.trim()
        ? rawInviter.avatarUrl.trim()
        : null;
    const storedNodeId = mergeRelayIntoNodeId(`iroh://${rawId}`, inviterRelayUrl, inviterDirectAddrs);

    this.p2p?.registerPeer(`iroh://${rawId}`);

    let addedInboxItem = false;
    const outcome = this.store.mutate("p2p_project_invite_received", (snap) => {
      const now = Date.now();

      // 1. Verify inviter is an accepted, non-removed Friend (NEVER auto-create/promote strangers)
      const friend = snap.friends.find(
        (f) =>
          normalizeRawNodeId(f.irohNodeId) === rawId &&
          !f.removedByPeer &&
          f.status !== "pending_in" &&
          f.status !== "pending_out",
      );
      if (!friend) {
        return { ok: false, error: "Rejected project-invite from unknown, unaccepted, or removed peer" };
      }
      friend.status = "online";
      friend.lastSeenAt = now;
      friend.irohNodeId = mergeRelayIntoNodeId(
        friend.irohNodeId || `iroh://${rawId}`,
        inviterRelayUrl,
        inviterDirectAddrs,
      );
      if (inviterAvatarUrl) friend.avatarUrl = inviterAvatarUrl;
      if (inviterName && (!friend.name || friend.name === "新联系人" || friend.name === "P2P 好友")) {
        friend.name = inviterName;
      }
      this.markPeerOnline(rawFromInput || remoteNodeId || `iroh://${rawId}`, { skipStoreMutation: true });

      // 2. Merge shared botProfiles (upserts remote friend bots as read-only)
      for (const profile of rawBotProfiles) {
        if (profile && typeof profile.id === "string" && profile.id.trim()) {
          this.mergeRemoteBotProfileIntoSnapshot(snap, profile, rawId, inviterName);
        }
      }

      // Collect project-level shared bot IDs (do NOT pull in unrelated project groups)
      const incomingBotIds = new Set<string>();
      if (Array.isArray(rawProject.botIds)) {
        for (const bid of rawProject.botIds) {
          if (typeof bid === "string" && bid.trim()) incomingBotIds.add(bid.trim());
        }
      }
      for (const p of rawBotProfiles) {
        if (p && typeof p.id === "string" && p.id.trim()) incomingBotIds.add(p.id.trim());
      }

      // 3. Upsert Project (metadata + sharedMarkdown + normDocs) with LWW updatedAt guard & roster visibility
      const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
      const hasMemberProfiles = Array.isArray(body.memberProfiles);
      const rosterMemberFriendIds = this.upsertMemberProfilesIntoSnapshot(snap, body.memberProfiles, myRawId, now);
      const allProjectMemberFriendIds = [...new Set([friend.id, ...rosterMemberFriendIds])];

      const projDesc = typeof rawProject.description === "string" ? rawProject.description : "";
      const projSharedMd = typeof rawProject.sharedMarkdown === "string" ? rawProject.sharedMarkdown : "";
      const incomingNorms = Array.isArray(rawProject.normDocs)
        ? sanitizeIncomingNormDocs(rawProject.normDocs, projId, now)
        : undefined;
      const incomingUpdatedAt =
        typeof rawProject.updatedAt === "number" && Number.isFinite(rawProject.updatedAt)
          ? rawProject.updatedAt
          : null;
      const localizedPerms =
        rawProject.permissions && typeof rawProject.permissions === "object"
          ? localizeTeamPermissionsFromP2p(
              rawProject.permissions as Project["permissions"],
              snap.me.irohNodeId,
              snap.friends,
              rawId,
            )
          : undefined;
      const localizedCustomPerms = Array.isArray(rawProject.customPermissions)
        ? localizeCustomPermissionsFromP2p(
            rawProject.customPermissions,
            snap.me.irohNodeId,
            snap.friends,
            rawId,
          )
        : undefined;

      const incomingProjOwner =
        typeof rawProject.ownerNodeId === "string" && rawProject.ownerNodeId.trim()
          ? rawProject.ownerNodeId.trim()
          : (rawId ? `iroh://${rawId}` : null);
      let project = snap.projects.find((p) => p.id === projId);
      const projectExistedLocally = Boolean(project);
      if (project) {
        const existingOwnerRaw = normalizeRawNodeId(project.ownerNodeId ?? "");
        const localOwnsProj = Boolean(myRawId && existingOwnerRaw && existingOwnerRaw === myRawId);
        const senderRole = resolveTeamMemberRole(project, friend.id, snap.me.irohNodeId, snap.friends);
        const senderIsProjectAuthority =
          !localOwnsProj &&
          ((Boolean(existingOwnerRaw) && rawId === existingOwnerRaw) ||
            senderRole === "owner" ||
            senderRole === "admin");

        const existingUpdatedAt =
          typeof project.updatedAt === "number" && Number.isFinite(project.updatedAt) ? project.updatedAt : 0;
        const isStaleMeta = Boolean(incomingUpdatedAt !== null && incomingUpdatedAt < existingUpdatedAt);

        const botById = new Map(snap.bots.map((b) => [b.id, b]));
        if (senderIsProjectAuthority) {
          if (!isStaleMeta) {
            project.name = projName;
            project.description = projDesc;
            project.sharedMarkdown = projSharedMd;
            if (incomingNorms) project.normDocs = incomingNorms;
            if (rawProject.contentPolicy && typeof rawProject.contentPolicy === "object") {
              project.contentPolicy = {
                ...project.contentPolicy,
                ...(rawProject.contentPolicy as Partial<Project["contentPolicy"]>),
              };
            }
            if (localizedPerms) {
              project.permissions = localizedPerms;
            }
            if (localizedCustomPerms) {
              project.customPermissions = localizedCustomPerms;
            }
            if (incomingUpdatedAt !== null && incomingUpdatedAt >= existingUpdatedAt) {
              // Authoritative owner/admin snapshot with newer/equal updatedAt: REPLACE membership so removals propagate
              if (hasMemberProfiles) {
                project.memberFriendIds = [...allProjectMemberFriendIds];
              } else {
                for (const mFid of allProjectMemberFriendIds) {
                  if (!project.memberFriendIds.includes(mFid)) {
                    project.memberFriendIds.push(mFid);
                  }
                }
              }
              if (Array.isArray(rawProject.botIds)) {
                const replacedBots = Array.from(incomingBotIds);
                project.botIds = replacedBots;
                project.memberBotIds = replacedBots;
              }
            } else {
              for (const mFid of allProjectMemberFriendIds) {
                if (!project.memberFriendIds.includes(mFid)) {
                  project.memberFriendIds.push(mFid);
                }
              }
              const mergedBots = [
                ...new Set([...(project.botIds ?? []), ...(project.memberBotIds ?? []), ...incomingBotIds]),
              ];
              project.botIds = mergedBots;
              project.memberBotIds = mergedBots;
            }
            project.updatedAt = Math.max(existingUpdatedAt, incomingUpdatedAt ?? now);
          }
        } else {
          // Non-owner/non-admin peer: NEVER overwrite permissions, contentPolicy, sharedMarkdown, normDocs, or remove members/bots.
          const senderOwnedBots = Array.from(incomingBotIds).filter((bid) => {
            const bot = botById.get(bid);
            return Boolean(bot?.isRemoteFriendBot && normalizeRawNodeId(bot.ownerNodeId ?? "") === rawId);
          });
          if (senderOwnedBots.length > 0) {
            const mergedBots = [...new Set([...(project.botIds ?? []), ...(project.memberBotIds ?? []), ...senderOwnedBots])];
            project.botIds = mergedBots;
            project.memberBotIds = mergedBots;
          }
        }
      } else {
        const mergedBots = Array.from(incomingBotIds);
        project = {
          id: projId,
          name: projName,
          description: projDesc,
          ownerNodeId: incomingProjOwner,
          ...(localizedPerms ? { permissions: localizedPerms } : {}),
          ...(localizedCustomPerms ? { customPermissions: localizedCustomPerms } : {}),
          sharedMarkdown: projSharedMd,
          ...(incomingNorms ? { normDocs: incomingNorms } : {}),
          memberFriendIds: [...allProjectMemberFriendIds],
          botIds: mergedBots,
          memberBotIds: mergedBots,
          contentPolicy: {
            ...DEFAULT_INCOMING_PROJECT_POLICY,
            ...(rawProject.contentPolicy && typeof rawProject.contentPolicy === "object"
              ? (rawProject.contentPolicy as Partial<Project["contentPolicy"]>)
              : {}),
          },
          createdAt: now,
          updatedAt: incomingUpdatedAt ?? now,
        };
        snap.projects.push(project);
      }

      // 4. Do NOT auto-create or force-join groups during project invite ("拉你进团队 ≠ 进一个群").
      // Groups are explicitly joined via sendGroupInvite / handleIncomingGroupInvite.
      const syncedGroupIds: string[] = [];

      // 5. Upsert shared project Docs/Sheets & sanitized MiniApps (with strict privacy/scope/owner checks)
      const rawDocs = Array.isArray(body.docs) ? body.docs : [];
      let syncedDocsCount = 0;
      for (const rawDoc of rawDocs) {
        if (
          upsertIncomingDocIntoSnapshot(snap, rawDoc, project.id, null, now, {
            senderFriend: friend,
            senderRawNodeId: rawId,
            inviteScope: { projectId: project.id, groupId: null },
            docTombstones: this.docTombstones,
          })
        ) {
          syncedDocsCount += 1;
        }
      }

      const rawMiniApps = Array.isArray(body.miniApps) ? body.miniApps : [];
      let syncedMiniAppsCount = 0;
      for (const rawApp of rawMiniApps) {
        if (upsertIncomingMiniAppIntoSnapshot(snap, rawApp, project.id, now, friend, rawId)) {
          syncedMiniAppsCount += 1;
        }
      }

      const summaryParts: string[] = [];
      if (syncedDocsCount > 0) summaryParts.push(`${syncedDocsCount} 份文档`);
      if (syncedMiniAppsCount > 0) summaryParts.push(`${syncedMiniAppsCount} 个应用`);
      const syncedSummary =
        summaryParts.length > 0
          ? `已同步项目「${project.name}」（${summaryParts.join("、")}）`
          : `已受邀加入项目「${project.name}」`;

      // 6. Create/deduplicate project invite InboxItem ONLY if project did NOT already exist locally
      const shouldNotifyInvite = !projectExistedLocally && !opts?.suppressInboxIfExisting;
      if (shouldNotifyInvite) {
        const inbox = (snap.inbox ??= []);
        const existingNotice = inbox.find(
          (entry) =>
            entry.kind === "group_invite" &&
            entry.projectId === project!.id &&
            entry.title === `受邀加入项目「${project!.name}」` &&
            normalizeRawNodeId(entry.fromNodeId) === rawId,
        );
        if (existingNotice) {
          if (existingNotice.syncedSummary !== syncedSummary) {
            existingNotice.syncedSummary = syncedSummary;
            existingNotice.body = syncedSummary;
            existingNotice.createdAt = now;
          }
        } else {
          inbox.unshift({
            id: makeId("inb"),
            kind: "group_invite",
            title: `受邀加入项目「${project.name}」`,
            body: syncedSummary,
            fromNodeId: storedNodeId,
            fromName: inviterName,
            fromAvatarUrl: friend.avatarUrl ?? null,
            groupId: null,
            projectId: project.id,
            syncedSummary,
            status: "info",
            read: false,
            createdAt: now,
          });
          addedInboxItem = true;
        }
      }

      return {
        ok: true,
        projectId: project.id,
        groupIds: syncedGroupIds,
        syncedDocsCount,
        syncedMiniAppsCount,
      };
    });

    if (addedInboxItem) {
      void notifyPairedMobiles({ kind: "inbox" }, { baseDir: this.store.dataDir }).catch(() => {});
    }

    return outcome;
  }

  public async sendProjectRemove(
    project: Pick<Project, "id" | "name">,
    removedFriendIds: string[],
    opts?: { timeoutMs?: number; groupIds?: string[]; selfLeave?: boolean },
  ): Promise<GroupSyncDispatchResult> {
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const projectGroupIds =
      Array.isArray(opts?.groupIds)
        ? opts.groupIds
        : snap.groups.filter((g) => g.projectId === project.id).map((g) => g.id);

    const payload: P2pProjectRemovePayload = {
      fromNodeId: snap.me.irohNodeId || status?.nodeId || "iroh://local",
      fromName: snap.me.name,
      projectId: project.id,
      projectName: project.name,
      groupIds: projectGroupIds,
      ...(opts?.selfLeave ? { selfLeave: true, action: "leave" } : {}),
    };

    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const seen = new Set<string>();
    const targets: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
    for (const fid of removedFriendIds) {
      const friend = snap.friends.find((f) => f.id === fid);
      const nodeId = friend?.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const dedupKey = rawId || nodeId;
      if (!friend || !nodeId || !dedupKey || (myRawId && rawId === myRawId) || nodeId === snap.me.irohNodeId || seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);
      targets.push({ peerNodeId: nodeId, peerUrl: this.resolvePeerHttpUrl(nodeId, friend.note) });
    }

    const results: PushPeerDeliveryResult[] = [];
    let delivered = 0;
    for (const target of targets) {
      const cursor = this.ensureCursor(target.peerNodeId, target.peerUrl);
      const res = await this.sendPeerRequest(
        target.peerNodeId,
        "/api/p2p/project-remove",
        payload as unknown as Record<string, unknown>,
        { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs ?? 6_000 },
      );
      if (res.ok) {
        delivered += 1;
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: true });
      } else {
        this.enqueueOutbox({
          peerNodeId: target.peerNodeId,
          reqPath: "/api/p2p/project-remove",
          dedupeKey: `project-remove:${project.id}`,
          body: payload as unknown as Record<string, unknown>,
          lastError: res.error ?? "Project remove delivery failed",
        });
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: false, error: res.error });
      }
    }

    return {
      ok: targets.length === 0 || delivered > 0,
      attempted: targets.length,
      delivered,
      results,
    };
  }

  public handleIncomingProjectRemove(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): { ok: boolean; removed?: boolean; projectId?: string; affectedGroupIds?: string[]; error?: string } {
    const projectId = typeof body.projectId === "string" ? body.projectId.trim() : "";
    if (!projectId) {
      return { ok: false, error: "Invalid project-remove: missing projectId" };
    }
    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const rawId = normalizeRawNodeId(rawFromInput);
    if (!rawId) {
      return { ok: false, error: "Invalid project-remove: missing fromNodeId" };
    }
    const isSelfLeave = body.selfLeave === true || body.action === "leave";
    const incomingGroupIds = new Set(
      Array.isArray(body.groupIds)
        ? body.groupIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())
        : [],
    );

    const outcome = this.store.mutate("p2p_project_remove_received", (snap, helpers) => {
      const project = snap.projects.find((p) => p.id === projectId);
      const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
      const projOwnerRaw = normalizeRawNodeId(project?.ownerNodeId ?? "");
      const senderFriend = snap.friends.find(
        (f) =>
          normalizeRawNodeId(f.irohNodeId) === rawId &&
          !f.removedByPeer &&
          f.status !== "pending_in" &&
          f.status !== "pending_out",
      );
      if (!senderFriend) {
        return {
          ok: false,
          removed: false,
          projectId,
          affectedGroupIds: [] as string[],
          error: "Rejected project-remove from unknown, unaccepted, or removed peer",
        };
      }

      // Self-leave: sender removed themselves from the project and all groups belonging to this project
      if (isSelfLeave) {
        const now = Date.now();
        let removedFromProject = false;
        if (project && project.memberFriendIds.includes(senderFriend.id)) {
          project.memberFriendIds = project.memberFriendIds.filter((id) => id !== senderFriend.id);
          project.updatedAt = now;
          removedFromProject = true;
        }
        const affectedGroupIds: string[] = [];
        for (const group of snap.groups) {
          if (group.projectId === projectId && group.memberFriendIds.includes(senderFriend.id)) {
            group.memberFriendIds = group.memberFriendIds.filter((id) => id !== senderFriend.id);
            group.updatedAt = now;
            affectedGroupIds.push(group.id);
          }
        }
        return {
          ok: true,
          removed: removedFromProject || affectedGroupIds.length > 0,
          projectId,
          affectedGroupIds,
        };
      }

      // Guard: NEVER allow a non-owner remote peer to remove the local owner or dissolve a locally-owned project
      if (project && myRawId && projOwnerRaw && projOwnerRaw === myRawId && rawId !== myRawId) {
        return {
          ok: false,
          removed: false,
          projectId,
          affectedGroupIds: [] as string[],
          error: "无权移出团队主人或解散对方拥有的团队",
        };
      }

      // Guard: verify sender is project owner or admin (not a random member kicking someone else)
      if (project) {
        const senderRole = resolveTeamMemberRole(project, senderFriend.id, snap.me.irohNodeId, snap.friends);
        const senderAuthorized =
          (Boolean(projOwnerRaw) && rawId === projOwnerRaw) ||
          senderRole === "owner" ||
          senderRole === "admin" ||
          (!projOwnerRaw && project.memberFriendIds.includes(senderFriend.id));
        if (!senderAuthorized) {
          return {
            ok: false,
            removed: false,
            projectId,
            affectedGroupIds: [] as string[],
            error: "仅团队主人或管理员可移出成员或解散团队",
          };
        }
      }

      const candidateGroups = snap.groups.filter(
        (g) => g.projectId === projectId || (incomingGroupIds.has(g.id) && (!g.projectId || g.projectId === projectId)),
      );
      const affectedGroups = candidateGroups.filter((g) => {
        const gOwnerRaw = normalizeRawNodeId(g.ownerNodeId ?? "");
        const gParentProj = g.projectId ? snap.projects.find((p) => p.id === g.projectId) : null;
        const gParentOwnerRaw = normalizeRawNodeId(gParentProj?.ownerNodeId ?? "");
        const localOwnsGroup = Boolean(
          myRawId &&
            ((gOwnerRaw && gOwnerRaw === myRawId) ||
              (!gOwnerRaw && gParentOwnerRaw && gParentOwnerRaw === myRawId)),
        );
        if (localOwnsGroup && rawId !== myRawId) {
          return false;
        }
        if (!project) {
          // When local project record is absent, authorize against each affected group's owner/parent role
          const gParentRole = gParentProj
            ? resolveTeamMemberRole(gParentProj, senderFriend.id, snap.me.irohNodeId, snap.friends)
            : "member";
          const hasKnownOwner = Boolean(gOwnerRaw || gParentOwnerRaw);
          const senderAuthForGroup =
            (Boolean(gOwnerRaw) && rawId === gOwnerRaw) ||
            (Boolean(gParentOwnerRaw) && rawId === gParentOwnerRaw) ||
            gParentRole === "owner" ||
            gParentRole === "admin" ||
            (!hasKnownOwner && g.projectId === projectId && g.memberFriendIds.includes(senderFriend.id));
          if (!senderAuthForGroup) {
            return false;
          }
        }
        return true;
      });
      if (!project && candidateGroups.length > 0 && affectedGroups.length === 0) {
        return {
          ok: false,
          removed: false,
          projectId,
          affectedGroupIds: [] as string[],
          error: "仅团队主人或管理员可移出成员或解散团队",
        };
      }
      if (!project && affectedGroups.length === 0) {
        return { ok: true, removed: false, projectId, affectedGroupIds: [] as string[] };
      }

      const now = Date.now();
      const projectName =
        project?.name ||
        (typeof body.projectName === "string" && body.projectName.trim() ? body.projectName.trim() : projectId);

      if (project && senderFriend) {
        project.memberFriendIds = project.memberFriendIds.filter((id) => id !== senderFriend.id);
        project.updatedAt = now;
      }

      const affectedGroupIds: string[] = [];
      for (const group of affectedGroups) {
        if (senderFriend) {
          group.memberFriendIds = group.memberFriendIds.filter((id) => id !== senderFriend.id);
        } else {
          group.memberFriendIds = [];
        }
        group.removedByPeer = true;
        group.removedAt = now;
        affectedGroupIds.push(group.id);

        const thread = snap.threads.find((t) => t.id === group.threadId);
        const noticeText = `你已被移出项目「${projectName}」（群聊「${group.name}」历史记录已保留）`;
        const dedupMsgId = `msg_prj_rem_${projectId}_${group.id}_${(rawId || "peer").slice(0, 12)}`;
        const threadMsgs = (snap.messagesByThread[group.threadId] ??= []);
        if (!threadMsgs.some((m) => m.id === dedupMsgId || m.text === noticeText)) {
          const msg: Message = {
            id: dedupMsgId,
            threadId: group.threadId,
            role: "system",
            kind: "text",
            text: noticeText,
            createdAt: now,
          };
          threadMsgs.push(msg);
          this.seenMessageIds.add(msg.id);
          if (thread) {
            thread.lastMessagePreview = noticeText;
            thread.lastMessageAt = now;
          }
          helpers.emitMessage(msg);
        }
      }

      const fromName =
        typeof body.fromName === "string" && body.fromName.trim()
          ? body.fromName.trim()
          : (senderFriend?.name ?? "项目管理员");
      const inbox = (snap.inbox ??= []);
      inbox.unshift({
        id: makeId("inb"),
        kind: "group_removed",
        title: `已移出项目「${projectName}」`,
        body: `你已被移出项目「${projectName}」，历史聊天记录与文档已保留。`,
        fromNodeId: rawFromInput || remoteNodeId || "",
        fromName,
        fromAvatarUrl: senderFriend?.avatarUrl ?? null,
        groupId: affectedGroupIds[0] ?? null,
        projectId,
        status: "info",
        read: false,
        createdAt: now,
      });

      return { ok: true, removed: true, projectId, affectedGroupIds };
    });

    if (outcome.removed) {
      void notifyPairedMobiles({ kind: "inbox" }, { baseDir: this.store.dataDir }).catch(() => {});
    }

    return outcome;
  }

  public async broadcastProfileUpdate(
    opts?: { timeoutMs?: number; friendIds?: string[] },
  ): Promise<GroupSyncDispatchResult> {
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const payload: P2pProfileUpdatePayload = {
      fromNodeId: snap.me.irohNodeId || status?.nodeId || "iroh://local",
      name: snap.me.name,
      bio: snap.me.bio ?? "",
      avatarUrl: snap.me.avatarUrl ?? null,
      presence: snap.me.presence ?? "online",
      appVersion: getLocalAppVersion(),
      relayUrl: status?.relayUrl ?? null,
      directAddrs: status?.directAddrs ?? [],
      updatedAt: Date.now(),
    };

    const filterIds = opts?.friendIds && opts.friendIds.length > 0 ? new Set(opts.friendIds) : null;
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const seen = new Set<string>();
    const targets: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
    for (const friend of snap.friends) {
      if (filterIds && !filterIds.has(friend.id)) continue;
      if (friend.removedByPeer || friend.status === "pending_in" || friend.status === "pending_out") {
        continue;
      }
      const nodeId = friend.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const dedupKey = rawId || nodeId;
      if (!nodeId || !dedupKey || (myRawId && rawId === myRawId) || nodeId === snap.me.irohNodeId || seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);
      targets.push({ peerNodeId: nodeId, peerUrl: this.resolvePeerHttpUrl(nodeId, friend.note) });
    }

    const results = await Promise.all(
      targets.map(async (target): Promise<PushPeerDeliveryResult> => {
        const cursor = this.ensureCursor(target.peerNodeId, target.peerUrl);
        const res = await this.sendPeerRequest(
          target.peerNodeId,
          "/api/p2p/profile-update",
          payload as unknown as Record<string, unknown>,
          { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs ?? 4_000 },
        );
        if (res.ok) {
          cursor.lastError = null;
          return { peerNodeId: target.peerNodeId, transport: res.transport, ok: true };
        }
        this.enqueueOutbox({
          peerNodeId: target.peerNodeId,
          reqPath: "/api/p2p/profile-update",
          dedupeKey: "profile-update",
          body: payload as unknown as Record<string, unknown>,
          lastError: res.error ?? "Profile update delivery failed",
        });
        return { peerNodeId: target.peerNodeId, transport: res.transport, ok: false, error: res.error };
      }),
    );

    const delivered = results.filter((r) => r.ok).length;
    return {
      ok: targets.length === 0 || delivered > 0,
      attempted: targets.length,
      delivered,
      results,
    };
  }

  public handleIncomingProfileUpdate(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): { ok: boolean; updated?: boolean; friendId?: string; friend?: Friend; error?: string } {
    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : typeof body.nodeId === "string" && body.nodeId.trim()
          ? body.nodeId.trim()
          : (remoteNodeId ?? "");
    const parsedInput = parsePeerCard(rawFromInput);
    const rawId = parsedInput.rawNodeId || normalizeRawNodeId(remoteNodeId);
    if (!rawId) {
      return { ok: false, error: "Invalid profile-update: missing fromNodeId" };
    }

    const relayUrl =
      typeof body.relayUrl === "string" && body.relayUrl.trim()
        ? body.relayUrl.trim()
        : parsedInput.relayUrl;
    const directAddrs = Array.isArray(body.directAddrs)
      ? body.directAddrs
          .filter((a): a is string => typeof a === "string" && a.trim().length > 0)
          .map((a) => a.trim())
      : parsedInput.directAddrs;

    return this.store.mutate("p2p_profile_updated", (snap) => {
      const friend = snap.friends.find(
        (f) => normalizeRawNodeId(f.irohNodeId) === rawId && !f.removedByPeer,
      );
      if (!friend) {
        return { ok: true, updated: false };
      }

      if (typeof body.name === "string" && body.name.trim()) {
        friend.name = body.name.trim();
        const dmThread = snap.threads.find((t) => t.id === friend.dmThreadId);
        if (dmThread) {
          dmThread.title = friend.name;
        }
      }
      if (typeof body.bio === "string") {
        friend.bio = body.bio.trim();
      }
      const incomingAppVersion = normalizeIncomingAppVersion(body.appVersion);
      if (incomingAppVersion) {
        friend.appVersion = incomingAppVersion;
      }
      if (body.avatarUrl === null || typeof body.avatarUrl === "string") {
        const rawAvatar =
          typeof body.avatarUrl === "string" && body.avatarUrl.trim()
            ? body.avatarUrl.trim()
            : null;
        friend.avatarUrl = externalizeInlineAvatar(this.store.dataDir, rawAvatar);
      }
      if (body.presence === "online" || body.presence === "focus" || body.presence === "busy") {
        if (friend.status !== "pending_in" && friend.status !== "pending_out") {
          friend.status = "online";
          friend.lastSeenAt = Date.now();
        }
      }
      if (relayUrl || directAddrs.length > 0) {
        friend.irohNodeId = mergeRelayIntoNodeId(
          friend.irohNodeId || `iroh://${rawId}`,
          relayUrl,
          directAddrs,
        );
      }

      this.markPeerOnline(rawFromInput || remoteNodeId || `iroh://${rawId}`, { skipStoreMutation: true });
      return { ok: true, updated: true, friendId: friend.id, friend: structuredClone(friend) };
    });
  }

  /**
   * Broadcasts an owned bot's updated visible profile (avatarShape, avatarColor, avatarUrl,
   * name, title, model, engine, etc.) to all connected peers sharing this bot in any group,
   * project, or callPolicy.allowedCallers. Never blocks the HTTP caller when fire-and-forget.
   */
  public async syncBotProfileToPeers(
    botId: string,
    opts?: { timeoutMs?: number },
  ): Promise<GroupSyncDispatchResult> {
    const snap = this.store.getSnapshotReadOnly();
    const bot = snap.bots.find((b) => b.id === botId);
    if (!bot || bot.isRemoteFriendBot === true) {
      return { ok: true, attempted: 0, delivered: 0, results: [] };
    }

    const status = this.p2p?.getStatus();
    const fromNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const botProfile = toBotProfile(bot, fromNodeId, snap.me.name);
    const payload: P2pBotProfileUpdatePayload = {
      fromNodeId,
      ownerName: snap.me.name,
      botProfile,
      updatedAt: Date.now(),
    };

    const sharedFriendIds = new Set<string>();
    const sharedNodeRawIds = new Set<string>();
    for (const grp of snap.groups ?? []) {
      if ((grp.memberBotIds ?? []).includes(botId)) {
        for (const fid of grp.memberFriendIds ?? []) sharedFriendIds.add(fid);
      }
    }
    for (const proj of snap.projects ?? []) {
      if ((proj.botIds ?? []).includes(botId) || (proj.memberBotIds ?? []).includes(botId)) {
        for (const fid of proj.memberFriendIds ?? []) sharedFriendIds.add(fid);
      }
    }
    const allowedCallers = bot.callPolicy?.allowedCallers ?? [];
    const allowAllFriends = allowedCallers.includes("*");
    for (const caller of allowedCallers) {
      if (typeof caller === "string" && caller.trim() && caller !== "*") {
        sharedFriendIds.add(caller.trim());
        const r = normalizeRawNodeId(caller);
        if (r) sharedNodeRawIds.add(r);
      }
    }

    const seen = new Set<string>();
    const targets: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
    for (const friend of snap.friends ?? []) {
      if (friend.removedByPeer || friend.status === "pending_in" || friend.status === "pending_out") {
        continue;
      }
      const nodeId = friend.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const isSharedWithFriend =
        allowAllFriends ||
        sharedFriendIds.has(friend.id) ||
        (rawId ? sharedNodeRawIds.has(rawId) : false);
      if (!isSharedWithFriend) continue;
      const dedupKey = rawId || nodeId;
      if (!nodeId || !dedupKey || (myRawId && rawId === myRawId) || nodeId === snap.me.irohNodeId || seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);
      targets.push({ peerNodeId: nodeId, peerUrl: this.resolvePeerHttpUrl(nodeId, friend.note) });
    }

    const results = await Promise.all(
      targets.map(async (target): Promise<PushPeerDeliveryResult> => {
        const cursor = this.ensureCursor(target.peerNodeId, target.peerUrl);
        const res = await this.sendPeerRequest(
          target.peerNodeId,
          "/api/p2p/bot-profile-update",
          payload as unknown as Record<string, unknown>,
          { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs ?? 4_000 },
        );
        if (res.ok) {
          cursor.lastError = null;
          return { peerNodeId: target.peerNodeId, transport: res.transport, ok: true };
        }
        this.enqueueOutbox({
          peerNodeId: target.peerNodeId,
          reqPath: "/api/p2p/bot-profile-update",
          dedupeKey: `bot-profile-update:${botId}`,
          body: payload as unknown as Record<string, unknown>,
          lastError: res.error ?? "Bot profile update delivery failed",
        });
        return { peerNodeId: target.peerNodeId, transport: res.transport, ok: false, error: res.error };
      }),
    );

    const delivered = results.filter((r) => r.ok).length;
    return {
      ok: targets.length === 0 || delivered > 0,
      attempted: targets.length,
      delivered,
      results,
    };
  }

  public handleIncomingBotProfileUpdate(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): { ok: boolean; updated?: boolean; botId?: string; error?: string } {
    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : typeof body.nodeId === "string" && body.nodeId.trim()
          ? body.nodeId.trim()
          : (remoteNodeId ?? "");
    const parsedInput = parsePeerCard(rawFromInput);
    const rawId = parsedInput.rawNodeId || normalizeRawNodeId(remoteNodeId);
    if (!rawId) {
      return { ok: false, error: "Invalid bot-profile-update: missing fromNodeId" };
    }

    const rawProfile =
      body.botProfile && typeof body.botProfile === "object"
        ? (body.botProfile as P2pBotProfile)
        : null;
    if (!rawProfile || typeof rawProfile.id !== "string" || !rawProfile.id.trim()) {
      return { ok: false, error: "Invalid bot-profile-update: missing botProfile.id" };
    }
    const botId = rawProfile.id.trim();

    const snapRO = this.store.getSnapshotReadOnly();
    const friend = (snapRO.friends ?? []).find(
      (f) =>
        normalizeRawNodeId(f.irohNodeId) === rawId &&
        !f.removedByPeer &&
        f.status !== "pending_in" &&
        f.status !== "pending_out",
    );
    if (!friend) {
      return { ok: true, updated: false, botId };
    }

    const ownerName =
      (typeof body.ownerName === "string" && body.ownerName.trim() ? body.ownerName.trim() : "") ||
      friend.name ||
      "P2P 好友";
    const normalizedProfile: P2pBotProfile =
      typeof rawProfile.avatarUrl === "string" && rawProfile.avatarUrl.startsWith("data:")
        ? {
            ...rawProfile,
            avatarUrl: externalizeInlineAvatar(this.store.dataDir, rawProfile.avatarUrl),
          }
        : rawProfile;

    const existing = snapRO.bots.find((b) => b.id === botId);
    if (existing) {
      if (existing.isRemoteFriendBot !== true || existing.ownerId === snapRO.me.id) {
        return { ok: true, updated: false, botId };
      }
      const existingOwnerRaw = normalizeRawNodeId(existing.ownerNodeId ?? "");
      if (existingOwnerRaw && existingOwnerRaw !== rawId) {
        return { ok: true, updated: false, botId };
      }

      const updated = this.store.patchBotEntityFast(
        botId,
        (bot, dmThread) => {
          let changed = false;
          if (typeof normalizedProfile.name === "string" && normalizedProfile.name.trim() && bot.name !== normalizedProfile.name.trim()) {
            bot.name = normalizedProfile.name.trim();
            changed = true;
          }
          if (typeof normalizedProfile.title === "string" && bot.title !== normalizedProfile.title) {
            bot.title = normalizedProfile.title;
            changed = true;
          }
          if (bot.localModelOverride !== true) {
            if (normalizedProfile.engine && bot.engine !== normalizedProfile.engine) {
              bot.engine = normalizedProfile.engine;
              changed = true;
            }
            if (typeof normalizedProfile.model === "string" && normalizedProfile.model.trim() && bot.model !== normalizedProfile.model.trim()) {
              bot.model = normalizedProfile.model.trim();
              changed = true;
            }
          }
          const incomingShape =
            typeof normalizedProfile.avatarShape === "string" && normalizedProfile.avatarShape.trim()
              ? normalizedProfile.avatarShape.trim()
              : null;
          const incomingColor =
            typeof normalizedProfile.avatarColor === "string" && normalizedProfile.avatarColor.trim()
              ? normalizedProfile.avatarColor.trim()
              : null;
          if (incomingShape && bot.avatarShape !== incomingShape) {
            bot.avatarShape = incomingShape;
            changed = true;
          }
          if (incomingColor && bot.avatarColor !== incomingColor) {
            bot.avatarColor = incomingColor;
            changed = true;
          }
          if (normalizedProfile.avatarUrl !== undefined && bot.avatarUrl !== normalizedProfile.avatarUrl) {
            bot.avatarUrl = normalizedProfile.avatarUrl;
            changed = true;
          }
          if (normalizedProfile.mascotExpression !== undefined && bot.mascotExpression !== normalizedProfile.mascotExpression) {
            bot.mascotExpression = normalizedProfile.mascotExpression;
            changed = true;
          }
          if (ownerName && bot.ownerName !== ownerName) {
            bot.ownerName = ownerName;
            changed = true;
          }
          if (typeof normalizedProfile.ownerDeviceName === "string" && bot.ownerDeviceName !== normalizedProfile.ownerDeviceName) {
            bot.ownerDeviceName = normalizedProfile.ownerDeviceName;
            changed = true;
          }
          if (Array.isArray(normalizedProfile.ownerAvailableModels) && normalizedProfile.ownerAvailableModels.length > 0) {
            bot.ownerAvailableModels = normalizedProfile.ownerAvailableModels;
            changed = true;
          }
          if (dmThread) {
            if (dmThread.title !== bot.name) {
              dmThread.title = bot.name;
              changed = true;
            }
            const nextSubtitle = `${bot.title} · ${bot.model}`;
            if (dmThread.subtitle !== nextSubtitle) {
              dmThread.subtitle = nextSubtitle;
              changed = true;
            }
          }
          return changed;
        },
        { reason: "p2p_bot_profile_updated" },
      );
      if (updated) {
        this.avatarCache.delete(botId);
      }
      this.markPeerOnline(rawFromInput || remoteNodeId || `iroh://${rawId}`, { skipStoreMutation: true });
      return { ok: true, updated, botId };
    }

    const updated = this.store.mutate("p2p_bot_profile_updated", (snap) => {
      return this.mergeRemoteBotProfileIntoSnapshot(snap, normalizedProfile, rawId, ownerName);
    });
    this.markPeerOnline(rawFromInput || remoteNodeId || `iroh://${rawId}`, { skipStoreMutation: true });
    return { ok: true, updated, botId };
  }

  public async pushDocUpdate(
    doc: DocItem,
    opts?: { timeoutMs?: number },
  ): Promise<GroupSyncDispatchResult> {
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const targetFriendIds = new Set<string>();
    const isPrivateDoc = doc.visibility === "private";

    if (!isPrivateDoc) {
      if (doc.projectId && !doc.groupId) {
        const proj = snap.projects.find((p) => p.id === doc.projectId);
        if (proj) {
          for (const fid of proj.memberFriendIds) targetFriendIds.add(fid);
        }
        for (const grp of snap.groups) {
          if (grp.projectId === doc.projectId) {
            for (const fid of grp.memberFriendIds) targetFriendIds.add(fid);
          }
        }
      }
      if (doc.groupId) {
        const grp = snap.groups.find((g) => g.id === doc.groupId);
        if (grp) {
          for (const fid of grp.memberFriendIds) targetFriendIds.add(fid);
        }
      }
    }

    if (Array.isArray(doc.grants)) {
      for (const grant of doc.grants) {
        if (grant.targetKind === "friend" && grant.targetId) {
          targetFriendIds.add(grant.targetId);
        } else if (!isPrivateDoc && grant.targetKind === "project" && grant.targetId) {
          const proj = snap.projects.find((p) => p.id === grant.targetId);
          if (proj) {
            for (const fid of proj.memberFriendIds) targetFriendIds.add(fid);
          }
        }
      }
    }

    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);

    // Include doc owner if remote (check ownerNodeId against our local node ID as well as ownerId)
    // so edits by a teammate on a 1:1 shared doc reliably push back to the owner.
    const ownerNodeRaw = normalizeRawNodeId(doc.ownerNodeId ?? "");
    const ownerIdRaw = normalizeRawNodeId(doc.ownerId ?? "");
    const isRemoteOwner =
      doc.isRemoteShared === true ||
      (Boolean(ownerNodeRaw) && (!myRawId || ownerNodeRaw !== myRawId)) ||
      (Boolean(doc.ownerId) && doc.ownerId !== snap.me.id && doc.ownerId !== "me" && doc.ownerId !== "u_me");
    if (isRemoteOwner) {
      const ownerFriend = snap.friends.find(
        (f) =>
          (doc.ownerId && f.id === doc.ownerId) ||
          (ownerNodeRaw && normalizeRawNodeId(f.irohNodeId) === ownerNodeRaw) ||
          (ownerIdRaw && normalizeRawNodeId(f.irohNodeId) === ownerIdRaw),
      );
      if (ownerFriend) {
        targetFriendIds.add(ownerFriend.id);
      }
    }

    const seen = new Set<string>();
    const targets: Array<{ friend: Friend; peerNodeId: string; peerUrl?: string | null }> = [];
    for (const fid of targetFriendIds) {
      const friend = snap.friends.find((f) => f.id === fid);
      if (!friend || friend.removedByPeer || friend.status === "pending_in" || friend.status === "pending_out") {
        continue;
      }
      const nodeId = friend.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const dedupKey = rawId || nodeId;
      if (!nodeId || !dedupKey || (myRawId && rawId === myRawId) || nodeId === snap.me.irohNodeId || seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);
      targets.push({ friend, peerNodeId: nodeId, peerUrl: this.resolvePeerHttpUrl(nodeId, friend.note) });
    }

    const fromNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";
    const fromName = snap.me.name;

    const results: PushPeerDeliveryResult[] = [];
    let delivered = 0;
    for (const target of targets) {
      const payload = {
        fromNodeId,
        fromName,
        doc: sanitizeDocForP2p(doc, snap, target.friend),
      };
      const cursor = this.ensureCursor(target.peerNodeId, target.peerUrl);
      const res = await this.sendPeerRequest(
        target.peerNodeId,
        "/api/p2p/sync/doc",
        payload as unknown as Record<string, unknown>,
        { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs ?? 6_000 },
      );
      if (res.ok) {
        delivered += 1;
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: true });
      } else {
        this.enqueueOutbox({
          peerNodeId: target.peerNodeId,
          reqPath: "/api/p2p/sync/doc",
          dedupeKey: `doc-sync:${doc.id}:${normalizeRawNodeId(target.peerNodeId) || target.peerNodeId}`,
          body: payload as unknown as Record<string, unknown>,
          lastError: res.error ?? "Doc sync delivery failed",
        });
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: false, error: res.error });
      }
    }

    return {
      ok: targets.length === 0 || delivered > 0,
      attempted: targets.length,
      delivered,
      results,
    };
  }

  public async pushDocDelete(
    docId: string,
    projectId: string | null,
    deletedAt = Date.now(),
    deletedDoc?: Partial<DocItem> | null,
    opts?: { timeoutMs?: number },
  ): Promise<GroupSyncDispatchResult> {
    const cleanDocId = docId.trim();
    if (!cleanDocId) {
      return { ok: false, attempted: 0, delivered: 0, results: [] };
    }
    this.recordDocTombstone(cleanDocId, deletedAt);

    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const targetFriendIds = new Set<string>();
    const isPrivateDoc = deletedDoc?.visibility === "private";

    if (!isPrivateDoc) {
      const effectiveProjectId = projectId ?? deletedDoc?.projectId ?? null;
      if (effectiveProjectId && !deletedDoc?.groupId) {
        const proj = snap.projects.find((p) => p.id === effectiveProjectId);
        if (proj) {
          for (const fid of proj.memberFriendIds) targetFriendIds.add(fid);
        }
        for (const grp of snap.groups) {
          if (grp.projectId === effectiveProjectId) {
            for (const fid of grp.memberFriendIds) targetFriendIds.add(fid);
          }
        }
      }
      if (deletedDoc?.groupId) {
        const grp = snap.groups.find((g) => g.id === deletedDoc.groupId);
        if (grp) {
          for (const fid of grp.memberFriendIds) targetFriendIds.add(fid);
        }
      }
    }

    if (Array.isArray(deletedDoc?.grants)) {
      for (const grant of deletedDoc.grants) {
        if (grant.targetKind === "friend" && grant.targetId) {
          targetFriendIds.add(grant.targetId);
        } else if (!isPrivateDoc && grant.targetKind === "project" && grant.targetId) {
          const proj = snap.projects.find((p) => p.id === grant.targetId);
          if (proj) {
            for (const fid of proj.memberFriendIds) targetFriendIds.add(fid);
          }
        }
      }
    }

    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    if (deletedDoc) {
      const ownerNodeRaw = normalizeRawNodeId(deletedDoc.ownerNodeId ?? "");
      const ownerIdRaw = normalizeRawNodeId(deletedDoc.ownerId ?? "");
      const isRemoteOwner =
        deletedDoc.isRemoteShared === true ||
        (Boolean(ownerNodeRaw) && (!myRawId || ownerNodeRaw !== myRawId)) ||
        (Boolean(deletedDoc.ownerId) && deletedDoc.ownerId !== snap.me.id && deletedDoc.ownerId !== "me" && deletedDoc.ownerId !== "u_me");
      if (isRemoteOwner) {
        const ownerFriend = snap.friends.find(
          (f) =>
            (deletedDoc.ownerId && f.id === deletedDoc.ownerId) ||
            (ownerNodeRaw && normalizeRawNodeId(f.irohNodeId) === ownerNodeRaw) ||
            (ownerIdRaw && normalizeRawNodeId(f.irohNodeId) === ownerIdRaw),
        );
        if (ownerFriend) targetFriendIds.add(ownerFriend.id);
      }
    }

    const seen = new Set<string>();
    const targets: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
    for (const fid of targetFriendIds) {
      const friend = snap.friends.find((f) => f.id === fid);
      if (!friend || friend.removedByPeer || friend.status === "pending_in" || friend.status === "pending_out") {
        continue;
      }
      const nodeId = friend.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const dedupKey = rawId || nodeId;
      if (!nodeId || !dedupKey || (myRawId && rawId === myRawId) || nodeId === snap.me.irohNodeId || seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);
      targets.push({ peerNodeId: nodeId, peerUrl: this.resolvePeerHttpUrl(nodeId, friend.note) });
    }

    const fromNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";
    const fromName = snap.me.name;
    const payload = {
      fromNodeId,
      fromName,
      deleted: true,
      docId: cleanDocId,
      projectId: projectId ?? deletedDoc?.projectId ?? null,
      deletedAt,
    };

    const results: PushPeerDeliveryResult[] = [];
    let delivered = 0;
    for (const target of targets) {
      const cursor = this.ensureCursor(target.peerNodeId, target.peerUrl);
      const res = await this.sendPeerRequest(
        target.peerNodeId,
        "/api/p2p/sync/doc",
        payload as unknown as Record<string, unknown>,
        { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs ?? 6_000 },
      );
      if (res.ok) {
        delivered += 1;
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: true });
      } else {
        this.enqueueOutbox({
          peerNodeId: target.peerNodeId,
          reqPath: "/api/p2p/sync/doc",
          dedupeKey: `doc-delete:${cleanDocId}:${normalizeRawNodeId(target.peerNodeId) || target.peerNodeId}`,
          body: payload as unknown as Record<string, unknown>,
          lastError: res.error ?? "Doc delete sync delivery failed",
        });
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: false, error: res.error });
      }
    }

    return {
      ok: targets.length === 0 || delivered > 0,
      attempted: targets.length,
      delivered,
      results,
    };
  }

  public async pushDocRevoke(
    docId: string,
    revokedFriendIds: string[],
    projectId: string | null = null,
    opts?: { timeoutMs?: number },
  ): Promise<GroupSyncDispatchResult> {
    const cleanDocId = docId.trim();
    if (!cleanDocId || revokedFriendIds.length === 0) {
      return { ok: true, attempted: 0, delivered: 0, results: [] };
    }
    // IMPORTANT: Do NOT record a local owner delete tombstone — the owner still keeps the doc!
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const seen = new Set<string>();
    const targets: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
    for (const fid of revokedFriendIds) {
      const friend = snap.friends.find((f) => f.id === fid);
      if (!friend || friend.removedByPeer || friend.status === "pending_in" || friend.status === "pending_out") {
        continue;
      }
      const nodeId = friend.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const dedupKey = rawId || nodeId;
      if (!nodeId || !dedupKey || (myRawId && rawId === myRawId) || nodeId === snap.me.irohNodeId || seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);
      targets.push({ peerNodeId: nodeId, peerUrl: this.resolvePeerHttpUrl(nodeId, friend.note) });
    }

    const fromNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";
    const fromName = snap.me.name;
    const payload = {
      fromNodeId,
      fromName,
      deleted: true,
      revoked: true,
      docId: cleanDocId,
      projectId,
      deletedAt: Date.now(),
    };

    const results: PushPeerDeliveryResult[] = [];
    let delivered = 0;
    for (const target of targets) {
      const cursor = this.ensureCursor(target.peerNodeId, target.peerUrl);
      const res = await this.sendPeerRequest(
        target.peerNodeId,
        "/api/p2p/sync/doc",
        payload as unknown as Record<string, unknown>,
        { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs ?? 6_000 },
      );
      if (res.ok) {
        delivered += 1;
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: true });
      } else {
        this.enqueueOutbox({
          peerNodeId: target.peerNodeId,
          reqPath: "/api/p2p/sync/doc",
          dedupeKey: `doc-revoke:${cleanDocId}:${normalizeRawNodeId(target.peerNodeId) || target.peerNodeId}`,
          body: payload as unknown as Record<string, unknown>,
          lastError: res.error ?? "Doc revoke sync delivery failed",
        });
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: false, error: res.error });
      }
    }

    return {
      ok: targets.length === 0 || delivered > 0,
      attempted: targets.length,
      delivered,
      results,
    };
  }

  public handleIncomingDocSync(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): { ok: boolean; docId?: string; deleted?: boolean; skippedStale?: boolean; error?: string } {
    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const rawId = normalizeRawNodeId(rawFromInput);

    // Handle tombstone / document deletion sync
    if (body.deleted === true) {
      const rawDocObj = (body.doc && typeof body.doc === "object" ? body.doc : null) as Partial<DocItem> | null;
      const deleteDocId =
        typeof body.docId === "string" && body.docId.trim()
          ? body.docId.trim()
          : typeof rawDocObj?.id === "string"
            ? rawDocObj.id.trim()
            : "";
      if (!deleteDocId) {
        return { ok: false, error: "Invalid doc delete payload: missing docId" };
      }
      const incomingProjectId =
        typeof body.projectId === "string" && body.projectId.trim() ? body.projectId.trim() : null;
      const now = Date.now();
      const deletedAt =
        typeof body.deletedAt === "number" && Number.isFinite(body.deletedAt) && body.deletedAt > 0
          ? body.deletedAt
          : now;

      return this.store.mutate("p2p_doc_deleted", (snap) => {
        const friend = rawId
          ? snap.friends.find(
              (f) =>
                normalizeRawNodeId(f.irohNodeId) === rawId &&
                !f.removedByPeer &&
                f.status !== "pending_in" &&
                f.status !== "pending_out",
            )
          : undefined;
        if (!friend) {
          return { ok: false, error: "Rejected doc delete from unknown or unaccepted peer" };
        }

        const existingDoc = snap.docs.find((d) => d.id === deleteDocId);
        if (existingDoc) {
          if (!canPeerWriteExistingDoc(snap, existingDoc, friend, rawId)) {
            return { ok: false, error: "Rejected unauthorized doc delete from peer" };
          }
        } else if (incomingProjectId) {
          const proj = snap.projects.find((p) => p.id === incomingProjectId);
          const inProj = Boolean(
            proj &&
              (proj.memberFriendIds.includes(friend.id) ||
                snap.groups.some((g) => !g.removedByPeer && g.projectId === proj.id && g.memberFriendIds.includes(friend.id))),
          );
          if (proj && !inProj) {
            return { ok: false, error: "Rejected doc delete for project sender does not belong to" };
          }
        }

        snap.docs = snap.docs.filter((d) => d.id !== deleteDocId);
        snap.artifacts = snap.artifacts.filter((a) => a.docId !== deleteDocId);
        if (body.revoked !== true) {
          this.recordDocTombstone(deleteDocId, deletedAt);
        }
        friend.status = "online";
        friend.lastSeenAt = now;
        this.markPeerOnline(rawFromInput || remoteNodeId || friend.irohNodeId, { skipStoreMutation: true });
        return { ok: true, docId: deleteDocId, deleted: true };
      });
    }

    const rawDoc = (body.doc && typeof body.doc === "object" ? body.doc : null) as Partial<DocItem> | null;
    const docId = typeof rawDoc?.id === "string" ? rawDoc.id.trim() : "";
    const title = typeof rawDoc?.title === "string" ? rawDoc.title.trim() : "";
    if (!rawDoc || !docId || !title) {
      return { ok: false, error: "Invalid doc sync payload: missing doc.id or doc.title" };
    }

    return this.store.mutate("p2p_doc_synced", (snap) => {
      const friend = rawId
        ? snap.friends.find(
            (f) =>
              normalizeRawNodeId(f.irohNodeId) === rawId &&
              !f.removedByPeer &&
              f.status !== "pending_in" &&
              f.status !== "pending_out",
          )
        : undefined;
      if (!friend) {
        return { ok: false, error: "Rejected doc sync from unknown or unaccepted peer" };
      }

      const existingDoc = snap.docs.find((d) => d.id === docId);
      const now = Date.now();
      const incomingUpdatedAt =
        typeof rawDoc.updatedAt === "number" && Number.isFinite(rawDoc.updatedAt) ? rawDoc.updatedAt : now;

      // Never resurrect a deleted doc whose tombstone is newer than or equal to incomingUpdatedAt
      const tombstoneAt = this.docTombstones[docId];
      if (typeof tombstoneAt === "number" && Number.isFinite(tombstoneAt) && incomingUpdatedAt <= tombstoneAt) {
        return { ok: true, docId, skippedStale: true };
      }

      if (existingDoc) {
        // Verify write authorization on existing doc (checking ownerNodeId, ownerId, grants, and shared scope)
        if (!canPeerWriteExistingDoc(snap, existingDoc, friend, rawId)) {
          return { ok: false, error: "Rejected unauthorized doc write from peer" };
        }

        // Enforce LWW updatedAt check
        if (
          typeof existingDoc.updatedAt === "number" &&
          Number.isFinite(existingDoc.updatedAt) &&
          incomingUpdatedAt < existingDoc.updatedAt
        ) {
          return { ok: true, docId: existingDoc.id, skippedStale: true };
        }
      } else {
        // New doc to receiver: if scoped to a known local project/group, verify sender is a member
        if (typeof rawDoc.groupId === "string" && rawDoc.groupId.trim()) {
          const grp = snap.groups.find((g) => g.id === rawDoc.groupId && !g.removedByPeer);
          if (grp && !grp.memberFriendIds.includes(friend.id)) {
            return { ok: false, error: "Rejected doc sync for group sender does not belong to" };
          }
        }
        if (typeof rawDoc.projectId === "string" && rawDoc.projectId.trim()) {
          const proj = snap.projects.find((p) => p.id === rawDoc.projectId);
          const inProj = Boolean(
            proj &&
              (proj.memberFriendIds.includes(friend.id) ||
                snap.groups.some((g) => !g.removedByPeer && g.projectId === proj.id && g.memberFriendIds.includes(friend.id))),
          );
          if (proj && !inProj) {
            return { ok: false, error: "Rejected doc sync for project sender does not belong to" };
          }
        }
      }

      const upserted = upsertIncomingDocIntoSnapshot(
        snap,
        { ...rawDoc, updatedAt: incomingUpdatedAt },
        rawDoc.projectId ?? existingDoc?.projectId ?? null,
        rawDoc.groupId ?? existingDoc?.groupId ?? null,
        now,
        { senderFriend: friend, senderRawNodeId: rawId, docTombstones: this.docTombstones },
      );
      if (!upserted) {
        return { ok: true, docId: existingDoc?.id ?? docId, skippedStale: true };
      }
      friend.status = "online";
      friend.lastSeenAt = now;
      this.markPeerOnline(rawFromInput || remoteNodeId || friend.irohNodeId, { skipStoreMutation: true });
      return { ok: true, docId: upserted.id, skippedStale: false };
    });
  }

  public async handleIncomingMiniAppProxy(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): Promise<{
    ok: boolean;
    status?: number;
    headers?: Record<string, string | string[]>;
    bodyBase64?: string;
    error?: string;
  }> {
    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const rawId = normalizeRawNodeId(rawFromInput);
    if (!rawId) {
      return { ok: false, error: "Missing caller node identity" };
    }

    const snap = this.store.getSnapshot();
    const friend = snap.friends.find(
      (f) =>
        normalizeRawNodeId(f.irohNodeId) === rawId &&
        !f.removedByPeer &&
        f.status !== "pending_in" &&
        f.status !== "pending_out",
    );
    if (!friend) {
      return { ok: false, error: "Unauthorized peer for miniapp proxy" };
    }
    this.markPeerOnline(rawFromInput || remoteNodeId || friend.irohNodeId);

    const appId = typeof body.appId === "string" ? body.appId.trim() : "";
    if (!appId) {
      return { ok: false, error: "Missing appId" };
    }
    const app = snap.miniApps.find((a) => a.id === appId);
    if (!app) {
      return { ok: false, error: `MiniApp not found: ${appId}` };
    }

    // Single Source of Truth authorization check for MiniApp proxy
    if (!canPeerReadMiniApp(snap, app, friend)) {
      return {
        ok: false,
        status: 403,
        error: "Forbidden: peer is not authorized to access this MiniApp",
      };
    }

    let targetBaseUrl: URL;
    try {
      targetBaseUrl = new URL((app.url || "").trim());
    } catch {
      return { ok: false, error: "MiniApp does not have a valid http/https url" };
    }
    if (targetBaseUrl.protocol !== "http:" && targetBaseUrl.protocol !== "https:") {
      return { ok: false, error: "MiniApp url must use http or https protocol" };
    }

    const rawSubPath = typeof body.subPath === "string" ? body.subPath : "";
    const normalizedSubPath = rawSubPath && !rawSubPath.startsWith("/") ? `/${rawSubPath}` : rawSubPath;
    const effectivePath = !normalizedSubPath || normalizedSubPath === "/" ? (targetBaseUrl.pathname || "/") : normalizedSubPath;
    const rawQuery = typeof body.query === "string" ? body.query.replace(/^\?/, "") : "";
    const params = new URLSearchParams(rawQuery);
    params.delete("token");
    if ((!normalizedSubPath || normalizedSubPath === "/") && targetBaseUrl.search) {
      for (const [k, v] of targetBaseUrl.searchParams.entries()) {
        if (!params.has(k)) params.append(k, v);
      }
    }
    const finalQuery = params.toString();
    const upstreamPathAndQuery = `${effectivePath}${finalQuery ? `?${finalQuery}` : ""}`;

    let resolvedTarget: URL;
    try {
      resolvedTarget = new URL(upstreamPathAndQuery, targetBaseUrl.origin);
    } catch {
      return { ok: false, error: "Invalid proxy target path" };
    }
    if (resolvedTarget.origin !== targetBaseUrl.origin) {
      return { ok: false, error: "Proxy target origin mismatch" };
    }

    const method = (typeof body.method === "string" && body.method.trim() ? body.method.trim() : "GET").toUpperCase();
    const forwardHeaders: Record<string, string> = {};
    if (body.headers && typeof body.headers === "object" && !Array.isArray(body.headers)) {
      for (const [rawKey, rawVal] of Object.entries(body.headers as Record<string, unknown>)) {
        const key = rawKey.toLowerCase();
        if (P2P_PROXY_HOP_BY_HOP_HEADERS.has(key) || key === "host" || key === "content-length") continue;
        if (typeof rawVal === "string") {
          forwardHeaders[key] = rawVal;
        } else if (Array.isArray(rawVal)) {
          forwardHeaders[key] = rawVal.map(String).join(", ");
        }
      }
    }
    forwardHeaders.host = targetBaseUrl.host;
    forwardHeaders["accept-encoding"] = "identity";

    const reqBodyBuf =
      typeof body.bodyBase64 === "string" && body.bodyBase64.length > 0 && method !== "GET" && method !== "HEAD"
        ? Buffer.from(body.bodyBase64, "base64")
        : null;
    if (reqBodyBuf && reqBodyBuf.length > 0) {
      forwardHeaders["content-length"] = String(reqBodyBuf.byteLength);
    }

    const transport = resolvedTarget.protocol === "https:" ? https : http;
    return await new Promise((resolve) => {
      let settled = false;
      const done = (result: {
        ok: boolean;
        status?: number;
        headers?: Record<string, string | string[]>;
        bodyBase64?: string;
        error?: string;
      }) => {
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };

      const proxyReq = transport.request(
        {
          protocol: resolvedTarget.protocol,
          hostname: resolvedTarget.hostname,
          port: resolvedTarget.port || (resolvedTarget.protocol === "https:" ? 443 : 80),
          method,
          path: `${resolvedTarget.pathname}${resolvedTarget.search}`,
          headers: forwardHeaders,
          timeout: 15_000,
        },
        (proxyRes) => {
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          proxyRes.on("data", (chunk: Buffer | string) => {
            const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
            totalBytes += buf.byteLength;
            if (totalBytes > MAX_P2P_PROXY_RESPONSE_BYTES) {
              proxyRes.destroy();
              proxyReq.destroy();
              done({ ok: false, error: "Upstream response exceeded 15 MB limit" });
              return;
            }
            chunks.push(buf);
          });
          proxyRes.on("end", () => {
            const resHeaders: Record<string, string | string[]> = {};
            for (const [k, v] of Object.entries(proxyRes.headers)) {
              if (v === undefined) continue;
              const lower = k.toLowerCase();
              if (P2P_PROXY_HOP_BY_HOP_HEADERS.has(lower)) continue;
              resHeaders[lower] = v;
            }
            done({
              ok: true,
              status: proxyRes.statusCode ?? 200,
              headers: resHeaders,
              bodyBase64: Buffer.concat(chunks).toString("base64"),
            });
          });
          proxyRes.on("error", (err) => {
            done({ ok: false, error: err.message });
          });
        },
      );

      proxyReq.on("timeout", () => {
        proxyReq.destroy(new Error("Upstream request timed out (15s)"));
      });
      proxyReq.on("error", (err) => {
        done({ ok: false, error: err.message });
      });

      if (reqBodyBuf && reqBodyBuf.length > 0) {
        proxyReq.write(reqBodyBuf);
      }
      proxyReq.end();
    });
  }

  public async relayMiniAppProxyRequest(
    app: MiniAppItem,
    reqPayload: {
      method: string;
      subPath: string;
      query: string;
      headers: Record<string, string>;
      bodyBase64?: string;
    },
  ): Promise<{
    ok: boolean;
    status?: number;
    headers?: Record<string, string | string[]>;
    bodyBase64?: string;
    peerNodeId?: string;
    error?: string;
  }> {
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const fromNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";
    const myRawId = normalizeRawNodeId(fromNodeId);

    const seen = new Set<string>();
    const targets: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
    const addFriendCandidate = (friend: Friend | undefined) => {
      if (!friend || friend.removedByPeer || friend.status === "pending_in" || friend.status === "pending_out") return;
      const nodeId = friend.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const dedupKey = rawId || nodeId;
      if (!nodeId || !dedupKey || (myRawId && rawId === myRawId) || nodeId === snap.me.irohNodeId || seen.has(dedupKey)) {
        return;
      }
      seen.add(dedupKey);
      targets.push({ peerNodeId: nodeId, peerUrl: this.resolvePeerHttpUrl(nodeId, friend.note) });
    };

    // 1. Prioritize last-working peer & explicit MiniApp owner FIRST so we never stall on offline teammates
    const cachedPeerNode = this.miniAppOwnerPeerCache.get(app.id);
    if (cachedPeerNode) {
      const cachedRaw = normalizeRawNodeId(cachedPeerNode);
      addFriendCandidate(
        snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === cachedRaw || f.irohNodeId === cachedPeerNode),
      );
    }
    const appMeta = app as MiniAppItem & { ownerNodeId?: string | null; ownerFriendId?: string | null };
    if (appMeta.ownerFriendId) {
      addFriendCandidate(snap.friends.find((f) => f.id === appMeta.ownerFriendId));
    }
    if (appMeta.ownerNodeId) {
      const appOwnerRaw = normalizeRawNodeId(appMeta.ownerNodeId);
      if (appOwnerRaw && (!myRawId || appOwnerRaw !== myRawId)) {
        addFriendCandidate(snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === appOwnerRaw));
      }
    }

    if (app.projectId) {
      const project = snap.projects.find((p) => p.id === app.projectId);
      if (project) {
        const ownerRaw = normalizeRawNodeId(project.ownerNodeId ?? "");
        if (ownerRaw && (!myRawId || ownerRaw !== myRawId)) {
          const ownerFriend = snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === ownerRaw);
          addFriendCandidate(ownerFriend);
        }
        for (const fid of project.memberFriendIds ?? []) {
          addFriendCandidate(snap.friends.find((f) => f.id === fid));
        }
        for (const grp of snap.groups) {
          if (!grp.removedByPeer && grp.projectId === project.id) {
            for (const fid of grp.memberFriendIds ?? []) {
              addFriendCandidate(snap.friends.find((f) => f.id === fid));
            }
          }
        }
      }
    }

    if (targets.length === 0) {
      for (const friend of snap.friends) {
        addFriendCandidate(friend);
      }
    }

    if (targets.length === 0) {
      return { ok: false, error: "No reachable remote peer found for this MiniApp" };
    }

    let lastError = "Remote peer miniapp proxy failed";
    for (const target of targets) {
      const cursor = this.ensureCursor(target.peerNodeId, target.peerUrl);
      const res = await this.sendPeerRequest(
        target.peerNodeId,
        "/api/p2p/miniapp-proxy",
        {
          fromNodeId,
          appId: app.id,
          ...reqPayload,
        },
        { peerUrl: cursor.peerUrl, timeoutMs: 18_000 },
      );
      if (res.ok && res.data && res.data.ok === true && typeof res.data.bodyBase64 === "string") {
        this.miniAppOwnerPeerCache.set(app.id, target.peerNodeId);
        return {
          ok: true,
          status: typeof res.data.status === "number" ? res.data.status : 200,
          headers:
            res.data.headers && typeof res.data.headers === "object" && !Array.isArray(res.data.headers)
              ? (res.data.headers as Record<string, string | string[]>)
              : {},
          bodyBase64: res.data.bodyBase64,
          peerNodeId: target.peerNodeId,
        };
      }
      lastError = res.error || (typeof res.data?.error === "string" ? res.data.error : lastError);
    }

    return { ok: false, error: lastError };
  }

  public handleIncomingPeerFileRequest(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): { ok: boolean; fileName?: string; mimeType?: string; base64?: string; error?: string } {
    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const rawId = normalizeRawNodeId(rawFromInput);
    if (!rawId) {
      return { ok: false, error: "Missing caller node identity" };
    }

    const snap = this.store.getSnapshot();
    const friend = snap.friends.find(
      (f) =>
        normalizeRawNodeId(f.irohNodeId) === rawId &&
        !f.removedByPeer &&
        f.status !== "pending_in" &&
        f.status !== "pending_out",
    );
    if (!friend) {
      return { ok: false, error: "Unauthorized peer for peer-file request" };
    }
    this.markPeerOnline(rawFromInput || remoteNodeId || friend.irohNodeId);

    const rawFilePath = typeof body.filePath === "string" ? body.filePath.trim() : "";
    const messageId = typeof body.messageId === "string" ? body.messageId.trim() : "";
    if (!rawFilePath || !messageId) {
      return { ok: false, error: "Missing filePath or messageId" };
    }

    let cleanedPath = rawFilePath;
    if (/^file:\/\//i.test(cleanedPath)) {
      cleanedPath = cleanedPath.replace(/^file:\/\//i, "");
      try {
        cleanedPath = decodeURIComponent(cleanedPath);
      } catch {
        // keep as-is
      }
    }
    const normalizedFilePath = path.resolve(cleanedPath);

    // Build set of threads shared with this friend (DM, groups, projects)
    const permittedThreadIds = new Set<string>();
    if (friend.dmThreadId) permittedThreadIds.add(friend.dmThreadId);
    const memberProjectIds = new Set<string>();
    for (const proj of snap.projects) {
      if (proj.memberFriendIds.includes(friend.id)) {
        memberProjectIds.add(proj.id);
      }
    }
    for (const grp of snap.groups) {
      if (!grp.removedByPeer && grp.memberFriendIds.includes(friend.id)) {
        if (grp.threadId) permittedThreadIds.add(grp.threadId);
        if (grp.projectId) memberProjectIds.add(grp.projectId);
      }
    }
    for (const thr of snap.threads) {
      if (thr.projectId && memberProjectIds.has(thr.projectId)) {
        permittedThreadIds.add(thr.id);
      }
    }

    let targetMessage: Message | null = null;
    for (const threadId of permittedThreadIds) {
      const msgs = snap.messagesByThread[threadId] ?? [];
      const hit = msgs.find((m) => m.id === messageId);
      if (hit) {
        targetMessage = hit;
        break;
      }
    }
    if (!targetMessage) {
      return { ok: false, error: `Forbidden: message ${messageId} not found in shared threads` };
    }

    // Strict security check: verify normalizedFilePath is explicitly referenced inside targetMessage.text
    const msgText = targetMessage.text || "";
    const encodedPath = encodeURI(normalizedFilePath);
    let isReferenced =
      msgText.includes(`file://${normalizedFilePath}`) ||
      msgText.includes(`file://${encodedPath}`) ||
      msgText.includes(normalizedFilePath);
    if (!isReferenced) {
      const fileUrlRegex = /file:\/\/(\/[^\s)"'<>\]`]+)/gi;
      let match: RegExpExecArray | null;
      while ((match = fileUrlRegex.exec(msgText)) !== null) {
        let candidate = match[1] ?? "";
        try {
          candidate = decodeURIComponent(candidate);
        } catch {
          // keep raw match
        }
        if (path.resolve(candidate) === normalizedFilePath) {
          isReferenced = true;
          break;
        }
      }
    }
    if (!isReferenced) {
      return { ok: false, error: "Forbidden: file path is not referenced in the specified message" };
    }

    if (!fs.existsSync(normalizedFilePath)) {
      return { ok: false, error: "File not found on peer" };
    }
    try {
      const stat = fs.statSync(normalizedFilePath);
      if (!stat.isFile()) {
        return { ok: false, error: "Target path is not a regular file" };
      }
      if (stat.size > MAX_P2P_PEER_FILE_BYTES) {
        return { ok: false, error: `File exceeds ${MAX_P2P_PEER_FILE_BYTES} byte limit` };
      }
      const buf = fs.readFileSync(normalizedFilePath);
      const fileName = path.basename(normalizedFilePath);
      const mimeType = inferPeerFileMime(fileName);
      return {
        ok: true,
        fileName,
        mimeType,
        base64: buf.toString("base64"),
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  public async fetchPeerMessageFile(
    peerNodeId: string,
    opts: { filePath: string; messageId: string },
  ): Promise<{
    ok: boolean;
    buffer?: Buffer;
    fileName?: string;
    mimeType?: string;
    cached?: boolean;
    error?: string;
  }> {
    const cleanPeer = peerNodeId.trim();
    const cleanFilePath = opts.filePath.trim();
    const cleanMessageId = opts.messageId.trim();
    if (!cleanPeer || !cleanFilePath || !cleanMessageId) {
      return { ok: false, error: "Missing peerNodeId, filePath, or messageId" };
    }

    const peerRaw = normalizeRawNodeId(cleanPeer) || cleanPeer;
    const hash = crypto
      .createHash("sha256")
      .update(`${peerRaw}:${cleanMessageId}:${cleanFilePath}`)
      .digest("hex")
      .slice(0, 32);
    const ext = path.extname(cleanFilePath).replace(/[^a-zA-Z0-9.]/g, "").slice(0, 16);
    const cacheDir = path.join(this.store.dataDir, "attachments", "peer-cache");
    const cachePath = path.join(cacheDir, `${hash}${ext}`);

    // 1. Check local disk cache first (works even when peer is offline)
    try {
      if (fs.existsSync(cachePath) && fs.statSync(cachePath).isFile()) {
        const buffer = fs.readFileSync(cachePath);
        const fileName = path.basename(cleanFilePath) || `${hash}${ext}`;
        return {
          ok: true,
          buffer,
          fileName,
          mimeType: inferPeerFileMime(fileName),
          cached: true,
        };
      }
    } catch {
      // Cache read failure -> fall through to P2P fetch
    }

    // 2. Fetch from remote peer via P2P
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const fromNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";
    const matchedFriend = snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === peerRaw);
    const targetNodeId = matchedFriend?.irohNodeId || cleanPeer;
    const peerUrl = this.resolvePeerHttpUrl(targetNodeId, matchedFriend?.note);
    const cursor = this.ensureCursor(targetNodeId, peerUrl);

    const res = await this.sendPeerRequest(
      targetNodeId,
      "/api/p2p/peer-file",
      {
        fromNodeId,
        filePath: cleanFilePath,
        messageId: cleanMessageId,
      },
      { peerUrl: cursor.peerUrl, timeoutMs: 20_000 },
    );

    if (!res.ok || !res.data || res.data.ok !== true || typeof res.data.base64 !== "string") {
      return {
        ok: false,
        error: res.error || (typeof res.data?.error === "string" ? res.data.error : "Failed to fetch file from peer"),
      };
    }

    const buffer = Buffer.from(res.data.base64, "base64");
    const fileName =
      typeof res.data.fileName === "string" && res.data.fileName.trim()
        ? res.data.fileName.trim()
        : path.basename(cleanFilePath) || `${hash}${ext}`;
    const mimeType =
      typeof res.data.mimeType === "string" && res.data.mimeType.trim()
        ? res.data.mimeType.trim()
        : inferPeerFileMime(fileName);

    // 3. Persist into peer-cache for future offline preview
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(cachePath, buffer);
    } catch {
      // Ignore cache write errors
    }

    return {
      ok: true,
      buffer,
      fileName,
      mimeType,
      cached: false,
    };
  }

  public async pushReadReceipt(
    thread: ThreadSummary,
    receipt: ThreadReadReceipt,
    opts?: { timeoutMs?: number },
  ): Promise<GroupSyncDispatchResult> {
    if (thread.kind !== "friend_dm" && thread.kind !== "group") {
      return { ok: true, attempted: 0, delivered: 0, results: [] };
    }
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId || status?.nodeId || "");
    const targetFriendIds = new Set<string>();
    let resolvedGroupId: string | null = null;

    if (thread.kind === "friend_dm") {
      const friend = snap.friends.find((f) => f.id === thread.targetId || f.dmThreadId === thread.id);
      if (friend) targetFriendIds.add(friend.id);
    } else if (thread.kind === "group") {
      const grp = snap.groups.find((g) => g.id === thread.targetId || g.threadId === thread.id);
      if (!grp || grp.removedByPeer) {
        return { ok: true, attempted: 0, delivered: 0, results: [] };
      }
      resolvedGroupId = grp.id;
      for (const fid of grp.memberFriendIds) targetFriendIds.add(fid);
    }

    const seen = new Set<string>();
    const targets: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
    for (const fid of targetFriendIds) {
      const friend = snap.friends.find((f) => f.id === fid);
      if (!friend || friend.removedByPeer || friend.status === "pending_in" || friend.status === "pending_out") {
        continue;
      }
      const nodeId = friend.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const dedupKey = rawId || nodeId;
      if (!nodeId || !dedupKey || (myRawId && rawId === myRawId) || nodeId === snap.me.irohNodeId || seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);
      targets.push({ peerNodeId: nodeId, peerUrl: this.resolvePeerHttpUrl(nodeId, friend.note) });
    }

    const fromNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";
    const fromName = snap.me.name;
    const payload: Record<string, unknown> = {
      fromNodeId,
      fromName,
      threadId: thread.id,
      groupId: resolvedGroupId,
      lastReadMessageId: receipt.lastReadMessageId ?? null,
      lastReadAt: receipt.lastReadAt,
    };

    const results: PushPeerDeliveryResult[] = [];
    let delivered = 0;
    for (const target of targets) {
      const cursor = this.ensureCursor(target.peerNodeId, target.peerUrl);
      const res = await this.sendPeerRequest(
        target.peerNodeId,
        "/api/p2p/sync/read-receipt",
        payload,
        { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs ?? 4_000 },
      );
      if (res.ok) {
        delivered += 1;
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: true });
      } else {
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: false, error: res.error });
      }
    }

    return {
      ok: targets.length === 0 || delivered > 0,
      attempted: targets.length,
      delivered,
      results,
    };
  }

  public async sendTypingSignal(
    threadId: string,
    senderName?: string,
  ): Promise<{ ok: boolean; attempted: number; delivered: number }> {
    const snap = this.store.getSnapshotReadOnly();
    const thread = snap.threads.find((t) => t.id === threadId);
    if (!thread || (thread.kind !== "friend_dm" && thread.kind !== "group")) {
      return { ok: true, attempted: 0, delivered: 0 };
    }
    const status = this.p2p?.getStatus();
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId || status?.nodeId || "");
    const targetFriendIds = new Set<string>();
    let resolvedGroupId: string | null = null;

    if (thread.kind === "friend_dm") {
      const friend = snap.friends.find((f) => f.id === thread.targetId || f.dmThreadId === thread.id);
      if (friend) targetFriendIds.add(friend.id);
    } else if (thread.kind === "group") {
      const grp = snap.groups.find((g) => g.id === thread.targetId || g.threadId === thread.id);
      if (!grp || grp.removedByPeer) {
        return { ok: true, attempted: 0, delivered: 0 };
      }
      resolvedGroupId = grp.id;
      for (const fid of grp.memberFriendIds) targetFriendIds.add(fid);
    }

    const seen = new Set<string>();
    const targets: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
    for (const fid of targetFriendIds) {
      const friend = snap.friends.find((f) => f.id === fid);
      if (!friend || friend.removedByPeer || friend.status === "pending_in" || friend.status === "pending_out") {
        continue;
      }
      const nodeId = friend.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const dedupKey = rawId || nodeId;
      if (!nodeId || !dedupKey || (myRawId && rawId === myRawId) || nodeId === snap.me.irohNodeId || seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);
      targets.push({ peerNodeId: nodeId, peerUrl: this.resolvePeerHttpUrl(nodeId, friend.note) });
    }

    if (targets.length === 0) {
      return { ok: true, attempted: 0, delivered: 0 };
    }

    const fromNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";
    const resolvedSenderName = (senderName && senderName.trim()) || snap.me.name || "好友";
    const payload: Record<string, unknown> = {
      type: "typing",
      fromNodeId,
      threadId: thread.id,
      groupId: resolvedGroupId,
      senderName: resolvedSenderName,
    };

    const settled = await Promise.allSettled(
      targets.map((target) =>
        this.sendPeerRequest(target.peerNodeId, "/api/p2p/sync/typing", payload, {
          peerUrl: target.peerUrl ?? undefined,
          timeoutMs: 2_500,
        }),
      ),
    );
    const delivered = settled.filter((r) => r.status === "fulfilled" && r.value.ok).length;
    return { ok: delivered > 0, attempted: targets.length, delivered };
  }

  public async pushBotTurnStatus(
    payload: P2pBotTurnStatusPayload,
  ): Promise<{ ok: boolean; attempted: number; delivered: number }> {
    const snap = this.store.getSnapshot();
    const thread = snap.threads.find((t) => t.id === payload.threadId);
    if (!thread || thread.kind === "bot_dm") {
      return { ok: true, attempted: 0, delivered: 0 };
    }
    const group =
      (payload.groupId ? snap.groups.find((g) => g.id === payload.groupId) : undefined) ??
      snap.groups.find((g) => g.threadId === payload.threadId || g.id === thread.targetId);
    const targets = this.resolveTargetFriendsForThread(payload.threadId);
    if (targets.length === 0) {
      return { ok: true, attempted: 0, delivered: 0 };
    }
    const status = this.p2p?.getStatus();
    const myNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";
    const body: Record<string, unknown> = {
      fromNodeId: myNodeId,
      threadId: payload.threadId,
      ...(group?.id ? { groupId: group.id } : {}),
      botId: payload.botId,
      botName: payload.botName,
      turnPhase: payload.turnPhase,
      currentActivity: payload.currentActivity ?? null,
      busy: Boolean(payload.busy),
      ...(payload.messageId ? { messageId: payload.messageId } : {}),
      ...(typeof payload.partialText === "string" ? { partialText: payload.partialText.slice(0, 6000) } : {}),
      ...(typeof payload.errorText === "string" ? { errorText: payload.errorText.slice(0, 400) } : {}),
      ...(Array.isArray(payload.steps) && payload.steps.length > 0
        ? { steps: payload.steps.slice(0, 12) }
        : {}),
      ...(Array.isArray(payload.toolCalls) && payload.toolCalls.length > 0
        ? { toolCalls: payload.toolCalls.slice(-12) }
        : {}),
      ...(typeof payload.startedAt === "number" && Number.isFinite(payload.startedAt) && payload.startedAt > 0
        ? { startedAt: payload.startedAt }
        : {}),
      at: payload.at || Date.now(),
    };

    // Fire-and-forget: never enqueue ephemeral bot status updates in persistent outbox.
    const results = await Promise.all(
      targets.map(async (target) => {
        const cursor = this.ensureCursor(target.peerNodeId, target.peerUrl);
        try {
          const res = await this.sendPeerRequest(
            target.peerNodeId,
            "/api/p2p/sync/bot-status",
            body,
            { peerUrl: cursor.peerUrl, timeoutMs: 4_000 },
          );
          return res.ok;
        } catch {
          return false;
        }
      }),
    );
    const delivered = results.filter(Boolean).length;
    return { ok: delivered > 0, attempted: targets.length, delivered };
  }

  public async pushSilentWakeup(
    payload: P2pRemoteWakeupPayload,
  ): Promise<{ ok: boolean; attempted: number; delivered: number }> {
    const snap = this.store.getSnapshot();
    const thread = snap.threads.find((t) => t.id === payload.threadId);
    const group =
      (payload.groupId ? snap.groups.find((g) => g.id === payload.groupId) : undefined) ??
      snap.groups.find((g) => g.threadId === payload.threadId || g.id === thread?.targetId);

    const allTargets = this.resolveTargetFriendsForThread(payload.threadId);
    const desiredRawOwner = payload.targetOwnerNodeId ? normalizeRawNodeId(payload.targetOwnerNodeId) : "";
    let targets = desiredRawOwner
      ? allTargets.filter((t) => normalizeRawNodeId(t.peerNodeId) === desiredRawOwner)
      : allTargets;

    if (targets.length === 0 && desiredRawOwner) {
      const ownerFriend = snap.friends.find(
        (f) =>
          normalizeRawNodeId(f.irohNodeId) === desiredRawOwner &&
          !f.removedByPeer &&
          f.status !== "pending_in" &&
          f.status !== "pending_out",
      );
      if (ownerFriend?.irohNodeId) {
        targets = [{ peerNodeId: ownerFriend.irohNodeId, peerUrl: this.peerUrls.get(desiredRawOwner) ?? null }];
      }
    }
    if (targets.length === 0) {
      targets = allTargets;
    }
    if (targets.length === 0) {
      return { ok: false, attempted: 0, delivered: 0 };
    }

    const status = this.p2p?.getStatus();
    const myNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";
    const body: Record<string, unknown> = {
      fromNodeId: myNodeId,
      threadId: payload.threadId,
      ...(group?.id ? { groupId: group.id } : {}),
      messageId: payload.messageId,
      botId: payload.botId,
      botName: payload.botName,
      requestedBy: payload.requestedBy,
      ...(payload.requestedByName ? { requestedByName: payload.requestedByName } : {}),
      ...(payload.greenlight ? { greenlight: true } : {}),
    };

    const results = await Promise.all(
      targets.map(async (target) => {
        const cursor = this.ensureCursor(target.peerNodeId, target.peerUrl);
        try {
          const res = await this.sendPeerRequest(
            target.peerNodeId,
            "/api/p2p/sync/wakeup",
            body,
            { peerUrl: cursor.peerUrl, timeoutMs: 6_000 },
          );
          return res.ok;
        } catch {
          return false;
        }
      }),
    );
    const delivered = results.filter(Boolean).length;
    return { ok: delivered > 0, attempted: targets.length, delivered };
  }

  public handleIncomingWakeup(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): {
    ok: boolean;
    threadId?: string;
    botId?: string;
    messageId?: string;
    greenlight?: boolean;
    error?: string;
  } {
    const incomingThreadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
    const incomingGroupId = typeof body.groupId === "string" && body.groupId.trim() ? body.groupId.trim() : null;
    const incomingMessageId = typeof body.messageId === "string" ? body.messageId.trim() : "";
    const incomingBotId = typeof body.botId === "string" ? body.botId.trim() : "";
    const incomingBotName = typeof body.botName === "string" ? body.botName.trim() : "";
    const greenlight = body.greenlight === true;

    if (!incomingBotId && !incomingBotName) {
      return { ok: false, error: "Invalid wakeup payload: missing botId/botName" };
    }

    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const rawFromId = rawFromInput ? normalizeRawNodeId(rawFromInput) : "";

    const snap = this.store.getSnapshot();
    const friend = rawFromId
      ? snap.friends.find(
          (f) =>
            normalizeRawNodeId(f.irohNodeId) === rawFromId &&
            !f.removedByPeer &&
            f.status !== "pending_in" &&
            f.status !== "pending_out",
        )
      : undefined;
    if (rawFromId && !friend) {
      return { ok: false, error: "Rejected wakeup from unknown or unaccepted peer" };
    }

    let resolvedThread: ThreadSummary | undefined;
    if (incomingGroupId) {
      const grp = snap.groups.find((g) => g.id === incomingGroupId && !g.removedByPeer);
      if (grp) {
        resolvedThread = snap.threads.find((t) => t.id === grp.threadId || t.targetId === grp.id);
      }
    }
    if (!resolvedThread && incomingThreadId) {
      resolvedThread = snap.threads.find((t) => t.id === incomingThreadId);
      if (!resolvedThread) {
        const grp = snap.groups.find(
          (g) => !g.removedByPeer && (g.threadId === incomingThreadId || g.id === incomingThreadId),
        );
        if (grp) {
          resolvedThread = snap.threads.find((t) => t.id === grp.threadId || t.targetId === grp.id);
        }
      }
    }
    if (!resolvedThread && friend) {
      resolvedThread = snap.threads.find(
        (t) => t.kind === "friend_dm" && (t.id === friend.dmThreadId || t.targetId === friend.id),
      );
    }
    if (!resolvedThread) {
      return { ok: false, error: `Thread not found for wakeup: ${incomingThreadId || incomingGroupId || "unknown"}` };
    }

    const localBots = snap.bots.filter((b) => b.isRemoteFriendBot !== true);
    const lowerBotName = incomingBotName.toLowerCase();
    const localBot =
      (incomingBotId
        ? localBots.find((b) => b.id === incomingBotId || incomingBotId.endsWith(`:${b.id}`))
        : undefined) ??
      (lowerBotName
        ? localBots.find((b) => b.name.trim().toLowerCase() === lowerBotName)
        : undefined);
    if (!localBot) {
      return { ok: false, error: `Local bot not found for wakeup: ${incomingBotId || incomingBotName}` };
    }

    if (greenlight) {
      unlockThreadOneShotGreenlight(this.store, resolvedThread.id, localBot.id);
    }

    const threadMsgs = snap.messagesByThread[resolvedThread.id] ?? [];
    const targetMsg =
      (incomingMessageId ? threadMsgs.find((m) => m.id === incomingMessageId) : undefined) ??
      [...threadMsgs].reverse().find((m) => m.role !== "system") ??
      threadMsgs[threadMsgs.length - 1];
    if (!targetMsg) {
      return { ok: false, error: `No target message found in thread ${resolvedThread.id}` };
    }

    if (greenlight) {
      executeGreenlightedPlanForBot(this.store, resolvedThread.id, targetMsg.id, localBot.id);
    } else {
      pickMessageForBot(this.store, resolvedThread.id, targetMsg.id, localBot.id);
    }
    return {
      ok: true,
      threadId: resolvedThread.id,
      botId: localBot.id,
      messageId: targetMsg.id,
      greenlight,
    };
  }

  public sweepStaleRemoteBots(
    nowMs = Date.now(),
    ttlMs = REMOTE_BOT_BUSY_TTL_MS,
  ): string[] {
    // Also reconcile any ghost-busy local bots (busy/accepted with no active in-memory runner)
    reconcileGhostBusyBots(this.store, { nowMs });

    const snap = this.store.getSnapshotReadOnly();
    const staleIds: string[] = [];
    for (const bot of snap.bots) {
      if (bot.isRemoteFriendBot !== true || bot.busy !== true) continue;
      let lastAt = this.lastRemoteStatusAt.get(bot.id);
      if (lastAt === undefined) {
        lastAt = this.startedAt;
        this.lastRemoteStatusAt.set(bot.id, lastAt);
      }
      if (nowMs - lastAt >= ttlMs) {
        staleIds.push(bot.id);
      }
    }
    if (staleIds.length > 0) {
      const staleSet = new Set(staleIds);
      this.store.mutate("p2p_remote_bot_ttl_reset", (s) => {
        for (const b of s.bots) {
          if (!staleSet.has(b.id)) continue;
          b.busy = false;
          b.turnPhase = "idle";
          b.activeThreadId = null;
          b.currentActivity = null;
          this.lastRemoteStatusAt.delete(b.id);
        }
      });
    }

    // Idle sweep: heal any local bot message whose liveTaskCard is stuck in "running"
    // while streaming !== true, the bot is not busy, and no running TaskLine exists for it.
    const snapAfter = this.store.getSnapshotReadOnly();
    const hasStaleLocalZombieCard = Object.values(snapAfter.messagesByThread).some((list) =>
      list.some((raw) => {
        const m = raw as Message & { streaming?: boolean };
        if (m.streaming === true || m.liveTaskCard?.phase !== "running") return false;
        if (!isLocalOwnedBotMessage(snapAfter, m)) return false;
        const ownerBot = snapAfter.bots.find((b) => b.id === m.senderBotId);
        if (ownerBot?.busy === true) return false;
        const hasRunningTaskLine = (snapAfter.taskLines ?? []).some(
          (tl) =>
            tl.status === "running" &&
            (tl.cardMessageId === m.id || (m.liveTaskCard?.taskLineId && tl.id === m.liveTaskCard.taskLineId)),
        );
        return !hasRunningTaskLine;
      }),
    );
    if (hasStaleLocalZombieCard) {
      this.store.mutate("local_zombie_live_task_card_settled", (s, helpers) => {
        for (const list of Object.values(s.messagesByThread)) {
          for (const raw of list) {
            const m = raw as Message & { streaming?: boolean };
            if (m.streaming === true || m.liveTaskCard?.phase !== "running") continue;
            if (!isLocalOwnedBotMessage(s, m)) continue;
            const ownerBot = s.bots.find((b) => b.id === m.senderBotId);
            if (ownerBot?.busy === true) continue;
            const hasRunningTaskLine = (s.taskLines ?? []).some(
              (tl) =>
                tl.status === "running" &&
                (tl.cardMessageId === m.id || (m.liveTaskCard?.taskLineId && tl.id === m.liveTaskCard.taskLineId)),
            );
            if (hasRunningTaskLine) continue;
            const settledCard = settleStaleRunningLiveTaskCard(m, nowMs);
            if (!settledCard) continue;
            m.liveTaskCard = settledCard;
            helpers.emitMessage(m);
          }
        }
      });
    }

    // Timeout sweep: settle any running liveTaskCard older than 45 minutes with no heartbeat update
    const snapTimeoutCheck = this.store.getSnapshotReadOnly();
    const hasTimeoutZombieCard = Object.values(snapTimeoutCheck.messagesByThread).some((list) =>
      list.some((m) => {
        if (m.liveTaskCard?.phase !== "running") return false;
        const lastHeartbeatAt = m.liveTaskCard.updatedAt || m.liveTaskCard.startedAt || m.createdAt || 0;
        return lastHeartbeatAt > 0 && nowMs - lastHeartbeatAt > STALE_RUNNING_CARD_TIMEOUT_MS;
      }),
    );
    if (hasTimeoutZombieCard) {
      this.store.mutate("stale_running_live_task_card_timeout", (s, helpers) => {
        for (const list of Object.values(s.messagesByThread)) {
          for (const raw of list) {
            const m = raw as Message & { streaming?: boolean };
            if (m.liveTaskCard?.phase !== "running") continue;
            const lastHeartbeatAt = m.liveTaskCard.updatedAt || m.liveTaskCard.startedAt || m.createdAt || 0;
            if (lastHeartbeatAt <= 0 || nowMs - lastHeartbeatAt <= STALE_RUNNING_CARD_TIMEOUT_MS) continue;
            const trimmedText = (m.text ?? "").trim();
            const cardTitle = (m.liveTaskCard.title ?? "").trim();
            const hasSubstantiveText =
              trimmedText.length > 0 &&
              trimmedText !== cardTitle &&
              !trimmedText.includes("远端执行超时未回传");
            if (hasSubstantiveText) {
              m.liveTaskCard = {
                ...m.liveTaskCard,
                phase: "completed",
                updatedAt: nowMs,
                steps: (m.liveTaskCard.steps ?? []).map((st) =>
                  st.status === "running"
                    ? { ...st, status: "done", completedAt: st.completedAt ?? nowMs }
                    : st,
                ),
                ...(m.liveTaskCard.workers
                  ? {
                      workers: m.liveTaskCard.workers.map((w) =>
                        w.status === "running"
                          ? { ...w, status: "done", completedAt: w.completedAt ?? nowMs }
                          : w,
                      ),
                    }
                  : {}),
              };
            } else {
              m.liveTaskCard = {
                ...m.liveTaskCard,
                phase: "failed" as LiveTaskCardPayload["phase"],
                updatedAt: nowMs,
                steps: (m.liveTaskCard.steps ?? []).map((st) =>
                  st.status === "running"
                    ? {
                        ...st,
                        status: "failed",
                        completedAt: st.completedAt ?? nowMs,
                        prompt: st.prompt || "远端执行超时未回传",
                      }
                    : st,
                ),
                ...(m.liveTaskCard.workers
                  ? {
                      workers: m.liveTaskCard.workers.map((w) =>
                        w.status === "running"
                          ? {
                              ...w,
                              status: "failed",
                              completedAt: w.completedAt ?? nowMs,
                              summary: w.summary || "远端执行超时未回传",
                            }
                          : w,
                      ),
                    }
                  : {}),
              };
              if (!trimmedText) {
                m.text = "远端执行超时未回传";
              }
            }
            m.streaming = false;
            helpers.emitMessage(m);
          }
        }
      });
    }
    return staleIds;
  }

  public handleIncomingBotTurnStatus(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): {
    ok: boolean;
    botId?: string;
    threadId?: string;
    turnPhase?: BotTurnPhase;
    upsertedMessageId?: string | null;
    error?: string;
  } {
    const validPhases = new Set<BotTurnPhase>([
      "idle",
      "accepted",
      "queued",
      "starting",
      "thinking",
      "reading",
      "editing",
      "testing",
      "delegating",
      "waiting_approval",
    ]);
    const rawPhase = typeof body.turnPhase === "string" ? (body.turnPhase.trim() as BotTurnPhase) : null;
    if (!rawPhase || !validPhases.has(rawPhase)) {
      return { ok: false, error: "Invalid bot-status payload: unsupported turnPhase" };
    }
    const incomingBotId = typeof body.botId === "string" ? body.botId.trim() : "";
    const incomingBotName = typeof body.botName === "string" ? body.botName.trim() : "";
    if (!incomingBotId && !incomingBotName) {
      return { ok: false, error: "Invalid bot-status payload: missing botId/botName" };
    }
    const incomingThreadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
    const incomingGroupId = typeof body.groupId === "string" && body.groupId.trim() ? body.groupId.trim() : null;
    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const rawFromId = rawFromInput ? normalizeRawNodeId(rawFromInput) : "";
    const currentActivity =
      typeof body.currentActivity === "string" ? body.currentActivity.slice(0, 120) : null;
    const busy = typeof body.busy === "boolean" ? body.busy : rawPhase !== "idle" && rawPhase !== "waiting_approval";
    const messageId =
      typeof body.messageId === "string" && body.messageId.trim() ? body.messageId.trim() : null;
    const partialText =
      typeof body.partialText === "string" && body.partialText.length > 0 ? body.partialText : null;
    const errorText =
      typeof body.errorText === "string" && body.errorText.trim().length > 0 ? body.errorText.trim() : null;
    const at =
      typeof body.at === "number" && Number.isFinite(body.at) && body.at > 0 ? body.at : Date.now();
    const startedAt =
      typeof body.startedAt === "number" && Number.isFinite(body.startedAt) && body.startedAt > 0
        ? body.startedAt
        : undefined;

    const validStepStatuses = new Set<P2pBotTurnStatusStep["status"]>([
      "pending",
      "running",
      "done",
      "blocked",
    ]);
    const sanitizedSteps: P2pBotTurnStatusStep[] = Array.isArray(body.steps)
      ? body.steps
          .slice(0, 12)
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
          .map((item) => {
            const id = typeof item.id === "string" ? item.id.trim().slice(0, 80) : "";
            const title = typeof item.title === "string" ? item.title.trim().slice(0, 160) : "";
            const rawStatus = typeof item.status === "string" ? (item.status.trim() as P2pBotTurnStatusStep["status"]) : "pending";
            const status: P2pBotTurnStatusStep["status"] = validStepStatuses.has(rawStatus) ? rawStatus : "pending";
            const assigneeName =
              typeof item.assigneeName === "string" && item.assigneeName.trim()
                ? item.assigneeName.trim().slice(0, 60)
                : undefined;
            if (!id || !title) return null;
            return {
              id,
              title,
              status,
              ...(assigneeName ? { assigneeName } : {}),
            };
          })
          .filter((item): item is P2pBotTurnStatusStep => item !== null)
      : [];

    const validToolStatuses = new Set<P2pBotTurnStatusToolCall["status"]>(["running", "done", "error"]);
    const sanitizedToolCalls: P2pBotTurnStatusToolCall[] = Array.isArray(body.toolCalls)
      ? body.toolCalls
          .slice(-12)
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
          .map((item) => {
            const id = typeof item.id === "string" ? item.id.trim().slice(0, 80) : "";
            const name = typeof item.name === "string" ? item.name.trim().slice(0, 80) : "";
            const rawStatus = typeof item.status === "string" ? (item.status.trim() as P2pBotTurnStatusToolCall["status"]) : "done";
            const status: P2pBotTurnStatusToolCall["status"] = validToolStatuses.has(rawStatus) ? rawStatus : "done";
            const summary =
              typeof item.summary === "string" && item.summary.trim()
                ? item.summary.trim().slice(0, 240)
                : undefined;
            if (!id || !name) return null;
            return {
              id,
              name,
              ...(summary ? { summary } : {}),
              status,
            };
          })
          .filter((item): item is P2pBotTurnStatusToolCall => item !== null)
      : [];

    const removedGhostIds: Array<{ threadId: string; messageId: string }> = [];
    const statusResult = this.store.mutate("p2p_remote_bot_status", (snap, helpers) => {
      const friend = rawFromId
        ? snap.friends.find(
            (f) =>
              normalizeRawNodeId(f.irohNodeId) === rawFromId &&
              !f.removedByPeer &&
              f.status !== "pending_in" &&
              f.status !== "pending_out",
          )
        : undefined;
      if (rawFromId && !friend) {
        return { ok: false, error: "Rejected bot-status from unknown or unaccepted peer" };
      }

      let resolvedThread: ThreadSummary | undefined;
      if (incomingGroupId) {
        const grp = snap.groups.find((g) => g.id === incomingGroupId && !g.removedByPeer);
        if (grp) {
          resolvedThread = snap.threads.find((t) => t.id === grp.threadId || t.targetId === grp.id);
        }
      }
      if (!resolvedThread && incomingThreadId) {
        resolvedThread = snap.threads.find((t) => t.id === incomingThreadId);
        if (!resolvedThread) {
          const grp = snap.groups.find(
            (g) => !g.removedByPeer && (g.threadId === incomingThreadId || g.id === incomingThreadId),
          );
          if (grp) {
            resolvedThread = snap.threads.find((t) => t.id === grp.threadId || t.targetId === grp.id);
          }
        }
      }
      if (!resolvedThread && friend) {
        resolvedThread = snap.threads.find(
          (t) => t.kind === "friend_dm" && (t.id === friend.dmThreadId || t.targetId === friend.id),
        );
      }

      const lowerBotName = incomingBotName.toLowerCase();
      const matchedBot =
        snap.bots.find(
          (b) =>
            b.isRemoteFriendBot === true &&
            incomingBotId &&
            (b.id === incomingBotId || b.id.endsWith(`:${incomingBotId}`)),
        ) ??
        (rawFromId && lowerBotName
          ? snap.bots.find(
              (b) =>
                b.isRemoteFriendBot === true &&
                normalizeRawNodeId(b.ownerNodeId) === rawFromId &&
                b.name.trim().toLowerCase() === lowerBotName,
            )
          : undefined) ??
        (lowerBotName
          ? snap.bots.find(
              (b) => b.isRemoteFriendBot === true && b.name.trim().toLowerCase() === lowerBotName,
            )
          : undefined) ??
        (incomingBotId ? snap.bots.find((b) => b.id === incomingBotId) : undefined);

      if (matchedBot) {
        matchedBot.busy = busy;
        matchedBot.turnPhase = rawPhase;
        matchedBot.activeThreadId =
          rawPhase === "idle" ? null : (resolvedThread?.id ?? incomingThreadId ?? null);
        matchedBot.currentActivity = rawPhase === "idle" ? null : currentActivity;
        if (matchedBot.isRemoteFriendBot === true) {
          if (busy || rawPhase !== "idle") {
            this.lastRemoteStatusAt.set(matchedBot.id, Date.now());
          } else {
            this.lastRemoteStatusAt.delete(matchedBot.id);
          }
        }
      }

      let upsertedMessageId: string | null = null;
      const botIdToMatch = matchedBot?.id || incomingBotId || "";
      const matchSameBot = (m: Message): boolean => {
        if (m.role !== "bot" || m.isRemoteFriend === true) return false;
        if (botIdToMatch && m.senderBotId) {
          return (
            m.senderBotId === botIdToMatch ||
            m.senderBotId.endsWith(`:${botIdToMatch}`) ||
            botIdToMatch.endsWith(`:${m.senderBotId}`)
          );
        }
        const targetBotName = (matchedBot?.name || incomingBotName || "").trim().toLowerCase();
        return Boolean(targetBotName && (m.senderName || "").trim().toLowerCase() === targetBotName);
      };
      if (resolvedThread && errorText) {
        const list = (snap.messagesByThread[resolvedThread.id] ??= []);
        const errMsgId = messageId || makeId("p2p_bot_err");
        const errDisplay = `⚠️ ${matchedBot?.name || incomingBotName || "远程 Bot"} 执行遇到问题：${errorText}`;
        const existing = list.find((m) => m.id === errMsgId) as (Message & { streaming?: boolean }) | undefined;
        if (existing) {
          existing.text = errDisplay;
          existing.isRemoteFriend = false;
          existing.streaming = false;
          helpers.emitMessage(existing);
        } else {
          const errMsg: Message & { streaming?: boolean } = {
            id: errMsgId,
            threadId: resolvedThread.id,
            role: "bot",
            kind: "text",
            senderName: matchedBot?.name || incomingBotName || "Remote Bot",
            senderBotId: matchedBot?.id || incomingBotId || undefined,
            senderAvatarUrl: matchedBot?.avatarUrl ?? null,
            isRemoteFriend: false,
            streaming: false,
            text: errDisplay,
            createdAt: at,
          };
          list.push(errMsg);
          helpers.emitMessage(errMsg);
        }
        upsertedMessageId = errMsgId;
      } else if (
        resolvedThread &&
        busy &&
        rawPhase !== "idle" &&
        (sanitizedSteps.length > 0 || sanitizedToolCalls.length > 0 || Boolean(partialText) || Boolean(currentActivity))
      ) {
        const list = (snap.messagesByThread[resolvedThread.id] ??= []);
        type RemoteLiveMessage = Message & {
          streaming?: boolean;
          toolCalls?: P2pBotTurnStatusToolCall[];
        };
        const turnRefTime = startedAt ?? at;
        const alreadyHasFinalReply = list.some((m) => {
          const msgWithStream = m as RemoteLiveMessage;
          if (msgWithStream.id.startsWith("p2p_live_")) return false;
          if (msgWithStream.streaming === true) return false;
          if (!matchSameBot(msgWithStream)) return false;
          return (msgWithStream.createdAt ?? 0) >= turnRefTime - 5_000;
        });

        let target = alreadyHasFinalReply
          ? undefined
          : ((messageId ? list.find((m) => m.id === messageId) : undefined) as RemoteLiveMessage | undefined);
        if (!alreadyHasFinalReply && !target && botIdToMatch) {
          for (let i = list.length - 1; i >= 0; i -= 1) {
            const candidate = list[i] as RemoteLiveMessage;
            if (candidate.role === "bot" && candidate.streaming === true && candidate.senderBotId === botIdToMatch) {
              target = candidate;
              break;
            }
          }
        }
        const isLocalOwnedBotMsg = Boolean(
          (matchedBot && matchedBot.isRemoteFriendBot !== true) ||
            (incomingBotId &&
              snap.bots.some((b) => b.id === incomingBotId && b.isRemoteFriendBot !== true)) ||
            isLocalOwnedBotMessage(snap, target),
        );

        if (!alreadyHasFinalReply && !target && !isLocalOwnedBotMsg) {
          const liveId = messageId || makeId("p2p_live");
          target = {
            id: liveId,
            threadId: resolvedThread.id,
            role: "bot",
            kind: "text",
            senderName: matchedBot?.name || incomingBotName || "Remote Bot",
            senderBotId: matchedBot?.id || incomingBotId || undefined,
            senderAvatarUrl: matchedBot?.avatarUrl ?? null,
            isRemoteFriend: false,
            streaming: true,
            text: partialText ?? "",
            createdAt: startedAt ?? at,
          };
          list.push(target);
        } else if (!alreadyHasFinalReply && target && !isLocalOwnedBotMsg) {
          if (partialText) {
            const existingLen = (target.text || "").trim().length;
            const incomingLen = partialText.trim().length;
            if (incomingLen >= existingLen && incomingLen > 0) {
              target.text = partialText;
            }
          }
          target.isRemoteFriend = false;
          if (!target.senderBotId) {
            target.senderBotId = matchedBot?.id || incomingBotId || undefined;
          }
          target.streaming = true;
        }

        if (!alreadyHasFinalReply && target && !isLocalOwnedBotMsg) {
          if (sanitizedToolCalls.length > 0) {
            target.toolCalls = sanitizedToolCalls;
          }
          if (sanitizedSteps.length > 0 || sanitizedToolCalls.length > 0) {
            const existingCard = target.liveTaskCard;
            const linkedTaskLine = (snap.taskLines ?? []).find((t) => t.cardMessageId === target!.id);
            const nowMs = Date.now();
            const isGenericCardTitle =
              !existingCard?.title ||
              existingCard.title === "已接单" ||
              existingCard.title.endsWith(" 执行中") ||
              existingCard.title.startsWith("运行 ");
            const resolvedTitle =
              !isGenericCardTitle && existingCard?.title
                ? existingCard.title
                : linkedTaskLine?.title ||
                  currentActivity ||
                  matchedBot?.currentActivity ||
                  existingCard?.title ||
                  `${matchedBot?.name || incomingBotName || "Remote Bot"} 执行中`;
            target.liveTaskCard = {
              taskLineId: linkedTaskLine?.id || existingCard?.taskLineId || `remote_tl_${target.id}`,
              mode: "solo",
              specEnabled: existingCard?.specEnabled ?? false,
              approvalRequired: existingCard?.approvalRequired ?? false,
              phase: "running",
              leadBotId: matchedBot?.id || incomingBotId || existingCard?.leadBotId || "",
              title: resolvedTitle,
              startedAt: startedAt ?? existingCard?.startedAt ?? target.createdAt ?? nowMs,
              updatedAt: nowMs,
              toolCallCount:
                sanitizedToolCalls.length > 0
                  ? sanitizedToolCalls.length
                  : (existingCard?.toolCallCount ?? target.toolCalls?.length ?? 0),
              steps:
                sanitizedSteps.length > 0
                  ? sanitizedSteps.map((s) => ({
                      id: s.id,
                      title: s.title,
                      status: s.status,
                    }))
                  : (existingCard?.steps ?? []),
            };
          }
          helpers.emitMessage(target);
          upsertedMessageId = target.id;
        }
        if (resolvedThread) {
          syncRemoteBotActivityToLeadWorkflowCards(snap, helpers, resolvedThread.id, {
            botId: matchedBot?.id || incomingBotId,
            botName: matchedBot?.name || incomingBotName,
            state: "running",
            activityText: currentActivity || matchedBot?.currentActivity || null,
            now: at,
          });
        }
      } else if (rawPhase === "idle" || !busy) {
        const threadIdsToClean = new Set<string>(Object.keys(snap.messagesByThread));
        if (resolvedThread) {
          threadIdsToClean.add(resolvedThread.id);
        }
        for (const tid of threadIdsToClean) {
          const list = snap.messagesByThread[tid] ?? [];
          if (list.length === 0) continue;
          const matches: Array<Message & { streaming?: boolean }> = [];
          if (messageId && (!resolvedThread || tid === resolvedThread.id)) {
            const byId = list.find((m) => m.id === messageId) as (Message & { streaming?: boolean }) | undefined;
            if (byId) matches.push(byId);
          }
          for (const m of list) {
            const msgWithStream = m as Message & { streaming?: boolean };
            if (matches.includes(msgWithStream)) continue;
            const isStreamingMatch =
              msgWithStream.role === "bot" &&
              msgWithStream.streaming === true &&
              matchSameBot(msgWithStream);
            const isEmptyLivePlaceholderMatch =
              msgWithStream.id.startsWith("p2p_live_") &&
              !(msgWithStream.text || "").trim() &&
              matchSameBot(msgWithStream);
            const isRunningLiveTaskCardMatch =
              msgWithStream.id.startsWith("p2p_live_") &&
              msgWithStream.liveTaskCard?.phase === "running" &&
              matchSameBot(msgWithStream);
            if (isStreamingMatch || isEmptyLivePlaceholderMatch || isRunningLiveTaskCardMatch) {
              matches.push(msgWithStream);
            }
          }
          if (matches.length === 0) continue;
          const ghostIdsToRemove = new Set<string>();
          for (const existing of matches) {
            if (isLocalOwnedBotMessage(snap, existing)) continue;
            if (existing.id.startsWith("p2p_live_") && !(existing.text || "").trim()) {
              ghostIdsToRemove.add(existing.id);
              removedGhostIds.push({ threadId: tid, messageId: existing.id });
              continue;
            }
            existing.streaming = false;
            if (existing.role === "bot") {
              existing.isRemoteFriend = false;
            }
            if (existing.liveTaskCard) {
              if ((existing.text || "").trim().length > 0) {
                existing.liveTaskCard = {
                  ...existing.liveTaskCard,
                  phase: "completed",
                  updatedAt: Date.now(),
                };
              } else {
                existing.liveTaskCard = null;
              }
            }
            helpers.emitMessage(existing);
            upsertedMessageId = existing.id;
          }
          if (ghostIdsToRemove.size > 0) {
            snap.messagesByThread[tid] = list.filter((m) => !ghostIdsToRemove.has(m.id));
          }
        }
      }

      return {
        ok: true,
        botId: matchedBot?.id ?? incomingBotId,
        threadId: resolvedThread?.id ?? incomingThreadId,
        turnPhase: rawPhase,
        upsertedMessageId,
      };
    });

    if (removedGhostIds.length > 0) {
      const deleteAt = Date.now();
      for (const removed of removedGhostIds) {
        this.store.broadcast({
          type: "message_deleted",
          threadId: removed.threadId,
          messageId: removed.messageId,
          at: deleteAt,
        });
      }
    }

    return statusResult;
  }

  public handleIncomingReadReceipt(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): { ok: boolean; threadId?: string; receipt?: ThreadReadReceipt; skippedStale?: boolean; error?: string } {
    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const rawId = normalizeRawNodeId(rawFromInput);
    if (!rawId) {
      return { ok: false, error: "Invalid read receipt payload: missing fromNodeId" };
    }

    const incomingThreadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
    const incomingGroupId = typeof body.groupId === "string" && body.groupId.trim() ? body.groupId.trim() : null;
    const lastReadMessageId =
      typeof body.lastReadMessageId === "string" && body.lastReadMessageId.trim()
        ? body.lastReadMessageId.trim()
        : null;
    const now = Date.now();
    const lastReadAt =
      typeof body.lastReadAt === "number" && Number.isFinite(body.lastReadAt) && body.lastReadAt > 0
        ? body.lastReadAt
        : now;

    const result = this.store.mutate("thread_read_receipt", (snap) => {
      const friend = snap.friends.find(
        (f) =>
          normalizeRawNodeId(f.irohNodeId) === rawId &&
          !f.removedByPeer &&
          f.status !== "pending_in" &&
          f.status !== "pending_out",
      );
      if (!friend) {
        return { ok: false as const, error: "Rejected read receipt from unknown or unaccepted peer" };
      }

      let targetThread: ThreadSummary | undefined;
      const isGroupTarget =
        Boolean(incomingGroupId) ||
        Boolean(
          incomingThreadId &&
            snap.groups.some((g) => g.threadId === incomingThreadId || g.id === incomingThreadId),
        );

      if (isGroupTarget) {
        const grp = snap.groups.find(
          (g) =>
            (incomingGroupId && g.id === incomingGroupId) ||
            (incomingThreadId && (g.threadId === incomingThreadId || g.id === incomingThreadId)),
        );
        if (!grp || grp.removedByPeer || !grp.memberFriendIds.includes(friend.id)) {
          return { ok: false as const, error: "Rejected read receipt: sender is not a member of target group" };
        }
        targetThread = snap.threads.find(
          (t) => t.id === grp.threadId || (t.kind === "group" && t.targetId === grp.id),
        );
      } else {
        targetThread = snap.threads.find(
          (t) => t.id === friend.dmThreadId || (t.kind === "friend_dm" && t.targetId === friend.id),
        );
      }

      if (!targetThread) {
        return { ok: false as const, error: "Target thread not found for read receipt" };
      }

      targetThread.readReceipts ??= {};
      const existing = targetThread.readReceipts[friend.id];
      if (existing && lastReadAt < existing.lastReadAt) {
        return {
          ok: true as const,
          threadId: targetThread.id,
          receipt: existing,
          skippedStale: true,
        };
      }

      const rawReceiptAvatar =
        friend.avatarUrl ??
        (typeof body.avatarUrl === "string" ? body.avatarUrl : typeof body.avatar === "string" ? body.avatar : null);
      const externalizedReceiptAvatar = externalizeInlineAvatar(this.store.dataDir, rawReceiptAvatar);
      if (friend.avatarUrl && externalizedReceiptAvatar !== friend.avatarUrl) {
        friend.avatarUrl = externalizedReceiptAvatar ?? null;
      }

      const receipt: ThreadReadReceipt = {
        userId: friend.id,
        userName:
          friend.name ||
          (typeof body.fromName === "string" && body.fromName.trim() ? body.fromName.trim() : "好友"),
        avatar: externalizedReceiptAvatar ?? null,
        lastReadMessageId: lastReadMessageId ?? existing?.lastReadMessageId ?? null,
        lastReadAt,
      };
      targetThread.readReceipts[friend.id] = receipt;
      friend.status = "online";
      friend.lastSeenAt = now;
      this.markPeerOnline(rawFromInput || remoteNodeId || friend.irohNodeId, { skipStoreMutation: true });

      return {
        ok: true as const,
        threadId: targetThread.id,
        receipt,
        skippedStale: false,
      };
    });

    if (result.ok && !result.skippedStale && result.threadId && result.receipt) {
      this.store.broadcast({
        type: "thread_read_receipt",
        threadId: result.threadId,
        receipt: result.receipt,
        at: Date.now(),
      });
    }

    return result;
  }

  public handleIncomingTypingSignal(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): { ok: boolean; threadId?: string; userId?: string; userName?: string; expiresAt?: number; error?: string } {
    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const rawId = normalizeRawNodeId(rawFromInput);
    if (!rawId) {
      return { ok: false, error: "Invalid typing signal: missing fromNodeId" };
    }

    const incomingThreadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
    const incomingGroupId = typeof body.groupId === "string" && body.groupId.trim() ? body.groupId.trim() : null;
    const snap = this.store.getSnapshotReadOnly();

    const friend = snap.friends.find(
      (f) =>
        normalizeRawNodeId(f.irohNodeId) === rawId &&
        !f.removedByPeer &&
        f.status !== "pending_in" &&
        f.status !== "pending_out",
    );
    if (!friend) {
      return { ok: false, error: "Rejected typing signal from unknown or unaccepted peer" };
    }

    let targetThread: ThreadSummary | undefined;
    const isGroupTarget =
      Boolean(incomingGroupId) ||
      Boolean(
        incomingThreadId &&
          snap.groups.some((g) => g.threadId === incomingThreadId || g.id === incomingThreadId),
      );

    if (isGroupTarget) {
      const grp = snap.groups.find(
        (g) =>
          (incomingGroupId && g.id === incomingGroupId) ||
          (incomingThreadId && (g.threadId === incomingThreadId || g.id === incomingThreadId)),
      );
      if (!grp || grp.removedByPeer || !grp.memberFriendIds.includes(friend.id)) {
        return { ok: false, error: "Rejected typing signal: sender is not a member of target group" };
      }
      targetThread = snap.threads.find(
        (t) => t.id === grp.threadId || (t.kind === "group" && t.targetId === grp.id),
      );
    } else {
      targetThread = snap.threads.find(
        (t) => t.id === friend.dmThreadId || (t.kind === "friend_dm" && t.targetId === friend.id),
      );
    }

    if (!targetThread) {
      return { ok: false, error: "Target thread not found for typing signal" };
    }

    const userName =
      friend.name ||
      (typeof body.senderName === "string" && body.senderName.trim() ? body.senderName.trim() : "好友");
    const expiresAt = Date.now() + 3500;
    this.store.broadcast({
      type: "peer_typing",
      threadId: targetThread.id,
      userId: friend.id,
      userName,
      expiresAt,
      at: Date.now(),
    } as unknown as Parameters<typeof this.store.broadcast>[0]);

    return { ok: true, threadId: targetThread.id, userId: friend.id, userName, expiresAt };
  }

  /**
   * Relay a workflow plan approval / cancel / stop / patch action on a remote
   * Bot's LiveTaskCard to the Bot owner's node so any group human member (not
   * just the Bot owner) can approve/cancel/stop workflow plans.
   * Note: OS / terminal permission approvals remain strictly on the Bot owner's machine.
   */
  public async relayTaskCardAction(
    taskLineId: string,
    action: "approve" | "cancel" | "stop" | "patch",
    payload?: Record<string, unknown>,
  ): Promise<Record<string, unknown> & { ok: boolean; error?: string; relayed?: boolean }> {
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const selfRawId = normalizeRawNodeId(snap.me.irohNodeId || status?.nodeId || "");

    let matchedThreadId = "";
    let matchedMsg: Message | null = null;
    for (const [tid, msgs] of Object.entries(snap.messagesByThread)) {
      for (let i = msgs.length - 1; i >= 0; i -= 1) {
        const m = msgs[i];
        if (m?.liveTaskCard?.taskLineId === taskLineId) {
          matchedThreadId = tid;
          matchedMsg = m;
          break;
        }
      }
      if (matchedMsg) break;
    }

    if (!matchedMsg || !matchedThreadId) {
      return { ok: false, error: `Live task card not found: ${taskLineId}` };
    }

    const targets: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
    const seen = new Set<string>();
    const addTarget = (rawNodeId?: string | null, note?: string) => {
      if (!rawNodeId) return;
      const norm = normalizeRawNodeId(rawNodeId);
      if (!norm || (selfRawId && norm === selfRawId) || seen.has(norm)) return;
      seen.add(norm);
      targets.push({ peerNodeId: rawNodeId, peerUrl: this.resolvePeerHttpUrl(rawNodeId, note) });
    };

    // 1. Prioritize the lead Bot's owner nodeId
    const leadBotId = matchedMsg.liveTaskCard?.leadBotId || matchedMsg.senderBotId;
    const leadBot = leadBotId ? snap.bots.find((b) => b.id === leadBotId) : undefined;
    if (leadBot?.ownerNodeId) {
      const ownerFriend = snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === normalizeRawNodeId(leadBot.ownerNodeId!));
      addTarget(ownerFriend?.irohNodeId ?? leadBot.ownerNodeId, ownerFriend?.note);
    }
    if (matchedMsg.senderFriendId) {
      const senderFriend = snap.friends.find((f) => f.id === matchedMsg!.senderFriendId);
      if (senderFriend) addTarget(senderFriend.irohNodeId, senderFriend.note);
    }

    // 2. Fallback: remote human peers in the same thread (DM or group)
    const thread = snap.threads.find((t) => t.id === matchedThreadId);
    if (thread?.kind === "friend_dm") {
      const friend = snap.friends.find((f) => f.id === thread.targetId || f.dmThreadId === thread.id);
      if (friend && !friend.removedByPeer) addTarget(friend.irohNodeId, friend.note);
    } else if (thread?.kind === "group") {
      const grp = snap.groups.find((g) => g.id === thread.targetId || g.threadId === thread.id);
      if (grp && !grp.removedByPeer) {
        for (const fid of grp.memberFriendIds) {
          const friend = snap.friends.find((f) => f.id === fid && !f.removedByPeer);
          if (friend) addTarget(friend.irohNodeId, friend.note);
        }
      }
    }

    if (targets.length === 0) {
      return { ok: false, error: "找不到该任务卡所属 Bot 的在线节点，无法转发审批" };
    }

    const fromNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";
    const fromName = snap.me.name;
    let lastError = "";
    for (const target of targets) {
      const cursor = this.ensureCursor(target.peerNodeId, target.peerUrl);
      const res = await this.sendPeerRequest(
        target.peerNodeId,
        "/api/p2p/task-card-action",
        {
          fromNodeId,
          fromName,
          taskLineId,
          action,
          ...(payload ?? {}),
        },
        { peerUrl: cursor.peerUrl, timeoutMs: 12_000 },
      );
      const data = (res.data ?? {}) as Record<string, unknown> & {
        ok?: boolean;
        error?: string;
        liveTaskCard?: LiveTaskCardPayload;
      };
      if (res.ok && data.ok) {
        if (data.liveTaskCard) {
          const updatedCard = data.liveTaskCard;
          this.store.mutate("live_task_card_remote_synced", (draft) => {
            const list = draft.messagesByThread[matchedThreadId];
            if (!list) return;
            for (const m of list) {
              if (m.liveTaskCard?.taskLineId === taskLineId) {
                m.liveTaskCard = structuredClone(updatedCard);
              }
            }
          });
        }
        return { ...data, ok: true, relayed: true };
      }
      if (typeof data.error === "string" && data.error) {
        lastError = data.error;
      } else if (res.error) {
        lastError = res.error;
      }
    }

    return {
      ok: false,
      error: lastError || "Bot 所在设备当前离线或不可达，暂时无法执行工作流审批",
    };
  }

  public handleIncomingTaskCardAction(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): Record<string, unknown> & { ok: boolean; error?: string } {
    const rawFromInput =
      (remoteNodeId && remoteNodeId.trim()) ||
      (typeof body.fromNodeId === "string" && body.fromNodeId.trim() ? body.fromNodeId.trim() : "");
    const rawId = normalizeRawNodeId(rawFromInput);
    if (!rawId) {
      return { ok: false, error: "Invalid task card action: missing fromNodeId" };
    }

    const taskLineId = typeof body.taskLineId === "string" ? body.taskLineId.trim() : "";
    const action = typeof body.action === "string" ? body.action.trim() : "";
    if (!taskLineId || (action !== "approve" && action !== "cancel" && action !== "stop" && action !== "patch")) {
      return { ok: false, error: "Invalid task card action payload" };
    }

    const snap = this.store.getSnapshot();
    const friend = snap.friends.find(
      (f) =>
        normalizeRawNodeId(f.irohNodeId) === rawId &&
        !f.removedByPeer &&
        f.status !== "pending_in" &&
        f.status !== "pending_out",
    );
    if (!friend) {
      return { ok: false, error: "Rejected task card action from unknown or unaccepted peer" };
    }

    const tl = (snap.taskLines ?? []).find((t) => t.id === taskLineId);
    if (!tl) {
      return { ok: false, error: `Live task card not found: ${taskLineId}` };
    }

    // Verify peer is a member of the task line's parent thread (group, DM, or shared project)
    const thread = snap.threads.find((t) => t.id === tl.threadId);
    let authorized = false;
    if (thread?.kind === "group") {
      const grp = snap.groups.find((g) => g.id === thread.targetId || g.threadId === thread.id);
      if (grp && !grp.removedByPeer && grp.memberFriendIds.includes(friend.id)) {
        authorized = true;
      }
    } else if (thread?.kind === "friend_dm") {
      if (thread.targetId === friend.id || friend.dmThreadId === thread.id) {
        authorized = true;
      }
    } else if (thread?.projectId) {
      const proj = snap.projects.find((p) => p.id === thread.projectId);
      if (proj && (proj.memberFriendIds ?? []).includes(friend.id)) {
        authorized = true;
      }
    }
    if (!authorized) {
      return { ok: false, error: "Rejected task card action: peer is not a member of the target thread" };
    }

    let result: Record<string, unknown> & { ok: boolean; error?: string };
    if (action === "approve") {
      const triggerAsync = typeof body.triggerAsync === "boolean" ? body.triggerAsync : undefined;
      result = approveLiveTaskCard(this.store, taskLineId, { triggerAsync });
    } else if (action === "cancel") {
      result = cancelLiveTaskCard(this.store, taskLineId);
    } else if (action === "stop") {
      result = stopTaskLineById(this.store, taskLineId);
    } else {
      result = patchLiveTaskCard(this.store, taskLineId, {
        ...(typeof body.title === "string" ? { title: body.title } : {}),
        ...(body.mode === "solo" || body.mode === "parallel" || body.mode === "self_claim" || body.mode === "blind"
          ? { mode: body.mode as WorkflowExecutionMode }
          : {}),
        ...(typeof body.specEnabled === "boolean" ? { specEnabled: body.specEnabled } : {}),
        ...(Array.isArray(body.steps) ? { steps: body.steps as LiveTaskCardPayload["steps"] } : {}),
        ...(Array.isArray(body.workers) ? { workers: body.workers as LiveTaskWorkerSlot[] } : {}),
        ...(body.claimPool && typeof body.claimPool === "object"
          ? { claimPool: body.claimPool as LiveTaskCardPayload["claimPool"] }
          : {}),
      });
    }

    if (result.ok && thread) {
      const latestSnap = this.store.getSnapshot();
      const updatedMsg = (latestSnap.messagesByThread[thread.id] ?? [])
        .slice()
        .reverse()
        .find((m) => m.liveTaskCard?.taskLineId === taskLineId);
      if (updatedMsg) {
        void this.pushMessageToPeers(thread.id, updatedMsg).catch(() => {});
      }
    }

    return result;
  }

  public async pushMiniAppUpdate(
    miniApp: MiniAppItem,
    opts?: { timeoutMs?: number; threadId?: string | null; shareGlobally?: boolean },
  ): Promise<GroupSyncDispatchResult> {
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const targetFriendIds = new Set<string>(resolveAuthorizedMiniAppFriendIds(snap, miniApp));

    const threadId =
      typeof opts?.threadId === "string" && opts.threadId.trim()
        ? opts.threadId.trim()
        : typeof (miniApp as { threadId?: unknown }).threadId === "string"
          ? String((miniApp as { threadId?: string }).threadId).trim()
          : "";
    if (threadId && miniApp.visibility !== "private") {
      const thread = snap.threads.find((t) => t.id === threadId);
      if (thread?.kind === "friend_dm") {
        const fr = snap.friends.find((f) => f.id === thread.targetId || f.dmThreadId === threadId);
        if (fr) targetFriendIds.add(fr.id);
      } else if (thread?.kind === "group") {
        const grp = snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId);
        if (grp) {
          for (const fid of grp.memberFriendIds) targetFriendIds.add(fid);
        }
      }
    }

    if (opts?.shareGlobally === true && miniApp.visibility !== "private") {
      for (const friend of snap.friends) {
        if (friend.removedByPeer || friend.status === "pending_in" || friend.status === "pending_out") {
          continue;
        }
        targetFriendIds.add(friend.id);
      }
    }

    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const seen = new Set<string>();
    const targets: Array<{ friend: Friend; peerNodeId: string; peerUrl?: string | null }> = [];
    for (const fid of targetFriendIds) {
      const friend = snap.friends.find((f) => f.id === fid);
      if (!friend || friend.removedByPeer || friend.status === "pending_in" || friend.status === "pending_out") {
        continue;
      }
      const nodeId = friend.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const dedupKey = rawId || nodeId;
      if (!nodeId || !dedupKey || (myRawId && rawId === myRawId) || nodeId === snap.me.irohNodeId || seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);
      targets.push({ friend, peerNodeId: nodeId, peerUrl: this.resolvePeerHttpUrl(nodeId, friend.note) });
    }

    const fromNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";
    const fromName = snap.me.name;

    const results: PushPeerDeliveryResult[] = [];
    let delivered = 0;
    for (const target of targets) {
      const payload = {
        fromNodeId,
        fromName,
        miniApp: sanitizeMiniAppForP2p(miniApp, snap, target.friend),
      };
      const cursor = this.ensureCursor(target.peerNodeId, target.peerUrl);
      const res = await this.sendPeerRequest(
        target.peerNodeId,
        "/api/p2p/sync/miniapp",
        payload as unknown as Record<string, unknown>,
        { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs ?? 6_000 },
      );
      if (res.ok) {
        delivered += 1;
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: true });
      } else {
        this.enqueueOutbox({
          peerNodeId: target.peerNodeId,
          reqPath: "/api/p2p/sync/miniapp",
          dedupeKey: `miniapp-sync:${miniApp.id}:${normalizeRawNodeId(target.peerNodeId) || target.peerNodeId}`,
          body: payload as unknown as Record<string, unknown>,
          lastError: res.error ?? "MiniApp sync delivery failed",
        });
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: false, error: res.error });
      }
    }

    return {
      ok: targets.length === 0 || delivered > 0,
      attempted: targets.length,
      delivered,
      results,
    };
  }

  public async pushMiniAppRevoke(
    miniAppId: string,
    revokedFriendIds: string[],
    projectId: string | null = null,
    opts?: { timeoutMs?: number },
  ): Promise<GroupSyncDispatchResult> {
    const cleanAppId = miniAppId.trim();
    if (!cleanAppId || revokedFriendIds.length === 0) {
      return { ok: true, attempted: 0, delivered: 0, results: [] };
    }
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const seen = new Set<string>();
    const targets: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
    for (const fid of revokedFriendIds) {
      const friend = snap.friends.find((f) => f.id === fid);
      if (!friend || friend.removedByPeer || friend.status === "pending_in" || friend.status === "pending_out") {
        continue;
      }
      const nodeId = friend.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const dedupKey = rawId || nodeId;
      if (!nodeId || !dedupKey || (myRawId && rawId === myRawId) || nodeId === snap.me.irohNodeId || seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);
      targets.push({ peerNodeId: nodeId, peerUrl: this.resolvePeerHttpUrl(nodeId, friend.note) });
    }

    const payload = {
      fromNodeId: snap.me.irohNodeId || status?.nodeId || "iroh://local",
      fromName: snap.me.name,
      revoked: true,
      miniAppId: cleanAppId,
      projectId,
      revokedAt: Date.now(),
    };

    const results: PushPeerDeliveryResult[] = [];
    let delivered = 0;
    for (const target of targets) {
      const cursor = this.ensureCursor(target.peerNodeId, target.peerUrl);
      const res = await this.sendPeerRequest(
        target.peerNodeId,
        "/api/p2p/sync/miniapp",
        payload as unknown as Record<string, unknown>,
        { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs ?? 6_000 },
      );
      if (res.ok) {
        delivered += 1;
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: true });
      } else {
        this.enqueueOutbox({
          peerNodeId: target.peerNodeId,
          reqPath: "/api/p2p/sync/miniapp",
          dedupeKey: `miniapp-revoke:${cleanAppId}:${normalizeRawNodeId(target.peerNodeId) || target.peerNodeId}`,
          body: payload as unknown as Record<string, unknown>,
          lastError: res.error ?? "MiniApp revoke sync delivery failed",
        });
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: false, error: res.error });
      }
    }

    return {
      ok: targets.length === 0 || delivered > 0,
      attempted: targets.length,
      delivered,
      results,
    };
  }

  public handleIncomingMiniAppSync(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): { ok: boolean; miniAppId?: string; revoked?: boolean; skippedStale?: boolean; error?: string } {
    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const rawId = normalizeRawNodeId(rawFromInput);

    // Handle targeted unshare/revocation notice
    if (body.revoked === true || body.deleted === true) {
      const revokeAppId =
        typeof body.miniAppId === "string" && body.miniAppId.trim()
          ? body.miniAppId.trim()
          : typeof (body.miniApp as Partial<MiniAppItem> | undefined)?.id === "string"
            ? String((body.miniApp as Partial<MiniAppItem>).id).trim()
            : "";
      if (!revokeAppId) {
        return { ok: false, error: "Invalid miniapp revoke payload: missing miniAppId" };
      }
      return this.store.mutate("p2p_miniapp_revoked", (snap) => {
        const friend = rawId
          ? snap.friends.find(
              (f) =>
                normalizeRawNodeId(f.irohNodeId) === rawId &&
                !f.removedByPeer &&
                f.status !== "pending_in" &&
                f.status !== "pending_out",
            )
          : undefined;
        if (!friend) {
          return { ok: false, error: "Rejected miniapp revoke from unknown or unaccepted peer" };
        }
        const existingApp = snap.miniApps.find((a) => a.id === revokeAppId);
        if (existingApp && existingApp.projectId) {
          const proj = snap.projects.find((p) => p.id === existingApp.projectId);
          const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
          const projOwnerRaw = normalizeRawNodeId(proj?.ownerNodeId ?? "");
          const localOwnsProj = Boolean(myRawId && projOwnerRaw && myRawId === projOwnerRaw);
          if (localOwnsProj && !canPeerWriteMiniApp(snap, existingApp, friend, rawId)) {
            return { ok: false, error: "Rejected unauthorized miniapp revoke from peer" };
          }
        }
        snap.miniApps = snap.miniApps.filter((a) => a.id !== revokeAppId);
        friend.status = "online";
        friend.lastSeenAt = Date.now();
        this.markPeerOnline(rawFromInput || remoteNodeId || friend.irohNodeId, { skipStoreMutation: true });
        return { ok: true, miniAppId: revokeAppId, revoked: true };
      });
    }

    const rawApp = (body.miniApp && typeof body.miniApp === "object" ? body.miniApp : null) as Partial<MiniAppItem> | null;
    const appId = typeof rawApp?.id === "string" ? rawApp.id.trim() : "";
    const name = typeof rawApp?.name === "string" ? rawApp.name.trim() : "";
    if (!rawApp || !appId || !name) {
      return { ok: false, error: "Invalid miniapp sync payload: missing miniApp.id or miniApp.name" };
    }

    return this.store.mutate("p2p_miniapp_synced", (snap) => {
      const friend = rawId
        ? snap.friends.find(
            (f) =>
              normalizeRawNodeId(f.irohNodeId) === rawId &&
              !f.removedByPeer &&
              f.status !== "pending_in" &&
              f.status !== "pending_out",
          )
        : undefined;
      const existingApp = snap.miniApps.find((a) => a.id === appId);
      if (!friend) {
        return { ok: false, error: "Rejected miniapp sync from unknown or unaccepted peer" };
      }

      if (existingApp && !canPeerWriteMiniApp(snap, existingApp, friend, rawId)) {
        return { ok: false, error: "Rejected unauthorized miniapp write from peer" };
      }

      const now = Date.now();
      friend.status = "online";
      friend.lastSeenAt = now;
      this.markPeerOnline(rawFromInput || remoteNodeId || friend.irohNodeId, { skipStoreMutation: true });

      const incomingUpdatedAt =
        typeof rawApp.updatedAt === "number" && Number.isFinite(rawApp.updatedAt) ? rawApp.updatedAt : now;
      if (
        existingApp &&
        typeof existingApp.updatedAt === "number" &&
        Number.isFinite(existingApp.updatedAt) &&
        incomingUpdatedAt < existingApp.updatedAt
      ) {
        return { ok: true, miniAppId: existingApp.id, skippedStale: true };
      }

      const upserted = upsertIncomingMiniAppIntoSnapshot(
        snap,
        { ...rawApp, updatedAt: incomingUpdatedAt },
        rawApp.projectId ?? existingApp?.projectId ?? null,
        now,
        friend,
        rawId,
      );
      if (!upserted) {
        return { ok: true, miniAppId: existingApp?.id ?? appId, skippedStale: true };
      }
      return { ok: true, miniAppId: upserted.id, skippedStale: false };
    });
  }

  public async pushMiniAppStateUpdate(
    appId: string,
    stateData: Record<string, unknown>,
    stateUpdatedAt: number,
    opts?: { timeoutMs?: number },
  ): Promise<GroupSyncDispatchResult> {
    const snap = this.store.getSnapshot();
    const miniApp = snap.miniApps.find((a) => a.id === appId);
    if (!miniApp) {
      return { ok: true, attempted: 0, delivered: 0, results: [] };
    }

    const status = this.p2p?.getStatus();
    const targetFriendIds = new Set<string>(resolveAuthorizedMiniAppFriendIds(snap, miniApp));

    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const seen = new Set<string>();
    const targets: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
    for (const fid of targetFriendIds) {
      const friend = snap.friends.find((f) => f.id === fid);
      if (!friend || friend.removedByPeer || friend.status === "pending_in" || friend.status === "pending_out") {
        continue;
      }
      const nodeId = friend.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const dedupKey = rawId || nodeId;
      if (!nodeId || !dedupKey || (myRawId && rawId === myRawId) || nodeId === snap.me.irohNodeId || seen.has(dedupKey)) {
        continue;
      }
      seen.add(dedupKey);
      targets.push({ peerNodeId: nodeId, peerUrl: this.resolvePeerHttpUrl(nodeId, friend.note) });
    }

    const payload = {
      fromNodeId: snap.me.irohNodeId || status?.nodeId || "iroh://local",
      fromName: snap.me.name,
      appId: miniApp.id,
      projectId: miniApp.projectId,
      stateData: structuredClone(stateData),
      stateUpdatedAt,
    };

    const results: PushPeerDeliveryResult[] = [];
    let delivered = 0;
    for (const target of targets) {
      const cursor = this.ensureCursor(target.peerNodeId, target.peerUrl);
      const res = await this.sendPeerRequest(
        target.peerNodeId,
        "/api/p2p/sync/miniapp-state",
        payload as unknown as Record<string, unknown>,
        { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs ?? 6_000 },
      );
      if (res.ok) {
        delivered += 1;
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: true });
      } else {
        this.enqueueOutbox({
          peerNodeId: target.peerNodeId,
          reqPath: "/api/p2p/sync/miniapp-state",
          dedupeKey: `miniapp-state-sync:${miniApp.id}`,
          body: payload as unknown as Record<string, unknown>,
          lastError: res.error ?? "MiniApp state sync delivery failed",
        });
        results.push({ peerNodeId: target.peerNodeId, transport: res.transport, ok: false, error: res.error });
      }
    }

    return {
      ok: targets.length === 0 || delivered > 0,
      attempted: targets.length,
      delivered,
      results,
    };
  }

  public handleIncomingMiniAppStateSync(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): {
    ok: boolean;
    appId?: string;
    skippedStale?: boolean;
    stateData?: Record<string, unknown>;
    stateUpdatedAt?: number;
    error?: string;
  } {
    const appId = typeof body.appId === "string" ? body.appId.trim() : "";
    const rawState =
      body.stateData && typeof body.stateData === "object" && !Array.isArray(body.stateData)
        ? (body.stateData as Record<string, unknown>)
        : null;
    if (!appId || !rawState) {
      return { ok: false, error: "Invalid miniapp state sync payload: missing appId or stateData" };
    }

    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const rawId = normalizeRawNodeId(rawFromInput);

    const outcome = this.store.mutate("p2p_miniapp_state_synced", (snap) => {
      const friend = rawId
        ? snap.friends.find(
            (f) =>
              normalizeRawNodeId(f.irohNodeId) === rawId &&
              !f.removedByPeer &&
              f.status !== "pending_in" &&
              f.status !== "pending_out",
          )
        : undefined;
      if (!friend) {
        return { ok: false as const, error: "Rejected miniapp state sync from unknown or unaccepted peer" };
      }

      const existingApp = snap.miniApps.find((a) => a.id === appId);
      if (!existingApp) {
        return { ok: false as const, error: `MiniApp not found: ${appId}` };
      }
      if (!canPeerWriteMiniApp(snap, existingApp, friend, rawId)) {
        return {
          ok: false as const,
          error: "Rejected miniapp state sync: sender lacks MiniApp write permission",
        };
      }

      const now = Date.now();
      friend.status = "online";
      friend.lastSeenAt = now;
      this.markPeerOnline(rawFromInput || remoteNodeId || friend.irohNodeId, { skipStoreMutation: true });

      const incomingUpdatedAt =
        typeof body.stateUpdatedAt === "number" && Number.isFinite(body.stateUpdatedAt) ? body.stateUpdatedAt : now;
      const existingUpdatedAt =
        typeof existingApp.stateUpdatedAt === "number" && Number.isFinite(existingApp.stateUpdatedAt)
          ? existingApp.stateUpdatedAt
          : 0;
      if (incomingUpdatedAt < existingUpdatedAt) {
        return {
          ok: true as const,
          appId: existingApp.id,
          skippedStale: true,
          stateData: existingApp.stateData ?? {},
          stateUpdatedAt: existingUpdatedAt,
        };
      }

      const clonedState = structuredClone(rawState);
      existingApp.stateData = clonedState;
      existingApp.stateUpdatedAt = incomingUpdatedAt;
      return {
        ok: true as const,
        appId: existingApp.id,
        skippedStale: false,
        stateData: clonedState,
        stateUpdatedAt: incomingUpdatedAt,
      };
    });

    if (outcome.ok && !outcome.skippedStale && outcome.stateData) {
      this.store.broadcast({
        type: "miniapp_state_updated",
        appId: outcome.appId,
        stateData: outcome.stateData,
        stateUpdatedAt: outcome.stateUpdatedAt,
        at: Date.now(),
      } as unknown as import("@3pace/shared").ServerEvent);
    }

    return outcome;
  }

  private findLocalAttachmentFile(att: Partial<ChatAttachment>): string | null {
    const wire = att as WireAttachment;
    const directCandidates = [wire.localPath, wire.storagePath].filter(
      (p): p is string => typeof p === "string" && p.trim().length > 0,
    );
    for (const candidate of directCandidates) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // ignore unreadable path
      }
    }

    const rawId = typeof att.id === "string" ? att.id.trim() : "";
    const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, "");
    if (!safeId) return null;

    const attDir = path.resolve(this.store.dataDir, "attachments");
    if (!fs.existsSync(attDir)) return null;

    // Primary layout: <dataDir>/attachments/<safeId>-<safeName>
    try {
      const prefix = `${safeId}-`;
      const match = fs.readdirSync(attDir).find((f) => f.startsWith(prefix));
      if (match) {
        const full = path.resolve(attDir, match);
        if (full.startsWith(attDir + path.sep) && fs.existsSync(full) && fs.statSync(full).isFile()) {
          return full;
        }
      }
    } catch {
      // ignore
    }

    // Secondary nested layout fallback: <dataDir>/attachments/<safeId>/<filename>
    try {
      const nestedDir = path.resolve(attDir, safeId);
      if (nestedDir.startsWith(attDir + path.sep) && fs.existsSync(nestedDir) && fs.statSync(nestedDir).isDirectory()) {
        const entries = fs.readdirSync(nestedDir);
        for (const entry of entries) {
          const full = path.resolve(nestedDir, entry);
          if (full.startsWith(nestedDir + path.sep) && fs.existsSync(full) && fs.statSync(full).isFile()) {
            return full;
          }
        }
      }
    } catch {
      // ignore
    }

    return null;
  }

  public handleIncomingAttachmentBlobRequest(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): P2pAttachmentBlobResponse {
    const attachmentId = typeof body.attachmentId === "string" ? body.attachmentId.trim() : "";
    if (!attachmentId) {
      return { ok: false, error: "Missing attachmentId" };
    }

    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const rawId = normalizeRawNodeId(rawFromInput);
    if (!rawId) {
      return { ok: false, error: "Missing caller node identity" };
    }

    const snap = this.store.getSnapshot();
    const friend = snap.friends.find(
      (f) =>
        normalizeRawNodeId(f.irohNodeId) === rawId &&
        !f.removedByPeer &&
        f.status !== "pending_in" &&
        f.status !== "pending_out",
    );
    if (!friend) {
      return { ok: false, error: "Unauthorized peer for attachment blob request" };
    }

    this.markPeerOnline(rawFromInput || remoteNodeId || friend.irohNodeId);

    // Only permit attachments present in a thread shared with this accepted friend
    const permittedThreadIds = new Set<string>();
    if (friend.dmThreadId) {
      permittedThreadIds.add(friend.dmThreadId);
    }
    for (const grp of snap.groups) {
      if (!grp.removedByPeer && grp.memberFriendIds.includes(friend.id) && grp.threadId) {
        permittedThreadIds.add(grp.threadId);
      }
    }

    let matchedAttachment: ChatAttachment | null = null;
    for (const threadId of permittedThreadIds) {
      const msgs = snap.messagesByThread[threadId] ?? [];
      for (const m of msgs) {
        const found = (m.attachments ?? []).find((a) => a.id === attachmentId);
        if (found) {
          matchedAttachment = found;
          break;
        }
      }
      if (matchedAttachment) break;
    }

    if (!matchedAttachment) {
      return { ok: false, error: `Attachment not found in shared threads: ${attachmentId}` };
    }

    const localPath = this.findLocalAttachmentFile(matchedAttachment);
    if (!localPath) {
      return { ok: false, error: `Attachment binary missing on disk: ${attachmentId}` };
    }

    try {
      const stat = fs.statSync(localPath);
      if (!stat.isFile()) {
        return { ok: false, error: "Attachment path is not a file" };
      }
      if (stat.size > MAX_P2P_ATTACHMENT_BLOB_BYTES) {
        return {
          ok: false,
          error: `Attachment exceeds max P2P blob size (${MAX_P2P_ATTACHMENT_BLOB_BYTES} bytes)`,
        };
      }
      const buf = fs.readFileSync(localPath);
      return {
        ok: true,
        attachmentId: matchedAttachment.id,
        filename: matchedAttachment.name || path.basename(localPath),
        mimeType: matchedAttachment.mimeType || "application/octet-stream",
        sizeBytes: buf.length,
        base64: buf.toString("base64"),
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async fetchAttachmentBlobFromPeer(
    peerNodeId: string,
    attachmentId: string,
    opts?: { peerUrl?: string | null; threadId?: string; messageId?: string; timeoutMs?: number },
  ): Promise<AttachmentSyncResult> {
    const cleanAttId = (attachmentId || "").trim();
    if (!cleanAttId) {
      return { ok: false, attachmentId: "", error: "Missing attachmentId" };
    }
    if (this.inFlightAttachmentFetches.has(cleanAttId)) {
      return { ok: false, attachmentId: cleanAttId, error: "Attachment fetch already in progress" };
    }

    this.inFlightAttachmentFetches.add(cleanAttId);
    try {
      const snap = this.store.getSnapshot();
      const myNodeId = snap.me.irohNodeId || this.p2p?.getStatus()?.nodeId || "iroh://local";
      const cursor = this.ensureCursor(peerNodeId, opts?.peerUrl);
      const res = await this.sendPeerRequest(
        peerNodeId,
        "/api/p2p/attachment-blob",
        {
          fromNodeId: myNodeId,
          attachmentId: cleanAttId,
        },
        { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs ?? 20_000 },
      );

      if (!res.ok || !res.data || res.data.ok === false || typeof res.data.base64 !== "string") {
        return {
          ok: false,
          attachmentId: cleanAttId,
          peerNodeId,
          error:
            res.error ??
            (typeof res.data?.error === "string" ? res.data.error : "Attachment blob fetch failed"),
        };
      }

      const buf = Buffer.from(res.data.base64, "base64");
      if (buf.length > MAX_P2P_ATTACHMENT_BLOB_BYTES) {
        return {
          ok: false,
          attachmentId: cleanAttId,
          peerNodeId,
          error: "Fetched attachment exceeds size limit",
        };
      }

      const safeId = cleanAttId.replace(/[^a-zA-Z0-9_-]/g, "") || makeId("att");
      const filename =
        typeof res.data.filename === "string" && res.data.filename.trim()
          ? res.data.filename.trim()
          : "attachment";
      const safeName = sanitizeAttachmentFilename(filename);
      const mimeType =
        typeof res.data.mimeType === "string" && res.data.mimeType.trim()
          ? res.data.mimeType.trim()
          : "application/octet-stream";

      const dir = path.join(this.store.dataDir, "attachments");
      fs.mkdirSync(dir, { recursive: true });
      const localPath = path.join(dir, `${safeId}-${safeName}`);
      fs.writeFileSync(localPath, buf);

      const url = `/api/attachments/${encodeURIComponent(safeId)}/${encodeURIComponent(safeName)}`;
      const ext = path.extname(safeName).toLowerCase();
      let textPreview: string | undefined;
      if (
        (TEXT_PREVIEW_EXTENSIONS.has(ext) || mimeType.startsWith("text/")) &&
        buf.length <= 2 * 1024 * 1024
      ) {
        try {
          textPreview = buf.toString("utf8").slice(0, 8000);
        } catch {
          // ignore
        }
      }

      this.store.mutate("p2p_attachment_synced", (draft) => {
        const threadIds = opts?.threadId ? [opts.threadId] : Object.keys(draft.messagesByThread);
        let updatedAny = false;
        const applyToThread = (tid: string) => {
          const msgs = draft.messagesByThread[tid] ?? [];
          for (const m of msgs) {
            if (opts?.messageId && m.id !== opts.messageId) continue;
            for (const att of m.attachments ?? []) {
              if (att.id === cleanAttId || att.id === safeId) {
                att.localPath = localPath;
                att.url = url;
                att.sizeBytes = buf.length;
                if (mimeType) att.mimeType = mimeType;
                if (!att.name) att.name = filename;
                if (textPreview && !att.textPreview) att.textPreview = textPreview;
                updatedAny = true;
              }
            }
          }
        };
        for (const tid of threadIds) applyToThread(tid);
        if (!updatedAny && opts?.threadId) {
          for (const tid of Object.keys(draft.messagesByThread)) {
            if (tid !== opts.threadId) applyToThread(tid);
          }
        }
      });

      return {
        ok: true,
        attachmentId: safeId,
        localPath,
        url,
        filename,
        mimeType,
        sizeBytes: buf.length,
        peerNodeId,
      };
    } catch (err) {
      return {
        ok: false,
        attachmentId: cleanAttId,
        peerNodeId,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      this.inFlightAttachmentFetches.delete(cleanAttId);
    }
  }

  private enqueueMissingAttachmentsForMessage(
    peerNodeId: string,
    threadId: string,
    message: Message,
  ): void {
    if (!Array.isArray(message.attachments) || message.attachments.length === 0) return;
    const snap = this.store.getSnapshot();
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const peerRawId = normalizeRawNodeId(peerNodeId);
    if (!peerNodeId || (myRawId && peerRawId && myRawId === peerRawId)) return;

    for (const att of message.attachments) {
      if (!att?.id) continue;
      if (this.findLocalAttachmentFile(att)) continue;
      void this.fetchAttachmentBlobFromPeer(peerNodeId, att.id, {
        threadId,
        messageId: message.id,
      }).catch(() => {});
    }
  }

  public async syncAttachmentById(
    attachmentId: string,
    opts?: { peerNodeId?: string; peerUrl?: string | null; timeoutMs?: number },
  ): Promise<AttachmentSyncResult> {
    const cleanAttId = (attachmentId || "").trim();
    if (!cleanAttId) {
      return { ok: false, attachmentId: "", error: "Missing attachmentId" };
    }

    const snap = this.store.getSnapshot();
    let foundThreadId: string | undefined;
    let foundMessage: Message | undefined;
    let foundAttachment: ChatAttachment | undefined;

    for (const [tid, msgs] of Object.entries(snap.messagesByThread)) {
      for (const m of msgs) {
        const att = (m.attachments ?? []).find((a) => a.id === cleanAttId);
        if (att) {
          foundThreadId = tid;
          foundMessage = m;
          foundAttachment = att;
          break;
        }
      }
      if (foundAttachment) break;
    }

    const existingFile = this.findLocalAttachmentFile(foundAttachment ?? { id: cleanAttId });
    if (existingFile) {
      const safeId = cleanAttId.replace(/[^a-zA-Z0-9_-]/g, "") || cleanAttId;
      const filename = foundAttachment?.name || path.basename(existingFile).replace(new RegExp(`^${safeId}-`), "");
      const safeName = sanitizeAttachmentFilename(filename);
      const url = `/api/attachments/${encodeURIComponent(safeId)}/${encodeURIComponent(safeName)}`;
      if (foundAttachment && (!foundAttachment.localPath || foundAttachment.localPath !== existingFile)) {
        this.store.mutate("p2p_attachment_local_repaired", (draft) => {
          for (const msgs of Object.values(draft.messagesByThread)) {
            for (const m of msgs) {
              for (const a of m.attachments ?? []) {
                if (a.id === cleanAttId) {
                  a.localPath = existingFile;
                  a.url = url;
                }
              }
            }
          }
        });
      }
      return {
        ok: true,
        alreadyLocal: true,
        attachmentId: cleanAttId,
        localPath: existingFile,
        url,
        filename,
        mimeType: foundAttachment?.mimeType,
        sizeBytes: fs.statSync(existingFile).size,
      };
    }

    // Build ordered candidate peers to fetch from
    const candidatePeers: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
    const seenRaw = new Set<string>();
    const addCandidate = (nodeId?: string | null, noteOrUrl?: string | null) => {
      const trimmed = (nodeId ?? "").trim();
      if (!trimmed) return;
      const rawId = normalizeRawNodeId(trimmed) || trimmed;
      const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
      if (myRawId && rawId === myRawId) return;
      if (seenRaw.has(rawId)) return;
      seenRaw.add(rawId);
      candidatePeers.push({
        peerNodeId: trimmed,
        peerUrl: opts?.peerUrl ?? this.resolvePeerHttpUrl(trimmed, noteOrUrl),
      });
    };

    if (opts?.peerNodeId) {
      addCandidate(opts.peerNodeId, opts.peerUrl);
    }
    if (foundMessage?.senderFriendId) {
      const fr = snap.friends.find(
        (f) => f.id === foundMessage!.senderFriendId || normalizeRawNodeId(f.irohNodeId) === foundMessage!.senderFriendId,
      );
      if (fr && !fr.removedByPeer) addCandidate(fr.irohNodeId, fr.note);
    }
    if (foundThreadId) {
      const thread = snap.threads.find((t) => t.id === foundThreadId);
      if (thread?.kind === "friend_dm") {
        const fr = snap.friends.find((f) => f.id === thread.targetId || f.dmThreadId === foundThreadId);
        if (fr && !fr.removedByPeer) addCandidate(fr.irohNodeId, fr.note);
      } else if (thread?.kind === "group") {
        const grp = snap.groups.find((g) => g.id === thread.targetId || g.threadId === foundThreadId);
        if (grp) {
          for (const fid of grp.memberFriendIds) {
            const fr = snap.friends.find((f) => f.id === fid);
            if (fr && !fr.removedByPeer) addCandidate(fr.irohNodeId, fr.note);
          }
        }
      }
    }
    for (const fr of snap.friends) {
      if (!fr.removedByPeer && fr.status !== "pending_in" && fr.status !== "pending_out") {
        addCandidate(fr.irohNodeId, fr.note);
      }
    }

    if (candidatePeers.length === 0) {
      return { ok: false, attachmentId: cleanAttId, error: "No reachable peer found for attachment" };
    }

    let lastError = "Failed to fetch attachment from peers";
    for (const candidate of candidatePeers) {
      const fetched = await this.fetchAttachmentBlobFromPeer(candidate.peerNodeId, cleanAttId, {
        peerUrl: candidate.peerUrl,
        threadId: foundThreadId,
        messageId: foundMessage?.id,
        timeoutMs: opts?.timeoutMs,
      });
      if (fetched.ok) return fetched;
      if (fetched.error) lastError = fetched.error;
    }

    return { ok: false, attachmentId: cleanAttId, error: lastError };
  }

  private ensureCursor(peerNodeId: string, peerUrl?: string | null): PeerSyncCursor {
    let cursor = this.cursors.get(peerNodeId);
    if (!cursor) {
      cursor = {
        peerNodeId,
        peerUrl: peerUrl ?? this.peerUrls.get(peerNodeId) ?? null,
        lastPullAt: 0,
        lastPushAt: 0,
        lastSyncAt: 0,
        deliveredCount: 0,
        receivedCount: 0,
        lastError: null,
      };
      this.cursors.set(peerNodeId, cursor);
    } else if (peerUrl) {
      cursor.peerUrl = peerUrl;
    }
    return cursor;
  }

  private resolvePeerHttpUrl(peerNodeId: string, explicitUrl?: string | null): string | null {
    const direct = extractHttpUrl(explicitUrl) ?? extractHttpUrl(peerNodeId) ?? this.peerUrls.get(peerNodeId);
    if (direct) return direct;
    const rawId = normalizeRawNodeId(peerNodeId);
    const friend = this.store
      .getSnapshot()
      .friends.find((f) => f.irohNodeId === peerNodeId || (rawId && normalizeRawNodeId(f.irohNodeId) === rawId) || f.id === peerNodeId);
    return extractHttpUrl(friend?.note);
  }

  private async sendPeerRequest(
    peerNodeId: string,
    reqPath: string,
    body: Record<string, unknown>,
    opts?: { peerUrl?: string | null; method?: "GET" | "POST"; timeoutMs?: number },
  ): Promise<{ ok: boolean; transport: "iroh" | "http" | "none"; data?: Record<string, unknown>; error?: string }> {
    const method = opts?.method ?? "POST";
    const timeoutMs = opts?.timeoutMs ?? 12_000;
    let irohError: string | undefined;

    if (this.p2p && peerNodeId.startsWith("iroh://")) {
      const parsed = parsePeerCard(peerNodeId);
      const quicRes = await this.p2p.sendJsonToPeer(peerNodeId, reqPath, body, {
        relayUrl: parsed.relayUrl,
        directAddrs: parsed.directAddrs,
        timeoutMs,
      });
      if (quicRes.ok) {
        if (reqPath !== "/api/p2p/friend-remove") {
          this.markPeerOnline(peerNodeId);
        }
        return { ok: true, transport: "iroh", data: quicRes.response };
      }
      irohError = quicRes.error;
    }

    const httpBase = this.resolvePeerHttpUrl(peerNodeId, opts?.peerUrl);
    if (httpBase) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      timer.unref?.();
      try {
        const res = await fetch(`${httpBase}${reqPath}`, {
          method,
          headers: method === "POST" ? { "Content-Type": "application/json" } : undefined,
          body: method === "POST" ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });
        const text = await res.text();
        const data = text ? (JSON.parse(text) as Record<string, unknown>) : { ok: res.ok };
        const ok = res.ok && data.ok !== false;
        if (ok && reqPath !== "/api/p2p/friend-remove") {
          this.markPeerOnline(peerNodeId);
        }
        return {
          ok,
          transport: "http",
          data,
          error: res.ok ? undefined : String(data.error ?? `HTTP ${res.status}`),
        };
      } catch (err) {
        return {
          ok: false,
          transport: "http",
          error: err instanceof Error ? err.message : String(err),
        };
      } finally {
        clearTimeout(timer);
      }
    }

    return {
      ok: false,
      transport: "none",
      error: irohError ?? `Peer ${peerNodeId} is unreachable (Iroh offline and no HTTP fallback URL)`,
    };
  }

  public buildOutboundMessageForP2p(rawMessage: Message): Message {
    const baseMessage: Message =
      rawMessage.actionCard?.emailDraft?.reason !== undefined
        ? { ...rawMessage, actionCard: stripApproverOnlyActionCardFields(rawMessage.actionCard) }
        : rawMessage;
    const message: Message =
      Array.isArray(baseMessage.docRefs) && baseMessage.docRefs.length > 0
        ? { ...baseMessage, docRefs: baseMessage.docRefs.slice(0, 20).map((r) => ({ ...r })) }
        : baseMessage;
    if (!Array.isArray(message.attachments) || message.attachments.length === 0) {
      return message;
    }
    const outboundAttachments: WireAttachment[] = message.attachments.map((raw) => {
      const att = raw as WireAttachment;
      const filePath = att.localPath || att.storagePath;
      const copy: WireAttachment = { ...att };
      delete copy.localPath;
      delete copy.storagePath;
      // Strip oversized pre-inlined data URLs so P2P envelopes stay small and never cause QUIC head-of-line blocking;
      // receivers fetch missing blobs asynchronously via enqueueMissingAttachmentsForMessage.
      if (typeof copy.inlineDataUrl === "string" && copy.inlineDataUrl.length > MAX_INLINE_DATA_URL_CHARS) {
        delete copy.inlineDataUrl;
      }
      if (typeof copy.dataUrl === "string" && copy.dataUrl.length > MAX_INLINE_DATA_URL_CHARS) {
        delete copy.dataUrl;
      }
      if (filePath && !copy.inlineDataUrl) {
        try {
          if (fs.existsSync(filePath)) {
            const stat = fs.statSync(filePath);
            if (stat.isFile() && stat.size <= MAX_INLINE_ATTACHMENT_BYTES) {
              const buf = fs.readFileSync(filePath);
              const mime = att.mimeType || "application/octet-stream";
              copy.inlineDataUrl = `data:${mime};base64,${buf.toString("base64")}`;
            }
          }
        } catch {
          // Ignore unreadable local attachment file and send metadata only
        }
      }
      return copy;
    });
    return {
      ...message,
      attachments: outboundAttachments,
    };
  }

  private hydrateIncomingAttachments(attachments?: Message["attachments"]): Message["attachments"] {
    if (!Array.isArray(attachments) || attachments.length === 0) {
      return attachments;
    }
    return attachments.map((raw) => {
      const att = raw as WireAttachment;
      const existingPath = att.localPath || att.storagePath;
      const hasLocalFile = Boolean(existingPath && fs.existsSync(existingPath));
      const rawDataUrl = att.inlineDataUrl || att.dataUrl;

      if (!hasLocalFile && typeof rawDataUrl === "string" && rawDataUrl.startsWith("data:")) {
        const commaIdx = rawDataUrl.indexOf(",");
        if (commaIdx > 0) {
          const b64 = rawDataUrl.slice(commaIdx + 1);
          try {
            const buf = Buffer.from(b64, "base64");
            if (buf.length <= MAX_P2P_ATTACHMENT_BLOB_BYTES) {
              const safeId =
                (att.id || makeId("att")).replace(/[^a-zA-Z0-9_-]/g, "") || makeId("att");
              const safeName = sanitizeAttachmentFilename(att.name || "attachment");
              const dir = path.join(this.store.dataDir, "attachments");
              fs.mkdirSync(dir, { recursive: true });
              const localPath = path.join(dir, `${safeId}-${safeName}`);
              fs.writeFileSync(localPath, buf);

              const clean: ChatAttachment = {
                id: safeId,
                name: att.name || safeName,
                mimeType: att.mimeType || "application/octet-stream",
                sizeBytes: buf.length,
                kind: att.kind === "image" || (att.mimeType ?? "").startsWith("image/") ? "image" : "file",
                url: `/api/attachments/${encodeURIComponent(safeId)}/${encodeURIComponent(safeName)}`,
                localPath,
                ...(att.textPreview ? { textPreview: att.textPreview } : {}),
              };
              return clean;
            }
          } catch {
            // Fall back to preserving dataUrl on the attachment if local write fails
          }
        }
        const fallback: WireAttachment = {
          ...att,
          url: att.url || rawDataUrl,
          dataUrl: rawDataUrl,
        };
        delete fallback.inlineDataUrl;
        delete fallback.storagePath;
        return fallback;
      }

      const cleaned: WireAttachment = { ...att };
      delete cleaned.inlineDataUrl;
      return cleaned;
    });
  }

  private buildPeerRunContextForGroupMessage(
    snap: ReturnType<ThreePaceStore["getSnapshot"]>,
    threadId: string,
    message: Message,
    groupId?: string | null,
  ): P2pPeerRunContext | null {
    // Only human-authored group messages carry caller workflow & remote bot model overrides.
    if (message.senderBotId || message.role === "system") return null;
    const group =
      (groupId ? snap.groups.find((g) => g.id === groupId) : undefined) ??
      snap.groups.find((g) => g.threadId === threadId);
    if (!group) return null;

    const botModelOverrides: NonNullable<P2pPeerRunContext["botModelOverrides"]> = {};
    for (const botId of group.memberBotIds) {
      const bot = snap.bots.find((b) => b.id === botId);
      if (!bot || bot.isRemoteFriendBot !== true) continue;
      if (bot.localModelOverride === true) {
        botModelOverrides[bot.id] = {
          engine: bot.engine,
          model: bot.model,
          ...(bot.effortLevel !== undefined ? { effortLevel: bot.effortLevel } : {}),
        };
      }
    }

    const activeRhythm = group.activeRhythmId
      ? ((snap.coreWorkflows ?? []).find((r) => r.id === group.activeRhythmId) ?? null)
      : null;
    const rawPresetId =
      group.thinkingPresetId !== undefined ? group.thinkingPresetId : (snap.activeThinkingPresetId ?? null);
    const thinkingPreset =
      typeof rawPresetId === "string" && rawPresetId.trim() && rawPresetId.trim() !== "none"
        ? ((snap.thinkingPresets ?? []).find((p) => p.id === rawPresetId.trim()) ?? null)
        : null;

    return {
      ...(Object.keys(botModelOverrides).length > 0 ? { botModelOverrides } : {}),
      workflowMode: group.workflowMode,
      rhythm: activeRhythm,
      specEnabled: Boolean(group.specEnabled),
      requirePlanApproval: Boolean(group.requirePlanApproval),
      thinkingPresetId: rawPresetId ?? null,
      thinkingPreset,
      activeSkillIds: Array.isArray(group.activeSkillIds) ? [...group.activeSkillIds] : [],
      discussionState: group.discussionState?.enabled
        ? {
            enabled: true,
            style: group.discussionState.style ?? "free",
            ...(group.discussionState.thinking ? { thinking: group.discussionState.thinking } : {}),
            ...(group.discussionState.oneShotWriteUnlocked ? { oneShotWriteUnlocked: true } : {}),
            ...(group.discussionState.unlockedAt !== undefined ? { unlockedAt: group.discussionState.unlockedAt } : {}),
          }
        : {
            enabled: false,
            style: group.discussionState?.style ?? "free",
          },
    };
  }

  private buildSignedEnvelope(threadId: string, message: Message, groupId?: string | null): P2pMessageEnvelope {
    const snap = this.store.getSnapshot();
    const fromNodeId = snap.me.irohNodeId || "iroh://local";
    const senderBot = message.senderBotId ? snap.bots.find((b) => b.id === message.senderBotId) : undefined;
    const thread = snap.threads.find((t) => t.id === threadId);
    const threadKind: "friend_dm" | "group" = groupId || thread?.kind === "group" ? "group" : "friend_dm";
    const outboundMessage = this.buildOutboundMessageForP2p(message);
    const peerRunContext =
      threadKind === "group"
        ? this.buildPeerRunContextForGroupMessage(snap, threadId, message, groupId)
        : null;
    const unsigned: Omit<P2pMessageEnvelope, "signature"> = {
      version: 1,
      envelopeId: makeId("env"),
      fromNodeId,
      fromUserId: snap.me.id,
      fromName: snap.me.name,
      threadId,
      threadKind,
      groupId: groupId ?? null,
      message: outboundMessage,
      botProfile: senderBot
        ? toBotProfile(senderBot, fromNodeId, snap.me.name, collectOwnerAvailableModels(this.store))
        : null,
      ...(peerRunContext ? { peerRunContext } : {}),
      sentAt: Date.now(),
    };
    const canonical = canonicalEnvelopePayload(unsigned);
    const signature = this.p2p ? this.p2p.signPayload(canonical) : signEnvelopeFallback(fromNodeId, canonical);
    return { ...unsigned, signature };
  }

  private resolveTargetFriendsForThread(threadId: string, explicitPeerNodeIds?: string[]): Array<{ peerNodeId: string; peerUrl?: string | null }> {
    if (explicitPeerNodeIds && explicitPeerNodeIds.length > 0) {
      return explicitPeerNodeIds.map((peerNodeId) => ({
        peerNodeId,
        peerUrl: this.resolvePeerHttpUrl(peerNodeId),
      }));
    }
    const snap = this.store.getSnapshot();
    const thread = snap.threads.find((t) => t.id === threadId);
    if (!thread) return [];

    const friends: Friend[] = [];
    if (thread.kind === "friend_dm") {
      const friend = snap.friends.find((f) => f.id === thread.targetId || f.dmThreadId === threadId);
      if (friend) friends.push(friend);
    } else if (thread.kind === "group") {
      const group = snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId);
      if (group) {
        for (const fid of group.memberFriendIds) {
          const friend = snap.friends.find((f) => f.id === fid);
          if (friend) friends.push(friend);
        }
      }
    }

    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const seen = new Set<string>();
    const targets: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
    for (const f of friends) {
      const nodeId = f.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const dedupKey = rawId || nodeId;
      if (!nodeId || (myRawId && rawId === myRawId) || nodeId === snap.me.irohNodeId || seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      targets.push({ peerNodeId: nodeId, peerUrl: this.resolvePeerHttpUrl(nodeId, f.note) });
    }
    return targets;
  }

  public async pushMessageToPeers(
    threadId: string,
    message: Message,
    opts?: { peerNodeIds?: string[]; peerUrls?: Record<string, string>; timeoutMs?: number },
  ): Promise<PushResult> {
    const snap = this.store.getSnapshot();
    const thread = snap.threads.find((t) => t.id === threadId);
    if (thread?.kind === "bot_dm") {
      return {
        ok: true,
        envelopeId: "",
        attempted: 0,
        delivered: 0,
        results: [],
      };
    }
    const group = snap.groups.find((g) => g.threadId === threadId);
    const envelope = this.buildSignedEnvelope(threadId, message, group?.id ?? null);
    this.seenMessageIds.add(message.id);

    const targets = this.resolveTargetFriendsForThread(threadId, opts?.peerNodeIds);
    const results: PushPeerDeliveryResult[] = [];
    let delivered = 0;

    for (const target of targets) {
      const cursor = this.ensureCursor(target.peerNodeId, opts?.peerUrls?.[target.peerNodeId] ?? target.peerUrl);
      const sendRes = await this.sendPeerRequest(
        target.peerNodeId,
        "/api/p2p/sync/envelope",
        envelope as unknown as Record<string, unknown>,
        { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs ?? 12_000 },
      );
      cursor.lastPushAt = Date.now();
      if (sendRes.ok) {
        delivered += 1;
        this.deliveredCount += 1;
        cursor.deliveredCount += 1;
        cursor.lastSyncAt = Math.max(cursor.lastSyncAt, message.createdAt || Date.now());
        cursor.lastError = null;
        results.push({
          peerNodeId: target.peerNodeId,
          transport: sendRes.transport,
          ok: true,
          deduplicated: Boolean(sendRes.data?.deduplicated),
        });
      } else {
        cursor.lastError = sendRes.error ?? "Delivery failed";
        this.enqueueOutbox({
          peerNodeId: target.peerNodeId,
          reqPath: "/api/p2p/sync/envelope",
          dedupeKey: `envelope:${message.id}`,
          body: envelope as unknown as Record<string, unknown>,
          lastError: cursor.lastError,
        });
        results.push({
          peerNodeId: target.peerNodeId,
          transport: sendRes.transport,
          ok: false,
          error: sendRes.error,
        });
      }
    }

    if (targets.length > 0) {
      this.persistCursors();
    }

    return {
      ok: targets.length === 0 || delivered > 0,
      envelopeId: envelope.envelopeId,
      attempted: targets.length,
      delivered,
      results,
    };
  }

  public handleIncomingEnvelope(envelope: Partial<P2pMessageEnvelope>): HandleEnvelopeResult {
    const msg = envelope.message;
    if (!msg || typeof msg.id !== "string" || !msg.id.trim()) {
      return { ok: false, deduplicated: false, error: "Invalid P2P envelope: missing message.id" };
    }
    if (this.deletedMessageIds.has(msg.id)) {
      this.seenMessageIds.add(msg.id);
      this.deduplicatedCount += 1;
      return { ok: true, deduplicated: true };
    }
    if ((envelope.threadKind as string | undefined) === "bot_dm") {
      return { ok: false, deduplicated: false, error: "Rejected non-shared thread envelope" };
    }
    const fromNodeId = String(envelope.fromNodeId || "").trim();
    const parsedFrom = parsePeerCard(fromNodeId);
    const fromRawId = parsedFrom.rawNodeId;
    if (!fromNodeId || !fromRawId) {
      return { ok: false, deduplicated: false, error: "Rejected envelope: missing sender nodeId" };
    }

    // Strict peer auth BEFORE mutating or deduplicating: reject unknown, pending, or removed peers
    const currentSnap = this.store.getSnapshot();
    const authFriend = currentSnap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === fromRawId);
    if (!authFriend) {
      return { ok: false, deduplicated: false, error: "Rejected envelope from unknown peer" };
    }
    if (
      authFriend.removedByPeer ||
      authFriend.status === "pending_in" ||
      authFriend.status === "pending_out"
    ) {
      return { ok: false, deduplicated: false, error: "Rejected envelope from unaccepted or removed peer" };
    }

    this.p2p?.registerPeer(fromNodeId);
    const cursor = this.ensureCursor(fromNodeId);

    const isThreadAuthorizedForFriend = (
      snap: ReturnType<ThreePaceStore["getSnapshot"]>,
      tid: string,
      friend: Friend,
    ): boolean => {
      const thread = snap.threads.find((t) => t.id === tid);
      if (!thread) return false;
      if (thread.kind === "friend_dm") {
        return thread.id === friend.dmThreadId;
      }
      if (thread.kind === "group") {
        const grp = snap.groups.find((g) => g.id === thread.targetId || g.threadId === thread.id);
        return Boolean(grp && !grp.removedByPeer && grp.memberFriendIds.includes(friend.id));
      }
      return false;
    };

    const resolveAuthorizedTargetThreadId = (
      snap: ReturnType<ThreePaceStore["getSnapshot"]>,
      friend: Friend,
    ): { ok: true; threadId: string; isDm: boolean } | { ok: false } => {
      if (envelope.groupId || envelope.threadKind === "group") {
        const grp = envelope.groupId
          ? snap.groups.find((g) => g.id === envelope.groupId)
          : envelope.threadId
            ? snap.groups.find((g) => g.threadId === envelope.threadId)
            : undefined;
        if (
          !grp ||
          grp.removedByPeer ||
          !grp.memberFriendIds.includes(friend.id) ||
          !snap.threads.some((t) => t.id === grp.threadId && t.kind === "group")
        ) {
          return { ok: false };
        }
        return { ok: true, threadId: grp.threadId, isDm: false };
      }

      if (envelope.threadId) {
        const existingThread = snap.threads.find((t) => t.id === envelope.threadId);
        if (existingThread?.kind === "bot_dm") {
          return { ok: false };
        }
        if (existingThread?.kind === "group") {
          const grp = snap.groups.find((g) => g.id === existingThread.targetId || g.threadId === existingThread.id);
          if (!grp || grp.removedByPeer || !grp.memberFriendIds.includes(friend.id)) {
            return { ok: false };
          }
          return { ok: true, threadId: existingThread.id, isDm: false };
        }
        if (existingThread?.kind === "friend_dm" && existingThread.id !== friend.dmThreadId) {
          return { ok: false };
        }
      }

      if ((envelope.threadKind as string | undefined) === "bot_dm") {
        return { ok: false };
      }

      return { ok: true, threadId: friend.dmThreadId, isDm: true };
    };

    // Fast-path + authoritative store deduplication by message.id (strictly scoped to authorized threads)
    let existingAuthorizedThreadId: string | undefined;
    let existingAuthorizedMsg: Message | undefined;
    let existsInUnauthorizedThread = false;

    for (const [tid, list] of Object.entries(currentSnap.messagesByThread)) {
      const found = list.find((m) => m.id === msg.id);
      if (!found) continue;
      if (isThreadAuthorizedForFriend(currentSnap, tid, authFriend)) {
        existingAuthorizedThreadId = tid;
        existingAuthorizedMsg = found;
      } else {
        existsInUnauthorizedThread = true;
      }
      break;
    }

    if (existsInUnauthorizedThread) {
      return { ok: false, deduplicated: false, error: "Rejected non-shared thread envelope" };
    }

    const alreadyExists = Boolean(existingAuthorizedMsg) || this.seenMessageIds.has(msg.id);

    if (alreadyExists) {
      // Even when message was seen previously (e.g. deleted locally), verify the envelope targets an authorized thread
      const targetCheck = existingAuthorizedThreadId
        ? { ok: true as const, threadId: existingAuthorizedThreadId }
        : resolveAuthorizedTargetThreadId(currentSnap, authFriend);
      if (!targetCheck.ok) {
        return { ok: false, deduplicated: false, error: "Rejected non-shared thread envelope" };
      }

      this.seenMessageIds.add(msg.id);
      cursor.lastSyncAt = Math.max(cursor.lastSyncAt, msg.createdAt || Date.now());
      this.markPeerOnline(fromNodeId);

      // Check if an existing authorized message is receiving richer/updated content
      // (e.g. an empty in-flight bot placeholder being updated with the completed reply)
      if (existingAuthorizedThreadId && existingAuthorizedMsg) {
        const incomingExt = msg as Message & { streaming?: boolean; toolCalls?: unknown[] };
        const existingExt = existingAuthorizedMsg as Message & { streaming?: boolean; toolCalls?: unknown[] };
        const incomingToolCalls = incomingExt.toolCalls;
        const existingToolCalls = existingExt.toolCalls;
        const incomingIsRemoteBot = msg.role === "bot" || Boolean(msg.senderBotId);
        const existingIsLocalOwnedBot = isLocalOwnedBotMessage(currentSnap, existingAuthorizedMsg);
        const isRicherOrUpdated =
          (!existingIsLocalOwnedBot &&
            ((msg.text || "").trim().length > (existingAuthorizedMsg.text || "").trim().length ||
              (existingExt.streaming === true && incomingExt.streaming !== true) ||
              (incomingIsRemoteBot && existingAuthorizedMsg.isRemoteFriend === true) ||
              (incomingToolCalls?.length ?? 0) > (existingToolCalls?.length ?? 0) ||
              (Boolean(msg.liveTaskCard) && !existingAuthorizedMsg.liveTaskCard))) ||
          (msg.attachments?.length ?? 0) > (existingAuthorizedMsg.attachments?.length ?? 0) ||
          (msg.docRefs?.length ?? 0) > (existingAuthorizedMsg.docRefs?.length ?? 0) ||
          (Boolean(msg.actionCard) && !existingAuthorizedMsg.actionCard) ||
          (Boolean(msg.blindResult) && !existingAuthorizedMsg.blindResult);

        if (isRicherOrUpdated) {
          const targetThreadId = existingAuthorizedThreadId;
          const hydratedAttachments = this.hydrateIncomingAttachments(msg.attachments);
          const updatedMsg = this.store.mutate("p2p_message_updated", (snap, helpers) => {
            const liveFriend = snap.friends.find(
              (f) =>
                normalizeRawNodeId(f.irohNodeId) === fromRawId &&
                !f.removedByPeer &&
                f.status !== "pending_in" &&
                f.status !== "pending_out",
            );
            if (!liveFriend || !isThreadAuthorizedForFriend(snap, targetThreadId, liveFriend)) {
              return null;
            }
            const targetList = snap.messagesByThread[targetThreadId];
            const target = targetList?.find((m) => m.id === msg.id);
            if (!target) return null;

            const targetExt = target as Message & { streaming?: boolean; toolCalls?: unknown[] };
            const isLocalOwnedBot = isLocalOwnedBotMessage(snap, target);
            const isLocalOwnedMsg =
              isLocalOwnedBot ||
              (target.role === "user" &&
                target.isRemoteFriend !== true &&
                (!target.senderUserId || target.senderUserId === "me" || target.senderUserId === snap.me.id));
            const incomingTextTrim = (msg.text || "").trim();
            const targetTextTrim = (target.text || "").trim();
            if (!isLocalOwnedMsg && incomingTextTrim.length > targetTextTrim.length) {
              target.text = msg.text;
            }
            if (!isLocalOwnedBot) {
              if (incomingIsRemoteBot) {
                target.isRemoteFriend = false;
                targetExt.streaming = false;
              } else if (incomingExt.streaming !== undefined) {
                targetExt.streaming = incomingExt.streaming;
              } else if (targetExt.streaming === true) {
                targetExt.streaming = false;
              }
            }
            if (hydratedAttachments && hydratedAttachments.length > (target.attachments?.length ?? 0)) {
              target.attachments = hydratedAttachments;
            }
            if (!isLocalOwnedBot && Array.isArray(incomingToolCalls) && incomingToolCalls.length >= (targetExt.toolCalls?.length ?? 0)) {
              targetExt.toolCalls = incomingToolCalls;
            }
            if (Array.isArray(msg.docRefs) && msg.docRefs.length > 0) {
              const mergedById = new Map<string, NonNullable<Message["docRefs"]>[number]>();
              for (const r of target.docRefs ?? []) mergedById.set(r.docId, { ...r });
              for (const r of msg.docRefs) {
                const prev = mergedById.get(r.docId);
                mergedById.set(r.docId, {
                  ...r,
                  action: prev && (prev.action === "created" || prev.action === "imported") ? prev.action : r.action,
                });
              }
              target.docRefs = Array.from(mergedById.values()).slice(0, 20);
            }
            if (msg.actionCard) target.actionCard = mergeIncomingActionCard(target.actionCard, msg.actionCard);
            if (!isLocalOwnedBot) {
              if (msg.liveTaskCard) {
                target.liveTaskCard = mergeLiveTaskCardPayloads(target.liveTaskCard, msg.liveTaskCard);
                target.kind = "task_card";
              } else if (msg.kind === "task_card") {
                target.kind = "task_card";
              }
            }
            if (msg.blindResult !== undefined) target.blindResult = msg.blindResult;
            if (Array.isArray(msg.reactions)) {
              target.reactions = msg.reactions
                .filter(
                  (r) =>
                    r &&
                    typeof r.emoji === "string" &&
                    r.emoji.trim().length > 0 &&
                    Array.from(r.emoji.trim()).length <= 16 &&
                    typeof r.userId === "string" &&
                    r.userId.trim().length > 0,
                )
                .map((r) => ({
                  emoji: r.emoji.trim(),
                  userId: r.userId.trim(),
                  userName: typeof r.userName === "string" && r.userName.trim() ? r.userName.trim() : r.userId.trim(),
                  avatar: r.avatar ?? null,
                  createdAt: typeof r.createdAt === "number" && Number.isFinite(r.createdAt) ? r.createdAt : Date.now(),
                }));
            }

            const resolvedThread = snap.threads.find((t) => t.id === targetThreadId);
            if (resolvedThread && targetList && targetList[targetList.length - 1]?.id === target.id) {
              resolvedThread.lastMessagePreview =
                target.text?.trim()
                  ? target.text.slice(0, 120)
                  : target.attachments?.length
                    ? `[附件] ${target.attachments[0]!.name}`
                    : resolvedThread.lastMessagePreview;
              resolvedThread.lastMessageAt = Math.max(resolvedThread.lastMessageAt, target.createdAt);
            }

            helpers.emitMessage(target);
            if (!isLocalOwnedBot && target.role === "bot" && !target.isRemoteFriend && !target.id.startsWith("msg_wfcard_")) {
              const cardPhase = target.liveTaskCard?.phase as string | undefined;
              const nextState: "running" | "done" | "failed" | null = cardPhase
                ? cardPhase === "completed"
                  ? "done"
                  : cardPhase === "cancelled" || cardPhase === "failed"
                    ? "failed"
                    : "running"
                : (target.text || "").trim()
                  ? "done"
                  : null;
              if (nextState) {
                syncRemoteBotActivityToLeadWorkflowCards(snap, helpers, targetThreadId, {
                  botId: target.senderBotId,
                  botName: target.senderName,
                  state: nextState,
                  activityText: target.text,
                });
              }
            }
            return structuredClone(target);
          });

          if (updatedMsg) {
            this.receivedCount += 1;
            cursor.receivedCount += 1;
            cursor.lastError = null;
            this.persistCursors();
            if (updatedMsg.attachments?.length) {
              this.enqueueMissingAttachmentsForMessage(fromNodeId, targetThreadId, updatedMsg);
            }
            return { ok: true, deduplicated: false, threadId: targetThreadId, message: updatedMsg };
          }
        }
      }

      this.deduplicatedCount += 1;

      // Merge state updates for existing messages ONLY on verified authorized threads
      // (including liveTaskCard, actionCard, blindResult, and missing attachments)
      if (existingAuthorizedThreadId && existingAuthorizedMsg) {
        if (existingAuthorizedMsg.attachments?.length) {
          this.enqueueMissingAttachmentsForMessage(fromNodeId, existingAuthorizedThreadId, existingAuthorizedMsg);
        }
        const incomingToolCalls = (msg as Message & { toolCalls?: unknown[] }).toolCalls;
        const existingToolCalls = (existingAuthorizedMsg as Message & { toolCalls?: unknown[] }).toolCalls;
        const incomingToolCallsChanged =
          Array.isArray(incomingToolCalls) &&
          JSON.stringify(incomingToolCalls) !== JSON.stringify(existingToolCalls ?? []);
        const incomingReactionsChanged =
          Array.isArray(msg.reactions) &&
          JSON.stringify(msg.reactions) !== JSON.stringify(existingAuthorizedMsg.reactions ?? []);
        const incomingDocRefsChanged =
          Array.isArray(msg.docRefs) &&
          JSON.stringify(msg.docRefs) !== JSON.stringify(existingAuthorizedMsg.docRefs ?? []);
        const existingIsLocalOwnedBot = isLocalOwnedBotMessage(currentSnap, existingAuthorizedMsg);
        const incomingCardChanged =
          (!existingIsLocalOwnedBot &&
            ((msg.liveTaskCard && JSON.stringify(msg.liveTaskCard) !== JSON.stringify(existingAuthorizedMsg.liveTaskCard)) ||
              (Boolean(msg.text?.trim()) && msg.text !== existingAuthorizedMsg.text) ||
              incomingToolCallsChanged)) ||
          (msg.actionCard &&
            JSON.stringify(stripApproverOnlyActionCardFields(msg.actionCard)) !==
              JSON.stringify(stripApproverOnlyActionCardFields(existingAuthorizedMsg.actionCard))) ||
          (msg.blindResult !== undefined &&
            JSON.stringify(msg.blindResult) !== JSON.stringify(existingAuthorizedMsg.blindResult)) ||
          incomingDocRefsChanged ||
          incomingReactionsChanged;
        if (incomingCardChanged) {
          this.store.mutate("p2p_sync_message_update", (snap, helpers) => {
            const liveFriend = snap.friends.find(
              (f) =>
                normalizeRawNodeId(f.irohNodeId) === fromRawId &&
                !f.removedByPeer &&
                f.status !== "pending_in" &&
                f.status !== "pending_out",
            );
            if (!liveFriend || !isThreadAuthorizedForFriend(snap, existingAuthorizedThreadId!, liveFriend)) {
              return;
            }
            const targetList = snap.messagesByThread[existingAuthorizedThreadId!];
            const target = targetList?.find((m) => m.id === msg.id);
            if (!target) return;
            const isLocalOwnedBot = isLocalOwnedBotMessage(snap, target);
            if (!isLocalOwnedBot) {
              if (msg.liveTaskCard) {
                target.liveTaskCard = mergeLiveTaskCardPayloads(target.liveTaskCard, msg.liveTaskCard);
                target.kind = "task_card";
              } else if (msg.kind === "task_card") {
                target.kind = "task_card";
              }
            }
            if (msg.actionCard) target.actionCard = mergeIncomingActionCard(target.actionCard, msg.actionCard);
            if (msg.blindResult !== undefined) target.blindResult = msg.blindResult;
            if (!isLocalOwnedBot && Array.isArray(incomingToolCalls)) {
              (target as Message & { toolCalls?: unknown[] }).toolCalls = incomingToolCalls;
            }
            if (Array.isArray(msg.docRefs) && msg.docRefs.length > 0) {
              const mergedById = new Map<string, NonNullable<Message["docRefs"]>[number]>();
              for (const r of target.docRefs ?? []) mergedById.set(r.docId, { ...r });
              for (const r of msg.docRefs) {
                const prev = mergedById.get(r.docId);
                mergedById.set(r.docId, {
                  ...r,
                  action: prev && (prev.action === "created" || prev.action === "imported") ? prev.action : r.action,
                });
              }
              target.docRefs = Array.from(mergedById.values()).slice(0, 20);
            }
            let textUpdated = false;
            const isLocalOwnedMsg =
              isLocalOwnedBot ||
              (target.role === "user" &&
                target.isRemoteFriend !== true &&
                (!target.senderUserId || target.senderUserId === "me" || target.senderUserId === snap.me.id));
            const incomingTextTrim = (msg.text || "").trim();
            const targetTextTrim = (target.text || "").trim();
            if (!isLocalOwnedMsg && incomingTextTrim.length > targetTextTrim.length) {
              target.text = msg.text;
              textUpdated = true;
            }
            if (textUpdated && targetList && targetList[targetList.length - 1]?.id === target.id) {
              const resolvedThread = snap.threads.find((t) => t.id === existingAuthorizedThreadId);
              if (resolvedThread) {
                resolvedThread.lastMessagePreview = target.text.slice(0, 120);
                resolvedThread.lastMessageAt = Math.max(resolvedThread.lastMessageAt, target.createdAt);
              }
            }
            if (Array.isArray(msg.reactions)) {
              target.reactions = msg.reactions
                .filter(
                  (r) =>
                    r &&
                    typeof r.emoji === "string" &&
                    r.emoji.trim().length > 0 &&
                    Array.from(r.emoji.trim()).length <= 16 &&
                    typeof r.userId === "string" &&
                    r.userId.trim().length > 0,
                )
                .map((r) => ({
                  emoji: r.emoji.trim(),
                  userId: r.userId.trim(),
                  userName: typeof r.userName === "string" && r.userName.trim() ? r.userName.trim() : r.userId.trim(),
                  avatar: r.avatar ?? null,
                  createdAt: typeof r.createdAt === "number" && Number.isFinite(r.createdAt) ? r.createdAt : Date.now(),
                }));
            }
            helpers.emitMessage(target);
          });
        }
      }
      return { ok: true, deduplicated: true, threadId: targetCheck.threadId, message: msg };
    }

    const removedLiveIds: string[] = [];
    const result = this.store.mutate("p2p_sync_envelope", (snap, helpers) => {
      const friend = snap.friends.find(
        (f) =>
          normalizeRawNodeId(f.irohNodeId) === fromRawId &&
          !f.removedByPeer &&
          f.status !== "pending_in" &&
          f.status !== "pending_out",
      );
      if (!friend) {
        return { ok: false, deduplicated: false, error: "Rejected envelope from unknown or removed peer" };
      }

      const resolvedTarget = resolveAuthorizedTargetThreadId(snap, friend);
      if (!resolvedTarget.ok) {
        return { ok: false, deduplicated: false, error: "Rejected non-shared thread envelope" };
      }

      let targetThreadId: string | undefined;
      if (resolvedTarget.isDm) {
        const now = Date.now();
        friend.status = "online";
        friend.lastSeenAt = now;
        if (parsedFrom.relayUrl || parsedFrom.directAddrs.length > 0) {
          friend.irohNodeId = mergeRelayIntoNodeId(
            friend.irohNodeId || `iroh://${fromRawId}`,
            parsedFrom.relayUrl,
            parsedFrom.directAddrs,
          );
        }

        let dmThread = snap.threads.find((t) => t.id === friend.dmThreadId);
        if (!dmThread) {
          dmThread = {
            id: friend.dmThreadId,
            kind: "friend_dm",
            targetId: friend.id,
            title: friend.name,
            subtitle: friend.note,
            pinned: false,
            hidden: false,
            unreadCount: 0,
            lastMessagePreview: "",
            lastMessageAt: now,
          };
          snap.threads.push(dmThread);
        }
        targetThreadId = dmThread.id;
      } else {
        targetThreadId = resolvedTarget.threadId;
      }

      const resolvedThread = targetThreadId ? snap.threads.find((t) => t.id === targetThreadId) : undefined;
      if (!resolvedThread || !isThreadAuthorizedForFriend(snap, resolvedThread.id, friend)) {
        return { ok: false, deduplicated: false, error: "Rejected non-shared thread envelope" };
      }

      if (envelope.botProfile) {
        const sanitizedBotProfile =
          typeof envelope.botProfile.avatarUrl === "string"
            ? {
                ...envelope.botProfile,
                avatarUrl: externalizeInlineAvatar(this.store.dataDir, envelope.botProfile.avatarUrl),
              }
            : envelope.botProfile;
        this.mergeRemoteBotProfileIntoSnapshot(
          snap,
          sanitizedBotProfile,
          fromRawId || fromNodeId,
          envelope.fromName || friend?.name,
        );
      }

      const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
      const rawMsgSenderNodeId = (msg as Message & { senderNodeId?: string }).senderNodeId;
      const rawEnvSenderNodeId = envelope.senderNodeId;
      const msgSenderRawId = typeof rawMsgSenderNodeId === "string" && rawMsgSenderNodeId.trim()
        ? normalizeRawNodeId(rawMsgSenderNodeId)
        : "";
      const envSenderRawId = typeof rawEnvSenderNodeId === "string" && rawEnvSenderNodeId.trim()
        ? normalizeRawNodeId(rawEnvSenderNodeId)
        : "";
      const isOriginatedByMe = Boolean(
        myRawId &&
          ((msgSenderRawId && msgSenderRawId === myRawId) ||
            (envSenderRawId && envSenderRawId === myRawId) ||
            fromRawId === myRawId),
      );
      const isFromRemotePeer = !isOriginatedByMe && (!myRawId || !fromRawId || fromRawId !== myRawId);
      const isRemoteHuman = !isOriginatedByMe && msg.role === "user" && isFromRemotePeer && msg.senderUserId !== snap.me.id;
      const normalizedRole: Message["role"] = isOriginatedByMe
        ? msg.senderBotId
          ? "bot"
          : "user"
        : isRemoteHuman
          ? "bot"
          : msg.role;

      const hydratedAttachments = this.hydrateIncomingAttachments(msg.attachments);
      const externalizedMsgSenderAvatar = externalizeInlineAvatar(this.store.dataDir, msg.senderAvatarUrl);
      const rawExtraAvatar = (msg as Message & { avatarUrl?: string | null }).avatarUrl;
      const externalizedExtraAvatar =
        typeof rawExtraAvatar === "string" ? externalizeInlineAvatar(this.store.dataDir, rawExtraAvatar) : undefined;
      const normalized: Message = {
        ...msg,
        ...(msg.liveTaskCard ? { kind: "task_card" as const } : {}),
        ...(externalizedMsgSenderAvatar !== undefined ? { senderAvatarUrl: externalizedMsgSenderAvatar } : {}),
        ...(externalizedExtraAvatar !== undefined ? ({ avatarUrl: externalizedExtraAvatar } as Record<string, unknown>) : {}),
        ...(hydratedAttachments ? { attachments: hydratedAttachments } : {}),
        // A peer's capsule stamp is never trusted: readable only on behalf of the transport-verified HUMAN sender
        // (Track 7); the forged reader list and head version are dropped (Track 1).
        ...(msg.contextCapsule
          ? { contextCapsule: stampPeerCapsule(msg.contextCapsule, isRemoteHuman ? (friend?.id ?? fromRawId) : "") }
          : {}),
        threadId: resolvedThread.id,
        role: normalizedRole,
        senderUserId:
          isOriginatedByMe && !msg.senderBotId
            ? snap.me.id
            : normalizedRole !== "user" && !msg.senderBotId
              ? (friend?.id ?? msg.senderUserId ?? fromNodeId)
              : msg.senderUserId,
        senderName:
          isOriginatedByMe && !msg.senderBotId
            ? (msg.senderName || snap.me.name)
            : (msg.senderName || envelope.fromName || friend?.name || "P2P Peer"),
        ...(isOriginatedByMe
          ? {
              isRemoteFriend: false,
              senderFriendId: undefined,
            }
          : isRemoteHuman
            ? {
                isRemoteFriend: true,
                senderFriendId: friend?.id ?? fromRawId,
                senderAvatarUrl:
                  externalizeInlineAvatar(this.store.dataDir, friend?.avatarUrl ?? externalizedMsgSenderAvatar ?? null),
                senderBotId: undefined,
              }
            : normalizedRole === "bot"
              ? {
                  isRemoteFriend: false,
                }
              : {}),
        createdAt: typeof msg.createdAt === "number" && msg.createdAt > 0 ? msg.createdAt : Date.now(),
      };

      const normalizedStreaming = (normalized as Message & { streaming?: boolean }).streaming === true;
      const incomingStreaming = (msg as Message & { streaming?: boolean }).streaming === true;
      if (
        normalized.role === "bot" &&
        !normalizedStreaming &&
        !incomingStreaming &&
        !(normalized.text || "").trim() &&
        !normalized.actionCard &&
        !(normalized.attachments && normalized.attachments.length > 0) &&
        !normalized.liveTaskCard
      ) {
        return { ok: true, deduplicated: true, threadId: resolvedThread.id };
      }

      const threadMsgs = (snap.messagesByThread[resolvedThread.id] ??= []);
      if (threadMsgs.some((m) => m.id === normalized.id)) {
        return { ok: true, deduplicated: true, threadId: resolvedThread.id, message: normalized };
      }

      // Deduplicate task_card messages by liveTaskCard.taskLineId: update in place instead of appending a duplicate bubble
      const incomingTaskLineId = normalized.liveTaskCard?.taskLineId?.trim();
      if (incomingTaskLineId) {
        const existingByTaskLine = threadMsgs.find(
          (m) => m.liveTaskCard?.taskLineId?.trim() === incomingTaskLineId,
        );
        if (existingByTaskLine) {
          const mergedCard = mergeLiveTaskCardPayloads(
            existingByTaskLine.liveTaskCard,
            normalized.liveTaskCard!,
          );
          existingByTaskLine.liveTaskCard = mergedCard;
          existingByTaskLine.kind = "task_card";
          const incomingTextTrim = (normalized.text || "").trim();
          const existingTextTrim = (existingByTaskLine.text || "").trim();
          const existingIsTitle =
            existingTextTrim === (existingByTaskLine.liveTaskCard?.title ?? "").trim();
          if (
            incomingTextTrim &&
            (!existingTextTrim || existingIsTitle || incomingTextTrim.length > existingTextTrim.length)
          ) {
            existingByTaskLine.text = normalized.text;
          }
          if (normalized.attachments && normalized.attachments.length > (existingByTaskLine.attachments?.length ?? 0)) {
            existingByTaskLine.attachments = normalized.attachments;
          }
          if (normalized.blindResult !== undefined) {
            existingByTaskLine.blindResult = normalized.blindResult;
          }
          const incomingTools = (normalized as Message & { toolCalls?: unknown[] }).toolCalls;
          const existingTools = (existingByTaskLine as Message & { toolCalls?: unknown[] }).toolCalls;
          if (Array.isArray(incomingTools) && incomingTools.length >= (existingTools?.length ?? 0)) {
            (existingByTaskLine as Message & { toolCalls?: unknown[] }).toolCalls = incomingTools;
          }
          const taskCardPreview = formatTaskCardPreview(existingByTaskLine);
          if (threadMsgs[threadMsgs.length - 1]?.id === existingByTaskLine.id) {
            resolvedThread.lastMessagePreview =
              taskCardPreview ||
              existingByTaskLine.text ||
              resolvedThread.lastMessagePreview;
            resolvedThread.lastMessageAt = Math.max(
              resolvedThread.lastMessageAt,
              existingByTaskLine.createdAt,
            );
          }
          helpers.emitMessage(existingByTaskLine);
          if (
            existingByTaskLine.role === "bot" &&
            !existingByTaskLine.isRemoteFriend &&
            !existingByTaskLine.id.startsWith("msg_wfcard_")
          ) {
            const cardPhase = existingByTaskLine.liveTaskCard?.phase as string | undefined;
            const nextState: "running" | "done" | "failed" =
              cardPhase === "completed"
                ? "done"
                : cardPhase === "cancelled" || cardPhase === "failed"
                  ? "failed"
                  : "running";
            syncRemoteBotActivityToLeadWorkflowCards(snap, helpers, resolvedThread.id, {
              botId: existingByTaskLine.senderBotId,
              botName: existingByTaskLine.senderName,
              state: nextState,
              activityText: existingByTaskLine.text,
            });
          }
          return { ok: true, deduplicated: false, threadId: resolvedThread.id, message: existingByTaskLine };
        }
      }

      // Remove matching synthetic p2p_live_* streaming placeholder(s) for the same bot before inserting final reply
      if (normalized.role === "bot" && !normalized.isRemoteFriend && !normalized.id.startsWith("p2p_live_")) {
        const normBotId = normalized.senderBotId?.trim() || "";
        const normBotName = (normalized.senderName || "").trim().toLowerCase();
        for (let i = threadMsgs.length - 1; i >= 0; i -= 1) {
          const candidate = threadMsgs[i]!;
          if (!candidate.id.startsWith("p2p_live_")) continue;
          if (candidate.role !== "bot" || candidate.isRemoteFriend === true) continue;
          const candBotId = candidate.senderBotId?.trim() || "";
          const sameBot =
            normBotId && candBotId
              ? candBotId === normBotId ||
                candBotId.endsWith(`:${normBotId}`) ||
                normBotId.endsWith(`:${candBotId}`)
              : Boolean(normBotName && (candidate.senderName || "").trim().toLowerCase() === normBotName);
          if (sameBot) {
            removedLiveIds.push(candidate.id);
            threadMsgs.splice(i, 1);
          }
        }
      }

      threadMsgs.push(normalized);
      threadMsgs.sort((a, b) => a.createdAt - b.createdAt);

      const isHiddenDispatchMsg = (normalized as Message & { hiddenDispatch?: boolean }).hiddenDispatch === true;
      resolvedThread.hidden = false;
      if (!isOriginatedByMe && !isHiddenDispatchMsg) {
        resolvedThread.unreadCount += 1;
      }
      if (!isHiddenDispatchMsg) {
        const taskCardPreview = formatTaskCardPreview(normalized);
        resolvedThread.lastMessagePreview =
          taskCardPreview ||
          normalized.text ||
          (normalized.attachments?.length ? `[附件] ${normalized.attachments[0]!.name}` : resolvedThread.lastMessagePreview);
        resolvedThread.lastMessageAt = Math.max(resolvedThread.lastMessageAt, normalized.createdAt);
      }

      if (friend && !friend.removedByPeer && friend.status !== "pending_in" && friend.status !== "pending_out") {
        friend.status = "online";
        friend.lastSeenAt = Date.now();
        this.markPeerOnline(fromNodeId, { skipStoreMutation: true });
      }

      helpers.emitMessage(normalized);
      if (
        !isHiddenDispatchMsg &&
        normalized.role === "bot" &&
        !normalized.isRemoteFriend &&
        !normalized.id.startsWith("msg_wfcard_")
      ) {
        const cardPhase = normalized.liveTaskCard?.phase as string | undefined;
        const nextState: "running" | "done" | "failed" | null = cardPhase
          ? cardPhase === "completed"
            ? "done"
            : cardPhase === "cancelled" || cardPhase === "failed"
              ? "failed"
              : "running"
          : (normalized as Message & { streaming?: boolean }).streaming === true
            ? "running"
            : (normalized.text || "").trim()
              ? "done"
              : null;
        if (nextState) {
          syncRemoteBotActivityToLeadWorkflowCards(snap, helpers, resolvedThread.id, {
            botId: normalized.senderBotId,
            botName: normalized.senderName,
            state: nextState,
            activityText: normalized.text,
          });
        }
      }
      return { ok: true, deduplicated: false, threadId: resolvedThread.id, message: normalized };
    });

    if (!result.ok) {
      return result;
    }

    if (result.threadId && removedLiveIds.length > 0) {
      const deleteAt = Date.now();
      for (const removedId of removedLiveIds) {
        this.store.broadcast({
          type: "message_deleted",
          threadId: result.threadId,
          messageId: removedId,
          at: deleteAt,
        });
      }
    }

    this.seenMessageIds.add(msg.id);
    if (result.deduplicated) {
      this.deduplicatedCount += 1;
    } else {
      this.receivedCount += 1;
      cursor.receivedCount += 1;
      cursor.lastSyncAt = Math.max(cursor.lastSyncAt, result.message?.createdAt ?? Date.now());
      cursor.lastError = null;
      this.persistCursors();
      if (result.threadId && result.message) {
        this.enqueueMissingAttachmentsForMessage(fromNodeId, result.threadId, result.message);
        const incomingThreadId = result.threadId;
        const incomingMessage = result.message;
        const incomingPeerRunContext = envelope.peerRunContext ?? null;
        const isHiddenWorkflowDispatch =
          (incomingMessage as Message & { hiddenDispatch?: boolean }).hiddenDispatch === true;
        if (!incomingMessage.isNotifier) {
          const dispatchMsg: Message = isHiddenWorkflowDispatch
            ? {
                ...incomingMessage,
                senderBotId: undefined,
                isRemoteFriend: true,
                senderFriendId: incomingMessage.senderFriendId || fromRawId,
              }
            : incomingMessage;
          void Promise.resolve()
            .then(() => {
              dispatchIncomingPeerMessageToLocalBots(
                this.store,
                incomingThreadId,
                dispatchMsg,
                undefined,
                incomingPeerRunContext,
              );
            })
            .catch(() => {});
        }
      }
      const snapForPush = this.store.getSnapshot();
      const myName = snapForPush.me.name;
      const pushThread = snapForPush.threads.find((t) => t.id === result.threadId);
      const isStaleMessage =
        !result.message?.createdAt || Date.now() - (result.message.createdAt || 0) > 3 * 60 * 1000;
      const isHiddenDispatchPushSkip =
        (result.message as (Message & { hiddenDispatch?: boolean }) | undefined)?.hiddenDispatch === true;
      if (!isStaleMessage && !isHiddenDispatchPushSkip && result.message) {
        if (result.message.kind === "task_card" || result.message.liveTaskCard) {
          const senderBot = result.message.senderBotId
            ? snapForPush.bots.find((b) => b.id === result.message!.senderBotId)
            : null;
          const cardPush = formatTaskCardPushNotification(result.message, {
            isGroup: pushThread?.kind === "group",
            threadTitle: pushThread?.title,
            bot: senderBot,
            localNodeId: snapForPush.me?.irohNodeId,
          });
          if (
            cardPush &&
            !shouldSkipMutedGroupNotification(snapForPush, result.threadId, result.message.text, cardPush.kind)
          ) {
            void notifyPairedMobiles(
              {
                kind: cardPush.kind,
                threadId: result.threadId,
                messageId: result.message.id,
                title: cardPush.title,
                body: cardPush.body,
                bot: senderBot,
                localNodeId: snapForPush.me?.irohNodeId,
              },
              { baseDir: this.store.dataDir },
            ).catch(() => {});
          }
        } else {
          const pushKind = classifyMessagePushKind(result.message.text, myName);
          if (!shouldSkipMutedGroupNotification(snapForPush, result.threadId, result.message.text, pushKind)) {
            const rawSender = result.message.senderName?.trim() || pushThread?.title || "3pace";
            const rawText = (result.message.text ?? "").replace(/\s+/g, " ").trim();
            const attFallback =
              result.message.attachments && result.message.attachments.length > 0
                ? `[文件] ${result.message.attachments[0]!.name}`
                : "收到一条新消息";
            const previewBody = (rawText || attFallback).slice(0, 90);
            const pushTitle =
              pushThread?.kind === "group" && pushThread.title
                ? pushThread.title
                : rawSender;
            const pushBody =
              pushThread?.kind === "group" ? `${rawSender}：${previewBody}` : previewBody;
            void notifyPairedMobiles(
              {
                kind: pushKind,
                threadId: result.threadId,
                messageId: result.message.id,
                title: pushTitle,
                body: pushBody,
              },
              { baseDir: this.store.dataDir },
            ).catch(() => {});
          }
        }
      }
    }
    return result;
  }

  private mergeRemoteBotProfileIntoSnapshot(
    snap: ReturnType<ThreePaceStore["getSnapshot"]>,
    profile: P2pBotProfile,
    ownerNodeId?: string | null,
    ownerName?: string,
  ): boolean {
    if (!profile || typeof profile.id !== "string" || !profile.id.trim()) return false;
    const botId = profile.id.trim();
    const resolvedOwnerNodeId =
      normalizeRawNodeId(profile.ownerNodeId ?? ownerNodeId ?? "") ||
      (typeof profile.ownerNodeId === "string" && profile.ownerNodeId.trim() ? profile.ownerNodeId.trim() : "") ||
      (typeof ownerNodeId === "string" && ownerNodeId.trim() ? ownerNodeId.trim() : "");
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const resolvedOwnerName =
      (typeof profile.ownerName === "string" && profile.ownerName.trim() ? profile.ownerName.trim() : "") ||
      (typeof ownerName === "string" && ownerName.trim() ? ownerName.trim() : "P2P 好友");

    const existing = snap.bots.find((b) => b.id === botId);
    if (existing) {
      // Strictly protect locally-owned bots from having their profile or avatar
      // (avatarShape, avatarColor, avatarUrl, avatarCrop, mascotExpression) overwritten
      // by a peer's stale cached botProfile during P2P sync/reconcile.
      if (existing.isRemoteFriendBot !== true || existing.ownerId === snap.me.id) {
        return false;
      }
      let changed = false;
      if (typeof profile.name === "string" && profile.name.trim() && existing.name !== profile.name.trim()) {
        existing.name = profile.name.trim();
        changed = true;
      }
      if (typeof profile.title === "string" && existing.title !== profile.title) {
        existing.title = profile.title;
        changed = true;
      }
      if (existing.localModelOverride !== true) {
        if (profile.engine && existing.engine !== profile.engine) {
          existing.engine = profile.engine;
          changed = true;
        }
        if (typeof profile.model === "string" && profile.model.trim() && existing.model !== profile.model.trim()) {
          existing.model = profile.model.trim();
          changed = true;
        }
      }
      if (resolvedOwnerNodeId && existing.ownerNodeId !== resolvedOwnerNodeId) {
        existing.ownerNodeId = resolvedOwnerNodeId;
        existing.ownerId = resolvedOwnerNodeId;
        changed = true;
      }
      if (resolvedOwnerName && existing.ownerName !== resolvedOwnerName) {
        existing.ownerName = resolvedOwnerName;
        changed = true;
      }
      if (Array.isArray(profile.ownerAvailableModels) && profile.ownerAvailableModels.length > 0) {
        existing.ownerAvailableModels = profile.ownerAvailableModels;
        changed = true;
      }
      if (typeof profile.ownerDeviceName === "string" && existing.ownerDeviceName !== profile.ownerDeviceName) {
        existing.ownerDeviceName = profile.ownerDeviceName;
        changed = true;
      }
      const incomingShape =
        typeof profile.avatarShape === "string" && profile.avatarShape.trim() ? profile.avatarShape.trim() : null;
      const incomingColor =
        typeof profile.avatarColor === "string" && profile.avatarColor.trim() ? profile.avatarColor.trim() : null;
      if (incomingShape && existing.avatarShape !== incomingShape) {
        existing.avatarShape = incomingShape;
        changed = true;
      }
      if (incomingColor && existing.avatarColor !== incomingColor) {
        existing.avatarColor = incomingColor;
        changed = true;
      }
      if (profile.avatarUrl !== undefined && existing.avatarUrl !== profile.avatarUrl) {
        existing.avatarUrl = profile.avatarUrl;
        changed = true;
      }
      if (profile.mascotExpression !== undefined && existing.mascotExpression !== profile.mascotExpression) {
        existing.mascotExpression = profile.mascotExpression;
        changed = true;
      }
      return changed;
    }

    // Never recreate our own local bot as a remote friend bot on loopback
    if (myRawId && resolvedOwnerNodeId && resolvedOwnerNodeId === myRawId) {
      return false;
    }

    const now = Date.now();
    const effectiveOwnerId = resolvedOwnerNodeId || profile.ownerId || "remote_peer";
    const initialShape =
      typeof profile.avatarShape === "string" && profile.avatarShape.trim() ? profile.avatarShape.trim() : "squircle";
    const initialColor =
      typeof profile.avatarColor === "string" && profile.avatarColor.trim() ? profile.avatarColor.trim() : "teal";
    const remoteBot: Bot = {
      id: botId,
      name: typeof profile.name === "string" && profile.name.trim() ? profile.name.trim() : "好友机器人",
      title: typeof profile.title === "string" && profile.title.trim() ? profile.title.trim() : "好友协作机器人",
      ownerId: effectiveOwnerId,
      ownerName: resolvedOwnerName,
      ownerDeviceName:
        typeof profile.ownerDeviceName === "string" && profile.ownerDeviceName.trim()
          ? profile.ownerDeviceName.trim()
          : `${resolvedOwnerName} 的设备`,
      isRemoteFriendBot: true,
      ownerNodeId: resolvedOwnerNodeId || null,
      ...(Array.isArray(profile.ownerAvailableModels) && profile.ownerAvailableModels.length > 0
        ? { ownerAvailableModels: profile.ownerAvailableModels }
        : {}),
      avatarShape: initialShape,
      avatarColor: initialColor,
      avatarCrop: "mascot",
      avatarUrl: profile.avatarUrl ?? null,
      mascotExpression: profile.mascotExpression ?? "idle",
      engine: profile.engine ?? "codex",
      model: typeof profile.model === "string" && profile.model.trim() ? profile.model.trim() : "remote",
      memoryGeneral: "",
      memoryOwnerPrivate: "",
      systemPrompt: "",
      callPolicy: {
        allowedCallers: [],
        allowChatAndRead: true,
        allowDocAndSheetWrite: false,
        allowShellExecution: false,
        allowMiniAppWrite: false,
        allowBrowserControl: false,
        exposeOwnerPrivateMemoryInGroups: false,
      },
      skillIds: [],
      busy: false,
      currentActivity: null,
      dmThreadId: `thr_${botId}`,
      createdAt: now,
    };
    snap.bots.push(remoteBot);
    return true;
  }

  public exportMissedSince(
    sinceTs: number,
    opts?: { fromNodeId?: string; threadIds?: string[]; limit?: number },
  ): PullExportPayload {
    const snap = this.store.getSnapshot();
    const myNodeId = snap.me.irohNodeId || "iroh://local";
    const emptyPayload = (): PullExportPayload => ({
      ok: true,
      fromNodeId: myNodeId,
      serverTime: Date.now(),
      messages: [],
      botProfiles: [],
    });

    const rawFromNodeId = typeof opts?.fromNodeId === "string" ? opts.fromNodeId.trim() : "";
    if (!rawFromNodeId) {
      // Unauthenticated pull without node identity: never export bot_dm, friend_dm, or group messages
      return emptyPayload();
    }

    const fromRawId = normalizeRawNodeId(rawFromNodeId);
    const friend = fromRawId
      ? snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === fromRawId)
      : snap.friends.find((f) => f.irohNodeId === rawFromNodeId);

    if (!friend || friend.removedByPeer || friend.status === "pending_in" || friend.status === "pending_out") {
      return emptyPayload();
    }

    this.markPeerOnline(rawFromNodeId);

    const permittedThreadIds = new Set<string>();
    if (friend.dmThreadId) {
      const dmThread = snap.threads.find((t) => t.id === friend.dmThreadId);
      if (!dmThread || dmThread.kind === "friend_dm") {
        permittedThreadIds.add(friend.dmThreadId);
      }
    }

    const sharedGroups = snap.groups.filter((g) => g.memberFriendIds.includes(friend.id));
    const permittedBotIds = new Set<string>();
    for (const grp of sharedGroups) {
      if (grp.threadId) {
        const grpThread = snap.threads.find((t) => t.id === grp.threadId);
        if (!grpThread || grpThread.kind === "group") {
          permittedThreadIds.add(grp.threadId);
        }
      }
      for (const botId of grp.memberBotIds) {
        permittedBotIds.add(botId);
      }
    }

    const requestedThreads = opts?.threadIds && opts.threadIds.length > 0 ? new Set(opts.threadIds) : null;
    const limit = Math.max(1, Math.min(500, opts?.limit ?? 200));

    const collected: Array<{ threadId: string; groupId: string | null; msg: Message }> = [];
    for (const [threadId, msgs] of Object.entries(snap.messagesByThread)) {
      if (!permittedThreadIds.has(threadId)) continue;
      if (requestedThreads && !requestedThreads.has(threadId)) continue;
      const thread = snap.threads.find((t) => t.id === threadId);
      if (thread?.kind === "bot_dm") continue;
      const group = sharedGroups.find((g) => g.threadId === threadId);
      for (const msg of msgs) {
        if (msg.createdAt > sinceTs) {
          if (
            msg.role === "bot" &&
            !(msg.text || "").trim() &&
            !msg.attachments?.length &&
            !msg.actionCard &&
            !msg.liveTaskCard &&
            !msg.blindResult
          ) {
            continue;
          }
          collected.push({ threadId, groupId: group?.id ?? null, msg });
        }
      }
    }

    collected.sort((a, b) => a.msg.createdAt - b.msg.createdAt);
    const sliced = collected.slice(0, limit);
    const envelopes = sliced.map((item) => this.buildSignedEnvelope(item.threadId, item.msg, item.groupId));
    const botProfiles = snap.bots
      .filter((b) => permittedBotIds.has(b.id))
      .map((b) => toBotProfile(b, myNodeId, snap.me.name, collectOwnerAvailableModels(this.store)));

    return {
      ok: true,
      fromNodeId: myNodeId,
      serverTime: Date.now(),
      messages: envelopes,
      botProfiles,
    };
  }

  public async pullMissedMessages(
    peerNodeId: string,
    sinceTs?: number,
    opts?: { peerUrl?: string | null; threadIds?: string[]; timeoutMs?: number },
  ): Promise<PullResult> {
    const cursor = this.ensureCursor(peerNodeId, opts?.peerUrl);
    const effectiveSince = typeof sinceTs === "number" && Number.isFinite(sinceTs) ? sinceTs : cursor.lastSyncAt;
    const snap = this.store.getSnapshot();

    const res = await this.sendPeerRequest(
      peerNodeId,
      "/api/p2p/sync/pull",
      {
        mode: "serve",
        fromNodeId: snap.me.irohNodeId,
        sinceTs: effectiveSince,
        threadIds: opts?.threadIds,
      },
      { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs },
    );

    const now = Date.now();
    cursor.lastPullAt = now;
    this.lastPullAt = now;

    if (!res.ok || !res.data) {
      cursor.lastError = res.error ?? "Pull-sync failed";
      this.recordPeerProbeFailure(peerNodeId, { error: cursor.lastError });
      return {
        ok: false,
        peerNodeId,
        transport: res.transport,
        pulledMessages: 0,
        deduplicated: 0,
        syncedBots: 0,
        lastSyncAt: cursor.lastSyncAt,
        error: cursor.lastError,
      };
    }

    const botProfiles = Array.isArray(res.data.botProfiles) ? (res.data.botProfiles as P2pBotProfile[]) : [];
    let syncedBots = 0;
    if (botProfiles.length > 0) {
      const peerRawForPull = normalizeRawNodeId(peerNodeId) || peerNodeId;
      syncedBots = this.store.mutate("p2p_pull_bot_profiles", (draft) => {
        const pullFriend = draft.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === peerRawForPull);
        let count = 0;
        for (const profile of botProfiles) {
          if (this.mergeRemoteBotProfileIntoSnapshot(draft, profile, peerRawForPull, pullFriend?.name)) count += 1;
        }
        return count;
      });
    }

    const rawMessages = Array.isArray(res.data.messages) ? (res.data.messages as P2pMessageEnvelope[]) : [];
    let pulledMessages = 0;
    let deduplicated = 0;
    let maxCreatedAt = cursor.lastSyncAt;

    for (const env of rawMessages) {
      const handled = this.handleIncomingEnvelope({
        ...env,
        fromNodeId: env.fromNodeId || peerNodeId,
      });
      if (handled.ok) {
        if (handled.deduplicated) deduplicated += 1;
        else pulledMessages += 1;
        if (handled.message?.createdAt) {
          maxCreatedAt = Math.max(maxCreatedAt, handled.message.createdAt);
        }
      }
    }

    cursor.lastSyncAt = maxCreatedAt;
    cursor.lastError = null;
    this.persistCursors();

    return {
      ok: true,
      peerNodeId,
      transport: res.transport,
      pulledMessages,
      deduplicated,
      syncedBots,
      lastSyncAt: cursor.lastSyncAt,
    };
  }

  public handleIncomingReconcile(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): P2pReconcileBundle {
    const snap = this.store.getSnapshotReadOnly();
    const status = this.p2p?.getStatus();
    const myNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";
    const profile = this.getLocalProfilePayload();

    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const rawId = normalizeRawNodeId(rawFromInput);
    const sinceTs = typeof body.sinceTs === "number" ? body.sinceTs : Number(body.sinceTs ?? 0) || 0;

    if (rawId) {
      this.p2p?.registerPeer(`iroh://${rawId}`);
    }

    // 1. Update Peer A's cached profile on Peer B if included
    if (body.profile && typeof body.profile === "object") {
      this.handleIncomingProfileUpdate(
        {
          ...(body.profile as Record<string, unknown>),
          fromNodeId: rawFromInput || remoteNodeId || "",
        },
        remoteNodeId,
      );
    }

    // 2. Flush any queued outbox items targeting Peer A asynchronously
    if (rawId) {
      void this.flushOutbox(rawId).catch(() => {});
    }

    const latestSnap = this.store.getSnapshotReadOnly();
    const friend = rawId
      ? latestSnap.friends.find(
          (f) =>
            normalizeRawNodeId(f.irohNodeId) === rawId &&
            !f.removedByPeer &&
            f.status !== "pending_in" &&
            f.status !== "pending_out",
        )
      : undefined;
    const pendingIncomingFriendRequest = Boolean(
      rawId &&
        (latestSnap.inbox ?? []).some(
          (item) =>
            item.kind === "friend_request" &&
            item.status === "pending" &&
            normalizeRawNodeId(item.fromNodeId) === rawId,
        ),
    );

    if (!friend) {
      return {
        ok: true,
        fromNodeId: myNodeId,
        serverTime: Date.now(),
        profile,
        isFriend: false,
        pendingIncomingFriendRequest,
        groups: [],
        projects: [],
        miniApps: [],
        messages: [],
        botProfiles: [],
      };
    }

    this.markPeerOnline(rawFromInput || remoteNodeId || friend.irohNodeId);

    // ONLY include groups where the requesting peer is explicitly a member (never leak unrelated project groups or nameless groups)
    const sharedGroupsRaw = latestSnap.groups.filter(
      (g) => !g.removedByPeer && g.memberFriendIds.includes(friend.id) && Boolean(g.name && g.name.trim()) && g.name.trim() !== "协作群",
    );
    const groups = sharedGroupsRaw.map((g) => this.buildGroupInvitePayload(latestSnap, g, friend.id));

    const sharedProjectsRaw = latestSnap.projects.filter((p) => p.memberFriendIds.includes(friend.id));
    const projects = sharedProjectsRaw.map((p) => this.buildProjectInvitePayload(latestSnap, p, friend.id));

    const permittedProjectIds = new Set<string>(sharedProjectsRaw.map((p) => p.id));
    for (const g of sharedGroupsRaw) {
      if (g.projectId) permittedProjectIds.add(g.projectId);
    }
    const miniApps = latestSnap.miniApps
      .filter((a) => {
        if (!canPeerReadMiniApp(latestSnap, a, friend)) return false;
        if (sinceTs > 0 && typeof a.updatedAt === "number" && a.updatedAt <= sinceTs) return false;
        return true;
      })
      .map((a) => sanitizeMiniAppForP2p(a, latestSnap, friend));

    const missed = this.exportMissedSince(sinceTs, {
      fromNodeId: rawFromInput || `iroh://${rawId}`,
    });

    // Collect complete botProfiles across all shared groups and shared projects
    const reconcileBotById = new Map<string, P2pBotProfile>();
    for (const bp of missed.botProfiles) {
      reconcileBotById.set(bp.id, bp);
    }
    for (const grpPayload of groups) {
      for (const bp of grpPayload.botProfiles) {
        reconcileBotById.set(bp.id, bp);
      }
    }
    for (const projPayload of projects) {
      for (const bp of projPayload.botProfiles) {
        reconcileBotById.set(bp.id, bp);
      }
    }

    return {
      ok: true,
      fromNodeId: myNodeId,
      serverTime: Date.now(),
      profile,
      isFriend: true,
      pendingIncomingFriendRequest,
      groups,
      projects,
      miniApps,
      messages: missed.messages,
      botProfiles: Array.from(reconcileBotById.values()),
    };
  }

  public async reconcileWithPeer(
    peerNodeId: string,
    opts?: { peerUrl?: string | null; sinceTs?: number; timeoutMs?: number; isStartup?: boolean },
  ): Promise<ReconcileResult> {
    const cursor = this.ensureCursor(peerNodeId, opts?.peerUrl);
    const effectiveSince =
      typeof opts?.sinceTs === "number" && Number.isFinite(opts.sinceTs) ? opts.sinceTs : cursor.lastSyncAt;
    const snap = this.store.getSnapshotReadOnly();
    const status = this.p2p?.getStatus();
    const myNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";
    const localProfile = this.getLocalProfilePayload();

    const res = await this.sendPeerRequest(
      peerNodeId,
      "/api/p2p/sync/reconcile",
      {
        mode: "serve",
        fromNodeId: myNodeId,
        profile: {
          ...localProfile,
          fromNodeId: myNodeId,
          relayUrl: status?.relayUrl ?? null,
          directAddrs: status?.directAddrs ?? [],
        },
        sinceTs: effectiveSince,
      },
      { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs ?? 14_000 },
    );

    const now = Date.now();
    cursor.lastPullAt = now;
    this.lastPullAt = now;

    if (!res.ok || !res.data) {
      cursor.lastError = res.error ?? "Reconcile failed";
      this.recordPeerProbeFailure(peerNodeId, {
        isStartup: opts?.isStartup,
        error: cursor.lastError,
      });
      this.persistCursors();
      return {
        ok: false,
        peerNodeId,
        transport: res.transport,
        profileUpdated: false,
        syncedGroups: 0,
        syncedProjects: 0,
        syncedMiniApps: 0,
        pulledMessages: 0,
        deduplicated: 0,
        syncedBots: 0,
        outboxDelivered: 0,
        lastSyncAt: cursor.lastSyncAt,
        error: cursor.lastError,
      };
    }

    this.markPeerOnline(peerNodeId);

    // 1. Apply remote friend's latest profile
    let profileUpdated = false;
    if (res.data.profile && typeof res.data.profile === "object") {
      const profRes = this.handleIncomingProfileUpdate(
        {
          ...(res.data.profile as Record<string, unknown>),
          fromNodeId: peerNodeId,
        },
        peerNodeId,
      );
      profileUpdated = Boolean(profRes.ok && profRes.updated);
    }

    // 2. Idempotently upsert shared projects (without auto-creating groups or re-notifying existing projects)
    const rawProjects = Array.isArray(res.data.projects) ? (res.data.projects as Array<Record<string, unknown>>) : [];
    let syncedProjects = 0;
    let syncedMiniAppsFromProjects = 0;
    for (const projPayload of rawProjects) {
      const r = this.handleIncomingProjectInvite(projPayload, peerNodeId, { fromReconcile: true });
      if (r.ok) {
        syncedProjects += 1;
        syncedMiniAppsFromProjects += r.syncedMiniAppsCount ?? 0;
      }
    }

    // 3. Idempotently upsert shared groups (without re-notifying existing groups)
    const rawGroups = Array.isArray(res.data.groups) ? (res.data.groups as Array<Record<string, unknown>>) : [];
    let syncedGroups = 0;
    for (const grpPayload of rawGroups) {
      const r = this.handleIncomingGroupInvite(grpPayload, peerNodeId, { fromReconcile: true });
      if (r.ok) syncedGroups += 1;
    }

    // 3b. Idempotently upsert updated MiniApps (LWW by updatedAt) — skip mutate if nothing changed
    const rawMiniApps = Array.isArray(res.data.miniApps) ? (res.data.miniApps as Array<Record<string, unknown>>) : [];
    let syncedMiniApps = syncedMiniAppsFromProjects;
    if (rawMiniApps.length > 0) {
      const roSnapForApps = this.store.getSnapshotReadOnly();
      const hasMiniAppDelta = rawMiniApps.some((rawApp) => {
        if (!rawApp || typeof rawApp !== "object" || typeof rawApp.id !== "string") return false;
        const existing = roSnapForApps.miniApps.find((m) => m.id === rawApp.id);
        if (!existing) return true;
        const incomingUpdatedAt = typeof rawApp.updatedAt === "number" ? rawApp.updatedAt : 0;
        const incomingStateUpdatedAt = typeof rawApp.stateUpdatedAt === "number" ? rawApp.stateUpdatedAt : 0;
        const existingUpdatedAt = existing.updatedAt ?? 0;
        const existingStateUpdatedAt = existing.stateUpdatedAt ?? 0;
        if (incomingUpdatedAt > existingUpdatedAt || incomingStateUpdatedAt > existingStateUpdatedAt) {
          return true;
        }
        if (incomingUpdatedAt === existingUpdatedAt) {
          if (typeof rawApp.name === "string" && rawApp.name !== existing.name) return true;
          if (typeof rawApp.url === "string" && rawApp.url !== (existing.url ?? "")) return true;
          if (typeof rawApp.htmlContent === "string" && rawApp.htmlContent !== (existing.htmlContent ?? "")) return true;
          if (typeof rawApp.description === "string" && rawApp.description !== (existing.description ?? "")) return true;
        }
        return false;
      });
      if (hasMiniAppDelta) {
        const peerRawForApps = normalizeRawNodeId(peerNodeId) || peerNodeId;
        syncedMiniApps += this.store.mutate("p2p_reconcile_miniapps", (draft) => {
          const recFriend = draft.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === peerRawForApps);
          let count = 0;
          const ts = Date.now();
          for (const rawApp of rawMiniApps) {
            const fallbackProj =
              rawApp && typeof rawApp === "object" && typeof rawApp.projectId === "string"
                ? rawApp.projectId
                : null;
            if (upsertIncomingMiniAppIntoSnapshot(draft, rawApp, fallbackProj, ts, recFriend, peerRawForApps)) {
              count += 1;
            }
          }
          return count;
        });
      }
    }

    // 4. Merge botProfiles — skip mutate if all profiles already match locally
    const botProfiles = Array.isArray(res.data.botProfiles) ? (res.data.botProfiles as P2pBotProfile[]) : [];
    let syncedBots = 0;
    if (botProfiles.length > 0) {
      const roSnapForBots = this.store.getSnapshotReadOnly();
      const hasBotDelta = botProfiles.some((bp) => {
        if (!bp || typeof bp.id !== "string" || !bp.id.trim()) return false;
        const existing = roSnapForBots.bots.find((b) => b.id === bp.id.trim());
        if (!existing) return true;
        if (existing.isRemoteFriendBot !== true || existing.ownerId === roSnapForBots.me.id) return false;
        return (
          (bp.name && bp.name !== existing.name) ||
          (bp.title && bp.title !== existing.title) ||
          (bp.engine && bp.engine !== existing.engine) ||
          (bp.model && bp.model !== existing.model) ||
          (bp.avatarColor && bp.avatarColor !== existing.avatarColor) ||
          (bp.avatarShape && bp.avatarShape !== existing.avatarShape) ||
          (bp.avatarUrl !== undefined && bp.avatarUrl !== existing.avatarUrl)
        );
      });
      if (hasBotDelta) {
        const peerRawForRec = normalizeRawNodeId(peerNodeId) || peerNodeId;
        syncedBots = this.store.mutate("p2p_reconcile_bot_profiles", (draft) => {
          const recFriend = draft.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === peerRawForRec);
          let count = 0;
          for (const bp of botProfiles) {
            if (this.mergeRemoteBotProfileIntoSnapshot(draft, bp, peerRawForRec, recFriend?.name)) count += 1;
          }
          return count;
        });
      }
    }

    // 5. Ingest missed messages
    const rawMessages = Array.isArray(res.data.messages) ? (res.data.messages as P2pMessageEnvelope[]) : [];
    let pulledMessages = 0;
    let deduplicated = 0;
    let maxCreatedAt = cursor.lastSyncAt;
    for (const env of rawMessages) {
      const handled = this.handleIncomingEnvelope({
        ...env,
        fromNodeId: env.fromNodeId || peerNodeId,
      });
      if (handled.ok) {
        if (handled.deduplicated) deduplicated += 1;
        else pulledMessages += 1;
        if (handled.message?.createdAt) {
          maxCreatedAt = Math.max(maxCreatedAt, handled.message.createdAt);
        }
      }
    }

    // 5b. Catch up any missing attachment binaries from shared threads with this peer (only on startup or when messages pulled)
    if (pulledMessages > 0 || opts?.isStartup) {
      const peerRawId = normalizeRawNodeId(peerNodeId);
      const postSnap = this.store.getSnapshotReadOnly();
      const peerFriend = peerRawId
        ? postSnap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === peerRawId && !f.removedByPeer)
        : undefined;
      if (peerFriend) {
        const sharedTids = new Set<string>();
        if (peerFriend.dmThreadId) sharedTids.add(peerFriend.dmThreadId);
        for (const g of postSnap.groups) {
          if (!g.removedByPeer && g.memberFriendIds.includes(peerFriend.id) && g.threadId) {
            sharedTids.add(g.threadId);
          }
        }
        for (const tid of sharedTids) {
          for (const m of postSnap.messagesByThread[tid] ?? []) {
            if (m.attachments?.length) {
              this.enqueueMissingAttachmentsForMessage(peerNodeId, tid, m);
            }
          }
        }
      }
    }

    cursor.lastSyncAt = maxCreatedAt;
    cursor.lastError = null;
    this.persistCursors();

    // 6. Peer is confirmed reachable — flush any queued outbox items targeting this peer immediately
    const flushRes = await this.flushOutbox(peerNodeId);

    return {
      ok: true,
      peerNodeId,
      transport: res.transport,
      profileUpdated,
      syncedGroups,
      syncedProjects,
      syncedMiniApps,
      pulledMessages,
      deduplicated,
      syncedBots,
      outboxDelivered: flushRes.delivered,
      lastSyncAt: cursor.lastSyncAt,
    };
  }

  public async reconcileAllPeers(opts?: { isStartup?: boolean }): Promise<ReconcileResult[]> {
    await this.flushOutbox();
    const snap = this.store.getSnapshotReadOnly();
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const peerByRaw = new Map<string, string>();
    const skippedRaw = new Set<string>();
    for (const f of snap.friends) {
      const nodeId = f.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const key = rawId || nodeId;
      if (!key) continue;
      if (f.removedByPeer || f.status === "pending_in" || f.status === "pending_out") {
        skippedRaw.add(key);
        continue;
      }
      if (nodeId && (!myRawId || rawId !== myRawId) && nodeId !== snap.me.irohNodeId) {
        peerByRaw.set(key, nodeId);
      }
    }
    for (const key of this.cursors.keys()) {
      const rawId = normalizeRawNodeId(key);
      const dedupKey = rawId || key;
      if (skippedRaw.has(dedupKey)) continue;
      if ((!myRawId || rawId !== myRawId) && key !== snap.me.irohNodeId && !peerByRaw.has(dedupKey)) {
        peerByRaw.set(dedupKey, key);
      }
    }
    const results: ReconcileResult[] = [];
    for (const peerNodeId of peerByRaw.values()) {
      results.push(await this.reconcileWithPeer(peerNodeId, { isStartup: opts?.isStartup }));
    }
    return results;
  }

  public getBotAvatarPayload(botId: string, size = 96): BotAvatarPayload | null {
    const snap = this.store.getSnapshotReadOnly();
    const bot = snap.bots.find((b) => b.id === botId);
    if (!bot) {
      return this.avatarCache.get(botId) ?? null;
    }
    const clampedSize = Math.max(16, Math.min(512, Number(size) || 96));
    const params = new URLSearchParams();
    params.set("seed", bot.id);
    if (bot.avatarShape) params.set("shape", bot.avatarShape);
    if (bot.avatarColor) params.set("color", bot.avatarColor);
    if (bot.mascotExpression) params.set("state", bot.mascotExpression);
    params.set("size", String(clampedSize));

    const svg = renderBotAvatarSvg(params);
    const payload: BotAvatarPayload = {
      ok: true,
      botId: bot.id,
      name: bot.name,
      avatarShape: bot.avatarShape ?? null,
      avatarColor: bot.avatarColor ?? null,
      avatarUrl: bot.avatarUrl ?? null,
      svg,
      updatedAt: Date.now(),
    };
    this.avatarCache.set(bot.id, payload);
    return payload;
  }

  public async syncPeerAvatars(
    peerNodeId: string,
    botIds?: string[],
    opts?: { peerUrl?: string | null; timeoutMs?: number },
  ): Promise<AvatarSyncResult> {
    const cursor = this.ensureCursor(peerNodeId, opts?.peerUrl);
    const roSnap = this.store.getSnapshotReadOnly();
    const myId = roSnap.me.id;
    let targetIds: string[];
    if (botIds && botIds.length > 0) {
      targetIds = botIds.filter((id) => {
        const b = roSnap.bots.find((x) => x.id === id);
        return !b || (b.isRemoteFriendBot === true && b.ownerId !== myId);
      });
    } else {
      targetIds = roSnap.bots
        .filter((b) => b.isRemoteFriendBot === true && b.ownerId !== myId)
        .map((b) => b.id);
    }

    const syncedIds: string[] = [];
    let lastError: string | undefined;

    for (const botId of targetIds) {
      const res = await this.sendPeerRequest(
        peerNodeId,
        `/api/p2p/avatar/${encodeURIComponent(botId)}`,
        { size: 96 },
        { method: "GET", peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs },
      );
      if (!res.ok || !res.data || typeof res.data.svg !== "string") {
        lastError = res.error ?? `Avatar fetch failed for ${botId}`;
        continue;
      }
      const payload = res.data as unknown as BotAvatarPayload;
      this.avatarCache.set(botId, payload);
      this.store.mutate("p2p_sync_avatar", (snap) => {
        const bot = snap.bots.find((b) => b.id === botId);
        if (bot && bot.isRemoteFriendBot === true && bot.ownerId !== snap.me.id) {
          if (typeof payload.avatarShape === "string" && payload.avatarShape.trim()) {
            bot.avatarShape = payload.avatarShape.trim();
          }
          if (typeof payload.avatarColor === "string" && payload.avatarColor.trim()) {
            bot.avatarColor = payload.avatarColor.trim();
          }
          bot.avatarUrl = payload.avatarUrl || `data:image/svg+xml;utf8,${encodeURIComponent(payload.svg)}`;
        }
      });
      syncedIds.push(botId);
    }

    return {
      ok: syncedIds.length > 0 || targetIds.length === 0,
      peerNodeId,
      synced: syncedIds.length,
      botIds: syncedIds,
      error: syncedIds.length === 0 ? lastError : undefined,
    };
  }

  public startBackgroundPullSync(intervalMs = 60_000): void {
    if (process.env.THREE_PACE_TEST_MODE === "1") return;
    if (this.backgroundTimer) return;
    if (!this.startupSyncTimer) {
      this.startupSyncTimer = setTimeout(() => {
        this.startupSyncTimer = null;
        if (this.backgroundSyncInFlight) return;
        this.backgroundSyncInFlight = true;
        void this.reconcileAllPeers({ isStartup: true })
          .catch(() => {})
          .finally(() => {
            this.backgroundSyncInFlight = false;
          });
      }, 2_000);
      this.startupSyncTimer.unref?.();
    }
    this.backgroundTimer = setInterval(() => {
      if (this.backgroundSyncInFlight) return;
      this.backgroundSyncInFlight = true;
      void this.reconcileAllPeers()
        .catch(() => {})
        .finally(() => {
          this.backgroundSyncInFlight = false;
        });
    }, Math.max(5_000, intervalMs));
    this.backgroundTimer.unref?.();

    if (!this.remoteBotWatchdogTimer) {
      this.remoteBotWatchdogTimer = setInterval(() => {
        try {
          this.sweepStaleRemoteBots();
        } catch {
          // Non-fatal watchdog tick
        }
      }, REMOTE_BOT_WATCHDOG_INTERVAL_MS);
      this.remoteBotWatchdogTimer.unref?.();
    }
  }

  public stopBackgroundPullSync(): void {
    if (this.startupSyncTimer) {
      clearTimeout(this.startupSyncTimer);
      this.startupSyncTimer = null;
    }
    if (this.remoteBotWatchdogTimer) {
      clearInterval(this.remoteBotWatchdogTimer);
      this.remoteBotWatchdogTimer = null;
    }
    if (!this.backgroundTimer) return;
    clearInterval(this.backgroundTimer);
    this.backgroundTimer = null;
  }

  public async pullAllKnownPeers(): Promise<PullResult[]> {
    const snap = this.store.getSnapshotReadOnly();
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const peerByRaw = new Map<string, string>();
    const skippedRaw = new Set<string>();
    for (const f of snap.friends) {
      const nodeId = f.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const key = rawId || nodeId;
      if (!key) continue;
      if (f.removedByPeer || f.status === "pending_in" || f.status === "pending_out") {
        skippedRaw.add(key);
        continue;
      }
      if (nodeId && (!myRawId || rawId !== myRawId) && nodeId !== snap.me.irohNodeId) {
        peerByRaw.set(key, nodeId);
      }
    }
    for (const key of this.cursors.keys()) {
      const rawId = normalizeRawNodeId(key);
      const dedupKey = rawId || key;
      if (skippedRaw.has(dedupKey)) continue;
      if ((!myRawId || rawId !== myRawId) && key !== snap.me.irohNodeId && !peerByRaw.has(dedupKey)) {
        peerByRaw.set(dedupKey, key);
      }
    }
    const results: PullResult[] = [];
    for (const peerNodeId of peerByRaw.values()) {
      results.push(await this.pullMissedMessages(peerNodeId));
    }
    return results;
  }

  public getP2pSyncStatus(): P2pSyncStatus {
    const p2pStatus = this.p2p?.getStatus();
    const snap = this.store.getSnapshot();
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);

    // Count queued outbox items per peer raw ID
    const outboxByRaw = new Map<string, number>();
    for (const entry of this.outbox) {
      const key = entry.peerRawId || normalizeRawNodeId(entry.peerNodeId) || entry.peerNodeId.trim();
      if (!key) continue;
      outboxByRaw.set(key, (outboxByRaw.get(key) ?? 0) + 1);
    }

    const peerMap = new Map<string, PeerSyncCursor>();

    // Seed from existing cursors first
    for (const cursor of this.cursors.values()) {
      const rawId = normalizeRawNodeId(cursor.peerNodeId) || cursor.peerNodeId.trim();
      if (!rawId || (myRawId && rawId === myRawId)) continue;
      const health = this.peerHealth.get(rawId);
      const friend = snap.friends.find(
        (f) => normalizeRawNodeId(f.irohNodeId) === rawId && !f.removedByPeer,
      );
      const status = friend?.status ?? (health && health.consecutiveFailures === 0 && health.lastSeenAt ? "online" : "offline");
      peerMap.set(rawId, {
        ...cursor,
        friendId: friend?.id ?? null,
        friendName: friend?.name ?? null,
        status,
        online: status === "online",
        lastSeenAt: health?.lastSeenAt ?? friend?.lastSeenAt ?? null,
        lastProbeAt: health?.lastProbeAt ?? (cursor.lastPullAt || null),
        consecutiveFailures: health?.consecutiveFailures ?? 0,
        outboxCount: outboxByRaw.get(rawId) ?? 0,
      });
    }

    // Ensure every non-removed friend is represented in peers list with live presence & outbox count
    for (const friend of snap.friends) {
      if (friend.removedByPeer) continue;
      const nodeId = friend.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId) || nodeId;
      if (!rawId || (myRawId && rawId === myRawId)) continue;
      const health = this.peerHealth.get(rawId);
      const existing = peerMap.get(rawId);
      if (existing) {
        existing.friendId = friend.id;
        existing.friendName = friend.name;
        existing.status = friend.status;
        existing.online = friend.status === "online";
        existing.lastSeenAt = health?.lastSeenAt ?? friend.lastSeenAt ?? existing.lastSeenAt ?? null;
        existing.lastProbeAt = health?.lastProbeAt ?? existing.lastProbeAt ?? null;
        existing.consecutiveFailures = health?.consecutiveFailures ?? existing.consecutiveFailures ?? 0;
        existing.outboxCount = outboxByRaw.get(rawId) ?? 0;
      } else {
        peerMap.set(rawId, {
          peerNodeId: nodeId,
          peerUrl: this.resolvePeerHttpUrl(nodeId, friend.note),
          lastPullAt: 0,
          lastPushAt: 0,
          lastSyncAt: 0,
          deliveredCount: 0,
          receivedCount: 0,
          lastError: null,
          friendId: friend.id,
          friendName: friend.name,
          status: friend.status,
          online: friend.status === "online",
          lastSeenAt: health?.lastSeenAt ?? friend.lastSeenAt ?? null,
          lastProbeAt: health?.lastProbeAt ?? null,
          consecutiveFailures: health?.consecutiveFailures ?? 0,
          outboxCount: outboxByRaw.get(rawId) ?? 0,
        });
      }
    }

    return {
      nodeId: p2pStatus?.nodeId || snap.me.irohNodeId,
      online: Boolean(p2pStatus?.online ?? snap.me.p2pOnline),
      backgroundPullRunning: Boolean(this.backgroundTimer),
      lastPullAt: this.lastPullAt,
      deliveredCount: this.deliveredCount,
      receivedCount: this.receivedCount,
      deduplicatedCount: this.deduplicatedCount,
      outboxCount: this.outbox.length,
      peers: Array.from(peerMap.values()),
    };
  }

  // ==================== Friend P2P Remote Screen Control ====================

  public setRemoteControlManager(mgr: RemoteControlExecutorLike): void {
    this.remoteControlMgr = mgr;
  }

  private pruneExpiredRemoteSessions(now = Date.now()): void {
    const expiredIds: string[] = [];
    for (const session of this.incomingRemoteSessions.values()) {
      if (
        (session.status === "pending" || session.status === "active") &&
        now - session.lastActivityAt > REMOTE_CONTROL_IDLE_TIMEOUT_MS
      ) {
        session.status = "ended";
        expiredIds.push(session.sessionId);
      }
    }
    if (expiredIds.length > 0) {
      const expiredSet = new Set(expiredIds);
      this.store.mutate("remote_control_session_expired", (draft) => {
        draft.needsYou = draft.needsYou.filter(
          (item) => !(item.kind === "remote_control" && item.remoteSessionId && expiredSet.has(item.remoteSessionId)),
        );
      });
    }
  }

  private findAcceptedFriendByNodeId(nodeId?: string | null): Friend | undefined {
    const trimmed = (nodeId ?? "").trim();
    if (!trimmed) return undefined;
    const raw = normalizeRawNodeId(trimmed);
    const snap = this.store.getSnapshot();
    return snap.friends.find((f) => {
      if (f.removedByPeer) return false;
      if (f.status === "pending_in" || f.status === "pending_out") return false;
      if (f.irohNodeId === trimmed) return true;
      return Boolean(raw && normalizeRawNodeId(f.irohNodeId) === raw);
    });
  }

  private matchesRemoteSessionSender(session: IncomingRemoteControlSession, candidateNodeId?: string | null): boolean {
    const trimmed = (candidateNodeId ?? "").trim();
    if (!trimmed) return false;
    if (session.fromNodeId === trimmed) return true;
    const sessRaw = normalizeRawNodeId(session.fromNodeId);
    const candRaw = normalizeRawNodeId(trimmed);
    return Boolean(sessRaw && candRaw && sessRaw === candRaw);
  }

  public handleIncomingRemoteControlRequest(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): {
    ok: boolean;
    status: "disabled" | "pending" | "active" | "unauthorized";
    statusCode?: number;
    sessionId?: string;
    friendId?: string;
    friendName?: string;
    error?: string;
  } {
    this.pruneExpiredRemoteSessions();
    const effectiveNodeId = (remoteNodeId || (typeof body.fromNodeId === "string" ? body.fromNodeId : "")).trim();
    const friend = this.findAcceptedFriendByNodeId(effectiveNodeId);
    if (!friend) {
      return {
        ok: false,
        status: "unauthorized",
        statusCode: 403,
        error: "仅允许已添加的好友发起远程控制请求",
      };
    }

    const rcPerms = this.store.getKv<Record<string, { allowIncomingControl?: boolean }>>("friend_rc_perms");
    const explicitPerm = rcPerms?.[friend.id];
    const policy = friend.remoteControlPolicy ?? "off";
    if (explicitPerm?.allowIncomingControl === false || policy === "off") {
      return {
        ok: false,
        status: "disabled",
        statusCode: 403,
        error: "对方未开启好友远程控制权限",
      };
    }

    const now = Date.now();
    const sessionId = makeId("rcs");
    const senderNodeId = effectiveNodeId || friend.irohNodeId;

    if (policy === "direct") {
      const session: IncomingRemoteControlSession = {
        sessionId,
        friendId: friend.id,
        friendName: friend.name,
        fromNodeId: senderNodeId,
        status: "active",
        policy: "direct",
        createdAt: now,
        approvedAt: now,
        lastActivityAt: now,
      };
      this.incomingRemoteSessions.set(sessionId, session);
      this.store.mutate("remote_control_session_started", () => {});
      return {
        ok: true,
        status: "active",
        sessionId,
        friendId: friend.id,
        friendName: friend.name,
      };
    }

    // policy === "ask"
    const session: IncomingRemoteControlSession = {
      sessionId,
      friendId: friend.id,
      friendName: friend.name,
      fromNodeId: senderNodeId,
      status: "pending",
      policy: "ask",
      createdAt: now,
      approvedAt: null,
      lastActivityAt: now,
    };
    this.incomingRemoteSessions.set(sessionId, session);

    this.store.mutate("remote_control_request_pending", (draft) => {
      const nyItem: NeedsYouItem = {
        id: makeId("ny"),
        threadId: friend.dmThreadId || `thr_dm_${friend.id}`,
        threadTitle: friend.name,
        remoteSessionId: sessionId,
        kind: "remote_control",
        summary: `${friend.name} 请求控制你的电脑屏幕`,
        createdAt: now,
      };
      draft.needsYou.unshift(nyItem);
    });

    void notifyPairedMobiles(
      {
        kind: "approval",
        threadId: friend.dmThreadId,
        title: "好友远程控制请求",
        body: `${friend.name} 请求控制你的电脑屏幕`,
      },
      { baseDir: this.store.dataDir },
    ).catch(() => {});

    return {
      ok: true,
      status: "pending",
      sessionId,
      friendId: friend.id,
      friendName: friend.name,
    };
  }

  public handleIncomingRemoteControlStatus(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): {
    ok: boolean;
    sessionId?: string;
    status: IncomingRemoteControlSessionStatus;
    statusCode?: number;
    friendId?: string;
    friendName?: string;
    policy?: "ask" | "direct";
    createdAt?: number;
    approvedAt?: number | null;
    lastActivityAt?: number;
    error?: string;
  } {
    this.pruneExpiredRemoteSessions();
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (!sessionId) {
      return { ok: false, status: "ended", statusCode: 400, error: "Missing sessionId" };
    }
    const session = this.incomingRemoteSessions.get(sessionId);
    if (!session) {
      return { ok: false, sessionId, status: "ended", statusCode: 404, error: "Remote control session not found" };
    }
    const effectiveNodeId = (remoteNodeId || (typeof body.fromNodeId === "string" ? body.fromNodeId : "")).trim();
    if (!effectiveNodeId || !this.matchesRemoteSessionSender(session, effectiveNodeId)) {
      return { ok: false, sessionId, status: "ended", statusCode: 403, error: "Session does not belong to caller" };
    }
    return {
      ok: true,
      sessionId: session.sessionId,
      status: session.status,
      friendId: session.friendId,
      friendName: session.friendName,
      policy: session.policy,
      createdAt: session.createdAt,
      approvedAt: session.approvedAt,
      lastActivityAt: session.lastActivityAt,
    };
  }

  private validateActiveIncomingSession(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): { ok: true; session: IncomingRemoteControlSession } | { ok: false; status: number; error: string } {
    this.pruneExpiredRemoteSessions();
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (!sessionId) {
      return { ok: false, status: 400, error: "Missing sessionId" };
    }
    const session = this.incomingRemoteSessions.get(sessionId);
    if (!session) {
      return { ok: false, status: 404, error: "Remote control session not found" };
    }
    const effectiveNodeId = (remoteNodeId || (typeof body.fromNodeId === "string" ? body.fromNodeId : "")).trim();
    if (!effectiveNodeId || !this.matchesRemoteSessionSender(session, effectiveNodeId)) {
      return { ok: false, status: 403, error: "Session does not belong to caller" };
    }
    if (session.status !== "active") {
      return {
        ok: false,
        status: 403,
        error: `Remote control session is not active (status: ${session.status})`,
      };
    }
    const friend = this.store.getSnapshot().friends.find((f) => f.id === session.friendId && !f.removedByPeer);
    const rcPerms = this.store.getKv<Record<string, { allowIncomingControl?: boolean }>>("friend_rc_perms");
    const explicitPerm = friend ? rcPerms?.[friend.id] : undefined;
    if (!friend || explicitPerm?.allowIncomingControl === false || (friend.remoteControlPolicy ?? "off") === "off") {
      session.status = "ended";
      return { ok: false, status: 403, error: "对方已关闭好友远程控制权限" };
    }
    session.lastActivityAt = Date.now();
    return { ok: true, session };
  }

  public async handleIncomingRemoteControlScreen(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): Promise<Record<string, unknown>> {
    const check = this.validateActiveIncomingSession(body, remoteNodeId);
    if (!check.ok) {
      return { ok: false, error: check.error, statusCode: check.status };
    }

    const rawWidth = body.width ?? body.maxWidth;
    const widthNum = typeof rawWidth === "number" ? rawWidth : Number(rawWidth);
    const scaleNum = typeof body.scale === "number" ? body.scale : Number(body.scale);
    const displayNum = typeof body.display === "number" ? body.display : Number(body.display);
    const qualityNum = typeof body.quality === "number" ? body.quality : Number(body.quality);

    try {
      const shot = await this.remoteControlMgr.captureScreen({
        maxWidth: Number.isFinite(widthNum) && widthNum > 0 ? widthNum : 960,
        scale: Number.isFinite(scaleNum) && scaleNum > 0 ? scaleNum : undefined,
        display: Number.isInteger(displayNum) && displayNum >= 1 ? displayNum : undefined,
        quality: Number.isFinite(qualityNum) && qualityNum > 0 ? qualityNum : undefined,
      });
      return {
        ok: true,
        mimeType: shot.mime,
        base64: shot.buffer.toString("base64"),
        width: shot.width,
        height: shot.height,
        displayWidth: shot.displayWidth ?? shot.width,
        displayHeight: shot.displayHeight ?? shot.height,
        capturedAt: shot.capturedAt,
      };
    } catch (err) {
      return {
        ok: false,
        statusCode: 500,
        error: "screen_capture_failed",
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async handleIncomingRemoteControlAction(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): Promise<Record<string, unknown>> {
    const check = this.validateActiveIncomingSession(body, remoteNodeId);
    if (!check.ok) {
      return { ok: false, error: check.error, statusCode: check.status };
    }

    const action = typeof body.action === "string" ? body.action.trim() : "";
    if (!action || !ALLOWED_P2P_REMOTE_CONTROL_ACTIONS.has(action)) {
      return {
        ok: false,
        error: "unsupported_action",
        message: `好友远程控制不支持该动作: ${action || "(empty)"}`,
        statusCode: 400,
      };
    }

    const res = await this.remoteControlMgr.executeAction(body);
    const statusCode =
      typeof res.status === "number" && Number.isFinite(res.status)
        ? res.status
        : res.ok
          ? 200
          : 400;
    return { ...(res as unknown as Record<string, unknown>), statusCode };
  }

  public handleIncomingRemoteControlEnd(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): { ok: boolean; sessionId?: string; status: "ended"; statusCode?: number; error?: string } {
    this.pruneExpiredRemoteSessions();
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (!sessionId) {
      return { ok: false, status: "ended", statusCode: 400, error: "Missing sessionId" };
    }
    const effectiveNodeId = (remoteNodeId || (typeof body.fromNodeId === "string" ? body.fromNodeId : "")).trim();
    if (!effectiveNodeId) {
      return { ok: false, sessionId, status: "ended", statusCode: 403, error: "Session does not belong to caller" };
    }
    const session = this.incomingRemoteSessions.get(sessionId);
    if (!session) {
      return { ok: true, sessionId, status: "ended" };
    }
    if (!this.matchesRemoteSessionSender(session, effectiveNodeId)) {
      return { ok: false, sessionId, status: "ended", statusCode: 403, error: "Session does not belong to caller" };
    }
    session.status = "ended";
    session.lastActivityAt = Date.now();
    remoteWebRtcSignaling.closeSession(sessionId);
    this.store.mutate("remote_control_session_ended", (draft) => {
      draft.needsYou = draft.needsYou.filter(
        (item) => !(item.kind === "remote_control" && item.remoteSessionId === sessionId),
      );
    });
    return { ok: true, sessionId, status: "ended" };
  }

  public async handleIncomingRemoteControlRtcSignal(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): Promise<Record<string, unknown>> {
    const check = this.validateActiveIncomingSession(body, remoteNodeId);
    if (!check.ok) {
      return { ok: false, error: check.error, statusCode: check.status };
    }
    const sessionId = check.session.sessionId;
    const op = typeof body.op === "string" ? body.op.trim() : "post";

    if (op === "poll") {
      const role: WebRtcSignalRole = body.role === "host" ? "host" : "viewer";
      const sinceSeq =
        typeof body.sinceSeq === "number" && Number.isFinite(body.sinceSeq) && body.sinceSeq >= 0
          ? Math.floor(body.sinceSeq)
          : typeof body.since === "number" && Number.isFinite(body.since) && body.since >= 0
            ? Math.floor(body.since)
            : 0;
      const waitMs = typeof body.waitMs === "number" && Number.isFinite(body.waitMs) ? body.waitMs : 0;
      const haveSdp = body.haveSdp === true;
      const result = await remoteWebRtcSignaling.pollSignals(sessionId, {
        role,
        sinceSeq,
        waitMs,
        haveSdp,
      });
      return { ...result, statusCode: 200 };
    }

    if (op === "post") {
      const role = body.role as WebRtcSignalRole;
      const kind = body.kind as WebRtcSignalKind;
      const result = remoteWebRtcSignaling.postSignal(sessionId, {
        role,
        kind,
        ...(typeof body.sdp === "string" ? { sdp: body.sdp } : {}),
        ...(body.candidate && typeof body.candidate === "object" && !Array.isArray(body.candidate)
          ? { candidate: body.candidate as Record<string, unknown> }
          : {}),
        ...(typeof body.display === "number" && Number.isInteger(body.display) ? { display: body.display } : {}),
      });
      return { ...result, statusCode: result.statusCode ?? (result.ok ? 200 : 400) };
    }

    return { ok: false, error: `Unsupported rtc-signal op: ${op}`, statusCode: 400 };
  }

  public listIncomingRemoteControlSessions(): IncomingRemoteControlSession[] {
    this.pruneExpiredRemoteSessions();
    return Array.from(this.incomingRemoteSessions.values())
      .filter((s) => s.status === "pending" || s.status === "active")
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((s) => ({ ...s }));
  }

  public respondIncomingRemoteControlSession(
    sessionId: string,
    action: "approve" | "deny" | "disconnect",
  ): { ok: boolean; session?: IncomingRemoteControlSession; error?: string; statusCode?: number } {
    this.pruneExpiredRemoteSessions();
    const session = this.incomingRemoteSessions.get(sessionId);
    if (!session) {
      return { ok: false, error: `Remote control session not found: ${sessionId}`, statusCode: 404 };
    }

    const now = Date.now();
    if (action === "approve") {
      if (session.status !== "pending" && session.status !== "active") {
        return {
          ok: false,
          error: `Cannot approve session in status: ${session.status}`,
          statusCode: 400,
        };
      }
      session.status = "active";
      session.approvedAt = session.approvedAt ?? now;
      session.lastActivityAt = now;
      this.store.mutate("remote_control_session_approved", (draft) => {
        draft.needsYou = draft.needsYou.filter(
          (item) => !(item.kind === "remote_control" && item.remoteSessionId === sessionId),
        );
      });
      return { ok: true, session: { ...session } };
    }

    if (action === "deny") {
      session.status = "denied";
      session.lastActivityAt = now;
      this.store.mutate("remote_control_session_denied", (draft) => {
        draft.needsYou = draft.needsYou.filter(
          (item) => !(item.kind === "remote_control" && item.remoteSessionId === sessionId),
        );
      });
      return { ok: true, session: { ...session } };
    }

    // action === "disconnect"
    session.status = "ended";
    session.lastActivityAt = now;
    remoteWebRtcSignaling.closeSession(sessionId);
    this.store.mutate("remote_control_session_disconnected", (draft) => {
      draft.needsYou = draft.needsYou.filter(
        (item) => !(item.kind === "remote_control" && item.remoteSessionId === sessionId),
      );
    });
    return { ok: true, session: { ...session } };
  }

  public endIncomingRemoteControlSessionsForFriend(friendId: string): number {
    const endedIds: string[] = [];
    const now = Date.now();
    for (const session of this.incomingRemoteSessions.values()) {
      if (session.friendId === friendId && (session.status === "pending" || session.status === "active")) {
        session.status = "ended";
        session.lastActivityAt = now;
        endedIds.push(session.sessionId);
      }
    }
    if (endedIds.length > 0) {
      for (const sid of endedIds) {
        remoteWebRtcSignaling.closeSession(sid);
      }
      const endedSet = new Set(endedIds);
      this.store.mutate("remote_control_session_disconnected", (draft) => {
        draft.needsYou = draft.needsYou.filter(
          (item) => !(item.kind === "remote_control" && item.remoteSessionId && endedSet.has(item.remoteSessionId)),
        );
      });
    }
    return endedIds.length;
  }

  private resolveFriendForOutboundRemoteControl(friendId: string): {
    friend?: Friend;
    myNodeId: string;
    myName: string;
    error?: string;
    statusCode?: number;
  } {
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const myNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";
    const myName = snap.me.name || "3Pace User";
    const friend = snap.friends.find((f) => f.id === friendId && !f.removedByPeer);
    if (!friend) {
      return { myNodeId, myName, error: `Friend not found: ${friendId}`, statusCode: 404 };
    }
    if (friend.status === "pending_in" || friend.status === "pending_out") {
      return { myNodeId, myName, error: "对方尚未成为已确认的好友", statusCode: 403 };
    }
    return { friend, myNodeId, myName };
  }

  public async requestPeerRemoteControl(friendId: string): Promise<Record<string, unknown>> {
    const resolved = this.resolveFriendForOutboundRemoteControl(friendId);
    if (!resolved.friend) {
      return { ok: false, error: resolved.error, statusCode: resolved.statusCode ?? 404 };
    }
    const res = await this.sendPeerRequest(
      resolved.friend.irohNodeId,
      "/api/p2p/remote-control/request",
      { fromNodeId: resolved.myNodeId, fromName: resolved.myName },
      { peerUrl: extractHttpUrl(resolved.friend.note), timeoutMs: 8_000 },
    );
    if (res.data) return res.data;
    return { ok: false, status: "unreachable", error: res.error ?? "好友电脑当前离线或无法连接" };
  }

  public async getPeerRemoteControlStatus(friendId: string, sessionId: string): Promise<Record<string, unknown>> {
    const resolved = this.resolveFriendForOutboundRemoteControl(friendId);
    if (!resolved.friend) {
      return { ok: false, error: resolved.error, statusCode: resolved.statusCode ?? 404 };
    }
    const res = await this.sendPeerRequest(
      resolved.friend.irohNodeId,
      "/api/p2p/remote-control/session-status",
      { sessionId, fromNodeId: resolved.myNodeId },
      { peerUrl: extractHttpUrl(resolved.friend.note), timeoutMs: 6_000 },
    );
    if (res.data) return res.data;
    return { ok: false, status: "ended", error: res.error ?? "好友电脑当前离线或无法连接" };
  }

  public async getPeerRemoteControlScreen(
    friendId: string,
    opts: { sessionId: string; width?: number; scale?: number; display?: number; quality?: number },
  ): Promise<Record<string, unknown>> {
    const resolved = this.resolveFriendForOutboundRemoteControl(friendId);
    if (!resolved.friend) {
      return { ok: false, error: resolved.error, statusCode: resolved.statusCode ?? 404 };
    }
    const res = await this.sendPeerRequest(
      resolved.friend.irohNodeId,
      "/api/p2p/remote-control/screen",
      {
        sessionId: opts.sessionId,
        fromNodeId: resolved.myNodeId,
        ...(typeof opts.width === "number" && Number.isFinite(opts.width) ? { width: opts.width } : {}),
        ...(typeof opts.scale === "number" && Number.isFinite(opts.scale) ? { scale: opts.scale } : {}),
        ...(typeof opts.display === "number" && Number.isInteger(opts.display) ? { display: opts.display } : {}),
        ...(typeof opts.quality === "number" && Number.isFinite(opts.quality) ? { quality: opts.quality } : {}),
      },
      { peerUrl: extractHttpUrl(resolved.friend.note), timeoutMs: 12_000 },
    );
    if (res.data) return res.data;
    return { ok: false, error: res.error ?? "获取好友屏幕失败" };
  }

  public async getPeerRemoteControlScreenBuffer(
    friendId: string,
    opts: { sessionId: string; width?: number; scale?: number; display?: number; quality?: number },
  ): Promise<
    | {
        ok: true;
        buffer: Buffer;
        mime: string;
        width: number;
        height: number;
        displayWidth?: number;
        displayHeight?: number;
        capturedAt: number;
      }
    | {
        ok: false;
        statusCode?: number;
        error: string;
        message?: string;
      }
  > {
    const data = await this.getPeerRemoteControlScreen(friendId, opts);
    if (data.ok !== true) {
      return {
        ok: false,
        statusCode: typeof data.statusCode === "number" ? data.statusCode : undefined,
        error: typeof data.error === "string" ? data.error : "peer_screen_failed",
        message: typeof data.message === "string" ? data.message : undefined,
      };
    }
    let buffer: Buffer | null = null;
    if (Buffer.isBuffer(data.buffer)) {
      buffer = data.buffer;
    } else if (typeof data.base64 === "string" && data.base64.length > 0) {
      buffer = Buffer.from(data.base64, "base64");
    }
    if (!buffer || buffer.length === 0) {
      return {
        ok: false,
        statusCode: 500,
        error: "empty_peer_frame",
        message: "好友屏幕返回了空图像",
      };
    }
    const width = typeof data.width === "number" && Number.isFinite(data.width) ? data.width : 0;
    const height = typeof data.height === "number" && Number.isFinite(data.height) ? data.height : 0;
    const displayWidth =
      typeof data.displayWidth === "number" && Number.isFinite(data.displayWidth) ? data.displayWidth : undefined;
    const displayHeight =
      typeof data.displayHeight === "number" && Number.isFinite(data.displayHeight) ? data.displayHeight : undefined;
    const capturedAt =
      typeof data.capturedAt === "number" && Number.isFinite(data.capturedAt) ? data.capturedAt : Date.now();
    const mime = typeof data.mimeType === "string" && data.mimeType ? data.mimeType : "image/jpeg";
    return { ok: true, buffer, mime, width, height, displayWidth, displayHeight, capturedAt };
  }

  public async sendPeerRemoteControlAction(
    friendId: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const resolved = this.resolveFriendForOutboundRemoteControl(friendId);
    if (!resolved.friend) {
      return { ok: false, error: resolved.error, statusCode: resolved.statusCode ?? 404 };
    }
    const res = await this.sendPeerRequest(
      resolved.friend.irohNodeId,
      "/api/p2p/remote-control/action",
      { ...body, fromNodeId: resolved.myNodeId },
      { peerUrl: extractHttpUrl(resolved.friend.note), timeoutMs: 10_000 },
    );
    if (res.data) return res.data;
    return { ok: false, error: res.error ?? "发送远程控制动作失败" };
  }

  public async endPeerRemoteControl(friendId: string, sessionId: string): Promise<Record<string, unknown>> {
    const resolved = this.resolveFriendForOutboundRemoteControl(friendId);
    if (!resolved.friend) {
      return { ok: false, error: resolved.error, statusCode: resolved.statusCode ?? 404 };
    }
    const res = await this.sendPeerRequest(
      resolved.friend.irohNodeId,
      "/api/p2p/remote-control/end",
      { sessionId, fromNodeId: resolved.myNodeId },
      { peerUrl: extractHttpUrl(resolved.friend.note), timeoutMs: 6_000 },
    );
    if (res.data) return res.data;
    return { ok: false, status: "ended", error: res.error ?? "断开远程控制失败" };
  }

  public async sendPeerRemoteControlRtcSignal(
    friendId: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const resolved = this.resolveFriendForOutboundRemoteControl(friendId);
    if (!resolved.friend) {
      return { ok: false, error: resolved.error, statusCode: resolved.statusCode ?? 404 };
    }
    const res = await this.sendPeerRequest(
      resolved.friend.irohNodeId,
      "/api/p2p/remote-control/rtc-signal",
      { ...payload, op: "post", fromNodeId: resolved.myNodeId },
      { peerUrl: extractHttpUrl(resolved.friend.note), timeoutMs: 8_000 },
    );
    if (res.data) return res.data;
    return { ok: false, error: res.error ?? "发送 WebRTC 信令失败", statusCode: 502 };
  }

  public async pollPeerRemoteControlRtcSignal(
    friendId: string,
    query: { sessionId: string; role: WebRtcSignalRole; sinceSeq?: number; waitMs?: number; haveSdp?: boolean },
  ): Promise<Record<string, unknown>> {
    const resolved = this.resolveFriendForOutboundRemoteControl(friendId);
    if (!resolved.friend) {
      return { ok: false, error: resolved.error, statusCode: resolved.statusCode ?? 404 };
    }
    const res = await this.sendPeerRequest(
      resolved.friend.irohNodeId,
      "/api/p2p/remote-control/rtc-signal",
      {
        op: "poll",
        sessionId: query.sessionId,
        role: query.role,
        sinceSeq: query.sinceSeq ?? 0,
        waitMs: query.waitMs ?? 0,
        haveSdp: query.haveSdp === true,
        fromNodeId: resolved.myNodeId,
      },
      { peerUrl: extractHttpUrl(resolved.friend.note), timeoutMs: 8_000 },
    );
    if (res.data) return res.data;
    return { ok: false, error: res.error ?? "拉取 WebRTC 信令失败", statusCode: 502 };
  }
  // ==================== Friend P2P Remote Bot Debug ====================

  private createRemoteDebugApprovalCard(
    friend: Friend,
    opts: {
      opKind: "read" | "write";
      scope: RemoteDebugApprovalRule["scope"];
      summary: string;
      pattern?: string;
    },
  ): string {
    const now = Date.now();
    const cardId = `ac_rdbg_${now}_${Math.random().toString(36).slice(2, 7)}`;
    const dmThreadId = friend.dmThreadId || `dm_${friend.id}`;
    this.store.mutate("remote_debug_approval_card_create", (snap, helpers) => {
      const actionCard = {
        id: cardId,
        kind: "remote_debug_approval",
        status: "pending",
        botId: "remote_debug",
        botName: friend.name,
        surface: "shell",
        targetName: friend.name,
        actionSummary: opts.summary,
        remoteDebugRequest: {
          friendId: friend.id,
          opKind: opts.opKind,
          scope: opts.scope,
          ...(opts.pattern ? { pattern: opts.pattern } : {}),
        },
        createdAt: now,
      } as unknown as ActionCardPayload;
      const msg: Message = {
        id: `msg_rdbg_${now}_${Math.random().toString(36).slice(2, 7)}`,
        threadId: dmThreadId,
        role: "system",
        senderName: friend.name,
        kind: "action_card",
        text: opts.summary,
        actionCard,
        createdAt: now,
      };
      (snap.messagesByThread[dmThreadId] ??= []).push(msg);
      const thread = snap.threads.find((t) => t.id === dmThreadId);
      if (thread) {
        thread.lastMessagePreview = opts.summary.slice(0, 120);
        thread.lastMessageAt = now;
        thread.unreadCount = (thread.unreadCount || 0) + 1;
      }
      helpers.emitMessage(msg);
    });
    void notifyPairedMobiles(
      {
        kind: "approval",
        threadId: dmThreadId,
        title: `${friend.name} 请求远程调试审批`,
        body: opts.summary.slice(0, 90),
      },
      { baseDir: this.store.dataDir },
    ).catch(() => {});
    return cardId;
  }

  private authorizeRemoteDebugOp(
    body: Record<string, unknown>,
    remoteNodeId: string | undefined,
    opts: {
      opKind: "read" | "write";
      scope: RemoteDebugApprovalRule["scope"];
      summary: string;
      pattern?: string;
      allowSharedGroupFallback?: boolean;
      bot?: Bot | null;
    },
  ):
    | { ok: true; friend: Friend; policy: RemoteDebugPolicy }
    | {
        ok: false;
        status: 403 | 202;
        code?: string;
        error?: string;
        pendingApproval?: true;
        cardId?: string;
        message?: string;
      } {
    const effectiveNodeId = (
      remoteNodeId || (typeof body.fromNodeId === "string" ? body.fromNodeId : "")
    ).trim();
    const friend = this.findAcceptedFriendByNodeId(effectiveNodeId);
    if (!friend) {
      return {
        ok: false,
        status: 403,
        code: "REMOTE_DEBUG_NOT_ALLOWED",
        error: "对方尚未对你开启远程调试权限（需在对方 3pace「好友/设置 → 远程调试」中勾选允许）",
      };
    }

    const snap = this.store.getSnapshot();
    const policy = resolveRemoteDebugPolicy(snap, friend.id);

    if (opts.allowSharedGroupFallback && opts.bot) {
      const sharesGroupWithBot = snap.groups.some(
        (g) => g.memberBotIds.includes(opts.bot!.id) && g.memberFriendIds.includes(friend.id),
      );
      if (sharesGroupWithBot) {
        return { ok: true, friend, policy };
      }
    }

    if (policy === "off") {
      return {
        ok: false,
        status: 403,
        code: "REMOTE_DEBUG_NOT_ALLOWED",
        error: "对方尚未对你开启远程调试权限（需在对方 3pace「好友/设置 → 远程调试」中勾选允许）",
      };
    }

    if (policy === "readonly") {
      if (opts.opKind === "read") {
        return { ok: true, friend, policy };
      }
      return {
        ok: false,
        status: 403,
        code: "REMOTE_DEBUG_READONLY",
        error: "对方仅对你开放只读远程调试权限，禁止执行写入或修改操作",
      };
    }

    if (policy === "write_approve") {
      if (opts.opKind === "read") {
        return { ok: true, friend, policy };
      }
      if (matchesRemoteDebugPermanentRule(snap, friend.id, opts.opKind, opts.scope, opts.pattern)) {
        return { ok: true, friend, policy };
      }
      const cardId = this.createRemoteDebugApprovalCard(friend, opts);
      return {
        ok: false,
        status: 202,
        pendingApproval: true,
        cardId,
        message: "已向对方发送写入审批请求，等待主人确认",
      };
    }

    if (policy === "rw_approve") {
      if (matchesRemoteDebugPermanentRule(snap, friend.id, opts.opKind, opts.scope, opts.pattern)) {
        return { ok: true, friend, policy };
      }
      const cardId = this.createRemoteDebugApprovalCard(friend, opts);
      return {
        ok: false,
        status: 202,
        pendingApproval: true,
        cardId,
        message:
          opts.opKind === "read"
            ? "已向对方发送读取审批请求，等待主人确认"
            : "已向对方发送写入审批请求，等待主人确认",
      };
    }

    return { ok: true, friend, policy };
  }

  private resolveLocalBotForRemoteDebug(body: Record<string, unknown>): Bot | null {
    const incomingBotId = typeof body.botId === "string" ? body.botId.trim() : "";
    const incomingBotName = typeof body.botName === "string" ? body.botName.trim() : "";
    const localBots = this.store.getSnapshot().bots.filter((b) => !b.isRemoteFriendBot);
    if (incomingBotId) {
      const exact = localBots.find((b) => b.id === incomingBotId);
      if (exact) return exact;
      const suffixMatch = localBots.find(
        (b) => incomingBotId.endsWith(`_${b.id}`) || incomingBotId.endsWith(`:${b.id}`),
      );
      if (suffixMatch) return suffixMatch;
    }
    if (incomingBotName) {
      const lower = incomingBotName.toLowerCase();
      const byName = localBots.find((b) => b.name.trim().toLowerCase() === lower);
      if (byName) return byName;
    }
    return null;
  }

  public handleIncomingRemoteDebugRuntime(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): {
    ok: boolean;
    status?: number;
    code?: string;
    error?: string;
    pendingApproval?: boolean;
    cardId?: string;
    message?: string;
    runtime?: RemoteBotRuntimeSnapshot;
  } {
    const bot = this.resolveLocalBotForRemoteDebug(body);
    const auth = this.authorizeRemoteDebugOp(body, remoteNodeId, {
      opKind: "read",
      scope: "read",
      summary: `查看本地 Bot「${bot?.name ?? String(body.botName || body.botId || "未知")}」运行状态与终端日志`,
      pattern: bot?.id,
    });
    if (!auth.ok) return auth;

    if (!bot) {
      return { ok: false, status: 404, error: "Local bot not found" };
    }
    const runtime = getLocalBotRuntimeDebug(this.store, bot.id);
    if (!runtime) {
      return { ok: false, status: 404, error: "Local bot runtime unavailable" };
    }
    return { ok: true, status: 200, runtime };
  }

  private isRemotePeerActiveTurnInitiator(
    bot: Bot,
    friend: Friend,
    effectiveNodeId: string,
    activeThreadId: string,
  ): boolean {
    const snap = this.store.getSnapshot();
    const activeThread = snap.threads.find((t) => t.id === activeThreadId);
    const sharedGroup = snap.groups.find(
      (g) =>
        (g.threadId === activeThreadId ||
          (activeThread?.kind === "group" && g.id === activeThread.targetId)) &&
        g.memberBotIds.includes(bot.id) &&
        g.memberFriendIds.includes(friend.id),
    );
    if (!sharedGroup) return false;

    const effectiveRawNodeId = normalizeRawNodeId(effectiveNodeId);
    const friendRawNodeId = normalizeRawNodeId(friend.irohNodeId);
    const matchesPeerNodeId = (raw?: string | null): boolean => {
      if (!raw || typeof raw !== "string") return false;
      const norm = normalizeRawNodeId(raw);
      if (!norm) return false;
      return (
        (Boolean(effectiveRawNodeId) && norm === effectiveRawNodeId) ||
        (Boolean(friendRawNodeId) && norm === friendRawNodeId)
      );
    };

    const messageMatchesRemotePeer = (msg: Message): boolean => {
      const rawSenderNodeId = (msg as Message & { senderNodeId?: string }).senderNodeId;
      if (typeof rawSenderNodeId === "string" && rawSenderNodeId.trim()) {
        return matchesPeerNodeId(rawSenderNodeId);
      }
      if (msg.role === "user" && !msg.isRemoteFriend && !msg.senderFriendId) {
        return false;
      }
      if (msg.senderFriendId) {
        return msg.senderFriendId === friend.id || matchesPeerNodeId(msg.senderFriendId);
      }
      if (msg.isRemoteFriend && msg.senderUserId) {
        return msg.senderUserId === friend.id || matchesPeerNodeId(msg.senderUserId);
      }
      if (msg.senderBotId) {
        const senderBot = snap.bots.find((b) => b.id === msg.senderBotId);
        if (senderBot && senderBot.isRemoteFriendBot === true) {
          return (
            senderBot.ownerId === friend.id ||
            matchesPeerNodeId(senderBot.ownerNodeId) ||
            matchesPeerNodeId(senderBot.ownerId)
          );
        }
        return false;
      }
      return false;
    };

    const msgs = snap.messagesByThread[activeThreadId] ?? [];
    if (msgs.length === 0) return false;

    const activeBotMsg = [...msgs]
      .reverse()
      .find(
        (m) =>
          m.role === "bot" &&
          m.senderBotId === bot.id &&
          ((m as Message & { streaming?: boolean }).streaming === true ||
            Boolean(
              m.liveTaskCard &&
                !["completed", "failed", "cancelled"].includes(String(m.liveTaskCard.phase)),
            )),
      );

    if (activeBotMsg) {
      if (activeBotMsg.triggeredByUserId) {
        return (
          activeBotMsg.triggeredByUserId === friend.id ||
          matchesPeerNodeId(activeBotMsg.triggeredByUserId)
        );
      }
      if (activeBotMsg.replyToId) {
        const triggerMsg = msgs.find((m) => m.id === activeBotMsg.replyToId);
        if (triggerMsg) {
          return messageMatchesRemotePeer(triggerMsg);
        }
      }
    }

    const latestTriggerMsg = [...msgs]
      .reverse()
      .find((m) => m.role !== "system" && !m.isNotifier && m.senderBotId !== bot.id);
    if (!latestTriggerMsg) return false;
    return messageMatchesRemotePeer(latestTriggerMsg);
  }

  public handleIncomingRemoteDebugStop(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): {
    ok: boolean;
    status?: number;
    code?: string;
    error?: string;
    pendingApproval?: boolean;
    cardId?: string;
    message?: string;
    stopped?: boolean;
    botId?: string;
    botName?: string;
    authorizedBy?: "initiator" | "remote_debug";
  } {
    const bot = this.resolveLocalBotForRemoteDebug(body);
    const effectiveNodeId = (
      remoteNodeId || (typeof body.fromNodeId === "string" ? body.fromNodeId : "")
    ).trim();
    const initiatorFriend = effectiveNodeId ? this.findAcceptedFriendByNodeId(effectiveNodeId) : null;

    if (bot && initiatorFriend) {
      const runtimeBefore = getLocalBotRuntimeDebug(this.store, bot.id);
      const isBotBusy = Boolean(
        runtimeBefore?.busy || bot.busy || (bot.turnPhase && bot.turnPhase !== "idle"),
      );
      const activeThreadId = runtimeBefore?.activeThreadId ?? bot.activeThreadId ?? null;
      if (
        isBotBusy &&
        activeThreadId &&
        this.isRemotePeerActiveTurnInitiator(bot, initiatorFriend, effectiveNodeId, activeThreadId)
      ) {
        const stopped = stopLocalBotTurn(this.store, bot.id);
        void this.pushBotTurnStatus({
          threadId: activeThreadId,
          botId: bot.id,
          botName: bot.name,
          turnPhase: "idle",
          currentActivity: null,
          busy: false,
          at: Date.now(),
        }).catch(() => {});
        return {
          ok: true,
          status: 200,
          stopped,
          botId: bot.id,
          botName: bot.name,
          authorizedBy: "initiator",
        };
      }
    }

    const auth = this.authorizeRemoteDebugOp(body, remoteNodeId, {
      opKind: "write",
      scope: "stop",
      summary: `远程停止本地 Bot「${bot?.name ?? String(body.botName || body.botId || "未知")}」当前任务`,
      pattern: bot?.id,
    });
    if (!auth.ok) return auth;
    if (!bot) {
      return { ok: false, status: 404, error: "Local bot not found" };
    }
    const runtimeBefore = getLocalBotRuntimeDebug(this.store, bot.id);
    const activeThreadId = runtimeBefore?.activeThreadId ?? bot.activeThreadId ?? null;
    const stopped = stopLocalBotTurn(this.store, bot.id);

    if (activeThreadId) {
      void this.pushBotTurnStatus({
        threadId: activeThreadId,
        botId: bot.id,
        botName: bot.name,
        turnPhase: "idle",
        currentActivity: null,
        busy: false,
        at: Date.now(),
      }).catch(() => {});
    } else if (auth.friend.irohNodeId) {
      const myNodeId = this.p2p?.getStatus()?.nodeId || this.store.getSnapshot().me.irohNodeId;
      void this.sendPeerRequest(
        auth.friend.irohNodeId,
        "/api/p2p/sync/bot-status",
        {
          fromNodeId: myNodeId,
          botId: bot.id,
          botName: bot.name,
          turnPhase: "idle",
          currentActivity: null,
          busy: false,
          at: Date.now(),
        },
        { timeoutMs: 5_000 },
      ).catch(() => {});
    }

    return {
      ok: true,
      status: 200,
      stopped,
      botId: bot.id,
      botName: bot.name,
      authorizedBy: "remote_debug",
    };
  }

  public async handleIncomingRemoteDebugExec(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): Promise<{
    ok: boolean;
    status?: number;
    code?: string;
    error?: string;
    pendingApproval?: boolean;
    cardId?: string;
    message?: string;
    exitCode?: number;
    stdout?: string;
    stderr?: string;
  }> {
    const command = typeof body.command === "string" ? body.command.trim() : "";
    const cwd = typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : undefined;
    if (!command) {
      return { ok: false, status: 400, error: "command is required" };
    }
    const auth = this.authorizeRemoteDebugOp(body, remoteNodeId, {
      opKind: "write",
      scope: "exec",
      summary: `远程执行命令：${command.slice(0, 120)}`,
      pattern: command,
    });
    if (!auth.ok) return auth;

    const shellBin = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
    const shellArgs = process.platform === "win32" ? ["/c", command] : ["-c", command];
    return await new Promise((resolve) => {
      execFile(
        shellBin,
        shellArgs,
        {
          ...(cwd && fs.existsSync(cwd) ? { cwd } : {}),
          timeout: 15_000,
          maxBuffer: 512 * 1024,
        },
        (err, stdout, stderr) => {
          const sanitizeBlock = (raw: string): string =>
            String(raw || "")
              .split(/\r?\n/)
              .map((line) => sanitizeDebugLine(line))
              .join("\n")
              .slice(0, 16_000);
          const exitCode =
            err && typeof (err as NodeJS.ErrnoException & { code?: number | string }).code === "number"
              ? ((err as unknown as { code: number }).code)
              : err
                ? 1
                : 0;
          resolve({
            ok: !err,
            status: 200,
            exitCode,
            stdout: sanitizeBlock(stdout),
            stderr: sanitizeBlock(stderr || (err && !stderr ? err.message : "")),
          });
        },
      );
    });
  }

  public handleIncomingRemoteDebugProcesses(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): {
    ok: boolean;
    status?: number;
    code?: string;
    error?: string;
    pendingApproval?: boolean;
    cardId?: string;
    message?: string;
    killed?: boolean;
    pid?: number;
    processes?: ReturnType<typeof listActiveLocalBotProcesses>;
    serverPid?: number;
    uptimeSec?: number;
  } {
    const isKill = body.action === "kill" || typeof body.pid === "number";
    const targetPid = typeof body.pid === "number" && Number.isInteger(body.pid) ? body.pid : null;
    const auth = this.authorizeRemoteDebugOp(body, remoteNodeId, {
      opKind: isKill ? "write" : "read",
      scope: isKill ? "write" : "read",
      summary: isKill ? `远程终止进程 PID ${targetPid ?? "?"}` : "查看本地 3pace 活跃 Bot 与进程列表",
      pattern: targetPid ? String(targetPid) : undefined,
    });
    if (!auth.ok) return auth;

    const processes = listActiveLocalBotProcesses(this.store);
    if (isKill) {
      if (!targetPid || targetPid <= 0) {
        return { ok: false, status: 400, error: "Valid pid is required" };
      }
      const matched = processes.find((p) => p.pid === targetPid);
      if (!matched) {
        return { ok: false, status: 404, error: `Active 3pace bot process not found for pid=${targetPid}` };
      }
      let killed = false;
      try {
        if (process.platform !== "win32") {
          try {
            process.kill(-targetPid, "SIGTERM");
          } catch {
            process.kill(targetPid, "SIGTERM");
          }
        } else {
          process.kill(targetPid, "SIGTERM");
        }
        killed = true;
      } catch {
        killed = false;
      }
      return { ok: true, status: 200, killed, pid: targetPid };
    }

    return {
      ok: true,
      status: 200,
      processes,
      serverPid: process.pid,
      uptimeSec: Math.round(process.uptime()),
    };
  }

  public handleIncomingRemoteDebugServerLogs(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): {
    ok: boolean;
    status?: number;
    code?: string;
    error?: string;
    pendingApproval?: boolean;
    cardId?: string;
    message?: string;
    serverPid?: number;
    uptimeSec?: number;
    outboxCount?: number;
    receivedCount?: number;
    botLogs?: Array<{ botId: string; botName: string; lines: string[] }>;
  } {
    const auth = this.authorizeRemoteDebugOp(body, remoteNodeId, {
      opKind: "read",
      scope: "read",
      summary: "查看本地 3pace 服务端状态、P2P 队列与近期运行日志",
    });
    if (!auth.ok) return auth;

    const snap = this.store.getSnapshot();
    const botLogs = snap.bots
      .filter((b) => !b.isRemoteFriendBot)
      .slice(0, 10)
      .map((b) => ({
        botId: b.id,
        botName: b.name,
        lines: (getLocalBotRuntimeDebug(this.store, b.id)?.recentTerminalLines ?? []).slice(-30),
      }));

    return {
      ok: true,
      status: 200,
      serverPid: process.pid,
      uptimeSec: Math.round(process.uptime()),
      outboxCount: this.outbox.length,
      receivedCount: this.receivedCount,
      botLogs,
    };
  }

  public handleIncomingRemoteDebugBotReset(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): {
    ok: boolean;
    status?: number;
    code?: string;
    error?: string;
    pendingApproval?: boolean;
    cardId?: string;
    message?: string;
    botId?: string;
    botName?: string;
    clearedSessions?: number;
  } {
    const bot = this.resolveLocalBotForRemoteDebug(body);
    const auth = this.authorizeRemoteDebugOp(body, remoteNodeId, {
      opKind: "write",
      scope: "reset",
      summary: `重置本地 Bot「${bot?.name ?? String(body.botName || body.botId || "未知")}」的 CLI 会话缓存`,
      pattern: bot?.id,
    });
    if (!auth.ok) return auth;
    if (!bot) {
      return { ok: false, status: 404, error: "Local bot not found" };
    }
    const clearedSessions = clearBotCliSessions(this.store, bot.id);
    return {
      ok: true,
      status: 200,
      botId: bot.id,
      botName: bot.name,
      clearedSessions,
    };
  }

  private resolveRemoteBotTargetPeer(botId: string): {
    bot: Bot;
    peerNodeId: string;
    peerUrl?: string | null;
  } | { error: string; status: number } {
    const snap = this.store.getSnapshot();
    const bot = snap.bots.find((b) => b.id === botId);
    if (!bot) return { error: `Bot not found: ${botId}`, status: 404 };
    if (!bot.isRemoteFriendBot) {
      return { error: `Bot ${botId} is not a remote friend bot`, status: 400 };
    }
    const rawOwner = bot.ownerNodeId ? normalizeRawNodeId(bot.ownerNodeId) : "";
    const friend = snap.friends.find(
      (f) =>
        f.id === bot.ownerId ||
        (bot.ownerNodeId && f.irohNodeId === bot.ownerNodeId) ||
        (rawOwner && normalizeRawNodeId(f.irohNodeId) === rawOwner),
    );
    const peerNodeId = friend?.irohNodeId || bot.ownerNodeId || "";
    if (!peerNodeId) {
      return { error: `Remote peer not found for bot ${bot.name}`, status: 502 };
    }
    return {
      bot,
      peerNodeId,
      peerUrl: extractHttpUrl(friend?.note),
    };
  }

  public async fetchRemoteBotRuntime(botId: string): Promise<{
    ok: boolean;
    status: number;
    code?: string;
    error?: string;
    runtime?: RemoteBotRuntimeSnapshot;
  }> {
    const target = this.resolveRemoteBotTargetPeer(botId);
    if ("error" in target) {
      return { ok: false, status: target.status, error: target.error };
    }
    const myNodeId = this.p2p?.getStatus()?.nodeId || this.store.getSnapshot().me.irohNodeId;
    const res = await this.sendPeerRequest(
      target.peerNodeId,
      "/api/p2p/debug/bot-runtime",
      {
        fromNodeId: myNodeId,
        botId: target.bot.id,
        botName: target.bot.name,
      },
      { peerUrl: target.peerUrl, timeoutMs: 8_000 },
    );
    const data = res.data;
    if (data && data.code === "REMOTE_DEBUG_NOT_ALLOWED") {
      return {
        ok: false,
        status: 403,
        code: "REMOTE_DEBUG_NOT_ALLOWED",
        error: String(data.error ?? "对方尚未对你开启远程调试权限"),
      };
    }
    if (!res.ok || !data || data.ok === false) {
      const explicitStatus = typeof data?.status === "number" ? data.status : undefined;
      return {
        ok: false,
        status: explicitStatus ?? (res.transport === "none" ? 502 : 502),
        ...(typeof data?.code === "string" ? { code: data.code } : {}),
        error: String(data?.error ?? res.error ?? "对方节点离线或无法连接"),
      };
    }
    return {
      ok: true,
      status: 200,
      runtime: data.runtime as RemoteBotRuntimeSnapshot,
    };
  }

  public async stopRemoteBotTurn(botId: string): Promise<{
    ok: boolean;
    status: number;
    code?: string;
    error?: string;
    stopped?: boolean;
    botId?: string;
    botName?: string;
  }> {
    const target = this.resolveRemoteBotTargetPeer(botId);
    if ("error" in target) {
      return { ok: false, status: target.status, error: target.error };
    }
    const myNodeId = this.p2p?.getStatus()?.nodeId || this.store.getSnapshot().me.irohNodeId;
    const res = await this.sendPeerRequest(
      target.peerNodeId,
      "/api/p2p/debug/bot-stop",
      {
        fromNodeId: myNodeId,
        botId: target.bot.id,
        botName: target.bot.name,
      },
      { peerUrl: target.peerUrl, timeoutMs: 8_000 },
    );
    const data = res.data;
    if (data && data.code === "REMOTE_DEBUG_NOT_ALLOWED") {
      return {
        ok: false,
        status: 403,
        code: "REMOTE_DEBUG_NOT_ALLOWED",
        error: String(data.error ?? "对方尚未对你开启远程调试权限"),
      };
    }
    if (!res.ok || !data || data.ok === false) {
      const explicitStatus = typeof data?.status === "number" ? data.status : undefined;
      return {
        ok: false,
        status: explicitStatus ?? 502,
        ...(typeof data?.code === "string" ? { code: data.code } : {}),
        error: String(data?.error ?? res.error ?? "对方节点离线或无法连接"),
      };
    }
    // Optimistically reset local mirror of remote bot to idle
    this.store.mutate("p2p_remote_debug_stop_local_sync", (s) => {
      const b = s.bots.find((item) => item.id === target.bot.id);
      if (b) {
        b.busy = false;
        b.turnPhase = "idle";
        b.activeThreadId = null;
        b.currentActivity = null;
      }
    });
    this.lastRemoteStatusAt.delete(target.bot.id);
    return {
      ok: true,
      status: 200,
      stopped: Boolean(data.stopped),
      botId: typeof data.botId === "string" ? data.botId : target.bot.id,
      botName: typeof data.botName === "string" ? data.botName : target.bot.name,
    };
  }

  public async execRemoteBotCommand(
    botId: string,
    opts: { command: string; cwd?: string },
  ): Promise<Record<string, unknown> & { ok: boolean; status: number }> {
    const target = this.resolveRemoteBotTargetPeer(botId);
    if ("error" in target) {
      return { ok: false, status: target.status, error: target.error };
    }
    const myNodeId = this.p2p?.getStatus()?.nodeId || this.store.getSnapshot().me.irohNodeId;
    const res = await this.sendPeerRequest(
      target.peerNodeId,
      "/api/p2p/debug/exec",
      {
        fromNodeId: myNodeId,
        botId: target.bot.id,
        botName: target.bot.name,
        command: opts.command,
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
      },
      { peerUrl: target.peerUrl, timeoutMs: 20_000 },
    );
    const data = res.data;
    if (!data) {
      return { ok: false, status: 502, error: res.error ?? "对方节点离线或无法连接" };
    }
    const status = typeof data.status === "number" ? data.status : data.ok ? 200 : 502;
    return { ...data, ok: Boolean(data.ok), status };
  }

  public async fetchRemoteBotProcesses(
    botId: string,
  ): Promise<Record<string, unknown> & { ok: boolean; status: number }> {
    const target = this.resolveRemoteBotTargetPeer(botId);
    if ("error" in target) {
      return { ok: false, status: target.status, error: target.error };
    }
    const myNodeId = this.p2p?.getStatus()?.nodeId || this.store.getSnapshot().me.irohNodeId;
    const res = await this.sendPeerRequest(
      target.peerNodeId,
      "/api/p2p/debug/processes",
      {
        fromNodeId: myNodeId,
        botId: target.bot.id,
        botName: target.bot.name,
      },
      { peerUrl: target.peerUrl, timeoutMs: 8_000 },
    );
    const data = res.data;
    if (!data) {
      return { ok: false, status: 502, error: res.error ?? "对方节点离线或无法连接" };
    }
    const status = typeof data.status === "number" ? data.status : data.ok ? 200 : 502;
    return { ...data, ok: Boolean(data.ok), status };
  }

  public async killRemoteBotProcess(
    botId: string,
    pid: number,
  ): Promise<Record<string, unknown> & { ok: boolean; status: number }> {
    const target = this.resolveRemoteBotTargetPeer(botId);
    if ("error" in target) {
      return { ok: false, status: target.status, error: target.error };
    }
    const myNodeId = this.p2p?.getStatus()?.nodeId || this.store.getSnapshot().me.irohNodeId;
    const res = await this.sendPeerRequest(
      target.peerNodeId,
      "/api/p2p/debug/processes",
      {
        fromNodeId: myNodeId,
        botId: target.bot.id,
        botName: target.bot.name,
        action: "kill",
        pid,
      },
      { peerUrl: target.peerUrl, timeoutMs: 8_000 },
    );
    const data = res.data;
    if (!data) {
      return { ok: false, status: 502, error: res.error ?? "对方节点离线或无法连接" };
    }
    const status = typeof data.status === "number" ? data.status : data.ok ? 200 : 502;
    return { ...data, ok: Boolean(data.ok), status };
  }

  public async fetchRemoteServerLogs(
    botId: string,
  ): Promise<Record<string, unknown> & { ok: boolean; status: number }> {
    const target = this.resolveRemoteBotTargetPeer(botId);
    if ("error" in target) {
      return { ok: false, status: target.status, error: target.error };
    }
    const myNodeId = this.p2p?.getStatus()?.nodeId || this.store.getSnapshot().me.irohNodeId;
    const res = await this.sendPeerRequest(
      target.peerNodeId,
      "/api/p2p/debug/server-logs",
      {
        fromNodeId: myNodeId,
        botId: target.bot.id,
        botName: target.bot.name,
      },
      { peerUrl: target.peerUrl, timeoutMs: 8_000 },
    );
    const data = res.data;
    if (!data) {
      return { ok: false, status: 502, error: res.error ?? "对方节点离线或无法连接" };
    }
    const status = typeof data.status === "number" ? data.status : data.ok ? 200 : 502;
    return { ...data, ok: Boolean(data.ok), status };
  }

  public async resetRemoteBotSession(
    botId: string,
  ): Promise<Record<string, unknown> & { ok: boolean; status: number }> {
    const target = this.resolveRemoteBotTargetPeer(botId);
    if ("error" in target) {
      return { ok: false, status: target.status, error: target.error };
    }
    const myNodeId = this.p2p?.getStatus()?.nodeId || this.store.getSnapshot().me.irohNodeId;
    const res = await this.sendPeerRequest(
      target.peerNodeId,
      "/api/p2p/debug/bot-reset",
      {
        fromNodeId: myNodeId,
        botId: target.bot.id,
        botName: target.bot.name,
      },
      { peerUrl: target.peerUrl, timeoutMs: 8_000 },
    );
    const data = res.data;
    if (!data) {
      return { ok: false, status: 502, error: res.error ?? "对方节点离线或无法连接" };
    }
    const status = typeof data.status === "number" ? data.status : data.ok ? 200 : 502;
    return { ...data, ok: Boolean(data.ok), status };
  }
}

const VALID_REMOTE_DEBUG_POLICIES = new Set<RemoteDebugPolicy>([
  "off",
  "readonly",
  "write_approve",
  "rw_approve",
  "full",
]);

export function resolveRemoteDebugPolicy(
  snap: {
    me?: {
      remoteDebugPolicies?: Record<string, RemoteDebugPolicy>;
      remoteDebugAllowedFriendIds?: string[];
    };
  },
  friendId: string,
): RemoteDebugPolicy {
  const explicit = snap.me?.remoteDebugPolicies?.[friendId];
  if (explicit && VALID_REMOTE_DEBUG_POLICIES.has(explicit)) {
    return explicit;
  }
  const allowedIds = Array.isArray(snap.me?.remoteDebugAllowedFriendIds)
    ? snap.me!.remoteDebugAllowedFriendIds
    : [];
  return allowedIds.includes(friendId) ? "full" : "off";
}

export function matchesRemoteDebugPermanentRule(
  snap: { me?: { remoteDebugPermanentRules?: RemoteDebugApprovalRule[] } },
  friendId: string,
  opKind: "read" | "write",
  scope: RemoteDebugApprovalRule["scope"],
  detail?: string,
): boolean {
  const rules = Array.isArray(snap.me?.remoteDebugPermanentRules) ? snap.me!.remoteDebugPermanentRules : [];
  for (const rule of rules) {
    if (!rule || rule.friendId !== friendId) continue;
    const scopeMatches = rule.scope === "all" || rule.scope === opKind || rule.scope === scope;
    if (!scopeMatches) continue;
    if (!rule.pattern || rule.pattern === "*") return true;
    if (detail && detail.includes(rule.pattern)) return true;
  }
  return false;
}

const coordinatorsByStore = new WeakMap<ThreePaceStore, P2pSyncCoordinator>();

export function getP2pSyncCoordinator(store: ThreePaceStore, p2p?: IrohP2pEngine): P2pSyncCoordinator {
  let existing = coordinatorsByStore.get(store);
  if (!existing) {
    existing = new P2pSyncCoordinator(store, p2p);
    coordinatorsByStore.set(store, existing);
  } else if (p2p) {
    existing.attachP2pEngine(p2p);
  }
  return existing;
}

export function pushMessageToPeers(
  store: ThreePaceStore,
  threadId: string,
  message: Message,
  p2p?: IrohP2pEngine,
  opts?: { peerNodeIds?: string[]; peerUrls?: Record<string, string>; timeoutMs?: number },
): Promise<PushResult> {
  return getP2pSyncCoordinator(store, p2p).pushMessageToPeers(threadId, message, opts);
}

export function handleIncomingEnvelope(
  store: ThreePaceStore,
  envelope: Partial<P2pMessageEnvelope>,
  p2p?: IrohP2pEngine,
): HandleEnvelopeResult {
  return getP2pSyncCoordinator(store, p2p).handleIncomingEnvelope(envelope);
}

export function pullMissedMessages(
  store: ThreePaceStore,
  peerNodeId: string,
  sinceTs?: number,
  p2p?: IrohP2pEngine,
  opts?: { peerUrl?: string | null; threadIds?: string[]; timeoutMs?: number },
): Promise<PullResult> {
  return getP2pSyncCoordinator(store, p2p).pullMissedMessages(peerNodeId, sinceTs, opts);
}

export function getBotAvatarPayload(store: ThreePaceStore, botId: string, size = 96): BotAvatarPayload | null {
  return getP2pSyncCoordinator(store).getBotAvatarPayload(botId, size);
}

export function syncPeerAvatars(
  store: ThreePaceStore,
  peerNodeId: string,
  botIds?: string[],
  p2p?: IrohP2pEngine,
  opts?: { peerUrl?: string | null; timeoutMs?: number },
): Promise<AvatarSyncResult> {
  return getP2pSyncCoordinator(store, p2p).syncPeerAvatars(peerNodeId, botIds, opts);
}

export function getP2pSyncStatus(store: ThreePaceStore, p2p?: IrohP2pEngine): P2pSyncStatus {
  return getP2pSyncCoordinator(store, p2p).getP2pSyncStatus();
}
