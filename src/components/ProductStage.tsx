import { useEffect, useRef, useState } from "react";
import {
  Check,
  Cpu,
  FileCode2,
  FileText,
  GitBranch,
  Layers,
  Scale,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Users,
  Wallet,
} from "lucide-react";
import type { Lang } from "../i18n/useLang.ts";
import { ClaudeLogo, GeminiLogo, OpenAiLogo, ThreePaceWordmark } from "./BrandIcons.tsx";
import { DEMO_BOTS, RealBotAvatar, RealGroupAvatar, RealPersonAvatar } from "./RealAvatars.tsx";

const HERO_PHASE_COUNT = 4;

/**
 * Act 1 — Scroll-unfolding macOS Desktop Live Theater.
 * Automatically plays an 8-second multi-agent + human collaboration choreography
 * so visitors immediately see 3pace alive without clicking anything.
 */
export function ProductStage({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [scrollT, setScrollT] = useState(0);
  const [selectedRoom, setSelectedRoom] = useState<"nova" | "design" | "api">("nova");
  const [phase, setPhase] = useState(0); // 0: human ask, 1: architect diff, 2: reviewer audit, 3: approved & synced
  const [manualOverride, setManualOverride] = useState<boolean | null>(null);

  useEffect(() => {
    const onScroll = () => {
      const el = stageRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const vh = window.innerHeight || 800;
      const raw = (vh - rect.top) / (vh * 0.72);
      setScrollT(Math.max(0, Math.min(1, raw)));
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setManualOverride(null);
      setPhase((p) => (p + 1) % HERO_PHASE_COUNT);
    }, 2400);
    return () => window.clearInterval(timer);
  }, []);

  const rotateX = (1 - scrollT) * 7;
  const scale = 0.965 + scrollT * 0.035;
  const approved = manualOverride !== null ? manualOverride : phase === 3;
  const showArchitect = phase >= 1 || manualOverride !== null;
  const showReviewer = phase >= 2 || manualOverride !== null;

  const rooms = [
    {
      id: "nova" as const,
      name: "Nova App",
      members: [DEMO_BOTS.architect, DEMO_BOTS.reviewer, DEMO_BOTS.researcher, DEMO_BOTS.planner],
      meta: zh ? "2 真人 · 4 Agent" : "2 Humans · 4 AI",
      unread: selectedRoom === "nova" ? 0 : 2,
    },
    {
      id: "design" as const,
      name: "Design Kit",
      members: [DEMO_BOTS.planner, DEMO_BOTS.architect, DEMO_BOTS.researcher],
      meta: zh ? "组件与动效" : "Design System",
      unread: 1,
    },
    {
      id: "api" as const,
      name: "API Gateway",
      members: [DEMO_BOTS.reviewer, DEMO_BOTS.architect],
      meta: zh ? "安全审计" : "Security",
      unread: 0,
    },
  ];

  const capabilityIndex = [
    { href: "#collab", Icon: Users, label: zh ? "真人×多模型群聊" : "Human + AI Rooms" },
    { href: "#arena", Icon: Scale, label: zh ? "派单路由与盲测榜单" : "Routing & Blind Arena" },
    { href: "#workflows", Icon: GitBranch, label: zh ? "自定义工作流" : "Custom Workflows" },
    { href: "#workflows", Icon: Sparkles, label: zh ? "小程序与定时计划" : "MiniApps & Routines" },
    { href: "#os-control", Icon: ShieldCheck, label: zh ? "OS 执行与审批" : "OS Control & Approvals" },
    { href: "#mobile", Icon: Smartphone, label: zh ? "iPhone Duo 远程控制" : "iPhone Duo & Remote" },
    { href: "#subscriptions", Icon: Wallet, label: zh ? "订阅成本与本地隐私" : "Billing & Local-First" },
  ];

  return (
    <section className="stage-section" aria-label={zh ? "桌面端实景" : "Desktop Showcase"}>
      <div className="container" ref={stageRef} style={{ perspective: 1400 }}>
        <div
          className="stage-canvas"
          style={{
            display: "block",
            padding: 20,
            transform: `rotateX(${rotateX.toFixed(2)}deg) scale(${scale.toFixed(4)})`,
            transformOrigin: "center top",
            transition: "transform 120ms linear",
            willChange: "transform",
          }}
        >
          <div className="mac-frame" style={{ minHeight: 516, position: "relative" }}>
            {/* Ambient Live Timeline Bar */}
            <div className="hero-live-bar" aria-hidden="true">
              <div
                className="hero-live-bar-fill"
                style={{ width: `${((phase + 1) / HERO_PHASE_COUNT) * 100}%` }}
              />
            </div>

            {/* Crisp Window Bar */}
            <div className="mac-titlebar" style={{ height: 52, padding: "0 18px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <div className="mac-traffic">
                  <span style={{ background: "#FF5F57" }} />
                  <span style={{ background: "#FEBC2E" }} />
                  <span style={{ background: "#28C840" }} />
                </div>
                <ThreePaceWordmark height={14} />
                <span className="status-dot" />
              </div>

              {/* Floating Room Member Pill */}
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "4px 14px 4px 8px",
                  borderRadius: 999,
                  background: "#ffffff",
                  border: "0.5px solid var(--border)",
                  boxShadow: "0 2px 10px rgba(0,0,0,0.045)",
                }}
              >
                <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <RealPersonAvatar initials="AX" bg="#DCFCE7" color="#166534" size={22} online />
                  <RealPersonAvatar initials="MI" bg="#E0E7FF" color="#3730A3" size={22} online />
                  <span style={{ width: 1, height: 14, background: "var(--hairline)", margin: "0 2px" }} />
                  <RealBotAvatar bot={DEMO_BOTS.architect} size={22} state={phase === 1 ? "working" : "happy"} />
                  <RealBotAvatar bot={DEMO_BOTS.reviewer} size={22} state={phase === 2 ? "thinking" : "idle"} />
                  <RealBotAvatar bot={DEMO_BOTS.researcher} size={22} state="idle" />
                </div>
                <span style={{ fontSize: 12.5, fontWeight: 700 }}>
                  {rooms.find((r) => r.id === selectedRoom)?.name}
                </span>
              </div>

              <div style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
                <span className="live-pill-chip">
                  <span className="live-dot-sm" />
                  {phase === 0 && (zh ? "P2P 派发任务" : "P2P Dispatch")}
                  {phase === 1 && (zh ? "Architect 编写 Diff" : "Architect Writing")}
                  {phase === 2 && (zh ? "Reviewer 盲审通过" : "Reviewer Auditing")}
                  {phase === 3 && (zh ? "已批准并同步双端" : "Approved & Synced")}
                </span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6, opacity: 0.78 }}>
                  <ClaudeLogo size={13} />
                  <OpenAiLogo size={13} />
                  <GeminiLogo size={13} />
                </span>
              </div>
            </div>

            {/* Clean Airy 3-Pane Body */}
            <div className="desktop-3pane">
              {/* Left Sidebar */}
              <aside
                style={{
                  borderRight: "0.5px solid var(--hairline)",
                  background: "var(--bg-soft)",
                  padding: "16px 12px",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  gap: 12,
                }}
              >
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div
                    style={{
                      padding: "0 8px 6px",
                      fontSize: 10.5,
                      fontWeight: 700,
                      letterSpacing: "0.06em",
                      color: "var(--ink-3)",
                      textTransform: "uppercase",
                    }}
                  >
                    {zh ? "加密项目群" : "P2P ROOMS"}
                  </div>
                  {rooms.map((rm) => {
                    const active = selectedRoom === rm.id;
                    return (
                      <button
                        key={rm.id}
                        type="button"
                        onClick={() => setSelectedRoom(rm.id)}
                        style={{
                          width: "100%",
                          padding: "9px 10px",
                          borderRadius: 14,
                          border: "none",
                          background: active ? "#ffffff" : "transparent",
                          boxShadow: active ? "0 3px 12px rgba(0,0,0,0.06)" : "none",
                          display: "flex",
                          alignItems: "center",
                          gap: 10,
                          textAlign: "left",
                          cursor: "pointer",
                          transition: "background 180ms ease, box-shadow 180ms ease",
                        }}
                      >
                        <RealGroupAvatar members={rm.members} size={36} />
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: 13, fontWeight: 700, color: "var(--ink)" }}>{rm.name}</div>
                          <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 2 }}>{rm.meta}</div>
                        </div>
                        {rm.unread > 0 && (
                          <span
                            className="tabular"
                            style={{
                              minWidth: 18,
                              height: 18,
                              padding: "0 5px",
                              borderRadius: 999,
                              background: "var(--ink)",
                              color: "#ffffff",
                              fontSize: 10,
                              fontWeight: 700,
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            {rm.unread}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                <div
                  style={{
                    padding: "10px 12px",
                    borderRadius: 14,
                    background: "#ffffff",
                    border: "0.5px solid var(--hairline)",
                    fontSize: 11.5,
                    color: "var(--ink-2)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
                    <Cpu size={13} />
                    {zh ? "前缀缓存" : "Cache Hit"}
                  </span>
                  <span className="tabular" style={{ fontWeight: 720, color: "#16A34A" }}>
                    96.4%
                  </span>
                </div>
              </aside>

              {/* Center Live Choreography Feed */}
              <div
                style={{
                  padding: "24px 28px",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "center",
                  gap: 20,
                  background: "#ffffff",
                }}
              >
                {/* Step 1: Teammate P2P prompt */}
                <div className="choreo-row is-shown">
                  <RealPersonAvatar initials="MI" bg="#E0E7FF" color="#3730A3" size={32} online />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700 }}>
                      Mia <span style={{ fontWeight: 500, color: "var(--ink-3)", marginLeft: 4 }}>P2P · MacBook Pro</span>
                    </div>
                    <div style={{ fontSize: 14, color: "var(--ink)", marginTop: 4, lineHeight: 1.6 }}>
                      <span className="mention-chip">@Architect</span>{" "}
                      {zh ? "重构重连锁并补单元测试，" : "refactor the reconnect lock with tests, "}
                      <span className="mention-chip">@Reviewer</span>{" "}
                      {zh ? "审计边界后直接准备发版。" : "audit edge cases and prepare release."}
                    </div>
                  </div>
                </div>

                {/* Step 2: Architect (Claude Opus 4) real-time diff */}
                <div className={`choreo-row ${showArchitect ? "is-shown" : "is-dim"}`}>
                  <RealBotAvatar
                    bot={DEMO_BOTS.architect}
                    size={34}
                    state={approved ? "proud" : phase === 1 ? "working" : "happy"}
                    busy={phase === 1}
                  />
                  <div style={{ flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                      <ClaudeLogo size={13} />
                      <span style={{ fontWeight: 700 }}>Architect</span>
                      <span style={{ color: "var(--ink-3)" }}>Claude Opus 4 · Alex</span>
                    </div>
                    <div
                      style={{
                        marginTop: 8,
                        padding: "11px 14px",
                        borderRadius: 14,
                        border: phase === 1 ? "1px solid rgba(37, 99, 235, 0.28)" : "0.5px solid var(--border)",
                        background: "var(--bg-soft)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        transition: "border-color 280ms ease, box-shadow 280ms ease",
                        boxShadow: phase === 1 ? "0 6px 20px rgba(37, 99, 235, 0.08)" : "none",
                      }}
                    >
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 8,
                          fontSize: 12.5,
                          fontFamily: "var(--font-mono)",
                          fontWeight: 600,
                        }}
                      >
                        <FileCode2 size={15} style={{ color: "var(--ink-2)" }} />
                        src/net/reconnect-fsm.ts
                      </span>
                      <span className="tabular" style={{ fontSize: 12, fontWeight: 700 }}>
                        <span style={{ color: "#16A34A" }}>+86</span>{" "}
                        <span style={{ color: "#DC2626" }}>-19</span>
                      </span>
                    </div>
                  </div>
                </div>

                {/* Step 3: Reviewer (ChatGPT o3) audit & approval */}
                <div className={`choreo-row ${showReviewer ? "is-shown" : "is-dim"}`}>
                  <RealBotAvatar
                    bot={DEMO_BOTS.reviewer}
                    size={34}
                    state={approved ? "celebrate" : phase === 2 ? "thinking" : "idle"}
                    busy={phase === 2}
                  />
                  <div style={{ flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                      <OpenAiLogo size={13} />
                      <span style={{ fontWeight: 700 }}>Reviewer</span>
                      <span style={{ color: "var(--ink-3)" }}>ChatGPT o3 · Mia</span>
                    </div>
                    <div
                      style={{
                        marginTop: 8,
                        padding: "10px 14px",
                        borderRadius: 14,
                        border: approved ? "1px solid rgba(22,163,74,0.35)" : "0.5px solid var(--border)",
                        background: approved ? "#F0FDF4" : "#ffffff",
                        boxShadow: "var(--shadow-sm)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 12,
                        transition: "background 320ms ease, border-color 320ms ease",
                      }}
                    >
                      <span style={{ fontSize: 12.5, fontWeight: 600, color: approved ? "#166534" : "var(--ink-2)" }}>
                        {approved
                          ? zh
                            ? "已批准 · 42 项测试通过并同步至 iPhone"
                            : "Approved · 42 tests passed & synced to iPhone"
                          : zh
                            ? "边界审计通过 · 等待签发构建命令"
                            : "Audit passed · Ready to sign release"}
                      </span>
                      <button
                        type="button"
                        onClick={() => setManualOverride(!approved)}
                        style={{
                          height: 28,
                          padding: "0 12px",
                          borderRadius: 999,
                          border: "none",
                          background: approved ? "#16A34A" : "var(--ink)",
                          color: "#ffffff",
                          fontSize: 11.5,
                          fontWeight: 640,
                          cursor: "pointer",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          transition: "background 220ms ease",
                        }}
                      >
                        <Check size={12} />
                        <span>{approved ? (zh ? "已放行" : "Done") : zh ? "批准" : "Approve"}</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Right Live Workspace Dock */}
              <aside
                style={{
                  borderLeft: "0.5px solid var(--hairline)",
                  background: "var(--bg-soft)",
                  padding: "18px 14px",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                }}
              >
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ fontSize: 11, fontWeight: 680, color: "var(--ink-3)", letterSpacing: "0.05em" }}>
                    {zh ? "实时工作台" : "LIVE WORKBENCH"}
                  </div>
                  {[
                    {
                      Icon: FileCode2,
                      title: "reconnect-fsm.ts",
                      sub: zh ? "Diff 已生成" : "Diff ready",
                      active: phase === 1,
                    },
                    {
                      Icon: FileText,
                      title: zh ? "发版清单.md" : "Release.md",
                      sub: zh ? "42/42 通过" : "42/42 passed",
                      active: phase === 2,
                    },
                    {
                      Icon: Layers,
                      title: zh ? "发版流水线" : "Release Flow",
                      sub: approved ? (zh ? "已同步 iOS" : "Synced iOS") : zh ? "待审批" : "Pending",
                      active: phase === 3,
                    },
                  ].map(({ Icon, title, sub, active }) => (
                    <div
                      key={title}
                      style={{
                        padding: "10px 11px",
                        borderRadius: 13,
                        background: "#ffffff",
                        border: active ? "1px solid rgba(11,12,15,0.22)" : "0.5px solid var(--hairline)",
                        boxShadow: active ? "0 6px 16px rgba(11,12,15,0.06)" : "none",
                        display: "flex",
                        alignItems: "center",
                        gap: 9,
                        transition: "border-color 260ms ease, box-shadow 260ms ease, transform 260ms ease",
                        transform: active ? "translateX(-2px)" : "translateX(0)",
                      }}
                    >
                      <Icon size={14} style={{ color: active ? "var(--ink)" : "var(--ink-3)", flexShrink: 0 }} />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12, fontWeight: 660, color: "var(--ink)" }}>{title}</div>
                        <div style={{ fontSize: 10.5, color: active ? "#16A34A" : "var(--ink-3)", marginTop: 1 }}>{sub}</div>
                      </div>
                    </div>
                  ))}
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "var(--ink-3)" }}>
                  <ShieldCheck size={14} style={{ color: "var(--online)" }} />
                  <span>~/.3pace · Local</span>
                </div>
              </aside>
            </div>
          </div>
        </div>

        {/* Instant 7-Capability Overview Ribbon — Visitors grasp the entire product in 3 seconds */}
        <div className="capability-ribbon" aria-label={zh ? "核心板块导览" : "Feature Overview"}>
          {capabilityIndex.map(({ href, Icon, label }) => (
            <a key={label} href={href} className="capability-pill">
              <Icon size={14} />
              <span>{label}</span>
            </a>
          ))}
        </div>
      </div>
    </section>
  );
}
