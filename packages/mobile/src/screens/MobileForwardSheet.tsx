import React, { useEffect, useMemo, useRef, useState } from "react";
import type { AppBootstrapSnapshot, Bot, ChatAttachment, Friend, Message } from "@3pace/shared";
import { BotAvatar, GroupAvatar, PersonAvatar } from "@3pace/ui";
import { Check, Loader2, Search, Send, Share2, X } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { shareExternally } from "../lib/nativeShare.ts";

export interface ForwardSourcePayload {
  label: string;
  messageId?: string;
  sourceThreadId?: string;
  artifactId?: string;
  text?: string;
  shareText?: string;
  attachments?: ChatAttachment[];
  rawUrl?: string;
  fileName?: string;
  mimeType?: string;
  localFilePath?: string;
}

export interface MobileForwardSheetProps {
  source: ForwardSourcePayload | null;
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  onClose: () => void;
}

export function MobileForwardSheet({
  source,
  snapshot,
  api,
  onClose,
}: MobileForwardSheetProps) {
  const [filter, setFilter] = useState<"all" | "friend_dm" | "group" | "bot_dm">("all");
  const [query, setQuery] = useState("");
  const [note, setNote] = useState("");
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [sentIds, setSentIds] = useState<Record<string, boolean>>({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sharingExternal, setSharingExternal] = useState(false);
  const [shareToast, setShareToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showShareToast = (msg: string) => {
    setShareToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setShareToast(null), 2200);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const botMap = useMemo(() => new Map<string, Bot>(snapshot.bots.map((b) => [b.id, b])), [snapshot.bots]);
  const friendMap = useMemo(() => new Map<string, Friend>(snapshot.friends.map((f) => [f.id, f])), [snapshot.friends]);
  const groupMap = useMemo(() => new Map(snapshot.groups.map((g) => [g.id, g])), [snapshot.groups]);

  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return snapshot.threads
      .filter((t) => {
        if (filter !== "all" && t.kind !== filter) return false;
        if (q && !t.title.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => {
        // Prioritize friends & groups first, then recency
        const rank = (k: string) => (k === "friend_dm" ? 0 : k === "group" ? 1 : 2);
        const rDiff = rank(a.kind) - rank(b.kind);
        if (rDiff !== 0) return rDiff;
        return b.lastMessageAt - a.lastMessageAt;
      });
  }, [snapshot.threads, filter, query]);

  if (!source) return null;

  const handleExternalShare = async () => {
    if (sharingExternal) return;
    setSharingExternal(true);
    setErrorMsg(null);
    try {
      const firstAtt = source.attachments?.[0];
      let fileUrl =
        source.rawUrl ||
        firstAtt?.url ||
        (firstAtt?.id ? `/api/files/raw?attachmentId=${encodeURIComponent(firstAtt.id)}` : "") ||
        (source.localFilePath ? `/api/files/raw?path=${encodeURIComponent(source.localFilePath)}` : "");
      let fileName = source.fileName || firstAtt?.name || undefined;
      let mimeType = source.mimeType || firstAtt?.mimeType || undefined;
      let fetchedText: string | undefined;

      if (!fileUrl && source.artifactId) {
        const meta = await api.fetchArtifactContent(source.artifactId);
        if (meta?.ok) {
          if (meta.rawUrl) fileUrl = meta.rawUrl;
          else if (meta.filePath) fileUrl = `/api/files/raw?path=${encodeURIComponent(meta.filePath)}`;
          if (!fileName && meta.title) fileName = meta.title;
          if (!mimeType && meta.mimeType) mimeType = meta.mimeType;
          if (typeof meta.textContent === "string") fetchedText = meta.textContent;
        }
      }

      const textParts = [note.trim(), source.text || source.shareText || fetchedText].filter(
        (v): v is string => Boolean(v && v.trim()),
      );
      const shareText = textParts.length > 0 ? textParts.join("\n\n") : !fileUrl ? source.label : undefined;

      const res = await shareExternally({
        title: fileName || source.label,
        fileName: fileName || source.label,
        mimeType,
        fileUrl: fileUrl || undefined,
        text: shareText,
        apiBase: api.baseUrl,
      });
      if (!res.cancelled && res.message) {
        showShareToast(res.message);
      }
    } finally {
      setSharingExternal(false);
    }
  };

  const handleSendTo = async (targetThreadId: string) => {
    if (sendingId || sentIds[targetThreadId]) return;
    setSendingId(targetThreadId);
    setErrorMsg(null);
    try {
      const res = await api.forwardMessage({
        targetThreadId,
        ...(source.messageId ? { messageId: source.messageId } : {}),
        ...(source.sourceThreadId ? { sourceThreadId: source.sourceThreadId } : {}),
        ...(source.artifactId ? { artifactId: source.artifactId } : {}),
        ...(note.trim() ? { text: note.trim() } : source.text ? { text: source.text } : {}),
        ...(source.attachments && source.attachments.length > 0 ? { attachments: source.attachments } : {}),
      });
      if (res.ok) {
        setSentIds((prev) => ({ ...prev, [targetThreadId]: true }));
      } else {
        setErrorMsg(res.error || "转发失败");
      }
    } finally {
      setSendingId(null);
    }
  };

  return (
    <div className="tp-sheet-backdrop" onClick={onClose} style={{ zIndex: 110 }}>
      <div
        className="tp-sheet-panel tp-safe-bottom"
        onClick={(e) => e.stopPropagation()}
        style={{ maxHeight: "82vh", display: "flex", flexDirection: "column" }}
      >
        {/* Header */}
        <div
          className="tp-hairline-b"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "14px 14px 12px 16px",
            gap: 10,
          }}
        >
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 15.5, fontWeight: 500, color: "var(--m-ink)" }}>转发至</div>
            <div
              style={{
                fontSize: 12,
                color: "var(--m-ink-3)",
                marginTop: 2,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {source.label}
            </div>
          </div>
          <button
            type="button"
            aria-label="关闭转发"
            onClick={onClose}
            className="tp-tap"
            style={{
              width: 32,
              minWidth: 32,
              height: 32,
              minHeight: 32,
              borderRadius: 999,
              border: "none",
              background: "transparent",
              color: "var(--m-ink-3)",
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Search + Filter + Optional Note */}
        <div style={{ padding: "10px 16px 8px", display: "flex", flexDirection: "column", gap: 8 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              height: 36,
              padding: "0 11px",
              borderRadius: 11,
              background: "var(--m-subtle)",
            }}
          >
            <Search size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索好友或群聊…"
              style={{
                flex: 1,
                minWidth: 0,
                border: "none",
                background: "transparent",
                color: "var(--m-ink)",
                fontSize: 13.5,
                outline: "none",
              }}
            />
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {(
              [
                { id: "all", label: "全部" },
                { id: "friend_dm", label: "好友" },
                { id: "group", label: "群聊" },
                { id: "bot_dm", label: "AI 助理" },
              ] as const
            ).map((seg) => {
              const active = filter === seg.id;
              return (
                <button
                  key={seg.id}
                  type="button"
                  onClick={() => setFilter(seg.id)}
                  style={{
                    height: 28,
                    padding: "0 11px",
                    borderRadius: 999,
                    border: "none",
                    background: active ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                    color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
                    fontSize: 12,
                    fontWeight: 500,
                    cursor: "pointer",
                  }}
                >
                  {seg.label}
                </button>
              );
            })}
          </div>

          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="附言（可选）…"
            style={{
              width: "100%",
              height: 36,
              padding: "0 11px",
              borderRadius: 10,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-surface)",
              color: "var(--m-ink)",
              fontSize: 13,
              outline: "none",
            }}
          />

          {errorMsg && (
            <div style={{ fontSize: 12, color: "var(--status-danger, #DC2626)" }}>{errorMsg}</div>
          )}

          {/* Native System Share (Telegram / WhatsApp / WeChat / AirDrop) */}
          <button
            type="button"
            disabled={sharingExternal}
            onClick={() => void handleExternalShare()}
            className="tp-tap"
            style={{
              width: "100%",
              height: 38,
              minHeight: 38,
              padding: "0 12px",
              borderRadius: 11,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-subtle)",
              color: "var(--m-ink)",
              fontSize: 12.5,
              fontWeight: 500,
              justifyContent: "center",
              gap: 6,
            }}
          >
            {sharingExternal ? (
              <Loader2 size={13.5} className="animate-spin" style={{ flexShrink: 0 }} />
            ) : (
              <Share2 size={13.5} style={{ flexShrink: 0 }} />
            )}
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {sharingExternal
                ? "正在准备系统分享…"
                : "分享到其他应用（Telegram / WhatsApp / 微信 / AirDrop）"}
            </span>
          </button>

          {shareToast && (
            <div
              role="status"
              style={{
                padding: "6px 10px",
                borderRadius: 9,
                background: "var(--m-capsule-bg, #111315)",
                color: "var(--m-capsule-ink, #FFFFFF)",
                fontSize: 12,
                fontWeight: 500,
                textAlign: "center",
              }}
            >
              {shareToast}
            </div>
          )}
        </div>

        {/* Target Thread List */}
        <div
          className="tp-scroll-y"
          style={{
            flex: 1,
            minHeight: 0,
            padding: "2px 16px 18px",
            display: "flex",
            flexDirection: "column",
          }}
        >
          {candidates.length === 0 ? (
            <div style={{ padding: "28px 0", textAlign: "center", fontSize: 13, color: "var(--m-ink-3)" }}>
              没有找到匹配的会话
            </div>
          ) : (
            candidates.map((t, idx) => {
              const friend = t.kind === "friend_dm" ? friendMap.get(t.targetId) : undefined;
              const bot = t.kind === "bot_dm" ? botMap.get(t.targetId) : undefined;
              const group = t.kind === "group" ? groupMap.get(t.targetId) : undefined;
              const groupBots = group
                ? group.memberBotIds.map((id) => botMap.get(id)).filter((b): b is Bot => Boolean(b))
                : [];
              const isSending = sendingId === t.id;
              const isSent = Boolean(sentIds[t.id]);

              return (
                <div
                  key={t.id}
                  className={idx > 0 ? "tp-hairline-t" : undefined}
                  style={{
                    padding: "10px 0",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
                    {t.kind === "bot_dm" ? (
                      <BotAvatar bot={bot} size={34} />
                    ) : t.kind === "group" ? (
                      <GroupAvatar members={groupBots} size={34} label={t.title} />
                    ) : (
                      <PersonAvatar
                        name={friend?.name ?? t.title}
                        avatarUrl={friend?.avatarUrl}
                        size={34}
                        online={friend?.status === "online"}
                      />
                    )}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          fontSize: 14,
                          fontWeight: 500,
                          color: "var(--m-ink)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {t.title}
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 1 }}>
                        {t.kind === "friend_dm"
                          ? friend?.status === "online"
                            ? "好友 · 在线"
                            : "好友 · 离线"
                          : t.kind === "group"
                            ? `群聊 · ${(group?.memberBotIds.length ?? 0) + (group?.memberFriendIds.length ?? 0) + 1} 成员`
                            : "AI 助理"}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={isSending || isSent}
                    onClick={() => void handleSendTo(t.id)}
                    className="tp-tap"
                    style={{
                      height: 30,
                      minHeight: 30,
                      padding: "0 12px",
                      borderRadius: 999,
                      border: isSent ? "0.5px solid var(--m-border)" : "none",
                      background: isSent ? "var(--m-surface)" : "var(--m-capsule-bg)",
                      color: isSent ? "var(--m-ink-3)" : "var(--m-capsule-ink)",
                      fontSize: 12,
                      fontWeight: 500,
                      gap: 4,
                      flexShrink: 0,
                    }}
                  >
                    {isSent ? <Check size={12} /> : <Send size={11.5} />}
                    <span>{isSent ? "已转发" : isSending ? "发送中…" : "转发"}</span>
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

export function buildMessageForwardSource(msg: Message): ForwardSourcePayload {
  const snippet = (msg.text || "").replace(/\s+/g, " ").trim();
  const attLabel = msg.attachments?.[0]?.name;
  const skillLabel = msg.skillShare?.name;
  const label = snippet
    ? snippet.slice(0, 64)
    : skillLabel
      ? `技能：${skillLabel}`
      : attLabel
        ? `附件：${attLabel}`
        : "消息";
  return {
    label,
    messageId: msg.id.startsWith("local-") ? undefined : msg.id,
    sourceThreadId: msg.threadId,
    text: msg.id.startsWith("local-") ? msg.text : undefined,
    shareText: msg.text || undefined,
    attachments: msg.attachments,
  };
}
