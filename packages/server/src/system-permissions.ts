import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { MacPermissionId, MacPermissionItem, RuntimeEnvironmentStatus } from "@3pace/shared";
import { detectSandboxRuntimes } from "./runtime/linux-sandbox.ts";

const execFileAsync = promisify(execFile);

const UPGRADE_REBIND_HINT =
  "如果已在系统设置中看到开关亮着但仍未生效（首次切换正式签名后常见），请在 macOS「系统设置 → 隐私与安全性」中选中旧的 3pace 点左下角「−」号删除，再点「+」号重新添加 /Applications/3pace.app，重启一次后即可永久继承。";

export interface MacPermissionItemWithHint extends MacPermissionItem {
  detail?: string;
  hint?: string;
}

type PermissionStatus = MacPermissionItem["status"];

interface ElectronBridgePermissionsPayload {
  full_disk?: PermissionStatus;
  accessibility?: PermissionStatus;
  screen_recording?: PermissionStatus;
  microphone?: PermissionStatus;
  folders?: PermissionStatus;
}

interface AsyncMacProbeCache {
  accessibility: PermissionStatus;
  automation: PermissionStatus;
  screen_recording?: PermissionStatus;
  microphone?: PermissionStatus;
  full_disk?: PermissionStatus;
  folders?: PermissionStatus;
  fromElectronBridge: boolean;
  checkedAt: number;
}

const PROBE_CACHE_TTL_MS = 5_000;
let macProbeCache: AsyncMacProbeCache | null = null;
let macProbeInFlight: Promise<AsyncMacProbeCache> | null = null;

function isPermissionStatus(value: unknown): value is PermissionStatus {
  return value === "granted" || value === "not_granted" || value === "prompt";
}

function getElectronBridgeConfig(): { url: string; token: string } | null {
  if (process.env.THREE_PACE_TEST_MODE === "1") return null;
  const url = process.env.THREE_PACE_ELECTRON_BRIDGE_URL?.trim();
  const token = process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN?.trim();
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

async function fetchElectronBridgePermissions(): Promise<ElectronBridgePermissionsPayload | null> {
  const bridge = getElectronBridgeConfig();
  if (!bridge || process.platform !== "darwin") return null;
  try {
    const res = await fetch(`${bridge.url}/permissions`, {
      method: "GET",
      headers: { Authorization: `Bearer ${bridge.token}` },
      signal: AbortSignal.timeout(1_500),
    });
    if (!res.ok) return null;
    const raw = (await res.json()) as Record<string, unknown>;
    const payload: ElectronBridgePermissionsPayload = {};
    if (isPermissionStatus(raw.full_disk)) payload.full_disk = raw.full_disk;
    if (isPermissionStatus(raw.accessibility)) payload.accessibility = raw.accessibility;
    if (isPermissionStatus(raw.screen_recording)) payload.screen_recording = raw.screen_recording;
    if (isPermissionStatus(raw.microphone)) payload.microphone = raw.microphone;
    if (isPermissionStatus(raw.folders)) payload.folders = raw.folders;
    return payload;
  } catch {
    return null;
  }
}

function probeFullDiskAccess(): "granted" | "not_granted" {
  if (process.platform !== "darwin") return "not_granted";
  const home = os.homedir();
  const protectedDirs = [
    path.join(home, "Library", "Safari"),
    path.join(home, "Library", "Mail"),
    path.join(home, "Library", "Messages"),
    path.join(home, "Library", "Application Support", "com.apple.TCC"),
  ];
  for (const dir of protectedDirs) {
    try {
      if (!fs.existsSync(dir)) continue;
      fs.accessSync(dir, fs.constants.R_OK);
      fs.readdirSync(dir);
      return "granted";
    } catch {
      // Protected by TCC when Full Disk Access is not granted
    }
  }
  return "not_granted";
}

function probeDesktopDownloadsAccess(): "granted" | "not_granted" {
  const home = os.homedir();
  const dirs = [path.join(home, "Desktop"), path.join(home, "Downloads")];
  let checkedAny = false;
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    checkedAny = true;
    try {
      fs.accessSync(dir, fs.constants.R_OK);
    } catch {
      return "not_granted";
    }
  }
  return checkedAny ? "granted" : "not_granted";
}

async function probeAccessibilityAsync(): Promise<PermissionStatus> {
  try {
    const { stdout } = await execFileAsync(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", 'ObjC.import("ApplicationServices"); $.AXIsProcessTrusted() ? "granted" : "not_granted"'],
      { timeout: 1_200 },
    );
    return stdout.trim() === "granted" ? "granted" : "not_granted";
  } catch {
    return "not_granted";
  }
}

async function probeAutomationAsync(): Promise<PermissionStatus> {
  try {
    await execFileAsync(
      "/usr/bin/osascript",
      ["-e", 'tell application "System Events" to get name of first process whose frontmost is true'],
      { timeout: 1_200 },
    );
    return "granted";
  } catch {
    return "not_granted";
  }
}

async function refreshMacProbesAsync(force = false): Promise<AsyncMacProbeCache> {
  const now = Date.now();
  if (!force && macProbeCache && now - macProbeCache.checkedAt < PROBE_CACHE_TTL_MS) {
    return macProbeCache;
  }
  if (process.platform !== "darwin" || process.env.THREE_PACE_TEST_MODE === "1") {
    macProbeCache = {
      accessibility: "prompt",
      automation: "prompt",
      fromElectronBridge: false,
      checkedAt: now,
    };
    return macProbeCache;
  }
  if (macProbeInFlight && !force) {
    return macProbeInFlight;
  }
  const job = (async () => {
    const [bridgePerms, automation] = await Promise.all([
      fetchElectronBridgePermissions(),
      probeAutomationAsync(),
    ]);
    const accessibility =
      bridgePerms?.accessibility ?? (await probeAccessibilityAsync());
    const next: AsyncMacProbeCache = {
      accessibility,
      automation,
      screen_recording: bridgePerms?.screen_recording,
      microphone: bridgePerms?.microphone,
      full_disk: bridgePerms?.full_disk,
      folders: bridgePerms?.folders,
      fromElectronBridge: Boolean(bridgePerms),
      checkedAt: Date.now(),
    };
    macProbeCache = next;
    return next;
  })().finally(() => {
    if (macProbeInFlight === job) {
      macProbeInFlight = null;
    }
  });
  macProbeInFlight = job;
  return job;
}

export function probeMacPermissions(cached?: AsyncMacProbeCache | null): MacPermissionItemWithHint[] {
  const effectiveCache = cached ?? macProbeCache;
  if (!effectiveCache && process.platform === "darwin" && process.env.THREE_PACE_TEST_MODE !== "1") {
    void refreshMacProbesAsync(false).catch(() => {});
  }

  const fullDiskStatus: PermissionStatus = effectiveCache?.full_disk ?? probeFullDiskAccess();
  const accessibilityStatus: PermissionStatus = effectiveCache?.accessibility ?? "not_granted";
  const screenRecordingStatus: PermissionStatus = effectiveCache?.screen_recording ?? "prompt";
  const automationStatus: PermissionStatus = effectiveCache?.automation ?? "not_granted";
  const microphoneStatus: PermissionStatus = effectiveCache?.microphone ?? "prompt";
  const foldersStatus: PermissionStatus = effectiveCache?.folders ?? probeDesktopDownloadsAccess();

  return [
    {
      id: "full_disk",
      label: "完全磁盘访问权限",
      description: "读取受保护的本地目录与跨应用数据库（仅在你明确发起只读导入或诊断时使用）",
      status: fullDiskStatus,
      settingsUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
      canPrompt: false,
      ...(fullDiskStatus === "not_granted" ? { detail: UPGRADE_REBIND_HINT, hint: UPGRADE_REBIND_HINT } : {}),
    },
    {
      id: "accessibility",
      label: "辅助功能",
      description: "允许桌面自动化点击、键盘输入与窗口编排（高危操作仍需确认卡审批）",
      status: accessibilityStatus,
      settingsUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
      canPrompt: true,
      ...(accessibilityStatus === "not_granted" ? { detail: UPGRADE_REBIND_HINT, hint: UPGRADE_REBIND_HINT } : {}),
    },
    {
      id: "screen_recording",
      label: "屏幕录制与截图",
      description: "支持采集屏幕或应用窗口快照，供多模态视觉排查与界面核对",
      status: screenRecordingStatus,
      settingsUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
      canPrompt: true,
      ...(screenRecordingStatus === "not_granted" ? { detail: UPGRADE_REBIND_HINT, hint: UPGRADE_REBIND_HINT } : {}),
    },
    {
      id: "automation",
      label: "自动化 (Apple Events)",
      description: "通过 AppleScript 联动本地终端、浏览器与 macOS 原生应用",
      status: automationStatus,
      settingsUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
      canPrompt: true,
    },
    {
      id: "microphone",
      label: "麦克风与语音",
      description: "用于本地 Whisper 语音转写与语音消息输入",
      status: microphoneStatus,
      settingsUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
      canPrompt: true,
    },
    {
      id: "notifications",
      label: "系统通知",
      description: "后台任务完成、定时巡检异常或权限确认卡等待处理时发送桌面提醒",
      status: "prompt",
      settingsUrl: "x-apple.systempreferences:com.apple.preference.notifications",
      canPrompt: false,
    },
    {
      id: "folders",
      label: "桌面与下载文件夹",
      description: "读写 ~/Desktop 与 ~/Downloads 目录中的工作文档与附件",
      status: foldersStatus,
      settingsUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders",
      canPrompt: false,
    },
  ];
}

export function probeRuntimeEnvironments(): RuntimeEnvironmentStatus[] {
  const sandbox = detectSandboxRuntimes();
  const linuxSandboxAvailable = sandbox.containerAvailable || sandbox.worktreeAvailable;
  const linuxSandboxDetail = sandbox.containerAvailable
    ? `已就绪 · ${sandbox.preferredRuntime} Linux 容器 + Git Worktree 沙箱`
    : sandbox.worktreeAvailable
      ? "轻量 Git Worktree 沙箱已就绪；安装 OrbStack / Podman / Colima 可解锁完整 Linux 容器隔离"
      : "未检测到容器引擎或 Git，安装 OrbStack / Podman / Colima 可解锁完整 Linux 容器隔离";
  const linuxRuntimeName = sandbox.containerAvailable
    ? sandbox.preferredRuntime
    : sandbox.worktreeAvailable
      ? "worktree_ephemeral"
      : null;

  return [
    {
      id: "local_mac",
      label: "本机 macOS",
      available: true,
      detail: "当前桌面环境直连运行，受权限确认卡保护",
      runtimeName: "macOS",
    },
    {
      id: "linux_sandbox",
      label: "Linux 隔离沙盒",
      available: linuxSandboxAvailable,
      detail: linuxSandboxDetail,
      runtimeName: linuxRuntimeName,
    },
    {
      id: "background_mac",
      label: "后台电脑会话",
      available: process.platform === "darwin",
      detail: "独立后台工作目录与无干扰自动化窗口，不抢占当前键鼠焦点",
      runtimeName: process.platform === "darwin" ? "Background Session" : null,
    },
  ];
}

export function getSystemPermissionsStatus(): {
  ok: true;
  permissions: MacPermissionItemWithHint[];
  environments: RuntimeEnvironmentStatus[];
} {
  return {
    ok: true,
    permissions: probeMacPermissions(),
    environments: probeRuntimeEnvironments(),
  };
}

export async function getSystemPermissionsStatusAsync(): Promise<{
  ok: true;
  permissions: MacPermissionItemWithHint[];
  environments: RuntimeEnvironmentStatus[];
}> {
  const cached = await refreshMacProbesAsync(false);
  return {
    ok: true,
    permissions: probeMacPermissions(cached),
    environments: probeRuntimeEnvironments(),
  };
}

export async function requestMacPermission(
  permissionIdRaw: unknown,
): Promise<
  | { ok: true; openedUrl: string; permissions: MacPermissionItemWithHint[] }
  | { ok: false; error: string }
> {
  const permissionId = String(permissionIdRaw ?? "").trim() as MacPermissionId;
  const currentList = probeMacPermissions();
  const item = currentList.find((p) => p.id === permissionId);
  if (!item) {
    return { ok: false, error: `未知的系统权限项: ${String(permissionIdRaw ?? "")}` };
  }

  if (process.platform === "darwin" && process.env.THREE_PACE_TEST_MODE !== "1") {
    let handledByBridge = false;
    const bridge = getElectronBridgeConfig();
    if (bridge) {
      try {
        const res = await fetch(`${bridge.url}/permissions/prompt`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${bridge.token}`,
          },
          body: JSON.stringify({ permissionId }),
          signal: AbortSignal.timeout(3_000),
        });
        if (res.ok) {
          handledByBridge = true;
        }
      } catch {
        handledByBridge = false;
      }
    }

    if (!handledByBridge) {
      if (permissionId === "accessibility") {
        void execFileAsync(
          "/usr/bin/osascript",
          ["-e", 'tell application "System Events" to UI elements enabled'],
          { timeout: 2_500 },
        ).catch(() => {});
      } else if (permissionId === "screen_recording") {
        const tmpShot = path.join(os.tmpdir(), `3pace-perm-check-${process.pid}.png`);
        void execFileAsync("/usr/sbin/screencapture", ["-x", "-t", "png", tmpShot], {
          timeout: 2_500,
        })
          .then(() => {
            try {
              fs.rmSync(tmpShot, { force: true });
            } catch {
              // ignore
            }
          })
          .catch(() => {});
      }

      try {
        await execFileAsync("/usr/bin/open", [item.settingsUrl], { timeout: 3_000 });
      } catch {
        // Ignore if headless macOS session cannot launch System Settings
      }
    }
  }

  const refreshed = await refreshMacProbesAsync(true);
  return {
    ok: true,
    openedUrl: item.settingsUrl,
    permissions: probeMacPermissions(refreshed),
  };
}
