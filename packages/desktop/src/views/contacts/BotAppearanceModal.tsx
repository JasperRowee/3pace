import {
  encodeLivingAvatarSpec,
  parseLivingAvatarSpec,
  type Bot,
  type BotAvatarCrop,
  type MausState,
} from "@3pace/shared";
import { BotAvatar, Button, LivingAvatarEditor, Modal } from "@3pace/ui";
import { AlertCircle, Camera, Image as ImageIcon, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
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

type AppearanceTab = "living" | "photo";
type PhotoCrop = Exclude<BotAvatarCrop, "mascot">;

const PHOTO_CROP_OPTIONS: ReadonlyArray<{ id: PhotoCrop; label: string }> = [
  { id: "circle", label: "圆形" },
  { id: "rounded", label: "圆角" },
  { id: "square", label: "方形" },
];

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

    const webp = canvas.toDataURL("image/webp", 0.84);
    if (webp.startsWith("data:image/webp")) {
      return webp;
    }
    return canvas.toDataURL("image/jpeg", 0.84);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function hasCustomPhoto(bot: Bot): boolean {
  return Boolean(bot.avatarUrl && bot.avatarCrop && bot.avatarCrop !== "mascot");
}

function initialPhotoCrop(bot: Bot): PhotoCrop {
  if (bot.avatarCrop === "circle" || bot.avatarCrop === "rounded" || bot.avatarCrop === "square") {
    return bot.avatarCrop;
  }
  return "rounded";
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
  const initialSpec = useMemo(
    () => parseLivingAvatarSpec(bot.avatarShape, bot.avatarColor, bot.id),
    [bot.avatarShape, bot.avatarColor, bot.id],
  );

  const [activeTab, setActiveTab] = useState<AppearanceTab>(() =>
    hasCustomPhoto(bot) ? "photo" : "living",
  );
  const [draftName, setDraftName] = useState(bot.name);
  const [draftTitle, setDraftTitle] = useState(bot.title);
  const [draftShape, setDraftShape] = useState<string>(() =>
    encodeLivingAvatarSpec({
      shape: initialSpec.shape,
      pattern: initialSpec.pattern,
      glasses: initialSpec.glasses,
    }),
  );
  const [draftColor, setDraftColor] = useState<string>(initialSpec.paletteId);
  const [draftAvatarUrl, setDraftAvatarUrl] = useState<string | null>(bot.avatarUrl ?? null);
  const [draftCrop, setDraftCrop] = useState<PhotoCrop>(() => initialPhotoCrop(bot));
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const photoInputRef = useRef<HTMLInputElement | null>(null);

  const nameConflict = useMemo(
    () => checkNameConflict(draftName, snapshot, bot.id),
    [draftName, snapshot, bot.id],
  );

  // Reset draft strictly when modal opens or target bot changes
  useEffect(() => {
    if (!open) return;
    const spec = parseLivingAvatarSpec(bot.avatarShape, bot.avatarColor, bot.id);
    setActiveTab(hasCustomPhoto(bot) ? "photo" : "living");
    setDraftName(bot.name);
    setDraftTitle(bot.title);
    setDraftShape(
      encodeLivingAvatarSpec({
        shape: spec.shape,
        pattern: spec.pattern,
        glasses: spec.glasses,
      }),
    );
    setDraftColor(spec.paletteId);
    setDraftAvatarUrl(bot.avatarUrl ?? null);
    setDraftCrop(initialPhotoCrop(bot));
    setPhotoError(null);
    setSaving(false);
    // Intentionally reset only on open / bot.id transition so draft stays 100% isolated while editing
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, bot.id]);

  const handleRandomizeName = () => {
    const picked = pickUniqueBotName(snapshot, bot.id, draftName);
    setDraftName(picked);
  };

  const handlePhotoPicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setPhotoError(null);
    try {
      const resized = await resizeAvatarFile(file, 256);
      setDraftAvatarUrl(resized);
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : "图片处理失败，请换一张重试");
    }
  };

  const handleConfirmSave = async () => {
    if (saving || nameConflict) return;
    setSaving(true);
    try {
      const usePhoto = activeTab === "photo" && Boolean(draftAvatarUrl);
      await onSave({
        name: draftName.trim() || bot.name,
        title: draftTitle.trim() || bot.title,
        avatarUrl: usePhoto ? draftAvatarUrl : null,
        avatarShape: draftShape,
        avatarColor: draftColor,
        avatarCrop: usePhoto ? draftCrop : "mascot",
        mascotExpression: "idle",
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const photoPreviewBot = useMemo(
    () => ({
      id: bot.id,
      name: draftName.trim() || bot.name,
      avatarUrl: draftAvatarUrl,
      avatarShape: draftShape,
      avatarColor: draftColor,
      avatarCrop: draftAvatarUrl ? draftCrop : ("mascot" as const),
      mascotExpression: "idle" as const,
    }),
    [bot.id, bot.name, draftName, draftAvatarUrl, draftShape, draftColor, draftCrop],
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="自定义形象与名称"
      subtitle="在点击「确定保存」之前，通讯录与聊天中的原有名字、颜色与形态均保持不变。"
      widthClass="max-w-[640px]"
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
        {/* Name & Title Inputs */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <span style={{ fontSize: 12, fontWeight: 550, color: "var(--ink-secondary)" }}>Bot 名字</span>
              <button
                type="button"
                onClick={handleRandomizeName}
                className="tp-press inline-flex cursor-pointer items-center gap-1 rounded-[7px] border-0 bg-transparent px-1.5 py-0.5 text-[11px] font-medium text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
              >
                <Sparkles size={11.5} />
                <span>随机名字</span>
              </button>
            </div>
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

        {/* 2-Tab Switch: 活色块形象 | 自定义照片 */}
        <div
          role="tablist"
          aria-label="形象类型"
          className="grid grid-cols-2 gap-1 rounded-[11px] p-1"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          {(
            [
              { id: "living", label: "活色块形象" },
              { id: "photo", label: "自定义照片" },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className="tp-press cursor-pointer rounded-[8px] border-0 py-1.5 text-[12.5px] transition-all"
                style={{
                  background: active ? "var(--bg-canvas)" : "transparent",
                  color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                  fontWeight: active ? 600 : 500,
                  boxShadow: active ? "var(--shadow-xs)" : "none",
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {activeTab === "living" ? (
          <LivingAvatarEditor
            seed={bot.id}
            name={draftName.trim() || bot.name}
            shape={draftShape}
            color={draftColor}
            onChangeShape={setDraftShape}
            onChangeColor={setDraftColor}
          />
        ) : (
          <div
            className="flex flex-col items-center gap-4 rounded-[16px] p-5"
            style={{
              background: "var(--bg-panel, var(--bg-subtle))",
              border: "1px solid var(--edge-hairline)",
            }}
          >
            <div
              className="flex h-[128px] w-[128px] items-center justify-center rounded-[22px]"
              style={{
                background: "var(--bg-canvas)",
                border: "1px solid var(--edge-hairline)",
                boxShadow: "var(--shadow-xs)",
              }}
            >
              {draftAvatarUrl ? (
                <BotAvatar bot={photoPreviewBot} size={108} title={null} />
              ) : (
                <div className="flex flex-col items-center gap-1.5 text-[var(--ink-muted)]">
                  <ImageIcon size={28} strokeWidth={1.6} />
                  <span style={{ fontSize: 11.5 }}>未上传照片</span>
                </div>
              )}
            </div>

            <input
              ref={photoInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => void handlePhotoPicked(e)}
            />

            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button size="sm" variant="secondary" onClick={() => photoInputRef.current?.click()}>
                <Camera size={13.5} />
                <span>{draftAvatarUrl ? "更换照片" : "上传照片"}</span>
              </Button>
              {draftAvatarUrl ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setDraftAvatarUrl(null);
                    setPhotoError(null);
                  }}
                >
                  <Trash2 size={13.5} />
                  <span>移除照片</span>
                </Button>
              ) : null}
            </div>

            {draftAvatarUrl ? (
              <div className="flex items-center gap-2">
                <span style={{ fontSize: 12, color: "var(--ink-secondary)", fontWeight: 550 }}>裁切形状</span>
                <div
                  className="inline-flex items-center gap-1 rounded-[9px] p-0.5"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {PHOTO_CROP_OPTIONS.map((opt) => {
                    const active = draftCrop === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setDraftCrop(opt.id)}
                        className="tp-press cursor-pointer rounded-[7px] border-0 px-2.5 py-1 text-[11.5px] transition-all"
                        style={{
                          background: active ? "var(--bg-canvas)" : "transparent",
                          color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                          fontWeight: active ? 600 : 500,
                          boxShadow: active ? "var(--shadow-xs)" : "none",
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <p className="text-center" style={{ fontSize: 12, color: "var(--ink-tertiary)", lineHeight: 1.55 }}>
                上传本地图片作为 Bot 头像，自动居中裁切压缩。不上传照片时将自动使用「活色块形象」。
              </p>
            )}

            {photoError ? (
              <div
                className="flex items-center gap-1.5 text-[12px]"
                style={{ color: "var(--status-danger, #dc2626)" }}
              >
                <AlertCircle size={13} className="shrink-0" />
                <span>{photoError}</span>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </Modal>
  );
}
