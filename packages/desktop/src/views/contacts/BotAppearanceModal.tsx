import {
  AVATAR_COLORS,
  GROK_PICKABLE_SHAPES,
  THREE_PACE_SHAPE_LABELS,
  type Bot,
  type MausState,
} from "@3pace/shared";
import { BotAvatar, Button, Modal, botInk, botLook } from "@3pace/ui";
import { AlertCircle, Check, Dices, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";
import { checkNameConflict, pickUniqueBotName } from "./nameRegistry.ts";

export const BOT_PREVIEW_EXPRESSIONS: ReadonlyArray<{ id: MausState; label: string }> = [
  { id: "idle", label: "自然待机" },
  { id: "happy", label: "愉悦微笑" },
  { id: "thinking", label: "深度思考" },
  { id: "working", label: "专注执行" },
  { id: "curious", label: "好奇探索" },
  { id: "proud", label: "自信笃定" },
  { id: "celebrate", label: "欢呼庆祝" },
  { id: "surprised", label: "灵感闪现" },
  { id: "sleeping", label: "安静休眠" },
];

const SHAPE_LABELS: Record<string, string> = THREE_PACE_SHAPE_LABELS;

function pickRandomExcept<T>(items: readonly T[], current: T): T {
  if (items.length <= 1) return items[0]!;
  const candidates = items.filter((item) => item !== current);
  const pool = candidates.length > 0 ? candidates : items;
  return pool[Math.floor(Math.random() * pool.length)]!;
}

export function BotAppearanceModal({
  open,
  bot,
  existingBotNames: _existingBotNames,
  onClose,
  onSave,
}: {
  open: boolean;
  bot: Bot;
  existingBotNames?: readonly string[];
  onClose: () => void;
  onSave: (patch: Partial<Bot>) => Promise<void>;
}) {
  const { snapshot } = useAppState();
  const initialLook = useMemo(() => botLook(bot), [bot]);

  const [draftName, setDraftName] = useState(bot.name);
  const [draftTitle, setDraftTitle] = useState(bot.title);
  const [draftShape, setDraftShape] = useState<string>(initialLook.shape);
  const [draftColor, setDraftColor] = useState<string>(bot.avatarColor ?? initialLook.color);
  const [motionKey, setMotionKey] = useState(0);
  const [saving, setSaving] = useState(false);

  const nameConflict = useMemo(
    () => checkNameConflict(draftName, snapshot, bot.id),
    [draftName, snapshot, bot.id],
  );

  // Reset draft strictly when modal opens or target bot changes
  useEffect(() => {
    if (!open) return;
    const look = botLook(bot);
    setDraftName(bot.name);
    setDraftTitle(bot.title);
    setDraftShape(look.shape);
    setDraftColor(bot.avatarColor ?? look.color);
    setMotionKey((k) => k + 1);
    setSaving(false);
    // Intentionally reset only on open / bot.id transition so draft stays 100% isolated while editing
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, bot.id]);

  const handleRandomizeAppearance = () => {
    const nextShape = pickRandomExcept(GROK_PICKABLE_SHAPES, draftShape as (typeof GROK_PICKABLE_SHAPES)[number]);
    const nextColor = pickRandomExcept(AVATAR_COLORS, draftColor);
    setDraftShape(nextShape);
    setDraftColor(nextColor);
    setMotionKey((k) => k + 1);
  };

  const handleRandomizeName = () => {
    const picked = pickUniqueBotName(snapshot, bot.id, draftName);
    setDraftName(picked);
  };

  const handleConfirmSave = async () => {
    if (saving || nameConflict) return;
    setSaving(true);
    try {
      await onSave({
        name: draftName.trim() || bot.name,
        title: draftTitle.trim() || bot.title,
        avatarUrl: null,
        avatarShape: draftShape,
        avatarColor: draftColor,
        avatarCrop: "mascot",
        mascotExpression: "idle",
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const previewBot = useMemo(
    () => ({
      id: bot.id,
      name: draftName.trim() || bot.name,
      avatarUrl: null,
      avatarShape: draftShape,
      avatarColor: draftColor,
      avatarCrop: "mascot" as const,
      mascotExpression: "idle" as const,
    }),
    [bot.id, bot.name, draftName, draftShape, draftColor],
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="自定义形象与名称"
      subtitle="在点击「确定保存」之前，通讯录与聊天中的原有名字、颜色与形态均保持不变。"
      widthClass="max-w-[600px]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            取消
          </Button>
          <Button
            variant="primary"
            disabled={saving || !draftName.trim() || Boolean(nameConflict)}
            onClick={() => void handleConfirmSave()}
          >
            {saving ? "保存中…" : "确定保存"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Top Live 64px Preview + Magic Randomize Actions */}
        <div
          className="flex flex-wrap items-center justify-between gap-4 rounded-[14px] p-4"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex min-w-0 items-center gap-4">
            <div
              className="flex h-[76px] w-[76px] shrink-0 items-center justify-center rounded-[18px]"
              style={{
                background: "var(--bg-card)",
                border: "0.5px solid var(--edge-hairline)",
                boxShadow: "var(--shadow-xs)",
              }}
            >
              <BotAvatar
                bot={previewBot}
                size={64}
                state="idle"
                motion="customize"
                motionKey={motionKey}
                followPointer
              />
            </div>
            <div className="min-w-0">
              <div className="truncate" style={{ fontSize: 16.5, fontWeight: 550, color: "var(--ink-primary)" }}>
                {draftName.trim() || bot.name}
              </div>
              <div className="mt-0.5 truncate" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                {draftTitle.trim() || bot.title || "AI 成员"} · {SHAPE_LABELS[draftShape] ?? draftShape}
              </div>
              <div className="mt-1" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                草稿预览中 · 原名「{bot.name}」
              </div>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" onClick={handleRandomizeAppearance}>
              <Dices size={13.5} />
              随机形象
            </Button>
            <Button size="sm" variant="secondary" onClick={handleRandomizeName}>
              <Sparkles size={13.5} />
              随机名字
            </Button>
          </div>
        </div>

        {/* Name & Title Inputs */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span style={{ fontSize: 12, fontWeight: 550, color: "var(--ink-secondary)" }}>Bot 名字</span>
            <input
              type="text"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              placeholder="输入名字或点上方随机名字…"
              className="tp-input"
              style={
                nameConflict
                  ? { borderColor: "var(--status-danger, #dc2626)" }
                  : undefined
              }
            />
            {nameConflict ? (
              <span
                className="flex items-center gap-1 pt-0.5"
                style={{ fontSize: 11.5, color: "var(--status-danger, #dc2626)" }}
              >
                <AlertCircle size={12} className="shrink-0" />
                <span>与{nameConflict}重名，请换一个名字</span>
              </span>
            ) : null}
          </label>
          <label className="flex flex-col gap-1">
            <span style={{ fontSize: 12, fontWeight: 550, color: "var(--ink-secondary)" }}>角色职责头衔</span>
            <input
              type="text"
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              placeholder="例如：架构师 / 财务审计 / 产品助理"
              className="tp-input"
            />
          </label>
        </div>

        {/* Color Swatches */}
        <div className="flex flex-col gap-2">
          <span style={{ fontSize: 12, fontWeight: 550, color: "var(--ink-secondary)" }}>角色识别色</span>
          <div className="flex flex-wrap items-center gap-2">
            {AVATAR_COLORS.map((cId) => {
              const active = draftColor === cId;
              const hex = botInk(cId);
              return (
                <button
                  key={cId}
                  type="button"
                  title={cId}
                  aria-label={`颜色 ${cId}`}
                  onClick={() => {
                    setDraftColor(cId);
                    setMotionKey((k) => k + 1);
                  }}
                  className="tp-press flex items-center justify-center transition-transform"
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: "50%",
                    background: hex,
                    border: active ? "2px solid var(--ink-primary)" : "1px solid var(--edge-hairline)",
                    transform: active ? "scale(1.12)" : "none",
                    color: "#ffffff",
                  }}
                >
                  {active ? <Check size={11.5} strokeWidth={2.8} /> : null}
                </button>
              );
            })}
          </div>
        </div>

        {/* Visual Shape Thumbnails */}
        <div className="flex flex-col gap-2">
          <span style={{ fontSize: 12, fontWeight: 550, color: "var(--ink-secondary)" }}>形态轮廓</span>
          <div className="grid max-h-[210px] grid-cols-6 gap-2 overflow-y-auto pr-1 sm:grid-cols-8">
            {GROK_PICKABLE_SHAPES.map((shape) => {
              const active = draftShape === shape;
              const shapeLabel = SHAPE_LABELS[shape] ?? shape;
              return (
                <button
                  key={shape}
                  type="button"
                  title={shapeLabel}
                  aria-label={shapeLabel}
                  onClick={() => {
                    setDraftShape(shape);
                    setMotionKey((k) => k + 1);
                  }}
                  className="tp-press flex h-[48px] w-full items-center justify-center rounded-[12px] transition-all"
                  style={{
                    background: active ? "var(--bg-subtle)" : "var(--bg-card)",
                    border: active
                      ? "1.5px solid var(--ink-primary)"
                      : "0.5px solid var(--edge-hairline)",
                    boxShadow: active ? "var(--shadow-xs)" : "none",
                  }}
                >
                  <BotAvatar
                    bot={{
                      id: `shape_preview_${shape}`,
                      name: shapeLabel,
                      avatarUrl: null,
                      avatarShape: shape,
                      avatarColor: draftColor,
                      avatarCrop: "mascot",
                      mascotExpression: "idle",
                    }}
                    size={32}
                    state="idle"
                  />
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </Modal>
  );
}
