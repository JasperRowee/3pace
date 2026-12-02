import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Bot, ChatAttachment, Friend, Group, Message, Project, ProjectNormDoc } from "@3pace/shared";
import { renderBotAvatarSvg } from "../avatar-svg.ts";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";
import { type IrohP2pEngine, parsePeerCard } from "./iroh.ts";

const MAX_INLINE_ATTACHMENT_BYTES = 2 * 1024 * 1024;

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
  ownerDeviceName?: string;
  avatarShape?: string | null;
  avatarColor?: string | null;
  avatarUrl?: string | null;
  mascotExpression?: Bot["mascotExpression"];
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
  sentAt: number;
  signature: string;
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
}

export interface P2pSyncStatus {
  nodeId: string;
  online: boolean;
  backgroundPullRunning: boolean;
  lastPullAt: number | null;
  deliveredCount: number;
  receivedCount: number;
  deduplicatedCount: number;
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
    memberBotIds: string[];
    normDocs?: ProjectNormDoc[];
  };
  project?: {
    id: string;
    name: string;
    description: string;
    sharedMarkdown: string;
    normDocs?: ProjectNormDoc[];
  } | null;
  botProfiles: P2pBotProfile[];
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

function extractHttpUrl(candidate?: string | null): string | null {
  if (!candidate) return null;
  const trimmed = candidate.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/\/+$/, "");
  const match = trimmed.match(/https?:\/\/[^\s,)]+/i);
  return match ? match[0].replace(/\/+$/, "") : null;
}

function toBotProfile(bot: Bot): P2pBotProfile {
  return {
    id: bot.id,
    name: bot.name,
    title: bot.title,
    ownerId: bot.ownerId,
    ownerName: bot.ownerName,
    ownerDeviceName: bot.ownerDeviceName,
    avatarShape: bot.avatarShape ?? null,
    avatarColor: bot.avatarColor ?? null,
    avatarUrl: bot.avatarUrl ?? null,
    mascotExpression: bot.mascotExpression ?? null,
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
  private readonly avatarCache = new Map<string, BotAvatarPayload>();
  private readonly seenMessageIds = new Set<string>();
  private backgroundTimer: ReturnType<typeof setInterval> | null = null;
  private lastPullAt: number | null = null;
  private deliveredCount = 0;
  private receivedCount = 0;
  private deduplicatedCount = 0;

  constructor(store: ThreePaceStore, p2p?: IrohP2pEngine) {
    this.store = store;
    this.p2p = p2p;
    this.hydrateSeenMessages();
    this.attachIrohHandler();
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
    }
  }

  public forgetPeer(nodeId: string): void {
    const trimmed = (nodeId || "").trim();
    if (!trimmed) return;
    const targetRaw = normalizeRawNodeId(trimmed);
    for (const key of Array.from(this.cursors.keys())) {
      if (key === trimmed || (targetRaw && normalizeRawNodeId(key) === targetRaw)) {
        this.cursors.delete(key);
      }
    }
    for (const key of Array.from(this.peerUrls.keys())) {
      if (key === trimmed || (targetRaw && normalizeRawNodeId(key) === targetRaw)) {
        this.peerUrls.delete(key);
      }
    }
  }

  private hydrateSeenMessages(): void {
    const snap = this.store.getSnapshot();
    for (const msgs of Object.values(snap.messagesByThread)) {
      for (const m of msgs) {
        if (m?.id) this.seenMessageIds.add(m.id);
      }
    }
  }

  private attachIrohHandler(): void {
    if (!this.p2p) return;
    this.p2p.setSyncHandler(async (reqPath, body, remoteNodeId) => {
      if (reqPath === "/api/p2p/friend-request") {
        return this.handleIncomingFriendRequest(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/group-invite") {
        return this.handleIncomingGroupInvite(body, remoteNodeId) as unknown as Record<string, unknown>;
      }
      if (reqPath === "/api/p2p/group-remove") {
        return this.handleIncomingGroupRemove(body, remoteNodeId) as unknown as Record<string, unknown>;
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

  public handleIncomingFriendRequest(
    body: Record<string, unknown>,
    remoteNodeId?: string,
  ): { ok: boolean; accepted?: boolean; nodeId?: string; name?: string; relayUrl?: string | null; directAddrs?: string[]; error?: string } {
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
    const note = typeof body.note === "string" ? body.note.trim() : "";
    const storedNodeId = mergeRelayIntoNodeId(`iroh://${rawId}`, fromRelayUrl, fromDirectAddrs);

    this.p2p?.registerPeer(`iroh://${rawId}`);

    return this.store.mutate("p2p_friend_request_received", (snap, helpers) => {
      const now = Date.now();
      let friend = snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === rawId);
      if (!friend) {
        const id = makeId("fr");
        const dmThreadId = `thr_dm_${id}`;
        friend = {
          id,
          name: fromName,
          note,
          avatarUrl: null,
          irohNodeId: storedNodeId,
          status: "online",
          dmThreadId,
          addedAt: now,
        };
        snap.friends.push(friend);
      } else {
        friend.status = "online";
        friend.irohNodeId = mergeRelayIntoNodeId(friend.irohNodeId || `iroh://${rawId}`, fromRelayUrl, fromDirectAddrs);
        if (fromName && (!friend.name || friend.name === "新联系人" || friend.name === "P2P 好友")) {
          friend.name = fromName;
        }
        if (note && !friend.note) {
          friend.note = note;
        }
      }

      let thread = snap.threads.find((t) => t.id === friend.dmThreadId);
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
          lastMessagePreview: "已添加好友",
          lastMessageAt: now,
        };
        snap.threads.push(thread);
      } else {
        thread.title = friend.name;
      }

      const threadMsgs = (snap.messagesByThread[friend.dmThreadId] ??= []);
      const welcomeText = `${fromName} 添加了你为好友，现在可以开始发消息了`;
      const dedupMsgId = `msg_fr_req_${rawId.slice(0, 24)}`;
      const alreadyHasWelcome = threadMsgs.some(
        (m) => m.id === dedupMsgId || (m.senderUserId === friend.id && m.text === welcomeText),
      );
      if (!alreadyHasWelcome) {
        const msg: Message = {
          id: dedupMsgId,
          threadId: friend.dmThreadId,
          role: "bot",
          senderUserId: friend.id,
          senderName: fromName,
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

      const p2pStatus = this.p2p?.getStatus();
      return {
        ok: true,
        accepted: true,
        nodeId: snap.me.irohNodeId,
        name: snap.me.name,
        relayUrl: p2pStatus?.relayUrl ?? null,
        directAddrs: p2pStatus?.directAddrs ?? [],
      };
    });
  }

  public async sendFriendRequest(
    friend: Friend,
    opts?: { timeoutMs?: number },
  ): Promise<{ ok: boolean; response?: Record<string, unknown>; error?: string }> {
    if (!this.p2p) {
      return { ok: false, error: "Iroh P2P engine is not attached" };
    }
    const parsed = parsePeerCard(friend.irohNodeId);
    if (!parsed.rawNodeId) {
      return { ok: false, error: `Invalid friend nodeId: ${friend.irohNodeId}` };
    }
    const snap = this.store.getSnapshot();
    const status = this.p2p.getStatus();
    const res = await this.p2p.sendJsonToPeer(
      friend.irohNodeId,
      "/api/p2p/friend-request",
      {
        fromNodeId: snap.me.irohNodeId,
        fromName: snap.me.name,
        fromRelayUrl: status.relayUrl,
        fromDirectAddrs: status.directAddrs,
        note: friend.note,
      },
      {
        relayUrl: parsed.relayUrl,
        directAddrs: parsed.directAddrs,
        timeoutMs: opts?.timeoutMs ?? 4_000,
      },
    );

    if (res.ok && res.response?.ok) {
      const remoteName =
        typeof res.response.name === "string" && res.response.name.trim()
          ? res.response.name.trim()
          : null;
      const remoteRelayUrl =
        typeof res.response.relayUrl === "string" && res.response.relayUrl.trim()
          ? res.response.relayUrl.trim()
          : null;
      const remoteDirectAddrs = Array.isArray(res.response.directAddrs)
        ? res.response.directAddrs
            .filter((a): a is string => typeof a === "string" && a.trim().length > 0)
            .map((a) => a.trim())
        : null;
      this.store.mutate("p2p_friend_request_ack", (s) => {
        const target = s.friends.find((f) => f.id === friend.id);
        if (!target) return;
        target.status = "online";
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

    return {
      ok: Boolean(res.ok && res.response?.ok !== false),
      response: res.response,
      error: res.error,
    };
  }

  public async sendGroupInvite(
    group: Group,
    targetFriendIds?: string[],
    opts?: { timeoutMs?: number },
  ): Promise<GroupSyncDispatchResult> {
    const snap = this.store.getSnapshot();
    const status = this.p2p?.getStatus();
    const project = group.projectId ? snap.projects.find((p) => p.id === group.projectId) ?? null : null;

    const payload: P2pGroupInvitePayload = {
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
        memberBotIds: [...group.memberBotIds],
        ...(Array.isArray(group.normDocs) ? { normDocs: group.normDocs } : {}),
      },
      project: project
        ? {
            id: project.id,
            name: project.name,
            description: project.description,
            sharedMarkdown: project.sharedMarkdown,
            ...(Array.isArray(project.normDocs) ? { normDocs: project.normDocs } : {}),
          }
        : null,
      botProfiles: snap.bots.filter((b) => group.memberBotIds.includes(b.id)).map(toBotProfile),
    };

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
  ): { ok: boolean; groupId?: string; threadId?: string; projectId?: string | null; error?: string } {
    const rawInviter = (body.inviter && typeof body.inviter === "object" ? body.inviter : {}) as Record<string, unknown>;
    const rawGroup = (body.group && typeof body.group === "object" ? body.group : null) as Record<string, unknown> | null;
    const rawProject = (body.project && typeof body.project === "object" ? body.project : null) as Record<string, unknown> | null;
    const rawBotProfiles = Array.isArray(body.botProfiles) ? (body.botProfiles as P2pBotProfile[]) : [];

    const groupId = typeof rawGroup?.id === "string" ? rawGroup.id.trim() : "";
    const groupName = typeof rawGroup?.name === "string" ? rawGroup.name.trim() : "";
    if (!rawGroup || !groupId || !groupName) {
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

    return this.store.mutate("p2p_group_invite_received", (snap, helpers) => {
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
        friend.irohNodeId = mergeRelayIntoNodeId(
          friend.irohNodeId || `iroh://${rawId}`,
          inviterRelayUrl,
          inviterDirectAddrs,
        );
        if (inviterName && (!friend.name || friend.name === "新联系人" || friend.name === "P2P 好友")) {
          friend.name = inviterName;
        }
      }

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

          const existingProj = snap.projects.find((p) => p.id === projId);
          if (existingProj) {
            existingProj.name = projName;
            existingProj.description = projDesc;
            existingProj.sharedMarkdown = projSharedMd;
            if (incomingNorms) existingProj.normDocs = incomingNorms;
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

      // 3. Merge shared botProfiles
      for (const profile of rawBotProfiles) {
        if (profile && typeof profile.id === "string" && profile.id.trim()) {
          this.mergeRemoteBotProfileIntoSnapshot(snap, profile);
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

      let group = snap.groups.find((g) => g.id === groupId || g.threadId === groupThreadId);
      if (group) {
        group.name = groupName;
        group.projectId = groupProjectId;
        if (!group.memberFriendIds.includes(friend.id)) {
          group.memberFriendIds.push(friend.id);
        }
        group.memberBotIds = [...new Set([...group.memberBotIds, ...incomingMemberBotIds])];
        if (incomingGroupNorms) {
          group.normDocs = incomingGroupNorms;
        }
      } else {
        group = {
          id: groupId,
          name: groupName,
          projectId: groupProjectId,
          memberFriendIds: [friend.id],
          memberBotIds: incomingMemberBotIds,
          defaultResponder: { kind: "auto" },
          recipientRouting: "auto",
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

      // 5. Append deduplicated welcome message & emit SSE update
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

      return {
        ok: true,
        groupId: group.id,
        threadId: group.threadId,
        projectId: group.projectId ?? null,
      };
    });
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

      const senderFriend = rawId
        ? snap.friends.find((f) => normalizeRawNodeId(f.irohNodeId) === rawId)
        : undefined;

      if (senderFriend) {
        group.memberFriendIds = group.memberFriendIds.filter((id) => id !== senderFriend.id);
      } else {
        group.memberFriendIds = [];
      }

      const thread = snap.threads.find((t) => t.id === group.threadId);
      if (thread && group.memberFriendIds.length === 0) {
        const now = Date.now();
        const noticeText = `你已被移出群聊「${group.name}」，已停止同步`;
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
          thread.lastMessagePreview = noticeText;
          thread.lastMessageAt = now;
          helpers.emitMessage(msg);
        }
      }

      const shouldForgetPeer = Boolean(rawId && !senderFriend);
      return { ok: true, removed: true, groupId, shouldForgetPeer };
    });

    if (outcome.shouldForgetPeer && rawFromInput) {
      this.forgetPeer(rawFromInput);
    }

    return { ok: outcome.ok, removed: outcome.removed, groupId: outcome.groupId };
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
        return {
          ok: res.ok && data.ok !== false,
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

  private buildSignedEnvelope(threadId: string, message: Message, groupId?: string | null): P2pMessageEnvelope {
    const snap = this.store.getSnapshot();
    const fromNodeId = snap.me.irohNodeId || "iroh://local";
    const senderBot = message.senderBotId ? snap.bots.find((b) => b.id === message.senderBotId) : undefined;
    const thread = snap.threads.find((t) => t.id === threadId);
    const threadKind: "friend_dm" | "group" = groupId || thread?.kind === "group" ? "group" : "friend_dm";
    const outboundMessage = this.buildOutboundMessageForP2p(message);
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
      botProfile: senderBot ? toBotProfile(senderBot) : null,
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
      return { ok: true, deduplicated: true, threadId: msg.threadId, message: msg };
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
              dmThreadId,
              addedAt: now,
            };
            snap.friends.push(friend);
          } else if (friend) {
            friend.status = "online";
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
        this.mergeRemoteBotProfileIntoSnapshot(snap, envelope.botProfile);
      }

      const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
      const isFromRemotePeer = !myRawId || !fromRawId || fromRawId !== myRawId;
      const normalizedRole: Message["role"] =
        msg.role === "user" && isFromRemotePeer && msg.senderUserId !== snap.me.id ? "bot" : msg.role;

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
    }
    return result;
  }

  private mergeRemoteBotProfileIntoSnapshot(snap: ReturnType<ThreePaceStore["getSnapshot"]>, profile: P2pBotProfile): boolean {
    const existing = snap.bots.find((b) => b.id === profile.id);
    if (existing) {
      let changed = false;
      if (profile.avatarShape !== undefined && existing.avatarShape !== profile.avatarShape) {
        existing.avatarShape = profile.avatarShape;
        changed = true;
      }
      if (profile.avatarColor !== undefined && existing.avatarColor !== profile.avatarColor) {
        existing.avatarColor = profile.avatarColor;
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
    return false;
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
    const botProfiles = snap.bots.filter((b) => permittedBotIds.has(b.id)).map(toBotProfile);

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
      syncedBots = this.store.mutate("p2p_pull_bot_profiles", (draft) => {
        let count = 0;
        for (const profile of botProfiles) {
          if (this.mergeRemoteBotProfileIntoSnapshot(draft, profile)) count += 1;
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

    cursor.lastSyncAt = Math.max(maxCreatedAt, typeof res.data.serverTime === "number" ? res.data.serverTime : now);
    cursor.lastError = null;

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
          if (payload.avatarShape !== undefined) bot.avatarShape = payload.avatarShape;
          if (payload.avatarColor !== undefined) bot.avatarColor = payload.avatarColor;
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
    this.backgroundTimer = setInterval(() => {
      void this.pullAllKnownPeers();
    }, Math.max(5_000, intervalMs));
    this.backgroundTimer.unref?.();
  }

  public stopBackgroundPullSync(): void {
    if (!this.backgroundTimer) return;
    clearInterval(this.backgroundTimer);
    this.backgroundTimer = null;
  }

  public async pullAllKnownPeers(): Promise<PullResult[]> {
    const snap = this.store.getSnapshot();
    const myRawId = normalizeRawNodeId(snap.me.irohNodeId);
    const peerByRaw = new Map<string, string>();
    for (const f of snap.friends) {
      const nodeId = f.irohNodeId?.trim();
      const rawId = normalizeRawNodeId(nodeId);
      const key = rawId || nodeId;
      if (nodeId && (!myRawId || rawId !== myRawId) && nodeId !== snap.me.irohNodeId) {
        peerByRaw.set(key, nodeId);
      }
    }
    for (const key of this.cursors.keys()) {
      const rawId = normalizeRawNodeId(key);
      const dedupKey = rawId || key;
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
    return {
      nodeId: p2pStatus?.nodeId || snap.me.irohNodeId,
      online: Boolean(p2pStatus?.online ?? snap.me.p2pOnline),
      backgroundPullRunning: Boolean(this.backgroundTimer),
      lastPullAt: this.lastPullAt,
      deliveredCount: this.deliveredCount,
      receivedCount: this.receivedCount,
      deduplicatedCount: this.deduplicatedCount,
      peers: Array.from(this.cursors.values()),
    };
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
