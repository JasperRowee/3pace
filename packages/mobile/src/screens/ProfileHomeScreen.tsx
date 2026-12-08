import React, { useEffect, useMemo, useRef, useState } from "react";
import type { AppBootstrapSnapshot, Friend, FriendRemoteControlPolicy, RemoteDebugPolicy } from "@3pace/shared";
import { BotAvatar, PersonAvatar, Switch } from "@3pace/ui";
import {
  ArrowLeft,
  Camera,
  Check,
  Copy,
  FolderKanban,
  Link2,
  MessageSquare,
  Monitor,
  QrCode,
  Terminal,
  Trash2,
  Users,
} from "lucide-react";
import { resolveAuthedMediaUrl, type MobileApiClient } from "../api.ts";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";
import { formatShortTime } from "../format.ts";

type UserPresence = "online" | "focus" | "busy";

const PRESENCE_OPTIONS: Array<{ value: UserPresence; label: string; dot: string }> = [
  { value: "online", label: "在线", dot: "var(--status-online)" },
  { value: "focus", label: "专注中", dot: "var(--status-warning)" },
  { value: "busy", label: "忙碌", dot: "var(--status-danger)" },
];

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

async function cropAvatarTo256Jpeg(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("无法读取图片"));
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
    return canvas.toDataURL("image/jpeg", 0.84);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function truncateNodeId(id: string): string {
  if (id.length <= 34) return id;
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
  borderRadius: 20,
  border: "0.5px solid rgba(0, 0, 0, 0.045)",
  background: "var(--m-surface)",
  boxShadow: "0 4px 20px rgba(0, 0, 0, 0.06), 0 1px 3px rgba(0, 0, 0, 0.03)",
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
  const me = snapshot.me as AppBootstrapSnapshot["me"] & { publicBotIds?: string[] };

  // "me" mode state
  const [name, setName] = useState(me.name || "");
  const [bio, setBio] = useState(me.bio || "");
  const [presence, setPresence] = useState<UserPresence>(me.presence ?? "online");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(me.avatarUrl ?? null);
  const [publicBotIds, setPublicBotIds] = useState<string[]>(
    Array.isArray(me.publicBotIds) ? me.publicBotIds : [],
  );
  const [saving, setSaving] = useState(false);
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
    setRemotePolicyOverride(null);
    setRemoteDebugPolicyOverride(null);
  }, [friend?.id]);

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

  const residentBots = useMemo(
    () => snapshot.bots.filter((b) => !b.isRemoteFriendBot),
    [snapshot.bots],
  );

  const sharedGroups = useMemo(() => {
    if (!friend) return [];
    return snapshot.groups.filter((g) => g.memberFriendIds.includes(friend.id));
  }, [friend, snapshot.groups]);

  const sharedProjects = useMemo(() => {
    if (!friend) return [];
    return snapshot.projects.filter((p) => p.memberFriendIds.includes(friend.id));
  }, [friend, snapshot.projects]);

  const copyText = async (text: string, which: "card" | "link") => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // ignore
    }
    if (which === "card") {
      setCopiedCard(true);
      window.setTimeout(() => setCopiedCard(false), 1500);
    } else {
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1500);
    }
  };

  const handleAvatarPicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const dataUrl = await cropAvatarTo256Jpeg(file);
      setAvatarUrl(dataUrl);
    } catch {
      // ignore
    }
  };

  const handleSaveMe = async () => {
    if (!api || !name.trim() || saving) return;
    setSaving(true);
    try {
      const ok = await api.updateMe({
        name: name.trim(),
        bio: bio.trim(),
        presence,
        avatarUrl,
        publicBotIds,
      });
      if (ok) {
        await onRefresh?.();
        setSavedToast(true);
        window.setTimeout(() => setSavedToast(false), 1800);
      }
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

  const togglePublicBot = (botId: string) => {
    setPublicBotIds((prev) =>
      prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId],
    );
  };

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

            <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: "-0.02em" }}>
              {mode === "me" ? "我的主页与名片" : "好友主页"}
            </span>

            {mode === "me" && api ? (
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
                  fontWeight: 620,
                  opacity: saving || !name.trim() ? 0.5 : 1,
                }}
              >
                {saving ? "保存中…" : savedToast ? "已同步" : "保存"}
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
              {/* 1. Identity & Presence Card */}
              <div style={{ ...CARD_STYLE, padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    style={{ display: "none" }}
                    onChange={(e) => void handleAvatarPicked(e)}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    aria-label="更换头像"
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
                      name={name || me.name}
                      avatarUrl={resolveMediaUrl(avatarUrl, apiBase)}
                      size={66}
                      online={me.p2pOnline}
                    />
                    <span
                      style={{
                        position: "absolute",
                        right: -2,
                        bottom: -2,
                        width: 24,
                        height: 24,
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
                      <Camera size={12} />
                    </span>
                  </button>

                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="tp-tap"
                        style={{
                          height: 28,
                          minHeight: 28,
                          padding: "0 11px",
                          borderRadius: 999,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-card-soft)",
                          color: "var(--m-ink)",
                          fontSize: 12,
                          fontWeight: 600,
                        }}
                      >
                        更换头像
                      </button>
                      {avatarUrl && (
                        <button
                          type="button"
                          onClick={() => setAvatarUrl(null)}
                          style={{
                            border: "none",
                            background: "transparent",
                            color: "var(--m-ink-3)",
                            fontSize: 12,
                            cursor: "pointer",
                          }}
                        >
                          恢复默认
                        </button>
                      )}
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 5, lineHeight: 1.4 }}>
                      自动压缩为 256×256 头像，通过 P2P 自动同步给好友
                    </div>
                  </div>
                </div>

                <div>
                  <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "var(--m-ink-3)", marginBottom: 5 }}>
                    昵称
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="你的名字"
                    style={{
                      width: "100%",
                      height: 40,
                      borderRadius: 12,
                      border: "1px solid var(--m-border)",
                      background: "var(--m-card-soft)",
                      color: "var(--m-ink)",
                      padding: "0 12px",
                      fontSize: 14.5,
                      outline: "none",
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "var(--m-ink-3)", marginBottom: 5 }}>
                    个人简介 / 签名
                  </label>
                  <textarea
                    rows={2}
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    placeholder="一句话介绍你正在做的事，好友查看名片时可见"
                    style={{
                      width: "100%",
                      borderRadius: 12,
                      border: "1px solid var(--m-border)",
                      background: "var(--m-card-soft)",
                      color: "var(--m-ink)",
                      padding: "9px 12px",
                      fontSize: 14,
                      lineHeight: 1.45,
                      resize: "none",
                      outline: "none",
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: "block", fontSize: 12, fontWeight: 600, color: "var(--m-ink-3)", marginBottom: 6 }}>
                    在线状态
                  </label>
                  <div style={{ display: "flex", gap: 8 }}>
                    {PRESENCE_OPTIONS.map((opt) => {
                      const active = presence === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setPresence(opt.value)}
                          className="tp-tap"
                          style={{
                            flex: 1,
                            height: 34,
                            minHeight: 34,
                            borderRadius: 999,
                            border: active ? "none" : "0.5px solid var(--m-border)",
                            background: active ? "var(--m-capsule-bg)" : "var(--m-card-soft)",
                            color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                            fontSize: 12.5,
                            fontWeight: active ? 640 : 540,
                            gap: 5,
                          }}
                        >
                          <span style={{ width: 7, height: 7, borderRadius: 999, background: opt.dot }} />
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* 2. Scan-to-Add-Friend QR & Node Card */}
              <div style={{ ...CARD_STYLE, padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13.5, fontWeight: 660 }}>
                    <QrCode size={15} />
                    <span>扫码加好友</span>
                  </div>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    {friendQrUri && (
                      <button
                        type="button"
                        onClick={() => void copyText(friendQrUri, "link")}
                        className="tp-tap"
                        style={{
                          height: 26,
                          minHeight: 26,
                          padding: "0 9px",
                          borderRadius: 999,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-card-soft)",
                          color: "var(--m-ink)",
                          fontSize: 11,
                          fontWeight: 600,
                          gap: 3.5,
                        }}
                      >
                        {copiedLink ? <Check size={11} /> : <Link2 size={11} />}
                        <span>{copiedLink ? "已复制链接" : "复制链接"}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void copyText(shareCard || me.irohNodeId, "card")}
                      className="tp-tap"
                      style={{
                        height: 26,
                        minHeight: 26,
                        padding: "0 9px",
                        borderRadius: 999,
                        border: "0.5px solid var(--m-border)",
                        background: "var(--m-card-soft)",
                        color: "var(--m-ink)",
                        fontSize: 11,
                        fontWeight: 600,
                        gap: 3.5,
                      }}
                    >
                      {copiedCard ? <Check size={11} /> : <Copy size={11} />}
                      <span>{copiedCard ? "已复制" : "复制名片"}</span>
                    </button>
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                  <div
                    style={{
                      width: 116,
                      height: 116,
                      borderRadius: 14,
                      background: "#ffffff",
                      border: "0.5px solid var(--m-border)",
                      padding: 8,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    {friendQrSvg ? (
                      <div
                        style={{ width: "100%", height: "100%" }}
                        dangerouslySetInnerHTML={{ __html: friendQrSvg }}
                      />
                    ) : (
                      <span style={{ fontSize: 11, color: "var(--m-ink-3)" }}>加载二维码…</span>
                    )}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 620, color: "var(--m-ink)" }}>
                      使用 3pace 扫一扫加好友
                    </div>
                    <div style={{ fontSize: 12, color: "var(--m-ink-3)", marginTop: 4, lineHeight: 1.45 }}>
                      支持手机扫码或桌面端粘贴链接，通过点对点直连建立好友关系。
                    </div>
                    <div
                      style={{
                        marginTop: 8,
                        fontSize: 11,
                        fontFamily: "var(--font-mono)",
                        color: "var(--m-ink-2)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {truncateNodeId(shareCard || me.irohNodeId || "iroh://local")}
                    </div>
                  </div>
                </div>
              </div>

              {/* 3. Public Resident Bots Showcase */}
              {residentBots.length > 0 && (
                <div style={{ ...CARD_STYLE, padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ fontSize: 13.5, fontWeight: 660 }}>对外展示主力 Bot</span>
                    <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                      已选 {publicBotIds.length} 个
                    </span>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
                    {residentBots.map((bot) => {
                      const selected = publicBotIds.includes(bot.id);
                      return (
                        <button
                          key={bot.id}
                          type="button"
                          onClick={() => togglePublicBot(bot.id)}
                          className="tp-tap"
                          style={{
                            height: 32,
                            minHeight: 32,
                            padding: "0 11px 0 7px",
                            borderRadius: 999,
                            border: selected ? "none" : "0.5px solid var(--m-border)",
                            background: selected ? "var(--m-capsule-bg)" : "var(--m-card-soft)",
                            color: selected ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                            fontSize: 12.5,
                            fontWeight: selected ? 620 : 520,
                            gap: 6,
                          }}
                        >
                          <BotAvatar bot={bot} size={18} />
                          <span>{bot.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          ) : !friend ? (
            <div style={{ padding: "48px 16px", textAlign: "center", fontSize: 13.5, color: "var(--m-ink-3)" }}>
              未找到该好友信息
            </div>
          ) : (
            <>
              {/* Friend Identity Card */}
              <div style={{ ...CARD_STYLE, padding: 18, display: "flex", alignItems: "center", gap: 14 }}>
                <PersonAvatar
                  name={friend.name}
                  avatarUrl={resolveMediaUrl(friend.avatarUrl, apiBase)}
                  size={64}
                  online={friend.status === "online"}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                    <span style={{ fontSize: 18.5, fontWeight: 720, letterSpacing: "-0.02em" }}>
                      {friend.name}
                    </span>
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        fontSize: 11,
                        fontWeight: 500,
                        padding: "2px 8px",
                        borderRadius: 999,
                        background: "var(--m-subtle)",
                        color: friend.status === "online" ? "var(--status-online)" : "var(--m-ink-3)",
                      }}
                    >
                      <span
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: 999,
                          background: friend.status === "online" ? "var(--status-online)" : "var(--m-ink-muted)",
                        }}
                      />
                      <span>{friend.status === "online" ? "在线" : "离线"}</span>
                    </span>
                  </div>
                  {friend.status !== "online" && friend.lastSeenAt && (
                    <div className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 3 }}>
                      最后在线 {formatShortTime(friend.lastSeenAt)}
                    </div>
                  )}
                  <div style={{ fontSize: 13, color: "var(--m-ink-2)", marginTop: 5, lineHeight: 1.45 }}>
                    {friend.bio || friend.note || "对方暂未填写个人简介"}
                  </div>
                </div>
              </div>

              {/* Friend Node Card */}
              {friend.irohNodeId && (
                <div
                  style={{
                    ...CARD_STYLE,
                    padding: "12px 15px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>节点名片</div>
                    <div
                      style={{
                        fontSize: 12,
                        fontFamily: "var(--font-mono)",
                        color: "var(--m-ink)",
                        marginTop: 2,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {truncateNodeId(friend.irohNodeId)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyText(friend.irohNodeId, "card")}
                    className="tp-tap"
                    style={{
                      height: 28,
                      minHeight: 28,
                      padding: "0 10px",
                      borderRadius: 999,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-card-soft)",
                      color: "var(--m-ink)",
                      fontSize: 11.5,
                      fontWeight: 600,
                      gap: 4,
                      flexShrink: 0,
                    }}
                  >
                    {copiedCard ? <Check size={11} /> : <Copy size={11} />}
                    <span>{copiedCard ? "已复制" : "复制"}</span>
                  </button>
                </div>
              )}

              {/* Shared Groups & Shared Projects */}
              <div style={{ ...CARD_STYLE, padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 640, color: "var(--m-ink-2)", marginBottom: 8 }}>
                    <Users size={13.5} />
                    <span>共同群聊（{sharedGroups.length}）</span>
                  </div>
                  {sharedGroups.length === 0 ? (
                    <div style={{ fontSize: 12.5, color: "var(--m-ink-3)" }}>暂无共同群聊</div>
                  ) : (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
                      {sharedGroups.map((g) => (
                        <button
                          key={g.id}
                          type="button"
                          onClick={() => {
                            onOpenThread?.(g.threadId);
                            onBack();
                          }}
                          className="tp-tap"
                          style={{
                            height: 30,
                            minHeight: 30,
                            padding: "0 11px",
                            borderRadius: 999,
                            border: "0.5px solid var(--m-border)",
                            background: "var(--m-card-soft)",
                            color: "var(--m-ink)",
                            fontSize: 12.5,
                            fontWeight: 560,
                            gap: 5,
                          }}
                        >
                          <Users size={11.5} style={{ color: "var(--m-ink-3)" }} />
                          <span>{g.name}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="tp-hairline-t" style={{ paddingTop: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 640, color: "var(--m-ink-2)", marginBottom: 8 }}>
                    <FolderKanban size={13.5} />
                    <span>共同项目（{sharedProjects.length}）</span>
                  </div>
                  {sharedProjects.length === 0 ? (
                    <div style={{ fontSize: 12.5, color: "var(--m-ink-3)" }}>暂无共同项目</div>
                  ) : (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
                      {sharedProjects.map((p) => (
                        <span
                          key={p.id}
                          style={{
                            height: 28,
                            padding: "0 10px",
                            borderRadius: 999,
                            border: "0.5px solid var(--m-border)",
                            background: "var(--m-card-soft)",
                            color: "var(--m-ink)",
                            fontSize: 12,
                            fontWeight: 560,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 5,
                          }}
                        >
                          <FolderKanban size={11.5} style={{ color: "var(--m-ink-3)" }} />
                          <span>{p.name}</span>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Friend Remote Permissions: Screen Control & Bot Remote Debug */}
              {api && !friend.removedByPeer && friend.status !== "pending_in" && friend.status !== "pending_out" && (
                <div style={{ ...CARD_STYLE, padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <Monitor size={15} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13.5, fontWeight: 620, color: "var(--m-ink)" }}>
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
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        <Terminal size={15} style={{ color: "var(--m-ink-2)", flexShrink: 0 }} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 13.5, fontWeight: 620, color: "var(--m-ink)" }}>
                            远程调试我的 Bot
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 1 }}>
                            {activeRemoteDebugMeta.hint}
                          </div>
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
                {friend.dmThreadId && !friend.removedByPeer && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenThread?.(friend.dmThreadId);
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
                      fontWeight: 640,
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
                      fontWeight: 620,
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
