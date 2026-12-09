import "../styles/redesign.css";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Check, ShieldCheck, Volume2 } from "lucide-react";
import { useIsMobile } from "../hooks/useIsMobile.ts";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";
import { LIVING_CAST, RealBotAvatar } from "./RealAvatars.tsx";

function clamp(v: number, min: number, max: number) {
  return Math.min(max, Math.max(min, v));
}

export function SecurityRemoteBand({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const isMobile = useIsMobile(768);
  const reveal = useReveal(0.12);

  const padRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ nx: 0.54, ny: 0.48 });
  const [dragging, setDragging] = useState(false);
  const [echo, setEcho] = useState<string | null>(null);
  const [approved, setApproved] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [pokeTick, setPokeTick] = useState(0);

  const screenX = Math.round(pos.nx * 1440);
  const screenY = Math.round(pos.ny * 900);

  const updatePoint = (clientX: number, clientY: number) => {
    const el = padRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    setPos({
      nx: clamp((clientX - rect.left) / rect.width, 0.05, 0.95),
      ny: clamp((clientY - rect.top) / rect.height, 0.1, 0.9),
    });
  };

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    setDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    updatePoint(e.clientX, e.clientY);
  };

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    updatePoint(e.clientX, e.clientY);
  };

  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    setEcho(zh ? `⌘ 已同步坐标 (${screenX}, ${screenY})` : `⌘ Synced (${screenX}, ${screenY})`);
    setPokeTick((n) => n + 1);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = 0.05;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      setPos((p) => ({ ...p, nx: clamp(p.nx - step, 0.05, 0.95) }));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      setPos((p) => ({ ...p, nx: clamp(p.nx + step, 0.05, 0.95) }));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setPos((p) => ({ ...p, ny: clamp(p.ny - step, 0.1, 0.9) }));
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setPos((p) => ({ ...p, ny: clamp(p.ny + step, 0.1, 0.9) }));
    }
  };

  const guardSpecs = [
    {
      kZh: "本地单一事实源",
      kEn: "LOCAL TRUTH",
      vZh: "全部业务状态存本机 SQLite WAL + ~/.3pace/objects 内容寻址仓；API Key 与密钥仅存本机加密保险库。",
      vEn: "SQLite WAL + ~/.3pace/objects on your Mac; API keys & tokens stay strictly inside the encrypted local vault.",
    },
    {
      kZh: "精确 P2P 边界",
      kEn: "IROH E2EE",
      vZh: "仅同步好友/项目内的聊天、附件、文档、小程序 stateData 与任务审批；私有 127.0.0.1 服务与本地私密文件绝不外泄。",
      vEn: "Syncs only authorized chats, docs, MiniApp state, and approvals over Iroh QUIC—local servers & private files stay local.",
    },
    {
      kZh: "三层零死锁护栏",
      kEn: "3-TIER ACL",
      vZh: "Bot 调用策略 + 项目内容策略 + 文件读写 ACL 三层叠加；受限写入弹 ActionCard 留痕审批，绝不静默 403。",
      vEn: "Bot policy + project content policy + file ACLs; restricted writes pause with auditable ActionCards instead of silent 403s.",
    },
    {
      kZh: "记忆与供应链风控",
      kEn: "ISOLATION",
      vZh: "多人房默认隔离机主私密记忆；第三方技能安装前自动 AST 静态扫描；严格保护已安装应用包只读边界。",
      vEn: "Owner private memory is isolated in group rooms; third-party skills pass AST static audit; installed app bundles stay read-only.",
    },
  ];

  return (
    <section
      id="security-remote"
      className="r-band r-band--hairline-top"
      aria-label={zh ? "本地优先、风控护栏与远程控制" : "Local-first guardrails and remote control"}
    >
      <div className="container">
        <div ref={reveal.ref} className={`choreo-group ${reveal.visible ? "is-in" : ""}`}>
          <p className="r-eyebrow st-1">
            <span className="r-eyebrow-num">05</span>
            <span aria-hidden="true">·</span>
            <span>{zh ? "本地优先与风控护栏 · 远程控制能力" : "LOCAL-FIRST GUARDRAILS · REMOTE CONTROL"}</span>
          </p>

          <h2 className="r-h2 st-2">
            {zh ? (
              <>
                数据主权锁在本机，
                <br />
                离开工位依然随时远程接管。
              </>
            ) : (
              <>
                Data sovereignty locked on your Mac.
                <br />
                Full remote control from your pocket.
              </>
            )}
          </h2>

          <p className="r-lead st-3">
            {zh
              ? "左侧守住本地优先、三层权限风控与端到端加密红线；右侧让你出门在外也能通过 iPhone 零明文推送、语音播报与 60fps P2P 触控板直接掌控本机 Mac。"
              : "Hard local-first risk controls and 3-tier ACLs on your Mac, paired with zero-plaintext iPhone wake pings, neural voice updates, and a 60fps Iroh P2P remote trackpad."}
          </p>
        </div>

        <div className="sr-grid">
          {/* Left: Local-First & Risk Control Spec Table */}
          <div>
            <div className="ws-slice-head">
              <span className="ws-file-crumb">
                <ShieldCheck size={15} />
                <span>{zh ? "本地优先 · 风控与三层护栏" : "Local-First · Risk Control & 3-Tier Guardrails"}</span>
              </span>
              <span className="ws-slice-meta">~/.3pace</span>
            </div>

            <div>
              {guardSpecs.map((row) => (
                <div key={row.kEn} className="sr-spec-row">
                  <span className="sr-spec-k">{zh ? row.kZh : row.kEn}</span>
                  <span className="sr-spec-v">{zh ? row.vZh : row.vEn}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Right: 60fps Remote Mac Trackpad + Pocket Approval */}
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div className="ws-slice-head">
              <span className="ws-file-crumb">
                <span>{zh ? "Iroh P2P 60fps 远程触控 Mac" : "Iroh P2P 60fps Remote Mac Trackpad"}</span>
              </span>
              <span className="ws-slice-meta tabular">
                {screenX} · {screenY} · 12ms LAN
              </span>
            </div>

            <div
              ref={padRef}
              role="application"
              tabIndex={0}
              aria-label={zh ? "远程触控 Mac 光标演示画板" : "Interactive remote Mac trackpad"}
              className="sr-pad"
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
              onKeyDown={onKey}
            >
              <div className="sr-pad-hud">
                <span>{zh ? "直连本机屏幕 · 零云端中转" : "Direct P2P tunnel · Zero cloud relay"}</span>
                <span style={{ color: "var(--r-green)", fontWeight: 650 }}>● 60fps</span>
              </div>

              <span className="sr-axis-x" style={{ top: `${pos.ny * 100}%` }} aria-hidden="true" />
              <span className="sr-axis-y" style={{ left: `${pos.nx * 100}%` }} aria-hidden="true" />
              <span className="sr-cursor" style={{ left: `${pos.nx * 100}%`, top: `${pos.ny * 100}%` }} aria-hidden="true" />

              <span className="sr-pad-hint" aria-live="polite">
                {echo ?? (isMobile ? (zh ? "手指滑动直接控 Mac 光标" : "Swipe to steer Mac cursor") : zh ? "拖动直接体验远程控 Mac 光标" : "Drag to steer remote Mac cursor")}
              </span>

              <div className="sr-pad-bot">
                <RealBotAvatar
                  bot={LIVING_CAST.remote}
                  size={44}
                  state={approved ? "celebrate" : dragging ? "working" : "idle"}
                  playing={true}
                  interactive={false}
                  pokeKey={pokeTick}
                />
              </div>
            </div>

            {/* Pocket Voice + One-Tap Sign-Off Strip */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
                paddingTop: 12,
                borderTop: "0.5px solid var(--r-line)",
                flexWrap: "wrap",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <RealBotAvatar
                  bot={LIVING_CAST.sentinel}
                  size={36}
                  state={approved ? "celebrate" : speaking ? "happy" : "approval"}
                  playing={!isMobile || approved}
                  interactive={false}
                  pokeKey={pokeTick}
                />
                <div style={{ fontSize: 13.5 }}>
                  <div style={{ fontWeight: 660, color: "var(--r-ink)", fontFamily: "var(--font-mono)", fontSize: 12.5 }}>
                    pnpm build:dmg --notarize
                  </div>
                  <div style={{ color: "var(--r-ink-3)", fontSize: 12.5 }}>
                    {zh ? "零明文 APNs 唤醒 · 14 种神经语音" : "Zero-plaintext APNs · 14 neural voices"}
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <button
                  type="button"
                  className={`r-pill ${speaking ? "is-active" : ""}`}
                  onClick={() => {
                    setSpeaking((v) => !v);
                    setPokeTick((n) => n + 1);
                  }}
                >
                  <Volume2 size={13} />
                  <span>{speaking ? (zh ? "播报中…" : "Speaking…") : zh ? "语音摘要" : "Voice"}</span>
                </button>
                <button
                  type="button"
                  className={`r-pill ${approved ? "is-approved" : "is-primary"}`}
                  onClick={() => {
                    setApproved((v) => !v);
                    setPokeTick((n) => n + 1);
                  }}
                >
                  {approved && <Check size={13} />}
                  <span>{approved ? (zh ? "已秒批" : "Approved") : zh ? "手机秒批" : "Approve"}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
