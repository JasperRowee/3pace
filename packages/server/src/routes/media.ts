import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  applyHunkDecisions,
  applyMediaOps,
  checkMediaContentIntegrity,
  checkMediaV2Submission,
  newMediaId,
  parseAttachmentSrc as parseAttachmentSrcShared,
  parseMediaContent,
  serializeMediaProject,
  type DocItem,
  type MediaAsset,
  type MediaOp,
  type MediaProjectV2,
  type ReviewDiffItem,
} from "@3pace/shared";
import { saveUploadedAttachment } from "../attachments.ts";
import { resolveSafeBot } from "../crud-studio.ts";
import { MediaCheckpointUnavailableError, type ThreePaceStore } from "../db.ts";
import {
  audioExtForMime,
  computePeaks,
  generateStoryboardFrame,
  MediaDirectorError,
  mediaSynthesizeEngine,
  mediaTranscribeEngine,
  probeMediaFile,
  renderMediaTimeline,
  renderStoryboardToMp4,
  resolveFfmpegBinary,
  resolveFfprobeBinary,
  resolveMediaAssetPath,
  sniffMediaContainer,
  transcribeMediaFile,
  trustedAttachmentsDir,
  type StoryboardSceneInput,
} from "../runtime/media-director.ts";
import { attachmentReadPolicy, attachmentRefsIn, authorizeDocExport, recordAttachmentSource } from "../runtime/pdf-export-access.ts";
import type { RemoteAccessConfig } from "../runtime/remote-access.ts";
import { applyMediaDocOps, decideMediaReview, parseMediaApplyOpsArgs } from "../tool-doc-ops.ts";
import { evaluateDocAccess, requestDocApproval, resolveRequestActor, type VaultActor } from "../vault/doc-access.ts";
import { mediaManageDenial, mediaWriteDenial, requestMediaApproval } from "../vault/media-access.ts";
import { decideReviewHunk } from "../vault/review-hunks.ts";

/* ------------------------------------------------------------------ */
/* Track 8 · media editor routes                                       */
/* ------------------------------------------------------------------ */

export interface MediaRouteContext {
  method: string;
  pathname: string;
  url: URL;
  req: IncomingMessage;
  res: ServerResponse;
  store: ThreePaceStore;
  remoteAccess: RemoteAccessConfig;
  readBody: () => Promise<Record<string, unknown>>;
  /** Pushes a changed (shared) media doc to P2P peers */
  onDocUpdated?: (doc: DocItem) => void;
}

/**
 * Track 8 · who may read media project bodies through the generic doc routes. null = the desktop app itself
 * (loopback, no bot session): unchanged full view. Otherwise a predicate from the doc ACL of the request identity
 * (unpaired → nothing; bot → its own read policy; paired device / member → the doc's grants).
 */
export function mediaReadScope(store: ThreePaceStore, req: IncomingMessage, url: URL, remote: Parameters<typeof resolveRequestActor>[3]): ((doc: DocItem) => boolean) | null {
  const snap = store.getSnapshotReadOnly();
  const actor = resolveRequestActor(snap, req, url, remote);
  if (actor.origin === "loopback" && !actor.botId && !actor.untrusted) return null;
  return (doc) => doc.kind !== "media" || evaluateDocAccess(snap, doc, actor, "read").allowed;
}

/** Empties unreadable media bodies and drops their AI reviews (texts quote the project). */
export function redactMediaForCaller<T extends { docs?: DocItem[]; reviewDiffs?: ReviewDiffItem[] }>(payload: T, readable: ((doc: DocItem) => boolean) | null, aclDocs?: readonly DocItem[]): T {
  if (!readable) return payload;
  const hidden = new Set((aclDocs ?? payload.docs ?? []).filter((d) => d.kind === "media" && !readable(d)).map((d) => d.id));
  if (!hidden.size) return payload;
  return {
    ...payload,
    ...(payload.docs ? { docs: payload.docs.map((d) => (hidden.has(d.id) ? ({ ...d, content: "" } as DocItem) : d)) } : {}),
    ...(payload.reviewDiffs ? { reviewDiffs: payload.reviewDiffs.filter((r) => !r.docId || !hidden.has(r.docId)) } : {}),
  };
}

/** Generic GET / PATCH of one media doc: 401 for unpaired callers, an ActionCard (never a silent 403) when denied. */
export function mediaDocGate(
  store: ThreePaceStore,
  req: IncomingMessage,
  url: URL,
  remote: Parameters<typeof resolveRequestActor>[3],
  doc: DocItem,
  level: "read" | "write",
): { status: number; payload: unknown } | null {
  const snap = store.getSnapshotReadOnly();
  const actor = resolveRequestActor(snap, req, url, remote);
  if (actor.untrusted) return mediaFail(401, "PAIRING_REQUIRED", MEDIA_PAIRING_MESSAGE);
  const decision = evaluateDocAccess(snap, doc, actor, level);
  if (!decision.allowed) return { status: 200, payload: requestDocApproval(store, doc, actor, level, decision.reason) };
  return null;
}

/** share / transfer-owner of a media project: owner acting directly only (401 unpaired, ActionCard otherwise). */
export function mediaManageGate(
  store: ThreePaceStore,
  req: IncomingMessage,
  url: URL,
  remote: Parameters<typeof resolveRequestActor>[3],
  docId: string,
  what: string,
): { status: number; payload: unknown } | null {
  const snap = store.getSnapshotReadOnly();
  const doc = snap.docs.find((d) => d.id === docId);
  if (!doc || doc.kind !== "media") return null;
  const actor = resolveRequestActor(snap, req, url, remote);
  if (actor.untrusted) return mediaFail(401, "PAIRING_REQUIRED", MEDIA_PAIRING_MESSAGE);
  const denial = mediaManageDenial(snap, doc, actor, what);
  return denial ? { status: 200, payload: requestMediaApproval(store, doc, actor, denial) } : null;
}

/** DELETE: every media project it would remove (the doc itself, or a folder's descendants) needs the owner. */
export function mediaDeleteGate(
  store: ThreePaceStore,
  req: IncomingMessage,
  url: URL,
  remote: Parameters<typeof resolveRequestActor>[3],
  docId: string,
  deleteChildren: boolean,
): { status: number; payload: unknown } | null {
  const snap = store.getSnapshotReadOnly();
  const root = snap.docs.find((d) => d.id === docId);
  if (!root) return null;
  const affected = new Set([docId]);
  if (root.kind === "folder" && deleteChildren) {
    for (let grew = true; grew; ) {
      grew = false;
      for (const d of snap.docs) {
        if (d.parentId && affected.has(d.parentId) && !affected.has(d.id)) {
          affected.add(d.id);
          grew = true;
        }
      }
    }
  }
  const media = snap.docs.filter((d) => d.kind === "media" && affected.has(d.id));
  if (!media.length) return null;
  const actor = resolveRequestActor(snap, req, url, remote);
  if (actor.untrusted) return mediaFail(401, "PAIRING_REQUIRED", MEDIA_PAIRING_MESSAGE);
  for (const doc of media) {
    const denial = mediaManageDenial(snap, doc, actor, "删除");
    if (denial) return { status: 200, payload: requestMediaApproval(store, doc, actor, denial) };
  }
  return null;
}

/** Fields the generic PATCH may change on a media project; identity fields are dropped and re-stamped. */
const MEDIA_PATCH_FIELDS = new Set(["content", "title", "baseFingerprint", "category", "parentId", "pinned"]);
const MEDIA_PATCH_IDENTITY_FIELDS = new Set(["actorUserId", "botId", "threadId"]);

/**
 * Generic PATCH of a media project: trusted identity, write access + project policy, only whitelisted fields
 * (never grants / owner / visibility / kind / project), content only as a strictly valid v2 project, and never
 * the formal timeline from a bot (AI edits go through `media_apply_ops` proposals).
 */
export function mediaPatchGate(
  store: ThreePaceStore,
  req: IncomingMessage,
  url: URL,
  remote: Parameters<typeof resolveRequestActor>[3],
  doc: DocItem,
  body: Record<string, unknown>,
): { status: number; payload: unknown } | null {
  const snap = store.getSnapshotReadOnly();
  const actor = resolveRequestActor(snap, req, url, remote);
  if (actor.untrusted) return mediaFail(401, "PAIRING_REQUIRED", MEDIA_PAIRING_MESSAGE);
  const denial = mediaWriteDenial(snap, doc, actor);
  if (denial) return { status: 200, payload: requestMediaApproval(store, doc, actor, denial) };
  const forbidden = Object.keys(body).filter((k) => !MEDIA_PATCH_FIELDS.has(k) && !MEDIA_PATCH_IDENTITY_FIELDS.has(k));
  if (forbidden.length) {
    return mediaFail(400, "MEDIA_PATCH_FIELD_FORBIDDEN", `媒体工程不允许通过通用接口修改这些字段：${forbidden.join(", ")}`, { fields: forbidden });
  }
  if ("title" in body && (typeof body.title !== "string" || !body.title.trim())) return mediaFail(400, "BAD_REQUEST", "title 必须是非空字符串");
  if ("pinned" in body && typeof body.pinned !== "boolean") return mediaFail(400, "BAD_REQUEST", "pinned 必须是布尔值");
  if ("content" in body) {
    if (actor.botId) {
      return mediaFail(400, "MEDIA_PROPOSAL_REQUIRED", "Bot 不能直接改写媒体工程的正式时间轴，请用 media_apply_ops 提交待审提案");
    }
    const content = body.content;
    if (typeof content !== "string") {
      return mediaFail(400, "MEDIA_CONTENT_INVALID", "媒体工程内容必须是 v2 工程 JSON（version: 2 + timeline）");
    }
    // lexical scan (depth, numbers, duplicate keys) BEFORE the one JSON.parse, then v2 shape + structure + contract
    const check = checkMediaV2Submission(content);
    if (!check.ok) return mediaFail(400, "MEDIA_CONTENT_INVALID", `媒体工程内容无效：${check.reason}`, { integrity: check.code });
  }
  return null;
}

const MEDIA_DOC_ROUTE_RE = /^\/api\/docs\/([^/]+)\/media\/(assets|transcribe|render|ai-ops|tts|assets\/([^/]+)\/peaks)$/;
export const MEDIA_PAIRING_MESSAGE = "需要手机配对令牌才能访问媒体工程";

export function mediaFail(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return { status, payload: { ok: false, code, message, error: message, ...extra } };
}

function mediaErrorResult(err: unknown) {
  if (err instanceof MediaDirectorError) return mediaFail(err.statusCode, err.code ?? "MEDIA_ERROR", err.message);
  if (err instanceof MediaCheckpointUnavailableError) return mediaFail(err.statusCode, err.code, err.message);
  const msg = err instanceof Error ? err.message : String(err);
  return mediaFail(500, "MEDIA_ERROR", msg);
}

function mediaActorRef(store: ThreePaceStore, actor: VaultActor): { kind: "bot" | "person"; id: string | null; name: string | null } {
  const snap = store.getSnapshotReadOnly();
  if (actor.botId) return { kind: "bot", id: actor.botId, name: snap.bots.find((b) => b.id === actor.botId)?.name ?? null };
  return { kind: "person", id: actor.isLocal ? snap.me?.id ?? "u_me" : actor.id, name: actor.isLocal ? snap.me?.name ?? null : null };
}

/** Attachment read right of this actor for a resolved stored file (`<attId>-<name>` inside attachments/). */
function mediaAssetReadable(store: ThreePaceStore, actor: VaultActor, doc: DocItem | null, realFile: string): boolean {
  const stored = path.basename(realFile);
  const dash = stored.indexOf("-");
  if (dash <= 0) return actor.origin === "loopback" && !actor.botId; // unprovenanced legacy file: desktop app only
  return attachmentReadPolicy(store.getSnapshotReadOnly(), { actor, doc, dataDir: store.dataDir })(stored.slice(0, dash), stored.slice(dash + 1));
}

/**
 * Applies trusted (editor / server) ops to the media project in one store transaction. Write access + project policy
 * are re-checked on the draft (same synchronous turn as the write). The original body of a v1 storyboard is
 * checkpointed (`media_migrate_v2`) by the store's common write boundary.
 */
function commitMediaOps(
  store: ThreePaceStore,
  docId: string,
  actor: VaultActor,
  ops: MediaOp[],
  reason: string,
): { ok: true; project: MediaProjectV2; doc: DocItem } | { ok: false; status: number; payload: Record<string, unknown> } {
  const before = store.getSnapshotReadOnly().docs.find((d) => d.id === docId);
  if (!before) return { ok: false, ...mediaFail(404, "DOC_NOT_FOUND", `Doc not found: ${docId}`) };
  const ref = mediaActorRef(store, actor);
  const out = store.mutate(reason, (snap, helpers) => {
    const target = snap.docs.find((d) => d.id === docId);
    if (!target) return { ok: false as const, ...mediaFail(404, "DOC_NOT_FOUND", `Doc not found: ${docId}`) };
    const denied = mediaWriteDenial(snap, target, actor);
    if (denied) return { ok: false as const, denied };
    const current = parseMediaContent(target.content, target.title).project;
    const applied = applyMediaOps(current, ops, { trusted: true });
    if (!applied.ok) return { ok: false as const, ...mediaFail(400, applied.code, applied.reason) };
    target.content = serializeMediaProject(applied.project);
    target.updatedAt = Date.now();
    helpers.allocateVersionId(docId, { actorKind: ref.kind, actorId: ref.id, label: null });
    return { ok: true as const, project: applied.project, doc: structuredClone(target) as DocItem };
  });
  if (!out.ok && "denied" in out && out.denied) {
    return { ok: false, status: 200, payload: requestMediaApproval(store, before, actor, out.denied) as unknown as Record<string, unknown> };
  }
  return out;
}

/** Track placement for an imported asset: first unlocked track of the kind, appended after its last clip. */
function placeAssetOps(p: MediaProjectV2, asset: MediaAsset, opts: { startMs?: number; trackName?: string } = {}): MediaOp[] {
  const kind = asset.hasVideo || asset.kind === "image" || asset.kind === "render" ? "video" : "audio";
  const ops: MediaOp[] = [];
  const durationMs = asset.kind === "image" ? 4000 : asset.durationMs;
  const fits = (trackId: string, start: number) =>
    p.timeline.clips.filter((c) => c.trackId === trackId).every((c) => c.startMs + (c.outMs - c.inMs) <= start || start + durationMs <= c.startMs);
  const candidates = p.timeline.tracks.filter((t) => t.kind === kind && !t.locked && (!opts.trackName || t.name === opts.trackName));
  let trackId: string | null = null;
  let startMs = 0;
  if (opts.startMs !== undefined) {
    startMs = Math.max(0, Math.round(opts.startMs));
    trackId = candidates.find((t) => fits(t.id, startMs))?.id ?? null;
  } else if (candidates[0]) {
    trackId = candidates[0].id;
    startMs = p.timeline.clips.filter((c) => c.trackId === trackId).reduce((end, c) => Math.max(end, c.startMs + (c.outMs - c.inMs)), 0);
  }
  if (!trackId) {
    trackId = newMediaId("trk");
    ops.push({ op: "add_track", track: { id: trackId, kind, name: opts.trackName ?? (kind === "video" ? "视频" : "音频") } });
  }
  ops.push({ op: "insert_clip", clip: { id: newMediaId("clp"), trackId, assetId: asset.id, startMs } });
  return ops;
}

/**
 * Where a dub lands, most explicit first: the selected clip (`clipId`, its own span — a scene can have several
 * clips), else an explicit time range (`startMs` / `endMs`), else the selected scene's first clip on the timeline
 * (else the scene's storyboard position), else the playhead start; the range end bounds the dub's length.
 */
function dubRange(p: MediaProjectV2, sel: { clipId?: string; sceneId?: string; startMs?: number; endMs?: number }): { startMs: number; endMs?: number } {
  const picked = sel.clipId ? p.timeline.clips.find((c) => c.id === sel.clipId) : undefined;
  if (picked) return { startMs: picked.startMs, endMs: picked.startMs + (picked.outMs - picked.inMs) };
  if (sel.startMs !== undefined && sel.endMs !== undefined && sel.endMs > sel.startMs) return { startMs: sel.startMs, endMs: sel.endMs };
  if (sel.sceneId) {
    const clip = p.timeline.clips.filter((c) => c.sceneId === sel.sceneId).sort((a, b) => a.startMs - b.startMs)[0];
    if (clip) return { startMs: clip.startMs, endMs: clip.startMs + (clip.outMs - clip.inMs) };
    let cursor = 0;
    for (const scene of p.scenes) {
      const dur = Math.max(500, Math.round((typeof scene.durationSec === "number" && Number.isFinite(scene.durationSec) ? scene.durationSec : 4) * 1000));
      if (scene.id === sel.sceneId) return { startMs: cursor, endMs: cursor + dur };
      cursor += dur;
    }
  }
  const startMs = sel.startMs ?? 0;
  return sel.endMs !== undefined && sel.endMs > startMs ? { startMs, endMs: sel.endMs } : { startMs };
}

function assetKindFor(file: string, probe: { hasVideo: boolean }): MediaAsset["kind"] {
  if (/\.(png|jpe?g|webp|gif)$/i.test(file)) return "image";
  return probe.hasVideo ? "video" : "audio";
}

/**
 * Legacy director requests are bound to their source media doc: the media write gate (`mediaWriteDenial`: doc ACL +
 * project content policy) for frame generation, the doc's export
 * policy for renders. Without a doc only the local owner (root of trust) may sketch / render scratch output; bots
 * and paired devices must name the doc.
 */
function bindDirectorDoc(
  store: ThreePaceStore,
  actor: VaultActor,
  rawDocId: unknown,
  level: "write" | "export",
): { ok: true; doc: DocItem | null } | { ok: false; result: { status: number; payload: unknown } } {
  const docId = typeof rawDocId === "string" ? rawDocId.trim() : "";
  if (!docId) {
    // only the desktop app itself (loopback, no bot session) may sketch without a project; paired devices share
    // `isLocal` but must name a media doc so the doc-level ACL / export policy applies
    if (actor.origin === "loopback" && !actor.botId) return { ok: true, doc: null };
    return { ok: false, result: mediaFail(400, "DOC_REQUIRED", "导演请求需要指明所属的媒体工程（docId）") };
  }
  const snap = store.getSnapshotReadOnly();
  const doc = snap.docs.find((d) => d.id === docId) as DocItem | undefined;
  if (!doc) return { ok: false, result: mediaFail(404, "DOC_NOT_FOUND", `Doc not found: ${docId}`) };
  if (doc.kind !== "media") return { ok: false, result: mediaFail(400, "NOT_MEDIA_DOC", `不是媒体工程（当前为 ${doc.kind}）`) };
  if (level === "export") {
    const auth = authorizeDocExport(store, doc, actor);
    if (!auth.ok) return { ok: false, result: { status: auth.status, payload: auth.body } };
    return { ok: true, doc };
  }
  // the same write gate as every other media write (doc ACL + project content policy → ActionCard)
  const denial = mediaWriteDenial(snap, doc, actor);
  if (denial) return { ok: false, result: { status: 200, payload: requestMediaApproval(store, doc, actor, denial) } };
  return { ok: true, doc };
}

/**
 * Rejecting ONE hunk of an AI media review reverse-applies just that entity line. Before it is saved the whole
 * resulting project is validated strictly (no dangling track / asset references hidden by the lenient loader);
 * an invalid result is refused with DIFF_STALE and nothing — project or review — changes. The check and the write
 * run in the same synchronous turn. Everything else (other doc kinds, accept, untrusted / unauthorized callers)
 * falls through to the vault route unchanged.
 */
async function guardMediaHunkRevert(ctx: MediaRouteContext, reviewId: string, hunkId: string): Promise<{ status: number; payload: unknown } | null> {
  const { store } = ctx;
  const pre = store.getSnapshotReadOnly();
  const preReview = pre.reviewDiffs.find((r) => r.id === reviewId);
  const preDoc = preReview?.docId ? pre.docs.find((d) => d.id === preReview.docId) : undefined;
  if (!preReview || !preDoc || preDoc.kind !== "media" || preReview.fileOps?.length) return null;
  const actor = resolveRequestActor(pre, ctx.req, ctx.url, ctx.remoteAccess);
  if (actor.untrusted || !evaluateDocAccess(pre, preDoc, actor, "write").allowed) return null;
  const body = await ctx.readBody();
  if (body.decision !== "reject") return null;
  // ---- synchronous from here on ----
  const snap = store.getSnapshotReadOnly();
  const review = snap.reviewDiffs.find((r) => r.id === reviewId);
  const hunk = review?.hunks?.find((h) => h.id === hunkId);
  if (!review?.hunks || !hunk || hunk.status !== "pending" || hunk.anchor.kind !== "text" || review.status === "accepted" || review.status === "reverted") return null;
  const rejected = review.hunks.filter((h) => h.status === "rejected").map((h) => h.id);
  const next = applyHunkDecisions(review.afterText, review.hunks, [...rejected, hunkId]);
  const check = checkMediaContentIntegrity(next);
  if (!check.ok) {
    const message = `单独撤回这一处会让工程出现失效引用（${check.reason}）。请先撤回依赖它的改动（如该轨道上的字幕或片段），再撤回这一处。`;
    return mediaFail(409, "DIFF_STALE", message, { integrity: check.code, hunkId, headVersionId: store.vault?.getHead(preDoc.id)?.versionId ?? null });
  }
  const out = decideReviewHunk(store, reviewId, hunkId, "reject");
  if (!out.ok) return { status: out.status, payload: { ...out, error: out.message } };
  const doc = store.getSnapshotReadOnly().docs.find((d) => d.id === preDoc.id);
  if (doc) ctx.onDocUpdated?.(structuredClone(doc) as DocItem);
  return { status: 200, payload: out };
}

/**
 * Track 8 · decide an AI media PROPOSAL (per hunk, or the whole review via /resolve). Identity from the request
 * context only; write access to the media doc (denial → ActionCard, never a silent 403); the landing itself is one
 * synchronous store transaction (stale-checked + validated), rejecting writes nothing.
 */
async function decideMediaProposalRoute(ctx: MediaRouteContext, reviewId: string, hunkId: string | null): Promise<{ status: number; payload: unknown }> {
  const { store } = ctx;
  const pre = store.getSnapshotReadOnly();
  const actor = resolveRequestActor(pre, ctx.req, ctx.url, ctx.remoteAccess);
  if (actor.untrusted) return mediaFail(401, "PAIRING_REQUIRED", MEDIA_PAIRING_MESSAGE);
  const review = pre.reviewDiffs.find((r) => r.id === reviewId)!;
  const doc = review.docId ? pre.docs.find((d) => d.id === review.docId) : undefined;
  if (!doc || doc.kind !== "media") return mediaFail(404, "DOC_NOT_FOUND", "媒体工程不存在");
  const denial = mediaWriteDenial(pre, doc, actor);
  if (denial) return { status: 200, payload: requestMediaApproval(store, doc, actor, denial) };
  const body = await ctx.readBody();
  const decision: "accept" | "reject" | null = hunkId
    ? body.decision === "accept" || body.decision === "reject"
      ? body.decision
      : null
    : body.action === "revert" || body.decision === "reverted" || body.status === "reverted"
      ? "reject"
      : "accept";
  if (!decision) return mediaFail(400, "BAD_REQUEST", "decision must be 'accept' or 'reject'");
  const out = store.mutate(decision === "accept" ? "media_proposal_accept" : "media_proposal_reject", (s, helpers) => {
    // re-checked on the draft, in the same synchronous turn that lands the hunks: a policy / ACL change after the
    // route's pre-check (e.g. across the body read) means zero writes
    const target = s.docs.find((d) => d.id === doc.id);
    const denied = target && decision === "accept" ? mediaWriteDenial(s, target, actor) : null;
    if (denied) return { ok: false as const, denied };
    return decideMediaReview(s, helpers, { reviewId, hunkIds: hunkId ? [hunkId] : null, decision, actorId: actor.botId ?? actor.id, actorKind: actor.botId ? "bot" : "person" });
  });
  if (!out.ok && "denied" in out) return { status: 200, payload: requestMediaApproval(store, doc, actor, out.denied) };
  if (!out.ok) {
    return mediaFail(out.status, out.code, out.message, { ...(out.hunkId ? { hunkId: out.hunkId } : {}), headVersionId: store.vault?.getHead(doc.id)?.versionId ?? null });
  }
  if (out.changed) ctx.onDocUpdated?.(structuredClone(out.doc) as DocItem);
  return { status: 200, payload: { ok: true, review: out.review } };
}

/**
 * `/api/docs/:docId/media/*` plus the gates of the legacy `/api/media/{generate-frame,render-video}` routes.
 * Identity only from the request context; doc ACL on every route (denials → ActionCard, never a silent 403);
 * attachment bytes only through canonical resolution + the actor's attachment read policy.
 */
export async function handleMediaEditorRoute(ctx: MediaRouteContext): Promise<{ status: number; payload: unknown } | null> {
  const { method, pathname, store, req, url } = ctx;
  const actorOf = () => resolveRequestActor(store.getSnapshotReadOnly(), req, url, ctx.remoteAccess);

  const hunkRoute = method === "POST" ? /^\/api\/reviews\/([^/]+)\/hunks\/([^/]+)$/.exec(pathname) : null;
  const resolveRoute = method === "POST" ? /^\/api\/reviews\/([^/]+)\/resolve$/.exec(pathname) : null;
  const proposalId = decodeURIComponent((hunkRoute ?? resolveRoute)?.[1] ?? "");
  if (proposalId && store.getSnapshotReadOnly().reviewDiffs.find((r) => r.id === proposalId)?.mediaProposal) {
    return decideMediaProposalRoute(ctx, proposalId, hunkRoute ? decodeURIComponent(hunkRoute[2]!) : null);
  }
  if (hunkRoute) return guardMediaHunkRevert(ctx, decodeURIComponent(hunkRoute[1]!), decodeURIComponent(hunkRoute[2]!));

  if (method === "POST" && pathname === "/api/media/generate-frame") {
    const actor = actorOf();
    if (actor.untrusted) return mediaFail(401, "PAIRING_REQUIRED", MEDIA_PAIRING_MESSAGE);
    const body = await ctx.readBody();
    // a frame is generated FOR a storyboard: the caller must be able to write that media doc
    const bound = bindDirectorDoc(store, actor, body.docId, "write");
    if (!bound.ok) return bound.result;
    try {
      const frame = await generateStoryboardFrame({
        prompt: typeof body.prompt === "string" ? body.prompt : "",
        style: typeof body.style === "string" ? body.style : undefined,
        aspect: typeof body.aspect === "string" ? body.aspect : undefined,
        characterName: typeof body.characterName === "string" ? body.characterName : undefined,
        useLiveProvider: body.useLiveProvider === true,
      });
      return { status: 200, payload: frame };
    } catch (err) {
      return mediaErrorResult(err);
    }
  }
  if (method === "POST" && pathname === "/api/media/render-video") {
    const actor = actorOf();
    if (actor.untrusted) return mediaFail(401, "PAIRING_REQUIRED", MEDIA_PAIRING_MESSAGE);
    const body = await ctx.readBody();
    // the product is an export of the source doc: its export policy, and its provenance on the artifact
    const bound = bindDirectorDoc(store, actor, body.docId, "export");
    if (!bound.ok) return bound.result;
    const doc = bound.doc;
    const rawScenes = Array.isArray(body.scenes) ? (body.scenes as StoryboardSceneInput[]) : [];
    const docProject = doc ? parseMediaContent(doc.content, doc.title).project : null;
    const docRefs = doc ? attachmentRefsIn(doc.content) : null;
    const allowed = new Map<string, string>();
    const scenes: StoryboardSceneInput[] = [];
    for (const raw of rawScenes) {
      if (!raw || typeof raw !== "object") continue;
      // animation only ever comes from the bound doc (reviewed data), never from the request
      const { animation: _ignored, ...scene } = raw as StoryboardSceneInput & { animation?: unknown };
      const fromDoc = docProject && typeof scene.id === "string" ? docProject.scenes.find((x) => x.id === scene.id) : undefined;
      scenes.push(fromDoc?.animation ? { ...scene, animation: fromDoc.animation } : scene);
      const u = typeof scene.imageUrl === "string" ? scene.imageUrl.trim() : "";
      if (!u.startsWith("/api/attachments/")) continue;
      const file = resolveMediaAssetPath(store.dataDir, u);
      if (!file) continue; // unresolvable: the scene falls back to a colour card
      if (docRefs && !docRefs.has(path.basename(file))) {
        return mediaFail(403, "ATTACHMENT_NOT_IN_DOC", `分镜图片不属于《${doc!.title}》：${path.basename(file)}`);
      }
      if (!mediaAssetReadable(store, actor, doc, file)) {
        return mediaFail(403, "ATTACHMENT_FORBIDDEN", `无权读取分镜图片附件：${path.basename(file)}`);
      }
      allowed.set(u, file);
    }
    try {
      const rendered = await renderStoryboardToMp4(store.dataDir, {
        title: typeof body.title === "string" ? body.title : doc?.title,
        width: typeof body.width === "number" ? body.width : undefined,
        height: typeof body.height === "number" ? body.height : undefined,
        fps: typeof body.fps === "number" ? body.fps : undefined,
        scenes,
        resolveAttachment: (u) => allowed.get(u) ?? null,
        docId: doc?.id ?? null,
      });
      return { status: 200, payload: rendered };
    } catch (err) {
      return mediaErrorResult(err);
    }
  }

  const m = MEDIA_DOC_ROUTE_RE.exec(pathname);
  if (!m) return null;
  const docId = decodeURIComponent(m[1]!);
  const sub = m[3] ? "peaks" : m[2]!;
  const expected = sub === "peaks" ? "GET" : "POST";
  if (method !== expected) return null;
  const actor = actorOf();
  if (actor.untrusted) return mediaFail(401, "PAIRING_REQUIRED", MEDIA_PAIRING_MESSAGE);
  const snap = store.getSnapshotReadOnly();
  const doc = snap.docs.find((d) => d.id === docId) as DocItem | undefined;
  if (!doc) return mediaFail(404, "DOC_NOT_FOUND", `Doc not found: ${docId}`);
  if (doc.kind !== "media") return mediaFail(400, "NOT_MEDIA_DOC", `不是媒体工程（当前为 ${doc.kind}）`);
  if (sub === "peaks") {
    const decision = evaluateDocAccess(snap, doc, actor, "read");
    if (!decision.allowed) return { status: 200, payload: requestDocApproval(store, doc, actor, "read", decision.reason) };
  } else if (sub !== "render") {
    // every write route (import / transcribe / AI proposal / dubbing): doc ACL + project content policy, BEFORE any
    // probe, decode, synthesis or attachment write
    const denial = mediaWriteDenial(snap, doc, actor);
    if (denial) return { status: 200, payload: requestMediaApproval(store, doc, actor, denial) };
  }
  const attDir = trustedAttachmentsDir(store.dataDir);
  if (!attDir) return mediaFail(500, "ATTACHMENTS_DIR_UNTRUSTED", "附件目录不可信（不是数据目录下的真实目录）");
  const project = () => parseMediaContent(store.getSnapshotReadOnly().docs.find((d) => d.id === docId)!.content, doc.title).project;
  const pushed = () => {
    const cur = store.getSnapshotReadOnly().docs.find((d) => d.id === docId);
    if (cur) ctx.onDocUpdated?.(structuredClone(cur) as DocItem);
  };
  /** asset → readable real file, or a structured failure */
  const assetFile = (assetId: unknown) => {
    const asset = typeof assetId === "string" ? project().timeline.assets.find((a) => a.id === assetId) : undefined;
    if (!asset) return { ok: false as const, ...mediaFail(404, "ASSET_NOT_FOUND", `素材不存在：${String(assetId)}`) };
    const file = resolveMediaAssetPath(store.dataDir, asset.src);
    if (!file) return { ok: false as const, ...mediaFail(404, "ASSET_NOT_FOUND", `素材文件不存在或越界：${asset.name}`) };
    if (!mediaAssetReadable(store, actor, doc, file)) return { ok: false as const, ...mediaFail(403, "ATTACHMENT_FORBIDDEN", `无权读取素材：${asset.name}`) };
    return { ok: true as const, asset, file };
  };

  try {
    if (sub === "assets") {
      const body = await ctx.readBody();
      const src = typeof body.src === "string" ? body.src.trim() : "";
      if (!parseAttachmentSrcShared(src)) return mediaFail(400, "BAD_SRC", "素材只能引用本机附件（/api/attachments/...）");
      const file = resolveMediaAssetPath(store.dataDir, src);
      if (!file) return mediaFail(404, "ASSET_NOT_FOUND", "附件不存在或越界");
      if (!mediaAssetReadable(store, actor, doc, file)) return mediaFail(403, "ATTACHMENT_FORBIDDEN", `无权读取附件：${path.basename(file)}`);
      // extension AND container magic: a playlist / concat list / anything else renamed to .mp4 never reaches ffprobe
      if (!sniffMediaContainer(file) || sniffMediaContainer(file)!.family === "text") {
        return mediaFail(400, "UNSUPPORTED_MEDIA", `不支持的素材：${path.basename(file).replace(/^att_[A-Za-z0-9]+-/, "")}（扩展名与文件内容不符或不是音视频/图片文件）`);
      }
      const ffprobe = resolveFfprobeBinary();
      let probe: { durationMs: number; hasAudio: boolean; hasVideo: boolean; width?: number; height?: number };
      if (/\.(png|jpe?g|webp|gif)$/i.test(file)) {
        probe = { durationMs: 4000, hasAudio: false, hasVideo: true };
      } else if (ffprobe) {
        probe = await probeMediaFile(ffprobe, file, { inputRoots: [attDir] });
      } else {
        // graceful fallback: the editor measured the file with <video>/<audio> metadata
        const hint = Number(body.durationMs);
        if (!Number.isFinite(hint) || hint <= 0) return mediaFail(503, "FFMPEG_MISSING", "本机未检测到 ffprobe，且未提供素材时长；请安装 FFmpeg（brew install ffmpeg）");
        probe = { durationMs: Math.round(Math.min(hint, 24 * 3_600_000)), hasAudio: body.hasAudio !== false, hasVideo: body.hasVideo === true };
      }
      if (probe.durationMs <= 0) return mediaFail(400, "UNSUPPORTED_MEDIA", "无法识别素材时长（不是有效的音视频文件）");
      const asset: MediaAsset = {
        id: newMediaId("ast"),
        kind: assetKindFor(file, probe),
        src,
        name: (typeof body.name === "string" && body.name.trim() ? body.name.trim() : path.basename(file).replace(/^att_[A-Za-z0-9]+-/, "")).slice(0, 200),
        durationMs: probe.durationMs,
        hasAudio: probe.hasAudio,
        hasVideo: probe.hasVideo,
        ...(probe.width ? { width: probe.width } : {}),
        ...(probe.height ? { height: probe.height } : {}),
      };
      const ops: MediaOp[] = [{ op: "add_asset", asset }];
      if (body.place !== false) ops.push(...placeAssetOps(project(), asset));
      const out = commitMediaOps(store, docId, actor, ops, "media_add_asset");
      if (!out.ok) return out;
      pushed();
      return { status: 200, payload: { ok: true, assetId: asset.id, asset, project: out.project, headVersionId: store.vault?.getHead(docId)?.versionId ?? null } };
    }

    if (sub === "peaks") {
      const r = assetFile(m[3] ? decodeURIComponent(m[3]) : "");
      if (!r.ok) return r;
      const ffmpeg = resolveFfmpegBinary();
      if (!ffmpeg) return mediaFail(503, "FFMPEG_MISSING", "本机未检测到 FFmpeg，无法生成波形（brew install ffmpeg）");
      const pps = Math.max(10, Math.min(200, Math.round(Number(url.searchParams.get("pps")) || 100)));
      const peaks = await computePeaks(ffmpeg, r.file, { peaksPerSecond: pps, inputRoots: [attDir], cacheDataDir: store.dataDir, durationHintMs: r.asset.durationMs });
      return { status: 200, payload: { ok: true, assetId: r.asset.id, ...peaks } };
    }

    if (sub === "transcribe") {
      const body = await ctx.readBody();
      const r = assetFile(body.assetId);
      if (!r.ok) return r;
      if (!r.asset.hasAudio) return mediaFail(400, "NO_AUDIO", "该素材没有音轨");
      const language = typeof body.language === "string" && /^[A-Za-z-]{2,12}$/.test(body.language) ? body.language : undefined;
      const tr = await transcribeMediaFile(r.file, {
        ffmpegPath: resolveFfmpegBinary(),
        inputRoots: [attDir],
        durationMs: r.asset.durationMs,
        ...(language ? { language } : {}),
        engine: mediaTranscribeEngine(),
      });
      const out = commitMediaOps(
        store,
        docId,
        actor,
        [{ op: "set_transcript", transcript: { assetId: r.asset.id, lang: language ?? "auto", engine: tr.engine.slice(0, 60), precision: tr.precision, words: tr.words } }],
        "media_transcribe",
      );
      if (!out.ok) return out;
      pushed();
      return { status: 200, payload: { ok: true, engine: tr.engine, precision: tr.precision, wordCount: tr.words.length, project: out.project } };
    }

    if (sub === "render") {
      const auth = authorizeDocExport(store, doc, actor);
      if (!auth.ok) return { status: auth.status, payload: auth.body };
      const body = await ctx.readBody();
      const format = body.format === "mov" ? "mov" : "mp4";
      const p = project();
      const used = new Set(p.timeline.clips.map((c) => c.assetId));
      const files = new Map<string, string>();
      for (const id of used) {
        const r = assetFile(id);
        if (!r.ok) return r;
        files.set(id, r.file);
      }
      const rendered = await renderMediaTimeline(store.dataDir, p, {
        ffmpegPath: resolveFfmpegBinary(),
        resolveAsset: (a) => {
          const file = files.get(a.id);
          return file ? { path: file, kind: a.kind, hasAudio: a.hasAudio, hasVideo: a.hasVideo } : null;
        },
        title: doc.title,
        format,
        ...(typeof body.subtitlesTrackId === "string" ? { subtitlesTrackId: body.subtitlesTrackId } : {}),
        docId,
      });
      return { status: 200, payload: rendered };
    }

    if (sub === "ai-ops") {
      const body = await ctx.readBody();
      const parsed = parseMediaApplyOpsArgs({ ...body, docId });
      if (!parsed.ok) return mediaFail(400, parsed.code, parsed.reason);
      // which assistant the review is attributed to: the signed bot itself, or (local user) an existing bot
      const botId = actor.botId ?? (typeof body.botId === "string" ? body.botId : null);
      const bot = resolveSafeBot(store.getSnapshotReadOnly(), botId);
      const peaks = new Map<string, { peaksPerSecond: number; values: number[] }>();
      const silenceMacros = (parsed.value.macros ?? []).filter((x) => x.macro === "auto_cut_silences");
      if (silenceMacros.length) {
        const ffmpeg = resolveFfmpegBinary();
        const p = project();
        const ids = new Set<string>();
        for (const mac of silenceMacros) {
          const id = (mac as { assetId?: string }).assetId;
          if (id) ids.add(id);
          else for (const a of p.timeline.assets) if (a.hasAudio) ids.add(a.id);
        }
        for (const id of ids) {
          const r = assetFile(id);
          if (!r.ok) return r;
          if (!ffmpeg) return mediaFail(503, "FFMPEG_MISSING", "本机未检测到 FFmpeg，无法分析停顿（brew install ffmpeg）");
          peaks.set(id, await computePeaks(ffmpeg, r.file, { peaksPerSecond: 100, inputRoots: [attDir], cacheDataDir: store.dataDir, durationHintMs: r.asset.durationMs }));
        }
      }
      const applied = store.mutate("media_ai_ops", (s, helpers) => {
        const target = s.docs.find((d) => d.id === docId);
        if (!target) return { ok: false as const, code: "DOC_NOT_FOUND", reason: `Doc not found: ${docId}` };
        const denied = mediaWriteDenial(s, target, actor);
        if (denied) return { ok: false as const, code: "FORBIDDEN_NEEDS_APPROVAL", reason: denied.reason, denied };
        const head = store.vault?.getHead(docId)?.versionId ?? null;
        return applyMediaDocOps(s, target, bot, bot.dmThreadId, parsed.value, helpers, { currentHeadVersionId: head }, { peaksFor: (a) => peaks.get(a.id) ?? null });
      });
      if (!applied.ok && "denied" in applied && applied.denied) return { status: 200, payload: requestMediaApproval(store, doc, actor, applied.denied) };
      if (!applied.ok) {
        const status = applied.code === "DIFF_STALE" ? 409 : applied.code === "DOC_NOT_FOUND" ? 404 : 400;
        return mediaFail(status, applied.code, applied.reason, "project" in applied && applied.project ? { headVersionId: applied.headVersionId ?? null, project: applied.project } : {});
      }
      pushed();
      return { status: 200, payload: { ok: true, reviewDiff: applied.review, project: applied.project, headVersionId: store.vault?.getHead(docId)?.versionId ?? null } };
    }

    if (sub === "tts") {
      // AI dubbing is a PROPOSAL (media_apply_ops core): the synthesized asset + its clip, aligned to the selected
      // scene / time range, wait as a pending review; the formal timeline (preview / export) changes only on accept
      const body = await ctx.readBody();
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text || text.length > 2000) return mediaFail(400, "BAD_TEXT", "配音文本需为 1–2000 字");
      const sceneId = typeof body.sceneId === "string" && body.sceneId.trim() ? body.sceneId.trim().slice(0, 200) : undefined;
      const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : undefined);
      const reqStart = num(body.startMs);
      const reqEnd = num(body.endMs);
      if (sceneId && !project().scenes.some((x) => x.id === sceneId) && !project().timeline.clips.some((c) => c.sceneId === sceneId)) {
        return mediaFail(400, "SCENE_NOT_FOUND", `分镜不存在：${sceneId}`);
      }
      const clipId = typeof body.clipId === "string" && body.clipId.trim() ? body.clipId.trim().slice(0, 80) : undefined;
      if (clipId) {
        const picked = project().timeline.clips.find((c) => c.id === clipId);
        if (!picked) return mediaFail(400, "CLIP_NOT_FOUND", `片段不存在：${clipId}`);
        if (sceneId && picked.sceneId !== sceneId) return mediaFail(400, "CLIP_SCENE_MISMATCH", `片段 ${clipId} 不属于分镜 ${sceneId}`);
      }
      const botId = actor.botId ?? (typeof body.botId === "string" ? body.botId : null);
      const synth = await mediaSynthesizeEngine()(text, typeof body.voice === "string" ? { voice: body.voice.slice(0, 80) } : {});
      if (!synth.audioBuffer?.length) return mediaFail(502, "TTS_EMPTY", "TTS 没有返回音频");
      const ext = audioExtForMime(synth.mimeType, synth.ext);
      const saved = saveUploadedAttachment(store, { name: `tts${ext}`, mimeType: synth.mimeType, dataBase64: synth.audioBuffer.toString("base64") });
      const stored = path.basename(saved.attachment.localPath ?? "");
      const discard = () => {
        if (saved.attachment.localPath) fs.rmSync(saved.attachment.localPath, { force: true });
      };
      try {
        recordAttachmentSource(store.dataDir, stored, { docId });
        const ffprobe = resolveFfprobeBinary();
        const probed = ffprobe && saved.attachment.localPath ? await probeMediaFile(ffprobe, saved.attachment.localPath, { inputRoots: [attDir] }).catch(() => null) : null;
        const durationMs = probed?.durationMs && probed.durationMs > 0 ? probed.durationMs : Math.max(800, text.length * 220);
        const asset: MediaAsset = { id: newMediaId("ast"), kind: "tts", src: saved.attachment.url, name: `配音 · ${text.slice(0, 24)}`, durationMs, hasAudio: true, hasVideo: false };
        const applied = store.mutate("media_tts_proposal", (s, helpers) => {
          const target = s.docs.find((d) => d.id === docId);
          if (!target) return { ok: false as const, code: "DOC_NOT_FOUND", reason: `Doc not found: ${docId}` };
          const denied = mediaWriteDenial(s, target, actor);
          if (denied) return { ok: false as const, code: "FORBIDDEN_NEEDS_APPROVAL", reason: denied.reason, denied };
          const current = parseMediaContent(target.content, target.title).project;
          // re-resolved on the draft: the picked clip must still exist in the same transaction
          if (clipId && !current.timeline.clips.some((c) => c.id === clipId)) return { ok: false as const, code: "CLIP_NOT_FOUND", reason: `片段不存在：${clipId}` };
          const range = dubRange(current, { clipId, sceneId, startMs: reqStart, endMs: reqEnd });
          const ops = placeAssetOps(current, asset, { startMs: range.startMs, trackName: "配音" });
          const clipOp = ops.find((o): o is Extract<MediaOp, { op: "insert_clip" }> => o.op === "insert_clip");
          if (clipOp) {
            if (sceneId) clipOp.clip.sceneId = sceneId;
            if (range.endMs !== undefined && range.endMs > range.startMs) clipOp.clip.outMs = Math.min(durationMs, range.endMs - range.startMs);
          }
          const bot = resolveSafeBot(s, botId);
          const head = store.vault?.getHead(docId)?.versionId ?? null;
          const summary = `AI 配音提案：${text.slice(0, 40)}${sceneId ? `（分镜 ${sceneId}）` : ""}`;
          return applyMediaDocOps(s, target, bot, bot.dmThreadId, { docId, baseVersionId: head, ops, summary }, helpers, { currentHeadVersionId: head }, { trustedOps: [{ op: "add_asset", asset }] });
        });
        if (!applied.ok) {
          discard();
          if ("denied" in applied && applied.denied) return { status: 200, payload: requestMediaApproval(store, doc, actor, applied.denied) };
          return mediaFail(applied.code === "DOC_NOT_FOUND" ? 404 : 400, applied.code, applied.reason);
        }
        pushed();
        return { status: 200, payload: { ok: true, assetId: asset.id, asset, reviewDiff: applied.review, project: applied.project, headVersionId: store.vault?.getHead(docId)?.versionId ?? null } };
      } catch (err) {
        discard();
        throw err;
      }
    }
  } catch (err) {
    return mediaErrorResult(err);
  }
  return null;
}
