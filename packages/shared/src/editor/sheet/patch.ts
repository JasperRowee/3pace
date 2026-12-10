/**
 * Workbook saves that carry their base (6.2 收口 · #3).
 *
 * A save is a per-cell patch: every change names the value it was made FROM (`before`) and the value it writes
 * (`after`). The server applies a change only when the cell still holds `before` (or already holds `after`), so two
 * devices that edited different cells of the same version both land, and the same cell edited differently is a
 * conflict instead of a silent overwrite. Tab add / delete / meta (title, widths, merges …) travel the same way.
 * Huge structural edits (e.g. inserting rows above 50k filled rows) fall back to a full workbook guarded by the base
 * fingerprint — refused when anything changed meanwhile.
 *
 * Why not the vault head version as the base: versions coalesce for the same person within a window, so desktop and
 * phone of one user share a head id while the body moves on — a content base is the only reliable one.
 */
import type { SheetCell, SheetTab } from "../../models.ts";
import { formatA1Cell, quoteSheetName } from "./a1.ts";
import { conditionalFormatWriteProblem } from "./validate.ts";

export interface SheetCellChange {
  sheetId: string;
  r: number;
  c: number;
  /** null = empty cell */
  before: SheetCell | null;
  after: SheetCell | null;
}

/** Tab-level change. For an existing tab before/after hold the tab WITHOUT rows; null = tab absent (add / delete,
 * then the other side is the full tab with rows). */
export interface SheetTabChange {
  sheetId: string;
  before: Partial<SheetTab> | null;
  after: Partial<SheetTab> | null;
}

export interface SheetWorkbookPatch {
  v: 1;
  cells: SheetCellChange[];
  tabs: SheetTabChange[];
  /** tab order after the change (only when it changed) */
  order?: string[];
}

export type SheetPatchResult = { ok: true; sheets: SheetTab[] } | { ok: false; conflicts: string[] };

export type SheetSave = { sheetPatch: SheetWorkbookPatch } | { sheets: SheetTab[]; baseSheetsFingerprint: string };

export const SHEET_PATCH_LIMITS = { maxCells: 200_000, maxTabs: 200, maxRow: 1_048_576, maxCol: 16_384 } as const;

/* ---------------------------------------------------------------------------------------------- canonical form */

function stable(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : stable(v))).join(",")}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
    .join(",")}}`;
}

/** Empty / missing cells are one value (null), so `{ raw: "" }` and a hole never look like an edit. */
function normCell(cell: SheetCell | null | undefined): SheetCell | null {
  if (!cell) return null;
  const keys = Object.keys(cell).filter((k) => (cell as unknown as Record<string, unknown>)[k] !== undefined);
  if (keys.length === 0 || (keys.length === 1 && keys[0] === "raw" && !cell.raw)) return null;
  return cell;
}
/** Fast content equality of two cells (no serialisation on the common raw-only path). */
function sameCell(a: SheetCell | null | undefined, b: SheetCell | null | undefined): boolean {
  if (a === b) return true;
  const na = normCell(a);
  const nb = normCell(b);
  if (na === null || nb === null) return na === nb;
  if (na.raw !== nb.raw) return false;
  const ka = Object.keys(na).filter((k) => (na as unknown as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(nb).filter((k) => (nb as unknown as Record<string, unknown>)[k] !== undefined);
  if (ka.length !== kb.length) return false;
  if (ka.length === 1) return true;
  return stable(na) === stable(nb);
}

function sameRows(a: SheetTab["rows"], b: SheetTab["rows"]): boolean {
  if (a === b) return true;
  const n = Math.max(a.length, b.length);
  for (let r = 0; r < n; r++) {
    const ra = a[r];
    const rb = b[r];
    if (ra === rb) continue;
    const m = Math.max(ra?.length ?? 0, rb?.length ?? 0);
    for (let c = 0; c < m; c++) if (!sameCell(ra?.[c], rb?.[c])) return false;
  }
  return true;
}

/** Content equality of two workbooks (tab order, tab meta, every non-empty cell). */
export function sameSheetWorkbook(a: readonly SheetTab[], b: readonly SheetTab[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ta = a[i]!;
    const tb = b[i]!;
    if (ta === tb) continue;
    if (ta.id !== tb.id || stable(tabMeta(ta)) !== stable(tabMeta(tb)) || !sameRows(ta.rows, tb.rows)) return false;
  }
  return true;
}

function tabMeta(t: SheetTab): Partial<SheetTab> {
  const { rows: _rows, ...meta } = t;
  return meta;
}

/** 106-bit content fingerprint (two cyrb53 lanes) of the canonical workbook — key order never matters. */
export function sheetWorkbookFingerprint(sheets: readonly SheetTab[]): string {
  const s = stable(sheets.map((t) => ({ ...t, rows: t.rows.map((row) => (row ?? []).map((c) => normCell(c))) })));
  const lane = (seed: number) => {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < s.length; i++) {
      const ch = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
  };
  return `swf1-${lane(1)}${lane(2)}`;
}

/* ---------------------------------------------------------------------------------------------- diff */

export function diffSheetWorkbook(base: readonly SheetTab[], next: readonly SheetTab[]): SheetWorkbookPatch {
  const cells: SheetCellChange[] = [];
  const tabs: SheetTabChange[] = [];
  const baseById = new Map(base.map((t) => [t.id, t]));
  const nextById = new Map(next.map((t) => [t.id, t]));
  for (const b of base) {
    const n = nextById.get(b.id);
    if (!n) {
      tabs.push({ sheetId: b.id, before: structuredClone(b), after: null });
      continue;
    }
    if (n === b) continue;
    if (stable(tabMeta(b)) !== stable(tabMeta(n))) tabs.push({ sheetId: b.id, before: structuredClone(tabMeta(b)), after: structuredClone(tabMeta(n)) });
    if (n.rows === b.rows) continue;
    const rowCount = Math.max(b.rows.length, n.rows.length);
    for (let r = 0; r < rowCount; r++) {
      const br = b.rows[r];
      const nr = n.rows[r];
      if (br === nr) continue; // structural sharing: an untouched row is the same array
      const colCount = Math.max(br?.length ?? 0, nr?.length ?? 0);
      for (let c = 0; c < colCount; c++) {
        const bc = br?.[c];
        const nc = nr?.[c];
        if (sameCell(bc, nc)) continue;
        cells.push({ sheetId: b.id, r, c, before: structuredClone(normCell(bc)), after: structuredClone(normCell(nc)) });
      }
    }
  }
  for (const n of next) if (!baseById.has(n.id)) tabs.push({ sheetId: n.id, before: null, after: structuredClone(n) });
  const patch: SheetWorkbookPatch = { v: 1, cells, tabs };
  const baseOrder = base.map((t) => t.id).join("\u0000");
  const nextOrder = next.map((t) => t.id).join("\u0000");
  if (baseOrder !== nextOrder) patch.order = next.map((t) => t.id);
  return patch;
}

/* ---------------------------------------------------------------------------------------------- apply */

/**
 * Applies `patch` onto `current` (input never mutated). A change applies when the target still holds its `before`
 * value, is skipped when it already holds `after` (idempotent retry), and is a conflict otherwise. Any conflict →
 * nothing is applied and the conflicting cells / tabs are named (`数据!B2`).
 */
export function applySheetWorkbookPatch(current: readonly SheetTab[], patch: SheetWorkbookPatch, opts: { force?: boolean } = {}): SheetPatchResult {
  const force = opts.force === true;
  const conflicts: string[] = [];
  let sheets: SheetTab[] = current.map((t) => ({ ...t }));
  const byId = () => new Map(sheets.map((t) => [t.id, t]));
  const label = (t: { title?: string; id: string }) => quoteSheetName(t.title ?? t.id);

  for (const ch of patch.tabs) {
    const cur = sheets.find((t) => t.id === ch.sheetId);
    if (ch.before === null) {
      // add
      if (!cur) {
        const added = structuredClone(ch.after) as SheetTab;
        if (sheets.some((t) => t.title.toLowerCase() === String(added.title).toLowerCase())) conflicts.push(label(added));
        else sheets.push(added);
      } else if (stable(cur) !== stable(ch.after) && !force) conflicts.push(label(cur));
      continue;
    }
    if (ch.after === null) {
      // delete
      if (!cur) continue;
      if (stable({ ...cur, rows: cur.rows.map((row) => (row ?? []).map(normCell)) }) === stable({ ...ch.before, rows: ((ch.before.rows ?? []) as SheetTab["rows"]).map((row) => (row ?? []).map(normCell)) })) {
        sheets = sheets.filter((t) => t.id !== ch.sheetId);
      } else if (force) sheets = sheets.filter((t) => t.id !== ch.sheetId);
      else conflicts.push(label(cur));
      continue;
    }
    // meta change of an existing tab
    if (!cur) {
      conflicts.push(label({ id: ch.sheetId, title: ch.before.title }));
      continue;
    }
    const curMeta = stable(tabMeta(cur));
    if (curMeta === stable(ch.after)) continue;
    if (curMeta !== stable(ch.before) && !force) {
      conflicts.push(label(cur));
      continue;
    }
    const idx = sheets.indexOf(cur);
    sheets[idx] = { ...(structuredClone(ch.after) as SheetTab), id: cur.id, rows: cur.rows };
  }

  const tabsNow = byId();
  const copiedRows = new Set<SheetTab["rows"][number]>();
  const copiedTabs = new Set<SheetTab>();
  for (const ch of patch.cells) {
    const t = tabsNow.get(ch.sheetId);
    if (!t) {
      conflicts.push(`${quoteSheetName(ch.sheetId)}!${formatA1Cell(ch.r, ch.c)}`);
      continue;
    }
    const curCell = t.rows[ch.r]?.[ch.c];
    if (sameCell(curCell, ch.after)) continue;
    if (!force && !sameCell(curCell, ch.before)) {
      conflicts.push(`${label(t)}!${formatA1Cell(ch.r, ch.c)}`);
      continue;
    }
    if (conflicts.length) continue;
    if (!copiedTabs.has(t)) {
      t.rows = [...t.rows];
      copiedTabs.add(t);
    }
    while (t.rows.length <= ch.r) t.rows.push([]);
    let row = t.rows[ch.r]!;
    if (!copiedRows.has(row)) {
      row = [...(row ?? [])];
      t.rows[ch.r] = row;
      copiedRows.add(row);
    }
    while (row.length <= ch.c) row.push({ raw: "" });
    row[ch.c] = ch.after ? structuredClone(ch.after) : { raw: "" };
  }
  if (conflicts.length) return { ok: false, conflicts: [...new Set(conflicts)] };

  if (patch.order) {
    const ids = new Set(sheets.map((t) => t.id));
    const wanted = patch.order.filter((id) => ids.has(id));
    const rest = sheets.map((t) => t.id).filter((id) => !wanted.includes(id));
    const m = byId();
    sheets = [...wanted, ...rest].map((id) => m.get(id)!);
  }
  return { ok: true, sheets };
}

/* ---------------------------------------------------------------------------------------------- validation / save */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCellOrNull = (v: unknown) => v === null || (isObj(v) && typeof v.raw === "string" && v.raw.length <= 50_000);
const isIndex = (v: unknown, max: number) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < max;
const isId = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 200;

/**
 * R11 · write cap for conditional formats: every entry of `after` that is NEW or CHANGED versus `before` (stable-JSON
 * compare) must pass `conditionalFormatWriteProblem` (operand ≤ SHEET_CF_TEXT_MAX) — the same rule as the format panel
 * and `add_conditional_format`. Entries carried over unchanged (an already-saved long legacy rule) are not re-judged,
 * so other edits of that tab still save. `null` when fine.
 */
export function newConditionalFormatsProblem(before: unknown, after: unknown): string | null {
  if (after === undefined) return null;
  if (!Array.isArray(after)) return "conditionalFormats 必须是数组";
  const kept = new Set(Array.isArray(before) ? before.map((cf) => stable(cf)) : []);
  for (let i = 0; i < after.length; i += 1) {
    if (kept.has(stable(after[i]))) continue;
    const p = conditionalFormatWriteProblem(after[i]);
    if (p) return `conditionalFormats[${i}] ${p}`;
  }
  return null;
}

/** `newConditionalFormatsProblem` across a whole workbook save: each next tab vs the CURRENT tab with the same id. */
export function workbookNewConditionalFormatsProblem(current: readonly SheetTab[], next: unknown): string | null {
  if (!Array.isArray(next)) return null;
  const byId = new Map(current.map((t) => [t.id, t]));
  for (const t of next) {
    if (!isObj(t)) continue;
    const p = newConditionalFormatsProblem(typeof t.id === "string" ? byId.get(t.id)?.conditionalFormats : undefined, t.conditionalFormats);
    if (p) return `${String(t.id)} ${p}`;
  }
  return null;
}

/** Structural check of an untrusted patch (server side, before anything is applied). */
export function validateSheetWorkbookPatch(p: unknown): p is SheetWorkbookPatch {
  if (!isObj(p) || p.v !== 1 || !Array.isArray(p.cells) || !Array.isArray(p.tabs)) return false;
  if (p.cells.length > SHEET_PATCH_LIMITS.maxCells || p.tabs.length > SHEET_PATCH_LIMITS.maxTabs) return false;
  for (const ch of p.cells) {
    if (!isObj(ch) || !isId(ch.sheetId) || !isIndex(ch.r, SHEET_PATCH_LIMITS.maxRow) || !isIndex(ch.c, SHEET_PATCH_LIMITS.maxCol)) return false;
    if (!isCellOrNull(ch.before) || !isCellOrNull(ch.after)) return false;
  }
  for (const ch of p.tabs) {
    if (!isObj(ch) || !isId(ch.sheetId)) return false;
    if (ch.before === null && ch.after === null) return false;
    for (const side of [ch.before, ch.after]) {
      if (side === null) continue;
      if (!isObj(side) || (side.title !== undefined && typeof side.title !== "string")) return false;
    }
    if (ch.before === null) {
      const a = ch.after as Record<string, unknown>;
      if (a.id !== ch.sheetId || typeof a.title !== "string" || !Array.isArray(a.rows)) return false;
    }
    if (ch.after !== null && newConditionalFormatsProblem(ch.before === null ? undefined : (ch.before as Record<string, unknown>).conditionalFormats, (ch.after as Record<string, unknown>).conditionalFormats)) return false;
  }
  if (p.order !== undefined && (!Array.isArray(p.order) || p.order.length > SHEET_PATCH_LIMITS.maxTabs || !p.order.every(isId))) return false;
  return true;
}

/** What a client sends for `base → next`: a per-cell patch, or (huge structural edits) the full workbook + base. */
export function buildSheetSave(base: readonly SheetTab[], next: readonly SheetTab[], opts: { maxCells?: number } = {}): SheetSave {
  const patch = diffSheetWorkbook(base, next);
  if (patch.cells.length <= (opts.maxCells ?? 20_000)) return { sheetPatch: patch };
  return { sheets: next as SheetTab[], baseSheetsFingerprint: sheetWorkbookFingerprint(base) };
}
