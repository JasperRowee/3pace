import type { AppBootstrapSnapshot, DocItem, ReviewDiffItem } from "@3pace/shared";
import { isDesignTarget } from "../tool-doc-ops.ts";
import { evaluateDocAccess, type VaultActor } from "../vault/doc-access.ts";

/** Fields a generic PATCH may assign on a board (plus `boardBase`, transport-only). */
export const BOARD_PATCH_FIELDS = new Set(["title", "category", "parentId", "boardNodes", "boardBase"]);
/** Never taken from a board create body: ownership, provenance and delete records are server-decided. */
export const BOARD_CREATE_SERVER_FIELDS = [
  "id",
  "ownerId",
  "ownerName",
  "ownerNodeId",
  "isRemoteShared",
  "sharedByName",
  "sharedByFriendId",
  "createdBy",
  "createdByBotId",
  "boardTombstones",
  "createdAt",
  "updatedAt",
] as const;

/**
 * Track 4 · board read ACL for every snapshot path: the boards the server-resolved caller may NOT read (null = the
 * caller may read every board — the local owner / a paired client — and nothing is filtered). Unpaired callers and
 * bot sessions are checked per board against the doc ACL incl. bot limits.
 */
export function unreadableBoardIds(snap: AppBootstrapSnapshot, actor: VaultActor): Set<string> | null {
  if (!actor.untrusted && !actor.botId) return null;
  const hidden = new Set<string>();
  for (const d of snap.docs ?? []) {
    if (d.kind === "board" && !evaluateDocAccess(snap, d, actor, "read").allowed) hidden.add(d.id);
  }
  return hidden.size ? hidden : null;
}

/** A hidden board keeps its listing metadata, never its body (canvas carriers, delete records, text). */
export function redactBoardDoc<T extends Partial<DocItem>>(doc: T): T {
  const { boardNodes: _n, boardTombstones: _t, ...rest } = doc;
  return { ...rest, content: "", boardNodes: [] } as unknown as T;
}

/** Drop hidden boards' bodies and every review (AI proposal text / ghost hunks) that targets them. */
export function redactBoardsInPayload<T extends { docs?: unknown; reviewDiffs?: unknown }>(payload: T, hidden: Set<string> | null): T {
  if (!hidden) return payload;
  const out: T = { ...payload };
  if (Array.isArray(payload.docs)) {
    (out as { docs: unknown }).docs = (payload.docs as DocItem[]).map((d) => (d && hidden.has(d.id) ? redactBoardDoc(d) : d));
  }
  if (Array.isArray(payload.reviewDiffs)) {
    (out as { reviewDiffs: unknown }).reviewDiffs = (payload.reviewDiffs as ReviewDiffItem[]).filter((r) => !(r && r.docId && hidden.has(r.docId)));
  }
  return out;
}

/**
 * Track 5 · design / image-layer read ACL for every generic snapshot path: the design targets the server-resolved
 * caller may NOT read (null = the caller reads everything — the local user on loopback or a paired client).
 * Unpaired callers and bot sessions are checked per doc against the doc ACL incl. bot limits.
 */
export function unreadableDesignIds(snap: AppBootstrapSnapshot, actor: VaultActor): Set<string> | null {
  if (!actor.untrusted && !actor.botId) return null;
  const hidden = new Set<string>();
  for (const d of snap.docs ?? []) {
    // Track 6 · slide decks share the same read ACL path (bodies + derived slides + reviews hidden)
    if ((isDesignTarget(d) || d.kind === "slide") && !evaluateDocAccess(snap, d, actor, "read").allowed) hidden.add(d.id);
  }
  return hidden.size ? hidden : null;
}

/** Hidden design bodies are dropped (listing metadata stays) together with every review that targets them. */
export function redactDesignsInPayload<T extends { docs?: unknown; reviewDiffs?: unknown }>(payload: T, hidden: Set<string> | null): T {
  if (!hidden) return payload;
  const out: T = { ...payload };
  if (Array.isArray(payload.docs)) {
    (out as { docs: unknown }).docs = (payload.docs as DocItem[]).map((d) => (d && hidden.has(d.id) ? (d.kind === "slide" ? { ...d, content: "", slides: [] } : { ...d, content: "" }) : d));
  }
  if (Array.isArray(payload.reviewDiffs)) {
    (out as { reviewDiffs: unknown }).reviewDiffs = (payload.reviewDiffs as ReviewDiffItem[]).filter((r) => !(r && r.docId && hidden.has(r.docId)));
  }
  return out;
}

/** Track 6 · slide decks the caller may not read (same rule as designs; null = nothing hidden). */
export function unreadableSlideIds(snap: AppBootstrapSnapshot, actor: VaultActor): Set<string> | null {
  if (!actor.untrusted && !actor.botId) return null;
  const hidden = new Set<string>();
  for (const d of snap.docs ?? []) if (d.kind === "slide" && !evaluateDocAccess(snap, d, actor, "read").allowed) hidden.add(d.id);
  return hidden.size ? hidden : null;
}
