import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell, systemPreferences } from "electron";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const SERVER_PORT = 19300;
const DEV_PORT = 15300;

let spawnedServer = null;
let ipcRegistered = false;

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

async function terminateProcessOnPort(port) {
  if (process.platform === "win32") return;
  try {
    execFileSync("/bin/sh", ["-c", `lsof -ti :${port} 2>/dev/null | xargs kill -TERM 2>/dev/null || true`], {
      timeout: 2000,
      stdio: "ignore",
    });
  } catch {
    // ignore
  }
  const termDeadline = Date.now() + 900;
  while (Date.now() < termDeadline) {
    if (!(await isPortListening(port))) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  try {
    execFileSync("/bin/sh", ["-c", `lsof -ti :${port} 2>/dev/null | xargs kill -KILL 2>/dev/null || true`], {
      timeout: 2000,
      stdio: "ignore",
    });
  } catch {
    // ignore
  }
  const killDeadline = Date.now() + 600;
  while (Date.now() < killDeadline) {
    if (!(await isPortListening(port))) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

function killSpawnedServer() {
  const proc = spawnedServer;
  if (!proc) return;
  spawnedServer = null;
  const pid = proc.pid;
  try {
    if (!proc.killed) {
      proc.kill("SIGTERM");
    }
  } catch {
    // ignore
  }
  if (typeof pid === "number" && pid > 0) {
    const timer = setTimeout(() => {
      try {
        process.kill(pid, 0);
        process.kill(pid, "SIGKILL");
      } catch {
        // already exited
      }
    }, 600);
    if (typeof timer.unref === "function") timer.unref();
  }
}

async function ensureLocalServer() {
  if (await isPortListening(SERVER_PORT)) {
    const health = await fetchJsonWithTimeout(`http://127.0.0.1:${SERVER_PORT}/api/health`, 1500);
    const updater = await fetchJsonWithTimeout(`http://127.0.0.1:${SERVER_PORT}/api/updater/status`, 1500);
    const ownVersion = readOwnBundleVersion();
    const runningVersion = typeof updater?.currentVersion === "string" ? updater.currentVersion.trim() : null;
    if (health && (!ownVersion || (runningVersion && runningVersion === ownVersion))) {
      return;
    }
    console.warn(
      `[3pace] taking over stale server on port ${SERVER_PORT} (running=${runningVersion ?? "unknown"}, bundle=${ownVersion ?? "unknown"})`,
    );
    await terminateProcessOnPort(SERVER_PORT);
  }

  const bundledServerCandidates = [
    path.join(REPO_ROOT, "packages/server/dist/server-bundle.mjs"),
    path.join(REPO_ROOT, "server-bundle.mjs"),
  ];
  const bundledServer = bundledServerCandidates.find((candidate) => fs.existsSync(candidate));

  if (bundledServer) {
    spawnedServer = spawn(process.execPath, [bundledServer], {
      cwd: REPO_ROOT,
      stdio: "inherit",
      env: {
        ...process.env,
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
      env: { ...process.env, PATH: FULL_PATH, PORT: String(SERVER_PORT) },
    });
  }

  spawnedServer.on("error", (err) => {
    console.error("[3pace] failed to spawn embedded server:", err);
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

  ipcMain.handle("threePace:pickFolder", async () => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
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

  ipcMain.handle("threePace:copyFileToClipboard", async (_event, absPath) => {
    if (typeof absPath !== "string" || !absPath.trim()) return false;
    const resolvedPath = path.resolve(absPath.trim());
    if (!fs.existsSync(resolvedPath)) return false;
    try {
      if (process.platform === "darwin") {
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
          { timeout: 3000, stdio: "ignore" },
        );
        return true;
      }
      clipboard.writeText(resolvedPath);
      return true;
    } catch {
      return false;
    }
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

  ipcMain.handle("threePace:getMacPermissions", async () => {
    if (process.platform !== "darwin") {
      return {
        platform: process.platform,
        accessibility: "granted",
        microphone: "granted",
        screen_recording: "granted",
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
    return {
      platform: "darwin",
      accessibility,
      microphone,
      screen_recording,
    };
  });

  ipcMain.handle("threePace:promptMacPermission", async (_event, permissionId) => {
    if (process.platform !== "darwin" || typeof permissionId !== "string") {
      return { ok: false };
    }
    try {
      if (permissionId === "accessibility") {
        const trusted = systemPreferences.isTrustedAccessibilityClient(true);
        if (!trusted) {
          await shell.openExternal(MAC_PRIVACY_URLS.accessibility);
        }
        return { ok: true, granted: trusted };
      }
      if (permissionId === "microphone") {
        const status = systemPreferences.getMediaAccessStatus("microphone");
        if (status === "not-determined" && typeof systemPreferences.askForMediaAccess === "function") {
          const granted = await systemPreferences.askForMediaAccess("microphone");
          if (granted) return { ok: true, granted: true };
        }
        await shell.openExternal(MAC_PRIVACY_URLS.microphone);
        return { ok: true, granted: false };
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
  });
}

async function createMainWindow() {
  await ensureLocalServer();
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

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (
      url.startsWith(`http://127.0.0.1:${DEV_PORT}`) ||
      url.startsWith(`http://127.0.0.1:${SERVER_PORT}`) ||
      url.startsWith("file://")
    ) {
      return { action: "allow" };
    }
    void shell.openExternal(url);
    return { action: "deny" };
  });

  // Prevent dropped local files from navigating the main Electron window away from 3pace
  win.webContents.on("will-navigate", (event, url) => {
    if (
      url.startsWith(`http://127.0.0.1:${DEV_PORT}`) ||
      url.startsWith(`http://127.0.0.1:${SERVER_PORT}`)
    ) {
      return;
    }
    event.preventDefault();
    if (url.startsWith("https://") || url.startsWith("http://")) {
      void shell.openExternal(url);
    }
  });

  const prodHtml = path.resolve(__dirname, "../dist/index.html");
  const forceProd = process.env.THREE_PACE_PROD === "1" || app.isPackaged;
  const devUrl = process.env.VITE_DEV_SERVER_URL || `http://127.0.0.1:${DEV_PORT}`;
  const targetProdUrl = `http://127.0.0.1:${SERVER_PORT}/`;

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
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(createMainWindow);

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  app.on("before-quit", () => {
    killSpawnedServer();
  });

  app.on("will-quit", () => {
    killSpawnedServer();
  });
}
