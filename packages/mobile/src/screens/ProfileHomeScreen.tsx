import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  AppBootstrapSnapshot,
  Friend,
  FriendRemoteControlPolicy,
  RemoteDebugPolicy,
  UsageHeatmapDay,
} from "@3pace/shared";
import { PersonAvatar, Switch } from "@3pace/ui";
import {
  ArrowLeft,
  Camera,
  Check,
  Copy,
  Link2,
  MessageSquare,
  Monitor,
  QrCode,
  Tag,
  Terminal,
  Trash2,
  Users,
} from "lucide-react";
import { resolveAuthedMediaUrl, type MobileApiClient } from "../api.ts";
import { MobileThreePaceActivitySection } from "../components/MobileThreePaceActivitySection.tsx";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";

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

const REMOTE_DEBUG_POLICY_OPTIONS: ReadonlyArray<{
  value: RemoteDebugPolicy;
  label: string;
  hint: string;
}> = [
  { value: "off", label: "关闭", hint: "不允许该好友查看或远程调试你的本机 Bot" },
  { value: "readonly", label: "只读", hint: "仅允许查看本机 Bot 运行状态与终端日志" },
  { value: "write_approve", label: "写入审批", hint: "可直接查看日志，执行命令/停止/重置需你审批" },
  { value: "rw_approve", label: "读写审批", hint: "查看日志与执行写操作均需你审批确认" },
  { value: "full", label: "完全访问", hint: "允许直接查看日志、执行调试命令、停止与重置会话" },
];

function resolveMediaUrl(url: string | null | undefined, apiBase: string): string | null {
  return resolveAuthedMediaUrl(url, apiBase);
}

async function cropAvatarTo256(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("无法读取所选图片"));
      el.src = objectUrl;
    });
    const size = 256;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("画布初始化失败");
    const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
    const sx = Math.max(0, Math.floor(((img.naturalWidth || img.width) - side) / 2));
    const sy = Math.max(0, Math.floor(((img.naturalHeight || img.height) - side) / 2));
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
    const webp = canvas.toDataURL("image/webp", 0.82);
    if (webp.startsWith("data:image/webp")) return webp;
    return canvas.toDataURL("image/jpeg", 0.82);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function truncateNodeId(id: string): string {
  if (id.length <= 32) return id;
  return `${id.slice(0, 18)}…${id.slice(-10)}`;
}

export interface ProfileHomeScreenProps {
  mode: "me" | "friend";
  friend?: Friend | null;
  snapshot: AppBootstrapSnapshot;
  api?: MobileApiClient;
  onRefresh?: () => Promise<void>;
  onOpenThread?: (threadId: string) => void;
  onFriendRemoved?: (friendId: string) => void;
  onBack: () => void;
}

const CARD_STYLE: React.CSSProperties = {
  borderRadius: 18,
  border: "0.5px solid var(--m-hairline)",
  background: "var(--m-surface)",
  overflow: "hidden",
};

export function ProfileHomeScreen({
  mode,
  friend,
  snapshot,
  api,
  onRefresh,
  onOpenThread,
  onFriendRemoved,
  onBack,
}: ProfileHomeScreenProps) {
  const apiBase = api?.baseUrl ?? "";
  const me = snapshot.me;
  const friendExt = (friend ?? null) as FriendExt | null;

  // "me" mode state (aligned with Desktop ProfileModal)
  const [name, setName] = useState(me.name || "");
  const [bio, setBio] = useState(me.bio || "");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(me.avatarUrl ?? null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState(false);
  const [shareCard, setShareCard] = useState(me.irohNodeId || "");
  const [friendQrUri, setFriendQrUri] = useState("");
  const [friendQrSvg, setFriendQrSvg] = useState("");
  const [copiedCard, setCopiedCard] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  // "friend" mode state
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [remotePolicyOverride, setRemotePolicyOverride] = useState<FriendRemoteControlPolicy | null>(null);
  const [savingRemotePolicy, setSavingRemotePolicy] = useState(false);
  const [remoteDebugPolicyOverride, setRemoteDebugPolicyOverride] = useState<RemoteDebugPolicy | null>(null);
  const [savingRemoteDebug, setSavingRemoteDebug] = useState(false);

  useEffect(() => {
    setName(me.name || "");
    setBio(me.bio || "");
    setAvatarUrl(me.avatarUrl ?? null);
    setSaveError(null);
  }, [me.name, me.bio, me.avatarUrl]);

  useEffect(() => {
    setRemotePolicyOverride(null);
    setRemoteDebugPolicyOverride(null);
    setConfirmRemove(false);
  }, [friend?.id]);

  const isDirty = useMemo(() => {
    if (mode !== "me") return false;
    return (
      name.trim() !== (me.name || "").trim() ||
      bio.trim() !== (me.bio || "").trim() ||
      (avatarUrl ?? null) !== (me.avatarUrl ?? null)
    );
  }, [mode, name, bio, avatarUrl, me.name, me.bio, me.avatarUrl]);

  const effectiveRemotePolicy: FriendRemoteControlPolicy =
    remotePolicyOverride ?? friend?.remoteControlPolicy ?? "off";
  const remoteControlAllowed = effectiveRemotePolicy !== "off";
  const serverRemoteDebugPolicy: RemoteDebugPolicy = friend
    ? (snapshot.me.remoteDebugPolicies?.[friend.id] ??
        (snapshot.me.remoteDebugAllowedFriendIds?.includes(friend.id) ? "readonly" : "off"))
    : "off";
  const effectiveRemoteDebugPolicy: RemoteDebugPolicy =
    remoteDebugPolicyOverride ?? serverRemoteDebugPolicy;
  const activeRemoteDebugMeta =
    REMOTE_DEBUG_POLICY_OPTIONS.find((opt) => opt.value === effectiveRemoteDebugPolicy) ??
    REMOTE_DEBUG_POLICY_OPTIONS[0]!;

  const handleUpdateRemotePolicy = async (next: FriendRemoteControlPolicy) => {
    if (!friend || !api || savingRemotePolicy) return;
    setRemotePolicyOverride(next);
    setSavingRemotePolicy(true);
    try {
      await api.updateFriendRemoteControlPolicy(friend.id, next);
      await onRefresh?.();
    } finally {
      setSavingRemotePolicy(false);
    }
  };

  const handleUpdateRemoteDebugPolicy = async (policy: RemoteDebugPolicy) => {
    if (!friend || !api || savingRemoteDebug || policy === effectiveRemoteDebugPolicy) return;
    setRemoteDebugPolicyOverride(policy);
    setSavingRemoteDebug(true);
    try {
      const res = await api.updateRemoteDebugGrants({ friendId: friend.id, policy });
      if (!res.ok) {
        setRemoteDebugPolicyOverride(serverRemoteDebugPolicy);
      } else {
        await onRefresh?.();
      }
    } catch {
      setRemoteDebugPolicyOverride(serverRemoteDebugPolicy);
    } finally {
      setSavingRemoteDebug(false);
    }
  };

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (mode !== "me" || !api) return;
    let cancelled = false;
    void api
      .fetchMyFriendCard()
      .then((card) => {
        if (!cancelled && card) {
          setShareCard(card.shareCard || card.nodeId || me.irohNodeId || "");
          setFriendQrUri(card.friendQrUri || "");
          setFriendQrSvg(card.friendQrSvg || "");
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [mode, api, me.irohNodeId]);

  const sharedGroupCount = useMemo(() => {
    if (!friend) return 0;
    return snapshot.groups.filter((g) => (g.memberFriendIds ?? []).includes(friend.id)).length;
  }, [friend, snapshot.groups]);

  const copyText = async (text: string, which: "card" | "link") => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // ignore
    }
    if (which === "card") {
      setCopiedCard(true);
      window.setTimeout(() => setCopiedCard(false), 1800);
    } else {
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    }
  };

  const handleAvatarPicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setSaveError(null);
    try {
      const dataUrl = await cropAvatarTo256(file);
      setAvatarUrl(dataUrl);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "头像处理失败");
    }
  };

  const handleSaveMe = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setSaveError("请输入昵称");
      return;
    }
    if (!api || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const ok = await api.updateMe({
        name: trimmedName,
        bio: bio.trim(),
        avatarUrl,
      });
      if (!ok) {
        setSaveError("保存失败，请稍后重试");
        return;
      }
      await onRefresh?.();
      setSavedToast(true);
      window.setTimeout(() => setSavedToast(false), 1800);
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveFriend = async () => {
    if (!friend || !api) return;
    if (!confirmRemove) {
      setConfirmRemove(true);
      return;
    }
    setRemoving(true);
    try {
      const ok = await api.deleteFriend(friend.id);
      if (ok) {
        onFriendRemoved?.(friend.id);
        onBack();
      }
    } finally {
      setRemoving(false);
    }
  };

  const effectiveNodeCard = shareCard || me.irohNodeId || "iroh://local";
  const isFriendRemoved = Boolean(
    friendExt?.removedByPeer || (friendExt?.status as string | undefined) === "removed",
  );

  return (
    <SwipeBackScreen onBack={onBack}>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          flex: 1,
          minHeight: 0,
          background: "var(--m-canvas)",
          color: "var(--m-ink)",
        }}
      >
        {/* Top Bar */}
        <header
          className="tp-safe-top tp-hairline-b"
          style={{
            background: "var(--m-canvas)",
            flexShrink: 0,
          }}
        >
          <div
            style={{
              height: 52,
              padding: "0 12px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <button
              type="button"
              onClick={onBack}
              aria-label="返回"
              className="tp-tap"
              style={{
                width: 36,
                minWidth: 36,
                height: 36,
                minHeight: 36,
                borderRadius: 999,
                border: "none",
                background: "transparent",
                color: "var(--m-ink)",
              }}
            >
              <ArrowLeft size={20} strokeWidth={2} />
            </button>

            <span style={{ fontSize: 16, fontWeight: 650, letterSpacing: "-0.02em" }}>
              {mode === "me" ? "个人名片" : "好友名片"}
            </span>

            {mode === "me" && api && (isDirty || saving || savedToast) ? (
              <button
                type="button"
                disabled={saving || !name.trim()}
                onClick={() => void handleSaveMe()}
                className="tp-tap"
                style={{
                  height: 30,
                  minHeight: 30,
                  padding: "0 12px",
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 12.5,
                  fontWeight: 600,
                  opacity: saving || !name.trim() ? 0.5 : 1,
                }}
              >
                {saving ? "保存中…" : savedToast ? "已保存" : "保存"}
              </button>
            ) : (
              <div style={{ width: 36 }} />
            )}
          </div>
        </header>

        {/* Scrollable Content */}
        <div
          className="tp-scroll-y tp-safe-bottom"
          style={{
            flex: 1,
            minHeight: 0,
            padding: "14px 16px 32px",
            display: "flex",
            flexDirection: "column",
            gap: 14,
          }}
        >
          {mode === "me" ? (
            <>
              {/* 1. Identity Header: Avatar + Inline Name & Bio */}
              <div
                style={{
                  ...CARD_STYLE,
                  padding: 16,
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 14,
                }}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  style={{ display: "none" }}
                  onChange={(e) => void handleAvatarPicked(e)}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  aria-label="点击更换头像"
                  style={{
                    position: "relative",
                    border: "none",
                    padding: 0,
                    background: "transparent",
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  <PersonAvatar
                    name={name || me.name || "我"}
                    avatarUrl={resolveMediaUrl(avatarUrl, apiBase)}
                    size={60}
                  />
                  <span
                    style={{
                      position: "absolute",
                      right: -2,
                      bottom: -2,
                      width: 22,
                      height: 22,
                      borderRadius: 999,
                      background: "var(--m-surface)",
                      border: "1px solid var(--m-border)",
                      boxShadow: "0 2px 6px rgba(0, 0, 0, 0.1)",
                      color: "var(--m-ink)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Camera size={11} />
                  </span>
                </button>

                <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="输入昵称"
                    aria-label="昵称"
                    style={{
                      width: "100%",
                      borderRadius: 8,
                      border: "none",
                      background: "transparent",
                      color: "var(--m-ink)",
                      padding: "2px 6px",
                      fontSize: 16.5,
                      fontWeight: 600,
                      letterSpacing: "-0.015em",
                      outline: "none",
                      boxSizing: "border-box",
                    }}
                  />
                  <textarea
                    rows={2}
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    placeholder="一句话介绍你自己…"
                    aria-label="个人简介"
                    style={{
                      width: "100%",
                      borderRadius: 8,
                      border: "none",
                      background: "transparent",
                      color: "var(--m-ink-2)",
                      padding: "3px 6px",
                      fontSize: 12.5,
                      lineHeight: 1.5,
                      resize: "none",
                      outline: "none",
                      boxSizing: "border-box",
                    }}
                  />
                </div>
              </div>

              {/* 2. Node ID (1-click copy) + Friend QR Code */}
              <div
                style={{
                  ...CARD_STYLE,
                  padding: 14,
                  display: "flex",
                  alignItems: "center",
                  gap: 14,
                }}
              >
                <div
                  style={{
                    width: 96,
                    height: 96,
                    borderRadius: 10,
                    background: "#ffffff",
                    border: "0.5px solid var(--m-hairline)",
                    padding: 6,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                    overflow: "hidden",
                  }}
                >
                  {friendQrSvg ? (
                    <div
                      style={{ width: "100%", height: "100%" }}
                      aria-label="扫码加好友二维码"
                      dangerouslySetInnerHTML={{ __html: friendQrSvg }}
                    />
                  ) : (
                    <QrCode size={22} style={{ color: "var(--m-ink-3)" }} />
                  )}
                </div>

                <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 550, color: "var(--m-ink)" }}>
                      节点 ID 与好友二维码
                    </div>
                    <div
                      style={{
                        marginTop: 4,
                        fontSize: 11.5,
                        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                        color: "var(--m-ink-3)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                      title={effectiveNodeCard}
                    >
                      {truncateNodeId(effectiveNodeCard)}
                    </div>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                    <button
                      type="button"
                      onClick={() => void copyText(effectiveNodeCard, "card")}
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
                      }}
                    >
                      {copiedCard ? <Check size={11.5} /> : <Copy size={11.5} />}
                      <span>{copiedCard ? "已复制节点 ID" : "复制节点 ID"}</span>
                    </button>
                    {friendQrUri ? (
                      <button
                        type="button"
                        onClick={() => void copyText(friendQrUri, "link")}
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
                        }}
                      >
                        {copiedLink ? <Check size={11.5} /> : <Link2 size={11.5} />}
                        <span>{copiedLink ? "已复制链接" : "复制加好友链接"}</span>
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>

              {/* 3 & 4. 3pace Token Activity (scope=3pace ONLY) + Logged-In Models & Usage Share */}
              <MobileThreePaceActivitySection
                api={api}
                showLoggedInModels
                activityTitle="3pace Token 活跃度"
                modelsTitle="已登录模型与用量占比"
              />

              {saveError ? (
                <div style={{ fontSize: 12, color: "#DC2626", padding: "0 2px" }}>{saveError}</div>
              ) : null}
            </>
          ) : !friendExt ? (
            <div style={{ padding: "48px 16px", textAlign: "center", fontSize: 13.5, color: "var(--m-ink-3)" }}>
              未找到该好友信息
            </div>
          ) : (
            <>
              {/* 1. Identity Header */}
              <div
                style={{
                  ...CARD_STYLE,
                  padding: 16,
                  display: "flex",
                  alignItems: "center",
                  gap: 14,
                }}
              >
                <PersonAvatar
                  name={friendExt.name}
                  avatarUrl={resolveMediaUrl(friendExt.avatarUrl, apiBase)}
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
                    ...CARD_STYLE,
                    padding: "10px 14px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>节点 ID</div>
                    <div
                      style={{
                        fontSize: 12,
                        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                        color: "var(--m-ink)",
                        marginTop: 2,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                      title={friendExt.irohNodeId}
                    >
                      {truncateNodeId(friendExt.irohNodeId)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyText(friendExt.irohNodeId, "card")}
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
                    {copiedCard ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copiedCard ? "已复制" : "复制"}</span>
                  </button>
                </div>
              ) : null}

              {/* 3 & 4. 3pace Token Activity & Model Usage Share (if shared by peer) */}
              {friendExt.usageHeatmap ? (
                <MobileThreePaceActivitySection
                  skipLocalFetch
                  externalData={friendExt.usageHeatmap}
                  activityTitle="3pace Token 活跃度"
                  modelsTitle="模型用量占比"
                />
              ) : null}

              {/* Friend Remote Permissions: Screen Control & Bot Remote Debug */}
              {api &&
                !isFriendRemoved &&
                friendExt.status !== "pending_in" &&
                friendExt.status !== "pending_out" && (
                  <div style={{ ...CARD_STYLE, padding: 14, display: "flex", flexDirection: "column", gap: 12 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        <Monitor size={15} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--m-ink)" }}>
                            远程控制我的电脑
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 1 }}>
                            {remoteControlAllowed
                              ? effectiveRemotePolicy === "direct"
                                ? "已允许该好友免审批发起远程屏幕控制"
                                : "该好友发起控制时需我每次点击审批"
                              : "关闭：拒绝该好友远程操控我的电脑屏幕"}
                          </div>
                        </div>
                      </div>
                      <Switch
                        checked={remoteControlAllowed}
                        onChange={(enabled) =>
                          void handleUpdateRemotePolicy(enabled ? "ask" : "off")
                        }
                      />
                    </div>

                    {remoteControlAllowed && (
                      <div
                        className="tp-hairline-t"
                        style={{
                          paddingTop: 10,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <span style={{ fontSize: 12, color: "var(--m-ink-3)" }}>授权方式</span>
                        <div
                          style={{
                            display: "inline-flex",
                            padding: 2,
                            borderRadius: 999,
                            background: "var(--m-subtle)",
                            opacity: savingRemotePolicy ? 0.6 : 1,
                          }}
                        >
                          {(
                            [
                              { value: "ask" as const, label: "每次审批" },
                              { value: "direct" as const, label: "始终允许" },
                            ] as const
                          ).map((opt) => {
                            const active = effectiveRemotePolicy === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                disabled={savingRemotePolicy}
                                onClick={() => void handleUpdateRemotePolicy(opt.value)}
                                style={{
                                  height: 26,
                                  padding: "0 10px",
                                  borderRadius: 999,
                                  border: "none",
                                  background: active ? "var(--m-surface)" : "transparent",
                                  color: active ? "var(--m-ink)" : "var(--m-ink-3)",
                                  boxShadow: active ? "0 1px 2px rgba(0, 0, 0, 0.08)" : "none",
                                  fontSize: 11.5,
                                  fontWeight: active ? 600 : 450,
                                  cursor: "pointer",
                                }}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div
                      className="tp-hairline-t"
                      style={{
                        paddingTop: 12,
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                        opacity: savingRemoteDebug ? 0.65 : 1,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        <Terminal size={15} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--m-ink)" }}>
                            远程调试我的 Bot
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 1 }}>
                            {activeRemoteDebugMeta.hint}
                          </div>
                        </div>
                      </div>

                      <div
                        role="radiogroup"
                        aria-label="远程调试权限级别"
                        style={{
                          display: "grid",
                          gridTemplateColumns: "repeat(5, minmax(0, 1fr))",
                          gap: 2,
                          padding: 3,
                          borderRadius: 12,
                          background: "var(--m-subtle)",
                        }}
                      >
                        {REMOTE_DEBUG_POLICY_OPTIONS.map((opt) => {
                          const active = effectiveRemoteDebugPolicy === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              disabled={savingRemoteDebug}
                              onClick={() => void handleUpdateRemoteDebugPolicy(opt.value)}
                              style={{
                                height: 30,
                                padding: "0 2px",
                                borderRadius: 9,
                                border: "none",
                                background: active ? "var(--m-surface)" : "transparent",
                                color: active
                                  ? opt.value === "full"
                                    ? "#DC2626"
                                    : "var(--m-ink)"
                                  : "var(--m-ink-3)",
                                boxShadow: active ? "0 1px 2px rgba(0, 0, 0, 0.08)" : "none",
                                fontSize: 11,
                                fontWeight: active ? 620 : 450,
                                whiteSpace: "nowrap",
                                cursor: "pointer",
                                transition: "background 120ms ease, color 120ms ease",
                              }}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

              {/* Bottom Actions: Send Message & Remove Friend */}
              <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 4 }}>
                {friendExt.dmThreadId && !isFriendRemoved && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenThread?.(friendExt.dmThreadId);
                      onBack();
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
                )}

                {api && (
                  <button
                    type="button"
                    disabled={removing}
                    onClick={() => void handleRemoveFriend()}
                    className="tp-tap"
                    style={{
                      width: "100%",
                      height: 42,
                      minHeight: 42,
                      borderRadius: 16,
                      border: "0.5px solid var(--m-border)",
                      background: confirmRemove ? "#DC2626" : "var(--m-surface)",
                      color: confirmRemove ? "#ffffff" : "#DC2626",
                      fontSize: 13.5,
                      fontWeight: 600,
                      gap: 6,
                    }}
                  >
                    <Trash2 size={14} />
                    <span>{removing ? "移除中…" : confirmRemove ? "再次点击确认移除好友" : "移除好友"}</span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </SwipeBackScreen>
  );
}
