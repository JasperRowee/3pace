/**
 * Track 7 · structured PDF capsules in the bot execution chain.
 *
 * Intake (`postThreadMessage`): the untrusted `contextCapsules` were sanitised (`sanitizeEditorCapsules`); the one
 * that belongs to the legacy chip's target is attached as `contextCapsule.editor` (the same field Track 1 uses), a
 * client-supplied `editor` / `serverHeadVersionId` is never trusted, and the server stamps the real head.
 * Turn (`buildDynamicTurnContext`): a PDF page selection or a pdf_template fill-in request is rendered as an
 * explicit contract instead of dumping the doc body (for a PDF that body is only annotation JSON).
 */
import {
  EDITOR_CAPSULE_EXCERPT_MAX,
  sanitizeEditorCapsules,
  type DocItem,
  type EditorSelectionCapsule,
  type FileContextCapsule,
} from "@3pace/shared";

export function attachEditorCapsule(
  legacy: FileContextCapsule | null | undefined,
  sanitized: EditorSelectionCapsule[] | null,
  headOf: (docId: string) => string | null,
): FileContextCapsule | null {
  if (!legacy || typeof legacy !== "object" || typeof legacy.targetId !== "string") return legacy ?? null;
  // Drop whatever the client put into the server-owned fields; re-derive them below.
  const { editor: clientEditor, serverHeadVersionId: _forged, ...base } = legacy as FileContextCapsule & {
    editor?: unknown;
    serverHeadVersionId?: unknown;
  };
  const candidates = [...(sanitized ?? []), ...(sanitizeEditorCapsules(clientEditor ? [clientEditor] : []) ?? [])];
  const editor = candidates.find((c) => c.targetId === base.targetId);
  if (!editor) return base;
  return { ...base, editor, ...(editor.source === "doc" ? { serverHeadVersionId: headOf(editor.targetId) } : {}) };
}

const isPdfPageCapsule = (c: EditorSelectionCapsule) =>
  c.anchor.kind === "file" && /#page=\d+(?:-\d+)?$/.test(c.anchor.relativePath) && typeof c.anchor.lineStart === "number";

/** Rendered contract for the bot turn, or null when the capsule is not a Track 7 PDF / template capsule. */
export function renderPdfCapsuleForBot(doc: DocItem | undefined, capsule: FileContextCapsule): string | null {
  const c = capsule.editor;
  if (!c || !doc || doc.id !== c.targetId) return null;
  const head = capsule.serverHeadVersionId ?? null;
  const excerpt = c.excerpt.slice(0, EDITOR_CAPSULE_EXCERPT_MAX);

  if (doc.kind === "pdf_template" && c.editorKind === "pdf_template") {
    const fields = excerpt.split("\n").map((f) => f.trim()).filter(Boolean).slice(0, 200);
    return [
      `[PDF 模板 · 对话填数]《${doc.title}》（docId="${doc.id}"）`,
      `模板字段：${fields.join("、") || "（模板暂无 {{字段}}）"}`,
      "请根据用户的要求为每一份文档填写字段，只回复一个 ```json 代码块：内容是对象数组，每个对象对应一份 PDF，键只能是上面的字段名，值为纯文本。",
      "不确定的值留空字符串，不要编造；用户会在模板编辑器里逐份预览确认后再批量出片。",
    ].join("\n");
  }

  if (doc.kind === "pdf" && isPdfPageCapsule(c)) {
    const label = c.label || `P${c.anchor.kind === "file" ? c.anchor.lineStart : ""}`;
    const lines = [`[PDF 选区 · 带页码引用]《${doc.title}》${label}（docId="${doc.id}"）`];
    if (c.baseVersionId && head && c.baseVersionId !== head) {
      lines.push(`注意：提问时的版本 ${c.baseVersionId} 与当前版本 ${head} 不同，文档（批注）在此之后已变化；PDF 原文页码不变。`);
    } else {
      lines.push(`版本：${JSON.stringify(head ?? c.baseVersionId)}`);
    }
    lines.push("选区原文（按 [P页码] 分段）：", excerpt || "（空：请先用 read_doc 读取对应页）");
    lines.push(`回答要求：每条结论后用 [P页码] 标注出处（如 [P2] 或 [P2-3]），只依据 ${label} 的原文；原文没有的内容直接说明没有，不要编造。`);
    return lines.join("\n");
  }
  return null;
}
