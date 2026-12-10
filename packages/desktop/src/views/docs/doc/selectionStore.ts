/**
 * The doc editor's live selection, published for the rest of the docs workspace (AI side panel). Single source of
 * truth for "what is selected": DocEditor publishes the Track 0 capsule it built (block ids + base version); the
 * side panel reads it instead of rebuilding a capsule from a display label.
 */
import { useSyncExternalStore } from "react";
import type { SelectionCapsuleResult } from "./aiCapsule";

const selections = new Map<string, SelectionCapsuleResult>();
const listeners = new Set<() => void>();

const sameCapsule = (a: SelectionCapsuleResult | undefined, b: SelectionCapsuleResult | null) =>
  (!a && !b) ||
  Boolean(a && b && a.label === b.label && a.baseVersionId === b.baseVersionId && a.excerpt === b.excerpt && a.blockIds.join() === b.blockIds.join());

export function publishDocSelection(docId: string, capsule: SelectionCapsuleResult | null): void {
  if (sameCapsule(selections.get(docId), capsule)) return;
  if (capsule) selections.set(docId, capsule);
  else selections.delete(docId);
  for (const l of listeners) l();
}

export function getDocSelection(docId: string | null | undefined): SelectionCapsuleResult | null {
  return docId ? (selections.get(docId) ?? null) : null;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useDocSelection(docId: string | null | undefined): SelectionCapsuleResult | null {
  return useSyncExternalStore(subscribe, () => getDocSelection(docId), () => null);
}
