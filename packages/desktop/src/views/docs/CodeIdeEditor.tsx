/**
 * Track 3 code IDE (mounted local folders): orchestration only.
 *  - editor: CodeMirror 6 (`code/cm`) — one view, per-tab EditorState + undo stack, viewport rendering
 *  - diff: @codemirror/merge unified view vs. saved text; git diff in a read-only CM viewer
 *  - AI: EditorSelectionCapsule for selection / symbol / terminal error, ⌘K inline instruction,
 *        per-hunk inline review of Bot edits (Track 0 InlineDiffHunk)
 *  - terminal: xterm.js on the PTY session API with an adaptive transport (no fixed 350ms polling)
 *  - search: ⌘P file filter, ⇧⌘F bounded workspace search
 */
import { applyHunkDecisions, toLegacyCapsule, type EditorSelectionCapsule, type LocalFileNode } from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  ChevronDown,
  ChevronRight,
  CornerDownLeft,
  File,
  FileCode2,
  FilePlus,
  Files,
  Folder,
  FolderGit2,
  FolderOpen,
  GitBranch,
  GitCompare,
  PanelLeft,
  Pencil,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { desktopApi } from "../../lib/api.ts";
import { useAppState, type SelectedLocalFile } from "../../state/AppStateContext.tsx";
import { buildCodeCapsule, capsulePrompt } from "./code/ai/selectionCapsule.ts";
import { ghostText } from "./code/ai/ghostText.ts";
import { createInlineCompletionProvider } from "./code/ai/inlineCompletion.ts";
import { ArenaDiffView } from "./code/arena/ArenaDiffView.tsx";
import { CodeMirrorEditor, type CodeMirrorHandle, type CodeSelectionInfo } from "./code/cm/CodeMirrorEditor.tsx";
import { detectCodeLanguage, fenceTag, languageLabel } from "./code/cm/languages.ts";
import { TabStateStore } from "./code/cm/tabStates.ts";
import { useDebouncedDiffStats } from "./code/diff/diffStats.ts";
import { inlineReview, pendingReviewHunks, reviewDecisions, setReviewHunks } from "./code/diff/inlineReview.ts";
import { commitLocalReview, findLocalReview, resolveWholeLocalReview, reviewHunks, sha256Hex, tabAfterWholeResolve } from "./code/diff/localReview.ts";
import { saveBlockReason } from "./code/files/saveGuard.ts";
import { fetchFolderFileForSearch, fetchFolderFileWithDiff, filterTreeNodes, flattenFileNodes, folderApiOrigin } from "./code/files/folderFiles.ts";
import { searchWorkspace, type WorkspaceSearchResult } from "./code/search/workspaceSearch.ts";
import { TerminalPane } from "./code/terminal/TerminalPane.tsx";
import { openPtyEventStream, resizePtySession } from "./code/terminal/ptyHttp.ts";
import type { PtyApi } from "./code/terminal/ptyTransport.ts";
import { EditorShellToolbar } from "./shell/editorShellBridge.tsx";
import { WorktreeArenaPanel } from "./WorktreeArenaPanel.tsx";

interface OpenCodeTab {
  key: string;
  folderId: string;
  folderName: string;
  node: LocalFileNode;
  content: string;
  originalContent: string;
  gitDiff: string;
  loading: boolean;
}

interface InlineConfirmAction {
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
}

export interface CodeIdeEditorProps {
  selected: SelectedLocalFile | null;
  folder?: import("@3pace/shared").MountedFolder | null;
  onSelectFile?: (sel: SelectedLocalFile) => void;
  onSummonAi?: (prompt: string, selectionLabel?: string) => void;
}

const HAIRLINE = "0.5px solid var(--edge-hairline)";
const QUICK_PROMPTS = ["解释这段代码", "检查潜在 Bug", "重构并简化逻辑", "补充单元测试"];
const GIT_LABEL: Record<string, string> = { M: "已修改", A: "新增", U: "未跟踪" };

const makeTabKey = (folderId: string, relativePath: string) => `${folderId}::${relativePath}`;

function FileTypeIcon({ name, size = 13 }: { name: string; size?: number }) {
  const lang = detectCodeLanguage(name);
  const Icon = lang === "plain" || lang === "markdown" ? File : FileCode2;
  return <Icon size={size} className="shrink-0" style={{ color: "var(--ink-tertiary)" }} />;
}

function GitBadge({ status }: { status: LocalFileNode["gitStatus"] }) {
  if (!status) return null;
  return (
    <span
      data-git-status={status}
      title={GIT_LABEL[status] ?? status}
      className="font-mono-code tp-tabular shrink-0 rounded px-1 text-[10px] font-semibold leading-tight"
      style={{
        color: status === "M" ? "var(--status-warning)" : status === "A" ? "var(--status-online)" : "var(--ink-secondary)",
        border: "0.5px solid var(--edge-strong)",
      }}
    >
      {status}
    </span>
  );
}

const toolBtn = (active = false) =>
  cn(
    "tp-press inline-flex h-7 shrink-0 items-center gap-1 rounded-[7px] border-0 px-2 text-[12px] cursor-pointer transition-colors disabled:opacity-40",
    active ? "bg-[var(--bg-raised)]" : "bg-transparent hover:bg-[var(--bg-hover)]",
  );

export function CodeIdeEditor({ selected, folder, onSelectFile, onSummonAi }: CodeIdeEditorProps) {
  const {
    snapshot,
    setDocsSelectionLabel,
    openLocalFileInWorkspace,
    setDocsAiPanelOpen,
    setCapsuleDetached,
    docsAiThreadId,
    sendMessage,
    resolveLocalReview,
  } = useAppState();

  const [activeFolderId, setActiveFolderId] = useState<string>(selected?.folderId ?? folder?.id ?? snapshot.mountedFolders[0]?.id ?? "");
  useEffect(() => {
    if (selected?.folderId) setActiveFolderId(selected.folderId);
    else if (folder?.id) setActiveFolderId(folder.id);
  }, [selected?.folderId, folder?.id]);
  const activeFolder = useMemo(
    () => snapshot.mountedFolders.find((f) => f.id === activeFolderId) ?? folder ?? snapshot.mountedFolders[0] ?? null,
    [snapshot.mountedFolders, activeFolderId, folder],
  );

  // Explorer
  const [explorerOpen, setExplorerOpen] = useState(true);
  const [sideMode, setSideMode] = useState<"files" | "search">("files");
  const [treeNodes, setTreeNodes] = useState<LocalFileNode[]>([]);
  const [treeLoading, setTreeLoading] = useState(false);
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [fileFilter, setFileFilter] = useState("");
  const [creatingFile, setCreatingFile] = useState(false);
  const [newFilePath, setNewFilePath] = useState("");
  const [createError, setCreateError] = useState("");
  const [treeError, setTreeError] = useState<string | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  // Tabs / editor
  const [tabs, setTabs] = useState<OpenCodeTab[]>([]);
  const [activeTabKey, setActiveTabKey] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"code" | "diff" | "worktrees">("code");
  const [cursor, setCursor] = useState<CodeSelectionInfo>({ from: 0, to: 0, line: 1, col: 1, selChars: 0, selLines: 0 });
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [inlineConfirm, setInlineConfirm] = useState<InlineConfirmAction | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);

  // AI
  const [aiPromptOpen, setAiPromptOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiSending, setAiSending] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);

  // Search (⇧⌘F)
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResult, setSearchResult] = useState<WorkspaceSearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [pendingReveal, setPendingReveal] = useState<{ key: string; line: number; column: number } | null>(null);

  const [terminalOpen, setTerminalOpen] = useState(false);

  const ideRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<CodeMirrorHandle | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const newFileInputRef = useRef<HTMLInputElement | null>(null);
  const aiInputRef = useRef<HTMLInputElement | null>(null);
  const tabStore = useMemo(() => new TabStateStore({ max: 24 }), []);

  const activeTab = useMemo(() => tabs.find((t) => t.key === activeTabKey) ?? tabs[0] ?? null, [tabs, activeTabKey]);
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  const showNotice = useCallback((tone: "ok" | "err", text: string) => {
    setNotice({ tone, text });
    window.setTimeout(() => setNotice((curr) => (curr?.text === text ? null : curr)), 3000);
  }, []);

  const notifyParent = useCallback(
    (sel: SelectedLocalFile) => {
      if (onSelectFile) onSelectFile(sel);
      else openLocalFileInWorkspace(sel);
    },
    [onSelectFile, openLocalFileInWorkspace],
  );

  /* ---------------- tree ---------------- */
  const refreshTree = useCallback(
    async (fId?: string) => {
      const id = fId ?? activeFolder?.id;
      if (!id) return;
      setTreeLoading(true);
      try {
        setTreeNodes(await desktopApi.fetchFolderTree(id));
      } finally {
        setTreeLoading(false);
      }
    },
    [activeFolder?.id],
  );
  useEffect(() => {
    if (activeFolder?.id) void refreshTree(activeFolder.id);
  }, [activeFolder?.id, refreshTree]);

  /* ---------------- tabs ---------------- */
  const openFileTab = useCallback(
    (sel: SelectedLocalFile, notify = true) => {
      const key = makeTabKey(sel.folderId, sel.node.relativePath);
      setActiveTabKey(key);
      if (notify) notifyParent(sel);
      const existing = tabsRef.current.find((t) => t.key === key);
      if (existing) {
        setTabs((prev) => prev.map((t) => (t.key === key ? { ...t, node: sel.node } : t)));
        if (!existing.loading) return;
      } else {
        setTabs((prev) =>
          prev.some((t) => t.key === key)
            ? prev
            : [...prev, { key, folderId: sel.folderId, folderName: sel.folderName, node: sel.node, content: "", originalContent: "", gitDiff: "", loading: true }],
        );
      }
      void fetchFolderFileWithDiff(sel.folderId, sel.node.relativePath).then(({ content, gitDiff }) => {
        setTabs((curr) => curr.map((t) => (t.key === key ? { ...t, content, originalContent: content, gitDiff, loading: false } : t)));
      });
    },
    [notifyParent],
  );

  useEffect(() => {
    if (selected) openFileTab(selected, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.folderId, selected?.node.relativePath, openFileTab]);

  const performCloseTab = useCallback(
    (key: string) => {
      const current = tabsRef.current;
      const idx = current.findIndex((t) => t.key === key);
      if (idx === -1) return;
      const next = current.filter((t) => t.key !== key);
      tabStore.delete(key);
      setTabs(next);
      if (activeTabRef.current?.key === key) {
        const fallback = next[Math.min(idx, next.length - 1)] ?? null;
        setActiveTabKey(fallback?.key ?? null);
        if (fallback) notifyParent({ folderId: fallback.folderId, folderName: fallback.folderName, node: fallback.node });
      }
    },
    [notifyParent, tabStore],
  );

  const closeTab = useCallback(
    (key: string) => {
      const target = tabsRef.current.find((t) => t.key === key);
      if (!target) return;
      if (target.content !== target.originalContent) {
        setInlineConfirm({
          message: `「${target.node.name}」有未保存的改动，确定关闭并放弃修改吗？`,
          confirmLabel: "放弃并关闭",
          danger: true,
          onConfirm: () => {
            setInlineConfirm(null);
            performCloseTab(key);
          },
        });
        return;
      }
      performCloseTab(key);
    },
    [performCloseTab],
  );

  const handleEditorChange = useCallback((text: string) => {
    const key = activeTabRef.current?.key;
    if (!key) return;
    setTabs((prev) => prev.map((t) => (t.key === key && t.content !== text ? { ...t, content: text } : t)));
  }, []);

  const handleSelectionChange = useCallback(
    (info: CodeSelectionInfo) => {
      setCursor(info);
      const doc = editorRef.current?.view?.state.doc;
      const startLine = doc ? doc.lineAt(info.from).number : info.line;
      const endLine = doc ? doc.lineAt(info.to).number : info.line;
      setDocsSelectionLabel(info.selChars > 0 && endLine > startLine ? `L${startLine}-${endLine}` : `L${startLine}`);
    },
    [setDocsSelectionLabel],
  );

  const markTabSaved = useCallback(
    (key: string, text: string, gitDiff?: string) => {
      tabStore.markSaved(key, text);
      setTabs((prev) =>
        prev.map((t) => (t.key === key ? { ...t, content: text, originalContent: text, gitDiff: gitDiff ?? t.gitDiff } : t)),
      );
    },
    [tabStore],
  );

  const reviewModeRef = useRef<"inline" | "stale" | null>(null);
  const handleSave = useCallback(async () => {
    const tab = activeTabRef.current;
    if (!tab) return;
    const blocked = saveBlockReason({ loading: tab.loading, originalContent: tab.originalContent, review: reviewModeRef.current });
    if (blocked) {
      if (blocked.code !== "loading") showNotice("err", blocked.message);
      return;
    }
    const text = editorRef.current?.getText() ?? tab.content;
    const ok = await desktopApi.saveFolderFile(tab.folderId, tab.node.relativePath, text);
    if (!ok) {
      showNotice("err", "保存失败，请检查文件权限或本机服务连接");
      return;
    }
    const refreshed = await fetchFolderFileWithDiff(tab.folderId, tab.node.relativePath);
    markTabSaved(tab.key, text, refreshed.gitDiff);
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 1400);
    void refreshTree(tab.folderId);
  }, [markTabSaved, refreshTree, showNotice]);

  /* ---------------- AI: capsule + ⌘K ---------------- */
  const currentCapsule = useCallback((): EditorSelectionCapsule | null => {
    const tab = activeTabRef.current;
    const view = editorRef.current?.view;
    if (!tab) return null;
    const text = view?.state.doc.toString() ?? tab.content;
    const sel = view?.state.selection.main ?? { from: 0, to: 0, empty: true, head: 0 };
    if (sel.empty && view) {
      const word = view.state.wordAt(sel.head);
      if (word && /^[A-Za-z_$][\w$]*$/.test(view.state.sliceDoc(word.from, word.to))) {
        return buildCodeCapsule({
          source: "symbol",
          absolutePath: tab.node.absolutePath,
          relativePath: tab.node.relativePath,
          title: tab.node.name,
          text,
          from: word.from,
          to: word.to,
          symbol: view.state.sliceDoc(word.from, word.to),
        });
      }
    }
    return buildCodeCapsule({
      source: "local_file",
      absolutePath: tab.node.absolutePath,
      relativePath: tab.node.relativePath,
      title: tab.node.name,
      text,
      from: sel.from,
      to: sel.to,
    });
  }, []);

  const sendCapsuleToAi = useCallback(
    async (capsule: EditorSelectionCapsule, instruction: string, fence: string) => {
      const prompt = capsulePrompt(capsule, instruction, fence);
      const legacy = toLegacyCapsule(capsule);
      if (onSummonAi) {
        onSummonAi(prompt, legacy.selectionLabel);
        return true;
      }
      setDocsSelectionLabel(legacy.selectionLabel ?? capsule.title);
      setCapsuleDetached(false);
      setDocsAiPanelOpen(true);
      const threadId = docsAiThreadId || snapshot.groups[0]?.threadId || snapshot.bots[0]?.dmThreadId || snapshot.threads[0]?.id || "";
      if (!threadId) {
        showNotice("err", "未找到活跃 AI 对话，请先打开侧边 AI 面板");
        return false;
      }
      await sendMessage(threadId, prompt, { contextCapsule: legacy });
      return true;
    },
    [docsAiThreadId, onSummonAi, sendMessage, setCapsuleDetached, setDocsAiPanelOpen, setDocsSelectionLabel, showNotice, snapshot.bots, snapshot.groups, snapshot.threads],
  );

  const handleSubmitAiPrompt = async (custom?: string) => {
    const instruction = (custom ?? aiPrompt).trim();
    const tab = activeTabRef.current;
    if (!instruction || !tab || aiSending) return;
    const capsule = currentCapsule();
    if (!capsule) return;
    setAiSending(true);
    try {
      if (await sendCapsuleToAi(capsule, instruction, fenceTag(tab.node.name))) {
        setAiPrompt("");
        setAiPromptOpen(false);
      }
    } finally {
      setAiSending(false);
    }
  };

  /* ---------------- AI review: per-hunk inline ---------------- */
  const relatedReview = useMemo(
    () => (activeTab ? findLocalReview(snapshot.reviewDiffs, activeTab.node.absolutePath) : undefined),
    [snapshot.reviewDiffs, activeTab],
  );
  const relatedReviewRef = useRef(relatedReview);
  relatedReviewRef.current = relatedReview;
  const reviewHunksRef = useRef<ReturnType<typeof reviewHunks>>([]);
  const [reviewMode, setReviewMode] = useState<"inline" | "stale" | null>(null);
  reviewModeRef.current = reviewMode;

  /** True when `key` is still the tab shown in the editor (after an await the user may have switched tabs). */
  const isActiveTab = (key: string) => activeTabRef.current?.key === key;
  /** Clears review decorations of a tab, whether it is shown or parked in the per-tab state store. */
  const clearTabReview = useCallback(
    (key: string) => {
      if (activeTabRef.current?.key === key) {
        editorRef.current?.view?.dispatch({ effects: setReviewHunks.of([]) });
        setReviewMode(null);
        return;
      }
      const parked = tabStore.get(key);
      if (parked) tabStore.set(key, parked.update({ effects: setReviewHunks.of([]) }).state);
    },
    [tabStore],
  );

  const finishReview = useCallback(async () => {
    const tab = activeTabRef.current;
    const review = relatedReviewRef.current;
    const view = editorRef.current?.view;
    if (!tab || !review || !view || reviewBusy) return;
    const decisions = reviewDecisions(view.state);
    const rejectIds = Object.entries(decisions)
      .filter(([, d]) => d === "rejected")
      .map(([id]) => id);
    // The buffer is "clean" when it equals the AI text with the rejected hunks restored (no manual edits).
    const expected = applyHunkDecisions(review.afterText, reviewHunksRef.current, rejectIds);
    const userEdited = view.state.doc.toString().replace(/\r\n/g, "\n") !== expected;
    const hunks = reviewHunksRef.current;
    setReviewBusy(true);
    try {
      const res = await commitLocalReview({
        review,
        hunks,
        rejectIds,
        tabDirty: userEdited,
        // the disk text this tab opened: the server refuses if the file moved on since
        expectedSha256: await sha256Hex(tab.originalContent),
        api: { resolveLocal: (id, reject, sha) => resolveLocalReview(id, reject, sha) },
      });
      if (!res.ok) {
        showNotice(
          "err",
          res.reason === "stale" ? "文件已被修改，AI 改动已过期，未写入" : res.reason === "dirty" ? "有未保存的手动修改，请先保存或撤销" : "写入文件失败",
        );
        if (res.reason === "stale" && isActiveTab(tab.key)) setReviewMode("stale");
        return;
      }
      // everything below is keyed by the REVIEW's tab — never by whatever tab is active now
      if (res.decision === "reverted") {
        const refreshed = await fetchFolderFileWithDiff(tab.folderId, tab.node.relativePath);
        markTabSaved(tab.key, refreshed.content, refreshed.gitDiff);
        showNotice("ok", "已驳回全部 AI 改动");
      } else {
        markTabSaved(tab.key, res.text);
        showNotice("ok", rejectIds.length ? `已应用 AI 改动（驳回 ${rejectIds.length} 处）` : "已接受全部 AI 改动");
      }
      clearTabReview(tab.key);
      void refreshTree(tab.folderId);
    } finally {
      setReviewBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clearTabReview, markTabSaved, refreshTree, resolveLocalReview, reviewBusy, showNotice]);

  const handleHunkDecision = useCallback(() => {
    const view = editorRef.current?.view;
    if (view && pendingReviewHunks(view.state).length === 0) void finishReview();
  }, [finishReview]);
  const handleHunkDecisionRef = useRef(handleHunkDecision);
  handleHunkDecisionRef.current = handleHunkDecision;

  const editorExtensions = useMemo(
    () => [
      inlineReview({ onDecision: () => queueMicrotask(() => handleHunkDecisionRef.current()) }),
      // Tab ghost completion: server single-shot completion, cancelled on the next keystroke / caret move / tab
      // switch; never while an AI review is being decided on this tab.
      ghostText({
        provider: createInlineCompletionProvider({
          origin: folderApiOrigin,
          target: () => {
            const tab = activeTabRef.current;
            if (!tab || tab.loading || reviewModeRef.current === "inline") return null;
            return { path: tab.node.relativePath, language: detectCodeLanguage(tab.node.name) };
          },
        }),
      }),
    ],
    [],
  );

  // Load the review's hunks into the editor once the tab shows the AI text
  useEffect(() => {
    const view = editorRef.current?.view;
    const tab = activeTab;
    if (!view || !tab || tab.loading || !relatedReview) {
      setReviewMode(null);
      return;
    }
    const norm = (s: string) => s.replace(/\r\n/g, "\n");
    if (norm(tab.originalContent) !== norm(relatedReview.afterText)) {
      setReviewMode("stale");
      return;
    }
    reviewHunksRef.current = reviewHunks(relatedReview);
    view.dispatch({ effects: setReviewHunks.of(reviewHunksRef.current) });
    setReviewMode("inline");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab?.key, activeTab?.loading, relatedReview?.id]);

  const resolveWholeReview = async (decision: "accepted" | "reverted") => {
    const tab = activeTabRef.current;
    const review = relatedReviewRef.current;
    if (!tab || !review || reviewBusy) return;
    if (decision === "reverted" && reviewModeRef.current === "stale") {
      showNotice("err", "AI 改动已过期，整体回滚会覆盖之后的修改，已阻止");
      return;
    }
    const view = editorRef.current?.view;
    let tabDirty = false;
    if (view) {
      // clean = AI text with the hunks already rejected in the editor restored (no manual edits)
      const rejectIds = Object.entries(reviewDecisions(view.state))
        .filter(([, d]) => d === "rejected")
        .map(([id]) => id);
      tabDirty = view.state.doc.toString().replace(/\r\n/g, "\n") !== applyHunkDecisions(review.afterText, reviewHunksRef.current, rejectIds);
    }
    setReviewBusy(true);
    try {
      const res = await resolveWholeLocalReview({
        review,
        decision,
        tabDirty,
        expectedSha256: await sha256Hex(tab.originalContent),
        api: { resolveLocal: (id, reject, sha) => resolveLocalReview(id, reject, sha) },
      });
      if (!res.ok) {
        if (res.reason === "stale" && isActiveTab(tab.key)) setReviewMode("stale");
        showNotice("err", res.reason === "stale" ? "文件已被修改，AI 改动已过期，未回滚" : res.reason === "dirty" ? "有未保存的手动修改，请先保存或撤销" : "写入文件失败");
        return;
      }
      const refreshed = await fetchFolderFileWithDiff(tab.folderId, tab.node.relativePath);
      // 全部接受 keeps the review tab's buffer (unsaved manual edits stay dirty until ⌘S); 全部回滚 follows the disk.
      // The buffer is read from THAT tab (shown or parked), never from whatever tab is active after the await.
      const bufferText = isActiveTab(tab.key)
        ? (editorRef.current?.view?.state.doc.toString() ?? tab.content)
        : (tabStore.get(tab.key)?.doc.toString() ?? tabsRef.current.find((t) => t.key === tab.key)?.content ?? tab.content);
      const next = tabAfterWholeResolve({ decision: res.decision, bufferText, diskText: refreshed.content });
      if (isActiveTab(tab.key)) {
        if (next.content !== bufferText) {
          const v = editorRef.current?.view;
          v?.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: next.content } });
        }
      } else {
        const parked = tabStore.get(tab.key);
        if (parked && next.content !== bufferText) {
          tabStore.set(tab.key, parked.update({ changes: { from: 0, to: parked.doc.length, insert: next.content } }).state);
        }
      }
      clearTabReview(tab.key);
      tabStore.markSaved(tab.key, next.originalContent);
      setTabs((prev) =>
        prev.map((t) => (t.key === tab.key ? { ...t, content: next.content, originalContent: next.originalContent, gitDiff: refreshed.gitDiff ?? t.gitDiff } : t)),
      );
      void refreshTree(tab.folderId);
    } finally {
      setReviewBusy(false);
    }
  };

  /* ---------------- workspace search (⇧⌘F) ---------------- */
  useEffect(() => {
    if (sideMode !== "search" || !activeFolder) return;
    const q = searchQuery.trim();
    if (!q) {
      setSearchResult(null);
      return;
    }
    const ac = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      const openTexts = new Map(tabsRef.current.filter((t) => t.folderId === activeFolder.id && !t.loading).map((t) => [t.node.relativePath, t.content]));
      void searchWorkspace({
        files: flattenFileNodes(treeNodes),
        query: q,
        readFile: (rel, opts) => fetchFolderFileForSearch(activeFolder.id, rel, opts),
        openTexts,
        signal: ac.signal,
      })
        .then((res) => setSearchResult(res))
        .catch(() => {})
        .finally(() => {
          if (!ac.signal.aborted) setSearching(false);
        });
    }, 250);
    return () => {
      ac.abort();
      window.clearTimeout(timer);
    };
  }, [sideMode, searchQuery, treeNodes, activeFolder]);

  useEffect(() => {
    const view = editorRef.current?.view;
    if (!pendingReveal || !view || activeTab?.key !== pendingReveal.key || activeTab.loading) return;
    const line = view.state.doc.line(Math.min(pendingReveal.line, view.state.doc.lines));
    const pos = Math.min(line.to, line.from + pendingReveal.column - 1);
    view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    view.focus();
    setPendingReveal(null);
  }, [pendingReveal, activeTab?.key, activeTab?.loading]);

  /* ---------------- shortcuts: ⌘S ⌘K ⌘P ⌘` ⇧⌘F ---------------- */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const lower = e.key.toLowerCase();
      const isSearch = lower === "f" && e.shiftKey;
      const isIde = lower === "s" || lower === "k" || lower === "p" || e.key === "`" || e.code === "Backquote" || isSearch;
      if (!isIde) return;
      const container = ideRef.current;
      const target = (e.target instanceof HTMLElement ? e.target : document.activeElement) as HTMLElement | null;
      const inside = Boolean(container && target && container.contains(target));
      if (!inside && target) {
        const tag = target.tagName;
        const editableOutside =
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target.isContentEditable ||
          Boolean(target.closest("[contenteditable='true'], [role='dialog'], [aria-modal='true'], .tp-modal"));
        if (editableOutside) return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (lower === "s") void handleSave();
      else if (lower === "k") {
        setAiPromptOpen((v) => {
          if (!v) window.requestAnimationFrame(() => aiInputRef.current?.focus());
          return !v;
        });
      } else if (isSearch) {
        setExplorerOpen(true);
        setSideMode("search");
        window.requestAnimationFrame(() => searchInputRef.current?.focus());
      } else if (lower === "p") {
        setExplorerOpen(true);
        setSideMode("files");
        window.requestAnimationFrame(() => {
          filterInputRef.current?.focus();
          filterInputRef.current?.select();
        });
      } else setTerminalOpen((v) => !v);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [handleSave]);

  /* ---------------- file ops ---------------- */
  const performCreateFile = async (cleaned: string) => {
    if (!activeFolder) return;
    setCreateError("");
    if (!(await desktopApi.saveFolderFile(activeFolder.id, cleaned, ""))) {
      setCreateError("创建文件失败");
      return;
    }
    setCreatingFile(false);
    setNewFilePath("");
    const updated = await desktopApi.fetchFolderTree(activeFolder.id);
    setTreeNodes(updated);
    const node =
      flattenFileNodes(updated).find((f) => f.relativePath === cleaned) ?? {
        name: cleaned.split("/").pop() || cleaned,
        relativePath: cleaned,
        absolutePath: `${activeFolder.rootPath.replace(/\/+$/, "")}/${cleaned}`,
        kind: "file" as const,
        gitStatus: "U" as const,
      };
    const parts = cleaned.split("/");
    if (parts.length > 1) {
      setExpandedDirs((prev) => {
        const next = { ...prev };
        for (let i = 1; i < parts.length; i += 1) next[parts.slice(0, i).join("/")] = true;
        return next;
      });
    }
    openFileTab({ folderId: activeFolder.id, folderName: activeFolder.name, node });
  };

  const handleCreateFile = async () => {
    if (!activeFolder) return;
    const cleaned = newFilePath.trim().replace(/^\/+/, "");
    if (!cleaned) {
      setCreatingFile(false);
      setCreateError("");
      return;
    }
    if (cleaned.split("/").some((seg) => seg === ".." || seg === ".")) {
      setCreateError("路径不能包含 . 或 ..");
      return;
    }
    if (flattenFileNodes(treeNodes).some((f) => f.relativePath === cleaned)) {
      setInlineConfirm({
        message: `文件「${cleaned}」已存在，确定清空并覆盖原内容吗？`,
        confirmLabel: "覆盖创建",
        danger: true,
        onConfirm: async () => {
          setInlineConfirm(null);
          await performCreateFile(cleaned);
        },
      });
      return;
    }
    await performCreateFile(cleaned);
  };

  const handleCommitRename = async (node: LocalFileNode) => {
    if (!activeFolder) return;
    const nextName = renameDraft.trim();
    setRenamingPath(null);
    if (!nextName || nextName === node.name) return;
    if (/[/\\]/.test(nextName) || nextName === "." || nextName === "..") {
      setTreeError("文件名不能包含路径分隔符");
      return;
    }
    setTreeError(null);
    try {
      const res = await fetch(`${folderApiOrigin()}/api/folders/${encodeURIComponent(activeFolder.id)}/rename`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fromPath: node.relativePath, newName: nextName }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; to?: string; relativePath?: string; absolutePath?: string; error?: string } | null;
      if (!res.ok || data?.ok === false) {
        setTreeError(data?.error ?? `重命名失败 (HTTP ${res.status})`);
        return;
      }
      const newRel =
        data?.to ??
        data?.relativePath ??
        [...node.relativePath.split("/").slice(0, -1), nextName].join("/");
      const newAbs = data?.absolutePath ?? `${activeFolder.rootPath.replace(/\/+$/, "")}/${newRel}`;
      const oldKey = makeTabKey(activeFolder.id, node.relativePath);
      const newKey = makeTabKey(activeFolder.id, newRel);
      const updatedNode: LocalFileNode = { ...node, name: nextName, relativePath: newRel, absolutePath: newAbs };
      tabStore.rename(oldKey, newKey);
      setTabs((prev) => prev.map((t) => (t.key === oldKey ? { ...t, key: newKey, node: updatedNode } : t)));
      if (activeTabRef.current?.key === oldKey) {
        setActiveTabKey(newKey);
        notifyParent({ folderId: activeFolder.id, folderName: activeFolder.name, node: updatedNode });
      }
      await refreshTree(activeFolder.id);
    } catch {
      setTreeError("重命名失败，无法连接本机服务");
    }
  };

  const performDeleteFile = async (node: LocalFileNode) => {
    if (!activeFolder) return;
    setTreeError(null);
    try {
      const qs = new URLSearchParams({ path: node.relativePath });
      const res = await fetch(`${folderApiOrigin()}/api/folders/${encodeURIComponent(activeFolder.id)}/file?${qs}`, { method: "DELETE" });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || data?.ok === false) {
        setTreeError(data?.error ?? `删除失败 (HTTP ${res.status})`);
        return;
      }
      performCloseTab(makeTabKey(activeFolder.id, node.relativePath));
      await refreshTree(activeFolder.id);
    } catch {
      setTreeError("删除文件失败，无法连接本机服务");
    }
  };

  /* ---------------- terminal ---------------- */
  const ptyApi = useMemo<PtyApi>(
    () => ({
      create: (cwd) => desktopApi.createIdeTerminalSession(cwd),
      stream: (id, after, handlers) => openPtyEventStream(id, after, handlers),
      resize: (id, cols, rows) => resizePtySession(id, cols, rows),
      write: (id, data) => desktopApi.writeIdeTerminal(id, data),
      signal: (id, sig) => desktopApi.signalIdeTerminal(id, sig),
      close: (id) => desktopApi.closeIdeTerminalSession(id),
    }),
    [],
  );

  /* ---------------- derived ---------------- */
  const filteredTree = useMemo(() => filterTreeNodes(treeNodes, fileFilter), [treeNodes, fileFilter]);
  const flatFiltered = useMemo(() => flattenFileNodes(filteredTree), [filteredTree]);
  const saveBlocked = activeTab ? saveBlockReason({ loading: activeTab.loading, originalContent: activeTab.originalContent, review: reviewMode }) : null;
  const isDirty = Boolean(activeTab && !activeTab.loading && activeTab.content !== activeTab.originalContent);
  const diffStats = useDebouncedDiffStats(activeTab && !activeTab.loading ? activeTab.originalContent : null, activeTab && !activeTab.loading ? activeTab.content : null);
  const language = activeTab ? detectCodeLanguage(activeTab.node.name) : "plain";
  const breadcrumb = activeTab ? activeTab.node.relativePath.split("/").filter(Boolean) : [];
  const showGitDiffViewer = viewMode === "diff" && activeTab && !isDirty && activeTab.gitDiff.trim();

  const renderTree = (nodes: LocalFileNode[], depth = 0): ReactNode => {
    if (!activeFolder) return null;
    return nodes.map((node) => {
      if (node.kind === "dir") {
        const open = fileFilter.trim() ? true : (expandedDirs[node.relativePath] ?? depth < 1);
        return (
          <div key={node.relativePath}>
            <button
              type="button"
              onClick={() => setExpandedDirs((p) => ({ ...p, [node.relativePath]: !open }))}
              className="flex w-full items-center gap-1.5 rounded-[7px] border-0 bg-transparent py-1 pr-2 text-left cursor-pointer hover:bg-[var(--bg-hover)]"
              style={{ paddingLeft: 8 + depth * 13, fontSize: 12.5, color: "var(--ink-secondary)" }}
            >
              {open ? <ChevronDown size={11.5} className="shrink-0 opacity-60" /> : <ChevronRight size={11.5} className="shrink-0 opacity-60" />}
              {open ? <FolderOpen size={13} className="shrink-0 opacity-70" /> : <Folder size={13} className="shrink-0 opacity-70" />}
              <span className="min-w-0 flex-1 truncate">{node.name}</span>
              <GitBadge status={node.gitStatus} />
            </button>
            {open && node.children ? renderTree(node.children, depth + 1) : null}
          </div>
        );
      }
      const key = makeTabKey(activeFolder.id, node.relativePath);
      const selectedRow = activeTab?.key === key;
      const tab = tabs.find((t) => t.key === key);
      const dirty = tab ? !tab.loading && tab.content !== tab.originalContent : false;
      const renaming = renamingPath === node.relativePath;
      return (
        <div
          key={node.relativePath}
          className="group flex w-full items-center justify-between gap-1 rounded-[7px] py-0.5 pr-1.5"
          style={{ paddingLeft: 20 + depth * 13, background: selectedRow ? "var(--bg-raised)" : "transparent" }}
        >
          {renaming ? (
            <input
              autoFocus
              type="text"
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={() => void handleCommitRename(node)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleCommitRename(node);
                } else if (e.key === "Escape") setRenamingPath(null);
              }}
              className="font-mono-code h-6 min-w-0 flex-1 rounded-[6px] px-1.5 text-[12px] outline-none"
              style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-primary)" }}
            />
          ) : (
            <button
              type="button"
              onClick={() => openFileTab({ folderId: activeFolder.id, folderName: activeFolder.name, node })}
              className="flex min-w-0 flex-1 items-center gap-1.5 border-0 bg-transparent py-0.5 text-left cursor-pointer outline-none"
              style={{ fontSize: 12.5, color: selectedRow ? "var(--ink-primary)" : "var(--ink-secondary)", fontWeight: selectedRow ? 550 : 400 }}
            >
              <FileTypeIcon name={node.name} />
              <span className="truncate">{node.name}</span>
            </button>
          )}
          <span className="flex shrink-0 items-center gap-0.5">
            {!renaming ? (
              <span className="hidden items-center gap-0.5 group-hover:inline-flex">
                <button
                  type="button"
                  title="重命名文件"
                  aria-label="重命名文件"
                  onClick={(e) => {
                    e.stopPropagation();
                    setRenamingPath(node.relativePath);
                    setRenameDraft(node.name);
                  }}
                  className="inline-flex h-5 w-5 items-center justify-center rounded border-0 bg-transparent p-0 cursor-pointer hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  <Pencil size={11} />
                </button>
                <button
                  type="button"
                  title="删除文件"
                  aria-label="删除文件"
                  onClick={(e) => {
                    e.stopPropagation();
                    setInlineConfirm({
                      message: `确定删除文件「${node.relativePath}」吗？此操作将直接从磁盘移除该文件。`,
                      confirmLabel: "确认删除",
                      danger: true,
                      onConfirm: async () => {
                        setInlineConfirm(null);
                        await performDeleteFile(node);
                      },
                    });
                  }}
                  className="inline-flex h-5 w-5 items-center justify-center rounded border-0 bg-transparent p-0 cursor-pointer hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--status-danger)" }}
                >
                  <Trash2 size={11} />
                </button>
              </span>
            ) : null}
            {dirty ? <span className="h-1.5 w-1.5 rounded-full" style={{ background: "var(--accent)" }} title="未保存" /> : null}
            <GitBadge status={node.gitStatus} />
          </span>
        </div>
      );
    });
  };

  return (
    <div ref={ideRef} className="flex flex-1 min-h-0 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      {/* Editor tools → the single 44px EditorShell bar */}
      <EditorShellToolbar className="flex shrink-0 items-center gap-1 px-2" style={{ borderBottom: HAIRLINE }}>
        <div className="flex items-center gap-0.5">
          <button type="button" className={toolBtn(aiPromptOpen)} style={{ color: "var(--ink-secondary)" }} disabled={!activeTab} onClick={() => setAiPromptOpen((v) => !v)} title="⌘K 选中代码让 AI 修改">
            <Sparkles size={13} />
            <span>AI 改代码</span>
            <kbd className="font-mono-code text-[10px]" style={{ color: "var(--ink-muted)" }}>⌘K</kbd>
          </button>
          <button
            type="button"
            className={toolBtn(viewMode === "diff")}
            style={{ color: "var(--ink-secondary)" }}
            disabled={!activeTab}
            onClick={() => setViewMode((v) => (v === "diff" ? "code" : "diff"))}
            title="对比未保存改动 / Git Diff"
          >
            <GitCompare size={13} />
            <span>Diff</span>
            {diffStats && (diffStats.additions || diffStats.deletions) ? (
              <span className="font-mono-code tp-tabular text-[10.5px]" style={{ color: "var(--ink-tertiary)" }}>
                +{diffStats.additions} −{diffStats.deletions}
              </span>
            ) : null}
          </button>
          <button type="button" className={toolBtn(viewMode === "worktrees")} style={{ color: "var(--ink-secondary)" }} onClick={() => setViewMode((v) => (v === "worktrees" ? "code" : "worktrees"))} title="多 Bot 隔离分支对比">
            <GitBranch size={13} />
            <span>Worktrees</span>
          </button>
          <button type="button" className={toolBtn(terminalOpen)} style={{ color: "var(--ink-secondary)" }} onClick={() => setTerminalOpen((v) => !v)} title="内置终端 (⌘`)">
            <Terminal size={13} />
            <span>终端</span>
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          {notice ? (
            <span className="max-w-[240px] truncate text-[11.5px]" style={{ color: notice.tone === "err" ? "var(--status-danger)" : "var(--ink-secondary)" }} title={notice.text}>
              {notice.text}
            </span>
          ) : null}
          <button
            type="button"
            disabled={!activeTab || Boolean(saveBlocked)}
            onClick={() => void handleSave()}
            className="tp-press inline-flex h-7 items-center gap-1 rounded-full border-0 px-3 text-[12px] font-medium cursor-pointer disabled:opacity-40"
            style={{
              background: isDirty ? "var(--accent)" : "var(--bg-subtle)",
              color: isDirty ? "var(--accent-ink)" : "var(--ink-secondary)",
            }}
            title={saveBlocked && saveBlocked.code !== "loading" ? `保存不可用：${saveBlocked.message}` : "保存 (⌘S)"}
          >
            <Save size={12} />
            <span>{savedFlash ? "已保存" : "保存"}</span>
          </button>
        </div>
      </EditorShellToolbar>

      <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Explorer / search */}
      {explorerOpen ? (
        <aside className="flex w-[240px] shrink-0 flex-col overflow-hidden select-none" style={{ background: "var(--bg-panel)", borderRight: HAIRLINE }}>
          <div className="flex h-9 shrink-0 items-center justify-between gap-1 px-2.5" style={{ borderBottom: HAIRLINE }}>
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <FolderGit2 size={13.5} className="shrink-0" style={{ color: "var(--ink-secondary)" }} />
              {snapshot.mountedFolders.length > 1 ? (
                <select
                  value={activeFolder?.id ?? ""}
                  onChange={(e) => setActiveFolderId(e.target.value)}
                  className="min-w-0 flex-1 truncate border-0 bg-transparent text-[12px] font-semibold outline-none cursor-pointer"
                  style={{ color: "var(--ink-primary)" }}
                >
                  {snapshot.mountedFolders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="truncate text-[12px] font-semibold" style={{ color: "var(--ink-primary)" }}>
                  {activeFolder?.name ?? "代码目录"}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-0.5" style={{ color: "var(--ink-secondary)" }}>
              <button type="button" title="文件 (⌘P)" onClick={() => setSideMode("files")} className={toolBtn(sideMode === "files")} style={{ height: 24, padding: "0 5px" }}>
                <Files size={12.5} />
              </button>
              <button type="button" title="全局搜索 (⇧⌘F)" onClick={() => setSideMode("search")} className={toolBtn(sideMode === "search")} style={{ height: 24, padding: "0 5px" }}>
                <Search size={12.5} />
              </button>
              <button
                type="button"
                title="新建文件"
                onClick={() => {
                  setSideMode("files");
                  setCreatingFile(true);
                  setCreateError("");
                  window.requestAnimationFrame(() => newFileInputRef.current?.focus());
                }}
                className={toolBtn()}
                style={{ height: 24, padding: "0 5px" }}
              >
                <FilePlus size={12.5} />
              </button>
              <button type="button" title="刷新文件树" onClick={() => void refreshTree()} className={toolBtn()} style={{ height: 24, padding: "0 5px" }}>
                <RefreshCw size={12} className={treeLoading ? "animate-spin" : undefined} />
              </button>
              <button type="button" title="收起" onClick={() => setExplorerOpen(false)} className={toolBtn()} style={{ height: 24, padding: "0 5px" }}>
                <PanelLeft size={12.5} />
              </button>
            </div>
          </div>

          {sideMode === "files" ? (
            <>
              <div className="px-2 py-2" style={{ borderBottom: HAIRLINE }}>
                <div className="flex h-7 items-center gap-1.5 rounded-[12px] px-2" style={{ background: "var(--bg-elevated)", border: HAIRLINE }}>
                  <Search size={12} className="shrink-0" style={{ color: "var(--ink-muted)" }} />
                  <input
                    ref={filterInputRef}
                    type="text"
                    value={fileFilter}
                    onChange={(e) => setFileFilter(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && flatFiltered[0] && activeFolder) {
                        e.preventDefault();
                        openFileTab({ folderId: activeFolder.id, folderName: activeFolder.name, node: flatFiltered[0] });
                      } else if (e.key === "Escape") {
                        setFileFilter("");
                        filterInputRef.current?.blur();
                      }
                    }}
                    placeholder="筛选文件…"
                    className="min-w-0 flex-1 border-0 bg-transparent text-[12px] outline-none"
                    style={{ color: "var(--ink-primary)" }}
                  />
                  <span className="font-mono-code shrink-0 text-[10px]" style={{ color: "var(--ink-muted)" }}>
                    ⌘P
                  </span>
                </div>
              </div>
              {creatingFile ? (
                <div className="px-2 py-2" style={{ borderBottom: HAIRLINE }}>
                  <div className="flex items-center gap-1">
                    <input
                      ref={newFileInputRef}
                      type="text"
                      value={newFilePath}
                      onChange={(e) => setNewFilePath(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleCreateFile();
                        } else if (e.key === "Escape") {
                          setCreatingFile(false);
                          setNewFilePath("");
                          setCreateError("");
                        }
                      }}
                      placeholder="src/helper.ts"
                      className="font-mono-code h-7 min-w-0 flex-1 rounded-[12px] px-2 text-[11.5px] outline-none"
                      style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-primary)" }}
                    />
                    <button
                      type="button"
                      onClick={() => void handleCreateFile()}
                      className="tp-press inline-flex h-7 shrink-0 items-center rounded-full border-0 px-2.5 text-[11.5px] font-medium cursor-pointer"
                      style={{ background: "var(--accent)", color: "var(--accent-ink)" }}
                    >
                      创建
                    </button>
                  </div>
                  {createError ? (
                    <div className="mt-1 text-[11px]" style={{ color: "var(--status-danger)" }}>
                      {createError}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {treeError ? (
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]" style={{ color: "var(--status-danger)", borderBottom: HAIRLINE }}>
                  <span className="truncate">{treeError}</span>
                  <button type="button" onClick={() => setTreeError(null)} className="border-0 bg-transparent p-0 cursor-pointer" style={{ color: "var(--ink-muted)" }}>
                    <X size={11} />
                  </button>
                </div>
              ) : null}
              <div className="flex-1 overflow-y-auto px-1.5 py-1.5">
                {filteredTree.length === 0 ? (
                  <div className="px-2.5 py-6 text-center text-[12px]" style={{ color: "var(--ink-muted)" }}>
                    {fileFilter ? "没有匹配的文件" : treeLoading ? "正在扫描目录…" : "目录暂无文件"}
                  </div>
                ) : (
                  renderTree(filteredTree)
                )}
              </div>
            </>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="px-2 py-2" style={{ borderBottom: HAIRLINE }}>
                <div className="flex h-7 items-center gap-1.5 rounded-[12px] px-2" style={{ background: "var(--bg-elevated)", border: HAIRLINE }}>
                  <Search size={12} className="shrink-0" style={{ color: "var(--ink-muted)" }} />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="在工作区中搜索…"
                    className="min-w-0 flex-1 border-0 bg-transparent text-[12px] outline-none"
                    style={{ color: "var(--ink-primary)" }}
                  />
                </div>
                {searchResult ? (
                  <div className="tp-tabular mt-1.5 text-[10.5px]" style={{ color: "var(--ink-muted)" }}>
                    {searchResult.results.length} 处 · {searchResult.scannedFiles} 个文件{searchResult.truncated ? " · 已达上限，结果不完整" : ""}
                    {searching ? " · 搜索中…" : ""}
                  </div>
                ) : null}
              </div>
              <div className="flex-1 overflow-y-auto py-1">
                {searchResult?.results.map((hit) => (
                  <button
                    key={`${hit.relativePath}:${hit.line}:${hit.column}`}
                    type="button"
                    onClick={() => {
                      if (!activeFolder) return;
                      const node = flattenFileNodes(treeNodes).find((n) => n.relativePath === hit.relativePath);
                      if (!node) return;
                      openFileTab({ folderId: activeFolder.id, folderName: activeFolder.name, node });
                      setPendingReveal({ key: makeTabKey(activeFolder.id, hit.relativePath), line: hit.line, column: hit.column });
                    }}
                    className="flex w-full flex-col gap-0.5 border-0 bg-transparent px-3 py-1 text-left cursor-pointer hover:bg-[var(--bg-hover)]"
                  >
                    <span className="font-mono-code tp-tabular truncate text-[10.5px]" style={{ color: "var(--ink-tertiary)" }}>
                      {hit.relativePath}:{hit.line}
                    </span>
                    <span className="font-mono-code truncate text-[11.5px]" style={{ color: "var(--ink-primary)" }}>
                      {hit.preview.trim()}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </aside>
      ) : null}

      {/* Center: tabs + editor + terminal */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className="flex h-9 shrink-0 items-center overflow-x-auto" style={{ background: "var(--bg-panel)", borderBottom: HAIRLINE }}>
          {!explorerOpen ? (
            <button type="button" title="展开文件树" onClick={() => setExplorerOpen(true)} className="flex h-full w-9 shrink-0 items-center justify-center border-0 bg-transparent cursor-pointer hover:bg-[var(--bg-hover)]" style={{ borderRight: HAIRLINE, color: "var(--ink-secondary)" }}>
              <PanelLeft size={14} />
            </button>
          ) : null}
          {tabs.length === 0 ? (
            <div className="px-3 text-[12px]" style={{ color: "var(--ink-muted)" }}>
              从左侧文件树点击文件打开
            </div>
          ) : (
            tabs.map((tab) => {
              const active = tab.key === activeTab?.key;
              const dirty = !tab.loading && tab.content !== tab.originalContent;
              return (
                <div
                  key={tab.key}
                  onClick={() => {
                    setActiveTabKey(tab.key);
                    notifyParent({ folderId: tab.folderId, folderName: tab.folderName, node: tab.node });
                  }}
                  className="group flex h-full max-w-[200px] shrink-0 items-center gap-1.5 px-3 cursor-pointer select-none"
                  style={{
                    background: active ? "var(--bg-canvas)" : "transparent",
                    borderRight: HAIRLINE,
                    boxShadow: active ? "inset 0 1.5px 0 var(--ink-primary)" : "none",
                    color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                    fontSize: 12,
                    fontWeight: active ? 550 : 450,
                  }}
                >
                  <FileTypeIcon name={tab.node.name} size={12.5} />
                  <span className="truncate">{tab.node.name}</span>
                  {dirty ? <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: "var(--accent)" }} title="有未保存修改" /> : null}
                  <button
                    type="button"
                    aria-label={`关闭 ${tab.node.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(tab.key);
                    }}
                    className={cn(
                      "ml-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border-0 bg-transparent p-0 cursor-pointer hover:bg-[var(--bg-hover)]",
                      active ? "opacity-70" : "opacity-0 group-hover:opacity-70",
                    )}
                    style={{ color: "inherit" }}
                  >
                    <X size={11} />
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* breadcrumb */}
        {activeTab ? (
          <div className="font-mono-code flex h-7 shrink-0 items-center gap-1 overflow-hidden px-3 text-[11px]" style={{ borderBottom: HAIRLINE }}>
            <span style={{ color: "var(--ink-muted)" }}>{activeTab.folderName}</span>
            {breadcrumb.map((part, idx) => (
              <span key={`${part}-${idx}`} className="flex min-w-0 items-center gap-1">
                <ChevronRight size={10.5} className="shrink-0 opacity-45" />
                <span className="truncate" style={{ color: idx === breadcrumb.length - 1 ? "var(--ink-primary)" : "var(--ink-tertiary)", fontWeight: idx === breadcrumb.length - 1 ? 600 : 400 }}>
                  {part}
                </span>
              </span>
            ))}
            <span className="ml-1">
              <GitBadge status={activeTab.node.gitStatus} />
            </span>
          </div>
        ) : null}

        {/* ⌘K inline instruction */}
        {aiPromptOpen && activeTab ? (
          <div className="shrink-0 px-3 py-2" style={{ background: "var(--bg-panel)", borderBottom: HAIRLINE }}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono-code tp-tabular inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium" style={{ background: "var(--bg-raised)", color: "var(--ink-primary)" }}>
                <Sparkles size={11} />
                {activeTab.node.name} · {cursor.selChars > 0 ? `${cursor.selChars} 字符` : `L${cursor.line}`}
              </span>
              <input
                ref={aiInputRef}
                data-testid="ide-ai-input"
                type="text"
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSubmitAiPrompt();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setAiPromptOpen(false);
                    editorRef.current?.focus();
                  }
                }}
                placeholder="告诉 AI 怎么改选中的代码：优化性能、修复类型错误、补充边界校验…"
                className="min-w-[200px] flex-1 rounded-[12px] px-2.5 py-1 text-[12.5px] outline-none"
                style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-primary)" }}
              />
              <button
                type="button"
                disabled={!aiPrompt.trim() || aiSending}
                onClick={() => void handleSubmitAiPrompt()}
                className="tp-press inline-flex h-7 items-center gap-1 rounded-full border-0 px-3 text-[12px] font-medium cursor-pointer disabled:opacity-45"
                style={{ background: "var(--accent)", color: "var(--accent-ink)" }}
              >
                <CornerDownLeft size={11.5} />
                {aiSending ? "发送中…" : "发送给 AI"}
              </button>
              <button type="button" onClick={() => setAiPromptOpen(false)} className="inline-flex h-6 w-6 items-center justify-center rounded border-0 bg-transparent cursor-pointer" style={{ color: "var(--ink-tertiary)" }} aria-label="关闭">
                <X size={13} />
              </button>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {QUICK_PROMPTS.map((quick) => (
                <button
                  key={quick}
                  type="button"
                  onClick={() => void handleSubmitAiPrompt(quick)}
                  className="tp-press rounded-full px-2 py-0.5 text-[11px] cursor-pointer"
                  style={{ background: "var(--bg-elevated)", border: HAIRLINE, color: "var(--ink-secondary)" }}
                >
                  {quick}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {/* Bot review banner */}
        {relatedReview && reviewMode ? (
          <div className="flex shrink-0 items-center justify-between gap-3 px-3 py-1.5 text-[12px]" style={{ background: "var(--bg-panel)", borderBottom: HAIRLINE }}>
            <div className="flex min-w-0 items-center gap-2">
              <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                {relatedReview.botName} 的改动待审
              </span>
              <span className="truncate" style={{ color: "var(--ink-secondary)" }}>
                {reviewMode === "inline" ? "逐块接受 / 驳回，全部决定后自动写回" : "文件已在别处修改，AI 改动已过期：只能保留当前文件并关闭审阅"}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button type="button" disabled={reviewBusy} onClick={() => void resolveWholeReview("accepted")} className="tp-press rounded-full border-0 px-2.5 py-0.5 text-[11.5px] font-medium cursor-pointer" style={{ background: "var(--accent)", color: "var(--accent-ink)" }}>
                全部接受
              </button>
              <button
                type="button"
                disabled={reviewBusy || reviewMode === "stale"}
                title={reviewMode === "stale" ? "文件在 AI 修改后又被编辑，整体回滚会覆盖这些修改" : "回滚 AI 的全部改动"}
                onClick={() => void resolveWholeReview("reverted")} className="tp-press rounded-full px-2.5 py-0.5 text-[11.5px] cursor-pointer disabled:cursor-not-allowed disabled:opacity-45" style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-secondary)" }}>
                全部回滚
              </button>
            </div>
          </div>
        ) : null}

        {inlineConfirm ? (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12px]" style={{ background: "var(--bg-panel)", borderBottom: HAIRLINE }}>
            <span style={{ color: "var(--ink-primary)" }}>{inlineConfirm.message}</span>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => void inlineConfirm.onConfirm()}
                className="tp-press rounded-full border-0 px-2.5 py-1 text-[11.5px] font-medium cursor-pointer"
                style={{ background: inlineConfirm.danger ? "var(--status-danger)" : "var(--accent)", color: inlineConfirm.danger ? "var(--bg-canvas)" : "var(--accent-ink)" }}
              >
                {inlineConfirm.confirmLabel}
              </button>
              <button type="button" onClick={() => setInlineConfirm(null)} className="rounded-full border-0 bg-transparent px-2 py-1 text-[11.5px] cursor-pointer" style={{ color: "var(--ink-secondary)" }}>
                取消
              </button>
            </div>
          </div>
        ) : null}

        {viewMode === "worktrees" ? (
          <WorktreeArenaPanel
            repoPath={activeFolder?.rootPath ?? ""}
            isDark={false}
            onClose={() => setViewMode("code")}
            onMerged={() => {
              void refreshTree();
              showNotice("ok", "已刷新工作区文件与 Diff");
            }}
          />
        ) : !activeTab ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center" style={{ color: "var(--ink-tertiary)" }}>
            <FileCode2 size={28} strokeWidth={1.4} className="opacity-45" />
            <div className="text-[13.5px] font-medium" style={{ color: "var(--ink-primary)" }}>
              选择或新建一个代码文件
            </div>
            <div className="text-[12px]">⌘P 检索文件 · ⇧⌘F 全局搜索 · ⌘` 终端 · ⌘K AI 改代码</div>
          </div>
        ) : activeTab.loading ? (
          <div className="flex flex-1 items-center justify-center text-[12px]" style={{ color: "var(--ink-muted)" }}>
            正在读取 {activeTab.node.name}…
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {showGitDiffViewer ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex h-7 shrink-0 items-center justify-between px-3 text-[11px]" style={{ borderBottom: HAIRLINE, color: "var(--ink-tertiary)" }}>
                  <span>Git HEAD 差异 · {activeTab.node.relativePath}</span>
                  <button
                    type="button"
                    className="tp-press inline-flex items-center gap-1 rounded-full border-0 bg-transparent px-2 py-0.5 text-[11px] cursor-pointer hover:bg-[var(--bg-hover)]"
                    style={{ color: "var(--ink-secondary)" }}
                    onClick={() =>
                      void sendCapsuleToAi(
                        buildCodeCapsule({
                          source: "local_file",
                          absolutePath: activeTab.node.absolutePath,
                          relativePath: activeTab.node.relativePath,
                          title: activeTab.node.name,
                          text: activeTab.gitDiff,
                          from: 0,
                          to: activeTab.gitDiff.length,
                        }),
                        "请审查这段 Git Diff，指出潜在问题并给出修改建议",
                        "diff",
                      )
                    }
                  >
                    <Sparkles size={11} />
                    发给 AI 审查
                  </button>
                </div>
                <ArenaDiffView diff={activeTab.gitDiff} />
              </div>
            ) : (
              <CodeMirrorEditor
                ref={editorRef}
                tabKey={activeTab.key}
                value={activeTab.content}
                fileName={activeTab.node.name}
                store={tabStore}
                publishHistory
                extensions={editorExtensions}
                diffOriginal={viewMode === "diff" && isDirty ? activeTab.originalContent : null}
                onChange={handleEditorChange}
                onSelectionChange={handleSelectionChange}
              />
            )}
            <div className="font-mono-code tp-tabular flex h-6 shrink-0 items-center justify-between px-3 text-[11px]" style={{ background: "var(--bg-panel)", borderTop: HAIRLINE, color: "var(--ink-tertiary)" }}>
              <div className="flex items-center gap-3">
                <span>
                  Ln {cursor.line}, Col {cursor.col}
                </span>
                {cursor.selChars > 0 ? <span>已选 {cursor.selChars} 字符{cursor.selLines > 1 ? ` (${cursor.selLines} 行)` : ""}</span> : null}
                {viewMode === "diff" && !isDirty && !activeTab.gitDiff.trim() ? <span>与磁盘及 Git HEAD 一致</span> : null}
              </div>
              <div className="flex items-center gap-3">
                <span>Spaces: 2</span>
                <span>UTF-8</span>
                <span style={{ color: "var(--ink-secondary)" }}>{languageLabel(language)}</span>
              </div>
            </div>
          </div>
        )}

        {terminalOpen ? (
          <TerminalPane
            cwd={activeFolder?.rootPath ?? ""}
            api={ptyApi}
            onClose={() => setTerminalOpen(false)}
            onSendToAi={(capsule) => void sendCapsuleToAi(capsule, "终端报错如下，请分析原因并给出修复方案", "text")}
          />
        ) : null}
      </div>
      </div>
    </div>
  );
}
