import { deckPlainText, isSlideContent, parseDeck } from "@3pace/canvas-core";
import { boardNodesToElements, restoreBoardElements, type DocItem } from "@3pace/shared";
import { sha256Hex } from "./object-store.ts";

/** Deterministic JSON (sorted object keys, undefined dropped). */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value === undefined ? null : value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => (v === undefined ? "null" : stableStringify(v))).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

/** Fields that make up a doc "body" (versioned content). Everything else is metadata. */
export const DOC_BODY_FIELDS = [
  "content",
  "sheets",
  "boardNodes",
  "slides",
  "unifiedPages",
  "pdfUrl",
  "pdfAttachmentId",
  "pdfFileName",
  "pdfSizeBytes",
  "fileUrl",
  "fileAttachmentId",
  "fileName",
  "fileSizeBytes",
  "fileMime",
] as const satisfies ReadonlyArray<keyof DocItem>;

export type DocBodyField = (typeof DOC_BODY_FIELDS)[number];
export type DocBody = { kind: DocItem["kind"] } & Partial<Pick<DocItem, DocBodyField>>;

export function canonicalDocBody(doc: DocItem): DocBody {
  const body: DocBody = { kind: doc.kind };
  for (const field of DOC_BODY_FIELDS) {
    const value = doc[field];
    if (value !== undefined && value !== null) {
      (body as Record<string, unknown>)[field] = value;
    }
  }
  if (body.content === undefined) body.content = "";
  return body;
}

export function serializeDocBody(doc: DocItem): string {
  return stableStringify(canonicalDocBody(doc));
}

export function docBodySha(doc: DocItem): string {
  return sha256Hex(serializeDocBody(doc));
}

/** Metadata signature (everything except body fields and updatedAt). */
export function docMetaSignature(doc: DocItem): string {
  const meta: Record<string, unknown> = {};
  const bodySet = new Set<string>(DOC_BODY_FIELDS);
  for (const [k, v] of Object.entries(doc)) {
    if (bodySet.has(k) || k === "updatedAt") continue;
    meta[k] = v;
  }
  return stableStringify(meta);
}

/** Writes body fields back onto a doc (fields absent from the body are cleared). */
export function applyDocBody(doc: DocItem, body: DocBody): void {
  const target = doc as unknown as Record<string, unknown>;
  // Track 4 · board restore: restored elements become newer than the current replica (+ delete records for what
  // the restore removes), so P2P / cloud peers converge on the restored board instead of undoing it.
  if (doc.kind === "board" && body.kind === "board") {
    const r = restoreBoardElements(doc, boardNodesToElements(body.boardNodes ?? []));
    body = { ...body, boardNodes: r.boardNodes };
    doc.boardTombstones = r.boardTombstones;
  }
  for (const field of DOC_BODY_FIELDS) {
    const value = (body as Record<string, unknown>)[field];
    if (value === undefined) {
      if (field === "content") target.content = "";
      else delete target[field];
    } else {
      target[field] = value;
    }
  }
}

export const FTS_BODY_MAX_CHARS = 512 * 1024;

export function extractDocPlainText(doc: Pick<DocItem, "kind" | "content" | "sheets" | "boardNodes" | "slides" | "unifiedPages" | "fileName" | "pdfFileName">): string {
  const parts: string[] = [];
  switch (doc.kind) {
    case "sheet":
      for (const tab of doc.sheets ?? []) {
        parts.push(tab.title);
        for (const row of tab.rows ?? []) parts.push((row ?? []).map((c) => c?.raw ?? "").join("\t"));
      }
      break;
    case "board":
      for (const n of doc.boardNodes ?? []) parts.push([n.label, n.sublabel].filter(Boolean).join(" "));
      break;
    case "slide":
      // a deck body is indexed as its plain text (titles, every text box, speaker notes) — never as raw JSONL
      if (isSlideContent(doc.content)) {
        parts.push(deckPlainText(parseDeck(doc.content).deck));
        const text = parts.join("\n");
        return text.length > FTS_BODY_MAX_CHARS ? text.slice(0, FTS_BODY_MAX_CHARS) : text;
      }
      for (const s of doc.slides ?? []) parts.push([s.title, s.subtitle ?? "", ...(s.bullets ?? []), s.notes ?? ""].join("\n"));
      break;
    case "file":
      parts.push(doc.fileName ?? "");
      break;
    case "pdf":
      parts.push(doc.pdfFileName ?? "");
      break;
    default:
      break;
  }
  if (typeof doc.content === "string" && doc.content) parts.push(doc.content);
  if (Array.isArray(doc.unifiedPages)) {
    for (const page of doc.unifiedPages) {
      if (page.title) parts.push(page.title);
      if (page.subtitle) parts.push(page.subtitle);
      if (typeof page.content === "string" && page.content) parts.push(page.content);
      if (page.pdfFileName) parts.push(page.pdfFileName);
      for (const tab of page.sheets ?? []) {
        if (tab.title) parts.push(tab.title);
        for (const row of tab.rows ?? []) parts.push((row ?? []).map((c) => c?.raw ?? "").join("\t"));
      }
    }
  }
  const text = parts.filter(Boolean).join("\n");
  return text.length > FTS_BODY_MAX_CHARS ? text.slice(0, FTS_BODY_MAX_CHARS) : text;
}

/** Attachment files a doc body points at: attachment ids (`<id>-<name>` on disk) and `/api/attachments/<file>` urls. */
export interface AttachmentRefs {
  ids: Set<string>;
  files: Set<string>;
}

const ATTACHMENT_URL_RE = /^\/api\/attachments\/([^/?#]+)/;

export function collectAttachmentRefs(doc: Partial<DocItem>, into: AttachmentRefs = { ids: new Set(), files: new Set() }): AttachmentRefs {
  for (const id of [doc.pdfAttachmentId, doc.fileAttachmentId]) {
    if (typeof id === "string" && /^[A-Za-z0-9_-]+$/.test(id.trim())) into.ids.add(id.trim());
  }
  const urls: Array<string | null | undefined> = [doc.pdfUrl, doc.fileUrl];
  if (Array.isArray(doc.unifiedPages)) {
    for (const page of doc.unifiedPages) {
      if (page?.pdfUrl) urls.push(page.pdfUrl);
    }
  }
  for (const url of urls) {
    if (typeof url !== "string") continue;
    const m = ATTACHMENT_URL_RE.exec(url.trim());
    if (!m) continue;
    let name: string;
    try {
      name = decodeURIComponent(m[1]!);
    } catch {
      continue;
    }
    if (name && name === name.split(/[\\/]/).pop()) into.files.add(name);
  }
  return into;
}
