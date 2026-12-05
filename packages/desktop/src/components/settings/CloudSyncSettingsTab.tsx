import type { CloudSyncConfig, CloudSyncShareGrant } from "@3pace/shared";
import { Badge, Button, Checkbox, SegmentedControl, SelectMenu, Switch } from "@3pace/ui";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudOff,
  Copy,
  Eye,
  EyeOff,
  FolderKanban,
  HardDrive,
  KeyRound,
  Lock,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
  Trash2,
  User,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  desktopApi,
  type CloudSyncConfigClient,
  type CloudSyncTestResult,
} from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { SettingsGroup, SettingsRow } from "./SettingsRow.tsx";

type ShareTargetKind = CloudSyncShareGrant["targetKind"];

const DEFAULT_CONFIG: CloudSyncConfigClient = {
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

const GCP_DEPLOY_CMD = "./packages/cloud-sync/deploy-gcp-cloud-run.sh";
const DOCKER_DEPLOY_CMD = "docker compose -f packages/cloud-sync/docker-compose.yml up -d";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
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

function maskToken(token: string): string {
  const trimmed = (token || "").trim();
  if (!trimmed) return "••••••••";
  if (trimmed.length <= 12) return `${trimmed.slice(0, 4)}····${trimmed.slice(-2)}`;
  return `${trimmed.slice(0, 8)}····${trimmed.slice(-6)}`;
}

function targetKindLabel(kind: ShareTargetKind): string {
  switch (kind) {
    case "friend":
      return "好友";
    case "group":
      return "群组";
    case "project":
      return "项目团队";
  }
}

export function CloudSyncSettingsTab() {
  const { snapshot, refreshSnapshot } = useAppState();

  const [config, setConfig] = useState<CloudSyncConfigClient>(() => ({
    ...DEFAULT_CONFIG,
    ...(snapshot.cloudSync ?? {}),
    shares: snapshot.cloudSync?.shares ?? [],
  }));
  const [loading, setLoading] = useState(true);
  const [cloudUrlDraft, setCloudUrlDraft] = useState(snapshot.cloudSync?.cloudUrl ?? "");
  const [adminSecretDraft, setAdminSecretDraft] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [maxMbDraft, setMaxMbDraft] = useState<number>(snapshot.cloudSync?.maxAttachmentMb ?? 20);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [testResult, setTestResult] = useState<CloudSyncTestResult | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);

  // Share My Cloud state
  const [shareKind, setShareKind] = useState<ShareTargetKind>("friend");
  const [selectedTargetId, setSelectedTargetId] = useState("");
  const [issuingShare, setIssuingShare] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Self-hosting guide accordion
  const [guideOpen, setGuideOpen] = useState(false);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await desktopApi.getCloudSyncConfig();
      if (res.ok && res.config) {
        const next: CloudSyncConfigClient = {
          ...DEFAULT_CONFIG,
          ...res.config,
          shares: Array.isArray(res.config.shares) ? res.config.shares : [],
        };
        setConfig(next);
        setCloudUrlDraft(next.cloudUrl ?? "");
        setMaxMbDraft(Math.min(50, Math.max(1, Number(next.maxAttachmentMb) || 20)));

        // Auto-probe server stats when enabled & URL configured so quota bar renders immediately
        if (next.enabled && next.cloudUrl?.trim()) {
          const probe = await desktopApi.testCloudSyncConnection();
          setTestResult(probe);
        }
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const friendTargets = useMemo(
    () =>
      snapshot.friends
        .filter((f) => !f.removedByPeer)
        .map((f) => ({ value: f.id, label: f.name, description: f.note || f.bio || "P2P 好友" })),
    [snapshot.friends],
  );

  const groupTargets = useMemo(
    () =>
      snapshot.groups.map((g) => ({
        value: g.id,
        label: g.name,
        description: `${g.memberFriendIds.length} 位成员 · ${g.memberBotIds.length} 个 Bot`,
      })),
    [snapshot.groups],
  );

  const projectTargets = useMemo(
    () =>
      snapshot.projects.map((p) => ({
        value: p.id,
        label: p.name,
        description: p.description || `${p.memberFriendIds.length} 位协作伙伴`,
      })),
    [snapshot.projects],
  );

  const targetOptions = useMemo(() => {
    if (shareKind === "friend") return friendTargets;
    if (shareKind === "group") return groupTargets;
    return projectTargets;
  }, [shareKind, friendTargets, groupTargets, projectTargets]);

  useEffect(() => {
    if (targetOptions.length === 0) {
      setSelectedTargetId("");
      return;
    }
    if (!targetOptions.some((o) => o.value === selectedTargetId)) {
      setSelectedTargetId(targetOptions[0]!.value);
    }
  }, [targetOptions, selectedTargetId]);

  const activeShares = useMemo(
    () => (config.shares ?? []).filter((s) => !s.revoked),
    [config.shares],
  );

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const persistPatch = async (
    patch: Partial<CloudSyncConfig>,
    successMsg?: string,
  ): Promise<boolean> => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await desktopApi.saveCloudSyncConfig(patch);
      if (res.ok && res.config) {
        setConfig({
          ...DEFAULT_CONFIG,
          ...res.config,
          shares: Array.isArray(res.config.shares) ? res.config.shares : [],
        });
        if (typeof res.config.cloudUrl === "string") {
          setCloudUrlDraft(res.config.cloudUrl);
        }
        if (typeof res.config.maxAttachmentMb === "number") {
          setMaxMbDraft(Math.min(50, Math.max(1, res.config.maxAttachmentMb)));
        }
        if (successMsg) setFeedback({ ok: true, text: successMsg });
        await refreshSnapshot();
        return true;
      }
      setFeedback({ ok: false, text: res.error ?? "保存配置失败" });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (next: boolean) => {
    const patch: Partial<CloudSyncConfig> = { enabled: next };
    if (next && cloudUrlDraft.trim() && cloudUrlDraft.trim() !== config.cloudUrl) {
      patch.cloudUrl = cloudUrlDraft.trim();
    }
    if (next && adminSecretDraft.trim()) {
      patch.adminSecret = adminSecretDraft.trim();
    }
    const ok = await persistPatch(
      patch,
      next ? "已开启自建云端同步" : "已切换回纯本地无服务器 P2P 模式",
    );
    if (ok && adminSecretDraft.trim()) {
      setAdminSecretDraft("");
    }
    if (ok && next && (patch.cloudUrl || config.cloudUrl)?.trim()) {
      void handleTestConnection();
    }
  };

  const handleSaveConnection = async () => {
    const trimmedUrl = cloudUrlDraft.trim().replace(/\/+$/, "");
    const patch: Partial<CloudSyncConfig> = {
      cloudUrl: trimmedUrl,
      maxAttachmentMb: Math.min(50, Math.max(1, Math.round(maxMbDraft || 20))),
    };
    if (adminSecretDraft.trim()) {
      patch.adminSecret = adminSecretDraft.trim();
    }
    const ok = await persistPatch(patch, "云端连接配置已保存");
    if (ok) {
      setAdminSecretDraft("");
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      const payload: { cloudUrl?: string; adminSecret?: string } = {};
      if (cloudUrlDraft.trim()) payload.cloudUrl = cloudUrlDraft.trim().replace(/\/+$/, "");
      if (adminSecretDraft.trim()) payload.adminSecret = adminSecretDraft.trim();
      const res = await desktopApi.testCloudSyncConnection(payload);
      setTestResult(res);
      if (res.ok && res.reachable) {
        setFeedback({
          ok: true,
          text: `连接成功${typeof res.latencyMs === "number" ? `（延迟 ${res.latencyMs} ms）` : ""}`,
        });
      } else {
        setFeedback({ ok: false, text: res.error ?? "无法连接云端同步节点，请检查 URL 与密钥" });
      }
    } finally {
      setTesting(false);
    }
  };

  const handleSyncNow = async () => {
    setSyncing(true);
    setSyncFeedback(null);
    setFeedback(null);
    try {
      const res = await desktopApi.triggerCloudSyncNow();
      if (res.ok) {
        setConfig((prev) => ({
          ...prev,
          lastSyncedAt: res.lastSyncedAt ?? Date.now(),
          lastError: null,
        }));
        setSyncFeedback(
          `同步完成 · 推送 ${res.pushedCount ?? 0} 条 · 拉取 ${res.pulledCount ?? 0} 条`,
        );
        await refreshSnapshot();
        if (config.cloudUrl?.trim()) {
          const probe = await desktopApi.testCloudSyncConnection();
          if (probe.ok) setTestResult(probe);
        }
      } else {
        setConfig((prev) => ({ ...prev, lastError: res.error ?? "同步失败" }));
        setFeedback({ ok: false, text: res.error ?? "立即同步失败" });
      }
    } finally {
      setSyncing(false);
    }
  };

  const handleIssueShare = async () => {
    const picked = targetOptions.find((o) => o.value === selectedTargetId);
    if (!picked) return;
    setIssuingShare(true);
    setFeedback(null);
    try {
      const res = await desktopApi.shareCloudSync({
        targetKind: shareKind,
        targetId: picked.value,
        targetName: picked.label,
      });
      if (res.ok) {
        if (res.config) {
          setConfig({
            ...DEFAULT_CONFIG,
            ...res.config,
            shares: Array.isArray(res.config.shares) ? res.config.shares : [],
          });
        } else if (res.grant) {
          setConfig((prev) => ({
            ...prev,
            shares: [res.grant!, ...(prev.shares ?? [])],
          }));
        }
        setFeedback({ ok: true, text: `已为「${picked.label}」颁发隔离同步 Token` });
        await refreshSnapshot();
      } else {
        setFeedback({ ok: false, text: res.error ?? "颁发隔离 Token 失败" });
      }
    } finally {
      setIssuingShare(false);
    }
  };

  const handleRevokeShare = async (grant: CloudSyncShareGrant) => {
    setRevokingId(grant.id);
    setFeedback(null);
    try {
      const res = await desktopApi.revokeCloudSyncShare(grant.id);
      if (res.ok) {
        if (res.config) {
          setConfig({
            ...DEFAULT_CONFIG,
            ...res.config,
            shares: Array.isArray(res.config.shares) ? res.config.shares : [],
          });
        } else {
          setConfig((prev) => ({
            ...prev,
            shares: (prev.shares ?? []).filter((s) => s.id !== grant.id),
          }));
        }
        setFeedback({ ok: true, text: `已立即吊销「${grant.targetName}」的同步权限` });
        await refreshSnapshot();
      } else {
        setFeedback({ ok: false, text: res.error ?? "吊销授权失败" });
      }
    } finally {
      setRevokingId(null);
    }
  };

  const stats = testResult?.stats;
  const usagePct =
    stats && stats.maxTotalStorageBytes > 0
      ? Math.min(100, Math.round((stats.usedBytes / stats.maxTotalStorageBytes) * 1000) / 10)
      : 0;
  const quotaBarColor =
    usagePct >= 90
      ? "var(--status-danger)"
      : usagePct >= 75
        ? "var(--status-warning)"
        : "var(--status-online)";

  const canSyncNow = Boolean(config.enabled && (config.cloudUrl || cloudUrlDraft).trim() && !syncing);

  return (
    <div className="flex flex-col gap-6">
      {/* 1. Status Hero Card */}
      <div
        className="flex flex-col gap-3.5 rounded-[16px] p-4"
        style={{
          background: "var(--bg-card)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <div
              className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px]"
              style={{
                background: config.enabled
                  ? "color-mix(in srgb, var(--status-online) 12%, var(--bg-elevated))"
                  : "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
                color: config.enabled ? "var(--status-online)" : "var(--ink-secondary)",
              }}
            >
              {config.enabled ? <Cloud size={18} strokeWidth={1.8} /> : <CloudOff size={18} strokeWidth={1.8} />}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span style={{ fontSize: 14.5, fontWeight: 600, color: "var(--ink-primary)", letterSpacing: "-0.01em" }}>
                  {config.enabled ? "自建云端同步已启用" : "纯本地无服务器 P2P（默认，0 费用）"}
                </span>
                <Badge tone={config.enabled ? "online" : "neutral"}>
                  {config.enabled ? "自建云端" : "0 费用 P2P"}
                </Badge>
                {config.e2eeEnabled ? (
                  <Badge tone="neutral">
                    <Lock size={10.5} strokeWidth={2.2} />
                    AES-256-GCM E2EE
                  </Badge>
                ) : null}
              </div>
              <p style={{ fontSize: 12.25, color: "var(--ink-tertiary)", marginTop: 4, lineHeight: 1.5 }}>
                {config.enabled
                  ? "支持跨设备离线同步与多端漫游；数据先在本机完成端到端加密，再同步至你自托管的云端节点。"
                  : "默认纯本地运行，数据完全保留在你的设备中并通过 Iroh P2P 直连同步，无需任何云服务器或订阅费用。"}
              </p>
            </div>
          </div>

          <div className="shrink-0 pt-0.5">
            <Switch
              checked={config.enabled}
              disabled={saving || loading}
              onChange={(v) => void handleToggleEnabled(v)}
              label=""
            />
          </div>
        </div>

        {/* Status Footer: Last Synced + Sync Now */}
        <div
          className="flex flex-wrap items-center justify-between gap-3 pt-3"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="tp-tabular" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
              上次同步：<strong style={{ fontWeight: 500, color: "var(--ink-secondary)" }}>{formatSyncTime(config.lastSyncedAt)}</strong>
            </span>
            {syncFeedback ? (
              <span className="tp-tabular inline-flex items-center gap-1" style={{ fontSize: 11.5, color: "var(--status-online)" }}>
                <Check size={12} /> {syncFeedback}
              </span>
            ) : null}
            {activeShares.length > 0 ? (
              <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                · 已共享给 {activeShares.length} 个对象
              </span>
            ) : null}
          </div>

          <Button
            size="xs"
            variant={config.enabled ? "primary" : "secondary"}
            disabled={!canSyncNow}
            onClick={() => void handleSyncNow()}
          >
            <RefreshCw size={12} className={syncing ? "animate-spin" : ""} />
            {syncing ? "同步中…" : "立即同步"}
          </Button>
        </div>

        {/* Error Banner */}
        {config.lastError ? (
          <div
            className="flex items-start gap-2 rounded-[10px] px-3 py-2"
            style={{
              background: "color-mix(in srgb, var(--status-danger) 8%, transparent)",
              border: "0.5px solid color-mix(in srgb, var(--status-danger) 24%, transparent)",
              color: "var(--status-danger)",
              fontSize: 12,
              lineHeight: 1.45,
            }}
          >
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{config.lastError}</span>
          </div>
        ) : null}
      </div>

      {/* 2. Server Connection Form */}
      <SettingsGroup
        title="自建云端服务器连接"
        hint={config.hasAdminSecret ? "密钥已安全存储于本机" : "完全由你掌控数据主权"}
      >
        <div className="flex flex-col gap-3 py-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="tp-label" htmlFor="cloud-sync-url">
                Cloud Sync URL
              </label>
              <input
                id="cloud-sync-url"
                type="url"
                value={cloudUrlDraft}
                onChange={(e) => setCloudUrlDraft(e.target.value)}
                placeholder="https://3pace-sync-xxxx.run.app"
                className="tp-input font-mono-code"
                style={{ height: 36, fontSize: 12.5 }}
              />
            </div>

            <div>
              <div className="mb-[7px] flex items-center justify-between">
                <label htmlFor="cloud-sync-secret" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                  Admin Secret
                </label>
                {config.hasAdminSecret ? (
                  <span style={{ fontSize: 11, color: "var(--status-online)" }}>已配置</span>
                ) : null}
              </div>
              <div className="relative">
                <input
                  id="cloud-sync-secret"
                  type={showSecret ? "text" : "password"}
                  value={adminSecretDraft}
                  onChange={(e) => setAdminSecretDraft(e.target.value)}
                  placeholder={config.hasAdminSecret ? "已保存（留空保持不变）" : "输入部署时设置的 ADMIN_SECRET"}
                  className="tp-input font-mono-code pr-9"
                  style={{ height: 36, fontSize: 12.5 }}
                />
                <button
                  type="button"
                  aria-label={showSecret ? "隐藏密钥" : "显示密钥"}
                  onClick={() => setShowSecret((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1"
                  style={{ color: "var(--ink-muted)", background: "transparent", border: 0, cursor: "pointer" }}
                >
                  {showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div className="min-w-0 flex-1">
              {feedback ? (
                <span
                  style={{
                    fontSize: 12,
                    color: feedback.ok ? "var(--status-online)" : "var(--status-danger)",
                  }}
                >
                  {feedback.text}
                </span>
              ) : (
                <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                  支持任意自建 Cloud Run / Docker / VPS 节点
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Button
                size="xs"
                variant="secondary"
                disabled={testing || (!cloudUrlDraft.trim() && !config.cloudUrl.trim())}
                onClick={() => void handleTestConnection()}
              >
                <Server size={12} />
                {testing ? "测试中…" : "测试连接"}
              </Button>
              <Button
                size="xs"
                variant="primary"
                disabled={saving}
                onClick={() => void handleSaveConnection()}
              >
                {saving ? "保存中…" : "保存配置"}
              </Button>
            </div>
          </div>

          {/* Connected Server Quota & Telemetry Card */}
          {testResult?.reachable && stats ? (
            <div
              className="mt-1 flex flex-col gap-2.5 rounded-[12px] p-3"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <HardDrive size={13.5} style={{ color: "var(--ink-secondary)" }} />
                  <span style={{ fontSize: 12.5, fontWeight: 550, color: "var(--ink-primary)" }}>
                    云端存储配额
                  </span>
                  <span className="tp-tabular font-mono-code" style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                    {formatBytes(stats.usedBytes)} / {formatBytes(stats.maxTotalStorageBytes)}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone="online">
                    {typeof testResult.latencyMs === "number" ? `${testResult.latencyMs} ms` : "已连通"}
                  </Badge>
                  <span className="tp-tabular font-mono-code" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                    {usagePct.toFixed(1)}%
                  </span>
                </div>
              </div>

              {/* Storage Quota Progress Bar */}
              <div
                className="h-1.5 w-full overflow-hidden rounded-full"
                style={{ background: "var(--bg-raised)" }}
              >
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.max(usagePct > 0 ? 2 : 0, usagePct)}%`,
                    background: quotaBarColor,
                  }}
                />
              </div>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-1 pt-0.5">
                <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                  附件对象 (Blobs)：<strong style={{ color: "var(--ink-primary)", fontWeight: 550 }}>{stats.blobCount}</strong>
                </span>
                <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                  同步信封：<strong style={{ color: "var(--ink-primary)", fontWeight: 550 }}>{stats.envelopeCount}</strong>
                </span>
                <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                  活跃 Token：<strong style={{ color: "var(--ink-primary)", fontWeight: 550 }}>{stats.activeTokens}</strong>
                </span>
                <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                  服务端单文件上限：<strong style={{ color: "var(--ink-primary)", fontWeight: 550 }}>{formatBytes(stats.maxBlobBytes)}</strong>
                </span>
              </div>
            </div>
          ) : null}
        </div>
      </SettingsGroup>

      {/* 3. Sync Scope & Cost Guardrails */}
      <SettingsGroup title="同步范围与成本护栏" hint="严格控制流量与费用边界">
        <SettingsRow
          title="为我自己同步全部内容"
          description="同步本人的全部对话线程、文档、表格与个人工作区状态，便于多设备随时接续"
          control={
            <Checkbox
              checked={config.syncMyAll}
              disabled={saving}
              onChange={(v) => void persistPatch({ syncMyAll: v })}
            />
          }
        />

        <div className="flex flex-col py-3" style={{ borderColor: "var(--edge-hairline)" }}>
          <div className="flex items-center justify-between gap-6">
            <div className="min-w-0 flex-1">
              <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                同步附件与大文件
              </div>
              <div style={{ fontSize: 12, color: "var(--ink-tertiary)", marginTop: 2, lineHeight: 1.45 }}>
                超出上限的文件仅通过本地 P2P 传输，不占用云端存储与流量配额
              </div>
            </div>
            <Checkbox
              checked={config.syncAttachments}
              disabled={saving}
              onChange={(v) => void persistPatch({ syncAttachments: v })}
            />
          </div>

          {config.syncAttachments ? (
            <div
              className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-[10px] px-3 py-2"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex items-center gap-2">
                <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                  单文件上限 (MB)
                </span>
                <span className="tp-tabular font-mono-code" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                  1–50 MB（默认 20 MB）
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <input
                  type="range"
                  min={1}
                  max={50}
                  step={1}
                  value={maxMbDraft}
                  onChange={(e) => setMaxMbDraft(Number(e.target.value))}
                  onMouseUp={() => {
                    if (maxMbDraft !== config.maxAttachmentMb) {
                      void persistPatch({ maxAttachmentMb: maxMbDraft });
                    }
                  }}
                  onKeyUp={() => {
                    if (maxMbDraft !== config.maxAttachmentMb) {
                      void persistPatch({ maxAttachmentMb: maxMbDraft });
                    }
                  }}
                  style={{ width: 116, accentColor: "var(--ink-primary)", cursor: "pointer" }}
                />
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={maxMbDraft}
                    onChange={(e) => {
                      const val = Math.min(50, Math.max(1, Number(e.target.value) || 1));
                      setMaxMbDraft(val);
                    }}
                    onBlur={() => {
                      if (maxMbDraft !== config.maxAttachmentMb) {
                        void persistPatch({ maxAttachmentMb: maxMbDraft });
                      }
                    }}
                    className="tp-input tp-tabular font-mono-code text-center"
                    style={{ width: 54, height: 28, padding: "0 6px", fontSize: 12 }}
                  />
                  <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>MB</span>
                </div>
              </div>
            </div>
          ) : null}
        </div>

        <SettingsRow
          title={
            <span className="inline-flex items-center gap-1.5">
              <span>端到端加密 (AES-256-GCM E2EE)</span>
              <ShieldCheck size={14} style={{ color: "var(--status-online)" }} />
            </span>
          }
          description="所有消息与附件在离开本机前使用本地密钥完成加密，云端服务器仅存储不可读密文（Zero-Knowledge）"
          control={
            <Checkbox
              checked={config.e2eeEnabled}
              disabled={saving}
              onChange={(v) => void persistPatch({ e2eeEnabled: v })}
            />
          }
        />
      </SettingsGroup>

      {/* 4. Share My Cloud */}
      <SettingsGroup
        title="分享我的云端给指定对象"
        hint={`已颁发 ${activeShares.length} 个隔离 Token`}
      >
        <div className="flex flex-col gap-3 py-3.5">
          <p style={{ fontSize: 12, color: "var(--ink-tertiary)", lineHeight: 1.5 }}>
            为指定好友、群组或项目团队颁发作用域隔离的同步 Token，对方可借助你的云端节点完成离线中继，且无法访问你的其他私有数据。
          </p>

          <div className="flex flex-wrap items-center gap-2.5">
            <SegmentedControl<ShareTargetKind>
              value={shareKind}
              onChange={setShareKind}
              size="sm"
              options={[
                { value: "friend", label: "好友", count: friendTargets.length },
                { value: "group", label: "群组", count: groupTargets.length },
                { value: "project", label: "项目团队", count: projectTargets.length },
              ]}
            />

            <div className="min-w-[180px] flex-1">
              <SelectMenu
                value={selectedTargetId}
                onChange={setSelectedTargetId}
                options={targetOptions}
                placeholder={`暂无可选${targetKindLabel(shareKind)}`}
                size="sm"
                className="w-full"
              />
            </div>

            <Button
              size="sm"
              variant="primary"
              disabled={issuingShare || !selectedTargetId}
              onClick={() => void handleIssueShare()}
            >
              <KeyRound size={13} />
              {issuingShare ? "颁发中…" : "颁发隔离 Token"}
            </Button>
          </div>

          {/* Active Shares List */}
          {activeShares.length === 0 ? (
            <div
              className="rounded-[10px] px-3 py-3 text-center"
              style={{
                background: "var(--bg-subtle)",
                fontSize: 12,
                color: "var(--ink-muted)",
              }}
            >
              尚未向任何好友、群组或项目团队分享云端同步 Token
            </div>
          ) : (
            <div
              className="flex flex-col divide-y overflow-hidden rounded-[12px]"
              style={{
                border: "0.5px solid var(--edge-hairline)",
                background: "var(--bg-elevated)",
              }}
            >
              {activeShares.map((grant) => {
                const KindIcon =
                  grant.targetKind === "friend"
                    ? User
                    : grant.targetKind === "group"
                      ? Users
                      : FolderKanban;
                const isCopied = copiedKey === `grant:${grant.id}`;
                const isRevoking = revokingId === grant.id;
                return (
                  <div
                    key={grant.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
                    style={{ borderColor: "var(--edge-hairline)" }}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <Badge tone="neutral">
                        <KindIcon size={11} strokeWidth={2} />
                        {targetKindLabel(grant.targetKind)}
                      </Badge>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className="truncate"
                            style={{ fontSize: 13, fontWeight: 550, color: "var(--ink-primary)" }}
                          >
                            {grant.targetName}
                          </span>
                          <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                            {formatSyncTime(grant.createdAt)}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5">
                          <code
                            className="font-mono-code"
                            style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}
                          >
                            {maskToken(grant.issuedToken)}
                          </code>
                          <button
                            type="button"
                            onClick={() => void copyText(`grant:${grant.id}`, grant.issuedToken)}
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors"
                            style={{
                              fontSize: 11,
                              color: isCopied ? "var(--status-online)" : "var(--ink-secondary)",
                              background: "var(--bg-subtle)",
                              border: 0,
                              cursor: "pointer",
                            }}
                          >
                            {isCopied ? <Check size={11} /> : <Copy size={11} />}
                            {isCopied ? "已复制" : "复制 Token"}
                          </button>
                        </div>
                      </div>
                    </div>

                    <Button
                      size="xs"
                      variant="danger"
                      disabled={isRevoking}
                      onClick={() => void handleRevokeShare(grant)}
                    >
                      <Trash2 size={12} />
                      {isRevoking ? "吊销中…" : "立即吊销"}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </SettingsGroup>

      {/* 5. Self-Hosting Guide (Collapsible Accordion) */}
      <div
        className="overflow-hidden rounded-[14px]"
        style={{
          background: "var(--bg-card)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <button
          type="button"
          onClick={() => setGuideOpen((v) => !v)}
          className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
          style={{ background: "transparent", border: 0, cursor: "pointer" }}
        >
          <div className="flex items-center gap-2.5">
            <Terminal size={15} style={{ color: "var(--ink-secondary)" }} />
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 550, color: "var(--ink-primary)" }}>
                自建部署指南（Google Cloud Run · 闲置 $0 / Docker Compose）
              </div>
              <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)", marginTop: 1 }}>
                min-instances=0 自动缩容至零 · 内置 20MB 单文件 / 2GB 配额 / 限流防刷护栏
              </div>
            </div>
          </div>
          <span style={{ color: "var(--ink-tertiary)" }}>
            {guideOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </span>
        </button>

        {guideOpen ? (
          <div
            className="flex flex-col gap-3.5 px-4 pb-4 pt-3"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            {/* Option A: Google Cloud Run */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span style={{ fontSize: 12.5, fontWeight: 550, color: "var(--ink-primary)" }}>
                  方案一：Google Cloud Run 一键部署（推荐）
                </span>
                <Badge tone="online">min-instances=0 · 闲置 $0</Badge>
              </div>
              <p style={{ fontSize: 11.5, color: "var(--ink-tertiary)", lineHeight: 1.5 }}>
                默认配置 <code className="font-mono-code">min-instances=0</code>，无同步请求时不产生实例费用；并内置单文件 20MB、总存储 2GB 与请求速率限制三重成本护栏。
              </p>
              <div
                className="flex items-center justify-between gap-2 rounded-[10px] px-3 py-2"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <code
                  className="font-mono-code min-w-0 flex-1 overflow-x-auto whitespace-nowrap"
                  style={{ fontSize: 12, color: "var(--ink-primary)" }}
                >
                  {GCP_DEPLOY_CMD}
                </code>
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() => void copyText("gcp-cmd", GCP_DEPLOY_CMD)}
                >
                  {copiedKey === "gcp-cmd" ? <Check size={12} /> : <Copy size={12} />}
                  {copiedKey === "gcp-cmd" ? "已复制" : "复制命令"}
                </Button>
              </div>
            </div>

            {/* Option B: Docker Compose */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span style={{ fontSize: 12.5, fontWeight: 550, color: "var(--ink-primary)" }}>
                  方案二：Docker Compose 自建（任意 VPS / NAS）
                </span>
                <Badge tone="neutral">轻量容器</Badge>
              </div>
              <div
                className="flex items-center justify-between gap-2 rounded-[10px] px-3 py-2"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <code
                  className="font-mono-code min-w-0 flex-1 overflow-x-auto whitespace-nowrap"
                  style={{ fontSize: 12, color: "var(--ink-primary)" }}
                >
                  {DOCKER_DEPLOY_CMD}
                </code>
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() => void copyText("docker-cmd", DOCKER_DEPLOY_CMD)}
                >
                  {copiedKey === "docker-cmd" ? <Check size={12} /> : <Copy size={12} />}
                  {copiedKey === "docker-cmd" ? "已复制" : "复制命令"}
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
