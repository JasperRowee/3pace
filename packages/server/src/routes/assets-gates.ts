import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { checkDesignIntegrity, isDesignContent, parseFontFamiliesFrom, parseScene, type DesignAsset, type SlideDeck } from "@3pace/canvas-core";
import { applyHunkDecisions, type AppBootstrapSnapshot, type DocItem, type ReviewDiffItem } from "@3pace/shared";
import { resolveAttachmentById } from "../attachments.ts";
import { resolveSafeBot } from "../crud-studio.ts";
import type { ThreePaceStore } from "../db.ts";
import { requireTrustedActor, type GuardContext } from "../file-center-guards.ts";
import { checkProjectContentPolicy, createActionCardAndNeedsYou } from "../permissions.ts";
import { openRegularFileSync } from "../runtime/open-regular-file.ts";
import { attachmentReadPolicy } from "../runtime/pdf-export-access.ts";
import { decodeVp8l } from "../runtime/vp8l.ts";
import {
  SLIDE_BATCH_LIMIT,
  SLIDE_PATCH_FIELDS,
  SLIDE_PATCH_IDENTITY_FIELDS,
  checkSlideContentSubmission,
  decidePendingSlideHunks,
  slideBatchAttachmentIds,
  slideExportAssets,
} from "../slide-doc-ops.ts";
import { decidePendingDesignHunks, editableImageMime, isDesignTarget } from "../tool-doc-ops.ts";
import { evaluateDocAccess, requestDocApproval, resolveRequestActor, type VaultActor } from "../vault/doc-access.ts";

/* ------------------------------------------------------------------ */
/* Track 5 · system font families + image revision helpers            */
/* ------------------------------------------------------------------ */

const FONT_FILE_RE = /\.(ttf|otf|ttc)$/i;
const FONT_SCAN_DEFAULTS = { maxFiles: 5000, maxFileBytes: 64 * 1024 * 1024, maxDepth: 6 } as const;

/** A font root: a trusted anchor directory plus a relative path below it (no `..`, no absolute parts). */
export interface FontRoot {
  anchor: string;
  rel: string;
}

/** The only directories the font list ever reads (macOS system, local and per-user fonts), anchored at / and ~. */
export function systemFontRoots(): FontRoot[] {
  return [
    { anchor: "/", rel: "System/Library/Fonts" },
    { anchor: "/", rel: "Library/Fonts" },
    { anchor: os.homedir(), rel: "Library/Fonts" },
  ];
}

/** Identity of a checked filesystem object: what we open / list later must still be this object. */
interface FsIdentity {
  dev: number;
  ino: number;
}
const sameObject = (st: fs.Stats, id: FsIdentity) => st.dev === id.dev && st.ino === id.ino;

/**
 * Runs `fn` with the process cwd bound to the directory reached by `abs` — only when that directory is (still) the
 * object `id` (dev / ino; null = trust what `abs` resolves to, used for a realpath'd anchor). Everything `fn` does
 * with RELATIVE names (readdir ".", lstat / open / chdir of a child) is resolved against that directory object, not
 * against a path, so an ancestor swapped for a symlink cannot redirect it (Node has no openat; the cwd is the only
 * directory-handle-relative lookup available). Fully synchronous: no other JS observes the changed cwd, and the
 * previous cwd is restored before returning.
 */
function inFontDir<T>(abs: string, id: FsIdentity | null, fn: (here: FsIdentity) => T): T | null {
  let prev: string;
  try {
    prev = process.cwd();
  } catch {
    return null;
  }
  try {
    process.chdir(abs);
  } catch {
    return null;
  }
  try {
    const here = fs.statSync(".");
    if (!here.isDirectory() || (id && !sameObject(here, id))) return null;
    return fn({ dev: here.dev, ino: here.ino });
  } catch {
    return null;
  } finally {
    try {
      process.chdir(prev);
    } catch {
      process.chdir(os.tmpdir());
    }
  }
}

/** Steps into the child directory `name` of the current (verified) directory: a real directory, never a symlink. */
function enterChildDir(name: string): FsIdentity | null {
  const st = fs.lstatSync(name);
  if (st.isSymbolicLink() || !st.isDirectory()) return null;
  process.chdir(name);
  const here = fs.statSync(".");
  // swapped between the lstat and the chdir: the directory we are in is not the one that was checked
  return sameObject(here, st) ? { dev: here.dev, ino: here.ino } : null;
}

/**
 * Resolves a font root component by component from its anchor: the anchor's real path is trusted, then every
 * component is entered relative to the previous, verified directory (a symlink at ANY level is refused).
 * Returns the directory path and its identity, or null.
 */
function anchoredFontDir(root: FontRoot): { dir: string; id: FsIdentity } | null {
  if (!path.isAbsolute(root.anchor) || root.anchor.includes("\0") || root.rel.includes("\0") || path.isAbsolute(root.rel)) return null;
  const parts = root.rel.split(/[\\/]+/).filter(Boolean);
  if (parts.some((p) => p === "." || p === "..")) return null;
  let anchor: string;
  try {
    anchor = fs.realpathSync(root.anchor);
  } catch {
    return null;
  }
  const id = inFontDir(anchor, null, (here) => {
    let cur: FsIdentity | null = here;
    for (const part of parts) {
      cur = enterChildDir(part);
      if (!cur) return null;
    }
    return cur;
  });
  return id ? { dir: path.join(anchor, ...parts), id } : null;
}

/**
 * Family names from font files under `roots`. Every root is validated component by component from its trusted
 * anchor; symlinks (files or dirs, at any level) are never followed. Traversal is bound to verified directory
 * objects ({@link inFontDir}): a directory is listed, its children are lstat'ed / opened by NAME relative to it, and a
 * child directory is only entered later when the path still leads to the very object registered while its parent was
 * bound — an ancestor swapped for a symlink at any moment (before / after a listing, before an open) never redirects
 * the scan. Opened files (O_NOFOLLOW) must be the checked file (fstat dev / ino). Only the header, table directory and
 * the `name` table are read. Hidden system UI families (".SF …") are skipped. No child processes.
 */
export async function listSystemFontFamilies(
  roots: FontRoot[],
  opts: { maxFiles?: number; maxFileBytes?: number; maxDepth?: number; hooks?: FontScanHooks } = {},
): Promise<{ families: string[]; truncated: boolean }> {
  const maxFiles = opts.maxFiles ?? FONT_SCAN_DEFAULTS.maxFiles;
  const maxFileBytes = opts.maxFileBytes ?? FONT_SCAN_DEFAULTS.maxFileBytes;
  const maxDepth = opts.maxDepth ?? FONT_SCAN_DEFAULTS.maxDepth;
  const hooks = opts.hooks;
  const families = new Set<string>();
  let scanned = 0;
  let truncated = false;
  type Entry = { name: string; id: FsIdentity };
  for (const root of roots) {
    const start = anchoredFontDir(root);
    if (!start) continue;
    const queue: Array<{ dir: string; id: FsIdentity; depth: number }> = [{ ...start, depth: 0 }];
    while (queue.length && !truncated) {
      const { dir, id, depth } = queue.shift()!;
      hooks?.beforeReadDir?.(dir);
      const listing = inFontDir(dir, id, () => {
        const entries = fs.readdirSync(".", { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
        hooks?.afterReadDir?.(dir);
        const dirs: Entry[] = [];
        const files: Entry[] = [];
        for (const e of entries) {
          if (e.isSymbolicLink()) continue;
          let st: fs.Stats;
          try {
            st = fs.lstatSync(e.name); // relative to the bound directory, never through a re-resolved path
          } catch {
            continue;
          }
          if (st.isSymbolicLink()) continue;
          if (st.isDirectory()) dirs.push({ name: e.name, id: { dev: st.dev, ino: st.ino } });
          else if (st.isFile() && FONT_FILE_RE.test(e.name) && st.size <= maxFileBytes && st.size >= 12) files.push({ name: e.name, id: { dev: st.dev, ino: st.ino } });
        }
        return { dirs, files };
      });
      if (!listing) continue;
      if (depth < maxDepth) for (const d of listing.dirs) queue.push({ dir: path.join(dir, d.name), id: d.id, depth: depth + 1 });
      for (let i = 0; i < listing.files.length && !truncated; i += 64) {
        const chunk = listing.files.slice(i, i + 64);
        // re-entered by identity: if the directory moved since it was listed, its files are skipped
        inFontDir(dir, id, () => {
          for (const f of chunk) {
            if (scanned >= maxFiles) {
              truncated = true;
              return;
            }
            scanned++;
            hooks?.beforeOpenFile?.(path.join(dir, f.name));
            for (const fam of readFontFileHere(f.name, f.id, maxFileBytes)) if (!fam.startsWith(".")) families.add(fam);
          }
        });
        await new Promise((r) => setImmediate(r));
      }
    }
    if (truncated) break;
  }
  return { families: [...families].sort((a, b) => a.localeCompare(b, "en")), truncated };
}

/** Test seams: run right before a directory is listed / right after its names were read / before a font file is opened. */
export interface FontScanHooks {
  beforeReadDir?: (dir: string) => void;
  afterReadDir?: (dir: string) => void;
  beforeOpenFile?: (file: string) => void;
}

/** Reads `name` relative to the current (verified) directory: O_NOFOLLOW, and it must be the checked file. */
function readFontFileHere(name: string, checked: FsIdentity, maxBytes: number): string[] {
  let fd: number | null = null;
  try {
    // non-blocking + fstat: a font swapped for a FIFO after the check must not block the scan
    const hit = openRegularFileSync(name);
    if (!hit) return [];
    fd = hit.fd;
    const opened = hit.stat;
    if (!sameObject(opened, checked)) return [];
    const size = opened.size;
    if (size > maxBytes || size < 12) return [];
    const handle = fd;
    let budget = 2 * 1024 * 1024;
    return parseFontFamiliesFrom({
      size,
      read: (offset, length) => {
        if ((budget -= length) < 0) return null;
        const out = Buffer.alloc(length);
        return fs.readSync(handle, out, 0, length, offset) === length ? out : null;
      },
    });
  } catch {
    return [];
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

let fontCache: { at: number; families: string[]; truncated: boolean } | null = null;
let fontScan: Promise<{ at: number; families: string[]; truncated: boolean }> | null = null;
const FONT_CACHE_MS = 10 * 60 * 1000;

export async function cachedSystemFontFamilies(): Promise<{ at: number; families: string[]; truncated: boolean }> {
  if (fontCache && Date.now() - fontCache.at < FONT_CACHE_MS) return fontCache;
  fontScan ??= listSystemFontFamilies(systemFontRoots())
    .then((r) => (fontCache = { at: Date.now(), ...r }))
    .finally(() => {
      fontScan = null;
    });
  return fontScan;
}

/** maxPixels: decoded pixels across every image of a lossless WebP stream (CPU / memory bound of the full decode). */
export const IMAGE_REVISION_LIMITS = { maxBytes: 32 * 1024 * 1024, maxSide: 16384, maxPixels: 48_000_000 } as const;

/** PNG / WebP (VP8, VP8L, VP8X) size from the magic bytes; null for anything else. */
export function imageDimensions(buf: Buffer): { mime: "image/png" | "image/webp"; w: number; h: number } | null {
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a && buf.toString("latin1", 12, 16) === "IHDR") {
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    return w > 0 && h > 0 ? { mime: "image/png", w, h } : null;
  }
  if (buf.length >= 30 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") {
    const chunk = buf.toString("latin1", 12, 16);
    let w = 0;
    let h = 0;
    if (chunk === "VP8X") {
      w = buf.readUIntLE(24, 3) + 1;
      h = buf.readUIntLE(27, 3) + 1;
    } else if (chunk === "VP8L") {
      if (buf[20] !== 0x2f) return null;
      const bits = buf.readUInt32LE(21);
      w = (bits & 0x3fff) + 1;
      h = ((bits >>> 14) & 0x3fff) + 1;
    } else if (chunk === "VP8 ") {
      if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
      w = buf.readUInt16LE(26) & 0x3fff;
      h = buf.readUInt16LE(28) & 0x3fff;
    } else return null;
    return w > 0 && h > 0 ? { mime: "image/webp", w, h } : null;
  }
  return null;
}

export function checkImageRevisionBody(
  doc: DocItem,
  body: Record<string, unknown>,
): { ok: true; mime: "image/png" | "image/webp"; base64: string; w: number; h: number } | { ok: false; code: string; error: string } {
  // the same hosted-format decision as the image editor (@3pace/shared): case-insensitive MIME, extension fallback, never SVG
  if (!editableImageMime(doc)) return { ok: false, code: "NOT_IMAGE_DOC", error: "只能为图片编辑器支持的图片文件（PNG / JPEG / WebP / GIF / BMP / AVIF）保存修订" };
  if (body.mime !== "image/png" && body.mime !== "image/webp") return { ok: false, code: "BAD_MIME", error: "图片修订仅接受无损 PNG 或无损 WebP" };
  const mime = body.mime;
  const raw = typeof body.dataBase64 === "string" ? body.dataBase64 : "";
  const base64 = raw.includes(",") ? raw.slice(raw.indexOf(",") + 1) : raw;
  if (!base64 || base64.length > Math.ceil((IMAGE_REVISION_LIMITS.maxBytes * 4) / 3) + 8 || !/^[A-Za-z0-9+/]+=*$/.test(base64)) {
    return { ok: false, code: "BAD_IMAGE", error: `图片数据无效或超过 ${IMAGE_REVISION_LIMITS.maxBytes / 1024 / 1024}MB` };
  }
  const buf = Buffer.from(base64, "base64");
  if (buf.length > IMAGE_REVISION_LIMITS.maxBytes) return { ok: false, code: "TOO_LARGE", error: "图片超过 32MB" };
  const decoded = mime === "image/png" ? verifyPngComplete(buf) : verifyLosslessWebp(buf);
  if (!decoded.ok) return { ok: false, code: decoded.code, error: decoded.error };
  if (decoded.w > IMAGE_REVISION_LIMITS.maxSide || decoded.h > IMAGE_REVISION_LIMITS.maxSide) {
    return { ok: false, code: "TOO_LARGE", error: `图片尺寸超过 ${IMAGE_REVISION_LIMITS.maxSide}×${IMAGE_REVISION_LIMITS.maxSide}` };
  }
  return { ok: true, mime, base64, w: decoded.w, h: decoded.h };
}

/**
 * Lossless WebP revision check (RIFF container walked completely before anything is written): the RIFF size covers
 * exactly the bytes sent (no truncation, no trailing data), every chunk is in bounds (even-padded), the image is a
 * single VP8L bitstream — simple (`VP8L`) or extended (`VP8X` + optional ICCP / EXIF / XMP + `VP8L`) — with a valid
 * VP8L header (signature 0x2f, version 0) whose size matches the VP8X canvas. A lossy `VP8 ` bitstream is refused
 * (LOSSY_WEBP); animation / alpha-plane (`ANIM`, `ANMF`, `ALPH`) and unknown chunks are refused. Then the VP8L
 * bitstream is fully entropy-decoded (`runtime/vp8l.ts`, bounded by IMAGE_REVISION_LIMITS.maxPixels → TOO_LARGE).
 */
export function verifyLosslessWebp(buf: Buffer): { ok: true; w: number; h: number } | { ok: false; code: "BAD_IMAGE" | "LOSSY_WEBP" | "TOO_LARGE"; error: string } {
  const bad = (why: string) => ({ ok: false as const, code: "BAD_IMAGE" as const, error: `WebP 不完整或无效：${why}` });
  if (buf.length < 20 || buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WEBP") return bad("不是 WebP 文件");
  if (buf.readUInt32LE(4) !== buf.length - 8) return bad("RIFF 长度与数据不符（被截断或带有多余数据）");
  const chunks: Array<{ type: string; data: Buffer }> = [];
  let off = 12;
  while (off < buf.length) {
    if (off + 8 > buf.length) return bad("块头被截断");
    const type = buf.toString("latin1", off, off + 4);
    const len = buf.readUInt32LE(off + 4);
    const padded = len + (len & 1);
    if (off + 8 + padded > buf.length) return bad(`${type} 块长度越界`);
    chunks.push({ type, data: buf.subarray(off + 8, off + 8 + len) });
    off += 8 + padded;
  }
  if (chunks.some((c) => c.type === "VP8 ")) return { ok: false, code: "LOSSY_WEBP", error: "图片修订只接受无损 WebP（VP8L），不接受有损 WebP" };
  let canvas: { w: number; h: number } | null = null;
  let rest = chunks;
  if (chunks[0]?.type === "VP8X") {
    const x = chunks[0].data;
    if (x.length !== 10) return bad("VP8X 无效");
    if (x[0]! & 0x02) return bad("不支持动图 WebP");
    canvas = { w: x.readUIntLE(4, 3) + 1, h: x.readUIntLE(7, 3) + 1 };
    rest = chunks.slice(1).filter((c) => c.type !== "ICCP" && c.type !== "EXIF" && c.type !== "XMP ");
  }
  if (rest.length !== 1 || rest[0]!.type !== "VP8L") return bad("必须恰好包含一个无损图像块（VP8L）");
  const l = rest[0]!.data;
  if (l.length < 6 || l[0] !== 0x2f) return bad("VP8L 签名错误");
  const bits = l.readUInt32LE(1);
  const w = (bits & 0x3fff) + 1;
  const h = ((bits >>> 14) & 0x3fff) + 1;
  if (bits >>> 29 !== 0) return bad("VP8L 版本无效");
  if (canvas && (canvas.w !== w || canvas.h !== h)) return bad("VP8X 画布尺寸与图像不符");
  // the whole bitstream is decoded (bounded) — a stream a strict decoder refuses never becomes a revision
  const decoded = decodeVp8l(l, { maxSide: IMAGE_REVISION_LIMITS.maxSide, maxPixels: IMAGE_REVISION_LIMITS.maxPixels });
  if (!decoded.ok) return decoded;
  return { ok: true, w, h };
}

/** Decoded pixel-stream budget for a revision (bytes after inflate). */
const PNG_MAX_INFLATED = 512 * 1024 * 1024;
let PNG_CRC: Uint32Array | null = null;
function pngCrc(buf: Buffer, from: number, to: number): number {
  if (!PNG_CRC) {
    PNG_CRC = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      PNG_CRC[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = from; i < to; i++) c = PNG_CRC[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Full structural decode of a PNG without a native codec: every chunk CRC, a legal IHDR, PLTE for palette images,
 * consecutive IDATs that inflate to EXACTLY the scanline bytes the header implies (Adam7 aware), valid row filter
 * types, IEND last and nothing after it. A truncated or inconsistent file can never become the new revision.
 */
export function verifyPngComplete(buf: Buffer): { ok: true; w: number; h: number } | { ok: false; code: "BAD_IMAGE" | "TOO_LARGE"; error: string } {
  const bad = (why: string) => ({ ok: false as const, code: "BAD_IMAGE" as const, error: `PNG 不完整或已损坏：${why}` });
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) return bad("签名错误");
  let off = 8;
  let ihdr: Buffer | null = null;
  let sawPlte = false;
  let sawIend = false;
  let idatState: "none" | "open" | "closed" = "none";
  const idat: Buffer[] = [];
  while (off < buf.length) {
    if (off + 12 > buf.length) return bad("块被截断");
    const len = buf.readUInt32BE(off);
    if (len > buf.length - off - 12) return bad("块长度越界");
    const type = buf.toString("latin1", off + 4, off + 8);
    if (!/^[A-Za-z]{4}$/.test(type)) return bad("块类型无效");
    const data = buf.subarray(off + 8, off + 8 + len);
    if (pngCrc(buf, off + 4, off + 8 + len) !== buf.readUInt32BE(off + 8 + len)) return bad(`${type} 校验和错误`);
    if (!ihdr && type !== "IHDR") return bad("IHDR 必须是第一个块");
    if (type === "IHDR") {
      if (ihdr || len !== 13) return bad("IHDR 无效");
      ihdr = Buffer.from(data);
    } else if (type === "PLTE") sawPlte = true;
    else if (type === "IDAT") {
      if (idatState === "closed") return bad("IDAT 不连续");
      idatState = "open";
      idat.push(data);
    } else if (type === "IEND") {
      if (len !== 0) return bad("IEND 无效");
      sawIend = true;
      off += 12;
      break;
    } else if (idatState === "open") idatState = "closed";
    off += 12 + len;
  }
  if (!ihdr || !sawIend) return bad("缺少 IEND");
  if (off !== buf.length) return bad("IEND 之后有多余数据");
  if (!idat.length) return bad("没有像素数据");
  const w = ihdr.readUInt32BE(0);
  const h = ihdr.readUInt32BE(4);
  const bd = ihdr[8]!;
  const ct = ihdr[9]!;
  if (!w || !h || ihdr[10] !== 0 || ihdr[11] !== 0 || ihdr[12]! > 1) return bad("IHDR 参数无效");
  const legal: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
  if (!legal[ct]?.includes(bd)) return bad("颜色类型与位深不匹配");
  if (ct === 3 && !sawPlte) return bad("调色板图像缺少 PLTE");
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct as 0 | 2 | 3 | 4 | 6];
  const bitsPerPixel = channels * bd;
  const rows: number[] = []; // scanline byte length (without filter byte), one per row of every pass
  const passes = ihdr[12] === 1 ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  let expected = 0;
  for (const [xs, ys, dx, dy] of passes) {
    const pw = w > xs! ? Math.ceil((w - xs!) / dx!) : 0;
    const ph = h > ys! ? Math.ceil((h - ys!) / dy!) : 0;
    if (!pw || !ph) continue;
    const rb = Math.ceil((pw * bitsPerPixel) / 8);
    expected += ph * (1 + rb);
    if (expected > PNG_MAX_INFLATED) return { ok: false, code: "TOO_LARGE", error: "图片像素数据过大" };
    for (let y = 0; y < ph; y++) rows.push(rb);
  }
  let pixels: Buffer;
  try {
    pixels = inflateSync(Buffer.concat(idat), { maxOutputLength: expected + 1 });
  } catch {
    return bad("像素数据无法解压或长度不符");
  }
  if (pixels.length !== expected) return bad("像素数据长度与尺寸不符");
  let p = 0;
  for (const rb of rows) {
    if (pixels[p]! > 4) return bad("行过滤类型无效");
    p += 1 + rb;
  }
  return { ok: true, w, h };
}

/** Project content policy for an image revision: applies to every actor (owner included), as for any doc edit. */
export function imageRevisionPolicyCard(store: ThreePaceStore, doc: DocItem, actor: VaultActor): Record<string, unknown> | null {
  if (!doc.projectId) return null;
  const project = store.getSnapshotReadOnly().projects.find((p) => p.id === doc.projectId);
  if (!project) return null;
  const snap0 = store.getSnapshotReadOnly();
  const actorUserId = actor.id || snap0.me.id;
  const pp = checkProjectContentPolicy({ project, actorUserId, bot: actor.botId ? snap0.bots.find((b) => b.id === actor.botId) ?? null : null, action: "doc_edit" });
  if (pp.allowed) return null;
  const created = store.mutate("image_revision_policy_card", (snap, helpers) => {
    const bot = resolveSafeBot(snap, actor.botId ?? null);
    const threadId = snap.threads.find((t) => t.id === bot.dmThreadId)?.id ?? snap.threads[0]?.id ?? bot.dmThreadId;
    return createActionCardAndNeedsYou(snap, helpers, {
      threadId,
      bot,
      kind: "permission_confirm",
      surface: "file_share",
      targetName: doc.title,
      actionSummary: pp.reason,
      pendingOp: {
        kind: "project_policy_override",
        docId: doc.id,
        projectId: project.id,
        botId: bot.id,
        callerUserId: actorUserId,
        blockedCode: "PROJECT_CONTENT_POLICY",
        blockedProjectAction: "doc_edit",
        summary: pp.reason,
      },
    });
  });
  return { ok: false, status: "confirmation_required", code: "PROJECT_CONTENT_POLICY", reason: pp.reason, error: pp.reason, actionCard: created.card, needsYou: created.needsYou };
}

/** Project-policy denial (doc_edit) of `actor` on `doc` against a snapshot, or null. Same rule for every actor. */
export function designPolicyDenied(snap: AppBootstrapSnapshot, doc: DocItem, actor: VaultActor): string | null {
  const project = doc.projectId ? snap.projects.find((p) => p.id === doc.projectId) : undefined;
  if (!project) return null;
  const bot = actor.botId ? snap.bots.find((b) => b.id === actor.botId) ?? null : null;
  const pp = checkProjectContentPolicy({ project, actorUserId: actor.id || snap.me.id, bot, action: "doc_edit" });
  return pp.allowed ? null : pp.reason;
}

class PendingDesignRouteRefusal extends Error {
  constructor(
    readonly kind: "ACCESS" | "POLICY" | "DIFF_STALE" | "DEPENDENCY_MISSING",
    message: string,
    readonly ids: string[] = [],
  ) {
    super(message);
  }
}

/**
 * ONE server path for every decision on a pending design proposal — per hunk, an explicit batch scope (artboard +
 * the hunks it depends on) or the whole review:
 *   1. identity from the request context only (unpaired → 401);
 *   2. resource write ACL of the target doc (reject included: it changes the review) → ActionCard on denial;
 *   3. the project content policy (doc_edit, every actor; accept AND reject) → ActionCard on denial;
 *   4. inside ONE store transaction: ACL + policy re-checked on the draft, the scope applied onto the current body
 *      (stale / completeness refusal → 409 DIFF_STALE), every attachment the batch depends on (new assets and existing
 *      asset records the accepted entities reference) must exist and be readable by the actor (else 409
 *      DEPENDENCY_MISSING). Any refusal writes nothing: body, version, review state.
 */
export function decidePendingDesignRoute(
  store: ThreePaceStore,
  guard: GuardContext,
  reviewId: string,
  scope: readonly string[] | "all",
  decision: "accept" | "reject",
): { status: number; payload: Record<string, unknown>; doc?: DocItem } {
  const trusted = requireTrustedActor(guard);
  if (!trusted.ok) return { status: trusted.status, payload: trusted.payload as Record<string, unknown> };
  const actor = trusted.actor;
  const snap0 = store.getSnapshotReadOnly();
  const review0 = snap0.reviewDiffs.find((r) => r.id === reviewId);
  if (!review0?.pendingApply) {
    const message = `Review not found: ${reviewId}`;
    return { status: 404, payload: { ok: false, code: "REVIEW_NOT_FOUND", message, error: message } };
  }
  const doc0 = review0.docId ? (snap0.docs.find((d) => d.id === review0.docId) as DocItem | undefined) : undefined;
  if (!doc0) return { status: 409, payload: { ok: false, code: "DIFF_STALE", message: "目标设计稿已不存在", error: "目标设计稿已不存在" } };
  if (scope !== "all") {
    const known = new Set((review0.hunks ?? []).map((h) => h.id));
    const unknown = scope.find((id) => !known.has(id));
    if (!scope.length || unknown) {
      const message = unknown ? `hunk 不属于该审阅：${unknown}` : "hunkIds 必须是非空数组";
      return { status: 400, payload: { ok: false, code: "BAD_REQUEST", message, error: message } };
    }
  }
  const access = evaluateDocAccess(snap0, doc0, actor, "write");
  if (!access.allowed) return { status: 200, payload: { ...requestDocApproval(store, doc0, actor, "write", access.reason) } };
  // the project content policy governs every decision on the proposal (a reject also settles the review)
  const card = imageRevisionPolicyCard(store, doc0, actor);
  if (card) return { status: 200, payload: card };
  try {
    const out = store.mutate(decision === "accept" ? "review_hunks_accept" : "review_hunks_reject", (draft, helpers) => {
      const r = draft.reviewDiffs.find((x) => x.id === reviewId);
      const d = r?.docId ? draft.docs.find((x) => x.id === r.docId) : undefined;
      if (!r?.pendingApply || !d) throw new PendingDesignRouteRefusal("DIFF_STALE", "审阅或目标设计稿已变化，请刷新后重试");
      const recheck = evaluateDocAccess(draft, d, actor, "write");
      if (!recheck.allowed) throw new PendingDesignRouteRefusal("ACCESS", recheck.reason);
      const policy = designPolicyDenied(draft, d, actor);
      if (policy) throw new PendingDesignRouteRefusal("POLICY", policy);
      if (scope !== "all") {
        // an explicit batch is settled exactly as requested or not at all: a hunk decided meanwhile (by another
        // request, another device) makes the whole batch stale instead of silently shrinking it
        const settled = scope.filter((id) => (r.hunks ?? []).find((h) => h.id === id)?.status !== "pending");
        if (settled.length) throw new PendingDesignRouteRefusal("DIFF_STALE", "批次中有修改已被处理，整批未写入，请刷新后重新选择", settled);
      }
      const ids = scope === "all" ? (r.hunks ?? []).filter((h) => h.status === "pending").map((h) => h.id) : [...scope];
      const beforeAssets = designAttachmentIds(d.content ?? "");
      const decided = decidePendingDesignHunks(draft, helpers, r, ids, decision);
      if (!decided.ok) throw new PendingDesignRouteRefusal("DIFF_STALE", decided.reason, decided.ids);
      if (decision === "accept") {
        // every attachment this batch depends on: newly referenced ones AND existing asset records the accepted
        // entities point at (a new image layer reusing an asset whose file is gone must not land)
        const reads = attachmentReadPolicy(draft, { actor, doc: d, dataDir: store.dataDir });
        const needed = batchAttachmentIds(decided.doc.content ?? "", (r.hunks ?? []).filter((h) => ids.includes(h.id)));
        for (const att of designAttachmentIds(decided.doc.content ?? "")) if (!beforeAssets.has(att)) needed.add(att);
        for (const att of needed) {
          const hit = resolveAttachmentById(store.dataDir, att);
          if (!hit || !readableRegularFile(hit.fullPath) || !reads(att, hit.storedName.slice(att.length + 1))) {
            throw new PendingDesignRouteRefusal("DEPENDENCY_MISSING", `依赖的图片附件 ${att} 已不存在或不可读，整批未写入。请移除引用它的改动后再接受。`, [att]);
          }
        }
      }
      return { review: structuredClone(decided.review) as ReviewDiffItem, doc: structuredClone(decided.doc) as DocItem };
    });
    return { status: 200, payload: { ok: true, review: out.review, doc: out.doc }, doc: out.doc };
  } catch (err) {
    if (!(err instanceof PendingDesignRouteRefusal)) throw err;
    if (err.kind === "ACCESS") return { status: 200, payload: { ...requestDocApproval(store, doc0, actor, "write", err.message) } };
    if (err.kind === "POLICY") {
      return { status: 200, payload: imageRevisionPolicyCard(store, doc0, actor) ?? { ok: false, code: "PROJECT_CONTENT_POLICY", message: err.message, error: err.message } };
    }
    const headVersionId = store.vault?.getHead(doc0.id)?.versionId ?? null;
    return { status: 409, payload: { ok: false, code: err.kind, message: err.message, error: err.message, ids: err.ids, headVersionId } };
  }
}

/**
 * A batch dependency is usable only if it opens (without following a link) as a REGULAR file and its first byte can
 * actually be read: a same-named directory, a symlink or an unreadable file is as good as missing.
 */
function readableRegularFile(file: string): boolean {
  // non-blocking open (a FIFO must not hang the transaction), O_NOFOLLOW, fstat-verified regular file
  const opened = openRegularFileSync(file);
  if (!opened) return false;
  try {
    if (opened.stat.size === 0) return false;
    return fs.readSync(opened.fd, Buffer.alloc(1), 0, 1, 0) === 1;
  } catch {
    return false;
  } finally {
    fs.closeSync(opened.fd);
  }
}

/** Most hunk ids one batch decision may carry; a larger batch is refused (400), never truncated. */
export const DESIGN_BATCH_LIMIT = 5000;

/** Node fields that point at another node whose pixels the referencing node needs (mosaic target, clip mask). */
const NODE_DEPENDENCY_KEYS = ["targetId", "maskId"] as const;

/**
 * Attachment ids the given hunks depend on in the resulting scene: assets the hunks write, assets referenced by the
 * nodes they write (`assetId`), and — transitively — the assets of every node those nodes depend on through
 * `NODE_DEPENDENCY_KEYS` (a mosaic over an existing image needs that image's attachment), all resolved through the
 * RESULT scene.
 */
function batchAttachmentIds(resultText: string, hunks: readonly { after: string }[]): Set<string> {
  const out = new Set<string>();
  if (!isDesignContent(resultText)) return out;
  const { assets, nodes } = parseScene(resultText).scene;
  const addAsset = (assetId: unknown) => {
    const att = typeof assetId === "string" ? assets.get(assetId)?.attachmentId : undefined;
    if (att) out.add(att);
  };
  const queue: string[] = [];
  for (const h of hunks) {
    for (const line of h.after.split("\n")) {
      let e: Record<string, unknown>;
      try {
        e = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (!e || typeof e !== "object") continue;
      if (e.t === "asset") addAsset(e.id);
      else if (e.t === "node" && typeof e.id === "string") queue.push(e.id);
    }
  }
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const n = nodes.get(id) as unknown as Record<string, unknown> | undefined;
    if (!n) continue;
    addAsset(n.assetId);
    for (const key of NODE_DEPENDENCY_KEYS) if (typeof n[key] === "string") queue.push(n[key] as string);
  }
  return out;
}

/** Attachment ids referenced by the bitmap assets of a design scene body (empty for non-scene bodies). */
function designAttachmentIds(text: string): Set<string> {
  if (!isDesignContent(text)) return new Set();
  return new Set([...parseScene(text).scene.assets.values()].map((a) => a.attachmentId));
}

/**
 * Write-first (already applied) review of a design / image edit-layer doc: before any accept / revert / per-hunk
 * decision, the same gate as a pending proposal — trusted identity (401), write ACL and the project content policy
 * (approval cards). Null when the review is not a design review or the caller may decide it.
 */
export function designReviewGate(store: ThreePaceStore, guard: GuardContext, reviewId: string): { status: number; payload: Record<string, unknown> } | null {
  const snap = store.getSnapshotReadOnly();
  const r = snap.reviewDiffs.find((x) => x.id === reviewId);
  const doc = r?.docId ? snap.docs.find((d) => d.id === r.docId) : undefined;
  if (!r || r.pendingApply || !doc || !isDesignTarget(doc)) return null;
  const trusted = requireTrustedActor(guard);
  if (!trusted.ok) return { status: trusted.status, payload: trusted.payload as Record<string, unknown> };
  const access = evaluateDocAccess(snap, doc, trusted.actor, "write");
  if (!access.allowed) return { status: 200, payload: { ...requestDocApproval(store, doc, trusted.actor, "write", access.reason) } };
  const card = imageRevisionPolicyCard(store, doc, trusted.actor);
  return card ? { status: 200, payload: card } : null;
}

/**
 * Per-hunk REJECT on a design (or image edit-layer) review: the body the revert would save must still be a complete
 * scene (no orphaned parent / mask / mosaic target / bitmap asset). Otherwise the decision is refused atomically
 * (409, nothing written, the hunk stays pending). Runs only for a trusted caller who may write the doc; everything
 * else falls through to the vault route's own checks (approval cards).
 */
export function designRejectGuard(store: ThreePaceStore, guard: GuardContext, reviewId: string, hunkId: string): Record<string, unknown> | null {
  const snap = store.getSnapshotReadOnly();
  const r = snap.reviewDiffs.find((x) => x.id === reviewId);
  // pending proposals: rejecting never writes the official body, so there is nothing to orphan
  if (!r?.docId || !r.hunks?.length || r.pendingApply || !isDesignContent(r.afterText)) return null;
  const doc = snap.docs.find((d) => d.id === r.docId);
  if (!doc || !isDesignTarget(doc)) return null;
  const h = r.hunks.find((x) => x.id === hunkId);
  if (!h || h.status !== "pending" || !r.hunks.every((x) => x.anchor.kind === "text")) return null;
  const trusted = requireTrustedActor(guard);
  if (!trusted.ok || !evaluateDocAccess(snap, doc, trusted.actor, "write").allowed) return null;
  const rejected = r.hunks.filter((x) => x.status === "rejected").map((x) => x.id);
  const verdict = checkDesignIntegrity(applyHunkDecisions(r.afterText, r.hunks, [...rejected, hunkId]));
  if (verdict.ok) return null;
  const message = `单独撤回这一处会留下失效引用（${verdict.reason}）。请先撤回依赖它的改动，或整体撤回。`;
  return { ok: false, code: "DIFF_STALE", reason: verdict.code, message, error: message, ids: verdict.ids, headVersionId: store.vault?.getHead(doc.id)?.versionId ?? null };
}

/* ------------------------------------------------------------------ */
/* Track 6 · slide editor routes                                        */
/* ------------------------------------------------------------------ */

export function slideFail(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return { status, payload: { ok: false, code, message, error: message, ...extra } };
}

/**
 * Generic PATCH of a slide deck, on the RAW request body: trusted identity (401), write ACL + project content policy
 * (approval cards, never a silent 403), only whitelisted fields (never kind / owner / grants / visibility / derived
 * slides / other tracks' transport fields), never the official deck from a bot (AI edits are slide_apply_ops
 * proposals), and content only as a strictly valid canonical deck (lexical scan before JSON.parse; anything the
 * loader would drop or rewrite → 400 SLIDE_CONTENT_INVALID). Any refusal writes nothing.
 */
export function slidePatchGate(
  store: ThreePaceStore,
  req: IncomingMessage,
  url: URL,
  remote: Parameters<typeof resolveRequestActor>[3],
  doc: DocItem,
  body: Record<string, unknown>,
): { status: number; payload: unknown } | null {
  const snap = store.getSnapshotReadOnly();
  const actor = resolveRequestActor(snap, req, url, remote);
  if (actor.untrusted) return slideFail(401, "PAIRING_REQUIRED", "需要手机配对令牌才能修改幻灯片");
  const access = evaluateDocAccess(snap, doc, actor, "write");
  if (!access.allowed) return { status: 200, payload: { ...requestDocApproval(store, doc, actor, "write", access.reason) } };
  const card = imageRevisionPolicyCard(store, doc, actor);
  if (card) return { status: 200, payload: card };
  const forbidden = Object.keys(body).filter((k) => !SLIDE_PATCH_FIELDS.has(k) && !SLIDE_PATCH_IDENTITY_FIELDS.has(k));
  if (forbidden.length) {
    return slideFail(400, forbidden.includes("kind") ? "SLIDE_KIND_IMMUTABLE" : "SLIDE_PATCH_FIELD_FORBIDDEN", `幻灯片不允许通过通用接口修改这些字段：${forbidden.join(", ")}`, { fields: forbidden });
  }
  if ("title" in body && (typeof body.title !== "string" || !body.title.trim())) return slideFail(400, "BAD_REQUEST", "title 必须是非空字符串");
  if ("pinned" in body && typeof body.pinned !== "boolean") return slideFail(400, "BAD_REQUEST", "pinned 必须是布尔值");
  if ("content" in body) {
    if (actor.botId) return slideFail(400, "SLIDE_PROPOSAL_REQUIRED", "Bot 不能直接改写幻灯片正文，请用 slide_apply_ops 提交待审提案");
    const check = checkSlideContentSubmission(body.content);
    if (!check.ok) return slideFail(400, "SLIDE_CONTENT_INVALID", `幻灯片内容无效：${check.reason}`, { integrity: check.code });
  }
  return null;
}

/**
 * Bitmaps a deck export needs, read for `actor`: every image asset's attachment must resolve inside attachments/,
 * open as a regular file without following a link, and pass the caller's attachment read policy. All or nothing.
 */
export function slideImagesForExport(
  store: ThreePaceStore,
  actor: VaultActor,
  doc: DocItem,
  deck: SlideDeck,
): { ok: true; bytes: Map<string, Buffer> } | { ok: false; message: string; ids: string[] } {
  const reads = attachmentReadPolicy(store.getSnapshotReadOnly(), { actor, doc, dataDir: store.dataDir });
  const bytes = new Map<string, Buffer>();
  const missing: string[] = [];
  const attRoot = (() => {
    try {
      return fs.realpathSync(path.join(store.dataDir, "attachments"));
    } catch {
      return null;
    }
  })();
  for (const a of slideExportAssets(deck) as DesignAsset[]) {
    const hit = resolveAttachmentById(store.dataDir, a.attachmentId);
    let ok = false;
    if (hit && attRoot && reads(a.attachmentId, hit.storedName.slice(a.attachmentId.length + 1))) {
      let real: string | null = null;
      try {
        // the stored file itself must not be a symlink, and its real location must stay inside attachments/
        // (compare real paths on both sides: tmp / data roots may themselves sit behind a symlink, e.g. /var → /private/var)
        real = fs.lstatSync(hit.fullPath).isSymbolicLink() ? null : fs.realpathSync(hit.fullPath);
      } catch {
        real = null;
      }
      if (real && real.startsWith(attRoot + path.sep)) {
        const opened = openRegularFileSync(hit.fullPath);
        if (opened) {
          try {
            if (opened.stat.size > 0 && opened.stat.size <= 32 * 1024 * 1024) {
              const buf = Buffer.alloc(opened.stat.size);
              let off = 0;
              while (off < buf.length) {
                const n = fs.readSync(opened.fd, buf, off, buf.length - off, off);
                if (n <= 0) break;
                off += n;
              }
              if (off === buf.length) {
                bytes.set(a.id, buf);
                ok = true;
              }
            }
          } finally {
            fs.closeSync(opened.fd);
          }
        }
      }
    }
    if (!ok) missing.push(a.attachmentId);
  }
  if (missing.length) return { ok: false, message: `幻灯片引用的图片附件不存在或不可读：${missing.slice(0, 8).join(", ")}，未导出`, ids: missing };
  return { ok: true, bytes };
}

class PendingSlideRouteRefusal extends Error {
  constructor(
    readonly kind: "ACCESS" | "POLICY" | "DIFF_STALE" | "DEPENDENCY_MISSING" | "VERSION_NOT_FOUND",
    message: string,
    readonly ids: string[] = [],
  ) {
    super(message);
  }
}

/**
 * ONE server path for every decision on a pending slide proposal — per hunk, per slide (its hunk ids), an explicit
 * batch or the whole review:
 *   1. identity from the request context only (unpaired → 401); review must exist (404); scope ids must belong to it;
 *   2. write ACL + project content policy → approval cards on denial (re-checked inside the transaction);
 *   3. idempotent retries: hunks already settled the SAME way are skipped (all of them → 200, nothing written);
 *      a hunk settled the OTHER way makes the request stale (409 DIFF_STALE with the real headVersionId);
 *   4. the proposal's base version must still exist in the vault (409 VERSION_NOT_FOUND);
 *   5. accept: the scope applies onto the current deck entity by entity (stale / incomplete → 409 DIFF_STALE) and every
 *      bitmap attachment the batch depends on must exist and be readable by the actor (409 DEPENDENCY_MISSING).
 * Any refusal writes nothing: deck, version, review state.
 */
export function decidePendingSlideRoute(
  store: ThreePaceStore,
  guard: GuardContext,
  reviewId: string,
  scope: readonly string[] | "all",
  decision: "accept" | "reject",
): { status: number; payload: Record<string, unknown>; doc?: DocItem; changed?: boolean } {
  const trusted = requireTrustedActor(guard);
  if (!trusted.ok) return { status: trusted.status, payload: trusted.payload as Record<string, unknown> };
  const actor = trusted.actor;
  const snap0 = store.getSnapshotReadOnly();
  const review0 = snap0.reviewDiffs.find((r) => r.id === reviewId);
  if (!review0?.pendingApply) {
    const message = `Review not found: ${reviewId}`;
    return { status: 404, payload: { ok: false, code: "REVIEW_NOT_FOUND", message, error: message } };
  }
  const doc0 = review0.docId ? (snap0.docs.find((d) => d.id === review0.docId) as DocItem | undefined) : undefined;
  const head = () => (doc0 ? store.vault?.getHead(doc0.id)?.versionId ?? null : null);
  if (!doc0 || doc0.kind !== "slide") return { status: 409, payload: { ok: false, code: "DIFF_STALE", message: "目标幻灯片已不存在", error: "目标幻灯片已不存在", headVersionId: head() } };
  if (scope !== "all") {
    if (scope.length > SLIDE_BATCH_LIMIT) {
      const message = `一次最多裁决 ${SLIDE_BATCH_LIMIT} 处修改（收到 ${scope.length} 处），整批未写入`;
      return { status: 400, payload: { ok: false, code: "BATCH_TOO_LARGE", message, error: message, limit: SLIDE_BATCH_LIMIT } };
    }
    const known = new Set((review0.hunks ?? []).map((h) => h.id));
    const unknown = scope.find((id) => !known.has(id));
    if (!scope.length || unknown) {
      const message = unknown ? `hunk 不属于该审阅：${unknown}` : "hunkIds 必须是非空数组";
      return { status: 400, payload: { ok: false, code: "BAD_REQUEST", message, error: message } };
    }
  }
  const access = evaluateDocAccess(snap0, doc0, actor, "write");
  if (!access.allowed) return { status: 200, payload: { ...requestDocApproval(store, doc0, actor, "write", access.reason) } };
  const card = imageRevisionPolicyCard(store, doc0, actor);
  if (card) return { status: 200, payload: card };
  const settledAs = decision === "accept" ? "accepted" : "rejected";
  const opposite = decision === "accept" ? "rejected" : "accepted";
  try {
    const out = store.mutate(decision === "accept" ? "review_hunks_accept" : "review_hunks_reject", (draft, helpers) => {
      const r = draft.reviewDiffs.find((x) => x.id === reviewId);
      const d = r?.docId ? draft.docs.find((x) => x.id === r.docId) : undefined;
      if (!r?.pendingApply || !d || d.kind !== "slide") throw new PendingSlideRouteRefusal("DIFF_STALE", "审阅或目标幻灯片已变化，请刷新后重试");
      const recheck = evaluateDocAccess(draft, d, actor, "write");
      if (!recheck.allowed) throw new PendingSlideRouteRefusal("ACCESS", recheck.reason);
      const policy = designPolicyDenied(draft, d, actor);
      if (policy) throw new PendingSlideRouteRefusal("POLICY", policy);
      const all = r.hunks ?? [];
      const requested = scope === "all" ? all : all.filter((h) => scope.includes(h.id));
      const crossed = requested.filter((h) => h.status === opposite).map((h) => h.id);
      if (crossed.length) throw new PendingSlideRouteRefusal("DIFF_STALE", `其中 ${crossed.length} 处修改已被${decision === "accept" ? "拒绝" : "接受"}，整批未写入，请刷新后重新选择`, crossed);
      const ids = requested.filter((h) => h.status === "pending").map((h) => h.id);
      if (!ids.length) return { review: structuredClone(r) as ReviewDiffItem, doc: structuredClone(d) as DocItem, changed: false, idempotent: true };
      // a proposal is only ever applied on top of a base version the vault can prove: a missing / empty / unknown
      // base (or no version store at all) is refused, never treated as "no baseline check"
      if (decision === "accept") {
        const base = typeof r.baseVersionId === "string" ? r.baseVersionId.trim() : "";
        if (!base || !store.vault || !store.vault.getVersionMeta(d.id, base)) {
          throw new PendingSlideRouteRefusal("VERSION_NOT_FOUND", base ? `提案基线版本 ${base} 不存在，无法安全应用，未写入` : "提案缺少可信的基线版本，无法安全应用，未写入。请让 AI 基于最新版本重新提议。");
        }
      }
      const decided = decidePendingSlideHunks(draft, helpers, r, ids, decision, actor.isLocal ? draft.me.id : actor.id || draft.me.id);
      if (!decided.ok) throw new PendingSlideRouteRefusal(decided.code, decided.reason, decided.ids);
      if (decision === "accept") {
        const reads = attachmentReadPolicy(draft, { actor, doc: d, dataDir: store.dataDir });
        const needed = slideBatchAttachmentIds(decided.doc.content ?? "", all.filter((h) => ids.includes(h.id)));
        for (const att of needed) {
          const hit = resolveAttachmentById(store.dataDir, att);
          if (!hit || !readableRegularFile(hit.fullPath) || !reads(att, hit.storedName.slice(att.length + 1))) {
            throw new PendingSlideRouteRefusal("DEPENDENCY_MISSING", `依赖的图片附件 ${att} 已不存在或不可读，整批未写入。请移除引用它的改动后再接受。`, [att]);
          }
        }
      }
      return { review: structuredClone(decided.review) as ReviewDiffItem, doc: structuredClone(decided.doc) as DocItem, changed: decided.changed, idempotent: false };
    });
    return { status: 200, payload: { ok: true, review: out.review, doc: out.doc, ...(out.idempotent ? { idempotent: true } : {}) }, doc: out.doc, changed: out.changed };
  } catch (err) {
    if (!(err instanceof PendingSlideRouteRefusal)) throw err;
    if (err.kind === "ACCESS") return { status: 200, payload: { ...requestDocApproval(store, doc0, actor, "write", err.message) } };
    if (err.kind === "POLICY") {
      return { status: 200, payload: imageRevisionPolicyCard(store, doc0, actor) ?? { ok: false, code: "PROJECT_CONTENT_POLICY", message: err.message, error: err.message } };
    }
    return { status: 409, payload: { ok: false, code: err.kind, message: err.message, error: err.message, ids: err.ids, headVersionId: head() } };
  }
}
