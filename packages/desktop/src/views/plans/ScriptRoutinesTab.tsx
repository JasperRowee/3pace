import type { Bot, Group, ScriptRoutineConfig, ThreadSummary } from "@3pace/shared";
import { Button, Modal, Switch, cn } from "@3pace/ui";
import {
  CheckCircle2,
  Clock,
  Loader2,
  Pencil,
  Play,
  Plus,
  Terminal,
  Trash2,
  XCircle,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { desktopApi } from "../../lib/api.ts";

export interface ScriptRoutinesTabProps {
  initialItems: ScriptRoutineConfig[];
  bots: Bot[];
  groups: Group[];
  threads: ThreadSummary[];
  onRefreshSnapshot: () => Promise<void>;
  externalCreateSignal?: number;
}

const SCHEDULE_PRESETS = [
  { label: "每 5 分钟", value: "*/5 * * * *" },
  { label: "每 15 分钟", value: "*/15 * * * *" },
  { label: "每小时整点", value: "0 * * * *" },
  { label: "工作日 09:00", value: "0 9 * * 1-5" },
] as const;

function formatRelativeTime(ts?: number | null): string {
  if (!ts) return "尚未运行";
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${min}`;
}

export function ScriptRoutinesTab({
  initialItems,
  bots,
  groups,
  threads,
  onRefreshSnapshot,
  externalCreateSignal = 0,
}: ScriptRoutinesTabProps) {
  const [items, setItems] = useState<ScriptRoutineConfig[]>(initialItems);
  const [loading, setLoading] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Form fields
  const [name, setName] = useState("");
  const [schedule, setSchedule] = useState("*/5 * * * *");
  const [command, setCommand] = useState("");
  const [cwd, setCwd] = useState("");
  const [wakeBotId, setWakeBotId] = useState("");
  const [wakeThreadId, setWakeThreadId] = useState("");

  useEffect(() => {
    setItems(initialItems);
  }, [initialItems]);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const list = await desktopApi.fetchScriptRoutines();
      setItems(list);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const openCreate = useCallback(() => {
    setEditingId(null);
    setName("");
    setSchedule("*/5 * * * *");
    setCommand("");
    setCwd("");
    setWakeBotId("");
    setWakeThreadId("");
    setError(null);
    setModalOpen(true);
  }, []);

  useEffect(() => {
    if (externalCreateSignal > 0) {
      openCreate();
    }
  }, [externalCreateSignal, openCreate]);

  const openEdit = (item: ScriptRoutineConfig) => {
    setEditingId(item.id);
    setName(item.name);
    setSchedule(item.schedule);
    setCommand(item.command);
    setCwd(item.cwd ?? "");
    setWakeBotId(item.onFailureWakeBotId ?? "");
    setWakeThreadId(item.onFailureThreadId ?? "");
    setError(null);
    setModalOpen(true);
  };

  const botMap = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const threadOptions = useMemo(() => {
    const out: Array<{ id: string; label: string }> = [];
    for (const g of groups) {
      out.push({ id: g.threadId, label: `群聊 · ${g.name}` });
    }
    for (const t of threads) {
      if (out.some((x) => x.id === t.id)) continue;
      out.push({ id: t.id, label: t.title });
    }
    return out;
  }, [groups, threads]);

  const handleSave = async () => {
    if (!name.trim() || !command.trim() || !schedule.trim() || saving) return;
    setSaving(true);
    setError(null);
    try {
      const payload = {
        name: name.trim(),
        schedule: schedule.trim(),
        command: command.trim(),
        cwd: cwd.trim() || null,
        onFailureWakeBotId: wakeBotId || null,
        onFailureThreadId: wakeThreadId || null,
      };
      if (editingId) {
        const res = await desktopApi.updateScriptRoutine(editingId, payload);
        if (!res.ok) {
          setError(res.error ?? "更新脚本巡检失败");
          return;
        }
      } else {
        const res = await desktopApi.createScriptRoutine({ ...payload, enabled: true });
        if (!res.ok) {
          setError(res.error ?? "创建脚本巡检失败");
          return;
        }
      }
      setModalOpen(false);
      await loadList();
      await onRefreshSnapshot();
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (item: ScriptRoutineConfig, enabled: boolean) => {
    setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, enabled } : x)));
    await desktopApi.updateScriptRoutine(item.id, { enabled });
    await onRefreshSnapshot();
  };

  const handleRun = async (item: ScriptRoutineConfig) => {
    if (runningId) return;
    setRunningId(item.id);
    try {
      const res = await desktopApi.runScriptRoutine(item.id);
      if (res.routine) {
        setItems((prev) => prev.map((x) => (x.id === item.id ? res.routine! : x)));
      } else if (res.exitCode !== undefined || res.outputSnippet !== undefined) {
        setItems((prev) =>
          prev.map((x) =>
            x.id === item.id
              ? {
                  ...x,
                  lastRunAt: Date.now(),
                  lastExitCode: res.exitCode ?? x.lastExitCode,
                  lastOutputSnippet: res.outputSnippet ?? x.lastOutputSnippet,
                }
              : x,
          ),
        );
      }
      await loadList();
      await onRefreshSnapshot();
    } finally {
      setRunningId(null);
    }
  };

  const handleDelete = async (id: string) => {
    if (deletingId) return;
    setDeletingId(id);
    try {
      const ok = await desktopApi.deleteScriptRoutine(id);
      if (ok) {
        setItems((prev) => prev.filter((x) => x.id !== id));
        await onRefreshSnapshot();
      }
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Banner */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-4 py-3"
        style={{
          background: "var(--bg-subtle)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex min-w-0 items-center gap-3">
          <span
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]"
            style={{
              background: "rgba(16, 185, 129, 0.12)",
              color: "#059669",
            }}
          >
            <Terminal size={16} strokeWidth={2} />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                零 AI 脚本巡检
              </span>
              <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-300">
                0 Token
              </span>
            </div>
            <div className="mt-0.5 text-[12px] text-[var(--ink-tertiary)]">
              按计划确定性执行 Shell/Node/Python 巡检命令，不消耗任何模型额度；仅在退出码非 0 时可选唤醒 AI 处理异常。
            </div>
          </div>
        </div>
        <Button size="sm" variant="primary" onClick={openCreate}>
          <Plus size={13.5} /> 新建脚本巡检
        </Button>
      </div>

      {/* List */}
      {loading && items.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-[var(--ink-tertiary)]">
          <Loader2 size={15} className="animate-spin" />
          <span>加载脚本巡检…</span>
        </div>
      ) : items.length === 0 ? (
        <div
          className="flex flex-col items-center justify-center gap-2.5 rounded-[16px] py-14 text-center"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <Terminal size={24} className="text-[var(--ink-muted)]" />
          <div className="text-[14px] font-medium text-[var(--ink-primary)]">
            还没有零 AI 脚本巡检
          </div>
          <div className="max-w-[360px] text-[12px] text-[var(--ink-tertiary)]">
            例如健康检查 curl、磁盘空间巡检、构建验证或数据同步脚本——零 Token 成本稳定运行。
          </div>
          <Button size="sm" variant="secondary" onClick={openCreate} className="mt-1">
            <Plus size={13} /> 添加第一条巡检脚本
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {items.map((item) => {
            const wakeBot = item.onFailureWakeBotId ? botMap.get(item.onFailureWakeBotId) : null;
            const isRunning = runningId === item.id;
            const hasExit = item.lastExitCode !== null && item.lastExitCode !== undefined;
            const exitOk = item.lastExitCode === 0;
            return (
              <div
                key={item.id}
                className="flex flex-col gap-2.5 rounded-[14px] px-4 py-3.5 transition-colors"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  opacity: item.enabled ? 1 : 0.72,
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate text-[14px] font-medium text-[var(--ink-primary)]">
                      {item.name}
                    </span>
                    <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-300">
                      0 Token
                    </span>
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]"
                      style={{
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <Clock size={10.5} />
                      {item.schedule}
                    </span>
                    {hasExit ? (
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] font-medium",
                          exitOk
                            ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                            : "bg-red-500/12 text-red-600 dark:text-red-400",
                        )}
                      >
                        {exitOk ? <CheckCircle2 size={11} /> : <XCircle size={11} />}
                        exit {item.lastExitCode}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isRunning}
                      onClick={() => void handleRun(item)}
                      className="tp-press inline-flex h-7 items-center gap-1 rounded-[8px] px-2.5 text-[11.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                      style={{
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      {isRunning ? (
                        <Loader2 size={11.5} className="animate-spin" />
                      ) : (
                        <Play size={11.5} strokeWidth={2.2} />
                      )}
                      <span>{isRunning ? "运行中" : "立即运行"}</span>
                    </button>
                    <button
                      type="button"
                      title="编辑"
                      onClick={() => openEdit(item)}
                      className="tp-icon-btn"
                      style={{ width: 28, height: 28 }}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      title="删除"
                      disabled={deletingId === item.id}
                      onClick={() => void handleDelete(item.id)}
                      className="tp-icon-btn hover:text-red-500"
                      style={{ width: 28, height: 28 }}
                    >
                      <Trash2 size={13} />
                    </button>
                    <Switch
                      checked={item.enabled}
                      onChange={(checked) => void handleToggle(item, checked)}
                    />
                  </div>
                </div>

                {/* Optional description if provided by script routine */}
                {(item as { description?: string | null }).description ? (
                  <p className="m-0 text-[12px] leading-[1.5] text-[var(--ink-tertiary)]">
                    {(item as { description?: string | null }).description}
                  </p>
                ) : null}

                {/* Command Preview */}
                <div
                  className="font-mono-code flex items-center justify-between gap-2 rounded-[9px] px-3 py-1.5 text-[12px] text-[var(--ink-secondary)]"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <span className="min-w-0 truncate">$ {item.command}</span>
                  {item.cwd ? (
                    <span className="shrink-0 text-[10.5px] text-[var(--ink-muted)]">
                      {item.cwd}
                    </span>
                  ) : null}
                </div>

                {/* Output Snippet */}
                {item.lastOutputSnippet ? (
                  <pre
                    className="font-mono-code m-0 max-h-[110px] overflow-auto rounded-[9px] px-3 py-2 text-[11.5px] leading-[1.45] whitespace-pre-wrap text-[var(--ink-secondary)]"
                    style={{
                      background: "var(--bg-panel)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    {item.lastOutputSnippet}
                  </pre>
                ) : null}

                {/* Footer Metadata */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--ink-muted)]">
                  <span>上次运行：{formatRelativeTime(item.lastRunAt)}</span>
                  <span className="inline-flex items-center gap-1">
                    <Zap size={11} />
                    {wakeBot ? `失败时唤醒 AI：${wakeBot.name}` : "纯脚本静默运行（不唤醒 AI）"}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Modal */}
      <Modal
        open={modalOpen}
        onClose={() => !saving && setModalOpen(false)}
        title={editingId ? "编辑零 AI 脚本巡检" : "新建零 AI 脚本巡检"}
      >
        <div className="flex flex-col gap-3.5 pt-1">
          <div className="flex flex-col gap-1">
            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">巡检名称</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：API 健康检查 / 磁盘空间预警"
              className="h-9 w-full rounded-[9px] px-3 text-[13px] text-[var(--ink-primary)] outline-none"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
              计划表达式（5 段 Cron 或间隔分钟）
            </label>
            <input
              type="text"
              value={schedule}
              onChange={(e) => setSchedule(e.target.value)}
              placeholder="*/5 * * * *"
              className="font-mono-code h-9 w-full rounded-[9px] px-3 text-[12.5px] text-[var(--ink-primary)] outline-none"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            />
            <div className="flex flex-wrap gap-1.5">
              {SCHEDULE_PRESETS.map((p) => (
                <button
                  key={p.value}
                  type="button"
                  onClick={() => setSchedule(p.value)}
                  className="tp-press rounded-full px-2.5 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  style={{
                    background: schedule === p.value ? "var(--bg-raised)" : "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
              执行命令（Shell）
            </label>
            <textarea
              rows={3}
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="例如：curl -sf https://api.example.com/health || exit 1"
              className="font-mono-code w-full resize-none rounded-[9px] px-3 py-2 text-[12.5px] text-[var(--ink-primary)] outline-none"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
              工作目录 cwd（可选）
            </label>
            <input
              type="text"
              value={cwd}
              onChange={(e) => setCwd(e.target.value)}
              placeholder="/Users/..."
              className="font-mono-code h-9 w-full rounded-[9px] px-3 text-[12.5px] text-[var(--ink-primary)] outline-none"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="flex flex-col gap-1">
              <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                失败时唤醒 Bot（可选）
              </label>
              <select
                value={wakeBotId}
                onChange={(e) => setWakeBotId(e.target.value)}
                className="h-9 w-full rounded-[9px] px-2.5 text-[12.5px] text-[var(--ink-primary)] outline-none cursor-pointer"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <option value="">不唤醒 AI（仅记录结果）</option>
                {bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                失败通知会话（可选）
              </label>
              <select
                value={wakeThreadId}
                onChange={(e) => setWakeThreadId(e.target.value)}
                className="h-9 w-full rounded-[9px] px-2.5 text-[12.5px] text-[var(--ink-primary)] outline-none cursor-pointer"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <option value="">默认助手私聊</option>
                {threadOptions.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {error ? <div className="text-[12px] text-red-500">{error}</div> : null}

          <div className="mt-1 flex items-center justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setModalOpen(false)} disabled={saving}>
              取消
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={saving || !name.trim() || !command.trim() || !schedule.trim()}
              onClick={() => void handleSave()}
            >
              {saving ? "保存中…" : editingId ? "保存修改" : "创建巡检"}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
