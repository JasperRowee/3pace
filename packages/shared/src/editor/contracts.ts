/**
 * Track 0 unified editor contracts shared by all 9 editor surfaces
 * (doc / sheet / board / slide / design / code / media / pdf_template / file).
 */
import type { DocKind, FileContextCapsule } from "../models.ts";

export type EditorKind =
  | "doc"
  | "sheet"
  | "board"
  | "slide"
  | "design"
  | "code"
  | "media"
  | "pdf_template"
  | "file";

export type DocActorKind = "person" | "bot" | "system" | "p2p";

export interface DocActorRef {
  kind: DocActorKind;
  id?: string | null;
  name?: string | null;
}

export type SelectionAnchor =
  /** UTF-16 offsets into the text; lines are 1-based and inclusive */
  | { kind: "text"; from: number; to: number; lineStart: number; lineEnd: number }
  /** A1 notation range, e.g. "C2:G10" */
  | { kind: "cells"; sheetId: string; range: string }
  | {
      kind: "nodes";
      nodeIds: string[];
      /** design: page the selection is on */
      pageId?: string;
      /** design: top-level artboard holding the selection */
      frameId?: string;
      /** design / image editor: brush selection mask (bbox in page coordinates, optional normalised outline) */
      mask?: DesignMaskAnchor;
    }
  | { kind: "slides"; slideIds: string[]; nodeIds?: string[] }
  | { kind: "media"; trackId?: string; startMs: number; endMs: number }
  | { kind: "file"; relativePath: string; lineStart?: number; lineEnd?: number };

export interface DesignMaskAnchor {
  bbox: { x: number; y: number; w: number; h: number };
  /** SVG path data (numbers + path commands only), ≤ DESIGN_MASK_PATH_MAX chars */
  pathD?: string;
}

export const DESIGN_MASK_PATH_MAX = 64 * 1024;
const DESIGN_NODE_ID_RE = /^nd_[A-Za-z0-9_-]{1,40}$/;
const DESIGN_PAGE_ID_RE = /^pg_[A-Za-z0-9_-]{1,40}$/;
const DESIGN_PATH_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9eE.,\s+-]*$/;
const DESIGN_COORD_MAX = 1e6;

function designMask(raw: unknown): DesignMaskAnchor | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  const b = m.bbox as Record<string, unknown> | undefined;
  if (!b || typeof b !== "object") return null;
  const nums = [b.x, b.y, b.w, b.h];
  if (!nums.every((v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= DESIGN_COORD_MAX)) return null;
  if ((b.w as number) < 0 || (b.h as number) < 0) return null;
  const r = (v: unknown) => Math.round((v as number) * 100) / 100;
  const out: DesignMaskAnchor = { bbox: { x: r(b.x), y: r(b.y), w: r(b.w), h: r(b.h) } };
  if (typeof m.pathD === "string" && m.pathD.length <= DESIGN_MASK_PATH_MAX && DESIGN_PATH_RE.test(m.pathD)) out.pathD = m.pathD;
  return out;
}

export interface EditorSelectionCapsule {
  v: 1;
  editorKind: EditorKind;
  /** docId, or absolute path for local files */
  targetId: string;
  source: "doc" | "local";
  title: string;
  /** Version the selection was taken from; used to detect stale AI write-backs */
  baseVersionId: string | null;
  anchor: SelectionAnchor;
  /** Selected text excerpt (server trims to EDITOR_CAPSULE_EXCERPT_MAX) */
  excerpt: string;
  /** Human label such as "L340-370" or "C2:G10"; empty → derived from anchor */
  label: string;
  /** doc editor: top-level markdown block ids covered by the selection (doc_apply_ops targets) */
  blockIds?: string[];
}

export const EDITOR_CAPSULE_EXCERPT_MAX = 4000;
export const EDITOR_CAPSULE_BLOCK_IDS_MAX = 200;

const EDITOR_KINDS: ReadonlySet<string> = new Set<EditorKind>(["doc", "sheet", "board", "slide", "design", "code", "media", "pdf_template", "file"]);
const BLOCK_ID_RE = /^blk_[A-Za-z0-9_-]{1,64}$/;
const VERSION_ID_RE = /^[A-Za-z0-9_-]{1,120}$/;

function str(v: unknown, max: number): string | null {
  return typeof v === "string" ? v.slice(0, max) : null;
}
function int(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : null;
}

function sanitizeAnchor(raw: unknown, editorKind: string): SelectionAnchor | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as Record<string, unknown>;
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 500).map((x) => x.slice(0, 200)) : []);
  switch (a.kind) {
    case "text": {
      const [from, to, lineStart, lineEnd] = [int(a.from), int(a.to), int(a.lineStart), int(a.lineEnd)];
      return from === null || to === null || lineStart === null || lineEnd === null ? null : { kind: "text", from, to, lineStart, lineEnd };
    }
    case "cells": {
      const sheetId = str(a.sheetId, 200);
      const range = str(a.range, 64);
      return sheetId !== null && range !== null ? { kind: "cells", sheetId, range } : null;
    }
    case "nodes": {
      if (editorKind !== "design") return { kind: "nodes", nodeIds: ids(a.nodeIds) };
      const out: SelectionAnchor & { kind: "nodes" } = { kind: "nodes", nodeIds: [...new Set(ids(a.nodeIds).filter((id) => DESIGN_NODE_ID_RE.test(id)))] };
      if (typeof a.pageId === "string" && DESIGN_PAGE_ID_RE.test(a.pageId)) out.pageId = a.pageId;
      if (typeof a.frameId === "string" && DESIGN_NODE_ID_RE.test(a.frameId)) out.frameId = a.frameId;
      const mask = designMask(a.mask);
      if (mask) out.mask = mask;
      return out;
    }
    case "slides": {
      if (editorKind !== "slide") return { kind: "slides", slideIds: ids(a.slideIds) };
      // Track 6 · deck selections: only canvas-core page / node ids (pg_… / nd_…), de-duplicated
      const out: SelectionAnchor & { kind: "slides" } = { kind: "slides", slideIds: [...new Set(ids(a.slideIds).filter((id) => DESIGN_PAGE_ID_RE.test(id)))] };
      const nodeIds = [...new Set(ids(a.nodeIds).filter((id) => DESIGN_NODE_ID_RE.test(id)))];
      if (nodeIds.length) out.nodeIds = nodeIds;
      return out;
    }
    case "media": {
      const [startMs, endMs] = [int(a.startMs), int(a.endMs)];
      if (startMs === null || endMs === null) return null;
      const trackId = str(a.trackId, 200);
      return { kind: "media", startMs, endMs, ...(trackId ? { trackId } : {}) };
    }
    case "file": {
      const relativePath = str(a.relativePath, 1024);
      if (relativePath === null) return null;
      const [lineStart, lineEnd] = [int(a.lineStart), int(a.lineEnd)];
      return { kind: "file", relativePath, ...(lineStart !== null ? { lineStart } : {}), ...(lineEnd !== null ? { lineEnd } : {}) };
    }
    default:
      return null;
  }
}

/**
 * Untrusted (client / P2P) capsule → bounded, whitelisted EditorSelectionCapsule, or null when malformed.
 * Unknown keys are dropped; ids / versions must match their formats; text fields are truncated.
 */
export function sanitizeEditorCapsule(raw: unknown): EditorSelectionCapsule | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  if (c.v !== 1 || typeof c.editorKind !== "string" || !EDITOR_KINDS.has(c.editorKind)) return null;
  const targetId = str(c.targetId, 4096)?.trim() ?? "";
  if (!targetId) return null;
  if (c.source !== "doc" && c.source !== "local") return null;
  const anchor = sanitizeAnchor(c.anchor, c.editorKind);
  if (!anchor) return null;
  const base = typeof c.baseVersionId === "string" && VERSION_ID_RE.test(c.baseVersionId) ? c.baseVersionId : null;
  const out: EditorSelectionCapsule = {
    v: 1,
    editorKind: c.editorKind as EditorKind,
    targetId,
    source: c.source,
    title: str(c.title, 300) ?? "",
    baseVersionId: base,
    anchor,
    excerpt: str(c.excerpt, EDITOR_CAPSULE_EXCERPT_MAX) ?? "",
    label: str(c.label, 200) ?? "",
  };
  if (Array.isArray(c.blockIds)) {
    out.blockIds = [...new Set(c.blockIds.filter((id): id is string => typeof id === "string" && BLOCK_ID_RE.test(id)))].slice(
      0,
      EDITOR_CAPSULE_BLOCK_IDS_MAX,
    );
  }
  return out;
}

/** Upper bound of structured capsules one chat message may carry (multi-file AI requests). */
export const EDITOR_CAPSULES_PER_MESSAGE_MAX = 50;

/**
 * Validates capsules arriving from an untrusted request body: each entry goes through THE single-capsule sanitizer
 * (`sanitizeEditorCapsule`); malformed entries are dropped, at most EDITOR_CAPSULES_PER_MESSAGE_MAX are kept.
 * Returns null when nothing valid.
 */
export function sanitizeEditorCapsules(raw: unknown): EditorSelectionCapsule[] | null {
  if (!Array.isArray(raw)) return null;
  const out: EditorSelectionCapsule[] = [];
  for (const item of raw) {
    if (out.length >= EDITOR_CAPSULES_PER_MESSAGE_MAX) break;
    const c = sanitizeEditorCapsule(item);
    if (c) out.push(c);
  }
  return out.length ? out : null;
}

export type InlineDiffHunkStatus = "pending" | "accepted" | "rejected";

export interface InlineDiffHunk {
  /** `${reviewId}:${index}` */
  id: string;
  index: number;
  /** Position inside the "after" document */
  anchor: SelectionAnchor;
  op: "insert" | "delete" | "replace";
  /** Text kinds: original lines; structured kinds: serialized value */
  before: string;
  after: string;
  /** 1-based line coordinates for text kinds; 0 for structured kinds */
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  status: InlineDiffHunkStatus;
}

export interface DocVersionSnapshot {
  id: string;
  docId: string;
  seq: number;
  parentId: string | null;
  bodySha: string;
  title: string;
  kind: DocKind;
  sizeRaw: number;
  actor: DocActorRef;
  reason: string;
  label?: string | null;
  reviewId?: string | null;
  pinned: boolean;
  createdAt: number;
}

export interface TrashMetadata {
  docId: string;
  rootDocId: string;
  title: string;
  kind: DocKind;
  childCount: number;
  originalParentId: string | null;
  deletedBy: DocActorRef;
  deletedAt: number;
  /** deletedAt + TRASH_RETENTION_MS */
  purgeAt: number;
}

export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface DocSearchHit {
  docId: string;
  title: string;
  kind: DocKind;
  snippet: string;
  score: number;
}

export interface DocSearchResult {
  hits: DocSearchHit[];
  engine: "fts5" | "scan";
}

export type EditorSaveState = {
  status: "idle" | "saving" | "saved" | "error";
  error?: string | null;
  savedAt?: number | null;
};

export type EditorShellMoreActionId = "copy" | "download" | "export_pdf" | "export_xlsx" | "delete";

export interface EditorShellMoreAction {
  id: EditorShellMoreActionId;
  label: string;
  danger?: boolean;
  onSelect(): void;
}

/** Framework-agnostic shell contract; ReactNode slots are added on the desktop side. */
export interface EditorShellProps {
  docId: string;
  editorKind: EditorKind;
  title: string;
  titleEditable: boolean;
  readOnly: boolean;
  readOnlyReason?: "shared_viewer" | "remote" | "trashed" | null;
  save: EditorSaveState;
  history: { canUndo: boolean; canRedo: boolean; onUndo(): void; onRedo(): void };
  headVersionId: string | null;
  /** Pending AI hunks awaiting review */
  pendingReviewCount: number;
  aiPanelOpen: boolean;
  treeOpen: boolean;
  onTitleCommit(next: string): void;
  onToggleTree(): void;
  onBack(): void;
  onToggleAi(): void;
  onOpenVersions(): void;
  /** Omitted for read-only / remote docs; the button is then not rendered */
  onOpenShare?: () => void;
  onRetrySave?: () => void;
  moreActions: EditorShellMoreAction[];
}

/** Structured error codes returned by Track 0 endpoints */
export type DocVaultErrorCode =
  | "DOC_NOT_FOUND"
  | "VERSION_NOT_FOUND"
  | "TRASH_NOT_FOUND"
  | "REVIEW_NOT_FOUND"
  | "HUNK_NOT_FOUND"
  | "DIFF_STALE"
  | "OBJECT_CORRUPT"
  | "LEGACY_WORKBENCH_BLOCKED"
  | "FORBIDDEN_NEEDS_APPROVAL"
  | "BAD_REQUEST";

/** Zero-based (row, col) → A1 notation */
export function cellRangeLabel(row: number, col: number): string {
  let n = col + 1;
  let letters = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return `${letters}${row + 1}`;
}

function lineLabel(start?: number, end?: number): string | undefined {
  if (!start) return undefined;
  return !end || end === start ? `L${start}` : `L${start}-${end}`;
}

export function deriveSelectionLabel(anchor: SelectionAnchor): string | undefined {
  switch (anchor.kind) {
    case "text":
      return lineLabel(anchor.lineStart, anchor.lineEnd);
    case "file":
      return lineLabel(anchor.lineStart, anchor.lineEnd);
    case "cells":
      return anchor.range;
    case "nodes":
      return anchor.nodeIds.length ? `${anchor.nodeIds.length} 个节点` : undefined;
    case "slides":
      return anchor.slideIds.length ? `${anchor.slideIds.length} 页` : undefined;
    case "media":
      return `${Math.round(anchor.startMs / 1000)}s-${Math.round(anchor.endMs / 1000)}s`;
  }
}

/** Compatibility bridge to the legacy FileContextCapsule (models.ts); carries the structured capsule as `editor`. */
export function toLegacyCapsule(c: EditorSelectionCapsule): FileContextCapsule {
  const targetKind: FileContextCapsule["targetKind"] =
    c.source === "local" ? "local_file" : c.editorKind === "sheet" ? "sheet" : "doc";
  const selectionLabel = c.label.trim() || deriveSelectionLabel(c.anchor);
  const out: FileContextCapsule = { targetKind, targetId: c.targetId, title: c.title };
  if (selectionLabel) out.selectionLabel = selectionLabel;
  // the structured capsule rides along so the server execution chain keeps block anchors + base version
  const editor = sanitizeEditorCapsule(c);
  if (editor) out.editor = editor;
  return out;
}
