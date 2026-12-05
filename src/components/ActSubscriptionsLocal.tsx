import { useEffect, useState } from "react";
import { Cpu, Database, HardDrive, ShieldCheck, Wallet } from "lucide-react";
import type { Lang } from "../i18n/useLang.ts";
import { ClaudeLogo, GeminiLogo, OpenAiLogo } from "./BrandIcons.tsx";
import { useReveal } from "../hooks/useReveal.ts";

/**
 * Act 7 — Unified Subscription & Token Telemetry × Local-First Architecture.
 * Ambiently highlights providers & live cache-saving metrics so visitors see
 * how 3pace keeps costs transparent and 100% of data on disk.
 */
export function ActSubscriptionsLocal({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const reveal = useReveal();
  const [focusIdx, setFocusIdx] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => {
      setFocusIdx((i) => (i + 1) % 4);
    }, 2200);
    return () => window.clearInterval(id);
  }, []);

  const providers = [
    {
      name: "Anthropic · Claude Max",
      badge: zh ? "直连订阅" : "Direct Sub",
      usage: 64,
      cacheHit: "96.4%",
      cost: zh ? "已省 $42 缓存" : "Saved $42 cache",
      icon: <ClaudeLogo size={16} />,
      barColor: "#D97757",
    },
    {
      name: "OpenAI · ChatGPT Pro",
      badge: zh ? "直连订阅" : "Direct Sub",
      usage: 48,
      cacheHit: "91.2%",
      cost: zh ? "预算内可控" : "Within budget",
      icon: <OpenAiLogo size={16} />,
      barColor: "#0B0C0F",
    },
    {
      name: "Google · Gemini API",
      badge: "BYOK",
      usage: 31,
      cacheHit: "94.0%",
      cost: "$6.40 / mo",
      icon: <GeminiLogo size={16} />,
      barColor: "#2563EB",
    },
    {
      name: zh ? "本机模型 · Ollama / MLX" : "Local · Ollama / MLX",
      badge: zh ? "完全离线" : "100% Offline",
      usage: 100,
      cacheHit: "Local GPU",
      cost: "$0.00",
      icon: <Cpu size={16} />,
      barColor: "#16A34A",
    },
  ];

  return (
    <section id="subscriptions" className="chapter">
      <div ref={reveal.ref} className={`container reveal-block ${reveal.visible ? "is-visible" : ""}`}>
        <div className="chapter-head-split">
          <div>
            <div className="chapter-tag">
              <Wallet size={13} />
              <span>{zh ? "06 · 订阅管理 × 本地优先架构" : "06 · SUBSCRIPTIONS × LOCAL-FIRST"}</span>
            </div>
            <h2 className="chapter-title">
              {zh ? (
                <>
                  管好每一笔模型订阅，
                  <br />
                  数据与密钥永远留在本机。
                </>
              ) : (
                <>
                  Every subscription in one view.
                  <br />
                  Every byte on your own disk.
                </>
              )}
            </h2>
          </div>

          <p className="chapter-lead">
            {zh
              ? "无需为第三方中间商支付抽成。直接接入你已有的 Claude、ChatGPT、Gemini 账号或本机开源模型，实时洞察前缀缓存命中率与 Token 消耗；全部消息与文档存于本地 ~/.3pace。"
              : "Zero middleman markup. Plug in your existing Claude, ChatGPT, Gemini, or local MLX/Ollama models with real-time prefix-cache savings, quota bars, and 100% local SQLite storage."}
          </p>
        </div>

        <div className="subs-grid" style={{ marginTop: 36 }}>
          {/* Left: Live Subscription & Token Dashboard */}
          <div className="theater-frame" style={{ padding: 26 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 18 }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 720 }}>
                  {zh ? "统一订阅与缓存看板" : "Unified Subscriptions & Cache"}
                </div>
                <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 2 }}>
                  {zh ? "单会话自动分段缓存，降低长上下文重复计费" : "Prefix-split caching slashes repeated context spend"}
                </div>
              </div>
              <span className="tabular" style={{ padding: "5px 11px", borderRadius: 999, background: "#F0FDF4", color: "#15803D", fontSize: 12, fontWeight: 720 }}>
                95%+ Cache Hit
              </span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {providers.map((p, idx) => {
                const active = focusIdx === idx;
                return (
                  <button
                    key={p.name}
                    type="button"
                    onClick={() => setFocusIdx(idx)}
                    className={`sub-provider-row ${active ? "is-active" : ""}`}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, width: "100%" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <span className="sub-icon-box">{p.icon}</span>
                        <div style={{ textAlign: "left" }}>
                          <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--ink)" }}>{p.name}</div>
                          <div style={{ fontSize: 11.5, color: "var(--ink-3)" }}>{p.badge} · {p.cacheHit}</div>
                        </div>
                      </div>
                      <span className="tabular" style={{ fontSize: 12.5, fontWeight: 700, color: "var(--ink-2)" }}>
                        {p.cost}
                      </span>
                    </div>

                    <div className="sub-bar-track">
                      <div
                        className="sub-bar-fill"
                        style={{
                          width: `${p.usage}%`,
                          background: p.barColor,
                        }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right: 3 Local-First Architecture Pillars */}
          <div className="local-pillars-col">
            {[
              {
                Icon: HardDrive,
                title: zh ? "全部数据落盘 ~/.3pace" : "100% Stored in ~/.3pace",
                desc: zh
                  ? "对话历史、代码 Diff、文档表格与审批审计记录均以开放 SQLite / 文件形式存在你的电脑上，断网也能完整检索。"
                  : "Chats, diffs, docs, and audit logs live in local SQLite & plain files on your Mac—searchable even offline.",
              },
              {
                Icon: ShieldCheck,
                title: zh ? "零中间服务器、零训练留存" : "Zero Relay Server, Zero Training",
                desc: zh
                  ? "API 请求由你本机直连所选模型厂商；队友间协作走端到端加密 P2P 通道，3pace 不经手也不留存你的业务内容。"
                  : "Requests go straight from your Mac to your chosen model provider; team rooms sync over E2EE P2P tunnels.",
              },
              {
                Icon: Database,
                title: zh ? "高命中前缀缓存引擎" : "95%+ Prefix Cache Architecture",
                desc: zh
                  ? "自动分离静态系统提示词与动态上下文，多轮群聊和代码审查无需反复支付高昂 Token 费用。"
                  : "Automatically separates static system context from live turns so long multi-agent sessions stay fast and affordable.",
              },
            ].map(({ Icon, title, desc }) => (
              <div key={title} className="local-arch-card">
                <span className="bento-icon">
                  <Icon size={18} />
                </span>
                <div>
                  <h3 style={{ margin: 0, fontSize: 16.5, fontWeight: 720, letterSpacing: "-0.02em" }}>{title}</h3>
                  <p style={{ margin: "6px 0 0", fontSize: 13.5, lineHeight: 1.65, color: "var(--ink-2)" }}>{desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
