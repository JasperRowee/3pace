import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const PROACTIVE_STATE_FILENAME = "proactive-engine.json";
export const PROACTIVE_AUDIT_FILENAME = "proactive-audit.jsonl";

const DEFAULT_STALE_AFTER_MS = 6 * 60 * 60 * 1000; // 6 hours
const DEFAULT_QUIET_REVIEW_IDLE_MS = 20 * 60 * 1000; // 20 minutes
const DEFAULT_POLL_FALLBACK_MS = 30 * 60 * 1000; // 30 minutes
const SENT_HASH_RETENTION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const AUDIT_MAX_LINES = 2000;

export type ProactiveLayer = "event" | "checkpoint" | "quiet_review" | "poll_fallback";
export type ProactiveEventKind =
  | "email_received"
  | "task_completed"
  | "task_failed"
  | "approval_required"
  | "deadline_near"
  | "pending_fact"
  | "custom";

export interface ProactiveEvent {
  kind: ProactiveEventKind;
  sourceId: string;
  threadId?: string;
  botId?: string;
  payload?: Record<string, unknown>;
  at: number;
}

export interface ProactiveCandidate {
  id: string;
  layer: ProactiveLayer;
  sourceId: string;
  sourceKind: ProactiveEventKind | "briefing" | "quiet_review";
  threadId?: string;
  title: string;
  body: string;
  /** Hash of the source state when the candidate was created; used for duplicate and stale checks. */
  sourceHash: string;
  createdAt: number;
  staleAfterMs?: number;
}

export type SourceRecheck =
  | { exists: false }
  | { exists: true; resolved?: boolean; actedOn?: boolean; currentHash?: string };

export type SilenceDropReason =
  | "source_missing"
  | "resolved"
  | "acted"
  | "duplicate"
  | "stale"
  | "recheck_error";

export type SilenceGateResult =
  | { send: true; candidate: ProactiveCandidate }
  | { send: false; reason: SilenceDropReason; candidateId: string; audit: ProactiveAuditEntry };

export interface ProactiveAuditEntry {
  at: number;
  candidateId: string;
  layer: ProactiveLayer;
  decision: "sent" | "dropped";
  reason?: SilenceDropReason;
}

export interface ProactiveEngineState {
  version: 1;
  firedCheckpoints: Record<string, number>;
  sentHashes: Record<string, number>;
  lastChatActivityAt: Record<string, number>;
  quietReviewDoneFor: Record<string, number>;
  lastPollAt: number | null;
}

export interface ProactiveEngineDeps {
  dataDir: string;
  recheck: (c: ProactiveCandidate) => SourceRecheck | Promise<SourceRecheck>;
  deliver: (c: ProactiveCandidate) => void | Promise<void>;
  /** Layer 1 -> candidate mapping. Return null to ignore an event. */
  eventToCandidate?: (e: ProactiveEvent) => ProactiveCandidate | null;
  quietReviewIdleMs?: number;
  pollFallbackMs?: number;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries = keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`);
  return `{${entries.join(",")}}`;
}

export function hashProactiveSource(parts: unknown[]): string {
  return crypto.createHash("sha1").update(stableStringify(parts)).digest("hex");
}

function formatLocalDateYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function makeCheckpointKey(slot: string, now: Date): string {
  return `${formatLocalDateYmd(now)}|${slot}`;
}

function createEmptyState(): ProactiveEngineState {
  return {
    version: 1,
    firedCheckpoints: {},
    sentHashes: {},
    lastChatActivityAt: {},
    quietReviewDoneFor: {},
    lastPollAt: null,
  };
}

function normalizeState(raw: unknown): ProactiveEngineState {
  const base = createEmptyState();
  if (!raw || typeof raw !== "object") return base;
  const obj = raw as Partial<ProactiveEngineState>;
  if (obj.version !== 1) return base;

  const sanitizeNumRecord = (rec: unknown): Record<string, number> => {
    const out: Record<string, number> = {};
    if (!rec || typeof rec !== "object") return out;
    for (const [k, v] of Object.entries(rec as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v)) {
        out[k] = v;
      }
    }
    return out;
  };

  return {
    version: 1,
    firedCheckpoints: sanitizeNumRecord(obj.firedCheckpoints),
    sentHashes: sanitizeNumRecord(obj.sentHashes),
    lastChatActivityAt: sanitizeNumRecord(obj.lastChatActivityAt),
    quietReviewDoneFor: sanitizeNumRecord(obj.quietReviewDoneFor),
    lastPollAt:
      typeof obj.lastPollAt === "number" && Number.isFinite(obj.lastPollAt) ? obj.lastPollAt : null,
  };
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  }
}

/**
 * MANDATORY pre-send gate.
 * Order:
 * 1. recheck throws -> recheck_error
 * 2. !exists -> source_missing
 * 3. resolved -> resolved
 * 4. actedOn -> acted
 * 5. sentHashes has `${sourceId}|${currentHash ?? sourceHash}` -> duplicate
 * 6. currentHash differs from sourceHash, or now - createdAt > staleAfterMs -> stale
 */
export async function evaluateSilenceGate(
  candidate: ProactiveCandidate,
  recheckFn: (c: ProactiveCandidate) => SourceRecheck | Promise<SourceRecheck>,
  ctx?: { state?: ProactiveEngineState; now?: number; inFlightDedupeKeys?: ReadonlySet<string> },
): Promise<SilenceGateResult> {
  const now = ctx?.now ?? Date.now();
  const staleAfterMs = candidate.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;

  const drop = (reason: SilenceDropReason): SilenceGateResult => {
    const audit: ProactiveAuditEntry = {
      at: now,
      candidateId: candidate.id,
      layer: candidate.layer,
      decision: "dropped",
      reason,
    };
    return {
      send: false,
      reason,
      candidateId: candidate.id,
      audit,
    };
  };

  let recheck: SourceRecheck;
  try {
    recheck = await recheckFn(candidate);
  } catch {
    return drop("recheck_error");
  }

  if (!recheck || !recheck.exists) {
    return drop("source_missing");
  }
  if (recheck.resolved) {
    return drop("resolved");
  }
  if (recheck.actedOn) {
    return drop("acted");
  }

  const effectiveHash = recheck.currentHash ?? candidate.sourceHash;
  const dedupeKey = `${candidate.sourceId}|${effectiveHash}`;
  if (
    ctx?.inFlightDedupeKeys?.has(dedupeKey) ||
    (ctx?.state?.sentHashes &&
      Object.prototype.hasOwnProperty.call(ctx.state.sentHashes, dedupeKey))
  ) {
    return drop("duplicate");
  }

  if (
    (recheck.currentHash !== undefined && recheck.currentHash !== candidate.sourceHash) ||
    now - candidate.createdAt > staleAfterMs
  ) {
    return drop("stale");
  }

  return { send: true, candidate };
}

function defaultEventToCandidate(e: ProactiveEvent): ProactiveCandidate {
  const title =
    typeof e.payload?.title === "string" && e.payload.title.trim()
      ? e.payload.title.trim()
      : `${e.kind}: ${e.sourceId}`;
  const body =
    typeof e.payload?.body === "string"
      ? e.payload.body
      : typeof e.payload?.summary === "string"
        ? e.payload.summary
        : "";
  return {
    id: `event:${e.sourceId}:`,
    layer: "event",
    sourceId: e.sourceId,
    sourceKind: e.kind,
    ...(e.threadId ? { threadId: e.threadId } : {}),
    title,
    body,
    sourceHash: hashProactiveSource([e.kind, e.sourceId, e.payload ?? null]),
    createdAt: e.at,
  };
}

export class ProactiveEngine {
  private readonly deps: ProactiveEngineDeps;
  private readonly dataDir: string;
  private readonly statePath: string;
  private readonly auditPath: string;
  private readonly quietReviewIdleMs: number;
  private readonly pollFallbackMs: number;
  private state: ProactiveEngineState;
  private auditLineCount: number;
  private readonly inFlightDedupeKeys = new Set<string>();

  constructor(deps: ProactiveEngineDeps) {
    this.deps = deps;
    this.dataDir = path.resolve(deps.dataDir);
    this.statePath = path.join(this.dataDir, PROACTIVE_STATE_FILENAME);
    this.auditPath = path.join(this.dataDir, PROACTIVE_AUDIT_FILENAME);
    this.quietReviewIdleMs = deps.quietReviewIdleMs ?? DEFAULT_QUIET_REVIEW_IDLE_MS;
    this.pollFallbackMs = deps.pollFallbackMs ?? DEFAULT_POLL_FALLBACK_MS;
    this.state = this.loadState();
    this.auditLineCount = this.countExistingAuditLines();
  }

  private loadState(): ProactiveEngineState {
    try {
      if (!fs.existsSync(this.statePath)) {
        return createEmptyState();
      }
      const raw = fs.readFileSync(this.statePath, "utf8");
      return normalizeState(JSON.parse(raw));
    } catch {
      return createEmptyState();
    }
  }

  private saveState(): void {
    writeJsonAtomic(this.statePath, this.state);
  }

  private countExistingAuditLines(): number {
    try {
      if (!fs.existsSync(this.auditPath)) return 0;
      const content = fs.readFileSync(this.auditPath, "utf8");
      if (!content) return 0;
      let count = 0;
      for (let i = 0; i < content.length; i += 1) {
        if (content.charCodeAt(i) === 10) count += 1;
      }
      return count;
    } catch {
      return 0;
    }
  }

  private appendAudit(entry: ProactiveAuditEntry): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.appendFileSync(this.auditPath, `${JSON.stringify(entry)}\n`, "utf8");
      this.auditLineCount += 1;
      if (this.auditLineCount > AUDIT_MAX_LINES) {
        this.rotateAuditLog();
      }
    } catch {
      // Audit logging must never break proactive execution
    }
  }

  private rotateAuditLog(): void {
    try {
      if (!fs.existsSync(this.auditPath)) return;
      const lines = fs
        .readFileSync(this.auditPath, "utf8")
        .split("\n")
        .filter((line) => line.trim().length > 0);
      const kept = lines.slice(-AUDIT_MAX_LINES);
      const tmpPath = `${this.auditPath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpPath, kept.length > 0 ? `${kept.join("\n")}\n` : "", "utf8");
      fs.renameSync(tmpPath, this.auditPath);
      this.auditLineCount = kept.length;
    } catch {
      // ignore rotation errors
    }
  }

  private pruneSentHashes(now: number): void {
    const cutoff = now - SENT_HASH_RETENTION_MS;
    for (const [key, sentAt] of Object.entries(this.state.sentHashes)) {
      if (sentAt < cutoff) {
        delete this.state.sentHashes[key];
      }
    }
  }

  private bumpPollClock(at: number): void {
    if (this.state.lastPollAt === null || at > this.state.lastPollAt) {
      this.state.lastPollAt = at;
      this.saveState();
    }
  }

  /** Layer 1: Event-driven proactive dispatch */
  public async handleEvent(e: ProactiveEvent): Promise<SilenceGateResult | null> {
    this.bumpPollClock(e.at);
    const mapper = this.deps.eventToCandidate ?? defaultEventToCandidate;
    const candidate = mapper(e);
    if (!candidate) return null;
    return this.send(candidate, e.at);
  }

  /**
   * Layer 2: Idempotent checkpoint execution.
   * Returns null if this date+slot has already fired.
   * Marks fired BEFORE build() runs so a crash cannot double-fire.
   */
  public async runCheckpoint(
    slot: string,
    now: Date,
    build: () => ProactiveCandidate[] | Promise<ProactiveCandidate[]>,
  ): Promise<SilenceGateResult[] | null> {
    const key = makeCheckpointKey(slot, now);
    if (Object.prototype.hasOwnProperty.call(this.state.firedCheckpoints, key)) {
      return null;
    }

    const nowMs = now.getTime();
    this.state.firedCheckpoints[key] = nowMs;
    if (this.state.lastPollAt === null || nowMs > this.state.lastPollAt) {
      this.state.lastPollAt = nowMs;
    }
    this.saveState();

    const candidates = await build();
    const results: SilenceGateResult[] = [];
    for (const candidate of candidates) {
      results.push(await this.send(candidate, nowMs));
    }
    return results;
  }

  public hasCheckpointFired(slot: string, now: Date): boolean {
    const key = makeCheckpointKey(slot, now);
    return Object.prototype.hasOwnProperty.call(this.state.firedCheckpoints, key);
  }

  /** Layer 3: Record thread activity to arm quiet review */
  public noteChatActivity(threadId: string, at: number = Date.now()): void {
    if (!threadId) return;
    this.state.lastChatActivityAt[threadId] = at;
    this.saveState();
  }

  /** Layer 3: Fires at most once per idle period per thread. A new noteChatActivity re-arms it. */
  public async runQuietReviews(
    now: number,
    build: (threadId: string) => ProactiveCandidate[] | Promise<ProactiveCandidate[]>,
  ): Promise<SilenceGateResult[]> {
    const results: SilenceGateResult[] = [];
    const entries = Object.entries(this.state.lastChatActivityAt);
    for (const [threadId, lastActivityAt] of entries) {
      if (now - lastActivityAt < this.quietReviewIdleMs) continue;
      if (this.state.quietReviewDoneFor[threadId] === lastActivityAt) continue;

      this.state.quietReviewDoneFor[threadId] = lastActivityAt;
      this.saveState();

      const candidates = await build(threadId);
      for (const candidate of candidates) {
        results.push(await this.send(candidate, now));
      }
    }
    return results;
  }

  /** Fallback poll check. True when the poll should run. */
  public shouldPoll(now: number): boolean {
    if (this.state.lastPollAt === null) return true;
    return now - this.state.lastPollAt >= this.pollFallbackMs;
  }

  public markPolled(now: number): void {
    this.state.lastPollAt = now;
    this.saveState();
  }

  /** The single gated path: reserve in-flight -> gate -> deliver -> record sentHashes -> audit. */
  public async send(c: ProactiveCandidate, now: number = Date.now()): Promise<SilenceGateResult> {
    const dedupeKey = `${c.sourceId}|${c.sourceHash}`;
    if (this.inFlightDedupeKeys.has(dedupeKey)) {
      const audit: ProactiveAuditEntry = {
        at: now,
        candidateId: c.id,
        layer: c.layer,
        decision: "dropped",
        reason: "duplicate",
      };
      this.appendAudit(audit);
      return {
        send: false,
        reason: "duplicate",
        candidateId: c.id,
        audit,
      };
    }

    // Synchronously reserve the dedupe key before any await so concurrent send() calls cannot double-deliver.
    this.inFlightDedupeKeys.add(dedupeKey);
    try {
      const gate = await evaluateSilenceGate(c, this.deps.recheck, {
        state: this.state,
        now,
      });
      if (!gate.send) {
        this.appendAudit(gate.audit);
        return gate;
      }

      if (Object.prototype.hasOwnProperty.call(this.state.sentHashes, dedupeKey)) {
        const audit: ProactiveAuditEntry = {
          at: now,
          candidateId: c.id,
          layer: c.layer,
          decision: "dropped",
          reason: "duplicate",
        };
        this.appendAudit(audit);
        return {
          send: false,
          reason: "duplicate",
          candidateId: c.id,
          audit,
        };
      }

      await this.deps.deliver(c);
      this.state.sentHashes[dedupeKey] = now;
      this.pruneSentHashes(now);
      this.saveState();
      this.appendAudit({
        at: now,
        candidateId: c.id,
        layer: c.layer,
        decision: "sent",
      });
      return gate;
    } finally {
      this.inFlightDedupeKeys.delete(dedupeKey);
    }
  }

  public readAudit(limit?: number): ProactiveAuditEntry[] {
    try {
      if (!fs.existsSync(this.auditPath)) return [];
      const lines = fs
        .readFileSync(this.auditPath, "utf8")
        .split("\n")
        .filter((line) => line.trim().length > 0);
      const entries: ProactiveAuditEntry[] = [];
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line) as ProactiveAuditEntry;
          if (parsed && typeof parsed.candidateId === "string" && typeof parsed.decision === "string") {
            entries.push(parsed);
          }
        } catch {
          // ignore malformed line
        }
      }
      if (typeof limit === "number" && limit > 0 && entries.length > limit) {
        return entries.slice(-limit);
      }
      return entries;
    } catch {
      return [];
    }
  }

  public getState(): ProactiveEngineState {
    return {
      version: this.state.version,
      firedCheckpoints: { ...this.state.firedCheckpoints },
      sentHashes: { ...this.state.sentHashes },
      lastChatActivityAt: { ...this.state.lastChatActivityAt },
      quietReviewDoneFor: { ...this.state.quietReviewDoneFor },
      lastPollAt: this.state.lastPollAt,
    };
  }
}

const registeredEngines = new Map<string, ProactiveEngine>();

export function registerProactiveEngine(dataDir: string, engine: ProactiveEngine | null): void {
  const key = path.resolve(dataDir);
  if (engine === null) {
    registeredEngines.delete(key);
  } else {
    registeredEngines.set(key, engine);
  }
}

export function getProactiveEngine(dataDir: string): ProactiveEngine | null {
  return registeredEngines.get(path.resolve(dataDir)) ?? null;
}

export function emitProactiveEvent(e: Omit<ProactiveEvent, "at"> & { at?: number }): void {
  const fullEvent: ProactiveEvent = {
    ...e,
    at: e.at ?? Date.now(),
  };
  const targets = Array.from(registeredEngines.values());
  if (targets.length === 0) return;
  queueMicrotask(() => {
    for (const engine of targets) {
      void engine.handleEvent(fullEvent).catch(() => {});
    }
  });
}
