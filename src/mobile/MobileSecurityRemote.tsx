import { useRef, useState, type PointerEvent } from "react";
import { CheckCircle2, ShieldCheck, Volume2, VolumeX } from "lucide-react";
import { LIVING_CAST, RealBotAvatar } from "../components/RealAvatars.tsx";
import type { Lang } from "../i18n/useLang.ts";

interface MobileSecurityRemoteProps {
  lang: Lang;
}

export function MobileSecurityRemote({ lang }: MobileSecurityRemoteProps) {
  const zh = lang === "zh";
  const padRef = useRef<HTMLDivElement | null>(null);
  const [cursor, setCursor] = useState({ pctX: 54, pctY: 46, macX: 778, macY: 414 });
  const [dragging, setDragging] = useState(false);
  const [clickFeedback, setClickFeedback] = useState<string>("");
  const [pocketPoke, setPocketPoke] = useState(0);
  const [speaking, setSpeaking] = useState(false);
  const [approved, setApproved] = useState(false);

  const updateCursorFromPointer = (e: PointerEvent<HTMLDivElement>) => {
    const rect = padRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    const rawX = (e.clientX - rect.left) / rect.width;
    const rawY = (e.clientY - rect.top) / rect.height;
    const clampedX = Math.max(0.04, Math.min(0.96, rawX));
    const clampedY = Math.max(0.06, Math.min(0.94, rawY));
    setCursor({
      pctX: Math.round(clampedX * 1000) / 10,
      pctY: Math.round(clampedY * 1000) / 10,
      macX: Math.round(clampedX * 1440),
      macY: Math.round(clampedY * 900),
    });
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    updateCursorFromPointer(e);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    updateCursorFromPointer(e);
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragging(false);
  };

  const triggerClick = (kind: "left" | "right") => {
    setPocketPoke((n) => n + 1);
    setClickFeedback(
      kind === "left"
        ? zh
          ? `已发送左键点击 (${cursor.macX}, ${cursor.macY})`
          : `Left click sent (${cursor.macX}, ${cursor.macY})`
        : zh
          ? `已发送右键菜单 (${cursor.macX}, ${cursor.macY})`
          : `Right click sent (${cursor.macX}, ${cursor.macY})`,
    );
  };

  const pledges = [
    {
      num: "01",
      titleZh: "本地单一事实源",
      titleEn: "Local Single Source of Truth",
      descZh: "消息、文档、快照与模型记忆全落本机 SQLite + ~/.3pace/objects，离线照常工作。",
      descEn: "Messages, docs, snapshots & memory live in local SQLite + ~/.3pace/objects—fully offline-capable.",
    },
    {
      num: "02",
      titleZh: "Iroh E2EE 精确边界",
      titleEn: "Exact Iroh E2EE Boundaries",
      descZh: "仅在授权成员与你自己的 iPhone 间端到端加密直连，无中心服务器可偷窥。",
      descEn: "End-to-end encrypted P2P strictly between authorized peers and your own iPhone.",
    },
    {
      num: "03",
      titleZh: "三层零死锁护栏",
      titleEn: "3-Tier Zero-Deadlock Guardrails",
      descZh: "低危自动执行、计划卡队友跨机协作、本机 OS/Shell 权限死锁于机主本人。",
      descEn: "Safe ops flow automatically, plans sync to peers, and OS/Shell remains owner-locked.",
    },
  ];

  return (
    <section id="security-remote" className="mb-section">
      <div className="mb-act-head">
        <div className="mb-act-meta">
          <span className="mb-act-dot" aria-hidden="true" />
          <span>05 · {zh ? "手机端主场 · 随身接管 MAC" : "POCKET REMOTE MAC"}</span>
        </div>
        <h2 className="mb-act-title">
          {zh ? "指尖一滑，" : "One thumb."}
          <br />
          <span className="mb-act-title-dim">
            {zh ? "60fps 直控你的 Mac。" : "60fps over your Mac."}
          </span>
        </h2>
        <p className="mb-act-lead">
          {zh
            ? "直接用手指在下方触摸板拖动试试：低延迟局域网/P2P 光标直连，出门也能秒批命令。"
            : "Drag your finger across the live trackpad below—low-latency P2P cursor control plus instant approvals."}
        </p>
      </div>

      {/* Full-Width Real 60fps Touch Trackpad */}
      <div className="mb-pad-shell">
        <div className="mb-pad-hud mb-tabular">
          <span className="mb-pad-badge">
            <span className="mb-act-dot" aria-hidden="true" />
            <span>12ms LAN · 60fps</span>
          </span>
          <span className="mb-pad-coords">
            1440×900 · ({cursor.macX}, {cursor.macY})
          </span>
        </div>

        <div
          ref={padRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="mb-trackpad"
          role="application"
          aria-label={zh ? "60fps 远程 Mac 实时触摸板" : "60fps Remote Mac live trackpad"}
        >
          <div className="mb-trackpad-x" style={{ top: `${cursor.pctY}%` }} />
          <div className="mb-trackpad-y" style={{ left: `${cursor.pctX}%` }} />
          <div
            className="mb-trackpad-cursor"
            style={{ left: `${cursor.pctX}%`, top: `${cursor.pctY}%` }}
          />

          <div className="mb-trackpad-prompt">
            {dragging
              ? zh
                ? "正在同步 Mac 光标…"
                : "Steering Mac cursor…"
              : clickFeedback || (zh ? "单指在触控区拖动试试" : "Drag finger anywhere here")}
          </div>

          <div className="mb-trackpad-pocket">
            <RealBotAvatar
              bot={LIVING_CAST.remote}
              size={48}
              state={dragging ? "working" : approved ? "celebrate" : "happy"}
              playing
              pokeKey={pocketPoke}
              pokeKind="bounce"
              followPointer={false}
              interactive={false}
            />
          </div>
        </div>

        <div className="mb-pad-actions">
          <button
            type="button"
            onClick={() => triggerClick("left")}
            className="mb-pad-click mb-tap"
          >
            {zh ? "左键点击" : "Left Click"}
          </button>
          <button
            type="button"
            onClick={() => triggerClick("right")}
            className="mb-pad-click mb-tap"
          >
            {zh ? "右键菜单" : "Right Click"}
          </button>
        </div>
      </div>

      {/* Pocket Instant Approval & Voice Brief Card */}
      <div className={`mb-pocket-card ${approved ? "is-approved" : ""}`}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12.5,
              fontWeight: 700,
              color: approved ? "#15803d" : "#b45309",
            }}
          >
            {approved ? <CheckCircle2 size={15} /> : <ShieldCheck size={15} />}
            {approved
              ? zh
                ? "口袋秒批通过 · Alex's Mac 执行中"
                : "Approved · Running on Alex's Mac"
              : zh
                ? "来自 Alex's MacBook Pro · 等待机主拍板"
                : "From Alex's MacBook Pro · Owner Sign-Off"}
          </span>
          <span className="mb-mono" style={{ fontSize: 12, color: "#7c828f" }}>
            E2EE
          </span>
        </div>

        <div className="mb-pocket-cmd">pnpm build:dmg --notarize</div>

        <div className="mb-pocket-btns">
          <button
            type="button"
            onClick={() => setSpeaking((v) => !v)}
            aria-pressed={speaking}
            className="mb-mini-btn mb-tap"
          >
            {speaking ? <VolumeX size={15} /> : <Volume2 size={15} />}
            <span>{speaking ? (zh ? "停止播报" : "Stop") : zh ? "语音播报" : "Voice"}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setApproved((v) => !v);
              setPocketPoke((n) => n + 1);
            }}
            className={`mb-mini-btn mb-tap ${approved ? "is-green" : "is-solid"}`}
            style={{ minHeight: 46 }}
          >
            <CheckCircle2 size={16} />
            <span>
              {approved
                ? zh
                  ? "已秒批放行（点此撤回）"
                  : "Approved (Tap to reset)"
                : zh
                  ? "口袋秒批放行"
                  : "Approve in Pocket"}
            </span>
          </button>
        </div>

        {speaking && (
          <div className="mb-voice-wave" role="status">
            <span className="mb-wave-bars" aria-hidden="true">
              <span />
              <span />
              <span />
              <span />
            </span>
            <span>
              {zh
                ? "“Architect 已跑通 42 项单测，准备打包并公证 v0.2.0 DMG，确认放行吗？”"
                : "“Architect passed all 42 tests and is ready to notarize the v0.2.0 DMG. Approve?”"}
            </span>
          </div>
        )}
      </div>

      {/* 3 Minimal Bold Editorial Manifesto Bars */}
      <div className="mb-pledge-list">
        {pledges.map((item) => (
          <div key={item.num} className="mb-pledge-item">
            <div className="mb-pledge-top">
              <span className="mb-pledge-num">{item.num}</span>
              <h3 className="mb-pledge-title">{zh ? item.titleZh : item.titleEn}</h3>
            </div>
            <p className="mb-pledge-desc">{zh ? item.descZh : item.descEn}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
