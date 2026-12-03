import type { MacPermissionId, MacPermissionItem, RuntimeEnvironmentStatus, SandboxSessionItem } from "@3pace/shared";
import { Badge, Button } from "@3pace/ui";
import {
  Bell,
  Box,
  Check,
  ExternalLink,
  FolderOpen,
  GitBranch,
  HardDrive,
  Info,
  Laptop,
  Mic,
  Monitor,
  MonitorPlay,
  MousePointerClick,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { SettingsGroup } from "./SettingsRow.tsx";

type NativePermStatus = "granted" | "not_granted" | "prompt";

interface NativeMacPermissionsPayload {
  platform?: string;
  accessibility?: NativePermStatus;
  microphone?: NativePermStatus;
  screen_recording?: NativePermStatus;
  full_disk?: NativePermStatus;
  folders?: NativePermStatus;
}

interface NativePermBridge {
  getMacPermissions?: () => Promise<NativeMacPermissionsPayload | null>;
  promptMacPermission?: (permissionId: MacPermissionId) => Promise<{ ok: boolean; granted?: boolean }>;
}

type ServerPermItem = MacPermissionItem & {
  detail?: string;
  hint?: string;
};

interface NormalizedSandboxSession {
  id: string;
  mode: "worktree_ephemeral" | "isolated_container";
  runtime: string | null;
  workDir: string;
  port: number | null;
  status: string;
  createdAt: number;
}

interface NormalizedSandboxStatus {
  tier1: {
    available: boolean;
    detail: string;
    gitPath?: string | null;
  };
  tier2: {
    available: boolean;
    runtime: string | null;
    availableRuntimes: string[];
    detail: string;
    installGuide: string;
    appleContainerDetected: boolean;
    appleContainerNote: string | null;
  };
  sessions: NormalizedSandboxSession[];
}

const DEFAULT_REBIND_HINT =
  "若已在系统设置中勾选但仍未生效，请先移除旧条目或关闭再重新打开开关，以绑定新版签名";

const DEFAULT_SANDBOX_INSTALL_GUIDE =
  "推荐使用免费开源的 Podman（brew install podman && podman machine init && podman machine start）、Colima（brew install colima docker && colima start）或轻量快速的 OrbStack（brew install --cask orbstack）。";

const DEFAULT_APPLE_CONTAINER_NOTE =
  "暂不推荐 Apple 原生 container CLI：相比 Podman / Colima / OrbStack，其暂未原生支持按任务动态绑定 127.0.0.1 临时回环端口与标准 OCI --network=none|bridge 隔离参数。";

function getNativePermBridge(): NativePermBridge | null {
  if (typeof window === "undefined") return null;
  const w = window as Window & {
    threePaceDesktop?: NativePermBridge;
    threePace?: NativePermBridge;
  };
  return w.threePaceDesktop ?? w.threePace ?? null;
}

function normalizeSandboxStatus(raw: unknown): NormalizedSandboxStatus | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const tiers = (obj.tiers && typeof obj.tiers === "object" ? obj.tiers : null) as Record<string, unknown> | null;
  const t1Raw = (tiers?.worktree_ephemeral ?? obj.tier1) as Record<string, unknown> | undefined;
  const t2Raw = (tiers?.isolated_container ?? obj.tier2) as Record<string, unknown> | undefined;

  const rawRuntimes = Array.isArray(t2Raw?.availableRuntimes) ? t2Raw.availableRuntimes : [];
  const runtimeNames: string[] = [];
  for (const entry of rawRuntimes) {
    if (typeof entry === "string" && entry.trim()) {
      runtimeNames.push(entry.trim());
    } else if (entry && typeof entry === "object" && typeof (entry as { name?: unknown }).name === "string") {
      runtimeNames.push((entry as { name: string }).name);
    }
  }
  const preferredRuntime = typeof t2Raw?.runtime === "string" && t2Raw.runtime.trim() ? t2Raw.runtime.trim() : null;
  if (preferredRuntime && !runtimeNames.includes(preferredRuntime)) {
    runtimeNames.unshift(preferredRuntime);
  }

  const rawSessions = Array.isArray(obj.sessions) ? (obj.sessions as Array<SandboxSessionItem & { loopbackPort?: number | null }>) : [];
  const sessions: NormalizedSandboxSession[] = rawSessions.map((s) => ({
    id: s.id,
    mode: s.mode,
    runtime: s.runtime ?? null,
    workDir: s.workDir,
    port: typeof s.loopbackPort === "number" ? s.loopbackPort : typeof s.port === "number" ? s.port : null,
    status: s.status,
    createdAt: s.createdAt,
  }));

  return {
    tier1: {
      available: Boolean(t1Raw?.available ?? true),
      detail:
        typeof t1Raw?.detail === "string" && t1Raw.detail.trim()
          ? t1Raw.detail
          : "零依赖轻量隔离：按任务创建独立 Git Worktree 与临时回环端口，任务结束后自动清理",
      gitPath: typeof t1Raw?.gitPath === "string" ? t1Raw.gitPath : null,
    },
    tier2: {
      available: Boolean(t2Raw?.available),
      runtime: preferredRuntime,
      availableRuntimes: runtimeNames,
      detail:
        typeof t2Raw?.detail === "string" && t2Raw.detail.trim()
          ? t2Raw.detail
          : "未检测到 Podman / Colima / OrbStack / Docker 容器引擎",
      installGuide:
        typeof t2Raw?.installGuide === "string" && t2Raw.installGuide.trim()
          ? t2Raw.installGuide
          : DEFAULT_SANDBOX_INSTALL_GUIDE,
      appleContainerDetected: Boolean(t2Raw?.appleContainerDetected),
      appleContainerNote:
        typeof t2Raw?.appleContainerNote === "string" && t2Raw.appleContainerNote.trim()
          ? t2Raw.appleContainerNote
          : null,
    },
    sessions,
  };
}

const CANONICAL_PERMISSIONS: ReadonlyArray<{
  id: MacPermissionId;
  label: string;
  description: string;
  settingsUrl: string;
  Icon: typeof HardDrive;
}> = [
  {
    id: "full_disk",
    label: "完全磁盘访问 (Full Disk Access)",
    description: "允许读取跨目录项目文件与本机工具缓存",
    settingsUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
    Icon: HardDrive,
  },
  {
    id: "accessibility",
    label: "辅助功能 (Accessibility)",
    description: "允许 AI 辅助操控桌面应用与快捷键自动化",
    settingsUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
    Icon: MousePointerClick,
  },
  {
    id: "screen_recording",
    label: "屏幕录制 (Screen Recording)",
    description: "允许截屏诊断与读取小程序/应用实时画面",
    settingsUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    Icon: Monitor,
  },
  {
    id: "automation",
    label: "自动化 (Automation / AppleEvents)",
    description: "允许通过 AppleScript 联动 Finder、终端与浏览器",
    settingsUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
    Icon: Terminal,
  },
  {
    id: "microphone",
    label: "麦克风 (Microphone)",
    description: "允许聊天语音听写输入",
    settingsUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    Icon: Mic,
  },
  {
    id: "notifications",
    label: "系统通知 (Notifications)",
    description: "允许后台任务完成或待拍板时发送提醒",
    settingsUrl: "x-apple.systempreferences:com.apple.preference.notifications",
    Icon: Bell,
  },
  {
    id: "folders",
    label: "文件与文件夹 (桌面 / 文稿 / 下载)",
    description: "允许收发与整理常用目录附件",
    settingsUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders",
    Icon: FolderOpen,
  },
];

const REBIND_HINT_IDS = new Set<MacPermissionId>(["full_disk", "accessibility", "screen_recording"]);

const HOST_ENVIRONMENTS: ReadonlyArray<{
  id: "local_mac" | "background_mac";
  label: string;
  defaultAvailable: boolean;
  fallbackDetail: string;
  hint: string;
  Icon: typeof Laptop;
}> = [
  {
    id: "local_mac",
    label: "本机 macOS",
    defaultAvailable: true,
    fallbackDetail: "当前宿主会话已就绪，可直接读写授权工作区与调用本机 CLI",
    hint: "零虚拟化损耗，适合日常编码、文档协作与桌面应用联动",
    Icon: Laptop,
  },
  {
    id: "background_mac",
    label: "后台电脑会话",
    defaultAvailable: true,
    fallbackDetail: "独立后台工作目录与无焦点自动化会话已就绪",
    hint: "独立后台工作目录与自动化窗口，不抢占当前鼠标与键盘焦点",
    Icon: MonitorPlay,
  },
];

function readBrowserNotificationStatus(): NativePermStatus | null {
  if (typeof window === "undefined" || !("Notification" in window)) return null;
  if (Notification.permission === "granted") return "granted";
  if (Notification.permission === "default") return "prompt";
  return "not_granted";
}

function mergeNativeAndServer(
  nativeVal: NativePermStatus | undefined,
  serverVal: MacPermissionItem["status"] | undefined,
): MacPermissionItem["status"] {
  if (nativeVal === "granted" || serverVal === "granted") return "granted";
  if (nativeVal) return nativeVal;
  return serverVal ?? "not_granted";
}

export function SystemPermissionsTab() {
  const [serverPerms, setServerPerms] = useState<ServerPermItem[]>([]);
  const [nativePerms, setNativePerms] = useState<NativeMacPermissionsPayload | null>(null);
  const [browserNotif, setBrowserNotif] = useState<NativePermStatus | null>(() =>
    readBrowserNotificationStatus(),
  );
  const [browserMicGranted, setBrowserMicGranted] = useState(false);
  const [environments, setEnvironments] = useState<RuntimeEnvironmentStatus[]>([]);
  const [sandboxStatus, setSandboxStatus] = useState<NormalizedSandboxStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [requestingId, setRequestingId] = useState<MacPermissionId | "all" | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const refreshAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const bridge = getNativePermBridge();
      const [apiRes, nativeRes, sbxRes] = await Promise.all([
        desktopApi.fetchSystemPermissions(),
        bridge?.getMacPermissions ? bridge.getMacPermissions().catch(() => null) : Promise.resolve(null),
        desktopApi.fetchSandboxStatus().catch(() => null),
      ]);
      if (apiRes.permissions.length > 0) {
        setServerPerms(apiRes.permissions as ServerPermItem[]);
      }
      if (apiRes.environments.length > 0) {
        setEnvironments(apiRes.environments);
      }
      if (nativeRes) {
        setNativePerms(nativeRes);
      }
      const normalizedSandbox = normalizeSandboxStatus(sbxRes);
      if (normalizedSandbox) {
        setSandboxStatus(normalizedSandbox);
      }
      setBrowserNotif(readBrowserNotificationStatus());
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll(false);
    const onFocus = () => {
      void refreshAll(true);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshAll]);

  const mergedPermissions = useMemo(() => {
    const byId = new Map<MacPermissionId, ServerPermItem>(serverPerms.map((p) => [p.id, p]));
    return CANONICAL_PERMISSIONS.map((meta) => {
      const srv = byId.get(meta.id);
      let status: MacPermissionItem["status"] = srv?.status ?? "not_granted";

      if (meta.id === "full_disk") {
        status = mergeNativeAndServer(nativePerms?.full_disk, srv?.status);
      } else if (meta.id === "folders") {
        status = mergeNativeAndServer(nativePerms?.folders, srv?.status);
      } else if (meta.id === "accessibility") {
        status = mergeNativeAndServer(nativePerms?.accessibility, srv?.status);
      } else if (meta.id === "screen_recording") {
        status = mergeNativeAndServer(nativePerms?.screen_recording, srv?.status);
      } else if (meta.id === "microphone") {
        status = browserMicGranted
          ? "granted"
          : mergeNativeAndServer(nativePerms?.microphone, srv?.status);
      } else if (meta.id === "notifications") {
        if (browserNotif === "granted" || srv?.status === "granted") {
          status = "granted";
        } else if (browserNotif) {
          status = browserNotif;
        }
      }

      const rebindHint =
        status === "not_granted" && REBIND_HINT_IDS.has(meta.id)
          ? srv?.hint || srv?.detail || DEFAULT_REBIND_HINT
          : null;

      return {
        id: meta.id,
        label: meta.label,
        description: meta.description,
        status,
        rebindHint,
        settingsUrl: srv?.settingsUrl || meta.settingsUrl,
        Icon: meta.Icon,
      };
    });
  }, [serverPerms, nativePerms, browserMicGranted, browserNotif]);

  const grantedCount = useMemo(
    () => mergedPermissions.filter((p) => p.status === "granted").length,
    [mergedPermissions],
  );

  const pendingItems = useMemo(
    () => mergedPermissions.filter((p) => p.status !== "granted"),
    [mergedPermissions],
  );

  const handleRequestSingle = async (id: MacPermissionId, label: string) => {
    setRequestingId(id);
    setFeedback(null);
    try {
      const bridge = getNativePermBridge();

      if (id === "notifications" && typeof window !== "undefined" && "Notification" in window) {
        if (Notification.permission === "default") {
          const perm = await Notification.requestPermission();
          setBrowserNotif(readBrowserNotificationStatus());
          if (perm === "granted") {
            setFeedback("系统通知权限已就绪");
            await refreshAll(true);
            return;
          }
        }
      }

      if (id === "microphone") {
        if (bridge?.promptMacPermission) {
          const res = await bridge.promptMacPermission("microphone");
          if (res?.granted) {
            setBrowserMicGranted(true);
            setFeedback("麦克风权限已授权");
            await refreshAll(true);
            return;
          }
        }
        if (typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia) {
          try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            for (const track of stream.getTracks()) {
              track.stop();
            }
            setBrowserMicGranted(true);
            setFeedback("麦克风权限已授权");
            await refreshAll(true);
            return;
          } catch {
            // Fall through to open macOS System Settings pane
          }
        }
      }

      if (id === "accessibility" && bridge?.promptMacPermission) {
        const res = await bridge.promptMacPermission("accessibility");
        if (res?.granted) {
          setFeedback("辅助功能权限已授权");
          await refreshAll(true);
          return;
        }
      }

      const [srvRes] = await Promise.all([
        desktopApi.requestSystemPermission(id),
        id !== "accessibility" && id !== "microphone" && bridge?.promptMacPermission
          ? bridge.promptMacPermission(id)
          : Promise.resolve(null),
      ]);

      if (srvRes.permissions && srvRes.permissions.length > 0) {
        setServerPerms(srvRes.permissions as ServerPermItem[]);
      }

      setFeedback(`已唤起「${label.split(" (")[0]}」系统授权设置，开启开关后切回 3pace 自动生效`);
      await refreshAll(true);
    } finally {
      setRequestingId(null);
    }
  };

  const handleRequestAllPending = async () => {
    if (pendingItems.length === 0) {
      await refreshAll(false);
      return;
    }
    setRequestingId("all");
    setFeedback(null);
    try {
      if (
        pendingItems.some((p) => p.id === "notifications") &&
        typeof window !== "undefined" &&
        "Notification" in window &&
        Notification.permission === "default"
      ) {
        await Notification.requestPermission().catch(() => null);
        setBrowserNotif(readBrowserNotificationStatus());
      }

      if (
        pendingItems.some((p) => p.id === "microphone") &&
        typeof navigator !== "undefined" &&
        navigator.mediaDevices?.getUserMedia
      ) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          for (const track of stream.getTracks()) track.stop();
          setBrowserMicGranted(true);
        } catch {
          // ignore
        }
      }

      const bridge = getNativePermBridge();
      const firstSystemPane =
        pendingItems.find((p) => p.id !== "notifications" && p.id !== "microphone") ?? pendingItems[0];

      if (firstSystemPane) {
        await Promise.all([
          desktopApi.requestSystemPermission(firstSystemPane.id),
          bridge?.promptMacPermission ? bridge.promptMacPermission(firstSystemPane.id) : Promise.resolve(null),
        ]);
      }

      setFeedback("已触发直接授权弹窗并打开 macOS「隐私与安全性」，勾选授权后切回即可自动刷新");
      await refreshAll(true);
    } finally {
      setRequestingId(null);
    }
  };

  const mergedHostEnvs = useMemo(() => {
    const byId = new Map(environments.map((e) => [e.id, e]));
    return HOST_ENVIRONMENTS.map((meta) => {
      const live = byId.get(meta.id);
      const available = live ? live.available : meta.defaultAvailable;
      const runtimeBadge =
        live?.runtimeName ||
        (meta.id === "local_mac" ? "macOS Native" : "独立工作目录");
      return {
        ...meta,
        available,
        detail: live?.detail || meta.fallbackDetail,
        runtimeBadge,
      };
    });
  }, [environments]);

  const allGranted = grantedCount === mergedPermissions.length;
  const tier1Ready = sandboxStatus?.tier1.available ?? true;
  const tier2Ready = sandboxStatus?.tier2.available ?? false;
  const detectedRuntimes = sandboxStatus?.tier2.availableRuntimes ?? [];
  const activeSessions = sandboxStatus?.sessions ?? [];

  return (
    <div className="flex flex-col gap-6">
      {/* Top Health Check Banner */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-4 py-3.5"
        style={{
          background: "var(--bg-card)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex min-w-0 items-center gap-3">
          <div
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px]"
            style={{
              background: allGranted
                ? "color-mix(in srgb, var(--status-online) 12%, transparent)"
                : "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
              color: allGranted ? "var(--status-online)" : "var(--ink-primary)",
            }}
          >
            <ShieldCheck size={17} strokeWidth={1.75} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                macOS 系统权限体检
              </span>
              <span
                className="tp-tabular inline-flex items-center gap-1 rounded-full px-2.5 py-0.5"
                style={{
                  fontSize: 11,
                  fontWeight: 500,
                  background: allGranted
                    ? "color-mix(in srgb, var(--status-online) 12%, transparent)"
                    : "var(--bg-elevated)",
                  color: allGranted ? "var(--status-online)" : "var(--ink-secondary)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                {allGranted ? <Check size={11} strokeWidth={2.2} /> : null}
                已就绪 {grantedCount} / {mergedPermissions.length} 项
              </span>
            </div>
            <div className="mt-0.5 truncate" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
              集中管理磁盘读写、辅助操控、录屏、自动化与语音通知权限，切换回窗口自动复检
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="xs"
            variant="secondary"
            disabled={loading || requestingId !== null}
            onClick={() => void refreshAll(false)}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
            一键检测刷新
          </Button>
          {pendingItems.length > 0 ? (
            <Button
              size="xs"
              variant="primary"
              disabled={requestingId !== null}
              onClick={() => void handleRequestAllPending()}
            >
              {requestingId === "all" ? "唤起中…" : "一键申请待授权项"}
            </Button>
          ) : null}
        </div>
      </div>

      {feedback ? (
        <div
          className="rounded-[11px] px-3.5 py-2"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
            fontSize: 12,
            color: "var(--ink-secondary)",
          }}
        >
          {feedback}
        </div>
      ) : null}

      {/* Section 1: All 7 macOS Permissions */}
      <SettingsGroup
        title="全部可申请的本机权限"
        hint="敏感写操作仍受聊天确认卡片与项目权限护栏二次保护"
      >
        {mergedPermissions.map((item) => {
          const granted = item.status === "granted";
          const isBusy = requestingId === item.id;
          const Icon = item.Icon;

          return (
            <div
              key={item.id}
              className="flex items-start justify-between gap-4 py-3"
              style={{ borderColor: "var(--edge-hairline)" }}
            >
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <div
                  className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px]"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                    color: granted ? "var(--ink-primary)" : "var(--ink-tertiary)",
                  }}
                >
                  <Icon size={14.5} strokeWidth={1.65} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                      {item.label}
                    </span>
                    <span
                      className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5"
                      style={{
                        fontSize: 10.5,
                        fontWeight: 500,
                        background: granted
                          ? "color-mix(in srgb, var(--status-online) 11%, transparent)"
                          : "var(--bg-subtle)",
                        color: granted ? "var(--status-online)" : "var(--ink-muted)",
                        border: granted ? "none" : "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{
                          background: granted ? "var(--status-online)" : "var(--edge-strong)",
                        }}
                      />
                      {granted ? "已授权" : "待授权"}
                    </span>
                  </div>
                  <div
                    style={{
                      fontSize: 12,
                      color: "var(--ink-tertiary)",
                      marginTop: 2,
                      lineHeight: 1.45,
                    }}
                  >
                    {item.description}
                  </div>
                  {item.rebindHint ? (
                    <div
                      className="mt-1.5 flex items-start gap-1.5 rounded-[8px] px-2.5 py-1.5"
                      style={{
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                        fontSize: 11.5,
                        lineHeight: 1.45,
                        color: "var(--ink-secondary)",
                      }}
                    >
                      <Info size={12.5} className="mt-0.5 shrink-0" style={{ color: "var(--ink-tertiary)" }} />
                      <span>{item.rebindHint}</span>
                    </div>
                  ) : null}
                </div>
              </div>

              <div className="shrink-0 pt-0.5">
                <Button
                  size="xs"
                  variant={granted ? "ghost" : "secondary"}
                  disabled={requestingId !== null}
                  onClick={() => void handleRequestSingle(item.id, item.label)}
                >
                  {isBusy ? (
                    "请求中…"
                  ) : granted ? (
                    <>
                      <span>打开设置</span>
                      <ExternalLink size={11} />
                    </>
                  ) : (
                    "一键申请"
                  )}
                </Button>
              </div>
            </div>
          );
        })}
      </SettingsGroup>

      {/* Section 2: 2-Tier Linux Sandbox & Execution Environments */}
      <SettingsGroup
        title="运行环境与两级沙箱隔离"
        hint="可在成员设置或聊天顶部随时切换 Bot 执行环境"
      >
        {/* Tier 1: Lightweight Git Worktree Sandbox */}
        <div className="flex items-start justify-between gap-4 py-3.5" style={{ borderColor: "var(--edge-hairline)" }}>
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <div
              className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px]"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
                color: tier1Ready ? "var(--ink-primary)" : "var(--ink-tertiary)",
              }}
            >
              <GitBranch size={14.5} strokeWidth={1.65} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                  Tier 1 · 轻量 Git Worktree 沙箱
                </span>
                <Badge tone={tier1Ready ? "online" : "neutral"}>
                  {tier1Ready ? "已就绪" : "未检测到 Git"}
                </Badge>
                <span
                  className="font-mono-code rounded-full px-2 py-0.5"
                  style={{
                    fontSize: 10.5,
                    background: "var(--bg-subtle)",
                    color: "var(--ink-tertiary)",
                  }}
                >
                  worktree_ephemeral
                </span>
              </div>
              <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginTop: 3, lineHeight: 1.45 }}>
                {sandboxStatus?.tier1.detail ??
                  "零依赖轻量隔离已就绪：按任务创建独立 Git Worktree 与临时回环端口，任务结束后自动清理"}
              </div>
            </div>
          </div>
        </div>

        {/* Tier 2: Linux Isolated Container */}
        <div className="flex flex-col gap-2.5 py-3.5" style={{ borderColor: "var(--edge-hairline)" }}>
          <div className="flex items-start gap-3">
            <div
              className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px]"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
                color: tier2Ready ? "var(--ink-primary)" : "var(--ink-tertiary)",
              }}
            >
              <Box size={14.5} strokeWidth={1.65} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                  Tier 2 · Linux 隔离容器
                </span>
                <Badge tone={tier2Ready ? "online" : "neutral"}>
                  {tier2Ready ? "已就绪" : "待安装容器引擎"}
                </Badge>
                {detectedRuntimes.map((rt) => (
                  <span
                    key={rt}
                    className="font-mono-code rounded-full px-2 py-0.5"
                    style={{
                      fontSize: 10.5,
                      background: "var(--bg-subtle)",
                      color: "var(--ink-primary)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    {rt}
                  </span>
                ))}
              </div>
              <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginTop: 3, lineHeight: 1.45 }}>
                {sandboxStatus?.tier2.detail ??
                  "自动检测本机 Podman / Colima / OrbStack / Docker，提供完整 Linux 文件系统与网络隔离"}
              </div>

              {!tier2Ready ? (
                <div
                  className="mt-2.5 flex flex-col gap-2 rounded-[10px] p-3"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <div style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                    推荐安装的本机容器引擎（任选其一）
                  </div>
                  <div className="flex flex-col gap-1.5" style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span>Podman（免费开源，推荐）</span>
                      <code className="font-mono-code" style={{ fontSize: 11, color: "var(--ink-primary)" }}>
                        brew install podman && podman machine init && podman machine start
                      </code>
                    </div>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span>Colima（免费开源轻量）</span>
                      <code className="font-mono-code" style={{ fontSize: 11, color: "var(--ink-primary)" }}>
                        brew install colima docker && colima start
                      </code>
                    </div>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span>OrbStack（macOS 体验最佳）</span>
                      <code className="font-mono-code" style={{ fontSize: 11, color: "var(--ink-primary)" }}>
                        brew install --cask orbstack
                      </code>
                    </div>
                  </div>
                  <div
                    className="pt-1.5"
                    style={{
                      borderTop: "0.5px solid var(--edge-hairline)",
                      fontSize: 11,
                      lineHeight: 1.5,
                      color: "var(--ink-muted)",
                    }}
                  >
                    {sandboxStatus?.tier2.appleContainerNote ?? DEFAULT_APPLE_CONTAINER_NOTE}
                  </div>
                </div>
              ) : sandboxStatus?.tier2.appleContainerNote ? (
                <div
                  className="mt-2 rounded-[8px] px-2.5 py-1.5"
                  style={{
                    background: "var(--bg-subtle)",
                    fontSize: 11,
                    lineHeight: 1.45,
                    color: "var(--ink-muted)",
                  }}
                >
                  {sandboxStatus.tier2.appleContainerNote}
                </div>
              ) : null}

              {/* Active Sandbox Sessions */}
              <div className="mt-3 flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-tertiary)" }}>
                    当前活跃沙箱会话
                  </span>
                  <span className="tp-tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                    {activeSessions.length} 个
                  </span>
                </div>
                {activeSessions.length === 0 ? (
                  <div
                    className="rounded-[9px] px-3 py-2"
                    style={{
                      background: "var(--bg-panel)",
                      border: "0.5px solid var(--edge-hairline)",
                      fontSize: 11.5,
                      color: "var(--ink-muted)",
                    }}
                  >
                    当前暂无运行中的沙箱会话
                  </div>
                ) : (
                  <div
                    className="flex flex-col divide-y rounded-[9px]"
                    style={{
                      background: "var(--bg-panel)",
                      border: "0.5px solid var(--edge-hairline)",
                      borderColor: "var(--edge-hairline)",
                    }}
                  >
                    {activeSessions.map((session) => (
                      <div
                        key={session.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                        style={{ borderColor: "var(--edge-hairline)" }}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="rounded-full px-1.5 py-0.5"
                              style={{
                                fontSize: 10,
                                fontWeight: 500,
                                background: "var(--bg-subtle)",
                                color: "var(--ink-secondary)",
                              }}
                            >
                              {session.mode === "isolated_container" ? "Tier 2 容器" : "Tier 1 Worktree"}
                            </span>
                            {session.runtime ? (
                              <span className="font-mono-code" style={{ fontSize: 11, color: "var(--ink-primary)" }}>
                                {session.runtime}
                              </span>
                            ) : null}
                            {session.port ? (
                              <span className="font-mono-code tp-tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                                127.0.0.1:{session.port}
                              </span>
                            ) : null}
                          </div>
                          <div
                            className="font-mono-code mt-0.5 truncate"
                            style={{ fontSize: 11, color: "var(--ink-tertiary)" }}
                            title={session.workDir}
                          >
                            {session.workDir}
                          </div>
                        </div>
                        <Badge tone={session.status === "running" || session.status === "ready" ? "online" : "neutral"}>
                          {session.status === "running" ? "运行中" : session.status === "ready" ? "就绪" : session.status}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Host macOS & Background Session Rows */}
        {mergedHostEnvs.map((env) => {
          const Icon = env.Icon;
          return (
            <div
              key={env.id}
              className="flex items-start justify-between gap-4 py-3.5"
              style={{ borderColor: "var(--edge-hairline)" }}
            >
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <div
                  className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px]"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                    color: env.available ? "var(--ink-primary)" : "var(--ink-tertiary)",
                  }}
                >
                  <Icon size={14.5} strokeWidth={1.65} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                      {env.label}
                    </span>
                    <Badge tone={env.available ? "online" : "neutral"}>
                      {env.available ? "已就绪" : "未就绪"}
                    </Badge>
                    {env.runtimeBadge ? (
                      <span
                        className="font-mono-code rounded-full px-2 py-0.5"
                        style={{
                          fontSize: 10.5,
                          background: "var(--bg-subtle)",
                          color: "var(--ink-tertiary)",
                        }}
                      >
                        {env.runtimeBadge}
                      </span>
                    ) : null}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginTop: 3 }}>
                    {env.detail}
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 1.5, lineHeight: 1.45 }}>
                    {env.hint}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </SettingsGroup>
    </div>
  );
}
