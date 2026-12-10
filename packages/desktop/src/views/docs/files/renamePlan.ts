/**
 * Track 9 batch archive-rename / move. Deterministic tidy plans and AI proposals (`propose_file_ops`) both become
 * Track 0 `file_ops` reviews; the server applies each accepted hunk (stale-checked) — the client never patches
 * titles directly.
 */
import type { ReviewDiffItem } from "@3pace/shared";
import type { FileRow } from "./vfs";

export interface RenamePlanItem {
  docId: string;
  before: string;
  after: string;
}

export const MAX_NAME_LENGTH = 200;

const COPY_SUFFIX = [/\s*(?:副本|拷贝|copy)$/i, /\s*[（(]\d+[)）]$/];

function splitExt(name: string, ext: string): [string, string] {
  if (ext && name.toLowerCase().endsWith(`.${ext}`)) return [name.slice(0, -(ext.length + 1)), name.slice(-(ext.length + 1))];
  return [name, ""];
}

function tidyStem(stem: string): string {
  let s = stem.replace(/\s+/g, " ").trim();
  for (let changed = true; changed; ) {
    changed = false;
    for (const re of COPY_SUFFIX) {
      const next = s.replace(re, "").trim();
      if (next !== s && next) {
        s = next;
        changed = true;
      }
    }
  }
  return s;
}

function ymd(ts: number, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ts);
}

export function buildTidyRenamePlan(
  rows: readonly FileRow[],
  opts: { datePrefix?: boolean; timeZone?: string } = {},
): RenamePlanItem[] {
  const taken = new Set<string>();
  const proposals: Array<{ row: FileRow; after: string }> = [];
  for (const row of rows) {
    if (!row.docId || row.source !== "doc") continue;
    const [stem, extPart] = splitExt(row.name, row.ext);
    let next = tidyStem(stem);
    if (opts.datePrefix && row.updatedAt && !/^\d{4}-\d{2}-\d{2}/.test(next)) next = `${ymd(row.updatedAt, opts.timeZone)} ${next}`;
    proposals.push({ row, after: `${next}${extPart}` });
  }
  // Unchanged names keep their slot first so renamed items never collide with them.
  for (const p of proposals) if (p.after === p.row.name) taken.add(p.after.toLowerCase());
  const plan: RenamePlanItem[] = [];
  for (const p of proposals) {
    if (p.after === p.row.name) continue;
    let candidate = p.after;
    const [stem, extPart] = splitExt(p.after, p.row.ext);
    for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) candidate = `${stem} (${n})${extPart}`;
    taken.add(candidate.toLowerCase());
    if (candidate !== p.row.name) plan.push({ docId: p.row.docId!, before: p.row.name, after: candidate });
  }
  return plan;
}

export function validateNewName(name: unknown): string | null {
  if (typeof name !== "string") return "名称必须是字符串";
  const n = name.trim();
  if (!n) return "名称为空";
  if (n.length > MAX_NAME_LENGTH) return `名称超过 ${MAX_NAME_LENGTH} 字`;
  if (/[/\\]/.test(n)) return "名称不能包含路径分隔符";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(n)) return "名称包含控制字符";
  if (n === "." || n === "..") return "名称非法";
  return null;
}

/** One reviewable row: a pending hunk of a Track 0 `file_ops` review that targets one of the selected docs. */
export interface FileOpReviewItem {
  reviewId: string;
  hunkId: string;
  docId: string;
  before: string;
  after: string;
  botName: string;
}

/**
 * Pending hunks of `file_ops` reviews (AI proposals arrive through the live snapshot) that touch the selected
 * docs, newest review first; one item per doc.
 */
export function pendingFileOpItems(reviews: readonly ReviewDiffItem[] | undefined, rows: readonly FileRow[]): FileOpReviewItem[] {
  const wanted = new Set(rows.map((r) => r.docId).filter((id): id is string => Boolean(id)));
  const out: FileOpReviewItem[] = [];
  const seen = new Set<string>();
  const sorted = [...(reviews ?? [])].filter((r) => r.kind === "file_ops" && (r.status === "pending" || r.status === "partial"));
  sorted.sort((a, b) => b.createdAt - a.createdAt);
  for (const r of sorted) {
    for (const op of r.fileOps ?? []) {
      const h = r.hunks?.find((x) => x.id === op.hunkId);
      if (!h || h.status !== "pending" || !wanted.has(op.docId) || seen.has(op.docId)) continue;
      seen.add(op.docId);
      out.push({ reviewId: r.id, hunkId: h.id, docId: op.docId, before: h.before, after: h.after, botName: r.botName });
    }
  }
  return out;
}

/**
 * Applies a review through the server (Track 0 per-hunk decisions): accepted items are applied with a stale check,
 * unchecked ones are rejected (recorded, nothing written). Sequential so each result is attributable.
 */
export async function decideFileOpItems(
  items: readonly FileOpReviewItem[],
  accepted: ReadonlySet<string>,
  decide: (reviewId: string, hunkId: string, decision: "accept" | "reject") => Promise<{ ok: boolean }>,
): Promise<{ applied: string[]; failed: string[]; skipped: string[] }> {
  const res = { applied: [] as string[], failed: [] as string[], skipped: [] as string[] };
  for (const item of items) {
    const accept = accepted.has(item.docId);
    let ok = false;
    try {
      ok = (await decide(item.reviewId, item.hunkId, accept ? "accept" : "reject")).ok;
    } catch {
      ok = false;
    }
    if (!accept) res.skipped.push(item.docId);
    else (ok ? res.applied : res.failed).push(item.docId);
  }
  return res;
}
