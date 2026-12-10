import React, { useMemo, useState } from "react";
import { BotAvatar } from "@3pace/ui";
import type { MausState } from "@3pace/shared";
import type { LiveBot } from "./types";

const CHEERS = ["盲测走起！", "谁是黑马？", "冲鸭！", "押我一票！", "翻牌见真章", "太刺激了！"];
const REACTIONS: MausState[] = ["celebrate", "happy", "surprised", "proud"];

/**
 * Structured Nintendo-style tiered stadium bleachers (看台) seated along the upper-left/back arc
 * so the center battle mat & right entry portals stay 100% crisp and unobstructed.
 */
export function AvatarCrowdBackground({ bots }: { bots: LiveBot[] }) {
  const [poked, setPoked] = useState<Record<string, { state: MausState; cheer: string }>>({});

  const backRow = useMemo(() => {
    if (bots.length === 0) return [];
    return Array.from({ length: 11 }, (_, i) => ({
      bot: bots[i % bots.length]!,
      key: `back_${i}_${bots[i % bots.length]!.id}`,
      delay: (i * 0.27) % 2.4,
    }));
  }, [bots]);

  const frontRow = useMemo(() => {
    if (bots.length === 0) return [];
    return Array.from({ length: 9 }, (_, i) => ({
      bot: bots[(i + 11) % bots.length]!,
      key: `front_${i}_${bots[(i + 11) % bots.length]!.id}`,
      delay: (i * 0.33) % 2.2,
    }));
  }, [bots]);

  const handlePoke = (key: string, idx: number) => {
    const state = REACTIONS[idx % REACTIONS.length]!;
    const cheer = CHEERS[(idx + Math.floor(Math.random() * CHEERS.length)) % CHEERS.length]!;
    setPoked((prev) => ({ ...prev, [key]: { state, cheer } }));
    window.setTimeout(() => {
      setPoked((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }, 1700);
  };

  return (
    <div style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none" }}>
      <div className="toy-court-lines" />

      {/* Upper Tiered Stadium Bleachers (阶梯观众看台) */}
      <div
        style={{
          position: "absolute",
          top: 56,
          left: 0,
          right: 0,
          height: 178,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "flex-start",
          paddingTop: 10,
          background: "linear-gradient(180deg, #ece8dc 0%, #f1eee4 68%, transparent 100%)",
          borderBottom: "1.5px dashed rgba(24, 24, 27, 0.08)",
        }}
      >
        {/* Back Row Bleacher */}
        <div
          style={{
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
            gap: 24,
            opacity: 0.78,
            transform: "translateY(4px)",
          }}
        >
          {backRow.map(({ bot, key, delay }, idx) => {
            const reaction = poked[key];
            return (
              <div
                key={key}
                onClick={() => handlePoke(key, idx)}
                title={`${bot.name}（点击互动）`}
                style={{
                  position: "relative",
                  pointerEvents: "auto",
                  cursor: "pointer",
                  animation: reaction
                    ? "hopCheer 0.55s ease-out"
                    : `bobGentle 3.6s ease-in-out ${delay}s infinite`,
                }}
              >
                {reaction && (
                  <div
                    style={{
                      position: "absolute",
                      bottom: "100%",
                      left: "50%",
                      transform: "translateX(-50%)",
                      marginBottom: 4,
                      padding: "2px 8px",
                      borderRadius: 999,
                      background: "#18181b",
                      color: "#ffffff",
                      fontSize: 10.5,
                      fontWeight: 750,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {reaction.cheer}
                  </div>
                )}
                <BotAvatar bot={bot} size={42} state={reaction ? reaction.state : "idle"} />
              </div>
            );
          })}
        </div>

        {/* Bleacher Step Divider */}
        <div
          style={{
            width: "86%",
            height: 6,
            borderRadius: 999,
            background: "#e1ddd0",
            border: "1px solid rgba(24, 24, 27, 0.08)",
            marginTop: -4,
            marginBottom: 4,
          }}
        />

        {/* Front Row Bleacher */}
        <div
          style={{
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
            gap: 30,
          }}
        >
          {frontRow.map(({ bot, key, delay }, idx) => {
            const reaction = poked[key];
            return (
              <div
                key={key}
                onClick={() => handlePoke(key, idx + 11)}
                title={`${bot.name}（点击互动）`}
                style={{
                  position: "relative",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 2,
                  pointerEvents: "auto",
                  cursor: "pointer",
                  animation: reaction
                    ? "hopCheer 0.55s ease-out"
                    : `bobGentle 3.2s ease-in-out ${delay}s infinite`,
                }}
              >
                {reaction && (
                  <div
                    style={{
                      position: "absolute",
                      bottom: "100%",
                      left: "50%",
                      transform: "translateX(-50%)",
                      marginBottom: 4,
                      padding: "3px 9px",
                      borderRadius: 999,
                      background: "#ff5a36",
                      color: "#ffffff",
                      border: "1.5px solid #18181b",
                      fontSize: 10.5,
                      fontWeight: 800,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {reaction.cheer}
                  </div>
                )}
                <BotAvatar bot={bot} size={52} state={reaction ? reaction.state : "idle"} />
                <span style={{ fontSize: 10, fontWeight: 700, color: "#71717a" }}>{bot.name}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
