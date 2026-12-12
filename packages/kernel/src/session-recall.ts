/**
 * @3pace/kernel session-recall — privacy-bounded session search and snippet extraction.
 * Invariants: zero imports; fail-closed privacy; operator-safe FTS5 queries; isolated BM25 stats.
 */

export const DEFAULT_RECALL_LIMIT = 8;
export const MAX_RECALL_LIMIT = 50;
export const MAX_FTS_TERMS = 16;
export const SNIPPET_RADIUS = 60;

const BM25_K1 = 1.2;
const BM25_B = 0.75;
const FALLBACK_SNIPPET_CHARS = SNIPPET_RADIUS * 2;
const ADAPTER_OVERFETCH_FACTOR = 4;
const TOKEN_RUN_RE =
  /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+)|((?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])[\p{L}\p{N}_])+)/gu;

export type RecallScope = 'private' | 'project' | 'group';

export interface RecallDocument {
  readonly id: string;
  readonly threadId: string;
  readonly projectId: string;
  readonly scope: RecallScope;
  readonly title: string;
  readonly content: string;
  readonly updatedAt: number;
}

export interface RecallQuery {
  readonly query: string;
  readonly threadId?: string;
  readonly projectId?: string;
  readonly allowPrivate: boolean;
  readonly limit?: number;
}

export interface RecallHit {
  readonly doc: RecallDocument;
  readonly score: number;
  readonly snippet: string;
}

export interface FtsCandidate {
  readonly id: string;
  /** Positive relevance score (higher = better), or negative SQLite FTS5 bm25()/rank (auto-negated). */
  readonly score: number;
  readonly snippet?: string;
}

export interface FtsSearchAdapter {
  /**
   * Runs an FTS5 MATCH query scoped to `allowedIds` (filter in SQL so ineligible rows cannot crowd out hits).
   * Note: `buildFtsQuery` emits quoted CJK bigrams, so the FTS5 table must use `tokenize='trigram'`,
   * a bigram tokenizer, or pre-bigrammed text (default `unicode61` will not match CJK bigrams).
   */
  search(match: string, limit: number, allowedIds: ReadonlySet<string>): Promise<readonly FtsCandidate[]>;
  /** Optional synchronous search for non-async callers (e.g. prompt assembly with SQLite DatabaseSync). */
  searchSync?(match: string, limit: number, allowedIds: ReadonlySet<string>): readonly FtsCandidate[];
  /** Optional index sync hooks so adapter stays in sync with SessionRecallIndex mutations. */
  upsert?(doc: RecallDocument): void;
  remove?(id: string): void;
  clear?(): void;
}

interface IndexedEntry {
  readonly doc: RecallDocument;
  readonly tf: ReadonlyMap<string, number>;
  readonly len: number;
}

function tokenizeRaw(raw: string): string[] {
  const tokens: string[] = [];
  for (const match of raw.normalize('NFKC').toLowerCase().matchAll(TOKEN_RUN_RE)) {
    const cjk = match[1];
    if (cjk) {
      const chars = Array.from(cjk);
      if (chars.length === 1) tokens.push(cjk);
      else for (let i = 0; i < chars.length - 1; i++) tokens.push(chars[i]! + chars[i + 1]!);
    } else if (match[2] && Array.from(match[2]).length >= 2) {
      tokens.push(match[2]);
    }
  }
  return tokens;
}

/** NFKC + lowercase tokenizer: >=2-char non-CJK words, CJK unigrams/bigrams, deduplicated in order. */
export function tokenize(raw: string): string[] {
  return Array.from(new Set(tokenizeRaw(raw)));
}

/** Builds an operator-safe FTS5 MATCH query, or `''` when no searchable terms exist. */
export function buildFtsQuery(raw: string): string {
  return tokenize(raw)
    .slice(0, MAX_FTS_TERMS)
    .flatMap((t) => { const c = t.replace(/"/g, ''); return c ? [`"${c}"`] : []; })
    .join(' OR ');
}

const eqId = (a?: string, b?: string) => typeof a === 'string' && a.length > 0 && a === b;

function isDocEligible(doc: RecallDocument, q: Pick<RecallQuery, 'threadId' | 'projectId' | 'allowPrivate'>): boolean {
  if (doc.scope === 'private') return q.allowPrivate === true && eqId(q.threadId, doc.threadId);
  if (doc.scope === 'project') return eqId(q.projectId, doc.projectId);
  return doc.scope === 'group' && eqId(q.threadId, doc.threadId);
}

/** Filters documents by privacy scope (fails closed; never mutates input). */
export function filterByPrivacyBoundary(
  docs: readonly RecallDocument[],
  q: Pick<RecallQuery, 'threadId' | 'projectId' | 'allowPrivate'>,
): RecallDocument[] {
  return docs.filter((doc) => isDocEligible(doc, q));
}

const clampLimit = (raw?: number): number =>
  typeof raw === 'number' && Number.isFinite(raw) ? Math.min(MAX_RECALL_LIMIT, Math.max(1, Math.trunc(raw))) : DEFAULT_RECALL_LIMIT;

function buildSnippet(content: string, terms: readonly string[]): string {
  const chars = Array.from(content.normalize('NFKC').replace(/\s+/g, ' ').trim());
  let lower = '';
  const cpAt: number[] = [];
  for (let i = 0; i < chars.length; i++) {
    const part = chars[i]!.toLowerCase();
    lower += part;
    for (let j = 0; j < part.length; j++) cpAt.push(i);
  }
  let first = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1 && (first === -1 || cpAt[idx]! < first)) first = cpAt[idx]!;
  }
  const start = first === -1 ? 0 : Math.max(0, first - SNIPPET_RADIUS);
  const end = Math.min(chars.length, first === -1 ? FALLBACK_SNIPPET_CHARS : first + SNIPPET_RADIUS);
  return `${start > 0 ? '…' : ''}${chars.slice(start, end).join('').trim()}${end < chars.length ? '…' : ''}`;
}

const compareHits = (a: RecallHit, b: RecallHit): number =>
  b.score - a.score || b.doc.updatedAt - a.doc.updatedAt || (a.doc.id < b.doc.id ? -1 : a.doc.id > b.doc.id ? 1 : 0);

export class SessionRecallIndex {
  private readonly adapter?: FtsSearchAdapter;
  private readonly entries = new Map<string, IndexedEntry>();

  constructor(opts?: { readonly adapter?: FtsSearchAdapter }) { this.adapter = opts?.adapter; }
  get size(): number { return this.entries.size; }
  remove(id: string): boolean {
    const deleted = this.entries.delete(id);
    if (deleted) {
      try { this.adapter?.remove?.(id); } catch { /* best-effort adapter sync */ }
    }
    return deleted;
  }
  clear(opts?: { readonly preserveAdapter?: boolean }): void {
    this.entries.clear();
    if (!opts?.preserveAdapter) {
      try { this.adapter?.clear?.(); } catch { /* best-effort adapter sync */ }
    }
  }

  upsert(doc: RecallDocument): void {
    const tf = new Map<string, number>();
    let len = 0;
    for (const [text, w] of [[doc.title, 2], [doc.content, 1]] as const) {
      for (const term of tokenizeRaw(text)) { tf.set(term, (tf.get(term) ?? 0) + w); len += w; }
    }
    this.entries.set(doc.id, { doc, tf, len });
    try { this.adapter?.upsert?.(doc); } catch { /* best-effort adapter sync */ }
  }

  private rankCandidates(candidates: readonly FtsCandidate[], q: RecallQuery, terms: readonly string[], limit: number): RecallHit[] {
    const best = new Map<string, RecallHit>();
    for (const c of candidates) {
      if (!Number.isFinite(c.score) || c.score === 0) continue;
      const score = c.score < 0 ? -c.score : c.score;
      const liveDoc = this.entries.get(c.id)?.doc;
      if (!liveDoc || filterByPrivacyBoundary([liveDoc], q).length === 0) continue;
      if ((best.get(liveDoc.id)?.score ?? -1) >= score) continue;
      const snippet = typeof c.snippet === 'string' && c.snippet.length > 0 ? c.snippet : buildSnippet(liveDoc.content, terms);
      best.set(liveDoc.id, { doc: liveDoc, score, snippet });
    }
    return Array.from(best.values()).sort(compareHits).slice(0, limit);
  }

  private searchBm25(eligible: readonly IndexedEntry[], totalLen: number, terms: readonly string[], limit: number): RecallHit[] {
    if (totalLen === 0) return [];
    const n = eligible.length;
    const avgdl = totalLen / n;
    const df = new Map(terms.map((t) => [t, eligible.filter((e) => (e.tf.get(t) ?? 0) > 0).length]));
    const hits: RecallHit[] = [];
    for (const entry of eligible) {
      let score = 0;
      for (const term of terms) {
        const tf = entry.tf.get(term) ?? 0;
        if (tf <= 0) continue;
        const idf = Math.log(1 + (n - (df.get(term) ?? 0) + 0.5) / ((df.get(term) ?? 0) + 0.5));
        score += idf * ((tf * (BM25_K1 + 1)) / (tf + BM25_K1 * (1 - BM25_B + BM25_B * (entry.len / avgdl))));
      }
      if (score > 0) hits.push({ doc: entry.doc, score, snippet: buildSnippet(entry.doc.content, terms) });
    }
    return hits.sort(compareHits).slice(0, limit);
  }

  searchSync(q: RecallQuery): RecallHit[] {
    const limit = clampLimit(q.limit);
    const terms = tokenize(q.query);
    if (terms.length === 0) return [];

    const eligible: IndexedEntry[] = [];
    let totalLen = 0;
    for (const entry of this.entries.values()) {
      if (isDocEligible(entry.doc, q)) { eligible.push(entry); totalLen += entry.len; }
    }
    if (eligible.length === 0) return [];

    if (this.adapter?.searchSync) {
      const match = buildFtsQuery(q.query);
      if (!match) return [];
      const allowedIds = new Set(eligible.map((e) => e.doc.id));
      const candidates = this.adapter.searchSync(match, limit * ADAPTER_OVERFETCH_FACTOR, allowedIds);
      return this.rankCandidates(candidates, q, terms, limit);
    }

    return this.searchBm25(eligible, totalLen, terms, limit);
  }

  async search(q: RecallQuery): Promise<RecallHit[]> {
    const limit = clampLimit(q.limit);
    const terms = tokenize(q.query);
    if (terms.length === 0) return [];

    const eligible: IndexedEntry[] = [];
    let totalLen = 0;
    for (const entry of this.entries.values()) {
      if (isDocEligible(entry.doc, q)) { eligible.push(entry); totalLen += entry.len; }
    }
    if (eligible.length === 0) return [];

    if (this.adapter) {
      const match = buildFtsQuery(q.query);
      if (!match) return [];
      const allowedIds = new Set(eligible.map((e) => e.doc.id));
      const candidates = await this.adapter.search(match, limit * ADAPTER_OVERFETCH_FACTOR, allowedIds);
      return this.rankCandidates(candidates, q, terms, limit);
    }

    return this.searchBm25(eligible, totalLen, terms, limit);
  }
}
