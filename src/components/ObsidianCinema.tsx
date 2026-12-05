import { useEffect, useState, type RefObject } from "react";
import { Check, ShieldAlert, ShieldCheck, Trophy } from "lucide-react";
import type { Lang } from "../i18n/useLang.ts";
import { useFlagshipModels } from "../config/models.ts";
import { ClaudeLogo, GeminiLogo, OpenAiLogo } from "./BrandIcons.tsx";
import { DEMO_BOTS, RealBotAvatar } from "./RealAvatars.tsx";
import { useReveal } from "../hooks/useReveal.ts";

const ARENA_MODELS = [
  {
    slot: "A",
    bot: DEMO_BOTS.architect,
    name: "Claude Opus 4.6",
    brand: "claude" as const,
    ttft: "0.9s",
    baseScore: 95,
    zhLine: "给出幂等重连锁 + 指数退避 + 完整竞态单测",
    enLine: "Idempotent reconnect lock + backoff + race tests",
  },
  {
    slot: "B",
    bot: DEMO_BOTS.reviewer,
    name: "GPT-5.4",
    brand: "chatgpt" as const,
    ttft: "1.1s",
    baseScore: 93,
    zhLine: "捕获心跳超时死锁与离线队列乱序边界",
    enLine: "Catches heartbeat deadlocks & offline ordering edge",
  },
  {
    slot: "C",
    bot: DEMO_BOTS.researcher,
    name: "Gemini 3 Pro",
    brand: "gemini" as const,
    ttft: "0.7s",
    baseScore: 91,
    zhLine: "0.7s 首字响应，综合 12 份历史提交给出精简补丁",
    enLine: "0.7s TTFT synthesizing 12 historical commits",
  },
];

function DarkBrandIcon({ brand }: { brand: "claude" | "chatgpt" | "gemini" }) {
  if (brand === "claude") return <ClaudeLogo size={15} />;
  if (brand === "chatgpt") return <OpenAiLogo size={15} />;
  return <GeminiLogo size={15} />;
}

/**
 * Seamless Obsidian Dark Cinema — background is transparent so it melts smoothly
 * into the global scroll-interpolated atmosphere (`--atmo-bg`), with zero hard cuts.
 */
export function ObsidianCinema({
  lang,
  atmosphereRef,
}: {
  lang: Lang;
  atmosphereRef: RefObject<HTMLElement | null>;
}) {
  const zh = lang === "zh";
  const models = useFlagshipModels();
  const revealA = useReveal(0.16);
  const revealB = useReveal(0.18);

  const arenaModels = [
    { ...ARENA_MODELS[0]!, name: models.claude },
    { ...ARENA_MODELS[1]!, name: models.openai },
    { ...ARENA_MODELS[2]!, name: models.gemini },
  ];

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
    <section id="arena" ref={atmosphereRef} className="obsidian-section is-seamless">
      <div className="obsidian-glow" aria-hidden="true" />

      {/* Part A: Blind Arena & Smart Routing */}
      <div ref={revealA.ref} className={`container choreo-group ${revealA.visible ? "is-in" : ""}`}>
        <div className="editorial-top-row is-dark">
          <div>
            <div className="obsidian-kicker st-1">
              {zh ? "02 · 派单路由 × 盲测实验室 × 私有榜单" : "02 · SMART ROUTING × BLIND ARENA"}
            </div>
            <h2 className="obsidian-title st-2">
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
          <p className="obsidian-lead st-3">
            {zh
              ? "把同一道难题匿名发给多个模型并行作答；先凭质量投票，投票后瞬间翻转揭晓身份，并自动校准属于你们团队的智能派单与胜率榜单。"
              : "Send one prompt anonymously to multiple models in parallel. Vote purely on answer quality, flip to reveal identities, and continuously train your private routing leaderboard."}
          </p>
        </div>

        <svg className="dark-fanout-svg st-3" viewBox="0 0 960 66" fill="none" aria-hidden="true">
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

        {/* 3 Dark-Glass Floating Monoliths with Staggered Entrance */}
        <div className="dark-monolith-grid">
          {arenaModels.map((m, idx) => {
            const isWin = picked && winner === idx;
            const staggerCls = idx === 0 ? "st-4" : idx === 1 ? "st-5" : "st-6";
            return (
              <div
                key={m.slot}
                className={`dark-flip-outer ${staggerCls}`}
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

        {/* Luminous Leaderboard Lines */}
        <div className="dark-lb-lines st-6">
          {arenaModels.map((m, idx) => {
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

      <div className="obsidian-divider" />

      {/* Part B: OS-Level Execution & Glowing Permission Shield */}
      <div id="os-control" ref={revealB.ref} className={`container choreo-group ${revealB.visible ? "is-in" : ""}`}>
        <div className="dark-os-split">
          <div>
            <div className="obsidian-kicker st-1">
              {zh ? "03 · COMPUTER USE 同屏执行 × 6 大权限域 × >= N 多签" : "03 · COMPUTER USE × 6 PERMISSION DOMAINS × MULTI-SIG"}
            </div>
            <h2 className="obsidian-title st-2">
              {zh ? (
                <>
                  能同屏接管电脑，
                  <br />
                  但绝不越权一步。
                </>
              ) : (
                <>
                  Full Computer Use.
                  <br />
                  Zero unchecked moves.
                </>
              )}
            </h2>
            <p className="obsidian-lead st-3" style={{ marginTop: 18 }}>
              {zh
                ? "Agent 可共享沙箱、浏览器或通过 Computer Use 直接操作你的实时 Mac 屏幕；同时将组织角色与执行特权彻底解耦——即便是 Owner 也不例外，涉及代码、对外通信、财务交易等 6 大高危权限域支持 >= N 多人多签审批。"
                : "Agents share sandboxes, browsers, and live Mac screens via Computer Use—while organization roles are decoupled from execution privileges. Even Owners pass through 6 permission domains with >= N multi-sig approvals."}
            </p>

            <div className="dark-os-steps st-4">
              <div className={`dark-os-step ${osPhase === 0 && manualApprove === null ? "is-lit" : ""}`}>
                <span>01</span>
                <strong>{zh ? "同屏沙箱、浏览器与只读检查实时可视" : "Live sandbox, browser & read checks"}</strong>
              </div>
              <div className={`dark-os-step ${!approved && (osPhase >= 1 || manualApprove === false) ? "is-warn" : ""}`}>
                <span>02</span>
                <strong>{zh ? "命中 6 大高危权限域自动挂起并发起多签" : "6 privileged domains trigger >= N multi-sig"}</strong>
              </div>
              <div className={`dark-os-step ${approved ? "is-ok" : ""}`}>
                <span>03</span>
                <strong>{zh ? "2/2 成员零明文推送签批 · 审计留痕放行" : "2/2 members approve · Logged & resumed"}</strong>
              </div>
            </div>
          </div>

          <div className={`dark-console-surface st-stage ${approved ? "is-approved" : "is-paused"}`}>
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
                      ? "✓ 已校验 2/2 多签授权令牌（Alex + Mia）· 发版 v0.1.20 推送完成"
                      : "✓ Verified 2/2 multi-sig tokens (Alex + Mia) · Release v0.1.20 pushed"
                    : zh
                      ? "⚠ 命中策略 [code:release, multi-sig >= 2] · 已零明文推送至审批人 iPhone"
                      : "⚠ Matched [code:release, multi-sig >= 2] · Zero-plaintext push sent"}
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
