import { CircleStop, Check, ChevronRight, Circle, Minus, Pause, TimerOff, X } from "lucide-react";
import { memo, useId, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";

export type WorkflowStripStatus =
  | "proposed" | "queued" | "running" | "waiting_approval" | "timeout"
  | "completed" | "failed" | "cancelled" | "interrupted";

export type WorkflowStripStepState =
  | "queued" | "running" | "waiting_approval" | "completed" | "failed" | "cancelled" | "interrupted";

export interface WorkflowStripRun {
  readonly id: string;
  readonly title: string;
  readonly status: WorkflowStripStatus;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
}

export interface WorkflowStripStep {
  readonly id: string;
  readonly label: string;
  readonly state: WorkflowStripStepState;
  readonly botName: string | null;
  readonly detail: string | null;
  readonly turnId: string | null;
}

export interface PureWorkflowStripProps {
  readonly run: WorkflowStripRun;
  readonly steps: readonly WorkflowStripStep[];
  readonly hot: boolean;
  readonly onApprove?: (runId: string) => void | Promise<void>;
  readonly onStop?: (runId: string) => void | Promise<void>;
  readonly onOpenStep?: (step: WorkflowStripStep) => void;
}

export const AUTO_EXPAND_STATUSES: ReadonlySet<WorkflowStripStatus> = new Set([
  "proposed", "waiting_approval", "timeout",
]);
export function shouldAutoExpand(status: WorkflowStripStatus): boolean {
  return AUTO_EXPAND_STATUSES.has(status);
}

type Tone = "live" | "attention" | "done" | "failed" | "stopped";

const LIVE = new Set<WorkflowStripStatus>(["queued", "running"]);
const TERMINAL = new Set<WorkflowStripStatus>(["completed", "failed", "cancelled", "interrupted"]);
const STOPPABLE = new Set<WorkflowStripStatus>(["queued", "running", "waiting_approval", "timeout"]);
const STATUS_LABEL: Record<WorkflowStripStatus, string> = {
  proposed: "待开工", queued: "排队中", running: "运行中", waiting_approval: "待批准",
  timeout: "已超时", completed: "已完成", failed: "失败", cancelled: "已停止", interrupted: "已中断",
};

const ROOT_STYLE: CSSProperties = { background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)", borderRadius: 10, overflow: "hidden" };
const ROOT_BREATHING_STYLE: CSSProperties = { ...ROOT_STYLE, border: "0.5px solid color-mix(in srgb, var(--tp-bot-accent, var(--ink-muted)) 28%, var(--edge-hairline))" };
const PRIMARY_PILL: CSSProperties = { background: "var(--accent)", color: "var(--accent-ink)", borderRadius: 999, border: "none" };
const GHOST_PILL: CSSProperties = { background: "transparent", color: "var(--ink-secondary)", border: "0.5px solid var(--edge-strong)", borderRadius: 999 };
const STEP_LIST_STYLE: CSSProperties = { borderTop: "0.5px solid var(--edge-hairline)", padding: "4px 0 6px" };
const STEP_GRID_STYLE: CSSProperties = { gridTemplateColumns: "14px 18px 1fr auto" };
const GLYPH_BOX = "inline-flex h-[14px] w-[14px] shrink-0 items-center justify-center";
const PILL_CLASS =
  "tp-press inline-flex h-6 shrink-0 cursor-pointer items-center justify-center px-2.5 text-[12px] font-medium leading-none whitespace-nowrap outline-none focus-visible:shadow-[0_0_0_2px_var(--edge-strong)] disabled:cursor-not-allowed disabled:opacity-50";

function toneOf(status: WorkflowStripStatus): Tone {
  if (LIVE.has(status)) return "live";
  if (status === "completed") return "done";
  if (status === "failed") return "failed";
  if (status === "cancelled" || status === "interrupted") return "stopped";
  return "attention";
}

function displayStepState(step: WorkflowStripStep, runStatus: WorkflowStripStatus): WorkflowStripStepState {
  if (TERMINAL.has(runStatus) && (step.state === "queued" || step.state === "running" || step.state === "waiting_approval")) {
    return "cancelled";
  }
  return step.state;
}

function fmtDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor((totalSec % 3600) / 60);
  if (totalSec < 3600) return `${mins}m ${String(totalSec % 60).padStart(2, "0")}s`;
  return `${Math.floor(totalSec / 3600)}h ${String(mins).padStart(2, "0")}m`;
}

function durationOf(run: WorkflowStripRun): string | null {
  if (run.startedAt === null || run.endedAt === null) return null;
  if (!Number.isFinite(run.startedAt) || !Number.isFinite(run.endedAt) || run.endedAt < run.startedAt) return null;
  return fmtDuration(run.endedAt - run.startedAt);
}

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const mql = window.matchMedia(REDUCED_MOTION_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

function getReducedMotionSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

const getReducedMotionServerSnapshot = (): boolean => false;

function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, getReducedMotionSnapshot, getReducedMotionServerSnapshot);
}

function GlyphBox({ color, children }: { color?: string; children: ReactNode }): ReactNode {
  return <span aria-hidden="true" className={GLYPH_BOX} style={color ? { color } : undefined}>{children}</span>;
}

function StepGlyph({ state, breathing }: { state: WorkflowStripStepState; breathing: boolean }): ReactNode {
  if (state === "running") {
    return (
      <GlyphBox>
        <span style={{
          width: 6, height: 6, borderRadius: 999, background: "var(--tp-bot-accent, var(--ink-muted))",
          animation: breathing ? "tp-bot-halo-breathe 2.4s var(--ease-out) infinite" : undefined,
        }} />
      </GlyphBox>
    );
  }
  if (state === "completed") return <GlyphBox color="var(--status-online)"><Check size={13} strokeWidth={2} /></GlyphBox>;
  if (state === "queued") return <GlyphBox color="var(--ink-muted)"><Circle size={12} strokeWidth={1.9} /></GlyphBox>;
  if (state === "waiting_approval") return <GlyphBox color="var(--status-warning)"><Pause size={13} strokeWidth={1.9} /></GlyphBox>;
  if (state === "failed") return <GlyphBox color="var(--status-danger)"><X size={13} strokeWidth={2} /></GlyphBox>;
  return <GlyphBox color="var(--ink-tertiary)"><Minus size={13} strokeWidth={2} /></GlyphBox>;
}

function HeaderGlyph({ status, breathing }: { status: WorkflowStripStatus; breathing: boolean }): ReactNode {
  if (status === "cancelled" || status === "interrupted") {
    return <GlyphBox color="var(--ink-tertiary)"><CircleStop size={13} strokeWidth={1.9} /></GlyphBox>;
  }
  if (status === "timeout") return <GlyphBox color="var(--status-warning)"><TimerOff size={13} strokeWidth={1.9} /></GlyphBox>;
  if (status === "proposed") return <GlyphBox color="var(--ink-tertiary)"><Circle size={12} strokeWidth={1.9} /></GlyphBox>;
  return <StepGlyph state={status} breathing={breathing} />;
}

export const PureWorkflowStrip = memo(function PureWorkflowStrip(props: PureWorkflowStripProps): ReactNode {
  const { run, steps, hot, onApprove, onStop, onOpenStep } = props;
  const tone = toneOf(run.status);
  const reduced = usePrefersReducedMotion();
  const breathing = hot && tone === "live" && !reduced;

  const [manual, setManual] = useState<boolean | null>(null);
  const [seen, setSeen] = useState<WorkflowStripStatus>(run.status);
  const [pending, setPending] = useState<"approve" | "stop" | null>(null);
  if (seen !== run.status) { setSeen(run.status); setManual(null); setPending(null); }

  const expandable = steps.length > 0;
  const expanded = expandable && (manual ?? (shouldAutoExpand(run.status) || TERMINAL.has(run.status)));
  const done = steps.filter((s) => s.state === "completed").length;
  const current = TERMINAL.has(run.status)
    ? null
    : (steps.find((s) => s.state === "running" || s.state === "waiting_approval") ??
      steps.find((s) => s.state === "queued") ?? null);
  const tail = durationOf(run) ?? (current?.label || null);
  const meta = `${STATUS_LABEL[run.status]} · ${done}/${steps.length}${tail ? ` · ${tail}` : ""}`;
  const listId = useId();

  const act = (e: { stopPropagation(): void }, kind: "approve" | "stop", fn: (runId: string) => void | Promise<void>) => {
    e.stopPropagation();
    if (pending === kind) return;
    setPending(kind);
    try { Promise.resolve(fn(run.id)).catch(() => setPending(null)); } catch { setPending(null); }
  };

  return (
    <section data-run-id={run.id} data-status={run.status} data-tone={tone} style={breathing ? ROOT_BREATHING_STYLE : ROOT_STYLE}>
      <div className="flex h-8 items-center gap-2 pl-2.5 pr-1.5">
        <button
          type="button" aria-expanded={expandable ? expanded : undefined} aria-controls={expandable ? listId : undefined}
          disabled={!expandable} onClick={() => setManual(!expanded)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-[6px] text-left outline-none enabled:cursor-pointer disabled:cursor-default focus-visible:shadow-[0_0_0_2px_var(--edge-strong)]"
        >
          <HeaderGlyph status={run.status} breathing={breathing} />
          <span className="min-w-0 truncate text-[13px] font-medium" style={{ color: "var(--ink-primary)" }}>
            {run.title.trim().length > 0 ? run.title : "工作流"}
          </span>
          <span className="max-w-[55%] shrink-0 truncate text-[12px] tabular-nums" style={{ color: "var(--ink-tertiary)" }}>
            {meta}
          </span>
          {expandable && (
            <ChevronRight
              size={14} aria-hidden="true" className="ml-auto shrink-0"
              style={{ color: "var(--ink-muted)", transform: expanded ? "rotate(90deg)" : "rotate(0deg)", transition: "transform 160ms var(--ease-out)" }}
            />
          )}
        </button>
        {onApprove && (run.status === "proposed" || run.status === "waiting_approval") && (
          <button type="button" disabled={pending === "approve"} onClick={(e) => act(e, "approve", onApprove)} className={PILL_CLASS} style={PRIMARY_PILL}>
            {run.status === "proposed" ? "开工" : "批准"}
          </button>
        )}
        {onStop && STOPPABLE.has(run.status) && (
          <button type="button" disabled={pending === "stop"} onClick={(e) => act(e, "stop", onStop)} className={`${PILL_CLASS} hover:bg-[var(--bg-hover)]`} style={GHOST_PILL}>
            {pending === "stop" ? "停止中…" : "停止"}
          </button>
        )}
      </div>
      {expanded && (
        <ol id={listId} className="m-0 list-none" style={STEP_LIST_STYLE}>
          {steps.map((s, i) => {
            const stepState = displayStepState(s, run.status);
            const rowClass = "grid w-full items-center gap-x-2 gap-y-0.5 px-2.5 py-1 text-left";
            const cells = (
              <>
                <StepGlyph state={stepState} breathing={breathing} />
                <span className="text-[11px] tabular-nums" style={{ color: "var(--ink-muted)" }}>{i + 1}</span>
                <span className="min-w-0 truncate text-[12.5px]" style={{ color: "var(--ink-secondary)" }}>{s.label}</span>
                <span className="shrink-0 text-[11.5px]" style={{ color: "var(--ink-tertiary)" }}>{s.botName ?? ""}</span>
                {s.detail && (
                  <span className="min-w-0 line-clamp-1 text-[11.5px]" style={{ gridColumn: "3 / -1", color: "var(--ink-muted)" }} title={s.detail}>
                    {s.detail}
                  </span>
                )}
              </>
            );
            return (
              <li key={s.id} data-step-id={s.id} data-step-state={stepState}>
                {onOpenStep ? (
                  <button
                    type="button" onClick={() => onOpenStep(s)} style={STEP_GRID_STYLE}
                    className={`${rowClass} cursor-pointer rounded-[6px] outline-none hover:bg-[var(--bg-hover)] focus-visible:shadow-[0_0_0_2px_var(--edge-strong)]`}
                  >
                    {cells}
                  </button>
                ) : (
                  <div className={rowClass} style={STEP_GRID_STYLE}>{cells}</div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
});
