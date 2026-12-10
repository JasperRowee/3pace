/** Full-text search over pdf.js text content: lazy per-page extraction, cached, cancellable, capped. */

export const SEARCH_HIT_LIMIT = 1000;

export function normalizeSearchText(s: string): string {
  return s.normalize("NFKC").replace(/\s+/g, " ").toLowerCase();
}

export interface PageTextHit {
  /** Offsets into the normalized, concatenated page text */
  start: number;
  end: number;
  /** Text item indices covered by the hit (inclusive) */
  itemStart: number;
  itemEnd: number;
}

export interface SearchHit extends PageTextHit {
  /** 1-based page number */
  page: number;
}

/** Search one page's text items; a match may span several items. */
export function searchPageText(items: readonly string[], query: string, opts: { limit?: number } = {}): PageTextHit[] {
  const q = normalizeSearchText(query).trim();
  if (!q) return [];
  const limit = opts.limit ?? SEARCH_HIT_LIMIT;
  const starts: number[] = [];
  let text = "";
  for (const item of items) {
    starts.push(text.length);
    text += normalizeSearchText(item);
  }
  const itemAt = (offset: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const hits: PageTextHit[] = [];
  let from = 0;
  while (hits.length < limit) {
    const at = text.indexOf(q, from);
    if (at < 0) break;
    const end = at + q.length;
    hits.push({ start: at, end, itemStart: itemAt(at), itemEnd: itemAt(end - 1) });
    from = end;
  }
  return hits;
}

function abortError(): Error {
  const e = new Error("search aborted");
  e.name = "AbortError";
  return e;
}

export class PdfSearchIndex {
  private readonly cache = new Map<number, string[]>();

  constructor(
    private readonly getPageText: (pageNumber: number) => Promise<string[]>,
    private readonly numPages: number,
  ) {}

  async search(query: string, opts: { limit?: number; signal?: AbortSignal } = {}): Promise<SearchHit[]> {
    if (!normalizeSearchText(query).trim()) return [];
    const limit = opts.limit ?? SEARCH_HIT_LIMIT;
    const hits: SearchHit[] = [];
    for (let page = 1; page <= this.numPages && hits.length < limit; page++) {
      if (opts.signal?.aborted) throw abortError();
      let items = this.cache.get(page);
      if (!items) {
        items = await this.getPageText(page);
        this.cache.set(page, items);
      }
      if (opts.signal?.aborted) throw abortError();
      for (const h of searchPageText(items, query, { limit: limit - hits.length })) hits.push({ ...h, page });
    }
    return hits;
  }

  /** Cached text of a page (undefined until searched / prefetched). */
  cachedText(page: number): string[] | undefined {
    return this.cache.get(page);
  }
}
