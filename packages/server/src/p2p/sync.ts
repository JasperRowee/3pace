import crypto from "node:crypto";
import type { Bot, Friend, Message } from "@3pace/shared";
import { renderBotAvatarSvg } from "../avatar-svg.ts";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";
import type { IrohP2pEngine } from "./iroh.ts";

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
    const friend = this.store.getSnapshot().friends.find((f) => f.irohNodeId === peerNodeId || f.id === peerNodeId);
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
      const quicRes = await this.p2p.sendJsonToPeer(peerNodeId, reqPath, body, { timeoutMs });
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

  private buildSignedEnvelope(threadId: string, message: Message, groupId?: string | null): P2pMessageEnvelope {
    const snap = this.store.getSnapshot();
    const fromNodeId = snap.me.irohNodeId || "iroh://local";
    const senderBot = message.senderBotId ? snap.bots.find((b) => b.id === message.senderBotId) : undefined;
    const unsigned: Omit<P2pMessageEnvelope, "signature"> = {
      version: 1,
      envelopeId: makeId("env"),
      fromNodeId,
      fromUserId: snap.me.id,
      fromName: snap.me.name,
      threadId,
      groupId: groupId ?? null,
      message,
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

    const seen = new Set<string>();
    const targets: Array<{ peerNodeId: string; peerUrl?: string | null }> = [];
    for (const f of friends) {
      const nodeId = f.irohNodeId?.trim();
      if (!nodeId || nodeId === snap.me.irohNodeId || seen.has(nodeId)) continue;
      seen.add(nodeId);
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

    const result = this.store.mutate("p2p_sync_envelope", (snap, helpers) => {
      const friend = snap.friends.find((f) => f.irohNodeId === fromNodeId);
      let targetThreadId =
        envelope.threadId && snap.threads.some((t) => t.id === envelope.threadId)
          ? envelope.threadId
          : undefined;

      if (!targetThreadId && envelope.groupId) {
        const grp = snap.groups.find((g) => g.id === envelope.groupId);
        if (grp && snap.threads.some((t) => t.id === grp.threadId)) {
          targetThreadId = grp.threadId;
        }
      }
      if (!targetThreadId && friend && snap.threads.some((t) => t.id === friend.dmThreadId)) {
        targetThreadId = friend.dmThreadId;
      }
      if (!targetThreadId) {
        targetThreadId = snap.threads[0]?.id ?? "thr_grp_3pace_dev";
      }

      if (envelope.botProfile) {
        this.mergeRemoteBotProfileIntoSnapshot(snap, envelope.botProfile);
      }

      const normalized: Message = {
        ...msg,
        threadId: targetThreadId,
        senderName: msg.senderName || envelope.fromName || friend?.name || "P2P Peer",
        createdAt: typeof msg.createdAt === "number" && msg.createdAt > 0 ? msg.createdAt : Date.now(),
      };

      const threadMsgs = (snap.messagesByThread[targetThreadId] ??= []);
      if (threadMsgs.some((m) => m.id === normalized.id)) {
        return { ok: true, deduplicated: true, threadId: targetThreadId, message: normalized };
      }

      threadMsgs.push(normalized);
      threadMsgs.sort((a, b) => a.createdAt - b.createdAt);

      const thread = snap.threads.find((t) => t.id === targetThreadId);
      if (thread) {
        thread.hidden = false;
        thread.unreadCount += 1;
        thread.lastMessagePreview = normalized.text || thread.lastMessagePreview;
        thread.lastMessageAt = Math.max(thread.lastMessageAt, normalized.createdAt);
      }

      helpers.emitMessage(normalized);
      return { ok: true, deduplicated: false, threadId: targetThreadId, message: normalized };
    });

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
    const limit = Math.max(1, Math.min(500, opts?.limit ?? 200));
    const allowedThreads = opts?.threadIds && opts.threadIds.length > 0 ? new Set(opts.threadIds) : null;

    const collected: Array<{ threadId: string; groupId: string | null; msg: Message }> = [];
    for (const [threadId, msgs] of Object.entries(snap.messagesByThread)) {
      if (allowedThreads && !allowedThreads.has(threadId)) continue;
      const group = snap.groups.find((g) => g.threadId === threadId);
      for (const msg of msgs) {
        if (msg.createdAt > sinceTs) {
          collected.push({ threadId, groupId: group?.id ?? null, msg });
        }
      }
    }

    collected.sort((a, b) => a.msg.createdAt - b.msg.createdAt);
    const sliced = collected.slice(0, limit);
    const envelopes = sliced.map((item) => this.buildSignedEnvelope(item.threadId, item.msg, item.groupId));
    const botProfiles = snap.bots.map(toBotProfile);

    return {
      ok: true,
      fromNodeId: snap.me.irohNodeId || "iroh://local",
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
    const peerIds = new Set<string>();
    for (const f of snap.friends) {
      if (f.irohNodeId && f.irohNodeId !== snap.me.irohNodeId) {
        peerIds.add(f.irohNodeId);
      }
    }
    for (const key of this.cursors.keys()) {
      if (key !== snap.me.irohNodeId) peerIds.add(key);
    }
    const results: PullResult[] = [];
    for (const peerNodeId of peerIds) {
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
