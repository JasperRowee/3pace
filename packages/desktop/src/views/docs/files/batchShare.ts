/**
 * Track 9 batch permission management: add/upgrade one friend or project grant across many docs. Each doc is
 * written through the normal share route, so the server's ACL / approval-card path stays authoritative; failures
 * (no permission, approval required) are reported per doc, never silently skipped.
 */
import type { CanonicalFileAccessLevel, DocItem, FileAccessGrant } from "@3pace/shared";

export interface ShareTarget {
  kind: "friend" | "project";
  id: string;
  name: string;
}

export type ShareFn = (
  docId: string,
  payload: { visibility: "private" | "shared"; accessGrants: FileAccessGrant[] },
) => Promise<{ ok: boolean; error?: string }>;

export function upsertGrant(existing: readonly FileAccessGrant[], target: ShareTarget, access: CanonicalFileAccessLevel): FileAccessGrant[] {
  const idx = existing.findIndex((g) => g.targetKind === target.kind && g.targetId === target.id);
  if (idx >= 0) return existing.map((g, i) => (i === idx ? { ...g, access } : g));
  return [
    ...existing,
    {
      id: `grant_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      targetKind: target.kind,
      targetId: target.id,
      targetName: target.name,
      access,
    },
  ];
}

export async function applyBatchShare(
  docs: readonly DocItem[],
  target: ShareTarget,
  access: CanonicalFileAccessLevel,
  share: ShareFn,
): Promise<{ ok: string[]; failed: Array<{ docId: string; title: string; error: string }> }> {
  const res = { ok: [] as string[], failed: [] as Array<{ docId: string; title: string; error: string }> };
  for (const doc of docs) {
    try {
      const out = await share(doc.id, { visibility: "shared", accessGrants: upsertGrant(doc.grants ?? [], target, access) });
      if (out.ok) res.ok.push(doc.id);
      else res.failed.push({ docId: doc.id, title: doc.title, error: out.error ?? "共享失败" });
    } catch (err) {
      res.failed.push({ docId: doc.id, title: doc.title, error: err instanceof Error ? err.message : "共享失败" });
    }
  }
  return res;
}
