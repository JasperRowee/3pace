import { useEffect, useState } from "react";
import { Lock, Radio, Sparkles, Users } from "lucide-react";
import type { Lang } from "../i18n/useLang.ts";
import { ClaudeLogo, GeminiLogo, OpenAiLogo } from "./BrandIcons.tsx";
import { DEMO_BOTS, RealBotAvatar, RealGroupAvatar, RealPersonAvatar } from "./RealAvatars.tsx";
import { useReveal } from "../hooks/useReveal.ts";

const HANDOFF_STEPS = [
  {
    sender: "alex" as const,
    zhText: "我让 @Architect 先把接口协议定下来，Mia 你的 @Reviewer 帮看下鉴权边界。",
    enText: "@Architect draft the protocol schema, and Mia's @Reviewer can check auth edges.",
    routeSide: "left" as const,
  },
  {
    sender: "architect" as const,
    zhText: "已生成 OpenAPI 3.1 定义并写入共享上下文，自动同步给 Mia 的本地工作区。",
    enText: "Generated OpenAPI 3.1 schema and synced context directly to Mia's local workspace.",
    routeSide: "left" as const,
  },
  {
    sender: "reviewer" as const,
    zhText: "已用 Mia 的 ChatGPT o3 跑完 12 项边界校验，发现 1 处 Token 重放风险并给出补丁。",
    enText: "Ran 12 auth edge checks via Mia's ChatGPT o3 — caught 1 replay vector with patch.",
    routeSide: "right" as const,
  },
];

/**
 * Act 2 — Humans + Their Own Multi-Model Agents in One Encrypted P2P Room.
 * Ambient SVG topology streams light packets between teammates' Macs in real time.
 */
export function ActCollaboration({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const reveal = useReveal();
  const [step, setStep] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => {
      setStep((s) => (s + 1) % HANDOFF_STEPS.length);
    }, 2800);
    return () => window.clearInterval(id);
  }, []);

  const active = HANDOFF_STEPS[step]!;

  return (
    <section id="collab" className="chapter">
      <div ref={reveal.ref} className={`container reveal-block ${reveal.visible ? "is-visible" : ""}`}>
        <div className="chapter-head-split">
          <div>
            <div className="chapter-tag">
              <Users size={13} />
              <span>{zh ? "01 · 真人团队 × 多模型协作" : "01 · HUMANS × MULTI-MODEL TEAMS"}</span>
            </div>
            <h2 className="chapter-title">
              {zh ? (
                <>
                  每个人带着自己的 Agent，
                  <br />
                  在同一个群里并肩交付。
                </>
              ) : (
                <>
                  Every teammate brings their own agents
                  <br />
                  into one shared room.
                </>
              )}
            </h2>
          </div>

          <p className="chapter-lead">
            {zh
              ? "AI 不该只是单人对话窗口。在 3pace，你用自己的 Claude，队友用自己的 ChatGPT 和 Gemini，直接通过端到端 P2P 隧道组成项目群聊——上下文实时共享，API Key 绝不离开各自电脑。"
              : "AI shouldn't stay trapped in solo chat tabs. In 3pace, teammates bring their own Claude, ChatGPT, and Gemini into one encrypted P2P room—sharing live context while keys never leave your Mac."}
          </p>
        </div>

        {/* Full-Width Ambient P2P Topology Stage */}
        <div className="theater-frame" style={{ marginTop: 36 }}>
          <div className="p2p-topology-grid">
            {/* Left Mac Node: Alex */}
            <div className={`p2p-node-card ${active.routeSide === "left" ? "is-active" : ""}`}>
              <div className="p2p-node-head">
                <RealPersonAvatar initials="AX" bg="#DCFCE7" color="#166534" size={34} online />
                <div>
                  <div style={{ fontSize: 14, fontWeight: 720 }}>Alex</div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-3)" }}>
                    {zh ? "MacBook Pro · 本地算力" : "MacBook Pro · Local"}
                  </div>
                </div>
              </div>

              <div className="p2p-agent-list">
                <div className={`p2p-agent-row ${step === 1 ? "is-speaking" : ""}`}>
                  <RealBotAvatar bot={DEMO_BOTS.architect} size={30} state={step === 1 ? "working" : "happy"} busy={step === 1} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700 }}>Architect</div>
                    <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "var(--ink-3)" }}>
                      <ClaudeLogo size={11} />
                      <span>Claude Opus 4</span>
                    </div>
                  </div>
                </div>
                <div className="p2p-agent-row">
                  <RealBotAvatar bot={DEMO_BOTS.researcher} size={30} state="idle" />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700 }}>Researcher</div>
                    <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "var(--ink-3)" }}>
                      <GeminiLogo size={11} />
                      <span>Gemini 2.5 Pro</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="p2p-key-foot">
                <Lock size={12} />
                <span>{zh ? "密钥仅存 Alex 本机钥匙串" : "Keys stay in Alex's Keychain"}</span>
              </div>
            </div>

            {/* Center: Encrypted P2P Shared Project Room + Live Beam */}
            <div className="p2p-center-stage">
              <svg className="p2p-beams-svg" viewBox="0 0 360 44" fill="none" aria-hidden="true">
                <path d="M8 22 H144" stroke="rgba(11,12,15,0.1)" strokeWidth="1.5" strokeDasharray="4 4" />
                <path d="M216 22 H352" stroke="rgba(11,12,15,0.1)" strokeWidth="1.5" strokeDasharray="4 4" />
                <path
                  d="M8 22 H144"
                  stroke={active.routeSide === "left" ? "#16A34A" : "rgba(11,12,15,0.22)"}
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  className="beam-flow-ltr"
                />
                <path
                  d="M352 22 H216"
                  stroke={active.routeSide === "right" ? "#2563EB" : "rgba(11,12,15,0.22)"}
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  className="beam-flow-rtl"
                />
                <circle cx="180" cy="22" r="14" fill="#ffffff" stroke="rgba(11,12,15,0.12)" />
              </svg>

              <div className="p2p-tunnel-badge">
                <Radio size={12} style={{ color: "#16A34A" }} />
                <span>{zh ? "端到端 P2P 加密直连 · 零云端中转" : "E2EE P2P Tunnel · Zero Cloud Relay"}</span>
              </div>

              <div className="p2p-room-card">
                <div className="p2p-room-bar">
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <RealGroupAvatar
                      members={[DEMO_BOTS.architect, DEMO_BOTS.reviewer, DEMO_BOTS.researcher, DEMO_BOTS.planner]}
                      size={36}
                    />
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 720 }}>Nova App</div>
                      <div style={{ fontSize: 11, color: "var(--ink-3)" }}>
                        {zh ? "2 位真人 + 4 位跨厂商 Agent 实时在线" : "2 Humans + 4 Multi-Vendor Agents"}
                      </div>
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 4 }}>
                    {HANDOFF_STEPS.map((_, idx) => (
                      <button
                        key={idx}
                        type="button"
                        aria-label={`Step ${idx + 1}`}
                        onClick={() => setStep(idx)}
                        className={`stage-dot-btn ${step === idx ? "is-active" : ""}`}
                      />
                    ))}
                  </div>
                </div>

                <div className="p2p-live-feed">
                  {HANDOFF_STEPS.map((item, idx) => {
                    const isCurrent = idx === step;
                    const isPast = idx < step;
                    return (
                      <div
                        key={item.sender}
                        className={`p2p-feed-bubble ${isCurrent ? "is-current" : isPast ? "is-past" : "is-upcoming"}`}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                          {item.sender === "alex" && <RealPersonAvatar initials="AX" bg="#DCFCE7" color="#166534" size={20} online />}
                          {item.sender === "architect" && (
                            <RealBotAvatar bot={DEMO_BOTS.architect} size={22} state={isCurrent ? "working" : "happy"} />
                          )}
                          {item.sender === "reviewer" && (
                            <RealBotAvatar bot={DEMO_BOTS.reviewer} size={22} state={isCurrent ? "proud" : "idle"} />
                          )}
                          <span style={{ fontSize: 12, fontWeight: 700 }}>
                            {item.sender === "alex" ? "Alex" : item.sender === "architect" ? "Architect" : "Reviewer"}
                          </span>
                          <span style={{ fontSize: 10.5, color: "var(--ink-3)" }}>
                            {item.sender === "alex"
                              ? zh
                                ? "发起协作"
                                : "Teammate"
                              : item.sender === "architect"
                                ? "Claude Opus 4"
                                : "ChatGPT o3"}
                          </span>
                        </div>
                        <div style={{ fontSize: 13, color: "var(--ink-2)", lineHeight: 1.55 }}>
                          {zh ? item.zhText : item.enText}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Right Mac Node: Mia */}
            <div className={`p2p-node-card ${active.routeSide === "right" ? "is-active" : ""}`}>
              <div className="p2p-node-head">
                <RealPersonAvatar initials="MI" bg="#E0E7FF" color="#3730A3" size={34} online />
                <div>
                  <div style={{ fontSize: 14, fontWeight: 720 }}>Mia</div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-3)" }}>
                    {zh ? "Mac Studio · 远程直连" : "Mac Studio · Direct"}
                  </div>
                </div>
              </div>

              <div className="p2p-agent-list">
                <div className={`p2p-agent-row ${step === 2 ? "is-speaking" : ""}`}>
                  <RealBotAvatar bot={DEMO_BOTS.reviewer} size={30} state={step === 2 ? "working" : "happy"} busy={step === 2} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700 }}>Reviewer</div>
                    <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "var(--ink-3)" }}>
                      <OpenAiLogo size={11} />
                      <span>ChatGPT o3</span>
                    </div>
                  </div>
                </div>
                <div className="p2p-agent-row">
                  <RealBotAvatar bot={DEMO_BOTS.planner} size={30} state="idle" />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700 }}>Planner</div>
                    <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "var(--ink-3)" }}>
                      <ClaudeLogo size={11} />
                      <span>Claude Sonnet 4</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="p2p-key-foot">
                <Lock size={12} />
                <span>{zh ? "密钥仅存 Mia 本机钥匙串" : "Keys stay in Mia's Keychain"}</span>
              </div>
            </div>
          </div>

          {/* 3 Clear Takeaway Pillars */}
          <div className="pillar-strip">
            <div className="pillar-item">
              <Sparkles size={15} />
              <div>
                <strong>{zh ? "跨模型互相接力" : "Cross-Model Handoff"}</strong>
                <span>{zh ? "@ 提及即可让 Claude 写代码、ChatGPT 审安全、Gemini 查文档" : "Mention any bot to chain Claude, ChatGPT, and Gemini"}</span>
              </div>
            </div>
            <div className="pillar-item">
              <Radio size={15} />
              <div>
                <strong>{zh ? "局域网与 Tailnet 加密直连" : "LAN & Tailnet P2P"}</strong>
                <span>{zh ? "跨城市队友像在同局域网一样同步消息、文件与审批" : "Sync messages, files, and approvals with zero middle server"}</span>
              </div>
            </div>
            <div className="pillar-item">
              <Lock size={15} />
              <div>
                <strong>{zh ? "算力归各自，成果归团队" : "Own Keys, Shared Output"}</strong>
                <span>{zh ? "每人调用自己的模型订阅，绝不暴露 API 凭证" : "Each member runs on their own account; credentials stay local"}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
