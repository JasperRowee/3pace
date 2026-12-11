import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SERVER_PORT } from "@3pace/shared";
import { resolveThreadExecutionWorkspace, stopAllAiRuns } from "./ai/runner.ts";
import { recoverInterruptedRunsOnStartup } from "./chat-engine.ts";
import { killAllChromeRenders } from "./runtime/chrome-bounded-exec.ts";
import { pruneOrphanGroupBotIds } from "./crud-handlers.ts";
import { ThreePaceStore, resolveDataDir } from "./db.ts";
import { startCloudSyncLoop, stopCloudSyncLoop } from "./p2p/cloud-sync.ts";
import { IrohP2pEngine } from "./p2p/iroh.ts";
import { createRequestHandler } from "./routes.ts";
import { buildRealWorkflowAgentExecutorForStore } from "./routes-ext.ts";
import { AssistantHeartbeatScheduler } from "./runtime/assistant-heartbeat.ts";
import { ensureBundledToolingBackground } from "./runtime/im-plugins.ts";
import { stopLiveBrowser } from "./runtime/live-browser.ts";
import { resumeInterruptedLoopsOnStartup, stopAllLoopTimers } from "./runtime/loop-engine.ts";
import { stopAllProcesses } from "./runtime/process-runner.ts";
import { closeAllTerminalSessions } from "./runtime/pty-sessions.ts";
import { RemoteAccessManager } from "./runtime/remote-access.ts";
import { RoutineScheduler } from "./runtime/scheduler.ts";
import { setUpdaterEventBroadcaster } from "./runtime/updater.ts";
import { hydrateWakeupWatchers, stopAllWakeupWatchers } from "./runtime/wakeups.ts";
import {
  resumeInterruptedWorkflowNetRuns,
  stopWorkflowNetResumeTimers,
} from "./runtime/workflow-net.ts";

export { ThreePaceStore, resolveDataDir } from "./db.ts";
export { pruneOrphanGroupBotIds } from "./crud-handlers.ts";
export {
  checkBotCallPermission,
  checkFileAccess,
  checkProjectContentPolicy,
  getUserProjectIds,
  resolveActionCardApproverLabel,
  resolveGroupApprovalPolicy,
} from "./permissions.ts";
export { TOOL_DESCRIPTORS, invokeRegisteredTool } from "./tool-registry.ts";
export { buildSelectiveRedactedExport, redactSecretsInText } from "./fs-ops.ts";

export interface ServerOptions {
  port?: number;
  host?: string;
  dataDir?: string;
}

export interface RunningThreePaceServer {
  server: http.Server;
  store: ThreePaceStore;
  p2p: IrohP2pEngine;
  scheduler: RoutineScheduler;
  heartbeatScheduler: AssistantHeartbeatScheduler;
  remoteAccess: RemoteAccessManager;
  host: string;
  port: number;
  baseUrl: string;
  close: () => Promise<void>;
}

export async function startThreePaceServer(options: ServerOptions = {}): Promise<RunningThreePaceServer> {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? Number(process.env.PORT || SERVER_PORT);
  const dataDir = resolveDataDir(options.dataDir);
  const store = new ThreePaceStore(dataDir);
  pruneOrphanGroupBotIds(store);
  const p2p = new IrohP2pEngine(store);
  const scheduler = new RoutineScheduler(store);
  const heartbeatScheduler = new AssistantHeartbeatScheduler(store, dataDir);

  const desktopDistDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../desktop/dist");
  const MIME: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".wasm": "application/wasm",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".json": "application/json; charset=utf-8",
    ".woff2": "font/woff2",
  };

  let activePort = requestedPort;
  const remoteAccess = new RemoteAccessManager(dataDir, () => activePort, { autoStart: false });
  const handler = createRequestHandler(store, () => activePort, p2p, remoteAccess);
  const server = http.createServer((req, res) => {
    const remoteIp = req.socket.remoteAddress ?? "";
    const isLoopback = remoteIp === "127.0.0.1" || remoteIp === "::1" || remoteIp === "::ffff:127.0.0.1";
    if (!isLoopback) {
      try {
        const raw = fs.readFileSync(path.join(dataDir, "settings.json"), "utf8");
        const parsed = JSON.parse(raw) as { p2p?: { remoteAccess?: boolean } };
        if (parsed.p2p?.remoteAccess === false) {
          res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: false, error: "已在设置中关闭局域网设备访问" }));
          return;
        }
      } catch {
        // default remoteAccess is true
      }
    }
    const urlPath = (req.url ?? "/").split("?")[0] || "/";
    if ((req.method === "GET" || req.method === "HEAD") && !urlPath.startsWith("/api/") && fs.existsSync(desktopDistDir)) {
      const candidate = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
      const resolved = path.resolve(desktopDistDir, candidate);
      const target = resolved.startsWith(desktopDistDir) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()
        ? resolved
        : path.join(desktopDistDir, "index.html");
      if (fs.existsSync(target)) {
        const ext = path.extname(target).toLowerCase();
        res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream" });
        if (req.method === "HEAD") {
          res.end();
        } else {
          fs.createReadStream(target).pipe(res);
        }
        return;
      }
    }
    void handler(req, res);
  });

  server.on("upgrade", (req, socket, head) => {
    if (!handler.handleUpgrade(req, socket, head)) {
      socket.destroy();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => {
      server.off("error", reject);
      const addr = server.address() as AddressInfo | null;
      if (addr && typeof addr === "object") {
        activePort = addr.port;
      }
      process.env.THREEPACE_SERVER_URL = `http://${host}:${activePort}`;
      resolve();
    });
  });

  scheduler.start();
  heartbeatScheduler.start();
  setUpdaterEventBroadcaster((evt) => store.broadcast(evt));
  remoteAccess.syncRuntimeState();
  recoverInterruptedRunsOnStartup(store);
  resumeInterruptedLoopsOnStartup(store);
  resumeInterruptedWorkflowNetRuns(store, {
    delayMs: process.env.VITEST ? 50 : 400,
    resolveCwd: (threadId) => resolveThreadExecutionWorkspace(store.getSnapshot(), threadId).cwd,
    resolveExecutor: (dryRun) => buildRealWorkflowAgentExecutorForStore(store, dryRun),
  });
  hydrateWakeupWatchers(store);
  startCloudSyncLoop(store);
  void p2p.start();
  if (!process.env.VITEST && process.env.NODE_ENV !== "test") {
    ensureBundledToolingBackground(store.dataDir);
  }

  return {
    server,
    store,
    p2p,
    scheduler,
    heartbeatScheduler,
    remoteAccess,
    host,
    port: activePort,
    baseUrl: `http://${host}:${activePort}`,
    close: async () => {
      handler.closeWs();
      setUpdaterEventBroadcaster(null);
      scheduler.stop();
      heartbeatScheduler.stop();
      remoteAccess.stop();
      // in-flight headless Chrome renders end now (they would otherwise keep export requests — and close — open)
      killAllChromeRenders();
      stopAllAiRuns();
      stopAllLoopTimers();
      stopWorkflowNetResumeTimers();
      stopAllProcesses();
      closeAllTerminalSessions();
      await stopLiveBrowser();
      stopCloudSyncLoop(store);
      stopAllWakeupWatchers();
      await p2p.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        // keep-alive / aborted-render connections never hold shutdown open
        server.closeIdleConnections?.();
        setTimeout(() => server.closeAllConnections?.(), 1_000).unref();
      });
      store.close();
    },
  };
}
