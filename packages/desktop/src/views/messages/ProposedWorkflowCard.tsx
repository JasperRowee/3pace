import type { LiveTaskCardPayload } from "@3pace/shared";
import {
  Bell,
  Check,
  Loader2,
  Pencil,
  Play,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { memo, useEffect, useState } from "react";
import { desktopApi } from "../../lib/api.ts";

export type ProposedWorkflowMode =
  | "solo"
  | "parallel"
  | "self_claim"
  | "pipeline"
  | "blind"
  | "multi_bot";

export type ProposedWorkflowNodeKind =
  | "ai"
  | "agent"
  | "script"
  | "approval_gate"
  | "approval"
  | "silent_notify"
  | "notify";

export interface ProposedWorkflowStep {
  id?: string;
  title: string;
  role?: string;
  instruction?: string;
  prompt?: string;
  thinkingModules?: string[];
  nodeKind?: ProposedWorkflowNodeKind | string;
  kind?: ProposedWorkflowNodeKind | string;
  botId?: string;
  botName?: string;
}

export interface ProposedWorkflowPayload {
  title?: string;
  summary?: string;
  mode?: ProposedWorkflowMode | string;
  steps?: ProposedWorkflowStep[];
  notifyOnComplete?:
    | boolean
    | string
    | { target?: string; mode?: string; label?: string }
    | null;
}

export type LiveTaskCardWithProposed = LiveTaskCardPayload & {
  phase: LiveTaskCardPayload["phase"] | "proposed";
  proposedWorkflow?: ProposedWorkflowPayload | null;
};

type SimpleLineMode = "solo" | "parallel" | "pipeline";

const LINE_MODE_OPTIONS: ReadonlyArray<{ value: SimpleLineMode; label: string }> = [
  { value: "solo", label: "单线做" },
  { value: "parallel", label: "多条支线并行" },
  { value: "pipeline", label: "按顺序分步做" },
];

function toSimpleLineMode(rawMode?: string): SimpleLineMode {
  const key = (rawMode ?? "solo").toLowerCase().trim();
  if (key === "parallel" || key === "self_claim" || key === "multi_bot" || key === "blind") {
    return "parallel";
  }
  if (key === "pipeline") return "pipeline";
  return "solo";
}

function resolveModeLabel(rawMode?: string): string {
  const simple = toSimpleLineMode(rawMode);
  return LINE_MODE_OPTIONS.find((m) => m.value === simple)?.label ?? "单线做";
}

function isApprovalGateStep(step: ProposedWorkflowStep): boolean {
  const v = (step.nodeKind ?? step.kind ?? "").toLowerCase().trim();
  return v === "approval_gate" || v === "approval" || v === "gate";
}

function isNotifyOnlyStep(step: ProposedWorkflowStep): boolean {
  const v = (step.nodeKind ?? step.kind ?? "").toLowerCase().trim();
  return v === "silent_notify" || v === "notify" || v === "inbox_notify";
}

function parseNotifyFlag(
  raw: ProposedWorkflowPayload["notifyOnComplete"],
  steps?: ProposedWorkflowStep[],
): boolean {
  if (steps?.some(isNotifyOnlyStep)) return true;
  if (!raw || raw === "none" || raw === "false") return false;
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") return raw.trim().length > 0;
  return true;
}

interface SimpleBranchRow {
  id: string;
  title: string;
  instruction: string;
}

interface ParsedSimpleWorkflow {
  title: string;
  mode: SimpleLineMode;
  branches: SimpleBranchRow[];
  planFirst: boolean;
  askBeforeKeyStep: boolean;
  verifyAfter: boolean;
  notifyOnComplete: boolean;
}

function parseWorkflowToSimple(
  wf: ProposedWorkflowPayload,
  card: LiveTaskCardWithProposed,
): ParsedSimpleWorkflow {
  const rawSteps = wf.steps ?? [];
  const allModules = new Set<string>();
  let hasApprovalGate = false;

  const branches: SimpleBranchRow[] = [];
  if (rawSteps.length > 0) {
    rawSteps.forEach((s, idx) => {
      if (Array.isArray(s.thinkingModules)) {
        for (const m of s.thinkingModules) {
          if (typeof m === "string" && m.trim()) allModules.add(m.trim().toLowerCase());
        }
      }
      if (isApprovalGateStep(s)) {
        hasApprovalGate = true;
        return;
      }
      if (isNotifyOnlyStep(s)) {
        return;
      }
      branches.push({
        id: s.id || `step_${idx + 1}`,
        title: s.title || `任务 ${branches.length + 1}`,
        instruction: s.instruction ?? s.prompt ?? "",
      });
    });
  } else if (card.steps && card.steps.length > 0) {
    card.steps.forEach((s, idx) => {
      branches.push({
        id: s.id || `step_${idx + 1}`,
        title: s.title || `任务 ${idx + 1}`,
        instruction: s.prompt ?? "",
      });
    });
  }

  return {
    title: (wf.title || card.title || "待开工方案").trim(),
    mode: toSimpleLineMode(wf.mode || card.mode),
    branches:
      branches.length > 0
        ? branches
        : [{ id: "step_1", title: "执行任务", instruction: "" }],
    planFirst: allModules.has("brainstorming") || allModules.has("writing_plans"),
    askBeforeKeyStep: hasApprovalGate,
    verifyAfter: allModules.has("verification") || allModules.has("code_review"),
    notifyOnComplete: parseNotifyFlag(wf.notifyOnComplete, rawSteps),
  };
}

function SimpleToggleRow({
  question,
  label,
  checked,
  onChange,
}: {
  question: string;
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div
      className="flex items-center justify-between gap-3 rounded-[10px] px-3 py-2"
      style={{
        background: "var(--bg-panel)",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      <div className="min-w-0">
        <div className="text-[12px] font-medium text-[var(--ink-primary)]">{question}</div>
        <div className="text-[11px] text-[var(--ink-tertiary)]">{label}</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={`${question}：${label}`}
        onClick={() => onChange(!checked)}
        className="tp-press relative inline-flex h-[22px] w-[38px] shrink-0 cursor-pointer items-center rounded-full border-0 p-0.5 transition-colors outline-none"
        style={{
          background: checked ? "var(--ink-primary)" : "var(--bg-subtle)",
          border: checked ? "0.5px solid var(--ink-primary)" : "0.5px solid var(--edge-strong)",
        }}
      >
        <span
          className="block h-[16px] w-[16px] rounded-full transition-transform"
          style={{
            background: checked ? "var(--bg-canvas)" : "var(--bg-elevated)",
            transform: checked ? "translateX(16px)" : "translateX(0px)",
            boxShadow: "0 1px 2px rgba(0, 0, 0, 0.16)",
          }}
        />
      </button>
    </div>
  );
}

export interface ProposedWorkflowCardProps {
  card: LiveTaskCardWithProposed;
  onRefresh: () => Promise<void>;
  canApprove?: boolean;
  approverOwnerName?: string;
}

export const ProposedWorkflowCard = memo(function ProposedWorkflowCard({
  card,
  onRefresh,
  canApprove = true,
  approverOwnerName,
}: ProposedWorkflowCardProps) {
  const wf: ProposedWorkflowPayload = card.proposedWorkflow ?? {};
  const parsed = parseWorkflowToSimple(wf, card);

  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(parsed.title);
  const [draftMode, setDraftMode] = useState<SimpleLineMode>(parsed.mode);
  const [draftBranches, setDraftBranches] = useState<SimpleBranchRow[]>(parsed.branches);
  const [draftPlanFirst, setDraftPlanFirst] = useState(parsed.planFirst);
  const [draftAskConfirm, setDraftAskConfirm] = useState(parsed.askBeforeKeyStep);
  const [draftVerifyAfter, setDraftVerifyAfter] = useState(parsed.verifyAfter);
  const [draftNotify, setDraftNotify] = useState(parsed.notifyOnComplete);
  const [busyAction, setBusyAction] = useState<"start" | "save" | "save_start" | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (editing) return;
    const next = parseWorkflowToSimple(wf, card);
    setDraftTitle(next.title);
    setDraftMode(next.mode);
    setDraftBranches(next.branches);
    setDraftPlanFirst(next.planFirst);
    setDraftAskConfirm(next.askBeforeKeyStep);
    setDraftVerifyAfter(next.verifyAfter);
    setDraftNotify(next.notifyOnComplete);
  }, [card.taskLineId, card.updatedAt, editing]);

  const buildPatchPayload = () => {
    const cleanBranches =
      draftBranches.length > 0
        ? draftBranches
        : [{ id: "step_1", title: "执行任务", instruction: "" }];

    const builtSteps: Array<{
      id: string;
      title: string;
      instruction?: string;
      prompt?: string;
      nodeKind: "ai" | "approval_gate";
      thinkingModules: string[];
    }> = cleanBranches.map((row, idx) => {
      const modules: string[] = [];
      if (draftPlanFirst && idx === 0) {
        modules.push("brainstorming", "writing_plans");
      }
      if (draftVerifyAfter && idx === cleanBranches.length - 1) {
        modules.push("verification", "code_review");
      }
      const inst = row.instruction.trim();
      return {
        id: row.id || `step_${idx + 1}`,
        title: row.title.trim() || (draftMode === "parallel" ? `支线 ${idx + 1}` : `步骤 ${idx + 1}`),
        instruction: inst || undefined,
        prompt: inst || undefined,
        nodeKind: "ai",
        thinkingModules: modules,
      };
    });

    if (draftAskConfirm) {
      const gateStep = {
        id: "approval_gate",
        title: "关键步骤前确认",
        instruction: "进入关键执行前向我确认方案",
        prompt: "进入关键执行前向我确认方案",
        nodeKind: "approval_gate" as const,
        thinkingModules: [],
      };
      // Place confirmation gate right after the first step (or at the start if solo)
      const insertAt = builtSteps.length > 1 ? 1 : 0;
      builtSteps.splice(insertAt, 0, gateStep);
    }

    return {
      title: draftTitle.trim() || parsed.title,
      mode: draftMode,
      notifyOnComplete: draftNotify ? "inbox_only" : false,
      steps: builtSteps,
    };
  };

  const handleStart = async () => {
    if (busyAction || !canApprove) return;
    setBusyAction("start");
    setErrorMsg(null);
    try {
      const res = await desktopApi.startProposedWorkflow(card.taskLineId);
      if (!res.ok) {
        setErrorMsg(res.error ?? "启动失败，请重试");
        return;
      }
      await onRefresh();
    } catch {
      setErrorMsg("网络异常，请重试");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSave = async (andStart: boolean) => {
    if (busyAction) return;
    setBusyAction(andStart ? "save_start" : "save");
    setErrorMsg(null);
    try {
      const patchRes = await desktopApi.patchProposedWorkflow(
        card.taskLineId,
        buildPatchPayload(),
      );
      if (!patchRes.ok) {
        setErrorMsg(patchRes.error ?? "保存失败，请重试");
        return;
      }
      if (andStart) {
        const startRes = await desktopApi.startProposedWorkflow(card.taskLineId);
        if (!startRes.ok) {
          setErrorMsg(startRes.error ?? "启动失败，请重试");
          return;
        }
      }
      setEditing(false);
      await onRefresh();
    } catch {
      setErrorMsg("网络异常，请重试");
    } finally {
      setBusyAction(null);
    }
  };

  const addBranchRow = () => {
    setDraftBranches((prev) => [
      ...prev,
      {
        id: `step_${Date.now().toString(36)}`,
        title: draftMode === "parallel" ? `支线 ${prev.length + 1}` : `步骤 ${prev.length + 1}`,
        instruction: "",
      },
    ]);
  };

  const removeBranchRow = (idx: number) => {
    setDraftBranches((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)));
  };

  const optionPills: string[] = [];
  if (parsed.planFirst) optionPills.push("先出设计方案");
  if (parsed.askBeforeKeyStep) optionPills.push("关键步骤前问我");
  if (parsed.verifyAfter) optionPills.push("做完自动验收");

  return (
    <div
      className="my-2 overflow-hidden rounded-[14px]"
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-strong)",
        boxShadow: "var(--shadow-xs)",
      }}
    >
      {/* Header */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5"
        style={{
          background: "var(--bg-panel)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles size={14} className="shrink-0 text-[var(--ink-secondary)]" />
          <span className="truncate text-[13.5px] font-medium text-[var(--ink-primary)]">
            {parsed.title}
          </span>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <span
            className="rounded-full px-2 py-0.5 text-[11px] font-medium"
            style={{
              background: "var(--bg-subtle)",
              color: "var(--ink-primary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {resolveModeLabel(parsed.mode)}
          </span>
          <span
            className="rounded-full px-2 py-0.5 text-[11px]"
            style={{
              background: "color-mix(in srgb, var(--status-warning) 12%, transparent)",
              color: "var(--status-warning)",
            }}
          >
            待开工
          </span>
        </div>
      </div>

      {/* Body: Read View or Ultra-Simple Manual Editor */}
      {!editing ? (
        <div className="px-3.5 py-3">
          {wf.summary ? (
            <p className="mb-2.5 text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
              {wf.summary}
            </p>
          ) : null}

          <ol className="m-0 list-none space-y-2 p-0">
            {parsed.branches.map((step, idx) => (
              <li
                key={step.id || idx}
                className="rounded-[10px] px-2.5 py-2"
                style={{
                  background: "var(--bg-panel)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="flex items-center gap-2">
                  <span
                    className="tp-tabular inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full text-[11px] font-medium"
                    style={{
                      background: "var(--bg-subtle)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    {idx + 1}
                  </span>
                  <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                    {step.title}
                  </span>
                </div>
                {step.instruction ? (
                  <div className="mt-1 line-clamp-2 pl-6 text-[12px] leading-snug text-[var(--ink-tertiary)]">
                    {step.instruction}
                  </div>
                ) : null}
              </li>
            ))}
          </ol>

          {optionPills.length > 0 || parsed.notifyOnComplete ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              {optionPills.map((pill) => (
                <span
                  key={pill}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]"
                  style={{
                    background: "var(--bg-subtle)",
                    color: "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {pill === "关键步骤前问我" ? <ShieldCheck size={10.5} /> : null}
                  {pill}
                </span>
              ))}
              {parsed.notifyOnComplete ? (
                <span
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]"
                  style={{
                    background: "color-mix(in srgb, var(--status-online) 10%, transparent)",
                    color: "var(--status-online)",
                  }}
                >
                  <Bell size={10.5} />
                  完成后静默提醒收件箱
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="space-y-3 px-3.5 py-3">
          {/* Task Title */}
          <div>
            <label className="mb-1 block text-[11.5px] font-medium text-[var(--ink-secondary)]">
              任务名称
            </label>
            <input
              type="text"
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              className="tp-input w-full"
              style={{ height: 32, fontSize: 12.5 }}
              placeholder="给这次任务起个简短标题"
            />
          </div>

          {/* 1. 几条线 */}
          <div className="space-y-2">
            <div className="text-[11.5px] font-medium text-[var(--ink-secondary)]">几条线</div>
            <div className="grid grid-cols-3 gap-1.5">
              {LINE_MODE_OPTIONS.map((opt) => {
                const active = draftMode === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setDraftMode(opt.value)}
                    className="tp-press cursor-pointer rounded-full px-2.5 py-1.5 text-[12px] transition-colors"
                    style={{
                      background: active ? "var(--ink-primary)" : "var(--bg-panel)",
                      color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                      fontWeight: active ? 550 : 450,
                      border: active
                        ? "0.5px solid var(--ink-primary)"
                        : "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {/* Branch / Step Rows */}
            <div className="space-y-2 pt-1">
              {draftBranches.map((row, idx) => (
                <div
                  key={row.id}
                  className="space-y-1.5 rounded-[10px] p-2.5"
                  style={{
                    background: "var(--bg-panel)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <div className="flex items-center gap-1.5">
                    <span className="tp-tabular shrink-0 text-[11.5px] font-medium text-[var(--ink-tertiary)]">
                      {idx + 1}.
                    </span>
                    <input
                      type="text"
                      value={row.title}
                      onChange={(e) =>
                        setDraftBranches((prev) =>
                          prev.map((s, i) => (i === idx ? { ...s, title: e.target.value } : s)),
                        )
                      }
                      className="tp-input flex-1"
                      style={{ height: 28, fontSize: 12, padding: "0 8px" }}
                      placeholder={draftMode === "parallel" ? "支线标题" : "步骤标题"}
                    />
                    {draftBranches.length > 1 ? (
                      <button
                        type="button"
                        onClick={() => removeBranchRow(idx)}
                        title="删除"
                        className="tp-icon-btn tp-icon-btn-sm text-[var(--ink-tertiary)] hover:text-[var(--status-danger)]"
                      >
                        <Trash2 size={12} />
                      </button>
                    ) : null}
                  </div>
                  <textarea
                    value={row.instruction}
                    onChange={(e) =>
                      setDraftBranches((prev) =>
                        prev.map((s, i) => (i === idx ? { ...s, instruction: e.target.value } : s)),
                      )
                    }
                    rows={2}
                    className="tp-textarea w-full"
                    style={{ fontSize: 12, padding: "6px 8px" }}
                    placeholder="一句话说明具体要做什么…"
                  />
                </div>
              ))}

              <button
                type="button"
                onClick={addBranchRow}
                className="tp-btn tp-btn-xs tp-btn-secondary"
              >
                <Plus size={11.5} />
                <span>+ 加一条支线</span>
              </button>
            </div>
          </div>

          {/* 2, 3, 4. Pure Zero-Jargon Chinese Toggles */}
          <div className="space-y-1.5">
            <SimpleToggleRow
              question="先设计吗？"
              label="先出设计方案"
              checked={draftPlanFirst}
              onChange={setDraftPlanFirst}
            />
            <SimpleToggleRow
              question="中途需要确认吗？"
              label="关键步骤前问我"
              checked={draftAskConfirm}
              onChange={setDraftAskConfirm}
            />
            <SimpleToggleRow
              question="做完要验收吗？"
              label="做完自动验收"
              checked={draftVerifyAfter}
              onChange={setDraftVerifyAfter}
            />
          </div>

          {/* 5. Optional subtle inbox notify toggle */}
          <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-[11.5px] text-[var(--ink-tertiary)]">
            <input
              type="checkbox"
              checked={draftNotify}
              onChange={(e) => setDraftNotify(e.target.checked)}
              className="accent-[var(--ink-primary)]"
            />
            <span>完成后静默提醒收件箱</span>
          </label>
        </div>
      )}

      {errorMsg ? (
        <div
          className="px-3.5 py-1.5 text-[12px]"
          style={{
            color: "var(--status-danger)",
            background: "color-mix(in srgb, var(--status-danger) 8%, transparent)",
            borderTop: "0.5px solid var(--edge-hairline)",
          }}
        >
          {errorMsg}
        </div>
      ) : null}

      {/* Footer Actions */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5"
        style={{
          background: "var(--bg-panel)",
          borderTop: "0.5px solid var(--edge-hairline)",
        }}
      >
        {!canApprove ? (
          <span className="text-[12px] text-[var(--ink-tertiary)]">
            仅 {approverOwnerName || "任务发起人"} 可确认开工
          </span>
        ) : !editing ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleStart}
              className="tp-btn tp-btn-sm tp-btn-primary"
            >
              {busyAction === "start" ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Play size={11} fill="currentColor" />
              )}
              <span>开工</span>
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => setEditing(true)}
              className="tp-btn tp-btn-sm tp-btn-secondary"
            >
              <Pencil size={11.5} />
              <span>编辑工作流</span>
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleSave(true)}
              className="tp-btn tp-btn-sm tp-btn-primary"
            >
              {busyAction === "save_start" ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Play size={11} fill="currentColor" />
              )}
              <span>保存并开工</span>
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleSave(false)}
              className="tp-btn tp-btn-sm tp-btn-secondary"
            >
              {busyAction === "save" ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Check size={12} />
              )}
              <span>保存修改</span>
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => {
                setEditing(false);
                setErrorMsg(null);
              }}
              className="tp-btn tp-btn-sm tp-btn-ghost"
            >
              <X size={12} />
              <span>取消</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
});
