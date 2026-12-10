import React, { useState } from "react";
import { BotAvatar } from "@3pace/ui";
import { Layers, ShieldCheck, X, Zap } from "lucide-react";
import { avatarSourceForModel, vendorBadgeMeta } from "./data";
import type { TierId, TierRoutingConfig, TierRoutingDomainId } from "./types";

const DOMAINS: Array<{ id: TierRoutingDomainId; label: string; focus: string }> = [
  { id: "default", label: "全局默认", focus: "综合能力与成本均衡，作为通用任务的基准四档顺位链" },
  { id: "frontend", label: "前端", focus: "侧重组件交互、CSS 还原与流式渲染" },
  { id: "backend", label: "后端", focus: "侧重并发安全、SQLite 事务与接口契约" },
  { id: "mobile", label: "移动端", focus: "侧重 iOS 手势、安全区适配与弱网同步" },
  { id: "debug", label: "排查调试", focus: "侧重调用链追踪、竞态复现与根因定位" },
  { id: "docs", label: "文档写作", focus: "侧重技术规格、ADR 决策记录与结构化表达" },
];

const TIERS: Array<{ id: TierId; code: string; label: string; hint: string; rule: string; accent: string; bg: string }> = [
  {
    id: "flagship",
    code: "T1",
    label: "旗舰",
    hint: "高难架构、复杂推理与关键决策",
    rule: "全部 4 档可竞争（低价高分可越级）",
    accent: "#b45309",
    bg: "#fffbeb",
  },
  {
    id: "sub_flagship",
    code: "T2",
    label: "次旗舰",
    hint: "高复杂度开发与深度评审",
    rule: "仅限次旗舰 / 主力 / 性价比",
    accent: "#0369a1",
    bg: "#f0f9ff",
  },
  {
    id: "mainstream",
    code: "T3",
    label: "主力",
    hint: "日常编码、常规改动与中长对话",
    rule: "仅限主力 / 性价比",
    accent: "#047857",
    bg: "#ecfdf5",
  },
  {
    id: "value",
    code: "T4",
    label: "性价比",
    hint: "轻量问答、摘要分类与高频自动化",
    rule: "仅限性价比档位",
    accent: "#6d28d9",
    bg: "#f5f3ff",
  },
];

export function TierRoutingOverlay({
  config,
  onClose,
}: {
  config: TierRoutingConfig;
  onClose: () => void;
}) {
  const [domain, setDomain] = useState<TierRoutingDomainId>("default");
  const activeDomainMeta = DOMAINS.find((d) => d.id === domain) ?? DOMAINS[0]!;
  const activeMap = config.domains[domain] ?? {};
  const defaultMap = config.domains.default ?? {};
  const default5h = config.defaultThresholds?.fiveHourMinPct ?? 15;
  const default7d = config.defaultThresholds?.sevenDayMinPct ?? 10;

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 50,
        background: "rgba(24, 24, 27, 0.48)",
        backdropFilter: "blur(6px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
      onClick={onClose}
    >
      <div
        className="toy-card"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(980px, 100%)",
          maxHeight: "90vh",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          boxShadow: "0 10px 0 #18181b, 0 28px 60px rgba(0,0,0,0.22)",
        }}
      >
        <div
          style={{
            padding: "16px 22px",
            background: "#faf9f5",
            borderBottom: "1.5px solid #e4e2d8",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 11 }}>
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: 12,
                background: "#e0f2fe",
                border: "2px solid #18181b",
                color: "#0369a1",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Layers size={20} />
            </div>
            <div>
              <div style={{ fontSize: 18, fontWeight: 900 }}>档次路由 · 四档顺位编排</div>
              <div style={{ fontSize: 12, color: "var(--ink-3)" }}>
                {activeDomainMeta.focus} · 默认降级底线 5h ≥ {default5h}% / 7d ≥ {default7d}%
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            style={{
              width: 34,
              height: 34,
              borderRadius: 999,
              border: "1.5px solid #18181b",
              background: "#ffffff",
              color: "#18181b",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Domain Selector */}
        <div
          style={{
            padding: "12px 22px",
            display: "flex",
            gap: 6,
            flexWrap: "wrap",
            borderBottom: "1px solid #eceae0",
            background: "#ffffff",
          }}
        >
          {DOMAINS.map((d) => {
            const hasOverride = d.id !== "default" && Object.keys(config.domains[d.id] ?? {}).length > 0;
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => setDomain(d.id)}
                className={`toy-pill ${domain === d.id ? "is-active" : ""}`}
                style={{ height: 30, padding: "0 13px", fontSize: 12 }}
              >
                <span>{d.label}</span>
                {hasOverride && (
                  <span style={{ width: 6, height: 6, borderRadius: 999, background: "#10b981" }} />
                )}
              </button>
            );
          })}
        </div>

        {/* 4 Tier Cards */}
        <div
          className="scroll-thin"
          style={{
            flex: 1,
            overflowY: "auto",
            padding: "18px 22px 24px",
            background: "#f6f4ee",
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(410px, 1fr))",
            gap: 14,
          }}
        >
          {TIERS.map((tier) => {
            const custom = activeMap[tier.id];
            const inherited = domain !== "default" && (!custom || custom.length === 0);
            const slots = (custom && custom.length > 0 ? custom : defaultMap[tier.id]) ?? [];

            return (
              <div
                key={tier.id}
                style={{
                  borderRadius: 18,
                  padding: 15,
                  background: tier.bg,
                  border: "2px solid #18181b",
                  boxShadow: "0 4px 0 rgba(24, 24, 27, 0.14)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                    <span
                      style={{
                        height: 30,
                        padding: "0 9px",
                        borderRadius: 9,
                        background: "#18181b",
                        color: "#ffffff",
                        fontSize: 12,
                        fontWeight: 900,
                        display: "inline-flex",
                        alignItems: "center",
                      }}
                    >
                      {tier.code}
                    </span>
                    <div>
                      <div style={{ fontSize: 14.5, fontWeight: 850 }}>{tier.label}</div>
                      <div style={{ fontSize: 11, color: "var(--ink-2)" }}>{tier.hint}</div>
                    </div>
                  </div>
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 750,
                      padding: "2px 8px",
                      borderRadius: 999,
                      background: "#ffffff",
                      border: "1px solid #d4d1c5",
                      color: inherited ? "var(--ink-3)" : tier.accent,
                    }}
                  >
                    {inherited ? "继承全局" : `${slots.length} 顺位`}
                  </span>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {slots.map((slot, idx) => {
                    const vendor = vendorBadgeMeta(slot.engine);
                    return (
                      <div
                        key={slot.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 9,
                          padding: "7px 10px",
                          borderRadius: 12,
                          background: "#ffffff",
                          border: idx === 0 ? "1.5px solid #18181b" : "1px solid #e4e2d8",
                        }}
                      >
                        <span
                          style={{
                            width: 20,
                            height: 20,
                            borderRadius: 6,
                            background: idx === 0 ? "#18181b" : "#f4f4f5",
                            color: idx === 0 ? "#ffffff" : "#71717a",
                            fontSize: 11,
                            fontWeight: 850,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          {idx + 1}
                        </span>
                        <BotAvatar
                          bot={avatarSourceForModel(slot.model, slot.label || slot.model, slot.engine)}
                          size={28}
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 750, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {slot.label || slot.model}
                          </div>
                        </div>
                        <span style={{ fontSize: 10, fontWeight: 750, padding: "1px 6px", borderRadius: 999, color: vendor.color, background: vendor.bg }}>
                          {vendor.label}
                        </span>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 2, fontSize: 10.5, fontWeight: 750, color: idx === 0 ? tier.accent : "var(--ink-3)" }}>
                          {idx === 0 ? <Zap size={11} /> : <ShieldCheck size={11} />}
                          {idx === 0 ? "首发" : "备选"}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
