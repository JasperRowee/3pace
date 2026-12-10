/**
 * The ONE hosted-image decision shared by the desktop image editor (which docs open in image mode) and the server
 * (design target, AI edit layer, `/image-revision`): a raster file doc in a format the app hosts and the renderer
 * decodes. Case-insensitive MIME (parameters stripped, common aliases folded) is authoritative; a missing or generic
 * MIME falls back to the file extension. SVG (active content) is excluded explicitly — by MIME or by name — and
 * HEIC / TIFF (not decodable by the renderer) are simply not hosted.
 */
export type HostedImageMime = "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "image/bmp" | "image/avif";

export const HOSTED_IMAGE_EXT: Readonly<Record<string, HostedImageMime>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  avif: "image/avif",
};
/** Lookups go through Maps (own whitelist keys only): `photo.constructor` / `fileMime: "__proto__"` never hit Object.prototype. */
const EXT_TO_MIME = new Map<string, HostedImageMime>(Object.entries(HOSTED_IMAGE_EXT));
const HOSTED = new Set<string>(EXT_TO_MIME.values());
const ALIASES = new Map<string, HostedImageMime>([
  ["image/jpg", "image/jpeg"],
  ["image/pjpeg", "image/jpeg"],
  ["image/x-ms-bmp", "image/bmp"],
  ["image/x-bmp", "image/bmp"],
]);
/** MIME values that say nothing about the format: the extension decides */
const GENERIC = new Set(["", "application/octet-stream", "binary/octet-stream", "application/unknown"]);
const SVG_EXT = new Set(["svg", "svgz"]);

export function normalizeImageMime(raw: string | null | undefined): string {
  const m = String(raw ?? "").split(";")[0]!.trim().toLowerCase();
  return ALIASES.get(m) ?? m;
}

/** Hosted raster MIME of a file (by MIME, else extension), or null — never SVG. */
export function hostedImageMimeOf(file: { fileMime?: string | null; fileName?: string | null }): HostedImageMime | null {
  const mime = normalizeImageMime(file.fileMime);
  const ext = String(file.fileName ?? "").toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  if (mime.startsWith("image/svg") || SVG_EXT.has(ext)) return null;
  if (!GENERIC.has(mime)) return HOSTED.has(mime) ? (mime as HostedImageMime) : null;
  return EXT_TO_MIME.get(ext) ?? null;
}

/** A file doc (with its attachment) the image editor opens and `/image-revision` accepts. */
export function hostedImageDocMime(doc: { kind: string; fileAttachmentId?: string | null; fileMime?: string | null; fileName?: string | null }): HostedImageMime | null {
  if (doc.kind !== "file" || !doc.fileAttachmentId) return null;
  return hostedImageMimeOf(doc);
}
