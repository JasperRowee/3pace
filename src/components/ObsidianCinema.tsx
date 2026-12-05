import { useEffect, useState } from "react";
import { Check, ShieldAlert, ShieldCheck, Trophy } from "lucide-react";
import type { Lang } from "../i18n/useLang.ts";
import { ClaudeLogo, GeminiLogo, OpenAiLogo } from "./BrandIcons.tsx";
import { DEMO_BOTS, RealBotAvatar } from "./RealAvatars.tsx";
import { useReveal } from "../hooks/useReveal.ts";

const ARENA_MODELS = [
  {
    slot: "A",
    bot: DEMO_BOTS.architect,
    name: "Claude Opus 4",
    brand: "claude" as const,
    ttft: "1.1s",
    baseScore: 94,
    zhLine: "给出幂等重连锁 + 指数退避 + 完整竞态单测",
    enLine: "Idempotent reconnect lock + backoff + race tests",
  },
  {
    slot: "B",
    bot: DEMO_BOTS.reviewer,
    name: "ChatGPT o3",
    brand: "chatgpt" as const,
    ttft: "1.4s",
    baseScore: 91,
    zhLine: "捕获心跳超时死锁与离线队列乱序边界",
    enLine: "Catches heartbeat deadlocks & offline ordering edge",
  },
  {
    slot: "C",
    bot: DEMO_BOTS.researcher,
    name: "Gemini 2.5 Pro",
    brand: "gemini" as const,
    ttft: "0.8s",
    baseScore: 88,
    zhLine: "0.8s 首字响应，综合 12 份历史提交给出精简补丁",
    enLine: "0.8s TTFT synthesizing 12 historical commits",
  },
];

function DarkBrandIcon({ brand }: { brand: "claude" | "chatgpt" | "gemini" }) {
  if (brand === "claude") return <ClaudeLogo size={15} />;
  if (brand === "chatgpt") return <OpenAiLogo size={15} />;
  return <GeminiLogo size={15} />;
}

/**
 * Chapter 4 — Full-Bleed Obsidian Dark Cinema (#090A0D).
 * Dramatic tonal shift away from white backgrounds:
 *   Part A: Smart Routing + Blind Arena 3D Monolith Flip + Luminous Team Leaderboard
 *   Part B: OS-Level Execution + Glowing Local Permission Shield + One-Tap Approval
 */
export function ObsidianCinema({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const revealA = useReveal();
  const revealB = useReveal();

  const [arenaPhase, setArenaPhase] = useState<0 | 1 | 2>(0);
  const [winner, setWinner] = useState(0);
  const [osPhase, setOsPhase] = useState<0 | 1 | 2>(0);
  const [manualApprove, setManualApprove] = useState<boolean | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => {
      setArenaPhase((prev) => {
        if (prev === 2) {
          setWinner((w) => (w + 1) % ARENA_MODELS.length);
          return 0;
        }
        return (prev + 1) as 0 | 1 | 2;
      });
    }, 2600);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => {
      setManualApprove(null);
      setOsPhase((p) => ((p + 1) % 3) as 0 | 1 | 2);
    }, 2500);
    return () => window.clearInterval(id);
  }, []);

  const revealed = arenaPhase === 2;
  const picked = arenaPhase >= 1;
  const approved = manualApprove !== null ? manualApprove : osPhase === 2;

  return (
    <section id="arena" className="obsidian-section">
      <div className="obsidian-glow" aria-hidden="true" />

      {/* Part A: Blind Arena & Smart Routing */}
      <div ref={revealA.ref} className={`container reveal-block ${revealA.visible ? "is-visible" : ""}`}>
        <div className="editorial-top-row is-dark">
          <div>
            <div className="obsidian-kicker">
              {zh ? "02 · 派单路由 × 盲测实验室 × 私有榜单" : "02 · SMART ROUTING × BLIND ARENA"}
            </div>
            <h2 className="obsidian-title">
              {zh ? (
                <>
                  藏起模型名字，
                  <br />
                  让真实答案自己赢。
                </>
              ) : (
                <>
                  Hide the model names.
                  <br />
                  Let the best answer win.
                </>
              )}
            </h2>
          </div>
          <p className="obsidian-lead">
            {zh
              ? "把同一道难题匿名发给多个模型并行作答；先凭质量投票，投票后瞬间翻转揭晓身份，并自动校准属于你们团队的智能派单与胜率榜单。"
              : "Send one prompt anonymously to multiple models in parallel. Vote purely on answer quality, flip to reveal identities, and continuously train your private routing leaderboard."}
          </p>
        </div>

        {/* Luminous SVG Fan-out Beams */}
        <svg className="dark-fanout-svg" viewBox="0 0 960 66" fill="none" aria-hidden="true">
          <path d="M480 0 C480 34, 160 22, 160 66" stroke="rgba(255,255,255,0.09)" strokeWidth="1.2" />
          <path d="M480 0 V66" stroke="rgba(255,255,255,0.09)" strokeWidth="1.2" />
          <path d="M480 0 C480 34, 800 22, 800 66" stroke="rgba(255,255,255,0.09)" strokeWidth="1.2" />

          <path
            d="M480 0 C480 34, 160 22, 160 66"
            stroke={picked && winner === 0 ? "#34D399" : "#60A5FA"}
            strokeWidth="2.4"
            strokeLinecap="round"
            className="arena-ray-anim"
          />
          <path
            d="M480 0 V66"
            stroke={picked && winner === 1 ? "#34D399" : "#E5E7EB"}
            strokeWidth="2.4"
            strokeLinecap="round"
            className="arena-ray-anim delay-1"
          />
          <path
            d="M480 0 C480 34, 800 22, 800 66"
            stroke={picked && winner === 2 ? "#34D399" : "#A78BFA"}
            strokeWidth="2.4"
            strokeLinecap="round"
            className="arena-ray-anim delay-2"
          />
        </svg>

        {/* 3 Dark-Glass Floating Monoliths */}
        <div className="dark-monolith-grid">
          {ARENA_MODELS.map((m, idx) => {
            const isWin = picked && winner === idx;
            return (
              <div
                key={m.slot}
                className="dark-flip-outer"
                onClick={() => {
                  setWinner(idx);
                  setArenaPhase(2);
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setWinner(idx);
                    setArenaPhase(2);
                  }
                }}
              >
                <div className={`dark-flip-inner ${revealed ? "is-flipped" : ""}`}>
                  {/* Front: Anonymous Blind Monolith */}
                  <div className={`dark-monolith ${isWin ? "is-winner" : ""}`}>
                    <div className="dark-mono-top">
                      <span className="dark-slot-pill">{zh ? `匿名候选 ${m.slot}` : `Blind ${m.slot}`}</span>
                      <span className="tabular" style={{ fontSize: 12, color: "rgba(255,255,255,0.48)" }}>{m.ttft}</span>
                    </div>
                    <p className="dark-mono-copy">{zh ? m.zhLine : m.enLine}</p>
                    <div className="dark-mono-foot">
                      {isWin ? (
                        <span className="dark-win-tag">
                          <Trophy size={12} />
                          {zh ? "盲评胜出 · 翻转揭晓" : "Blind Winner"}
                        </span>
                      ) : (
                        <span style={{ fontSize: 12, color: "rgba(255,255,255,0.38)" }}>
                          {zh ? "点击投票采用" : "Tap to vote"}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Back: Revealed Identity */}
                  <div className={`dark-monolith dark-monolith-back ${isWin ? "is-winner" : ""}`}>
                    <div className="dark-mono-top">
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <RealBotAvatar bot={m.bot} size={34} state={isWin ? "celebrate" : "happy"} />
                        <div>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 14, fontWeight: 700, color: "#FFFFFF" }}>
                            <DarkBrandIcon brand={m.brand} />
                            <span>{m.name}</span>
                          </div>
                          <div style={{ fontSize: 11.5, color: "rgba(255,255,255,0.48)" }}>
                            {zh ? `原匿名候选 ${m.slot}` : `Was Blind ${m.slot}`}
                          </div>
                        </div>
                      </div>
                      {isWin && <span className="dark-win-tag">+14 ELO</span>}
                    </div>
                    <p className="dark-mono-copy">{zh ? m.zhLine : m.enLine}</p>
                    <div className="dark-mono-foot tabular" style={{ color: "rgba(255,255,255,0.5)", fontSize: 12 }}>
                      <span>TTFT {m.ttft}</span>
                      <span>{zh ? "已计入私有榜单" : "Logged to Leaderboard"}</span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Ultra-Minimal Luminous Leaderboard Lines (No heavy boxes) */}
        <div className="dark-lb-lines">
          {ARENA_MODELS.map((m, idx) => {
            const boosted = revealed && winner === idx;
            const pct = m.baseScore + (boosted ? 3 : 0);
            return (
              <div key={m.name} className="dark-lb-row">
                <div className="dark-lb-name">
                  <DarkBrandIcon brand={m.brand} />
                  <span>{m.name}</span>
                </div>
                <div className="dark-lb-track">
                  <div
                    className="dark-lb-fill"
                    style={{
                      width: `${pct}%`,
                      background: boosted
                        ? "linear-gradient(90deg, #10B981, #34D399)"
                        : "linear-gradient(90deg, rgba(255,255,255,0.28), rgba(255,255,255,0.82))",
                    }}
                  />
                </div>
                <span className="tabular" style={{ fontWeight: 700, color: boosted ? "#34D399" : "#FFFFFF", textAlign: "right" }}>
                  {pct}%
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Subtle Hairline Divider Inside Obsidian Section */}
      <div className="obsidian-divider" />

      {/* Part B: OS-Level Execution & Glowing Permission Shield */}
      <div id="os-control" ref={revealB.ref} className={`container reveal-block ${revealB.visible ? "is-visible" : ""}`}>
        <div className="dark-os-split">
          <div>
            <div className="obsidian-kicker">
              {zh ? "03 · 操作系统执行 × 权限审批" : "03 · OS EXECUTION × PERMISSION SHIELD"}
            </div>
            <h2 className="obsidian-title">
              {zh ? (
                <>
                  真正操作本机，
                  <br />
                  但绝不越权一步。
                </>
              ) : (
                <>
                  Real OS power.
                  <br />
                  Zero unchecked moves.
                </>
              )}
            </h2>
            <p className="obsidian-lead" style={{ marginTop: 18 }}>
              {zh
                ? "Agent 可以直接读写本地仓库、跑完测试与编译构建；一旦涉及高危命令、发版签名或远端推送，本地安全护盾立刻挂起执行，并将审批卡片加密推送到你的桌面与 iPhone。"
                : "Agents read repos, run tests, and build locally. The moment a privileged command triggers, 3pace pauses execution and dispatches a signed approval prompt to your Mac and iPhone."}
            </p>

            {/* Interactive 3-step live status rail */}
            <div className="dark-os-steps">
              <div className={`dark-os-step ${osPhase === 0 && manualApprove === null ? "is-lit" : ""}`}>
                <span>01</span>
                <strong>{zh ? "本地只读检查自动通过" : "Read-only checks auto-pass"}</strong>
              </div>
              <div className={`dark-os-step ${!approved && (osPhase >= 1 || manualApprove === false) ? "is-warn" : ""}`}>
                <span>02</span>
                <strong>{zh ? "高危命令触发护盾拦截并推手机" : "Privileged shell paused & pushed"}</strong>
              </div>
              <div className={`dark-os-step ${approved ? "is-ok" : ""}`}>
                <span>03</span>
                <strong>{zh ? "本人点击批准 · 签名令牌放行" : "Owner taps Approve · Signed resume"}</strong>
              </div>
            </div>
          </div>

          {/* Frameless Dark Console + Glowing Shield */}
          <div className={`dark-console-surface ${approved ? "is-approved" : "is-paused"}`}>
            <div className="dark-console-bar">
              <span className="tabular">~/NovaApp · local-executor</span>
              <span className={`dark-console-status ${approved ? "is-ok" : "is-warn"}`}>
                {approved ? (
                  <>
                    <ShieldCheck size={13} />
                    <span>{zh ? "已批准放行" : "Approved"}</span>
                  </>
                ) : (
                  <>
                    <ShieldAlert size={13} />
                    <span>{zh ? "护盾挂起等待审批" : "Shield Paused"}</span>
                  </>
                )}
              </span>
            </div>

            <div className="dark-console-lines">
              <div>
                <span className="dim">$</span> git status --short <span className="ok">✓ clean</span>
              </div>
              <div>
                <span className="dim">$</span> pnpm test --run <span className="ok">✓ 42 passed</span>
              </div>
              <div className={`dark-cmd-highlight ${approved ? "is-ok" : "is-warn"}`}>
                <div>
                  <span className="dim">$</span> pnpm release:mac --sign &amp;&amp; git push origin main
                </div>
                <div className="dark-cmd-note">
                  {approved
                    ? zh
                      ? "✓ 已校验来自 iPhone 的签名授权 · 发版 v0.1.20 推送完成"
                      : "✓ Verified signed token from iPhone · Release v0.1.20 pushed"
                    : zh
                      ? "⚠ 命中策略 [shell:release, git:push] · 已推送至你的 iPhone 等待确认"
                      : "⚠ Matched [shell:release, git:push] · Waiting for your tap on iPhone"}
                </div>
              </div>
            </div>

            <div className="dark-console-actions">
              <button
                type="button"
                onClick={() => setManualApprove(!approved)}
                className={`dark-approve-btn ${approved ? "is-done" : ""}`}
              >
                <Check size={14} />
                <span>{approved ? (zh ? "已放行（点击重置演练）" : "Approved (Reset)") : zh ? "模拟手机一键批准" : "Simulate iPhone Approve"}</span>
              </button>
              <span style={{ fontSize: 12, color: "rgba(255,255,255,0.42)" }}>
                {zh ? "每步命令完整记录在本地审计日志" : "Every action logged locally"}
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
