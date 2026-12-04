import type { AppBootstrapSnapshot, NeedsYouItem } from "@3pace/shared";
import { Button, PersonAvatar, cn } from "@3pace/ui";
import {
  ArrowRight,
  Check,
  CheckCheck,
  ClipboardCheck,
  FileText,
  Info,
  LayoutGrid,
  Mail,
  Monitor,
  Trophy,
  UserPlus,
  Users,
} from "lucide-react";
import { useMemo, useState } from "react";
import { EmptyState, PageHeader } from "../components/Page.tsx";
import { desktopApi, type InboxItemClient } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";

type InboxFilter = "all" | "pending" | "shared";

type SnapshotWithInbox = AppBootstrapSnapshot & {
  inbox?: InboxItemClient[];
};

function formatRelativeTime(ts: number): string {
  if (!ts) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mm}-${dd}`;
}

export function InboxView() {
  const {
    snapshot,
    refreshSnapshot,
    openThread,
    openDocInWorkspace,
    openMiniApp,
    setActiveSection,
  } = useAppState();

  const [filter, setFilter] = useState<InboxFilter>("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);

  const rawInbox = useMemo<InboxItemClient[]>(() => {
    const list = (snapshot as SnapshotWithInbox).inbox ?? [];
    return [...list].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }, [snapshot]);

  const actionableNeedsYou = useMemo<NeedsYouItem[]>(() => {
    return (snapshot.needsYou ?? [])
      .filter(
        (item) =>
          item.kind === "approval" ||
          item.kind === "blind_pick" ||
          item.kind === "remote_control",
      )
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }, [snapshot.needsYou]);

  const unreadCount = useMemo(
    () => rawInbox.filter((item) => !item.read || item.status === "pending").length,
    [rawInbox],
  );

  const pendingCount = useMemo(
    () =>
      actionableNeedsYou.length +
      rawInbox.filter((item) => item.status === "pending" || !item.read).length,
    [actionableNeedsYou.length, rawInbox],
  );

  const visibleNeedsYou = useMemo(() => {
    if (filter === "shared") return [];
    return actionableNeedsYou;
  }, [actionableNeedsYou, filter]);

  const filteredItems = useMemo(() => {
    if (filter === "all") return rawInbox;
    if (filter === "pending") {
      return rawInbox.filter((item) => item.status === "pending" || !item.read);
    }
    return rawInbox.filter(
      (item) =>
        item.kind === "group_invite" ||
        item.kind === "resource_shared" ||
        item.kind === "friend_removed" ||
        item.kind === "group_removed",
    );
  }, [rawInbox, filter]);

  const handleRespondRemoteControl = async (
    item: NeedsYouItem,
    action: "approve" | "deny",
  ) => {
    if (!item.remoteSessionId) return;
    setBusyId(item.id);
    try {
      const res = await desktopApi.respondIncomingRemoteSession(item.remoteSessionId, action);
      if (res.ok) {
        await refreshSnapshot();
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleRespond = async (item: InboxItemClient, action: "accept" | "ignore" | "read") => {
    setBusyId(item.id);
    try {
      const res = await desktopApi.respondInboxItem(item.id, action);
      if (res.ok) {
        await refreshSnapshot();
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkAllRead = async () => {
    if (unreadCount === 0) return;
    setMarkingAll(true);
    try {
      const ok = await desktopApi.markAllInboxRead();
      if (ok) {
        await refreshSnapshot();
      }
    } finally {
      setMarkingAll(false);
    }
  };

  const handleGoToGroup = async (item: InboxItemClient) => {
    if (!item.read || item.status === "pending") {
      void desktopApi.respondInboxItem(item.id, "read").then(() => refreshSnapshot());
    }
    const targetThreadId =
      item.threadId ||
      snapshot.groups.find((g) => g.id === item.groupId)?.threadId ||
      snapshot.threads.find((t) => t.kind === "group" && t.title === item.groupName)?.id;
    if (targetThreadId) {
      openThread(targetThreadId);
    } else {
      setActiveSection("messages");
    }
  };

  const handleViewResource = async (item: InboxItemClient) => {
    if (!item.read || item.status === "pending") {
      void desktopApi.respondInboxItem(item.id, "read").then(() => refreshSnapshot());
    }
    const docId = item.docId || (item.resourceKind === "doc" ? item.resourceId : undefined);
    const miniAppId = item.miniAppId || (item.resourceKind === "mini_app" ? item.resourceId : undefined);
    if (docId) {
      openDocInWorkspace(docId);
      return;
    }
    if (miniAppId) {
      openMiniApp(miniAppId);
      return;
    }
    if (item.resourceKind === "mini_app" || item.miniAppName) {
      setActiveSection("apps");
    } else {
      setActiveSection("docs");
    }
  };

  const filterTabs: Array<{ id: InboxFilter; label: string; count?: number }> = [
    { id: "all", label: "全部", count: rawInbox.length + actionableNeedsYou.length },
    { id: "pending", label: "待处理", count: pendingCount },
    { id: "shared", label: "共享与变动" },
  ];

  return (
    <div className="flex h-full w-full flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <PageHeader
        title="收件箱"
        subtitle="好友申请、群聊邀请与共享资源变动都汇集在这里。"
        actions={
          <Button
            variant="secondary"
            size="sm"
            disabled={unreadCount === 0 || markingAll}
            onClick={() => void handleMarkAllRead()}
          >
            <CheckCheck size={14} />
            {markingAll ? "处理中…" : "全部标为已读"}
          </Button>
        }
      >
        <div className="flex items-center gap-1.5">
          {filterTabs.map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={cn(
                  "tp-press inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 cursor-pointer transition-colors",
                )}
                style={{
                  fontSize: 12.5,
                  fontWeight: active ? 600 : 480,
                  background: active ? "var(--ink-primary)" : "var(--bg-panel)",
                  color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                  border: active ? "0.5px solid var(--ink-primary)" : "0.5px solid var(--edge-hairline)",
                }}
              >
                <span>{tab.label}</span>
                {typeof tab.count === "number" && tab.count > 0 ? (
                  <span
                    className="tp-tabular"
                    style={{
                      fontSize: 11,
                      opacity: active ? 0.8 : 0.65,
                    }}
                  >
                    {tab.count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </PageHeader>

      <div className="flex-1 overflow-y-auto px-8 pb-12">
        {filteredItems.length === 0 && visibleNeedsYou.length === 0 ? (
          <EmptyState
            icon={<Mail size={24} strokeWidth={1.6} />}
            title={filter === "pending" ? "没有待处理事项" : "收件箱很安静"}
            body={
              filter === "pending"
                ? "所有审批、好友申请与新通知都已处理完毕。"
                : "当有任务审批、盲选方案、远程控制请求或好友邀请时，会安静地出现在这里。"
            }
          />
        ) : (
          <div className="mx-auto flex max-w-[760px] flex-col gap-3">
            {visibleNeedsYou.map((item) => {
              const isBusy = busyId === item.id;

              if (item.kind === "remote_control") {
                const requester = item.botName || item.threadTitle || "好友";
                const titleText = item.summary?.includes("请求控制")
                  ? item.summary
                  : `${requester} 请求控制你的电脑屏幕`;

                return (
                  <div
                    key={item.id}
                    className="flex items-start justify-between gap-4 rounded-[14px] px-4 py-3.5"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-strong)",
                    }}
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <div
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
                        style={{
                          background: "var(--bg-subtle)",
                          border: "0.5px solid var(--edge-hairline)",
                          color: "var(--ink-primary)",
                        }}
                      >
                        <Monitor size={17} strokeWidth={1.75} />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                            {titleText}
                          </span>
                          <span
                            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                            style={{
                              fontSize: 11,
                              fontWeight: 500,
                              background: "color-mix(in srgb, var(--status-warning) 14%, transparent)",
                              color: "var(--status-warning)",
                            }}
                          >
                            远程控制
                          </span>
                        </div>
                        <div className="mt-1" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                          同意后对方可实时查看并操作你的 Mac 屏幕，你可以随时在顶部安全栏一键断开。
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-col items-end gap-2">
                      <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                        {formatRelativeTime(item.createdAt)}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy || !item.remoteSessionId}
                          onClick={() => void handleRespondRemoteControl(item, "deny")}
                          className="tp-btn tp-btn-ghost tp-btn-xs"
                          style={{ color: "var(--ink-tertiary)" }}
                        >
                          拒绝
                        </button>
                        <button
                          type="button"
                          disabled={isBusy || !item.remoteSessionId}
                          onClick={() => void handleRespondRemoteControl(item, "approve")}
                          className="tp-btn tp-btn-primary tp-btn-xs"
                        >
                          <Check size={12.5} />
                          {isBusy ? "处理中…" : "同意控制"}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }

              const isBlind = item.kind === "blind_pick";
              return (
                <div
                  key={item.id}
                  className="flex items-start justify-between gap-4 rounded-[14px] px-4 py-3.5"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-strong)",
                  }}
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <div
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
                      style={{
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                        color: "var(--ink-primary)",
                      }}
                    >
                      {isBlind ? (
                        <Trophy size={16} strokeWidth={1.75} />
                      ) : (
                        <ClipboardCheck size={16} strokeWidth={1.75} />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                          {item.summary}
                        </span>
                        <span
                          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                          style={{
                            fontSize: 11,
                            fontWeight: 500,
                            background: "color-mix(in srgb, var(--status-warning) 14%, transparent)",
                            color: "var(--status-warning)",
                          }}
                        >
                          {isBlind ? "待选盲选方案" : "待你审批"}
                        </span>
                      </div>
                      <div className="mt-1" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                        {item.botName ? `${item.botName} · ` : ""}
                        {item.threadTitle || "协作会话"}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-col items-end gap-2">
                    <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                      {formatRelativeTime(item.createdAt)}
                    </span>
                    <button
                      type="button"
                      onClick={() => openThread(item.threadId)}
                      className="tp-btn tp-btn-primary tp-btn-xs"
                    >
                      <span>{isBlind ? "去选方案" : "去审批"}</span>
                      <ArrowRight size={12} />
                    </button>
                  </div>
                </div>
              );
            })}

            {filteredItems.map((item) => {
              const isUnread = !item.read || item.status === "pending";
              const isBusy = busyId === item.id;
              const senderName = item.fromName || "好友";

              if (item.kind === "friend_request") {
                const isPending = item.status === "pending" || !item.status;
                const isAccepted = item.status === "accepted";
                const isIgnored = item.status === "ignored";

                return (
                  <div
                    key={item.id}
                    className="flex flex-col gap-3 rounded-[14px] px-4 py-3.5 transition-colors"
                    style={{
                      background: "var(--bg-elevated)",
                      border: isUnread
                        ? "0.5px solid var(--edge-strong)"
                        : "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-3">
                        <PersonAvatar name={senderName} avatarUrl={item.fromAvatarUrl} size={40} />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span style={{ fontSize: 14, fontWeight: 600, color: "var(--ink-primary)" }}>
                              {senderName}
                            </span>
                            <span
                              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                              style={{
                                fontSize: 11,
                                fontWeight: 540,
                                background: "var(--bg-subtle)",
                                color: "var(--ink-secondary)",
                              }}
                            >
                              <UserPlus size={11} />
                              好友申请
                            </span>
                            {isUnread ? (
                              <span
                                className="h-1.5 w-1.5 rounded-full"
                                style={{ background: "var(--ink-primary)" }}
                              />
                            ) : null}
                          </div>
                          {item.greeting ? (
                            <blockquote
                              className="mt-2 rounded-[9px] px-3 py-2"
                              style={{
                                fontSize: 13,
                                lineHeight: 1.5,
                                color: "var(--ink-secondary)",
                                background: "var(--bg-panel)",
                                borderLeft: "2px solid var(--edge-strong)",
                              }}
                            >
                              “{item.greeting}”
                            </blockquote>
                          ) : (
                            <div className="mt-1" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                              请求添加你为好友并建立 P2P 直连协作
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-col items-end gap-2">
                        <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                          {formatRelativeTime(item.createdAt)}
                        </span>

                        {isPending ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRespond(item, "ignore")}
                              className="tp-btn tp-btn-ghost tp-btn-xs"
                              style={{ color: "var(--ink-tertiary)" }}
                            >
                              忽略
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRespond(item, "accept")}
                              className="tp-btn tp-btn-primary tp-btn-xs"
                            >
                              <Check size={12.5} />
                              {isBusy ? "处理中…" : "同意"}
                            </button>
                          </div>
                        ) : (
                          <span
                            className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5"
                            style={{
                              fontSize: 11.5,
                              fontWeight: 540,
                              background: isAccepted
                                ? "color-mix(in srgb, var(--status-online) 12%, transparent)"
                                : "var(--bg-subtle)",
                              color: isAccepted ? "var(--status-online)" : "var(--ink-muted)",
                            }}
                          >
                            {isAccepted ? "已通过" : isIgnored ? "已忽略" : "已读"}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              }

              if (item.kind === "group_invite") {
                const syncParts: string[] = [];
                if (item.projectName) syncParts.push(`项目：${item.projectName}`);
                if (item.syncedDocCount) syncParts.push(`${item.syncedDocCount} 篇文档`);
                if (item.syncedMiniAppCount) syncParts.push(`${item.syncedMiniAppCount} 个小程序`);
                const syncSummary =
                  item.summary ||
                  (syncParts.length > 0 ? `已同步 ${syncParts.join(" · ")}` : "群聊上下文与成员已就绪");

                return (
                  <div
                    key={item.id}
                    className="flex items-start justify-between gap-4 rounded-[14px] px-4 py-3.5"
                    style={{
                      background: "var(--bg-elevated)",
                      border: isUnread
                        ? "0.5px solid var(--edge-strong)"
                        : "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <PersonAvatar name={senderName} avatarUrl={item.fromAvatarUrl} size={40} />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span style={{ fontSize: 14, fontWeight: 600, color: "var(--ink-primary)" }}>
                            {senderName} 邀请你加入群聊「{item.groupName || "协作群"}」
                          </span>
                          <span
                            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                            style={{
                              fontSize: 11,
                              fontWeight: 540,
                              background: "var(--bg-subtle)",
                              color: "var(--ink-secondary)",
                            }}
                          >
                            <Users size={11} />
                            群聊邀请
                          </span>
                        </div>
                        <div className="mt-1" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                          {syncSummary}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-col items-end gap-2">
                      <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                        {formatRelativeTime(item.createdAt)}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleGoToGroup(item)}
                        className="tp-btn tp-btn-secondary tp-btn-xs"
                      >
                        前往群聊
                        <ArrowRight size={12} />
                      </button>
                    </div>
                  </div>
                );
              }

              if (item.kind === "resource_shared") {
                const isMiniApp = item.resourceKind === "mini_app" || Boolean(item.miniAppId || item.miniAppName);
                const resTitle =
                  item.docTitle || item.miniAppName || item.resourceTitle || (isMiniApp ? "小程序" : "文档");
                const typeLabel = isMiniApp ? "共享小程序" : "共享文档";

                return (
                  <div
                    key={item.id}
                    className="flex items-start justify-between gap-4 rounded-[14px] px-4 py-3.5"
                    style={{
                      background: "var(--bg-elevated)",
                      border: isUnread
                        ? "0.5px solid var(--edge-strong)"
                        : "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <PersonAvatar name={senderName} avatarUrl={item.fromAvatarUrl} size={40} />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span style={{ fontSize: 14, fontWeight: 600, color: "var(--ink-primary)" }}>
                            {senderName} 向你共享了「{resTitle}」
                          </span>
                          <span
                            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                            style={{
                              fontSize: 11,
                              fontWeight: 540,
                              background: "var(--bg-subtle)",
                              color: "var(--ink-secondary)",
                            }}
                          >
                            {isMiniApp ? <LayoutGrid size={11} /> : <FileText size={11} />}
                            {typeLabel}
                          </span>
                        </div>
                        {item.summary ? (
                          <div className="mt-1" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                            {item.summary}
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-col items-end gap-2">
                      <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                        {formatRelativeTime(item.createdAt)}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleViewResource(item)}
                        className="tp-btn tp-btn-secondary tp-btn-xs"
                      >
                        去查看
                        <ArrowRight size={12} />
                      </button>
                    </div>
                  </div>
                );
              }

              // friend_removed / group_removed — calm neutral notice card
              const noticeTitle =
                item.kind === "friend_removed"
                  ? `${senderName} 已解除与你的好友关系`
                  : `你已被移出群聊「${item.groupName || "协作群"}」`;
              const noticeBody =
                item.message ||
                item.summary ||
                (item.kind === "friend_removed"
                  ? "历史对话记录已保留在本地，可随时查看或清理。"
                  : "该群聊的本地历史记录仍保存在你的设备中。");

              return (
                <div
                  key={item.id}
                  className="flex items-start justify-between gap-4 rounded-[14px] px-4 py-3"
                  style={{
                    background: "var(--bg-panel)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <div
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
                      style={{ background: "var(--bg-subtle)", color: "var(--ink-tertiary)" }}
                    >
                      <Info size={16} />
                    </div>
                    <div className="min-w-0">
                      <div style={{ fontSize: 13.5, fontWeight: 560, color: "var(--ink-secondary)" }}>
                        {noticeTitle}
                      </div>
                      <div className="mt-0.5" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                        {noticeBody}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                      {formatRelativeTime(item.createdAt)}
                    </span>
                    {!item.read ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleRespond(item, "read")}
                        className="tp-btn tp-btn-ghost tp-btn-xs"
                        style={{ color: "var(--ink-tertiary)" }}
                      >
                        知道了
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
