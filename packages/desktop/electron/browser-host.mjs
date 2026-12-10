import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { BrowserWindow, WebContentsView, screen, session, shell } from "electron";

const execFileAsync = promisify(execFile);

export const PROFILES_STORE_PATH = path.join(os.homedir(), ".3pace", "browser-profiles.json");
const SAFE_PROFILE_ID_RE = /^[a-zA-Z0-9_-]{1,40}$/;
const DEFAULT_PROFILE_ID = "default";
const DEFAULT_PROFILE_NAME = "默认";
const DEFAULT_ROOM_ID = "default";
const DEFAULT_VIEWPORT_WIDTH = 1280;
const DEFAULT_VIEWPORT_HEIGHT = 800;

const ELECTRON_KEY_MAP = {
  enter: { keyCode: "Return", charCode: "\r" },
  return: { keyCode: "Return", charCode: "\r" },
  backspace: { keyCode: "Backspace" },
  delete: { keyCode: "Delete" },
  tab: { keyCode: "Tab" },
  escape: { keyCode: "Escape" },
  esc: { keyCode: "Escape" },
  arrowup: { keyCode: "Up" },
  up: { keyCode: "Up" },
  arrowdown: { keyCode: "Down" },
  down: { keyCode: "Down" },
  arrowleft: { keyCode: "Left" },
  left: { keyCode: "Left" },
  arrowright: { keyCode: "Right" },
  right: { keyCode: "Right" },
  space: { keyCode: "Space", charCode: " " },
  " ": { keyCode: "Space", charCode: " " },
  home: { keyCode: "Home" },
  end: { keyCode: "End" },
  pageup: { keyCode: "PageUp" },
  pagedown: { keyCode: "PageDown" },
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function sanitizeProfileId(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!SAFE_PROFILE_ID_RE.test(trimmed)) return null;
  return trimmed;
}

function normalizeRoomId(raw) {
  if (typeof raw !== "string") return DEFAULT_ROOM_ID;
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_ROOM_ID;
  return trimmed.slice(0, 128);
}

function normalizeBotName(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, 80) : null;
}

export function validateBrowserUrl(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) {
    return { ok: false, error: "URL 不能为空" };
  }
  let parsed;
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

export const GOOGLE_AUTH_FIREFOX_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0";

function stripElectronUserAgent(rawUa) {
  const cleaned = String(rawUa || "")
    .replace(/\s*Electron\/[^\s]+/gi, "")
    .replace(/\s*3pace\/[^\s]+/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return (
    cleaned ||
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"
  );
}

/** @type {Set<string>} */
const globallyConfiguredBrowserPartitions = new Set();
/** @type {Map<string, string>} */
const globallyConfiguredPartitionUAs = new Map();

function isGoogleAccountsHost(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl) return false;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === "accounts.google.com" || host.endsWith(".accounts.google.com");
  } catch {
    return false;
  }
}

export function configureBrowserPartitionSession(partition) {
  const normalized =
    typeof partition === "string" && partition.trim() ? partition.trim() : `persist:browser-${DEFAULT_PROFILE_ID}`;
  const ses = session.fromPartition(normalized);
  if (!globallyConfiguredBrowserPartitions.has(normalized)) {
    globallyConfiguredBrowserPartitions.add(normalized);
    const cleanUa = stripElectronUserAgent(ses.getUserAgent());
    ses.setUserAgent(cleanUa);
    globallyConfiguredPartitionUAs.set(normalized, cleanUa);

    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = { ...details.requestHeaders };
      if (isGoogleAccountsHost(details.url)) {
        for (const key of Object.keys(headers)) {
          if (/^sec-ch-ua/i.test(key) || /^x-requested-with$/i.test(key) || /^user-agent$/i.test(key)) {
            delete headers[key];
          }
        }
        headers["User-Agent"] = GOOGLE_AUTH_FIREFOX_UA;
      } else {
        for (const key of Object.keys(headers)) {
          if (/^user-agent$/i.test(key) && typeof headers[key] === "string" && /Electron\/|3pace\//i.test(headers[key])) {
            headers[key] = stripElectronUserAgent(headers[key]);
          }
        }
      }
      callback({ requestHeaders: headers });
    });
  }
  return {
    partition: normalized,
    session: ses,
    userAgent: globallyConfiguredPartitionUAs.get(normalized) || stripElectronUserAgent(ses.getUserAgent()),
  };
}

function createDefaultStore() {
  return {
    profiles: [
      {
        id: DEFAULT_PROFILE_ID,
        name: DEFAULT_PROFILE_NAME,
        builtIn: true,
        createdAt: Date.now(),
      },
    ],
    roomProfiles: {},
  };
}

function normalizeProfileStore(parsed) {
  const seen = new Set();
  const profiles = [];
  let hasDefault = false;

  if (Array.isArray(parsed?.profiles)) {
    for (const item of parsed.profiles) {
      if (!item || typeof item !== "object") continue;
      const id = sanitizeProfileId(item.id);
      if (!id || seen.has(id)) continue;
      const rawName = typeof item.name === "string" ? item.name.trim() : "";
      const name = rawName ? rawName.slice(0, 40) : id === DEFAULT_PROFILE_ID ? DEFAULT_PROFILE_NAME : id;
      const builtIn = id === DEFAULT_PROFILE_ID ? true : Boolean(item.builtIn);
      const createdAt =
        typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : undefined;
      if (id === DEFAULT_PROFILE_ID) hasDefault = true;
      seen.add(id);
      profiles.push({
        id,
        name,
        ...(builtIn ? { builtIn: true } : {}),
        ...(createdAt !== undefined ? { createdAt } : {}),
      });
    }
  }

  if (!hasDefault) {
    profiles.unshift({
      id: DEFAULT_PROFILE_ID,
      name: DEFAULT_PROFILE_NAME,
      builtIn: true,
      createdAt: Date.now(),
    });
    seen.add(DEFAULT_PROFILE_ID);
  } else {
    // Ensure default profile is always first
    const idx = profiles.findIndex((p) => p.id === DEFAULT_PROFILE_ID);
    if (idx > 0) {
      const [def] = profiles.splice(idx, 1);
      profiles.unshift(def);
    }
  }

  const roomProfiles = {};
  if (parsed?.roomProfiles && typeof parsed.roomProfiles === "object" && !Array.isArray(parsed.roomProfiles)) {
    for (const [k, v] of Object.entries(parsed.roomProfiles)) {
      const roomId = normalizeRoomId(k);
      const profileId = sanitizeProfileId(v);
      if (profileId && seen.has(profileId)) {
        roomProfiles[roomId] = profileId;
      }
    }
  }

  return { profiles, roomProfiles };
}

function loadProfileStore(storePath = PROFILES_STORE_PATH) {
  try {
    if (!fs.existsSync(storePath)) {
      return createDefaultStore();
    }
    const raw = fs.readFileSync(storePath, "utf8");
    const parsed = JSON.parse(raw);
    return normalizeProfileStore(parsed);
  } catch {
    return createDefaultStore();
  }
}

function saveProfileStore(store, storePath = PROFILES_STORE_PATH) {
  const dir = path.dirname(storePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${storePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  const content = `${JSON.stringify(store, null, 2)}\n`;
  try {
    fs.writeFileSync(tmpPath, content, "utf8");
    fs.renameSync(tmpPath, storePath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
}

function generateProfileIdFromName(name, existingIds) {
  const asciiSlug = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);

  if (asciiSlug && SAFE_PROFILE_ID_RE.test(asciiSlug) && !existingIds.has(asciiSlug)) {
    return asciiSlug;
  }

  const base = asciiSlug ? asciiSlug.slice(0, 24) : "profile";
  for (let attempt = 0; attempt < 16; attempt++) {
    const candidate = `${base}-${crypto.randomBytes(3).toString("hex")}`;
    if (SAFE_PROFILE_ID_RE.test(candidate) && !existingIds.has(candidate)) {
      return candidate;
    }
  }
  return `p-${Date.now().toString(36)}-${crypto.randomBytes(2).toString("hex")}`;
}

function formatWindowTitle(profileName, pageTitle, url) {
  const label = (pageTitle || "").trim() || (url && url !== "about:blank" ? url : "新标签页");
  return `3pace 浏览器 · ${profileName} — ${label}`;
}

export function isBrowserHostWindow(win) {
  return Boolean(win && win.__threePaceBrowserHost === true);
}

export function createBrowserHost({
  getMainWindow = () => null,
  isQuitting = () => false,
  storePath = PROFILES_STORE_PATH,
} = {}) {
  let profileStore = loadProfileStore(storePath);
  /** @type {Map<string, any>} */
  const rooms = new Map();
  /** @type {Set<string>} */
  const configuredPartitions = new Set();
  /** @type {Map<string, string>} */
  const partitionUserAgents = new Map();
  let tabSeq = 1;
  /** @type {{ roomId: string | null, bounds: { x: number, y: number, width: number, height: number } | null, attachedView: any }} */
  let splitState = { roomId: null, bounds: null, attachedView: null };

  function persistProfiles() {
    try {
      saveProfileStore(profileStore, storePath);
    } catch (err) {
      console.warn("[3pace:browser-host] failed to persist profiles:", err instanceof Error ? err.message : String(err));
    }
  }

  function getProfileById(profileId) {
    return profileStore.profiles.find((p) => p.id === profileId) || profileStore.profiles[0];
  }

  function getRoomProfileId(roomId) {
    const mapped = profileStore.roomProfiles[roomId];
    if (mapped && profileStore.profiles.some((p) => p.id === mapped)) {
      return mapped;
    }
    return DEFAULT_PROFILE_ID;
  }

  function configurePartition(profileId) {
    const safeId = sanitizeProfileId(profileId) || DEFAULT_PROFILE_ID;
    const partition = `persist:browser-${safeId}`;
    const configured = configureBrowserPartitionSession(partition);
    configuredPartitions.add(partition);
    partitionUserAgents.set(partition, configured.userAgent);
    return configured;
  }

  function getRoomContentBounds(room) {
    if (room?.splitAttached && splitState.roomId === room.roomId && splitState.bounds) {
      return {
        width: Math.round(splitState.bounds.width),
        height: Math.round(splitState.bounds.height),
      };
    }
    if (room?.win && !room.win.isDestroyed()) {
      const b = room.win.getContentBounds();
      if (b && b.width > 0 && b.height > 0) {
        return { width: Math.round(b.width), height: Math.round(b.height) };
      }
    }
    return { width: DEFAULT_VIEWPORT_WIDTH, height: DEFAULT_VIEWPORT_HEIGHT };
  }

  function getActiveTab(room) {
    if (!room || !Array.isArray(room.tabs) || room.tabs.length === 0) return null;
    if (room.activeTabId) {
      const found = room.tabs.find((t) => t.id === room.activeTabId);
      if (found && !found.view.webContents.isDestroyed()) return found;
    }
    const fallback = room.tabs.find((t) => !t.view.webContents.isDestroyed()) || null;
    room.activeTabId = fallback ? fallback.id : null;
    return fallback;
  }

  function updateRoomWindowTitle(room) {
    if (!room || !room.win || room.win.isDestroyed()) return;
    const profile = getProfileById(room.profileId);
    const activeTab = getActiveTab(room);
    const title = formatWindowTitle(profile?.name || DEFAULT_PROFILE_NAME, activeTab?.title || "", activeTab?.url || "");
    try {
      room.win.setTitle(title);
    } catch {
      // ignore
    }
  }

  function syncActiveViewBounds(room) {
    if (!room || !room.win || room.win.isDestroyed()) return;
    const activeTab = getActiveTab(room);
    if (!activeTab || activeTab.view.webContents.isDestroyed()) return;
    const { width, height } = getRoomContentBounds(room);
    try {
      activeTab.view.setBounds({ x: 0, y: 0, width, height });
    } catch {
      // ignore
    }
  }

  function removeViewFromMainWindow(view) {
    if (!view) return;
    const mainWin = typeof getMainWindow === "function" ? getMainWindow() : null;
    if (mainWin && !mainWin.isDestroyed()) {
      try {
        mainWin.contentView.removeChildView(view);
      } catch {
        // ignore if already removed
      }
    }
  }

  function syncSplitActiveView(room) {
    if (!room || !room.splitAttached || splitState.roomId !== room.roomId) return;
    const mainWin = typeof getMainWindow === "function" ? getMainWindow() : null;
    if (!mainWin || mainWin.isDestroyed()) {
      room.splitAttached = false;
      splitState = { roomId: null, bounds: null, attachedView: null };
      if (room.win && !room.win.isDestroyed()) {
        attachActiveTabView(room);
      }
      return;
    }

    const activeTab = getActiveTab(room);
    const nextView = activeTab && !activeTab.view.webContents.isDestroyed() ? activeTab.view : null;

    if (splitState.attachedView && splitState.attachedView !== nextView) {
      removeViewFromMainWindow(splitState.attachedView);
      splitState.attachedView = null;
    }

    if (nextView) {
      if (room.win && !room.win.isDestroyed() && room.attachedView === nextView) {
        try {
          room.win.contentView.removeChildView(nextView);
        } catch {
          // ignore if already removed
        }
        room.attachedView = null;
      }

      if (splitState.attachedView !== nextView) {
        try {
          mainWin.contentView.addChildView(nextView);
          splitState.attachedView = nextView;
        } catch (err) {
          console.warn(
            "[3pace:browser-host] failed to attach split WebContentsView:",
            err instanceof Error ? err.message : String(err),
          );
        }
      }

      if (splitState.bounds) {
        try {
          nextView.setBounds(splitState.bounds);
        } catch {
          // ignore
        }
      }
    }

    updateRoomWindowTitle(room);
  }

  function attachActiveTabView(room) {
    if (!room || !room.win || room.win.isDestroyed()) return;
    if (room.splitAttached && splitState.roomId === room.roomId) {
      syncSplitActiveView(room);
      return;
    }
    const activeTab = getActiveTab(room);
    const nextView = activeTab ? activeTab.view : null;

    if (room.attachedView && room.attachedView !== nextView) {
      try {
        room.win.contentView.removeChildView(room.attachedView);
      } catch {
        // ignore if already removed
      }
      room.attachedView = null;
    }

    if (nextView && room.attachedView !== nextView) {
      try {
        room.win.contentView.addChildView(nextView);
        room.attachedView = nextView;
      } catch (err) {
        console.warn("[3pace:browser-host] failed to attach WebContentsView:", err instanceof Error ? err.message : String(err));
      }
    }

    syncActiveViewBounds(room);
    updateRoomWindowTitle(room);
  }

  function destroyTabView(room, tab) {
    if (!tab) return;
    if (splitState.attachedView === tab.view) {
      removeViewFromMainWindow(tab.view);
      splitState.attachedView = null;
    }
    if (room?.win && !room.win.isDestroyed() && room.attachedView === tab.view) {
      try {
        room.win.contentView.removeChildView(tab.view);
      } catch {
        // ignore
      }
      room.attachedView = null;
    }
    try {
      const wc = tab.view?.webContents;
      if (wc && !wc.isDestroyed()) {
        if (typeof wc.close === "function") {
          wc.close({ waitForBeforeUnload: false });
        } else if (typeof wc.destroy === "function") {
          wc.destroy();
        }
      }
    } catch {
      // ignore
    }
  }

  async function waitForTabLoad(tab, url, timeoutMs = 4500) {
    const wc = tab?.view?.webContents;
    if (!wc || wc.isDestroyed()) return;

    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        wc.removeListener("did-finish-load", onDone);
        wc.removeListener("did-stop-loading", onDone);
        wc.removeListener("did-fail-load", onFail);
        wc.removeListener("destroyed", onDone);
        resolve();
      };
      const onDone = () => done();
      const onFail = (_event, errorCode) => {
        // ERR_ABORTED (-3) often happens on redirects; let subsequent load settle or time out
        if (errorCode === -3) return;
        done();
      };
      const timer = setTimeout(done, timeoutMs);
      if (typeof timer.unref === "function") timer.unref();

      wc.on("did-finish-load", onDone);
      wc.on("did-stop-loading", onDone);
      wc.on("did-fail-load", onFail);
      wc.once("destroyed", onDone);

      wc.loadURL(url).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes("ERR_ABORTED")) {
          done();
        }
      });
    });

    if (!wc.isDestroyed()) {
      try {
        const currentUrl = wc.getURL();
        const currentTitle = wc.getTitle();
        if (currentUrl) tab.url = currentUrl;
        if (currentTitle) tab.title = currentTitle;
      } catch {
        // ignore
      }
    }
  }

  function createTabInRoom(room, { url = "about:blank", activate = true, botName = null } = {}) {
    const { partition, userAgent } = configurePartition(room.profileId);
    const view = new WebContentsView({
      webPreferences: {
        partition,
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        sandbox: true,
      },
    });

    const wc = view.webContents;
    try {
      wc.setUserAgent(userAgent);
    } catch {
      // ignore
    }

    const tab = {
      id: `tab-${tabSeq++}`,
      view,
      url: url || "about:blank",
      title: "",
      botName: normalizeBotName(botName),
      consoleLogs: [],
    };

    const CONSOLE_LEVEL_NAMES = ["verbose", "info", "warning", "error"];
    wc.on("console-message", (eventOrLegacy, legacyLevel, legacyMessage, legacyLine, legacySourceId) => {
      try {
        let level;
        let message;
        let line;
        let sourceId;
        if (eventOrLegacy && typeof eventOrLegacy === "object" && typeof eventOrLegacy.message === "string") {
          level = typeof eventOrLegacy.level === "string"
            ? eventOrLegacy.level
            : (CONSOLE_LEVEL_NAMES[Number(eventOrLegacy.level)] ?? String(eventOrLegacy.level ?? "info"));
          message = eventOrLegacy.message;
          line = Number.isFinite(Number(eventOrLegacy.lineNumber)) ? Number(eventOrLegacy.lineNumber) : undefined;
          sourceId = typeof eventOrLegacy.sourceId === "string" ? eventOrLegacy.sourceId : undefined;
        } else {
          level = CONSOLE_LEVEL_NAMES[Number(legacyLevel)] ?? String(legacyLevel ?? "info");
          message = String(legacyMessage ?? "");
          line = Number.isFinite(Number(legacyLine)) ? Number(legacyLine) : undefined;
          sourceId = typeof legacySourceId === "string" ? legacySourceId : undefined;
        }
        tab.consoleLogs.push({
          level,
          message: String(message).slice(0, 1000),
          ...(line !== undefined ? { line } : {}),
          ...(sourceId ? { sourceId: sourceId.slice(0, 200) } : {}),
          at: Date.now(),
        });
        if (tab.consoleLogs.length > 30) {
          tab.consoleLogs.splice(0, tab.consoleLogs.length - 30);
        }
      } catch {
        // ignore console capture errors
      }
    });

    const refreshMeta = () => {
      if (wc.isDestroyed()) return;
      try {
        const currentUrl = wc.getURL();
        const currentTitle = wc.getTitle();
        if (currentUrl) tab.url = currentUrl;
        if (typeof currentTitle === "string") tab.title = currentTitle;
      } catch {
        // ignore
      }
      if (room.activeTabId === tab.id) {
        updateRoomWindowTitle(room);
      }
    };

    wc.on("page-title-updated", (_event, title) => {
      if (typeof title === "string") tab.title = title;
      if (room.activeTabId === tab.id) {
        updateRoomWindowTitle(room);
      }
    });

    wc.on("did-navigate", (_event, navUrl) => {
      if (typeof navUrl === "string" && navUrl) tab.url = navUrl;
      refreshMeta();
    });

    wc.on("did-navigate-in-page", (_event, navUrl) => {
      if (typeof navUrl === "string" && navUrl) tab.url = navUrl;
      refreshMeta();
    });

    wc.on("did-finish-load", refreshMeta);

    // Prevent uncontrolled popup Electron windows: open http(s) popups as a new tab in the same room
    wc.setWindowOpenHandler(({ url: popupUrl }) => {
      const check = validateBrowserUrl(popupUrl);
      if (check.ok && room.win && !room.win.isDestroyed()) {
        const nextTab = createTabInRoom(room, {
          url: check.url,
          activate: true,
          botName: tab.botName,
        });
        void waitForTabLoad(nextTab, check.url, 4500);
      }
      return { action: "deny" };
    });

    // Block non-http(s) navigations (e.g. file://, javascript:, data:, chrome://)
    wc.on("will-navigate", (event, targetUrl) => {
      if (!targetUrl || targetUrl === "about:blank") return;
      const check = validateBrowserUrl(targetUrl);
      if (!check.ok) {
        event.preventDefault();
      }
    });

    // Block non-http(s) server/meta redirects as well
    wc.on("will-redirect", (event, targetUrl) => {
      if (!targetUrl || targetUrl === "about:blank") return;
      if (!validateBrowserUrl(targetUrl).ok) {
        event.preventDefault();
      }
    });

    // Never allow nested <webview> tags inside room browser views
    wc.on("will-attach-webview", (event) => {
      event.preventDefault();
    });

    room.tabs.push(tab);
    if (activate || !room.activeTabId) {
      room.activeTabId = tab.id;
      attachActiveTabView(room);
    }

    return tab;
  }

  function ensureRoom(rawRoomId, { profileId: requestedProfileId } = {}) {
    const roomId = normalizeRoomId(rawRoomId);
    let room = rooms.get(roomId);
    if (room && room.win && !room.win.isDestroyed()) {
      return room;
    }

    const effectiveProfileId =
      requestedProfileId && profileStore.profiles.some((p) => p.id === requestedProfileId)
        ? requestedProfileId
        : getRoomProfileId(roomId);

    const { partition } = configurePartition(effectiveProfileId);
    const profile = getProfileById(effectiveProfileId);

    const win = new BrowserWindow({
      show: false,
      paintWhenInitiallyHidden: true,
      useContentSize: true,
      width: DEFAULT_VIEWPORT_WIDTH,
      height: DEFAULT_VIEWPORT_HEIGHT,
      minWidth: 480,
      minHeight: 360,
      backgroundColor: "#ffffff",
      title: formatWindowTitle(profile?.name || DEFAULT_PROFILE_NAME, "", ""),
      webPreferences: {
        partition,
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        sandbox: true,
      },
    });

    // Tag window explicitly so main.mjs never mistakes it for the main 3pace window
    win.__threePaceBrowserHost = true;
    win.__threePaceBrowserRoomId = roomId;

    room = {
      roomId,
      profileId: effectiveProfileId,
      win,
      tabs: [],
      activeTabId: null,
      attachedView: null,
      detached: false,
      splitAttached: false,
      activeBotName: null,
      lastScreenshotSize: null,
      closing: false,
    };

    win.on("resize", () => {
      syncActiveViewBounds(room);
    });

    // Close-to-Background: clicking red close button hides window without destroying session or bot automation
    win.on("close", (event) => {
      if (room.closing || isQuitting()) {
        return;
      }
      event.preventDefault();
      try {
        win.hide();
      } catch {
        // ignore
      }
      room.detached = false;
    });

    win.on("closed", () => {
      if (room.splitAttached || splitState.roomId === roomId) {
        removeViewFromMainWindow(splitState.attachedView);
        splitState = { roomId: null, bounds: null, attachedView: null };
        room.splitAttached = false;
      }
      const current = rooms.get(roomId);
      if (current === room) {
        rooms.delete(roomId);
      }
      for (const tab of room.tabs) {
        try {
          const wc = tab.view?.webContents;
          if (wc && !wc.isDestroyed()) {
            wc.close?.({ waitForBeforeUnload: false });
          }
        } catch {
          // ignore
        }
      }
      room.tabs = [];
      room.attachedView = null;
      room.detached = false;
    });

    rooms.set(roomId, room);
    return room;
  }

  function buildStatus(rawRoomId, extra = {}) {
    const roomId = normalizeRoomId(rawRoomId);
    const room = rooms.get(roomId);
    const running = Boolean(room && room.win && !room.win.isDestroyed() && room.tabs.length > 0);
    const profileId = room ? room.profileId : getRoomProfileId(roomId);
    const activeTab = running ? getActiveTab(room) : null;

    const tabs = running
      ? room.tabs
          .filter((t) => !t.view.webContents.isDestroyed())
          .map((t) => {
            let liveUrl = t.url;
            let liveTitle = t.title;
            try {
              const u = t.view.webContents.getURL();
              const ti = t.view.webContents.getTitle();
              if (u) liveUrl = u;
              if (typeof ti === "string" && ti) liveTitle = ti;
            } catch {
              // keep cached
            }
            return {
              id: t.id,
              title: liveTitle || liveUrl || "新标签页",
              url: liveUrl || "about:blank",
              active: Boolean(activeTab && t.id === activeTab.id),
              botName: t.botName ?? null,
            };
          })
      : [];

    const activeInfo = tabs.find((t) => t.active) || tabs[0] || null;

    return {
      ok: true,
      running,
      url: activeInfo?.url || "",
      title: activeInfo?.title || "",
      tabs,
      roomId,
      profileId,
      profiles: profileStore.profiles.map((p) => ({ ...p })),
      detached: running ? Boolean(room.detached) : false,
      splitAttached: running ? Boolean(room.splitAttached) : false,
      activeBotName: running ? (room.activeBotName ?? null) : null,
      backend: "electron",
      ...extra,
    };
  }

  function resolveTargetTab(room, { tabId, botName } = {}) {
    const normalizedBot = normalizeBotName(botName);

    if (typeof tabId === "string" && tabId.trim()) {
      const explicit = room.tabs.find((t) => t.id === tabId.trim() && !t.view.webContents.isDestroyed());
      if (explicit) {
        if (normalizedBot) {
          explicit.botName = normalizedBot;
          room.activeBotName = normalizedBot;
        }
        room.activeTabId = explicit.id;
        attachActiveTabView(room);
        return explicit;
      }
    }

    const activeTab = getActiveTab(room);

    if (normalizedBot) {
      room.activeBotName = normalizedBot;

      if (!activeTab) {
        return createTabInRoom(room, { activate: true, botName: normalizedBot });
      }

      // Concurrent Multi-Bot Tab Safety: if another Bot owns the current tab, reuse or create a tab for this Bot
      if (activeTab.botName && activeTab.botName !== normalizedBot) {
        const ownTab = room.tabs.find(
          (t) => t.botName === normalizedBot && !t.view.webContents.isDestroyed(),
        );
        if (ownTab) {
          room.activeTabId = ownTab.id;
          attachActiveTabView(room);
          return ownTab;
        }
        return createTabInRoom(room, { activate: true, botName: normalizedBot });
      }

      activeTab.botName = normalizedBot;
      return activeTab;
    }

    if (activeTab) {
      return activeTab;
    }

    return createTabInRoom(room, { activate: true });
  }

  function positionAndShowDetachedWindow(room) {
    if (!room || !room.win || room.win.isDestroyed()) return;
    const mainWin = typeof getMainWindow === "function" ? getMainWindow() : null;
    const mainBounds = mainWin && !mainWin.isDestroyed() ? mainWin.getBounds() : null;
    const display = mainBounds ? screen.getDisplayMatching(mainBounds) : screen.getPrimaryDisplay();
    const workArea = display.workArea;

    const width = Math.min(920, Math.max(680, Math.floor(workArea.width * 0.45)));
    const height = mainBounds
      ? Math.min(mainBounds.height, workArea.height)
      : Math.min(860, workArea.height);
    const y = mainBounds
      ? Math.max(workArea.y, Math.min(mainBounds.y, workArea.y + workArea.height - height))
      : workArea.y + Math.max(0, Math.floor((workArea.height - height) / 2));

    let x;
    if (mainBounds) {
      const preferredX = mainBounds.x + mainBounds.width + 8;
      if (preferredX + width <= workArea.x + workArea.width) {
        x = preferredX;
      } else {
        x = Math.max(workArea.x, workArea.x + workArea.width - width);
      }
    } else {
      x = Math.max(workArea.x, workArea.x + workArea.width - width);
    }

    room.win.setIgnoreMouseEvents(false);
    room.win.setOpacity(1);
    room.win.setBounds({
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height),
    });
    attachActiveTabView(room);
    updateRoomWindowTitle(room);
    if (room.win.isMinimized()) {
      room.win.restore();
    }
    room.win.show();
    room.win.focus();
    room.detached = true;
  }

  async function switchRoomProfile(rawRoomId, rawProfileId) {
    const roomId = normalizeRoomId(rawRoomId);
    const safeId = sanitizeProfileId(rawProfileId);
    if (!safeId) {
      return {
        ...buildStatus(roomId),
        ok: false,
        status: 400,
        error: "无效的 profileId（仅支持字母、数字、下划线和连字符，长度 1-40）",
      };
    }
    if (!profileStore.profiles.some((p) => p.id === safeId)) {
      return {
        ...buildStatus(roomId),
        ok: false,
        status: 400,
        error: `未找到登录档案: ${safeId}`,
      };
    }

    profileStore.roomProfiles[roomId] = safeId;
    persistProfiles();

    const room = rooms.get(roomId);
    if (!room || !room.win || room.win.isDestroyed()) {
      return buildStatus(roomId);
    }

    if (room.profileId === safeId) {
      updateRoomWindowTitle(room);
      return buildStatus(roomId);
    }

    // Snapshot existing tabs, destroy old views, and recreate them in the new isolated partition
    const snapshot = room.tabs.map((t) => {
      let url = t.url;
      try {
        if (!t.view.webContents.isDestroyed()) {
          url = t.view.webContents.getURL() || url;
        }
      } catch {
        // ignore
      }
      return {
        url,
        botName: t.botName,
        active: t.id === room.activeTabId,
      };
    });

    for (const oldTab of room.tabs) {
      destroyTabView(room, oldTab);
    }
    room.tabs = [];
    room.activeTabId = null;
    room.attachedView = null;
    room.profileId = safeId;

    configurePartition(safeId);

    const targets = snapshot.length > 0 ? snapshot : [{ url: "about:blank", botName: null, active: true }];
    let activeRecreated = null;
    let activeTargetUrl = null;

    for (const item of targets) {
      const check = item.url && item.url !== "about:blank" ? validateBrowserUrl(item.url) : null;
      const validUrl = check?.ok ? check.url : "about:blank";
      const tab = createTabInRoom(room, {
        url: validUrl,
        activate: item.active,
        botName: item.botName,
      });
      if (item.active) {
        activeRecreated = tab;
        activeTargetUrl = validUrl;
      } else if (validUrl !== "about:blank") {
        void waitForTabLoad(tab, validUrl, 4500);
      }
    }

    if (!activeRecreated && room.tabs.length > 0) {
      activeRecreated = room.tabs[0];
      room.activeTabId = activeRecreated.id;
      activeTargetUrl = activeRecreated.url;
    }

    attachActiveTabView(room);

    if (activeRecreated && activeTargetUrl && activeTargetUrl !== "about:blank") {
      await waitForTabLoad(activeRecreated, activeTargetUrl, 4500);
    }

    updateRoomWindowTitle(room);
    return buildStatus(roomId);
  }

  function listProfiles(rawRoomId) {
    const roomId = normalizeRoomId(rawRoomId);
    const room = rooms.get(roomId);
    const profileId = room ? room.profileId : getRoomProfileId(roomId);
    return {
      ok: true,
      profiles: profileStore.profiles.map((p) => ({ ...p })),
      roomProfiles: { ...profileStore.roomProfiles },
      roomId,
      profileId,
    };
  }

  async function createProfile(payload = {}) {
    const rawName =
      typeof payload?.profileName === "string"
        ? payload.profileName
        : typeof payload?.name === "string"
          ? payload.name
          : "";
    const trimmedName = rawName.trim();
    if (!trimmedName || trimmedName.length > 40) {
      return {
        ok: false,
        status: 400,
        error: "档案名称需为 1 到 40 个字符",
      };
    }

    const existingIds = new Set(profileStore.profiles.map((p) => p.id));
    const rawRequestedId =
      typeof payload?.profileId === "string"
        ? payload.profileId
        : typeof payload?.id === "string"
          ? payload.id
          : "";

    let profileId;
    if (rawRequestedId.trim()) {
      const sanitized = sanitizeProfileId(rawRequestedId);
      if (!sanitized) {
        return {
          ok: false,
          status: 400,
          error: "profileId 仅支持字母、数字、下划线和连字符（长度 1-40）",
        };
      }
      if (existingIds.has(sanitized)) {
        return {
          ok: false,
          status: 400,
          error: `登录档案已存在: ${sanitized}`,
        };
      }
      profileId = sanitized;
    } else {
      profileId = generateProfileIdFromName(trimmedName, existingIds);
    }

    const created = {
      id: profileId,
      name: trimmedName,
      builtIn: false,
      createdAt: Date.now(),
    };
    profileStore.profiles.push(created);
    persistProfiles();

    const hasRoomId = typeof payload?.roomId === "string" && payload.roomId.trim().length > 0;
    const roomId = normalizeRoomId(payload?.roomId);
    const shouldActivate = hasRoomId && payload?.activate !== false;
    if (shouldActivate) {
      await switchRoomProfile(roomId, created.id);
    }
    const activeProfileId = shouldActivate
      ? created.id
      : (rooms.get(roomId)?.profileId ?? getRoomProfileId(roomId));

    return {
      ok: true,
      profile: { ...created },
      profiles: profileStore.profiles.map((p) => ({ ...p })),
      roomProfiles: { ...profileStore.roomProfiles },
      roomId,
      profileId: activeProfileId,
    };
  }

  async function launch(payload = {}) {
    const roomId = normalizeRoomId(payload?.roomId);
    const botName = normalizeBotName(payload?.botName);

    if (typeof payload?.profileId === "string" && payload.profileId.trim()) {
      const switchRes = await switchRoomProfile(roomId, payload.profileId);
      if (!switchRes.ok) return switchRes;
    }

    let validatedUrl = null;
    if (typeof payload?.url === "string" && payload.url.trim()) {
      const check = validateBrowserUrl(payload.url);
      if (!check.ok) {
        return {
          ...buildStatus(roomId),
          ok: false,
          status: 400,
          error: check.error,
        };
      }
      validatedUrl = check.url;
    }

    const room = ensureRoom(roomId);
    const tab = resolveTargetTab(room, { tabId: payload?.tabId, botName });
    if (validatedUrl) {
      await waitForTabLoad(tab, validatedUrl, 4500);
    } else if (tab.url === "about:blank" && !tab.view.webContents.getURL()) {
      try {
        await tab.view.webContents.loadURL("about:blank");
      } catch {
        // ignore
      }
    }

    attachActiveTabView(room);

    // Default state is hidden background (show: false); only show if explicitly requested
    if (payload?.detached === true) {
      positionAndShowDetachedWindow(room);
    }

    return buildStatus(roomId);
  }

  async function navigate(payload = {}) {
    const roomId = normalizeRoomId(payload?.roomId);
    const check = validateBrowserUrl(payload?.url);
    if (!check.ok) {
      return {
        ...buildStatus(roomId),
        ok: false,
        status: 400,
        error: check.error,
      };
    }

    if (typeof payload?.profileId === "string" && payload.profileId.trim()) {
      const switchRes = await switchRoomProfile(roomId, payload.profileId);
      if (!switchRes.ok) return switchRes;
    }

    const room = ensureRoom(roomId);
    const tab = resolveTargetTab(room, {
      tabId: payload?.tabId,
      botName: payload?.botName,
    });
    await waitForTabLoad(tab, check.url, 4500);
    attachActiveTabView(room);

    return buildStatus(roomId);
  }

  async function captureScreenshot(rawRoomId, options = {}) {
    const roomId = normalizeRoomId(rawRoomId);
    const room = rooms.get(roomId);
    const activeTab = room && room.win && !room.win.isDestroyed() ? getActiveTab(room) : null;

    if (!room || !activeTab || activeTab.view.webContents.isDestroyed()) {
      return {
        ok: false,
        status: 400,
        roomId,
        profileId: room ? room.profileId : getRoomProfileId(roomId),
        detached: false,
        activeBotName: room?.activeBotName ?? null,
        error: "当前房间浏览器尚未启动",
      };
    }

    try {
      attachActiveTabView(room);
      const wc = activeTab.view.webContents;
      const format = options?.format === "png" ? "png" : "jpeg";
      const parsedQuality = Number(options?.quality);
      const quality = Number.isFinite(parsedQuality)
        ? Math.max(30, Math.min(95, Math.round(parsedQuality)))
        : 72;

      const isFrameEmpty = (img) => {
        if (!img || img.isEmpty()) return true;
        const sz = typeof img.getSize === "function" ? img.getSize() : null;
        return Boolean(sz && (sz.width === 0 || sz.height === 0));
      };

      const captureViaCdp = async () => {
        const dbg = wc.debugger;
        if (!dbg) return null;
        if (!dbg.isAttached()) {
          dbg.attach("1.3");
        }
        const res = await dbg.sendCommand("Page.captureScreenshot", {
          format,
          ...(format === "jpeg" ? { quality } : {}),
          fromSurface: true,
        });
        if (!res || typeof res.data !== "string" || res.data.length < 64) {
          return null;
        }
        return Buffer.from(res.data, "base64");
      };

      const captureViaPage = async () => {
        try {
          const img = await wc.capturePage();
          if (isFrameEmpty(img)) return null;
          return {
            buf: format === "png" ? img.toPNG() : img.toJPEG(quality),
            size: img.getSize(),
          };
        } catch {
          return null;
        }
      };

      let buf = null;
      let imgSize = null;

      if (room.detached || room.splitAttached) {
        const pageShot = await captureViaPage();
        if (pageShot) {
          buf = pageShot.buf;
          imgSize = pageShot.size;
        }
      }

      if (!buf) {
        try {
          buf = await captureViaCdp();
        } catch {
          buf = null;
        }
      }

      if (!buf && !room.detached && !room.splitAttached && room.win && !room.win.isDestroyed()) {
        // On macOS, a never-shown or hidden BrowserWindow may lack a WindowServer surface.
        // Realize it invisibly (opacity=0, click-through, showInactive) without stealing focus or flashing.
        try {
          room.win.setIgnoreMouseEvents(true);
          room.win.setOpacity(0);
          room.win.showInactive();
          attachActiveTabView(room);
          try {
            wc.invalidate();
          } catch {
            // ignore
          }
          await sleep(160);
          const pageShot = await captureViaPage();
          if (pageShot) {
            buf = pageShot.buf;
            imgSize = pageShot.size;
          } else {
            try {
              buf = await captureViaCdp();
            } catch {
              buf = null;
            }
          }
        } finally {
          if (!room.detached && room.win && !room.win.isDestroyed()) {
            try {
              room.win.hide();
              room.win.setOpacity(1);
              room.win.setIgnoreMouseEvents(false);
            } catch {
              // ignore
            }
          }
        }
      }

      if (!buf || buf.length === 0) {
        return {
          ok: false,
          status: 500,
          roomId,
          profileId: room.profileId,
          detached: room.detached,
          activeBotName: room.activeBotName,
          error: "页面尚未完成首帧渲染",
        };
      }

      const contentBounds = getRoomContentBounds(room);
      const width = contentBounds.width > 0 ? contentBounds.width : imgSize?.width || DEFAULT_VIEWPORT_WIDTH;
      const height = contentBounds.height > 0 ? contentBounds.height : imgSize?.height || DEFAULT_VIEWPORT_HEIGHT;
      room.lastScreenshotSize = { width, height };

      let currentUrl = activeTab.url || "";
      let currentTitle = activeTab.title || "";
      try {
        currentUrl = wc.getURL() || currentUrl;
        currentTitle = wc.getTitle() || currentTitle;
      } catch {
        // ignore
      }

      return {
        ok: true,
        dataUrl: `data:image/${format};base64,${buf.toString("base64")}`,
        width,
        height,
        url: currentUrl,
        title: currentTitle,
        roomId: room.roomId,
        profileId: room.profileId,
        detached: Boolean(room.detached),
        splitAttached: Boolean(room.splitAttached),
        activeBotName: room.activeBotName ?? null,
      };
    } catch (err) {
      return {
        ok: false,
        status: 500,
        roomId,
        profileId: room.profileId,
        detached: Boolean(room.detached),
        splitAttached: Boolean(room.splitAttached),
        activeBotName: room.activeBotName ?? null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  function mapCoordinatesToContent(room, rawX, rawY, payload = {}) {
    const contentBounds = getRoomContentBounds(room);
    const srcW =
      typeof payload?.viewportWidth === "number" && Number.isFinite(payload.viewportWidth) && payload.viewportWidth > 0
        ? payload.viewportWidth
        : room.lastScreenshotSize?.width || contentBounds.width;
    const srcH =
      typeof payload?.viewportHeight === "number" && Number.isFinite(payload.viewportHeight) && payload.viewportHeight > 0
        ? payload.viewportHeight
        : room.lastScreenshotSize?.height || contentBounds.height;

    const scaleX = srcW > 0 ? contentBounds.width / srcW : 1;
    const scaleY = srcH > 0 ? contentBounds.height / srcH : 1;

    const x = Math.max(0, Math.min(Math.max(0, contentBounds.width - 1), Math.round(rawX * scaleX)));
    const y = Math.max(0, Math.min(Math.max(0, contentBounds.height - 1), Math.round(rawY * scaleY)));
    return { x, y };
  }

  function isValidBounds(bounds) {
    return Boolean(
      bounds &&
        typeof bounds === "object" &&
        typeof bounds.x === "number" &&
        Number.isFinite(bounds.x) &&
        typeof bounds.y === "number" &&
        Number.isFinite(bounds.y) &&
        typeof bounds.width === "number" &&
        Number.isFinite(bounds.width) &&
        typeof bounds.height === "number" &&
        Number.isFinite(bounds.height),
    );
  }

  async function attachSplit(payload = {}) {
    const roomId = normalizeRoomId(payload?.roomId);
    const rawBounds = payload?.bounds && typeof payload.bounds === "object" ? payload.bounds : payload;
    const mainWin = typeof getMainWindow === "function" ? getMainWindow() : null;
    if (!mainWin || mainWin.isDestroyed()) {
      return {
        ...buildStatus(roomId),
        ok: false,
        status: 400,
        error: "主窗口尚未就绪",
      };
    }
    if (!isValidBounds(rawBounds)) {
      return {
        ...buildStatus(roomId),
        ok: false,
        status: 400,
        error: "attachSplit 需要有效的 bounds ({ x, y, width, height })",
      };
    }

    const nextBounds = {
      x: Math.round(rawBounds.x),
      y: Math.round(rawBounds.y),
      width: Math.max(100, Math.round(rawBounds.width)),
      height: Math.max(100, Math.round(rawBounds.height)),
    };

    if (typeof payload?.profileId === "string" && payload.profileId.trim()) {
      const safeProfileId = sanitizeProfileId(payload.profileId);
      if (safeProfileId && profileStore.profiles.some((p) => p.id === safeProfileId)) {
        await switchRoomProfile(roomId, safeProfileId);
      }
    }

    const room = ensureRoom(roomId);
    const activeTab = resolveTargetTab(room);

    if (typeof payload?.url === "string" && payload.url.trim() && activeTab && !activeTab.view.webContents.isDestroyed()) {
      let currentUrl = "";
      try {
        currentUrl = activeTab.view.webContents.getURL() || activeTab.url || "";
      } catch {
        currentUrl = activeTab.url || "";
      }
      if (!currentUrl || currentUrl === "about:blank") {
        const check = validateBrowserUrl(payload.url);
        if (check.ok) {
          activeTab.url = check.url;
          activeTab.view.webContents.loadURL(check.url).catch((err) => {
            console.warn(
              "[3pace:browser-host] attachSplit loadURL failed:",
              err instanceof Error ? err.message : String(err),
            );
          });
        }
      }
    }

    if (splitState.roomId && splitState.roomId !== roomId) {
      detachSplit({ roomId: splitState.roomId });
    }

    if (room.detached || (room.win && !room.win.isDestroyed() && room.win.isVisible())) {
      try {
        room.win.hide();
      } catch {
        // ignore
      }
    }
    room.detached = false;

    if (activeTab && room.win && !room.win.isDestroyed() && room.attachedView === activeTab.view) {
      try {
        room.win.contentView.removeChildView(activeTab.view);
      } catch {
        // ignore
      }
      room.attachedView = null;
    }

    room.splitAttached = true;
    splitState = {
      roomId,
      bounds: nextBounds,
      attachedView: splitState.roomId === roomId ? splitState.attachedView : null,
    };

    syncSplitActiveView(room);
    return buildStatus(roomId);
  }

  function updateSplitBounds(payload = {}) {
    const rawRoomId = payload?.roomId;
    const rawBounds = payload?.bounds && typeof payload.bounds === "object" ? payload.bounds : payload;
    const roomId =
      rawRoomId !== undefined && rawRoomId !== null && String(rawRoomId).trim()
        ? normalizeRoomId(rawRoomId)
        : splitState.roomId;
    if (!roomId || splitState.roomId !== roomId) {
      return buildStatus(roomId || DEFAULT_ROOM_ID);
    }
    if (!isValidBounds(rawBounds) || rawBounds.width < 50 || rawBounds.height < 50) {
      return buildStatus(roomId);
    }

    const nextBounds = {
      x: Math.round(rawBounds.x),
      y: Math.round(rawBounds.y),
      width: Math.round(rawBounds.width),
      height: Math.round(rawBounds.height),
    };
    splitState.bounds = nextBounds;

    const room = rooms.get(roomId);
    const activeTab = room ? getActiveTab(room) : null;
    if (activeTab && !activeTab.view.webContents.isDestroyed()) {
      try {
        activeTab.view.setBounds(nextBounds);
      } catch {
        // ignore
      }
    }
    return buildStatus(roomId);
  }

  function detachSplit({ roomId: rawRoomId } = {}) {
    const hasExplicitRoom = rawRoomId !== undefined && rawRoomId !== null && String(rawRoomId).trim().length > 0;
    const requestedRoomId = hasExplicitRoom ? normalizeRoomId(rawRoomId) : splitState.roomId;

    if (!splitState.roomId || (requestedRoomId && splitState.roomId !== requestedRoomId)) {
      return buildStatus(requestedRoomId || DEFAULT_ROOM_ID);
    }

    const activeSplitRoomId = splitState.roomId;
    const prevAttachedView = splitState.attachedView;
    const room = rooms.get(activeSplitRoomId);
    const activeTab = room ? getActiveTab(room) : null;

    if (prevAttachedView) {
      removeViewFromMainWindow(prevAttachedView);
    }
    if (activeTab && activeTab.view !== prevAttachedView) {
      removeViewFromMainWindow(activeTab.view);
    }

    splitState = { roomId: null, bounds: null, attachedView: null };

    if (room) {
      room.splitAttached = false;
      if (room.win && !room.win.isDestroyed()) {
        attachActiveTabView(room);
      }
    }

    return buildStatus(activeSplitRoomId);
  }

  function detachRoom(rawRoomId) {
    const roomId = normalizeRoomId(rawRoomId);
    const room = ensureRoom(roomId);
    if (room.tabs.length === 0) {
      createTabInRoom(room, { url: "about:blank", activate: true });
    }
    if (room.splitAttached || splitState.roomId === roomId) {
      detachSplit({ roomId });
    }
    positionAndShowDetachedWindow(room);
    return buildStatus(roomId);
  }

  function dockRoomBackground(rawRoomId) {
    const roomId = normalizeRoomId(rawRoomId);
    const room = rooms.get(roomId);
    if (room && (room.splitAttached || splitState.roomId === roomId)) {
      detachSplit({ roomId });
    }
    if (room && room.win && !room.win.isDestroyed()) {
      try {
        room.win.hide();
      } catch {
        // ignore
      }
      room.detached = false;
    }
    return buildStatus(roomId);
  }

  async function openInSystemChrome(rawRoomId, explicitUrl) {
    const roomId = normalizeRoomId(rawRoomId);
    const room = rooms.get(roomId);
    const activeTab = room && room.win && !room.win.isDestroyed() ? getActiveTab(room) : null;

    let candidateUrl = typeof explicitUrl === "string" && explicitUrl.trim() ? explicitUrl.trim() : "";
    if (!candidateUrl && activeTab && !activeTab.view.webContents.isDestroyed()) {
      try {
        candidateUrl = activeTab.view.webContents.getURL() || activeTab.url || "";
      } catch {
        candidateUrl = activeTab.url || "";
      }
    }

    const check = validateBrowserUrl(candidateUrl);
    if (!check.ok) {
      return {
        ...buildStatus(roomId),
        ok: false,
        status: 400,
        error: "当前没有可在系统 Chrome 中打开的有效 http(s) 页面",
      };
    }

    if (process.platform === "darwin") {
      try {
        await execFileAsync("/usr/bin/open", ["-a", "Google Chrome", check.url], { timeout: 5000 });
        return buildStatus(roomId);
      } catch {
        // Fallback to default system browser
      }
    }

    await shell.openExternal(check.url);
    return buildStatus(roomId);
  }

  async function dispatchAction(payload = {}) {
    const roomId = normalizeRoomId(payload?.roomId);
    const action = typeof payload?.action === "string" ? payload.action.trim() : "";
    if (!action) {
      return {
        ...buildStatus(roomId),
        ok: false,
        status: 400,
        error: "缺少 action 参数",
      };
    }

    // Profile & window-level actions that work even before a tab is launched
    if (action === "create_profile") {
      const hasRoomId = typeof payload?.roomId === "string" && payload.roomId.trim().length > 0;
      const shouldActivate =
        payload?.activate === true ||
        payload?.switchProfile === true ||
        (hasRoomId && payload?.activate !== false);
      const createdRes = await createProfile({
        ...payload,
        roomId: hasRoomId ? roomId : undefined,
        activate: false,
      });
      if (!createdRes.ok) {
        return {
          ...buildStatus(roomId),
          ok: false,
          status: createdRes.status || 400,
          error: createdRes.error,
        };
      }
      if (shouldActivate) {
        const switched = await switchRoomProfile(roomId, createdRes.profile.id);
        return { ...switched, profile: createdRes.profile, profileId: createdRes.profile.id };
      }
      return {
        ...buildStatus(roomId),
        profile: createdRes.profile,
      };
    }

    if (action === "set_profile") {
      return switchRoomProfile(roomId, payload?.profileId);
    }

    if (action === "detach" || action === "popout" || action === "popout_window") {
      return detachRoom(roomId);
    }

    if (action === "dock_background") {
      return dockRoomBackground(roomId);
    }

    if (action === "open_system_chrome") {
      return openInSystemChrome(roomId, payload?.url);
    }

    if (action === "new_tab") {
      let targetUrl = "about:blank";
      if (typeof payload?.url === "string" && payload.url.trim()) {
        const check = validateBrowserUrl(payload.url);
        if (!check.ok) {
          return {
            ...buildStatus(roomId),
            ok: false,
            status: 400,
            error: check.error,
          };
        }
        targetUrl = check.url;
      }
      const room = ensureRoom(roomId);
      const botName = normalizeBotName(payload?.botName);
      if (botName) {
        room.activeBotName = botName;
      }
      const tab = createTabInRoom(room, { url: targetUrl, activate: true, botName });
      if (targetUrl !== "about:blank") {
        await waitForTabLoad(tab, targetUrl, 4500);
      }
      attachActiveTabView(room);
      return buildStatus(roomId);
    }

    // Remaining actions require an active room tab
    const room = rooms.get(roomId);
    const activeTab = room && room.win && !room.win.isDestroyed() ? getActiveTab(room) : null;
    if (!room || !activeTab || activeTab.view.webContents.isDestroyed()) {
      return {
        ...buildStatus(roomId),
        ok: false,
        status: 400,
        error: "当前房间浏览器尚未启动",
      };
    }

    const wc = activeTab.view.webContents;

    try {
      switch (action) {
        case "back": {
          const hist = wc.navigationHistory;
          if (hist && typeof hist.canGoBack === "function" && hist.canGoBack()) {
            hist.goBack();
            await sleep(180);
          } else if (typeof wc.canGoBack === "function" && wc.canGoBack()) {
            wc.goBack();
            await sleep(180);
          }
          break;
        }

        case "forward": {
          const hist = wc.navigationHistory;
          if (hist && typeof hist.canGoForward === "function" && hist.canGoForward()) {
            hist.goForward();
            await sleep(180);
          } else if (typeof wc.canGoForward === "function" && wc.canGoForward()) {
            wc.goForward();
            await sleep(180);
          }
          break;
        }

        case "reload": {
          await new Promise((resolve) => {
            let settled = false;
            const done = () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              wc.removeListener("did-finish-load", done);
              wc.removeListener("did-stop-loading", done);
              resolve();
            };
            const timer = setTimeout(done, 3500);
            if (typeof timer.unref === "function") timer.unref();
            wc.once("did-finish-load", done);
            wc.once("did-stop-loading", done);
            wc.reload();
          });
          break;
        }

        case "click": {
          const rawX = Number(payload?.x);
          const rawY = Number(payload?.y);
          if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) {
            return {
              ...buildStatus(roomId),
              ok: false,
              status: 400,
              error: "click 操作需要有效的 x, y 坐标",
            };
          }
          const { x, y } = mapCoordinatesToContent(room, rawX, rawY, payload);
          const btn =
            payload?.button === "right"
              ? "right"
              : payload?.button === "middle"
                ? "middle"
                : "left";
          wc.focus();
          wc.sendInputEvent({ type: "mouseMove", x, y });
          wc.sendInputEvent({ type: "mouseDown", x, y, button: btn, clickCount: 1 });
          wc.sendInputEvent({ type: "mouseUp", x, y, button: btn, clickCount: 1 });
          await sleep(60);
          let focusedEditable = false;
          try {
            const isEditable = await wc.executeJavaScript(
              '(() => { const el = document.activeElement; if (!el) return false; if (el.isContentEditable) return true; const tag = (el.tagName || "").toUpperCase(); if (tag === "TEXTAREA") return !el.disabled && !el.readOnly; if (tag === "INPUT") { const t = (el.type || "text").toLowerCase(); return !el.disabled && !el.readOnly && !["button","submit","reset","checkbox","radio","file","image","range","color"].includes(t); } return false; })()',
              true,
            );
            focusedEditable = Boolean(isEditable);
          } catch {
            focusedEditable = false;
          }
          updateRoomWindowTitle(room);
          return {
            ...buildStatus(roomId),
            focusedEditable,
          };
        }

        case "wheel": {
          const bounds = getRoomContentBounds(room);
          const rawX = Number.isFinite(Number(payload?.x)) ? Number(payload.x) : Math.floor(bounds.width / 2);
          const rawY = Number.isFinite(Number(payload?.y)) ? Number(payload.y) : Math.floor(bounds.height / 2);
          const { x, y } = mapCoordinatesToContent(room, rawX, rawY, payload);
          const rawDeltaY = Number.isFinite(Number(payload?.deltaY)) ? Number(payload.deltaY) : 240;
          const rawDeltaX = Number.isFinite(Number(payload?.deltaX)) ? Number(payload.deltaX) : 0;
          const clampedDeltaY = Math.max(-4000, Math.min(4000, Math.round(rawDeltaY)));
          const clampedDeltaX = Math.max(-4000, Math.min(4000, Math.round(rawDeltaX)));
          wc.focus();
          // DOM/CDP positive deltaY = scroll down; Electron sendInputEvent negative deltaY = scroll down
          wc.sendInputEvent({
            type: "mouseWheel",
            x,
            y,
            deltaX: -clampedDeltaX,
            deltaY: -clampedDeltaY,
            canScroll: true,
          });
          await sleep(60);
          break;
        }

        case "type": {
          const text = typeof payload?.text === "string" ? payload.text : "";
          if (!text || text.length > 10000) {
            return {
              ...buildStatus(roomId),
              ok: false,
              status: 400,
              error: "type 操作需要 1 到 10000 字符的非空 text",
            };
          }
          wc.focus();
          await wc.insertText(text);
          await sleep(60);
          break;
        }

        case "key": {
          const rawKey = typeof payload?.key === "string" ? payload.key : "";
          if (!rawKey) {
            return {
              ...buildStatus(roomId),
              ok: false,
              status: 400,
              error: "key 操作需要指定按键名称",
            };
          }
          const mapped = ELECTRON_KEY_MAP[rawKey.toLowerCase()];
          const keyCode = mapped ? mapped.keyCode : rawKey;
          const charCode = mapped?.charCode ?? (rawKey.length === 1 ? rawKey : undefined);
          wc.focus();
          wc.sendInputEvent({ type: "keyDown", keyCode });
          if (charCode) {
            wc.sendInputEvent({ type: "char", keyCode: charCode });
          }
          wc.sendInputEvent({ type: "keyUp", keyCode });
          await sleep(80);
          break;
        }

        case "select_tab": {
          const targetId = typeof payload?.tabId === "string" ? payload.tabId.trim() : "";
          if (!targetId) {
            return {
              ...buildStatus(roomId),
              ok: false,
              status: 400,
              error: "select_tab 需要 tabId",
            };
          }
          const targetTab = room.tabs.find((t) => t.id === targetId && !t.view.webContents.isDestroyed());
          if (!targetTab) {
            return {
              ...buildStatus(roomId),
              ok: false,
              status: 400,
              error: `未找到标签页: ${targetId}`,
            };
          }
          room.activeTabId = targetTab.id;
          attachActiveTabView(room);
          break;
        }

        case "close_tab": {
          const targetId = typeof payload?.tabId === "string" && payload.tabId.trim()
            ? payload.tabId.trim()
            : room.activeTabId;
          const idx = room.tabs.findIndex((t) => t.id === targetId);
          if (idx === -1) {
            return {
              ...buildStatus(roomId),
              ok: false,
              status: 400,
              error: `未找到标签页: ${targetId || ""}`,
            };
          }
          if (room.tabs.length <= 1) {
            // Reset single remaining tab to blank instead of leaving an empty window shell
            const onlyTab = room.tabs[0];
            onlyTab.botName = null;
            onlyTab.title = "";
            onlyTab.url = "about:blank";
            room.activeBotName = null;
            try {
              await onlyTab.view.webContents.loadURL("about:blank");
            } catch {
              // ignore
            }
            updateRoomWindowTitle(room);
          } else {
            const [removed] = room.tabs.splice(idx, 1);
            destroyTabView(room, removed);
            if (room.activeTabId === removed.id) {
              const nextTab = room.tabs[Math.min(idx, room.tabs.length - 1)] || room.tabs[0];
              room.activeTabId = nextTab ? nextTab.id : null;
            }
            attachActiveTabView(room);
          }
          break;
        }

        case "eval": {
          const expr =
            typeof payload?.script === "string" && payload.script.trim()
              ? payload.script
              : typeof payload?.expression === "string" && payload.expression.trim()
                ? payload.expression
                : typeof payload?.text === "string" && payload.text.trim()
                  ? payload.text
                  : "";
          if (!expr || expr.length > 20000) {
            return {
              ...buildStatus(roomId),
              ok: false,
              status: 400,
              error: "eval 操作需要 1 到 20000 字符的非空 script/expression/text",
              consoleLogs: [...(activeTab.consoleLogs ?? [])],
            };
          }
          try {
            const rawVal = await wc.executeJavaScript(expr, true);
            let evalResult = rawVal;
            try {
              JSON.stringify(rawVal);
            } catch {
              evalResult = String(rawVal);
            }
            return {
              ...buildStatus(roomId),
              ok: true,
              evalResult: evalResult === undefined ? null : evalResult,
              consoleLogs: [...(activeTab.consoleLogs ?? [])],
            };
          } catch (evalErr) {
            return {
              ...buildStatus(roomId),
              ok: false,
              status: 200,
              error: evalErr instanceof Error ? evalErr.message : String(evalErr),
              consoleLogs: [...(activeTab.consoleLogs ?? [])],
            };
          }
        }

        case "console": {
          return {
            ...buildStatus(roomId),
            ok: true,
            consoleLogs: [...(activeTab.consoleLogs ?? [])],
          };
        }

        default:
          return {
            ...buildStatus(roomId),
            ok: false,
            status: 400,
            error: `不支持的浏览器操作: ${action}`,
          };
      }

      updateRoomWindowTitle(room);
      return buildStatus(roomId);
    } catch (err) {
      return {
        ...buildStatus(roomId),
        ok: false,
        status: 500,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  function destroyRoom(room) {
    if (!room) return;
    if (room.splitAttached || splitState.roomId === room.roomId) {
      removeViewFromMainWindow(splitState.attachedView);
      splitState = { roomId: null, bounds: null, attachedView: null };
      room.splitAttached = false;
    }
    room.closing = true;
    rooms.delete(room.roomId);
    for (const tab of room.tabs) {
      destroyTabView(room, tab);
    }
    room.tabs = [];
    room.attachedView = null;
    room.detached = false;
    if (room.win && !room.win.isDestroyed()) {
      try {
        room.win.destroy();
      } catch {
        // ignore
      }
    }
  }

  function stopRoom(rawRoomId, { all = false } = {}) {
    if (all || rawRoomId === "*") {
      destroyAll();
      return { ok: true, stopped: true, roomId: "*" };
    }
    const roomId = normalizeRoomId(rawRoomId);
    const room = rooms.get(roomId);
    if (room) {
      destroyRoom(room);
    }
    return { ok: true, stopped: true, roomId };
  }

  function destroyAll() {
    if (splitState.roomId || splitState.attachedView) {
      detachSplit();
    }
    for (const room of Array.from(rooms.values())) {
      destroyRoom(room);
    }
    rooms.clear();
  }

  return {
    isBrowserHostWindow,
    listProfiles,
    createProfile,
    getStatus: (roomId) => buildStatus(roomId),
    launch,
    navigate,
    captureScreenshot,
    dispatchAction,
    attachSplit,
    updateSplitBounds,
    detachSplit,
    detachRoom,
    dockRoomBackground,
    stopRoom,
    destroyAll,
  };
}
