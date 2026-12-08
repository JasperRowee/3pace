import http from "node:http";
import { BrowserWindow, powerMonitor, session, webContents } from "electron";

function isWindowAlive(win) {
  try {
    return Boolean(win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed());
  } catch {
    return false;
  }
}

const IDLE_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes
const GRACE_WINDOW_MS = 450;
const LOAD_TIMEOUT_MS = 15_000;
const RECONNECT_DELAY_MS = 3_000;
const MAX_CONSOLE_LOGS = 120;
const MAX_CLAIMED_REQUESTS = 500;

function parseOriginSafe(rawUrl) {
  try {
    return new URL(String(rawUrl || "")).origin;
  } catch {
    return null;
  }
}

function httpRequestJson(port, method, pathname, bodyObj) {
  return new Promise((resolve, reject) => {
    const payload = bodyObj !== undefined ? JSON.stringify(bodyObj) : null;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: pathname,
        method,
        headers: {
          Accept: "application/json",
          ...(payload !== null
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(payload),
              }
            : {}),
        },
        timeout: 8000,
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => {
          let data = null;
          try {
            data = raw ? JSON.parse(raw) : null;
          } catch {
            data = null;
          }
          resolve({ status: res.statusCode ?? 0, ok: (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300, data });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error("Request timed out"));
    });
    req.on("error", reject);
    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

function waitForWindowLoad(win, targetUrl, timeoutMs = LOAD_TIMEOUT_MS) {
  return new Promise((resolve) => {
    if (!isWindowAlive(win)) {
      resolve();
      return;
    }
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (isWindowAlive(win)) {
        try {
          win.webContents.removeListener("did-finish-load", onFinish);
          win.webContents.removeListener("did-fail-load", onFail);
        } catch {
          // ignore
        }
      }
      resolve();
    };
    const onFinish = () => done();
    const onFail = (_ev, errorCode) => {
      if (errorCode === -3) return; // ERR_ABORTED
      done();
    };
    const timer = setTimeout(done, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    try {
      win.webContents.once("did-finish-load", onFinish);
      win.webContents.once("did-fail-load", onFail);
      void win.loadURL(targetUrl).catch(() => done());
    } catch {
      done();
    }
  });
}

async function executeDomCommandOnWindow(entry, ev, opts = {}) {
  const { win, consoleLogs } = entry;
  if (!isWindowAlive(win)) {
    return { ok: false, error: "Hidden MiniApp window is destroyed" };
  }
  const wc = win.webContents;
  const action = String(ev.action || "").trim();

  try {
    if (action === "navigate") {
      const targetUrl = String(ev.url ?? "").trim();
      if (!/^https?:\/\//i.test(targetUrl)) {
        return { ok: false, error: `Blocked non-HTTP(S) URL: ${targetUrl}` };
      }
      await waitForWindowLoad(win, targetUrl);
      if (!isWindowAlive(win)) {
        return { ok: false, error: "Hidden MiniApp window was destroyed during navigation" };
      }
      return { ok: true, result: { navigated: true, url: wc.getURL() || targetUrl } };
    }

    if (action === "screenshot") {
      if (opts.isScreenLockedOrSuspended?.()) {
        return { ok: false, error: "Screenshot skipped: system is locked or suspended" };
      }
      if (!isWindowAlive(win)) {
        return { ok: false, error: "Hidden MiniApp window is destroyed" };
      }
      const image = await wc.capturePage();
      if (!isWindowAlive(win)) {
        return { ok: false, error: "Hidden MiniApp window was destroyed during capturePage" };
      }
      const size = image.getSize();
      return {
        ok: true,
        result: {
          dataUrl: image.toDataURL(),
          width: size.width,
          height: size.height,
          url: wc.getURL(),
        },
      };
    }

    if (action === "console") {
      if (!isWindowAlive(win)) {
        return { ok: false, error: "Hidden MiniApp window is destroyed" };
      }
      return {
        ok: true,
        result: {
          url: wc.getURL(),
          logs: consoleLogs.slice(-50),
        },
      };
    }

    if (action === "read_page") {
      const result = await wc.executeJavaScript(`(() => {
        const text = (document.body?.innerText || "").slice(0, 12000);
        const inputs = Array.from(document.querySelectorAll("input, textarea, select")).slice(0, 40).map((node) => ({
          tag: node.tagName.toLowerCase(),
          type: node.getAttribute("type") || "",
          name: node.getAttribute("name") || "",
          id: node.id || "",
          placeholder: node.getAttribute("placeholder") || "",
        }));
        const buttons = Array.from(document.querySelectorAll("button, a, [role='button']")).slice(0, 50).map((node) => ({
          tag: node.tagName.toLowerCase(),
          id: node.id || "",
          text: (node.textContent || "").trim().slice(0, 80),
          href: node.getAttribute("href") || "",
        }));
        return { title: document.title || "", url: window.location.href, text, inputs, buttons };
      })()`);
      return { ok: true, result };
    }

    if (action === "click") {
      const selJson = JSON.stringify(ev.selector ?? "");
      const textJson = JSON.stringify(ev.text ?? "");
      const located = await wc.executeJavaScript(`(() => {
        const selector = ${selJson};
        const matchText = ${textJson}.trim().toLowerCase();
        let target = selector ? document.querySelector(selector) : null;
        if (!target && matchText) {
          const candidates = Array.from(document.querySelectorAll("button, a, [role='button'], input[type='submit']"));
          target = candidates.find((n) => (n.textContent || n.getAttribute("value") || "").trim().toLowerCase().includes(matchText)) || null;
        }
        if (!target) return { found: false, clicked: false, error: "Element not found" };
        target.scrollIntoView({ block: "center", inline: "center" });
        const rect = target.getBoundingClientRect();
        return {
          found: true,
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2),
          width: rect.width,
          height: rect.height,
          tagName: target.tagName.toLowerCase(),
          text: (target.textContent || "").trim().slice(0, 120),
        };
      })()`);
      if (!located || located.found === false) {
        return { ok: false, result: located, error: located?.error || "Element not found" };
      }
      const { x, y, width, height, tagName, text } = located;
      if (width > 0 && height > 0 && x >= 0 && y >= 0 && typeof wc.sendInputEvent === "function") {
        wc.sendInputEvent({ type: "mouseMove", x, y });
        await new Promise((r) => setTimeout(r, 15));
        if (!isWindowAlive(win)) {
          return { ok: false, error: "Hidden MiniApp window was destroyed during click" };
        }
        wc.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
        await new Promise((r) => setTimeout(r, 35));
        if (!isWindowAlive(win)) {
          return { ok: false, error: "Hidden MiniApp window was destroyed during click" };
        }
        wc.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
        return { ok: true, result: { clicked: true, trusted: true, x, y, tagName, text } };
      }
      const fallback = await wc.executeJavaScript(`(() => {
        const selector = ${selJson};
        const matchText = ${textJson}.trim().toLowerCase();
        let target = selector ? document.querySelector(selector) : null;
        if (!target && matchText) {
          const candidates = Array.from(document.querySelectorAll("button, a, [role='button'], input[type='submit']"));
          target = candidates.find((n) => (n.textContent || n.getAttribute("value") || "").trim().toLowerCase().includes(matchText)) || null;
        }
        if (!target) return { clicked: false, error: "Element not found" };
        target.click();
        return { clicked: true, trusted: false, tagName: target.tagName.toLowerCase(), text: (target.textContent || "").trim().slice(0, 120) };
      })()`);
      if (fallback && fallback.clicked === false) {
        return { ok: false, result: fallback, error: fallback.error || "Element not found" };
      }
      return { ok: true, result: fallback };
    }

    if (action === "fill" || action === "type") {
      const selJson = JSON.stringify(ev.selector ?? "");
      const valJson = JSON.stringify(ev.text ?? ev.value ?? "");
      const result = await wc.executeJavaScript(`(() => {
        const target = ${selJson} ? document.querySelector(${selJson}) : document.activeElement;
        if (!target || !("value" in target || target.isContentEditable)) {
          return { typed: false, error: "Input element not found" };
        }
        target.focus();
        const val = ${valJson};
        if ("value" in target) {
          const proto = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
          if (setter) setter.call(target, val);
          else target.value = val;
          target.dispatchEvent(new Event("input", { bubbles: true }));
          target.dispatchEvent(new Event("change", { bubbles: true }));
        } else if (target.isContentEditable) {
          target.textContent = val;
          target.dispatchEvent(new Event("input", { bubbles: true }));
        }
        return { typed: true, length: val.length };
      })()`);
      if (result && result.typed === false) {
        return { ok: false, result, error: result.error || "Input element not found" };
      }
      return { ok: true, result };
    }

    if (action === "eval") {
      const script = String(ev.script ?? "").trim();
      if (!script) return { ok: true, result: null };
      const wrapped = `(async () => { return (${script}); })()`;
      try {
        const result = await wc.executeJavaScript(wrapped);
        return { ok: true, result };
      } catch {
        const stmtResult = await wc.executeJavaScript(`(async () => { ${script} })()`);
        return { ok: true, result: stmtResult };
      }
    }

    return { ok: false, error: `Unsupported DOM action: ${action}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Read cookies for a MiniApp's Electron session partition(s) so Mobile Web MiniApps
 * proxied through the Mac server can share the Mac's authenticated login session.
 */
export async function getMiniAppPartitionCookies(appId, upstreamUrl, partitionOverride) {
  if (!appId || !upstreamUrl || typeof session?.fromPartition !== "function") {
    return [];
  }
  const candidatePartitions = Array.from(
    new Set(
      [
        partitionOverride,
        `persist:miniapp_${appId}`,
        `persist:3pace-app-${appId}`,
        "persist:3pace-shared",
      ].filter((p) => typeof p === "string" && p.trim().length > 0),
    ),
  );
  const byName = new Map();
  for (const part of candidatePartitions) {
    try {
      const ses = session.fromPartition(part);
      const cookies = await ses.cookies.get({ url: upstreamUrl });
      for (const c of cookies || []) {
        if (c && c.name && !byName.has(c.name)) {
          byName.set(c.name, { name: c.name, value: c.value ?? "" });
        }
      }
    } catch {
      // ignore partition read errors
    }
  }
  return Array.from(byName.values());
}

/**
 * Write upstream Set-Cookie headers back into the MiniApp's Electron session partition
 * so session refreshes from Mobile stay in sync with Desktop.
 */
export async function setMiniAppPartitionCookies(appId, upstreamUrl, setCookieHeaders, partitionOverride) {
  if (!appId || !upstreamUrl || typeof session?.fromPartition !== "function") {
    return;
  }
  const list = Array.isArray(setCookieHeaders)
    ? setCookieHeaders
    : typeof setCookieHeaders === "string"
      ? [setCookieHeaders]
      : [];
  if (list.length === 0) return;
  const part = partitionOverride || `persist:miniapp_${appId}`;
  try {
    const ses = session.fromPartition(part);
    for (const raw of list) {
      const parts = String(raw || "")
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length === 0) continue;
      const eqIdx = parts[0].indexOf("=");
      if (eqIdx <= 0) continue;
      const name = parts[0].slice(0, eqIdx).trim();
      const value = parts[0].slice(eqIdx + 1).trim();
      if (!name) continue;
      const details = { url: upstreamUrl, name, value };
      for (let i = 1; i < parts.length; i += 1) {
        const attr = parts[i];
        const aEq = attr.indexOf("=");
        const k = (aEq > 0 ? attr.slice(0, aEq) : attr).trim().toLowerCase();
        const v = aEq > 0 ? attr.slice(aEq + 1).trim() : "";
        if (k === "path" && v) details.path = v;
        else if (k === "domain" && v) details.domain = v;
        else if (k === "secure") details.secure = true;
        else if (k === "httponly") details.httpOnly = true;
        else if (k === "max-age" && v) {
          const secs = Number(v);
          if (Number.isFinite(secs)) {
            details.expirationDate = Math.floor(Date.now() / 1000) + secs;
          }
        } else if (k === "expires" && v) {
          const ts = Date.parse(v);
          if (Number.isFinite(ts)) {
            details.expirationDate = Math.floor(ts / 1000);
          }
        }
      }
      await ses.cookies.set(details).catch(() => {});
    }
  } catch {
    // ignore partition write errors
  }
}

export function createHeadlessMiniAppPool({ serverPort, isQuitting }) {
  /** @type {Map<string, { appId: string, partition: string, url: string, win: BrowserWindow, idleTimer: ReturnType<typeof setTimeout> | null, consoleLogs: Array<{ level: number, message: string, line: number, sourceId: string, at: number }> }>} */
  const pool = new Map();
  /** @type {Set<string>} */
  const claimedRequests = new Set();

  let started = false;
  let stopped = false;
  let activeSseReq = null;
  let reconnectTimer = null;
  let systemSuspended = false;
  let systemLocked = false;

  const onSuspend = () => {
    systemSuspended = true;
  };
  const onResume = () => {
    systemSuspended = false;
  };
  const onLockScreen = () => {
    systemLocked = true;
  };
  const onUnlockScreen = () => {
    systemLocked = false;
  };

  function isScreenLockedOrSuspended() {
    if (systemSuspended || systemLocked) return true;
    try {
      if (typeof powerMonitor?.isLocked === "function" && powerMonitor.isLocked()) {
        return true;
      }
      if (typeof powerMonitor?.getSystemIdleState === "function" && powerMonitor.getSystemIdleState(1) === "locked") {
        return true;
      }
    } catch {
      // ignore powerMonitor query failures
    }
    return false;
  }

  function markClaimed(requestId) {
    claimedRequests.add(requestId);
    if (claimedRequests.size > MAX_CLAIMED_REQUESTS) {
      const first = claimedRequests.values().next().value;
      if (first !== undefined) claimedRequests.delete(first);
    }
  }

  function closePoolEntry(appId) {
    const entry = pool.get(appId);
    if (!entry) return;
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
    pool.delete(appId);
    if (entry.win && !entry.win.isDestroyed()) {
      try {
        entry.win.destroy();
      } catch {
        // ignore
      }
    }
  }

  function touchPoolEntry(appId) {
    const entry = pool.get(appId);
    if (!entry) return;
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
    }
    entry.idleTimer = setTimeout(() => {
      closePoolEntry(appId);
    }, IDLE_TIMEOUT_MS);
    if (typeof entry.idleTimer.unref === "function") {
      entry.idleTimer.unref();
    }
  }

  async function lookupMiniApp(appId) {
    try {
      const res = await httpRequestJson(serverPort, "GET", "/api/mini-apps");
      if (res.ok && res.data) {
        const list = Array.isArray(res.data)
          ? res.data
          : Array.isArray(res.data.miniApps)
            ? res.data.miniApps
            : Array.isArray(res.data.items)
              ? res.data.items
              : [];
        const found = list.find((m) => m && m.id === appId);
        if (found) return found;
      }
    } catch {
      // fallback to bootstrap
    }
    try {
      const res = await httpRequestJson(serverPort, "GET", "/api/bootstrap?slim=1");
      if (res.ok && res.data && Array.isArray(res.data.miniApps)) {
        return res.data.miniApps.find((m) => m && m.id === appId) ?? null;
      }
    } catch {
      // ignore
    }
    return null;
  }

  function hasMountedRendererWebview(appMeta, partition) {
    try {
      const targetOrigin = parseOriginSafe(appMeta?.url);
      const isolatedSession = appMeta?.permissions?.isolateSession ? session.fromPartition(partition) : null;
      const all = webContents.getAllWebContents();
      for (const wc of all) {
        if (!wc || wc.isDestroyed()) continue;
        if (wc.getType() !== "webview") continue;
        if (isolatedSession && wc.session === isolatedSession) {
          return true;
        }
        if (targetOrigin) {
          const wcOrigin = parseOriginSafe(wc.getURL());
          if (wcOrigin && wcOrigin === targetOrigin) {
            return true;
          }
        }
      }
    } catch {
      // ignore inspection failures
    }
    return false;
  }

  async function getOrCreateWindow(appMeta) {
    const appId = appMeta.id;
    const partition =
      appMeta.partition ||
      (appMeta.permissions?.isolateSession ? `persist:3pace-app-${appId}` : "persist:3pace-shared");
    const targetUrl =
      appMeta.kind === "html"
        ? `data:text/html;charset=utf-8,${encodeURIComponent(String(appMeta.htmlContent || ""))}`
        : String(appMeta.url || "").trim();

    if (!targetUrl) {
      return null;
    }

    const existing = pool.get(appId);
    if (existing && isWindowAlive(existing.win) && existing.partition === partition) {
      touchPoolEntry(appId);
      return existing;
    }
    if (existing) {
      closePoolEntry(appId);
    }

    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 800,
      webPreferences: {
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    win.__threePaceHiddenMiniApp = true;

    const consoleLogs = [];
    win.webContents.on("console-message", (_event, level, message, line, sourceId) => {
      consoleLogs.push({
        level,
        message: String(message || "").slice(0, 1000),
        line,
        sourceId: String(sourceId || "").slice(0, 200),
        at: Date.now(),
      });
      if (consoleLogs.length > MAX_CONSOLE_LOGS) {
        consoleLogs.shift();
      }
    });

    win.webContents.on("render-process-gone", () => {
      try {
        closePoolEntry(appId);
      } catch {
        // ignore
      }
    });

    win.on("unresponsive", () => {
      try {
        closePoolEntry(appId);
      } catch {
        // ignore
      }
    });

    win.on("closed", () => {
      const cur = pool.get(appId);
      if (cur && cur.win === win) {
        if (cur.idleTimer) clearTimeout(cur.idleTimer);
        pool.delete(appId);
      }
    });

    const entry = {
      appId,
      partition,
      url: targetUrl,
      win,
      idleTimer: null,
      consoleLogs,
    };
    pool.set(appId, entry);
    touchPoolEntry(appId);

    await waitForWindowLoad(win, targetUrl);
    return entry;
  }

  async function handleMiniAppDomCmd(ev) {
    const requestId = typeof ev?.requestId === "string" ? ev.requestId.trim() : "";
    const appId = typeof ev?.miniAppId === "string" ? ev.miniAppId.trim() : "";
    if (!requestId || !appId) return;
    if (claimedRequests.has(requestId)) return;
    markClaimed(requestId);

    // Brief grace window so any visible renderer <webview> gets first priority
    await new Promise((r) => {
      const t = setTimeout(r, GRACE_WINDOW_MS);
      if (typeof t.unref === "function") t.unref();
    });

    if (stopped || isQuitting()) return;

    const appMeta = await lookupMiniApp(appId);
    if (!appMeta) return;

    const partition =
      appMeta.partition ||
      (appMeta.permissions?.isolateSession ? `persist:3pace-app-${appId}` : "persist:3pace-shared");

    // If a visible renderer <webview> is mounted for this MiniApp, avoid double-executing mutations
    const action = String(ev.action || "").trim();
    const rendererHandlesAction =
      action === "read_page" || action === "click" || action === "type" || action === "fill" || action === "navigate" || action === "eval";
    if (rendererHandlesAction && hasMountedRendererWebview(appMeta, partition)) {
      return;
    }

    const entry = await getOrCreateWindow(appMeta);
    if (!entry) {
      await httpRequestJson(serverPort, "POST", `/api/mini-apps/${encodeURIComponent(appId)}/dom-result`, {
        requestId,
        ok: false,
        error: "MiniApp URL is missing or invalid",
      }).catch(() => {});
      return;
    }

    const outcome = await executeDomCommandOnWindow(entry, ev, { isScreenLockedOrSuspended });
    touchPoolEntry(appId);

    await httpRequestJson(serverPort, "POST", `/api/mini-apps/${encodeURIComponent(appId)}/dom-result`, {
      requestId,
      ok: outcome.ok,
      result: outcome.result,
      error: outcome.error,
    }).catch(() => {});
  }

  function scheduleReconnect() {
    if (stopped || isQuitting() || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectSse();
    }, RECONNECT_DELAY_MS);
    if (typeof reconnectTimer.unref === "function") {
      reconnectTimer.unref();
    }
  }

  function connectSse() {
    if (stopped || isQuitting()) return;
    if (activeSseReq) {
      try {
        activeSseReq.destroy();
      } catch {
        // ignore
      }
      activeSseReq = null;
    }

    const req = http.get(
      {
        hostname: "127.0.0.1",
        port: serverPort,
        path: "/api/events",
        headers: {
          Accept: "text/event-stream",
          "Cache-Control": "no-cache",
        },
      },
      (res) => {
        if ((res.statusCode ?? 0) !== 200) {
          res.resume();
          scheduleReconnect();
          return;
        }
        res.setEncoding("utf8");
        let buffer = "";
        res.on("data", (chunk) => {
          buffer += chunk;
          const parts = buffer.split(/\r?\n\r?\n/);
          buffer = parts.pop() ?? "";
          for (const frame of parts) {
            const lines = frame.split(/\r?\n/);
            const dataLines = [];
            for (const line of lines) {
              if (line.startsWith("data:")) {
                dataLines.push(line.slice(5).trimStart());
              }
            }
            if (dataLines.length === 0) continue;
            const rawJson = dataLines.join("\n").trim();
            if (!rawJson) continue;
            try {
              const ev = JSON.parse(rawJson);
              if (ev && ev.type === "mini_app_dom_cmd") {
                void handleMiniAppDomCmd(ev);
              }
            } catch {
              // ignore malformed SSE JSON
            }
          }
        });
        res.on("end", () => {
          if (activeSseReq === req) activeSseReq = null;
          scheduleReconnect();
        });
        res.on("error", () => {
          if (activeSseReq === req) activeSseReq = null;
          scheduleReconnect();
        });
      },
    );

    activeSseReq = req;
    req.on("error", () => {
      if (activeSseReq === req) activeSseReq = null;
      scheduleReconnect();
    });
  }

  return {
    getMiniAppPartitionCookies,
    setMiniAppPartitionCookies,
    start() {
      if (started || stopped) return;
      started = true;
      try {
        powerMonitor?.on?.("suspend", onSuspend);
        powerMonitor?.on?.("resume", onResume);
        powerMonitor?.on?.("lock-screen", onLockScreen);
        powerMonitor?.on?.("unlock-screen", onUnlockScreen);
      } catch {
        // ignore if powerMonitor unavailable before app ready
      }
      connectSse();
    },
    destroyAll() {
      stopped = true;
      try {
        powerMonitor?.removeListener?.("suspend", onSuspend);
        powerMonitor?.removeListener?.("resume", onResume);
        powerMonitor?.removeListener?.("lock-screen", onLockScreen);
        powerMonitor?.removeListener?.("unlock-screen", onUnlockScreen);
      } catch {
        // ignore
      }
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (activeSseReq) {
        try {
          activeSseReq.destroy();
        } catch {
          // ignore
        }
        activeSseReq = null;
      }
      for (const appId of Array.from(pool.keys())) {
        closePoolEntry(appId);
      }
    },
  };
}
