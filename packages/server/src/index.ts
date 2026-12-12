import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SERVER_PORT } from "@3pace/shared";
import { resolveThreadExecutionWorkspace, stopAllAiRuns } from "./ai/runner.ts";
import { continueStoppedBotMessage, recoverInterruptedRunsOnStartup } from "./chat-engine.ts";
import { ensureDevCockpitSeed, isDevCockpitMode } from "./dev-cockpit.ts";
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
import { remoteWebRtcSignaling } from "./runtime/remote-webrtc-signaling.ts";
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
        const headers: Record<string, string> = {
          "Content-Type": MIME[ext] ?? "application/octet-stream",
        };
        if (ext === ".html") {
          headers["Cache-Control"] = "no-store, no-cache, must-revalidate";
        }
        res.writeHead(200, headers);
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

  const devCockpit = isDevCockpitMode();
  if (devCockpit) {
    ensureDevCockpitSeed(store);
  }
  scheduler.start();
  if (!devCockpit) {
    heartbeatScheduler.start();
  }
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
  if (!devCockpit) {
    startCloudSyncLoop(store);
    void p2p.start();
  }
  if (!process.env.VITEST && process.env.NODE_ENV !== "test") {
    ensureBundledToolingBackground(store.dataDir);
  }

  const interruptedResumeTimers: Array<ReturnType<typeof setTimeout>> = [];
  if (!process.env.VITEST && process.env.THREE_PACE_TEST_MODE !== "1") {
    const bootResumeTimer = setTimeout(() => {
      try {
        const items = store.consumeInterruptedWorkflowsToResume();
        if (items.length === 0) return;
        items.forEach((item, index) => {
          const triggerResume = () => {
            try {
              const completedStr = item.completedSteps.length > 0 ? item.completedSteps.join("、") : "无";
              const pendingStr = item.pendingSteps.length > 0 ? item.pendingSteps.join("、") : "继续完成剩余输出";
              const customPrompt = `应用刚刚完成重启更新，你的上一轮工作流被临时打断。已完成步骤：[${completedStr}]。未完成步骤：[${pendingStr}]。请直接从中断处接着往下执行剩余步骤，不要重复已完成的工作。`;
              const res = continueStoppedBotMessage(store, item.threadId, {
                messageId: item.messageId,
                botId: item.botId,
                reuseMessageId: item.messageId,
                resumeMode: "background",
                customPrompt,
              });
              if (!res.ok) {
                console.warn(`[boot-resume] skipped ${item.threadId}/${item.messageId}: ${res.error}`);
              }
            } catch (err) {
              console.warn(`[boot-resume] failed to resume ${item.threadId}/${item.messageId}:`, err);
            }
          };
          if (index === 0) {
            triggerResume();
          } else {
            const staggerTimer = setTimeout(triggerResume, index * 500);
            staggerTimer.unref();
            interruptedResumeTimers.push(staggerTimer);
          }
        });
      } catch (err) {
        console.warn("[boot-resume] failed to consume interrupted workflows:", err);
      }
    }, 3_000);
    bootResumeTimer.unref();
    interruptedResumeTimers.push(bootResumeTimer);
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
      for (const t of interruptedResumeTimers) {
        clearTimeout(t);
      }
      interruptedResumeTimers.length = 0;
      stopAllProcesses();
      closeAllTerminalSessions();
      remoteWebRtcSignaling.dispose();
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
