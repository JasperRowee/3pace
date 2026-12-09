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
  GitBranch,
  GitCompare,
  MessageSquarePlus,
  PanelLeft,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { desktopApi } from "../../lib/api.ts";
import { useAppState, type SelectedLocalFile } from "../../state/AppStateContext.tsx";
import { WorktreeArenaPanel } from "./WorktreeArenaPanel.tsx";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

interface FolderFilePayload {
  path?: string;
  content?: string;
  gitDiff?: string | null;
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

interface DiffLineComment {
  key: string;
  filePath: string;
  lineLabel: string;
  lineText: string;
  comment: string;
}

interface InlineConfirmAction {
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
}

const ANSI_SGR_RE = /\x1b\[[0-9;]*m/g;
const ANSI_OTHER_RE = /\x1b(?:\][^\x07]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;

function sanitizePtyChunk(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(ANSI_OTHER_RE, "")
    .replace(/\r/g, "");
}

function renderAnsiLine(text: string, isDark: boolean): ReactNode[] {
  const parts: ReactNode[] = [];
  let color: string | undefined;
  let bold = false;
  let lastIndex = 0;
  let key = 0;
  const colorMap: Record<number, string> = isDark
    ? {
        30: "#6B7280",
        31: "#F87171",
        32: "#4ADE80",
        33: "#FACC15",
        34: "#60A5FA", // tp-allow-color: ANSI blue
        35: "#C084FC",
        36: "#22D3EE",
        37: "#E5E7EB",
        90: "#9CA3AF",
        91: "#FCA5A5",
        92: "#86EFAC",
        93: "#FDE047",
        94: "#93C5FD", // tp-allow-color: ANSI bright blue
        95: "#D8B4FE",
        96: "#67E8F9",
        97: "#FFFFFF",
      }
    : {
        30: "#111827",
        31: "#DC2626",
        32: "#16A34A",
        33: "#CA8A04",
        34: "#2563EB", // tp-allow-color: ANSI blue
        35: "#9333EA",
        36: "#0891B2",
        37: "#4B5563",
        90: "#6B7280",
        91: "#EF4444",
        92: "#22C55E",
        93: "#EAB308",
        94: "#3B82F6", // tp-allow-color: ANSI bright blue
        95: "#A855F7",
        96: "#06B6D4",
        97: "#1F2937",
      };

  const re = new RegExp(ANSI_SGR_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > lastIndex) {
      const seg = text.slice(lastIndex, m.index);
      parts.push(
        color || bold ? (
          <span key={key++} style={{ color, fontWeight: bold ? 600 : undefined }}>
            {seg}
          </span>
        ) : (
          seg
        ),
      );
    }
    const codes = m[0]
      .slice(2, -1)
      .split(";")
      .map((s) => (s === "" ? 0 : Number.parseInt(s, 10)));
    for (const c of codes) {
      if (c === 0) {
        color = undefined;
        bold = false;
      } else if (c === 1) {
        bold = true;
      } else if (c === 22) {
        bold = false;
      } else if (c === 39) {
        color = undefined;
      } else if (colorMap[c]) {
        color = colorMap[c];
      }
    }
    lastIndex = m.index + m[0].length;
  }
  if (lastIndex < text.length) {
    const seg = text.slice(lastIndex);
    parts.push(
      color || bold ? (
        <span key={key++} style={{ color, fontWeight: bold ? 600 : undefined }}>
          {seg}
        </span>
      ) : (
        seg
      ),
    );
  }
  return parts;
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
  if (ext === "ts" || ext === "tsx") return <FileCode2 size={size} style={{ color: "var(--ink-secondary)" }} className="shrink-0" />;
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
    prop: isDark ? "#93C5FD" : "#1D4ED8", // tp-allow-color: syntax highlight palette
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

function renderUnifiedDiffLines(
  diffText: string,
  isDark: boolean,
  options?: {
    filePath: string;
    comments: Record<string, DiffLineComment>;
    editingKey: string | null;
    editingDraft: string;
    onStartComment: (key: string, lineLabel: string, lineText: string, existingComment?: string) => void;
    onChangeDraft: (val: string) => void;
    onSaveComment: (key: string, filePath: string, lineLabel: string, lineText: string) => void;
    onCancelComment: () => void;
    onDeleteComment: (key: string) => void;
  },
) {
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
      color = "var(--ink-primary)";
      background = isDark ? "color-mix(in srgb, var(--ink-primary) 14%, transparent)" : "var(--bg-raised)";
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

    const canAnnotate = Boolean(options && (isAdd || isDel));
    const lineLabel = isAdd ? `+L${rightNum || idx + 1}` : `-L${leftNum || idx + 1}`;
    const commentKey = options ? `${options.filePath}:${lineLabel}` : "";
    const existing = options ? options.comments[commentKey] : undefined;
    const isEditing = Boolean(options && options.editingKey === commentKey);

    return (
      <div key={idx}>
        <div
          onClick={() => {
            if (!canAnnotate || !options) return;
            options.onStartComment(commentKey, lineLabel, line, existing?.comment);
          }}
          title={canAnnotate ? "点击此行添加行级批注给 AI" : undefined}
          className={cn("group flex whitespace-pre", canAnnotate && "cursor-pointer hover:brightness-95")}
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
          {canAnnotate ? (
            <span
              className={cn(
                "shrink-0 items-center gap-1 px-2 text-[10px]",
                existing ? "inline-flex opacity-100" : "hidden group-hover:inline-flex opacity-75",
              )}
              style={{ color: "var(--ink-primary)" }}
            >
              <MessageSquarePlus size={11} />
              <span>{existing ? "已批注" : "批注"}</span>
            </span>
          ) : null}
        </div>

        {isEditing && options ? (
          <div
            className="flex flex-wrap items-center gap-2 px-3 py-2"
            style={{
              background: isDark ? "#171923" : "var(--bg-raised)",
              borderTop: isDark ? "1px solid color-mix(in srgb, var(--ink-primary) 28%, transparent)" : "1px solid var(--edge-strong)",
              borderBottom: isDark ? "1px solid color-mix(in srgb, var(--ink-primary) 28%, transparent)" : "1px solid var(--edge-strong)",
            }}
          >
            <span
              className="rounded px-1.5 py-0.5 text-[10.5px] font-semibold"
              style={{ background: "color-mix(in srgb, var(--ink-primary) 16%, transparent)", color: "var(--ink-primary)" }}
            >
              {lineLabel}
            </span>
            <input
              autoFocus
              type="text"
              value={options.editingDraft}
              onChange={(e) => options.onChangeDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  options.onSaveComment(commentKey, options.filePath, lineLabel, line);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  options.onCancelComment();
                }
              }}
              placeholder="输入对这一行的修改意见（回车保存，稍后可一键发给 AI）…"
              className="min-w-[200px] flex-1 rounded-[6px] px-2.5 py-1 text-[12px] outline-none"
              style={{
                background: isDark ? "#0F1117" : "#FFFFFF",
                border: "1px solid var(--ink-primary)",
                color: "var(--ink-primary)",
                fontFamily: "var(--font-sans, -apple-system, sans-serif)",
              }}
            />
            <button
              type="button"
              onClick={() => options.onSaveComment(commentKey, options.filePath, lineLabel, line)}
              className="inline-flex h-7 items-center gap-1 rounded-[6px] px-2.5 text-[11.5px] font-medium text-[var(--accent-ink)] cursor-pointer border-0"
              style={{ background: "var(--accent)" }}
            >
              <Check size={11.5} /> 保存批注
            </button>
            <button
              type="button"
              onClick={options.onCancelComment}
              className="inline-flex h-7 items-center rounded-[6px] px-2 text-[11.5px] cursor-pointer border-0 bg-transparent"
              style={{ color: "var(--ink-tertiary)" }}
            >
              取消
            </button>
          </div>
        ) : existing && options ? (
          <div
            className="flex items-center justify-between gap-2 px-4 py-1.5"
            style={{
              background: isDark ? "color-mix(in srgb, var(--ink-primary) 14%, transparent)" : "var(--bg-raised)",
              borderBottom: isDark ? "1px solid color-mix(in srgb, var(--ink-primary) 22%, transparent)" : "1px solid var(--edge-strong)",
              fontFamily: "var(--font-sans, -apple-system, sans-serif)",
            }}
          >
            <div className="flex min-w-0 items-center gap-2 text-[12px]">
              <span
                className="font-mono-code shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                style={{ background: "color-mix(in srgb, var(--ink-primary) 18%, transparent)", color: "var(--ink-primary)" }}
              >
                批注 {existing.lineLabel}
              </span>
              <span className="truncate" style={{ color: "var(--ink-primary)" }}>
                {existing.comment}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => options.onStartComment(commentKey, lineLabel, line, existing.comment)}
                className="rounded px-1.5 py-0.5 text-[11px] hover:bg-black/5 cursor-pointer border-0 bg-transparent"
                style={{ color: "var(--ink-secondary)" }}
              >
                编辑
              </button>
              <button
                type="button"
                onClick={() => options.onDeleteComment(commentKey)}
                className="rounded px-1.5 py-0.5 text-[11px] hover:bg-black/5 cursor-pointer border-0 bg-transparent"
                style={{ color: "var(--status-danger)" }}
              >
                删除
              </button>
            </div>
          </div>
        ) : null}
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
  const [viewMode, setViewMode] = useState<"code" | "diff" | "worktrees">("code");
  const [savedNotice, setSavedNotice] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [ideToast, setIdeToast] = useState<string | null>(null);
  const [inlineConfirm, setInlineConfirm] = useState<InlineConfirmAction | null>(null);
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

  // Line-Level Diff Annotations -> AI
  const [diffComments, setDiffComments] = useState<Record<string, DiffLineComment>>({});
  const [editingDiffCommentKey, setEditingDiffCommentKey] = useState<string | null>(null);
  const [diffCommentDraft, setDiffCommentDraft] = useState("");
  const [sendingDiffComments, setSendingDiffComments] = useState(false);

  // Integrated Stateful PTY Terminal Drawer
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [termCmd, setTermCmd] = useState("");
  const [ptySessionId, setPtySessionId] = useState<string | null>(null);
  const [ptyAlive, setPtyAlive] = useState(false);
  const [ptyExitCode, setPtyExitCode] = useState<number | null>(null);
  const [ptyConnecting, setPtyConnecting] = useState(false);
  const [ptyError, setPtyError] = useState<string | null>(null);
  const [ptyOutputLines, setPtyOutputLines] = useState<string[]>([]);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);
  const ptySeqRef = useRef(0);
  const ptySessionIdRef = useRef<string | null>(null);
  ptySessionIdRef.current = ptySessionId;
  const ptyCwdRef = useRef<string>("");

  const ideContainerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const newFileInputRef = useRef<HTMLInputElement | null>(null);
  const aiInputRef = useRef<HTMLInputElement | null>(null);
  const termInputRef = useRef<HTMLInputElement | null>(null);
  const termOutputEndRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setIdeToast(msg);
    window.setTimeout(() => {
      setIdeToast((curr) => (curr === msg ? null : curr));
    }, 2600);
  }, []);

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

  // Close a tab (warns on unsaved edits via inline confirm, keeps side effects outside setTabs updater)
  const performCloseTab = useCallback(
    (key: string) => {
      const currentTabs = tabsRef.current;
      const idx = currentTabs.findIndex((t) => t.key === key);
      if (idx === -1) return;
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

  const closeTab = useCallback(
    (key: string) => {
      const target = tabsRef.current.find((t) => t.key === key);
      if (!target) return;
      if (target.content !== target.originalContent) {
        setInlineConfirm({
          message: `文件「${target.node.name}」有未保存的改动，确定关闭并放弃修改吗？`,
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

  const performDeleteFile = useCallback(
    async (node: LocalFileNode) => {
      if (!activeFolder) return;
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

  const handleDeleteFile = useCallback(
    (node: LocalFileNode) => {
      if (!activeFolder) return;
      setInlineConfirm({
        message: `确定删除文件「${node.relativePath}」吗？此操作将直接从磁盘移除该文件。`,
        confirmLabel: "确认删除",
        danger: true,
        onConfirm: async () => {
          setInlineConfirm(null);
          await performDeleteFile(node);
        },
      });
    },
    [activeFolder, performDeleteFile],
  );

  const handleRefreshDiff = useCallback(async () => {
    const tab = activeTabRef.current;
    if (!tab) return;
    const refreshed = await fetchFolderFileWithDiff(tab.folderId, tab.node.relativePath);
    setTabs((prev) =>
      prev.map((t) => (t.key === tab.key ? { ...t, gitDiff: refreshed.gitDiff } : t)),
    );
  }, []);

  // Scoped IDE keyboard shortcuts: ⌘S, ⌘K, ⌘P, ⌘`
  // NEVER hijack when focus is inside another input/textarea/select/contentEditable or modal outside the IDE container
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const lower = e.key.toLowerCase();
      const isIdeShortcut =
        lower === "s" || lower === "k" || lower === "p" || e.key === "`" || e.code === "Backquote";
      if (!isIdeShortcut) return;

      const container = ideContainerRef.current;
      const targetEl = (e.target instanceof HTMLElement ? e.target : document.activeElement) as HTMLElement | null;
      const insideIde = Boolean(container && targetEl && container.contains(targetEl));

      if (!insideIde && targetEl) {
        const tag = targetEl.tagName;
        const isEditableOutside =
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          targetEl.isContentEditable ||
          Boolean(targetEl.closest("[contenteditable='true'], [role='dialog'], [aria-modal='true'], .tp-modal"));
        if (isEditableOutside) return;
      }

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
  const performCreateFile = async (cleaned: string) => {
    if (!activeFolder) return;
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

  // Tab 2-space indent & Shift+Tab unindent preserving native browser undo stack via execCommand
  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const val = el.value;

      if (start === end && !e.shiftKey) {
        let usedExec = false;
        try {
          usedExec = document.execCommand("insertText", false, "  ");
        } catch {
          usedExec = false;
        }
        if (usedExec) {
          updateActiveTabContent(el.value);
          syncEditorCursor(el);
          return;
        }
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
      const nextStart = Math.max(lineStart, start + firstDelta);
      const nextEnd = lineStart + rep.length;

      let usedExec = false;
      try {
        el.setSelectionRange(lineStart, lineEnd);
        usedExec = document.execCommand("insertText", false, rep);
      } catch {
        usedExec = false;
      }
      if (usedExec) {
        updateActiveTabContent(el.value);
        el.setSelectionRange(nextStart, nextEnd);
        syncEditorCursor(el);
        return;
      }

      const next = `${val.slice(0, lineStart)}${rep}${val.slice(lineEnd)}`;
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

  // --- Real Stateful PTY Terminal (/api/ide/terminal/sessions) ---
  const appendPtyText = useCallback((rawText: string) => {
    const cleaned = sanitizePtyChunk(rawText);
    if (!cleaned) return;
    setPtyOutputLines((prev) => {
      const next = [...prev];
      const pieces = cleaned.split("\n");
      if (next.length === 0) {
        next.push(...pieces);
      } else {
        next[next.length - 1] = `${next[next.length - 1] ?? ""}${pieces[0] ?? ""}`;
        for (let i = 1; i < pieces.length; i += 1) {
          next.push(pieces[i] ?? "");
        }
      }
      return next.length > 600 ? next.slice(-600) : next;
    });
    window.requestAnimationFrame(() => {
      termOutputEndRef.current?.scrollIntoView({ behavior: "auto" });
    });
  }, []);

  const startPtySession = useCallback(
    async (cwdOverride?: string) => {
      const targetCwd = cwdOverride ?? activeFolder?.rootPath ?? "";
      setPtyConnecting(true);
      setPtyError(null);
      setPtyExitCode(null);
      if (ptySessionIdRef.current) {
        const oldId = ptySessionIdRef.current;
        setPtySessionId(null);
        void desktopApi.closeIdeTerminalSession(oldId);
      }
      ptySeqRef.current = 0;
      ptyCwdRef.current = targetCwd;

      const res = await desktopApi.createIdeTerminalSession(targetCwd || undefined);
      setPtyConnecting(false);
      if (res.ok && res.session) {
        setPtySessionId(res.session.id);
        setPtyAlive(res.session.alive);
        setPtyOutputLines([
          `$ 终端已连接 (PTY ${res.session.id.slice(0, 8)}) · ${res.session.cwd || targetCwd || "workspace"}`,
          "",
        ]);
      } else {
        setPtyAlive(false);
        setPtyError(res.error || "无法启动本机 PTY 终端会话");
      }
    },
    [activeFolder?.rootPath],
  );

  // Auto-create PTY session when terminal drawer opens or active folder changes while open
  useEffect(() => {
    if (!terminalOpen) return;
    const desiredCwd = activeFolder?.rootPath ?? "";
    if (!ptySessionIdRef.current || (desiredCwd && ptyCwdRef.current && ptyCwdRef.current !== desiredCwd)) {
      void startPtySession(desiredCwd);
    }
  }, [terminalOpen, activeFolder?.rootPath, startPtySession]);

  // Poll PTY output every 350ms while terminal is open and session is active
  useEffect(() => {
    if (!terminalOpen || !ptySessionId) return;
    let cancelled = false;
    const poll = async () => {
      if (cancelled) return;
      const res = await desktopApi.pollIdeTerminalOutput(ptySessionId, ptySeqRef.current);
      if (cancelled) return;
      if (res.ok) {
        if (res.chunks.length > 0) {
          const combined = res.chunks.map((c) => c.data).join("");
          appendPtyText(combined);
        }
        if (res.latestSeq > ptySeqRef.current) {
          ptySeqRef.current = res.latestSeq;
        }
        setPtyAlive(res.alive);
        setPtyExitCode(res.exitCode);
      } else if (res.error) {
        setPtyAlive(false);
        setPtyError(res.error);
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 350);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [terminalOpen, ptySessionId, appendPtyText]);

  // Clean up PTY session on unmount
  useEffect(() => {
    return () => {
      if (ptySessionIdRef.current) {
        void desktopApi.closeIdeTerminalSession(ptySessionIdRef.current);
      }
    };
  }, []);

  const handleSendPtyCommand = async (overrideCmd?: string) => {
    const raw = (overrideCmd ?? termCmd).trim();
    if (!raw) return;
    setTermCmd("");
    setCmdHistory((prev) => [raw, ...prev.filter((c) => c !== raw)].slice(0, 40));
    setHistoryIdx(-1);

    let sid = ptySessionIdRef.current;
    if (!sid || !ptyAlive) {
      await startPtySession();
      sid = ptySessionIdRef.current;
    }
    if (!sid) return;
    const res = await desktopApi.writeIdeTerminal(sid, `${raw}\n`);
    if (!res.ok) {
      setPtyError(res.error || "发送命令失败");
    }
  };

  const handlePtyInterrupt = async () => {
    const sid = ptySessionIdRef.current;
    if (!sid) return;
    const res = await desktopApi.signalIdeTerminal(sid, "SIGINT");
    if (res.ok) {
      appendPtyText("^C\n");
    } else if (res.error) {
      setPtyError(res.error);
    }
  };

  // --- Send All Line-Level Diff Comments to AI ---
  const diffCommentList = useMemo(() => Object.values(diffComments), [diffComments]);

  const handleSendDiffCommentsToAi = async () => {
    if (diffCommentList.length === 0 || sendingDiffComments) return;
    setSendingDiffComments(true);
    try {
      const grouped = new Map<string, DiffLineComment[]>();
      for (const item of diffCommentList) {
        const arr = grouped.get(item.filePath) ?? [];
        arr.push(item);
        grouped.set(item.filePath, arr);
      }

      const sections: string[] = [
        `请根据以下 ${diffCommentList.length} 条行级 Diff 审查批注修改代码：`,
      ];
      for (const [filePath, items] of grouped.entries()) {
        sections.push(`\n### 文件：\`${filePath}\``);
        for (const it of items) {
          sections.push(`- **${it.lineLabel}**：${it.comment}\n  \`\`\`diff\n  ${it.lineText}\n  \`\`\``);
        }
      }
      const formattedPrompt = sections.join("\n");
      const tab = activeTabRef.current;
      const selLabel = `Diff 批注 (${diffCommentList.length} 处)`;

      if (onSummonAi) {
        onSummonAi(formattedPrompt, selLabel);
        setDiffComments({});
        setEditingDiffCommentKey(null);
        showToast(`已发送 ${diffCommentList.length} 条批注给 AI`);
        return;
      }

      const targetThreadId =
        docsAiThreadId ||
        snapshot.groups[0]?.threadId ||
        snapshot.bots[0]?.dmThreadId ||
        snapshot.threads[0]?.id ||
        "";

      if (targetThreadId) {
        setDocsSelectionLabel(selLabel);
        setCapsuleDetached(false);
        setDocsAiPanelOpen(true);
        await sendMessage(targetThreadId, formattedPrompt, tab
          ? {
              contextCapsule: {
                targetKind: "local_file",
                targetId: tab.node.absolutePath,
                title: tab.node.name,
                selectionLabel: selLabel,
              },
            }
          : undefined);
        setDiffComments({});
        setEditingDiffCommentKey(null);
        showToast(`已发送 ${diffCommentList.length} 条批注给 AI`);
      } else {
        try {
          await navigator.clipboard.writeText(formattedPrompt);
          showToast("未找到活跃 AI 对话，已将批注复制到剪贴板");
        } catch {
          showToast("未找到活跃 AI 对话，请先打开侧边 AI 面板");
        }
      }
    } finally {
      setSendingDiffComments(false);
    }
  };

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

  // Unsaved local diff + Git diff (ALWAYS show unsaved edits even when gitDiff exists)
  const unsavedDiff = useMemo(() => {
    if (!activeTab) return "";
    if (activeTab.content !== activeTab.originalContent) {
      return buildLocalLineDiff(activeTab.originalContent, activeTab.content);
    }
    return "";
  }, [activeTab]);

  const effectiveDiff = useMemo(() => {
    if (!activeTab) return "";
    if (unsavedDiff) return unsavedDiff;
    if (activeTab.gitDiff.trim()) return activeTab.gitDiff;
    return "";
  }, [activeTab, unsavedDiff]);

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
                border: "1px solid var(--ink-primary)",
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
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: "var(--accent)" }} title="未保存" />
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
    <div ref={ideContainerRef} className="flex flex-1 min-h-0 overflow-hidden" style={{ background: editorBg }}>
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
                background: isDark ? "var(--selection-bg)" : "var(--bg-raised)",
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
                    border: "1px solid var(--ink-primary)",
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
                      style={{ background: "var(--accent)" }}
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

            {/* Worktree Arena Toggle */}
            <button
              type="button"
              title="切换 Git Worktree 隔离分支竞技场"
              onClick={() => setViewMode((v) => (v === "worktrees" ? "code" : "worktrees"))}
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium transition-colors cursor-pointer",
                viewMode === "worktrees"
                  ? "bg-[var(--accent)] text-[var(--accent-ink)] border-0"
                  : isDark
                    ? "border border-white/12 bg-white/5 text-[#D1D5DB] hover:bg-white/10"
                    : "border border-[#E5E7EB] bg-white text-[#374151] hover:bg-[#F3F4F6]",
              )}
            >
              <GitBranch size={12} />
              <span>Worktrees</span>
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

            {/* Save Error / Toast Inline Notice */}
            {saveError ? (
              <span
                className="max-w-[200px] truncate rounded px-2 py-0.5 text-[11px]"
                style={{ background: "rgba(220,38,38,0.12)", color: "var(--status-danger)" }}
                title={saveError}
              >
                {saveError}
              </span>
            ) : ideToast ? (
              <span
                className="max-w-[220px] truncate rounded px-2 py-0.5 text-[11px] font-medium"
                style={{ background: "color-mix(in srgb, var(--ink-primary) 14%, transparent)", color: "var(--ink-primary)" }}
                title={ideToast}
              >
                {ideToast}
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
              borderBottom: "0.5px solid var(--edge-strong)",
            }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="font-mono-code inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold"
                style={{
                  background: isDark ? "color-mix(in srgb, var(--ink-primary) 20%, transparent)" : "var(--bg-raised)",
                  color: isDark ? "var(--ink-primary)" : "#3730A3",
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

        {/* Inline Confirmation Banner (replaces window.confirm) */}
        {inlineConfirm ? (
          <div
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12px]"
            style={{
              background: inlineConfirm.danger
                ? isDark
                  ? "rgba(220,38,38,0.14)"
                  : "#FEF2F2"
                : isDark
                  ? "color-mix(in srgb, var(--ink-primary) 14%, transparent)"
                  : "var(--bg-raised)",
              borderBottom: borderHairline,
            }}
          >
            <span style={{ color: "var(--ink-primary)" }}>{inlineConfirm.message}</span>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => void inlineConfirm.onConfirm()}
                className="rounded-md px-2.5 py-1 text-[11.5px] font-medium text-white cursor-pointer border-0"
                style={{ background: inlineConfirm.danger ? "#DC2626" : "var(--ink-primary)" }}
              >
                {inlineConfirm.confirmLabel}
              </button>
              <button
                type="button"
                onClick={() => setInlineConfirm(null)}
                className="rounded-md px-2 py-1 text-[11.5px] cursor-pointer border-0 bg-transparent"
                style={{ color: "var(--ink-secondary)" }}
              >
                取消
              </button>
            </div>
          </div>
        ) : null}

        {/* Main Code Editor, Unified Diff View, or Worktree Arena */}
        {viewMode === "worktrees" ? (
          <WorktreeArenaPanel
            repoPath={activeFolder?.rootPath ?? ""}
            isDark={isDark}
            onClose={() => setViewMode("code")}
            onMerged={() => {
              void refreshTree();
              void handleRefreshDiff();
              showToast("已刷新工作区文件与 Diff");
            }}
          />
        ) : !activeTab ? (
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
          /* Unified Git Diff View + Line-Level Annotations -> AI */
          <div className="relative flex flex-1 min-h-0 flex-col overflow-hidden" style={{ background: editorBg }}>
            <div className="font-mono-code flex-1 overflow-auto p-4 pb-20 space-y-3" style={{ fontSize: 12 }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-primary)" }}>
                    Git Diff · {activeTab.node.relativePath}
                  </span>
                  {unsavedDiff ? (
                    <span
                      className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                      style={{
                        background: "color-mix(in srgb, var(--ink-primary) 14%, transparent)",
                        color: "var(--ink-primary)",
                      }}
                    >
                      含未保存本地改动
                    </span>
                  ) : null}
                  {diffStats ? (
                    <span className="text-[11px]">
                      <span style={{ color: "#16A34A", fontWeight: 600 }}>+{diffStats.additions}</span>{" "}
                      <span style={{ color: "#DC2626", fontWeight: 600 }}>-{diffStats.deletions}</span>
                    </span>
                  ) : null}
                  <span className="text-[11px]" style={{ color: "var(--ink-muted)" }}>
                    点击任意 +/- 行添加行级批注
                  </span>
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

              {unsavedDiff ? (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold" style={{ color: "var(--ink-primary)" }}>
                    未保存本地改动（尚未写入磁盘）
                  </div>
                  <div
                    className="overflow-x-auto rounded-[8px] py-1"
                    style={{ background: panelBg, border: borderHairline }}
                  >
                    {renderUnifiedDiffLines(unsavedDiff, isDark, {
                      filePath: activeTab.node.relativePath,
                      comments: diffComments,
                      editingKey: editingDiffCommentKey,
                      editingDraft: diffCommentDraft,
                      onStartComment: (key, _lineLabel, _lineText, existingComment) => {
                        setEditingDiffCommentKey(key);
                        setDiffCommentDraft(existingComment ?? "");
                      },
                      onChangeDraft: setDiffCommentDraft,
                      onSaveComment: (key, filePath, lineLabel, lineText) => {
                        const trimmed = diffCommentDraft.trim();
                        if (!trimmed) {
                          setEditingDiffCommentKey(null);
                          return;
                        }
                        setDiffComments((prev) => ({
                          ...prev,
                          [key]: { key, filePath, lineLabel, lineText, comment: trimmed },
                        }));
                        setEditingDiffCommentKey(null);
                        setDiffCommentDraft("");
                      },
                      onCancelComment: () => {
                        setEditingDiffCommentKey(null);
                        setDiffCommentDraft("");
                      },
                      onDeleteComment: (key) => {
                        setDiffComments((prev) => {
                          const next = { ...prev };
                          delete next[key];
                          return next;
                        });
                      },
                    })}
                  </div>
                </div>
              ) : null}

              {activeTab.gitDiff.trim() ? (
                <div className="space-y-1.5">
                  {unsavedDiff ? (
                    <div className="text-[11px] font-semibold" style={{ color: "var(--ink-secondary)" }}>
                      Git HEAD 磁盘差异
                    </div>
                  ) : null}
                  <div
                    className="overflow-x-auto rounded-[8px] py-1"
                    style={{ background: panelBg, border: borderHairline }}
                  >
                    {renderUnifiedDiffLines(activeTab.gitDiff, isDark, {
                      filePath: activeTab.node.relativePath,
                      comments: diffComments,
                      editingKey: editingDiffCommentKey,
                      editingDraft: diffCommentDraft,
                      onStartComment: (key, _lineLabel, _lineText, existingComment) => {
                        setEditingDiffCommentKey(key);
                        setDiffCommentDraft(existingComment ?? "");
                      },
                      onChangeDraft: setDiffCommentDraft,
                      onSaveComment: (key, filePath, lineLabel, lineText) => {
                        const trimmed = diffCommentDraft.trim();
                        if (!trimmed) {
                          setEditingDiffCommentKey(null);
                          return;
                        }
                        setDiffComments((prev) => ({
                          ...prev,
                          [key]: { key, filePath, lineLabel, lineText, comment: trimmed },
                        }));
                        setEditingDiffCommentKey(null);
                        setDiffCommentDraft("");
                      },
                      onCancelComment: () => {
                        setEditingDiffCommentKey(null);
                        setDiffCommentDraft("");
                      },
                      onDeleteComment: (key) => {
                        setDiffComments((prev) => {
                          const next = { ...prev };
                          delete next[key];
                          return next;
                        });
                      },
                    })}
                  </div>
                </div>
              ) : null}

              {!unsavedDiff && !activeTab.gitDiff.trim() ? (
                relatedReviewDiff ? (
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
                )
              ) : null}
            </div>

            {/* Floating Bar: 已批注 N 处 · 一键发给 AI 修改 */}
            {diffCommentList.length > 0 ? (
              <div
                className="absolute right-5 bottom-4 z-20 flex items-center gap-2 rounded-full px-3.5 py-2 shadow-lg"
                style={{
                  background: isDark ? "#1E293B" : "#111827",
                  color: "#FFFFFF",
                  border: "1px solid rgba(255,255,255,0.14)",
                }}
              >
                <span className="text-[12px] font-medium">
                  已批注 <strong className="tp-tabular">{diffCommentList.length}</strong> 处
                </span>
                <button
                  type="button"
                  disabled={sendingDiffComments}
                  onClick={() => void handleSendDiffCommentsToAi()}
                  className="inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold text-[var(--accent-ink)] cursor-pointer border-0 disabled:opacity-50"
                  style={{ background: "var(--accent)" }}
                >
                  <Send size={11.5} />
                  <span>{sendingDiffComments ? "发送中…" : "一键发给 AI 修改"}</span>
                </button>
                <button
                  type="button"
                  title="清空全部批注"
                  onClick={() => {
                    setDiffComments({});
                    setEditingDiffCommentKey(null);
                  }}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full border-0 bg-transparent text-white/70 hover:bg-white/10 hover:text-white cursor-pointer"
                >
                  <X size={12} />
                </button>
              </div>
            ) : null}
          </div>
        )}

        {/* 3. Bottom Collapsible Real Stateful PTY Terminal (⌘`) */}
        {terminalOpen ? (
          <div
            className="flex h-[226px] shrink-0 flex-col overflow-hidden"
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
                  <span>PTY 终端</span>
                </span>
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{
                    background: ptyConnecting ? "#F59E0B" : ptyAlive ? "#10B981" : "#DC2626",
                  }}
                  title={ptyAlive ? "终端会话运行中" : "终端已退出"}
                />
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
                {ptyConnecting ? (
                  <span className="text-[11px] animate-pulse" style={{ color: "var(--ink-primary)" }}>
                    连接中…
                  </span>
                ) : !ptyAlive && ptyExitCode !== null ? (
                  <span className="text-[11px]" style={{ color: "var(--status-danger)" }}>
                    已退出 (code {ptyExitCode})
                  </span>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={!ptySessionId || !ptyAlive}
                  title="发送 SIGINT (Ctrl+C) 停止当前命令"
                  onClick={() => void handlePtyInterrupt()}
                  className="inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium cursor-pointer disabled:opacity-40 border-0"
                  style={{
                    background: isDark ? "rgba(239,68,68,0.18)" : "#FEE2E2",
                    color: isDark ? "#FCA5A5" : "#B91C1C",
                  }}
                >
                  <Square size={9.5} />
                  <span>Ctrl+C 停止</span>
                </button>
                <button
                  type="button"
                  disabled={ptyConnecting}
                  title="重启终端会话"
                  onClick={() => void startPtySession()}
                  className="inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] hover:bg-black/5 cursor-pointer disabled:opacity-45 border-0 bg-transparent"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  <RotateCcw size={11} />
                  <span>重启终端</span>
                </button>
                <button
                  type="button"
                  title="清空终端显示"
                  onClick={() => setPtyOutputLines([])}
                  className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] hover:bg-black/5 cursor-pointer border-0 bg-transparent"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  <Trash2 size={11} />
                  <span>清空</span>
                </button>
                <button
                  type="button"
                  title="收起终端 (⌘`)"
                  onClick={() => setTerminalOpen(false)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-black/5 cursor-pointer border-0 bg-transparent"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  <X size={12.5} />
                </button>
              </div>
            </div>

            {/* Terminal Output Stream */}
            <div
              className="font-mono-code flex-1 overflow-y-auto px-3 py-2"
              style={{ fontSize: 11.5, lineHeight: 1.55 }}
            >
              {ptyError ? (
                <div
                  className="mb-2 flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-[11.5px]"
                  style={{ background: "rgba(220,38,38,0.12)", color: "var(--status-danger)" }}
                >
                  <span>{ptyError}</span>
                  <button
                    type="button"
                    onClick={() => void startPtySession()}
                    className="rounded px-2 py-0.5 text-[11px] font-medium text-white cursor-pointer border-0"
                    style={{ background: "#DC2626" }}
                  >
                    重试连接
                  </button>
                </div>
              ) : null}

              {ptyOutputLines.length === 0 ? (
                <div className="flex flex-col gap-2 py-1" style={{ color: "var(--ink-muted)" }}>
                  <div>
                    $ stateful PTY ready in <span style={{ color: "var(--ink-secondary)" }}>{activeFolder?.rootPath ?? "workspace"}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {["git status -s", "ls -la", "pwd"].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => void handleSendPtyCommand(preset)}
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
                <div className="whitespace-pre-wrap break-words" style={{ color: isDark ? "#E5E7EB" : "#1F2937" }}>
                  {ptyOutputLines.map((line, idx) => (
                    <div key={idx} style={{ minHeight: "1.35em" }}>
                      {renderAnsiLine(line, isDark)}
                    </div>
                  ))}
                </div>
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
                    void handleSendPtyCommand();
                  } else if (e.ctrlKey && e.key.toLowerCase() === "c" && !termCmd) {
                    e.preventDefault();
                    void handlePtyInterrupt();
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
                placeholder="输入 Shell 命令回车执行（有状态 PTY：支持 cd、环境变量、↑↓ 历史、Ctrl+C）…"
                className="font-mono-code min-w-0 flex-1 border-0 bg-transparent text-[12px] outline-none"
                style={{ color: "var(--ink-primary)" }}
              />
              <button
                type="button"
                disabled={!termCmd.trim() || ptyConnecting}
                onClick={() => void handleSendPtyCommand()}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] font-medium cursor-pointer disabled:opacity-40 border-0"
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
