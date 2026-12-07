import { useEffect, useState } from "react";
import type { Lang } from "../i18n/useLang.ts";
import { useFlagshipModels } from "../config/models.ts";
import { ClaudeLogo, GeminiLogo, OpenAiLogo } from "./BrandIcons.tsx";
import { DEMO_BOTS, RealBotAvatar, RealGroupAvatar, RealPersonAvatar } from "./RealAvatars.tsx";
import { useReveal } from "../hooks/useReveal.ts";
import { useScrollProgress } from "../hooks/useScrollProgress.ts";

/**
 * Seamless Open P2P Constellation floating directly on the unified canvas (NO hard band seam).
 * Features staggered spring entrances + gentle scroll-linked depth lift.
 */
export function OpenP2PConstellation({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const models = useFlagshipModels();
  const reveal = useReveal(0.16);
  const { ref: parallaxRef, progress } = useScrollProgress();
  const [idx, setIdx] = useState(0);

  const liveSignals = [
    {
      side: "left" as const,
      zh: `Alex 的 ${models.claude} 正在把接口协议通过 Iroh P2P 同步至加密群聊`,
      en: `Alex's ${models.claude} is syncing the API schema over Iroh E2EE P2P`,
    },
    {
      side: "right" as const,
      zh: `Mia 的 ${models.openai} 正在接力审计边界条件 · 0600 本机密钥永不离机`,
      en: `Mia's ${models.openai} is auditing edge cases — 0600 keys never leave her Mac`,
    },
    {
      side: "both" as const,
      zh: "双方上下文与代码变更已通过局域网 / Tailnet 实时对齐",
      en: "Shared context & code diffs synced directly across LAN / Tailnet",
    },
  ];

  useEffect(() => {
    const id = window.setInterval(() => setIdx((i) => (i + 1) % liveSignals.length), 2800);
    return () => window.clearInterval(id);
  }, [liveSignals.length]);

  const current = liveSignals[idx]!;
  const driftY = (0.5 - progress) * 18;

  return (
    <section id="collab" className="seamless-band">
      <div className="soft-radial-aura" aria-hidden="true" />
      <div ref={reveal.ref} className={`container choreo-group ${reveal.visible ? "is-in" : ""}`}>
        <div className="editorial-top-row">
          <div>
            <div className="editorial-kicker st-1">{zh ? "01 · 人机混编 P2P 协作" : "01 · HUMANS × AGENTS P2P"}</div>
            <h2 className="chapter-title st-2">
              {zh ? (
                <>
                  各自的算力，
                  <br />
                  同一张协作桌面。
                </>
              ) : (
                <>
                  Your own models.
                  <br />
                  One shared workspace.
                </>
              )}
            </h2>
          </div>
          <p className="chapter-lead st-3">
            {zh
              ? "你带 Claude，队友带 ChatGPT 与 Gemini，通过端到端加密隧道直接组队。不需要共享 API Key，也不经过任何中心云端。"
              : "Bring your Claude, let teammates bring ChatGPT and Gemini—connected via end-to-end encrypted P2P with zero shared API keys and zero central relay."}
          </p>
        </div>

        {/* Open Frameless Constellation Stage */}
        <div ref={parallaxRef} className="st-stage">
          <div
            className="constellation-open"
            style={{
              transform: `translate3d(0, ${driftY.toFixed(1)}px, 0)`,
              transition: "transform 110ms linear",
              willChange: "transform",
            }}
          >
          <svg className="constellation-svg" viewBox="0 0 1000 300" fill="none" aria-hidden="true">
            <circle cx="500" cy="150" r="88" stroke="rgba(11,12,15,0.06)" strokeDasharray="3 5" />
            <circle cx="500" cy="150" r="136" stroke="rgba(11,12,15,0.035)" />

            <path d="M170 86 C 300 86, 360 144, 456 150" stroke="rgba(11,12,15,0.08)" strokeWidth="1.2" />
            <path d="M170 214 C 300 214, 360 156, 456 150" stroke="rgba(11,12,15,0.08)" strokeWidth="1.2" />
            <path d="M830 86 C 700 86, 640 144, 544 150" stroke="rgba(11,12,15,0.08)" strokeWidth="1.2" />
            <path d="M830 214 C 700 214, 640 156, 544 150" stroke="rgba(11,12,15,0.08)" strokeWidth="1.2" />

            <path
              d="M170 86 C 300 86, 360 144, 456 150"
              stroke={current.side === "right" ? "rgba(11,12,15,0.2)" : "#D97757"}
              strokeWidth="2.4"
              strokeLinecap="round"
              className="constellation-beam"
            />
            <path
              d="M170 214 C 300 214, 360 156, 456 150"
              stroke="#3B82F6"
              strokeWidth="2"
              strokeLinecap="round"
              className="constellation-beam delay-1"
            />
            <path
              d="M830 86 C 700 86, 640 144, 544 150"
              stroke={current.side === "left" ? "rgba(11,12,15,0.2)" : "#16A34A"}
              strokeWidth="2.4"
              strokeLinecap="round"
              className="constellation-beam delay-2"
            />
            <path
              d="M830 214 C 700 214, 640 156, 544 150"
              stroke="#0B0C0F"
              strokeWidth="2"
              strokeLinecap="round"
              className="constellation-beam delay-3"
            />
          </svg>

          <svg className="constellation-svg-mobile" viewBox="0 0 320 420" fill="none" aria-hidden="true">
            <line x1="160" y1="68" x2="160" y2="352" stroke="rgba(11,12,15,0.09)" strokeWidth="1.2" strokeDasharray="3 5" />
            <path
              d="M160 68 L160 210"
              stroke={current.side === "right" ? "rgba(11,12,15,0.2)" : "#6170F0"}
              strokeWidth="2.2"
              strokeLinecap="round"
              className="constellation-beam"
            />
            <path
              d="M160 352 L160 210"
              stroke={current.side === "left" ? "rgba(11,12,15,0.2)" : "#16A34A"}
              strokeWidth="2.2"
              strokeLinecap="round"
              className="constellation-beam delay-2"
            />
          </svg>

          {/* Left Free-Floating Orbitals */}
          <div className="constellation-col left">
            <div className="orbital-actor float-a">
              <RealPersonAvatar initials="AX" bg="#DCFCE7" color="#166534" size={40} online />
              <RealBotAvatar bot={DEMO_BOTS.architect} size={42} state={current.side !== "right" ? "working" : "happy"} busy={current.side === "left"} />
              <div>
                <div className="orbital-name">Alex · Architect</div>
                <div className="orbital-sub">
                  <ClaudeLogo size={11} /> {models.claude}
                </div>
              </div>
            </div>

            <div className="orbital-actor float-b">
              <RealBotAvatar bot={DEMO_BOTS.researcher} size={38} state="idle" />
              <div>
                <div className="orbital-name">Researcher</div>
                <div className="orbital-sub">
                  <GeminiLogo size={11} /> {models.gemini}
                </div>
              </div>
            </div>
          </div>

          {/* Center Core */}
          <div className="constellation-core">
            <div className="core-ring-outer">
              <div className="core-ring-inner">
                <RealGroupAvatar
                  members={[DEMO_BOTS.architect, DEMO_BOTS.reviewer, DEMO_BOTS.researcher, DEMO_BOTS.planner]}
                  size={66}
                />
              </div>
            </div>
            <div className="core-caption">
              <strong>Nova App</strong>
              <span>Iroh E2EE P2P · LAN / Tailnet</span>
            </div>
          </div>

          {/* Right Free-Floating Orbitals */}
          <div className="constellation-col right">
            <div className="orbital-actor float-c">
              <RealBotAvatar bot={DEMO_BOTS.reviewer} size={42} state={current.side !== "left" ? "working" : "happy"} busy={current.side === "right"} />
              <RealPersonAvatar initials="MI" bg="#E0E7FF" color="#3730A3" size={40} online />
              <div>
                <div className="orbital-name">Mia · Reviewer</div>
                <div className="orbital-sub">
                  <OpenAiLogo size={11} /> {models.openai}
                </div>
              </div>
            </div>

            <div className="orbital-actor float-a">
              <RealBotAvatar bot={DEMO_BOTS.planner} size={38} state="idle" />
              <div>
                <div className="orbital-name">Planner</div>
                <div className="orbital-sub">
                  <ClaudeLogo size={11} /> {models.claudeFast}
                </div>
              </div>
            </div>
          </div>
          </div>
        </div>

        {/* Live Ambient Whisper */}
        <div className="constellation-whisper st-4">
          <span className="live-dot-sm" />
          <span>{zh ? current.zh : current.en}</span>
        </div>

        {/* Staggered Hairline Editorial Columns */}
        <div className="hairline-cols-3">
          <div className="st-4">
            <h3>{zh ? "跨模型原生接力" : "Native Cross-Model Handoff"}</h3>
            <p>{zh ? "同一条对话里 @ 任意成员，让不同厂商的模型互相审阅、补全与验证。" : "Mention any bot in the same thread so models from different vendors review and build on each other."}</p>
          </div>
          <div className="st-5">
            <h3>{zh ? "零云端中转服务器" : "Zero Central Cloud Relay"}</h3>
            <p>{zh ? "队友设备间直接建立加密 P2P 通道，消息、文件与上下文不落第三方云盘。" : "Direct encrypted peer-to-peer tunnels sync messages, diffs, and files with no SaaS server in between."}</p>
          </div>
          <div className="st-6">
            <h3>{zh ? "凭证严格隔离在个人本机" : "Keys Stay Strictly Personal"}</h3>
            <p>{zh ? "每个队友消耗自己的订阅额度，API Key 仅留在各自 macOS 钥匙串中。" : "Every teammate runs on their own subscription—API credentials never leave their own Keychain."}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
