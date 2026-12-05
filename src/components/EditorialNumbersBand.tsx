import { useState } from "react";
import type { Lang } from "../i18n/useLang.ts";
import { useReveal } from "../hooks/useReveal.ts";

/**
 * Monumental Editorial Metrics + Kinetic Marquee + 4-Row Swiss Hairline Index.
 * Transparent background — zero seams, crisp staggered choreography on every row.
 */
export function EditorialNumbersBand({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const revealMetrics = useReveal(0.2);
  const revealIndex = useReveal(0.16);
  const [hoveredRow, setHoveredRow] = useState<number | null>(null);

  const metrics = [
    {
      figure: "95%+",
      label: zh ? "前缀缓存命中率" : "Prefix Cache Hit Rate",
      note: zh ? "自动分离静态系统提示与动态上下文，多轮群聊大幅省费" : "Auto-splits static & live context so long sessions stay fast and cheap",
    },
    {
      figure: "$0",
      label: zh ? "3pace 中间商抽成" : "Middleman Markup",
      note: zh ? "直接接入你已有的 Claude、ChatGPT、Gemini 与本机 Ollama" : "Bring your own Claude, ChatGPT, Gemini, or local MLX/Ollama accounts",
    },
    {
      figure: "100%",
      label: zh ? "数据与密钥留在本地" : "Local On-Disk Ownership",
      note: zh ? "聊天记录、Diff 与审计日志全存 ~/.3pace，断网照样可查" : "Chats, diffs, and audit logs live in ~/.3pace SQLite—searchable offline",
    },
  ];

  const marqueeItems = zh
    ? [
        "自定义多模型工作流",
        "对话即时生成 MiniApp",
        "定时计划与主动提醒",
        "跨厂商订阅用量透明",
        "全操作本地审计留痕",
        "局域网 & Tailnet 零配置直连",
      ]
    : [
        "Custom Multi-Model Workflows",
        "Inline Generated MiniApps",
        "Scheduled Routines & Reminders",
        "Unified Subscription Telemetry",
        "Complete Local Audit Trail",
        "Zero-Config LAN & Tailnet P2P",
      ];

  const indexRows = [
    {
      num: "01",
      title: zh ? "自定义工作流" : "Custom Workflows",
      tag: zh ? "多步编排" : "Pipelines",
      desc: zh
        ? "把起草、交叉审查、安全校验与发版封装成一条可复用流水线，一键触发多个模型自动接力。"
        : "Chain drafting, peer review, security audit, and release steps into one reusable multi-model pipeline.",
    },
    {
      num: "02",
      title: zh ? "小程序与自动化" : "MiniApps & Automation",
      tag: zh ? "对话即工具" : "Live Widgets",
      desc: zh
        ? "不止输出纯文本——Agent 可在对话内直接生成可点击、可运行脚本的交互式 MiniApp 看板与小工具。"
        : "Go beyond markdown walls—agents generate live interactive MiniApp dashboards and tools right inside your workspace.",
    },
    {
      num: "03",
      title: zh ? "计划与主动提醒" : "Plans & Smart Reminders",
      tag: zh ? "定时巡检" : "Routines",
      desc: zh
        ? "绑定每日 PR 巡检、依赖漏洞扫描或周五研发周报，到点自动在本地运行并将结论推送至 Mac 与 iPhone。"
        : "Schedule daily PR checks, dependency audits, or weekly digests that run locally and notify both Mac and iPhone.",
    },
    {
      num: "04",
      title: zh ? "统一订阅与本地存储" : "Unified Billing & Local Vault",
      tag: "~/.3pace",
      desc: zh
        ? "在一个面板掌握 Claude Max、ChatGPT Pro、Gemini API 与本机模型的配额、延迟和缓存省费，全部数据落盘本机。"
        : "Track quotas, latency, and cache savings across every provider in one transparent view—with every byte saved locally.",
    },
  ];

  return (
    <>
      <section id="subscriptions" className="metrics-section is-seamless">
        <div ref={revealMetrics.ref} className={`container choreo-group ${revealMetrics.visible ? "is-in" : ""}`}>
          <div className="metrics-row">
            {metrics.map((m, idx) => (
              <div key={m.figure} className={`metric-col ${idx === 0 ? "st-1" : idx === 1 ? "st-2" : "st-3"}`}>
                <div className="metric-figure tabular">{m.figure}</div>
                <div className="metric-label">{m.label}</div>
                <p className="metric-note">{m.note}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <div className="marquee-band is-seamless" aria-hidden="true">
        <div className="marquee-track">
          {[...marqueeItems, ...marqueeItems].map((item, i) => (
            <span key={`${item}-${i}`} className="marquee-item">
              <span>{item}</span>
              <span className="marquee-sep">·</span>
            </span>
          ))}
        </div>
      </div>

      <section id="workflows" className="index-section is-seamless">
        <div ref={revealIndex.ref} className={`container choreo-group ${revealIndex.visible ? "is-in" : ""}`}>
          <div className="editorial-top-row" style={{ marginBottom: 44 }}>
            <div>
              <div className="editorial-kicker st-1">
                {zh ? "05 · 自动化与全栈能力" : "05 · AUTOMATION & ARCHITECTURE"}
              </div>
              <h2 className="chapter-title st-2">
                {zh ? (
                  <>
                    把聊天之外的一切，
                    <br />
                    也沉淀为顺手的系统能力。
                  </>
                ) : (
                  <>
                    Everything beyond chat,
                    <br />
                    built natively into one system.
                  </>
                )}
              </h2>
            </div>
            <p className="chapter-lead st-3">
              {zh
                ? "从编排工作流、生成小程序、定时巡检，到管理每一笔模型订阅——无需拼凑十几个零散插件，开箱即用。"
                : "Workflows, MiniApps, scheduled routines, and unified billing—engineered together instead of stitched from a dozen fragile plugins."}
            </p>
          </div>

          <div className="swiss-index-list">
            {indexRows.map((row, idx) => (
              <div
                key={row.num}
                className={`swiss-index-row ${idx === 0 ? "st-3" : idx === 1 ? "st-4" : idx === 2 ? "st-5" : "st-6"} ${hoveredRow === idx ? "is-hovered" : ""}`}
                onMouseEnter={() => setHoveredRow(idx)}
                onMouseLeave={() => setHoveredRow(null)}
              >
                <span className="swiss-row-num tabular">{row.num}</span>
                <div className="swiss-row-head">
                  <h3>{row.title}</h3>
                  <span className="swiss-row-tag">{row.tag}</span>
                </div>
                <p className="swiss-row-desc">{row.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
