/**
 * Live head version of the open doc: seeded from the vault (latest version) and kept current by the
 * Track 0 incremental doc events re-dispatched on `window` by AppStateContext.
 */
import { useEffect, useState } from "react";
import type { ServerEvent } from "@3pace/shared";
import { DOC_EVENT_WINDOW_EVENT } from "../../../lib/docEventSeq";
import { docVaultApi } from "../../../lib/docVaultApi";

/** New head version id carried by `ev` for `docId`, or undefined when the event does not move it. */
export function headVersionFromDocEvent(docId: string | null, ev: ServerEvent): string | undefined {
  if (!docId) return undefined;
  if (ev.type === "doc_changed" && ev.docId === docId && ev.headVersionId) return ev.headVersionId;
  if (ev.type === "doc_version_created" && ev.docId === docId) return ev.version.id;
  return undefined;
}

export function useHeadVersionId(docId: string | null): string | null {
  const [head, setHead] = useState<string | null>(null);
  useEffect(() => {
    setHead(null);
    if (!docId) return;
    let cancelled = false;
    void docVaultApi.listVersions(docId, { limit: 1 }).then((res) => {
      if (cancelled || !res.ok) return;
      // An SSE event may already have advanced the head; never move backwards.
      setHead((cur) => cur ?? res.versions[0]?.id ?? null);
    });
    const onDocEvent = (e: Event) => {
      const next = headVersionFromDocEvent(docId, (e as CustomEvent<ServerEvent>).detail);
      if (next) setHead(next);
    };
    window.addEventListener(DOC_EVENT_WINDOW_EVENT, onDocEvent);
    return () => {
      cancelled = true;
      window.removeEventListener(DOC_EVENT_WINDOW_EVENT, onDocEvent);
    };
  }, [docId]);
  return head;
}
