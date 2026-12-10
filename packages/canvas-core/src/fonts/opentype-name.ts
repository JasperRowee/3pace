/**
 * Reads font family names from an sfnt (TrueType `.ttf`, CFF `.otf`) or a collection (`.ttc`) using only the
 * `name` table — no font engine, no child processes. Works over a random-access byte source so a caller can scan
 * large system fonts by reading just the header, the table directory and the `name` table (each bounded).
 * Every read is bounds-checked; malformed or hostile input yields `[]`.
 * Preference per face: English over other languages, typographic family (ID 16) over family (ID 1).
 */
const TAG_TTCF = 0x74746366;
const SFNT_TAGS = new Set([0x00010000, 0x4f54544f /* OTTO */, 0x74727565 /* true */]);
const TAG_NAME = 0x6e616d65;
const MAX_FACES = 256;
const MAX_TABLES = 512;
const MAX_NAME_TABLE = 1024 * 1024;
const BAD_NAME_RE = /["'<>\\;{}()\u0000-\u001f\u007f]/;
const MAX_NAME = 120;

/** Random access to the font bytes; returns null when the range is out of bounds or unreadable. */
export interface FontByteSource {
  size: number;
  read(offset: number, length: number): Uint8Array | null;
}

function view(src: FontByteSource, off: number, len: number): DataView | null {
  if (!Number.isSafeInteger(off) || !Number.isSafeInteger(len) || off < 0 || len < 0 || off + len > src.size) return null;
  const b = src.read(off, len);
  if (!b || b.byteLength !== len) return null;
  return new DataView(b.buffer, b.byteOffset, b.byteLength);
}

function decode(dv: DataView, platform: number, off: number, len: number): string | null {
  if (off < 0 || off + len > dv.byteLength) return null;
  let s = "";
  if (platform === 1) {
    for (let i = 0; i < len; i++) s += String.fromCharCode(dv.getUint8(off + i));
    return s;
  }
  if (len % 2 !== 0) return null;
  for (let i = 0; i < len; i += 2) s += String.fromCharCode(dv.getUint16(off + i));
  return s;
}

function faceFamily(src: FontByteSource, base: number): string | null {
  const head = view(src, base, 12);
  if (!head || !SFNT_TAGS.has(head.getUint32(0))) return null;
  const numTables = head.getUint16(4);
  if (numTables === 0 || numTables > MAX_TABLES) return null;
  const dir = view(src, base + 12, numTables * 16);
  if (!dir) return null;
  let nameOff = -1;
  let nameLen = 0;
  for (let i = 0; i < numTables; i++) {
    if (dir.getUint32(i * 16) === TAG_NAME) {
      nameOff = dir.getUint32(i * 16 + 8);
      nameLen = dir.getUint32(i * 16 + 12);
      break;
    }
  }
  if (nameOff < 0 || nameLen < 6 || nameLen > MAX_NAME_TABLE) return null;
  const t = view(src, nameOff, nameLen);
  if (!t) return null;
  const count = t.getUint16(2);
  const strBase = t.getUint16(4);
  const cands: Array<{ value: string; english: boolean; typographic: boolean }> = [];
  for (let i = 0; i < count; i++) {
    const q = 6 + i * 12;
    if (q + 12 > nameLen) break;
    const platform = t.getUint16(q);
    const encoding = t.getUint16(q + 2);
    const language = t.getUint16(q + 4);
    const nameId = t.getUint16(q + 6);
    if (nameId !== 1 && nameId !== 16) continue;
    const utf16 = platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10));
    const macRoman = platform === 1 && encoding === 0;
    if (!utf16 && !macRoman) continue;
    const value = decode(t, platform, strBase + t.getUint16(q + 10), t.getUint16(q + 8));
    if (value === null) continue;
    const english = (platform === 3 && language === 0x409) || (platform === 1 && language === 0) || platform === 0;
    cands.push({ value: value.trim(), english, typographic: nameId === 16 });
  }
  cands.sort((a, b) => Number(b.english) - Number(a.english) || Number(b.typographic) - Number(a.typographic));
  for (const c of cands) if (c.value && c.value.length <= MAX_NAME && !BAD_NAME_RE.test(c.value)) return c.value;
  return null;
}

export function parseFontFamiliesFrom(src: FontByteSource): string[] {
  try {
    const head = view(src, 0, 12);
    if (!head) return [];
    const tag = head.getUint32(0);
    const faces: number[] = [];
    if (tag === TAG_TTCF) {
      const n = head.getUint32(8);
      if (n === 0 || n > MAX_FACES) return [];
      const offs = view(src, 12, n * 4);
      if (!offs) return [];
      for (let i = 0; i < n; i++) faces.push(offs.getUint32(i * 4));
    } else if (SFNT_TAGS.has(tag)) {
      faces.push(0);
    } else {
      return [];
    }
    const out: string[] = [];
    for (const base of faces) {
      let fam: string | null = null;
      try {
        fam = faceFamily(src, base);
      } catch {
        fam = null;
      }
      if (fam && !out.includes(fam)) out.push(fam);
    }
    return out;
  } catch {
    return [];
  }
}

export function parseFontFamilies(buf: Uint8Array): string[] {
  if (!(buf instanceof Uint8Array)) return [];
  return parseFontFamiliesFrom({ size: buf.byteLength, read: (o, l) => buf.subarray(o, o + l) });
}
