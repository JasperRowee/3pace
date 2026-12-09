import "../styles/frameless-dark-dl.css";
import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { SITE_CONFIG } from "../config/site.ts";
import { useIsMobile } from "../hooks/useIsMobile.ts";
import type { Lang } from "../i18n/useLang.ts";
import { ThreePaceWordmark } from "./BrandIcons.tsx";
import { RealBotAvatar, V4_BOT_ROSTER } from "./RealAvatars.tsx";

interface FarewellMember {
  bot: (typeof V4_BOT_ROSTER)[keyof typeof V4_BOT_ROSTER];
  desktopSize: number;
  mobileSize: number;
  offsetY: number;
  tiltDeg: number;
  showOnMobile: boolean;
}

const FAREWELL_ROSTER: readonly FarewellMember[] = [
  {
    bot: V4_BOT_ROSTER.snowman,
    desktopSize: 40,
    mobileSize: 38,
    offsetY: 4,
    tiltDeg: -7,
    showOnMobile: true,
  },
  {
    bot: V4_BOT_ROSTER.blossom,
    desktopSize: 46,
    mobileSize: 44,
    offsetY: -5,
    tiltDeg: 5,
    showOnMobile: true,
  },
  {
    bot: V4_BOT_ROSTER.bell,
    desktopSize: 38,
    mobileSize: 38,
    offsetY: 6,
    tiltDeg: -6,
    showOnMobile: false,
  },
  {
    bot: V4_BOT_ROSTER.heart,
    desktopSize: 44,
    mobileSize: 40,
    offsetY: -3,
    tiltDeg: 7,
    showOnMobile: true,
  },
  {
    bot: V4_BOT_ROSTER.onigiri,
    desktopSize: 40,
    mobileSize: 38,
    offsetY: 5,
    tiltDeg: -4,
    showOnMobile: false,
  },
];

export function SiteFooter({ lang }: { lang: Lang }) {
  const zh = lang === "zh";
  const isMobile = useIsMobile(768);

  const [pokeTicks, setPokeTicks] = useState<Record<string, number>>({});
  const [bouncing, setBouncing] = useState<Record<string, boolean>>({});
  const timersRef = useRef<Record<string, number>>({});

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const id of Object.keys(timers)) {
        window.clearTimeout(timers[id]);
      }
    };
  }, []);

  const visibleMembers = isMobile
    ? FAREWELL_ROSTER.filter((m) => m.showOnMobile)
    : FAREWELL_ROSTER;

  const handleFarewellClick = (
    e: MouseEvent<HTMLButtonElement>,
    botId: string,
  ) => {
    // Trigger spin poke via pokeKey when keyboard-activated or clicking button padding;
    // direct clicks on RealBotAvatar already invoke ctrl.poke("spin") internally.
    if (e.target === e.currentTarget || e.detail === 0) {
      setPokeTicks((prev) => ({ ...prev, [botId]: (prev[botId] ?? 0) + 1 }));
    }

    if (timersRef.current[botId]) {
      window.clearTimeout(timersRef.current[botId]);
    }
    setBouncing((prev) => ({ ...prev, [botId]: false }));
    window.requestAnimationFrame(() => {
      setBouncing((prev) => ({ ...prev, [botId]: true }));
      timersRef.current[botId] = window.setTimeout(() => {
        setBouncing((prev) => ({ ...prev, [botId]: false }));
        delete timersRef.current[botId];
      }, 480);
    });
  };

  return (
    <footer className="site-footer sf-with-parade">
      <div className="container">
        <div
          className="sf-parade"
          aria-label={zh ? "3pace 彩蛋伙伴挥手道别" : "3pace companion mascots waving goodbye"}
        >
          {visibleMembers.map((member) => {
            const id = member.bot.id;
            const isHopping = Boolean(bouncing[id]);
            const poseStyle = {
              "--sf-y": `${member.offsetY}px`,
              "--sf-tilt": `${member.tiltDeg}deg`,
            } as CSSProperties;

            return (
              <button
                key={id}
                type="button"
                className={`sf-mascot-btn ${isHopping ? "is-hopping" : ""}`}
                style={poseStyle}
                onClick={(e) => handleFarewellClick(e, id)}
                aria-label={
                  zh
                    ? `戳一下${member.bot.labelZh}转圈弹跳`
                    : `Poke ${member.bot.labelEn} to spin and hop`
                }
              >
                <span className="sf-mascot-pose">
                  <RealBotAvatar
                    bot={member.bot}
                    size={isMobile ? member.mobileSize : member.desktopSize}
                    state="idle"
                    pokeKey={pokeTicks[id] ?? 0}
                    pokeKind="spin"
                    interactive={true}
                    playing={true}
                  />
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="sf-body">
        <div className="container footer-inner">
          <div className="sf-brand-row">
            <ThreePaceWordmark height={16} />
            <span className="sf-tagline">
              {zh
                ? "本地文件托管与多模型 AI 团队工作台 · © 2026"
                : "Local file vault & multi-model AI workspace · © 2026"}
            </span>
          </div>

          <div className="footer-links sf-footer-links">
            <a href="./editors.html">{zh ? "编辑器矩阵" : "Editors"}</a>
            <a
              href={`${SITE_CONFIG.githubUrl}/releases`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {zh ? "更新日志" : "Changelog"}
            </a>
            <a
              href={SITE_CONFIG.githubUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              {zh ? "GitHub 参与贡献" : "Contribute on GitHub"}
            </a>
            <a href="./privacy.html">{zh ? "隐私政策" : "Privacy"}</a>
            <a href="./terms.html">{zh ? "使用条款" : "Terms"}</a>
            <a href="./support.html">{zh ? "支持" : "Support"}</a>
          </div>
        </div>
      </div>
    </footer>
  );
}
