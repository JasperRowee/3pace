import React, { useEffect, useMemo, useState } from "react";
import {
  encodeLivingAvatarSpec,
  parseLivingAvatarSpec,
  type Bot,
  type EngineAccountStatus,
  type Friend,
  type Group,
  type Project,
  type UsageHeatmapDay,
} from "@3pace/shared";
import { BotAvatar, LivingAvatarEditor, PersonAvatar } from "@3pace/ui";
import {
  Check,
  ChevronRight,
  Copy,
  FileText,
  FolderKanban,
  Hash,
  MessageSquare,
  Palette,
  Tag,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { resolveAuthedMediaUrl, type MobileApiClient } from "../api.ts";
import { BrandLogoIcon, brandDisplayName, engineToBrand } from "../lib/brandModels.tsx";
import { MobileThreePaceActivitySection } from "./MobileThreePaceActivitySection.tsx";

export interface MobileBotProfileSheetProps {
  bot: Bot;
  api: MobileApiClient;
  ownerName?: string;
  isPersonalAssistant?: boolean;
  projects?: Project[];
  groups?: Group[];
  onOpenThread?: (threadId: string) => void;
  onDeleteBot?: (botId: string) => Promise<void> | void;
  onClose: () => void;
}

export function MobileBotProfileSheet({
  bot,
  api,
  ownerName,
  isPersonalAssistant = false,
  projects = [],
  groups = [],
  onOpenThread,
  onDeleteBot,
  onClose,
}: MobileBotProfileSheetProps) {
  const isOwner = bot.isRemoteFriendBot !== true;
  const botExt = bot as Bot & { kind?: string; isPersonalAssistant?: boolean };
  const isProtectedAssistant = Boolean(
    isPersonalAssistant || botExt.kind === "assistant" || botExt.isPersonalAssistant,
  );
  const canDeleteBot = isOwner && !isProtectedAssistant;

  const joinedGroups = useMemo(
    () => groups.filter((g) => !g.removedByPeer && (g.memberBotIds ?? []).includes(bot.id)),
    [groups, bot.id],
  );
  const joinedProjects = useMemo(
    () =>
      projects.filter(
        (p) =>
          p.id === bot.exclusiveProjectId ||
          (p.botIds ?? []).includes(bot.id) ||
          (p.memberBotIds ?? []).includes(bot.id) ||
          joinedGroups.some((g) => g.projectId === p.id),
      ),
    [projects, bot.id, bot.exclusiveProjectId, joinedGroups],
  );
  const projectNameById = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  );

  const initialSpec = useMemo(
    () => parseLivingAvatarSpec(bot.avatarShape, bot.avatarColor, bot.id),
    [bot.avatarShape, bot.avatarColor, bot.id],
  );
  const [draftAvatarShape, setDraftAvatarShape] = useState<string>(() =>
    encodeLivingAvatarSpec({
      shape: initialSpec.shape,
      pattern: initialSpec.pattern,
      glasses: initialSpec.glasses,
    }),
  );
  const [draftAvatarColor, setDraftAvatarColor] = useState<string>(initialSpec.paletteId);
  const [avatarEditorOpen, setAvatarEditorOpen] = useState(false);
  const [savingAvatar, setSavingAvatar] = useState(false);

  const [agentsDraft, setAgentsDraft] = useState(bot.systemPrompt ?? "");
  const [savingAgents, setSavingAgents] = useState(false);
  const [savedAgentsToast, setSavedAgentsToast] = useState(false);

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const spec = parseLivingAvatarSpec(bot.avatarShape, bot.avatarColor, bot.id);
    setDraftAvatarShape(
      encodeLivingAvatarSpec({
        shape: spec.shape,
        pattern: spec.pattern,
        glasses: spec.glasses,
      }),
    );
    setDraftAvatarColor(spec.paletteId);
    setAgentsDraft(bot.systemPrompt ?? "");
    setAvatarEditorOpen(false);
    setConfirmDelete(false);
  }, [bot.id, bot.avatarShape, bot.avatarColor, bot.systemPrompt]);

  const previewBot: Bot = useMemo(
    () => ({
      ...bot,
      avatarShape: draftAvatarShape || bot.avatarShape,
      avatarColor: draftAvatarColor || bot.avatarColor,
    }),
    [bot, draftAvatarShape, draftAvatarColor],
  );

  const brand = bot.engine ? engineToBrand(bot.engine) : null;
  const platformLabel = brand ? brandDisplayName(brand) : bot.engine || "AI";
  const modelLabel = bot.model?.trim() && !/^gpt-6\.2/i.test(bot.model) ? bot.model.trim() : platformLabel;

  const handleSaveAvatar = async () => {
    if (!isOwner || savingAvatar) return;
    setSavingAvatar(true);
    try {
      const ok = await api.updateBotAppearance(bot.id, {
        avatarShape: draftAvatarShape,
        avatarColor: draftAvatarColor,
        avatarUrl: null,
        avatarCrop: "mascot",
      });
      if (ok) {
        setAvatarEditorOpen(false);
      }
    } finally {
      setSavingAvatar(false);
    }
  };

  const handleSaveAgents = async () => {
    if (!isOwner || savingAgents) return;
    setSavingAgents(true);
    try {
      const ok = await api.updateBotSystemPrompt(bot.id, agentsDraft);
      if (ok) {
        setSavedAgentsToast(true);
        window.setTimeout(() => setSavedAgentsToast(false), 1800);
      }
    } finally {
      setSavingAgents(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!canDeleteBot || deleting) return;
    setDeleting(true);
    try {
      if (onDeleteBot) {
        await onDeleteBot(bot.id);
      } else {
        await api.deleteBot(bot.id);
      }
      onClose();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      className="tp-sheet-backdrop"
      onClick={onClose}
      style={{ zIndex: 120 }}
    >
      <div
        className="tp-sheet"
        onClick={(e) => e.stopPropagation()}
        style={{ maxHeight: "88vh", display: "flex", flexDirection: "column" }}
      >
        <div className="tp-sheet-handle" />

        {/* Close Button */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "4px 16px 8px",
          }}
        >
          <span
            style={{
              fontSize: 11.5,
              fontWeight: 550,
              padding: "3px 9px",
              borderRadius: 999,
              background: isOwner ? "var(--m-subtle)" : "rgba(59, 130, 246, 0.1)",
              color: isOwner ? "var(--m-ink-2)" : "#2563EB",
              border: "0.5px solid var(--m-hairline)",
            }}
          >
            {isOwner
              ? ownerName
                ? `我的 AI · ${ownerName}`
                : "我的 AI"
              : `好友的 AI · ${bot.ownerName || "远程成员"}`}
          </span>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="tp-tap"
            style={{
              width: 30,
              minWidth: 30,
              height: 30,
              minHeight: 30,
              borderRadius: 999,
              border: "none",
              background: "var(--m-subtle)",
              color: "var(--m-ink-2)",
            }}
          >
            <X size={15} />
          </button>
        </div>

        {/* Scrollable Content */}
        <div
          className="tp-scroll-y"
          style={{
            padding: "10px 16px calc(20px + env(safe-area-inset-bottom, 0px))",
            background: "var(--m-cool-canvas)",
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          {/* 1. Living Avatar Hero */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              textAlign: "center",
              padding: "14px 14px 16px",
              borderRadius: 18,
              background: "var(--m-surface)",
              border: "0.5px solid rgba(15, 23, 42, 0.08)",
              gap: 8,
            }}
          >
            <BotAvatar bot={previewBot} size={72} showBusyDot />
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 3 }}>
              <div style={{ fontSize: 18, fontWeight: 620, color: "var(--m-ink)", letterSpacing: "-0.02em" }}>
                {bot.name}
              </div>
              {bot.title && (
                <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", maxWidth: 280 }}>
                  {bot.title}
                </div>
              )}
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  marginTop: 2,
                  padding: "3px 9px",
                  borderRadius: 999,
                  background: "var(--m-surface)",
                  border: "0.5px solid rgba(15, 23, 42, 0.08)",
                  fontSize: 11,
                  fontWeight: 500,
                  color: "var(--m-ink-2)",
                }}
              >
                {brand && <BrandLogoIcon brand={brand} size={12} />}
                <span>{modelLabel}</span>
              </div>
            </div>

            <div
              style={{
                marginTop: 4,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 8,
                flexWrap: "wrap",
                width: "100%",
              }}
            >
              {onOpenThread && bot.dmThreadId && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenThread(bot.dmThreadId);
                  }}
                  className="tp-tap"
                  style={{
                    height: 36,
                    minHeight: 36,
                    padding: "0 18px",
                    borderRadius: 999,
                    border: "none",
                    background: "var(--m-capsule-bg)",
                    color: "var(--m-capsule-ink)",
                    fontSize: 13,
                    fontWeight: 550,
                    gap: 6,
                  }}
                >
                  <MessageSquare size={14} />
                  <span>发消息</span>
                </button>
              )}

              {canDeleteBot && !confirmDelete && (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="tp-tap"
                  style={{
                    height: 36,
                    minHeight: 36,
                    padding: "0 14px",
                    borderRadius: 999,
                    border: "0.5px solid rgba(220, 38, 38, 0.28)",
                    background: "var(--m-surface)",
                    color: "#DC2626",
                    fontSize: 12.5,
                    fontWeight: 550,
                    gap: 5,
                  }}
                >
                  <Trash2 size={13} />
                  <span>删除这个 AI</span>
                </button>
              )}
            </div>

            {canDeleteBot && confirmDelete && (
              <div
                style={{
                  width: "100%",
                  marginTop: 4,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "9px 11px",
                  borderRadius: 12,
                  background: "rgba(220, 38, 38, 0.06)",
                  border: "0.5px solid rgba(220, 38, 38, 0.28)",
                }}
              >
                <span style={{ flex: 1, fontSize: 12.5, color: "#DC2626", fontWeight: 550, textAlign: "left" }}>
                  确认删除 {bot.name}？
                </span>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  style={{
                    height: 28,
                    padding: "0 11px",
                    borderRadius: 999,
                    border: "0.5px solid rgba(15, 23, 42, 0.08)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink-2)",
                    fontSize: 12,
                    cursor: "pointer",
                  }}
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => void handleConfirmDelete()}
                  style={{
                    height: 28,
                    padding: "0 11px",
                    borderRadius: 999,
                    border: "none",
                    background: "#DC2626",
                    color: "#FFFFFF",
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: deleting ? "wait" : "pointer",
                  }}
                >
                  {deleting ? "删除中…" : "确认删除"}
                </button>
              </div>
            )}
          </div>

          {/* 2. 3pace Token Activity & Model Usage Share (per-bot) */}
          <MobileThreePaceActivitySection
            api={api}
            botId={bot.id}
            activityTitle="3pace Token 活跃度"
            modelsTitle="模型用量占比"
          />

          {/* 2.5. Projects & Groups Affiliation */}
          <section
            style={{
              borderRadius: 16,
              background: "var(--m-surface)",
              border: "0.5px solid rgba(15, 23, 42, 0.08)",
              padding: 14,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <FolderKanban size={14} style={{ color: "var(--m-ink-2)" }} />
              <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--m-ink)" }}>
                所在项目与群聊
              </span>
            </div>

            {joinedProjects.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {joinedProjects.map((proj) => (
                  <span
                    key={proj.id}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      padding: "4px 10px",
                      borderRadius: 999,
                      background: "var(--m-subtle)",
                      border: "0.5px solid var(--m-hairline)",
                      fontSize: 11.5,
                      fontWeight: 500,
                      color: "var(--m-ink-2)",
                    }}
                  >
                    <FolderKanban size={11} />
                    <span>{proj.name}</span>
                  </span>
                ))}
              </div>
            )}

            {joinedGroups.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {joinedGroups.map((grp) => {
                  const projName = grp.projectId ? projectNameById.get(grp.projectId) : null;
                  return (
                    <button
                      key={grp.id}
                      type="button"
                      onClick={() => {
                        if (!onOpenThread) return;
                        onClose();
                        onOpenThread(grp.threadId);
                      }}
                      className="tp-tap"
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "center",
                        gap: 10,
                        padding: "9px 11px",
                        borderRadius: 12,
                        border: "0.5px solid var(--m-hairline)",
                        background: "var(--m-canvas)",
                        textAlign: "left",
                        cursor: onOpenThread ? "pointer" : "default",
                      }}
                    >
                      <Hash size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 550,
                            color: "var(--m-ink)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {grp.name}
                        </div>
                        {projName && (
                          <div
                            style={{
                              fontSize: 11,
                              color: "var(--m-ink-3)",
                              marginTop: 1,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            项目 · {projName}
                          </div>
                        )}
                      </div>
                      {onOpenThread && (
                        <ChevronRight size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                      )}
                    </button>
                  );
                })}
              </div>
            ) : joinedProjects.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--m-ink-3)" }}>
                暂未加入任何项目或群聊
              </div>
            ) : null}
          </section>

          {/* 3. Owner-only: AGENTS.md Editor */}
          {isOwner && (
            <section
              style={{
                borderRadius: 16,
                background: "var(--m-surface)",
                border: "0.5px solid rgba(15, 23, 42, 0.08)",
                padding: 14,
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <FileText size={14} style={{ color: "var(--m-ink-2)" }} />
                  <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--m-ink)" }}>AGENTS.md</span>
                </div>
                <button
                  type="button"
                  disabled={savingAgents}
                  onClick={() => void handleSaveAgents()}
                  style={{
                    height: 28,
                    padding: "0 12px",
                    borderRadius: 999,
                    border: "none",
                    background: savedAgentsToast ? "#16A34A" : "var(--m-capsule-bg)",
                    color: "#FFFFFF",
                    fontSize: 11.5,
                    fontWeight: 550,
                    cursor: savingAgents ? "wait" : "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  {savedAgentsToast ? <Check size={12} /> : null}
                  <span>{savingAgents ? "保存中…" : savedAgentsToast ? "已保存" : "保存"}</span>
                </button>
              </div>
              <textarea
                value={agentsDraft}
                onChange={(e) => setAgentsDraft(e.target.value)}
                rows={5}
                placeholder="定义该 AI 的角色设定、工作习惯与边界规则（AGENTS.md）…"
                style={{
                  width: "100%",
                  borderRadius: 12,
                  border: "1px solid var(--m-border)",
                  background: "var(--m-canvas)",
                  color: "var(--m-ink)",
                  fontSize: 12.5,
                  lineHeight: 1.55,
                  padding: "10px 11px",
                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                  resize: "vertical",
                  outline: "none",
                  boxSizing: "border-box",
                }}
              />
            </section>
          )}

          {/* 4. Owner-only: LivingAvatarEditor compact */}
          {isOwner && (
            <section
              style={{
                borderRadius: 16,
                background: "var(--m-surface)",
                border: "0.5px solid rgba(15, 23, 42, 0.08)",
                padding: 14,
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <Palette size={14} style={{ color: "var(--m-ink-2)" }} />
                  <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--m-ink)" }}>形象外观</span>
                </div>
                <button
                  type="button"
                  onClick={() => setAvatarEditorOpen((v) => !v)}
                  style={{
                    height: 28,
                    padding: "0 11px",
                    borderRadius: 999,
                    border: "1px solid var(--m-border)",
                    background: "var(--m-canvas)",
                    color: "var(--m-ink-2)",
                    fontSize: 11.5,
                    fontWeight: 550,
                    cursor: "pointer",
                  }}
                >
                  {avatarEditorOpen ? "收起" : "编辑形象"}
                </button>
              </div>

              {avatarEditorOpen && (
                <>
                  <LivingAvatarEditor
                    seed={bot.id}
                    name={bot.name}
                    shape={draftAvatarShape}
                    color={draftAvatarColor}
                    compact
                    onChangeShape={setDraftAvatarShape}
                    onChangeColor={setDraftAvatarColor}
                  />
                  <button
                    type="button"
                    disabled={savingAvatar}
                    onClick={() => void handleSaveAvatar()}
                    style={{
                      width: "100%",
                      height: 38,
                      borderRadius: 12,
                      border: "none",
                      background: "var(--m-capsule-bg)",
                      color: "var(--m-capsule-ink)",
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: savingAvatar ? "wait" : "pointer",
                    }}
                  >
                    {savingAvatar ? "正在保存形象…" : "保存形象"}
                  </button>
                </>
              )}
            </section>
          )}

        </div>
      </div>
    </div>
  );
}

type FriendExt = Friend & {
  bio?: string;
  removedByPeer?: boolean;
  usageHeatmap?: {
    series?: UsageHeatmapDay[];
    activeDays?: number;
    effectiveTokens?: number;
    totalTokens?: number;
    modelShares?: Array<{ model: string; pct?: number; sharePct?: number; tokens?: number; turns?: number }>;
  } | null;
};

function truncateNodeId(id: string): string {
  if (id.length <= 32) return id;
  return `${id.slice(0, 18)}…${id.slice(-10)}`;
}

export interface MobileFriendProfileSheetProps {
  friend: Friend;
  api: MobileApiClient;
  groups?: Group[];
  /** @deprecated No longer displayed on friend card; kept optional for caller compatibility */
  engines?: EngineAccountStatus[];
  onOpenThread?: (threadId: string) => void;
  onClose: () => void;
}

export function MobileFriendProfileSheet({
  friend,
  api,
  groups = [],
  onOpenThread,
  onClose,
}: MobileFriendProfileSheetProps) {
  const [copied, setCopied] = useState(false);
  const friendExt = friend as FriendExt;
  const isRemoved = Boolean(friendExt.removedByPeer || (friendExt.status as string) === "removed");
  const sharedGroupCount = useMemo(
    () => groups.filter((g) => (g.memberFriendIds ?? []).includes(friend.id)).length,
    [groups, friend.id],
  );

  const handleCopyNode = async () => {
    if (!friendExt.irohNodeId) return;
    try {
      await navigator.clipboard.writeText(friendExt.irohNodeId);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="tp-sheet-backdrop" onClick={onClose} style={{ zIndex: 120 }}>
      <div
        className="tp-sheet"
        onClick={(e) => e.stopPropagation()}
        style={{ maxHeight: "86vh", display: "flex", flexDirection: "column" }}
      >
        <div className="tp-sheet-handle" />
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "4px 16px 8px",
          }}
        >
          <span style={{ fontSize: 14, fontWeight: 600, color: "var(--m-ink)" }}>好友名片</span>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="tp-tap"
            style={{
              width: 30,
              minWidth: 30,
              height: 30,
              minHeight: 30,
              borderRadius: 999,
              border: "none",
              background: "var(--m-subtle)",
              color: "var(--m-ink-2)",
            }}
          >
            <X size={15} />
          </button>
        </div>

        <div
          className="tp-scroll-y"
          style={{
            padding: "10px 16px calc(20px + env(safe-area-inset-bottom, 0px))",
            background: "var(--m-cool-canvas)",
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          {/* 1. Identity Header (aligned with Desktop ProfileModal) */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 14,
              padding: 16,
              borderRadius: 16,
              background: "var(--m-surface)",
              border: "0.5px solid rgba(15, 23, 42, 0.08)",
            }}
          >
            <PersonAvatar
              name={friendExt.name}
              avatarUrl={resolveAuthedMediaUrl(friendExt.avatarUrl, api.baseUrl)}
              size={60}
            />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span
                  style={{
                    fontSize: 17,
                    fontWeight: 600,
                    color: "var(--m-ink)",
                    letterSpacing: "-0.015em",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {friendExt.name}
                </span>
                <span
                  title={friendExt.status === "online" ? "在线" : "离线"}
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 999,
                    flexShrink: 0,
                    background:
                      friendExt.status === "online" ? "var(--status-online, #22C55E)" : "var(--m-border)",
                  }}
                />
              </div>
              <p
                style={{
                  margin: "4px 0 0",
                  fontSize: 12.5,
                  lineHeight: 1.5,
                  color: friendExt.bio ? "var(--m-ink-2)" : "var(--m-ink-3)",
                }}
              >
                {friendExt.bio || "对方暂未填写简介"}
              </p>

              {/* Compact Friend Meta: 备注 & 共同群聊数 */}
              <div style={{ marginTop: 8, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                {friendExt.note ? (
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      borderRadius: 999,
                      padding: "2px 8px",
                      fontSize: 11,
                      background: "var(--m-subtle)",
                      border: "0.5px solid var(--m-hairline)",
                      color: "var(--m-ink-2)",
                    }}
                  >
                    <Tag size={10.5} style={{ color: "var(--m-ink-3)" }} />
                    <span>备注：{friendExt.note}</span>
                  </span>
                ) : null}
                <span
                  className="tp-tabular"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    borderRadius: 999,
                    padding: "2px 8px",
                    fontSize: 11,
                    background: "var(--m-subtle)",
                    border: "0.5px solid var(--m-hairline)",
                    color: "var(--m-ink-2)",
                  }}
                >
                  <Users size={10.5} style={{ color: "var(--m-ink-3)" }} />
                  <span>共同群聊 {sharedGroupCount} 个</span>
                </span>
              </div>
            </div>
          </div>

          {/* 2. Node ID */}
          {friendExt.irohNodeId ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                padding: "10px 14px",
                borderRadius: 16,
                background: "var(--m-surface)",
                border: "0.5px solid rgba(15, 23, 42, 0.08)",
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>节点 ID</div>
                <div
                  style={{
                    fontSize: 12,
                    color: "var(--m-ink)",
                    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    marginTop: 2,
                  }}
                  title={friendExt.irohNodeId}
                >
                  {truncateNodeId(friendExt.irohNodeId)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyNode()}
                className="tp-tap"
                style={{
                  height: 28,
                  minHeight: 28,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-canvas)",
                  color: "var(--m-ink)",
                  fontSize: 11.5,
                  fontWeight: 550,
                  gap: 4,
                  flexShrink: 0,
                }}
              >
                {copied ? <Check size={12} /> : <Copy size={12} />}
                <span>{copied ? "已复制" : "复制"}</span>
              </button>
            </div>
          ) : null}

          {/* 3 & 4. 3pace Token Activity & Model Usage Share (only if shared by peer) */}
          {friendExt.usageHeatmap ? (
            <MobileThreePaceActivitySection
              skipLocalFetch
              externalData={friendExt.usageHeatmap}
              activityTitle="3pace Token 活跃度"
              modelsTitle="模型用量占比"
            />
          ) : null}

          {/* Primary Action: Send Message */}
          {onOpenThread && friendExt.dmThreadId && !isRemoved ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenThread(friendExt.dmThreadId!);
              }}
              className="tp-tap"
              style={{
                width: "100%",
                height: 44,
                minHeight: 44,
                borderRadius: 16,
                border: "none",
                background: "var(--m-capsule-bg)",
                color: "var(--m-capsule-ink)",
                fontSize: 14.5,
                fontWeight: 600,
                gap: 7,
              }}
            >
              <MessageSquare size={15} />
              <span>发消息</span>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
