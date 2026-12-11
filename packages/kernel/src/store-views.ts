/**
 * @3pace/kernel store-views — pure read-model projections for the store layer.
 * Invariants:
 * 1. Pure: no I/O, no clocks, inputs are never mutated; outputs are fresh, shallow-frozen objects.
 * 2. Paging: `items` is oldest → newest; `nextBefore === null` iff `!hasMore`; emitted cursors are message ids.
 * 3. Limits: every effective limit lies in [MIN_PAGE_LIMIT, MAX_PAGE_LIMIT]; garbage input → DEFAULT_PAGE_LIMIT.
 * 4. Lite snapshots carry `lite: true`, an empty `messagesByThread`, and inbox items with `body: ''`;
 *    clients MUST merge them (never replace full history) and fetch bodies/pages on demand.
 */

import type { PagedMessagesResult } from './contracts.ts';

export const MIN_PAGE_LIMIT = 1;
export const MAX_PAGE_LIMIT = 200;
export const DEFAULT_PAGE_LIMIT = 50;
export const PREVIEW_MAX_CHARS = 160;
/** HTML is cut to this many chars before tag stripping so a huge mail body stays O(1) to preview. */
const HTML_SCAN_MAX = 16_384;
const TIMESTAMP_CURSOR = /^\d{1,16}$/;

export interface PageableMessage { readonly id: string; readonly createdAt: number; readonly text?: string | undefined }
export interface PageQuery { readonly limit?: unknown; readonly before?: string | null | undefined }
export interface InboxLike {
  readonly body: string;
  readonly summary?: string | null | undefined;
  readonly syncedSummary?: string | undefined;
}
export type InboxSummary<I extends InboxLike> = Omit<I, 'body'> & {
  readonly body: '';
  readonly bodyOmitted: true;
  /** Plain text, <= PREVIEW_MAX_CHARS code points. */
  readonly preview: string;
};
export interface ThreadLiteStats {
  readonly messageCount: number;
  readonly lastMessageId: string | null;
  readonly lastMessageAt: number | null;
  readonly lastMessagePreview: string;
}
export interface LiteSnapshotSource {
  readonly messagesByThread: Readonly<Record<string, readonly PageableMessage[]>>;
  readonly inbox?: readonly InboxLike[] | undefined;
}
type SnapshotInboxItem<S extends LiteSnapshotSource> = 'inbox' extends keyof S
  ? [NonNullable<S['inbox']>] extends [never]
    ? InboxLike
    : Extract<NonNullable<S['inbox']>[number], InboxLike>
  : InboxLike;
export type LiteSnapshot<S extends LiteSnapshotSource> = Omit<S, 'messagesByThread' | 'inbox'> & {
  readonly lite: true;
  readonly messagesByThread: Readonly<Record<string, never[]>>;
  readonly inbox: readonly InboxSummary<SnapshotInboxItem<S>>[];
  readonly threadStats: Readonly<Record<string, ThreadLiteStats>>;
};

/** Accepts numbers or query-string values. Non-numeric/non-finite → default; fractions truncate; then clamp. */
export function clampLimit(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : Number.NaN;
  if (!Number.isFinite(n)) return DEFAULT_PAGE_LIMIT;
  return Math.min(MAX_PAGE_LIMIT, Math.max(MIN_PAGE_LIMIT, Math.trunc(n)));
}

/**
 * Exclusive end index for `before`. Id match wins (scanned from the tail, where cursors usually land);
 * else an all-digit cursor is an epoch-ms bound (`createdAt < ts`); else an unknown cursor → 0 (empty page),
 * so a stale cursor can never re-serve the newest page as duplicates.
 */
function resolveEnd(messages: readonly PageableMessage[], before: string | null | undefined): number {
  const cursor = before?.trim() ?? '';
  if (cursor === '') return messages.length;
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]?.id === cursor) return i;
  if (!TIMESTAMP_CURSOR.test(cursor)) return 0;
  const ts = Number(cursor);
  const idx = messages.findIndex((m) => m.createdAt >= ts);
  return idx === -1 ? messages.length : idx;
}

/** `messages` MUST already be ordered oldest → newest (store order); this never sorts. */
export function pageMessages<T extends PageableMessage>(messages: readonly T[], query: PageQuery = {}): PagedMessagesResult<T> {
  const limit = clampLimit(query.limit);
  const end = resolveEnd(messages, query.before);
  const start = Math.max(0, end - limit);
  const items = Object.freeze(messages.slice(start, end));
  const hasMore = start > 0;
  return Object.freeze({ items, hasMore, nextBefore: hasMore ? (items[0]?.id ?? null) : null, limit });
}

function truncate(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  return chars.length <= PREVIEW_MAX_CHARS ? flat : `${chars.slice(0, PREVIEW_MAX_CHARS - 1).join('')}…`;
}

const ENTITIES: Readonly<Record<string, string>> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

function htmlToText(html: string): string {
  return html.slice(0, HTML_SCAN_MAX)
    .replace(/<(script|style|head)\b[\s\S]*?(<\/\1\s*>|$)/gi, ' ')
    .replace(/<!--[\s\S]*?(-->|$)/g, ' ')
    .replace(/<\/?(br|p|div|li|tr|h[1-6])\b[^>]*>/gi, ' ')
    .replace(/<[^>]*(>|$)/g, '')
    .replace(/&(nbsp|amp|lt|gt|quot|apos|#39);/gi, (_, e: string) => ENTITIES[e.toLowerCase()] ?? ' ');
}

/** Drops the (possibly HTML) body; preview prefers `summary` → `syncedSummary` → stripped body. */
export function toInboxSummary<I extends InboxLike>(item: I): InboxSummary<I> {
  const source = item.summary?.trim() || item.syncedSummary?.trim() || htmlToText(item.body);
  return Object.freeze({ ...item, body: '' as const, bodyOmitted: true as const, preview: truncate(source) });
}

function statsFor(messages: readonly PageableMessage[]): ThreadLiteStats {
  const last = messages[messages.length - 1];
  return Object.freeze({
    messageCount: messages.length,
    lastMessageId: last?.id ?? null,
    lastMessageAt: last?.createdAt ?? null,
    lastMessagePreview: last ? truncate(last.text ?? '') : '',
  });
}

/** Shallow projection: every other snapshot field (threads, groups, bots…) passes through by reference. */
export function toLiteSnapshot<S extends LiteSnapshotSource>(snapshot: S): LiteSnapshot<S> {
  const { messagesByThread, inbox, ...rest } = snapshot;
  const threadStats = Object.freeze(Object.fromEntries(
    Object.entries(messagesByThread).map(([threadId, list]) => [threadId, statsFor(list)] as const),
  ));
  return Object.freeze({
    ...rest,
    lite: true as const,
    messagesByThread: Object.freeze({}),
    inbox: Object.freeze((inbox ?? []).map((item) => toInboxSummary(item))),
    threadStats,
  }) as unknown as LiteSnapshot<S>;
}
