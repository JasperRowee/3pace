/**
 * Asset-Library-First Media Studio hub: serene gallery aggregating project timeline assets, director storyboard
 * renders, and workspace image docs. Clicking an image opens the inline ImageEditor; clicking a video jumps
 * straight into the multitrack cut workspace; AI creation entries generate images/videos directly into the hub.
 */
import { hostedImageDocMime, type DocItem, type MediaAsset } from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  ArrowLeft,
  AudioLines,
  Clapperboard,
  Film,
  Image as ImageIcon,
  Loader2,
  Scissors,
  Search,
  Sparkles,
  Upload,
  Video,
  Wand2,
  X,
} from "lucide-react";
import { lazy, Suspense, useMemo, useRef, useState } from "react";
import { desktopApi } from "../../../lib/api.ts";
import { useAppState } from "../../../state/AppStateContext.tsx";
import { mediaApi } from "./mediaApi.ts";
import { formatShort } from "./timelineGeometry.ts";
import { useMediaProject } from "./useMediaProject.ts";

const LazyImageEditor = lazy(() => import("../design/ImageEditor.tsx").then((m) => ({ default: m.ImageEditor })));

function editableImageOfDoc(doc: { kind: string; fileAttachmentId?: string | null; fileMime?: string | null; fileName?: string | null; title?: string }) {
  const mime = hostedImageDocMime(doc);
  if (!mime || !doc.fileAttachmentId) return null;
  return { attachmentId: doc.fileAttachmentId, mime, name: doc.fileName || doc.title || "image" };
}

function attachmentSrc(attachmentId: string, name?: string): string {
  const tail = name ? `/${encodeURIComponent(name)}` : "";
  return `${API_ORIGIN}/api/attachments/${encodeURIComponent(attachmentId)}${tail}`;
}

export type AssetFilter = "all" | "image" | "video" | "audio";
type AiCreateKind = "image" | "video";

export interface HubAssetItem {
  id: string;
  category: "image" | "video" | "audio";
  name: string;
  src: string;
  durationMs?: number;
  isAi: boolean;
  sourceLabel: string;
  /** Real workspace DocItem when backed by a file doc, or synthesized for inline ImageEditor */
  imageDoc?: DocItem | null;
  rawAsset?: MediaAsset;
}

const API_ORIGIN = typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";
const MAX_BASE64_UPLOAD = 256 * 1024 * 1024;
const ATTACHMENT_ID_RE = /\/api\/attachments\/([^/?#]+)/i;

function resolveMediaSrc(src: string): string {
  if (!src) return "";
  if (src.startsWith("data:") || src.startsWith("http://") || src.startsWith("https://") || src.startsWith("blob:")) return src;
  return `${API_ORIGIN}${src.startsWith("/") ? src : `/${src}`}`;
}

function inferImageMime(name: string): string | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp") return "image/webp";
  if (ext === "gif") return "image/gif";
  if (ext === "bmp") return "image/bmp";
  if (ext === "avif") return "image/avif";
  return null;
}

function extractAttachmentId(src: string): string | null {
  const m = ATTACHMENT_ID_RE.exec(src);
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}

function buildSyntheticImageDoc(parentDoc: DocItem, asset: MediaAsset, attachmentId: string): DocItem | null {
  const fileMime = inferImageMime(asset.name) ?? inferImageMime(asset.src) ?? "image/png";
  const candidate: DocItem = {
    ...parentDoc,
    id: `media-asset:${asset.id}`,
    title: asset.name,
    kind: "file",
    // Non-empty non-design JSON keeps imageLayersWritable() false so inline editing never mutates the parent media doc
    content: "{}",
    fileAttachmentId: attachmentId,
    fileMime,
    fileName: asset.name,
  };
  return editableImageOfDoc(candidate) ? candidate : null;
}

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result ?? "");
      resolve(s.includes(",") ? s.slice(s.indexOf(",") + 1) : s);
    };
    r.onerror = () => reject(r.error ?? new Error("read failed"));
    r.readAsDataURL(file);
  });
}

function parseDataUrl(url: string): { mime: string; base64: string } | null {
  const m = /^data:([^;,]+);base64,(.+)$/s.exec(url);
  if (m) return { mime: m[1]!, base64: m[2]! };
  const utf8 = /^data:([^;,]+)(?:;charset=[^,]+)?,(.+)$/s.exec(url);
  if (utf8) {
    try {
      const decoded = decodeURIComponent(utf8[2]!);
      return { mime: utf8[1]!, base64: btoa(unescape(encodeURIComponent(decoded))) };
    } catch {
      return null;
    }
  }
  return null;
}

function probeLocal(file: File): Promise<{ durationMs?: number; hasVideo?: boolean; hasAudio?: boolean }> {
  if (file.type.startsWith("image/") || typeof URL.createObjectURL !== "function") return Promise.resolve({});
  return new Promise((resolve) => {
    const isVideo = file.type.startsWith("video/");
    const el = document.createElement(isVideo ? "video" : "audio");
    const url = URL.createObjectURL(file);
    const done = (v: { durationMs?: number; hasVideo?: boolean; hasAudio?: boolean }) => {
      URL.revokeObjectURL(url);
      resolve(v);
    };
    const t = setTimeout(() => done({}), 5000);
    el.preload = "metadata";
    el.onloadedmetadata = () => {
      clearTimeout(t);
      const d = Number.isFinite(el.duration) ? Math.round(el.duration * 1000) : undefined;
      done({ durationMs: d, hasVideo: isVideo && (el as HTMLVideoElement).videoWidth > 0, hasAudio: true });
    };
    el.onerror = () => {
      clearTimeout(t);
      done({});
    };
    el.src = url;
  });
}

const FILTER_TABS: Array<{ id: AssetFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "image", label: "图片" },
  { id: "video", label: "视频" },
  { id: "audio", label: "音频" },
];

const CATEGORY_BADGE: Record<HubAssetItem["category"], string> = {
  image: "图片",
  video: "视频",
  audio: "音频",
};

export function MediaAssetHub({
  doc,
  readOnly,
  onSwitchMode,
}: {
  doc: DocItem;
  readOnly: boolean;
  onSwitchMode: (mode: "assets" | "cut" | "director") => void;
}) {
  const app = useAppState();
  const { project, adopt, flush } = useMediaProject(doc, readOnly);
  const [filter, setFilter] = useState<AssetFilter>("all");
  const [query, setQuery] = useState("");
  const [importing, setImporting] = useState(false);
  const [aiMode, setAiMode] = useState<AiCreateKind | null>(null);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiAspect, setAiAspect] = useState<"16:9" | "1:1" | "9:16">("16:9");
  const [aiDuration, setAiDuration] = useState<4 | 8>(4);
  const [generating, setGenerating] = useState(false);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; text: string; showDirectorLink?: boolean } | null>(null);
  const [editingImage, setEditingImage] = useState<HubAssetItem | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const items = useMemo<HubAssetItem[]>(() => {
    const docs = app.snapshot?.docs ?? [];
    const docByAttachment = new Map<string, DocItem>();
    for (const d of docs) {
      if (d.fileAttachmentId && editableImageOfDoc(d)) {
        docByAttachment.set(d.fileAttachmentId, d);
      }
    }

    const seenAttachments = new Set<string>();
    const seenUrls = new Set<string>();
    const result: HubAssetItem[] = [];

    // 1. Project timeline assets
    for (const asset of project.timeline.assets) {
      const attId = extractAttachmentId(asset.src);
      if (attId) seenAttachments.add(attId);
      seenUrls.add(asset.src);

      const category: HubAssetItem["category"] =
        asset.kind === "image" ? "image" : asset.kind === "audio" || asset.kind === "tts" ? "audio" : "video";
      const isAi = asset.kind === "render" || asset.kind === "tts" || /ai[-_]|生成/i.test(asset.name);
      const matchedDoc = attId ? docByAttachment.get(attId) ?? null : null;
      const imageDoc =
        category === "image"
          ? matchedDoc ?? (attId ? buildSyntheticImageDoc(doc, asset, attId) : null)
          : null;

      result.push({
        id: `asset:${asset.id}`,
        category,
        name: asset.name,
        src: resolveMediaSrc(asset.src),
        durationMs: category === "image" ? undefined : asset.durationMs,
        isAi,
        sourceLabel: asset.kind === "render" ? "导演出片" : asset.kind === "tts" ? "AI 配音" : "工程素材",
        imageDoc,
        rawAsset: asset,
      });
    }

    // 2. Director rendered video (if not already in timeline assets)
    if (project.renderedVideo?.url && !seenUrls.has(project.renderedVideo.url)) {
      seenUrls.add(project.renderedVideo.url);
      result.push({
        id: `render:${project.renderedVideo.url}`,
        category: "video",
        name: project.renderedVideo.filename || `${project.title || "导演出片"}.mp4`,
        src: resolveMediaSrc(project.renderedVideo.url),
        durationMs: project.renderedVideo.durationSec ? Math.round(project.renderedVideo.durationSec * 1000) : undefined,
        isAi: true,
        sourceLabel: "导演出片",
      });
    }

    // 3. Director storyboard scene frames
    for (const scene of project.scenes) {
      const url = typeof scene.assetUrl === "string" ? scene.assetUrl.trim() : "";
      if (!url || seenUrls.has(url)) continue;
      seenUrls.add(url);
      const attId = extractAttachmentId(url);
      if (attId) seenAttachments.add(attId);
      const matchedDoc = attId ? docByAttachment.get(attId) ?? null : null;
      result.push({
        id: `scene:${scene.id}`,
        category: "image",
        name: scene.title?.trim() || `分镜 ${scene.id}`,
        src: resolveMediaSrc(url),
        isAi: true,
        sourceLabel: "AI 分镜",
        imageDoc: matchedDoc,
      });
    }

    // 4. Workspace / same-project image DocItems
    for (const d of docs) {
      if (d.id === doc.id) continue;
      const img = editableImageOfDoc(d);
      if (!img) continue;
      if (doc.projectId && d.projectId && d.projectId !== doc.projectId) continue;
      if (!doc.projectId && doc.parentId && d.parentId !== doc.parentId) continue;
      if (seenAttachments.has(img.attachmentId)) continue;
      seenAttachments.add(img.attachmentId);
      result.push({
        id: `doc:${d.id}`,
        category: "image",
        name: d.title || img.name,
        src: attachmentSrc(img.attachmentId, img.name),
        isAi: false,
        sourceLabel: "文档图片",
        imageDoc: d,
      });
    }

    return result;
  }, [app.snapshot?.docs, doc, project.renderedVideo, project.scenes, project.timeline.assets, project.title]);

  const counts = useMemo(
    () => ({
      all: items.length,
      image: items.filter((i) => i.category === "image").length,
      video: items.filter((i) => i.category === "video").length,
      audio: items.filter((i) => i.category === "audio").length,
    }),
    [items],
  );

  const visibleItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (filter !== "all" && item.category !== filter) return false;
      if (q && !item.name.toLowerCase().includes(q) && !item.sourceLabel.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [filter, items, query]);

  const handleUpload = async (files: FileList) => {
    if (readOnly || files.length === 0) return;
    const saved = await flush();
    if (!saved.ok) {
      setNotice({ tone: "error", text: saved.error });
      return;
    }
    setImporting(true);
    setNotice(null);
    let added = 0;
    try {
      for (const file of Array.from(files)) {
        const electronPath = typeof window !== "undefined" ? window.threePace?.getPathForFile?.(file) : undefined;
        const mimeType = file.type || "application/octet-stream";
        let att = electronPath
          ? await desktopApi.uploadAttachment({ name: file.name, mimeType, sizeBytes: file.size, sourcePath: electronPath, docId: doc.id })
          : null;
        if (!att) {
          if (file.size > MAX_BASE64_UPLOAD) {
            setNotice({ tone: "error", text: `「${file.name}」过大，请在桌面版中导入` });
            continue;
          }
          att = await desktopApi.uploadAttachment({
            name: file.name,
            mimeType,
            sizeBytes: file.size,
            dataBase64: await readAsBase64(file),
            docId: doc.id,
          });
        }
        if (!att?.url) {
          setNotice({ tone: "error", text: `「${file.name}」上传失败` });
          continue;
        }
        const hint = await probeLocal(file);
        const r = await mediaApi.addAsset(doc.id, { src: att.url, name: file.name, place: false, ...hint });
        if (r.ok) {
          adopt(r.project);
          added += 1;
        } else {
          setNotice({ tone: "error", text: r.needsApproval ? `需要授权：${r.error}` : r.error });
        }
      }
      if (added > 0) {
        setNotice({ tone: "info", text: `已上传 ${added} 个素材到素材库` });
      }
    } finally {
      setImporting(false);
    }
  };

  const handleAiGenerate = async () => {
    const prompt = aiPrompt.trim();
    if (!prompt || !aiMode || readOnly || generating) return;
    const saved = await flush();
    if (!saved.ok) {
      setNotice({ tone: "error", text: saved.error });
      return;
    }
    setGenerating(true);
    setNotice(null);
    try {
      if (aiMode === "image") {
        let gen = await mediaApi.generate({ kind: "image", prompt, docId: doc.id, aspect: aiAspect });
        let rawUrl = gen.ok ? gen.imageUrl || gen.url || gen.imageDataUrl || gen.dataUrl : undefined;
        let provider = gen.ok ? gen.provider : undefined;

        if (!rawUrl) {
          const fallback = await mediaApi.generateFrame({ docId: doc.id, prompt, aspect: aiAspect, style: project.stylePreset || "cinematic" });
          if (fallback.ok) {
            rawUrl = fallback.imageUrl || fallback.imageDataUrl || fallback.dataUrl;
            provider = fallback.provider;
          } else {
            setNotice({ tone: "error", text: fallback.error || (gen.ok ? "AI 作图未返回图片" : gen.error) });
            return;
          }
        }

        if (!rawUrl) {
          setNotice({ tone: "error", text: "AI 作图未返回可用图片" });
          return;
        }

        let assetSrc = rawUrl;
        const baseName = `ai-${prompt.replace(/[^\w\u4e00-\u9fa5-]+/g, "_").slice(0, 20) || "image"}`;
        let assetName = `${baseName}.png`;

        if (rawUrl.startsWith("data:")) {
          const parsed = parseDataUrl(rawUrl);
          if (!parsed) {
            setNotice({ tone: "error", text: "无法解析生成的图片数据" });
            return;
          }
          const ext = parsed.mime.includes("webp") ? "webp" : parsed.mime.includes("jpeg") ? "jpg" : parsed.mime.includes("svg") ? "svg" : "png";
          assetName = `${baseName}.${ext}`;
          const att = await desktopApi.uploadAttachment({
            name: assetName,
            mimeType: parsed.mime,
            dataBase64: parsed.base64,
            docId: doc.id,
          });
          if (!att?.url) {
            setNotice({ tone: "error", text: "生成的图片保存为附件失败" });
            return;
          }
          assetSrc = att.url;
        }

        const added = await mediaApi.addAsset(doc.id, { src: assetSrc, name: assetName, place: false });
        if (added.ok) {
          adopt(added.project);
          setAiPrompt("");
          setAiMode(null);
          setNotice({ tone: "info", text: `AI 图片已保存到素材库${provider ? ` (${provider})` : ""}` });
        } else {
          setNotice({ tone: "error", text: added.error });
        }
      } else {
        const gen = await mediaApi.generate({ kind: "video", prompt, docId: doc.id, durationSec: aiDuration, aspect: aiAspect });
        if (!gen.ok) {
          setNotice({
            tone: "error",
            text: gen.status === 501 ? "当前未配置直出视频引擎，可在 AI 导演中分镜成片" : gen.error,
            showDirectorLink: true,
          });
          return;
        }
        const rawUrl = gen.videoUrl || gen.url || gen.dataUrl;
        if (!rawUrl) {
          setNotice({ tone: "error", text: "AI 视频生成未返回有效地址", showDirectorLink: true });
          return;
        }
        let assetSrc = rawUrl;
        const baseName = `ai-${prompt.replace(/[^\w\u4e00-\u9fa5-]+/g, "_").slice(0, 20) || "video"}.mp4`;
        if (rawUrl.startsWith("data:")) {
          const parsed = parseDataUrl(rawUrl);
          if (!parsed) {
            setNotice({ tone: "error", text: "无法解析生成的视频数据" });
            return;
          }
          const att = await desktopApi.uploadAttachment({
            name: baseName,
            mimeType: parsed.mime,
            dataBase64: parsed.base64,
            docId: doc.id,
          });
          if (!att?.url) {
            setNotice({ tone: "error", text: "生成的视频保存失败" });
            return;
          }
          assetSrc = att.url;
        }
        const added = await mediaApi.addAsset(doc.id, {
          src: assetSrc,
          name: gen.filename || baseName,
          durationMs: (gen.durationSec ?? aiDuration) * 1000,
          hasVideo: true,
          place: false,
        });
        if (added.ok) {
          adopt(added.project);
          setAiPrompt("");
          setAiMode(null);
          setNotice({ tone: "info", text: "AI 视频已保存到素材库" });
        } else {
          setNotice({ tone: "error", text: added.error });
        }
      }
    } finally {
      setGenerating(false);
    }
  };

  /* ---------- Inline Image Editing View ---------- */
  if (editingImage) {
    const canEditInline = Boolean(editingImage.imageDoc && editableImageOfDoc(editingImage.imageDoc));
    return (
      <div
        className="flex min-h-0 flex-1 flex-col"
        style={{ background: "var(--bg-canvas)", color: "var(--ink-primary)" }}
        data-testid="media-inline-image-editor"
      >
        <div
          className="flex h-10 shrink-0 items-center justify-between gap-3 px-4"
          style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              data-testid="back-to-assets"
              onClick={() => setEditingImage(null)}
              className="tp-press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium"
              style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-primary)" }}
            >
              <ArrowLeft size={13} /> 返回素材库
            </button>
            <span className="truncate text-[12.5px] font-medium" style={{ color: "var(--ink-primary)" }}>
              {editingImage.name}
            </span>
            <span
              className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px]"
              style={{ background: "var(--bg-subtle)", color: "var(--ink-tertiary)" }}
            >
              图片精修
            </span>
          </div>
          {!canEditInline ? (
            <button
              type="button"
              onClick={() => onSwitchMode("director")}
              className="tp-press inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11.5px]"
              style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)", color: "var(--ink-secondary)" }}
            >
              <Clapperboard size={12} /> 在 AI 导演中调整
            </button>
          ) : null}
        </div>

        {canEditInline && editingImage.imageDoc ? (
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center gap-2 text-[13px]" style={{ color: "var(--ink-tertiary)" }}>
                <Loader2 size={15} className="animate-spin" /> 正在载入图片精修…
              </div>
            }
          >
            <LazyImageEditor key={editingImage.imageDoc.id} doc={editingImage.imageDoc} readOnly={readOnly} />
          </Suspense>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-8" style={{ background: "var(--bg-subtle)" }}>
            <div
              className="max-h-[70vh] max-w-[80vw] overflow-hidden rounded-[14px]"
              style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)", boxShadow: "var(--shadow-float)" }}
            >
              <img src={editingImage.src} alt={editingImage.name} className="max-h-[68vh] w-auto object-contain" />
            </div>
            <p className="text-[12px]" style={{ color: "var(--ink-tertiary)" }}>
              该素材为矢量/分镜概念图，暂不支持像素级精修；可上传 PNG / JPEG / WebP 进入完整精修画布。
            </p>
          </div>
        )}
      </div>
    );
  }

  /* ---------- Serene Asset Gallery ---------- */
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      style={{ background: "var(--bg-canvas)", color: "var(--ink-primary)" }}
      data-testid="media-asset-hub"
    >
      {/* Top control bar */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 px-5 py-3"
        style={{ background: "var(--bg-canvas)", borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        {/* Left: Filter pills + Search */}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="素材筛选"
            className="flex items-center gap-0.5 rounded-full p-0.5"
            style={{ background: "var(--bg-subtle)" }}
          >
            {FILTER_TABS.map((t) => {
              const active = filter === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`asset-filter-${t.id}`}
                  onClick={() => setFilter(t.id)}
                  className={cn(
                    "tp-press inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] transition-colors",
                    active ? "font-medium" : "hover:opacity-80",
                  )}
                  style={
                    active
                      ? { background: "var(--bg-elevated)", color: "var(--ink-primary)", boxShadow: "var(--shadow-xs)" }
                      : { color: "var(--ink-tertiary)" }
                  }
                >
                  <span>{t.label}</span>
                  <span className="tp-tabular text-[10.5px] opacity-70">{counts[t.id]}</span>
                </button>
              );
            })}
          </div>

          <label
            className="flex h-8 w-[200px] items-center gap-1.5 rounded-full px-3"
            style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <Search size={13} style={{ color: "var(--ink-tertiary)" }} className="shrink-0" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索素材…"
              aria-label="搜索素材"
              data-testid="asset-search-input"
              className="w-full min-w-0 bg-transparent text-[12px] outline-none placeholder:opacity-60"
              style={{ color: "var(--ink-primary)" }}
            />
            {query ? (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setQuery("")}
                className="grid h-4 w-4 place-items-center rounded-full"
                style={{ color: "var(--ink-tertiary)" }}
              >
                <X size={11} />
              </button>
            ) : null}
          </label>
        </div>

        {/* Right: AI Creation entries + Upload CTA */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="ai-create-image"
            disabled={readOnly}
            onClick={() => setAiMode((m) => (m === "image" ? null : "image"))}
            className="tp-press inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] disabled:opacity-40"
            style={
              aiMode === "image"
                ? { background: "var(--bg-raised)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-primary)" }
                : { background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)", color: "var(--ink-secondary)" }
            }
          >
            <Wand2 size={13} /> AI 作图
          </button>
          <button
            type="button"
            data-testid="ai-create-video"
            disabled={readOnly}
            onClick={() => setAiMode((m) => (m === "video" ? null : "video"))}
            className="tp-press inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] disabled:opacity-40"
            style={
              aiMode === "video"
                ? { background: "var(--bg-raised)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-primary)" }
                : { background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)", color: "var(--ink-secondary)" }
            }
          >
            <Video size={13} /> AI 出视频
          </button>
          <button
            type="button"
            data-testid="open-ai-director"
            onClick={() => onSwitchMode("director")}
            className="tp-press inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px]"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)", color: "var(--ink-secondary)" }}
          >
            <Clapperboard size={13} /> 打开 AI 导演
          </button>

          <button
            type="button"
            data-testid="asset-upload-btn"
            disabled={readOnly || importing}
            onClick={() => fileInputRef.current?.click()}
            className="tp-press inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium disabled:opacity-40"
            style={{ background: "var(--accent)", color: "var(--accent-ink)" }}
          >
            {importing ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />} + 上传素材
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/*,video/*,audio/*"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) void handleUpload(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
      </div>

      {/* Sleek inline AI creation drawer */}
      {aiMode ? (
        <form
          data-testid="ai-create-bar"
          className="flex shrink-0 flex-wrap items-center gap-2 px-5 py-2.5"
          style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)" }}
          onSubmit={(e) => {
            e.preventDefault();
            void handleAiGenerate();
          }}
        >
          <span className="inline-flex items-center gap-1 text-[12px] font-medium" style={{ color: "var(--ink-primary)" }}>
            <Sparkles size={13} />
            {aiMode === "image" ? "AI 作图" : "AI 出视频"}
          </span>
          <input
            type="text"
            value={aiPrompt}
            onChange={(e) => setAiPrompt(e.target.value)}
            placeholder={aiMode === "image" ? "描述你想生成的画面，例如：极简晨光下的咖啡桌面，胶片质感…" : "描述你想生成的视频镜头，例如：航拍薄雾中的山谷日出，缓慢推进…"}
            className="h-8 min-w-[220px] flex-1 rounded-[10px] px-3 text-[12.5px] outline-none"
            style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-primary)" }}
            autoFocus
          />
          <div className="flex items-center gap-1">
            {(["16:9", "1:1", "9:16"] as const).map((ratio) => (
              <button
                key={ratio}
                type="button"
                onClick={() => setAiAspect(ratio)}
                className="tp-press h-7 rounded-[8px] px-2 text-[11px]"
                style={
                  aiAspect === ratio
                    ? { background: "var(--bg-raised)", color: "var(--ink-primary)", border: "0.5px solid var(--edge-strong)" }
                    : { color: "var(--ink-tertiary)", border: "0.5px solid var(--edge-hairline)" }
                }
              >
                {ratio}
              </button>
            ))}
            {aiMode === "video" ? (
              <button
                type="button"
                onClick={() => setAiDuration((d) => (d === 4 ? 8 : 4))}
                className="tp-press tp-tabular h-7 rounded-[8px] px-2 text-[11px]"
                style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)", color: "var(--ink-secondary)" }}
              >
                {aiDuration}s
              </button>
            ) : null}
          </div>
          <button
            type="submit"
            data-testid="ai-create-submit"
            disabled={generating || !aiPrompt.trim()}
            className="tp-press inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium disabled:opacity-40"
            style={{ background: "var(--accent)", color: "var(--accent-ink)" }}
          >
            {generating ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={12} />}
            {generating ? "生成中…" : "生成并入库"}
          </button>
          <button
            type="button"
            aria-label="关闭 AI 创作条"
            onClick={() => setAiMode(null)}
            className="tp-press grid h-7 w-7 place-items-center rounded-full"
            style={{ color: "var(--ink-tertiary)" }}
          >
            <X size={13} />
          </button>
        </form>
      ) : null}

      {/* Inline status notice */}
      {notice ? (
        <div
          role={notice.tone === "error" ? "alert" : "status"}
          className="flex shrink-0 items-center justify-between gap-2 px-5 py-2 text-[12px]"
          style={{
            background: "var(--bg-panel)",
            borderBottom: "0.5px solid var(--edge-hairline)",
            color: notice.tone === "error" ? "var(--status-danger)" : "var(--ink-secondary)",
          }}
        >
          <span>{notice.text}</span>
          <div className="flex items-center gap-2">
            {notice.showDirectorLink ? (
              <button
                type="button"
                onClick={() => onSwitchMode("director")}
                className="tp-press rounded-full px-2.5 py-0.5 text-[11.5px] font-medium"
                style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", color: "var(--ink-primary)" }}
              >
                前往 AI 导演
              </button>
            ) : null}
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => setNotice(null)}
              style={{ color: "var(--ink-tertiary)" }}
            >
              <X size={13} />
            </button>
          </div>
        </div>
      ) : null}

      {/* Gallery body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        {visibleItems.length === 0 ? (
          <div className="mx-auto flex max-w-[440px] flex-col items-center justify-center py-16 text-center">
            <div
              className="mb-4 grid h-12 w-12 place-items-center rounded-[14px]"
              style={{ background: "var(--bg-subtle)", color: "var(--ink-tertiary)" }}
            >
              <ImageIcon size={22} />
            </div>
            <h3 className="text-[14px] font-medium" style={{ color: "var(--ink-primary)", letterSpacing: "-0.015em" }}>
              {items.length === 0 ? "素材库还是空的" : "没有匹配的素材"}
            </h3>
            <p className="mt-1.5 text-[12.5px] leading-relaxed" style={{ color: "var(--ink-tertiary)" }}>
              {items.length === 0
                ? "上传图片、视频或音频，或直接用 AI 作图与 AI 导演开始创作。点击图片可进入精修，点击视频可进入剪辑。"
                : "尝试切换筛选分类或清空搜索关键词。"}
            </p>
            {items.length === 0 && !readOnly ? (
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="tp-press inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium"
                  style={{ background: "var(--accent)", color: "var(--accent-ink)" }}
                >
                  <Upload size={13} /> 上传素材
                </button>
                <button
                  type="button"
                  onClick={() => setAiMode("image")}
                  className="tp-press inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px]"
                  style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)", color: "var(--ink-secondary)" }}
                >
                  <Wand2 size={13} /> AI 作图
                </button>
                <button
                  type="button"
                  onClick={() => onSwitchMode("director")}
                  className="tp-press inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px]"
                  style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)", color: "var(--ink-secondary)" }}
                >
                  <Clapperboard size={13} /> 打开 AI 导演
                </button>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {visibleItems.map((item) => {
              const handleClick = () => {
                if (item.category === "image") {
                  setEditingImage(item);
                } else {
                  onSwitchMode("cut");
                }
              };
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`asset-card-${item.category}`}
                  data-asset-id={item.id}
                  onClick={handleClick}
                  className="tp-press group flex flex-col overflow-hidden rounded-[14px] text-left transition-all"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                    boxShadow: "var(--shadow-xs)",
                  }}
                >
                  {/* Thumbnail area */}
                  <div
                    className="relative aspect-[16/10] w-full overflow-hidden"
                    style={{ background: "var(--bg-subtle)" }}
                  >
                    {item.category === "image" ? (
                      <img
                        src={item.src}
                        alt={item.name}
                        loading="lazy"
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      />
                    ) : item.category === "video" ? (
                      <div className="flex h-full w-full items-center justify-center">
                        <Film size={28} style={{ color: "var(--ink-muted)" }} />
                      </div>
                    ) : (
                      <div className="flex h-full w-full items-center justify-center">
                        <AudioLines size={28} style={{ color: "var(--ink-muted)" }} />
                      </div>
                    )}

                    {/* Top-left badges */}
                    <div className="absolute left-2 top-2 flex items-center gap-1">
                      <span
                        className="rounded-full px-2 py-0.5 text-[10px] font-medium backdrop-blur-sm"
                        style={{ background: "var(--bg-elevated)", color: "var(--ink-primary)", border: "0.5px solid var(--edge-hairline)" }}
                      >
                        {CATEGORY_BADGE[item.category]}
                      </span>
                      {item.isAi ? (
                        <span
                          className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium backdrop-blur-sm"
                          style={{ background: "var(--accent)", color: "var(--accent-ink)" }}
                        >
                          <Sparkles size={9} /> AI
                        </span>
                      ) : null}
                    </div>

                    {/* Bottom-right duration or action hint */}
                    {item.durationMs !== undefined && item.durationMs > 0 ? (
                      <span
                        className="tp-tabular absolute bottom-2 right-2 rounded-[6px] px-1.5 py-0.5 font-mono text-[10px] backdrop-blur-sm"
                        style={{ background: "var(--bg-elevated)", color: "var(--ink-primary)", border: "0.5px solid var(--edge-hairline)" }}
                      >
                        {formatShort(item.durationMs)}
                      </span>
                    ) : null}

                    {/* Hover action cue */}
                    <div
                      className="pointer-events-none absolute inset-x-2 bottom-2 flex items-center opacity-0 transition-opacity group-hover:opacity-100"
                    >
                      <span
                        className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium backdrop-blur-sm"
                        style={{ background: "var(--bg-elevated)", color: "var(--ink-primary)", border: "0.5px solid var(--edge-strong)" }}
                      >
                        {item.category === "image" ? (
                          <>
                            <Wand2 size={10} /> 点击精修
                          </>
                        ) : (
                          <>
                            <Scissors size={10} /> 进入剪辑
                          </>
                        )}
                      </span>
                    </div>
                  </div>

                  {/* Card metadata */}
                  <div className="flex flex-col gap-0.5 px-3 py-2.5">
                    <span
                      className="truncate text-[12.5px] font-medium"
                      style={{ color: "var(--ink-primary)" }}
                      title={item.name}
                    >
                      {item.name}
                    </span>
                    <span className="truncate text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
                      {item.sourceLabel}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
