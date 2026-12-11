import { useState } from "react";
import { Check, Clock3, Play, RotateCcw } from "lucide-react";
import { LIVING_CAST, RealBotAvatar } from "../components/RealAvatars.tsx";
import type { Lang } from "../i18n/useLang.ts";

interface MobileEcosystemProps {
  lang: Lang;
}

type MiniAppStage = "draft" | "qa" | "live";

interface InboxItem {
  id: string;
  tagZh: string;
  tagEn: string;
  textZh: string;
  textEn: string;
}

const INITIAL_INBOX: readonly InboxItem[] = [
  {
    id: "mail",
    tagZh: "邮件 · 仅保留需拍板",
    tagEn: "Mail · Decision Needed",
    textZh: "Apple TestFlight 审核通道已就绪，确认是否今晚推送 Build 24",
    textEn: "TestFlight review lane ready—confirm tonight's Build 24 push",
  },
  {
    id: "invite",
    tagZh: "群组邀请 · Iroh E2EE",
    tagEn: "Room Invite · Iroh E2EE",
    textZh: "Mia 邀请你加入 #Nova-Launch 协同白板（3 位成员）",
    textEn: "Mia invited you to #Nova-Launch board (3 peers)",
  },
  {
    id: "miniapp",
    tagZh: "团队小程序 · 状态变更",
    tagEn: "MiniApp · State Update",
    textZh: "QA 检查单 12/12 全部通过，等待最终签核发布",
    textEn: "QA checklist 12/12 green—ready for final launch sign-off",
  },
];

const MCP_APPS = ["GitHub", "Linear", "Mail", "Figma", "Slack", "Custom MCP"] as const;

export function MobileEcosystem({ lang }: MobileEcosystemProps) {
  const zh = lang === "zh";
  const [stage, setStage] = useState<MiniAppStage>("qa");
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [connectedApps, setConnectedApps] = useState<string[]>([
    "GitHub",
    "Linear",
    "Mail",
    "Figma",
  ]);
  const [cronRuns, setCronRuns] = useState(0);

  const visibleInbox = INITIAL_INBOX.filter((item) => !dismissedIds.includes(item.id));

  const toggleApp = (app: string) => {
    setConnectedApps((prev) =>
      prev.includes(app) ? prev.filter((x) => x !== app) : [...prev, app],
    );
  };

  return (
    <section id="ecosystem" className="mb-section">
      <div className="mb-act-head">
        <div className="mb-act-meta">
          <span className="mb-act-dot" aria-hidden="true" />
          <span>04 · {zh ? "无边界多元生态" : "EXTENDED ECOSYSTEM"}</span>
        </div>
        <h2 className="mb-act-title">
          {zh ? "不止聊天与文档，" : "Beyond chat & docs."}
          <br />
          <span className="mb-act-title-dim">
            {zh ? "整个工作流触手可及。" : "Your whole stack, unified."}
          </span>
        </h2>
      </div>

      <div className="mb-eco-stack">
        {/* 1. Pinned Warm Paper Interactive Card · Team MiniApps */}
        <article className="mb-eco-warm">
          <div className="mb-eco-head">
            <div>
              <h3 className="mb-eco-h3">{zh ? "团队小程序" : "Team MiniApps"}</h3>
              <p className="mb-eco-p">
                {zh
                  ? "同源 HTML 小程序直连 P2P 状态，人与 AI 同屏改看板。"
                  : "Shared HTML MiniApps synced over P2P—humans & AI share state."}
              </p>
            </div>
            <RealBotAvatar
              bot={LIVING_CAST.miniapp}
              size={48}
              state={stage === "live" ? "celebrate" : "happy"}
              playing
              followPointer={false}
              interactive={false}
            />
          </div>

          <div className="mb-miniapp-states" role="group" aria-label={zh ? "小程序看板状态" : "MiniApp stage"}>
            {(
              [
                { id: "draft", zh: "草稿规划", en: "Drafting" },
                { id: "qa", zh: "QA 验收中", en: "In QA" },
                { id: "live", zh: "已发布上线", en: "Shipped" },
              ] as const
            ).map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setStage(s.id)}
                aria-pressed={stage === s.id}
                className={`mb-miniapp-btn mb-tap ${stage === s.id ? "is-active" : ""}`}
              >
                {zh ? s.zh : s.en}
              </button>
            ))}
          </div>

          <div className="mb-miniapp-sync mb-tabular">
            <span className="mb-mono" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
              state → {stage}
            </span>
            <span style={{ color: "#15803d", fontWeight: 660, fontSize: 12, whiteSpace: "nowrap" }}>
              {zh ? "● P2P 已同步 3/3" : "● P2P synced 3/3"}
            </span>
          </div>
        </article>

        {/* 2. High-Contrast Deep Ink Inverted Card · Unified Inbox (148 -> 3) */}
        <article className="mb-eco-ink">
          <div className="mb-eco-head" style={{ marginBottom: 4 }}>
            <div>
              <h3 className="mb-eco-h3" style={{ color: "#FFFFFF" }}>
                {zh ? "统一收件箱降噪" : "Unified Inbox Triage"}
              </h3>
              <p className="mb-eco-p" style={{ color: "rgba(255,255,255,0.68)" }}>
                {zh
                  ? "自动过滤 145 条噪音，只留需要你单手拍板的关键事。"
                  : "145 noisy alerts silenced—only real decisions surface."}
              </p>
            </div>
            <span className="mb-inbox-count mb-tabular">
              148 → {visibleInbox.length}
            </span>
          </div>

          {visibleInbox.length > 0 ? (
            <div className="mb-inbox-list">
              {visibleInbox.map((item) => (
                <div key={item.id} className="mb-inbox-row">
                  <div className="mb-inbox-text">
                    <div className="mb-inbox-k">{zh ? item.tagZh : item.tagEn}</div>
                    <div className="mb-inbox-v">{zh ? item.textZh : item.textEn}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDismissedIds((prev) => [...prev, item.id])}
                    className="mb-inbox-ack mb-tap"
                  >
                    {zh ? "确认" : "Ack"}
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div
              style={{
                marginTop: 14,
                padding: "16px 14px",
                borderRadius: 16,
                background: "rgba(22, 163, 74, 0.16)",
                border: "0.5px solid rgba(74, 222, 128, 0.36)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
              }}
            >
              <span style={{ fontSize: 14.5, fontWeight: 650, color: "#86efac" }}>
                <Check size={15} style={{ verticalAlign: "-2px", marginRight: 6 }} />
                {zh ? "全部归档清空 · Inbox Zero" : "All clear · Inbox Zero"}
              </span>
              <button
                type="button"
                onClick={() => setDismissedIds([])}
                className="mb-dark-pill-btn mb-tap"
              >
                <RotateCcw size={13} />
                <span>{zh ? "重置" : "Reset"}</span>
              </button>
            </div>
          )}
        </article>

        {/* 3. Free-Wrapping Large Pill Wall · MCP & Composio Connectors */}
        <div className="mb-eco-wall">
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
            <h3 className="mb-eco-h3">{zh ? "MCP & 软件连接" : "MCP & App Bridge"}</h3>
            <span className="mb-tabular" style={{ fontSize: 13, fontWeight: 660, color: "#15803d" }}>
              {connectedApps.length}/{MCP_APPS.length} {zh ? "已接通" : "linked"}
            </span>
          </div>
          <p className="mb-eco-p">
            {zh
              ? "点按胶囊即刻接通或断开外部工具，全程走本地 ACL 审计。"
              : "Tap any pill to toggle live MCP & Composio tools under local ACL."}
          </p>

          <div className="mb-mcp-pills">
            {MCP_APPS.map((app) => {
              const on = connectedApps.includes(app);
              return (
                <button
                  key={app}
                  type="button"
                  onClick={() => toggleApp(app)}
                  aria-pressed={on}
                  className={`mb-mcp-pill mb-tap ${on ? "is-on" : ""}`}
                >
                  <span className="mb-mcp-dot" aria-hidden="true" />
                  <span>{app}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 4. Lightweight Cron Execution Strip · 0-Token Silent Notice */}
        <div className="mb-cron-bar">
          <div className="mb-cron-copy">
            <div className="mb-cron-title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Clock3 size={15} />
              <span>{zh ? "Cron 定时巡检 · 0 Token 通知" : "Local Cron · 0-Token Digest"}</span>
            </div>
            <div className="mb-cron-sub mb-tabular">
              {cronRuns > 0
                ? zh
                  ? `刚刚完成第 ${cronRuns} 次静默巡检 · 消耗 0 Token · 已推送到手机`
                  : `Run #${cronRuns} complete · 0 tokens used · pushed to iPhone`
                : zh
                  ? "每日 09:00 本地时区静默巡检代码与 PR，无异常零打扰"
                  : "09:00 local audit across repos & PRs—quiet unless action is needed"}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setCronRuns((n) => n + 1)}
            className={`mb-mini-btn mb-tap ${cronRuns > 0 ? "is-green" : "is-solid"}`}
            style={{ flexShrink: 0 }}
          >
            <Play size={13} />
            <span>{zh ? "试跑一次" : "Test Run"}</span>
          </button>
        </div>
      </div>
    </section>
  );
}
