import React, { useEffect, useRef, useState } from "react";
import type { DocItem } from "@3pace/shared";
import { getAuthHeaders, resolveAuthedMediaUrl } from "../api.ts";

export type ExtendedThumbDoc = DocItem & {
  fileUrl?: string;
  fileName?: string;
  fileSizeBytes?: number;
  fileMime?: string;
  pdfUrl?: string;
  pdfAttachmentId?: string | null;
  pdfSizeBytes?: number;
  deletedAt?: number | null;
};

type CachedPreview =
  | { kind: "text"; snippet: string }
  | { kind: "sheet"; rows: string[][] }
  | { kind: "canvas"; shapes: Array<{ x: number; y: number; w: number; h: number; fill: string }> }
  | { kind: "empty" };

interface ThumbIdbRecord {
  key: string;
  blob?: Blob;
  preview?: CachedPreview;
  savedAt: number;
}

const THUMB_IDB_NAME = "3pace-file-thumbs-idb";
const THUMB_IDB_STORE = "thumbs";
const THUMB_IDB_VERSION = 1;
const PREVIEW_IDB_PREFIX = "preview::";
const previewCache = new Map<string, CachedPreview>();
const inflightMap = new Map<string, Promise<CachedPreview>>();

// WeChat-style persistent local thumbnail cache:
// Layer 1: Synchronous in-memory Map (0ms render on tab switches / re-renders)
// Layer 2: IndexedDB persistent blob + parsed preview store ("3pace-file-thumbs-idb")
const thumbObjectUrlCache = new Map<string, string>();
const thumbInflightMap = new Map<string, Promise<string | null>>();
const thumbBgCacheQueued = new Set<string>();
const thumbFailedSet = new Set<string>();
let thumbIdbPromise: Promise<IDBDatabase | null> | null = null;
let prefetchTimer: ReturnType<typeof setTimeout> | null = null;
let prefetchRunToken = 0;

function openThumbIdb(): Promise<IDBDatabase | null> {
  if (thumbIdbPromise) return thumbIdbPromise;
  if (typeof indexedDB === "undefined" || typeof indexedDB.open !== "function") {
    thumbIdbPromise = Promise.resolve(null);
    return thumbIdbPromise;
  }
  thumbIdbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(THUMB_IDB_NAME, THUMB_IDB_VERSION);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(THUMB_IDB_STORE)) {
            db.createObjectStore(THUMB_IDB_STORE, { keyPath: "key" });
          }
        } catch {
          // ignore upgrade error
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return thumbIdbPromise;
}

function idbGetThumbBlob(db: IDBDatabase, key: string): Promise<Blob | null> {
  return new Promise<Blob | null>((resolve) => {
    try {
      const tx = db.transaction(THUMB_IDB_STORE, "readonly");
      const store = tx.objectStore(THUMB_IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        const rec = req.result as ThumbIdbRecord | undefined;
        if (rec && rec.blob instanceof Blob && rec.blob.size > 0) {
          resolve(rec.blob);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbPutThumbBlob(db: IDBDatabase, key: string, blob: Blob): Promise<void> {
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(THUMB_IDB_STORE, "readwrite");
      const store = tx.objectStore(THUMB_IDB_STORE);
      const record: ThumbIdbRecord = { key, blob, savedAt: Date.now() };
      const req = store.put(record);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function idbGetCachedPreview(db: IDBDatabase, key: string): Promise<CachedPreview | null> {
  return new Promise<CachedPreview | null>((resolve) => {
    try {
      const tx = db.transaction(THUMB_IDB_STORE, "readonly");
      const store = tx.objectStore(THUMB_IDB_STORE);
      const req = store.get(`${PREVIEW_IDB_PREFIX}${key}`);
      req.onsuccess = () => {
        const rec = req.result as ThumbIdbRecord | undefined;
        if (rec && rec.preview && typeof rec.preview === "object" && "kind" in rec.preview) {
          resolve(rec.preview);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbPutCachedPreview(db: IDBDatabase, key: string, preview: CachedPreview): Promise<void> {
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(THUMB_IDB_STORE, "readwrite");
      const store = tx.objectStore(THUMB_IDB_STORE);
      const record: ThumbIdbRecord = {
        key: `${PREVIEW_IDB_PREFIX}${key}`,
        preview,
        savedAt: Date.now(),
      };
      const req = store.put(record);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function cacheThumbBlobInBackground(mediaUrl: string, updatedAt: number): void {
  const memKey = makeThumbMemKey(mediaUrl, updatedAt);
  if (thumbObjectUrlCache.has(memKey) || thumbBgCacheQueued.has(memKey) || thumbFailedSet.has(memKey)) {
    return;
  }
  thumbBgCacheQueued.add(memKey);
  void (async () => {
    try {
      const db = await openThumbIdb();
      if (db) {
        const existing = await idbGetThumbBlob(db, memKey);
        if (existing) {
          thumbObjectUrlCache.set(memKey, URL.createObjectURL(existing));
          return;
        }
      }
      const resp = await fetch(mediaUrl, { headers: getAuthHeaders() });
      if (!resp.ok) return;
      const blob = await resp.blob();
      if (!blob || blob.size === 0) return;
      if (db) {
        await idbPutThumbBlob(db, memKey, blob);
      }
      if (!thumbObjectUrlCache.has(memKey)) {
        thumbObjectUrlCache.set(memKey, URL.createObjectURL(blob));
      }
    } catch {
      // ignore background caching failure
    } finally {
      thumbBgCacheQueued.delete(memKey);
    }
  })();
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

function getThumbMediaUrl(doc: ExtendedThumbDoc, apiBase: string): string | null {
  if (isImageDoc(doc)) {
    return doc.fileUrl ? resolveAuthedMediaUrl(doc.fileUrl, apiBase) || doc.fileUrl : null;
  }
  return extractAttachmentThumbUrl(doc.pdfUrl || doc.fileUrl, apiBase, doc.pdfAttachmentId);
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
    const db = await openThumbIdb();

    // 1. Check persistent IndexedDB blob store first
    if (db) {
      const cachedBlob = await idbGetThumbBlob(db, memKey);
      if (cachedBlob) {
        const objUrl = URL.createObjectURL(cachedBlob);
        thumbObjectUrlCache.set(memKey, objUrl);
        return objUrl;
      }
    }

    if (options?.cacheOnly) return null;

    // 2. Network fetch on cache miss -> persist blob into IndexedDB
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
      if (db) {
        await idbPutThumbBlob(db, memKey, blob);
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
 * Quietly pre-downloads QuickLook & image thumbnails for root/first 36 PDF & image files
 * after a 1500ms settle delay with gentle concurrency = 2 so visible viewport cards
 * never experience connection starvation.
 */
export async function prefetchWorkspaceThumbs(
  docs: ExtendedThumbDoc[],
  apiBase: string,
): Promise<void> {
  if (!Array.isArray(docs) || docs.length === 0 || !apiBase) return;

  if (prefetchTimer) {
    clearTimeout(prefetchTimer);
    prefetchTimer = null;
  }
  const runToken = ++prefetchRunToken;

  await new Promise<void>((resolve) => {
    prefetchTimer = setTimeout(() => {
      prefetchTimer = null;
      resolve();
    }, 1500);
  });

  if (runToken !== prefetchRunToken) return;

  const candidates = docs
    .filter((d) => !d.deletedAt && d.kind !== "folder")
    .map((d) => {
      const mediaUrl = getThumbMediaUrl(d, apiBase);
      if (!mediaUrl) return null;
      const isRoot = !d.parentId;
      const isPdfOrImg =
        isImageDoc(d) ||
        d.kind === "pdf" ||
        Boolean(d.pdfAttachmentId) ||
        /\.pdf$/i.test(d.fileName || d.title || "");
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
    .slice(0, 36);

  if (candidates.length === 0 || runToken !== prefetchRunToken) return;

  const db = await openThumbIdb();
  if (runToken !== prefetchRunToken) return;
  const queue: Array<{ mediaUrl: string; updatedAt: number }> = [];

  for (const item of candidates) {
    const memKey = makeThumbMemKey(item.mediaUrl, item.updatedAt);
    if (thumbObjectUrlCache.has(memKey) || thumbFailedSet.has(memKey)) continue;
    if (db) {
      const cachedBlob = await idbGetThumbBlob(db, memKey);
      if (cachedBlob) {
        // Warm into memory object URL for instant 0ms mount
        thumbObjectUrlCache.set(memKey, URL.createObjectURL(cachedBlob));
        continue;
      }
    }
    queue.push({ mediaUrl: item.mediaUrl, updatedAt: item.updatedAt });
  }

  if (queue.length === 0 || runToken !== prefetchRunToken) return;

  const CONCURRENCY = 2;
  let cursor = 0;
  const worker = async () => {
    while (cursor < queue.length && runToken === prefetchRunToken) {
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

function extractAttachmentThumbUrl(
  rawUrl: string | undefined,
  apiBase: string,
  pdfAttachmentId?: string | null,
): string | null {
  const cleanBase = apiBase.replace(/\/+$/, "");
  if (pdfAttachmentId && pdfAttachmentId.trim()) {
    const thumbPath = `/api/attachments/${encodeURIComponent(pdfAttachmentId.trim())}/thumb`;
    return resolveAuthedMediaUrl(thumbPath, apiBase) || `${cleanBase}${thumbPath}`;
  }
  if (!rawUrl) return null;
  const m = rawUrl.match(/\/api\/attachments\/([^/?#]+)(?:\/[^?#]*)?/);
  if (!m?.[1]) return null;
  // Exclude avatar filenames which are plain /api/attachments/avatar-xxx.jpg
  if (/\.(png|jpe?g|webp|gif|svg)$/i.test(m[1])) return null;
  let attachmentId = m[1];
  try {
    attachmentId = decodeURIComponent(m[1]);
  } catch {
    // keep raw segment
  }
  const thumbPath = `/api/attachments/${encodeURIComponent(attachmentId)}/thumb`;
  return resolveAuthedMediaUrl(thumbPath, apiBase) || `${cleanBase}${thumbPath}`;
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
    // 1. Check persistent IndexedDB preview store first (0-network revisit!)
    const db = await openThumbIdb();
    if (db) {
      const idbHit = await idbGetCachedPreview(db, key);
      if (idbHit) return idbHit;
    }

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

    let parsed: CachedPreview = { kind: "empty" };
    if (doc.kind === "design" || doc.kind === "board") {
      const shapes = parseCanvasShapes(content);
      if (shapes.length > 0) parsed = { kind: "canvas", shapes };
    } else if (doc.kind === "sheet") {
      const rows = parseSheetRows(fullObj);
      if (rows.length > 0) parsed = { kind: "sheet", rows };
    } else {
      const cleaned = content
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/[#*_`>\[\]!()]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (cleaned && !cleaned.startsWith("{")) {
        parsed = { kind: "text", snippet: cleaned.slice(0, 110) };
      }
    }

    if (db && parsed.kind !== "empty") {
      void idbPutCachedPreview(db, key, parsed);
    }
    return parsed;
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
  const isPdf = item.kind === "pdf" || Boolean(item.pdfAttachmentId) || /\.pdf$/i.test(item.fileName || item.title || "");
  const serverThumbUrl = !isImg
    ? extractAttachmentThumbUrl(item.pdfUrl || item.fileUrl, apiBase, item.pdfAttachmentId)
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
  const [directFallback, setDirectFallback] = useState(false);

  useEffect(() => {
    if (!mediaUrl || !memKey) {
      setCachedSrc(null);
      setDirectFallback(false);
      return;
    }
    const syncHit = thumbObjectUrlCache.get(memKey);
    if (syncHit) {
      setCachedSrc(syncHit);
      setDirectFallback(false);
      setThumbFailed(false);
      return;
    }
    if (thumbFailedSet.has(memKey)) {
      setThumbFailed(true);
      setDirectFallback(false);
      return;
    }
    let cancelled = false;
    setThumbFailed(false);
    // Check IndexedDB cache first (cacheOnly — zero network wait).
    // On IDB miss, immediately fall back to direct <img src={mediaUrl} loading="eager" />
    // so WKWebView's native C++ image decoder renders the thumbnail directly,
    // and asynchronously persist the blob to IndexedDB on load for next app launch.
    void loadCachedThumbObjectUrl(mediaUrl, updatedAt, { cacheOnly: true }).then((objUrl) => {
      if (cancelled) return;
      if (objUrl) {
        setCachedSrc(objUrl);
        setDirectFallback(false);
      } else {
        setCachedSrc(mediaUrl);
        setDirectFallback(true);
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

  // 1. Direct Image Thumbnail (0ms memory hit -> IDB -> native WKWebView eager decode)
  if (directImgUrl && !thumbFailed) {
    return (
      <div ref={hostRef} style={{ height, borderRadius: 10, overflow: "hidden", background: "#F4F4F5" }}>
        {cachedSrc ? (
          <img
            src={cachedSrc}
            alt={item.title}
            loading="eager"
            decoding="async"
            onLoad={() => {
              if (directFallback && mediaUrl) {
                cacheThumbBlobInBackground(mediaUrl, updatedAt);
              }
            }}
            onError={() => {
              if (memKey) thumbFailedSet.add(memKey);
              setThumbFailed(true);
            }}
            style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
          />
        ) : (
          <div style={{ width: "100%", height: "100%", background: "#F4F4F5" }} />
        )}
      </div>
    );
  }

  // 2. Mac Host Native Fast QuickLook Thumbnail (0ms memory hit -> IDB -> native WKWebView eager decode)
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
            loading="eager"
            decoding="async"
            onLoad={() => {
              if (directFallback && mediaUrl) {
                cacheThumbBlobInBackground(mediaUrl, updatedAt);
              }
            }}
            onError={() => {
              if (memKey) thumbFailedSet.add(memKey);
              setThumbFailed(true);
            }}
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

  // 5. Folder editorial fallback: miniature folder tab + paper sheets inside
  if (item.kind === "folder") {
    return (
      <div
        ref={hostRef}
        style={{
          height,
          borderRadius: 10,
          background: "#F4F4F5",
          padding: "10px 10px 8px",
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "center",
          overflow: "hidden",
        }}
      >
        <div style={{ position: "relative", width: "100%", height: "100%", maxWidth: 112 }}>
          {/* Folder back + tab */}
          <div
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              width: "40%",
              height: 11,
              borderRadius: "5px 5px 0 0",
              background: "#D4D4D8",
            }}
          />
          <div
            style={{
              position: "absolute",
              top: 7,
              left: 0,
              right: 0,
              bottom: 0,
              borderRadius: "0 7px 7px 7px",
              background: "#E4E4E7",
            }}
          />
          {/* Paper sheet 1 peeking out */}
          <div
            style={{
              position: "absolute",
              top: 11,
              left: 8,
              right: 12,
              bottom: 12,
              borderRadius: 4,
              background: "#FAFAFA",
              border: "0.5px solid #D4D4D8",
              transform: "rotate(-1.5deg)",
            }}
          />
          {/* Paper sheet 2 peeking out with subtle lines */}
          <div
            style={{
              position: "absolute",
              top: 13,
              left: 11,
              right: 8,
              bottom: 10,
              borderRadius: 4,
              background: "#FFFFFF",
              border: "0.5px solid #D4D4D8",
              padding: "4px 5px",
              display: "flex",
              flexDirection: "column",
              gap: 2.5,
            }}
          >
            <div style={{ height: 2, width: "68%", borderRadius: 99, background: "#D4D4D8" }} />
            <div style={{ height: 2, width: "48%", borderRadius: 99, background: "#E4E4E7" }} />
          </div>
          {/* Front folder flap */}
          <div
            style={{
              position: "absolute",
              top: 24,
              left: 0,
              right: 0,
              bottom: 0,
              borderRadius: 7,
              background: "linear-gradient(180deg, #FFFFFF 0%, #F4F4F5 100%)",
              border: "0.5px solid #D4D4D8",
              boxShadow: "0 2px 6px rgba(24,24,27,0.06)",
              padding: "6px 7px",
              display: "flex",
              alignItems: "flex-end",
              justifyContent: "space-between",
            }}
          >
            <div style={{ height: 2.5, width: 22, borderRadius: 99, background: "#D4D4D8" }} />
            <span style={{ fontSize: 7.5, fontWeight: 700, letterSpacing: "0.04em", color: "#71717A" }}>
              FOLDER
            </span>
          </div>
        </div>
      </div>
    );
  }

  // 6. Sheet editorial fallback: crisp 3x3 spreadsheet grid
  if (item.kind === "sheet") {
    return (
      <div
        ref={hostRef}
        style={{
          height,
          borderRadius: 10,
          background: "#F4F4F5",
          padding: "7px 7px 0",
          display: "flex",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            flex: 1,
            borderRadius: "6px 6px 0 0",
            background: "#FFFFFF",
            border: "0.5px solid #E4E4E7",
            borderBottom: "none",
            padding: 5,
            display: "flex",
            flexDirection: "column",
            gap: 3,
            overflow: "hidden",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: 7.5, fontWeight: 700, letterSpacing: "0.03em", color: "#18181B" }}>
              表格
            </span>
            <span style={{ fontSize: 7, fontWeight: 600, color: "#A1A1AA" }}>3×3</span>
          </div>
          <div
            style={{
              flex: 1,
              display: "grid",
              gridTemplateColumns: "1fr 1fr 1fr",
              gridTemplateRows: "repeat(3, 1fr)",
              gap: 2,
            }}
          >
            {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((idx) => {
              const isHeader = idx < 3;
              const isFirstCol = idx % 3 === 0;
              return (
                <div
                  key={idx}
                  style={{
                    borderRadius: 2.5,
                    background: isHeader ? "#F4F4F5" : "#FAFAFA",
                    border: "0.5px solid #E4E4E7",
                    display: "flex",
                    alignItems: "center",
                    padding: "0 3px",
                  }}
                >
                  <div
                    style={{
                      height: 2,
                      width: isHeader ? "65%" : isFirstCol ? "55%" : "45%",
                      borderRadius: 99,
                      background: isHeader ? "#71717A" : "#D4D4D8",
                    }}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  // 7. Slide editorial fallback: crisp 16:9 miniature presentation slide
  if (item.kind === "slide") {
    return (
      <div
        ref={hostRef}
        style={{
          height,
          borderRadius: 10,
          background: "#F4F4F5",
          padding: 7,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            width: "100%",
            height: "100%",
            borderRadius: 6,
            background: "#FFFFFF",
            border: "0.5px solid #E4E4E7",
            boxShadow: "0 2px 6px rgba(24,24,27,0.05)",
            padding: "6px 7px",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ height: 3.5, width: "54%", borderRadius: 99, background: "#18181B" }} />
            <span style={{ fontSize: 7, fontWeight: 700, color: "#A1A1AA" }}>01</span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1.1fr 0.9fr", gap: 5, flex: 1, marginTop: 6 }}>
            <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", gap: 3 }}>
              <div style={{ height: 2, width: "92%", borderRadius: 99, background: "#D4D4D8" }} />
              <div style={{ height: 2, width: "78%", borderRadius: 99, background: "#E4E4E7" }} />
              <div style={{ height: 2, width: "60%", borderRadius: 99, background: "#E4E4E7" }} />
            </div>
            <div
              style={{
                borderRadius: 4,
                background: "#FAFAFA",
                border: "0.5px solid #E4E4E7",
                padding: 4,
                display: "flex",
                alignItems: "flex-end",
                justifyContent: "space-around",
                gap: 2,
              }}
            >
              <div style={{ width: 4, height: "42%", borderRadius: 1.5, background: "#D4D4D8" }} />
              <div style={{ width: 4, height: "75%", borderRadius: 1.5, background: "#71717A" }} />
              <div style={{ width: 4, height: "58%", borderRadius: 1.5, background: "#18181B" }} />
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 8. Code editorial fallback: miniature monochrome editor with gutter + indented tokens
  if (item.kind === "code") {
    return (
      <div
        ref={hostRef}
        style={{
          height,
          borderRadius: 10,
          background: "#F4F4F5",
          padding: "7px 7px 0",
          display: "flex",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            flex: 1,
            borderRadius: "6px 6px 0 0",
            background: "#FFFFFF",
            border: "0.5px solid #E4E4E7",
            borderBottom: "none",
            padding: "5px 6px",
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", paddingBottom: 3, borderBottom: "0.5px solid #F4F4F5" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 2.5 }}>
              <span style={{ width: 4, height: 4, borderRadius: 99, background: "#D4D4D8" }} />
              <span style={{ width: 4, height: 4, borderRadius: 99, background: "#E4E4E7" }} />
              <span style={{ width: 4, height: 4, borderRadius: 99, background: "#E4E4E7" }} />
            </div>
            <span style={{ fontSize: 7, fontWeight: 700, letterSpacing: "0.04em", color: "#71717A" }}>
              CODE
            </span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 3.5 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <span style={{ fontSize: 6.5, color: "#A1A1AA", width: 7 }}>1</span>
              <div style={{ height: 2.5, width: "26%", borderRadius: 99, background: "#18181B" }} />
              <div style={{ height: 2.5, width: "38%", borderRadius: 99, background: "#D4D4D8" }} />
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <span style={{ fontSize: 6.5, color: "#A1A1AA", width: 7 }}>2</span>
              <div style={{ width: 6 }} />
              <div style={{ height: 2.5, width: "44%", borderRadius: 99, background: "#71717A" }} />
              <div style={{ height: 2.5, width: "20%", borderRadius: 99, background: "#E4E4E7" }} />
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <span style={{ fontSize: 6.5, color: "#A1A1AA", width: 7 }}>3</span>
              <div style={{ width: 6 }} />
              <div style={{ height: 2.5, width: "52%", borderRadius: 99, background: "#D4D4D8" }} />
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <span style={{ fontSize: 6.5, color: "#A1A1AA", width: 7 }}>4</span>
              <div style={{ height: 2.5, width: "18%", borderRadius: 99, background: "#18181B" }} />
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 9. Design / Board empty fallback: dot-grid canvas + monochrome wireframe nodes
  if (item.kind === "design" || item.kind === "board") {
    return (
      <div
        ref={hostRef}
        style={{
          height,
          borderRadius: 10,
          backgroundColor: "#FAFAFA",
          backgroundImage: "radial-gradient(#D4D4D8 0.75px, transparent 0.75px)",
          backgroundSize: "8px 8px",
          border: "0.5px solid #E4E4E7",
          position: "relative",
          padding: 7,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            position: "absolute",
            top: 12,
            left: 10,
            width: "42%",
            height: 24,
            borderRadius: 5,
            background: "#FFFFFF",
            border: "0.5px solid #D4D4D8",
            boxShadow: "0 1px 4px rgba(24,24,27,0.05)",
            padding: "4px 5px",
            display: "flex",
            flexDirection: "column",
            gap: 2.5,
          }}
        >
          <div style={{ height: 2, width: "70%", borderRadius: 99, background: "#18181B" }} />
          <div style={{ height: 2, width: "48%", borderRadius: 99, background: "#D4D4D8" }} />
        </div>
        <div
          style={{
            position: "absolute",
            bottom: 11,
            right: 10,
            width: "46%",
            height: 26,
            borderRadius: 5,
            background: "#FFFFFF",
            border: "0.5px solid #D4D4D8",
            boxShadow: "0 1px 4px rgba(24,24,27,0.05)",
            padding: "4px 5px",
            display: "flex",
            flexDirection: "column",
            gap: 2.5,
          }}
        >
          <div style={{ height: 2, width: "62%", borderRadius: 99, background: "#71717A" }} />
          <div style={{ height: 2, width: "84%", borderRadius: 99, background: "#E4E4E7" }} />
        </div>
        <span
          style={{
            position: "absolute",
            top: 5,
            right: 6,
            fontSize: 7.5,
            fontWeight: 700,
            color: "#71717A",
            background: "rgba(255,255,255,0.88)",
            padding: "1px 4px",
            borderRadius: 4,
          }}
        >
          {item.kind === "design" ? "UI 画布" : "白板"}
        </span>
      </div>
    );
  }

  // 10. Real Document text excerpt OR crisp miniature text-line paper fallback
  return (
    <div
      ref={hostRef}
      style={{
        height,
        borderRadius: 10,
        background: "#F4F4F5",
        padding: "7px 8px 0",
        display: "flex",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          flex: 1,
          borderRadius: "6px 6px 0 0",
          background: "#FFFFFF",
          border: "0.5px solid #E4E4E7",
          borderBottom: "none",
          padding: "6px 7px",
          boxShadow: "0 2px 8px rgba(24,24,27,0.05)",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          overflow: "hidden",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
          <span
            style={{
              fontSize: 8,
              fontWeight: 700,
              letterSpacing: "0.02em",
              color: isPdf ? "#18181B" : "#71717A",
              background: isPdf ? "#F4F4F5" : "transparent",
              padding: isPdf ? "1px 4px" : 0,
              borderRadius: 3,
            }}
          >
            {isPdf ? "PDF" : "文档"}
          </span>
          <div style={{ height: 2, width: 16, borderRadius: 99, background: "#E4E4E7" }} />
        </div>
        {preview?.kind === "text" ? (
          <div
            style={{
              fontSize: 7.5,
              lineHeight: 1.38,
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
          <div style={{ display: "flex", flexDirection: "column", gap: 3.5, paddingBottom: 5 }}>
            <div style={{ height: 3, width: "62%", borderRadius: 99, background: "#18181B", marginBottom: 1 }} />
            <div style={{ height: 2.2, width: "92%", borderRadius: 99, background: "#D4D4D8" }} />
            <div style={{ height: 2.2, width: "80%", borderRadius: 99, background: "#E4E4E7" }} />
            <div style={{ height: 2.2, width: "56%", borderRadius: 99, background: "#F4F4F5" }} />
          </div>
        )}
      </div>
    </div>
  );
}
