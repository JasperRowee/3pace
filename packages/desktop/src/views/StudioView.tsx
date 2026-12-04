import type { ImPluginId, ImPluginStatus, SkillItem } from "@3pace/shared";
import { Button, Modal, Switch } from "@3pace/ui";
import {
  ArrowUpRight,
  Check,
  Database,
  Download,
  Loader2,
  MessageSquare,
  Pencil,
  Plug,
  RefreshCw,
  Search,
  Share2,
  Terminal,
  User,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { useI18n } from "../state/I18nContext.tsx";
import { BrandLogo } from "./studio/BrandLogo.tsx";
import { ConnectAppsPanel } from "./studio/ConnectAppsPanel.tsx";
import { SelectiveExportPanel } from "./studio/SelectiveExportPanel.tsx";
import { SkillEditorModal } from "./studio/SkillEditorModal.tsx";
import { ThinkingModulesPanel } from "./studio/ThinkingModulesPanel.tsx";
import {
  deriveThinkingCategories,
  formatSkillDescription,
  formatSkillDisplayName,
  normalizeThinkingCategory,
} from "./studio/thinkingConstants.ts";

type StudioTab = "apps" | "im_plugins" | "thinking" | "export";

const FALLBACK_IM_PLUGINS: ImPluginStatus[] = [
  {
    id: "feishu",
    name: "飞书 (Feishu)",
    subtitle: "官方 @larksuite/cli 国内版（独立于 Composio）",
    transport: "cli",
    packageName: "@larksuite/cli",
    installed: false,
    enabled: false,
    connected: false,
    domain: "feishu",
    installCommand: "npm install -g @larksuite/cli",
    notes: "使用官方 @larksuite/cli (--domain feishu)，不经过 Composio，按需安装",
  },
  {
    id: "lark",
    name: "Lark (海外版)",
    subtitle: "官方 @larksuite/cli 海外版（独立于 Composio）",
    transport: "cli",
    packageName: "@larksuite/cli",
    installed: false,
    enabled: false,
    connected: false,
    domain: "lark",
    installCommand: "npm install -g @larksuite/cli",
    notes: "使用官方 @larksuite/cli (--domain lark)，可与国内飞书并存",
  },
  {
    id: "wechat",
    name: "微信 (WeChat)",
    subtitle: "本机只读数据库解析（路线 A：chatlog）",
    transport: "local_db",
    packageName: "chatlog",
    installed: false,
    enabled: false,
    connected: false,
    domain: null,
    installCommand: "brew install chatlog || go install github.com/sjzar/chatlog@latest",
    notes: "本机只读数据库解析，安全检索历史消息与文件",
  },
  {
    id: "imessage",
    name: "iMessage / 短信",
    subtitle: "Mac 原生 chat.db 只读（零安装零登录）",
    transport: "local_db",
    packageName: "macos-messages-db",
    installed: true,
    enabled: false,
    connected: false,
    domain: null,
    notes: "Mac 原生 ~/Library/Messages/chat.db 只读检索，无需安装第三方包",
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    subtitle: "whatsapp-mcp 多端扫码桥接",
    transport: "mcp",
    packageName: "whatsapp-mcp",
    installed: false,
    enabled: false,
    connected: false,
    domain: null,
    installCommand: "npx -y @lharries/whatsapp-mcp",
    notes: "多端扫码配对，本机同步消息与媒体",
  },
  {
    id: "telegram",
    name: "Telegram",
    subtitle: "MTProto 个人号 MCP",
    transport: "mcp",
    packageName: "telegram-mcp",
    installed: false,
    enabled: false,
    connected: false,
    domain: null,
    installCommand: "npx -y telegram-mcp",
    notes: "MTProto 个人号协议，支持全部私聊与群聊历史检索",
  },
  {
    id: "slack",
    name: "Slack",
    subtitle: "工作区频道与讨论串 MCP",
    transport: "mcp",
    packageName: "@modelcontextprotocol/server-slack",
    installed: false,
    enabled: false,
    connected: false,
    domain: null,
    installCommand: "npx -y @modelcontextprotocol/server-slack",
    notes: "通过 MCP 检索 Slack 工作区频道、讨论串与历史消息",
  },
  {
    id: "discord",
    name: "Discord",
    subtitle: "社区服务器与频道消息 MCP",
    transport: "mcp",
    packageName: "discord-mcp",
    installed: false,
    enabled: false,
    connected: false,
    domain: null,
    installCommand: "npx -y discord-mcp",
    notes: "通过 MCP 连接 Discord 服务器频道与私信记录",
  },
];

function getTransportBadgeMeta(transport: ImPluginStatus["transport"]): {
  label: string;
  Icon: typeof Terminal;
} {
  if (transport === "cli") return { label: "官方 CLI", Icon: Terminal };
  if (transport === "local_db") return { label: "本机只读库", Icon: Database };
  return { label: "MCP 插件", Icon: Plug };
}

function ImPluginsPanel({
  initialPlugins,
  onMutated,
}: {
  initialPlugins?: ImPluginStatus[];
  onMutated: () => Promise<void>;
}) {
  const { locale, t } = useI18n();
  const isZh = locale === "zh-CN";

  const [plugins, setPlugins] = useState<ImPluginStatus[]>(() =>
    initialPlugins && initialPlugins.length > 0 ? initialPlugins : FALLBACK_IM_PLUGINS,
  );
  const [refreshing, setRefreshing] = useState(false);
  const [installingId, setInstallingId] = useState<ImPluginId | null>(null);
  const [togglingId, setTogglingId] = useState<ImPluginId | null>(null);
  const [feedbackById, setFeedbackById] = useState<Record<string, { tone: "ok" | "err"; text: string }>>({});
  const [editingAuthId, setEditingAuthId] = useState<ImPluginId | null>(null);
  const [authLabelDraft, setAuthLabelDraft] = useState("");
  const [savingAuthId, setSavingAuthId] = useState<ImPluginId | null>(null);

  const loadPlugins = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      const list = await desktopApi.fetchImPlugins();
      if (list.length > 0) {
        setPlugins(list);
      }
    } finally {
      if (!silent) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadPlugins(false);
  }, [loadPlugins]);

  const handleInstall = async (plugin: ImPluginStatus) => {
    if (installingId) return;
    setInstallingId(plugin.id);
    setFeedbackById((prev) => {
      const next = { ...prev };
      delete next[plugin.id];
      return next;
    });
    try {
      const res = await desktopApi.installImPlugin(plugin.id);
      if (res.plugin) {
        setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? res.plugin! : p)));
      }
      if (res.ok) {
        setFeedbackById((prev) => ({
          ...prev,
          [plugin.id]: {
            tone: "ok",
            text: res.output?.trim() ? `已安装：${res.output.trim().slice(0, 120)}` : "安装完成，现可开启使用",
          },
        }));
      } else {
        setFeedbackById((prev) => ({
          ...prev,
          [plugin.id]: {
            tone: "err",
            text: res.error || "安装未完成，可手动运行下方命令",
          },
        }));
      }
      await loadPlugins(true);
      await onMutated();
    } finally {
      setInstallingId(null);
    }
  };

  const handleToggle = async (plugin: ImPluginStatus, enabled: boolean) => {
    if (togglingId === plugin.id) return;
    setTogglingId(plugin.id);
    setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? { ...p, enabled } : p)));
    try {
      const res = await desktopApi.toggleImPlugin(plugin.id, enabled);
      if (res.plugin) {
        setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? res.plugin! : p)));
      }
      await onMutated();
    } finally {
      setTogglingId(null);
    }
  };

  const handleSaveAuth = async (plugin: ImPluginStatus, connected: boolean, customLabel?: string) => {
    setSavingAuthId(plugin.id);
    try {
      const cleanLabel = (customLabel ?? authLabelDraft).trim();
      const res = await desktopApi.updateImPluginAuth(plugin.id, {
        accountLabel: connected ? cleanLabel || plugin.accountLabel || "默认账号" : null,
        connected,
      });
      if (res.plugin) {
        setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? res.plugin! : p)));
      }
      setEditingAuthId(null);
      setAuthLabelDraft("");
      await onMutated();
    } finally {
      setSavingAuthId(null);
    }
  };

  const enabledCount = useMemo(() => plugins.filter((p) => p.enabled).length, [plugins]);
  const installedCount = useMemo(() => plugins.filter((p) => p.installed).length, [plugins]);

  return (
    <div className="mx-auto flex w-full max-w-[860px] flex-col gap-5 pt-2">
      {/* Top Status & Principle Strip */}
      <section
        className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-4 py-3"
        style={{
          background: "var(--bg-card)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
              按需安装独立消息插件
            </span>
            <span
              className="tp-tabular rounded-full px-2 py-0.5"
              style={{
                fontSize: 11,
                fontWeight: 400,
                background: "var(--bg-subtle)",
                color: "var(--ink-secondary)",
              }}
            >
              已安装 {installedCount} / {plugins.length} · 已启用 {enabledCount}
            </span>
          </div>
          <p className="m-0" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
            飞书与 Lark 采用官方 @larksuite/cli 独立域名驱动（不经 Composio），iMessage / 微信采用本机只读数据库，其余渠道按需安装 MCP。
          </p>
        </div>

        <Button size="xs" variant="secondary" disabled={refreshing} onClick={() => void loadPlugins(false)}>
          <RefreshCw size={12} className={refreshing ? "animate-spin" : ""} />
          <span>{refreshing ? "检测中…" : "重新检测"}</span>
        </Button>
      </section>

      {/* 8 Independent On-Demand IM Plugin Cards */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {plugins.map((plugin) => {
          const { label: transportLabel, Icon: TransportIcon } = getTransportBadgeMeta(plugin.transport);
          const isInstalling = installingId === plugin.id || Boolean(plugin.installing);
          const isToggling = togglingId === plugin.id;
          const isEditingAuth = editingAuthId === plugin.id;
          const isSavingAuth = savingAuthId === plugin.id;
          const cardFeedback = feedbackById[plugin.id];
          const isZeroInstall = plugin.id === "imessage";

          return (
            <div
              key={plugin.id}
              className="flex flex-col justify-between gap-3 rounded-[14px] p-4 transition-colors"
              style={{
                background: "var(--bg-elevated)",
                border: plugin.enabled
                  ? "0.5px solid var(--edge-strong)"
                  : "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex flex-col gap-2.5">
                {/* Header: Icon + Name + Toggle */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {plugin.id === "imessage" ? (
                      <div
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]"
                        style={{
                          background: "var(--bg-card)",
                          border: "0.5px solid var(--edge-hairline)",
                          color: "var(--ink-primary)",
                        }}
                      >
                        <MessageSquare size={16} strokeWidth={1.7} />
                      </div>
                    ) : (
                      <BrandLogo slug={plugin.id} name={plugin.name} size={36} iconSize={18} />
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className="truncate"
                          style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
                        >
                          {plugin.name}
                        </span>
                      </div>
                      <div
                        className="mt-0.5 truncate"
                        title={plugin.subtitle}
                        style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}
                      >
                        {plugin.subtitle}
                      </div>
                    </div>
                  </div>

                  <Switch
                    checked={plugin.enabled}
                    disabled={isToggling}
                    onChange={(next) => void handleToggle(plugin, next)}
                  />
                </div>

                {/* Badges Row: Transport + Domain + Install Status */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                    style={{
                      fontSize: 10.5,
                      fontWeight: 500,
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    <TransportIcon size={10.5} />
                    <span>{transportLabel}</span>
                  </span>

                  {plugin.domain ? (
                    <span
                      className="font-mono-code rounded-full px-2 py-0.5"
                      style={{
                        fontSize: 10.5,
                        fontWeight: 400,
                        background: "var(--bg-panel)",
                        border: "0.5px solid var(--edge-hairline)",
                        color: "var(--ink-tertiary)",
                      }}
                    >
                      --domain {plugin.domain}
                    </span>
                  ) : null}

                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                    style={{
                      fontSize: 10.5,
                      fontWeight: 500,
                      background: plugin.installed
                        ? "color-mix(in srgb, var(--status-online) 10%, transparent)"
                        : "var(--bg-panel)",
                      color: plugin.installed ? "var(--status-online)" : "var(--ink-muted)",
                    }}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{
                        background: plugin.installed ? "var(--status-online)" : "var(--edge-strong)",
                      }}
                    />
                    <span>
                      {plugin.installed
                        ? isZeroInstall
                          ? "零安装就绪"
                          : isZh
                            ? "已安装"
                            : t("studio.installed", "Installed")
                        : "未安装"}
                    </span>
                  </span>
                </div>

                {/* Notes & Command Hint */}
                {plugin.notes ? (
                  <p
                    className="m-0 line-clamp-2"
                    style={{ fontSize: 12, fontWeight: 400, lineHeight: 1.45, color: "var(--ink-tertiary)" }}
                  >
                    {plugin.notes}
                  </p>
                ) : null}

                {plugin.binaryPath || plugin.installCommand ? (
                  <div
                    className="font-mono-code truncate rounded-[8px] px-2.5 py-1.5"
                    title={plugin.binaryPath || plugin.installCommand}
                    style={{
                      fontSize: 11,
                      fontWeight: 400,
                      background: "var(--bg-panel)",
                      border: "0.5px solid var(--edge-hairline)",
                      color: "var(--ink-muted)",
                    }}
                  >
                    {plugin.installed && plugin.binaryPath ? plugin.binaryPath : plugin.installCommand}
                  </div>
                ) : null}

                {cardFeedback ? (
                  <div
                    className="rounded-[8px] px-2.5 py-1.5"
                    style={{
                      fontSize: 11.5,
                      fontWeight: 400,
                      background: "var(--bg-subtle)",
                      color: cardFeedback.tone === "err" ? "var(--status-danger)" : "var(--ink-secondary)",
                    }}
                  >
                    {cardFeedback.text}
                  </div>
                ) : null}
              </div>

              {/* Footer: Account / Connection Status + On-Demand Install Action */}
              <div
                className="flex flex-col gap-2 pt-2.5"
                style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{
                        background: plugin.connected ? "var(--status-online)" : "var(--ink-muted)",
                      }}
                    />
                    <span
                      className="truncate"
                      style={{
                        fontSize: 11.5,
                        fontWeight: 400,
                        color: plugin.connected ? "var(--ink-primary)" : "var(--ink-tertiary)",
                      }}
                    >
                      {plugin.connected
                        ? plugin.accountLabel
                          ? `${plugin.accountLabel} · 已连接`
                          : isZh
                            ? "已连接"
                            : t("studio.connected", "Connected")
                        : isZeroInstall
                          ? "本机 chat.db 只读"
                          : "未配置账号"}
                    </span>
                    <button
                      type="button"
                      aria-label={`配置 ${plugin.name} 账号`}
                      onClick={() => {
                        if (isEditingAuth) {
                          setEditingAuthId(null);
                        } else {
                          setEditingAuthId(plugin.id);
                          setAuthLabelDraft(plugin.accountLabel ?? "");
                        }
                      }}
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <Pencil size={10.5} />
                    </button>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {!plugin.installed && !isZeroInstall ? (
                      <Button
                        size="xs"
                        variant="primary"
                        disabled={isInstalling}
                        onClick={() => void handleInstall(plugin)}
                      >
                        {isInstalling ? (
                          <Loader2 size={11.5} className="animate-spin" />
                        ) : (
                          <Download size={11.5} />
                        )}
                        <span>
                          {isInstalling
                            ? isZh
                              ? "安装中…"
                              : t("studio.installing", "Installing...")
                            : isZh
                              ? "按需安装"
                              : t("studio.install", "Install")}
                        </span>
                      </Button>
                    ) : !isZeroInstall ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={isInstalling}
                        onClick={() => void handleInstall(plugin)}
                      >
                        {isInstalling ? <Loader2 size={11} className="animate-spin" /> : null}
                        <span>{isInstalling ? "检查中…" : "重新检查"}</span>
                      </Button>
                    ) : null}
                  </div>
                </div>

                {isEditingAuth ? (
                  <div
                    className="flex flex-wrap items-center gap-1.5 rounded-[10px] px-2.5 py-2"
                    style={{
                      background: "var(--bg-panel)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <input
                      autoFocus
                      type="text"
                      value={authLabelDraft}
                      disabled={isSavingAuth}
                      onChange={(e) => setAuthLabelDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleSaveAuth(plugin, true);
                        } else if (e.key === "Escape") {
                          setEditingAuthId(null);
                        }
                      }}
                      placeholder="账号标识（如：工作飞书 / 个人号）"
                      className="h-[26px] min-w-[120px] flex-1 rounded-[7px] px-2 text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    />
                    {plugin.connected ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={isSavingAuth}
                        onClick={() => void handleSaveAuth(plugin, false)}
                      >
                        断开
                      </Button>
                    ) : null}
                    <Button
                      size="xs"
                      variant="primary"
                      disabled={isSavingAuth}
                      onClick={() => void handleSaveAuth(plugin, true)}
                    >
                      {isSavingAuth ? "保存中…" : "标记已连接"}
                    </Button>
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface ShareConfirmationState {
  threadId: string;
  threadTitle: string;
  skillName: string;
}

export function StudioView() {
  const { snapshot, refreshSnapshot, openThread } = useAppState();
  const { locale, t } = useI18n();
  const isZh = locale === "zh-CN";
  const [tab, setTab] = useState<StudioTab>("apps");

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState<SkillItem | null>(null);
  const [initialCategory, setInitialCategory] = useState<string | null>(null);

  const [shareSkill, setShareSkill] = useState<SkillItem | null>(null);
  const [shareThreadId, setShareThreadId] = useState<string>("");
  const [shareQuery, setShareQuery] = useState<string>("");
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [shareConfirmed, setShareConfirmed] = useState<ShareConfirmationState | null>(null);
  const [inlineNotice, setInlineNotice] = useState<ShareConfirmationState | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const existingCategories = useMemo(
    () =>
      deriveThinkingCategories(
        snapshot.skills ?? [],
        snapshot.thinkingPresets ?? [],
        snapshot.customThinkingCategories ?? [],
      ),
    [snapshot.skills, snapshot.thinkingPresets, snapshot.customThinkingCategories],
  );

  const shareTargets = useMemo(() => {
    return snapshot.threads
      .filter((t) => t.kind === "friend_dm" || t.kind === "group")
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0);
      });
  }, [snapshot.threads]);

  const filteredShareTargets = useMemo(() => {
    const q = shareQuery.trim().toLowerCase();
    if (!q) return shareTargets;
    return shareTargets.filter((t) => {
      const kindText = t.kind === "group" ? "群聊 group" : "好友 私聊 dm";
      return (
        t.title.toLowerCase().includes(q) ||
        (t.subtitle ?? "").toLowerCase().includes(q) ||
        (t.projectName ?? "").toLowerCase().includes(q) ||
        kindText.includes(q)
      );
    });
  }, [shareTargets, shareQuery]);

  const effectiveShareThreadId = useMemo(() => {
    if (shareThreadId && shareTargets.some((t) => t.id === shareThreadId)) {
      return shareThreadId;
    }
    return filteredShareTargets[0]?.id ?? shareTargets[0]?.id ?? "";
  }, [shareThreadId, shareTargets, filteredShareTargets]);

  const openShareModal = (skill: SkillItem) => {
    setShareSkill(skill);
    setShareQuery("");
    setShareError(null);
    setShareConfirmed(null);
    setShareThreadId(shareTargets[0]?.id ?? "");
  };

  const closeShareModal = () => {
    if (sharing) return;
    setShareSkill(null);
    setShareError(null);
    setShareConfirmed(null);
  };

  const handleConfirmShare = async () => {
    const tid = effectiveShareThreadId;
    if (!shareSkill || !tid || sharing) return;
    const targetThread = shareTargets.find((t) => t.id === tid);
    const targetTitle = targetThread?.title || "目标会话";
    const cleanSkillName = formatSkillDisplayName(shareSkill.name);

    setSharing(true);
    setShareError(null);
    try {
      const res = await desktopApi.shareSkillToThread(shareSkill.id, tid);
      if (!res.ok) {
        setShareError(res.error || "发送技能卡片失败，请稍后重试");
        return;
      }
      await refreshSnapshot();
      const confirmed: ShareConfirmationState = {
        threadId: tid,
        threadTitle: targetTitle,
        skillName: cleanSkillName,
      };
      setShareConfirmed(confirmed);
      setInlineNotice(confirmed);
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
      noticeTimerRef.current = window.setTimeout(() => {
        setInlineNotice(null);
      }, 6500);
    } finally {
      setSharing(false);
    }
  };

  const handleOpenCreateSkill = (category: string | null = null) => {
    setEditingSkill(null);
    setInitialCategory(category ? normalizeThinkingCategory(category) || null : null);
    setEditorOpen(true);
  };

  const handleOpenEditSkill = (skill: SkillItem) => {
    setEditingSkill({
      ...skill,
      name: formatSkillDisplayName(skill.name),
      description: formatSkillDescription(skill.description),
      category: normalizeThinkingCategory(skill.category) || null,
    });
    setInitialCategory(null);
    setEditorOpen(true);
  };

  const shareSkillDisplayName = shareSkill ? formatSkillDisplayName(shareSkill.name) : "";
  const shareSkillDisplayDesc = shareSkill ? formatSkillDescription(shareSkill.description) : "";
  const shareSkillCategory = shareSkill ? normalizeThinkingCategory(shareSkill.category) : "";

  return (
    <div className="flex h-full w-full flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <header className="app-drag-region shrink-0 px-8 pt-7 pb-3">
        <div className="mx-auto flex w-full max-w-[880px] flex-col">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="tp-title" style={{ fontSize: 22, fontWeight: 500, lineHeight: 1.2 }}>
                连接应用与技能
              </h1>
              <p className="mt-1.5" style={{ fontSize: 13, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                连接常用外部应用与本地服务，一页配置思考模块方案与自适应技能。
              </p>
            </div>

            {inlineNotice ? (
              <div
                className="app-no-drag inline-flex items-center gap-2 rounded-full px-3 py-1.5"
                style={{
                  background: "var(--bg-card)",
                  border: "0.5px solid var(--edge-hairline)",
                  fontSize: 12,
                  fontWeight: 400,
                  color: "var(--ink-primary)",
                }}
              >
                <Check size={13} style={{ color: "var(--status-online)" }} className="shrink-0" />
                <span>已发送到 {inlineNotice.threadTitle}，好友可直接一键安装</span>
                <button
                  type="button"
                  onClick={() => {
                    const targetId = inlineNotice.threadId;
                    setInlineNotice(null);
                    openThread(targetId);
                  }}
                  className="tp-press inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    fontSize: 11.5,
                    fontWeight: 500,
                    color: "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <span>查看会话</span>
                  <ArrowUpRight size={11} />
                </button>
                <button
                  type="button"
                  aria-label="关闭提示"
                  onClick={() => setInlineNotice(null)}
                  className="inline-flex h-4 w-4 items-center justify-center rounded-full hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--ink-muted)" }}
                >
                  <X size={11} />
                </button>
              </div>
            ) : null}
          </div>

          <div
            className="app-no-drag mt-5 flex items-center gap-6"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            {(
              [
                ["apps", isZh ? "连接应用" : t("studio.apps", "Connected Apps")],
                ["im_plugins", isZh ? "消息插件" : t("studio.im_plugins", "IM Plugins")],
                ["thinking", `${isZh ? "思考与技能" : t("studio.skills", "Skills")} (${snapshot.skills.length})`],
                ["export", isZh ? "导出配置" : "Export"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setTab(val)}
                className={`tp-tab${tab === val ? " tp-is-active" : ""}`}
                style={{ fontWeight: tab === val ? 500 : 400 }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="w-full flex-1 overflow-y-auto px-8 pb-12">
        <div className="mx-auto w-full max-w-[880px]">
          {tab === "apps" ? <ConnectAppsPanel /> : null}

          {tab === "im_plugins" ? (
            <ImPluginsPanel
              initialPlugins={snapshot.imPlugins}
              onMutated={refreshSnapshot}
            />
          ) : null}

          {tab === "thinking" ? (
            <ThinkingModulesPanel
              onEditSkill={handleOpenEditSkill}
              onOpenAdvancedCreate={(category) => handleOpenCreateSkill(category ?? null)}
              canShare
              onShareSkill={openShareModal}
            />
          ) : null}

          {tab === "export" ? <SelectiveExportPanel /> : null}
        </div>
      </div>

      <SkillEditorModal
        open={editorOpen}
        skill={editingSkill}
        initialCategory={initialCategory}
        existingCategories={existingCategories}
        onClose={() => setEditorOpen(false)}
        onSaved={refreshSnapshot}
      />

      <Modal
        open={Boolean(shareSkill)}
        onClose={closeShareModal}
        title={`分享技能「${shareSkillDisplayName}」`}
        subtitle="发送到好友私聊或群聊，对方点卡片即可一键安装。"
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            {shareConfirmed ? (
              <Button
                variant="ghost"
                onClick={() => {
                  const tid = shareConfirmed.threadId;
                  setShareSkill(null);
                  setShareConfirmed(null);
                  openThread(tid);
                }}
              >
                <span>前往会话</span>
                <ArrowUpRight size={13} />
              </Button>
            ) : (
              <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                共 {shareTargets.length} 个好友与群聊会话
              </span>
            )}

            <div className="flex items-center gap-2">
              <Button variant="ghost" disabled={sharing} onClick={closeShareModal}>
                {shareConfirmed ? "完成" : "取消"}
              </Button>
              <Button
                variant="primary"
                disabled={sharing || !effectiveShareThreadId}
                onClick={() => void handleConfirmShare()}
              >
                {sharing ? <Loader2 size={13} className="animate-spin" /> : <Share2 size={13} />}
                <span>{sharing ? "发送中…" : "发送技能卡片"}</span>
              </Button>
            </div>
          </div>
        }
      >
        <div className="flex flex-col gap-3.5">
          {/* Compact Skill Preview Card */}
          {shareSkill ? (
            <div
              className="flex flex-col gap-1 rounded-[12px] px-3.5 py-2.5"
              style={{
                background: "var(--bg-panel)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                  {shareSkillDisplayName}
                </span>
                <span
                  className="font-mono-code rounded-full px-1.5 py-0.5"
                  style={{
                    fontSize: 10,
                    fontWeight: 400,
                    background: "var(--bg-card)",
                    border: "0.5px solid var(--edge-hairline)",
                    color: "var(--ink-muted)",
                  }}
                >
                  v{shareSkill.version || "1.0.0"}
                </span>
                {shareSkillCategory ? (
                  <span
                    className="rounded-full px-2 py-0.5"
                    style={{
                      fontSize: 10.5,
                      fontWeight: 400,
                      background: "var(--bg-card)",
                      border: "0.5px solid var(--edge-hairline)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    {shareSkillCategory}
                  </span>
                ) : null}
              </div>
              {shareSkillDisplayDesc ? (
                <p
                  className="m-0 line-clamp-2"
                  style={{ fontSize: 12, fontWeight: 400, lineHeight: 1.45, color: "var(--ink-tertiary)" }}
                >
                  {shareSkillDisplayDesc}
                </p>
              ) : null}
            </div>
          ) : null}

          {/* Search Input */}
          <div className="relative flex items-center">
            <Search
              size={13}
              className="pointer-events-none absolute left-3"
              style={{ color: "var(--ink-muted)" }}
            />
            <input
              type="text"
              autoFocus
              value={shareQuery}
              onChange={(e) => setShareQuery(e.target.value)}
              placeholder="搜索好友或群聊…"
              className="tp-input w-full"
              style={{ height: 32, paddingLeft: 30, paddingRight: shareQuery ? 28 : 10, fontSize: 12.5 }}
            />
            {shareQuery ? (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setShareQuery("")}
                className="absolute right-2.5 inline-flex h-4 w-4 items-center justify-center rounded-full"
                style={{ color: "var(--ink-muted)" }}
              >
                <X size={12} />
              </button>
            ) : null}
          </div>

          {/* DM Friends & Groups Thread Picker */}
          <div
            className="flex max-h-[248px] flex-col divide-y overflow-y-auto rounded-[12px]"
            style={{
              background: "var(--bg-card)",
              border: "0.5px solid var(--edge-hairline)",
              borderColor: "var(--edge-hairline)",
            }}
          >
            {filteredShareTargets.length === 0 ? (
              <div
                className="flex flex-col items-center justify-center gap-1 py-8 text-center"
                style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}
              >
                <span>
                  {shareTargets.length === 0
                    ? "暂无可分享的好友私聊或群聊，可先添加好友或创建群聊"
                    : "没有匹配的好友或群聊"}
                </span>
              </div>
            ) : (
              filteredShareTargets.map((thread) => {
                const selected = effectiveShareThreadId === thread.id;
                const isGroup = thread.kind === "group";
                return (
                  <button
                    key={thread.id}
                    type="button"
                    onClick={() => {
                      setShareThreadId(thread.id);
                      setShareError(null);
                    }}
                    className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      background: selected ? "var(--bg-subtle)" : "transparent",
                      borderColor: "var(--edge-hairline)",
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px]"
                        style={{
                          background: selected ? "var(--ink-primary)" : "var(--bg-elevated)",
                          color: selected ? "var(--bg-canvas)" : "var(--ink-secondary)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        {isGroup ? <Users size={13.5} /> : <User size={13.5} />}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="truncate"
                            style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
                          >
                            {thread.title}
                          </span>
                          <span
                            className="shrink-0 rounded-full px-1.5 py-0.5"
                            style={{
                              fontSize: 10,
                              fontWeight: 400,
                              lineHeight: 1.1,
                              background: "var(--bg-elevated)",
                              border: "0.5px solid var(--edge-hairline)",
                              color: "var(--ink-tertiary)",
                            }}
                          >
                            {isGroup ? "群聊" : "好友"}
                          </span>
                        </div>
                        {thread.projectName || thread.subtitle ? (
                          <div
                            className="mt-0.5 truncate"
                            style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
                          >
                            {[thread.projectName, thread.subtitle].filter(Boolean).join(" · ")}
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <span
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
                      style={{
                        background: selected ? "var(--ink-primary)" : "transparent",
                        color: selected ? "var(--bg-canvas)" : "transparent",
                        border: selected
                          ? "0.5px solid var(--ink-primary)"
                          : "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <Check size={11} strokeWidth={2.4} />
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {/* Inline Error */}
          {shareError ? (
            <div
              className="rounded-[10px] px-3 py-2"
              style={{
                background: "color-mix(in srgb, var(--status-danger) 8%, transparent)",
                border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                fontSize: 12,
                fontWeight: 400,
                color: "var(--status-danger)",
              }}
            >
              {shareError}
            </div>
          ) : null}

          {/* Inline Confirmation */}
          {shareConfirmed ? (
            <div
              className="flex items-center gap-2 rounded-[10px] px-3 py-2"
              style={{
                background: "color-mix(in srgb, var(--status-online) 10%, transparent)",
                border: "0.5px solid color-mix(in srgb, var(--status-online) 30%, transparent)",
                fontSize: 12,
                fontWeight: 400,
                color: "var(--ink-primary)",
              }}
            >
              <Check size={13} style={{ color: "var(--status-online)" }} className="shrink-0" />
              <span>已发送到 {shareConfirmed.threadTitle}，好友可直接一键安装</span>
            </div>
          ) : null}
        </div>
      </Modal>
    </div>
  );
}
