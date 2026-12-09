import type { Friend, UsageHeatmapDay, UserProfile } from "@3pace/shared";
import { Button, Modal } from "@3pace/ui";
import {
  Camera,
  Check,
  Copy,
  Link2,
  MessageSquare,
  QrCode,
  Tag,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { ThreePaceActivitySection } from "./ThreePaceActivitySection.tsx";

export type OpenProfileEventDetail =
  | { mode: "me" }
  | { mode: "friend"; friendId: string };

export function openProfileModal(detail: OpenProfileEventDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<OpenProfileEventDetail>("3pace:open-profile", { detail }));
}

type UserProfileExt = UserProfile & {
  bio?: string;
};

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
    if (webp.startsWith("data:image/webp")) return webp;
    return canvas.toDataURL("image/jpeg", 0.82);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function AvatarCircle({
  name,
  avatarUrl,
  size = 64,
}: {
  name: string;
  avatarUrl?: string | null;
  size?: number;
}) {
  const initials = (name || "?").trim().slice(0, 2).toUpperCase() || "?";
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

  // Inline editable state for self ("me")
  const [name, setName] = useState("");
  const [bio, setBio] = useState("");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [myShareCard, setMyShareCard] = useState("");
  const [friendQrUri, setFriendQrUri] = useState("");
  const [friendQrSvg, setFriendQrSvg] = useState("");
  const [copiedCard, setCopiedCard] = useState(false);
  const [copiedQrLink, setCopiedQrLink] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setSaveError(null);
    setCopiedCard(false);
    setCopiedQrLink(false);

    if (mode === "me") {
      setName(me.name || "");
      setBio(me.bio || "");
      setAvatarUrl(me.avatarUrl ?? null);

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
  }, [open, mode, me.name, me.bio, me.avatarUrl]);

  const sharedGroupCount = useMemo(() => {
    if (!friend) return 0;
    return snapshot.groups.filter((g) => (g.memberFriendIds ?? []).includes(friend.id)).length;
  }, [friend, snapshot.groups]);

  const isDirty = useMemo(() => {
    if (mode !== "me") return false;
    return (
      name.trim() !== (me.name || "").trim() ||
      bio.trim() !== (me.bio || "").trim() ||
      (avatarUrl ?? null) !== (me.avatarUrl ?? null)
    );
  }, [mode, name, bio, avatarUrl, me.name, me.bio, me.avatarUrl]);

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

  const handleCopyText = async (value: string, kind: "card" | "qr") => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      if (kind === "card") {
        setCopiedCard(true);
        window.setTimeout(() => setCopiedCard(false), 1800);
      } else {
        setCopiedQrLink(true);
        window.setTimeout(() => setCopiedQrLink(false), 1800);
      }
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

  // Friend Profile Mode — Same clean minimal layout + compact friend actions
  if (mode === "friend") {
    const isRemoved = Boolean(friend?.removedByPeer || (friend?.status as string) === "removed");

    return (
      <Modal
        open={open}
        onClose={onClose}
        title="好友名片"
        widthClass="max-w-[480px]"
        footer={
          <div className="flex w-full items-center justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              关闭
            </Button>
            {friend?.dmThreadId && !isRemoved ? (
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
        }
      >
        {!friend ? (
          <div className="py-8 text-center" style={{ fontSize: 13.5, color: "var(--ink-tertiary)" }}>
            未找到该好友信息
          </div>
        ) : (
          <div className="flex flex-col gap-3.5">
            {/* 1. Identity Header */}
            <div
              className="flex items-center gap-3.5 rounded-[14px] p-4"
              style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
            >
              <AvatarCircle name={friend.name} avatarUrl={friend.avatarUrl} size={60} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span
                    className="truncate"
                    style={{ fontSize: 17, fontWeight: 600, color: "var(--ink-primary)", letterSpacing: "-0.015em" }}
                  >
                    {friend.name}
                  </span>
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    title={friend.status === "online" ? "在线" : "离线"}
                    style={{
                      background:
                        friend.status === "online" ? "var(--status-online)" : "var(--edge-strong)",
                    }}
                  />
                </div>
                <p
                  className="mt-1 mb-0"
                  style={{
                    fontSize: 12.5,
                    lineHeight: 1.5,
                    color: friend.bio ? "var(--ink-secondary)" : "var(--ink-muted)",
                  }}
                >
                  {friend.bio || "对方暂未填写简介"}
                </p>

                {/* Compact Friend Meta: 备注 & 共同群聊数 */}
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {friend.note ? (
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                      style={{
                        fontSize: 11,
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                        color: "var(--ink-secondary)",
                      }}
                    >
                      <Tag size={10.5} style={{ color: "var(--ink-tertiary)" }} />
                      备注：{friend.note}
                    </span>
                  ) : null}
                  <span
                    className="tp-tabular inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                    style={{
                      fontSize: 11,
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    <Users size={10.5} style={{ color: "var(--ink-tertiary)" }} />
                    共同群聊 {sharedGroupCount} 个
                  </span>
                </div>
              </div>
            </div>

            {/* 2. Node ID */}
            {friend.irohNodeId ? (
              <div
                className="flex items-center justify-between gap-2 rounded-[14px] px-3.5 py-2.5"
                style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="min-w-0">
                  <div style={{ fontSize: 11, color: "var(--ink-muted)" }}>节点 ID</div>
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
                  onClick={() => void handleCopyText(friend.irohNodeId, "card")}
                  className="tp-btn tp-btn-secondary tp-btn-xs shrink-0"
                >
                  {copiedCard ? <Check size={12} /> : <Copy size={12} />}
                  {copiedCard ? "已复制" : "复制"}
                </button>
              </div>
            ) : null}

            {/* 3 & 4. 3pace Token Activity & Model Usage Share (if shared by peer) */}
            {friend.usageHeatmap ? (
              <ThreePaceActivitySection
                skipLocalFetch
                externalData={friend.usageHeatmap}
                activityTitle="3pace Token 活跃度"
                modelsTitle="模型用量占比"
              />
            ) : null}
          </div>
        )}
      </Modal>
    );
  }

  // Personal Profile ("me") Mode — Strictly 4 clean sections
  const effectiveNodeCard = myShareCard || me.irohNodeId || "iroh://local";

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="个人名片"
      widthClass="max-w-[500px]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            关闭
          </Button>
          {isDirty ? (
            <Button
              variant="primary"
              onClick={() => void handleSaveProfile()}
              disabled={saving || !name.trim()}
            >
              {saving ? "保存中…" : "保存"}
            </Button>
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        {/* 1. Identity Header: Avatar + Inline Name & Bio */}
        <div
          className="flex items-start gap-3.5 rounded-[14px] p-4"
          style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="group relative shrink-0 cursor-pointer rounded-full border-0 bg-transparent p-0 outline-none"
            title="点击更换头像"
          >
            <AvatarCircle name={name || me.name || "我"} avatarUrl={avatarUrl} size={60} />
            <span
              className="absolute inset-0 flex items-center justify-center rounded-full opacity-0 transition-opacity group-hover:opacity-100"
              style={{ background: "rgba(0, 0, 0, 0.45)", color: "#ffffff" }}
            >
              <Camera size={16} />
            </span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            onChange={(e) => void handleAvatarPicked(e)}
          />

          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="输入昵称"
              aria-label="昵称"
              className="w-full rounded-[8px] border-0 bg-transparent px-1.5 py-0.5 outline-none transition-colors hover:bg-[var(--bg-hover)] focus:bg-[var(--bg-elevated)]"
              style={{
                fontSize: 16.5,
                fontWeight: 600,
                color: "var(--ink-primary)",
                letterSpacing: "-0.015em",
              }}
            />
            <textarea
              rows={2}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="一句话介绍你自己…"
              aria-label="个人简介"
              className="w-full resize-none rounded-[8px] border-0 bg-transparent px-1.5 py-1 outline-none transition-colors hover:bg-[var(--bg-hover)] focus:bg-[var(--bg-elevated)]"
              style={{
                fontSize: 12.5,
                lineHeight: 1.5,
                color: "var(--ink-secondary)",
              }}
            />
          </div>
        </div>

        {/* 2. Node ID (1-click copy) + Friend QR Code */}
        <div
          className="flex items-center gap-3.5 rounded-[14px] p-3.5"
          style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <div
            className="flex h-[96px] w-[96px] shrink-0 items-center justify-center overflow-hidden rounded-[10px] p-1.5"
            style={{ background: "#ffffff", border: "0.5px solid var(--edge-hairline)" }}
          >
            {friendQrSvg ? (
              <div
                className="h-full w-full [&>svg]:h-full [&>svg]:w-full"
                aria-label="扫码加好友二维码"
                dangerouslySetInnerHTML={{ __html: friendQrSvg }}
              />
            ) : (
              <QrCode size={22} style={{ color: "var(--ink-muted)" }} />
            )}
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div>
              <div style={{ fontSize: 12, fontWeight: 550, color: "var(--ink-primary)" }}>
                节点 ID 与好友二维码
              </div>
              <div
                className="font-mono-code mt-1 truncate"
                style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}
                title={effectiveNodeCard}
              >
                {truncateNodeId(effectiveNodeCard)}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleCopyText(effectiveNodeCard, "card")}
                className="tp-btn tp-btn-secondary tp-btn-xs"
              >
                {copiedCard ? <Check size={11.5} /> : <Copy size={11.5} />}
                {copiedCard ? "已复制节点 ID" : "复制节点 ID"}
              </button>
              {friendQrUri ? (
                <button
                  type="button"
                  onClick={() => void handleCopyText(friendQrUri, "qr")}
                  className="tp-btn tp-btn-secondary tp-btn-xs"
                >
                  {copiedQrLink ? <Check size={11.5} /> : <Link2 size={11.5} />}
                  {copiedQrLink ? "已复制链接" : "复制加好友链接"}
                </button>
              ) : null}
            </div>
          </div>
        </div>

        {/* 3 & 4. 3pace Token Activity (scope=3pace ONLY) + Logged-In Models & Usage Share */}
        <ThreePaceActivitySection
          showLoggedInModels
          activityTitle="3pace Token 活跃度"
          modelsTitle="已登录模型与用量占比"
        />

        {saveError ? (
          <div style={{ fontSize: 12, color: "var(--status-danger)" }}>{saveError}</div>
        ) : null}
      </div>
    </Modal>
  );
}
