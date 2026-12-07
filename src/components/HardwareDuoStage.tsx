import { useEffect, useRef, useState } from "react";
import { Bell, Check, MousePointer2, ShieldCheck, Smartphone, Volume2 } from "lucide-react";
import type { Lang } from "../i18n/useLang.ts";
import { DEMO_BOTS, RealBotAvatar } from "./RealAvatars.tsx";
import { useReveal } from "../hooks/useReveal.ts";
import { useScrollProgress } from "../hooks/useScrollProgress.ts";

const REMOTE_WAYPOINTS = [
  { x: 28, y: 32 },
  { x: 68, y: 42 },
  { x: 74, y: 72 },
  { x: 40, y: 56 },
];

/**
 * Companion & Remote Control Spotlight.
 * Replaces cluttered "phone-inside-phone" miniature app lists with two crisp,
 * legible, tactile capability vignettes (Live Mobile Approval + Precision Mac Remote)
 * that render cleanly at native scale on both desktop and mobile.
 */
export function HardwareDuoStage({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const reveal = useReveal(0.14);
  const { ref: scrollRef, progress } = useScrollProgress();
  const [mode, setMode] = useState<"companion" | "remote">("companion");
  const [approved, setApproved] = useState(false);
  const [pokeTick, setPokeTick] = useState(0);
  const [cursor, setCursor] = useState({ x: 28, y: 32 });
  const [manual, setManual] = useState(false);
  const padRef = useRef<HTMLDivElement | null>(null);
  const manualTimer = useRef<number | null>(null);

  useEffect(() => {
    if (manual || mode !== "remote") return;
    let i = 0;
    const id = window.setInterval(() => {
      i = (i + 1) % REMOTE_WAYPOINTS.length;
      setCursor(REMOTE_WAYPOINTS[i]!);
    }, 1700);
    return () => window.clearInterval(id);
  }, [manual, mode]);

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

  const deviceY = (0.5 - progress) * 18;

  return (
    <section id="mobile" className="hardware-section is-seamless">
      <div ref={reveal.ref} className={`container choreo-group ${reveal.visible ? "is-in" : ""}`}>
        <div className="hardware-split">
          {/* Left Editorial Column */}
          <div className="hardware-copy">
            <div className="editorial-kicker st-1">
              {zh ? "04 · 跨端随身 × 零明文推送 × 远程操控" : "04 · iOS COMPANION × ZERO-PLAINTEXT × REMOTE"}
            </div>
            <h2 className="chapter-title st-2">
              {zh ? (
                <>
                  离开工位，
                  <br />
                  随时接管本机工作流。
                </>
              ) : (
                <>
                  Step away from your desk.
                  <br />
                  Stay in control anywhere.
                </>
              )}
            </h2>
            <p className="chapter-lead st-3" style={{ marginTop: 18 }}>
              {zh
                ? "原生 iOS 伴侣端深度适配标准 iPhone 与 iPhone Duo。出门在外只收最关键的审批与语音播报，也能用低延迟触控板直接操控远端的 Mac。"
                : "Native iOS companion tailored for iPhone and iPhone Duo. Receive zero-plaintext approval alerts, listen to neural voice briefs, or steer your Mac live over encrypted P2P."}
            </p>

            <div className="stage-tabs st-4" style={{ margin: "28px 0 0" }} role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "companion"}
                onClick={() => setMode("companion")}
                className={`stage-tab ${mode === "companion" ? "is-active" : ""}`}
              >
                <Smartphone size={15} />
                <span>{zh ? "随身审批与语音" : "Mobile Approvals"}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "remote"}
                onClick={() => setMode("remote")}
                className={`stage-tab ${mode === "remote" ? "is-active" : ""}`}
              >
                <MousePointer2 size={15} />
                <span>{zh ? "远程触控 Mac" : "Mac Remote"}</span>
              </button>
            </div>

            <div className="hardware-specs">
              <div className="st-5">
                <strong>{zh ? "零明文 APNs 推送 + 14 种神经语音" : "Zero-Plaintext APNs + 14 Neural Voices"}</strong>
                <span>
                  {zh
                    ? "推送网关只发事件唤醒信号，正文绝不经云端；支持 14 种拟真音色语音播报与静默更新。"
                    : "Push relay sends wake signals only—zero plaintext touches cloud servers; includes 14 neural TTS voices."}
                </span>
              </div>
              <div className="st-6">
                <strong>{zh ? "Iroh P2P 加密直连远程操控" : "Encrypted P2P Mac Remote"}</strong>
                <span>
                  {zh
                    ? "经由局域网或 Tailnet 直连家里/工位的 Mac，手机即精准触控板与审批钥匙。"
                    : "Connect directly to your Mac over LAN or Tailnet—turning your iPhone into a precision trackpad and sign-off key."}
                </span>
              </div>
            </div>
          </div>

          {/* Right: Clean Frameless Capability Vignette (No Phone-Inside-Phone Clutter) */}
          <div ref={scrollRef} className="hardware-stage-right st-stage">
            <div className="hardware-halo" aria-hidden="true" />
            <div
              className="companion-vignette-wrap"
              style={{
                transform: `translate3d(0, ${deviceY.toFixed(1)}px, 0)`,
                transition: "transform 110ms linear",
              }}
            >
              {mode === "companion" ? (
                <div className="companion-card" aria-label={zh ? "随身审批与语音卡片" : "Mobile approval vignette"}>
                  <div className="cc-status-bar">
                    <span className="cc-live-pill">
                      <span className="live-dot-sm" />
                      <span>{zh ? "P2P 已加密直连 Mac" : "Encrypted P2P · Mac Live"}</span>
                    </span>
                    <span className="cc-meta-tag tabular">APNs · 0B Plaintext</span>
                  </div>

                  {/* Hero Bot Presence */}
                  <div className="cc-bot-header">
                    <RealBotAvatar
                      bot={DEMO_BOTS.architect}
                      size={56}
                      state={approved ? "celebrate" : "approval"}
                      pokeKey={pokeTick}
                      pokeKind="spin"
                    />
                    <div className="cc-bot-copy">
                      <div className="cc-bot-name-row">
                        <strong>Architect</strong>
                        <span className="cc-role-badge">{zh ? "主助理" : "Lead"}</span>
                      </div>
                      <p className="cc-bot-sub">
                        {approved
                          ? zh ? "发版脚本已执行完成，构建产物校验通过。" : "Release script finished; SHA-256 verified."
                          : zh ? "请求在 Mac 上执行生产构建并签名 .dmg" : "Requesting sign-off to build & sign release .dmg"}
                      </p>
                    </div>
                  </div>

                  {/* Focused Tactile Approval Sheet */}
                  <div className={`cc-approval-box ${approved ? "is-done" : ""}`}>
                    <div className="cc-approval-meta">
                      <span className="cc-approval-label">
                        <ShieldCheck size={14} />
                        <span>{approved ? (zh ? "已在 iPhone 放行" : "Approved on iPhone") : (zh ? "高危动作待确认" : "Action Needs Sign-off")}</span>
                      </span>
                      <span className="tabular" style={{ fontSize: 12, color: "var(--ink-3)" }}>
                        <Bell size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                        {zh ? "刚刚" : "Now"}
                      </span>
                    </div>
                    <code className="cc-cmd">pnpm build:dmg --notarize --arch arm64</code>
                    <button
                      type="button"
                      className={`cc-action-btn ${approved ? "is-done" : ""}`}
                      onClick={() => {
                        setApproved((v) => !v);
                        setPokeTick((n) => n + 1);
                      }}
                    >
                      <Check size={15} />
                      <span>
                        {approved
                          ? zh ? "已远程批准（轻点重演）" : "Approved Remotely (Tap to replay)"
                          : zh ? "在手机端一键批准" : "Approve from iPhone"}
                      </span>
                    </button>
                  </div>

                  {/* Neural Voice Brief Pill */}
                  <div className="cc-voice-bar">
                    <span className="cc-voice-icon">
                      <Volume2 size={15} />
                    </span>
                    <div className="cc-voice-copy">
                      <strong>{zh ? "神经语音播报 · Nova 音色" : "Neural Voice Brief · Nova"}</strong>
                      <span>{zh ? "“3 个项目群已同步，42 项单测全部通过。”" : "“3 rooms synced. All 42 tests passed.”"}</span>
                    </div>
                    <span className="cc-voice-dur tabular">0:08</span>
                  </div>
                </div>
              ) : (
                <div className="companion-card" aria-label={zh ? "远程触控 Mac 演示" : "Mac Remote trackpad demo"}>
                  <div className="cc-status-bar">
                    <span className="cc-live-pill">
                      <span className="live-dot-sm" />
                      <span>{zh ? "Mac 桌面直连 · 60fps" : "Mac Stream · 60fps"}</span>
                    </span>
                    <span className="cc-meta-tag tabular">12ms LAN</span>
                  </div>

                  <div className="cc-mirror-surface">
                    <div className="cc-mirror-grid" aria-hidden="true">
                      <span style={{ width: "68%" }} />
                      <span style={{ width: "44%" }} />
                      <span style={{ width: "82%" }} />
                    </div>
                    <div className="phone-mirror-dot" style={{ left: `${cursor.x}%`, top: `${cursor.y}%` }} />
                    <span className="cc-mirror-coord tabular">
                      X {Math.round(cursor.x * 14.4)} · Y {Math.round(cursor.y * 9)}
                    </span>
                  </div>

                  <div
                    ref={padRef}
                    className="live-trackpad cc-trackpad"
                    onPointerMove={handlePadPointer}
                    onPointerDown={handlePadPointer}
                  >
                    <div className="gesture-halo" style={{ left: `${cursor.x}%`, top: `${cursor.y}%` }} />
                    <span style={{ fontSize: 14, fontWeight: 680, color: "var(--ink)" }}>
                      {zh ? "精准远程触控板" : "Precision Remote Trackpad"}
                    </span>
                    <span style={{ fontSize: 13, color: "var(--ink-3)" }}>
                      {zh ? "移动鼠标或手指即可实时拖动 Mac 光标" : "Move pointer or drag to steer Mac cursor live"}
                    </span>
                  </div>

                  <div className="cc-remote-actions">
                    <button type="button" onClick={() => setCursor({ x: 74, y: 72 })} className="cc-remote-btn">
                      ⌘ {zh ? "定位审批按钮" : "Jump to Approve"}
                    </button>
                    <button type="button" onClick={() => setCursor({ x: 28, y: 32 })} className="cc-remote-btn">
                      {zh ? "回到桌面中心" : "Center Cursor"}
                    </button>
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
