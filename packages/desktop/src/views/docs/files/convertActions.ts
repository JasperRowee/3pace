/**
 * Track 9 "turn any external file into an editable 3pace doc / sheet / slide".
 *  - native, deterministic: xlsx/csv → sheet (`POST /api/docs/import-xlsx`), text / markdown / code / json → doc;
 *  - everything else convertible (Office, PDF, images, other spreadsheets) is handed to AI with the file capsule; the
 *    bot generates the target through create_doc (doc content / sheet tabs / slide pages).
 */
import type { FileAiIntent } from "./fileCapsules";
import { resolveApiUrl } from "./fileCenterApi";
import type { PreviewKind } from "./previewKind";

export const MAX_IMPORT_BYTES = 32 * 1024 * 1024;
/** Native text → doc import bound (larger text goes through AI in parts). */
export const MAX_TEXT_IMPORT_BYTES = 2 * 1024 * 1024;

export type ConvertOptionId = "import_sheet" | "import_doc" | Extract<FileAiIntent, "convert_doc" | "convert_sheet" | "convert_slide">;

export interface ConvertOption {
  id: ConvertOptionId;
  label: string;
  /** true → handled by AI through a capsule; false → native deterministic import */
  viaAi: boolean;
}

const OPT: Record<ConvertOptionId, ConvertOption> = {
  import_sheet: { id: "import_sheet", label: "导入为可编辑表格", viaAi: false },
  import_doc: { id: "import_doc", label: "导入为可编辑文档", viaAi: false },
  convert_sheet: { id: "convert_sheet", label: "让 AI 转为表格", viaAi: true },
  convert_doc: { id: "convert_doc", label: "让 AI 转为文档", viaAi: true },
  convert_slide: { id: "convert_slide", label: "让 AI 转为幻灯片", viaAi: true },
};

const SLIDE_EXT = /^(pptx?|key|odp)$/;

export function convertOptionsFor(kind: PreviewKind | "folder", ext: string): ConvertOption[] {
  const e = ext.toLowerCase();
  switch (kind) {
    case "spreadsheet":
    case "csv":
      return [...(e === "xlsx" || e === "csv" ? [OPT.import_sheet] : []), OPT.convert_sheet, OPT.convert_doc, OPT.convert_slide];
    case "office":
      return SLIDE_EXT.test(e) ? [OPT.convert_slide, OPT.convert_doc, OPT.convert_sheet] : [OPT.convert_doc, OPT.convert_sheet, OPT.convert_slide];
    case "pdf":
      return [OPT.convert_doc, OPT.convert_sheet, OPT.convert_slide];
    case "text":
      return [OPT.import_doc, OPT.convert_doc, OPT.convert_sheet, OPT.convert_slide];
    case "json":
      return [OPT.import_doc, OPT.convert_sheet, OPT.convert_doc];
    case "image":
      return [OPT.convert_doc, OPT.convert_sheet];
    default:
      return [];
  }
}

const VERBATIM_DOC_EXT = new Set(["md", "markdown", "txt", "text", ""]);

/** Text / markdown / code / json → a real editable doc (code fenced with its language). */
export async function importAsDoc(input: {
  url: string;
  fileName: string;
  ext: string;
  sizeBytes?: number | null;
  projectId?: string | null;
  parentId?: string | null;
}): Promise<{ ok: true; docId: string } | { ok: false; error: string }> {
  if (typeof input.sizeBytes === "number" && input.sizeBytes > MAX_TEXT_IMPORT_BYTES) {
    return { ok: false, error: `文本超过 ${MAX_TEXT_IMPORT_BYTES / 1048576} MB，请让 AI 分段转换` };
  }
  try {
    const raw = await fetch(resolveApiUrl(input.url));
    if (!raw.ok) return { ok: false, error: `读取原文件失败 (${raw.status})` };
    const text = await raw.text();
    if (text.length > MAX_TEXT_IMPORT_BYTES) return { ok: false, error: `文本超过 ${MAX_TEXT_IMPORT_BYTES / 1048576} MB，请让 AI 分段转换` };
    const ext = input.ext.toLowerCase();
    const content = VERBATIM_DOC_EXT.has(ext) ? text : `\`\`\`${ext}\n${text.replace(/\n$/, "")}\n\`\`\``;
    const payload: Record<string, string> = {
      title: input.fileName.replace(/\.[^.]+$/, "") || input.fileName,
      kind: "doc",
      content,
    };
    if (input.projectId) payload.projectId = input.projectId;
    if (input.parentId) payload.parentId = input.parentId;
    const res = await fetch(resolveApiUrl("/api/docs"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; doc?: { id?: string }; error?: string; message?: string };
    if (!res.ok || data.ok === false || !data.doc?.id) return { ok: false, error: data.error ?? data.message ?? `导入失败 (${res.status})` };
    return { ok: true, docId: data.doc.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "导入失败" };
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) bin += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(bin);
}

export async function importAsSheet(input: {
  url: string;
  fileName: string;
  sizeBytes?: number | null;
  projectId?: string | null;
}): Promise<{ ok: true; docId: string } | { ok: false; error: string }> {
  if (typeof input.sizeBytes === "number" && input.sizeBytes > MAX_IMPORT_BYTES) {
    return { ok: false, error: `文件超过 ${MAX_IMPORT_BYTES / 1048576} MB，无法直接导入，请让 AI 分批转换` };
  }
  try {
    const raw = await fetch(resolveApiUrl(input.url));
    if (!raw.ok) return { ok: false, error: `读取原文件失败 (${raw.status})` };
    const bytes = new Uint8Array(await raw.arrayBuffer());
    if (bytes.length > MAX_IMPORT_BYTES) return { ok: false, error: `文件超过 ${MAX_IMPORT_BYTES / 1048576} MB，无法直接导入` };
    const payload: Record<string, string> = {
      base64: bytesToBase64(bytes),
      filename: input.fileName,
      title: input.fileName.replace(/\.(xlsx|csv)$/i, ""),
    };
    if (input.projectId) payload.projectId = input.projectId;
    const res = await fetch(resolveApiUrl("/api/docs/import-xlsx"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; doc?: { id?: string }; error?: string };
    if (!res.ok || !data.ok || !data.doc?.id) return { ok: false, error: data.error ?? `导入失败 (${res.status})` };
    return { ok: true, docId: data.doc.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "导入失败" };
  }
}
