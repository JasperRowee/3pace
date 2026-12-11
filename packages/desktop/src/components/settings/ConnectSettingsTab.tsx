import type { FriendRemoteControlPolicy } from "@3pace/shared";
import { Button, PersonAvatar, SegmentedControl, Switch } from "@3pace/ui";
import {
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Laptop,
  Link2,
  Monitor,
  Power,
  RefreshCw,
  Smartphone,
  Unlink,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type MobileConnectStatusClient,
  type P2pSyncStatusClient,
  type PairedMobileDeviceClient,
  type PairingInfoClient,
  type RemoteControlStatusClient,
  type TunnelStatusClient,
  type UserSettingsClient,
  desktopApi,
} from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { PublicMcpServerCard } from "./PublicMcpServerCard.tsx";
import { SettingsGroup, SettingsRow } from "./SettingsRow.tsx";

function formatLastSeen(ts: number): string {
  if (!ts) return "刚刚";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚活跃";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return `${Math.floor(diffSec / 86400)} 天前`;
}

function getTunnelStatusMeta(status: TunnelStatusClient): { label: string; dotColor: string; textColor: string } {
  switch (status) {
    case "connected":
      return { label: "已连接 Tailnet", dotColor: "var(--status-online)", textColor: "var(--ink-secondary)" };
    case "custom_domain":
      return { label: "自定义域名", dotColor: "var(--status-online)", textColor: "var(--ink-secondary)" };
    case "starting":
      return { label: "启动中", dotColor: "#d97706", textColor: "var(--ink-secondary)" };
    case "tailscale_stopped":
      return { label: "Tailscale 未启动", dotColor: "#d97706", textColor: "var(--ink-secondary)" };
    case "needs_login":
      return { label: "待授权登录", dotColor: "#d97706", textColor: "var(--ink-secondary)" };
    case "tailscale_missing":
      return { label: "未检测到 Tailscale", dotColor: "#dc2626", textColor: "var(--ink-secondary)" };
    case "error":
      return { label: "Tailscale 连接异常", dotColor: "#dc2626", textColor: "var(--ink-secondary)" };
    default:
      return { label: "未开启", dotColor: "var(--edge-strong)", textColor: "var(--ink-muted)" };
  }
}

export function ConnectSettingsTab({
  settings,
  pairing,
  p2pSync,
  irohNodeId,
  onOpenMobilePreview,
  onOpenRemoteControl,
  onRefreshPairing,
  onPatchSettings,
}: {
  settings: UserSettingsClient;
  pairing: PairingInfoClient | null;
  p2pSync: P2pSyncStatusClient | null;
  irohNodeId: string;
  onOpenMobilePreview: () => void;
  onOpenRemoteControl?: () => void;
  onRefreshPairing: () => void;
  onPatchSettings: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [mobileConnect, setMobileConnect] = useState<MobileConnectStatusClient | null>(null);
  const [customDomainDraft, setCustomDomainDraft] = useState("");
  const [savingRemote, setSavingRemote] = useState(false);
  const [rotatingToken, setRotatingToken] = useState(false);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);
  const [tokenRotatedNotice, setTokenRotatedNotice] = useState(false);
  const [qrMode, setQrMode] = useState<"pair" | "lan">("pair");

  const loadMobileConnect = useCallback(async (syncDraft = false) => {
    const res = await desktopApi.fetchMobileConnect();
    if (res) {
      setMobileConnect(res);
      if (syncDraft) {
        setCustomDomainDraft(res.customDomain);
      }
    }
  }, []);

  useEffect(() => {
    void loadMobileConnect(true);
  }, [loadMobileConnect]);

  // Poll while Tailscale is starting, stopped, or waiting for login so status updates automatically
  useEffect(() => {
    if (
      !mobileConnect?.tunnelEnabled ||
      (mobileConnect.tunnelStatus !== "starting" &&
        mobileConnect.tunnelStatus !== "tailscale_stopped" &&
        mobileConnect.tunnelStatus !== "needs_login")
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      void loadMobileConnect(false);
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [mobileConnect?.tunnelEnabled, mobileConnect?.tunnelStatus, loadMobileConnect]);

  const copyText = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const handleToggleTunnel = async (enabled: boolean) => {
    setSavingRemote(true);
    try {
      const updated = await desktopApi.updateMobileConnectConfig({
        tunnelEnabled: enabled,
        customDomain: customDomainDraft.trim(),
      });
      if (updated) {
        setMobileConnect(updated);
        if (enabled) setQrMode("pair");
      }
    } finally {
      setSavingRemote(false);
    }
  };

  const handleSaveCustomDomain = async () => {
    setSavingRemote(true);
    try {
      const updated = await desktopApi.updateMobileConnectConfig({
        customDomain: customDomainDraft.trim(),
      });
      if (updated) {
        setMobileConnect(updated);
        setCustomDomainDraft(updated.customDomain);
      }
    } finally {
      setSavingRemote(false);
    }
  };

  const handleRotateToken = async () => {
    setRotatingToken(true);
    try {
      const updated = await desktopApi.updateMobileConnectConfig({ rotateToken: true });
      if (updated) {
        setMobileConnect(updated);
        setTokenRotatedNotice(true);
        setTimeout(() => setTokenRotatedNotice(false), 2000);
      }
    } finally {
      setRotatingToken(false);
    }
  };

  const handleToggleRequireLanAuth = async (required: boolean) => {
    setSavingRemote(true);
    try {
      const updated = await desktopApi.updateMobileConnectConfig({ requireLanAuth: required });
      if (updated) {
        setMobileConnect(updated);
      }
    } finally {
      setSavingRemote(false);
    }
  };

  const handleRevokeDevice = async (deviceId: string) => {
    setRevokingDeviceId(deviceId);
    try {
      const res = await desktopApi.revokePairedMobileDevice(deviceId);
      if (res.status) {
        setMobileConnect(res.status);
      } else {
        await loadMobileConnect(false);
      }
      onRefreshPairing();
    } finally {
      setRevokingDeviceId((curr) => (curr === deviceId ? null : curr));
    }
  };

  const handleRefreshAll = () => {
    onRefreshPairing();
    void loadMobileConnect(false);
  };

  const pairedDevices = useMemo<PairedMobileDeviceClient[]>(() => {
    if (Array.isArray(mobileConnect?.pairedDevices)) {
      return mobileConnect.pairedDevices;
    }
    return pairing?.pairedDevices ?? [];
  }, [mobileConnect?.pairedDevices, pairing?.pairedDevices]);
  const syncSummary = p2pSync
    ? `已发 ${p2pSync.deliveredCount} · 已收 ${p2pSync.receivedCount} · 去重 ${p2pSync.deduplicatedCount}`
    : null;

  const isDevMode = Boolean(
    mobileConnect?.devCockpit ||
      mobileConnect?.pairUri?.startsWith("threepacedev://") ||
      (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("devCockpit") === "1"),
  );
  const fallbackOrigin =
    typeof window !== "undefined" && window.location.protocol === "http:"
      ? window.location.origin
      : isDevMode
        ? "http://127.0.0.1:19310"
        : "http://127.0.0.1:19300";

  const tunnelStatus: TunnelStatusClient = mobileConnect?.tunnelStatus ?? "disabled";
  const statusMeta = getTunnelStatusMeta(tunnelStatus);
  const effectiveQrSvg =
    qrMode === "pair" && mobileConnect?.pairQrSvg ? mobileConnect.pairQrSvg : pairing?.qrSvg;
  const lanLink = mobileConnect?.lanUrl || pairing?.mobileUrl || fallbackOrigin;
  const webMobileUrl =
    pairing?.mobileUrl || `${fallbackOrigin}/?view=mobile${isDevMode ? "&devCockpit=1" : ""}`;
  const remoteLink = mobileConnect?.tunnelUrl ?? null;
  const maskedToken = mobileConnect?.pairToken
    ? `${mobileConnect.pairToken.slice(0, 8)}····${mobileConnect.pairToken.slice(-6)}`
    : "加载中…";
  const tokenLifecycleHint = mobileConnect?.pairTokenRotatedAt
    ? `上次重置 ${formatLastSeen(mobileConnect.pairTokenRotatedAt)}`
    : mobileConnect?.pairTokenCreatedAt
      ? `签发于 ${formatLastSeen(mobileConnect.pairTokenCreatedAt)}`
      : null;

  return (
    <div className="flex flex-col gap-6">
      <SettingsGroup title="手机 App 扫码直连">
        <div className="flex flex-col gap-3 py-3.5">
          <div className="flex items-center justify-between gap-2">
            <div
              className="inline-flex rounded-[8px] p-0.5"
              style={{ background: "var(--surface-subtle, rgba(0,0,0,0.04))", border: "0.5px solid var(--edge-hairline)" }}
            >
              <button
                type="button"
                onClick={() => setQrMode("pair")}
                className="rounded-[6px] px-2.5 py-1 transition-colors"
                style={{
                  fontSize: 12,
                  fontWeight: qrMode === "pair" ? 550 : 450,
                  background: qrMode === "pair" ? "var(--surface-elevated, #ffffff)" : "transparent",
                  color: qrMode === "pair" ? "var(--ink-primary)" : "var(--ink-tertiary)",
                  boxShadow: qrMode === "pair" ? "0 1px 2px rgba(0,0,0,0.06)" : "none",
                }}
              >
                双链路 App 配对码
              </button>
              <button
                type="button"
                onClick={() => setQrMode("lan")}
                className="rounded-[6px] px-2.5 py-1 transition-colors"
                style={{
                  fontSize: 12,
                  fontWeight: qrMode === "lan" ? 550 : 450,
                  background: qrMode === "lan" ? "var(--surface-elevated, #ffffff)" : "transparent",
                  color: qrMode === "lan" ? "var(--ink-primary)" : "var(--ink-tertiary)",
                  boxShadow: qrMode === "lan" ? "0 1px 2px rgba(0,0,0,0.06)" : "none",
                }}
              >
                局域网网页直连
              </button>
            </div>
            {remoteLink ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5"
                style={{
                  fontSize: 11,
                  color: "var(--ink-secondary)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: "var(--status-online)" }} />
                局域网 + 外网双链路
              </span>
            ) : null}
          </div>

          <div className="flex items-start gap-5">
            <div
              className="flex h-[128px] w-[128px] shrink-0 items-center justify-center overflow-hidden rounded-[12px] p-1.5"
              style={{ background: "#ffffff", border: "0.5px solid var(--edge-strong)" }}
            >
              {effectiveQrSvg ? (
                <div
                  className="h-full w-full [&>svg]:h-full [&>svg]:w-full"
                  dangerouslySetInnerHTML={{ __html: effectiveQrSvg }}
                />
              ) : (
                <Smartphone size={24} style={{ color: "var(--ink-muted)" }} />
              )}
            </div>

            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <div style={{ fontSize: 13.5, fontWeight: 550 }}>
                {qrMode === "pair"
                  ? isDevMode
                    ? "用 3pace Dev 手机 App 扫码配对"
                    : "用 3pace 手机 App 扫码配对"
                  : isDevMode
                    ? "用手机浏览器扫码打开 Dev 移动版"
                    : "用手机浏览器扫码打开移动版"}
              </div>
              <div style={{ fontSize: 12, color: "var(--ink-tertiary)", lineHeight: 1.5 }}>
                {qrMode === "pair"
                  ? remoteLink
                    ? isDevMode
                      ? "配对码（threepacedev://）包含 :19310 局域网、Tailscale 远程地址与配对令牌，Wi-Fi 与 5G 自动切换。"
                      : "配对码包含局域网直连、外网隧道地址与配对令牌，Wi-Fi 与 5G 自动切换。"
                    : isDevMode
                      ? "配对码（threepacedev://）包含 :19310 局域网地址与配对令牌；开启下方 Tailscale 远程访问后自动升级为双链路。"
                      : "配对码包含局域网地址与配对令牌；开启下方外网远程访问后可自动升级为双链路。"
                  : "同一 Wi-Fi 下用手机相机或浏览器扫码，直接打开 3pace 网页移动版。"}
              </div>

              {qrMode === "pair" ? (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <span className="w-10 shrink-0" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                      局域网
                    </span>
                    <code
                      className="font-mono-code min-w-0 flex-1 truncate rounded-[8px] px-2.5 py-1"
                      style={{ border: "0.5px solid var(--edge-hairline)", fontSize: 11.5, color: "var(--ink-secondary)" }}
                    >
                      {lanLink}
                    </code>
                    <Button size="xs" variant="secondary" onClick={() => void copyText("lanLink", lanLink)}>
                      {copiedKey === "lanLink" ? <Check size={12} /> : <Copy size={12} />}
                    </Button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-10 shrink-0" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                      外网
                    </span>
                    <code
                      className="font-mono-code min-w-0 flex-1 truncate rounded-[8px] px-2.5 py-1"
                      style={{
                        border: "0.5px solid var(--edge-hairline)",
                        fontSize: 11.5,
                        color: remoteLink ? "var(--ink-secondary)" : "var(--ink-muted)",
                      }}
                    >
                      {remoteLink ?? "未开启外网远程访问"}
                    </code>
                    {remoteLink ? (
                      <Button size="xs" variant="secondary" onClick={() => void copyText("remoteLink", remoteLink)}>
                        {copiedKey === "remoteLink" ? <Check size={12} /> : <Copy size={12} />}
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-1.5">
                  <code
                    className="font-mono-code min-w-0 flex-1 truncate rounded-[8px] px-2.5 py-1"
                    style={{ border: "0.5px solid var(--edge-hairline)", fontSize: 11.5, color: "var(--ink-secondary)" }}
                  >
                    {webMobileUrl}
                  </code>
                  <Button size="xs" variant="secondary" onClick={() => void copyText("mobileUrl", webMobileUrl)}>
                    {copiedKey === "mobileUrl" ? <Check size={12} /> : <Copy size={12} />}
                  </Button>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {qrMode === "pair" && mobileConnect?.pairUri ? (
                  <Button size="xs" variant="secondary" onClick={() => void copyText("pairUri", mobileConnect.pairUri)}>
                    {copiedKey === "pairUri" ? <Check size={12} /> : <Link2 size={12} />}
                    {copiedKey === "pairUri" ? "已复制配对链接" : "复制配对链接"}
                  </Button>
                ) : null}
                {!isDevMode ? (
                  <Button size="xs" variant="ghost" onClick={onOpenMobilePreview}>
                    <ExternalLink size={12} /> 在桌面预览手机版
                  </Button>
                ) : null}
                <Button size="xs" variant="ghost" onClick={handleRefreshAll}>
                  <RefreshCw size={12} /> 刷新状态
                </Button>
              </div>
            </div>
          </div>
        </div>
      </SettingsGroup>

      <SettingsGroup
        title="内置 Tailscale 远程访问（免安装客户端）"
        hint={
          <span className="inline-flex items-center gap-1.5" style={{ color: statusMeta.textColor }}>
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: statusMeta.dotColor }} />
            {statusMeta.label}
          </span>
        }
      >
        <SettingsRow
          title="开启内置 Tailscale 远程访问"
          description="无需安装 Tailscale 客户端，直接通过内置加密私网（Tailnet）或自定义域名，在 5G / 非局域网环境下安全连回本机"
          control={
            <Switch
              checked={mobileConnect?.tunnelEnabled ?? false}
              disabled={savingRemote}
              onChange={(v) => void handleToggleTunnel(v)}
            />
          }
        />

        {isDevMode && mobileConnect?.tailscaleDevForwardReady === false && mobileConnect?.prodTailscaleIp ? (
          <div
            className="my-1.5 rounded-[10px] px-3 py-2.5"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
              正式版 Tailscale（{mobileConnect.prodTailscaleIp}）当前尚未开启 :19310 端口转发
            </div>
            <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)", marginTop: 2, lineHeight: 1.5 }}>
              同 Wi-Fi 下可直接扫码配对使用。如需出门 5G 远程重连，可开启上方 Dev 独立内置 Tailscale 并完成账号授权（或在更新正式版后自动复用同一节点）；手机端首次走 5G 需登录同一个 Tailscale 账号（或开启系统 Tailscale VPN）。
            </div>
          </div>
        ) : null}

        {mobileConnect?.tunnelEnabled ? (
          <div className="py-2.5">
            {remoteLink ? (
              <div className="flex items-center gap-2">
                <span
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5"
                  style={{
                    fontSize: 11.5,
                    color: "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <span className="h-1.5 w-1.5 rounded-full" style={{ background: "var(--status-online)" }} />
                  {tunnelStatus === "custom_domain"
                    ? "自定义域名"
                    : mobileConnect.tailscaleInheritedFromProd
                      ? "复用正式版 Tailnet"
                      : "已连接 Tailnet"}
                </span>
                <code
                  className="font-mono-code min-w-0 flex-1 truncate rounded-[8px] px-2.5 py-1"
                  style={{ border: "0.5px solid var(--edge-hairline)", fontSize: 11.5, color: "var(--ink-secondary)" }}
                >
                  {remoteLink}
                </code>
                <Button size="xs" variant="secondary" onClick={() => void copyText("tunnelUrl", remoteLink)}>
                  {copiedKey === "tunnelUrl" ? <Check size={12} /> : <Copy size={12} />}
                  {copiedKey === "tunnelUrl" ? "已复制" : "复制地址"}
                </Button>
              </div>
            ) : tunnelStatus === "tailscale_missing" ? (
              <div
                className="flex items-center justify-between gap-3 rounded-[10px] px-3 py-2.5"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="min-w-0 flex-1">
                  <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                    未检测到 Tailscale
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)", marginTop: 2 }}>
                    在终端运行下方命令安装并登录 Tailscale 后刷新状态，或直接填写下方自定义域名。
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <code
                    className="font-mono-code rounded-[6px] px-2 py-1"
                    style={{ border: "0.5px solid var(--edge-hairline)", fontSize: 11.5, color: "var(--ink-secondary)" }}
                  >
                    {mobileConnect.installHint || "brew install --cask tailscale"}
                  </code>
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() =>
                      void copyText("installHint", mobileConnect.installHint || "brew install --cask tailscale")
                    }
                  >
                    {copiedKey === "installHint" ? <Check size={12} /> : <Copy size={12} />}
                  </Button>
                </div>
              </div>
            ) : tunnelStatus === "needs_login" ? (
              <div
                className="flex items-center justify-between gap-3 rounded-[10px] px-3 py-2.5"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="min-w-0 flex-1">
                  <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                    待授权登录
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)", marginTop: 2 }}>
                    请先完成 Tailscale 账号授权登录以加入 Tailnet，完成后状态会自动刷新。
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {mobileConnect.tailscaleAuthUrl ? (
                    <a
                      href={mobileConnect.tailscaleAuthUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-[7px] px-2.5 py-1 transition-colors"
                      style={{
                        fontSize: 12,
                        fontWeight: 500,
                        color: "var(--ink-primary)",
                        border: "0.5px solid var(--edge-strong)",
                        textDecoration: "none",
                      }}
                    >
                      <ExternalLink size={12} /> 前往 Tailscale 授权登录
                    </a>
                  ) : null}
                  <Button size="xs" variant="ghost" onClick={() => void loadMobileConnect(false)}>
                    <RefreshCw size={12} /> 刷新
                  </Button>
                </div>
              </div>
            ) : tunnelStatus === "tailscale_stopped" ? (
              <div
                className="flex items-center justify-between gap-3 rounded-[10px] px-3 py-2.5"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="min-w-0 flex-1">
                  <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                    Tailscale 未启动
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)", marginTop: 2 }}>
                    {mobileConnect.lastError || "请先在系统菜单栏打开并连接 Tailscale"}
                  </div>
                </div>
                <Button size="xs" variant="secondary" onClick={() => void loadMobileConnect(false)}>
                  <RefreshCw size={12} /> 刷新状态
                </Button>
              </div>
            ) : tunnelStatus === "starting" ? (
              <div className="flex items-center justify-between py-1">
                <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                  内置 Tailscale 启动中，正在连接并获取 Tailnet 地址…
                </span>
                <Button size="xs" variant="ghost" onClick={() => void loadMobileConnect(false)}>
                  <RefreshCw size={12} /> 刷新
                </Button>
              </div>
            ) : tunnelStatus === "error" ? (
              <div className="flex items-center justify-between py-1">
                <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                  {mobileConnect.lastError || "Tailscale 连接失败，请重试或配置自定义域名"}
                </span>
                <Button size="xs" variant="secondary" onClick={() => void handleToggleTunnel(true)} disabled={savingRemote}>
                  重试
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-col gap-2 py-2.5">
          <div className="flex items-center justify-between">
            <span style={{ fontSize: 13.5, fontWeight: 500 }}>自定义域名（可选）</span>
            <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>留空则自动使用内置 Tailscale 地址</span>
          </div>
          <div className="flex items-center gap-2">
            <input
              value={customDomainDraft}
              onChange={(e) => setCustomDomainDraft(e.target.value)}
              placeholder="https://3pace.yourdomain.com"
              className="tp-input min-w-0 flex-1"
            />
            <Button
              size="xs"
              variant="secondary"
              disabled={savingRemote || customDomainDraft.trim() === (mobileConnect?.customDomain ?? "")}
              onClick={() => void handleSaveCustomDomain()}
            >
              保存
            </Button>
          </div>
        </div>

        <SettingsRow
          title="局域网访问也要求配对令牌"
          description="开启后同 Wi-Fi 请求也必须携带有效配对凭据，确保撤销或重置令牌后立即生效"
          control={
            <Switch
              checked={mobileConnect?.requireLanAuth ?? false}
              disabled={savingRemote}
              onChange={(v) => void handleToggleRequireLanAuth(v)}
            />
          }
        />

        <SettingsRow
          title="配对令牌（扫码与外网鉴权）"
          description={`当前令牌 ${maskedToken}${tokenLifecycleHint ? ` · ${tokenLifecycleHint}` : ""} · 重置后旧二维码立即失效`}
          control={
            <Button size="xs" variant="secondary" disabled={rotatingToken} onClick={() => void handleRotateToken()}>
              <KeyRound size={12} />
              {tokenRotatedNotice ? "已重置" : "重置配对令牌"}
            </Button>
          }
        />
      </SettingsGroup>

      {onOpenRemoteControl ? (
        <SettingsGroup title="远程控制">
          <SettingsRow
            title="手机与好友远程控制本机"
            description="集中管理手机远程控制开关、防休眠状态，以及每位好友的桌面操控审批策略"
            control={
              <Button size="xs" variant="secondary" onClick={onOpenRemoteControl}>
                <span>前往设置</span>
                <ArrowRight size={12} />
              </Button>
            }
          />
        </SettingsGroup>
      ) : null}

      <SettingsGroup title="手机推送通知">
        <SettingsRow
          title="桌面活跃时仍推送手机"
          description="开启后即使你正在使用桌面端，新消息与审批也会同步推送到已配对手机"
          control={
            <Switch
              checked={Boolean((settings.appearance as Record<string, unknown>).pushWhenDesktopActive)}
              onChange={(v) => void onPatchSettings({ appearance: { pushWhenDesktopActive: v } })}
            />
          }
        />
        <SettingsRow
          title="遵守勿扰时段"
          description="夜间勿扰期间静默普通消息推送（@提及与紧急审批仍优先送达）"
          control={
            <Switch
              checked={(settings.appearance as Record<string, unknown>).respectQuietHours !== false}
              onChange={(v) => void onPatchSettings({ appearance: { respectQuietHours: v } })}
            />
          }
        />
      </SettingsGroup>

      <SettingsGroup title="已连接设备" hint={pairedDevices.length > 0 ? `${pairedDevices.length} 台` : undefined}>
        {pairedDevices.length === 0 ? (
          <div className="py-3" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
            手机扫码配对后自动显示，支持单设备独立撤销
          </div>
        ) : (
          pairedDevices.map((dev) => (
            <div key={dev.id} className="flex items-center justify-between gap-3 py-2.5" style={{ borderColor: "var(--edge-hairline)" }}>
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ background: dev.online ? "var(--status-online)" : "var(--edge-strong)" }}
                />
                {dev.platform === "mac" ? (
                  <Laptop size={14} style={{ color: "var(--ink-secondary)" }} />
                ) : (
                  <Smartphone size={14} style={{ color: "var(--ink-secondary)" }} />
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate" style={{ fontSize: 13.5, fontWeight: 500 }}>
                      {dev.name}
                    </span>
                    <span style={{ fontSize: 11, color: "var(--ink-muted)", textTransform: "uppercase" }}>
                      {dev.platform}
                    </span>
                    {dev.channel ? (
                      <span
                        className="rounded-full px-1.5 py-0.5"
                        style={{
                          fontSize: 10.5,
                          color: "var(--ink-tertiary)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        {dev.channel === "tailscale" ? "Tailscale" : dev.channel === "remote" ? "外网" : "局域网"}
                      </span>
                    ) : null}
                  </div>
                  {dev.tokenPreview ? (
                    <div className="font-mono-code" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                      独立凭据 {dev.tokenPreview}
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2.5">
                <span style={{ fontSize: 12, color: dev.online ? "var(--ink-secondary)" : "var(--ink-muted)" }}>
                  {dev.online ? "在线" : formatLastSeen(dev.lastSeenAt)}
                </span>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={revokingDeviceId === dev.id}
                  onClick={() => void handleRevokeDevice(dev.id)}
                >
                  <Unlink size={11.5} />
                  {revokingDeviceId === dev.id ? "撤销中…" : "撤销"}
                </Button>
              </div>
            </div>
          ))
        )}
      </SettingsGroup>

      <SettingsGroup title="点对点网络" hint={p2pSync?.online ? "Iroh 在线" : undefined}>
        <SettingsRow
          title="Iroh P2P 节点名片"
          description={
            syncSummary
              ? `${irohNodeId.slice(0, 32)}… · ${syncSummary}`
              : `${irohNodeId.slice(0, 38)}…`
          }
          control={
            <Button size="xs" variant="secondary" onClick={() => void copyText("iroh", irohNodeId)}>
              {copiedKey === "iroh" ? <Check size={12} /> : <Copy size={12} />}
              {copiedKey === "iroh" ? "已复制" : "复制"}
            </Button>
          }
        />
        <SettingsRow
          title="直连不上时走加密中转"
          description="手机在外面用流量时也能连回这台电脑"
          control={
            <Switch
              checked={settings.p2p.relayFallback}
              onChange={(v) => void onPatchSettings({ p2p: { relayFallback: v } })}
            />
          }
        />
        <SettingsRow
          title="允许局域网访问"
          description="开放同一 Wi-Fi 下的手机或平板直接访问本机服务"
          control={
            <Switch
              checked={settings.p2p.remoteAccess}
              onChange={(v) => void onPatchSettings({ p2p: { remoteAccess: v } })}
            />
          }
        />
      </SettingsGroup>

      <PublicMcpServerCard />

    </div>
  );
}

const FRIEND_RC_POLICY_OPTIONS: Array<{ value: FriendRemoteControlPolicy; label: string }> = [
  { value: "ask", label: "每次审批" },
  { value: "direct", label: "始终允许" },
  { value: "off", label: "禁止" },
];

export function RemoteControlSettingsTab() {
  const { snapshot, refreshSnapshot } = useAppState();
  const [mobileConnect, setMobileConnect] = useState<MobileConnectStatusClient | null>(null);
  const [remoteControlStatus, setRemoteControlStatus] = useState<RemoteControlStatusClient | null>(null);
  const [savingMobileRc, setSavingMobileRc] = useState(false);
  const [savingFriendId, setSavingFriendId] = useState<string | null>(null);
  const [optimisticPolicies, setOptimisticPolicies] = useState<Record<string, FriendRemoteControlPolicy>>({});

  const loadRemoteControlStatus = useCallback(async () => {
    const res = await desktopApi.fetchRemoteControlStatus();
    if (res) setRemoteControlStatus(res);
  }, []);

  const loadMobileConnect = useCallback(async () => {
    const res = await desktopApi.fetchMobileConnect();
    if (res) {
      setMobileConnect(res);
      if (!res.remoteControlEnabled) {
        setRemoteControlStatus(null);
      }
    }
  }, []);

  useEffect(() => {
    void loadMobileConnect();
  }, [loadMobileConnect]);

  useEffect(() => {
    if (!mobileConnect?.remoteControlEnabled) {
      setRemoteControlStatus(null);
      return;
    }
    void loadRemoteControlStatus();
    const timer = window.setInterval(() => {
      void loadRemoteControlStatus();
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [mobileConnect?.remoteControlEnabled, loadRemoteControlStatus]);

  const handleToggleMobileRemoteControl = async (enabled: boolean) => {
    setSavingMobileRc(true);
    try {
      const updated = await desktopApi.updateMobileConnectConfig({
        remoteControlEnabled: enabled,
      });
      if (updated) {
        setMobileConnect(updated);
        if (updated.remoteControlEnabled) {
          void loadRemoteControlStatus();
        } else {
          setRemoteControlStatus(null);
        }
      }
    } finally {
      setSavingMobileRc(false);
    }
  };

  const realFriends = useMemo(
    () =>
      snapshot.friends.filter(
        (friend) => friend.status !== "pending_in" && friend.status !== "pending_out",
      ),
    [snapshot.friends],
  );

  const handleChangeFriendPolicy = async (friendId: string, nextPolicy: FriendRemoteControlPolicy) => {
    setOptimisticPolicies((prev) => ({ ...prev, [friendId]: nextPolicy }));
    setSavingFriendId(friendId);
    try {
      const res = await desktopApi.setFriendRemoteControlPolicy(friendId, nextPolicy);
      if (res.ok) {
        await refreshSnapshot();
      } else {
        setOptimisticPolicies((prev) => {
          const copy = { ...prev };
          delete copy[friendId];
          return copy;
        });
      }
    } finally {
      setSavingFriendId((curr) => (curr === friendId ? null : curr));
    }
  };

  const mobileEnabled = Boolean(mobileConnect?.remoteControlEnabled);

  return (
    <div className="flex flex-col gap-5">
      {/* Card 1: 手机远程控制本机 */}
      <section
        className="flex flex-col gap-3 rounded-[14px] p-4"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Monitor size={14.5} strokeWidth={1.7} style={{ color: "var(--ink-secondary)" }} />
            <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
              手机远程控制本机
            </span>
          </div>
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5"
            style={{
              fontSize: 11,
              fontWeight: 400,
              background: "var(--bg-panel)",
              border: "0.5px solid var(--edge-hairline)",
              color: mobileEnabled ? "var(--ink-primary)" : "var(--ink-muted)",
            }}
          >
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{
                background: mobileEnabled ? "var(--status-online)" : "var(--edge-strong)",
              }}
            />
            {mobileEnabled ? "已开启" : "已关闭"}
          </span>
        </div>

        <div
          className="flex items-center justify-between gap-4 pt-3"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="min-w-0 flex-1">
            <div style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
              允许我的手机远程控制本机
            </div>
            <div className="mt-0.5" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)", lineHeight: 1.45 }}>
              开启后，已配对的手机可查看电脑屏幕、发送点击/按键及快捷控制（需本机授予屏幕录制与辅助功能权限）
            </div>
          </div>
          <Switch
            checked={mobileEnabled}
            disabled={savingMobileRc}
            onChange={(v) => void handleToggleMobileRemoteControl(v)}
          />
        </div>

        {mobileEnabled ? (
          <div className="flex flex-col gap-2.5">
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] px-3 py-2.5"
              style={{
                background: "var(--bg-panel)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex flex-wrap items-center gap-3.5">
                <span
                  className="inline-flex items-center gap-1.5"
                  style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-secondary)" }}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{
                      background: remoteControlStatus?.caffeinateActive
                        ? "var(--status-online)"
                        : "var(--edge-strong)",
                    }}
                  />
                  防休眠：{remoteControlStatus?.caffeinateActive ? "已开启" : "未开启"}
                </span>
                <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                  最近遥控记录：{remoteControlStatus?.recentActions.length ?? 0} 条
                </span>
              </div>
              <Button
                size="xs"
                variant="secondary"
                disabled={savingMobileRc}
                onClick={() => void handleToggleMobileRemoteControl(false)}
              >
                <Power size={12} /> 一键关闭
              </Button>
            </div>

            {remoteControlStatus && remoteControlStatus.recentActions.length > 0 ? (
              <div
                className="flex flex-col divide-y rounded-[10px] px-3 py-1"
                style={{
                  background: "var(--bg-panel)",
                  border: "0.5px solid var(--edge-hairline)",
                  borderColor: "var(--edge-hairline)",
                }}
              >
                {remoteControlStatus.recentActions.slice(0, 5).map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 py-1.5"
                    style={{ borderColor: "var(--edge-hairline)" }}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ background: item.ok ? "var(--status-online)" : "#dc2626" }}
                      />
                      <span className="truncate" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-secondary)" }}>
                        {item.detail || item.action}
                      </span>
                    </div>
                    <span className="tp-tabular shrink-0" style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}>
                      {formatLastSeen(item.at)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                暂无最近遥控记录
              </div>
            )}
          </div>
        ) : null}
      </section>

      {/* Card 2: 好友远程控制本机 */}
      <section
        className="flex flex-col gap-3 rounded-[14px] p-4"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users size={14.5} strokeWidth={1.7} style={{ color: "var(--ink-secondary)" }} />
            <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
              好友远程控制本机
            </span>
          </div>
          <span className="tp-tabular" style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
            {realFriends.length} 位好友
          </span>
        </div>

        <p
          className="m-0"
          style={{
            fontSize: 12,
            fontWeight: 400,
            lineHeight: 1.5,
            color: "var(--ink-tertiary)",
          }}
        >
          好友发起控制请求时会立即弹出桌面审批卡并推送到收件箱「提醒」，你同意后才开始共享与操控，随时可一键断开
        </p>

        <div style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
          {realFriends.length === 0 ? (
            <div className="pt-3" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
              暂无已添加的好友，在通讯录添加好友后即可在此单独配置远程控制权限。
            </div>
          ) : (
            <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
              {realFriends.map((friend) => {
                const policy: FriendRemoteControlPolicy =
                  optimisticPolicies[friend.id] ?? friend.remoteControlPolicy ?? "ask";
                const isSaving = savingFriendId === friend.id;
                const isOnline = friend.status === "online";

                return (
                  <div
                    key={friend.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-3 last:pb-0"
                    style={{ borderColor: "var(--edge-hairline)", opacity: isSaving ? 0.72 : 1 }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <PersonAvatar name={friend.name} avatarUrl={friend.avatarUrl} size={30} />
                      <div className="min-w-0">
                        <div className="truncate" style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                          {friend.name}
                        </div>
                        <div className="flex items-center gap-1.5" style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ background: isOnline ? "var(--status-online)" : "var(--edge-strong)" }}
                          />
                          <span>{isOnline ? "在线" : "离线"}</span>
                        </div>
                      </div>
                    </div>

                    <SegmentedControl
                      value={policy}
                      onChange={(next) => void handleChangeFriendPolicy(friend.id, next)}
                      options={FRIEND_RC_POLICY_OPTIONS}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
