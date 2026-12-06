import { type ChildProcess, execFile, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

export interface LiveBrowserTab {
  id: string;
  title: string;
  url: string;
  active: boolean;
}

export interface LiveBrowserStatus {
  ok: boolean;
  running: boolean;
  url: string;
  title: string;
  tabs: LiveBrowserTab[];
  profileDir: string;
  port?: number | null;
  chromeAvailable: boolean;
  error?: string;
}

export interface LiveBrowserScreenshotResult {
  ok: boolean;
  dataUrl?: string;
  width?: number;
  height?: number;
  url?: string;
  title?: string;
  error?: string;
}

export interface LiveBrowserLaunchOptions {
  url?: string;
  headless?: boolean;
  profileDir?: string;
}

export interface LiveBrowserActionPayload {
  action:
    | "back"
    | "forward"
    | "reload"
    | "click"
    | "wheel"
    | "type"
    | "key"
    | "select_tab"
    | "new_tab"
    | "close_tab"
    | "popout";
  x?: number;
  y?: number;
  deltaY?: number;
  text?: string;
  key?: string;
  tabId?: string;
  url?: string;
}

interface CdpTargetInfo {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

interface PendingCdpRequest {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface LiveBrowserState {
  child: ChildProcess | null;
  port: number | null;
  profileDir: string;
  headless: boolean;
  ws: WebSocket | null;
  activeTargetId: string | null;
  nextMsgId: number;
  pending: Map<number, PendingCdpRequest>;
  loadListeners: Set<() => void>;
}

const state: LiveBrowserState = {
  child: null,
  port: null,
  profileDir: "",
  headless: false,
  ws: null,
  activeTargetId: null,
  nextMsgId: 1,
  pending: new Map(),
  loadListeners: new Set(),
};

let launchInFlight: Promise<LiveBrowserStatus> | null = null;

export function resolveChromeExecutablePath(): string | null {
  const envPath = process.env.CHROME_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) {
    return envPath;
  }

  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
      : process.platform === "win32"
        ? [
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          ]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
          ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function validateBrowserUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) {
    return { ok: false, error: "URL 不能为空" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: `无效的 URL: ${trimmed}` };
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") {
    return { ok: false, error: `不允许的协议 ${protocol}，仅允许 http:// 或 https://` };
  }
  return { ok: true, url: parsed.toString() };
}

async function allocateFreeLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("无法分配空闲端口")));
        return;
      }
      const port = addr.port;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function rejectAllPending(reason: string): void {
  for (const [, req] of state.pending) {
    clearTimeout(req.timer);
    req.reject(new Error(reason));
  }
  state.pending.clear();
  state.loadListeners.clear();
}

function closeWebSocket(): void {
  const ws = state.ws;
  state.ws = null;
  rejectAllPending("CDP WebSocket closed");
  if (ws) {
    try {
      ws.close();
    } catch {
      // ignore close errors
    }
  }
}

async function fetchCdpTargets(port: number): Promise<CdpTargetInfo[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as unknown;
    if (!Array.isArray(data)) return [];
    return data.filter((t): t is CdpTargetInfo => Boolean(t && typeof t === "object" && (t as CdpTargetInfo).type === "page"));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function connectToTarget(target: CdpTargetInfo): Promise<void> {
  if (!target.webSocketDebuggerUrl) {
    throw new Error(`目标页面缺少 webSocketDebuggerUrl (${target.id})`);
  }
  if (
    state.ws &&
    state.ws.readyState === WebSocket.OPEN &&
    state.activeTargetId === target.id
  ) {
    return;
  }
  closeWebSocket();

  const wsUrl = target.webSocketDebuggerUrl;
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let settled = false;
    const openTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error("连接 Chrome CDP WebSocket 超时"));
      }
    }, 6000);

    ws.addEventListener("open", () => {
      if (settled) return;
      settled = true;
      clearTimeout(openTimer);
      state.ws = ws;
      state.activeTargetId = target.id;
      resolve();
    });

    ws.addEventListener("error", () => {
      if (!settled) {
        settled = true;
        clearTimeout(openTimer);
        reject(new Error("连接 Chrome CDP WebSocket 失败"));
      }
    });

    ws.addEventListener("close", () => {
      if (state.ws === ws) {
        state.ws = null;
        rejectAllPending("CDP WebSocket disconnected");
      }
    });

    ws.addEventListener("message", (event) => {
      try {
        const raw = typeof event.data === "string" ? event.data : String(event.data ?? "");
        const parsed = JSON.parse(raw) as {
          id?: number;
          result?: Record<string, unknown>;
          error?: { message?: string };
          method?: string;
        };
        if (typeof parsed.id === "number") {
          const entry = state.pending.get(parsed.id);
          if (entry) {
            state.pending.delete(parsed.id);
            clearTimeout(entry.timer);
            if (parsed.error) {
              entry.reject(new Error(parsed.error.message || "CDP command failed"));
            } else {
              entry.resolve(parsed.result ?? {});
            }
          }
        } else if (parsed.method === "Page.loadEventFired" || parsed.method === "Page.frameStoppedLoading") {
          for (const listener of [...state.loadListeners]) {
            listener();
          }
        }
      } catch {
        // ignore malformed frames
      }
    });
  });

  await sendCdp("Page.enable").catch(() => {});
  await sendCdp("Runtime.enable").catch(() => {});
}

async function ensureConnectedPage(): Promise<CdpTargetInfo | null> {
  if (!state.port) return null;
  const targets = await fetchCdpTargets(state.port);
  if (targets.length === 0) return null;

  let chosen = targets.find((t) => t.id === state.activeTargetId && t.webSocketDebuggerUrl);
  if (!chosen) {
    chosen = targets.find((t) => Boolean(t.webSocketDebuggerUrl)) ?? targets[0]!;
  }
  if (
    !state.ws ||
    state.ws.readyState !== WebSocket.OPEN ||
    state.activeTargetId !== chosen.id
  ) {
    await connectToTarget(chosen);
  }
  return chosen;
}

async function sendCdp(
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 10000,
): Promise<Record<string, unknown>> {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    await ensureConnectedPage();
  }
  const ws = state.ws;
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    throw new Error("Live browser CDP 连接未就绪");
  }
  const id = state.nextMsgId++;
  return await new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => {
      state.pending.delete(id);
      reject(new Error(`CDP ${method} 超时`));
    }, timeoutMs);
    state.pending.set(id, { resolve, reject, timer });
    try {
      ws.send(JSON.stringify({ id, method, params }));
    } catch (err) {
      state.pending.delete(id);
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

async function waitForPageLoad(timeoutMs = 3000): Promise<void> {
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      state.loadListeners.delete(finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    state.loadListeners.add(finish);
  });
  // Brief settle for title/DOM hydration
  await new Promise((r) => setTimeout(r, 120));
}

function defaultProfileDir(dataDir: string): string {
  return path.join(dataDir, "chrome-profile");
}

function isProcessAlive(): boolean {
  return Boolean(state.child && state.child.exitCode === null && !state.child.killed && state.port);
}

async function buildStatus(dataDir: string): Promise<LiveBrowserStatus> {
  const chromeAvailable = Boolean(resolveChromeExecutablePath());
  const profileDir = state.profileDir || defaultProfileDir(dataDir);

  if (!isProcessAlive() || !state.port) {
    return {
      ok: true,
      running: false,
      url: "",
      title: "",
      tabs: [],
      profileDir,
      port: null,
      chromeAvailable,
    };
  }

  const targets = await fetchCdpTargets(state.port);
  if (targets.length === 0) {
    return {
      ok: true,
      running: false,
      url: "",
      title: "",
      tabs: [],
      profileDir,
      port: null,
      chromeAvailable,
    };
  }

  const active = targets.find((t) => t.id === state.activeTargetId) ?? targets[0]!;
  state.activeTargetId = active.id;

  const tabs: LiveBrowserTab[] = targets.map((t) => ({
    id: t.id,
    title: t.title || t.url || "New Tab",
    url: t.url || "about:blank",
    active: t.id === active.id,
  }));

  return {
    ok: true,
    running: true,
    url: active.url || "about:blank",
    title: active.title || active.url || "",
    tabs,
    profileDir,
    port: state.port,
    chromeAvailable,
  };
}

export async function getLiveBrowserStatus(dataDir: string): Promise<LiveBrowserStatus> {
  return await buildStatus(dataDir);
}

export async function launchLiveBrowser(
  dataDir: string,
  opts?: LiveBrowserLaunchOptions,
): Promise<LiveBrowserStatus> {
  if (launchInFlight) {
    const existing = await launchInFlight;
    if (existing.ok && existing.running && opts?.url) {
      return await navigateLiveBrowser(opts.url, dataDir);
    }
    return existing;
  }

  const runLaunch = async (): Promise<LiveBrowserStatus> => {
    const chromePath = resolveChromeExecutablePath();
    const targetProfileDir = opts?.profileDir?.trim() || defaultProfileDir(dataDir);
    if (!chromePath) {
      return {
        ok: false,
        running: false,
        url: "",
        title: "",
        tabs: [],
        profileDir: targetProfileDir,
        port: null,
        chromeAvailable: false,
        error: "未检测到本机 Google Chrome，请安装 Google Chrome 或设置 CHROME_PATH 环境变量",
      };
    }

    let validatedUrl: string | undefined;
    if (opts?.url?.trim()) {
      const check = validateBrowserUrl(opts.url);
      if (!check.ok) {
        return {
          ok: false,
          running: isProcessAlive(),
          url: "",
          title: "",
          tabs: [],
          profileDir: targetProfileDir,
          port: state.port,
          chromeAvailable: true,
          error: check.error,
        };
      }
      validatedUrl = check.url;
    }

    // Reuse running instance if alive and compatible
    if (isProcessAlive() && state.port) {
      const targets = await fetchCdpTargets(state.port);
      if (targets.length > 0) {
        const sameProfile = !opts?.profileDir || path.resolve(state.profileDir) === path.resolve(targetProfileDir);
        const sameHeadless = opts?.headless === undefined || opts.headless === state.headless;
        if (sameProfile && sameHeadless) {
          await ensureConnectedPage();
          if (validatedUrl) {
            return await navigateLiveBrowser(validatedUrl, dataDir);
          }
          return await buildStatus(dataDir);
        }
        // Profile or headless mode changed explicitly -> restart cleanly
        await stopLiveBrowser();
      } else {
        await stopLiveBrowser();
      }
    }

    fs.mkdirSync(targetProfileDir, { recursive: true });
    const port = await allocateFreeLoopbackPort();
    const headless = opts?.headless === true;

    // CRITICAL: NEVER pass --enable-automation so Google login is NOT blocked!
    const args: string[] = [
      `--user-data-dir=${targetProfileDir}`,
      `--remote-debugging-port=${port}`,
      "--remote-debugging-address=127.0.0.1",
      "--window-size=1280,840",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
    ];
    if (headless) {
      args.push("--headless=new", "--disable-gpu");
    }
    args.push(validatedUrl ?? "about:blank");

    const child = spawn(chromePath, args, {
      stdio: "ignore",
      detached: false,
    });

    state.child = child;
    state.port = port;
    state.profileDir = targetProfileDir;
    state.headless = headless;
    state.activeTargetId = null;

    child.once("exit", () => {
      if (state.child === child) {
        closeWebSocket();
        state.child = null;
        state.port = null;
        state.activeTargetId = null;
      }
    });

    // Wait for CDP endpoint to become ready
    const deadline = Date.now() + 12_000;
    let readyTarget: CdpTargetInfo | null = null;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.killed) {
        break;
      }
      const targets = await fetchCdpTargets(port);
      const page = targets.find((t) => Boolean(t.webSocketDebuggerUrl));
      if (page) {
        readyTarget = page;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    if (!readyTarget) {
      await stopLiveBrowser();
      return {
        ok: false,
        running: false,
        url: "",
        title: "",
        tabs: [],
        profileDir: targetProfileDir,
        port: null,
        chromeAvailable: true,
        error: "启动 Google Chrome CDP 调试端口超时",
      };
    }

    await connectToTarget(readyTarget);
    if (validatedUrl) {
      await waitForPageLoad(2500);
    }
    return await buildStatus(dataDir);
  };

  launchInFlight = runLaunch().finally(() => {
    launchInFlight = null;
  });
  return await launchInFlight;
}

export async function navigateLiveBrowser(url: string, dataDir?: string): Promise<LiveBrowserStatus> {
  const check = validateBrowserUrl(url);
  const profileDir = state.profileDir || (dataDir ? defaultProfileDir(dataDir) : "");
  const chromeAvailable = Boolean(resolveChromeExecutablePath());

  if (!check.ok) {
    return {
      ok: false,
      running: isProcessAlive(),
      url: "",
      title: "",
      tabs: [],
      profileDir,
      port: state.port,
      chromeAvailable,
      error: check.error,
    };
  }

  if (!isProcessAlive() || !state.port) {
    if (dataDir) {
      return await launchLiveBrowser(dataDir, { url: check.url });
    }
    return {
      ok: false,
      running: false,
      url: "",
      title: "",
      tabs: [],
      profileDir,
      port: null,
      chromeAvailable,
      error: "Live browser 尚未启动，请先调用 launchLiveBrowser",
    };
  }

  try {
    await ensureConnectedPage();
    const loadWait = waitForPageLoad(3000);
    await sendCdp("Page.navigate", { url: check.url });
    await loadWait;
    return await buildStatus(dataDir || path.dirname(profileDir || "."));
  } catch (err) {
    return {
      ok: false,
      running: isProcessAlive(),
      url: "",
      title: "",
      tabs: [],
      profileDir,
      port: state.port,
      chromeAvailable,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function captureLiveBrowserScreenshot(opts?: {
  format?: "jpeg" | "png";
  quality?: number;
}): Promise<LiveBrowserScreenshotResult> {
  if (!isProcessAlive() || !state.port) {
    return { ok: false, error: "Live browser 尚未启动" };
  }
  const format = opts?.format === "png" ? "png" : "jpeg";
  const quality =
    typeof opts?.quality === "number" && Number.isFinite(opts.quality)
      ? Math.max(10, Math.min(100, Math.round(opts.quality)))
      : 78;

  try {
    const target = await ensureConnectedPage();
    const shotParams: Record<string, unknown> = { format };
    if (format === "jpeg") {
      shotParams.quality = quality;
    }
    const shot = await sendCdp("Page.captureScreenshot", shotParams, 10000);
    const data = typeof shot.data === "string" ? shot.data : "";
    if (!data) {
      return { ok: false, error: "未能获取页面截图数据" };
    }

    let width = 1280;
    let height = 840;
    let url = target?.url ?? "";
    let title = target?.title ?? "";

    try {
      const meta = await sendCdp(
        "Runtime.evaluate",
        {
          expression:
            "JSON.stringify({ w: window.innerWidth || 1280, h: window.innerHeight || 840, url: location.href, title: document.title })",
          returnByValue: true,
        },
        3000,
      );
      const val = (meta.result as { value?: string } | undefined)?.value;
      if (typeof val === "string") {
        const parsed = JSON.parse(val) as { w?: number; h?: number; url?: string; title?: string };
        if (typeof parsed.w === "number" && parsed.w > 0) width = parsed.w;
        if (typeof parsed.h === "number" && parsed.h > 0) height = parsed.h;
        if (typeof parsed.url === "string") url = parsed.url;
        if (typeof parsed.title === "string") title = parsed.title;
      }
    } catch {
      // keep target metadata fallback
    }

    return {
      ok: true,
      dataUrl: `data:image/${format};base64,${data}`,
      width,
      height,
      url,
      title,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

const KEY_DEFINITIONS: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  " ": { key: " ", code: "Space", keyCode: 32, text: " " },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
};

export async function dispatchLiveBrowserAction(
  payload: LiveBrowserActionPayload,
  dataDir?: string,
): Promise<LiveBrowserStatus> {
  const effectiveDataDir = dataDir || path.dirname(state.profileDir || ".");
  const profileDir = state.profileDir || defaultProfileDir(effectiveDataDir);
  const chromeAvailable = Boolean(resolveChromeExecutablePath());

  if (!isProcessAlive() || !state.port) {
    return {
      ok: false,
      running: false,
      url: "",
      title: "",
      tabs: [],
      profileDir,
      port: null,
      chromeAvailable,
      error: "Live browser 尚未启动",
    };
  }

  try {
    await ensureConnectedPage();

    switch (payload.action) {
      case "click": {
        const x = Number(payload.x ?? 0);
        const y = Number(payload.y ?? 0);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          throw new Error("click 操作需要有效的 x, y 坐标");
        }
        await sendCdp("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x,
          y,
          button: "none",
        });
        await sendCdp("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x,
          y,
          button: "left",
          clickCount: 1,
        });
        await sendCdp("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x,
          y,
          button: "left",
          clickCount: 1,
        });
        await new Promise((r) => setTimeout(r, 80));
        break;
      }

      case "wheel": {
        const x = Number.isFinite(Number(payload.x)) ? Number(payload.x) : 640;
        const y = Number.isFinite(Number(payload.y)) ? Number(payload.y) : 420;
        const deltaY = Number.isFinite(Number(payload.deltaY)) ? Number(payload.deltaY) : 240;
        await sendCdp("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x,
          y,
          deltaX: 0,
          deltaY,
        });
        await new Promise((r) => setTimeout(r, 60));
        break;
      }

      case "type": {
        const text = String(payload.text ?? "");
        if (!text) {
          throw new Error("type 操作需要非空 text");
        }
        await sendCdp("Input.insertText", { text });
        await new Promise((r) => setTimeout(r, 60));
        break;
      }

      case "key": {
        const rawKey = String(payload.key ?? "");
        if (!rawKey) {
          throw new Error("key 操作需要指定按键名称");
        }
        const def = KEY_DEFINITIONS[rawKey] ?? {
          key: rawKey,
          code: rawKey.length === 1 ? `Key${rawKey.toUpperCase()}` : rawKey,
          keyCode: rawKey.length === 1 ? rawKey.toUpperCase().charCodeAt(0) : 0,
          ...(rawKey.length === 1 ? { text: rawKey } : {}),
        };
        await sendCdp("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: def.key,
          code: def.code,
          windowsVirtualKeyCode: def.keyCode,
          nativeVirtualKeyCode: def.keyCode,
          ...(def.text ? { text: def.text, unmodifiedText: def.text } : {}),
        });
        await sendCdp("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: def.key,
          code: def.code,
          windowsVirtualKeyCode: def.keyCode,
          nativeVirtualKeyCode: def.keyCode,
        });
        await new Promise((r) => setTimeout(r, 80));
        break;
      }

      case "back":
      case "forward": {
        const hist = await sendCdp("Page.getNavigationHistory");
        const currentIndex = Number(hist.currentIndex ?? -1);
        const entries = Array.isArray(hist.entries)
          ? (hist.entries as Array<{ id: number }>)
          : [];
        const nextIndex = payload.action === "back" ? currentIndex - 1 : currentIndex + 1;
        const targetEntry = entries[nextIndex];
        if (targetEntry) {
          const loadWait = waitForPageLoad(2500);
          await sendCdp("Page.navigateToHistoryEntry", { entryId: targetEntry.id });
          await loadWait;
        }
        break;
      }

      case "reload": {
        const loadWait = waitForPageLoad(2500);
        await sendCdp("Page.reload", {});
        await loadWait;
        break;
      }

      case "select_tab": {
        const tabId = String(payload.tabId ?? "").trim();
        if (!tabId) throw new Error("select_tab 需要 tabId");
        const targets = await fetchCdpTargets(state.port);
        const target = targets.find((t) => t.id === tabId);
        if (!target) throw new Error(`未找到标签页: ${tabId}`);
        await sendCdp("Target.activateTarget", { targetId: tabId }).catch(() => {});
        await connectToTarget(target);
        break;
      }

      case "new_tab": {
        let targetUrl = "about:blank";
        if (payload.url?.trim()) {
          const check = validateBrowserUrl(payload.url);
          if (!check.ok) throw new Error(check.error);
          targetUrl = check.url;
        }
        const created = await sendCdp("Target.createTarget", { url: targetUrl });
        const newTargetId = typeof created.targetId === "string" ? created.targetId : "";
        await new Promise((r) => setTimeout(r, 150));
        const targets = await fetchCdpTargets(state.port);
        const newTarget = targets.find((t) => t.id === newTargetId) ?? targets[targets.length - 1];
        if (newTarget) {
          await connectToTarget(newTarget);
          if (targetUrl !== "about:blank") {
            await waitForPageLoad(2500);
          }
        }
        break;
      }

      case "close_tab": {
        const tabId = String(payload.tabId ?? state.activeTargetId ?? "").trim();
        if (!tabId) throw new Error("close_tab 需要 tabId");
        await sendCdp("Target.closeTarget", { targetId: tabId });
        if (state.activeTargetId === tabId) {
          closeWebSocket();
          state.activeTargetId = null;
        }
        await new Promise((r) => setTimeout(r, 150));
        await ensureConnectedPage().catch(() => {});
        break;
      }

      case "popout": {
        if (process.platform === "darwin") {
          await new Promise<void>((resolve) => {
            execFile("open", ["-a", "Google Chrome"], () => resolve());
          });
        }
        break;
      }

      default:
        throw new Error(`不支持的浏览器操作: ${String((payload as { action?: unknown }).action)}`);
    }

    return await buildStatus(effectiveDataDir);
  } catch (err) {
    return {
      ok: false,
      running: isProcessAlive(),
      url: "",
      title: "",
      tabs: [],
      profileDir,
      port: state.port,
      chromeAvailable,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function stopLiveBrowser(): Promise<{ ok: true; stopped: boolean }> {
  const child = state.child;
  closeWebSocket();
  state.child = null;
  state.port = null;
  state.activeTargetId = null;

  if (!child || child.exitCode !== null) {
    return { ok: true, stopped: false };
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      resolve();
    };
    child.once("exit", finish);
    try {
      child.kill("SIGTERM");
    } catch {
      finish();
      return;
    }
    const killTimer = setTimeout(() => {
      try {
        if (child.exitCode === null) {
          child.kill("SIGKILL");
        }
      } catch {
        // ignore
      }
      finish();
    }, 2500);
  });

  return { ok: true, stopped: true };
}
