import { useEffect, useState } from "react";
import { Activity, Check, Mail, MessageCircle, ShieldCheck, Slash } from "lucide-react";
import type { Lang } from "../i18n/useLang.ts";
import { useReveal } from "../hooks/useReveal.ts";

const CHANNELS = [
  "飞书",
  "Lark",
  "微信",
  "iMessage",
  "WhatsApp",
  "Telegram",
  "Slack",
  "Discord",
  "Mail",
];

const BRIEF_ITEMS = [
  {
    source: "飞书 + Slack",
    zh: "已过滤 48 条常规通知，仅提炼 1 项：设计团队确认今晚 20:00 冻结发版切图。",
    en: "Filtered 48 routine pings. 1 decision needed: Design freezes release assets at 20:00.",
  },
  {
    source: "Mail + Telegram",
    zh: "已拦截 19 封推广邮件，呈报 1 项：App Store Connect 审核团队请求补充测试账号。",
    en: "Filtered 19 promo emails. 1 priority: App Store review requested a demo login.",
  },
  {
    source: "微信 + iMessage",
    zh: "已归档 31 条群聊闲聊，提醒 1 项：客户确认新合同条款，等待你签字回复。",
    en: "Archived 31 casual messages. 1 action: Client approved contract terms for sign-off.",
  },
];

const SCAN_CHECKS = [
  {
    zhTitle: "提示词注入静态检测",
    enTitle: "Prompt Injection Analysis",
    zhDetail: "AST 语法树校验 · 零隐式系统劫持指令",
    enDetail: "AST verified · Zero hidden system override",
  },
  {
    zhTitle: "越权凭证读取拦截",
    enTitle: "Credential Access Guard",
    zhDetail: "阻断 ~/.ssh、钥匙串与 0600 环境变量扫描",
    enDetail: "Blocks ~/.ssh, Keychain & 0600 env probing",
  },
  {
    zhTitle: "高危系统命令审计",
    enTitle: "Privileged Shell Audit",
    zhDetail: "未声明的删除与外网回传命令默认拒绝执行",
    enDetail: "Undeclared destructive or exfil commands blocked",
  },
];

/**
 * Seamless Omnichannel Heartbeat Assistant × Skill Static Security Scan chapter.
 * Zero heavy card stacks — pure hairline architectural layout with calm ambient pulse.
 */
export function OmnichannelSkillsBand({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const reveal = useReveal(0.16);
  const [pulseIdx, setPulseIdx] = useState(0);
  const [scanIdx, setScanIdx] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => {
      setPulseIdx((i) => (i + 1) % BRIEF_ITEMS.length);
    }, 3200);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => {
      setScanIdx((i) => (i + 1) % SCAN_CHECKS.length);
    }, 1800);
    return () => window.clearInterval(id);
  }, []);

  const brief = BRIEF_ITEMS[pulseIdx]!;

  return (
    <section id="assistant" className="omni-section is-seamless">
      <div ref={reveal.ref} className={`container choreo-group ${reveal.visible ? "is-in" : ""}`}>
        <div className="editorial-top-row">
          <div>
            <div className="editorial-kicker st-1">
              {zh ? "05 · 主动心跳助理 × 技能安全扫描" : "05 · PROACTIVE ASSISTANT × SKILL AUDIT"}
            </div>
            <h2 className="chapter-title st-2">
              {zh ? (
                <>
                  替你过滤全渠道噪音，
                  <br />
                  也替你守住每一枚外部技能。
                </>
              ) : (
                <>
                  Filter every channel's noise.
                  <br />
                  Audit every skill before it runs.
                </>
              )}
            </h2>
          </div>
          <p className="chapter-lead st-3">
            {zh
              ? "内置具备自主心跳的个人助理，聚合 9 大主流 IM 与邮件渠道只呈报关键决策；同时将思维框架与 / 单一技能清晰解耦，任何外部技能运行前都自动通过静态安全扫描。"
              : "A proactive assistant with an autonomous heartbeat distills 9 IM & email channels into actionable decisions—while every external / skill passes static security scanning before execution."}
          </p>
        </div>

        <div className="omni-split st-stage">
          {/* Left: Autonomous Heartbeat Omnichannel Funnel */}
          <div className="omni-col">
            <div className="omni-col-head">
              <Activity size={16} />
              <strong>{zh ? "自主心跳 · 全渠道降噪" : "Autonomous Heartbeat · Noise Filter"}</strong>
              <span className="tabular omni-metric-pill">94% {zh ? "已降噪" : "Filtered"}</span>
            </div>

            <div className="channel-pills-wrap">
              {CHANNELS.map((ch, i) => {
                const lit = (i + pulseIdx * 3) % 3 === 0;
                return (
                  <span key={ch} className={`channel-pill ${lit ? "is-lit" : ""}`}>
                    {ch === "Mail" ? <Mail size={11} /> : <MessageCircle size={11} />}
                    <span>{ch}</span>
                  </span>
                );
              })}
            </div>

            <div className="omni-funnel-line" aria-hidden="true">
              <div className="pipeline-track" style={{ width: "100%" }}>
                <div className="pipeline-beam" />
              </div>
            </div>

            <div className="omni-brief-output">
              <div className="omni-brief-meta">
                <span className="live-dot-sm" />
                <span>{brief.source}</span>
                <span style={{ marginLeft: "auto", color: "var(--ink-3)" }}>
                  {zh ? "仅呈报需决策项" : "Decision Only"}
                </span>
              </div>
              <p>{zh ? brief.zh : brief.en}</p>
            </div>
          </div>

          {/* Right: Thinking Framework × / Skill Static Security Scan */}
          <div className="omni-col">
            <div className="omni-col-head">
              <ShieldCheck size={16} />
              <strong>{zh ? "思维框架 × / 技能静态审计" : "Thinking Modules × / Skill Audit"}</strong>
              <span className="omni-skill-cmd">
                <Slash size={10} />
                release-audit
              </span>
            </div>

            <div className="skill-scan-list">
              {SCAN_CHECKS.map((item, idx) => {
                const active = idx === scanIdx;
                return (
                  <div key={item.zhTitle} className={`skill-scan-row ${active ? "is-active" : ""}`}>
                    <span className="skill-check-circle">
                      <Check size={12} strokeWidth={2.6} />
                    </span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="skill-scan-title">{zh ? item.zhTitle : item.enTitle}</div>
                      <div className="skill-scan-detail">{zh ? item.zhDetail : item.enDetail}</div>
                    </div>
                    <span className="skill-pass-tag">{zh ? "通过" : "PASS"}</span>
                  </div>
                );
              })}
            </div>

            <p className="omni-foot-note">
              {zh
                ? "思维模块决定 Agent 如何思考，/ 技能决定执行什么动作——一键安装，安全可审计。"
                : "Decouples how agents think from what / skills execute—one-click install with full static verification."}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
