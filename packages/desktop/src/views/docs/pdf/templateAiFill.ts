/**
 * pdf_template chat fill-in (Astra #4): the user asks a chosen bot to fill the template's fields in chat; the bot
 * gets the field list through a structured `pdf_template` capsule (rendered server-side as a JSON-array reply
 * contract), its reply rows are previewed one by one in the A4 sandbox and only exported after confirmation.
 */
import { EDITOR_CAPSULE_EXCERPT_MAX, type EditorSelectionCapsule } from "@3pace/shared";
import { parseBatchRows } from "./templateBinding.ts";

export const AI_FILL_MAX_ROWS = 200;

export function buildTemplateFillCapsule(input: {
  docId: string;
  title: string;
  fields: readonly string[];
  baseVersionId: string | null;
}): EditorSelectionCapsule {
  const title = input.title || "PDF 模板";
  return {
    v: 1,
    editorKind: "pdf_template",
    targetId: input.docId,
    source: "doc",
    title,
    baseVersionId: input.baseVersionId,
    anchor: { kind: "file", relativePath: `${title}#fields` },
    excerpt: input.fields.join("\n").slice(0, EDITOR_CAPSULE_EXCERPT_MAX),
    label: `${input.fields.length} 个字段`,
  };
}

export function buildTemplateFillPrompt(request: string, fields: readonly string[]): string {
  const ask = request.trim() || "请帮我填写这份模板";
  return `【PDF 模板填数】${ask}\n\n请按模板字段（${fields.join("、")}）回复一个 JSON 数组，每个对象一份，我会逐份预览确认后批量出片。`;
}

/** Rows from the first ```json block (or a bare JSON array) of a bot reply, restricted to the template fields. */
export function extractFillRows(text: string, fields: readonly string[]): Record<string, string>[] {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1];
  const bare = fenced ?? /\[[\s\S]*\]/.exec(text)?.[0] ?? "";
  if (!bare.trim().startsWith("[")) return [];
  const allowed = new Set(fields);
  return parseBatchRows(bare.trim())
    .map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => allowed.has(k))))
    .filter((row) => Object.values(row).some((v) => v.trim()))
    .slice(0, AI_FILL_MAX_ROWS);
}

interface MessageLike {
  id: string;
  role?: string;
  text?: string;
  createdAt?: number;
  senderBotId?: string | null;
  replyToId?: string | null;
}

/** Client message id for a fill request; the server adopts it as the user message id (`msg_[a-zA-Z0-9_-]{6,32}`). */
export function newFillRequestId(): string {
  const rand = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "").slice(0, 16) : Math.random().toString(36).slice(2, 14);
  return `msg_fill${Date.now().toString(36)}${rand}`.slice(0, 36);
}

export interface FillRequest {
  /** id of the user message carrying this request */
  requestId: string;
  /** the bot that must answer, fixed when the request is sent (bot DM or the bot picked in a group) */
  botId: string;
  /** the template (doc.id) the request was made for; its reply / batch never applies to another template */
  docId: string;
}

/** A batch frozen at preview / confirm time, keyed by the request AND the template it belongs to. */
export interface FrozenFillBatch {
  requestId: string;
  docId: string;
  rows: Record<string, string>[];
}

/** The request only while its own template is shown; a request for another doc.id is never used (fail closed). */
export function fillRequestForDoc<T extends FillRequest>(request: T | null | undefined, docId: string): T | null {
  return request && request.docId && request.docId === docId ? request : null;
}

/** Frozen rows only for the same request on the same template; anything else → null. */
export function frozenFillRowsFor(
  frozen: FrozenFillBatch | null | undefined,
  request: FillRequest | null | undefined,
  docId: string,
): Record<string, string>[] | null {
  const scoped = fillRequestForDoc(request, docId);
  if (!frozen || !scoped || frozen.docId !== docId || frozen.requestId !== scoped.requestId) return null;
  return frozen.rows;
}

interface FillSnapshotLike {
  groups?: ReadonlyArray<{ id?: string; threadId?: string | null; memberBotIds?: readonly string[] }>;
  bots?: ReadonlyArray<{ id: string; name?: string; dmThreadId?: string | null }>;
}

/** Bots that may answer a fill request in `threadId`: the DM's bot, or the group's member bots. */
export function fillBotCandidates(snapshot: FillSnapshotLike | null | undefined, threadId: string): Array<{ id: string; name: string }> {
  const bots = snapshot?.bots ?? [];
  const dm = bots.find((b) => b.dmThreadId === threadId);
  if (dm) return [{ id: dm.id, name: dm.name || "Bot" }];
  const group = (snapshot?.groups ?? []).find((g) => g.threadId === threadId);
  if (!group) return [];
  return (group.memberBotIds ?? [])
    .map((id) => bots.find((b) => b.id === id))
    .filter((b): b is NonNullable<typeof b> => Boolean(b))
    .map((b) => ({ id: b.id, name: b.name || "Bot" }));
}

/** The bot a request will be bound to: the only candidate, or the user's pick among several; null = must pick. */
export function resolveFillBot(candidates: ReadonlyArray<{ id: string }>, picked: string | null | undefined): string | null {
  if (candidates.length === 1) return candidates[0]!.id;
  return picked && candidates.some((c) => c.id === picked) ? picked : null;
}

/**
 * The FIRST bot reply bound to this request (`replyToId === requestId`, from the target bot) that carries rows —
 * in a bot DM and in a group alike (the answering bot is fixed at send time).
 * Unbound replies, replies to other requests and replies from other bots are never used, so two fill requests in
 * one thread never cross and a later reply cannot displace the bound one.
 */
export function fillReplyFor(
  messages: readonly MessageLike[] | undefined,
  request: Pick<FillRequest, "requestId" | "botId"> | null,
  fields: readonly string[],
): { messageId: string; rows: Record<string, string>[] } | null {
  if (!request || !request.botId) return null; // no bound bot → nothing is accepted (fail closed)
  for (const m of messages ?? []) {
    if (m.role !== "bot" || m.replyToId !== request.requestId || typeof m.text !== "string") continue;
    if (m.senderBotId !== request.botId) continue;
    const rows = extractFillRows(m.text, fields);
    if (rows.length) return { messageId: m.id, rows };
  }
  return null;
}
