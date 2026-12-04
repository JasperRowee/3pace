import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Bot, ChatAttachment, DocItem, Friend, Group, InboxItem, Message, MiniAppItem, NeedsYouItem, Project, ProjectNormDoc } from "@3pace/shared";
import { getEngineStatuses } from "../ai/engines.ts";
import { renderBotAvatarSvg } from "../avatar-svg.ts";
import { dispatchIncomingPeerMessageToLocalBots, type P2pPeerRunContext } from "../chat-engine.ts";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";
import { classifyMessagePushKind, notifyPairedMobiles } from "../runtime/push-notify.ts";
import {
  RemoteControlManager,
  type RemoteControlActionResult,
  type ScreenCaptureResult,
} from "../runtime/remote-control.ts";
import { type IrohP2pEngine, parsePeerCard } from "./iroh.ts";

const REMOTE_CONTROL_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const ALLOWED_P2P_REMOTE_CONTROL_ACTIONS = new Set([
  "click",
  "double_click",
  "right_click",
  "scroll",
  "type",
  "type_text",
  "hotkey",
  "media",
  "media_toggle",
]);

const MAX_INLINE_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const MAX_P2P_ATTACHMENT_BLOB_BYTES = 20 * 1024 * 1024;
const PEER_STALE_MS = 60_000;
const PEER_OFFLINE_FAILURE_THRESHOLD = 2;
const OUTBOX_BACKOFF_MS = [5_000, 15_000, 45_000, 120_000, 300_000] as const;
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
  publicBots: P2pBotProfile[];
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
  };
  project?: {
    id: string;
    name: string;
    description: string;
    sharedMarkdown: string;
    ownerNodeId?: string | null;
    permissions?: Project["permissions"];
    normDocs?: ProjectNormDoc[];
  } | null;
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
    normDocs?: ProjectNormDoc[];
    botIds?: string[];
  };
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
}

export interface P2pProfileUpdatePayload {
  fromNodeId: string;
  name: string;
  bio: string;
  avatarUrl: string | null;
  presence: "online" | "focus" | "busy";
  relayUrl: string | null;
  directAddrs: string[];
  updatedAt: number;
}

function sanitizeDocForP2p(doc: DocItem): Partial<DocItem> {
  return {
    id: doc.id,
    title: doc.title,
    kind: doc.kind,
    ownerId: doc.ownerId,
    ownerName: doc.ownerName,
    projectId: doc.projectId ?? null,
    groupId: doc.groupId ?? null,
    visibility: "shared",
    grants: [],
    content: doc.content,
    ...(doc.sheets ? { sheets: doc.sheets } : {}),
    ...(doc.boardNodes ? { boardNodes: doc.boardNodes } : {}),
    ...(doc.slides ? { slides: doc.slides } : {}),
    createdBy: doc.createdBy,
    createdByBotId: doc.createdByBotId ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function sanitizeMiniAppForP2p(app: MiniAppItem): Partial<MiniAppItem> {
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
    sessionSignedIn: false,
    updatedAt: app.updatedAt,
  };
}

function upsertIncomingDocIntoSnapshot(
  snap: ReturnType<ThreePaceStore["getSnapshot"]>,
  raw: unknown,
  fallbackProjectId: string | null,
  fallbackGroupId: string | null,
  now: number,
): DocItem | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<DocItem>;
  const id = typeof item.id === "string" ? item.id.trim() : "";
  const title = typeof item.title === "string" ? item.title.trim() : "";
  if (!id || !title) return null;

  const validKinds = new Set<DocItem["kind"]>(["doc", "sheet", "board", "slide", "design", "code"]);
  const kind: DocItem["kind"] = validKinds.has(item.kind as DocItem["kind"]) ? (item.kind as DocItem["kind"]) : "doc";
  const projectId = typeof item.projectId === "string" && item.projectId.trim() ? item.projectId.trim() : fallbackProjectId;
  const groupId = typeof item.groupId === "string" && item.groupId.trim() ? item.groupId.trim() : fallbackGroupId;
  const updatedAt = typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : now;

  const existing = snap.docs.find((d) => d.id === id);
  if (existing) {
    existing.title = title;
    existing.kind = kind;
    existing.projectId = projectId;
    existing.groupId = groupId;
    existing.visibility = "shared";
    if (typeof item.content === "string") existing.content = item.content;
    if (Array.isArray(item.sheets)) existing.sheets = item.sheets;
    if (Array.isArray(item.boardNodes)) existing.boardNodes = item.boardNodes;
    if (Array.isArray(item.slides)) existing.slides = item.slides;
    existing.updatedAt = Math.max(existing.updatedAt, updatedAt);
    return existing;
  }

  const created: DocItem = {
    id,
    title,
    kind,
    ownerId: typeof item.ownerId === "string" && item.ownerId.trim() ? item.ownerId.trim() : "remote_peer",
    ownerName: typeof item.ownerName === "string" && item.ownerName.trim() ? item.ownerName.trim() : "P2P 好友",
    projectId,
    groupId,
    visibility: "shared",
    grants: [],
    content: typeof item.content === "string" ? item.content : "",
    ...(Array.isArray(item.sheets) ? { sheets: item.sheets } : {}),
    ...(Array.isArray(item.boardNodes) ? { boardNodes: item.boardNodes } : {}),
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
): MiniAppItem | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<MiniAppItem>;
  const id = typeof item.id === "string" ? item.id.trim() : "";
  const name = typeof item.name === "string" ? item.name.trim() : "";
  if (!id || !name) return null;

  const kind: MiniAppItem["kind"] = item.kind === "html" ? "html" : "url";
  const projectId = typeof item.projectId === "string" && item.projectId.trim() ? item.projectId.trim() : fallbackProjectId;
  const updatedAt = typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : now;

  const existing = snap.miniApps.find((a) => a.id === id);
  if (existing) {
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
    if (typeof item.readDefaultAllow === "boolean") existing.readDefaultAllow = item.readDefaultAllow;
    if (typeof item.writeRequiresConfirmCard === "boolean") existing.writeRequiresConfirmCard = item.writeRequiresConfirmCard;
    if (item.permissions) existing.permissions = { ...item.permissions };
    existing.updatedAt = Math.max(existing.updatedAt, updatedAt);
    return existing;
  }

  const created: MiniAppItem = {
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
    sessionSignedIn: false,
    updatedAt,
  };
  snap.miniApps.push(created);
  return created;
}

export interface P2pGroupRemovePayload {
  fromNodeId: string;
  fromName?: string;
  groupId: string;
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
  private readonly pendingRequestMeta = new Map<string, { bio?: string; note?: string }>();
  private readonly incomingRemoteSessions = new Map<string, IncomingRemoteControlSession>();
  private remoteControlMgr: RemoteControlExecutorLike = new RemoteControlManager();
  private outbox: OutboxEntry[] = [];
  private readonly inFlightOutboxIds = new Set<string>();
  private startupSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private backgroundTimer: ReturnType<typeof setInterval> | null = null;
  private lastPullAt: number | null = null;
  private deliveredCount = 0;
  private receivedCount = 0;
  private deduplicatedCount = 0;

  constructor(store: ThreePaceStore, p2p?: IrohP2pEngine) {
    this.store = store;
    this.p2p = p2p;
    this.loadCursors();
    this.loadOutbox();
    this.hydrateSeenMessages();
    this.hydratePeerHealth();
    this.attachIrohHandler();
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
          body: e.body as Record<string, unknown>,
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

  private enqueueOutbox(params: {
    peerNodeId: string;
    reqPath: string;
    dedupeKey: string;
    body: Record<string, unknown>;
    lastError?: string;
  }): OutboxEntry {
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
    const candidates = this.outbox.filter((entry) => {
      if (this.inFlightOutboxIds.has(entry.id)) return false;
      if (normalizedTarget) {
        return entry.peerRawId === normalizedTarget;
      }
      return entry.nextRetryAt <= now;
    });

    if (candidates.length === 0) {
      return { attempted: 0, delivered: 0, remaining: this.outbox.length };
    }

    let attempted = 0;
    let delivered = 0;
    let dirty = false;
    const deliveredIds = new Set<string>();
    const snap = this.store.getSnapshot();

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
        const res = await this.sendPeerRequest(
          effectivePeerNodeId,
          entry.reqPath,
          entry.body,
          { peerUrl, timeoutMs: 6_000 },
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
          const backoffIdx = Math.min(entry.attempts - 1, OUTBOX_BACKOFF_MS.length - 1);
          entry.nextRetryAt = Date.now() + OUTBOX_BACKOFF_MS[backoffIdx]!;
          dirty = true;
        }
      } catch (err) {
        entry.attempts += 1;
        entry.lastError = err instanceof Error ? err.message : String(err);
        const backoffIdx = Math.min(entry.attempts - 1, OUTBOX_BACKOFF_MS.length - 1);
        entry.nextRetryAt = Date.now() + OUTBOX_BACKOFF_MS[backoffIdx]!;
        dirty = true;
      } finally {
        this.inFlightOutboxIds.delete(entry.id);
      }
    }

    if (deliveredIds.size > 0) {
      this.outbox = this.outbox.filter((e) => !deliveredIds.has(e.id));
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

  public forgetPeer(nodeId: string): void {
    const trimmed = (nodeId || "").trim();
    if (!trimmed) return;
    const targetRaw = normalizeRawNodeId(trimmed);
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
    this.outbox = this.outbox.filter(
      (e) => !(e.peerNodeId === trimmed || (targetRaw && e.peerRawId === targetRaw)),
    );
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
      if (reqPath === "/api/p2p/sync/doc") {
        return this.handleIncomingDocSync(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/sync/miniapp") {
        return this.handleIncomingMiniAppSync(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/attachment-blob") {
        return this.handleIncomingAttachmentBlobRequest(body, remoteNodeId) as unknown as Record<string, unknown>;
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
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const nodeId = status?.nodeId || snap.me.irohNodeId;
    const shareCard = status?.shareCard || nodeId;
    const publicIds = Array.isArray(snap.me.publicBotIds) ? new Set(snap.me.publicBotIds) : null;
    const publicBots = publicIds
      ? snap.bots
          .filter((b) => publicIds.has(b.id))
          .map((b) => toBotProfile(b, nodeId, snap.me.name, collectOwnerAvailableModels(this.store)))
      : [];
    return {
      ok: true,
      nodeId,
      shareCard,
      name: snap.me.name,
      bio: snap.me.bio ?? "",
      avatarUrl: snap.me.avatarUrl ?? null,
      presence: snap.me.presence ?? "online",
      publicBots,
    };
  }

  public async lookupPeerProfile(
    nodeCard: string,
    opts?: { peerUrl?: string | null; timeoutMs?: number },
  ): Promise<Partial<P2pPeerProfilePayload> & { ok: boolean; transport?: "iroh" | "http" | "none"; error?: string; fallbackName?: string | null }> {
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
    return {
      ok: true,
      transport: res.transport,
      nodeId: typeof res.data.nodeId === "string" ? res.data.nodeId : `iroh://${parsed.rawNodeId}`,
      shareCard: typeof res.data.shareCard === "string" ? res.data.shareCard : trimmed,
      name: typeof res.data.name === "string" && res.data.name.trim() ? res.data.name.trim() : (parsed.name || "P2P 好友"),
      bio: typeof res.data.bio === "string" ? res.data.bio : "",
      avatarUrl: typeof res.data.avatarUrl === "string" ? res.data.avatarUrl : null,
      presence:
        res.data.presence === "focus" || res.data.presence === "busy" ? res.data.presence : "online",
      publicBots: Array.isArray(res.data.publicBots) ? (res.data.publicBots as P2pBotProfile[]) : [],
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
    const fromAvatarUrl =
      typeof body.fromAvatarUrl === "string" && body.fromAvatarUrl.trim() ? body.fromAvatarUrl.trim() : null;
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
        return {
          ok: true,
          accepted: true,
          nodeId: snap.me.irohNodeId,
          name: snap.me.name,
          bio: snap.me.bio ?? "",
          avatarUrl: snap.me.avatarUrl ?? null,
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
    const fromAvatarUrl =
      typeof body.fromAvatarUrl === "string" && body.fromAvatarUrl.trim()
        ? body.fromAvatarUrl.trim()
        : typeof body.avatarUrl === "string" && body.avatarUrl.trim()
          ? body.avatarUrl.trim()
          : null;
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
      target.status = isPending ? "pending_out" : "online";
      if (remoteBio) target.bio = remoteBio;
      if (remoteAvatarUrl) target.avatarUrl = remoteAvatarUrl;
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
    opts?: { timeoutMs?: number; greeting?: string },
  ): Promise<{ ok: boolean; response?: Record<string, unknown>; error?: string }> {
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
      greeting,
      fromRelayUrl: status?.relayUrl ?? null,
      fromDirectAddrs: status?.directAddrs ?? [],
      note: friend.note,
    };

    if (!this.p2p) {
      const errMsg = "Iroh P2P engine is not attached";
      this.enqueueOutbox({
        peerNodeId: friend.irohNodeId,
        reqPath: "/api/p2p/friend-request",
        dedupeKey: "friend-request",
        body: payload,
        lastError: errMsg,
      });
      return { ok: false, error: errMsg };
    }

    const res = await this.p2p.sendJsonToPeer(
      friend.irohNodeId,
      "/api/p2p/friend-request",
      payload,
      {
        relayUrl: parsed.relayUrl,
        directAddrs: parsed.directAddrs,
        timeoutMs: opts?.timeoutMs ?? 4_000,
      },
    );

    if (res.ok && res.response?.ok) {
      this.applyFriendRequestAck(friend.id, res.response);
    }

    const ok = Boolean(res.ok && res.response?.ok !== false);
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
      response: res.response,
      error: res.error,
    };
  }

  private buildGroupInvitePayload(
    snap: ReturnType<ThreePaceStore["getSnapshot"]>,
    group: Group,
  ): P2pGroupInvitePayload {
    const status = this.p2p?.getStatus();
    const project = group.projectId ? snap.projects.find((p) => p.id === group.projectId) ?? null : null;

    const sharedDocs = snap.docs
      .filter(
        (d) =>
          (group.projectId && d.projectId === group.projectId) ||
          d.groupId === group.id ||
          (Array.isArray(d.grants) &&
            d.grants.some(
              (g) =>
                (g.targetKind === "project" && group.projectId && g.targetId === group.projectId) ||
                ((g.targetKind as string) === "group" && g.targetId === group.id),
            )),
      )
      .map(sanitizeDocForP2p);

    const sharedMiniApps = group.projectId
      ? snap.miniApps.filter((a) => a.projectId === group.projectId).map(sanitizeMiniAppForP2p)
      : [];

    return {
      inviter: {
        nodeId: snap.me.irohNodeId || status?.nodeId || "iroh://local",
        name: snap.me.name,
        relayUrl: status?.relayUrl ?? null,
        directAddrs: status?.directAddrs ?? [],
      },
      group: {
        id: group.id,
        name: group.name,
        threadId: group.threadId,
        projectId: group.projectId ?? null,
        ownerNodeId: group.ownerNodeId ?? (snap.me.irohNodeId || status?.nodeId || null),
        memberBotIds: [...group.memberBotIds],
        ...(Array.isArray(group.normDocs) ? { normDocs: group.normDocs } : {}),
      },
      project: project
        ? {
            id: project.id,
            name: project.name,
            description: project.description,
            sharedMarkdown: project.sharedMarkdown,
            ownerNodeId: project.ownerNodeId ?? (snap.me.irohNodeId || status?.nodeId || null),
            ...(project.permissions ? { permissions: project.permissions } : {}),
            ...(Array.isArray(project.normDocs) ? { normDocs: project.normDocs } : {}),
          }
        : null,
      botProfiles: snap.bots
        .filter((b) => group.memberBotIds.includes(b.id))
        .map((b) =>
          toBotProfile(b, snap.me.irohNodeId || status?.nodeId, snap.me.name, collectOwnerAvailableModels(this.store)),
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
    const payload = this.buildGroupInvitePayload(snap, group);

    const friendIdList =
      targetFriendIds && targetFriendIds.length > 0 ? targetFriendIds : group.memberFriendIds;
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const seen = new Set<string>();
    const targets: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
    for (const fid of friendIdList) {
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
    const myRawNodeId = normalizeRawNodeId(this.store.getSnapshot().me.irohNodeId);
    if (myRawNodeId && rawId === myRawNodeId) {
      return { ok: false, error: "Ignored self-loopback group-invite" };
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

      // 1. Upsert inviter as a known Friend
      let friend = snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === rawId);
      if (!friend) {
        const id = makeId("fr");
        const dmThreadId = `thr_dm_${id}`;
        friend = {
          id,
          name: inviterName,
          note: "",
          avatarUrl: null,
          irohNodeId: storedNodeId,
          status: "online",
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
            hidden: false,
            unreadCount: 0,
            lastMessagePreview: "已添加好友",
            lastMessageAt: now,
          });
        }
        snap.messagesByThread[dmThreadId] ??= [];
      } else {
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
      }
      this.markPeerOnline(rawFromInput || remoteNodeId || `iroh://${rawId}`, { skipStoreMutation: true });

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

          const incomingProjOwner =
            typeof rawProject.ownerNodeId === "string" && rawProject.ownerNodeId.trim()
              ? rawProject.ownerNodeId.trim()
              : (rawId ? `iroh://${rawId}` : null);
          const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
          const existingProj = snap.projects.find((p) => p.id === projId);
          if (existingProj) {
            existingProj.name = projName;
            existingProj.description = projDesc;
            existingProj.sharedMarkdown = projSharedMd;
            if (incomingNorms) existingProj.normDocs = incomingNorms;
            const existingOwnerRaw = normalizeRawNodeId(existingProj.ownerNodeId ?? "");
            if (!existingOwnerRaw && incomingProjOwner) {
              existingProj.ownerNodeId = incomingProjOwner;
            }
            if (rawProject.permissions && typeof rawProject.permissions === "object" && (!myRawId || existingOwnerRaw !== myRawId)) {
              existingProj.permissions = rawProject.permissions as Project["permissions"];
            }
            if (!existingProj.memberFriendIds.includes(friend.id)) {
              existingProj.memberFriendIds.push(friend.id);
            }
            const mergedBots = [...new Set([...(existingProj.botIds ?? []), ...(existingProj.memberBotIds ?? []), ...incomingMemberBotIds])];
            existingProj.botIds = mergedBots;
            existingProj.memberBotIds = mergedBots;
            existingProj.updatedAt = now;
            upsertedProject = existingProj;
          } else {
            const newProj: Project = {
              id: projId,
              name: projName,
              description: projDesc,
              sharedMarkdown: projSharedMd,
              ownerNodeId: incomingProjOwner,
              ...(rawProject.permissions && typeof rawProject.permissions === "object"
                ? { permissions: rawProject.permissions as Project["permissions"] }
                : {}),
              ...(incomingNorms ? { normDocs: incomingNorms } : {}),
              memberFriendIds: [friend.id],
              botIds: [...incomingMemberBotIds],
              memberBotIds: [...incomingMemberBotIds],
              contentPolicy: { ...DEFAULT_INCOMING_PROJECT_POLICY },
              createdAt: now,
              updatedAt: now,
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

      const incomingGroupOwner =
        typeof rawGroup.ownerNodeId === "string" && rawGroup.ownerNodeId.trim()
          ? rawGroup.ownerNodeId.trim()
          : (rawId ? `iroh://${rawId}` : null);
      let group = snap.groups.find((g) => g.id === groupId || g.threadId === groupThreadId);
      const groupExistedLocally = Boolean(group);
      const wasRemovedByPeer = Boolean(group?.removedByPeer);
      if (group) {
        group.name = groupName;
        group.projectId = groupProjectId;
        if (!normalizeRawNodeId(group.ownerNodeId ?? "") && incomingGroupOwner) {
          group.ownerNodeId = incomingGroupOwner;
        }
        group.removedByPeer = false;
        group.removedAt = undefined;
        if (!group.memberFriendIds.includes(friend.id)) {
          group.memberFriendIds.push(friend.id);
        }
        if (group.memberFriendIds.length > 0) {
          group.defaultResponder = { kind: "mention_only" };
          if (!group.recipientRouting || group.recipientRouting === "auto") {
            group.recipientRouting = "by_member";
          }
        }
        group.memberBotIds = [...new Set([...(group.memberBotIds ?? []), ...incomingMemberBotIds])];
        if (incomingGroupNorms) {
          group.normDocs = incomingGroupNorms;
        }
      } else {
        group = {
          id: groupId,
          name: groupName,
          projectId: groupProjectId,
          ownerNodeId: incomingGroupOwner,
          memberFriendIds: [friend.id],
          memberBotIds: [...incomingMemberBotIds],
          defaultResponder: { kind: "mention_only" },
          recipientRouting: "by_member",
          workflowMode: "chat",
          ...(incomingGroupNorms ? { normDocs: incomingGroupNorms } : {}),
          threadId: groupThreadId,
          createdAt: now,
        };
        snap.groups.push(group);
      }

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

      // 5. Upsert shared project/group docs and sanitized miniApps
      const rawDocs = Array.isArray(body.docs) ? body.docs : [];
      let syncedDocsCount = 0;
      for (const rawDoc of rawDocs) {
        if (upsertIncomingDocIntoSnapshot(snap, rawDoc, group.projectId ?? null, group.id, now)) {
          syncedDocsCount += 1;
        }
      }

      const rawMiniApps = Array.isArray(body.miniApps) ? body.miniApps : [];
      let syncedMiniAppsCount = 0;
      for (const rawApp of rawMiniApps) {
        if (upsertIncomingMiniAppIntoSnapshot(snap, rawApp, group.projectId ?? null, now)) {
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
        (!groupExistedLocally || (wasRemovedByPeer && !opts?.fromReconcile)) && !opts?.suppressInboxIfExisting;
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
    opts?: { timeoutMs?: number },
  ): Promise<GroupSyncDispatchResult> {
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const payload: P2pGroupRemovePayload = {
      fromNodeId: snap.me.irohNodeId || status?.nodeId || "iroh://local",
      fromName: snap.me.name,
      groupId,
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

    const outcome = this.store.mutate("p2p_group_remove_received", (snap, helpers) => {
      const group = snap.groups.find((g) => g.id === groupId);
      if (!group) {
        return { ok: true, removed: false, groupId, shouldForgetPeer: false };
      }

      // Guard: NEVER allow a non-owner remote peer to kick the local owner or dissolve a locally-owned group
      const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
      const parentProject = group.projectId ? snap.projects.find((p) => p.id === group.projectId) : null;
      const groupOwnerRaw = normalizeRawNodeId(group.ownerNodeId ?? "");
      const projectOwnerRaw = normalizeRawNodeId(parentProject?.ownerNodeId ?? "");
      const localOwnsGroup = Boolean(
        myRawId &&
          ((groupOwnerRaw && groupOwnerRaw === myRawId) || (!groupOwnerRaw && projectOwnerRaw && projectOwnerRaw === myRawId)),
      );
      if (localOwnsGroup && (!rawId || rawId !== myRawId)) {
        return {
          ok: false,
          removed: false,
          groupId,
          shouldForgetPeer: false,
          error: "无权移出群主或解散对方拥有的群聊",
        };
      }

      const senderFriend = rawId
        ? snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === rawId)
        : undefined;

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

    return { ok: outcome.ok, removed: outcome.removed, groupId: outcome.groupId };
  }

  private buildProjectInvitePayload(
    snap: ReturnType<ThreePaceStore["getSnapshot"]>,
    project: Project,
  ): P2pProjectInvitePayload {
    const status = this.p2p?.getStatus();
    const myNodeId = snap.me.irohNodeId || status?.nodeId || "iroh://local";

    // Project/team invite only shares project-level bots (plus project-exclusive bots) as a read-only roster;
    // it NEVER bundles or force-joins project groups, and NEVER leaks bots exclusive to other projects.
    const botById = new Map(snap.bots.map((b) => [b.id, b]));
    const rawCandidateIds = new Set<string>([
      ...(project.botIds ?? []),
      ...(project.memberBotIds ?? []),
      ...snap.bots.filter((b) => b.exclusiveProjectId === project.id).map((b) => b.id),
    ]);
    const sharedBotIdSet = new Set<string>();
    for (const botId of rawCandidateIds) {
      const bot = botById.get(botId);
      if (!bot) continue;
      if (bot.exclusiveProjectId && bot.exclusiveProjectId !== project.id) continue;
      sharedBotIdSet.add(botId);
    }

    const sharedDocs = snap.docs
      .filter(
        (d) =>
          (d.projectId === project.id && !d.groupId) ||
          (Array.isArray(d.grants) &&
            d.grants.some((g) => g.targetKind === "project" && g.targetId === project.id)),
      )
      .map(sanitizeDocForP2p);

    const sharedMiniApps = snap.miniApps
      .filter((a) => a.projectId === project.id)
      .map(sanitizeMiniAppForP2p);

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
        ...(project.permissions ? { permissions: project.permissions } : {}),
        ...(Array.isArray(project.normDocs) ? { normDocs: project.normDocs } : {}),
        botIds: Array.from(sharedBotIdSet),
      },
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
    const payload = this.buildProjectInvitePayload(snap, project);

    const friendIdList =
      targetFriendIds && targetFriendIds.length > 0 ? targetFriendIds : project.memberFriendIds;
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const seen = new Set<string>();
    const targets: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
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
      targets.push({ peerNodeId: nodeId, peerUrl: this.resolvePeerHttpUrl(nodeId, friend.note) });
    }

    const results: PushPeerDeliveryResult[] = [];
    let delivered = 0;
    for (const target of targets) {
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
    const myRawNodeId = normalizeRawNodeId(this.store.getSnapshot().me.irohNodeId);
    if (myRawNodeId && rawId === myRawNodeId) {
      return { ok: false, error: "Ignored self-loopback project-invite" };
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

      // 1. Upsert inviter as known Friend
      let friend = snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === rawId);
      if (!friend) {
        const id = makeId("fr");
        const dmThreadId = `thr_dm_${id}`;
        friend = {
          id,
          name: inviterName,
          note: "",
          avatarUrl: inviterAvatarUrl,
          irohNodeId: storedNodeId,
          status: "online",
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
            hidden: false,
            unreadCount: 0,
            lastMessagePreview: "已添加好友",
            lastMessageAt: now,
          });
        }
        snap.messagesByThread[dmThreadId] ??= [];
      } else {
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

      // 3. Upsert Project (metadata + sharedMarkdown + normDocs)
      const projDesc = typeof rawProject.description === "string" ? rawProject.description : "";
      const projSharedMd = typeof rawProject.sharedMarkdown === "string" ? rawProject.sharedMarkdown : "";
      const incomingNorms = Array.isArray(rawProject.normDocs)
        ? sanitizeIncomingNormDocs(rawProject.normDocs, projId, now)
        : undefined;

      const incomingProjOwner =
        typeof rawProject.ownerNodeId === "string" && rawProject.ownerNodeId.trim()
          ? rawProject.ownerNodeId.trim()
          : (rawId ? `iroh://${rawId}` : null);
      const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
      let project = snap.projects.find((p) => p.id === projId);
      const projectExistedLocally = Boolean(project);
      if (project) {
        project.name = projName;
        project.description = projDesc;
        project.sharedMarkdown = projSharedMd;
        if (incomingNorms) project.normDocs = incomingNorms;
        const existingOwnerRaw = normalizeRawNodeId(project.ownerNodeId ?? "");
        if (!existingOwnerRaw && incomingProjOwner) {
          project.ownerNodeId = incomingProjOwner;
        }
        if (rawProject.permissions && typeof rawProject.permissions === "object" && (!myRawId || existingOwnerRaw !== myRawId)) {
          project.permissions = rawProject.permissions as Project["permissions"];
        }
        if (!project.memberFriendIds.includes(friend.id)) {
          project.memberFriendIds.push(friend.id);
        }
        const botById = new Map(snap.bots.map((b) => [b.id, b]));
        const mergedBots = [...new Set([...(project.botIds ?? []), ...(project.memberBotIds ?? []), ...incomingBotIds])].filter(
          (bid) => {
            const bot = botById.get(bid);
            return !bot?.exclusiveProjectId || bot.exclusiveProjectId === projId;
          },
        );
        project.botIds = mergedBots;
        project.memberBotIds = mergedBots;
        project.updatedAt = now;
      } else {
        const mergedBots = Array.from(incomingBotIds);
        project = {
          id: projId,
          name: projName,
          description: projDesc,
          ownerNodeId: incomingProjOwner,
          ...(rawProject.permissions && typeof rawProject.permissions === "object"
            ? { permissions: rawProject.permissions as Project["permissions"] }
            : {}),
          sharedMarkdown: projSharedMd,
          ...(incomingNorms ? { normDocs: incomingNorms } : {}),
          memberFriendIds: [friend.id],
          botIds: mergedBots,
          memberBotIds: mergedBots,
          contentPolicy: { ...DEFAULT_INCOMING_PROJECT_POLICY },
          createdAt: now,
          updatedAt: now,
        };
        snap.projects.push(project);
      }

      // 4. Do NOT auto-create or force-join groups during project invite ("拉你进团队 ≠ 进一个群").
      // Groups are explicitly joined via sendGroupInvite / handleIncomingGroupInvite.
      const syncedGroupIds: string[] = [];

      // 5. Upsert shared project Docs/Sheets & sanitized MiniApps
      const rawDocs = Array.isArray(body.docs) ? body.docs : [];
      let syncedDocsCount = 0;
      for (const rawDoc of rawDocs) {
        if (upsertIncomingDocIntoSnapshot(snap, rawDoc, project.id, null, now)) {
          syncedDocsCount += 1;
        }
      }

      const rawMiniApps = Array.isArray(body.miniApps) ? body.miniApps : [];
      let syncedMiniAppsCount = 0;
      for (const rawApp of rawMiniApps) {
        if (upsertIncomingMiniAppIntoSnapshot(snap, rawApp, project.id, now)) {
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
    opts?: { timeoutMs?: number },
  ): Promise<GroupSyncDispatchResult> {
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const projectGroupIds = snap.groups
      .filter((g) => g.projectId === project.id)
      .map((g) => g.id);

    const payload: P2pProjectRemovePayload = {
      fromNodeId: snap.me.irohNodeId || status?.nodeId || "iroh://local",
      fromName: snap.me.name,
      projectId: project.id,
      projectName: project.name,
      groupIds: projectGroupIds,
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
    const incomingGroupIds = new Set(
      Array.isArray(body.groupIds)
        ? body.groupIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())
        : [],
    );

    const outcome = this.store.mutate("p2p_project_remove_received", (snap, helpers) => {
      const project = snap.projects.find((p) => p.id === projectId);
      const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
      const projOwnerRaw = normalizeRawNodeId(project?.ownerNodeId ?? "");

      // Guard: NEVER allow a non-owner remote peer to remove the local owner or dissolve a locally-owned project
      if (project && myRawId && projOwnerRaw && projOwnerRaw === myRawId && (!rawId || rawId !== myRawId)) {
        return {
          ok: false,
          removed: false,
          projectId,
          affectedGroupIds: [] as string[],
          error: "无权移出团队主人或解散对方拥有的团队",
        };
      }

      const affectedGroups = snap.groups.filter((g) => {
        if (!(g.projectId === projectId || incomingGroupIds.has(g.id))) return false;
        const gOwnerRaw = normalizeRawNodeId(g.ownerNodeId ?? "");
        if (myRawId && gOwnerRaw && gOwnerRaw === myRawId && (!rawId || rawId !== myRawId)) {
          return false;
        }
        return true;
      });
      if (!project && affectedGroups.length === 0) {
        return { ok: true, removed: false, projectId, affectedGroupIds: [] as string[] };
      }

      const senderFriend = rawId
        ? snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === rawId)
        : undefined;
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
      if (body.avatarUrl === null || typeof body.avatarUrl === "string") {
        friend.avatarUrl =
          typeof body.avatarUrl === "string" && body.avatarUrl.trim()
            ? body.avatarUrl.trim()
            : null;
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

  public async pushDocUpdate(
    doc: DocItem,
    opts?: { timeoutMs?: number },
  ): Promise<GroupSyncDispatchResult> {
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const targetFriendIds = new Set<string>();

    if (doc.projectId) {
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
    if (Array.isArray(doc.grants)) {
      for (const grant of doc.grants) {
        if (grant.targetKind === "friend" && grant.targetId) {
          targetFriendIds.add(grant.targetId);
        } else if (grant.targetKind === "project" && grant.targetId) {
          const proj = snap.projects.find((p) => p.id === grant.targetId);
          if (proj) {
            for (const fid of proj.memberFriendIds) targetFriendIds.add(fid);
          }
        }
      }
    }

    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const seen = new Set<string>();
    const targets: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
    for (const fid of targetFriendIds) {
      const friend = snap.friends.find((f) => f.id === fid);
      if (!friend || friend.removedByPeer) continue;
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
      doc: sanitizeDocForP2p(doc),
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
          dedupeKey: `doc-sync:${doc.id}`,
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

  public handleIncomingDocSync(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): { ok: boolean; docId?: string; error?: string } {
    const rawDoc = (body.doc && typeof body.doc === "object" ? body.doc : null) as Partial<DocItem> | null;
    const docId = typeof rawDoc?.id === "string" ? rawDoc.id.trim() : "";
    const title = typeof rawDoc?.title === "string" ? rawDoc.title.trim() : "";
    if (!rawDoc || !docId || !title) {
      return { ok: false, error: "Invalid doc sync payload: missing doc.id or doc.title" };
    }

    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const rawId = normalizeRawNodeId(rawFromInput);

    return this.store.mutate("p2p_doc_synced", (snap) => {
      const friend = rawId
        ? snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === rawId && !f.removedByPeer)
        : undefined;
      const existingDoc = snap.docs.find((d) => d.id === docId);
      if (!friend && !existingDoc) {
        return { ok: false, error: "Rejected doc sync from unknown peer" };
      }
      const upserted = upsertIncomingDocIntoSnapshot(
        snap,
        rawDoc,
        rawDoc.projectId ?? existingDoc?.projectId ?? null,
        rawDoc.groupId ?? existingDoc?.groupId ?? null,
        Date.now(),
      );
      if (!upserted) {
        return { ok: false, error: "Failed to upsert synced doc" };
      }
      if (friend && friend.status !== "pending_in" && friend.status !== "pending_out") {
        friend.status = "online";
        friend.lastSeenAt = Date.now();
        this.markPeerOnline(rawFromInput || remoteNodeId || friend.irohNodeId, { skipStoreMutation: true });
      }
      return { ok: true, docId: upserted.id };
    });
  }

  public async pushMiniAppUpdate(
    miniApp: MiniAppItem,
    opts?: { timeoutMs?: number; threadId?: string | null; shareGlobally?: boolean },
  ): Promise<GroupSyncDispatchResult> {
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const targetFriendIds = new Set<string>();
    let scopedToEntity = false;

    if (miniApp.projectId) {
      scopedToEntity = true;
      const proj = snap.projects.find((p) => p.id === miniApp.projectId);
      if (proj) {
        for (const fid of proj.memberFriendIds) targetFriendIds.add(fid);
      }
      for (const grp of snap.groups) {
        if (grp.projectId === miniApp.projectId) {
          for (const fid of grp.memberFriendIds) targetFriendIds.add(fid);
        }
      }
    }

    const threadId =
      typeof opts?.threadId === "string" && opts.threadId.trim()
        ? opts.threadId.trim()
        : typeof (miniApp as { threadId?: unknown }).threadId === "string"
          ? String((miniApp as { threadId?: string }).threadId).trim()
          : "";
    if (threadId) {
      scopedToEntity = true;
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

    if (!scopedToEntity || opts?.shareGlobally) {
      for (const friend of snap.friends) {
        if (friend.removedByPeer || friend.status === "pending_in" || friend.status === "pending_out") {
          continue;
        }
        targetFriendIds.add(friend.id);
      }
    }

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
      miniApp: sanitizeMiniAppForP2p(miniApp),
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
          dedupeKey: `miniapp-sync:${miniApp.id}`,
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

  public handleIncomingMiniAppSync(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): { ok: boolean; miniAppId?: string; skippedStale?: boolean; error?: string } {
    const rawApp = (body.miniApp && typeof body.miniApp === "object" ? body.miniApp : null) as Partial<MiniAppItem> | null;
    const appId = typeof rawApp?.id === "string" ? rawApp.id.trim() : "";
    const name = typeof rawApp?.name === "string" ? rawApp.name.trim() : "";
    if (!rawApp || !appId || !name) {
      return { ok: false, error: "Invalid miniapp sync payload: missing miniApp.id or miniApp.name" };
    }

    const rawFromInput =
      typeof body.fromNodeId === "string" && body.fromNodeId.trim()
        ? body.fromNodeId.trim()
        : (remoteNodeId ?? "");
    const rawId = normalizeRawNodeId(rawFromInput);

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
      );
      if (!upserted) {
        return { ok: true, miniAppId: existingApp?.id ?? appId, skippedStale: true };
      }
      return { ok: true, miniAppId: upserted.id, skippedStale: false };
    });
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
    const timeoutMs = opts?.timeoutMs ?? 8_000;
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

  private buildOutboundMessageForP2p(message: Message): Message {
    if (!Array.isArray(message.attachments) || message.attachments.length === 0) {
      return message;
    }
    const outboundAttachments: WireAttachment[] = message.attachments.map((raw) => {
      const att = raw as WireAttachment;
      const filePath = att.localPath || att.storagePath;
      const copy: WireAttachment = { ...att };
      delete copy.localPath;
      delete copy.storagePath;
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
            if (buf.length <= MAX_INLINE_ATTACHMENT_BYTES) {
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
      discussionState: group.discussionState ?? null,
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
        { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs },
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
    if ((envelope.threadKind as string | undefined) === "bot_dm") {
      return { ok: false, deduplicated: false, error: "Rejected non-shared thread envelope" };
    }
    const fromNodeId = String(envelope.fromNodeId || "iroh://peer");
    this.p2p?.registerPeer(fromNodeId);
    const cursor = this.ensureCursor(fromNodeId);

    // Fast-path + authoritative store deduplication by message.id
    const currentSnap = this.store.getSnapshot();
    const alreadyExists =
      this.seenMessageIds.has(msg.id) ||
      Object.values(currentSnap.messagesByThread).some((list) => list.some((m) => m.id === msg.id));

    if (alreadyExists) {
      this.seenMessageIds.add(msg.id);
      this.deduplicatedCount += 1;
      cursor.lastSyncAt = Math.max(cursor.lastSyncAt, msg.createdAt || Date.now());
      this.markPeerOnline(fromNodeId);
      // Merge state updates for existing messages (e.g., cancelled/resolved task_card or action_card)
      // and enqueue any missing attachment binaries.
      let mergedThreadId: string | undefined;
      for (const [tid, list] of Object.entries(currentSnap.messagesByThread)) {
        const existingMsg = list.find((m) => m.id === msg.id);
        if (!existingMsg) continue;
        mergedThreadId = tid;
        if (existingMsg.attachments?.length) {
          this.enqueueMissingAttachmentsForMessage(fromNodeId, tid, existingMsg);
        }
        const incomingCardChanged =
          (msg.liveTaskCard && JSON.stringify(msg.liveTaskCard) !== JSON.stringify(existingMsg.liveTaskCard)) ||
          (msg.actionCard && JSON.stringify(msg.actionCard) !== JSON.stringify(existingMsg.actionCard)) ||
          (Boolean(msg.text?.trim()) && !existingMsg.text?.trim());
        if (incomingCardChanged) {
          this.store.mutate("p2p_sync_message_update", (snap, helpers) => {
            const targetList = snap.messagesByThread[tid];
            const target = targetList?.find((m) => m.id === msg.id);
            if (!target) return;
            if (msg.liveTaskCard) target.liveTaskCard = msg.liveTaskCard;
            if (msg.actionCard) target.actionCard = msg.actionCard;
            if (msg.text?.trim() && !target.text?.trim()) target.text = msg.text;
            helpers.emitMessage(target);
          });
        }
        break;
      }
      return { ok: true, deduplicated: true, threadId: mergedThreadId ?? msg.threadId, message: msg };
    }

    const parsedFrom = parsePeerCard(fromNodeId);
    const fromRawId = parsedFrom.rawNodeId;

    const result = this.store.mutate("p2p_sync_envelope", (snap, helpers) => {
      let friend = fromRawId
        ? snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === fromRawId)
        : snap.friends.find((f) => f.irohNodeId === fromNodeId);

      let targetThreadId: string | undefined;

      if (envelope.groupId || envelope.threadKind === "group") {
        const grp = envelope.groupId
          ? snap.groups.find((g) => g.id === envelope.groupId)
          : envelope.threadId
            ? snap.groups.find((g) => g.threadId === envelope.threadId)
            : undefined;
        if (!grp || !snap.threads.some((t) => t.id === grp.threadId && t.kind === "group")) {
          return { ok: false, deduplicated: false, error: "Rejected non-shared thread envelope" };
        }
        targetThreadId = grp.threadId;
      } else {
        if (envelope.threadId) {
          const existingThread = snap.threads.find((t) => t.id === envelope.threadId);
          if (existingThread?.kind === "bot_dm") {
            return { ok: false, deduplicated: false, error: "Rejected non-shared thread envelope" };
          }
          if (existingThread?.kind === "group") {
            targetThreadId = existingThread.id;
          }
        }

        const isFriendDmEnvelope =
          !targetThreadId &&
          (envelope.threadKind === "friend_dm" ||
            Boolean(friend) ||
            (Boolean(envelope.threadId?.startsWith("thr_dm_")) && Boolean(fromRawId)));

        if (isFriendDmEnvelope) {
          const now = Date.now();
          if (!friend && fromRawId) {
            const newId = makeId("fr");
            const dmThreadId = `thr_dm_${newId}`;
            const friendName = envelope.fromName || msg.senderName || parsedFrom.name || "P2P 好友";
            friend = {
              id: newId,
              name: friendName,
              note: "",
              avatarUrl: null,
              irohNodeId: mergeRelayIntoNodeId(`iroh://${fromRawId}`, parsedFrom.relayUrl, parsedFrom.directAddrs),
              status: "online",
              lastSeenAt: now,
              dmThreadId,
              addedAt: now,
            };
            snap.friends.push(friend);
          } else if (friend) {
            friend.status = "online";
            friend.lastSeenAt = now;
            if (parsedFrom.relayUrl || parsedFrom.directAddrs.length > 0) {
              friend.irohNodeId = mergeRelayIntoNodeId(
                friend.irohNodeId || `iroh://${fromRawId}`,
                parsedFrom.relayUrl,
                parsedFrom.directAddrs,
              );
            }
          }

          if (friend) {
            let dmThread = snap.threads.find((t) => t.id === friend!.dmThreadId);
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
          }
        }
      }

      const resolvedThread = targetThreadId ? snap.threads.find((t) => t.id === targetThreadId) : undefined;
      if (!resolvedThread || (resolvedThread.kind !== "friend_dm" && resolvedThread.kind !== "group")) {
        return { ok: false, deduplicated: false, error: "Rejected non-shared thread envelope" };
      }

      if (envelope.botProfile) {
        this.mergeRemoteBotProfileIntoSnapshot(
          snap,
          envelope.botProfile,
          fromRawId || fromNodeId,
          envelope.fromName || friend?.name,
        );
      }

      const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
      const isFromRemotePeer = !myRawId || !fromRawId || fromRawId !== myRawId;
      const isRemoteHuman = msg.role === "user" && isFromRemotePeer && msg.senderUserId !== snap.me.id;
      const normalizedRole: Message["role"] = isRemoteHuman ? "bot" : msg.role;

      const hydratedAttachments = this.hydrateIncomingAttachments(msg.attachments);
      const normalized: Message = {
        ...msg,
        ...(hydratedAttachments ? { attachments: hydratedAttachments } : {}),
        threadId: resolvedThread.id,
        role: normalizedRole,
        senderUserId:
          normalizedRole !== "user" && !msg.senderBotId
            ? (friend?.id ?? msg.senderUserId ?? fromNodeId)
            : msg.senderUserId,
        senderName: msg.senderName || envelope.fromName || friend?.name || "P2P Peer",
        ...(isRemoteHuman
          ? {
              isRemoteFriend: true,
              senderFriendId: friend?.id ?? fromRawId,
              senderAvatarUrl: friend?.avatarUrl ?? msg.senderAvatarUrl ?? null,
              senderBotId: undefined,
            }
          : {}),
        createdAt: typeof msg.createdAt === "number" && msg.createdAt > 0 ? msg.createdAt : Date.now(),
      };

      const threadMsgs = (snap.messagesByThread[resolvedThread.id] ??= []);
      if (threadMsgs.some((m) => m.id === normalized.id)) {
        return { ok: true, deduplicated: true, threadId: resolvedThread.id, message: normalized };
      }

      threadMsgs.push(normalized);
      threadMsgs.sort((a, b) => a.createdAt - b.createdAt);

      resolvedThread.hidden = false;
      resolvedThread.unreadCount += 1;
      resolvedThread.lastMessagePreview =
        normalized.text ||
        (normalized.attachments?.length ? `[附件] ${normalized.attachments[0]!.name}` : resolvedThread.lastMessagePreview);
      resolvedThread.lastMessageAt = Math.max(resolvedThread.lastMessageAt, normalized.createdAt);

      if (friend && !friend.removedByPeer && friend.status !== "pending_in" && friend.status !== "pending_out") {
        friend.status = "online";
        friend.lastSeenAt = Date.now();
        this.markPeerOnline(fromNodeId, { skipStoreMutation: true });
      }

      helpers.emitMessage(normalized);
      return { ok: true, deduplicated: false, threadId: resolvedThread.id, message: normalized };
    });

    if (!result.ok) {
      return result;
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
        void Promise.resolve()
          .then(() => {
            dispatchIncomingPeerMessageToLocalBots(
              this.store,
              incomingThreadId,
              incomingMessage,
              undefined,
              incomingPeerRunContext,
            );
          })
          .catch(() => {});
      }
      const myName = this.store.getSnapshot().me.name;
      void notifyPairedMobiles(
        { kind: classifyMessagePushKind(result.message?.text, myName), threadId: result.threadId },
        { baseDir: this.store.dataDir },
      ).catch(() => {});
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
      let changed = false;
      if (existing.isRemoteFriendBot === true) {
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
      if (resolvedOwnerNodeId && existing.isRemoteFriendBot === true && existing.ownerNodeId !== resolvedOwnerNodeId) {
        existing.ownerNodeId = resolvedOwnerNodeId;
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

    if (!friend) {
      return emptyPayload();
    }

    if (!friend.removedByPeer && friend.status !== "pending_in" && friend.status !== "pending_out") {
      this.markPeerOnline(rawFromNodeId);
    }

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
    const snap = this.store.getSnapshot();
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

    const latestSnap = this.store.getSnapshot();
    const friend = rawId
      ? latestSnap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === rawId && !f.removedByPeer)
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

    if (friend.status !== "pending_in" && friend.status !== "pending_out") {
      this.markPeerOnline(rawFromInput || remoteNodeId || friend.irohNodeId);
    }

    // ONLY include groups where the requesting peer is explicitly a member (never leak unrelated project groups or nameless groups)
    const sharedGroupsRaw = latestSnap.groups.filter(
      (g) => !g.removedByPeer && g.memberFriendIds.includes(friend.id) && Boolean(g.name && g.name.trim()) && g.name.trim() !== "协作群",
    );
    const groups = sharedGroupsRaw.map((g) => this.buildGroupInvitePayload(latestSnap, g));

    const sharedProjectsRaw = latestSnap.projects.filter((p) => p.memberFriendIds.includes(friend.id));
    const projects = sharedProjectsRaw.map((p) => this.buildProjectInvitePayload(latestSnap, p));

    const permittedProjectIds = new Set<string>(sharedProjectsRaw.map((p) => p.id));
    for (const g of sharedGroupsRaw) {
      if (g.projectId) permittedProjectIds.add(g.projectId);
    }
    const miniApps = latestSnap.miniApps
      .filter((a) => {
        const visible = !a.projectId || permittedProjectIds.has(a.projectId);
        if (!visible) return false;
        if (sinceTs > 0 && typeof a.updatedAt === "number" && a.updatedAt <= sinceTs) return false;
        return true;
      })
      .map(sanitizeMiniAppForP2p);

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
    const snap = this.store.getSnapshot();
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
      { peerUrl: cursor.peerUrl, timeoutMs: opts?.timeoutMs ?? 8_000 },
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
    for (const projPayload of rawProjects) {
      const r = this.handleIncomingProjectInvite(projPayload, peerNodeId, { fromReconcile: true });
      if (r.ok) syncedProjects += 1;
    }

    // 3. Idempotently upsert shared groups (without re-notifying existing groups)
    const rawGroups = Array.isArray(res.data.groups) ? (res.data.groups as Array<Record<string, unknown>>) : [];
    let syncedGroups = 0;
    for (const grpPayload of rawGroups) {
      const r = this.handleIncomingGroupInvite(grpPayload, peerNodeId, { fromReconcile: true });
      if (r.ok) syncedGroups += 1;
    }

    // 3b. Idempotently upsert updated MiniApps (LWW by updatedAt)
    const rawMiniApps = Array.isArray(res.data.miniApps) ? (res.data.miniApps as Array<Record<string, unknown>>) : [];
    let syncedMiniApps = 0;
    if (rawMiniApps.length > 0) {
      syncedMiniApps = this.store.mutate("p2p_reconcile_miniapps", (draft) => {
        let count = 0;
        const ts = Date.now();
        for (const rawApp of rawMiniApps) {
          const fallbackProj =
            rawApp && typeof rawApp === "object" && typeof rawApp.projectId === "string"
              ? rawApp.projectId
              : null;
          if (upsertIncomingMiniAppIntoSnapshot(draft, rawApp, fallbackProj, ts)) {
            count += 1;
          }
        }
        return count;
      });
    }

    // 4. Merge botProfiles
    const botProfiles = Array.isArray(res.data.botProfiles) ? (res.data.botProfiles as P2pBotProfile[]) : [];
    let syncedBots = 0;
    if (botProfiles.length > 0) {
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

    // 5b. Catch up any missing attachment binaries from shared threads with this peer
    const peerRawId = normalizeRawNodeId(peerNodeId);
    const postSnap = this.store.getSnapshot();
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
    const snap = this.store.getSnapshot();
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
    const snap = this.store.getSnapshot();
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
    const targetIds =
      botIds && botIds.length > 0
        ? botIds
        : this.store
            .getSnapshot()
            .bots.filter((b) => b.ownerId !== this.store.getSnapshot().me.id)
            .map((b) => b.id);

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
        if (bot) {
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

  public startBackgroundPullSync(intervalMs = 30_000): void {
    if (process.env.THREE_PACE_TEST_MODE === "1") return;
    if (this.backgroundTimer) return;
    if (!this.startupSyncTimer) {
      this.startupSyncTimer = setTimeout(() => {
        this.startupSyncTimer = null;
        void this.flushOutbox()
          .then(() => this.reconcileAllPeers({ isStartup: true }))
          .catch(() => {});
      }, 2_000);
      this.startupSyncTimer.unref?.();
    }
    this.backgroundTimer = setInterval(() => {
      void this.flushOutbox()
        .then(() => this.reconcileAllPeers())
        .catch(() => {});
    }, Math.max(5_000, intervalMs));
    this.backgroundTimer.unref?.();
  }

  public stopBackgroundPullSync(): void {
    if (this.startupSyncTimer) {
      clearTimeout(this.startupSyncTimer);
      this.startupSyncTimer = null;
    }
    if (!this.backgroundTimer) return;
    clearInterval(this.backgroundTimer);
    this.backgroundTimer = null;
  }

  public async pullAllKnownPeers(): Promise<PullResult[]> {
    const snap = this.store.getSnapshot();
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
        error: "仅允许已添加的好友发起远程控制请求",
      };
    }

    const policy = friend.remoteControlPolicy ?? "off";
    if (policy === "off") {
      return {
        ok: false,
        status: "disabled",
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
      return { ok: false, status: "ended", error: "Missing sessionId" };
    }
    const session = this.incomingRemoteSessions.get(sessionId);
    if (!session) {
      return { ok: false, sessionId, status: "ended", error: "Remote control session not found" };
    }
    const effectiveNodeId = (remoteNodeId || (typeof body.fromNodeId === "string" ? body.fromNodeId : "")).trim();
    if (effectiveNodeId && !this.matchesRemoteSessionSender(session, effectiveNodeId)) {
      return { ok: false, sessionId, status: "ended", error: "Session does not belong to caller" };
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
    if (!friend || (friend.remoteControlPolicy ?? "off") === "off") {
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

    try {
      const shot = await this.remoteControlMgr.captureScreen({
        maxWidth: Number.isFinite(widthNum) && widthNum > 0 ? widthNum : 960,
        scale: Number.isFinite(scaleNum) && scaleNum > 0 ? scaleNum : undefined,
        display: Number.isInteger(displayNum) && displayNum >= 1 ? displayNum : undefined,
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
    return res as unknown as Record<string, unknown>;
  }

  public handleIncomingRemoteControlEnd(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): { ok: boolean; sessionId?: string; status: "ended"; error?: string } {
    this.pruneExpiredRemoteSessions();
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (!sessionId) {
      return { ok: false, status: "ended", error: "Missing sessionId" };
    }
    const session = this.incomingRemoteSessions.get(sessionId);
    if (!session) {
      return { ok: true, sessionId, status: "ended" };
    }
    const effectiveNodeId = (remoteNodeId || (typeof body.fromNodeId === "string" ? body.fromNodeId : "")).trim();
    if (effectiveNodeId && !this.matchesRemoteSessionSender(session, effectiveNodeId)) {
      return { ok: false, sessionId, status: "ended", error: "Session does not belong to caller" };
    }
    session.status = "ended";
    session.lastActivityAt = Date.now();
    this.store.mutate("remote_control_session_ended", (draft) => {
      draft.needsYou = draft.needsYou.filter(
        (item) => !(item.kind === "remote_control" && item.remoteSessionId === sessionId),
      );
    });
    return { ok: true, sessionId, status: "ended" };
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
    opts: { sessionId: string; width?: number; scale?: number; display?: number },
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
      },
      { peerUrl: extractHttpUrl(resolved.friend.note), timeoutMs: 12_000 },
    );
    if (res.data) return res.data;
    return { ok: false, error: res.error ?? "获取好友屏幕失败" };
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
