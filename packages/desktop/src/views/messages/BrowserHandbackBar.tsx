import { useState, type JSX } from "react";

export type BrowserDriver = "ai" | "human" | "idle";
export type HandoffReason =
  | "login_required"
  | "captcha_required"
  | "otp_manual"
  | "user_takeover"
  | "sensitive_confirm";
export type PreconditionState = "ok" | "session_expired" | "load_failed" | "captcha_required";

export interface HandoffNextAction {
  tool: string;
  args?: Record<string, unknown>;
  summary: string;
}

export interface HandoffSuccessCriteria {
  urlPattern?: string;
  selectorPresent?: string[];
  selectorAbsent?: string[];
  titleIncludes?: string;
}

export interface PreHandoffSnapshot {
  sessionId: string;
  roomId: string;
  stepIndex: number;
  nextAction: HandoffNextAction;
  expectedUrlPattern?: string;
  expectedSelector?: string;
  successCriteria: HandoffSuccessCriteria;
  reason: HandoffReason;
  takenAt: number;
}

export interface CurrentPageState {
  url: string;
  title?: string;
  httpStatus?: number;
  navigationError?: string;
  presentSelectors?: string[];
  bodyTextSample?: string;
}

export interface PreconditionClassification {
  state: PreconditionState;
  signal: string;
  retryOriginalAction: boolean;
  enterLoginFlow: boolean;
}

export interface SensitiveBrowserActionMatch {
  category: "payment" | "transfer" | "delete" | "publish" | "external_send" | "critical_settings";
  origin: string;
  tool: string;
  reason: string;
  matchedSignal: string;
}

export interface HandbackResult {
  ok: boolean;
  verificationPassed: boolean;
  actionAuthorized: boolean;
  requiresApproval: boolean;
  sensitive?: SensitiveBrowserActionMatch;
  failures: string[];
  precondition: PreconditionClassification;
  driver: BrowserDriver;
  resumeToken?: string;
}

export interface HandoffStatus {
  sessionId: string;
  roomId: string;
  driver: BrowserDriver;
  since: number;
  snapshot: PreHandoffSnapshot | null;
  lastHandback?: HandbackResult;
}

export interface BrowserHandbackBarProps {
  roomId: string;
  sessionId: string;
  snapshot: PreHandoffSnapshot | null;
  getCurrentPageState: () => Promise<CurrentPageState>;
  onHandedBack: (result: HandbackResult) => void;
}

const API_ORIGIN =
  typeof window !== "undefined" && window.location?.protocol === "file:"
    ? "http://127.0.0.1:19300"
    : "";

function formatHandbackFailure(result: HandbackResult): string {
  if (result.precondition.state === "session_expired") {
    return "页面仍在登录页，请完成登录后再交还";
  }
  if (result.precondition.state === "captcha_required") {
    return "页面仍有人机验证，请完成验证后再交还";
  }
  if (result.precondition.state === "load_failed") {
    return "页面未加载完成，请刷新确认后再交还";
  }
  if (result.failures.length > 0) {
    return `页面未满足交还条件：${result.failures.join("、")}`;
  }
  return "页面状态未通过验证，请确认后再交还";
}

export function BrowserHandbackBar({
  roomId: _roomId,
  sessionId,
  snapshot,
  getCurrentPageState,
  onHandedBack,
}: BrowserHandbackBarProps): JSX.Element {
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "error" | "notice"; text: string } | null>(null);

  const handleHandBack = async () => {
    if (submitting) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const currentPageState = await getCurrentPageState();
      const res = await fetch(`${API_ORIGIN}/api/browser/handoff/handback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, currentPageState }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        result?: HandbackResult;
        error?: string;
      } | null;

      if (!res.ok || !data?.result) {
        setFeedback({
          kind: "error",
          text: data?.error || `交还失败 (${res.status})`,
        });
        return;
      }

      const result = data.result;
      if (!result.ok) {
        setFeedback({
          kind: "error",
          text: formatHandbackFailure(result),
        });
        return;
      }

      if (result.requiresApproval) {
        setFeedback({
          kind: "notice",
          text: "已验证，下一步需你确认",
        });
      }
      onHandedBack(result);
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : "交还请求失败，请重试",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const nextSummary = snapshot?.nextAction?.summary?.trim() ?? "";

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex shrink-0 flex-col"
      style={{
        background: "var(--bg-canvas)",
        borderBottom: "0.5px solid var(--edge-hairline)",
      }}
    >
      <div className="flex h-[32px] items-center justify-between gap-2 px-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-[11.5px] text-[var(--ink-primary)]">
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ background: "var(--status-warning)" }}
          />
          <span className="shrink-0 font-medium text-[var(--ink-primary)]">
            你正在操控 · AI 已暂停
          </span>
          {nextSummary ? (
            <span
              className="min-w-0 truncate text-[11px] text-[var(--ink-tertiary)]"
              title={nextSummary}
            >
              {nextSummary}
            </span>
          ) : null}
        </div>

        <button
          type="button"
          disabled={submitting}
          onClick={() => void handleHandBack()}
          className="tp-press inline-flex h-[22px] shrink-0 cursor-pointer items-center rounded-full border-0 px-2.5 text-[11px] font-medium transition-opacity disabled:cursor-not-allowed disabled:opacity-50"
          style={{
            background: "var(--accent)",
            color: "var(--accent-ink)",
          }}
        >
          {submitting ? "验证中…" : "交还给 AI"}
        </button>
      </div>

      {feedback ? (
        <div
          className="px-2.5 pb-1.5 text-[11px]"
          style={{
            color: feedback.kind === "error" ? "var(--status-danger)" : "var(--status-online)",
          }}
        >
          {feedback.text}
        </div>
      ) : null}
    </div>
  );
}
