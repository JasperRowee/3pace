import React, { useCallback, useEffect, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  KeyRound,
  Mail,
  Plus,
  RefreshCw,
  Shield,
  ShieldOff,
} from "lucide-react";
import { getAuthHeaders } from "../api.ts";
import {
  OFFLINE_PROVIDER_PRESETS,
  OFFLINE_VAULT_CHANGED_EVENT,
  type OfflineVaultSummary,
  getOfflineVaultSummary,
  hydrateOfflineVaultFromNativeStorage,
  saveLocalApiKey,
  setOfflineBackupEnabled,
  syncCredentialVaultFromMac,
} from "../lib/offline-api.ts";

export interface OfflineBackupCardProps {
  apiBase?: string;
  className?: string;
}

function formatSyncTime(ts?: number | null): string {
  if (!ts) return "尚未同步";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${min}`;
}

function MiniSwitch({
  checked,
  disabled,
  ariaLabel,
  onToggle,
}: {
  checked: boolean;
  disabled?: boolean;
  ariaLabel: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onToggle}
      style={{
        width: 38,
        height: 22,
        borderRadius: 999,
        border: "none",
        padding: 2,
        cursor: disabled ? "default" : "pointer",
        background: checked ? "var(--m-accent, #007aff)" : "var(--m-border-strong, rgba(120,120,128,0.28))",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: checked ? "flex-end" : "flex-start",
        transition: "background 150ms ease",
        opacity: disabled ? 0.55 : 1,
        flexShrink: 0,
      }}
    >
      <span
        style={{
          width: 18,
          height: 18,
          borderRadius: 999,
          background: "#fff",
          boxShadow: "0 1px 3px rgba(0,0,0,0.22)",
          display: "block",
        }}
      />
    </button>
  );
}

export const OfflineBackupCard: React.FC<OfflineBackupCardProps> = ({ apiBase = "", className }) => {
  const [summary, setSummary] = useState<OfflineVaultSummary>(() => getOfflineVaultSummary());
  const [syncing, setSyncing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);

  const [selectedProvider, setSelectedProvider] = useState<string>("openai");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [baseUrlInput, setBaseUrlInput] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [savingKey, setSavingKey] = useState(false);

  const refreshSummary = useCallback(() => {
    setSummary(getOfflineVaultSummary());
  }, []);

  useEffect(() => {
    void hydrateOfflineVaultFromNativeStorage().then(refreshSummary);
    const onChanged = () => refreshSummary();
    window.addEventListener(OFFLINE_VAULT_CHANGED_EVENT, onChanged);
    return () => {
      window.removeEventListener(OFFLINE_VAULT_CHANGED_EVENT, onChanged);
    };
  }, [refreshSummary]);

  const handleToggleEnabled = useCallback(() => {
    const next = !summary.offlineBackupEnabled;
    setOfflineBackupEnabled(next);
    setStatusMessage(next ? "已开启离线凭证备份与直连" : "已暂停从 Mac 自动备份凭证");
    refreshSummary();
  }, [summary.offlineBackupEnabled, refreshSummary]);

  const handleSyncNow = useCallback(async () => {
    if (syncing) return;
    setSyncing(true);
    setStatusMessage(null);
    try {
      const targetBase = apiBase || summary.lastSyncedBaseUrl || "";
      const res = await syncCredentialVaultFromMac(targetBase, getAuthHeaders());
      if (res.ok) {
        setStatusMessage(
          res.skipped
            ? "离线备份已关闭，未写入本地凭证"
            : `同步完成：${res.apiKeyCount ?? 0} 个模型 Key · ${res.directAppCount ?? 0} 个直连应用`,
        );
      } else {
        setStatusMessage(`同步失败：${res.error ?? "Mac 暂不可达"}`);
      }
      refreshSummary();
    } finally {
      setSyncing(false);
    }
  }, [apiBase, summary.lastSyncedBaseUrl, syncing, refreshSummary]);

  const handleSaveApiKey = useCallback(async () => {
    if (savingKey || !apiKeyInput.trim()) return;
    setSavingKey(true);
    setStatusMessage(null);
    try {
      const res = await saveLocalApiKey(
        selectedProvider,
        apiKeyInput.trim(),
        selectedProvider === "custom" ? baseUrlInput.trim() : undefined,
        {
          apiBase: apiBase || summary.lastSyncedBaseUrl || undefined,
          headers: getAuthHeaders(),
        },
      );
      if (res.ok) {
        setApiKeyInput("");
        setBaseUrlInput("");
        setShowAddForm(false);
        setStatusMessage(
          res.syncedToMac
            ? `已保存 ${selectedProvider} Key 并同步到 Mac`
            : `已保存到本机离线凭证库（Mac 在线后可自动同步）`,
        );
      } else {
        setStatusMessage(res.error ?? "保存失败");
      }
      refreshSummary();
    } finally {
      setSavingKey(false);
    }
  }, [apiBase, apiKeyInput, baseUrlInput, savingKey, selectedProvider, summary.lastSyncedBaseUrl, refreshSummary]);

  return (
    <section
      className={className}
      style={{
        background: "var(--m-bg-elevated, #ffffff)",
        border: "1px solid var(--m-border, rgba(0, 0, 0, 0.08))",
        borderRadius: 14,
        padding: 14,
        display: "flex",
        flexDirection: "column",
        gap: 12,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
          <div
            style={{
              width: 34,
              height: 34,
              borderRadius: 10,
              background: summary.offlineBackupEnabled
                ? "rgba(0, 122, 255, 0.12)"
                : "rgba(120, 120, 128, 0.12)",
              color: summary.offlineBackupEnabled ? "var(--m-accent, #007aff)" : "var(--m-text-muted, #8e8e93)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            {summary.offlineBackupEnabled ? <Shield size={18} /> : <ShieldOff size={18} />}
          </div>
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                fontSize: 14,
                fontWeight: 600,
                color: "var(--m-text, #111111)",
                display: "flex",
                alignItems: "center",
                gap: 6,
              }}
            >
              <span>离线凭证备份与直连</span>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 500,
                  padding: "1px 6px",
                  borderRadius: 999,
                  background: summary.offlineBackupEnabled
                    ? "rgba(52, 199, 89, 0.14)"
                    : "rgba(142, 142, 147, 0.14)",
                  color: summary.offlineBackupEnabled ? "#248a3d" : "var(--m-text-muted, #8e8e93)",
                }}
              >
                {summary.offlineBackupEnabled ? "默认开启" : "已关闭"}
              </span>
            </div>
            <div style={{ fontSize: 12, color: "var(--m-text-muted, #6e6e73)", marginTop: 2 }}>
              Mac 离线时自动使用已备份的 API Key 直连模型
            </div>
          </div>
        </div>
        <MiniSwitch
          checked={summary.offlineBackupEnabled}
          ariaLabel="切换离线凭证备份与直连"
          onToggle={handleToggleEnabled}
        />
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
          gap: 8,
        }}
      >
        <div
          style={{
            padding: "8px 10px",
            borderRadius: 10,
            background: "var(--m-bg-subtle, rgba(0, 0, 0, 0.03))",
          }}
        >
          <div style={{ fontSize: 11, color: "var(--m-text-muted, #6e6e73)", display: "flex", alignItems: "center", gap: 4 }}>
            <KeyRound size={12} />
            <span>模型 Key</span>
          </div>
          <div style={{ fontSize: 16, fontWeight: 600, color: "var(--m-text, #111111)", marginTop: 2 }}>
            {summary.apiKeyCount}
          </div>
        </div>

        <div
          style={{
            padding: "8px 10px",
            borderRadius: 10,
            background: "var(--m-bg-subtle, rgba(0, 0, 0, 0.03))",
          }}
        >
          <div style={{ fontSize: 11, color: "var(--m-text-muted, #6e6e73)" }}>直连令牌</div>
          <div style={{ fontSize: 16, fontWeight: 600, color: "var(--m-text, #111111)", marginTop: 2 }}>
            {summary.directAppCount + (summary.composioConfigured ? 1 : 0)}
          </div>
        </div>

        <div
          style={{
            padding: "8px 10px",
            borderRadius: 10,
            background: "var(--m-bg-subtle, rgba(0, 0, 0, 0.03))",
          }}
        >
          <div style={{ fontSize: 11, color: "var(--m-text-muted, #6e6e73)", display: "flex", alignItems: "center", gap: 4 }}>
            <Mail size={12} />
            <span>原生邮箱</span>
          </div>
          <div style={{ fontSize: 16, fontWeight: 600, color: "var(--m-text, #111111)", marginTop: 2 }}>
            {summary.mailAccountCount}
          </div>
        </div>
      </div>

      {summary.apiKeyProviders.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {summary.apiKeyProviders.map((provider) => (
            <span
              key={provider}
              style={{
                fontSize: 11,
                padding: "3px 8px",
                borderRadius: 999,
                background: "rgba(0, 122, 255, 0.08)",
                color: "var(--m-accent, #007aff)",
                fontWeight: 500,
              }}
            >
              {provider}
            </span>
          ))}
        </div>
      )}

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          fontSize: 12,
          color: "var(--m-text-muted, #6e6e73)",
        }}
      >
        <span>上次同步：{formatSyncTime(summary.lastSyncedAt)}</span>
        <button
          type="button"
          disabled={syncing || !summary.offlineBackupEnabled}
          onClick={() => void handleSyncNow()}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            padding: "6px 10px",
            borderRadius: 8,
            border: "1px solid var(--m-border, rgba(0, 0, 0, 0.1))",
            background: "transparent",
            color: "var(--m-text, #111111)",
            fontSize: 12,
            fontWeight: 500,
            cursor: syncing || !summary.offlineBackupEnabled ? "default" : "pointer",
            opacity: syncing || !summary.offlineBackupEnabled ? 0.55 : 1,
          }}
        >
          <RefreshCw size={13} />
          <span>{syncing ? "同步中..." : "立即从 Mac 同步"}</span>
        </button>
      </div>

      <div>
        <button
          type="button"
          onClick={() => setShowAddForm((prev) => !prev)}
          style={{
            width: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "8px 10px",
            borderRadius: 10,
            border: "1px dashed var(--m-border, rgba(0, 0, 0, 0.14))",
            background: "transparent",
            color: "var(--m-text, #111111)",
            fontSize: 12,
            fontWeight: 500,
            cursor: "pointer",
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Plus size={14} />
            <span>添加 / 更新离线 API Key（同步回 Mac）</span>
          </span>
          {showAddForm ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>

        {showAddForm && (
          <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
            <select
              value={selectedProvider}
              onChange={(e) => setSelectedProvider(e.target.value)}
              style={{
                width: "100%",
                padding: "8px 10px",
                borderRadius: 8,
                border: "1px solid var(--m-border, rgba(0, 0, 0, 0.12))",
                background: "var(--m-bg, #ffffff)",
                color: "var(--m-text, #111111)",
                fontSize: 13,
              }}
            >
              {OFFLINE_PROVIDER_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </select>

            {selectedProvider === "custom" && (
              <input
                type="url"
                value={baseUrlInput}
                onChange={(e) => setBaseUrlInput(e.target.value)}
                placeholder="OpenAI 兼容 Base URL (例如 https://api.example.com/v1)"
                style={{
                  width: "100%",
                  padding: "8px 10px",
                  borderRadius: 8,
                  border: "1px solid var(--m-border, rgba(0, 0, 0, 0.12))",
                  background: "var(--m-bg, #ffffff)",
                  color: "var(--m-text, #111111)",
                  fontSize: 13,
                  boxSizing: "border-box",
                }}
              />
            )}

            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input
                type={showSecret ? "text" : "password"}
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder="输入 API Key (sk-...)"
                autoComplete="off"
                style={{
                  flex: 1,
                  padding: "8px 10px",
                  borderRadius: 8,
                  border: "1px solid var(--m-border, rgba(0, 0, 0, 0.12))",
                  background: "var(--m-bg, #ffffff)",
                  color: "var(--m-text, #111111)",
                  fontSize: 13,
                  boxSizing: "border-box",
                }}
              />
              <button
                type="button"
                aria-label={showSecret ? "隐藏密钥" : "显示密钥"}
                onClick={() => setShowSecret((prev) => !prev)}
                style={{
                  padding: 8,
                  borderRadius: 8,
                  border: "1px solid var(--m-border, rgba(0, 0, 0, 0.12))",
                  background: "transparent",
                  color: "var(--m-text-muted, #6e6e73)",
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {showSecret ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>

            <button
              type="button"
              disabled={savingKey || !apiKeyInput.trim()}
              onClick={() => void handleSaveApiKey()}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
                padding: "8px 12px",
                borderRadius: 8,
                border: "none",
                background: "var(--m-accent, #007aff)",
                color: "#ffffff",
                fontSize: 13,
                fontWeight: 600,
                cursor: savingKey || !apiKeyInput.trim() ? "default" : "pointer",
                opacity: savingKey || !apiKeyInput.trim() ? 0.55 : 1,
              }}
            >
              <Check size={14} />
              <span>{savingKey ? "保存中..." : "保存并同步"}</span>
            </button>
          </div>
        )}
      </div>

      {statusMessage && (
        <div
          style={{
            fontSize: 12,
            color: "var(--m-text-muted, #6e6e73)",
            background: "var(--m-bg-subtle, rgba(0, 0, 0, 0.03))",
            padding: "6px 10px",
            borderRadius: 8,
          }}
        >
          {statusMessage}
        </div>
      )}
    </section>
  );
};

export default OfflineBackupCard;
