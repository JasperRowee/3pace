import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  Bot,
  ChatAttachment,
  DiscussionChannelState,
  DocItem,
  EditorSelectionCapsule,
  FileContextCapsule,
  Group,
  GroupRecipientRouting,
  LocalFileNode,
  MiniAppItem,
  Project,
  RoutineItem,
  SkillItem,
  WorkflowExecutionMode,
  WorkflowTopMode,
} from "@3pace/shared";

export type NavSection = "messages" | "inbox" | "contacts" | "docs" | "apps" | "routines" | "modellab" | "studio";
export type ThemeMode = "light" | "dark";

export interface SelectedLocalFile {
  folderId: string;
  folderName: string;
  node: LocalFileNode;
}

export interface AppStateValue {
  snapshot: AppBootstrapSnapshot;
  loading: boolean;
  serverConnected: boolean;
  theme: ThemeMode;
  setTheme: (next: ThemeMode) => void;
  toggleTheme: () => void;
  activeSection: NavSection;
  setActiveSection: (s: NavSection) => void;
  activeThreadId: string;
  setActiveThreadId: (id: string) => void;
  activeDocId: string | null;
  activeLocalFile: SelectedLocalFile | null;
  docsAiPanelOpen: boolean;
  setDocsAiPanelOpen: (open: boolean) => void;
  docsAiThreadId: string;
  setDocsAiThreadId: (threadId: string) => void;
  docsSelectionLabel: string;
  setDocsSelectionLabel: (label: string) => void;
  capsuleDetached: boolean;
  setCapsuleDetached: (detached: boolean) => void;
  openMiniAppIds: string[];
  activeMiniAppId: string;
  mobilePreviewOpen: boolean;
  setMobilePreviewOpen: (open: boolean) => void;
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  commandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;
  refreshSnapshot: () => Promise<void>;
  openThread: (threadId: string) => void;
  openDocInWorkspace: (docId: string, opts?: { summonThreadId?: string }) => void;
  closeDocInWorkspace?: () => void;
  openLocalFileInWorkspace: (sel: SelectedLocalFile) => void;
  openMiniApp: (appId: string) => void;
  closeMiniAppTab: (appId: string) => void;
  sendMessage: (
    threadId: string,
    text: string,
    opts?: {
      replyToId?: string | null;
      /** Caller-chosen message id (`msg_…`), so the caller can bind replies (`replyToId`) to this exact request. */
      clientMsgId?: string;
      attachments?: ChatAttachment[];
      contextCapsule?: FileContextCapsule | null;
      /** Every structured capsule of a multi-file / multi-block request (Track 0 contract). */
      contextCapsules?: EditorSelectionCapsule[] | null;
      skillShare?: SkillItem | null;
      workflowMode?: "chat" | "orchestrated" | WorkflowExecutionMode;
      workflowTopMode?: WorkflowTopMode;
      targetBotId?: string;
      recipientRouting?: GroupRecipientRouting;
      discussion?: DiscussionChannelState | null;
      permissionMode?: "discuss" | "review_each" | "default" | "full_auto" | "approval";
      rhythmId?: string | null;
      loopEnabled?: boolean;
      loopMaxRounds?: number | null;
    },
  ) => Promise<void>;
  updateThreadFlags: (threadId: string, patch: { pinned?: boolean; hidden?: boolean; markRead?: boolean }) => Promise<void>;
  togglePinMessage: (threadId: string, messageId: string, pinned: boolean) => Promise<void>;
  resolveActionCard: (cardId: string, decision: Exclude<ActionCardPayload["status"], "pending">) => Promise<void>;
  resolveReview: (reviewId: string, decision: "accepted" | "reverted") => Promise<void>;
  /** Track 3: atomic per-hunk resolve of a local file review (409 DIFF_STALE → nothing written, still pending) */
  resolveLocalReview: (
    reviewId: string,
    rejectHunkIds: string[],
    expectedSha256?: string,
  ) => Promise<{ ok: true; decision: "accepted" | "reverted"; text: string } | { ok: false; code: string }>;
  updateGroup: (groupId: string, patch: Partial<Group>) => Promise<void>;
  updateProject: (projectId: string, patch: Partial<Project>) => Promise<void>;
  updateBot: (botId: string, patch: Partial<Bot>) => Promise<void>;
  updateDocOptimistic: (docId: string, patch: Partial<DocItem>) => Promise<void>;
  createNewDoc: (kind: DocItem["kind"], title: string, projectId?: string | null) => Promise<void>;
  updateMiniApp: (appId: string, patch: Partial<MiniAppItem>) => Promise<void>;
  updateRoutine: (routineId: string, patch: Partial<RoutineItem>) => Promise<void>;
}

export const EMPTY_SNAPSHOT: AppBootstrapSnapshot = {
  me: {
    id: "me",
    name: "Sen",
    irohNodeId: "iroh://node-3pace-local-mac",
    deviceName: "Sen's MacBook Pro",
    p2pOnline: true,
    pairedDevices: [{ id: "ios-1", name: "Sen's iPhone 16 Pro", platform: "ios", online: true, lastSeenAt: Date.now() }],
  },
  friends: [],
  projects: [],
  bots: [],
  groups: [],
  threads: [],
  messagesByThread: {},
  needsYou: [],
  taskLines: [],
  reviewDiffs: [],
  artifacts: [],
  processes: [],
  docs: [],
  mountedFolders: [],
  miniApps: [],
  routines: [],
  skills: [],
  mcpServers: [],
  models: [],
};
