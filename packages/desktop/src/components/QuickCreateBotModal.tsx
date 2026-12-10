import {
  LIVING_ACCESSORY_LABELS,
  LIVING_PALETTE_IDS,
  LIVING_PATTERNS,
  THREE_PACE_SHAPES,
  detectModelFamily,
  encodeLivingAvatarSpec,
  getNativeEffortOptions,
  mapWorkflowEffortToNative,
  parseLivingAvatarSpec,
  type AiEngineId,
  type Bot,
  type EngineAccountStatus,
} from "@3pace/shared";
import { BotAvatar, Button, LivingAvatarEditor, Modal, cn } from "@3pace/ui";
import { AlertCircle, Check, ChevronDown, Dices, Loader2, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { checkNameConflict, pickUniqueBotName } from "../views/contacts/nameRegistry.ts";
import { isEngineConnected } from "../views/messages/ComposerControls.tsx";
import { formatModelLabel } from "../views/messages/modelHelpers.ts";

export interface QuickCreateBotModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (bot: Bot) => void | Promise<void>;
  title?: string;
  subtitle?: string;
}

type EffortLevel = NonNullable<Bot["effortLevel"]>;

function pickRandom<T>(list: readonly T[], exclude?: T): T {
  if (list.length <= 1) return list[0]!;
  let picked = list[Math.floor(Math.random() * list.length)]!;
  for (let i = 0; i < 4 && picked === exclude; i++) {
    picked = list[Math.floor(Math.random() * list.length)]!;
  }
  return picked;
}

function randomLivingLook(prevEncodedShape?: string, prevColor?: string): { shape: string; color: string } {
  const prevSpec = prevEncodedShape ? parseLivingAvatarSpec(prevEncodedShape, prevColor, "quick-create") : null;
  const nextShape = pickRandom(THREE_PACE_SHAPES, prevSpec?.shape);
  const nextPattern = pickRandom(LIVING_PATTERNS, prevSpec?.pattern);
  const nextColor = pickRandom(LIVING_PALETTE_IDS, prevSpec?.paletteId);
  const nextGlasses = Math.random() < 0.25;
  return {
    shape: encodeLivingAvatarSpec({
      shape: nextShape,
      pattern: nextPattern,
      glasses: nextGlasses,
    }),
    color: nextColor,
  };
}

interface ConnectedEngineGroup {
  engine: AiEngineId;
  label: string;
  models: Array<{ id: string; label: string }>;
}

const INPUT_CLS =
  "w-full rounded-[10px] border-[0.5px] border-[var(--edge-strong)] bg-[var(--bg-canvas)] px-3 text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none transition-colors focus:border-[var(--ink-primary)]";

export function QuickCreateBotModal({
  open,
  onClose,
  onCreated,
  title = "快捷新建机器人",
  subtitle = "选择已连接的引擎与模型，创建后将自动加入当前协作。",
}: QuickCreateBotModalProps) {
  const { snapshot, refreshSnapshot } = useAppState();

  const [name, setName] = useState("");
  const [roleTitle, setRoleTitle] = useState("");
  const [shape, setShape] = useState<string>(() => randomLivingLook().shape);
  const [color, setColor] = useState<string>(() => pickRandom(LIVING_PALETTE_IDS));
  const [showAvatarEditor, setShowAvatarEditor] = useState(false);
  const [pokeKey, setPokeKey] = useState(0);
  const [effortLevel, setEffortLevel] = useState<EffortLevel>("medium");

  const lookSpec = useMemo(
    () => parseLivingAvatarSpec(shape, color, "quick-create-bot"),
    [shape, color],
  );

  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [enginesLoading, setEnginesLoading] = useState(false);
  const [selectedEngine, setSelectedEngine] = useState<AiEngineId | "">("");
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const nativeEffortOptions = useMemo(
    () => getNativeEffortOptions(selectedEngine, selectedModel),
    [selectedEngine, selectedModel],
  );
  const effectiveEffortLevel = useMemo(
    () =>
      mapWorkflowEffortToNative(effortLevel, selectedEngine, selectedModel) ??
      nativeEffortOptions[Math.floor((nativeEffortOptions.length - 1) / 2)]?.value,
    [effortLevel, selectedEngine, selectedModel, nativeEffortOptions],
  );

  // Reset form state & load live connected engines each time the modal opens
  useEffect(() => {
    if (!open) return;
    let active = true;
    const initialLook = randomLivingLook();
    setName(pickUniqueBotName(snapshot));
    setRoleTitle("");
    setShape(initialLook.shape);
    setColor(initialLook.color);
    setShowAvatarEditor(false);
    setEffortLevel("medium");
    setErrorMsg(null);
    setSubmitting(false);
    setEnginesLoading(true);

    void desktopApi
      .fetchEnginesStatus()
      .then((res) => {
        if (!active) return;
        setEngines(res?.engines ?? []);
      })
      .finally(() => {
        if (active) setEnginesLoading(false);
      });

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Strictly only show user's actually connected engines
  const connectedEngines = useMemo<ConnectedEngineGroup[]>(() => {
    const groups: ConnectedEngineGroup[] = [];
    for (const eng of engines) {
      if (!isEngineConnected(eng)) continue;
      const seen = new Set<string>();
      const models: Array<{ id: string; label: string }> = [];

      const pushModel = (id: string, label?: string) => {
        const cleanId = id.trim();
        if (!cleanId) return;
        const key = cleanId.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        models.push({ id: cleanId, label: formatModelLabel(cleanId, label) });
      };

      for (const m of eng.models ?? []) {
        pushModel(m.id, m.label);
      }
      if (eng.defaultModel) {
        pushModel(eng.defaultModel, eng.defaultModelLabel);
      }
      if (models.length === 0) {
        // Check snapshot.models for connected models on this exact engine
        for (const sm of snapshot.models ?? []) {
          if (sm.engine === eng.engine && sm.connected) {
            pushModel(sm.model, sm.displayName);
          }
        }
      }
      if (models.length > 0) {
        groups.push({
          engine: eng.engine,
          label: eng.label || eng.engine,
          models,
        });
      }
    }
    return groups;
  }, [engines, snapshot.models]);

  // Auto-select first connected engine & model when loaded
  useEffect(() => {
    if (!open || connectedEngines.length === 0) return;
    const matchedEngine = connectedEngines.find((g) => g.engine === selectedEngine) ?? connectedEngines[0]!;
    if (matchedEngine.engine !== selectedEngine) {
      setSelectedEngine(matchedEngine.engine);
    }
    if (!matchedEngine.models.some((m) => m.id === selectedModel)) {
      setSelectedModel(matchedEngine.models[0]?.id ?? "");
    }
  }, [open, connectedEngines, selectedEngine, selectedModel]);

  const activeEngineGroup = useMemo(
    () => connectedEngines.find((g) => g.engine === selectedEngine) ?? connectedEngines[0] ?? null,
    [connectedEngines, selectedEngine],
  );

  const nameConflict = useMemo(() => checkNameConflict(name, snapshot), [name, snapshot]);

  // NEVER disable submit when 0 engines are connected
  const canSubmit =
    Boolean(name.trim()) &&
    !nameConflict &&
    !submitting;

  const handleSubmit = async () => {
    const trimmed = name.trim();
    if (!trimmed || !canSubmit) return;
    setSubmitting(true);
    setErrorMsg(null);
    const prevIds = new Set(snapshot.bots.map((b) => b.id));
    try {
      const ok = await desktopApi.createBot({
        name: trimmed,
        title: roleTitle.trim() || "AI 成员",
        engine: activeEngineGroup?.engine ?? "codex",
        model: activeEngineGroup ? selectedModel : "",
        effortLevel: nativeEffortOptions.length > 0 ? effectiveEffortLevel : undefined,
        avatarShape: shape,
        avatarColor: color,
        exclusiveProjectId: null,
      });
      if (!ok) {
        setErrorMsg("创建机器人失败，请确认本机服务运行正常后重试。");
        return;
      }

      const fresh = await desktopApi.fetchBootstrap();
      await refreshSnapshot();

      const candidates = fresh?.bots ?? [];
      const created =
        candidates.find((b) => !prevIds.has(b.id) && b.name.toLowerCase() === trimmed.toLowerCase()) ??
        candidates
          .filter((b) => !prevIds.has(b.id))
          .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0] ??
        candidates.find((b) => b.name.toLowerCase() === trimmed.toLowerCase());

      if (created) {
        await onCreated(created);
      }
      onClose();
    } catch {
      setErrorMsg("创建机器人失败，请检查本机服务连接后重试。");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!submitting) onClose();
      }}
      title={title}
      subtitle={subtitle}
      widthClass="max-w-[480px]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button variant="primary" disabled={!canSubmit} onClick={() => void handleSubmit()}>
            {submitting ? (
              <>
                <Loader2 size={13} className="animate-spin" />
                <span>创建中…</span>
              </>
            ) : (
              <span>创建并加入</span>
            )}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Identity Row: Avatar + Name + Optional Role */}
        <div className="flex items-start gap-3.5">
          <button
            type="button"
            title="点击随机更换形象"
            onClick={() => {
              const next = randomLivingLook(shape, color);
              setShape(next.shape);
              setColor(next.color);
              setPokeKey((k) => k + 1);
            }}
            className="tp-press flex h-[64px] w-[64px] shrink-0 cursor-pointer items-center justify-center rounded-[14px] bg-[var(--bg-elevated)] transition-colors hover:bg-[var(--bg-hover)]"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          >
            <BotAvatar
              bot={{ id: "quick-create-bot", name: name || "Bot", avatarShape: shape, avatarColor: color }}
              size={50}
              motion="customize"
              motionKey={`${shape}-${color}-${pokeKey}`}
              followPointer
            />
          </button>

          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="flex items-center gap-1.5">
              <input
                autoFocus
                value={name}
                maxLength={28}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing && canSubmit) {
                    e.preventDefault();
                    void handleSubmit();
                  }
                }}
                placeholder="输入机器人名称"
                className={cn(
                  INPUT_CLS,
                  "h-9 min-w-0 flex-1 text-[13.5px]",
                  nameConflict && "border-[var(--status-danger)]",
                )}
              />
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setName((prev) => pickUniqueBotName(snapshot, undefined, prev))}
                title="随机换一个不重名的名字"
              >
                <Dices size={13} />
              </Button>
            </div>
            {nameConflict ? (
              <div
                className="flex items-center gap-1 px-0.5 text-[11.5px]"
                style={{ color: "var(--status-danger)" }}
              >
                <AlertCircle size={12} className="shrink-0" />
                <span>与{nameConflict}重名，请换一个名字</span>
              </div>
            ) : null}

            <input
              value={roleTitle}
              maxLength={40}
              onChange={(e) => setRoleTitle(e.target.value)}
              placeholder="职责 / 头衔（选填，例如：前端架构 / 评审专家）"
              className={cn(INPUT_CLS, "h-8.5 text-[12.5px]")}
            />
          </div>
        </div>

        {/* Compact Appearance & Accessories Drawer */}
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => setShowAvatarEditor((v) => !v)}
            className="tp-press flex w-full cursor-pointer items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            <span className="flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-[var(--ink-primary)]">
              <Sparkles size={12.5} className="shrink-0 text-[var(--ink-tertiary)]" />
              <span>外观与配饰</span>
              {lookSpec.accessories.length > 0 ? (
                <span className="flex items-center gap-1 overflow-hidden">
                  {lookSpec.accessories.map((acc) => (
                    <span
                      key={acc}
                      className="rounded-full px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--ink-secondary)]"
                      style={{ background: "var(--bg-subtle)" }}
                    >
                      {LIVING_ACCESSORY_LABELS[acc]}
                    </span>
                  ))}
                </span>
              ) : (
                <span className="text-[11px] font-normal text-[var(--ink-tertiary)]">
                  可搭配头饰、眼镜与领饰
                </span>
              )}
            </span>
            <ChevronDown
              size={13}
              className={cn(
                "shrink-0 text-[var(--ink-tertiary)] transition-transform duration-150",
                showAvatarEditor && "rotate-180",
              )}
            />
          </button>

          {showAvatarEditor ? (
            <LivingAvatarEditor
              compact
              tabbed
              initialTab="accessory"
              seed="quick-create-bot"
              name={name.trim() || "Bot"}
              shape={shape}
              color={color}
              onChangeShape={setShape}
              onChangeColor={setColor}
            />
          ) : null}
        </div>

        {/* Connected Engine + Model Picker */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-medium text-[var(--ink-primary)]">引擎与模型</span>
            {activeEngineGroup && selectedModel ? (
              <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--ink-tertiary)]">
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: "var(--status-online)" }}
                />
                <span>
                  {activeEngineGroup.label} · {formatModelLabel(selectedModel)}
                </span>
              </span>
            ) : null}
          </div>

          <div
            className="flex flex-col overflow-hidden rounded-[12px]"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
            }}
          >
            {enginesLoading ? (
              <div className="flex items-center justify-center gap-2 px-3 py-6 text-[12px] text-[var(--ink-tertiary)]">
                <Loader2 size={13} className="animate-spin" />
                <span>正在读取已连接引擎…</span>
              </div>
            ) : connectedEngines.length === 0 ? (
              <div className="px-3.5 py-4 text-center text-[12px] leading-[1.6] text-[var(--ink-tertiary)]">
                暂未连接模型账号，创建后可随时在顶部切换模型
              </div>
            ) : (
              <>
                {/* Connected Engine Tabs */}
                {connectedEngines.length > 1 ? (
                  <div
                    className="flex items-center gap-1 overflow-x-auto px-2 py-1.5"
                    style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
                  >
                    {connectedEngines.map((grp) => {
                      const active = grp.engine === activeEngineGroup?.engine;
                      return (
                        <button
                          key={grp.engine}
                          type="button"
                          onClick={() => {
                            setSelectedEngine(grp.engine);
                            if (grp.models[0]) setSelectedModel(grp.models[0].id);
                          }}
                          className={cn(
                            "tp-press inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[7px] border-0 px-2.5 text-[12px] outline-none transition-colors",
                            active
                              ? "bg-[var(--accent)] font-medium text-[var(--accent-ink)]"
                              : "bg-transparent font-normal text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                          )}
                        >
                          <span>{grp.label}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                {/* Models for Active Engine */}
                <div className="flex max-h-[136px] flex-wrap gap-1.5 overflow-y-auto p-2.5">
                  {(activeEngineGroup?.models ?? []).map((m) => {
                    const picked = m.id === selectedModel;
                    const family = detectModelFamily(m.id, activeEngineGroup?.engine);
                    return (
                      <button
                        key={`${activeEngineGroup?.engine}:${m.id}`}
                        type="button"
                        onClick={() => setSelectedModel(m.id)}
                        title={`${m.id} (${family})`}
                        className={cn(
                          "tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] transition-colors",
                          picked
                            ? "bg-[var(--accent)] font-medium text-[var(--accent-ink)]"
                            : "bg-[var(--bg-canvas)] font-normal text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]",
                        )}
                        style={{
                          border: picked
                            ? "0.5px solid var(--accent)"
                            : "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <span className="truncate">{m.label}</span>
                        {picked ? <Check size={11.5} strokeWidth={2.4} /> : null}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Model-Native Thinking Effort Selector (hidden when model has no effort knob) */}
        {nativeEffortOptions.length > 0 ? (
          <div
            className="flex items-center justify-between gap-3 pt-3"
            style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex flex-col">
              <span className="text-[12.5px] font-medium text-[var(--ink-primary)]">思考深度</span>
              <span className="text-[11px] text-[var(--ink-tertiary)]">
                控制默认推理预算，后续可随时在顶部头像卡片调整
              </span>
            </div>

            <div
              role="radiogroup"
              aria-label="思考深度"
              className="grid shrink-0 gap-0.5 rounded-[9px] p-0.5"
              style={{
                gridTemplateColumns: `repeat(${nativeEffortOptions.length}, minmax(0, 1fr))`,
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              {nativeEffortOptions.map((opt) => {
                const active = effectiveEffortLevel === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setEffortLevel(opt.value)}
                    className={cn(
                      "tp-press flex h-[26px] min-w-[44px] cursor-pointer items-center justify-center rounded-[7px] border-0 px-2 text-[11.5px] outline-none transition-all",
                      active
                        ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                        : "bg-transparent font-normal text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {errorMsg ? (
          <div
            className="flex items-center gap-1.5 rounded-[10px] px-3 py-2 text-[12px]"
            style={{
              background: "color-mix(in srgb, var(--status-danger) 10%, transparent)",
              border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
              color: "var(--status-danger)",
            }}
          >
            <AlertCircle size={13} className="shrink-0" />
            <span>{errorMsg}</span>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
