import { cn } from "@3pace/ui";
import {
  Check,
  GitBranch,
  GitCompare,
  GitMerge,
  Columns3,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { desktopApi, type WorktreeItemClient } from "../../lib/api.ts";
import { ArenaDiffView } from "./code/arena/ArenaDiffView.tsx";

export interface WorktreeArenaPanelProps {
  repoPath: string;
  isDark: boolean;
  onClose?: () => void;
  onMerged?: () => void;
}

export function WorktreeArenaPanel({
  repoPath,
  isDark,
  onClose,
  onMerged,
}: WorktreeArenaPanelProps) {
  const [worktrees, setWorktrees] = useState<WorktreeItemClient[]>([]);
  const [loading, setLoading] = useState(false);
  const [allocating, setAllocating] = useState(false);
  const [creatingOpen, setCreatingOpen] = useState(false);
  const [labelDraft, setLabelDraft] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffStatus, setDiffStatus] = useState("");
  const [diffText, setDiffText] = useState("");
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<{
    id: string;
    action: "merge" | "remove";
    branchName: string;
  } | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const [compareMode, setCompareMode] = useState(false);
  const [compareDiffs, setCompareDiffs] = useState<Record<string, { loading: boolean; diff: string; error?: string }>>({});

  // Swiss monochrome tokens (light/dark handled by tokens.css)
  void isDark;
  const borderHairline = "0.5px solid var(--edge-hairline)";
  const panelBg = "var(--bg-panel)";
  const cardBg = "var(--bg-canvas)";

  const showNotice = useCallback((tone: "ok" | "err", text: string) => {
    setNotice({ tone, text });
    window.setTimeout(() => {
      setNotice((curr) => (curr?.text === text ? null : curr));
    }, 3600);
  }, []);

  const refreshList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await desktopApi.listWorktrees();
      if (res.ok) {
        setWorktrees(res.worktrees);
      } else if (res.error) {
        showNotice("err", res.error);
      }
    } finally {
      setLoading(false);
    }
  }, [showNotice]);

  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  const normalizedRepo = repoPath.replace(/\/+$/, "");
  const scopedWorktrees = useMemo(() => {
    if (!normalizedRepo) return worktrees;
    const matching = worktrees.filter(
      (w) => (w.repoPath || "").replace(/\/+$/, "") === normalizedRepo,
    );
    return matching.length > 0 ? matching : worktrees;
  }, [worktrees, normalizedRepo]);

  const selectedWt = useMemo(
    () => scopedWorktrees.find((w) => w.id === selectedId) ?? scopedWorktrees[0] ?? null,
    [scopedWorktrees, selectedId],
  );

  const loadDiff = useCallback(async (wtId: string) => {
    setDiffLoading(true);
    setDiffStatus("");
    setDiffText("");
    try {
      const res = await desktopApi.getWorktreeDiff(wtId);
      if (res.ok) {
        setDiffStatus(res.status || "");
        setDiffText(res.diff || "");
      } else {
        setDiffText("");
        setDiffStatus(res.error || "无法读取该 Worktree Diff");
      }
    } finally {
      setDiffLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedWt?.id) {
      void loadDiff(selectedWt.id);
    } else {
      setDiffStatus("");
      setDiffText("");
    }
  }, [selectedWt?.id, loadDiff]);

  // Side-by-side multi-bot compare: one read-only diff column per isolated branch
  useEffect(() => {
    if (!compareMode) return;
    let cancelled = false;
    for (const wt of scopedWorktrees) {
      setCompareDiffs((prev) => ({ ...prev, [wt.id]: { loading: true, diff: prev[wt.id]?.diff ?? "" } }));
      void desktopApi.getWorktreeDiff(wt.id).then((res) => {
        if (cancelled) return;
        setCompareDiffs((prev) => ({
          ...prev,
          [wt.id]: res.ok ? { loading: false, diff: res.diff || "" } : { loading: false, diff: "", error: res.error || "无法读取 Diff" },
        }));
      });
    }
    return () => {
      cancelled = true;
    };
  }, [compareMode, scopedWorktrees]);

  const handleAllocate = async () => {
    if (!normalizedRepo) {
      showNotice("err", "请先挂载一个本地 Git 仓库目录");
      return;
    }
    setAllocating(true);
    try {
      const label = labelDraft.trim() || `arena-${scopedWorktrees.length + 1}`;
      const res = await desktopApi.allocateWorktree({
        repoPath: normalizedRepo,
        taskId: `ide-${Date.now()}`,
        label,
      });
      if (res.ok && res.worktree) {
        setLabelDraft("");
        setCreatingOpen(false);
        setSelectedId(res.worktree.id);
        showNotice("ok", `已创建隔离分支 ${res.worktree.branchName}`);
        await refreshList();
      } else {
        showNotice("err", res.error || "创建 Worktree 失败（请确认目录为有效 Git 仓库）");
      }
    } finally {
      setAllocating(false);
    }
  };

  const handleMerge = async (wt: WorktreeItemClient) => {
    setBusyActionId(wt.id);
    setConfirmState(null);
    try {
      const res = await desktopApi.mergeWorktree(wt.id, `merge ${wt.branchName} from Worktree Arena`);
      if (res.ok && res.merged) {
        showNotice("ok", `已将分支 ${wt.branchName} 合并回主工作区`);
        onMerged?.();
        await refreshList();
        if (selectedWt?.id === wt.id) {
          void loadDiff(wt.id);
        }
      } else if (res.conflict) {
        showNotice("err", `合并存在冲突：${res.error || "请先在终端或编辑器中解决冲突"}`);
      } else {
        showNotice("err", res.error || "合并分支失败");
      }
    } finally {
      setBusyActionId(null);
    }
  };

  const handleRemove = async (wt: WorktreeItemClient) => {
    setBusyActionId(wt.id);
    setConfirmState(null);
    try {
      const res = await desktopApi.removeWorktree(wt.id);
      if (res.ok) {
        showNotice("ok", `已清理隔离分支 ${wt.branchName}`);
        if (selectedId === wt.id) setSelectedId(null);
        await refreshList();
      } else {
        showNotice("err", res.error || "清理分支失败");
      }
    } finally {
      setBusyActionId(null);
    }
  };

  return (
    <div
      className="flex flex-1 min-h-0 flex-col overflow-hidden"
      style={{ background: cardBg }}
    >
      {/* Top Bar */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2"
        style={{ background: panelBg, borderBottom: borderHairline }}
      >
        <div className="flex items-center gap-2">
          <GitBranch size={14} style={{ color: "var(--ink-primary)" }} />
          <span className="text-[12.5px] font-semibold" style={{ color: "var(--ink-primary)" }}>
            Worktree 隔离分支竞技场
          </span>
          <span
            className="tp-tabular rounded-full px-2 py-0.5 text-[10.5px] font-medium"
            style={{
              background: "var(--bg-subtle)",
              color: "var(--ink-secondary)",
            }}
          >
            {scopedWorktrees.length} 个分支
          </span>
          {notice ? (
            <span
              className="rounded-full px-2.5 py-0.5 text-[11px] font-medium"
              style={{
                background:
                  "var(--bg-subtle)",
                color: notice.tone === "ok" ? "var(--status-online)" : "var(--status-danger)",
              }}
            >
              {notice.text}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={allocating || !normalizedRepo}
            onClick={() => setCreatingOpen((v) => !v)}
            className="inline-flex h-7 items-center gap-1 rounded-[7px] px-2.5 text-[11.5px] font-medium text-[var(--accent-ink)] cursor-pointer disabled:opacity-45 border-0"
            style={{ background: "var(--accent)" }}
          >
            <Plus size={12} />
            <span>新建隔离分支 Worktree</span>
          </button>
          <button
            type="button"
            data-testid="arena-compare-toggle"
            disabled={scopedWorktrees.length < 2}
            onClick={() => setCompareMode((v) => !v)}
            title="并排对比所有 Bot 分支的 Diff"
            className="tp-press inline-flex h-7 items-center gap-1 rounded-[7px] px-2.5 text-[11.5px] font-medium cursor-pointer disabled:opacity-45"
            style={{
              background: compareMode ? "var(--bg-raised)" : "var(--bg-elevated)",
              border: "0.5px solid var(--edge-strong)",
              color: compareMode ? "var(--ink-primary)" : "var(--ink-secondary)",
            }}
          >
            <Columns3 size={12} />
            <span>{compareMode ? "退出对比" : "并排对比"}</span>
          </button>
          <button
            type="button"
            title="刷新 Worktree 列表"
            onClick={() => void refreshList()}
            className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] hover:bg-black/5 cursor-pointer border-0 bg-transparent"
            style={{ color: "var(--ink-secondary)" }}
          >
            <RefreshCw size={12.5} className={loading ? "animate-spin" : undefined} />
          </button>
          {onClose ? (
            <button
              type="button"
              title="关闭 Worktree 面板"
              onClick={onClose}
              className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] hover:bg-black/5 cursor-pointer border-0 bg-transparent"
              style={{ color: "var(--ink-tertiary)" }}
            >
              <X size={13} />
            </button>
          ) : null}
        </div>
      </div>

      {/* Inline Allocate Form */}
      {creatingOpen ? (
        <div
          className="flex shrink-0 flex-wrap items-center gap-2 px-4 py-2.5"
          style={{
            background: isDark ? "var(--selection-bg)" : "var(--bg-raised)",
            borderBottom: borderHairline,
          }}
        >
          <span className="text-[11.5px] font-medium" style={{ color: "var(--ink-secondary)" }}>
            新隔离分支标签：
          </span>
          <input
            autoFocus
            type="text"
            value={labelDraft}
            onChange={(e) => setLabelDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleAllocate();
              } else if (e.key === "Escape") {
                setCreatingOpen(false);
              }
            }}
            placeholder="例如：perf-refactor 或 ui-v2（留空自动命名）"
            className="font-mono-code h-7 min-w-[220px] flex-1 rounded-[7px] px-2.5 text-[12px] outline-none"
            style={{
              background: cardBg,
              border: "1px solid var(--ink-primary)",
              color: "var(--ink-primary)",
            }}
          />
          <button
            type="button"
            disabled={allocating}
            onClick={() => void handleAllocate()}
            className="inline-flex h-7 items-center gap-1 rounded-[7px] px-3 text-[11.5px] font-medium text-white cursor-pointer disabled:opacity-50 border-0"
            style={{ background: "var(--accent)", color: "var(--accent-ink)" }}
          >
            {allocating ? <Loader2 size={11.5} className="animate-spin" /> : <Check size={11.5} />}
            <span>{allocating ? "分配中…" : "确认创建"}</span>
          </button>
          <button
            type="button"
            onClick={() => setCreatingOpen(false)}
            className="inline-flex h-7 items-center rounded-[7px] px-2 text-[11.5px] cursor-pointer border-0 bg-transparent"
            style={{ color: "var(--ink-tertiary)" }}
          >
            取消
          </button>
        </div>
      ) : null}

      {/* Inline Confirm Banner */}
      {confirmState ? (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2 text-[12px]"
          style={{
            background:
              confirmState.action === "merge"
                ? "var(--bg-raised)"
                : "var(--bg-subtle)",
            borderBottom: borderHairline,
          }}
        >
          <span style={{ color: "var(--ink-primary)" }}>
            {confirmState.action === "merge"
              ? `确认将隔离分支「${confirmState.branchName}」的改动一键合并到当前主分支？`
              : `确认清理并删除隔离分支「${confirmState.branchName}」及其临时工作目录？`}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                const wt = scopedWorktrees.find((w) => w.id === confirmState.id);
                if (!wt) return;
                if (confirmState.action === "merge") void handleMerge(wt);
                else void handleRemove(wt);
              }}
              className="rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium text-white cursor-pointer border-0"
              style={{ background: confirmState.action === "merge" ? "var(--accent)" : "var(--status-danger)", color: confirmState.action === "merge" ? "var(--accent-ink)" : "var(--bg-canvas)" }}
            >
              {confirmState.action === "merge" ? "确认合并" : "确认清理"}
            </button>
            <button
              type="button"
              onClick={() => setConfirmState(null)}
              className="rounded-[6px] px-2 py-1 text-[11.5px] cursor-pointer border-0 bg-transparent"
              style={{ color: "var(--ink-secondary)" }}
            >
              取消
            </button>
          </div>
        </div>
      ) : null}

      {/* Side-by-side compare: one read-only diff column per bot branch */}
      {compareMode ? (
        <div className="flex flex-1 min-h-0 overflow-x-auto" data-testid="arena-compare">
          {scopedWorktrees.map((wt) => {
            const entry = compareDiffs[wt.id];
            return (
              <div
                key={wt.id}
                data-testid="arena-compare-column"
                className="flex min-w-[320px] flex-1 flex-col overflow-hidden"
                style={{ borderRight: borderHairline }}
              >
                <div
                  className="flex h-8 shrink-0 items-center justify-between gap-2 px-3"
                  style={{ background: panelBg, borderBottom: borderHairline }}
                >
                  <span className="font-mono-code truncate text-[11.5px] font-semibold" style={{ color: "var(--ink-primary)" }}>
                    {wt.branchName}
                  </span>
                  {wt.label ? (
                    <span className="shrink-0 text-[10.5px]" style={{ color: "var(--ink-tertiary)" }}>
                      {wt.label}
                    </span>
                  ) : null}
                </div>
                {entry?.loading && !entry.diff ? (
                  <div className="flex flex-1 items-center justify-center gap-2 text-[12px]" style={{ color: "var(--ink-muted)" }}>
                    <Loader2 size={13} className="animate-spin" />
                    读取 Diff…
                  </div>
                ) : entry?.error ? (
                  <div className="p-4 text-[12px]" style={{ color: "var(--status-danger)" }}>{entry.error}</div>
                ) : entry?.diff.trim() ? (
                  <ArenaDiffView diff={entry.diff} />
                ) : (
                  <div className="p-4 text-[12px]" style={{ color: "var(--ink-muted)" }}>该分支暂无代码差异</div>
                )}
              </div>
            );
          })}
        </div>
      ) : null}

      {/* Main Split: Left Worktree List | Right Live Diff */}
      <div className="flex flex-1 min-h-0 overflow-hidden" style={{ display: compareMode ? "none" : undefined }}>
        {/* Left List */}
        <div
          className="flex w-[276px] shrink-0 flex-col overflow-y-auto p-2.5 gap-2"
          style={{ background: panelBg, borderRight: borderHairline }}
        >
          {scopedWorktrees.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-3 py-8 text-center">
              <GitBranch size={22} strokeWidth={1.5} className="opacity-40" />
              <div className="text-[12.5px] font-medium" style={{ color: "var(--ink-primary)" }}>
                暂无隔离分支 Worktree
              </div>
              <div className="text-[11.5px] leading-relaxed" style={{ color: "var(--ink-muted)" }}>
                点击上方「新建隔离分支 Worktree」，让多个 AI 方案在独立分支并行修改，对比 Diff 后一键合并胜出分支。
              </div>
            </div>
          ) : (
            scopedWorktrees.map((wt) => {
              const active = selectedWt?.id === wt.id;
              const isBusy = busyActionId === wt.id;
              return (
                <div
                  key={wt.id}
                  onClick={() => setSelectedId(wt.id)}
                  className={cn(
                    "flex flex-col gap-2 rounded-[10px] p-2.5 transition-colors cursor-pointer",
                  )}
                  style={{
                    background: active ? cardBg : "transparent",
                    border: active
                      ? "1px solid var(--ink-primary)"
                      : borderHairline,
                  }}
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ background: wt.exists === false ? "var(--status-danger)" : "var(--status-online)" }}
                        />
                        <span
                          className="font-mono-code truncate text-[12px] font-semibold"
                          style={{ color: "var(--ink-primary)" }}
                        >
                          {wt.branchName}
                        </span>
                      </div>
                      <div
                        className="font-mono-code mt-1 truncate text-[10.5px]"
                        style={{ color: "var(--ink-muted)" }}
                        title={wt.worktreePath}
                      >
                        {wt.worktreePath}
                      </div>
                    </div>
                    {wt.label ? (
                      <span
                        className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
                        style={{
                          background: isDark ? "color-mix(in srgb, var(--ink-primary) 18%, transparent)" : "var(--bg-raised)",
                          color: "var(--ink-primary)",
                        }}
                      >
                        {wt.label}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-1.5 pt-0.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmState({ id: wt.id, action: "merge", branchName: wt.branchName });
                      }}
                      className="inline-flex h-6 flex-1 items-center justify-center gap-1 rounded-[6px] px-2 text-[11px] font-medium text-white cursor-pointer disabled:opacity-45 border-0"
                      style={{ background: "var(--accent)", color: "var(--accent-ink)" }}
                    >
                      {isBusy ? <Loader2 size={10.5} className="animate-spin" /> : <GitMerge size={11} />}
                      <span>一键合并胜出分支</span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      title="清理分支"
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmState({ id: wt.id, action: "remove", branchName: wt.branchName });
                      }}
                      className="inline-flex h-6 items-center gap-1 rounded-[6px] px-2 text-[11px] cursor-pointer disabled:opacity-45"
                      style={{
                        background: "transparent",
                        border: borderHairline,
                        color: "var(--ink-secondary)",
                      }}
                    >
                      <Trash2 size={11} />
                      <span>清理</span>
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Right Live Diff Inspector */}
        <div className="font-mono-code flex min-w-0 flex-1 flex-col overflow-hidden">
          <div
            className="flex h-8 shrink-0 items-center justify-between gap-2 px-3 text-[11.5px]"
            style={{ background: panelBg, borderBottom: borderHairline }}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <GitCompare size={12.5} style={{ color: "var(--ink-secondary)" }} />
              <span className="truncate font-semibold" style={{ color: "var(--ink-primary)" }}>
                {selectedWt ? `实时 Diff · ${selectedWt.branchName}` : "选择一个分支查看 Diff"}
              </span>
            </div>
            {selectedWt ? (
              <button
                type="button"
                onClick={() => void loadDiff(selectedWt.id)}
                className="inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] hover:bg-black/5 cursor-pointer border-0 bg-transparent"
                style={{ color: "var(--ink-secondary)" }}
              >
                <RefreshCw size={11} className={diffLoading ? "animate-spin" : undefined} />
                <span>刷新</span>
              </button>
            ) : null}
          </div>

          <div className="flex-1 overflow-auto p-3 space-y-2.5">
            {!selectedWt ? (
              <div className="py-10 text-center text-[12px]" style={{ color: "var(--ink-muted)" }}>
                从左侧选择或新建一个隔离分支查看实时代码差异
              </div>
            ) : diffLoading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-[12px]" style={{ color: "var(--ink-muted)" }}>
                <Loader2 size={14} className="animate-spin" />
                <span>正在读取分支 Diff…</span>
              </div>
            ) : (
              <>
                {diffStatus.trim() ? (
                  <div
                    className="rounded-[8px] px-3 py-2 text-[11.5px] whitespace-pre-wrap"
                    style={{
                      background: panelBg,
                      border: borderHairline,
                      color: "var(--ink-secondary)",
                    }}
                  >
                    <div className="mb-1 text-[10.5px] font-semibold uppercase" style={{ color: "var(--ink-muted)" }}>
                      Git Status
                    </div>
                    {diffStatus.trim()}
                  </div>
                ) : null}

                {diffText.trim() ? (
                  <div
                    className="flex h-[min(70vh,640px)] overflow-hidden rounded-[8px]"
                    style={{ background: panelBg, border: borderHairline }}
                  >
                    <ArenaDiffView diff={diffText} />
                  </div>
                ) : (
                  <div
                    className="rounded-[8px] px-4 py-8 text-center text-[12px]"
                    style={{ background: panelBg, border: borderHairline, color: "var(--ink-muted)" }}
                  >
                    该隔离分支目前尚无代码差异。在 <code className="px-1">{selectedWt.worktreePath}</code> 修改文件后点击「刷新」即可查看。
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
