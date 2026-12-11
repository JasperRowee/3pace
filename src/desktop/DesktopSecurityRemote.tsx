import { useState, type PointerEvent } from "react";
import { Check, Lock, Radio, ShieldCheck, Smartphone, Volume2 } from "lucide-react";
import { LIVING_CAST, RealBotAvatar } from "../components/RealAvatars.tsx";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";

const TENETS = [
  {
    num: "01",
    titleZh: "本地单一事实源",
    titleEn: "Local Single Source of Truth",
    descZh:
      "所有文档、代码切片、版本快照与模型胜率全部落盘你的 Mac；断网照样满速工作，绝不绑架在第三方云端。",
    descEn:
      "Every doc, code slice, snapshot, and model win-rate lives on your Mac—full speed offline, zero cloud hostage.",
  },
  {
    num: "02",
    titleZh: "精确 Iroh E2EE 边界",
    titleEn: "Exact Iroh E2EE Boundary",
    descZh:
      "设备间通过 Iroh QUIC 打洞建立端到端加密直连，仅同步当前项目的授权成员，中继节点接触不到 1 字节明文。",
    descEn:
      "Devices link directly over encrypted Iroh QUIC tunnels—scoped strictly to project peers with zero relay plaintext.",
  },
  {
    num: "03",
    titleZh: "三层零死锁护栏",
    titleEn: "3-Tier Zero-Deadlock Guardrails",
    descZh:
      "只读检索放行、项目写入经原位 Diff 确认、本机 OS/Shell 严格锁定仅机主可拍板，安全与速度两不妥协。",
    descEn:
      "Reads flow freely, workspace writes require inline diff review, and local shell stays locked strictly to the host owner.",
  },
] as const;

export function DesktopSecurityRemote({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const reveal = useReveal(0.14);

  const [cursor, setCursor] = useState({ x: 842, y: 416, pctX: 58.5, pctY: 46.2 });
  const [tracking, setTracking] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);
  const [mobileApproved, setMobileApproved] = useState(false);
  const [pocketPoke, setPocketPoke] = useState(0);

  const updatePointer = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ry = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    setCursor({
      x: Math.round(rx * 1440),
      y: Math.round(ry * 900),
      pctX: rx * 100,
      pctY: ry * 100,
    });
  };

  const handleMobileApprove = () => {
    setMobileApproved((prev) => !prev);
    setPocketPoke((n) => n + 1);
  };

  return (
    <section id="security-remote" className="dk-band dk-sec-band">
      <div
        ref={reveal.ref}
        className={`dk-shell dk-sec-grid dk-reveal ${reveal.visible ? "is-in" : ""}`}
      >
        {/* Left: Publication-Grade Sovereignty Manifesto + 3 Crisp Architectural Tenets */}
        <div className="dk-sec-manifesto">
          <span className="dk-act-index tabular">ACT 05 / LOCAL SOVEREIGNTY &amp; POCKET REMOTE</span>

          <h2 className="dk-sec-title">
            {zh ? (
              <>
                算力与数据留在 Mac，
                <br />
                拍板装进你口袋。
              </>
            ) : (
              <>
                Compute stays on Mac.
                <br />
                Command fits in pocket.
              </>
            )}
          </h2>

          <p className="dk-sec-lead">
            {zh
              ? "没有云端托管后台，也不需要 VPN 端口映射。离开工位时，掏出 iPhone 即可 60fps 滑光标、听语音简报并秒批高危构建。"
              : "No cloud backend, no port forwarding. Step away from your desk and keep 60fps cursor control, voice briefs, and instant approvals on iPhone."}
          </p>

          <ol className="dk-tenet-list">
            {TENETS.map((t) => (
              <li key={t.num} className="dk-tenet-item">
                <span className="dk-tenet-num tabular">{t.num}</span>
                <div>
                  <h3 className="dk-tenet-h3">{zh ? t.titleZh : t.titleEn}</h3>
                  <p className="dk-tenet-p">{zh ? t.descZh : t.descEn}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>

        {/* Right: Tactile 60fps Remote Mac Trackpad Sculpture + Overlapping Tilted Pocket iPhone Capsule */}
        <div className="dk-remote-sculpture">
          <div className="dk-trackpad-chassis">
            <div className="dk-trackpad-hud tabular">
              <div className="dk-hud-left">
                <span className="dk-live-dot" aria-hidden="true" />
                <span>{zh ? "直连 Alex's MacBook Pro" : "Direct · Alex's MacBook Pro"}</span>
              </div>
              <div className="dk-hud-metrics">
                <Radio size={12.5} />
                <span>12ms LAN · 60fps</span>
                <span className="dk-hud-sep" aria-hidden="true">|</span>
                <Lock size={12} />
                <span>Iroh E2EE</span>
              </div>
            </div>

            {/* Interactive Dot-Matrix Trackpad Surface */}
            <div
              className={`dk-trackpad-surface ${tracking ? "is-tracking" : ""}`}
              onPointerEnter={() => setTracking(true)}
              onPointerLeave={() => setTracking(false)}
              onPointerDown={(e) => {
                setTracking(true);
                updatePointer(e);
              }}
              onPointerMove={updatePointer}
              role="application"
              aria-label={zh ? "60fps 远程控 Mac 交互触控板" : "60fps Remote Mac Interactive Trackpad"}
            >
              {/* Crosshair Guide Lines */}
              <div
                className="dk-crosshair-x"
                style={{ top: `${cursor.pctY}%` }}
                aria-hidden="true"
              />
              <div
                className="dk-crosshair-y"
                style={{ left: `${cursor.pctX}%` }}
                aria-hidden="true"
              />
              <div
                className="dk-crosshair-reticle"
                style={{ left: `${cursor.pctX}%`, top: `${cursor.pctY}%` }}
                aria-hidden="true"
              >
                <span className="dk-reticle-core" />
              </div>

              {/* Pocket Living Avatar reacting live inside trackpad */}
              <div className="dk-trackpad-pocket">
                <RealBotAvatar
                  bot={LIVING_CAST.remote}
                  size={66}
                  state={mobileApproved ? "celebrate" : tracking ? "excited" : "idle"}
                  pokeKey={pocketPoke}
                  pokeKind="bounce"
                  followPointer
                />
                <div className="dk-pocket-caption">
                  <strong>Pocket</strong>
                  <span>
                    {tracking
                      ? zh
                        ? "实时跟随指尖光标"
                        : "Mirroring cursor live"
                      : zh
                        ? "在点阵触控区移动或拖拽体验"
                        : "Move or drag across trackpad"}
                  </span>
                </div>
              </div>

              {/* Live 1440x900 Coordinate Readout */}
              <div className="dk-coord-pill tabular">
                <span>1440×900</span>
                <span className="dk-coord-val">
                  X:{String(cursor.x).padStart(4, "0")} · Y:{String(cursor.y).padStart(3, "0")}
                </span>
              </div>
            </div>
          </div>

          {/* Bottom-Left Overlapping Tilted Pocket iPhone Approval Capsule (+1.4deg) */}
          <div className="dk-pocket-iphone">
            <div className="dk-iphone-notch" aria-hidden="true" />

            <div className="dk-iphone-top">
              <span className="dk-iphone-kicker">
                <Smartphone size={12} />
                <span>{zh ? "iPhone 口袋审批" : "iPhone Pocket Sign-Off"}</span>
              </span>
              <span className={`dk-iphone-badge ${mobileApproved ? "is-green" : ""}`}>
                {mobileApproved
                  ? zh
                    ? "已放行"
                    : "Approved"
                  : zh
                    ? "待确认"
                    : "Pending"}
              </span>
            </div>

            <div className="dk-iphone-cmd-box">
              <div className="dk-iphone-cmd-label">
                <ShieldCheck size={12.5} />
                <span>{zh ? "本机打包公证命令" : "Local Build & Notarize"}</span>
              </div>
              <code className="dk-iphone-cmd">pnpm build:dmg --notarize</code>
            </div>

            {voiceActive && (
              <div className="dk-voice-wave" aria-live="polite">
                <div className="dk-eq-bars" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                  <span />
                  <span />
                </div>
                <span>
                  {zh
                    ? "“42 项单测全绿，DMG 签名指纹一致，确认后预计 38 秒完成公证。”"
                    : "“All 42 tests passed, signing cert verified—notarization takes ~38s.”"}
                </span>
              </div>
            )}

            <div className="dk-iphone-actions">
              <button
                type="button"
                onClick={() => setVoiceActive((v) => !v)}
                className={`dk-iphone-voice-btn ${voiceActive ? "is-playing" : ""}`}
              >
                <Volume2 size={13.5} />
                <span>{voiceActive ? (zh ? "停止播报" : "Stop Voice") : zh ? "语音摘要" : "Voice Brief"}</span>
              </button>

              <button
                type="button"
                onClick={handleMobileApprove}
                className={`dk-iphone-approve-btn ${mobileApproved ? "is-done" : ""}`}
              >
                {mobileApproved ? (
                  <>
                    <Check size={13.5} />
                    <span>{zh ? "已秒批执行" : "Approved"}</span>
                  </>
                ) : (
                  <span>{zh ? "手机秒批" : "Approve Now"}</span>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
