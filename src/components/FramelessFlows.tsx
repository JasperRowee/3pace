import "../styles/frameless-bands.css";
import { useState, type MouseEvent } from "react";
import { RealBotAvatar, V4_BOT_ROSTER } from "./RealAvatars.tsx";
import { ClaudeLogo, GeminiLogo, OpenAiLogo } from "./BrandIcons.tsx";
import { useFlagshipModels } from "../config/models.ts";
import { useIsMobile } from "../hooks/useIsMobile.ts";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";

type MobileFlowTab = "relay" | "approval" | "parallel";

interface ParallelLane {
  key: "flame" | "drop" | "cloud";
  bot: (typeof V4_BOT_ROSTER)["flame" | "drop" | "cloud"];
  roleName: string;
  shortBrand: "Claude" | "GPT" | "Gemini";
  modelLabel: string;
  taskZh: string;
  taskEn: string;
  duration: string;
  progress: number;
  accent: string;
  delayMs: number;
}

export function FramelessFlows({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const isMobile = useIsMobile(768);
  const models = useFlagshipModels();
  const headerReveal = useReveal(0.14);
  const slicesReveal = useReveal(0.1);

  const [activeTab, setActiveTab] = useState<MobileFlowTab>("relay");
  const [approved, setApproved] = useState(false);
  const [pokeCounts, setPokeCounts] = useState<Record<string, number>>({
    rocket: 0,
    birdie: 0,
    crown: 0,
    gem: 0,
    flame: 0,
    drop: 0,
    cloud: 0,
  });

  const bumpPoke = (...keys: string[]) => {
    setPokeCounts((prev) => {
      const next = { ...prev };
      for (const key of keys) {
        next[key] = (next[key] ?? 0) + 1;
      }
      return next;
    });
  };

  const handleBotButtonClick = (key: string) => (e: MouseEvent<HTMLButtonElement>) => {
    // Inner RealBotAvatar span already handles direct pointer clicks;
    // fire pokeKey for padding hits and keyboard activation without double-poking.
    if (e.target === e.currentTarget || e.detail === 0) {
      bumpPoke(key);
    }
  };

  const handleToggleApproval = () => {
    setApproved((prev) => {
      const next = !prev;
      if (next) {
        bumpPoke("crown", "gem");
      }
      return next;
    });
  };

  const desktopDiffLines: readonly { ln: number; kind: "del" | "add"; code: string }[] = [
    { ln: 41, kind: "del", code: "const token = await refresh(session.rt);" },
    { ln: 41, kind: "add", code: "const token = await singleFlight(session.uid, () => refresh(session.rt));" },
    { ln: 42, kind: "add", code: 'auditLog.record("token.rotated", { uid: session.uid, mode: "0600" });' },
  ];

  const mobileDiffLines: readonly { ln: number; kind: "del" | "add"; code: string }[] = [
    { ln: 41, kind: "del", code: "await refresh(session.rt);" },
    { ln: 41, kind: "add", code: "await singleFlight(uid, refresh);" },
  ];

  const lanes: readonly ParallelLane[] = [
    {
      key: "flame",
      bot: V4_BOT_ROSTER.flame,
      roleName: zh ? V4_BOT_ROSTER.flame.labelZh : V4_BOT_ROSTER.flame.labelEn,
      shortBrand: "Claude",
      modelLabel: models.claude,
      taskZh: "补丁起草",
      taskEn: "Patch draft",
      duration: "1.4s",
      progress: 96,
      accent: V4_BOT_ROSTER.flame.avatarColor,
      delayMs: 70,
    },
    {
      key: "drop",
      bot: V4_BOT_ROSTER.drop,
      roleName: zh ? V4_BOT_ROSTER.drop.labelZh : V4_BOT_ROSTER.drop.labelEn,
      shortBrand: "GPT",
      modelLabel: models.openai,
      taskZh: "边界审查",
      taskEn: "Edge review",
      duration: "0.8s",
      progress: 82,
      accent: V4_BOT_ROSTER.drop.avatarColor,
      delayMs: 180,
    },
    {
      key: "cloud",
      bot: V4_BOT_ROSTER.cloud,
      roleName: zh ? V4_BOT_ROSTER.cloud.labelZh : V4_BOT_ROSTER.cloud.labelEn,
      shortBrand: "Gemini",
      modelLabel: models.gemini,
      taskZh: "长文检索",
      taskEn: "Spec lookup",
      duration: "1.1s",
      progress: 89,
      accent: V4_BOT_ROSTER.cloud.avatarColor,
      delayMs: 290,
    },
  ];

  const mobileTabs: readonly { id: MobileFlowTab; labelZh: string; labelEn: string }[] = [
    { id: "relay", labelZh: "代码接力", labelEn: "Relay" },
    { id: "approval", labelZh: "写前审批", labelEn: "Approval" },
    { id: "parallel", labelZh: "并行派单", labelEn: "Parallel" },
  ];

  const renderBrandIcon = (brand: "Claude" | "GPT" | "Gemini") => {
    if (brand === "Claude") return <ClaudeLogo size={13} />;
    if (brand === "GPT") return <OpenAiLogo size={13} />;
    return <GeminiLogo size={13} />;
  };

  return (
    <section
      id="collab"
      className={`fl-section ${isMobile ? "is-mobile-view" : ""}`}
      aria-label={zh ? "多模型协作与写前护栏" : "Multi-model collaboration and write guardrails"}
    >
      <div className="container">
        <div ref={headerReveal.ref} className={`choreo-group ${headerReveal.visible ? "is-in" : ""}`}>
          <p className="fb-eyebrow st-1">
            <span className="fb-eyebrow-num">01</span>
            <span aria-hidden="true">·</span>
            <span>
              {isMobile
                ? zh
                  ? "多模型协作"
                  : "Multi-Model Relay"
                : zh
                  ? "多模型协作与写前护栏"
                  : "Multi-Model Relay & Write Guardrails"}
            </span>
          </p>

          <h2 className="fb-title st-2">
            {isMobile ? (
              zh ? (
                <>多模型接力，写前必拍板。</>
              ) : (
                <>Models relay. You sign off.</>
              )
            ) : zh ? (
              <>
                各自带模型上桌，
                <br />
                高危写入必经本人拍板。
              </>
            ) : (
              <>
                Every model at one table.
                <br />
                Every risky write waits for you.
              </>
            )}
          </h2>

          {!isMobile && (
            <p className="fb-lead st-3">
              {zh
                ? "同一条线程里，不同模型直接接力改代码、交叉审查与并行调研；一旦触及远端推送或本机写入，写前护栏自动停在命令前等你拍板。"
                : "Models hand off diffs, cross-review, and research in parallel inside one local thread—while write guardrails pause before any push or mutation."}
            </p>
          )}
        </div>

        <div ref={slicesReveal.ref} className={`choreo-group ${slicesReveal.visible ? "is-in" : ""}`}>
          {isMobile ? (
            /* ── Mobile Native Single-Screen Segmented View ────────── */
            <div className="fl-m-shell st-1">
              <div
                className="fl-m-tabs"
                role="tablist"
                aria-label={zh ? "多模型协作演示切换" : "Multi-model workflow switcher"}
              >
                {mobileTabs.map((tab) => {
                  const selected = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      id={`fl-tab-${tab.id}`}
                      aria-selected={selected}
                      aria-controls={`fl-panel-${tab.id}`}
                      className={`fl-m-tab ${selected ? "is-active" : ""}`}
                      onClick={() => setActiveTab(tab.id)}
                    >
                      {zh ? tab.labelZh : tab.labelEn}
                    </button>
                  );
                })}
              </div>

              {activeTab === "relay" && (
                <div
                  key="relay"
                  id="fl-panel-relay"
                  role="tabpanel"
                  aria-labelledby="fl-tab-relay"
                  className="fl-m-panel"
                >
                  <div className="fl-m-diff-stage">
                    <div className="fl-m-file-bar">
                      <span className="fl-file-path">token-refresh.ts</span>
                      <span className="fl-diff-stats" aria-label={zh ? "新增 14 行，删除 3 行" : "14 additions, 3 deletions"}>
                        <span className="fl-stat-add">+14</span>
                        <span className="fl-stat-sep">/</span>
                        <span className="fl-stat-del">-3</span>
                      </span>
                    </div>

                    <div className="fl-m-diff-code" role="region" aria-label="token-refresh.ts diff">
                      {mobileDiffLines.map((line, idx) => (
                        <div key={`${line.ln}-${idx}`} className={`fl-m-diff-line ${line.kind === "add" ? "is-add" : "is-del"}`}>
                          <span className="fl-diff-sign" aria-hidden="true">
                            {line.kind === "add" ? "+" : "-"}
                          </span>
                          <span className="fl-diff-text">{line.code}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="fl-m-verdict-row">
                    <div className="fl-m-bot-pair">
                      <button
                        type="button"
                        className="fb-bot-trigger"
                        onClick={handleBotButtonClick("rocket")}
                        aria-label={zh ? "与 Architect 火箭头像互动" : "Poke Architect rocket avatar"}
                      >
                        <RealBotAvatar
                          bot={V4_BOT_ROSTER.rocket}
                          size={34}
                          state="writing"
                          pokeKey={pokeCounts.rocket}
                          pokeKind="bounce"
                        />
                      </button>
                      <button
                        type="button"
                        className="fb-bot-trigger"
                        onClick={handleBotButtonClick("birdie")}
                        aria-label={zh ? "与 Reviewer 小鸟头像互动" : "Poke Reviewer birdie avatar"}
                      >
                        <RealBotAvatar
                          bot={V4_BOT_ROSTER.birdie}
                          size={34}
                          state="happy"
                          pokeKey={pokeCounts.birdie}
                          pokeKind="nod"
                        />
                      </button>
                    </div>

                    <span className="fl-m-verdict-pass">
                      <span className="fl-verdict-dot" aria-hidden="true" />
                      <span>42/42 PASS · 0.8s</span>
                    </span>
                  </div>
                </div>
              )}

              {activeTab === "approval" && (
                <div
                  key="approval"
                  id="fl-panel-approval"
                  role="tabpanel"
                  aria-labelledby="fl-tab-approval"
                  className="fl-m-panel"
                >
                  <div className="fl-m-approval-top">
                    <button
                      type="button"
                      className="fb-bot-trigger fl-m-crown-trigger"
                      onClick={handleBotButtonClick("crown")}
                      aria-label={zh ? "与护栏皇冠头像互动" : "Poke guardrail crown avatar"}
                    >
                      <RealBotAvatar
                        bot={V4_BOT_ROSTER.crown}
                        size={52}
                        state={approved ? "celebrate" : "approval"}
                        pokeKey={pokeCounts.crown}
                        pokeKind="spin"
                      />
                    </button>

                    <div className={`fl-m-approval-rule ${approved ? "is-approved" : ""}`}>
                      <span className={`fl-m-approval-state ${approved ? "is-approved" : ""}`}>
                        {approved
                          ? zh
                            ? "已放行并写入审计日志"
                            : "Approved & logged locally"
                          : zh
                            ? "远端推送拦截 · 等待本人拍板"
                            : "Remote push paused · sign-off"}
                      </span>
                      <code className="fl-m-approval-cmd">
                        <span className="fl-cmd-prompt" aria-hidden="true">
                          $
                        </span>
                        git push origin v0.4.8
                      </code>
                    </div>
                  </div>

                  <button
                    type="button"
                    className={`fl-approve-btn fl-m-approve-btn ${approved ? "is-approved" : ""}`}
                    onClick={handleToggleApproval}
                    aria-pressed={approved}
                  >
                    {approved
                      ? zh
                        ? "✓ 已放行并留痕"
                        : "✓ Approved & Logged"
                      : zh
                        ? "单次放行"
                        : "Approve Once"}
                  </button>
                </div>
              )}

              {activeTab === "parallel" && (
                <div
                  key="parallel"
                  id="fl-panel-parallel"
                  role="tabpanel"
                  aria-labelledby="fl-tab-parallel"
                  className="fl-m-panel"
                >
                  <div className="fl-m-lanes">
                    {lanes.map((lane) => (
                      <div key={lane.key} className="fl-m-lane">
                        <div className="fl-m-lane-top">
                          <div className="fl-m-lane-who">
                            <button
                              type="button"
                              className="fb-bot-trigger"
                              onClick={handleBotButtonClick(lane.key)}
                              aria-label={zh ? `与 ${lane.roleName} 头像互动` : `Poke ${lane.roleName} avatar`}
                            >
                              <RealBotAvatar
                                bot={lane.bot}
                                size={30}
                                state="working"
                                pokeKey={pokeCounts[lane.key]}
                                pokeKind="bounce"
                              />
                            </button>
                            <span className="fl-m-lane-brand">
                              {renderBrandIcon(lane.shortBrand)}
                              <span className="fl-m-lane-name">{lane.shortBrand}</span>
                              <span className="fl-m-lane-model">{lane.modelLabel}</span>
                            </span>
                          </div>
                          <span className="fl-lane-time">{lane.duration}</span>
                        </div>

                        <div className="fl-lane-track" aria-hidden="true">
                          <span
                            className="fl-m-lane-fill"
                            style={{
                              width: `${lane.progress}%`,
                              background: lane.accent,
                              animationDelay: `${lane.delayMs}ms`,
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>

                  <p className="fl-m-iroh-foot">
                    <span className="fl-iroh-dot" aria-hidden="true" />
                    <span>{zh ? "0600 密钥永不离机 · Iroh E2EE" : "0600 Keys Stay Local · Iroh E2EE"}</span>
                  </p>
                </div>
              )}
            </div>
          ) : (
            /* ── Desktop Frameless 3-Slice Hairline Stage ──────────── */
            <div className="fl-slices">
              {/* ── Slice A: Multi-Model Relay Diff (Rocket & Birdie) ── */}
              <article className="fl-slice st-1">
                <div className="fl-slice-kicker">
                  <span>{zh ? "A · 多模型接力 DIFF" : "A · MULTI-MODEL RELAY DIFF"}</span>
                  <span className="fl-slice-hint">{zh ? "轻触 V4 头像可互动" : "Tap V4 avatars to poke"}</span>
                </div>

                <div className="fl-diff-stage">
                  <div className="fl-actor-bar">
                    <div className="fl-actor-id fl-actor-stagger-lead">
                      <button
                        type="button"
                        className="fb-bot-trigger fl-bot-float-a"
                        onClick={handleBotButtonClick("rocket")}
                        aria-label={zh ? "与 Architect 火箭头像互动" : "Poke Architect rocket avatar"}
                      >
                        <RealBotAvatar
                          bot={V4_BOT_ROSTER.rocket}
                          size={42}
                          state="writing"
                          pokeKey={pokeCounts.rocket}
                          pokeKind="bounce"
                        />
                      </button>
                      <div className="fl-actor-meta">
                        <span className="fl-actor-name">Architect</span>
                        <span className="fl-model-inline">
                          <ClaudeLogo size={13} />
                          <span>{models.claude}</span>
                        </span>
                      </div>
                    </div>

                    <div className="fl-file-meta">
                      <span className="fl-file-path">src/auth/token-refresh.ts</span>
                      <span className="fl-diff-stats" aria-label={zh ? "新增 14 行，删除 3 行" : "14 additions, 3 deletions"}>
                        <span className="fl-stat-add">+14</span>
                        <span className="fl-stat-sep">/</span>
                        <span className="fl-stat-del">-3</span>
                      </span>
                    </div>
                  </div>

                  <div className="fl-diff-code" role="region" aria-label="src/auth/token-refresh.ts diff">
                    {desktopDiffLines.map((line, idx) => (
                      <div key={`${line.ln}-${idx}`} className={`fl-diff-line ${line.kind === "add" ? "is-add" : "is-del"}`}>
                        <span className="fl-diff-ln tabular">{line.ln}</span>
                        <span className="fl-diff-sign" aria-hidden="true">
                          {line.kind === "add" ? "+" : "-"}
                        </span>
                        <span className="fl-diff-text">{line.code}</span>
                      </div>
                    ))}
                  </div>

                  <div className="fl-diff-verdict fl-diff-verdict-stagger">
                    <div className="fl-actor-id">
                      <button
                        type="button"
                        className="fb-bot-trigger fl-bot-float-b"
                        onClick={handleBotButtonClick("birdie")}
                        aria-label={zh ? "与 Reviewer 小鸟头像互动" : "Poke Reviewer birdie avatar"}
                      >
                        <RealBotAvatar
                          bot={V4_BOT_ROSTER.birdie}
                          size={40}
                          state="happy"
                          pokeKey={pokeCounts.birdie}
                          pokeKind="nod"
                        />
                      </button>
                      <div className="fl-verdict-copy">
                        <span className="fl-actor-name">Reviewer</span>
                        <span className="fl-model-inline">
                          <OpenAiLogo size={13} />
                          <span>{models.openai}</span>
                        </span>
                        <span className="fl-verdict-pass">
                          <span className="fl-verdict-dot" aria-hidden="true" />
                          {zh ? "42/42 单测通过 · 0.8s" : "42/42 unit tests passed · 0.8s"}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </article>

              {/* ── Slice B: Single-Row Write Guardrail (Crown & Gem) ── */}
              <article className="fl-slice st-2">
                <div className="fl-slice-kicker">
                  <span>{zh ? "B · 写前护栏审批条" : "B · PRE-WRITE APPROVAL STRIP"}</span>
                  <span className="fl-slice-hint">
                    {approved
                      ? zh
                        ? "再次点击可重置演示"
                        : "Click again to reset"
                      : zh
                        ? "点击右侧按钮体验本人拍板"
                        : "Click to test human approval"}
                  </span>
                </div>

                <div className="fl-approval-strip">
                  <div className="fl-approval-left">
                    <button
                      type="button"
                      className="fb-bot-trigger"
                      onClick={handleBotButtonClick("crown")}
                      aria-label={zh ? "与护栏皇冠头像互动" : "Poke guardrail crown avatar"}
                    >
                      <RealBotAvatar
                        bot={V4_BOT_ROSTER.crown}
                        size={44}
                        state={approved ? "celebrate" : "approval"}
                        pokeKey={pokeCounts.crown}
                        pokeKind="spin"
                      />
                    </button>

                    <div className={`fl-approval-rule ${approved ? "is-approved" : ""}`}>
                      <div className="fl-approval-meta">
                        <span className="fl-approval-role">Sentinel</span>
                        <span aria-hidden="true">·</span>
                        <span className={`fl-approval-status ${approved ? "is-approved" : ""}`}>
                          {approved
                            ? zh
                              ? "已写入 ~/.3pace/3pace.db 审计日志"
                              : "Logged to ~/.3pace/3pace.db audit trail"
                            : zh
                              ? "拦截远端推送 · 等待本人拍板"
                              : "Remote push paused · awaiting sign-off"}
                        </span>
                      </div>
                      <code className="fl-approval-cmd">
                        <span className="fl-cmd-prompt" aria-hidden="true">
                          $
                        </span>
                        git push origin v0.4.8 --follow-tags
                      </code>
                    </div>
                  </div>

                  <div className="fl-approval-right">
                    <button
                      type="button"
                      className="fb-bot-trigger fl-gem-sidekick"
                      onClick={handleBotButtonClick("gem")}
                      aria-label={zh ? "与宝石审计头像互动" : "Poke audit gem avatar"}
                    >
                      <RealBotAvatar
                        bot={V4_BOT_ROSTER.gem}
                        size={36}
                        state={approved ? "celebrate" : "listening"}
                        pokeKey={pokeCounts.gem}
                        pokeKind="spin"
                      />
                    </button>

                    <button
                      type="button"
                      className={`fl-approve-btn ${approved ? "is-approved" : ""}`}
                      onClick={handleToggleApproval}
                      aria-pressed={approved}
                    >
                      {approved
                        ? zh
                          ? "✓ 已放行并留痕"
                          : "✓ Approved & Logged"
                        : zh
                          ? "单次放行"
                          : "Approve Once"}
                    </button>
                  </div>
                </div>
              </article>

              {/* ── Slice C: 3-Way Parallel Lanes (Flame, Drop, Cloud) ── */}
              <article className="fl-slice st-3">
                <div className="fl-slice-kicker">
                  <span>{zh ? "C · 三路并行与密钥隔离" : "C · 3-WAY PARALLEL & KEY ISOLATION"}</span>
                  <span className="fl-slice-hint">{zh ? "各自独立上下文并发交付" : "Isolated parallel runs"}</span>
                </div>

                <div className="fl-lanes">
                  {lanes.map((lane, idx) => (
                    <div key={lane.key} className={`fl-lane fl-lane-stagger-${idx}`}>
                      <div className="fl-lane-who">
                        <button
                          type="button"
                          className="fb-bot-trigger"
                          onClick={handleBotButtonClick(lane.key)}
                          aria-label={zh ? `与 ${lane.roleName} 头像互动` : `Poke ${lane.roleName} avatar`}
                        >
                          <RealBotAvatar
                            bot={lane.bot}
                            size={36}
                            state="working"
                            pokeKey={pokeCounts[lane.key]}
                            pokeKind="bounce"
                          />
                        </button>

                        <div className="fl-lane-labels">
                          <span className="fl-lane-title">
                            {renderBrandIcon(lane.shortBrand)}
                            <span>
                              {lane.roleName} · {lane.shortBrand}
                            </span>
                          </span>
                          <span className="fl-lane-model">{lane.modelLabel}</span>
                        </div>
                      </div>

                      <div className="fl-lane-track" aria-hidden="true">
                        <span
                          className="fl-lane-fill"
                          style={{
                            width: `${lane.progress}%`,
                            background: lane.accent,
                            transitionDelay: `${lane.delayMs}ms`,
                          }}
                        />
                      </div>

                      <div className="fl-lane-metrics">
                        <span className="fl-lane-task">{zh ? lane.taskZh : lane.taskEn}</span>
                        <span className="fl-lane-time">{lane.duration}</span>
                      </div>
                    </div>
                  ))}
                </div>

                <p className="fl-iroh-foot">
                  <span className="fl-iroh-dot" aria-hidden="true" />
                  <span>
                    {zh
                      ? "Iroh E2EE P2P 直连 · 0600 密钥永不离机"
                      : "Iroh E2EE P2P Direct · 0600 Keys Never Leave Your Mac"}
                  </span>
                </p>
              </article>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
