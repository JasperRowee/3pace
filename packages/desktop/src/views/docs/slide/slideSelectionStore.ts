/**
 * The slide editor's live selection (slides in the rail + elements on the canvas) as a structured capsule, published
 * for every AI entry of the docs workspace (the side panel reads it; single source of truth).
 */
import { useSyncExternalStore } from "react";
import type { EditorSelectionCapsule } from "@3pace/shared";

const selections = new Map<string, EditorSelectionCapsule>();
const listeners = new Set<() => void>();

const key = (c: EditorSelectionCapsule | null | undefined) => (c ? `${c.baseVersionId ?? ""}|${c.label}|${c.anchor.kind === "slides" ? c.anchor.slideIds.join(",") : ""}|${c.excerpt}` : "");

export function publishSlideSelection(docId: string, capsule: EditorSelectionCapsule | null): void {
  if (key(selections.get(docId)) === key(capsule)) return;
  if (capsule) selections.set(docId, capsule);
  else selections.delete(docId);
  for (const l of listeners) l();
}

export function getSlideSelection(docId: string | null | undefined): EditorSelectionCapsule | null {
  return docId ? (selections.get(docId) ?? null) : null;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useSlideSelection(docId: string | null | undefined): EditorSelectionCapsule | null {
  return useSyncExternalStore(subscribe, () => getSlideSelection(docId), () => null);
}
