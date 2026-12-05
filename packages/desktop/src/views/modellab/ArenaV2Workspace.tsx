import {
  AVATAR_COLORS,
  GROK_PICKABLE_SHAPES,
  getNativeEffortOptions,
  mapWorkflowEffortToNative,
  type AiEngineId,
  type ArenaContestantRunState,
  type ArenaContestantSpec,
  type ArenaContestantWorkflowConfig,
  type ArenaJudgeSpec,
  type ArenaPromptBankItem,
  type ArenaV2Session,
  type Bot,
  type EngineAccountStatus,
  type SkillItem,
} from "@3pace/shared";
import { BotAvatar, Button, PersonAvatar, Switch, cn } from "@3pace/ui";
import {
  AlertCircle,
  Bookmark,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Copy,
  Dices,
  Eye,
  History,
  Loader2,
  Maximize2,
  Minimize2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Square,
  Trash2,
  User,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { desktopApi } from "../../lib/api.ts";
import { BOT_NAME_POOL } from "../contacts/nameRegistry.ts";
import { StreamingMarkdown } from "../messages/StreamingMarkdown.tsx";
import { BrandLogo } from "../studio/BrandLogo.tsx";

export interface ArenaV2ModelOption {
  id: string;
  engine: AiEngineId;
  model: string;
  label: string;
  vendor?: string | null;
  available: boolean;
  accountProfileId?: string | null;
}

export interface ArenaV2WorkspaceProps {
  engineStatuses: readonly EngineAccountStatus[];
  selectableModels: readonly ArenaV2ModelOption[];
  skills: readonly SkillItem[];
  currentUser?: {
    name?: string | null;
    avatarUrl?: string | null;
  };
}

type EffortLevel = NonNullable<Bot["effortLevel"]>;
type WorkMode = NonNullable<ArenaContestantWorkflowConfig["workMode"]>;
type ExecutionStyle = NonNullable<ArenaContestantWorkflowConfig["executionStyle"]>;
type VerificationMode = NonNullable<ArenaContestantWorkflowConfig["verificationMode"]>;
type DetectedArtifactKind = "video" | "image" | "code" | "text";
type PromptDifficulty = NonNullable<ArenaPromptBankItem["difficulty"]>;
type PromptDifficultyFilter = "all" | PromptDifficulty;

type VendorTabId =
  | "openai"
  | "claude"
  | "gemini"
  | "grok"
  | "deepseek"
  | "kimi"
  | "qwen"
  | "glm"
  | "minimax"
  | "other";

const VENDOR_TAB_META: ReadonlyArray<{
  id: VendorTabId;
  label: string;
  logoSlug: string;
}> = [
  { id: "openai", label: "ChatGPT", logoSlug: "chatgpt" },
  { id: "claude", label: "Claude", logoSlug: "claude" },
  { id: "gemini", label: "Gemini", logoSlug: "gemini" },
  { id: "grok", label: "Grok", logoSlug: "grok" },
  { id: "deepseek", label: "DeepSeek", logoSlug: "deepseek" },
  { id: "kimi", label: "Kimi", logoSlug: "kimi" },
  { id: "qwen", label: "Qwen", logoSlug: "qwen" },
  { id: "glm", label: "GLM", logoSlug: "glm" },
  { id: "minimax", label: "MiniMax", logoSlug: "minimax" },
  { id: "other", label: "其他", logoSlug: "chatgpt" },
];

const DIFFICULTY_FILTERS: ReadonlyArray<{ id: PromptDifficultyFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "beginner", label: "入门" },
  { id: "intermediate", label: "进阶" },
  { id: "hard", label: "困难" },
  { id: "expert", label: "专家" },
];

const DIFFICULTY_TIERS: ReadonlyArray<{ id: PromptDifficulty; label: string }> = [
  { id: "beginner", label: "入门" },
  { id: "intermediate", label: "进阶" },
  { id: "hard", label: "困难" },
  { id: "expert", label: "专家" },
];

function formatDifficultyLabel(diff?: ArenaPromptBankItem["difficulty"]): string {
  switch (diff) {
    case "beginner":
      return "入门";
    case "intermediate":
      return "进阶";
    case "hard":
      return "困难";
    case "expert":
      return "专家";
    default:
      return "进阶";
  }
}

function resolveVendorBucket(model: string, engine?: string | null, vendor?: string | null): VendorTabId {
  const hay = `${vendor ?? ""} ${model} ${engine ?? ""}`.toLowerCase();
  if (
    hay.includes("claude") ||
    hay.includes("anthropic") ||
    hay.includes("fable") ||
    hay.includes("sonnet") ||
    hay.includes("opus") ||
    hay.includes("haiku")
  ) {
    return "claude";
  }
  if (hay.includes("gemini") || hay.includes("google") || hay.includes("antigravity")) {
    return "gemini";
  }
  if (hay.includes("grok") || hay.includes("xai")) return "grok";
  if (hay.includes("deepseek")) return "deepseek";
  if (hay.includes("kimi") || hay.includes("moonshot")) return "kimi";
  if (hay.includes("qwen") || hay.includes("alibaba") || hay.includes("tongyi")) return "qwen";
  if (hay.includes("glm") || hay.includes("zhipu")) return "glm";
  if (hay.includes("minimax") || hay.includes("hailuo")) return "minimax";
  if (
    hay.includes("gpt") ||
    hay.includes("codex") ||
    hay.includes("openai") ||
    /\bo[134]\b/.test(hay)
  ) {
    return "openai";
  }
  return "other";
}

function normalizeCanonicalModelKey(model: string): string {
  let s = (model ?? "")
    .trim()
    .toLowerCase()
    .replace(/^models\//, "")
    .replace(/\((?:max|xhigh|high|medium|low|minimal|thinking|adaptive|reasoning)\)/gi, "")
    .trim();
  if (!/\bqwen\d*[-_\s]*max$/i.test(s) && !/minimax$/i.test(s)) {
    s = s.replace(/[-_\s]+(?:max|xhigh|high|medium|low|minimal|thinking|adaptive)$/i, "");
  }
  return s.replace(/[\s_.-]+/g, "");
}

function isEngineAccountConnected(eng: EngineAccountStatus): boolean {
  if (eng.available || eng.apiKeyConfigured) return true;
  if (eng.accounts && eng.accounts.length > 0) {
    const active = eng.activeAccountId
      ? eng.accounts.find((a) => a.id === eng.activeAccountId)
      : undefined;
    if (active && (active.authenticated || active.apiKeyConfigured)) return true;
    if (eng.accounts.some((a) => a.authenticated || a.apiKeyConfigured)) return true;
  }
  return false;
}

function getArenaEngineRank(engine: AiEngineId, vendor: VendorTabId): number {
  if (vendor === "gemini") {
    if (engine === "antigravity") return 30;
    if (engine === "antigravity-acp") return 25;
    if (engine === "gemini") return 20;
    return 5;
  }
  if (vendor === "openai") {
    if (engine === "codex") return 30;
    if (engine === "openai") return 20;
    return 5;
  }
  if (vendor === "claude") {
    return engine === "claude" ? 30 : 5;
  }
  return 10;
}

function clampPctValue(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

interface VendorLiveQuota {
  windowSummaryText: string | null;
  isWarning: boolean;
  modelQuotas: ReadonlyArray<{ name: string; leftPct: number }>;
  antigravityConnected: boolean;
}

function resolveVendorLiveQuota(
  vendor: VendorTabId,
  engineStatuses: readonly EngineAccountStatus[],
): VendorLiveQuota {
  const priorityOrder: readonly AiEngineId[] =
    vendor === "claude"
      ? ["claude"]
      : vendor === "gemini"
        ? ["antigravity", "antigravity-acp", "gemini"]
        : vendor === "openai"
          ? ["codex", "openai"]
          : [];

  const matched = priorityOrder
    .map((id) => engineStatuses.find((e) => e.engine === id))
    .filter((e): e is EngineAccountStatus => Boolean(e));

  const antigravityConnected =
    vendor === "gemini" &&
    matched.some(
      (e) =>
        (e.engine === "antigravity" || e.engine === "antigravity-acp") &&
        isEngineAccountConnected(e),
    );

  const candidates = matched.map((eng) => {
    const acctQuota =
      eng.activeAccountId && eng.accounts?.length
        ? eng.accounts.find((a) => a.id === eng.activeAccountId)?.quota
        : undefined;
    return {
      eng,
      connected: isEngineAccountConnected(eng),
      quota: acctQuota ?? eng.quota,
    };
  });

  const hasData = (q: EngineAccountStatus["quota"]) =>
    Boolean(q && (q.fiveHourAvailable || q.sevenDayAvailable || (q.modelQuotas && q.modelQuotas.length > 0)));

  const best =
    candidates.find((c) => c.connected && hasData(c.quota)) ??
    candidates.find((c) => hasData(c.quota)) ??
    candidates.find((c) => c.connected && c.quota) ??
    candidates[0];

  const q = best?.quota;
  const fiveLeft = q?.fiveHourAvailable
    ? clampPctValue(q.fiveHourLeftPct ?? 100 - q.fiveHourUsedPct)
    : null;
  const sevenLeft = q?.sevenDayAvailable
    ? clampPctValue(q.sevenDayLeftPct ?? 100 - q.weeklyUsedPct)
    : null;

  const segments: string[] = [];
  if (fiveLeft !== null) segments.push(`5h 剩余 ${fiveLeft}%`);
  if (sevenLeft !== null) segments.push(`7天 剩余 ${sevenLeft}%`);

  const isWarning =
    (fiveLeft !== null && fiveLeft < 20) ||
    (sevenLeft !== null && sevenLeft < 20) ||
    q?.status === "warning" ||
    q?.status === "rerouted";

  return {
    windowSummaryText: segments.length > 0 ? segments.join(" · ") : null,
    isWarning,
    modelQuotas: q?.modelQuotas ?? [],
    antigravityConnected,
  };
}

function matchQuotaPctForModel(
  modelId: string,
  label: string,
  modelQuotas: ReadonlyArray<{ name: string; leftPct: number }>,
): number | null {
  if (modelQuotas.length === 0) return null;
  const normId = modelId.toLowerCase().replace(/[\s_-]+/g, "");
  const normLabel = label.toLowerCase().replace(/[\s_-]+/g, "");
  for (const mq of modelQuotas) {
    const normMq = mq.name.toLowerCase().replace(/[\s_-]+/g, "");
    if (!normMq) continue;
    if (
      normId === normMq ||
      normLabel === normMq ||
      normId.includes(normMq) ||
      normMq.includes(normId)
    ) {
      return clampPctValue(mq.leftPct);
    }
  }
  return null;
}

function ArenaWorkflowSegmentedRow<T extends string>({
  label,
  hint,
  options,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
          {label}
        </span>
        {hint ? (
          <span style={{ fontSize: 10.5, fontWeight: 400, color: "var(--ink-muted)" }}>{hint}</span>
        ) : null}
      </div>
      <div
        role="group"
        aria-label={label}
        className="grid gap-0.5 rounded-[9px] p-0.5"
        style={{
          gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))`,
          background: "var(--bg-subtle)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        {options.map((opt) => {
          const active = value === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => onChange(opt.value)}
              className="tp-press h-[26px] truncate rounded-[7px] border-0 px-1.5 transition-colors cursor-pointer outline-none"
              style={{
                fontSize: 11.5,
                fontWeight: active ? 500 : 400,
                background: active ? "var(--ink-primary)" : "transparent",
                color: active ? "var(--bg-canvas)" : "var(--ink-tertiary)",
              }}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ArenaModelPicker({
  engine,
  model,
  effortLevel,
  modelOptions,
  engineStatuses,
  onSelectModel,
  onSelectEffort,
}: {
  engine: AiEngineId;
  model: string;
  effortLevel: EffortLevel;
  modelOptions: readonly ArenaV2ModelOption[];
  engineStatuses: readonly EngineAccountStatus[];
  onSelectModel: (opt: ArenaV2ModelOption) => void;
  onSelectEffort: (effort: EffortLevel) => void;
}) {
  const currentVendor = useMemo(
    () => resolveVendorBucket(model, engine, null),
    [model, engine],
  );

  const nativeEffortOptions = useMemo(
    () => getNativeEffortOptions(engine, model),
    [engine, model],
  );
  const effectiveEffort = useMemo(
    () =>
      mapWorkflowEffortToNative(effortLevel, engine, model) ??
      nativeEffortOptions[Math.floor((nativeEffortOptions.length - 1) / 2)]?.value,
    [effortLevel, engine, model, nativeEffortOptions],
  );

  const groupedByVendor = useMemo(() => {
    const map = new Map<VendorTabId, ArenaV2ModelOption[]>();
    for (const opt of modelOptions) {
      const v = resolveVendorBucket(opt.model, opt.engine, opt.vendor);
      const list = map.get(v) ?? [];
      list.push(opt);
      map.set(v, list);
    }
    return map;
  }, [modelOptions]);

  const hasConnectedEngine = useMemo(
    () =>
      engineStatuses.some(isEngineAccountConnected) ||
      modelOptions.some((opt) => opt.available),
    [engineStatuses, modelOptions],
  );

  const visibleTabs = useMemo(() => {
    if (!hasConnectedEngine) return [];
    const tabs = VENDOR_TAB_META.filter((tab) => {
      const list = groupedByVendor.get(tab.id);
      return (list && list.length > 0) || (Boolean(model) && tab.id === currentVendor);
    });
    return tabs;
  }, [hasConnectedEngine, groupedByVendor, currentVendor, model]);

  const [selectedVendor, setSelectedVendor] = useState<VendorTabId>(currentVendor);

  useEffect(() => {
    setSelectedVendor(currentVendor);
  }, [currentVendor]);

  const effectiveVendor: VendorTabId = visibleTabs.some((t) => t.id === selectedVendor)
    ? selectedVendor
    : (visibleTabs[0]?.id ?? currentVendor);

  const vendorModels = useMemo(
    () => groupedByVendor.get(effectiveVendor) ?? [],
    [groupedByVendor, effectiveVendor],
  );

  const quotaState = useMemo(
    () => resolveVendorLiveQuota(effectiveVendor, engineStatuses),
    [effectiveVendor, engineStatuses],
  );

  const showTabBar = hasConnectedEngine && visibleTabs.length > 1;

  if (!hasConnectedEngine) {
    return (
      <div
        className="flex flex-col gap-2 overflow-hidden rounded-[13px] p-2.5"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <button
          type="button"
          onClick={() =>
            window.dispatchEvent(new CustomEvent("3pace:open-settings", { detail: { tab: "ai" } }))
          }
          className="tp-press flex w-full flex-col items-center justify-center gap-1 rounded-[10px] border px-3 py-5 text-center cursor-pointer outline-none transition-colors hover:bg-[var(--bg-hover)]"
          style={{
            background: "var(--bg-subtle)",
            borderColor: "var(--edge-hairline)",
          }}
        >
          <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
            未绑定模型
          </span>
          <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-tertiary)" }}>
            尚未连接任何模型账号 · 点击前往设置绑定
          </span>
        </button>
      </div>
    );
  }

  return (
    <div
      className="flex flex-col gap-2 overflow-hidden rounded-[13px] p-2.5"
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      {/* Top Row: Connected Vendor Tabs */}
      {showTabBar ? (
        <div
          className="flex items-center gap-1 overflow-x-auto px-0.5"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          {visibleTabs.map((tab) => {
            const active = effectiveVendor === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSelectedVendor(tab.id)}
                className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 border-0 border-b-2 bg-transparent px-2.5 cursor-pointer outline-none transition-colors -mb-[1px]"
                style={{
                  fontSize: 12,
                  fontWeight: active ? 500 : 400,
                  borderBottomColor: active ? "var(--ink-primary)" : "transparent",
                  color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                }}
              >
                <BrandLogo slug={tab.logoSlug} name={tab.label} size={16} iconSize={11} />
                <span className="whitespace-nowrap">{tab.label}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Optional Real-time Quota Strip */}
      {quotaState.windowSummaryText ? (
        <div
          className="flex items-center justify-between rounded-[8px] px-2.5 py-1.5"
          style={{
            fontSize: 11,
            background: quotaState.isWarning
              ? "color-mix(in srgb, var(--status-warning) 10%, transparent)"
              : "transparent",
            border: quotaState.isWarning
              ? "0.5px solid color-mix(in srgb, var(--status-warning) 28%, transparent)"
              : "0.5px solid var(--edge-hairline)",
            color: quotaState.isWarning ? "var(--status-warning)" : "var(--ink-tertiary)",
          }}
        >
          <span>实时额度</span>
          <span className="tp-tabular" style={{ fontWeight: 500 }}>
            {quotaState.windowSummaryText}
          </span>
        </div>
      ) : effectiveVendor === "gemini" && quotaState.antigravityConnected ? (
        <div
          className="flex items-center gap-1.5 px-2 py-0.5"
          style={{ fontSize: 11, color: "var(--ink-tertiary)" }}
        >
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ background: "var(--status-online)" }}
          />
          <span>Gemini · Antigravity 已连接</span>
        </div>
      ) : null}

      {/* Body: Deduplicated Model List */}
      <div className="flex max-h-[212px] flex-col gap-0.5 overflow-y-auto py-0.5">
        {vendorModels.length === 0 ? (
          <div className="py-5 text-center" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
            该厂商暂无可用模型
          </div>
        ) : (
          vendorModels.map((opt) => {
            const isSelected =
              opt.model.toLowerCase() === model.toLowerCase() &&
              (opt.engine === engine ||
                resolveVendorBucket(opt.model, opt.engine, opt.vendor) ===
                  resolveVendorBucket(model, engine, null));
            const perModelLeft = matchQuotaPctForModel(opt.model, opt.label, quotaState.modelQuotas);
            const slug = resolveBrandSlug(opt.model, opt.engine, opt.vendor);

            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onSelectModel(opt)}
                className={cn(
                  "flex min-h-[34px] w-full items-center justify-between gap-2 rounded-[9px] border-0 px-2.5 py-1.5 text-left cursor-pointer outline-none transition-colors",
                  isSelected
                    ? "bg-[var(--bg-raised)] text-[var(--ink-primary)]"
                    : "bg-transparent text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]",
                )}
                style={{ fontSize: 13, fontWeight: isSelected ? 500 : 400 }}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <BrandLogo slug={slug} name={opt.label} size={18} iconSize={11} />
                  <span className="truncate">{opt.label}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  {perModelLeft !== null ? (
                    <span
                      className="tp-tabular"
                      style={{
                        fontSize: 11,
                        fontWeight: 400,
                        color: perModelLeft < 20 ? "var(--status-warning)" : "var(--ink-tertiary)",
                      }}
                    >
                      {perModelLeft}%
                    </span>
                  ) : !opt.available ? (
                    <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}>
                      未连接
                    </span>
                  ) : null}
                  <span className="inline-flex w-3.5 items-center justify-center">
                    {isSelected ? <Check size={13.5} strokeWidth={2.2} /> : null}
                  </span>
                </span>
              </button>
            );
          })
        )}
      </div>

      {/* Bottom Row: Model-Native Thinking Effort Segmented Pills (hidden when model has no effort knob) */}
      {nativeEffortOptions.length > 0 ? (
        <div
          className="flex items-center justify-between gap-2 px-1 pt-2"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
            思考强度
          </span>
          <div
            className="inline-flex items-center gap-0.5 rounded-[8px] p-0.5"
            style={{
              background: "var(--bg-canvas)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {nativeEffortOptions.map((item) => {
              const active = effectiveEffort === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => onSelectEffort(item.value)}
                  className="tp-press h-6 rounded-[6px] border-0 px-2 cursor-pointer outline-none transition-colors"
                  style={{
                    fontSize: 11.5,
                    fontWeight: active ? 500 : 400,
                    background: active ? "var(--ink-primary)" : "transparent",
                    color: active ? "var(--bg-canvas)" : "var(--ink-tertiary)",
                  }}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

const DISPATCH_EFFORT_OPTIONS: ReadonlyArray<{ value: EffortLevel; label: string }> = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "max", label: "极高" },
];

const WORK_MODE_OPTIONS: ReadonlyArray<{ value: WorkMode; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "solo", label: "自己做" },
  { value: "parallel", label: "并行" },
  { value: "self_claim", label: "自领" },
  { value: "blind", label: "盲选" },
];

const EXECUTION_STYLE_OPTIONS: ReadonlyArray<{ value: ExecutionStyle; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "direct", label: "直出" },
  { value: "tdd", label: "测试先行" },
  { value: "verify_as_you_go", label: "边改边验" },
];

const VERIFICATION_MODE_OPTIONS: ReadonlyArray<{ value: VerificationMode; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "off", label: "关闭" },
  { value: "basic", label: "基础校验" },
  { value: "full", label: "全量测试" },
];

const PROMPT_SAVE_CATEGORIES: readonly string[] = [
  "自定义",
  "前端交互",
  "架构设计",
  "算法工程",
  "深度写作",
  "视觉代码",
  "排障推演",
  "视觉创作",
  "视频创意",
];

const QUICK_SCORES: readonly number[] = [6, 7, 7.5, 8, 8.5, 9, 9.5, 10];
const VIDEO_SPEEDS: readonly number[] = [0.5, 1, 1.5, 2];

interface DraftContestant {
  id: string;
  codename: string;
  avatarColor: string;
  avatarShape: string;
  engine: AiEngineId;
  model: string;
  accountProfileId?: string | null;
  effortLevel: EffortLevel;
  useSystemPrompt: boolean;
  workflow: ArenaContestantWorkflowConfig;
}

interface DraftJudge {
  id: string;
  codename: string;
  avatarColor: string;
  avatarShape: string;
  kind: "human" | "ai";
  engine?: AiEngineId;
  model?: string;
  accountProfileId?: string | null;
  effortLevel: EffortLevel;
}

function makeUid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function pickRandomItem<T>(arr: readonly T[], fallback: T): T {
  if (arr.length === 0) return fallback;
  const idx = Math.floor(Math.random() * arr.length);
  return arr[idx] ?? fallback;
}

function generateRandomPersona(usedCodenames: ReadonlySet<string>): {
  codename: string;
  avatarShape: string;
  avatarColor: string;
} {
  const available = BOT_NAME_POOL.filter((name) => !usedCodenames.has(name));
  let codename: string;
  if (available.length > 0) {
    codename = pickRandomItem(available, "Nova");
  } else {
    const base = pickRandomItem(BOT_NAME_POOL, "Nova");
    let suffix = 2;
    while (usedCodenames.has(`${base}${suffix}`)) {
      suffix += 1;
    }
    codename = `${base}${suffix}`;
  }
  const avatarShape = pickRandomItem(GROK_PICKABLE_SHAPES, "squircle");
  const avatarColor = pickRandomItem(AVATAR_COLORS, "blue");
  return { codename, avatarShape, avatarColor };
}

function resolveBrandSlug(model: string, engine?: string | null, vendor?: string | null): string {
  const hay = `${vendor ?? ""} ${model} ${engine ?? ""}`.toLowerCase();
  if (
    hay.includes("claude") ||
    hay.includes("anthropic") ||
    hay.includes("fable") ||
    hay.includes("sonnet") ||
    hay.includes("opus") ||
    hay.includes("haiku")
  ) {
    return "claude";
  }
  if (hay.includes("gemini") || hay.includes("google") || hay.includes("antigravity")) {
    return "gemini";
  }
  if (hay.includes("deepseek")) return "deepseek";
  if (hay.includes("qwen") || hay.includes("alibaba") || hay.includes("tongyi")) return "qwen";
  if (hay.includes("kimi") || hay.includes("moonshot")) return "kimi";
  if (hay.includes("grok") || hay.includes("xai")) return "grok";
  if (hay.includes("glm") || hay.includes("zhipu")) return "glm";
  if (hay.includes("minimax") || hay.includes("hailuo")) return "minimax";
  if (hay.includes("doubao") || hay.includes("bytedance") || hay.includes("seed")) return "bytedance";
  if (hay.includes("hunyuan") || hay.includes("tencent")) return "tencenthy";
  if (hay.includes("step")) return "step";
  if (hay.includes("muse")) return "muse";
  if (hay.includes("gpt") || hay.includes("codex") || hay.includes("openai") || /\bo[134]\b/.test(hay)) {
    return "openai";
  }
  return engine || "openai";
}

function formatEffortLabel(effort?: Bot["effortLevel"]): string {
  switch (effort) {
    case "off":
      return "off";
    case "minimal":
      return "minimal";
    case "low":
      return "low";
    case "medium":
      return "medium";
    case "high":
      return "high";
    case "xhigh":
      return "xhigh";
    case "max":
      return "max";
    default:
      return "medium";
  }
}

function formatWorkModeLabel(mode?: WorkMode): string {
  return WORK_MODE_OPTIONS.find((o) => o.value === mode)?.label ?? "自动";
}

function formatExecutionStyleLabel(style?: ExecutionStyle): string {
  return EXECUTION_STYLE_OPTIONS.find((o) => o.value === style)?.label ?? "自动";
}

function formatVerificationModeLabel(mode?: VerificationMode): string {
  return VERIFICATION_MODE_OPTIONS.find((o) => o.value === mode)?.label ?? "自动";
}

function slotLetter(index: number): string {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  return letters[index] ?? String(index + 1);
}

function formatTimerClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatDurationShort(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0.0s";
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

function formatTokensCompact(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0 tok";
  if (tokens >= 10_000) return `${(tokens / 1000).toFixed(1)}k tok`;
  return `${Math.round(tokens).toLocaleString()} tok`;
}

function formatCostUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(3)}`;
}

function formatTimeAgo(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins} 分钟前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} 小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function resolveArenaMediaUrl(url?: string | null): string | null {
  if (!url || !url.trim()) return null;
  const trimmed = url.trim();
  if (trimmed.startsWith("/") && typeof window !== "undefined" && window.location.protocol === "file:") {
    return `http://127.0.0.1:19300${trimmed}`;
  }
  return trimmed;
}

function isVideoMediaUrl(url: string, explicitKind?: string | null): boolean {
  if (explicitKind === "video") return true;
  if (/^data:video\//i.test(url)) return true;
  if (/\.(mp4|webm|mov|m4v|ogv)(\?|#|$)/i.test(url)) return true;
  return false;
}

function extractPreviewHtmlFallback(outputText: string): string | null {
  if (!outputText) return null;
  const htmlBlock = outputText.match(/```html\s*\n([\s\S]*?)```/i);
  if (htmlBlock?.[1]?.trim()) return htmlBlock[1].trim();
  if (/<!doctype\s+html/i.test(outputText) || /<html[\s>]/i.test(outputText)) {
    const startIdx = outputText.search(/<!doctype\s+html|<html[\s>]/i);
    if (startIdx >= 0) return outputText.slice(startIdx).trim();
  }
  return null;
}

function inspectRunArtifact(run?: ArenaContestantRunState): {
  kind: DetectedArtifactKind;
  mediaUrl: string | null;
  previewHtml: string | null;
  hasCodeDiff: boolean;
} {
  if (!run) {
    return { kind: "text", mediaUrl: null, previewHtml: null, hasCodeDiff: false };
  }
  const mediaUrl = resolveArenaMediaUrl(run.mediaUrl);
  const previewHtml = run.previewHtml?.trim()
    ? run.previewHtml.trim()
    : extractPreviewHtmlFallback(run.outputText);
  const hasCodeDiff = Boolean(run.codeDiff && run.codeDiff.trim());

  if (mediaUrl) {
    if (isVideoMediaUrl(mediaUrl, run.mediaKind)) {
      return { kind: "video", mediaUrl, previewHtml, hasCodeDiff };
    }
    return { kind: "image", mediaUrl, previewHtml, hasCodeDiff };
  }
  if (previewHtml || hasCodeDiff) {
    return { kind: "code", mediaUrl: null, previewHtml, hasCodeDiff };
  }
  return { kind: "text", mediaUrl: null, previewHtml: null, hasCodeDiff: false };
}

function defaultWorkflowConfig(): ArenaContestantWorkflowConfig {
  return {
    skillIds: [],
    workMode: "auto",
    specEnabled: false,
    approvalRequired: false,
    dispatchEffort: "medium",
    executionStyle: "auto",
    verificationMode: "basic",
    verifierModel: null,
  };
}

function suggestPromptTitle(promptText: string): string {
  const firstLine = promptText.trim().split(/\r?\n/)[0]?.trim() ?? "";
  if (!firstLine) return "未命名题目";
  return firstLine.length > 22 ? `${firstLine.slice(0, 22)}…` : firstLine;
}

function AdaptiveVideoPlayer({
  src,
  title,
  compact = false,
}: {
  src: string;
  title?: string;
  compact?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [speed, setSpeed] = useState<number>(1);
  const [muted, setMuted] = useState<boolean>(false);

  const handleSpeed = (nextSpeed: number) => {
    setSpeed(nextSpeed);
    if (videoRef.current) {
      videoRef.current.playbackRate = nextSpeed;
    }
  };

  const handleToggleMute = () => {
    const next = !muted;
    setMuted(next);
    if (videoRef.current) {
      videoRef.current.muted = next;
    }
  };

  const handleFullscreen = () => {
    const el = videoRef.current;
    if (el?.requestFullscreen) {
      void el.requestFullscreen();
    }
  };

  return (
    <div
      className="flex flex-col overflow-hidden rounded-[12px]"
      style={{
        background: "#0B0C0E",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      <video
        ref={videoRef}
        src={src}
        controls
        playsInline
        muted={muted}
        aria-label={title || "视频作品播放器"}
        className="w-full"
        style={{
          maxHeight: compact ? 260 : "62vh",
          background: "#0B0C0E",
          objectFit: "contain",
        }}
      />
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
        style={{
          background: "var(--bg-elevated)",
          borderTop: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex items-center gap-1">
          <span style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)", marginRight: 4 }}>
            倍速
          </span>
          {VIDEO_SPEEDS.map((sp) => (
            <button
              key={sp}
              type="button"
              onClick={() => handleSpeed(sp)}
              className="tp-press rounded-md px-1.5 py-0.5 transition-colors"
              style={{
                fontSize: 11,
                fontWeight: speed === sp ? 500 : 400,
                background: speed === sp ? "var(--ink-primary)" : "transparent",
                color: speed === sp ? "var(--bg-elevated)" : "var(--ink-secondary)",
                border:
                  speed === sp ? "0.5px solid var(--ink-primary)" : "0.5px solid var(--edge-hairline)",
              }}
            >
              {sp}x
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleToggleMute}
            className="tp-press inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              fontSize: 11.5,
              fontWeight: 400,
              color: "var(--ink-secondary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {muted ? <VolumeX size={12} /> : <Volume2 size={12} />}
            <span>{muted ? "已静音" : "静音"}</span>
          </button>
          <button
            type="button"
            onClick={handleFullscreen}
            className="tp-press inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              fontSize: 11.5,
              fontWeight: 400,
              color: "var(--ink-secondary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <Maximize2 size={12} />
            <span>全屏</span>
          </button>
        </div>
      </div>
    </div>
  );
}

function CodeDiffView({ diff }: { diff: string }) {
  const lines = diff.split("\n");
  return (
    <pre
      className="font-mono-code overflow-x-auto rounded-[10px] p-3 text-[12px] leading-[1.6]"
      style={{
        background: "var(--bg-subtle)",
        border: "0.5px solid var(--edge-hairline)",
        margin: 0,
      }}
    >
      {lines.map((line, i) => {
        const isAdd = line.startsWith("+") && !line.startsWith("+++");
        const isDel = line.startsWith("-") && !line.startsWith("---");
        const isHunk =
          line.startsWith("@@") ||
          line.startsWith("diff ") ||
          line.startsWith("+++") ||
          line.startsWith("---");
        return (
          <div
            key={i}
            style={{
              padding: "0 6px",
              borderRadius: 3,
              background: isAdd
                ? "rgba(22, 163, 74, 0.10)"
                : isDel
                  ? "rgba(220, 38, 38, 0.10)"
                  : "transparent",
              color: isAdd
                ? "#15803D"
                : isDel
                  ? "#B91C1C"
                  : isHunk
                    ? "var(--ink-muted)"
                    : "var(--ink-primary)",
            }}
          >
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}

function AdaptiveSubmissionBody({
  run,
  compact = false,
  onOpenFullscreen,
}: {
  run: ArenaContestantRunState | undefined;
  compact?: boolean;
  onOpenFullscreen?: () => void;
}) {
  const artifact = useMemo(() => inspectRunArtifact(run), [run]);
  const [codeTab, setCodeTab] = useState<"preview" | "source" | "notes">(() =>
    artifact.previewHtml ? "preview" : artifact.hasCodeDiff ? "source" : "notes",
  );
  const [imageZoom, setImageZoom] = useState<number>(1);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCodeTab(artifact.previewHtml ? "preview" : artifact.hasCodeDiff ? "source" : "notes");
    setImageZoom(1);
  }, [run?.contestantId, artifact.previewHtml, artifact.hasCodeDiff]);

  if (!run) {
    return (
      <div className="py-10 text-center" style={{ fontSize: 13, color: "var(--ink-muted)" }}>
        暂无作品内容
      </div>
    );
  }

  const handleCopy = async () => {
    const content = run.codeDiff || artifact.previewHtml || run.outputText || "";
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  // Auto-detected Video
  if (artifact.kind === "video" && artifact.mediaUrl) {
    return (
      <div className="flex flex-col gap-3">
        <AdaptiveVideoPlayer src={artifact.mediaUrl} title={run.title} compact={compact} />
        {run.outputText.trim() ? (
          <div
            className="rounded-[12px] p-3.5"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <StreamingMarkdown text={run.outputText} />
          </div>
        ) : null}
      </div>
    );
  }

  // Auto-detected Image
  if (artifact.kind === "image" && artifact.mediaUrl) {
    return (
      <div className="flex flex-col gap-3">
        <div
          className="flex flex-col overflow-hidden rounded-[12px]"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          {!compact ? (
            <div
              className="flex items-center justify-between px-3 py-2"
              style={{
                background: "var(--bg-elevated)",
                borderBottom: "0.5px solid var(--edge-hairline)",
              }}
            >
              <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                缩放 {Math.round(imageZoom * 100)}%
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setImageZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                  className="tp-press inline-flex h-6 w-6 items-center justify-center rounded-md hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--ink-secondary)", border: "0.5px solid var(--edge-hairline)" }}
                  aria-label="缩小图片"
                >
                  <ZoomOut size={12} />
                </button>
                <button
                  type="button"
                  onClick={() => setImageZoom(1)}
                  className="tp-press rounded-md px-2 py-0.5 hover:bg-[var(--bg-hover)]"
                  style={{
                    fontSize: 11,
                    color: "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  100%
                </button>
                <button
                  type="button"
                  onClick={() => setImageZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))}
                  className="tp-press inline-flex h-6 w-6 items-center justify-center rounded-md hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--ink-secondary)", border: "0.5px solid var(--edge-hairline)" }}
                  aria-label="放大图片"
                >
                  <ZoomIn size={12} />
                </button>
              </div>
            </div>
          ) : null}
          <div
            className="flex items-center justify-center overflow-auto p-3"
            style={{ maxHeight: compact ? 300 : "64vh" }}
          >
            <img
              src={artifact.mediaUrl}
              alt={run.title || "图片作品"}
              onClick={() => {
                if (compact && onOpenFullscreen) {
                  onOpenFullscreen();
                } else {
                  setImageZoom((z) => (z === 1 ? 1.5 : 1));
                }
              }}
              style={{
                transform: compact ? undefined : `scale(${imageZoom})`,
                transformOrigin: "center center",
                transition: "transform 160ms ease",
                maxHeight: compact ? 276 : "58vh",
                maxWidth: "100%",
                borderRadius: 8,
                cursor: compact && onOpenFullscreen ? "zoom-in" : imageZoom === 1 ? "zoom-in" : "zoom-out",
              }}
            />
          </div>
        </div>
        {run.outputText.trim() ? (
          <div
            className="rounded-[12px] p-3.5"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <StreamingMarkdown text={run.outputText} />
          </div>
        ) : null}
      </div>
    );
  }

  // Auto-detected Interactive HTML / Code / Diff
  if (artifact.kind === "code") {
    return (
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            className="inline-flex items-center rounded-[9px] p-0.5"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {artifact.previewHtml ? (
              <button
                type="button"
                onClick={() => setCodeTab("preview")}
                className="tp-press rounded-[7px] px-2.5 py-1 transition-colors"
                style={{
                  fontSize: 11.5,
                  fontWeight: codeTab === "preview" ? 500 : 400,
                  background: codeTab === "preview" ? "var(--bg-elevated)" : "transparent",
                  color: codeTab === "preview" ? "var(--ink-primary)" : "var(--ink-secondary)",
                }}
              >
                在线预览
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setCodeTab("source")}
              className="tp-press rounded-[7px] px-2.5 py-1 transition-colors"
              style={{
                fontSize: 11.5,
                fontWeight: codeTab === "source" ? 500 : 400,
                background: codeTab === "source" ? "var(--bg-elevated)" : "transparent",
                color: codeTab === "source" ? "var(--ink-primary)" : "var(--ink-secondary)",
              }}
            >
              代码 / Diff
            </button>
            <button
              type="button"
              onClick={() => setCodeTab("notes")}
              className="tp-press rounded-[7px] px-2.5 py-1 transition-colors"
              style={{
                fontSize: 11.5,
                fontWeight: codeTab === "notes" ? 500 : 400,
                background: codeTab === "notes" ? "var(--bg-elevated)" : "transparent",
                color: codeTab === "notes" ? "var(--ink-primary)" : "var(--ink-secondary)",
              }}
            >
              执行说明
            </button>
          </div>

          <button
            type="button"
            onClick={() => void handleCopy()}
            className="tp-press inline-flex items-center gap-1 rounded-[8px] px-2.5 py-1 transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              fontSize: 11.5,
              color: "var(--ink-secondary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? "已复制" : "复制源码"}</span>
          </button>
        </div>

        {run.error ? (
          <div
            className="flex items-start gap-2 rounded-[9px] px-3 py-2"
            style={{
              background: "rgba(220, 38, 38, 0.06)",
              border: "0.5px solid rgba(220, 38, 38, 0.22)",
              fontSize: 12,
              color: "#B91C1C",
            }}
          >
            <AlertCircle size={13.5} className="mt-0.5 shrink-0" />
            <span>{run.error}</span>
          </div>
        ) : null}

        {codeTab === "preview" && artifact.previewHtml ? (
          <div
            className="overflow-hidden rounded-[12px]"
            style={{
              background: "#ffffff",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <iframe
              sandbox="allow-scripts allow-forms allow-modals"
              srcDoc={artifact.previewHtml}
              title={run.title || "代码在线预览"}
              className="w-full border-0"
              style={{ height: compact ? 360 : "64vh", background: "#ffffff" }}
            />
          </div>
        ) : codeTab === "source" ? (
          <div
            className="flex flex-col gap-3 overflow-y-auto"
            style={{ maxHeight: compact ? 360 : "64vh" }}
          >
            {artifact.hasCodeDiff && run.codeDiff ? (
              <div className="flex flex-col gap-1.5">
                <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                  工作区变更 Diff
                </span>
                <CodeDiffView diff={run.codeDiff} />
              </div>
            ) : null}
            {artifact.previewHtml ? (
              <pre
                className="font-mono-code overflow-x-auto rounded-[10px] p-3 text-[12px] leading-[1.6]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-primary)",
                  margin: 0,
                }}
              >
                <code>{artifact.previewHtml}</code>
              </pre>
            ) : !artifact.hasCodeDiff && run.outputText.trim() ? (
              <pre
                className="font-mono-code overflow-x-auto rounded-[10px] p-3 text-[12px] leading-[1.6]"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-primary)",
                  margin: 0,
                }}
              >
                <code>{run.outputText}</code>
              </pre>
            ) : null}
          </div>
        ) : (
          <div
            className="flex flex-col gap-3 overflow-y-auto"
            style={{ maxHeight: compact ? 360 : "64vh" }}
          >
            {run.stepsLog.length > 0 ? (
              <div
                className="flex flex-col gap-1.5 rounded-[10px] px-3 py-2.5"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                {run.stepsLog.map((step) => (
                  <div key={step.id} className="flex items-start gap-2" style={{ fontSize: 11.5 }}>
                    <span className="mt-0.5 shrink-0">
                      {step.status === "failed" ? (
                        <AlertCircle size={11.5} style={{ color: "#B91C1C" }} />
                      ) : (
                        <Check size={11.5} style={{ color: "#15803D" }} />
                      )}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                      <span style={{ fontWeight: 500, color: "var(--ink-primary)" }}>{step.label}</span>
                      {step.detail ? <span style={{ color: "var(--ink-muted)" }}>{step.detail}</span> : null}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
            {run.outputText.trim() ? (
              <div
                className="rounded-[12px] p-4"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <StreamingMarkdown text={run.outputText} />
              </div>
            ) : (
              <div className="py-6 text-center" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                暂无执行说明
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // Default: Clean Markdown Reader
  return (
    <div className="flex flex-col gap-2.5">
      {!compact ? (
        <div className="flex items-center justify-end">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="tp-press inline-flex items-center gap-1 rounded-[8px] px-2.5 py-1 transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              fontSize: 11.5,
              color: "var(--ink-secondary)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? "已复制" : "复制全文"}</span>
          </button>
        </div>
      ) : null}
      {run.error ? (
        <div
          className="flex items-start gap-2 rounded-[10px] px-3.5 py-2.5"
          style={{
            background: "rgba(220, 38, 38, 0.06)",
            border: "0.5px solid rgba(220, 38, 38, 0.22)",
            fontSize: 12.5,
            lineHeight: 1.5,
            color: "#B91C1C",
          }}
        >
          <AlertCircle size={14} className="mt-0.5 shrink-0" />
          <span>{run.error}</span>
        </div>
      ) : null}
      {run.outputText.trim() ? (
        <div
          className="overflow-y-auto rounded-[12px] p-4"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
            maxHeight: compact ? 340 : undefined,
          }}
        >
          <StreamingMarkdown text={run.outputText} />
        </div>
      ) : !run.error ? (
        <div
          className="rounded-[12px] p-5 text-center"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
            fontSize: 12.5,
            color: "var(--ink-muted)",
          }}
        >
          （空输出）
        </div>
      ) : null}
    </div>
  );
}

export function ArenaV2Workspace({
  engineStatuses,
  selectableModels,
  skills,
  currentUser,
}: ArenaV2WorkspaceProps) {
  const realUserName = currentUser?.name?.trim() || "我";
  const realUserAvatarUrl = currentUser?.avatarUrl ?? undefined;

  // Strictly deduplicated models list by canonical (vendor + modelId) & (vendor + cleanLabel)
  const modelOptions = useMemo<ArenaV2ModelOption[]>(() => {
    const byCanonical = new Map<string, ArenaV2ModelOption>();
    const byVendorLabel = new Map<string, string>();

    const shouldReplace = (
      incoming: ArenaV2ModelOption,
      existing: ArenaV2ModelOption,
      vendor: VendorTabId,
    ): boolean => {
      if (incoming.available !== existing.available) return incoming.available;
      return getArenaEngineRank(incoming.engine, vendor) > getArenaEngineRank(existing.engine, vendor);
    };

    const upsert = (item: ArenaV2ModelOption) => {
      const modelTrim = item.model.trim();
      if (!modelTrim) return;
      const vendor = resolveVendorBucket(modelTrim, item.engine, item.vendor);
      const stem = normalizeCanonicalModelKey(modelTrim) || modelTrim.toLowerCase();
      const canonicalKey = `${vendor}::${stem}`;
      const labelClean = (item.label || modelTrim).trim();
      const labelKey = `${vendor}::${labelClean.toLowerCase()}`;

      const existingKey = byVendorLabel.get(labelKey) ?? canonicalKey;
      const existing = byCanonical.get(existingKey);

      if (!existing) {
        byCanonical.set(canonicalKey, {
          ...item,
          id: `arena_opt_${canonicalKey}`,
          label: labelClean,
        });
        byVendorLabel.set(labelKey, canonicalKey);
        return;
      }

      if (shouldReplace(item, existing, vendor)) {
        byCanonical.set(existingKey, {
          ...item,
          id: `arena_opt_${existingKey}`,
          label: labelClean,
        });
        byVendorLabel.set(labelKey, existingKey);
      }
    };

    for (const item of selectableModels) {
      upsert(item);
    }

    for (const eng of engineStatuses) {
      const connected = isEngineAccountConnected(eng);
      const list =
        eng.models && eng.models.length > 0
          ? eng.models
          : eng.defaultModel
            ? [{ id: eng.defaultModel, label: eng.defaultModelLabel || eng.defaultModel }]
            : [];
      for (const m of list) {
        upsert({
          id: `eng_${eng.engine}_${m.id}`,
          engine: eng.engine,
          model: m.id,
          label: m.label || m.id,
          vendor: eng.label || eng.engine,
          available: connected,
          accountProfileId: eng.activeAccountId ?? null,
        });
      }
    }

    const all = Array.from(byCanonical.values());
    const connected = all.filter((m) => m.available);
    return connected.sort((a, b) => a.label.localeCompare(b.label));
  }, [engineStatuses, selectableModels]);

  // Sessions & history
  const [sessions, setSessions] = useState<ArenaV2Session[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [activeSession, setActiveSession] = useState<ArenaV2Session | null>(null);

  // Prompt Bank state
  const [promptBank, setPromptBank] = useState<ArenaPromptBankItem[]>([]);
  const [promptBankOpen, setPromptBankOpen] = useState(true);
  const [promptDifficulty, setPromptDifficulty] = useState<PromptDifficultyFilter>("all");
  const [savePromptOpen, setSavePromptOpen] = useState(false);
  const [savePromptTitle, setSavePromptTitle] = useState("");
  const [savePromptCategory, setSavePromptCategory] = useState("自定义");
  const [savePromptDifficulty, setSavePromptDifficulty] = useState<PromptDifficulty>("intermediate");
  const [savingPrompt, setSavingPrompt] = useState(false);
  const [promptSavedNotice, setPromptSavedNotice] = useState<string | null>(null);

  // Stage 1: Setup state (starts from 0: 0 contestants, 0 judges)
  const [contestants, setContestants] = useState<DraftContestant[]>([]);
  const [judges, setJudges] = useState<DraftJudge[]>([]);
  const [prompt, setPrompt] = useState("");
  const [starting, setStarting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [editingContestantId, setEditingContestantId] = useState<string | null>(null);
  const [editingJudgeId, setEditingJudgeId] = useState<string | null>(null);
  const [skillSearch, setSkillSearch] = useState("");

  // Stage 2: Running state
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [zoomedPaneId, setZoomedPaneId] = useState<string | null>(null);
  const [expandedTraceIds, setExpandedTraceIds] = useState<Record<string, boolean>>({});
  const [approvingIds, setApprovingIds] = useState<Record<string, boolean>>({});
  const [stoppingIds, setStoppingIds] = useState<Record<string, boolean>>({});

  // Stage 3: Judging & Reveal state
  const [viewerContestantId, setViewerContestantId] = useState<string | null>(null);
  const [humanDraftScores, setHumanDraftScores] = useState<Record<string, number>>({});
  const [humanDraftComments, setHumanDraftComments] = useState<Record<string, string>>({});
  const [submittingHuman, setSubmittingHuman] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [activeSettlementJudgeIds, setActiveSettlementJudgeIds] = useState<string[]>([]);

  const loadSessions = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const list = await desktopApi.fetchArenaV2Sessions();
      setSessions(list);
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  const loadPromptBank = useCallback(async () => {
    const items = await desktopApi.fetchArenaPromptBank();
    setPromptBank(items);
  }, []);

  useEffect(() => {
    void loadSessions();
    void loadPromptBank();
  }, [loadSessions, loadPromptBank]);

  // Poll active session every 1.2s while running or judging
  useEffect(() => {
    if (!activeSession) return;
    if (activeSession.phase !== "running" && activeSession.phase !== "judging") return;

    let cancelled = false;
    const poll = async () => {
      const fresh = await desktopApi.fetchArenaV2Session(activeSession.id);
      if (cancelled || !fresh) return;
      setActiveSession(fresh);
      setSessions((prev) => {
        const idx = prev.findIndex((s) => s.id === fresh.id);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = fresh;
          return next;
        }
        return [fresh, ...prev];
      });
    };

    const interval = window.setInterval(() => {
      void poll();
    }, 1200);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [activeSession?.id, activeSession?.phase]);

  // Smooth 1s ticking clock during running phase
  useEffect(() => {
    if (activeSession?.phase !== "running") return;
    setNowTick(Date.now());
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [activeSession?.id, activeSession?.phase]);

  const activeSessionId = activeSession?.id ?? null;
  const activeSessionPhase = activeSession?.phase ?? null;

  useEffect(() => {
    if (!activeSession) return;
    setActiveSettlementJudgeIds(activeSession.judges.map((j) => j.id));
  }, [activeSessionId, activeSessionPhase === "revealed"]);

  useEffect(() => {
    if (!activeSession) return;
    setZoomedPaneId(null);
    setExpandedTraceIds({});
    setViewerContestantId(null);
    const humanJudge = activeSession.judges.find((j) => j.kind === "human");
    const nextScores: Record<string, number> = {};
    const nextComments: Record<string, string> = {};
    if (humanJudge) {
      for (const sc of activeSession.scores) {
        if (sc.judgeId === humanJudge.id) {
          nextScores[sc.contestantId] = sc.score;
          nextComments[sc.contestantId] = sc.comment;
        }
      }
    }
    setHumanDraftScores(nextScores);
    setHumanDraftComments(nextComments);
  }, [activeSessionId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (editingContestantId) setEditingContestantId(null);
        else if (editingJudgeId) setEditingJudgeId(null);
        else if (viewerContestantId) setViewerContestantId(null);
        else if (zoomedPaneId) setZoomedPaneId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editingContestantId, editingJudgeId, viewerContestantId, zoomedPaneId]);

  // Prompt Bank filtered list by 4 difficulty tiers
  const promptDifficultyCounts = useMemo<Record<PromptDifficultyFilter, number>>(() => {
    const counts: Record<PromptDifficultyFilter, number> = {
      all: promptBank.length,
      beginner: 0,
      intermediate: 0,
      hard: 0,
      expert: 0,
    };
    for (const item of promptBank) {
      const diff: PromptDifficulty = item.difficulty ?? "intermediate";
      counts[diff] += 1;
    }
    return counts;
  }, [promptBank]);

  const filteredPromptBank = useMemo(() => {
    if (promptDifficulty === "all") return promptBank;
    return promptBank.filter((item) => (item.difficulty ?? "intermediate") === promptDifficulty);
  }, [promptBank, promptDifficulty]);

  const handleSaveToPromptBank = async () => {
    const cleanPrompt = prompt.trim();
    const cleanTitle = savePromptTitle.trim() || suggestPromptTitle(cleanPrompt);
    if (!cleanPrompt) return;
    setSavingPrompt(true);
    try {
      const res = await desktopApi.addArenaPromptBankItem({
        title: cleanTitle,
        prompt: cleanPrompt,
        category: savePromptCategory.trim() || "自定义",
        difficulty: savePromptDifficulty,
      });
      if (res.ok && res.item) {
        setPromptBank((prev) => [res.item!, ...prev.filter((p) => p.id !== res.item!.id)]);
        setSavePromptOpen(false);
        setSavePromptTitle("");
        setPromptSavedNotice(`已收藏「${res.item.title}」到题库`);
        window.setTimeout(() => setPromptSavedNotice(null), 2400);
      } else {
        setErrorMsg("收藏到题库失败，请检查本机服务连接");
      }
    } finally {
      setSavingPrompt(false);
    }
  };

  const handleDeletePromptBankItem = async (id: string) => {
    const ok = await desktopApi.deleteArenaPromptBankItem(id);
    if (ok) {
      setPromptBank((prev) => prev.filter((item) => item.id !== id));
    }
  };

  // Setup mutations
  const collectUsedCodenames = (): Set<string> => {
    const used = new Set<string>();
    for (const c of contestants) used.add(c.codename);
    for (const j of judges) used.add(j.codename);
    return used;
  };

  const handleAddContestant = () => {
    if (contestants.length >= 12) return;
    const used = collectUsedCodenames();
    const persona = generateRandomPersona(used);
    const defaultOpt = modelOptions[contestants.length % Math.max(1, modelOptions.length)];
    setContestants((prev) => [
      ...prev,
      {
        id: makeUid("cont"),
        codename: persona.codename,
        avatarColor: persona.avatarColor,
        avatarShape: persona.avatarShape,
        engine: defaultOpt?.engine ?? "openai",
        model: defaultOpt?.model ?? "",
        accountProfileId: defaultOpt?.accountProfileId ?? null,
        effortLevel: "medium",
        useSystemPrompt: false,
        workflow: defaultWorkflowConfig(),
      },
    ]);
  };

  const handleRerollContestantPersona = (id: string) => {
    const used = collectUsedCodenames();
    const persona = generateRandomPersona(used);
    setContestants((prev) =>
      prev.map((c) =>
        c.id === id
          ? {
              ...c,
              codename: persona.codename,
              avatarColor: persona.avatarColor,
              avatarShape: persona.avatarShape,
            }
          : c,
      ),
    );
  };

  const handleUpdateContestant = (id: string, patch: Partial<DraftContestant>) => {
    setContestants((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  };

  const handleUpdateContestantWorkflow = (id: string, patch: Partial<ArenaContestantWorkflowConfig>) => {
    setContestants((prev) =>
      prev.map((c) => (c.id === id ? { ...c, workflow: { ...c.workflow, ...patch } } : c)),
    );
  };

  const handleToggleContestantSkill = (id: string, skillId: string) => {
    setContestants((prev) =>
      prev.map((c) => {
        if (c.id !== id) return c;
        const curr = c.workflow.skillIds ?? [];
        const next = curr.includes(skillId) ? curr.filter((x) => x !== skillId) : [...curr, skillId];
        return { ...c, workflow: { ...c.workflow, skillIds: next } };
      }),
    );
  };

  const handleRemoveContestant = (id: string) => {
    setContestants((prev) => prev.filter((c) => c.id !== id));
    if (editingContestantId === id) {
      setEditingContestantId(null);
    }
  };

  const hasHumanJudgeInDraft = judges.some((j) => j.kind === "human");

  const handleAddJudge = (kind: "human" | "ai") => {
    if (judges.length >= 8) return;
    if (kind === "human" && hasHumanJudgeInDraft) return;
    if (kind === "human") {
      setJudges((prev) => [
        ...prev,
        {
          id: makeUid("jdg_me"),
          codename: realUserName,
          avatarColor: "",
          avatarShape: "",
          kind: "human",
          effortLevel: "medium",
        },
      ]);
      return;
    }
    const used = collectUsedCodenames();
    const persona = generateRandomPersona(used);
    const defaultOpt = modelOptions[0];
    setJudges((prev) => [
      ...prev,
      {
        id: makeUid("jdg_ai"),
        codename: persona.codename,
        avatarColor: persona.avatarColor,
        avatarShape: persona.avatarShape,
        kind: "ai",
        engine: defaultOpt?.engine ?? "openai",
        model: defaultOpt?.model ?? "",
        accountProfileId: defaultOpt?.accountProfileId ?? null,
        effortLevel: "high",
      },
    ]);
  };

  const handleRerollJudgePersona = (id: string) => {
    const used = collectUsedCodenames();
    const persona = generateRandomPersona(used);
    setJudges((prev) =>
      prev.map((j) =>
        j.id === id
          ? {
              ...j,
              codename: persona.codename,
              avatarColor: persona.avatarColor,
              avatarShape: persona.avatarShape,
            }
          : j,
      ),
    );
  };

  const handleUpdateJudge = (id: string, patch: Partial<DraftJudge>) => {
    setJudges((prev) => prev.map((j) => (j.id === id ? { ...j, ...patch } : j)));
  };

  const handleRemoveJudge = (id: string) => {
    setJudges((prev) => prev.filter((j) => j.id !== id));
    if (editingJudgeId === id) {
      setEditingJudgeId(null);
    }
  };

  const handleStartArena = async () => {
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt) {
      setErrorMsg("请输入题目或从题库选择一道题目。");
      return;
    }
    if (contestants.length === 0) {
      setErrorMsg("请至少添加一位参赛选手。");
      return;
    }
    setErrorMsg(null);
    setStarting(true);

    try {
      const payloadContestants: ArenaContestantSpec[] = contestants.map((c) => ({
        id: c.id,
        codename: c.codename.trim() || "Nova",
        avatarColor: c.avatarColor,
        avatarShape: c.avatarShape,
        engine: c.engine,
        model: c.model,
        ...(c.accountProfileId ? { accountProfileId: c.accountProfileId } : {}),
        effortLevel: c.effortLevel,
        useSystemPrompt: c.useSystemPrompt,
        workflow: c.useSystemPrompt ? c.workflow : null,
      })) as ArenaContestantSpec[];

      const fallbackEngine = modelOptions[0]?.engine || "openai";
      const fallbackModel = modelOptions[0]?.model || "gpt-4o";
      const payloadJudges: ArenaJudgeSpec[] = judges.map((j) => ({
        id: j.id,
        codename: j.kind === "human" ? realUserName : j.codename.trim() || "Judge",
        avatarColor: j.kind === "human" ? "" : j.avatarColor,
        avatarShape: j.kind === "human" ? "" : j.avatarShape,
        kind: j.kind,
        ...(j.kind === "ai"
          ? {
              engine: j.engine || fallbackEngine,
              model: j.model || fallbackModel,
              ...(j.accountProfileId ? { accountProfileId: j.accountProfileId } : {}),
              effortLevel: j.effortLevel,
            }
          : {}),
      })) as ArenaJudgeSpec[];

      const res = await desktopApi.createArenaV2Session({
        prompt: cleanPrompt,
        mediaKind: "auto",
        contestants: payloadContestants,
        judges: payloadJudges,
      });

      if (!res.ok || !res.session) {
        setErrorMsg(res.error || "启动实验对比失败，请检查已连接的模型引擎状态。");
        return;
      }

      setActiveSession(res.session);
      setSessions((prev) => [res.session!, ...prev.filter((s) => s.id !== res.session!.id)]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "启动实验对比失败");
    } finally {
      setStarting(false);
    }
  };

  const handleApproveContestant = async (sessionId: string, contestantId: string) => {
    setApprovingIds((prev) => ({ ...prev, [contestantId]: true }));
    setErrorMsg(null);
    try {
      const res = await desktopApi.approveArenaV2Contestant(sessionId, contestantId);
      if (res.ok && res.session) {
        setActiveSession(res.session);
      } else {
        setErrorMsg(res.error || "批准选手操作失败，请稍后重试");
      }
    } finally {
      setApprovingIds((prev) => ({ ...prev, [contestantId]: false }));
    }
  };

  const handleStopContestant = async (sessionId: string, contestantId: string) => {
    setStoppingIds((prev) => ({ ...prev, [contestantId]: true }));
    setErrorMsg(null);
    try {
      const res = await desktopApi.stopArenaV2Contestant(sessionId, contestantId);
      if (res.ok && res.session) {
        setActiveSession(res.session);
        setSessions((prev) => prev.map((s) => (s.id === res.session!.id ? res.session! : s)));
      } else {
        setErrorMsg(res.error || "停止选手运行失败，请稍后重试");
      }
    } finally {
      setStoppingIds((prev) => ({ ...prev, [contestantId]: false }));
    }
  };

  const handleSubmitHumanScores = async () => {
    if (!activeSession) return;
    const scoreItems = activeSession.contestants
      .map((c) => {
        const val = humanDraftScores[c.id];
        if (typeof val !== "number" || !Number.isFinite(val)) return null;
        return {
          contestantId: c.id,
          score: val,
          comment: (humanDraftComments[c.id] ?? "").trim(),
        };
      })
      .filter((x): x is { contestantId: string; score: number; comment: string } => Boolean(x));

    if (scoreItems.length === 0) return;
    setSubmittingHuman(true);
    setErrorMsg(null);
    try {
      const res = await desktopApi.submitArenaV2HumanScores(activeSession.id, scoreItems);
      if (res.ok && res.session) {
        setActiveSession(res.session);
        setSessions((prev) => prev.map((s) => (s.id === res.session!.id ? res.session! : s)));
      } else {
        setErrorMsg(res.error || "提交人工评分失败，请稍后重试");
      }
    } finally {
      setSubmittingHuman(false);
    }
  };

  const handleRevealNow = async () => {
    if (!activeSession) return;
    setRevealing(true);
    setErrorMsg(null);
    try {
      const res = await desktopApi.revealArenaV2Session(activeSession.id);
      if (res.ok && res.session) {
        setActiveSession(res.session);
        setSessions((prev) => prev.map((s) => (s.id === res.session!.id ? res.session! : s)));
      } else {
        setErrorMsg(res.error || "揭晓盲测结果失败，请稍后重试");
      }
    } finally {
      setRevealing(false);
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    const ok = await desktopApi.deleteArenaV2Session(sessionId);
    if (!ok) return;
    setSessions((prev) => prev.filter((s) => s.id !== sessionId));
    if (activeSession?.id === sessionId) {
      setActiveSession(null);
    }
  };

  const lookupModelLabel = useCallback(
    (modelSlug: string, engine?: string): string => {
      const found = modelOptions.find(
        (m) => m.model.toLowerCase() === modelSlug.toLowerCase() && (!engine || m.engine === engine),
      );
      if (found) return found.label;
      const loose = modelOptions.find((m) => m.model.toLowerCase() === modelSlug.toLowerCase());
      return loose?.label ?? modelSlug;
    },
    [modelOptions],
  );

  // Live recalculated settlement leaderboard based on checked judges
  const revealedLeaderboard = useMemo(() => {
    if (!activeSession || activeSession.phase !== "revealed") return [];
    const selectedSet = new Set(activeSettlementJudgeIds);
    const items = activeSession.contestants.map((contestant, originalIdx) => {
      const run = activeSession.runs[contestant.id];
      const matchingScores = activeSession.scores.filter(
        (s) => s.contestantId === contestant.id && selectedSet.has(s.judgeId),
      );
      const avg =
        matchingScores.length > 0
          ? matchingScores.reduce((acc, s) => acc + s.score, 0) / matchingScores.length
          : null;
      return {
        contestant,
        originalIdx,
        slot: slotLetter(originalIdx),
        run,
        matchingScores,
        avgScore: avg,
      };
    });

    items.sort((a, b) => {
      if (a.avgScore !== null && b.avgScore !== null && b.avgScore !== a.avgScore) {
        return b.avgScore - a.avgScore;
      }
      if (a.avgScore !== null && b.avgScore === null) return -1;
      if (a.avgScore === null && b.avgScore !== null) return 1;
      return a.originalIdx - b.originalIdx;
    });
    return items;
  }, [activeSession, activeSettlementJudgeIds]);

  const humanJudgeInActive = activeSession?.judges.find((j) => j.kind === "human") ?? null;
  const humanJudgeSubmitted = humanJudgeInActive
    ? activeSession?.judgeStatuses[humanJudgeInActive.id] === "done"
    : false;
  const allSubmissionsScoredByHuman =
    Boolean(activeSession) &&
    activeSession!.contestants.every((c) => typeof humanDraftScores[c.id] === "number");

  // Fullscreen viewer state
  const viewerIndex = activeSession
    ? activeSession.contestants.findIndex((c) => c.id === viewerContestantId)
    : -1;
  const viewerContestant =
    activeSession && viewerIndex >= 0 ? activeSession.contestants[viewerIndex] ?? null : null;
  const viewerRun =
    activeSession && viewerContestant ? activeSession.runs[viewerContestant.id] : undefined;
  const isViewerBlind = activeSession?.phase === "judging";

  const splitGridClass = useMemo(() => {
    const count = activeSession?.contestants.length ?? 2;
    if (zoomedPaneId) return "grid-cols-1";
    if (count <= 1) return "grid-cols-1";
    if (count === 2) return "grid-cols-1 md:grid-cols-2";
    return "grid-cols-1 md:grid-cols-2 xl:grid-cols-3";
  }, [activeSession?.contestants.length, zoomedPaneId]);

  const blindGridClass = useMemo(() => {
    const count = activeSession?.contestants.length ?? 2;
    if (count <= 1) return "grid-cols-1";
    if (count === 2) return "grid-cols-1 md:grid-cols-2";
    return "grid-cols-1 md:grid-cols-2 xl:grid-cols-3";
  }, [activeSession?.contestants.length]);

  const resetToNewSetup = () => {
    setActiveSession(null);
    setContestants([]);
    setJudges([]);
    setPrompt("");
    setErrorMsg(null);
    setZoomedPaneId(null);
    setExpandedTraceIds({});
    setViewerContestantId(null);
    setEditingContestantId(null);
    setEditingJudgeId(null);
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Slim Workspace Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          {activeSession ? (
            <>
              <button
                type="button"
                onClick={resetToNewSetup}
                className="tp-press inline-flex items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  fontSize: 12,
                  fontWeight: 500,
                  background: "var(--bg-elevated)",
                  color: "var(--ink-primary)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <ChevronLeft size={13} />
                <span>新建对比</span>
              </button>

              <span
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1"
                style={{
                  fontSize: 11.5,
                  fontWeight: 500,
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  color: "var(--ink-primary)",
                }}
              >
                <span
                  className={cn(
                    "inline-block h-1.5 w-1.5 rounded-full",
                    activeSession.phase === "running" || activeSession.phase === "judging"
                      ? "animate-pulse"
                      : "",
                  )}
                  style={{
                    background:
                      activeSession.phase === "revealed"
                        ? "#16A34A"
                        : activeSession.phase === "judging"
                          ? "#D97706"
                          : "var(--ink-primary)",
                  }}
                />
                <span>
                  {activeSession.phase === "running"
                    ? "分屏直播"
                    : activeSession.phase === "judging"
                      ? "盲评验收"
                      : "揭晓结算"}
                </span>
              </span>

              <span
                className="truncate"
                style={{
                  fontSize: 12.5,
                  fontWeight: 400,
                  color: "var(--ink-secondary)",
                  maxWidth: 520,
                }}
                title={activeSession.prompt}
              >
                {activeSession.prompt}
              </span>
            </>
          ) : (
            <div className="flex items-baseline gap-2.5">
              <span style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                新建实验对比
              </span>
              <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
                自由搭配选手与评委，自动识别产出形态，10 分制盲评结算
              </span>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            setHistoryOpen((v) => !v);
            if (!historyOpen) void loadSessions();
          }}
          className="tp-press inline-flex items-center gap-1.5 rounded-[9px] px-3 py-1.5 transition-colors hover:bg-[var(--bg-hover)]"
          style={{
            fontSize: 12,
            fontWeight: historyOpen ? 500 : 400,
            background: historyOpen ? "var(--bg-subtle)" : "var(--bg-elevated)",
            color: "var(--ink-primary)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <History size={13} />
          <span>历史记录</span>
          {sessions.length > 0 ? (
            <span
              className="tp-tabular rounded-full px-1.5"
              style={{
                fontSize: 10.5,
                background: "var(--bg-subtle)",
                color: "var(--ink-secondary)",
              }}
            >
              {sessions.length}
            </span>
          ) : null}
        </button>
      </div>

      {/* Lightweight Collapsible History Drawer */}
      {historyOpen ? (
        <section
          className="flex flex-col gap-3 rounded-[14px] p-4"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex items-center justify-between">
            <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
              历史对比记录
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void loadSessions()}
                className="tp-press inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-[var(--bg-hover)]"
                style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}
              >
                <RefreshCw size={11.5} className={loadingHistory ? "animate-spin" : ""} />
                <span>刷新</span>
              </button>
              <button
                type="button"
                onClick={() => setHistoryOpen(false)}
                className="tp-press inline-flex h-6 w-6 items-center justify-center rounded-md hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--ink-muted)" }}
                aria-label="收起历史记录"
              >
                <X size={13} />
              </button>
            </div>
          </div>

          {sessions.length === 0 ? (
            <div className="py-5 text-center" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
              暂无历史实验记录
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
              {sessions.slice(0, 12).map((s) => {
                const selected = activeSession?.id === s.id;
                return (
                  <div
                    key={s.id}
                    className="group flex items-center justify-between gap-2 rounded-[11px] px-3 py-2.5 transition-colors"
                    style={{
                      background: selected ? "var(--bg-subtle)" : "var(--bg-elevated)",
                      border: selected
                        ? "1px solid var(--ink-primary)"
                        : "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveSession(s);
                        setHistoryOpen(false);
                      }}
                      className="flex min-w-0 flex-1 flex-col gap-1 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{
                            background:
                              s.phase === "revealed"
                                ? "#16A34A"
                                : s.phase === "judging"
                                  ? "#D97706"
                                  : "var(--ink-primary)",
                          }}
                        />
                        <span
                          className="truncate"
                          style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}
                        >
                          {s.prompt}
                        </span>
                      </div>
                      <div
                        className="tp-tabular flex flex-wrap items-center gap-2"
                        style={{ fontSize: 11, color: "var(--ink-muted)" }}
                      >
                        <span>{s.contestants.length} 选手</span>
                        <span>·</span>
                        <span>{s.judges.length} 评委</span>
                        <span>·</span>
                        <span>{formatTimeAgo(s.createdAt)}</span>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteSession(s.id)}
                      className="tp-press inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md opacity-55 transition-opacity hover:bg-[var(--bg-hover)] hover:opacity-100"
                      style={{ color: "var(--ink-muted)" }}
                      aria-label="删除记录"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : null}

      {/* ================================================================= */}
      {/* STAGE 1: PREPARATION (STARTS FROM 0)                              */}
      {/* ================================================================= */}
      {!activeSession ? (
        <div className="flex w-full flex-col gap-5">
          {/* Section A: 选手 */}
          <section
            className="flex flex-col gap-4 rounded-[16px] p-5"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 style={{ margin: 0, fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                  选手
                </h3>
                <span
                  className="tp-tabular rounded-full px-2 py-0.5"
                  style={{
                    fontSize: 11,
                    fontWeight: 400,
                    background: "var(--bg-elevated)",
                    color: "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {contestants.length} 位
                </span>
              </div>
              <Button
                size="xs"
                variant="secondary"
                disabled={contestants.length >= 12}
                onClick={handleAddContestant}
              >
                <Plus size={12.5} />
                <span>添加选手</span>
              </Button>
            </div>

            {contestants.length === 0 ? (
              <div
                className="flex flex-col items-center justify-center gap-2.5 rounded-[12px] py-8"
                style={{
                  background: "var(--bg-canvas)",
                  border: "0.5px dashed var(--edge-strong)",
                }}
              >
                <span style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                  暂无参赛选手，点击添加组建你的盲测阵容
                </span>
                <Button size="xs" variant="primary" onClick={handleAddContestant}>
                  <Plus size={12} />
                  <span>添加选手</span>
                </Button>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {contestants.map((c) => {
                  const brandSlug = resolveBrandSlug(c.model, c.engine);
                  const modelLabel = lookupModelLabel(c.model, c.engine);
                  const selectedSkillCount = c.workflow.skillIds?.length ?? 0;

                  return (
                    <div
                      key={c.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        setSkillSearch("");
                        setEditingContestantId(c.id);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setSkillSearch("");
                          setEditingContestantId(c.id);
                        }
                      }}
                      className="group relative flex cursor-pointer flex-col gap-3 rounded-[14px] p-4 text-left transition-all hover:border-[var(--edge-strong)] hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--ink-primary)]/20"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      {/* Hover Delete Icon */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemoveContestant(c.id);
                        }}
                        className="tp-press absolute top-3 right-3 inline-flex h-6 w-6 items-center justify-center rounded-md opacity-0 transition-opacity hover:bg-[var(--bg-hover)] group-hover:opacity-100 focus-visible:opacity-100"
                        style={{ color: "var(--ink-muted)" }}
                        aria-label={`移除选手 ${c.codename}`}
                        title="移除选手"
                      >
                        <Trash2 size={12.5} />
                      </button>

                      {/* Large Avatar + Prominent English Codename */}
                      <div className="flex items-center gap-3 pr-6">
                        <BotAvatar
                          bot={{
                            id: c.id,
                            name: c.codename,
                            avatarShape: c.avatarShape,
                            avatarColor: c.avatarColor,
                          }}
                          size={44}
                          staticOnly
                          bleed={false}
                        />
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span
                            className="truncate"
                            style={{
                              fontSize: 15,
                              fontWeight: 500,
                              color: "var(--ink-primary)",
                              lineHeight: 1.25,
                            }}
                          >
                            {c.codename}
                          </span>
                          <div className="flex min-w-0 items-center gap-1.5">
                            <BrandLogo slug={brandSlug} name={modelLabel} size={16} iconSize={10} />
                            <span
                              className="truncate"
                              style={{
                                fontSize: 12.5,
                                fontWeight: 400,
                                color: "var(--ink-secondary)",
                              }}
                            >
                              {modelLabel}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Subtle Mode + Effort Pills */}
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <span
                          className="inline-flex h-[22px] items-center rounded-full px-2"
                          style={{
                            fontSize: 11,
                            fontWeight: c.useSystemPrompt ? 500 : 400,
                            background: c.useSystemPrompt ? "var(--ink-primary)" : "var(--bg-elevated)",
                            color: c.useSystemPrompt ? "var(--bg-canvas)" : "var(--ink-secondary)",
                            border: c.useSystemPrompt
                              ? "0.5px solid var(--ink-primary)"
                              : "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          {c.useSystemPrompt
                            ? selectedSkillCount > 0
                              ? `工作流 · ${selectedSkillCount} 技能`
                              : "工作流"
                            : "原生"}
                        </span>
                        <span
                          className="inline-flex h-[22px] items-center rounded-full px-2"
                          style={{
                            fontSize: 11,
                            fontWeight: 400,
                            background: "var(--bg-elevated)",
                            color: "var(--ink-tertiary)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          思考·{formatEffortLabel(c.effortLevel)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section B: 评委 */}
          <section
            className="flex flex-col gap-4 rounded-[16px] p-5"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 style={{ margin: 0, fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                  评委
                </h3>
                <span
                  className="tp-tabular rounded-full px-2 py-0.5"
                  style={{
                    fontSize: 11,
                    fontWeight: 400,
                    background: "var(--bg-elevated)",
                    color: "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {judges.length} 位
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                {!hasHumanJudgeInDraft ? (
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={judges.length >= 8}
                    onClick={() => handleAddJudge("human")}
                  >
                    <User size={12} />
                    <span>添加自己</span>
                  </Button>
                ) : null}
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={judges.length >= 8}
                  onClick={() => handleAddJudge("ai")}
                >
                  <Plus size={12.5} />
                  <span>添加 AI 评委</span>
                </Button>
              </div>
            </div>

            {judges.length === 0 ? (
              <div
                className="rounded-[12px] px-4 py-4 text-center"
                style={{
                  background: "var(--bg-canvas)",
                  border: "0.5px dashed var(--edge-strong)",
                  fontSize: 12,
                  color: "var(--ink-muted)",
                }}
              >
                未添加评委时，全部选手完成后将直接揭晓作品结果。
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {judges.map((j) => {
                  const isHuman = j.kind === "human";
                  const brandSlug = !isHuman ? resolveBrandSlug(j.model ?? "", j.engine) : "";
                  const modelLabel = !isHuman ? lookupModelLabel(j.model ?? "", j.engine) : "";

                  if (isHuman) {
                    return (
                      <div
                        key={j.id}
                        className="group relative flex items-center gap-3 rounded-[14px] p-3.5"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <PersonAvatar
                          name={realUserName}
                          avatarUrl={realUserAvatarUrl}
                          size={36}
                        />
                        <div className="flex min-w-0 flex-1 flex-col gap-1 pr-6">
                          <span
                            className="truncate"
                            style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
                          >
                            {realUserName}
                          </span>
                          <span
                            className="inline-flex w-fit items-center rounded-full px-2 py-0.5"
                            style={{
                              fontSize: 10.5,
                              fontWeight: 400,
                              background: "var(--bg-elevated)",
                              color: "var(--ink-secondary)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            自己 · 人类盲评
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveJudge(j.id)}
                          className="tp-press absolute top-2.5 right-2.5 inline-flex h-6 w-6 items-center justify-center rounded-md opacity-0 transition-opacity hover:bg-[var(--bg-hover)] group-hover:opacity-100 focus-visible:opacity-100"
                          style={{ color: "var(--ink-muted)" }}
                          aria-label="移除评委"
                        >
                          <Trash2 size={12.5} />
                        </button>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={j.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => setEditingJudgeId(j.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setEditingJudgeId(j.id);
                        }
                      }}
                      className="group relative flex cursor-pointer items-center gap-3 rounded-[14px] p-3.5 text-left transition-all hover:border-[var(--edge-strong)] hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--ink-primary)]/20"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <BotAvatar
                        bot={{
                          id: j.id,
                          name: j.codename,
                          avatarShape: j.avatarShape,
                          avatarColor: j.avatarColor,
                        }}
                        size={36}
                        staticOnly
                        bleed={false}
                      />
                      <div className="flex min-w-0 flex-1 flex-col gap-1 pr-6">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="truncate"
                            style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
                          >
                            {j.codename}
                          </span>
                          <span
                            className="shrink-0 rounded-full px-1.5 py-0.5"
                            style={{
                              fontSize: 10.5,
                              fontWeight: 400,
                              color: "var(--ink-tertiary)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            思考·{formatEffortLabel(j.effortLevel)}
                          </span>
                        </div>
                        <div className="flex min-w-0 items-center gap-1.5">
                          <BrandLogo slug={brandSlug} name={modelLabel} size={15} iconSize={9.5} />
                          <span
                            className="truncate"
                            style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-secondary)" }}
                          >
                            {modelLabel}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemoveJudge(j.id);
                        }}
                        className="tp-press absolute top-2.5 right-2.5 inline-flex h-6 w-6 items-center justify-center rounded-md opacity-0 transition-opacity hover:bg-[var(--bg-hover)] group-hover:opacity-100 focus-visible:opacity-100"
                        style={{ color: "var(--ink-muted)" }}
                        aria-label={`移除评委 ${j.codename}`}
                        title="移除评委"
                      >
                        <Trash2 size={12.5} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section C: 题目与题库 */}
          <section
            className="flex flex-col gap-4 rounded-[16px] p-5"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 style={{ margin: 0, fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                  题目与题库
                </h3>
                {promptSavedNotice ? (
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5"
                    style={{
                      fontSize: 11,
                      fontWeight: 500,
                      background: "var(--bg-elevated)",
                      color: "var(--status-online)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <Check size={11} />
                    <span>{promptSavedNotice}</span>
                  </span>
                ) : null}
              </div>

              <div className="flex items-center gap-1.5">
                {prompt.trim().length > 0 ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      if (!savePromptOpen) {
                        setSavePromptTitle(suggestPromptTitle(prompt));
                        setSavePromptCategory("自定义");
                        setSavePromptDifficulty("intermediate");
                      }
                      setSavePromptOpen((v) => !v);
                    }}
                  >
                    <Bookmark size={12} />
                    <span>收藏到题库</span>
                  </Button>
                ) : null}
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() => setPromptBankOpen((v) => !v)}
                >
                  <BookOpen size={12} />
                  <span>{promptBankOpen ? "收起题库" : `题库 (${promptBank.length})`}</span>
                </Button>
              </div>
            </div>

            {/* Inline Save Custom Prompt Strip (with Difficulty Tier & Category Pills) */}
            {savePromptOpen ? (
              <div
                className="flex flex-col gap-3 rounded-[12px] p-3.5"
                style={{
                  background: "var(--bg-canvas)",
                  border: "0.5px solid var(--edge-strong)",
                }}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={savePromptTitle}
                    onChange={(e) => setSavePromptTitle(e.target.value)}
                    placeholder="题目标题…"
                    className="tp-input min-w-[200px] flex-1"
                    style={{ height: 30, fontSize: 12.5, background: "var(--bg-elevated)" }}
                  />
                  <div
                    className="inline-flex items-center gap-0.5 rounded-[8px] p-0.5"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    {DIFFICULTY_TIERS.map((tier) => {
                      const active = savePromptDifficulty === tier.id;
                      return (
                        <button
                          key={tier.id}
                          type="button"
                          onClick={() => setSavePromptDifficulty(tier.id)}
                          className="tp-press h-6 rounded-[6px] border-0 px-2.5 cursor-pointer outline-none transition-colors"
                          style={{
                            fontSize: 11.5,
                            fontWeight: active ? 500 : 400,
                            background: active ? "var(--ink-primary)" : "transparent",
                            color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                          }}
                        >
                          {tier.label}
                        </button>
                      );
                    })}
                  </div>
                  <Button
                    size="xs"
                    variant="primary"
                    disabled={savingPrompt || !prompt.trim()}
                    onClick={() => void handleSaveToPromptBank()}
                  >
                    {savingPrompt ? <Loader2 size={11.5} className="animate-spin" /> : <Check size={11.5} />}
                    <span>保存</span>
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setSavePromptOpen(false)}>
                    取消
                  </Button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span style={{ fontSize: 11, color: "var(--ink-muted)", marginRight: 2 }}>
                    分类
                  </span>
                  {PROMPT_SAVE_CATEGORIES.map((cat) => {
                    const active = savePromptCategory === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setSavePromptCategory(cat)}
                        className="tp-press inline-flex h-[22px] items-center rounded-full px-2.5 transition-colors cursor-pointer"
                        style={{
                          fontSize: 11,
                          fontWeight: active ? 500 : 400,
                          background: active ? "var(--ink-primary)" : "var(--bg-elevated)",
                          color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                          border: active
                            ? "0.5px solid var(--ink-primary)"
                            : "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        {cat}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* 24-Prompt Bank with 4 Difficulty Tiers */}
            {promptBankOpen && promptBank.length > 0 ? (
              <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="题库难度筛选">
                    {DIFFICULTY_FILTERS.map((tier) => {
                      const active = promptDifficulty === tier.id;
                      const count = promptDifficultyCounts[tier.id];
                      return (
                        <button
                          key={tier.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setPromptDifficulty(tier.id)}
                          className="tp-press inline-flex h-[26px] items-center gap-1.5 rounded-full px-3 transition-colors cursor-pointer"
                          style={{
                            fontSize: 12,
                            fontWeight: active ? 500 : 400,
                            background: active ? "var(--ink-primary)" : "var(--bg-elevated)",
                            color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                            border: active
                              ? "0.5px solid var(--ink-primary)"
                              : "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <span>{tier.label}</span>
                          <span
                            className="tp-tabular"
                            style={{ fontSize: 10.5, opacity: active ? 0.8 : 0.6 }}
                          >
                            {count}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                    点击题目一键填入
                  </span>
                </div>

                {filteredPromptBank.length === 0 ? (
                  <div
                    className="rounded-[12px] py-6 text-center"
                    style={{
                      background: "var(--bg-canvas)",
                      border: "0.5px dashed var(--edge-hairline)",
                      fontSize: 12,
                      color: "var(--ink-muted)",
                    }}
                  >
                    该难度下暂无题目
                  </div>
                ) : (
                  <div className="grid max-h-[320px] grid-cols-1 gap-2.5 overflow-y-auto pr-0.5 sm:grid-cols-2 lg:grid-cols-3">
                    {filteredPromptBank.map((item) => {
                      const isSelected = prompt.trim() === item.prompt.trim();
                      const diffLabel = formatDifficultyLabel(item.difficulty);
                      return (
                        <div
                          key={item.id}
                          className="group relative flex flex-col justify-between gap-2 rounded-[12px] p-3 transition-colors hover:border-[var(--edge-strong)] hover:bg-[var(--bg-hover)]"
                          style={{
                            background: "var(--bg-elevated)",
                            border: isSelected
                              ? "1px solid var(--ink-primary)"
                              : "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setPrompt(item.prompt);
                              if (errorMsg) setErrorMsg(null);
                            }}
                            className="flex flex-1 flex-col gap-1.5 text-left cursor-pointer"
                          >
                            <div className="flex flex-wrap items-center gap-1.5 pr-5">
                              <span
                                className="inline-flex h-[18px] items-center rounded-full px-1.5"
                                style={{
                                  fontSize: 10,
                                  fontWeight: 500,
                                  background: "var(--bg-subtle)",
                                  color: "var(--ink-secondary)",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                {diffLabel}
                              </span>
                              <span
                                className="inline-flex h-[18px] items-center rounded-full px-1.5"
                                style={{
                                  fontSize: 10,
                                  fontWeight: 400,
                                  color: "var(--ink-tertiary)",
                                  border: "0.5px solid var(--edge-hairline)",
                                }}
                              >
                                {item.category}
                              </span>
                              {!item.isBuiltin ? (
                                <span style={{ fontSize: 10, color: "var(--ink-muted)" }}>已收藏</span>
                              ) : null}
                            </div>

                            <span
                              className="truncate"
                              style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}
                              title={item.title}
                            >
                              {item.title}
                            </span>

                            <span
                              className="line-clamp-2"
                              style={{
                                fontSize: 11.5,
                                fontWeight: 400,
                                color: "var(--ink-muted)",
                                lineHeight: 1.45,
                              }}
                            >
                              {item.prompt}
                            </span>
                          </button>

                          {!item.isBuiltin ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleDeletePromptBankItem(item.id);
                              }}
                              className="tp-press absolute top-2.5 right-2.5 inline-flex h-5 w-5 items-center justify-center rounded opacity-0 transition-opacity hover:bg-[var(--bg-hover)] group-hover:opacity-100"
                              style={{ color: "var(--ink-muted)" }}
                              title="从题库移除"
                              aria-label={`移除收藏题目 ${item.title}`}
                            >
                              <Trash2 size={11} />
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : null}

            {/* Clean Prompt Textarea */}
            <textarea
              value={prompt}
              onChange={(e) => {
                setPrompt(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void handleStartArena();
                }
              }}
              rows={4}
              placeholder="输入你想对比的任意题目、任务指令或创作要求（系统将自动识别代码预览、图文、视频或文本产物）…"
              className="tp-input w-full resize-y"
              style={{
                padding: "12px 14px",
                fontSize: 13.5,
                lineHeight: 1.6,
                minHeight: 108,
                background: "var(--bg-canvas)",
              }}
            />

            {errorMsg ? (
              <div
                className="flex items-center gap-2 rounded-[9px] px-3 py-2"
                style={{
                  background: "rgba(220, 38, 38, 0.06)",
                  border: "0.5px solid rgba(220, 38, 38, 0.22)",
                  fontSize: 12,
                  color: "#B91C1C",
                }}
              >
                <AlertCircle size={13.5} />
                <span>{errorMsg}</span>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <span className="tp-tabular" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                {contestants.length} 位选手 · {judges.length} 位评委（⌘ + Enter 快速开始）
              </span>
              <Button
                size="md"
                variant="primary"
                disabled={starting || contestants.length === 0 || !prompt.trim()}
                onClick={() => void handleStartArena()}
              >
                {starting ? <Loader2 size={14} className="animate-spin" /> : <Play size={13.5} />}
                <span>{starting ? "正在启动…" : "开始对比"}</span>
              </Button>
            </div>
          </section>
        </div>
      ) : null}

      {/* ================================================================= */}
      {/* STAGE 2: LIVE SPLIT-SCREEN EXECUTION                              */}
      {/* ================================================================= */}
      {activeSession && activeSession.phase === "running" ? (
        <div className="flex flex-col gap-4">
          {(() => {
            const doneCount = activeSession.contestants.filter((c) => {
              const st = activeSession.runs[c.id]?.status;
              return st === "done" || st === "failed";
            }).length;
            const awaitingCount = activeSession.contestants.filter(
              (c) => activeSession.runs[c.id]?.status === "awaiting_approval",
            ).length;
            return (
              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] px-4 py-2.5"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  fontSize: 12,
                  color: "var(--ink-secondary)",
                }}
              >
                <div className="flex items-center gap-3">
                  <Loader2 size={13} className="animate-spin" style={{ color: "var(--ink-primary)" }} />
                  <span className="tp-tabular" style={{ fontWeight: 500, color: "var(--ink-primary)" }}>
                    已完成 {doneCount} / {activeSession.contestants.length}
                  </span>
                  {awaitingCount > 0 ? (
                    <span
                      className="rounded-full px-2 py-0.5"
                      style={{
                        fontSize: 11,
                        fontWeight: 500,
                        background: "rgba(217, 119, 6, 0.12)",
                        color: "#B45309",
                      }}
                    >
                      {awaitingCount} 位等待审批
                    </span>
                  ) : null}
                </div>
                <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                  全部选手完成后自动隐藏身份进入盲评验收
                </span>
              </div>
            );
          })()}

          <div className={cn("grid gap-3.5", splitGridClass)}>
            {activeSession.contestants
              .filter((c) => !zoomedPaneId || zoomedPaneId === c.id)
              .map((c) => {
                const run = activeSession.runs[c.id];
                const status = run?.status ?? "pending";
                const liveMs =
                  status === "running" || status === "awaiting_approval"
                    ? Math.max(run?.durationMs ?? 0, run?.startedAt ? nowTick - run.startedAt : 0)
                    : run?.durationMs ?? 0;
                const isZoomed = zoomedPaneId === c.id;
                const traceExpanded = Boolean(expandedTraceIds[c.id]);
                const artifact = inspectRunArtifact(run);
                const latestStep = run?.stepsLog?.[run.stepsLog.length - 1] ?? null;

                return (
                  <article
                    key={c.id}
                    className="flex flex-col overflow-hidden rounded-[14px]"
                    style={{
                      background: "var(--bg-elevated)",
                      border:
                        status === "awaiting_approval"
                          ? "1px solid rgba(217, 119, 6, 0.5)"
                          : "0.5px solid var(--edge-hairline)",
                      minHeight: isZoomed ? 560 : 440,
                      maxHeight: isZoomed ? "78vh" : 600,
                    }}
                  >
                    {/* Pane Header */}
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5"
                      style={{
                        borderBottom: "0.5px solid var(--edge-hairline)",
                        background: "var(--bg-elevated)",
                      }}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <BotAvatar
                          bot={{
                            id: c.id,
                            name: c.codename,
                            avatarShape: c.avatarShape,
                            avatarColor: c.avatarColor,
                          }}
                          size={24}
                          staticOnly
                          bleed={false}
                        />
                        <span
                          className="truncate"
                          style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
                        >
                          {c.codename}
                        </span>
                        <span
                          className="rounded-full px-2 py-0.5"
                          style={{
                            fontSize: 10.5,
                            fontWeight: 400,
                            background: "var(--bg-subtle)",
                            color: "var(--ink-secondary)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          {c.useSystemPrompt ? "工作流" : "原生"}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <div
                          className="tp-tabular flex items-center gap-2"
                          style={{ fontSize: 11, color: "var(--ink-muted)" }}
                        >
                          <span className="inline-flex items-center gap-1">
                            <Clock size={11} />
                            {formatTimerClock(liveMs)}
                          </span>
                          <span>{formatTokensCompact(run?.tokens ?? 0)}</span>
                          <span>{formatCostUsd(run?.estimatedUsd ?? 0)}</span>
                        </div>

                        <span
                          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                          style={{
                            fontSize: 10.5,
                            fontWeight: 500,
                            background:
                              status === "done"
                                ? "rgba(22, 163, 74, 0.10)"
                                : status === "awaiting_approval"
                                  ? "rgba(217, 119, 6, 0.12)"
                                  : status === "failed"
                                    ? "rgba(220, 38, 38, 0.10)"
                                    : "var(--bg-subtle)",
                            color:
                              status === "done"
                                ? "#15803D"
                                : status === "awaiting_approval"
                                  ? "#B45309"
                                  : status === "failed"
                                    ? "#B91C1C"
                                    : "var(--ink-secondary)",
                          }}
                        >
                          {status === "running" ? (
                            <Loader2 size={10} className="animate-spin" />
                          ) : status === "done" ? (
                            <Check size={10} />
                          ) : null}
                          <span>
                            {status === "done"
                              ? "已完成"
                              : status === "awaiting_approval"
                                ? "待审批"
                                : status === "failed"
                                  ? "失败"
                                  : "进行中"}
                          </span>
                        </span>

                        {status === "running" || status === "pending" || status === "awaiting_approval" ? (
                          <button
                            type="button"
                            disabled={Boolean(stoppingIds[c.id])}
                            onClick={() => void handleStopContestant(activeSession.id, c.id)}
                            className="tp-press inline-flex items-center gap-1 rounded-[7px] px-2 py-0.5 transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                            style={{
                              fontSize: 10.5,
                              fontWeight: 400,
                              color: "var(--ink-secondary)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                            title="提前结束此选手并保留当前产物"
                          >
                            {stoppingIds[c.id] ? (
                              <Loader2 size={10} className="animate-spin" />
                            ) : (
                              <Square size={9} />
                            )}
                            <span>提前结束</span>
                          </button>
                        ) : null}

                        <button
                          type="button"
                          onClick={() => setZoomedPaneId(isZoomed ? null : c.id)}
                          className="tp-press inline-flex h-6 w-6 items-center justify-center rounded-md hover:bg-[var(--bg-hover)]"
                          style={{ color: "var(--ink-muted)" }}
                          title={isZoomed ? "恢复分屏" : "放大此分屏"}
                          aria-label={isZoomed ? "恢复分屏" : "放大此分屏"}
                        >
                          {isZoomed ? <Minimize2 size={12.5} /> : <Maximize2 size={12.5} />}
                        </button>
                      </div>
                    </div>

                    {/* Pane Body */}
                    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3.5">
                      {/* Inline Approval Card */}
                      {status === "awaiting_approval" ? (
                        <div
                          className="flex flex-col gap-3 rounded-[12px] p-3.5"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid rgba(217, 119, 6, 0.45)",
                          }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <ShieldCheck size={14} style={{ color: "#B45309" }} />
                              <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                                执行方案待审批
                              </span>
                            </div>
                            <Button
                              size="xs"
                              variant="primary"
                              disabled={Boolean(approvingIds[c.id])}
                              onClick={() => void handleApproveContestant(activeSession.id, c.id)}
                            >
                              {approvingIds[c.id] ? (
                                <Loader2 size={12} className="animate-spin" />
                              ) : (
                                <Check size={12} />
                              )}
                              <span>批准继续</span>
                            </Button>
                          </div>
                          {run?.approvalNote ? (
                            <div
                              className="rounded-[9px] p-3"
                              style={{
                                background: "var(--bg-elevated)",
                                border: "0.5px solid var(--edge-hairline)",
                                fontSize: 12.5,
                              }}
                            >
                              <StreamingMarkdown text={run.approvalNote} />
                            </div>
                          ) : null}
                        </div>
                      ) : null}

                      {/* Compact Collapsible Execution Trace */}
                      {run && run.stepsLog.length > 0 ? (
                        <div
                          className="flex flex-col rounded-[10px]"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedTraceIds((prev) => ({ ...prev, [c.id]: !prev[c.id] }))
                            }
                            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left"
                          >
                            <div className="flex min-w-0 items-center gap-2" style={{ fontSize: 11.5 }}>
                              {latestStep?.status === "running" ? (
                                <Loader2 size={11.5} className="shrink-0 animate-spin" style={{ color: "var(--ink-primary)" }} />
                              ) : latestStep?.status === "failed" ? (
                                <AlertCircle size={11.5} className="shrink-0" style={{ color: "#B91C1C" }} />
                              ) : (
                                <Check size={11.5} className="shrink-0" style={{ color: "#15803D" }} />
                              )}
                              <span
                                className="truncate"
                                style={{ fontWeight: 500, color: "var(--ink-primary)" }}
                              >
                                {latestStep?.label || "执行轨迹"}
                              </span>
                              <span className="tp-tabular shrink-0" style={{ color: "var(--ink-muted)" }}>
                                ({run.stepsLog.length} 步)
                              </span>
                            </div>
                            <span style={{ color: "var(--ink-muted)" }}>
                              {traceExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                            </span>
                          </button>

                          {traceExpanded ? (
                            <div
                              className="flex flex-col gap-1.5 px-3 pb-2.5 pt-1"
                              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                            >
                              {run.stepsLog.map((step) => (
                                <div key={step.id} className="flex items-start gap-2" style={{ fontSize: 11.5 }}>
                                  <span className="mt-0.5 shrink-0">
                                    {step.status === "running" ? (
                                      <Loader2 size={11} className="animate-spin" style={{ color: "var(--ink-primary)" }} />
                                    ) : step.status === "failed" ? (
                                      <AlertCircle size={11} style={{ color: "#B91C1C" }} />
                                    ) : (
                                      <Check size={11} style={{ color: "#15803D" }} />
                                    )}
                                  </span>
                                  <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                                    <span style={{ fontWeight: 500, color: "var(--ink-primary)" }}>
                                      {step.label}
                                    </span>
                                    {step.detail ? (
                                      <span style={{ color: "var(--ink-muted)" }}>{step.detail}</span>
                                    ) : null}
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ) : null}

                      {/* Auto-detected Live Media Preview */}
                      {artifact.kind === "video" && artifact.mediaUrl ? (
                        <AdaptiveVideoPlayer src={artifact.mediaUrl} title={run?.title} compact />
                      ) : artifact.kind === "image" && artifact.mediaUrl ? (
                        <div
                          className="flex items-center justify-center rounded-[10px] p-2"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <img
                            src={artifact.mediaUrl}
                            alt={run?.title || c.codename}
                            style={{ maxHeight: 240, maxWidth: "100%", borderRadius: 8 }}
                          />
                        </div>
                      ) : null}

                      {/* Live Streaming Output */}
                      {run?.outputText ? (
                        <div className="min-w-0 flex-1">
                          <StreamingMarkdown text={run.outputText} isStreaming={status === "running"} />
                        </div>
                      ) : status === "running" ? (
                        <div
                          className="flex flex-1 items-center justify-center py-8"
                          style={{ fontSize: 12, color: "var(--ink-muted)" }}
                        >
                          等待模型输出…
                        </div>
                      ) : null}

                      {status === "failed" && run?.error ? (
                        <div
                          className="flex items-center gap-2 rounded-[9px] px-3 py-2"
                          style={{
                            background: "rgba(220, 38, 38, 0.06)",
                            border: "0.5px solid rgba(220, 38, 38, 0.22)",
                            fontSize: 12,
                            color: "#B91C1C",
                          }}
                        >
                          <AlertCircle size={13} />
                          <span>{run.error}</span>
                        </div>
                      ) : null}

                      {status === "done" ? (
                        <div
                          className="mt-auto flex items-center justify-between rounded-[9px] px-3 py-2"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                            fontSize: 11.5,
                            color: "var(--ink-secondary)",
                          }}
                        >
                          <span>已完成 · 等待其余选手完成后进入盲评</span>
                          <span className="tp-tabular">{formatDurationShort(liveMs)}</span>
                        </div>
                      ) : null}
                    </div>
                  </article>
                );
              })}
          </div>
        </div>
      ) : null}

      {/* ================================================================= */}
      {/* STAGE 3A: BLIND JUDGING (STRICTLY ANONYMIZED)                     */}
      {/* ================================================================= */}
      {activeSession && activeSession.phase === "judging" ? (
        <div className="flex flex-col gap-5">
          {/* Top Judge Progress Strip */}
          <section
            className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-4 py-3"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)", marginRight: 4 }}>
                评委进度
              </span>
              {activeSession.judges.map((j) => {
                const st = activeSession.judgeStatuses[j.id] ?? "pending";
                const isDone = st === "done";
                const isFailed = st === "failed";
                return (
                  <div
                    key={j.id}
                    className="inline-flex items-center gap-2 rounded-full px-3 py-1"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    {j.kind === "human" ? (
                      <PersonAvatar name={realUserName} avatarUrl={realUserAvatarUrl} size={18} />
                    ) : (
                      <BotAvatar
                        bot={{
                          id: j.id,
                          name: j.codename,
                          avatarShape: j.avatarShape,
                          avatarColor: j.avatarColor,
                        }}
                        size={18}
                        staticOnly
                        bleed={false}
                      />
                    )}
                    <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}>
                      {j.kind === "human" ? realUserName : j.codename}
                    </span>
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5"
                      style={{
                        fontSize: 10.5,
                        fontWeight: 500,
                        background: isDone
                          ? "rgba(22, 163, 74, 0.12)"
                          : isFailed
                            ? "rgba(220, 38, 38, 0.10)"
                            : "var(--bg-elevated)",
                        color: isDone
                          ? "#15803D"
                          : isFailed
                            ? "#B91C1C"
                            : "var(--ink-secondary)",
                      }}
                    >
                      {isDone ? (
                        <Check size={10} />
                      ) : isFailed ? (
                        <AlertCircle size={10} />
                      ) : (
                        <span
                          className="inline-block h-1.5 w-1.5 animate-pulse rounded-full"
                          style={{ background: "#D97706" }}
                        />
                      )}
                      <span>
                        {isDone
                          ? "已完成"
                          : isFailed
                            ? "异常"
                            : j.kind === "human"
                              ? "待你打分"
                              : "评审中…"}
                      </span>
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center gap-2.5">
              {!humanJudgeInActive ? (
                <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                  全部 AI 评委完成后自动揭晓
                </span>
              ) : null}
              <button
                type="button"
                disabled={revealing}
                onClick={() => void handleRevealNow()}
                className="tp-press inline-flex items-center gap-1 rounded-[8px] px-2.5 py-1 transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  fontSize: 11.5,
                  fontWeight: 400,
                  color: "var(--ink-secondary)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <Eye size={12} />
                <span>{revealing ? "揭晓中…" : "直接揭晓"}</span>
              </button>
            </div>
          </section>

          {/* Anonymized Blind Work Cards Grid */}
          <div className={cn("grid gap-4", blindGridClass)}>
            {activeSession.contestants.map((c, idx) => {
              const slot = slotLetter(idx);
              const run = activeSession.runs[c.id];
              const currentScore = humanDraftScores[c.id];

              return (
                <article
                  key={c.id}
                  className="flex flex-col overflow-hidden rounded-[15px]"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {/* Strictly Anonymous Header */}
                  <div
                    className="flex items-center justify-between gap-2 px-4 py-3"
                    style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="shrink-0 rounded-full px-2.5 py-0.5"
                        style={{
                          fontSize: 11.5,
                          fontWeight: 500,
                          background: "var(--ink-primary)",
                          color: "var(--bg-elevated)",
                        }}
                      >
                        作品 {slot}
                      </span>
                      <span
                        className="truncate"
                        style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
                        title={run?.title || `匿名作品 ${slot}`}
                      >
                        {run?.title || `匿名作品 ${slot}`}
                      </span>
                      {run?.status === "failed" ? (
                        <span
                          className="shrink-0 rounded-full px-2 py-0.5"
                          style={{
                            fontSize: 11,
                            background: "rgba(220, 38, 38, 0.08)",
                            color: "#B91C1C",
                          }}
                        >
                          执行失败
                        </span>
                      ) : null}
                    </div>

                    <button
                      type="button"
                      onClick={() => setViewerContestantId(c.id)}
                      className="tp-press inline-flex shrink-0 items-center gap-1 rounded-[8px] px-2.5 py-1 transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        fontSize: 11.5,
                        fontWeight: 400,
                        color: "var(--ink-primary)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <Maximize2 size={11.5} />
                      <span>全屏查看</span>
                    </button>
                  </div>

                  {/* Auto-Detected Artifact Preview */}
                  <div className="flex flex-1 flex-col gap-3 p-4">
                    <AdaptiveSubmissionBody
                      run={run}
                      compact
                      onOpenFullscreen={() => setViewerContestantId(c.id)}
                    />
                  </div>

                  {/* Human 10-Point Scoring Control */}
                  {humanJudgeInActive && !humanJudgeSubmitted ? (
                    <div
                      className="flex flex-col gap-2.5 px-4 py-3"
                      style={{
                        background: "var(--bg-subtle)",
                        borderTop: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                          我的评分
                        </span>
                        <span
                          className="tp-tabular"
                          style={{
                            fontSize: 14,
                            fontWeight: 500,
                            color: typeof currentScore === "number" ? "var(--ink-primary)" : "var(--ink-muted)",
                          }}
                        >
                          {typeof currentScore === "number" ? `${currentScore.toFixed(1)} / 10` : "未打分"}
                        </span>
                      </div>

                      <input
                        type="range"
                        min={0}
                        max={10}
                        step={0.5}
                        value={typeof currentScore === "number" ? currentScore : 7.5}
                        onChange={(e) =>
                          setHumanDraftScores((prev) => ({
                            ...prev,
                            [c.id]: Number(e.target.value),
                          }))
                        }
                        className="w-full accent-[var(--ink-primary)]"
                      />

                      <div className="flex flex-wrap items-center gap-1">
                        {QUICK_SCORES.map((val) => {
                          const active = currentScore === val;
                          return (
                            <button
                              key={val}
                              type="button"
                              onClick={() =>
                                setHumanDraftScores((prev) => ({
                                  ...prev,
                                  [c.id]: val,
                                }))
                              }
                              className="tp-press tp-tabular rounded-[7px] px-2 py-0.5 transition-colors"
                              style={{
                                fontSize: 11,
                                fontWeight: active ? 500 : 400,
                                background: active ? "var(--ink-primary)" : "var(--bg-elevated)",
                                color: active ? "var(--bg-elevated)" : "var(--ink-secondary)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            >
                              {val.toFixed(1)}
                            </button>
                          );
                        })}
                      </div>

                      <input
                        type="text"
                        value={humanDraftComments[c.id] ?? ""}
                        onChange={(e) =>
                          setHumanDraftComments((prev) => ({
                            ...prev,
                            [c.id]: e.target.value,
                          }))
                        }
                        placeholder="写一句简短评语（可选）"
                        className="tp-input w-full"
                        style={{ height: 30, fontSize: 12 }}
                      />
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>

          {/* Human Submission Footer */}
          {humanJudgeInActive ? (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-4 py-3"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              {humanJudgeSubmitted ? (
                <>
                  <div className="flex items-center gap-2" style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                    <Check size={14} style={{ color: "#15803D" }} />
                    <span>你已完成评分，等待其余 AI 评委完成后自动揭晓…</span>
                  </div>
                  <Button size="xs" variant="secondary" disabled={revealing} onClick={() => void handleRevealNow()}>
                    立即揭晓
                  </Button>
                </>
              ) : (
                <>
                  <span className="tp-tabular" style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                    已打分{" "}
                    <strong style={{ fontWeight: 500, color: "var(--ink-primary)" }}>
                      {Object.keys(humanDraftScores).length} / {activeSession.contestants.length}
                    </strong>{" "}
                    件作品
                  </span>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={submittingHuman || !allSubmissionsScoredByHuman}
                    onClick={() => void handleSubmitHumanScores()}
                  >
                    {submittingHuman ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                    <span>提交我的评分并揭晓</span>
                  </Button>
                </>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* ================================================================= */}
      {/* STAGE 3B: REVEALED SETTLEMENT WITH LIVE JUDGE CHECKBOXES          */}
      {/* ================================================================= */}
      {activeSession && activeSession.phase === "revealed" ? (
        <div className="flex flex-col gap-5">
          {/* Interactive Judge Filter Checkboxes */}
          <section
            className="flex flex-col gap-3 rounded-[15px] p-4"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-col gap-0.5">
                <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                  结算评委筛选
                </span>
                <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
                  勾选或取消任意评委，实时重算 10 分制均分与优胜顺位
                </span>
              </div>

              {activeSession.judges.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {humanJudgeInActive ? (
                    <button
                      type="button"
                      onClick={() => setActiveSettlementJudgeIds([humanJudgeInActive.id])}
                      className="tp-press rounded-[8px] px-2.5 py-1 transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        fontSize: 11.5,
                        color: "var(--ink-primary)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      仅保留我的评分
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setActiveSettlementJudgeIds(activeSession.judges.map((j) => j.id))}
                    className="tp-press inline-flex items-center gap-1 rounded-[8px] px-2.5 py-1 transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      fontSize: 11.5,
                      color: "var(--ink-secondary)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <RotateCcw size={11.5} />
                    <span>全选评委</span>
                  </button>
                </div>
              ) : null}
            </div>

            {activeSession.judges.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                本轮未配置评委，下方直接展示各选手揭晓后的模型身份与作品。
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {activeSession.judges.map((j) => {
                  const checked = activeSettlementJudgeIds.includes(j.id);
                  const brandSlug = j.kind === "ai" ? resolveBrandSlug(j.model ?? "", j.engine) : "";
                  const jModelLabel = j.kind === "ai" ? lookupModelLabel(j.model ?? "", j.engine) : "";

                  return (
                    <button
                      key={j.id}
                      type="button"
                      onClick={() =>
                        setActiveSettlementJudgeIds((prev) =>
                          prev.includes(j.id) ? prev.filter((x) => x !== j.id) : [...prev, j.id],
                        )
                      }
                      className="tp-press inline-flex items-center gap-1.5 rounded-full px-3 py-1 transition-colors"
                      style={{
                        background: checked ? "var(--ink-primary)" : "var(--bg-subtle)",
                        color: checked ? "var(--bg-elevated)" : "var(--ink-secondary)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <span
                        className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-[4px]"
                        style={{
                          background: checked ? "var(--bg-elevated)" : "transparent",
                          color: checked ? "var(--ink-primary)" : "transparent",
                          border: checked
                            ? "0.5px solid var(--bg-elevated)"
                            : "0.5px solid var(--ink-muted)",
                        }}
                      >
                        <Check size={9.5} strokeWidth={2.5} />
                      </span>
                      {j.kind === "human" ? (
                        <PersonAvatar name={realUserName} avatarUrl={realUserAvatarUrl} size={17} />
                      ) : (
                        <BotAvatar
                          bot={{
                            id: j.id,
                            name: j.codename,
                            avatarShape: j.avatarShape,
                            avatarColor: j.avatarColor,
                          }}
                          size={17}
                          staticOnly
                          bleed={false}
                        />
                      )}
                      <span style={{ fontSize: 12, fontWeight: 500 }}>
                        {j.kind === "human" ? realUserName : j.codename}
                      </span>
                      {j.kind === "human" ? (
                        <span style={{ fontSize: 11, opacity: 0.78 }}>自己</span>
                      ) : (
                        <span className="inline-flex items-center gap-1" style={{ fontSize: 11, opacity: 0.82 }}>
                          <BrandLogo slug={brandSlug} name={jModelLabel} size={15} iconSize={9} />
                          <span>{jModelLabel}</span>
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Revealed Ranked Cards */}
          <div className="flex flex-col gap-3.5">
            {revealedLeaderboard.map((entry, rankIdx) => {
              const { contestant: c, slot, run, matchingScores, avgScore } = entry;
              const brandSlug = resolveBrandSlug(c.model, c.engine);
              const modelLabel = lookupModelLabel(c.model, c.engine);
              const isWinner = rankIdx === 0 && avgScore !== null;

              return (
                <article
                  key={c.id}
                  className="flex flex-col gap-3.5 rounded-[15px] p-5"
                  style={{
                    background: "var(--bg-elevated)",
                    border: isWinner
                      ? "1px solid var(--ink-primary)"
                      : "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="flex min-w-0 items-start gap-3">
                      <span
                        className="tp-tabular mt-0.5 inline-flex h-7 min-w-7 items-center justify-center rounded-[8px] px-2"
                        style={{
                          fontSize: 12.5,
                          fontWeight: 500,
                          background: isWinner ? "var(--ink-primary)" : "var(--bg-subtle)",
                          color: isWinner ? "var(--bg-elevated)" : "var(--ink-secondary)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        #{rankIdx + 1}
                      </span>

                      <BotAvatar
                        bot={{
                          id: c.id,
                          name: c.codename,
                          avatarShape: c.avatarShape,
                          avatarColor: c.avatarColor,
                        }}
                        size={36}
                        staticOnly
                        bleed={false}
                      />

                      <div className="flex min-w-0 flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span style={{ fontSize: 14.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                            {c.codename}
                          </span>
                          <span
                            className="rounded-full px-2 py-0.5"
                            style={{
                              fontSize: 11,
                              background: "var(--bg-subtle)",
                              color: "var(--ink-muted)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            原 作品 {slot}
                          </span>
                          <div className="inline-flex items-center gap-1.5">
                            <BrandLogo slug={brandSlug} name={modelLabel} size={20} iconSize={12} />
                            <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                              {modelLabel}
                            </span>
                          </div>
                          <span
                            className="rounded-full px-2 py-0.5"
                            style={{
                              fontSize: 11,
                              background: "var(--bg-subtle)",
                              color: "var(--ink-secondary)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            思考 · {formatEffortLabel(c.effortLevel)}
                          </span>
                          <span
                            className="rounded-full px-2 py-0.5"
                            style={{
                              fontSize: 11,
                              background: c.useSystemPrompt ? "var(--ink-primary)" : "var(--bg-subtle)",
                              color: c.useSystemPrompt ? "var(--bg-elevated)" : "var(--ink-secondary)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            {c.useSystemPrompt
                              ? `工作流 · ${formatWorkModeLabel(c.workflow?.workMode)}`
                              : "原生模式"}
                          </span>
                        </div>

                        <div
                          className="tp-tabular flex flex-wrap items-center gap-2.5"
                          style={{ fontSize: 11.5, color: "var(--ink-muted)" }}
                        >
                          <span>{run?.title || `作品 ${slot}`}</span>
                          <span>·</span>
                          <span>耗时 {formatDurationShort(run?.durationMs ?? 0)}</span>
                          <span>·</span>
                          <span>{formatTokensCompact(run?.tokens ?? 0)}</span>
                          <span>·</span>
                          <span>{formatCostUsd(run?.estimatedUsd ?? 0)}</span>
                          {c.useSystemPrompt && c.workflow ? (
                            <>
                              <span>·</span>
                              <span>
                                {formatExecutionStyleLabel(c.workflow.executionStyle)} / 验收{" "}
                                {formatVerificationModeLabel(c.workflow.verificationMode)}
                              </span>
                            </>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-4">
                      <div className="flex flex-col items-end">
                        <div className="tp-tabular flex items-baseline gap-1">
                          <span
                            style={{
                              fontSize: 24,
                              fontWeight: 500,
                              color: "var(--ink-primary)",
                              lineHeight: 1,
                            }}
                          >
                            {avgScore !== null ? avgScore.toFixed(1) : "--"}
                          </span>
                          <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>/ 10</span>
                        </div>
                        <div
                          className="mt-1.5 h-1 w-20 overflow-hidden rounded-full"
                          style={{ background: "var(--bg-subtle)" }}
                        >
                          <div
                            style={{
                              height: "100%",
                              width: `${avgScore !== null ? Math.max(0, Math.min(100, avgScore * 10)) : 0}%`,
                              background: "var(--ink-primary)",
                              transition: "width 240ms ease",
                            }}
                          />
                        </div>
                      </div>

                      <Button size="xs" variant="secondary" onClick={() => setViewerContestantId(c.id)}>
                        <Maximize2 size={12} />
                        <span>查看作品</span>
                      </Button>
                    </div>
                  </div>

                  {/* Per-Judge Score Breakdown */}
                  {matchingScores.length > 0 ? (
                    <div
                      className="grid grid-cols-1 gap-2 pt-3 md:grid-cols-2 xl:grid-cols-3"
                      style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                    >
                      {matchingScores.map((sc) => {
                        const judge = activeSession.judges.find((j) => j.id === sc.judgeId);
                        if (!judge) return null;
                        return (
                          <div
                            key={`${sc.judgeId}_${sc.contestantId}`}
                            className="flex flex-col gap-1 rounded-[10px] px-3 py-2.5"
                            style={{
                              background: "var(--bg-subtle)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-1.5">
                                {judge.kind === "human" ? (
                                  <PersonAvatar
                                    name={realUserName}
                                    avatarUrl={realUserAvatarUrl}
                                    size={18}
                                  />
                                ) : (
                                  <BotAvatar
                                    bot={{
                                      id: judge.id,
                                      name: judge.codename,
                                      avatarShape: judge.avatarShape,
                                      avatarColor: judge.avatarColor,
                                    }}
                                    size={18}
                                    staticOnly
                                    bleed={false}
                                  />
                                )}
                                <span
                                  className="truncate"
                                  style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}
                                >
                                  {judge.kind === "human" ? realUserName : judge.codename}
                                </span>
                                <span style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                                  {judge.kind === "human"
                                    ? "自己"
                                    : lookupModelLabel(judge.model ?? "", judge.engine)}
                                </span>
                              </div>
                              <span
                                className="tp-tabular shrink-0"
                                style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
                              >
                                {sc.score.toFixed(1)}
                              </span>
                            </div>
                            {sc.comment ? (
                              <p
                                style={{
                                  margin: 0,
                                  fontSize: 11.5,
                                  fontWeight: 400,
                                  color: "var(--ink-secondary)",
                                  lineHeight: 1.5,
                                }}
                              >
                                {sc.comment}
                              </p>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div
                      className="pt-2.5"
                      style={{
                        borderTop: "0.5px solid var(--edge-hairline)",
                        fontSize: 12,
                        color: "var(--ink-muted)",
                      }}
                    >
                      当前所选评委暂无对此作品的评分
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* ================================================================= */}
      {/* FULL-SCREEN VIEWER MODAL (PORTAL + APP-NO-DRAG + EXPLICIT CLOSE)  */}
      {/* ================================================================= */}
      {activeSession && viewerContestant && typeof document !== "undefined"
        ? createPortal(
            <div
              className="app-no-drag fixed inset-0 z-[9999] flex items-center justify-center px-4 pb-5 pt-11 md:px-6"
              style={{
                background: "rgba(13, 13, 13, 0.56)",
                backdropFilter: "blur(6px)",
              }}
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) setViewerContestantId(null);
              }}
            >
              <div
                className="app-no-drag flex h-[88vh] w-full max-w-[1200px] flex-col overflow-hidden rounded-[16px]"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  boxShadow: "0 24px 64px rgba(0, 0, 0, 0.28)",
                }}
              >
                {/* Viewer Header */}
                <div
                  className="app-no-drag flex shrink-0 items-center justify-between gap-3 px-5 py-3.5"
                  style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
                    {isViewerBlind ? (
                      <>
                        <span
                          className="rounded-full px-2.5 py-0.5"
                          style={{
                            fontSize: 12,
                            fontWeight: 500,
                            background: "var(--ink-primary)",
                            color: "var(--bg-elevated)",
                          }}
                        >
                          作品 {slotLetter(viewerIndex)}
                        </span>
                        <span
                          className="truncate"
                          style={{ fontSize: 14.5, fontWeight: 500, color: "var(--ink-primary)" }}
                        >
                          {viewerRun?.title || `匿名作品 ${slotLetter(viewerIndex)}`}
                        </span>
                      </>
                    ) : (
                      <>
                        <BotAvatar
                          bot={{
                            id: viewerContestant.id,
                            name: viewerContestant.codename,
                            avatarShape: viewerContestant.avatarShape,
                            avatarColor: viewerContestant.avatarColor,
                          }}
                          size={26}
                          staticOnly
                          bleed={false}
                        />
                        <span style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
                          {viewerContestant.codename}
                        </span>
                        <BrandLogo
                          slug={resolveBrandSlug(viewerContestant.model, viewerContestant.engine)}
                          name={lookupModelLabel(viewerContestant.model, viewerContestant.engine)}
                          size={20}
                          iconSize={12}
                        />
                        <span style={{ fontSize: 13, color: "var(--ink-secondary)" }}>
                          {lookupModelLabel(viewerContestant.model, viewerContestant.engine)}
                        </span>
                        <span style={{ color: "var(--ink-muted)" }}>·</span>
                        <span
                          className="truncate"
                          style={{ fontSize: 13, color: "var(--ink-secondary)" }}
                        >
                          {viewerRun?.title || `作品 ${slotLetter(viewerIndex)}`}
                        </span>
                      </>
                    )}
                  </div>

                  <div className="app-no-drag flex shrink-0 items-center gap-1.5">
                    {activeSession.contestants.length > 1 ? (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            const prevIdx =
                              (viewerIndex - 1 + activeSession.contestants.length) %
                              activeSession.contestants.length;
                            const target = activeSession.contestants[prevIdx];
                            if (target) setViewerContestantId(target.id);
                          }}
                          className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-[8px] px-2 py-1 hover:bg-[var(--bg-hover)]"
                          style={{
                            fontSize: 11.5,
                            color: "var(--ink-secondary)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <ChevronLeft size={13} />
                          <span>上一个</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const nextIdx = (viewerIndex + 1) % activeSession.contestants.length;
                            const target = activeSession.contestants[nextIdx];
                            if (target) setViewerContestantId(target.id);
                          }}
                          className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-[8px] px-2 py-1 hover:bg-[var(--bg-hover)]"
                          style={{
                            fontSize: 11.5,
                            color: "var(--ink-secondary)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <span>下一个</span>
                          <ChevronRight size={13} />
                        </button>
                      </>
                    ) : null}

                    <button
                      type="button"
                      onClick={() => setViewerContestantId(null)}
                      className="app-no-drag tp-press inline-flex h-8 cursor-pointer items-center gap-1 rounded-[8px] px-2.5 hover:bg-[var(--bg-hover)]"
                      style={{
                        fontSize: 12,
                        fontWeight: 500,
                        color: "var(--ink-primary)",
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                      aria-label="关闭全屏查看"
                    >
                      <X size={14} />
                      <span>关闭</span>
                    </button>
                  </div>
                </div>

                {/* Viewer Auto-Detected Content */}
                <div className="flex-1 overflow-y-auto p-5">
                  <AdaptiveSubmissionBody run={viewerRun} />
                </div>

                {/* In-Viewer Blind Scoring Footer */}
                {isViewerBlind && humanJudgeInActive && !humanJudgeSubmitted ? (
                  <div
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-3"
                    style={{
                      background: "var(--bg-subtle)",
                      borderTop: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                        给「作品 {slotLetter(viewerIndex)}」打分：
                      </span>
                      <div className="flex flex-wrap items-center gap-1">
                        {QUICK_SCORES.map((val) => {
                          const active = humanDraftScores[viewerContestant.id] === val;
                          return (
                            <button
                              key={val}
                              type="button"
                              onClick={() =>
                                setHumanDraftScores((prev) => ({
                                  ...prev,
                                  [viewerContestant.id]: val,
                                }))
                              }
                              className="tp-press tp-tabular rounded-[7px] px-2 py-1"
                              style={{
                                fontSize: 11.5,
                                fontWeight: active ? 500 : 400,
                                background: active ? "var(--ink-primary)" : "var(--bg-elevated)",
                                color: active ? "var(--bg-elevated)" : "var(--ink-secondary)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            >
                              {val.toFixed(1)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <input
                      type="text"
                      value={humanDraftComments[viewerContestant.id] ?? ""}
                      onChange={(e) =>
                        setHumanDraftComments((prev) => ({
                          ...prev,
                          [viewerContestant.id]: e.target.value,
                        }))
                      }
                      placeholder="简短评语（可选）"
                      className="tp-input"
                      style={{ height: 30, fontSize: 12, minWidth: 220 }}
                    />
                  </div>
                ) : null}
              </div>
            </div>,
            document.body,
          )
        : null}

      {/* ================================================================= */}
      {/* CONTESTANT EDIT MODAL (CHAT-COMPOSER MODEL PICKER + WORKFLOW)     */}
      {/* ================================================================= */}
      {(() => {
        const targetContestant = editingContestantId
          ? contestants.find((c) => c.id === editingContestantId) ?? null
          : null;
        if (!targetContestant || typeof document === "undefined") return null;

        const selectedSkillIds = targetContestant.workflow.skillIds ?? [];
        const q = skillSearch.trim().toLowerCase();
        const filteredSkills = q
          ? skills.filter(
              (sk) =>
                sk.name.toLowerCase().includes(q) ||
                (sk.description ?? "").toLowerCase().includes(q),
            )
          : skills;

        return createPortal(
          <div
            className="app-no-drag fixed inset-0 z-[9999] flex items-center justify-center p-4"
            style={{ background: "rgba(13, 13, 13, 0.44)", backdropFilter: "blur(4px)" }}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setEditingContestantId(null);
            }}
          >
            <div
              role="dialog"
              aria-label={`编辑选手 ${targetContestant.codename}`}
              className="app-no-drag flex max-h-[88vh] w-full max-w-[540px] flex-col overflow-hidden rounded-[16px]"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-modal)",
              }}
            >
              {/* Modal Header */}
              <div
                className="flex shrink-0 items-center justify-between gap-3 px-5 py-3.5"
                style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <BotAvatar
                    bot={{
                      id: targetContestant.id,
                      name: targetContestant.codename,
                      avatarShape: targetContestant.avatarShape,
                      avatarColor: targetContestant.avatarColor,
                    }}
                    size={32}
                    staticOnly
                    bleed={false}
                  />
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="truncate"
                      style={{ fontSize: 15, fontWeight: 500, color: "var(--ink-primary)" }}
                    >
                      {targetContestant.codename}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRerollContestantPersona(targetContestant.id)}
                      className="tp-press inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-hover)]"
                      style={{ color: "var(--ink-tertiary)" }}
                      title="随机更换代号与形象"
                      aria-label="随机更换代号与形象"
                    >
                      <Dices size={13} />
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setEditingContestantId(null)}
                  className="tp-press inline-flex h-7 w-7 items-center justify-center rounded-[8px] hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--ink-secondary)" }}
                  aria-label="关闭选手编辑"
                >
                  <X size={15} />
                </button>
              </div>

              {/* Modal Body */}
              <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-5">
                {/* 1. Chat-Composer-Style Model Picker */}
                <div className="flex flex-col gap-1.5">
                  <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                    模型与思考强度
                  </span>
                  <ArenaModelPicker
                    engine={targetContestant.engine}
                    model={targetContestant.model}
                    effortLevel={targetContestant.effortLevel}
                    modelOptions={modelOptions}
                    engineStatuses={engineStatuses}
                    onSelectModel={(opt) =>
                      handleUpdateContestant(targetContestant.id, {
                        engine: opt.engine,
                        model: opt.model,
                        accountProfileId: opt.accountProfileId ?? null,
                      })
                    }
                    onSelectEffort={(effortLevel) =>
                      handleUpdateContestant(targetContestant.id, { effortLevel })
                    }
                  />
                </div>

                {/* 2. System Prompt / Workflow Toggle */}
                <div
                  className="flex flex-col gap-3.5 rounded-[13px] p-3.5"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex flex-col gap-0.5">
                      <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                        系统提示词
                      </span>
                      <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                        {targetContestant.useSystemPrompt
                          ? "工作流模式 · 按下方工作流与技能配置执行"
                          : "原生模式 · 仅发送题目本身，无额外系统提示"}
                      </span>
                    </div>
                    <Switch
                      checked={targetContestant.useSystemPrompt}
                      onChange={(next) =>
                        handleUpdateContestant(targetContestant.id, { useSystemPrompt: next })
                      }
                    />
                  </div>

                  {targetContestant.useSystemPrompt ? (
                    <div
                      className="flex flex-col gap-3.5 pt-3.5"
                      style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                    >
                      {/* 工作方式 */}
                      <ArenaWorkflowSegmentedRow
                        label="工作方式"
                        options={WORK_MODE_OPTIONS}
                        value={targetContestant.workflow.workMode ?? "auto"}
                        onChange={(workMode) =>
                          handleUpdateContestantWorkflow(targetContestant.id, { workMode })
                        }
                      />

                      {/* 规格开关 + 审批开关 */}
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div
                          className="flex items-center justify-between gap-2 rounded-[10px] px-3 py-2"
                          style={{
                            background: "var(--bg-canvas)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <div className="flex flex-col">
                            <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}>
                              规格拆分
                            </span>
                            <span style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                              先拆任务规格再实现
                            </span>
                          </div>
                          <Switch
                            checked={Boolean(targetContestant.workflow.specEnabled)}
                            onChange={(next) =>
                              handleUpdateContestantWorkflow(targetContestant.id, { specEnabled: next })
                            }
                          />
                        </div>

                        <div
                          className="flex items-center justify-between gap-2 rounded-[10px] px-3 py-2"
                          style={{
                            background: "var(--bg-canvas)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <div className="flex flex-col">
                            <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-primary)" }}>
                              执行审批
                            </span>
                            <span style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                              执行前暂停确认方案
                            </span>
                          </div>
                          <Switch
                            checked={Boolean(targetContestant.workflow.approvalRequired)}
                            onChange={(next) =>
                              handleUpdateContestantWorkflow(targetContestant.id, {
                                approvalRequired: next,
                              })
                            }
                          />
                        </div>
                      </div>

                      {/* 执行方式 */}
                      <ArenaWorkflowSegmentedRow
                        label="执行方式"
                        options={EXECUTION_STYLE_OPTIONS}
                        value={targetContestant.workflow.executionStyle ?? "auto"}
                        onChange={(executionStyle) =>
                          handleUpdateContestantWorkflow(targetContestant.id, { executionStyle })
                        }
                      />

                      {/* 验收方式 */}
                      <ArenaWorkflowSegmentedRow
                        label="验收方式"
                        options={VERIFICATION_MODE_OPTIONS}
                        value={targetContestant.workflow.verificationMode ?? "basic"}
                        onChange={(verificationMode) =>
                          handleUpdateContestantWorkflow(targetContestant.id, { verificationMode })
                        }
                      />

                      {/* 派单思考强度 */}
                      <ArenaWorkflowSegmentedRow
                        label="派单思考强度"
                        options={DISPATCH_EFFORT_OPTIONS}
                        value={targetContestant.workflow.dispatchEffort ?? "medium"}
                        onChange={(dispatchEffort) =>
                          handleUpdateContestantWorkflow(targetContestant.id, { dispatchEffort })
                        }
                      />

                      {/* Compact Searchable Skill Picker */}
                      <div className="flex flex-col gap-2 pt-0.5">
                        <div className="flex items-center justify-between gap-2 px-0.5">
                          <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                            技能选择
                            <span
                              className="tp-tabular ml-1.5"
                              style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}
                            >
                              已选 {selectedSkillIds.length} / {skills.length}
                            </span>
                          </span>
                          {selectedSkillIds.length > 0 ? (
                            <button
                              type="button"
                              onClick={() =>
                                handleUpdateContestantWorkflow(targetContestant.id, { skillIds: [] })
                              }
                              className="tp-press rounded-md px-1.5 py-0.5 hover:bg-[var(--bg-hover)]"
                              style={{ fontSize: 11, color: "var(--ink-muted)" }}
                            >
                              清空
                            </button>
                          ) : null}
                        </div>

                        {skills.length === 0 ? (
                          <div
                            className="rounded-[10px] px-3 py-3.5 text-center"
                            style={{
                              background: "var(--bg-canvas)",
                              border: "0.5px dashed var(--edge-hairline)",
                              fontSize: 11.5,
                              color: "var(--ink-muted)",
                            }}
                          >
                            当前工作区暂无可用技能
                          </div>
                        ) : (
                          <>
                            <div className="relative">
                              <Search
                                size={12.5}
                                className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2"
                                style={{ color: "var(--ink-muted)" }}
                              />
                              <input
                                type="text"
                                value={skillSearch}
                                onChange={(e) => setSkillSearch(e.target.value)}
                                placeholder="搜索技能名称或描述…"
                                className="tp-input w-full"
                                style={{
                                  height: 30,
                                  paddingLeft: 28,
                                  fontSize: 12,
                                  background: "var(--bg-canvas)",
                                }}
                              />
                            </div>

                            <div
                              className="flex max-h-[168px] flex-col gap-0.5 overflow-y-auto rounded-[10px] p-1"
                              style={{
                                background: "var(--bg-canvas)",
                                border: "0.5px solid var(--edge-hairline)",
                              }}
                            >
                              {filteredSkills.length === 0 ? (
                                <div
                                  className="py-4 text-center"
                                  style={{ fontSize: 11.5, color: "var(--ink-muted)" }}
                                >
                                  未找到匹配的技能
                                </div>
                              ) : (
                                filteredSkills.map((sk) => {
                                  const checked = selectedSkillIds.includes(sk.id);
                                  return (
                                    <button
                                      key={sk.id}
                                      type="button"
                                      onClick={() =>
                                        handleToggleContestantSkill(targetContestant.id, sk.id)
                                      }
                                      className={cn(
                                        "flex w-full items-start gap-2 rounded-[8px] border-0 px-2 py-1.5 text-left cursor-pointer outline-none transition-colors",
                                        checked
                                          ? "bg-[var(--bg-raised)]"
                                          : "bg-transparent hover:bg-[var(--bg-hover)]",
                                      )}
                                    >
                                      <span
                                        className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] transition-colors"
                                        style={{
                                          background: checked ? "var(--ink-primary)" : "transparent",
                                          color: checked ? "var(--bg-canvas)" : "transparent",
                                          border: checked
                                            ? "1px solid var(--ink-primary)"
                                            : "1px solid var(--edge-strong)",
                                        }}
                                      >
                                        {checked ? <Check size={10} strokeWidth={2.5} /> : null}
                                      </span>
                                      <span className="min-w-0 flex-1">
                                        <span
                                          className="block truncate"
                                          style={{
                                            fontSize: 12,
                                            fontWeight: checked ? 500 : 400,
                                            color: "var(--ink-primary)",
                                          }}
                                        >
                                          {sk.name}
                                        </span>
                                        {sk.description ? (
                                          <span
                                            className="block truncate"
                                            style={{ fontSize: 11, color: "var(--ink-tertiary)" }}
                                          >
                                            {sk.description}
                                          </span>
                                        ) : null}
                                      </span>
                                    </button>
                                  );
                                })
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>

              {/* Modal Footer */}
              <div
                className="flex shrink-0 items-center justify-between gap-2 px-5 py-3"
                style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
              >
                <button
                  type="button"
                  onClick={() => handleRemoveContestant(targetContestant.id)}
                  className="tp-press inline-flex items-center gap-1.5 rounded-[8px] px-2.5 py-1.5 transition-colors hover:bg-[var(--bg-hover)]"
                  style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}
                >
                  <Trash2 size={12.5} />
                  <span>移除选手</span>
                </button>
                <Button size="sm" variant="primary" onClick={() => setEditingContestantId(null)}>
                  完成
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        );
      })()}

      {/* ================================================================= */}
      {/* AI JUDGE EDIT MODAL (CHAT-COMPOSER MODEL PICKER)                  */}
      {/* ================================================================= */}
      {(() => {
        const targetJudge = editingJudgeId
          ? judges.find((j) => j.id === editingJudgeId && j.kind === "ai") ?? null
          : null;
        if (!targetJudge || typeof document === "undefined") return null;

        return createPortal(
          <div
            className="app-no-drag fixed inset-0 z-[9999] flex items-center justify-center p-4"
            style={{ background: "rgba(13, 13, 13, 0.44)", backdropFilter: "blur(4px)" }}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setEditingJudgeId(null);
            }}
          >
            <div
              role="dialog"
              aria-label={`编辑 AI 评委 ${targetJudge.codename}`}
              className="app-no-drag flex max-h-[85vh] w-full max-w-[440px] flex-col overflow-hidden rounded-[16px]"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-strong)",
                boxShadow: "var(--shadow-modal)",
              }}
            >
              <div
                className="flex shrink-0 items-center justify-between gap-3 px-5 py-3.5"
                style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <BotAvatar
                    bot={{
                      id: targetJudge.id,
                      name: targetJudge.codename,
                      avatarShape: targetJudge.avatarShape,
                      avatarColor: targetJudge.avatarColor,
                    }}
                    size={30}
                    staticOnly
                    bleed={false}
                  />
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="truncate"
                      style={{ fontSize: 14.5, fontWeight: 500, color: "var(--ink-primary)" }}
                    >
                      {targetJudge.codename}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRerollJudgePersona(targetJudge.id)}
                      className="tp-press inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-hover)]"
                      style={{ color: "var(--ink-tertiary)" }}
                      title="随机更换评委代号与形象"
                      aria-label="随机更换评委代号与形象"
                    >
                      <Dices size={13} />
                    </button>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingJudgeId(null)}
                  className="tp-press inline-flex h-7 w-7 items-center justify-center rounded-[8px] hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--ink-secondary)" }}
                  aria-label="关闭评委编辑"
                >
                  <X size={15} />
                </button>
              </div>

              <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-5">
                <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                  评委模型与思考强度
                </span>
                <ArenaModelPicker
                  engine={targetJudge.engine ?? modelOptions[0]?.engine ?? "openai"}
                  model={targetJudge.model ?? modelOptions[0]?.model ?? "gpt-4o"}
                  effortLevel={targetJudge.effortLevel}
                  modelOptions={modelOptions}
                  engineStatuses={engineStatuses}
                  onSelectModel={(opt) =>
                    handleUpdateJudge(targetJudge.id, {
                      engine: opt.engine,
                      model: opt.model,
                      accountProfileId: opt.accountProfileId ?? null,
                    })
                  }
                  onSelectEffort={(effortLevel) =>
                    handleUpdateJudge(targetJudge.id, { effortLevel })
                  }
                />
              </div>

              <div
                className="flex shrink-0 items-center justify-between gap-2 px-5 py-3"
                style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
              >
                <button
                  type="button"
                  onClick={() => handleRemoveJudge(targetJudge.id)}
                  className="tp-press inline-flex items-center gap-1.5 rounded-[8px] px-2.5 py-1.5 transition-colors hover:bg-[var(--bg-hover)]"
                  style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}
                >
                  <Trash2 size={12.5} />
                  <span>移除评委</span>
                </button>
                <Button size="sm" variant="primary" onClick={() => setEditingJudgeId(null)}>
                  完成
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        );
      })()}
    </div>
  );
}
