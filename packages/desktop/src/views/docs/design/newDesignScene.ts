/** Fresh vector design bodies (canonical JSONL). */
import { emptyDesignScene, serializeScene } from "@3pace/canvas-core";

export function newDesignContent(): string {
  return serializeScene(emptyDesignScene());
}

/** A new vector design that records which legacy HTML design it was copied from. */
export function newVectorCopyContent(sourceDocId: string): string {
  const s = emptyDesignScene();
  if (/^[A-Za-z0-9_.-]{1,200}$/.test(sourceDocId)) s.meta = { sourceDocId };
  return serializeScene(s);
}
