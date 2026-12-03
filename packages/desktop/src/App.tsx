import { MobileApp } from "@3pace/mobile";
import { CommandPalette, type CommandPaletteItem } from "@3pace/ui";
import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { PanelLeft } from "lucide-react";
import { AppSidebar } from "./components/AppSidebar.tsx";
import { LeftNavRail } from "./components/LeftNavRail.tsx";
import { ProfileModal, type OpenProfileEventDetail } from "./components/ProfileModal.tsx";
import { SettingsModal } from "./components/SettingsModal.tsx";
import { useAppState } from "./state/AppStateContext.tsx";
import { MessagesView } from "./views/MessagesView.tsx";
import { Onboarding } from "./views/Onboarding.tsx";

const InboxView = lazy(() => import("./views/InboxView.tsx").then((m) => ({ default: m.InboxView })));
const ContactsView = lazy(() => import("./views/ContactsView.tsx").then((m) => ({ default: m.ContactsView })));
const DocsWorkspaceView = lazy(() => import("./views/DocsWorkspaceView.tsx").then((m) => ({ default: m.DocsWorkspaceView })));
const MiniAppsView = lazy(() => import("./views/MiniAppsView.tsx").then((m) => ({ default: m.MiniAppsView })));
const ModelLabView = lazy(() => import("./views/ModelLabView.tsx").then((m) => ({ default: m.ModelLabView })));
const RoutinesView = lazy(() => import("./views/RoutinesView.tsx").then((m) => ({ default: m.RoutinesView })));
const StudioView = lazy(() => import("./views/StudioView.tsx").then((m) => ({ default: m.StudioView })));

export function App() {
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
  } = useAppState();

  const [profileModal, setProfileModal] = useState<{
    open: boolean;
    mode: "me" | "friend";
    friendId: string | null;
  }>({ open: false, mode: "me", friendId: null });

  const [pendingModelLabRun, setPendingModelLabRun] = useState<{
    runId: string | null;
    nonce: number;
  } | null>(null);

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
        <Suspense fallback={null}>
          {activeSection === "inbox" ? <InboxView /> : null}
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
    </div>
  );
}
