import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const PENDING_LEDGER_FILENAME = "pending-ledger.json";

export type PendingStatus = "open" | "waiting" | "snoozed" | "done" | "expired";
export type PendingExpiryPolicy = "none" | "ttl" | "deadline";
export type PendingRemindCondition = "on_new_fact" | "checkpoint";

export interface PendingItem {
  id: string;
  threadId: string;
  botId: string;
  title: string;
  status: PendingStatus;
  expiryPolicy: PendingExpiryPolicy;
  expiresAt?: number;
  remindCondition: PendingRemindCondition;
  lastFactHash?: string;
  nudgedOnce: boolean;
  updatedAt: number;
}

export interface PendingLedgerFile {
  version: 1;
  items: PendingItem[];
}

export type NudgeDecision =
  | { nudge: true; item: PendingItem }
  | {
      nudge: false;
      reason: "terminal" | "snoozed" | "already_nudged_no_new_fact" | "expired" | "not_checkpoint";
    };

export function hashPendingFact(fact: string): string {
  const normalized = fact.trim().replace(/\s+/g, " ");
  return crypto.createHash("sha1").update(normalized, "utf8").digest("hex");
}

function generatePendingId(now: number): string {
  const rand5 = crypto.randomBytes(4).toString("base64url").replace(/[^A-Za-z0-9]/g, "").slice(0, 5).toLowerCase() || "00000";
  return `pend_${now.toString(36)}_${rand5}`;
}

export class PendingLedger {
  readonly filePath: string;
  private items = new Map<string, PendingItem>();

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, PENDING_LEDGER_FILENAME);
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    this.items.clear();
    if (!fs.existsSync(this.filePath)) {
      return;
    }
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PendingLedgerFile> | null;
      if (!parsed || typeof parsed !== "object" || parsed.version !== 1 || !Array.isArray(parsed.items)) {
        throw new Error("Invalid pending ledger schema");
      }
      for (const item of parsed.items) {
        if (item && typeof item === "object" && typeof item.id === "string" && item.id.trim()) {
          this.items.set(item.id, { ...item });
        }
      }
    } catch {
      try {
        const corruptPath = `${this.filePath}.corrupt-${Date.now()}`;
        fs.renameSync(this.filePath, corruptPath);
      } catch {
        // Ignore rename failure if file vanished concurrently
      }
      this.items.clear();
    }
  }

  private persist(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const payload: PendingLedgerFile = {
      version: 1,
      items: Array.from(this.items.values()),
    };
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
  }

  list(filter?: { threadId?: string; botId?: string; statuses?: PendingStatus[] }): PendingItem[] {
    const statusSet = filter?.statuses ? new Set(filter.statuses) : null;
    const out: PendingItem[] = [];
    for (const item of this.items.values()) {
      if (filter?.threadId !== undefined && item.threadId !== filter.threadId) continue;
      if (filter?.botId !== undefined && item.botId !== filter.botId) continue;
      if (statusSet && !statusSet.has(item.status)) continue;
      out.push({ ...item });
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
    return out;
  }

  get(id: string): PendingItem | null {
    const found = this.items.get(id);
    return found ? { ...found } : null;
  }

  upsert(
    input: Omit<PendingItem, "id" | "updatedAt" | "nudgedOnce"> & { id?: string; nudgedOnce?: boolean },
    now: number = Date.now(),
  ): PendingItem {
    if (input.expiryPolicy !== "none" && (typeof input.expiresAt !== "number" || !Number.isFinite(input.expiresAt))) {
      throw new Error(`PendingItem with expiryPolicy="${input.expiryPolicy}" requires a finite expiresAt timestamp`);
    }
    const existing = input.id ? this.items.get(input.id) : undefined;
    const id = existing?.id ?? input.id ?? generatePendingId(now);
    const next: PendingItem = {
      id,
      threadId: input.threadId,
      botId: input.botId,
      title: input.title,
      status: input.status,
      expiryPolicy: input.expiryPolicy,
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
      remindCondition: input.remindCondition,
      ...(input.lastFactHash !== undefined
        ? { lastFactHash: input.lastFactHash }
        : existing?.lastFactHash !== undefined
          ? { lastFactHash: existing.lastFactHash }
          : {}),
      nudgedOnce: input.nudgedOnce ?? existing?.nudgedOnce ?? false,
      updatedAt: now,
    };
    this.items.set(id, next);
    this.persist();
    return { ...next };
  }

  setStatus(id: string, status: PendingStatus, now: number = Date.now()): PendingItem | null {
    const item = this.items.get(id);
    if (!item) return null;
    item.status = status;
    item.updatedAt = now;
    this.persist();
    return { ...item };
  }

  /** A new fact resets nudgedOnce only if its hash differs from lastFactHash. */
  recordFact(id: string, fact: string, now: number = Date.now()): { item: PendingItem; isNew: boolean } | null {
    const item = this.items.get(id);
    if (!item) return null;
    const factHash = hashPendingFact(fact);
    const isNew = item.lastFactHash !== factHash;
    if (isNew) {
      item.lastFactHash = factHash;
      item.nudgedOnce = false;
      item.updatedAt = now;
      this.persist();
    }
    return { item: { ...item }, isNew };
  }

  /** Pure decision; does not mutate. */
  evaluateNudge(id: string, ctx: { trigger: "new_fact" | "checkpoint"; now?: number }): NudgeDecision {
    const item = this.items.get(id);
    if (!item) {
      return { nudge: false, reason: "terminal" };
    }
    const now = ctx.now ?? Date.now();
    if (item.status === "done" || item.status === "expired") {
      return { nudge: false, reason: "terminal" };
    }
    if (item.status === "snoozed") {
      return { nudge: false, reason: "snoozed" };
    }
    if (typeof item.expiresAt === "number" && item.expiresAt <= now) {
      return { nudge: false, reason: "expired" };
    }
    if (item.remindCondition === "checkpoint" && ctx.trigger !== "checkpoint") {
      return { nudge: false, reason: "not_checkpoint" };
    }
    if (item.nudgedOnce) {
      return { nudge: false, reason: "already_nudged_no_new_fact" };
    }
    return { nudge: true, item: { ...item } };
  }

  /** Sets nudgedOnce = true and persists. Call only after a nudge was actually emitted. */
  markNudged(id: string, now: number = Date.now()): PendingItem | null {
    const item = this.items.get(id);
    if (!item) return null;
    item.nudgedOnce = true;
    item.updatedAt = now;
    this.persist();
    return { ...item };
  }

  /** open/waiting/snoozed past expiresAt become "expired". Returns ids changed. */
  sweepExpired(now: number = Date.now()): string[] {
    const changed: string[] = [];
    for (const item of this.items.values()) {
      if (
        (item.status === "open" || item.status === "waiting" || item.status === "snoozed") &&
        item.expiryPolicy !== "none" &&
        typeof item.expiresAt === "number" &&
        item.expiresAt <= now
      ) {
        item.status = "expired";
        item.updatedAt = now;
        changed.push(item.id);
      }
    }
    if (changed.length > 0) {
      this.persist();
    }
    return changed;
  }
}

const pendingLedgerCache = new Map<string, PendingLedger>();

export function getPendingLedger(dataDir: string): PendingLedger {
  const key = path.resolve(dataDir);
  let ledger = pendingLedgerCache.get(key);
  if (!ledger) {
    ledger = new PendingLedger(dataDir);
    pendingLedgerCache.set(key, ledger);
  }
  return ledger;
}

export function renderPendingLedgerTail(items: PendingItem[], now: number): string {
  if (!Array.isArray(items) || items.length === 0) return "";
  const lines = items.map((item) => {
    const expiryNote =
      item.expiryPolicy !== "none" && typeof item.expiresAt === "number"
        ? item.expiresAt <= now
          ? ", expired"
          : `, expiresIn=${Math.ceil((item.expiresAt - now) / 60_000)}m`
        : "";
    const nudgeNote = item.nudgedOnce ? ", nudgedOnce=true" : "";
    return `- [${item.status}] ${item.title} (id=${item.id}, remind=${item.remindCondition}${expiryNote}${nudgeNote})`;
  });
  return `[Pending Ledger]\n${lines.join("\n")}`;
}

export function __resetPendingLedgerCacheForTests(): void {
  pendingLedgerCache.clear();
}
