import { useMemo, useState, type RefObject } from "react";
import { CheckCircle2, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import { ClaudeLogo, GeminiLogo, OpenAiLogo } from "../components/BrandIcons.tsx";
import { useFlagshipModels } from "../config/models.ts";
import type { Lang } from "../i18n/useLang.ts";

interface MobileEngineDarkProps {
  lang: Lang;
  darkZoneRef: RefObject<HTMLElement | null>;
}

interface ArenaCandidate {
  id: "claude" | "openai" | "gemini";
  winRate: string;
  ansZh: string;
  ansEn: string;
}

const BASE_CANDIDATES: readonly ArenaCandidate[] = [
  {
    id: "claude",
    winRate: "64%",
    ansZh: "将系统提示与项目目录树锁定为不可变 KV 前缀，仅把选区 Hunk 拼在末尾，实测首字延迟下降 68%。",
    ansEn: "Pin system prompt & repo tree as an immutable KV prefix and append only the selected hunk—TTFT drops 68%.",
  },
  {
    id: "openai",
    winRate: "59%",
    ansZh: "用 SQLite FTS5 先做毫秒级召回，再按 blockId 精确注入 380 Token 上下文，避免整文件重复灌入。",
    ansEn: "Run local SQLite FTS5 first, then inject 380 tokens by blockId instead of re-sending entire documents.",
  },
  {
    id: "gemini",
    winRate: "61%",
    ansZh: "把长文档折叠为 SHA-256 索引摘要，写前自动拉起独立 Worktree 跑完单测再出原位 Diff。",
    ansEn: "Fold long docs into SHA-256 summaries and verify edits inside an isolated worktree before inline diffs.",
  },
];

const THINKING_SKILLS = [
  { id: "arch", zh: "深度架构", en: "Deep Arch" },
  { id: "audit", zh: "安全审计", en: "Security Audit" },
  { id: "type", zh: "极简排版", en: "Editorial UI" },
  { id: "sheet", zh: "跨表核对", en: "Cross-Sheet" },
] as const;

export function MobileEngineDark({ lang, darkZoneRef }: MobileEngineDarkProps) {
  const zh = lang === "zh";
  const flagships = useFlagshipModels();

  const [order, setOrder] = useState<number[]>([0, 1, 2]);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [activeSkills, setActiveSkills] = useState<string[]>(["arch", "audit"]);

  const revealed = pickedId !== null;

  const cards = useMemo(() => order.map((idx) => BASE_CANDIDATES[idx]!), [order]);

  const handleShuffle = () => {
    setPickedId(null);
    setOrder((prev) => [prev[1]!, prev[2]!, prev[0]!]);
  };

  const toggleSkill = (id: string) => {
    setActiveSkills((prev) =>
      prev.includes(id) ? (prev.length > 1 ? prev.filter((x) => x !== id) : prev) : [...prev, id],
    );
  };

  const modelNameFor = (id: "claude" | "openai" | "gemini") => {
    if (id === "claude") return flagships.claude;
    if (id === "openai") return flagships.openai;
    return flagships.gemini;
  };

  const renderLogo = (id: "claude" | "openai" | "gemini") => {
    if (id === "claude") return <ClaudeLogo size={15} />;
    if (id === "openai") return <OpenAiLogo size={15} />;
    return <GeminiLogo size={15} />;
  };

  const quotas = [
    { name: `Claude Code · ${flagships.claude}`, window: "5h", pct: 78 },
    { name: `Codex CLI · ${flagships.openai}`, window: "7d", pct: 64 },
    { name: `Gemini CLI · ${flagships.gemini}`, window: "5h", pct: 91 },
  ];

  return (
    <section id="engine-lab" ref={darkZoneRef} className="mb-dark-section">
      <div className="mb-act-head">
        <div className="mb-act-meta">
          <span className="mb-act-dot" aria-hidden="true" />
          <span>03 · {zh ? "模型实验室与 KV 缓存" : "MODEL LAB & KV ENGINE"}</span>
        </div>
        <h2 className="mb-act-title">
          {zh ? "不迷信跑分，" : "Skip hype."}
          <span className="mb-act-title-dim">
            {zh ? "用私有盲测选最顺手的模型。" : " Pick blind on your own work."}
          </span>
        </h2>
      </div>

      {/* Asymmetric 2+1 Giant Poster Numbers */}
      <div className="mb-metrics-hero">
        <div className="mb-metric-solo">
          <div className="mb-metric-giant mb-tabular">95%+</div>
          <div className="mb-metric-solo-cap">
            {zh
              ? "静态上下文 KV 前缀缓存命中率 · 长对话不重算、账单直降"
              : "Static KV prefix cache hit rate — instant follow-ups, drastically lower cost"}
          </div>
        </div>

        <div className="mb-metric-pair">
          <div className="mb-metric-tile">
            <div className="mb-metric-big mb-tabular">0B</div>
            <div className="mb-metric-cap">
              {zh ? "正文零字节经第三方云端中转" : "Zero bytes of content via cloud relays"}
            </div>
          </div>

          <div className="mb-metric-tile is-offset">
            <div className="mb-metric-big">MIT</div>
            <div className="mb-metric-cap">
              {zh ? "本地优先核心完全开源可审计" : "Open-source, local-first & auditable"}
            </div>
          </div>
        </div>
      </div>

      {/* Swipeable Blind Arena Flip Deck */}
      <div className="mb-arena-bar">
        <span className="mb-arena-title">
          {revealed
            ? zh
              ? "盲测已揭晓 · 你的团队胜率"
              : "Revealed · Private Win Rates"
            : zh
              ? "横滑盲测翻牌 · 选更优回答"
              : "Swipe Blind Arena · Pick Best"}
        </span>
        <button type="button" onClick={handleShuffle} className="mb-dark-pill-btn mb-tap">
          <RefreshCw size={14} />
          <span>{zh ? "洗牌重测" : "Shuffle"}</span>
        </button>
      </div>

      <div className="mb-deck" aria-label={zh ? "模型盲测翻牌卡组" : "Blind Arena deck"}>
        {cards.map((card, idx) => {
          const isPicked = pickedId === card.id;
          const letter = ["A", "B", "C"][idx] ?? "A";
          return (
            <article
              key={card.id}
              className={`mb-arena-card ${isPicked ? "is-picked" : ""}`}
            >
              <div>
                <div className="mb-arena-head">
                  <span className="mb-arena-slot">
                    {revealed ? (
                      <>
                        {renderLogo(card.id)}
                        <span>{modelNameFor(card.id)}</span>
                      </>
                    ) : (
                      <>
                        <Sparkles size={14} />
                        <span>{zh ? `匿名模型 ${letter}` : `Model ${letter}`}</span>
                      </>
                    )}
                  </span>
                  {revealed && (
                    <span className="mb-arena-win mb-tabular">
                      {zh ? `私有胜率 ${card.winRate}` : `Win ${card.winRate}`}
                    </span>
                  )}
                </div>

                <p className="mb-arena-ans" style={{ marginTop: 12 }}>
                  {zh ? card.ansZh : card.ansEn}
                </p>
              </div>

              <button
                type="button"
                onClick={() => setPickedId(card.id)}
                className="mb-arena-pick mb-tap"
              >
                {isPicked ? (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <CheckCircle2 size={15} />
                    {zh ? "已选中 · 计入路由偏好" : "Picked · Saved to Router"}
                  </span>
                ) : revealed ? (
                  zh ? "改选此模型" : "Switch Pick"
                ) : (
                  zh ? "盲选此回答" : "Pick Blind"
                )}
              </button>
            </article>
          );
        })}
      </div>

      {/* 3 Clean CLI 5h / 7d Quota Bars */}
      <div className="mb-quota-box">
        <div style={{ fontSize: 12.5, fontWeight: 680, color: "rgba(248, 250, 252, 0.62)", letterSpacing: "0.04em" }}>
          {zh ? "本机 CLI 实时额度监测（5h / 7d）" : "LOCAL CLI QUOTA MONITOR (5H / 7D)"}
        </div>
        {quotas.map((q) => (
          <div key={q.name} className="mb-quota-row">
            <div className="mb-quota-meta mb-tabular" style={{ gap: 8 }}>
              <span
                style={{
                  minWidth: 0,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {q.name}
              </span>
              <span style={{ color: "#4ade80", fontWeight: 660, flexShrink: 0 }}>
                {q.window} · {q.pct}%
              </span>
            </div>
            <div className="mb-quota-track">
              <div className="mb-quota-fill" style={{ width: `${q.pct}%` }} />
            </div>
          </div>
        ))}
      </div>

      {/* KV Prefix 94% Green Flow vs 6% Selection Delta + Thinking Modules + AST Green */}
      <div className="mb-kv-box">
        <div className="mb-kv-labels mb-tabular">
          <span style={{ color: "#4ade80" }}>
            {zh ? "94% 静态 KV 前缀复用" : "94% Static KV Prefix"}
          </span>
          <span style={{ color: "#fbbf24" }}>
            {zh ? "6% 选区增量" : "6% Delta"}
          </span>
        </div>

        <div className="mb-kv-bar" aria-hidden="true">
          <div className="mb-kv-prefix" />
          <div className="mb-kv-delta" />
        </div>

        <div className="mb-skill-wrap" role="group" aria-label={zh ? "思考模块切换" : "Thinking modules"}>
          {THINKING_SKILLS.map((skill) => {
            const on = activeSkills.includes(skill.id);
            return (
              <button
                key={skill.id}
                type="button"
                onClick={() => toggleSkill(skill.id)}
                aria-pressed={on}
                className={`mb-skill-pill mb-tap ${on ? "is-active" : ""}`}
              >
                {on ? "✓ " : "+ "}
                {zh ? skill.zh : skill.en}
              </button>
            );
          })}
        </div>

        <div className="mb-ast-strip mb-tabular">
          <ShieldCheck size={16} style={{ flexShrink: 0 }} />
          <span>
            {zh
              ? `AST 安全审计全绿 · 已挂载 ${activeSkills.length} 枚本地思考模块`
              : `AST Security Audit Green · ${activeSkills.length} local skill modules armed`}
          </span>
        </div>
      </div>
    </section>
  );
}
