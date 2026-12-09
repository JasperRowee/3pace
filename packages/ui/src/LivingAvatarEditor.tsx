import { useId, useMemo, useState } from "react";
import { Shuffle } from "lucide-react";
import {
  LIVING_ACCESSORIES,
  LIVING_ACCESSORY_LABELS,
  LIVING_PALETTES,
  LIVING_PALETTE_IDS,
  LIVING_PATTERNS,
  LIVING_PATTERN_LABELS,
  THREE_PACE_SHAPES,
  THREE_PACE_SHAPE_LABELS,
  THREE_PACE_SHAPE_VIBES,
  encodeLivingAvatarSpec,
  parseLivingAvatarSpec,
  type LivingAccessory,
  type LivingPaletteId,
  type LivingPattern,
  type MausMotion,
  type MausState,
  type ThreePaceShape,
} from "@3pace/shared";
import { BotAvatar } from "./avatar";
import { cn } from "./cn";
import {
  getBodyTransformForAccessory,
  getShapeRadii,
  radiiToPath,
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
  className?: string;
}

type PreviewStateKey = "idle" | "thinking" | "working" | "celebrate" | "poke";

const PREVIEW_STATE_PILLS: readonly { key: PreviewStateKey; label: string; state?: MausState }[] = [
  { key: "idle", label: "待机", state: "idle" },
  { key: "thinking", label: "思考", state: "thinking" },
  { key: "working", label: "执行", state: "working" },
  { key: "celebrate", label: "庆祝", state: "celebrate" },
  { key: "poke", label: "戳一下" },
];

export function LivingAvatarEditor({
  seed = "bot-editor",
  name,
  shape,
  color,
  onChangeShape,
  onChangeColor,
  compact = false,
  className,
}: LivingAvatarEditorProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [previewState, setPreviewState] = useState<MausState>("idle");
  const [pokeMotion, setPokeMotion] = useState<MausMotion>("none");
  const [pokeKey, setPokeKey] = useState(0);

  const spec = useMemo(
    () => parseLivingAvatarSpec(shape, color, seed),
    [shape, color, seed],
  );

  const encodedCurrent = useMemo(
    () =>
      encodeLivingAvatarSpec({
        shape: spec.shape,
        pattern: spec.pattern,
        accessory: spec.accessory,
      }),
    [spec.shape, spec.pattern, spec.accessory],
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
        accessory: spec.accessory,
      }),
    );
  };

  const handleSelectPattern = (nextPattern: LivingPattern) => {
    onChangeShape(
      encodeLivingAvatarSpec({
        shape: spec.shape,
        pattern: nextPattern,
        accessory: spec.accessory,
      }),
    );
  };

  const handleSelectAccessory = (nextAccessory: LivingAccessory) => {
    onChangeShape(
      encodeLivingAvatarSpec({
        shape: spec.shape,
        pattern: spec.pattern,
        accessory: nextAccessory,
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
    const wearableAccessories = LIVING_ACCESSORIES.filter((a) => a !== "none");
    const nextAccessory: LivingAccessory =
      Math.random() < 0.55 ? pick(wearableAccessories, spec.accessory) : "none";
    onChangeShape(
      encodeLivingAvatarSpec({
        shape: nextShape,
        pattern: nextPattern,
        accessory: nextAccessory,
      }),
    );
    onChangeColor(nextColor);
  };

  const handleStatePill = (pill: (typeof PREVIEW_STATE_PILLS)[number]) => {
    if (pill.key === "poke") {
      setPokeMotion("surprise");
      setPokeKey((k) => k + 1);
      return;
    }
    setPokeMotion("none");
    if (pill.state) setPreviewState(pill.state);
  };

  const heroSize = compact ? 96 : 120;
  const shapeThumbSize = compact ? 38 : 48;
  const patternThumbSize = compact ? 34 : 40;

  return (
    <div
      className={cn("tp-living-avatar-editor", className)}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: compact ? 12 : 16,
      }}
    >
      {/* Hero Live Morph Preview + State Pills */}
      <div
        style={{
          display: "flex",
          flexDirection: compact ? "row" : "column",
          alignItems: "center",
          justifyContent: compact ? "flex-start" : "center",
          gap: compact ? 14 : 10,
          padding: compact ? "10px 12px" : "16px 14px 14px",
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
            gap: 4,
            flexShrink: 0,
          }}
        >
          <div
            style={{
              width: heroSize + 12,
              height: heroSize + 12,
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
              fontSize: 10.5,
              color: "var(--ink-muted, var(--m-ink-3, #9a9a9a))",
              userSelect: "none",
            }}
          >
            点一下戳我
          </span>
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: compact ? "flex-start" : "center",
            gap: 8,
            minWidth: 0,
            flex: compact ? 1 : undefined,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              flexWrap: "wrap",
              justifyContent: compact ? "flex-start" : "center",
            }}
          >
            <span
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: "var(--ink-primary, var(--m-ink-1, #0d0d0d))",
              }}
            >
              {THREE_PACE_SHAPE_LABELS[spec.shape]} · {LIVING_PATTERN_LABELS[spec.pattern]}
            </span>
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 500,
                padding: "1px 7px",
                borderRadius: 999,
                background: "var(--bg-subtle, var(--m-subtle, #f0f0f0))",
                color: "var(--ink-tertiary, var(--m-ink-3, #6b6b6b))",
              }}
            >
              {spec.palette.label}
            </span>
            {spec.accessory !== "none" ? (
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 500,
                  padding: "1px 7px",
                  borderRadius: 999,
                  background: "var(--bg-subtle, var(--m-subtle, #f0f0f0))",
                  color: "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
                }}
              >
                {LIVING_ACCESSORY_LABELS[spec.accessory]}
              </span>
            ) : null}
          </div>

          <div
            style={{
              display: "inline-flex",
              flexWrap: "wrap",
              gap: 3,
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
                    fontSize: 11,
                    fontWeight: 550,
                    padding: compact ? "4px 8px" : "4px 10px",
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

      {/* 1. 外轮廓 (8 种) */}
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <span
            style={{
              fontSize: 11.5,
              fontWeight: 600,
              color: "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
            }}
          >
            外轮廓（{THREE_PACE_SHAPES.length} 种）
          </span>
          <span
            style={{
              fontSize: 10.5,
              color: "var(--ink-muted, var(--m-ink-3, #9a9a9a))",
            }}
          >
            {THREE_PACE_SHAPE_VIBES[spec.shape]}
          </span>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
            gap: compact ? 6 : 8,
          }}
        >
          {THREE_PACE_SHAPES.map((sId) => {
            const active = spec.shape === sId;
            const clipId = `ed-sh-${uid}-${sId}`;
            const d = radiiToPath(getShapeRadii(sId));
            const bodyTf = getBodyTransformForAccessory(spec.accessory);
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
                  gap: compact ? 4 : 5,
                  padding: compact ? "7px 4px 6px" : "9px 4px 8px",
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
                  style={{ display: "block", width: shapeThumbSize, height: shapeThumbSize, overflow: "visible" }}
                  dangerouslySetInnerHTML={{
                    __html:
                      `<defs><clipPath id="${clipId}"><path d="${d}"/></clipPath></defs>` +
                      bodyOpen +
                      `<g clip-path="url(#${clipId})">${renderLivingBgSvg(spec.pattern, spec.palette)}${renderLivingNeckSvg(spec.palette, spec.accessory)}${renderLivingFaceSvg(spec.palette, "idle", spec.accessory)}</g>` +
                      `</g>` +
                      renderLivingHatSvg(spec.palette, spec.accessory),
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
      </div>

      {/* 2. 几何花纹 (14 种) */}
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <span
          style={{
            fontSize: 11.5,
            fontWeight: 600,
            color: "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
          }}
        >
          几何花纹（{LIVING_PATTERNS.length} 种）
        </span>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: compact ? "repeat(5, minmax(0, 1fr))" : "repeat(7, minmax(0, 1fr))",
            gap: compact ? 5 : 7,
          }}
        >
          {LIVING_PATTERNS.map((pat) => {
            const active = spec.pattern === pat;
            const clipId = `ed-pat-${uid}-${pat}`;
            const d = radiiToPath(getShapeRadii("squircle"));
            const thumb = compact ? 30 : patternThumbSize;
            return (
              <button
                key={pat}
                type="button"
                onClick={() => handleSelectPattern(pat)}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 3,
                  padding: compact ? "5px 3px" : "6px 4px",
                  borderRadius: 11,
                  background: "var(--bg-canvas, var(--m-bg, #ffffff))",
                  border: active
                    ? "1.5px solid var(--ink-primary, #0d0d0d)"
                    : "1px solid var(--edge-hairline, rgba(13,13,13,0.08))",
                  cursor: "pointer",
                  color: active
                    ? "var(--ink-primary, #0d0d0d)"
                    : "var(--ink-secondary, #3d3d3d)",
                }}
              >
                <svg
                  viewBox="0 0 100 100"
                  width={thumb}
                  height={thumb}
                  style={{ display: "block", width: thumb, height: thumb }}
                  dangerouslySetInnerHTML={{
                    __html:
                      `<defs><clipPath id="${clipId}"><path d="${d}"/></clipPath></defs>` +
                      `<g clip-path="url(#${clipId})">${renderLivingBgSvg(pat, spec.palette)}</g>`,
                  }}
                />
                <span style={{ fontSize: 10, fontWeight: active ? 650 : 500, lineHeight: 1.15 }}>
                  {LIVING_PATTERN_LABELS[pat]}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. 三色主题 (24 套) + 随机灵感 */}
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <span
            style={{
              fontSize: 11.5,
              fontWeight: 600,
              color: "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
            }}
          >
            三色主题（{LIVING_PALETTE_IDS.length} 套）
          </span>
          <button
            type="button"
            onClick={handleRandomize}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: "4px 9px",
              borderRadius: 8,
              fontSize: 11,
              fontWeight: 550,
              cursor: "pointer",
              background: "var(--bg-subtle, var(--m-subtle, #f0f0f0))",
              color: "var(--ink-secondary, #3d3d3d)",
              border: "1px solid var(--edge-hairline, rgba(13,13,13,0.08))",
              transition: "all 0.14s ease",
            }}
          >
            <Shuffle size={12} />
            <span>随机灵感</span>
          </button>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: compact ? "repeat(6, minmax(0, 1fr))" : "repeat(12, minmax(0, 1fr))",
            gap: 6,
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
                  aspectRatio: "1 / 1",
                  width: "100%",
                  minHeight: 26,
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
      </div>

      {/* 4. 配饰 (13 项：无 + 领带/领结/围巾 + 5 款帽子 + 眼镜/墨镜/耳机/腮红) */}
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <span
            style={{
              fontSize: 11.5,
              fontWeight: 600,
              color: "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
            }}
          >
            配饰（{LIVING_ACCESSORIES.length} 项）
          </span>
          <span
            style={{
              fontSize: 10.5,
              color: "var(--ink-muted, var(--m-ink-3, #9a9a9a))",
            }}
          >
            {LIVING_ACCESSORY_LABELS[spec.accessory]}
          </span>
        </div>

        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: compact ? 5 : 6,
          }}
        >
          {LIVING_ACCESSORIES.map((acc) => {
            const active = spec.accessory === acc;
            return (
              <button
                key={acc}
                type="button"
                onClick={() => handleSelectAccessory(acc)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  padding: compact ? "4px 9px" : "5px 11px",
                  borderRadius: 9,
                  fontSize: 11,
                  fontWeight: active ? 600 : 500,
                  cursor: "pointer",
                  background: active
                    ? "var(--ink-primary, #0d0d0d)"
                    : "var(--bg-canvas, var(--m-bg, #ffffff))",
                  color: active
                    ? "var(--bg-canvas, #ffffff)"
                    : "var(--ink-secondary, #3d3d3d)",
                  border: active
                    ? "1px solid var(--ink-primary, #0d0d0d)"
                    : "1px solid var(--edge-hairline, rgba(13,13,13,0.1))",
                  transition: "all 0.14s ease",
                  lineHeight: 1.2,
                }}
              >
                {LIVING_ACCESSORY_LABELS[acc]}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
