import { useEffect, useRef, useState } from "react";
import {
  AppWindow,
  CalendarCheck2,
  Check,
  MessageSquare,
  MonitorSmartphone,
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

const AUTO_POINTS = [
  { x: 26, y: 34, labelZh: "查看项目列表", labelEn: "Browse rooms" },
  { x: 64, y: 42, labelZh: "定位代码 Diff", labelEn: "Inspect diff" },
  { x: 74, y: 74, labelZh: "点击批准发版", labelEn: "Tap Approve" },
  { x: 42, y: 58, labelZh: "切换运行终端", labelEn: "Switch terminal" },
];

/**
 * Act 6 — Mobile Companion × Bespoke iPhone Duo Right-Rail Layout × Live Mac Remote Control.
 * Auto-glides a remote cursor across the mirrored Mac viewport in lockstep with the iPhone trackpad,
 * while also letting visitors switch between iPhone Duo (authentic right-edge navigation rail) and Remote Trackpad.
 */
export function ActMobileDuoRemote({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const reveal = useReveal();
  const [deviceMode, setDeviceMode] = useState<"duo" | "remote">("duo");
  const [autoIdx, setAutoIdx] = useState(0);
  const [cursor, setCursor] = useState({ x: 26, y: 34 });
  const [manualActive, setManualActive] = useState(false);
  const [duoTab, setDuoTab] = useState<"chats" | "plans" | "hub" | "contacts" | "me">("chats");
  const manualTimer = useRef<number | null>(null);
  const padRef = useRef<HTMLDivElement | null>(null);

  // Ambient cursor choreography across Mac & Phone trackpad
  useEffect(() => {
    if (manualActive) return;
    const id = window.setInterval(() => {
      setAutoIdx((i) => {
        const next = (i + 1) % AUTO_POINTS.length;
        const pt = AUTO_POINTS[next]!;
        setCursor({ x: pt.x, y: pt.y });
        return next;
      });
    }, 1700);
    return () => window.clearInterval(id);
  }, [manualActive]);

  // Gently cycle Duo tabs when in Duo view so the right rail subtly comes alive
  useEffect(() => {
    if (deviceMode !== "duo") return;
    const order: Array<"chats" | "plans" | "hub" | "contacts" | "me"> = ["chats", "hub", "plans", "chats"];
    let idx = 0;
    const id = window.setInterval(() => {
      idx = (idx + 1) % order.length;
      setDuoTab(order[idx]!);
    }, 3400);
    return () => window.clearInterval(id);
  }, [deviceMode]);

  const handleTrackpadPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = padRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = Math.max(8, Math.min(92, ((e.clientX - rect.left) / rect.width) * 100));
    const y = Math.max(10, Math.min(90, ((e.clientY - rect.top) / rect.height) * 100));
    setManualActive(true);
    setCursor({ x, y });
    if (manualTimer.current) window.clearTimeout(manualTimer.current);
    manualTimer.current = window.setTimeout(() => setManualActive(false), 3200);
  };

  const activePoint = AUTO_POINTS[autoIdx]!;
  const duoNavItems = [
    { id: "chats" as const, Icon: MessageSquare, label: zh ? "消息" : "Chats", badge: 0 },
    { id: "plans" as const, Icon: CalendarCheck2, label: zh ? "计划" : "Plans", badge: 0 },
    { id: "hub" as const, Icon: AppWindow, label: zh ? "工作台" : "Hub", badge: 1 },
    { id: "contacts" as const, Icon: Users, label: zh ? "通讯录" : "Team", badge: 0 },
    { id: "me" as const, Icon: User, label: zh ? "我的" : "Me", badge: 0 },
  ];

  return (
    <section id="mobile" className="chapter">
      <div ref={reveal.ref} className={`container reveal-block ${reveal.visible ? "is-visible" : ""}`}>
        <div className="chapter-head-split">
          <div>
            <div className="chapter-tag">
              <MonitorSmartphone size={13} />
              <span>{zh ? "05 · 双端随身 × iPhone Duo × 远程控制" : "05 · iOS COMPANION × iPHONE DUO × REMOTE"}</span>
            </div>
            <h2 className="chapter-title">
              {zh ? (
                <>
                  离开工位不掉线，
                  <br />
                  手机装下整张 Mac 桌面。
                </>
              ) : (
                <>
                  Step away from your desk.
                  <br />
                  Carry your entire Mac workspace in your pocket.
                </>
              )}
            </h2>
          </div>

          <p className="chapter-lead">
            {zh
              ? "原生 iOS 伴侣端专为 iPhone 与 iPhone Duo 宽屏右侧悬浮导航深度打磨；不仅随时收发群消息、点批高危命令，还能直接投屏并用精准触控板远程操作你的 Mac。"
              : "A bespoke native iOS companion—complete with iPhone Duo's right-edge vertical navigation rail—plus live Mac screen streaming and a precision remote touch trackpad."}
          </p>
        </div>

        {/* Mode Switch Pill */}
        <div style={{ display: "flex", justifyContent: "center", marginTop: 28 }}>
          <div className="stage-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={deviceMode === "duo"}
              onClick={() => setDeviceMode("duo")}
              className={`stage-tab ${deviceMode === "duo" ? "is-active" : ""}`}
            >
              <Smartphone size={14} />
              <span>{zh ? "iPhone Duo 右侧栏形态" : "iPhone Duo Layout"}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={deviceMode === "remote"}
              onClick={() => setDeviceMode("remote")}
              className={`stage-tab ${deviceMode === "remote" ? "is-active" : ""}`}
            >
              <MousePointer2 size={14} />
              <span>{zh ? "远程控制 Mac 触控板" : "Live Mac Remote"}</span>
            </button>
          </div>
        </div>

        <div className="theater-frame" style={{ marginTop: 18 }}>
          <div className="mobile-remote-stage">
            {/* Left: Live Synced Mac Desktop Mirror */}
            <div className="remote-mac-column">
              <div className="remote-mac-window">
                <div className="ui-window-bar">
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <div className="mac-traffic">
                      <span style={{ background: "#FF5F57" }} />
                      <span style={{ background: "#FEBC2E" }} />
                      <span style={{ background: "#28C840" }} />
                    </div>
                    <span>MacBook Pro · 60fps P2P Stream</span>
                  </div>
                  <span className="live-pill-chip">
                    <span className="live-dot-sm" />
                    {manualActive
                      ? zh
                        ? "正在手动遥控"
                        : "Manual Control"
                      : zh
                        ? activePoint.labelZh
                        : activePoint.labelEn}
                  </span>
                </div>

                {/* Miniature Interactive Mac Viewport with Gliding Remote Cursor */}
                <div className="remote-mac-screen">
                  <div className="rmac-sidebar">
                    <div className="rmac-pill active" />
                    <div className="rmac-pill" />
                    <div className="rmac-pill" />
                  </div>
                  <div className="rmac-main">
                    <div className="rmac-card">
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <RealBotAvatar bot={DEMO_BOTS.architect} size={24} state="happy" />
                        <span style={{ fontSize: 12, fontWeight: 700 }}>Nova App · reconnect-fsm.ts</span>
                        <span className="tabular" style={{ marginLeft: "auto", fontSize: 11, color: "#16A34A", fontWeight: 700 }}>
                          +86 -19
                        </span>
                      </div>
                      <div className="rmac-code-bars">
                        <span style={{ width: "86%" }} />
                        <span style={{ width: "68%" }} />
                        <span style={{ width: "74%" }} />
                      </div>
                    </div>

                    <div className="rmac-action-row">
                      <span style={{ fontSize: 12, color: "var(--ink-2)", fontWeight: 600 }}>
                        {zh ? "发版构建已就绪" : "Release build ready"}
                      </span>
                      <span
                        className={`rmac-approve-chip ${cursor.x > 60 && cursor.y > 60 ? "is-hovered" : ""}`}
                      >
                        <Check size={11} />
                        {zh ? "批准并推送" : "Approve & Push"}
                      </span>
                    </div>
                  </div>

                  {/* Gliding Live Remote Pointer */}
                  <div
                    className="remote-mac-cursor"
                    style={{ left: `${cursor.x}%`, top: `${cursor.y}%` }}
                  >
                    <MousePointer2 size={18} fill="#0B0C0F" color="#FFFFFF" strokeWidth={1.8} />
                    <span className="remote-cursor-tag">iPhone</span>
                  </div>
                </div>
              </div>

              <div className="remote-feature-notes">
                <div>
                  <strong>{zh ? "自适应低延迟帧流" : "Adaptive Low-Latency Stream"}</strong>
                  <span>{zh ? "局域网与 Tailnet 端到端直连，弱网自动降码率保跟手" : "Direct P2P over LAN or Tailnet with adaptive frame pacing"}</span>
                </div>
                <div>
                  <strong>{zh ? "原生 iPhone Duo 适配" : "Native iPhone Duo Ergonomics"}</strong>
                  <span>{zh ? "宽屏状态下竖向悬浮导航贴合右侧拇指热区，不挤占阅读视野" : "Floating right-edge vertical rail tailored for thumb reach on Duo"}</span>
                </div>
              </div>
            </div>

            {/* Right: Authentic iPhone Duo Frame OR True-Ratio iPhone Remote Frame */}
            <div className="remote-phone-column">
              {deviceMode === "duo" ? (
                <div className="iphone-duo-device" aria-label="iPhone Duo Client Preview">
                  {/* Top-Right Hardware Camera + Status Column (Authentic iPhone Duo Silhouette!) */}
                  <div className="duo-right-hardware" aria-hidden="true">
                    <div className="duo-cam-dot" />
                    <div className="duo-clock tabular">12:17</div>
                    <div className="duo-wifi-ring">
                      <Wifi size={15} strokeWidth={2.2} />
                    </div>
                  </div>

                  {/* Authentic Right-Edge Floating Vertical Rail (Directly below 12:17 & Wi-Fi!) */}
                  <nav className="duo-floating-rail" aria-label="iPhone Duo Navigation">
                    {duoNavItems.map(({ id, Icon, label, badge }) => {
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

                  {/* Spacious Main Content Column (Zero Squeeze!) */}
                  <div className="duo-main-pane">
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <ThreePaceWordmark height={15} />
                        <span className="status-dot" />
                      </div>
                      <span style={{ fontSize: 11, fontWeight: 620, color: "var(--ink-3)" }}>
                        {zh ? "已连 Mac" : "Mac Live"}
                      </span>
                    </div>

                    {/* Hero Assistant Card */}
                    <div className="duo-assistant-card">
                      <RealBotAvatar bot={DEMO_BOTS.architect} size={46} state="happy" />
                      <div style={{ marginTop: 8, display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
                        <span style={{ fontSize: 15, fontWeight: 740 }}>Architect</span>
                        <span className="duo-role-pill">{zh ? "主助理" : "Lead"}</span>
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--ink-3)", marginTop: 3 }}>
                        {zh ? "已同步 3 个项目群 · 1 项待审批" : "3 rooms synced · 1 pending approval"}
                      </div>
                    </div>

                    {/* Approval Pill */}
                    <div className="duo-approval-pill">
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11.5, fontWeight: 640 }}>
                        <span style={{ width: 6, height: 6, borderRadius: 999, background: "#0B0C0F" }} />
                        {zh ? "待处理审批 · 1" : "Pending · 1"}
                      </span>
                      <span className="duo-pill-cta">{zh ? "处理 →" : "Review →"}</span>
                    </div>

                    {/* Filter Chips */}
                    <div style={{ display: "flex", gap: 6, marginTop: 10, marginBottom: 10 }}>
                      {[zh ? "全部" : "All", zh ? "群聊" : "Rooms", zh ? "好友" : "Peers", "AI"].map((chip, i) => (
                        <span key={chip} className={`duo-chip ${i === 0 ? "is-active" : ""}`}>
                          {chip}
                        </span>
                      ))}
                    </div>

                    {/* Real Group Avatar Rows */}
                    <div className="duo-thread-list">
                      {[
                        {
                          title: "Nova App",
                          tag: "P2P",
                          preview: zh ? "已采用盲评方案：候选 A 胜出…" : "Adopted Blind Arena winner A…",
                          members: [DEMO_BOTS.architect, DEMO_BOTS.reviewer, DEMO_BOTS.researcher, DEMO_BOTS.planner],
                          time: "12:16",
                        },
                        {
                          title: "Design Kit",
                          tag: "UI",
                          preview: zh ? "右侧导航栏已回归安全区对齐…" : "Right rail aligned cleanly…",
                          members: [DEMO_BOTS.planner, DEMO_BOTS.architect, DEMO_BOTS.researcher],
                          time: "11:42",
                        },
                        {
                          title: "API Gateway",
                          tag: "Sec",
                          preview: zh ? "42 项边界测试全部通过" : "All 42 boundary tests green",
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
                /* True-Ratio 9:19.5 iPhone Remote Control */
                <div className="iphone-true" style={{ minHeight: 540, width: 296 }}>
                  <div className="iphone-true-notch" />
                  <div style={{ padding: "8px 16px 14px", display: "flex", flexDirection: "column", gap: 12, flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                      <ThreePaceWordmark height={14} />
                      <span className="live-pill-chip" style={{ fontSize: 10.5 }}>
                        <span className="live-dot-sm" />
                        {zh ? "远程操控中" : "Remote Live"}
                      </span>
                    </div>

                    {/* Mini Live Mac Preview on Phone */}
                    <div className="phone-mirror-box">
                      <div className="phone-mirror-bar" />
                      <div className="phone-mirror-lines">
                        <span style={{ width: "74%" }} />
                        <span style={{ width: "52%" }} />
                        <span style={{ width: "86%" }} />
                      </div>
                      <div
                        className="phone-mirror-dot"
                        style={{ left: `${cursor.x}%`, top: `${cursor.y}%` }}
                      />
                    </div>

                    {/* Interactive Precision Trackpad */}
                    <div
                      ref={padRef}
                      className="live-trackpad"
                      style={{ flex: 1, minHeight: 220 }}
                      onPointerMove={handleTrackpadPointer}
                      onPointerDown={handleTrackpadPointer}
                    >
                      <div
                        className="gesture-halo"
                        style={{ left: `${cursor.x}%`, top: `${cursor.y}%` }}
                      />
                      <span style={{ fontSize: 12, fontWeight: 660, color: "var(--ink-2)" }}>
                        {zh ? "精准触控板" : "Precision Trackpad"}
                      </span>
                      <span style={{ fontSize: 11, color: "var(--ink-3)" }}>
                        {zh ? "拖动即可同步控制左侧 Mac 光标" : "Drag to steer the Mac cursor live"}
                      </span>
                    </div>

                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                      <button
                        type="button"
                        onClick={() => setCursor({ x: 74, y: 74 })}
                        className="phone-key-btn"
                      >
                        ⌘ {zh ? "点击确认" : "Click"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setCursor({ x: 26, y: 34 })}
                        className="phone-key-btn"
                      >
                        {zh ? "回到列表" : "Home"}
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
