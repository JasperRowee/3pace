import fs from "node:fs";
import path from "node:path";

export const ASSISTANT_WATCHLIST_FILENAME = "assistant-watchlist.json";
export const ASSISTANT_SENT_SYNC_FILENAME = "assistant-sent-sync.json";

const LEGACY_WATCHLIST_FILENAME = "celine-watchlist.json";
const LEGACY_SENT_SYNC_FILENAME = "celine-sent-sync.json";

export type AssistantWatchlistCategory =
  | "pending_task"
  | "news_dedupe"
  | "email_thread"
  | "alert"
  | "note";

export type AssistantWatchlistStatus = "open" | "waiting" | "done" | "dismissed";

export interface AssistantWatchlistItem {
  id: string;
  /** Stable deduplication key (e.g. email threadId, news URL/hash, task slug) */
  key: string;
  category: AssistantWatchlistCategory;
  title: string;
  status: AssistantWatchlistStatus;
  summary?: string;
  metadata?: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
  expiresAt?: number | null;
}

export interface AssistantWatchlistData {
  version: 1;
  updatedAt: number;
  items: AssistantWatchlistItem[];
}

const MAX_WATCHLIST_ITEMS = 500;

function watchlistPath(dataDir: string): string {
  return path.join(path.resolve(dataDir), ASSISTANT_WATCHLIST_FILENAME);
}

function legacyWatchlistPath(dataDir: string): string {
  return path.join(path.resolve(dataDir), LEGACY_WATCHLIST_FILENAME);
}

function resolveReadableWatchlistPath(dataDir: string): string | null {
  const primary = watchlistPath(dataDir);
  if (fs.existsSync(primary)) return primary;
  const legacy = legacyWatchlistPath(dataDir);
  if (fs.existsSync(legacy)) return legacy;
  return null;
}

export function loadAssistantWatchlist(
  dataDir: string,
  opts?: {
    category?: AssistantWatchlistCategory;
    status?: AssistantWatchlistStatus;
    includeExpired?: boolean;
    nowMs?: number;
  },
): AssistantWatchlistItem[] {
  const filePath = resolveReadableWatchlistPath(dataDir);
  if (!filePath) return [];
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<AssistantWatchlistData> | AssistantWatchlistItem[];
    const items = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.items)
        ? parsed.items
        : [];
    const now = opts?.nowMs ?? Date.now();
    return items.filter((it) => {
      if (!it || typeof it !== "object" || typeof it.key !== "string") return false;
      if (!opts?.includeExpired && typeof it.expiresAt === "number" && it.expiresAt > 0 && it.expiresAt < now) {
        return false;
      }
      if (opts?.category && it.category !== opts.category) return false;
      if (opts?.status && it.status !== opts.status) return false;
      return true;
    });
  } catch {
    return [];
  }
}

export function saveAssistantWatchlist(dataDir: string, items: AssistantWatchlistItem[]): void {
  const dir = path.resolve(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const bounded = items.slice(0, MAX_WATCHLIST_ITEMS);
  const payload: AssistantWatchlistData = {
    version: 1,
    updatedAt: Date.now(),
    items: bounded,
  };
  fs.writeFileSync(watchlistPath(dataDir), JSON.stringify(payload, null, 2), "utf8");
}

export interface UpsertAssistantWatchlistInput {
  id?: string;
  key: string;
  category?: AssistantWatchlistCategory;
  title: string;
  status?: AssistantWatchlistStatus;
  summary?: string;
  metadata?: Record<string, unknown>;
  expiresAt?: number | null;
}

export function upsertAssistantWatchlistItem(
  dataDir: string,
  input: UpsertAssistantWatchlistInput,
): { item: AssistantWatchlistItem; created: boolean } {
  const key = String(input.key ?? "").trim();
  const title = String(input.title ?? "").trim() || key;
  if (!key) {
    throw new Error("Assistant watchlist item key is required");
  }
  const now = Date.now();
  const existing = loadAssistantWatchlist(dataDir, { includeExpired: true });
  const matchIdx = existing.findIndex(
    (it) => it.key === key || (input.id && it.id === input.id),
  );

  if (matchIdx >= 0) {
    const prev = existing[matchIdx]!;
    const updated: AssistantWatchlistItem = {
      ...prev,
      key,
      title,
      category: input.category ?? prev.category,
      status: input.status ?? prev.status,
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
      ...(input.metadata !== undefined
        ? { metadata: { ...(prev.metadata ?? {}), ...input.metadata } }
        : {}),
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
      updatedAt: now,
    };
    existing.splice(matchIdx, 1);
    existing.unshift(updated);
    saveAssistantWatchlist(dataDir, existing);
    return { item: updated, created: false };
  }

  const createdItem: AssistantWatchlistItem = {
    id: input.id?.trim() || `awl_${now}_${Math.random().toString(36).slice(2, 7)}`,
    key,
    category: input.category ?? "pending_task",
    title,
    status: input.status ?? "open",
    ...(input.summary !== undefined ? { summary: input.summary } : {}),
    ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
    ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
    createdAt: now,
    updatedAt: now,
  };
  existing.unshift(createdItem);
  saveAssistantWatchlist(dataDir, existing);
  return { item: createdItem, created: true };
}

export function hasAssistantWatchlistKey(dataDir: string, key: string, nowMs = Date.now()): boolean {
  const cleanKey = String(key ?? "").trim();
  if (!cleanKey) return false;
  return loadAssistantWatchlist(dataDir, { nowMs }).some((it) => it.key === cleanKey);
}

export interface SentMailSyncRecord {
  id: string;
  threadId?: string;
  accountId?: string;
  to: string;
  subject: string;
  snippet: string;
  sentAt: number;
}

function resolveReadableSentSyncPath(dataDir: string): string | null {
  const dir = path.resolve(dataDir);
  const primary = path.join(dir, ASSISTANT_SENT_SYNC_FILENAME);
  if (fs.existsSync(primary)) return primary;
  const legacy = path.join(dir, LEGACY_SENT_SYNC_FILENAME);
  if (fs.existsSync(legacy)) return legacy;
  return null;
}

export function loadSentMailSync(dataDir: string): SentMailSyncRecord[] {
  const filePath = resolveReadableSentSyncPath(dataDir);
  if (!filePath) return [];
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveSentMailSync(dataDir: string, records: SentMailSyncRecord[]): void {
  const dir = path.resolve(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const deduped: SentMailSyncRecord[] = [];
  const seen = new Set<string>();
  for (const r of records) {
    if (!r?.id || seen.has(r.id)) continue;
    seen.add(r.id);
    deduped.push(r);
    if (deduped.length >= 100) break;
  }
  fs.writeFileSync(
    path.join(dir, ASSISTANT_SENT_SYNC_FILENAME),
    JSON.stringify(deduped, null, 2),
    "utf8",
  );
}

/**
 * Resolves an optional user-configured email signature for a given sender mailbox / account.
 * Returns null unless an explicit signature is provided (no hardcoded brand/company signatures).
 */
export function resolveEmailBrandSignature(
  _senderOrAccount?: string | null,
  customSignature?: string | null,
): string | null {
  const sig = typeof customSignature === "string" ? customSignature.trim() : "";
  return sig || null;
}

/**
 * Appends a user-configured email signature to a drafted email body when provided
 * and not already present at the end of the body. Pass-through when no signature is configured.
 */
export function appendEmailBrandSignature(
  body: string,
  senderOrAccount?: string | null,
  customSignature?: string | null,
): string {
  const sig = resolveEmailBrandSignature(senderOrAccount, customSignature);
  if (!sig) return body;
  const trimmed = body.trimEnd();
  if (trimmed.includes(sig)) {
    return body;
  }
  return trimmed ? `${trimmed}\n\n--\n${sig}` : sig;
}
