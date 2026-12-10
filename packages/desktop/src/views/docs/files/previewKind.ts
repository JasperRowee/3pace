/**
 * Track 9 file center: the single file-type classifier for previews, rows and icons.
 *
 * Security boundary: HTML is never classified as a renderable document — it is shown as source text.
 * SVG is classified as an image because previews only ever render it through <img>, which never runs scripts.
 */
export type PreviewKind =
  | "folder"
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "office"
  | "spreadsheet"
  | "csv"
  | "json"
  | "text"
  | "zip"
  | "tar"
  | "binary";

const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "heic", "avif", "ico"]);
const VIDEO = new Set(["mp4", "mov", "webm", "m4v", "ogv"]);
const AUDIO = new Set(["mp3", "wav", "m4a", "ogg", "aac", "flac", "opus"]);
const OFFICE = new Set(["docx", "doc", "rtf", "odt", "pptx", "ppt", "key", "pages"]);
const SHEET = new Set(["xlsx", "xls", "ods", "numbers"]);
const CSV = new Set(["csv", "tsv"]);
const JSON_EXT = new Set(["json", "jsonl", "ndjson", "geojson"]);
const TEXT = new Set([
  "txt", "md", "markdown", "log", "out", "err", "html", "htm", "xml", "yaml", "yml", "toml", "ini", "conf", "cfg", "env",
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cc", "cpp", "hpp",
  "cs", "php", "sh", "zsh", "bash", "sql", "css", "scss", "less", "vue", "svelte", "lua", "r", "dart", "gradle", "lock",
  "gitignore", "dockerfile", "makefile", "proto", "graphql",
]);

export function isTarArchiveName(name: string): boolean {
  return /\.(tar|tar\.gz|tgz)$/i.test(name.trim());
}

export function fileExtension(name: string | null | undefined): string {
  const n = (name ?? "").trim().toLowerCase();
  if (/\.tar\.gz$/.test(n)) return "tar.gz";
  const dot = n.lastIndexOf(".");
  if (dot <= 0 || dot === n.length - 1) return "";
  return n.slice(dot + 1);
}

export function classifyPreviewKind(name: string, mime?: string | null): PreviewKind {
  if (isTarArchiveName(name)) return "tar";
  const ext = fileExtension(name);
  if (ext) {
    if (IMAGE.has(ext)) return "image";
    if (VIDEO.has(ext)) return "video";
    if (AUDIO.has(ext)) return "audio";
    if (ext === "pdf") return "pdf";
    if (OFFICE.has(ext)) return "office";
    if (SHEET.has(ext)) return "spreadsheet";
    if (CSV.has(ext)) return "csv";
    if (JSON_EXT.has(ext)) return "json";
    if (ext === "zip") return "zip";
    if (TEXT.has(ext)) return "text";
  }
  const m = (mime ?? "").toLowerCase().split(";")[0]!.trim();
  if (m) {
    if (m.startsWith("image/")) return "image";
    if (m.startsWith("video/")) return "video";
    if (m.startsWith("audio/")) return "audio";
    if (m === "application/pdf") return "pdf";
    if (m === "application/zip" || m === "application/x-zip-compressed") return "zip";
    if (m === "application/x-tar" || m === "application/gzip" || m === "application/x-gtar") return "tar";
    if (m === "text/csv" || m === "text/tab-separated-values") return "csv";
    if (m === "application/json") return "json";
    if (m.startsWith("text/")) return "text"; // includes text/html → source text, never rendered
  }
  if (!ext && !m) return "text";
  return "binary";
}
