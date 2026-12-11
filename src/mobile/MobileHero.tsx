import { useMemo, useState } from "react";
import { ArrowUpRight, Layers, Shuffle, Smartphone, Star } from "lucide-react";
import {
  AppleLogo,
  ClaudeLogo,
  GeminiLogo,
  GitHubLogo,
  OpenAiLogo,
} from "../components/BrandIcons.tsx";
import {
  LIVING_CAST,
  RealBotAvatar,
  type LivingCastKey,
} from "../components/RealAvatars.tsx";
import { useFlagshipModels } from "../config/models.ts";
import { SITE_CONFIG, type LiveSiteData } from "../config/site.ts";
import type { Lang } from "../i18n/useLang.ts";
import {
  ACCESSORY_CATEGORIES,
  encodeLivingAvatarSpec,
  LIVING_PALETTE_IDS,
  LIVING_PATTERNS,
  THREE_PACE_SHAPES,
  type LivingAccessory,
  type LivingPaletteId,
} from "../lib/avatarTokens.ts";

interface MobileHeroProps {
  lang: Lang;
  siteData: LiveSiteData;
  onDownloadMac: (arch?: "arm64" | "x64") => void;
  onOpenTestFlight: () => void;
}

interface CastSlot {
  key: LivingCastKey;
  x: string;
  y: string;
  size: number;
  tilt: string;
}

const HERO_SLOTS: readonly CastSlot[] = [
  { key: "architect", x: "50%", y: "43%", size: 82, tilt: "-2deg" },
  { key: "docs", x: "20%", y: "25%", size: 56, tilt: "-6deg" },
  { key: "reviewer", x: "80%", y: "23%", size: 60, tilt: "5deg" },
  { key: "sentinel", x: "17%", y: "66%", size: 62, tilt: "4deg" },
  { key: "router", x: "82%", y: "64%", size: 54, tilt: "-5deg" },
  { key: "miniapp", x: "34%", y: "80%", size: 50, tilt: "6deg" },
  { key: "remote", x: "67%", y: "81%", size: 52, tilt: "-4deg" },
];

const VIBRANT_PALETTES = LIVING_PALETTE_IDS.filter((id) => id !== "gray");

function pickNext<T>(list: readonly T[], seed: number): T {
  return list[Math.abs(seed) % list.length]!;
}

export function MobileHero({
  lang,
  siteData,
  onDownloadMac,
  onOpenTestFlight,
}: MobileHeroProps) {
  const zh = lang === "zh";
  const flagships = useFlagshipModels();

  const [activeKey, setActiveKey] = useState<LivingCastKey>("architect");
  const [pokeMap, setPokeMap] = useState<Partial<Record<LivingCastKey, number>>>({});
  const [morphStep, setMorphStep] = useState(0);
  const [customSpecs, setCustomSpecs] = useState<
    Partial<Record<LivingCastKey, { avatarShape: string; avatarColor: LivingPaletteId }>>
  >({});

  // Performance guardrail: strictly <= 3 live animated avatars in Hero at once
  const playingSet = useMemo(() => {
    const set = new Set<LivingCastKey>([activeKey]);
    for (const fallback of ["architect", "reviewer", "docs"] as const) {
      if (set.size < 3) set.add(fallback);
    }
    return set;
  }, [activeKey]);

  const activeMember = LIVING_CAST[activeKey];

  const activeModelName = useMemo(() => {
    switch (activeMember.brand) {
      case "claude":
        return flagships.claude;
      case "openai":
        return flagships.openai;
      case "gemini":
        return flagships.gemini;
      case "grok":
        return flagships.grok;
    }
  }, [activeMember.brand, flagships]);

  const handleTapCast = (key: LivingCastKey) => {
    setActiveKey(key);
    setPokeMap((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }));
  };

  const handleMorphActive = () => {
    const nextStep = morphStep + 1;
    setMorphStep(nextStep);

    const shape = pickNext(THREE_PACE_SHAPES, nextStep * 3 + activeKey.length);
    const pattern = pickNext(LIVING_PATTERNS, nextStep * 5 + activeKey.charCodeAt(0));
    const head = pickNext(ACCESSORY_CATEGORIES[0]!.items, nextStep * 2 + 1);
    const face = pickNext(ACCESSORY_CATEGORIES[1]!.items, nextStep * 3 + 2);
    const aura = pickNext(ACCESSORY_CATEGORIES[3]!.items, nextStep);
    const accessories: LivingAccessory[] =
      nextStep % 3 === 0 ? [head, face] : nextStep % 3 === 1 ? [face, aura] : [head, aura];

    const encodedShape = encodeLivingAvatarSpec({ shape, pattern, accessories });
    const nextColor = pickNext(VIBRANT_PALETTES, nextStep * 7 + activeKey.length);

    setCustomSpecs((prev) => ({
      ...prev,
      [activeKey]: { avatarShape: encodedShape, avatarColor: nextColor },
    }));
    setPokeMap((prev) => ({ ...prev, [activeKey]: (prev[activeKey] ?? 0) + 1 }));
  };

  const renderBrandIcon = (brand: "claude" | "openai" | "gemini" | "grok") => {
    if (brand === "claude") return <ClaudeLogo size={13} />;
    if (brand === "openai") return <OpenAiLogo size={13} />;
    return <GeminiLogo size={13} />;
  };

  return (
    <section className="mb-hero">
      <div className="mb-pad">
        <div className="mb-hero-ver mb-tabular">
          <span className="mb-hero-ver-dot" aria-hidden="true" />
          <span>
            {siteData.release.version} · {zh ? "本地优先 · MIT 开源" : "Local-First · MIT"}
          </span>
        </div>

        <h1 className="mb-hero-title">
          {zh ? "人类与 AI 团队，" : "Humans & AI,"}
          <span className="mb-hero-title-muted">
            {zh ? "同坐一张本地桌面。" : "one local workspace."}
          </span>
        </h1>

        <p className="mb-hero-sub">
          {zh
            ? "Mac 承载 9 大编辑器与多模型算力，iPhone 经 Iroh E2EE 随时审 Diff、秒批与触控接管。"
            : "Mac runs 9 native editors and multi-model agents; iPhone reviews diffs, approves, and steers over E2EE P2P."}
        </p>
      </div>

      {/* Frameless Floating Fingertip Living Shapes Playground */}
      <div
        className="mb-cast-stage"
        role="group"
        aria-label={zh ? "Living Shapes 活体角色游乐场" : "Living Shapes interactive cast"}
      >
        <div className="mb-cast-aura" aria-hidden="true" />

        {HERO_SLOTS.map((slot) => {
          const base = LIVING_CAST[slot.key];
          const override = customSpecs[slot.key];
          const isActive = activeKey === slot.key;
          const isPlaying = playingSet.has(slot.key);

          return (
            <button
              key={slot.key}
              type="button"
              onClick={() => handleTapCast(slot.key)}
              aria-pressed={isActive}
              aria-label={zh ? `激活 ${base.name}（${base.labelZh}）` : `Activate ${base.name}`}
              className={`mb-cast-node ${isActive ? "is-active" : ""}`}
              style={{
                left: slot.x,
                top: slot.y,
                ["--mb-tilt" as string]: slot.tilt,
              }}
            >
              <span className="mb-cast-ring" aria-hidden="true" />
              <RealBotAvatar
                bot={{
                  id: base.id,
                  avatarShape: override?.avatarShape ?? base.avatarShape,
                  avatarColor: override?.avatarColor ?? base.avatarColor,
                }}
                size={slot.size}
                state={isActive ? "excited" : "idle"}
                busy={isActive}
                playing={isPlaying}
                followPointer={false}
                interactive={false}
                pokeKey={pokeMap[slot.key]}
                pokeKind="bounce"
              />
            </button>
          );
        })}

        <span className="mb-cast-hint">
          {zh ? "轻点任意角色互动 · 实时液态变形" : "Tap any character · live liquid morph"}
        </span>
      </div>

      <div className="mb-pad">
        {/* Featherlight Live Dialogue Bubble + 44px Morph Capsule */}
        <div className="mb-live-dock">
          <div className="mb-live-copy">
            <div className="mb-live-top">
              <span className="mb-live-name">
                {activeMember.name} · {zh ? activeMember.labelZh : activeMember.labelEn}
              </span>
              <span className="mb-live-model">
                {renderBrandIcon(activeMember.brand)}
                <span>{activeModelName}</span>
              </span>
            </div>
            <p className="mb-live-line">
              {zh ? activeMember.lineZh : activeMember.lineEn}
            </p>
          </div>

          <button
            type="button"
            onClick={handleMorphActive}
            className="mb-morph-btn mb-tap"
            aria-label={zh ? "为当前角色液态换装" : "Morph active character"}
          >
            <Shuffle size={14} />
            <span>{zh ? "换装" : "Morph"}</span>
          </button>
        </div>

        {/* iOS-First Action Zone */}
        <button
          type="button"
          onClick={onOpenTestFlight}
          className="mb-cta-primary mb-tap"
        >
          <Smartphone size={18} />
          <span>{zh ? "加入 iOS TestFlight" : "Join iOS TestFlight"}</span>
          <ArrowUpRight size={17} />
        </button>

        <div className="mb-cta-row">
          <button
            type="button"
            onClick={() => onDownloadMac("arm64")}
            className="mb-cta-sub mb-tap"
          >
            <AppleLogo size={14} />
            <span>macOS (.dmg)</span>
          </button>

          <a href="./editors.html" className="mb-cta-sub mb-tap">
            <Layers size={14} />
            <span>{zh ? "9 大编辑器" : "9 Editors"}</span>
          </a>

          <a
            href={SITE_CONFIG.githubUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mb-cta-sub mb-tap mb-tabular"
          >
            <GitHubLogo size={14} />
            <Star size={12.5} fill="currentColor" style={{ color: "#EAB308" }} />
            <span>{siteData.stars > 0 ? siteData.stars.toLocaleString() : "GitHub"}</span>
          </a>
        </div>
      </div>

      {/* High-Contrast Breathing Manifesto Break */}
      <div className="mb-manifesto">
        <p className="mb-manifesto-text">
          {zh ? (
            <>
              不上传云端，不锁死格式。
              <span>把人类直觉与 AI 算力，折叠进同一双手的节奏里。</span>
            </>
          ) : (
            <>
              Zero cloud lock-in. Zero rigid formats.
              <span> Human taste and AI velocity in one native rhythm.</span>
            </>
          )}
        </p>
      </div>
    </section>
  );
}
