import "../styles/redesign.css";
import { useState } from "react";
import { Bell, Blocks, CalendarClock, Check, Plug, Sparkles } from "lucide-react";
import { useIsMobile } from "../hooks/useIsMobile.ts";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";
import { LIVING_CAST, RealBotAvatar, type LivingCastKey } from "./RealAvatars.tsx";

type EcoTab = "miniapps" | "connectors" | "inbox" | "routines";

export function EcosystemBand({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const isMobile = useIsMobile(768);
  const reveal = useReveal(0.12);

  const [tab, setTab] = useState<EcoTab>("miniapps");
  const [miniAppStatus, setMiniAppStatus] = useState<"draft" | "qa" | "shipped">("qa");
  const [connectedApps, setConnectedApps] = useState<Record<string, boolean>>({
    github: true,
    linear: true,
    mail: true,
    figma: true,
    slack: false,
  });
  const [inboxCleared, setInboxCleared] = useState<Record<string, boolean>>({});
  const [routineRan, setRoutineRan] = useState(false);
  const [pokeTick, setPokeTick] = useState(0);

  const toggleApp = (id: string) => {
    setConnectedApps((prev) => ({ ...prev, [id]: !prev[id] }));
    setPokeTick((n) => n + 1);
  };

  const tabs: readonly {
    id: EcoTab;
    num: string;
    titleZh: string;
    titleEn: string;
    subZh: string;
    subEn: string;
    castKey: LivingCastKey;
  }[] = [
    {
      id: "miniapps",
      num: "04 / A",
      titleZh: "小程序与 AI 深度集成",
      titleEn: "MiniApps × AI",
      subZh: "window.ThreePace P2P 状态 + DOM 操控",
      subEn: "P2P synced SDK + direct DOM control",
      castKey: "miniapp",
    },
    {
      id: "connectors",
      num: "04 / B",
      titleZh: "连接多个软件",
      titleEn: "Connected Apps & MCP",
      subZh: "Composio + MCP Server 统一接入",
      subEn: "Composio + MCP Server unified bus",
      castKey: "connector",
    },
    {
      id: "inbox",
      num: "04 / C",
      titleZh: "收件箱与邮件提醒",
      titleEn: "Inbox & Mail Triage",
      subZh: "邀请 / 共享动态 / 邮件与心跳降噪",
      subEn: "Invites, docs, mail & 94% denoising",
      castKey: "inbox",
    },
    {
      id: "routines",
      num: "04 / D",
      titleZh: "计划管理与定时任务",
      titleEn: "Plans & Cron Routines",
      subZh: "悬浮任务坞 + Cron/Webhook + 0 Token 通知",
      subEn: "Task dock + Cron/Webhook + 0-token alerts",
      castKey: "routine",
    },
  ];

  const activeMeta = tabs.find((t) => t.id === tab) ?? tabs[0]!;

  const appsList = [
    { id: "github", name: "GitHub", subZh: "PR 审查、Release 与 Issue 同步", subEn: "PR review, releases & issues" },
    { id: "linear", name: "Linear", subZh: "迭代 Ticket 与状态双向联动", subEn: "Sprint tickets & status sync" },
    { id: "mail", name: "Mail / IMAP", subZh: "关键邮件摘要入收件箱与待办", subEn: "Key mail summaries into Inbox" },
    { id: "figma", name: "Figma / MCP", subZh: "读取设计稿变量与组件规范", subEn: "Read design tokens & specs via MCP" },
    { id: "slack", name: "Slack / Telegram", subZh: "外部群消息降噪汇总与结果投递", subEn: "Denoise pings & post routine results" },
  ];

  const inboxItems = [
    {
      id: "mail-1",
      tag: zh ? "邮件提醒" : "MAIL",
      titleZh: "Apple App Store Connect · TestFlight Build 48 已过审",
      titleEn: "App Store Connect · TestFlight Build 48 approved",
      subZh: "从 148 条未读邮件与渠道噪音中置顶 · 2 分钟前",
      subEn: "Surfaced from 148 noisy pings · 2m ago",
    },
    {
      id: "doc-1",
      tag: "NEEDS YOU",
      titleZh: "Mia 邀请你加入项目「Nova Launch」并等待共享写入授权",
      titleEn: "Mia invited you to Nova Launch & requested write ACL",
      subZh: "通过 Iroh P2P 端到端直达 · 点击即刻处理",
      subEn: "Delivered via Iroh P2P · one-tap action",
    },
    {
      id: "app-1",
      tag: "MINIAPP",
      titleZh: "团队发布看板 MiniApp 状态已更新为「QA 验收中」",
      titleEn: "Team Release Board MiniApp moved to QA Review",
      subZh: "window.ThreePace.state 已同步至 3 位在线成员",
      subEn: "window.ThreePace.state synced to 3 online peers",
    },
  ];

  return (
    <section
      id="ecosystem"
      className="r-band"
      aria-label={zh ? "小程序、外部软件连接、收件箱与定时计划" : "MiniApps, Connectors, Inbox & Routines"}
    >
      <div className="container">
        <div ref={reveal.ref} className={`choreo-group ${reveal.visible ? "is-in" : ""}`}>
          <p className="r-eyebrow st-1">
            <span className="r-eyebrow-num">04</span>
            <span aria-hidden="true">·</span>
            <span>
              {zh
                ? "小程序 · 软件连接 · 收件箱与邮件 · 计划与定时任务"
                : "MINIAPPS · CONNECTORS · INBOX · PLANS & ROUTINES"}
            </span>
          </p>

          <h2 className="r-h2 st-2">
            {zh ? (
              <>
                不止于聊天和编辑，
                <br />
                把团队常用的一切收进一张工作台。
              </>
            ) : (
              <>
                Beyond chat and editors—
                <br />
                your entire team ecosystem in one desk.
              </>
            )}
          </h2>

          <p className="r-lead st-3">
            {zh
              ? "在项目里直接构建 P2P 同步的团队小程序、通过 MCP 与 Composio 接通外部软件、用统一收件箱滤除邮件与消息噪音，并交给 Cron 定时任务与悬浮计划坞自动推进。"
              : "Build P2P-synced Team MiniApps, connect external tools via MCP & Composio, filter mail & invites in one Inbox, and automate follow-ups with Cron routines and floating task docks."}
          </p>
        </div>

        {/* 4-Way Hairline Switcher */}
        <div className="r-tab-rail" role="tablist" aria-label={zh ? "切换延伸工作台能力" : "Switch workspace capabilities"}>
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`r-tab-btn ${tab === t.id ? "is-active" : ""}`}
              onClick={() => {
                setTab(t.id);
                setPokeTick((n) => n + 1);
              }}
            >
              <span className="r-tab-num">{t.num}</span>
              <span className="r-tab-title">{zh ? t.titleZh : t.titleEn}</span>
              <span className="r-tab-sub">{zh ? t.subZh : t.subEn}</span>
            </button>
          ))}
        </div>

        <div className="eco-stage">
          {/* Left Focused Interactive Slice */}
          <div role="tabpanel">
            {tab === "miniapps" && (
              <div>
                <div className="ws-slice-head">
                  <span className="ws-file-crumb">
                    <Blocks size={15} />
                    <span>/api/mini-apps/release-board/render</span>
                  </span>
                  <span className="ws-slice-meta tabular">window.ThreePace.state · Iroh P2P</span>
                </div>

                <div style={{ padding: "18px 0", borderBottom: "0.5px solid var(--r-line)" }}>
                  <div style={{ fontSize: 13, fontFamily: "var(--font-mono)", color: "var(--r-ink-3)", marginBottom: 10 }}>
                    {zh ? "点击切换团队共享状态（实时 P2P 同步给房间内所有成员）：" : "Toggle shared team state (synced live over Iroh P2P):"}
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {(
                      [
                        ["draft", zh ? "草稿规划" : "Drafting"],
                        ["qa", zh ? "QA 验收中" : "In QA"],
                        ["shipped", zh ? "已发布上线" : "Shipped"],
                      ] as const
                    ).map(([st, lbl]) => (
                      <button
                        key={st}
                        type="button"
                        className={`r-pill ${miniAppStatus === st ? (st === "shipped" ? "is-approved" : "is-active") : ""}`}
                        onClick={() => {
                          setMiniAppStatus(st);
                          setPokeTick((n) => n + 1);
                        }}
                      >
                        {miniAppStatus === st && <Check size={13} />}
                        <span>{lbl}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="eco-list">
                  <div className="eco-row">
                    <div className="eco-row-main">
                      <div className="eco-row-title">{zh ? "同源 HTML 小程序 + 自动注入 SDK" : "Same-Origin HTML + Auto-Injected SDK"}</div>
                      <div className="eco-row-sub">
                        {zh
                          ? "无需搭私有服务器或依赖浏览器 IndexedDB，通过 state.patch / subscribe 天然共享与继承项目权限。"
                          : "Zero private servers or browser-only storage—inherits project ACLs and real-time P2P state sync."}
                      </div>
                    </div>
                  </div>
                  <div className="eco-row">
                    <div className="eco-row-main">
                      <div className="eco-row-title">{zh ? "网页独立 Partition + AI 直接读控 DOM" : "Isolated Web Partitions + Direct AI DOM Control"}</div>
                      <div className="eco-row-sub">
                        {zh
                          ? "外部网页应用独立会话隔离；AI 通过 miniapp_read_page / miniapp_action 直接操控页面，绝不抢占你的鼠标。"
                          : "Separate cookie partitions for web apps; AI inspects and drives the DOM cleanly without hijacking your cursor."}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {tab === "connectors" && (
              <div>
                <div className="ws-slice-head">
                  <span className="ws-file-crumb">
                    <Plug size={15} />
                    <span>{zh ? "Composio & MCP Server 连接池" : "Composio & MCP Server Pool"}</span>
                  </span>
                  <span className="ws-slice-meta tabular">
                    {Object.values(connectedApps).filter(Boolean).length}/5 {zh ? "已连接" : "connected"}
                  </span>
                </div>

                <div className="eco-list">
                  {appsList.map((app) => {
                    const on = Boolean(connectedApps[app.id]);
                    return (
                      <div key={app.id} className="eco-row">
                        <div className="eco-row-main">
                          <div className="eco-row-title">{app.name}</div>
                          <div className="eco-row-sub">{zh ? app.subZh : app.subEn}</div>
                        </div>
                        <button
                          type="button"
                          className={`r-pill ${on ? "is-active" : ""}`}
                          aria-pressed={on}
                          onClick={() => toggleApp(app.id)}
                        >
                          {on ? (zh ? "已接通" : "Connected") : zh ? "点击接入" : "Connect"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {tab === "inbox" && (
              <div>
                <div className="ws-slice-head">
                  <span className="ws-file-crumb">
                    <Bell size={15} />
                    <span>{zh ? "统一收件箱 · 94% 降噪" : "Unified Inbox · 94% Denoised"}</span>
                  </span>
                  <span className="ws-slice-meta tabular">148 → 3</span>
                </div>

                <div className="eco-list">
                  {inboxItems.map((item) => {
                    const done = Boolean(inboxCleared[item.id]);
                    return (
                      <div key={item.id} className="eco-row" style={{ opacity: done ? 0.5 : 1 }}>
                        <div className="eco-row-main">
                          <div className="eco-row-title">
                            <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--r-ink-3)", marginRight: 8 }}>
                              [{item.tag}]
                            </span>
                            {zh ? item.titleZh : item.titleEn}
                          </div>
                          <div className="eco-row-sub">{zh ? item.subZh : item.subEn}</div>
                        </div>
                        <button
                          type="button"
                          className={`r-pill ${done ? "is-approved" : ""}`}
                          onClick={() => setInboxCleared((prev) => ({ ...prev, [item.id]: !done }))}
                        >
                          {done ? (zh ? "✓ 已处理" : "✓ Done") : zh ? "确认" : "Ack"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {tab === "routines" && (
              <div>
                <div className="ws-slice-head">
                  <span className="ws-file-crumb">
                    <CalendarClock size={15} />
                    <span>{zh ? "悬浮计划坞 + Cron 定时任务" : "Floating Task Dock + Cron Routines"}</span>
                  </span>
                  <span className="ws-slice-meta tabular">0 9 * * 1-5 · Asia/Shanghai</span>
                </div>

                <div className="eco-list">
                  <div className="eco-row">
                    <div className="eco-row-main">
                      <div className="eco-row-title">{zh ? "每日 09:00 项目健康巡检（Cron + 本地时区）" : "Daily 09:00 Project Audit (Local Cron)"}</div>
                      <div className="eco-row-sub">
                        {zh ? "自动核对托管文档变更与单测状态，结果直投群聊或 Telegram。" : "Checks hosted doc diffs & test runs; posts digest to room or Telegram."}
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`r-pill ${routineRan ? "is-approved" : "is-primary"}`}
                      onClick={() => {
                        setRoutineRan((v) => !v);
                        setPokeTick((n) => n + 1);
                      }}
                    >
                      <Sparkles size={13} />
                      <span>{routineRan ? (zh ? "✓ 已投递静默简报" : "✓ Digest Sent") : zh ? "试跑一次" : "Run Now"}</span>
                    </button>
                  </div>

                  <div className="eco-row">
                    <div className="eco-row-main">
                      <div className="eco-row-title">{zh ? "0 Token 静默通知器 + 被动事件唤醒" : "0-Token Silent Notifier & Passive Wakeups"}</div>
                      <div className="eco-row-sub">
                        {zh
                          ? "脚本与 Webhook 推送通知绝不误唤醒 Bot 烧额度；支持等待队友完成、文件变更或定时被动唤醒。"
                          : "Scripts & webhooks post status feeds at zero AI cost; schedule zero-token wakeups on file change or bot completion."}
                      </div>
                    </div>
                  </div>

                  <div className="eco-row">
                    <div className="eco-row-main">
                      <div className="eco-row-title">{zh ? "右上可拖拽悬浮任务与拍板坞（FloatingTaskDock）" : "Draggable Floating Task & Approval Dock"}</div>
                      <div className="eco-row-sub">
                        {zh
                          ? "把正在推进的多阶段计划与待拍板项收在角落，不挤压主对话与编辑画布。"
                          : "Keeps multi-step plans and pending sign-offs neatly tucked away without crowding your canvas."}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Right Companion Column */}
          <aside className="ws-aside">
            <div className="ws-aside-actors">
              <RealBotAvatar
                bot={LIVING_CAST[activeMeta.castKey]}
                size={isMobile ? 42 : 48}
                state={routineRan || miniAppStatus === "shipped" ? "celebrate" : "idle"}
                playing={true}
                pokeKey={pokeTick}
              />
            </div>

            <h3 className="ws-aside-heading">
              {zh ? activeMeta.titleZh : activeMeta.titleEn}
            </h3>

            <p className="ws-aside-copy">
              {tab === "miniapps"
                ? zh
                  ? "团队再也不用互相发私网 localhost 链接——AI 直接在项目里生成 HTML 小程序，打开即同源运行、状态实时 P2P 同步，并能直接驱动页面元素完成自动化操作。"
                  : "Stop sharing dead localhost links—AI builds same-origin HTML MiniApps right inside your project with automatic P2P state sync and safe DOM automation."
                : tab === "connectors"
                  ? zh
                    ? "通过 Composio 与标准 MCP Server 把代码库、任务系统、设计工具与邮箱接入同一套权限体系，AI 调用外部软件同样受写前护栏约束。"
                    : "Connect repos, issue trackers, design tools, and mail via Composio & MCP under one unified permission model."
                  : tab === "inbox"
                    ? zh
                      ? "把分散在邮箱、好友邀请、项目动态与待审批卡片里的事项收口到一个冷静的收件箱，AI 先帮你降噪，只留需要你拍板的几条。"
                      : "Pulls mail alerts, invitations, shared doc activity, and approval requests into one calm Inbox—denoised before it reaches you."
                    : zh
                      ? "计划管理、定时任务与事件唤醒原生内置：该定时巡检的按本地时区跑，该等队友或构建结束的零 Token 挂起，该静默汇报的绝不乱烧模型额度。"
                      : "Native plans, Cron routines, and passive wakeups: local-timezone schedules, zero-token waiting, and silent feeds that never waste tokens."}
            </p>
          </aside>
        </div>
      </div>
    </section>
  );
}
