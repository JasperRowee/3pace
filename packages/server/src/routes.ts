import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzip as gzipCallback, gzipSync, inflateSync } from "node:zlib";

const gzipAsync = promisify(gzipCallback);
const execFileAsync = promisify(execFile);
const attachmentThumbInflight = new Map<string, Promise<string | null>>();
import type {
  AppBootstrapSnapshot,
  ReviewDiffItem,
  ActionCardPayload,
  DocItem,
  InboxItem,
  LiveTaskCardPayload,
  LiveTaskCardPhase,
  Message,
  MiniAppItem,
  ModuleRoutingRule,
  Project,
  RemoteDebugApprovalRule,
  RemoteDebugPolicy,
} from "@3pace/shared";
import { saveModelDomainPrefs, syncArtificialAnalysisScoreboard } from "./ai/aa-sync.ts";
import { authorizeSheetReviewDecision, evaluateDocAccess, projectSheetWriteGate, requestDocApproval, requestOwnerAction, resolveRequestActor, type VaultActor } from "./vault/doc-access.ts";
import { appendBoardAnnotation, applyMediaDocOps, decideMediaReview, decideSheetHunksBatch, mergeClientBoardWrite, parseMediaApplyOpsArgs } from "./tool-doc-ops.ts";
import { exportWorkbookXlsx, importWorkbookXlsx } from "./runtime/sheet/xlsx-exceljs.ts";
import { decideBoardReviewChecked, isBoardReview, parseGenericBoardDecision } from "./vault/board-decision.ts";
import { mediaManageDenial, mediaWriteDenial, requestMediaApproval } from "./vault/media-access.ts";
import {
  applyHunkDecisions,
  applyMediaOps,
  checkMediaContentIntegrity,
  checkMediaV2Submission,
  newMediaId,
  parseAttachmentSrc as parseAttachmentSrcShared,
  parseMediaContent,
  serializeMediaProject,
  type MediaAsset,
  type MediaOp,
  type MediaProjectV2,
} from "@3pace/shared";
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
} from "./runtime/media-director.ts";
import { decideReviewHunk } from "./vault/review-hunks.ts";
import { detectLocalModels, ensureOpenCodeHarnessOnDemand, saveAaApiKey } from "./ai/engines.ts";
import {
  type ModelLabArenaInput,
  clearBotCliSessions,
  getLocalBotRuntimeDebug,
  listActiveLocalBotProcesses,
  runModelLabArena,
  runSinglePrompt,
  sanitizeDebugLine,
  stopLocalBotTurn,
  activeRunRequester,
} from "./ai/runner.ts";
import { resolveAttachmentById, saveUploadedAttachment, serveAttachmentFile, serveDirectAttachmentFile } from "./attachments.ts";
import {
  clearOrCompactThread,
  deleteThreadMessage,
  dispatchBotToThread,
  executeGreenlightedPlanForBot,
  pickMessageForBot,
  postThreadMessage,
  pushMessageToP2pIfRegistered,
  registerP2pBotStatusPusher,
  registerP2pMessagePusher,
  registerP2pWakeupPusher,
  resolveActionCard,
  LocalReviewConflictError,
  ReviewDecisionError,
  resolveLocalCodeReview,
  resolveReviewDiff,
  retryOrEditThreadMessage,
  stopThreadAndClearQueues,
  unlockThreadOneShotGreenlight,
} from "./chat-engine.ts";
import { renderBotAvatarSvg } from "./avatar-svg.ts";
import { handleEntityMutations } from "./crud-handlers.ts";
import { checkProjectContentPolicy, createActionCardAndNeedsYou, makeId } from "./permissions.ts";
import { recordExportArtifact, removeExportArtifact } from "./runtime/pdf-export-access.ts";
import { resolveSafeBot } from "./crud-studio.ts";
import { publishBufferExclusive } from "./runtime/pdf-template-render.ts";
import { checkDesignIntegrity, isDesignContent, parseScene } from "@3pace/canvas-core";
import { decodeVp8l } from "./runtime/vp8l.ts";
import { decidePendingDesignHunks, editableImageMime, isDesignTarget } from "./tool-doc-ops.ts";
import {
  SLIDE_BATCH_LIMIT,
  SLIDE_PATCH_FIELDS,
  SLIDE_PATCH_IDENTITY_FIELDS,
  checkSlideContentSubmission,
  decidePendingSlideHunks,
  slideBatchAttachmentIds,
  slideDeckOf,
  slideExportAssets,
  slidePptxParts,
} from "./slide-doc-ops.ts";
import { isSlideContent, serializeDeck, type DesignAsset, type SlideDeck } from "@3pace/canvas-core";
import { MediaCheckpointUnavailableError, SlideCheckpointUnavailableError, SlideMigrationLossyError, type ThreePaceStore } from "./db.ts";
import { handleVaultRoute } from "./routes-vault.ts";
import { isLegacyWorkbenchPath, legacyBlockedPayload } from "./legacy-paths.ts";
import { isSensitivePathSegment } from "./sensitive-paths.ts";
import {
  attachmentRefFor,
  authorizeAttachmentRead,
  authorizeBatchDelete,
  planBatchDelete,
  inertFileHeaders,
  authorizeDocRead,
  authorizeUploadLocal,
  checkMountedFileRead,
  resolveMountedDirForListing,
  requireTrustedActor,
  requireTrustedReader,
  resolveAttachmentFileOnDisk,
  type GuardContext,
} from "./file-center-guards.ts";
import { ApprovalNoLongerValidError, requestBotWriteApproval, spendBotOperationApproval } from "./vault/doc-access.ts";
import {
  type ExportSelectionOptions,
  assertNotProtectedAppBundle,
  buildSelectiveRedactedExport,
  getFileGitDiff,
  readFileWithinBudget,
  resolveSafeMountedFile,
  scanMountedFolderTree,
} from "./fs-ops.ts";
import { getPublicCloudSyncConfig } from "./p2p/cloud-sync.ts";
import { type IrohP2pEngine, normalizeFriendInput } from "./p2p/iroh.ts";
import { type P2pSyncCoordinator, resolveAuthorizedDocFriendIds } from "./p2p/sync.ts";
import { handleComposioGetRoute, handleComposioMutationRoute } from "./routes-composio.ts";
import { handleExtendedGetRoute, handleExtendedMutationRoute } from "./routes-ext.ts";
import {
  composioToolkitsApiBase,
  getComposioStatus,
  loadComposioConfig,
  relayComposioMcp,
} from "./runtime/composio.ts";
import { buildHtmlEmailWithSignature, resolveEffectiveMailSignature } from "./runtime/mail-hub.ts";
import { pickCompletionBot, runInlineCompletion } from "./runtime/inline-complete.ts";
import { handleTerminalStreamRequest } from "./runtime/pty-stream.ts";
import {
  buildMiniAppSdkJs,
  handleMiniAppProxyRequest,
  matchMiniAppProxyPath,
  registerP2pAndMiniAppRoutes,
  renderMiniAppHtml,
} from "./routes-p2p-miniapp.ts";
import { handlePluginsI18nGetRoute, handlePluginsI18nMutationRoute } from "./routes-plugins-i18n.ts";
import { handleSettingsGetRoute, handleSettingsMutationRoute } from "./routes-settings.ts";
import { handleVoiceAndUpdaterGetRoute, handleVoiceAndUpdaterMutationRoute } from "./routes-voice-updater.ts";
import { createKernelBridge } from "./kernel-bridge.ts";
import { loadAssistantHeartbeatConfig, normalizeInboxItemBucket } from "./runtime/assistant-heartbeat.ts";
import { convertOfficeFileToHtml } from "./runtime/office-preview.ts";
import {
  ArchiveViewerError,
  inferMimeTypeFromPath,
  listZipEntries,
  readZipEntryBuffer,
  resolveDocAttachmentFilePath,
} from "./runtime/archive-viewer.ts";
import { getI18nState } from "./runtime/i18n-packs.ts";
import { listImPlugins } from "./runtime/im-plugins.ts";
import { exportDocToPdf, formatChromePdfDiagnostic, renderDocToPrintHtml, renderHtmlToPdfBuffer, TEMPLATE_EXPORT_CSP } from "./runtime/pdf-export.ts";
import { PdfExportRefusedError, exportPdfTemplateToPdf } from "./runtime/pdf-template-render.ts";
import { attachmentReadPolicy, attachmentRefsIn, authorizeArtifactDownload, authorizeDocExport, recordAttachmentSource } from "./runtime/pdf-export-access.ts";
import { openRegularFileSync } from "./runtime/open-regular-file.ts";
import { parseFontFamiliesFrom } from "@3pace/canvas-core";
import { getOrGenerateDocPdfThumbnail } from "./runtime/pdf-thumbnail.ts";
import { controlRealProcess, execRealProcessCommand } from "./runtime/process-runner.ts";
import {
  buildSheetTabFromParsed,
  encodeXlsx,
  extractSheetDataFromDoc,
  parseXlsxOrCsvPayload,
  writeZip,
} from "./runtime/xlsx-codec.ts";
import {
  listMobilePushDevices,
  notifyPairedMobiles,
  recordDesktopActivity,
  redactPushToken,
  registerMobilePushDevice,
  removeMobilePushDevice,
  unregisterMobilePushDevice,
} from "./runtime/push-notify.ts";
import {
  RemoteAccessManager,
  checkApiBearerAuth,
  extractValidRequestToken,
  isValidRemoteToken,
  type RemoteAccessConfig,
} from "./runtime/remote-access.ts";
import { MCP_SESSION_HEADER, resolveToolInvokeCaller } from "./runtime/mcp-session.ts";
import { RemoteControlManager } from "./runtime/remote-control.ts";
import { RemoteControlWsHub } from "./runtime/remote-control-ws.ts";
import { executeRoutineNow } from "./runtime/scheduler.ts";
import { controlThreadLoop } from "./runtime/loop-engine.ts";
import {
  handleWebhookEventTrigger,
  listEventTriggers,
  listScriptRoutines,
} from "./runtime/script-routines.ts";
import { cancelWakeup, createWakeup, fireWakeupNow, listWakeups } from "./runtime/wakeups.ts";
import { listWorkflowNetRuns, listWorkflowNets, resolveWorkflowNetGate } from "./runtime/workflow-net.ts";
import { getSystemPermissionsStatusAsync, requestMacPermission } from "./system-permissions.ts";
import {
  TOOL_DESCRIPTORS,
  type ToolInvokeInput,
  findActiveBubbleAnchorMessage,
  invokeBrowserToolAsync,
  invokeRegisteredTool,
  invokeRenderPdfTemplateAsync,
} from "./tool-registry.ts";

const ALLOWED_ORIGINS = new Set([
  "http://127.0.0.1:15300",
  "http://localhost:15300",
  "threepace-app://local",
  "capacitor://localhost",
  "ionic://localhost",
]);


export function applyCorsHeaders(
  req: IncomingMessage,
  res: ServerResponse,
  customDomain?: string | null,
): void {
  const origin = req.headers.origin;
  let customOrigin: string | null = null;
  if (customDomain && customDomain.trim()) {
    try {
      const normalized = /^https?:\/\//i.test(customDomain.trim())
        ? customDomain.trim()
        : `https://${customDomain.trim()}`;
      customOrigin = new URL(normalized).origin;
    } catch {
      customOrigin = null;
    }
  }
  if (
    origin &&
    (ALLOWED_ORIGINS.has(origin) ||
      (customOrigin && origin === customOrigin) ||
      /^threepace(?:-app)?:\/\//.test(origin) ||
      /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin) ||
      /^https?:\/\/(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+)(:\d+)?$/.test(
        origin,
      ) ||
      /^https?:\/\/[a-z0-9.-]+\.ts\.net(:\d+)?$/i.test(origin))
  ) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  } else {
    res.setHeader("Access-Control-Allow-Origin", "http://127.0.0.1:15300");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, Accept, If-None-Match, X-ThreePace-Device-Id",
  );
  res.setHeader("Access-Control-Expose-Headers", "ETag");
  res.setHeader("Access-Control-Allow-Credentials", "true");
}

const GZIP_MIN_BYTES = 4096;
const resAcceptsGzipMap = new WeakMap<ServerResponse, boolean>();

/** Fields a generic PATCH may assign on a board (plus `boardBase`, transport-only). */
const BOARD_PATCH_FIELDS = new Set(["title", "category", "parentId", "boardNodes", "boardBase"]);
/** Never taken from a board create body: ownership, provenance and delete records are server-decided. */
const BOARD_CREATE_SERVER_FIELDS = [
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
function redactBoardDoc<T extends Partial<DocItem>>(doc: T): T {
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

/**
 * Track 5 · the server revision of a serialized doc: the vault's monotonic doc event sequence, read BEFORE the doc
 * is read (a lower bound of the state served), so bodies can be ordered independently of the wall clock.
 */
function withDocRev<T extends DocItem | Record<string, unknown>>(doc: T, rev: number | undefined): T {
  return rev === undefined ? doc : ({ ...doc, docRev: rev } as T);
}

function appendVaryHeader(res: ServerResponse, token: string): void {
  const existing = res.getHeader("Vary");
  if (!existing) {
    res.setHeader("Vary", token);
    return;
  }
  const existingStr = Array.isArray(existing) ? existing.join(", ") : String(existing);
  const parts = existingStr
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.some((p) => p.toLowerCase() === token.toLowerCase())) {
    parts.push(token);
    res.setHeader("Vary", parts.join(", "));
  }
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  req?: IncomingMessage,
  forceGzip?: boolean,
): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (!res.getHeader("Cache-Control")) {
    res.setHeader("Cache-Control", "no-store");
  }
  const json = JSON.stringify(payload);
  const acceptEncoding = req?.headers["accept-encoding"];
  const acceptsGzip =
    (typeof acceptEncoding === "string" && /\bgzip\b/i.test(acceptEncoding)) ||
    resAcceptsGzipMap.get(res) === true;
  const buf = Buffer.from(json, "utf8");
  if (acceptsGzip && (forceGzip || buf.byteLength > GZIP_MIN_BYTES)) {
    const compressed = gzipSync(buf, { level: 6 });
    res.setHeader("Content-Encoding", "gzip");
    appendVaryHeader(res, "Accept-Encoding");
    res.setHeader("Content-Length", String(compressed.byteLength));
    res.end(compressed);
    return;
  }
  res.end(buf);
}

async function sendJsonAsync(
  res: ServerResponse,
  status: number,
  payload: unknown,
  req?: IncomingMessage,
  forceGzip?: boolean,
  gzipLevel = 6,
): Promise<void> {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (!res.getHeader("Cache-Control")) {
    res.setHeader("Cache-Control", "no-store");
  }
  const json = JSON.stringify(payload);
  const acceptEncoding = req?.headers["accept-encoding"];
  const acceptsGzip =
    (typeof acceptEncoding === "string" && /\bgzip\b/i.test(acceptEncoding)) ||
    resAcceptsGzipMap.get(res) === true;
  const buf = Buffer.from(json, "utf8");
  if (acceptsGzip && (forceGzip || buf.byteLength > GZIP_MIN_BYTES)) {
    const compressed = await gzipAsync(buf, { level: gzipLevel });
    res.setHeader("Content-Encoding", "gzip");
    appendVaryHeader(res, "Accept-Encoding");
    res.setHeader("Content-Length", String(compressed.byteLength));
    res.end(compressed);
    return;
  }
  res.setHeader("Content-Length", String(buf.byteLength));
  res.end(buf);
}

async function executeComposioMailTool(
  store: ThreePaceStore,
  appSlug: string,
  toolSlug: string,
  toolArgs: Record<string, unknown>,
  preferredAccountId?: string,
): Promise<{ ok: boolean; connected: boolean; data?: unknown; error?: string }> {
  const TIMEOUT_MS = 8_000;
  const status = await Promise.race([
    getComposioStatus(store),
    new Promise<null>((resolve) => {
      const t = setTimeout(() => resolve(null), TIMEOUT_MS);
      t.unref?.();
    }),
  ]);
  if (!status || !status.configured) {
    return { ok: false, connected: false, error: `Composio 未配置，无法调用 ${appSlug}` };
  }
  const targetApp = status.apps.find((a) => a.slug === appSlug);
  if (!targetApp || !targetApp.connected) {
    return { ok: false, connected: false, error: `Composio ${appSlug} 未连接，请先在「连接应用」中授权 ${appSlug}` };
  }

  const cfg = loadComposioConfig(store);
  const apiKey = cfg.apiKey?.trim() || process.env.COMPOSIO_API_KEY?.trim() || "";
  const activeAcc =
    (preferredAccountId
      ? targetApp.accounts.find(
          (a) => a.id === preferredAccountId || a.connectedAccountId === preferredAccountId,
        )
      : undefined) ??
    targetApp.accounts.find((a) => a.status === "connected") ??
    targetApp.accounts[0];
  const userId = activeAcc?.userId || cfg.userId;
  const connectedAccountId = activeAcc?.connectedAccountId || undefined;

  let lastError = "";
  if (apiKey) {
    try {
      const executeUrl = `${composioToolkitsApiBase()}/tools/execute/${encodeURIComponent(toolSlug)}`;
      const res = await fetch(executeUrl, {
        method: "POST",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "x-api-key": apiKey,
        },
        body: JSON.stringify({
          user_id: userId,
          ...(connectedAccountId ? { connected_account_id: connectedAccountId } : {}),
          arguments: toolArgs,
        }),
      });
      const text = await res.text();
      let parsed: unknown = {};
      if (text.trim()) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = { raw: text.slice(0, 300) };
        }
      }
      if (res.ok) {
        const obj = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
        if (obj?.successful === false || (typeof obj?.error === "string" && obj.error.trim())) {
          lastError = String(obj.error ?? `Composio ${appSlug} tool returned unsuccessful`);
        } else {
          return { ok: true, connected: true, data: parsed };
        }
      } else {
        lastError = `HTTP ${res.status}`;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  try {
    const rpcRes = await Promise.race([
      relayComposioMcp(store, {
        jsonrpc: "2.0",
        id: `sig_${toolSlug}_${Date.now()}`,
        method: "tools/call",
        params: {
          name: toolSlug,
          arguments: toolArgs,
        },
      }),
      new Promise<never>((_, reject) => {
        const t = setTimeout(() => reject(new Error("Composio MCP timeout")), TIMEOUT_MS);
        t.unref?.();
      }),
    ]);
    const rpcObj = rpcRes && typeof rpcRes === "object" ? (rpcRes as Record<string, unknown>) : null;
    if (rpcObj?.error) {
      const errDetail =
        typeof rpcObj.error === "string"
          ? rpcObj.error
          : typeof (rpcObj.error as Record<string, unknown>).message === "string"
            ? String((rpcObj.error as Record<string, unknown>).message)
            : "MCP tool error";
      return { ok: false, connected: true, error: errDetail };
    }
    return { ok: true, connected: true, data: rpcRes };
  } catch (err) {
    const mcpErr = err instanceof Error ? err.message : String(err);
    return { ok: false, connected: true, error: lastError || mcpErr };
  }
}

function extractComposioSentMessageId(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;
  const candidates = [
    obj.messageId,
    obj.message_id,
    obj.id,
    (obj.data as Record<string, unknown> | undefined)?.messageId,
    (obj.data as Record<string, unknown> | undefined)?.message_id,
    (obj.data as Record<string, unknown> | undefined)?.id,
    (obj.result as Record<string, unknown> | undefined)?.id,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
  }
  return null;
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function matchPath(pathname: string, pattern: string): Record<string, string> | null {
  const pathParts = pathname.split("/").filter(Boolean);
  const patParts = pattern.split("/").filter(Boolean);
  if (pathParts.length !== patParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < patParts.length; i++) {
    const pat = patParts[i]!;
    const seg = pathParts[i]!;
    if (pat.startsWith(":")) {
      params[pat.slice(1)] = decodeURIComponent(seg);
    } else if (pat !== seg) {
      return null;
    }
  }
  return params;
}

const ROUTES_DIRNAME = path.dirname(fileURLToPath(import.meta.url));

function resolveBuiltinMiniAppsDir(): string {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    resourcesPath ? path.join(resourcesPath, "builtin-miniapps") : null,
    path.join(process.cwd(), "packages/server/builtin-miniapps"),
    path.resolve(ROUTES_DIRNAME, "../builtin-miniapps"),
    path.resolve(ROUTES_DIRNAME, "../../builtin-miniapps"),
  ].filter((p): p is string => Boolean(p));

  for (const dir of candidates) {
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        return dir;
      }
    } catch {
      // ignore stat errors
    }
  }
  return path.join(process.cwd(), "packages/server/builtin-miniapps");
}

function sanitizeMiniAppSlug(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("..") || !/^[a-zA-Z0-9._-]+$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function readMiniAppStorageFile(dataDir: string, safeSlug: string): Record<string, unknown> {
  const filePath = path.join(dataDir, "miniapp-storage", `${safeSlug}.json`);
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function writeMiniAppStorageFile(dataDir: string, safeSlug: string, data: Record<string, unknown>): void {
  const dir = path.join(dataDir, "miniapp-storage");
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${safeSlug}.json`);
  const tmpPath = path.join(dir, `.${safeSlug}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmpPath, filePath);
}

function buildThreePaceAppOsSdkScript(slug: string): string {
  const safeSlugJson = JSON.stringify(slug);
  return `<script>(function(){
if(window.threePaceApp)return;
var SLUG=${safeSlugJson};
var qsToken=(function(){try{return new URLSearchParams(window.location.search).get("token")||"";}catch(_){return "";}})();
function req(method,path,body){
  var headers={};
  if(body!==undefined)headers["Content-Type"]="application/json";
  if(qsToken)headers["Authorization"]="Bearer "+qsToken;
  return fetch(path,{method:method,headers:headers,body:body!==undefined?JSON.stringify(body):undefined}).then(function(r){
    return r.text().then(function(t){
      var d={};
      try{d=t?JSON.parse(t):{};}catch(_){d={ok:r.ok,raw:t};}
      if(!r.ok)throw new Error((d&&(d.error||d.message))||("HTTP "+r.status));
      return d;
    });
  });
}
window.threePaceApp={
  slug:SLUG,
  ai:{
    run:function(opts){return req("POST","/api/miniapp-sdk/ai-run",Object.assign({hidden:true},opts||{}));}
  },
  bots:{
    list:function(){return req("GET","/api/bootstrap?slim=1").then(function(d){return (d&&d.bots)||[];});},
    ask:function(botId,prompt){return req("POST","/api/miniapp-sdk/bots/ask",{botId:botId,prompt:prompt});}
  },
  storage:{
    get:function(key){
      return req("GET","/api/miniapp-sdk/storage/"+encodeURIComponent(SLUG)).then(function(d){
        var data=(d&&d.data)||{};
        return key===undefined?data:data[key];
      });
    },
    set:function(keyOrObj,val){
      var patch={};
      if(typeof keyOrObj==="string"){patch[keyOrObj]=val;}
      else if(keyOrObj&&typeof keyOrObj==="object"&&!Array.isArray(keyOrObj)){patch=keyOrObj;}
      return req("POST","/api/miniapp-sdk/storage/"+encodeURIComponent(SLUG),{patch:patch}).then(function(d){return (d&&d.data)||{};});
    }
  },
  inbox:{
    push:function(payload){return req("POST","/api/inbox/push",Object.assign({appSlug:SLUG},payload||{}));}
  },
  docs:{
    list:function(){return req("GET","/api/bootstrap?slim=1").then(function(d){return (d&&d.docs)||[];});},
    read:function(docId){return req("GET","/api/bootstrap?slim=1").then(function(d){var docs=(d&&d.docs)||[];return docs.find(function(x){return x.id===docId;})||null;});},
    create:function(payload){return req("POST","/api/docs",payload||{});},
    uploadLocal:function(payload){return req("POST","/api/docs/upload-local",payload||{});}
  },
  notify:function(payload){
    var p=typeof payload==="string"?{title:SLUG,summary:payload}:(payload||{});
    return req("POST","/api/inbox/push",Object.assign({appSlug:SLUG},p));
  },
  routines:{
    register:function(payload){return req("POST","/api/script-routines",payload||{});}
  },
  clipboard:{
    copyText:function(text){
      var s=String(text==null?"":text);
      if(navigator.clipboard&&typeof navigator.clipboard.writeText==="function"){
        return navigator.clipboard.writeText(s).then(function(){return true;});
      }
      try{
        var ta=document.createElement("textarea");
        ta.value=s;
        ta.style.position="fixed";
        ta.style.opacity="0";
        document.body.appendChild(ta);
        ta.select();
        var ok=document.execCommand("copy");
        document.body.removeChild(ta);
        return Promise.resolve(Boolean(ok));
      }catch(_){return Promise.resolve(false);}
    }
  }
};
})();</script>`;
}

export type ThreePaceRequestHandler = ((req: IncomingMessage, res: ServerResponse) => Promise<void>) & {
  handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean;
  closeWs: () => void;
};

export function createRequestHandler(
  store: ThreePaceStore,
  getPort: () => number,
  p2pEngine?: IrohP2pEngine,
  remoteAccess?: RemoteAccessManager,
): ThreePaceRequestHandler {
  const crud = handleEntityMutations(store);
  const p2pMiniApp = registerP2pAndMiniAppRoutes(null, { store, p2p: p2pEngine });
  const remoteAccessMgr = remoteAccess ?? new RemoteAccessManager(store.dataDir, getPort, { autoStart: false });
  const remoteControlMgr = new RemoteControlManager();
  p2pMiniApp.sync.setRemoteControlManager(remoteControlMgr);
  const remoteControlWsHub = new RemoteControlWsHub({
    dataDir: store.dataDir,
    remoteAccessMgr,
    remoteControlMgr,
    p2pSync: p2pMiniApp.sync,
  });
  remoteAccessMgr.onStop(() => {
    remoteControlWsHub.closeAll();
    remoteControlMgr.stop();
  });
  p2pMiniApp.sync.startBackgroundPullSync();
  registerP2pMessagePusher(store, (threadId, message) => p2pMiniApp.sync.pushMessageToPeers(threadId, message));
  registerP2pBotStatusPusher(store, (payload) => p2pMiniApp.sync.pushBotTurnStatus(payload));
  registerP2pWakeupPusher(store, (payload) => p2pMiniApp.sync.pushSilentWakeup(payload));
  const kernelBridge = createKernelBridge(store, {
    redactSnapshot: (payload, req, url) => {
      const snap = store.getSnapshotReadOnly();
      const cfg = remoteAccessMgr.getConfig();
      const actor = resolveRequestActor(snap, req, url, cfg);
      const afterBoards = redactBoardsInPayload(payload as never, unreadableBoardIds(snap, actor));
      const afterDesigns = redactDesignsInPayload(afterBoards, unreadableDesignIds(snap, actor));
      return redactMediaForCaller(
        afterDesigns as never,
        mediaReadScope(store, req, url, cfg),
      ) as typeof payload;
    },
  });

  interface SlimBootstrapCacheEntry {
    revision: number;
    expiresAt: number;
    jsonBuf: Buffer;
    gzipBuf: Buffer;
  }
  const SLIM_BOOTSTRAP_CACHE_TTL_MS = 1000;
  let storeRevision = 0;
  let slimBootstrapCache: SlimBootstrapCacheEntry | null = null;
  let slimBootstrapInflight: Promise<SlimBootstrapCacheEntry> | null = null;
  store.subscribe(() => {
    storeRevision += 1;
    slimBootstrapCache = null;
  });

  const requestHandler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const reqAcceptEncoding = req.headers["accept-encoding"];
    if (typeof reqAcceptEncoding === "string" && /\bgzip\b/i.test(reqAcceptEncoding)) {
      resAcceptsGzipMap.set(res, true);
    }
    const remoteAccessCfg = remoteAccessMgr.getConfig();
    applyCorsHeaders(req, res, remoteAccessCfg.customDomain);
    const method = (req.method || "GET").toUpperCase();
    if (method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    const url = new URL(req.url || "/", "http://127.0.0.1");
    const { pathname } = url;
    const fcGuard: GuardContext = { store, req, url, remoteAccess: remoteAccessCfg };
    /**
     * Track 4 · board read / write gate for the generic doc routes: caller from the request context only (loopback,
     * pair token or signed MCP session), doc ACL incl. bot read / write limits. Null = allowed.
     */
    const boardAccessGate = (doc: DocItem, level: "read" | "write"): { status: number; payload: Record<string, unknown> } | null => {
      const snapRO = store.getSnapshotReadOnly();
      const actor = resolveRequestActor(snapRO, req, url, remoteAccessCfg);
      if (actor.untrusted) return { status: 401, payload: { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能访问白板" } };
      const access = evaluateDocAccess(snapRO, doc, actor, level);
      if (access.allowed) return null;
      return { status: 200, payload: { ...requestDocApproval(store, doc, actor, level, access.reason) } };
    };

    /**
     * Owner-only doc changes (share settings, ownership): caller from the request context only. Unpaired → 401;
     * a bot session never changes access (informational card for the person). Null = continue to the
     * resource-level owner / admin check of the CRUD layer (with the request identity).
     */
    const ownerActionGate = (docId: string, what: string): { status: number; payload: Record<string, unknown> } | null => {
      const snapRO = store.getSnapshotReadOnly();
      const actor = resolveRequestActor(snapRO, req, url, remoteAccessCfg);
      if (actor.untrusted) return { status: 401, payload: { ok: false, code: "PAIRING_REQUIRED", error: `需要配对令牌才能${what}` } };
      const doc = snapRO.docs.find((d) => d.id === docId);
      if (doc && actor.botId) return { status: 200, payload: { ...requestOwnerAction(store, doc, actor, what) } };
      return null;
    };

    // Public/token-matched Webhook Event Trigger receiver (authenticated via EventTriggerRule.matchFilter)
    if (method === "POST") {
      const webhookParams = matchPath(pathname, "/api/triggers/webhook/:id");
      if (webhookParams?.id) {
        try {
          const webhookBody = await readJsonBody(req);
          const headerToken =
            (typeof req.headers["x-webhook-token"] === "string" ? req.headers["x-webhook-token"] : "") ||
            (typeof req.headers["x-trigger-token"] === "string" ? req.headers["x-trigger-token"] : "") ||
            (typeof req.headers.authorization === "string" && req.headers.authorization.startsWith("Bearer ")
              ? req.headers.authorization.slice(7)
              : "");
          const providedToken = url.searchParams.get("token") || headerToken || null;
          const out = handleWebhookEventTrigger(store, webhookParams.id, {
            providedToken,
            payload: webhookBody,
          });
          sendJson(res, out.status ?? (out.ok ? 200 : 400), out);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          sendJson(res, 500, { ok: false, error: message });
        }
        return;
      }
    }

    const authCheck = checkApiBearerAuth(req, url, remoteAccessCfg);
    if (!authCheck.allowed) {
      sendJson(res, authCheck.status ?? 401, {
        error: authCheck.error ?? "unauthorized",
        message: authCheck.message ?? "需要手机配对令牌",
      });
      return;
    }
    remoteAccessMgr.touchAuthenticatedDevice(req, url);

    try {
      if (method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          service: "@3pace/server",
          port: getPort(),
          dataDir: store.dataDir,
          journalMode: store.getJournalMode(),
          devCockpit: (process.env.THREE_PACE_MODE ?? "").trim().toLowerCase() === "dev",
          at: Date.now(),
        });
        return;
      }

      if (method === "GET" && pathname === "/api/avatar.svg") {
        res.statusCode = 200;
        res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
        res.setHeader("Cache-Control", "public, max-age=86400");
        res.end(renderBotAvatarSvg(url.searchParams));
        return;
      }

      if (method === "GET" && (pathname === "/api/bootstrap" || pathname === "/api/snapshot")) {
        const isSlim = url.searchParams.get("slim") === "1" || url.searchParams.get("slim") === "true";

        if (isSlim) {
          const nowMs = Date.now();
          let entry: SlimBootstrapCacheEntry;
          if (
            slimBootstrapCache &&
            slimBootstrapCache.revision === storeRevision &&
            nowMs < slimBootstrapCache.expiresAt
          ) {
            entry = slimBootstrapCache;
          } else {
            if (!slimBootstrapInflight) {
              const revAtStart = storeRevision;
              const buildPromise = (async (): Promise<SlimBootstrapCacheEntry> => {
                const i18nState = getI18nState(store.dataDir);
                const rawSnap = store.getSnapshot();
                const allWorkflowNetRuns = listWorkflowNetRuns(store);
                const topThreadIds = new Set(
                  [...rawSnap.threads]
                    .sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0))
                    .slice(0, 10)
                    .map((t) => t.id),
                );
                const isStreamingMsg = (m: unknown): boolean =>
                  Boolean(m && typeof m === "object" && (m as { streaming?: boolean }).streaming === true);
                const SLIM_MAX_MESSAGES_PER_THREAD = 15;
                const slimMessagesByThread: typeof rawSnap.messagesByThread = {};
                for (const [threadId, msgs] of Object.entries(rawSnap.messagesByThread)) {
                  if (topThreadIds.has(threadId)) {
                    const recent = msgs.slice(-SLIM_MAX_MESSAGES_PER_THREAD);
                    const recentIds = new Set(recent.map((m) => m.id));
                    const extraStreaming = msgs.filter((m) => isStreamingMsg(m) && !recentIds.has(m.id));
                    slimMessagesByThread[threadId] = extraStreaming.length > 0 ? [...extraStreaming, ...recent] : recent;
                  } else {
                    slimMessagesByThread[threadId] = msgs.filter((m) => isStreamingMsg(m));
                  }
                }
                const slimSkills = (rawSnap.skills ?? []).map((sk) => ({
                  id: sk.id,
                  name: sk.name,
                  slug: sk.slug,
                  description: sk.description,
                  version: sk.version,
                  author: sk.author,
                  category: sk.category ?? null,
                  installed: sk.installed,
                  ...(sk.isSuperpowerPreset !== undefined ? { isSuperpowerPreset: sk.isSuperpowerPreset } : {}),
                  updatedAt: sk.updatedAt,
                  contentMd: "",
                }));
                const slimBots = (rawSnap.bots ?? []).map((b) => ({
                  ...b,
                  systemPrompt: "",
                  memoryGeneral: "",
                  memoryOwnerPrivate: "",
                }));
                const slimTaskLines = [...(rawSnap.taskLines ?? [])]
                  .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
                  .slice(0, 20);
                const slimMiniApps = (rawSnap.miniApps ?? []).map((app) => ({
                  ...app,
                  stateData: undefined,
                  htmlContent: app.htmlContent ? "<!--slim-->" : undefined,
                }));
                const slimProjects = (rawSnap.projects ?? []).map((proj) => ({
                  ...proj,
                  sharedMarkdown: "",
                }));
const toSlimDoc = (doc: DocItem): DocItem => {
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
  } as DocItem;
};

const slimDocs = (rawSnap.docs ?? []).map(toSlimDoc);
                const slimInbox = (rawSnap.inbox ?? []).map((item) => {
                  const rec = item as InboxItem & { body?: string };
                  if (typeof rec.body === "string" && rec.body.length > 600) {
                    return { ...rec, body: rec.body.slice(0, 600) };
                  }
                  return item;
                });
                const workflowNetRunsPayload = [...allWorkflowNetRuns]
                  .sort((a, b) => (b.updatedAt ?? b.startedAt ?? 0) - (a.updatedAt ?? a.startedAt ?? 0))
                  .slice(0, 10)
                  .map((run) => {
                    const r = run as typeof run & Record<string, unknown>;
                    const compactNodeStates: Record<
                      string,
                      { status: string; error?: string; startedAt?: number; finishedAt?: number }
                    > = {};
                    if (run.nodeStates && typeof run.nodeStates === "object") {
                      for (const [nodeId, st] of Object.entries(run.nodeStates)) {
                        if (!st) continue;
                        compactNodeStates[nodeId] = {
                          status: st.status,
                          ...(st.error ? { error: String(st.error).slice(0, 300) } : {}),
                          ...(st.startedAt !== undefined ? { startedAt: st.startedAt } : {}),
                          ...(st.finishedAt !== undefined ? { finishedAt: st.finishedAt } : {}),
                        };
                      }
                    }
                    return {
                      id: run.id,
                      netId: run.netId,
                      netName: run.netName,
                      threadId: run.threadId,
                      kind: run.kind,
                      status: run.status,
                      ...(run.currentNodeId !== undefined ? { currentNodeId: run.currentNodeId } : {}),
                      ...(r.currentNodeIds !== undefined ? { currentNodeIds: r.currentNodeIds } : {}),
                      ...(run.pendingGateCardId !== undefined ? { pendingGateCardId: run.pendingGateCardId } : {}),
                      ...(r.error !== undefined ? { error: r.error } : {}),
                      nodeStates: compactNodeStates,
                      startedAt: run.startedAt,
                      ...(run.finishedAt !== undefined ? { finishedAt: run.finishedAt } : {}),
                      updatedAt: run.updatedAt,
                    };
                  });
                const payload = {
                  ...rawSnap,
                  messagesByThread: slimMessagesByThread,
                  skills: slimSkills,
                  bots: slimBots,
                  taskLines: slimTaskLines,
                  miniApps: slimMiniApps,
                  projects: slimProjects,
                  docs: slimDocs,
                  inbox: slimInbox,
                  locale: i18nState.locale,
                  languagePacks: i18nState.packs,
                  assistantHeartbeat: loadAssistantHeartbeatConfig(store.dataDir),
                  imPlugins: listImPlugins(store.dataDir),
                  scriptRoutines: listScriptRoutines(store),
                  eventTriggers: listEventTriggers(store),
                  cloudSync: getPublicCloudSyncConfig(store),
                  workflowNets: listWorkflowNets(store),
                  workflowNetRuns: workflowNetRunsPayload,
                };
                const jsonBuf = Buffer.from(JSON.stringify(payload), "utf8");
                const gzipBuf = await gzipAsync(jsonBuf, { level: 1 });
                const built: SlimBootstrapCacheEntry = {
                  revision: revAtStart,
                  expiresAt: Date.now() + SLIM_BOOTSTRAP_CACHE_TTL_MS,
                  jsonBuf,
                  gzipBuf,
                };
                if (storeRevision === revAtStart) {
                  slimBootstrapCache = built;
                }
                return built;
              })();
              slimBootstrapInflight = buildPromise;
              try {
                entry = await buildPromise;
              } finally {
                if (slimBootstrapInflight === buildPromise) {
                  slimBootstrapInflight = null;
                }
              }
            } else {
              entry = await slimBootstrapInflight;
            }
          }

          // Track 4 board + Track 5 design read ACL: the shared slim cache holds the owner view; a caller who may not
          // read some boards / designs gets a per-request filtered copy (never cached, never the cached ETag)
          const slimActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
          const slimBoardHidden = unreadableBoardIds(store.getSnapshotReadOnly(), slimActor);
          const slimDesignHidden = unreadableDesignIds(store.getSnapshotReadOnly(), slimActor);
          // Track 8 · media bodies / AI review texts only for callers that may read them (the shared cache is the
          // local owner's view; anyone else gets a per-request redacted copy, never cached)
          const slimScope = mediaReadScope(store, req, url, remoteAccessCfg);
          if (slimBoardHidden || slimDesignHidden || slimScope) {
            const full = JSON.parse(entry.jsonBuf.toString("utf8")) as { docs?: DocItem[]; reviewDiffs?: ReviewDiffItem[] };
            const boardDesignFiltered = redactDesignsInPayload(redactBoardsInPayload(full, slimBoardHidden), slimDesignHidden);
            const scopedDocs = (store.getSnapshotReadOnly().docs ?? []) as DocItem[];
            res.setHeader("Cache-Control", "no-store");
            await sendJsonAsync(res, 200, redactMediaForCaller(boardDesignFiltered, slimScope, scopedDocs), req, true);
            return;
          }

          const etag = `W/"slim-${entry.revision}"`;
          const ifNoneMatch = req.headers["if-none-match"];
          if (
            typeof ifNoneMatch === "string" &&
            ifNoneMatch.split(",").some((token) => token.trim() === etag)
          ) {
            res.statusCode = 304;
            res.setHeader("ETag", etag);
            res.setHeader("Cache-Control", "no-cache");
            res.end();
            return;
          }

          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.setHeader("ETag", etag);
          if (!res.getHeader("Cache-Control")) {
            res.setHeader("Cache-Control", "no-cache");
          }
          const acceptEncoding = req.headers["accept-encoding"];
          const acceptsGzip =
            (typeof acceptEncoding === "string" && /\bgzip\b/i.test(acceptEncoding)) ||
            resAcceptsGzipMap.get(res) === true;
          if (acceptsGzip) {
            res.setHeader("Content-Encoding", "gzip");
            appendVaryHeader(res, "Accept-Encoding");
            res.setHeader("Content-Length", String(entry.gzipBuf.byteLength));
            res.end(entry.gzipBuf);
          } else {
            res.setHeader("Content-Length", String(entry.jsonBuf.byteLength));
            res.end(entry.jsonBuf);
          }
          return;
        }

        const i18nState = getI18nState(store.dataDir);
        // Track 5 · revision first (lower bound), then the snapshot filtered by the board (Track 4) and design read ACLs
        const bootRev = store.vault?.getDocSeq();
        const bootActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
        const unfiltered = redactBoardsInPayload(store.getSnapshot(), unreadableBoardIds(store.getSnapshotReadOnly(), bootActor));
        const filteredSnap = redactDesignsInPayload(unfiltered, unreadableDesignIds(store.getSnapshotReadOnly(), bootActor));
        // Track 8 · media bodies / reviews redacted for callers that may not read them
        const rawSnap = redactMediaForCaller({ ...filteredSnap, docs: (filteredSnap.docs ?? []).map((d) => withDocRev(d, bootRev)) }, mediaReadScope(store, req, url, remoteAccessCfg));
        const allWorkflowNetRuns = listWorkflowNetRuns(store);
        const compactWorkflowNetRuns = [...allWorkflowNetRuns]
          .sort((a, b) => (b.updatedAt ?? b.startedAt ?? 0) - (a.updatedAt ?? a.startedAt ?? 0))
          .slice(0, 15)
          .map((run) => {
            const r = run as typeof run & Record<string, unknown>;
            const compactNodeStates: Record<
              string,
              { status: string; error?: string; startedAt?: number; finishedAt?: number }
            > = {};
            if (run.nodeStates && typeof run.nodeStates === "object") {
              for (const [nodeId, st] of Object.entries(run.nodeStates)) {
                if (!st) continue;
                compactNodeStates[nodeId] = {
                  status: st.status,
                  ...(st.error ? { error: String(st.error).slice(0, 300) } : {}),
                  ...(st.startedAt !== undefined ? { startedAt: st.startedAt } : {}),
                  ...(st.finishedAt !== undefined ? { finishedAt: st.finishedAt } : {}),
                };
              }
            }
            return {
              id: run.id,
              netId: run.netId,
              netName: run.netName,
              threadId: run.threadId,
              kind: run.kind,
              status: run.status,
              ...(run.currentNodeId !== undefined ? { currentNodeId: run.currentNodeId } : {}),
              ...(r.currentNodeIds !== undefined ? { currentNodeIds: r.currentNodeIds } : {}),
              ...(run.pendingGateCardId !== undefined ? { pendingGateCardId: run.pendingGateCardId } : {}),
              ...(r.error !== undefined ? { error: r.error } : {}),
              nodeStates: compactNodeStates,
              startedAt: run.startedAt,
              ...(run.finishedAt !== undefined ? { finishedAt: run.finishedAt } : {}),
              updatedAt: run.updatedAt,
            };
          });
        const slimInbox = (rawSnap.inbox ?? []).map((item) => {
          const rec = item as InboxItem & { body?: string };
          if (typeof rec.body === "string" && rec.body.length > 600) {
            return { ...rec, body: rec.body.slice(0, 600) };
          }
          return item;
        });
        await sendJsonAsync(
          res,
          200,
          {
            ...rawSnap,
            inbox: slimInbox,
            locale: i18nState.locale,
            languagePacks: i18nState.packs,
            assistantHeartbeat: loadAssistantHeartbeatConfig(store.dataDir),
            imPlugins: listImPlugins(store.dataDir),
            scriptRoutines: listScriptRoutines(store),
            eventTriggers: listEventTriggers(store),
            cloudSync: getPublicCloudSyncConfig(store),
            workflowNets: listWorkflowNets(store),
            workflowNetRuns: compactWorkflowNetRuns,
          },
          req,
          true,
        );
        return;
      }

      if (method === "GET" && pathname === "/api/sync/delta") {
        const snap = store.getSnapshot();
        const serverAt = Date.now();
        const rawSince = url.searchParams.get("since");
        const parsedSince = rawSince !== null ? Number(rawSince) : NaN;
        const since =
          Number.isFinite(parsedSince) && parsedSince > 0
            ? parsedSince
            : serverAt - 24 * 3600_000;

        const DELTA_MAX_MESSAGES_PER_THREAD = 30;
        const messagesByThread: Record<string, Message[]> = {};
        for (const [tid, list] of Object.entries(snap.messagesByThread ?? {})) {
          if (!Array.isArray(list) || list.length === 0) continue;
          const deltaMsgs = list.filter((m) => {
            const mAny = m as Message & { streaming?: boolean; editedAt?: number };
            return (
              (typeof m.createdAt === "number" && m.createdAt > since) ||
              (typeof mAny.editedAt === "number" && mAny.editedAt > since) ||
              mAny.streaming === true ||
              m.liveTaskCard?.phase === "running"
            );
          });
          if (deltaMsgs.length > 0) {
            messagesByThread[tid] = deltaMsgs.slice(-DELTA_MAX_MESSAGES_PER_THREAD);
          }
        }

        const bots = (snap.bots ?? []).map((b) => ({
          id: b.id,
          busy: Boolean(b.busy),
          turnPhase: b.turnPhase ?? null,
          activeThreadId: b.activeThreadId ?? null,
          currentActivity: b.currentActivity ?? null,
        }));

        const threads = (snap.threads ?? []).map((t) => ({
          id: t.id,
          lastMessageAt: t.lastMessageAt,
          lastMessagePreview: t.lastMessagePreview,
          unreadCount: t.unreadCount,
          hidden: t.hidden,
          pinned: t.pinned,
        }));

        await sendJsonAsync(
          res,
          200,
          {
            ok: true,
            serverAt,
            messagesByThread,
            bots,
            threads,
            needsYou: snap.needsYou ?? [],
          },
          req,
        );
        return;
      }

      if (await kernelBridge.handleKernelRoute(req, res, url)) return;

      if (method === "GET" && pathname === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        req.socket?.setNoDelay?.(true);
        req.socket?.setKeepAlive?.(true, 10_000);
        const nowReady = Date.now();
        res.write(`data: ${JSON.stringify({ type: "ready", at: nowReady })}\n\n`);
        // Prompt reconnecting mobile/remote clients to backfill any messages missed during a brief cellular/Tailnet drop
        res.write(`data: ${JSON.stringify({ type: "snapshot_updated", reason: "sse_connected", at: nowReady })}\n\n`);
        let cleaned = false;
        let heartbeat: ReturnType<typeof setInterval> | null = null;
        let unsubscribe: (() => void) | null = null;
        let detachKernel: (() => void) | null = null;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          if (heartbeat) {
            clearInterval(heartbeat);
            heartbeat = null;
          }
          if (unsubscribe) {
            unsubscribe();
            unsubscribe = null;
          }
          detachKernel?.();
          detachKernel = null;
          try {
            if (!res.writableEnded) res.end();
          } catch {}
        };
        unsubscribe = store.subscribe((evt) => {
          if (cleaned || res.writableEnded || res.destroyed) {
            cleanup();
            return;
          }
          try {
            res.write(`data: ${JSON.stringify(evt)}\n\n`);
          } catch {
            cleanup();
          }
        });
        detachKernel = kernelBridge.attachSse(req, res, cleanup);
        heartbeat = setInterval(() => {
          if (cleaned || res.writableEnded || res.destroyed) {
            cleanup();
            return;
          }
          try {
            res.write(`event: ping\ndata: ${JSON.stringify({ type: "ping", at: Date.now() })}\n\n`);
          } catch {
            cleanup();
          }
        }, 8_000);
        heartbeat.unref?.();
        req.on("close", cleanup);
        res.on("close", cleanup);
        res.on("error", cleanup);
        return;
      }

      // PTY terminal output stream (SSE, resumable by seq) — GET /api/ide/terminal/sessions/:id/stream?after=
      if (handleTerminalStreamRequest(req, res, method, pathname, url.searchParams)) return;

      if (method === "GET" && pathname === "/api/tools") {
        sendJson(res, 200, { ok: true, tools: TOOL_DESCRIPTORS });
        return;
      }

      if (method === "GET" && pathname === "/api/core-workflows") {
        sendJson(res, 200, { ok: true, coreWorkflows: store.getSnapshot().coreWorkflows ?? [] });
        return;
      }

      if (method === "GET" && pathname === "/api/model-lab/domain-prefs") {
        sendJson(res, 200, { ok: true, modelDomainPrefs: store.getSnapshot().modelDomainPrefs });
        return;
      }

      if (method === "GET" && pathname === "/api/system/permissions") {
        sendJson(res, 200, await getSystemPermissionsStatusAsync());
        return;
      }

      if (method === "GET" && pathname === "/api/p2p/profile") {
        sendJson(res, 200, p2pMiniApp.sync.getLocalProfilePayload());
        return;
      }

      if (method === "GET" && pathname === "/api/mobile/push/status") {
        const devices = listMobilePushDevices(store.dataDir).map((d) => ({
          ...d,
          pushToken: redactPushToken(d.pushToken),
        }));
        sendJson(res, 200, {
          ok: true,
          count: devices.length,
          registeredCount: devices.length,
          devices,
        });
        return;
      }

      if (method === "GET" && pathname === "/api/connect/mobile") {
        const snap = store.getSnapshot();
        const status = await remoteAccessMgr.getMobileConnectStatus(snap.me.deviceName || os.hostname());
        sendJson(res, 200, status);
        return;
      }

      if (
        pathname === "/api/remote-control" ||
        pathname === "/api/remote-control/status" ||
        pathname === "/api/remote-control/screen" ||
        pathname === "/api/remote-control/action"
      ) {
        if (!remoteAccessMgr.isRemoteControlEnabled()) {
          sendJson(res, 403, {
            error: "remote_control_disabled",
            message: "请先在电脑端「设置 → 连接手机 App」开启远程控制开关",
          });
          return;
        }

        if (method === "GET" && pathname === "/api/remote-control/status") {
          const status = await remoteControlMgr.getStatus(remoteAccessMgr.isRemoteControlEnabled());
          sendJson(res, 200, status);
          return;
        }

        if (method === "GET" && pathname === "/api/remote-control/screen") {
          const displayParam = url.searchParams.get("display");
          const scaleParam = url.searchParams.get("scale");
          const widthParam = url.searchParams.get("width");
          const qualityParam = url.searchParams.get("quality");
          const formatParam = url.searchParams.get("format");
          const display = displayParam !== null ? Number(displayParam) : undefined;
          const scale = scaleParam !== null ? Number(scaleParam) : undefined;
          const maxWidth = widthParam !== null ? Number(widthParam) : undefined;
          const quality = qualityParam !== null ? Number(qualityParam) : undefined;
          try {
            const shot = await remoteControlMgr.captureScreen({
              display: Number.isFinite(display) ? display : undefined,
              scale: Number.isFinite(scale) ? scale : undefined,
              maxWidth: Number.isFinite(maxWidth) ? maxWidth : undefined,
              quality: Number.isFinite(quality) ? quality : undefined,
            });
            if (formatParam === "json") {
              sendJson(res, 200, {
                ok: true,
                mime: shot.mime,
                dataUrl: `data:${shot.mime};base64,${shot.buffer.toString("base64")}`,
                width: shot.width,
                height: shot.height,
                capturedAt: shot.capturedAt,
              });
            } else {
              res.statusCode = 200;
              res.setHeader("Content-Type", shot.mime);
              res.setHeader("Content-Length", String(shot.buffer.length));
              res.setHeader("Cache-Control", "no-store");
              res.end(shot.buffer);
            }
          } catch (err) {
            sendJson(res, 500, {
              ok: false,
              error: "screen_capture_failed",
              message: err instanceof Error ? err.message : String(err),
            });
          }
          return;
        }

        if (method === "POST" && pathname === "/api/remote-control/action") {
          let actionBody: Record<string, unknown>;
          try {
            actionBody = await readJsonBody(req);
          } catch {
            sendJson(res, 400, { ok: false, error: "invalid_json", message: "请求体不是有效的 JSON" });
            return;
          }
          const result = await remoteControlMgr.executeAction(actionBody);
          sendJson(res, result.status ?? (result.ok ? 200 : 400), result);
          return;
        }

        sendJson(res, 404, { ok: false, error: `Unknown remote-control route: ${method} ${pathname}` });
        return;
      }

      const miniAppProxyMatch = matchMiniAppProxyPath(pathname);
      if (
        miniAppProxyMatch &&
        (method === "GET" ||
          method === "POST" ||
          method === "PUT" ||
          method === "PATCH" ||
          method === "DELETE" ||
          method === "HEAD" ||
          method === "OPTIONS")
      ) {
        const rawQueryToken = url.searchParams.get("token")?.trim() || null;
        const validQueryToken =
          rawQueryToken && isValidRemoteToken(rawQueryToken, remoteAccessCfg) ? rawQueryToken : null;
        const validAuthToken = extractValidRequestToken(req, url, remoteAccessCfg);
        await handleMiniAppProxyRequest(
          store,
          miniAppProxyMatch.id,
          miniAppProxyMatch.subPath,
          req,
          res,
          url,
          { validQueryToken, validAuthToken, p2pSync: p2pMiniApp.sync },
        );
        return;
      }

      if (method === "GET") {
        if (pathname === "/api/mini-apps/sdk.js") {
          const js = buildMiniAppSdkJs();
          res.writeHead(200, {
            "Content-Type": "application/javascript; charset=utf-8",
            "Cache-Control": "no-store",
          });
          res.end(js);
          return;
        }
        const miniAppRenderParams = matchPath(pathname, "/api/mini-apps/:id/render");
        if (miniAppRenderParams?.id) {
          const rawQueryToken = url.searchParams.get("token")?.trim() || null;
          const validQueryToken =
            rawQueryToken && isValidRemoteToken(rawQueryToken, remoteAccessCfg) ? rawQueryToken : null;
          const rendered = renderMiniAppHtml(store, miniAppRenderParams.id, { token: validQueryToken });
          res.writeHead(rendered.status, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
          });
          res.end(rendered.html);
          return;
        }
        if (pathname === "/api/store/catalog") {
          const appsDir = resolveBuiltinMiniAppsDir();
          const snap = store.getSnapshot();
          const installedApps = snap.miniApps ?? [];
          const catalog: Array<Record<string, unknown>> = [];
          try {
            if (fs.existsSync(appsDir) && fs.statSync(appsDir).isDirectory()) {
              for (const entry of fs.readdirSync(appsDir, { withFileTypes: true })) {
                if (!entry.isDirectory()) continue;
                const slug = sanitizeMiniAppSlug(entry.name);
                if (!slug) continue;
                const manifestPath = path.join(appsDir, slug, "manifest.json");
                if (!fs.existsSync(manifestPath)) continue;
                try {
                  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
                  const installedApp = installedApps.find(
                    (a) =>
                      a.storeSlug === slug ||
                      a.url === `/api/store/apps/${slug}/index.html` ||
                      a.url === `/api/store/apps/${slug}`,
                  );
                  catalog.push({
                    ...manifest,
                    slug: typeof manifest.slug === "string" && manifest.slug.trim() ? manifest.slug.trim() : slug,
                    installed: Boolean(installedApp),
                    ...(installedApp ? { installedAppId: installedApp.id } : {}),
                  });
                } catch {
                  // skip malformed manifest
                }
              }
            }
          } catch {
            // ignore scan error
          }
          catalog.sort((a, b) => {
            const catCmp = String(a.category ?? "").localeCompare(String(b.category ?? ""));
            if (catCmp !== 0) return catCmp;
            return String(a.name ?? a.slug ?? "").localeCompare(String(b.name ?? b.slug ?? ""));
          });
          sendJson(res, 200, { ok: true, apps: catalog }, req);
          return;
        }
        if (pathname.startsWith("/api/store/apps/")) {
          const rest = pathname.slice("/api/store/apps/".length);
          const slashIdx = rest.indexOf("/");
          const rawSlug = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
          const rawSubpath = slashIdx === -1 ? "" : rest.slice(slashIdx + 1);
          const slug = sanitizeMiniAppSlug(decodeURIComponent(rawSlug));
          if (!slug) {
            sendJson(res, 400, { ok: false, error: "Invalid miniapp slug" });
            return;
          }
          const appsDir = resolveBuiltinMiniAppsDir();
          const appRoot = path.resolve(appsDir, slug);
          const relFile = rawSubpath ? decodeURIComponent(rawSubpath) : "index.html";
          const safeRel = relFile.replace(/^\/+/, "") || "index.html";
          const targetPath = path.resolve(appRoot, safeRel);
          if (targetPath !== appRoot && !targetPath.startsWith(appRoot + path.sep)) {
            sendJson(res, 403, { ok: false, error: "Forbidden path" });
            return;
          }
          let finalPath = targetPath;
          try {
            if (fs.existsSync(finalPath) && fs.statSync(finalPath).isDirectory()) {
              finalPath = path.join(finalPath, "index.html");
            }
          } catch {
            // ignore
          }
          if (!fs.existsSync(finalPath) || !fs.statSync(finalPath).isFile()) {
            sendJson(res, 404, { ok: false, error: `Store app asset not found: ${slug}/${safeRel}` });
            return;
          }
          const ext = path.extname(finalPath).toLowerCase();
          if (ext === ".html" || ext === ".htm") {
            let html = fs.readFileSync(finalPath, "utf8");
            const sdkScript = buildThreePaceAppOsSdkScript(slug);
            if (/<\/head>/i.test(html)) {
              html = html.replace(/<\/head>/i, `${sdkScript}\n</head>`);
            } else {
              html = `${sdkScript}\n${html}`;
            }
            res.writeHead(200, {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
            });
            res.end(html);
            return;
          }
          const mime = inferMimeTypeFromPath(finalPath);
          const buf = fs.readFileSync(finalPath);
          res.writeHead(200, {
            "Content-Type": mime,
            "Content-Length": String(buf.byteLength),
            "Cache-Control": "no-store",
          });
          res.end(buf);
          return;
        }
        const storageGetParams = matchPath(pathname, "/api/miniapp-sdk/storage/:slug");
        if (storageGetParams?.slug) {
          const safeSlug = sanitizeMiniAppSlug(storageGetParams.slug);
          if (!safeSlug) {
            sendJson(res, 400, { ok: false, error: "Invalid miniapp slug" });
            return;
          }
          const data = readMiniAppStorageFile(store.dataDir, safeSlug);
          sendJson(res, 200, { ok: true, slug: safeSlug, data });
          return;
        }
        const extGet = await handleExtendedGetRoute(store, p2pEngine, pathname, url.searchParams);
        if (extGet.handled) return sendJson(res, extGet.status ?? 200, extGet.payload);
        const voiceUpdGet = await handleVoiceAndUpdaterGetRoute(pathname, {
          store,
          updaterBaseDir: store.dataDir,
          searchParams: url.searchParams,
        });
        if (voiceUpdGet.handled) return sendJson(res, voiceUpdGet.status ?? 200, voiceUpdGet.payload);
        const settingsGet = await handleSettingsGetRoute(store, getPort, pathname, {
          pairedDevices: remoteAccessMgr.listPairedDevices(),
        });
        if (settingsGet.handled) return sendJson(res, settingsGet.status ?? 200, settingsGet.payload);
        const composioGet = await handleComposioGetRoute(store, pathname);
        if (composioGet.handled) return sendJson(res, composioGet.status ?? 200, composioGet.payload);
        const pluginsI18nGet = await handlePluginsI18nGetRoute(store, pathname, url.searchParams, matchPath);
        if (pluginsI18nGet.handled) return sendJson(res, pluginsI18nGet.status ?? 200, pluginsI18nGet.payload);
        const p2pGet = await p2pMiniApp.handleGet(pathname, url.searchParams);
        if (p2pGet.handled) {
          if (p2pGet.binaryBuffer) {
            res.statusCode = p2pGet.status ?? 200;
            res.setHeader("Content-Type", p2pGet.contentType ?? "application/octet-stream");
            res.setHeader("Content-Length", String(p2pGet.binaryBuffer.length));
            res.setHeader("Cache-Control", "no-store");
            if (p2pGet.headers) {
              for (const [k, v] of Object.entries(p2pGet.headers)) {
                res.setHeader(k, v);
              }
            }
            res.end(p2pGet.binaryBuffer);
            return;
          }
          return sendJson(res, p2pGet.status ?? 200, p2pGet.payload);
        }
      }

      let params: Record<string, string> | null = null;

      if (method === "GET" && (params = matchPath(pathname, "/api/bots/:botId/remote-debug"))) {
        const botId = params.botId!;
        const bot = store.getSnapshot().bots.find((b) => b.id === botId);
        if (!bot) {
          sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
          return;
        }
        if (bot.isRemoteFriendBot) {
          const remoteRes = await p2pMiniApp.sync.fetchRemoteBotRuntime(botId);
          sendJson(res, remoteRes.status, remoteRes);
          return;
        }
        const runtime = getLocalBotRuntimeDebug(store, botId);
        if (!runtime) {
          sendJson(res, 404, { ok: false, error: `Bot runtime unavailable: ${botId}` });
          return;
        }
        sendJson(res, 200, { ok: true, runtime });
        return;
      }

      if (method === "GET" && (params = matchPath(pathname, "/api/bots/:botId/remote-processes"))) {
        const botId = params.botId!;
        const bot = store.getSnapshot().bots.find((b) => b.id === botId);
        if (!bot) {
          sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
          return;
        }
        if (bot.isRemoteFriendBot) {
          const remoteRes = await p2pMiniApp.sync.fetchRemoteBotProcesses(botId);
          sendJson(res, remoteRes.status, remoteRes);
          return;
        }
        sendJson(res, 200, {
          ok: true,
          processes: listActiveLocalBotProcesses(store),
          serverPid: process.pid,
          uptimeSec: Math.round(process.uptime()),
        });
        return;
      }

      if (method === "GET" && (params = matchPath(pathname, "/api/bots/:botId/remote-logs"))) {
        const botId = params.botId!;
        const bot = store.getSnapshot().bots.find((b) => b.id === botId);
        if (!bot) {
          sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
          return;
        }
        if (bot.isRemoteFriendBot) {
          const remoteRes = await p2pMiniApp.sync.fetchRemoteServerLogs(botId);
          sendJson(res, remoteRes.status, remoteRes);
          return;
        }
        const syncStatus = p2pMiniApp.sync.getP2pSyncStatus();
        const botLogs = store
          .getSnapshot()
          .bots.filter((b) => !b.isRemoteFriendBot)
          .slice(0, 10)
          .map((b) => ({
            botId: b.id,
            botName: b.name,
            lines: (getLocalBotRuntimeDebug(store, b.id)?.recentTerminalLines ?? []).slice(-30),
          }));
        sendJson(res, 200, {
          ok: true,
          serverPid: process.pid,
          uptimeSec: Math.round(process.uptime()),
          outboxCount: syncStatus.outboxCount ?? 0,
          receivedCount: syncStatus.receivedCount,
          botLogs,
        });
        return;
      }

      if (method === "GET" && pathname === "/api/system/fonts") {
        // Track 5: macOS font families for the design editor — trusted readers only (a bot without read permission
        // gets an approval card); fixed roots, no symlinks, bounded scan, names only (never a path)
        const gate = requireTrustedReader(fcGuard, "系统字体列表");
        if (!gate.ok) return sendJson(res, gate.status, gate.payload);
        const fonts = await cachedSystemFontFamilies();
        return sendJson(res, 200, { ok: true, families: fonts.families, truncated: fonts.truncated, cachedAt: fonts.at });
      }
      if ((method === "GET" || method === "HEAD") && (params = matchPath(pathname, "/api/attachments/:attId/thumb"))) {
        const attId = params.attId!;
        const gate = authorizeAttachmentRead(fcGuard, { attId });
        if (!gate.ok) return sendJson(res, byteReadDenialStatus(gate.status), gate.payload);
        const target = resolveAttachmentById(store.dataDir, attId);
        if (!target) return sendJson(res, 404, { ok: false, error: "Attachment not found" });
        const dl = authorizeArtifactDownload(store, target.storedName, resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg));
        if (!dl.ok) return sendJson(res, dl.status, dl.body);

        const srcFilePath = target.fullPath;
        let srcStat: fs.Stats;
        try {
          srcStat = fs.statSync(srcFilePath);
        } catch {
          return sendJson(res, 404, { ok: false, error: "Attachment not found" });
        }

        const safeId = attId.replace(/[^A-Za-z0-9_-]/g, "_");
        const thumbsDir = path.join(store.dataDir, "thumbs");
        const cachedThumbPath = path.join(thumbsDir, `${safeId}.png`);

        let readyThumbPath: string | null = null;
        try {
          if (fs.existsSync(cachedThumbPath)) {
            const thumbStat = fs.statSync(cachedThumbPath);
            if (thumbStat.isFile() && thumbStat.size > 0 && thumbStat.mtimeMs >= srcStat.mtimeMs) {
              readyThumbPath = cachedThumbPath;
            }
          }
        } catch {
          readyThumbPath = null;
        }

        if (!readyThumbPath) {
          if (process.platform !== "darwin") {
            return sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
          }
          const inflightKey = `${store.dataDir}:${safeId}`;
          let job = attachmentThumbInflight.get(inflightKey);
          if (!job) {
            job = (async (): Promise<string | null> => {
              try {
                fs.mkdirSync(thumbsDir, { recursive: true });
                await execFileAsync("qlmanage", ["-t", "-s", "480", "-o", thumbsDir, srcFilePath], {
                  timeout: 10_000,
                });
                const generatedPath = path.join(thumbsDir, `${path.basename(srcFilePath)}.png`);
                if (fs.existsSync(generatedPath)) {
                  fs.renameSync(generatedPath, cachedThumbPath);
                }
                if (fs.existsSync(cachedThumbPath) && fs.statSync(cachedThumbPath).size > 0) {
                  return cachedThumbPath;
                }
                return null;
              } catch {
                return null;
              }
            })();
            attachmentThumbInflight.set(inflightKey, job);
            void job.finally(() => {
              if (attachmentThumbInflight.get(inflightKey) === job) {
                attachmentThumbInflight.delete(inflightKey);
              }
            });
          }
          readyThumbPath = await job;
        }

        if (!readyThumbPath || !fs.existsSync(readyThumbPath)) {
          return sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
        }

        const thumbStat = fs.statSync(readyThumbPath);
        res.writeHead(200, {
          "Content-Type": "image/png",
          "Content-Length": String(thumbStat.size),
          "Cache-Control": "public, max-age=86400",
        });
        if (method === "HEAD") {
          res.end();
        } else {
          fs.createReadStream(readyThumbPath).pipe(res);
        }
        return;
      }
      if ((method === "GET" || method === "HEAD") && (params = matchPath(pathname, "/api/attachments/:attId/:filename"))) {
        // identity / attachment ACL first (Track 9), then ONE resolution decides the file: it is authorized as an
        // export artifact (Track 1 / 7 source re-check) and exactly that file is read
        const gate = authorizeAttachmentRead(fcGuard, { attId: params.attId! });
        if (!gate.ok) return sendJson(res, byteReadDenialStatus(gate.status), gate.payload);
        // ONE resolution decides the file: it is authorized (artifact source) and then exactly that file is read
        const target = resolveAttachmentById(store.dataDir, params.attId!);
        if (!target) return sendJson(res, 404, { ok: false, error: "Attachment not found" });
        const dl = authorizeArtifactDownload(store, target.storedName, resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg));
        if (!dl.ok) return sendJson(res, dl.status, dl.body);
        const forceDownload = url.searchParams.get("download") === "1" || url.searchParams.get("download") === "true";
        const served = serveAttachmentFile(store, params.attId!, params.filename!, req, res, target, { download: forceDownload });
        if (!served) sendJson(res, 404, { ok: false, error: "Attachment not found" });
        return;
      }
      if ((method === "GET" || method === "HEAD") && (params = matchPath(pathname, "/api/attachments/:filename"))) {
        const gate = authorizeAttachmentRead(fcGuard, { filename: params.filename! });
        if (!gate.ok) return sendJson(res, byteReadDenialStatus(gate.status), gate.payload);
        const dl = authorizeArtifactDownload(store, path.basename(params.filename!), resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg));
        if (!dl.ok) return sendJson(res, dl.status, dl.body);
        const forceDownload = url.searchParams.get("download") === "1" || url.searchParams.get("download") === "true";
        const served = serveDirectAttachmentFile(store, params.filename!, req, res, { download: forceDownload });
        if (!served) sendJson(res, 404, { ok: false, error: "Attachment not found" });
        return;
      }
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
          const docsEtag = `W/"docs-slim-${storeRevision}-${listActorKey}"`;
          const ifNoneMatch = req.headers["if-none-match"];
          if (
            typeof ifNoneMatch === "string" &&
            ifNoneMatch.split(",").some((token) => token.trim() === docsEtag)
          ) {
            res.statusCode = 304;
            res.setHeader("ETag", docsEtag);
            res.setHeader("Cache-Control", "no-cache");
            res.end();
            return;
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
        return;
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
            return sendJson(res, 400, { ok: false, code: "BAD_REQUEST", message, error: message }, req);
          }
          const rawIds = input.hunkIds;
          if (batchRoute) {
            // validated as a whole BEFORE the transaction: a batch is settled exactly as sent or refused — never truncated
            if (!Array.isArray(rawIds) || !rawIds.every((x) => typeof x === "string" && x.length > 0 && x.length <= 200)) {
              const message = "hunkIds 必须是非空字符串数组";
              return sendJson(res, 400, { ok: false, code: "BAD_REQUEST", message, error: message }, req);
            }
            if (rawIds.length > DESIGN_BATCH_LIMIT) {
              const message = `一次最多裁决 ${DESIGN_BATCH_LIMIT} 处修改（收到 ${rawIds.length} 处），整批未写入`;
              return sendJson(res, 400, { ok: false, code: "BATCH_TOO_LARGE", message, error: message, limit: DESIGN_BATCH_LIMIT }, req);
            }
          }
          const scope = batchRoute ? (rawIds as string[]) : [hp!.hunkId!];
          const pendingDoc = pendingReview?.docId ? store.getSnapshotReadOnly().docs.find((d) => d.id === pendingReview.docId) : undefined;
          if (pendingDoc?.kind === "slide" && pendingReview?.pendingApply) {
            // Track 6 · slide proposals: per hunk / per slide / batch / whole review share ONE checked transaction
            const out = decidePendingSlideRoute(store, fcGuard, pendingId, scope, decision);
            if (out.doc && out.changed) void p2pMiniApp.sync.pushDocUpdate(out.doc).catch(() => {});
            return sendJson(res, out.status, out.payload, req);
          }
          const out = decidePendingDesignRoute(store, fcGuard, pendingId, scope, decision);
          if (out.doc && decision === "accept") void p2pMiniApp.sync.pushDocUpdate(out.doc).catch(() => {});
          return sendJson(res, out.status, out.payload, req);
        }
        if (hp) {
          const input = await readVaultBody();
          const gated = designReviewGate(store, fcGuard, hp.reviewId!);
          if (gated) return sendJson(res, gated.status, gated.payload, req);
          if (input.decision === "reject") {
            const refused = designRejectGuard(store, fcGuard, hp.reviewId!, hp.hunkId!);
            if (refused) return sendJson(res, 409, refused, req);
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
          return;
        }
        const input = await readJsonBody(req);
        const decision = input.decision === "accept" || input.decision === "reject" ? input.decision : null;
        const hunkIds = Array.isArray(input.hunkIds) ? input.hunkIds : null;
        if (!decision || !hunkIds) {
          sendJson(res, 400, { ok: false, code: "BAD_REQUEST", message: "body must be { hunkIds: string[], decision: 'accept' | 'reject' }" }, req);
          return;
        }
        const batchReview = store.getSnapshotReadOnly().reviewDiffs.find((r) => r.id === params!.reviewId);
        const batchDoc = batchReview?.docId ? store.getSnapshotReadOnly().docs.find((d) => d.id === batchReview.docId) : undefined;
        if (batchDoc) {
          const refused = authorizeSheetReviewDecision(store, batchActor, batchDoc);
          if (refused) {
            sendJson(res, refused.status, refused.body, req);
            return;
          }
        }
        const out = decideSheetHunksBatch(store, params.reviewId!, hunkIds as string[], decision);
        if (!out.ok) {
          sendJson(res, out.status, { ...out, error: out.message }, req);
          return;
        }
        if (out.doc) void p2pMiniApp.sync.pushDocUpdate(out.doc).catch(() => {});
        sendJson(res, 200, { ok: true, review: out.review }, req);
        return;
      }
      // Track 8 · the media guard may read the body of a review-hunk request and then hand it on to the vault route:
      // the same single read as the design guard / vault route above (readVaultBody)
      const readBodyOnce = readVaultBody;
      if (pathname.startsWith("/api/media/") || (pathname.startsWith("/api/docs/") && pathname.includes("/media/")) || (method === "POST" && pathname.startsWith("/api/reviews/"))) {
        const mediaOut = await handleMediaEditorRoute({ method, pathname, url, req, res, store, remoteAccess: remoteAccessCfg, readBody: readBodyOnce, onDocUpdated: (d) => void p2pMiniApp.sync.pushDocUpdate(d).catch(() => {}) });
        if (mediaOut) return sendJson(res, mediaOut.status, mediaOut.payload, req);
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
        return;
      }
      if (method === "GET" && (params = matchPath(pathname, "/api/docs/:docId"))) {
        const docId = params.docId!;
        const getRev = store.vault?.getDocSeq();
        const detailSnap = store.getSnapshot();
        const doc = (detailSnap.docs ?? []).find((d) => d.id === docId);
        if (!doc) {
          sendJson(res, 404, { ok: false, error: `Doc not found: ${docId}` });
          return;
        }
        if (doc.kind === "sheet") {
          const detailActor = resolveRequestActor(detailSnap, req, url, remoteAccessCfg);
          if (detailActor.untrusted) {
            const message = "需要手机配对令牌才能读取表格";
            sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", message, error: message }, req);
            return;
          }
          const access = evaluateDocAccess(detailSnap, doc, detailActor, "read");
          if (!access.allowed) {
            sendJson(res, 200, requestDocApproval(store, doc, detailActor, "read", access.reason), req);
            return;
          }
        }
        if (doc.kind === "board") {
          // Track 4 · board: caller from the request context only; doc read ACL incl. bot limits
          const gate = boardAccessGate(doc, "read");
          if (gate) return sendJson(res, gate.status, gate.payload);
        }
        if (isDesignTarget(doc)) {
          // Track 5 · design / image-layer body: caller from the request context; doc read ACL incl. bot limits
          // (unpaired → 401; denial → approval card, never a silent 403 and never the body)
          const actor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
          if (actor.untrusted) return sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能读取设计稿" });
          const access = evaluateDocAccess(store.getSnapshotReadOnly(), doc, actor, "read");
          if (!access.allowed) return sendJson(res, 200, { ...requestDocApproval(store, doc, actor, "read", access.reason) });
        }
        if (doc.kind === "slide") {
          // Track 6 · deck body (+ derived slides): request identity + doc read ACL incl. bot limits
          const actor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
          if (actor.untrusted) return sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能读取幻灯片" });
          const access = evaluateDocAccess(store.getSnapshotReadOnly(), doc, actor, "read");
          if (!access.allowed) return sendJson(res, 200, { ...requestDocApproval(store, doc, actor, "read", access.reason) });
        }
        if (doc.kind === "media") {
          // Track 8 · the project body (timeline, transcripts, storyboard) is read-gated by the request identity
          const gate = mediaDocGate(store, req, url, remoteAccessCfg, doc, "read");
          if (gate) return sendJson(res, gate.status, gate.payload);
        }
        sendJson(res, 200, { ok: true, doc: withDocRev(doc, getRev) });
        return;
      }
      if ((method === "GET" || method === "HEAD") && (params = matchPath(pathname, "/api/docs/:id/thumbnail"))) {
        const docId = params.id!;
        const doc = store.getSnapshot().docs.find((d) => d.id === docId);
        if (!doc) {
          sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
          return;
        }
        const thumbPath = await getOrGenerateDocPdfThumbnail(store.dataDir, doc);
        if (!thumbPath) {
          sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
          return;
        }
        let stat: fs.Stats;
        try {
          stat = await fs.promises.stat(thumbPath);
          if (!stat.isFile() || stat.size <= 0) {
            sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
            return;
          }
        } catch {
          sendJson(res, 404, { ok: false, error: "Thumbnail unavailable" });
          return;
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
        return;
      }
      if (method === "GET" && (params = matchPath(pathname, "/api/docs/:id/archive"))) {
        const docId = params.id!;
        const doc = store.getSnapshotReadOnly().docs.find((d) => d.id === docId);
        const gate = authorizeDocRead(fcGuard, doc);
        if (!gate.ok) return sendJson(res, gate.status, gate.payload);
        if (!doc) {
          sendJson(res, 404, { ok: false, error: `Doc not found: ${docId}` });
          return;
        }
        const zipPath = resolveDocAttachmentFilePath(store.dataDir, doc);
        if (!zipPath) {
          sendJson(res, 404, { ok: false, error: "Archive file not found" });
          return;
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
        return;
      }
      if (method === "GET" && (params = matchPath(pathname, "/api/docs/:id/archive/entry"))) {
        const docId = params.id!;
        const entryPath = url.searchParams.get("path") ?? "";
        const isDownload = url.searchParams.get("download") === "1" || url.searchParams.get("download") === "true";
        const doc = store.getSnapshotReadOnly().docs.find((d) => d.id === docId);
        const gate = authorizeDocRead(fcGuard, doc);
        if (!gate.ok) return sendJson(res, gate.status, gate.payload);
        if (!doc) {
          sendJson(res, 404, { ok: false, error: `Doc not found: ${docId}` });
          return;
        }
        const zipPath = resolveDocAttachmentFilePath(store.dataDir, doc);
        if (!zipPath) {
          sendJson(res, 404, { ok: false, error: "Archive file not found" });
          return;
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
        return;
      }

      if (method === "GET" && (params = matchPath(pathname, "/api/docs/:docId/export"))) {
        const doc = store.getSnapshot().docs.find((d) => d.id === params!.docId);
        if (!doc) {
          sendJson(res, 404, { ok: false, error: `Doc not found: ${params.docId}` });
          return;
        }
        if (doc.kind === "slide") {
          // Track 6 · slide decks: request identity + read ACL + project export policy before anything is rendered
          const slideExportAuth = authorizeDocExport(store, doc, resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg));
          if (!slideExportAuth.ok) return sendJson(res, slideExportAuth.status, slideExportAuth.body);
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
          return;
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
          return;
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
          return;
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
          return;
        }

        sendJson(res, 400, { ok: false, error: `Unsupported export format: ${format}` });
        return;
      }

      if (method === "GET" && pathname === "/api/ai/local-models") {
        const force = url.searchParams.get("force") === "1" || url.searchParams.get("force") === "true";
        const detected = await detectLocalModels({ force });
        sendJson(res, 200, { ok: true, ...detected });
        return;
      }

      if (method === "GET" && pathname === "/api/mcp/public-config") {
        const hereDir = path.dirname(fileURLToPath(import.meta.url));
        const mcpCandidates = [
          path.resolve(hereDir, "mcp", "public-mcp-server.mjs"),
          path.resolve(hereDir, "..", "dist", "mcp", "public-mcp-server.mjs"),
          path.resolve(hereDir, "..", "src", "mcp", "public-mcp-server.mjs"),
        ];
        const scriptPath = mcpCandidates.find((p) => fs.existsSync(p)) ?? mcpCandidates[0]!;
        const apiUrl = `http://127.0.0.1:${getPort()}`;
        const env: Record<string, string> = {
          THREE_PACE_API_URL: apiUrl,
        };
        const serverConfig = {
          command: "node",
          args: [scriptPath],
          env,
        };
        const mcpServersObj = {
          mcpServers: {
            "3pace": serverConfig,
          },
        };
        const mcpJson = JSON.stringify(mcpServersObj, null, 2);
        const snippets = {
          cursor: {
            path: "~/.cursor/mcp.json",
            config: mcpServersObj,
            json: mcpJson,
          },
          claudeDesktop: {
            path: "~/Library/Application Support/Claude/claude_desktop_config.json",
            config: mcpServersObj,
            json: mcpJson,
          },
          antigravity: {
            path: "~/.gemini/antigravity/mcp_config.json",
            config: mcpServersObj,
            json: mcpJson,
          },
        };
        sendJson(res, 200, {
          ok: true,
          apiUrl,
          scriptPath,
          command: "node",
          args: [scriptPath],
          env,
          cursorJson: snippets.cursor.json,
          claudeDesktopJson: snippets.claudeDesktop.json,
          antigravityJson: snippets.antigravity.json,
          snippets,
        });
        return;
      }

      if (method === "GET" && (params = matchPath(pathname, "/api/threads/:threadId/messages"))) {
        const snap = store.getSnapshot();
        const threadId = params.threadId!;
        const hasThread =
          snap.threads.some((t) => t.id === threadId) || Object.prototype.hasOwnProperty.call(snap.messagesByThread, threadId);
        if (!hasThread) {
          sendJson(res, 404, { ok: false, error: `Thread not found: ${threadId}` });
          return;
        }
        const allMessages = snap.messagesByThread[threadId] ?? [];
        const limitRaw = url.searchParams.get("limit");
        const limit = limitRaw !== null ? Number(limitRaw) : Number.NaN;
        const messages =
          Number.isFinite(limit) && limit > 0 ? allMessages.slice(-Math.min(500, Math.round(limit))) : allMessages;
        sendJson(res, 200, { ok: true, threadId, count: messages.length, messages });
        return;
      }

      if ((method === "GET" || method === "HEAD") && pathname === "/api/files/raw") {
        // identity first; the target is then resolved ONCE and the attachment / doc ACL (Track 9) and the export
        // artifact source re-check (Track 1 / 7) both run on that same real path before the file is opened
        const trusted = requireTrustedActor(fcGuard);
        if (!trusted.ok) return sendJson(res, trusted.status, trusted.payload);
        await handleGetRawFile(
          store,
          url,
          req,
          res,
          p2pMiniApp.sync,
          (target) => authorizeResolvedFile(fcGuard, store.dataDir, target),
          (realPath) => {
            const attRoot = path.resolve(store.dataDir, "attachments");
            let realAtt = attRoot;
            try {
              realAtt = fs.realpathSync(attRoot);
            } catch {
              // no attachments dir: nothing to authorize
            }
            const rel = path.relative(realAtt, realPath);
            if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return { ok: true };
            return authorizeArtifactDownload(store, path.basename(realPath), resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg));
          },
        );
        return;
      }

      if (method === "GET" && pathname === "/api/files/preview-html") {
        const previewDocId = url.searchParams.get("docId")?.trim();
        const gate = previewDocId
          ? authorizeDocRead(fcGuard, store.getSnapshotReadOnly().docs.find((d) => d.id === previewDocId))
          : requireTrustedActor(fcGuard);
        if (!gate.ok) return sendJson(res, gate.status, gate.payload);
        await handleGetPreviewHtml(store, url, res, (target) => authorizeResolvedFile(fcGuard, store.dataDir, target));
        return;
      }

      if (method === "GET" && (params = matchPath(pathname, "/api/folders/:folderId/tree"))) {
        const gate = requireTrustedActor(fcGuard);
        if (!gate.ok) return sendJson(res, gate.status, gate.payload);
        const folder = store.getSnapshot().mountedFolders.find((f) => f.id === params!.folderId);
        if (!folder) return sendJson(res, 404, { ok: false, error: "Folder not found" });
        // `?path=` lists ONE level (any depth, fetched on demand); without it the bounded 4-level overview is kept.
        if (url.searchParams.has("path")) {
          const dir = resolveMountedDirForListing(folder.rootPath, url.searchParams.get("path") ?? "");
          if (!dir.ok) return sendJson(res, dir.status, dir.payload);
          // list through the in-mount path so relativePath stays relative to the mount root
          const rootReal = fs.realpathSync(path.resolve(folder.rootPath));
          const startAbs = path.join(path.resolve(folder.rootPath), path.relative(rootReal, dir.realPath));
          const level = scanMountedFolderTree(folder, 1, startAbs);
          sendJson(res, 200, { ok: true, folder, path: url.searchParams.get("path") ?? "", tree: level, nodes: level });
          return;
        }
        const tree = scanMountedFolderTree(folder, 4);
        sendJson(res, 200, { ok: true, folder, tree, nodes: tree });
        return;
      }

      if (method === "GET" && (params = matchPath(pathname, "/api/folders/:folderId/file"))) {
        // file content: trusted caller + the bot's own read policy (checked before anything is opened)
        const gate = requireTrustedReader(fcGuard, url.searchParams.get("path") || "文件");
        if (!gate.ok) return sendJson(res, gate.status, gate.payload);
        const folder = store.getSnapshot().mountedFolders.find((f) => f.id === params!.folderId);
        if (!folder) return sendJson(res, 404, { ok: false, error: "Folder not found" });
        const reqPath = url.searchParams.get("path") || "";
        const resolved = resolveSafeMountedFile(folder, reqPath);
        const checked = checkMountedFileRead(folder.rootPath, resolved.absolutePath);
        if (!checked.ok) return sendJson(res, checked.status, checked.payload);
        // ⇧⌘F search budget: with `maxBytes` the server refuses over-budget (413) / binary (415) files before
        // reading or sending their body, and skips the git diff (search only needs text).
        const maxBytesRaw = url.searchParams.get("maxBytes");
        if (maxBytesRaw !== null) {
          const maxBytes = /^\d+$/.test(maxBytesRaw) ? Number(maxBytesRaw) : Number.NaN;
          if (!Number.isSafeInteger(maxBytes)) return sendJson(res, 400, { ok: false, error: "Invalid maxBytes" });
          const read = readFileWithinBudget(checked.realPath, maxBytes);
          if (read.kind === "tooLarge") return sendJson(res, 413, { ok: false, skipped: "tooLarge", size: read.size });
          if (read.kind === "binary") return sendJson(res, 415, { ok: false, skipped: "binary", size: read.size });
          return sendJson(res, 200, { ok: true, ...resolved, content: read.content, size: read.size });
        }
        const content = fs.readFileSync(checked.realPath, "utf8");
        const gitDiff = getFileGitDiff(folder, resolved.relativePath);
        sendJson(res, 200, { ok: true, ...resolved, content, gitDiff });
        return;
      }

      if (method === "GET" && pathname === "/api/wakeups") {
        const threadId = url.searchParams.get("threadId") || undefined;
        sendJson(res, 200, { ok: true, wakeups: listWakeups(store, threadId) });
        return;
      }

      if (
        method === "GET" &&
        ((params = matchPath(pathname, "/api/internal/skills/:skillId")) ||
          (params = matchPath(pathname, "/api/skills/:skillId")))
      ) {
        const key = (params.skillId ?? "").trim();
        const skills = store.getSnapshot().skills ?? [];
        const skill =
          skills.find((s) => s.id === key) ??
          skills.find((s) => s.slug.toLowerCase() === key.toLowerCase());
        if (!skill) {
          sendJson(res, 404, { ok: false, error: `Skill not found: ${key}` });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          id: skill.id,
          name: skill.name,
          slug: skill.slug,
          description: skill.description ?? "",
          contentMd: skill.contentMd ?? "",
        });
        return;
      }

      const body = await readJsonBody(req);

      if (method === "POST" && pathname === "/api/wakeups") {
        const created = createWakeup(store, {
          threadId: typeof body.threadId === "string" ? body.threadId : "",
          subscriberBotId: typeof body.subscriberBotId === "string" ? body.subscriberBotId : "",
          triggerKind: body.triggerKind as Parameters<typeof createWakeup>[1]["triggerKind"],
          targetBotId: typeof body.targetBotId === "string" ? body.targetBotId : null,
          targetProcessId: typeof body.targetProcessId === "string" ? body.targetProcessId : null,
          targetFilePath: typeof body.targetFilePath === "string" ? body.targetFilePath : null,
          triggerAt: typeof body.triggerAt === "number" ? body.triggerAt : null,
          delaySeconds: typeof body.delaySeconds === "number" ? body.delaySeconds : null,
          instruction: typeof body.instruction === "string" ? body.instruction : "",
          createdBy: body.createdBy === "bot" ? "bot" : "user",
          cardMessageId: typeof body.cardMessageId === "string" ? body.cardMessageId : null,
        });
        sendJson(res, created.ok ? 200 : 400, created);
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/wakeups/:wakeupId/fire"))) {
        const fired = fireWakeupNow(
          store,
          params.wakeupId!,
          typeof body.triggerSummary === "string" ? body.triggerSummary : undefined,
        );
        sendJson(res, fired.ok ? 200 : 404, fired);
        return;
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/wakeups/:wakeupId"))) {
        const cancelled = cancelWakeup(store, params.wakeupId!);
        sendJson(res, cancelled.ok ? 200 : 404, cancelled);
        return;
      }

      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/loop/control"))) {
        const action = String(body.action ?? "").trim();
        if (action !== "pause" && action !== "resume" && action !== "stop") {
          sendJson(res, 400, { ok: false, error: "action 必须是 pause / resume / stop" });
          return;
        }
        const controlled = controlThreadLoop(store, params.threadId!, action);
        sendJson(res, controlled.ok ? 200 : 404, controlled);
        return;
      }

      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/stop"))) {
        const threadId = params.threadId!;
        const botId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : undefined;
        const snapBeforeStop = store.getSnapshot();
        const threadMsgs = snapBeforeStop.messagesByThread[threadId] ?? [];
        const activeRemoteBotIdsInThread = new Set<string>();
        for (const msg of threadMsgs) {
          const isActiveStreaming = (msg as typeof msg & { streaming?: boolean }).streaming === true;
          const isRunningTaskCard =
            Boolean(msg.liveTaskCard) &&
            msg.liveTaskCard!.phase !== "completed" &&
            msg.liveTaskCard!.phase !== "cancelled";
          if (isActiveStreaming || isRunningTaskCard) {
            if (msg.senderBotId) activeRemoteBotIdsInThread.add(msg.senderBotId);
            if (msg.liveTaskCard?.leadBotId) activeRemoteBotIdsInThread.add(msg.liveTaskCard.leadBotId);
          }
        }
        const targetRemoteBots = snapBeforeStop.bots.filter((b) => {
          if (b.isRemoteFriendBot !== true) return false;
          if (botId) return b.id === botId;
          const isBusyInThread =
            (b.busy === true || (b.turnPhase !== undefined && b.turnPhase !== "idle")) &&
            b.activeThreadId === threadId;
          return isBusyInThread || activeRemoteBotIdsInThread.has(b.id);
        });

        const localResult = stopThreadAndClearQueues(store, threadId, botId);

        const remoteStoppedBotIds: string[] = [];
        if (targetRemoteBots.length > 0) {
          const REMOTE_STOP_TIMEOUT_MS = 4_000;
          const settled = await Promise.allSettled(
            targetRemoteBots.map(async (remoteBot) => {
              let timer: ReturnType<typeof setTimeout> | undefined;
              try {
                const stopRes = await Promise.race([
                  p2pMiniApp.sync.stopRemoteBotTurn(remoteBot.id),
                  new Promise<{ ok: false; status: number; error: string }>((resolve) => {
                    timer = setTimeout(
                      () => resolve({ ok: false, status: 504, error: "remote stop timed out" }),
                      REMOTE_STOP_TIMEOUT_MS,
                    );
                    timer.unref?.();
                  }),
                ]);
                return { botId: remoteBot.id, ok: Boolean(stopRes?.ok) };
              } finally {
                if (timer) clearTimeout(timer);
              }
            }),
          );
          for (const item of settled) {
            if (item.status === "fulfilled" && item.value.ok) {
              remoteStoppedBotIds.push(item.value.botId);
            }
          }
        }

        sendJson(res, 200, {
          ...localResult,
          stopped: localResult.stopped || remoteStoppedBotIds.length > 0,
          remoteStoppedBotIds,
        });
        return;
      }

      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/greenlight"))) {
        const threadId = params.threadId!;
        if (isThreadRemovedByPeer(store, threadId)) {
          sendJson(res, 403, { ok: false, error: "你已被移出该会话，无法执行开工操作" });
          return;
        }
        const autoTrigger = body.autoTrigger === true;
        const customPrompt = typeof body.prompt === "string" && body.prompt.trim() ? body.prompt.trim() : null;
        const promptField = autoTrigger || customPrompt ? { prompt: customPrompt || "按已确认的方案开工执行吧" } : {};

        const snapNow = store.getSnapshot();
        const thread = snapNow.threads.find((t) => t.id === threadId);
        const group =
          thread?.kind === "group"
            ? snapNow.groups.find((g) => g.id === thread.targetId || g.threadId === threadId)
            : undefined;
        const threadMsgs = snapNow.messagesByThread[threadId] ?? [];
        const requestedBotId = typeof body.botId === "string" ? body.botId.trim() : "";
        const requestedMsgId = typeof body.messageId === "string" ? body.messageId.trim() : "";

        const targetMsg =
          (requestedMsgId ? threadMsgs.find((m) => m.id === requestedMsgId) : undefined) ??
          [...threadMsgs].reverse().find((m) => m.role !== "system") ??
          threadMsgs[threadMsgs.length - 1];

        let targetBot = requestedBotId
          ? snapNow.bots.find((b) => b.id === requestedBotId)
          : undefined;
        if (!targetBot && requestedMsgId && targetMsg?.role === "bot" && targetMsg.senderBotId) {
          targetBot = snapNow.bots.find((b) => b.id === targetMsg.senderBotId);
        }
        if (!targetBot && thread?.kind === "bot_dm") {
          targetBot = snapNow.bots.find((b) => b.id === thread.targetId);
        }
        if (!targetBot && group) {
          const lastBotSpeaker = [...threadMsgs].reverse().find((m) => m.role === "bot" && m.senderBotId);
          if (lastBotSpeaker?.senderBotId) {
            targetBot = snapNow.bots.find((b) => b.id === lastBotSpeaker.senderBotId);
          }
          if (!targetBot && group.memberBotIds.length > 0) {
            targetBot = snapNow.bots.find((b) => b.id === group.memberBotIds[0]);
          }
        }

        // Composer-only unlock (no explicit botId/messageId) keeps unlock thread-wide
        // so the caller's immediate follow-up postThreadMessage consumes it.
        const isComposerOnlyUnlock = !requestedBotId && !requestedMsgId;
        const scopedBotIdForUnlock = isComposerOnlyUnlock
          ? undefined
          : (requestedBotId || (requestedMsgId ? targetBot?.id : undefined));
        const unlocked = unlockThreadOneShotGreenlight(store, threadId, scopedBotIdForUnlock);
        if (!unlocked.ok) {
          sendJson(res, 404, unlocked);
          return;
        }

        if (!isComposerOnlyUnlock && body.wake !== false && targetBot?.isRemoteFriendBot === true) {
          void p2pMiniApp.sync
            .pushSilentWakeup({
              threadId,
              groupId: group?.id ?? null,
              messageId: targetMsg?.id ?? "",
              botId: targetBot.id,
              botName: targetBot.name,
              requestedBy: snapNow.me.id,
              requestedByName: snapNow.me.name,
              greenlight: true,
              targetOwnerNodeId: targetBot.ownerNodeId ?? null,
            })
            .catch(() => {});
          sendJson(res, 200, {
            ok: true,
            threadId,
            botId: targetBot.id,
            messageId: targetMsg?.id ?? null,
            discussionState: unlocked.discussionState,
            ...promptField,
            silentRemoteWakeup: true,
            woken: true,
          });
          return;
        }

        if (!isComposerOnlyUnlock && body.wake !== false && targetBot && targetMsg) {
          const executionResult = executeGreenlightedPlanForBot(
            store,
            threadId,
            targetMsg.id,
            targetBot.id,
            { customPrompt },
          );
          sendJson(res, 200, {
            ok: true,
            threadId,
            botId: targetBot.id,
            messageId: targetMsg.id,
            discussionState: unlocked.discussionState,
            ...promptField,
            woken: true,
            executionResult,
            pickResult: executionResult,
          });
          return;
        }

        sendJson(res, 200, {
          ok: true,
          threadId,
          botId: targetBot?.id ?? null,
          messageId: targetMsg?.id ?? null,
          discussionState: unlocked.discussionState,
          ...promptField,
          woken: false,
        });
        return;
      }

      const directReplyParams = method === "POST" ? matchPath(pathname, "/api/inbox/:itemId/reply-email") : null;
      if (directReplyParams?.itemId) {
        const itemId = directReplyParams.itemId;
        const snap = store.getSnapshot();
        const existing = (snap.inbox ?? []).find((item) => item.id === itemId);
        const channelKey =
          String(existing?.sourceChannel ?? "").toLowerCase() === "outlook" ? "outlook" : "gmail";
        const activeSignature =
          resolveEffectiveMailSignature(store.dataDir, channelKey) ??
          resolveEffectiveMailSignature(store.dataDir, "gmail");

        if (existing && activeSignature) {
          const normalized = normalizeInboxItemBucket(existing);
          const meta = (existing.metadata && typeof existing.metadata === "object"
            ? existing.metadata
            : {}) as Record<string, unknown>;

          const replyBody = typeof body.body === "string" ? body.body.trim() : "";
          if (!replyBody) {
            return sendJson(res, 400, { ok: false, error: "回复正文不能为空" });
          }

          const rawTo =
            (typeof body.to === "string" && body.to.trim() ? body.to.trim() : "") ||
            normalized.emailTo ||
            "";
          if (!rawTo) {
            return sendJson(res, 400, { ok: false, error: "收件人邮箱 (to) 不能为空，请填写有效的邮箱地址" });
          }

          const baseSubject = (normalized.emailSubject || existing.title || "").trim();
          const replySubject =
            typeof body.subject === "string" && body.subject.trim()
              ? body.subject.trim()
              : baseSubject
                ? /^(re|回复)\s*[:：]/i.test(baseSubject)
                  ? baseSubject
                  : `Re: ${baseSubject}`
                : "Re: (无主题)";

          const replyThreadId =
            (typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : "") ||
            normalized.emailThreadId ||
            undefined;
          const replyMessageId =
            (typeof body.messageId === "string" && body.messageId.trim() ? body.messageId.trim() : "") ||
            normalized.emailMessageId ||
            undefined;
          const preferredAccountId =
            (typeof body.accountId === "string" && body.accountId.trim() ? body.accountId.trim() : "") ||
            (typeof meta.accountId === "string" && meta.accountId.trim() ? meta.accountId.trim() : undefined);

          const status = await Promise.race([
            getComposioStatus(store),
            new Promise<null>((resolve) => {
              const t = setTimeout(() => resolve(null), 8_000);
              t.unref?.();
            }),
          ]);

          const gmailApp = status?.configured ? status.apps.find((a) => a.slug === "gmail" && a.connected) : undefined;
          const outlookApp = status?.configured
            ? status.apps.find((a) => a.slug === "outlook" && a.connected)
            : undefined;

          if (!gmailApp && !outlookApp) {
            return sendJson(res, 400, {
              ok: false,
              error: "未连接邮箱账号（请先在插件/集成中连接 Gmail 或 Outlook）",
            });
          }

          const preferOutlook =
            String(existing.sourceChannel ?? "").toLowerCase() === "outlook" && Boolean(outlookApp);
          const htmlBody = buildHtmlEmailWithSignature(replyBody, activeSignature.html);

          let sentVia: string;
          let sendRes: { ok: boolean; connected: boolean; data?: unknown; error?: string };

          if (!preferOutlook && gmailApp) {
            sentVia = "composio:gmail";
            sendRes = await executeComposioMailTool(
              store,
              "gmail",
              "GMAIL_SEND_EMAIL",
              {
                recipient_email: rawTo,
                subject: replySubject,
                body: htmlBody,
                is_html: true,
                ...(replyThreadId ? { thread_id: replyThreadId } : {}),
              },
              preferredAccountId,
            );
          } else {
            sentVia = "composio:outlook";
            sendRes = await executeComposioMailTool(
              store,
              "outlook",
              "OUTLOOK_SEND_EMAIL",
              {
                to_email: rawTo,
                subject: replySubject,
                body: htmlBody,
                is_html: true,
                ...(replyMessageId ? { message_id: replyMessageId } : {}),
              },
              preferredAccountId,
            );
          }

          if (!sendRes.connected) {
            return sendJson(res, 400, {
              ok: false,
              error: "未连接邮箱账号（请先在插件/集成中连接 Gmail 或 Outlook）",
            });
          }

          if (!sendRes.ok) {
            return sendJson(res, 502, {
              ok: false,
              error: `邮件发送失败：${sendRes.error ?? "未知错误"}`,
            });
          }

          const sentMessageId = extractComposioSentMessageId(sendRes.data);
          const repliedAt = Date.now();
          const updatedItem = store.mutate("inbox_email_replied", (draft) => {
            const inbox = (draft.inbox ??= []);
            const target = inbox.find((i) => i.id === itemId);
            if (!target) return null;
            target.read = true;
            if (target.status === "pending") {
              target.status = "accepted";
            }
            target.metadata = {
              ...(target.metadata && typeof target.metadata === "object" ? target.metadata : {}),
              repliedAt,
              replyText: replyBody,
              replyHtml: htmlBody,
              replyTo: rawTo,
              replySubject,
              replyStatus: "done",
              sentVia,
              ...(sentMessageId ? { replyMessageId: sentMessageId } : {}),
            };
            return normalizeInboxItemBucket(structuredClone(target));
          });

          return sendJson(res, 200, {
            ok: true,
            sentVia,
            messageId: sentMessageId,
            item: updatedItem,
          });
        }
      }

      const extMut = await handleExtendedMutationRoute(store, p2pEngine, method, pathname, body, matchPath, p2pMiniApp.sync);
      if (extMut.handled) {
        if (
          (extMut.status ?? 200) < 400 &&
          typeof body.apiKey === "string" &&
          body.apiKey.trim().length > 0 &&
          (pathname === "/api/engines/config" ||
            pathname === "/api/engines/accounts" ||
            pathname.startsWith("/api/engines/accounts/") ||
            pathname.startsWith("/api/ai/accounts/"))
        ) {
          void ensureOpenCodeHarnessOnDemand();
        }
        return sendJson(res, extMut.status ?? 200, extMut.payload);
      }
      const voiceUpdMut = await handleVoiceAndUpdaterMutationRoute(method, pathname, body, { store, updaterBaseDir: store.dataDir });
      if (voiceUpdMut.handled) return sendJson(res, voiceUpdMut.status ?? 200, voiceUpdMut.payload);
      const settingsMut = await handleSettingsMutationRoute(store, method, pathname, body, matchPath);
      if (settingsMut.handled) return sendJson(res, settingsMut.status ?? 200, settingsMut.payload);
      const composioMut = await handleComposioMutationRoute(store, method, pathname, body, matchPath);
      if (composioMut.handled) return sendJson(res, composioMut.status ?? 200, composioMut.payload);
      const pluginsI18nMut = await handlePluginsI18nMutationRoute(store, method, pathname, body, matchPath);
      if (pluginsI18nMut.handled) return sendJson(res, pluginsI18nMut.status ?? 200, pluginsI18nMut.payload);
      const p2pMut = await p2pMiniApp.handleMutation(method, pathname, body, matchPath);
      if (p2pMut.handled) return sendJson(res, p2pMut.status ?? 200, p2pMut.payload);

      if (method === "POST" && pathname === "/api/connect/mobile/config") {
        remoteAccessMgr.updateConfig({
          tunnelEnabled: typeof body.tunnelEnabled === "boolean" ? body.tunnelEnabled : undefined,
          customDomain: typeof body.customDomain === "string" ? body.customDomain : undefined,
          rotateToken: body.rotateToken === true,
          revokeDevices: body.revokeDevices === true,
          requireLanAuth: typeof body.requireLanAuth === "boolean" ? body.requireLanAuth : undefined,
          remoteControlEnabled:
            typeof body.remoteControlEnabled === "boolean" ? body.remoteControlEnabled : undefined,
        });
        if (!remoteAccessMgr.isRemoteControlEnabled()) {
          remoteControlMgr.stopCaffeinate();
        }
        const snap = store.getSnapshot();
        const status = await remoteAccessMgr.getMobileConnectStatus(snap.me.deviceName || os.hostname());
        sendJson(res, 200, status);
        return;
      }

      if (method === "POST" && pathname === "/api/connect/mobile/pair") {
        const headerDevId = Array.isArray(req.headers["x-threepace-device-id"])
          ? req.headers["x-threepace-device-id"][0]
          : req.headers["x-threepace-device-id"];
        const paired = remoteAccessMgr.pairDevice({
          deviceId:
            typeof body.deviceId === "string" && body.deviceId.trim()
              ? body.deviceId.trim()
              : typeof headerDevId === "string" && headerDevId.trim()
                ? headerDevId.trim()
                : undefined,
          deviceName: typeof body.deviceName === "string" ? body.deviceName : undefined,
          platform: typeof body.platform === "string" ? body.platform : "ios",
          channel: typeof body.channel === "string" ? body.channel : undefined,
          lastIp: req.socket?.remoteAddress ?? undefined,
        });
        sendJson(res, 200, {
          ok: true,
          deviceId: paired.device.id,
          deviceToken: paired.deviceToken,
          device: paired.device,
          devCockpit: (process.env.THREE_PACE_MODE ?? "").trim().toLowerCase() === "dev",
        });
        return;
      }

      if (method === "DELETE" && (params = matchPath(pathname, "/api/connect/mobile/devices/:deviceId"))) {
        const targetDeviceId = decodeURIComponent(params.deviceId ?? "").trim();
        if (!targetDeviceId) {
          sendJson(res, 400, { ok: false, error: "missing_device_id", message: "缺少设备 ID" });
          return;
        }
        const revoked = remoteAccessMgr.revokeDevice(targetDeviceId);
        removeMobilePushDevice(targetDeviceId, store.dataDir);
        const snap = store.getSnapshot();
        const status = await remoteAccessMgr.getMobileConnectStatus(snap.me.deviceName || os.hostname());
        sendJson(res, 200, {
          ok: true,
          revoked: revoked.revoked,
          remainingCount: revoked.remainingCount,
          status,
        });
        return;
      }

      if (method === "POST" && pathname === "/api/mobile/push/register") {
        try {
          const device = registerMobilePushDevice(
            {
              deviceId: String(body.deviceId ?? ""),
              deviceName: typeof body.deviceName === "string" ? body.deviceName : undefined,
              pushToken: String(body.pushToken ?? ""),
              gatewayUrl: String(body.gatewayUrl ?? ""),
              platform: typeof body.platform === "string" ? body.platform : undefined,
              bundleId: typeof body.bundleId === "string" ? body.bundleId : undefined,
              sandbox: typeof body.sandbox === "boolean" ? body.sandbox : undefined,
            },
            store.dataDir,
          );
          sendJson(res, 200, {
            ok: true,
            device: { ...device, pushToken: redactPushToken(device.pushToken) },
          });
        } catch (err) {
          sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }
      if (
        (method === "DELETE" && pathname === "/api/mobile/push/register") ||
        (method === "POST" && pathname === "/api/mobile/push/unregister")
      ) {
        const deviceId =
          typeof body.deviceId === "string" && body.deviceId.trim()
            ? body.deviceId.trim()
            : (url.searchParams.get("deviceId") ?? "").trim() || undefined;
        const pushToken =
          typeof body.pushToken === "string" && body.pushToken.trim()
            ? body.pushToken.trim()
            : (url.searchParams.get("pushToken") ?? "").trim() || undefined;
        if (!deviceId && !pushToken) {
          sendJson(res, 400, { ok: false, error: "Missing deviceId or pushToken" });
          return;
        }
        const out = unregisterMobilePushDevice({ deviceId, pushToken }, store.dataDir);
        sendJson(res, 200, { ok: true, removed: out.removed, removedCount: out.removedCount });
        return;
      }
      if (method === "POST" && pathname === "/api/mobile/push/test") {
        const pushRes = await notifyPairedMobiles({ kind: "test" }, { baseDir: store.dataDir });
        sendJson(res, 200, pushRes);
        return;
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/mobile/push/:deviceId"))) {
        const removed = removeMobilePushDevice(params.deviceId!, store.dataDir);
        sendJson(res, 200, { ok: true, removed });
        return;
      }
      if (method === "POST" && pathname === "/api/desktop/presence") {
        recordDesktopActivity();
        sendJson(res, 200, { ok: true, at: Date.now() });
        return;
      }

      if (method === "POST" && pathname === "/api/p2p/profile") {
        sendJson(res, 200, p2pMiniApp.sync.getLocalProfilePayload());
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/profile/lookup") {
        const rawInput = String(
          body.uri ??
            body.friendQrUri ??
            body.card ??
            body.nodeCard ??
            body.irohNodeId ??
            body.nodeId ??
            body.shareCard ??
            "",
        ).trim();
        const normalized = normalizeFriendInput(rawInput);
        const nodeCard = normalized.nodeCard || rawInput;
        const peerUrl = typeof body.peerUrl === "string" ? body.peerUrl : undefined;
        const timeoutMs = typeof body.timeoutMs === "number" ? body.timeoutMs : undefined;
        const lookedUp = await p2pMiniApp.sync.lookupPeerProfile(nodeCard, { peerUrl, timeoutMs });
        sendJson(res, 200, lookedUp);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/friend-request") {
        const out = p2pMiniApp.sync.handleIncomingFriendRequest(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/friend-accept") {
        const out = p2pMiniApp.sync.handleIncomingFriendAccept(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/friend-remove") {
        const out = p2pMiniApp.sync.handleIncomingFriendRemove(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/group-invite") {
        const out = p2pMiniApp.sync.handleIncomingGroupInvite(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/group-remove") {
        const out = p2pMiniApp.sync.handleIncomingGroupRemove(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/project-invite") {
        const out = p2pMiniApp.sync.handleIncomingProjectInvite(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/project-remove") {
        const out = p2pMiniApp.sync.handleIncomingProjectRemove(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/profile-update") {
        const out = p2pMiniApp.sync.handleIncomingProfileUpdate(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/bot-profile-update") {
        const out = p2pMiniApp.sync.handleIncomingBotProfileUpdate(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/sync/doc") {
        const out = p2pMiniApp.sync.handleIncomingDocSync(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/sync/miniapp-state") {
        const out = p2pMiniApp.sync.handleIncomingMiniAppStateSync(body);
        const status = out.ok
          ? 200
          : out.error?.includes("Rejected")
            ? 403
            : out.error?.includes("not found")
              ? 404
              : 400;
        sendJson(res, status, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/sync/read-receipt") {
        const out = p2pMiniApp.sync.handleIncomingReadReceipt(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/sync/typing") {
        const out = p2pMiniApp.sync.handleIncomingTypingSignal(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/sync/wakeup") {
        const out = p2pMiniApp.sync.handleIncomingWakeup(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/task-card-action") {
        const out = p2pMiniApp.sync.handleIncomingTaskCardAction(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/miniapp-proxy") {
        const out = await p2pMiniApp.sync.handleIncomingMiniAppProxy(body);
        const status = out.ok
          ? 200
          : out.error?.includes("Forbidden") || out.error?.includes("Unauthorized")
            ? 403
            : out.error?.includes("not found")
              ? 404
              : 400;
        sendJson(res, status, out);
        return;
      }
      if (method === "POST" && pathname === "/api/p2p/peer-file") {
        const out = p2pMiniApp.sync.handleIncomingPeerFileRequest(body);
        const status = out.ok
          ? 200
          : out.error?.includes("Forbidden") || out.error?.includes("Unauthorized")
            ? 403
            : out.error?.includes("not found")
              ? 404
              : 400;
        sendJson(res, status, out);
        return;
      }
      if (method === "POST" && (pathname === "/api/internal/notify" || pathname === "/api/notifiers/send")) {
        const rawText = typeof body.text === "string" ? body.text : "";
        if (!rawText.trim()) {
          sendJson(res, 400, { ok: false, error: "text is required" });
          return;
        }
        const rawThreadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
        const rawGroupId = typeof body.groupId === "string" ? body.groupId.trim() : "";
        const rawGroupName = typeof body.groupName === "string" ? body.groupName.trim() : "";
        const rawTarget = typeof body.target === "string" ? body.target.trim() : "";
        const senderName =
          typeof body.senderName === "string" && body.senderName.trim() ? body.senderName.trim() : "通知器";
        const notifierBadge =
          typeof body.badge === "string" && body.badge.trim() ? body.badge.trim() : "通知器";
        const notifierColor =
          typeof body.color === "string" && body.color.trim() ? body.color.trim() : null;
        const senderAvatarUrl =
          typeof body.avatarUrl === "string" && body.avatarUrl.trim() ? body.avatarUrl.trim() : null;
        const notifyTarget =
          body.notifyTarget === "owner_only" ||
          body.notifyTarget === "room_all" ||
          body.notifyTarget === "specific_members"
            ? body.notifyTarget
            : undefined;
        const notifyMemberIds = Array.isArray(body.notifyMemberIds)
          ? Array.from(
              new Set(
                body.notifyMemberIds
                  .map((id) => (typeof id === "string" ? id.trim() : ""))
                  .filter((id) => id.length > 0),
              ),
            )
          : [];

        const notifyOutcome = store.mutate("notifier_message", (snap, helpers) => {
          const now = Date.now();
          const makeNotifierMsg = (tid: string): Message => ({
            id: `msg_notify_${crypto.randomBytes(6).toString("hex")}`,
            threadId: tid,
            role: "bot",
            kind: "text",
            isNotifier: true,
            senderName,
            notifierBadge,
            notifierColor,
            senderAvatarUrl,
            text: rawText,
            createdAt: now,
          });
          const pushOwnerInbox = () => {
            const inbox = (snap.inbox ??= []);
            inbox.unshift({
              id: `inb_notify_${crypto.randomBytes(6).toString("hex")}`,
              kind: "script_routine_alert",
              title: senderName,
              body: rawText,
              summary: rawText.trim().slice(0, 180),
              fromNodeId: "local_notifier",
              fromName: senderName,
              status: "info",
              read: false,
              bucket: "reminders",
              sourceChannel: "internal",
              createdAt: now,
              metadata: { notifyTarget: notifyTarget ?? "owner_only" },
            });
            if (inbox.length > 5000) inbox.length = 5000;
          };

          if (notifyTarget === "owner_only") {
            pushOwnerInbox();
            const assistantBot =
              (snap.me.assistantBotId ? snap.bots.find((b) => b.id === snap.me.assistantBotId) : null) ??
              snap.bots.find((b) => !b.isRemoteFriendBot) ??
              snap.bots[0];
            const ownerDm = assistantBot
              ? snap.threads.find((t) => t.id === assistantBot.dmThreadId)
              : snap.threads.find((t) => t.kind === "bot_dm");
            if (ownerDm) {
              const msg = makeNotifierMsg(ownerDm.id);
              (snap.messagesByThread[ownerDm.id] ??= []).push(msg);
              ownerDm.hidden = false;
              ownerDm.lastMessagePreview = rawText.trim().slice(0, 120);
              ownerDm.lastMessageAt = Math.max(ownerDm.lastMessageAt || 0, now);
              helpers.emitMessage(msg);
              return { ok: true as const, threadId: ownerDm.id, message: msg, p2pMessages: [] as Message[] };
            }
            return {
              ok: true as const,
              threadId: "inbox",
              message: makeNotifierMsg("inbox"),
              p2pMessages: [] as Message[],
            };
          }

          if (notifyTarget === "specific_members") {
            const wanted = new Set(notifyMemberIds.map((m) => m.toLowerCase()));
            const matchedThreadIds: string[] = [];
            const seen = new Set<string>();
            for (const friend of snap.friends ?? []) {
              const matched =
                wanted.has(friend.id.toLowerCase()) ||
                wanted.has(friend.irohNodeId.toLowerCase()) ||
                wanted.has(friend.dmThreadId.toLowerCase()) ||
                wanted.has(friend.name.trim().toLowerCase());
              if (matched && friend.dmThreadId && !seen.has(friend.dmThreadId)) {
                if (snap.threads.some((t) => t.id === friend.dmThreadId)) {
                  seen.add(friend.dmThreadId);
                  matchedThreadIds.push(friend.dmThreadId);
                }
              }
            }
            if (matchedThreadIds.length > 0) {
              const delivered: Message[] = [];
              for (const tid of matchedThreadIds) {
                const thread = snap.threads.find((t) => t.id === tid);
                if (!thread) continue;
                const msg = makeNotifierMsg(tid);
                (snap.messagesByThread[tid] ??= []).push(msg);
                thread.hidden = false;
                thread.lastMessagePreview = rawText.trim().slice(0, 120);
                thread.lastMessageAt = Math.max(thread.lastMessageAt || 0, now);
                helpers.emitMessage(msg);
                delivered.push(msg);
              }
              return {
                ok: true as const,
                threadId: delivered[0]!.threadId,
                message: delivered[0]!,
                p2pMessages: delivered,
              };
            }
            // Fallback to owner inbox if no member DM matched (never broadcast to group peers)
            pushOwnerInbox();
            return {
              ok: true as const,
              threadId: "inbox",
              message: makeNotifierMsg("inbox"),
              p2pMessages: [] as Message[],
            };
          }

          const resolveTargetThread = () => {
            if (rawThreadId) {
              const byId = snap.threads.find((t) => t.id === rawThreadId);
              if (byId) return byId;
            }
            if (rawGroupId) {
              const group = snap.groups.find((g) => g.id === rawGroupId);
              if (group) {
                const byGroupThread = snap.threads.find((t) => t.id === group.threadId || t.targetId === group.id);
                if (byGroupThread) return byGroupThread;
              }
              const directByGroup = snap.threads.find((t) => t.kind === "group" && t.targetId === rawGroupId);
              if (directByGroup) return directByGroup;
            }
            const nameCandidate = rawGroupName || rawTarget;
            if (nameCandidate) {
              // Exact threadId / groupId match when passed via `target`
              const exactThread = snap.threads.find((t) => t.id === nameCandidate);
              if (exactThread) return exactThread;
              const exactGroup = snap.groups.find((g) => g.id === nameCandidate);
              if (exactGroup) {
                const byGroupThread = snap.threads.find((t) => t.id === exactGroup.threadId || t.targetId === exactGroup.id);
                if (byGroupThread) return byGroupThread;
              }
              const lower = nameCandidate.toLowerCase();
              const groupByName =
                snap.groups.find((g) => g.name.trim().toLowerCase() === lower) ??
                snap.groups.find((g) => g.name.trim().toLowerCase().includes(lower));
              if (groupByName) {
                const byGroupThread = snap.threads.find((t) => t.id === groupByName.threadId || t.targetId === groupByName.id);
                if (byGroupThread) return byGroupThread;
              }
              const threadByTitle =
                snap.threads.find((t) => t.title.trim().toLowerCase() === lower) ??
                snap.threads.find((t) => t.title.trim().toLowerCase().includes(lower));
              if (threadByTitle) return threadByTitle;
            }
            return null;
          };

          const targetThread = resolveTargetThread();
          if (!targetThread) {
            return { ok: false as const, error: "Target thread or group not found" };
          }

          const msg = makeNotifierMsg(targetThread.id);
          const list = (snap.messagesByThread[targetThread.id] ??= []);
          list.push(msg);
          targetThread.hidden = false;
          targetThread.lastMessagePreview = rawText.trim().slice(0, 120);
          targetThread.lastMessageAt = Math.max(targetThread.lastMessageAt || 0, now);
          helpers.emitMessage(msg);
          return { ok: true as const, threadId: targetThread.id, message: msg, p2pMessages: [msg] };
        });

        if (!notifyOutcome.ok) {
          sendJson(res, 404, notifyOutcome);
          return;
        }
        // Sync to P2P peers only for room_all / specific_members (never for owner_only)
        for (const p2pMsg of notifyOutcome.p2pMessages) {
          pushMessageToP2pIfRegistered(store, p2pMsg.threadId, p2pMsg);
        }
        // NOTE: By default (triggerMentionWakeup !== true), NEVER wakes any AI bot (0 AI, 0 token cost).
        sendJson(res, 200, {
          ok: true,
          threadId: notifyOutcome.threadId,
          message: notifyOutcome.message,
        });
        return;
      }

      if (method === "POST" && (pathname === "/api/internal/workflow-progress" || pathname === "/api/workflow-progress")) {
        const op = typeof body.op === "string" ? body.op.trim().toLowerCase() : "";
        const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
        if (!threadId) {
          sendJson(res, 400, { ok: false, error: "threadId is required" });
          return;
        }
        if (op !== "start" && op !== "step" && op !== "gate" && op !== "finish") {
          sendJson(res, 400, { ok: false, error: `Unsupported workflow-progress op: ${op || "(empty)"}` });
          return;
        }
        const now = Date.now();
        const normalizeStepStatus = (raw: unknown): "pending" | "running" | "done" | "blocked" => {
          const s = String(raw ?? "").trim().toLowerCase();
          if (s === "running" || s === "in_progress") return "running";
          if (s === "done" || s === "completed" || s === "success") return "done";
          if (s === "blocked" || s === "failed" || s === "error") return "blocked";
          return "pending";
        };

        const outcome = store.mutate("workflow_progress_update", (snap, helpers) => {
          const msgs = (snap.messagesByThread[threadId] ??= []);
          const requestedTaskLineId =
            typeof body.taskLineId === "string" && body.taskLineId.trim() ? body.taskLineId.trim() : "";
          const requestedBotId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : "";
          const bot =
            (requestedBotId ? snap.bots.find((b) => b.id === requestedBotId) : null) ??
            snap.bots.find((b) => b.dmThreadId === threadId) ??
            snap.bots.find((b) => !b.isRemoteFriendBot) ??
            null;
          const leadBotId = requestedBotId || bot?.id || "bot_system";
          const senderName = bot?.name || "Workflow";

          const findExistingMsg = (tlId: string): Message | undefined => {
            if (!tlId) return undefined;
            for (let i = msgs.length - 1; i >= 0; i -= 1) {
              const m = msgs[i];
              if (m?.liveTaskCard?.taskLineId === tlId) return m;
            }
            return undefined;
          };

          if (op === "start") {
            const requestedCardMessageId =
              typeof body.cardMessageId === "string" && body.cardMessageId.trim()
                ? body.cardMessageId.trim()
                : null;
            const anchorMsg = findActiveBubbleAnchorMessage(snap, threadId, leadBotId, {
              preferredCardMessageId: requestedCardMessageId,
              preferredTaskLineId: requestedTaskLineId || null,
            });
            const taskLineId =
              requestedTaskLineId ||
              anchorMsg?.liveTaskCard?.taskLineId ||
              `wf_prog_${now}_${Math.random().toString(36).slice(2, 7)}`;
            const title =
              typeof body.title === "string" && body.title.trim()
                ? body.title.trim()
                : anchorMsg?.liveTaskCard?.title || "自动化工作流执行中";
            const rawSteps = Array.isArray(body.steps) ? body.steps : [];
            const steps: NonNullable<LiveTaskCardPayload["steps"]> = rawSteps.map((st, idx) => {
              const rec = st && typeof st === "object" ? (st as Record<string, unknown>) : {};
              const stepStatus = normalizeStepStatus(rec.status);
              return {
                id: typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `step_${idx + 1}`,
                title: typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : `步骤 ${idx + 1}`,
                status: stepStatus,
                ...(typeof rec.assigneeName === "string" && rec.assigneeName.trim()
                  ? { prompt: rec.assigneeName.trim() }
                  : {}),
                ...(stepStatus === "running" ? { startedAt: now } : {}),
                ...(stepStatus === "done" ? { completedAt: now } : {}),
              };
            });

            const card: LiveTaskCardPayload = {
              taskLineId,
              mode: anchorMsg?.liveTaskCard?.mode ?? "solo",
              specEnabled: anchorMsg?.liveTaskCard?.specEnabled ?? false,
              approvalRequired: anchorMsg?.liveTaskCard?.approvalRequired ?? false,
              phase: "running",
              leadBotId,
              title,
              startedAt: anchorMsg?.liveTaskCard?.startedAt ?? now,
              updatedAt: now,
              steps: steps.length > 0 ? steps : (anchorMsg?.liveTaskCard?.steps ?? []),
            };

            if (anchorMsg) {
              anchorMsg.kind = "task_card";
              anchorMsg.text = title;
              anchorMsg.liveTaskCard = card;
              const linkedTl = (snap.taskLines ?? []).find(
                (t) => t.id === taskLineId || t.cardMessageId === anchorMsg.id,
              );
              if (linkedTl) {
                linkedTl.cardMessageId = anchorMsg.id;
                linkedTl.liveTaskCard = structuredClone(card);
              }
              const thread = snap.threads.find((t) => t.id === threadId);
              if (thread) {
                thread.lastMessagePreview = title.slice(0, 120);
                thread.lastMessageAt = now;
              }
              helpers.emitMessage(anchorMsg);
              return { ok: true as const, created: false, taskLineId, message: structuredClone(anchorMsg) };
            }

            const msg: Message = {
              id: `msg_wf_${now}_${Math.random().toString(36).slice(2, 7)}`,
              threadId,
              role: "bot",
              senderBotId: leadBotId,
              senderName,
              kind: "task_card",
              text: title,
              liveTaskCard: card,
              createdAt: now,
            };
            msgs.push(msg);
            const thread = snap.threads.find((t) => t.id === threadId);
            if (thread) {
              thread.lastMessagePreview = title.slice(0, 120);
              thread.lastMessageAt = now;
            }
            helpers.emitMessage(msg);
            return { ok: true as const, created: true, taskLineId, message: structuredClone(msg) };
          }

          if (!requestedTaskLineId) {
            return { ok: false as const, status: 400, error: "taskLineId is required for step/gate/finish" };
          }
          const existing = findExistingMsg(requestedTaskLineId);
          if (!existing || !existing.liveTaskCard) {
            return {
              ok: false as const,
              status: 404,
              error: `Live task card not found for taskLineId=${requestedTaskLineId}`,
            };
          }

          if (op === "step") {
            const stepId = typeof body.stepId === "string" ? body.stepId.trim() : "";
            if (!stepId) {
              return { ok: false as const, status: 400, error: "stepId is required for op=step" };
            }
            const nextStatus = normalizeStepStatus(body.status);
            const steps = [...(existing.liveTaskCard.steps ?? [])];
            const idx = steps.findIndex((s) => s.id === stepId);
            const detail = typeof body.detail === "string" && body.detail.trim() ? body.detail.trim() : undefined;
            const stepTitle = typeof body.title === "string" && body.title.trim() ? body.title.trim() : undefined;
            const assigneeName =
              typeof body.assigneeName === "string" && body.assigneeName.trim() ? body.assigneeName.trim() : undefined;
            if (idx >= 0) {
              const prev = steps[idx]!;
              steps[idx] = {
                ...prev,
                ...(stepTitle ? { title: stepTitle } : {}),
                ...(detail || assigneeName ? { prompt: detail ?? assigneeName } : {}),
                status: nextStatus,
                ...(nextStatus === "running" && !prev.startedAt ? { startedAt: now } : {}),
                ...(nextStatus === "done" || nextStatus === "blocked" ? { completedAt: now } : {}),
              };
            } else {
              steps.push({
                id: stepId,
                title: stepTitle ?? stepId,
                ...(detail || assigneeName ? { prompt: detail ?? assigneeName } : {}),
                status: nextStatus,
                ...(nextStatus === "running" ? { startedAt: now } : {}),
                ...(nextStatus === "done" || nextStatus === "blocked" ? { completedAt: now } : {}),
              });
            }
            existing.liveTaskCard = {
              ...existing.liveTaskCard,
              phase: existing.liveTaskCard.phase === "awaiting_approval" ? "running" : existing.liveTaskCard.phase,
              steps,
              updatedAt: now,
            };
          } else if (op === "gate") {
            const gateTitle = typeof body.title === "string" && body.title.trim() ? body.title.trim() : undefined;
            const summary = typeof body.summary === "string" && body.summary.trim() ? body.summary.trim() : undefined;
            existing.liveTaskCard = {
              ...existing.liveTaskCard,
              ...(gateTitle ? { title: gateTitle } : {}),
              phase: "awaiting_approval",
              approvalRequired: true,
              updatedAt: now,
            };
            if (summary) {
              existing.text = summary;
            }
          } else if (op === "finish") {
            const rawStatus = typeof body.status === "string" ? body.status.trim().toLowerCase() : "completed";
            const finalPhase = (rawStatus === "failed" ? "failed" : "completed") as LiveTaskCardPhase;
            const summary = typeof body.summary === "string" && body.summary.trim() ? body.summary.trim() : undefined;
            const docRefs = Array.isArray(body.docRefs)
              ? body.docRefs
                  .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === "object"))
                  .map((d) => ({
                    id: typeof d.id === "string" ? d.id : "",
                    title: typeof d.title === "string" ? d.title : typeof d.id === "string" ? d.id : "文档",
                  }))
                  .filter((d) => d.id || d.title)
              : [];
            existing.liveTaskCard = {
              ...existing.liveTaskCard,
              phase: finalPhase,
              updatedAt: now,
              ...(docRefs.length > 0 ? ({ docRefs } as Record<string, unknown>) : {}),
            };
            if (summary) {
              existing.text =
                docRefs.length > 0
                  ? `${summary}\n\n相关文档：${docRefs.map((d) => d.title).join("、")}`
                  : summary;
            } else if (docRefs.length > 0) {
              existing.text = `${existing.liveTaskCard.title}\n\n相关文档：${docRefs.map((d) => d.title).join("、")}`;
            }
          }

          const thread = snap.threads.find((t) => t.id === threadId);
          if (thread) {
            thread.lastMessagePreview = existing.text.slice(0, 120);
            thread.lastMessageAt = now;
          }
          return { ok: true as const, created: false, taskLineId: requestedTaskLineId, message: structuredClone(existing) };
        });

        if (!outcome.ok) {
          sendJson(res, outcome.status ?? 400, { ok: false, error: outcome.error });
          return;
        }
        if (!outcome.created) {
          store.broadcast({
            type: "message_updated",
            threadId,
            message: outcome.message,
            at: now,
          } as unknown as Parameters<typeof store.broadcast>[0]);
        }
        pushMessageToP2pIfRegistered(store, threadId, outcome.message);
        sendJson(res, 200, {
          ok: true,
          taskLineId: outcome.taskLineId,
          messageId: outcome.message.id,
          liveTaskCard: outcome.message.liveTaskCard,
        });
        return;
      }

      if (method === "PATCH" && pathname === "/api/p2p/remote-debug-grants") {
        const VALID_POLICIES = new Set<RemoteDebugPolicy>(["off", "readonly", "write_approve", "rw_approve", "full"]);
        const result = store.mutate("p2p_remote_debug_grants_update", (snap) => {
          const currentAllowed = new Set(
            Array.isArray(snap.me.remoteDebugAllowedFriendIds)
              ? snap.me.remoteDebugAllowedFriendIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
              : [],
          );
          const policies: Record<string, RemoteDebugPolicy> = {
            ...(snap.me.remoteDebugPolicies ?? {}),
          };

          if (Array.isArray(body.allowedFriendIds)) {
            const next = Array.from(
              new Set(
                body.allowedFriendIds
                  .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
                  .map((id) => id.trim()),
              ),
            );
            const nextSet = new Set(next);
            for (const fid of Object.keys(policies)) {
              if (!nextSet.has(fid)) policies[fid] = "off";
            }
            for (const fid of next) {
              if (!policies[fid] || policies[fid] === "off") policies[fid] = "full";
            }
            snap.me.remoteDebugAllowedFriendIds = next;
            snap.me.remoteDebugPolicies = policies;
            return { allowedFriendIds: next, remoteDebugPolicies: policies };
          }

          if (typeof body.friendId === "string" && body.friendId.trim()) {
            const fid = body.friendId.trim();
            let nextPolicy: RemoteDebugPolicy | null = null;
            if (typeof body.policy === "string" && VALID_POLICIES.has(body.policy as RemoteDebugPolicy)) {
              nextPolicy = body.policy as RemoteDebugPolicy;
            } else if (typeof body.allowed === "boolean") {
              nextPolicy = body.allowed ? "full" : "off";
            }
            if (nextPolicy !== null) {
              policies[fid] = nextPolicy;
              if (nextPolicy !== "off") {
                currentAllowed.add(fid);
              } else {
                currentAllowed.delete(fid);
              }
            }
            const next = Array.from(currentAllowed);
            snap.me.remoteDebugAllowedFriendIds = next;
            snap.me.remoteDebugPolicies = policies;
            return { allowedFriendIds: next, remoteDebugPolicies: policies };
          }

          const next = Array.from(currentAllowed);
          snap.me.remoteDebugAllowedFriendIds = next;
          snap.me.remoteDebugPolicies = policies;
          return { allowedFriendIds: next, remoteDebugPolicies: policies };
        });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (method === "POST" && pathname === "/api/inbox/bodies") {
        const rawIds = Array.isArray(body.ids) ? body.ids : [];
        const idSet = new Set(
          rawIds
            .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
            .slice(0, 60),
        );
        const bodies: Record<string, string> = {};
        if (idSet.size > 0) {
          const inboxList = store.getSnapshot().inbox ?? [];
          for (const item of inboxList) {
            if (!idSet.has(item.id)) continue;
            const rec = item as InboxItem & { body?: string };
            if (typeof rec.body === "string") {
              bodies[item.id] = rec.body;
            }
          }
        }
        sendJson(res, 200, { ok: true, bodies });
        return;
      }
      if (method === "POST" && pathname === "/api/inbox/mark-all-read") {
        sendJson(res, 200, p2pMiniApp.sync.markAllInboxRead());
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/inbox/:id/respond"))) {
        const rawAction = String(body.action ?? "read").trim();
        const action: "accept" | "ignore" | "read" =
          rawAction === "accept" || rawAction === "ignore" ? rawAction : "read";
        const out = await p2pMiniApp.sync.respondInboxItem(params.id!, action);
        sendJson(res, out.ok ? 200 : 404, out);
        return;
      }

      if (method === "PATCH" && pathname === "/api/me") {
        const updated = crud.patchMe(body);
        void p2pMiniApp.sync.broadcastProfileUpdate().catch(() => {});
        sendJson(res, 200, updated);
        return;
      }

      if (method === "POST" && pathname === "/api/attachments") {
        // Optional provenance: an upload FOR a doc (e.g. a template image) is recorded against that doc when the
        // uploader may write it; bot renders later inline it by this provenance, never by template references.
        const forDocId = typeof body.docId === "string" ? body.docId.trim() : "";
        const forDoc = forDocId ? store.getSnapshotReadOnly().docs.find((d) => d.id === forDocId) : undefined;
        const uploader = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
        const saved = saveUploadedAttachment(store, body);
        if (forDoc && evaluateDocAccess(store.getSnapshotReadOnly(), forDoc, uploader, "write").allowed) {
          try {
            if (saved.attachment.localPath) recordAttachmentSource(store.dataDir, path.basename(saved.attachment.localPath), { docId: forDoc.id });
          } catch {
            // without a record the image is simply not inlined for bots (fails closed)
          }
        }
        sendJson(res, 200, saved);
        return;
      }

      if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/image-revision"))) {
        // Track 5 image editor: a lossless PNG / WebP (VP8L) revision of an image file doc (edit layers burned in). Order: write ACL
        // and the project content policy (approval cards, never a silent refusal) → the editing session's base version
        // is REQUIRED and must equal the head → the PNG is fully decoded (chunk CRCs, IHDR, exact inflated size, row
        // filters, IEND, no trailing bytes). Only then is a NEW attachment written and the doc repointed after a
        // checkpoint; any failure leaves the current attachment and version untouched.
        const doc = store.getSnapshotReadOnly().docs.find((d) => d.id === params!.docId);
        if (!doc) return sendJson(res, 404, { ok: false, code: "NOT_FOUND", error: `Doc not found: ${params.docId}` });
        const trusted = requireTrustedActor(fcGuard);
        if (!trusted.ok) return sendJson(res, trusted.status, trusted.payload);
        const decision = evaluateDocAccess(store.getSnapshotReadOnly(), doc, trusted.actor, "write");
        if (!decision.allowed) {
          return sendJson(res, 200, { ...requestDocApproval(store, doc, trusted.actor, "write", decision.reason) });
        }
        const policyCard = imageRevisionPolicyCard(store, doc, trusted.actor);
        if (policyCard) return sendJson(res, 200, policyCard);
        if (!("baseVersionId" in body) || (body.baseVersionId !== null && typeof body.baseVersionId !== "string")) {
          return sendJson(res, 400, { ok: false, code: "BASE_REQUIRED", error: "保存图片修订必须提供编辑会话的 baseVersionId（打开时的版本，尚无版本时为 null）。" });
        }
        const checked = checkImageRevisionBody(doc, body);
        if (!checked.ok) return sendJson(res, 400, { ok: false, code: checked.code, error: checked.error });
        const head = store.vault?.getHead(doc.id)?.versionId ?? null;
        if (body.baseVersionId !== head) {
          return sendJson(res, 409, { ok: false, code: "DIFF_STALE", error: "图片已在你打开后被修改，请重新打开后再保存。", headVersionId: head });
        }
        const ext = checked.mime === "image/webp" ? ".webp" : ".png";
        const baseName = (doc.fileName || doc.title || "image").replace(/\.(png|jpe?g|webp|gif|bmp|avif|tiff?|heic)$/i, "");
        const saved = saveUploadedAttachment(store, { name: `${baseName}${ext}`, mimeType: checked.mime, dataBase64: checked.base64 });
        const storedName = path.basename(saved.attachment.localPath ?? "");
        let updated: DocItem | null = null;
        try {
          recordAttachmentSource(store.dataDir, storedName, { docId: doc.id });
          updated = store.mutate("image_revision", (snap, helpers) => {
            const d = snap.docs.find((x) => x.id === doc.id);
            if (!d) return null;
            helpers.checkpointDoc(d.id, "pre_image_revision");
            // the revision is always its own restorable version (never coalesced into a previous edit)
            helpers.allocateVersionId(d.id, {
              actorKind: trusted.actor.botId ? "bot" : "person",
              actorId: trusted.actor.botId ?? trusted.actor.id ?? null,
              reason: "image_revision",
              label: "图片编辑",
            });
            d.fileAttachmentId = saved.attachment.id;
            d.fileUrl = saved.attachment.url;
            d.fileMime = checked.mime;
            d.fileName = `${baseName}${ext}`;
            d.fileSizeBytes = saved.attachment.sizeBytes;
            // the edit layers are burned into the new bitmap; a layer scene over the old attachment is obsolete
            if (isDesignContent(d.content)) d.content = "";
            d.updatedAt = Date.now();
            return structuredClone(d);
          });
        } catch (err) {
          if (saved.attachment.localPath) fs.rmSync(saved.attachment.localPath, { force: true });
          throw err;
        }
        if (!updated) {
          if (saved.attachment.localPath) fs.rmSync(saved.attachment.localPath, { force: true });
          return sendJson(res, 404, { ok: false, code: "NOT_FOUND", error: `Doc not found: ${params.docId}` });
        }
        void p2pMiniApp.sync.pushDocUpdate(updated).catch(() => {});
        return sendJson(res, 200, { ok: true, doc: updated, attachmentId: saved.attachment.id, url: saved.attachment.url, width: checked.w, height: checked.h });
      }

      if (method === "PATCH" && pathname === "/api/files/rename") {
        handleRenameFile(store, body, res);
        return;
      }

      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/messages"))) {
        const threadId = params.threadId!;
        if (isThreadRemovedByPeer(store, threadId)) {
          sendJson(res, 403, { ok: false, error: "你已被移出该会话，无法继续发送消息" });
          return;
        }
        const authed = authenticatedMessagePost(store, req, url, remoteAccessCfg, body);
        const result = postThreadMessage(store, threadId, authed.body, { capsuleReaders: authed.readers });
        const thread = store.getSnapshot().threads.find((t) => t.id === threadId);
        if (
          result.ok &&
          result.message &&
          !("deduplicated" in result && result.deduplicated) &&
          (thread?.kind === "friend_dm" || thread?.kind === "group")
        ) {
          void p2pMiniApp.sync.pushMessageToPeers(threadId, result.message).catch(() => {});
        }
        sendJson(res, 200, result);
        return;
      }
      if (method === "POST" && pathname === "/api/messages" && typeof body.threadId === "string" && body.threadId.trim()) {
        const threadId = body.threadId.trim();
        if (isThreadRemovedByPeer(store, threadId)) {
          sendJson(res, 403, { ok: false, error: "你已被移出该会话，无法继续发送消息" });
          return;
        }
        const authed = authenticatedMessagePost(store, req, url, remoteAccessCfg, body);
        const result = postThreadMessage(store, threadId, authed.body, { capsuleReaders: authed.readers });
        const thread = store.getSnapshot().threads.find((t) => t.id === threadId);
        if (
          result.ok &&
          result.message &&
          !("deduplicated" in result && result.deduplicated) &&
          (thread?.kind === "friend_dm" || thread?.kind === "group")
        ) {
          void p2pMiniApp.sync.pushMessageToPeers(threadId, result.message).catch(() => {});
        }
        sendJson(res, 200, result);
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/messages/:msgId/reactions"))) {
        const threadId = params.threadId!;
        const msgId = params.msgId!;
        const result = crud.toggleMessageReaction(
          threadId,
          msgId,
          body as { emoji?: string; userId?: string; userName?: string; avatar?: string | null },
        );
        if (!result.ok) {
          const status = typeof result.error === "string" && result.error.includes("not found") ? 404 : 400;
          sendJson(res, status, result);
          return;
        }
        const thread = store.getSnapshot().threads.find((t) => t.id === threadId);
        if (result.message && (thread?.kind === "friend_dm" || thread?.kind === "group")) {
          void p2pMiniApp.sync.pushMessageToPeers(threadId, result.message).catch(() => {});
        }
        sendJson(res, 200, result);
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/messages/:messageId/pick"))) {
        const botId = String(body.botId ?? "").trim();
        if (!botId) {
          sendJson(res, 400, { ok: false, error: "Missing botId" });
          return;
        }
        sendJson(res, 200, pickMessageForBot(store, params.threadId!, params.messageId!, botId));
        return;
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/threads/:threadId/messages/:messageId"))) {
        const deleted = deleteThreadMessage(store, params.threadId!, params.messageId!);
        p2pMiniApp.sync.recordDeletedMessageId(params.messageId!);
        sendJson(res, 200, deleted);
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/messages/:messageId/retry"))) {
        const text = typeof body.text === "string" ? body.text : undefined;
        const retryActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
        if (retryActor.untrusted) {
          sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要手机配对令牌才能重试消息" });
          return;
        }
        const retrier = messageSenderForRequest(store.getSnapshotReadOnly(), retryActor).senderUserId;
        sendJson(res, 200, retryOrEditThreadMessage(store, params.threadId!, params.messageId!, text, { retrierUserId: retrier }));
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/read"))) {
        const out = crud.markThreadRead(params.threadId!, {
          lastReadMessageId:
            typeof body.lastReadMessageId === "string"
              ? body.lastReadMessageId
              : body.lastReadMessageId === null
                ? null
                : undefined,
          lastReadAt: typeof body.lastReadAt === "number" ? body.lastReadAt : undefined,
        });
        if (out.thread.kind === "friend_dm" || out.thread.kind === "group") {
          void p2pMiniApp.sync.pushReadReceipt(out.thread, out.receipt).catch(() => {});
        }
        sendJson(res, 200, out);
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/typing"))) {
        const snap = store.getSnapshotReadOnly();
        const typingActor = resolveRequestActor(snap, req, url, remoteAccessCfg);
        if (typingActor.untrusted) {
          sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌" });
          return;
        }
        const threadId = params.threadId!;
        const thread = snap.threads.find((t) => t.id === threadId);
        if (!thread) {
          sendJson(res, 404, { ok: false, error: "Thread not found" });
          return;
        }
        const sender = messageSenderForRequest(snap, typingActor);
        const userId = sender.senderUserId || snap.me.id;
        const userName =
          (typeof body.userName === "string" && body.userName.trim()) ||
          sender.senderName ||
          snap.me.name ||
          "我";
        const expiresAt = Date.now() + 3500;
        store.broadcast({
          type: "peer_typing",
          threadId,
          userId,
          userName,
          expiresAt,
          at: Date.now(),
        } as unknown as Parameters<typeof store.broadcast>[0]);
        if (thread.kind === "friend_dm" || thread.kind === "group") {
          void p2pMiniApp.sync.sendTypingSignal?.(threadId, userName).catch(() => {});
        }
        sendJson(res, 200, { ok: true, threadId, expiresAt });
        return;
      }
      if (method === "POST" && pathname === "/api/threads/ephemeral") {
        sendJson(res, 200, crud.createEphemeralThread(body as { botId?: string }));
        return;
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/threads/ephemeral/:threadId"))) {
        sendJson(res, 200, crud.deleteEphemeralThread(params.threadId!));
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/clear"))) {
        sendJson(res, 200, clearOrCompactThread(store, params.threadId!, "clear"));
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/threads/:threadId/compact"))) {
        sendJson(res, 200, clearOrCompactThread(store, params.threadId!, "compact"));
        return;
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/threads/:threadId"))) {
        sendJson(
          res,
          200,
          crud.patchThread(
            params.threadId!,
            body as {
              pinned?: boolean;
              hidden?: boolean;
              markRead?: boolean;
              unreadCount?: number;
              loopEnabled?: boolean;
              loopMaxRounds?: number | null;
            },
          ),
        );
        return;
      }
      if (
        (method === "POST" && (params = matchPath(pathname, "/api/messages/:messageId/pin"))) ||
        (method === "PATCH" && (params = matchPath(pathname, "/api/threads/:threadId/messages/:messageId")))
      ) {
        if (typeof body.text === "string" && params.threadId) {
          const edited = store.mutate("message_edited", (snap) => {
            const m = (snap.messagesByThread[params!.threadId!] ?? []).find((x) => x.id === params!.messageId);
            if (!m) return null;
            m.text = String(body.text);
            m.editedAt = Date.now();
            return m;
          });
          if (!edited) {
            sendJson(res, 404, { ok: false, error: `Message not found: ${params.messageId}` });
            return;
          }
          if (body.pinned === undefined) {
            sendJson(res, 200, { ok: true, message: edited });
            return;
          }
        }
        sendJson(res, 200, crud.pinMessage(params.messageId!, body as { pinned?: boolean }));
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/action-cards/:cardId/resolve"))) {
        const resolution = String(body.resolution ?? body.decision ?? body.status ?? "approved_once") as Exclude<ActionCardPayload["status"], "pending">;
        const actor =
          typeof body.actorId === "string" || typeof body.actorName === "string"
            ? {
                actorId: typeof body.actorId === "string" ? body.actorId : undefined,
                actorName: typeof body.actorName === "string" ? body.actorName : undefined,
              }
            : undefined;
        const cardId = params.cardId!;
        // Anti-Self-Approval Lock for remote_debug_approval cards while under active incoming Remote Screen Control
        const snapForCard = store.getSnapshot();
        type RemoteDebugActionCard = Omit<ActionCardPayload, "kind"> & {
          kind: string;
          remoteDebugRequest?: {
            friendId: string;
            opKind?: "read" | "write";
            scope?: RemoteDebugApprovalRule["scope"];
            pattern?: string;
          };
        };
        let targetActionCard: RemoteDebugActionCard | null = null;
        for (const msgs of Object.values(snapForCard.messagesByThread)) {
          const found = msgs.find((m) => m.actionCard?.id === cardId);
          if (found?.actionCard) {
            targetActionCard = found.actionCard as unknown as RemoteDebugActionCard;
            break;
          }
        }
        if (targetActionCard && targetActionCard.kind === "remote_debug_approval") {
          const hasActiveIncomingRc = p2pMiniApp.sync
            .listIncomingRemoteControlSessions()
            .some((s) => s.status === "active");
          const rawAuth = typeof req.headers.authorization === "string" ? req.headers.authorization.trim() : "";
          const bearerMatch = rawAuth.match(/^Bearer\s+(.+)$/i);
          const hasPairedMobileToken = Boolean(
            bearerMatch?.[1] && remoteAccessCfg.pairToken && bearerMatch[1].trim() === remoteAccessCfg.pairToken,
          );
          const remoteIp = (req.socket?.remoteAddress ?? "").trim();
          const hasProxyHdr = Boolean(req.headers["x-forwarded-for"] || req.headers["x-real-ip"]);
          const isLoopbackDirect =
            !hasProxyHdr &&
            (!remoteIp ||
              remoteIp === "127.0.0.1" ||
              remoteIp === "::1" ||
              remoteIp === "::ffff:127.0.0.1");
          const isDesktopOrigin = isLoopbackDirect && !hasPairedMobileToken;
          if (hasActiveIncomingRc && isDesktopOrigin) {
            sendJson(res, 403, {
              ok: false,
              code: "REMOTE_CONTROL_ACTIVE_APPROVAL_LOCKED",
              error: "当前正在被远程控制屏幕，禁止在桌面端确认高危审批，请在手机 3pace 上确认",
            });
            return;
          }
          if (resolution === "approved_always" && targetActionCard.remoteDebugRequest?.friendId) {
            const reqMeta = targetActionCard.remoteDebugRequest;
            store.mutate("remote_debug_permanent_rule_add", (snap) => {
              const rules = (snap.me.remoteDebugPermanentRules ??= []);
              const newRule: RemoteDebugApprovalRule = {
                id: `rdr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                friendId: reqMeta.friendId,
                scope: reqMeta.scope ?? (reqMeta.opKind === "read" ? "read" : "write"),
                ...(reqMeta.pattern ? { pattern: reqMeta.pattern } : {}),
                createdAt: Date.now(),
              };
              rules.push(newRule);
            });
          }
        }
        // If this ActionCard belongs to a paused WorkflowNetRun gate, resume/reject the DAG directly
        // without triggering resolveActionCard's execution_plan silentResume bot turn.
        const pendingWfRun = listWorkflowNetRuns(store).find(
          (r) => r.status === "waiting_gate" && r.pendingGateCardId === cardId,
        );
        if (pendingWfRun) {
          const gateDecision = resolution === "denied" ? "reject" : "approve";
          const gateRes = await resolveWorkflowNetGate(store, pendingWfRun.id, {
            decision: gateDecision,
            comment: typeof body.comment === "string" ? body.comment : undefined,
          });
          sendJson(res, gateRes.status ?? (gateRes.ok ? 200 : 400), {
            ok: gateRes.ok,
            workflowNetRun: gateRes.run,
            ...(gateRes.error ? { error: gateRes.error } : {}),
          });
          return;
        }
        sendJson(res, 200, resolveActionCard(store, params.cardId!, resolution, actor));
        return;
      }

      if (method === "POST" && pathname === "/api/projects") {
        const created = crud.createProject(body);
        if (created.project.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendProjectInvite(created.project).catch(() => {});
        }
        return sendJson(res, 200, created);
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/projects/:projectId/permissions"))) {
        const added = crud.addProjectCustomPermission(params.projectId!, body);
        if (added.project.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendProjectInvite(added.project).catch(() => {});
        }
        return sendJson(res, 200, added);
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/projects/:projectId/permissions/:permId"))) {
        const removed = crud.deleteProjectCustomPermission(params.projectId!, params.permId!);
        if (removed.project.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendProjectInvite(removed.project).catch(() => {});
        }
        return sendJson(res, 200, removed);
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/projects/:projectId/permissions"))) {
        const updated = crud.patchProjectPermissions(params.projectId!, body);
        if (updated.project.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendProjectInvite(updated.project).catch(() => {});
        }
        return sendJson(res, 200, updated);
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/projects/:projectId/roles"))) {
        const updated = crud.patchProjectRoles(params.projectId!, body);
        if (updated.project.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendProjectInvite(updated.project).catch(() => {});
        }
        return sendJson(res, 200, updated);
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/projects/:projectId"))) {
        const prevProject = store.getSnapshot().projects.find((p) => p.id === params!.projectId);
        const prevMemberFriendIds = prevProject ? [...prevProject.memberFriendIds] : [];
        const updated = crud.patchProject(params.projectId!, body);
        const nextSet = new Set(updated.project.memberFriendIds);
        const removedFriendIds = prevMemberFriendIds.filter((id) => !nextSet.has(id));
        const shouldBroadcastProjectSync =
          "normDocs" in body ||
          "sharedMarkdown" in body ||
          "name" in body ||
          "description" in body ||
          "botIds" in body ||
          "memberBotIds" in body ||
          "contentPolicy" in body ||
          "permissions" in body ||
          "customPermissions" in body ||
          "memberFriendIds" in body;
        if (shouldBroadcastProjectSync && updated.project.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendProjectInvite(updated.project).catch(() => {});
        }
        if (removedFriendIds.length > 0) {
          const projectGroupIds = store
            .getSnapshot()
            .groups.filter((g) => g.projectId === updated.project.id)
            .map((g) => g.id);
          void p2pMiniApp.sync
            .sendProjectRemove(updated.project, removedFriendIds, { groupIds: projectGroupIds })
            .catch(() => {});
          for (const item of updated.cascadedGroupRemovals ?? []) {
            if (item.removedFriendIds.length > 0) {
              void p2pMiniApp.sync.sendGroupRemove(item.groupId, item.removedFriendIds).catch(() => {});
            }
          }
        }
        return sendJson(res, 200, updated);
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/projects/:projectId"))) {
        const deleted = crud.deleteProject(params.projectId!);
        if (deleted.memberFriendIds.length > 0) {
          void p2pMiniApp.sync
            .sendProjectRemove(
              { id: params.projectId!, name: deleted.projectName },
              deleted.memberFriendIds,
              { groupIds: deleted.groupIds },
            )
            .catch(() => {});
        }
        return sendJson(res, 200, deleted);
      }

      if (method === "POST" && pathname === "/api/friends") {
        const rawFriendInput = String(
          body.irohNodeId ?? body.uri ?? body.friendQrUri ?? body.card ?? body.nodeCard ?? body.nodeId ?? "",
        ).trim();
        const normalizedFriend = normalizeFriendInput(rawFriendInput);
        const friendBody = {
          ...body,
          ...(normalizedFriend.nodeCard ? { irohNodeId: normalizedFriend.nodeCard } : {}),
          ...(!(typeof body.name === "string" && body.name.trim()) && normalizedFriend.name
            ? { name: normalizedFriend.name }
            : {}),
        };
        const created = crud.createFriend(friendBody);
        const greeting = typeof body.greeting === "string" ? body.greeting : undefined;
        const peerUrl = typeof body.peerUrl === "string" ? body.peerUrl : undefined;
        const p2pDelivery = await p2pMiniApp.sync
          .sendFriendRequest(created.friend, { timeoutMs: 3_500, greeting, peerUrl })
          .catch((e) => ({ ok: false, error: String(e) }));
        return sendJson(res, 200, { ...created, p2pDelivery });
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/friends/:friendId"))) return sendJson(res, 200, crud.patchFriend(params.friendId!, body));
      if (method === "DELETE" && (params = matchPath(pathname, "/api/friends/:friendId"))) {
        const existingFriend = store.getSnapshot().friends.find((f) => f.id === params!.friendId);
        if (existingFriend) {
          await p2pMiniApp.sync.sendFriendRemove(existingFriend, { timeoutMs: 3_000 }).catch(() => {});
        }
        const deleted = crud.deleteFriend(params.friendId!);
        if (deleted.irohNodeId) {
          p2pMiniApp.sync.forgetPeer(deleted.irohNodeId, { keepFriendRemoveOutbox: true });
        }
        return sendJson(res, 200, deleted);
      }

      if (method === "POST" && pathname === "/api/groups") {
        const created = crud.createGroup(body);
        if (created.group.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendGroupInvite(created.group).catch(() => {});
        }
        return sendJson(res, 200, created);
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/groups/:groupId/leave"))) {
        const left = crud.leaveGroup(params.groupId!);
        if (left.memberFriendIds.length > 0) {
          void p2pMiniApp.sync
            .sendGroupRemove(params.groupId!, left.memberFriendIds, { selfLeave: true })
            .catch(() => {});
        }
        return sendJson(res, 200, left);
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/groups/:groupId/shared-screen"))) {
        return sendJson(res, 200, crud.patchGroupSharedScreen(params.groupId!, body));
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/groups/:groupId"))) {
        const prevGroup = store.getSnapshot().groups.find((g) => g.id === params!.groupId);
        const prevMemberFriendIds = prevGroup ? [...prevGroup.memberFriendIds] : [];
        const updated = crud.patchGroup(params.groupId!, body);
        const nextSet = new Set(updated.group.memberFriendIds);
        const removedFriendIds = prevMemberFriendIds.filter((id) => !nextSet.has(id));
        const shouldBroadcastGroupSync =
          "memberBotIds" in body ||
          "memberFriendIds" in body ||
          "name" in body ||
          "normDocs" in body ||
          "projectId" in body;
        if (shouldBroadcastGroupSync && updated.group.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendGroupInvite(updated.group).catch(() => {});
        }
        if (removedFriendIds.length > 0) {
          void p2pMiniApp.sync.sendGroupRemove(updated.group.id, removedFriendIds).catch(() => {});
        }
        return sendJson(res, 200, updated);
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/groups/:groupId"))) {
        const deleted = crud.deleteGroup(params.groupId!);
        if (deleted.memberFriendIds.length > 0) {
          void p2pMiniApp.sync.sendGroupRemove(params.groupId!, deleted.memberFriendIds).catch(() => {});
        }
        return sendJson(res, 200, deleted);
      }

      if (method === "POST" && pathname === "/api/onboarding") {
        const out = crud.completeOnboarding(body);
        return sendJson(res, out.ok ? 200 : 400, out);
      }
      if (method === "POST" && pathname === "/api/bots") return sendJson(res, 200, crud.createBot(body));
      if (method === "POST" && (params = matchPath(pathname, "/api/bots/:botId/dispatch"))) {
        const out = dispatchBotToThread(store, {
          fromBotId: params.botId!,
          targetThreadId: typeof body.targetThreadId === "string" ? body.targetThreadId : undefined,
          targetGroupId: typeof body.targetGroupId === "string" ? body.targetGroupId : undefined,
          targetGroupName: typeof body.targetGroupName === "string" ? body.targetGroupName : undefined,
          text: String(body.text ?? ""),
          workMode: body.workMode === "dispatch" ? "dispatch" : body.workMode === "chat" ? "chat" : undefined,
          dispatchStrategy: typeof body.dispatchStrategy === "string" ? body.dispatchStrategy : undefined,
          handoffWorkflowMode:
            body.handoffWorkflowMode === "discuss" || body.handoffWorkflowMode === "execute"
              ? body.handoffWorkflowMode
              : undefined,
          reportBackThreadId: typeof body.reportBackThreadId === "string" ? body.reportBackThreadId : undefined,
          hopDepth: typeof body.hopDepth === "number" ? body.hopDepth : undefined,
        });
        const status = out.ok
          ? 200
          : out.error?.includes("无权")
            ? 403
            : out.error?.includes("not found") || out.error?.includes("未找到")
              ? 404
              : 400;
        sendJson(res, status, out);
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/bots/:botId/remote-stop"))) {
        const botId = params.botId!;
        const bot = store.getSnapshot().bots.find((b) => b.id === botId);
        if (!bot) {
          sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
          return;
        }
        if (bot.isRemoteFriendBot) {
          const remoteRes = await p2pMiniApp.sync.stopRemoteBotTurn(botId);
          sendJson(res, remoteRes.status, remoteRes);
          return;
        }
        const stopped = stopLocalBotTurn(store, botId);
        sendJson(res, 200, { ok: true, stopped, botId: bot.id, botName: bot.name });
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/bots/:botId/remote-exec"))) {
        const botId = params.botId!;
        const bot = store.getSnapshot().bots.find((b) => b.id === botId);
        if (!bot) {
          sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
          return;
        }
        const command = typeof body.command === "string" ? body.command.trim() : "";
        const cwd = typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : undefined;
        if (!command) {
          sendJson(res, 400, { ok: false, error: "command is required" });
          return;
        }
        if (bot.isRemoteFriendBot) {
          const remoteRes = await p2pMiniApp.sync.execRemoteBotCommand(botId, { command, cwd });
          sendJson(res, remoteRes.status, remoteRes);
          return;
        }
        const shellBin = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
        const shellArgs = process.platform === "win32" ? ["/c", command] : ["-c", command];
        const execOutcome = await new Promise<{ ok: boolean; exitCode: number; stdout: string; stderr: string }>((resolve) => {
          execFile(
            shellBin,
            shellArgs,
            { ...(cwd && fs.existsSync(cwd) ? { cwd } : {}), timeout: 15_000, maxBuffer: 512 * 1024 },
            (err, stdout, stderr) => {
              const sanitizeBlock = (raw: string): string =>
                String(raw || "")
                  .split(/\r?\n/)
                  .map((line) => sanitizeDebugLine(line))
                  .join("\n")
                  .slice(0, 16_000);
              const exitCode =
                err && typeof (err as NodeJS.ErrnoException & { code?: number | string }).code === "number"
                  ? ((err as unknown as { code: number }).code)
                  : err
                    ? 1
                    : 0;
              resolve({
                ok: !err,
                exitCode,
                stdout: sanitizeBlock(stdout),
                stderr: sanitizeBlock(stderr || (err && !stderr ? err.message : "")),
              });
            },
          );
        });
        sendJson(res, 200, execOutcome);
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/bots/:botId/remote-kill-process"))) {
        const botId = params.botId!;
        const bot = store.getSnapshot().bots.find((b) => b.id === botId);
        if (!bot) {
          sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
          return;
        }
        const pid = typeof body.pid === "number" && Number.isInteger(body.pid) ? body.pid : 0;
        if (pid <= 0) {
          sendJson(res, 400, { ok: false, error: "Valid pid is required" });
          return;
        }
        if (bot.isRemoteFriendBot) {
          const remoteRes = await p2pMiniApp.sync.killRemoteBotProcess(botId, pid);
          sendJson(res, remoteRes.status, remoteRes);
          return;
        }
        const matched = listActiveLocalBotProcesses(store).find((p) => p.pid === pid);
        if (!matched) {
          sendJson(res, 404, { ok: false, error: `Active 3pace bot process not found for pid=${pid}` });
          return;
        }
        let killed = false;
        try {
          process.kill(pid, "SIGTERM");
          killed = true;
        } catch {
          killed = false;
        }
        sendJson(res, 200, { ok: true, killed, pid });
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/bots/:botId/remote-reset"))) {
        const botId = params.botId!;
        const bot = store.getSnapshot().bots.find((b) => b.id === botId);
        if (!bot) {
          sendJson(res, 404, { ok: false, error: `Bot not found: ${botId}` });
          return;
        }
        if (bot.isRemoteFriendBot) {
          const remoteRes = await p2pMiniApp.sync.resetRemoteBotSession(botId);
          sendJson(res, remoteRes.status, remoteRes);
          return;
        }
        const clearedSessions = clearBotCliSessions(store, botId);
        sendJson(res, 200, { ok: true, botId: bot.id, botName: bot.name, clearedSessions });
        return;
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/bots/:botId"))) {
        const patched = crud.patchBot(params.botId!, body);
        if (patched.ok && patched.bot && !patched.bot.isRemoteFriendBot) {
          const P2P_BOT_PROFILE_FIELDS = [
            "avatarShape",
            "avatarColor",
            "avatarUrl",
            "name",
            "title",
            "model",
            "engine",
            "mascotExpression",
          ];
          const hasVisibleProfileChange = P2P_BOT_PROFILE_FIELDS.some(
            (key) => (body as Record<string, unknown>)[key] !== undefined,
          );
          if (hasVisibleProfileChange) {
            void p2pMiniApp.sync.syncBotProfileToPeers(patched.bot.id).catch(() => {});
          }
        }
        return sendJson(res, 200, patched);
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/bots/:botId"))) {
        const deleted = crud.deleteBot(params.botId!);
        if (deleted.ok && Array.isArray(deleted.affectedGroupIds) && deleted.affectedGroupIds.length > 0) {
          const snapAfter = store.getSnapshot();
          for (const gid of deleted.affectedGroupIds) {
            const grp = snapAfter.groups.find((g) => g.id === gid);
            if (grp && grp.memberFriendIds.length > 0) {
              void p2pMiniApp.sync.sendGroupInvite(grp).catch(() => {});
            }
          }
        }
        return sendJson(res, 200, deleted);
      }

      if (method === "POST" && pathname === "/api/docs") {
        if (body.kind === "board") {
          // Track 4 · board creation: trusted caller only; ownership / provenance / delete records come from the
          // server; the scene goes through the same strict sanitizer + server-owned-ghost rule as a PATCH save.
          const snapRO = store.getSnapshotReadOnly();
          const actor = resolveRequestActor(snapRO, req, url, remoteAccessCfg);
          if (actor.untrusted) return sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能创建白板" });
          for (const key of BOARD_CREATE_SERVER_FIELDS) delete body[key];
          if (actor.botId) body.createdByBotId = actor.botId;
          const blank = { id: "doc_new_board", kind: "board", title: "", boardNodes: [], boardTombstones: {} } as unknown as DocItem;
          const scene = mergeClientBoardWrite(snapRO, blank, body.boardNodes ?? [], null);
          if (!scene.ok) return sendJson(res, 400, { ...scene, error: scene.reason });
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
        return sendJson(res, 200, created);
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

        return sendJson(res, 200, { ok: true, filePaths });
      }
      if (method === "POST" && pathname === "/api/docs/batch") {
        const action =
          body.action === "move_category" || body.action === "move_folder" || body.action === "delete"
            ? body.action
            : null;
        if (!action) {
          return sendJson(res, 400, { ok: false, error: 'action must be "move_category", "move_folder", or "delete"' });
        }
        const ids = Array.isArray(body.ids)
          ? body.ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
          : [];
        if (ids.length === 0) {
          return sendJson(res, 400, { ok: false, error: "ids (non-empty array) is required" });
        }
        const batchGate = action === "delete" ? authorizeBatchDelete(fcGuard, ids, body.deleteChildren === true) : requireTrustedActor(fcGuard);
        if (!batchGate.ok) return sendJson(res, batchGate.status, batchGate.payload);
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
          return sendJson(res, 200, {
            ok: true,
            updatedIds: result.updatedIds,
            categories: "categories" in result ? result.categories : [],
          });
        }
        if (action === "move_folder" && "updatedDocs" in result) {
          for (const doc of result.updatedDocs) {
            void p2pMiniApp.sync.pushDocUpdate(doc).catch(() => {});
          }
          return sendJson(res, 200, {
            ok: true,
            updatedIds: result.updatedIds,
          });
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
          return sendJson(res, 200, {
            ok: true,
            deletedIds: result.deletedIds,
          });
        }
        return sendJson(res, 200, result);
      }
      if (method === "POST" && pathname === "/api/docs/import-xlsx") {
        // Import creates a sheet: authorise the REQUEST identity (route-derived; body ids are ignored) for sheet
        // creation in the target project / group before anything is decoded or written. ActionCard, never silent.
        const importActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
        if (importActor.untrusted) return sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能导入表格" });
        const importProjectId = typeof body.projectId === "string" && body.projectId.trim() ? body.projectId.trim() : null;
        const importGroupId = typeof body.groupId === "string" && body.groupId.trim() ? body.groupId.trim() : null;
        const importDenied = authorizeSheetImport(store, importActor, importProjectId, importGroupId);
        if (importDenied) return sendJson(res, importDenied.status, importDenied.body);
        const base64 = typeof body.base64 === "string" ? body.base64 : "";
        if (!base64.trim()) {
          return sendJson(res, 400, { ok: false, error: "base64 payload is required" });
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
            if (!imported.ok) return sendJson(res, imported.code === "WORKER_UNAVAILABLE" ? 503 : 400, { ok: false, code: imported.code, error: imported.message, message: imported.message });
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
            return sendJson(res, 200, {
              ok: true,
              doc: created.doc,
              format: "xlsx",
              sheetName: first.title,
              sheetCount: imported.sheets.length,
              columnCount: first.rows[0]?.length ?? 0,
              rowCount: Math.max(0, first.rows.length - 1),
              warnings: imported.warnings,
            });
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
          return sendJson(res, 200, {
            ok: true,
            doc: created.doc,
            format: parsed.format,
            sheetName: parsed.sheetName,
            columnCount: parsed.columns.length,
            rowCount: parsed.rows.length,
          });
        } catch (err) {
          return sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/export-pdf"))) {
        const doc = store.getSnapshot().docs.find((d) => d.id === params!.docId);
        if (!doc) {
          return sendJson(res, 404, { ok: false, error: `Doc not found: ${params.docId}` });
        }
        // Authorize BEFORE reading the template body, resolving attachments or writing any output.
        const exportActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
        const exportAuth = authorizeDocExport(store, doc, exportActor);
        if (!exportAuth.ok) return sendJson(res, exportAuth.status, exportAuth.body);
        // Track 6 · deck: server-rendered per-slide SVG (client HTML ignored); bitmaps only from attachments this caller
        // may read (realpath inside attachments/, regular file, no symlink) — a missing one refuses the export (409)
        let deckImages: Map<string, Buffer> | null = null;
        if (doc.kind === "slide" && isSlideContent(doc.content)) {
          const images = slideImagesForExport(store, exportActor, doc, slideDeckOf(doc));
          if (!images.ok) return sendJson(res, 409, { ok: false, code: "DEPENDENCY_MISSING", message: images.message, error: images.message, ids: images.ids });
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
          if (err instanceof PdfExportRefusedError) return sendJson(res, 200, { ok: false, code: err.code, error: err.message, message: err.message });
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
          return;
        }
        return sendJson(res, 200, {
          ok: true,
          filename: exported.filename,
          url: exported.url,
          ...(exported.htmlFallback ? { htmlFallback: exported.htmlFallback } : {}),
          engine: exported.engine,
          ...(exported.engine === "html_only" ? { fallbackReason: formatChromePdfDiagnostic(exported.diagnostic) } : {}),
          ...(exported.diagnostic ? { diagnostic: exported.diagnostic } : {}),
        });
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/export-pptx"))) {
        // Track 6 · editable PowerPoint of a slide deck. Identity from the request context, read ACL + project export
        // policy BEFORE anything is read; bitmaps only from attachments this caller may read (realpath inside
        // attachments/, regular file, no symlink) — a missing / unreadable one refuses the whole export (409, no file).
        // Pure in-process OOXML + zip: no network, no external process.
        const doc = store.getSnapshot().docs.find((d) => d.id === params!.docId);
        if (!doc) return sendJson(res, 404, { ok: false, code: "DOC_NOT_FOUND", error: `Doc not found: ${params.docId}` });
        if (doc.kind !== "slide") return sendJson(res, 400, { ok: false, code: "BAD_REQUEST", error: "只有幻灯片可以导出 PPTX" });
        const pptxActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
        const pptxAuth = authorizeDocExport(store, doc, pptxActor);
        if (!pptxAuth.ok) return sendJson(res, pptxAuth.status, pptxAuth.body);
        const deck = slideDeckOf(doc);
        const images = slideImagesForExport(store, pptxActor, doc, deck);
        if (!images.ok) return sendJson(res, 409, { ok: false, code: "DEPENDENCY_MISSING", message: images.message, error: images.message, ids: images.ids });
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
          return;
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
          return sendJson(res, 500, { ok: false, code: "EXPORT_RECORD_FAILED", error: err instanceof Error ? err.message : String(err) });
        }
        let pptxRefused: string | null;
        try {
          pptxRefused = publishBufferExclusive(pptxBuffer, path.join(attDir, storedName), store.dataDir);
        } catch (err) {
          pptxRefused = err instanceof Error ? err.message : String(err);
        }
        if (pptxRefused) {
          removeExportArtifact(store.dataDir, storedName);
          return sendJson(res, 500, { ok: false, code: "EXPORT_PUBLISH_REFUSED", error: `导出文件未发布：${pptxRefused}` });
        }
        return sendJson(res, 200, { ok: true, filename, url: `/api/attachments/${encodeURIComponent(attId)}/${encodeURIComponent(filename)}` });
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/export-xlsx"))) {
        const doc = store.getSnapshot().docs.find((d) => d.id === params!.docId);
        if (!doc) {
          return sendJson(res, 404, { ok: false, error: `Doc not found: ${params.docId}` });
        }
        // read access + project export policy before anything is read or written (ActionCard, never a silent 403)
        const xlsxActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
        const xlsxAuth = authorizeDocExport(store, doc, xlsxActor);
        if (!xlsxAuth.ok) return sendJson(res, xlsxAuth.status, xlsxAuth.body);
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
          return;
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
          return sendJson(res, 500, { ok: false, code: "EXPORT_RECORD_FAILED", error: err instanceof Error ? err.message : String(err) });
        }
        let refused: string | null;
        try {
          refused = publishBufferExclusive(Buffer.from(xlsxBuffer), path.join(attDir, storedName), store.dataDir);
        } catch (err) {
          refused = err instanceof Error ? err.message : String(err);
        }
        if (refused) {
          removeExportArtifact(store.dataDir, storedName);
          return sendJson(res, 500, { ok: false, code: "EXPORT_PUBLISH_REFUSED", error: `导出文件未发布：${refused}` });
        }
        return sendJson(res, 200, {
          ok: true,
          filename,
          url: `/api/attachments/${encodeURIComponent(attId)}/${encodeURIComponent(filename)}`,
        });
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/transfer-owner"))) {
        // Track 8 media projects: their own manage gate first (the more specific rule), then the generic owner gate
        const mediaGate = mediaManageGate(store, req, url, remoteAccessCfg, params.docId!, "转让");
        if (mediaGate) return sendJson(res, mediaGate.status, mediaGate.payload);
        const refused = ownerActionGate(params.docId!, "转让所有权");
        if (refused) return sendJson(res, refused.status, refused.payload);
        const transferred = crud.transferDocOwner(params.docId!, {
          newOwnerFriendId: typeof body.newOwnerFriendId === "string" ? body.newOwnerFriendId : undefined,
        });
        if (transferred.ok && transferred.doc) {
          void p2pMiniApp.sync.pushDocUpdate(transferred.doc).catch(() => {});
        }
        return sendJson(res, 200, transferred);
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/share"))) {
        // Track 8 media projects: their own manage gate first (the more specific rule), then the generic owner gate
        const mediaGate = mediaManageGate(store, req, url, remoteAccessCfg, params.docId!, "分享或调整协作者");
        if (mediaGate) return sendJson(res, mediaGate.status, mediaGate.payload);
        const refused = ownerActionGate(params.docId!, "修改共享权限");
        if (refused) return sendJson(res, refused.status, refused.payload);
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
        return sendJson(res, 200, shared);
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/append"))) {
        // Track 4 · board: Markdown append would bypass the canvas model and echo the doc (board body included).
        // Refused for boards — after resolving the caller, and without returning anything of the board.
        if (store.getSnapshotReadOnly().docs.find((d) => d.id === params!.docId)?.kind === "board") {
          const actor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
          if (actor.untrusted) return sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能修改白板" });
          return sendJson(res, 400, { ok: false, code: "BOARD_APPEND_UNSUPPORTED", error: "白板不支持 Markdown 追加，请使用 board_apply_ops 或在白板中编辑" });
        }
        if (store.getSnapshotReadOnly().docs.find((d) => d.id === params!.docId)?.kind === "media") {
          // a media project is structured JSON: a text section can never be appended (any identity)
          if (resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg).untrusted) {
            const m = mediaFail(401, "PAIRING_REQUIRED", MEDIA_PAIRING_MESSAGE);
            return sendJson(res, m.status, m.payload);
          }
          const m = mediaFail(400, "MEDIA_APPEND_UNSUPPORTED", "媒体工程不支持追加文本段落，请在剪辑台编辑或通过 media_apply_ops 提交提案");
          return sendJson(res, m.status, m.payload);
        }
        if (store.getSnapshotReadOnly().docs.find((d) => d.id === params!.docId)?.kind === "slide") {
          // Track 6 · a deck is a structured scene: Markdown append would corrupt it and bypass the review (any identity)
          if (resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg).untrusted) return sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能修改幻灯片" });
          return sendJson(res, 400, { ok: false, code: "SLIDE_APPEND_UNSUPPORTED", error: "幻灯片不支持追加文本，请在幻灯片编辑器中编辑或通过 slide_apply_ops 提交提案" });
        }
        const appended = crud.appendDocSection(params.docId!, {
          heading: String(body.heading ?? ""),
          content: String(body.content ?? ""),
          dedupeKey: typeof body.dedupeKey === "string" ? body.dedupeKey : undefined,
        });
        if (appended.ok && appended.doc && appended.appended) {
          void p2pMiniApp.sync.pushDocUpdate(appended.doc).catch(() => {});
        }
        return sendJson(res, 200, appended);
      }
      // Track 4 · board: land / discard AI ghost hunks. Identity from the request context only; doc-level write ACL
      // (bot limits included) before anything changes; a denial is an approval card, never a silent 403.
      if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/board/reviews/:reviewId"))) {
        const decision = body.decision === "accept" || body.decision === "reject" ? body.decision : null;
        if (!decision) return sendJson(res, 400, { ok: false, code: "BAD_REQUEST", error: "decision must be 'accept' or 'reject'" });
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
        else return sendJson(res, 400, { ok: false, code: "BAD_REQUEST", error: '需要 scope: "all" 或非空的 hunkIds 列表' });
        const actor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
        const decided = decideBoardReviewChecked(store, actor, { reviewId: params.reviewId!, docId: params.docId!, decision, scope });
        if (decided.doc) void p2pMiniApp.sync.pushDocUpdate(decided.doc).catch(() => {});
        return sendJson(res, decided.status, decided.payload);
      }
      // Track 4 · board: mobile light annotation — append-only, author stamped server-side.
      if (method === "POST" && (params = matchPath(pathname, "/api/docs/:docId/board/annotate"))) {
        const snapRO = store.getSnapshotReadOnly();
        const actor = resolveRequestActor(snapRO, req, url, remoteAccessCfg);
        if (actor.untrusted) return sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能标注白板" });
        const boardDoc = snapRO.docs.find((d) => d.id === params!.docId);
        if (!boardDoc || boardDoc.kind !== "board") return sendJson(res, 404, { ok: false, code: "DOC_NOT_FOUND", error: `Board not found: ${params.docId}` });
        const access = evaluateDocAccess(snapRO, boardDoc, actor, "write");
        if (!access.allowed) return sendJson(res, 200, requestDocApproval(store, boardDoc, actor, "write", access.reason));
        const annotated = store.mutate("board_annotate", (snap) => {
          const d = snap.docs.find((x) => x.id === params!.docId)!;
          const out = appendBoardAnnotation(d, body.elements, actor.botId ? `${actor.id}:${actor.botId}` : actor.id);
          return out.ok ? { ...out, doc: structuredClone(d) } : out;
        });
        if (!annotated.ok) return sendJson(res, 400, { ...annotated, error: annotated.reason });
        void p2pMiniApp.sync.pushDocUpdate(annotated.doc).catch(() => {});
        return sendJson(res, 200, { ok: true, added: annotated.added, updatedAt: annotated.doc.updatedAt });
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/docs/:docId"))) {
        // Track 8 · a media project is gated on the RAW request body (identity, write ACL + project policy, field
        // whitelist, valid v2 body) BEFORE any other track's transport-field stripping below: `docRev` /
        // `boardTombstones` / `boardBase` are forbidden fields there, so such a PATCH is refused as a whole.
        const patchTarget = store.getSnapshotReadOnly().docs.find((d) => d.id === params!.docId);
        if (patchTarget?.kind === "media") {
          const gate = mediaPatchGate(store, req, url, remoteAccessCfg, patchTarget, body);
          if (gate) return sendJson(res, gate.status, gate.payload);
        }
        // Track 6 · slide decks: the same raw-body gate (identity, write ACL + project policy, field whitelist incl.
        // other tracks' transport fields, strict canonical deck) before any stripping; nothing becomes / stops being a
        // slide deck through generic assignment
        if (patchTarget?.kind === "slide") {
          const gate = slidePatchGate(store, req, url, remoteAccessCfg, patchTarget, body);
          if (gate) return sendJson(res, gate.status, gate.payload);
        } else if (patchTarget && Object.prototype.hasOwnProperty.call(body, "kind") && body.kind === "slide") {
          const message = "文档不能通过通用接口转换为幻灯片";
          return sendJson(res, 400, { ok: false, code: "SLIDE_KIND_IMMUTABLE", message, error: message });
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
            return sendJson(res, 400, { ok: false, code: "BAD_BOARD", error: "只有白板可以写入 boardNodes" });
          }
          // a doc never becomes a board (or stops being one) through generic assignment: checked before any ACL /
          // merge work, so nothing is written
          if (target && Object.prototype.hasOwnProperty.call(body, "kind") && body.kind !== target.kind && (body.kind === "board" || target.kind === "board")) {
            const error = target.kind === "board" ? "白板不能通过通用接口改为其他类型" : "文档不能通过通用接口转换为白板";
            return sendJson(res, 400, { ok: false, code: "BOARD_KIND_IMMUTABLE", error, message: error });
          }
          if (target && target.kind === "board") {
            const gate = boardAccessGate(target, "write");
            if (gate) return sendJson(res, gate.status, gate.payload);
            // generic assignment on a board: only content-level fields; access (grants / visibility), ownership,
            // provenance and kind are never assignable here (share / transfer-owner have their own checked routes)
            for (const key of Object.keys(body)) if (!BOARD_PATCH_FIELDS.has(key)) delete body[key];
            const actor = resolveRequestActor(snapRO, req, url, remoteAccessCfg);
            body.actorUserId = actor.id;
            if (actor.botId) body.botId = actor.botId;
            else delete body.botId;
            if (writesBoard) {
              const merged = mergeClientBoardWrite(snapRO, target, body.boardNodes, body.boardBase);
              if (!merged.ok) return sendJson(res, 400, { ...merged, error: merged.reason });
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
            if (actor.untrusted) return sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要配对令牌才能修改设计稿" });
            const access = evaluateDocAccess(snapRO, target, actor, "write");
            if (!access.allowed) return sendJson(res, 200, { ...requestDocApproval(store, target, actor, "write", access.reason) });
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
          return sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", message, error: message }, req);
        }
        const patchBody: Record<string, unknown> = { ...body, actorUserId: patchActor.id };
        if (patchActor.botId) {
          patchBody.botId = patchActor.botId;
          const target = patchSnap.docs.find((d) => d.id === params!.docId);
          const access = target ? evaluateDocAccess(patchSnap, target, patchActor, "write") : null;
          if (target && access && !access.allowed) return sendJson(res, 200, requestDocApproval(store, target, patchActor, "write", access.reason), req);
        }
        const patched = crud.patchDoc(params.docId!, patchBody as Parameters<typeof crud.patchDoc>[1]);
        // revision AFTER the write: covers this PATCH's own doc event (or the state the stale reply carries)
        const patchRev = store.vault?.getDocSeq();
        if ("doc" in patched && patched.doc) (patched as { doc: DocItem }).doc = withDocRev(patched.doc as DocItem, patchRev);
        if (patched.ok && "doc" in patched && patched.doc) {
          void p2pMiniApp.sync.pushDocUpdate(patched.doc).catch(() => {});
        }
        if (!patched.ok && "code" in patched && patched.code === "SHEET_CONFLICT") {
          return sendJson(res, 409, { ...patched, message: patched.reason, error: patched.reason }, req);
        }
        if (!patched.ok && "code" in patched && patched.code === "DIFF_STALE") {
          return sendJson(res, 409, { ...patched, message: patched.reason, error: patched.reason });
        }
        if (!patched.ok && "code" in patched && patched.code === "BOARD_FIELD_FORBIDDEN") {
          return sendJson(res, 400, { ...patched, message: patched.reason, error: patched.reason });
        }
        return sendJson(res, 200, patched);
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
            if (!gate.ok) return sendJson(res, gate.status, gate.payload);
          }
        }
        const mediaGate = mediaDeleteGate(store, req, url, remoteAccessCfg, docId, deleteChildren);
        if (mediaGate) return sendJson(res, mediaGate.status, mediaGate.payload);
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
        return sendJson(res, 200, {
          ...deleted,
          deletedDoc: noBoardBody(deleted.deletedDoc),
          deletedDocs: (deleted.deletedDocs ?? []).map(noBoardBody),
          reparentedDocs: (deleted.reparentedDocs ?? []).map(noBoardBody),
        });
      }

      if (method === "POST" && pathname === "/api/fs/open-path") {
        const rawPath = typeof body.path === "string" ? body.path.trim() : "";
        if (!rawPath) {
          return sendJson(res, 400, { ok: false, error: "path is required" });
        }
        const expanded = rawPath.replace(/^~(?=\/|$)/, os.homedir());
        const resolved = path.resolve(expanded);
        assertNotProtectedAppBundle(resolved);
        if (!fs.existsSync(resolved)) {
          return sendJson(res, 404, { ok: false, error: `Path not found: ${resolved}` });
        }
        const openCmd =
          process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open";
        await new Promise<void>((resolve, reject) => {
          execFile(openCmd, [resolved], { timeout: 10_000 }, (err) => {
            if (err) reject(err);
            else resolve();
          });
        });
        return sendJson(res, 200, { ok: true, path: resolved });
      }
      if (method === "POST" && pathname === "/api/folders") {
        const rootPath = typeof body.rootPath === "string" ? body.rootPath : "";
        if (rootPath && isLegacyWorkbenchPath(rootPath)) return sendJson(res, 422, legacyBlockedPayload(rootPath));
        return sendJson(res, 200, crud.createFolder(body));
      }
      if (method === "PUT" && (params = matchPath(pathname, "/api/folders/:folderId/file"))) {
        const folder = store.getSnapshot().mountedFolders.find((f) => f.id === params!.folderId);
        if (!folder) return sendJson(res, 404, { ok: false, error: "Folder not found" });
        const reqPath = String(body.path ?? url.searchParams.get("path") ?? "");
        assertNotProtectedAppBundle(reqPath);
        const resolved = resolveSafeMountedFile(folder, reqPath, { write: true });
        assertNotProtectedAppBundle(resolved.absolutePath);
        fs.mkdirSync(fs.existsSync(resolved.absolutePath) ? fs.realpathSync(pathDirname(resolved.absolutePath)) : pathDirname(resolved.absolutePath), { recursive: true });
        fs.writeFileSync(resolved.absolutePath, String(body.content ?? ""), "utf8");
        store.mutate("folder_file_written", () => null);
        sendJson(res, 200, { ok: true, ...resolved });
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/folders/:folderId/rename"))) {
        const folder = store.getSnapshot().mountedFolders.find((f) => f.id === params!.folderId);
        if (!folder) return sendJson(res, 404, { ok: false, error: "Folder not found" });
        const rawFrom = String(body.fromPath ?? body.oldPath ?? body.path ?? "").trim();
        assertNotProtectedAppBundle(rawFrom);
        const fromResolved = resolveSafeMountedFile(folder, rawFrom, { write: true });
        if (!fs.existsSync(fromResolved.absolutePath)) {
          return sendJson(res, 404, { ok: false, error: "Source file not found" });
        }
        const rawTo = String(body.toPath ?? body.newPath ?? "").trim();
        let targetRel = rawTo;
        if (!targetRel && typeof body.newName === "string" && body.newName.trim()) {
          const newName = body.newName.trim();
          if (newName === "." || newName === ".." || newName.includes("/") || newName.includes("\\") || newName.includes("\0")) {
            return sendJson(res, 400, { ok: false, error: "Invalid file name" });
          }
          const parentRel = path.posix.dirname(fromResolved.relativePath);
          targetRel = parentRel === "." ? newName : `${parentRel}/${newName}`;
        }
        assertNotProtectedAppBundle(targetRel);
        const toResolved = resolveSafeMountedFile(folder, targetRel, { write: true });
        if (toResolved.absolutePath !== fromResolved.absolutePath && fs.existsSync(toResolved.absolutePath)) {
          return sendJson(res, 409, { ok: false, error: "Target path already exists" });
        }
        fs.mkdirSync(path.dirname(toResolved.absolutePath), { recursive: true });
        if (toResolved.absolutePath !== fromResolved.absolutePath) {
          fs.renameSync(fromResolved.absolutePath, toResolved.absolutePath);
        }
        store.mutate("folder_file_renamed", () => null);
        sendJson(res, 200, {
          ok: true,
          from: fromResolved.relativePath,
          to: toResolved.relativePath,
          ...toResolved,
        });
        return;
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/folders/:folderId/file"))) {
        const folder = store.getSnapshot().mountedFolders.find((f) => f.id === params!.folderId);
        if (!folder) return sendJson(res, 404, { ok: false, error: "Folder not found" });
        const reqPath = String(body.path ?? url.searchParams.get("path") ?? "");
        assertNotProtectedAppBundle(reqPath);
        const resolved = resolveSafeMountedFile(folder, reqPath, { write: true });
        assertNotProtectedAppBundle(resolved.absolutePath);
        if (!fs.existsSync(resolved.absolutePath)) {
          return sendJson(res, 404, { ok: false, error: "File not found" });
        }
        const stat = fs.statSync(resolved.absolutePath);
        if (stat.isDirectory()) {
          fs.rmSync(resolved.absolutePath, { recursive: true, force: true });
        } else {
          fs.unlinkSync(resolved.absolutePath);
        }
        store.mutate("folder_file_deleted", () => null);
        sendJson(res, 200, { ok: true, deletedPath: resolved.relativePath, ...resolved });
        return;
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/folders/:folderId"))) {
        return sendJson(res, 200, crud.deleteFolder(params.folderId!));
      }

      if (method === "POST" && (params = matchPath(pathname, "/api/reviews/:reviewId/resolve-local"))) {
        const rejectHunkIds = Array.isArray(body.rejectHunkIds) ? body.rejectHunkIds.filter((x: unknown): x is string => typeof x === "string").slice(0, 5000) : [];
        const expectedSha256 = typeof body.expectedSha256 === "string" && /^[a-f0-9]{64}$/.test(body.expectedSha256) ? body.expectedSha256 : undefined;
        const out = resolveLocalCodeReview(store, params.reviewId!, { rejectHunkIds, expectedSha256 });
        const status = out.ok ? 200 : out.code === "NOT_FOUND" ? 404 : out.code === "DIFF_STALE" || out.code === "NOT_PENDING" ? 409 : out.code === "FORBIDDEN_PATH" ? 403 : 400;
        return sendJson(res, status, out);
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/reviews/:reviewId/resolve"))) {
        const isRevert = body.action === "revert" || body.decision === "reverted" || body.status === "reverted";
        // a whole-review decision on a sheet goes through the same gate as the single-cell and batch decisions
        const wholeSnap = store.getSnapshotReadOnly();
        const wholeReview = wholeSnap.reviewDiffs.find((r) => r.id === params!.reviewId);
        const wholeDoc = wholeReview?.docId ? wholeSnap.docs.find((d) => d.id === wholeReview.docId) : undefined;
        if (wholeReview?.kind === "sheet" && wholeDoc) {
          const refused = authorizeSheetReviewDecision(store, resolveRequestActor(wholeSnap, req, url, remoteAccessCfg), wholeDoc);
          if (refused) return sendJson(res, refused.status, refused.body, req);
        }
        // board proposals: the same checked decision path as the board route; the body must carry an explicit,
        // consistent decision (and optional hunk scope) — `{}` / unknown / contradictory → 400, nothing changes
        if (isBoardReview(store, params.reviewId!)) {
          const parsed = parseGenericBoardDecision(body);
          if (!parsed.ok) return sendJson(res, 400, { ok: false, code: "INVALID_DECISION", error: parsed.error });
          const actor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
          const decided = decideBoardReviewChecked(store, actor, { reviewId: params.reviewId!, decision: parsed.decision, scope: parsed.scope });
          if (decided.doc) void p2pMiniApp.sync.pushDocUpdate(decided.doc).catch(() => {});
          return sendJson(res, decided.status, decided.payload);
        }
        const pendingDesign = store.getSnapshotReadOnly().reviewDiffs.find((r) => r.id === params!.reviewId);
        const pendingSlideDoc = pendingDesign?.pendingApply && pendingDesign.docId ? store.getSnapshotReadOnly().docs.find((d) => d.id === pendingDesign.docId) : undefined;
        if (pendingDesign?.pendingApply && pendingSlideDoc?.kind === "slide") {
          const out = decidePendingSlideRoute(store, fcGuard, pendingDesign.id, "all", isRevert ? "reject" : "accept");
          if (out.doc && out.changed) void p2pMiniApp.sync.pushDocUpdate(out.doc).catch(() => {});
          return sendJson(res, out.status, out.payload, req);
        }
        if (pendingDesign?.pendingApply) {
          const out = decidePendingDesignRoute(store, fcGuard, pendingDesign.id, "all", isRevert ? "reject" : "accept");
          if (out.doc && !isRevert) void p2pMiniApp.sync.pushDocUpdate(out.doc).catch(() => {});
          return sendJson(res, out.status, out.payload, req);
        }
        const gated = designReviewGate(store, fcGuard, params.reviewId!);
        if (gated) return sendJson(res, gated.status, gated.payload, req);
        try {
          sendJson(res, 200, resolveReviewDiff(store, params.reviewId!, isRevert ? "revert" : "accept"));
        } catch (err) {
          // a local file that moved on after the AI edit is never overwritten: review stays pending
          if (err instanceof LocalReviewConflictError) return sendJson(res, 409, { ok: false, code: "DIFF_STALE", error: err.message });
          if (err instanceof ReviewDecisionError) {
            return sendJson(res, err.status, { ok: false, code: err.code, error: err.message, message: err.message, headVersionId: err.headVersionId });
          }
          throw err;
        }
        return;
      }

      if (method === "POST" && pathname === "/api/processes/exec") {
        const procRes = await execRealProcessCommand(store, {
          command: String(body.command ?? ""),
          processId: typeof body.processId === "string" ? body.processId : undefined,
          cwd: typeof body.cwd === "string" ? body.cwd : undefined,
          title: typeof body.title === "string" ? body.title : undefined,
        });
        sendJson(res, 200, procRes);
        return;
      }
      if (
        (method === "POST" && (params = matchPath(pathname, "/api/processes/:processId/:subAction"))) ||
        (method === "PATCH" && (params = matchPath(pathname, "/api/processes/:processId")))
      ) {
        const sub = params.subAction && params.subAction !== "action" ? params.subAction : String(body.action ?? (body.status === "stopped" ? "stop" : "restart"));
        const action = (sub === "stop" ? "stop" : "restart") as "stop" | "restart";
        sendJson(res, 200, await controlRealProcess(store, params.processId!, action));
        return;
      }

      if (method === "POST" && pathname === "/api/mini-apps") return sendJson(res, 200, crud.createMiniApp(body));
      if (method === "PATCH" && (params = matchPath(pathname, "/api/mini-apps/:appId"))) return sendJson(res, 200, crud.patchMiniApp(params.appId!, body));

      if (method === "POST" && pathname === "/api/store/install") {
        const rawSlug = typeof body.slug === "string" ? body.slug : "";
        const slug = sanitizeMiniAppSlug(rawSlug);
        if (!slug) {
          sendJson(res, 400, { ok: false, error: "Invalid or missing store app slug" });
          return;
        }
        const appsDir = resolveBuiltinMiniAppsDir();
        const manifestPath = path.join(appsDir, slug, "manifest.json");
        if (!fs.existsSync(manifestPath)) {
          sendJson(res, 404, { ok: false, error: `Store app not found: ${slug}` });
          return;
        }
        let manifest: Record<string, unknown> = {};
        try {
          manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
        } catch {
          sendJson(res, 500, { ok: false, error: `Invalid manifest.json for store app: ${slug}` });
          return;
        }
        const now = Date.now();
        const appUrl = `/api/store/apps/${slug}/index.html`;
        const installResult = store.mutate("store_app_installed", (snap) => {
          const existing = (snap.miniApps ?? []).find(
            (a) => a.storeSlug === slug || a.url === appUrl || a.url === `/api/store/apps/${slug}`,
          );
          if (existing) {
            if (body.pinToNav !== undefined) {
              existing.pinnedToNav = Boolean(body.pinToNav);
              existing.updatedAt = now;
            }
            if (!existing.storeSlug) existing.storeSlug = slug;
            return { ok: true, miniApp: existing, alreadyInstalled: true };
          }
          const created: MiniAppItem = {
            id: makeId("app"),
            name: typeof manifest.name === "string" && manifest.name.trim() ? manifest.name.trim() : slug,
            description: typeof manifest.description === "string" ? manifest.description : "",
            kind: "url",
            url: appUrl,
            storeSlug: slug,
            pinnedToNav: Boolean(body.pinToNav),
            navIcon:
              typeof manifest.navIcon === "string"
                ? manifest.navIcon
                : typeof manifest.icon === "string"
                  ? manifest.icon
                  : null,
            readDefaultAllow: true,
            writeRequiresConfirmCard: false,
            sessionSignedIn: true,
            updatedAt: now,
          };
          (snap.miniApps ??= []).push(created);
          return { ok: true, miniApp: created, alreadyInstalled: false };
        });
        sendJson(res, 200, installResult);
        return;
      }

      if (method === "POST" && pathname === "/api/miniapp-sdk/ai-run") {
        const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
        if (!prompt) {
          sendJson(res, 400, { ok: false, error: "prompt is required" });
          return;
        }
        const snap = store.getSnapshot();
        const requestedBotId = typeof body.botId === "string" ? body.botId.trim() : "";
        const localBots = (snap.bots ?? []).filter((b) => b.isRemoteFriendBot !== true);
        const baseBot = requestedBotId
          ? localBots.find(
              (b) =>
                b.id === requestedBotId ||
                b.name.trim().toLowerCase() === requestedBotId.toLowerCase(),
            )
          : localBots.find((b) => b.id === snap.me.assistantBotId) ?? localBots[0];
        if (!baseBot) {
          sendJson(res, 404, { ok: false, error: "No local bot available for ai-run" });
          return;
        }
        const overrideModel = typeof body.model === "string" && body.model.trim() ? body.model.trim() : baseBot.model;
        const effectiveBot = overrideModel !== baseBot.model ? { ...baseBot, model: overrideModel } : baseBot;
        const sysParts: string[] = [];
        if (typeof body.system === "string" && body.system.trim()) {
          sysParts.push(body.system.trim());
        }
        if (body.useMemory === true) {
          if (effectiveBot.systemPrompt?.trim()) sysParts.push(`[Persona]\n${effectiveBot.systemPrompt.trim()}`);
          if (effectiveBot.memoryGeneral?.trim()) sysParts.push(`[Memory]\n${effectiveBot.memoryGeneral.trim()}`);
          if (effectiveBot.memoryOwnerPrivate?.trim()) {
            sysParts.push(`[Owner Memory]\n${effectiveBot.memoryOwnerPrivate.trim()}`);
          }
        }
        try {
          const text = await runSinglePrompt(store, {
            bot: effectiveBot,
            systemContext: sysParts.join("\n\n"),
            userPrompt: prompt,
            disableCollabMcp: true,
            readOnly: true,
          });
          sendJson(res, 200, { ok: true, text, model: effectiveBot.model, botId: effectiveBot.id });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      // Track 3 · Tab ghost completion: single-shot, read-only, cancelled when the client goes away
      if (method === "POST" && pathname === "/api/code/inline-complete") {
        const prefix = typeof body.prefix === "string" ? body.prefix : null;
        const suffix = typeof body.suffix === "string" ? body.suffix : "";
        if (prefix === null) return sendJson(res, 400, { ok: false, error: "prefix is required" });
        const bot = pickCompletionBot(store.getSnapshot(), typeof body.botId === "string" ? body.botId : null);
        if (!bot) return sendJson(res, 404, { ok: false, error: "no local bot available for completion" });
        const clientGone = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) clientGone.abort();
        });
        const out = await runInlineCompletion({
          bot,
          prefix,
          suffix,
          path: typeof body.path === "string" ? body.path : undefined,
          language: typeof body.language === "string" ? body.language : undefined,
          signal: clientGone.signal,
          runPrompt: (opts) => runSinglePrompt(store, opts),
        });
        if (clientGone.signal.aborted) return; // nobody is listening any more
        return sendJson(res, out.ok ? 200 : 502, out);
      }

      if (method === "POST" && pathname === "/api/miniapp-sdk/bots/ask") {
        const botId = typeof body.botId === "string" ? body.botId.trim() : "";
        const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
        if (!botId || !prompt) {
          sendJson(res, 400, { ok: false, error: "botId and prompt are required" });
          return;
        }
        const snap = store.getSnapshot();
        const bot = (snap.bots ?? []).find(
          (b) =>
            b.isRemoteFriendBot !== true &&
            (b.id === botId || b.name.trim().toLowerCase() === botId.toLowerCase()),
        );
        if (!bot) {
          sendJson(res, 404, { ok: false, error: `Local bot not found: ${botId}` });
          return;
        }
        const sysParts: string[] = [
          `You are ${bot.name}${bot.title ? ` (${bot.title})` : ""}. Answer concisely and directly.`,
        ];
        if (bot.systemPrompt?.trim()) sysParts.push(`[Persona]\n${bot.systemPrompt.trim()}`);
        if (bot.memoryGeneral?.trim()) sysParts.push(`[Memory]\n${bot.memoryGeneral.trim()}`);
        if (bot.memoryOwnerPrivate?.trim()) sysParts.push(`[Owner Memory]\n${bot.memoryOwnerPrivate.trim()}`);
        try {
          const text = await runSinglePrompt(store, {
            bot,
            systemContext: sysParts.join("\n\n"),
            userPrompt: prompt,
            disableCollabMcp: true,
            readOnly: true,
          });
          sendJson(res, 200, { ok: true, text, botId: bot.id, botName: bot.name, model: bot.model });
        } catch (err) {
          sendJson(res, 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      if (method === "POST" && (params = matchPath(pathname, "/api/miniapp-sdk/storage/:slug"))) {
        const safeSlug = sanitizeMiniAppSlug(params.slug!);
        if (!safeSlug) {
          sendJson(res, 400, { ok: false, error: "Invalid miniapp slug" });
          return;
        }
        const existing = readMiniAppStorageFile(store.dataDir, safeSlug);
        const patchSource =
          body.patch && typeof body.patch === "object" && !Array.isArray(body.patch)
            ? (body.patch as Record<string, unknown>)
            : body.data && typeof body.data === "object" && !Array.isArray(body.data)
              ? (body.data as Record<string, unknown>)
              : typeof body.key === "string"
                ? { [body.key]: body.value }
                : body;
        const merged: Record<string, unknown> = { ...existing };
        for (const [k, v] of Object.entries(patchSource)) {
          if (v === undefined) {
            delete merged[k];
          } else {
            merged[k] = v;
          }
        }
        writeMiniAppStorageFile(store.dataDir, safeSlug, merged);
        sendJson(res, 200, { ok: true, slug: safeSlug, data: merged });
        return;
      }

      if (method === "POST" && pathname === "/api/inbox/push") {
        const title = typeof body.title === "string" ? body.title.trim() : "";
        const summary = typeof body.summary === "string" ? body.summary.trim() : "";
        if (!title && !summary) {
          sendJson(res, 400, { ok: false, error: "title or summary is required" });
          return;
        }
        const severity = typeof body.severity === "string" && body.severity.trim() ? body.severity.trim() : "info";
        const appSlug = typeof body.appSlug === "string" && body.appSlug.trim() ? body.appSlug.trim() : null;
        const threadId = typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : null;
        const attachmentPath =
          typeof body.attachmentPath === "string" && body.attachmentPath.trim() ? body.attachmentPath.trim() : null;
        const now = Date.now();
        const item = store.mutate("inbox_item_pushed", (snap) => {
          const matchedApp = appSlug
            ? (snap.miniApps ?? []).find((a) => a.storeSlug === appSlug || a.id === appSlug)
            : undefined;
          const nextItem = normalizeInboxItemBucket({
            id: makeId("inb"),
            kind: "script_routine_alert",
            title: title || summary.slice(0, 80),
            body: summary || title,
            summary: summary || title,
            fromNodeId: appSlug ? `miniapp:${appSlug}` : "local_inbox_push",
            fromName: matchedApp?.name || appSlug || "3pace",
            miniAppId: matchedApp?.id ?? null,
            status: "info",
            read: false,
            bucket: "reminders",
            sourceChannel: "internal",
            createdAt: now,
            metadata: {
              severity,
              appSlug,
              threadId,
              attachmentPath,
            },
          });
          (snap.inbox ??= []).unshift(nextItem);
          if (snap.inbox.length > 5000) {
            snap.inbox.length = 5000;
          }
          return structuredClone(nextItem);
        });
        sendJson(res, 200, { ok: true, item });
        return;
      }

      if (method === "POST" && pathname === "/api/docs/upload-local") {
        const rawFilePath = typeof body.filePath === "string" ? body.filePath.trim() : "";
        if (!rawFilePath) {
          sendJson(res, 400, { ok: false, error: "filePath is required" });
          return;
        }
        const expandedPath = rawFilePath.startsWith("~/")
          ? path.join(os.homedir(), rawFilePath.slice(2))
          : rawFilePath;
        const resolvedPath = path.resolve(expandedPath);
        if (isLegacyWorkbenchPath(resolvedPath)) {
          sendJson(res, 422, legacyBlockedPayload(resolvedPath));
          return;
        }
        const uploadGate = authorizeUploadLocal(
          fcGuard,
          resolvedPath,
          getAllowedFileRoots(store, { includeUserCommonDirs: true }),
          typeof body.approvedCardId === "string" && body.approvedCardId.trim() ? body.approvedCardId.trim() : null,
        );
        if (!uploadGate.ok) return sendJson(res, uploadGate.status, uploadGate.payload);
        if (!fs.existsSync(uploadGate.realPath) || !fs.statSync(uploadGate.realPath).isFile()) {
          sendJson(res, 404, { ok: false, error: `Local file not found: ${resolvedPath}` });
          return;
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
          return importFailed(err);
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
          return importFailed(err);
        }
        sendJson(res, 200, { ok: true, doc, attachment: att });
        return;
      }

      if (method === "POST" && pathname === "/api/routines") return sendJson(res, 200, crud.createRoutine(body));
      if (method === "POST" && (params = matchPath(pathname, "/api/routines/:routineId/run"))) return sendJson(res, 200, await executeRoutineNow(store, params.routineId!));
      if (method === "PATCH" && (params = matchPath(pathname, "/api/routines/:routineId"))) return sendJson(res, 200, crud.patchRoutine(params.routineId!, body));
      if (method === "POST" && pathname === "/api/mcp-servers") return sendJson(res, 200, crud.createMcpServer(body));
      if (method === "PATCH" && (params = matchPath(pathname, "/api/mcp-servers/:serverId"))) return sendJson(res, 200, crud.patchMcpServer(params.serverId!, body));
      if (method === "DELETE" && (params = matchPath(pathname, "/api/mcp-servers/:serverId"))) return sendJson(res, 200, crud.deleteMcpServer(params.serverId!));

      if (method === "POST" && pathname === "/api/skills") {
        sendJson(res, 200, crud.createSkill(body));
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/skills/:skillId/install"))) {
        sendJson(res, 200, crud.installSkill(params.skillId!, typeof body.installed === "boolean" ? body.installed : undefined));
        return;
      }
      if (method === "PATCH" && (params = matchPath(pathname, "/api/skills/:skillId"))) {
        sendJson(res, 200, crud.patchSkill(params.skillId!, body));
        return;
      }
      if (method === "DELETE" && (params = matchPath(pathname, "/api/skills/:skillId"))) {
        sendJson(res, 200, crud.deleteSkill(params.skillId!));
        return;
      }
      if (method === "POST" && pathname === "/api/thinking-presets") {
        sendJson(
          res,
          200,
          crud.saveThinkingPresets(body as Parameters<typeof crud.saveThinkingPresets>[0]),
        );
        return;
      }
      if (method === "POST" && pathname === "/api/workflows") {
        sendJson(
          res,
          200,
          crud.saveWorkflows(body as Parameters<typeof crud.saveWorkflows>[0]),
        );
        return;
      }
      if (method === "POST" && pathname === "/api/core-workflows") {
        sendJson(
          res,
          200,
          crud.saveCoreWorkflows(body as Parameters<typeof crud.saveCoreWorkflows>[0]),
        );
        return;
      }
      if (method === "POST" && pathname === "/api/model-lab/arena") {
        const arenaRes = await runModelLabArena(store, body as unknown as ModelLabArenaInput);
        sendJson(res, arenaRes.ok ? 200 : 400, arenaRes);
        return;
      }
      if (method === "POST" && pathname === "/api/model-lab/aa-key") {
        const keyResult = saveAaApiKey(
          store.dataDir,
          typeof body.aaApiKey === "string" ? body.aaApiKey : null,
        );
        sendJson(res, 200, keyResult);
        return;
      }
      if (method === "POST" && pathname === "/api/model-lab/sync-aa") {
        const explicitKey = typeof body.aaApiKey === "string" ? body.aaApiKey : undefined;
        const force = typeof body.force === "boolean" ? body.force : true;
        const synced = await syncArtificialAnalysisScoreboard(store, explicitKey, { force });
        sendJson(res, 200, synced);
        return;
      }
      if (method === "POST" && pathname === "/api/model-lab/domain-prefs") {
        sendJson(res, 200, saveModelDomainPrefs(store, body));
        return;
      }
      if (method === "POST" && pathname === "/api/system/permissions/request") {
        const permRes = await requestMacPermission(body.permissionId);
        sendJson(res, permRes.ok ? 200 : 400, permRes);
        return;
      }
      if (method === "POST" && pathname === "/api/model-lab/routing") {
        const rules = Array.isArray(body.moduleRouting) ? (body.moduleRouting as ModuleRoutingRule[]) : [];
        store.mutate("module_routing_saved", (snap) => {
          snap.moduleRouting = rules;
        });
        sendJson(res, 200, { ok: true, moduleRouting: rules });
        return;
      }
      if (method === "POST" && (params = matchPath(pathname, "/api/skills/:skillId/share"))) {
        const resShare = invokeRegisteredTool(store, {
          tool: "skill_share",
          threadId: typeof body.threadId === "string" ? body.threadId : undefined,
          // attribution from the authenticated request, never a body claim
          callerUserId: messageSenderForRequest(
            store.getSnapshotReadOnly(),
            resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg),
          ).senderUserId,
          args: { skillId: params.skillId! },
        });
        sendJson(res, 200, { ok: resShare.ok, ...(resShare.data ?? {}) });
        return;
      }

      if (method === "POST" && pathname === "/api/tools/invoke") {
        // The trusted request identity is resolved BEFORE any tool is dispatched: the outer gate may let an unpaired
        // LAN device through (requireLanAuth off), but tools act with the local owner's authority, so only loopback
        // (the desktop app / local MCP bridge) and paired devices may invoke them.
        const invokeActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
        if (invokeActor.untrusted) {
          sendJson(res, 401, { ok: false, code: "PAIRING_REQUIRED", error: "需要先完成设备配对才能调用工具" });
          return;
        }
        const callerRes = resolveToolInvokeCaller(req.headers, (body ?? {}) as unknown as ToolInvokeInput);
        if (!callerRes.ok) {
          sendJson(res, callerRes.status, { ok: false, code: callerRes.code, error: callerRes.error });
          return;
        }
        // The tool caller is ALWAYS derived by the server, never taken from the body (Track 2 · Astra round 3 #2):
        //  - signed bot session: the verified initiator of the bot's active turn in the bound thread, else the owner;
        //  - loopback / paired device: the authenticated request identity (the local owner).
        // A body `callerUserId` can neither borrow a friend's grant nor change any authorization outcome.
        const toolInput = { ...callerRes.input };
        delete (toolInput as { callerUserId?: unknown }).callerUserId;
        // server-owned: whether this request comes from an unpaired peer (a body can never set or clear it)
        delete (toolInput as { requestUntrusted?: unknown }).requestUntrusted;
        if (resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg).untrusted) toolInput.requestUntrusted = true;
        if (req.headers[MCP_SESSION_HEADER]) {
          const requester = activeRunRequester(toolInput.threadId, toolInput.botId);
          if (requester) toolInput.callerUserId = requester;
        } else {
          toolInput.callerUserId = messageSenderForRequest(store.getSnapshotReadOnly(), invokeActor).senderUserId;
        }
        if (typeof toolInput?.tool === "string" && toolInput.tool.startsWith("browser_")) {
          const out = await invokeBrowserToolAsync(store, toolInput);
          sendJson(res, 200, out);
          return;
        }
        if (toolInput?.tool === "render_pdf_template") {
          const out = await invokeRenderPdfTemplateAsync(store, toolInput);
          sendJson(res, 200, out);
          return;
        }
        if (toolInput?.tool === "import_local_files_to_docs") {
          const out = invokeRegisteredTool(store, toolInput);
          if (out.ok && out.data && Array.isArray((out.data as { docs?: unknown }).docs)) {
            const importedDocs = (out.data as { docs: Array<{ id: string }> }).docs;
            const snap = store.getSnapshotReadOnly();
            for (const item of importedDocs) {
              const fullDoc = snap.docs.find((d) => d.id === item.id);
              if (fullDoc) {
                void p2pMiniApp.sync.pushDocUpdate(fullDoc).catch(() => {});
              }
            }
          }
          sendJson(res, 200, { ...out, ...(out.data ?? {}) });
          return;
        }
        if (
          toolInput?.tool === "list_docs" ||
          toolInput?.tool === "read_doc" ||
          toolInput?.tool === "create_doc" ||
          toolInput?.tool === "update_doc" ||
          toolInput?.tool === "propose_file_ops"
        ) {
          const out = invokeRegisteredTool(store, toolInput);
          if (
            out.ok &&
            (toolInput.tool === "create_doc" || toolInput.tool === "update_doc") &&
            out.data &&
            typeof (out.data as { doc?: { id?: unknown } }).doc?.id === "string"
          ) {
            const targetId = (out.data as { doc: { id: string } }).doc.id;
            const fullDoc = store.getSnapshotReadOnly().docs.find((d) => d.id === targetId);
            if (fullDoc) {
              void p2pMiniApp.sync.pushDocUpdate(fullDoc).catch(() => {});
            }
          }
          sendJson(res, 200, { ...out, ...(out.data ?? {}) });
          return;
        }
        const invoked = invokeRegisteredTool(store, toolInput);
        if (!invoked.ok && invoked.code === "DIFF_STALE") {
          // optimistic base-version lock lost: a real conflict status, with the head the caller must rebase on
          sendJson(res, 409, { ...invoked, ...(invoked.data ?? {}) });
          return;
        }
        sendJson(res, 200, invoked);
        return;
      }

      if (method === "POST" && pathname === "/api/export") {
        sendJson(res, 200, buildSelectiveRedactedExport(store.getSnapshot(), body as ExportSelectionOptions));
        return;
      }

      sendJson(res, 404, { ok: false, error: `Route not found: ${method} ${pathname}` });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const explicitStatus =
        typeof (err as { status?: unknown })?.status === "number" ? (err as { status: number }).status : null;
      const status = explicitStatus ?? (message.includes("not found") ? 404 : 400);
      const code =
        err instanceof MediaCheckpointUnavailableError || err instanceof SlideCheckpointUnavailableError
          ? { code: err.code, message }
          : err instanceof SlideMigrationLossyError
            ? { code: err.code, message, losses: err.losses }
            : {};
      sendJson(res, status, { ok: false, error: message, ...code });
    }
  };

  return Object.assign(requestHandler, {
    handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer): boolean =>
      remoteControlWsHub.handleUpgrade(req, socket, head),
    closeWs: (): void => remoteControlWsHub.closeAll(),
  });
}

/**
 * Principals a posted message's context capsule is read on behalf of: the AUTHENTICATED request identity (from the
 * transport, never the body) plus the claimed sender when it differs. All must be allowed to read, so a forged
 * `senderUserId` can only narrow access; an untrusted caller is never treated as the local owner.
 */
/**
 * Sender of an HTTP-posted message, derived ONLY from the authenticated request: the local / paired owner is
 * `me`; an untrusted caller is attributed to its untrusted id. Body `senderUserId` / `senderName` are ignored
 * (P2P messages are attributed by the transport-verified peer in the P2P path, not here).
 */
export function messageSenderForRequest(
  snap: { me: { id: string; name?: string } },
  actor: Pick<VaultActor, "id" | "isLocal" | "untrusted">,
): { senderUserId: string; senderName: string } {
  if (!actor.untrusted && actor.isLocal) return { senderUserId: snap.me.id, senderName: snap.me.name ?? "" };
  return { senderUserId: actor.id, senderName: actor.untrusted ? "未配对设备" : actor.id };
}

/** Capsule read authority of an HTTP-posted message: the authenticated sender only (never a body claim). */
export function capsuleReadersForRequest(
  snap: { me: { id: string; name?: string } },
  actor: Pick<VaultActor, "id" | "isLocal" | "untrusted">,
  _body?: Record<string, unknown>,
): string[] {
  return [messageSenderForRequest(snap, actor).senderUserId];
}

/** Message body + exec options for the HTTP route: sender and capsule readers come from the request identity. */
function authenticatedMessagePost(
  store: ThreePaceStore,
  req: IncomingMessage,
  url: URL,
  remoteAccess: RemoteAccessConfig,
  body: Record<string, unknown>,
): { body: Parameters<typeof postThreadMessage>[2]; readers: string[] } {
  const snap = store.getSnapshotReadOnly();
  const actor = resolveRequestActor(snap, req, url, remoteAccess);
  const sender = messageSenderForRequest(snap, actor);
  return { body: { ...normalizeMessagePostBody(body), ...sender }, readers: [sender.senderUserId] };
}

export function normalizeMessagePostBody(body: Record<string, unknown>): Parameters<typeof postThreadMessage>[2] {
  const rawReplyToId = body.replyToId ?? body.replyToMessageId;
  const replyToId =
    typeof rawReplyToId === "string" && rawReplyToId.trim().length > 0
      ? rawReplyToId.trim()
      : null;
  const clientMsgId =
    typeof body.clientMsgId === "string" && body.clientMsgId.trim()
      ? body.clientMsgId.trim()
      : undefined;
  const permissionMode =
    body.permissionMode === "discuss" ||
    body.permissionMode === "review_each" ||
    body.permissionMode === "default" ||
    body.permissionMode === "approval" ||
    body.permissionMode === "full_auto"
      ? body.permissionMode
      : undefined;
  const reuseMessageId =
    typeof body.reuseMessageId === "string" && body.reuseMessageId.trim()
      ? body.reuseMessageId.trim()
      : undefined;
  const resumeMode =
    body.resumeMode === "foreground" || body.resumeMode === "background"
      ? body.resumeMode
      : undefined;
  return {
    ...(body as unknown as Parameters<typeof postThreadMessage>[2]),
    replyToId,
    clientMsgId,
    permissionMode,
    ...(reuseMessageId ? { reuseMessageId } : {}),
    ...(resumeMode ? { resumeMode } : {}),
  };
}

function isThreadRemovedByPeer(store: ThreePaceStore, threadId: string): boolean {
  const snap = store.getSnapshot();
  const thread = snap.threads.find((t) => t.id === threadId);
  if (!thread) return false;
  if (thread.kind === "friend_dm") {
    const friend = snap.friends.find((f) => f.id === thread.targetId || f.dmThreadId === threadId);
    return friend?.removedByPeer === true;
  }
  if (thread.kind === "group") {
    const group = snap.groups.find((g) => g.id === thread.targetId || g.threadId === threadId);
    return group?.removedByPeer === true;
  }
  return false;
}

function pathDirname(p: string): string {
  const idx = p.lastIndexOf("/");
  return idx <= 0 ? "/" : p.slice(0, idx);
}

const FILE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".heic": "image/heic",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
  ".ogv": "video/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".tsx": "text/plain; charset=utf-8",
  ".jsx": "text/plain; charset=utf-8",
  ".py": "text/plain; charset=utf-8",
  ".rs": "text/plain; charset=utf-8",
  ".go": "text/plain; charset=utf-8",
  ".java": "text/plain; charset=utf-8",
  ".c": "text/plain; charset=utf-8",
  ".cpp": "text/plain; charset=utf-8",
  ".h": "text/plain; charset=utf-8",
  ".sh": "text/plain; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".toml": "text/plain; charset=utf-8",
  ".sql": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".ini": "text/plain; charset=utf-8",
  ".env": "text/plain; charset=utf-8",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tar": "application/x-tar",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

function inferContentTypeFromName(filename: string, fallbackMime?: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext && FILE_MIME_BY_EXT[ext]) return FILE_MIME_BY_EXT[ext]!;
  if (fallbackMime && fallbackMime.trim() && fallbackMime !== "application/octet-stream") {
    return fallbackMime.trim();
  }
  return "application/octet-stream";
}

function safeRealpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function getUserCommonFileRoots(): string[] {
  const home = os.homedir();
  const roots = new Set<string>();
  for (const folder of ["Downloads", "Desktop", "Documents"]) {
    const resolved = path.resolve(path.join(home, folder));
    roots.add(resolved);
    if (fs.existsSync(resolved)) {
      try {
        roots.add(fs.realpathSync(resolved));
      } catch {
        // ignore
      }
    }
  }
  return Array.from(roots);
}

function getAllowedFileRoots(store: ThreePaceStore, options?: { includeUserCommonDirs?: boolean }): string[] {
  const roots = new Set<string>();
  const addRoot = (raw: string | undefined) => {
    if (!raw || !raw.trim()) return;
    const resolved = path.resolve(raw);
    roots.add(resolved);
    if (fs.existsSync(resolved)) {
      try {
        roots.add(fs.realpathSync(resolved));
      } catch {
        // ignore
      }
    }
  };
  addRoot(store.dataDir);
  // Track 0 G1/G2: ~/.harness3/workbench is sealed — never an allowed root, even via an old mounted folder.
  const snap = store.getSnapshot();
  for (const folder of snap.mountedFolders) {
    if (isLegacyWorkbenchPath(folder.rootPath)) continue;
    addRoot(folder.rootPath);
  }
  if (options?.includeUserCommonDirs) {
    for (const commonRoot of getUserCommonFileRoots()) {
      roots.add(commonRoot);
    }
  }
  return Array.from(roots);
}

function findMatchingRoot(targetPath: string, allowedRoots: string[]): string | null {
  const normalized = path.resolve(targetPath);
  let best: string | null = null;
  for (const root of allowedRoots) {
    if (normalized === root || normalized.startsWith(root + path.sep)) {
      if (!best || root.length > best.length) {
        best = root;
      }
    }
  }
  return best;
}

function isPathInsideAnyRoot(targetPath: string, allowedRoots: string[]): boolean {
  return findMatchingRoot(targetPath, allowedRoots) !== null;
}

function isBlockedSensitiveFilePath(
  targetPath: string,
  matchedRoot: string,
  isUserCommonRoot: boolean,
): boolean {
  const rel = path.relative(matchedRoot, path.resolve(targetPath));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return true;
  const segments = rel.split(path.sep).filter(Boolean);
  for (const seg of segments) {
    if (isSensitivePathSegment(seg)) {
      return true;
    }
    if (isUserCommonRoot && seg.startsWith(".")) {
      return true;
    }
  }
  return false;
}

function lookupAttachmentInStore(
  store: ThreePaceStore,
  attachmentId: string,
): { localPath: string; name: string; mimeType?: string } | null {
  const snap = store.getSnapshot();
  for (const messages of Object.values(snap.messagesByThread)) {
    for (const m of messages) {
      for (const att of m.attachments ?? []) {
        if (att.id === attachmentId && att.localPath) {
          return { localPath: att.localPath, name: att.name, mimeType: att.mimeType };
        }
      }
    }
  }
  const safeId = attachmentId.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeId) return null;
  const attDir = path.resolve(store.dataDir, "attachments");
  if (!fs.existsSync(attDir)) return null;
  const prefix = `${safeId}-`;
  const match = fs.readdirSync(attDir).find((f) => f.startsWith(prefix));
  if (!match) return null;
  return {
    localPath: path.resolve(attDir, match),
    name: match.slice(prefix.length) || match,
  };
}

type SafeFileResolution =
  | {
      ok: true;
      realPath: string;
      displayName: string;
      mimeHint?: string;
      attachmentId?: string;
    }
  | {
      ok: false;
      status: number;
      error: string;
    };

function resolveSafeFileTarget(
  store: ThreePaceStore,
  input: { reqPath?: string; attachmentId?: string; includeUserCommonDirs?: boolean },
): SafeFileResolution {
  const allowedRoots = getAllowedFileRoots(store, { includeUserCommonDirs: input.includeUserCommonDirs });
  const userCommonRootSet = input.includeUserCommonDirs ? new Set(getUserCommonFileRoots()) : null;
  const attachmentId = (input.attachmentId ?? "").trim();
  const reqPath = (input.reqPath ?? "").trim();

  if (!attachmentId && !reqPath) {
    return { ok: false, status: 400, error: "Missing path or attachmentId" };
  }

  let candidatePath = "";
  let displayName = "";
  let mimeHint: string | undefined;

  if (attachmentId) {
    const found = lookupAttachmentInStore(store, attachmentId);
    // not referenced by a stored message (e.g. a legacy `<attId>/<filename>` upload): same on-disk layouts as the
    // path-based lookup, so id / absolute / relative forms resolve to the same file and the same authorization
    const onDisk = found ? null : resolveAttachmentFileOnDisk(store.dataDir, attachmentId);
    if (!found && !onDisk) {
      return { ok: false, status: 404, error: "Attachment not found" };
    }
    candidatePath = found ? found.localPath : onDisk!.realPath;
    displayName = found ? found.name : onDisk!.name;
    mimeHint = found?.mimeType;
  } else if (path.isAbsolute(reqPath)) {
    candidatePath = path.resolve(reqPath);
    displayName = path.basename(candidatePath);
  } else {
    // Relative path: try store.dataDir first, then mounted folders
    const searchBases = [
      path.resolve(store.dataDir),
      ...store.getSnapshot().mountedFolders.map((f) => path.resolve(f.rootPath)),
    ];
    let insideCandidate = "";
    let existingCandidate = "";
    for (const base of searchBases) {
      const resolved = path.resolve(base, reqPath);
      if (resolved === base || resolved.startsWith(base + path.sep)) {
        if (!insideCandidate) insideCandidate = resolved;
        if (fs.existsSync(resolved)) {
          existingCandidate = resolved;
          break;
        }
      }
    }
    if (!existingCandidate && !insideCandidate) {
      return { ok: false, status: 403, error: "Forbidden: path escapes allowed roots" };
    }
    candidatePath = existingCandidate || insideCandidate;
    displayName = path.basename(candidatePath);
  }

  if (isLegacyWorkbenchPath(candidatePath)) {
    return { ok: false, status: 410, error: `LEGACY_WORKBENCH_BLOCKED: ${legacyBlockedPayload().message}` };
  }

  if (!fs.existsSync(candidatePath)) {
    const matchedCandidateRoot = findMatchingRoot(candidatePath, allowedRoots);
    if (!matchedCandidateRoot) {
      return { ok: false, status: 403, error: "Forbidden: path is outside allowed roots" };
    }
    if (
      isBlockedSensitiveFilePath(
        candidatePath,
        matchedCandidateRoot,
        Boolean(userCommonRootSet?.has(matchedCandidateRoot)),
      )
    ) {
      return { ok: false, status: 403, error: "Forbidden: access to sensitive path is blocked" };
    }
    return { ok: false, status: 404, error: "File not found" };
  }

  let realPath: string;
  try {
    realPath = fs.realpathSync(candidatePath);
  } catch {
    return { ok: false, status: 404, error: "File not found" };
  }

  const matchedRealRoot = findMatchingRoot(realPath, allowedRoots);
  if (!matchedRealRoot) {
    return { ok: false, status: 403, error: "Forbidden: path is outside allowed roots" };
  }

  const isUserCommonRoot = Boolean(userCommonRootSet?.has(matchedRealRoot));
  if (isBlockedSensitiveFilePath(realPath, matchedRealRoot, isUserCommonRoot)) {
    return { ok: false, status: 403, error: "Forbidden: access to sensitive path is blocked" };
  }

  const stat = fs.statSync(realPath);
  if (!stat.isFile()) {
    return { ok: false, status: 400, error: "Target is not a regular file" };
  }

  return {
    ok: true,
    realPath,
    displayName: displayName || path.basename(realPath),
    mimeHint,
    attachmentId: attachmentId || undefined,
  };
}

async function handleGetPreviewHtml(
  store: ThreePaceStore,
  url: URL,
  res: ServerResponse,
  authorize?: ResolvedFileGate,
): Promise<void> {
  const attachmentId = url.searchParams.get("attachmentId")?.trim() || undefined;
  const docId = url.searchParams.get("docId")?.trim() || undefined;
  const reqPath = url.searchParams.get("path")?.trim() || undefined;

  if (!attachmentId && !docId && !reqPath) {
    sendJson(res, 400, { ok: false, error: "attachmentId or docId is required" });
    return;
  }

  let resolvedPath = "";
  let displayName = "";

  if (docId) {
    const snap = store.getSnapshotReadOnly();
    const doc = snap.docs.find((d) => d.id === docId);
    if (!doc) {
      sendJson(res, 404, { ok: false, error: `Document not found: ${docId}` });
      return;
    }

    const docAttId = (doc.fileAttachmentId || doc.pdfAttachmentId || "").trim() || undefined;
    const diskPathFromDoc = resolveDocAttachmentFilePath(store.dataDir, doc);
    const artifactForDoc = !diskPathFromDoc
      ? snap.artifacts.find((a) => a.docId === docId && a.localFilePath)
      : undefined;

    const candidatePath = diskPathFromDoc || artifactForDoc?.localFilePath || undefined;
    if (!docAttId && !candidatePath) {
      sendJson(res, 404, { ok: false, error: "Document has no previewable file on disk" });
      return;
    }

    const safe = resolveSafeFileTarget(store, {
      attachmentId: candidatePath ? undefined : docAttId,
      reqPath: candidatePath,
      includeUserCommonDirs: false,
    });
    if (!safe.ok) {
      sendJson(res, safe.status, { ok: false, error: safe.error });
      return;
    }
    resolvedPath = safe.realPath;
    displayName = doc.fileName || doc.pdfFileName || doc.title || safe.displayName;
  } else {
    const safe = resolveSafeFileTarget(store, {
      attachmentId,
      reqPath,
      includeUserCommonDirs: false,
    });
    if (!safe.ok) {
      sendJson(res, safe.status, { ok: false, error: safe.error });
      return;
    }
    if (authorize) {
      const gate = authorize(safe);
      if (!gate.ok) {
        sendJson(res, gate.status, gate.payload);
        return;
      }
    }
    resolvedPath = safe.realPath;
    displayName = safe.displayName;
  }

  const converted = await convertOfficeFileToHtml(resolvedPath, displayName);
  if (!converted.ok) {
    sendJson(res, converted.status, { ok: false, error: converted.error });
    return;
  }

  sendJson(res, 200, {
    ok: true,
    html: converted.html,
    title: converted.title,
    ext: converted.ext,
  });
}

/** ACL for a file target AFTER it was resolved to its real path (the same path that will be streamed). */
type ResolvedFileGate = (target: { realPath: string; attachmentId?: string; peerProxy?: boolean }) => { ok: true } | { ok: false; status: number; payload: unknown };

/**
 * Byte-serving routes (attachments, /api/files/raw): an approval-card denial (status 200, card + needsYou in the body —
 * never a silent refusal) is sent as 403 so a browser / <img> / pdf.js never treats the JSON as the file.
 */
function byteReadDenialStatus(status: number): number {
  return status === 200 ? 403 : status;
}

/**
 * Attachment / doc ACL on a resolved real path: an attachment named by id, or any path whose REAL location is inside
 * the attachments directory (absolute, relative, `..`, symlinked), is checked against the docs it backs.
 */
function authorizeResolvedFile(
  ctx: Parameters<typeof requireTrustedActor>[0],
  dataDir: string,
  target: { realPath: string; attachmentId?: string; peerProxy?: boolean },
): { ok: true } | { ok: false; status: number; payload: unknown } {
  if (target.peerProxy) {
    // a peer's file (cache hit or remote fetch) is read on behalf of the caller: same trusted reader + bot policy
    const gate = requireTrustedReader(ctx, path.basename(target.realPath) || "文件");
    return gate.ok ? { ok: true } : { ok: false, status: gate.status, payload: gate.payload };
  }
  const byPath = attachmentRefFor(dataDir, { path: target.realPath });
  const ref = byPath ?? (target.attachmentId ? { attId: target.attachmentId } : null);
  // doc-bound attachments: doc ACL (which includes the bot policy); everything else: trusted reader + bot policy
  const gate = ref ? authorizeAttachmentRead(ctx, ref) : requireTrustedReader(ctx, path.basename(target.realPath));
  if (!gate.ok) return { ok: false, status: gate.status, payload: gate.payload };
  if (byPath && target.attachmentId) {
    const second = authorizeAttachmentRead(ctx, { attId: target.attachmentId });
    if (!second.ok) return { ok: false, status: second.status, payload: second.payload };
  }
  return { ok: true };
}

async function handleGetRawFile(
  store: ThreePaceStore,
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
  p2pSync?: P2pSyncCoordinator,
  /** Track 9: attachment / doc ACL on the resolved target (also the P2P proxy branch) */
  authorize?: ResolvedFileGate,
  /** Track 1 / 7: export-artifact source re-check on the final real path BEFORE the file is opened (GET / HEAD / Range) */
  authorizeTarget?: (realPath: string) => { ok: true } | { ok: false; status: number; body: Record<string, unknown> },
): Promise<void> {
  const reqPath = url.searchParams.get("path") ?? undefined;
  const attachmentId = url.searchParams.get("attachmentId") ?? undefined;
  const peerNodeId = url.searchParams.get("peerNodeId")?.trim() || undefined;
  const messageId = url.searchParams.get("messageId")?.trim() || undefined;
  const download = url.searchParams.get("download") === "1" || url.searchParams.get("download") === "true";

  // Cross-peer P2P file proxy (with local peer-cache support for offline viewing)
  if (peerNodeId && reqPath && messageId && p2pSync) {
    // authorize BEFORE the peer cache is opened or a remote request is made
    if (authorize) {
      const gate = authorize({ realPath: reqPath, peerProxy: true });
      if (!gate.ok) {
        sendJson(res, byteReadDenialStatus(gate.status), gate.payload);
        return;
      }
    }
    const fetched = await p2pSync.fetchPeerMessageFile(peerNodeId, {
      filePath: reqPath,
      messageId,
    });
    if (!fetched.ok || !fetched.buffer) {
      const status = fetched.error?.includes("Forbidden") || fetched.error?.includes("Unauthorized") ? 403 : 404;
      sendJson(res, status, { ok: false, error: fetched.error ?? "Peer file not found" });
      return;
    }
    const displayName = fetched.fileName || path.basename(reqPath) || "file";
    const contentType = fetched.mimeType || inferContentTypeFromName(displayName);
    const disposition = download ? "attachment" : "inline";
    const asciiFallback = displayName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
    const encodedName = encodeURIComponent(displayName).replace(
      /['()*]/g,
      (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    const contentDisposition = `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`;
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": String(fetched.buffer.byteLength),
      "Cache-Control": "private, max-age=300",
      ...inertFileHeaders(contentType, displayName, contentDisposition),
    });
    if ((req.method || "GET").toUpperCase() === "HEAD") {
      res.end();
    } else {
      res.end(fetched.buffer);
    }
    return;
  }

  const resolved = resolveSafeFileTarget(store, { reqPath, attachmentId, includeUserCommonDirs: true });
  if (!resolved.ok) {
    sendJson(res, resolved.status, { ok: false, error: resolved.error });
    return;
  }
  if (authorize) {
    const gate = authorize(resolved);
    if (!gate.ok) {
      sendJson(res, byteReadDenialStatus(gate.status), gate.payload);
      return;
    }
  }

  const { realPath, displayName, mimeHint } = resolved;
  if (authorizeTarget) {
    const gate = authorizeTarget(realPath);
    if (!gate.ok) {
      sendJson(res, gate.status, gate.body);
      return;
    }
  }
  const stat = fs.statSync(realPath);
  const contentType = inferContentTypeFromName(displayName, mimeHint);
  const disposition = download ? "attachment" : "inline";
  const asciiFallback = displayName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encodedName = encodeURIComponent(displayName).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const contentDisposition = `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`;

  const rangeHeader = req.headers.range;
  if (rangeHeader && typeof rangeHeader === "string" && rangeHeader.startsWith("bytes=")) {
    const [startStr, endStr] = rangeHeader.slice(6).split("-");
    const start = startStr ? Number.parseInt(startStr, 10) : 0;
    const end = endStr ? Math.min(Number.parseInt(endStr, 10), stat.size - 1) : stat.size - 1;
    if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && end < stat.size) {
      res.writeHead(206, {
        "Content-Type": contentType,
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Content-Length": String(end - start + 1),
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-cache",
        ...inertFileHeaders(contentType, displayName, contentDisposition),
      });
      if ((req.method || "GET").toUpperCase() === "HEAD") {
        res.end();
      } else {
        fs.createReadStream(realPath, { start, end }).pipe(res);
      }
      return;
    }
  }

  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": String(stat.size),
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-cache",
    ...inertFileHeaders(contentType, displayName, contentDisposition),
  });
  if ((req.method || "GET").toUpperCase() === "HEAD") {
    res.end();
  } else {
    fs.createReadStream(realPath).pipe(res);
  }
}

function handleRenameFile(
  store: ThreePaceStore,
  body: Record<string, unknown>,
  res: ServerResponse,
): void {
  const rawNewName = typeof body.newName === "string" ? body.newName.trim() : "";
  if (
    !rawNewName ||
    rawNewName === "." ||
    rawNewName === ".." ||
    rawNewName.includes("..") ||
    rawNewName.includes("/") ||
    rawNewName.includes("\\") ||
    rawNewName.includes("\0") ||
    rawNewName.length > 200
  ) {
    sendJson(res, 400, { ok: false, error: "Invalid file name" });
    return;
  }

  const reqPath = typeof body.path === "string" ? body.path : undefined;
  if (reqPath) assertNotProtectedAppBundle(reqPath);
  const attachmentId = typeof body.attachmentId === "string" ? body.attachmentId : undefined;
  const resolved = resolveSafeFileTarget(store, { reqPath, attachmentId });
  if (!resolved.ok) {
    sendJson(res, resolved.status, { ok: false, error: resolved.error });
    return;
  }

  const oldPath = resolved.realPath;
  assertNotProtectedAppBundle(oldPath);
  const dir = path.dirname(oldPath);
  const attDirReal = safeRealpath(path.join(store.dataDir, "attachments"));
  const oldBase = path.basename(oldPath);
  const attPrefixMatch = oldBase.match(/^(att_[a-zA-Z0-9_-]+)-/);
  const isAttachmentFile =
    (dir === attDirReal || dir.startsWith(attDirReal + path.sep)) &&
    Boolean(resolved.attachmentId || attPrefixMatch);

  let diskNewName = rawNewName;
  let displayNewName = rawNewName;
  let matchedAttId = resolved.attachmentId || (attPrefixMatch ? attPrefixMatch[1] : undefined);

  if (isAttachmentFile && matchedAttId) {
    const prefix = `${matchedAttId}-`;
    if (rawNewName.startsWith(prefix)) {
      diskNewName = rawNewName;
      displayNewName = rawNewName.slice(prefix.length) || rawNewName;
    } else {
      diskNewName = `${prefix}${rawNewName}`;
      displayNewName = rawNewName;
    }
  }

  const newPath = path.resolve(dir, diskNewName);
  assertNotProtectedAppBundle(newPath);
  const allowedRoots = getAllowedFileRoots(store);
  if (!isPathInsideAnyRoot(newPath, allowedRoots)) {
    sendJson(res, 403, { ok: false, error: "Forbidden: target path is outside allowed roots" });
    return;
  }

  if (newPath !== oldPath && fs.existsSync(newPath)) {
    sendJson(res, 409, { ok: false, error: "Target file already exists" });
    return;
  }

  if (newPath !== oldPath) {
    fs.renameSync(oldPath, newPath);
  }

  const newMime = inferContentTypeFromName(displayNewName);
  let snapshotUpdated = false;
  store.mutate("attachment_renamed", (snap) => {
    for (const messages of Object.values(snap.messagesByThread)) {
      for (const m of messages) {
        if (!m.attachments || m.attachments.length === 0) continue;
        for (const att of m.attachments) {
          const attReal = att.localPath ? safeRealpath(att.localPath) : "";
          const isMatch =
            (matchedAttId && att.id === matchedAttId) ||
            (att.localPath && (att.localPath === oldPath || attReal === oldPath));
          if (isMatch) {
            att.name = displayNewName;
            att.localPath = newPath;
            if (att.url && att.url.startsWith("/api/attachments/")) {
              att.url = `/api/attachments/${encodeURIComponent(att.id)}/${encodeURIComponent(displayNewName)}`;
            }
            if (newMime !== "application/octet-stream") {
              att.mimeType = newMime.split(";")[0]!.trim();
            }
            snapshotUpdated = true;
          }
        }
      }
    }
  });

  sendJson(res, 200, {
    ok: true,
    oldPath,
    newPath,
    name: displayNewName,
    snapshotUpdated,
  });
}

function escapeCsvCell(val: unknown): string {
  const s = String(val ?? "");
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function docToCsvForExport(doc: DocItem, sheetIdx = 0): string {
  const extracted = extractSheetDataFromDoc(doc, sheetIdx);
  const lines: string[] = [];
  if (extracted.columns.length > 0) {
    lines.push(extracted.columns.map(escapeCsvCell).join(","));
  }
  for (const row of extracted.rows) {
    lines.push(row.map(escapeCsvCell).join(","));
  }
  return `\uFEFF${lines.join("\r\n")}`;
}

function docToMarkdownForExport(doc: DocItem): string {
  if (doc.kind === "sheet" && Array.isArray(doc.sheets) && doc.sheets.length > 0) {
    return doc.sheets
      .map((tab) => {
        const rows = tab.rows ?? [];
        if (rows.length === 0) return `## ${tab.title}\n`;
        const header = rows[0]!.map((c) => String(c?.raw ?? "").replace(/\|/g, "\\|").replace(/\n/g, " "));
        const sep = header.map(() => "---");
        const body = rows.slice(1).map((r) =>
          header.map((_, idx) => String(r[idx]?.raw ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ")),
        );
        return [
          `## ${tab.title}`,
          `| ${header.join(" | ")} |`,
          `| ${sep.join(" | ")} |`,
          ...body.map((r) => `| ${r.join(" | ")} |`),
        ].join("\n");
      })
      .join("\n\n");
  }
  return doc.content ?? "";
}

/**
 * Project `sheet_write` content policy for a route-derived actor (applies to every member, the owner's own bot
 * included). Returns null when allowed, else an approval card response (project_policy_override + needsYou) —
 * never a silent 403. Shared by XLSX import and ghost-diff batch decisions.
 */

/**
 * XLSX import = creating a sheet doc: the route-derived actor must be allowed to write sheets (a bot by its call
 * policy) and, inside a project, by that project's content policy (applies to everyone, like doc edits). The target
 * project / group must exist. Returns null when allowed, else the response (approval card, never a silent 403).
 */
function authorizeSheetImport(
  store: ThreePaceStore,
  actor: VaultActor,
  projectId: string | null,
  groupId: string | null,
): { status: number; body: Record<string, unknown> } | null {
  const snap = store.getSnapshotReadOnly();
  const project = projectId ? snap.projects.find((p) => p.id === projectId) : undefined;
  if (projectId && !project) return { status: 404, body: { ok: false, code: "PROJECT_NOT_FOUND", error: `项目不存在：${projectId}` } };
  if (groupId && !snap.groups.some((g) => g.id === groupId && !g.removedByPeer)) {
    return { status: 404, body: { ok: false, code: "GROUP_NOT_FOUND", error: `群聊不存在：${groupId}` } };
  }
  const bot = actor.botId ? snap.bots.find((b) => b.id === actor.botId) : undefined;
  if (actor.botId && (!bot || bot.callPolicy?.allowDocAndSheetWrite === false)) {
    const reason = `${bot?.name ?? actor.botId} 未被授权写入表格，导入 XLSX 新建表格需要你确认。`;
    const approval = requestBotWriteApproval(store, actor as VaultActor & { botId: string }, "导入表格", reason, "sheet_import_xlsx");
    return { status: 200, body: { ...approval } };
  }
  if (project) {
    const refused = projectSheetWriteGate(store, actor, project);
    if (refused) return refused;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Track 5 · system font families + image revision helpers            */
/* ------------------------------------------------------------------ */

const FONT_FILE_RE = /\.(ttf|otf|ttc)$/i;
const FONT_SCAN_DEFAULTS = { maxFiles: 5000, maxFileBytes: 64 * 1024 * 1024, maxDepth: 6 } as const;

/** A font root: a trusted anchor directory plus a relative path below it (no `..`, no absolute parts). */
export interface FontRoot {
  anchor: string;
  rel: string;
}

/** The only directories the font list ever reads (macOS system, local and per-user fonts), anchored at / and ~. */
export function systemFontRoots(): FontRoot[] {
  return [
    { anchor: "/", rel: "System/Library/Fonts" },
    { anchor: "/", rel: "Library/Fonts" },
    { anchor: os.homedir(), rel: "Library/Fonts" },
  ];
}

/** Identity of a checked filesystem object: what we open / list later must still be this object. */
interface FsIdentity {
  dev: number;
  ino: number;
}
const sameObject = (st: fs.Stats, id: FsIdentity) => st.dev === id.dev && st.ino === id.ino;

/**
 * Runs `fn` with the process cwd bound to the directory reached by `abs` — only when that directory is (still) the
 * object `id` (dev / ino; null = trust what `abs` resolves to, used for a realpath'd anchor). Everything `fn` does
 * with RELATIVE names (readdir ".", lstat / open / chdir of a child) is resolved against that directory object, not
 * against a path, so an ancestor swapped for a symlink cannot redirect it (Node has no openat; the cwd is the only
 * directory-handle-relative lookup available). Fully synchronous: no other JS observes the changed cwd, and the
 * previous cwd is restored before returning.
 */
function inFontDir<T>(abs: string, id: FsIdentity | null, fn: (here: FsIdentity) => T): T | null {
  let prev: string;
  try {
    prev = process.cwd();
  } catch {
    return null;
  }
  try {
    process.chdir(abs);
  } catch {
    return null;
  }
  try {
    const here = fs.statSync(".");
    if (!here.isDirectory() || (id && !sameObject(here, id))) return null;
    return fn({ dev: here.dev, ino: here.ino });
  } catch {
    return null;
  } finally {
    try {
      process.chdir(prev);
    } catch {
      process.chdir(os.tmpdir());
    }
  }
}

/** Steps into the child directory `name` of the current (verified) directory: a real directory, never a symlink. */
function enterChildDir(name: string): FsIdentity | null {
  const st = fs.lstatSync(name);
  if (st.isSymbolicLink() || !st.isDirectory()) return null;
  process.chdir(name);
  const here = fs.statSync(".");
  // swapped between the lstat and the chdir: the directory we are in is not the one that was checked
  return sameObject(here, st) ? { dev: here.dev, ino: here.ino } : null;
}

/**
 * Resolves a font root component by component from its anchor: the anchor's real path is trusted, then every
 * component is entered relative to the previous, verified directory (a symlink at ANY level is refused).
 * Returns the directory path and its identity, or null.
 */
function anchoredFontDir(root: FontRoot): { dir: string; id: FsIdentity } | null {
  if (!path.isAbsolute(root.anchor) || root.anchor.includes("\0") || root.rel.includes("\0") || path.isAbsolute(root.rel)) return null;
  const parts = root.rel.split(/[\\/]+/).filter(Boolean);
  if (parts.some((p) => p === "." || p === "..")) return null;
  let anchor: string;
  try {
    anchor = fs.realpathSync(root.anchor);
  } catch {
    return null;
  }
  const id = inFontDir(anchor, null, (here) => {
    let cur: FsIdentity | null = here;
    for (const part of parts) {
      cur = enterChildDir(part);
      if (!cur) return null;
    }
    return cur;
  });
  return id ? { dir: path.join(anchor, ...parts), id } : null;
}

/**
 * Family names from font files under `roots`. Every root is validated component by component from its trusted
 * anchor; symlinks (files or dirs, at any level) are never followed. Traversal is bound to verified directory
 * objects ({@link inFontDir}): a directory is listed, its children are lstat'ed / opened by NAME relative to it, and a
 * child directory is only entered later when the path still leads to the very object registered while its parent was
 * bound — an ancestor swapped for a symlink at any moment (before / after a listing, before an open) never redirects
 * the scan. Opened files (O_NOFOLLOW) must be the checked file (fstat dev / ino). Only the header, table directory and
 * the `name` table are read. Hidden system UI families (".SF …") are skipped. No child processes.
 */
export async function listSystemFontFamilies(
  roots: FontRoot[],
  opts: { maxFiles?: number; maxFileBytes?: number; maxDepth?: number; hooks?: FontScanHooks } = {},
): Promise<{ families: string[]; truncated: boolean }> {
  const maxFiles = opts.maxFiles ?? FONT_SCAN_DEFAULTS.maxFiles;
  const maxFileBytes = opts.maxFileBytes ?? FONT_SCAN_DEFAULTS.maxFileBytes;
  const maxDepth = opts.maxDepth ?? FONT_SCAN_DEFAULTS.maxDepth;
  const hooks = opts.hooks;
  const families = new Set<string>();
  let scanned = 0;
  let truncated = false;
  type Entry = { name: string; id: FsIdentity };
  for (const root of roots) {
    const start = anchoredFontDir(root);
    if (!start) continue;
    const queue: Array<{ dir: string; id: FsIdentity; depth: number }> = [{ ...start, depth: 0 }];
    while (queue.length && !truncated) {
      const { dir, id, depth } = queue.shift()!;
      hooks?.beforeReadDir?.(dir);
      const listing = inFontDir(dir, id, () => {
        const entries = fs.readdirSync(".", { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
        hooks?.afterReadDir?.(dir);
        const dirs: Entry[] = [];
        const files: Entry[] = [];
        for (const e of entries) {
          if (e.isSymbolicLink()) continue;
          let st: fs.Stats;
          try {
            st = fs.lstatSync(e.name); // relative to the bound directory, never through a re-resolved path
          } catch {
            continue;
          }
          if (st.isSymbolicLink()) continue;
          if (st.isDirectory()) dirs.push({ name: e.name, id: { dev: st.dev, ino: st.ino } });
          else if (st.isFile() && FONT_FILE_RE.test(e.name) && st.size <= maxFileBytes && st.size >= 12) files.push({ name: e.name, id: { dev: st.dev, ino: st.ino } });
        }
        return { dirs, files };
      });
      if (!listing) continue;
      if (depth < maxDepth) for (const d of listing.dirs) queue.push({ dir: path.join(dir, d.name), id: d.id, depth: depth + 1 });
      for (let i = 0; i < listing.files.length && !truncated; i += 64) {
        const chunk = listing.files.slice(i, i + 64);
        // re-entered by identity: if the directory moved since it was listed, its files are skipped
        inFontDir(dir, id, () => {
          for (const f of chunk) {
            if (scanned >= maxFiles) {
              truncated = true;
              return;
            }
            scanned++;
            hooks?.beforeOpenFile?.(path.join(dir, f.name));
            for (const fam of readFontFileHere(f.name, f.id, maxFileBytes)) if (!fam.startsWith(".")) families.add(fam);
          }
        });
        await new Promise((r) => setImmediate(r));
      }
    }
    if (truncated) break;
  }
  return { families: [...families].sort((a, b) => a.localeCompare(b, "en")), truncated };
}

/** Test seams: run right before a directory is listed / right after its names were read / before a font file is opened. */
export interface FontScanHooks {
  beforeReadDir?: (dir: string) => void;
  afterReadDir?: (dir: string) => void;
  beforeOpenFile?: (file: string) => void;
}

/** Reads `name` relative to the current (verified) directory: O_NOFOLLOW, and it must be the checked file. */
function readFontFileHere(name: string, checked: FsIdentity, maxBytes: number): string[] {
  let fd: number | null = null;
  try {
    // non-blocking + fstat: a font swapped for a FIFO after the check must not block the scan
    const hit = openRegularFileSync(name);
    if (!hit) return [];
    fd = hit.fd;
    const opened = hit.stat;
    if (!sameObject(opened, checked)) return [];
    const size = opened.size;
    if (size > maxBytes || size < 12) return [];
    const handle = fd;
    let budget = 2 * 1024 * 1024;
    return parseFontFamiliesFrom({
      size,
      read: (offset, length) => {
        if ((budget -= length) < 0) return null;
        const out = Buffer.alloc(length);
        return fs.readSync(handle, out, 0, length, offset) === length ? out : null;
      },
    });
  } catch {
    return [];
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

let fontCache: { at: number; families: string[]; truncated: boolean } | null = null;
let fontScan: Promise<{ at: number; families: string[]; truncated: boolean }> | null = null;
const FONT_CACHE_MS = 10 * 60 * 1000;

async function cachedSystemFontFamilies(): Promise<{ at: number; families: string[]; truncated: boolean }> {
  if (fontCache && Date.now() - fontCache.at < FONT_CACHE_MS) return fontCache;
  fontScan ??= listSystemFontFamilies(systemFontRoots())
    .then((r) => (fontCache = { at: Date.now(), ...r }))
    .finally(() => {
      fontScan = null;
    });
  return fontScan;
}

/** maxPixels: decoded pixels across every image of a lossless WebP stream (CPU / memory bound of the full decode). */
export const IMAGE_REVISION_LIMITS = { maxBytes: 32 * 1024 * 1024, maxSide: 16384, maxPixels: 48_000_000 } as const;

/** PNG / WebP (VP8, VP8L, VP8X) size from the magic bytes; null for anything else. */
export function imageDimensions(buf: Buffer): { mime: "image/png" | "image/webp"; w: number; h: number } | null {
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a && buf.toString("latin1", 12, 16) === "IHDR") {
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    return w > 0 && h > 0 ? { mime: "image/png", w, h } : null;
  }
  if (buf.length >= 30 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") {
    const chunk = buf.toString("latin1", 12, 16);
    let w = 0;
    let h = 0;
    if (chunk === "VP8X") {
      w = buf.readUIntLE(24, 3) + 1;
      h = buf.readUIntLE(27, 3) + 1;
    } else if (chunk === "VP8L") {
      if (buf[20] !== 0x2f) return null;
      const bits = buf.readUInt32LE(21);
      w = (bits & 0x3fff) + 1;
      h = ((bits >>> 14) & 0x3fff) + 1;
    } else if (chunk === "VP8 ") {
      if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
      w = buf.readUInt16LE(26) & 0x3fff;
      h = buf.readUInt16LE(28) & 0x3fff;
    } else return null;
    return w > 0 && h > 0 ? { mime: "image/webp", w, h } : null;
  }
  return null;
}

function checkImageRevisionBody(
  doc: DocItem,
  body: Record<string, unknown>,
): { ok: true; mime: "image/png" | "image/webp"; base64: string; w: number; h: number } | { ok: false; code: string; error: string } {
  // the same hosted-format decision as the image editor (@3pace/shared): case-insensitive MIME, extension fallback, never SVG
  if (!editableImageMime(doc)) return { ok: false, code: "NOT_IMAGE_DOC", error: "只能为图片编辑器支持的图片文件（PNG / JPEG / WebP / GIF / BMP / AVIF）保存修订" };
  if (body.mime !== "image/png" && body.mime !== "image/webp") return { ok: false, code: "BAD_MIME", error: "图片修订仅接受无损 PNG 或无损 WebP" };
  const mime = body.mime;
  const raw = typeof body.dataBase64 === "string" ? body.dataBase64 : "";
  const base64 = raw.includes(",") ? raw.slice(raw.indexOf(",") + 1) : raw;
  if (!base64 || base64.length > Math.ceil((IMAGE_REVISION_LIMITS.maxBytes * 4) / 3) + 8 || !/^[A-Za-z0-9+/]+=*$/.test(base64)) {
    return { ok: false, code: "BAD_IMAGE", error: `图片数据无效或超过 ${IMAGE_REVISION_LIMITS.maxBytes / 1024 / 1024}MB` };
  }
  const buf = Buffer.from(base64, "base64");
  if (buf.length > IMAGE_REVISION_LIMITS.maxBytes) return { ok: false, code: "TOO_LARGE", error: "图片超过 32MB" };
  const decoded = mime === "image/png" ? verifyPngComplete(buf) : verifyLosslessWebp(buf);
  if (!decoded.ok) return { ok: false, code: decoded.code, error: decoded.error };
  if (decoded.w > IMAGE_REVISION_LIMITS.maxSide || decoded.h > IMAGE_REVISION_LIMITS.maxSide) {
    return { ok: false, code: "TOO_LARGE", error: `图片尺寸超过 ${IMAGE_REVISION_LIMITS.maxSide}×${IMAGE_REVISION_LIMITS.maxSide}` };
  }
  return { ok: true, mime, base64, w: decoded.w, h: decoded.h };
}

/**
 * Lossless WebP revision check (RIFF container walked completely before anything is written): the RIFF size covers
 * exactly the bytes sent (no truncation, no trailing data), every chunk is in bounds (even-padded), the image is a
 * single VP8L bitstream — simple (`VP8L`) or extended (`VP8X` + optional ICCP / EXIF / XMP + `VP8L`) — with a valid
 * VP8L header (signature 0x2f, version 0) whose size matches the VP8X canvas. A lossy `VP8 ` bitstream is refused
 * (LOSSY_WEBP); animation / alpha-plane (`ANIM`, `ANMF`, `ALPH`) and unknown chunks are refused. Then the VP8L
 * bitstream is fully entropy-decoded (`runtime/vp8l.ts`, bounded by IMAGE_REVISION_LIMITS.maxPixels → TOO_LARGE).
 */
export function verifyLosslessWebp(buf: Buffer): { ok: true; w: number; h: number } | { ok: false; code: "BAD_IMAGE" | "LOSSY_WEBP" | "TOO_LARGE"; error: string } {
  const bad = (why: string) => ({ ok: false as const, code: "BAD_IMAGE" as const, error: `WebP 不完整或无效：${why}` });
  if (buf.length < 20 || buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WEBP") return bad("不是 WebP 文件");
  if (buf.readUInt32LE(4) !== buf.length - 8) return bad("RIFF 长度与数据不符（被截断或带有多余数据）");
  const chunks: Array<{ type: string; data: Buffer }> = [];
  let off = 12;
  while (off < buf.length) {
    if (off + 8 > buf.length) return bad("块头被截断");
    const type = buf.toString("latin1", off, off + 4);
    const len = buf.readUInt32LE(off + 4);
    const padded = len + (len & 1);
    if (off + 8 + padded > buf.length) return bad(`${type} 块长度越界`);
    chunks.push({ type, data: buf.subarray(off + 8, off + 8 + len) });
    off += 8 + padded;
  }
  if (chunks.some((c) => c.type === "VP8 ")) return { ok: false, code: "LOSSY_WEBP", error: "图片修订只接受无损 WebP（VP8L），不接受有损 WebP" };
  let canvas: { w: number; h: number } | null = null;
  let rest = chunks;
  if (chunks[0]?.type === "VP8X") {
    const x = chunks[0].data;
    if (x.length !== 10) return bad("VP8X 无效");
    if (x[0]! & 0x02) return bad("不支持动图 WebP");
    canvas = { w: x.readUIntLE(4, 3) + 1, h: x.readUIntLE(7, 3) + 1 };
    rest = chunks.slice(1).filter((c) => c.type !== "ICCP" && c.type !== "EXIF" && c.type !== "XMP ");
  }
  if (rest.length !== 1 || rest[0]!.type !== "VP8L") return bad("必须恰好包含一个无损图像块（VP8L）");
  const l = rest[0]!.data;
  if (l.length < 6 || l[0] !== 0x2f) return bad("VP8L 签名错误");
  const bits = l.readUInt32LE(1);
  const w = (bits & 0x3fff) + 1;
  const h = ((bits >>> 14) & 0x3fff) + 1;
  if (bits >>> 29 !== 0) return bad("VP8L 版本无效");
  if (canvas && (canvas.w !== w || canvas.h !== h)) return bad("VP8X 画布尺寸与图像不符");
  // the whole bitstream is decoded (bounded) — a stream a strict decoder refuses never becomes a revision
  const decoded = decodeVp8l(l, { maxSide: IMAGE_REVISION_LIMITS.maxSide, maxPixels: IMAGE_REVISION_LIMITS.maxPixels });
  if (!decoded.ok) return decoded;
  return { ok: true, w, h };
}

/** Decoded pixel-stream budget for a revision (bytes after inflate). */
const PNG_MAX_INFLATED = 512 * 1024 * 1024;
let PNG_CRC: Uint32Array | null = null;
function pngCrc(buf: Buffer, from: number, to: number): number {
  if (!PNG_CRC) {
    PNG_CRC = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      PNG_CRC[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = from; i < to; i++) c = PNG_CRC[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Full structural decode of a PNG without a native codec: every chunk CRC, a legal IHDR, PLTE for palette images,
 * consecutive IDATs that inflate to EXACTLY the scanline bytes the header implies (Adam7 aware), valid row filter
 * types, IEND last and nothing after it. A truncated or inconsistent file can never become the new revision.
 */
export function verifyPngComplete(buf: Buffer): { ok: true; w: number; h: number } | { ok: false; code: "BAD_IMAGE" | "TOO_LARGE"; error: string } {
  const bad = (why: string) => ({ ok: false as const, code: "BAD_IMAGE" as const, error: `PNG 不完整或已损坏：${why}` });
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) return bad("签名错误");
  let off = 8;
  let ihdr: Buffer | null = null;
  let sawPlte = false;
  let sawIend = false;
  let idatState: "none" | "open" | "closed" = "none";
  const idat: Buffer[] = [];
  while (off < buf.length) {
    if (off + 12 > buf.length) return bad("块被截断");
    const len = buf.readUInt32BE(off);
    if (len > buf.length - off - 12) return bad("块长度越界");
    const type = buf.toString("latin1", off + 4, off + 8);
    if (!/^[A-Za-z]{4}$/.test(type)) return bad("块类型无效");
    const data = buf.subarray(off + 8, off + 8 + len);
    if (pngCrc(buf, off + 4, off + 8 + len) !== buf.readUInt32BE(off + 8 + len)) return bad(`${type} 校验和错误`);
    if (!ihdr && type !== "IHDR") return bad("IHDR 必须是第一个块");
    if (type === "IHDR") {
      if (ihdr || len !== 13) return bad("IHDR 无效");
      ihdr = Buffer.from(data);
    } else if (type === "PLTE") sawPlte = true;
    else if (type === "IDAT") {
      if (idatState === "closed") return bad("IDAT 不连续");
      idatState = "open";
      idat.push(data);
    } else if (type === "IEND") {
      if (len !== 0) return bad("IEND 无效");
      sawIend = true;
      off += 12;
      break;
    } else if (idatState === "open") idatState = "closed";
    off += 12 + len;
  }
  if (!ihdr || !sawIend) return bad("缺少 IEND");
  if (off !== buf.length) return bad("IEND 之后有多余数据");
  if (!idat.length) return bad("没有像素数据");
  const w = ihdr.readUInt32BE(0);
  const h = ihdr.readUInt32BE(4);
  const bd = ihdr[8]!;
  const ct = ihdr[9]!;
  if (!w || !h || ihdr[10] !== 0 || ihdr[11] !== 0 || ihdr[12]! > 1) return bad("IHDR 参数无效");
  const legal: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
  if (!legal[ct]?.includes(bd)) return bad("颜色类型与位深不匹配");
  if (ct === 3 && !sawPlte) return bad("调色板图像缺少 PLTE");
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct as 0 | 2 | 3 | 4 | 6];
  const bitsPerPixel = channels * bd;
  const rows: number[] = []; // scanline byte length (without filter byte), one per row of every pass
  const passes = ihdr[12] === 1 ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  let expected = 0;
  for (const [xs, ys, dx, dy] of passes) {
    const pw = w > xs! ? Math.ceil((w - xs!) / dx!) : 0;
    const ph = h > ys! ? Math.ceil((h - ys!) / dy!) : 0;
    if (!pw || !ph) continue;
    const rb = Math.ceil((pw * bitsPerPixel) / 8);
    expected += ph * (1 + rb);
    if (expected > PNG_MAX_INFLATED) return { ok: false, code: "TOO_LARGE", error: "图片像素数据过大" };
    for (let y = 0; y < ph; y++) rows.push(rb);
  }
  let pixels: Buffer;
  try {
    pixels = inflateSync(Buffer.concat(idat), { maxOutputLength: expected + 1 });
  } catch {
    return bad("像素数据无法解压或长度不符");
  }
  if (pixels.length !== expected) return bad("像素数据长度与尺寸不符");
  let p = 0;
  for (const rb of rows) {
    if (pixels[p]! > 4) return bad("行过滤类型无效");
    p += 1 + rb;
  }
  return { ok: true, w, h };
}

/** Project content policy for an image revision: applies to every actor (owner included), as for any doc edit. */
function imageRevisionPolicyCard(store: ThreePaceStore, doc: DocItem, actor: VaultActor): Record<string, unknown> | null {
  if (!doc.projectId) return null;
  const project = store.getSnapshotReadOnly().projects.find((p) => p.id === doc.projectId);
  if (!project) return null;
  const snap0 = store.getSnapshotReadOnly();
  const actorUserId = actor.id || snap0.me.id;
  const pp = checkProjectContentPolicy({ project, actorUserId, bot: actor.botId ? snap0.bots.find((b) => b.id === actor.botId) ?? null : null, action: "doc_edit" });
  if (pp.allowed) return null;
  const created = store.mutate("image_revision_policy_card", (snap, helpers) => {
    const bot = resolveSafeBot(snap, actor.botId ?? null);
    const threadId = snap.threads.find((t) => t.id === bot.dmThreadId)?.id ?? snap.threads[0]?.id ?? bot.dmThreadId;
    return createActionCardAndNeedsYou(snap, helpers, {
      threadId,
      bot,
      kind: "permission_confirm",
      surface: "file_share",
      targetName: doc.title,
      actionSummary: pp.reason,
      pendingOp: {
        kind: "project_policy_override",
        docId: doc.id,
        projectId: project.id,
        botId: bot.id,
        callerUserId: actorUserId,
        blockedCode: "PROJECT_CONTENT_POLICY",
        blockedProjectAction: "doc_edit",
        summary: pp.reason,
      },
    });
  });
  return { ok: false, status: "confirmation_required", code: "PROJECT_CONTENT_POLICY", reason: pp.reason, error: pp.reason, actionCard: created.card, needsYou: created.needsYou };
}

/** Project-policy denial (doc_edit) of `actor` on `doc` against a snapshot, or null. Same rule for every actor. */
function designPolicyDenied(snap: AppBootstrapSnapshot, doc: DocItem, actor: VaultActor): string | null {
  const project = doc.projectId ? snap.projects.find((p) => p.id === doc.projectId) : undefined;
  if (!project) return null;
  const bot = actor.botId ? snap.bots.find((b) => b.id === actor.botId) ?? null : null;
  const pp = checkProjectContentPolicy({ project, actorUserId: actor.id || snap.me.id, bot, action: "doc_edit" });
  return pp.allowed ? null : pp.reason;
}

class PendingDesignRouteRefusal extends Error {
  constructor(
    readonly kind: "ACCESS" | "POLICY" | "DIFF_STALE" | "DEPENDENCY_MISSING",
    message: string,
    readonly ids: string[] = [],
  ) {
    super(message);
  }
}

/**
 * ONE server path for every decision on a pending design proposal — per hunk, an explicit batch scope (artboard +
 * the hunks it depends on) or the whole review:
 *   1. identity from the request context only (unpaired → 401);
 *   2. resource write ACL of the target doc (reject included: it changes the review) → ActionCard on denial;
 *   3. the project content policy (doc_edit, every actor; accept AND reject) → ActionCard on denial;
 *   4. inside ONE store transaction: ACL + policy re-checked on the draft, the scope applied onto the current body
 *      (stale / completeness refusal → 409 DIFF_STALE), every attachment the batch depends on (new assets and existing
 *      asset records the accepted entities reference) must exist and be readable by the actor (else 409
 *      DEPENDENCY_MISSING). Any refusal writes nothing: body, version, review state.
 */
function decidePendingDesignRoute(
  store: ThreePaceStore,
  guard: GuardContext,
  reviewId: string,
  scope: readonly string[] | "all",
  decision: "accept" | "reject",
): { status: number; payload: Record<string, unknown>; doc?: DocItem } {
  const trusted = requireTrustedActor(guard);
  if (!trusted.ok) return { status: trusted.status, payload: trusted.payload as Record<string, unknown> };
  const actor = trusted.actor;
  const snap0 = store.getSnapshotReadOnly();
  const review0 = snap0.reviewDiffs.find((r) => r.id === reviewId);
  if (!review0?.pendingApply) {
    const message = `Review not found: ${reviewId}`;
    return { status: 404, payload: { ok: false, code: "REVIEW_NOT_FOUND", message, error: message } };
  }
  const doc0 = review0.docId ? (snap0.docs.find((d) => d.id === review0.docId) as DocItem | undefined) : undefined;
  if (!doc0) return { status: 409, payload: { ok: false, code: "DIFF_STALE", message: "目标设计稿已不存在", error: "目标设计稿已不存在" } };
  if (scope !== "all") {
    const known = new Set((review0.hunks ?? []).map((h) => h.id));
    const unknown = scope.find((id) => !known.has(id));
    if (!scope.length || unknown) {
      const message = unknown ? `hunk 不属于该审阅：${unknown}` : "hunkIds 必须是非空数组";
      return { status: 400, payload: { ok: false, code: "BAD_REQUEST", message, error: message } };
    }
  }
  const access = evaluateDocAccess(snap0, doc0, actor, "write");
  if (!access.allowed) return { status: 200, payload: { ...requestDocApproval(store, doc0, actor, "write", access.reason) } };
  // the project content policy governs every decision on the proposal (a reject also settles the review)
  const card = imageRevisionPolicyCard(store, doc0, actor);
  if (card) return { status: 200, payload: card };
  try {
    const out = store.mutate(decision === "accept" ? "review_hunks_accept" : "review_hunks_reject", (draft, helpers) => {
      const r = draft.reviewDiffs.find((x) => x.id === reviewId);
      const d = r?.docId ? draft.docs.find((x) => x.id === r.docId) : undefined;
      if (!r?.pendingApply || !d) throw new PendingDesignRouteRefusal("DIFF_STALE", "审阅或目标设计稿已变化，请刷新后重试");
      const recheck = evaluateDocAccess(draft, d, actor, "write");
      if (!recheck.allowed) throw new PendingDesignRouteRefusal("ACCESS", recheck.reason);
      const policy = designPolicyDenied(draft, d, actor);
      if (policy) throw new PendingDesignRouteRefusal("POLICY", policy);
      if (scope !== "all") {
        // an explicit batch is settled exactly as requested or not at all: a hunk decided meanwhile (by another
        // request, another device) makes the whole batch stale instead of silently shrinking it
        const settled = scope.filter((id) => (r.hunks ?? []).find((h) => h.id === id)?.status !== "pending");
        if (settled.length) throw new PendingDesignRouteRefusal("DIFF_STALE", "批次中有修改已被处理，整批未写入，请刷新后重新选择", settled);
      }
      const ids = scope === "all" ? (r.hunks ?? []).filter((h) => h.status === "pending").map((h) => h.id) : [...scope];
      const beforeAssets = designAttachmentIds(d.content ?? "");
      const decided = decidePendingDesignHunks(draft, helpers, r, ids, decision);
      if (!decided.ok) throw new PendingDesignRouteRefusal("DIFF_STALE", decided.reason, decided.ids);
      if (decision === "accept") {
        // every attachment this batch depends on: newly referenced ones AND existing asset records the accepted
        // entities point at (a new image layer reusing an asset whose file is gone must not land)
        const reads = attachmentReadPolicy(draft, { actor, doc: d, dataDir: store.dataDir });
        const needed = batchAttachmentIds(decided.doc.content ?? "", (r.hunks ?? []).filter((h) => ids.includes(h.id)));
        for (const att of designAttachmentIds(decided.doc.content ?? "")) if (!beforeAssets.has(att)) needed.add(att);
        for (const att of needed) {
          const hit = resolveAttachmentById(store.dataDir, att);
          if (!hit || !readableRegularFile(hit.fullPath) || !reads(att, hit.storedName.slice(att.length + 1))) {
            throw new PendingDesignRouteRefusal("DEPENDENCY_MISSING", `依赖的图片附件 ${att} 已不存在或不可读，整批未写入。请移除引用它的改动后再接受。`, [att]);
          }
        }
      }
      return { review: structuredClone(decided.review) as ReviewDiffItem, doc: structuredClone(decided.doc) as DocItem };
    });
    return { status: 200, payload: { ok: true, review: out.review, doc: out.doc }, doc: out.doc };
  } catch (err) {
    if (!(err instanceof PendingDesignRouteRefusal)) throw err;
    if (err.kind === "ACCESS") return { status: 200, payload: { ...requestDocApproval(store, doc0, actor, "write", err.message) } };
    if (err.kind === "POLICY") {
      return { status: 200, payload: imageRevisionPolicyCard(store, doc0, actor) ?? { ok: false, code: "PROJECT_CONTENT_POLICY", message: err.message, error: err.message } };
    }
    const headVersionId = store.vault?.getHead(doc0.id)?.versionId ?? null;
    return { status: 409, payload: { ok: false, code: err.kind, message: err.message, error: err.message, ids: err.ids, headVersionId } };
  }
}

/**
 * A batch dependency is usable only if it opens (without following a link) as a REGULAR file and its first byte can
 * actually be read: a same-named directory, a symlink or an unreadable file is as good as missing.
 */
function readableRegularFile(file: string): boolean {
  // non-blocking open (a FIFO must not hang the transaction), O_NOFOLLOW, fstat-verified regular file
  const opened = openRegularFileSync(file);
  if (!opened) return false;
  try {
    if (opened.stat.size === 0) return false;
    return fs.readSync(opened.fd, Buffer.alloc(1), 0, 1, 0) === 1;
  } catch {
    return false;
  } finally {
    fs.closeSync(opened.fd);
  }
}

/** Most hunk ids one batch decision may carry; a larger batch is refused (400), never truncated. */
export const DESIGN_BATCH_LIMIT = 5000;

/** Node fields that point at another node whose pixels the referencing node needs (mosaic target, clip mask). */
const NODE_DEPENDENCY_KEYS = ["targetId", "maskId"] as const;

/**
 * Attachment ids the given hunks depend on in the resulting scene: assets the hunks write, assets referenced by the
 * nodes they write (`assetId`), and — transitively — the assets of every node those nodes depend on through
 * `NODE_DEPENDENCY_KEYS` (a mosaic over an existing image needs that image's attachment), all resolved through the
 * RESULT scene.
 */
function batchAttachmentIds(resultText: string, hunks: readonly { after: string }[]): Set<string> {
  const out = new Set<string>();
  if (!isDesignContent(resultText)) return out;
  const { assets, nodes } = parseScene(resultText).scene;
  const addAsset = (assetId: unknown) => {
    const att = typeof assetId === "string" ? assets.get(assetId)?.attachmentId : undefined;
    if (att) out.add(att);
  };
  const queue: string[] = [];
  for (const h of hunks) {
    for (const line of h.after.split("\n")) {
      let e: Record<string, unknown>;
      try {
        e = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (!e || typeof e !== "object") continue;
      if (e.t === "asset") addAsset(e.id);
      else if (e.t === "node" && typeof e.id === "string") queue.push(e.id);
    }
  }
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const n = nodes.get(id) as unknown as Record<string, unknown> | undefined;
    if (!n) continue;
    addAsset(n.assetId);
    for (const key of NODE_DEPENDENCY_KEYS) if (typeof n[key] === "string") queue.push(n[key] as string);
  }
  return out;
}

/** Attachment ids referenced by the bitmap assets of a design scene body (empty for non-scene bodies). */
function designAttachmentIds(text: string): Set<string> {
  if (!isDesignContent(text)) return new Set();
  return new Set([...parseScene(text).scene.assets.values()].map((a) => a.attachmentId));
}

/**
 * Write-first (already applied) review of a design / image edit-layer doc: before any accept / revert / per-hunk
 * decision, the same gate as a pending proposal — trusted identity (401), write ACL and the project content policy
 * (approval cards). Null when the review is not a design review or the caller may decide it.
 */
function designReviewGate(store: ThreePaceStore, guard: GuardContext, reviewId: string): { status: number; payload: Record<string, unknown> } | null {
  const snap = store.getSnapshotReadOnly();
  const r = snap.reviewDiffs.find((x) => x.id === reviewId);
  const doc = r?.docId ? snap.docs.find((d) => d.id === r.docId) : undefined;
  if (!r || r.pendingApply || !doc || !isDesignTarget(doc)) return null;
  const trusted = requireTrustedActor(guard);
  if (!trusted.ok) return { status: trusted.status, payload: trusted.payload as Record<string, unknown> };
  const access = evaluateDocAccess(snap, doc, trusted.actor, "write");
  if (!access.allowed) return { status: 200, payload: { ...requestDocApproval(store, doc, trusted.actor, "write", access.reason) } };
  const card = imageRevisionPolicyCard(store, doc, trusted.actor);
  return card ? { status: 200, payload: card } : null;
}

/**
 * Per-hunk REJECT on a design (or image edit-layer) review: the body the revert would save must still be a complete
 * scene (no orphaned parent / mask / mosaic target / bitmap asset). Otherwise the decision is refused atomically
 * (409, nothing written, the hunk stays pending). Runs only for a trusted caller who may write the doc; everything
 * else falls through to the vault route's own checks (approval cards).
 */
function designRejectGuard(store: ThreePaceStore, guard: GuardContext, reviewId: string, hunkId: string): Record<string, unknown> | null {
  const snap = store.getSnapshotReadOnly();
  const r = snap.reviewDiffs.find((x) => x.id === reviewId);
  // pending proposals: rejecting never writes the official body, so there is nothing to orphan
  if (!r?.docId || !r.hunks?.length || r.pendingApply || !isDesignContent(r.afterText)) return null;
  const doc = snap.docs.find((d) => d.id === r.docId);
  if (!doc || !isDesignTarget(doc)) return null;
  const h = r.hunks.find((x) => x.id === hunkId);
  if (!h || h.status !== "pending" || !r.hunks.every((x) => x.anchor.kind === "text")) return null;
  const trusted = requireTrustedActor(guard);
  if (!trusted.ok || !evaluateDocAccess(snap, doc, trusted.actor, "write").allowed) return null;
  const rejected = r.hunks.filter((x) => x.status === "rejected").map((x) => x.id);
  const verdict = checkDesignIntegrity(applyHunkDecisions(r.afterText, r.hunks, [...rejected, hunkId]));
  if (verdict.ok) return null;
  const message = `单独撤回这一处会留下失效引用（${verdict.reason}）。请先撤回依赖它的改动，或整体撤回。`;
  return { ok: false, code: "DIFF_STALE", reason: verdict.code, message, error: message, ids: verdict.ids, headVersionId: store.vault?.getHead(doc.id)?.versionId ?? null };
}

/* ------------------------------------------------------------------ */
/* Track 6 · slide editor routes                                        */
/* ------------------------------------------------------------------ */

function slideFail(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return { status, payload: { ok: false, code, message, error: message, ...extra } };
}

/**
 * Generic PATCH of a slide deck, on the RAW request body: trusted identity (401), write ACL + project content policy
 * (approval cards, never a silent 403), only whitelisted fields (never kind / owner / grants / visibility / derived
 * slides / other tracks' transport fields), never the official deck from a bot (AI edits are slide_apply_ops
 * proposals), and content only as a strictly valid canonical deck (lexical scan before JSON.parse; anything the
 * loader would drop or rewrite → 400 SLIDE_CONTENT_INVALID). Any refusal writes nothing.
 */
function slidePatchGate(
  store: ThreePaceStore,
  req: IncomingMessage,
  url: URL,
  remote: Parameters<typeof resolveRequestActor>[3],
  doc: DocItem,
  body: Record<string, unknown>,
): { status: number; payload: unknown } | null {
  const snap = store.getSnapshotReadOnly();
  const actor = resolveRequestActor(snap, req, url, remote);
  if (actor.untrusted) return slideFail(401, "PAIRING_REQUIRED", "需要手机配对令牌才能修改幻灯片");
  const access = evaluateDocAccess(snap, doc, actor, "write");
  if (!access.allowed) return { status: 200, payload: { ...requestDocApproval(store, doc, actor, "write", access.reason) } };
  const card = imageRevisionPolicyCard(store, doc, actor);
  if (card) return { status: 200, payload: card };
  const forbidden = Object.keys(body).filter((k) => !SLIDE_PATCH_FIELDS.has(k) && !SLIDE_PATCH_IDENTITY_FIELDS.has(k));
  if (forbidden.length) {
    return slideFail(400, forbidden.includes("kind") ? "SLIDE_KIND_IMMUTABLE" : "SLIDE_PATCH_FIELD_FORBIDDEN", `幻灯片不允许通过通用接口修改这些字段：${forbidden.join(", ")}`, { fields: forbidden });
  }
  if ("title" in body && (typeof body.title !== "string" || !body.title.trim())) return slideFail(400, "BAD_REQUEST", "title 必须是非空字符串");
  if ("pinned" in body && typeof body.pinned !== "boolean") return slideFail(400, "BAD_REQUEST", "pinned 必须是布尔值");
  if ("content" in body) {
    if (actor.botId) return slideFail(400, "SLIDE_PROPOSAL_REQUIRED", "Bot 不能直接改写幻灯片正文，请用 slide_apply_ops 提交待审提案");
    const check = checkSlideContentSubmission(body.content);
    if (!check.ok) return slideFail(400, "SLIDE_CONTENT_INVALID", `幻灯片内容无效：${check.reason}`, { integrity: check.code });
  }
  return null;
}

/**
 * Bitmaps a deck export needs, read for `actor`: every image asset's attachment must resolve inside attachments/,
 * open as a regular file without following a link, and pass the caller's attachment read policy. All or nothing.
 */
function slideImagesForExport(
  store: ThreePaceStore,
  actor: VaultActor,
  doc: DocItem,
  deck: SlideDeck,
): { ok: true; bytes: Map<string, Buffer> } | { ok: false; message: string; ids: string[] } {
  const reads = attachmentReadPolicy(store.getSnapshotReadOnly(), { actor, doc, dataDir: store.dataDir });
  const bytes = new Map<string, Buffer>();
  const missing: string[] = [];
  const attRoot = (() => {
    try {
      return fs.realpathSync(path.join(store.dataDir, "attachments"));
    } catch {
      return null;
    }
  })();
  for (const a of slideExportAssets(deck) as DesignAsset[]) {
    const hit = resolveAttachmentById(store.dataDir, a.attachmentId);
    let ok = false;
    if (hit && attRoot && reads(a.attachmentId, hit.storedName.slice(a.attachmentId.length + 1))) {
      let real: string | null = null;
      try {
        // the stored file itself must not be a symlink, and its real location must stay inside attachments/
        // (compare real paths on both sides: tmp / data roots may themselves sit behind a symlink, e.g. /var → /private/var)
        real = fs.lstatSync(hit.fullPath).isSymbolicLink() ? null : fs.realpathSync(hit.fullPath);
      } catch {
        real = null;
      }
      if (real && real.startsWith(attRoot + path.sep)) {
        const opened = openRegularFileSync(hit.fullPath);
        if (opened) {
          try {
            if (opened.stat.size > 0 && opened.stat.size <= 32 * 1024 * 1024) {
              const buf = Buffer.alloc(opened.stat.size);
              let off = 0;
              while (off < buf.length) {
                const n = fs.readSync(opened.fd, buf, off, buf.length - off, off);
                if (n <= 0) break;
                off += n;
              }
              if (off === buf.length) {
                bytes.set(a.id, buf);
                ok = true;
              }
            }
          } finally {
            fs.closeSync(opened.fd);
          }
        }
      }
    }
    if (!ok) missing.push(a.attachmentId);
  }
  if (missing.length) return { ok: false, message: `幻灯片引用的图片附件不存在或不可读：${missing.slice(0, 8).join(", ")}，未导出`, ids: missing };
  return { ok: true, bytes };
}

class PendingSlideRouteRefusal extends Error {
  constructor(
    readonly kind: "ACCESS" | "POLICY" | "DIFF_STALE" | "DEPENDENCY_MISSING" | "VERSION_NOT_FOUND",
    message: string,
    readonly ids: string[] = [],
  ) {
    super(message);
  }
}

/**
 * ONE server path for every decision on a pending slide proposal — per hunk, per slide (its hunk ids), an explicit
 * batch or the whole review:
 *   1. identity from the request context only (unpaired → 401); review must exist (404); scope ids must belong to it;
 *   2. write ACL + project content policy → approval cards on denial (re-checked inside the transaction);
 *   3. idempotent retries: hunks already settled the SAME way are skipped (all of them → 200, nothing written);
 *      a hunk settled the OTHER way makes the request stale (409 DIFF_STALE with the real headVersionId);
 *   4. the proposal's base version must still exist in the vault (409 VERSION_NOT_FOUND);
 *   5. accept: the scope applies onto the current deck entity by entity (stale / incomplete → 409 DIFF_STALE) and every
 *      bitmap attachment the batch depends on must exist and be readable by the actor (409 DEPENDENCY_MISSING).
 * Any refusal writes nothing: deck, version, review state.
 */
function decidePendingSlideRoute(
  store: ThreePaceStore,
  guard: GuardContext,
  reviewId: string,
  scope: readonly string[] | "all",
  decision: "accept" | "reject",
): { status: number; payload: Record<string, unknown>; doc?: DocItem; changed?: boolean } {
  const trusted = requireTrustedActor(guard);
  if (!trusted.ok) return { status: trusted.status, payload: trusted.payload as Record<string, unknown> };
  const actor = trusted.actor;
  const snap0 = store.getSnapshotReadOnly();
  const review0 = snap0.reviewDiffs.find((r) => r.id === reviewId);
  if (!review0?.pendingApply) {
    const message = `Review not found: ${reviewId}`;
    return { status: 404, payload: { ok: false, code: "REVIEW_NOT_FOUND", message, error: message } };
  }
  const doc0 = review0.docId ? (snap0.docs.find((d) => d.id === review0.docId) as DocItem | undefined) : undefined;
  const head = () => (doc0 ? store.vault?.getHead(doc0.id)?.versionId ?? null : null);
  if (!doc0 || doc0.kind !== "slide") return { status: 409, payload: { ok: false, code: "DIFF_STALE", message: "目标幻灯片已不存在", error: "目标幻灯片已不存在", headVersionId: head() } };
  if (scope !== "all") {
    if (scope.length > SLIDE_BATCH_LIMIT) {
      const message = `一次最多裁决 ${SLIDE_BATCH_LIMIT} 处修改（收到 ${scope.length} 处），整批未写入`;
      return { status: 400, payload: { ok: false, code: "BATCH_TOO_LARGE", message, error: message, limit: SLIDE_BATCH_LIMIT } };
    }
    const known = new Set((review0.hunks ?? []).map((h) => h.id));
    const unknown = scope.find((id) => !known.has(id));
    if (!scope.length || unknown) {
      const message = unknown ? `hunk 不属于该审阅：${unknown}` : "hunkIds 必须是非空数组";
      return { status: 400, payload: { ok: false, code: "BAD_REQUEST", message, error: message } };
    }
  }
  const access = evaluateDocAccess(snap0, doc0, actor, "write");
  if (!access.allowed) return { status: 200, payload: { ...requestDocApproval(store, doc0, actor, "write", access.reason) } };
  const card = imageRevisionPolicyCard(store, doc0, actor);
  if (card) return { status: 200, payload: card };
  const settledAs = decision === "accept" ? "accepted" : "rejected";
  const opposite = decision === "accept" ? "rejected" : "accepted";
  try {
    const out = store.mutate(decision === "accept" ? "review_hunks_accept" : "review_hunks_reject", (draft, helpers) => {
      const r = draft.reviewDiffs.find((x) => x.id === reviewId);
      const d = r?.docId ? draft.docs.find((x) => x.id === r.docId) : undefined;
      if (!r?.pendingApply || !d || d.kind !== "slide") throw new PendingSlideRouteRefusal("DIFF_STALE", "审阅或目标幻灯片已变化，请刷新后重试");
      const recheck = evaluateDocAccess(draft, d, actor, "write");
      if (!recheck.allowed) throw new PendingSlideRouteRefusal("ACCESS", recheck.reason);
      const policy = designPolicyDenied(draft, d, actor);
      if (policy) throw new PendingSlideRouteRefusal("POLICY", policy);
      const all = r.hunks ?? [];
      const requested = scope === "all" ? all : all.filter((h) => scope.includes(h.id));
      const crossed = requested.filter((h) => h.status === opposite).map((h) => h.id);
      if (crossed.length) throw new PendingSlideRouteRefusal("DIFF_STALE", `其中 ${crossed.length} 处修改已被${decision === "accept" ? "拒绝" : "接受"}，整批未写入，请刷新后重新选择`, crossed);
      const ids = requested.filter((h) => h.status === "pending").map((h) => h.id);
      if (!ids.length) return { review: structuredClone(r) as ReviewDiffItem, doc: structuredClone(d) as DocItem, changed: false, idempotent: true };
      // a proposal is only ever applied on top of a base version the vault can prove: a missing / empty / unknown
      // base (or no version store at all) is refused, never treated as "no baseline check"
      if (decision === "accept") {
        const base = typeof r.baseVersionId === "string" ? r.baseVersionId.trim() : "";
        if (!base || !store.vault || !store.vault.getVersionMeta(d.id, base)) {
          throw new PendingSlideRouteRefusal("VERSION_NOT_FOUND", base ? `提案基线版本 ${base} 不存在，无法安全应用，未写入` : "提案缺少可信的基线版本，无法安全应用，未写入。请让 AI 基于最新版本重新提议。");
        }
      }
      const decided = decidePendingSlideHunks(draft, helpers, r, ids, decision, actor.isLocal ? draft.me.id : actor.id || draft.me.id);
      if (!decided.ok) throw new PendingSlideRouteRefusal(decided.code, decided.reason, decided.ids);
      if (decision === "accept") {
        const reads = attachmentReadPolicy(draft, { actor, doc: d, dataDir: store.dataDir });
        const needed = slideBatchAttachmentIds(decided.doc.content ?? "", all.filter((h) => ids.includes(h.id)));
        for (const att of needed) {
          const hit = resolveAttachmentById(store.dataDir, att);
          if (!hit || !readableRegularFile(hit.fullPath) || !reads(att, hit.storedName.slice(att.length + 1))) {
            throw new PendingSlideRouteRefusal("DEPENDENCY_MISSING", `依赖的图片附件 ${att} 已不存在或不可读，整批未写入。请移除引用它的改动后再接受。`, [att]);
          }
        }
      }
      return { review: structuredClone(decided.review) as ReviewDiffItem, doc: structuredClone(decided.doc) as DocItem, changed: decided.changed, idempotent: false };
    });
    return { status: 200, payload: { ok: true, review: out.review, doc: out.doc, ...(out.idempotent ? { idempotent: true } : {}) }, doc: out.doc, changed: out.changed };
  } catch (err) {
    if (!(err instanceof PendingSlideRouteRefusal)) throw err;
    if (err.kind === "ACCESS") return { status: 200, payload: { ...requestDocApproval(store, doc0, actor, "write", err.message) } };
    if (err.kind === "POLICY") {
      return { status: 200, payload: imageRevisionPolicyCard(store, doc0, actor) ?? { ok: false, code: "PROJECT_CONTENT_POLICY", message: err.message, error: err.message } };
    }
    return { status: 409, payload: { ok: false, code: err.kind, message: err.message, error: err.message, ids: err.ids, headVersionId: head() } };
  }
}

/* ------------------------------------------------------------------ */
/* Track 8 · media editor routes                                       */
/* ------------------------------------------------------------------ */

interface MediaRouteContext {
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
function mediaReadScope(store: ThreePaceStore, req: IncomingMessage, url: URL, remote: Parameters<typeof resolveRequestActor>[3]): ((doc: DocItem) => boolean) | null {
  const snap = store.getSnapshotReadOnly();
  const actor = resolveRequestActor(snap, req, url, remote);
  if (actor.origin === "loopback" && !actor.botId && !actor.untrusted) return null;
  return (doc) => doc.kind !== "media" || evaluateDocAccess(snap, doc, actor, "read").allowed;
}

/** Empties unreadable media bodies and drops their AI reviews (texts quote the project). */
function redactMediaForCaller<T extends { docs?: DocItem[]; reviewDiffs?: ReviewDiffItem[] }>(payload: T, readable: ((doc: DocItem) => boolean) | null, aclDocs?: readonly DocItem[]): T {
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
function mediaDocGate(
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
function mediaManageGate(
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
function mediaDeleteGate(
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
function mediaPatchGate(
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
const MEDIA_PAIRING_MESSAGE = "需要手机配对令牌才能访问媒体工程";

function mediaFail(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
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
async function handleMediaEditorRoute(ctx: MediaRouteContext): Promise<{ status: number; payload: unknown } | null> {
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

