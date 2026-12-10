/**
 * Track 9: binds `deliverFilesToAi` to the app — docs AI thread, `sendMessage` with the structured capsule, the
 * vault head-version resolver, and opening the docs AI panel (same consumer path as the editors' "ask AI").
 */
import { useCallback } from "react";
import { docVaultApi } from "../../../lib/docVaultApi";
import { useAppState } from "../../../state/AppStateContext.tsx";
import { deliverFilesToAi, type FileAiIntent } from "./fileCapsules";
import type { FileRow } from "./vfs";

export async function resolveHeadVersionFromVault(docId: string): Promise<string | null> {
  const res = await docVaultApi.listVersions(docId, { limit: 1 });
  return res.ok ? (res.versions[0]?.id ?? null) : null;
}

type ThreadSnapshot = {
  groups?: Array<{ threadId?: string }>;
  bots?: Array<{ dmThreadId?: string }>;
  threads?: Array<{ id: string }>;
};

/**
 * The only session that may receive files is the one the user explicitly selected in the docs AI panel, and only
 * while it still exists. No implicit "first group / bot / thread" fallback — without a selection the files go to the
 * composer share channel, where the user picks the recipient before anything is sent.
 */
export function explicitAiThread(selected: string | null | undefined, snap: ThreadSnapshot): string | null {
  const id = (selected ?? "").trim();
  if (!id) return null;
  const exists =
    snap.groups?.some((g) => g.threadId === id) ||
    snap.bots?.some((b) => b.dmThreadId === id) ||
    snap.threads?.some((t) => t.id === id);
  return exists ? id : null;
}

export function useFileAiDelivery(opts: { knownHeads?: Record<string, string | null | undefined> } = {}) {
  const app = useAppState();
  const { knownHeads } = opts;
  return useCallback(
    (rows: readonly FileRow[], intent: FileAiIntent) => {
      const threadId = explicitAiThread(app.docsAiThreadId, app.snapshot as ThreadSnapshot);
      return deliverFilesToAi(rows, intent, {
        threadId,
        sendMessage: (t, text, o) => app.sendMessage(t, text, o),
        resolveHeadVersion: resolveHeadVersionFromVault,
        knownHeads,
        onOpened: (label) => {
          app.setDocsSelectionLabel(label);
          app.setCapsuleDetached(false);
          app.setDocsAiPanelOpen(true);
        },
      });
    },
    [app, knownHeads],
  );
}
