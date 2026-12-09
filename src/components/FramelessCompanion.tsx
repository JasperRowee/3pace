import "../styles/frameless-bands.css";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { RealBotAvatar, V4_BOT_ROSTER } from "./RealAvatars.tsx";
import { useIsMobile } from "../hooks/useIsMobile.ts";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";

interface CursorPos {
  /** Normalized percentage 0..1 */
  nx: number;
  ny: number;
}

const CENTER_POS: CursorPos = { nx: 0.5, ny: 0.5 };
const SCREEN_W = 1440;
const SCREEN_H = 900;

function clamp(v: number, min: number, max: number) {
  return Math.min(max, Math.max(min, v));
}

export function FramelessCompanion({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const isMobile = useIsMobile(768);
  const reveal = useReveal(0.14);

  const [approved, setApproved] = useState(false);
  const [mochiPoke, setMochiPoke] = useState(0);
  const [penguinPoke, setPenguinPoke] = useState(0);
  const [speaking, setSpeaking] = useState(false);

  const padRef = useRef<HTMLDivElement | null>(null);
  const downPointRef = useRef<{ x: number; y: number } | null>(null);
  const [pos, setPos] = useState<CursorPos>(CENTER_POS);
  const [dragging, setDragging] = useState(false);
  const [recentering, setRecentering] = useState(false);
  const [ripple, setRipple] = useState<{ id: number; nx: number; ny: number } | null>(null);
  const [clickEcho, setClickEcho] = useState<string | null>(null);

  const recenterTimerRef = useRef<number | null>(null);
  const echoTimerRef = useRef<number | null>(null);
  const speakTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (recenterTimerRef.current) window.clearTimeout(recenterTimerRef.current);
      if (echoTimerRef.current) window.clearTimeout(echoTimerRef.current);
      if (speakTimerRef.current) window.clearTimeout(speakTimerRef.current);
    };
  }, []);

  const screenX = Math.round(pos.nx * SCREEN_W);
  const screenY = Math.round(pos.ny * SCREEN_H);

  const handleToggleApprove = () => {
    setApproved((prev) => {
      const next = !prev;
      if (next) {
        setMochiPoke((k) => k + 1);
        setPenguinPoke((k) => k + 1);
      }
      return next;
    });
  };

  const handleMochiButtonClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (e.target === e.currentTarget || e.detail === 0) {
      setMochiPoke((k) => k + 1);
    }
  };

  const handleToggleVoice = () => {
    setSpeaking((prev) => {
      const next = !prev;
      if (speakTimerRef.current) window.clearTimeout(speakTimerRef.current);
      if (next) {
        setMochiPoke((k) => k + 1);
        setPenguinPoke((k) => k + 1);
        speakTimerRef.current = window.setTimeout(() => {
          setSpeaking(false);
        }, 4200);
      }
      return next;
    });
  };

  const updateFromClientPoint = (clientX: number, clientY: number) => {
    const el = padRef.current;
    if (!el) return pos;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return pos;
    const nx = clamp((clientX - rect.left) / rect.width, 0.04, 0.96);
    const ny = clamp((clientY - rect.top) / rect.height, 0.08, 0.92);
    const next = { nx, ny };
    setPos(next);
    return next;
  };

  const triggerRemoteClick = (overridePos?: CursorPos) => {
    const target = overridePos ?? pos;
    const tx = Math.round(target.nx * SCREEN_W);
    const ty = Math.round(target.ny * SCREEN_H);
    const id = Date.now();
    setRipple({ id, nx: target.nx, ny: target.ny });
    setPenguinPoke((k) => k + 1);
    if (isMobile) {
      setMochiPoke((k) => k + 1);
    }
    setClickEcho(zh ? `⌘ 已点按 (${tx}, ${ty})` : `⌘ Clicked (${tx}, ${ty})`);
    if (echoTimerRef.current) window.clearTimeout(echoTimerRef.current);
    echoTimerRef.current = window.setTimeout(() => {
      setClickEcho(null);
    }, 1800);
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    setRecentering(false);
    setDragging(true);
    downPointRef.current = { x: e.clientX, y: e.clientY };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without pointer capture
    }
    updateFromClientPoint(e.clientX, e.clientY);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    updateFromClientPoint(e.clientX, e.clientY);
  };

  const handlePointerEnd = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    const start = downPointRef.current;
    downPointRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }
    if (start) {
      const dist = Math.hypot(e.clientX - start.x, e.clientY - start.y);
      if (dist < 6) {
        const nextPos = updateFromClientPoint(e.clientX, e.clientY);
        triggerRemoteClick(nextPos);
      } else {
        setPenguinPoke((k) => k + 1);
      }
    }
  };

  const handlePadKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = 0.05;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      setPos((p) => ({ ...p, nx: clamp(p.nx - step, 0.04, 0.96) }));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      setPos((p) => ({ ...p, nx: clamp(p.nx + step, 0.04, 0.96) }));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setPos((p) => ({ ...p, ny: clamp(p.ny - step, 0.08, 0.92) }));
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setPos((p) => ({ ...p, ny: clamp(p.ny + step, 0.08, 0.92) }));
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      triggerRemoteClick();
    }
  };

  const handleRecenter = () => {
    setRecentering(true);
    setPos(CENTER_POS);
    setPenguinPoke((k) => k + 1);
    setClickEcho(zh ? "已回到屏幕中心" : "Cursor recentered");
    if (recenterTimerRef.current) window.clearTimeout(recenterTimerRef.current);
    recenterTimerRef.current = window.setTimeout(() => {
      setRecentering(false);
    }, 340);
    if (echoTimerRef.current) window.clearTimeout(echoTimerRef.current);
    echoTimerRef.current = window.setTimeout(() => {
      setClickEcho(null);
    }, 1500);
  };

  const specs = [
    {
      title: zh ? "手机看托管文件、审 Diff、单手放行" : "Read Hosted Files, Review Diffs & Sign Off",
      desc: zh
        ? "元数据秒级同步、大文件按需流式拉取；离开工位也能直接在 iPhone 浏览变更片段、听 14 种拟真语音播报并一键审批。"
        : "Instant metadata sync with on-demand chunk streaming—inspect diffs, listen to 14 neural voices, and sign off from iPhone.",
    },
    {
      title: zh ? "Iroh P2P 60fps 远程触控 Mac" : "Iroh P2P 60fps Remote Mac Trackpad",
      desc: zh
        ? "无需云端中转或远程桌面软件，局域网与公网自动打洞直连，指尖滑动即可精准接管本机 Mac 光标与点击。"
        : "No cloud relay or VNC setup—hole-punched Iroh P2P lets your thumb steer and click your Mac at 60fps.",
    },
  ];

  const mochiState = approved
    ? "celebrate"
    : dragging
      ? "working"
      : speaking
        ? "happy"
        : isMobile
          ? "idle"
          : "approval";

  const penguinState = approved
    ? "celebrate"
    : dragging
      ? "working"
      : speaking
        ? "listening"
        : "idle";

  return (
    <section
      id="mobile"
      className={`fc-section ${isMobile ? "is-mobile-view" : ""}`}
      aria-label={zh ? "随身接管与零明文推送" : "Pocket control and zero-plaintext push"}
    >
      <div className="container">
        <div ref={reveal.ref} className={`choreo-group ${reveal.visible ? "is-in" : ""}`}>
          {isMobile ? (
            /* ── Mobile Native 1-Screen Phone-as-Stage ─────────────── */
            <div className="fc-mobile-stage">
              <div className="fc-m-head st-1">
                <p className="fb-eyebrow">
                  <span className="fb-eyebrow-num">05</span>
                  <span aria-hidden="true">·</span>
                  <span>{zh ? "随身闭环" : "Pocket Loop"}</span>
                </p>

                <h2 className="fb-title">
                  {zh ? "离开工位，手机也能审 Diff 与接管。" : "Review diffs and steer Mac from your pocket."}
                </h2>

                <p className="fc-m-sub">
                  {zh
                    ? "零明文推送唤醒，看文件、批权限、远程滑光标一次搞定。"
                    : "Zero-plaintext wake pings, inline approvals, and 60fps remote cursor."}
                </p>
              </div>

              <div className="fc-m-pad-wrap st-2">
                <div
                  ref={padRef}
                  role="application"
                  tabIndex={0}
                  aria-label={
                    zh
                      ? "Iroh P2P 远程触控画板，手指滑动以实时拖动光标"
                      : "Iroh P2P remote trackpad, swipe to drag Mac cursor"
                  }
                  className={`fc-pad fc-pad-mobile ${dragging ? "is-dragging" : ""} ${recentering ? "is-recentering" : ""}`}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerEnd}
                  onPointerCancel={handlePointerEnd}
                  onKeyDown={handlePadKeyDown}
                >
                  <div className="fc-pad-hud">
                    <span className="fc-pad-label tabular">
                      {screenX} · {screenY}
                    </span>
                    <span className="fc-pad-telemetry">
                      <span className="fc-lan-dot" aria-hidden="true" />
                      <span>12ms LAN</span>
                    </span>
                  </div>

                  <span className="fc-axis-x" style={{ top: `${pos.ny * 100}%` }} aria-hidden="true" />
                  <span className="fc-axis-y" style={{ left: `${pos.nx * 100}%` }} aria-hidden="true" />

                  {ripple && (
                    <span
                      key={ripple.id}
                      className="fc-ripple"
                      style={{ left: `${ripple.nx * 100}%`, top: `${ripple.ny * 100}%` }}
                      aria-hidden="true"
                    />
                  )}

                  <span
                    className="fc-cursor"
                    style={{ left: `${pos.nx * 100}%`, top: `${pos.ny * 100}%` }}
                    aria-hidden="true"
                  />

                  <span className="fc-pad-hint" aria-live="polite">
                    {clickEcho ?? (zh ? "手指一划拖动光标" : "Swipe to steer cursor")}
                  </span>

                  <div className="fc-pad-companions" aria-hidden="true">
                    <RealBotAvatar
                      bot={V4_BOT_ROSTER.mochi}
                      size={34}
                      state={mochiState}
                      interactive={false}
                      pokeKey={mochiPoke}
                      pokeKind={approved ? "spin" : "bounce"}
                    />
                    <RealBotAvatar
                      bot={V4_BOT_ROSTER.penguin}
                      size={34}
                      state={penguinState}
                      interactive={false}
                      pokeKey={penguinPoke}
                      pokeKind={approved ? "spin" : "nod"}
                    />
                  </div>
                </div>
              </div>

              <div className="fc-m-approve-row st-3">
                <div className={`fc-m-approve-info ${approved ? "is-approved" : ""}`}>
                  <code className="fc-m-cmd">pnpm build:dmg</code>
                  <span className={`fc-m-status ${approved ? "is-approved" : ""}`}>
                    {approved
                      ? zh
                        ? "已秒批 · 0600 留痕"
                        : "Approved · logged"
                      : zh
                        ? "手机秒批 · 零明文直连"
                        : "Pocket sign-off · P2P"}
                  </span>
                </div>

                <button
                  type="button"
                  className={`fl-approve-btn fc-m-approve-btn ${approved ? "is-approved" : ""}`}
                  onClick={handleToggleApprove}
                  aria-pressed={approved}
                >
                  {approved ? (zh ? "✓ 已秒批" : "✓ Approved") : zh ? "秒批" : "Approve"}
                </button>
              </div>
            </div>
          ) : (
            /* ── Desktop Frameless Two-Column Hairline Layout ──────── */
            <div className="fc-grid">
              {/* ── Left Column: Editorial Headline + 2 Hairline Specs ── */}
              <div className="fc-left">
                <p className="fb-eyebrow st-1">
                  <span className="fb-eyebrow-num">05</span>
                  <span aria-hidden="true">·</span>
                  <span>{zh ? "随身闭环与零明文推送" : "Pocket Loop & Zero-Plaintext Push"}</span>
                </p>

                <h2 className="fb-title st-2">
                  {zh ? (
                    <>
                      桌面重编辑，
                      <br />
                      手机随时审阅与接管。
                    </>
                  ) : (
                    <>
                      Edit deeply on Mac.
                      <br />
                      Review & steer on iPhone.
                    </>
                  )}
                </h2>

                <div className="fc-specs st-3">
                  {specs.map((spec) => (
                    <div key={spec.title} className="fc-spec">
                      <div className="fc-spec-inner">
                        <h3 className="fc-spec-title">{spec.title}</h3>
                        <p className="fc-spec-desc">{spec.desc}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* ── Right Column: Mochi Voice/Approve + Penguin Dot-Grid Pad ── */}
              <div className="fc-right st-4">
                <div className="fc-quick-strip">
                  <div className="fc-quick-left">
                    <button
                      type="button"
                      className="fb-bot-trigger"
                      onClick={handleMochiButtonClick}
                      aria-label={zh ? "与团子头像互动" : "Poke Mochi avatar"}
                    >
                      <RealBotAvatar
                        bot={V4_BOT_ROSTER.mochi}
                        size={42}
                        state={mochiState}
                        pokeKey={mochiPoke}
                        pokeKind="spin"
                      />
                    </button>

                    <div className="fc-quick-text">
                      <code className="fc-quick-cmd">pnpm build:dmg --notarize</code>
                      <div className="fc-voice-row">
                        <button
                          type="button"
                          className={`fc-voice-tag ${speaking ? "is-speaking" : ""}`}
                          onClick={handleToggleVoice}
                          aria-pressed={speaking}
                        >
                          <span>{zh ? "🔊 Nova 语音播报 · 0:08" : "🔊 Nova Voice · 0:08"}</span>
                          <span className="fc-voice-bars" aria-hidden="true">
                            <span />
                            <span />
                            <span />
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    className={`fl-approve-btn ${approved ? "is-approved" : ""}`}
                    onClick={handleToggleApprove}
                    aria-pressed={approved}
                  >
                    {approved ? (zh ? "✓ 已秒批" : "✓ Approved") : zh ? "秒批" : "Approve"}
                  </button>
                </div>

                <div className="fc-pad-block">
                  <div
                    ref={padRef}
                    role="application"
                    tabIndex={0}
                    aria-label={zh ? "Iroh P2P 远程触控面，拖动以移动光标" : "Iroh P2P remote touchpad, drag to move cursor"}
                    className={`fc-pad ${dragging ? "is-dragging" : ""} ${recentering ? "is-recentering" : ""}`}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerEnd}
                    onPointerCancel={handlePointerEnd}
                    onKeyDown={handlePadKeyDown}
                  >
                    <div className="fc-pad-hud">
                      <span className="fc-pad-label">Iroh P2P · 60fps</span>
                      <span className="fc-pad-telemetry">
                        <span className="fc-lan-dot" aria-hidden="true" />
                        <span>
                          {screenX} · {screenY} · 12ms LAN
                        </span>
                      </span>
                    </div>

                    <span className="fc-axis-x" style={{ top: `${pos.ny * 100}%` }} aria-hidden="true" />
                    <span className="fc-axis-y" style={{ left: `${pos.nx * 100}%` }} aria-hidden="true" />

                    {ripple && (
                      <span
                        key={ripple.id}
                        className="fc-ripple"
                        style={{ left: `${ripple.nx * 100}%`, top: `${ripple.ny * 100}%` }}
                        aria-hidden="true"
                      />
                    )}

                    <span
                      className="fc-cursor"
                      style={{ left: `${pos.nx * 100}%`, top: `${pos.ny * 100}%` }}
                      aria-hidden="true"
                    />

                    <span className="fc-pad-hint">
                      {zh ? "拖动直接控制本机光标" : "Drag to steer Mac cursor"}
                    </span>

                    <div className="fc-pad-corner-bot" aria-hidden="true">
                      <RealBotAvatar
                        bot={V4_BOT_ROSTER.penguin}
                        size={40}
                        state={penguinState}
                        interactive={false}
                        pokeKey={penguinPoke}
                        pokeKind={approved ? "spin" : "bounce"}
                      />
                    </div>
                  </div>

                  <div className="fc-pad-controls">
                    <div className="fc-pad-btns">
                      <button type="button" className="fc-ghost-btn" onClick={() => triggerRemoteClick()}>
                        {zh ? "⌘ 点击" : "⌘ Click"}
                      </button>
                      <button type="button" className="fc-ghost-btn" onClick={handleRecenter}>
                        {zh ? "回中心" : "Recenter"}
                      </button>
                    </div>

                    <span className="fc-pad-status" aria-live="polite">
                      {clickEcho ?? (zh ? "零中转局域网直连" : "Direct LAN tunnel active")}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
