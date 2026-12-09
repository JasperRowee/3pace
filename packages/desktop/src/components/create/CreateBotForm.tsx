import {
  LIVING_PALETTE_IDS,
  LIVING_PATTERNS,
  THREE_PACE_SHAPES,
  detectModelFamily,
  encodeLivingAvatarSpec,
  type AiEngineId,
  type EngineAccountStatus,
} from "@3pace/shared";
import { Button, LivingAvatarEditor, cn } from "@3pace/ui";
import { AlertCircle, Check, ChevronDown, Dices } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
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

function randomLivingShape(): string {
  return encodeLivingAvatarSpec({
    shape: pickRandom(THREE_PACE_SHAPES),
    pattern: pickRandom(LIVING_PATTERNS),
    glasses: Math.random() < 0.2,
  });
}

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
  const [shape, setShape] = useState<string>(() => randomLivingShape());
  const [color, setColor] = useState<string>(() => pickRandom(LIVING_PALETTE_IDS));

  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [enginesLoaded, setEnginesLoaded] = useState(false);
  const [activeBrandId, setActiveBrandId] = useState<string>("");
  const [selectedModelKey, setSelectedModelKey] = useState<string>("");
  const [modelPopoverOpen, setModelPopoverOpen] = useState(false);
  const modelPopoverRef = useRef<HTMLDivElement | null>(null);

  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!modelPopoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (modelPopoverRef.current?.contains(e.target as Node | null)) return;
      setModelPopoverOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setModelPopoverOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [modelPopoverOpen]);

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
  const canSubmit = name.trim().length > 0 && !nameConflict;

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
        exclusiveProjectId: null,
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

  const currentBrandSlug = currentChoice
    ? getBrandMeta(resolveBrandId(currentChoice.engine, currentChoice.model)).slug
    : null;

  return (
    <form id={formId} onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3">
      {/* Top Compact Header Row: Left = Name + Role + 随机名; Right = Compact Model Pill + Popover */}
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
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
                "h-8 min-w-0 flex-1 text-[13.5px]",
                nameConflict && "border-[#dc2626] focus:border-[#dc2626]",
              )}
            />
            <Button
              size="xs"
              variant="secondary"
              onClick={() => setName((prev) => pickUniqueBotName(snapshot, undefined, prev))}
              title="随机换一个不重名的英文名"
              className="h-8 shrink-0 px-2.5"
            >
              <Dices size={13} /> 随机名
            </Button>
          </div>

          <input
            value={title}
            maxLength={48}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="简短描述职责（选填，例如：架构师 / 产品助理）"
            className={cn(CRISP_INPUT_CLS, "h-[30px] text-[12.5px]")}
          />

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

        {/* Right: Compact Selected Model Pill + Anchored Provider/Model Popover */}
        <div ref={modelPopoverRef} className="relative shrink-0">
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={modelPopoverOpen}
            onClick={() => setModelPopoverOpen((v) => !v)}
            title={currentChoice ? `${currentChoice.label} · 点击切换模型` : "选择模型"}
            className={cn(
              "tp-press inline-flex h-8 max-w-[188px] cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium transition-colors outline-none",
              modelPopoverOpen
                ? "border-[#111315] bg-[#FAFAFB] text-[var(--ink-primary)] [.dark_&]:border-[var(--ink-primary)] [.dark_&]:bg-[var(--bg-hover)]"
                : "border-[#E5E7EB] bg-white text-[var(--ink-primary)] hover:border-[#C5C8CE] hover:bg-[#FAFAFB] [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-[var(--bg-elevated)]",
            )}
          >
            {currentChoice && currentBrandSlug ? (
              <>
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{
                    background: currentChoice.available ? "var(--status-online)" : "var(--ink-muted)",
                  }}
                />
                <BrandLogo slug={currentBrandSlug} iconSize={12.5} bare />
                <span className="truncate">{currentChoice.label}</span>
              </>
            ) : (
              <span className="truncate text-[var(--ink-tertiary)]">
                {noEnginesConnected ? "暂未连接模型" : "读取模型…"}
              </span>
            )}
            <ChevronDown
              size={12}
              className={cn(
                "shrink-0 text-[var(--ink-tertiary)] transition-transform duration-150",
                modelPopoverOpen && "rotate-180",
              )}
            />
          </button>

          {modelPopoverOpen ? (
            <div
              className="absolute right-0 top-full z-50 mt-1.5 flex w-[316px] flex-col overflow-hidden rounded-[14px] border border-[#E5E7EB] bg-white [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-[var(--bg-elevated)]"
              style={{ boxShadow: "var(--shadow-float, 0 12px 32px rgba(0,0,0,0.14))" }}
            >
              {/* Provider Tabs (Claude / GPT / Gemini / Grok / ...) */}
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
                          "inline-flex h-9 shrink-0 cursor-pointer items-center justify-center gap-1.5 border-0 border-b-2 bg-transparent px-2.5 text-[12px] outline-none transition-colors -mb-[1px]",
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
                <div className="flex max-h-[210px] flex-col gap-0.5 overflow-y-auto p-1.5">
                  {activeBrandModels.map((opt) => {
                    const selected = currentChoice?.key === opt.key;
                    const optSlug = getBrandMeta(resolveBrandId(opt.engine, opt.model)).slug;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => {
                          setSelectedModelKey(opt.key);
                          setModelPopoverOpen(false);
                        }}
                        className={cn(
                          "tp-press flex w-full cursor-pointer items-center justify-between gap-2 rounded-[9px] border-0 px-2.5 py-2 text-left text-[12.5px] transition-colors outline-none",
                          selected
                            ? "bg-[#111315] font-medium text-white [.dark_&]:bg-[var(--accent)] [.dark_&]:text-[var(--accent-ink)]"
                            : "bg-transparent text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <BrandLogo slug={optSlug} iconSize={13} bare />
                          <span className="truncate">{opt.label}</span>
                        </span>
                        {selected ? <Check size={12.5} strokeWidth={2.4} className="shrink-0" /> : null}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : null}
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

      {/* Living Shapes 4-Tab Avatar Editor (形状 | 纹路 | 颜色 | 配饰) */}
      <LivingAvatarEditor
        compact
        tabbed
        seed="create-bot-preview"
        name={name.trim() || "Bot"}
        shape={shape}
        color={color}
        onChangeShape={setShape}
        onChangeColor={setColor}
      />
    </form>
  );
}
