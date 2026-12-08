import fs from "node:fs";
import path from "node:path";

export const CELINE_WATCHLIST_FILENAME = "celine-watchlist.json";
export const CELINE_SENT_SYNC_FILENAME = "celine-sent-sync.json";

export type CelineWatchlistCategory =
  | "pending_task"
  | "news_dedupe"
  | "email_thread"
  | "alert"
  | "note";

export type CelineWatchlistStatus = "open" | "waiting" | "done" | "dismissed";

export interface CelineWatchlistItem {
  id: string;
  /** Stable deduplication key (e.g. email threadId, news URL/hash, task slug) */
  key: string;
  category: CelineWatchlistCategory;
  title: string;
  status: CelineWatchlistStatus;
  summary?: string;
  metadata?: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
  expiresAt?: number | null;
}

export interface CelineWatchlistData {
  version: 1;
  updatedAt: number;
  items: CelineWatchlistItem[];
}

const MAX_WATCHLIST_ITEMS = 500;

function watchlistPath(dataDir: string): string {
  return path.join(path.resolve(dataDir), CELINE_WATCHLIST_FILENAME);
}

export function loadCelineWatchlist(
  dataDir: string,
  opts?: {
    category?: CelineWatchlistCategory;
    status?: CelineWatchlistStatus;
    includeExpired?: boolean;
    nowMs?: number;
  },
): CelineWatchlistItem[] {
  const filePath = watchlistPath(dataDir);
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<CelineWatchlistData> | CelineWatchlistItem[];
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

export function saveCelineWatchlist(dataDir: string, items: CelineWatchlistItem[]): void {
  const dir = path.resolve(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const bounded = items.slice(0, MAX_WATCHLIST_ITEMS);
  const payload: CelineWatchlistData = {
    version: 1,
    updatedAt: Date.now(),
    items: bounded,
  };
  fs.writeFileSync(watchlistPath(dataDir), JSON.stringify(payload, null, 2), "utf8");
}

export interface UpsertCelineWatchlistInput {
  id?: string;
  key: string;
  category?: CelineWatchlistCategory;
  title: string;
  status?: CelineWatchlistStatus;
  summary?: string;
  metadata?: Record<string, unknown>;
  expiresAt?: number | null;
}

export function upsertCelineWatchlistItem(
  dataDir: string,
  input: UpsertCelineWatchlistInput,
): { item: CelineWatchlistItem; created: boolean } {
  const key = String(input.key ?? "").trim();
  const title = String(input.title ?? "").trim() || key;
  if (!key) {
    throw new Error("Celine watchlist item key is required");
  }
  const now = Date.now();
  const existing = loadCelineWatchlist(dataDir, { includeExpired: true });
  const matchIdx = existing.findIndex(
    (it) => it.key === key || (input.id && it.id === input.id),
  );

  if (matchIdx >= 0) {
    const prev = existing[matchIdx]!;
    const updated: CelineWatchlistItem = {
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
    saveCelineWatchlist(dataDir, existing);
    return { item: updated, created: false };
  }

  const createdItem: CelineWatchlistItem = {
    id: input.id?.trim() || `cwl_${now}_${Math.random().toString(36).slice(2, 7)}`,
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
  saveCelineWatchlist(dataDir, existing);
  return { item: createdItem, created: true };
}

export function hasCelineWatchlistKey(dataDir: string, key: string, nowMs = Date.now()): boolean {
  const cleanKey = String(key ?? "").trim();
  if (!cleanKey) return false;
  return loadCelineWatchlist(dataDir, { nowMs }).some((it) => it.key === cleanKey);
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

export function loadSentMailSync(dataDir: string): SentMailSyncRecord[] {
  const filePath = path.join(path.resolve(dataDir), CELINE_SENT_SYNC_FILENAME);
  if (!fs.existsSync(filePath)) return [];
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
    path.join(dir, CELINE_SENT_SYNC_FILENAME),
    JSON.stringify(deduped, null, 2),
    "utf8",
  );
}

export const BIT2GO_EMAIL_SIGNATURE = [
  "Best regards,",
  "Bit2Go Team",
  "Bit2go Fintech Limited",
  "Unit 1603, 16th Floor, The L. Plaza, 367-375 Queen's Road Central, Sheung Wan, Hong Kong",
].join("\n");

export const DECBANK_EMAIL_SIGNATURE = [
  "Best regards,",
  "DecBank Team",
].join("\n");

/**
 * Resolves the official brand email signature for a given sender mailbox / account identifier.
 * - `service@bit2go.io` (or Bit2Go account) -> Bit2Go Team + Bit2go Fintech Limited address
 * - `decbankofficialservice@gmail.com` (or DecBank account) -> DecBank Team
 */
export function resolveBrandEmailSignature(senderOrAccount?: string | null): string | null {
  const lower = String(senderOrAccount ?? "").trim().toLowerCase();
  if (!lower) return null;
  if (lower.includes("service@bit2go.io") || lower.includes("bit2go")) {
    return BIT2GO_EMAIL_SIGNATURE;
  }
  if (lower.includes("decbankofficialservice@gmail.com") || lower.includes("decbank")) {
    return DECBANK_EMAIL_SIGNATURE;
  }
  return null;
}

/**
 * Appends the brand email signature to a drafted email body if a known brand mailbox matches
 * and the signature is not already present in the body.
 */
export function appendBrandEmailSignature(
  body: string,
  senderOrAccount?: string | null,
): string {
  const sig = resolveBrandEmailSignature(senderOrAccount);
  if (!sig) return body;
  const trimmed = body.trimEnd();
  if (
    (sig === BIT2GO_EMAIL_SIGNATURE && /bit2go\s+team/i.test(trimmed)) ||
    (sig === DECBANK_EMAIL_SIGNATURE && /decbank\s+team/i.test(trimmed))
  ) {
    return body;
  }
  return trimmed ? `${trimmed}\n\n--\n${sig}` : sig;
}
