import type { Bot } from "@3pace/shared";
import { Button, Modal, SelectMenu, cn } from "@3pace/ui";
import { Bell, Calendar, ChevronLeft, ChevronRight, Clock, Repeat } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  PRIORITY_META,
  REMIND_OPTIONS,
  REPEAT_LABEL,
  WEEKDAY_LABELS,
  addDays,
  fromDateKey,
  getMonthCalendarWeeks,
  startOfDay,
  toDateKey,
  type PlanDraft,
  type PlanPriority,
  type PlanRepeatRule,
} from "./types.ts";

interface PlanEditorModalProps {
  open: boolean;
  onClose: () => void;
  initialDraft: PlanDraft;
  bots: Bot[];
  saving: boolean;
  onSave: (draft: PlanDraft) => Promise<void> | void;
}

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, h) => {
  const s = String(h).padStart(2, "0");
  return { value: s, label: `${s} 时` };
});

const MINUTE_OPTIONS = ["00", "05", "10", "15", "20", "25", "30", "35", "40", "45", "50", "55"].map((m) => ({
  value: m,
  label: `${m} 分`,
}));

const QUICK_TIMES = ["09:00", "11:00", "14:00", "18:00", "21:00"] as const;

function getThisFriday(now: Date): Date {
  const base = startOfDay(now);
  const dow = base.getDay(); // 0 Sun..6 Sat
  const diff = dow <= 5 ? 5 - dow : 6; // if Sat, next Friday
  return addDays(base, diff === 0 ? 7 : diff);
}

export function PlanEditorModal({ open, onClose, initialDraft, bots, saving, onSave }: PlanEditorModalProps) {
  const [title, setTitle] = useState(initialDraft.title);
  const [note, setNote] = useState(initialDraft.note);
  const [dateKey, setDateKey] = useState<string>("");
  const [hour, setHour] = useState("10");
  const [minute, setMinute] = useState("00");
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [pickerCursor, setPickerCursor] = useState(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() };
  });
  const [remindBeforeMin, setRemindBeforeMin] = useState<number | null>(initialDraft.remindBeforeMin);
  const [repeatRule, setRepeatRule] = useState<PlanRepeatRule>(initialDraft.repeatRule);
  const [priority, setPriority] = useState<PlanPriority>(initialDraft.priority);
  const [linkedBotId, setLinkedBotId] = useState(initialDraft.linkedBotId);

  useEffect(() => {
    if (!open) return;
    setTitle(initialDraft.title);
    setNote(initialDraft.note);
    if (initialDraft.dueAt) {
      const d = new Date(initialDraft.dueAt);
      setDateKey(toDateKey(d));
      setHour(String(d.getHours()).padStart(2, "0"));
      const snappedMin = String(Math.floor(d.getMinutes() / 5) * 5).padStart(2, "0");
      setMinute(snappedMin);
      setPickerCursor({ year: d.getFullYear(), month: d.getMonth() });
    } else {
      setDateKey("");
      setHour("10");
      setMinute("00");
      const now = new Date();
      setPickerCursor({ year: now.getFullYear(), month: now.getMonth() });
    }
    setShowDatePicker(false);
    setRemindBeforeMin(initialDraft.remindBeforeMin ?? null);
    setRepeatRule(initialDraft.repeatRule ?? "none");
    setPriority(initialDraft.priority ?? "normal");
    setLinkedBotId(initialDraft.linkedBotId ?? "");
  }, [open, initialDraft]);

  const today = useMemo(() => startOfDay(new Date()), [open]);
  const todayKey = useMemo(() => toDateKey(today), [today]);
  const tomorrowKey = useMemo(() => toDateKey(addDays(today, 1)), [today]);
  const fridayKey = useMemo(() => toDateKey(getThisFriday(today)), [today]);

  const pickerWeeks = useMemo(
    () => getMonthCalendarWeeks(pickerCursor.year, pickerCursor.month),
    [pickerCursor.year, pickerCursor.month],
  );

  const selectedDateLabel = useMemo(() => {
    if (!dateKey) return "未设日期";
    if (dateKey === todayKey) return "今天";
    if (dateKey === tomorrowKey) return "明天";
    const d = fromDateKey(dateKey);
    const wd = WEEKDAY_LABELS[(d.getDay() + 6) % 7];
    return `${d.getMonth() + 1}月${d.getDate()}日 周${wd}`;
  }, [dateKey, todayKey, tomorrowKey]);

  const handleSelectDateChip = (nextKey: string) => {
    setDateKey(nextKey);
    if (!nextKey) {
      setRemindBeforeMin(null);
      setShowDatePicker(false);
    } else if (remindBeforeMin === null && initialDraft.remindBeforeMin === null) {
      // Keep user choice explicit
    }
  };

  const handleSubmit = async () => {
    const cleanTitle = title.trim();
    if (!cleanTitle || saving) return;

    let dueAt: number | null = null;
    if (dateKey) {
      const base = fromDateKey(dateKey);
      base.setHours(Number(hour) || 0, Number(minute) || 0, 0, 0);
      dueAt = base.getTime();
    }

    await onSave({
      id: initialDraft.id,
      title: cleanTitle,
      note: note.trim(),
      dueAt,
      remindBeforeMin: dueAt ? remindBeforeMin : null,
      repeatRule,
      priority,
      linkedBotId,
    });
  };

  const isEdit = Boolean(initialDraft.id);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isEdit ? "编辑待办与提醒" : "新建待办与提醒"}
      subtitle="设定截止时间、提前提醒与重复重置规则，需要时可随时交给 Bot 执行。"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" disabled={!title.trim() || saving} onClick={() => void handleSubmit()}>
            {saving ? "保存中..." : isEdit ? "保存修改" : "添加待办"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Title */}
        <label className="flex flex-col gap-1.5">
          <span className="tp-label">事项内容</span>
          <input
            className="tp-input"
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && title.trim()) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder="例如：下午 3 点同步 Q4 产品发布清单"
          />
        </label>

        {/* Note */}
        <label className="flex flex-col gap-1.5">
          <span className="tp-label">备注（可选）</span>
          <textarea
            className="tp-textarea"
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="补充背景、链接或预期产出"
          />
        </label>

        {/* Custom Date & Time Selector */}
        <div
          className="flex flex-col gap-3 rounded-[14px] p-3.5"
          style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5" style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
              <Calendar size={13} strokeWidth={1.7} />
              日期与时间
            </span>
            <span className="tp-tabular" style={{ fontSize: 12, color: dateKey ? "var(--ink-primary)" : "var(--ink-muted)" }}>
              {dateKey ? `${selectedDateLabel} ${hour}:${minute}` : "不设具体时间"}
            </span>
          </div>

          {/* Quick date chips */}
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { key: "", label: "不设时间" },
              { key: todayKey, label: "今天" },
              { key: tomorrowKey, label: "明天" },
              { key: fridayKey, label: "本周五" },
            ].map((chip) => {
              const active = dateKey === chip.key && !showDatePicker;
              return (
                <button
                  key={chip.label}
                  type="button"
                  onClick={() => {
                    handleSelectDateChip(chip.key);
                    setShowDatePicker(false);
                  }}
                  className={cn(
                    "rounded-full border-0 px-3 py-1 cursor-pointer transition-colors",
                    active ? "shadow-[var(--shadow-xs)]" : "hover:bg-[var(--bg-hover)]",
                  )}
                  style={{
                    background: active ? "var(--accent)" : "var(--bg-elevated)",
                    color: active ? "var(--accent-ink)" : "var(--ink-secondary)",
                    fontSize: 12,
                    fontWeight: active ? 500 : 400,
                  }}
                >
                  {chip.label}
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => setShowDatePicker((v) => !v)}
              className="rounded-full border-0 px-3 py-1 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                background:
                  showDatePicker || (dateKey && dateKey !== todayKey && dateKey !== tomorrowKey && dateKey !== fridayKey)
                    ? "var(--bg-raised)"
                    : "var(--bg-elevated)",
                color: "var(--ink-primary)",
                fontSize: 12,
                fontWeight: 500,
              }}
            >
              {showDatePicker ? "收起日历" : "自选日期"}
            </button>
          </div>

          {/* Inline compact Swiss mini-calendar */}
          {showDatePicker ? (
            <div
              className="flex flex-col gap-2 rounded-[12px] p-3"
              style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  aria-label="上个月"
                  onClick={() =>
                    setPickerCursor((prev) =>
                      prev.month === 0
                        ? { year: prev.year - 1, month: 11 }
                        : { year: prev.year, month: prev.month - 1 },
                    )
                  }
                  className="flex h-6 w-6 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  <ChevronLeft size={14} />
                </button>
                <span className="tp-tabular" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                  {pickerCursor.year}年{pickerCursor.month + 1}月
                </span>
                <button
                  type="button"
                  aria-label="下个月"
                  onClick={() =>
                    setPickerCursor((prev) =>
                      prev.month === 11
                        ? { year: prev.year + 1, month: 0 }
                        : { year: prev.year, month: prev.month + 1 },
                    )
                  }
                  className="flex h-6 w-6 items-center justify-center rounded-[7px] border-0 bg-transparent cursor-pointer hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--ink-secondary)" }}
                >
                  <ChevronRight size={14} />
                </button>
              </div>

              <div className="grid grid-cols-7 gap-1 text-center">
                {WEEKDAY_LABELS.map((w) => (
                  <span key={w} style={{ fontSize: 10.5, color: "var(--ink-muted)", paddingBottom: 2 }}>
                    {w}
                  </span>
                ))}
                {pickerWeeks.flatMap((week) =>
                  week.days.map((d) => {
                    const key = toDateKey(d);
                    const inMonth = d.getMonth() === pickerCursor.month;
                    const isSelected = key === dateKey;
                    const isToday = key === todayKey;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => {
                          setDateKey(key);
                          setShowDatePicker(false);
                        }}
                        className="tp-tabular flex h-7 w-full items-center justify-center rounded-[8px] border-0 cursor-pointer transition-colors"
                        style={{
                          background: isSelected ? "var(--accent)" : isToday ? "var(--bg-subtle)" : "transparent",
                          color: isSelected
                            ? "var(--accent-ink)"
                            : inMonth
                              ? "var(--ink-primary)"
                              : "var(--ink-muted)",
                          fontSize: 12,
                          fontWeight: isSelected || isToday ? 500 : 400,
                          opacity: inMonth || isSelected ? 1 : 0.45,
                        }}
                      >
                        {d.getDate()}
                      </button>
                    );
                  }),
                )}
              </div>
            </div>
          ) : null}

          {/* Time controls (only when date is selected) */}
          {dateKey ? (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div className="flex items-center gap-1.5">
                <Clock size={12.5} style={{ color: "var(--ink-muted)" }} />
                {QUICK_TIMES.map((t) => {
                  const [th, tm] = t.split(":");
                  const active = hour === th && minute === tm;
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => {
                        setHour(th!);
                        setMinute(tm!);
                      }}
                      className="tp-tabular rounded-[8px] border-0 px-2 py-1 cursor-pointer transition-colors"
                      style={{
                        background: active ? "var(--bg-raised)" : "transparent",
                        color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                        fontSize: 11.5,
                        fontWeight: active ? 500 : 400,
                      }}
                    >
                      {t}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-1.5">
                <div className="w-[74px]">
                  <SelectMenu value={hour} onChange={setHour} options={HOUR_OPTIONS} className="w-full" />
                </div>
                <span style={{ color: "var(--ink-muted)", fontSize: 12 }}>:</span>
                <div className="w-[74px]">
                  <SelectMenu value={minute} onChange={setMinute} options={MINUTE_OPTIONS} className="w-full" />
                </div>
              </div>
            </div>
          ) : null}
        </div>

        {/* Remind Before */}
        <div className="flex flex-col gap-1.5">
          <span className="inline-flex items-center gap-1.5" style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
            <Bell size={12.5} strokeWidth={1.7} />
            提前提醒
            {!dateKey ? (
              <span style={{ fontWeight: 400, color: "var(--ink-muted)", fontSize: 11.5 }}>（请先选择日期与时间）</span>
            ) : null}
          </span>
          <div className="flex flex-wrap gap-1.5">
            {REMIND_OPTIONS.map((opt) => {
              const active = remindBeforeMin === opt.value;
              const disabled = !dateKey && opt.value !== null;
              return (
                <button
                  key={String(opt.value)}
                  type="button"
                  disabled={disabled}
                  onClick={() => setRemindBeforeMin(opt.value)}
                  className={cn(
                    "rounded-full border-0 px-2.5 py-1 transition-colors",
                    disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer hover:bg-[var(--bg-hover)]",
                  )}
                  style={{
                    background: active ? "var(--accent)" : "var(--bg-subtle)",
                    color: active ? "var(--accent-ink)" : "var(--ink-secondary)",
                    fontSize: 12,
                    fontWeight: active ? 500 : 400,
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Repeat / Auto-Reset */}
        <div className="flex flex-col gap-1.5">
          <span className="inline-flex items-center gap-1.5" style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
            <Repeat size={12.5} strokeWidth={1.7} />
            重复 / 自动重置
          </span>
          <div className="flex flex-wrap gap-1.5">
            {(["none", "daily", "weekdays", "weekly"] as const).map((rule) => {
              const active = repeatRule === rule;
              return (
                <button
                  key={rule}
                  type="button"
                  onClick={() => setRepeatRule(rule)}
                  className="rounded-full border-0 px-2.5 py-1 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    background: active ? "var(--accent)" : "var(--bg-subtle)",
                    color: active ? "var(--accent-ink)" : "var(--ink-secondary)",
                    fontSize: 12,
                    fontWeight: active ? 500 : 400,
                  }}
                >
                  {REPEAT_LABEL[rule]}
                </button>
              );
            })}
          </div>
        </div>

        {/* Priority & Default Bot */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>优先级</span>
            <div className="inline-flex items-center gap-1 rounded-[10px] p-1" style={{ background: "var(--bg-subtle)" }}>
              {(["high", "normal", "low"] as const).map((p) => {
                const active = priority === p;
                const meta = PRIORITY_META[p];
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPriority(p)}
                    className="flex flex-1 items-center justify-center gap-1 rounded-[7px] border-0 py-1 cursor-pointer transition-colors"
                    style={{
                      background: active ? "var(--bg-elevated)" : "transparent",
                      color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                      fontSize: 12,
                      fontWeight: active ? 500 : 400,
                      boxShadow: active ? "var(--shadow-xs)" : "none",
                    }}
                  >
                    {p !== "normal" ? (
                      <span className="h-1.5 w-1.5 rounded-full" style={{ background: meta.dotColor }} />
                    ) : null}
                    {meta.shortLabel}
                  </button>
                );
              })}
            </div>
          </div>

          {bots.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>默认执行 Bot</span>
              <SelectMenu
                value={linkedBotId}
                onChange={setLinkedBotId}
                options={bots.map((b) => ({ value: b.id, label: b.name }))}
                className="w-full"
              />
            </div>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
