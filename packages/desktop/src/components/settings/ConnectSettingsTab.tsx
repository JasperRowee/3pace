import { Button, Switch } from "@3pace/ui";
import { Check, ChevronDown, ChevronRight, Copy, ExternalLink, Laptop, RefreshCw, Smartphone } from "lucide-react";
import { useState } from "react";
import type { P2pSyncStatusClient, PairingInfoClient, UserSettingsClient } from "../../lib/api.ts";
import { SettingsGroup, SettingsRow } from "./SettingsRow.tsx";

function formatLastSeen(ts: number): string {
  if (!ts) return "刚刚";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚活跃";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return `${Math.floor(diffSec / 86400)} 天前`;
}

export function ConnectSettingsTab({
  settings,
  pairing,
  p2pSync,
  irohNodeId,
  telegramConfigured,
  telegramBotToken,
  telegramChatId,
  savingTelegram,
  onTelegramTokenChange,
  onTelegramChatIdChange,
  onSaveTelegram,
  onOpenMobilePreview,
  onRefreshPairing,
  onPatchSettings,
}: {
  settings: UserSettingsClient;
  pairing: PairingInfoClient | null;
  p2pSync: P2pSyncStatusClient | null;
  irohNodeId: string;
  telegramConfigured: boolean;
  telegramBotToken: string;
  telegramChatId: string;
  savingTelegram: boolean;
  onTelegramTokenChange: (v: string) => void;
  onTelegramChatIdChange: (v: string) => void;
  onSaveTelegram: () => void;
  onOpenMobilePreview: () => void;
  onRefreshPairing: () => void;
  onPatchSettings: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showTelegram, setShowTelegram] = useState(false);

  const copyText = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const pairedDevices = pairing?.pairedDevices ?? [];
  const syncSummary = p2pSync
    ? `已发 ${p2pSync.deliveredCount} · 已收 ${p2pSync.receivedCount} · 去重 ${p2pSync.deduplicatedCount}`
    : null;

  return (
    <div className="flex flex-col gap-6">
      <SettingsGroup title="手机 App 扫码直连">
        <div className="flex items-center gap-5 py-3.5">
          <div
            className="flex h-[124px] w-[124px] shrink-0 items-center justify-center overflow-hidden rounded-[12px] p-1.5"
            style={{ background: "#ffffff", border: "0.5px solid var(--edge-strong)" }}
          >
            {pairing?.qrSvg ? (
              <div className="h-full w-full [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: pairing.qrSvg }} />
            ) : (
              <Smartphone size={24} style={{ color: "var(--ink-muted)" }} />
            )}
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div style={{ fontSize: 13.5, fontWeight: 550 }}>扫码连回这台电脑</div>
            <div style={{ fontSize: 12, color: "var(--ink-tertiary)", lineHeight: 1.5 }}>
              同一 Wi-Fi 下用手机扫码，直接打开 3pace 移动版并与本机实时同步。
            </div>
            <div className="flex items-center gap-1.5">
              <code
                className="font-mono-code min-w-0 flex-1 truncate rounded-[8px] px-2.5 py-1"
                style={{ border: "0.5px solid var(--edge-hairline)", fontSize: 11.5, color: "var(--ink-secondary)" }}
              >
                {pairing?.mobileUrl || "http://127.0.0.1:19300/?view=mobile"}
              </code>
              <Button
                size="xs"
                variant="secondary"
                onClick={() => void copyText("mobileUrl", pairing?.mobileUrl || "http://127.0.0.1:19300/?view=mobile")}
              >
                {copiedKey === "mobileUrl" ? <Check size={12} /> : <Copy size={12} />}
              </Button>
            </div>
            <div className="flex items-center gap-2 pt-0.5">
              <Button size="xs" variant="ghost" onClick={onOpenMobilePreview}>
                <ExternalLink size={12} /> 在桌面预览手机版
              </Button>
              <Button size="xs" variant="ghost" onClick={onRefreshPairing}>
                <RefreshCw size={12} /> 刷新状态
              </Button>
            </div>
          </div>
        </div>
      </SettingsGroup>

      <SettingsGroup title="已连接设备" hint={pairedDevices.length > 0 ? `${pairedDevices.length} 台` : undefined}>
        {pairedDevices.length === 0 ? (
          <div className="py-3" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
            扫码后自动显示
          </div>
        ) : (
          pairedDevices.map((dev) => (
            <div key={dev.id} className="flex items-center justify-between py-2.5" style={{ borderColor: "var(--edge-hairline)" }}>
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
                <span className="truncate" style={{ fontSize: 13.5, fontWeight: 500 }}>
                  {dev.name}
                </span>
                <span style={{ fontSize: 11.5, color: "var(--ink-muted)", textTransform: "uppercase" }}>{dev.platform}</span>
              </div>
              <span style={{ fontSize: 12, color: dev.online ? "var(--ink-secondary)" : "var(--ink-muted)" }}>
                {dev.online ? "在线" : formatLastSeen(dev.lastSeenAt)}
              </span>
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

      <SettingsGroup title="外部通知通道">
        <div className="py-2.5">
          <button
            type="button"
            onClick={() => setShowTelegram((v) => !v)}
            className="flex w-full items-center justify-between"
          >
            <span className="flex items-center gap-1.5" style={{ fontSize: 13.5, fontWeight: 500 }}>
              {showTelegram ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              Telegram 推送
            </span>
            <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>{telegramConfigured ? "已配置" : "未配置"}</span>
          </button>
          {showTelegram ? (
            <div className="mt-3 flex flex-col gap-2.5">
              <div className="grid grid-cols-2 gap-2.5">
                <input
                  type="password"
                  value={telegramBotToken}
                  onChange={(e) => onTelegramTokenChange(e.target.value)}
                  placeholder="Bot Token"
                  className="tp-input"
                />
                <input
                  value={telegramChatId}
                  onChange={(e) => onTelegramChatIdChange(e.target.value)}
                  placeholder="Chat ID"
                  className="tp-input"
                />
              </div>
              <div className="flex justify-end">
                <Button size="xs" variant="primary" onClick={onSaveTelegram} disabled={savingTelegram}>
                  保存
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </SettingsGroup>
    </div>
  );
}
