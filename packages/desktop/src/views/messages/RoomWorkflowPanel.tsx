import type {
  ApprovalReleasePolicy,
  Bot,
  BotGuardrailRule,
  DiscussionChannelState,
  DiscussionStyleId,
  Group,
  Project,
  RhythmDesignFirst,
  WorkflowTopMode,
} from "@3pace/shared";
import { Switch, cn } from "@3pace/ui";
import { ShieldAlert, ShieldCheck, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import {
  buildGroupPatchForRhythm,
  designFirstToSpecSplit,
  extractSlimFieldsFromRhythm,
  resolveEffectiveRhythms,
  slimFieldsToCoreWorkflowRhythm,
} from "./ComposerControls.tsx";

const TOP_MODE_OPTIONS: ReadonlyArray<{
  value: WorkflowTopMode;
  label: string;
  desc: string;
}> = [
  { value: "none", label: "无", desc: "默认零束缚，满血缓存" },
  { value: "discuss", label: "只读", desc: "讨论/调研/审阅，不动手但如实汇报能力" },
  { value: "execute", label: "可写", desc: "放手执行与交付" },
];

const DISCUSSION_STYLE_OPTIONS: ReadonlyArray<{
  id: DiscussionStyleId;
  label: string;
  desc: string;
}> = [
  { id: "free", label: "自由讨论", desc: "头脑风暴与方案推演" },
  { id: "listen", label: "倾听收集", desc: "少打断、先听完再总结" },
  { id: "research_first", label: "先调研再聊", desc: "先查资料再给出结论" },
  { id: "interview", label: "采访式追问", desc: "逐题澄清关键分歧" },
];

const DESIGN_FIRST_OPTIONS: ReadonlyArray<{
  value: RhythmDesignFirst;
  label: string;
  desc: string;
}> = [
  { value: "auto", label: "自动", desc: "复杂任务自动先设计" },
  { value: "off", label: "直接干", desc: "跳过设计直接动手" },
  { value: "self_design", label: "自主想透再干", desc: "先出架构再自动唤醒执行" },
  { value: "align_first", label: "先拍板再干", desc: "弹出采访卡对齐后执行" },
];

const EXECUTION_STYLE_OPTIONS: ReadonlyArray<{
  value: "auto" | "direct" | "tdd" | "verify_on_edit";
  label: string;
}> = [
  { value: "auto", label: "自动" },
  { value: "direct", label: "直写" },
  { value: "tdd", label: "TDD" },
  { value: "verify_on_edit", label: "改后即验" },
];

const VERIFICATION_OPTIONS: ReadonlyArray<{
  value: "auto" | "off" | "basic_check" | "full_test";
  label: string;
}> = [
  { value: "auto", label: "自动" },
  { value: "off", label: "免验" },
  { value: "basic_check", label: "基础检查" },
  { value: "full_test", label: "全量测试" },
];

interface GuardrailRowEntry {
  key: string;
  scope: "bot" | "project";
  ownerId: string;
  ownerLabel: string;
  rule: BotGuardrailRule;
}

export interface RoomWorkflowPanelProps {
  threadId: string;
  group?: Group;
  project?: Project;
  memberBots: Bot[];
}

export function RoomWorkflowPanel({
  threadId,
  group,
  project,
  memberBots,
}: RoomWorkflowPanelProps) {
  const { snapshot, updateGroup, refreshSnapshot } = useAppState();
  const [busyGuardrailKey, setBusyGuardrailKey] = useState<string | null>(null);
  const [localTopMode, setLocalTopMode] = useState<WorkflowTopMode | null>(null);
  const [localPolicy, setLocalPolicy] = useState<ApprovalReleasePolicy | null>(null);

  void threadId;

  const activeTopMode: WorkflowTopMode = useMemo(() => {
    if (localTopMode) return localTopMode;
    if (
      group?.workflowTopMode === "none" ||
      group?.workflowTopMode === "discuss" ||
      group?.workflowTopMode === "execute"
    ) {
      return group.workflowTopMode;
    }
    if (group?.discussionState?.enabled) return "discuss";
    return "none";
  }, [localTopMode, group?.workflowTopMode, group?.discussionState?.enabled]);

  const discussionStyle: DiscussionStyleId = group?.discussionState?.style ?? "free";

  const rhythms = useMemo(
    () => resolveEffectiveRhythms(snapshot.coreWorkflows),
    [snapshot.coreWorkflows],
  );

  const activeRhythm = useMemo(() => {
    if (group?.activeRhythmId) {
      const found = rhythms.find((r) => r.id === group.activeRhythmId);
      if (found) return found;
    }
    return rhythms[0]!;
  }, [rhythms, group?.activeRhythmId]);

  const activeSlim = useMemo(
    () => extractSlimFieldsFromRhythm(activeRhythm),
    [activeRhythm],
  );

  const approvalPolicy: ApprovalReleasePolicy =
    localPolicy ?? group?.approvalPolicy ?? "auto_internal";

  const handleSelectTopMode = (next: WorkflowTopMode) => {
    setLocalTopMode(next);
    if (!group) return;
    const nextDisc: DiscussionChannelState = {
      enabled: next === "discuss",
      style: discussionStyle,
    };
    if (next === "none") {
      void updateGroup(group.id, {
        workflowTopMode: "none",
        activeRhythmId: null,
        workflowMode: "chat",
        discussionState: nextDisc,
      }).finally(() => setLocalTopMode(null));
    } else if (next === "discuss") {
      void updateGroup(group.id, {
        workflowTopMode: "discuss",
        activeRhythmId: null,
        workflowMode: "chat",
        discussionState: nextDisc,
      }).finally(() => setLocalTopMode(null));
    } else {
      void updateGroup(group.id, {
        ...buildGroupPatchForRhythm(activeRhythm),
        workflowTopMode: "execute",
        discussionState: nextDisc,
      }).finally(() => setLocalTopMode(null));
    }
  };

  const handleSelectDiscussionStyle = (style: DiscussionStyleId) => {
    if (!group) return;
    const nextDisc: DiscussionChannelState = {
      enabled: true,
      style,
    };
    void updateGroup(group.id, {
      workflowTopMode: "discuss",
      discussionState: nextDisc,
      activeRhythmId: null,
      workflowMode: "chat",
    });
  };

  const handlePatchActiveRhythmSlim = async (
    patch: Partial<{
      designFirst: RhythmDesignFirst;
      execution: "auto" | "direct" | "tdd" | "verify_on_edit";
      verification: "auto" | "off" | "basic_check" | "full_test";
    }>,
  ) => {
    const nextSlim = {
      ...activeSlim,
      ...patch,
      ...(patch.designFirst ? { specSplit: designFirstToSpecSplit(patch.designFirst) } : {}),
    };
    const updatedRhythm = slimFieldsToCoreWorkflowRhythm(activeRhythm, nextSlim);
    const nextList = rhythms.map((r) => (r.id === updatedRhythm.id ? updatedRhythm : r));
    await desktopApi.saveCoreWorkflows(nextList);
    if (group) {
      await updateGroup(group.id, {
        ...buildGroupPatchForRhythm(updatedRhythm),
        workflowTopMode: "execute",
      });
    }
    await refreshSnapshot();
  };

  const handleSelectApprovalPolicy = (next: ApprovalReleasePolicy) => {
    setLocalPolicy(next);
    if (!group) return;
    void updateGroup(group.id, { approvalPolicy: next }).finally(() => setLocalPolicy(null));
  };

  const guardrails = useMemo<GuardrailRowEntry[]>(() => {
    const rows: GuardrailRowEntry[] = [];
    if (project?.guardrailRules?.length) {
      for (const rule of project.guardrailRules) {
        rows.push({
          key: `project:${project.id}:${rule.id}`,
          scope: "project",
          ownerId: project.id,
          ownerLabel: project.name,
          rule,
        });
      }
    }
    for (const bot of memberBots) {
      const botRules = bot.callPolicy?.customGuardrails;
      if (!botRules?.length) continue;
      for (const rule of botRules) {
        rows.push({
          key: `bot:${bot.id}:${rule.id}`,
          scope: "bot",
          ownerId: bot.id,
          ownerLabel: bot.name,
          rule,
        });
      }
    }
    return rows;
  }, [project, memberBots]);

  const handleToggleGuardrail = async (entry: GuardrailRowEntry) => {
    if (busyGuardrailKey) return;
    setBusyGuardrailKey(entry.key);
    const nextEnabled = entry.rule.enabled === false;
    try {
      if (entry.scope === "project") {
        await desktopApi.updateProjectGuardrail(entry.ownerId, entry.rule.id, {
          enabled: nextEnabled,
        });
      } else {
        await desktopApi.updateBotGuardrail(entry.ownerId, entry.rule.id, {
          enabled: nextEnabled,
        });
      }
      await refreshSnapshot();
    } finally {
      setBusyGuardrailKey(null);
    }
  };

  const handleDeleteGuardrail = async (entry: GuardrailRowEntry) => {
    if (busyGuardrailKey) return;
    setBusyGuardrailKey(entry.key);
    try {
      if (entry.scope === "project") {
        await desktopApi.deleteProjectGuardrail(entry.ownerId, entry.rule.id);
      } else {
        await desktopApi.deleteBotGuardrail(entry.ownerId, entry.rule.id);
      }
      await refreshSnapshot();
    } finally {
      setBusyGuardrailKey(null);
    }
  };

  const currentModeMeta =
    TOP_MODE_OPTIONS.find((m) => m.value === activeTopMode) ?? TOP_MODE_OPTIONS[0]!;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto px-3 py-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {/* Section 1: 模式 (无 | 只读 | 可写) */}
      <section className="flex flex-col gap-2 pb-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">模式</span>
          <span className="text-[10.5px] text-[var(--ink-muted)]">
            {activeTopMode === "none" ? "默认零束缚" : activeTopMode === "discuss" ? "只读模式" : "可写执行"}
          </span>
        </div>

        <div
          role="radiogroup"
          aria-label="工作流模式"
          className="grid grid-cols-3 gap-0.5 rounded-[9px] p-0.5"
          style={{ border: "0.5px solid var(--edge-hairline)" }}
        >
          {TOP_MODE_OPTIONS.map((opt) => {
            const active = activeTopMode === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => handleSelectTopMode(opt.value)}
                className={cn(
                  "tp-press flex h-[28px] cursor-pointer items-center justify-center rounded-[7px] border-0 text-[12px] outline-none transition-all",
                  active
                    ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-canvas)]"
                    : "bg-transparent font-normal text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
                )}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <p className="m-0 text-[11px] leading-[1.45] text-[var(--ink-tertiary)]">
          {currentModeMeta.desc}
        </p>

        {/* When 只读: 4 discussion/read styles */}
        {activeTopMode === "discuss" ? (
          <div className="flex flex-col gap-1 pt-1">
            <span className="text-[10.5px] font-medium text-[var(--ink-tertiary)]">只读风格</span>
            <div className="grid grid-cols-2 gap-1">
              {DISCUSSION_STYLE_OPTIONS.map((opt) => {
                const active = discussionStyle === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleSelectDiscussionStyle(opt.id)}
                    className={cn(
                      "tp-press flex flex-col items-start gap-0.5 rounded-[8px] px-2 py-1.5 text-left outline-none transition-colors cursor-pointer",
                      active
                        ? "bg-[var(--bg-active)] text-[var(--ink-primary)]"
                        : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]",
                    )}
                    style={{
                      border: active
                        ? "0.5px solid var(--edge-strong)"
                        : "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <span className="text-[11.5px] font-medium leading-tight">{opt.label}</span>
                    <span className="line-clamp-1 text-[10px] text-[var(--ink-muted)]">
                      {opt.desc}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* When 可写: designFirst (4 modes) + execution & verification */}
        {activeTopMode === "execute" ? (
          <div className="flex flex-col gap-2.5 pt-1">
            {/* 先行设计 (designFirst) */}
            <div className="flex flex-col gap-1">
              <span className="text-[10.5px] font-medium text-[var(--ink-tertiary)]">先行设计</span>
              <div className="grid grid-cols-2 gap-1">
                {DESIGN_FIRST_OPTIONS.map((opt) => {
                  const active = activeSlim.designFirst === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => void handlePatchActiveRhythmSlim({ designFirst: opt.value })}
                      className={cn(
                        "tp-press flex flex-col items-start gap-0.5 rounded-[8px] px-2 py-1.5 text-left outline-none transition-colors cursor-pointer",
                        active
                          ? "bg-[var(--bg-active)] text-[var(--ink-primary)]"
                          : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]",
                      )}
                      style={{
                        border: active
                          ? "0.5px solid var(--edge-strong)"
                          : "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <span className="text-[11.5px] font-medium leading-tight">{opt.label}</span>
                      <span className="line-clamp-1 text-[10px] text-[var(--ink-muted)]">
                        {opt.desc}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 执行方式 */}
            <div className="flex flex-col gap-1">
              <span className="text-[10.5px] font-medium text-[var(--ink-tertiary)]">执行方式</span>
              <div
                className="grid grid-cols-4 gap-0.5 rounded-[8px] p-0.5"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                {EXECUTION_STYLE_OPTIONS.map((opt) => {
                  const active = activeSlim.execution === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => void handlePatchActiveRhythmSlim({ execution: opt.value })}
                      className={cn(
                        "tp-press flex h-[24px] cursor-pointer items-center justify-center rounded-[6px] border-0 text-[11px] outline-none transition-colors",
                        active
                          ? "bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]"
                          : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 验收检查 */}
            <div className="flex flex-col gap-1">
              <span className="text-[10.5px] font-medium text-[var(--ink-tertiary)]">验收检查</span>
              <div
                className="grid grid-cols-4 gap-0.5 rounded-[8px] p-0.5"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                {VERIFICATION_OPTIONS.map((opt) => {
                  const active = activeSlim.verification === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => void handlePatchActiveRhythmSlim({ verification: opt.value })}
                      className={cn(
                        "tp-press flex h-[24px] cursor-pointer items-center justify-center rounded-[6px] border-0 text-[11px] outline-none transition-colors",
                        active
                          ? "bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]"
                          : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}
      </section>

      {/* Section 2: 放行策略 (approvalPolicy) */}
      <section
        className="flex flex-col gap-2 py-3"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">放行策略</span>
        <div className="flex flex-col gap-1">
          {(
            [
              {
                value: "auto_internal" as const,
                label: "内部常规静默放行（推荐）",
              },
              {
                value: "strict" as const,
                label: "每步弹窗审批",
              },
            ] as const
          ).map((opt) => {
            const active = approvalPolicy === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => handleSelectApprovalPolicy(opt.value)}
                className={cn(
                  "tp-press flex h-[32px] w-full cursor-pointer items-center justify-between gap-2 rounded-[8px] px-2.5 text-left text-[11.5px] outline-none transition-colors",
                  active
                    ? "bg-[var(--bg-active)] font-medium text-[var(--ink-primary)]"
                    : "bg-transparent font-normal text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]",
                )}
                style={{
                  border: active
                    ? "0.5px solid var(--edge-strong)"
                    : "0.5px solid var(--edge-hairline)",
                }}
              >
                <span className="truncate">{opt.label}</span>
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{
                    background: active ? "var(--ink-primary)" : "transparent",
                    border: active ? "none" : "1px solid var(--edge-strong)",
                  }}
                />
              </button>
            );
          })}
        </div>
        <p className="m-0 text-[10.5px] leading-[1.45] text-[var(--ink-muted)]">
          高危/对外操作及 Poteto 护栏始终受保护，不会被静默放行。
        </p>
      </section>

      {/* Section 3: 生效中的 Poteto 护栏与工程铁律 */}
      <section
        className="flex flex-col gap-1.5 pt-3"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-[var(--ink-tertiary)]">
            生效中的 Poteto 护栏与工程铁律
          </span>
          <span className="tp-tabular text-[10.5px] text-[var(--ink-muted)]">
            {guardrails.filter((g) => g.rule.enabled !== false).length}/{guardrails.length}
          </span>
        </div>

        {guardrails.length === 0 ? (
          <div className="py-3 text-[11px] leading-[1.5] text-[var(--ink-muted)]">
            暂无护栏规则。在对话中纠偏 Bot 后可一键沉淀为 Poteto 护栏。
          </div>
        ) : (
          <div className="flex flex-col">
            {guardrails.map((entry, idx) => {
              const enabled = entry.rule.enabled !== false;
              const isHard = entry.rule.kind === "hard_block";
              const hits = entry.rule.hitCount ?? 0;
              const busy = busyGuardrailKey === entry.key;
              return (
                <div
                  key={entry.key}
                  className="group flex items-center justify-between gap-2 py-2"
                  style={{
                    borderTop: idx > 0 ? "0.5px solid var(--edge-hairline)" : undefined,
                  }}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    {isHard ? (
                      <ShieldAlert
                        size={12}
                        className="shrink-0"
                        style={{ color: enabled ? "var(--status-warning)" : "var(--ink-muted)" }}
                      />
                    ) : (
                      <ShieldCheck
                        size={12}
                        className="shrink-0"
                        style={{ color: enabled ? "var(--ink-secondary)" : "var(--ink-muted)" }}
                      />
                    )}
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span
                        className={cn(
                          "truncate text-[11.5px] font-medium",
                          enabled ? "text-[var(--ink-primary)]" : "text-[var(--ink-muted)] line-through",
                        )}
                        title={entry.rule.description || entry.rule.name}
                      >
                        {entry.rule.name}
                      </span>
                      <span className="truncate text-[10px] text-[var(--ink-muted)]">
                        {entry.ownerLabel}
                        {hits > 0 ? ` · 已拦截 ${hits} 次` : ""}
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <Switch
                      checked={enabled}
                      disabled={busy}
                      onChange={() => void handleToggleGuardrail(entry)}
                      label={`开关护栏 ${entry.rule.name}`}
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDeleteGuardrail(entry)}
                      title="删除护栏"
                      aria-label={`删除护栏 ${entry.rule.name}`}
                      className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--ink-muted)] opacity-0 transition-opacity hover:text-[var(--status-danger)] group-hover:opacity-100"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
