/**
 * DocVault — immutable doc versions, 30-day trash, FTS5 search and incremental doc SSE events.
 *
 * Integration contract with ThreePaceStore.persistFullSnapshot:
 *   1. plan()   — before BEGIN: hashes bodies, writes cold objects (idempotent), allocates rows/events.
 *   2. apply()  — inside the same BEGIN IMMEDIATE transaction as the entity writes.
 *   3. commit() — after COMMIT: adopts in-memory caches and returns events to broadcast.
 * A rollback simply drops the plan; orphan objects are reclaimed by ObjectStore.gc().
 */
import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  TRASH_RETENTION_MS,
  type DocActorKind,
  type DocActorRef,
  type DocItem,
  type DocKind,
  type DocVersionSnapshot,
  type ServerEvent,
  type TrashMetadata,
} from "@3pace/shared";
import fs from "node:fs";
import path from "node:path";
import {
  canonicalDocBody,
  collectAttachmentRefs,
  docMetaSignature,
  extractDocPlainText,
  stableStringify,
  type AttachmentRefs,
  type DocBody,
} from "./doc-body.ts";
import { ObjectStore, sha256Hex } from "./object-store.ts";

export const VERSION_COALESCE_WINDOW_MS = 5 * 60 * 1000;
export const DEFAULT_MAX_VERSIONS_PER_DOC = 300;

/** Reasons that always produce a version when the body changed. */
export const FORCED_VERSION_REASONS = new Set([
  "review_accept",
  "review_revert",
  "review_hunk_reject",
  "doc_version_restored",
  "pre_restore_checkpoint",
  "tool:doc_edit",
  "tool:sheet_ops",
  "tool:board_ops",
  "tool:slide_ops",
  "doc_created",
  "doc_restored",
  "legacy_workbench_archive",
]);

export interface VersionMeta {
  actorKind: DocActorKind;
  actorId?: string | null;
  label?: string | null;
  reviewId?: string | null;
  force?: boolean;
  /** Pre-allocated version id (lets callers reference the version before it is written) */
  versionId?: string;
  /** Overrides the mutate reason recorded on the version */
  reason?: string;
  /**
   * Always append a version, even when the body equals the head (explicit restores, AI writes whose
   * afterVersionId must exist). Set by StoreHelpers.allocateVersionId.
   */
  forceNew?: boolean;
}

export interface HeadInfo {
  versionId: string;
  seq: number;
  bodySha: string;
  actorKind: DocActorKind;
  actorId: string | null;
  createdAt: number;
}

export interface TrashStage {
  doc: DocItem;
  rootDocId: string;
  originalParentId: string | null;
  originalPosition: number;
  artifacts: unknown[];
  deletedBy: DocActorRef;
}

export interface VaultWriteContext {
  reason: string;
  defaultMeta?: VersionMeta;
  metaByDoc: Map<string, VersionMeta>;
  trash: TrashStage[];
  untrash: string[];
  /** Legacy-archive provenance rows, inserted in the same transaction as the docs they describe. */
  provenance?: ProvenanceRow[];
}

export interface ProvenanceRow {
  docId: string;
  sourceKind: string;
  sourcePath: string;
  sourceSha: string;
}

interface DocSig {
  bodySha: string;
  metaSig: string;
  title: string;
}

interface PlannedVersion {
  id: string;
  docId: string;
  seq: number;
  parentId: string | null;
  bodySha: string;
  title: string;
  kind: DocKind;
  actorKind: DocActorKind;
  actorId: string | null;
  reason: string;
  label: string | null;
  reviewId: string | null;
  sizeRaw: number;
  createdAt: number;
}

interface PlannedTrashRow {
  docId: string;
  rootDocId: string;
  dataJson: string;
  artifactsJson: string;
  bodySha: string;
  originalParentId: string | null;
  originalPosition: number;
  deletedBy: DocActorRef;
  deletedAt: number;
  purgeAt: number;
}

export interface VaultPlan {
  versions: PlannedVersion[];
  ftsUpserts: Array<{ docId: string; kind: string; title: string; body: string; bodySha: string }>;
  ftsDeletes: string[];
  trashRows: PlannedTrashRow[];
  untrash: string[];
  events: ServerEvent[];
  sigUpdates: Map<string, DocSig>;
  sigDeletes: string[];
  nextDocSeq: number;
  provenance?: ProvenanceRow[];
}

export function isVaultPlanEmpty(plan: VaultPlan): boolean {
  return (
    plan.versions.length === 0 &&
    plan.ftsUpserts.length === 0 &&
    plan.ftsDeletes.length === 0 &&
    plan.trashRows.length === 0 &&
    plan.untrash.length === 0 &&
    !plan.provenance?.length &&
    plan.events.length === 0
  );
}

export function inferActorKind(reason: string): DocActorKind {
  const r = reason.toLowerCase();
  if (r.startsWith("tool:")) return "bot";
  if (r.startsWith("p2p")) return "p2p";
  if (r.startsWith("migration") || r === "seed" || r.startsWith("boot")) return "system";
  return "person";
}

/** Pure snapshot policy (see design §2.5). */
export function shouldSnapshot(
  head: Pick<HeadInfo, "bodySha" | "actorKind" | "actorId" | "createdAt"> | null,
  bodySha: string,
  meta: Pick<VersionMeta, "actorKind" | "actorId" | "force" | "forceNew">,
  reason: string,
  now: number,
): boolean {
  if (!head || meta.forceNew) return true;
  if (head.bodySha === bodySha) return false;
  if (meta.force || FORCED_VERSION_REASONS.has(reason)) return true;
  if (head.actorKind !== meta.actorKind || (head.actorId ?? null) !== (meta.actorId ?? null)) return true;
  return now - head.createdAt > VERSION_COALESCE_WINDOW_MS;
}

export function newVersionId(): string {
  return `dv_${Date.now().toString(36)}${crypto.randomBytes(6).toString("hex")}`;
}

type VersionRow = {
  id: string;
  doc_id: string;
  seq: number;
  parent_id: string | null;
  body_sha: string;
  title: string;
  kind: string;
  actor_kind: DocActorKind;
  actor_id: string | null;
  reason: string;
  label: string | null;
  review_id: string | null;
  pinned: number;
  size_raw: number;
  created_at: number;
};

type TrashRow = {
  doc_id: string;
  root_doc_id: string;
  data_json: string;
  artifacts_json: string | null;
  body_sha: string;
  original_parent_id: string | null;
  original_position: number;
  deleted_by_kind: DocActorKind;
  deleted_by_id: string | null;
  deleted_at: number;
  purge_at: number;
};

function rowToSnapshot(r: VersionRow): DocVersionSnapshot {
  return {
    id: r.id,
    docId: r.doc_id,
    seq: Number(r.seq),
    parentId: r.parent_id,
    bodySha: r.body_sha,
    title: r.title,
    kind: r.kind as DocKind,
    sizeRaw: Number(r.size_raw),
    actor: { kind: r.actor_kind, id: r.actor_id },
    reason: r.reason,
    label: r.label,
    reviewId: r.review_id,
    pinned: Number(r.pinned) === 1,
    createdAt: Number(r.created_at),
  };
}

function plannedToSnapshot(v: PlannedVersion): DocVersionSnapshot {
  return {
    id: v.id,
    docId: v.docId,
    seq: v.seq,
    parentId: v.parentId,
    bodySha: v.bodySha,
    title: v.title,
    kind: v.kind,
    sizeRaw: v.sizeRaw,
    actor: { kind: v.actorKind, id: v.actorId },
    reason: v.reason,
    label: v.label,
    reviewId: v.reviewId,
    pinned: false,
    createdAt: v.createdAt,
  };
}

export interface TrashGroupEntry {
  doc: DocItem;
  artifacts: unknown[];
  rootDocId: string;
  originalParentId: string | null;
  originalPosition: number;
  deletedAt: number;
  purgeAt: number;
}

export interface FtsHit {
  docId: string;
  snippet: string;
  score: number;
}

export class DocVault {
  public readonly objects: ObjectStore;
  public readonly ftsAvailable: boolean;
  private heads = new Map<string, HeadInfo>();
  private sigs = new Map<string, DocSig>();
  private docSeq = 0;
  private maxVersionsPerDoc = DEFAULT_MAX_VERSIONS_PER_DOC;

  constructor(
    private readonly db: DatabaseSync,
    dataDir: string,
    private readonly opts: {
      ftsAvailable: boolean;
      getDocs: () => readonly DocItem[];
    },
  ) {
    this.objects = new ObjectStore(db, dataDir);
    this.ftsAvailable = opts.ftsAvailable;
    this.loadHeads();
    const seqRow = db.prepare("SELECT value_json FROM kv_state WHERE key = 'doc_event_seq'").get() as
      | { value_json: string }
      | undefined;
    const parsed = seqRow ? Number(JSON.parse(seqRow.value_json)) : 0;
    this.docSeq = Number.isFinite(parsed) ? parsed : 0;
  }

  private loadHeads(): void {
    const rows = this.db
      .prepare(
        `SELECT v.doc_id, v.id, v.seq, v.body_sha, v.actor_kind, v.actor_id, v.created_at
         FROM doc_versions v
         WHERE v.seq = (SELECT MAX(seq) FROM doc_versions WHERE doc_id = v.doc_id)`,
      )
      .all() as Array<Pick<VersionRow, "doc_id" | "id" | "seq" | "body_sha" | "actor_kind" | "actor_id" | "created_at">>;
    this.heads.clear();
    for (const r of rows) {
      this.heads.set(r.doc_id, {
        versionId: r.id,
        seq: Number(r.seq),
        bodySha: r.body_sha,
        actorKind: r.actor_kind,
        actorId: r.actor_id,
        createdAt: Number(r.created_at),
      });
    }
  }

  /** Seeds change-detection signatures from the loaded snapshot (no writes). */
  public primeSignatures(docs: readonly DocItem[]): void {
    for (const doc of docs) {
      this.sigs.set(doc.id, {
        bodySha: sha256Hex(stableStringify(canonicalDocBody(doc))),
        metaSig: docMetaSignature(doc),
        title: doc.title,
      });
    }
  }

  public setRetentionLimit(limit: number): void {
    this.maxVersionsPerDoc = Math.max(1, Math.floor(limit));
  }

  public getHead(docId: string): HeadInfo | null {
    return this.heads.get(docId) ?? null;
  }

  public getDocSeq(): number {
    return this.docSeq;
  }

  /* ------------------------------------------------------------------ */
  /* persist integration                                                */
  /* ------------------------------------------------------------------ */

  public plan(docs: readonly DocItem[], upsertedIds: Set<string> | null, ctx: VaultWriteContext, now: number): VaultPlan {
    const plan: VaultPlan = {
      versions: [],
      ftsUpserts: [],
      ftsDeletes: [],
      trashRows: [],
      untrash: [],
      events: [],
      sigUpdates: new Map(),
      sigDeletes: [],
      nextDocSeq: this.docSeq,
    };
    const pushEvent = (build: (seq: number) => ServerEvent) => {
      plan.nextDocSeq += 1;
      plan.events.push(build(plan.nextDocSeq));
    };
    const currentIds = new Set<string>();
    for (const doc of docs) {
      currentIds.add(doc.id);
      const forceNew = ctx.metaByDoc.get(doc.id)?.forceNew === true;
      if (upsertedIds && !upsertedIds.has(doc.id) && !forceNew) continue;
      const bodyJson = stableStringify(canonicalDocBody(doc));
      const bodySha = sha256Hex(bodyJson);
      const metaSig = docMetaSignature(doc);
      const sig = this.sigs.get(doc.id);
      const bodyChanged = !sig || sig.bodySha !== bodySha;
      const metaChanged = !sig || sig.metaSig !== metaSig;
      if (!bodyChanged && !metaChanged && !forceNew) continue;
      const meta: VersionMeta = ctx.metaByDoc.get(doc.id) ?? ctx.defaultMeta ?? { actorKind: inferActorKind(ctx.reason) };
      const head = this.heads.get(doc.id) ?? null;
      let headVersionId = head?.versionId ?? null;
      if (shouldSnapshot(head, bodySha, meta, meta.reason ?? ctx.reason, now)) {
        const ref = this.objects.put(bodyJson, now);
        const version: PlannedVersion = {
          id: meta.versionId ?? newVersionId(),
          docId: doc.id,
          seq: (head?.seq ?? 0) + 1,
          parentId: head?.versionId ?? null,
          bodySha,
          title: doc.title,
          kind: doc.kind,
          actorKind: meta.actorKind,
          actorId: meta.actorId ?? null,
          reason: meta.reason ?? ctx.reason,
          label: meta.label ?? null,
          reviewId: meta.reviewId ?? null,
          sizeRaw: ref.sizeRaw,
          createdAt: now,
        };
        plan.versions.push(version);
        headVersionId = version.id;
        pushEvent((docSeq) => ({
          type: "doc_version_created",
          docSeq,
          docId: doc.id,
          version: plannedToSnapshot(version),
          at: now,
        }));
      }
      if (this.ftsAvailable && (bodyChanged || sig?.title !== doc.title)) {
        plan.ftsUpserts.push({ docId: doc.id, kind: doc.kind, title: doc.title, body: extractDocPlainText(doc), bodySha });
      }
      const changed: Array<"meta" | "body"> = [];
      if (metaChanged) changed.push("meta");
      if (bodyChanged) changed.push("body");
      pushEvent((docSeq) => ({
        type: "doc_changed",
        docSeq,
        docId: doc.id,
        headVersionId,
        bodySha,
        title: doc.title,
        kind: doc.kind,
        updatedAt: doc.updatedAt,
        changed,
        actor: { kind: meta.actorKind, id: meta.actorId ?? null },
        at: now,
      }));
      plan.sigUpdates.set(doc.id, { bodySha, metaSig, title: doc.title });
    }

    for (const id of this.sigs.keys()) {
      if (!currentIds.has(id)) {
        plan.sigDeletes.push(id);
        if (this.ftsAvailable) plan.ftsDeletes.push(id);
      }
    }

    const trashByRoot = new Map<string, PlannedTrashRow[]>();
    for (const stage of ctx.trash) {
      const bodyJson = stableStringify(canonicalDocBody(stage.doc));
      const ref = this.objects.put(bodyJson, now);
      const row: PlannedTrashRow = {
        docId: stage.doc.id,
        rootDocId: stage.rootDocId,
        dataJson: JSON.stringify(stage.doc),
        artifactsJson: JSON.stringify(stage.artifacts ?? []),
        bodySha: ref.sha,
        originalParentId: stage.originalParentId,
        originalPosition: stage.originalPosition,
        deletedBy: stage.deletedBy,
        deletedAt: now,
        purgeAt: now + TRASH_RETENTION_MS,
      };
      plan.trashRows.push(row);
      const list = trashByRoot.get(stage.rootDocId) ?? [];
      list.push(row);
      trashByRoot.set(stage.rootDocId, list);
    }
    for (const [rootDocId, rows] of trashByRoot) {
      const root = rows.find((r) => r.docId === rootDocId) ?? rows[0]!;
      const rootDoc = JSON.parse(root.dataJson) as DocItem;
      pushEvent((docSeq) => ({
        type: "doc_trashed",
        docSeq,
        docIds: rows.map((r) => r.docId),
        trash: {
          docId: rootDoc.id,
          rootDocId,
          title: rootDoc.title,
          kind: rootDoc.kind,
          childCount: rows.length - 1,
          originalParentId: root.originalParentId,
          deletedBy: root.deletedBy,
          deletedAt: root.deletedAt,
          purgeAt: root.purgeAt,
        },
        at: now,
      }));
    }

    if (ctx.provenance?.length) plan.provenance = ctx.provenance.map((r) => ({ ...r }));
    if (ctx.untrash.length > 0) {
      plan.untrash = [...ctx.untrash];
      pushEvent((docSeq) => ({ type: "doc_restored", docSeq, docIds: [...ctx.untrash], at: now }));
    }
    return plan;
  }

  /** Must run inside the caller's open transaction. */
  public apply(plan: VaultPlan, now: number): void {
    if (plan.versions.length) {
      const insert = this.db.prepare(
        `INSERT INTO doc_versions (id, doc_id, seq, parent_id, body_sha, title, kind, actor_kind, actor_id, reason, label, review_id, pinned, size_raw, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      );
      for (const v of plan.versions) {
        insert.run(
          v.id,
          v.docId,
          v.seq,
          v.parentId,
          v.bodySha,
          v.title,
          v.kind,
          v.actorKind,
          v.actorId,
          v.reason,
          v.label,
          v.reviewId,
          v.sizeRaw,
          v.createdAt,
        );
        this.pruneVersions(v.docId, v.id);
      }
    }
    if (this.ftsAvailable) {
      const del = this.db.prepare("DELETE FROM doc_fts WHERE doc_id = ?");
      const ins = this.db.prepare("INSERT INTO doc_fts (doc_id, kind, title, body) VALUES (?, ?, ?, ?)");
      const delState = this.db.prepare("DELETE FROM doc_fts_state WHERE doc_id = ?");
      const putState = this.db.prepare(
        "INSERT OR REPLACE INTO doc_fts_state (doc_id, body_sha, title, indexed_at) VALUES (?, ?, ?, ?)",
      );
      for (const id of plan.ftsDeletes) {
        del.run(id);
        delState.run(id);
      }
      for (const f of plan.ftsUpserts) {
        del.run(f.docId);
        ins.run(f.docId, f.kind, f.title, f.body);
        putState.run(f.docId, f.bodySha, f.title, now);
      }
    }
    if (plan.trashRows.length) {
      const ins = this.db.prepare(
        `INSERT OR REPLACE INTO doc_trash (doc_id, root_doc_id, data_json, artifacts_json, body_sha, original_parent_id, original_position, deleted_by_kind, deleted_by_id, deleted_at, purge_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const t of plan.trashRows) {
        ins.run(
          t.docId,
          t.rootDocId,
          t.dataJson,
          t.artifactsJson,
          t.bodySha,
          t.originalParentId,
          t.originalPosition,
          t.deletedBy.kind,
          t.deletedBy.id ?? null,
          t.deletedAt,
          t.purgeAt,
        );
      }
    }
    if (plan.untrash.length) {
      const del = this.db.prepare("DELETE FROM doc_trash WHERE doc_id = ?");
      for (const id of plan.untrash) del.run(id);
    }
    if (plan.provenance?.length) {
      const ins = this.db.prepare(
        "INSERT OR IGNORE INTO doc_provenance (doc_id, source_kind, source_path, source_sha, imported_at) VALUES (?, ?, ?, ?, ?)",
      );
      for (const r of plan.provenance) ins.run(r.docId, r.sourceKind, r.sourcePath, r.sourceSha, now);
    }
    if (plan.nextDocSeq !== this.docSeq) {
      this.db
        .prepare("INSERT OR REPLACE INTO kv_state (key, value_json, updated_at) VALUES ('doc_event_seq', ?, ?)")
        .run(JSON.stringify(plan.nextDocSeq), now);
    }
  }

  /** Adopts caches after COMMIT; returns events to broadcast. */
  public commit(plan: VaultPlan): ServerEvent[] {
    for (const v of plan.versions) {
      this.heads.set(v.docId, {
        versionId: v.id,
        seq: v.seq,
        bodySha: v.bodySha,
        actorKind: v.actorKind,
        actorId: v.actorId,
        createdAt: v.createdAt,
      });
    }
    for (const [id, sig] of plan.sigUpdates) this.sigs.set(id, sig);
    for (const id of plan.sigDeletes) this.sigs.delete(id);
    this.docSeq = plan.nextDocSeq;
    return plan.events;
  }

  private pruneVersions(docId: string, keepId: string): void {
    const countRow = this.db.prepare("SELECT COUNT(*) AS n FROM doc_versions WHERE doc_id = ?").get(docId) as { n: number };
    const excess = Number(countRow.n) - this.maxVersionsPerDoc;
    if (excess <= 0) return;
    const victims = this.db
      .prepare(
        `SELECT id FROM doc_versions
         WHERE doc_id = ? AND id != ? AND pinned = 0 AND actor_kind = 'person'
           AND review_id IS NULL AND label IS NULL AND reason != 'migration_baseline'
         ORDER BY seq ASC LIMIT ?`,
      )
      .all(docId, keepId, excess) as Array<{ id: string }>;
    const del = this.db.prepare("DELETE FROM doc_versions WHERE id = ?");
    for (const v of victims) del.run(v.id);
  }

  /* ------------------------------------------------------------------ */
  /* direct operations (own transaction; never call inside persist)    */
  /* ------------------------------------------------------------------ */

  private runInTransaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already closed
      }
      throw err;
    }
  }

  /**
   * Writes a version for the doc's current committed body if it differs from the head.
   * Returns the head version id (new or existing) plus an event to broadcast (if any).
   */
  public checkpoint(doc: DocItem, reason: string, actor: DocActorRef): { versionId: string; event: ServerEvent | null } {
    const now = Date.now();
    const bodyJson = stableStringify(canonicalDocBody(doc));
    const bodySha = sha256Hex(bodyJson);
    const head = this.heads.get(doc.id) ?? null;
    if (head && head.bodySha === bodySha) return { versionId: head.versionId, event: null };
    const ref = this.objects.put(bodyJson, now);
    const version: PlannedVersion = {
      id: newVersionId(),
      docId: doc.id,
      seq: (head?.seq ?? 0) + 1,
      parentId: head?.versionId ?? null,
      bodySha,
      title: doc.title,
      kind: doc.kind,
      actorKind: actor.kind,
      actorId: actor.id ?? null,
      reason,
      label: null,
      reviewId: null,
      sizeRaw: ref.sizeRaw,
      createdAt: now,
    };
    const plan = this.emptyPlan();
    plan.versions.push(version);
    plan.nextDocSeq += 1;
    plan.events.push({ type: "doc_version_created", docSeq: plan.nextDocSeq, docId: doc.id, version: plannedToSnapshot(version), at: now });
    this.runInTransaction(() => this.apply(plan, now));
    const events = this.commit(plan);
    return { versionId: version.id, event: events[0] ?? null };
  }

  private emptyPlan(): VaultPlan {
    return {
      versions: [],
      ftsUpserts: [],
      ftsDeletes: [],
      trashRows: [],
      untrash: [],
      events: [],
      sigUpdates: new Map(),
      sigDeletes: [],
      nextDocSeq: this.docSeq,
    };
  }

  /** Writes a `migration_baseline` version for docs that have none. Idempotent. */
  public runBaselineBackfill(limit = Number.POSITIVE_INFINITY): number {
    const docs = this.opts.getDocs();
    const pending = docs.filter((d) => !this.heads.has(d.id)).slice(0, limit === Number.POSITIVE_INFINITY ? undefined : limit);
    if (pending.length === 0) {
      this.markBaselineDone();
      return 0;
    }
    const now = Date.now();
    const plan = this.emptyPlan();
    for (const doc of pending) {
      const bodyJson = stableStringify(canonicalDocBody(doc));
      const ref = this.objects.put(bodyJson, now);
      plan.versions.push({
        id: newVersionId(),
        docId: doc.id,
        seq: 1,
        parentId: null,
        bodySha: ref.sha,
        title: doc.title,
        kind: doc.kind,
        actorKind: "system",
        actorId: null,
        reason: "migration_baseline",
        label: null,
        reviewId: null,
        sizeRaw: ref.sizeRaw,
        createdAt: now,
      });
      if (this.ftsAvailable) {
        plan.ftsUpserts.push({ docId: doc.id, kind: doc.kind, title: doc.title, body: extractDocPlainText(doc), bodySha: ref.sha });
      }
    }
    this.runInTransaction(() => this.apply(plan, now));
    this.commit(plan);
    if (docs.every((d) => this.heads.has(d.id))) this.markBaselineDone();
    return plan.versions.length;
  }

  /**
   * Aligns the vault with the docs actually stored (run on boot after the baseline backfill):
   *   - a body that differs from its head version (written by an older build / outside the vault)
   *     gets a `reconcile_external` system version;
   *   - FTS rows that are missing, stale (body or title) or belong to non-live docs are rebuilt / dropped,
   *     using doc_fts_state as the record of what each row was built from.
   * Idempotent; returns what it touched.
   */
  public reconcile(docs: readonly DocItem[]): { versioned: string[]; reindexed: string[]; removed: string[]; events: ServerEvent[] } {
    const now = Date.now();
    const plan = this.emptyPlan();
    const versioned: string[] = [];
    const reindexed: string[] = [];
    const removed: string[] = [];
    const state = new Map<string, { body_sha: string; title: string }>();
    if (this.ftsAvailable) {
      for (const r of this.db.prepare("SELECT doc_id, body_sha, title FROM doc_fts_state").all() as Array<{
        doc_id: string;
        body_sha: string;
        title: string;
      }>) {
        state.set(r.doc_id, r);
      }
    }
    const live = new Set<string>();
    for (const doc of docs) {
      live.add(doc.id);
      const bodyJson = stableStringify(canonicalDocBody(doc));
      const bodySha = sha256Hex(bodyJson);
      const head = this.heads.get(doc.id) ?? null;
      if (head && head.bodySha !== bodySha) {
        const ref = this.objects.put(bodyJson, now);
        const version: PlannedVersion = {
          id: newVersionId(),
          docId: doc.id,
          seq: head.seq + 1,
          parentId: head.versionId,
          bodySha,
          title: doc.title,
          kind: doc.kind,
          actorKind: "system",
          actorId: null,
          reason: "reconcile_external",
          label: null,
          reviewId: null,
          sizeRaw: ref.sizeRaw,
          createdAt: now,
        };
        plan.versions.push(version);
        plan.nextDocSeq += 1;
        plan.events.push({ type: "doc_version_created", docSeq: plan.nextDocSeq, docId: doc.id, version: plannedToSnapshot(version), at: now });
        versioned.push(doc.id);
      }
      if (this.ftsAvailable) {
        const st = state.get(doc.id);
        if (!st || st.body_sha !== bodySha || st.title !== doc.title) {
          plan.ftsUpserts.push({ docId: doc.id, kind: doc.kind, title: doc.title, body: extractDocPlainText(doc), bodySha });
          reindexed.push(doc.id);
        }
      }
    }
    if (this.ftsAvailable) {
      const indexed = this.db.prepare("SELECT DISTINCT doc_id FROM doc_fts").all() as Array<{ doc_id: string }>;
      const stale = new Set<string>();
      for (const r of indexed) if (!live.has(r.doc_id)) stale.add(r.doc_id);
      for (const id of state.keys()) if (!live.has(id)) stale.add(id);
      for (const id of stale) {
        plan.ftsDeletes.push(id);
        removed.push(id);
      }
    }
    if (isVaultPlanEmpty(plan)) return { versioned, reindexed, removed, events: [] };
    this.runInTransaction(() => this.apply(plan, now));
    const events = this.commit(plan);
    return { versioned, reindexed, removed: removed.sort(), events };
  }

  private markBaselineDone(): void {
    const exists = this.db.prepare("SELECT 1 AS ok FROM kv_state WHERE key = 'vault_baseline_v1_done'").get();
    if (exists) return;
    this.db
      .prepare("INSERT OR REPLACE INTO kv_state (key, value_json, updated_at) VALUES ('vault_baseline_v1_done', ?, ?)")
      .run(JSON.stringify({ at: Date.now() }), Date.now());
  }

  /* ------------------------------------------------------------------ */
  /* versions                                                           */
  /* ------------------------------------------------------------------ */

  public listVersions(docId: string, opts: { before?: number; limit?: number } = {}): DocVersionSnapshot[] {
    const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? 50)), 500);
    const rows = (
      typeof opts.before === "number" && Number.isFinite(opts.before)
        ? this.db
            .prepare("SELECT * FROM doc_versions WHERE doc_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?")
            .all(docId, opts.before, limit)
        : this.db.prepare("SELECT * FROM doc_versions WHERE doc_id = ? ORDER BY seq DESC LIMIT ?").all(docId, limit)
    ) as VersionRow[];
    return rows.map(rowToSnapshot);
  }

  public getVersionMeta(docId: string, versionId: string): DocVersionSnapshot | null {
    const row = this.db.prepare("SELECT * FROM doc_versions WHERE id = ? AND doc_id = ?").get(versionId, docId) as
      | VersionRow
      | undefined;
    return row ? rowToSnapshot(row) : null;
  }

  /** Throws ObjectCorruptError if the cold object fails verification. */
  public getVersion(docId: string, versionId: string): { version: DocVersionSnapshot; body: DocBody } | null {
    const version = this.getVersionMeta(docId, versionId);
    if (!version) return null;
    const body = JSON.parse(this.objects.getText(version.bodySha)) as DocBody;
    return { version, body };
  }

  public updateVersionFlags(
    docId: string,
    versionId: string,
    patch: { pinned?: boolean; label?: string | null },
  ): DocVersionSnapshot | null {
    const existing = this.getVersionMeta(docId, versionId);
    if (!existing) return null;
    if (typeof patch.pinned === "boolean") {
      this.db.prepare("UPDATE doc_versions SET pinned = ? WHERE id = ?").run(patch.pinned ? 1 : 0, versionId);
    }
    if (patch.label !== undefined) {
      const label = typeof patch.label === "string" && patch.label.trim() ? patch.label.trim().slice(0, 120) : null;
      this.db.prepare("UPDATE doc_versions SET label = ? WHERE id = ?").run(label, versionId);
    }
    return this.getVersionMeta(docId, versionId);
  }

  /* ------------------------------------------------------------------ */
  /* trash                                                              */
  /* ------------------------------------------------------------------ */

  public listTrash(): TrashMetadata[] {
    const rows = this.db.prepare("SELECT * FROM doc_trash ORDER BY deleted_at DESC").all() as TrashRow[];
    const byRoot = new Map<string, TrashRow[]>();
    for (const r of rows) {
      const list = byRoot.get(r.root_doc_id) ?? [];
      list.push(r);
      byRoot.set(r.root_doc_id, list);
    }
    const out: TrashMetadata[] = [];
    for (const [rootDocId, list] of byRoot) {
      const root = list.find((r) => r.doc_id === rootDocId) ?? list[0]!;
      const doc = JSON.parse(root.data_json) as DocItem;
      out.push({
        docId: doc.id,
        rootDocId,
        title: doc.title,
        kind: doc.kind,
        childCount: list.length - 1,
        originalParentId: root.original_parent_id,
        deletedBy: { kind: root.deleted_by_kind, id: root.deleted_by_id },
        deletedAt: Number(root.deleted_at),
        purgeAt: Number(root.purge_at),
      });
    }
    return out;
  }

  /** Returns every trash row in the group the given doc belongs to (root first). */
  public getTrashGroup(docId: string): TrashGroupEntry[] {
    const row = this.db.prepare("SELECT root_doc_id FROM doc_trash WHERE doc_id = ?").get(docId) as
      | { root_doc_id: string }
      | undefined;
    if (!row) return [];
    const rows = this.db
      .prepare("SELECT * FROM doc_trash WHERE root_doc_id = ? ORDER BY original_position ASC")
      .all(row.root_doc_id) as TrashRow[];
    rows.sort((a, b) => (a.doc_id === row.root_doc_id ? -1 : b.doc_id === row.root_doc_id ? 1 : 0));
    return rows.map((r) => ({
      doc: JSON.parse(r.data_json) as DocItem,
      artifacts: r.artifacts_json ? (JSON.parse(r.artifacts_json) as unknown[]) : [],
      rootDocId: r.root_doc_id,
      originalParentId: r.original_parent_id,
      originalPosition: Number(r.original_position),
      deletedAt: Number(r.deleted_at),
      purgeAt: Number(r.purge_at),
    }));
  }

  /**
   * Permanently removes trash rows (and their unpinned versions / FTS rows) for the given doc ids.
   * Returns the attachment references those docs held so the caller can reclaim unreferenced files.
   */
  public purgeDocs(docIds: string[], liveDocIds: Set<string>): { purged: string[]; candidates: AttachmentRefs } {
    const purged: string[] = [];
    const candidates: AttachmentRefs = { ids: new Set(), files: new Set() };
    const readRow = this.db.prepare("SELECT data_json FROM doc_trash WHERE doc_id = ?");
    this.runInTransaction(() => {
      const delTrash = this.db.prepare("DELETE FROM doc_trash WHERE doc_id = ?");
      const delVersions = this.db.prepare("DELETE FROM doc_versions WHERE doc_id = ? AND pinned = 0");
      const delFts = this.ftsAvailable ? this.db.prepare("DELETE FROM doc_fts WHERE doc_id = ?") : null;
      const delFtsState = this.ftsAvailable ? this.db.prepare("DELETE FROM doc_fts_state WHERE doc_id = ?") : null;
      for (const id of docIds) {
        const row = readRow.get(id) as { data_json: string } | undefined;
        if (row) {
          try {
            collectAttachmentRefs(JSON.parse(row.data_json) as DocItem, candidates);
          } catch {
            // corrupt row: nothing to reclaim
          }
        }
        delTrash.run(id);
        if (!liveDocIds.has(id)) {
          delVersions.run(id);
          delFts?.run(id);
          delFtsState?.run(id);
        }
        purged.push(id);
      }
    });
    this.loadHeads();
    return { purged, candidates };
  }

  /**
   * Deletes attachment files among `candidates` that nothing references any more: the live snapshot
   * (docs, messages, …) given as `liveJson`, remaining trash rows, and every retained version body.
   * Only plain file names inside `attachmentsDir` are ever touched.
   */
  public reclaimAttachments(candidates: AttachmentRefs, liveJson: string, attachmentsDir: string): string[] {
    if (candidates.ids.size === 0 && candidates.files.size === 0) return [];
    let entries: string[];
    try {
      entries = fs.readdirSync(attachmentsDir);
    } catch {
      return [];
    }
    const haystacks: string[] = [liveJson];
    for (const r of this.db.prepare("SELECT data_json FROM doc_trash").all() as Array<{ data_json: string }>) {
      haystacks.push(r.data_json);
    }
    const shas = this.db.prepare("SELECT DISTINCT body_sha FROM doc_versions").all() as Array<{ body_sha: string }>;
    for (const { body_sha } of shas) {
      try {
        haystacks.push(this.objects.getText(body_sha));
      } catch {
        // missing / corrupt object: cannot prove the attachment is unused -> keep everything it might name
        return [];
      }
    }
    const referenced = (token: string) => haystacks.some((h) => h.includes(token));
    const victims = new Set<string>();
    for (const id of candidates.ids) {
      if (referenced(id)) continue;
      for (const name of entries) if (name === id || name.startsWith(`${id}-`)) victims.add(name);
    }
    for (const file of candidates.files) {
      if (referenced(file) || referenced(encodeURIComponent(file))) continue;
      if (entries.includes(file)) victims.add(file);
    }
    const removed: string[] = [];
    const root = path.resolve(attachmentsDir);
    for (const name of victims) {
      const target = path.resolve(root, name);
      if (path.dirname(target) !== root) continue;
      try {
        fs.rmSync(target, { force: true });
        removed.push(name);
      } catch (err) {
        console.error("[vault] could not remove attachment", name, err);
      }
    }
    return removed.sort();
  }

  public purgeExpired(
    now: number,
    liveDocIds: Set<string>,
    reclaim?: (candidates: AttachmentRefs) => string[],
  ): { purged: string[]; objectsRemoved: number; attachmentsRemoved: string[] } {
    const rows = this.db.prepare("SELECT doc_id FROM doc_trash WHERE purge_at <= ?").all(now) as Array<{ doc_id: string }>;
    const out = rows.length ? this.purgeDocs(rows.map((r) => r.doc_id), liveDocIds) : { purged: [], candidates: { ids: new Set<string>(), files: new Set<string>() } };
    const attachmentsRemoved = reclaim ? reclaim(out.candidates) : [];
    const objectsRemoved = this.objects.gc(now);
    return { purged: out.purged, objectsRemoved, attachmentsRemoved };
  }

  /* ------------------------------------------------------------------ */
  /* provenance (legacy archive)                                        */
  /* ------------------------------------------------------------------ */

  public hasProvenance(sourceKind: string, sourcePath: string, sourceSha: string): boolean {
    return Boolean(
      this.db
        .prepare("SELECT 1 AS ok FROM doc_provenance WHERE source_kind = ? AND source_path = ? AND source_sha = ?")
        .get(sourceKind, sourcePath, sourceSha),
    );
  }

  public recordProvenance(rows: ProvenanceRow[]): void {
    if (rows.length === 0) return;
    const now = Date.now();
    this.runInTransaction(() => {
      const ins = this.db.prepare(
        "INSERT OR IGNORE INTO doc_provenance (doc_id, source_kind, source_path, source_sha, imported_at) VALUES (?, ?, ?, ?, ?)",
      );
      for (const r of rows) ins.run(r.docId, r.sourceKind, r.sourcePath, r.sourceSha, now);
    });
  }

  /* ------------------------------------------------------------------ */
  /* search                                                             */
  /* ------------------------------------------------------------------ */

  /** FTS5 trigram phrase query. Caller must ensure the query has >= 3 characters. */
  public searchFts(query: string, limit: number, kind?: string | null): FtsHit[] {
    if (!this.ftsAvailable) return [];
    const phrase = `"${query.replace(/"/g, '""')}"`;
    const sql = kind
      ? `SELECT doc_id, snippet(doc_fts, 3, '[', ']', '…', 12) AS snip, bm25(doc_fts) AS score
         FROM doc_fts WHERE doc_fts MATCH ? AND kind = ? ORDER BY score LIMIT ?`
      : `SELECT doc_id, snippet(doc_fts, 3, '[', ']', '…', 12) AS snip, bm25(doc_fts) AS score
         FROM doc_fts WHERE doc_fts MATCH ? ORDER BY score LIMIT ?`;
    const rows = (kind ? this.db.prepare(sql).all(phrase, kind, limit) : this.db.prepare(sql).all(phrase, limit)) as Array<{
      doc_id: string;
      snip: string;
      score: number;
    }>;
    return rows.map((r) => ({ docId: r.doc_id, snippet: r.snip, score: Number(r.score) }));
  }
}
