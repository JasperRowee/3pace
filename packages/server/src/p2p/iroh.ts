import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Message } from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";
import { classifyMessagePushKind, notifyPairedMobiles } from "../runtime/push-notify.ts";

const ALPN_STR = "3pace/http/1";
const ALPN_BYTES = Array.from(Buffer.from(ALPN_STR, "utf8"));

interface IrohEndpointIdLike {
  toString(): string;
}

interface IrohEndpointAddrLike {
  relayUrl(): string | null;
  directAddresses(): string[];
}

interface IrohBiStreamLike {
  recv: { readToEnd(limit: number): Promise<number[]> };
  send: { writeAll(buf: number[]): Promise<void>; finish(): Promise<void> };
}

interface IrohEndpointLike {
  id(): IrohEndpointIdLike;
  addr(): IrohEndpointAddrLike;
  online(): Promise<void>;
  connect?(addr: IrohEndpointAddrLike, alpn: number[]): Promise<IrohConnLike>;
  acceptNext(): Promise<IrohIncomingLike | null>;
  close(): Promise<void>;
  isClosed(): boolean;
}

interface IrohIncomingLike {
  accept(): Promise<{ connect(): Promise<IrohConnLike> }>;
}

interface IrohConnLike {
  remoteId(): IrohEndpointIdLike;
  acceptBi(): Promise<IrohBiStreamLike>;
  openBi?(): Promise<IrohBiStreamLike>;
  close?(errorCode: bigint, reason: number[]): void;
}

interface IrohModuleLike {
  Endpoint: {
    bind(opts?: { secretKey?: number[]; alpns?: number[][] }): Promise<IrohEndpointLike>;
  };
  EndpointId?: {
    fromString(s: string): IrohEndpointIdLike;
  };
  EndpointAddr?: new (
    id: IrohEndpointIdLike,
    relayUrl?: string | null,
    addresses?: string[] | null,
  ) => IrohEndpointAddrLike;
  SecretKey?: {
    generate(): { toBytes(): number[] };
  };
}

export type P2pSyncStreamHandler = (
  reqPath: string,
  body: Record<string, unknown>,
  remoteNodeId: string,
) => Promise<Record<string, unknown> | null> | Record<string, unknown> | null;

export interface P2pSendOptions {
  relayUrl?: string | null;
  directAddrs?: string[];
  timeoutMs?: number;
}

export interface ParsedPeerCard {
  rawNodeId: string;
  relayUrl: string | null;
  directAddrs: string[];
  name: string | null;
}

export interface NormalizedFriendInput extends ParsedPeerCard {
  isFriendQrUri: boolean;
  nodeId: string;
  nodeCard: string;
}

export function buildFriendQrUri(input: {
  nodeId: string;
  name?: string | null;
  shareCard?: string | null;
}): string {
  const rawNodeId = (input.nodeId || "").trim();
  const normalizedNodeId = rawNodeId
    ? rawNodeId.startsWith("iroh://")
      ? rawNodeId
      : `iroh://${rawNodeId}`
    : "";
  const params = new URLSearchParams();
  if (normalizedNodeId) {
    params.set("nodeId", normalizedNodeId);
  }
  const cleanName = typeof input.name === "string" ? input.name.trim() : "";
  if (cleanName) {
    params.set("name", cleanName);
  }
  const cleanCard = typeof input.shareCard === "string" ? input.shareCard.trim() : "";
  if (cleanCard) {
    params.set("card", cleanCard);
  }
  return `threepace://friend?${params.toString()}`;
}

function parsePeerCardInternal(card: string, depth: number): ParsedPeerCard {
  const trimmed = (card || "").trim();
  if (!trimmed || depth > 2) {
    return { rawNodeId: "", relayUrl: null, directAddrs: [], name: null };
  }

  // Support threepace://friend?nodeId=...&name=...&card=...
  if (/^threepace:\/\/friend(?:[/?#]|$)/i.test(trimmed)) {
    const qIdx = trimmed.indexOf("?");
    const query = qIdx >= 0 ? trimmed.slice(qIdx + 1) : "";
    if (!query) {
      return { rawNodeId: "", relayUrl: null, directAddrs: [], name: null };
    }
    try {
      const params = new URLSearchParams(query);
      const cardParam = params.get("card")?.trim() || "";
      const nodeIdParam = params.get("nodeId")?.trim() || "";
      const nameParam = params.get("name")?.trim() || null;
      const relayParam = params.get("relay")?.trim() || null;
      const addrsParam = params.get("addrs")?.trim() || "";
      const extraDirectAddrs = addrsParam
        ? addrsParam
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];

      const inner = cardParam
        ? parsePeerCardInternal(cardParam, depth + 1)
        : nodeIdParam
          ? parsePeerCardInternal(nodeIdParam, depth + 1)
          : { rawNodeId: "", relayUrl: null, directAddrs: [], name: null };

      const fallbackNode = !inner.rawNodeId && nodeIdParam ? parsePeerCardInternal(nodeIdParam, depth + 1) : null;
      const rawNodeId = inner.rawNodeId || fallbackNode?.rawNodeId || "";
      const relayUrl = inner.relayUrl || relayParam || fallbackNode?.relayUrl || null;
      const directAddrs =
        inner.directAddrs.length > 0
          ? inner.directAddrs
          : extraDirectAddrs.length > 0
            ? extraDirectAddrs
            : (fallbackNode?.directAddrs ?? []);
      const name = nameParam || inner.name || fallbackNode?.name || null;

      return { rawNodeId, relayUrl, directAddrs, name };
    } catch {
      return { rawNodeId: "", relayUrl: null, directAddrs: [], name: null };
    }
  }

  const qIdx = trimmed.indexOf("?");
  const head = qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed;
  const query = qIdx >= 0 ? trimmed.slice(qIdx + 1) : "";

  const rawNodeId = head.replace(/^iroh:\/\//i, "").split("/")[0]?.trim() || "";

  let relayUrl: string | null = null;
  let directAddrs: string[] = [];
  let name: string | null = null;

  if (query) {
    try {
      const params = new URLSearchParams(query);
      const relay = params.get("relay")?.trim();
      if (relay) relayUrl = relay;
      const parsedName = params.get("name")?.trim();
      if (parsedName) name = parsedName;
      const addrs = params.get("addrs")?.trim();
      if (addrs) {
        directAddrs = addrs
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
      }
    } catch {
      // ignore malformed query params
    }
  }

  return { rawNodeId, relayUrl, directAddrs, name };
}

export function parsePeerCard(card: string): ParsedPeerCard {
  return parsePeerCardInternal(card, 0);
}

export function normalizeFriendInput(input: string): NormalizedFriendInput {
  const trimmed = (input || "").trim();
  const isFriendQrUri = /^threepace:\/\/friend(?:[/?#]|$)/i.test(trimmed);
  const parsed = parsePeerCard(trimmed);
  if (!parsed.rawNodeId) {
    return {
      isFriendQrUri,
      rawNodeId: "",
      nodeId: "",
      nodeCard: "",
      relayUrl: null,
      directAddrs: [],
      name: parsed.name,
    };
  }
  const nodeId = `iroh://${parsed.rawNodeId}`;
  const parts: string[] = [];
  if (parsed.relayUrl) parts.push(`relay=${encodeURIComponent(parsed.relayUrl)}`);
  if (parsed.directAddrs.length > 0) parts.push(`addrs=${encodeURIComponent(parsed.directAddrs.join(","))}`);
  if (parsed.name) parts.push(`name=${encodeURIComponent(parsed.name)}`);
  const nodeCard = parts.length > 0 ? `${nodeId}?${parts.join("&")}` : nodeId;
  return {
    isFriendQrUri,
    rawNodeId: parsed.rawNodeId,
    nodeId,
    nodeCard,
    relayUrl: parsed.relayUrl,
    directAddrs: parsed.directAddrs,
    name: parsed.name,
  };
}

export interface P2pStatus {
  online: boolean;
  nodeId: string;
  shareCard?: string;
  relayUrl: string | null;
  directAddrs: string[];
  peerCount: number;
  error?: string | null;
}

export class IrohP2pEngine {
  private readonly store: ThreePaceStore;
  private endpoint: IrohEndpointLike | null = null;
  private irohMod: IrohModuleLike | null = null;
  private secretKeyBytes: Buffer | null = null;
  private syncHandler: P2pSyncStreamHandler | null = null;
  private stopped = false;
  private peers = new Set<string>();
  private connPool = new Map<string, IrohConnLike>();
  private lastError: string | null = null;

  constructor(store: ThreePaceStore) {
    this.store = store;
  }

  public setSyncHandler(handler: P2pSyncStreamHandler | null): void {
    this.syncHandler = handler;
  }

  public registerPeer(nodeId: string): void {
    const { rawNodeId } = parsePeerCard(nodeId);
    if (rawNodeId) this.peers.add(`iroh://${rawNodeId}`);
  }

  public signPayload(payload: string): string {
    const key = this.secretKeyBytes ?? Buffer.from(this.store.getSnapshot().me.irohNodeId || "3pace-node", "utf8");
    return crypto.createHmac("sha256", key).update(payload, "utf8").digest("hex");
  }

  public async start(): Promise<void> {
    // Never bind a real network endpoint from tests: a late bind rewrites `me.irohNodeId` mid-test (flaky
    // v042) and reaches the public relays. THREE_PACE_TEST_MODE alone is not enough — whether it is set
    // depends on which test files ran earlier in the same vitest worker.
    if (process.env.THREE_PACE_TEST_MODE === "1" || process.env.VITEST) return;
    try {
      const req = createRequire(import.meta.url);
      let iroh: IrohModuleLike;
      try {
        iroh = req("@number0/iroh") as IrohModuleLike;
      } catch (primaryErr) {
        const primaryMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
        const irohPath = path.resolve(import.meta.dirname, "../../../../dist-native/p2p/node_modules/@number0/iroh/index.js");
        if (!fs.existsSync(irohPath)) {
          this.lastError = `Failed to load @number0/iroh (${primaryMsg}); fallback not found at ${irohPath}`;
          return;
        }
        try {
          iroh = req(irohPath) as IrohModuleLike;
        } catch (fallbackErr) {
          const fallbackMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
          this.lastError = `Failed to load @number0/iroh (${primaryMsg}); fallback at ${irohPath} failed (${fallbackMsg})`;
          return;
        }
      }
      this.irohMod = iroh;
      const keyBytes = this.loadOrCreateSecretKey(iroh);
      this.secretKeyBytes = Buffer.from(keyBytes);
      const ep = await iroh.Endpoint.bind({
        secretKey: keyBytes,
        alpns: [ALPN_BYTES],
      });
      this.endpoint = ep;
      this.lastError = null;
      const nodeId = `iroh://${ep.id().toString()}`;
      this.store.mutate("p2p_online", (snap) => {
        snap.me.irohNodeId = nodeId;
        snap.me.p2pOnline = true;
      });
      void ep.online().catch(() => { /* relay may connect asynchronously */ });
      void this.acceptLoop(ep);
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
    }
  }

  public async sendJsonToPeer(
    peerNodeId: string,
    reqPath: string,
    body: Record<string, unknown>,
    opts: P2pSendOptions = {},
  ): Promise<{ ok: boolean; response?: Record<string, unknown>; error?: string }> {
    if (!this.endpoint || this.endpoint.isClosed() || !this.endpoint.connect || !this.irohMod?.EndpointId || !this.irohMod?.EndpointAddr) {
      return { ok: false, error: "Iroh QUIC endpoint is offline" };
    }
    const parsedCard = parsePeerCard(peerNodeId);
    const rawId = parsedCard.rawNodeId;
    if (!rawId) return { ok: false, error: `Invalid peer nodeId: ${peerNodeId}` };

    const normalizedPeerId = `iroh://${rawId}`;
    let effectiveRelayUrl = opts.relayUrl ?? parsedCard.relayUrl ?? null;
    if (!effectiveRelayUrl) {
      try {
        effectiveRelayUrl = this.endpoint.addr().relayUrl() ?? null;
      } catch {
        effectiveRelayUrl = null;
      }
    }
    const effectiveDirectAddrs =
      opts.directAddrs && opts.directAddrs.length > 0
        ? opts.directAddrs
        : parsedCard.directAddrs.length > 0
          ? parsedCard.directAddrs
          : null;

    const timeoutMs = opts.timeoutMs ?? 8_000;
    const openFreshConn = async (): Promise<IrohConnLike> => {
      const epId = this.irohMod!.EndpointId!.fromString(rawId);
      const addr = new this.irohMod!.EndpointAddr!(epId, effectiveRelayUrl, effectiveDirectAddrs);
      const conn = await this.endpoint!.connect!(addr, ALPN_BYTES);
      if (!conn.openBi) {
        throw new Error("Iroh connection does not expose openBi()");
      }
      this.connPool.set(rawId, conn);
      return conn;
    };

    const sendOverStream = async (bi: IrohBiStreamLike): Promise<{ ok: boolean; response?: Record<string, unknown>; error?: string }> => {
      const payload = JSON.stringify({ path: reqPath, body });
      await bi.send.writeAll(Array.from(Buffer.from(payload, "utf8")));
      await bi.send.finish();
      const respBytes = await bi.recv.readToEnd(16 * 1024 * 1024);
      const respText = Buffer.from(respBytes).toString("utf8").trim();
      const parsed = respText ? (JSON.parse(respText) as Record<string, unknown>) : { ok: true };
      return { ok: true, response: parsed };
    };

    const exec = async (): Promise<{ ok: boolean; response?: Record<string, unknown>; error?: string }> => {
      this.peers.add(normalizedPeerId);
      const cached = this.connPool.get(rawId);
      if (cached?.openBi) {
        try {
          const bi = await cached.openBi();
          return await sendOverStream(bi);
        } catch {
          this.connPool.delete(rawId);
          try { cached.close?.(0n, []); } catch { /* ignore */ }
        }
      }
      const conn = await openFreshConn();
      const bi = await conn.openBi!();
      try {
        return await sendOverStream(bi);
      } catch (err) {
        if (this.connPool.get(rawId) === conn) {
          this.connPool.delete(rawId);
        }
        throw err;
      }
    };

    try {
      return await Promise.race([
        exec(),
        new Promise<{ ok: false; error: string }>((resolve) => {
          const t = setTimeout(() => resolve({ ok: false, error: `Iroh QUIC request timed out after ${timeoutMs}ms` }), timeoutMs);
          t.unref?.();
        }),
      ]);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private loadOrCreateSecretKey(iroh: IrohModuleLike): number[] {
    const keyPath = path.join(this.store.dataDir, "p2p-secret.key");
    if (fs.existsSync(keyPath)) {
      const raw = fs.readFileSync(keyPath);
      if (raw.length === 32) return Array.from(raw);
    }
    const bytes = iroh.SecretKey?.generate ? iroh.SecretKey.generate().toBytes() : Array.from(crypto.randomBytes(32));
    fs.mkdirSync(this.store.dataDir, { recursive: true });
    fs.writeFileSync(keyPath, Buffer.from(bytes), { mode: 0o600 });
    try { fs.chmodSync(keyPath, 0o600); } catch { /* ignore */ }
    return bytes;
  }

  private async acceptLoop(ep: IrohEndpointLike): Promise<void> {
    while (!this.stopped && !ep.isClosed()) {
      try {
        const incoming = await ep.acceptNext();
        if (!incoming) break;
        void this.handleIncoming(incoming);
      } catch {
        if (this.stopped) break;
      }
    }
  }

  private async handleIncoming(incoming: IrohIncomingLike): Promise<void> {
    try {
      const accepting = await incoming.accept();
      const conn = await accepting.connect();
      const remoteNodeId = `iroh://${conn.remoteId().toString()}`;
      this.peers.add(remoteNodeId);
      while (!this.stopped && !this.endpoint?.isClosed()) {
        let bi: IrohBiStreamLike;
        try {
          bi = await conn.acceptBi();
        } catch {
          break;
        }
        void this.handleBiStream(bi, remoteNodeId);
      }
    } catch {
      // ignore individual malformed peer connection
    }
  }

  private async handleBiStream(bi: IrohBiStreamLike, remoteNodeId: string): Promise<void> {
    try {
      const bytes = await bi.recv.readToEnd(16 * 1024 * 1024);
      const text = Buffer.from(bytes).toString("utf8").trim();
      const req = text ? (JSON.parse(text) as { path?: string; body?: Record<string, unknown> }) : {};
      const reqPath = req.path || "/api/p2p/ping";
      const reqBody: Record<string, unknown> = {
        ...(req.body ?? {}),
        fromNodeId: req.body?.fromNodeId ?? remoteNodeId,
      };
      const syncResponse = this.syncHandler ? await this.syncHandler(reqPath, reqBody, remoteNodeId) : null;
      const response = syncResponse ?? this.dispatchP2pJson(reqPath, reqBody);
      await bi.send.writeAll(Array.from(Buffer.from(JSON.stringify(response), "utf8")));
      await bi.send.finish();
    } catch {
      // ignore individual malformed peer stream
    }
  }

  public dispatchP2pJson(reqPath: string, body: Record<string, unknown>): Record<string, unknown> {
    if (reqPath === "/api/p2p/ping") {
      const fromNodeId = typeof body.fromNodeId === "string" ? body.fromNodeId : null;
      if (fromNodeId) this.peers.add(fromNodeId);
      const snap = this.store.getSnapshot();
      return { ok: true, pong: true, nodeId: snap.me.irohNodeId, name: snap.me.name, at: Date.now() };
    }
    if (reqPath === "/api/p2p/message") {
      const fromNodeId = String(body.fromNodeId ?? "iroh://peer");
      const senderName = String(body.senderName ?? "P2P Peer");
      const text = String(body.text ?? "").trim();
      if (!text) return { ok: false, error: "Empty P2P message text" };
      const fromRawId = parsePeerCard(fromNodeId).rawNodeId;
      this.registerPeer(fromNodeId);
      const result = this.store.mutate("p2p_message_received", (snap, helpers) => {
        const friend =
          snap.friends.find((f) => parsePeerCard(f.irohNodeId).rawNodeId === fromRawId && fromRawId !== "") ??
          snap.friends.find((f) => f.irohNodeId === fromNodeId) ??
          snap.friends[0];
        const threadId = typeof body.threadId === "string" && snap.threads.some((t) => t.id === body.threadId)
          ? body.threadId
          : (friend?.dmThreadId ?? snap.threads[0]?.id ?? "thr_grp_3pace_dev");
        const now = Date.now();
        const msg: Message = {
          id: makeId("msg"), threadId, role: "bot",
          senderUserId: friend?.id ?? fromNodeId, senderName: friend?.name ?? senderName,
          kind: "text", text, createdAt: now,
        };
        (snap.messagesByThread[threadId] ??= []).push(msg);
        const thread = snap.threads.find((t) => t.id === threadId);
        if (thread) {
          thread.hidden = false;
          thread.unreadCount += 1;
          thread.lastMessagePreview = text;
          thread.lastMessageAt = now;
        }
        helpers.emitMessage(msg);
        return { ok: true, received: true, message: msg };
      });
      if (result.ok && result.message) {
        const myName = this.store.getSnapshot().me.name;
        void notifyPairedMobiles(
          { kind: classifyMessagePushKind(result.message.text, myName), threadId: result.message.threadId },
          { baseDir: this.store.dataDir },
        ).catch(() => {});
      }
      return result;
    }
    return { ok: false, error: `Unknown P2P path: ${reqPath}` };
  }

  public getStatus(): P2pStatus {
    const snap = this.store.getSnapshot();
    if (!this.endpoint || this.endpoint.isClosed()) {
      return {
        online: false,
        nodeId: snap.me.irohNodeId,
        relayUrl: null,
        directAddrs: [],
        peerCount: this.peers.size,
        error: this.lastError,
      };
    }
    let relayUrl: string | null = null;
    let directAddrs: string[] = [];
    try {
      const addr = this.endpoint.addr();
      relayUrl = addr.relayUrl();
      directAddrs = addr.directAddresses();
    } catch { /* ignore */ }
    const rawId = this.endpoint.id().toString();
    const nodeId = `iroh://${rawId}`;
    const shareParts: string[] = [];
    if (relayUrl) shareParts.push(`relay=${encodeURIComponent(relayUrl)}`);
    const topDirectAddrs = directAddrs.map((a) => a.trim()).filter(Boolean).slice(0, 3);
    if (topDirectAddrs.length > 0) shareParts.push(`addrs=${encodeURIComponent(topDirectAddrs.join(","))}`);
    if (snap.me.name?.trim()) shareParts.push(`name=${encodeURIComponent(snap.me.name.trim())}`);
    const shareCard = shareParts.length > 0 ? `${nodeId}?${shareParts.join("&")}` : nodeId;
    return {
      online: true,
      nodeId,
      shareCard,
      relayUrl,
      directAddrs,
      peerCount: this.peers.size,
    };
  }

  public async stop(): Promise<void> {
    await this.close();
  }

  public async close(): Promise<void> {
    this.stopped = true;
    for (const conn of this.connPool.values()) {
      try { conn.close?.(0n, []); } catch { /* ignore */ }
    }
    this.connPool.clear();
    if (this.endpoint && !this.endpoint.isClosed()) {
      try { await this.endpoint.close(); } catch { /* ignore */ }
    }
    this.endpoint = null;
  }
}
