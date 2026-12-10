/**
 * One-shot hand-off from the unified file list to the archive viewer: "open this archive with entry X selected".
 * Keyed by archive doc id; consumed once when the viewer has listed the archive.
 */
const pending = new Map<string, string>();

export function requestArchiveEntryFocus(docId: string, entryPath: string): void {
  pending.set(docId, entryPath.replace(/^\/+/, ""));
}

export function consumeArchiveEntryFocus(docId: string): string | null {
  const p = pending.get(docId) ?? null;
  pending.delete(docId);
  return p;
}
