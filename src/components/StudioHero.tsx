import "../styles/redesign.css";
import { useMemo, useState, type CSSProperties } from "react";
import { ArrowUpRight, Shuffle, Smartphone, Star } from "lucide-react";
import {
  LIVING_ACCESSORIES,
  LIVING_PALETTE_IDS,
  LIVING_PATTERNS,
  THREE_PACE_SHAPES,
  encodeLivingAvatarSpec,
  type LivingAccessory,
  type LivingPaletteId,
} from "../lib/avatarTokens.ts";
import { useFlagshipModels } from "../config/models.ts";
import { SITE_CONFIG, type LiveSiteData } from "../config/site.ts";
import { useIsMobile } from "../hooks/useIsMobile.ts";
import type { Lang } from "../i18n/useLang.ts";
import {
  AppleLogo,
  ClaudeLogo,
  GeminiLogo,
  GitHubLogo,
  OpenAiLogo,
} from "./BrandIcons.tsx";
import {
  LIVING_CAST,
  RealBotAvatar,
  type LivingCastKey,
  type LivingCastMember,
} from "./RealAvatars.tsx";

export interface StudioHeroProps {
  lang: Lang;
  siteData: LiveSiteData;
  onDownloadMac: () => void;
  onOpenTestFlight: () => void;
}

interface PlacedMember {
  key: LivingCastKey;
  size: number;
  mobileSize: number;
  x: string;
  y: string;
  mobileX: string;
  mobileY: string;
  tilt: number;
  z: number;
  showOnMobile: boolean;
  mobileLive?: boolean;
}

const HERO_ENSEMBLE: readonly PlacedMember[] = [
  { key: "architect", size: 88, mobileSize: 72, x: "48%", y: "48%", mobileX: "48%", mobileY: "50%", tilt: -2, z: 5, showOnMobile: true, mobileLive: true },
  { key: "docs", size: 74, mobileSize: 60, x: "20%", y: "30%", mobileX: "19%", mobileY: "30%", tilt: -6, z: 4, showOnMobile: true, mobileLive: true },
  { key: "reviewer", size: 76, mobileSize: 60, x: "78%", y: "30%", mobileX: "80%", mobileY: "30%", tilt: 5, z: 4, showOnMobile: true },
  { key: "sentinel", size: 72, mobileSize: 56, x: "24%", y: "74%", mobileX: "22%", mobileY: "78%", tilt: 4, z: 4, showOnMobile: true },
  { key: "router", size: 70, mobileSize: 56, x: "76%", y: "74%", mobileX: "78%", mobileY: "78%", tilt: -5, z: 4, showOnMobile: true },
  { key: "miniapp", size: 58, mobileSize: 48, x: "52%", y: "14%", mobileX: "50%", mobileY: "14%", tilt: 4, z: 3, showOnMobile: true },
  { key: "vault", size: 58, mobileSize: 44, x: "8%", y: "54%", mobileX: "8%", mobileY: "54%", tilt: -8, z: 2, showOnMobile: false },
  { key: "remote", size: 56, mobileSize: 44, x: "91%", y: "54%", mobileX: "91%", mobileY: "54%", tilt: 7, z: 2, showOnMobile: false },
  { key: "designer", size: 54, mobileSize: 44, x: "50%", y: "86%", mobileX: "50%", mobileY: "86%", tilt: -4, z: 3, showOnMobile: false },
  { key: "sheet", size: 50, mobileSize: 42, x: "10%", y: "14%", mobileX: "10%", mobileY: "14%", tilt: 6, z: 2, showOnMobile: false },
  { key: "inbox", size: 50, mobileSize: 42, x: "89%", y: "14%", mobileX: "89%", mobileY: "14%", tilt: -6, z: 2, showOnMobile: false },
  { key: "routine", size: 48, mobileSize: 42, x: "88%", y: "88%", mobileX: "88%", mobileY: "88%", tilt: 5, z: 2, showOnMobile: false },
];

const WEARABLE_POOL: readonly LivingAccessory[] = LIVING_ACCESSORIES.filter((a) => a !== "none");

function BrandGlyph({ brand }: { brand: LivingCastMember["brand"] }) {
  if (brand === "claude") return <ClaudeLogo size={13} />;
  if (brand === "openai") return <OpenAiLogo size={13} />;
  return <GeminiLogo size={13} />;
}

export function StudioHero({
  lang,
  siteData,
  onDownloadMac,
  onOpenTestFlight,
}: StudioHeroProps) {
  const zh = lang === "zh";
  const isMobile = useIsMobile(768);
  const models = useFlagshipModels();

  const [activeKey, setActiveKey] = useState<LivingCastKey>("architect");
  const [pokeTick, setPokeTick] = useState(0);
  const [customOverrides, setCustomOverrides] = useState<
    Partial<Record<LivingCastKey, { avatarShape: string; avatarColor: LivingPaletteId }>>
  >({});

  const visibleEnsemble = useMemo(
    () => (isMobile ? HERO_ENSEMBLE.filter((item) => item.showOnMobile) : HERO_ENSEMBLE),
    [isMobile],
  );

  const activeMember = LIVING_CAST[activeKey];
  const activeVisual = customOverrides[activeKey] ?? {
    avatarShape: activeMember.avatarShape,
    avatarColor: activeMember.avatarColor,
  };

  const activeModelName =
    activeMember.brand === "claude"
      ? models.claude
      : activeMember.brand === "openai"
        ? models.openai
        : activeMember.brand === "gemini"
          ? models.gemini
          : models.grok;

  const handleShuffleActive = () => {
    const shape = THREE_PACE_SHAPES[Math.floor(Math.random() * THREE_PACE_SHAPES.length)]!;
    const pattern = LIVING_PATTERNS[Math.floor(Math.random() * LIVING_PATTERNS.length)]!;
    const palette = LIVING_PALETTE_IDS[Math.floor(Math.random() * LIVING_PALETTE_IDS.length)]!;
    const acc1 = WEARABLE_POOL[Math.floor(Math.random() * WEARABLE_POOL.length)]!;
    const acc2 =
      Math.random() < 0.65
        ? WEARABLE_POOL[Math.floor(Math.random() * WEARABLE_POOL.length)]!
        : null;
    const accs = acc2 && acc2 !== acc1 ? [acc1, acc2] : [acc1];

    setCustomOverrides((prev) => ({
      ...prev,
      [activeKey]: {
        avatarShape: encodeLivingAvatarSpec({ shape, pattern, accessories: accs }),
        avatarColor: palette,
      },
    }));
    setPokeTick((n) => n + 1);
  };

  return (
    <section
      className="sh-section"
      aria-label={zh ? "3pace 团队与 AI 深度集成的多元工作台" : "3pace Multi-Modal Workspace for Teams & AI"}
    >
      <div className="container">
        <div className="sh-grid">
          {/* Left Editorial Column */}
          <div>
            <div className="sh-eyebrow">
              <span className="sh-ver">{siteData.release.version}</span>
              <span>
                {zh
                  ? "本地优先 · 团队 × AI 多元工作台"
                  : "Local-First · Teams × AI Multi-Modal Workspace"}
              </span>
            </div>

            <h1 className="sh-title">
              {zh ? (
                <>
                  人类团队与 AI 成员，
                  <br />
                  共处一座多元工作台。
                </>
              ) : (
                <>
                  Human teams & AI members,
                  <br />
                  in one local workspace.
                </>
              )}
            </h1>

            <p className="sh-subtitle">
              {zh
                ? "把多 Agent 团队协作、自定义工作流派单、清晰审批、行业级编辑器与文件托管、多模型路由、小程序及远程控 Mac 收拢在本地优先的同一张桌面，端到端 P2P 加密同步。"
                : "Unite multi-agent rooms, custom Workflow Nets, clear approvals, industry-grade editors, Model Lab routing, Team MiniApps, and 60fps remote Mac control in one encrypted local workspace."}
            </p>

            <div className="sh-ctas">
              {isMobile ? (
                <>
                  <button type="button" className="sh-cta-main" onClick={onOpenTestFlight}>
                    <Smartphone size={17} aria-hidden="true" />
                    <span>{zh ? "加入 iOS TestFlight" : "Join iOS TestFlight"}</span>
                  </button>
                  <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap", paddingTop: 4 }}>
                    <button
                      type="button"
                      onClick={onDownloadMac}
                      style={{
                        border: 0,
                        background: "transparent",
                        color: "var(--r-ink-2)",
                        fontSize: 14,
                        fontWeight: 600,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        minHeight: 44,
                        cursor: "pointer",
                        padding: 0,
                      }}
                    >
                      <AppleLogo size={14} />
                      <span>macOS (.dmg)</span>
                    </button>
                    <a
                      href="./editors.html"
                      style={{
                        color: "var(--r-ink-2)",
                        fontSize: 14,
                        fontWeight: 600,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        minHeight: 44,
                      }}
                    >
                      <span>{zh ? "9 大编辑器" : "9 Editors"}</span>
                      <ArrowUpRight size={13} aria-hidden="true" />
                    </a>
                    <a
                      href={SITE_CONFIG.githubUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        color: "var(--r-ink-2)",
                        fontSize: 14,
                        fontWeight: 600,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        minHeight: 44,
                      }}
                    >
                      <GitHubLogo size={14} />
                      <span>{siteData.stars.toLocaleString()}</span>
                    </a>
                  </div>
                </>
              ) : (
                <>
                  <button type="button" className="sh-cta-main" onClick={onDownloadMac}>
                    <AppleLogo size={16} />
                    <span>{zh ? "下载 macOS 版 (.dmg)" : "Download macOS (.dmg)"}</span>
                  </button>
                  <button type="button" className="sh-cta-sec" onClick={onOpenTestFlight}>
                    <Smartphone size={16} aria-hidden="true" />
                    <span>iOS TestFlight</span>
                  </button>
                  <a href="./editors.html" className="sh-cta-sec">
                    <span>{zh ? "9 大编辑器" : "9 Editors"}</span>
                    <ArrowUpRight size={15} aria-hidden="true" />
                  </a>
                  <a
                    href={SITE_CONFIG.githubUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="sh-cta-sec tabular"
                    aria-label={`GitHub ${siteData.stars.toLocaleString()} Stars`}
                  >
                    <GitHubLogo size={15} />
                    <Star size={14} fill="currentColor" style={{ color: "#EAB308" }} aria-hidden="true" />
                    <span>{siteData.stars.toLocaleString()}</span>
                  </a>
                </>
              )}
            </div>

            <div className="sh-scope-strip">
              <span>
                <strong>13</strong> {zh ? "大工作台能力" : "workspace pillars"}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                <strong>8×14×19×24</strong> {zh ? "Living Shapes 形象系统" : "Living Shapes system"}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                <strong>0B</strong> {zh ? "云端明文" : "cloud plaintext"}
              </span>
            </div>
          </div>

          {/* Right Stage: Brand-New Living Shapes Constellation + Live Liquid Morph */}
          <div className="sh-stage">
            <div
              className="sh-field"
              role="group"
              aria-label={zh ? "3pace 最新 Living Shapes 团队成员群像" : "3pace Living Shapes AI Team"}
            >
              <span className="sh-field-axis-h" aria-hidden="true" />
              <span className="sh-field-axis-v" aria-hidden="true" />

              {visibleEnsemble.map((slot) => {
                const member = LIVING_CAST[slot.key];
                const visual = customOverrides[slot.key] ?? {
                  avatarShape: member.avatarShape,
                  avatarColor: member.avatarColor,
                };
                const isActive = slot.key === activeKey;
                const livePlaying = !isMobile || Boolean(slot.mobileLive) || isActive;

                return (
                  <button
                    key={slot.key}
                    type="button"
                    className={`sh-avatar-slot ${isActive ? "is-active" : ""}`}
                    style={
                      {
                        "--x": isMobile ? slot.mobileX : slot.x,
                        "--y": isMobile ? slot.mobileY : slot.y,
                        "--tilt": `${slot.tilt}deg`,
                        "--z": slot.z,
                      } as CSSProperties
                    }
                    aria-pressed={isActive}
                    aria-label={`${member.name} · ${zh ? member.roleZh : member.roleEn}`}
                    onMouseEnter={() => {
                      if (!isMobile) setActiveKey(slot.key);
                    }}
                    onClick={() => {
                      setActiveKey(slot.key);
                      setPokeTick((n) => n + 1);
                    }}
                  >
                    {isActive && <span className="sh-active-ring" aria-hidden="true" />}
                    <RealBotAvatar
                      bot={{
                        id: member.id,
                        avatarShape: visual.avatarShape,
                        avatarColor: visual.avatarColor,
                      }}
                      size={isMobile ? slot.mobileSize : slot.size}
                      state={isActive ? "happy" : "idle"}
                      playing={livePlaying}
                      followPointer={!isMobile}
                      interactive={false}
                      pokeKey={isActive ? pokeTick : 0}
                      pokeKind="bounce"
                    />
                  </button>
                );
              })}
            </div>

            <div className="sh-spotlight" aria-live="polite">
              <div className="sh-spot-info">
                <RealBotAvatar
                  bot={{
                    id: `${activeMember.id}-spot`,
                    avatarShape: activeVisual.avatarShape,
                    avatarColor: activeVisual.avatarColor,
                  }}
                  size={40}
                  state="idle"
                  playing={true}
                  followPointer={false}
                  interactive={false}
                  pokeKey={pokeTick}
                  pokeKind="nod"
                />
                <div className="sh-spot-text">
                  <div className="sh-spot-name">
                    <span>{activeMember.name}</span>
                    <BrandGlyph brand={activeMember.brand} />
                    <span className="sh-spot-spec">{activeModelName}</span>
                  </div>
                  <p className="sh-spot-line">
                    {zh ? activeMember.lineZh : activeMember.lineEn}
                  </p>
                </div>
              </div>

              <button type="button" className="r-pill" onClick={handleShuffleActive}>
                <Shuffle size={13} aria-hidden="true" />
                <span>{zh ? "液态换装" : "Morph Look"}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
