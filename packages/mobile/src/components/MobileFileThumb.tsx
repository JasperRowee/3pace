import React, { useEffect, useRef, useState } from "react";
import type { DocItem } from "@3pace/shared";
import { getAuthHeaders, resolveAuthedMediaUrl } from "../api.ts";

export type ExtendedThumbDoc = DocItem & {
  fileUrl?: string;
  fileName?: string;
  fileSizeBytes?: number;
  fileMime?: string;
  pdfUrl?: string;
  pdfSizeBytes?: number;
  deletedAt?: number | null;
};

type CachedPreview =
  | { kind: "text"; snippet: string }
  | { kind: "sheet"; rows: string[][] }
  | { kind: "canvas"; shapes: Array<{ x: number; y: number; w: number; h: number; fill: string }> }
  | { kind: "empty" };

const THUMB_CACHE_NAME = "3pace-file-thumbs-v1";
const previewCache = new Map<string, CachedPreview>();
const inflightMap = new Map<string, Promise<CachedPreview>>();

// WeChat-style persistent local thumbnail cache:
// Layer 1: Synchronous in-memory Map (0ms render on tab switches / re-renders)
// Layer 2: Browser Cache API ("3pace-file-thumbs-v1", persists across app restarts)
const thumbObjectUrlCache = new Map<string, string>();
const thumbInflightMap = new Map<string, Promise<string | null>>();
const thumbFailedSet = new Set<string>();
let thumbCachePromise: Promise<Cache | null> | null = null;

function openThumbCache(): Promise<Cache | null> {
  if (thumbCachePromise) return thumbCachePromise;
  if (typeof caches === "undefined" || typeof caches.open !== "function") {
    thumbCachePromise = Promise.resolve(null);
    return thumbCachePromise;
  }
  thumbCachePromise = caches.open(THUMB_CACHE_NAME).catch(() => null);
  return thumbCachePromise;
}

function normalizeThumbKeyUrl(rawUrl: string): string {
  try {
    const base = typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null"
      ? window.location.origin
      : "https://thumbs.3pace.local";
    const parsed = new URL(rawUrl, base);
    // Strip ephemeral auth token so cached thumbs survive token rotation
    parsed.searchParams.delete("token");
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return rawUrl.replace(/([?&])token=[^&]*(&?)/g, (_, p1, p2) => (p2 ? p1 : "")).replace(/[?&]$/, "");
  }
}

function makeThumbMemKey(rawUrl: string, updatedAt: number): string {
  return `${normalizeThumbKeyUrl(rawUrl)}::${updatedAt}`;
}

function makeThumbCacheRequestUrl(rawUrl: string, updatedAt: number): string {
  const norm = normalizeThumbKeyUrl(rawUrl);
  return `https://thumbs.3pace.local/thumb?u=${encodeURIComponent(norm)}&v=${updatedAt}`;
}

function getThumbMediaUrl(doc: ExtendedThumbDoc, apiBase: string): string | null {
  if (isImageDoc(doc)) {
    return doc.fileUrl ? resolveAuthedMediaUrl(doc.fileUrl, apiBase) || doc.fileUrl : null;
  }
  return extractAttachmentThumbUrl(doc.pdfUrl || doc.fileUrl, apiBase);
}

async function loadCachedThumbObjectUrl(
  mediaUrl: string,
  updatedAt: number,
  options?: { cacheOnly?: boolean },
): Promise<string | null> {
  const memKey = makeThumbMemKey(mediaUrl, updatedAt);
  const memHit = thumbObjectUrlCache.get(memKey);
  if (memHit) return memHit;
  if (thumbFailedSet.has(memKey)) return null;

  const existingInflight = thumbInflightMap.get(memKey);
  if (existingInflight) return existingInflight;

  const task = (async (): Promise<string | null> => {
    const cacheKeyUrl = makeThumbCacheRequestUrl(mediaUrl, updatedAt);
    const cache = await openThumbCache();

    // 1. Check persistent Cache API first
    if (cache) {
      try {
        const cachedResp = await cache.match(cacheKeyUrl);
        if (cachedResp) {
          const blob = await cachedResp.blob();
          if (blob.size > 0) {
            const objUrl = URL.createObjectURL(blob);
            thumbObjectUrlCache.set(memKey, objUrl);
            return objUrl;
          }
        }
      } catch {
        // graceful fallback
      }
    }

    if (options?.cacheOnly) return null;

    // 2. Network fetch on cache miss -> persist blob into Cache API
    try {
      const resp = await fetch(mediaUrl, { headers: getAuthHeaders() });
      if (!resp.ok) {
        thumbFailedSet.add(memKey);
        return null;
      }
      const blob = await resp.blob();
      if (!blob || blob.size === 0) {
        thumbFailedSet.add(memKey);
        return null;
      }
      if (cache) {
        try {
          await cache.put(
            cacheKeyUrl,
            new Response(blob, {
              status: 200,
              headers: { "Content-Type": blob.type || "image/jpeg" },
            }),
          );
        } catch {
          // quota / private-mode fallback: in-memory Map still works
        }
      }
      const objUrl = URL.createObjectURL(blob);
      thumbObjectUrlCache.set(memKey, objUrl);
      return objUrl;
    } catch {
      return null;
    }
  })();

  thumbInflightMap.set(memKey, task);
  try {
    return await task;
  } finally {
    thumbInflightMap.delete(memKey);
  }
}

/**
 * Quietly pre-downloads QuickLook & image thumbnails for visible/root PDF & image files
 * with concurrency = 4 (skipping already-cached entries) so Workspace renders at 0ms.
 */
export async function prefetchWorkspaceThumbs(
  docs: ExtendedThumbDoc[],
  apiBase: string,
): Promise<void> {
  if (!Array.isArray(docs) || docs.length === 0 || !apiBase) return;

  const candidates = docs
    .filter((d) => !d.deletedAt && d.kind !== "folder")
    .map((d) => {
      const mediaUrl = getThumbMediaUrl(d, apiBase);
      if (!mediaUrl) return null;
      const isRoot = !d.parentId;
      const isPdfOrImg = isImageDoc(d) || d.kind === "pdf" || /\.pdf$/i.test(d.fileName || d.title || "");
      if (!isPdfOrImg) return null;
      return {
        mediaUrl,
        updatedAt: d.updatedAt ?? 0,
        priority: isRoot ? 0 : 1,
      };
    })
    .filter((x): x is { mediaUrl: string; updatedAt: number; priority: number } => Boolean(x))
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return b.updatedAt - a.updatedAt;
    })
    .slice(0, 64);

  if (candidates.length === 0) return;

  const cache = await openThumbCache();
  const queue: Array<{ mediaUrl: string; updatedAt: number }> = [];

  for (const item of candidates) {
    const memKey = makeThumbMemKey(item.mediaUrl, item.updatedAt);
    if (thumbObjectUrlCache.has(memKey) || thumbFailedSet.has(memKey)) continue;
    if (cache) {
      try {
        const hit = await cache.match(makeThumbCacheRequestUrl(item.mediaUrl, item.updatedAt));
        if (hit) {
          // Warm into memory object URL for instant 0ms mount
          const blob = await hit.blob();
          if (blob.size > 0) {
            thumbObjectUrlCache.set(memKey, URL.createObjectURL(blob));
            continue;
          }
        }
      } catch {
        // ignore cache probe error
      }
    }
    queue.push({ mediaUrl: item.mediaUrl, updatedAt: item.updatedAt });
  }

  if (queue.length === 0) return;

  const CONCURRENCY = 4;
  let cursor = 0;
  const worker = async () => {
    while (cursor < queue.length) {
      const idx = cursor++;
      const next = queue[idx];
      if (!next) break;
      await loadCachedThumbObjectUrl(next.mediaUrl, next.updatedAt);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, queue.length) }, () => worker()),
  );
}

function extractAttachmentThumbUrl(rawUrl: string | undefined, apiBase: string): string | null {
  if (!rawUrl) return null;
  const m = rawUrl.match(/\/api\/attachments\/([^/?#]+)(?:\/[^?#]*)?/);
  if (!m?.[1]) return null;
  // Exclude avatar filenames which are plain /api/attachments/avatar-xxx.jpg
  if (/\.(png|jpe?g|webp|gif|svg)$/i.test(m[1])) return null;
  return resolveAuthedMediaUrl(`/api/attachments/${m[1]}/thumb`, apiBase);
}

function isImageDoc(doc: ExtendedThumbDoc): boolean {
  const mime = (doc.fileMime || "").toLowerCase();
  const name = (doc.fileName || doc.title || "").toLowerCase();
  return mime.startsWith("image/") || /\.(png|jpe?g|webp|gif|svg|heic)$/i.test(name);
}

function parseCanvasShapes(rawContent: string): Array<{ x: number; y: number; w: number; h: number; fill: string }> {
  const rawShapes: Array<{ x: number; y: number; w: number; h: number; fill: string }> = [];
  for (const line of rawContent.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const x = Number(obj.x ?? (obj.frame as Record<string, unknown> | undefined)?.x);
      const y = Number(obj.y ?? (obj.frame as Record<string, unknown> | undefined)?.y);
      const w = Number(obj.w ?? obj.width ?? (obj.frame as Record<string, unknown> | undefined)?.w ?? 80);
      const h = Number(obj.h ?? obj.height ?? (obj.frame as Record<string, unknown> | undefined)?.h ?? 40);
      if (Number.isFinite(x) && Number.isFinite(y) && w > 0 && h > 0) {
        const fill =
          typeof obj.fill === "string" && /^#[0-9a-f]{3,8}$/i.test(obj.fill)
            ? obj.fill
            : typeof obj.backgroundColor === "string" && /^#[0-9a-f]{3,8}$/i.test(obj.backgroundColor)
              ? obj.backgroundColor
              : "#E4E4E7";
        rawShapes.push({ x, y, w, h, fill });
      }
    } catch {
      // ignore line
    }
    if (rawShapes.length >= 18) break;
  }
  if (rawShapes.length === 0) return [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of rawShapes) {
    minX = Math.min(minX, s.x);
    minY = Math.min(minY, s.y);
    maxX = Math.max(maxX, s.x + s.w);
    maxY = Math.max(maxY, s.y + s.h);
  }
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  return rawShapes.map((s) => ({
    x: ((s.x - minX) / spanX) * 90 + 5,
    y: ((s.y - minY) / spanY) * 60 + 5,
    w: Math.max(6, (s.w / spanX) * 90),
    h: Math.max(4, (s.h / spanY) * 60),
    fill: s.fill,
  }));
}

function parseSheetRows(docObj: Record<string, unknown>): string[][] {
  const tabs = docObj.sheetTabs as Array<{ rows?: unknown[][] }> | undefined;
  if (Array.isArray(tabs) && tabs[0]?.rows && Array.isArray(tabs[0].rows)) {
    return tabs[0].rows.slice(0, 4).map((r) =>
      (Array.isArray(r) ? r.slice(0, 3) : []).map((c) => String(c ?? "").slice(0, 10)),
    );
  }
  return [];
}

async function resolveDocContentPreview(doc: ExtendedThumbDoc, apiBase: string): Promise<CachedPreview> {
  const key = `${doc.id}:${doc.updatedAt ?? 0}`;
  const hit = previewCache.get(key);
  if (hit) return hit;
  const inflight = inflightMap.get(key);
  if (inflight) return inflight;

  const task = (async (): Promise<CachedPreview> => {
    const cleanBase = apiBase.replace(/\/+$/, "");
    let content = doc.content || "";
    let fullObj: Record<string, unknown> = doc as unknown as Record<string, unknown>;
    if (
      !content.trim() &&
      (doc.kind === "doc" || doc.kind === "design" || doc.kind === "board" || doc.kind === "sheet" || doc.kind === "code" || doc.kind === "slide")
    ) {
      try {
        const res = await fetch(`${cleanBase}/api/docs/${encodeURIComponent(doc.id)}`, {
          headers: getAuthHeaders(),
        });
        if (res.ok) {
          const json = (await res.json()) as { doc?: Record<string, unknown> } & Record<string, unknown>;
          const loaded = json.doc ?? json;
          if (loaded && typeof loaded === "object") {
            fullObj = loaded;
            if (typeof loaded.content === "string") content = loaded.content;
          }
        }
      } catch {
        // ignore offline
      }
    }

    if (doc.kind === "design" || doc.kind === "board") {
      const shapes = parseCanvasShapes(content);
      if (shapes.length > 0) return { kind: "canvas", shapes };
      return { kind: "empty" };
    }

    if (doc.kind === "sheet") {
      const rows = parseSheetRows(fullObj);
      if (rows.length > 0) return { kind: "sheet", rows };
      return { kind: "empty" };
    }

    const cleaned = content
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[#*_`>\[\]!()]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned && !cleaned.startsWith("{")) {
      return { kind: "text", snippet: cleaned.slice(0, 110) };
    }
    return { kind: "empty" };
  })();

  inflightMap.set(key, task);
  try {
    const result = await task;
    previewCache.set(key, result);
    return result;
  } finally {
    inflightMap.delete(key);
  }
}

export function MobileFileThumb({
  item,
  apiBase,
  height = 84,
}: {
  item: ExtendedThumbDoc;
  apiBase: string;
  height?: number;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [thumbFailed, setThumbFailed] = useState(false);
  const updatedAt = item.updatedAt ?? 0;
  const cacheKey = `${item.id}:${updatedAt}`;
  const [preview, setPreview] = useState<CachedPreview | null>(() => previewCache.get(cacheKey) ?? null);

  const isImg = isImageDoc(item);
  const isPdf = item.kind === "pdf" || /\.pdf$/i.test(item.fileName || item.title || "");
  const serverThumbUrl = !isImg
    ? extractAttachmentThumbUrl(item.pdfUrl || item.fileUrl, apiBase)
    : null;
  const directImgUrl = isImg && item.fileUrl
    ? resolveAuthedMediaUrl(item.fileUrl, apiBase) || item.fileUrl
    : null;
  const mediaUrl = directImgUrl || serverThumbUrl;
  const memKey = mediaUrl ? makeThumbMemKey(mediaUrl, updatedAt) : null;

  // Layer 1 synchronous memory cache hit -> 0ms render!
  const [cachedSrc, setCachedSrc] = useState<string | null>(() =>
    memKey ? thumbObjectUrlCache.get(memKey) ?? null : null,
  );

  useEffect(() => {
    if (!mediaUrl || !memKey) {
      setCachedSrc(null);
      return;
    }
    const syncHit = thumbObjectUrlCache.get(memKey);
    if (syncHit) {
      setCachedSrc(syncHit);
      setThumbFailed(false);
      return;
    }
    if (thumbFailedSet.has(memKey)) {
      setThumbFailed(true);
      return;
    }
    let cancelled = false;
    setThumbFailed(false);
    void loadCachedThumbObjectUrl(mediaUrl, updatedAt).then((objUrl) => {
      if (cancelled) return;
      if (objUrl) {
        setCachedSrc(objUrl);
      } else {
        setThumbFailed(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [mediaUrl, memKey, updatedAt]);

  useEffect(() => {
    if (visible || preview || (mediaUrl && !thumbFailed)) return;
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "120px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible, preview, mediaUrl, thumbFailed]);

  useEffect(() => {
    if (!visible || preview || (mediaUrl && !thumbFailed)) return;
    let cancelled = false;
    void resolveDocContentPreview(item, apiBase).then((res) => {
      if (!cancelled) setPreview(res);
    });
    return () => {
      cancelled = true;
    };
  }, [visible, preview, item, apiBase, mediaUrl, thumbFailed]);

  // 1. Direct Image Thumbnail (persistent Cache API + 0ms memory hit)
  if (directImgUrl && !thumbFailed) {
    return (
      <div ref={hostRef} style={{ height, borderRadius: 10, overflow: "hidden", background: "#F4F4F5" }}>
        {cachedSrc ? (
          <img
            src={cachedSrc}
            alt={item.title}
            decoding="async"
            onError={() => setThumbFailed(true)}
            style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
          />
        ) : (
          <div style={{ width: "100%", height: "100%", background: "#F4F4F5" }} />
        )}
      </div>
    );
  }

  // 2. Mac Host Native Fast QuickLook Thumbnail (persistent Cache API + 0ms memory hit)
  if (serverThumbUrl && !thumbFailed) {
    return (
      <div
        ref={hostRef}
        style={{
          height,
          borderRadius: 10,
          overflow: "hidden",
          background: "#FFFFFF",
          border: "0.5px solid #EAEAEF",
          position: "relative",
        }}
      >
        {cachedSrc ? (
          <img
            src={cachedSrc}
            alt={item.title}
            decoding="async"
            onError={() => setThumbFailed(true)}
            style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "top", display: "block" }}
          />
        ) : (
          <div style={{ width: "100%", height: "100%", background: "#FAFAFA" }} />
        )}
        {isPdf && (
          <span
            style={{
              position: "absolute",
              right: 4,
              bottom: 4,
              fontSize: 8,
              fontWeight: 700,
              padding: "1px 4px",
              borderRadius: 4,
              background: "rgba(24,24,27,0.72)",
              color: "#FFFFFF",
            }}
          >
            PDF
          </span>
        )}
      </div>
    );
  }

  // 3. Real parsed JSONL Canvas SVG wireframe
  if (preview?.kind === "canvas") {
    return (
      <div
        ref={hostRef}
        style={{
          height,
          borderRadius: 10,
          background: "#FAFAFB",
          border: "0.5px solid #EAEAEF",
          overflow: "hidden",
        }}
      >
        <svg viewBox="0 0 100 70" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
          {preview.shapes.map((s, idx) => (
            <rect key={idx} x={s.x} y={s.y} width={s.w} height={s.h} rx={2.5} fill={s.fill} stroke="#D4D4D8" strokeWidth={0.6} />
          ))}
        </svg>
      </div>
    );
  }

  // 4. Real Sheet miniature table
  if (preview?.kind === "sheet") {
    return (
      <div
        ref={hostRef}
        style={{
          height,
          borderRadius: 10,
          background: "#FFFFFF",
          border: "0.5px solid #EAEAEF",
          padding: 5,
          display: "flex",
          flexDirection: "column",
          gap: 2,
          overflow: "hidden",
        }}
      >
        {preview.rows.map((r, rIdx) => (
          <div key={rIdx} style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 2 }}>
            {[0, 1, 2].map((cIdx) => (
              <div
                key={cIdx}
                style={{
                  fontSize: 7,
                  lineHeight: "13px",
                  padding: "0 2px",
                  borderRadius: 2,
                  background: rIdx === 0 ? "#F4F4F5" : "#FAFAFB",
                  color: "#3F3F46",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {r[cIdx] || "—"}
              </div>
            ))}
          </div>
        ))}
      </div>
    );
  }

  // 5. Real Document text excerpt OR crisp minimal paper fallback
  return (
    <div
      ref={hostRef}
      style={{
        height,
        borderRadius: 10,
        background: "#F5F5F7",
        padding: "7px 7px 0",
        display: "flex",
      }}
    >
      <div
        style={{
          flex: 1,
          borderRadius: "6px 6px 0 0",
          background: "#FFFFFF",
          padding: 6,
          boxShadow: "0 2px 8px rgba(15,23,42,0.05)",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          overflow: "hidden",
        }}
      >
        <span style={{ fontSize: 8.5, fontWeight: 700, color: isPdf ? "#DC2626" : item.kind === "sheet" ? "#059669" : "#71717A" }}>
          {isPdf ? "PDF" : item.kind === "design" ? "UI 画布" : item.kind === "board" ? "白板" : item.kind === "sheet" ? "表格" : "文档"}
        </span>
        {preview?.kind === "text" ? (
          <div
            style={{
              fontSize: 7.5,
              lineHeight: 1.35,
              color: "#3F3F46",
              display: "-webkit-box",
              WebkitLineClamp: 4,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
            }}
          >
            {preview.snippet}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 3, paddingBottom: 4 }}>
            <div style={{ height: 2.5, width: "82%", borderRadius: 99, background: "#ECECEF" }} />
            <div style={{ height: 2.5, width: "64%", borderRadius: 99, background: "#F4F4F5" }} />
            <div style={{ height: 2.5, width: "46%", borderRadius: 99, background: "#F4F4F5" }} />
          </div>
        )}
      </div>
    </div>
  );
}
