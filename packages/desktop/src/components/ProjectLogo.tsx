import type { Project } from "@3pace/shared";
import { Button, Modal, SegmentedControl } from "@3pace/ui";
import {
  BarChart3,
  BookOpen,
  Boxes,
  Briefcase,
  Check,
  Code2,
  Compass,
  Cpu,
  Database,
  Flame,
  FlaskConical,
  FolderKanban,
  Globe,
  ImagePlus,
  Layers,
  type LucideIcon,
  Palette,
  Rocket,
  Shield,
  Sparkles,
  Target,
  Terminal,
  Trash2,
  Zap,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

export const PROJECT_LOGO_ICONS: ReadonlyArray<{ id: string; label: string; Icon: LucideIcon }> = [
  { id: "folder-kanban", label: "项目板", Icon: FolderKanban },
  { id: "briefcase", label: "业务", Icon: Briefcase },
  { id: "rocket", label: "发布", Icon: Rocket },
  { id: "code", label: "代码", Icon: Code2 },
  { id: "terminal", label: "终端", Icon: Terminal },
  { id: "sparkles", label: "AI", Icon: Sparkles },
  { id: "layers", label: "架构", Icon: Layers },
  { id: "cpu", label: "算力", Icon: Cpu },
  { id: "globe", label: "全球", Icon: Globe },
  { id: "compass", label: "探索", Icon: Compass },
  { id: "database", label: "数据", Icon: Database },
  { id: "palette", label: "设计", Icon: Palette },
  { id: "book-open", label: "知识", Icon: BookOpen },
  { id: "target", label: "目标", Icon: Target },
  { id: "zap", label: "效率", Icon: Zap },
  { id: "shield", label: "安全", Icon: Shield },
  { id: "flask", label: "实验", Icon: FlaskConical },
  { id: "bar-chart", label: "分析", Icon: BarChart3 },
  { id: "boxes", label: "模块", Icon: Boxes },
  { id: "flame", label: "核心", Icon: Flame },
];

export const PROJECT_LOGO_COLORS: ReadonlyArray<{ id: string; label: string; value: string | null }> = [
  { id: "default", label: "默认", value: null },
  { id: "charcoal", label: "炭黑", value: "#18181B" },
  { id: "blue", label: "钴蓝", value: "#2563EB" },
  { id: "sky", label: "天蓝", value: "#0284C7" },
  { id: "emerald", label: "翠绿", value: "#059669" },
  { id: "teal", label: "青绿", value: "#0D9488" },
  { id: "amber", label: "琥珀", value: "#D97706" },
  { id: "orange", label: "橘橙", value: "#EA580C" },
  { id: "red", label: "朱红", value: "#DC2626" },
  { id: "violet", label: "紫罗兰", value: "#7C3AED" },
  { id: "rose", label: "玫红", value: "#E11D48" },
];

const ICON_MAP = new Map<string, LucideIcon>(PROJECT_LOGO_ICONS.map((item) => [item.id, item.Icon]));

export function ProjectLogo({
  project,
  size = 36,
  className = "",
}: {
  project: Pick<Project, "name" | "avatarUrl" | "avatarIcon" | "avatarColor">;
  size?: number;
  className?: string;
}) {
  const radius = Math.max(5, Math.round(size * 0.28));
  const iconSize = Math.max(12, Math.round(size * 0.46));
  const Icon = (project.avatarIcon && ICON_MAP.get(project.avatarIcon)) || FolderKanban;
  const accent = project.avatarColor?.trim() || null;

  if (project.avatarUrl) {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center overflow-hidden ${className}`}
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <img
          src={project.avatarUrl}
          alt={project.name}
          className="h-full w-full object-cover"
          draggable={false}
        />
      </span>
    );
  }

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: accent
          ? `color-mix(in srgb, ${accent} 13%, var(--bg-elevated))`
          : "var(--bg-elevated)",
        border: accent
          ? `0.5px solid color-mix(in srgb, ${accent} 28%, var(--edge-hairline))`
          : "0.5px solid var(--edge-hairline)",
        color: accent ?? "var(--ink-primary)",
      }}
    >
      <Icon size={iconSize} strokeWidth={1.7} />
    </span>
  );
}

function resizeImageFileToDataUrl(file: File, maxDim = 256): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const rawUrl = typeof reader.result === "string" ? reader.result : "";
      if (!rawUrl) {
        reject(new Error("图片数据为空"));
        return;
      }
      const img = new Image();
      img.onerror = () => resolve(rawUrl);
      img.onload = () => {
        try {
          const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            resolve(rawUrl);
            return;
          }
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL("image/png"));
        } catch {
          resolve(rawUrl);
        }
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

export function ProjectLogoModal({
  open,
  project,
  onClose,
  onSave,
}: {
  open: boolean;
  project: Project;
  onClose: () => void;
  onSave: (patch: { avatarUrl: string | null; avatarIcon: string | null; avatarColor: string | null }) => Promise<void>;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [mode, setMode] = useState<"icon" | "image">(project.avatarUrl ? "image" : "icon");
  const [draftIcon, setDraftIcon] = useState<string>(project.avatarIcon || "folder-kanban");
  const [draftColor, setDraftColor] = useState<string | null>(project.avatarColor ?? null);
  const [draftUrl, setDraftUrl] = useState<string | null>(project.avatarUrl ?? null);
  const [saving, setSaving] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setMode(project.avatarUrl ? "image" : "icon");
    setDraftIcon(project.avatarIcon || "folder-kanban");
    setDraftColor(project.avatarColor ?? null);
    setDraftUrl(project.avatarUrl ?? null);
    setSaving(false);
    setUploadError(null);
  }, [open, project.id, project.avatarUrl, project.avatarIcon, project.avatarColor]);

  const previewProject = {
    name: project.name,
    avatarUrl: mode === "image" ? draftUrl : null,
    avatarIcon: draftIcon,
    avatarColor: draftColor,
  };

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setUploadError("请选择 PNG、JPG、WebP 或 SVG 图片文件");
      return;
    }
    setUploadError(null);
    try {
      const dataUrl = await resizeImageFileToDataUrl(file, 256);
      setDraftUrl(dataUrl);
      setMode("image");
    } catch {
      setUploadError("图片读取失败，请重试");
    }
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await onSave({
        avatarUrl: mode === "image" ? draftUrl : null,
        avatarIcon: draftIcon,
        avatarColor: draftColor,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="编辑项目标识"
      subtitle={`自定义「${project.name}」的图标配色或上传本地 Logo 图片`}
      footer={
        <>
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" disabled={saving} onClick={() => void handleSave()}>
            {saving ? "保存中…" : "保存"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Live Preview Row */}
        <div
          className="flex items-center justify-between gap-3 rounded-[12px] px-3.5 py-3"
          style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex min-w-0 items-center gap-3">
            <ProjectLogo project={previewProject} size={44} />
            <div className="min-w-0">
              <div className="truncate" style={{ fontSize: 14, fontWeight: 600, color: "var(--ink-primary)" }}>
                {project.name}
              </div>
              <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                将同步显示在通讯录与文档侧栏
              </div>
            </div>
          </div>

          <SegmentedControl
            size="sm"
            value={mode}
            onChange={setMode}
            options={[
              { value: "icon", label: "图标" },
              { value: "image", label: "图片" },
            ]}
          />
        </div>

        {mode === "icon" ? (
          <>
            {/* Accent Color Picker */}
            <div className="flex flex-col gap-2">
              <span style={{ fontSize: 12, fontWeight: 550, color: "var(--ink-secondary)" }}>主题色</span>
              <div className="flex flex-wrap items-center gap-2">
                {PROJECT_LOGO_COLORS.map((c) => {
                  const active = (draftColor ?? null) === c.value;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      title={c.label}
                      onClick={() => setDraftColor(c.value)}
                      className="tp-press flex h-7 w-7 items-center justify-center rounded-full transition-transform hover:scale-105"
                      style={{
                        background: c.value ?? "var(--bg-elevated)",
                        border: active
                          ? "2px solid var(--ink-primary)"
                          : c.value
                            ? "0.5px solid rgba(0,0,0,0.12)"
                            : "0.5px solid var(--edge-strong)",
                        boxShadow: active ? "0 0 0 2px var(--bg-card)" : undefined,
                      }}
                    >
                      {active ? (
                        <Check size={13} strokeWidth={2.5} color={c.value ? "#FFFFFF" : "var(--ink-primary)"} />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Lucide Icon Grid */}
            <div className="flex flex-col gap-2">
              <span style={{ fontSize: 12, fontWeight: 550, color: "var(--ink-secondary)" }}>选择图标</span>
              <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-10">
                {PROJECT_LOGO_ICONS.map(({ id, label, Icon }) => {
                  const active = draftIcon === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      title={label}
                      onClick={() => setDraftIcon(id)}
                      className="tp-press flex h-9 w-full items-center justify-center rounded-[9px] transition-colors"
                      style={{
                        background: active
                          ? draftColor
                            ? `color-mix(in srgb, ${draftColor} 15%, var(--bg-elevated))`
                            : "var(--bg-raised)"
                          : "var(--bg-subtle)",
                        border: active
                          ? `1px solid ${draftColor ?? "var(--edge-strong)"}`
                          : "0.5px solid transparent",
                        color: active ? (draftColor ?? "var(--ink-primary)") : "var(--ink-secondary)",
                      }}
                    >
                      <Icon size={16} strokeWidth={1.7} />
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <div className="flex flex-col gap-3">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                void handleFileChange(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <div
              className="flex flex-col items-center justify-center gap-2.5 rounded-[12px] px-4 py-6 text-center"
              style={{
                background: "var(--bg-subtle)",
                border: "1px dashed var(--edge-strong)",
              }}
            >
              {draftUrl ? (
                <img
                  src={draftUrl}
                  alt={project.name}
                  className="h-16 w-16 rounded-[16px] object-cover"
                  style={{ border: "0.5px solid var(--edge-hairline)" }}
                />
              ) : (
                <div
                  className="flex h-12 w-12 items-center justify-center rounded-[12px]"
                  style={{ background: "var(--bg-elevated)", color: "var(--ink-tertiary)" }}
                >
                  <ImagePlus size={20} strokeWidth={1.6} />
                </div>
              )}
              <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                {draftUrl ? "已选择本地图片，保存后立即生效" : "上传正方形图片作为项目 Logo（支持 PNG / JPG / WebP）"}
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="secondary" onClick={() => fileInputRef.current?.click()}>
                  <ImagePlus size={13.5} /> {draftUrl ? "更换图片" : "选择本地图片"}
                </Button>
                {draftUrl ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setDraftUrl(null);
                      setMode("icon");
                    }}
                  >
                    <Trash2 size={13} /> 清除图片
                  </Button>
                ) : null}
              </div>
              {uploadError ? (
                <div style={{ fontSize: 11.5, color: "var(--status-danger, #dc2626)" }}>{uploadError}</div>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
