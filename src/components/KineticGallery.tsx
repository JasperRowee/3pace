import { useEffect, useState } from "react";
import { Check, FolderGit2, Globe, Keyboard, Lock, MousePointer2, Unlock } from "lucide-react";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";
import { ClaudeLogo, GeminiLogo, OpenAiLogo, ThreePaceWordmark } from "./BrandIcons.tsx";
import { KineticCard } from "./KineticCard.tsx";
import { DEMO_BOTS, RealBotAvatar, RealPersonAvatar } from "./RealAvatars.tsx";

const AUTOPILOT_POINTS = [
  { x: 28, y: 36, spread: false },
  { x: 68, y: 46, spread: false },
  { x: 50, y: 28, spread: true }, // 3-finger Mission Control fans out desktop windows!
  { x: 38, y: 60, spread: false },
];

function QuotaRing({
  pct,
  label,
  active,
  children,
}: {
  pct: number;
  label: string;
  active: boolean;
  children: React.ReactNode;
}) {
  const r = 34;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - (active ? pct : 0) / 100);
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
      <div style={{ position: "relative", width: 84, height: 84, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <svg width={84} height={84} viewBox="0 0 84 84" style={{ transform: "rotate(-90deg)" }}>
          <circle cx={42} cy={42} r={r} fill="none" stroke="rgba(11,12,15,0.07)" strokeWidth={5} />
          <circle
            cx={42}
            cy={42}
            r={r}
            fill="none"
            stroke="#0B0C0F"
            strokeWidth={5}
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={offset}
            style={{ transition: "stroke-dashoffset 1100ms cubic-bezier(0.22, 1, 0.36, 1)" }}
          />
        </svg>
        <div style={{ position: "absolute", display: "flex", alignItems: "center", justifyContent: "center" }}>
          {children}
        </div>
      </div>
      <div className="tabular" style={{ fontSize: 12.5, fontWeight: 680, color: "var(--ink)" }}>
        {label} <span style={{ color: "var(--ink-3)", fontWeight: 540 }}>{pct}%</span>
      </div>
    </div>
  );
}

export function KineticGallery({ lang }: { lang: Lang }) {
  const zh = lang === "zh";

  // Card 2: Sculptural 3D Flip Blind Arena
  const [flippedArena, setFlippedArena] = useState(false);

  // Card 3: Magnetic Router Pulse
  const [routeTarget, setRouteTarget] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setRouteTarget((t) => (t + 1) % 3), 2200);
    return () => window.clearInterval(id);
  }, []);

  // Card 4: Ring reveal
  const quotaReveal = useReveal(0.2);

  // Card 5: Layered OS Permission Deck
  const [shieldApproved, setShieldApproved] = useState(false);
  const [deckHover, setDeckHover] = useState(false);

  // Card 6: Sculptural Rhythm 3D Flip Day Tile
  const [flippedTile, setFlippedTile] = useState<number | null>(4);

  // Card 7: Remote Control Autopilot + Live Pointer Takeover
  const remoteReveal = useReveal(0.15);
  const [manual, setManual] = useState(false);
  const [, setWp] = useState(0);
  const [cursor, setCursor] = useState({ x: 28, y: 36 });
  const [missionSpread, setMissionSpread] = useState(false);

  useEffect(() => {
    if (manual) return;
    const id = window.setInterval(() => {
      setWp((prev) => {
        const next = (prev + 1) % AUTOPILOT_POINTS.length;
        const pt = AUTOPILOT_POINTS[next]!;
        setCursor({ x: pt.x, y: pt.y });
        setMissionSpread(pt.spread);
        return next;
      });
    }, 2300);
    return () => window.clearInterval(id);
  }, [manual]);

  return (
    <>
      {/* ═══════════════════════════════════════════════════════════════════════
          BENTO GALLERY: Pure Visual Kinetic Cards (Spacious, Uncrowded)
      ═══════════════════════════════════════════════════════════════════════ */}
      <section id="capabilities" className="chapter" style={{ paddingTop: 32 }}>
        <div className="container">
          <div className="section-head" style={{ marginBottom: 40 }}>
            <div className="section-kicker">{zh ? "核心能力" : "CAPABILITIES"}</div>
            <h2 className="section-title">
              {zh ? "每一个能力，都为本地人机协作而生。" : "Every piece crafted for local human + AI teams."}
            </h2>
          </div>

          <div className="bento-grid" style={{ gap: 20 }}>
            {/* 1. Multi-Model & Human Team Collaboration (Span 7) — Pure Floating Live Mascots */}
            <KineticCard className="span-7" delayMs={0}>
              <div className="k-stage" style={{ minHeight: 280 }}>
                {/* Subtle orbital rings */}
                <svg
                  width="320"
                  height="220"
                  viewBox="0 0 320 220"
                  fill="none"
                  aria-hidden="true"
                  style={{ position: "absolute", opacity: 0.55 }}
                >
                  <ellipse cx="160" cy="110" rx="130" ry="74" stroke="rgba(11,12,15,0.08)" strokeDasharray="4 6" />
                  <ellipse cx="160" cy="110" rx="74" ry="44" stroke="rgba(11,12,15,0.06)" />
                </svg>

                {/* Live Breathing Avatars + Human Discs */}
                <div style={{ position: "relative", width: 320, height: 200 }}>
                  <div className="float-a" style={{ position: "absolute", left: 22, top: 24 }}>
                    <RealBotAvatar bot={DEMO_BOTS.architect} size={56} state="happy" />
                  </div>
                  <div className="float-b" style={{ position: "absolute", right: 26, top: 18 }}>
                    <RealBotAvatar bot={DEMO_BOTS.reviewer} size={54} state="idle" />
                  </div>
                  <div className="float-c" style={{ position: "absolute", left: 68, bottom: 14 }}>
                    <RealBotAvatar bot={DEMO_BOTS.researcher} size={52} state="happy" />
                  </div>
                  <div className="float-a" style={{ position: "absolute", right: 66, bottom: 12 }}>
                    <RealBotAvatar bot={DEMO_BOTS.planner} size={50} state="idle" />
                  </div>
                  <div
                    style={{
                      position: "absolute",
                      left: "50%",
                      top: "50%",
                      transform: "translate(-50%, -50%)",
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      padding: "8px 12px",
                      borderRadius: 999,
                      background: "#ffffff",
                      border: "0.5px solid var(--border)",
                      boxShadow: "0 10px 30px rgba(11,12,15,0.08)",
                    }}
                  >
                    <RealPersonAvatar initials="AX" bg="#DCFCE7" color="#166534" size={34} online />
                    <RealPersonAvatar initials="MI" bg="#E0E7FF" color="#3730A3" size={34} online />
                  </div>
                </div>
              </div>
              <div className="k-caption">
                <h3>{zh ? "多模型与真人团队协作" : "Humans & Agents, One Room"}</h3>
                <p>{zh ? "P2P 加密直连队友，每个人带着自己的 Agent 在同一空间并肩工作。" : "Peer-to-peer rooms where teammates collaborate alongside their own local agents."}</p>
              </div>
            </KineticCard>

            {/* 2. Blind Arena (Span 5) — Sculptural 3D Flip Cards */}
            <KineticCard className="span-5" delayMs={80}>
              <div
                className="k-stage"
                style={{ minHeight: 280, cursor: "pointer" }}
                onClick={() => setFlippedArena((v) => !v)}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
                  {[
                    { letter: "A", Logo: ClaudeLogo, name: "Claude" },
                    { letter: "B", Logo: OpenAiLogo, name: "ChatGPT" },
                  ].map(({ letter, Logo, name }, idx) => (
                    <div
                      key={letter}
                      className="sculpt-flip-wrap"
                      style={{
                        width: 118,
                        height: 152,
                        transform: idx === 0 ? "rotate(-3deg)" : "rotate(3deg)",
                      }}
                    >
                      <div className={`sculpt-flip ${flippedArena ? "is-flipped" : ""}`}>
                        <div
                          className="sculpt-face"
                          style={{
                            background: idx === 0 ? "#0B0C0F" : "#FFFFFF",
                            color: idx === 0 ? "#FFFFFF" : "#0B0C0F",
                            border: "0.5px solid var(--border)",
                            boxShadow: "0 14px 32px rgba(11,12,15,0.1)",
                          }}
                        >
                          <span style={{ fontSize: 38, fontWeight: 760, letterSpacing: "-0.04em" }}>{letter}</span>
                          <span style={{ fontSize: 11, opacity: 0.55, marginTop: 6 }}>
                            {zh ? "点击翻牌" : "Tap to reveal"}
                          </span>
                        </div>
                        <div
                          className="sculpt-face sculpt-back"
                          style={{
                            background: "#FFFFFF",
                            border: "1px solid var(--ink)",
                            boxShadow: "0 16px 36px rgba(11,12,15,0.12)",
                            gap: 10,
                          }}
                        >
                          <Logo size={34} />
                          <span style={{ fontSize: 13.5, fontWeight: 720 }}>{name}</span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="k-caption">
                <h3>{zh ? "盲测实验室" : "Blind Arena"}</h3>
                <p>{zh ? "隐藏模型身份同题对比，投票翻牌，沉淀你自己的真实胜率榜。" : "Compare models blindly side by side—flip to reveal and log real win rates."}</p>
              </div>
            </KineticCard>

            {/* 3. Custom Workflows & Smart Routing (Span 5) — Pure Magnetic Rail Motion */}
            <KineticCard className="span-5" delayMs={40}>
              <div className="k-stage" style={{ minHeight: 260 }}>
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 22, width: "100%", maxWidth: 290 }}>
                  {/* 3 Workflow Flow Nodes */}
                  <div style={{ display: "flex", alignItems: "center", gap: 10, width: "100%" }}>
                    {[0, 1, 2].map((i) => {
                      const active = routeTarget === i;
                      return (
                        <div
                          key={i}
                          style={{
                            flex: 1,
                            height: 10,
                            borderRadius: 999,
                            background: active ? "var(--ink)" : "rgba(11,12,15,0.09)",
                            transition: "background 360ms ease, transform 360ms ease",
                            transform: active ? "scaleY(1.3)" : "scaleY(1)",
                          }}
                        />
                      );
                    })}
                  </div>

                  {/* Magnetic Model Targets */}
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", gap: 12 }}>
                    {[
                      { Logo: ClaudeLogo, rank: "#1" },
                      { Logo: OpenAiLogo, rank: "#2" },
                      { Logo: GeminiLogo, rank: "#3" },
                    ].map(({ Logo, rank }, idx) => {
                      const active = routeTarget === idx;
                      return (
                        <button
                          key={rank}
                          type="button"
                          onClick={() => setRouteTarget(idx)}
                          style={{
                            flex: 1,
                            height: 92,
                            borderRadius: 20,
                            border: active ? "1.5px solid var(--ink)" : "0.5px solid var(--hairline)",
                            background: "#ffffff",
                            boxShadow: active ? "0 16px 34px rgba(11,12,15,0.12)" : "0 4px 12px rgba(11,12,15,0.04)",
                            transform: active ? "translateY(-8px) scale(1.04)" : "translateY(0) scale(1)",
                            transition: "all 380ms cubic-bezier(0.22, 1, 0.36, 1)",
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 8,
                            cursor: "pointer",
                          }}
                        >
                          <Logo size={26} />
                          <span className="tabular" style={{ fontSize: 11, fontWeight: 700, color: active ? "var(--ink)" : "var(--ink-3)" }}>
                            {rank}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
              <div className="k-caption">
                <h3>{zh ? "工作流 · 派单路由与榜单" : "Workflows, Routing & Rankings"}</h3>
                <p>{zh ? "自定义协作节奏，按任务属性与真实能力榜单自动分派最合适的模型。" : "Custom workflows that route every task to the highest-ranked model automatically."}</p>
              </div>
            </KineticCard>

            {/* 4. Subscription & Quota Rings (Span 7) — Spacious Animated Circular Rings */}
            <KineticCard className="span-7" delayMs={100}>
              <div ref={quotaReveal.ref} className="k-stage" style={{ minHeight: 260 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 36, flexWrap: "wrap" }}>
                  <QuotaRing pct={86} label="5h" active={quotaReveal.visible}>
                    <ClaudeLogo size={26} />
                  </QuotaRing>
                  <QuotaRing pct={92} label="5h" active={quotaReveal.visible}>
                    <OpenAiLogo size={26} />
                  </QuotaRing>
                  <QuotaRing pct={96} label="7d" active={quotaReveal.visible}>
                    <GeminiLogo size={26} />
                  </QuotaRing>
                </div>
              </div>
              <div className="k-caption">
                <h3>{zh ? "管理订阅与实时配额" : "Subscriptions & Live Quotas"}</h3>
                <p>{zh ? "直接复用你本机已登录的官方订阅，零中间商抽成，5h / 7d 额度一目了然。" : "Reuse your own official subscriptions with zero markup and real-time 5h / 7d tracking."}</p>
              </div>
            </KineticCard>

            {/* 5. OS-Level + Permissions & Approval (Span 6) — Layered Interactive 3D Deck */}
            <KineticCard className="span-6" delayMs={40}>
              <div
                className="k-stage"
                style={{ minHeight: 260, cursor: "pointer" }}
                onPointerEnter={() => setDeckHover(true)}
                onPointerLeave={() => setDeckHover(false)}
                onClick={() => setShieldApproved((v) => !v)}
              >
                <div style={{ position: "relative", width: 260, height: 156 }}>
                  {/* Back Layer: Local OS Folder */}
                  <div
                    style={{
                      position: "absolute",
                      inset: 0,
                      borderRadius: 20,
                      background: "#ffffff",
                      border: "0.5px solid var(--border)",
                      boxShadow: "0 8px 24px rgba(11,12,15,0.06)",
                      padding: 18,
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: "space-between",
                      transform: deckHover ? "translate(-14px, -14px) rotate(-3deg)" : "translate(-6px, -6px) rotate(-1.5deg)",
                      transition: "transform 360ms cubic-bezier(0.22, 1, 0.36, 1)",
                    }}
                  >
                    <FolderGit2 size={20} style={{ color: "var(--ink-2)" }} />
                    <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--ink-3)" }}>
                      ~/Workspace · OS Access
                    </div>
                  </div>

                  {/* Front Layer: Tactile Approval Shield */}
                  <div
                    style={{
                      position: "absolute",
                      inset: 0,
                      borderRadius: 20,
                      background: shieldApproved ? "#F0FDF4" : "#FFFFFF",
                      border: shieldApproved ? "1.5px solid #16A34A" : "0.5px solid var(--border)",
                      boxShadow: "0 16px 38px rgba(11,12,15,0.1)",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 12,
                      transform: deckHover ? "translate(12px, 12px) rotate(1.5deg)" : "translate(6px, 6px)",
                      transition: "all 360ms cubic-bezier(0.22, 1, 0.36, 1)",
                    }}
                  >
                    <span
                      style={{
                        width: 48,
                        height: 48,
                        borderRadius: 16,
                        background: shieldApproved ? "#16A34A" : "#0B0C0F",
                        color: "#FFFFFF",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        transition: "background 260ms ease",
                      }}
                    >
                      {shieldApproved ? <Unlock size={22} /> : <Lock size={22} />}
                    </span>
                    <span style={{ fontSize: 13.5, fontWeight: 700, color: shieldApproved ? "#15803D" : "var(--ink)" }}>
                      {shieldApproved ? (zh ? "已授权执行 ✓" : "Approved ✓") : (zh ? "点击体验一键审批" : "Tap to Approve")}
                    </span>
                  </div>
                </div>
              </div>
              <div className="k-caption">
                <h3>{zh ? "操作系统能力 · 权限与审批" : "OS-Level Power with Guardrails"}</h3>
                <p>{zh ? "直接读写本地文件与终端，高危操作自动挂起，等你一键批准。" : "Full local file & shell access—sensitive actions pause for your explicit approval."}</p>
              </div>
            </KineticCard>

            {/* 6. Mini-Apps & Automation · 3D Flip Plans Calendar (Span 6) */}
            <KineticCard className="span-6" delayMs={100}>
              <div className="k-stage" style={{ minHeight: 260 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                  {[3, 4, 5, 6].map((day) => {
                    const isFlipped = flippedTile === day;
                    return (
                      <div
                        key={day}
                        className="sculpt-flip-wrap"
                        style={{
                          width: 64,
                          height: 82,
                          transform: isFlipped ? "translateY(-10px) scale(1.1)" : "translateY(0) scale(1)",
                          transition: "transform 420ms cubic-bezier(0.22, 1, 0.36, 1)",
                          cursor: "pointer",
                        }}
                        onClick={() => setFlippedTile(isFlipped ? null : day)}
                      >
                        <div className={`sculpt-flip ${isFlipped ? "is-flipped" : ""}`}>
                          <div
                            className="sculpt-face"
                            style={{
                              borderRadius: 16,
                              background: "#ffffff",
                              border: day === 4 ? "1.5px solid var(--ink)" : "0.5px solid var(--border)",
                              boxShadow: "0 10px 24px rgba(11,12,15,0.06)",
                              gap: 8,
                            }}
                          >
                            <span className="tabular" style={{ fontSize: 18, fontWeight: 720 }}>{day}</span>
                            <span style={{ display: "flex", gap: 4 }}>
                              <span style={{ width: 5, height: 5, borderRadius: 999, background: "#2563EB" }} />
                              {day % 2 === 0 && <span style={{ width: 5, height: 5, borderRadius: 999, background: "#059669" }} />}
                            </span>
                          </div>
                          <div
                            className="sculpt-face sculpt-back"
                            style={{
                              borderRadius: 16,
                              background: "#0B0C0F",
                              color: "#FFFFFF",
                              boxShadow: "0 16px 34px rgba(11,12,15,0.18)",
                              gap: 4,
                            }}
                          >
                            <Check size={16} style={{ color: "#4ADE80" }} />
                            <span className="tabular" style={{ fontSize: 11, fontWeight: 680 }}>09:00</span>
                            <Globe size={11} style={{ opacity: 0.6 }} />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="k-caption">
                <h3>{zh ? "小程序 · 自动化与 3D 计划日历" : "Mini-Apps, Automation & Flip Plans"}</h3>
                <p>{zh ? "持久会话小程序叠加按点自动执行的定时任务，轻点日期卡即可 3D 翻面管理。" : "Persistent Mini-Apps paired with scheduled routines on a tactile 3D flip calendar."}</p>
              </div>
            </KineticCard>
          </div>
        </div>
      </section>

      <div className="chapter-divider" />

      {/* ═══════════════════════════════════════════════════════════════════════
          REMOTE CONTROL: Spacious True-Ratio 9:19.5 iPhone Companion
      ═══════════════════════════════════════════════════════════════════════ */}
      <section id="remote" className="chapter">
        <div ref={remoteReveal.ref} className={`container reveal-block ${remoteReveal.visible ? "is-visible" : ""}`}>
          <div className="split-feature is-reversed" style={{ gap: 48 }}>
            {/* True-Ratio 9:19.5 Tall iPhone with Pure Visual Spatial Trackpad */}
            <div style={{ display: "flex", justifyContent: "center" }}>
              <div className="iphone-true">
                <div className="iphone-true-notch" />

                <div style={{ padding: "6px 18px 10px", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <ThreePaceWordmark height={13} />
                    <span className="status-dot" />
                  </div>
                  <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-3)", fontWeight: 600 }}>
                    CPU 1.4 · 91%
                  </span>
                </div>

                {/* Pure Visual Spatial Mac Canvas (Zero tiny terminal text!) */}
                <div style={{ padding: "4px 16px 12px" }}>
                  <div
                    style={{
                      position: "relative",
                      height: 176,
                      borderRadius: 18,
                      background: "linear-gradient(155deg, #10131a 0%, #1e2636 100%)",
                      overflow: "hidden",
                      padding: 16,
                    }}
                  >
                    {/* Floating abstract macOS windows that fan apart on 3-finger Mission Control */}
                    <div
                      style={{
                        position: "absolute",
                        left: missionSpread ? 14 : 26,
                        top: missionSpread ? 16 : 24,
                        width: missionSpread ? 114 : 152,
                        height: missionSpread ? 74 : 96,
                        borderRadius: 12,
                        background: "rgba(255,255,255,0.14)",
                        border: "0.5px solid rgba(255,255,255,0.22)",
                        backdropFilter: "blur(10px)",
                        transition: "all 420ms cubic-bezier(0.22, 1, 0.36, 1)",
                      }}
                    />
                    <div
                      style={{
                        position: "absolute",
                        right: missionSpread ? 14 : 24,
                        bottom: missionSpread ? 16 : 22,
                        width: missionSpread ? 114 : 138,
                        height: missionSpread ? 74 : 82,
                        borderRadius: 12,
                        background: "rgba(255,255,255,0.92)",
                        boxShadow: "0 10px 26px rgba(0,0,0,0.25)",
                        transition: "all 420ms cubic-bezier(0.22, 1, 0.36, 1)",
                      }}
                    />

                    {/* Live Pointer */}
                    <span
                      style={{
                        position: "absolute",
                        left: `${cursor.x}%`,
                        top: `${cursor.y}%`,
                        transform: "translate(-3px, -3px)",
                        pointerEvents: "none",
                        transition: manual
                          ? "left 45ms linear, top 45ms linear"
                          : "left 440ms cubic-bezier(0.22, 1, 0.36, 1), top 440ms cubic-bezier(0.22, 1, 0.36, 1)",
                        filter: "drop-shadow(0 3px 8px rgba(0,0,0,0.45))",
                      }}
                    >
                      <MousePointer2 size={17} fill="#FFFFFF" color="#0B0C0F" strokeWidth={1.7} />
                    </span>
                  </div>
                </div>

                {/* Spacious Minimal Virtual Trackpad */}
                <div style={{ flex: 1, padding: "2px 16px 16px", display: "flex", flexDirection: "column", gap: 12 }}>
                  <div
                    className="live-trackpad"
                    style={{ flex: 1, minHeight: 240 }}
                    onPointerEnter={() => setManual(true)}
                    onPointerLeave={() => {
                      setManual(false);
                      setMissionSpread(false);
                    }}
                    onPointerMove={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      const x = Math.max(10, Math.min(90, ((e.clientX - r.left) / r.width) * 100));
                      const y = Math.max(12, Math.min(86, ((e.clientY - r.top) / r.height) * 100));
                      setCursor({ x, y });
                    }}
                    onClick={() => setMissionSpread((v) => !v)}
                  >
                    {!manual && (
                      <span
                        className="gesture-halo"
                        style={{ left: `${cursor.x}%`, top: `${cursor.y}%` }}
                      />
                    )}
                    <span style={{ fontSize: 12.5, fontWeight: 640, color: "var(--ink-2)" }}>
                      {manual ? (zh ? "点击切换调度中心" : "Tap for Mission Control") : (zh ? "移入体验触控板" : "Hover to glide")}
                    </span>
                  </div>

                  <div style={{ display: "flex", justifyContent: "center" }}>
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        padding: "6px 14px",
                        borderRadius: 999,
                        background: "var(--bg-soft)",
                        fontSize: 11.5,
                        fontWeight: 620,
                        color: "var(--ink-2)",
                      }}
                    >
                      <Keyboard size={13} />
                      <span>{zh ? "按需弹出键盘" : "On-demand Keyboard"}</span>
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Clean Editorial Copy */}
            <div>
              <div className="section-kicker">{zh ? "随时随地" : "ANYWHERE"}</div>
              <h2 className="section-title">
                {zh ? (
                  <>
                    你的 iPhone，
                    <br />
                    就是 Mac 的随身触控板。
                  </>
                ) : (
                  <>
                    Your iPhone becomes
                    <br />
                    your Mac&apos;s pocket trackpad.
                  </>
                )}
              </h2>
              <p className="section-desc">
                {zh
                  ? "内置 Tailscale 加密直连与局域网零配置发现。离开工位也能随时查看 Mac 画面与状态，用单指移动、双指右键与滚动、三指调度中心自然操控，全程点对点加密不上云。"
                  : "Embedded Tailscale encryption pairs with zero-config LAN discovery. Check your Mac display and drive it with natural multi-finger gestures—encrypted end to end, never via cloud."}
              </p>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
