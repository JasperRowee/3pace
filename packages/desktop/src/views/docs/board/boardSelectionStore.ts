/**
 * The board's live marquee selection as a structured capsule (EditorSelectionCapsule, `nodes` anchor + base
 * version), published by BoardEditor for every AI entry of the docs workspace (side panel plain send, quick
 * actions). Single source of truth: the side panel reads it instead of rebuilding a capsule from a label.
 */
import { useSyncExternalStore } from "react";
import type { EditorSelectionCapsule } from "@3pace/shared";

const selections = new Map<string, EditorSelectionCapsule>();
const listeners = new Set<() => void>();

const key = (c: EditorSelectionCapsule | null | undefined) =>
  c ? `${c.baseVersionId ?? ""}|${c.label}|${c.anchor.kind === "nodes" ? c.anchor.nodeIds.join(",") : ""}|${c.excerpt}` : "";

export function publishBoardSelection(docId: string, capsule: EditorSelectionCapsule | null): void {
  if (key(selections.get(docId)) === key(capsule)) return;
  if (capsule) selections.set(docId, capsule);
  else selections.delete(docId);
  for (const l of listeners) l();
}

export function getBoardSelection(docId: string | null | undefined): EditorSelectionCapsule | null {
  return docId ? (selections.get(docId) ?? null) : null;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useBoardSelection(docId: string | null | undefined): EditorSelectionCapsule | null {
  return useSyncExternalStore(subscribe, () => getBoardSelection(docId), () => null);
}
