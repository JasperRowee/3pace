/**
 * @3pace/kernel deliverables — pure filename classification, canonical stem extraction,
 * deduplication, and companion preview PNG suppression across server, desktop, and mobile.
 */

import type { DeliverableItem, DeliverableKind } from './contracts.ts';

/** Minimal shape needed to filter; full DeliverableItem satisfies it. */
export type DeliverableLike = Pick<DeliverableItem, 'id' | 'name' | 'path'>;

const EXT_KIND: Readonly<Record<string, DeliverableKind>> = (() => {
  const groups: readonly (readonly [DeliverableKind, readonly string[]])[] = [
    ['pdf', ['pdf']],
    ['document', ['doc', 'docx', 'odt', 'rtf', 'pages', 'txt']],
    ['spreadsheet', ['xls', 'xlsx', 'xlsm', 'ods', 'csv', 'tsv', 'numbers']],
    ['presentation', ['ppt', 'pptx', 'odp', 'key']],
    ['image', ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'heic', 'tif', 'tiff', 'avif', 'ico']],
    ['markdown', ['md', 'markdown', 'mdx']],
    ['html', ['html', 'htm']],
    ['code', [
      'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift',
      'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'php', 'sh', 'bash', 'zsh', 'sql', 'json', 'yaml',
      'yml', 'toml', 'xml', 'css', 'scss', 'vue',
    ]],
    ['archive', ['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar']],
    ['audio', ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus']],
    ['video', ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v']],
  ];
  const map = Object.create(null) as Record<string, DeliverableKind>;
  for (const [kind, exts] of groups) {
    for (const ext of exts) map[ext] = kind;
  }
  return Object.freeze(map);
})();

const ANCHOR_EXTS: ReadonlySet<string> = new Set(['pdf', 'docx', 'xlsx', 'pptx', 'doc', 'xls', 'ppt']);
const COMPANION_EXTS: ReadonlySet<string> = new Set(['png']);
const ANCHOR_EXT_TAIL = /\.(?:pdf|docx|xlsx|pptx|doc|xls|ppt)$/;
const PAGE_SUFFIX = /(?:[\s._-]+(?:page|pg|p|slide|sheet)?|page|slide|sheet)[\s._-]*\d{1,4}$/;
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

function baseName(pathOrName: string): string {
  let raw = pathOrName.trim();
  let retryTailDecode = false;
  if (URL_SCHEME.test(raw)) {
    const cut = raw.search(/[?#]/);
    if (cut !== -1) raw = raw.slice(0, cut);
    try {
      raw = decodeURIComponent(raw);
    } catch {
      retryTailDecode = true;
    }
  }
  const slash = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'));
  let tail = slash === -1 ? raw : raw.slice(slash + 1);
  if (retryTailDecode) {
    try { tail = decodeURIComponent(tail); } catch { /* keep raw segment */ }
  }
  return tail.normalize('NFC').trim();
}

function extOf(pathOrName: string): string {
  const base = baseName(pathOrName);
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

function companionCandidates(stem: string): string[] {
  if (!stem) return [];
  const s1 = stem.replace(ANCHOR_EXT_TAIL, '').trim();
  const out: string[] = [];
  for (const c of [stem, s1, stem.replace(PAGE_SUFFIX, '').trim(), s1.replace(PAGE_SUFFIX, '').trim()]) {
    if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

function labelOf(item: Pick<DeliverableItem, 'name' | 'path'>): string {
  return item.name.trim() || item.path;
}

function collectAnchorStems(items: readonly Pick<DeliverableItem, 'name' | 'path'>[]): Set<string> {
  const anchors = new Set<string>();
  for (const item of items) {
    const label = labelOf(item);
    if (ANCHOR_EXTS.has(extOf(label))) {
      const stem = deliverableStem(label);
      if (stem) anchors.add(stem);
    }
  }
  return anchors;
}

/** Canonical lowercase NFC stem without final extension; preserves page suffixes and dotfiles. */
export function deliverableStem(name: string): string {
  const base = baseName(name).toLowerCase();
  const dot = base.lastIndexOf('.');
  return (dot > 0 ? base.slice(0, dot) : base).trim();
}

/** Classify a deliverable strictly by filename extension; never throws. */
export function classifyDeliverable(pathOrName: string): DeliverableKind {
  return EXT_KIND[extOf(pathOrName)] ?? 'other';
}

/** True when `item` is a preview PNG matching an anchor document/spreadsheet/presentation sibling. */
export function isCompanionPreviewImage(
  item: Pick<DeliverableItem, 'name' | 'path'>,
  siblings: readonly Pick<DeliverableItem, 'name' | 'path'>[],
): boolean {
  const label = labelOf(item);
  if (!COMPANION_EXTS.has(extOf(label))) return false;
  const anchors = collectAnchorStems(siblings);
  return anchors.size > 0 && companionCandidates(deliverableStem(label)).some((c) => anchors.has(c));
}

/** Dedupe deliverables by `id || path` (first wins) and drop companion preview PNGs in O(n). */
export function filterDeliverables<T extends DeliverableLike>(items: readonly T[]): T[] {
  if (items.length === 0) return [];
  const seen = new Set<string>();
  const deduped: T[] = [];
  for (const item of items) {
    const key = item.id || item.path;
    if (key) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    deduped.push(item);
  }
  const anchors = collectAnchorStems(deduped);
  if (anchors.size === 0) return deduped;
  return deduped.filter((item) => {
    const label = labelOf(item);
    return !COMPANION_EXTS.has(extOf(label)) || !companionCandidates(deliverableStem(label)).some((c) => anchors.has(c));
  });
}
