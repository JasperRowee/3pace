import { useId, useMemo, useState } from "react";
import { Check, Shuffle, X } from "lucide-react";
import {
  ACCESSORY_CATEGORIES,
  LIVING_ACCESSORY_LABELS,
  LIVING_PALETTES,
  LIVING_PALETTE_IDS,
  LIVING_PATTERNS,
  LIVING_PATTERN_LABELS,
  THREE_PACE_SHAPES,
  THREE_PACE_SHAPE_LABELS,
  THREE_PACE_SHAPE_VIBES,
  encodeLivingAvatarSpec,
  getAccessoryCategory,
  parseLivingAvatarSpec,
  type LivingAccessory,
  type LivingPaletteId,
  type LivingPattern,
  type MausMotion,
  type MausState,
  type ThreePaceShape,
  type WearableLivingAccessory,
} from "@3pace/shared";
import { BotAvatar } from "./avatar";
import { cn } from "./cn";
import {
  getBodyTransformForAccessory,
  getShapeRadii,
  radiiToPath,
  renderLivingAuraSvg,
  renderLivingBgSvg,
  renderLivingFaceSvg,
  renderLivingHatSvg,
  renderLivingNeckSvg,
} from "./threePaceBotEngine";

export interface LivingAvatarEditorProps {
  seed?: string;
  name?: string;
  /** Encoded (`"squircle:horizon:glasses"`) or plain (`"circle"`) avatarShape string */
  shape: string;
  /** Palette ID (`"blue"`, `"black"`, `"red"`, etc.) */
  color: string;
  onChangeShape: (nextEncodedShape: string) => void;
  onChangeColor: (nextColor: string) => void;
  /** Compact layout for CreateBotForm / Onboarding / Mobile */
  compact?: boolean;
  /** Use compact 4-tab layout (`形状 | 纹路 | 颜色 | 配饰`) to avoid vertical overflow (default `true`) */
  tabbed?: boolean;
  /** Initial active tab when `tabbed` is true (default `"shape"`) */
  initialTab?: "shape" | "pattern" | "color" | "accessory";
  className?: string;
}

type PreviewStateKey = "idle" | "thinking" | "working" | "celebrate" | "poke";
type EditorTabKey = "shape" | "pattern" | "color" | "accessory";

const PREVIEW_STATE_PILLS: readonly { key: PreviewStateKey; label: string; state?: MausState }[] = [
  { key: "idle", label: "待机", state: "idle" },
  { key: "thinking", label: "思考", state: "thinking" },
  { key: "working", label: "执行", state: "working" },
  { key: "celebrate", label: "庆祝", state: "celebrate" },
  { key: "poke", label: "戳一下" },
];

const EDITOR_TABS: readonly { key: EditorTabKey; label: string }[] = [
  { key: "shape", label: "形状" },
  { key: "pattern", label: "纹路" },
  { key: "color", label: "颜色" },
  { key: "accessory", label: "配饰" },
];

export function LivingAvatarEditor({
  seed = "bot-editor",
  name,
  shape,
  color,
  onChangeShape,
  onChangeColor,
  compact = false,
  tabbed = true,
  initialTab = "shape",
  className,
}: LivingAvatarEditorProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [activeTab, setActiveTab] = useState<EditorTabKey>(initialTab);
  const [previewState, setPreviewState] = useState<MausState>("idle");
  const [pokeMotion, setPokeMotion] = useState<MausMotion>("none");
  const [pokeKey, setPokeKey] = useState(0);

  const spec = useMemo(
    () => parseLivingAvatarSpec(shape, color, seed),
    [shape, color, seed],
  );

  const accessoriesKey = spec.accessories.join("+");
  const activeAccessorySet = useMemo(() => new Set<LivingAccessory>(spec.accessories), [accessoriesKey]);

  const encodedCurrent = useMemo(
    () =>
      encodeLivingAvatarSpec({
        shape: spec.shape,
        pattern: spec.pattern,
        accessories: spec.accessories,
      }),
    [spec.shape, spec.pattern, accessoriesKey],
  );

  const heroBot = useMemo(
    () => ({
      id: seed,
      name: name || "Bot",
      avatarShape: encodedCurrent,
      avatarColor: spec.paletteId,
      avatarCrop: "mascot" as const,
    }),
    [seed, name, encodedCurrent, spec.paletteId],
  );

  const handleSelectShape = (nextShape: ThreePaceShape) => {
    onChangeShape(
      encodeLivingAvatarSpec({
        shape: nextShape,
        pattern: spec.pattern,
        accessories: spec.accessories,
      }),
    );
  };

  const handleSelectPattern = (nextPattern: LivingPattern) => {
    onChangeShape(
      encodeLivingAvatarSpec({
        shape: spec.shape,
        pattern: nextPattern,
        accessories: spec.accessories,
      }),
    );
  };

  const handleToggleAccessory = (target: WearableLivingAccessory) => {
    const exists = activeAccessorySet.has(target);
    const targetCat = getAccessoryCategory(target);
    const nextAccessories = exists
      ? spec.accessories.filter((a) => a !== target)
      : [
          ...spec.accessories.filter((a) => !targetCat || getAccessoryCategory(a) !== targetCat),
          target,
        ];
    onChangeShape(
      encodeLivingAvatarSpec({
        shape: spec.shape,
        pattern: spec.pattern,
        accessories: nextAccessories,
      }),
    );
  };

  const handleClearAccessories = () => {
    if (spec.accessories.length === 0) return;
    onChangeShape(
      encodeLivingAvatarSpec({
        shape: spec.shape,
        pattern: spec.pattern,
        accessories: [],
      }),
    );
  };

  const handleRandomize = () => {
    const pick = <T,>(arr: readonly T[], exclude?: T): T => {
      if (arr.length <= 1) return arr[0]!;
      let candidate = arr[Math.floor(Math.random() * arr.length)]!;
      if (candidate === exclude) {
        const idx = (arr.indexOf(candidate) + 1) % arr.length;
        candidate = arr[idx]!;
      }
      return candidate;
    };
    const nextShape = pick(THREE_PACE_SHAPES, spec.shape);
    const nextPattern = pick(LIVING_PATTERNS, spec.pattern);
    const nextColor: LivingPaletteId = pick(LIVING_PALETTE_IDS, spec.paletteId);

    // Pick 0, 1, or 2 accessories from distinct categories for cohesive inspiration
    const roll = Math.random();
    const count = roll < 0.2 ? 0 : roll < 0.65 ? 1 : 2;
    const shuffledCats = [...ACCESSORY_CATEGORIES].sort(() => Math.random() - 0.5);
    const nextAccessories: WearableLivingAccessory[] = [];
    for (let i = 0; i < count && i < shuffledCats.length; i++) {
      nextAccessories.push(pick(shuffledCats[i]!.items));
    }

    onChangeShape(
      encodeLivingAvatarSpec({
        shape: nextShape,
        pattern: nextPattern,
        accessories: nextAccessories,
      }),
    );
    onChangeColor(nextColor);
  };

  const triggerPoke = () => {
    setPokeMotion("surprise");
    setPokeKey((k) => k + 1);
  };

  const handleStatePill = (pill: (typeof PREVIEW_STATE_PILLS)[number]) => {
    if (pill.key === "poke") {
      triggerPoke();
      return;
    }
    setPokeMotion("none");
    if (pill.state) setPreviewState(pill.state);
  };

  const heroSize = compact ? 72 : 88;
  const shapeThumbSize = compact ? 36 : 44;
  const patternThumbSize = compact ? 28 : 36;
  const accessoryThumbSize = compact ? 22 : 26;
  const currentShapePath = useMemo(() => radiiToPath(getShapeRadii(spec.shape)), [spec.shape]);
  const squirclePath = useMemo(() => radiiToPath(getShapeRadii("squircle")), []);

  const renderShapePanel = () => (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
        gap: compact ? 6 : 7,
      }}
    >
      {THREE_PACE_SHAPES.map((sId) => {
        const active = spec.shape === sId;
        const clipId = `ed-sh-${uid}-${sId}`;
        const d = radiiToPath(getShapeRadii(sId));
        const bodyTf = getBodyTransformForAccessory(spec.accessories);
        const bodyOpen = bodyTf ? `<g transform="${bodyTf}">` : `<g>`;
        return (
          <button
            key={sId}
            type="button"
            onClick={() => handleSelectShape(sId)}
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: compact ? 3 : 4,
              padding: compact ? "7px 4px 6px" : "8px 4px 7px",
              borderRadius: 12,
              background: "var(--bg-canvas, var(--m-bg, #ffffff))",
              border: active
                ? "1.5px solid var(--ink-primary, #0d0d0d)"
                : "1px solid var(--edge-hairline, rgba(13,13,13,0.08))",
              cursor: "pointer",
              transition: "border-color 0.14s ease, transform 0.14s ease",
              color: active
                ? "var(--ink-primary, #0d0d0d)"
                : "var(--ink-secondary, #3d3d3d)",
            }}
          >
            <svg
              viewBox="0 0 100 100"
              width={shapeThumbSize}
              height={shapeThumbSize}
              style={{
                display: "block",
                width: shapeThumbSize,
                height: shapeThumbSize,
                overflow: "visible",
              }}
              dangerouslySetInnerHTML={{
                __html:
                  `<defs><clipPath id="${clipId}"><path d="${d}"/></clipPath></defs>` +
                  renderLivingAuraSvg(spec.palette, spec.accessories) +
                  bodyOpen +
                  `<g clip-path="url(#${clipId})">${renderLivingBgSvg(spec.pattern, spec.palette)}${renderLivingNeckSvg(spec.palette, spec.accessories)}${renderLivingFaceSvg(spec.palette, "idle", spec.accessories)}</g>` +
                  `</g>` +
                  renderLivingHatSvg(spec.palette, spec.accessories),
              }}
            />
            <span style={{ fontSize: 11, fontWeight: active ? 650 : 550, lineHeight: 1.15 }}>
              {THREE_PACE_SHAPE_LABELS[sId]}
            </span>
            {!compact ? (
              <span
                style={{
                  fontSize: 9.5,
                  color: "var(--ink-muted, var(--m-ink-3, #9a9a9a))",
                  lineHeight: 1.1,
                }}
              >
                {THREE_PACE_SHAPE_VIBES[sId]}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );

  const renderPatternPanel = () => (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: compact
          ? "repeat(5, minmax(0, 1fr))"
          : "repeat(7, minmax(0, 1fr))",
        gap: compact ? 5 : 7,
      }}
    >
      {LIVING_PATTERNS.map((pat) => {
        const active = spec.pattern === pat;
        const clipId = `ed-pat-${uid}-${pat}`;
        return (
          <button
            key={pat}
            type="button"
            onClick={() => handleSelectPattern(pat)}
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 3,
              padding: compact ? "5px 2px" : "7px 4px",
              borderRadius: 11,
              background: "var(--bg-canvas, var(--m-bg, #ffffff))",
              border: active
                ? "1.5px solid var(--ink-primary, #0d0d0d)"
                : "1px solid var(--edge-hairline, rgba(13,13,13,0.08))",
              cursor: "pointer",
              transition: "border-color 0.14s ease",
              color: active
                ? "var(--ink-primary, #0d0d0d)"
                : "var(--ink-secondary, #3d3d3d)",
            }}
          >
            <svg
              viewBox="0 0 100 100"
              width={patternThumbSize}
              height={patternThumbSize}
              style={{ display: "block", width: patternThumbSize, height: patternThumbSize }}
              dangerouslySetInnerHTML={{
                __html:
                  `<defs><clipPath id="${clipId}"><path d="${squirclePath}"/></clipPath></defs>` +
                  `<g clip-path="url(#${clipId})">${renderLivingBgSvg(pat, spec.palette)}</g>`,
              }}
            />
            <span
              style={{
                fontSize: compact ? 9.5 : 10,
                fontWeight: active ? 650 : 500,
                lineHeight: 1.15,
                whiteSpace: "nowrap",
              }}
            >
              {LIVING_PATTERN_LABELS[pat]}
            </span>
          </button>
        );
      })}
    </div>
  );

  const renderColorPanel = () => (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: compact
            ? "repeat(6, minmax(0, 1fr))"
            : "repeat(8, minmax(0, 1fr))",
          gap: compact ? 6 : 7,
        }}
      >
        {LIVING_PALETTE_IDS.map((pid) => {
          const pal = LIVING_PALETTES[pid];
          const active = spec.paletteId === pid;
          return (
            <button
              key={pid}
              type="button"
              title={pal.label}
              aria-label={pal.label}
              onClick={() => onChangeColor(pid)}
              style={{
                position: "relative",
                height: compact ? 34 : 42,
                width: "100%",
                padding: 2,
                borderRadius: 10,
                background: "transparent",
                border: active
                  ? "2px solid var(--ink-primary, #0d0d0d)"
                  : "1px solid var(--edge-hairline, rgba(13,13,13,0.1))",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                transition: "transform 0.12s ease, border-color 0.12s ease",
              }}
            >
              <span
                style={{
                  width: "100%",
                  height: "100%",
                  borderRadius: 7,
                  display: "block",
                  background: `linear-gradient(135deg, ${pal.c1} 0%, ${pal.c1} 44%, ${pal.c2} 44%, ${pal.c2} 74%, ${pal.c3} 74%, ${pal.c3} 100%)`,
                }}
              />
            </button>
          );
        })}
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "2px 2px 0",
          fontSize: 11,
          color: "var(--ink-tertiary, var(--m-ink-3, #6b6b6b))",
        }}
      >
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
            {[spec.palette.c1, spec.palette.c2, spec.palette.c3].map((hex, i) => (
              <span
                key={i}
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: "50%",
                  background: hex,
                  border: "0.5px solid var(--edge-strong, rgba(13,13,13,0.16))",
                }}
              />
            ))}
          </span>
          <span style={{ fontWeight: 550, color: "var(--ink-primary, var(--m-ink-1, #0d0d0d))" }}>
            {spec.palette.label}
          </span>
        </span>
        <span style={{ fontSize: 10.5, color: "var(--ink-muted, var(--m-ink-3, #9a9a9a))" }}>
          {LIVING_PALETTE_IDS.length} 套三色主题
        </span>
      </div>
    </div>
  );

  const renderAccessoryPanel = () => (
    <div style={{ display: "flex", flexDirection: "column", gap: compact ? 8 : 10 }}>
      {/* Multi-select status bar & Clear button */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          padding: "0 2px",
        }}
      >
        <span
          style={{
            fontSize: 10.5,
            color: "var(--ink-muted, var(--m-ink-3, #8a8a8a))",
            lineHeight: 1.2,
          }}
        >
          {spec.accessories.length > 0
            ? `已搭配 ${spec.accessories.length} 件 · 每类单选 · 跨类可叠加`
            : "每类单选 · 跨类可叠加"}
        </span>
        {spec.accessories.length > 0 ? (
          <button
            type="button"
            onClick={handleClearAccessories}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              padding: "2px 7px",
              borderRadius: 6,
              fontSize: 10.5,
              fontWeight: 550,
              cursor: "pointer",
              background: "var(--bg-subtle, var(--m-subtle, #f0f0f0))",
              color: "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
              border: "1px solid var(--edge-hairline, rgba(13,13,13,0.08))",
              flexShrink: 0,
              transition: "all 0.14s ease",
            }}
          >
            <X size={10} />
            <span>清空配饰</span>
          </button>
        ) : null}
      </div>

      {/* 3 Grouped Categories (single-select per category, stackable across categories) */}
      {ACCESSORY_CATEGORIES.map((category) => {
        const selectedInCat = category.items.find((item) => activeAccessorySet.has(item)) ?? null;
        return (
          <div key={category.id} style={{ display: "flex", flexDirection: "column", gap: compact ? 4 : 5 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 5,
                padding: "0 2px",
              }}
            >
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: "var(--ink-secondary, var(--m-ink-2, #4d4d4d))",
                  letterSpacing: "0.01em",
                }}
              >
                {category.label}
              </span>
              {selectedInCat ? (
                <span
                  style={{
                    fontSize: 9.5,
                    fontWeight: 600,
                    padding: "0 5.5px",
                    borderRadius: 999,
                    background: spec.palette.c1,
                    color: "#FFFFFF",
                    lineHeight: 1.5,
                  }}
                >
                  {LIVING_ACCESSORY_LABELS[selectedInCat]}
                </span>
              ) : null}
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: compact
                  ? "repeat(3, minmax(0, 1fr))"
                  : "repeat(4, minmax(0, 1fr))",
                gap: compact ? 5 : 6,
              }}
            >
              {category.items.map((acc) => {
                const active = activeAccessorySet.has(acc);
                const clipId = `ed-acc-${uid}-${acc}`;
                const bodyTf = getBodyTransformForAccessory(acc);
                const bodyOpen = bodyTf ? `<g transform="${bodyTf}">` : `<g>`;
                return (
                  <button
                    key={acc}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleToggleAccessory(acc)}
                    style={{
                      position: "relative",
                      display: "flex",
                      alignItems: "center",
                      gap: compact ? 5 : 7,
                      padding: compact ? "5px 6px" : "6px 8px",
                      borderRadius: 10,
                      background: active
                        ? "var(--bg-raised, var(--m-subtle, #ebebeb))"
                        : "var(--bg-canvas, var(--m-bg, #ffffff))",
                      color: active
                        ? "var(--ink-primary, var(--m-ink-1, #0d0d0d))"
                        : "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
                      border: active
                        ? "1.5px solid var(--ink-primary, #0d0d0d)"
                        : "1px solid var(--edge-hairline, rgba(13,13,13,0.09))",
                      cursor: "pointer",
                      transition: "all 0.14s ease",
                      minWidth: 0,
                      textAlign: "left",
                    }}
                  >
                    <svg
                      viewBox="0 0 100 100"
                      width={accessoryThumbSize}
                      height={accessoryThumbSize}
                      style={{
                        display: "block",
                        width: accessoryThumbSize,
                        height: accessoryThumbSize,
                        flexShrink: 0,
                        overflow: "visible",
                      }}
                      dangerouslySetInnerHTML={{
                        __html:
                          `<defs><clipPath id="${clipId}"><path d="${currentShapePath}"/></clipPath></defs>` +
                          renderLivingAuraSvg(spec.palette, acc) +
                          bodyOpen +
                          `<g clip-path="url(#${clipId})">${renderLivingBgSvg(spec.pattern, spec.palette)}${renderLivingNeckSvg(spec.palette, acc)}${renderLivingFaceSvg(spec.palette, "idle", acc)}</g>` +
                          `</g>` +
                          renderLivingHatSvg(spec.palette, acc),
                      }}
                    />
                    <span
                      style={{
                        fontSize: compact ? 10.5 : 11,
                        fontWeight: active ? 650 : 500,
                        lineHeight: 1.2,
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        flex: 1,
                      }}
                    >
                      {LIVING_ACCESSORY_LABELS[acc]}
                    </span>
                    {active ? (
                      <span
                        style={{
                          width: 14,
                          height: 14,
                          borderRadius: "50%",
                          background: "var(--ink-primary, #0d0d0d)",
                          color: "var(--bg-canvas, #ffffff)",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                        }}
                      >
                        <Check size={9} strokeWidth={3} />
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <div
      className={cn("tp-living-avatar-editor", className)}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: compact ? 10 : 12,
      }}
    >
      {/* Compact Top Preview Stage */}
      <div
        style={{
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          gap: compact ? 12 : 14,
          padding: compact ? "10px 12px" : "12px 14px",
          borderRadius: 16,
          background: "var(--bg-panel, var(--m-surface, #f7f7f7))",
          border: "1px solid var(--edge-hairline, rgba(13,13,13,0.08))",
        }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 3,
            flexShrink: 0,
          }}
        >
          <div
            role="button"
            tabIndex={0}
            aria-label="点一下戳我"
            onClick={triggerPoke}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                triggerPoke();
              }
            }}
            style={{
              width: heroSize + 8,
              height: heroSize + 8,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              userSelect: "none",
            }}
            title="点一下戳我"
          >
            <BotAvatar
              bot={heroBot}
              size={heroSize}
              state={previewState}
              motion={pokeMotion}
              motionKey={pokeKey}
              followPointer
              title={null}
            />
          </div>
          <span
            style={{
              fontSize: 10,
              color: "var(--ink-muted, var(--m-ink-3, #9a9a9a))",
              userSelect: "none",
              lineHeight: 1.1,
            }}
          >
            点一下戳我
          </span>
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-start",
            justifyContent: "center",
            gap: compact ? 7 : 9,
            minWidth: 0,
            flex: 1,
          }}
        >
          {/* Current Look Summary + Randomize */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              width: "100%",
              flexWrap: "wrap",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 5,
                flexWrap: "wrap",
                minWidth: 0,
              }}
            >
              <span
                style={{
                  fontSize: compact ? 11.5 : 12.5,
                  fontWeight: 600,
                  color: "var(--ink-primary, var(--m-ink-1, #0d0d0d))",
                  lineHeight: 1.25,
                }}
              >
                {THREE_PACE_SHAPE_LABELS[spec.shape]} · {LIVING_PATTERN_LABELS[spec.pattern]} ·{" "}
                {spec.palette.label}
              </span>
              {spec.accessories.map((acc) => (
                <button
                  key={acc}
                  type="button"
                  onClick={() => handleToggleAccessory(acc as WearableLivingAccessory)}
                  title={`移除 ${LIVING_ACCESSORY_LABELS[acc]}`}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 3,
                    fontSize: 10,
                    fontWeight: 550,
                    padding: "1px 6px",
                    borderRadius: 999,
                    background: "var(--bg-subtle, var(--m-subtle, #f0f0f0))",
                    color: "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
                    border: "1px solid var(--edge-hairline, rgba(13,13,13,0.06))",
                    lineHeight: 1.4,
                    cursor: "pointer",
                  }}
                >
                  <span>{LIVING_ACCESSORY_LABELS[acc]}</span>
                  <X size={9} style={{ opacity: 0.65 }} />
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleRandomize}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: compact ? "3px 8px" : "4px 9px",
                borderRadius: 8,
                fontSize: 11,
                fontWeight: 550,
                cursor: "pointer",
                flexShrink: 0,
                background: "var(--bg-elevated, var(--m-bg, #ffffff))",
                color: "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
                border: "1px solid var(--edge-hairline, rgba(13,13,13,0.1))",
                boxShadow: "var(--shadow-xs, 0 1px 2px rgba(13,13,13,0.04))",
                transition: "all 0.14s ease",
              }}
            >
              <Shuffle size={11.5} />
              <span>随机灵感</span>
            </button>
          </div>

          {/* 5 Compact Live State Preview Pills */}
          <div
            style={{
              display: "inline-flex",
              flexWrap: "wrap",
              gap: 2,
              padding: 3,
              borderRadius: 10,
              background: "var(--bg-subtle, var(--m-subtle, #f0f0f0))",
            }}
          >
            {PREVIEW_STATE_PILLS.map((pill) => {
              const active = pill.key !== "poke" && previewState === pill.state;
              return (
                <button
                  key={pill.key}
                  type="button"
                  onClick={() => handleStatePill(pill)}
                  style={{
                    border: 0,
                    background: active ? "var(--ink-primary, #0d0d0d)" : "transparent",
                    color: active
                      ? "var(--bg-canvas, #ffffff)"
                      : "var(--ink-tertiary, var(--m-ink-3, #6b6b6b))",
                    fontSize: compact ? 10.5 : 11,
                    fontWeight: active ? 600 : 500,
                    padding: compact ? "3.5px 7px" : "4px 9px",
                    borderRadius: 7,
                    cursor: "pointer",
                    transition: "all 0.14s ease",
                    lineHeight: 1.2,
                  }}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {tabbed ? (
        <div style={{ display: "flex", flexDirection: "column", gap: compact ? 8 : 10 }}>
          {/* Crisp 4-Tab Segmented Bar */}
          <div
            role="tablist"
            aria-label="头像外观选项"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
              gap: 3,
              padding: 3,
              borderRadius: 11,
              background: "var(--bg-subtle, var(--m-subtle, #f0f0f0))",
              border: "1px solid var(--edge-hairline, rgba(13,13,13,0.06))",
            }}
          >
            {EDITOR_TABS.map((tab) => {
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.key)}
                  style={{
                    height: compact ? 28 : 30,
                    border: 0,
                    borderRadius: 8,
                    cursor: "pointer",
                    fontSize: compact ? 11.5 : 12,
                    fontWeight: active ? 600 : 500,
                    background: active
                      ? "var(--bg-elevated, var(--m-bg, #ffffff))"
                      : "transparent",
                    color: active
                      ? "var(--ink-primary, var(--m-ink-1, #0d0d0d))"
                      : "var(--ink-tertiary, var(--m-ink-3, #6b6b6b))",
                    boxShadow: active
                      ? "var(--shadow-xs, 0 1px 2px rgba(13,13,13,0.06))"
                      : "none",
                    transition: "all 0.15s ease",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 4,
                  }}
                >
                  <span>{tab.label}</span>
                  {tab.key === "accessory" && spec.accessories.length > 0 ? (
                    <span
                      style={{
                        minWidth: 15,
                        height: 15,
                        padding: "0 4px",
                        borderRadius: 999,
                        background: spec.palette.c1,
                        color: "#FFFFFF",
                        fontSize: 9.5,
                        fontWeight: 650,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        lineHeight: 1,
                        flexShrink: 0,
                      }}
                    >
                      {spec.accessories.length}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {/* Fixed-comfort height active tab panel (~180–210px) */}
          <div
            role="tabpanel"
            style={{
              height: compact ? 196 : 204,
              overflowY: "auto",
              overflowX: "hidden",
              padding: "2px 1px",
            }}
          >
            {activeTab === "shape" ? renderShapePanel() : null}
            {activeTab === "pattern" ? renderPatternPanel() : null}
            {activeTab === "color" ? renderColorPanel() : null}
            {activeTab === "accessory" ? renderAccessoryPanel() : null}
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: compact ? 12 : 16 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
                }}
              >
                形状（{THREE_PACE_SHAPES.length} 种）
              </span>
              <span style={{ fontSize: 10.5, color: "var(--ink-muted, var(--m-ink-3, #9a9a9a))" }}>
                {THREE_PACE_SHAPE_VIBES[spec.shape]}
              </span>
            </div>
            {renderShapePanel()}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span
              style={{
                fontSize: 11.5,
                fontWeight: 600,
                color: "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
              }}
            >
              纹路（{LIVING_PATTERNS.length} 种）
            </span>
            {renderPatternPanel()}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span
              style={{
                fontSize: 11.5,
                fontWeight: 600,
                color: "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
              }}
            >
              颜色（{LIVING_PALETTE_IDS.length} 套）
            </span>
            {renderColorPanel()}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
                }}
              >
                配饰（{ACCESSORY_CATEGORIES.reduce((sum, c) => sum + c.items.length, 0)} 项 · 每类单选 · 跨类可叠加）
              </span>
              <span style={{ fontSize: 10.5, color: "var(--ink-muted, var(--m-ink-3, #9a9a9a))" }}>
                {spec.accessories.length > 0
                  ? `已选 ${spec.accessories.length} 项`
                  : "无"}
              </span>
            </div>
            {renderAccessoryPanel()}
          </div>
        </div>
      )}
    </div>
  );
}
