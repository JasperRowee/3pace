/**
 * Track 9 AI entry: any file/folder → Track 0 EditorSelectionCapsule (v1, anchor kind "file").
 *
 * Delivery (`deliverFilesToAi`): one chat message to the docs AI thread carrying EVERY structured capsule
 * (`contextCapsules`, validated and stored by the server) plus the legacy single chip (`toLegacyCapsule`). The text
 * is only the intent instruction and a count: file names, ids, paths and capsule JSON never enter the message body —
 * the server authorizes each capsule for the executing bot and only then injects it into the prompt. Only when no
 * AI thread exists does it fall back to the `3pace:incoming-share` composer channel, which carries the capsules as a
 * structured field. `3pace:attach-capsules` is dispatched for capsule-aware surfaces.
 *
 * "加入项目上下文" (`addFilesToProjectContext`) is a real write: hosted docs are pinned into the project's
 * knowledge base through `POST /api/docs/project-context` (authorized server-side, persisted).
 */
import { toLegacyCapsule, type EditorSelectionCapsule, type FileContextCapsule } from "@3pace/shared";
import type { FileRow } from "./vfs";

export const ATTACH_CAPSULES_EVENT = "3pace:attach-capsules";
export const INCOMING_SHARE_EVENT = "3pace:incoming-share";

export type FileAiIntent = "context" | "audit" | "convert_doc" | "convert_sheet" | "convert_slide" | "rename";

export function buildFileCapsule(
  row: FileRow,
  opts: { headVersionId?: string | null; pathLabel?: string } = {},
): EditorSelectionCapsule | null {
  if (row.source === "archive") return null;
  const label = row.isFolder ? `${row.name}/` : row.name;
  if (row.source === "doc") {
    if (!row.docId) return null;
    return {
      v: 1, editorKind: "file", targetId: row.docId, source: "doc", title: row.name,
      baseVersionId: opts.headVersionId ?? null, anchor: { kind: "file", relativePath: opts.pathLabel ?? row.name },
      excerpt: "", label,
    };
  }
  if (!row.path) return null;
  const prefix = `local:${row.mountedFolderId}:`;
  const relativePath = row.source === "local" && row.id.startsWith(prefix) ? row.id.slice(prefix.length) : row.name;
  return {
    v: 1, editorKind: "file", targetId: row.path, source: "local", title: row.name, baseVersionId: null,
    anchor: { kind: "file", relativePath: opts.pathLabel ?? relativePath }, excerpt: "", label,
  };
}

const INTENT_PROMPT: Record<FileAiIntent, string> = {
  context: "请把以下文件/文件夹加入本次对话的项目上下文，后续问题请以它们为依据作答并标注出处：",
  audit: "请对以下多个文件做交叉审计：逐项比对关键数字、日期、条款与命名是否一致，列出冲突点（标注文件与位置）和修复建议：",
  convert_doc: "请读取以下外部文件，并转换为 3pace 可编辑文档（doc），保留标题层级、列表与表格结构：",
  convert_sheet: "请读取以下外部文件，并转换为 3pace 可编辑表格（sheet），保留表头、数据类型与公式语义：",
  convert_slide: "请读取以下外部文件，并转换为 3pace 可编辑幻灯片（slide），每页保留标题、要点与讲者备注：",
  rename:
    "请为以下文件给出批量归档重命名 / 移动方案，并调用 propose_file_ops 工具提交（ops: [{docId, newTitle?, newParentId?}]）。该工具只生成待审阅方案，用户逐项接受后才会写入；名称不得包含 / 或 \\，不超过 200 字：",
};

/** Message text for a file delivery: the instruction and a count only (references travel as capsules). */
export function buildAiShareText(capsules: readonly EditorSelectionCapsule[], intent: FileAiIntent): string {
  return `${INTENT_PROMPT[intent].replace(/：$/, "")}（共 ${capsules.length} 个附带文件，见文件胶囊）`;
}

export function sendFilesToAi(
  rows: readonly FileRow[],
  intent: FileAiIntent,
  opts: { target?: EventTarget; headVersionOf?: (docId: string) => string | null; pathLabelOf?: (row: FileRow) => string | undefined } = {},
): { ok: boolean; count: number } {
  const capsules = rows
    .map((r) =>
      buildFileCapsule(r, {
        headVersionId: r.docId ? (opts.headVersionOf?.(r.docId) ?? null) : null,
        pathLabel: opts.pathLabelOf?.(r),
      }),
    )
    .filter((c): c is EditorSelectionCapsule => c !== null);
  if (capsules.length === 0) return { ok: false, count: 0 };
  const target = opts.target ?? (typeof window !== "undefined" ? window : null);
  if (!target) return { ok: false, count: 0 };
  target.dispatchEvent(
    new CustomEvent(INCOMING_SHARE_EVENT, {
      detail: { text: buildAiShareText(capsules, intent), source: "file-center", receivedAt: Date.now(), contextCapsules: capsules },
    }),
  );
  target.dispatchEvent(new CustomEvent(ATTACH_CAPSULES_EVENT, { detail: { capsules, intent } }));
  return { ok: true, count: capsules.length };
}

/** Head-version lookups per delivery are bounded (large selections keep `baseVersionId: null` past the cap). */
export const MAX_HEAD_LOOKUPS = 50;

export interface FileAiDeliveryDeps {
  threadId: string | null;
  sendMessage: (
    threadId: string,
    text: string,
    opts: { contextCapsule: FileContextCapsule | null; contextCapsules: EditorSelectionCapsule[] },
  ) => unknown;
  /** Current head version of a hosted doc (vault); failures resolve to null. */
  resolveHeadVersion?: (docId: string) => Promise<string | null>;
  /** Live heads already known by the caller (e.g. the open viewer's `useHeadVersionId`). */
  knownHeads?: Record<string, string | null | undefined>;
  pathLabelOf?: (row: FileRow) => string | undefined;
  /** Called after a chat delivery with a short label (open the AI panel, set the selection label). */
  onOpened?: (label: string) => void;
  target?: EventTarget;
}

export async function deliverFilesToAi(
  rows: readonly FileRow[],
  intent: FileAiIntent,
  deps: FileAiDeliveryDeps,
): Promise<{ ok: boolean; count: number; via: "chat" | "share" | "none" }> {
  const docIds = Array.from(new Set(rows.filter((r) => r.source === "doc" && r.docId).map((r) => r.docId!)));
  const heads = new Map<string, string | null>();
  let lookups = 0;
  await Promise.all(
    docIds.map(async (id) => {
      const known = deps.knownHeads?.[id];
      if (known) return void heads.set(id, known);
      if (!deps.resolveHeadVersion || lookups >= MAX_HEAD_LOOKUPS) return void heads.set(id, null);
      lookups += 1;
      try {
        heads.set(id, (await deps.resolveHeadVersion(id)) ?? null);
      } catch {
        heads.set(id, null);
      }
    }),
  );
  const capsules = rows
    .map((r) => buildFileCapsule(r, { headVersionId: r.docId ? (heads.get(r.docId) ?? null) : null, pathLabel: deps.pathLabelOf?.(r) }))
    .filter((c): c is EditorSelectionCapsule => c !== null);
  if (capsules.length === 0) return { ok: false, count: 0, via: "none" };
  const target = deps.target ?? (typeof window !== "undefined" ? window : null);
  const text = buildAiShareText(capsules, intent);
  if (!deps.threadId) {
    if (!target) return { ok: false, count: 0, via: "none" };
    target.dispatchEvent(
      new CustomEvent(INCOMING_SHARE_EVENT, { detail: { text, source: "file-center", receivedAt: Date.now(), contextCapsules: capsules } }),
    );
    target.dispatchEvent(new CustomEvent(ATTACH_CAPSULES_EVENT, { detail: { capsules, intent } }));
    return { ok: true, count: capsules.length, via: "share" };
  }
  // `contextCapsules` carries every file (target + base version) through the message chain; `contextCapsule` stays
  // the legacy single chip the chat bubble renders.
  await deps.sendMessage(deps.threadId, text, { contextCapsule: toLegacyCapsule(capsules[0]!), contextCapsules: capsules });
  target?.dispatchEvent(new CustomEvent(ATTACH_CAPSULES_EVENT, { detail: { capsules, intent } }));
  deps.onOpened?.(capsules.length === 1 ? capsules[0]!.label : `${capsules.length} 个文件`);
  return { ok: true, count: capsules.length, via: "chat" };
}

export type ProjectContextOutcome =
  | { ok: true; added: number; skipped: number; skippedReasons: string[] }
  | { ok: false; error: string; needsApproval?: boolean };

/**
 * "加入项目上下文": pins the hosted docs of the selection into the project's knowledge base (server write,
 * authorized per doc). Local / archive rows cannot be pinned and are reported as skipped.
 */
export async function addFilesToProjectContext(
  rows: readonly FileRow[],
  projectId: string,
  post: (body: { projectId: string; docIds: string[] }) => Promise<Record<string, unknown>>,
): Promise<ProjectContextOutcome> {
  const docIds = Array.from(new Set(rows.filter((r) => r.source === "doc" && r.docId && !r.isFolder).map((r) => r.docId!)));
  const localSkipped = rows.length - docIds.length;
  if (docIds.length === 0) return { ok: false, error: "本机文件、文件夹与归档条目需先导入为文档才能加入项目上下文" };
  let res: Record<string, unknown>;
  try {
    res = await post({ projectId, docIds });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "连不上本机服务" };
  }
  if (res.ok !== true) {
    const needsApproval = res.code === "FORBIDDEN_NEEDS_APPROVAL" || Boolean(res.actionCard);
    return { ok: false, needsApproval, error: needsApproval ? "需要你确认授权后才能加入项目上下文" : String(res.message ?? res.error ?? "加入项目上下文失败") };
  }
  const added = Array.isArray(res.added) ? res.added.length : 0;
  const rejected = Array.isArray(res.rejected) ? (res.rejected as Array<{ reason?: string }>) : [];
  return { ok: true, added, skipped: rejected.length + localSkipped, skippedReasons: rejected.map((r) => String(r.reason ?? "")) };
}
