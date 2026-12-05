import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { AppBootstrapSnapshot, CloudSyncConfig } from "@3pace/shared";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudOff,
  Eye,
  EyeOff,
  Lock,
  RefreshCw,
  Server,
  Users,
} from "lucide-react";
import type {
  MobileApiClient,
  MobileCloudSyncConfig,
  MobileCloudSyncTestResult,
} from "../api.ts";

const DEFAULT_MOBILE_CLOUD_SYNC: MobileCloudSyncConfig = {
  enabled: false,
  cloudUrl: "",
  syncMyAll: true,
  syncAttachments: true,
  maxAttachmentMb: 20,
  e2eeEnabled: true,
  shares: [],
  lastSyncedAt: null,
  lastError: null,
  hasAdminSecret: false,
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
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

function extractHost(rawUrl?: string): string {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) return "";
  try {
    return new URL(trimmed).host;
  } catch {
    return trimmed.replace(/^https?:\/\//i, "").split("/")[0] ?? trimmed;
  }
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
        border: "0.5px solid var(--edge-hairline)",
        background: checked ? "var(--m-capsule-bg)" : "var(--m-subtle)",
        padding: 2,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: checked ? "flex-end" : "flex-start",
        cursor: disabled ? "default" : "pointer",
        opacity: disabled ? 0.5 : 1,
        transition: "background-color 160ms ease",
        flexShrink: 0,
      }}
    >
      <span
        style={{
          width: 16,
          height: 16,
          borderRadius: 999,
          background: checked ? "var(--m-capsule-ink)" : "var(--bg-elevated)",
          boxShadow: "0 1px 2px rgba(0, 0, 0, 0.16)",
        }}
      />
    </button>
  );
}

export interface MobileCloudSyncCardProps {
  snapshot: AppBootstrapSnapshot;
  api?: MobileApiClient;
  onRefresh?: () => Promise<void>;
}

export function MobileCloudSyncCard({ snapshot, api, onRefresh }: MobileCloudSyncCardProps) {
  const [config, setConfig] = useState<MobileCloudSyncConfig>(() => ({
    ...DEFAULT_MOBILE_CLOUD_SYNC,
    ...(snapshot.cloudSync ?? {}),
    shares: snapshot.cloudSync?.shares ?? [],
  }));
  const [setupExpanded, setSetupExpanded] = useState(false);
  const [urlDraft, setUrlDraft] = useState(snapshot.cloudSync?.cloudUrl ?? "");
  const [secretDraft, setSecretDraft] = useState("");
  const [showSecret, setShowSecret] = useState(false);

  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<MobileCloudSyncTestResult | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const loadConfig = useCallback(async () => {
    if (!api) return;
    const res = await api.getCloudSyncConfig();
    if (res.ok && res.config) {
      setConfig({
        ...DEFAULT_MOBILE_CLOUD_SYNC,
        ...res.config,
        shares: Array.isArray(res.config.shares) ? res.config.shares : [],
      });
      setUrlDraft(res.config.cloudUrl ?? "");
    }
  }, [api]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    if (!snapshot.cloudSync) return;
    setConfig((prev) => ({
      ...prev,
      ...snapshot.cloudSync,
      shares: Array.isArray(snapshot.cloudSync?.shares) ? snapshot.cloudSync.shares : prev.shares,
    }));
  }, [snapshot.cloudSync]);

  const activeShareCount = useMemo(
    () => (config.shares ?? []).filter((s) => !s.revoked).length,
    [config.shares],
  );

  const savePatch = async (
    patch: Partial<CloudSyncConfig>,
    okMessage?: string,
  ): Promise<boolean> => {
    if (!api || saving) return false;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await api.saveCloudSyncConfig(patch);
      if (res.ok) {
        if (res.config) {
          setConfig({
            ...DEFAULT_MOBILE_CLOUD_SYNC,
            ...res.config,
            shares: Array.isArray(res.config.shares) ? res.config.shares : [],
          });
          if (typeof res.config.cloudUrl === "string") setUrlDraft(res.config.cloudUrl);
        } else {
          setConfig((prev) => ({ ...prev, ...patch }));
        }
        if (okMessage) setFeedback({ ok: true, text: okMessage });
        await onRefresh?.();
        return true;
      }
      setFeedback({ ok: false, text: res.error ?? "保存失败" });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async () => {
    const next = !config.enabled;
    if (next && !config.cloudUrl?.trim() && !urlDraft.trim()) {
      setSetupExpanded(true);
    }
    const patch: Partial<CloudSyncConfig> = { enabled: next };
    if (next && urlDraft.trim() && urlDraft.trim() !== config.cloudUrl) {
      patch.cloudUrl = urlDraft.trim().replace(/\/+$/, "");
    }
    if (next && secretDraft.trim()) {
      patch.adminSecret = secretDraft.trim();
    }
    const ok = await savePatch(patch, next ? "已开启自建云端同步" : "已切换回无服务器 P2P");
    if (ok && secretDraft.trim()) setSecretDraft("");
  };

  const handleSaveSetup = async () => {
    const patch: Partial<CloudSyncConfig> = {
      cloudUrl: urlDraft.trim().replace(/\/+$/, ""),
    };
    if (secretDraft.trim()) {
      patch.adminSecret = secretDraft.trim();
    }
    const ok = await savePatch(patch, "云端连接配置已保存");
    if (ok) setSecretDraft("");
  };

  const handleTest = async () => {
    if (!api || testing) return;
    setTesting(true);
    setFeedback(null);
    try {
      const payload: { cloudUrl?: string; adminSecret?: string } = {};
      if (urlDraft.trim()) payload.cloudUrl = urlDraft.trim().replace(/\/+$/, "");
      if (secretDraft.trim()) payload.adminSecret = secretDraft.trim();
      const res = await api.testCloudSyncConnection(payload);
      setTestResult(res);
      if (res.ok && res.reachable) {
        setFeedback({
          ok: true,
          text: `节点连通正常${typeof res.latencyMs === "number" ? ` · ${res.latencyMs}ms` : ""}`,
        });
      } else {
        setFeedback({ ok: false, text: res.error ?? "无法连接云端节点" });
      }
    } finally {
      setTesting(false);
    }
  };

  const handleSyncNow = async () => {
    if (!api || syncing) return;
    setSyncing(true);
    setFeedback(null);
    try {
      const res = await api.triggerCloudSyncNow();
      if (res.ok) {
        setConfig((prev) => ({
          ...prev,
          lastSyncedAt: res.lastSyncedAt ?? Date.now(),
          lastError: null,
        }));
        setFeedback({
          ok: true,
          text: `同步完成 · 推 ${res.pushedCount ?? 0} / 拉 ${res.pulledCount ?? 0}`,
        });
        await onRefresh?.();
      } else {
        setConfig((prev) => ({ ...prev, lastError: res.error ?? "同步失败" }));
        setFeedback({ ok: false, text: res.error ?? "同步失败" });
      }
    } finally {
      setSyncing(false);
    }
  };

  const hostPreview = extractHost(config.cloudUrl || urlDraft);
  const canSync = Boolean(api && config.enabled && (config.cloudUrl || urlDraft).trim() && !syncing);
  const stats = testResult?.stats;
  const usagePct =
    stats && stats.maxTotalStorageBytes > 0
      ? Math.min(100, Math.round((stats.usedBytes / stats.maxTotalStorageBytes) * 1000) / 10)
      : 0;

  return (
    <div
      style={{
        borderRadius: 20,
        border: "0.5px solid var(--edge-hairline)",
        background: "var(--bg-elevated)",
        boxShadow: "0 4px 20px rgba(0, 0, 0, 0.05), 0 1px 3px rgba(0, 0, 0, 0.025)",
        overflow: "hidden",
      }}
    >
      {/* Header Row */}
      <div
        style={{
          padding: "13px 16px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
          <span
            style={{
              width: 32,
              height: 32,
              borderRadius: 10,
              background: config.enabled
                ? "color-mix(in srgb, var(--status-online) 12%, var(--m-subtle))"
                : "var(--m-subtle)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
              color: config.enabled ? "var(--status-online)" : "var(--m-ink)",
            }}
          >
            {config.enabled ? <Cloud size={16} strokeWidth={1.9} /> : <CloudOff size={16} strokeWidth={1.85} />}
          </span>

          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span style={{ fontSize: 14, fontWeight: 560, color: "var(--m-ink)" }}>
                自建云端同步（可选）
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginTop: 3 }}>
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  fontSize: 11,
                  fontWeight: 520,
                  padding: "1.5px 7px",
                  borderRadius: 999,
                  background: "var(--m-subtle)",
                  color: config.enabled ? "var(--status-online)" : "var(--m-ink-3)",
                }}
              >
                <span
                  style={{
                    width: 5.5,
                    height: 5.5,
                    borderRadius: 999,
                    background: config.enabled ? "var(--status-online)" : "var(--m-ink-3)",
                  }}
                />
                <span>{config.enabled ? "自建云端已开启" : "无服务器 P2P"}</span>
              </span>

              {config.e2eeEnabled && (
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 3,
                    fontSize: 10.5,
                    fontWeight: 520,
                    padding: "1.5px 7px",
                    borderRadius: 999,
                    background: "var(--m-subtle)",
                    color: "var(--m-ink-2)",
                  }}
                >
                  <Lock size={9.5} strokeWidth={2.2} />
                  <span>E2EE</span>
                </span>
              )}

              <span
                className="tp-tabular"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 3,
                  fontSize: 10.5,
                  color: "var(--m-ink-3)",
                }}
              >
                <Users size={10} />
                <span>共享 {activeShareCount}</span>
              </span>
            </div>
          </div>
        </div>

        <MiniSwitch
          checked={config.enabled}
          disabled={!api || saving}
          ariaLabel="切换自建云端同步"
          onToggle={() => void handleToggleEnabled()}
        />
      </div>

      {/* Sync Now & Last Synced Bar */}
      <div
        className="tp-hairline-t"
        style={{
          padding: "10px 16px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
        }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="tp-tabular" style={{ fontSize: 12, color: "var(--m-ink-2)" }}>
            上次同步：{formatSyncTime(config.lastSyncedAt)}
          </div>
          {feedback ? (
            <div
              style={{
                fontSize: 11,
                marginTop: 2,
                color: feedback.ok ? "var(--status-online)" : "var(--status-danger)",
                display: "flex",
                alignItems: "center",
                gap: 4,
              }}
            >
              {feedback.ok ? <Check size={11} /> : <AlertCircle size={11} />}
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {feedback.text}
              </span>
            </div>
          ) : config.lastError ? (
            <div
              style={{
                fontSize: 11,
                marginTop: 2,
                color: "var(--status-danger)",
                display: "flex",
                alignItems: "center",
                gap: 4,
              }}
            >
              <AlertCircle size={11} />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {config.lastError}
              </span>
            </div>
          ) : null}
        </div>

        <button
          type="button"
          disabled={!canSync}
          onClick={() => void handleSyncNow()}
          className="tp-tap"
          style={{
            height: 30,
            minHeight: 30,
            padding: "0 12px",
            borderRadius: 999,
            border: config.enabled ? "none" : "0.5px solid var(--edge-hairline)",
            background: config.enabled ? "var(--m-capsule-bg)" : "var(--m-subtle)",
            color: config.enabled ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
            fontSize: 12,
            fontWeight: 560,
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            flexShrink: 0,
            opacity: canSync ? 1 : 0.45,
          }}
        >
          <RefreshCw size={12} className={syncing ? "animate-spin" : ""} />
          <span>{syncing ? "同步中…" : "立即同步"}</span>
        </button>
      </div>

      {/* Quick Toggles */}
      <div
        className="tp-hairline-t"
        style={{
          padding: "8px 16px 10px",
          display: "flex",
          flexDirection: "column",
          gap: 9,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <span style={{ fontSize: 12.5, color: "var(--m-ink-2)" }}>为我自己同步全部内容</span>
          <MiniSwitch
            checked={config.syncMyAll}
            disabled={!api || saving}
            ariaLabel="切换为我自己同步全部内容"
            onToggle={() => void savePatch({ syncMyAll: !config.syncMyAll })}
          />
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <span style={{ fontSize: 12.5, color: "var(--m-ink-2)" }}>同步附件与大文件</span>
            <span
              className="tp-tabular"
              style={{
                fontSize: 10.5,
                color: "var(--m-ink-3)",
                padding: "1px 6px",
                borderRadius: 999,
                background: "var(--m-subtle)",
              }}
            >
              ≤ {config.maxAttachmentMb || 20} MB
            </span>
          </div>
          <MiniSwitch
            checked={config.syncAttachments}
            disabled={!api || saving}
            ariaLabel="切换同步附件与大文件"
            onToggle={() => void savePatch({ syncAttachments: !config.syncAttachments })}
          />
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <span style={{ fontSize: 12.5, color: "var(--m-ink-2)" }}>端到端加密 (AES-256-GCM)</span>
            <span style={{ fontSize: 10.5, color: "var(--m-ink-3)" }}>云端仅存密文</span>
          </div>
          <MiniSwitch
            checked={config.e2eeEnabled}
            disabled={!api || saving}
            ariaLabel="切换端到端加密"
            onToggle={() => void savePatch({ e2eeEnabled: !config.e2eeEnabled })}
          />
        </div>
      </div>

      {/* Expandable URL / Secret Setup Form */}
      <button
        type="button"
        onClick={() => setSetupExpanded((v) => !v)}
        className="tp-hairline-t tp-tap"
        style={{
          width: "100%",
          minHeight: 44,
          padding: "10px 16px",
          borderLeft: "none",
          borderRight: "none",
          borderBottom: "none",
          background: "transparent",
          color: "var(--m-ink)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
        }}
      >
        <span style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 12.5, fontWeight: 520, color: "var(--m-ink-2)" }}>
          <Server size={13.5} style={{ color: "var(--m-ink-3)" }} />
          <span>节点 URL 与密钥设置</span>
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, color: "var(--m-ink-3)", maxWidth: "52%" }}>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {hostPreview || "未配置"}
          </span>
          {setupExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </span>
      </button>

      {setupExpanded && (
        <div
          className="tp-hairline-t"
          style={{
            padding: "12px 16px 14px",
            display: "flex",
            flexDirection: "column",
            gap: 10,
            background: "var(--m-card-soft)",
          }}
        >
          <div>
            <label
              style={{
                display: "block",
                fontSize: 11.5,
                fontWeight: 550,
                color: "var(--m-ink-3)",
                marginBottom: 4,
              }}
            >
              Cloud Sync URL
            </label>
            <input
              type="url"
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
              placeholder="https://3pace-sync-xxxx.run.app"
              style={{
                width: "100%",
                height: 36,
                borderRadius: 10,
                border: "0.5px solid var(--edge-strong)",
                background: "var(--bg-elevated)",
                color: "var(--m-ink)",
                padding: "0 10px",
                fontSize: 12.5,
                fontFamily: "var(--font-mono)",
                outline: "none",
              }}
            />
          </div>

          <div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
              <label style={{ fontSize: 11.5, fontWeight: 550, color: "var(--m-ink-3)" }}>
                Admin Secret
              </label>
              {config.hasAdminSecret && (
                <span style={{ fontSize: 10.5, color: "var(--status-online)" }}>已配置</span>
              )}
            </div>
            <div style={{ position: "relative" }}>
              <input
                type={showSecret ? "text" : "password"}
                value={secretDraft}
                onChange={(e) => setSecretDraft(e.target.value)}
                placeholder={config.hasAdminSecret ? "已保存（留空保持不变）" : "输入 ADMIN_SECRET"}
                style={{
                  width: "100%",
                  height: 36,
                  borderRadius: 10,
                  border: "0.5px solid var(--edge-strong)",
                  background: "var(--bg-elevated)",
                  color: "var(--m-ink)",
                  padding: "0 34px 0 10px",
                  fontSize: 12.5,
                  fontFamily: "var(--font-mono)",
                  outline: "none",
                }}
              />
              <button
                type="button"
                aria-label={showSecret ? "隐藏密钥" : "显示密钥"}
                onClick={() => setShowSecret((v) => !v)}
                style={{
                  position: "absolute",
                  right: 6,
                  top: "50%",
                  transform: "translateY(-50%)",
                  width: 26,
                  height: 26,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                {showSecret ? <EyeOff size={13.5} /> : <Eye size={13.5} />}
              </button>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, paddingTop: 2 }}>
            <button
              type="button"
              disabled={!api || testing || (!urlDraft.trim() && !config.cloudUrl.trim())}
              onClick={() => void handleTest()}
              className="tp-tap"
              style={{
                flex: 1,
                height: 34,
                minHeight: 34,
                borderRadius: 999,
                border: "0.5px solid var(--edge-strong)",
                background: "var(--bg-elevated)",
                color: "var(--m-ink)",
                fontSize: 12.5,
                fontWeight: 540,
                opacity: !api || testing || (!urlDraft.trim() && !config.cloudUrl.trim()) ? 0.5 : 1,
              }}
            >
              {testing ? "测试中…" : "测试连接"}
            </button>
            <button
              type="button"
              disabled={!api || saving}
              onClick={() => void handleSaveSetup()}
              className="tp-tap"
              style={{
                flex: 1,
                height: 34,
                minHeight: 34,
                borderRadius: 999,
                border: "none",
                background: "var(--m-capsule-bg)",
                color: "var(--m-capsule-ink)",
                fontSize: 12.5,
                fontWeight: 580,
                opacity: !api || saving ? 0.5 : 1,
              }}
            >
              {saving ? "保存中…" : "保存配置"}
            </button>
          </div>

          {testResult?.reachable && stats && (
            <div
              style={{
                borderRadius: 12,
                padding: "9px 11px",
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11.5 }}>
                <span className="tp-tabular" style={{ color: "var(--m-ink-2)", fontWeight: 540 }}>
                  已用 {formatBytes(stats.usedBytes)} / {formatBytes(stats.maxTotalStorageBytes)}
                </span>
                <span className="tp-tabular" style={{ color: "var(--status-online)", fontWeight: 560 }}>
                  {typeof testResult.latencyMs === "number" ? `${testResult.latencyMs}ms · ` : ""}
                  {stats.blobCount} Blobs
                </span>
              </div>
              <div
                style={{
                  height: 5,
                  width: "100%",
                  borderRadius: 999,
                  background: "var(--m-subtle)",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    height: "100%",
                    width: `${Math.max(usagePct > 0 ? 3 : 0, usagePct)}%`,
                    borderRadius: 999,
                    background:
                      usagePct >= 90
                        ? "var(--status-danger)"
                        : usagePct >= 75
                          ? "var(--status-warning)"
                          : "var(--status-online)",
                  }}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
