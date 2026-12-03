import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { MacPermissionId, MacPermissionItem, RuntimeEnvironmentStatus } from "@3pace/shared";
import { resolveCliBinary } from "./ai/engines.ts";

const execFileAsync = promisify(execFile);

function probeFullDiskAccess(): "granted" | "not_granted" {
  if (process.platform !== "darwin") return "not_granted";
  const home = os.homedir();
  const protectedDirs = [
    path.join(home, "Library", "Safari"),
    path.join(home, "Library", "Mail"),
    path.join(home, "Library", "Messages"),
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

type PermissionStatus = MacPermissionItem["status"];

interface AsyncMacProbeCache {
  accessibility: PermissionStatus;
  screen_recording: PermissionStatus;
  automation: PermissionStatus;
  checkedAt: number;
}

const PROBE_CACHE_TTL_MS = 5_000;
let macProbeCache: AsyncMacProbeCache | null = null;
let macProbeInFlight: Promise<AsyncMacProbeCache> | null = null;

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

async function probeScreenRecordingAsync(): Promise<PermissionStatus> {
  try {
    const script = [
      'ObjC.import("CoreGraphics");',
      'ObjC.import("Foundation");',
      "var ref = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID);",
      "var arr = ObjC.deepUnwrap(ObjC.castRefToObject(ref));",
      'var ok = Array.isArray(arr) && arr.some(function(w){ return w.kCGWindowName && w.kCGWindowOwnerName !== "Window Server" && w.kCGWindowOwnerName !== "Control Center" && w.kCGWindowOwnerName !== "Dock"; });',
      'ok ? "granted" : "not_granted"',
    ].join(" ");
    const { stdout } = await execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], {
      timeout: 1_200,
    });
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
      screen_recording: "prompt",
      automation: "prompt",
      checkedAt: now,
    };
    return macProbeCache;
  }
  if (macProbeInFlight && !force) {
    return macProbeInFlight;
  }
  const job = Promise.all([
    probeAccessibilityAsync(),
    probeScreenRecordingAsync(),
    probeAutomationAsync(),
  ]).then(([accessibility, screen_recording, automation]) => {
    const next: AsyncMacProbeCache = {
      accessibility,
      screen_recording,
      automation,
      checkedAt: Date.now(),
    };
    macProbeCache = next;
    return next;
  }).finally(() => {
    if (macProbeInFlight === job) {
      macProbeInFlight = null;
    }
  });
  macProbeInFlight = job;
  return job;
}

export function probeMacPermissions(cached?: AsyncMacProbeCache | null): MacPermissionItem[] {
  const fullDiskStatus = probeFullDiskAccess();
  const foldersStatus = probeDesktopDownloadsAccess();
  const effectiveCache = cached ?? macProbeCache;
  if (!effectiveCache && process.platform === "darwin" && process.env.THREE_PACE_TEST_MODE !== "1") {
    void refreshMacProbesAsync(false).catch(() => {});
  }

  return [
    {
      id: "full_disk",
      label: "完全磁盘访问权限",
      description: "读取受保护的本地目录与跨应用数据库（仅在你明确发起只读导入或诊断时使用）",
      status: fullDiskStatus,
      settingsUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
      canPrompt: false,
    },
    {
      id: "accessibility",
      label: "辅助功能",
      description: "允许桌面自动化点击、键盘输入与窗口编排（高危操作仍需确认卡审批）",
      status: effectiveCache?.accessibility ?? "not_granted",
      settingsUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
      canPrompt: true,
    },
    {
      id: "screen_recording",
      label: "屏幕录制与截图",
      description: "支持采集屏幕或应用窗口快照，供多模态视觉排查与界面核对",
      status: effectiveCache?.screen_recording ?? "not_granted",
      settingsUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
      canPrompt: true,
    },
    {
      id: "automation",
      label: "自动化 (Apple Events)",
      description: "通过 AppleScript 联动本地终端、浏览器与 macOS 原生应用",
      status: effectiveCache?.automation ?? "not_granted",
      settingsUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
      canPrompt: true,
    },
    {
      id: "microphone",
      label: "麦克风与语音",
      description: "用于本地 Whisper 语音转写与语音消息输入",
      status: "prompt",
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
  const containerBin =
    resolveCliBinary("docker") || resolveCliBinary("orb") || resolveCliBinary("limactl");
  const containerName = containerBin ? path.basename(containerBin) : null;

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
      available: Boolean(containerBin),
      detail: containerBin
        ? `已检测到本机容器引擎 (${containerName})，可隔离执行高危构建与脚本`
        : "未检测到 Docker / OrbStack / Lima，安装后可启用 Linux 隔离沙盒",
      runtimeName: containerName,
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
  permissions: MacPermissionItem[];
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
  permissions: MacPermissionItem[];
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
  | { ok: true; openedUrl: string; permissions: MacPermissionItem[] }
  | { ok: false; error: string }
> {
  const permissionId = String(permissionIdRaw ?? "").trim() as MacPermissionId;
  const currentList = probeMacPermissions();
  const item = currentList.find((p) => p.id === permissionId);
  if (!item) {
    return { ok: false, error: `未知的系统权限项: ${String(permissionIdRaw ?? "")}` };
  }

  if (process.platform === "darwin" && process.env.THREE_PACE_TEST_MODE !== "1") {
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

  const refreshed = await refreshMacProbesAsync(true);
  return {
    ok: true,
    openedUrl: item.settingsUrl,
    permissions: probeMacPermissions(refreshed),
  };
}
