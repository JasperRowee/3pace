import { useEffect, useRef, useState } from "react";
import {
  AppWindow,
  CalendarCheck2,
  MessageSquare,
  MousePointer2,
  Smartphone,
  User,
  Users,
  Wifi,
} from "lucide-react";
import type { Lang } from "../i18n/useLang.ts";
import { ThreePaceWordmark } from "./BrandIcons.tsx";
import { DEMO_BOTS, RealBotAvatar, RealGroupAvatar } from "./RealAvatars.tsx";
import { useReveal } from "../hooks/useReveal.ts";
import { useScrollProgress } from "../hooks/useScrollProgress.ts";

const REMOTE_WAYPOINTS = [
  { x: 28, y: 32 },
  { x: 68, y: 42 },
  { x: 74, y: 74 },
  { x: 40, y: 56 },
];

/**
 * Seamless Hardware Spotlight — transparent background blends effortlessly
 * as the page breathes back from Obsidian into pure gallery white.
 * Scroll-linked hardware lift + staggered choreography on text and device.
 */
export function HardwareDuoStage({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const reveal = useReveal(0.16);
  const { ref: scrollRef, progress } = useScrollProgress();
  const [mode, setMode] = useState<"duo" | "remote">("duo");
  const [duoTab, setDuoTab] = useState<"chats" | "plans" | "hub" | "contacts" | "me">("chats");
  const [cursor, setCursor] = useState({ x: 28, y: 32 });
  const [manual, setManual] = useState(false);
  const padRef = useRef<HTMLDivElement | null>(null);
  const manualTimer = useRef<number | null>(null);

  useEffect(() => {
    if (mode !== "duo") return;
    const seq: Array<"chats" | "plans" | "hub" | "contacts" | "me"> = ["chats", "hub", "plans", "chats"];
    let i = 0;
    const id = window.setInterval(() => {
      i = (i + 1) % seq.length;
      setDuoTab(seq[i]!);
    }, 3200);
    return () => window.clearInterval(id);
  }, [mode]);

  useEffect(() => {
    if (manual) return;
    let i = 0;
    const id = window.setInterval(() => {
      i = (i + 1) % REMOTE_WAYPOINTS.length;
      setCursor(REMOTE_WAYPOINTS[i]!);
    }, 1700);
    return () => window.clearInterval(id);
  }, [manual]);

  const handlePadPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = padRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = Math.max(10, Math.min(90, ((e.clientX - rect.left) / rect.width) * 100));
    const y = Math.max(10, Math.min(90, ((e.clientY - rect.top) / rect.height) * 100));
    setManual(true);
    setCursor({ x, y });
    if (manualTimer.current) window.clearTimeout(manualTimer.current);
    manualTimer.current = window.setTimeout(() => setManual(false), 3000);
  };

  const duoNav = [
    { id: "chats" as const, Icon: MessageSquare, label: zh ? "消息" : "Chats", badge: 0 },
    { id: "plans" as const, Icon: CalendarCheck2, label: zh ? "计划" : "Plans", badge: 0 },
    { id: "hub" as const, Icon: AppWindow, label: zh ? "工作台" : "Hub", badge: 1 },
    { id: "contacts" as const, Icon: Users, label: zh ? "通讯录" : "Team", badge: 0 },
    { id: "me" as const, Icon: User, label: zh ? "我的" : "Me", badge: 0 },
  ];

  const deviceY = (0.5 - progress) * 26;
  const deviceScale = 0.96 + Math.min(1, progress * 1.1) * 0.04;

  return (
    <section id="mobile" className="hardware-section is-seamless">
      <div ref={reveal.ref} className={`container choreo-group ${reveal.visible ? "is-in" : ""}`}>
        <div className="hardware-split">
          {/* Left Editorial Column */}
          <div className="hardware-copy">
            <div className="editorial-kicker st-1">
              {zh ? "04 · 跨端随身 × IPHONE DUO × 远程操控" : "04 · iOS COMPANION × IPHONE DUO × REMOTE"}
            </div>
            <h2 className="chapter-title st-2">
              {zh ? (
                <>
                  离开工位，
                  <br />
                  整张 Mac 桌面装进口袋。
                </>
              ) : (
                <>
                  Step away from your desk.
                  <br />
                  Keep your Mac in your pocket.
                </>
              )}
            </h2>
            <p className="chapter-lead st-3" style={{ marginTop: 18 }}>
              {zh
                ? "原生 iOS 伴侣端深度适配标准 iPhone 与 iPhone Duo 宽屏右侧悬浮导航。出门在外照样收发人机群聊、点批高危发版命令，还能实时投屏并用精准触控板远程控制你的 Mac。"
                : "Native iOS companion tailored for iPhone and iPhone Duo's right-edge vertical rail. Stay on top of human+AI rooms, approve privileged commands, and steer your Mac live over P2P."}
            </p>

            <div className="stage-tabs st-4" style={{ margin: "28px 0 0" }} role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "duo"}
                onClick={() => setMode("duo")}
                className={`stage-tab ${mode === "duo" ? "is-active" : ""}`}
              >
                <Smartphone size={14} />
                <span>{zh ? "iPhone Duo 宽屏形态" : "iPhone Duo"}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "remote"}
                onClick={() => setMode("remote")}
                className={`stage-tab ${mode === "remote" ? "is-active" : ""}`}
              >
                <MousePointer2 size={14} />
                <span>{zh ? "远程触控 Mac" : "Mac Remote"}</span>
              </button>
            </div>

            <div className="hardware-specs">
              <div className="st-5">
                <strong>{zh ? "iPhone Duo 专属右侧导航与 14 种神经语音" : "iPhone Duo Rail & 14 Neural TTS Voices"}</strong>
                <span>{zh ? "悬浮竖向导航自然落在右侧状态栏正下方，支持 14 种拟真音色语音播报与静默自动更新" : "Floating right-edge rail for thumb reach, plus 14 neural TTS voices and silent background updates"}</span>
              </div>
              <div className="st-6">
                <strong>{zh ? "零明文 APNs 推送 + P2P 实时远程触控" : "Zero-Plaintext APNs + P2P Mac Remote"}</strong>
                <span>{zh ? "推送通道只发唤醒信号，正文绝不经云端，全部经由局域网 / Tailnet 加密直连拉取与 1:1 远程操控" : "APNs only wakes the device—zero message plaintext ever touches cloud relays; all sync & remote control run over encrypted LAN/Tailnet"}</span>
              </div>
            </div>
          </div>

          {/* Right: Freestanding Sculptural Hardware with Scroll-Linked Depth */}
          <div ref={scrollRef} className="hardware-stage-right st-stage">
            <div className="hardware-halo" aria-hidden="true" />
            <div
              style={{
                position: "relative",
                zIndex: 2,
                transform: `translate3d(0, ${deviceY.toFixed(1)}px, 0) scale(${deviceScale.toFixed(4)})`,
                transition: "transform 110ms linear",
                willChange: "transform",
              }}
            >
              {mode === "duo" ? (
                <div className="iphone-duo-device is-spotlight" aria-label="iPhone Duo Showcase">
                  <div className="duo-right-hardware" aria-hidden="true">
                    <div className="duo-cam-dot" />
                    <div className="duo-clock tabular">12:17</div>
                    <div className="duo-wifi-ring">
                      <Wifi size={15} strokeWidth={2.2} />
                    </div>
                  </div>

                  <nav className="duo-floating-rail" aria-label="iPhone Duo Rail">
                    {duoNav.map(({ id, Icon, label, badge }) => {
                      const active = duoTab === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setDuoTab(id)}
                          className={`duo-rail-btn ${active ? "is-active" : ""}`}
                        >
                          <span style={{ position: "relative", display: "inline-flex" }}>
                            <Icon size={15} strokeWidth={active ? 2.2 : 1.75} />
                            {badge > 0 && <span className="duo-rail-badge">{badge}</span>}
                          </span>
                          <span>{label}</span>
                        </button>
                      );
                    })}
                  </nav>

                  <div className="duo-main-pane">
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <ThreePaceWordmark height={15} />
                        <span className="status-dot" />
                      </div>
                      <span style={{ fontSize: 11, fontWeight: 620, color: "var(--ink-3)" }}>
                        {zh ? "P2P 已连 Mac" : "Mac Live"}
                      </span>
                    </div>

                    <div className="duo-assistant-card">
                      <RealBotAvatar bot={DEMO_BOTS.architect} size={48} state="happy" />
                      <div style={{ marginTop: 8, display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
                        <span style={{ fontSize: 15, fontWeight: 740 }}>Architect</span>
                        <span className="duo-role-pill">{zh ? "主助理" : "Lead"}</span>
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--ink-3)", marginTop: 3 }}>
                        {zh ? "3 个项目群在线 · 1 项待审批" : "3 rooms live · 1 approval waiting"}
                      </div>
                    </div>

                    <div className="duo-approval-pill">
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11.5, fontWeight: 640 }}>
                        <span style={{ width: 6, height: 6, borderRadius: 999, background: "#0B0C0F" }} />
                        {zh ? "待处理审批 · 1" : "Pending · 1"}
                      </span>
                      <span className="duo-pill-cta">{zh ? "处理 →" : "Review →"}</span>
                    </div>

                    <div style={{ display: "flex", gap: 6, marginTop: 10, marginBottom: 10 }}>
                      {[zh ? "全部" : "All", zh ? "群聊" : "Rooms", zh ? "好友" : "Peers", "AI"].map((chip, i) => (
                        <span key={chip} className={`duo-chip ${i === 0 ? "is-active" : ""}`}>
                          {chip}
                        </span>
                      ))}
                    </div>

                    <div className="duo-thread-list">
                      {[
                        {
                          title: "Nova App",
                          preview: zh ? "已采用盲评方案：候选 A 胜出…" : "Adopted Blind Arena winner A…",
                          members: [DEMO_BOTS.architect, DEMO_BOTS.reviewer, DEMO_BOTS.researcher, DEMO_BOTS.planner],
                          time: "12:16",
                        },
                        {
                          title: "Design Kit",
                          preview: zh ? "右侧导航栏已对齐安全区…" : "Right rail aligned cleanly…",
                          members: [DEMO_BOTS.planner, DEMO_BOTS.architect, DEMO_BOTS.researcher],
                          time: "11:42",
                        },
                        {
                          title: "API Gateway",
                          preview: zh ? "42 项边界测试全部通过" : "All 42 edge tests passed",
                          members: [DEMO_BOTS.reviewer, DEMO_BOTS.architect],
                          time: zh ? "昨天" : "Yest",
                        },
                      ].map((row) => (
                        <div key={row.title} className="duo-thread-row">
                          <RealGroupAvatar members={row.members} size={34} />
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                              <span style={{ fontSize: 12.5, fontWeight: 720 }}>{row.title}</span>
                              <span style={{ fontSize: 10.5, color: "var(--ink-3)" }}>{row.time}</span>
                            </div>
                            <div
                              style={{
                                fontSize: 11,
                                color: "var(--ink-3)",
                                whiteSpace: "nowrap",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                marginTop: 2,
                              }}
                            >
                              {row.preview}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="iphone-true" style={{ width: 306, minHeight: 576 }}>
                  <div className="iphone-true-notch" />
                  <div style={{ padding: "8px 16px 16px", display: "flex", flexDirection: "column", gap: 12, flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                      <ThreePaceWordmark height={14} />
                      <span className="live-pill-chip" style={{ fontSize: 10.5 }}>
                        <span className="live-dot-sm" />
                        {zh ? "Mac 投屏中 · 60fps" : "Mac Stream · 60fps"}
                      </span>
                    </div>

                    <div className="phone-mirror-box" style={{ height: 144 }}>
                      <div className="phone-mirror-bar" />
                      <div className="phone-mirror-lines">
                        <span style={{ width: "78%" }} />
                        <span style={{ width: "54%" }} />
                        <span style={{ width: "86%" }} />
                        <span style={{ width: "64%" }} />
                      </div>
                      <div className="phone-mirror-dot" style={{ left: `${cursor.x}%`, top: `${cursor.y}%` }} />
                    </div>

                    <div
                      ref={padRef}
                      className="live-trackpad"
                      style={{ flex: 1, minHeight: 230 }}
                      onPointerMove={handlePadPointer}
                      onPointerDown={handlePadPointer}
                    >
                      <div className="gesture-halo" style={{ left: `${cursor.x}%`, top: `${cursor.y}%` }} />
                      <span style={{ fontSize: 12.5, fontWeight: 660, color: "var(--ink-2)" }}>
                        {zh ? "精准远程触控板" : "Precision Trackpad"}
                      </span>
                      <span style={{ fontSize: 11, color: "var(--ink-3)" }}>
                        {zh ? "滑动即时同步控制 Mac 光标" : "Drag to move Mac cursor live"}
                      </span>
                    </div>

                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                      <button type="button" onClick={() => setCursor({ x: 74, y: 74 })} className="phone-key-btn">
                        ⌘ {zh ? "点击批准" : "Click"}
                      </button>
                      <button type="button" onClick={() => setCursor({ x: 28, y: 32 })} className="phone-key-btn">
                        {zh ? "回到桌面" : "Desktop"}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
