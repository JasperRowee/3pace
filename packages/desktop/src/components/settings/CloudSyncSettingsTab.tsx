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
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  Terminal,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  desktopApi,
  type CloudSyncConfigClient,
  type CloudSyncTestResult,
} from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";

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
  const [setupOpen, setSetupOpen] = useState(false);
  const [step1DeployOpen, setStep1DeployOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [cloudUrlDraft, setCloudUrlDraft] = useState(snapshot.cloudSync?.cloudUrl ?? "");
  const [adminSecretDraft, setAdminSecretDraft] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [maxMbDraft, setMaxMbDraft] = useState<number>(snapshot.cloudSync?.maxAttachmentMb ?? 20);

  const [saving, setSaving] = useState(false);
  const [testingAndEnabling, setTestingAndEnabling] = useState(false);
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

  // Step 3: ONLY enable Cloud Sync after testing connectivity succeeds!
  const handleTestAndEnable = async () => {
    const trimmedUrl = cloudUrlDraft.trim().replace(/\/+$/, "");
    if (!trimmedUrl) {
      setFeedback({ ok: false, text: "请先填写云端地址（如 https://sync.example.com）" });
      return;
    }
    setTestingAndEnabling(true);
    setFeedback(null);
    try {
      const testPayload: { cloudUrl: string; adminSecret?: string } = { cloudUrl: trimmedUrl };
      if (adminSecretDraft.trim()) {
        testPayload.adminSecret = adminSecretDraft.trim();
      }
      const res = await desktopApi.testCloudSyncConnection(testPayload);
      setTestResult(res);
      if (!res.ok || !res.reachable) {
        setFeedback({
          ok: false,
          text: res.error ?? "无法连通该云端节点，请检查地址与访问密钥（尚未启用）",
        });
        return;
      }

      const savePatch: Partial<CloudSyncConfig> = {
        enabled: true,
        cloudUrl: trimmedUrl,
      };
      if (adminSecretDraft.trim()) {
        savePatch.adminSecret = adminSecretDraft.trim();
      }
      const saved = await persistPatch(
        savePatch,
        `连接测试通过${typeof res.latencyMs === "number" ? `（${res.latencyMs} ms）` : ""}，已启用自建云端同步`,
      );
      if (saved) {
        setAdminSecretDraft("");
      }
    } finally {
      setTestingAndEnabling(false);
    }
  };

  const handleDisableCloudSync = async () => {
    await persistPatch({ enabled: false }, "已断开云端同步，切回纯本地运行（0 费用）");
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
        setFeedback({ ok: true, text: `已吊销「${grant.targetName}」的同步权限` });
        await refreshSnapshot();
      } else {
        setFeedback({ ok: false, text: res.error ?? "吊销授权失败" });
      }
    } finally {
      setRevokingId(null);
    }
  };

  const isLocalOnly = !config.enabled && !config.cloudUrl?.trim();
  const isConnected = Boolean(config.enabled && config.cloudUrl?.trim());
  const stats = testResult?.stats;
  const usagePct =
    stats && stats.maxTotalStorageBytes > 0
      ? Math.min(100, Math.round((stats.usedBytes / stats.maxTotalStorageBytes) * 1000) / 10)
      : 0;

  // Mode 1: Pure local (not yet configured & not in setup wizard) -> ONE ultra-clean flat card
  if (isLocalOnly && !setupOpen) {
    return (
      <div className="flex flex-col gap-4">
        <div
          className="flex items-center justify-between gap-4 rounded-[14px] px-4 py-4"
          style={{
            background: "var(--bg-canvas)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex min-w-0 items-start gap-3">
            <div
              className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] text-[var(--ink-secondary)]"
              style={{ border: "0.5px solid var(--edge-hairline)" }}
            >
              <CloudOff size={17} strokeWidth={1.75} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-[14px] font-semibold text-[var(--ink-primary)]">
                  纯本地运行（0 费用）
                </span>
                <Badge tone="neutral">默认</Badge>
              </div>
              <p className="mt-1 text-[12px] leading-[1.5] text-[var(--ink-tertiary)]">
                数据保留在本机并通过 P2P 端到端加密直连，无需云服务器或订阅；需要跨设备离线漫游时可随时连接自建节点。
              </p>
            </div>
          </div>

          <Button
            size="sm"
            variant="primary"
            disabled={loading}
            onClick={() => setSetupOpen(true)}
            className="shrink-0"
          >
            连接自建云端
          </Button>
        </div>
      </div>
    );
  }

  // Mode 2: Setting up or Connected -> Clean 3-step guided flow + collapsed Advanced accordion
  return (
    <div className="flex flex-col gap-4">
      {/* Connected Status Bar (when enabled & URL configured) */}
      {isConnected ? (
        <div
          className="flex flex-col gap-3 rounded-[14px] px-4 py-3.5"
          style={{
            background: "var(--bg-canvas)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <div
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px]"
                style={{
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--status-online)",
                }}
              >
                <Cloud size={16} strokeWidth={1.85} />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                    已连接自建云端
                  </span>
                  <Badge tone="online">同步中</Badge>
                  {config.e2eeEnabled ? (
                    <Badge tone="neutral">
                      <Lock size={10} /> E2EE
                    </Badge>
                  ) : null}
                </div>
                <div className="font-mono-code mt-0.5 truncate text-[11px] text-[var(--ink-tertiary)]">
                  {config.cloudUrl} · 上次同步：{formatSyncTime(config.lastSyncedAt)}
                  {stats ? ` · 已用 ${formatBytes(stats.usedBytes)} (${usagePct}%)` : ""}
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                size="sm"
                variant="secondary"
                disabled={syncing}
                onClick={() => void handleSyncNow()}
              >
                <RefreshCw size={12.5} className={syncing ? "animate-spin" : undefined} />
                <span>{syncing ? "同步中…" : "立即同步"}</span>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={saving}
                onClick={() => void handleDisableCloudSync()}
              >
                断开
              </Button>
            </div>
          </div>

          {syncFeedback ? (
            <div className="text-[11.5px] text-[var(--ink-secondary)]">{syncFeedback}</div>
          ) : null}
          {config.lastError ? (
            <div className="flex items-center gap-1.5 text-[11.5px]" style={{ color: "var(--status-danger)" }}>
              <AlertCircle size={13} className="shrink-0" />
              <span>{config.lastError}</span>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 3-Step Guided Setup Card */}
      <div
        className="flex flex-col rounded-[14px]"
        style={{
          background: "var(--bg-canvas)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div
          className="flex items-center justify-between gap-2 px-4 py-3"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <span className="text-[13px] font-semibold text-[var(--ink-primary)]">
            {isConnected ? "连接配置" : "3 步连接自建云端"}
          </span>
          {isLocalOnly ? (
            <button
              type="button"
              onClick={() => {
                setSetupOpen(false);
                setFeedback(null);
              }}
              className="cursor-pointer border-0 bg-transparent text-[11.5px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]"
            >
              返回纯本地模式
            </button>
          ) : null}
        </div>

        {/* Step 1: 准备云端节点 */}
        <div
          className="flex flex-col gap-2 px-4 py-3"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--ink-primary)]">
              <span
                className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold text-[var(--ink-secondary)]"
                style={{ border: "0.5px solid var(--edge-strong)" }}
              >
                1
              </span>
              <span>准备云端节点</span>
              <span className="text-[11.5px] font-normal text-[var(--ink-tertiary)]">
                在自有服务器或 GCP Cloud Run 部署轻量同步服务
              </span>
            </div>
            <button
              type="button"
              onClick={() => setStep1DeployOpen((v) => !v)}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 border-0 bg-transparent text-[11.5px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              <Terminal size={12} />
              <span>{step1DeployOpen ? "收起命令" : "一键部署命令"}</span>
            </button>
          </div>

          {step1DeployOpen ? (
            <div className="mt-1 flex flex-col gap-1.5 pl-7">
              {[
                { key: "docker-s1", label: "Docker Compose", cmd: DOCKER_DEPLOY_CMD },
                { key: "gcp-s1", label: "GCP Cloud Run", cmd: GCP_DEPLOY_CMD },
              ].map((item) => (
                <div
                  key={item.key}
                  className="flex items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5"
                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="min-w-0 flex-1">
                    <span className="mr-2 text-[10.5px] text-[var(--ink-muted)]">{item.label}</span>
                    <code className="font-mono-code text-[11px] text-[var(--ink-primary)]">
                      {item.cmd}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyText(item.key, item.cmd)}
                    className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    {copiedKey === item.key ? <Check size={11.5} /> : <Copy size={11.5} />}
                    <span>{copiedKey === item.key ? "已复制" : "复制"}</span>
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </div>

        {/* Step 2: 填入云端地址 + 访问密钥 */}
        <div
          className="flex flex-col gap-2.5 px-4 py-3"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--ink-primary)]">
            <span
              className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold text-[var(--ink-secondary)]"
              style={{ border: "0.5px solid var(--edge-strong)" }}
            >
              2
            </span>
            <span>填入云端地址与访问密钥</span>
          </div>

          <div className="grid grid-cols-1 gap-2.5 pl-7 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">云端地址</span>
              <input
                type="url"
                value={cloudUrlDraft}
                onChange={(e) => setCloudUrlDraft(e.target.value)}
                placeholder="https://sync.yourdomain.com"
                className="font-mono-code h-[32px] w-full rounded-[8px] bg-transparent px-2.5 text-[12px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">
                访问密钥 {config.hasAdminSecret ? "（已保存，留空保持不变）" : ""}
              </span>
              <div
                className="flex h-[32px] items-center gap-1 rounded-[8px] px-2.5"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <input
                  type={showSecret ? "text" : "password"}
                  value={adminSecretDraft}
                  onChange={(e) => setAdminSecretDraft(e.target.value)}
                  placeholder={config.hasAdminSecret ? "••••••••（已配置）" : "输入管理密钥"}
                  className="font-mono-code h-full min-w-0 flex-1 border-0 bg-transparent text-[12px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                />
                <button
                  type="button"
                  aria-label={showSecret ? "隐藏密钥" : "显示密钥"}
                  onClick={() => setShowSecret((v) => !v)}
                  className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                >
                  {showSecret ? <EyeOff size={13} /> : <Eye size={13} />}
                </button>
              </div>
            </label>
          </div>
        </div>

        {/* Step 3: 测试并启用 */}
        <div className="flex flex-col gap-2 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--ink-primary)]">
              <span
                className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold text-[var(--ink-secondary)]"
                style={{ border: "0.5px solid var(--edge-strong)" }}
              >
                3
              </span>
              <span>验证连通性并启用</span>
              <span className="text-[11.5px] font-normal text-[var(--ink-tertiary)]">
                测试通过后才会开启同步
              </span>
            </div>

            <Button
              size="sm"
              variant="primary"
              disabled={testingAndEnabling || saving || !cloudUrlDraft.trim()}
              onClick={() => void handleTestAndEnable()}
            >
              {testingAndEnabling ? (
                <>
                  <Loader2 size={12.5} className="animate-spin" />
                  <span>测试连接中…</span>
                </>
              ) : (
                <span>{isConnected ? "测试并更新" : "测试并启用"}</span>
              )}
            </Button>
          </div>

          {feedback ? (
            <div
              className="pl-7 text-[11.5px]"
              style={{
                color: feedback.ok ? "var(--status-online)" : "var(--status-danger)",
              }}
            >
              {feedback.text}
            </div>
          ) : null}
        </div>
      </div>

      {/* Collapsed Accordion: 高级设置与部署指南 */}
      <div
        className="flex flex-col rounded-[14px]"
        style={{
          background: "var(--bg-canvas)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          className="flex w-full cursor-pointer items-center justify-between gap-2 border-0 bg-transparent px-4 py-3 text-left text-[12.5px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
        >
          <span>高级设置与部署指南</span>
          {advancedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>

        {advancedOpen ? (
          <div
            className="flex flex-col gap-4 px-4 pb-4 pt-3"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            {/* 附件大小限制 & 端到端加密细节 */}
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col">
                  <span className="text-[12.5px] font-medium text-[var(--ink-primary)]">
                    端到端加密（AES-256-GCM E2EE）
                  </span>
                  <span className="text-[11px] text-[var(--ink-tertiary)]">
                    数据在离开本机前完成加密，云端仅保存密文。
                  </span>
                </div>
                <Switch
                  checked={Boolean(config.e2eeEnabled)}
                  disabled={saving}
                  onChange={(next) => void persistPatch({ e2eeEnabled: next })}
                  ariaLabel="端到端加密开关"
                />
              </div>

              <div
                className="flex flex-wrap items-center justify-between gap-3 pt-2.5"
                style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex items-center gap-2">
                  <Checkbox
                    checked={Boolean(config.syncAttachments)}
                    onChange={(next) => void persistPatch({ syncAttachments: next })}
                    label="同步图片与附件"
                  />
                </div>
                <div className="flex items-center gap-2 text-[11.5px] text-[var(--ink-secondary)]">
                  <span>单文件上限</span>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={maxMbDraft}
                    onChange={(e) => setMaxMbDraft(Number(e.target.value) || 20)}
                    onBlur={() =>
                      void persistPatch({
                        maxAttachmentMb: Math.min(50, Math.max(1, Math.round(maxMbDraft || 20))),
                      })
                    }
                    className="h-[26px] w-[58px] rounded-[6px] bg-transparent px-2 text-center text-[12px] text-[var(--ink-primary)] outline-none"
                    style={{ border: "0.5px solid var(--edge-hairline)" }}
                  />
                  <span>MB</span>
                </div>
              </div>
            </div>

            {/* 共享云端给好友 / 群 / 项目 */}
            <div
              className="flex flex-col gap-2.5 pt-3"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--ink-primary)]">
                  <KeyRound size={13} className="text-[var(--ink-tertiary)]" />
                  <span>共享云端给好友 / 群 / 项目</span>
                </div>
                <SegmentedControl<ShareTargetKind>
                  size="sm"
                  value={shareKind}
                  onChange={setShareKind}
                  options={[
                    { value: "friend", label: "好友" },
                    { value: "group", label: "群组" },
                    { value: "project", label: "项目" },
                  ]}
                />
              </div>

              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <SelectMenu
                    value={selectedTargetId}
                    onChange={setSelectedTargetId}
                    options={targetOptions}
                    placeholder={`选择要授权的${targetKindLabel(shareKind)}…`}
                  />
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!isConnected || !selectedTargetId || issuingShare}
                  onClick={() => void handleIssueShare()}
                >
                  {issuingShare ? "颁发中…" : "颁发隔离 Token"}
                </Button>
              </div>

              {activeShares.length > 0 ? (
                <div className="flex flex-col gap-1">
                  {activeShares.map((grant) => (
                    <div
                      key={grant.id}
                      className="flex items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-[11.5px]"
                      style={{ border: "0.5px solid var(--edge-hairline)" }}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Badge tone="neutral">{targetKindLabel(grant.targetKind)}</Badge>
                        <span className="truncate font-medium text-[var(--ink-primary)]">
                          {grant.targetName}
                        </span>
                        <code className="font-mono-code text-[10.5px] text-[var(--ink-muted)]">
                          {maskToken(grant.issuedToken)}
                        </code>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void copyText(grant.id, grant.issuedToken)}
                          className="inline-flex h-6 cursor-pointer items-center gap-1 rounded border-0 bg-transparent px-1.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]"
                        >
                          {copiedKey === grant.id ? <Check size={11} /> : <Copy size={11} />}
                        </button>
                        <button
                          type="button"
                          disabled={revokingId === grant.id}
                          onClick={() => void handleRevokeShare(grant)}
                          className="inline-flex h-6 cursor-pointer items-center rounded border-0 bg-transparent px-1.5 text-[var(--ink-muted)] hover:text-[var(--status-danger)]"
                          title="吊销授权"
                        >
                          <Trash2 size={11.5} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>

            {/* Docker & GCP Cloud Run 部署命令 */}
            <div
              className="flex flex-col gap-1.5 pt-3"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <span className="text-[12px] font-medium text-[var(--ink-primary)]">
                自部署参考命令
              </span>
              {[
                { key: "docker-adv", label: "Docker", cmd: DOCKER_DEPLOY_CMD },
                { key: "gcp-adv", label: "GCP Cloud Run", cmd: GCP_DEPLOY_CMD },
              ].map((item) => (
                <div
                  key={item.key}
                  className="flex items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5"
                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="min-w-0 flex-1">
                    <span className="mr-2 text-[10.5px] text-[var(--ink-muted)]">{item.label}</span>
                    <code className="font-mono-code text-[11px] text-[var(--ink-primary)]">
                      {item.cmd}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyText(item.key, item.cmd)}
                    className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                  >
                    {copiedKey === item.key ? <Check size={11.5} /> : <Copy size={11.5} />}
                    <span>{copiedKey === item.key ? "已复制" : "复制"}</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
