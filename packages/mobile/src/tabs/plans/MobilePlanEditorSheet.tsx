import React, { useEffect, useMemo, useState } from "react";
import type { Bot } from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import { Bell, Calendar, ChevronLeft, ChevronRight, Clock, Repeat } from "lucide-react";
import type { MobilePlanPriority, MobilePlanRepeatRule } from "../../api.ts";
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
  type MobilePlanDraft,
} from "./types.ts";

interface MobilePlanEditorSheetProps {
  open: boolean;
  onClose: () => void;
  initialDraft: MobilePlanDraft;
  bots: Bot[];
  saving: boolean;
  onSave: (draft: MobilePlanDraft) => Promise<void> | void;
}

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, "0"));
const MINUTE_OPTIONS = ["00", "05", "10", "15", "20", "25", "30", "35", "40", "45", "50", "55"];
const QUICK_TIMES = ["09:00", "11:00", "14:00", "18:00", "21:00"] as const;

function getThisFriday(now: Date): Date {
  const base = startOfDay(now);
  const dow = base.getDay();
  const diff = dow <= 5 ? 5 - dow : 6;
  return addDays(base, diff === 0 ? 7 : diff);
}

export function MobilePlanEditorSheet({
  open,
  onClose,
  initialDraft,
  bots,
  saving,
  onSave,
}: MobilePlanEditorSheetProps) {
  const [title, setTitle] = useState(initialDraft.title);
  const [note, setNote] = useState(initialDraft.note);
  const [dateKey, setDateKey] = useState("");
  const [hour, setHour] = useState("10");
  const [minute, setMinute] = useState("00");
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [pickerCursor, setPickerCursor] = useState(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() };
  });
  const [remindBeforeMin, setRemindBeforeMin] = useState<number | null>(initialDraft.remindBeforeMin);
  const [repeatRule, setRepeatRule] = useState<MobilePlanRepeatRule>(initialDraft.repeatRule);
  const [priority, setPriority] = useState<MobilePlanPriority>(initialDraft.priority);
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
    if (!dateKey) return "不设具体时间";
    if (dateKey === todayKey) return `今天 ${hour}:${minute}`;
    if (dateKey === tomorrowKey) return `明天 ${hour}:${minute}`;
    const d = fromDateKey(dateKey);
    const wd = WEEKDAY_LABELS[(d.getDay() + 6) % 7];
    return `${d.getMonth() + 1}月${d.getDate()}日 周${wd} ${hour}:${minute}`;
  }, [dateKey, todayKey, tomorrowKey, hour, minute]);

  if (!open) return null;

  const isEdit = Boolean(initialDraft.id);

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

  const pillStyle = (active: boolean): React.CSSProperties => ({
    height: 30,
    minHeight: 30,
    padding: "0 11px",
    borderRadius: 999,
    border: active ? "0.5px solid var(--m-capsule-bg)" : "0.5px solid var(--m-border)",
    background: active ? "var(--m-capsule-bg)" : "var(--m-surface)",
    color: active ? "var(--m-capsule-ink)" : "var(--m-ink-2)",
    fontSize: 12,
    fontWeight: active ? 600 : 450,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    cursor: "pointer",
    WebkitTapHighlightColor: "transparent",
  });

  return (
    <div
      className="tp-sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="tp-sheet-panel" style={{ maxHeight: "90%" }}>
        {/* Grabber + Header */}
        <div
          style={{
            padding: "10px 16px 10px",
            borderBottom: "0.5px solid var(--m-hairline)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
            flexShrink: 0,
          }}
        >
          <div
            style={{
              width: 36,
              height: 4,
              borderRadius: 999,
              background: "var(--m-border-strong)",
              margin: "0 auto",
            }}
          />
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <button
              type="button"
              onClick={onClose}
              style={{
                border: "none",
                background: "transparent",
                color: "var(--m-ink-3)",
                fontSize: 14,
                padding: "4px 2px",
                cursor: "pointer",
              }}
            >
              取消
            </button>
            <span style={{ fontSize: 15, fontWeight: 650, color: "var(--m-ink)" }}>
              {isEdit ? "编辑待办与提醒" : "新建待办与提醒"}
            </span>
            <button
              type="button"
              disabled={!title.trim() || saving}
              onClick={() => void handleSubmit()}
              style={{
                border: "none",
                background: "transparent",
                color: title.trim() && !saving ? "var(--m-ink)" : "var(--m-ink-muted)",
                fontSize: 14,
                fontWeight: 650,
                padding: "4px 2px",
                cursor: title.trim() && !saving ? "pointer" : "default",
              }}
            >
              {saving ? "保存中…" : isEdit ? "保存" : "添加"}
            </button>
          </div>
        </div>

        {/* Scrollable Form Body */}
        <div
          className="tp-scroll-y"
          style={{
            padding: "14px 16px calc(24px + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 8px))",
            display: "flex",
            flexDirection: "column",
            gap: 14,
            background: "var(--m-surface)",
          }}
        >
          {/* Title & Note */}
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="事项内容，例如：下午 3 点同步发布清单"
              style={{
                width: "100%",
                height: 42,
                padding: "0 13px",
                borderRadius: 13,
                border: "1px solid var(--m-border)",
                background: "var(--m-card-soft)",
                color: "var(--m-ink)",
                fontSize: 14.5,
                outline: "none",
                boxSizing: "border-box",
              }}
            />
            <textarea
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="备注（可选）：补充背景、链接或预期产出"
              style={{
                width: "100%",
                padding: "10px 13px",
                borderRadius: 13,
                border: "1px solid var(--m-border)",
                background: "var(--m-card-soft)",
                color: "var(--m-ink)",
                fontSize: 13,
                lineHeight: 1.45,
                outline: "none",
                resize: "none",
                boxSizing: "border-box",
                fontFamily: "inherit",
              }}
            />
          </div>

          {/* Date & Time Section */}
          <div
            style={{
              padding: 12,
              borderRadius: 15,
              background: "var(--m-card-soft)",
              border: "0.5px solid var(--m-hairline)",
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  fontSize: 12,
                  fontWeight: 600,
                  color: "var(--m-ink-2)",
                }}
              >
                <Calendar size={13} strokeWidth={1.8} />
                日期与时间
              </span>
              <span className="tp-tabular" style={{ fontSize: 12, color: dateKey ? "var(--m-ink)" : "var(--m-ink-3)" }}>
                {selectedDateLabel}
              </span>
            </div>

            {/* Quick date chips */}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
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
                      setDateKey(chip.key);
                      if (!chip.key) setRemindBeforeMin(null);
                      setShowDatePicker(false);
                    }}
                    style={pillStyle(active)}
                  >
                    {chip.label}
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => setShowDatePicker((v) => !v)}
                style={pillStyle(
                  showDatePicker ||
                    Boolean(dateKey && dateKey !== todayKey && dateKey !== tomorrowKey && dateKey !== fridayKey),
                )}
              >
                {showDatePicker ? "收起日历" : "自选日期"}
              </button>
            </div>

            {/* Inline Swiss Mini-Calendar */}
            {showDatePicker && (
              <div
                className="tp-panel-rise"
                style={{
                  padding: 10,
                  borderRadius: 12,
                  background: "var(--m-surface)",
                  border: "0.5px solid var(--m-border)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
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
                    className="tp-tap"
                    style={{
                      width: 28,
                      height: 28,
                      minWidth: 28,
                      minHeight: 28,
                      borderRadius: 8,
                      border: "none",
                      background: "transparent",
                      color: "var(--m-ink-2)",
                    }}
                  >
                    <ChevronLeft size={15} />
                  </button>
                  <span className="tp-tabular" style={{ fontSize: 12.5, fontWeight: 600, color: "var(--m-ink)" }}>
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
                    className="tp-tap"
                    style={{
                      width: 28,
                      height: 28,
                      minWidth: 28,
                      minHeight: 28,
                      borderRadius: 8,
                      border: "none",
                      background: "transparent",
                      color: "var(--m-ink-2)",
                    }}
                  >
                    <ChevronRight size={15} />
                  </button>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gap: 3 }}>
                  {WEEKDAY_LABELS.map((w) => (
                    <div
                      key={w}
                      style={{
                        textAlign: "center",
                        fontSize: 10.5,
                        color: "var(--m-ink-3)",
                        paddingBottom: 2,
                      }}
                    >
                      {w}
                    </div>
                  ))}
                  {pickerWeeks.flatMap((week) =>
                    week.days.map((d) => {
                      const k = toDateKey(d);
                      const inMonth = d.getMonth() === pickerCursor.month;
                      const selected = k === dateKey;
                      const isTodayCell = k === todayKey;
                      return (
                        <button
                          key={k}
                          type="button"
                          onClick={() => {
                            setDateKey(k);
                            setShowDatePicker(false);
                          }}
                          className="tp-tabular"
                          style={{
                            height: 30,
                            borderRadius: 8,
                            border: isTodayCell && !selected ? "1px solid var(--m-ink)" : "none",
                            background: selected ? "var(--m-capsule-bg)" : "transparent",
                            color: selected ? "var(--m-capsule-ink)" : "var(--m-ink)",
                            opacity: inMonth || selected ? 1 : 0.35,
                            fontSize: 12,
                            fontWeight: selected || isTodayCell ? 600 : 400,
                            cursor: "pointer",
                          }}
                        >
                          {d.getDate()}
                        </button>
                      );
                    }),
                  )}
                </div>
              </div>
            )}

            {/* Time Selector (shown when a date is chosen) */}
            {dateKey && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 2 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      fontSize: 11.5,
                      color: "var(--m-ink-3)",
                    }}
                  >
                    <Clock size={12} />
                    时间
                  </span>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <select
                      aria-label="选择小时"
                      value={hour}
                      onChange={(e) => setHour(e.target.value)}
                      className="tp-tabular"
                      style={{
                        height: 30,
                        padding: "0 8px",
                        borderRadius: 9,
                        border: "0.5px solid var(--m-border)",
                        background: "var(--m-surface)",
                        color: "var(--m-ink)",
                        fontSize: 12.5,
                        fontWeight: 550,
                      }}
                    >
                      {HOUR_OPTIONS.map((h) => (
                        <option key={h} value={h}>
                          {h} 时
                        </option>
                      ))}
                    </select>
                    <span style={{ color: "var(--m-ink-3)", fontSize: 12 }}>:</span>
                    <select
                      aria-label="选择分钟"
                      value={minute}
                      onChange={(e) => setMinute(e.target.value)}
                      className="tp-tabular"
                      style={{
                        height: 30,
                        padding: "0 8px",
                        borderRadius: 9,
                        border: "0.5px solid var(--m-border)",
                        background: "var(--m-surface)",
                        color: "var(--m-ink)",
                        fontSize: 12.5,
                        fontWeight: 550,
                      }}
                    >
                      {MINUTE_OPTIONS.map((m) => (
                        <option key={m} value={m}>
                          {m} 分
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="tp-no-scrollbar" style={{ display: "flex", gap: 5, overflowX: "auto" }}>
                  {QUICK_TIMES.map((qt) => {
                    const [qh, qm] = qt.split(":");
                    const active = hour === qh && minute === qm;
                    return (
                      <button
                        key={qt}
                        type="button"
                        onClick={() => {
                          setHour(qh!);
                          setMinute(qm!);
                        }}
                        className="tp-tabular"
                        style={{
                          ...pillStyle(active),
                          height: 26,
                          minHeight: 26,
                          padding: "0 9px",
                          fontSize: 11.5,
                          flexShrink: 0,
                        }}
                      >
                        {qt}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Remind Before Section */}
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  fontSize: 12,
                  fontWeight: 600,
                  color: "var(--m-ink-2)",
                }}
              >
                <Bell size={13} strokeWidth={1.8} />
                提前提醒
              </span>
              {!dateKey && <span style={{ fontSize: 11, color: "var(--m-ink-3)" }}>需先选择日期</span>}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, opacity: dateKey ? 1 : 0.45 }}>
              {REMIND_OPTIONS.map((opt) => {
                const active = dateKey ? remindBeforeMin === opt.value : opt.value === null;
                return (
                  <button
                    key={opt.label}
                    type="button"
                    disabled={!dateKey}
                    onClick={() => setRemindBeforeMin(opt.value)}
                    style={{
                      ...pillStyle(active),
                      cursor: dateKey ? "pointer" : "default",
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Repeat / Auto-Reset Section */}
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                fontSize: 12,
                fontWeight: 600,
                color: "var(--m-ink-2)",
              }}
            >
              <Repeat size={13} strokeWidth={1.8} />
              重复 / 自动重置
            </span>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {(Object.keys(REPEAT_LABEL) as MobilePlanRepeatRule[]).map((rule) => (
                <button
                  key={rule}
                  type="button"
                  onClick={() => setRepeatRule(rule)}
                  style={pillStyle(repeatRule === rule)}
                >
                  {REPEAT_LABEL[rule]}
                </button>
              ))}
            </div>
          </div>

          {/* Priority Section */}
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: "var(--m-ink-2)" }}>优先级</span>
            <div style={{ display: "flex", gap: 6 }}>
              {(["low", "normal", "high"] as MobilePlanPriority[]).map((p) => {
                const meta = PRIORITY_META[p];
                const active = priority === p;
                return (
                  <button key={p} type="button" onClick={() => setPriority(p)} style={{ ...pillStyle(active), flex: 1 }}>
                    {p === "high" && (
                      <span
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: 999,
                          background: active ? "var(--m-capsule-ink)" : meta.dotColor,
                        }}
                      />
                    )}
                    {meta.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Default Bot Selector */}
          {bots.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: "var(--m-ink-2)" }}>默认执行 Bot</span>
              <div className="tp-no-scrollbar" style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 2 }}>
                <button
                  type="button"
                  onClick={() => setLinkedBotId("")}
                  style={{ ...pillStyle(!linkedBotId), flexShrink: 0 }}
                >
                  默认助理
                </button>
                {bots.map((bot) => {
                  const active = linkedBotId === bot.id;
                  return (
                    <button
                      key={bot.id}
                      type="button"
                      onClick={() => setLinkedBotId(bot.id)}
                      style={{
                        ...pillStyle(active),
                        padding: "0 10px 0 6px",
                        flexShrink: 0,
                      }}
                    >
                      <BotAvatar bot={bot} size={18} staticOnly />
                      <span>{bot.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Close icon accessible fallback */}
          <button
            type="button"
            disabled={!title.trim() || saving}
            onClick={() => void handleSubmit()}
            className="tp-tap"
            style={{
              marginTop: 4,
              height: 44,
              borderRadius: 14,
              border: "none",
              background: title.trim() && !saving ? "var(--m-capsule-bg)" : "var(--m-subtle)",
              color: title.trim() && !saving ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
              fontSize: 14.5,
              fontWeight: 650,
              width: "100%",
            }}
          >
            {saving ? "保存中…" : isEdit ? "保存修改" : "添加待办"}
          </button>
        </div>
      </div>
    </div>
  );
}
