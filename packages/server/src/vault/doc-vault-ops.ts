/**
 * Store-level Track 0 operations (restore, trash, search, per-hunk review).
 * Every function returns a structured result; nothing throws for expected failures.
 */
import {
  type DocActorRef,
  type DocItem,
  type DocSearchHit,
  type DocSearchResult,
  type DocVaultErrorCode,
  type DocVersionSnapshot,
  type TrashMetadata,
} from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { applyDocBody, extractDocPlainText } from "./doc-body.ts";
import { ObjectCorruptError, ObjectNotFoundError } from "./object-store.ts";

export type VaultFailure = { ok: false; code: DocVaultErrorCode | "VAULT_UNAVAILABLE"; message: string; status: number };

export function vaultFailure(code: VaultFailure["code"], message: string, status: number): VaultFailure {
  return { ok: false, code, message, status };
}

const VAULT_UNAVAILABLE = (): VaultFailure =>
  vaultFailure("VAULT_UNAVAILABLE", "文档版本库不可用（数据库仍为 v0 结构）", 503);

/* ------------------------------------------------------------------ */
/* versions                                                           */
/* ------------------------------------------------------------------ */

export function listDocVersions(
  store: ThreePaceStore,
  docId: string,
  opts: { before?: number; limit?: number } = {},
): { ok: true; versions: DocVersionSnapshot[] } | VaultFailure {
  if (!store.vault) return VAULT_UNAVAILABLE();
  return { ok: true, versions: store.vault.listVersions(docId, opts) };
}

export function readDocVersion(
  store: ThreePaceStore,
  docId: string,
  versionId: string,
): { ok: true; version: DocVersionSnapshot; body: unknown } | VaultFailure {
  if (!store.vault) return VAULT_UNAVAILABLE();
  try {
    const found = store.vault.getVersion(docId, versionId);
    if (!found) return vaultFailure("VERSION_NOT_FOUND", `Version not found: ${versionId}`, 404);
    return { ok: true, version: found.version, body: found.body };
  } catch (err) {
    if (err instanceof ObjectCorruptError || err instanceof ObjectNotFoundError) {
      return vaultFailure("OBJECT_CORRUPT", err.message, 500);
    }
    throw err;
  }
}

/**
 * Restores a historical version as a NEW head version. Unversioned in-window edits are first
 * captured as a `pre_restore_checkpoint` version so nothing is lost.
 */
export function restoreDocVersion(
  store: ThreePaceStore,
  docId: string,
  versionId: string,
  actor: DocActorRef,
): { ok: true; headVersionId: string; doc: DocItem } | VaultFailure {
  const vault = store.vault;
  if (!vault) return VAULT_UNAVAILABLE();
  const current = store.getSnapshotReadOnly().docs.find((d) => d.id === docId);
  if (!current) return vaultFailure("DOC_NOT_FOUND", `Doc not found: ${docId}`, 404);
  const read = readDocVersion(store, docId, versionId);
  if (!read.ok) return read;
  const checkpoint = vault.checkpoint(structuredClone(current) as DocItem, "pre_restore_checkpoint", actor);
  if (checkpoint.event) store.broadcast(checkpoint.event);
  let allocated = "";
  const doc = store.mutate("doc_version_restored", (snap, helpers) => {
    const target = snap.docs.find((d) => d.id === docId);
    if (!target) throw new Error(`Doc not found: ${docId}`);
    applyDocBody(target, read.body as Parameters<typeof applyDocBody>[1]);
    target.updatedAt = Date.now();
    allocated = helpers.allocateVersionId(docId, { actorKind: actor.kind, actorId: actor.id ?? null, label: null });
    return structuredClone(target);
  });
  const head = vault.getHead(docId);
  return { ok: true, headVersionId: head?.versionId ?? allocated, doc };
}

export function updateDocVersionFlags(
  store: ThreePaceStore,
  docId: string,
  versionId: string,
  patch: { pinned?: boolean; label?: string | null },
): { ok: true; version: DocVersionSnapshot } | VaultFailure {
  if (!store.vault) return VAULT_UNAVAILABLE();
  const version = store.vault.updateVersionFlags(docId, versionId, patch);
  if (!version) return vaultFailure("VERSION_NOT_FOUND", `Version not found: ${versionId}`, 404);
  return { ok: true, version };
}

/* ------------------------------------------------------------------ */
/* trash                                                              */
/* ------------------------------------------------------------------ */

export function listTrash(store: ThreePaceStore): { ok: true; items: TrashMetadata[] } | VaultFailure {
  if (!store.vault) return VAULT_UNAVAILABLE();
  return { ok: true, items: store.vault.listTrash() };
}

/** Restores the whole trash group the doc belongs to. Idempotent. */
export function restoreFromTrash(
  store: ThreePaceStore,
  docId: string,
): { ok: true; restoredIds: string[]; alreadyRestored: boolean } | VaultFailure {
  const vault = store.vault;
  if (!vault) return VAULT_UNAVAILABLE();
  const group = vault.getTrashGroup(docId);
  if (group.length === 0) {
    if (store.getSnapshotReadOnly().docs.some((d) => d.id === docId)) {
      return { ok: true, restoredIds: [], alreadyRestored: true };
    }
    return vaultFailure("TRASH_NOT_FOUND", `Trash entry not found: ${docId}`, 404);
  }
  const restoredIds = store.mutate("doc_restored", (snap, helpers) => {
    const existing = new Set(snap.docs.map((d) => d.id));
    const groupIds = new Set(group.map((g) => g.doc.id));
    const restored: string[] = [];
    const ordered = [...group].sort((a, b) => a.originalPosition - b.originalPosition);
    for (const entry of ordered) {
      if (existing.has(entry.doc.id)) continue;
      const doc = structuredClone(entry.doc);
      // Newer than any P2P tombstone so peers accept the resurrected doc as an upsert.
      doc.updatedAt = Math.max(Date.now(), (doc.updatedAt ?? 0) + 1);
      const parentId = doc.parentId ?? null;
      if (parentId && !existing.has(parentId) && !groupIds.has(parentId)) {
        doc.parentId = null;
      }
      const pos = Math.min(Math.max(0, entry.originalPosition), snap.docs.length);
      snap.docs.splice(pos, 0, doc);
      existing.add(doc.id);
      restored.push(doc.id);
      const artifacts = (entry.artifacts ?? []) as typeof snap.artifacts;
      const artifactIds = new Set(snap.artifacts.map((a) => a.id));
      for (const art of artifacts) {
        if (art && !artifactIds.has(art.id)) snap.artifacts.push(art);
      }
      helpers.setVersionMeta({ actorKind: "person", reason: "doc_restored" }, doc.id);
    }
    helpers.untrashDocs(group.map((g) => g.doc.id));
    return restored;
  });
  return { ok: true, restoredIds, alreadyRestored: restoredIds.length === 0 };
}

/** Owner-only permanent delete of one trash group. */
export function purgeTrashGroup(
  store: ThreePaceStore,
  docId: string,
): { ok: true; purgedIds: string[]; attachmentsRemoved: string[] } | VaultFailure {
  const vault = store.vault;
  if (!vault) return VAULT_UNAVAILABLE();
  if (vault.getTrashGroup(docId).length === 0) return vaultFailure("TRASH_NOT_FOUND", `Trash entry not found: ${docId}`, 404);
  const out = store.purgeTrashGroup(docId);
  store.broadcast({ type: "snapshot_updated", reason: "doc_trash_purged", at: Date.now() });
  return { ok: true, purgedIds: out.purged, attachmentsRemoved: out.attachmentsRemoved };
}

/* ------------------------------------------------------------------ */
/* search                                                             */
/* ------------------------------------------------------------------ */

export const SEARCH_MIN_FTS_CHARS = 3;

/**
 * Full-text search. Uses FTS5 trigram for queries with >= 3 characters, otherwise (or when FTS is
 * unavailable) a substring scan over the in-memory snapshot. `canRead` filters by access.
 */
export function searchDocs(
  store: ThreePaceStore,
  rawQuery: string,
  opts: { kind?: string | null; limit?: number; canRead: (doc: DocItem) => boolean },
): DocSearchResult {
  const query = rawQuery.trim();
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? 20)), 100);
  if (!query) return { hits: [], engine: store.vault?.ftsAvailable ? "fts5" : "scan" };
  const docs = store.getSnapshotReadOnly().docs;
  const byId = new Map(docs.map((d) => [d.id, d]));
  const vault = store.vault;
  if (vault?.ftsAvailable && [...query].length >= SEARCH_MIN_FTS_CHARS) {
    const hits: DocSearchHit[] = [];
    // Over-fetch to leave room for access filtering.
    for (const hit of vault.searchFts(query, limit * 4, opts.kind ?? null)) {
      const doc = byId.get(hit.docId);
      if (!doc || !opts.canRead(doc as DocItem)) continue;
      hits.push({ docId: doc.id, title: doc.title, kind: doc.kind, snippet: hit.snippet, score: hit.score });
      if (hits.length >= limit) break;
    }
    return { hits, engine: "fts5" };
  }
  const needle = query.toLowerCase();
  const hits: DocSearchHit[] = [];
  for (const doc of docs) {
    if (opts.kind && doc.kind !== opts.kind) continue;
    if (doc.kind === "folder") continue;
    if (!opts.canRead(doc as DocItem)) continue;
    const title = doc.title ?? "";
    const text = extractDocPlainText(doc as DocItem);
    const titleIdx = title.toLowerCase().indexOf(needle);
    const bodyIdx = text.toLowerCase().indexOf(needle);
    if (titleIdx < 0 && bodyIdx < 0) continue;
    let snippet = title;
    if (bodyIdx >= 0) {
      const start = Math.max(0, bodyIdx - 24);
      const end = Math.min(text.length, bodyIdx + needle.length + 24);
      snippet = `${start > 0 ? "…" : ""}${text.slice(start, bodyIdx)}[${text.slice(bodyIdx, bodyIdx + needle.length)}]${text.slice(
        bodyIdx + needle.length,
        end,
      )}${end < text.length ? "…" : ""}`;
    }
    hits.push({ docId: doc.id, title, kind: doc.kind, snippet, score: titleIdx >= 0 ? -2 : -1 });
    if (hits.length >= limit) break;
  }
  return { hits, engine: "scan" };
}
