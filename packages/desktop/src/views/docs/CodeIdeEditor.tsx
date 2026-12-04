import type { LocalFileNode, MountedFolder } from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CornerDownLeft,
  File,
  FileCode2,
  FileJson,
  FilePlus,
  FileText,
  Folder,
  FolderGit2,
  FolderOpen,
  GitCompare,
  PanelLeft,
  Pencil,
  Play,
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

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

interface FolderFilePayload {
  path?: string;
  content?: string;
  gitDiff?: string | null;
}

interface ExecProcessResponse {
  ok?: boolean;
  output?: string;
  error?: string;
  process?: {
    id: string;
    command: string;
    cwd: string;
    status: "running" | "stopped" | "failed";
    logs: string[];
  };
}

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

interface TerminalEntry {
  id: string;
  processId?: string;
  command: string;
  cwd: string;
  output: string;
  status: "running" | "done" | "failed";
  at: number;
}

export interface CodeIdeEditorProps {
  selected: SelectedLocalFile | null;
  folder?: MountedFolder | null;
  onSelectFile?: (sel: SelectedLocalFile) => void;
  onSummonAi?: (prompt: string, selectionLabel?: string) => void;
}

function makeTabKey(folderId: string, relativePath: string): string {
  return `${folderId}::${relativePath}`;
}

async function fetchFolderFileWithDiff(
  folderId: string,
  relativePath: string,
): Promise<{ content: string; gitDiff: string }> {
  const qs = new URLSearchParams({ path: relativePath });
  try {
    const res = await fetch(`${API_ORIGIN}/api/folders/${encodeURIComponent(folderId)}/file?${qs.toString()}`);
    if (res.ok) {
      const raw = await res.text();
      if (!raw) return { content: "", gitDiff: "" };
      try {
        const parsed = JSON.parse(raw) as FolderFilePayload | string;
        if (typeof parsed === "string") return { content: parsed, gitDiff: "" };
        return {
          content: typeof parsed.content === "string" ? parsed.content : "",
          gitDiff: typeof parsed.gitDiff === "string" ? parsed.gitDiff : "",
        };
      } catch {
        return { content: raw, gitDiff: "" };
      }
    }
  } catch {
    // Fall back to desktopApi
  }
  const fallback = await desktopApi.fetchFolderFile(folderId, relativePath);
  return { content: fallback, gitDiff: "" };
}

async function execTerminalCommand(payload: {
  command: string;
  cwd?: string;
  title?: string;
}): Promise<ExecProcessResponse> {
  try {
    const res = await fetch(`${API_ORIGIN}/api/processes/exec`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    if (!text) return { ok: res.ok, output: "" };
    return JSON.parse(text) as ExecProcessResponse;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "命令执行失败" };
  }
}

function getFileExt(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : "";
}

function detectLanguageLabel(name: string): string {
  const ext = getFileExt(name);
  const map: Record<string, string> = {
    ts: "TypeScript",
    tsx: "TypeScript JSX",
    js: "JavaScript",
    jsx: "JavaScript JSX",
    mjs: "JavaScript",
    cjs: "JavaScript",
    json: "JSON",
    md: "Markdown",
    css: "CSS",
    scss: "SCSS",
    html: "HTML",
    py: "Python",
    rs: "Rust",
    go: "Go",
    sh: "Shell",
    zsh: "Shell",
    yml: "YAML",
    yaml: "YAML",
    toml: "TOML",
    sql: "SQL",
  };
  return map[ext] ?? (ext ? ext.toUpperCase() : "Plain Text");
}

function FileTypeIcon({ name, size = 13 }: { name: string; size?: number }) {
  const ext = getFileExt(name);
  if (ext === "ts" || ext === "tsx") return <FileCode2 size={size} style={{ color: "#2563EB" }} className="shrink-0" />;
  if (ext === "js" || ext === "jsx" || ext === "mjs" || ext === "cjs")
    return <FileCode2 size={size} style={{ color: "#CA8A04" }} className="shrink-0" />;
  if (ext === "json") return <FileJson size={size} style={{ color: "#D97706" }} className="shrink-0" />;
  if (ext === "css" || ext === "scss" || ext === "html")
    return <FileCode2 size={size} style={{ color: "#7C3AED" }} className="shrink-0" />;
  if (ext === "py" || ext === "rs" || ext === "go")
    return <FileCode2 size={size} style={{ color: "#059669" }} className="shrink-0" />;
  if (ext === "md" || ext === "txt") return <FileText size={size} style={{ color: "#64748B" }} className="shrink-0" />;
  return <File size={size} style={{ color: "var(--ink-tertiary)" }} className="shrink-0" />;
}

function flattenFileNodes(nodes: LocalFileNode[]): LocalFileNode[] {
  const out: LocalFileNode[] = [];
  for (const node of nodes) {
    if (node.kind === "file") {
      out.push(node);
    } else if (node.children) {
      out.push(...flattenFileNodes(node.children));
    }
  }
  return out;
}

function filterTreeNodes(nodes: LocalFileNode[], q: string): LocalFileNode[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return nodes;
  const out: LocalFileNode[] = [];
  for (const node of nodes) {
    if (node.kind === "file") {
      if (node.name.toLowerCase().includes(needle) || node.relativePath.toLowerCase().includes(needle)) {
        out.push(node);
      }
    } else if (node.children) {
      const matchedChildren = filterTreeNodes(node.children, needle);
      if (matchedChildren.length > 0 || node.name.toLowerCase().includes(needle)) {
        out.push({ ...node, children: matchedChildren.length > 0 ? matchedChildren : node.children });
      }
    }
  }
  return out;
}

const CODE_KEYWORDS = new Set([
  "import", "export", "from", "default", "const", "let", "var", "function", "return",
  "async", "await", "if", "else", "for", "while", "switch", "case", "break", "continue",
  "try", "catch", "finally", "throw", "new", "typeof", "instanceof", "in", "of", "as",
  "type", "interface", "enum", "class", "extends", "implements", "public", "private",
  "protected", "readonly", "void", "def", "fn", "pub", "struct", "impl", "match", "use",
  "mod", "package", "func", "defer", "select", "go", "chan",
]);

const CODE_LITERALS = new Set(["true", "false", "null", "undefined", "NaN", "None", "True", "False", "self", "this"]);

function highlightCodeText(code: string, ext: string, isDark: boolean): ReactNode[] {
  const colors = {
    comment: isDark ? "#6B7280" : "#8B949E",
    string: isDark ? "#7EE787" : "#0A7B3E",
    keyword: isDark ? "#C084FC" : "#7C3AED",
    literal: isDark ? "#FB923C" : "#C2410C",
    type: isDark ? "#38BDF8" : "#0369A1",
    prop: isDark ? "#93C5FD" : "#1D4ED8",
  };

  const isHashComment = ext === "py" || ext === "sh" || ext === "zsh" || ext === "yml" || ext === "yaml" || ext === "toml";
  const isJson = ext === "json";

  const tokenRe = isHashComment
    ? /(#[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b)/g
    : isJson
      ? /("(?:\\.|[^"\\])*"(?=\s*:))|("(?:\\.|[^"\\])*")|(\b(?:true|false|null)\b)|(-?\b\d+(?:\.\d+)?\b)/g
      : /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g;

  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;

  while ((m = tokenRe.exec(code))) {
    if (m.index > last) {
      out.push(code.slice(last, m.index));
    }
    const tok = m[0];
    if (isJson) {
      if (m[1]) {
        out.push(<span key={k++} style={{ color: colors.prop }}>{tok}</span>);
      } else if (m[2]) {
        out.push(<span key={k++} style={{ color: colors.string }}>{tok}</span>);
      } else if (m[3] || m[4]) {
        out.push(<span key={k++} style={{ color: colors.literal }}>{tok}</span>);
      } else {
        out.push(tok);
      }
    } else if (m[1]) {
      out.push(<span key={k++} style={{ color: colors.comment }}>{tok}</span>);
    } else if (m[2]) {
      out.push(<span key={k++} style={{ color: colors.string }}>{tok}</span>);
    } else if (m[3]) {
      out.push(<span key={k++} style={{ color: colors.literal }}>{tok}</span>);
    } else if (m[4]) {
      if (CODE_KEYWORDS.has(tok)) {
        out.push(<span key={k++} style={{ color: colors.keyword }}>{tok}</span>);
      } else if (CODE_LITERALS.has(tok)) {
        out.push(<span key={k++} style={{ color: colors.literal }}>{tok}</span>);
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(tok)) {
        out.push(<span key={k++} style={{ color: colors.type }}>{tok}</span>);
      } else {
        out.push(tok);
      }
    } else {
      out.push(tok);
    }
    last = m.index + tok.length;
  }

  if (last < code.length) out.push(code.slice(last));
  return out;
}

function buildLocalLineDiff(before: string, after: string): string {
  if (before === after) return "";
  const a = before.replace(/\r\n/g, "\n").split("\n");
  const b = after.replace(/\r\n/g, "\n").split("\n");
  // Bound DP table for very large files
  if (a.length * b.length > 160000) {
    return [
      `@@ -1,${a.length} +1,${b.length} @@`,
      ...a.slice(0, 80).map((l) => `-${l}`),
      ...b.slice(0, 80).map((l) => `+${l}`),
    ].join("\n");
  }
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) dp[i]![j] = dp[i + 1]![j + 1]! + 1;
      else dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const lines: string[] = [`@@ -1,${m} +1,${n} @@ (未保存本地改动)`];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push(` ${a[i]}`);
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      lines.push(`-${a[i]}`);
      i += 1;
    } else {
      lines.push(`+${b[j]}`);
      j += 1;
    }
  }
  while (i < m) lines.push(`-${a[i++]}`);
  while (j < n) lines.push(`+${b[j++]}`);
  return lines.join("\n");
}

function countDiffStats(diffText: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diffText.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) additions += 1;
    else if (line.startsWith("-")) deletions += 1;
  }
  return { additions, deletions };
}

function renderUnifiedDiffLines(diffText: string, isDark: boolean) {
  const diffLines = diffText.replace(/\r\n/g, "\n").split("\n");
  let oldLine = 0;
  let newLine = 0;

  return diffLines.map((line, idx) => {
    const hunkMatch = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line);
    if (hunkMatch?.[1] && hunkMatch[2]) {
      oldLine = Number.parseInt(hunkMatch[1], 10);
      newLine = Number.parseInt(hunkMatch[2], 10);
    }

    const isHunk = line.startsWith("@@");
    const isMeta =
      line.startsWith("diff --git") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ");
    const isAdd = !isMeta && line.startsWith("+");
    const isDel = !isMeta && line.startsWith("-");

    let leftNum = "";
    let rightNum = "";
    if (!isHunk && !isMeta) {
      if (isAdd) {
        rightNum = String(newLine++);
      } else if (isDel) {
        leftNum = String(oldLine++);
      } else if (oldLine > 0 || newLine > 0) {
        leftNum = String(oldLine++);
        rightNum = String(newLine++);
      }
    }

    let color = isDark ? "#D1D5DB" : "#1F2937";
    let background = "transparent";
    let gutterBg = isDark ? "rgba(255,255,255,0.02)" : "#F8F9FA";

    if (isHunk) {
      color = isDark ? "#93C5FD" : "#1A73E8";
      background = isDark ? "rgba(26,115,232,0.14)" : "#EDF2FA";
      gutterBg = background;
    } else if (isMeta) {
      color = "var(--ink-muted)";
    } else if (isAdd) {
      color = isDark ? "#86EFAC" : "#166534";
      background = isDark ? "rgba(22, 163, 74, 0.16)" : "#DCFCE7";
      gutterBg = isDark ? "rgba(22, 163, 74, 0.24)" : "#BBF7D0";
    } else if (isDel) {
      color = isDark ? "#FCA5A5" : "#991B1B";
      background = isDark ? "rgba(220, 38, 38, 0.16)" : "#FEE2E2";
      gutterBg = isDark ? "rgba(220, 38, 38, 0.24)" : "#FECACA";
    }

    return (
      <div
        key={idx}
        className="flex whitespace-pre"
        style={{
          color,
          background,
          lineHeight: "20px",
          minHeight: 20,
          fontSize: 12,
        }}
      >
        <span
          className="tp-tabular w-10 shrink-0 select-none px-1.5 text-right"
          style={{ background: gutterBg, color: "var(--ink-muted)", fontSize: 11 }}
        >
          {leftNum}
        </span>
        <span
          className="tp-tabular w-10 shrink-0 select-none px-1.5 text-right"
          style={{
            background: gutterBg,
            color: "var(--ink-muted)",
            fontSize: 11,
            borderRight: isDark ? "1px solid rgba(255,255,255,0.06)" : "1px solid #E5E7EB",
          }}
        >
          {rightNum}
        </span>
        <span className="flex-1 px-3">{line || " "}</span>
      </div>
    );
  });
}

export function CodeIdeEditor({ selected, folder, onSelectFile, onSummonAi }: CodeIdeEditorProps) {
  const {
    snapshot,
    theme,
    setDocsSelectionLabel,
    openLocalFileInWorkspace,
    setDocsAiPanelOpen,
    setCapsuleDetached,
    docsAiThreadId,
    sendMessage,
    refreshSnapshot,
    resolveReview,
  } = useAppState();
  const isDark = theme === "dark";

  // Active mounted folder resolution
  const [activeFolderId, setActiveFolderId] = useState<string>(
    selected?.folderId ?? folder?.id ?? snapshot.mountedFolders[0]?.id ?? "",
  );

  useEffect(() => {
    if (selected?.folderId) setActiveFolderId(selected.folderId);
    else if (folder?.id) setActiveFolderId(folder.id);
  }, [selected?.folderId, folder?.id]);

  const activeFolder = useMemo(
    () =>
      snapshot.mountedFolders.find((f) => f.id === activeFolderId) ??
      folder ??
      snapshot.mountedFolders[0] ??
      null,
    [snapshot.mountedFolders, activeFolderId, folder],
  );

  // Explorer state
  const [explorerOpen, setExplorerOpen] = useState(true);
  const [treeNodes, setTreeNodes] = useState<LocalFileNode[]>([]);
  const [treeLoading, setTreeLoading] = useState(false);
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [fileFilter, setFileFilter] = useState("");
  const [creatingFile, setCreatingFile] = useState(false);
  const [newFilePath, setNewFilePath] = useState("");
  const [createError, setCreateError] = useState("");

  // Multi-tab editor state
  const [tabs, setTabs] = useState<OpenCodeTab[]>([]);
  const [activeTabKey, setActiveTabKey] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"code" | "diff">("code");
  const [savedNotice, setSavedNotice] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [cursorPos, setCursorPos] = useState<{ line: number; col: number; selChars: number; selLines: number }>({
    line: 1,
    col: 1,
    selChars: 0,
    selLines: 0,
  });

  // Inline ⌘K AI Edit Prompt Bar
  const [aiPromptOpen, setAiPromptOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiSending, setAiSending] = useState(false);

  // Integrated Terminal Drawer
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [termCmd, setTermCmd] = useState("");
  const [termRunning, setTermRunning] = useState(false);
  const [termEntries, setTermEntries] = useState<TerminalEntry[]>([]);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);

  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const newFileInputRef = useRef<HTMLInputElement | null>(null);
  const aiInputRef = useRef<HTMLInputElement | null>(null);
  const termInputRef = useRef<HTMLInputElement | null>(null);
  const termOutputEndRef = useRef<HTMLDivElement | null>(null);

  const activeTab = useMemo(
    () => tabs.find((t) => t.key === activeTabKey) ?? tabs[0] ?? null,
    [tabs, activeTabKey],
  );
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  useEffect(() => {
    setCursorPos({ line: 1, col: 1, selChars: 0, selLines: 0 });
  }, [activeTabKey]);

  // Fetch folder tree whenever activeFolder changes
  const refreshTree = useCallback(async (fId?: string) => {
    const id = fId ?? activeFolder?.id;
    if (!id) return;
    setTreeLoading(true);
    try {
      const nodes = await desktopApi.fetchFolderTree(id);
      setTreeNodes(nodes);
    } finally {
      setTreeLoading(false);
    }
  }, [activeFolder?.id]);

  useEffect(() => {
    if (activeFolder?.id) {
      void refreshTree(activeFolder.id);
    }
  }, [activeFolder?.id, refreshTree]);

  // Open a file node in a tab (reusing existing tab if already open)
  const openFileTab = useCallback(
    (sel: SelectedLocalFile, notifyParent = true) => {
      const key = makeTabKey(sel.folderId, sel.node.relativePath);
      setActiveTabKey(key);
      if (notifyParent) {
        if (onSelectFile) onSelectFile(sel);
        else openLocalFileInWorkspace(sel);
      }

      const existing = tabsRef.current.find((t) => t.key === key);
      if (existing) {
        setTabs((prev) => prev.map((t) => (t.key === key ? { ...t, node: sel.node } : t)));
        if (!existing.loading) return;
      } else {
        setTabs((prev) =>
          prev.some((t) => t.key === key)
            ? prev
            : [
                ...prev,
                {
                  key,
                  folderId: sel.folderId,
                  folderName: sel.folderName,
                  node: sel.node,
                  content: "",
                  originalContent: "",
                  gitDiff: "",
                  loading: true,
                },
              ],
        );
      }

      void fetchFolderFileWithDiff(sel.folderId, sel.node.relativePath).then(({ content, gitDiff }) => {
        setTabs((curr) =>
          curr.map((t) =>
            t.key === key
              ? { ...t, content, originalContent: content, gitDiff, loading: false }
              : t,
          ),
        );
      });
    },
    [onSelectFile, openLocalFileInWorkspace],
  );

  // Sync incoming `selected` prop into tab strip
  useEffect(() => {
    if (!selected) return;
    openFileTab(selected, false);
  }, [selected?.folderId, selected?.node.relativePath, openFileTab]);

  // Close a tab (warns on unsaved edits, keeps side effects outside setTabs updater)
  const closeTab = useCallback(
    (key: string) => {
      const currentTabs = tabsRef.current;
      const idx = currentTabs.findIndex((t) => t.key === key);
      if (idx === -1) return;
      const target = currentTabs[idx]!;
      if (target.content !== target.originalContent) {
        if (!window.confirm(`文件「${target.node.name}」有未保存的改动，确定关闭并放弃修改吗？`)) {
          return;
        }
      }
      const next = currentTabs.filter((t) => t.key !== key);
      setTabs(next);
      if (activeTabKey === key) {
        const fallback = next[Math.min(idx, next.length - 1)] ?? null;
        setActiveTabKey(fallback?.key ?? null);
        if (fallback) {
          const sel: SelectedLocalFile = {
            folderId: fallback.folderId,
            folderName: fallback.folderName,
            node: fallback.node,
          };
          if (onSelectFile) onSelectFile(sel);
          else openLocalFileInWorkspace(sel);
        }
      }
    },
    [activeTabKey, onSelectFile, openLocalFileInWorkspace],
  );

  const updateActiveTabContent = useCallback((nextContent: string) => {
    const key = activeTabRef.current?.key;
    if (!key) return;
    setTabs((prev) => prev.map((t) => (t.key === key ? { ...t, content: nextContent } : t)));
  }, []);

  const handleSave = useCallback(async () => {
    const tab = activeTabRef.current;
    if (!tab) return;
    setSaveError(null);
    const ok = await desktopApi.saveFolderFile(tab.folderId, tab.node.relativePath, tab.content);
    if (!ok) {
      setSaveError("保存失败，请检查文件权限或本机服务连接");
      window.setTimeout(() => setSaveError(null), 4000);
      return;
    }
    const refreshed = await fetchFolderFileWithDiff(tab.folderId, tab.node.relativePath);
    setTabs((prev) =>
      prev.map((t) =>
        t.key === tab.key
          ? { ...t, originalContent: tab.content, gitDiff: refreshed.gitDiff }
          : t,
      ),
    );
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 1400);
    void refreshTree(tab.folderId);
  }, [refreshTree]);

  const handleResolveReviewDiff = useCallback(
    async (reviewId: string, decision: "accepted" | "reverted") => {
      await resolveReview(reviewId, decision);
      const tab = activeTabRef.current;
      if (decision === "reverted" && tab) {
        const refreshed = await fetchFolderFileWithDiff(tab.folderId, tab.node.relativePath);
        setTabs((prev) =>
          prev.map((t) =>
            t.key === tab.key
              ? {
                  ...t,
                  content: refreshed.content,
                  originalContent: refreshed.content,
                  gitDiff: refreshed.gitDiff,
                }
              : t,
          ),
        );
        void refreshTree(tab.folderId);
      }
    },
    [resolveReview, refreshTree],
  );

  const handleCommitRenameFile = useCallback(
    async (node: LocalFileNode) => {
      if (!activeFolder) return;
      const nextName = renameDraft.trim();
      setRenamingPath(null);
      if (!nextName || nextName === node.name) return;
      if (nextName.includes("/") || nextName.includes("\\") || nextName === "." || nextName === "..") {
        setTreeError("文件名不能包含路径分隔符");
        return;
      }
      setTreeError(null);
      try {
        const res = await fetch(`${API_ORIGIN}/api/folders/${encodeURIComponent(activeFolder.id)}/rename`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fromPath: node.relativePath, newName: nextName }),
        });
        const data = (await res.json().catch(() => null)) as { ok?: boolean; to?: string; relativePath?: string; absolutePath?: string; error?: string } | null;
        if (!res.ok || data?.ok === false) {
          setTreeError(data?.error ?? `重命名失败 (HTTP ${res.status})`);
          return;
        }
        const newRel = data?.to ?? data?.relativePath ?? (() => {
          const parts = node.relativePath.split("/");
          parts[parts.length - 1] = nextName;
          return parts.join("/");
        })();
        const newAbs = data?.absolutePath ?? `${activeFolder.rootPath.replace(/\/+$/, "")}/${newRel}`;
        const oldKey = makeTabKey(activeFolder.id, node.relativePath);
        const newKey = makeTabKey(activeFolder.id, newRel);
        const updatedNode: LocalFileNode = { ...node, name: nextName, relativePath: newRel, absolutePath: newAbs };
        setTabs((prev) =>
          prev.map((t) => (t.key === oldKey ? { ...t, key: newKey, node: updatedNode } : t)),
        );
        if (activeTabKey === oldKey) {
          setActiveTabKey(newKey);
          const sel: SelectedLocalFile = { folderId: activeFolder.id, folderName: activeFolder.name, node: updatedNode };
          if (onSelectFile) onSelectFile(sel);
          else openLocalFileInWorkspace(sel);
        }
        await refreshTree(activeFolder.id);
      } catch {
        setTreeError("重命名失败，无法连接本机服务");
      }
    },
    [activeFolder, activeTabKey, onSelectFile, openLocalFileInWorkspace, refreshTree, renameDraft],
  );

  const handleDeleteFile = useCallback(
    async (node: LocalFileNode) => {
      if (!activeFolder) return;
      if (!window.confirm(`确定删除文件「${node.relativePath}」吗？此操作将直接从磁盘移除该文件。`)) return;
      setTreeError(null);
      try {
        const qs = new URLSearchParams({ path: node.relativePath });
        const res = await fetch(`${API_ORIGIN}/api/folders/${encodeURIComponent(activeFolder.id)}/file?${qs}`, {
          method: "DELETE",
        });
        const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
        if (!res.ok || data?.ok === false) {
          setTreeError(data?.error ?? `删除失败 (HTTP ${res.status})`);
          return;
        }
        const key = makeTabKey(activeFolder.id, node.relativePath);
        const currentTabs = tabsRef.current;
        const nextTabs = currentTabs.filter((t) => t.key !== key);
        setTabs(nextTabs);
        if (activeTabKey === key) {
          const fallback = nextTabs[0] ?? null;
          setActiveTabKey(fallback?.key ?? null);
          if (fallback) {
            const sel: SelectedLocalFile = { folderId: fallback.folderId, folderName: fallback.folderName, node: fallback.node };
            if (onSelectFile) onSelectFile(sel);
            else openLocalFileInWorkspace(sel);
          }
        }
        await refreshTree(activeFolder.id);
      } catch {
        setTreeError("删除文件失败，无法连接本机服务");
      }
    },
    [activeFolder, activeTabKey, onSelectFile, openLocalFileInWorkspace, refreshTree],
  );

  const handleRefreshDiff = useCallback(async () => {
    const tab = activeTabRef.current;
    if (!tab) return;
    const refreshed = await fetchFolderFileWithDiff(tab.folderId, tab.node.relativePath);
    setTabs((prev) =>
      prev.map((t) => (t.key === tab.key ? { ...t, gitDiff: refreshed.gitDiff } : t)),
    );
  }, []);

  // Capture-phase IDE keyboard shortcuts: ⌘S, ⌘K, ⌘P, ⌘`
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const lower = e.key.toLowerCase();

      if (lower === "s") {
        e.preventDefault();
        e.stopPropagation();
        void handleSave();
        return;
      }
      if (lower === "k") {
        e.preventDefault();
        e.stopPropagation();
        setAiPromptOpen((v) => {
          const next = !v;
          if (next) window.requestAnimationFrame(() => aiInputRef.current?.focus());
          return next;
        });
        return;
      }
      if (lower === "p") {
        e.preventDefault();
        e.stopPropagation();
        setExplorerOpen(true);
        window.requestAnimationFrame(() => {
          filterInputRef.current?.focus();
          filterInputRef.current?.select();
        });
        return;
      }
      if (e.key === "`" || e.code === "Backquote") {
        e.preventDefault();
        e.stopPropagation();
        setTerminalOpen((v) => {
          const next = !v;
          if (next) window.requestAnimationFrame(() => termInputRef.current?.focus());
          return next;
        });
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [handleSave]);

  // Create new file inline
  const handleCreateFile = async () => {
    if (!activeFolder) return;
    const cleaned = newFilePath.trim().replace(/^\/+/, "");
    if (!cleaned) {
      setCreatingFile(false);
      setCreateError("");
      return;
    }
    if (cleaned.includes("..")) {
      setCreateError("路径不能包含 ..");
      return;
    }
    const existingFiles = flattenFileNodes(treeNodes);
    if (existingFiles.some((f) => f.relativePath === cleaned)) {
      if (!window.confirm(`文件「${cleaned}」已存在，确定清空并覆盖原内容吗？`)) {
        return;
      }
    }
    setCreateError("");
    const ok = await desktopApi.saveFolderFile(activeFolder.id, cleaned, "");
    if (!ok) {
      setCreateError("创建文件失败");
      return;
    }
    setCreatingFile(false);
    setNewFilePath("");
    const updatedTree = await desktopApi.fetchFolderTree(activeFolder.id);
    setTreeNodes(updatedTree);
    const allFiles = flattenFileNodes(updatedTree);
    const createdNode =
      allFiles.find((f) => f.relativePath === cleaned) ?? {
        name: cleaned.split("/").pop() || cleaned,
        relativePath: cleaned,
        absolutePath: `${activeFolder.rootPath.replace(/\/+$/, "")}/${cleaned}`,
        kind: "file" as const,
        gitStatus: "U" as const,
      };
    // Expand parent directories
    const parts = cleaned.split("/");
    if (parts.length > 1) {
      setExpandedDirs((prev) => {
        const next = { ...prev };
        for (let i = 1; i < parts.length; i += 1) {
          next[parts.slice(0, i).join("/")] = true;
        }
        return next;
      });
    }
    openFileTab({ folderId: activeFolder.id, folderName: activeFolder.name, node: createdNode });
  };

  // Update cursor position & selection label for AI context capsule
  const syncEditorCursor = (el: HTMLTextAreaElement) => {
    const val = el.value;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const beforeStart = val.slice(0, start);
    const line = beforeStart.split("\n").length;
    const lastNl = beforeStart.lastIndexOf("\n");
    const col = start - lastNl;

    if (start !== end) {
      const endLine = val.slice(0, end).split("\n").length;
      const selLines = endLine - line + 1;
      setCursorPos({ line, col, selChars: end - start, selLines });
      setDocsSelectionLabel(`L${line}-L${endLine}`);
    } else {
      setCursorPos({ line, col, selChars: 0, selLines: 0 });
      setDocsSelectionLabel(`L${line}`);
    }
  };

  // Tab 2-space indent & Shift+Tab unindent in code editor
  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const val = el.value;

      if (start === end && !e.shiftKey) {
        const next = `${val.slice(0, start)}  ${val.slice(end)}`;
        updateActiveTabContent(next);
        window.requestAnimationFrame(() => {
          el.setSelectionRange(start + 2, start + 2);
          syncEditorCursor(el);
        });
        return;
      }

      const lineStart = val.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
      const lineEndRaw = val.indexOf("\n", end);
      const lineEnd = lineEndRaw === -1 ? val.length : lineEndRaw;
      const selectedLines = val.slice(lineStart, lineEnd).split("\n");
      let firstDelta = 0;
      const transformed = selectedLines.map((l, idx) => {
        const nl = e.shiftKey ? l.replace(/^ {1,2}/, "") : `  ${l}`;
        if (idx === 0) firstDelta = nl.length - l.length;
        return nl;
      });
      const rep = transformed.join("\n");
      const next = `${val.slice(0, lineStart)}${rep}${val.slice(lineEnd)}`;
      const nextStart = Math.max(lineStart, start + firstDelta);
      const nextEnd = lineStart + rep.length;
      updateActiveTabContent(next);
      window.requestAnimationFrame(() => {
        el.setSelectionRange(nextStart, nextEnd);
        syncEditorCursor(el);
      });
    }
  };

  // Send ⌘K AI edit prompt straight to AI side panel
  const handleSubmitAiPrompt = async (customText?: string) => {
    const promptText = (customText ?? aiPrompt).trim();
    const tab = activeTabRef.current;
    if (!promptText || !tab || aiSending) return;

    setAiSending(true);
    try {
      const el = editorRef.current;
      const selStart = el?.selectionStart ?? 0;
      const selEnd = el?.selectionEnd ?? 0;
      const selectedSnippet = selStart !== selEnd ? tab.content.slice(selStart, selEnd) : "";
      const selLabel =
        selStart !== selEnd
          ? `L${tab.content.slice(0, selStart).split("\n").length}-L${tab.content.slice(0, selEnd).split("\n").length}`
          : `L1-L${tab.content.split("\n").length}`;

      const fullPrompt = selectedSnippet
        ? `${promptText}\n\n目标文件：\`${tab.node.relativePath}\` (${selLabel})\n\`\`\`${getFileExt(tab.node.name)}\n${selectedSnippet}\n\`\`\``
        : `${promptText}\n\n目标文件：\`${tab.node.relativePath}\` (${selLabel})`;

      if (onSummonAi) {
        onSummonAi(fullPrompt, selLabel);
      } else {
        setDocsSelectionLabel(selLabel);
        setCapsuleDetached(false);
        setDocsAiPanelOpen(true);
        const targetThreadId =
          docsAiThreadId ||
          snapshot.groups[0]?.threadId ||
          snapshot.bots[0]?.dmThreadId ||
          snapshot.threads[0]?.id ||
          "";
        if (targetThreadId) {
          await sendMessage(targetThreadId, fullPrompt, {
            contextCapsule: {
              targetKind: "local_file",
              targetId: tab.node.absolutePath,
              title: tab.node.name,
              selectionLabel: selLabel,
            },
          });
        }
      }
      setAiPrompt("");
      setAiPromptOpen(false);
    } finally {
      setAiSending(false);
    }
  };

  // Run real shell command in active mounted folder cwd via /api/processes/exec
  const handleRunTerminalCmd = async (overrideCmd?: string) => {
    const raw = (overrideCmd ?? termCmd).trim();
    if (!raw || termRunning) return;
    setTermCmd("");
    setCmdHistory((prev) => [raw, ...prev.filter((c) => c !== raw)].slice(0, 40));
    setHistoryIdx(-1);

    const cwd = activeFolder?.rootPath ?? "";
    const entryId = `term-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setTermEntries((prev) => [
      ...prev,
      { id: entryId, command: raw, cwd, output: "", status: "running", at: Date.now() },
    ]);
    setTermRunning(true);

    try {
      const res = await execTerminalCommand({
        command: raw,
        cwd: cwd || undefined,
        title: `IDE: ${raw}`,
      });
      const proc = res.process;
      const outText =
        (typeof res.output === "string" && res.output.trim()) ||
        (proc?.logs && proc.logs.length > 0 ? proc.logs.join("\n") : "") ||
        (res.error ? `Error: ${res.error}` : "(no output)");

      setTermEntries((prev) =>
        prev.map((ent) =>
          ent.id === entryId
            ? {
                ...ent,
                processId: proc?.id,
                cwd: proc?.cwd || ent.cwd,
                output: outText,
                status: res.ok && proc?.status !== "failed" ? "done" : "failed",
              }
            : ent,
        ),
      );
      void refreshSnapshot();
    } finally {
      setTermRunning(false);
      window.requestAnimationFrame(() => {
        termOutputEndRef.current?.scrollIntoView({ behavior: "smooth" });
      });
    }
  };

  // Sync streaming process logs into terminal entries if a long command streams updates
  useEffect(() => {
    if (termEntries.length === 0) return;
    const procMap = new Map(snapshot.processes.map((p) => [p.id, p]));
    setTermEntries((prev) => {
      let changed = false;
      const next = prev.map((ent) => {
        if (!ent.processId) return ent;
        const live = procMap.get(ent.processId);
        if (!live) return ent;
        const liveLogs = live.logs.join("\n");
        if (liveLogs && liveLogs.length > ent.output.length) {
          changed = true;
          return {
            ...ent,
            output: liveLogs,
            status: live.status === "failed" ? ("failed" as const) : live.status === "running" ? ("running" as const) : ("done" as const),
          };
        }
        return ent;
      });
      return changed ? next : prev;
    });
  }, [snapshot.processes]);

  const filteredTree = useMemo(() => filterTreeNodes(treeNodes, fileFilter), [treeNodes, fileFilter]);
  const flatFilteredFiles = useMemo(() => flattenFileNodes(filteredTree), [filteredTree]);

  const activeContent = activeTab?.content ?? "";
  const activeOriginal = activeTab?.originalContent ?? "";
  const activeLines = useMemo(() => activeContent.split("\n"), [activeContent]);
  const activeExt = activeTab ? getFileExt(activeTab.node.name) : "";
  const highlightedNodes = useMemo(
    () =>
      activeTab
        ? activeContent.length > 80000
          ? [activeContent]
          : highlightCodeText(activeContent, activeExt, isDark)
        : [],
    [activeContent, activeExt, isDark, activeTab],
  );

  // Unified diff: prefer real Git diff; fallback to computed line-by-line local diff
  const effectiveDiff = useMemo(() => {
    if (!activeTab) return "";
    if (activeTab.gitDiff.trim()) return activeTab.gitDiff;
    if (activeTab.content !== activeTab.originalContent) {
      return buildLocalLineDiff(activeTab.originalContent, activeTab.content);
    }
    return "";
  }, [activeTab]);

  const diffStats = useMemo(() => (effectiveDiff ? countDiffStats(effectiveDiff) : null), [effectiveDiff]);

  const relatedReviewDiff = useMemo(() => {
    if (!activeTab) return undefined;
    return snapshot.reviewDiffs.find(
      (d) =>
        d.status === "pending" &&
        (d.localFilePath === activeTab.node.absolutePath ||
          d.localFilePath?.endsWith(activeTab.node.relativePath) ||
          d.targetTitle.includes(activeTab.node.name)),
    );
  }, [snapshot.reviewDiffs, activeTab]);

  const breadcrumbParts = activeTab ? activeTab.node.relativePath.split("/").filter(Boolean) : [];

  const renderTree = (nodes: LocalFileNode[], depth = 0): ReactNode => {
    if (!activeFolder) return null;
    return nodes.map((node) => {
      if (node.kind === "dir") {
        const isOpen = fileFilter.trim() ? true : (expandedDirs[node.relativePath] ?? depth < 1);
        return (
          <div key={node.relativePath}>
            <button
              type="button"
              onClick={() =>
                setExpandedDirs((p) => ({ ...p, [node.relativePath]: !isOpen }))
              }
              className="flex w-full items-center gap-1.5 rounded-[6px] py-1 pr-2 text-left transition-colors hover:bg-black/[0.045] cursor-pointer"
              style={{
                paddingLeft: 8 + depth * 13,
                fontSize: 12.5,
                color: isDark ? "#D1D5DB" : "#374151",
              }}
            >
              {isOpen ? (
                <ChevronDown size={11.5} className="shrink-0 opacity-60" />
              ) : (
                <ChevronRight size={11.5} className="shrink-0 opacity-60" />
              )}
              {isOpen ? (
                <FolderOpen size={13} className="shrink-0 opacity-70" />
              ) : (
                <Folder size={13} className="shrink-0 opacity-70" />
              )}
              <span className="min-w-0 flex-1 truncate">{node.name}</span>
              {node.gitStatus ? (
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{
                    background:
                      node.gitStatus === "M" ? "#D97706" : node.gitStatus === "A" ? "#16A34A" : "#0284C7",
                  }}
                />
              ) : null}
            </button>
            {isOpen && node.children ? renderTree(node.children, depth + 1) : null}
          </div>
        );
      }

      const key = makeTabKey(activeFolder.id, node.relativePath);
      const isSelected = activeTab?.key === key;
      const openTab = tabs.find((t) => t.key === key);
      const isDirty = openTab ? openTab.content !== openTab.originalContent : false;
      const isRenamingThis = renamingPath === node.relativePath;

      return (
        <div
          key={node.relativePath}
          className="group flex w-full items-center justify-between gap-1 rounded-[6px] py-0.5 pr-1.5 transition-colors"
          style={{
            paddingLeft: 20 + depth * 13,
            background: isSelected ? (isDark ? "rgba(255,255,255,0.09)" : "#EAECEF") : "transparent",
          }}
        >
          {isRenamingThis ? (
            <input
              autoFocus
              type="text"
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={() => void handleCommitRenameFile(node)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleCommitRenameFile(node);
                } else if (e.key === "Escape") {
                  setRenamingPath(null);
                }
              }}
              className="font-mono-code h-6 min-w-0 flex-1 rounded px-1.5 text-[12px] outline-none"
              style={{
                background: isDark ? "#101114" : "#FFFFFF",
                border: "1px solid #2563EB",
                color: "var(--ink-primary)",
              }}
            />
          ) : (
            <button
              type="button"
              onClick={() =>
                openFileTab({ folderId: activeFolder.id, folderName: activeFolder.name, node })
              }
              className="flex min-w-0 flex-1 items-center gap-1.5 border-0 bg-transparent py-0.5 text-left cursor-pointer outline-none"
              style={{
                fontSize: 12.5,
                color: isSelected ? "var(--ink-primary)" : isDark ? "#9CA3AF" : "#4B5563",
                fontWeight: isSelected ? 550 : 400,
              }}
            >
              <FileTypeIcon name={node.name} size={13} />
              <span className="truncate">{node.name}</span>
            </button>
          )}
          <span className="flex shrink-0 items-center gap-0.5">
            {!isRenamingThis ? (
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
                  className="inline-flex h-5 w-5 items-center justify-center rounded border-0 bg-transparent p-0 opacity-65 hover:bg-black/10 hover:opacity-100 cursor-pointer"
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
                    void handleDeleteFile(node);
                  }}
                  className="inline-flex h-5 w-5 items-center justify-center rounded border-0 bg-transparent p-0 opacity-65 hover:bg-black/10 hover:opacity-100 cursor-pointer"
                  style={{ color: "var(--status-danger)" }}
                >
                  <Trash2 size={11} />
                </button>
              </span>
            ) : null}
            {isDirty ? (
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: "#2563EB" }} title="未保存" />
            ) : null}
            {node.gitStatus ? (
              <span
                className="font-mono-code rounded px-1 text-[10px] font-bold leading-tight"
                style={{
                  color:
                    node.gitStatus === "M"
                      ? "#D97706"
                      : node.gitStatus === "A"
                        ? "#16A34A"
                        : "#0284C7",
                  background:
                    node.gitStatus === "M"
                      ? "rgba(217,119,6,0.12)"
                      : node.gitStatus === "A"
                        ? "rgba(22,163,74,0.12)"
                        : "rgba(2,132,199,0.12)",
                }}
              >
                {node.gitStatus}
              </span>
            ) : null}
          </span>
        </div>
      );
    });
  };

  const borderHairline = isDark ? "1px solid rgba(255,255,255,0.08)" : "1px solid #E5E7EB";
  const panelBg = isDark ? "#141518" : "#FAFAFA";
  const editorBg = isDark ? "#101114" : "#FFFFFF";

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden" style={{ background: editorBg }}>
      {/* 1. Left Cursor-Style File Explorer */}
      {explorerOpen ? (
        <aside
          className="flex w-[236px] shrink-0 flex-col overflow-hidden select-none"
          style={{ background: panelBg, borderRight: borderHairline }}
        >
          {/* Explorer Header */}
          <div
            className="flex h-9 shrink-0 items-center justify-between gap-1 px-2.5"
            style={{ borderBottom: borderHairline }}
          >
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

            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                title="新建文件"
                onClick={() => {
                  setCreatingFile(true);
                  setCreateError("");
                  window.requestAnimationFrame(() => newFileInputRef.current?.focus());
                }}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md hover:bg-black/5 cursor-pointer"
                style={{ color: "var(--ink-secondary)" }}
              >
                <FilePlus size={13} />
              </button>
              <button
                type="button"
                title="刷新文件树"
                onClick={() => void refreshTree()}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md hover:bg-black/5 cursor-pointer"
                style={{ color: "var(--ink-secondary)" }}
              >
                <RefreshCw size={12.5} className={treeLoading ? "animate-spin" : undefined} />
              </button>
              <button
                type="button"
                title="收起文件树"
                onClick={() => setExplorerOpen(false)}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md hover:bg-black/5 cursor-pointer"
                style={{ color: "var(--ink-tertiary)" }}
              >
                <PanelLeft size={13} />
              </button>
            </div>
          </div>

          {/* Quick File Filter (⌘P) */}
          <div className="px-2 py-2" style={{ borderBottom: borderHairline }}>
            <div
              className="flex h-7 items-center gap-1.5 rounded-[7px] px-2"
              style={{
                background: isDark ? "#1B1C20" : "#FFFFFF",
                border: borderHairline,
              }}
            >
              <Search size={12} className="shrink-0" style={{ color: "var(--ink-muted)" }} />
              <input
                ref={filterInputRef}
                type="text"
                value={fileFilter}
                onChange={(e) => setFileFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && flatFilteredFiles[0] && activeFolder) {
                    e.preventDefault();
                    openFileTab({
                      folderId: activeFolder.id,
                      folderName: activeFolder.name,
                      node: flatFilteredFiles[0],
                    });
                  } else if (e.key === "Escape") {
                    setFileFilter("");
                    filterInputRef.current?.blur();
                  }
                }}
                placeholder="筛选文件…"
                className="min-w-0 flex-1 border-0 bg-transparent text-[12px] outline-none"
                style={{ color: "var(--ink-primary)" }}
              />
              {fileFilter ? (
                <button
                  type="button"
                  onClick={() => setFileFilter("")}
                  className="text-[11px] opacity-60 hover:opacity-100 cursor-pointer"
                >
                  <X size={11} />
                </button>
              ) : (
                <span
                  className="font-mono-code shrink-0 rounded px-1 text-[10px]"
                  style={{
                    background: isDark ? "rgba(255,255,255,0.06)" : "#F3F4F6",
                    color: "var(--ink-muted)",
                  }}
                >
                  ⌘P
                </span>
              )}
            </div>
          </div>

          {/* Inline New File Creation Row */}
          {creatingFile ? (
            <div
              className="px-2 py-2"
              style={{
                background: isDark ? "rgba(37,99,235,0.1)" : "#EFF6FF",
                borderBottom: borderHairline,
              }}
            >
              <div className="mb-1 flex items-center justify-between text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                <span>新建文件（支持子目录）</span>
                <button
                  type="button"
                  onClick={() => {
                    setCreatingFile(false);
                    setNewFilePath("");
                    setCreateError("");
                  }}
                  className="opacity-65 hover:opacity-100 cursor-pointer"
                >
                  <X size={11} />
                </button>
              </div>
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
                  className="font-mono-code h-7 min-w-0 flex-1 rounded-[6px] px-2 text-[11.5px] outline-none"
                  style={{
                    background: isDark ? "#101114" : "#FFFFFF",
                    border: "1px solid #2563EB",
                    color: "var(--ink-primary)",
                  }}
                />
                <button
                  type="button"
                  onClick={() => void handleCreateFile()}
                  className="inline-flex h-7 shrink-0 items-center justify-center rounded-[6px] px-2 text-[11px] font-medium text-white cursor-pointer"
                  style={{ background: "#111827" }}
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
            <div
              className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]"
              style={{ background: "rgba(220,38,38,0.1)", color: "var(--status-danger)", borderBottom: borderHairline }}
            >
              <span className="truncate">{treeError}</span>
              <button type="button" onClick={() => setTreeError(null)} className="border-0 bg-transparent p-0 cursor-pointer">
                <X size={11} />
              </button>
            </div>
          ) : null}

          {/* Collapsible Folder Tree */}
          <div className="flex-1 overflow-y-auto px-1.5 py-1.5">
            {filteredTree.length === 0 ? (
              <div className="px-2.5 py-6 text-center text-[12px]" style={{ color: "var(--ink-muted)" }}>
                {fileFilter ? "没有匹配的文件" : treeLoading ? "正在扫描目录…" : "目录暂无文件"}
              </div>
            ) : (
              renderTree(filteredTree)
            )}
          </div>
        </aside>
      ) : null}

      {/* 2. Center Multi-Tab Editor + Bottom Collapsible Integrated Terminal */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Open-Files Tab Strip */}
        <div
          className="flex h-9 shrink-0 items-center overflow-x-auto"
          style={{ background: panelBg, borderBottom: borderHairline }}
        >
          {!explorerOpen ? (
            <button
              type="button"
              title="展开文件树"
              onClick={() => setExplorerOpen(true)}
              className="flex h-full w-9 shrink-0 items-center justify-center hover:bg-black/5 cursor-pointer"
              style={{ borderRight: borderHairline, color: "var(--ink-secondary)" }}
            >
              <PanelLeft size={14} />
            </button>
          ) : null}

          {tabs.length === 0 ? (
            <div className="px-3 text-[12px]" style={{ color: "var(--ink-muted)" }}>
              从左侧文件树点击文件打开
            </div>
          ) : (
            tabs.map((tab) => {
              const isActive = tab.key === activeTab?.key;
              const isDirty = tab.content !== tab.originalContent;
              return (
                <div
                  key={tab.key}
                  onClick={() => {
                    setActiveTabKey(tab.key);
                    const sel: SelectedLocalFile = {
                      folderId: tab.folderId,
                      folderName: tab.folderName,
                      node: tab.node,
                    };
                    if (onSelectFile) onSelectFile(sel);
                    else openLocalFileInWorkspace(sel);
                  }}
                  className="group flex h-full max-w-[200px] shrink-0 items-center gap-1.5 px-3 transition-colors cursor-pointer select-none"
                  style={{
                    background: isActive ? editorBg : "transparent",
                    borderRight: borderHairline,
                    borderTop: isActive ? "2px solid var(--ink-primary)" : "2px solid transparent",
                    color: isActive ? "var(--ink-primary)" : "var(--ink-tertiary)",
                    fontSize: 12,
                    fontWeight: isActive ? 550 : 450,
                  }}
                >
                  <FileTypeIcon name={tab.node.name} size={12.5} />
                  <span className="truncate">{tab.node.name}</span>
                  {isDirty ? (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ background: "#2563EB" }}
                      title="有未保存修改"
                    />
                  ) : null}
                  <button
                    type="button"
                    aria-label={`关闭 ${tab.node.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(tab.key);
                    }}
                    className={cn(
                      "ml-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-black/10 cursor-pointer",
                      isActive ? "opacity-70 hover:opacity-100" : "opacity-0 group-hover:opacity-70 hover:!opacity-100",
                    )}
                  >
                    <X size={11} />
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Breadcrumb Path Bar + Right Actions */}
        <div
          className="flex h-9 shrink-0 items-center justify-between gap-2 px-3"
          style={{ background: editorBg, borderBottom: borderHairline }}
        >
          {/* Breadcrumbs */}
          <div className="font-mono-code flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-[11.5px]">
            {activeTab ? (
              <>
                <span className="shrink-0" style={{ color: "var(--ink-muted)" }}>
                  {activeTab.folderName}
                </span>
                {breadcrumbParts.map((part, idx) => (
                  <span key={`${part}-${idx}`} className="flex min-w-0 items-center gap-1">
                    <ChevronRight size={11} className="shrink-0 opacity-45" />
                    <span
                      className="truncate"
                      style={{
                        color: idx === breadcrumbParts.length - 1 ? "var(--ink-primary)" : "var(--ink-tertiary)",
                        fontWeight: idx === breadcrumbParts.length - 1 ? 600 : 400,
                      }}
                    >
                      {part}
                    </span>
                  </span>
                ))}
                {activeTab.node.gitStatus ? (
                  <span
                    className="ml-1.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold"
                    style={{
                      background:
                        activeTab.node.gitStatus === "M" ? "rgba(217,119,6,0.12)" : "rgba(22,163,74,0.12)",
                      color: activeTab.node.gitStatus === "M" ? "#D97706" : "#16A34A",
                    }}
                  >
                    Git {activeTab.node.gitStatus}
                  </span>
                ) : null}
              </>
            ) : (
              <span style={{ color: "var(--ink-muted)" }}>{activeFolder?.rootPath ?? "未打开文件"}</span>
            )}
          </div>

          {/* Right IDE Actions */}
          <div className="flex shrink-0 items-center gap-1.5">
            {/* ⌘K AI 改代码 */}
            <button
              type="button"
              disabled={!activeTab}
              onClick={() => {
                setAiPromptOpen((v) => {
                  const next = !v;
                  if (next) window.requestAnimationFrame(() => aiInputRef.current?.focus());
                  return next;
                });
              }}
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-40",
                aiPromptOpen
                  ? "bg-[#111827] text-white"
                  : isDark
                    ? "border border-white/12 bg-white/5 text-[#E5E7EB] hover:bg-white/10"
                    : "border border-[#E5E7EB] bg-[#F8F9FA] text-[#111827] hover:bg-[#EFEFEF]",
              )}
            >
              <Sparkles size={11.5} />
              <span>⌘K AI 改代码</span>
            </button>

            {/* Git Diff Toggle */}
            <button
              type="button"
              disabled={!activeTab}
              onClick={() => {
                const next = viewMode === "diff" ? "code" : "diff";
                setViewMode(next);
                if (next === "diff") void handleRefreshDiff();
              }}
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-40",
                viewMode === "diff"
                  ? isDark
                    ? "bg-white/15 text-white"
                    : "bg-[#111827] text-white"
                  : isDark
                    ? "border border-white/12 bg-white/5 text-[#D1D5DB] hover:bg-white/10"
                    : "border border-[#E5E7EB] bg-white text-[#374151] hover:bg-[#F3F4F6]",
              )}
            >
              <GitCompare size={12} />
              <span>Git Diff</span>
              {diffStats && (diffStats.additions > 0 || diffStats.deletions > 0) ? (
                <span className="font-mono-code ml-0.5 text-[10px]">
                  <span style={{ color: viewMode === "diff" ? "#86EFAC" : "#16A34A" }}>+{diffStats.additions}</span>
                  {"/"}
                  <span style={{ color: viewMode === "diff" ? "#FCA5A5" : "#DC2626" }}>-{diffStats.deletions}</span>
                </span>
              ) : null}
            </button>

            {/* Terminal Toggle (⌘`) */}
            <button
              type="button"
              title="切换内置终端 (⌘`)"
              onClick={() => {
                setTerminalOpen((v) => {
                  const next = !v;
                  if (next) window.requestAnimationFrame(() => termInputRef.current?.focus());
                  return next;
                });
              }}
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition-colors cursor-pointer",
                terminalOpen
                  ? isDark
                    ? "bg-white/15 text-white"
                    : "bg-[#EAECEF] text-[#111827]"
                  : isDark
                    ? "text-[#9CA3AF] hover:bg-white/8 hover:text-white"
                    : "text-[#4B5563] hover:bg-[#F3F4F6]",
              )}
            >
              <Terminal size={12} />
              <span>终端</span>
            </button>

            {/* Save Error Inline Toast */}
            {saveError ? (
              <span
                className="max-w-[200px] truncate rounded px-2 py-0.5 text-[11px]"
                style={{ background: "rgba(220,38,38,0.12)", color: "var(--status-danger)" }}
                title={saveError}
              >
                {saveError}
              </span>
            ) : null}

            {/* Save (⌘S) */}
            <button
              type="button"
              disabled={!activeTab}
              onClick={() => void handleSave()}
              className="inline-flex h-6 items-center gap-1 rounded-[6px] px-2.5 text-[11.5px] font-medium transition-opacity hover:opacity-90 cursor-pointer disabled:opacity-40"
              style={{
                background: savedNotice
                  ? "#16A34A"
                  : activeTab && activeContent !== activeOriginal
                    ? "#111827"
                    : isDark
                      ? "rgba(255,255,255,0.12)"
                      : "#111827",
                color: "#FFFFFF",
              }}
            >
              {savedNotice ? <Check size={11.5} /> : <Save size={11.5} />}
              <span>{savedNotice ? "已保存" : "保存 (⌘S)"}</span>
            </button>
          </div>
        </div>

        {/* Cursor-Style Inline ⌘K AI Edit Prompt Bar */}
        {aiPromptOpen && activeTab ? (
          <div
            className="shrink-0 px-3 py-2"
            style={{
              background: isDark ? "#171923" : "#F8FAFC",
              borderBottom: isDark ? "1px solid rgba(96,165,250,0.25)" : "1px solid #CBD5E1",
            }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="font-mono-code inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold"
                style={{
                  background: isDark ? "rgba(59,130,246,0.2)" : "#E0E7FF",
                  color: isDark ? "#93C5FD" : "#3730A3",
                }}
              >
                <Sparkles size={11} />
                {activeTab.node.name}
                {cursorPos.selChars > 0
                  ? ` · L${cursorPos.line}-L${cursorPos.line + cursorPos.selLines - 1}`
                  : ` · L${cursorPos.line}`}
              </span>

              <input
                ref={aiInputRef}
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
                placeholder="告诉 AI 怎么改这段代码，例如：优化性能、修复类型错误、补充边界校验…"
                className="min-w-[200px] flex-1 rounded-[7px] px-2.5 py-1 text-[12.5px] outline-none"
                style={{
                  background: isDark ? "#0F1117" : "#FFFFFF",
                  border: isDark ? "1px solid rgba(255,255,255,0.14)" : "1px solid #CBD5E1",
                  color: "var(--ink-primary)",
                }}
              />

              <button
                type="button"
                disabled={!aiPrompt.trim() || aiSending}
                onClick={() => void handleSubmitAiPrompt()}
                className="inline-flex h-7 items-center gap-1 rounded-[7px] px-3 text-[12px] font-medium text-white cursor-pointer disabled:opacity-45"
                style={{ background: "#111827" }}
              >
                <CornerDownLeft size={11.5} />
                <span>{aiSending ? "发送中…" : "发送给 AI"}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setAiPromptOpen(false);
                  editorRef.current?.focus();
                }}
                className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-black/10 cursor-pointer"
                style={{ color: "var(--ink-tertiary)" }}
              >
                <X size={13} />
              </button>
            </div>

            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {["解释这段代码", "检查潜在 Bug", "重构并简化逻辑", "补充单元测试"].map((quick) => (
                <button
                  key={quick}
                  type="button"
                  onClick={() => void handleSubmitAiPrompt(quick)}
                  className="rounded-full px-2 py-0.5 text-[11px] transition-colors cursor-pointer"
                  style={{
                    background: isDark ? "rgba(255,255,255,0.06)" : "#FFFFFF",
                    border: borderHairline,
                    color: "var(--ink-secondary)",
                  }}
                >
                  {quick}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {/* Pending ReviewDiff Inline Banner */}
        {relatedReviewDiff ? (
          <div
            className="flex shrink-0 items-center justify-between gap-3 px-3 py-1.5 text-[12px]"
            style={{
              background: isDark ? "rgba(22,163,74,0.14)" : "#F0FDF4",
              borderBottom: isDark ? "1px solid rgba(74,222,128,0.25)" : "1px solid #BBF7D0",
            }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span className="font-semibold" style={{ color: isDark ? "#86EFAC" : "#15803D" }}>
                Bot 待审代码改动
              </span>
              <span className="truncate" style={{ color: "var(--ink-secondary)" }}>
                {relatedReviewDiff.botName}：{relatedReviewDiff.summary}
              </span>
              <span className="font-mono-code shrink-0 text-[11px]">
                <span style={{ color: "#16A34A" }}>+{relatedReviewDiff.additions}</span>{" "}
                <span style={{ color: "#DC2626" }}>-{relatedReviewDiff.deletions}</span>
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleResolveReviewDiff(relatedReviewDiff.id, "accepted")}
                className="rounded-md px-2 py-0.5 text-[11.5px] font-medium text-white cursor-pointer"
                style={{ background: "#16A34A" }}
              >
                接受
              </button>
              <button
                type="button"
                onClick={() => void handleResolveReviewDiff(relatedReviewDiff.id, "reverted")}
                className="rounded-md px-2 py-0.5 text-[11.5px] font-medium cursor-pointer"
                style={{
                  background: isDark ? "rgba(255,255,255,0.08)" : "#FFFFFF",
                  border: borderHairline,
                  color: "var(--ink-secondary)",
                }}
              >
                回滚
              </button>
            </div>
          </div>
        ) : null}

        {/* Main Code Editor or Unified Diff View */}
        {!activeTab ? (
          <div
            className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center"
            style={{ background: editorBg, color: "var(--ink-tertiary)" }}
          >
            <FileCode2 size={28} strokeWidth={1.4} className="opacity-45" />
            <div className="text-[13.5px] font-medium" style={{ color: "var(--ink-primary)" }}>
              选择或新建一个代码文件
            </div>
            <div className="text-[12px]">
              按 <code className="font-mono-code rounded bg-black/5 px-1.5 py-0.5">⌘P</code> 快速检索文件，按{" "}
              <code className="font-mono-code rounded bg-black/5 px-1.5 py-0.5">⌘`</code> 打开内置终端
            </div>
          </div>
        ) : viewMode === "code" ? (
          <div className="flex flex-1 min-h-0 flex-col overflow-hidden" style={{ background: editorBg }}>
            <div className="flex flex-1 min-h-0 overflow-auto">
              {/* Sticky Line-Number Gutter */}
              <div
                className="font-mono-code sticky left-0 z-[2] shrink-0 select-none py-3 text-right"
                style={{
                  minWidth: 50,
                  minHeight: "100%",
                  background: isDark ? "#131417" : "#FAFAFA",
                  borderRight: borderHairline,
                  color: "var(--ink-muted)",
                  fontSize: 12,
                  lineHeight: "20px",
                }}
              >
                {activeLines.map((_, idx) => {
                  const lineNo = idx + 1;
                  const isCurrentLine = lineNo === cursorPos.line;
                  return (
                    <div
                      key={idx}
                      onClick={() => {
                        setDocsSelectionLabel(`L${lineNo}-L${Math.min(activeLines.length, lineNo + 20)}`);
                      }}
                      className="cursor-pointer px-2.5"
                      style={{
                        height: 20,
                        color: isCurrentLine ? "var(--ink-primary)" : undefined,
                        fontWeight: isCurrentLine ? 600 : 400,
                      }}
                    >
                      {lineNo}
                    </div>
                  );
                })}
              </div>

              {/* Lock-Stepped Syntax-Highlighted Overlay Code Editor */}
              <div className="relative grid min-w-0 flex-1" style={{ minHeight: "100%" }}>
                {/* Active Line Subtle Highlight Band */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0"
                  style={{
                    top: 12 + (cursorPos.line - 1) * 20,
                    height: 20,
                    background: isDark ? "rgba(255,255,255,0.035)" : "rgba(15,23,42,0.03)",
                  }}
                />

                {/* Syntax Highlighted Underlay */}
                <pre
                  aria-hidden="true"
                  className="font-mono-code pointer-events-none m-0"
                  style={{
                    gridArea: "1 / 1",
                    padding: "12px 16px",
                    fontSize: 12.5,
                    lineHeight: "20px",
                    tabSize: 2,
                    whiteSpace: "pre",
                    wordWrap: "normal",
                    overflowWrap: "normal",
                    color: isDark ? "#E5E7EB" : "#111827",
                    minHeight: "100%",
                  }}
                >
                  {highlightedNodes}
                  {"\n"}
                </pre>

                {/* Transparent Native Textarea Overlay (zero caret drift) */}
                <textarea
                  ref={editorRef}
                  value={activeContent}
                  onChange={(e) => {
                    updateActiveTabContent(e.target.value);
                    syncEditorCursor(e.currentTarget);
                  }}
                  onKeyDown={handleEditorKeyDown}
                  onSelect={(e) => syncEditorCursor(e.currentTarget)}
                  onKeyUp={(e) => syncEditorCursor(e.currentTarget)}
                  onClick={(e) => syncEditorCursor(e.currentTarget)}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoComplete="off"
                  autoCorrect="off"
                  className="font-mono-code m-0 h-full w-full resize-none overflow-hidden border-0 bg-transparent outline-none"
                  style={{
                    gridArea: "1 / 1",
                    padding: "12px 16px",
                    fontSize: 12.5,
                    lineHeight: "20px",
                    tabSize: 2,
                    whiteSpace: "pre",
                    wordWrap: "normal",
                    overflowWrap: "normal",
                    color: "transparent",
                    caretColor: isDark ? "#F9FAFB" : "#111827",
                  }}
                />
              </div>
            </div>

            {/* Crisp IDE Status Bar (Ln X, Col Y · Language · Encoding) */}
            <div
              className="font-mono-code flex h-6 shrink-0 items-center justify-between px-3 text-[11px]"
              style={{
                background: panelBg,
                borderTop: borderHairline,
                color: "var(--ink-tertiary)",
              }}
            >
              <div className="flex items-center gap-3">
                <span>
                  Ln {cursorPos.line}, Col {cursorPos.col}
                </span>
                {cursorPos.selChars > 0 ? (
                  <span>
                    已选 {cursorPos.selChars} 字符 ({cursorPos.selLines} 行)
                  </span>
                ) : null}
              </div>
              <div className="flex items-center gap-3">
                <span>Spaces: 2</span>
                <span>UTF-8</span>
                <span style={{ color: "var(--ink-secondary)" }}>{detectLanguageLabel(activeTab.node.name)}</span>
              </div>
            </div>
          </div>
        ) : (
          /* Unified Git Diff View */
          <div className="font-mono-code flex-1 overflow-auto p-4 space-y-3" style={{ background: editorBg, fontSize: 12 }}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-primary)" }}>
                  Git Diff · {activeTab.node.relativePath}
                </span>
                {diffStats ? (
                  <span className="text-[11px]">
                    <span style={{ color: "#16A34A", fontWeight: 600 }}>+{diffStats.additions}</span>{" "}
                    <span style={{ color: "#DC2626", fontWeight: 600 }}>-{diffStats.deletions}</span>
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => void handleRefreshDiff()}
                className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] hover:bg-black/5 cursor-pointer"
                style={{ border: borderHairline, color: "var(--ink-secondary)" }}
              >
                <RefreshCw size={11.5} />
                <span>刷新 Diff</span>
              </button>
            </div>

            {effectiveDiff ? (
              <div
                className="overflow-x-auto rounded-[8px] py-1"
                style={{ background: panelBg, border: borderHairline }}
              >
                {renderUnifiedDiffLines(effectiveDiff, isDark)}
              </div>
            ) : relatedReviewDiff ? (
              <div className="rounded-[8px] p-3" style={{ background: panelBg, border: borderHairline }}>
                <div className="mb-2 flex items-center justify-between">
                  <span style={{ fontWeight: 600 }}>{relatedReviewDiff.summary}</span>
                  <span>
                    <span style={{ color: "#16A34A" }}>+{relatedReviewDiff.additions}</span>{" "}
                    <span style={{ color: "#DC2626" }}>-{relatedReviewDiff.deletions}</span>
                  </span>
                </div>
                <div className="rounded p-2" style={{ background: isDark ? "#101114" : "#FFFFFF" }}>
                  <div style={{ color: "#DC2626" }}>- {relatedReviewDiff.beforeText}</div>
                  <div className="mt-1" style={{ color: "#16A34A" }}>+ {relatedReviewDiff.afterText}</div>
                </div>
              </div>
            ) : (
              <div
                className="rounded-[8px] px-4 py-6 text-center text-[12.5px]"
                style={{ background: panelBg, border: borderHairline, color: "var(--ink-tertiary)" }}
              >
                当前文件与 Git HEAD 及磁盘内容一致，暂无行级差异。编辑并修改后可在此查看红/绿行级 Diff。
              </div>
            )}
          </div>
        )}

        {/* 3. Bottom Collapsible Integrated Terminal (⌘`) */}
        {terminalOpen ? (
          <div
            className="flex h-[210px] shrink-0 flex-col overflow-hidden"
            style={{
              background: isDark ? "#0D0E11" : "#FAFAFA",
              borderTop: isDark ? "1px solid rgba(255,255,255,0.12)" : "1px solid #D1D5DB",
            }}
          >
            {/* Terminal Header */}
            <div
              className="flex h-8 shrink-0 items-center justify-between gap-2 px-3"
              style={{ borderBottom: borderHairline }}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex shrink-0 items-center gap-1.5 text-[11.5px] font-semibold" style={{ color: "var(--ink-primary)" }}>
                  <Terminal size={12.5} />
                  <span>终端</span>
                </span>
                {activeFolder ? (
                  <span
                    className="font-mono-code truncate rounded px-1.5 py-0.5 text-[10.5px]"
                    style={{
                      background: isDark ? "rgba(255,255,255,0.06)" : "#EFEFEF",
                      color: "var(--ink-tertiary)",
                    }}
                  >
                    {activeFolder.rootPath}
                  </span>
                ) : null}
                {termRunning ? (
                  <span className="text-[11px] animate-pulse" style={{ color: "#2563EB" }}>
                    执行中…
                  </span>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  title="清空终端输出"
                  onClick={() => setTermEntries([])}
                  className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] hover:bg-black/5 cursor-pointer"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  <Trash2 size={11} />
                  <span>清空</span>
                </button>
                <button
                  type="button"
                  title="收起终端 (⌘`)"
                  onClick={() => setTerminalOpen(false)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-black/5 cursor-pointer"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  <X size={12.5} />
                </button>
              </div>
            </div>

            {/* Terminal Output Stream */}
            <div
              className="font-mono-code flex-1 overflow-y-auto px-3 py-2 space-y-2.5"
              style={{ fontSize: 11.5, lineHeight: 1.55 }}
            >
              {termEntries.length === 0 ? (
                <div className="flex flex-col gap-2 py-1" style={{ color: "var(--ink-muted)" }}>
                  <div>
                    $ ready in <span style={{ color: "var(--ink-secondary)" }}>{activeFolder?.rootPath ?? "workspace"}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {["git status -s", "ls -la", "pwd"].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => void handleRunTerminalCmd(preset)}
                        className="rounded px-2 py-0.5 text-[11px] hover:bg-black/5 cursor-pointer"
                        style={{
                          border: borderHairline,
                          background: isDark ? "rgba(255,255,255,0.04)" : "#FFFFFF",
                          color: "var(--ink-secondary)",
                        }}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                termEntries.map((ent) => (
                  <div key={ent.id} className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span style={{ color: "#16A34A", fontWeight: 600 }}>$</span>
                      <span style={{ color: "var(--ink-primary)", fontWeight: 600 }}>{ent.command}</span>
                      <span
                        className="rounded px-1 text-[10px]"
                        style={{
                          color:
                            ent.status === "failed"
                              ? "#DC2626"
                              : ent.status === "running"
                                ? "#2563EB"
                                : "var(--ink-muted)",
                        }}
                      >
                        [{ent.status === "running" ? "running" : ent.status === "failed" ? "failed" : "ok"}]
                      </span>
                    </div>
                    {ent.output ? (
                      <pre
                        className="m-0 whitespace-pre-wrap break-words pl-3.5"
                        style={{
                          color: ent.status === "failed" ? "#DC2626" : "var(--ink-secondary)",
                          fontSize: 11.5,
                        }}
                      >
                        {ent.output}
                      </pre>
                    ) : null}
                  </div>
                ))
              )}
              <div ref={termOutputEndRef} />
            </div>

            {/* Terminal Command Prompt Input */}
            <div
              className="flex h-8 shrink-0 items-center gap-2 px-3"
              style={{
                borderTop: borderHairline,
                background: isDark ? "#131418" : "#FFFFFF",
              }}
            >
              <span className="font-mono-code text-[12px] font-bold" style={{ color: "#16A34A" }}>
                ❯
              </span>
              <input
                ref={termInputRef}
                type="text"
                value={termCmd}
                onChange={(e) => setTermCmd(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleRunTerminalCmd();
                  } else if (e.key === "ArrowUp" && cmdHistory.length > 0) {
                    e.preventDefault();
                    const nextIdx = Math.min(cmdHistory.length - 1, historyIdx + 1);
                    setHistoryIdx(nextIdx);
                    setTermCmd(cmdHistory[nextIdx] ?? "");
                  } else if (e.key === "ArrowDown") {
                    e.preventDefault();
                    if (historyIdx <= 0) {
                      setHistoryIdx(-1);
                      setTermCmd("");
                    } else {
                      const nextIdx = historyIdx - 1;
                      setHistoryIdx(nextIdx);
                      setTermCmd(cmdHistory[nextIdx] ?? "");
                    }
                  }
                }}
                placeholder="输入 Shell 命令回车执行（支持 ↑↓ 历史，⌘` 收起）…"
                className="font-mono-code min-w-0 flex-1 border-0 bg-transparent text-[12px] outline-none"
                style={{ color: "var(--ink-primary)" }}
              />
              <button
                type="button"
                disabled={!termCmd.trim() || termRunning}
                onClick={() => void handleRunTerminalCmd()}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] font-medium cursor-pointer disabled:opacity-40"
                style={{
                  background: isDark ? "rgba(255,255,255,0.1)" : "#111827",
                  color: "#FFFFFF",
                }}
              >
                <Play size={10} />
                <span>运行</span>
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
