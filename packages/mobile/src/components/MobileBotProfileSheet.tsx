import React, { useEffect, useMemo, useState } from "react";
import {
  encodeLivingAvatarSpec,
  parseLivingAvatarSpec,
  type Bot,
  type EngineAccountStatus,
  type Friend,
  type FriendRemoteControlPolicy,
  type Group,
  type Project,
  type RemoteDebugPolicy,
  type UsageHeatmapDay,
} from "@3pace/shared";
import { BotAvatar, LivingAvatarEditor, PersonAvatar } from "@3pace/ui";
import {
  ArrowLeft,
  Bot as BotIcon,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  FolderKanban,
  Hash,
  MessageSquare,
  Monitor,
  Palette,
  Tag,
  Terminal,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { getAuthHeaders, resolveAuthedMediaUrl, type MobileApiClient } from "../api.ts";
import {
  BrandLogoIcon,
  brandDisplayName,
  resolveModelBrand,
} from "../lib/brandModels.tsx";
import { MobileThreePaceActivitySection } from "./MobileThreePaceActivitySection.tsx";
import { SwipeBackScreen } from "./SwipeBackScreen.tsx";

interface ModelSwitcherOption {
  id: string;
  label: string;
  engine?: string;
}

const CURATED_FALLBACK_MODELS: ModelSwitcherOption[] = [
  { id: "Claude Fable 5.2", label: "Claude Fable 5.2", engine: "claude" },
  { id: "GPT-6.2", label: "GPT-6.2", engine: "chatgpt" },
  { id: "Gemini 4 Pro", label: "Gemini 4 Pro", engine: "gemini" },
  { id: "Claude Sonnet 4.6", label: "Claude Sonnet 4.6", engine: "claude" },
  { id: "Claude Opus 4.6", label: "Claude Opus 4.6", engine: "claude" },
  { id: "DeepSeek V3.2", label: "DeepSeek V3.2", engine: "deepseek" },
  { id: "GPT-5.4", label: "GPT-5.4", engine: "chatgpt" },
  { id: "Gemini 2.5 Pro", label: "Gemini 2.5 Pro", engine: "gemini" },
  { id: "Kimi K2.5", label: "Kimi K2.5", engine: "kimi" },
  { id: "Qwen 3.5 Max", label: "Qwen 3.5 Max", engine: "qwen" },
];

function extractModelsFromLabState(data: unknown): ModelSwitcherOption[] {
  if (!data || typeof data !== "object") return [];
  const obj = data as Record<string, unknown>;
  const out: ModelSwitcherOption[] = [];
  const pushItem = (raw: unknown) => {
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed) out.push({ id: trimmed, label: trimmed });
      return;
    }
    if (!raw || typeof raw !== "object") return;
    const item = raw as Record<string, unknown>;
    const id =
      (typeof item.model === "string" && item.model.trim()) ||
      (typeof item.id === "string" && item.id.trim()) ||
      (typeof item.name === "string" && item.name.trim()) ||
      "";
    if (!id) return;
    const label =
      (typeof item.label === "string" && item.label.trim()) ||
      (typeof item.displayName === "string" && item.displayName.trim()) ||
      id;
    const engine = typeof item.engine === "string" ? item.engine : undefined;
    out.push({ id, label, engine });
  };

  for (const key of ["availableModels", "models", "catalog", "presets", "leaderboard"]) {
    const val = obj[key];
    if (Array.isArray(val)) {
      for (const entry of val) pushItem(entry);
    }
  }
  return out;
}

function mergeModelOptions(
  primary: ModelSwitcherOption[],
  fallback: ModelSwitcherOption[],
  currentModel?: string | null,
): ModelSwitcherOption[] {
  const seen = new Set<string>();
  const result: ModelSwitcherOption[] = [];
  const add = (opt: ModelSwitcherOption) => {
    const key = opt.id.trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    result.push({ id: opt.id.trim(), label: opt.label.trim() || opt.id.trim(), engine: opt.engine });
  };
  if (currentModel && currentModel.trim()) {
    add({ id: currentModel.trim(), label: currentModel.trim() });
  }
  for (const m of primary) add(m);
  for (const m of fallback) add(m);
  return result;
}

export interface MobileBotProfileSheetProps {
  bot: Bot;
  api: MobileApiClient;
  ownerName?: string;
  isPersonalAssistant?: boolean;
  projects?: Project[];
  groups?: Group[];
  onOpenThread?: (threadId: string) => void;
  onOpenProject?: (projectId: string) => void;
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
  onOpenProject,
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

  const [localModel, setLocalModel] = useState<string>(bot.model ?? "");
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [availableModels, setAvailableModels] = useState<ModelSwitcherOption[]>(CURATED_FALLBACK_MODELS);
  const [loadingModels, setLoadingModels] = useState(false);
  const [savingModel, setSavingModel] = useState(false);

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
    setLocalModel(bot.model ?? "");
    setAvatarEditorOpen(false);
    setConfirmDelete(false);
    setModelPickerOpen(false);
  }, [bot.id, bot.avatarShape, bot.avatarColor, bot.systemPrompt, bot.model]);

  useEffect(() => {
    if (!modelPickerOpen || !isOwner) return;
    let cancelled = false;
    setLoadingModels(true);
    void (async () => {
      try {
        const res = await fetch(`${api.baseUrl}/api/model-lab/state`, {
          headers: { ...getAuthHeaders() },
        });
        if (!res.ok) throw new Error("fetch failed");
        const data: unknown = await res.json();
        if (cancelled) return;
        const extracted = extractModelsFromLabState(data);
        setAvailableModels(mergeModelOptions(extracted, CURATED_FALLBACK_MODELS, localModel || bot.model));
      } catch {
        if (!cancelled) {
          setAvailableModels(mergeModelOptions([], CURATED_FALLBACK_MODELS, localModel || bot.model));
        }
      } finally {
        if (!cancelled) setLoadingModels(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [modelPickerOpen, isOwner, api.baseUrl, localModel, bot.model]);

  const previewBot: Bot = useMemo(
    () => ({
      ...bot,
      model: localModel || bot.model,
      avatarShape: draftAvatarShape || bot.avatarShape,
      avatarColor: draftAvatarColor || bot.avatarColor,
    }),
    [bot, localModel, draftAvatarShape, draftAvatarColor],
  );

  const activeModelValue = (localModel || bot.model || "").trim();
  const brand = resolveModelBrand(activeModelValue, bot.engine);
  const platformLabel = brand ? brandDisplayName(brand) : bot.engine || "AI";
  const modelLabel = activeModelValue || platformLabel;

  const handleSelectModel = async (nextModel: string) => {
    if (!isOwner || savingModel) return;
    const trimmed = nextModel.trim();
    if (!trimmed) return;
    setLocalModel(trimmed);
    setModelPickerOpen(false);
    setSavingModel(true);
    try {
      await fetch(`${api.baseUrl}/api/bots/${encodeURIComponent(bot.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ model: trimmed }),
      });
    } catch {
      // Keep optimistic local model until next sync
    } finally {
      setSavingModel(false);
    }
  };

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
    <SwipeBackScreen
      onBack={onClose}
      disabled={modelPickerOpen}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 120,
        background: "#FFFFFF",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {/* Top Safe-Area Header */}
      <div
        className="tp-safe-top"
        style={{
          background: "#FFFFFF",
          borderBottom: "0.5px solid #E4E4E7",
          flexShrink: 0,
        }}
      >
        <div
          style={{
            height: 52,
            minHeight: 52,
            padding: "0 14px 0 8px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
            <button
              type="button"
              aria-label="返回"
              onClick={onClose}
              className="tp-tap"
              style={{
                width: 36,
                minWidth: 36,
                height: 36,
                minHeight: 36,
                borderRadius: 11,
                border: "none",
                background: "transparent",
                color: "#18181B",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
                WebkitTapHighlightColor: "transparent",
              }}
            >
              <ArrowLeft size={20} strokeWidth={2} />
            </button>
            <span
              style={{
                fontSize: 16,
                fontWeight: 650,
                letterSpacing: "-0.015em",
                color: "#18181B",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {bot.name}
            </span>
          </div>

          <span
            style={{
              fontSize: 11,
              fontWeight: 550,
              padding: "3px 9px",
              borderRadius: 999,
              background: "#F4F4F5",
              color: "#71717A",
              border: "0.5px solid #E4E4E7",
              flexShrink: 0,
            }}
          >
            {isOwner
              ? ownerName
                ? `我的 AI · ${ownerName}`
                : "我的 AI"
              : `好友的 AI · ${bot.ownerName || "远程成员"}`}
          </span>
        </div>
      </div>

      {/* Scrollable Content */}
      <div
        className="tp-scroll-y"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          WebkitOverflowScrolling: "touch",
          padding: "14px 16px calc(28px + env(safe-area-inset-bottom, 0px))",
          background: "#FAFAFA",
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        {/* 1. Living Avatar Hero (interactive inside Bot Home Page) */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            textAlign: "center",
            padding: "18px 14px 18px",
            borderRadius: 18,
            background: "#FFFFFF",
            border: "0.5px solid #E4E4E7",
            gap: 8,
          }}
        >
          <BotAvatar bot={previewBot} size={76} showBusyDot />
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
            <div style={{ fontSize: 19, fontWeight: 650, color: "#18181B", letterSpacing: "-0.02em" }}>
              {bot.name}
            </div>
            {bot.title && (
              <div style={{ fontSize: 12.5, color: "#71717A", maxWidth: 280 }}>
                {bot.title}
              </div>
            )}
            {isOwner ? (
              <button
                type="button"
                onClick={() => setModelPickerOpen(true)}
                className="tp-tap"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  marginTop: 2,
                  padding: "4px 11px",
                  borderRadius: 999,
                  background: "#F4F4F5",
                  border: "0.5px solid #E4E4E7",
                  fontSize: 11.5,
                  fontWeight: 550,
                  color: "#18181B",
                  cursor: "pointer",
                  WebkitTapHighlightColor: "transparent",
                }}
              >
                {brand && <BrandLogoIcon brand={brand} size={12} />}
                <span>{savingModel ? `${modelLabel} · 保存中…` : modelLabel}</span>
                <ChevronDown size={12} style={{ color: "#71717A" }} />
              </button>
            ) : (
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  marginTop: 2,
                  padding: "4px 10px",
                  borderRadius: 999,
                  background: "#F4F4F5",
                  border: "0.5px solid #E4E4E7",
                  fontSize: 11.5,
                  fontWeight: 500,
                  color: "#71717A",
                }}
              >
                {brand && <BrandLogoIcon brand={brand} size={12} />}
                <span>{modelLabel}</span>
              </div>
            )}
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
                {joinedProjects.map((proj) =>
                  onOpenProject ? (
                    <button
                      key={proj.id}
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenProject(proj.id);
                      }}
                      className="tp-tap"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        padding: "5px 11px",
                        borderRadius: 999,
                        background: "#F4F4F5",
                        border: "0.5px solid #E4E4E7",
                        fontSize: 12,
                        fontWeight: 550,
                        color: "#18181B",
                        cursor: "pointer",
                        WebkitTapHighlightColor: "transparent",
                      }}
                    >
                      <FolderKanban size={11.5} style={{ color: "#71717A" }} />
                      <span>{proj.name}</span>
                      <ChevronRight size={11.5} style={{ color: "#A1A1AA" }} />
                    </button>
                  ) : (
                    <span
                      key={proj.id}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        padding: "4px 10px",
                        borderRadius: 999,
                        background: "#F4F4F5",
                        border: "0.5px solid #E4E4E7",
                        fontSize: 11.5,
                        fontWeight: 500,
                        color: "#71717A",
                      }}
                    >
                      <FolderKanban size={11} />
                      <span>{proj.name}</span>
                    </span>
                  ),
                )}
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

      {/* Monochrome Model Switcher Bottom Sheet */}
      {modelPickerOpen && (
        <div
          onClick={() => setModelPickerOpen(false)}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 140,
            background: "rgba(24, 24, 27, 0.36)",
            display: "flex",
            flexDirection: "column",
            justifyContent: "flex-end",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: "#FFFFFF",
              borderRadius: "20px 20px 0 0",
              maxHeight: "72vh",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              boxShadow: "0 -10px 32px rgba(0, 0, 0, 0.14)",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "14px 16px 12px",
                borderBottom: "0.5px solid #E4E4E7",
              }}
            >
              <div>
                <div style={{ fontSize: 15, fontWeight: 650, color: "#18181B" }}>切换模型</div>
                <div style={{ fontSize: 11.5, color: "#71717A", marginTop: 1 }}>
                  为 {bot.name} 选择默认推理模型
                </div>
              </div>
              <button
                type="button"
                aria-label="关闭模型选择"
                onClick={() => setModelPickerOpen(false)}
                className="tp-tap"
                style={{
                  width: 30,
                  minWidth: 30,
                  height: 30,
                  minHeight: 30,
                  borderRadius: 999,
                  border: "none",
                  background: "#F4F4F5",
                  color: "#71717A",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                  WebkitTapHighlightColor: "transparent",
                }}
              >
                <X size={15} />
              </button>
            </div>

            <div
              className="tp-scroll-y"
              style={{
                overflowY: "auto",
                WebkitOverflowScrolling: "touch",
                padding: "10px 14px calc(20px + env(safe-area-inset-bottom, 0px))",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              {loadingModels && (
                <div style={{ fontSize: 11.5, color: "#A1A1AA", padding: "4px 4px 2px" }}>
                  正在同步可用模型列表…
                </div>
              )}
              {availableModels.map((opt) => {
                const isSelected =
                  opt.id.trim().toLowerCase() === activeModelValue.toLowerCase();
                const optBrand = resolveModelBrand(opt.id, opt.engine ?? bot.engine);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => void handleSelectModel(opt.id)}
                    className="tp-tap"
                    style={{
                      width: "100%",
                      padding: "11px 12px",
                      borderRadius: 13,
                      border: isSelected ? "1px solid #18181B" : "0.5px solid #E4E4E7",
                      background: isSelected ? "#F4F4F5" : "#FFFFFF",
                      color: "#18181B",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      textAlign: "left",
                      cursor: "pointer",
                      WebkitTapHighlightColor: "transparent",
                    }}
                  >
                    <div style={{ display: "inline-flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                      <span
                        style={{
                          width: 26,
                          height: 26,
                          borderRadius: 8,
                          background: "#FAFAFA",
                          border: "0.5px solid #E4E4E7",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                        }}
                      >
                        {optBrand ? (
                          <BrandLogoIcon brand={optBrand} size={14} />
                        ) : (
                          <BotIcon size={13} style={{ color: "#71717A" }} />
                        )}
                      </span>
                      <span
                        style={{
                          fontSize: 13.5,
                          fontWeight: isSelected ? 650 : 500,
                          color: "#18181B",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {opt.label}
                      </span>
                    </div>
                    {isSelected && <Check size={15} strokeWidth={2.4} style={{ color: "#18181B", flexShrink: 0 }} />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </SwipeBackScreen>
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

const REMOTE_CONTROL_OPTIONS: Array<{ value: FriendRemoteControlPolicy; label: string }> = [
  { value: "off", label: "关闭" },
  { value: "ask", label: "每次询问" },
  { value: "direct", label: "直接允许" },
];

const REMOTE_DEBUG_OPTIONS: Array<{ value: RemoteDebugPolicy; label: string }> = [
  { value: "off", label: "关闭" },
  { value: "readonly", label: "只读" },
  { value: "write_approve", label: "写需批" },
  { value: "rw_approve", label: "读写需批" },
  { value: "full", label: "完全" },
];

export interface MobileFriendProfileSheetProps {
  friend: Friend;
  api: MobileApiClient;
  groups?: Group[];
  projects?: Project[];
  bots?: Bot[];
  remoteDebugPolicy?: RemoteDebugPolicy;
  /** @deprecated No longer displayed on friend card; kept optional for caller compatibility */
  engines?: EngineAccountStatus[];
  onOpenThread?: (threadId: string) => void;
  onOpenProject?: (projectId: string) => void;
  onClose: () => void;
}

export function MobileFriendProfileSheet({
  friend,
  api,
  groups = [],
  projects = [],
  bots = [],
  remoteDebugPolicy: initialRemoteDebugPolicy,
  onOpenThread,
  onOpenProject,
  onClose,
}: MobileFriendProfileSheetProps) {
  const [copied, setCopied] = useState(false);
  const friendExt = friend as FriendExt;
  const isRemoved = Boolean(friendExt.removedByPeer || (friendExt.status as string) === "removed");
  const isOnline = friendExt.status === "online" && !isRemoved;

  const [rcPolicy, setRcPolicy] = useState<FriendRemoteControlPolicy>(
    friendExt.remoteControlPolicy ?? "off",
  );
  const [savingRc, setSavingRc] = useState(false);
  const [rdPolicy, setRdPolicy] = useState<RemoteDebugPolicy>(
    initialRemoteDebugPolicy ?? "off",
  );
  const [savingRd, setSavingRd] = useState(false);

  useEffect(() => {
    setRcPolicy(friendExt.remoteControlPolicy ?? "off");
  }, [friend.id, friendExt.remoteControlPolicy]);

  useEffect(() => {
    if (initialRemoteDebugPolicy !== undefined) {
      setRdPolicy(initialRemoteDebugPolicy);
    }
  }, [friend.id, initialRemoteDebugPolicy]);

  const sharedGroups = useMemo(
    () =>
      groups.filter(
        (g) => !g.removedByPeer && (g.memberFriendIds ?? []).includes(friend.id),
      ),
    [groups, friend.id],
  );

  const sharedProjects = useMemo(
    () =>
      projects.filter(
        (p) =>
          (p.memberFriendIds ?? []).includes(friend.id) ||
          sharedGroups.some((g) => g.projectId === p.id),
      ),
    [projects, friend.id, sharedGroups],
  );

  const projectNameById = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  );

  const friendBots = useMemo(() => {
    const cleanFriendNode = (friendExt.irohNodeId || "").replace(/^iroh:\/\//i, "").trim();
    return bots.filter((b) => {
      if (b.isRemoteFriendBot !== true) return false;
      const cleanBotNode = (b.ownerNodeId || "").replace(/^iroh:\/\//i, "").trim();
      if (cleanFriendNode && cleanBotNode && cleanBotNode === cleanFriendNode) return true;
      if (b.ownerId && b.ownerId === friend.id) return true;
      if (!cleanBotNode && b.ownerName && b.ownerName === friend.name) return true;
      return false;
    });
  }, [bots, friend.id, friend.name, friendExt.irohNodeId]);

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

  const handleChangeRemoteControl = async (next: FriendRemoteControlPolicy) => {
    if (savingRc || next === rcPolicy) return;
    const prev = rcPolicy;
    setRcPolicy(next);
    setSavingRc(true);
    try {
      const ok = await api.updateFriendRemoteControlPolicy(friend.id, next);
      if (!ok) setRcPolicy(prev);
    } catch {
      setRcPolicy(prev);
    } finally {
      setSavingRc(false);
    }
  };

  const handleChangeRemoteDebug = async (next: RemoteDebugPolicy) => {
    if (savingRd || next === rdPolicy) return;
    const prev = rdPolicy;
    setRdPolicy(next);
    setSavingRd(true);
    try {
      const res = await api.updateRemoteDebugGrants({ friendId: friend.id, policy: next });
      if (!res.ok) setRdPolicy(prev);
    } catch {
      setRdPolicy(prev);
    } finally {
      setSavingRd(false);
    }
  };

  return (
    <SwipeBackScreen
      onBack={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 120,
        background: "#FFFFFF",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {/* Top Safe-Area Header */}
      <div
        className="tp-safe-top"
        style={{
          background: "#FFFFFF",
          borderBottom: "0.5px solid #E4E4E7",
          flexShrink: 0,
        }}
      >
        <div
          style={{
            height: 52,
            minHeight: 52,
            padding: "0 14px 0 8px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
            <button
              type="button"
              aria-label="返回"
              onClick={onClose}
              className="tp-tap"
              style={{
                width: 36,
                minWidth: 36,
                height: 36,
                minHeight: 36,
                borderRadius: 11,
                border: "none",
                background: "transparent",
                color: "#18181B",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
                WebkitTapHighlightColor: "transparent",
              }}
            >
              <ArrowLeft size={20} strokeWidth={2} />
            </button>
            <span
              style={{
                fontSize: 16,
                fontWeight: 650,
                letterSpacing: "-0.015em",
                color: "#18181B",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              好友名片
            </span>
          </div>

          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              fontSize: 11,
              fontWeight: 550,
              padding: "3px 9px",
              borderRadius: 999,
              background: "#F4F4F5",
              color: isOnline ? "#18181B" : "#71717A",
              border: "0.5px solid #E4E4E7",
              flexShrink: 0,
            }}
          >
            <span
              style={{
                width: 6.5,
                height: 6.5,
                borderRadius: 999,
                background: isOnline ? "#22C55E" : "#A1A1AA",
              }}
            />
            <span>{isRemoved ? "已移除" : isOnline ? "在线" : "离线"}</span>
          </span>
        </div>
      </div>

      {/* Scrollable Body */}
      <div
        className="tp-scroll-y"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          WebkitOverflowScrolling: "touch",
          padding: "14px 16px calc(28px + env(safe-area-inset-bottom, 0px))",
          background: "#FAFAFA",
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        {/* 1. Desktop-Aligned Identity Hero + Prominent CTA */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 14,
            padding: 16,
            borderRadius: 18,
            background: "#FFFFFF",
            border: "0.5px solid #E4E4E7",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <div style={{ position: "relative", flexShrink: 0 }}>
              <PersonAvatar
                name={friendExt.name}
                avatarUrl={resolveAuthedMediaUrl(friendExt.avatarUrl, api.baseUrl)}
                size={68}
                online={isOnline}
              />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                <span
                  style={{
                    fontSize: 18.5,
                    fontWeight: 650,
                    color: "#18181B",
                    letterSpacing: "-0.02em",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {friendExt.name}
                </span>
                <span
                  title={isOnline ? "在线" : "离线"}
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 999,
                    flexShrink: 0,
                    background: isOnline ? "#22C55E" : "#D4D4D8",
                  }}
                />
              </div>

              <p
                style={{
                  margin: "4px 0 0",
                  fontSize: 12.5,
                  lineHeight: 1.5,
                  color: friendExt.bio ? "#52525B" : "#A1A1AA",
                }}
              >
                {friendExt.bio || "对方暂未填写简介"}
              </p>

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
                      background: "#F4F4F5",
                      border: "0.5px solid #E4E4E7",
                      color: "#52525B",
                    }}
                  >
                    <Tag size={10.5} style={{ color: "#71717A" }} />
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
                    background: "#F4F4F5",
                    border: "0.5px solid #E4E4E7",
                    color: "#52525B",
                  }}
                >
                  <Users size={10.5} style={{ color: "#71717A" }} />
                  <span>共同群聊 {sharedGroups.length} 个</span>
                </span>
              </div>
            </div>
          </div>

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
                height: 42,
                minHeight: 42,
                borderRadius: 12,
                border: "none",
                background: "#18181B",
                color: "#FFFFFF",
                fontSize: 14,
                fontWeight: 600,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 7,
                cursor: "pointer",
                WebkitTapHighlightColor: "transparent",
              }}
            >
              <MessageSquare size={15} />
              <span>发消息</span>
            </button>
          ) : null}
        </div>

        {/* 2. Friend's AI Bots */}
        {friendBots.length > 0 && (
          <section
            style={{
              borderRadius: 16,
              background: "#FFFFFF",
              border: "0.5px solid #E4E4E7",
              padding: 14,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <BotIcon size={14} style={{ color: "#52525B" }} />
                <span style={{ fontSize: 13.5, fontWeight: 600, color: "#18181B" }}>
                  TA 的机器人（{friendBots.length}）
                </span>
              </div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
              {friendBots.map((b) => {
                const sub = b.title?.trim() || b.model?.trim() || "远程 AI 成员";
                return (
                  <div
                    key={b.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      padding: "8px 10px",
                      borderRadius: 12,
                      background: "#FAFAFA",
                      border: "0.5px solid #E4E4E7",
                    }}
                  >
                    <div style={{ pointerEvents: "none", flexShrink: 0 }}>
                      <BotAvatar bot={b} size={34} staticOnly />
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 13,
                          fontWeight: 600,
                          color: "#18181B",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {b.name}
                      </div>
                      <div
                        style={{
                          fontSize: 11.5,
                          color: "#71717A",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          marginTop: 1,
                        }}
                      >
                        {sub}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 3. Shared Projects & Groups */}
        {(sharedProjects.length > 0 || sharedGroups.length > 0) && (
          <section
            style={{
              borderRadius: 16,
              background: "#FFFFFF",
              border: "0.5px solid #E4E4E7",
              padding: 14,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <FolderKanban size={14} style={{ color: "#52525B" }} />
              <span style={{ fontSize: 13.5, fontWeight: 600, color: "#18181B" }}>
                共同项目与群聊
              </span>
            </div>

            {sharedProjects.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {sharedProjects.map((proj) =>
                  onOpenProject ? (
                    <button
                      key={proj.id}
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenProject(proj.id);
                      }}
                      className="tp-tap"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        padding: "5px 11px",
                        borderRadius: 999,
                        background: "#F4F4F5",
                        border: "0.5px solid #E4E4E7",
                        fontSize: 12,
                        fontWeight: 550,
                        color: "#18181B",
                        cursor: "pointer",
                        WebkitTapHighlightColor: "transparent",
                      }}
                    >
                      <FolderKanban size={11.5} style={{ color: "#71717A" }} />
                      <span>{proj.name}</span>
                      <ChevronRight size={11.5} style={{ color: "#A1A1AA" }} />
                    </button>
                  ) : (
                    <span
                      key={proj.id}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        padding: "4px 10px",
                        borderRadius: 999,
                        background: "#F4F4F5",
                        border: "0.5px solid #E4E4E7",
                        fontSize: 11.5,
                        fontWeight: 500,
                        color: "#71717A",
                      }}
                    >
                      <FolderKanban size={11} />
                      <span>{proj.name}</span>
                    </span>
                  ),
                )}
              </div>
            )}

            {sharedGroups.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {sharedGroups.map((grp) => {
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
                        border: "0.5px solid #E4E4E7",
                        background: "#FAFAFA",
                        textAlign: "left",
                        cursor: onOpenThread ? "pointer" : "default",
                        WebkitTapHighlightColor: "transparent",
                      }}
                    >
                      <Hash size={14} style={{ color: "#71717A", flexShrink: 0 }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 550,
                            color: "#18181B",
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
                              color: "#71717A",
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
                        <ChevronRight size={14} style={{ color: "#A1A1AA", flexShrink: 0 }} />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* 4. 3pace Token Activity & Model Usage Share (only if shared by peer) */}
        {friendExt.usageHeatmap ? (
          <MobileThreePaceActivitySection
            skipLocalFetch
            externalData={friendExt.usageHeatmap}
            activityTitle="3pace Token 活跃度"
            modelsTitle="模型用量占比"
          />
        ) : null}

        {/* 5. Remote Control & Remote Debug Policy Toggles */}
        {!isRemoved && (
          <section
            style={{
              borderRadius: 16,
              background: "#FFFFFF",
              border: "0.5px solid #E4E4E7",
              padding: 14,
              display: "flex",
              flexDirection: "column",
              gap: 14,
            }}
          >
            {/* Remote Control */}
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <Monitor size={14} style={{ color: "#52525B" }} />
                  <span style={{ fontSize: 13, fontWeight: 600, color: "#18181B" }}>
                    允许远程控制我的屏幕
                  </span>
                </div>
                {savingRc && <span style={{ fontSize: 11, color: "#A1A1AA" }}>保存中…</span>}
              </div>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                  gap: 6,
                  padding: 3,
                  borderRadius: 12,
                  background: "#F4F4F5",
                }}
              >
                {REMOTE_CONTROL_OPTIONS.map((opt) => {
                  const active = rcPolicy === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={savingRc}
                      onClick={() => void handleChangeRemoteControl(opt.value)}
                      style={{
                        height: 30,
                        borderRadius: 9,
                        border: "none",
                        background: active ? "#18181B" : "transparent",
                        color: active ? "#FFFFFF" : "#71717A",
                        fontSize: 12,
                        fontWeight: active ? 600 : 500,
                        cursor: savingRc ? "wait" : "pointer",
                        WebkitTapHighlightColor: "transparent",
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Remote Debug */}
            <div
              style={{
                borderTop: "0.5px solid #E4E4E7",
                paddingTop: 12,
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <Terminal size={14} style={{ color: "#52525B" }} />
                  <span style={{ fontSize: 13, fontWeight: 600, color: "#18181B" }}>
                    远程调试与 Bot 日志权限
                  </span>
                </div>
                {savingRd && <span style={{ fontSize: 11, color: "#A1A1AA" }}>保存中…</span>}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {REMOTE_DEBUG_OPTIONS.map((opt) => {
                  const active = rdPolicy === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={savingRd}
                      onClick={() => void handleChangeRemoteDebug(opt.value)}
                      style={{
                        height: 30,
                        padding: "0 11px",
                        borderRadius: 999,
                        border: active ? "0.5px solid #18181B" : "0.5px solid #E4E4E7",
                        background: active ? "#18181B" : "#FAFAFA",
                        color: active ? "#FFFFFF" : "#71717A",
                        fontSize: 11.5,
                        fontWeight: active ? 600 : 500,
                        cursor: savingRd ? "wait" : "pointer",
                        WebkitTapHighlightColor: "transparent",
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
        )}

        {/* 6. Node ID */}
        {friendExt.irohNodeId ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              padding: "11px 14px",
              borderRadius: 16,
              background: "#FFFFFF",
              border: "0.5px solid #E4E4E7",
            }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 11, color: "#71717A" }}>节点 ID</div>
              <div
                style={{
                  fontSize: 12,
                  color: "#18181B",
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
                border: "0.5px solid #E4E4E7",
                background: "#F4F4F5",
                color: "#18181B",
                fontSize: 11.5,
                fontWeight: 550,
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                flexShrink: 0,
                cursor: "pointer",
                WebkitTapHighlightColor: "transparent",
              }}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              <span>{copied ? "已复制" : "复制"}</span>
            </button>
          </div>
        ) : null}
      </div>
    </SwipeBackScreen>
  );
}
