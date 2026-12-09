import React, { useEffect, useMemo, useState } from "react";
import {
  encodeLivingAvatarSpec,
  parseLivingAvatarSpec,
  type Bot,
  type EngineAccountStatus,
  type Friend,
} from "@3pace/shared";
import { BotAvatar, LivingAvatarEditor, PersonAvatar } from "@3pace/ui";
import { Check, Copy, FileText, MessageSquare, Palette, QrCode, Trash2, X } from "lucide-react";
import { resolveAuthedMediaUrl, type MobileApiClient } from "../api.ts";
import { BrandLogoIcon, brandDisplayName, engineToBrand, isEngineLoggedIn } from "../lib/brandModels.tsx";
import { MobileUsageHeatmapCard } from "./MobileUsageHeatmapCard.tsx";

export interface MobileBotProfileSheetProps {
  bot: Bot;
  api: MobileApiClient;
  ownerName?: string;
  onOpenThread?: (threadId: string) => void;
  onDeleteBot?: (botId: string) => Promise<void> | void;
  onClose: () => void;
}

export function MobileBotProfileSheet({
  bot,
  api,
  ownerName,
  onOpenThread,
  onDeleteBot,
  onClose,
}: MobileBotProfileSheetProps) {
  const isOwner = bot.isRemoteFriendBot !== true;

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
    if (!isOwner || deleting) return;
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
            padding: "4px 16px calc(20px + env(safe-area-inset-bottom, 0px))",
            display: "flex",
            flexDirection: "column",
            gap: 14,
          }}
        >
          {/* 1. Living Avatar Hero */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              textAlign: "center",
              padding: "10px 12px 14px",
              borderRadius: 20,
              background: "var(--m-surface)",
              border: "0.5px solid var(--m-hairline)",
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
                  background: "var(--m-subtle)",
                  fontSize: 11,
                  fontWeight: 500,
                  color: "var(--m-ink-2)",
                }}
              >
                {brand && <BrandLogoIcon brand={brand} size={12} />}
                <span>{modelLabel}</span>
              </div>
            </div>

            {onOpenThread && bot.dmThreadId && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenThread(bot.dmThreadId);
                }}
                className="tp-tap"
                style={{
                  marginTop: 4,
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
          </div>

          {/* 2. 3pace Token Squares & Model Usage Share */}
          <MobileUsageHeatmapCard
            api={api}
            fixedScope="3pace"
            provider={bot.engine || null}
            providerLabel={platformLabel}
            title="3pace Token 用量"
          />

          {/* 3. Owner-only: AGENTS.md Editor */}
          {isOwner && (
            <section
              style={{
                borderRadius: 18,
                background: "var(--m-surface)",
                border: "0.5px solid var(--m-hairline)",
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
                borderRadius: 18,
                background: "var(--m-surface)",
                border: "0.5px solid var(--m-hairline)",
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

          {/* Optional Owner Delete */}
          {isOwner && onDeleteBot && (
            <div style={{ paddingTop: 2 }}>
              {confirmDelete ? (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "10px 12px",
                    borderRadius: 14,
                    background: "rgba(220, 38, 38, 0.08)",
                    border: "1px solid rgba(220, 38, 38, 0.25)",
                  }}
                >
                  <span style={{ flex: 1, fontSize: 12.5, color: "#DC2626", fontWeight: 550 }}>
                    确认删除 {bot.name}？
                  </span>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    style={{
                      height: 30,
                      padding: "0 12px",
                      borderRadius: 999,
                      border: "1px solid var(--m-border)",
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
                      height: 30,
                      padding: "0 12px",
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
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  style={{
                    width: "100%",
                    height: 38,
                    borderRadius: 12,
                    border: "1px solid rgba(220, 38, 38, 0.2)",
                    background: "transparent",
                    color: "#DC2626",
                    fontSize: 12.5,
                    fontWeight: 550,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                    cursor: "pointer",
                  }}
                >
                  <Trash2 size={13.5} />
                  <span>删除这个 AI</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Deterministic decorative QR matrix for Node ID visual badge */
function CompactNodeQr({ value, size = 56 }: { value: string; size?: number }) {
  const cells = useMemo(() => {
    const grid = 9;
    let hash = 2166136261;
    for (let i = 0; i < value.length; i++) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const pts: Array<{ x: number; y: number }> = [];
    for (let y = 0; y < grid; y++) {
      for (let x = 0; x < grid; x++) {
        const isFinder =
          (x < 3 && y < 3) || (x >= grid - 3 && y < 3) || (x < 3 && y >= grid - 3);
        if (isFinder) {
          const edge =
            x === 0 ||
            y === 0 ||
            x === grid - 1 ||
            y === grid - 1 ||
            x === 2 ||
            y === 2 ||
            x === grid - 3 ||
            y === grid - 3;
          const center =
            (x === 1 && y === 1) ||
            (x === grid - 2 && y === 1) ||
            (x === 1 && y === grid - 2);
          if (edge || center) pts.push({ x, y });
        } else {
          const bit = ((hash >>> ((x * 7 + y * 13) % 24)) ^ (x * 3 + y * 5)) & 1;
          if (bit === 1) pts.push({ x, y });
        }
      }
    }
    return pts;
  }, [value]);

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 9 9"
      style={{
        borderRadius: 8,
        background: "#FFFFFF",
        padding: 4,
        border: "0.5px solid var(--m-border)",
        flexShrink: 0,
      }}
      aria-label="Node QR"
    >
      {cells.map((c, idx) => (
        <rect key={idx} x={c.x} y={c.y} width={0.92} height={0.92} rx={0.18} fill="#18181B" />
      ))}
    </svg>
  );
}

export interface MobileFriendProfileSheetProps {
  friend: Friend;
  api: MobileApiClient;
  engines?: EngineAccountStatus[];
  onOpenThread?: (threadId: string) => void;
  onClose: () => void;
}

export function MobileFriendProfileSheet({
  friend,
  api,
  engines = [],
  onOpenThread,
  onClose,
}: MobileFriendProfileSheetProps) {
  const [copied, setCopied] = useState(false);
  const nodeId = friend.irohNodeId || friend.id;
  const loggedInEngines = useMemo(() => engines.filter((e) => isEngineLoggedIn(e)), [engines]);

  const handleCopyNode = async () => {
    try {
      await navigator.clipboard.writeText(nodeId);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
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
          <span style={{ fontSize: 13, fontWeight: 600, color: "var(--m-ink-2)" }}>好友资料</span>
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
            padding: "4px 16px calc(20px + env(safe-area-inset-bottom, 0px))",
            display: "flex",
            flexDirection: "column",
            gap: 14,
          }}
        >
          {/* 1. Avatar + Name + Bio */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              textAlign: "center",
              padding: "14px 14px 16px",
              borderRadius: 20,
              background: "var(--m-surface)",
              border: "0.5px solid var(--m-hairline)",
              gap: 8,
            }}
          >
            <PersonAvatar
              name={friend.name}
              avatarUrl={resolveAuthedMediaUrl(friend.avatarUrl, api.baseUrl)}
              size={68}
              online={friend.status === "online"}
            />
            <div>
              <div style={{ fontSize: 18, fontWeight: 620, color: "var(--m-ink)" }}>{friend.name}</div>
              <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", marginTop: 3 }}>
                {friend.note || (friend.status === "online" ? "当前在线" : "离线")}
              </div>
            </div>
            {onOpenThread && friend.dmThreadId && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenThread(friend.dmThreadId!);
                }}
                className="tp-tap"
                style={{
                  marginTop: 4,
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
          </div>

          {/* 2. Node ID & QR Code */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              padding: "12px 14px",
              borderRadius: 18,
              background: "var(--m-surface)",
              border: "0.5px solid var(--m-hairline)",
            }}
          >
            <CompactNodeQr value={nodeId} size={54} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11.5, fontWeight: 600, color: "var(--m-ink-2)" }}>
                <QrCode size={12.5} />
                <span>Node ID</span>
              </div>
              <div
                style={{
                  fontSize: 11.5,
                  color: "var(--m-ink-3)",
                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  marginTop: 4,
                }}
              >
                {nodeId}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyNode()}
              className="tp-tap"
              style={{
                height: 32,
                minHeight: 32,
                padding: "0 10px",
                borderRadius: 999,
                border: "1px solid var(--m-border)",
                background: "var(--m-canvas)",
                color: copied ? "#16A34A" : "var(--m-ink-2)",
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

          {/* 3. 3pace-only Token Heatmap squares (scope=3pace) */}
          <MobileUsageHeatmapCard
            api={api}
            fixedScope="3pace"
            title="3pace Token 用量"
          />

          {/* 4. Logged-In Models + Usage Share */}
          {loggedInEngines.length > 0 && (
            <section
              style={{
                borderRadius: 18,
                background: "var(--m-surface)",
                border: "0.5px solid var(--m-hairline)",
                padding: 14,
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div style={{ fontSize: 13, fontWeight: 600, color: "var(--m-ink)" }}>已接入模型</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {loggedInEngines.map((eng, idx) => {
                  const brand = engineToBrand(eng.engine);
                  return (
                    <span
                      key={`${eng.engine}-${idx}`}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        padding: "5px 10px",
                        borderRadius: 999,
                        background: "var(--m-subtle)",
                        fontSize: 12,
                        fontWeight: 500,
                        color: "var(--m-ink)",
                      }}
                    >
                      {brand && <BrandLogoIcon brand={brand} size={13} />}
                      <span>{eng.label || (brand ? brandDisplayName(brand) : eng.engine)}</span>
                    </span>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
