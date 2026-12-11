import { useMemo, useState, type RefObject } from "react";
import { Check, Cpu, Eye, Layers, RefreshCw, Sparkles, Terminal } from "lucide-react";
import { ClaudeLogo, GeminiLogo, OpenAiLogo } from "../components/BrandIcons.tsx";
import { useFlagshipModels } from "../config/models.ts";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";

type RoutingPolicy = "domain" | "member" | "auto";
type CacheScenarioId = "doc" | "code" | "critique";
type CandidateKey = "claude" | "openai" | "gemini";

interface ArenaCandidate {
  id: CandidateKey;
  winRate: number;
  latencyMs: number;
  snippetZh: string;
  snippetEn: string;
  angleZh: string;
  angleEn: string;
}

const BASE_CANDIDATES: readonly ArenaCandidate[] = [
  {
    id: "claude",
    winRate: 71,
    latencyMs: 680,
    angleZh: "架构完整性优先",
    angleEn: "Architecture Completeness",
    snippetZh: "先按 SHA-256 切分内容块，再以 WAL 写入原子指针；断电恢复零脏读，并附带回归单测。",
    snippetEn: "Split blobs by SHA-256 and commit pointers via WAL; zero dirty reads on crash plus regression tests.",
  },
  {
    id: "openai",
    winRate: 64,
    latencyMs: 610,
    angleZh: "最小 Diff 精准修补",
    angleEn: "Minimal Surgical Diff",
    snippetZh: "仅替换 `putObject` 内部 9 行逻辑，保留旧签名完全兼容，同时补充并发写锁边界断言。",
    snippetEn: "Replace only 9 lines inside `putObject`, preserving signature compatibility with lock-contention guards.",
  },
  {
    id: "gemini",
    winRate: 59,
    latencyMs: 520,
    angleZh: "跨文件长上下文关联",
    angleEn: "Long-Context Cross-Audit",
    snippetZh: "联动排查到 `iroh-sync.ts` 与移动端缓存过期策略，一次给出三端一致的增量校验方案。",
    snippetEn: "Cross-checked `iroh-sync.ts` and iOS cache TTLs, proposing a unified delta verification check.",
  },
];

const SHUFFLE_ORDERS: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [2, 0, 1],
  [1, 2, 0],
];

interface SkillModule {
  id: string;
  labelZh: string;
  labelEn: string;
  tokens: string;
  astZh: string;
  astEn: string;
}

const THINKING_MODULES: readonly SkillModule[] = [
  {
    id: "ast",
    labelZh: "AST 符号审计",
    labelEn: "AST Symbol Audit",
    tokens: "+180 tok",
    astZh: "0 errors · 14 exported symbols verified · 18ms",
    astEn: "0 errors · 14 exported symbols verified · 18ms",
  },
  {
    id: "dag",
    labelZh: "DAG 依赖拓扑",
    labelEn: "DAG Topology",
    tokens: "+240 tok",
    astZh: "3 parallel branches · 0 circular edges · safe merge",
    astEn: "3 parallel branches · 0 circular edges · safe merge",
  },
  {
    id: "diff",
    labelZh: "原位 Diff 守卫",
    labelEn: "Inline Diff Guard",
    tokens: "+140 tok",
    astZh: "2 hunks anchored · line drift 0 · snapshot v13 armed",
    astEn: "2 hunks anchored · line drift 0 · snapshot v13 armed",
  },
  {
    id: "p2p",
    labelZh: "Iroh 边界校验",
    labelEn: "Iroh ACL Check",
    tokens: "+110 tok",
    astZh: "3 verified peer keys · 0B plaintext egress",
    astEn: "3 verified peer keys · 0B plaintext egress",
  },
];

const CACHE_SCENARIOS: Record<
  CacheScenarioId,
  {
    labelZh: string;
    labelEn: string;
    hitPct: number;
    deltaPct: number;
    cachedTok: string;
    deltaTok: string;
    costSaveZh: string;
    costSaveEn: string;
  }
> = {
  doc: {
    labelZh: "长文档审校",
    labelEn: "Spec Review",
    hitPct: 95.4,
    deltaPct: 4.6,
    cachedTok: "84,200 tok",
    deltaTok: "4,060 tok",
    costSaveZh: "实测降费 89%",
    costSaveEn: "89% lower cost",
  },
  code: {
    labelZh: "代码库重构",
    labelEn: "Repo Refactor",
    hitPct: 94.0,
    deltaPct: 6.0,
    cachedTok: "112,800 tok",
    deltaTok: "7,200 tok",
    costSaveZh: "实测降费 86%",
    costSaveEn: "86% lower cost",
  },
  critique: {
    labelZh: "多 Agent 盲评",
    labelEn: "Multi-Agent Arena",
    hitPct: 96.8,
    deltaPct: 3.2,
    cachedTok: "68,400 tok",
    deltaTok: "2,260 tok",
    costSaveZh: "实测降费 91%",
    costSaveEn: "91% lower cost",
  },
};

export function DesktopEngineLab({
  lang,
  darkZoneRef,
}: {
  lang: Lang;
  darkZoneRef: RefObject<HTMLElement | null>;
}) {
  const zh = lang === "zh";
  const flagships = useFlagshipModels();
  const reveal = useReveal(0.12);

  const [policy, setPolicy] = useState<RoutingPolicy>("domain");
  const [orderIdx, setOrderIdx] = useState(0);
  const [winner, setWinner] = useState<CandidateKey | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [activeSkills, setActiveSkills] = useState<string[]>(["ast", "diff"]);
  const [cacheScene, setCacheScene] = useState<CacheScenarioId>("code");

  const orderedCandidates = useMemo(() => {
    const order = SHUFFLE_ORDERS[orderIdx % SHUFFLE_ORDERS.length]!;
    return order.map((idx) => BASE_CANDIDATES[idx]!);
  }, [orderIdx]);

  const modelNameFor = (id: CandidateKey) => {
    if (id === "claude") return flagships.claude;
    if (id === "openai") return flagships.openai;
    return flagships.gemini;
  };

  const renderLogo = (id: CandidateKey) => {
    if (id === "claude") return <ClaudeLogo size={15} />;
    if (id === "openai") return <OpenAiLogo size={15} />;
    return <GeminiLogo size={15} />;
  };

  const handlePickCandidate = (id: CandidateKey) => {
    setWinner(id);
    setRevealed(true);
  };

  const handleShuffle = () => {
    setOrderIdx((n) => (n + 1) % SHUFFLE_ORDERS.length);
    setWinner(null);
    setRevealed(false);
  };

  const toggleSkill = (id: string) => {
    setActiveSkills((prev) =>
      prev.includes(id)
        ? prev.length > 1
          ? prev.filter((item) => item !== id)
          : prev
        : [...prev, id],
    );
  };

  const currentCache = CACHE_SCENARIOS[cacheScene];
  const lastSkill =
    THINKING_MODULES.find((m) => m.id === activeSkills[activeSkills.length - 1]) ??
    THINKING_MODULES[0]!;

  return (
    <section id="engine-lab" ref={darkZoneRef} className="dk-engine">
      <div className="dk-engine-ambient" aria-hidden="true" />

      <div
        ref={reveal.ref}
        className={`dk-shell dk-engine-inner dk-reveal ${reveal.visible ? "is-in" : ""}`}
      >
        {/* Top: Staggered Baseline Monumental Numeral Sculpture */}
        <div className="dk-monument-grid">
          <div className="dk-monument-hero">
            <span className="dk-act-index dk-act-index-dark tabular">
              ACT 03 / MODEL LAB &amp; KV CACHE
            </span>
            <div className="dk-giant-num tabular">95%+</div>
            <p className="dk-giant-caption">
              {zh
                ? "稳定静态前缀 KV Cache 命中率。复用你已有的 Claude / Codex / Gemini 订阅额度，告别重复烧 Token。"
                : "Stable KV prefix cache hit rate. Route across your existing Claude, Codex & Gemini CLI subscriptions with zero markup."}
            </p>
          </div>

          <div className="dk-monument-side">
            <div className="dk-stat-sculpt dk-stat-sculpt-upper">
              <div className="dk-sculpt-num tabular">0B</div>
              <div className="dk-sculpt-meta">
                <strong>{zh ? "云端明文存储" : "Cloud Plaintext"}</strong>
                <span>
                  {zh
                    ? "胜率统计、记忆与私有代码 100% 留在你本机磁盘"
                    : "Win-rates, memory & source stay 100% on your disk"}
                </span>
              </div>
            </div>

            <div className="dk-stat-sculpt dk-stat-sculpt-lower">
              <div className="dk-sculpt-num tabular">MIT</div>
              <div className="dk-sculpt-meta">
                <strong>{zh ? "开源零抽成" : "Open Source · Zero Tax"}</strong>
                <span>
                  {zh
                    ? "直连官方 CLI 与自定义 Endpoint，不加价不锁厂商"
                    : "Direct official CLIs & custom endpoints—zero lock-in"}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Middle: Depth-Staggered Blind Arena */}
        <div className="dk-arena-block">
          <div className="dk-arena-bar">
            <div className="dk-arena-left">
              <h3 className="dk-dark-h3">
                {zh ? "Blind Arena · 真实任务盲测路由" : "Blind Arena · Unbiased Task Routing"}
              </h3>
              <div className="dk-policy-pills" role="tablist" aria-label={zh ? "路由策略" : "Routing Policy"}>
                {(
                  [
                    { id: "domain", zh: "按 6 领域路由", en: "6-Domain Route" },
                    { id: "member", zh: "按成员偏好", en: "By Member" },
                    { id: "auto", zh: "自动择优", en: "Auto Best" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={policy === item.id}
                    onClick={() => setPolicy(item.id)}
                    className={`dk-dark-pill ${policy === item.id ? "is-active" : ""}`}
                  >
                    {zh ? item.zh : item.en}
                  </button>
                ))}
              </div>
            </div>

            <div className="dk-arena-controls">
              <button
                type="button"
                onClick={() => setRevealed((v) => !v)}
                className="dk-dark-action"
              >
                <Eye size={14} />
                <span>
                  {revealed
                    ? zh
                      ? "隐藏模型名"
                      : "Hide Models"
                    : zh
                      ? "揭晓模型"
                      : "Reveal Models"}
                </span>
              </button>
              <button type="button" onClick={handleShuffle} className="dk-dark-action">
                <RefreshCw size={13.5} />
                <span>{zh ? "洗牌重测" : "Shuffle"}</span>
              </button>
            </div>
          </div>

          <div className="dk-arena-cards">
            {orderedCandidates.map((cand, idx) => {
              const slotLabel = idx === 0 ? "A" : idx === 1 ? "B" : "C";
              const isWinner = winner === cand.id;
              const offsetClass =
                idx === 0 ? "dk-depth-0" : idx === 1 ? "dk-depth-1" : "dk-depth-2";

              return (
                <button
                  key={cand.id}
                  type="button"
                  onClick={() => handlePickCandidate(cand.id)}
                  className={`dk-arena-card ${offsetClass} ${isWinner ? "is-winner" : ""}`}
                >
                  <div className="dk-arena-card-top">
                    <div className="dk-arena-ident">
                      {revealed ? (
                        <>
                          {renderLogo(cand.id)}
                          <strong>{modelNameFor(cand.id)}</strong>
                        </>
                      ) : (
                        <>
                          <span className="dk-blind-badge tabular">{slotLabel}</span>
                          <strong>
                            {zh ? `匿名候选 ${slotLabel}` : `Blind Candidate ${slotLabel}`}
                          </strong>
                        </>
                      )}
                    </div>

                    {isWinner && (
                      <span className="dk-winner-chip">
                        <Check size={12} />
                        <span>{zh ? "已胜出" : "Winner"}</span>
                      </span>
                    )}
                  </div>

                  <div className="dk-arena-angle">
                    {zh ? cand.angleZh : cand.angleEn}
                  </div>

                  <p className="dk-arena-snippet">
                    “{zh ? cand.snippetZh : cand.snippetEn}”
                  </p>

                  <div className="dk-arena-foot tabular">
                    {revealed ? (
                      <>
                        <div className="dk-win-bar-wrap">
                          <span className="dk-win-label">
                            {zh ? `私有胜率 ${cand.winRate}%` : `Private Win-Rate ${cand.winRate}%`}
                          </span>
                          <div className="dk-win-track">
                            <div className="dk-win-fill" style={{ width: `${cand.winRate}%` }} />
                          </div>
                        </div>
                        <span className="dk-arena-ms">{cand.latencyMs}ms</span>
                      </>
                    ) : (
                      <span className="dk-arena-hint">
                        {zh ? "点击选为最优补丁并揭晓模型 →" : "Click to pick winner & reveal →"}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* 3 Precision CLI Quota Gauges */}
          <div className="dk-quota-strip tabular">
            {[
              {
                brand: "claude" as const,
                name: "Claude Code CLI",
                model: flagships.claude,
                h5: 38,
                d7: 54,
              },
              {
                brand: "openai" as const,
                name: "Codex CLI",
                model: flagships.openai,
                h5: 22,
                d7: 41,
              },
              {
                brand: "gemini" as const,
                name: "Gemini CLI",
                model: flagships.gemini,
                h5: 19,
                d7: 33,
              },
            ].map((q) => (
              <div key={q.name} className="dk-quota-item">
                <div className="dk-quota-head">
                  <span className="dk-quota-brand">
                    {renderLogo(q.brand)}
                    <strong>{q.name}</strong>
                  </span>
                  <span className="dk-quota-model">{q.model}</span>
                </div>
                <div className="dk-quota-meters">
                  <div className="dk-meter-row">
                    <span>5h</span>
                    <div className="dk-meter-track">
                      <div className="dk-meter-fill" style={{ width: `${q.h5}%` }} />
                    </div>
                    <span>{q.h5}%</span>
                  </div>
                  <div className="dk-meter-row">
                    <span>7d</span>
                    <div className="dk-meter-track">
                      <div className="dk-meter-fill is-soft" style={{ width: `${q.d7}%` }} />
                    </div>
                    <span>{q.d7}%</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Bottom: Asymmetric 5:7 Split — Thinking Modules + Hardware-Style KV Cache Instrument */}
        <div className="dk-engine-split">
          {/* Left (5 cols): Progressive Thinking Modules + Green AST Readout */}
          <div className="dk-thinking-panel">
            <div className="dk-panel-eyebrow">
              <Layers size={13.5} />
              <span>{zh ? "渐进式思考模块" : "PROGRESSIVE THINKING MODULES"}</span>
            </div>
            <h4 className="dk-dark-h4">
              {zh ? "按需挂载技能，不把无关提示词塞满上下文。" : "Mount only the skills this step needs."}
            </h4>

            <div className="dk-skill-pills">
              {THINKING_MODULES.map((mod) => {
                const active = activeSkills.includes(mod.id);
                return (
                  <button
                    key={mod.id}
                    type="button"
                    onClick={() => toggleSkill(mod.id)}
                    className={`dk-skill-chip ${active ? "is-active" : ""}`}
                  >
                    <Sparkles size={12} />
                    <span>{zh ? mod.labelZh : mod.labelEn}</span>
                    <span className="dk-skill-tok tabular">{mod.tokens}</span>
                  </button>
                );
              })}
            </div>

            <div className="dk-ast-readout tabular">
              <div className="dk-ast-top">
                <Terminal size={13} />
                <span>AST LIVE AUDIT · {activeSkills.length} MODULES ARMED</span>
              </div>
              <code className="dk-ast-line">
                <span className="dk-ast-ok">PASS</span> {zh ? lastSkill.astZh : lastSkill.astEn}
              </code>
            </div>
          </div>

          {/* Right (7 cols): Hardware-Instrument KV Prefix Cache Visualizer */}
          <div className="dk-kv-instrument">
            <div className="dk-kv-head">
              <div>
                <div className="dk-panel-eyebrow">
                  <Cpu size={13.5} />
                  <span>{zh ? "硬件级 KV 前缀缓存仪" : "KV PREFIX CACHE INSTRUMENT"}</span>
                </div>
                <h4 className="dk-dark-h4">
                  {zh ? `${currentCache.hitPct}% 稳定前缀命中 · ${currentCache.deltaPct}% 精准增量` : `${currentCache.hitPct}% Stable Prefix · ${currentCache.deltaPct}% Delta`}
                </h4>
              </div>

              <div className="dk-kv-tabs">
                {(Object.keys(CACHE_SCENARIOS) as CacheScenarioId[]).map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setCacheScene(id)}
                    className={`dk-kv-tab ${cacheScene === id ? "is-active" : ""}`}
                  >
                    {zh ? CACHE_SCENARIOS[id].labelZh : CACHE_SCENARIOS[id].labelEn}
                  </button>
                ))}
              </div>
            </div>

            {/* Luminous Hardware Gauge Bar */}
            <div className="dk-kv-bar-frame">
              <div
                className="dk-kv-prefix-stream"
                style={{ width: `${currentCache.hitPct}%` }}
              >
                <span className="dk-kv-stream-shimmer" aria-hidden="true" />
                <span className="dk-kv-bar-label tabular">
                  {zh ? `KV 缓存命中 ${currentCache.hitPct}%` : `KV Cached ${currentCache.hitPct}%`}
                </span>
              </div>
              <div
                className="dk-kv-delta-slice"
                style={{ width: `${currentCache.deltaPct}%` }}
                title={zh ? "仅重算精准选区增量" : "Selection delta only"}
              />
            </div>

            <div className="dk-kv-telemetry tabular">
              <div className="dk-kv-cell">
                <span className="dk-kv-k">{zh ? "复用的稳定前缀" : "Reused Prefix"}</span>
                <strong className="dk-kv-v is-green">{currentCache.cachedTok}</strong>
              </div>
              <div className="dk-kv-cell">
                <span className="dk-kv-k">{zh ? "精准选区增量" : "Selection Delta"}</span>
                <strong className="dk-kv-v">{currentCache.deltaTok}</strong>
              </div>
              <div className="dk-kv-cell">
                <span className="dk-kv-k">{zh ? "单轮开销变化" : "Effective Savings"}</span>
                <strong className="dk-kv-v is-green">
                  {zh ? currentCache.costSaveZh : currentCache.costSaveEn}
                </strong>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
