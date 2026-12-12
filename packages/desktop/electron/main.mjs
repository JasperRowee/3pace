import { execFile, execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import zlib from "node:zlib";
import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  screen,
  session,
  ShareMenu,
  shell,
  systemPreferences,
  Tray,
  webContents,
} from "electron";
import { configureBrowserPartitionSession, createBrowserHost, isBrowserHostWindow } from "./browser-host.mjs";
import { createHeadlessMiniAppPool } from "./miniapp-pool.mjs";
import { fencePrintSession, pdfPrintWebPreferences } from "./pdf-print-isolation.mjs";

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const IS_DEV_COCKPIT =
  (process.env.THREE_PACE_MODE ?? "").trim().toLowerCase() === "dev" ||
  fs.existsSync(path.join(process.resourcesPath ?? "", "dev-mode.flag")) ||
  app.getName() === "3pace Dev";
const SERVER_PORT = IS_DEV_COCKPIT ? Number(process.env.PORT || 19310) : 19300;
const DEV_PORT = 15300;

if (IS_DEV_COCKPIT) {
  process.env.THREE_PACE_MODE = "dev";
  if (!process.env.THREE_PACE_DATA_DIR) {
    process.env.THREE_PACE_DATA_DIR = path.join(os.homedir(), ".3pace-dev");
  }
  try {
    app.setName("3pace Dev");
    app.setPath("userData", path.join(app.getPath("appData"), "3pace-dev"));
  } catch {
    // ignore early path override errors
  }
}

let spawnedServer = null;
let ipcRegistered = false;
let bridgeServer = null;
let bridgeUrl = null;
let bridgeToken = null;
let mainWindow = null;
let mainWindowReady = false;
let creatingWindowPromise = null;
let isQuitting = false;
let cachedFoldersStatus = null;

// macOS Menu Bar Tray & floating popover state
const MENUBAR_SHORTCUT = "CommandOrControl+Shift+Space";
const MENUBAR_WIDTH = 400;
const MENUBAR_HEIGHT = 548;
let menuBarTray = null;
let menuBarWindow = null;
let menuBarWindowReady = false;
let creatingMenuBarWindowPromise = null;
let isDraggingOut = false;
let dragOutResetTimer = null;
/** @type {string[]} */
let pendingMenuBarDroppedFiles = [];
let cachedTrayIcon = null;

const MAX_PENDING_SHARES = 50;
/** @type {Array<{ files: string[], filePaths: string[], url?: string, text?: string, receivedAt: number }>} */
const pendingIncomingShares = [];
/** @type {string[]} */
let pendingOpenFilesBatch = [];
let pendingOpenFilesTimer = null;

function parseIncomingShareUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol.toLowerCase() !== "threepace:") return null;
  const host = (parsed.hostname || "").toLowerCase();
  const pathname = (parsed.pathname || "").replace(/^\/+/, "").toLowerCase();
  if (host !== "share" && pathname !== "share") return null;

  const urlParam = parsed.searchParams.get("url")?.trim() || undefined;
  const textParam = parsed.searchParams.get("text")?.trim() || undefined;
  const files = parsed.searchParams
    .getAll("file")
    .map((f) => f.trim())
    .filter(Boolean);

  if (files.length === 0 && !urlParam && !textParam) return null;
  return {
    files,
    filePaths: files,
    ...(urlParam ? { url: urlParam } : {}),
    ...(textParam ? { text: textParam } : {}),
  };
}

function enqueueIncomingShare(rawPayload) {
  const rawFiles = Array.isArray(rawPayload?.files)
    ? rawPayload.files
    : Array.isArray(rawPayload?.filePaths)
      ? rawPayload.filePaths
      : [];
  const cleanFiles = Array.from(
    new Set(
      rawFiles
        .filter((f) => typeof f === "string" && f.trim().length > 0)
        .map((f) => f.trim()),
    ),
  );
  const url = typeof rawPayload?.url === "string" && rawPayload.url.trim() ? rawPayload.url.trim() : undefined;
  const text = typeof rawPayload?.text === "string" && rawPayload.text.trim() ? rawPayload.text.trim() : undefined;

  if (cleanFiles.length === 0 && !url && !text) return;

  const payload = {
    files: cleanFiles,
    filePaths: cleanFiles,
    ...(url ? { url } : {}),
    ...(text ? { text } : {}),
    receivedAt: Date.now(),
  };

  const win = getMainWindow();
  if (win && !win.isDestroyed() && mainWindowReady) {
    try {
      if (process.platform === "darwin") {
        app.focus({ steal: true });
      }
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      win.webContents.send("threePace:incomingShare", payload);
      return;
    } catch {
      // Fall through to queue if webContents send fails
    }
  }

  pendingIncomingShares.push(payload);
  while (pendingIncomingShares.length > MAX_PENDING_SHARES) {
    pendingIncomingShares.shift();
  }

  if (app.isReady() && !getMainWindow()) {
    void createMainWindow();
  }
}

function queueOpenFilePath(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) return;
  const normalized = filePath.trim();
  if (!pendingOpenFilesBatch.includes(normalized)) {
    pendingOpenFilesBatch.push(normalized);
  }
  if (pendingOpenFilesTimer) {
    clearTimeout(pendingOpenFilesTimer);
  }
  pendingOpenFilesTimer = setTimeout(() => {
    pendingOpenFilesTimer = null;
    const files = pendingOpenFilesBatch.splice(0, pendingOpenFilesBatch.length);
    if (files.length > 0) {
      enqueueIncomingShare({ files });
    }
  }, 150);
  if (typeof pendingOpenFilesTimer.unref === "function") {
    pendingOpenFilesTimer.unref();
  }
}

function getMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return mainWindow;
  }
  const found = BrowserWindow.getAllWindows().find(
    (w) => !w.isDestroyed() && !isBrowserHostWindow(w) && w.__threePaceMainWindow === true,
  );
  if (found) {
    mainWindow = found;
    return found;
  }
  return null;
}

const browserHost = createBrowserHost({
  getMainWindow,
  isQuitting: () => isQuitting,
});

const headlessMiniAppPool = createHeadlessMiniAppPool({
  serverPort: SERVER_PORT,
  isQuitting: () => isQuitting,
});

const MAC_PRIVACY_URLS = {
  full_disk: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  screen_recording: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  automation: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
  microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  notifications: "x-apple.systempreferences:com.apple.preference.notifications",
  folders: "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders",
};

const ACCESSIBILITY_HINT =
  "需要授予辅助功能权限：请在 Mac 上打开「系统设置 → 隐私与安全性 → 辅助功能」允许 3pace 控制电脑（若刚升级过 3pace，请关闭再重新开启开关以重新绑定新签名版本）";
const SCREEN_RECORDING_HINT =
  "截屏失败：请在 Mac 上打开「系统设置 → 隐私与安全性 → 屏幕录制」允许 3pace 录制屏幕（若刚升级过 3pace，请关闭再重新开启开关以重新绑定新签名版本）";

const SPECIAL_KEY_CODES = {
  return: 36,
  enter: 36,
  tab: 48,
  space: 49,
  delete: 51,
  backspace: 51,
  escape: 53,
  esc: 53,
  forwarddelete: 117,
  home: 115,
  end: 119,
  pageup: 116,
  pagedown: 121,
  left: 123,
  arrowleft: 123,
  right: 124,
  arrowright: 124,
  down: 125,
  arrowdown: 125,
  up: 126,
  arrowup: 126,
  f1: 122,
  f2: 120,
  f3: 99,
  f4: 118,
  f5: 96,
  f6: 97,
  f7: 98,
  f8: 100,
  f9: 101,
  f10: 109,
  f11: 103,
  f12: 111,
};

const CHAR_KEY_CODES = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9,
  b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24,
  "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, o: 31,
  u: 32, "[": 33, i: 34, p: 35, l: 37, j: 38, "'": 39, k: 40,
  ";": 41, "\\": 42, ",": 43, "/": 44, n: 45, m: 46, ".": 47, "`": 50,
};

const MODIFIER_FLAGS = {
  shift: 0x00020000,
  ctrl: 0x00040000,
  control: 0x00040000,
  alt: 0x00080000,
  opt: 0x00080000,
  option: 0x00080000,
  cmd: 0x00100000,
  command: 0x00100000,
  meta: 0x00100000,
};

const MODIFIER_APPLESCRIPT = {
  shift: "shift down",
  ctrl: "control down",
  control: "control down",
  alt: "option down",
  opt: "option down",
  option: "option down",
  cmd: "command down",
  command: "command down",
  meta: "command down",
};

async function probeFullDiskInMain() {
  if (process.platform !== "darwin") return "granted";
  const home = os.homedir();
  const protectedDirs = [
    path.join(home, "Library", "Safari"),
    path.join(home, "Library", "Mail"),
    path.join(home, "Library", "Messages"),
    path.join(home, "Library", "Application Support", "com.apple.TCC"),
  ];
  for (const dir of protectedDirs) {
    try {
      const dh = await fs.promises.opendir(dir);
      await dh.close();
      return "granted";
    } catch {
      // TCC blocked or directory absent
    }
  }
  return "not_granted";
}

async function probeFoldersInMain({ interactive = false, fullDiskStatus = "not_granted" } = {}) {
  if (process.platform !== "darwin") return "granted";
  if (fullDiskStatus === "granted") {
    cachedFoldersStatus = "granted";
    return "granted";
  }
  if (!interactive) {
    // Passive probe: never run fs.promises.access on macOS TCC-protected folders (Desktop/Downloads),
    // as access() succeeds even when TCC denies opendir(), falsely reporting "granted".
    return cachedFoldersStatus ?? "prompt";
  }
  const home = os.homedir();
  const dirs = [path.join(home, "Desktop"), path.join(home, "Downloads")];
  let checkedAny = false;
  for (const dir of dirs) {
    try {
      await fs.promises.stat(dir);
    } catch {
      continue;
    }
    checkedAny = true;
    try {
      // Explicit user-triggered check: non-blocking async opendir
      const dh = await fs.promises.opendir(dir);
      await dh.close();
    } catch {
      cachedFoldersStatus = "not_granted";
      return "not_granted";
    }
  }
  const result = checkedAny ? "granted" : "not_granted";
  cachedFoldersStatus = result;
  return result;
}

async function probeNativeMacPermissions({ interactive = false } = {}) {
  if (process.platform !== "darwin") {
    return {
      ok: true,
      platform: process.platform,
      accessibility: "granted",
      microphone: "granted",
      screen_recording: "granted",
      full_disk: "granted",
      folders: "granted",
    };
  }
  let accessibility = "not_granted";
  let microphone = "not_granted";
  let screen_recording = "not_granted";
  try {
    accessibility = systemPreferences.isTrustedAccessibilityClient(false) ? "granted" : "not_granted";
  } catch {
    accessibility = "not_granted";
  }
  try {
    const micStatus = systemPreferences.getMediaAccessStatus("microphone");
    microphone = micStatus === "granted" ? "granted" : micStatus === "not-determined" ? "prompt" : "not_granted";
  } catch {
    microphone = "not_granted";
  }
  try {
    const scrStatus = systemPreferences.getMediaAccessStatus("screen");
    screen_recording = scrStatus === "granted" ? "granted" : scrStatus === "not-determined" ? "prompt" : "not_granted";
  } catch {
    screen_recording = "not_granted";
  }
  const full_disk = await probeFullDiskInMain();
  const folders = await probeFoldersInMain({ interactive, fullDiskStatus: full_disk });

  return {
    ok: true,
    platform: "darwin",
    accessibility,
    microphone,
    screen_recording,
    full_disk,
    folders,
  };
}

async function promptNativeMacPermission(permissionId) {
  if (process.platform !== "darwin" || typeof permissionId !== "string") {
    return { ok: false };
  }
  try {
    if (permissionId === "accessibility") {
      const trusted = systemPreferences.isTrustedAccessibilityClient(true);
      if (!trusted) {
        await shell.openExternal(MAC_PRIVACY_URLS.accessibility);
      }
      return { ok: true, granted: trusted, openedUrl: MAC_PRIVACY_URLS.accessibility };
    }
    if (permissionId === "microphone") {
      const status = systemPreferences.getMediaAccessStatus("microphone");
      if (status === "not-determined" && typeof systemPreferences.askForMediaAccess === "function") {
        const granted = await systemPreferences.askForMediaAccess("microphone");
        if (granted) return { ok: true, granted: true, openedUrl: MAC_PRIVACY_URLS.microphone };
      }
      await shell.openExternal(MAC_PRIVACY_URLS.microphone);
      return { ok: true, granted: false, openedUrl: MAC_PRIVACY_URLS.microphone };
    }
    const targetUrl = MAC_PRIVACY_URLS[permissionId];
    if (targetUrl) {
      await shell.openExternal(targetUrl);
      return { ok: true, openedUrl: targetUrl };
    }
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

function resolveTargetDisplay(displayIndex) {
  const allDisplays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  if (
    typeof displayIndex === "number" &&
    Number.isInteger(displayIndex) &&
    displayIndex >= 1 &&
    displayIndex <= allDisplays.length
  ) {
    return { display: allDisplays[displayIndex - 1], index: displayIndex - 1 };
  }
  const primaryIdx = Math.max(0, allDisplays.findIndex((d) => d.id === primary.id));
  return { display: primary, index: primaryIdx };
}

const inflightElectronScreenCaptures = new Map();

async function captureScreenInElectron(options = {}) {
  if (process.platform !== "darwin") {
    return { ok: false, status: 400, error: "unsupported_platform", message: "当前仅支持 macOS 屏幕捕获" };
  }

  const { display: targetDisplay, index: displayIdx } = resolveTargetDisplay(options.display);
  const logicalWidth = Math.max(1, Math.round(targetDisplay.size.width));
  const logicalHeight = Math.max(1, Math.round(targetDisplay.size.height));
  const scaleFactor = Number(targetDisplay.scaleFactor) > 0 ? Number(targetDisplay.scaleFactor) : 1;

  let thumbWidth = Math.min(1280, Math.round(logicalWidth * scaleFactor));
  if (typeof options.width === "number" && Number.isFinite(options.width) && options.width >= 160) {
    thumbWidth = Math.min(2560, Math.round(options.width));
  } else if (
    typeof options.scale === "number" &&
    Number.isFinite(options.scale) &&
    options.scale > 0 &&
    options.scale < 1
  ) {
    const clampedScale = Math.min(1, Math.max(0.1, options.scale));
    thumbWidth = Math.max(160, Math.round(logicalWidth * scaleFactor * clampedScale));
  }
  const thumbHeight = Math.max(1, Math.round((thumbWidth * logicalHeight) / logicalWidth));
  const jpegQuality =
    typeof options.quality === "number" && Number.isFinite(options.quality)
      ? Math.min(95, Math.max(25, Math.round(options.quality)))
      : 78;

  const coalesceKey = `${displayIdx}:${thumbWidth}x${thumbHeight}:q${jpegQuality}`;
  const existing = inflightElectronScreenCaptures.get(coalesceKey);
  if (existing) {
    return existing;
  }

  const capturePromise = (async () => {
    // Primary path: Electron desktopCapturer (uses 3pace.app's own Screen Recording TCC grant directly,
    // captures native cursor in memory, encodes via nativeImage.toJPEG without /tmp writes or sips)
    try {
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: thumbWidth, height: thumbHeight },
      });
      const matched =
        sources.find((s) => String(s.display_id) === String(targetDisplay.id)) ||
        sources[displayIdx] ||
        sources[0];

      if (matched && matched.thumbnail && !matched.thumbnail.isEmpty()) {
        const imgSize = matched.thumbnail.getSize();
        const buffer = matched.thumbnail.toJPEG(jpegQuality);
        if (buffer && buffer.length > 0 && imgSize.width > 0 && imgSize.height > 0) {
          return {
            ok: true,
            buffer,
            mime: "image/jpeg",
            width: imgSize.width,
            height: imgSize.height,
            displayWidth: logicalWidth,
            displayHeight: logicalHeight,
            source: "electron-desktop-capturer",
          };
        }
      }
    } catch (err) {
      console.warn("[3pace] desktopCapturer fallback triggered:", err instanceof Error ? err.message : String(err));
    }

    // Fallback path: /usr/sbin/screencapture spawned directly from Electron main (with -C for native cursor)
    const tmpFile = path.join(os.tmpdir(), `3pace-electron-screen-${crypto.randomUUID()}.jpg`);
    try {
      const args = ["-x", "-C", "-t", "jpg"];
      if (typeof options.display === "number" && Number.isInteger(options.display) && options.display >= 1 && options.display <= 16) {
        args.push("-D", String(options.display));
      }
      args.push(tmpFile);
      await execFileAsync("/usr/sbin/screencapture", args, { timeout: 6000 });
      if (fs.existsSync(tmpFile)) {
        if (thumbWidth > 0) {
          try {
            await execFileAsync("/usr/bin/sips", ["-Z", String(Math.max(thumbWidth, thumbHeight)), tmpFile], {
              timeout: 4000,
            });
          } catch {
            // keep original capture if sips fails
          }
        }
        const buffer = fs.readFileSync(tmpFile);
        if (buffer.length > 0) {
          let outW = thumbWidth;
          let outH = thumbHeight;
          try {
            const { stdout } = await execFileAsync("/usr/bin/sips", ["-g", "pixelWidth", "-g", "pixelHeight", tmpFile], {
              timeout: 3000,
              encoding: "utf8",
            });
            const wm = stdout.match(/pixelWidth:\s*(\d+)/);
            const hm = stdout.match(/pixelHeight:\s*(\d+)/);
            if (wm?.[1]) outW = Number(wm[1]);
            if (hm?.[1]) outH = Number(hm[1]);
          } catch {
            // ignore
          }
          return {
            ok: true,
            buffer,
            mime: "image/jpeg",
            width: outW,
            height: outH,
            displayWidth: logicalWidth,
            displayHeight: logicalHeight,
            source: "screencapture-fallback",
          };
        }
      }
    } catch {
      // fall through to error
    } finally {
      try {
        fs.rmSync(tmpFile, { force: true });
      } catch {
        // ignore
      }
    }

    const scrStatus = (() => {
      try {
        return systemPreferences.getMediaAccessStatus("screen");
      } catch {
        return "denied";
      }
    })();
    return {
      ok: false,
      status: scrStatus !== "granted" ? 403 : 500,
      error: scrStatus !== "granted" ? "screen_recording_denied" : "screen_capture_failed",
      message: SCREEN_RECORDING_HINT,
    };
  })();

  inflightElectronScreenCaptures.set(coalesceKey, capturePromise);
  try {
    return await capturePromise;
  } finally {
    if (inflightElectronScreenCaptures.get(coalesceKey) === capturePromise) {
      inflightElectronScreenCaptures.delete(coalesceKey);
    }
  }
}

function parseHotkeyInMain(rawKeys) {
  const trimmed = String(rawKeys || "").trim();
  if (!trimmed) return null;
  if (trimmed === "+" || trimmed.toLowerCase() === "plus") {
    return { keyChar: "+", flags: 0, appleModifiers: [] };
  }
  const normalized = trimmed.replace(/\+\s*\+$/, "+plus");
  const parts = normalized
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  let flags = 0;
  const appleModifiers = [];
  let keyToken = null;

  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower in MODIFIER_FLAGS) {
      flags |= MODIFIER_FLAGS[lower];
      const modClause = MODIFIER_APPLESCRIPT[lower];
      if (modClause && !appleModifiers.includes(modClause)) {
        appleModifiers.push(modClause);
      }
    } else if (keyToken === null) {
      keyToken = part;
    } else {
      return null;
    }
  }
  if (!keyToken) return null;

  const lowerKey = keyToken.toLowerCase();
  if (lowerKey === "plus") {
    return { keyChar: "+", flags, appleModifiers };
  }
  if (lowerKey === "minus") {
    return { keyCode: CHAR_KEY_CODES["-"], flags, appleModifiers };
  }
  if (lowerKey in SPECIAL_KEY_CODES) {
    return { keyCode: SPECIAL_KEY_CODES[lowerKey], flags, appleModifiers };
  }
  if (lowerKey in CHAR_KEY_CODES) {
    return { keyCode: CHAR_KEY_CODES[lowerKey], flags, appleModifiers };
  }
  if (keyToken.length === 1 && /^[\x20-\x7e]$/.test(keyToken)) {
    return { keyChar: lowerKey, flags, appleModifiers };
  }
  return null;
}

async function postCGKeyEvent(keyCode, flags = 0) {
  const helperBin = resolveNativeInputHelper();
  if (helperBin) {
    await execFileAsync(helperBin, ["key", String(keyCode), String(flags)], { timeout: 5000 });
    return;
  }
  const jxa = [
    'ObjC.import("CoreGraphics");',
    'ObjC.import("unistd");',
    "function run(argv) {",
    "  const code = parseInt(argv[0], 10);",
    "  const fl = parseInt(argv[1], 10);",
    "  const down = $.CGEventCreateKeyboardEvent(null, code, true);",
    "  const up = $.CGEventCreateKeyboardEvent(null, code, false);",
    "  if (fl > 0) {",
    "    $.CGEventSetFlags(down, fl);",
    "    $.CGEventSetFlags(up, fl);",
    "  }",
    "  $.CGEventPost(0, down);",
    "  $.usleep(20000);",
    "  $.CGEventPost(0, up);",
    "}",
  ].join("\n");
  await execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e", jxa, String(keyCode), String(flags)], {
    timeout: 5000,
  });
}

function resolveNativeInputHelper() {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, "bin", "3pace-input-helper") : null,
    path.join(REPO_ROOT, "dist-release", "dmg-root", "3pace.app", "Contents", "Resources", "bin", "3pace-input-helper"),
  ].filter(Boolean);
  for (const cand of candidates) {
    try {
      if (fs.existsSync(cand)) return cand;
    } catch {
      // ignore
    }
  }
  return null;
}

async function executeRemoteActionInElectron(body) {
  const rawAction = typeof body?.action === "string" ? body.action.trim() : "";
  if (!rawAction) {
    return { ok: false, status: 400, error: "missing_action", message: "缺少 action 参数" };
  }
  if (process.platform !== "darwin") {
    return { ok: false, status: 400, action: rawAction, error: "unsupported_platform", message: "远程控制动作目前仅支持 macOS" };
  }

  let action = rawAction;
  let buttonOverride = null;
  if (rawAction === "double_click") {
    action = "click";
    buttonOverride = "double";
  } else if (rawAction === "right_click") {
    action = "click";
    buttonOverride = "right";
  } else if (rawAction === "type") {
    action = "type_text";
  } else if (rawAction === "media") {
    action = "media_toggle";
  } else if (rawAction === "key") {
    action = "hotkey";
  }

  const requiresAccessibility =
    action === "click" ||
    action === "move" ||
    action === "drag" ||
    action === "mouse_down" ||
    action === "mouse_up" ||
    action === "scroll" ||
    action === "type_text" ||
    action === "hotkey" ||
    action === "media_toggle";

  if (requiresAccessibility) {
    let trusted = false;
    try {
      trusted = systemPreferences.isTrustedAccessibilityClient(false);
    } catch {
      trusted = false;
    }
    if (!trusted) {
      return {
        ok: false,
        status: 403,
        action: rawAction,
        error: "accessibility_denied",
        message: ACCESSIBILITY_HINT,
      };
    }
  }

  try {
    if (action === "click") {
      const x = body.x;
      const y = body.y;
      const button = buttonOverride || (typeof body.button === "string" ? body.button.trim() : "left");
      if (
        typeof x !== "number" ||
        !Number.isFinite(x) ||
        x < 0 ||
        x > 1 ||
        typeof y !== "number" ||
        !Number.isFinite(y) ||
        y < 0 ||
        y > 1
      ) {
        return {
          ok: false,
          status: 400,
          action: rawAction,
          error: "invalid_coords",
          message: "点击坐标 x、y 需为 0 到 1 之间的归一化数值",
        };
      }
      if (button !== "left" && button !== "right" && button !== "double") {
        return {
          ok: false,
          status: 400,
          action: rawAction,
          error: "invalid_button",
          message: "button 仅支持 left、right 或 double",
        };
      }
      const { display: targetDisplay } = resolveTargetDisplay(
        typeof body.display === "number" ? body.display : undefined,
      );
      const absX = Math.round(targetDisplay.bounds.x + x * targetDisplay.bounds.width);
      const absY = Math.round(targetDisplay.bounds.y + y * targetDisplay.bounds.height);
      const helperBin = resolveNativeInputHelper();
      if (helperBin) {
        await execFileAsync(helperBin, ["click", String(absX), String(absY), button], { timeout: 5000 });
      } else {
        const jxa = [
          'ObjC.import("CoreGraphics");',
          'ObjC.import("unistd");',
          "function run(argv) {",
          "  const px = parseFloat(argv[0]);",
          "  const py = parseFloat(argv[1]);",
          "  const btn = argv[2];",
          "  const pt = $.CGPointMake(px, py);",
          "  $.CGWarpMouseCursorPosition(pt);",
          "  const moveEv = $.CGEventCreateMouseEvent(null, 5, pt, 0);",
          "  $.CGEventPost(0, moveEv);",
          "  $.usleep(22000);",
          '  if (btn === "right") {',
          "    const down = $.CGEventCreateMouseEvent(null, 3, pt, 1);",
          "    const up = $.CGEventCreateMouseEvent(null, 4, pt, 1);",
          "    $.CGEventPost(0, down);",
          "    $.usleep(30000);",
          "    $.CGEventPost(0, up);",
          "  } else {",
          "    const down1 = $.CGEventCreateMouseEvent(null, 1, pt, 0);",
          "    const up1 = $.CGEventCreateMouseEvent(null, 2, pt, 0);",
          "    $.CGEventPost(0, down1);",
          "    $.usleep(30000);",
          "    $.CGEventPost(0, up1);",
          '    if (btn === "double") {',
          "      $.usleep(45000);",
          "      const down2 = $.CGEventCreateMouseEvent(null, 1, pt, 0);",
          "      const up2 = $.CGEventCreateMouseEvent(null, 2, pt, 0);",
          "      $.CGEventSetIntegerValueField(down2, 1, 2);",
          "      $.CGEventSetIntegerValueField(up2, 1, 2);",
          "      $.CGEventPost(0, down2);",
          "      $.usleep(25000);",
          "      $.CGEventPost(0, up2);",
          "    }",
          "  }",
          "}",
        ].join("\n");
        await execFileAsync(
          "/usr/bin/osascript",
          ["-l", "JavaScript", "-e", jxa, String(absX), String(absY), button],
          { timeout: 5000 },
        );
      }
      const coordLabel = `(${Math.round(x * 100)}%, ${Math.round(y * 100)}%) ${button}`;
      return { ok: true, action: rawAction, detail: `已点击 ${coordLabel}` };
    }

    if (action === "move") {
      const x = body.x;
      const y = body.y;
      if (
        typeof x !== "number" ||
        !Number.isFinite(x) ||
        x < 0 ||
        x > 1 ||
        typeof y !== "number" ||
        !Number.isFinite(y) ||
        y < 0 ||
        y > 1
      ) {
        return {
          ok: false,
          status: 400,
          action: rawAction,
          error: "invalid_coords",
          message: "坐标 x、y 需为 0 到 1 之间的归一化数值",
        };
      }
      const { display: targetDisplay } = resolveTargetDisplay(
        typeof body.display === "number" ? body.display : undefined,
      );
      const absX = Math.round(targetDisplay.bounds.x + x * targetDisplay.bounds.width);
      const absY = Math.round(targetDisplay.bounds.y + y * targetDisplay.bounds.height);
      const jxa = [
        'ObjC.import("CoreGraphics");',
        "function run(argv) {",
        "  const pt = $.CGPointMake(parseFloat(argv[0]), parseFloat(argv[1]));",
        "  $.CGWarpMouseCursorPosition(pt);",
        "  const moveEv = $.CGEventCreateMouseEvent(null, 5, pt, 0);",
        "  $.CGEventPost(0, moveEv);",
        "}",
      ].join("\n");
      await execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e", jxa, String(absX), String(absY)], {
        timeout: 5000,
      });
      return { ok: true, action: rawAction, detail: `已移动光标 (${Math.round(x * 100)}%, ${Math.round(y * 100)}%)` };
    }

    if (action === "mouse_down" || action === "mouse_up") {
      const x = body.x;
      const y = body.y;
      const button = typeof body.button === "string" ? body.button.trim() : "left";
      if (
        typeof x !== "number" ||
        !Number.isFinite(x) ||
        x < 0 ||
        x > 1 ||
        typeof y !== "number" ||
        !Number.isFinite(y) ||
        y < 0 ||
        y > 1
      ) {
        return {
          ok: false,
          status: 400,
          action: rawAction,
          error: "invalid_coords",
          message: "坐标 x、y 需为 0 到 1 之间的归一化数值",
        };
      }
      if (button !== "left" && button !== "right") {
        return {
          ok: false,
          status: 400,
          action: rawAction,
          error: "invalid_button",
          message: "button 仅支持 left 或 right",
        };
      }
      const { display: targetDisplay } = resolveTargetDisplay(
        typeof body.display === "number" ? body.display : undefined,
      );
      const absX = Math.round(targetDisplay.bounds.x + x * targetDisplay.bounds.width);
      const absY = Math.round(targetDisplay.bounds.y + y * targetDisplay.bounds.height);
      const eventType =
        action === "mouse_down" ? (button === "right" ? 3 : 1) : button === "right" ? 4 : 2;
      const btnCode = button === "right" ? 1 : 0;
      const jxa = [
        'ObjC.import("CoreGraphics");',
        "function run(argv) {",
        "  const pt = $.CGPointMake(parseFloat(argv[0]), parseFloat(argv[1]));",
        "  const evType = parseInt(argv[2], 10);",
        "  const btn = parseInt(argv[3], 10);",
        "  $.CGWarpMouseCursorPosition(pt);",
        "  const ev = $.CGEventCreateMouseEvent(null, evType, pt, btn);",
        "  $.CGEventPost(0, ev);",
        "}",
      ].join("\n");
      await execFileAsync(
        "/usr/bin/osascript",
        ["-l", "JavaScript", "-e", jxa, String(absX), String(absY), String(eventType), String(btnCode)],
        { timeout: 5000 },
      );
      return { ok: true, action: rawAction, detail: `${action} (${Math.round(x * 100)}%, ${Math.round(y * 100)}%)` };
    }

    if (action === "drag") {
      const fromX = typeof body.fromX === "number" ? body.fromX : body.x;
      const fromY = typeof body.fromY === "number" ? body.fromY : body.y;
      const toX = body.toX;
      const toY = body.toY;
      if (
        typeof fromX !== "number" ||
        !Number.isFinite(fromX) ||
        fromX < 0 ||
        fromX > 1 ||
        typeof fromY !== "number" ||
        !Number.isFinite(fromY) ||
        fromY < 0 ||
        fromY > 1 ||
        typeof toX !== "number" ||
        !Number.isFinite(toX) ||
        toX < 0 ||
        toX > 1 ||
        typeof toY !== "number" ||
        !Number.isFinite(toY) ||
        toY < 0 ||
        toY > 1
      ) {
        return {
          ok: false,
          status: 400,
          action: rawAction,
          error: "invalid_coords",
          message: "拖拽坐标 fromX/fromY/toX/toY 需为 0 到 1 之间的归一化数值",
        };
      }
      const { display: targetDisplay } = resolveTargetDisplay(
        typeof body.display === "number" ? body.display : undefined,
      );
      const sx = Math.round(targetDisplay.bounds.x + fromX * targetDisplay.bounds.width);
      const sy = Math.round(targetDisplay.bounds.y + fromY * targetDisplay.bounds.height);
      const ex = Math.round(targetDisplay.bounds.x + toX * targetDisplay.bounds.width);
      const ey = Math.round(targetDisplay.bounds.y + toY * targetDisplay.bounds.height);
      const steps =
        typeof body.steps === "number" && Number.isFinite(body.steps)
          ? Math.max(2, Math.min(20, Math.round(body.steps)))
          : 6;
      const jxa = [
        'ObjC.import("CoreGraphics");',
        'ObjC.import("unistd");',
        "function run(argv) {",
        "  const sx = parseFloat(argv[0]);",
        "  const sy = parseFloat(argv[1]);",
        "  const ex = parseFloat(argv[2]);",
        "  const ey = parseFloat(argv[3]);",
        "  const steps = parseInt(argv[4], 10);",
        "  const startPt = $.CGPointMake(sx, sy);",
        "  $.CGWarpMouseCursorPosition(startPt);",
        "  $.CGEventPost(0, $.CGEventCreateMouseEvent(null, 5, startPt, 0));",
        "  $.usleep(12000);",
        "  $.CGEventPost(0, $.CGEventCreateMouseEvent(null, 1, startPt, 0));",
        "  $.usleep(15000);",
        "  for (let i = 1; i <= steps; i++) {",
        "    const t = i / steps;",
        "    const pt = $.CGPointMake(Math.round(sx + (ex - sx) * t), Math.round(sy + (ey - sy) * t));",
        "    $.CGEventPost(0, $.CGEventCreateMouseEvent(null, 6, pt, 0));",
        "    $.usleep(10000);",
        "  }",
        "  const endPt = $.CGPointMake(ex, ey);",
        "  $.CGEventPost(0, $.CGEventCreateMouseEvent(null, 2, endPt, 0));",
        "}",
      ].join("\n");
      await execFileAsync(
        "/usr/bin/osascript",
        ["-l", "JavaScript", "-e", jxa, String(sx), String(sy), String(ex), String(ey), String(steps)],
        { timeout: 5000 },
      );
      return { ok: true, action: rawAction, detail: "已完成拖拽" };
    }

    if (action === "scroll") {
      const dy = body.dy;
      const dx = body.dx === undefined ? 0 : body.dx;
      if (typeof dy !== "number" || !Number.isFinite(dy) || typeof dx !== "number" || !Number.isFinite(dx)) {
        return {
          ok: false,
          status: 400,
          action: rawAction,
          error: "invalid_scroll",
          message: "滚动量 dy / dx 需为有效数字",
        };
      }
      const clampedDy = Math.max(-5000, Math.min(5000, Math.round(dy)));
      const clampedDx = Math.max(-5000, Math.min(5000, Math.round(dx)));
      const hasCoords =
        typeof body.x === "number" &&
        Number.isFinite(body.x) &&
        body.x >= 0 &&
        body.x <= 1 &&
        typeof body.y === "number" &&
        Number.isFinite(body.y) &&
        body.y >= 0 &&
        body.y <= 1;
      let absX = null;
      let absY = null;
      if (hasCoords) {
        const { display: targetDisplay } = resolveTargetDisplay(
          typeof body.display === "number" ? body.display : undefined,
        );
        absX = Math.round(targetDisplay.bounds.x + body.x * targetDisplay.bounds.width);
        absY = Math.round(targetDisplay.bounds.y + body.y * targetDisplay.bounds.height);
      }
      const helperBin = resolveNativeInputHelper();
      if (helperBin) {
        const helperArgs = hasCoords
          ? ["scroll", String(clampedDx), String(clampedDy), String(absX), String(absY)]
          : ["scroll", String(clampedDx), String(clampedDy)];
        await execFileAsync(helperBin, helperArgs, { timeout: 5000 });
      } else {
        const jxa = [
          'ObjC.import("CoreGraphics");',
          'ObjC.import("unistd");',
          "function run(argv) {",
          "  const dY = parseInt(argv[0], 10);",
          "  const dX = parseInt(argv[1], 10);",
          "  if (argv.length >= 4 && argv[2] !== '' && argv[3] !== '') {",
          "    const px = parseFloat(argv[2]);",
          "    const py = parseFloat(argv[3]);",
          "    const pt = $.CGPointMake(px, py);",
          "    $.CGWarpMouseCursorPosition(pt);",
          "    const moveEv = $.CGEventCreateMouseEvent(null, 5, pt, 0);",
          "    $.CGEventPost(0, moveEv);",
          "    $.usleep(12000);",
          "  }",
          "  function pxToLines(px) {",
          "    if (px === 0) return 0;",
          "    const scaled = Math.round(px / 14);",
          "    return px > 0 ? Math.max(1, Math.min(18, scaled)) : Math.min(-1, Math.max(-18, scaled));",
          "  }",
          "  const ev = $.CGEventCreateScrollWheelEvent(null, 1, 2, pxToLines(dY), pxToLines(dX));",
          "  $.CGEventSetIntegerValueField(ev, 88, 0);",
          "  $.CGEventPost(0, ev);",
          "}",
        ].join("\n");
        const jxaArgs = hasCoords
          ? ["-l", "JavaScript", "-e", jxa, String(clampedDy), String(clampedDx), String(absX), String(absY)]
          : ["-l", "JavaScript", "-e", jxa, String(clampedDy), String(clampedDx)];
        await execFileAsync("/usr/bin/osascript", jxaArgs, { timeout: 5000 });
      }
      return { ok: true, action: rawAction, detail: `已滚动 dy=${clampedDy}, dx=${clampedDx}` };
    }

    if (action === "type_text") {
      const text = body.text;
      if (typeof text !== "string" || text.length === 0 || text.length > 2000) {
        return {
          ok: false,
          status: 400,
          action: rawAction,
          error: "invalid_text",
          message: "text 需为 1 到 2000 字符的非空字符串",
        };
      }
      // Save clipboard, write text via Electron native clipboard, paste via CoreGraphics Cmd+V
      // (works for ASCII, CJK, emoji, multiline without requiring System Events Automation permission)
      let prevClipboard = null;
      let clipboardModified = false;
      let pasteSucceeded = false;
      try {
        prevClipboard = clipboard.readText();
      } catch {
        prevClipboard = null;
      }
      try {
        clipboard.writeText(text);
        clipboardModified = true;
        await postCGKeyEvent(9, MODIFIER_FLAGS.cmd); // Cmd+V (kVK_ANSI_V = 9)
        pasteSucceeded = true;
      } finally {
        if (clipboardModified && prevClipboard !== null) {
          const restoreClipboard = () => {
            try {
              if (clipboard.readText() === text) {
                clipboard.writeText(prevClipboard);
              }
            } catch {
              // ignore
            }
          };
          if (pasteSucceeded) {
            const restoreTimer = setTimeout(restoreClipboard, 350);
            if (typeof restoreTimer.unref === "function") restoreTimer.unref();
          } else {
            restoreClipboard();
          }
        }
      }
      return { ok: true, action: rawAction, detail: `已输入 ${text.length} 个字符` };
    }

    if (action === "hotkey") {
      const rawKeyStr = typeof body.keys === "string" ? body.keys : typeof body.key === "string" ? body.key : "";
      const keys = rawKeyStr.trim();
      const parsed = parseHotkeyInMain(keys);
      if (!parsed) {
        return {
          ok: false,
          status: 400,
          action: rawAction,
          error: "invalid_hotkey",
          message: "无效的快捷键格式，例如 Return、Escape、Tab、cmd+c、cmd+v、space",
        };
      }
      if (typeof parsed.keyCode === "number") {
        await postCGKeyEvent(parsed.keyCode, parsed.flags);
      } else {
        const usingClause =
          parsed.appleModifiers.length > 0 ? ` using {${parsed.appleModifiers.join(", ")}}` : "";
        const escapedChar = (parsed.keyChar || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        await execFileAsync(
          "/usr/bin/osascript",
          ["-e", `tell application "System Events" to keystroke "${escapedChar}"${usingClause}`],
          { timeout: 5000 },
        );
      }
      return { ok: true, action: rawAction, detail: `已发送快捷键 ${keys}` };
    }

    if (action === "media_toggle") {
      const jxa = [
        'ObjC.import("AppKit");',
        'ObjC.import("CoreGraphics");',
        "function postMediaKey(down) {",
        "  const flags = down ? 0x0a00 : 0x0b00;",
        "  const data1 = (16 << 16) | flags;",
        "  const ev = $.NSEvent.otherEventWithTypeLocationModifierFlagsTimestampWindowNumberContextSubtypeData1Data2(",
        "    14, $.NSMakePoint(0, 0), flags, 0, 0, $(), 8, data1, -1",
        "  );",
        "  const cg = ev.CGEvent;",
        "  if (cg) $.CGEventPost($.kCGHIDEventTap, cg);",
        "}",
        "postMediaKey(true);",
        "postMediaKey(false);",
      ].join("\n");
      await execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e", jxa], { timeout: 5000 });
      return { ok: true, action: rawAction, detail: "已切换媒体播放状态" };
    }

    return {
      ok: false,
      status: 400,
      action: rawAction,
      error: "unsupported_bridge_action",
      message: `Electron 桥接不支持该动作: ${rawAction}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const denied =
      msg.includes("not allowed assistive access") ||
      msg.includes("ACCESSIBILITY_DENIED") ||
      msg.includes("(-10004)") ||
      msg.includes("(1002)");
    return {
      ok: false,
      status: denied ? 403 : 500,
      action: rawAction,
      error: denied ? "accessibility_denied" : `${action}_failed`,
      message: denied ? ACCESSIBILITY_HINT : msg,
    };
  }
}

function isAuthorizedBridgeRequest(req) {
  if (!bridgeToken) return false;
  const auth = req.headers.authorization;
  if (typeof auth !== "string" || !auth.startsWith("Bearer ")) return false;
  const provided = Buffer.from(auth.slice(7).trim(), "utf8");
  const expected = Buffer.from(bridgeToken, "utf8");
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(provided, expected);
}

function readBridgeJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > 256 * 1024) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendBridgeJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", String(Buffer.byteLength(body)));
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
}

// ── Unified Live <webview> Bridge (shares the user's visible BrowserSplitPane / LiveBrowserPanel) ──
/** @type {Map<string, { webContentsId: number, updatedAt: number }>} */
const liveBrowserWebviews = new Map();
/** @type {Map<number, Array<{ level: string, message: string, line?: number, sourceId?: string, at: number }>>} */
const liveWebviewConsoleLogs = new Map();
/** @type {Set<number>} */
const attachedLiveWebviewConsoleIds = new Set();

function normalizeLiveWebviewRoomId(roomId) {
  const s = typeof roomId === "string" ? roomId.trim() : "";
  return s || "default";
}

function attachLiveWebviewConsoleListener(wc) {
  if (!wc || wc.isDestroyed() || attachedLiveWebviewConsoleIds.has(wc.id)) return;
  attachedLiveWebviewConsoleIds.add(wc.id);
  const id = wc.id;
  const levels = ["verbose", "info", "warning", "error"];
  const onConsole = (_event, level, message, line, sourceId) => {
    let buf = liveWebviewConsoleLogs.get(id);
    if (!buf) {
      buf = [];
      liveWebviewConsoleLogs.set(id, buf);
    }
    buf.push({
      level: levels[level] || String(level),
      message: String(message ?? "").slice(0, 2000),
      ...(typeof line === "number" ? { line } : {}),
      ...(typeof sourceId === "string" && sourceId ? { sourceId } : {}),
      at: Date.now(),
    });
    if (buf.length > 120) {
      buf.splice(0, buf.length - 120);
    }
  };
  wc.on("console-message", onConsole);
  wc.once("destroyed", () => {
    attachedLiveWebviewConsoleIds.delete(id);
    liveWebviewConsoleLogs.delete(id);
    for (const [k, entry] of liveBrowserWebviews.entries()) {
      if (entry.webContentsId === id) {
        liveBrowserWebviews.delete(k);
      }
    }
  });
}

function registerLiveBrowserWebview(roomId, webContentsId) {
  const wcId = Number(webContentsId);
  if (!Number.isFinite(wcId) || wcId <= 0) {
    return { ok: false, error: "invalid_webcontents_id" };
  }
  const wc = webContents.fromId(wcId);
  if (!wc || wc.isDestroyed()) {
    return { ok: false, error: "webcontents_not_found" };
  }
  const normRoom = normalizeLiveWebviewRoomId(roomId);
  liveBrowserWebviews.set(normRoom, { webContentsId: wcId, updatedAt: Date.now() });
  attachLiveWebviewConsoleListener(wc);
  return { ok: true, roomId: normRoom, webContentsId: wcId };
}

function unregisterLiveBrowserWebview(roomId, webContentsId) {
  const normRoom = normalizeLiveWebviewRoomId(roomId);
  const existing = liveBrowserWebviews.get(normRoom);
  if (existing && (webContentsId === undefined || existing.webContentsId === Number(webContentsId))) {
    liveBrowserWebviews.delete(normRoom);
  }
  return { ok: true };
}

function getLiveBrowserWebview(roomId) {
  const normRoom = normalizeLiveWebviewRoomId(roomId);
  const exact = liveBrowserWebviews.get(normRoom);
  if (exact) {
    const wc = webContents.fromId(exact.webContentsId);
    if (wc && !wc.isDestroyed()) {
      return wc;
    }
    liveBrowserWebviews.delete(normRoom);
  }
  if (normRoom === "default") {
    let latest = null;
    for (const [k, entry] of liveBrowserWebviews.entries()) {
      const wc = webContents.fromId(entry.webContentsId);
      if (!wc || wc.isDestroyed()) {
        liveBrowserWebviews.delete(k);
        continue;
      }
      if (!latest || entry.updatedAt > latest.updatedAt) {
        latest = { wc, updatedAt: entry.updatedAt };
      }
    }
    if (latest) return latest.wc;
  }
  return null;
}

function notifyRendererBrowserAiNavigate(payload) {
  // Silent by default: only reveal/auto-open renderer browser pane when revealScreen / reveal is explicitly true
  if (!payload || (payload.reveal !== true && payload.revealScreen !== true)) {
    return;
  }
  try {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send("browser:ai-navigate", {
        ...payload,
        reveal: true,
      });
    }
  } catch {
    // ignore IPC send failures during shutdown
  }
}

function buildLiveWebviewStatus(wc, normRoom) {
  const url = wc.getURL() || "";
  const title = wc.getTitle() || "";
  return {
    ok: true,
    attached: true,
    running: true,
    url,
    title,
    roomId: normRoom,
    backend: "electron",
    liveWebview: true,
    tabs: [
      {
        id: `wv-${wc.id}`,
        url: url || "about:blank",
        title: title || url || "Live Tab",
        active: true,
      },
    ],
  };
}

function getLiveWebviewStatusPayload(roomId) {
  const normRoom = normalizeLiveWebviewRoomId(roomId);
  const wc = getLiveBrowserWebview(normRoom);
  if (!wc) {
    return { ok: false, attached: false, running: false, roomId: normRoom };
  }
  return buildLiveWebviewStatus(wc, normRoom);
}

async function navigateLiveBrowserWebview(body) {
  const normRoom = normalizeLiveWebviewRoomId(body?.roomId);
  const url = typeof body?.url === "string" ? body.url.trim() : "";
  const botName = typeof body?.botName === "string" ? body.botName.trim() : undefined;
  const reveal = body?.revealScreen === true || body?.reveal === true;
  if (!url) {
    return { ok: false, attached: false, error: "missing_url" };
  }
  // Only notify renderer to auto-open BrowserSplitPane when reveal === true
  if (reveal) {
    notifyRendererBrowserAiNavigate({ roomId: normRoom, url, reveal: true, ...(botName ? { botName } : {}) });
  }

  let wc = getLiveBrowserWebview(normRoom);
  if (!wc && reveal) {
    // Wait briefly for newly-opened BrowserSplitPane <webview> to mount and register
    const deadline = Date.now() + 1400;
    while (!wc && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 120));
      wc = getLiveBrowserWebview(normRoom);
    }
  }
  if (!wc) {
    return { ok: false, attached: false, roomId: normRoom, error: "no_live_webview" };
  }

  try {
    const currentUrl = wc.getURL() || "";
    if (currentUrl !== url) {
      await wc.loadURL(url);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("ERR_ABORTED")) {
      return { ok: false, attached: true, running: true, roomId: normRoom, error: msg };
    }
  }

  await new Promise((r) => setTimeout(r, 150));
  return buildLiveWebviewStatus(wc, normRoom);
}

async function captureLiveWebviewScreenshot(roomId, opts = {}) {
  const normRoom = normalizeLiveWebviewRoomId(roomId);
  const wc = getLiveBrowserWebview(normRoom);
  if (!wc) {
    return { ok: false, attached: false, roomId: normRoom, error: "no_live_webview" };
  }
  try {
    const img = await wc.capturePage();
    const size = img.getSize();
    const format = opts.format === "png" ? "png" : "jpeg";
    const quality = Math.max(10, Math.min(100, Math.round(Number(opts.quality) || 80)));
    const dataUrl =
      format === "png"
        ? `data:image/png;base64,${img.toPNG().toString("base64")}`
        : `data:image/jpeg;base64,${img.toJPEG(quality).toString("base64")}`;
    return {
      ok: true,
      attached: true,
      dataUrl,
      url: wc.getURL() || "",
      title: wc.getTitle() || "",
      width: size.width || 1280,
      height: size.height || 840,
      roomId: normRoom,
      backend: "electron",
      liveWebview: true,
    };
  } catch (err) {
    return {
      ok: false,
      attached: true,
      roomId: normRoom,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function executeLiveWebviewAction(body) {
  const normRoom = normalizeLiveWebviewRoomId(body?.roomId);
  const wc = getLiveBrowserWebview(normRoom);
  if (!wc) {
    return { ok: false, attached: false, roomId: normRoom, error: "no_live_webview" };
  }

  const action = String(body?.action ?? "").trim();
  const selector = typeof body?.selector === "string" ? body.selector.trim() : "";
  const text = typeof body?.text === "string" ? body.text : "";
  const expectedOrigin = typeof body?.expectedOrigin === "string" ? body.expectedOrigin.trim() : "";
  const key = typeof body?.key === "string" ? body.key : "";
  const x = typeof body?.x === "number" && Number.isFinite(body.x) ? body.x : null;
  const y = typeof body?.y === "number" && Number.isFinite(body.y) ? body.y : null;
  const deltaX = typeof body?.deltaX === "number" && Number.isFinite(body.deltaX) ? body.deltaX : 0;
  const deltaY = typeof body?.deltaY === "number" && Number.isFinite(body.deltaY) ? body.deltaY : 400;
  const script =
    typeof body?.script === "string"
      ? body.script
      : typeof body?.expression === "string"
        ? body.expression
        : "";

  try {
    if (action === "reload") {
      wc.reload();
      await new Promise((r) => setTimeout(r, 120));
      return buildLiveWebviewStatus(wc, normRoom);
    }

    if (action === "back") {
      if (wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack()) {
        if (wc.navigationHistory) wc.navigationHistory.goBack();
        else wc.goBack();
      }
      await new Promise((r) => setTimeout(r, 120));
      return buildLiveWebviewStatus(wc, normRoom);
    }

    if (action === "forward") {
      if (wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward()) {
        if (wc.navigationHistory) wc.navigationHistory.goForward();
        else wc.goForward();
      }
      await new Promise((r) => setTimeout(r, 120));
      return buildLiveWebviewStatus(wc, normRoom);
    }

    if (action === "console") {
      return {
        ...buildLiveWebviewStatus(wc, normRoom),
        consoleLogs: (liveWebviewConsoleLogs.get(wc.id) ?? []).slice(-60),
      };
    }

    if (action === "eval") {
      const evalResult = await wc.executeJavaScript(script, true);
      return {
        ...buildLiveWebviewStatus(wc, normRoom),
        evalResult,
      };
    }

    if (action === "read_dom") {
      const domSnapshot = await wc.executeJavaScript(
        `(() => {
          const text = (document.body?.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 6000);
          const headings = Array.from(document.querySelectorAll("h1,h2,h3")).slice(0, 20).map((el) => ({
            tag: el.tagName.toLowerCase(),
            text: (el.textContent || "").trim().slice(0, 140),
          }));
          const links = Array.from(document.querySelectorAll("a[href]")).slice(0, 30).map((el) => ({
            text: (el.textContent || "").trim().slice(0, 80),
            href: el.getAttribute("href") || "",
          }));
          const inputs = Array.from(document.querySelectorAll("input,textarea,select,button")).slice(0, 30).map((el) => ({
            tag: el.tagName.toLowerCase(),
            type: el.getAttribute("type") || undefined,
            name: el.getAttribute("name") || undefined,
            id: el.id || undefined,
            placeholder: el.getAttribute("placeholder") || undefined,
            text: (el.textContent || "").trim().slice(0, 60) || undefined,
          }));
          return { url: location.href, title: document.title, text, headings, links, inputs };
        })()`,
        false,
      );
      return {
        ...buildLiveWebviewStatus(wc, normRoom),
        evalResult: domSnapshot,
      };
    }

    if (action === "click") {
      let focusedEditable = false;
      if (selector) {
        const res = await wc.executeJavaScript(
          `(() => {
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return { found: false };
            el.scrollIntoView({ block: "center", inline: "center" });
            if (typeof el.focus === "function") el.focus();
            if (typeof el.click === "function") el.click();
            const tag = (el.tagName || "").toUpperCase();
            return { found: true, focusedEditable: tag === "INPUT" || tag === "TEXTAREA" || Boolean(el.isContentEditable) };
          })()`,
          true,
        );
        if (!res?.found) {
          return { ...buildLiveWebviewStatus(wc, normRoom), ok: false, error: `Element not found: ${selector}` };
        }
        focusedEditable = Boolean(res.focusedEditable);
      } else if (x !== null && y !== null) {
        const ix = Math.round(x);
        const iy = Math.round(y);
        wc.sendInputEvent({ type: "mouseMove", x: ix, y: iy });
        wc.sendInputEvent({ type: "mouseDown", x: ix, y: iy, button: "left", clickCount: 1 });
        wc.sendInputEvent({ type: "mouseUp", x: ix, y: iy, button: "left", clickCount: 1 });
        const res = await wc.executeJavaScript(
          `(() => {
            const el = document.elementFromPoint(${ix}, ${iy});
            if (!el) return { focusedEditable: false };
            const tag = (el.tagName || "").toUpperCase();
            return { focusedEditable: tag === "INPUT" || tag === "TEXTAREA" || Boolean(el.isContentEditable) };
          })()`,
          false,
        );
        focusedEditable = Boolean(res?.focusedEditable);
      }
      await new Promise((r) => setTimeout(r, 80));
      return { ...buildLiveWebviewStatus(wc, normRoom), focusedEditable };
    }

    if (action === "type") {
      if (expectedOrigin) {
        let actualOrigin = "";
        try {
          const parsed = new URL(wc.getURL() || "");
          const host = parsed.hostname.toLowerCase();
          if (parsed.protocol === "https:" || (parsed.protocol === "http:" && (host === "localhost" || host === "127.0.0.1"))) {
            actualOrigin = parsed.origin;
          }
        } catch {
          actualOrigin = "";
        }
        if (!actualOrigin || actualOrigin !== expectedOrigin) {
          return {
            ...buildLiveWebviewStatus(wc, normRoom),
            ok: false,
            error: `origin_mismatch: expected ${expectedOrigin}, got ${actualOrigin || "unknown"}`,
          };
        }
      }
      if (selector) {
        const res = await wc.executeJavaScript(
          `(() => {
            const expected = ${JSON.stringify(expectedOrigin)};
            if (expected && location.origin !== expected) return { found: false, originMismatch: true };
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return { found: false };
            el.scrollIntoView({ block: "center", inline: "center" });
            if (typeof el.focus === "function") el.focus();
            if ("value" in el) {
              el.value = ${JSON.stringify(text)};
              el.dispatchEvent(new Event("input", { bubbles: true }));
              el.dispatchEvent(new Event("change", { bubbles: true }));
            } else if (el.isContentEditable) {
              el.textContent = ${JSON.stringify(text)};
              el.dispatchEvent(new Event("input", { bubbles: true }));
            }
            return { found: true };
          })()`,
          true,
        );
        if (res?.originMismatch) {
          return { ...buildLiveWebviewStatus(wc, normRoom), ok: false, error: `origin_mismatch: expected ${expectedOrigin}` };
        }
        if (!res?.found) {
          return { ...buildLiveWebviewStatus(wc, normRoom), ok: false, error: `Element not found: ${selector}` };
        }
      } else if (text) {
        await wc.insertText(text);
      }
      return buildLiveWebviewStatus(wc, normRoom);
    }

    if (action === "scroll" || action === "wheel") {
      await wc.executeJavaScript(`window.scrollBy(${Math.round(deltaX)}, ${Math.round(deltaY)});`, false);
      return buildLiveWebviewStatus(wc, normRoom);
    }

    if (action === "press" || action === "key") {
      const k = key || text || "Enter";
      wc.sendInputEvent({ type: "keyDown", keyCode: k });
      if (k.length === 1) {
        wc.sendInputEvent({ type: "char", keyCode: k });
      }
      wc.sendInputEvent({ type: "keyUp", keyCode: k });
      return buildLiveWebviewStatus(wc, normRoom);
    }

    // Actions like set_profile, detach, dock_background, open_system_chrome, new_tab, close_tab
    // fall through to the existing browserHost / server handler
    return { ok: false, attached: false, roomId: normRoom, error: `unsupported_live_webview_action:${action}` };
  } catch (err) {
    return {
      ...buildLiveWebviewStatus(wc, normRoom),
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function ensureElectronBridgeServer() {
  if (bridgeServer && bridgeUrl && bridgeToken) {
    return { url: bridgeUrl, token: bridgeToken };
  }
  const token = crypto.randomBytes(24).toString("hex");
  const srv = http.createServer(async (req, res) => {
    if (!isAuthorizedBridgeRequest(req)) {
      sendBridgeJson(res, 401, { ok: false, error: "unauthorized" });
      return;
    }

    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = reqUrl.pathname;
    const method = (req.method || "GET").toUpperCase();

    try {
      if (method === "GET" && pathname === "/permissions") {
        sendBridgeJson(res, 200, await probeNativeMacPermissions({ interactive: false }));
        return;
      }

      if (method === "POST" && pathname === "/permissions/prompt") {
        const body = await readBridgeJsonBody(req);
        const promptRes = await promptNativeMacPermission(body?.permissionId);
        const permissions = await probeNativeMacPermissions({
          interactive: body?.permissionId === "folders",
        });
        sendBridgeJson(res, promptRes.ok ? 200 : 400, { ...promptRes, permissions });
        return;
      }

      if (method === "GET" && pathname === "/remote-control/screen") {
        const widthParam = reqUrl.searchParams.get("width");
        const scaleParam = reqUrl.searchParams.get("scale");
        const displayParam = reqUrl.searchParams.get("display");
        const qualityParam = reqUrl.searchParams.get("quality");
        const width = widthParam !== null ? Number(widthParam) : undefined;
        const scale = scaleParam !== null ? Number(scaleParam) : undefined;
        const display = displayParam !== null ? Number(displayParam) : undefined;
        const quality = qualityParam !== null ? Number(qualityParam) : undefined;
        const shot = await captureScreenInElectron({
          width: Number.isFinite(width) ? width : undefined,
          scale: Number.isFinite(scale) ? scale : undefined,
          display: Number.isFinite(display) ? display : undefined,
          quality: Number.isFinite(quality) ? quality : undefined,
        });
        if (!shot.ok) {
          sendBridgeJson(res, shot.status || 500, shot);
          return;
        }
        res.statusCode = 200;
        res.setHeader("Content-Type", shot.mime);
        res.setHeader("Content-Length", String(shot.buffer.length));
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Image-Width", String(shot.width));
        res.setHeader("X-Image-Height", String(shot.height));
        res.setHeader("X-Display-Width", String(shot.displayWidth));
        res.setHeader("X-Display-Height", String(shot.displayHeight));
        res.setHeader("X-Capture-Source", shot.source);
        res.end(shot.buffer);
        return;
      }

      if (method === "POST" && pathname === "/remote-control/action") {
        const body = await readBridgeJsonBody(req);
        const result = await executeRemoteActionInElectron(body);
        sendBridgeJson(res, result.status ?? (result.ok ? 200 : 400), result);
        return;
      }

      if (method === "GET" && pathname === "/browser-webview/status") {
        const roomId = reqUrl.searchParams.get("roomId") || undefined;
        const result = getLiveWebviewStatusPayload(roomId);
        sendBridgeJson(res, 200, result);
        return;
      }

      if (method === "POST" && pathname === "/browser-webview/navigate") {
        const body = await readBridgeJsonBody(req);
        const result = await navigateLiveBrowserWebview(body);
        sendBridgeJson(res, 200, result);
        return;
      }

      if (method === "GET" && pathname === "/browser-webview/screenshot") {
        const roomId = reqUrl.searchParams.get("roomId") || undefined;
        const format = reqUrl.searchParams.get("format") || "jpeg";
        const qualityParam = reqUrl.searchParams.get("quality");
        const quality = qualityParam !== null ? Number(qualityParam) : 80;
        const result = await captureLiveWebviewScreenshot(roomId, {
          format,
          quality: Number.isFinite(quality) ? quality : 80,
        });
        sendBridgeJson(res, 200, result);
        return;
      }

      if (method === "POST" && pathname === "/browser-webview/action") {
        const body = await readBridgeJsonBody(req);
        const result = await executeLiveWebviewAction(body);
        sendBridgeJson(res, 200, result);
        return;
      }

      if (method === "GET" && pathname === "/browser/status") {
        const roomId = reqUrl.searchParams.get("roomId") || undefined;
        const result = browserHost.getStatus(roomId);
        sendBridgeJson(res, result.status ?? (result.ok ? 200 : 400), result);
        return;
      }

      if (method === "POST" && pathname === "/browser/launch") {
        const body = await readBridgeJsonBody(req);
        const result = await browserHost.launch(body);
        sendBridgeJson(res, result.status ?? (result.ok ? 200 : 400), result);
        return;
      }

      if (method === "POST" && pathname === "/browser/navigate") {
        const body = await readBridgeJsonBody(req);
        const result = await browserHost.navigate(body);
        sendBridgeJson(res, result.status ?? (result.ok ? 200 : 400), result);
        return;
      }

      if (method === "GET" && pathname === "/browser/screenshot") {
        const roomId = reqUrl.searchParams.get("roomId") || undefined;
        const format = reqUrl.searchParams.get("format") || undefined;
        const qualityParam = reqUrl.searchParams.get("quality");
        const quality = qualityParam !== null ? Number(qualityParam) : undefined;
        const result = await browserHost.captureScreenshot(roomId, {
          format,
          quality: Number.isFinite(quality) ? quality : undefined,
        });
        sendBridgeJson(res, result.status ?? (result.ok ? 200 : 400), result);
        return;
      }

      if (method === "POST" && pathname === "/browser/action") {
        const body = await readBridgeJsonBody(req);
        const result = await browserHost.dispatchAction(body);
        sendBridgeJson(res, result.status ?? (result.ok ? 200 : 400), result);
        return;
      }

      if (method === "POST" && pathname === "/browser/split-attach") {
        const body = await readBridgeJsonBody(req);
        const result = await browserHost.attachSplit(body);
        sendBridgeJson(res, result.status ?? (result.ok ? 200 : 400), result);
        return;
      }

      if (method === "POST" && pathname === "/browser/split-bounds") {
        const body = await readBridgeJsonBody(req);
        const result = browserHost.updateSplitBounds(body);
        sendBridgeJson(res, result.status ?? (result.ok ? 200 : 400), result);
        return;
      }

      if (method === "POST" && pathname === "/browser/split-detach") {
        const body = await readBridgeJsonBody(req);
        const result = browserHost.detachSplit(body);
        sendBridgeJson(res, result.status ?? (result.ok ? 200 : 400), result);
        return;
      }

      if (method === "GET" && pathname === "/browser/profiles") {
        const roomId = reqUrl.searchParams.get("roomId") || undefined;
        sendBridgeJson(res, 200, browserHost.listProfiles(roomId));
        return;
      }

      if (method === "POST" && pathname === "/browser/profiles") {
        const body = await readBridgeJsonBody(req);
        const result = await browserHost.createProfile(body);
        sendBridgeJson(res, result.status ?? (result.ok ? 200 : 400), result);
        return;
      }

      if (method === "POST" && pathname === "/browser/stop") {
        const body = await readBridgeJsonBody(req);
        const result = browserHost.stopRoom(body?.roomId, { all: Boolean(body?.all) });
        sendBridgeJson(res, 200, result);
        return;
      }

      sendBridgeJson(res, 404, { ok: false, error: "not_found" });
    } catch (err) {
      sendBridgeJson(res, 500, {
        ok: false,
        error: "bridge_internal_error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  await new Promise((resolve, reject) => {
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = srv.address();
  if (!addr || typeof addr === "string") {
    srv.close();
    throw new Error("Failed to bind Electron main bridge server");
  }

  bridgeServer = srv;
  bridgeToken = token;
  bridgeUrl = `http://127.0.0.1:${addr.port}`;
  return { url: bridgeUrl, token: bridgeToken };
}

function closeElectronBridgeServer() {
  const srv = bridgeServer;
  bridgeServer = null;
  bridgeUrl = null;
  bridgeToken = null;
  if (!srv) return;
  try {
    srv.close();
  } catch {
    // ignore
  }
}

function isPortListening(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    socket.setTimeout(400);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    const fail = () => {
      socket.destroy();
      resolve(false);
    };
    socket.once("error", fail);
    socket.once("timeout", fail);
  });
}

const FULL_PATH = [
  `${process.env.HOME || ""}/.npm-global/bin`,
  "/opt/homebrew/bin",
  "/usr/local/bin",
  process.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin",
].filter(Boolean).join(":");

function readOwnBundleVersion() {
  const candidates = [
    path.join(REPO_ROOT, "package.json"),
    path.resolve(__dirname, "../package.json"),
  ];
  for (const pkgPath of candidates) {
    try {
      if (fs.existsSync(pkgPath)) {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
        if (typeof parsed?.version === "string" && parsed.version.trim()) {
          return parsed.version.trim();
        }
      }
    } catch {
      // try next candidate
    }
  }
  try {
    const appVer = app.getVersion?.();
    if (typeof appVer === "string" && appVer.trim()) return appVer.trim();
  } catch {
    // ignore
  }
  return null;
}

async function fetchJsonWithTimeout(url, timeoutMs = 1500) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function listListeningPidsOnPort(port) {
  if (process.platform === "win32") return [];
  const lsofBin = fs.existsSync("/usr/sbin/lsof") ? "/usr/sbin/lsof" : "lsof";
  try {
    const stdout = execFileSync(lsofBin, [`-tiTCP:${port}`, "-sTCP:LISTEN"], {
      timeout: 2000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return Array.from(
      new Set(
        stdout
          .split(/\s+/)
          .map((s) => Number.parseInt(s.trim(), 10))
          .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid),
      ),
    );
  } catch {
    return [];
  }
}

async function terminateProcessOnPort(port) {
  if (process.platform === "win32") return;
  const termPids = listListeningPidsOnPort(port);
  for (const pid of termPids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // already exited or inaccessible
    }
  }
  const termDeadline = Date.now() + 900;
  while (Date.now() < termDeadline) {
    if (!(await isPortListening(port))) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  const killPids = listListeningPidsOnPort(port);
  for (const pid of killPids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already exited
    }
  }
  const killDeadline = Date.now() + 600;
  while (Date.now() < killDeadline) {
    if (!(await isPortListening(port))) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

function sendSignalToProcessGroup(pid, signal) {
  if (typeof pid !== "number" || pid <= 0) return;
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // fall back to direct pid if not a process group leader
    }
  }
  try {
    process.kill(pid, signal);
  } catch {
    // already exited
  }
}

function isPidAlive(pid) {
  if (typeof pid !== "number" || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killSpawnedServerSync(forceKill = false) {
  const proc = spawnedServer;
  if (!proc) return;
  spawnedServer = null;
  const pid = proc.pid;
  const sig = forceKill ? "SIGKILL" : "SIGTERM";
  if (typeof pid === "number" && pid > 0) {
    sendSignalToProcessGroup(pid, sig);
  } else {
    try {
      if (!proc.killed) proc.kill(sig);
    } catch {
      // ignore
    }
  }
}

async function killSpawnedServerAsync() {
  const proc = spawnedServer;
  if (!proc) return;
  spawnedServer = null;
  const pid = proc.pid;
  if (typeof pid !== "number" || pid <= 0) {
    try {
      if (!proc.killed) proc.kill("SIGTERM");
    } catch {
      // ignore
    }
    return;
  }
  sendSignalToProcessGroup(pid, "SIGTERM");
  const deadline = Date.now() + 1200;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid) && proc.exitCode !== null) return;
    if (!isPidAlive(pid)) return;
    await new Promise((r) => setTimeout(r, 80));
  }
  if (isPidAlive(pid)) {
    sendSignalToProcessGroup(pid, "SIGKILL");
  }
}

async function ensureLocalServer() {
  const bridge = await ensureElectronBridgeServer().catch((err) => {
    console.error("[3pace] failed to start Electron main bridge:", err);
    return null;
  });

  if (await isPortListening(SERVER_PORT)) {
    const isOwnLiveServer = Boolean(
      spawnedServer && !spawnedServer.killed && spawnedServer.exitCode === null,
    );
    const health = await fetchJsonWithTimeout(`http://127.0.0.1:${SERVER_PORT}/api/health`, 1500);
    if (isOwnLiveServer && health) {
      return;
    }

    const updater = await fetchJsonWithTimeout(`http://127.0.0.1:${SERVER_PORT}/api/updater/status`, 1500);
    const ownVersion = readOwnBundleVersion();
    const runningVersion = typeof updater?.currentVersion === "string" ? updater.currentVersion.trim() : null;

    // Only reuse an externally started server when no Electron bridge is needed;
    // when Electron bridge is active, any server not spawned by this Electron instance has no/stale bridge.
    if (!bridge && health && (!ownVersion || (runningVersion && runningVersion === ownVersion))) {
      return;
    }

    console.warn(
      `[3pace] replacing existing server on port ${SERVER_PORT} (own=${isOwnLiveServer}, bridge=${Boolean(bridge)}, running=${runningVersion ?? "unknown"}, bundle=${ownVersion ?? "unknown"})`,
    );
    await terminateProcessOnPort(SERVER_PORT);
  }

  const bridgeEnv = bridge
    ? {
        THREE_PACE_ELECTRON_BRIDGE_URL: bridge.url,
        THREE_PACE_ELECTRON_BRIDGE_TOKEN: bridge.token,
      }
    : {};

  const bundledServerCandidates = [
    path.join(REPO_ROOT, "packages/server/dist/server-bundle.mjs"),
    path.join(REPO_ROOT, "server-bundle.mjs"),
  ];
  const bundledServer = bundledServerCandidates.find((candidate) => fs.existsSync(candidate));
  const useProcessGroup = process.platform !== "win32";

  const devCockpitEnv = IS_DEV_COCKPIT
    ? {
        THREE_PACE_MODE: "dev",
        THREE_PACE_DATA_DIR: process.env.THREE_PACE_DATA_DIR || path.join(os.homedir(), ".3pace-dev"),
      }
    : {};

  if (bundledServer) {
    spawnedServer = spawn(process.execPath, [bundledServer], {
      cwd: REPO_ROOT,
      stdio: "inherit",
      detached: useProcessGroup,
      env: {
        ...process.env,
        ...bridgeEnv,
        ...devCockpitEnv,
        ELECTRON_RUN_AS_NODE: "1",
        PATH: FULL_PATH,
        PORT: String(SERVER_PORT),
      },
    });
  } else {
    const tsxBin = path.join(REPO_ROOT, "node_modules/.bin/tsx");
    const cliEntry = path.join(REPO_ROOT, "packages/server/src/cli.ts");
    const cmd = fs.existsSync(tsxBin) ? tsxBin : "pnpm";
    const args = fs.existsSync(tsxBin) ? [cliEntry] : ["--filter", "@3pace/server", "start"];

    spawnedServer = spawn(cmd, args, {
      cwd: REPO_ROOT,
      stdio: "inherit",
      detached: useProcessGroup,
      env: { ...process.env, ...bridgeEnv, ...devCockpitEnv, PATH: FULL_PATH, PORT: String(SERVER_PORT) },
    });
  }

  const childRef = spawnedServer;
  childRef.on("error", (err) => {
    console.error("[3pace] failed to spawn embedded server:", err);
    if (spawnedServer === childRef) {
      spawnedServer = null;
    }
  });
  childRef.on("exit", (code, signal) => {
    if (spawnedServer === childRef) {
      spawnedServer = null;
    }
    if (!isQuitting) {
      console.warn(`[3pace] embedded server exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})`);
    }
  });

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await isPortListening(SERVER_PORT)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
}

function registerIpcHandlers() {
  if (ipcRegistered) return;
  ipcRegistered = true;

  ipcMain.handle("threePace:isElectron", () => true);

  ipcMain.handle("threePace:getRemoteScreenSource", async (_event, displayIndex) => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 1, height: 1 },
      });
      if (!Array.isArray(sources) || sources.length === 0) {
        return { ok: false, error: "no_screen_source", count: 0 };
      }
      const idx =
        typeof displayIndex === "number" && Number.isInteger(displayIndex) && displayIndex >= 0 && displayIndex < sources.length
          ? displayIndex
          : 0;
      const picked = sources[idx] ?? sources[0];
      return {
        ok: true,
        sourceId: picked.id,
        name: picked.name,
        displayId: picked.display_id ?? "",
        count: sources.length,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        count: 0,
      };
    }
  });

  ipcMain.handle("threePace:pickFolder", async () => {
    const focused = BrowserWindow.getFocusedWindow();
    const win = (focused && !isBrowserHostWindow(focused) ? focused : null) ?? getMainWindow();
    const options = { properties: ["openDirectory"] };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  });

  const handleOpenExternal = async (_event, url) => {
    if (typeof url !== "string") return false;
    const trimmed = url.trim();
    if (!trimmed.startsWith("https://") && !trimmed.startsWith("http://")) return false;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        await shell.openExternal(parsed.toString());
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };
  ipcMain.handle("3pace:open-external", handleOpenExternal);
  ipcMain.handle("threePace:openExternal", handleOpenExternal);

  const handleSetLoginItem = async (_event, enabled) => {
    try {
      app.setLoginItemSettings({ openAtLogin: Boolean(enabled) });
      return true;
    } catch {
      return false;
    }
  };
  ipcMain.handle("3pace:set-login-item", handleSetLoginItem);
  ipcMain.handle("threePace:setLoginItem", handleSetLoginItem);

  ipcMain.handle("threePace:revealInFinder", async (_event, absPath) => {
    if (typeof absPath !== "string" || !absPath.trim()) return false;
    shell.showItemInFolder(absPath);
    return true;
  });

  ipcMain.handle("threePace:setDockBadge", async (_event, count) => {
    try {
      const n = Math.max(0, Math.floor(Number(count) || 0));
      if (process.platform === "darwin" && app.dock && typeof app.dock.setBadge === "function") {
        app.dock.setBadge(n > 0 ? String(n) : "");
      }
      return true;
    } catch {
      return false;
    }
  });

  const escapeXml = (str) =>
    String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");

  const copyLocalPathToPasteboard = (resolvedPath) => {
    if (!fs.existsSync(resolvedPath)) return false;
    try {
      if (process.platform === "darwin") {
        // Primary: native AppKit NSPasteboard via JXA so Finder/WeChat/Telegram/WhatsApp
        // receive proper NSURL (public.file-url + NSFilenamesPboardType) + image data for images.
        try {
          const jxa = [
            'ObjC.import("AppKit");',
            'ObjC.import("Foundation");',
            "function run(argv) {",
            "  var p = argv[0];",
            "  var url = $.NSURL.fileURLWithPath(p);",
            "  var pb = $.NSPasteboard.generalPasteboard;",
            "  pb.clearContents;",
            "  var objs = $.NSMutableArray.alloc.init;",
            "  objs.addObject(url);",
            "  var ext = String(p).toLowerCase();",
            '  if (/\\.(png|jpe?g|webp|gif|bmp|tiff?)$/.test(ext)) {',
            "    var img = $.NSImage.alloc.initWithContentsOfFile(p);",
            "    if (img && !img.isNil()) { objs.addObject(img); }",
            "  }",
            "  var ok = pb.writeObjects(objs);",
            "  return ok ? '1' : '0';",
            "}",
          ].join("\n");
          const out = execFileSync("osascript", ["-l", "JavaScript", "-e", jxa, "--", resolvedPath], {
            timeout: 4000,
            encoding: "utf8",
          }).trim();
          if (out === "1") return true;
        } catch {
          // Fall through to Electron pasteboard / AppleScript fallbacks
        }

        // Fallback 1: Electron native clipboard NSFilenamesPboardType plist + public.file-url
        try {
          const plistXml =
            '<?xml version="1.0" encoding="UTF-8"?>\n' +
            '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
            '<plist version="1.0"><array><string>' +
            escapeXml(resolvedPath) +
            "</string></array></plist>";
          clipboard.clear();
          clipboard.writeBuffer("NSFilenamesPboardType", Buffer.from(plistXml, "utf8"));
          clipboard.writeBuffer("public.file-url", Buffer.from(pathToFileURL(resolvedPath).href, "utf8"));
          return true;
        } catch {
          // Fall through to AppleScript fallback
        }

        // Fallback 2: AppleScript POSIX file clipboard
        try {
          execFileSync(
            "osascript",
            [
              "-e",
              "on run argv",
              "-e",
              "set the clipboard to (POSIX file (item 1 of argv))",
              "-e",
              "end run",
              "--",
              resolvedPath,
            ],
            { timeout: 4000 },
          );
          return true;
        } catch {
          return false;
        }
      }
      clipboard.writeText(resolvedPath);
      return true;
    } catch {
      return false;
    }
  };

  ipcMain.handle("threePace:copyFileToClipboard", async (_event, absPath) => {
    if (typeof absPath !== "string" || !absPath.trim()) return false;
    const resolvedPath = path.resolve(absPath.trim());
    return copyLocalPathToPasteboard(resolvedPath);
  });

  ipcMain.handle("desktop:copy-files-to-clipboard", async (_event, filePaths) => {
    const existingPaths = Array.isArray(filePaths)
      ? Array.from(
          new Set(
            filePaths
              .filter((p) => typeof p === "string" && p.trim().length > 0)
              .map((p) => path.resolve(p.trim()))
              .filter((p) => {
                try {
                  return fs.existsSync(p);
                } catch {
                  return false;
                }
              }),
          ),
        )
      : [];
    if (existingPaths.length === 0) {
      return { ok: false, count: 0, error: "没有可复制的本地文件" };
    }
    try {
      if (process.platform === "darwin") {
        const helper = resolveNativeInputHelper();
        if (helper) {
          try {
            await execFileAsync(helper, ["copy-files", ...existingPaths], { timeout: 5000 });
            return { ok: true, count: existingPaths.length };
          } catch {
            // Fall through to osascript fallback below
          }
        }
        if (existingPaths.length === 1) {
          try {
            await execFileAsync(
              "osascript",
              ["-e", "on run argv", "-e", "set the clipboard to (POSIX file (item 1 of argv))", "-e", "end run", "--", existingPaths[0]],
              { timeout: 4000 },
            );
            return { ok: true, count: 1 };
          } catch {
            const ok = copyLocalPathToPasteboard(existingPaths[0]);
            return ok ? { ok: true, count: 1 } : { ok: false, count: 0, error: "写入剪贴板失败" };
          }
        }
        // Multi-file JXA fallback when helper binary is not present in dev mode
        const jxa = [
          'ObjC.import("AppKit");',
          'ObjC.import("Foundation");',
          "function run(argv) {",
          "  var pb = $.NSPasteboard.generalPasteboard;",
          "  pb.clearContents;",
          "  var objs = $.NSMutableArray.alloc.init;",
          "  for (var i = 0; i < argv.length; i++) {",
          "    objs.addObject($.NSURL.fileURLWithPath(argv[i]));",
          "  }",
          "  var ok = pb.writeObjects(objs);",
          "  return ok ? '1' : '0';",
          "}",
        ].join("\n");
        const { stdout } = await execFileAsync("osascript", ["-l", "JavaScript", "-e", jxa, "--", ...existingPaths], {
          timeout: 5000,
        });
        const ok = String(stdout || "").trim() === "1";
        return ok
          ? { ok: true, count: existingPaths.length }
          : { ok: false, count: 0, error: "写入多文件剪贴板失败" };
      }
      clipboard.writeText(existingPaths.join("\n"));
      return { ok: true, count: existingPaths.length };
    } catch (err) {
      return { ok: false, count: 0, error: err instanceof Error ? err.message : "写入剪贴板失败" };
    }
  });

  ipcMain.handle("desktop:webcontents-trusted-click", async (_event, payload) => {
    const wcId = Number(payload?.webContentsId);
    const x = Math.round(Number(payload?.x));
    const y = Math.round(Number(payload?.y));
    if (!Number.isFinite(wcId) || !Number.isFinite(x) || !Number.isFinite(y)) {
      return { ok: false, error: "Invalid webContentsId or coordinates" };
    }
    try {
      const wc = webContents.fromId(wcId);
      if (!wc || wc.isDestroyed()) {
        return { ok: false, error: "Target webContents not found or destroyed" };
      }
      wc.sendInputEvent({ type: "mouseMove", x, y });
      await new Promise((r) => setTimeout(r, 15));
      wc.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
      await new Promise((r) => setTimeout(r, 25));
      wc.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("threePace:copyAttachmentToClipboard", async (_event, payload) => {
    const rawLocalPath = typeof payload?.localPath === "string" ? payload.localPath.trim() : "";
    if (rawLocalPath) {
      const resolved = path.resolve(rawLocalPath);
      if (fs.existsSync(resolved)) {
        return copyLocalPathToPasteboard(resolved);
      }
    }
    const rawUrl = typeof payload?.url === "string" ? payload.url.trim() : "";
    if (!rawUrl) return false;
    try {
      const fetchUrl = rawUrl.startsWith("http://") || rawUrl.startsWith("https://")
        ? rawUrl
        : `http://127.0.0.1:${SERVER_PORT}${rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`}`;
      const res = await fetch(fetchUrl);
      if (!res.ok) return false;
      const buf = Buffer.from(await res.arrayBuffer());
      const rawName = typeof payload?.name === "string" && payload.name.trim()
        ? payload.name.trim()
        : path.basename(new URL(fetchUrl).pathname) || "attachment";
      const safeName = rawName.replace(/[/\\:*?"<>|\x00-\x1f]/g, "_").slice(0, 180) || "attachment";
      const clipDir = path.join(os.tmpdir(), "3pace-clipboard");
      fs.mkdirSync(clipDir, { recursive: true });
      const targetPath = path.join(clipDir, safeName);
      fs.writeFileSync(targetPath, buf);
      return copyLocalPathToPasteboard(targetPath);
    } catch {
      return false;
    }
  });

  const BLOCKED_EXECUTABLE_EXTENSIONS = new Set([
    ".app",
    ".pkg",
    ".mpkg",
    ".dmg",
    ".command",
    ".tool",
    ".sh",
    ".bash",
    ".zsh",
    ".csh",
    ".fish",
    ".exe",
    ".msi",
    ".bat",
    ".cmd",
    ".com",
    ".scr",
    ".vbs",
    ".vbe",
    ".js",
    ".jse",
    ".mjs",
    ".cjs",
    ".jar",
    ".ps1",
    ".scpt",
    ".applescript",
    ".osascript",
    ".workflow",
    ".action",
    ".prefpane",
    ".terminal",
    ".inetloc",
    ".webloc",
    ".url",
    ".lnk",
    ".kext",
    ".bundle",
    ".plugin",
    ".dylib",
    ".so",
    ".bin",
    ".run",
    ".out",
  ]);

  function isSafeExternalPathToOpen(targetPath) {
    let realPath;
    let stat;
    try {
      realPath = fs.realpathSync(targetPath);
      stat = fs.statSync(realPath);
    } catch {
      return { ok: false, error: "File not found" };
    }

    const ext = path.extname(realPath).toLowerCase();
    if (ext && BLOCKED_EXECUTABLE_EXTENSIONS.has(ext)) {
      return { ok: false, error: `Blocked opening executable or bundle path: ${ext}` };
    }
    if (stat.isDirectory()) {
      return { ok: true, resolvedPath: realPath };
    }
    if (!stat.isFile()) {
      return { ok: false, error: "Unsupported path type" };
    }

    // Reject extensionless executable files or binary/script executables (shebang, ELF, Mach-O)
    if (!ext && (stat.mode & 0o111) !== 0) {
      return { ok: false, error: "Blocked opening executable file" };
    }
    try {
      const fd = fs.openSync(realPath, "r");
      try {
        const header = Buffer.alloc(4);
        const bytesRead = fs.readSync(fd, header, 0, 4, 0);
        if (bytesRead >= 2 && header[0] === 0x23 && header[1] === 0x21) {
          // '#!' shebang script
          return { ok: false, error: "Blocked opening executable script" };
        }
        if (bytesRead >= 4) {
          const magic = header.readUInt32BE(0);
          if (
            magic === 0x7f454c46 || // ELF
            magic === 0xfeedface || // Mach-O 32-bit
            magic === 0xfeedfacf || // Mach-O 64-bit
            magic === 0xcefaedfe || // Mach-O 32-bit LE
            magic === 0xcffaedfe || // Mach-O 64-bit LE
            magic === 0xcafebabe // Mach-O universal / Java class
          ) {
            return { ok: false, error: "Blocked opening binary executable" };
          }
        }
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      // ignore header probe failure
    }
    return { ok: true, resolvedPath: realPath };
  }

  ipcMain.handle("threePace:openExternalPath", async (_event, absPath) => {
    if (typeof absPath !== "string" || !absPath.trim()) {
      return { ok: false, error: "Invalid path" };
    }
    const resolvedPath = path.resolve(absPath.trim());
    const check = isSafeExternalPathToOpen(resolvedPath);
    if (!check.ok) {
      return { ok: false, error: check.error };
    }
    try {
      const errMsg = await shell.openPath(check.resolvedPath);
      if (errMsg) {
        return { ok: false, error: errMsg };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  const ALLOWED_SHARE_APPS = {
    telegram: "Telegram",
    whatsapp: "WhatsApp",
    wechat: "WeChat",
    mail: "Mail",
  };

  ipcMain.handle("threePace:openWithApp", async (_event, absPath, appName) => {
    if (process.platform !== "darwin") {
      return { ok: false, error: "Unsupported platform" };
    }
    if (typeof absPath !== "string" || !absPath.trim()) {
      return { ok: false, error: "Invalid path" };
    }
    const normalizedApp = typeof appName === "string" ? ALLOWED_SHARE_APPS[appName.trim().toLowerCase()] : undefined;
    if (!normalizedApp) {
      return { ok: false, error: "Unsupported application" };
    }
    const resolvedPath = path.resolve(absPath.trim());
    if (!fs.existsSync(resolvedPath)) {
      return { ok: false, error: "File not found" };
    }
    try {
      await execFileAsync("/usr/bin/open", ["-a", normalizedApp, resolvedPath], { timeout: 5000 });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("threePace:showNativeShareMenu", async (event, payload = {}) => {
    if (process.platform !== "darwin") {
      return { ok: false, error: "Native ShareMenu is only supported on macOS" };
    }
    if (typeof ShareMenu !== "function") {
      return { ok: false, error: "ShareMenu API is unavailable in this Electron runtime" };
    }
    try {
      const sharingItem = {};
      const filePaths = [];
      if (typeof payload?.filePath === "string" && payload.filePath.trim()) {
        const resolved = path.resolve(payload.filePath.trim());
        if (!fs.existsSync(resolved)) {
          return { ok: false, error: "File not found" };
        }
        filePaths.push(resolved);
      }
      if (Array.isArray(payload?.filePaths)) {
        for (const p of payload.filePaths) {
          if (typeof p === "string" && p.trim()) {
            const resolved = path.resolve(p.trim());
            if (fs.existsSync(resolved) && !filePaths.includes(resolved)) {
              filePaths.push(resolved);
            }
          }
        }
      }
      if (filePaths.length > 0) {
        sharingItem.filePaths = filePaths;
      }
      if (Array.isArray(payload?.texts)) {
        const texts = payload.texts.filter((t) => typeof t === "string" && t.length > 0);
        if (texts.length > 0) sharingItem.texts = texts;
      }
      if (Array.isArray(payload?.urls)) {
        const urls = payload.urls.filter((u) => typeof u === "string" && u.trim().length > 0);
        if (urls.length > 0) sharingItem.urls = urls;
      }

      if (!sharingItem.filePaths && !sharingItem.texts && !sharingItem.urls) {
        return { ok: false, error: "Nothing to share" };
      }

      const shareMenu = new ShareMenu(sharingItem);
      const focused = BrowserWindow.getFocusedWindow();
      const win =
        BrowserWindow.fromWebContents(event.sender) ??
        (focused && !isBrowserHostWindow(focused) ? focused : null) ??
        getMainWindow();
      const popupOpts = {};
      if (win && !win.isDestroyed()) {
        popupOpts.window = win;
      }
      if (
        typeof payload?.x === "number" &&
        Number.isFinite(payload.x) &&
        typeof payload?.y === "number" &&
        Number.isFinite(payload.y)
      ) {
        popupOpts.x = Math.round(payload.x);
        popupOpts.y = Math.round(payload.y);
      }
      shareMenu.popup(popupOpts);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("threePace:getMacPermissions", async () => {
    return probeNativeMacPermissions({ interactive: false });
  });

  ipcMain.handle("threePace:promptMacPermission", async (_event, permissionId) => {
    const promptRes = await promptNativeMacPermission(permissionId);
    const permissions = await probeNativeMacPermissions({
      interactive: permissionId === "folders",
    });
    return { ...promptRes, permissions };
  });

  ipcMain.handle("threePace:printToPdf", async (event, payload = {}) => {
    const html = typeof payload?.html === "string" ? payload.html : "";
    const landscape = Boolean(payload?.landscape);
    const isolated = payload?.isolated === true;
    const rawFilename = typeof payload?.filename === "string" ? payload.filename.trim() : "";
    const baseName = (rawFilename || "document").replace(/[/\\?%*:|"<>]/g, "_").replace(/\.pdf$/i, "");
    const safeFilename = `${baseName || "document"}.pdf`;
    if (!html.trim()) {
      return { ok: false, error: "HTML content is required" };
    }
    let hiddenWin = null;
    let tmpDir = null;
    try {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-pdf-"));
      const tmpHtmlPath = path.join(tmpDir, "print.html");
      await fs.promises.writeFile(tmpHtmlPath, html, "utf8");
      hiddenWin = new BrowserWindow({
        show: false,
        width: landscape ? 1123 : 794,
        height: landscape ? 794 : 1123,
        // template exports: JavaScript off + own session with a request fence (no template script, no egress)
        webPreferences: pdfPrintWebPreferences(isolated),
      });
      if (isolated) fencePrintSession(hiddenWin.webContents.session, pathToFileURL(tmpHtmlPath).href);
      await hiddenWin.loadFile(tmpHtmlPath);
      await new Promise((r) => setTimeout(r, 120));
      const pdfBuffer = await hiddenWin.webContents.printToPDF({
        printBackground: true,
        landscape,
        pageSize: "A4",
        preferCSSPageSize: true,
      });

      const focused = BrowserWindow.getFocusedWindow();
      const parentWin =
        BrowserWindow.fromWebContents(event.sender) ??
        (focused && !isBrowserHostWindow(focused) && focused !== hiddenWin ? focused : null) ??
        getMainWindow();

      const defaultPath = path.join(app.getPath("downloads"), safeFilename);
      const saveOpts = {
        title: "导出矢量 PDF",
        defaultPath,
        filters: [{ name: "PDF 文档", extensions: ["pdf"] }],
      };
      const saveResult = parentWin
        ? await dialog.showSaveDialog(parentWin, saveOpts)
        : await dialog.showSaveDialog(saveOpts);

      if (saveResult.canceled || !saveResult.filePath) {
        return { ok: false, canceled: true };
      }
      await fs.promises.writeFile(saveResult.filePath, pdfBuffer);
      return { ok: true, savedPath: saveResult.filePath };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      if (hiddenWin && !hiddenWin.isDestroyed()) {
        hiddenWin.destroy();
      }
      if (tmpDir) {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          // Ignore temp dir cleanup errors
        }
      }
    }
  });

  ipcMain.handle("threePace:browserDetach", async (_event, roomId) => {
    return browserHost.detachRoom(roomId);
  });

  ipcMain.handle("threePace:browserDock", async (_event, roomId) => {
    return browserHost.dockRoomBackground(roomId);
  });

  ipcMain.handle("threePace:browserAttachSplit", async (_event, payload) => {
    return browserHost.attachSplit(payload);
  });

  ipcMain.handle("threePace:browserUpdateSplitBounds", async (_event, payload) => {
    return browserHost.updateSplitBounds(payload);
  });

  ipcMain.handle("threePace:browserDetachSplit", async (_event, payload) => {
    return browserHost.detachSplit(typeof payload === "string" ? { roomId: payload } : payload);
  });

  ipcMain.handle("threePace:browserPopoutWindow", async (_event, roomId) => {
    return browserHost.detachRoom(typeof roomId === "object" && roomId !== null ? roomId.roomId : roomId);
  });

  ipcMain.handle("threePace:registerBrowserWebview", async (_event, payload) => {
    const roomId = typeof payload === "object" && payload !== null ? payload.roomId : undefined;
    const webContentsId = typeof payload === "object" && payload !== null ? payload.webContentsId : undefined;
    return registerLiveBrowserWebview(roomId, webContentsId);
  });

  ipcMain.handle("threePace:unregisterBrowserWebview", async (_event, payload) => {
    const roomId = typeof payload === "object" && payload !== null ? payload.roomId : undefined;
    const webContentsId = typeof payload === "object" && payload !== null ? payload.webContentsId : undefined;
    return unregisterLiveBrowserWebview(roomId, webContentsId);
  });

  ipcMain.handle("threePace:syncBrowserCookies", async (_event, partition, cookies) => {
    const part = typeof partition === "string" ? partition.trim() : "";
    if (!part || (!part.startsWith("persist:browser-") && part !== "persist:3pace-browser")) {
      return { ok: false, imported: 0, failed: 0, error: "Invalid browser partition" };
    }
    if (!Array.isArray(cookies)) {
      return { ok: false, imported: 0, failed: 0, error: "Cookies must be an array" };
    }
    try {
      const { session: ses } = configureBrowserPartitionSession(part);
      let imported = 0;
      let failed = 0;
      for (const c of cookies) {
        if (!c || typeof c !== "object") {
          failed += 1;
          continue;
        }
        const name = typeof c.name === "string" ? c.name : "";
        const value = typeof c.value === "string" ? c.value : "";
        const rawDomain = typeof c.domain === "string" ? c.domain.trim() : "";
        const cookiePath = typeof c.path === "string" && c.path.trim() ? c.path.trim() : "/";
        if (!name || (!rawDomain && typeof c.url !== "string")) {
          failed += 1;
          continue;
        }
        const isHostPrefix = name.startsWith("__Host-");
        const isSecurePrefix = name.startsWith("__Secure-");
        const sameSiteRaw = typeof c.sameSite === "string" ? c.sameSite.toLowerCase() : "";
        let sameSite = "unspecified";
        if (sameSiteRaw === "no_restriction" || sameSiteRaw === "none") sameSite = "no_restriction";
        else if (sameSiteRaw === "lax") sameSite = "lax";
        else if (sameSiteRaw === "strict") sameSite = "strict";

        const secure = Boolean(c.secure) || isHostPrefix || isSecurePrefix || sameSite === "no_restriction";
        const host = rawDomain.replace(/^\./, "");
        let targetUrl = typeof c.url === "string" && /^https?:\/\//i.test(c.url.trim()) ? c.url.trim() : "";
        if (!targetUrl && host) {
          targetUrl = `${secure ? "https" : "http"}://${host}${isHostPrefix ? "/" : cookiePath}`;
        }
        if (secure && targetUrl.startsWith("http://")) {
          targetUrl = `https://${targetUrl.slice("http://".length)}`;
        }
        if (!targetUrl) {
          failed += 1;
          continue;
        }

        const details = {
          url: targetUrl,
          name,
          value,
          path: isHostPrefix ? "/" : cookiePath,
          secure,
          httpOnly: Boolean(c.httpOnly),
          sameSite,
        };
        // Host-only cookies (no leading dot, or __Host- prefix) must omit `domain` in Electron cookies.set
        if (!isHostPrefix && rawDomain.startsWith(".")) {
          details.domain = rawDomain;
        }
        if (typeof c.expirationDate === "number" && Number.isFinite(c.expirationDate) && c.expirationDate > 0) {
          details.expirationDate = c.expirationDate;
        }
        try {
          await ses.cookies.set(details);
          imported += 1;
        } catch {
          failed += 1;
        }
      }
      await ses.cookies.flushStore().catch(() => {});
      return { ok: true, imported, failed, total: cookies.length };
    } catch (err) {
      return {
        ok: false,
        imported: 0,
        failed: cookies.length,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  ipcMain.handle("threePace:consumePendingShares", async () => {
    return pendingIncomingShares.splice(0, pendingIncomingShares.length);
  });

  ipcMain.on("files:startDrag", async (event, payload) => {
    const rawPath =
      typeof payload === "string"
        ? payload.trim()
        : typeof payload?.filePath === "string"
          ? payload.filePath.trim()
          : "";
    if (!rawPath) return;
    const resolved = path.resolve(rawPath);
    try {
      if (!fs.existsSync(resolved)) return;
    } catch {
      return;
    }

    const fallbackIcon = getTrayTemplateIcon() || getNotificationIcon() || nativeImage.createEmpty();
    let icon = await app.getFileIcon(resolved, { size: "normal" }).catch(() => fallbackIcon);
    if (!icon || icon.isEmpty()) {
      icon = fallbackIcon;
    }

    isDraggingOut = true;
    if (dragOutResetTimer) {
      clearTimeout(dragOutResetTimer);
      dragOutResetTimer = null;
    }
    try {
      event.sender.startDrag({ file: resolved, icon });
    } catch (err) {
      console.warn("[3pace] files:startDrag failed:", err instanceof Error ? err.message : String(err));
    } finally {
      dragOutResetTimer = setTimeout(() => {
        dragOutResetTimer = null;
        isDraggingOut = false;
      }, 600);
      if (typeof dragOutResetTimer.unref === "function") {
        dragOutResetTimer.unref();
      }
    }
  });

  ipcMain.handle("menubar:openMainWindow", async () => {
    hideMenuBarPopover();
    await focusOrCreateMainWindow();
    return { ok: true };
  });

  ipcMain.handle("menubar:hide", () => {
    hideMenuBarPopover();
    return { ok: true };
  });

  ipcMain.handle("files:pinToFinderSidebar", async (_event, dirPath) => {
    return pinToFinderSidebar(dirPath, { silent: false });
  });

  let cachedNotificationIcon;
  const getNotificationIcon = () => {
    if (cachedNotificationIcon !== undefined) return cachedNotificationIcon;
    const candidates = [
      path.join(__dirname, "../assets/icon-1024.png"),
      path.join(__dirname, "../build/icon.png"),
      process.resourcesPath ? path.join(process.resourcesPath, "assets/icon-1024.png") : null,
      process.resourcesPath ? path.join(process.resourcesPath, "build/icon.png") : null,
      path.join(REPO_ROOT, "packages/desktop/assets/icon-1024.png"),
    ].filter(Boolean);
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) {
          const img = nativeImage.createFromPath(candidate);
          if (img && !img.isEmpty()) {
            cachedNotificationIcon = img;
            return img;
          }
        }
      } catch {
        // ignore invalid icon path
      }
    }
    cachedNotificationIcon = null;
    return null;
  };

  const recentNotificationKeys = new Map();
  ipcMain.handle("threePace:showNotification", (_event, payload = {}) => {
    try {
      if (!Notification.isSupported()) {
        return { ok: false, error: "Notifications not supported" };
      }
      const title = typeof payload?.title === "string" && payload.title.trim() ? payload.title.trim() : "3pace";
      const body = typeof payload?.body === "string" ? payload.body.slice(0, 200) : "";
      const threadId = typeof payload?.threadId === "string" ? payload.threadId : "";
      const dedupeKey =
        typeof payload?.dedupeKey === "string" && payload.dedupeKey.trim()
          ? payload.dedupeKey.trim()
          : `${threadId}::${title}::${body}`;
      const now = Date.now();
      for (const [k, ts] of recentNotificationKeys) {
        if (now - ts > 30_000) recentNotificationKeys.delete(k);
      }
      const prevTs = recentNotificationKeys.get(dedupeKey);
      if (typeof prevTs === "number" && now - prevTs < 30_000) {
        return { ok: true, deduplicated: true };
      }
      recentNotificationKeys.set(dedupeKey, now);
      const icon = getNotificationIcon();
      const notification = new Notification({
        title,
        body,
        ...(icon ? { icon } : {}),
        silent: payload?.silent !== false,
      });
      notification.on("click", () => {
        const win = getMainWindow();
        if (win && !win.isDestroyed()) {
          if (process.platform === "darwin") {
            app.focus({ steal: true });
          }
          if (win.isMinimized()) win.restore();
          win.show();
          win.focus();
          try {
            win.webContents.send("threePace:notificationClicked", {
              ...(typeof payload?.threadId === "string" ? { threadId: payload.threadId } : {}),
              ...(typeof payload?.tag === "string" ? { tag: payload.tag } : {}),
            });
          } catch {
            // ignore
          }
        }
      });
      notification.show();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
}

const ALLOWED_LOCAL_ORIGINS = new Set([
  `http://127.0.0.1:${DEV_PORT}`,
  `http://localhost:${DEV_PORT}`,
  `http://127.0.0.1:${SERVER_PORT}`,
  `http://localhost:${SERVER_PORT}`,
]);

function parseUrlSafe(rawUrl) {
  try {
    return new URL(String(rawUrl || ""));
  } catch {
    return null;
  }
}

function isAllowedLocalOrigin(rawUrl) {
  const parsed = parseUrlSafe(rawUrl);
  return Boolean(parsed && ALLOWED_LOCAL_ORIGINS.has(parsed.origin));
}

async function createMainWindowImpl() {
  await ensureLocalServer();
  headlessMiniAppPool.start();
  registerIpcHandlers();

  const win = new BrowserWindow({
    width: 1420,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: "3pace",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 10, y: 15 },
    backgroundColor: "#f7f7f6",
    webPreferences: {
      webviewTag: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });

  win.__threePaceMainWindow = true;
  mainWindow = win;
  mainWindowReady = false;
  win.webContents.on("did-finish-load", () => {
    if (mainWindow === win && !win.isDestroyed()) {
      mainWindowReady = true;
    }
  });
  win.on("close", () => {
    // Detach any split-pane WebContentsView back to its background room window before mainWindow closes
    browserHost.detachSplit();
  });
  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
      mainWindowReady = false;
    }
    if (process.platform !== "darwin") {
      browserHost.destroyAll();
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    const parsed = parseUrlSafe(url);
    if (!parsed) return { action: "deny" };
    if (ALLOWED_LOCAL_ORIGINS.has(parsed.origin)) {
      return { action: "allow" };
    }
    // Never allow file:// popups or non-http(s) protocols
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      void shell.openExternal(parsed.toString());
    }
    return { action: "deny" };
  });

  // Prevent dropped local files or untrusted links from navigating the main Electron window away from 3pace
  win.webContents.on("will-navigate", (event, url) => {
    if (isAllowedLocalOrigin(url)) {
      return;
    }
    event.preventDefault();
    const parsed = parseUrlSafe(url);
    if (parsed && (parsed.protocol === "https:" || parsed.protocol === "http:")) {
      void shell.openExternal(parsed.toString());
    }
  });

  // Harden embedded <webview> tags: strip preload/nodeIntegration and block non-http(s) URLs
  win.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    delete webPreferences.preload;
    delete webPreferences.preloadURL;
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;

    const partition = typeof params?.partition === "string" ? params.partition.trim() : "";
    if (partition.startsWith("persist:browser-") || partition === "persist:3pace-browser") {
      configureBrowserPartitionSession(partition);
    }

    const src = typeof params?.src === "string" ? params.src.trim() : "";
    if (src && src !== "about:blank") {
      const parsed = parseUrlSafe(src);
      if (!parsed || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
        event.preventDefault();
      }
    }
  });

  const prodHtml = path.resolve(__dirname, "../dist/index.html");
  const forceProd = process.env.THREE_PACE_PROD === "1" || app.isPackaged;
  const devUrl = process.env.VITE_DEV_SERVER_URL || `http://127.0.0.1:${DEV_PORT}`;
  const targetProdUrl = IS_DEV_COCKPIT
    ? `http://127.0.0.1:${SERVER_PORT}/?devCockpit=1`
    : `http://127.0.0.1:${SERVER_PORT}/`;
  if (IS_DEV_COCKPIT) {
    win.setTitle("3pace Dev");
  }

  let failRetries = 0;
  win.webContents.on("did-fail-load", (_event, errorCode, _desc, validatedURL) => {
    if (errorCode === -3) return; // ERR_ABORTED
    if (failRetries >= 12) return;
    failRetries += 1;
    setTimeout(() => {
      if (!win.isDestroyed()) {
        void win.loadURL(forceProd ? targetProdUrl : validatedURL || targetProdUrl);
      }
    }, 500);
  });

  if (forceProd) {
    await win.loadURL(targetProdUrl);
  } else if (await isPortListening(DEV_PORT)) {
    await win.loadURL(devUrl);
  } else if (await isPortListening(SERVER_PORT)) {
    await win.loadURL(targetProdUrl);
  } else if (fs.existsSync(prodHtml)) {
    await win.loadFile(prodHtml);
  } else {
    await win.loadURL(devUrl);
  }
  return win;
}

function createMainWindow() {
  const existing = getMainWindow();
  if (existing) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return Promise.resolve(existing);
  }
  if (creatingWindowPromise) {
    return creatingWindowPromise;
  }
  creatingWindowPromise = createMainWindowImpl().finally(() => {
    creatingWindowPromise = null;
  });
  return creatingWindowPromise;
}

function getDefaultThreePaceFilesDir() {
  return path.join(os.homedir(), "3pace Files");
}

async function pinToFinderSidebar(dirPath, { silent = false } = {}) {
  const targetDir =
    typeof dirPath === "string" && dirPath.trim()
      ? path.resolve(dirPath.trim())
      : getDefaultThreePaceFilesDir();
  try {
    await fs.promises.mkdir(targetDir, { recursive: true });
  } catch (err) {
    return {
      ok: false,
      dirPath: targetDir,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (process.platform !== "darwin") {
    if (!silent) {
      try {
        await shell.openPath(targetDir);
      } catch {
        // ignore
      }
    }
    return { ok: true, dirPath: targetDir, method: "open-path" };
  }

  // 1. Primary: Native macOS LSSharedFileList via JXA Objective-C bridge (no Automation permission needed)
  try {
    const jxaScript = [
      'ObjC.import("CoreServices");',
      'ObjC.import("Foundation");',
      "function run(argv) {",
      "  const targetPath = argv[0];",
      "  const fileUrl = $.NSURL.fileURLWithPathIsDirectory(targetPath, true);",
      '  const targetStd = ObjC.unwrap(fileUrl.URLByStandardizingPath.path).replace(/\\/+$/, "");',
      "  const list = $.LSSharedFileListCreate(null, $.kLSSharedFileListFavoriteItems, null);",
      '  if (!list) return "no_list";',
      "  const snapshotRef = $.LSSharedFileListCopySnapshot(list, null);",
      "  if (snapshotRef) {",
      "    const items = ObjC.castRefToObject(snapshotRef);",
      "    const count = items.count;",
      "    for (let i = 0; i < count; i++) {",
      "      try {",
      "        const item = items.objectAtIndex(i);",
      "        const resolved = $.LSSharedFileListItemCopyResolvedURL(item, 3, null);",
      "        if (resolved) {",
      "          const urlObj = ObjC.castRefToObject(resolved);",
      "          if (urlObj && urlObj.path) {",
      '            const p = ObjC.unwrap(urlObj.URLByStandardizingPath.path).replace(/\\/+$/, "");',
      '            if (p === targetStd) return "already_pinned";',
      "          }",
      "        }",
      "      } catch {}",
      "    }",
      "  }",
      "  const inserted = $.LSSharedFileListInsertItemURL(",
      "    list,",
      "    $.kLSSharedFileListItemLast,",
      "    null,",
      "    null,",
      "    fileUrl,",
      "    null,",
      "    null",
      "  );",
      '  return inserted ? "pinned" : "insert_failed";',
      "}",
    ].join("\n");
    const { stdout } = await execFileAsync(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", jxaScript, targetDir],
      { timeout: 6000, encoding: "utf8" },
    );
    const status = String(stdout || "").trim();
    if (status === "pinned" || status === "already_pinned") {
      return { ok: true, dirPath: targetDir, method: "jxa-lssharedfilelist", status };
    }
  } catch {
    // fall through to Swift fallback
  }

  // 2. Fallback: Native macOS LSSharedFileList via swift -e
  if (fs.existsSync("/usr/bin/swift")) {
    try {
      const swiftScript = [
        "import Foundation",
        "import CoreServices",
        "let args = CommandLine.arguments",
        "guard args.count > 1 else { exit(2) }",
        "let targetPath = args[1]",
        "let targetUrl = URL(fileURLWithPath: targetPath, isDirectory: true) as CFURL",
        'let targetStd = (targetUrl as URL).standardizedFileURL.path.replacingOccurrences(of: "/+$", with: "", options: .regularExpression)',
        "guard let list = LSSharedFileListCreate(nil, kLSSharedFileListFavoriteItems.takeUnretainedValue(), nil)?.takeRetainedValue() else { exit(1) }",
        "var seed: UInt32 = 0",
        "if let snapshot = LSSharedFileListCopySnapshot(list, &seed)?.takeRetainedValue() as? [LSSharedFileListItem] {",
        "  for item in snapshot {",
        "    if let resolved = LSSharedFileListItemCopyResolvedURL(item, 3, nil)?.takeRetainedValue() as URL? {",
        '      let p = resolved.standardizedFileURL.path.replacingOccurrences(of: "/+$", with: "", options: .regularExpression)',
        '      if p == targetStd { print("already_pinned"); exit(0) }',
        "    }",
        "  }",
        "}",
        "if LSSharedFileListInsertItemURL(list, kLSSharedFileListItemLast.takeUnretainedValue(), nil, nil, targetUrl, nil, nil) != nil {",
        '  print("pinned"); exit(0)',
        "}",
        "exit(1)",
      ].join("\n");
      const { stdout } = await execFileAsync("/usr/bin/swift", ["-e", swiftScript, targetDir], {
        timeout: 12000,
        encoding: "utf8",
      });
      const lines = String(stdout || "")
        .trim()
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const status = lines[lines.length - 1] || "";
      if (status === "pinned" || status === "already_pinned") {
        return { ok: true, dirPath: targetDir, method: "swift-lssharedfilelist", status };
      }
    } catch {
      // fall through to showItemInFolder
    }
  }

  // 3. Final fallback: reveal in Finder so user can drag into Favorites (only when user-initiated)
  if (silent) {
    return { ok: false, dirPath: targetDir, error: "pin_failed" };
  }
  try {
    shell.showItemInFolder(targetDir);
    return { ok: true, dirPath: targetDir, method: "show-in-finder" };
  } catch (err) {
    return {
      ok: false,
      dirPath: targetDir,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function focusOrCreateMainWindow() {
  const win = getMainWindow();
  if (win && !win.isDestroyed()) {
    if (process.platform === "darwin") {
      app.focus({ steal: true });
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return win;
  }
  const created = await createMainWindow();
  if (created && !created.isDestroyed()) {
    if (process.platform === "darwin") {
      app.focus({ steal: true });
    }
    created.show();
    created.focus();
  }
  return created;
}

// --- macOS Menu Bar Tray Icon (18x18 @1x + 36x36 @2x monochrome template PNG) ---

const PNG_CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function pngCrc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = PNG_CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(pngCrc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Render a crisp monochrome 3pace glyph (three stacked stepped rounded bars)
 * on a transparent background so macOS template rendering adapts cleanly to
 * both Light and Dark menu bars.
 */
function renderTrayGlyphPng(size) {
  const rgba = Buffer.alloc(size * size * 4, 0);
  const scale = size / 18;
  // Three rounded horizontal bars in an 18x18 logical grid
  const bars = [
    { x0: 2.5, x1: 15.5, y: 4.5, h: 2.4 },
    { x0: 4.5, x1: 15.5, y: 9.0, h: 2.4 },
    { x0: 2.5, x1: 13.5, y: 13.5, h: 2.4 },
  ];
  for (let py = 0; py < size; py += 1) {
    const ly = (py + 0.5) / scale;
    for (let px = 0; px < size; px += 1) {
      const lx = (px + 0.5) / scale;
      let minDist = Infinity;
      for (const bar of bars) {
        const halfH = bar.h / 2;
        const r = halfH;
        const cx0 = bar.x0 + r;
        const cx1 = bar.x1 - r;
        const clampedX = Math.max(cx0, Math.min(cx1, lx));
        const dx = lx - clampedX;
        const dy = ly - bar.y;
        const dist = Math.hypot(dx, dy) - r;
        if (dist < minDist) minDist = dist;
      }
      // Smooth ~0.7px anti-aliased edge
      const aa = 0.7 / scale;
      const coverage = Math.max(0, Math.min(1, 0.5 - minDist / aa));
      if (coverage > 0) {
        const idx = (py * size + px) * 4;
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = Math.round(coverage * 255);
      }
    }
  }
  return encodeRgbaPng(size, size, rgba);
}

function getTrayTemplateIcon() {
  if (cachedTrayIcon && !cachedTrayIcon.isEmpty()) {
    return cachedTrayIcon;
  }
  try {
    const png18 = renderTrayGlyphPng(18);
    const png36 = renderTrayGlyphPng(36);
    const img = nativeImage.createEmpty();
    img.addRepresentation({ scaleFactor: 1.0, width: 18, height: 18, buffer: png18 });
    img.addRepresentation({ scaleFactor: 2.0, width: 36, height: 36, buffer: png36 });
    if (process.platform === "darwin") {
      img.setTemplateImage(true);
    }
    if (!img.isEmpty()) {
      cachedTrayIcon = img;
      return img;
    }
  } catch (err) {
    console.warn("[3pace] failed to synthesize tray template icon:", err instanceof Error ? err.message : String(err));
  }

  const fallbackCandidates = [
    path.join(__dirname, "../assets/icon-1024.png"),
    process.resourcesPath ? path.join(process.resourcesPath, "assets/icon-1024.png") : null,
    path.join(REPO_ROOT, "packages/desktop/assets/icon-1024.png"),
  ].filter(Boolean);
  for (const candidate of fallbackCandidates) {
    try {
      if (fs.existsSync(candidate)) {
        const resized = nativeImage.createFromPath(candidate).resize({ width: 18, height: 18 });
        if (!resized.isEmpty()) {
          if (process.platform === "darwin") {
            resized.setTemplateImage(true);
          }
          cachedTrayIcon = resized;
          return resized;
        }
      }
    } catch {
      // ignore
    }
  }
  return nativeImage.createEmpty();
}

function appendSurfaceQuery(rawUrl, surface) {
  try {
    const u = new URL(rawUrl);
    u.searchParams.set("surface", surface);
    return u.toString();
  } catch {
    const sep = rawUrl.includes("?") ? "&" : "?";
    return `${rawUrl}${sep}surface=${encodeURIComponent(surface)}`;
  }
}

function positionMenuBarWindow(win) {
  if (!win || win.isDestroyed()) return;
  const winBounds = win.getBounds();
  const width = winBounds.width || MENUBAR_WIDTH;
  const height = winBounds.height || MENUBAR_HEIGHT;

  let trayBounds = null;
  if (menuBarTray && !menuBarTray.isDestroyed()) {
    try {
      trayBounds = menuBarTray.getBounds();
    } catch {
      trayBounds = null;
    }
  }

  const hasValidTrayBounds =
    trayBounds &&
    (trayBounds.width > 0 || trayBounds.height > 0 || trayBounds.x !== 0 || trayBounds.y !== 0);
  const cursor = screen.getCursorScreenPoint();
  const anchor = hasValidTrayBounds
    ? trayBounds
    : { x: cursor.x, y: 0, width: 0, height: 0 };

  const display = screen.getDisplayMatching({
    x: Math.round(anchor.x),
    y: Math.round(anchor.y),
    width: Math.max(1, Math.round(anchor.width)),
    height: Math.max(1, Math.round(anchor.height)),
  });
  const workArea = display.workArea;

  const rawX = Math.round(anchor.x + anchor.width / 2 - width / 2);
  const rawY = Math.round(anchor.y + anchor.height + 6);
  const minX = workArea.x + 8;
  const maxX = Math.max(minX, workArea.x + workArea.width - width - 8);
  const minY = workArea.y + 4;
  const maxY = Math.max(minY, workArea.y + workArea.height - height - 8);

  const clampedX = Math.min(Math.max(rawX, minX), maxX);
  const clampedY = Math.min(Math.max(rawY, minY), maxY);
  win.setPosition(clampedX, clampedY, false);
}

function flushPendingMenuBarDroppedFiles(win) {
  if (!win || win.isDestroyed() || !menuBarWindowReady || pendingMenuBarDroppedFiles.length === 0) {
    return;
  }
  const files = pendingMenuBarDroppedFiles.splice(0, pendingMenuBarDroppedFiles.length);
  try {
    win.webContents.send("menubar:dropped-files", files);
  } catch {
    // ignore send errors
  }
}

async function createMenuBarWindowImpl() {
  await ensureLocalServer();
  registerIpcHandlers();

  const win = new BrowserWindow({
    width: MENUBAR_WIDTH,
    height: MENUBAR_HEIGHT,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    ...(process.platform === "darwin"
      ? {
          vibrancy: "popover",
          visualEffectState: "active",
          roundedCorners: true,
        }
      : {}),
    webPreferences: {
      webviewTag: true,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });

  win.__threePaceMenuBarWindow = true;
  menuBarWindow = win;
  menuBarWindowReady = false;

  if (process.platform === "darwin") {
    try {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    } catch {
      // ignore if unsupported
    }
  }

  win.webContents.on("did-finish-load", () => {
    if (menuBarWindow === win && !win.isDestroyed()) {
      menuBarWindowReady = true;
      flushPendingMenuBarDroppedFiles(win);
    }
  });

  win.on("blur", () => {
    if (isDraggingOut) return;
    if (!win.isDestroyed() && win.isVisible()) {
      win.hide();
    }
  });

  win.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      win.hide();
    }
  });

  win.on("closed", () => {
    if (menuBarWindow === win) {
      menuBarWindow = null;
      menuBarWindowReady = false;
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    const parsed = parseUrlSafe(url);
    if (!parsed) return { action: "deny" };
    if (ALLOWED_LOCAL_ORIGINS.has(parsed.origin)) {
      return { action: "allow" };
    }
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      void shell.openExternal(parsed.toString());
    }
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    if (isAllowedLocalOrigin(url)) {
      return;
    }
    event.preventDefault();
    const parsed = parseUrlSafe(url);
    if (parsed && (parsed.protocol === "https:" || parsed.protocol === "http:")) {
      void shell.openExternal(parsed.toString());
    }
  });

  const prodHtml = path.resolve(__dirname, "../dist/index.html");
  const forceProd = process.env.THREE_PACE_PROD === "1" || app.isPackaged;
  const devUrl = appendSurfaceQuery(process.env.VITE_DEV_SERVER_URL || `http://127.0.0.1:${DEV_PORT}`, "menubar");
  const targetProdUrl = appendSurfaceQuery(`http://127.0.0.1:${SERVER_PORT}/`, "menubar");

  let failRetries = 0;
  win.webContents.on("did-fail-load", (_event, errorCode, _desc, validatedURL) => {
    if (errorCode === -3) return;
    if (failRetries >= 12) return;
    failRetries += 1;
    setTimeout(() => {
      if (!win.isDestroyed()) {
        void win.loadURL(forceProd ? targetProdUrl : validatedURL || targetProdUrl);
      }
    }, 500);
  });

  if (forceProd) {
    await win.loadURL(targetProdUrl);
  } else if (await isPortListening(DEV_PORT)) {
    await win.loadURL(devUrl);
  } else if (await isPortListening(SERVER_PORT)) {
    await win.loadURL(targetProdUrl);
  } else if (fs.existsSync(prodHtml)) {
    await win.loadFile(prodHtml, { query: { surface: "menubar" } });
  } else {
    await win.loadURL(devUrl);
  }
  return win;
}

function ensureMenuBarWindow() {
  if (menuBarWindow && !menuBarWindow.isDestroyed()) {
    return Promise.resolve(menuBarWindow);
  }
  if (creatingMenuBarWindowPromise) {
    return creatingMenuBarWindowPromise;
  }
  creatingMenuBarWindowPromise = createMenuBarWindowImpl().finally(() => {
    creatingMenuBarWindowPromise = null;
  });
  return creatingMenuBarWindowPromise;
}

function hideMenuBarPopover() {
  if (menuBarWindow && !menuBarWindow.isDestroyed() && menuBarWindow.isVisible()) {
    menuBarWindow.hide();
  }
}

async function showMenuBarPopover(options = {}) {
  const droppedFiles = Array.isArray(options?.droppedFiles)
    ? Array.from(
        new Set(
          options.droppedFiles
            .filter((f) => typeof f === "string" && f.trim().length > 0)
            .map((f) => path.resolve(f.trim())),
        ),
      )
    : [];

  if (droppedFiles.length > 0) {
    for (const f of droppedFiles) {
      if (!pendingMenuBarDroppedFiles.includes(f)) {
        pendingMenuBarDroppedFiles.push(f);
      }
    }
  }

  const win = await ensureMenuBarWindow();
  if (!win || win.isDestroyed()) return;

  positionMenuBarWindow(win);
  if (process.platform === "darwin") {
    app.focus({ steal: true });
  }
  win.show();
  win.focus();

  if (menuBarWindowReady) {
    flushPendingMenuBarDroppedFiles(win);
  }
}

async function toggleMenuBarPopover() {
  if (menuBarWindow && !menuBarWindow.isDestroyed() && menuBarWindow.isVisible()) {
    menuBarWindow.hide();
    return;
  }
  await showMenuBarPopover();
}

function setupMenuBarTray() {
  if (process.platform !== "darwin") return;
  if (menuBarTray && !menuBarTray.isDestroyed()) return;

  try {
    const icon = getTrayTemplateIcon();
    const tray = new Tray(icon);
    tray.setToolTip("3pace — 快捷弹窗 (⌘⇧Space)");
    menuBarTray = tray;

    tray.on("click", () => {
      void toggleMenuBarPopover();
    });

    tray.on("right-click", () => {
      const contextMenu = Menu.buildFromTemplate([
        {
          label: "打开 3pace 主窗口",
          click: () => {
            hideMenuBarPopover();
            void focusOrCreateMainWindow();
          },
        },
        {
          label: "快捷弹窗 (⌘⇧Space)",
          click: () => {
            void toggleMenuBarPopover();
          },
        },
        {
          label: "在访达中打开 3pace Files",
          click: () => {
            const filesDir = getDefaultThreePaceFilesDir();
            try {
              fs.mkdirSync(filesDir, { recursive: true });
            } catch {
              // ignore
            }
            void shell.openPath(filesDir);
          },
        },
        { type: "separator" },
        {
          label: "退出 3pace",
          click: () => {
            app.quit();
          },
        },
      ]);
      tray.popUpContextMenu(contextMenu);
    });

    tray.on("drop-files", (_event, files) => {
      const cleanFiles = Array.isArray(files)
        ? Array.from(
            new Set(
              files
                .filter((f) => typeof f === "string" && f.trim().length > 0)
                .map((f) => path.resolve(f.trim())),
            ),
          )
        : [];
      if (cleanFiles.length === 0) return;
      void showMenuBarPopover({ droppedFiles: cleanFiles });
    });
  } catch (err) {
    console.warn("[3pace] failed to create macOS Menu Bar Tray:", err instanceof Error ? err.message : String(err));
  }

  try {
    globalShortcut.register(MENUBAR_SHORTCUT, () => {
      void toggleMenuBarPopover();
    });
  } catch (err) {
    console.warn(
      `[3pace] failed to register global shortcut ${MENUBAR_SHORTCUT}:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

function cleanupMenuBarTray() {
  if (dragOutResetTimer) {
    clearTimeout(dragOutResetTimer);
    dragOutResetTimer = null;
  }
  isDraggingOut = false;
  try {
    globalShortcut.unregister(MENUBAR_SHORTCUT);
  } catch {
    // ignore
  }
  if (menuBarWindow && !menuBarWindow.isDestroyed()) {
    try {
      menuBarWindow.destroy();
    } catch {
      // ignore
    }
  }
  menuBarWindow = null;
  menuBarWindowReady = false;
  if (menuBarTray && !menuBarTray.isDestroyed()) {
    try {
      menuBarTray.destroy();
    } catch {
      // ignore
    }
  }
  menuBarTray = null;
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("open-file", (event, filePath) => {
    event.preventDefault();
    queueOpenFilePath(filePath);
  });

  app.on("open-url", (event, rawUrl) => {
    event.preventDefault();
    const parsed = parseIncomingShareUrl(rawUrl);
    if (parsed) {
      enqueueIncomingShare(parsed);
    }
  });

  app.on("second-instance", (_event, argv) => {
    if (Array.isArray(argv)) {
      for (const arg of argv) {
        if (typeof arg === "string" && arg.startsWith("threepace://")) {
          const parsed = parseIncomingShareUrl(arg);
          if (parsed) enqueueIncomingShare(parsed);
        }
      }
    }
    const win = getMainWindow();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    } else {
      void createMainWindow();
    }
  });

  app.whenReady().then(() => {
    try {
      configureBrowserPartitionSession("persist:browser-default");
      configureBrowserPartitionSession("persist:3pace-browser");
    } catch {
      // ignore session pre-warm errors
    }
    if (!IS_DEV_COCKPIT) {
      try {
        app.setAsDefaultProtocolClient("threepace");
      } catch (err) {
        console.warn(
          "[3pace] failed to register threepace:// protocol:",
          err instanceof Error ? err.message : String(err),
        );
      }
      setupMenuBarTray();
      if (process.platform === "darwin") {
        void pinToFinderSidebar(getDefaultThreePaceFilesDir(), { silent: true }).catch(() => {});
      }
    }
    return createMainWindow();
  });

  app.on("activate", () => {
    const win = getMainWindow();
    if (!win) {
      void createMainWindow();
    } else {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  app.on("before-quit", (event) => {
    headlessMiniAppPool.destroyAll();
    browserHost.destroyAll();
    closeElectronBridgeServer();
    if (spawnedServer && !isQuitting) {
      event.preventDefault();
      isQuitting = true;
      void killSpawnedServerAsync().finally(() => {
        app.quit();
      });
      return;
    }
    isQuitting = true;
  });

  app.on("will-quit", () => {
    isQuitting = true;
    cleanupMenuBarTray();
    headlessMiniAppPool.destroyAll();
    browserHost.destroyAll();
    closeElectronBridgeServer();
    killSpawnedServerSync(true);
  });
}
