import type { IncomingMessage, ServerResponse } from "node:http";
import type { DocItem, ReviewDiffItem } from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { getPublicCloudSyncConfig } from "../p2p/cloud-sync.ts";
import { loadAssistantHeartbeatConfig } from "../runtime/assistant-heartbeat.ts";
import { getI18nState } from "../runtime/i18n-packs.ts";
import { listImPlugins } from "../runtime/im-plugins.ts";
import type { RemoteAccessConfig } from "../runtime/remote-access.ts";
import { listEventTriggers, listScriptRoutines } from "../runtime/script-routines.ts";
import { listWorkflowNetRuns, listWorkflowNets } from "../runtime/workflow-net.ts";
import { resolveRequestActor } from "../vault/doc-access.ts";
import { appendVaryHeader, gzipAsync, resAcceptsGzipMap, sendJsonAsync, withDocRev } from "./http.ts";
import { mediaReadScope, redactMediaForCaller } from "./media.ts";
import {
  redactBoardsInPayload,
  redactDesignsInPayload,
  unreadableBoardIds,
  unreadableDesignIds,
} from "./redaction.ts";
import {
  slimBotForBootstrap,
  slimInboxItemBody,
  slimMiniAppForBootstrap,
  slimSkillForBootstrap,
  toSlimDoc,
} from "./snapshot-slim.ts";

export interface SlimBootstrapCacheEntry {
  revision: number;
  expiresAt: number;
  jsonBuf: Buffer;
  gzipBuf: Buffer;
}

export interface SlimBootstrapCacheState {
  storeRevision: number;
  entry: SlimBootstrapCacheEntry | null;
  inflight: Promise<SlimBootstrapCacheEntry> | null;
}

const SLIM_BOOTSTRAP_CACHE_TTL_MS = 1000;

export function createSlimBootstrapCache(store: ThreePaceStore): SlimBootstrapCacheState {
  const state: SlimBootstrapCacheState = {
    storeRevision: 0,
    entry: null,
    inflight: null,
  };
  store.subscribe(() => {
    state.storeRevision += 1;
    state.entry = null;
  });
  return state;
}

export interface SnapshotRouteCtx {
  store: ThreePaceStore;
  remoteAccessCfg: RemoteAccessConfig;
  slimCache: SlimBootstrapCacheState;
}

export async function handleSnapshotRoute(
  ctx: SnapshotRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
): Promise<boolean> {
  if (method !== "GET" || (pathname !== "/api/bootstrap" && pathname !== "/api/snapshot")) {
    return false;
  }

  const { store, remoteAccessCfg, slimCache } = ctx;
  const isSlim = url.searchParams.get("slim") === "1" || url.searchParams.get("slim") === "true";

  if (isSlim) {
    const nowMs = Date.now();
    let entry: SlimBootstrapCacheEntry;
    if (
      slimCache.entry &&
      slimCache.entry.revision === slimCache.storeRevision &&
      nowMs < slimCache.entry.expiresAt
    ) {
      entry = slimCache.entry;
    } else {
      if (!slimCache.inflight) {
        const revAtStart = slimCache.storeRevision;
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
          const slimSkills = (rawSnap.skills ?? []).map(slimSkillForBootstrap);
          const slimBots = (rawSnap.bots ?? []).map(slimBotForBootstrap);
          const slimTaskLines = [...(rawSnap.taskLines ?? [])]
            .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
            .slice(0, 20);
          const slimMiniApps = (rawSnap.miniApps ?? []).map(slimMiniAppForBootstrap);
          const slimProjects = (rawSnap.projects ?? []).map((proj) => ({
            ...proj,
            sharedMarkdown: "",
          }));
          const slimDocs = (rawSnap.docs ?? []).map(toSlimDoc);
          const slimInbox = (rawSnap.inbox ?? []).map(slimInboxItemBody);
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
          if (slimCache.storeRevision === revAtStart) {
            slimCache.entry = built;
          }
          return built;
        })();
        slimCache.inflight = buildPromise;
        try {
          entry = await buildPromise;
        } finally {
          if (slimCache.inflight === buildPromise) {
            slimCache.inflight = null;
          }
        }
      } else {
        entry = await slimCache.inflight;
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
      return true;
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
      return true;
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
    return true;
  }

  const i18nState = getI18nState(store.dataDir);
  // Track 5 · revision first (lower bound), then the snapshot filtered by the board (Track 4) and design read ACLs
  const bootRev = store.vault?.getDocSeq();
  const bootActor = resolveRequestActor(store.getSnapshotReadOnly(), req, url, remoteAccessCfg);
  const unfiltered = redactBoardsInPayload(store.getSnapshot(), unreadableBoardIds(store.getSnapshotReadOnly(), bootActor));
  const filteredSnap = redactDesignsInPayload(unfiltered, unreadableDesignIds(store.getSnapshotReadOnly(), bootActor));
  // Track 8 · media bodies / reviews redacted for callers that may not read them
  const rawSnap = redactMediaForCaller(
    { ...filteredSnap, docs: (filteredSnap.docs ?? []).map((d) => withDocRev(d, bootRev)) },
    mediaReadScope(store, req, url, remoteAccessCfg),
  );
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
  const slimInbox = (rawSnap.inbox ?? []).map(slimInboxItemBody);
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
  return true;
}
