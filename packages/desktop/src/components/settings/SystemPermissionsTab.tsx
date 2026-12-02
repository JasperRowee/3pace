import type { MacPermissionId, MacPermissionItem, RuntimeEnvironmentStatus } from "@3pace/shared";
import { Badge, Button } from "@3pace/ui";
import {
  Bell,
  Box,
  Check,
  ExternalLink,
  FolderOpen,
  HardDrive,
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

interface NativeMacPermissionsPayload {
  platform?: string;
  accessibility?: "granted" | "not_granted" | "prompt";
  microphone?: "granted" | "not_granted" | "prompt";
  screen_recording?: "granted" | "not_granted" | "prompt";
}

interface NativePermBridge {
  getMacPermissions?: () => Promise<NativeMacPermissionsPayload | null>;
  promptMacPermission?: (permissionId: MacPermissionId) => Promise<{ ok: boolean; granted?: boolean }>;
}

function getNativePermBridge(): NativePermBridge | null {
  if (typeof window === "undefined") return null;
  const w = window as Window & {
    threePaceDesktop?: NativePermBridge;
    threePace?: NativePermBridge;
  };
  return w.threePaceDesktop ?? w.threePace ?? null;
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

const FALLBACK_ENVIRONMENTS: ReadonlyArray<{
  id: RuntimeEnvironmentStatus["id"];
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
    id: "linux_sandbox",
    label: "Linux 隔离沙盒",
    defaultAvailable: false,
    fallbackDetail: "自动检测本机 Docker / OrbStack / Lima 容器运行时",
    hint: "可在成员屏幕顶部一键切换，让 Bot 在隔离容器内跑构建、依赖安装与高风险命令",
    Icon: Box,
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

function readBrowserNotificationStatus(): "granted" | "not_granted" | "prompt" | null {
  if (typeof window === "undefined" || !("Notification" in window)) return null;
  if (Notification.permission === "granted") return "granted";
  if (Notification.permission === "default") return "prompt";
  return "not_granted";
}

export function SystemPermissionsTab() {
  const [serverPerms, setServerPerms] = useState<MacPermissionItem[]>([]);
  const [nativePerms, setNativePerms] = useState<NativeMacPermissionsPayload | null>(null);
  const [browserNotif, setBrowserNotif] = useState<"granted" | "not_granted" | "prompt" | null>(() =>
    readBrowserNotificationStatus(),
  );
  const [browserMicGranted, setBrowserMicGranted] = useState(false);
  const [environments, setEnvironments] = useState<RuntimeEnvironmentStatus[]>([]);
  const [loading, setLoading] = useState(false);
  const [requestingId, setRequestingId] = useState<MacPermissionId | "all" | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const refreshAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const bridge = getNativePermBridge();
      const [apiRes, nativeRes] = await Promise.all([
        desktopApi.fetchSystemPermissions(),
        bridge?.getMacPermissions ? bridge.getMacPermissions().catch(() => null) : Promise.resolve(null),
      ]);
      if (apiRes.permissions.length > 0) {
        setServerPerms(apiRes.permissions);
      }
      if (apiRes.environments.length > 0) {
        setEnvironments(apiRes.environments);
      }
      if (nativeRes) {
        setNativePerms(nativeRes);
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
    const byId = new Map<MacPermissionId, MacPermissionItem>(serverPerms.map((p) => [p.id, p]));
    return CANONICAL_PERMISSIONS.map((meta) => {
      const srv = byId.get(meta.id);
      let status: MacPermissionItem["status"] = srv?.status ?? "not_granted";

      if (meta.id === "accessibility" && nativePerms?.accessibility) {
        if (nativePerms.accessibility === "granted" || srv?.status === "granted") {
          status = "granted";
        } else {
          status = nativePerms.accessibility;
        }
      } else if (meta.id === "screen_recording" && nativePerms?.screen_recording) {
        if (nativePerms.screen_recording === "granted" || srv?.status === "granted") {
          status = "granted";
        } else {
          status = nativePerms.screen_recording;
        }
      } else if (meta.id === "microphone") {
        if (browserMicGranted || nativePerms?.microphone === "granted" || srv?.status === "granted") {
          status = "granted";
        } else if (nativePerms?.microphone) {
          status = nativePerms.microphone;
        }
      } else if (meta.id === "notifications") {
        if (browserNotif === "granted" || srv?.status === "granted") {
          status = "granted";
        } else if (browserNotif) {
          status = browserNotif;
        }
      }

      return {
        id: meta.id,
        label: meta.label,
        description: meta.description,
        status,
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
        setServerPerms(srvRes.permissions);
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
      // Trigger direct in-app browser/OS prompts first (Notifications + Microphone + Accessibility)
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

  const mergedEnvironments = useMemo(() => {
    const byId = new Map(environments.map((e) => [e.id, e]));
    return FALLBACK_ENVIRONMENTS.map((meta) => {
      const live = byId.get(meta.id);
      const available = live ? live.available : meta.defaultAvailable;
      const runtimeBadge =
        live?.runtimeName ||
        (meta.id === "local_mac"
          ? "macOS Native"
          : meta.id === "background_mac"
            ? "独立工作目录"
            : available
              ? "Container Ready"
              : "未启动容器");
      return {
        ...meta,
        available,
        detail: live?.detail || meta.fallbackDetail,
        runtimeBadge,
      };
    });
  }, [environments]);

  const allGranted = grantedCount === mergedPermissions.length;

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
              <span style={{ fontSize: 14, fontWeight: 600, color: "var(--ink-primary)" }}>
                macOS 系统权限体检
              </span>
              <span
                className="tp-tabular inline-flex items-center gap-1 rounded-full px-2.5 py-0.5"
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  background: allGranted
                    ? "color-mix(in srgb, var(--status-online) 12%, transparent)"
                    : "var(--bg-elevated)",
                  color: allGranted ? "var(--status-online)" : "var(--ink-secondary)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                {allGranted ? <Check size={11} strokeWidth={2.4} /> : null}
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
              className="flex items-center justify-between gap-4 py-3"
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
                    <span style={{ fontSize: 13.5, fontWeight: 560, color: "var(--ink-primary)" }}>
                      {item.label}
                    </span>
                    <span
                      className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5"
                      style={{
                        fontSize: 10.5,
                        fontWeight: 560,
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
                </div>
              </div>

              <div className="shrink-0">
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

      {/* Section 2: Execution Environments & Background Sandboxes */}
      <SettingsGroup
        title="运行环境与后台沙盒"
        hint="可在成员设置或聊天顶部屏幕栏随时切换 Bot 执行环境"
      >
        {mergedEnvironments.map((env) => {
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
                    <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--ink-primary)" }}>
                      {env.label}
                    </span>
                    <Badge tone={env.available ? "online" : "neutral"}>
                      {env.available ? "已就绪" : "待安装运行时"}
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
