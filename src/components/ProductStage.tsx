import { useEffect, useRef, useState } from "react";
import { Check, FileCode2, FileText, ShieldCheck } from "lucide-react";
import type { Lang } from "../i18n/useLang.ts";
import { ClaudeLogo, GeminiLogo, OpenAiLogo, ThreePaceWordmark } from "./BrandIcons.tsx";
import { DEMO_BOTS, RealBotAvatar, RealGroupAvatar, RealPersonAvatar } from "./RealAvatars.tsx";

/**
 * Scroll-linked, spacious 3pace macOS Desktop Hero window.
 * Unfolds smoothly from a gentle 3D perspective tilt into crisp flat alignment as you scroll.
 */
export function ProductStage({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [scrollT, setScrollT] = useState(0); // 0 = tilted entrance, 1 = settled flat
  const [selectedRoom, setSelectedRoom] = useState<"nova" | "design" | "api">("nova");
  const [approved, setApproved] = useState(false);

  useEffect(() => {
    const onScroll = () => {
      const el = stageRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const vh = window.innerHeight || 800;
      // 0 when top is near bottom of screen; 1 once top passes 28% from top
      const raw = (vh - rect.top) / (vh * 0.72);
      setScrollT(Math.max(0, Math.min(1, raw)));
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const rotateX = (1 - scrollT) * 7.5;
  const scale = 0.96 + scrollT * 0.04;

  const rooms = [
    {
      id: "nova" as const,
      name: "Nova App",
      members: [DEMO_BOTS.architect, DEMO_BOTS.reviewer, DEMO_BOTS.researcher, DEMO_BOTS.planner],
      meta: zh ? "2 人 · 4 Agent" : "2 Humans · 4 AI",
    },
    {
      id: "design" as const,
      name: "Design Kit",
      members: [DEMO_BOTS.planner, DEMO_BOTS.architect, DEMO_BOTS.researcher],
      meta: zh ? "组件与动效" : "Components",
    },
    {
      id: "api" as const,
      name: "API Gateway",
      members: [DEMO_BOTS.reviewer, DEMO_BOTS.architect],
      meta: zh ? "安全审计" : "Security",
    },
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
          <div className="mac-frame" style={{ minHeight: 496 }}>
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
                  <RealBotAvatar bot={DEMO_BOTS.architect} size={22} state="happy" />
                  <RealBotAvatar bot={DEMO_BOTS.reviewer} size={22} state="idle" />
                  <RealBotAvatar bot={DEMO_BOTS.researcher} size={22} state="idle" />
                </div>
                <span style={{ fontSize: 12.5, fontWeight: 700 }}>
                  {rooms.find((r) => r.id === selectedRoom)?.name}
                </span>
              </div>

              <span style={{ display: "inline-flex", alignItems: "center", gap: 7, opacity: 0.78 }}>
                <ClaudeLogo size={13} />
                <OpenAiLogo size={13} />
                <GeminiLogo size={13} />
              </span>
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
                  gap: 8,
                }}
              >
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
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: "var(--ink)" }}>{rm.name}</div>
                        <div style={{ fontSize: 11, color: "var(--ink-3)", marginTop: 2 }}>{rm.meta}</div>
                      </div>
                    </button>
                  );
                })}
              </aside>

              {/* Center Airy Conversation */}
              <div
                style={{
                  padding: "24px 28px",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "center",
                  gap: 22,
                  background: "#ffffff",
                }}
              >
                <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
                  <RealPersonAvatar initials="MI" bg="#E0E7FF" color="#3730A3" size={32} online />
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 700 }}>
                      Mia <span style={{ fontWeight: 500, color: "var(--ink-3)", marginLeft: 4 }}>P2P</span>
                    </div>
                    <div style={{ fontSize: 14, color: "var(--ink)", marginTop: 4, lineHeight: 1.6 }}>
                      {zh
                        ? "@Architect 重构重连锁并补测试，@Reviewer 审计边界后直接准备发版。"
                        : "@Architect refactor the reconnect lock with tests, @Reviewer audit edge cases."}
                    </div>
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
                  <RealBotAvatar bot={DEMO_BOTS.architect} size={34} state={approved ? "proud" : "working"} busy={!approved} />
                  <div style={{ flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                      <ClaudeLogo size={13} />
                      <span style={{ fontWeight: 700 }}>Architect</span>
                      <span style={{ color: "var(--ink-3)" }}>Claude Opus 4</span>
                    </div>
                    <div
                      style={{
                        marginTop: 8,
                        padding: "11px 14px",
                        borderRadius: 14,
                        border: "0.5px solid var(--border)",
                        background: "var(--bg-soft)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                      }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12.5, fontFamily: "var(--font-mono)", fontWeight: 600 }}>
                        <FileCode2 size={15} style={{ color: "var(--ink-2)" }} />
                        src/net/reconnect-fsm.ts
                      </span>
                      <span className="tabular" style={{ fontSize: 12, fontWeight: 700 }}>
                        <span style={{ color: "#16A34A" }}>+86</span> <span style={{ color: "#DC2626" }}>-19</span>
                      </span>
                    </div>
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
                  <RealBotAvatar bot={DEMO_BOTS.reviewer} size={34} state={approved ? "celebrate" : "happy"} />
                  <div style={{ flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                      <OpenAiLogo size={13} />
                      <span style={{ fontWeight: 700 }}>Reviewer</span>
                      <span style={{ color: "var(--ink-3)" }}>ChatGPT o3</span>
                    </div>
                    <div
                      style={{
                        marginTop: 8,
                        padding: "10px 14px",
                        borderRadius: 14,
                        border: approved ? "1px solid rgba(22,163,74,0.3)" : "0.5px solid var(--border)",
                        background: approved ? "#F0FDF4" : "#ffffff",
                        boxShadow: "var(--shadow-sm)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 12,
                      }}
                    >
                      <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink-2)" }}>
                        {approved ? (zh ? "已批准并完成推送" : "Approved & pushed") : (zh ? "边界审计通过 · 等待推送确认" : "Audit passed · Ready to push")}
                      </span>
                      <button
                        type="button"
                        onClick={() => setApproved((v) => !v)}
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
                        }}
                      >
                        <Check size={12} />
                        <span>{approved ? (zh ? "已批准" : "Done") : (zh ? "批准" : "Approve")}</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Right Minimal Workspace Dock */}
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
                  <div style={{ fontSize: 11, fontWeight: 680, color: "var(--ink-3)", letterSpacing: "0.04em" }}>
                    {zh ? "本地工作台" : "WORKSPACE"}
                  </div>
                  {[
                    { Icon: FileCode2, title: "reconnect-fsm.ts" },
                    { Icon: FileText, title: zh ? "发版清单.md" : "Release.md" },
                  ].map(({ Icon, title }) => (
                    <div
                      key={title}
                      style={{
                        padding: "10px 11px",
                        borderRadius: 12,
                        background: "#ffffff",
                        border: "0.5px solid var(--hairline)",
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        fontSize: 12,
                        fontWeight: 600,
                      }}
                    >
                      <Icon size={14} style={{ color: "var(--ink-2)" }} />
                      <span>{title}</span>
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
      </div>
    </section>
  );
}
