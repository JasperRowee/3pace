import React, { useMemo, useState } from "react";
import type {
  AppBootstrapSnapshot,
  WorkflowNetDefinition,
  WorkflowNetNodeRunState,
  WorkflowNetRun,
} from "@3pace/shared";
import { Check, GitBranch, Loader2, Play, Sparkles, X } from "lucide-react";
import type { MobileApiClient } from "../api.ts";

export interface MobileWorkflowNetSheetProps {
  open: boolean;
  threadId: string;
  projectId?: string | null;
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  onClose: () => void;
}

function summarizeTrigger(net: WorkflowNetDefinition): string {
  const trigger = net.nodes.find((n) => n.type === "trigger");
  if (!trigger) return "常驻监听";
  const c = trigger.config ?? {};
  switch (c.triggerKind) {
    case "email":
      return c.matchFilter?.trim() ? `邮件: ${c.matchFilter.trim()}` : "邮件触发";
    case "cron":
      return c.schedule?.trim() ? `定时: ${c.schedule.trim()}` : "定时触发";
    case "webhook":
      return c.matchFilter?.trim() ? `Webhook: ${c.matchFilter.trim()}` : "Webhook";
    case "script_fail":
      return "脚本报错触发";
    default:
      return "手动触发";
  }
}

function runStatusMeta(status: WorkflowNetRun["status"]): { label: string; color: string } {
  switch (status) {
    case "running":
      return { label: "运行中", color: "#3b82f6" };
    case "waiting_gate":
      return { label: "待拍板", color: "#f43f5e" };
    case "completed":
      return { label: "已结束", color: "#10b981" };
    case "failed":
      return { label: "失败", color: "#ef4444" };
    case "cancelled":
      return { label: "已取消", color: "var(--m-ink-3)" };
  }
}

function nodeRunDotColor(status?: WorkflowNetNodeRunState["status"]): string {
  switch (status) {
    case "running":
      return "#3b82f6";
    case "waiting_gate":
      return "#f43f5e";
    case "done":
      return "#10b981";
    case "failed":
      return "#ef4444";
    default:
      return "var(--m-border)";
  }
}

const FALLBACK_MOBILE_PRESETS: ReadonlyArray<{ key: string; name: string; prompt: string }> = [
  {
    key: "mobile-preset-design-parallel-gate",
    name: "设计→并行派单→审批",
    prompt: "先设计方案，再并行派单给多个 Bot 执行，最后找我审批拍板",
  },
  {
    key: "mobile-preset-loop-research-doc",
    name: "循环调研→写文档",
    prompt: "循环调研收集信息并验证，然后整理输出写入文档",
  },
];

export function MobileWorkflowNetSheet({
  open,
  threadId,
  projectId,
  snapshot,
  api,
  onClose,
}: MobileWorkflowNetSheetProps) {
  const [promptInput, setPromptInput] = useState("");
  const [generating, setGenerating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const allNets = snapshot.workflowNets ?? [];

  const netById = useMemo(() => {
    const m = new Map<string, WorkflowNetDefinition>();
    for (const n of allNets) m.set(n.id, n);
    return m;
  }, [allNets]);

  const standingNets = useMemo(
    () =>
      allNets
        .filter((n) => n.kind === "standing")
        .sort((a, b) => Number(b.enabled) - Number(a.enabled) || b.updatedAt - a.updatedAt),
    [allNets],
  );

  const runTemplates = useMemo(
    () =>
      allNets
        .filter((n) => n.kind === "run")
        .sort((a, b) => Number(Boolean(b.builtIn)) - Number(Boolean(a.builtIn)) || b.updatedAt - a.updatedAt),
    [allNets],
  );

  const threadRuns = useMemo(() => {
    const runs = (snapshot.workflowNetRuns ?? []).filter(
      (r) => r.threadId === threadId || !r.threadId,
    );
    return [...runs].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8);
  }, [snapshot.workflowNetRuns, threadId]);

  if (!open) return null;

  const handleGenerate = async () => {
    const prompt = promptInput.trim();
    if (!prompt || generating) return;
    setGenerating(true);
    setFeedback(null);
    try {
      const res = await api.generateWorkflowNet({
        prompt,
        threadId,
        projectId: projectId ?? null,
      });
      if (!res.ok || !res.net) {
        setFeedback({ kind: "error", text: res.error ?? "生成失败" });
        return;
      }
      setPromptInput("");
      setFeedback({ kind: "ok", text: `已生成「${res.net.name}」` });
    } finally {
      setGenerating(false);
    }
  };

  const handleToggleStanding = async (net: WorkflowNetDefinition) => {
    if (busyId) return;
    setBusyId(net.id);
    try {
      await api.updateWorkflowNet(net.id, { enabled: !net.enabled });
    } finally {
      setBusyId(null);
    }
  };

  const handleRunNet = async (net: WorkflowNetDefinition) => {
    if (busyId) return;
    setBusyId(net.id);
    setFeedback(null);
    try {
      const res = await api.runWorkflowNet(net.id, {
        threadId,
        requesterName: snapshot.me.name,
      });
      if (res.ok) {
        setFeedback({ kind: "ok", text: `已启动「${net.name}」` });
      } else {
        setFeedback({ kind: "error", text: res.error ?? "启动失败" });
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleRunPreset = async (preset: (typeof FALLBACK_MOBILE_PRESETS)[number]) => {
    if (busyId) return;
    setBusyId(preset.key);
    setFeedback(null);
    try {
      const gen = await api.generateWorkflowNet({
        prompt: preset.prompt,
        threadId,
        projectId: projectId ?? null,
      });
      if (!gen.ok || !gen.net) {
        setFeedback({ kind: "error", text: gen.error ?? "创建模板失败" });
        return;
      }
      const run = await api.runWorkflowNet(gen.net.id, {
        threadId,
        requesterName: snapshot.me.name,
      });
      if (run.ok) {
        setFeedback({ kind: "ok", text: `已启动「${gen.net.name}」` });
      } else {
        setFeedback({ kind: "error", text: run.error ?? "启动失败" });
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleResolveGate = async (run: WorkflowNetRun, decision: "approve" | "reject") => {
    if (busyId) return;
    setBusyId(run.id);
    setFeedback(null);
    try {
      const res = await api.resolveWorkflowNetGate(run.id, decision);
      if (res.ok) {
        setFeedback({ kind: "ok", text: decision === "approve" ? "已通过审批" : "已驳回" });
      } else {
        setFeedback({ kind: "error", text: res.error ?? "审批操作失败" });
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="tp-sheet-backdrop" onClick={onClose}>
      <div
        className="tp-sheet-panel tp-safe-bottom"
        style={{ maxHeight: "82vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="tp-hairline-b"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "13px 16px 11px",
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
            <GitBranch size={15} style={{ color: "var(--m-ink-2)" }} />
            <span style={{ fontSize: 15.5, fontWeight: 700, letterSpacing: "-0.015em" }}>
              工作流网络
            </span>
          </div>
          <button
            type="button"
            className="tp-tap"
            onClick={onClose}
            aria-label="关闭工作流网络"
            style={{
              border: "none",
              background: "transparent",
              color: "var(--m-ink-3)",
              minWidth: 32,
              minHeight: 32,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Scrollable Body */}
        <div
          className="tp-scroll-y"
          style={{
            padding: "12px 16px 18px",
            display: "flex",
            flexDirection: "column",
            gap: 14,
            flex: 1,
            minHeight: 0,
          }}
        >
          {/* 1-line 一句话生成工作流 */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 7,
                padding: "5px 6px 5px 10px",
                borderRadius: 11,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
              }}
            >
              <Sparkles size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
              <input
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleGenerate();
                  }
                }}
                placeholder="一句话生成：如收到 Bit2Go 邮件交给 Simon 分析"
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 30,
                  border: "none",
                  outline: "none",
                  background: "transparent",
                  fontSize: 13,
                  color: "var(--m-ink)",
                }}
              />
              <button
                type="button"
                disabled={!promptInput.trim() || generating}
                onClick={() => void handleGenerate()}
                className="tp-tap"
                style={{
                  height: 28,
                  minHeight: 28,
                  padding: "0 11px",
                  borderRadius: 8,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 12,
                  fontWeight: 600,
                  opacity: !promptInput.trim() || generating ? 0.45 : 1,
                  flexShrink: 0,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                {generating ? <Loader2 size={12} className="animate-spin" /> : "生成"}
              </button>
            </div>
            {feedback && (
              <div
                style={{
                  fontSize: 11.5,
                  color: feedback.kind === "ok" ? "#10b981" : "#ef4444",
                  paddingLeft: 2,
                }}
              >
                {feedback.text}
              </div>
            )}
          </div>

          {/* 运行中工作流 */}
          <section style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ fontSize: 11.5, fontWeight: 650, color: "var(--m-ink-3)" }}>
              运行中工作流
            </div>
            {threadRuns.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--m-ink-3)", padding: "4px 0" }}>
                当前会话暂无运行中的工作流
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column" }}>
                {threadRuns.map((run, idx) => {
                  const status = runStatusMeta(run.status);
                  const linkedNet = netById.get(run.netId);
                  const steps = linkedNet
                    ? linkedNet.nodes.map((n) => ({ id: n.id, label: n.label }))
                    : Object.keys(run.nodeStates ?? {}).map((id) => ({ id, label: id }));
                  const busy = busyId === run.id;

                  return (
                    <div
                      key={run.id}
                      className={idx > 0 ? "tp-hairline-t" : undefined}
                      style={{
                        padding: "10px 0",
                        display: "flex",
                        flexDirection: "column",
                        gap: 7,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                          <span
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 999,
                              background: status.color,
                              flexShrink: 0,
                            }}
                          />
                          <span
                            style={{
                              fontSize: 13.5,
                              fontWeight: 600,
                              color: "var(--m-ink)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {run.netName}
                          </span>
                        </div>
                        <span
                          style={{
                            fontSize: 11.5,
                            fontWeight: 600,
                            color: status.color,
                            flexShrink: 0,
                          }}
                        >
                          {status.label}
                        </span>
                      </div>

                      {steps.length > 0 && (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                          {steps.map((step) => {
                            const st = run.nodeStates?.[step.id]?.status;
                            return (
                              <span
                                key={step.id}
                                style={{
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 4,
                                  padding: "2px 7px",
                                  borderRadius: 6,
                                  border: "0.5px solid var(--m-border)",
                                  fontSize: 11,
                                  color: "var(--m-ink-2)",
                                }}
                              >
                                <span
                                  style={{
                                    width: 6,
                                    height: 6,
                                    borderRadius: 999,
                                    background: nodeRunDotColor(st),
                                  }}
                                />
                                <span>{step.label}</span>
                              </span>
                            );
                          })}
                        </div>
                      )}

                      {run.status === "waiting_gate" && (
                        <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 2 }}>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleResolveGate(run, "approve")}
                            className="tp-tap"
                            style={{
                              height: 30,
                              minHeight: 30,
                              padding: "0 14px",
                              borderRadius: 9,
                              border: "none",
                              background: "var(--m-capsule-bg)",
                              color: "var(--m-capsule-ink)",
                              fontSize: 12.5,
                              fontWeight: 600,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              opacity: busy ? 0.5 : 1,
                            }}
                          >
                            <Check size={12.5} />
                            <span>通过</span>
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleResolveGate(run, "reject")}
                            className="tp-tap"
                            style={{
                              height: 30,
                              minHeight: 30,
                              padding: "0 12px",
                              borderRadius: 9,
                              border: "0.5px solid var(--m-border)",
                              background: "transparent",
                              color: "var(--m-ink-2)",
                              fontSize: 12.5,
                              fontWeight: 500,
                              opacity: busy ? 0.5 : 1,
                            }}
                          >
                            驳回
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 常驻工作流 */}
          <section
            className="tp-hairline-t"
            style={{ paddingTop: 12, display: "flex", flexDirection: "column", gap: 4 }}
          >
            <div style={{ fontSize: 11.5, fontWeight: 650, color: "var(--m-ink-3)", marginBottom: 2 }}>
              常驻工作流（长期监听）
            </div>
            {standingNets.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--m-ink-3)", padding: "4px 0" }}>
                暂无常驻工作流
              </div>
            ) : (
              standingNets.map((net, idx) => {
                const busy = busyId === net.id;
                return (
                  <div
                    key={net.id}
                    className={idx > 0 ? "tp-hairline-t" : undefined}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      padding: "9px 0",
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          fontSize: 13.5,
                          fontWeight: 560,
                          color: net.enabled ? "var(--m-ink)" : "var(--m-ink-3)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {net.name}
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 1 }}>
                        {summarizeTrigger(net)} · {net.nodes.length} 节点
                      </div>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRunNet(net)}
                        className="tp-tap"
                        style={{
                          height: 26,
                          minHeight: 26,
                          padding: "0 9px",
                          borderRadius: 7,
                          border: "0.5px solid var(--m-border)",
                          background: "transparent",
                          color: "var(--m-ink-2)",
                          fontSize: 11.5,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                        }}
                      >
                        <Play size={10} />
                        <span>触发</span>
                      </button>

                      {/* Clean iOS toggle switch */}
                      <button
                        type="button"
                        role="switch"
                        aria-checked={net.enabled}
                        aria-label={`开关 ${net.name}`}
                        disabled={busy}
                        onClick={() => void handleToggleStanding(net)}
                        style={{
                          width: 40,
                          height: 24,
                          borderRadius: 999,
                          border: "none",
                          padding: 2,
                          background: net.enabled ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: net.enabled ? "flex-end" : "flex-start",
                          cursor: "pointer",
                          transition: "background 150ms ease",
                        }}
                      >
                        <span
                          style={{
                            width: 20,
                            height: 20,
                            borderRadius: 999,
                            background: net.enabled ? "var(--m-capsule-ink)" : "var(--m-surface)",
                            boxShadow: "0 1px 2px rgba(0,0,0,0.18)",
                          }}
                        />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </section>

          {/* 一次性工作流模板 */}
          <section
            className="tp-hairline-t"
            style={{ paddingTop: 12, display: "flex", flexDirection: "column", gap: 4 }}
          >
            <div style={{ fontSize: 11.5, fontWeight: 650, color: "var(--m-ink-3)", marginBottom: 2 }}>
              一次性工作流模板
            </div>
            {runTemplates.length > 0
              ? runTemplates.map((tpl, idx) => {
                  const busy = busyId === tpl.id;
                  return (
                    <div
                      key={tpl.id}
                      className={idx > 0 ? "tp-hairline-t" : undefined}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        padding: "9px 0",
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontSize: 13.5,
                            fontWeight: 560,
                            color: "var(--m-ink)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {tpl.name}
                        </div>
                        <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 1 }}>
                          {tpl.nodes.length} 节点
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRunNet(tpl)}
                        className="tp-tap"
                        style={{
                          height: 28,
                          minHeight: 28,
                          padding: "0 11px",
                          borderRadius: 8,
                          border: "none",
                          background: "var(--m-capsule-bg)",
                          color: "var(--m-capsule-ink)",
                          fontSize: 12,
                          fontWeight: 560,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          flexShrink: 0,
                          opacity: busy ? 0.5 : 1,
                        }}
                      >
                        {busy ? <Loader2 size={11} className="animate-spin" /> : <Play size={10.5} />}
                        <span>拉起运行</span>
                      </button>
                    </div>
                  );
                })
              : FALLBACK_MOBILE_PRESETS.map((preset, idx) => {
                  const busy = busyId === preset.key;
                  return (
                    <div
                      key={preset.key}
                      className={idx > 0 ? "tp-hairline-t" : undefined}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        padding: "9px 0",
                      }}
                    >
                      <span
                        style={{
                          fontSize: 13.5,
                          fontWeight: 560,
                          color: "var(--m-ink)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {preset.name}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRunPreset(preset)}
                        className="tp-tap"
                        style={{
                          height: 28,
                          minHeight: 28,
                          padding: "0 11px",
                          borderRadius: 8,
                          border: "none",
                          background: "var(--m-capsule-bg)",
                          color: "var(--m-capsule-ink)",
                          fontSize: 12,
                          fontWeight: 560,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          flexShrink: 0,
                          opacity: busy ? 0.5 : 1,
                        }}
                      >
                        {busy ? <Loader2 size={11} className="animate-spin" /> : <Play size={10.5} />}
                        <span>拉起运行</span>
                      </button>
                    </div>
                  );
                })}
          </section>
        </div>
      </div>
    </div>
  );
}
