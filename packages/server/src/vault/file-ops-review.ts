/**
 * Track 9 · batch rename / move as a Track 0 review ("propose → review per hunk → apply on accept").
 *
 * A proposal (AI tool `propose_file_ops` or the desktop tidy plan) only creates a ReviewDiffItem of kind
 * `file_ops`; nothing is renamed or moved. Accepting a hunk re-checks that the doc still has the title / parent the
 * proposal was made against (else DIFF_STALE, nothing written) and applies that single op in one transaction.
 * Rejecting only records the decision.
 *
 * Authorization (Astra closing #4): a proposal only contains ops whose source doc and target folder the proposing
 * actor can READ; accepting an op needs WRITE on the source doc and on the target folder plus the project content
 * policy of both projects. The route checks first (approval card), and the same check runs again inside the commit
 * transaction, so a denied accept changes neither the doc nor the hunk.
 */
import type { AppBootstrapSnapshot, DocItem, FileOpProposal, InlineDiffHunk, ReviewDiffItem } from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { checkProjectContentPolicy, makeId } from "../permissions.ts";
import { evaluateDocAccess, type VaultActor } from "./doc-access.ts";
import { vaultFailure, type VaultFailure } from "./doc-vault-ops.ts";

export const FILE_OPS_MAX = 200;
export const FILE_NAME_MAX = 200;

export interface FileOpInput {
  docId?: unknown;
  newTitle?: unknown;
  /** string = folder id, null = root; absent = no move */
  newParentId?: unknown;
}

export function validateFileName(name: unknown): string | null {
  if (typeof name !== "string") return "名称必须是字符串";
  const n = name.trim();
  if (!n) return "名称为空";
  if (n.length > FILE_NAME_MAX) return `名称超过 ${FILE_NAME_MAX} 字`;
  if (/[/\\]/.test(n)) return "名称不能包含路径分隔符";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(n)) return "名称包含控制字符";
  if (n === "." || n === "..") return "名称非法";
  return null;
}

function docPath(snap: AppBootstrapSnapshot, parentId: string | null, title: string): string {
  const parts = [title];
  const seen = new Set<string>();
  for (let cur = parentId; cur && !seen.has(cur); ) {
    seen.add(cur);
    const p = snap.docs.find((d) => d.id === cur);
    if (!p) break;
    parts.unshift(p.title);
    cur = p.parentId ?? null;
  }
  return `/${parts.join("/")}`;
}

function isSelfOrDescendant(snap: AppBootstrapSnapshot, ancestorId: string, candidateId: string): boolean {
  const seen = new Set<string>();
  for (let cur: string | null = candidateId; cur && !seen.has(cur); ) {
    if (cur === ancestorId) return true;
    seen.add(cur);
    cur = snap.docs.find((d) => d.id === cur)?.parentId ?? null;
  }
  return false;
}

/** Denial for applying `op` as `actor`, or null when allowed. `doc` is the doc the approval card should name. */
export function evaluateFileOpWrite(
  snap: AppBootstrapSnapshot,
  op: Pick<FileOpProposal, "docId" | "beforeParentId" | "afterParentId">,
  actor: VaultActor,
): { doc: DocItem; reason: string } | null {
  const source = snap.docs.find((d) => d.id === op.docId) as DocItem | undefined;
  if (!source) return null; // the commit reports DIFF_STALE
  const sourceAccess = evaluateDocAccess(snap, source, actor, "write");
  if (!sourceAccess.allowed) return { doc: source, reason: sourceAccess.reason };
  const touched: DocItem[] = [source];
  if (op.afterParentId !== op.beforeParentId && op.afterParentId !== null) {
    const folder = snap.docs.find((d) => d.id === op.afterParentId) as DocItem | undefined;
    if (folder) {
      const folderAccess = evaluateDocAccess(snap, folder, actor, "write");
      if (!folderAccess.allowed) return { doc: folder, reason: `移入目标文件夹：${folderAccess.reason}` };
      touched.push(folder);
    }
  }
  // the project content policy restricts members and every bot (even the owner's own); the local owner acting
  // directly is the policy author and is not restricted by it
  if (actor.botId || !actor.isLocal) {
    const bot = actor.botId ? snap.bots.find((b) => b.id === actor.botId) ?? null : null;
    for (const d of touched) {
      const project = d.projectId ? snap.projects.find((p) => p.id === d.projectId) : undefined;
      if (!project) continue;
      const pp = checkProjectContentPolicy({ project, actorUserId: actor.isLocal ? snap.me.id : actor.id, bot, action: "doc_edit" });
      if (!pp.allowed) return { doc: d, reason: pp.reason };
    }
  }
  return null;
}

/** Folders whose titles `docPath(snap, parentId, …)` would disclose (the full chain above a doc / under a target). */
function disclosedFolderChain(snap: AppBootstrapSnapshot, parentId: string | null): DocItem[] {
  const out: DocItem[] = [];
  const seen = new Set<string>();
  for (let cur = parentId; cur && !seen.has(cur); ) {
    seen.add(cur);
    const p = snap.docs.find((d) => d.id === cur) as DocItem | undefined;
    if (!p) break;
    out.push(p);
    cur = p.parentId ?? null;
  }
  return out;
}

/** Read check of a proposal op's source doc and target folder for the proposing actor. */
function proposalReadDenied(snap: AppBootstrapSnapshot, docs: DocItem[], actor: VaultActor | undefined): string | null {
  if (!actor) return null;
  for (const d of docs) {
    const access = evaluateDocAccess(snap, d, actor, "read");
    if (!access.allowed) return `无读取权限：${access.reason}`;
  }
  return null;
}

export interface ProposeFileOpsResult {
  ok: true;
  review: ReviewDiffItem | null;
  rejected: Array<{ docId: string; reason: string }>;
}

export function proposeFileOpsReview(
  store: ThreePaceStore,
  input: { ops: unknown; threadId?: string | null; botId?: string | null; summary?: string; actor: VaultActor },
): ProposeFileOpsResult | VaultFailure {
  if (!Array.isArray(input.ops) || input.ops.length === 0) return vaultFailure("BAD_REQUEST", "ops must be a non-empty array", 400);
  if (input.ops.length > FILE_OPS_MAX) return vaultFailure("BAD_REQUEST", `一次最多 ${FILE_OPS_MAX} 项`, 400);
  return store.mutate("file_ops_review_proposed", (snap) => {
    const rejected: Array<{ docId: string; reason: string }> = [];
    const hunks: InlineDiffHunk[] = [];
    const fileOps: FileOpProposal[] = [];
    const seen = new Set<string>();
    const reviewId = makeId("rev");
    for (const raw of input.ops as FileOpInput[]) {
      const docId = typeof raw?.docId === "string" ? raw.docId : "";
      const doc = snap.docs.find((d) => d.id === docId);
      if (!doc) {
        rejected.push({ docId, reason: "文件不存在" });
        continue;
      }
      const sourceDenied = proposalReadDenied(snap, [doc as DocItem], input.actor);
      if (sourceDenied) {
        // never echo the title of a doc the caller cannot read
        rejected.push({ docId, reason: sourceDenied.replace(/《[^》]*》/g, "该文件") });
        continue;
      }
      const wantsRename = raw.newTitle !== undefined;
      const wantsMove = raw.newParentId !== undefined;
      if (!wantsRename && !wantsMove) {
        rejected.push({ docId, reason: "未指定 newTitle 或 newParentId" });
        continue;
      }
      if (seen.has(docId)) {
        rejected.push({ docId, reason: "同一文件只能有一项" });
        continue;
      }
      const beforeParentId = doc.parentId ?? null;
      let afterTitle = doc.title;
      let afterParentId = beforeParentId;
      if (wantsRename) {
        const err = validateFileName(raw.newTitle);
        if (err) {
          rejected.push({ docId, reason: err });
          continue;
        }
        afterTitle = String(raw.newTitle).trim();
      }
      if (wantsMove) {
        const target = raw.newParentId === null ? null : typeof raw.newParentId === "string" ? raw.newParentId : undefined;
        if (target === undefined) {
          rejected.push({ docId, reason: "newParentId 必须是文件夹 id 或 null" });
          continue;
        }
        if (target !== null) {
          const folder = snap.docs.find((d) => d.id === target);
          if (!folder || folder.kind !== "folder") {
            rejected.push({ docId, reason: "目标不是文件夹" });
            continue;
          }
          const folderDenied = proposalReadDenied(snap, [folder as DocItem], input.actor);
          if (folderDenied) {
            rejected.push({ docId, reason: folderDenied.replace(/《[^》]*》/g, "目标文件夹") });
            continue;
          }
          if (isSelfOrDescendant(snap, docId, target)) {
            rejected.push({ docId, reason: "不能移动到自身或子文件夹内" });
            continue;
          }
        }
        afterParentId = target;
      }
      if (afterTitle === doc.title && afterParentId === beforeParentId) continue;
      const isMove = afterParentId !== beforeParentId;
      // a move shows both full paths: every folder on them must be readable by the proposer (titles never leak)
      if (
        isMove &&
        proposalReadDenied(snap, [...disclosedFolderChain(snap, beforeParentId), ...disclosedFolderChain(snap, afterParentId)], input.actor)
      ) {
        rejected.push({ docId, reason: "无读取权限：源或目标路径上的上级文件夹不可读" });
        continue;
      }
      seen.add(docId);
      const hunkId = `${reviewId}:${hunks.length}`;
      const before = isMove ? docPath(snap, beforeParentId, doc.title) : doc.title;
      const after = isMove ? docPath(snap, afterParentId, afterTitle) : afterTitle;
      hunks.push({
        id: hunkId, index: hunks.length, anchor: { kind: "file", relativePath: before }, op: "replace",
        before, after, oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, status: "pending",
      });
      fileOps.push({ hunkId, docId, op: isMove ? "move" : "rename", beforeTitle: doc.title, afterTitle, beforeParentId, afterParentId });
    }
    if (hunks.length === 0) return { ok: true as const, review: null, rejected };
    const bot = input.botId ? snap.bots.find((b) => b.id === input.botId) : undefined;
    const review: ReviewDiffItem = {
      id: reviewId,
      threadId: input.threadId ?? "",
      docId: null,
      targetTitle: `${hunks.length} 个文件`,
      kind: "file_ops",
      botId: bot?.id ?? "",
      botName: bot?.name ?? snap.me.name ?? "我",
      summary: input.summary?.slice(0, 500) || `重命名 / 移动 ${hunks.length} 个文件`,
      additions: hunks.length,
      deletions: hunks.length,
      beforeText: hunks.map((h) => h.before).join("\n"),
      afterText: hunks.map((h) => h.after).join("\n"),
      status: "pending",
      hunks,
      fileOps,
      createdAt: Date.now(),
    };
    snap.reviewDiffs.unshift(review);
    return { ok: true as const, review: structuredClone(review), rejected };
  });
}

/** The doc a file-op hunk targets (for the route's per-doc write authorization). */
export function fileOpDocId(snap: AppBootstrapSnapshot, reviewId: string, hunkId: string): string | null {
  const r = snap.reviewDiffs.find((x) => x.id === reviewId);
  return r?.kind === "file_ops" ? (r.fileOps?.find((o) => o.hunkId === hunkId)?.docId ?? null) : null;
}

class FileOpStale extends Error {}
class FileOpDenied extends Error {}

function summarize(review: ReviewDiffItem): ReviewDiffItem["status"] {
  const hunks = review.hunks ?? [];
  if (hunks.some((h) => h.status === "pending")) return hunks.some((h) => h.status !== "pending") ? "partial" : "pending";
  if (hunks.every((h) => h.status === "accepted")) return "accepted";
  if (hunks.every((h) => h.status === "rejected")) return "reverted";
  return "partial";
}

export function decideFileOpHunk(
  store: ThreePaceStore,
  reviewId: string,
  hunkId: string,
  decision: "accept" | "reject",
  /** Accept only: re-checked inside the commit; a denial rolls back (nothing written, hunk stays pending). */
  actor?: VaultActor,
): { ok: true; review: ReviewDiffItem; doc: DocItem | null } | VaultFailure {
  const existing = store.getSnapshotReadOnly().reviewDiffs.find((r) => r.id === reviewId);
  if (!existing || existing.kind !== "file_ops") return vaultFailure("REVIEW_NOT_FOUND", `Review not found: ${reviewId}`, 404);
  const hunk = existing.hunks?.find((h) => h.id === hunkId);
  const op = existing.fileOps?.find((o) => o.hunkId === hunkId);
  if (!hunk || !op) return vaultFailure("HUNK_NOT_FOUND", `Hunk not found: ${hunkId}`, 404);
  if (hunk.status !== "pending") return { ok: true, review: structuredClone(existing), doc: null };
  try {
    return store.mutate(decision === "accept" ? "file_op_accepted" : "file_op_rejected", (snap, helpers) => {
      const r = snap.reviewDiffs.find((x) => x.id === reviewId)!;
      const h = r.hunks!.find((x) => x.id === hunkId)!;
      let changed: DocItem | null = null;
      if (decision === "accept") {
        const doc = snap.docs.find((d) => d.id === op.docId);
        if (!doc) throw new FileOpStale("文件已不存在");
        if (doc.title !== op.beforeTitle || (doc.parentId ?? null) !== op.beforeParentId) {
          throw new FileOpStale(`《${doc.title}》在提出方案后已被修改，请重新生成方案`);
        }
        if (op.afterParentId !== null) {
          const folder = snap.docs.find((d) => d.id === op.afterParentId);
          if (!folder || folder.kind !== "folder" || isSelfOrDescendant(snap, doc.id, op.afterParentId)) {
            throw new FileOpStale("目标文件夹已不存在或已变为子文件夹");
          }
        }
        if (actor) {
          const denied = evaluateFileOpWrite(snap, op, actor);
          if (denied) throw new FileOpDenied(denied.reason);
        }
        doc.title = op.afterTitle;
        doc.parentId = op.afterParentId;
        doc.updatedAt = Date.now();
        helpers.setVersionMeta(
          actor?.botId ? { actorKind: "bot", actorId: actor.botId, reviewId: r.id } : { actorKind: "person", actorId: snap.me.id, reviewId: r.id },
          doc.id,
        );
        changed = structuredClone(doc);
      }
      h.status = decision === "accept" ? "accepted" : "rejected";
      r.status = summarize(r);
      return { ok: true as const, review: structuredClone(r), doc: changed };
    });
  } catch (err) {
    if (err instanceof FileOpStale) return vaultFailure("DIFF_STALE", err.message, 409);
    if (err instanceof FileOpDenied) return vaultFailure("FORBIDDEN_NEEDS_APPROVAL", err.message, 200);
    throw err;
  }
}
