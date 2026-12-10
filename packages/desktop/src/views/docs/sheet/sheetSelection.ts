/**
 * The sheet editor's live cell selection, published for the rest of the docs workspace (AI side panel, quick send).
 * Single source of truth for "what is selected" in a sheet: SheetEditor publishes the structured Track 0 capsule it
 * built (sheet id + A1 range + base version); senders attach it as `contextCapsule.editor` and `contextCapsules`,
 * and the server recomputes the excerpt after authorising the read (cell content never travels in chat text).
 */
import { useSyncExternalStore } from "react";
import type { EditorSelectionCapsule } from "@3pace/shared";

const selections = new Map<string, EditorSelectionCapsule>();
const listeners = new Set<() => void>();

const key = (c: EditorSelectionCapsule | undefined | null) => (c ? JSON.stringify([c.targetId, c.anchor, c.baseVersionId, c.label, c.title]) : "");

export function publishSheetSelection(docId: string, capsule: EditorSelectionCapsule | null): void {
  if (key(selections.get(docId)) === key(capsule)) return;
  if (capsule) selections.set(docId, capsule);
  else selections.delete(docId);
  for (const l of listeners) l();
}

export function getSheetSelection(docId: string | null | undefined): EditorSelectionCapsule | null {
  return docId ? (selections.get(docId) ?? null) : null;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useSheetSelection(docId: string | null | undefined): EditorSelectionCapsule | null {
  return useSyncExternalStore(subscribe, () => getSheetSelection(docId), () => null);
}
