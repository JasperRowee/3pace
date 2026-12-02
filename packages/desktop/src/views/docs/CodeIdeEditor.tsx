import { Badge, Button, SegmentedControl } from "@3pace/ui";
import { Play, RefreshCw, Save, Terminal } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { useAppState, type SelectedLocalFile } from "../../state/AppStateContext.tsx";

interface FolderFilePayload {
  path?: string;
  content?: string;
  gitDiff?: string | null;
}

async function fetchFolderFileWithDiff(
  folderId: string,
  relativePath: string,
): Promise<{ content: string; gitDiff: string }> {
  const qs = new URLSearchParams({ path: relativePath });
  try {
    const res = await fetch(`/api/folders/${encodeURIComponent(folderId)}/file?${qs.toString()}`);
    if (res.ok) {
      const raw = await res.text();
      if (!raw) return { content: "", gitDiff: "" };
      try {
        const parsed = JSON.parse(raw) as FolderFilePayload | string;
        if (typeof parsed === "string") {
          return { content: parsed, gitDiff: "" };
        }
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

function renderUnifiedDiffLines(diffText: string) {
  const diffLines = diffText.replace(/\r\n/g, "\n").split("\n");
  return diffLines.map((line, idx) => {
    const isHunk = line.startsWith("@@");
    const isMeta =
      line.startsWith("diff --git") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ");
    const isAdd = !isMeta && line.startsWith("+");
    const isDel = !isMeta && line.startsWith("-");

    let color = "var(--ink-secondary)";
    let background = "transparent";
    let fontWeight = 400;

    if (isHunk) {
      color = "var(--ink-tertiary)";
      background = "var(--bg-subtle)";
      fontWeight = 600;
    } else if (isMeta) {
      color = "var(--ink-muted)";
    } else if (isAdd) {
      color = "var(--status-online)";
      background = "rgba(22, 163, 74, 0.1)";
    } else if (isDel) {
      color = "var(--status-danger)";
      background = "rgba(220, 38, 38, 0.1)";
    }

    return (
      <div
        key={idx}
        className="whitespace-pre px-2.5 py-0.5"
        style={{
          color,
          background,
          fontWeight,
          lineHeight: "19px",
          minHeight: 19,
        }}
      >
        {line || " "}
      </div>
    );
  });
}

export function CodeIdeEditor({ selected }: { selected: SelectedLocalFile }) {
  const { snapshot, setDocsSelectionLabel, refreshSnapshot } = useAppState();
  const [content, setContent] = useState("");
  const [originalContent, setOriginalContent] = useState("");
  const [gitDiff, setGitDiff] = useState("");
  const [viewMode, setViewMode] = useState<"code" | "diff">("code");
  const [terminalOpen, setTerminalOpen] = useState(true);
  const [cmd, setCmd] = useState("");
  const [saved, setSaved] = useState(false);

  const contentRef = useRef(content);
  contentRef.current = content;

  const loadFile = useCallback(async () => {
    const data = await fetchFolderFileWithDiff(selected.folderId, selected.node.relativePath);
    return data;
  }, [selected.folderId, selected.node.relativePath]);

  useEffect(() => {
    let cancelled = false;
    void loadFile().then(({ content: txt, gitDiff: diff }) => {
      if (!cancelled) {
        setContent(txt);
        setOriginalContent(txt);
        setGitDiff(diff);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [loadFile]);

  const lines = content.split("\n");
  const relatedDiff = snapshot.reviewDiffs.find(
    (d) => d.localFilePath?.endsWith(selected.node.name) || d.targetTitle.includes(selected.node.name),
  );

  const handleSave = useCallback(async () => {
    const current = contentRef.current;
    await desktopApi.saveFolderFile(selected.folderId, selected.node.relativePath, current);
    setOriginalContent(current);
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1400);
    const refreshed = await fetchFolderFileWithDiff(selected.folderId, selected.node.relativePath);
    setGitDiff(refreshed.gitDiff);
  }, [selected.folderId, selected.node.relativePath]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSave]);

  const handleRefreshDiff = async () => {
    const refreshed = await fetchFolderFileWithDiff(selected.folderId, selected.node.relativePath);
    setGitDiff(refreshed.gitDiff);
  };

  const handleRunCmd = async () => {
    if (!cmd.trim()) return;
    const toRun = cmd.trim();
    setCmd("");
    await desktopApi.execProcess({ command: toRun, title: toRun });
    await refreshSnapshot();
  };

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      {/* Monochrome Code IDE Toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5"
        style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="font-mono-code truncate" style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
            {selected.folderName} / {selected.node.relativePath}
          </span>
          {selected.node.gitStatus ? <Badge tone="warning" className="shrink-0">Git {selected.node.gitStatus}</Badge> : null}
          {content !== originalContent ? <Badge className="shrink-0">未保存修改</Badge> : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <SegmentedControl
            value={viewMode}
            onChange={setViewMode}
            options={[
              { value: "code", label: "代码编辑" },
              { value: "diff", label: "Diff" },
            ]}
          />
          <Button size="xs" variant="ghost" className="shrink-0 whitespace-nowrap" active={terminalOpen} onClick={() => setTerminalOpen((v) => !v)}>
            <Terminal size={12.5} /> 终端
          </Button>
          <Button size="xs" variant="primary" className="shrink-0 whitespace-nowrap" onClick={() => void handleSave()}>
            <Save size={12} /> {saved ? "已保存" : "保存 (⌘S)"}
          </Button>
        </div>
      </div>

      {/* Line-Numbered Monospace Editor or Diff View */}
      {viewMode === "code" ? (
        <div className="flex flex-1 min-h-0 overflow-auto" style={{ background: "var(--bg-canvas)" }}>
          <div
            className="font-mono-code select-none py-3 text-right"
            style={{
              width: 48,
              background: "var(--bg-panel)",
              borderRight: "0.5px solid var(--edge-hairline)",
              color: "var(--ink-muted)",
              fontSize: 12,
              lineHeight: "20px",
            }}
          >
            {lines.map((_, idx) => (
              <div
                key={idx}
                onClick={() => setDocsSelectionLabel(`L${idx + 1}-L${Math.min(lines.length, idx + 25)}`)}
                className="px-2 hover:text-[var(--ink-primary)] cursor-pointer"
              >
                {idx + 1}
              </div>
            ))}
          </div>

          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onSelect={(e) => {
              const t = e.currentTarget;
              if (t.selectionStart !== t.selectionEnd) {
                const s = content.slice(0, t.selectionStart).split("\n").length;
                const ed = content.slice(0, t.selectionEnd).split("\n").length;
                setDocsSelectionLabel(`L${s}-L${ed}`);
              }
            }}
            spellCheck={false}
            className="font-mono-code flex-1 resize-none border-0 p-3 outline-none"
            style={{
              background: "var(--bg-canvas)",
              color: "var(--ink-primary)",
              fontSize: 12.5,
              lineHeight: "20px",
              whiteSpace: "pre",
            }}
          />
        </div>
      ) : (
        <div className="font-mono-code flex-1 overflow-auto p-4 space-y-3" style={{ background: "var(--bg-canvas)", fontSize: 12 }}>
          <div className="flex items-center justify-between gap-2">
            <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-tertiary)" }}>
              Git Diff · {selected.node.relativePath}
            </span>
            <Button size="xs" variant="ghost" onClick={() => void handleRefreshDiff()}>
              <RefreshCw size={11.5} /> 刷新 Diff
            </Button>
          </div>

          {gitDiff.trim() ? (
            <div
              className="overflow-x-auto rounded-lg py-1.5"
              style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
            >
              {renderUnifiedDiffLines(gitDiff)}
            </div>
          ) : relatedDiff ? (
            <div className="tp-surface rounded-lg p-3">
              <div className="mb-2 flex items-center justify-between">
                <span style={{ fontWeight: 600 }}>{relatedDiff.summary}</span>
                <span>
                  <span style={{ color: "var(--status-online)" }}>+{relatedDiff.additions}</span>{" "}
                  <span style={{ color: "var(--status-danger)" }}>-{relatedDiff.deletions}</span>
                </span>
              </div>
              <div className="rounded p-2" style={{ background: "var(--bg-subtle)" }}>
                <div style={{ color: "var(--status-danger)" }}>- {relatedDiff.beforeText}</div>
                <div className="mt-1" style={{ color: "var(--status-online)" }}>
                  + {relatedDiff.afterText}
                </div>
              </div>
            </div>
          ) : (
            <div className="tp-surface rounded-lg p-3">
              <div style={{ color: "var(--ink-tertiary)", marginBottom: 8 }}>工作区改动对比</div>
              {content === originalContent ? (
                <div style={{ color: "var(--ink-secondary)" }}>当前文件与 Git HEAD / 磁盘一致，暂无未提交行级差异。</div>
              ) : (
                <>
                  <div style={{ color: "var(--status-danger)" }}>- 原始行数：{originalContent.split("\n").length}</div>
                  <div style={{ color: "var(--status-online)" }}>+ 当前行数：{lines.length}（按 ⌘S 保存后可查看 Git Diff）</div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* Collapsible Integrated Monochrome Terminal Drawer */}
      {terminalOpen ? (
        <div
          className="flex h-[176px] shrink-0 flex-col"
          style={{ background: "var(--bg-panel)", borderTop: "0.5px solid var(--edge-strong)" }}
        >
          <div
            className="flex items-center justify-between gap-2 px-3 py-1.5"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap" style={{ fontSize: 11.5, fontWeight: 600 }}>
              <Terminal size={12.5} /> 内置终端
            </span>
            <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
              <input
                type="text"
                value={cmd}
                onChange={(e) => setCmd(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleRunCmd();
                }}
                placeholder="输入命令回车执行…"
                className="font-mono-code min-w-0 flex-1 max-w-64 rounded px-2 py-0.5 outline-none"
                style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)", fontSize: 11 }}
              />
              <Button size="xs" variant="secondary" className="shrink-0 whitespace-nowrap" onClick={() => void handleRunCmd()}>
                <Play size={10.5} /> 执行
              </Button>
            </div>
          </div>
          <pre
            className="font-mono-code flex-1 overflow-y-auto px-3 py-2 whitespace-pre-wrap"
            style={{ margin: 0, fontSize: 11, color: "var(--ink-secondary)" }}
          >
            {snapshot.processes
              .flatMap((p) => [`$ ${p.command} [${p.status}]`, ...p.logs.slice(-4)])
              .join("\n") || "$ ready — workspace ~/workspace"}
          </pre>
        </div>
      ) : null}
    </div>
  );
}
