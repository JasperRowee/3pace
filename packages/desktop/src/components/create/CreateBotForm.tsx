import {
  AVATAR_COLORS,
  GROK_PICKABLE_SHAPES,
  detectModelFamily,
  type AiEngineId,
  type EngineAccountStatus,
} from "@3pace/shared";
import { BotAvatar, Button, botInk, cn } from "@3pace/ui";
import { AlertCircle, Check, ChevronDown, ChevronUp, Dices } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { checkNameConflict, pickUniqueBotName } from "../../views/contacts/nameRegistry.ts";
import { isEngineConnected } from "../../views/messages/ComposerControls.tsx";
import {
  buildLiveModelOptions,
  formatModelLabel,
  type QuickModelOption,
} from "../../views/messages/modelHelpers.ts";
import { BrandLogo } from "../../views/studio/BrandLogo.tsx";

function pickRandom<T>(list: readonly T[], exclude?: T): T {
  if (list.length <= 1) return list[0]!;
  let picked = list[Math.floor(Math.random() * list.length)]!;
  for (let i = 0; i < 4 && picked === exclude; i++) {
    picked = list[Math.floor(Math.random() * list.length)]!;
  }
  return picked;
}

const SHAPE_LABELS: Record<string, string> = {
  blob: "云滴",
  pebble: "鹅卵石",
  bean: "圆豆",
  egg: "暖蛋",
  squircle: "超椭圆",
  tablet: "方牌",
  capsule: "胶囊",
  cylinder: "圆柱",
  hex: "六棱",
  gem: "宝石",
  crystal: "晶簇",
  wedge: "楔形",
  shield: "护盾",
  dome: "穹顶",
  arch: "拱门",
  cloud: "轻云",
  teardrop: "水滴",
  leaf: "新叶",
  square: "方糖",
  sparkle: "星芒",
  clover: "四叶草",
  flower: "花朵",
  heart: "心形",
  house: "小屋",
  star: "五角星",
};

interface DynamicBrandMeta {
  id: string;
  label: string;
  slug: string;
  order: number;
}

const KNOWN_BRANDS: Record<string, DynamicBrandMeta> = {
  claude: { id: "claude", label: "Claude", slug: "claude", order: 0 },
  openai: { id: "openai", label: "GPT", slug: "chatgpt", order: 1 },
  gemini: { id: "gemini", label: "Gemini", slug: "gemini", order: 2 },
  grok: { id: "grok", label: "Grok", slug: "grok", order: 3 },
  deepseek: { id: "deepseek", label: "DeepSeek", slug: "deepseek", order: 4 },
  kimi: { id: "kimi", label: "Kimi", slug: "kimi", order: 5 },
  qwen: { id: "qwen", label: "Qwen", slug: "qwen", order: 6 },
  glm: { id: "glm", label: "GLM", slug: "glm", order: 7 },
  minimax: { id: "minimax", label: "MiniMax", slug: "minimax", order: 8 },
  muse: { id: "muse", label: "Muse", slug: "muse", order: 9 },
  step: { id: "step", label: "Step", slug: "step", order: 10 },
  hunyuan: { id: "hunyuan", label: "混元", slug: "hunyuan", order: 11 },
  doubao: { id: "doubao", label: "豆包", slug: "doubao", order: 12 },
};

function resolveBrandId(engine: AiEngineId | string, model?: string | null): string {
  const e = (engine ?? "").trim().toLowerCase();
  const m = (model ?? "").trim().toLowerCase();
  if (e === "claude") return "claude";
  if (e === "codex" || e === "openai") return "openai";
  if (e === "gemini" || e === "antigravity" || e === "antigravity-acp") return "gemini";
  if (e && KNOWN_BRANDS[e]) return e;
  if (/(grok|\bxai\b)/.test(m)) return "grok";
  if (m.includes("deepseek")) return "deepseek";
  if (/(kimi|moonshot)/.test(m)) return "kimi";
  if (/(qwen|qwq|tongyi)/.test(m)) return "qwen";
  if (/(\bglm\b|glm[-_\s.]?\d|chatglm|zhipu)/.test(m)) return "glm";
  if (m.includes("minimax")) return "minimax";
  if (/(claude|opus|sonnet|haiku)/.test(m)) return "claude";
  if (/(gemini|gemma|antigravity)/.test(m)) return "gemini";
  return e || "openai";
}

function getBrandMeta(brandId: string, fallbackLabel?: string): DynamicBrandMeta {
  const known = KNOWN_BRANDS[brandId];
  if (known) return known;
  return {
    id: brandId,
    label: fallbackLabel?.trim() || brandId,
    slug: brandId,
    order: 99,
  };
}

interface ConnectedBrandTab extends DynamicBrandMeta {
  models: QuickModelOption[];
}

const CRISP_INPUT_CLS =
  "w-full rounded-[10px] border border-[#E5E7EB] bg-white px-3 text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none transition-colors focus:border-[#111315] [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-[var(--bg-canvas)] [.dark_&]:focus:border-[var(--ink-primary)]";

export interface CreateBotFormProps {
  formId: string;
  onClose: () => void;
  onValidityChange: (valid: boolean) => void;
  onSubmittingChange: (submitting: boolean) => void;
}
export type CreateFormProps = CreateBotFormProps;

export function CreateBotForm({ formId, onClose, onValidityChange, onSubmittingChange }: CreateBotFormProps) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [name, setName] = useState(() => pickUniqueBotName(snapshot));
  const [title, setTitle] = useState("");
  const [shape, setShape] = useState<string>(() => pickRandom(GROK_PICKABLE_SHAPES));
  const [color, setColor] = useState<string>(() => pickRandom(AVATAR_COLORS));
  const [pokeKey, setPokeKey] = useState(0);
  const [lookExpanded, setLookExpanded] = useState(false);

  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [enginesLoaded, setEnginesLoaded] = useState(false);
  const [activeBrandId, setActiveBrandId] = useState<string>("");
  const [selectedModelKey, setSelectedModelKey] = useState<string>("");

  const [affiliationMode, setAffiliationMode] = useState<"resident" | "exclusive">("resident");
  const [exclusiveProjectId, setExclusiveProjectId] = useState<string>(
    () => snapshot.projects[0]?.id ?? "",
  );
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void desktopApi
      .fetchEnginesStatus()
      .then((res) => {
        if (!active) return;
        if (res) setEngines(res.engines);
      })
      .finally(() => {
        if (active) setEnginesLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const allModelOptions = useMemo(
    () => buildLiveModelOptions(engines, snapshot.models ?? []),
    [engines, snapshot.models],
  );

  // Dynamically group ALL connected engine brands (Claude, GPT, Gemini, Grok, DeepSeek, Kimi, Qwen, GLM, MiniMax, etc.)
  const connectedBrandTabs = useMemo<ConnectedBrandTab[]>(() => {
    const byBrand = new Map<string, { meta: DynamicBrandMeta; models: QuickModelOption[]; seen: Set<string> }>();
    const ensureBucket = (brandId: string, fallbackLabel?: string) => {
      let bucket = byBrand.get(brandId);
      if (!bucket) {
        bucket = { meta: getBrandMeta(brandId, fallbackLabel), models: [], seen: new Set<string>() };
        byBrand.set(brandId, bucket);
      }
      return bucket;
    };

    const pushOption = (brandId: string, opt: QuickModelOption, fallbackLabel?: string) => {
      const modelNorm = opt.model.trim().toLowerCase();
      if (!modelNorm) return;
      const bucket = ensureBucket(brandId, fallbackLabel);
      if (bucket.seen.has(modelNorm)) return;
      bucket.seen.add(modelNorm);
      bucket.models.push(opt);
    };

    const connectedEngineList = enginesLoaded ? engines.filter(isEngineConnected) : [];

    if (connectedEngineList.length > 0) {
      for (const eng of connectedEngineList) {
        const brandId = resolveBrandId(eng.engine, eng.defaultModel);
        const bucket = ensureBucket(brandId, eng.label);
        const candidates =
          eng.models && eng.models.length > 0
            ? eng.models
            : eng.defaultModel
              ? [{ id: eng.defaultModel, label: eng.defaultModelLabel }]
              : [];
        for (const m of candidates) {
          const cleanId = m.id.trim();
          if (!cleanId) continue;
          pushOption(
            brandId,
            {
              key: `${eng.engine}:${cleanId}`,
              engine: eng.engine,
              family: detectModelFamily(cleanId, eng.engine),
              model: cleanId,
              label: formatModelLabel(cleanId, m.label),
              engineLabel: eng.label || eng.engine,
              available: true,
            },
            eng.label,
          );
        }
        // Also pull any matching connected options from allModelOptions for this engine
        for (const opt of allModelOptions) {
          if (opt.engine === eng.engine && opt.available) {
            pushOption(brandId, opt, eng.label);
          }
        }
        // Keep brand bucket even if engine reports no explicit model list yet
        if (bucket.models.length === 0 && eng.defaultModel) {
          pushOption(
            brandId,
            {
              key: `${eng.engine}:${eng.defaultModel}`,
              engine: eng.engine,
              family: detectModelFamily(eng.defaultModel, eng.engine),
              model: eng.defaultModel,
              label: formatModelLabel(eng.defaultModel, eng.defaultModelLabel),
              engineLabel: eng.label || eng.engine,
              available: true,
            },
            eng.label,
          );
        }
      }
    } else if (!enginesLoaded) {
      for (const opt of allModelOptions) {
        if (!opt.available) continue;
        const brandId = resolveBrandId(opt.engine, opt.model);
        pushOption(brandId, opt, opt.engineLabel);
      }
    }

    return Array.from(byBrand.values())
      .filter((b) => b.models.length > 0)
      .sort((a, b) => a.meta.order - b.meta.order || a.meta.label.localeCompare(b.meta.label))
      .map((b) => ({ ...b.meta, models: b.models }));
  }, [engines, enginesLoaded, allModelOptions]);

  const noEnginesConnected = enginesLoaded && connectedBrandTabs.length === 0;

  const visibleFlatModels = useMemo(
    () => connectedBrandTabs.flatMap((tab) => tab.models),
    [connectedBrandTabs],
  );

  // Initialize or keep a valid selected model strictly within currently connected brands
  useEffect(() => {
    if (connectedBrandTabs.length === 0) {
      if (selectedModelKey) setSelectedModelKey("");
      return;
    }
    if (
      selectedModelKey &&
      connectedBrandTabs.some((t) => t.id === activeBrandId) &&
      visibleFlatModels.some((m) => m.key === selectedModelKey)
    ) {
      return;
    }
    const preferredTab = connectedBrandTabs[0]!;
    const preferredModel = preferredTab.models[0];
    setActiveBrandId(preferredTab.id);
    if (preferredModel) {
      setSelectedModelKey(preferredModel.key);
    }
  }, [connectedBrandTabs, visibleFlatModels, activeBrandId, selectedModelKey]);

  // Keep exclusiveProjectId synced if projects exist and none selected
  useEffect(() => {
    if (affiliationMode === "exclusive" && !exclusiveProjectId && snapshot.projects[0]) {
      setExclusiveProjectId(snapshot.projects[0].id);
    }
  }, [affiliationMode, exclusiveProjectId, snapshot.projects]);

  const effectiveBrandTab =
    connectedBrandTabs.find((t) => t.id === activeBrandId) ?? connectedBrandTabs[0] ?? null;

  const currentChoice =
    visibleFlatModels.find((m) => m.key === selectedModelKey) ??
    effectiveBrandTab?.models[0] ??
    visibleFlatModels[0] ??
    null;

  const activeBrandModels = effectiveBrandTab?.models ?? [];
  const showTabBar = connectedBrandTabs.length > 1;

  const nameConflict = useMemo(() => checkNameConflict(name, snapshot), [name, snapshot]);

  // NEVER disable submit when 0 engines are connected
  const canSubmit =
    name.trim().length > 0 &&
    !nameConflict &&
    (affiliationMode === "resident" || Boolean(exclusiveProjectId));

  useEffect(() => {
    onValidityChange(canSubmit);
  }, [canSubmit, onValidityChange]);

  const handleSelectBrand = (brandId: string) => {
    setActiveBrandId(brandId);
    const tab = connectedBrandTabs.find((t) => t.id === brandId);
    if (tab && tab.models.length > 0 && !tab.models.some((m) => m.key === selectedModelKey)) {
      setSelectedModelKey(tab.models[0]!.key);
    }
  };

  const randomizeLook = () => {
    setShape((prev) => pickRandom(GROK_PICKABLE_SHAPES, prev));
    setColor((prev) => pickRandom(AVATAR_COLORS, prev));
    setPokeKey((k) => k + 1);
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || !canSubmit || busy) return;
    setBusy(true);
    setSubmitError(null);
    onSubmittingChange(true);
    try {
      const ok = await desktopApi.createBot({
        name: trimmed,
        title: title.trim() || "AI 助手",
        engine: currentChoice?.engine ?? "codex",
        model: currentChoice?.model ?? "",
        avatarShape: shape,
        avatarColor: color,
        exclusiveProjectId: affiliationMode === "exclusive" ? exclusiveProjectId || null : null,
      });
      if (!ok) {
        setSubmitError("创建机器人失败，请确认名称未重复且本机服务正常后重试。");
        return;
      }
      await refreshSnapshot();
      onClose();
    } catch {
      setSubmitError("创建机器人失败，请检查本机服务连接后重试。");
    } finally {
      setBusy(false);
      onSubmittingChange(false);
    }
  };

  return (
    <form id={formId} onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
      {/* Top: Live Avatar + Name (collision-free) & Role */}
      <div className="flex items-start gap-4">
        <button
          type="button"
          onClick={() => setPokeKey((k) => k + 1)}
          title="点一下互动"
          className="tp-press flex h-[74px] w-[74px] shrink-0 items-center justify-center rounded-[16px] border border-[#EBECEF] bg-white transition-colors hover:border-[#D1D5DB] [.dark_&]:border-[var(--edge-hairline)] [.dark_&]:bg-[var(--bg-elevated)]"
        >
          <BotAvatar
            bot={{ id: `preview-${shape}-${color}`, name: name || "Bot", avatarShape: shape, avatarColor: color }}
            size={58}
            motion="customize"
            motionKey={`${shape}-${color}-${pokeKey}`}
          />
        </button>

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-1.5">
              <input
                autoFocus
                value={name}
                maxLength={28}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) void handleSubmit();
                }}
                placeholder="输入名称"
                className={cn(
                  CRISP_INPUT_CLS,
                  "h-9 min-w-0 flex-1 text-[14px]",
                  nameConflict && "border-[#dc2626] focus:border-[#dc2626]",
                )}
              />
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setName((prev) => pickUniqueBotName(snapshot, undefined, prev))}
                title="随机换一个不重名的英文名"
              >
                <Dices size={13.5} /> 随机名
              </Button>
            </div>
            {nameConflict ? (
              <div
                className="flex items-center gap-1 px-0.5"
                style={{ fontSize: 11.5, color: "var(--status-danger, #dc2626)" }}
              >
                <AlertCircle size={12} className="shrink-0" />
                <span>与{nameConflict}重名，请换一个名字</span>
              </div>
            ) : null}
          </div>

          <input
            value={title}
            maxLength={48}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="简短描述职责（选填，例如：架构师 / 产品助理）"
            className={cn(CRISP_INPUT_CLS, "h-[34px] text-[13px]")}
          />
        </div>
      </div>

      {/* Model Selector: Dynamic Connected-Only Pure-White Panel */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>模型</span>
          {currentChoice ? (
            <span className="inline-flex items-center gap-1.5" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ background: currentChoice.available ? "var(--status-online)" : "var(--ink-muted)" }}
              />
              <BrandLogo slug={getBrandMeta(resolveBrandId(currentChoice.engine, currentChoice.model)).slug} iconSize={11.5} bare />
              <span>{currentChoice.label}</span>
              <span>· {currentChoice.available ? "已就绪" : "未连接"}</span>
            </span>
          ) : (
            <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>创建后可随时切换</span>
          )}
        </div>

        <div className="flex flex-col rounded-[12px] border border-[#EBECEF] bg-white [.dark_&]:border-[var(--edge-hairline)] [.dark_&]:bg-[var(--bg-elevated)]">
          {/* Dynamic Brand Tab Bar — hidden altogether when 0 or 1 brand is connected */}
          {showTabBar ? (
            <div className="flex items-center gap-0.5 overflow-x-auto border-b border-[#EBECEF] px-2 [.dark_&]:border-[var(--edge-hairline)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {connectedBrandTabs.map((tab) => {
                const active = effectiveBrandTab?.id === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => handleSelectBrand(tab.id)}
                    className={cn(
                      "inline-flex h-9 shrink-0 items-center justify-center gap-1.5 border-0 border-b-2 bg-transparent px-2.5 text-[12px] cursor-pointer outline-none transition-colors -mb-[1px]",
                      active
                        ? "border-[#111315] font-medium text-[#111315] [.dark_&]:border-[var(--ink-primary)] [.dark_&]:text-[var(--ink-primary)]"
                        : "border-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                    )}
                  >
                    <BrandLogo slug={tab.slug} iconSize={12.5} bare />
                    <span className="whitespace-nowrap">{tab.label}</span>
                  </button>
                );
              })}
            </div>
          ) : null}

          {noEnginesConnected ? (
            <div className="px-3.5 py-3 text-[12px] leading-[1.55] text-[var(--ink-tertiary)]">
              暂未连接模型账号，创建后可随时在顶部切换模型
            </div>
          ) : activeBrandModels.length === 0 ? (
            <div className="px-3.5 py-3 text-[12px] text-[var(--ink-tertiary)]">
              正在读取已连接引擎…
            </div>
          ) : (
            <div className="flex max-h-[112px] flex-wrap gap-1.5 overflow-y-auto p-3">
              {activeBrandModels.map((opt) => {
                const selected = currentChoice?.key === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setSelectedModelKey(opt.key)}
                    className={cn(
                      "tp-press inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] transition-colors cursor-pointer",
                      selected
                        ? "border-[#111315] bg-[#111315] font-medium text-white [.dark_&]:border-[var(--accent)] [.dark_&]:bg-[var(--accent)] [.dark_&]:text-[var(--accent-ink)]"
                        : "border-[#E5E7EB] bg-white text-[var(--ink-primary)] hover:border-[#C5C8CE] hover:bg-[#FAFAFB] [.dark_&]:border-[var(--edge-hairline)] [.dark_&]:bg-transparent [.dark_&]:hover:bg-[var(--bg-hover)]",
                    )}
                  >
                    <span className="truncate">{opt.label}</span>
                    {selected ? <Check size={11.5} strokeWidth={2.5} /> : null}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {submitError ? (
        <div
          className="flex items-center gap-1.5 rounded-[10px] px-3 py-2 text-[12px]"
          style={{
            background: "color-mix(in srgb, var(--status-danger, #dc2626) 10%, transparent)",
            border: "0.5px solid color-mix(in srgb, var(--status-danger, #dc2626) 28%, transparent)",
            color: "var(--status-danger, #dc2626)",
          }}
        >
          <AlertCircle size={13} className="shrink-0" />
          <span>{submitError}</span>
        </div>
      ) : null}

      {/* Affiliation Mode Row: 全局常驻 vs 项目专属 */}
      <div className="flex flex-col gap-2.5 border-t border-[#EBECEF] pt-3.5 [.dark_&]:border-[var(--edge-hairline)]">
        <div className="flex items-center justify-between gap-3">
          <div className="flex flex-col">
            <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>归属模式</span>
            <span style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
              {affiliationMode === "resident"
                ? "可跨项目自由拉入任意群聊"
                : "仅限指定项目与该项目群聊使用"}
            </span>
          </div>

          <div className="inline-flex shrink-0 items-center gap-0.5 rounded-[10px] border border-[#EBECEF] bg-white p-0.5 [.dark_&]:border-[var(--edge-hairline)] [.dark_&]:bg-[var(--bg-canvas)]">
            {(
              [
                { id: "resident" as const, label: "全局常驻" },
                { id: "exclusive" as const, label: "项目专属" },
              ]
            ).map((opt) => {
              const active = affiliationMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setAffiliationMode(opt.id)}
                  className={cn(
                    "h-7 rounded-[7px] border-0 px-3 text-[12px] cursor-pointer outline-none transition-colors",
                    active
                      ? "bg-[#111315] font-medium text-white [.dark_&]:bg-[var(--accent)] [.dark_&]:text-[var(--accent-ink)]"
                      : "bg-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]",
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {affiliationMode === "exclusive" ? (
          snapshot.projects.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 rounded-[12px] border border-[#EBECEF] bg-white p-2.5 [.dark_&]:border-[var(--edge-hairline)] [.dark_&]:bg-[var(--bg-elevated)]">
              {snapshot.projects.map((proj) => {
                const picked = exclusiveProjectId === proj.id;
                return (
                  <button
                    key={proj.id}
                    type="button"
                    onClick={() => setExclusiveProjectId(proj.id)}
                    className={cn(
                      "tp-press inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[12px] transition-colors cursor-pointer",
                      picked
                        ? "border-[#111315] bg-[#111315] font-medium text-white [.dark_&]:border-[var(--accent)] [.dark_&]:bg-[var(--accent)] [.dark_&]:text-[var(--accent-ink)]"
                        : "border-[#E5E7EB] bg-white text-[var(--ink-primary)] hover:border-[#C5C8CE] hover:bg-[#FAFAFB] [.dark_&]:border-[var(--edge-hairline)] [.dark_&]:bg-transparent [.dark_&]:hover:bg-[var(--bg-hover)]",
                    )}
                  >
                    <span className="truncate">{proj.name}</span>
                    {picked ? <Check size={11.5} strokeWidth={2.5} /> : null}
                  </button>
                );
              })}
            </div>
          ) : (
            <div
              className="rounded-[10px] border border-[#EBECEF] bg-white px-3 py-2 [.dark_&]:border-[var(--edge-hairline)] [.dark_&]:bg-[var(--bg-elevated)]"
              style={{
                fontSize: 12,
                color: "var(--ink-tertiary)",
              }}
            >
              暂无可用项目，请先新建项目，或切换回「全局常驻」。
            </div>
          )
        ) : null}
      </div>

      {/* Collapsible Appearance Customizer (collapsed by default) */}
      <div className="flex flex-col rounded-[12px] border border-[#EBECEF] bg-white [.dark_&]:border-[var(--edge-hairline)] [.dark_&]:bg-[var(--bg-elevated)]">
        <div className="flex items-center justify-between gap-2 px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <BotAvatar
              bot={{ id: `mini-${shape}-${color}`, avatarShape: shape, avatarColor: color }}
              size={24}
              staticOnly
            />
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: botInk(color) }} />
            <span className="truncate" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
              形象 · {SHAPE_LABELS[shape] ?? shape}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button size="xs" variant="ghost" onClick={randomizeLook}>
              <Dices size={12.5} /> 随机形象
            </Button>
            <Button
              size="xs"
              variant="secondary"
              onClick={() => setLookExpanded((v) => !v)}
            >
              <span>自定义形状与颜色</span>
              {lookExpanded ? <ChevronUp size={12.5} /> : <ChevronDown size={12.5} />}
            </Button>
          </div>
        </div>

        {lookExpanded ? (
          <div className="flex flex-col gap-2.5 border-t border-[#EBECEF] px-3 pt-2.5 pb-3 [.dark_&]:border-[var(--edge-hairline)]">
            <div className="grid grid-cols-9 gap-1">
              {GROK_PICKABLE_SHAPES.map((itemShape) => {
                const picked = shape === itemShape;
                return (
                  <button
                    key={itemShape}
                    type="button"
                    aria-label={itemShape}
                    aria-pressed={picked}
                    onClick={() => {
                      setShape(itemShape);
                      setPokeKey((k) => k + 1);
                    }}
                    className={cn(
                      "tp-press flex h-9 items-center justify-center rounded-[10px] border transition-colors",
                      picked
                        ? "border-[#111315] bg-white [.dark_&]:border-[var(--ink-primary)] [.dark_&]:bg-[var(--bg-canvas)]"
                        : "border-transparent bg-transparent hover:border-[#EBECEF] hover:bg-[#FAFAFB] [.dark_&]:hover:border-[var(--edge-hairline)] [.dark_&]:hover:bg-[var(--bg-hover)]",
                    )}
                  >
                    <BotAvatar
                      bot={{ id: `pick-${itemShape}-${color}`, avatarShape: itemShape, avatarColor: color }}
                      size={24}
                      staticOnly
                    />
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {AVATAR_COLORS.map((itemColor) => {
                const picked = color === itemColor;
                return (
                  <button
                    key={itemColor}
                    type="button"
                    aria-label={itemColor}
                    aria-pressed={picked}
                    onClick={() => {
                      setColor(itemColor);
                      setPokeKey((k) => k + 1);
                    }}
                    className="tp-press h-5 w-5 rounded-full transition-transform hover:scale-110"
                    style={{
                      background: botInk(itemColor),
                      boxShadow: picked
                        ? "0 0 0 1.5px var(--bg-canvas), 0 0 0 3px var(--ink-primary)"
                        : "inset 0 0 0 0.5px rgba(0,0,0,0.12)",
                    }}
                  />
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
    </form>
  );
}
