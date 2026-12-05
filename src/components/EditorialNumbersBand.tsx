import { useState } from "react";
import { useFlagshipModels } from "../config/models.ts";
import type { Lang } from "../i18n/useLang.ts";
import { useReveal } from "../hooks/useReveal.ts";

/**
 * Monumental Editorial Metrics + Kinetic Marquee + 6-Row Swiss Hairline Index.
 * Transparent background — zero seams, crisp staggered choreography on every row.
 */
export function EditorialNumbersBand({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const models = useFlagshipModels();
  const revealMetrics = useReveal(0.2);
  const revealIndex = useReveal(0.16);
  const [hoveredRow, setHoveredRow] = useState<number | null>(null);

  const metrics = [
    {
      figure: "95%+",
      label: zh ? "前缀缓存命中率" : "Prefix Cache Hit Rate",
      note: zh ? "自动分离静态系统提示与动态上下文，长对话与多模型群聊大幅省费" : "Auto-splits static & live context so long sessions stay fast and affordable",
    },
    {
      figure: zh ? "0 明文" : "0 Cloud",
      label: zh ? "Iroh P2P 与零明文推送" : "Iroh P2P & Zero-Plaintext Push",
      note: zh ? "APNs 仅发唤醒信号、0600 本机凭证隔离，聊天与密钥绝不经手中心服务器" : "APNs sends wake pings only; 0600 local key isolation with zero central relay",
    },
    {
      figure: "MIT",
      label: zh ? "完全开源 · $0 中间商抽成" : "Open Source · $0 Markup",
      note: zh ? "零厂商锁定，直接编排你的 Claude、GPT、Gemini、Grok 与本机开源模型" : "Zero vendor lock-in—bring your own Claude, GPT, Gemini, Grok, or local models",
    },
  ];

  const marqueeItems = zh
    ? [
        `${models.claude} · ${models.openai} · ${models.gemini} · ${models.grok}`,
        "5h / 7d 滚动额度热力图与防爆额护栏",
        "Iroh 端到端加密 P2P",
        "零明文 APNs 智能推送",
        "14 种拟真音色神经语音 TTS",
        "MIT 开源 · 零遥测",
      ]
    : [
        `${models.claude} · ${models.openai} · ${models.gemini} · ${models.grok}`,
        "5h / 7d Rolling Quota Heatmap & Guardrails",
        "Iroh End-to-End Encrypted P2P",
        "Zero-Plaintext APNs Push",
        "14 Neural TTS Voices",
        "MIT Open Source · Zero Telemetry",
      ];

  const indexRows = [
    {
      num: "01",
      title: zh ? "原生 CLI 与 10+ 平台底座" : "Native CLIs & 10+ Providers",
      tag: "BYO-Model",
      desc: zh
        ? `统一调度 ${models.claude}、${models.openai}、${models.gemini}、${models.grok} 原生 CLI 以及 10+ API 平台与 OpenCode，无中转代理、无供应商绑定。`
        : `Orchestrate ${models.claude}, ${models.openai}, ${models.gemini}, ${models.grok} native CLIs plus 10+ APIs and OpenCode with zero proxy lock-in.`,
    },
    {
      num: "02",
      title: zh ? "5h / 7d 滚动额度治理" : "5h / 7d Rolling Quota Guard",
      tag: zh ? "防爆额护栏" : "Heatmap",
      desc: zh
        ? "实时追踪 5 小时 / 7 天滚动订阅额度，提供固定档位用量热力图与额度护栏，在耗尽配额前主动预警并智能限流。"
        : "Track 5-hour and 7-day rolling quotas with usage heatmaps and guardrails that warn and throttle before you hit rate limits.",
    },
    {
      num: "03",
      title: zh ? "自定义多模型工作流" : "Custom Multi-Model Workflows",
      tag: zh ? "多步编排" : "Pipelines",
      desc: zh
        ? "把起草、交叉审查、安全校验与发版封装成一条可复用流水线，一键触发多个模型自动接力。"
        : "Chain drafting, peer review, security audit, and release steps into one reusable multi-model pipeline.",
    },
    {
      num: "04",
      title: zh ? "小程序与对话即工具" : "MiniApps & Live Widgets",
      tag: "MiniApp",
      desc: zh
        ? "不止输出纯文本——Agent 可在对话内直接生成可点击、可运行脚本的交互式 MiniApp 看板与桌面小工具。"
        : "Go beyond text walls—agents generate live interactive MiniApp dashboards and desktop utilities right inside your room.",
    },
    {
      num: "05",
      title: zh ? "计划与定时巡检提醒" : "Scheduled Routines & Plans",
      tag: zh ? "定时自动跑" : "Routines",
      desc: zh
        ? "绑定每日 PR 巡检、依赖漏洞扫描或周五研发周报，到点自动在本地运行并将结论零明文推送至 Mac 与 iPhone。"
        : "Schedule daily PR checks, dependency audits, or weekly digests that run locally and notify Mac & iPhone privately.",
    },
    {
      num: "06",
      title: zh ? "本地 SQLite WAL 与零遥测" : "Local SQLite WAL & Zero Telemetry",
      tag: "~/.3pace",
      desc: zh
        ? "全部会话、知识与审计日志落盘 ~/.3pace/3pace.db，凭证以 0600 权限隔离，无埋点、无行为追踪，MIT 开源透明可审计。"
        : "Everything persists in local SQLite WAL (~/.3pace/3pace.db) with 0600 key isolation, zero telemetry, and full MIT source.",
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
                {zh ? "06 · 全栈能力与开源底座" : "06 · FULL-STACK & OPEN SOURCE"}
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
                ? "从原生 CLI 编排、5h/7d 额度护栏、工作流与小程序，到 MIT 开源本地架构——无需拼凑十几个零散插件，开箱即用。"
                : "Native CLI orchestration, 5h/7d quota guardrails, workflows, MiniApps, and an MIT open-source local core—engineered together."}
            </p>
          </div>

          <div className="swiss-index-list">
            {indexRows.map((row, idx) => (
              <div
                key={row.num}
                className={`swiss-index-row ${idx < 2 ? "st-3" : idx < 4 ? "st-4" : "st-5"} ${hoveredRow === idx ? "is-hovered" : ""}`}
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
