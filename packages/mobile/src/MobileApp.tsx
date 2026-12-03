import React, { useEffect, useMemo, useState } from "react";
import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  BotCallPolicy,
  Friend,
  Message,
  ProjectContentPolicy,
  ReviewDiffItem,
  SheetTab,
} from "@3pace/shared";
import { cn } from "@3pace/ui";
import { createMobileApi } from "./api.ts";
import { MobileTabBar, type MobileTabId } from "./MobileTabBar.tsx";
import { ChatDetailScreen } from "./screens/ChatDetailScreen.tsx";
import { DocAndCodeViewer } from "./screens/DocAndCodeViewer.tsx";
import { MiniAppViewerScreen } from "./screens/MiniAppViewerScreen.tsx";
import { SheetMobileViewer } from "./screens/SheetMobileViewer.tsx";
import { ChatsTab } from "./tabs/ChatsTab.tsx";
import { ContactsTab } from "./tabs/ContactsTab.tsx";
import { HubTab } from "./tabs/HubTab.tsx";
import { MeTab } from "./tabs/MeTab.tsx";
import { PlansTab } from "./tabs/PlansTab.tsx";
import { useStandaloneBridge } from "./useStandaloneBridge.ts";

export interface MobileAppProps {
  snapshot?: AppBootstrapSnapshot;
  apiBase?: string;
  onRefresh?: () => Promise<void>;
  theme?: "light" | "dark";
  onToggleTheme?: () => void;
  embeddedPreview?: boolean;
}

type StackScreenState =
  | { kind: "thread"; threadId: string }
  | { kind: "doc"; docId: string }
  | { kind: "local_file"; filePath: string; title: string; folderId?: string }
  | { kind: "mini_app"; appId: string };

export function MobileApp({
  snapshot: propSnapshot,
  apiBase = "http://127.0.0.1:19300",
  onRefresh: propOnRefresh,
  theme: propTheme,
  onToggleTheme: propOnToggleTheme,
  embeddedPreview = false,
}: MobileAppProps) {
  const { snapshot, theme, isOffline, effectiveApiBase, onToggleTheme, onRefresh } = useStandaloneBridge({
    snapshot: propSnapshot,
    apiBase,
    onRefresh: propOnRefresh,
    theme: propTheme,
    onToggleTheme: propOnToggleTheme,
  });

  const [activeTab, setActiveTab] = useState<MobileTabId>("chats");
  const [stack, setStack] = useState<StackScreenState[]>([]);

  const [hiddenOverrides, setHiddenOverrides] = useState<Record<string, boolean>>({});
  const [pinnedOverrides, setPinnedOverrides] = useState<Record<string, boolean>>({});
  const [localMessagesByThread, setLocalMessagesByThread] = useState<Record<string, Message[]>>({});
  const [cardStatusOverrides, setCardStatusOverrides] = useState<Record<string, ActionCardPayload["status"]>>({});
  const [installedSkillOverrides, setInstalledSkillOverrides] = useState<Record<string, boolean>>({});
  const [diffStatusOverrides, setDiffStatusOverrides] = useState<Record<string, ReviewDiffItem["status"]>>({});
  const [projectPolicyOverrides, setProjectPolicyOverrides] = useState<Record<string, ProjectContentPolicy>>({});
  const [projectMdOverrides, setProjectMdOverrides] = useState<Record<string, string>>({});
  const [botPolicyOverrides, setBotPolicyOverrides] = useState<Record<string, BotCallPolicy>>({});
  const [localFriends, setLocalFriends] = useState<Friend[]>([]);
  const [sheetOverrides, setSheetOverrides] = useState<Record<string, SheetTab[]>>({});
  const [docContentOverrides, setDocContentOverrides] = useState<Record<string, string>>({});
  const [routineEnabledOverrides, setRoutineEnabledOverrides] = useState<Record<string, boolean>>({});
  const [routineLastRunOverrides, setRoutineLastRunOverrides] = useState<Record<string, number>>({});
  const [miniAppSignedInOverrides, setMiniAppSignedInOverrides] = useState<Record<string, boolean>>({});

  const api = useMemo(() => createMobileApi(effectiveApiBase, onRefresh), [effectiveApiBase, onRefresh]);
  const topScreen = stack[stack.length - 1] ?? null;

  const pushScreen = (next: StackScreenState) => setStack((prev) => [...prev, next]);
  const popScreen = () => setStack((prev) => prev.slice(0, -1));
  const openMeTab = () => {
    setStack([]);
    setActiveTab("me");
  };

  useEffect(() => {
    if (embeddedPreview || typeof window === "undefined" || typeof document === "undefined") return;
    const docEl = document.documentElement;
    const isNativeKbManaged = () =>
      getComputedStyle(docEl).getPropertyValue("--tp-native-kb-managed").trim() === "1";

    let scrollResetTimer: number | null = null;
    const resetScroll = () => {
      window.scrollTo(0, 0);
      docEl.scrollTop = 0;
      if (document.body) document.body.scrollTop = 0;
    };

    const onFocusIn = () => {
      resetScroll();
      requestAnimationFrame(resetScroll);
      if (scrollResetTimer !== null) window.clearTimeout(scrollResetTimer);
      scrollResetTimer = window.setTimeout(resetScroll, 60);
    };

    window.addEventListener("focusin", onFocusIn, true);
    window.addEventListener("resize", resetScroll);

    const vv = window.visualViewport;
    let managedByWeb = false;
    let syncViewport: (() => void) | null = null;

    if (vv && !isNativeKbManaged()) {
      managedByWeb = true;
      let lastWidth = window.innerWidth;
      let baselineHeight = Math.max(window.innerHeight, Math.round(vv.height));

      syncViewport = () => {
        if (isNativeKbManaged()) {
          resetScroll();
          return;
        }
        const curWidth = window.innerWidth;
        const curHeight = Math.round(vv.height);
        if (Math.abs(curWidth - lastWidth) > 40) {
          lastWidth = curWidth;
          baselineHeight = Math.max(window.innerHeight, curHeight);
        } else if (curHeight > baselineHeight) {
          baselineHeight = curHeight;
        }
        docEl.style.setProperty("--tp-viewport-height", `${curHeight}px`);
        const kbDelta = Math.max(window.innerHeight, baselineHeight) - curHeight;
        if (kbDelta > 120) {
          docEl.dataset.keyboardOpen = "1";
        } else {
          delete docEl.dataset.keyboardOpen;
          baselineHeight = Math.max(window.innerHeight, curHeight);
        }
        resetScroll();
      };

      syncViewport();
      vv.addEventListener("resize", syncViewport);
      vv.addEventListener("scroll", syncViewport);
      window.addEventListener("orientationchange", syncViewport);
    }

    return () => {
      if (scrollResetTimer !== null) window.clearTimeout(scrollResetTimer);
      window.removeEventListener("focusin", onFocusIn, true);
      window.removeEventListener("resize", resetScroll);
      if (vv && syncViewport) {
        vv.removeEventListener("resize", syncViewport);
        vv.removeEventListener("scroll", syncViewport);
        window.removeEventListener("orientationchange", syncViewport);
      }
      if (managedByWeb && !isNativeKbManaged()) {
        docEl.style.removeProperty("--tp-viewport-height");
        delete docEl.dataset.keyboardOpen;
      }
    };
  }, [embeddedPreview]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOpenNotification = (e: Event) => {
      const detail = (e as CustomEvent<{ kind?: string; threadId?: string } | undefined>).detail;
      if (!detail) return;
      void onRefresh();
      if (typeof detail.threadId === "string" && detail.threadId.trim()) {
        setActiveTab("chats");
        setStack([{ kind: "thread", threadId: detail.threadId.trim() }]);
        return;
      }
      if (detail.kind === "approval") {
        setActiveTab("hub");
        setStack([]);
        return;
      }
      if (detail.kind === "inbox") {
        setActiveTab("chats");
        setStack([]);
      }
    };
    window.addEventListener("3pace:open-notification", onOpenNotification);
    return () => window.removeEventListener("3pace:open-notification", onOpenNotification);
  }, [onRefresh]);

  const needsYouCount = useMemo(
    () => snapshot.needsYou.filter((n) => !n.actionCardId || !cardStatusOverrides[n.actionCardId]).length,
    [snapshot.needsYou, cardStatusOverrides],
  );

  const unreadInboxCount = useMemo(
    () => (snapshot.inbox ?? []).filter((i) => !i.read).length,
    [snapshot.inbox],
  );

  const totalUnread = useMemo(() => {
    const unread = snapshot.threads
      .filter((t) => !(hiddenOverrides[t.id] ?? t.hidden))
      .reduce((acc, t) => acc + t.unreadCount, 0);
    return unread + unreadInboxCount;
  }, [snapshot.threads, hiddenOverrides, unreadInboxCount]);

  const activeThread =
    topScreen?.kind === "thread" ? snapshot.threads.find((t) => t.id === topScreen.threadId) : undefined;
  const activeDoc =
    topScreen?.kind === "doc" ? snapshot.docs.find((d) => d.id === topScreen.docId) : undefined;
  const activeDocPolicy = activeDoc?.projectId
    ? (projectPolicyOverrides[activeDoc.projectId] ??
      snapshot.projects.find((p) => p.id === activeDoc.projectId)?.contentPolicy)
    : undefined;
  const activeMiniApp =
    topScreen?.kind === "mini_app" ? snapshot.miniApps.find((a) => a.id === topScreen.appId) : undefined;

  return (
    <div data-theme={theme} className={cn("tp-mobile-root", embeddedPreview && "tp-embedded")}>
      <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
        {activeTab === "chats" && (
          <ChatsTab
            snapshot={snapshot}
            api={api}
            hiddenOverrides={hiddenOverrides}
            pinnedOverrides={pinnedOverrides}
            onToggleHiddenLocal={(id, h) => setHiddenOverrides((p) => ({ ...p, [id]: h }))}
            onTogglePinnedLocal={(id, pin) => setPinnedOverrides((p) => ({ ...p, [id]: pin }))}
            onOpenThread={(threadId) => pushScreen({ kind: "thread", threadId })}
            onResolveCardLocal={(id, st) => setCardStatusOverrides((p) => ({ ...p, [id]: st }))}
            onOpenMe={openMeTab}
          />
        )}
        {activeTab === "plans" && (
          <PlansTab
            snapshot={snapshot}
            api={api}
            routineEnabledOverrides={routineEnabledOverrides}
            routineLastRunOverrides={routineLastRunOverrides}
            onToggleRoutineLocal={(id, en) => setRoutineEnabledOverrides((p) => ({ ...p, [id]: en }))}
            onMarkRoutineRanLocal={(id) => setRoutineLastRunOverrides((p) => ({ ...p, [id]: Date.now() }))}
            onOpenThread={(threadId) => pushScreen({ kind: "thread", threadId })}
            onOpenMe={openMeTab}
          />
        )}
        {activeTab === "contacts" && (
          <ContactsTab
            snapshot={snapshot}
            api={api}
            projectPolicyOverrides={projectPolicyOverrides}
            projectMdOverrides={projectMdOverrides}
            botPolicyOverrides={botPolicyOverrides}
            localFriends={localFriends}
            onUpdateProjectPolicyLocal={(id, pol) => setProjectPolicyOverrides((p) => ({ ...p, [id]: pol }))}
            onUpdateProjectMdLocal={(id, md) => setProjectMdOverrides((p) => ({ ...p, [id]: md }))}
            onUpdateBotPolicyLocal={(id, pol) => setBotPolicyOverrides((p) => ({ ...p, [id]: pol }))}
            onAddLocalFriend={(f) => setLocalFriends((p) => [...p, f])}
            onOpenThread={(threadId) => pushScreen({ kind: "thread", threadId })}
            onOpenMe={openMeTab}
          />
        )}
        {activeTab === "hub" && (
          <HubTab
            snapshot={snapshot}
            api={api}
            routineEnabledOverrides={routineEnabledOverrides}
            routineLastRunOverrides={routineLastRunOverrides}
            miniAppSignedInOverrides={miniAppSignedInOverrides}
            cardStatusOverrides={cardStatusOverrides}
            onToggleRoutineLocal={(id, en) => setRoutineEnabledOverrides((p) => ({ ...p, [id]: en }))}
            onMarkRoutineRanLocal={(id) => setRoutineLastRunOverrides((p) => ({ ...p, [id]: Date.now() }))}
            onToggleMiniAppSignedInLocal={(id, s) => setMiniAppSignedInOverrides((p) => ({ ...p, [id]: s }))}
            onResolveCardLocal={(id, st) => setCardStatusOverrides((p) => ({ ...p, [id]: st }))}
            onOpenDoc={(docId) => pushScreen({ kind: "doc", docId })}
            onOpenLocalFile={(filePath, title, folderId) =>
              pushScreen({ kind: "local_file", filePath, title, folderId })
            }
            onOpenMiniApp={(appId) => pushScreen({ kind: "mini_app", appId })}
            onOpenThread={(threadId) => pushScreen({ kind: "thread", threadId })}
            onOpenMe={openMeTab}
          />
        )}
        {activeTab === "me" && (
          <MeTab snapshot={snapshot} api={api} theme={theme} onToggleTheme={onToggleTheme} onRefresh={onRefresh} />
        )}
      </div>

      <MobileTabBar
        activeTab={activeTab}
        totalUnread={totalUnread}
        needsYouCount={needsYouCount}
        hidden={stack.length > 0}
        onSelectTab={(tab) => {
          setStack([]);
          setActiveTab(tab);
        }}
      />

      {topScreen?.kind === "thread" && activeThread && (
        <ChatDetailScreen
          thread={activeThread}
          snapshot={snapshot}
          api={api}
          isOffline={isOffline}
          localMessages={localMessagesByThread[activeThread.id] ?? []}
          cardStatusOverrides={cardStatusOverrides}
          installedSkillOverrides={installedSkillOverrides}
          diffStatusOverrides={diffStatusOverrides}
          onAppendLocalMessage={(msg) =>
            setLocalMessagesByThread((p) => ({ ...p, [activeThread.id]: [...(p[activeThread.id] ?? []), msg] }))
          }
          onResolveCardLocal={(id, st) => setCardStatusOverrides((p) => ({ ...p, [id]: st }))}
          onInstallSkillLocal={(skillId) => setInstalledSkillOverrides((p) => ({ ...p, [skillId]: true }))}
          onUpdateDiffLocal={(id, st) => setDiffStatusOverrides((p) => ({ ...p, [id]: st }))}
          onOpenDoc={(docId) => pushScreen({ kind: "doc", docId })}
          onOpenLocalFile={(filePath, title) => pushScreen({ kind: "local_file", filePath, title })}
          onBack={popScreen}
        />
      )}

      {topScreen?.kind === "doc" && activeDoc && activeDoc.kind === "sheet" && (
        <SheetMobileViewer
          doc={activeDoc}
          projectPolicy={activeDocPolicy}
          api={api}
          sheetOverrides={sheetOverrides[activeDoc.id]}
          onSaveSheetsLocal={(docId, sheets) => setSheetOverrides((p) => ({ ...p, [docId]: sheets }))}
          onBack={popScreen}
        />
      )}

      {topScreen?.kind === "doc" && activeDoc && activeDoc.kind !== "sheet" && (
        <DocAndCodeViewer
          doc={activeDoc}
          projectPolicy={activeDocPolicy}
          matchingDiff={snapshot.reviewDiffs
            .map((d) => ({ ...d, status: diffStatusOverrides[d.id] ?? d.status }))
            .find((d) => d.docId === activeDoc.id)}
          api={api}
          docContentOverride={docContentOverrides[activeDoc.id]}
          onSaveDocLocal={(docId, content) => setDocContentOverrides((p) => ({ ...p, [docId]: content }))}
          onRevertDiffLocal={(id, st) => setDiffStatusOverrides((p) => ({ ...p, [id]: st }))}
          onBack={popScreen}
        />
      )}

      {topScreen?.kind === "local_file" && (
        <DocAndCodeViewer
          localFile={{ filePath: topScreen.filePath, title: topScreen.title, folderId: topScreen.folderId }}
          matchingDiff={snapshot.reviewDiffs
            .map((d) => ({ ...d, status: diffStatusOverrides[d.id] ?? d.status }))
            .find((d) => d.localFilePath === topScreen.filePath)}
          api={api}
          onSaveDocLocal={() => {}}
          onRevertDiffLocal={(id, st) => setDiffStatusOverrides((p) => ({ ...p, [id]: st }))}
          onBack={popScreen}
        />
      )}

      {topScreen?.kind === "mini_app" && activeMiniApp && (
        <MiniAppViewerScreen
          app={activeMiniApp}
          signedInOverride={miniAppSignedInOverrides[activeMiniApp.id]}
          api={api}
          onToggleSignedInLocal={(id, s) => setMiniAppSignedInOverrides((p) => ({ ...p, [id]: s }))}
          onBack={popScreen}
        />
      )}
    </div>
  );
}
