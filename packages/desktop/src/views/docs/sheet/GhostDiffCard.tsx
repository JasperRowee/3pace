/**
 * Hover card of a ghost-diff cell: old value / formula → new, the bot that wrote it, and accept / revert for the
 * cell, its column or its connected region (batch decisions go through POST /api/reviews/:id/hunks-batch).
 */
import { Check, RotateCcw } from "lucide-react";
import { formatA1Cell } from "@3pace/shared";
import type { GhostCell } from "./ghostDiff.ts";

export type GhostScope = "cell" | "column" | "region";

export function GhostDiffCard(props: {
  ghost: GhostCell;
  x: number;
  y: number;
  beforeDisplay: string;
  afterDisplay: string;
  busy?: boolean;
  readOnly?: boolean;
  onDecide: (scope: GhostScope, decision: "accept" | "reject") => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}) {
  const { ghost } = props;
  const row = (label: string, raw: string, shown: string) => (
    <div className="grid grid-cols-[34px_1fr] gap-2 text-[12px]">
      <span style={{ color: "var(--ink-tertiary)" }}>{label}</span>
      <span className="min-w-0 break-all" style={{ fontFamily: "var(--font-mono)", color: "var(--ink-primary)" }}>
        {raw === "" ? <span style={{ color: "var(--ink-muted)" }}>空</span> : raw}
        {raw.startsWith("=") && shown ? <span style={{ color: "var(--ink-tertiary)" }}> → {shown}</span> : null}
      </span>
    </div>
  );
  const btn = (scope: GhostScope, decision: "accept" | "reject", label: string) => (
    <button
      type="button"
      disabled={props.busy || props.readOnly}
      onClick={() => props.onDecide(scope, decision)}
      className="tp-focus-ring inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11.5px] transition-colors disabled:opacity-40"
      style={{
        background: decision === "accept" ? "var(--accent)" : "transparent",
        color: decision === "accept" ? "var(--accent-ink)" : "var(--ink-secondary)",
        border: decision === "accept" ? "none" : "0.5px solid var(--edge-strong)",
      }}
    >
      {decision === "accept" ? <Check size={11} /> : <RotateCcw size={11} />}
      {label}
    </button>
  );
  return (
    <div
      role="dialog"
      aria-label={`AI 改动 ${formatA1Cell(ghost.r, ghost.c)}`}
      data-ghost-card=""
      className="fixed w-[300px] rounded-[14px] p-3"
      style={{ left: props.x, top: props.y, zIndex: 60, background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)", boxShadow: "var(--shadow-popover)" }}
      onPointerEnter={props.onPointerEnter}
      onPointerLeave={props.onPointerLeave}
    >
      <div className="mb-2 flex items-center justify-between text-[11.5px]" style={{ color: "var(--ink-tertiary)" }}>
        <span className="tp-tabular font-medium" style={{ color: "var(--ink-primary)" }}>
          {formatA1Cell(ghost.r, ghost.c)}
        </span>
        <span className="truncate">{ghost.botName} 的改动</span>
      </div>
      <div className="flex flex-col gap-1.5">
        {row("原值", ghost.before, props.beforeDisplay)}
        {row("新值", ghost.after, props.afterDisplay)}
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {btn("cell", "accept", "接受")}
        {btn("cell", "reject", "还原")}
        {btn("column", "accept", "接受整列")}
        {btn("column", "reject", "还原整列")}
        {btn("region", "accept", "接受区域")}
        {btn("region", "reject", "还原区域")}
      </div>
    </div>
  );
}
