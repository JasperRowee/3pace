import {
  ClipboardList,
  FileCode2,
  FileText,
  Globe,
  KeyRound,
  LayoutGrid,
  Monitor,
  Share2,
  ShieldAlert,
  Table2,
  Terminal,
  X,
} from "lucide-react";
import type { ActionCardPayload, FileContextCapsule } from "@3pace/shared";
import { BotAvatar } from "./avatar";
import { cn } from "./cn";
import { Badge, Button } from "./primitives";

export type ActionResolution = "approved_once" | "approved_always" | "denied" | "signed_in";

export interface ActionCardViewProps {
  card: ActionCardPayload;
  onResolve: (resolution: ActionResolution) => void;
  className?: string;
}

const SURFACE_META: Record<ActionCardPayload["surface"], { label: string; Icon: typeof Terminal }> = {
  shell: { label: "终端", Icon: Terminal },
  browser: { label: "浏览器", Icon: Globe },
  mini_app: { label: "小程序", Icon: LayoutGrid },
  file_share: { label: "文件共享", Icon: Share2 },
  os_control: { label: "操作系统", Icon: Monitor },
};

const STATUS_META: Record<
  ActionCardPayload["status"],
  { label: string; tone: "neutral" | "online" | "warning" | "danger" }
> = {
  pending: { label: "等你确认", tone: "warning" },
  approved_once: { label: "已允许一次", tone: "online" },
  approved_session: { label: "本会话已允许", tone: "online" },
  approved_always: { label: "已一直允许", tone: "online" },
  signed_in: { label: "已登录", tone: "online" },
  denied: { label: "已拒绝", tone: "danger" },
};

export function ActionCardView({ card, onResolve, className }: ActionCardViewProps) {
  const isExecutionPlan = card.kind === "execution_plan";
  const surface = SURFACE_META[card.surface];
  const SurfaceIcon = isExecutionPlan ? ClipboardList : surface.Icon;
  const statusInfo = isExecutionPlan
    ? card.status === "pending"
      ? { label: "待确认", tone: "warning" as const }
      : card.status === "denied"
        ? { label: "已取消", tone: "neutral" as const }
        : { label: "已确认开工", tone: "online" as const }
    : STATUS_META[card.status];
  const KindIcon = isExecutionPlan
    ? ClipboardList
    : card.kind === "login_required"
      ? KeyRound
      : ShieldAlert;

  return (
    <div
      className={cn("tp-surface", className)}
      style={{
        borderRadius: 16,
        padding: "12px 14px",
        display: "flex",
        flexDirection: "column",
        gap: 9,
        width: "100%",
        maxWidth: isExecutionPlan ? "min(500px, 100%)" : "min(440px, 100%)",
        minWidth: 0,
        boxSizing: "border-box",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <BotAvatar bot={{ id: card.botId, name: card.botName }} size={20} staticOnly={card.status !== "pending"} />
          <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-primary)", whiteSpace: "nowrap" }}>
            {card.botName}
          </span>
          <span style={{ color: "var(--ink-muted)", fontSize: 11 }}>·</span>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              fontSize: 11,
              color: "var(--ink-tertiary)",
              whiteSpace: "nowrap",
            }}
          >
            <SurfaceIcon size={11.5} />
            {isExecutionPlan ? "执行方案待确认" : surface.label}
          </span>
        </div>
        <Badge tone={statusInfo.tone}>{statusInfo.label}</Badge>
      </div>

      <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
        <span
          style={{
            marginTop: 1,
            width: 22,
            height: 22,
            borderRadius: 6,
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--ink-secondary)",
            flexShrink: 0,
          }}
        >
          <KindIcon size={12.5} />
        </span>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 12.5, fontWeight: 550, color: "var(--ink-primary)", lineHeight: 1.35 }}>
            {card.kind === "login_required" ? `需要登录 · ${card.targetName}` : card.targetName}
          </div>
          {card.actionSummary ? (
            <div style={{ marginTop: 2, fontSize: 12, color: "var(--ink-secondary)", lineHeight: 1.45 }}>
              {card.actionSummary}
            </div>
          ) : null}
        </div>
      </div>

      {isExecutionPlan && card.planSteps && card.planSteps.length > 0 ? (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 5,
            padding: "8px 10px",
            borderRadius: 10,
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          {card.planSteps.map((step, idx) => (
            <div
              key={`${idx}-${step.slice(0, 24)}`}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 7,
                fontSize: 12,
                lineHeight: 1.45,
                color: "var(--ink-primary)",
              }}
            >
              <span
                className="tp-tabular"
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  color: "var(--ink-tertiary)",
                  minWidth: 16,
                  paddingTop: 1,
                  flexShrink: 0,
                }}
              >
                {idx + 1}.
              </span>
              <span style={{ minWidth: 0, flex: 1, wordBreak: "break-word" }}>{step}</span>
            </div>
          ))}
        </div>
      ) : null}

      {isExecutionPlan && card.planDispatches && card.planDispatches.length > 0 ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
          <div
            style={{
              fontSize: 11,
              fontWeight: 550,
              color: "var(--ink-tertiary)",
              letterSpacing: "0.01em",
            }}
          >
            预计派单分工
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {card.planDispatches.map((dispatch, idx) => (
              <div
                key={`${idx}-${dispatch.botName}`}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 6,
                  padding: "6px 8px",
                  borderRadius: 8,
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    flexShrink: 0,
                    paddingTop: 1,
                  }}
                >
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      height: 18,
                      padding: "0 6px",
                      borderRadius: 5,
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      fontSize: 11,
                      fontWeight: 600,
                      color: "var(--ink-primary)",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {dispatch.botName}
                  </span>
                  {dispatch.model ? (
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        height: 18,
                        padding: "0 5px",
                        borderRadius: 5,
                        background: "var(--bg-canvas)",
                        border: "0.5px solid var(--edge-hairline)",
                        fontFamily: "var(--font-mono)",
                        fontSize: 10,
                        color: "var(--ink-tertiary)",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {dispatch.model}
                    </span>
                  ) : null}
                </span>
                <span
                  style={{
                    minWidth: 0,
                    flex: 1,
                    fontSize: 11.5,
                    lineHeight: 1.45,
                    color: "var(--ink-secondary)",
                    wordBreak: "break-word",
                  }}
                >
                  {dispatch.task}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {card.status === "pending" ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 6,
            paddingTop: 8,
            borderTop: "0.5px solid var(--edge-hairline)",
          }}
        >
          {isExecutionPlan ? (
            <>
              <Button variant="primary" size="xs" onClick={() => onResolve("approved_once")}>
                确认开工
              </Button>
              <Button variant="secondary" size="xs" onClick={() => onResolve("denied")}>
                取消
              </Button>
            </>
          ) : card.kind === "login_required" ? (
            <>
              <Button variant="primary" size="xs" onClick={() => onResolve("signed_in")}>
                已登录，继续
              </Button>
              <Button variant="ghost" size="xs" onClick={() => onResolve("denied")}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button variant="primary" size="xs" onClick={() => onResolve("approved_once")}>
                允许这一次
              </Button>
              <Button variant="secondary" size="xs" onClick={() => onResolve("approved_always")}>
                一直允许
              </Button>
              <Button variant="danger" size="xs" onClick={() => onResolve("denied")}>
                拒绝
              </Button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

export interface ContextCapsuleChipProps {
  capsule: FileContextCapsule;
  onRemove?: () => void;
  onClick?: () => void;
  className?: string;
}

const CAPSULE_ICON: Record<FileContextCapsule["targetKind"], typeof FileText> = {
  doc: FileText,
  sheet: Table2,
  local_file: FileCode2,
};

export function ContextCapsuleChip({ capsule, onRemove, onClick, className }: ContextCapsuleChipProps) {
  const Icon = CAPSULE_ICON[capsule.targetKind];

  return (
    <span
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={
        onClick
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onClick();
              }
            }
          : undefined
      }
      className={cn("tp-focus-ring", className)}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        height: 23,
        padding: "0 7px",
        borderRadius: 6,
        background: "var(--bg-subtle)",
        color: "var(--ink-primary)",
        border: "0.5px solid var(--edge-strong)",
        fontSize: 11.5,
        fontWeight: 500,
        maxWidth: 260,
        cursor: onClick ? "pointer" : "default",
        userSelect: "none",
      }}
    >
      <Icon size={12} style={{ color: "var(--ink-secondary)", flexShrink: 0 }} />
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{capsule.title}</span>
      {capsule.selectionLabel ? (
        <span
          className="tp-tabular"
          style={{
            padding: "0 4px",
            borderRadius: 3.5,
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            fontFamily: "var(--font-mono)",
            fontSize: 10.5,
            color: "var(--ink-secondary)",
            flexShrink: 0,
          }}
        >
          {capsule.selectionLabel}
        </span>
      ) : null}
      {onRemove ? (
        <button
          type="button"
          aria-label={`移除 ${capsule.title}`}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: 14,
            height: 14,
            padding: 0,
            marginLeft: 1,
            border: 0,
            borderRadius: 3,
            background: "transparent",
            color: "var(--ink-tertiary)",
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          <X size={11} />
        </button>
      ) : null}
    </span>
  );
}
