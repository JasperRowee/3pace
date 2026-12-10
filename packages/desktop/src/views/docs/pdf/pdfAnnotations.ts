/**
 * Independent JSON annotation layer for hosted PDFs (schema v1), stored in the pdf doc's `content`
 * so Vault versions / trash / restore cover it with no backend change.
 *
 * Coordinates are PDF user space (points, origin bottom-left, unrotated page), so annotations survive
 * zoom, rotation and DPR changes.
 */

export type PdfRect = [number, number, number, number];
export type PdfPoint = [number, number];
export type AnnotationTone = "neutral" | "warn" | "danger";

interface AnnotationBase {
  id: string;
  /** 1-based page number */
  page: number;
  createdAt: number;
  author: string;
  note?: string;
  tone: AnnotationTone;
}

export type PdfAnnotation = AnnotationBase &
  (
    | { type: "highlight" | "underline"; rects: PdfRect[] }
    | { type: "ink"; strokes: PdfPoint[][]; width: number }
    | { type: "stamp"; src: string; rect: PdfRect; label?: string }
  );

export interface PdfAnnotationDocV1 {
  v: 1;
  kind: "pdf-annotations";
  items: PdfAnnotation[];
}

export const MAX_ANNOTATIONS = 5000;
export const MAX_ANNOTATION_BYTES = 2 * 1024 * 1024;
export const MAX_STAMP_DATA_URL_BYTES = 512 * 1024;

/** Semantic tone → design token (never a hard-coded hex). */
export const ANNOTATION_TONE_VAR: Record<AnnotationTone, string> = {
  neutral: "var(--ink-primary)",
  warn: "var(--status-warning)",
  danger: "var(--status-danger)",
};

export function emptyAnnotationDoc(): PdfAnnotationDocV1 {
  return { v: 1, kind: "pdf-annotations", items: [] };
}

const isNum = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const isRect = (r: unknown): r is PdfRect => Array.isArray(r) && r.length === 4 && r.every(isNum);
const isPoint = (p: unknown): p is PdfPoint => Array.isArray(p) && p.length === 2 && p.every(isNum);
const TONES = new Set<AnnotationTone>(["neutral", "warn", "danger"]);

const STAMP_ATTACHMENT_RE = /^\/api\/attachments\/[A-Za-z0-9_-]+\/[^/?#\\]+$/;
const STAMP_DATA_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

/** Stamp / signature images: local attachment urls or small raster data urls only (no svg, remote, file). */
export function isSafeStampSrc(src: unknown): src is string {
  if (typeof src !== "string") return false;
  if (STAMP_ATTACHMENT_RE.test(src)) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(src);
    } catch {
      return false;
    }
    return !decoded.includes("..") && !decoded.includes("\\");
  }
  return src.length <= MAX_STAMP_DATA_URL_BYTES && STAMP_DATA_RE.test(src);
}

function normalizeAnnotation(raw: unknown): PdfAnnotation | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as Record<string, unknown>;
  if (typeof a.id !== "string" || !a.id) return null;
  if (!isNum(a.page) || a.page < 1 || !Number.isInteger(a.page)) return null;
  const base: AnnotationBase = {
    id: a.id,
    page: a.page,
    createdAt: isNum(a.createdAt) ? a.createdAt : 0,
    author: typeof a.author === "string" ? a.author : "",
    tone: TONES.has(a.tone as AnnotationTone) ? (a.tone as AnnotationTone) : "neutral",
    ...(typeof a.note === "string" && a.note ? { note: a.note } : {}),
  };
  switch (a.type) {
    case "highlight":
    case "underline": {
      if (!Array.isArray(a.rects) || a.rects.length === 0 || !a.rects.every(isRect)) return null;
      return { ...base, type: a.type, rects: a.rects as PdfRect[] };
    }
    case "ink": {
      if (!Array.isArray(a.strokes) || a.strokes.length === 0) return null;
      const strokes = (a.strokes as unknown[]).filter(
        (s): s is PdfPoint[] => Array.isArray(s) && s.length > 0 && s.every(isPoint),
      );
      if (strokes.length === 0) return null;
      return { ...base, type: "ink", strokes, width: isNum(a.width) && a.width > 0 ? Math.min(a.width, 24) : 1.5 };
    }
    case "stamp": {
      if (!isRect(a.rect) || !isSafeStampSrc(a.src)) return null;
      return { ...base, type: "stamp", src: a.src, rect: a.rect, ...(typeof a.label === "string" ? { label: a.label } : {}) };
    }
    default:
      return null;
  }
}

/**
 * Parse doc content. Empty → empty writable set. Anything that is not a v1 annotation doc (plain notes,
 * corrupt JSON, a future version) → read-only empty set, so the viewer never overwrites foreign content.
 */
export function parseAnnotationDoc(content: string | null | undefined): { doc: PdfAnnotationDocV1; writable: boolean } {
  if (typeof content !== "string" || !content.trim()) return { doc: emptyAnnotationDoc(), writable: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { doc: emptyAnnotationDoc(), writable: false };
  }
  const p = parsed as Partial<PdfAnnotationDocV1> | null;
  if (!p || typeof p !== "object" || p.kind !== "pdf-annotations" || p.v !== 1 || !Array.isArray(p.items)) {
    return { doc: emptyAnnotationDoc(), writable: false };
  }
  const items: PdfAnnotation[] = [];
  const seen = new Set<string>();
  for (const raw of p.items.slice(0, MAX_ANNOTATIONS)) {
    const a = normalizeAnnotation(raw);
    if (a && !seen.has(a.id)) {
      seen.add(a.id);
      items.push(a);
    }
  }
  return { doc: { v: 1, kind: "pdf-annotations", items }, writable: true };
}

/**
 * Line-stable JSON: one annotation per line, each line ends with "," and the array closes with a `null`
 * sentinel (dropped on parse). Adding / removing / changing one annotation therefore changes exactly one line,
 * so the Vault's line hunks (Track 0 InlineDiffHunk) map 1:1 to annotations for per-item AI review.
 */
export function serializeAnnotationDoc(doc: PdfAnnotationDocV1): string {
  const lines = doc.items.map((a) => `${JSON.stringify(a)},`);
  return ['{"v":1,"kind":"pdf-annotations","items":[', ...lines, "null]}"].join("\n");
}

/** One serialized annotation line (trailing comma allowed) → annotation, or null for any other line. */
export function parseAnnotationLine(line: string): PdfAnnotation | null {
  const t = line.trim().replace(/,$/, "");
  if (!t.startsWith("{") || !t.endsWith("}")) return null;
  try {
    return normalizeAnnotation(JSON.parse(t));
  } catch {
    return null;
  }
}

export function addAnnotation(
  doc: PdfAnnotationDocV1,
  ann: PdfAnnotation,
): { ok: true; doc: PdfAnnotationDocV1 } | { ok: false; reason: "too_many" | "too_large" | "invalid" } {
  const normalized = normalizeAnnotation(ann);
  if (!normalized) return { ok: false, reason: "invalid" };
  if (doc.items.length >= MAX_ANNOTATIONS) return { ok: false, reason: "too_many" };
  const next: PdfAnnotationDocV1 = { ...doc, items: [...doc.items.filter((a) => a.id !== normalized.id), normalized] };
  if (new TextEncoder().encode(serializeAnnotationDoc(next)).byteLength > MAX_ANNOTATION_BYTES) {
    return { ok: false, reason: "too_large" };
  }
  return { ok: true, doc: next };
}

export function removeAnnotation(doc: PdfAnnotationDocV1, id: string): PdfAnnotationDocV1 {
  return { ...doc, items: doc.items.filter((a) => a.id !== id) };
}

/** Moves / resizes a stamp: same id, new PDF rect (validated). null = not a stamp, unknown id or invalid rect. */
export function updateAnnotationRect(doc: PdfAnnotationDocV1, id: string, rect: PdfRect): PdfAnnotationDocV1 | null {
  const cur = doc.items.find((a) => a.id === id);
  if (!cur || cur.type !== "stamp" || !isRect(rect)) return null;
  const next = normalizeAnnotation({ ...cur, rect: [...rect] as PdfRect });
  if (!next) return null;
  return { ...doc, items: doc.items.map((a) => (a.id === id ? next : a)) };
}

export function annotationsOnPage(doc: PdfAnnotationDocV1, page: number): PdfAnnotation[] {
  return doc.items.filter((a) => a.page === page);
}

export function newAnnotationId(): string {
  const rnd =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `ann_${Date.now().toString(36)}_${rnd}`;
}

/* ------------------------------------------------------------------ */
/* coordinates                                                        */
/* ------------------------------------------------------------------ */

export interface ViewportGeometry {
  /** Unrotated page width / height in PDF points */
  width: number;
  height: number;
  rotation: 0 | 90 | 180 | 270;
  scale: number;
}

/** PDF user space (origin bottom-left, unrotated) → viewport CSS px (origin top-left, rotated). */
export function toViewportPoint([x, y]: PdfPoint, g: ViewportGeometry): PdfPoint {
  const { width: w, height: h, scale: s } = g;
  switch (g.rotation) {
    case 90:
      return [y * s, x * s];
    case 180:
      return [(w - x) * s, y * s];
    case 270:
      return [(h - y) * s, (w - x) * s];
    default:
      return [x * s, (h - y) * s];
  }
}

/** Inverse of toViewportPoint. */
export function toPdfPoint([vx, vy]: PdfPoint, g: ViewportGeometry): PdfPoint {
  const { width: w, height: h, scale: s } = g;
  const X = vx / s;
  const Y = vy / s;
  switch (g.rotation) {
    case 90:
      return [Y, X];
    case 180:
      return [w - X, Y];
    case 270:
      return [w - Y, h - X];
    default:
      return [X, h - Y];
  }
}

/** PDF rect → viewport box {left, top, width, height}. */
export function rectToViewportBox(rect: PdfRect, g: ViewportGeometry): { left: number; top: number; width: number; height: number } {
  const a = toViewportPoint([rect[0], rect[1]], g);
  const b = toViewportPoint([rect[2], rect[3]], g);
  const left = Math.min(a[0], b[0]);
  const top = Math.min(a[1], b[1]);
  return { left, top, width: Math.abs(a[0] - b[0]), height: Math.abs(a[1] - b[1]) };
}

/** Viewport box (CSS px relative to the page) → normalized PDF rect [x0, y0, x1, y1]. */
export function viewportBoxToRect(box: { left: number; top: number; width: number; height: number }, g: ViewportGeometry): PdfRect {
  const a = toPdfPoint([box.left, box.top], g);
  const b = toPdfPoint([box.left + box.width, box.top + box.height], g);
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
}

/** Ramer–Douglas–Peucker polyline simplification (keeps both endpoints). */
export function simplifyStroke(points: PdfPoint[], tolerance = 0.75): PdfPoint[] {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const [x1, y1] = points[s]!;
    const [x2, y2] = points[e]!;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    let maxD = -1;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const [px, py] = points[i]!;
      const d = Math.abs(dy * px - dx * py + x2 * y1 - y2 * x1) / len;
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (idx >= 0 && maxD > tolerance) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return points.filter((_, i) => keep[i] === 1);
}

/* ------------------------------------------------------------------ */
/* stamp drag / resize (viewport px, clamped to the page)             */
/* ------------------------------------------------------------------ */

export interface ViewportBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Page size in viewport px for the geometry (rotation swaps axes). */
export function pageViewportSize(g: ViewportGeometry): { width: number; height: number } {
  const swap = g.rotation === 90 || g.rotation === 270;
  return { width: (swap ? g.height : g.width) * g.scale, height: (swap ? g.width : g.height) * g.scale };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/**
 * Move: translate, kept fully inside the page. Resize (bottom-right handle): aspect ratio locked, grows by the
 * mean of dx / dy, never below `minPx` nor past the page edge.
 */
export function transformStampBox(
  box: ViewportBox,
  op: { kind: "move" | "resize"; dx: number; dy: number },
  bounds: { width: number; height: number },
  minPx = 24,
): ViewportBox {
  if (op.kind === "move") {
    return {
      left: clamp(box.left + op.dx, 0, bounds.width - box.width),
      top: clamp(box.top + op.dy, 0, bounds.height - box.height),
      width: box.width,
      height: box.height,
    };
  }
  const ratio = box.width > 0 ? box.height / box.width : 1;
  const maxW = Math.min(bounds.width - box.left, (bounds.height - box.top) / ratio);
  const width = clamp(box.width + (op.dx + op.dy) / 2, Math.min(minPx, maxW), maxW);
  return { left: box.left, top: box.top, width, height: width * ratio };
}
