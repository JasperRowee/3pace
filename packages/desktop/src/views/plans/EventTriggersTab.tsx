import type { Bot, EventTriggerRule, Group, SkillItem, ThreadSummary } from "@3pace/shared";
import { Button, Modal, Switch, cn } from "@3pace/ui";
import {
  Check,
  Clock,
  Copy,
  Loader2,
  Mail,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
  Webhook,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { desktopApi } from "../../lib/api.ts";

export interface EventTriggersTabProps {
  initialItems: EventTriggerRule[];
  bots: Bot[];
  groups: Group[];
  threads: ThreadSummary[];
  skills: SkillItem[];
  onRefreshSnapshot: () => Promise<void>;
  externalCreateSignal?: number;
}

const SOURCE_META: Record<
  EventTriggerRule["source"],
  { label: string; placeholder: string; filterLabel: string }
> = {
  webhook: {
    label: "Webhook",
    filterLabel: "路径 Token / 事件匹配",
    placeholder: "例如：github.push 或留空匹配全部请求",
  },
  email: {
    label: "邮件 Email",
    filterLabel: "发件人 / 主题正则过滤",
    placeholder: "例如：from:alerts@.*|subject:故障",
  },
  cron: {
    label: "定时 Cron",
    filterLabel: "Cron 表达式",
    placeholder: "例如：0 9 * * 1-5",
  },
};

function getWebhookBaseOrigin(): string {
  if (typeof window !== "undefined" && window.location.protocol !== "file:") {
    return window.location.origin;
  }
  return "http://127.0.0.1:19300";
}

function formatTriggerTime(ts?: number | null): string {
  if (!ts) return "尚未触发";
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${min}`;
}

export function EventTriggersTab({
  initialItems,
  bots,
  groups,
  threads,
  skills,
  onRefreshSnapshot,
  externalCreateSignal = 0,
}: EventTriggersTabProps) {
  const [items, setItems] = useState<EventTriggerRule[]>(initialItems);
  const [loading, setLoading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Form fields
  const [name, setName] = useState("");
  const [source, setSource] = useState<EventTriggerRule["source"]>("webhook");
  const [matchFilter, setMatchFilter] = useState("");
  const [targetThreadId, setTargetThreadId] = useState("");
  const [targetBotId, setTargetBotId] = useState("");
  const [skillSlug, setSkillSlug] = useState("");
  const [draftWithApproval, setDraftWithApproval] = useState(true);

  useEffect(() => {
    setItems(initialItems);
  }, [initialItems]);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const list = await desktopApi.fetchEventTriggers();
      setItems(list);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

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

  const botMap = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const threadLabelMap = useMemo(
    () => new Map(threadOptions.map((t) => [t.id, t.label])),
    [threadOptions],
  );

  const openCreate = useCallback(() => {
    setEditingId(null);
    setName("");
    setSource("webhook");
    setMatchFilter("");
    setTargetThreadId(threadOptions[0]?.id ?? "");
    setTargetBotId(bots[0]?.id ?? "");
    setSkillSlug("");
    setDraftWithApproval(true);
    setError(null);
    setModalOpen(true);
  }, [threadOptions, bots]);

  useEffect(() => {
    if (externalCreateSignal > 0) {
      openCreate();
    }
  }, [externalCreateSignal, openCreate]);

  const openEdit = (item: EventTriggerRule) => {
    setEditingId(item.id);
    setName(item.name);
    setSource(item.source);
    setMatchFilter(item.matchFilter ?? "");
    setTargetThreadId(item.targetThreadId);
    setTargetBotId(item.targetBotId ?? "");
    setSkillSlug(item.skillSlug ?? "");
    setDraftWithApproval(Boolean(item.draftWithApproval));
    setError(null);
    setModalOpen(true);
  };

  const handleSave = async () => {
    if (!name.trim() || !targetThreadId || saving) return;
    setSaving(true);
    setError(null);
    try {
      const payload = {
        name: name.trim(),
        source,
        matchFilter: matchFilter.trim(),
        targetThreadId,
        targetBotId: targetBotId || null,
        skillSlug: skillSlug.trim() || null,
        draftWithApproval,
      };
      if (editingId) {
        const res = await desktopApi.updateEventTrigger(editingId, payload);
        if (!res.ok) {
          setError(res.error ?? "更新事件触发器失败");
          return;
        }
      } else {
        const res = await desktopApi.createEventTrigger({ ...payload, enabled: true });
        if (!res.ok) {
          setError(res.error ?? "创建事件触发器失败");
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

  const handleToggle = async (item: EventTriggerRule, enabled: boolean) => {
    setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, enabled } : x)));
    await desktopApi.updateEventTrigger(item.id, { enabled });
    await onRefreshSnapshot();
  };

  const handleToggleDraftApproval = async (item: EventTriggerRule, next: boolean) => {
    setItems((prev) =>
      prev.map((x) => (x.id === item.id ? { ...x, draftWithApproval: next } : x)),
    );
    await desktopApi.updateEventTrigger(item.id, { draftWithApproval: next });
    await onRefreshSnapshot();
  };

  const handleDelete = async (id: string) => {
    if (deletingId) return;
    setDeletingId(id);
    try {
      const ok = await desktopApi.deleteEventTrigger(id);
      if (ok) {
        setItems((prev) => prev.filter((x) => x.id !== id));
        await onRefreshSnapshot();
      }
    } finally {
      setDeletingId(null);
    }
  };

  const handleCopyWebhook = (id: string) => {
    const url = `${getWebhookBaseOrigin()}/api/triggers/webhook/${id}`;
    void navigator.clipboard.writeText(url);
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((curr) => (curr === id ? null : curr));
    }, 1600);
  };

  const installedSkills = useMemo(() => skills.filter((s) => s.installed), [skills]);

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
              background: "color-mix(in srgb, var(--ink-primary) 9%, transparent)",
              color: "var(--ink-primary)",
            }}
          >
            <Zap size={16} strokeWidth={2} />
          </span>
          <div className="min-w-0">
            <div className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
              事件触发器（Webhook / 邮件 / Cron）
            </div>
            <div className="mt-0.5 text-[12px] text-[var(--ink-tertiary)]">
              外部事件自动路由到指定群聊或 Bot；支持草稿审批模式，外部发送前自动发卡片等你一键确认。
            </div>
          </div>
        </div>
        <Button size="sm" variant="primary" onClick={openCreate}>
          <Plus size={13.5} /> 新建触发器
        </Button>
      </div>

      {/* List */}
      {loading && items.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-[var(--ink-tertiary)]">
          <Loader2 size={15} className="animate-spin" />
          <span>加载事件触发器…</span>
        </div>
      ) : items.length === 0 ? (
        <div
          className="flex flex-col items-center justify-center gap-2.5 rounded-[16px] py-14 text-center"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <Webhook size={24} className="text-[var(--ink-muted)]" />
          <div className="text-[14px] font-medium text-[var(--ink-primary)]">
            还没有事件触发器
          </div>
          <div className="max-w-[380px] text-[12px] text-[var(--ink-tertiary)]">
            接收 GitHub / CI Webhook、关键邮件通知或定时事件，自动路由给对应 Bot 起草处理方案。
          </div>
          <Button size="sm" variant="secondary" onClick={openCreate} className="mt-1">
            <Plus size={13} /> 创建第一个事件触发器
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {items.map((item) => {
            const bot = item.targetBotId ? botMap.get(item.targetBotId) : null;
            const threadLabel = threadLabelMap.get(item.targetThreadId) ?? item.targetThreadId;
            const webhookUrl = `${getWebhookBaseOrigin()}/api/triggers/webhook/${item.id}`;
            const SourceIcon =
              item.source === "webhook" ? Webhook : item.source === "email" ? Mail : Clock;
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
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]"
                      style={{
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <SourceIcon size={11} />
                      {SOURCE_META[item.source].label}
                    </span>
                    {item.matchFilter ? (
                      <span
                        className="font-mono-code max-w-[220px] truncate rounded-full px-2 py-0.5 text-[11px] text-[var(--ink-tertiary)]"
                        style={{
                          background: "var(--bg-subtle)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        {item.matchFilter}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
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

                {/* Copyable Webhook URL */}
                {item.source === "webhook" ? (
                  <div
                    className="flex items-center justify-between gap-2 rounded-[9px] px-3 py-1.5"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <span className="font-mono-code min-w-0 truncate text-[11.5px] text-[var(--ink-secondary)]">
                      POST {webhookUrl}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyWebhook(item.id)}
                      className="tp-press inline-flex h-6 shrink-0 items-center gap-1 rounded-[6px] border-0 bg-[var(--bg-elevated)] px-2 text-[11px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ border: "0.5px solid var(--edge-hairline)" }}
                    >
                      {copiedId === item.id ? (
                        <>
                          <Check size={11} className="text-emerald-600" />
                          <span>已复制</span>
                        </>
                      ) : (
                        <>
                          <Copy size={11} />
                          <span>复制地址</span>
                        </>
                      )}
                    </button>
                  </div>
                ) : null}

                {/* Routing & Draft Approval Row */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--ink-secondary)]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span>路由目标：{threadLabel}</span>
                    {bot ? (
                      <>
                        <span className="text-[var(--ink-muted)]">·</span>
                        <span>成员：{bot.name}</span>
                      </>
                    ) : null}
                    {item.skillSlug ? (
                      <>
                        <span className="text-[var(--ink-muted)]">·</span>
                        <span className="font-mono text-[11px]">/{item.skillSlug}</span>
                      </>
                    ) : null}
                    <span className="text-[var(--ink-muted)]">·</span>
                    <span className="text-[var(--ink-muted)]">
                      上次触发：{formatTriggerTime(item.lastTriggeredAt)}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleToggleDraftApproval(item, !item.draftWithApproval)}
                    className={cn(
                      "tp-press inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium cursor-pointer transition-colors",
                      item.draftWithApproval
                        ? "bg-amber-500/12 text-amber-700 dark:text-amber-300"
                        : "bg-[var(--bg-subtle)] text-[var(--ink-tertiary)]",
                    )}
                    style={{ border: "0.5px solid var(--edge-hairline)" }}
                  >
                    <ShieldCheck size={11.5} />
                    <span>{item.draftWithApproval ? "草稿待审批：开启" : "草稿待审批：关闭"}</span>
                  </button>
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
        title={editingId ? "编辑事件触发器" : "新建事件触发器"}
      >
        <div className="flex flex-col gap-3.5 pt-1">
          <div className="flex flex-col gap-1">
            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">规则名称</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：GitHub Issue 告警 / 重要客户来信起草回复"
              className="h-9 w-full rounded-[9px] px-3 text-[13px] text-[var(--ink-primary)] outline-none"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">事件来源</label>
            <div
              className="grid grid-cols-3 gap-1 rounded-[10px] p-1"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              {(["webhook", "email", "cron"] as const).map((src) => (
                <button
                  key={src}
                  type="button"
                  onClick={() => setSource(src)}
                  className={cn(
                    "h-7.5 rounded-[7px] border-0 text-[12px] font-medium cursor-pointer transition-colors",
                    source === src
                      ? "bg-[var(--bg-elevated)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                      : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                  )}
                >
                  {SOURCE_META[src].label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
              {SOURCE_META[source].filterLabel}
            </label>
            <input
              type="text"
              value={matchFilter}
              onChange={(e) => setMatchFilter(e.target.value)}
              placeholder={SOURCE_META[source].placeholder}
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
                目标会话 / 群聊
              </label>
              <select
                value={targetThreadId}
                onChange={(e) => setTargetThreadId(e.target.value)}
                className="h-9 w-full rounded-[9px] px-2.5 text-[12.5px] text-[var(--ink-primary)] outline-none cursor-pointer"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                {threadOptions.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                处理成员 Bot（可选）
              </label>
              <select
                value={targetBotId}
                onChange={(e) => setTargetBotId(e.target.value)}
                className="h-9 w-full rounded-[9px] px-2.5 text-[12.5px] text-[var(--ink-primary)] outline-none cursor-pointer"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <option value="">按群默认路由</option>
                {bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
              附加技能 Slug（可选）
            </label>
            <input
              type="text"
              list="trigger-skills-list"
              value={skillSlug}
              onChange={(e) => setSkillSlug(e.target.value)}
              placeholder="例如：triage-issue（可留空）"
              className="font-mono-code h-9 w-full rounded-[9px] px-3 text-[12.5px] text-[var(--ink-primary)] outline-none"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            />
            {installedSkills.length > 0 ? (
              <datalist id="trigger-skills-list">
                {installedSkills.map((sk) => (
                  <option key={sk.id} value={sk.slug}>
                    {sk.name}
                  </option>
                ))}
              </datalist>
            ) : null}
          </div>

          <div
            className="flex items-center justify-between gap-3 rounded-[10px] px-3 py-2.5"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div>
              <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">
                草稿审批模式（draftWithApproval）
              </div>
              <div className="text-[11px] text-[var(--ink-tertiary)]">
                开启后，Bot 仅生成外部草稿并在群内发确认卡片，经你一键批准后再正式发出
              </div>
            </div>
            <Switch checked={draftWithApproval} onChange={setDraftWithApproval} />
          </div>

          {error ? <div className="text-[12px] text-red-500">{error}</div> : null}

          <div className="mt-1 flex items-center justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setModalOpen(false)} disabled={saving}>
              取消
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={saving || !name.trim() || !targetThreadId}
              onClick={() => void handleSave()}
            >
              {saving ? "保存中…" : editingId ? "保存修改" : "创建触发器"}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
