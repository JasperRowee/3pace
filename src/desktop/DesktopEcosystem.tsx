import { useState } from "react";
import {
  Archive,
  BellRing,
  Check,
  Clock,
  Inbox,
  Play,
  PlugZap,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { LIVING_CAST, RealBotAvatar } from "../components/RealAvatars.tsx";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";

type MiniAppPhase = "draft" | "qa" | "live";

interface InboxCardItem {
  id: string;
  tagZh: string;
  tagEn: string;
  titleZh: string;
  titleEn: string;
  from: string;
}

const INITIAL_INBOX: readonly InboxCardItem[] = [
  {
    id: "mail-1",
    tagZh: "关键邮件",
    tagEn: "Priority Mail",
    titleZh: "企业法务已确认本地数据驻留条款 4.2",
    titleEn: "Legal confirmed Clause 4.2 local data residency",
    from: "legal@nova-partner.io",
  },
  {
    id: "invite-2",
    tagZh: "日程邀请",
    tagEn: "Invite",
    titleZh: "周四 15:00 · Nova Launch 发布前 15 分钟对齐",
    titleEn: "Thu 15:00 · Nova Launch 15-min pre-flight sync",
    from: "Mia · Calendar",
  },
  {
    id: "mini-3",
    tagZh: "小程序动态",
    tagEn: "MiniApp Ping",
    titleZh: "QA 看板第 7 项回归已绿，待切换上线态",
    titleEn: "QA checklist #7 passed—ready to flip Live status",
    from: "launch-board.html",
  },
];

interface BusConnector {
  id: string;
  name: string;
  scopeZh: string;
  scopeEn: string;
}

const BUS_CONNECTORS: readonly BusConnector[] = [
  { id: "github", name: "GitHub", scopeZh: "PR / Worktree / Checks", scopeEn: "PR / Worktree / Checks" },
  { id: "linear", name: "Linear", scopeZh: "Issue 双向同步", scopeEn: "Two-way Issue Sync" },
  { id: "mail", name: "Mail", scopeZh: "IMAP 降噪与草稿", scopeEn: "IMAP Triage & Drafts" },
  { id: "figma", name: "Figma", scopeZh: "设计变量与切片", scopeEn: "Tokens & Frame Slices" },
  { id: "slack", name: "Slack", scopeZh: "外部摘要转发", scopeEn: "Digest Relay" },
];

export function DesktopEcosystem({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const reveal = useReveal(0.12);

  const [miniPhase, setMiniPhase] = useState<MiniAppPhase>("qa");
  const [miniPoke, setMiniPoke] = useState(0);

  const [archivedIds, setArchivedIds] = useState<string[]>([]);

  const [connectedBus, setConnectedBus] = useState<string[]>(["github", "linear", "mail", "figma"]);

  const [cronRuns, setCronRuns] = useState(0);
  const [cronPulsing, setCronPulsing] = useState(false);

  const remainingInbox = INITIAL_INBOX.filter((item) => !archivedIds.includes(item.id));

  const handleSelectPhase = (next: MiniAppPhase) => {
    setMiniPhase(next);
    setMiniPoke((n) => n + 1);
  };

  const toggleBus = (id: string) => {
    setConnectedBus((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const triggerCron = () => {
    setCronRuns((n) => n + 1);
    setCronPulsing(true);
    window.setTimeout(() => setCronPulsing(false), 1400);
  };

  const phaseMeta: Record<MiniAppPhase, { zh: string; en: string; code: string }> = {
    draft: { zh: "草稿规划", en: "Drafting", code: '"draft_plan"' },
    qa: { zh: "QA 验收中", en: "QA Review", code: '"qa_verify"' },
    live: { zh: "已发布上线", en: "Shipped Live", code: '"shipped_live"' },
  };

  return (
    <section id="ecosystem" className="dk-band dk-eco-band">
      <div
        ref={reveal.ref}
        className={`dk-shell dk-reveal ${reveal.visible ? "is-in" : ""}`}
      >
        {/* Right-Aligned Editorial Opening — contrasts sharply with Act 03's dark monument */}
        <div className="dk-eco-head">
          <div className="dk-eco-head-note">
            <span className="dk-act-index tabular">ACT 04 / EXTENDED WORKSPACE</span>
            <p className="dk-eco-note-copy">
              {zh
                ? "不用在 4 个 Tab 里来回翻找——小程序、统一收件箱、外部软件总线与零 Token 定时巡检，全都在同一张工作台上自然呼吸。"
                : "No buried tabs—Team MiniApps, Unified Inbox, MCP software bus, and zero-token local cron live side-by-side on one canvas."}
            </p>
          </div>
          <h2 className="dk-eco-title">
            {zh ? (
              <>
                不止文档与代码，
                <br />
                把日常运转也接进本地。
              </>
            ) : (
              <>
                Beyond docs &amp; code—
                <br />
                bring daily operations home.
              </>
            )}
          </h2>
        </div>

        {/* Asymmetric 4-Piece Editorial Spread */}
        <div className="dk-spread">
          {/* Piece A (7 cols, Warm Paper): Team MiniApps */}
          <article className="dk-piece-a">
            <div className="dk-piece-a-top">
              <div className="dk-piece-ident">
                <RealBotAvatar
                  bot={LIVING_CAST.miniapp}
                  size={56}
                  state={miniPhase === "live" ? "celebrate" : "excited"}
                  pokeKey={miniPoke}
                  pokeKind="bounce"
                  followPointer
                />
                <div>
                  <span className="dk-piece-kicker">MINIAPPS · P2P STATE</span>
                  <h3 className="dk-piece-h3">
                    {zh ? "团队同源 HTML 小程序" : "Shared Team MiniApps"}
                  </h3>
                </div>
              </div>
              <code className="dk-code-pill">window.ThreePace.state</code>
            </div>

            <p className="dk-piece-copy">
              {zh
                ? "让 Agent 直接写一个团队专属看板或验收工具，原生读取共享状态，队友端 11ms P2P 同步且不抢鼠标焦点。"
                : "Let agents build custom HTML boards synced over P2P—every click updates teammates in 11ms without stealing focus."}
            </p>

            {/* Real Interactive MiniApp Stage */}
            <div className="dk-miniapp-board">
              <div className="dk-miniapp-bar tabular">
                <span>nova-launch-board.html</span>
                <span className="dk-miniapp-sync">
                  <span className="dk-live-dot" aria-hidden="true" />
                  <span>{zh ? "3 台 Mac 实时同步 · 11ms" : "3 Macs synced · 11ms"}</span>
                </span>
              </div>

              <div className="dk-miniapp-seg" role="radiogroup" aria-label={zh ? "发布状态切换" : "Release phase"}>
                {(["draft", "qa", "live"] as const).map((phase) => {
                  const active = miniPhase === phase;
                  return (
                    <button
                      key={phase}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => handleSelectPhase(phase)}
                      className={`dk-phase-btn ${active ? "is-active" : ""} ${phase === "live" && active ? "is-live" : ""}`}
                    >
                      {active && <Check size={13} />}
                      <span>{zh ? phaseMeta[phase].zh : phaseMeta[phase].en}</span>
                    </button>
                  );
                })}
              </div>

              <div className="dk-miniapp-code tabular">
                <span className="dk-miniapp-fn">ThreePace.state.set(</span>
                <span className="dk-miniapp-arg">&quot;releasePhase&quot;, {phaseMeta[miniPhase].code}</span>
                <span className="dk-miniapp-fn">)</span>
                <span className="dk-miniapp-ack">
                  → {zh ? "Alex / Mia 已收到" : "Synced to Alex & Mia"}
                </span>
              </div>
            </div>
          </article>

          {/* Piece B (5 cols, Obsidian Inverted Sculpture): Unified Inbox (148 -> 3) */}
          <article className="dk-piece-b">
            <div className="dk-piece-b-head">
              <div className="dk-piece-b-kicker">
                <Inbox size={13.5} />
                <span>{zh ? "统一收件箱 · 噪音过滤" : "UNIFIED INBOX · TRIAGE"}</span>
              </div>
              <div className="dk-inbox-counter tabular">
                <span className="dk-inbox-from">148</span>
                <span className="dk-inbox-arrow" aria-hidden="true">→</span>
                <span className={`dk-inbox-left ${remainingInbox.length === 0 ? "is-zero" : ""}`}>
                  {remainingInbox.length}
                </span>
              </div>
            </div>

            <p className="dk-piece-b-desc">
              {zh
                ? "过滤 148 条外部噪音，只留下真正需要你拍板的邮件、日程与小程序动态。"
                : "Filtered 148 noisy alerts—pinning only the decisions that need your eyes."}
            </p>

            <div className="dk-inbox-list">
              {remainingInbox.length > 0 ? (
                remainingInbox.map((item) => (
                  <div key={item.id} className="dk-inbox-item">
                    <div className="dk-inbox-item-copy">
                      <div className="dk-inbox-item-top">
                        <span className="dk-inbox-tag">{zh ? item.tagZh : item.tagEn}</span>
                        <span className="dk-inbox-from-who">{item.from}</span>
                      </div>
                      <div className="dk-inbox-item-title">
                        {zh ? item.titleZh : item.titleEn}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setArchivedIds((prev) => [...prev, item.id])}
                      className="dk-archive-btn"
                    >
                      <Archive size={12.5} />
                      <span>{zh ? "确认归档" : "Archive"}</span>
                    </button>
                  </div>
                ))
              ) : (
                <div className="dk-inbox-zero">
                  <Sparkles size={18} />
                  <div>
                    <strong>{zh ? "收件箱已清零 · Inbox Zero" : "Inbox Zero Achieved"}</strong>
                    <p>
                      {zh
                        ? "全部 3 条关键拍板均已归档，工作流保持安静。"
                        : "All 3 key decisions archived—your desk stays quiet."}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setArchivedIds([])}
                    className="dk-inbox-reset"
                  >
                    <RotateCcw size={12.5} />
                    <span>{zh ? "恢复示例" : "Reset"}</span>
                  </button>
                </div>
              )}
            </div>
          </article>

          {/* Piece C (Full-Width 12 cols, Horizontal Breathing Bar): MCP & Composio Software Bus */}
          <article className="dk-piece-c">
            <div className="dk-bus-left">
              <RealBotAvatar bot={LIVING_CAST.connector} size={46} state="working" followPointer />
              <div>
                <div className="dk-piece-kicker">
                  <PlugZap size={12.5} />
                  <span>MCP &amp; COMPOSIO BUS</span>
                </div>
                <h3 className="dk-bus-h3">
                  {zh ? "软件连接总线 · 全程 ACL 审计" : "Software Bus · Full ACL Audit"}
                </h3>
              </div>
            </div>

            <div className="dk-bus-switches" role="group" aria-label={zh ? "外部软件开关" : "Connected Apps"}>
              {BUS_CONNECTORS.map((conn) => {
                const on = connectedBus.includes(conn.id);
                return (
                  <button
                    key={conn.id}
                    type="button"
                    role="switch"
                    aria-checked={on}
                    onClick={() => toggleBus(conn.id)}
                    className={`dk-bus-pill ${on ? "is-on" : ""}`}
                  >
                    <span className="dk-bus-dot" aria-hidden="true" />
                    <span className="dk-bus-name">{conn.name}</span>
                    <span className="dk-bus-scope">{zh ? conn.scopeZh : conn.scopeEn}</span>
                  </button>
                );
              })}
            </div>

            <div className="dk-bus-count tabular">
              <strong>{connectedBus.length} / {BUS_CONNECTORS.length}</strong>
              <span>{zh ? "已接通" : "Connected"}</span>
            </div>
          </article>

          {/* Piece D (Asymmetric 4:8 Offset): Quiet Note + Floating Plan Dock & Local Cron */}
          <div className="dk-piece-d-note">
            <span className="dk-piece-kicker">ZERO-TOKEN DETERMINISM</span>
            <p>
              {zh
                ? "常规巡检与定时提醒不该消耗昂贵推理额度。3pace 把本地 Cron 脚本、确定性检查与 0 Token 通知原生焊进底部计划坞。"
                : "Routine checks shouldn't burn inference tokens. Local cron scripts and 0-token digests run deterministically from your floating plan dock."}
            </p>
          </div>

          <article className={`dk-piece-d-dock ${cronPulsing ? "is-pulsing" : ""}`}>
            <div className="dk-dock-head">
              <div className="dk-piece-ident">
                <RealBotAvatar
                  bot={LIVING_CAST.routine}
                  size={48}
                  state={cronPulsing ? "celebrate" : "idle"}
                  pokeKey={cronRuns}
                  pokeKind="bounce"
                  followPointer
                />
                <div>
                  <div className="dk-piece-kicker">
                    <Clock size={12.5} />
                    <span>FLOATING PLAN DOCK × LOCAL CRON</span>
                  </div>
                  <h3 className="dk-piece-h3">
                    {zh ? "每日 09:00 本地巡检 · 0 Token 静默日报" : "09:00 Local Cron · 0-Token Silent Digest"}
                  </h3>
                </div>
              </div>

              <button type="button" onClick={triggerCron} className="dk-cron-btn">
                <Play size={13} fill="currentColor" />
                <span>{zh ? "试跑一次" : "Run Now"}</span>
              </button>
            </div>

            <div className="dk-dock-strip tabular">
              <div className="dk-dock-cron-spec">
                <code>0 9 * * 1-5</code>
                <span>Asia/Shanghai</span>
                <span>·</span>
                <span>{zh ? "检查托管仓快照 + CI 绿灯 + 待审批项" : "Audit vault snapshots + CI + pending approvals"}</span>
              </div>

              <div className={`dk-dock-pulse ${cronRuns > 0 ? "is-live" : ""}`}>
                <BellRing size={13.5} />
                <span>
                  {cronRuns > 0
                    ? zh
                      ? `第 ${cronRuns} 次静默日报已送达 · 消耗 0 Token · 全部指标正常`
                      : `Silent digest #${cronRuns} delivered · 0 Tokens used · All green`
                    : zh
                      ? "上次推送：今日 09:00 · 消耗 0 Token"
                      : "Last run: Today 09:00 · 0 Tokens used"}
                </span>
              </div>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
