import { AVATAR_COLORS, GROK_PICKABLE_SHAPES } from "@3pace/shared";
import { BotAvatar, botInk, cn } from "@3pace/ui";
import { ArrowLeft, ArrowRight, Camera, User } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BrandWordmark } from "../components/BrandWordmark.tsx";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";

/** Resize & center-crop an image file to a compact 256×256 WebP/JPEG dataUrl for instant save & P2P sync. */
async function resizeAvatarFile(file: File, targetSize = 256): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("无法读取所选图片"));
      el.src = objectUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = targetSize;
    canvas.height = targetSize;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("画布初始化失败");

    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const srcSide = Math.min(w, h);
    const sx = Math.max(0, Math.floor((w - srcSide) / 2));
    const sy = Math.max(0, Math.floor((h - srcSide) / 2));

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetSize, targetSize);
    ctx.drawImage(img, sx, sy, srcSide, srcSide, 0, 0, targetSize, targetSize);

    const webp = canvas.toDataURL("image/webp", 0.82);
    if (webp.startsWith("data:image/webp")) {
      return webp;
    }
    return canvas.toDataURL("image/jpeg", 0.82);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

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
      <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-secondary)" }}>{label}</span>
      <input
        ref={ref}
        value={value}
        maxLength={24}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) onEnter();
        }}
        placeholder={placeholder}
        className="h-12 w-full rounded-[10px] border border-[#E5E7EB] bg-white px-4 text-[15.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none transition-colors focus:border-[#111315] [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-[var(--bg-elevated)] [.dark_&]:focus:border-[var(--ink-primary)]"
      />
    </label>
  );
}

export function Onboarding() {
  const { refreshSnapshot, openThread } = useAppState();
  const [step, setStep] = useState<Step>("you");
  const [myName, setMyName] = useState("");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [assistantName, setAssistantName] = useState("");
  const [shape, setShape] = useState<string>("blob");
  const [color, setColor] = useState<string>("magenta");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pokeKey, setPokeKey] = useState(0);
  const [pokedCastId, setPokedCastId] = useState<string | null>(null);

  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  const canNext = myName.trim().length > 0;
  const canFinish = assistantName.trim().length > 0 && !busy;

  const handleAvatarPicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setAvatarError(null);
    try {
      const resized = await resizeAvatarFile(file, 256);
      setAvatarUrl(resized);
    } catch (err) {
      setAvatarError(err instanceof Error ? err.message : "头像处理失败，请换一张图片重试");
    }
  };

  const finish = async () => {
    if (!canFinish) return;
    setBusy(true);
    setError(null);
    try {
      const out = await desktopApi.completeOnboarding({
        myName: myName.trim(),
        assistant: { name: assistantName.trim(), avatarShape: shape, avatarColor: color },
      });
      if (!out.ok) {
        setBusy(false);
        setError(out.error ?? "没能保存，再试一次。");
        return;
      }
      if (avatarUrl) {
        try {
          await desktopApi.updateMyProfile({ avatarUrl });
        } catch {
          // Do not block entering the app if optional avatar sync encounters a transient issue
        }
      }
      await refreshSnapshot();
      if (out.threadId) openThread(out.threadId);
    } catch {
      setBusy(false);
      setError("没能保存，再试一次。");
    }
  };

  const preview = { id: `onboarding-${shape}-${color}`, name: assistantName || "助理", avatarShape: shape, avatarColor: color };
  const myInitials = myName.trim().slice(0, 2).toUpperCase();

  return (
    <main className="app-drag-region relative flex h-full w-full items-center justify-center overflow-y-auto" style={{ background: "var(--bg-canvas)" }}>
      <div className="app-no-drag flex w-full max-w-[460px] flex-col items-center px-8 py-10">
        {step === "you" ? (
          <div key="you" className="tp-rise flex w-full flex-col items-center">
            <div className="mb-6 flex w-full flex-col items-center gap-2.5" aria-label="AI 伙伴群像">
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
            <BrandWordmark height={22} className="mb-2.5" style={{ color: "var(--ink-primary)" }} />
            <h1 className="tp-title text-center" style={{ fontSize: 28, fontWeight: 600, lineHeight: 1.2 }}>
              先认识一下
            </h1>
            <p className="mt-2 mb-6 text-center" style={{ fontSize: 14, lineHeight: 1.6, color: "var(--ink-tertiary)" }}>
              3pace 只在这台电脑上跑，你的东西都留在本地。
            </p>

            {/* Clean circular avatar upload control */}
            <div className="mb-6 flex flex-col items-center gap-2">
              <button
                type="button"
                onClick={() => avatarInputRef.current?.click()}
                aria-label="更换头像"
                title="点击上传或更换头像"
                className="tp-press group relative flex h-[72px] w-[72px] items-center justify-center rounded-full border border-[#EBECEF] bg-white p-0 cursor-pointer outline-none transition-colors hover:border-[#C5C8CE] [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-[var(--bg-elevated)]"
              >
                {avatarUrl ? (
                  <img
                    src={avatarUrl}
                    alt={myName.trim() || "我的头像"}
                    className="h-full w-full rounded-full object-cover"
                  />
                ) : myInitials ? (
                  <span
                    className="select-none text-[22px] font-semibold tracking-[-0.02em]"
                    style={{ color: "var(--ink-primary)" }}
                  >
                    {myInitials}
                  </span>
                ) : (
                  <User size={26} strokeWidth={1.6} style={{ color: "var(--ink-muted)" }} />
                )}
                <span
                  className="absolute inset-0 flex items-center justify-center rounded-full opacity-0 transition-opacity group-hover:opacity-100"
                  style={{ background: "rgba(17, 19, 21, 0.42)", color: "#ffffff" }}
                >
                  <Camera size={18} />
                </span>
                <span
                  className="absolute -right-0.5 -bottom-0.5 flex h-6 w-6 items-center justify-center rounded-full border border-[#EBECEF] bg-white text-[var(--ink-secondary)] shadow-[var(--shadow-xs)] [.dark_&]:border-[var(--edge-strong)] [.dark_&]:bg-[var(--bg-elevated)]"
                  aria-hidden="true"
                >
                  <Camera size={12} />
                </span>
              </button>

              <input
                ref={avatarInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => void handleAvatarPicked(e)}
              />

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => avatarInputRef.current?.click()}
                  className="tp-press inline-flex items-center gap-1 rounded-full border border-[#EBECEF] bg-white px-2.5 py-1 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[#C5C8CE] hover:text-[var(--ink-primary)] cursor-pointer [.dark_&]:border-[var(--edge-hairline)] [.dark_&]:bg-[var(--bg-elevated)]"
                >
                  更换头像
                </button>
                {avatarUrl ? (
                  <button
                    type="button"
                    onClick={() => {
                      setAvatarUrl(null);
                      setAvatarError(null);
                    }}
                    className="border-0 bg-transparent px-1 py-0.5 text-[11.5px] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    移除
                  </button>
                ) : null}
              </div>

              {avatarError ? (
                <p role="alert" className="text-[12px]" style={{ color: "var(--status-danger)" }}>
                  {avatarError}
                </p>
              ) : null}
            </div>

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

            <div className="mt-6 w-full border-t border-[#EBECEF] pt-5 [.dark_&]:border-[var(--edge-hairline)]">
              <div className="mb-2" style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-secondary)" }}>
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
                      className={cn(
                        "tp-press flex aspect-square items-center justify-center rounded-[12px] border transition-colors",
                        picked
                          ? "border-[#111315] bg-white [.dark_&]:border-[var(--ink-primary)] [.dark_&]:bg-[var(--bg-elevated)]"
                          : "border-transparent bg-transparent hover:border-[#EBECEF] hover:bg-[#FAFAFB] [.dark_&]:hover:border-[var(--edge-hairline)] [.dark_&]:hover:bg-[var(--bg-hover)]",
                      )}
                    >
                      <BotAvatar bot={{ id: `pick-${itemShape}-${color}`, avatarShape: itemShape, avatarColor: color }} size={28} staticOnly />
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-5 w-full">
              <div className="mb-2" style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-secondary)" }}>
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
