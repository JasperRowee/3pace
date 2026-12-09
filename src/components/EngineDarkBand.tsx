import "../styles/redesign.css";
import { useState, type RefObject } from "react";
import { Check, Cpu, Eye, ShieldCheck, Shuffle, Trophy } from "lucide-react";
import { useFlagshipModels } from "../config/models.ts";
import { useIsMobile } from "../hooks/useIsMobile.ts";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";
import { ClaudeLogo, GeminiLogo, OpenAiLogo } from "./BrandIcons.tsx";
import { LIVING_CAST, RealBotAvatar } from "./RealAvatars.tsx";

type SkillKey = "planning" | "review" | "debug" | "ui";

const SHUFFLE_PERMS: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [1, 2, 0],
  [2, 0, 1],
];

export function EngineDarkBand({
  lang,
  atmosphereRef,
}: {
  lang: Lang;
  atmosphereRef: RefObject<HTMLElement | null>;
}) {
  const zh = lang === "zh";
  const isMobile = useIsMobile(768);
  const models = useFlagshipModels();
  const reveal = useReveal(0.1);

  const [revealed, setRevealed] = useState(false);
  const [roundIdx, setRoundIdx] = useState(0);
  const [winnerSlot, setWinnerSlot] = useState(0);
  const [routeMode, setRouteMode] = useState<"domain" | "member" | "auto">("domain");
  const [activeSkill, setActiveSkill] = useState<SkillKey>("planning");
  const [pokeTick, setPokeTick] = useState(0);

  const candidates = [
    {
      id: "claude",
      cast: LIVING_CAST.architect,
      brand: "claude" as const,
      modelName: models.claude,
      ttft: "0.9s",
      winRate: 95,
      quoteZh: "拆出文件级低耦合步骤、补齐幂等重连锁与并发单测，零多余修改。",
      quoteEn: "File-level plan with idempotent reconnect locks and edge tests—zero bloat.",
    },
    {
      id: "openai",
      cast: LIVING_CAST.reviewer,
      brand: "openai" as const,
      modelName: models.openai,
      ttft: "1.1s",
      winRate: 93,
      quoteZh: "精准定位心跳超时死锁与离线队列乱序，给出可直接合入的最小补丁。",
      quoteEn: "Pinpoints heartbeat deadlock and queue reordering with a minimal mergeable patch.",
    },
    {
      id: "gemini",
      cast: LIVING_CAST.router,
      brand: "gemini" as const,
      modelName: models.gemini,
      ttft: "0.7s",
      winRate: 91,
      quoteZh: "0.7s 首字响应，跨 12 份历史提交提炼出最干净的同步契约修复。",
      quoteEn: "0.7s TTFT—synthesizes 12 historical commits into the cleanest protocol fix.",
    },
  ];

  const perm = SHUFFLE_PERMS[roundIdx % SHUFFLE_PERMS.length]!;
  const ordered = perm.map((idx) => candidates[idx]!);

  const thinkingModules: Record<
    SkillKey,
    {
      labelZh: string;
      labelEn: string;
      compileZh: string;
      compileEn: string;
      descZh: string;
      descEn: string;
    }
  > = {
    planning: {
      labelZh: "架构规划",
      labelEn: "Planning",
      compileZh: "条件编译：Claude / GPT 严格契约 · 渐进式按需加载",
      compileEn: "Compiled per model family · Progressive on-demand load",
      descZh: "复杂需求先拆低耦合边界契约与文件级步骤，确认后执行，不浪费上下文长度。",
      descEn: "Splits complex specs into low-coupling contracts and file-level steps before coding.",
    },
    review: {
      labelZh: "代码审查",
      labelEn: "Code Review",
      compileZh: "AST 静态安全审计 PASS · 支持聊天气泡一键分享安装",
      compileEn: "AST static audit PASS · Shareable via chat skill card",
      descZh: "从类型安全、权限守卫、密钥脱敏、并发竞态与回归风险 5 维度自动深度审查。",
      descEn: "Reviews diffs across types, ACLs, secret redaction, concurrency races, and regressions.",
    },
    debug: {
      labelZh: "排查调试",
      labelEn: "Debugging",
      compileZh: "绑定终端报错胶囊 · 拒绝盲改猜测",
      compileEn: "Wired to terminal error pills · Root-cause first",
      descZh: "追踪真实调用链与状态快照定位单一根因，从源头修复并排查同类隐患。",
      descEn: "Traces live call stacks and state snapshots to fix the single root cause cleanly.",
    },
    ui: {
      labelZh: "UI 与设计",
      labelEn: "UI Design",
      compileZh: "同步 3pace.md 设计规范 · 瑞士单色 Token 校验",
      compileEn: "Synced with 3pace.md design tokens · Contrast checked",
      descZh: "约束单色灰阶层级、0.5px 发丝线、呼吸留白与双端响应式可读性。",
      descEn: "Enforces Swiss monochrome hierarchy, 0.5px hairlines, and native mobile legibility.",
    },
  };

  const skill = thinkingModules[activeSkill];

  const quotas = [
    { name: "Claude CLI", meta: "5h 78% · 7d 64%", pct: 78 },
    { name: "Codex / OpenAI", meta: "5h 86% · 7d 72%", pct: 86 },
    { name: "Antigravity / Gemini", meta: "5h 92% · 7d 81%", pct: 92 },
  ];

  const renderBrand = (b: "claude" | "openai" | "gemini") => {
    if (b === "claude") return <ClaudeLogo size={14} />;
    if (b === "openai") return <OpenAiLogo size={14} />;
    return <GeminiLogo size={14} />;
  };

  return (
    <section
      ref={atmosphereRef}
      id="engine-lab"
      className="eng-dark"
      aria-label={zh ? "多模型实验室、思考技能与 KV Cache 引擎" : "Model Lab, Skills & KV Cache Engine"}
    >
      <div className="container">
        <div ref={reveal.ref} className={`choreo-group ${reveal.visible ? "is-in" : ""}`}>
          <p className="r-eyebrow st-1">
            <span className="r-eyebrow-num">03</span>
            <span aria-hidden="true">·</span>
            <span>
              {zh
                ? "多模型实验室 · 思考技能 · 上下文与 KV CACHE"
                : "MODEL LAB · ADAPTIVE SKILLS · CONTEXT & KV CACHE"}
            </span>
          </p>
          <h2 className="r-h2 st-2">
            {zh ? (
              <>
                自带多模型智能路由，
                <br />
                把技能编译与 KV 缓存做到极致。
              </>
            ) : (
              <>
                Smart multi-model routing, compiled skills,
                <br />
                and 95%+ KV prefix cache efficiency.
              </>
            )}
          </h2>
          <p className="r-lead st-3">
            {zh
              ? "直连本机 Claude / Codex / Gemini 原生订阅，零抽成；结合 Artificial Analysis 实时榜单、私有盲测与 6 大领域偏好自动派单，并用渐进式技能与前缀缓存压低长任务延迟与成本。"
              : "Connect your own Claude, Codex & Gemini subscriptions with zero markup. Route by domain preference and private blind benchmarks while keeping long sessions fast with progressive skills and prefix caching."}
          </p>
        </div>

        {/* ── 3A · Model Lab, Blind Arena, Dispatch Routing & Live Quotas ── */}
        <div className="eng-subblock">
          <div className="eng-subhead">
            <div>
              <span className="r-eyebrow">03 / A · {zh ? "多模型实验室与派单路由" : "MODEL LAB & ROUTING"}</span>
              <h3 className="eng-sub-title">
                {zh ? "无限盲测择优 + 按领域自动派单 + 实时额度监控" : "Blind Arena + Domain Routing + Live CLI Quotas"}
              </h3>
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {(
                [
                  ["domain", zh ? "按 6 领域路由" : "6-Domain Route"],
                  ["member", zh ? "按成员指定" : "By Member"],
                  ["auto", zh ? "自动择优" : "Auto Dispatch"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`eng-dark-btn ${routeMode === id ? "is-solid" : ""}`}
                  onClick={() => setRouteMode(id)}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                className="eng-dark-btn"
                onClick={() => {
                  if (revealed) {
                    setRevealed(false);
                    setRoundIdx((r) => r + 1);
                  } else {
                    setRevealed(true);
                  }
                  setPokeTick((n) => n + 1);
                }}
              >
                {revealed ? <Shuffle size={14} /> : <Eye size={14} />}
                <span>{revealed ? (zh ? "洗牌重测" : "Shuffle") : zh ? "揭晓盲测模型" : "Reveal Models"}</span>
              </button>
            </div>
          </div>

          <div className="eng-arena-grid">
            {ordered.map((cand, idx) => {
              const slot = ["A", "B", "C"][idx]!;
              const isWin = winnerSlot === idx;
              return (
                <article key={`${roundIdx}-${cand.id}`} className="eng-cand">
                  <div className="eng-cand-head">
                    <RealBotAvatar
                      bot={cand.cast}
                      size={40}
                      state={revealed ? (isWin ? "celebrate" : "happy") : "idle"}
                      playing={!isMobile || idx === 0}
                      interactive={true}
                      pokeKey={pokeTick}
                    />
                    <div>
                      <div className="eng-cand-name">
                        {revealed ? (
                          <>
                            {renderBrand(cand.brand)}
                            <span>{cand.modelName}</span>
                          </>
                        ) : (
                          <span>{zh ? `匿名候选 ${slot}` : `Candidate ${slot}`}</span>
                        )}
                      </div>
                      <div className="eng-cand-sub tabular">
                        TTFT {cand.ttft}
                        {revealed
                          ? ` · ${zh ? "私有胜率" : "Win"} ${Math.min(99, cand.winRate + (isWin ? 3 : 0))}%`
                          : routeMode === "domain"
                            ? zh
                              ? " · 路由：后端与并发领域"
                              : " · Route: Backend & Concurrency"
                            : routeMode === "member"
                              ? zh
                                ? " · 路由：按房间成员绑定"
                                : " · Route: Bound to member"
                              : zh
                                ? " · 路由：AA 榜单 + 本地偏好"
                                : " · Route: AA Leaderboard + Local"}
                      </div>
                    </div>
                  </div>

                  <p className="eng-cand-quote">{zh ? cand.quoteZh : cand.quoteEn}</p>

                  <div>
                    <button
                      type="button"
                      className={`eng-dark-btn ${isWin ? "is-solid" : ""}`}
                      onClick={() => {
                        setWinnerSlot(idx);
                        setRevealed(true);
                        setPokeTick((n) => n + 1);
                      }}
                    >
                      {isWin ? (revealed ? <Trophy size={13} /> : <Check size={13} />) : null}
                      <span>
                        {isWin
                          ? revealed
                            ? zh
                              ? "本轮胜出 · 写入路由偏好"
                              : "Winner · Saved to Router"
                            : zh
                              ? "已盲选"
                              : "Selected"
                          : zh
                            ? "盲选此回答"
                            : "Vote Blind"}
                      </span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>

          {/* Live 5h / 7d CLI Quota Telemetry */}
          <div className="eng-quota-bar">
            {quotas.map((q) => (
              <div key={q.name} className="eng-quota-item">
                <div className="eng-quota-top tabular">
                  <span>{q.name}</span>
                  <span>{q.meta}</span>
                </div>
                <div className="eng-track" aria-hidden="true">
                  <div className="eng-fill is-green" style={{ width: `${q.pct}%` }} />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* ── 3B · Thinking Modules & Adaptive Skills  ×  3C · Context & KV Cache ── */}
        <div className="eng-subblock">
          <div className="eng-split">
            {/* Thinking Modules & Skills */}
            <div>
              <span className="r-eyebrow">03 / B · {zh ? "思考模块与自适应技能" : "THINKING MODULES & SKILLS"}</span>
              <h3 className="eng-sub-title">
                {zh ? "按需渐进加载，按模型族条件编译。" : "Progressive disclosure, compiled per model."}
              </h3>
              <p className="r-lead" style={{ fontSize: 15, marginTop: 10 }}>
                {zh
                  ? "只把轻索引放进常驻提示，命中任务时才按需加载完整思考模块与技能手册；支持在群聊里以卡片直接分享给队友一键安装，安装前强制过 AST 静态安全审计。"
                  : "Keep base prompts ultra-light with progressive skill loading. Compile skill instructions per model family, share via chat cards, and run static AST audits before install."}
              </p>

              <div className="eng-chip-row" style={{ marginTop: 20 }}>
                {(Object.keys(thinkingModules) as SkillKey[]).map((k) => (
                  <button
                    key={k}
                    type="button"
                    className={`eng-dark-btn ${activeSkill === k ? "is-solid" : ""}`}
                    onClick={() => setActiveSkill(k)}
                  >
                    {zh ? thinkingModules[k].labelZh : thinkingModules[k].labelEn}
                  </button>
                ))}
              </div>

              <div style={{ paddingTop: 14, borderTop: "0.5px solid var(--r-dark-line)" }}>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, fontFamily: "var(--font-mono)", color: "#3fcf7f" }}>
                  <ShieldCheck size={14} aria-hidden="true" />
                  <span>{zh ? skill.compileZh : skill.compileEn}</span>
                </div>
                <p className="eng-cand-quote" style={{ marginTop: 8 }}>
                  {zh ? skill.descZh : skill.descEn}
                </p>
              </div>
            </div>

            {/* Context Engineering & KV Cache */}
            <div>
              <span className="r-eyebrow">03 / C · {zh ? "上下文与 KV CACHE 优化" : "CONTEXT & KV CACHE"}</span>
              <h3 className="eng-sub-title">
                {zh ? "静态规范稳住前缀，动态选区精准投喂。" : "Stable prefix cache. Surgical selection pills."}
              </h3>
              <p className="r-lead" style={{ fontSize: 15, marginTop: 10 }}>
                {zh
                  ? "把项目 3pace.md、角色定义与工具契约锁定在稳定前缀层，让多轮长对话与多 Agent 群聊持续命中 95%+ KV 前缀缓存；变化内容则通过编辑器选区胶囊精准注入，绝不重复灌整篇大文件。"
                  : "Pins 3pace.md norms, personas, and tool schemas in a stable cacheable prefix (>95% hit rate), while injecting only exact editor selections as compact delta pills."}
              </p>

              <div className="eng-kv-bar" aria-label={zh ? "KV Cache 命中比例可视化" : "KV Cache hit visualization"}>
                <div className="eng-kv-cached" style={{ width: "92%" }} />
                <div className="eng-kv-delta" style={{ width: "8%" }} />
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--r-dark-ink-2)" }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Cpu size={13} style={{ color: "#3fcf7f" }} aria-hidden="true" />
                  {zh ? "92%–96% 静态前缀 KV 命中（近零重算）" : "92%–96% Cached Static Prefix"}
                </span>
                <span>{zh ? "4%–8% 精准选区增量" : "4%–8% Delta Selection Pill"}</span>
              </div>
            </div>
          </div>
        </div>

        {/* 3 Giant Editorial Proof Numbers */}
        <div className="eng-metrics-strip">
          <div>
            <div className="eng-big-num">95%+</div>
            <div className="eng-big-label">{zh ? "KV 前缀缓存命中" : "KV Prefix Cache Hit"}</div>
            <p className="eng-big-desc">
              {zh ? "长项目会话与多 Bot 并行审阅同样轻快省额度。" : "Keeps long sessions and parallel reviews fast and economical."}
            </p>
          </div>
          <div>
            <div className="eng-big-num">0B</div>
            <div className="eng-big-label">{zh ? "云端明文经过" : "Cloud Plaintext"}</div>
            <p className="eng-big-desc">
              {zh ? "文件、快照、会话与密钥全部留在本机，Iroh E2EE 直连。" : "Files, snapshots, chats & keys stay local over Iroh E2EE."}
            </p>
          </div>
          <div>
            <div className="eng-big-num">MIT</div>
            <div className="eng-big-label">{zh ? "开源透明零抽成" : "Open Source, Zero Markup"}</div>
            <p className="eng-big-desc">
              {zh ? "客户端与 9 类编辑器核心坚持 MIT / Apache-2.0，自带模型订阅。" : "MIT / Apache-2.0 across client & editors—bring your own subscriptions."}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
