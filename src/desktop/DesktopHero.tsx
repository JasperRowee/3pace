import { useMemo, useState } from "react";
import { ArrowUpRight, Download, Shuffle, Smartphone, Sparkles, Star } from "lucide-react";
import { AppleLogo, ClaudeLogo, GeminiLogo, GitHubLogo, OpenAiLogo } from "../components/BrandIcons.tsx";
import { LIVING_CAST, RealBotAvatar, type LivingCastKey } from "../components/RealAvatars.tsx";
import { useFlagshipModels } from "../config/models.ts";
import { SITE_CONFIG, type LiveSiteData } from "../config/site.ts";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";
import {
  encodeLivingAvatarSpec,
  LIVING_ACCESSORIES,
  LIVING_PALETTE_IDS,
  LIVING_PATTERNS,
  THREE_PACE_SHAPES,
  type LivingAccessory,
  type LivingPaletteId,
} from "../lib/avatarTokens.ts";

interface DesktopHeroProps {
  lang: Lang;
  siteData: LiveSiteData;
  onDownloadMac: () => void;
  onOpenTestFlight: () => void;
}

interface ConstellationNode {
  key: LivingCastKey;
  x: number; // percentage inside constellation field
  y: number;
  size: number;
  floatDelay: string;
  floatDur: string;
  depth: number;
}

const CONSTELLATION: readonly ConstellationNode[] = [
  { key: "architect", x: 38, y: 34, size: 112, floatDelay: "0s", floatDur: "6.4s", depth: 3 },
  { key: "reviewer", x: 68, y: 20, size: 88, floatDelay: "-1.2s", floatDur: "7.1s", depth: 2 },
  { key: "docs", x: 16, y: 24, size: 78, floatDelay: "-2.5s", floatDur: "6.8s", depth: 2 },
  { key: "sentinel", x: 59, y: 54, size: 96, floatDelay: "-0.7s", floatDur: "7.5s", depth: 3 },
  { key: "router", x: 86, y: 38, size: 72, floatDelay: "-3.1s", floatDur: "6.2s", depth: 1 },
  { key: "miniapp", x: 24, y: 63, size: 82, floatDelay: "-1.9s", floatDur: "6.9s", depth: 2 },
  { key: "designer", x: 46, y: 12, size: 62, floatDelay: "-4.0s", floatDur: "7.8s", depth: 1 },
  { key: "vault", x: 82, y: 68, size: 68, floatDelay: "-2.2s", floatDur: "6.5s", depth: 2 },
  { key: "remote", x: 10, y: 47, size: 56, floatDelay: "-3.6s", floatDur: "7.3s", depth: 1 },
  { key: "sheet", x: 42, y: 76, size: 60, floatDelay: "-0.4s", floatDur: "6.7s", depth: 1 },
  { key: "media", x: 92, y: 16, size: 52, floatDelay: "-2.9s", floatDur: "7.6s", depth: 1 },
  { key: "inbox", x: 67, y: 80, size: 48, floatDelay: "-1.5s", floatDur: "6.1s", depth: 1 },
];

const WEARABLE_ACCESSORIES = LIVING_ACCESSORIES.filter((a) => a !== "none");

function pickRandom<T>(arr: readonly T[], exclude?: T): T {
  const pool = exclude !== undefined && arr.length > 1 ? arr.filter((x) => x !== exclude) : arr;
  return pool[Math.floor(Math.random() * pool.length)]!;
}

export function DesktopHero({ lang, siteData, onDownloadMac, onOpenTestFlight }: DesktopHeroProps) {
  const zh = lang === "zh";
  const flagships = useFlagshipModels();
  const manifestoReveal = useReveal(0.18);

  const [activeKey, setActiveKey] = useState<LivingCastKey>("architect");
  const [pokeMap, setPokeMap] = useState<Partial<Record<LivingCastKey, number>>>({});
  const [morphMap, setMorphMap] = useState<
    Partial<Record<LivingCastKey, { avatarShape: string; avatarColor: LivingPaletteId }>>
  >({});

  const activeMember = LIVING_CAST[activeKey];
  const activeOverride = morphMap[activeKey];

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

  const handleSelectMember = (key: LivingCastKey) => {
    setActiveKey(key);
    setPokeMap((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }));
  };

  const handleLiquidMorph = () => {
    const nextShape = pickRandom(THREE_PACE_SHAPES);
    const nextPattern = pickRandom(LIVING_PATTERNS);
    const acc1 = pickRandom(WEARABLE_ACCESSORIES) as LivingAccessory;
    const acc2 = Math.random() > 0.45 ? (pickRandom(WEARABLE_ACCESSORIES, acc1) as LivingAccessory) : null;
    const nextColor = pickRandom(LIVING_PALETTE_IDS, activeOverride?.avatarColor ?? activeMember.avatarColor);

    const encoded = encodeLivingAvatarSpec({
      shape: nextShape,
      pattern: nextPattern,
      accessories: acc2 ? [acc1, acc2] : [acc1],
    });

    setMorphMap((prev) => ({
      ...prev,
      [activeKey]: { avatarShape: encoded, avatarColor: nextColor },
    }));
    setPokeMap((prev) => ({ ...prev, [activeKey]: (prev[activeKey] ?? 0) + 1 }));
  };

  const renderBrandIcon = (brand: LivingCastKey | "claude" | "openai" | "gemini" | "grok") => {
    if (brand === "claude") return <ClaudeLogo size={14} />;
    if (brand === "openai") return <OpenAiLogo size={14} />;
    if (brand === "gemini") return <GeminiLogo size={14} />;
    return <Sparkles size={13.5} />;
  };

  return (
    <section className="dk-hero">
      <div className="dk-hero-stage">
        {/* Left: Sculptural Asymmetric Editorial Copy */}
        <div className="dk-hero-copy">
          <div className="dk-hero-status tabular">
            <span className="dk-live-dot" aria-hidden="true" />
            <span>{siteData.release.version}</span>
            <span className="dk-dot-sep" aria-hidden="true" />
            <span>{zh ? "本地优先 · macOS & iOS" : "Local-First · macOS & iOS"}</span>
          </div>

          <h1 className="dk-hero-title">
            <span className="dk-hero-title-line">
              {zh ? "人类团队与 AI，" : "Human teams & AI,"}
            </span>
            <span className="dk-hero-title-line dk-hero-title-offset">
              {zh ? "同坐一张本地桌面。" : "around one local desk."}
            </span>
          </h1>

          <p className="dk-hero-sub">
            {zh
              ? "把多 Agent 团队协作、9 大原位 Diff 编辑器与 Iroh 端到端加密，收进安静锋利的原生桌面工作台。"
              : "Multi-agent team rooms, 9 inline-diff editors, and Iroh E2EE sync—distilled into one quiet, razor-sharp native workspace."}
          </p>

          <div className="dk-hero-actions">
            <button type="button" onClick={onDownloadMac} className="dk-btn-solid">
              <AppleLogo size={15} />
              <span>{zh ? "下载 macOS (.dmg)" : "Download macOS (.dmg)"}</span>
              <Download size={14} className="dk-btn-trail" />
            </button>

            <button type="button" onClick={onOpenTestFlight} className="dk-btn-line">
              <Smartphone size={14} />
              <span>iOS TestFlight</span>
            </button>
          </div>

          <div className="dk-hero-links tabular">
            <a href="./editors.html" className="dk-text-link">
              <span>{zh ? "探索 9 大编辑器" : "Explore 9 Editors"}</span>
              <ArrowUpRight size={14} />
            </a>
            <span className="dk-link-slash" aria-hidden="true">/</span>
            <a
              href={SITE_CONFIG.githubUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="dk-text-link"
            >
              <GitHubLogo size={14} />
              <Star size={12.5} fill="currentColor" style={{ color: "#EAB308" }} />
              <span>{siteData.stars.toLocaleString()}</span>
            </a>
            <span className="dk-link-slash" aria-hidden="true">/</span>
            <span className="dk-meta-quiet">
              {zh ? "MIT 开源 · 0B 云端明文" : "MIT Open Source · 0B Cloud Plaintext"}
            </span>
          </div>
        </div>

        {/* Right: Frameless Bleeding Living Shapes Constellation */}
        <div className="dk-hero-constellation-wrap">
          <div
            className="dk-constellation"
            role="group"
            aria-label={zh ? "3pace Living Shapes 活体团队群像" : "3pace Living Shapes Cast"}
          >
            {CONSTELLATION.map((node) => {
              const base = LIVING_CAST[node.key];
              const override = morphMap[node.key];
              const isActive = activeKey === node.key;
              const botSpec = {
                id: base.id,
                avatarShape: override?.avatarShape ?? base.avatarShape,
                avatarColor: override?.avatarColor ?? base.avatarColor,
              };

              return (
                <button
                  key={node.key}
                  type="button"
                  onMouseEnter={() => setActiveKey(node.key)}
                  onClick={() => handleSelectMember(node.key)}
                  className={`dk-cast-node ${isActive ? "is-active" : ""}`}
                  style={{
                    left: `${node.x}%`,
                    top: `${node.y}%`,
                    zIndex: isActive ? 20 : node.depth,
                    ["--dk-float-delay" as string]: node.floatDelay,
                    ["--dk-float-dur" as string]: node.floatDur,
                  }}
                  aria-label={`${base.name} — ${zh ? base.roleZh : base.roleEn}`}
                >
                  <span className="dk-cast-float">
                    <RealBotAvatar
                      bot={botSpec}
                      size={node.size}
                      state={isActive ? "excited" : "idle"}
                      followPointer
                      interactive
                      pokeKey={pokeMap[node.key]}
                      pokeKind="bounce"
                    />
                  </span>
                  <span className="dk-cast-tag">
                    {base.name}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Frameless Live Whisper Strip */}
          <div className="dk-whisper" aria-live="polite">
            <div className="dk-whisper-main">
              <div className="dk-whisper-head">
                <span className="dk-whisper-name">{activeMember.name}</span>
                <span className="dk-whisper-role">
                  {zh ? activeMember.roleZh : activeMember.roleEn}
                </span>
                <span className="dk-whisper-model tabular">
                  {renderBrandIcon(activeMember.brand)}
                  <span>{activeModelName}</span>
                </span>
              </div>
              <p className="dk-whisper-line">
                “{zh ? activeMember.lineZh : activeMember.lineEn}”
              </p>
            </div>

            <button
              type="button"
              onClick={handleLiquidMorph}
              className="dk-morph-btn"
              title={zh ? "实时液态换装 Living Shape" : "Liquid morph Living Shape"}
            >
              <Shuffle size={13.5} />
              <span>{zh ? "液态换装" : "Liquid Morph"}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Breathing Manifesto Strip — Zero Cards, Zero Borders */}
      <div
        ref={manifestoReveal.ref}
        className={`dk-manifesto dk-reveal ${manifestoReveal.visible ? "is-in" : ""}`}
      >
        <p className="dk-manifesto-lead">
          {zh ? "聊天框装不下真正的工作，" : "A chat box cannot hold real work,"}
        </p>
        <p className="dk-manifesto-reply">
          {zh
            ? "所以 3pace 把团队、编辑器与 AI 放回同一张本地桌面。"
            : "so 3pace brings teams, editors & AI back onto one local desk."}
        </p>
      </div>
    </section>
  );
}
