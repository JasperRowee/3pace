/**
 * Track 9 · "加入项目上下文": hosted docs join a project's knowledge base. The doc is associated with the project
 * (`projectId`) and pinned, which the prompt builder (`buildSplitPromptContext`, "Project Shared Specs & Team
 * Memory") injects into every bot turn of that project.
 *
 * Authorization is all-or-nothing: the actor needs WRITE on every doc and, for bots / remote members, the target
 * project's content policy must allow doc edits. A denial writes nothing. Docs that already belong to another
 * project are never silently re-homed (reported in `rejected`).
 */
import type { DocItem } from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { checkProjectContentPolicy } from "../permissions.ts";
import { evaluateDocAccess, type VaultActor } from "./doc-access.ts";

export const PROJECT_CONTEXT_MAX = 100;

export type ProjectContextResult =
  | { ok: true; added: string[]; rejected: Array<{ docId: string; reason: string }> }
  | { ok: false; code: "BAD_REQUEST" | "PROJECT_NOT_FOUND"; message: string; status: number }
  | { ok: false; code: "FORBIDDEN_NEEDS_APPROVAL"; message: string; status: 200; doc: DocItem };

export function addDocsToProjectContext(
  store: ThreePaceStore,
  input: { projectId: unknown; docIds: unknown; actor: VaultActor },
): ProjectContextResult {
  const projectId = typeof input.projectId === "string" ? input.projectId.trim() : "";
  if (!projectId) return { ok: false, code: "BAD_REQUEST", message: "projectId 必填", status: 400 };
  if (!Array.isArray(input.docIds) || input.docIds.length === 0) return { ok: false, code: "BAD_REQUEST", message: "docIds 必须是非空数组", status: 400 };
  if (input.docIds.length > PROJECT_CONTEXT_MAX) return { ok: false, code: "BAD_REQUEST", message: `一次最多 ${PROJECT_CONTEXT_MAX} 项`, status: 400 };
  const docIds = Array.from(new Set(input.docIds.filter((x): x is string => typeof x === "string")));
  const snap = store.getSnapshotReadOnly();
  const project = snap.projects.find((p) => p.id === projectId);
  if (!project) return { ok: false, code: "PROJECT_NOT_FOUND", message: `Project not found: ${projectId}`, status: 404 };
  const actor = input.actor;
  const bot = actor.botId ? snap.bots.find((b) => b.id === actor.botId) ?? null : null;

  const rejected: Array<{ docId: string; reason: string }> = [];
  const accepted: string[] = [];
  for (const id of docIds) {
    const doc = snap.docs.find((d) => d.id === id) as DocItem | undefined;
    if (!doc) {
      rejected.push({ docId: id, reason: "文件不存在" });
      continue;
    }
    const access = evaluateDocAccess(snap, doc, actor, "write");
    if (!access.allowed) return { ok: false, code: "FORBIDDEN_NEEDS_APPROVAL", message: access.reason, status: 200, doc };
    if (actor.botId || !actor.isLocal) {
      const pp = checkProjectContentPolicy({ project, actorUserId: actor.isLocal ? snap.me.id : actor.id, bot, action: "doc_edit" });
      if (!pp.allowed) return { ok: false, code: "FORBIDDEN_NEEDS_APPROVAL", message: pp.reason, status: 200, doc };
    }
    if (doc.projectId && doc.projectId !== projectId) {
      rejected.push({ docId: id, reason: "该文件已属于其他项目" });
      continue;
    }
    if (doc.kind === "folder") {
      rejected.push({ docId: id, reason: "文件夹请逐个选择其中的文件" });
      continue;
    }
    accepted.push(id);
  }
  if (accepted.length === 0) return { ok: true, added: [], rejected };
  return store.mutate("project_context_docs_added", (draft) => {
    const added: string[] = [];
    for (const id of accepted) {
      const doc = draft.docs.find((d) => d.id === id);
      if (!doc || (doc.projectId && doc.projectId !== projectId)) continue;
      doc.projectId = projectId;
      doc.pinned = true;
      doc.updatedAt = Date.now();
      added.push(id);
    }
    return { ok: true as const, added, rejected };
  });
}
