import { type ChildProcess, execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function resolveMacBinary(absPath: string, fallbackName: string): string {
  try {
    if (process.platform === "darwin" && fs.existsSync(absPath)) {
      return absPath;
    }
  } catch {
    // ignore
  }
  return fallbackName;
}

const BIN_SCREENCAPTURE = () => resolveMacBinary("/usr/sbin/screencapture", "screencapture");
const BIN_SIPS = () => resolveMacBinary("/usr/bin/sips", "sips");
const BIN_PMSET = () => resolveMacBinary("/usr/bin/pmset", "pmset");
const BIN_OSASCRIPT = () => resolveMacBinary("/usr/bin/osascript", "osascript");
const BIN_CAFFEINATE = () => resolveMacBinary("/usr/bin/caffeinate", "caffeinate");
const BIN_OPEN = () => resolveMacBinary("/usr/bin/open", "open");
const BIN_PBCOPY = () => resolveMacBinary("/usr/bin/pbcopy", "pbcopy");
const BIN_PBPASTE = () => resolveMacBinary("/usr/bin/pbpaste", "pbpaste");

const MAX_AUDIT_ENTRIES = 30;
const STATUS_CMD_TIMEOUT_MS = 1_500;
const ACTION_CMD_TIMEOUT_MS = 5_000;
const CAPTURE_CMD_TIMEOUT_MS = 6_000;
const DEFAULT_MAX_SCREEN_WIDTH = 1280;

const ACCESSIBILITY_HINT =
  "需要授予辅助功能权限：请在 Mac 上打开「系统设置 → 隐私与安全性 → 辅助功能」允许 3pace / 终端控制电脑（若刚升级过 3pace，请关闭再重新开启开关以重新绑定新签名版本）";
const SCREEN_RECORDING_HINT =
  "截屏失败：请在 Mac 上打开「系统设置 → 隐私与安全性 → 屏幕录制」允许 3pace 录制屏幕（若刚升级过 3pace，请关闭再重新开启开关以重新绑定新签名版本）";

function getElectronBridgeConfig(): { url: string; token: string } | null {
  if (process.env.THREE_PACE_TEST_MODE === "1") return null;
  const url = process.env.THREE_PACE_ELECTRON_BRIDGE_URL?.trim();
  const token = process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN?.trim();
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

async function callElectronBridgeAction(
  payload: Record<string, unknown>,
): Promise<RemoteControlActionResult | null> {
  const bridge = getElectronBridgeConfig();
  if (!bridge || process.platform !== "darwin") return null;
  try {
    const res = await fetch(`${bridge.url}/remote-control/action`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${bridge.token}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(ACTION_CMD_TIMEOUT_MS + 1_500),
    });
    const data = (await res.json()) as RemoteControlActionResult;
    if (data && typeof data.ok === "boolean") {
      return {
        ...data,
        status: data.status ?? res.status,
      };
    }
    return null;
  } catch {
    // Bridge unreachable: allow caller to fall back to standalone Node execution
    return null;
  }
}

export interface RemoteControlActionLog {
  id: string;
  action: string;
  detail: string;
  at: number;
  ok: boolean;
}

export interface RemoteControlBatteryInfo {
  pct: number;
  charging: boolean;
}

export interface RemoteControlStatus {
  ok: true;
  enabled: boolean;
  platform: NodeJS.Platform;
  hostname: string;
  uptimeSec: number;
  cpuLoad: [number, number, number];
  memory: {
    totalBytes: number;
    usedBytes: number;
    usedPct: number;
  };
  battery: RemoteControlBatteryInfo | null;
  frontmostApp: string | null;
  caffeinateActive: boolean;
  recentActions: RemoteControlActionLog[];
}

export interface ScreenCaptureResult {
  buffer: Buffer;
  mime: "image/jpeg";
  width: number;
  height: number;
  displayWidth?: number;
  displayHeight?: number;
  capturedAt: number;
}

export interface RemoteControlActionResult {
  ok: boolean;
  status?: number;
  action?: string;
  detail?: string;
  caffeinateActive?: boolean;
  error?: string;
  message?: string;
}

const SPECIAL_KEY_CODES: Record<string, number> = {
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

const MODIFIER_MAP: Record<string, string> = {
  cmd: "command down",
  command: "command down",
  meta: "command down",
  ctrl: "control down",
  control: "control down",
  alt: "option down",
  opt: "option down",
  option: "option down",
  shift: "shift down",
};

function isAccessibilityError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("not allowed assistive access") ||
    msg.includes("ACCESSIBILITY_DENIED") ||
    msg.includes("(-10004)") ||
    msg.includes("(1002)") ||
    msg.includes("osascript is not allowed to send keystrokes")
  );
}

function parseBatteryOutput(stdout: string): RemoteControlBatteryInfo | null {
  const pctMatch = stdout.match(/(\d{1,3})%/);
  if (!pctMatch?.[1]) return null;
  const pct = Math.min(100, Math.max(0, Number(pctMatch[1])));
  if (!Number.isFinite(pct)) return null;
  const lower = stdout.toLowerCase();
  const charging =
    (lower.includes("ac power") || lower.includes("charging;") || lower.includes("charged;")) &&
    !lower.includes("discharging;");
  return { pct, charging };
}

async function readMacBattery(): Promise<RemoteControlBatteryInfo | null> {
  if (process.platform !== "darwin") return null;
  try {
    const { stdout } = await execFileAsync(BIN_PMSET(), ["-g", "batt"], {
      timeout: STATUS_CMD_TIMEOUT_MS,
      encoding: "utf8",
    });
    return parseBatteryOutput(stdout);
  } catch {
    return null;
  }
}

async function readFrontmostApp(): Promise<string | null> {
  if (process.platform !== "darwin") return null;
  try {
    const { stdout } = await execFileAsync(
      BIN_OSASCRIPT(),
      ["-e", 'tell application "System Events" to get name of first application process whose frontmost is true'],
      {
        timeout: STATUS_CMD_TIMEOUT_MS,
        encoding: "utf8",
      },
    );
    const name = stdout.trim();
    return name || null;
  } catch {
    return null;
  }
}

async function readImageDimensions(filePath: string): Promise<{ width: number; height: number }> {
  try {
    const { stdout } = await execFileAsync(BIN_SIPS(), ["-g", "pixelWidth", "-g", "pixelHeight", filePath], {
      timeout: 3_000,
      encoding: "utf8",
    });
    const wMatch = stdout.match(/pixelWidth:\s*(\d+)/);
    const hMatch = stdout.match(/pixelHeight:\s*(\d+)/);
    const width = wMatch?.[1] ? Number(wMatch[1]) : 0;
    const height = hMatch?.[1] ? Number(hMatch[1]) : 0;
    return {
      width: Number.isFinite(width) ? width : 0,
      height: Number.isFinite(height) ? height : 0,
    };
  } catch {
    return { width: 0, height: 0 };
  }
}

function parseHotkeySpec(rawKeys: string): {
  modifiers: string[];
  keyCode?: number;
  keyChar?: string;
} | null {
  const trimmed = rawKeys.trim();
  if (!trimmed) return null;
  if (trimmed === "+" || trimmed.toLowerCase() === "plus") {
    return { modifiers: [], keyChar: "+" };
  }

  // Preserve trailing '+' key in specs like "cmd++", "cmd+shift++"
  const normalized = trimmed.replace(/\+\s*\+$/, "+plus");
  const parts = normalized
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  const modifiers: string[] = [];
  let keyToken: string | null = null;

  for (const part of parts) {
    const lower = part.toLowerCase();
    const mod = MODIFIER_MAP[lower];
    if (mod) {
      if (!modifiers.includes(mod)) modifiers.push(mod);
    } else if (keyToken === null) {
      keyToken = part;
    } else {
      return null;
    }
  }

  if (!keyToken) return null;
  const lowerKey = keyToken.toLowerCase();
  if (lowerKey === "plus") {
    return { modifiers, keyChar: "+" };
  }
  if (lowerKey === "minus") {
    return { modifiers, keyChar: "-" };
  }
  if (lowerKey in SPECIAL_KEY_CODES) {
    return { modifiers, keyCode: SPECIAL_KEY_CODES[lowerKey] };
  }
  if (keyToken.length === 1 && /^[\x20-\x7e]$/.test(keyToken)) {
    return { modifiers, keyChar: lowerKey };
  }
  return null;
}

export class RemoteControlManager {
  private caffeinateProc: ChildProcess | null = null;
  private readonly recentActions: RemoteControlActionLog[] = [];
  private readonly inflightCaptures = new Map<string, Promise<ScreenCaptureResult>>();

  private recordAction(action: string, detail: string, ok: boolean): void {
    this.recentActions.unshift({
      id: `rc_${crypto.randomBytes(6).toString("hex")}`,
      action,
      detail,
      at: Date.now(),
      ok,
    });
    if (this.recentActions.length > MAX_AUDIT_ENTRIES) {
      this.recentActions.length = MAX_AUDIT_ENTRIES;
    }
  }

  public isCaffeinateActive(): boolean {
    return Boolean(
      this.caffeinateProc && !this.caffeinateProc.killed && this.caffeinateProc.exitCode === null,
    );
  }

  public getRecentActions(): RemoteControlActionLog[] {
    return this.recentActions.map((entry) => ({ ...entry }));
  }

  public stopCaffeinate(): void {
    const proc = this.caffeinateProc;
    this.caffeinateProc = null;
    if (!proc) return;
    try {
      if (!proc.killed && proc.exitCode === null) {
        proc.kill("SIGTERM");
        const killTimer = setTimeout(() => {
          try {
            if (!proc.killed && proc.exitCode === null) {
              proc.kill("SIGKILL");
            }
          } catch {
            // ignore
          }
        }, 1_500);
        killTimer.unref?.();
      }
    } catch {
      // ignore
    }
  }

  public stop(): void {
    this.stopCaffeinate();
  }

  public async getStatus(enabled: boolean): Promise<RemoteControlStatus> {
    const totalBytes = os.totalmem();
    const freeBytes = os.freemem();
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const usedPct = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0;
    const rawLoad = os.loadavg();
    const cpuLoad: [number, number, number] = [
      Math.round((rawLoad[0] ?? 0) * 100) / 100,
      Math.round((rawLoad[1] ?? 0) * 100) / 100,
      Math.round((rawLoad[2] ?? 0) * 100) / 100,
    ];

    const [battery, frontmostApp] = await Promise.all([readMacBattery(), readFrontmostApp()]);

    return {
      ok: true,
      enabled,
      platform: process.platform,
      hostname: os.hostname(),
      uptimeSec: Math.floor(os.uptime()),
      cpuLoad,
      memory: {
        totalBytes,
        usedBytes,
        usedPct,
      },
      battery,
      frontmostApp,
      caffeinateActive: this.isCaffeinateActive(),
      recentActions: this.getRecentActions(),
    };
  }

  public async captureScreen(options?: {
    display?: number;
    scale?: number;
    maxWidth?: number;
    quality?: number;
  }): Promise<ScreenCaptureResult> {
    if (process.platform !== "darwin") {
      throw new Error("当前仅支持 macOS 屏幕捕获");
    }

    const clampedQuality =
      typeof options?.quality === "number" && Number.isFinite(options.quality)
        ? Math.min(95, Math.max(25, Math.round(options.quality)))
        : undefined;
    const normDisplay =
      typeof options?.display === "number" && Number.isInteger(options.display) && options.display >= 1
        ? options.display
        : 0;
    const normMaxWidth =
      typeof options?.maxWidth === "number" && Number.isFinite(options.maxWidth) && options.maxWidth >= 160
        ? Math.min(2560, Math.round(options.maxWidth))
        : 0;
    const normScale =
      typeof options?.scale === "number" && Number.isFinite(options.scale) && options.scale > 0 && options.scale < 1
        ? Math.round(options.scale * 100)
        : 0;

    const coalesceKey = `${normDisplay}:${normMaxWidth}:${normScale}:${clampedQuality ?? "default"}`;
    const inflight = this.inflightCaptures.get(coalesceKey);
    if (inflight) {
      return inflight;
    }

    const capturePromise = this.performCaptureScreen({
      display: options?.display,
      scale: options?.scale,
      maxWidth: options?.maxWidth,
      quality: clampedQuality,
    });
    this.inflightCaptures.set(coalesceKey, capturePromise);
    try {
      return await capturePromise;
    } finally {
      if (this.inflightCaptures.get(coalesceKey) === capturePromise) {
        this.inflightCaptures.delete(coalesceKey);
      }
    }
  }

  private async performCaptureScreen(options?: {
    display?: number;
    scale?: number;
    maxWidth?: number;
    quality?: number;
  }): Promise<ScreenCaptureResult> {
    // Primary path: Electron main bridge (desktopCapturer using 3pace.app's own Screen Recording TCC grant)
    const bridge = getElectronBridgeConfig();
    if (bridge) {
      const qs = new URLSearchParams();
      if (typeof options?.maxWidth === "number" && Number.isFinite(options.maxWidth)) {
        qs.set("width", String(Math.round(options.maxWidth)));
      }
      if (typeof options?.scale === "number" && Number.isFinite(options.scale)) {
        qs.set("scale", String(options.scale));
      }
      if (typeof options?.display === "number" && Number.isInteger(options.display)) {
        qs.set("display", String(options.display));
      }
      if (typeof options?.quality === "number" && Number.isFinite(options.quality)) {
        qs.set("quality", String(Math.min(95, Math.max(25, Math.round(options.quality)))));
      }
      const query = qs.toString();
      const targetUrl = query
        ? `${bridge.url}/remote-control/screen?${query}`
        : `${bridge.url}/remote-control/screen`;

      let bridgeDeniedMessage: string | null = null;
      try {
        const res = await fetch(targetUrl, {
          method: "GET",
          headers: { Authorization: `Bearer ${bridge.token}` },
          signal: AbortSignal.timeout(CAPTURE_CMD_TIMEOUT_MS + 1_500),
        });
        if (res.ok) {
          const buffer = Buffer.from(await res.arrayBuffer());
          if (buffer.length > 0) {
            const width = Number(res.headers.get("x-image-width") || "0") || 0;
            const height = Number(res.headers.get("x-image-height") || "0") || 0;
            const displayWidth = Number(res.headers.get("x-display-width") || "0") || undefined;
            const displayHeight = Number(res.headers.get("x-display-height") || "0") || undefined;
            return {
              buffer,
              mime: "image/jpeg",
              width,
              height,
              displayWidth,
              displayHeight,
              capturedAt: Date.now(),
            };
          }
        } else if (res.status === 403) {
          try {
            const errBody = (await res.json()) as { message?: string };
            bridgeDeniedMessage = errBody?.message || SCREEN_RECORDING_HINT;
          } catch {
            bridgeDeniedMessage = SCREEN_RECORDING_HINT;
          }
        }
      } catch {
        // Bridge unreachable: fall through to standalone screencapture fallback
      }
      if (bridgeDeniedMessage) {
        throw new Error(bridgeDeniedMessage);
      }
    }

    const tmpFile = path.join(os.tmpdir(), `3pace-rc-screen-${crypto.randomUUID()}.jpg`);
    try {
      // -C captures the native macOS cursor alongside the screen image
      const args = ["-x", "-C", "-t", "jpg"];
      if (
        typeof options?.display === "number" &&
        Number.isInteger(options.display) &&
        options.display >= 1 &&
        options.display <= 16
      ) {
        args.push("-D", String(options.display));
      }
      args.push(tmpFile);

      try {
        await execFileAsync(BIN_SCREENCAPTURE(), args, { timeout: CAPTURE_CMD_TIMEOUT_MS });
      } catch {
        throw new Error(SCREEN_RECORDING_HINT);
      }

      if (!fs.existsSync(tmpFile)) {
        throw new Error(SCREEN_RECORDING_HINT);
      }

      let dims = await readImageDimensions(tmpFile);
      const maxDim = Math.max(dims.width, dims.height);

      let targetMaxDim: number | null = null;
      if (
        typeof options?.maxWidth === "number" &&
        Number.isFinite(options.maxWidth) &&
        options.maxWidth >= 160
      ) {
        targetMaxDim = Math.min(2560, Math.round(options.maxWidth));
      } else if (
        typeof options?.scale === "number" &&
        Number.isFinite(options.scale) &&
        options.scale > 0 &&
        options.scale < 1
      ) {
        const clampedScale = Math.min(1, Math.max(0.1, options.scale));
        const baseMax = maxDim > 0 ? maxDim : DEFAULT_MAX_SCREEN_WIDTH;
        targetMaxDim = Math.max(160, Math.round(baseMax * clampedScale));
      } else if (dims.width > DEFAULT_MAX_SCREEN_WIDTH || maxDim > DEFAULT_MAX_SCREEN_WIDTH) {
        targetMaxDim = DEFAULT_MAX_SCREEN_WIDTH;
      }

      if (targetMaxDim && (maxDim === 0 || targetMaxDim < maxDim)) {
        try {
          await execFileAsync(BIN_SIPS(), ["-Z", String(targetMaxDim), tmpFile], {
            timeout: CAPTURE_CMD_TIMEOUT_MS,
          });
          dims = await readImageDimensions(tmpFile);
        } catch {
          // keep original capture if sips fails
        }
      }

      const buffer = fs.readFileSync(tmpFile);
      if (buffer.length === 0) {
        throw new Error(SCREEN_RECORDING_HINT);
      }

      return {
        buffer,
        mime: "image/jpeg",
        width: dims.width,
        height: dims.height,
        capturedAt: Date.now(),
      };
    } finally {
      try {
        fs.rmSync(tmpFile, { force: true });
      } catch {
        // ignore cleanup error
      }
    }
  }

  public async executeAction(body: Record<string, unknown>): Promise<RemoteControlActionResult> {
    const action = typeof body.action === "string" ? body.action.trim() : "";
    if (!action) {
      return {
        ok: false,
        status: 400,
        error: "missing_action",
        message: "缺少 action 参数",
      };
    }

    if (action === "toggle_caffeinate") {
      return this.handleToggleCaffeinate(body);
    }

    if (process.platform !== "darwin") {
      this.recordAction(action, "unsupported_platform", false);
      return {
        ok: false,
        status: 400,
        action,
        error: "unsupported_platform",
        message: "远程控制动作目前仅支持 macOS",
      };
    }

    switch (action) {
      case "lock_screen":
        return this.handleLockScreen();
      case "volume_set":
        return this.handleVolumeSet(body);
      case "volume_mute":
        return this.handleVolumeMute(body);
      case "media":
      case "media_toggle":
        return this.handleMediaToggle();
      case "open_app":
        return this.handleOpenApp(body);
      case "quit_app":
        return this.handleQuitApp(body);
      case "click":
        return this.handleClick(body);
      case "double_click":
        return this.handleClick({ ...body, button: "double" });
      case "right_click":
        return this.handleClick({ ...body, button: "right" });
      case "move":
        return this.handleMove(body);
      case "mouse_down":
        return this.handleMouseButton(body, "down");
      case "mouse_up":
        return this.handleMouseButton(body, "up");
      case "drag":
        return this.handleDrag(body);
      case "scroll":
        return this.handleScroll(body);
      case "type":
      case "type_text":
        return this.handleTypeText(body);
      case "key":
      case "hotkey":
        return this.handleHotkey(body);
      default:
        return {
          ok: false,
          status: 400,
          action,
          error: "unknown_action",
          message: `不支持的远程控制动作: ${action}`,
        };
    }
  }

  private handleToggleCaffeinate(body: Record<string, unknown>): RemoteControlActionResult {
    const currentlyActive = this.isCaffeinateActive();
    const desired = typeof body.active === "boolean" ? body.active : !currentlyActive;

    if (!desired) {
      this.stopCaffeinate();
      this.recordAction("toggle_caffeinate", "关闭防休眠", true);
      return {
        ok: true,
        action: "toggle_caffeinate",
        detail: "已关闭防休眠",
        caffeinateActive: false,
      };
    }

    if (currentlyActive) {
      this.recordAction("toggle_caffeinate", "保持防休眠开启", true);
      return {
        ok: true,
        action: "toggle_caffeinate",
        detail: "防休眠已开启",
        caffeinateActive: true,
      };
    }

    if (process.platform !== "darwin") {
      this.recordAction("toggle_caffeinate", "当前系统不支持 caffeinate", false);
      return {
        ok: false,
        status: 400,
        action: "toggle_caffeinate",
        caffeinateActive: false,
        error: "unsupported_platform",
        message: "防休眠功能仅支持 macOS",
      };
    }

    try {
      const proc = spawn(BIN_CAFFEINATE(), ["-d", "-i"], {
        stdio: "ignore",
      });
      this.caffeinateProc = proc;
      proc.on("exit", () => {
        if (this.caffeinateProc === proc) {
          this.caffeinateProc = null;
        }
      });
      proc.on("error", () => {
        if (this.caffeinateProc === proc) {
          this.caffeinateProc = null;
        }
      });
      this.recordAction("toggle_caffeinate", "开启防休眠", true);
      return {
        ok: true,
        action: "toggle_caffeinate",
        detail: "已开启防休眠",
        caffeinateActive: true,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.recordAction("toggle_caffeinate", `开启失败: ${message}`, false);
      return {
        ok: false,
        status: 500,
        action: "toggle_caffeinate",
        caffeinateActive: false,
        error: "caffeinate_failed",
        message: `启动防休眠失败: ${message}`,
      };
    }
  }

  private async handleLockScreen(): Promise<RemoteControlActionResult> {
    try {
      await execFileAsync(BIN_PMSET(), ["displaysleepnow"], { timeout: ACTION_CMD_TIMEOUT_MS });
      this.recordAction("lock_screen", "锁定屏幕", true);
      return { ok: true, action: "lock_screen", detail: "已锁定屏幕" };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.recordAction("lock_screen", `锁屏失败: ${message}`, false);
      return { ok: false, status: 500, action: "lock_screen", error: "lock_failed", message };
    }
  }

  private async handleVolumeSet(body: Record<string, unknown>): Promise<RemoteControlActionResult> {
    const level = body.level;
    if (typeof level !== "number" || !Number.isFinite(level) || level < 0 || level > 100) {
      return {
        ok: false,
        status: 400,
        action: "volume_set",
        error: "invalid_volume",
        message: "level 需为 0 到 100 之间的数字",
      };
    }
    const rounded = Math.round(level);
    try {
      await execFileAsync(BIN_OSASCRIPT(), ["-e", `set volume output volume ${rounded}`], {
        timeout: ACTION_CMD_TIMEOUT_MS,
      });
      this.recordAction("volume_set", `音量设为 ${rounded}%`, true);
      return { ok: true, action: "volume_set", detail: `音量已设为 ${rounded}%` };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.recordAction("volume_set", `设置音量失败`, false);
      return { ok: false, status: 500, action: "volume_set", error: "volume_failed", message };
    }
  }

  private async handleVolumeMute(body: Record<string, unknown>): Promise<RemoteControlActionResult> {
    if (typeof body.muted !== "boolean") {
      return {
        ok: false,
        status: 400,
        action: "volume_mute",
        error: "invalid_muted",
        message: "muted 需为布尔值",
      };
    }
    const muted = body.muted;
    try {
      await execFileAsync(BIN_OSASCRIPT(), ["-e", `set volume output muted ${muted ? "true" : "false"}`], {
        timeout: ACTION_CMD_TIMEOUT_MS,
      });
      this.recordAction("volume_mute", muted ? "已静音" : "取消静音", true);
      return { ok: true, action: "volume_mute", detail: muted ? "已静音" : "已取消静音" };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.recordAction("volume_mute", "静音切换失败", false);
      return { ok: false, status: 500, action: "volume_mute", error: "mute_failed", message };
    }
  }

  private async handleMediaToggle(): Promise<RemoteControlActionResult> {
    const bridged = await callElectronBridgeAction({ action: "media_toggle" });
    if (bridged) {
      this.recordAction("media_toggle", bridged.ok ? "播放/暂停媒体" : "媒体切换失败", bridged.ok);
      return bridged;
    }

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

    try {
      await execFileAsync(BIN_OSASCRIPT(), ["-l", "JavaScript", "-e", jxa], {
        timeout: ACTION_CMD_TIMEOUT_MS,
      });
      this.recordAction("media_toggle", "播放/暂停媒体", true);
      return { ok: true, action: "media_toggle", detail: "已切换媒体播放状态" };
    } catch (err) {
      const message = isAccessibilityError(err)
        ? ACCESSIBILITY_HINT
        : err instanceof Error
          ? err.message
          : String(err);
      this.recordAction("media_toggle", "媒体切换失败", false);
      return {
        ok: false,
        status: isAccessibilityError(err) ? 403 : 500,
        action: "media_toggle",
        error: isAccessibilityError(err) ? "accessibility_denied" : "media_failed",
        message,
      };
    }
  }

  private async handleOpenApp(body: Record<string, unknown>): Promise<RemoteControlActionResult> {
    const appName = typeof body.appName === "string" ? body.appName.trim() : "";
    if (!appName || appName.length > 120 || /[\r\n\0]/.test(appName)) {
      return {
        ok: false,
        status: 400,
        action: "open_app",
        error: "invalid_app_name",
        message: "无效的应用名称",
      };
    }
    try {
      await execFileAsync(BIN_OPEN(), ["-a", appName], { timeout: ACTION_CMD_TIMEOUT_MS });
      this.recordAction("open_app", `打开 ${appName}`, true);
      return { ok: true, action: "open_app", detail: `已打开 ${appName}` };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.recordAction("open_app", `打开 ${appName} 失败`, false);
      return { ok: false, status: 500, action: "open_app", error: "open_app_failed", message };
    }
  }

  private async handleQuitApp(body: Record<string, unknown>): Promise<RemoteControlActionResult> {
    const appName = typeof body.appName === "string" ? body.appName.trim() : "";
    if (!appName || appName.length > 120 || /[\r\n\0]/.test(appName)) {
      return {
        ok: false,
        status: 400,
        action: "quit_app",
        error: "invalid_app_name",
        message: "无效的应用名称",
      };
    }
    const script = [
      "on run argv",
      "  set targetApp to item 1 of argv",
      "  tell application targetApp to quit",
      "end run",
    ].join("\n");
    try {
      await execFileAsync(BIN_OSASCRIPT(), ["-e", script, appName], {
        timeout: ACTION_CMD_TIMEOUT_MS,
      });
      this.recordAction("quit_app", `退出 ${appName}`, true);
      return { ok: true, action: "quit_app", detail: `已请求退出 ${appName}` };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.recordAction("quit_app", `退出 ${appName} 失败`, false);
      return { ok: false, status: 500, action: "quit_app", error: "quit_app_failed", message };
    }
  }

  private async handleClick(body: Record<string, unknown>): Promise<RemoteControlActionResult> {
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
        action: "click",
        error: "invalid_coords",
        message: "点击坐标 x、y 需为 0 到 1 之间的归一化数值",
      };
    }

    if (button !== "left" && button !== "right" && button !== "double") {
      return {
        ok: false,
        status: 400,
        action: "click",
        error: "invalid_button",
        message: "button 仅支持 left、right 或 double",
      };
    }

    const coordLabel = `(${Math.round(x * 100)}%, ${Math.round(y * 100)}%) ${button}`;
    const bridged = await callElectronBridgeAction({
      action: "click",
      x,
      y,
      button,
      display: typeof body.display === "number" ? body.display : undefined,
    });
    if (bridged) {
      this.recordAction("click", bridged.ok ? `点击 ${coordLabel}` : `点击失败 ${coordLabel}`, bridged.ok);
      return bridged;
    }

    const displayIndex =
      typeof body.display === "number" && Number.isInteger(body.display) && body.display >= 1
        ? body.display
        : 0;

    const jxa = [
      'ObjC.import("AppKit");',
      'ObjC.import("CoreGraphics");',
      'ObjC.import("ApplicationServices");',
      "function run(argv) {",
      "  if (!$.AXIsProcessTrusted()) {",
      '    throw new Error("ACCESSIBILITY_DENIED");',
      "  }",
      "  const nx = parseFloat(argv[0]);",
      "  const ny = parseFloat(argv[1]);",
      "  const btn = argv[2];",
      "  const displayArg = parseInt(argv[3] || '0', 10);",
      "  let targetDisplayId = $.CGMainDisplayID();",
      "  try {",
      "    const screens = $.NSScreen.screens;",
      "    const count = Number(screens.count);",
      "    if (displayArg >= 1 && displayArg <= count) {",
      "      const scr = screens.objectAtIndex(displayArg - 1);",
      '      const numObj = scr.deviceDescription.objectForKey($("NSScreenNumber"));',
      "      if (numObj) targetDisplayId = Number(numObj.unsignedIntValue);",
      "    }",
      "  } catch (_e) {}",
      "  const bounds = $.CGDisplayBounds(targetDisplayId);",
      "  const originX = Number(bounds.origin.x);",
      "  const originY = Number(bounds.origin.y);",
      "  const width = Number(bounds.size.width);",
      "  const height = Number(bounds.size.height);",
      "  const pt = $.CGPointMake(Math.round(originX + nx * width), Math.round(originY + ny * height));",
      "  const moveEv = $.CGEventCreateMouseEvent($(), 5, pt, 0);",
      "  $.CGEventPost($.kCGHIDEventTap, moveEv);",
      '  if (btn === "right") {',
      "    const down = $.CGEventCreateMouseEvent($(), 3, pt, 1);",
      "    const up = $.CGEventCreateMouseEvent($(), 4, pt, 1);",
      "    $.CGEventPost($.kCGHIDEventTap, down);",
      "    $.CGEventPost($.kCGHIDEventTap, up);",
      "  } else {",
      "    const down1 = $.CGEventCreateMouseEvent($(), 1, pt, 0);",
      "    const up1 = $.CGEventCreateMouseEvent($(), 2, pt, 0);",
      "    $.CGEventPost($.kCGHIDEventTap, down1);",
      "    $.CGEventPost($.kCGHIDEventTap, up1);",
      '    if (btn === "double") {',
      "      const down2 = $.CGEventCreateMouseEvent($(), 1, pt, 0);",
      "      const up2 = $.CGEventCreateMouseEvent($(), 2, pt, 0);",
      "      $.CGEventSetIntegerValueField(down2, 1, 2);",
      "      $.CGEventSetIntegerValueField(up2, 1, 2);",
      "      $.CGEventPost($.kCGHIDEventTap, down2);",
      "      $.CGEventPost($.kCGHIDEventTap, up2);",
      "    }",
      "  }",
      "}",
    ].join("\n");

    try {
      await execFileAsync(
        BIN_OSASCRIPT(),
        ["-l", "JavaScript", "-e", jxa, String(x), String(y), button, String(displayIndex)],
        { timeout: ACTION_CMD_TIMEOUT_MS },
      );
      this.recordAction("click", `点击 ${coordLabel}`, true);
      return { ok: true, action: "click", detail: `已点击 ${coordLabel}` };
    } catch (err) {
      const denied = isAccessibilityError(err);
      const message = denied ? ACCESSIBILITY_HINT : err instanceof Error ? err.message : String(err);
      this.recordAction("click", `点击失败 ${coordLabel}`, false);
      return {
        ok: false,
        status: denied ? 403 : 500,
        action: "click",
        error: denied ? "accessibility_denied" : "click_failed",
        message,
      };
    }
  }

  private async handleMove(body: Record<string, unknown>): Promise<RemoteControlActionResult> {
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
        action: "move",
        error: "invalid_coords",
        message: "坐标 x、y 需为 0 到 1 之间的归一化数值",
      };
    }

    const bridged = await callElectronBridgeAction({
      action: "move",
      x,
      y,
      display: typeof body.display === "number" ? body.display : undefined,
    });
    if (bridged) {
      return bridged;
    }

    const displayIndex =
      typeof body.display === "number" && Number.isInteger(body.display) && body.display >= 1
        ? body.display
        : 0;

    const jxa = [
      'ObjC.import("AppKit");',
      'ObjC.import("CoreGraphics");',
      'ObjC.import("ApplicationServices");',
      "function run(argv) {",
      "  if (!$.AXIsProcessTrusted()) {",
      '    throw new Error("ACCESSIBILITY_DENIED");',
      "  }",
      "  const nx = parseFloat(argv[0]);",
      "  const ny = parseFloat(argv[1]);",
      "  const displayArg = parseInt(argv[2] || '0', 10);",
      "  let targetDisplayId = $.CGMainDisplayID();",
      "  try {",
      "    const screens = $.NSScreen.screens;",
      "    const count = Number(screens.count);",
      "    if (displayArg >= 1 && displayArg <= count) {",
      "      const scr = screens.objectAtIndex(displayArg - 1);",
      '      const numObj = scr.deviceDescription.objectForKey($("NSScreenNumber"));',
      "      if (numObj) targetDisplayId = Number(numObj.unsignedIntValue);",
      "    }",
      "  } catch (_e) {}",
      "  const bounds = $.CGDisplayBounds(targetDisplayId);",
      "  const pt = $.CGPointMake(Math.round(Number(bounds.origin.x) + nx * Number(bounds.size.width)), Math.round(Number(bounds.origin.y) + ny * Number(bounds.size.height)));",
      "  $.CGWarpMouseCursorPosition(pt);",
      "  const moveEv = $.CGEventCreateMouseEvent($(), 5, pt, 0);",
      "  $.CGEventPost($.kCGHIDEventTap, moveEv);",
      "}",
    ].join("\n");

    try {
      await execFileAsync(
        BIN_OSASCRIPT(),
        ["-l", "JavaScript", "-e", jxa, String(x), String(y), String(displayIndex)],
        { timeout: ACTION_CMD_TIMEOUT_MS },
      );
      return { ok: true, action: "move", detail: `已移动光标 (${Math.round(x * 100)}%, ${Math.round(y * 100)}%)` };
    } catch (err) {
      const denied = isAccessibilityError(err);
      const message = denied ? ACCESSIBILITY_HINT : err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        status: denied ? 403 : 500,
        action: "move",
        error: denied ? "accessibility_denied" : "move_failed",
        message,
      };
    }
  }

  private async handleMouseButton(
    body: Record<string, unknown>,
    phase: "down" | "up",
  ): Promise<RemoteControlActionResult> {
    const actionName = phase === "down" ? "mouse_down" : "mouse_up";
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
        action: actionName,
        error: "invalid_coords",
        message: "坐标 x、y 需为 0 到 1 之间的归一化数值",
      };
    }
    if (button !== "left" && button !== "right") {
      return {
        ok: false,
        status: 400,
        action: actionName,
        error: "invalid_button",
        message: "button 仅支持 left 或 right",
      };
    }

    const bridged = await callElectronBridgeAction({
      action: actionName,
      x,
      y,
      button,
      display: typeof body.display === "number" ? body.display : undefined,
    });
    if (bridged) {
      return bridged;
    }

    const displayIndex =
      typeof body.display === "number" && Number.isInteger(body.display) && body.display >= 1
        ? body.display
        : 0;
    const eventType = phase === "down" ? (button === "right" ? 3 : 1) : button === "right" ? 4 : 2;
    const btnCode = button === "right" ? 1 : 0;

    const jxa = [
      'ObjC.import("AppKit");',
      'ObjC.import("CoreGraphics");',
      'ObjC.import("ApplicationServices");',
      "function run(argv) {",
      "  if (!$.AXIsProcessTrusted()) {",
      '    throw new Error("ACCESSIBILITY_DENIED");',
      "  }",
      "  const nx = parseFloat(argv[0]);",
      "  const ny = parseFloat(argv[1]);",
      "  const evType = parseInt(argv[2], 10);",
      "  const btn = parseInt(argv[3], 10);",
      "  const displayArg = parseInt(argv[4] || '0', 10);",
      "  let targetDisplayId = $.CGMainDisplayID();",
      "  try {",
      "    const screens = $.NSScreen.screens;",
      "    const count = Number(screens.count);",
      "    if (displayArg >= 1 && displayArg <= count) {",
      "      const scr = screens.objectAtIndex(displayArg - 1);",
      '      const numObj = scr.deviceDescription.objectForKey($("NSScreenNumber"));',
      "      if (numObj) targetDisplayId = Number(numObj.unsignedIntValue);",
      "    }",
      "  } catch (_e) {}",
      "  const bounds = $.CGDisplayBounds(targetDisplayId);",
      "  const pt = $.CGPointMake(Math.round(Number(bounds.origin.x) + nx * Number(bounds.size.width)), Math.round(Number(bounds.origin.y) + ny * Number(bounds.size.height)));",
      "  $.CGWarpMouseCursorPosition(pt);",
      "  const ev = $.CGEventCreateMouseEvent($(), evType, pt, btn);",
      "  $.CGEventPost($.kCGHIDEventTap, ev);",
      "}",
    ].join("\n");

    try {
      await execFileAsync(
        BIN_OSASCRIPT(),
        ["-l", "JavaScript", "-e", jxa, String(x), String(y), String(eventType), String(btnCode), String(displayIndex)],
        { timeout: ACTION_CMD_TIMEOUT_MS },
      );
      return { ok: true, action: actionName, detail: `${actionName} (${Math.round(x * 100)}%, ${Math.round(y * 100)}%)` };
    } catch (err) {
      const denied = isAccessibilityError(err);
      const message = denied ? ACCESSIBILITY_HINT : err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        status: denied ? 403 : 500,
        action: actionName,
        error: denied ? "accessibility_denied" : `${actionName}_failed`,
        message,
      };
    }
  }

  private async handleDrag(body: Record<string, unknown>): Promise<RemoteControlActionResult> {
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
        action: "drag",
        error: "invalid_coords",
        message: "拖拽坐标 fromX/fromY/toX/toY 需为 0 到 1 之间的归一化数值",
      };
    }

    const steps =
      typeof body.steps === "number" && Number.isFinite(body.steps)
        ? Math.max(2, Math.min(20, Math.round(body.steps)))
        : 6;

    const bridged = await callElectronBridgeAction({
      action: "drag",
      fromX,
      fromY,
      toX,
      toY,
      steps,
      display: typeof body.display === "number" ? body.display : undefined,
    });
    if (bridged) {
      this.recordAction("drag", bridged.ok ? "拖拽" : "拖拽失败", bridged.ok);
      return bridged;
    }

    const displayIndex =
      typeof body.display === "number" && Number.isInteger(body.display) && body.display >= 1
        ? body.display
        : 0;

    const jxa = [
      'ObjC.import("AppKit");',
      'ObjC.import("CoreGraphics");',
      'ObjC.import("ApplicationServices");',
      'ObjC.import("unistd");',
      "function run(argv) {",
      "  if (!$.AXIsProcessTrusted()) {",
      '    throw new Error("ACCESSIBILITY_DENIED");',
      "  }",
      "  const fx = parseFloat(argv[0]);",
      "  const fy = parseFloat(argv[1]);",
      "  const tx = parseFloat(argv[2]);",
      "  const ty = parseFloat(argv[3]);",
      "  const steps = parseInt(argv[4], 10);",
      "  const displayArg = parseInt(argv[5] || '0', 10);",
      "  let targetDisplayId = $.CGMainDisplayID();",
      "  try {",
      "    const screens = $.NSScreen.screens;",
      "    const count = Number(screens.count);",
      "    if (displayArg >= 1 && displayArg <= count) {",
      "      const scr = screens.objectAtIndex(displayArg - 1);",
      '      const numObj = scr.deviceDescription.objectForKey($("NSScreenNumber"));',
      "      if (numObj) targetDisplayId = Number(numObj.unsignedIntValue);",
      "    }",
      "  } catch (_e) {}",
      "  const bounds = $.CGDisplayBounds(targetDisplayId);",
      "  const ox = Number(bounds.origin.x);",
      "  const oy = Number(bounds.origin.y);",
      "  const w = Number(bounds.size.width);",
      "  const h = Number(bounds.size.height);",
      "  const sx = Math.round(ox + fx * w);",
      "  const sy = Math.round(oy + fy * h);",
      "  const ex = Math.round(ox + tx * w);",
      "  const ey = Math.round(oy + ty * h);",
      "  const startPt = $.CGPointMake(sx, sy);",
      "  $.CGWarpMouseCursorPosition(startPt);",
      "  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent($(), 5, startPt, 0));",
      "  $.usleep(12000);",
      "  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent($(), 1, startPt, 0));",
      "  $.usleep(15000);",
      "  for (let i = 1; i <= steps; i++) {",
      "    const t = i / steps;",
      "    const pt = $.CGPointMake(Math.round(sx + (ex - sx) * t), Math.round(sy + (ey - sy) * t));",
      "    $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent($(), 6, pt, 0));",
      "    $.usleep(10000);",
      "  }",
      "  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent($(), 2, $.CGPointMake(ex, ey), 0));",
      "}",
    ].join("\n");

    try {
      await execFileAsync(
        BIN_OSASCRIPT(),
        ["-l", "JavaScript", "-e", jxa, String(fromX), String(fromY), String(toX), String(toY), String(steps), String(displayIndex)],
        { timeout: ACTION_CMD_TIMEOUT_MS },
      );
      this.recordAction("drag", "拖拽", true);
      return { ok: true, action: "drag", detail: "已完成拖拽" };
    } catch (err) {
      const denied = isAccessibilityError(err);
      const message = denied ? ACCESSIBILITY_HINT : err instanceof Error ? err.message : String(err);
      this.recordAction("drag", "拖拽失败", false);
      return {
        ok: false,
        status: denied ? 403 : 500,
        action: "drag",
        error: denied ? "accessibility_denied" : "drag_failed",
        message,
      };
    }
  }

  private async handleScroll(body: Record<string, unknown>): Promise<RemoteControlActionResult> {
    const dy = body.dy;
    const dx = body.dx === undefined ? 0 : body.dx;

    if (
      typeof dy !== "number" ||
      !Number.isFinite(dy) ||
      typeof dx !== "number" ||
      !Number.isFinite(dx)
    ) {
      return {
        ok: false,
        status: 400,
        action: "scroll",
        error: "invalid_scroll",
        message: "滚动量 dy / dx 需为有效数字",
      };
    }

    const clampedDy = Math.max(-5000, Math.min(5000, Math.round(dy)));
    const clampedDx = Math.max(-5000, Math.min(5000, Math.round(dx)));
    const rawX = body.x;
    const rawY = body.y;
    const hasCoords =
      typeof rawX === "number" &&
      Number.isFinite(rawX) &&
      rawX >= 0 &&
      rawX <= 1 &&
      typeof rawY === "number" &&
      Number.isFinite(rawY) &&
      rawY >= 0 &&
      rawY <= 1;
    const display = typeof body.display === "number" ? body.display : undefined;

    const bridged = await callElectronBridgeAction({
      action: "scroll",
      dy: clampedDy,
      dx: clampedDx,
      ...(hasCoords ? { x: rawX, y: rawY } : {}),
      ...(display !== undefined ? { display } : {}),
    });
    if (bridged) {
      this.recordAction(
        "scroll",
        bridged.ok ? `滚动 dy=${clampedDy} dx=${clampedDx}` : "滚动失败",
        bridged.ok,
      );
      return bridged;
    }

    const displayIndex =
      typeof body.display === "number" && Number.isInteger(body.display) && body.display >= 1
        ? body.display
        : 0;

    const jxa = [
      'ObjC.import("AppKit");',
      'ObjC.import("CoreGraphics");',
      'ObjC.import("ApplicationServices");',
      'ObjC.import("unistd");',
      "function run(argv) {",
      "  if (!$.AXIsProcessTrusted()) {",
      '    throw new Error("ACCESSIBILITY_DENIED");',
      "  }",
      "  const dy = parseInt(argv[0], 10);",
      "  const dx = parseInt(argv[1], 10);",
      "  if (argv.length >= 4 && argv[2] !== '' && argv[3] !== '') {",
      "    const nx = parseFloat(argv[2]);",
      "    const ny = parseFloat(argv[3]);",
      "    const displayArg = parseInt(argv[4] || '0', 10);",
      "    let targetDisplayId = $.CGMainDisplayID();",
      "    try {",
      "      const screens = $.NSScreen.screens;",
      "      const count = Number(screens.count);",
      "      if (displayArg >= 1 && displayArg <= count) {",
      "        const scr = screens.objectAtIndex(displayArg - 1);",
      '        const numObj = scr.deviceDescription.objectForKey($("NSScreenNumber"));',
      "        if (numObj) targetDisplayId = Number(numObj.unsignedIntValue);",
      "      }",
      "    } catch (_e) {}",
      "    const bounds = $.CGDisplayBounds(targetDisplayId);",
      "    const originX = Number(bounds.origin.x);",
      "    const originY = Number(bounds.origin.y);",
      "    const width = Number(bounds.size.width);",
      "    const height = Number(bounds.size.height);",
      "    const pt = $.CGPointMake(Math.round(originX + nx * width), Math.round(originY + ny * height));",
      "    $.CGWarpMouseCursorPosition(pt);",
      "    const moveEv = $.CGEventCreateMouseEvent($(), 5, pt, 0);",
      "    $.CGEventPost($.kCGHIDEventTap, moveEv);",
      "    $.usleep(12000);",
      "  }",
      "  const ev = $.CGEventCreateScrollWheelEvent($(), 0, 2, dy, dx);",
      "  $.CGEventSetIntegerValueField(ev, 88, 1);",
      "  $.CGEventPost($.kCGHIDEventTap, ev);",
      "}",
    ].join("\n");

    const jxaArgs = hasCoords
      ? [
          "-l",
          "JavaScript",
          "-e",
          jxa,
          String(clampedDy),
          String(clampedDx),
          String(rawX),
          String(rawY),
          String(displayIndex),
        ]
      : ["-l", "JavaScript", "-e", jxa, String(clampedDy), String(clampedDx)];

    try {
      await execFileAsync(BIN_OSASCRIPT(), jxaArgs, { timeout: ACTION_CMD_TIMEOUT_MS });
      this.recordAction("scroll", `滚动 dy=${clampedDy} dx=${clampedDx}`, true);
      return { ok: true, action: "scroll", detail: `已滚动 dy=${clampedDy}, dx=${clampedDx}` };
    } catch (err) {
      const denied = isAccessibilityError(err);
      const message = denied ? ACCESSIBILITY_HINT : err instanceof Error ? err.message : String(err);
      this.recordAction("scroll", "滚动失败", false);
      return {
        ok: false,
        status: denied ? 403 : 500,
        action: "scroll",
        error: denied ? "accessibility_denied" : "scroll_failed",
        message,
      };
    }
  }

  private async handleTypeText(body: Record<string, unknown>): Promise<RemoteControlActionResult> {
    const text = body.text;
    if (typeof text !== "string" || text.length === 0 || text.length > 2000) {
      return {
        ok: false,
        status: 400,
        action: "type_text",
        error: "invalid_text",
        message: "text 需为 1 到 2000 字符的非空字符串",
      };
    }

    const isAsciiPrintable = /^[\x20-\x7e]+$/.test(text);
    const preview = text.length > 24 ? `${text.slice(0, 24)}…` : text;

    const bridged = await callElectronBridgeAction({
      action: "type_text",
      text,
    });
    if (bridged) {
      this.recordAction(
        "type_text",
        bridged.ok ? `输入文本 (${text.length} 字): ${preview}` : "输入文本失败",
        bridged.ok,
      );
      return bridged;
    }

    try {
      if (isAsciiPrintable) {
        const script = [
          "on run argv",
          "  set txt to item 1 of argv",
          '  tell application "System Events" to keystroke txt',
          "end run",
        ].join("\n");
        await execFileAsync(BIN_OSASCRIPT(), ["-e", script, text], {
          timeout: ACTION_CMD_TIMEOUT_MS,
        });
      } else {
        // Use clipboard paste for Unicode/Chinese/multiline text so macOS inputs it accurately
        let prevClipboard: string | null = null;
        let clipboardModified = false;
        let pasteSucceeded = false;
        try {
          const prev = await execFileAsync(BIN_PBPASTE(), [], { timeout: 1_500, encoding: "utf8" });
          prevClipboard = prev.stdout;
        } catch {
          prevClipboard = null;
        }

        try {
          await new Promise<void>((resolve, reject) => {
            const child = spawn(BIN_PBCOPY(), [], { stdio: ["pipe", "ignore", "ignore"] });
            child.on("error", reject);
            child.on("close", (code) =>
              code === 0 ? resolve() : reject(new Error(`pbcopy exited with code ${code}`)),
            );
            child.stdin.end(text, "utf8");
          });
          clipboardModified = true;

          await execFileAsync(
            BIN_OSASCRIPT(),
            ["-e", 'tell application "System Events" to keystroke "v" using command down'],
            { timeout: ACTION_CMD_TIMEOUT_MS },
          );
          pasteSucceeded = true;
        } finally {
          if (clipboardModified && prevClipboard !== null) {
            const restoreText = prevClipboard;
            const doRestore = () => {
              try {
                const child = spawn(BIN_PBCOPY(), [], { stdio: ["pipe", "ignore", "ignore"] });
                child.stdin.end(restoreText, "utf8");
              } catch {
                // ignore
              }
            };
            if (pasteSucceeded) {
              const restoreTimer = setTimeout(doRestore, 300);
              restoreTimer.unref?.();
            } else {
              doRestore();
            }
          }
        }
      }

      this.recordAction("type_text", `输入文本 (${text.length} 字): ${preview}`, true);
      return { ok: true, action: "type_text", detail: `已输入 ${text.length} 个字符` };
    } catch (err) {
      const denied = isAccessibilityError(err);
      const message = denied ? ACCESSIBILITY_HINT : err instanceof Error ? err.message : String(err);
      this.recordAction("type_text", "输入文本失败", false);
      return {
        ok: false,
        status: denied ? 403 : 500,
        action: "type_text",
        error: denied ? "accessibility_denied" : "type_text_failed",
        message,
      };
    }
  }

  private async handleHotkey(body: Record<string, unknown>): Promise<RemoteControlActionResult> {
    const rawKeys =
      typeof body.keys === "string"
        ? body.keys
        : typeof body.key === "string"
          ? body.key
          : "";
    const keys = rawKeys.trim();
    const parsed = parseHotkeySpec(keys);
    if (!parsed) {
      return {
        ok: false,
        status: 400,
        action: "hotkey",
        error: "invalid_hotkey",
        message: "无效的快捷键格式，例如 Return、Escape、Tab、cmd+c、cmd+v、space",
      };
    }

    const bridged = await callElectronBridgeAction({
      action: "hotkey",
      keys,
    });
    if (bridged) {
      this.recordAction(
        "hotkey",
        bridged.ok ? `快捷键 ${keys}` : `快捷键失败 ${keys}`,
        bridged.ok,
      );
      return bridged;
    }

    const usingClause =
      parsed.modifiers.length > 0 ? ` using {${parsed.modifiers.join(", ")}}` : "";
    let appleScript: string;
    if (typeof parsed.keyCode === "number") {
      appleScript = `tell application "System Events" to key code ${parsed.keyCode}${usingClause}`;
    } else {
      const escapedChar = (parsed.keyChar ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      appleScript = `tell application "System Events" to keystroke "${escapedChar}"${usingClause}`;
    }

    try {
      await execFileAsync(BIN_OSASCRIPT(), ["-e", appleScript], {
        timeout: ACTION_CMD_TIMEOUT_MS,
      });
      this.recordAction("hotkey", `快捷键 ${keys}`, true);
      return { ok: true, action: "hotkey", detail: `已发送快捷键 ${keys}` };
    } catch (err) {
      const denied = isAccessibilityError(err);
      const message = denied ? ACCESSIBILITY_HINT : err instanceof Error ? err.message : String(err);
      this.recordAction("hotkey", `快捷键失败 ${keys}`, false);
      return {
        ok: false,
        status: denied ? 403 : 500,
        action: "hotkey",
        error: denied ? "accessibility_denied" : "hotkey_failed",
        message,
      };
    }
  }
}
