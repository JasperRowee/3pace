import type { Friend, FriendRemoteControlPolicy, RemoteDebugPolicy, UserProfile } from "@3pace/shared";
import { BotAvatar, Button, Modal, PersonAvatar, SegmentedControl, cn } from "@3pace/ui";
import {
  Camera,
  Check,
  Copy,
  FolderKanban,
  Laptop,
  Link2,
  MessageSquare,
  Monitor,
  QrCode,
  ShieldCheck,
  Smartphone,
  Terminal,
  Trash2,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { desktopApi, type UserPresence } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import {
  RemoteDebugPolicySelector,
  getRemoteDebugPolicyOption,
  resolveFriendRemoteDebugPolicy,
} from "./RemoteDebugPolicySelector.tsx";
import { UsageHeatmapCard } from "./UsageHeatmapCard.tsx";

export type OpenProfileEventDetail =
  | { mode: "me" }
  | { mode: "friend"; friendId: string };

export function openProfileModal(detail: OpenProfileEventDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<OpenProfileEventDetail>("3pace:open-profile", { detail }));
}

type UserProfileExt = UserProfile & {
  bio?: string;
  presence?: UserPresence;
  publicBotIds?: string[];
};

type FriendExt = Friend & {
  bio?: string;
  presence?: UserPresence;
  removedByPeer?: boolean;
};

const PRESENCE_OPTIONS: Array<{ value: UserPresence; label: string; dot: string }> = [
  { value: "online", label: "在线", dot: "var(--status-online)" },
  { value: "focus", label: "专注中", dot: "var(--status-warning)" },
  { value: "busy", label: "忙碌", dot: "var(--status-danger)" },
];

const FRIEND_RC_POLICY_OPTIONS: Array<{ value: FriendRemoteControlPolicy; label: string }> = [
  { value: "off", label: "关闭" },
  { value: "ask", label: "每次询问" },
  { value: "direct", label: "直接允许" },
];

function formatDeviceLastSeen(ts?: number | null): string {
  if (!ts) return "离线";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚活跃";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return `${Math.floor(diffSec / 86400)} 天前`;
}

function truncateNodeId(id: string): string {
  if (id.length <= 32) return id;
  return `${id.slice(0, 18)}…${id.slice(-10)}`;
}

/** Resize & center-crop an image file to a compact 256×256 WebP/JPEG dataUrl (~15–30KB) for fast P2P sync. */
async function resizeAvatarFile(file: File, targetSize = 256): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("无法读取所选图片"));
      el.src = objectUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = targetSize;
    canvas.height = targetSize;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("画布初始化失败");

    const srcSide = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
    const sx = Math.max(0, Math.floor(((img.naturalWidth || img.width) - srcSide) / 2));
    const sy = Math.max(0, Math.floor(((img.naturalHeight || img.height) - srcSide) / 2));

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetSize, targetSize);
    ctx.drawImage(img, sx, sy, srcSide, srcSide, 0, 0, targetSize, targetSize);

    const webp = canvas.toDataURL("image/webp", 0.82);
    if (webp.startsWith("data:image/webp")) {
      return webp;
    }
    return canvas.toDataURL("image/jpeg", 0.82);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function AvatarCircle({
  name,
  avatarUrl,
  size = 68,
  presence,
}: {
  name: string;
  avatarUrl?: string | null;
  size?: number;
  presence?: UserPresence | "offline" | "removed";
}) {
  const initials = (name || "?").trim().slice(0, 2).toUpperCase() || "?";
  const dotColor =
    presence === "online"
      ? "var(--status-online)"
      : presence === "focus"
        ? "var(--status-warning)"
        : presence === "busy"
          ? "var(--status-danger)"
          : presence === "offline"
            ? "var(--ink-muted)"
            : null;

  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      {avatarUrl ? (
        <img
          src={avatarUrl}
          alt={name}
          className="h-full w-full rounded-full object-cover"
          style={{ border: "0.5px solid var(--edge-hairline)" }}
        />
      ) : (
        <span
          className="flex h-full w-full items-center justify-center rounded-full"
          style={{
            background: "var(--bg-raised)",
            color: "var(--ink-secondary)",
            border: "0.5px solid var(--edge-hairline)",
            fontSize: Math.round(size * 0.34),
            fontWeight: 500,
            letterSpacing: "-0.02em",
          }}
        >
          {initials}
        </span>
      )}
      {dotColor ? (
        <span
          className="absolute right-0.5 bottom-0.5 h-3.5 w-3.5 rounded-full"
          style={{
            background: dotColor,
            border: "2.5px solid var(--bg-elevated)",
          }}
        />
      ) : null}
    </span>
  );
}

export interface ProfileModalProps {
  open: boolean;
  mode: "me" | "friend";
  friendId?: string | null;
  onClose: () => void;
}

export function ProfileModal({ open, mode, friendId, onClose }: ProfileModalProps) {
  const { snapshot, refreshSnapshot, openThread } = useAppState();
  const me = snapshot.me as UserProfileExt;

  const friend = useMemo<FriendExt | null>(() => {
    if (mode !== "friend" || !friendId) return null;
    return (snapshot.friends.find((f) => f.id === friendId) as FriendExt | undefined) ?? null;
  }, [mode, friendId, snapshot.friends]);

  // Bots available for public card showcase
  const residentBots = useMemo(() => snapshot.bots, [snapshot.bots]);

  // Editable state for "me" mode
  const [name, setName] = useState("");
  const [bio, setBio] = useState("");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [presence, setPresence] = useState<UserPresence>("online");
  const [publicBotIds, setPublicBotIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [myShareCard, setMyShareCard] = useState("");
  const [friendQrUri, setFriendQrUri] = useState("");
  const [friendQrSvg, setFriendQrSvg] = useState("");
  const [copiedCard, setCopiedCard] = useState(false);
  const [copiedQrLink, setCopiedQrLink] = useState(false);

  // Friend remove state
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);

  // Remote collaboration permission state (independent for Remote Control vs Remote Bot Debug)
  const [optimisticRcPolicies, setOptimisticRcPolicies] = useState<Record<string, FriendRemoteControlPolicy>>({});
  const [savingRcFriendId, setSavingRcFriendId] = useState<string | null>(null);
  const [optimisticDebugPolicies, setOptimisticDebugPolicies] = useState<Record<string, RemoteDebugPolicy>>({});
  const [savingDebugFriendId, setSavingDebugFriendId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setSaveError(null);
    setConfirmRemove(false);
    setCopiedCard(false);
    setCopiedQrLink(false);
    setOptimisticRcPolicies({});
    setOptimisticDebugPolicies({});

    if (mode === "me") {
      setName(me.name || "");
      setBio(me.bio || "");
      setAvatarUrl(me.avatarUrl ?? null);
      setPresence(me.presence ?? "online");
      setPublicBotIds(Array.isArray(me.publicBotIds) ? me.publicBotIds : []);

      let cancelled = false;
      void desktopApi
        .getMyFriendCard()
        .then((card) => {
          if (!cancelled && card) {
            setMyShareCard(card.shareCard || card.nodeId || "");
            setFriendQrUri(card.friendQrUri || "");
            setFriendQrSvg(card.friendQrSvg || "");
          }
        })
        .catch(() => {
          // ignore
        });
      return () => {
        cancelled = true;
      };
    }
    return undefined;
  }, [open, mode, me.name, me.bio, me.avatarUrl, me.presence, me.publicBotIds]);

  const sharedGroups = useMemo(() => {
    if (!friend) return [];
    return snapshot.groups.filter((g) => g.memberFriendIds.includes(friend.id));
  }, [friend, snapshot.groups]);

  const sharedProjects = useMemo(() => {
    if (!friend) return [];
    return snapshot.projects.filter((p) => p.memberFriendIds.includes(friend.id));
  }, [friend, snapshot.projects]);

  const handleAvatarPicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setSaveError(null);
    try {
      const resized = await resizeAvatarFile(file, 256);
      setAvatarUrl(resized);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "头像处理失败");
    }
  };

  const togglePublicBot = (botId: string) => {
    setPublicBotIds((prev) =>
      prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId],
    );
  };

  const handleCopyNodeCard = async (value: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedCard(true);
      window.setTimeout(() => setCopiedCard(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleCopyFriendQrLink = async (value: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedQrLink(true);
      window.setTimeout(() => setCopiedQrLink(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSaveProfile = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setSaveError("请输入昵称");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const res = await desktopApi.updateMyProfile({
        name: trimmedName,
        bio: bio.trim(),
        avatarUrl,
        presence,
        publicBotIds,
      });
      if (!res.ok) {
        setSaveError(res.error || "保存失败，请稍后重试");
        return;
      }
      await refreshSnapshot();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveFriend = async () => {
    if (!friend) return;
    if (!confirmRemove) {
      setConfirmRemove(true);
      return;
    }
    setRemoving(true);
    try {
      const ok = await desktopApi.deleteFriend(friend.id);
      if (ok) {
        await refreshSnapshot();
        onClose();
      }
    } finally {
      setRemoving(false);
    }
  };

  const handleSetFriendRemoteControlPolicy = async (
    targetFriendId: string,
    nextPolicy: FriendRemoteControlPolicy,
  ) => {
    setOptimisticRcPolicies((prev) => ({ ...prev, [targetFriendId]: nextPolicy }));
    setSavingRcFriendId(targetFriendId);
    try {
      const res = await desktopApi.setFriendRemoteControlPolicy(targetFriendId, nextPolicy);
      if (res.ok) {
        await refreshSnapshot();
      } else {
        setOptimisticRcPolicies((prev) => {
          const copy = { ...prev };
          delete copy[targetFriendId];
          return copy;
        });
      }
    } finally {
      setSavingRcFriendId((curr) => (curr === targetFriendId ? null : curr));
    }
  };

  const handleSetFriendRemoteDebugPolicy = async (
    targetFriendId: string,
    policy: RemoteDebugPolicy,
  ) => {
    setOptimisticDebugPolicies((prev) => ({ ...prev, [targetFriendId]: policy }));
    setSavingDebugFriendId(targetFriendId);
    try {
      const res = await desktopApi.updateRemoteDebugGrants({ friendId: targetFriendId, policy });
      if (res.ok) {
        await refreshSnapshot();
      } else {
        setOptimisticDebugPolicies((prev) => {
          const copy = { ...prev };
          delete copy[targetFriendId];
          return copy;
        });
      }
    } finally {
      setSavingDebugFriendId((curr) => (curr === targetFriendId ? null : curr));
    }
  };

  const handleRevokeAllRemoteAccess = async (
    targetFriendId: string,
    hasRc: boolean,
    hasDebug: boolean,
  ) => {
    if (hasRc) {
      setOptimisticRcPolicies((prev) => ({ ...prev, [targetFriendId]: "off" }));
      setSavingRcFriendId(targetFriendId);
    }
    if (hasDebug) {
      setOptimisticDebugPolicies((prev) => ({ ...prev, [targetFriendId]: "off" }));
      setSavingDebugFriendId(targetFriendId);
    }
    try {
      const tasks: Array<Promise<unknown>> = [];
      if (hasRc) {
        tasks.push(desktopApi.setFriendRemoteControlPolicy(targetFriendId, "off"));
      }
      if (hasDebug) {
        tasks.push(desktopApi.updateRemoteDebugGrants({ friendId: targetFriendId, policy: "off" }));
      }
      await Promise.all(tasks);
      await refreshSnapshot();
    } finally {
      setSavingRcFriendId((curr) => (curr === targetFriendId ? null : curr));
      setSavingDebugFriendId((curr) => (curr === targetFriendId ? null : curr));
    }
  };

  const friendsWithRemoteGrants = useMemo(() => {
    return (snapshot.friends as FriendExt[])
      .filter((f) => {
        const removed = Boolean(f.removedByPeer || (f.status as string) === "removed");
        if (removed || f.status === "pending_in" || f.status === "pending_out") return false;
        const rcPolicy: FriendRemoteControlPolicy =
          optimisticRcPolicies[f.id] ?? f.remoteControlPolicy ?? "off";
        const debugPolicy: RemoteDebugPolicy =
          optimisticDebugPolicies[f.id] ?? resolveFriendRemoteDebugPolicy(snapshot.me, f.id);
        return rcPolicy !== "off" || debugPolicy !== "off";
      })
      .map((f) => ({
        friend: f,
        rcPolicy: (optimisticRcPolicies[f.id] ?? f.remoteControlPolicy ?? "off") as FriendRemoteControlPolicy,
        debugPolicy: (optimisticDebugPolicies[f.id] ??
          resolveFriendRemoteDebugPolicy(snapshot.me, f.id)) as RemoteDebugPolicy,
      }));
  }, [snapshot.friends, snapshot.me, optimisticRcPolicies, optimisticDebugPolicies]);

  if (mode === "friend") {
    const isRemoved = Boolean(friend?.removedByPeer || (friend?.status as string) === "removed");
    const isAcceptedFriend = Boolean(
      friend && !isRemoved && friend.status !== "pending_in" && friend.status !== "pending_out",
    );
    const friendRcPolicy: FriendRemoteControlPolicy = friend
      ? (optimisticRcPolicies[friend.id] ?? friend.remoteControlPolicy ?? "off")
      : "off";
    const friendDebugPolicy: RemoteDebugPolicy = friend
      ? (optimisticDebugPolicies[friend.id] ?? resolveFriendRemoteDebugPolicy(snapshot.me, friend.id))
      : "off";
    const statusBadge = !friend
      ? null
      : isRemoved
        ? { label: "已解除好友", bg: "var(--bg-subtle)", color: "var(--ink-tertiary)", dot: "var(--ink-muted)" }
        : friend.status === "online"
          ? {
              label:
                friend.presence === "focus"
                  ? "专注中"
                  : friend.presence === "busy"
                    ? "忙碌"
                    : "在线",
              bg: "color-mix(in srgb, var(--status-online) 12%, transparent)",
              color: "var(--status-online)",
              dot:
                friend.presence === "focus"
                  ? "var(--status-warning)"
                  : friend.presence === "busy"
                    ? "var(--status-danger)"
                    : "var(--status-online)",
            }
          : friend.status === "pending_out"
            ? { label: "等待验证", bg: "var(--bg-subtle)", color: "var(--ink-secondary)", dot: "var(--status-warning)" }
            : friend.status === "pending_in"
              ? { label: "好友申请中", bg: "var(--bg-subtle)", color: "var(--ink-secondary)", dot: "var(--status-warning)" }
              : { label: "离线", bg: "var(--bg-subtle)", color: "var(--ink-tertiary)", dot: "var(--ink-muted)" };

    return (
      <Modal
        open={open}
        onClose={onClose}
        title="好友名片"
        widthClass="max-w-[460px]"
        footer={
          friend ? (
            <div className="flex w-full items-center justify-between gap-2">
              <Button
                variant={confirmRemove ? "danger" : "ghost"}
                onClick={() => void handleRemoveFriend()}
                disabled={removing}
              >
                <Trash2 size={13.5} />
                {removing ? "移除中…" : confirmRemove ? "确认移除好友" : "移除好友"}
              </Button>
              <div className="flex items-center gap-2">
                <Button variant="ghost" onClick={onClose}>
                  关闭
                </Button>
                {friend.dmThreadId && !isRemoved ? (
                  <Button
                    variant="primary"
                    onClick={() => {
                      openThread(friend.dmThreadId);
                      onClose();
                    }}
                  >
                    <MessageSquare size={13.5} />
                    发消息
                  </Button>
                ) : null}
              </div>
            </div>
          ) : (
            <Button variant="ghost" onClick={onClose}>
              关闭
            </Button>
          )
        }
      >
        {!friend ? (
          <div className="py-8 text-center" style={{ fontSize: 13.5, color: "var(--ink-tertiary)" }}>
            未找到该好友信息
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            {/* Header identity */}
            <div className="flex items-center gap-4">
              <AvatarCircle
                name={friend.name}
                avatarUrl={friend.avatarUrl}
                size={68}
                presence={
                  isRemoved
                    ? "removed"
                    : friend.status === "online"
                      ? friend.presence ?? "online"
                      : "offline"
                }
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="truncate" style={{ fontSize: 18, fontWeight: 550, color: "var(--ink-primary)" }}>
                    {friend.name}
                  </div>
                  {statusBadge ? (
                    <span
                      className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5"
                      style={{
                        fontSize: 11,
                        fontWeight: 500,
                        background: statusBadge.bg,
                        color: statusBadge.color,
                      }}
                    >
                      <span className="h-1.5 w-1.5 rounded-full" style={{ background: statusBadge.dot }} />
                      {statusBadge.label}
                    </span>
                  ) : null}
                </div>
                <p
                  className="mt-1.5"
                  style={{
                    fontSize: 13,
                    lineHeight: 1.5,
                    color: friend.bio || friend.note ? "var(--ink-secondary)" : "var(--ink-muted)",
                  }}
                >
                  {friend.bio || friend.note || "对方暂未填写个人简介"}
                </p>
              </div>
            </div>

            {/* Node ID card */}
            {friend.irohNodeId ? (
              <div
                className="flex items-center justify-between gap-2 rounded-[12px] px-3.5 py-2.5"
                style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="min-w-0">
                  <div style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>节点名片</div>
                  <div
                    className="font-mono-code truncate"
                    style={{ fontSize: 12, color: "var(--ink-primary)", marginTop: 1 }}
                    title={friend.irohNodeId}
                  >
                    {truncateNodeId(friend.irohNodeId)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopyNodeCard(friend.irohNodeId)}
                  className="tp-btn tp-btn-secondary tp-btn-xs shrink-0"
                >
                  {copiedCard ? <Check size={12} /> : <Copy size={12} />}
                  {copiedCard ? "已复制" : "复制"}
                </button>
              </div>
            ) : null}

            {/* Shared groups & projects */}
            <div className="flex flex-col gap-3">
              <div>
                <div className="mb-2 flex items-center gap-1.5" style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                  <Users size={13} />
                  <span>共同群聊（{sharedGroups.length}）</span>
                </div>
                {sharedGroups.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>暂无共同群聊</div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {sharedGroups.map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => {
                          openThread(g.threadId);
                          onClose();
                        }}
                        className="tp-press inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 cursor-pointer"
                        style={{
                          fontSize: 12,
                          fontWeight: 500,
                          background: "var(--bg-panel)",
                          border: "0.5px solid var(--edge-hairline)",
                          color: "var(--ink-primary)",
                        }}
                      >
                        <Users size={11.5} style={{ color: "var(--ink-tertiary)" }} />
                        <span>{g.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <div className="mb-2 flex items-center gap-1.5" style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                  <FolderKanban size={13} />
                  <span>共同项目（{sharedProjects.length}）</span>
                </div>
                {sharedProjects.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>暂无共同项目</div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {sharedProjects.map((p) => (
                      <span
                        key={p.id}
                        className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1"
                        style={{
                          fontSize: 12,
                          fontWeight: 500,
                          background: "var(--bg-panel)",
                          border: "0.5px solid var(--edge-hairline)",
                          color: "var(--ink-primary)",
                        }}
                      >
                        <FolderKanban size={11.5} style={{ color: "var(--ink-tertiary)" }} />
                        <span>{p.name}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Remote Collaboration Permissions (for accepted, non-removed friends) */}
            {isAcceptedFriend ? (
              <div
                className="flex flex-col gap-3 rounded-[14px] p-3.5"
                style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                    <ShieldCheck size={13.5} style={{ color: "var(--ink-secondary)" }} />
                    <span>远程协作权限</span>
                  </div>
                  <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                    两项独立生效
                  </span>
                </div>

                {/* Permission 1: Remote Control My Computer */}
                <div
                  className="flex flex-col gap-2 pt-2.5"
                  style={{
                    borderTop: "0.5px solid var(--edge-hairline)",
                    opacity: savingRcFriendId === friend.id ? 0.72 : 1,
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                        <Monitor size={13} style={{ color: "var(--ink-secondary)" }} />
                        <span>远程控制我的电脑</span>
                      </div>
                      <div className="mt-0.5" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                        允许对方发起屏幕查看与远程操控
                      </div>
                    </div>
                    <SegmentedControl
                      value={friendRcPolicy}
                      onChange={(next) => void handleSetFriendRemoteControlPolicy(friend.id, next)}
                      options={FRIEND_RC_POLICY_OPTIONS}
                    />
                  </div>
                </div>

                {/* Permission 2: Remote Debug My Bot */}
                <div
                  className="flex flex-col gap-2 pt-2.5"
                  style={{
                    borderTop: "0.5px solid var(--edge-hairline)",
                    opacity: savingDebugFriendId === friend.id ? 0.72 : 1,
                  }}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                      <Terminal size={13} style={{ color: "var(--ink-secondary)" }} />
                      <span>远程调试我的 Bot</span>
                    </div>
                    <div className="mt-0.5" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                      {getRemoteDebugPolicyOption(friendDebugPolicy).description}
                    </div>
                  </div>
                  <RemoteDebugPolicySelector
                    compact
                    value={friendDebugPolicy}
                    disabled={savingDebugFriendId === friend.id}
                    onChange={(policy) => void handleSetFriendRemoteDebugPolicy(friend.id, policy)}
                  />
                </div>
              </div>
            ) : null}
          </div>
        )}
      </Modal>
    );
  }

  // My Profile ("me") mode
  const effectiveNodeCard = myShareCard || me.irohNodeId || "iroh://local";
  const activePresenceOpt =
    PRESENCE_OPTIONS.find((opt) => opt.value === presence) ?? PRESENCE_OPTIONS[0]!;
  const pairedDevices = me.pairedDevices ?? [];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="我的主页与名片"
      subtitle="你的头像、昵称与在线状态会通过 P2P 自动同步给好友。"
      widthClass="max-w-[560px]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void handleSaveProfile()} disabled={saving || !name.trim()}>
            {saving ? "保存中…" : "保存资料"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Crisp Header Card: Avatar, Display Name, Online Badge & Inline Presence */}
        <div
          className="flex flex-col gap-3.5 rounded-[14px] p-4"
          style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="group relative shrink-0 rounded-full border-0 bg-transparent p-0 cursor-pointer outline-none"
              title="点击更换头像"
            >
              <AvatarCircle name={name || me.name || "我"} avatarUrl={avatarUrl} size={68} presence={presence} />
              <span
                className="absolute inset-0 flex items-center justify-center rounded-full opacity-0 transition-opacity group-hover:opacity-100"
                style={{ background: "rgba(0, 0, 0, 0.45)", color: "#ffffff" }}
              >
                <Camera size={18} />
              </span>
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="hidden"
              onChange={(e) => void handleAvatarPicked(e)}
            />

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="truncate"
                  style={{ fontSize: 16.5, fontWeight: 600, color: "var(--ink-primary)" }}
                >
                  {name.trim() || me.name || "未命名"}
                </span>
                <span
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5"
                  style={{
                    fontSize: 11,
                    fontWeight: 500,
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                    color: "var(--ink-secondary)",
                  }}
                >
                  <span className="h-1.5 w-1.5 rounded-full" style={{ background: activePresenceOpt.dot }} />
                  {activePresenceOpt.label}
                </span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="tp-btn tp-btn-secondary tp-btn-xs"
                >
                  <Camera size={12} />
                  更换头像
                </button>
                {avatarUrl ? (
                  <button
                    type="button"
                    onClick={() => setAvatarUrl(null)}
                    className="border-0 bg-transparent px-1.5 py-1 cursor-pointer hover:underline"
                    style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}
                  >
                    恢复默认
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => void handleCopyNodeCard(effectiveNodeCard)}
                  className="tp-btn tp-btn-secondary tp-btn-xs"
                >
                  {copiedCard ? <Check size={12} /> : <Copy size={12} />}
                  {copiedCard ? "已复制名片" : "复制节点名片"}
                </button>
              </div>
            </div>
          </div>

          {/* Presence Selector + Editable Name & Bio */}
          <div
            className="flex flex-col gap-3 pt-3"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                在线状态
              </span>
              <div className="flex items-center gap-1.5">
                {PRESENCE_OPTIONS.map((opt) => {
                  const selected = presence === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setPresence(opt.value)}
                      className={cn(
                        "tp-press inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 cursor-pointer transition-colors",
                      )}
                      style={{
                        fontSize: 11.5,
                        fontWeight: selected ? 500 : 400,
                        background: selected ? "var(--ink-primary)" : "var(--bg-elevated)",
                        color: selected ? "var(--bg-canvas)" : "var(--ink-secondary)",
                        border: selected ? "0.5px solid var(--ink-primary)" : "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <span className="h-1.5 w-1.5 rounded-full" style={{ background: opt.dot }} />
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5">
              <div>
                <label className="mb-1 block" style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                  昵称
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="你的名字"
                  className="tp-input w-full"
                  style={{ background: "var(--bg-elevated)" }}
                />
              </div>
              <div>
                <label className="mb-1 block" style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                  个人简介 / 签名
                </label>
                <textarea
                  rows={2}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="一句话介绍你正在做的事，好友查看名片时可见"
                  className="tp-textarea w-full resize-none rounded-[10px] px-3 py-2 leading-relaxed"
                  style={{
                    height: "auto",
                    minHeight: 62,
                    borderRadius: 10,
                    padding: "8px 12px",
                    lineHeight: 1.55,
                    resize: "none",
                    background: "var(--bg-elevated)",
                  }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Scan-to-Add-Friend QR & Node Card */}
        <div
          className="flex flex-col gap-3 rounded-[14px] p-3.5"
          style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
              <QrCode size={13.5} style={{ color: "var(--ink-secondary)" }} />
              <span>扫码加好友 · 节点名片</span>
            </div>
            <div className="flex items-center gap-1.5">
              {friendQrUri ? (
                <button
                  type="button"
                  onClick={() => void handleCopyFriendQrLink(friendQrUri)}
                  className="tp-btn tp-btn-secondary tp-btn-xs shrink-0"
                >
                  {copiedQrLink ? <Check size={12} /> : <Link2 size={12} />}
                  {copiedQrLink ? "已复制链接" : "复制加好友链接"}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => void handleCopyNodeCard(effectiveNodeCard)}
                className="tp-btn tp-btn-secondary tp-btn-xs shrink-0"
              >
                {copiedCard ? <Check size={12} /> : <Copy size={12} />}
                {copiedCard ? "已复制" : "复制名片"}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-4">
            <div
              className="flex h-[116px] w-[116px] shrink-0 items-center justify-center overflow-hidden rounded-[12px] p-2"
              style={{
                background: "#ffffff",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              {friendQrSvg ? (
                <div
                  className="h-full w-full [&>svg]:h-full [&>svg]:w-full"
                  aria-label="扫码加好友二维码"
                  dangerouslySetInnerHTML={{ __html: friendQrSvg }}
                />
              ) : (
                <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>生成中…</span>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                使用 3pace 扫一扫添加好友
              </div>
              <div className="mt-1" style={{ fontSize: 11.5, lineHeight: 1.5, color: "var(--ink-tertiary)" }}>
                支持手机端扫码或桌面端粘贴链接，通过点对点直连建立好友关系。
              </div>
              <div className="mt-2.5">
                <div style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>我的节点名片</div>
                <div
                  className="font-mono-code truncate"
                  style={{ fontSize: 11.5, color: "var(--ink-secondary)", marginTop: 1 }}
                  title={effectiveNodeCard}
                >
                  {truncateNodeId(effectiveNodeCard)}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Paired Devices List */}
        <div
          className="flex flex-col gap-2.5 rounded-[14px] p-3.5"
          style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
              <Laptop size={13.5} style={{ color: "var(--ink-secondary)" }} />
              <span>已配对设备</span>
            </div>
            <span className="tp-tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
              {pairedDevices.length > 0 ? `${pairedDevices.length} 台` : "当前本机"}
            </span>
          </div>

          {pairedDevices.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
              暂未配对其他设备，可在「设置 → 设备连接」中扫码配对手机或副机。
            </div>
          ) : (
            <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
              {pairedDevices.map((dev) => (
                <div
                  key={dev.id}
                  className="flex items-center justify-between gap-3 py-2 first:pt-1 last:pb-0"
                  style={{ borderColor: "var(--edge-hairline)" }}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px]"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                        color: "var(--ink-secondary)",
                      }}
                    >
                      {dev.platform === "ios" ? <Smartphone size={13.5} /> : <Laptop size={13.5} />}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                        {dev.name}
                      </div>
                      <div style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                        {dev.platform === "ios" ? "iOS" : "macOS"}
                      </div>
                    </div>
                  </div>
                  <span
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5"
                    style={{
                      fontSize: 11,
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      color: dev.online ? "var(--ink-primary)" : "var(--ink-muted)",
                    }}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ background: dev.online ? "var(--status-online)" : "var(--edge-strong)" }}
                    />
                    {dev.online ? "在线" : formatDeviceLastSeen(dev.lastSeenAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Outbound Remote Permissions Overview */}
        <div
          className="flex flex-col gap-2.5 rounded-[14px] p-3.5"
          style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
              <ShieldCheck size={13.5} style={{ color: "var(--ink-secondary)" }} />
              <span>对外远程权限一览</span>
            </div>
            <span className="tp-tabular" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
              {friendsWithRemoteGrants.length > 0
                ? `已授权 ${friendsWithRemoteGrants.length} 位好友`
                : "暂无对外授权"}
            </span>
          </div>

          {friendsWithRemoteGrants.length === 0 ? (
            <div style={{ fontSize: 12, lineHeight: 1.5, color: "var(--ink-muted)" }}>
              目前未向任何好友开放「远程控制电脑」或「远程调试 Bot」权限；可在任意好友名片中单独开启。
            </div>
          ) : (
            <div className="flex flex-col divide-y" style={{ borderColor: "var(--edge-hairline)" }}>
              {friendsWithRemoteGrants.map(({ friend: f, rcPolicy, debugPolicy }) => {
                const isBusy = savingRcFriendId === f.id || savingDebugFriendId === f.id;
                return (
                  <div
                    key={f.id}
                    className="flex flex-col gap-2.5 py-2.5 first:pt-1 last:pb-0"
                    style={{ borderColor: "var(--edge-hairline)", opacity: isBusy ? 0.72 : 1 }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <PersonAvatar
                          name={f.name}
                          avatarUrl={f.avatarUrl}
                          size={26}
                          online={f.status === "online"}
                        />
                        <span className="truncate" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                          {f.name}
                        </span>
                        <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                          {f.status === "online" ? "在线" : "离线"}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void handleRevokeAllRemoteAccess(
                            f.id,
                            rcPolicy !== "off",
                            debugPolicy !== "off",
                          )
                        }
                        className="tp-btn tp-btn-secondary tp-btn-xs shrink-0"
                      >
                        一键撤销
                      </button>
                    </div>

                    <div className="flex flex-col gap-1.5 pl-8">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5" style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
                          <Monitor size={12} style={{ color: "var(--ink-tertiary)" }} />
                          远程控制电脑
                        </span>
                        <SegmentedControl
                          value={rcPolicy}
                          onChange={(next) => void handleSetFriendRemoteControlPolicy(f.id, next)}
                          options={FRIEND_RC_POLICY_OPTIONS}
                        />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5" style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
                          <Terminal size={12} style={{ color: "var(--ink-tertiary)" }} />
                          远程调试 Bot
                        </span>
                        <RemoteDebugPolicySelector
                          compact
                          value={debugPolicy}
                          disabled={savingDebugFriendId === f.id}
                          onChange={(policy) => void handleSetFriendRemoteDebugPolicy(f.id, policy)}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Codex-style Global AI Activity Heatmap */}
        <UsageHeatmapCard title="AI 协作活跃热力图" />

        {/* Public Resident Bots */}
        {residentBots.length > 0 ? (
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                对外展示主力 Bot（可选）
              </span>
              <span style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                已选 {publicBotIds.length} 个
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {residentBots.map((bot) => {
                const selected = publicBotIds.includes(bot.id);
                return (
                  <button
                    key={bot.id}
                    type="button"
                    onClick={() => togglePublicBot(bot.id)}
                    className="tp-press inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 cursor-pointer transition-colors"
                    style={{
                      fontSize: 12,
                      fontWeight: selected ? 500 : 400,
                      background: selected ? "var(--ink-primary)" : "var(--bg-panel)",
                      color: selected ? "var(--bg-canvas)" : "var(--ink-secondary)",
                      border: selected ? "0.5px solid var(--ink-primary)" : "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <BotAvatar bot={bot} size={16} />
                    <span>{bot.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {saveError ? (
          <div style={{ fontSize: 12, color: "var(--status-danger)" }}>{saveError}</div>
        ) : null}
      </div>
    </Modal>
  );
}
