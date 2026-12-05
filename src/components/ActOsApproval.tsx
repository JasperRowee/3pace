import { useEffect, useState } from "react";
import {
  Check,
  FolderGit2,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Terminal,
  X,
} from "lucide-react";
import type { Lang } from "../i18n/useLang.ts";
import { DEMO_BOTS, RealBotAvatar } from "./RealAvatars.tsx";
import { useReveal } from "../hooks/useReveal.ts";

/**
 * Act 5 — OS-Level Execution × Permission & Cross-Device Approval Gate.
 * Auto-plays a crisp 4-stage security loop:
 * 0: Safe local commands run
 * 1: Sensitive command intercepted by Local Permission Gate
 * 2: Approval pushed over E2EE tunnel to iPhone
 * 3: Approved on iPhone → Signed token resumes Mac terminal cleanly
 */
export function ActOsApproval({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const reveal = useReveal();
  const [phase, setPhase] = useState<0 | 1 | 2 | 3>(0);
  const [manualDecision, setManualDecision] = useState<"approved" | "denied" | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => {
      setManualDecision(null);
      setPhase((p) => ((p + 1) % 4) as 0 | 1 | 2 | 3);
    }, 2300);
    return () => window.clearInterval(id);
  }, []);

  const isIntercepted = phase >= 1 && manualDecision === null;
  const isApproved = manualDecision === "approved" || (manualDecision === null && phase === 3);
  const isDenied = manualDecision === "denied";

  return (
    <section id="os-control" className="chapter">
      <div ref={reveal.ref} className={`container reveal-block ${reveal.visible ? "is-visible" : ""}`}>
        <div className="chapter-head-split">
          <div>
            <div className="chapter-tag">
              <ShieldCheck size={13} />
              <span>{zh ? "04 · 操作系统执行 × 权限与审批" : "04 · OS EXECUTION × PERMISSION GATE"}</span>
            </div>
            <h2 className="chapter-title">
              {zh ? (
                <>
                  Agent 真能操作你的电脑，
                  <br />
                  但每一道高危闸门都在你手里。
                </>
              ) : (
                <>
                  Agents execute real OS tasks,
                  <br />
                  while every risky action awaits your tap.
                </>
              )}
            </h2>
          </div>

          <p className="chapter-lead">
            {zh
              ? "3pace 让 Agent 直接读写本地仓库、运行测试与构建脚本；一旦触发写系统、发版、推送或外网请求，本地权限守卫立刻暂停并推送至你的桌面与 iPhone，一次点击放行或拦截。"
              : "Agents read repos, edit files, and run builds locally. Whenever a privileged command triggers—deploying, pushing, or touching secrets—3pace halts execution and sends an instant approval card to your Mac and iPhone."}
          </p>
        </div>

        <div className="theater-frame" style={{ marginTop: 36 }}>
          <div className="os-approval-grid">
            {/* Left: macOS OS Execution Terminal */}
            <div className="os-terminal-card">
              <div className="ui-window-bar">
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Terminal size={14} />
                  <span>{zh ? "macOS 本地执行器 · ~/NovaApp" : "macOS Local Executor · ~/NovaApp"}</span>
                </div>
                <span
                  className={`os-state-badge ${
                    isDenied ? "is-denied" : isApproved ? "is-ok" : isIntercepted ? "is-warn" : "is-run"
                  }`}
                >
                  {isDenied
                    ? zh
                      ? "已拒绝"
                      : "Blocked"
                    : isApproved
                      ? zh
                        ? "已批准放行"
                        : "Approved"
                      : isIntercepted
                        ? zh
                          ? "护盾拦截中"
                          : "Gate Paused"
                        : zh
                          ? "执行只读检查"
                          : "Running Checks"}
                </span>
              </div>

              <div className="os-term-body">
                <div className="term-line is-ok">
                  <span className="term-prompt">$</span>
                  <span>git status --short</span>
                  <span className="term-tag-ok">✓ Read</span>
                </div>
                <div className="term-line is-ok">
                  <span className="term-prompt">$</span>
                  <span>pnpm test --run</span>
                  <span className="term-tag-ok">42 passed</span>
                </div>

                {/* Highlighted Sensitive Command */}
                <div
                  className={`term-gate-box ${
                    isDenied ? "is-denied" : isApproved ? "is-approved" : isIntercepted ? "is-paused" : ""
                  }`}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 12.5, fontWeight: 650 }}>
                      $ pnpm release:mac --sign &amp;&amp; git push
                    </span>
                    {isApproved ? (
                      <ShieldCheck size={16} style={{ color: "#16A34A", flexShrink: 0 }} />
                    ) : (
                      <ShieldAlert size={16} style={{ color: isDenied ? "#DC2626" : "#D97706", flexShrink: 0 }} />
                    )}
                  </div>
                  <div style={{ marginTop: 6, fontSize: 12, color: "var(--ink-2)" }}>
                    {isDenied
                      ? zh
                        ? "已由本人拒绝，未对本地仓库与远端产生任何写入。"
                        : "Denied by owner. Zero changes written."
                      : isApproved
                        ? zh
                          ? "✓ 收到签名授权令牌 → 已完成公证打包并推送 v0.1.20"
                          : "✓ Signed token verified → Notarized & pushed v0.1.20"
                        : phase >= 2
                          ? zh
                            ? "已暂停执行，正等待 iPhone 端点击批准…"
                            : "Execution paused. Waiting for iPhone tap…"
                          : zh
                            ? "命中高危策略 [shell:release, git:push]，已自动挂起"
                            : "Matched policy [shell:release, git:push] — halted safely"}
                  </div>
                </div>

                <div className="os-policy-chips">
                  <span>
                    <FolderGit2 size={12} />
                    {zh ? "目录沙盒隔离" : "Scoped Directories"}
                  </span>
                  <span>
                    <Lock size={12} />
                    {zh ? "每步操作审计留痕" : "Full Audit Log"}
                  </span>
                </div>
              </div>
            </div>

            {/* Center: Animated Signal Bridge */}
            <div className="os-bridge-col" aria-hidden="true">
              <svg className="os-bridge-svg" viewBox="0 0 120 80" fill="none">
                <path d="M8 40 H112" stroke="rgba(11,12,15,0.1)" strokeWidth="1.5" strokeDasharray="4 4" />
                <path
                  d={isApproved ? "M112 40 H8" : "M8 40 H112"}
                  stroke={isDenied ? "#DC2626" : isApproved ? "#16A34A" : "#D97706"}
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  className={isApproved ? "beam-flow-rtl" : "beam-flow-ltr"}
                />
              </svg>
              <span className="os-bridge-label">
                {isApproved ? (zh ? "签名放行" : "Signed OK") : zh ? "加密推送" : "E2EE Push"}
              </span>
            </div>

            {/* Right: iPhone Instant Approval Card */}
            <div className="os-phone-card">
              <div className="os-phone-notch" />
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11.5, color: "var(--ink-3)", marginBottom: 10 }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 650, color: "var(--ink)" }}>
                  <Smartphone size={13} />
                  3pace iOS
                </span>
                <span>{zh ? "刚刚" : "Just now"}</span>
              </div>

              <div className={`os-approval-sheet ${phase >= 2 || manualDecision ? "is-popped" : ""}`}>
                <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                  <RealBotAvatar
                    bot={DEMO_BOTS.architect}
                    size={32}
                    state={isApproved ? "celebrate" : isDenied ? "idle" : "thinking"}
                  />
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 720 }}>
                      {zh ? "待你审批 · 终端发版" : "Approval Required"}
                    </div>
                    <div style={{ fontSize: 11, color: "var(--ink-3)" }}>Architect · Claude Opus 4</div>
                  </div>
                </div>

                <div className="os-cmd-preview">pnpm release:mac --sign &amp;&amp; git push</div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => setManualDecision("approved")}
                    className={`os-btn-approve ${isApproved ? "is-active" : ""}`}
                  >
                    <Check size={13} />
                    <span>{isApproved ? (zh ? "已批准" : "Approved") : zh ? "批准执行" : "Approve"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setManualDecision("denied")}
                    className={`os-btn-deny ${isDenied ? "is-active" : ""}`}
                  >
                    <X size={13} />
                    <span>{zh ? "拒绝" : "Deny"}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
