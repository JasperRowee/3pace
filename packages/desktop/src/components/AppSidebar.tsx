import type { AppBootstrapSnapshot, Group, Message, ThreadSummary } from "@3pace/shared";
import { BotAvatar, Button, ContextMenu, Modal, cn, type ContextMenuItem } from "@3pace/ui";
import { BellOff, PanelLeft, Pin, Plus, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { QuickCreateModal, type QuickCreateMode } from "./QuickCreateModal.tsx";
import { ThreadFace } from "./ThreadFace.tsx";
import { BrandLogo } from "../views/studio/BrandLogo.tsx";

type DeleteTarget =
  | { kind: "bot"; id: string; name: string }
  | { kind: "group"; id: string; name: string }
  | { kind: "friend"; id: string; name: string };

function stripMarkdownPreview(raw: string): string {
  return raw
    .replace(/^\s*\[digest\]\s*[·•|/-]?\s*tools?\s*[:：]\s*[^\n]+(?:\r?\n+|$)/i, "")
    .replace(/```[^\n]*\n?/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__|~~)/g, "")
    .replace(/(^|\n)\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+\.\s+)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function extractMessagePreviewBody(msg: Message): string {
  const cleaned = stripMarkdownPreview(msg.text ?? "");
  if (cleaned) return cleaned;
  if (msg.liveTaskCard?.title?.trim()) return msg.liveTaskCard.title.trim();
  if (msg.actionCard?.targetName?.trim()) return msg.actionCard.targetName.trim();
  if (msg.actionCard?.actionSummary?.trim()) return msg.actionCard.actionSummary.trim();
  if (msg.skillShare?.name?.trim()) return `[技能] ${msg.skillShare.name.trim()}`;
  if (msg.attachments && msg.attachments.length > 0) {
    return msg.attachments.every((a) => a.kind === "image")
      ? "[图片]"
      : `[文件: ${msg.attachments[0]!.name}]`;
  }
  return "";
}

function computeThreadLatestPreview(t: ThreadSummary, snapshot: AppBootstrapSnapshot): string {
  const msgs = snapshot.messagesByThread[t.id] ?? [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (!m) continue;
    const body = extractMessagePreviewBody(m);
    if (!body) continue;

    if (t.kind === "group") {
      const rawMsg = m as Message & { senderFriendId?: string | null };
      let sender = "";
      if (m.role === "bot") {
        const bot = m.senderBotId ? snapshot.bots.find((b) => b.id === m.senderBotId) : undefined;
        sender = bot?.name || m.senderName || "";
      } else if (m.role === "user") {
        if (m.senderUserId === snapshot.me.id && !rawMsg.senderFriendId) {
          sender = "我";
        } else {
          const friend = rawMsg.senderFriendId
            ? snapshot.friends.find((f) => f.id === rawMsg.senderFriendId)
            : undefined;
          sender = friend?.name || m.senderName || "";
        }
      }
      return sender ? `${sender}: ${body}` : body;
    }

    return body;
  }

  return t.lastMessagePreview || "还没有消息";
}

function formatSidebarTimestamp(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const date = new Date(ts);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfDate) / 86_400_000);
  if (dayDiff === 0) {
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  }
  if (dayDiff === 1) return "昨天";
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }
  return `${String(date.getFullYear()).slice(-2)}/${date.getMonth() + 1}/${date.getDate()}`;
}

function resolveNativeEngineAvatarMeta(
  t: ThreadSummary,
  snapshot: AppBootstrapSnapshot,
): { brandSlug: string; label: string; isEphemeral: boolean } {
  const matchedBot = snapshot.bots.find((b) => b.id === t.targetId || b.dmThreadId === t.id);
  const engine = t.nativeEngine ?? matchedBot?.nativeEngine ?? matchedBot?.engine ?? "claude";
  const model = (matchedBot?.model ?? "").toLowerCase();
  const isEphemeral = Boolean(t.nativeEphemeral);
  if (engine === "codex" || model.includes("gpt") || model.includes("codex") || model.includes("astra") || model.includes("sol") || model.includes("terra")) {
    return { brandSlug: "openai", label: "ChatGPT", isEphemeral };
  }
  if (engine === "antigravity-acp" || engine === "antigravity" || model.includes("gemini") || model.includes("neon") || model.includes("hydrogen")) {
    return { brandSlug: "gemini", label: "Gemini", isEphemeral };
  }
  if (model.includes("grok")) {
    return { brandSlug: "grok", label: "Grok", isEphemeral };
  }
  return { brandSlug: "claude", label: "Claude", isEphemeral };
}

function resolveNativeSessionDisplayTitle(
  t: ThreadSummary,
  snapshot: AppBootstrapSnapshot,
): string {
  const rawTitle = (t.title ?? "").trim();
  if (rawTitle && !rawTitle.startsWith("原生会话")) {
    return rawTitle;
  }
  const msgs = snapshot.messagesByThread[t.id] ?? [];
  const firstUserMsg = msgs.find((m) => m.role === "user" && (m.text ?? "").trim().length > 0);
  if (firstUserMsg?.text) {
    const cleaned = stripMarkdownPreview(firstUserMsg.text).slice(0, 24);
    if (cleaned) return cleaned;
  }
  return "新对话";
}

function TopIcon({ label, onClick, children }: { label: string; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="tp-icon-btn app-no-drag" style={{ width: 30, height: 30, borderRadius: 9 }}>
      {children}
    </button>
  );
}

function Row({
  active,
  onClick,
  onContextMenu,
  children,
  className,
  wide = true,
}: {
  active: boolean;
  onClick: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  children: ReactNode;
  className?: string;
  wide?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      onContextMenu={onContextMenu}
      aria-current={active ? "page" : undefined}
      className={cn("tp-row tp-press flex items-center text-left", wide && "w-full", active && "tp-is-active", className)}
    >
      {children}
    </button>
  );
}

/** 3pace chat list sidebar (paired with LeftNavRail for primary navigation). */
export function AppSidebar() {
  const {
    snapshot,
    activeSection,
    activeThreadId,
    openThread,
    updateThreadFlags,
    refreshSnapshot,
    setSettingsOpen,
    setSidebarCollapsed,
  } = useAppState();

  const [plusMenu, setPlusMenu] = useState<{ x: number; y: number } | null>(null);
  const plusMenuRef = useRef<HTMLDivElement | null>(null);
  const [creatingNative, setCreatingNative] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; thread: ThreadSummary } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [createMode, setCreateMode] = useState<QuickCreateMode | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  const assistant = snapshot.bots.find((b) => b.id === snapshot.me.assistantBotId) ?? snapshot.bots[0];
  const assistantThread = assistant ? snapshot.threads.find((t) => t.id === assistant.dmThreadId) : undefined;

  // Group member bots without independent user DM history stay inside their groups & Contacts
  const groupMemberBotIds = useMemo(() => {
    const set = new Set<string>();
    for (const g of snapshot.groups) {
      for (const bid of g.memberBotIds) set.add(bid);
    }
    return set;
  }, [snapshot.groups]);

  const shown = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return snapshot.threads
      .filter((t) => t.id !== assistantThread?.id && !t.hidden)
      .filter((t) => {
        if (q) {
          const preview = computeThreadLatestPreview(t, snapshot).toLowerCase();
          return t.title.toLowerCase().includes(q) || preview.includes(q);
        }
        if (t.nativeRawSession || (t as ThreadSummary & { ephemeral?: boolean }).ephemeral) {
          return true;
        }
        if (t.kind === "bot_dm" && groupMemberBotIds.has(t.targetId)) {
          if (t.pinned || t.id === activeThreadId) return true;
          const msgs = snapshot.messagesByThread[t.id] ?? [];
          return msgs.some((m) => m.role === "user");
        }
        return true;
      })
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastMessageAt - a.lastMessageAt);
  }, [snapshot.threads, assistantThread?.id, searchQuery, groupMemberBotIds, snapshot.messagesByThread, activeThreadId]);

  const inChat = activeSection === "messages";
  const waiting = snapshot.needsYou.length;

  const openCtx = (e: React.MouseEvent, thread: ThreadSummary) => {
    e.preventDefault();
    setCtxMenu({ x: e.clientX, y: e.clientY, thread });
  };

  useEffect(() => {
    if (!plusMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (plusMenuRef.current?.contains(e.target as Node | null)) return;
      setPlusMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setPlusMenu(null);
      }
    };
    const onDismiss = () => setPlusMenu(null);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onDismiss);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onDismiss);
    };
  }, [plusMenu]);

  const handleCreateNativeSession = async () => {
    if (creatingNative) return;
    setCreatingNative(true);
    try {
      const apiOrigin =
        typeof window !== "undefined" && window.location.protocol === "file:"
          ? "http://127.0.0.1:19300"
          : "";
      const res = await fetch(`${apiOrigin}/api/threads/native`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ engine: "claude", attachMcp: true, ephemeral: false }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; threadId?: string } | null;
      if (res.ok && data?.ok && data.threadId) {
        await refreshSnapshot();
        openThread(data.threadId);
      }
    } finally {
      setCreatingNative(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      if (deleteTarget.kind === "bot") await desktopApi.deleteBot(deleteTarget.id);
      else if (deleteTarget.kind === "group") await desktopApi.deleteGroup(deleteTarget.id);
      else await desktopApi.deleteFriend(deleteTarget.id);
      await refreshSnapshot();
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  const ctxMenuItems: ContextMenuItem[] = useMemo(() => {
    if (!ctxMenu) return [];
    const t = ctxMenu.thread;
    const isAssistant = t.id === assistantThread?.id;

    if (isAssistant) {
      return [
        { id: "read", label: "标为已读", onSelect: () => void updateThreadFlags(t.id, { markRead: true }) },
        { id: "settings", label: "进入设置", onSelect: () => setSettingsOpen(true) },
        {
          id: "delete-bot",
          label: "删除机器人",
          separatorBefore: true,
          danger: true,
          onSelect: () => setDeleteTarget({ kind: "bot", id: t.targetId, name: t.title }),
        },
      ];
    }

    const items: ContextMenuItem[] = [
      {
        id: "pin",
        label: t.pinned ? "取消置顶" : "置顶",
        onSelect: () => void updateThreadFlags(t.id, { pinned: !t.pinned }),
      },
      { id: "read", label: "标为已读", onSelect: () => void updateThreadFlags(t.id, { markRead: true }) },
      {
        id: "hide",
        label: "不显示该聊天",
        separatorBefore: true,
        onSelect: () => void updateThreadFlags(t.id, { hidden: true }),
      },
    ];

    if (t.kind === "bot_dm") {
      items.push({
        id: "delete-bot",
        label: "删除机器人",
        separatorBefore: true,
        danger: true,
        onSelect: () => setDeleteTarget({ kind: "bot", id: t.targetId, name: t.title }),
      });
    } else if (t.kind === "group") {
      items.push({
        id: "delete-group",
        label: "删除群聊",
        separatorBefore: true,
        danger: true,
        onSelect: () => setDeleteTarget({ kind: "group", id: t.targetId, name: t.title }),
      });
    } else if (t.kind === "friend_dm") {
      items.push({
        id: "delete-friend",
        label: "删除好友",
        separatorBefore: true,
        danger: true,
        onSelect: () => setDeleteTarget({ kind: "friend", id: t.targetId, name: t.title }),
      });
    }

    return items;
  }, [ctxMenu, assistantThread?.id, updateThreadFlags, setSettingsOpen]);

  const renderRow = (t: ThreadSummary) => {
    const active = inChat && t.id === activeThreadId;
    const unread = t.unreadCount > 0;
    if (t.nativeRawSession === true) {
      const engineMeta = resolveNativeEngineAvatarMeta(t, snapshot);
      const displayTitle = resolveNativeSessionDisplayTitle(t, snapshot);
      const timeLabel = formatSidebarTimestamp(t.lastMessageAt);
      return (
        <Row
          key={t.id}
          active={active}
          onClick={() => openThread(t.id)}
          onContextMenu={(e) => openCtx(e, t)}
          className="gap-3 px-2.5 py-2"
        >
          <span
            title={engineMeta.isEphemeral ? `临时无痕 · ${engineMeta.label}` : engineMeta.label}
            aria-hidden="true"
            className="flex h-[40px] w-[40px] shrink-0 items-center justify-center rounded-full"
            style={
              engineMeta.isEphemeral
                ? {
                    background: "color-mix(in srgb, var(--ink-primary) 10%, var(--bg-elevated))",
                    border: "1.5px dashed var(--ink-secondary)",
                  }
                : {
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }
            }
          >
            <BrandLogo slug={engineMeta.brandSlug} name={engineMeta.label} iconSize={20} bare />
          </span>
          <span className="flex min-h-[40px] min-w-0 flex-1 flex-col justify-center">
            <span className="flex items-center gap-1.5">
              <span
                className="min-w-0 flex-1 truncate"
                style={{
                  fontSize: 14,
                  fontWeight: 600,
                  letterSpacing: "-0.01em",
                  color: "var(--ink-primary)",
                }}
              >
                {displayTitle}
              </span>
              {t.pinned ? <Pin size={11} className="shrink-0" style={{ color: "var(--ink-muted)" }} /> : null}
              {timeLabel ? (
                <span
                  className="tp-tabular shrink-0"
                  style={{ fontSize: 11, color: "var(--ink-muted)" }}
                >
                  {timeLabel}
                </span>
              ) : null}
            </span>
            <span className="mt-0.5 flex items-center gap-1.5">
              <span
                className="min-w-0 flex-1 truncate"
                style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}
              >
                {computeThreadLatestPreview(t, snapshot)}
              </span>
              {unread ? (
                <span
                  className="tp-tabular flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1"
                  style={{ background: "var(--accent)", color: "var(--accent-ink)", fontSize: 10.5, fontWeight: 600 }}
                >
                  {t.unreadCount > 99 ? "99+" : t.unreadCount}
                </span>
              ) : null}
            </span>
          </span>
        </Row>
      );
    }

    const matchedGroup =
      t.kind === "group" ? snapshot.groups.find((g) => g.id === t.targetId) : undefined;
    const isGroupMuted = Boolean(
      (matchedGroup as (Group & { muted?: boolean }) | undefined)?.muted,
    );
    return (
      <Row key={t.id} active={active} onClick={() => openThread(t.id)} onContextMenu={(e) => openCtx(e, t)} className="gap-3 px-2.5 py-2">
        <ThreadFace thread={t} snapshot={snapshot} size={40} showOnline />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate" style={{ fontSize: 14, fontWeight: unread ? 600 : 500, letterSpacing: "-0.01em", color: "var(--ink-primary)" }}>
              {t.title}
            </span>
            {t.pinned ? <Pin size={11} className="shrink-0" style={{ color: "var(--ink-muted)" }} /> : null}
            {isGroupMuted ? (
              <span title="群免打扰" className="inline-flex shrink-0 items-center">
                <BellOff size={11} style={{ color: "var(--ink-muted)" }} />
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 block truncate" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
            {computeThreadLatestPreview(t, snapshot)}
          </span>
        </span>
        {unread ? (
          <span
            className="tp-tabular flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1"
            style={{ background: "var(--accent)", color: "var(--accent-ink)", fontSize: 10.5, fontWeight: 600 }}
          >
            {t.unreadCount > 99 ? "99+" : t.unreadCount}
          </span>
        ) : null}
      </Row>
    );
  };

  return (
    <aside
      aria-label="聊天"
      className="flex h-full w-[264px] shrink-0 flex-col select-none"
      style={{ background: "var(--bg-panel)" }}
    >
      {/* Title bar: three quiet tools on the right */}
      <div className="app-drag-region flex h-[48px] shrink-0 items-center justify-end gap-0.5 pr-3">
        <TopIcon label="搜索（⌘K）" onClick={() => setSearchOpen((v) => !v)}>
          <Search size={16} strokeWidth={1.65} />
        </TopIcon>
        <TopIcon
          label="新建"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setPlusMenu({ x: r.left, y: r.bottom + 6 });
          }}
        >
          <Plus size={17} strokeWidth={1.65} />
        </TopIcon>
        <TopIcon label="收起侧栏（⌘\）" onClick={() => setSidebarCollapsed(true)}>
          <PanelLeft size={16} strokeWidth={1.65} />
        </TopIcon>
      </div>

      {searchOpen ? (
        <div className="px-3 pb-2 pt-0.5">
          <div
            className="flex h-[34px] items-center gap-2 rounded-full pl-3 pr-1.5"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)" }}
          >
            <Search size={14} style={{ color: "var(--ink-tertiary)" }} className="shrink-0" />
            <input
              autoFocus
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setSearchQuery("");
                  setSearchOpen(false);
                }
              }}
              placeholder="搜索聊天…"
              className="min-w-0 flex-1 bg-transparent outline-none"
              style={{ fontSize: 13, color: "var(--ink-primary)" }}
            />
            <button
              type="button"
              aria-label="关闭搜索"
              onClick={() => {
                setSearchQuery("");
                setSearchOpen(false);
              }}
              className="tp-icon-btn"
              style={{ width: 24, height: 24, borderRadius: 999 }}
            >
              <X size={13} />
            </button>
          </div>
        </div>
      ) : null}

      <div className="flex-1 overflow-y-auto px-3 pb-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {/* Top Assistant Hero Card (centered; clicking always enters the assistant chat) */}
        {assistant && assistantThread ? (
          <div className="flex justify-center pt-1 pb-4">
            <Row
              active={inChat && activeThreadId === assistantThread.id}
              onClick={() => openThread(assistantThread.id)}
              onContextMenu={(e) => openCtx(e, assistantThread)}
              wide={false}
              className="w-[104px] flex-col gap-2 rounded-2xl px-2 pt-4 pb-3"
            >
              <span className="relative">
                <BotAvatar bot={assistant} size={46} />
                {waiting > 0 ? (
                  <span
                    className="tp-tabular pointer-events-none absolute -top-1 -right-2 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1"
                    title={`${waiting} 件事等你拍板`}
                    style={{
                      background: "var(--status-danger)",
                      color: "#fff",
                      fontSize: 10.5,
                      fontWeight: 600,
                      border: "2px solid var(--bg-panel)",
                    }}
                  >
                    {waiting}
                  </span>
                ) : assistantThread.unreadCount > 0 ? (
                  <span
                    className="pointer-events-none absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full"
                    style={{ background: "var(--status-danger)", border: "2px solid var(--bg-panel)" }}
                  />
                ) : null}
              </span>
              <span style={{ fontSize: 13, fontWeight: 550, letterSpacing: "-0.01em", color: "var(--ink-primary)" }}>
                {assistant.name}
              </span>
            </Row>
          </div>
        ) : null}

        <div className="flex flex-col gap-px">
          {shown.map(renderRow)}
        </div>
      </div>

      {plusMenu && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={plusMenuRef}
              role="menu"
              onContextMenu={(e) => e.preventDefault()}
              className="tp-popover"
              style={{
                position: "fixed",
                left: Math.min(Math.max(8, plusMenu.x), Math.max(8, window.innerWidth - 236)),
                top: Math.min(Math.max(8, plusMenu.y), Math.max(8, window.innerHeight - 210)),
                minWidth: 224,
                maxWidth: 268,
                zIndex: 9600,
              }}
            >
              {[
                { id: "new-group", label: "新建群聊", onSelect: () => setCreateMode("group") },
                { id: "new-project", label: "新建项目", onSelect: () => setCreateMode("project") },
                { id: "new-bot", label: "新建机器人", onSelect: () => setCreateMode("bot") },
                {
                  id: "new-native",
                  label: creatingNative ? "创建中…" : "原生会话",
                  disabled: creatingNative,
                  onSelect: () => void handleCreateNativeSession(),
                },
                { id: "add-friend", label: "添加好友", onSelect: () => setCreateMode("friend") },
              ].map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  onClick={() => {
                    item.onSelect();
                    setPlusMenu(null);
                  }}
                  className="tp-menu-item"
                >
                  <span>{item.label}</span>
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}

      <ContextMenu
        open={Boolean(ctxMenu)}
        x={ctxMenu?.x ?? 0}
        y={ctxMenu?.y ?? 0}
        onClose={() => setCtxMenu(null)}
        items={ctxMenuItems}
      />

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => !deleting && setDeleteTarget(null)}
        title={deleteTarget?.kind === "bot" ? "删除机器人" : deleteTarget?.kind === "group" ? "删除群聊" : "删除好友"}
        subtitle={
          deleteTarget
            ? `确定删除「${deleteTarget.name}」吗？相关对话记录将一并移除，此操作无法撤销。`
            : undefined
        }
        footer={
          <>
            <Button variant="ghost" disabled={deleting} onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button variant="danger" disabled={deleting} onClick={() => void handleConfirmDelete()}>
              {deleting ? "删除中…" : "确认删除"}
            </Button>
          </>
        }
      >
        <div style={{ fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.6 }}>
          删除后不会影响本地代码目录或其他项目的数据。
        </div>
      </Modal>

      <QuickCreateModal mode={createMode} onClose={() => setCreateMode(null)} />
    </aside>
  );
}
