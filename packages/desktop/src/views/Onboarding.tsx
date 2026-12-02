import { AVATAR_COLORS, GROK_PICKABLE_SHAPES } from "@3pace/shared";
import { BotAvatar, botInk, cn } from "@3pace/ui";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BrandWordmark } from "../components/BrandWordmark.tsx";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";

/** 15-bot showcase roster for 3pace's onboarding flow. */
const SHOWCASE_BOTS: Array<Array<{ id: string; shape: string; color: string; size: number; offset: string }>> = [
  [
    { id: "cast-cloud", shape: "cloud", color: "sky", size: 46, offset: "translate-y-1.5" },
    { id: "cast-star", shape: "star", color: "gold", size: 50, offset: "-translate-y-0.5" },
    { id: "cast-blob", shape: "blob", color: "blue", size: 54, offset: "-translate-y-1.5" },
    { id: "cast-crystal", shape: "gem", color: "indigo", size: 50, offset: "-translate-y-0.5" },
    { id: "cast-flower", shape: "teardrop", color: "coral", size: 46, offset: "translate-y-1.5" },
  ],
  [
    { id: "cast-hex", shape: "hex", color: "teal", size: 50, offset: "translate-y-0.5" },
    { id: "cast-squircle", shape: "squircle", color: "orange", size: 56, offset: "-translate-y-0.5" },
    { id: "cast-sparkle", shape: "sparkle", color: "lavender", size: 62, offset: "" },
    { id: "cast-heart", shape: "blob", color: "magenta", size: 56, offset: "-translate-y-0.5" },
    { id: "cast-dome", shape: "dome", color: "green", size: 50, offset: "translate-y-0.5" },
  ],
  [
    { id: "cast-gem", shape: "gem", color: "cyan", size: 46, offset: "-translate-y-0.5" },
    { id: "cast-bean", shape: "bean", color: "green", size: 50, offset: "translate-y-0.5" },
    { id: "cast-capsule", shape: "capsule", color: "violet", size: 54, offset: "translate-y-1.5" },
    { id: "cast-shield", shape: "shield", color: "rose", size: 50, offset: "translate-y-0.5" },
    { id: "cast-pebble", shape: "pebble", color: "amber", size: 46, offset: "-translate-y-0.5" },
  ],
];

type Step = "you" | "assistant";

function Field({
  label,
  value,
  onChange,
  placeholder,
  onEnter,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  onEnter: () => void;
  autoFocus?: boolean;
}) {
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  return (
    <label className="flex w-full flex-col gap-2">
      <span style={{ fontSize: 13, color: "var(--ink-tertiary)" }}>{label}</span>
      <input
        ref={ref}
        value={value}
        maxLength={24}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) onEnter();
        }}
        placeholder={placeholder}
        className="h-12 w-full rounded-[14px] px-4 outline-none transition-shadow"
        style={{ background: "var(--bg-subtle)", fontSize: 16, color: "var(--ink-primary)", boxShadow: "inset 0 0 0 0.5px var(--edge-hairline)" }}
        onFocus={(e) => (e.currentTarget.style.boxShadow = "inset 0 0 0 1.5px var(--edge-strong)")}
        onBlur={(e) => (e.currentTarget.style.boxShadow = "inset 0 0 0 0.5px var(--edge-hairline)")}
      />
    </label>
  );
}

export function Onboarding() {
  const { refreshSnapshot, openThread } = useAppState();
  const [step, setStep] = useState<Step>("you");
  const [myName, setMyName] = useState("");
  const [assistantName, setAssistantName] = useState("");
  const [shape, setShape] = useState<string>("blob");
  const [color, setColor] = useState<string>("magenta");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pokeKey, setPokeKey] = useState(0);
  const [pokedCastId, setPokedCastId] = useState<string | null>(null);

  const canNext = myName.trim().length > 0;
  const canFinish = assistantName.trim().length > 0 && !busy;

  const finish = async () => {
    if (!canFinish) return;
    setBusy(true);
    setError(null);
    const out = await desktopApi.completeOnboarding({
      myName: myName.trim(),
      assistant: { name: assistantName.trim(), avatarShape: shape, avatarColor: color },
    });
    if (!out.ok) {
      setBusy(false);
      setError(out.error ?? "没能保存，再试一次。");
      return;
    }
    await refreshSnapshot();
    if (out.threadId) openThread(out.threadId);
  };

  const preview = { id: `onboarding-${shape}-${color}`, name: assistantName || "助理", avatarShape: shape, avatarColor: color };

  return (
    <main className="app-drag-region relative flex h-full w-full items-center justify-center overflow-y-auto" style={{ background: "var(--bg-canvas)" }}>
      <div className="app-no-drag flex w-full max-w-[460px] flex-col items-center px-8 py-16">
        {step === "you" ? (
          <div key="you" className="tp-rise flex w-full flex-col items-center">
            <div className="mb-8 flex w-full flex-col items-center gap-2.5" aria-label="AI 伙伴群像">
              {SHOWCASE_BOTS.map((row, rowIdx) => (
                <div key={rowIdx} className="flex items-center justify-center gap-3.5">
                  {row.map((bot) => {
                    const active = pokedCastId === bot.id;
                    return (
                      <button
                        key={bot.id}
                        type="button"
                        aria-label={`${bot.shape} ${bot.color}`}
                        onClick={() => {
                          setPokedCastId((curr) => (curr === bot.id ? null : bot.id));
                          setShape(bot.shape);
                          setColor(bot.color);
                        }}
                        className={cn(
                          "tp-press flex items-center justify-center rounded-2xl p-0.5 transition-transform duration-200 hover:scale-110",
                          bot.offset,
                          active && "scale-110",
                        )}
                      >
                        <BotAvatar
                          bot={{ id: bot.id, avatarShape: bot.shape, avatarColor: bot.color }}
                          size={bot.size}
                          motion={active ? "customize" : undefined}
                          motionKey={active ? `${bot.id}-active` : bot.id}
                        />
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
            <BrandWordmark height={22} className="mb-3" style={{ color: "var(--ink-primary)" }} />
            <h1 className="tp-title text-center" style={{ fontSize: 28, fontWeight: 600, lineHeight: 1.2 }}>
              先认识一下
            </h1>
            <p className="mt-2.5 mb-9 text-center" style={{ fontSize: 14.5, lineHeight: 1.6, color: "var(--ink-tertiary)" }}>
              3pace 只在这台电脑上跑，你的东西都留在本地。
            </p>
            <Field label="你叫什么" value={myName} onChange={setMyName} placeholder="输入你的名字" onEnter={() => canNext && setStep("assistant")} autoFocus />
            <button
              type="button"
              disabled={!canNext}
              onClick={() => setStep("assistant")}
              className="tp-btn tp-btn-primary tp-btn-md mt-6 w-full"
              style={{ height: 46, fontSize: 14.5 }}
            >
              下一步 <ArrowRight size={16} />
            </button>
          </div>
        ) : (
          <div key="assistant" className="tp-rise flex w-full flex-col items-center">
            <button
              type="button"
              onClick={() => setStep("you")}
              className="tp-press mb-6 flex items-center gap-1 self-start"
              style={{ fontSize: 13, color: "var(--ink-tertiary)" }}
            >
              <ArrowLeft size={14} /> 返回
            </button>
            <button type="button" aria-label="戳一下" className="tp-press mb-6" onClick={() => setPokeKey((k) => k + 1)}>
              <BotAvatar bot={preview} size={96} motion="customize" motionKey={`${shape}-${color}-${pokeKey}`} />
            </button>
            <h1 className="tp-title text-center" style={{ fontSize: 28, fontWeight: 600, lineHeight: 1.2 }}>
              你的助理
            </h1>
            <p className="mt-2.5 mb-8 text-center" style={{ fontSize: 14.5, lineHeight: 1.6, color: "var(--ink-tertiary)" }}>
              只为 {myName.trim() || "你"} 一个人做事。要你拍板的事都会先交到这里。
            </p>
            <Field label="叫什么名字" value={assistantName} onChange={setAssistantName} placeholder="给助理起个名字" onEnter={() => void finish()} autoFocus />

            <div className="mt-6 w-full">
              <div className="mb-2" style={{ fontSize: 13, color: "var(--ink-tertiary)" }}>
                形状
              </div>
              <div className="grid grid-cols-7 gap-1.5">
                {GROK_PICKABLE_SHAPES.map((itemShape) => {
                  const picked = shape === itemShape;
                  return (
                    <button
                      key={itemShape}
                      type="button"
                      aria-label={itemShape}
                      aria-pressed={picked}
                      onClick={() => setShape(itemShape)}
                      className={cn("tp-press flex aspect-square items-center justify-center rounded-[12px] transition-colors", !picked && "hover:bg-[var(--bg-hover)]")}
                      style={{ background: picked ? "var(--bg-raised)" : undefined, boxShadow: picked ? "inset 0 0 0 1.5px var(--ink-primary)" : undefined }}
                    >
                      <BotAvatar bot={{ id: `pick-${itemShape}-${color}`, avatarShape: itemShape, avatarColor: color }} size={28} staticOnly />
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-5 w-full">
              <div className="mb-2" style={{ fontSize: 13, color: "var(--ink-tertiary)" }}>
                颜色
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {AVATAR_COLORS.map((itemColor) => {
                  const picked = color === itemColor;
                  const hex = botInk(itemColor);
                  return (
                    <button
                      key={itemColor}
                      type="button"
                      aria-label={itemColor}
                      aria-pressed={picked}
                      onClick={() => setColor(itemColor)}
                      className="tp-press flex h-7 w-7 items-center justify-center rounded-full transition-transform hover:scale-110"
                      style={{
                        boxShadow: picked ? "0 0 0 2px var(--bg-canvas), 0 0 0 3.5px var(--ink-primary)" : "inset 0 0 0 0.5px rgba(0,0,0,0.12)",
                        background: hex,
                      }}
                    />
                  );
                })}
              </div>
            </div>

            {error ? (
              <p role="alert" className="mt-4 self-start" style={{ fontSize: 13, color: "var(--status-danger)" }}>
                {error}
              </p>
            ) : null}
            <button
              type="button"
              disabled={!canFinish}
              onClick={() => void finish()}
              className="tp-btn tp-btn-primary tp-btn-md mt-7 w-full"
              style={{ height: 46, fontSize: 14.5 }}
            >
              {busy ? "正在准备…" : "开始"}
            </button>
          </div>
        )}
      </div>
    </main>
  );
}
