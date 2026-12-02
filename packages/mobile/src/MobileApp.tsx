import React, { useMemo, useState } from "react";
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
  const { snapshot, theme, onToggleTheme, onRefresh } = useStandaloneBridge({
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

  const api = useMemo(() => createMobileApi(apiBase, onRefresh), [apiBase, onRefresh]);
  const topScreen = stack[stack.length - 1] ?? null;

  const pushScreen = (next: StackScreenState) => setStack((prev) => [...prev, next]);
  const popScreen = () => setStack((prev) => prev.slice(0, -1));
  const openMeTab = () => {
    setStack([]);
    setActiveTab("me");
  };

  const totalUnread = useMemo(() => {
    const unread = snapshot.threads
      .filter((t) => !(hiddenOverrides[t.id] ?? t.hidden))
      .reduce((acc, t) => acc + t.unreadCount, 0);
    return unread + snapshot.needsYou.length;
  }, [snapshot.threads, snapshot.needsYou.length, hiddenOverrides]);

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
