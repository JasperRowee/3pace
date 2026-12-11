import type { Bot, DocItem, Message } from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import {
  ArrowUp,
  Check,
  ChevronDown,
  Clapperboard,
  Code2,
  Copy,
  EyeOff,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  GripVertical,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  MessageSquare,
  Paperclip,
  Pin,
  Presentation,
  Search,
  Shapes,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { getDocFileExtension, readFileAsBase64 } from "./docs/docTemplates.ts";

/* -------------------------------------------------------------------------- */
/* Types & Constants                                                          */
/* -------------------------------------------------------------------------- */

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

const DEFAULT_CATEGORIES = ["开户资料", "尽职调查", "宣传图", "财务", "其他业务", "未分类"] as const;

type PopoverTab = "chat" | "files";

type ExtendedDoc = DocItem & {
  fileUrl?: string | null;
  fileName?: string | null;
  fileSizeBytes?: number | null;
  fileMime?: string | null;
  pdfUrl?: string | null;
  pdfFileName?: string | null;
  pdfSizeBytes?: number | null;
  category?: string | null;
  deletedAt?: number | null;
};

type MenuBarBridge = NonNullable<Window["threePace"]> & {
  startFileDrag?: (filePath: string) => void;
  openMainWindow?: () => Promise<void>;
  hideMenuBarPopover?: () => Promise<void>;
  pinToFinderSidebar?: (dirPath?: string) => Promise<{ ok: boolean; dirPath?: string }>;
  onMenuBarDroppedFiles?: (cb: (files: string[]) => void) => () => void;
};

function getThreePaceBridge(): MenuBarBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return window.threePace as MenuBarBridge | undefined;
}

function inferUploadMime(file: File): string {
  if (file.type && file.type.trim()) return file.type;
  const ext = getDocFileExtension(file.name);
  switch (ext) {
    case "pdf":
      return "application/pdf";
    case "zip":
      return "application/zip";
    case "docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case "xlsx":
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    case "pptx":
      return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    case "csv":
      return "text/csv";
    case "md":
      return "text/markdown";
    case "txt":
      return "text/plain";
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "gif":
      return "image/gif";
    case "svg":
      return "image/svg+xml";
    default:
      return "application/octet-stream";
  }
}

function stripFileExtension(fileName: string): string {
  const trimmed = fileName.trim();
  const dot = trimmed.lastIndexOf(".");
  if (dot <= 0) return trimmed || "未命名文件";
  return trimmed.slice(0, dot) || trimmed;
}

function getFileBasename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  return parts[parts.length - 1] || filePath;
}

function isImageDoc(doc: ExtendedDoc): boolean {
  const mime = (doc.fileMime || "").toLowerCase();
  const name = (doc.fileName || doc.title || "").toLowerCase();
  return mime.startsWith("image/") || /\.(png|jpe?g|webp|gif|svg|heic)$/i.test(name);
}

function getDocIcon(doc: ExtendedDoc) {
  if (doc.kind === "pdf" || doc.kind === "pdf_template") {
    return { Icon: FileText, color: "#DC2626" };
  }
  if (isImageDoc(doc)) {
    return { Icon: ImageIcon, color: "#7C3AED" };
  }
  if (doc.kind === "sheet") {
    return { Icon: FileSpreadsheet, color: "#059669" };
  }
  if (doc.kind === "slide" || doc.kind === "design") {
    return { Icon: Presentation, color: "#D97706" };
  }
  if (doc.kind === "board") {
    return { Icon: Shapes, color: "#059669" };
  }
  if (doc.kind === "code") {
    return { Icon: Code2, color: "var(--ink-primary)" };
  }
  if (doc.kind === "media") {
    return { Icon: Clapperboard, color: "#BE185D" };
  }
  return { Icon: FileText, color: "var(--ink-secondary)" };
}

function formatMessageTime(ts?: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/* -------------------------------------------------------------------------- */
/* Main Component                                                             */
/* -------------------------------------------------------------------------- */

export function MenuBarPopoverView() {
  const { snapshot, sendMessage, refreshSnapshot, serverConnected } = useAppState();

  const [activeTab, setActiveTab] = useState<PopoverTab>("chat");
  const [toast, setToast] = useState<{ kind: "info" | "err"; text: string } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((kind: "info" | "err", text: string) => {
    setToast({ kind, text });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  /* ------------------------------------------------------------------------ */
  /* Tab 1: Quick Chat State                                                  */
  /* ------------------------------------------------------------------------ */

  const ownedBots = useMemo<Bot[]>(
    () => snapshot.bots.filter((b) => !b.isRemoteFriendBot),
    [snapshot.bots],
  );

  const defaultBotId = useMemo(() => {
    if (snapshot.me.assistantBotId && ownedBots.some((b) => b.id === snapshot.me.assistantBotId)) {
      return snapshot.me.assistantBotId;
    }
    return ownedBots[0]?.id ?? "";
  }, [snapshot.me.assistantBotId, ownedBots]);

  const [selectedBotId, setSelectedBotId] = useState<string>("");
  const [botPickerOpen, setBotPickerOpen] = useState(false);
  const botPickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!selectedBotId && defaultBotId) {
      setSelectedBotId(defaultBotId);
    } else if (selectedBotId && ownedBots.length > 0 && !ownedBots.some((b) => b.id === selectedBotId)) {
      setSelectedBotId(defaultBotId);
    }
  }, [selectedBotId, defaultBotId, ownedBots]);

  useEffect(() => {
    if (!botPickerOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (botPickerRef.current && !botPickerRef.current.contains(e.target as Node)) {
        setBotPickerOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [botPickerOpen]);

  const selectedBot = useMemo(
    () => ownedBots.find((b) => b.id === selectedBotId) ?? ownedBots[0] ?? null,
    [ownedBots, selectedBotId],
  );

  // Ephemeral read-only session state
  const [ephemeralThreadId, setEphemeralThreadId] = useState<string | null>(null);
  const [ephemeralBusy, setEphemeralBusy] = useState(false);

  const normalBotThread = useMemo(() => {
    if (!selectedBot) return null;
    return (
      snapshot.threads.find(
        (t) => t.kind === "bot_dm" && t.targetId === selectedBot.id && !t.ephemeral,
      ) ??
      snapshot.threads.find((t) => t.targetId === selectedBot.id && !t.ephemeral) ??
      null
    );
  }, [snapshot.threads, selectedBot]);

  const activeThreadId = ephemeralThreadId ?? normalBotThread?.id ?? "";
  const activeMessages = useMemo<Message[]>(() => {
    if (!activeThreadId) return [];
    const list = snapshot.messagesByThread[activeThreadId] ?? [];
    return list.length > 60 ? list.slice(-60) : list;
  }, [snapshot.messagesByThread, activeThreadId]);

  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  // Auto-scroll to bottom on new messages / thread switch
  useEffect(() => {
    if (activeTab !== "chat") return;
    const el = messagesScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [activeTab, activeThreadId, activeMessages]);

  const handleToggleEphemeral = async () => {
    if (ephemeralBusy) return;
    if (ephemeralThreadId) {
      // Switch back to normal thread without destroying, or destroy? Toggle off destroys cleanly
      await handleDestroyEphemeral();
      return;
    }
    setEphemeralBusy(true);
    try {
      const res = await desktopApi.createEphemeralThread(selectedBot?.id || undefined);
      if (res.ok && res.threadId) {
        setEphemeralThreadId(res.threadId);
        await refreshSnapshot();
        showToast("info", "已开启临时只读会话");
      } else {
        showToast("err", res.error || "创建临时只读会话失败");
      }
    } finally {
      setEphemeralBusy(false);
    }
  };

  const handleDestroyEphemeral = async () => {
    if (!ephemeralThreadId || ephemeralBusy) return;
    const targetId = ephemeralThreadId;
    setEphemeralBusy(true);
    try {
      const res = await desktopApi.deleteEphemeralThread(targetId);
      setEphemeralThreadId(null);
      await refreshSnapshot();
      if (res.ok) {
        showToast("info", "已销毁临时只读会话");
      } else {
        showToast("err", res.error || "销毁临时会话失败");
      }
    } finally {
      setEphemeralBusy(false);
    }
  };

  const handleSelectBot = (botId: string) => {
    setSelectedBotId(botId);
    setBotPickerOpen(false);
    if (ephemeralThreadId) {
      // If user switches bot while in ephemeral mode, exit ephemeral view cleanly
      void handleDestroyEphemeral();
    }
  };

  const handleSend = async () => {
    const trimmed = draft.trim();
    if (!trimmed || sending) return;
    if (!activeThreadId) {
      showToast("err", "当前没有可用对话线程");
      return;
    }
    setSending(true);
    setDraft("");
    if (composerRef.current) {
      composerRef.current.style.height = "auto";
    }
    try {
      await sendMessage(activeThreadId, trimmed, {
        ...(selectedBot ? { targetBotId: selectedBot.id } : {}),
      });
    } catch {
      setDraft(trimmed);
      showToast("err", "发送失败，请检查本机服务连接");
    } finally {
      setSending(false);
    }
  };

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSend();
    }
  };

  /* ------------------------------------------------------------------------ */
  /* Tab 2: Two-Way File Category Drop Shelf State                            */
  /* ------------------------------------------------------------------------ */

  const [queuedTrayPaths, setQueuedTrayPaths] = useState<string[]>([]);
  const [panelDragActive, setPanelDragActive] = useState(false);
  const [hoveredCategory, setHoveredCategory] = useState<string | null>(null);
  const [importingCategory, setImportingCategory] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<string>("全部");
  const [fileSearch, setFileSearch] = useState("");
  const [copiedDocId, setCopiedDocId] = useState<string | null>(null);
  const [syncingMirror, setSyncingMirror] = useState(false);

  const panelDragDepthRef = useRef(0);
  const materializedPathCacheRef = useRef<Map<string, string>>(new Map());
  const inFlightMaterializeRef = useRef<Set<string>>(new Set());

  // Listen to native macOS Menu Bar Tray dropped files
  useEffect(() => {
    const bridge = getThreePaceBridge();
    if (typeof bridge?.onMenuBarDroppedFiles !== "function") return;
    const unsub = bridge.onMenuBarDroppedFiles((files) => {
      const cleaned = Array.isArray(files)
        ? files.map((f) => String(f || "").trim()).filter(Boolean)
        : [];
      if (cleaned.length === 0) return;
      setActiveTab("files");
      setQueuedTrayPaths((prev) => {
        const merged = new Set([...prev, ...cleaned]);
        return Array.from(merged);
      });
      showToast("info", `已接收 ${cleaned.length} 份文件，点击分类立即归档`);
    });
    return () => {
      try {
        unsub?.();
      } catch {
        // ignore
      }
    };
  }, [showToast]);

  const allDocs = useMemo<ExtendedDoc[]>(() => {
    return (snapshot.docs as ExtendedDoc[])
      .filter((d) => d.kind !== "folder" && !d.deletedAt)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }, [snapshot.docs]);

  const categories = useMemo<string[]>(() => {
    const set = new Set<string>();
    for (const c of DEFAULT_CATEGORIES) {
      if (c !== "未分类") set.add(c);
    }
    for (const d of allDocs) {
      const cat = typeof d.category === "string" ? d.category.trim() : "";
      if (cat && cat !== "未分类") set.add(cat);
    }
    return [...Array.from(set), "未分类"];
  }, [allDocs]);

  const categoryCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const d of allDocs) {
      const cat = typeof d.category === "string" && d.category.trim() ? d.category.trim() : "未分类";
      map.set(cat, (map.get(cat) ?? 0) + 1);
    }
    return map;
  }, [allDocs]);

  const filteredDocs = useMemo(() => {
    const q = fileSearch.trim().toLowerCase();
    return allDocs.filter((d) => {
      if (categoryFilter !== "全部") {
        const cat = typeof d.category === "string" && d.category.trim() ? d.category.trim() : "未分类";
        if (cat !== categoryFilter) return false;
      }
      if (q) {
        const hay = `${d.title || ""} ${d.fileName || ""} ${d.category || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allDocs, categoryFilter, fileSearch]);

  const triggerSyncMirror = useCallback(async () => {
    try {
      const res = await fetch(`${API_ORIGIN}/api/files/sync-mirror`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        mirrorDir?: string;
        syncedCount?: number;
        error?: string;
      } | null;
      return data;
    } catch {
      return null;
    }
  }, []);

  const importLocalPathsToCategory = useCallback(
    async (filePaths: string[], targetCategory: string) => {
      if (filePaths.length === 0 || importingCategory) return;
      setImportingCategory(targetCategory);
      const normalizedCategory = targetCategory === "未分类" ? undefined : targetCategory;
      let successCount = 0;
      let lastError = "";
      try {
        for (const filePath of filePaths) {
          const res = await fetch(`${API_ORIGIN}/api/docs/upload-local`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              filePath,
              ...(normalizedCategory ? { category: normalizedCategory } : {}),
            }),
          });
          const data = (await res.json().catch(() => null)) as {
            ok?: boolean;
            error?: string;
            message?: string;
          } | null;
          if (res.ok && data?.ok !== false) {
            successCount += 1;
          } else {
            lastError = data?.error || data?.message || `导入失败 (HTTP ${res.status})`;
          }
        }
        if (successCount > 0) {
          await triggerSyncMirror();
          await refreshSnapshot();
          setQueuedTrayPaths([]);
          showToast("info", `已归档 ${successCount} 份文件到「${targetCategory}」`);
        } else {
          showToast("err", lastError || "归档失败，请检查文件权限");
        }
      } catch {
        showToast("err", "归档失败，请检查本机服务连接");
      } finally {
        setImportingCategory(null);
      }
    },
    [importingCategory, refreshSnapshot, showToast, triggerSyncMirror],
  );

  const uploadDroppedFilesToCategory = useCallback(
    async (files: File[], targetCategory: string) => {
      if (files.length === 0 || importingCategory) return;
      setImportingCategory(targetCategory);
      const normalizedCategory = targetCategory === "未分类" ? null : targetCategory;
      let successCount = 0;
      try {
        for (const file of files) {
          const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
          const dataBase64 = await readFileAsBase64(file);
          if (isPdf) {
            const created = await desktopApi.createDoc({
              title: file.name.replace(/\.pdf$/i, "") || "未命名 PDF",
              kind: "pdf",
              category: normalizedCategory,
              dataBase64,
              fileName: file.name,
            });
            if (created) successCount += 1;
          } else {
            const mimeType = inferUploadMime(file);
            const att = await desktopApi.uploadAttachment({
              name: file.name,
              mimeType,
              sizeBytes: file.size,
              dataBase64,
            });
            if (att?.url) {
              const created = await desktopApi.createDoc({
                title: stripFileExtension(file.name),
                kind: "file",
                category: normalizedCategory,
                fileUrl: att.url,
                fileAttachmentId: att.id,
                fileName: file.name,
                fileSizeBytes: att.sizeBytes ?? file.size,
                fileMime: att.mimeType || mimeType,
              });
              if (created) successCount += 1;
            }
          }
        }
        if (successCount > 0) {
          await triggerSyncMirror();
          await refreshSnapshot();
          showToast("info", `已归档 ${successCount} 份文件到「${targetCategory}」`);
        } else {
          showToast("err", "上传归档失败，请检查本机服务连接");
        }
      } catch {
        showToast("err", "上传归档失败，请稍后重试");
      } finally {
        setImportingCategory(null);
      }
    },
    [importingCategory, refreshSnapshot, showToast, triggerSyncMirror],
  );

  // Panel-level HTML5 drag handlers (auto-switch to 文件快传 when dragging external files)
  const handleRootDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    panelDragDepthRef.current += 1;
    setPanelDragActive(true);
    if (activeTab !== "files") {
      setActiveTab("files");
    }
  };

  const handleRootDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleRootDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    panelDragDepthRef.current = Math.max(0, panelDragDepthRef.current - 1);
    if (panelDragDepthRef.current === 0) {
      setPanelDragActive(false);
      setHoveredCategory(null);
    }
  };

  const handleRootDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    panelDragDepthRef.current = 0;
    setPanelDragActive(false);
    setHoveredCategory(null);
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length > 0) {
      void uploadDroppedFilesToCategory(files, "未分类");
    }
  };

  const handleCategoryDrop = (e: DragEvent<HTMLButtonElement>, cat: string) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    panelDragDepthRef.current = 0;
    setPanelDragActive(false);
    setHoveredCategory(null);
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length > 0) {
      void uploadDroppedFilesToCategory(files, cat);
    }
  };

  // Pre-warm materialized local path for synchronous native drag-out
  const prewarmDocPath = useCallback(async (docId: string): Promise<string | null> => {
    const cached = materializedPathCacheRef.current.get(docId);
    if (cached) return cached;
    if (inFlightMaterializeRef.current.has(docId)) return null;
    inFlightMaterializeRef.current.add(docId);
    try {
      const res = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(docId)}/materialize-path`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        filePath?: string;
      } | null;
      if (res.ok && data?.ok && data.filePath) {
        materializedPathCacheRef.current.set(docId, data.filePath);
        return data.filePath;
      }
      return null;
    } catch {
      return null;
    } finally {
      inFlightMaterializeRef.current.delete(docId);
    }
  }, []);

  const handleCopyDoc = async (doc: ExtendedDoc) => {
    try {
      const filePath =
        materializedPathCacheRef.current.get(doc.id) ?? (await prewarmDocPath(doc.id));
      if (!filePath) {
        showToast("err", "无法准备本地文件路径");
        return;
      }
      const bridge = getThreePaceBridge();
      let copied = false;
      if (typeof bridge?.copyFileToClipboard === "function") {
        copied = await bridge.copyFileToClipboard(filePath);
      } else if (typeof bridge?.copyFilesToClipboard === "function") {
        const multi = await bridge.copyFilesToClipboard([filePath]);
        copied = Boolean(multi?.ok);
      }
      if (copied) {
        setCopiedDocId(doc.id);
        window.setTimeout(() => {
          setCopiedDocId((prev) => (prev === doc.id ? null : prev));
        }, 1600);
        showToast("info", "已复制文件，可直接粘贴到 Telegram / 微信 / 访达");
      } else {
        showToast("err", "复制文件到剪贴板失败（仅桌面端支持）");
      }
    } catch {
      showToast("err", "复制文件失败，请稍后重试");
    }
  };

  const handleOpenMirrorDir = async () => {
    if (syncingMirror) return;
    setSyncingMirror(true);
    try {
      const data = await triggerSyncMirror();
      if (!data?.ok || !data.mirrorDir) {
        showToast("err", data?.error || "同步 ~/3pace Files 目录失败");
        return;
      }
      const bridge = getThreePaceBridge();
      if (typeof bridge?.revealInFinder === "function") {
        await bridge.revealInFinder(data.mirrorDir);
        showToast("info", `已同步 ${data.syncedCount ?? 0} 份文件并在访达打开`);
      } else {
        showToast("info", `已同步 ${data.syncedCount ?? 0} 份文件到 ${data.mirrorDir}`);
      }
    } finally {
      setSyncingMirror(false);
    }
  };

  const handlePinFinderSidebar = async () => {
    const bridge = getThreePaceBridge();
    if (typeof bridge?.pinToFinderSidebar !== "function") return;
    const data = await triggerSyncMirror();
    const res = await bridge.pinToFinderSidebar(data?.mirrorDir);
    if (res?.ok) {
      showToast("info", "已将 ~/3pace Files 固定到访达边栏");
    } else {
      showToast("err", "固定到访达边栏失败");
    }
  };

  /* ------------------------------------------------------------------------ */
  /* Render                                                                   */
  /* ------------------------------------------------------------------------ */

  const bridge = getThreePaceBridge();
  const hasPinSidebar = typeof bridge?.pinToFinderSidebar === "function";

  return (
    <div
      onDragEnter={handleRootDragEnter}
      onDragOver={handleRootDragOver}
      onDragLeave={handleRootDragLeave}
      onDrop={handleRootDrop}
      className="relative flex h-full w-full flex-col overflow-hidden select-none"
      style={{
        background: "var(--bg-canvas)",
        color: "var(--ink-primary)",
      }}
    >
      {/* 1. Clean Top Header */}
      <header
        className="flex h-[46px] shrink-0 items-center justify-between gap-2 px-3"
        style={{
          background: "var(--bg-elevated)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        {/* Segmented Pill Switcher */}
        <div
          className="inline-flex items-center rounded-full p-[3px]"
          style={{
            background: "var(--bg-surface)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <button
            type="button"
            onClick={() => setActiveTab("chat")}
            className="inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-full border-0 px-3 text-[12px] font-medium transition-all"
            style={{
              background: activeTab === "chat" ? "var(--ink-primary)" : "transparent",
              color: activeTab === "chat" ? "var(--bg-canvas)" : "var(--ink-secondary)",
            }}
          >
            <MessageSquare size={12} strokeWidth={2} />
            <span>快捷对话</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("files")}
            className="relative inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-full border-0 px-3 text-[12px] font-medium transition-all"
            style={{
              background: activeTab === "files" ? "var(--ink-primary)" : "transparent",
              color: activeTab === "files" ? "var(--bg-canvas)" : "var(--ink-secondary)",
            }}
          >
            <Upload size={12} strokeWidth={2} />
            <span>文件快传</span>
            {queuedTrayPaths.length > 0 && (
              <span
                className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold"
                style={{
                  background: activeTab === "files" ? "var(--bg-canvas)" : "var(--ink-primary)",
                  color: activeTab === "files" ? "var(--ink-primary)" : "var(--bg-canvas)",
                }}
              >
                {queuedTrayPaths.length}
              </span>
            )}
          </button>
        </div>

        {/* Open Main Window */}
        <button
          type="button"
          onClick={() => void bridge?.openMainWindow?.()}
          title="打开 3pace 主窗口"
          className="inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
          style={{
            background: "transparent",
            border: "0.5px solid var(--edge-hairline)",
            color: "var(--ink-secondary)",
          }}
        >
          <Maximize2 size={11.5} strokeWidth={2} />
          <span>打开主窗口</span>
        </button>
      </header>

      {/* 2. Tab 1 — 快捷对话 (Quick Chat) */}
      {activeTab === "chat" ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Sub-bar: Bot Selector + Ephemeral Read-Only Toggle */}
          <div
            className="flex h-[40px] shrink-0 items-center justify-between gap-2 px-3"
            style={{
              background: "var(--bg-canvas)",
              borderBottom: "0.5px solid var(--edge-hairline)",
            }}
          >
            {/* Bot Picker */}
            <div ref={botPickerRef} className="relative min-w-0">
              <button
                type="button"
                onClick={() => setBotPickerOpen((v) => !v)}
                className="inline-flex h-[28px] max-w-[185px] cursor-pointer items-center gap-1.5 rounded-full border-0 px-2 text-[12px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  background: "var(--bg-surface)",
                  color: "var(--ink-primary)",
                }}
              >
                {selectedBot ? (
                  <BotAvatar bot={selectedBot} size={18} />
                ) : (
                  <span className="h-[18px] w-[18px] rounded-full bg-[var(--edge-strong)]" />
                )}
                <span className="truncate">{selectedBot?.name || "个人助理"}</span>
                <ChevronDown size={12} className="shrink-0 opacity-60" />
              </button>

              {botPickerOpen && ownedBots.length > 0 && (
                <div
                  className="absolute top-[34px] left-0 z-40 w-[210px] overflow-hidden rounded-xl py-1"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-strong)",
                    boxShadow: "0 10px 28px rgba(0,0,0,0.16)",
                  }}
                >
                  <div className="max-h-[210px] overflow-y-auto">
                    {ownedBots.map((bot) => {
                      const isSel = bot.id === selectedBot?.id;
                      const isAssistant = bot.id === snapshot.me.assistantBotId;
                      return (
                        <button
                          key={bot.id}
                          type="button"
                          onClick={() => handleSelectBot(bot.id)}
                          className="flex w-full cursor-pointer items-center gap-2 border-0 px-2.5 py-1.5 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                          style={{
                            background: isSel ? "var(--bg-surface)" : "transparent",
                            color: "var(--ink-primary)",
                          }}
                        >
                          <BotAvatar bot={bot} size={18} />
                          <span className="min-w-0 flex-1 truncate font-medium">{bot.name}</span>
                          {isAssistant && (
                            <span
                              className="shrink-0 rounded px-1 py-0.5 text-[9.5px]"
                              style={{
                                background: "var(--bg-canvas)",
                                color: "var(--ink-secondary)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            >
                              助理
                            </span>
                          )}
                          {isSel && <Check size={12} className="shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Ephemeral Read-Only Toggle + Destroy */}
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={ephemeralBusy}
                onClick={() => void handleToggleEphemeral()}
                title="开启临时只读会话（不写入长期记忆，阅后即焚）"
                className="inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium transition-colors disabled:opacity-55"
                style={{
                  background: ephemeralThreadId ? "rgba(217, 119, 6, 0.14)" : "var(--bg-surface)",
                  color: ephemeralThreadId ? "#D97706" : "var(--ink-secondary)",
                  border: ephemeralThreadId
                    ? "0.5px solid rgba(217, 119, 6, 0.35)"
                    : "0.5px solid var(--edge-hairline)",
                }}
              >
                {ephemeralBusy ? (
                  <Loader2 size={11.5} className="animate-spin" />
                ) : (
                  <EyeOff size={11.5} />
                )}
                <span>临时只读</span>
              </button>

              {ephemeralThreadId && (
                <button
                  type="button"
                  disabled={ephemeralBusy}
                  onClick={() => void handleDestroyEphemeral()}
                  title="销毁当前临时只读会话"
                  className="inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-full border-0 px-2 text-[11.5px] font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
                  style={{
                    background: "rgba(220, 38, 38, 0.12)",
                    color: "#DC2626",
                  }}
                >
                  <Trash2 size={11} />
                  <span>销毁</span>
                </button>
              )}
            </div>
          </div>

          {/* Scrollable Message Stream */}
          <div
            ref={messagesScrollRef}
            className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3 py-3 select-text"
          >
            {!serverConnected ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-1.5 text-center text-[12px] text-[var(--ink-secondary)]">
                <span>正在连接本机 3pace 服务…</span>
              </div>
            ) : activeMessages.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
                {ephemeralThreadId ? (
                  <>
                    <div
                      className="flex h-9 w-9 items-center justify-center rounded-full"
                      style={{ background: "rgba(217, 119, 6, 0.12)", color: "#D97706" }}
                    >
                      <EyeOff size={16} />
                    </div>
                    <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">
                      临时只读会话已就绪
                    </div>
                    <div className="text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                      本会话不会写入长期记忆或污染主线上下文，点击右上角「销毁」即可彻底清除。
                    </div>
                  </>
                ) : (
                  <>
                    {selectedBot && <BotAvatar bot={selectedBot} size={34} />}
                    <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">
                      向 {selectedBot?.name || "个人助理"} 快速提问
                    </div>
                    <div className="text-[11.5px] text-[var(--ink-secondary)]">
                      支持随时切换助理或开启「临时只读」模式
                    </div>
                  </>
                )}
              </div>
            ) : (
              activeMessages.map((msg) => {
                const isMe =
                  msg.role === "user" && (!msg.senderUserId || msg.senderUserId === snapshot.me.id);
                const isStreaming = Boolean((msg as Message & { streaming?: boolean }).streaming);
                const bodyText = (msg.text || "").trim();
                const attachments = msg.attachments ?? [];
                if (!bodyText && attachments.length === 0 && !isStreaming) return null;

                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isMe ? "items-end" : "items-start"}`}
                  >
                    <div
                      className="max-w-[84%] rounded-2xl px-3 py-2 text-[12.5px] leading-[1.52] whitespace-pre-wrap break-words"
                      style={
                        isMe
                          ? {
                              background: "var(--ink-primary)",
                              color: "var(--bg-canvas)",
                              borderBottomRightRadius: 6,
                            }
                          : {
                              background: "var(--bg-elevated)",
                              color: "var(--ink-primary)",
                              border: "0.5px solid var(--edge-hairline)",
                              borderBottomLeftRadius: 6,
                            }
                      }
                    >
                      {bodyText || (isStreaming ? "思考中…" : "")}
                      {isStreaming && bodyText && (
                        <span className="ml-1 inline-block h-2.5 w-1.5 animate-pulse rounded-sm bg-current align-middle opacity-65" />
                      )}
                      {attachments.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {attachments.map((att, idx) => (
                            <span
                              key={att.id || idx}
                              className="inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px]"
                              style={{
                                background: isMe ? "rgba(255,255,255,0.16)" : "var(--bg-surface)",
                              }}
                            >
                              <Paperclip size={10} className="shrink-0" />
                              <span className="truncate">{att.name}</span>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <span className="mt-0.5 px-1 text-[10px] text-[var(--ink-secondary)] opacity-65">
                      {formatMessageTime(msg.createdAt)}
                    </span>
                  </div>
                );
              })
            )}
          </div>

          {/* Compact Composer */}
          <div
            className="shrink-0 p-2.5"
            style={{
              background: "var(--bg-elevated)",
              borderTop: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div
              className="flex items-end gap-2 rounded-2xl px-3 py-2"
              style={{
                background: "var(--bg-surface)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <textarea
                ref={composerRef}
                rows={1}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  e.target.style.height = "auto";
                  e.target.style.height = `${Math.min(e.target.scrollHeight, 88)}px`;
                }}
                onKeyDown={handleComposerKeyDown}
                placeholder={
                  ephemeralThreadId
                    ? "输入临时只读问题（Enter 发送）…"
                    : `发消息给 ${selectedBot?.name || "个人助理"}（Enter 发送）…`
                }
                className="max-h-[88px] min-h-[20px] flex-1 resize-none border-0 bg-transparent p-0 text-[12.5px] leading-[1.45] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-secondary)]/65"
              />
              <button
                type="button"
                disabled={!draft.trim() || sending || !activeThreadId}
                onClick={() => void handleSend()}
                aria-label="发送"
                className="flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-full border-0 transition-opacity disabled:cursor-not-allowed disabled:opacity-35"
                style={{
                  background: "var(--ink-primary)",
                  color: "var(--bg-canvas)",
                }}
              >
                {sending ? <Loader2 size={13} className="animate-spin" /> : <ArrowUp size={14} strokeWidth={2.2} />}
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* 3. Tab 2 — 文件快传 (Two-Way File Category Drop Shelf) */
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Top Half: Drop-In Archive Zone */}
          <div
            className="shrink-0 px-3 pt-2.5 pb-2.5"
            style={{
              background: panelDragActive
                ? "color-mix(in srgb, var(--ink-primary) 4%, var(--bg-canvas))"
                : "var(--bg-canvas)",
              borderBottom: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="mb-1.5 flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <span className="text-[11.5px] font-semibold text-[var(--ink-primary)]">
                  拖入归档
                </span>
                <span className="text-[10.5px] text-[var(--ink-secondary)]">
                  {queuedTrayPaths.length > 0
                    ? "点击下方分类立即归档"
                    : "拖文件到分类格子自动归类"}
                </span>
              </div>
              {queuedTrayPaths.length > 0 && (
                <button
                  type="button"
                  onClick={() => setQueuedTrayPaths([])}
                  className="inline-flex cursor-pointer items-center gap-0.5 border-0 bg-transparent p-0 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                >
                  <X size={11} />
                  <span>清空待归档</span>
                </button>
              )}
            </div>

            {/* Queued Tray-Drop Files Banner */}
            {queuedTrayPaths.length > 0 && (
              <div
                className="mb-2 flex flex-wrap items-center gap-1 rounded-lg px-2 py-1.5"
                style={{
                  background: "rgba(37, 99, 235, 0.08)",
                  border: "0.5px solid rgba(37, 99, 235, 0.28)",
                }}
              >
                <span className="text-[11px] font-medium text-[#2563EB]">
                  待归档 ({queuedTrayPaths.length}):
                </span>
                {queuedTrayPaths.slice(0, 3).map((fp) => (
                  <span
                    key={fp}
                    className="max-w-[110px] truncate rounded px-1.5 py-0.5 text-[10.5px]"
                    style={{
                      background: "var(--bg-elevated)",
                      color: "var(--ink-primary)",
                    }}
                  >
                    {getFileBasename(fp)}
                  </span>
                ))}
                {queuedTrayPaths.length > 3 && (
                  <span className="text-[10.5px] text-[#2563EB]">
                    +{queuedTrayPaths.length - 3}
                  </span>
                )}
              </div>
            )}

            {/* Category Drop Grid */}
            <div className="grid grid-cols-3 gap-1.5">
              {categories.slice(0, 9).map((cat) => {
                const isHovered = hoveredCategory === cat;
                const isImporting = importingCategory === cat;
                const count = categoryCounts.get(cat) ?? 0;
                const readyForClick = queuedTrayPaths.length > 0;

                return (
                  <button
                    key={cat}
                    type="button"
                    disabled={Boolean(importingCategory)}
                    onClick={() => {
                      if (queuedTrayPaths.length > 0) {
                        void importLocalPathsToCategory(queuedTrayPaths, cat);
                      } else {
                        setCategoryFilter((prev) => (prev === cat ? "全部" : cat));
                      }
                    }}
                    onDragEnter={(e) => {
                      if (!e.dataTransfer.types.includes("Files")) return;
                      e.preventDefault();
                      setHoveredCategory(cat);
                    }}
                    onDragOver={(e) => {
                      if (!e.dataTransfer.types.includes("Files")) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "copy";
                      if (hoveredCategory !== cat) setHoveredCategory(cat);
                    }}
                    onDragLeave={() => {
                      if (hoveredCategory === cat) setHoveredCategory(null);
                    }}
                    onDrop={(e) => handleCategoryDrop(e, cat)}
                    className="flex h-[42px] cursor-pointer flex-col items-start justify-center rounded-xl px-2.5 text-left transition-all disabled:opacity-60"
                    style={{
                      background: isHovered
                        ? "var(--ink-primary)"
                        : readyForClick
                          ? "rgba(37, 99, 235, 0.06)"
                          : "var(--bg-elevated)",
                      color: isHovered ? "var(--bg-canvas)" : "var(--ink-primary)",
                      border: isHovered
                        ? "1px solid var(--ink-primary)"
                        : panelDragActive || readyForClick
                          ? "1px dashed var(--edge-strong)"
                          : "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="flex w-full items-center justify-between gap-1">
                      <span className="truncate text-[11.5px] font-medium">{cat}</span>
                      {isImporting ? (
                        <Loader2 size={11} className="shrink-0 animate-spin" />
                      ) : (
                        <span
                          className="shrink-0 text-[10px]"
                          style={{
                            color: isHovered ? "var(--bg-canvas)" : "var(--ink-secondary)",
                            opacity: isHovered ? 0.85 : 0.75,
                          }}
                        >
                          {count}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Bottom Half: Drag-Out Send List */}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {/* Filter Pills + Compact Search */}
            <div className="shrink-0 space-y-2 px-3 pt-2.5 pb-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-semibold text-[var(--ink-primary)]">
                  拖出发送
                </span>
                <div
                  className="flex h-[26px] w-[180px] items-center gap-1.5 rounded-full px-2.5"
                  style={{
                    background: "var(--bg-surface)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <Search size={11.5} className="shrink-0 text-[var(--ink-secondary)]" />
                  <input
                    value={fileSearch}
                    onChange={(e) => setFileSearch(e.target.value)}
                    placeholder="搜索文件…"
                    className="min-w-0 flex-1 border-0 bg-transparent text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-secondary)]/65"
                  />
                  {fileSearch && (
                    <button
                      type="button"
                      onClick={() => setFileSearch("")}
                      className="cursor-pointer border-0 bg-transparent p-0 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                {["全部", ...categories].map((cat) => {
                  const active = categoryFilter === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategoryFilter(cat)}
                      className="shrink-0 cursor-pointer rounded-full border-0 px-2.5 py-1 text-[11px] font-medium transition-colors"
                      style={{
                        background: active ? "var(--ink-primary)" : "var(--bg-surface)",
                        color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                      }}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* File Rows (Draggable Out to Telegram / WeChat / Finder / Chrome) */}
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
              {filteredDocs.length === 0 ? (
                <div className="flex h-full min-h-[100px] flex-col items-center justify-center gap-1 text-center text-[11.5px] text-[var(--ink-secondary)]">
                  <span>暂无匹配文件</span>
                  <span className="text-[10.5px] opacity-75">
                    拖入任意文件到上方分类即可快速归档
                  </span>
                </div>
              ) : (
                <div className="flex flex-col gap-0.5">
                  {filteredDocs.slice(0, 80).map((doc) => {
                    const { Icon, color } = getDocIcon(doc);
                    const catLabel =
                      typeof doc.category === "string" && doc.category.trim()
                        ? doc.category.trim()
                        : "未分类";
                    const isCopied = copiedDocId === doc.id;

                    return (
                      <div
                        key={doc.id}
                        draggable
                        onPointerEnter={() => void prewarmDocPath(doc.id)}
                        onMouseDown={() => void prewarmDocPath(doc.id)}
                        onDragStart={(e) => {
                          const cachedPath = materializedPathCacheRef.current.get(doc.id);
                          if (cachedPath && typeof bridge?.startFileDrag === "function") {
                            e.preventDefault();
                            bridge.startFileDrag(cachedPath);
                          } else {
                            void prewarmDocPath(doc.id);
                          }
                        }}
                        title="按住拖出到 Telegram / 微信 / 访达 / 浏览器，或点击右侧复制"
                        className="group flex h-[36px] cursor-grab items-center gap-2 rounded-lg px-2 transition-colors hover:bg-[var(--bg-hover)] active:cursor-grabbing"
                      >
                        <GripVertical
                          size={12}
                          className="shrink-0 text-[var(--ink-secondary)] opacity-35 group-hover:opacity-80"
                        />
                        <Icon size={14} style={{ color }} className="shrink-0" />
                        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--ink-primary)]">
                          {doc.title || doc.fileName || "未命名文件"}
                        </span>
                        <span
                          className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px]"
                          style={{
                            background: "var(--bg-surface)",
                            color: "var(--ink-secondary)",
                          }}
                        >
                          {catLabel}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleCopyDoc(doc);
                          }}
                          title="复制文件到剪贴板（直接粘贴到 Telegram / 微信）"
                          className="flex h-[24px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)]"
                        >
                          {isCopied ? (
                            <Check size={12.5} style={{ color: "#059669" }} />
                          ) : (
                            <Copy size={12.5} />
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Footer: Open ~/3pace Files (+ optional Pin to Finder Sidebar) */}
            <div
              className="flex shrink-0 items-center justify-between gap-2 px-3 py-2"
              style={{
                background: "var(--bg-elevated)",
                borderTop: "0.5px solid var(--edge-hairline)",
              }}
            >
              <button
                type="button"
                disabled={syncingMirror}
                onClick={() => void handleOpenMirrorDir()}
                className="inline-flex h-[28px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border-0 text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-55"
                style={{
                  background: "var(--bg-surface)",
                  color: "var(--ink-primary)",
                }}
              >
                {syncingMirror ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <FolderOpen size={12.5} />
                )}
                <span>打开 ~/3pace Files</span>
              </button>

              {hasPinSidebar && (
                <button
                  type="button"
                  onClick={() => void handlePinFinderSidebar()}
                  title="将 ~/3pace Files 固定到访达边栏"
                  className="inline-flex h-[28px] shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    background: "transparent",
                    border: "0.5px solid var(--edge-hairline)",
                    color: "var(--ink-secondary)",
                  }}
                >
                  <Pin size={11.5} />
                  <span>固定边栏</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Toast */}
      {toast && (
        <div
          role="status"
          className="pointer-events-none fixed right-3 bottom-12 left-3 z-50 flex justify-center"
        >
          <div
            className="max-w-full truncate rounded-full px-3 py-1.5 text-[11.5px] font-medium shadow-md"
            style={{
              background: toast.kind === "err" ? "#DC2626" : "var(--ink-primary)",
              color: toast.kind === "err" ? "#FFFFFF" : "var(--bg-canvas)",
            }}
          >
            {toast.text}
          </div>
        </div>
      )}
    </div>
  );
}
