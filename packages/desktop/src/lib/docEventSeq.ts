/**
 * Track 0 incremental doc SSE: the server stamps doc_changed / doc_version_created / doc_trashed / doc_restored
 * with a persisted, strictly increasing `docSeq`. A skipped number means this client missed an event
 * (sleep, dropped connection, …) and must fall back to a full refresh. `snapshot_updated` is unchanged.
 */
import type { ServerEvent } from "@3pace/shared";

export type DocServerEvent = Extract<ServerEvent, { type: "doc_changed" | "doc_version_created" | "doc_trashed" | "doc_restored" }>;

const DOC_EVENT_TYPES = new Set(["doc_changed", "doc_version_created", "doc_trashed", "doc_restored"]);

export function isDocEvent(ev: ServerEvent): ev is DocServerEvent {
  return DOC_EVENT_TYPES.has(ev.type) && typeof (ev as { docSeq?: unknown }).docSeq === "number";
}

export type SeqObservation = "ok" | "gap" | "duplicate";

export class DocSeqTracker {
  private last: number | null = null;

  observe(seq: number): SeqObservation {
    if (this.last === null || seq === this.last + 1) {
      this.last = seq;
      return "ok";
    }
    if (seq <= this.last) return "duplicate";
    this.last = seq;
    return "gap";
  }

  /** Call when the SSE connection is re-established (the reconnect snapshot already covers missed events). */
  reset(): void {
    this.last = null;
  }
}

/** Window event other views (EditorShell head version, …) subscribe to. */
export const DOC_EVENT_WINDOW_EVENT = "3pace:doc-event";

/**
 * Routes one SSE event: returns false for non-doc events. Doc events trigger `refresh` on a docSeq gap
 * and are always forwarded.
 */
export function routeDocEvent(
  ev: ServerEvent,
  tracker: DocSeqTracker,
  sinks: { refresh: () => void; forward: (ev: DocServerEvent) => void },
): boolean {
  if (!isDocEvent(ev)) return false;
  if (tracker.observe(ev.docSeq) === "gap") sinks.refresh();
  sinks.forward(ev);
  return true;
}
