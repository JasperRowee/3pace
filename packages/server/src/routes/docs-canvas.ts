import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import type { DocItem } from "@3pace/shared";
import { authorizeSheetReviewDecision, evaluateDocAccess, requestDocApproval, requestOwnerAction, resolveRequestActor } from "../vault/doc-access.ts";
import { appendBoardAnnotation, decideSheetHunksBatch, mergeClientBoardWrite } from "../tool-doc-ops.ts";
import { exportWorkbookXlsx, importWorkbookXlsx } from "../runtime/sheet/xlsx-exceljs.ts";
import { decideBoardReviewChecked } from "../vault/board-decision.ts";
import { saveUploadedAttachment } from "../attachments.ts";
import { handleEntityMutations } from "../crud-handlers.ts";
import { makeId } from "../permissions.ts";
import { recordExportArtifact, removeExportArtifact } from "../runtime/pdf-export-access.ts";
import { publishBufferExclusive } from "../runtime/pdf-template-render.ts";
import { isDesignTarget } from "../tool-doc-ops.ts";
import { slideDeckOf, slidePptxParts } from "../slide-doc-ops.ts";
import { isSlideContent } from "@3pace/canvas-core";
import { type ThreePaceStore } from "../db.ts";
import { handleVaultRoute } from "../routes-vault.ts";
import { isLegacyWorkbenchPath, legacyBlockedPayload } from "../legacy-paths.ts";
import { authorizeBatchDelete, planBatchDelete, authorizeDocRead, authorizeUploadLocal, requireTrustedActor, type GuardContext } from "../file-center-guards.ts";
import { ApprovalNoLongerValidError, spendBotOperationApproval } from "../vault/doc-access.ts";
import { resolveAuthorizedDocFriendIds } from "../p2p/sync.ts";
import { registerP2pAndMiniAppRoutes } from "../routes-p2p-miniapp.ts";
import { ArchiveViewerError, inferMimeTypeFromPath, listZipEntries, readZipEntryBuffer, resolveDocAttachmentFilePath } from "../runtime/archive-viewer.ts";
import { exportDocToPdf, formatChromePdfDiagnostic, renderDocToPrintHtml, renderHtmlToPdfBuffer, TEMPLATE_EXPORT_CSP } from "../runtime/pdf-export.ts";
import { PdfExportRefusedError, exportPdfTemplateToPdf } from "../runtime/pdf-template-render.ts";
import { attachmentReadPolicy, authorizeDocExport } from "../runtime/pdf-export-access.ts";
import { getOrGenerateDocPdfThumbnail } from "../runtime/pdf-thumbnail.ts";
import { buildSheetTabFromParsed, encodeXlsx, extractSheetDataFromDoc, parseXlsxOrCsvPayload, writeZip } from "../runtime/xlsx-codec.ts";
import { type RemoteAccessConfig } from "../runtime/remote-access.ts";
import { matchPath, readJsonBody, sendJson, sendJsonAsync, withDocRev } from "./http.ts";
import { BOARD_CREATE_SERVER_FIELDS, BOARD_PATCH_FIELDS, redactBoardDoc, redactBoardsInPayload, redactDesignsInPayload, unreadableBoardIds, unreadableDesignIds } from "./redaction.ts";
import { authorizeSheetImport, docToCsvForExport, docToMarkdownForExport, getAllowedFileRoots } from "./files.ts";
import { DESIGN_BATCH_LIMIT, decidePendingDesignRoute, decidePendingSlideRoute, designRejectGuard, designReviewGate, slideImagesForExport, slidePatchGate } from "./assets-gates.ts";
import { createSlimBootstrapCache } from "./snapshot.ts";
import { MEDIA_PAIRING_MESSAGE, handleMediaEditorRoute, mediaDeleteGate, mediaDocGate, mediaFail, mediaManageGate, mediaPatchGate, mediaReadScope, redactMediaForCaller } from "./media.ts";

export interface DocsCanvasRouteCtx {
  store: ThreePaceStore;
  crud: ReturnType<typeof handleEntityMutations>;
  p2pMiniApp: ReturnType<typeof registerP2pAndMiniAppRoutes>;
  remoteAccessCfg: RemoteAccessConfig;
  fcGuard: GuardContext;
  slimBootstrapCache: ReturnType<typeof createSlimBootstrapCache>;
}

function boardAccessGateFor(
  ctx: DocsCanvasRouteCtx,
  req: IncomingMessage,
  url: URL,
  doc: DocItem,
  level: "read" | "write",
): { status: number; payload: Record<string, unknown> } | null {
  const { store, remoteAccessCfg } = ctx;
  const snapRO = store.getSnapshotReadOnly();
  const actor = resolveRequestActor(snapRO, req, url, remoteAccessCfg);
  if (actor.untrusted) return { status: 401, payload: { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能访问白板" } };
  const access = evaluateDocAccess(snapRO, doc, actor, level);
  if (access.allowed) return null;
  return { status: 200, payload: { ...requestDocApproval(store, doc, actor, level, access.reason) } };
}

function ownerActionGateFor(
  ctx: DocsCanvasRouteCtx,
  req: IncomingMessage,
  url: URL,
  docId: string,
  what: string,
): { status: number; payload: Record<string, unknown> } | null {
  const { store, remoteAccessCfg } = ctx;
  const snapRO = store.getSnapshotReadOnly();
  const actor = resolveRequestActor(snapRO, req, url, remoteAccessCfg);
  if (actor.untrusted) return { status: 401, payload: { ok: false, code: "PAIRING_REQUIRED", error: `需要配对令牌才能${what}` } };
  const doc = snapRO.docs.find((d) => d.id === docId);
  if (doc && actor.botId) return { status: 200, payload: { ...requestOwnerAction(store, doc, actor, what) } };
  return null;
}

export async function handleDocsCatalogRoutes(
  ctx: DocsCanvasRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
): Promise<boolean> {
  const { store, crud, p2pMiniApp, remoteAccessCfg, fcGuard, slimBootstrapCache } = ctx;
  const boardAccessGate = (doc: DocItem, level: "read" | "write") => boardAccessGateFor(ctx, req, url, doc, level);
  let params: Record<string, string> | null = null;

  if (method === "GET" && pathname === "/api/docs") {
    // sheets are listed per the authenticated caller (never a body / query identity): an unpaired request sees
    // none, a bot session only what its call policy may read
    const listActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
    const listActorKey = listActor.untrusted ? "u" : listActor.botId ? `b:${listActor.botId}` : "l";
    const isSlim = url.searchParams.get("slim") === "1" || url.searchParams.get("slim") === "true";
    const projectIdFilter = url.searchParams.get("projectId")?.trim() || null;
    const categoryFilter = url.searchParams.get("category")?.trim() || null;
    const parentIdParam = url.searchParams.get("parentId");
    const kindFilter = url.searchParams.get("kind")?.trim() || null;
    if (isSlim) {
      const docsEtag = `W/"docs-slim-${slimBootstrapCache.storeRevision}-${listActorKey}"`;
      const ifNoneMatch = req.headers["if-none-match"];
      if (
        typeof ifNoneMatch === "string" &&
        ifNoneMatch.split(",").some((token) => token.trim() === docsEtag)
      ) {
        res.statusCode = 304;
        res.setHeader("ETag", docsEtag);
        res.setHeader("Cache-Control", "no-cache");
        res.end();
        return true;
      }
      res.setHeader("ETag", docsEtag);
      res.setHeader("Cache-Control", "no-cache");
    }
    // Track 5 · revision first (lower bound); Track 4 board + Track 5 design read ACL: hidden bodies are listed without their body
    const listRev = store.vault?.getDocSeq();
    const listSnap = store.getSnapshot();
    const listReqActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
    const listHidden = unreadableBoardIds(store.getSnapshotReadOnly(), listReqActor);
    const listDesignHidden = unreadableDesignIds(store.getSnapshotReadOnly(), listReqActor);
    const boardDesignDocs = (redactDesignsInPayload(redactBoardsInPayload({ docs: listSnap.docs ?? [] }, listHidden), listDesignHidden).docs as DocItem[]).map((d) => withDocRev(d, listRev));
    // Track 8 · media read ACL: unreadable media bodies are listed without their body
    const rawDocs = redactMediaForCaller({ docs: boardDesignDocs }, mediaReadScope(store, req, url, remoteAccessCfg)).docs ?? [];
    const filtered = rawDocs.filter((doc) => {
      if (doc.kind === "sheet" && !evaluateDocAccess(listSnap, doc, listActor, "read").allowed) return false;
      if (projectIdFilter && doc.projectId !== projectIdFilter) return false;
      if (categoryFilter && doc.category !== categoryFilter) return false;
      if (parentIdParam !== null) {
        const wantParent = parentIdParam.trim() || null;
        if ((doc.parentId ?? null) !== wantParent) return false;
      }
      if (kindFilter && doc.kind !== kindFilter) return false;
      return true;
    });
    const docs = isSlim
      ? filtered.map((doc) => {
          const ext = doc as DocItem & {
            mimeType?: string;
            sizeBytes?: number;
            sharedWith?: unknown;
            mountedPath?: string;
            previewUrl?: string;
          };
          return {
            id: doc.id,
            title: doc.title,
            kind: doc.kind,
            ownerId: doc.ownerId,
            ownerName: doc.ownerName,
            ...(doc.ownerNodeId !== undefined ? { ownerNodeId: doc.ownerNodeId } : {}),
            ...(doc.isRemoteShared !== undefined ? { isRemoteShared: doc.isRemoteShared } : {}),
            ...(doc.projectId !== undefined ? { projectId: doc.projectId } : {}),
            ...(doc.groupId !== undefined ? { groupId: doc.groupId } : {}),
            ...(doc.category !== undefined ? { category: doc.category } : {}),
            ...(doc.parentId !== undefined ? { parentId: doc.parentId } : {}),
            visibility: doc.visibility,
            grants: doc.grants,
            content: "",
            ...(doc.pdfUrl !== undefined ? { pdfUrl: doc.pdfUrl } : {}),
            ...(doc.pdfAttachmentId !== undefined ? { pdfAttachmentId: doc.pdfAttachmentId } : {}),
            ...(doc.pdfFileName !== undefined ? { pdfFileName: doc.pdfFileName } : {}),
            ...(doc.pdfSizeBytes !== undefined ? { pdfSizeBytes: doc.pdfSizeBytes } : {}),
            ...(doc.fileUrl !== undefined ? { fileUrl: doc.fileUrl } : {}),
            ...(doc.fileAttachmentId !== undefined ? { fileAttachmentId: doc.fileAttachmentId } : {}),
            ...(doc.fileName !== undefined ? { fileName: doc.fileName } : {}),
            ...(doc.fileSizeBytes !== undefined ? { fileSizeBytes: doc.fileSizeBytes } : {}),
            ...(doc.fileMime !== undefined ? { fileMime: doc.fileMime } : {}),
            ...(ext.mimeType !== undefined ? { mimeType: ext.mimeType } : {}),
            ...(ext.sizeBytes !== undefined ? { sizeBytes: ext.sizeBytes } : {}),
            ...(ext.sharedWith !== undefined ? { sharedWith: ext.sharedWith } : {}),
            ...(ext.mountedPath !== undefined ? { mountedPath: ext.mountedPath } : {}),
            ...(ext.previewUrl !== undefined ? { previewUrl: ext.previewUrl } : {}),
            createdBy: doc.createdBy,
            ...(doc.createdByBotId !== undefined ? { createdByBotId: doc.createdByBotId } : {}),
            updatedAt: doc.updatedAt,
            createdAt: doc.createdAt,
          };
        })
      : filtered;
    await sendJsonAsync(res, 200, { ok: true, slim: isSlim, docs }, req, false, 1);
    return true;
  }
  // the vault route and the design reject guard below share ONE read of the request body
  let vaultBody: Promise<Record<string, unknown>> | null = null;
  const readVaultBody = () => (vaultBody ??= readJsonBody(req));
  if (method === "POST" && pathname.startsWith("/api/reviews/")) {
    const batchRoute = matchPath(pathname, "/api/reviews/:reviewId/hunks-batch");
    const hp = batchRoute ? null : matchPath(pathname, "/api/reviews/:reviewId/hunks/:hunkId");
    const pendingId = batchRoute?.reviewId ?? hp?.reviewId;
    const pendingReview = pendingId ? store.getSnapshotReadOnly().reviewDiffs.find((r) => r.id === pendingId) : undefined;
    // a batch on a sheet cell review is Track 2's own route below (ACL + project sheet_write gate); every other
    // batch (design proposals, legacy / missing reviews → 404) stays on the design path
    if (pendingId && (batchRoute ? pendingReview?.kind !== "sheet" : pendingReview?.pendingApply)) {
      // pending design proposals: per-hunk and batch decisions share the whole-review authorization path
      const input = await readVaultBody();
      const decision = input.decision === "accept" || input.decision === "reject" ? input.decision : null;
      if (!decision) {
        const message = "decision must be 'accept' or 'reject'";
        { sendJson(res, 400, { ok: false, code: "BAD_REQUEST", message, error: message }, req); return true; }
      }
      const rawIds = input.hunkIds;
      if (batchRoute) {
        // validated as a whole BEFORE the transaction: a batch is settled exactly as sent or refused — never truncated
        if (!Array.isArray(rawIds) || !rawIds.every((x) => typeof x === "string" && x.length > 0 && x.length <= 200)) {
          const message = "hunkIds 必须是非空字符串数组";
          { sendJson(res, 400, { ok: false, code: "BAD_REQUEST", message, error: message }, req); return true; }
        }
        if (rawIds.length > DESIGN_BATCH_LIMIT) {
          const message = `一次最多裁决 ${DESIGN_BATCH_LIMIT} 处修改（收到 ${rawIds.length} 处），整批未写入`;
          { sendJson(res, 400, { ok: false, code: "BATCH_TOO_LARGE", message, error: message, limit: DESIGN_BATCH_LIMIT }, req); return true; }
        }
      }
      const scope = batchRoute ? (rawIds as string[]) : [hp!.hunkId!];
      const pendingDoc = pendingReview?.docId ? store.getSnapshotReadOnly().docs.find((d) => d.id === pendingReview.docId) : undefined;
      if (pendingDoc?.kind === "slide" && pendingReview?.pendingApply) {
        // Track 6 · slide proposals: per hunk / per slide / batch / whole review share ONE checked transaction
        const out = decidePendingSlideRoute(store, fcGuard, pendingId, scope, decision);
        if (out.doc && out.changed) void p2pMiniApp.sync.pushDocUpdate(out.doc).catch(() => {});
        { sendJson(res, out.status, out.payload, req); return true; }
      }
      const out = decidePendingDesignRoute(store, fcGuard, pendingId, scope, decision);
      if (out.doc && decision === "accept") void p2pMiniApp.sync.pushDocUpdate(out.doc).catch(() => {});
      { sendJson(res, out.status, out.payload, req); return true; }
    }
    if (hp) {
      const input = await readVaultBody();
      const gated = designReviewGate(store, fcGuard, hp.reviewId!);
      if (gated) { sendJson(res, gated.status, gated.payload, req); return true; }
      if (input.decision === "reject") {
        const refused = designRejectGuard(store, fcGuard, hp.reviewId!, hp.hunkId!);
        if (refused) { sendJson(res, 409, refused, req); return true; }
      }
    }
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/reviews/:reviewId/hunks-batch"))) {
    // Track 2 ghost diff: accept / revert a column or region of sheet cell hunks in ONE atomic decision.
    // Identity from the trusted request context only (a body actorUserId is ignored); a caller without write
    // access gets an ActionCard + needsYou, never a silent 403.
    const batchActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
    if (batchActor.untrusted) {
      const message = "需要手机配对令牌才能审阅表格改动";
      sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", message, error: message }, req);
      return true;
    }
    const input = await readJsonBody(req);
    const decision = input.decision === "accept" || input.decision === "reject" ? input.decision : null;
    const hunkIds = Array.isArray(input.hunkIds) ? input.hunkIds : null;
    if (!decision || !hunkIds) {
      sendJson(res, 400, { ok: false, code: "BAD_REQUEST", message: "body must be { hunkIds: string[], decision: 'accept' | 'reject' }" }, req);
      return true;
    }
    const batchReview = store.getSnapshotReadOnly().reviewDiffs.find((r) => r.id === params!.reviewId);
    const batchDoc = batchReview?.docId ? store.getSnapshotReadOnly().docs.find((d) => d.id === batchReview.docId) : undefined;
    if (batchDoc) {
      const refused = authorizeSheetReviewDecision(store, batchActor, batchDoc);
      if (refused) {
        sendJson(res, refused.status, refused.body, req);
        return true;
      }
    }
    const out = decideSheetHunksBatch(store, params.reviewId!, hunkIds as string[], decision);
    if (!out.ok) {
      sendJson(res, out.status, { ...out, error: out.message }, req);
      return true;
    }
    if (out.doc) void p2pMiniApp.sync.pushDocUpdate(out.doc).catch(() => {});
    sendJson(res, 200, { ok: true, review: out.review }, req);
    return true;
  }
  // Track 8 · the media guard may read the body of a review-hunk request and then hand it on to the vault route:
  // the same single read as the design guard / vault route above (readVaultBody)
  const readBodyOnce = readVaultBody;
  if (pathname.startsWith("/api/media/") || (pathname.startsWith("/api/docs/") && pathname.includes("/media/")) || (method === "POST" && pathname.startsWith("/api/reviews/"))) {
    const mediaOut = await handleMediaEditorRoute({ method, pathname, url, req, res, store, remoteAccess: remoteAccessCfg, readBody: readBodyOnce, onDocUpdated: (d) => void p2pMiniApp.sync.pushDocUpdate(d).catch(() => {}) });
    if (mediaOut) { sendJson(res, mediaOut.status, mediaOut.payload, req); return true; }
  }
  if (
    (pathname.startsWith("/api/docs/") ||
      pathname.startsWith("/api/trash") ||
      pathname.startsWith("/api/reviews/") ||
      pathname === "/api/legacy/workbench/archive") &&
    (await handleVaultRoute({
      method,
      pathname,
      url,
      req,
      res,
      store,
      remoteAccess: remoteAccessCfg,
      readBody: readVaultBody,
      sendJson,
      matchPath,
      onDocsRestored: (docs) => {
        for (const d of docs) {
          // Restored docs are alive again locally; peers accept the upsert because restore bumps updatedAt
          // past the delete time recorded in their tombstones.
          p2pMiniApp.sync.clearDocTombstone(d.id);
          void p2pMiniApp.sync.pushDocUpdate(d).catch(() => {});
        }
      },
    }))
  ) {
    return true;
  }
  if (method === "GET" && (params = matchPath(pathname, "/api/docs/:docId"))) {
    const docId = params.docId!;
    const getRev = store.vault?.getDocSeq();
    const detailSnap = store.getSnapshot();
    const doc = (detailSnap.docs ?? []).find((d) => d.id === docId);
    if (!doc) {
      sendJson(res, 404, { ok: false, error: `Doc not found: ${docId}` });
      return true;
    }
    if (doc.kind === "sheet") {
      const detailActor = resolveRequestActor(detailSnap, req, url, remoteAccessCfg);
      if (detailActor.untrusted) {
        const message = "需要手机配对令牌才能读取表格";
        sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", message, error: message }, req);
        return true;
      }
      const access = evaluateDocAccess(detailSnap, doc, detailActor, "read");
      if (!access.allowed) {
        sendJson(res, 200, requestDocApproval(store, doc, detailActor, "read", access.reason), req);
        return true;
      }
    }
    if (doc.kind === "board") {
      // Track 4 · board: caller from the request context only; doc read ACL incl. bot limits
      const gate = boardAccessGate(doc, "read");
      if (gate) { sendJson(res, gate.status, gate.payload); return true; }
    }
    if (isDesignTarget(doc)) {
      // Track 5 · design / image-layer body: caller from the request context; doc read ACL incl. bot limits
      // (unpaired → 401; denial → approval card, never a silent 403 and never the body)
      const actor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
      if (actor.untrusted) { sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能读取设计稿" }); return true; }
      const access = evaluateDocAccess(store.getSnapshotReadOnly(), doc, actor, "read");
      if (!access.allowed) { sendJson(res, 200, { ...requestDocApproval(store, doc, actor, "read", access.reason) }); return true; }
    }
    if (doc.kind === "slide") {
      // Track 6 · deck body (+ derived slides): request identity + doc read ACL incl. bot limits
      const actor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
      if (actor.untrusted) { sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能读取幻灯片" }); return true; }
      const access = evaluateDocAccess(store.getSnapshotReadOnly(), doc, actor, "read");
      if (!access.allowed) { sendJson(res, 200, { ...requestDocApproval(store, doc, actor, "read", access.reason) }); return true; }
    }
    if (doc.kind === "media") {
      // Track 8 · the project body (timeline, transcripts, storyboard) is read-gated by the request identity
      const gate = mediaDocGate(store, req, url, remoteAccessCfg, doc, "read");
      if (gate) { sendJson(res, gate.status, gate.payload); return true; }
    }
    sendJson(res, 200, { ok: true, doc: withDocRev(doc, getRev) });
    return true;
  }
  if ((method === "GET" || method === "HEAD") && (params = matchPath(pathname, "/api/docs/:id/thumbnail"))) {
    const docId = params.id!;
    const doc = store.getSnapshot().docs.find((d) => d.id === docId);
    if (!doc) {
      sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
      return true;
    }
    const thumbPath = await getOrGenerateDocPdfThumbnail(store.dataDir, doc);
    if (!thumbPath) {
      sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
      return true;
    }
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(thumbPath);
      if (!stat.isFile() || stat.size <= 0) {
        sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
        return true;
      }
    } catch {
      sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
      return true;
    }
    res.writeHead(200, {
      "Content-Type": "image/png",
      "Content-Length": String(stat.size),
      "Cache-Control": "public, max-age=86400",
    });
    if (method === "HEAD") {
      res.end();
    } else {
      const stream = fs.createReadStream(thumbPath);
      stream.on("error", () => {
        if (!res.headersSent) {
          sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
        } else {
          res.end();
        }
      });
      stream.pipe(res);
    }
    return true;
  }
  if (method === "GET" && (params = matchPath(pathname, "/api/docs/:id/archive"))) {
    const docId = params.id!;
    const doc = store.getSnapshotReadOnly().docs.find((d) => d.id === docId);
    const gate = authorizeDocRead(fcGuard, doc);
    if (!gate.ok) { sendJson(res, gate.status, gate.payload); return true; }
    if (!doc) {
      sendJson(res, 404, { ok: false, error: `Doc not found: ${docId}` });
      return true;
    }
    const zipPath = resolveDocAttachmentFilePath(store.dataDir, doc);
    if (!zipPath) {
      sendJson(res, 404, { ok: false, error: "Archive file not found" });
      return true;
    }
    try {
      const entries = await listZipEntries(zipPath);
      let totalFiles = 0;
      let totalBytes = 0;
      for (const entry of entries) {
        if (!entry.isDir) {
          totalFiles += 1;
          totalBytes += entry.size;
        }
      }
      const fileName = doc.fileName || doc.pdfFileName || path.basename(zipPath);
      sendJson(res, 200, {
        ok: true,
        fileName,
        totalFiles,
        totalBytes,
        entries,
      });
    } catch (err) {
      const status = err instanceof ArchiveViewerError ? err.status : 400;
      sendJson(res, status, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return true;
  }
  if (method === "GET" && (params = matchPath(pathname, "/api/docs/:id/archive/entry"))) {
    const docId = params.id!;
    const entryPath = url.searchParams.get("path") ?? "";
    const isDownload = url.searchParams.get("download") === "1" || url.searchParams.get("download") === "true";
    const doc = store.getSnapshotReadOnly().docs.find((d) => d.id === docId);
    const gate = authorizeDocRead(fcGuard, doc);
    if (!gate.ok) { sendJson(res, gate.status, gate.payload); return true; }
    if (!doc) {
      sendJson(res, 404, { ok: false, error: `Doc not found: ${docId}` });
      return true;
    }
    const zipPath = resolveDocAttachmentFilePath(store.dataDir, doc);
    if (!zipPath) {
      sendJson(res, 404, { ok: false, error: "Archive file not found" });
      return true;
    }
    try {
      const result = await readZipEntryBuffer(zipPath, entryPath);
      const asciiFallback = result.fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "entry";
      const disposition = isDownload ? "attachment" : "inline";
      const contentType =
        result.mime.startsWith("text/") || result.mime === "application/json"
          ? `${result.mime}; charset=utf-8`
          : result.mime;
      res.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": String(result.buffer.length),
        "Content-Disposition": `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
        "X-Content-Type-Options": "nosniff",
      });
      res.end(result.buffer);
    } catch (err) {
      const status = err instanceof ArchiveViewerError ? err.status : 400;
      sendJson(res, status, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return true;
  }

  if (method === "GET" && (params = matchPath(pathname, "/api/docs/:docId/export"))) {
    const doc = store.getSnapshot().docs.find((d) => d.id === params!.docId);
    if (!doc) {
      sendJson(res, 404, { ok: false, error: `Doc not found: ${params.docId}` });
      return true;
    }
    if (doc.kind === "slide") {
      // Track 6 · slide decks: request identity + read ACL + project export policy before anything is rendered
      const slideExportAuth = authorizeDocExport(store, doc, resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg));
      if (!slideExportAuth.ok) { sendJson(res, slideExportAuth.status, slideExportAuth.body); return true; }
    }
    const format = (url.searchParams.get("format") || "pdf").trim().toLowerCase();
    const rawStem = path
      .basename((doc.title || doc.id || "document").trim())
      .replace(/\.[^.]+$/, "")
      .replace(/[^\w.\-\u4e00-\u9fa5]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 72);
    const stem = rawStem || "document";
    const buildDisposition = (filename: string) => {
      const asciiFallback = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "export";
      return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
    };

    if (format === "pdf") {
      const landscape =
        url.searchParams.get("landscape") === "1" ||
        (doc.kind === "sheet" && url.searchParams.get("landscape") !== "0");
      const html = renderDocToPrintHtml(doc, { landscape });
      const rendered = await renderHtmlToPdfBuffer(html);
      if (rendered.engine === "chrome_pdf" && rendered.buffer) {
        const filename = `${stem}.pdf`;
        res.writeHead(200, {
          "Content-Type": "application/pdf",
          "Content-Length": String(rendered.buffer.length),
          "Content-Disposition": buildDisposition(filename),
        });
        res.end(rendered.buffer);
      } else {
        const htmlBuf = Buffer.from(html, "utf8");
        const filename = `${stem}.html`;
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": String(htmlBuf.length),
          "X-3pace-Pdf-Engine": "html_only",
          "X-3pace-Pdf-Fallback-Reason": formatChromePdfDiagnostic(rendered.diagnostic),
          "Content-Disposition": buildDisposition(filename),
          "X-Export-Fallback": "html",
        });
        res.end(htmlBuf);
      }
      return true;
    }

    if (format === "html") {
      const landscape =
        url.searchParams.get("landscape") === "1" ||
        (doc.kind === "sheet" && url.searchParams.get("landscape") !== "0");
      const html = renderDocToPrintHtml(doc, { landscape });
      const htmlBuf = Buffer.from(html, "utf8");
      const filename = `${stem}.html`;
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": String(htmlBuf.length),
        "Content-Disposition": buildDisposition(filename),
      });
      res.end(htmlBuf);
      return true;
    }

    if (format === "md" || format === "markdown") {
      const mdText = docToMarkdownForExport(doc);
      const mdBuf = Buffer.from(mdText, "utf8");
      const filename = `${stem}.md`;
      res.writeHead(200, {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Length": String(mdBuf.length),
        "Content-Disposition": buildDisposition(filename),
      });
      res.end(mdBuf);
      return true;
    }

    if (format === "csv") {
      const sheetIdxRaw = Number(url.searchParams.get("sheetIndex") ?? 0);
      const sheetIdx = Number.isFinite(sheetIdxRaw) && sheetIdxRaw >= 0 ? Math.floor(sheetIdxRaw) : 0;
      const csvText = docToCsvForExport(doc, sheetIdx);
      const csvBuf = Buffer.from(csvText, "utf8");
      const filename = `${stem}.csv`;
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Length": String(csvBuf.length),
        "Content-Disposition": buildDisposition(filename),
      });
      res.end(csvBuf);
      return true;
    }

    sendJson(res, 400, { ok: false, error: `Unsupported export format: ${format}` });
    return true;
  }

  return false;
}

export async function handleDocsMutationRoutes(
  ctx: DocsCanvasRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
  body: Record<string, unknown>,
): Promise<boolean> {
  const { store, crud, p2pMiniApp, remoteAccessCfg, fcGuard } = ctx;
  const boardAccessGate = (doc: DocItem, level: "read" | "write") => boardAccessGateFor(ctx, req, url, doc, level);
  const ownerActionGate = (docId: string, what: string) => ownerActionGateFor(ctx, req, url, docId, what);
  let params: Record<string, string> | null = null;

  if (method === "POST" && pathname === "/api/docs") {
    if (body.kind === "board") {
      // Track 4 · board creation: trusted caller only; ownership / provenance / delete records come from the
      // server; the scene goes through the same strict sanitizer + server-owned-ghost rule as a PATCH save.
      const snapRO = store.getSnapshotReadOnly();
      const actor = resolveRequestActor(snapRO, req, url, remoteAccessCfg);
      if (actor.untrusted) { sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能创建白板" }); return true; }
      for (const key of BOARD_CREATE_SERVER_FIELDS) delete body[key];
      if (actor.botId) body.createdByBotId = actor.botId;
      const blank = { id: "doc_new_board", kind: "board", title: "", boardNodes: [], boardTombstones: {} } as unknown as DocItem;
      const scene = mergeClientBoardWrite(snapRO, blank, body.boardNodes ?? [], null);
      if (!scene.ok) { sendJson(res, 400, { ...scene, error: scene.reason }); return true; }
      body.boardNodes = scene.boardNodes;
    }
    let createPayload: Record<string, unknown> = { ...body };
    if (body.kind === "pdf") {
      const dataBase64 = typeof body.dataBase64 === "string" ? body.dataBase64.trim() : "";
      const rawTitle = typeof body.title === "string" && body.title.trim() ? body.title.trim() : "未命名PDF";
      const rawFileName =
        typeof body.fileName === "string" && body.fileName.trim()
          ? body.fileName.trim()
          : typeof body.pdfFileName === "string" && body.pdfFileName.trim()
            ? body.pdfFileName.trim()
            : `${rawTitle.replace(/\.pdf$/i, "")}.pdf`;
      if (dataBase64) {
        const uploaded = saveUploadedAttachment(store, {
          name: rawFileName.toLowerCase().endsWith(".pdf") ? rawFileName : `${rawFileName}.pdf`,
          mimeType: "application/pdf",
          dataBase64,
        });
        createPayload = {
          ...body,
          title: typeof body.title === "string" && body.title.trim() ? body.title.trim() : rawFileName.replace(/\.pdf$/i, ""),
          kind: "pdf",
          pdfUrl: uploaded.attachment.url,
          pdfAttachmentId: uploaded.attachment.id,
          pdfFileName: uploaded.attachment.name,
          pdfSizeBytes: uploaded.attachment.sizeBytes,
        };
      }
      delete createPayload.dataBase64;
      delete createPayload.fileName;
    } else if (body.kind === "file") {
      const dataBase64 = typeof body.dataBase64 === "string" ? body.dataBase64.trim() : "";
      const rawTitle = typeof body.title === "string" && body.title.trim() ? body.title.trim() : "未命名文件";
      const rawFileName =
        typeof body.fileName === "string" && body.fileName.trim() ? body.fileName.trim() : rawTitle;
      if (dataBase64) {
        const inferredMime =
          typeof body.fileMime === "string" && body.fileMime.trim()
            ? body.fileMime.trim()
            : inferMimeTypeFromPath(rawFileName);
        const uploaded = saveUploadedAttachment(store, {
          name: rawFileName,
          mimeType: inferredMime,
          dataBase64,
        });
        const ext = path.extname(rawFileName);
        const stemTitle = ext ? rawFileName.slice(0, rawFileName.length - ext.length).trim() || rawFileName : rawFileName;
        createPayload = {
          ...body,
          title: typeof body.title === "string" && body.title.trim() ? body.title.trim() : stemTitle,
          kind: "file",
          fileUrl: uploaded.attachment.url,
          fileAttachmentId: uploaded.attachment.id,
          fileName: uploaded.attachment.name,
          fileSizeBytes: uploaded.attachment.sizeBytes,
          fileMime: uploaded.attachment.mimeType,
        };
      }
      delete createPayload.dataBase64;
    }
    const created = crud.createDoc(createPayload);
    const createRev = store.vault?.getDocSeq();
    if (created.ok && created.doc) {
      created.doc = withDocRev(created.doc, createRev);
      void p2pMiniApp.sync.pushDocUpdate(created.doc).catch(() => {});
    }
    { sendJson(res, 200, created); return true; }
  }
  if (method === "POST" && pathname === "/api/docs/resolve-clipboard-files") {
    const snap = store.getSnapshot();
    const docIds = Array.isArray(body.docIds)
      ? body.docIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : [];
    const attachmentIds = Array.isArray(body.attachmentIds)
      ? body.attachmentIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : [];
    const fileUrls = Array.isArray(body.fileUrls)
      ? body.fileUrls.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : [];

    const resolvedSet = new Set<string>();
    const filePaths: string[] = [];
    const addPath = (p: string | null | undefined) => {
      if (!p) return;
      try {
        if (!fs.existsSync(p) || !fs.statSync(p).isFile()) return;
      } catch {
        return;
      }
      if (!resolvedSet.has(p)) {
        resolvedSet.add(p);
        filePaths.push(p);
      }
    };

    let clipboardTmpDir: string | null = null;
    const ensureClipboardTmpDir = (): string => {
      if (!clipboardTmpDir) {
        clipboardTmpDir = path.join(os.tmpdir(), "3pace-clipboard");
        fs.mkdirSync(clipboardTmpDir, { recursive: true });
      }
      return clipboardTmpDir;
    };

    for (const docId of docIds) {
      const doc = snap.docs.find((d) => d.id === docId.trim());
      if (!doc) continue;
      const existingDiskPath = resolveDocAttachmentFilePath(store.dataDir, doc);
      if (existingDiskPath) {
        addPath(existingDiskPath);
        continue;
      }
      const rawTitle = (doc.title || doc.id || "document").trim();
      const safeStem =
        path
          .basename(rawTitle)
          .replace(/[^\w.\-\u4e00-\u9fa5]+/g, "_")
          .replace(/^_+|_+$/g, "")
          .slice(0, 72) || doc.id;
      const dir = ensureClipboardTmpDir();
      if (doc.kind === "sheet") {
        const filename = safeStem.toLowerCase().endsWith(".csv") ? safeStem : `${safeStem.replace(/\.[^.]+$/, "") || safeStem}.csv`;
        const targetPath = path.join(dir, filename);
        fs.writeFileSync(targetPath, docToCsvForExport(doc, 0), "utf8");
        addPath(targetPath);
      } else {
        const hasExt = doc.kind === "code" && /\.[a-z0-9]{1,8}$/i.test(safeStem);
        const filename = hasExt
          ? safeStem
          : safeStem.toLowerCase().endsWith(".md")
            ? safeStem
            : `${safeStem.replace(/\.[^.]+$/, "") || safeStem}.md`;
        const targetPath = path.join(dir, filename);
        fs.writeFileSync(targetPath, docToMarkdownForExport(doc), "utf8");
        addPath(targetPath);
      }
    }

    for (const attId of attachmentIds) {
      const p = resolveDocAttachmentFilePath(store.dataDir, { fileAttachmentId: attId.trim() });
      addPath(p);
    }

    for (const fUrl of fileUrls) {
      const p = resolveDocAttachmentFilePath(store.dataDir, { fileUrl: fUrl.trim() });
      addPath(p);
    }

    { sendJson(res, 200, { ok: true, filePaths }); return true; }
  }
  if (method === "POST" && pathname === "/api/docs/batch") {
    const action =
      body.action === "move_category" || body.action === "move_folder" || body.action === "delete"
        ? body.action
        : null;
    if (!action) {
      { sendJson(res, 400, { ok: false, error: 'action must be "move_category", "move_folder", or "delete"' }); return true; }
    }
    const ids = Array.isArray(body.ids)
      ? body.ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : [];
    if (ids.length === 0) {
      { sendJson(res, 400, { ok: false, error: "ids (non-empty array) is required" }); return true; }
    }
    const batchGate = action === "delete" ? authorizeBatchDelete(fcGuard, ids, body.deleteChildren === true) : requireTrustedActor(fcGuard);
    if (!batchGate.ok) { sendJson(res, batchGate.status, batchGate.payload); return true; }
    const result = crud.batchDocs({
      ids,
      action,
      category: typeof body.category === "string" ? body.category : body.category === null ? null : undefined,
      parentId: typeof body.parentId === "string" ? body.parentId : body.parentId === null ? null : undefined,
      deleteChildren: body.deleteChildren === true,
      // identity from the trusted request context only; body.actorUserId is ignored
      actorUserId: batchGate.actor.id,
    });
    if (action === "move_category" && "updatedDocs" in result) {
      for (const doc of result.updatedDocs) {
        void p2pMiniApp.sync.pushDocUpdate(doc).catch(() => {});
      }
      { sendJson(res, 200, {
        ok: true,
        updatedIds: result.updatedIds,
        categories: "categories" in result ? result.categories : [],
      }); return true; }
    }
    if (action === "move_folder" && "updatedDocs" in result) {
      for (const doc of result.updatedDocs) {
        void p2pMiniApp.sync.pushDocUpdate(doc).catch(() => {});
      }
      { sendJson(res, 200, {
        ok: true,
        updatedIds: result.updatedIds,
      }); return true; }
    }
    if (action === "delete" && "deletedDocs" in result) {
      const deletedAt = Date.now();
      for (const doc of result.deletedDocs) {
        p2pMiniApp.sync.recordDocTombstone(doc.id, deletedAt);
        void p2pMiniApp.sync.pushDocDelete(doc.id, doc.projectId ?? null, deletedAt, doc).catch(() => {});
      }
      if ("reparentedDocs" in result && Array.isArray(result.reparentedDocs)) {
        for (const doc of result.reparentedDocs) {
          void p2pMiniApp.sync.pushDocUpdate(doc).catch(() => {});
        }
      }
      { sendJson(res, 200, {
        ok: true,
        deletedIds: result.deletedIds,
      }); return true; }
    }
    { sendJson(res, 200, result); return true; }
  }
  if (method === "POST" && pathname === "/api/docs/import-xlsx") {
    // Import creates a sheet: authorise the REQUEST identity (route-derived; body ids are ignored) for sheet
    // creation in the target project / group before anything is decoded or written. ActionCard, never silent.
    const importActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
    if (importActor.untrusted) { sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能导入表格" }); return true; }
    const importProjectId = typeof body.projectId === "string" && body.projectId.trim() ? body.projectId.trim() : null;
    const importGroupId = typeof body.groupId === "string" && body.groupId.trim() ? body.groupId.trim() : null;
    const importDenied = authorizeSheetImport(store, importActor, importProjectId, importGroupId);
    if (importDenied) { sendJson(res, importDenied.status, importDenied.body); return true; }
    const base64 = typeof body.base64 === "string" ? body.base64 : "";
    if (!base64.trim()) {
      { sendJson(res, 400, { ok: false, error: "base64 payload is required" }); return true; }
    }
    try {
      const filename = typeof body.filename === "string" ? body.filename.trim() : undefined;
      // Track 2: .xlsx goes through ExcelJS (every sheet, formulas, styles) after the container prescan;
      // CSV keeps the zero-dependency parser below.
      const rawPayload = base64.trim();
      const xlsxBytes = Buffer.from(
        /^data:[^;]+;base64,/i.test(rawPayload) ? rawPayload.slice(rawPayload.indexOf(",") + 1) : rawPayload,
        "base64",
      );
      const looksXlsx =
        !/\.csv$/i.test(filename ?? "") &&
        xlsxBytes.length >= 4 &&
        ((xlsxBytes[0] === 0x50 && xlsxBytes[1] === 0x4b) || (xlsxBytes[0] === 0xd0 && xlsxBytes[1] === 0xcf));
      if (looksXlsx) {
        const imported = await importWorkbookXlsx(xlsxBytes);
        // the import component missing / not starting is a server-side outage (503), not a bad file
        if (!imported.ok) { sendJson(res, imported.code === "WORKER_UNAVAILABLE" ? 503 : 400, { ok: false, code: imported.code, error: imported.message, message: imported.message }); return true; }
        const first = imported.sheets[0]!;
        const created = crud.createDoc({
          title:
            (typeof body.title === "string" && body.title.trim()) ||
            (filename ? filename.replace(/\.(xlsx|xlsm|xls)$/i, "").trim() : "") ||
            first.title ||
            "导入表格",
          kind: "sheet",
          projectId: importProjectId,
          groupId: importGroupId,
          visibility: "private",
          sheets: imported.sheets,
        });
        { sendJson(res, 200, {
          ok: true,
          doc: created.doc,
          format: "xlsx",
          sheetName: first.title,
          sheetCount: imported.sheets.length,
          columnCount: first.rows[0]?.length ?? 0,
          rowCount: Math.max(0, first.rows.length - 1),
          warnings: imported.warnings,
        }); return true; }
      }
      const parsed = parseXlsxOrCsvPayload({ base64, filename });
      const sheetTab = buildSheetTabFromParsed(parsed.sheetName, parsed.columns, parsed.rows);
      const inferredTitle =
        (typeof body.title === "string" && body.title.trim()) ||
        (filename ? filename.replace(/\.(xlsx|csv)$/i, "").trim() : "") ||
        parsed.sheetName ||
        "导入表格";
      const created = crud.createDoc({
        title: inferredTitle,
        kind: "sheet",
        projectId: importProjectId,
        groupId: importGroupId,
        visibility: "private",
        sheets: [sheetTab],
      });
      { sendJson(res, 200, {
        ok: true,
        doc: created.doc,
        format: parsed.format,
        sheetName: parsed.sheetName,
        columnCount: parsed.columns.length,
        rowCount: parsed.rows.length,
      }); return true; }
    } catch (err) {
      { sendJson(res, 400, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }); return true; }
    }
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/export-pdf"))) {
    const doc = store.getSnapshot().docs.find((d) => d.id === params!.docId);
    if (!doc) {
      { sendJson(res, 404, { ok: false, error: `Doc not found: ${params.docId}` }); return true; }
    }
    // Authorize BEFORE reading the template body, resolving attachments or writing any output.
    const exportActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
    const exportAuth = authorizeDocExport(store, doc, exportActor);
    if (!exportAuth.ok) { sendJson(res, exportAuth.status, exportAuth.body); return true; }
    // Track 6 · deck: server-rendered per-slide SVG (client HTML ignored); bitmaps only from attachments this caller
    // may read (realpath inside attachments/, regular file, no symlink) — a missing one refuses the export (409)
    let deckImages: Map<string, Buffer> | null = null;
    if (doc.kind === "slide" && isSlideContent(doc.content)) {
      const images = slideImagesForExport(store, exportActor, doc, slideDeckOf(doc));
      if (!images.ok) { sendJson(res, 409, { ok: false, code: "DEPENDENCY_MISSING", message: images.message, error: images.message, ids: images.ids }); return true; }
      deckImages = images.bytes;
    }
    // pdf_template: the server hardens untrusted request HTML itself (attachments inlined from the real dir,
    // scripts / remote / file:// stripped, CSP, offline Chrome) — never relies on client-side cleaning.
    let exported: Awaited<ReturnType<typeof exportDocToPdf>>;
    try {
      exported =
      doc.kind === "pdf_template"
        ? await exportPdfTemplateToPdf(store.dataDir, doc, {
            html: typeof body.html === "string" ? body.html : undefined,
            filename: typeof body.filename === "string" ? body.filename : undefined,
            // images are inlined only from attachments this caller may read (checked before opening)
            canReadAttachment: attachmentReadPolicy(store.getSnapshotReadOnly(), { actor: exportActor, doc, dataDir: store.dataDir }),
          })
        : deckImages
          ? await exportDocToPdf(store.dataDir, doc, {
              filename: typeof body.filename === "string" ? body.filename : undefined,
              slideImageHref: (a) => {
                const hit = deckImages.get(a.id);
                return hit ? `data:${a.mime};base64,${hit.toString("base64")}` : null;
              },
            })
        : await exportDocToPdf(store.dataDir, doc, {
            html: typeof body.html === "string" ? body.html : undefined,
            landscape: typeof body.landscape === "boolean" ? body.landscape : undefined,
            filename: typeof body.filename === "string" ? body.filename : undefined,
            isolated: body.isolated === true,
          });
    } catch (err) {
      // refused before rendering (e.g. an inline image the caller may not read): no partial artifact
      if (err instanceof PdfExportRefusedError) { sendJson(res, 200, { ok: false, code: err.code, error: err.message, message: err.message }); return true; }
      throw err;
    }
    if (url.searchParams.get("download") === "1") {
      const asciiFallback = exported.filename.replace(/[^\x20-\x7e]/g, "_") || "export.pdf";
      if (exported.pdfBuffer) {
        res.writeHead(200, {
          "Content-Type": "application/pdf",
          "Content-Length": String(exported.pdfBuffer.length),
          "Content-Disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
        });
        res.end(exported.pdfBuffer);
      } else {
        const htmlBuf = Buffer.from(exported.html, "utf8");
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": String(htmlBuf.length),
          "X-Content-Type-Options": "nosniff",
          // the isolated HTML is served as an opaque-origin sandbox: never same-origin with the 3pace server
          "Content-Security-Policy": `${TEMPLATE_EXPORT_CSP}; sandbox`,
          "X-3pace-Pdf-Engine": "html_only",
          "X-3pace-Pdf-Fallback-Reason": formatChromePdfDiagnostic(exported.diagnostic),
        });
        res.end(htmlBuf);
      }
      return true;
    }
    { sendJson(res, 200, {
      ok: true,
      filename: exported.filename,
      url: exported.url,
      ...(exported.htmlFallback ? { htmlFallback: exported.htmlFallback } : {}),
      engine: exported.engine,
      ...(exported.engine === "html_only" ? { fallbackReason: formatChromePdfDiagnostic(exported.diagnostic) } : {}),
      ...(exported.diagnostic ? { diagnostic: exported.diagnostic } : {}),
    }); return true; }
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/export-pptx"))) {
    // Track 6 · editable PowerPoint of a slide deck. Identity from the request context, read ACL + project export
    // policy BEFORE anything is read; bitmaps only from attachments this caller may read (realpath inside
    // attachments/, regular file, no symlink) — a missing / unreadable one refuses the whole export (409, no file).
    // Pure in-process OOXML + zip: no network, no external process.
    const doc = store.getSnapshot().docs.find((d) => d.id === params!.docId);
    if (!doc) { sendJson(res, 404, { ok: false, code: "DOC_NOT_FOUND", error: `Doc not found: ${params.docId}` }); return true; }
    if (doc.kind !== "slide") { sendJson(res, 400, { ok: false, code: "BAD_REQUEST", error: "只有幻灯片可以导出 PPTX" }); return true; }
    const pptxActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
    const pptxAuth = authorizeDocExport(store, doc, pptxActor);
    if (!pptxAuth.ok) { sendJson(res, pptxAuth.status, pptxAuth.body); return true; }
    const deck = slideDeckOf(doc);
    const images = slideImagesForExport(store, pptxActor, doc, deck);
    if (!images.ok) { sendJson(res, 409, { ok: false, code: "DEPENDENCY_MISSING", message: images.message, error: images.message, ids: images.ids }); return true; }
    const parts = slidePptxParts(deck, doc.title || "演示文稿", (a) => images.bytes.get(a.id) ?? null);
    const pptxBuffer = writeZip(parts.map((p) => ({ name: p.name, data: typeof p.data === "string" ? Buffer.from(p.data, "utf8") : Buffer.from(p.data) })));
    const stem =
      path
        .basename(String(typeof body.filename === "string" && body.filename.trim() ? body.filename : doc.title || doc.id).replace(/\.pptx$/i, ""))
        .replace(/[^\w.\-\u4e00-\u9fa5]+/g, "_")
        .replace(/^[_.]+|_+$/g, "")
        .slice(0, 72) || "slides";
    const filename = `${stem}.pptx`;
    if (url.searchParams.get("download") === "1") {
      const asciiFallback = filename.replace(/[^\x20-\x7e]/g, "_") || "slides.pptx";
      res.writeHead(200, {
        "Content-Type": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "Content-Length": String(pptxBuffer.length),
        "Content-Disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      });
      res.end(pptxBuffer);
      return true;
    }
    const attId = `att_${crypto.randomBytes(8).toString("hex")}`;
    const storedName = `${attId}-${filename}`;
    const attDir = path.join(store.dataDir, "attachments");
    try {
      if (!fs.existsSync(attDir)) fs.mkdirSync(attDir, { recursive: true });
    } catch {
      // publishBufferExclusive reports an unusable directory
    }
    try {
      recordExportArtifact(store.dataDir, storedName, { docId: doc.id });
    } catch (err) {
      { sendJson(res, 500, { ok: false, code: "EXPORT_RECORD_FAILED", error: err instanceof Error ? err.message : String(err) }); return true; }
    }
    let pptxRefused: string | null;
    try {
      pptxRefused = publishBufferExclusive(pptxBuffer, path.join(attDir, storedName), store.dataDir);
    } catch (err) {
      pptxRefused = err instanceof Error ? err.message : String(err);
    }
    if (pptxRefused) {
      removeExportArtifact(store.dataDir, storedName);
      { sendJson(res, 500, { ok: false, code: "EXPORT_PUBLISH_REFUSED", error: `导出文件未发布：${pptxRefused}` }); return true; }
    }
    { sendJson(res, 200, { ok: true, filename, url: `/api/attachments/${encodeURIComponent(attId)}/${encodeURIComponent(filename)}` }); return true; }
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/export-xlsx"))) {
    const doc = store.getSnapshot().docs.find((d) => d.id === params!.docId);
    if (!doc) {
      { sendJson(res, 404, { ok: false, error: `Doc not found: ${params.docId}` }); return true; }
    }
    // read access + project export policy before anything is read or written (ActionCard, never a silent 403)
    const xlsxActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
    const xlsxAuth = authorizeDocExport(store, doc, xlsxActor);
    if (!xlsxAuth.ok) { sendJson(res, xlsxAuth.status, xlsxAuth.body); return true; }
    const sheetIdx =
      typeof body.sheetIndex === "number" && Number.isFinite(body.sheetIndex) ? Math.floor(body.sheetIndex) : 0;
    // Track 2: every sheet via ExcelJS (formulas + cached results, styles, layout); `sheetIndex` = active tab
    const xlsxBuffer = doc.sheets?.length
      ? await exportWorkbookXlsx(doc.sheets, { activeIndex: sheetIdx })
      : (() => {
          const extracted = extractSheetDataFromDoc(doc, sheetIdx);
          return encodeXlsx(extracted.sheetName, extracted.columns, extracted.rows);
        })();

    const rawName =
      typeof body.filename === "string" && body.filename.trim()
        ? body.filename.trim()
        : `${doc.title || doc.id}-${crypto.randomBytes(3).toString("hex")}`;
    const cleanedStem =
      path
        .basename(rawName.replace(/\.xlsx$/i, ""))
        .replace(/[^\w.\-\u4e00-\u9fa5]+/g, "_")
        .replace(/^[_.]+|_+$/g, "")
        .slice(0, 72) || "sheet";
    const filename = `${cleanedStem}.xlsx`;

    if (url.searchParams.get("download") === "1") {
      // direct download: straight from memory, nothing is written to disk
      const asciiFallback = filename.replace(/[^\x20-\x7e]/g, "_") || "sheet.xlsx";
      res.writeHead(200, {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Length": String(xlsxBuffer.length),
        "Content-Disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      });
      res.end(xlsxBuffer);
      return true;
    }
    // published artifact: unique stored name (`<attId>-<filename>`, never replacing an older export), source
    // recorded BEFORE the file exists, exclusive root-bound publish (no symlinked / swapped directory), and every
    // download re-authorised against the source sheet (authorizeArtifactDownload)
    const attId = `att_${crypto.randomBytes(8).toString("hex")}`;
    const storedName = `${attId}-${filename}`;
    const attDir = path.join(store.dataDir, "attachments");
    try {
      if (!fs.existsSync(attDir)) fs.mkdirSync(attDir, { recursive: true });
    } catch {
      // publishBufferExclusive reports an unusable directory
    }
    try {
      recordExportArtifact(store.dataDir, storedName, { docId: doc.id });
    } catch (err) {
      { sendJson(res, 500, { ok: false, code: "EXPORT_RECORD_FAILED", error: err instanceof Error ? err.message : String(err) }); return true; }
    }
    let refused: string | null;
    try {
      refused = publishBufferExclusive(Buffer.from(xlsxBuffer), path.join(attDir, storedName), store.dataDir);
    } catch (err) {
      refused = err instanceof Error ? err.message : String(err);
    }
    if (refused) {
      removeExportArtifact(store.dataDir, storedName);
      { sendJson(res, 500, { ok: false, code: "EXPORT_PUBLISH_REFUSED", error: `导出文件未发布：${refused}` }); return true; }
    }
    { sendJson(res, 200, {
      ok: true,
      filename,
      url: `/api/attachments/${encodeURIComponent(attId)}/${encodeURIComponent(filename)}`,
    }); return true; }
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/transfer-owner"))) {
    // Track 8 media projects: their own manage gate first (the more specific rule), then the generic owner gate
    const mediaGate = mediaManageGate(store, req, url, remoteAccessCfg, params.docId!, "转让");
    if (mediaGate) { sendJson(res, mediaGate.status, mediaGate.payload); return true; }
    const refused = ownerActionGate(params.docId!, "转让所有权");
    if (refused) { sendJson(res, refused.status, refused.payload); return true; }
    const transferred = crud.transferDocOwner(params.docId!, {
      newOwnerFriendId: typeof body.newOwnerFriendId === "string" ? body.newOwnerFriendId : undefined,
    });
    if (transferred.ok && transferred.doc) {
      void p2pMiniApp.sync.pushDocUpdate(transferred.doc).catch(() => {});
    }
    { sendJson(res, 200, transferred); return true; }
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/share"))) {
    // Track 8 media projects: their own manage gate first (the more specific rule), then the generic owner gate
    const mediaGate = mediaManageGate(store, req, url, remoteAccessCfg, params.docId!, "分享或调整协作者");
    if (mediaGate) { sendJson(res, mediaGate.status, mediaGate.payload); return true; }
    const refused = ownerActionGate(params.docId!, "修改共享权限");
    if (refused) { sendJson(res, refused.status, refused.payload); return true; }
    // the acting user is the authenticated request's, never `body.actorUserId`
    body.actorUserId = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg).id;
    const preSnap = store.getSnapshot();
    const prevDoc = preSnap.docs.find((d) => d.id === params!.docId);
    const prevAuthorizedFriendIds = prevDoc ? resolveAuthorizedDocFriendIds(preSnap, prevDoc) : [];
    const shared = crud.shareDoc(params.docId!, body);
    if (shared.ok && shared.doc) {
      const postSnap = store.getSnapshot();
      const nextAuthorizedSet = new Set(resolveAuthorizedDocFriendIds(postSnap, shared.doc));
      const revokedFriendIds = prevAuthorizedFriendIds.filter((fid) => !nextAuthorizedSet.has(fid));
      void p2pMiniApp.sync.pushDocUpdate(shared.doc).catch(() => {});
      if (revokedFriendIds.length > 0) {
        void p2pMiniApp.sync
          .pushDocRevoke(shared.doc.id, revokedFriendIds, shared.doc.projectId ?? null)
          .catch(() => {});
      }
    }
    { sendJson(res, 200, shared); return true; }
  }
  if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/append"))) {
    // Track 4 · board: Markdown append would bypass the canvas model and echo the doc (board body included).
    // Refused for boards — after resolving the caller, and without returning anything of the board.
    if (store.getSnapshotReadOnly().docs.find((d) => d.id === params!.docId)?.kind === "board") {
      const actor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
      if (actor.untrusted) { sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能修改白板" }); return true; }
      { sendJson(res, 400, { ok: false, code: "BOARD_APPEND_UNSUPPORTED", error: "白板不支持 Markdown 追加，请使用 board_apply_ops 或在白板中编辑" }); return true; }
    }
    if (store.getSnapshotReadOnly().docs.find((d) => d.id === params!.docId)?.kind === "media") {
      // a media project is structured JSON: a text section can never be appended (any identity)
      if (resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg).untrusted) {
        const m = mediaFail(401, "PAIRING_REQUIRED", MEDIA_PAIRING_MESSAGE);
        { sendJson(res, m.status, m.payload); return true; }
      }
      const m = mediaFail(400, "MEDIA_APPEND_UNSUPPORTED", "媒体工程不支持追加文本段落，请在剪辑台编辑或通过 media_apply_ops 提交提案");
      { sendJson(res, m.status, m.payload); return true; }
    }
    if (store.getSnapshotReadOnly().docs.find((d) => d.id === params!.docId)?.kind === "slide") {
      // Track 6 · a deck is a structured scene: Markdown append would corrupt it and bypass the review (any identity)
      if (resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg).untrusted) { sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能修改幻灯片" }); return true; }
      { sendJson(res, 400, { ok: false, code: "SLIDE_APPEND_UNSUPPORTED", error: "幻灯片不支持追加文本，请在幻灯片编辑器中编辑或通过 slide_apply_ops 提交提案" }); return true; }
    }
    const appended = crud.appendDocSection(params.docId!, {
      heading: String(body.heading ?? ""),
      content: String(body.content ?? ""),
      dedupeKey: typeof body.dedupeKey === "string" ? body.dedupeKey : undefined,
    });
    if (appended.ok && appended.doc && appended.appended) {
      void p2pMiniApp.sync.pushDocUpdate(appended.doc).catch(() => {});
    }
    { sendJson(res, 200, appended); return true; }
  }
  // Track 4 · board: land / discard AI ghost hunks. Identity from the request context only; doc-level write ACL
  // (bot limits included) before anything changes; a denial is an approval card, never a silent 403.
  if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/board/reviews/:reviewId"))) {
    const decision = body.decision === "accept" || body.decision === "reject" ? body.decision : null;
    if (!decision) { sendJson(res, 400, { ok: false, code: "BAD_REQUEST", error: "decision must be 'accept' or 'reject'" }); return true; }
    // explicit scope only: `scope: "all"` or a non-empty list of string hunk ids (never filtered down / defaulted)
    let scope: "all" | string[];
    if (body.scope === "all" && body.hunkIds === undefined) scope = "all";
    else if (
      body.scope === undefined &&
      Array.isArray(body.hunkIds) &&
      body.hunkIds.length > 0 &&
      body.hunkIds.length <= 500 &&
      body.hunkIds.every((x: unknown) => typeof x === "string")
    ) scope = body.hunkIds as string[];
    else { sendJson(res, 400, { ok: false, code: "BAD_REQUEST", error: '需要 scope: "all" 或非空的 hunkIds 列表' }); return true; }
    const actor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
    const decided = decideBoardReviewChecked(store, actor, { reviewId: params.reviewId!, docId: params.docId!, decision, scope });
    if (decided.doc) void p2pMiniApp.sync.pushDocUpdate(decided.doc).catch(() => {});
    { sendJson(res, decided.status, decided.payload); return true; }
  }
  // Track 4 · board: mobile light annotation — append-only, author stamped server-side.
  if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/board/annotate"))) {
    const snapRO = store.getSnapshotReadOnly();
    const actor = resolveRequestActor(snapRO, req, url, remoteAccessCfg);
    if (actor.untrusted) { sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能标注白板" }); return true; }
    const boardDoc = snapRO.docs.find((d) => d.id === params!.docId);
    if (!boardDoc || boardDoc.kind !== "board") { sendJson(res, 404, { ok: false, code: "DOC_NOT_FOUND", error: `Board not found: ${params.docId}` }); return true; }
    const access = evaluateDocAccess(snapRO, boardDoc, actor, "write");
    if (!access.allowed) { sendJson(res, 200, requestDocApproval(store, boardDoc, actor, "write", access.reason)); return true; }
    const annotated = store.mutate("board_annotate", (snap) => {
      const d = snap.docs.find((x) => x.id === params!.docId)!;
      const out = appendBoardAnnotation(d, body.elements, actor.botId ? `${actor.id}:${actor.botId}` : actor.id);
      return out.ok ? { ...out, doc: structuredClone(d) } : out;
    });
    if (!annotated.ok) { sendJson(res, 400, { ...annotated, error: annotated.reason }); return true; }
    void p2pMiniApp.sync.pushDocUpdate(annotated.doc).catch(() => {});
    { sendJson(res, 200, { ok: true, added: annotated.added, updatedAt: annotated.doc.updatedAt }); return true; }
  }
  if (method === "PATCH" && (params = matchPath(pathname, "/api/docs/:docId"))) {
    // Track 8 · a media project is gated on the RAW request body (identity, write ACL + project policy, field
    // whitelist, valid v2 body) BEFORE any other track's transport-field stripping below: `docRev` /
    // `boardTombstones` / `boardBase` are forbidden fields there, so such a PATCH is refused as a whole.
    const patchTarget = store.getSnapshotReadOnly().docs.find((d) => d.id === params!.docId);
    if (patchTarget?.kind === "media") {
      const gate = mediaPatchGate(store, req, url, remoteAccessCfg, patchTarget, body);
      if (gate) { sendJson(res, gate.status, gate.payload); return true; }
    }
    // Track 6 · slide decks: the same raw-body gate (identity, write ACL + project policy, field whitelist incl.
    // other tracks' transport fields, strict canonical deck) before any stripping; nothing becomes / stops being a
    // slide deck through generic assignment
    if (patchTarget?.kind === "slide") {
      const gate = slidePatchGate(store, req, url, remoteAccessCfg, patchTarget, body);
      if (gate) { sendJson(res, gate.status, gate.payload); return true; }
    } else if (patchTarget && Object.prototype.hasOwnProperty.call(body, "kind") && body.kind === "slide") {
      const message = "文档不能通过通用接口转换为幻灯片";
      { sendJson(res, 400, { ok: false, code: "SLIDE_KIND_IMMUTABLE", message, error: message }); return true; }
    }
    delete body.docRev; // server-stamped transport field, never persisted
    // Track 4 · board: the caller is resolved from the request context (never from body.actorUserId / botId) and
    // checked against the doc ACL incl. bot limits before anything changes (denial = approval card). Canvas
    // carriers are sanitized strictly and merged per element against the client's base versions; AI ghosts stay
    // server-owned (client copies ignored).
    {
      const snapRO = store.getSnapshotReadOnly();
      const target = snapRO.docs.find((d) => d.id === params!.docId);
      const writesBoard = Object.prototype.hasOwnProperty.call(body, "boardNodes");
      delete body.boardTombstones; // delete records are server-owned (set by the board commit below)
      if (target && target.kind !== "board" && writesBoard) {
        { sendJson(res, 400, { ok: false, code: "BAD_BOARD", error: "只有白板可以写入 boardNodes" }); return true; }
      }
      // a doc never becomes a board (or stops being one) through generic assignment: checked before any ACL /
      // merge work, so nothing is written
      if (target && Object.prototype.hasOwnProperty.call(body, "kind") && body.kind !== target.kind && (body.kind === "board" || target.kind === "board")) {
        const error = target.kind === "board" ? "白板不能通过通用接口改为其他类型" : "文档不能通过通用接口转换为白板";
        { sendJson(res, 400, { ok: false, code: "BOARD_KIND_IMMUTABLE", error, message: error }); return true; }
      }
      if (target && target.kind === "board") {
        const gate = boardAccessGate(target, "write");
        if (gate) { sendJson(res, gate.status, gate.payload); return true; }
        // generic assignment on a board: only content-level fields; access (grants / visibility), ownership,
        // provenance and kind are never assignable here (share / transfer-owner have their own checked routes)
        for (const key of Object.keys(body)) if (!BOARD_PATCH_FIELDS.has(key)) delete body[key];
        const actor = resolveRequestActor(snapRO, req, url, remoteAccessCfg);
        body.actorUserId = actor.id;
        if (actor.botId) body.botId = actor.botId;
        else delete body.botId;
        if (writesBoard) {
          const merged = mergeClientBoardWrite(snapRO, target, body.boardNodes, body.boardBase);
          if (!merged.ok) { sendJson(res, 400, { ...merged, error: merged.reason }); return true; }
          body.boardNodes = merged.boardNodes;
          body.boardTombstones = merged.boardTombstones;
        }
      }
      delete body.boardBase; // transport-only (never persisted)
    }
    {
      // Track 5 · design / image-layer PATCH: the caller comes from the request context only (never from
      // body.actorUserId / botId); doc write ACL incl. bot limits before anything changes (denial = approval card)
      const snapRO = store.getSnapshotReadOnly();
      const target = snapRO.docs.find((d) => d.id === params!.docId);
      if (target && isDesignTarget(target)) {
        const actor = resolveRequestActor(snapRO, req, url, remoteAccessCfg);
        if (actor.untrusted) { sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能修改设计稿" }); return true; }
        const access = evaluateDocAccess(snapRO, target, actor, "write");
        if (!access.allowed) { sendJson(res, 200, { ...requestDocApproval(store, target, actor, "write", access.reason) }); return true; }
        body.actorUserId = actor.id;
        if (actor.botId) body.botId = actor.botId;
        else delete body.botId;
      }
    }
    if (patchTarget?.kind === "slide") {
      // Track 6 · (gated on the raw body above) the writer is the request identity, stamped by the server
      const actor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
      delete body.threadId;
      body.actorUserId = actor.id;
      if (actor.botId) body.botId = actor.botId;
      else delete body.botId;
    }
    if (patchTarget?.kind === "media") {
      // Track 8 · (gated on the raw body at the top of this route) the actor recorded with the change is the
      // request identity, stamped by the server
      const actor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
      delete body.threadId;
      body.actorUserId = actor.id;
      if (actor.botId) body.botId = actor.botId;
      else delete body.botId;
    }
    // Track 2 · the writer is the authenticated caller: a body actorUserId is replaced, never trusted (it could
    // borrow a friend's write grant); a bot session writes as the local user within its own call policy
    const patchSnap = store.getSnapshotReadOnly();
    const patchActor = resolveRequestActor(patchSnap, req, url, remoteAccessCfg);
    if (patchActor.untrusted) {
      const message = "需要手机配对令牌才能修改文档";
      { sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", message, error: message }, req); return true; }
    }
    const patchBody: Record<string, unknown> = { ...body, actorUserId: patchActor.id };
    if (patchActor.botId) {
      patchBody.botId = patchActor.botId;
      const target = patchSnap.docs.find((d) => d.id === params!.docId);
      const access = target ? evaluateDocAccess(patchSnap, target, patchActor, "write") : null;
      if (target && access && !access.allowed) { sendJson(res, 200, requestDocApproval(store, target, patchActor, "write", access.reason), req); return true; }
    }
    const patched = crud.patchDoc(params.docId!, patchBody as Parameters<typeof crud.patchDoc>[1]);
    // revision AFTER the write: covers this PATCH's own doc event (or the state the stale reply carries)
    const patchRev = store.vault?.getDocSeq();
    if ("doc" in patched && patched.doc) (patched as { doc: DocItem }).doc = withDocRev(patched.doc as DocItem, patchRev);
    if (patched.ok && "doc" in patched && patched.doc) {
      void p2pMiniApp.sync.pushDocUpdate(patched.doc).catch(() => {});
    }
    if (!patched.ok && "code" in patched && patched.code === "SHEET_CONFLICT") {
      { sendJson(res, 409, { ...patched, message: patched.reason, error: patched.reason }, req); return true; }
    }
    if (!patched.ok && "code" in patched && patched.code === "DIFF_STALE") {
      { sendJson(res, 409, { ...patched, message: patched.reason, error: patched.reason }); return true; }
    }
    if (!patched.ok && "code" in patched && patched.code === "BOARD_FIELD_FORBIDDEN") {
      { sendJson(res, 400, { ...patched, message: patched.reason, error: patched.reason }); return true; }
    }
    { sendJson(res, 200, patched); return true; }
  }
  if (method === "DELETE" && (params = matchPath(pathname, "/api/docs/:docId"))) {
    const docId = params.docId!;
    const deleteChildren =
      body.deleteChildren === true ||
      url.searchParams.get("deleteChildren") === "true" ||
      url.searchParams.get("deleteChildren") === "1";
    // Track 4 · board: a delete that removes or re-parents a board (directly or as a folder descendant) needs a
    // trusted caller with write access on every affected doc — same plan / guard as batch delete. Unpaired →
    // 401, denial → approval card; nothing is deleted.
    {
      const snapRO = store.getSnapshotReadOnly();
      const plan = planBatchDelete(snapRO.docs, [docId], deleteChildren);
      // Track 6 · slide decks: same trusted-caller + write ACL on every affected doc as boards
      const touchesBoard = snapRO.docs.some((d) => (d.kind === "board" || d.kind === "slide") && (plan.deleteIds.has(d.id) || plan.reparentIds.has(d.id)));
      if (touchesBoard) {
        const gate = authorizeBatchDelete(fcGuard, [docId], deleteChildren);
        if (!gate.ok) { sendJson(res, gate.status, gate.payload); return true; }
      }
    }
    const mediaGate = mediaDeleteGate(store, req, url, remoteAccessCfg, docId, deleteChildren);
    if (mediaGate) { sendJson(res, mediaGate.status, mediaGate.payload); return true; }
    const deleted = crud.deleteDoc(docId, { deleteChildren });
    if (deleted.ok) {
      const deletedAt = Date.now();
      for (const d of deleted.deletedDocs ?? (deleted.deletedDoc ? [deleted.deletedDoc] : [])) {
        p2pMiniApp.sync.recordDocTombstone(d.id, deletedAt);
        void p2pMiniApp.sync.pushDocDelete(d.id, d.projectId ?? null, deletedAt, d).catch(() => {});
      }
      for (const d of deleted.reparentedDocs ?? []) {
        void p2pMiniApp.sync.pushDocUpdate(d).catch(() => {});
      }
    }
    // replies never carry a board body (ids / metadata are enough for the client)
    const noBoardBody = <T extends DocItem | null | undefined>(d: T): T => (d && d.kind === "board" ? redactBoardDoc(d) : d);
    { sendJson(res, 200, {
      ...deleted,
      deletedDoc: noBoardBody(deleted.deletedDoc),
      deletedDocs: (deleted.deletedDocs ?? []).map(noBoardBody),
      reparentedDocs: (deleted.reparentedDocs ?? []).map(noBoardBody),
    }); return true; }
  }

  return false;
}

export async function handleDocsUploadRoutes(
  ctx: DocsCanvasRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
  body: Record<string, unknown>,
): Promise<boolean> {
  const { store, crud, p2pMiniApp, remoteAccessCfg, fcGuard } = ctx;
  void req;
  void url;
  void remoteAccessCfg;

  if (method === "POST" && pathname === "/api/docs/upload-local") {
    const rawFilePath = typeof body.filePath === "string" ? body.filePath.trim() : "";
    if (!rawFilePath) {
      sendJson(res, 400, { ok: false, error: "filePath is required" });
      return true;
    }
    const expandedPath = rawFilePath.startsWith("~/")
      ? path.join(os.homedir(), rawFilePath.slice(2))
      : rawFilePath;
    const resolvedPath = path.resolve(expandedPath);
    if (isLegacyWorkbenchPath(resolvedPath)) {
      sendJson(res, 422, legacyBlockedPayload(resolvedPath));
      return true;
    }
    const uploadGate = authorizeUploadLocal(
      fcGuard,
      resolvedPath,
      getAllowedFileRoots(store, { includeUserCommonDirs: true }),
      typeof body.approvedCardId === "string" && body.approvedCardId.trim() ? body.approvedCardId.trim() : null,
    );
    if (!uploadGate.ok) { sendJson(res, uploadGate.status, uploadGate.payload); return true; }
    if (!fs.existsSync(uploadGate.realPath) || !fs.statSync(uploadGate.realPath).isFile()) {
      sendJson(res, 404, { ok: false, error: `Local file not found: ${resolvedPath}` });
      return true;
    }
    // The approval (if any) is spent inside the doc transaction below: a failed copy or commit leaves the card
    // usable for a retry, and the attachment written by THIS request is removed again.
    const spend = uploadGate.spend;
    let copiedTo: string | null = null;
    const discardCopy = () => {
      if (copiedTo) fs.rmSync(copiedTo, { force: true });
      copiedTo = null;
    };
    const importFailed = (err: unknown) => {
      discardCopy();
      if (err instanceof ApprovalNoLongerValidError) {
        return sendJson(res, 409, { ok: false, code: err.code, message: err.message, error: err.message, actionCardId: spend?.cardId ?? null });
      }
      const message = `导入失败，未写入任何附件或文档：${err instanceof Error ? err.message : String(err)}`;
      return sendJson(res, 500, { ok: false, code: "UPLOAD_LOCAL_FAILED", message, error: message, ...(spend ? { actionCardId: spend.cardId } : {}) });
    };
    const baseName = path.basename(resolvedPath);
    const ext = path.extname(baseName).toLowerCase();
    let att: ReturnType<typeof saveUploadedAttachment>["attachment"];
    try {
      att = saveUploadedAttachment(
        store,
        { name: baseName, sourcePath: uploadGate.realPath },
        { onTargetPath: (p) => (copiedTo = p) },
      ).attachment;
    } catch (err) {
      { importFailed(err); return true; }
    }
    const customTitle = typeof body.title === "string" && body.title.trim() ? body.title.trim() : baseName;
    const category = typeof body.category === "string" && body.category.trim() ? body.category.trim() : undefined;
    const parentId = typeof body.parentId === "string" && body.parentId.trim() ? body.parentId.trim() : null;
    const isPdf = ext === ".pdf" || att.mimeType === "application/pdf";
    const now = Date.now();
    let doc: DocItem;
    try {
      doc = store.mutate("doc_uploaded_local", (snap) => {
        if (spend) spendBotOperationApproval(snap, spend.botId, spend.cardId, spend.operation);
        const nextDoc: DocItem = {
          id: makeId("doc"),
          title: customTitle,
          kind: isPdf ? "pdf" : "file",
          ownerId: snap.me.id,
          ownerName: snap.me.name,
          ownerNodeId: snap.me.irohNodeId || null,
          projectId: null,
          groupId: null,
          ...(category ? { category } : {}),
          parentId,
          visibility: "private",
          grants: [],
          content: att.textPreview ?? "",
          ...(isPdf
            ? {
                pdfUrl: att.url,
                pdfAttachmentId: att.id,
                pdfFileName: att.name,
                pdfSizeBytes: att.sizeBytes,
              }
            : {
                fileUrl: att.url,
                fileAttachmentId: att.id,
                fileName: att.name,
                fileSizeBytes: att.sizeBytes,
                fileMime: att.mimeType,
              }),
          createdBy: "bot",
          createdAt: now,
          updatedAt: now,
        };
        snap.docs.unshift(nextDoc);
        return structuredClone(nextDoc);
        });
    } catch (err) {
      { importFailed(err); return true; }
    }
    sendJson(res, 200, { ok: true, doc, attachment: att });
    return true;
  }

  return false;
}
