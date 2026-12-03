import React, { useState } from "react";
import type { ArtifactItem, ReviewDiffItem, TaskLineItem } from "@3pace/shared";
import { Badge, Button } from "@3pace/ui";
import { ChevronRight, FileText, RotateCcw } from "lucide-react";
import { computeSimpleDiff } from "../format.ts";

export interface InspectorTasksViewProps {
  tasks: TaskLineItem[];
  diffs: ReviewDiffItem[];
  artifacts?: ArtifactItem[];
  onRevertDiff: (diffId: string, decision: "reverted" | "accepted") => void;
  onPreviewArtifact?: (artifact: ArtifactItem) => void;
}

export function InspectorTasksView({
  tasks,
  diffs,
  artifacts = [],
  onRevertDiff,
  onPreviewArtifact,
}: InspectorTasksViewProps) {
  const [expandedDiffId, setExpandedDiffId] = useState<string | null>(null);

  if (tasks.length === 0 && diffs.length === 0 && artifacts.length === 0) {
    return <div style={{ fontSize: 13, color: "var(--ink-tertiary)" }}>暂无运行中任务、产出文件或待审变更。</div>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {tasks.map((tl) => (
        <div key={tl.id} className="tp-hairline-box" style={{ borderRadius: 12, padding: 12 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <span style={{ fontSize: 13.5, fontWeight: 600 }}>{tl.title}</span>
            <Badge tone={tl.status === "running" ? "online" : tl.status === "waiting_user" ? "warning" : "neutral"}>
              {tl.status}
            </Badge>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 5, marginTop: 8 }}>
            {tl.steps.map((s) => (
              <div
                key={s.id}
                style={{ fontSize: 12.5, color: "var(--ink-secondary)", display: "flex", justifyContent: "space-between" }}
              >
                <span>
                  {s.status === "done" ? "✓" : s.status === "running" ? "●" : "○"} {s.title}
                </span>
                <span style={{ color: "var(--ink-tertiary)" }}>{s.assigneeName}</span>
              </div>
            ))}
          </div>
          {tl.subagents.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
              {tl.subagents.map((sub) => (
                <Badge key={sub.id} tone={sub.status === "running" ? "online" : "neutral"}>
                  子代理 · {sub.role}
                </Badge>
              ))}
            </div>
          )}
        </div>
      ))}

      {artifacts.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ fontSize: 11.5, fontWeight: 500, color: "var(--m-ink-3)" }}>
            AI 产出文件 ({artifacts.length})
          </div>
          {artifacts.map((art) => (
            <button
              key={art.id}
              type="button"
              onClick={() => onPreviewArtifact?.(art)}
              className="tp-hairline-box tp-tap"
              style={{
                width: "100%",
                borderRadius: 12,
                padding: "10px 12px",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                textAlign: "left",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0, flex: 1 }}>
                <FileText size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      fontSize: 13.5,
                      fontWeight: 500,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {art.title}
                  </div>
                  <div style={{ fontSize: 11, color: "var(--m-ink-3)", marginTop: 1 }}>
                    {art.createdByName} · {art.kind.toUpperCase()}
                  </div>
                </div>
              </div>
              <ChevronRight size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
            </button>
          ))}
        </div>
      )}

      {diffs.map((diff) => {
        const lines = expandedDiffId === diff.id ? computeSimpleDiff(diff.beforeText, diff.afterText) : [];
        return (
          <div key={diff.id} className="tp-hairline-box" style={{ borderRadius: 12, padding: 12 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontSize: 13.5, fontWeight: 600 }}>{diff.targetTitle}</span>
              <span style={{ fontSize: 11.5, fontFamily: "var(--font-mono)", color: "var(--ink-secondary)" }}>
                +{diff.additions} / -{diff.deletions}
              </span>
            </div>
            <div style={{ fontSize: 12.5, color: "var(--ink-secondary)", marginTop: 4 }}>
              {diff.botName}: {diff.summary}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
              {diff.status === "pending" ? (
                <>
                  <Button size="sm" variant="secondary" onClick={() => onRevertDiff(diff.id, "reverted")}>
                    <RotateCcw size={13} /> 一键撤回
                  </Button>
                  <Button size="sm" variant="primary" onClick={() => onRevertDiff(diff.id, "accepted")}>
                    确认保留
                  </Button>
                </>
              ) : (
                <Badge>{diff.status === "reverted" ? "已撤回" : "已接受"}</Badge>
              )}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setExpandedDiffId(expandedDiffId === diff.id ? null : diff.id)}
              >
                {expandedDiffId === diff.id ? "收起 Diff" : "查看 Diff"}
              </Button>
            </div>
            {expandedDiffId === diff.id && (
              <pre
                className="tp-hairline-box"
                style={{
                  marginTop: 8,
                  padding: 8,
                  borderRadius: 8,
                  background: "var(--bg-subtle)",
                  fontFamily: "var(--font-mono)",
                  fontSize: 11.5,
                  overflowX: "auto",
                  lineHeight: 1.45,
                }}
              >
                {lines.map((l, idx) => (
                  <div key={idx} style={{ opacity: l.type === "del" ? 0.6 : 1, fontWeight: l.type === "add" ? 600 : 400 }}>
                    {l.type === "add" ? "+ " : l.type === "del" ? "- " : "  "}
                    {l.text}
                  </div>
                ))}
              </pre>
            )}
          </div>
        );
      })}
    </div>
  );
}
