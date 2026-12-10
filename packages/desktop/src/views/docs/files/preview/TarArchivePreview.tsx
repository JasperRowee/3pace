/**
 * Track 9: TAR / TAR.GZ directory tree with on-demand entry preview, entirely in the renderer (no disk writes).
 * The listing is a streaming scan (bodies are skipped, never buffered); one entry is read on demand — a single
 * HTTP Range request for plain .tar, or a second streaming pass that stops right after the entry for .tar.gz.
 * Every read is abortable and bounded (transfer, decompressed and entry budgets). Unsafe paths are hidden.
 */
import { Download, FileText, Folder, Loader2, ShieldAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { resolveApiUrl } from "../fileCenterApi";
import { classifyPreviewKind } from "../previewKind";
import { scanTarStream, TAR_MAX_INPUT_BYTES, TarLimitError, type TarEntry } from "../tarReader";
import { formatBytes } from "../vfs";

const TEXT_PREVIEW_MAX = 2 * 1024 * 1024;
/** Largest single entry extracted into memory for preview / download. */
export const TAR_ENTRY_MAX_BYTES = 64 * 1024 * 1024;

function isGzipName(name: string): boolean {
  return /\.(tgz|gz)$/i.test(name);
}

/** Reads one entry: Range request for plain tar (falls back to a bounded stream when Range is unsupported). */
async function readTarEntryBytes(url: string, fileName: string, entry: TarEntry, signal: AbortSignal): Promise<Uint8Array> {
  if (entry.size > TAR_ENTRY_MAX_BYTES) throw new TarLimitError(`该文件过大（${formatBytes(entry.size)}），请下载整个压缩包`);
  if (entry.size === 0) return new Uint8Array();
  if (!isGzipName(fileName)) {
    const res = await fetch(resolveApiUrl(url), { signal, headers: { Range: `bytes=${entry.offset}-${entry.offset + entry.size - 1}` } });
    if (res.status === 206 && res.body) {
      const out = new Uint8Array(entry.size);
      const reader = res.body.getReader();
      let fill = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (fill + value.length > entry.size) {
          await reader.cancel().catch(() => {});
          throw new Error("服务器返回的分段长度不符");
        }
        out.set(value, fill);
        fill += value.length;
      }
      if (fill !== entry.size) throw new Error("条目读取不完整");
      return out;
    }
    await res.body?.cancel().catch(() => {});
  }
  const res = await fetch(resolveApiUrl(url), { signal });
  if (!res.ok || !res.body) throw new Error(`读取失败 (${res.status})`);
  const out = await scanTarStream(res.body, { signal, capture: entry });
  if (!out.captured) throw new Error("压缩包中找不到该文件");
  return out.captured;
}
const IMAGE_MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml" };

export function TarArchivePreview({
  url,
  fileName,
  sizeBytes,
  focusPath,
}: {
  url: string;
  fileName: string;
  sizeBytes?: number | null;
  /** Entry to select once listed (opened from the unified file list). */
  focusPath?: string | null;
}) {
  const [loaded, setLoaded] = useState(false);
  const [entries, setEntries] = useState<TarEntry[]>([]);
  const [rejected, setRejected] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<TarEntry | null>(null);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    const ctrl = new AbortController();
    setLoaded(false);
    setEntries([]);
    setSelected(null);
    setError(null);
    if (typeof sizeBytes === "number" && sizeBytes > TAR_MAX_INPUT_BYTES) {
      setError(`压缩包过大（${formatBytes(sizeBytes)}），请下载后用系统工具打开`);
      return;
    }
    void (async () => {
      try {
        const res = await fetch(resolveApiUrl(url), { signal: ctrl.signal });
        if (!res.ok) throw new Error(`读取失败 (${res.status})`);
        const len = Number(res.headers.get("content-length") ?? "0");
        if (len > TAR_MAX_INPUT_BYTES) {
          await res.body?.cancel().catch(() => {});
          throw new Error(`压缩包过大（${formatBytes(len)}），请下载后用系统工具打开`);
        }
        if (!res.body) throw new Error("读取失败：空响应");
        const { listing } = await scanTarStream(res.body, { signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        setLoaded(true);
        setEntries(listing.entries);
        setRejected(listing.rejected.length);
        const focus = focusPath ? listing.entries.find((e) => e.path.replace(/^\/+/, "") === focusPath) : undefined;
        if (focus) setSelected(focus);
        if (listing.truncated) setError("压缩包不完整，仅显示已读取的部分");
      } catch (err) {
        if (!ctrl.signal.aborted) setError(err instanceof Error ? err.message : "解析失败");
      }
    })();
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, sizeBytes]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? entries.filter((e) => e.path.toLowerCase().includes(q)) : entries;
  }, [entries, filter]);

  type EntryPreview =
    | { kind: "text"; text: string; name: string; data: Uint8Array }
    | { kind: "image"; mime: string; name: string; data: Uint8Array }
    | { kind: "binary"; name: string; data: Uint8Array };
  const [preview, setPreview] = useState<EntryPreview | null>(null);
  const [entryState, setEntryState] = useState<{ loading: boolean; error: string | null }>({ loading: false, error: null });
  useEffect(() => {
    setPreview(null);
    if (!selected || selected.type !== "file") {
      setEntryState({ loading: false, error: null });
      return;
    }
    const ctrl = new AbortController();
    setEntryState({ loading: true, error: null });
    void (async () => {
      try {
        const data = await readTarEntryBytes(url, fileName, selected, ctrl.signal);
        if (ctrl.signal.aborted) return;
        const name = selected.path.split("/").pop() ?? selected.path;
        const kind = classifyPreviewKind(name);
        const ext = name.split(".").pop()?.toLowerCase() ?? "";
        if ((kind === "text" || kind === "json" || kind === "csv") && data.length <= TEXT_PREVIEW_MAX) {
          setPreview({ kind: "text", text: new TextDecoder().decode(data), name, data });
        } else if (kind === "image" && IMAGE_MIME[ext]) {
          setPreview({ kind: "image", mime: IMAGE_MIME[ext]!, name, data });
        } else {
          setPreview({ kind: "binary", name, data });
        }
        setEntryState({ loading: false, error: null });
      } catch (err) {
        if (!ctrl.signal.aborted) setEntryState({ loading: false, error: err instanceof Error ? err.message : "读取失败" });
      }
    })();
    return () => ctrl.abort();
  }, [selected, url, fileName]);

  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!preview || preview.kind !== "image" || typeof URL.createObjectURL !== "function") {
      setBlobUrl(null);
      return;
    }
    const u = URL.createObjectURL(new Blob([preview.data as BlobPart], { type: preview.mime }));
    setBlobUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [preview]);

  const download = () => {
    if (!preview || typeof URL.createObjectURL !== "function") return;
    const u = URL.createObjectURL(new Blob([preview.data as BlobPart], { type: "application/octet-stream" }));
    const a = document.createElement("a");
    a.href = u;
    a.download = preview.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(u), 1000);
  };

  if (error && !loaded) {
    return <div data-preview-error className="p-4" style={{ fontSize: 12.5, color: "var(--status-danger)" }}>{error}</div>;
  }
  if (!loaded) {
    return (
      <div className="flex items-center gap-2 p-4" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
        <Loader2 size={13} className="animate-spin" /> 正在读取 {fileName}…
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0">
      <div className="flex w-[300px] shrink-0 flex-col" style={{ borderRight: "0.5px solid var(--edge-hairline)" }}>
        <div className="shrink-0 px-3 py-2" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="筛选文件名"
            className="w-full rounded-[10px] px-2.5 py-1 outline-none"
            style={{ fontSize: 12, background: "var(--bg-subtle)", color: "var(--ink-primary)", border: "0.5px solid var(--edge-hairline)" }}
          />
          <div className="tp-tabular mt-1.5" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
            {entries.length} 项
            {rejected > 0 ? (
              <span className="ml-2 inline-flex items-center gap-1" style={{ color: "var(--status-warning)" }}>
                <ShieldAlert size={11} /> 已拦截 {rejected} 个不安全路径
              </span>
            ) : null}
          </div>
          {error ? <div style={{ fontSize: 11, color: "var(--status-warning)" }}>{error}</div> : null}
        </div>
        <ul className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-1">
          {shown.slice(0, 5000).map((e) => {
            const depth = filter ? 0 : e.path.split("/").length - 1;
            const name = filter ? e.path : (e.path.split("/").pop() ?? e.path);
            const active = selected?.path === e.path;
            return (
              <li
                key={e.path}
                data-archive-entry={e.path}
                onClick={() => setSelected(e)}
                className="flex cursor-pointer items-center gap-1.5 rounded-[8px] px-2"
                style={{ height: 26, paddingLeft: 8 + depth * 14, background: active ? "var(--bg-raised)" : undefined, fontSize: 12.5, color: "var(--ink-primary)" }}
              >
                {e.type === "dir" ? <Folder size={13} style={{ color: "#D97706", flexShrink: 0 }} /> : <FileText size={13} style={{ color: "var(--ink-tertiary)", flexShrink: 0 }} />}
                <span className="min-w-0 flex-1 truncate">{name}</span>
                {e.type === "file" ? <span className="tp-tabular shrink-0" style={{ fontSize: 11, color: "var(--ink-muted)" }}>{formatBytes(e.size)}</span> : null}
              </li>
            );
          })}
        </ul>
      </div>
      <div className="min-w-0 flex-1 overflow-auto">
        {entryState.error ? (
          <div data-preview-error className="p-6" style={{ fontSize: 12.5, color: "var(--status-danger)" }}>{entryState.error}</div>
        ) : entryState.loading ? (
          <div className="flex items-center gap-2 p-6" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
            <Loader2 size={13} className="animate-spin" /> 正在读取…
          </div>
        ) : !preview ? (
          <div className="p-6" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>选择左侧文件即可按需解压预览</div>
        ) : preview.kind === "text" ? (
          <pre data-archive-text className="m-0 whitespace-pre-wrap p-4 font-mono-code" style={{ fontSize: 12, color: "var(--ink-primary)" }}>{preview.text}</pre>
        ) : preview.kind === "image" && blobUrl ? (
          <div className="flex h-full items-center justify-center p-6">
            <img src={blobUrl} alt={preview.name} className="max-h-full max-w-full" style={{ border: "0.5px solid var(--edge-hairline)" }} />
          </div>
        ) : (
          <div className="flex flex-col items-start gap-3 p-6">
            <span style={{ fontSize: 13, color: "var(--ink-primary)" }}>{preview.name}</span>
            <span className="tp-tabular" style={{ fontSize: 12, color: "var(--ink-muted)" }}>{formatBytes(preview.data.length)} · 不支持内联预览</span>
            <button type="button" onClick={download} className="tp-press inline-flex cursor-pointer items-center gap-1.5 rounded-full border-0 px-3 py-1" style={{ fontSize: 12, background: "var(--bg-elevated)", color: "var(--ink-secondary)", boxShadow: "inset 0 0 0 0.5px var(--edge-strong)" }}>
              <Download size={12} /> 下载此文件
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
