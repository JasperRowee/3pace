/**
 * Track 9 · fixed-memory reading of big text / CSV on mobile. The file is read in byte pages that are aligned to
 * UTF-8 character boundaries; only a window of at most `cap` bytes is kept. Reading forward drops the oldest pages,
 * reading backward drops the newest, so any offset of an arbitrarily large file can be viewed.
 */
export interface TextPage {
  /** byte offset of the first decoded byte */
  start: number;
  /** byte offset just past the last decoded byte (a character boundary) */
  end: number;
  text: string;
}

export interface TextWindow {
  pages: TextPage[];
  /** the window's last page reaches the end of the file */
  eof: boolean;
}

const isContinuation = (b: number) => (b & 0xc0) === 0x80;

/**
 * Decodes `bytes` (read at byte offset `offset`) into whole characters: leading continuation bytes belong to the
 * previous page and are skipped (when offset > 0); an incomplete trailing character is held back unless `eof`.
 */
export function decodeAlignedPage(bytes: Uint8Array, offset: number, eof: boolean): TextPage {
  let s = 0;
  if (offset > 0) while (s < bytes.length && s < 3 && isContinuation(bytes[s]!)) s += 1;
  let e = bytes.length;
  if (!eof) {
    // find the lead byte of the last character and check whether it is complete
    let i = e - 1;
    while (i > s && isContinuation(bytes[i]!) && e - i < 4) i -= 1;
    const lead = bytes[i];
    if (lead !== undefined && lead >= 0xc0) {
      const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : 2;
      if (e - i < need) e = i;
    }
  }
  return { start: offset + s, end: offset + e, text: new TextDecoder("utf-8").decode(bytes.subarray(s, e)) };
}

const windowBytes = (pages: readonly TextPage[]) => pages.reduce((n, p) => n + (p.end - p.start), 0);

export function appendWindowPage(w: TextWindow, page: TextPage, eof: boolean, cap: number): TextWindow {
  const pages = [...w.pages, page];
  while (pages.length > 1 && windowBytes(pages) > cap) pages.shift();
  return { pages, eof };
}

export function prependWindowPage(w: TextWindow, page: TextPage, cap: number): TextWindow {
  const pages = [page, ...w.pages];
  let eof = w.eof;
  while (pages.length > 1 && windowBytes(pages) > cap) {
    pages.pop();
    eof = false;
  }
  return { pages, eof };
}

export const windowText = (w: TextWindow) => w.pages.map((p) => p.text).join("");
export const windowStart = (w: TextWindow) => w.pages[0]?.start ?? 0;
export const windowEnd = (w: TextWindow) => w.pages.at(-1)?.end ?? 0;
