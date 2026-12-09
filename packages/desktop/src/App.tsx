import { MobileApp } from "@3pace/mobile";
import { CommandPalette, type CommandPaletteItem } from "@3pace/ui";
import { Monitor, PanelLeft, ShieldAlert } from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import { AppSidebar } from "./components/AppSidebar.tsx";
import { IncomingShareModal } from "./components/IncomingShareModal.tsx";
import { LeftNavRail } from "./components/LeftNavRail.tsx";
import { ProfileModal, type OpenProfileEventDetail } from "./components/ProfileModal.tsx";
import { SettingsModal } from "./components/SettingsModal.tsx";
import { BotProfileModal, type OpenBotProfileEventDetail } from "./views/contacts/BotProfileModal.tsx";
import { desktopApi } from "./lib/api.ts";
import { useAppState } from "./state/AppStateContext.tsx";
import { I18nProvider } from "./state/I18nContext.tsx";
import { InboxView } from "./views/InboxView.tsx";
import { MessagesView } from "./views/MessagesView.tsx";
import { Onboarding } from "./views/Onboarding.tsx";
import {
  RemoteScreenControlModal,
  type RemoteScreenControlTarget,
} from "./views/RemoteScreenControlModal.tsx";

const ContactsView = lazy(() => import("./views/ContactsView.tsx").then((m) => ({ default: m.ContactsView })));
const DocsWorkspaceView = lazy(() => import("./views/DocsWorkspaceView.tsx").then((m) => ({ default: m.DocsWorkspaceView })));
const MiniAppsView = lazy(() => import("./views/MiniAppsView.tsx").then((m) => ({ default: m.MiniAppsView })));
const ModelLabView = lazy(() => import("./views/ModelLabView.tsx").then((m) => ({ default: m.ModelLabView })));
const RoutinesView = lazy(() => import("./views/RoutinesView.tsx").then((m) => ({ default: m.RoutinesView })));
const StudioView = lazy(() => import("./views/StudioView.tsx").then((m) => ({ default: m.StudioView })));

export function App() {
  return (
    <I18nProvider>
      <AppShell />
    </I18nProvider>
  );
}

function AppShell() {
  const {
    snapshot,
    theme,
    toggleTheme,
    activeSection,
    setActiveSection,
    commandPaletteOpen,
    setCommandPaletteOpen,
    setSettingsOpen,
    openThread,
    openDocInWorkspace,
    openMiniApp,
    sidebarCollapsed,
    setSidebarCollapsed,
    loading,
    serverConnected,
    refreshSnapshot,
  } = useAppState();

  const [profileModal, setProfileModal] = useState<{
    open: boolean;
    mode: "me" | "friend";
    friendId: string | null;
  }>({ open: false, mode: "me", friendId: null });

  const [botProfileModal, setBotProfileModal] = useState<{
    open: boolean;
    botId: string | null;
  }>({ open: false, botId: null });

  const [pendingModelLabRun, setPendingModelLabRun] = useState<{
    runId: string | null;
    nonce: number;
  } | null>(null);

  const [localScreenControlTarget, setLocalScreenControlTarget] =
    useState<RemoteScreenControlTarget | null>(null);

  const [incomingRemoteSessions, setIncomingRemoteSessions] = useState<
    Array<{
      sessionId: string;
      friendId: string;
      friendName: string;
      status: "pending" | "active" | "denied" | "ended";
      policy: "ask" | "direct";
      createdAt: number;
    }>
  >([]);
  const [respondingSessionId, setRespondingSessionId] = useState<string | null>(null);

  const isStandaloneMobile = useMemo(() => {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).get("view") === "mobile";
  }, []);

  const paletteItems = useMemo<CommandPaletteItem[]>(() => {
    const list: CommandPaletteItem[] = [];

    for (const t of snapshot.threads) {
      const kindLabel = t.kind === "group" ? "群聊" : t.kind === "bot_dm" ? "AI 成员" : "好友私聊";
      list.push({
        id: `thread-${t.id}`,
        group: "消息与对话",
        title: t.title,
        subtitle: t.projectName ? `${kindLabel} · ${t.projectName}` : kindLabel,
        onSelect: () => openThread(t.id),
      });
    }

    for (const doc of snapshot.docs) {
      list.push({
        id: `doc-${doc.id}`,
        group: "文档 · 表格 · 白板 · 幻灯片",
        title: doc.title,
        subtitle: `${doc.kind.toUpperCase()} · ${doc.visibility === "shared" ? "已共享" : "私有"}`,
        onSelect: () => openDocInWorkspace(doc.id),
      });
    }

    for (const folder of snapshot.mountedFolders) {
      list.push({
        id: `folder-${folder.id}`,
        group: "本地代码目录",
        title: folder.name,
        subtitle: folder.rootPath,
        onSelect: () => setActiveSection("docs"),
      });
    }

    for (const app of snapshot.miniApps) {
      list.push({
        id: `app-${app.id}`,
        group: "小应用",
        title: app.name,
        subtitle: app.description,
        onSelect: () => openMiniApp(app.id),
      });
    }

    list.push(
      {
        id: "act-inbox",
        group: "快捷操作",
        title: "打开收件箱",
        onSelect: () => setActiveSection("inbox"),
      },
      {
        id: "act-profile",
        group: "快捷操作",
        title: "我的主页 / 名片",
        onSelect: () => setProfileModal({ open: true, mode: "me", friendId: null }),
      },
      {
        id: "act-theme",
        group: "快捷操作",
        title: theme === "light" ? "切换到深色模式" : "切换到浅色模式",
        onSelect: toggleTheme,
      },
      {
        id: "act-routines",
        group: "快捷操作",
        title: "打开定时任务",
        onSelect: () => setActiveSection("routines"),
      },
      {
        id: "act-studio",
        group: "快捷操作",
        title: "打开技能",
        onSelect: () => setActiveSection("studio"),
      },
      {
        id: "act-remote-local",
        group: "快捷操作",
        title: "远程控制我的电脑",
        onSelect: () => setLocalScreenControlTarget({ mode: "local" }),
      },
      {
        id: "act-settings",
        group: "快捷操作",
        title: "打开设置",
        onSelect: () => setSettingsOpen(true),
      },
    );

    return list;
  }, [
    snapshot.threads,
    snapshot.docs,
    snapshot.mountedFolders,
    snapshot.miniApps,
    theme,
    openThread,
    openDocInWorkspace,
    openMiniApp,
    toggleTheme,
    setActiveSection,
    setSettingsOpen,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        setSidebarCollapsed(!sidebarCollapsed);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sidebarCollapsed, setSidebarCollapsed]);

  useEffect(() => {
    const onOpenProfile = (e: Event) => {
      const detail = (e as CustomEvent<OpenProfileEventDetail | undefined>).detail;
      if (detail?.mode === "friend" && detail.friendId) {
        setProfileModal({ open: true, mode: "friend", friendId: detail.friendId });
      } else {
        setProfileModal({ open: true, mode: "me", friendId: null });
      }
    };
    window.addEventListener("3pace:open-profile", onOpenProfile);
    return () => window.removeEventListener("3pace:open-profile", onOpenProfile);
  }, []);

  useEffect(() => {
    const onOpenBotProfile = (e: Event) => {
      const detail = (e as CustomEvent<OpenBotProfileEventDetail | undefined>).detail;
      if (detail?.botId) {
        setBotProfileModal({ open: true, botId: detail.botId });
      }
    };
    window.addEventListener("3pace:open-bot-profile", onOpenBotProfile);
    return () => window.removeEventListener("3pace:open-bot-profile", onOpenBotProfile);
  }, []);

  useEffect(() => {
    const onOpenModelLabRun = (e: Event) => {
      const detail = (e as CustomEvent<{ runId?: string | null } | undefined>).detail;
      setActiveSection("modellab");
      setPendingModelLabRun({
        runId: detail?.runId ?? null,
        nonce: Date.now(),
      });
    };
    window.addEventListener("3pace:open-model-lab-run", onOpenModelLabRun);
    return () => window.removeEventListener("3pace:open-model-lab-run", onOpenModelLabRun);
  }, [setActiveSection]);

  const pollIncomingRemoteSessions = useCallback(async () => {
    if (!serverConnected || isStandaloneMobile) return;
    const sessions = await desktopApi.fetchIncomingRemoteSessions();
    setIncomingRemoteSessions(sessions);
  }, [serverConnected, isStandaloneMobile]);

  useEffect(() => {
    if (!serverConnected || isStandaloneMobile) return;
    void pollIncomingRemoteSessions();
    const timer = window.setInterval(() => {
      void pollIncomingRemoteSessions();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [serverConnected, isStandaloneMobile, pollIncomingRemoteSessions, snapshot.needsYou]);

  // Throttled active presence ping (at most once every 30s) when window is focused and user is active
  useEffect(() => {
    if (!serverConnected || isStandaloneMobile) return;
    let lastPingAt = 0;
    const THROTTLE_MS = 30_000;

    const maybePing = () => {
      if (
        typeof document !== "undefined" &&
        (document.visibilityState !== "visible" || !document.hasFocus())
      ) {
        return;
      }
      const now = Date.now();
      if (now - lastPingAt < THROTTLE_MS) return;
      lastPingAt = now;
      void desktopApi.pingDesktopPresence();
    };

    maybePing();

    const events = ["pointermove", "pointerdown", "keydown", "focus"] as const;
    for (const evt of events) {
      window.addEventListener(evt, maybePing, { passive: true });
    }
    return () => {
      for (const evt of events) {
        window.removeEventListener(evt, maybePing);
      }
    };
  }, [serverConnected, isStandaloneMobile]);

  const handleRespondIncomingSession = async (
    sessionId: string,
    action: "approve" | "deny" | "disconnect",
  ) => {
    if (respondingSessionId) return;
    setRespondingSessionId(sessionId);
    try {
      await desktopApi.respondIncomingRemoteSession(sessionId, action);
      await Promise.all([pollIncomingRemoteSessions(), refreshSnapshot()]);
    } finally {
      setRespondingSessionId(null);
    }
  };

  const activeIncomingSession = useMemo(
    () => incomingRemoteSessions.find((s) => s.status === "active") ?? null,
    [incomingRemoteSessions],
  );
  const pendingIncomingSession = useMemo(
    () => incomingRemoteSessions.find((s) => s.status === "pending") ?? null,
    [incomingRemoteSessions],
  );

  if (isStandaloneMobile) {
    return (
      <div className="h-full w-full overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
        <MobileApp apiBase="" theme={theme} onToggleTheme={toggleTheme} />
      </div>
    );
  }

  if (!loading && serverConnected && !snapshot.me.onboardedAt) {
    return <Onboarding />;
  }

  return (
    <div className="flex h-full w-full overflow-hidden" style={{ background: "var(--bg-canvas)", color: "var(--ink-primary)" }}>
      <LeftNavRail />
      {activeSection === "messages" && !sidebarCollapsed ? <AppSidebar /> : null}

      <main className="flex flex-1 min-w-0 h-full overflow-hidden">
        {activeSection === "messages" ? <MessagesView /> : null}
        {activeSection === "inbox" ? <InboxView /> : null}
        <Suspense
          fallback={
            <div className="flex flex-1 items-center justify-center" style={{ background: "var(--bg-canvas)" }}>
              <div
                className="h-5 w-5 animate-spin rounded-full border-2 border-t-transparent"
                style={{ borderColor: "var(--edge-strong)", borderTopColor: "transparent" }}
              />
            </div>
          }
        >
          {activeSection === "contacts" ? <ContactsView /> : null}
          {activeSection === "docs" ? <DocsWorkspaceView /> : null}
          {activeSection === "apps" ? <MiniAppsView /> : null}
          {activeSection === "routines" ? <RoutinesView /> : null}
          {activeSection === "modellab" ? (
            <ModelLabView
              pendingRun={pendingModelLabRun}
              onConsumePendingRun={() => setPendingModelLabRun(null)}
            />
          ) : null}
          {activeSection === "studio" ? <StudioView /> : null}
        </Suspense>
      </main>

      {activeSection === "messages" && sidebarCollapsed ? (
        <button
          type="button"
          aria-label="展开侧栏（⌘\）"
          title="展开侧栏（⌘\）"
          onClick={() => setSidebarCollapsed(false)}
          className="tp-icon-btn tp-icon-btn-sm app-no-drag"
          style={{
            position: "fixed",
            left: 84,
            top: 10,
            zIndex: 9999,
            width: 32,
            height: 32,
            borderRadius: 9,
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            boxShadow: "0 1px 4px rgba(0, 0, 0, 0.06)",
            pointerEvents: "auto",
          }}
        >
          <PanelLeft size={16} strokeWidth={1.8} />
        </button>
      ) : null}

      <CommandPalette open={commandPaletteOpen} onClose={() => setCommandPaletteOpen(false)} items={paletteItems} />
      <SettingsModal />
      <ProfileModal
        open={profileModal.open}
        mode={profileModal.mode}
        friendId={profileModal.friendId}
        onClose={() => setProfileModal((prev) => ({ ...prev, open: false }))}
      />
      <BotProfileModal
        open={botProfileModal.open}
        botId={botProfileModal.botId}
        onClose={() => setBotProfileModal((prev) => ({ ...prev, open: false }))}
      />

      <RemoteScreenControlModal
        target={localScreenControlTarget}
        onClose={() => setLocalScreenControlTarget(null)}
      />
      <IncomingShareModal />

      {/* Active Remote Control Safety Bar */}
      {activeIncomingSession ? (
        <div
          role="alert"
          className="app-no-drag fixed top-3 left-1/2 z-[9800] flex -translate-x-1/2 items-center gap-3 rounded-full px-4 py-2"
          style={{
            background: "var(--bg-elevated)",
            border: "1px solid var(--status-danger)",
            boxShadow: "var(--shadow-popover)",
          }}
        >
          <span className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--ink-primary)]">
            <ShieldAlert size={14} style={{ color: "var(--status-danger)" }} className="shrink-0" />
            <span>正在被 {activeIncomingSession.friendName || "好友"} 远程控制屏幕</span>
          </span>
          <button
            type="button"
            disabled={respondingSessionId === activeIncomingSession.sessionId}
            onClick={() =>
              void handleRespondIncomingSession(activeIncomingSession.sessionId, "disconnect")
            }
            className="tp-press inline-flex h-[26px] shrink-0 items-center rounded-full border-0 px-3 text-[12px] font-medium text-white cursor-pointer disabled:opacity-55"
            style={{ background: "var(--status-danger)" }}
          >
            {respondingSessionId === activeIncomingSession.sessionId ? "断开中…" : "一键断开"}
          </button>
        </div>
      ) : null}

      {/* Pending Remote Control Approval Toast */}
      {pendingIncomingSession ? (
        <div
          role="dialog"
          aria-label="远程屏幕控制请求"
          className="app-no-drag fixed left-1/2 z-[9790] flex -translate-x-1/2 items-center gap-3 rounded-full px-4 py-2"
          style={{
            top: activeIncomingSession ? 60 : 12,
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-strong)",
            boxShadow: "var(--shadow-popover)",
          }}
        >
          <span className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--ink-primary)]">
            <Monitor size={14} className="shrink-0 text-[var(--ink-secondary)]" />
            <span>{pendingIncomingSession.friendName || "好友"} 请求控制你的电脑屏幕</span>
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={respondingSessionId === pendingIncomingSession.sessionId}
              onClick={() =>
                void handleRespondIncomingSession(pendingIncomingSession.sessionId, "deny")
              }
              className="tp-press inline-flex h-[26px] items-center rounded-full px-2.5 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-50"
              style={{
                background: "transparent",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              拒绝
            </button>
            <button
              type="button"
              disabled={respondingSessionId === pendingIncomingSession.sessionId}
              onClick={() =>
                void handleRespondIncomingSession(pendingIncomingSession.sessionId, "approve")
              }
              className="tp-press inline-flex h-[26px] items-center rounded-full border-0 px-3 text-[12px] font-medium cursor-pointer disabled:opacity-50"
              style={{
                background: "var(--ink-primary)",
                color: "var(--bg-canvas)",
              }}
            >
              同意
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
