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
  | { kind: "nodes"; nodeIds: string[] }
  | { kind: "slides"; slideIds: string[] }
  | { kind: "media"; trackId?: string; startMs: number; endMs: number }
  | { kind: "file"; relativePath: string; lineStart?: number; lineEnd?: number };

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
}

export const EDITOR_CAPSULE_EXCERPT_MAX = 4000;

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

/** Compatibility bridge to the legacy FileContextCapsule (models.ts) */
export function toLegacyCapsule(c: EditorSelectionCapsule): FileContextCapsule {
  const targetKind: FileContextCapsule["targetKind"] =
    c.source === "local" ? "local_file" : c.editorKind === "sheet" ? "sheet" : "doc";
  const selectionLabel = c.label.trim() || deriveSelectionLabel(c.anchor);
  const out: FileContextCapsule = { targetKind, targetId: c.targetId, title: c.title };
  if (selectionLabel) out.selectionLabel = selectionLabel;
  return out;
}
