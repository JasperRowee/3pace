import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactElement } from "react";
import {
  Check, Copy, Download, Eye, File, FileArchive, FileAudio, FileCode2, FileImage,
  FileSpreadsheet, FileText, FileType2, FileVideo, Presentation, type LucideIcon,
} from "lucide-react";
import { classifyDeliverable, filterDeliverables, type DeliverableLike } from "@3pace/kernel/deliverables";

type Kind = ReturnType<typeof classifyDeliverable>;

/** Row shape: dedupe/filter keys plus optional kind and size. Full DeliverableItem satisfies it. */
export type PureDeliveryItem = DeliverableLike & {
  readonly kind?: Kind | null;
  readonly sizeBytes?: number | null;
};

/** `false` (or a rejected promise) = action failed → no ✓ flash. Caller owns error toasts. */
export type PureDeliveryActionResult = void | boolean | Promise<void | boolean>;

export interface PureDeliveryBarProps<T extends PureDeliveryItem = PureDeliveryItem> {
  /** FULL deliverable list for the turn/bubble (pre-filter). Never pre-slice: companion
   *  detection needs the anchor PDF/Office siblings present. */
  readonly items: readonly T[];
  readonly onPreview: (item: T) => void;
  /** Native file-object clipboard copy (not path text). */
  readonly onCopyFile: (item: T) => PureDeliveryActionResult;
  /** Native save/download. */
  readonly onDownload: (item: T) => PureDeliveryActionResult;
}

const KIND_ICON: Readonly<Record<Kind, LucideIcon>> = {
  pdf: FileType2,
  document: FileText,
  spreadsheet: FileSpreadsheet,
  presentation: Presentation,
  image: FileImage,
  markdown: FileText,
  html: FileCode2,
  code: FileCode2,
  archive: FileArchive,
  audio: FileAudio,
  video: FileVideo,
  other: File,
};

const COPIED_FLASH_MS = 1600;
const EMPTY: ReadonlySet<string> = new Set();
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

function rowKey(item: PureDeliveryItem, index: number): string {
  return item.id || item.path || `row-${index}`;
}

function isKind(value: unknown): value is Kind {
  return typeof value === "string" && Object.hasOwn(KIND_ICON, value);
}

function resolveKind(item: PureDeliveryItem): Kind {
  if (isKind(item.kind)) return item.kind;
  return classifyDeliverable(item.name.trim() || item.path);
}

function displayName(item: PureDeliveryItem): string {
  const named = item.name.trim();
  if (named) return named;
  const raw = item.path.trim();
  if (URL_SCHEME.test(raw)) {
    let pathname: string;
    let fallbackHost = "";
    try {
      const url = new URL(raw);
      pathname = url.pathname;
      fallbackHost = url.hostname;
    } catch {
      const cut = raw.search(/[?#]/);
      pathname = cut === -1 ? raw : raw.slice(0, cut);
    }
    const segments = pathname.replace(/\/+$/, "").split("/");
    let last = segments[segments.length - 1] ?? "";
    try {
      last = decodeURIComponent(last);
    } catch {
      /* keep raw segment */
    }
    const trimmed = last.trim();
    return trimmed || fallbackHost || item.path;
  }
  const segments = item.path.split(/[\\/]/);
  const last = segments[segments.length - 1]?.trim();
  return last || item.path;
}

function formatSize(bytes: number | null | undefined): string | null {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${Math.trunc(bytes)} B`;
  const units = ["KB", "MB", "GB"] as const;
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const unit = units[unitIndex] ?? "GB";
  return `${value.toFixed(value < 10 ? 1 : 0)} ${unit}`;
}

function stop(e: MouseEvent): void {
  e.stopPropagation();
}

interface ActionBtnProps {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly aria: string;
  readonly disabled?: boolean;
  readonly onClick: (e: MouseEvent<HTMLButtonElement>) => void;
}

function ActionBtn({ icon: Icon, label, aria, disabled, onClick }: ActionBtnProps): ReactElement {
  return (
    <button
      type="button"
      aria-label={aria}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex h-6 items-center gap-1 rounded-[5px] border-0 bg-transparent px-1.5 text-[11.5px] text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50"
    >
      <Icon size={12.5} aria-hidden />
      {label}
    </button>
  );
}

export function PureDeliveryBar<T extends PureDeliveryItem>(
  props: PureDeliveryBarProps<T>,
): ReactElement | null {
  const { items, onPreview, onCopyFile, onDownload } = props;
  const visible = useMemo(() => filterDeliverables(items), [items]);
  const [busy, setBusy] = useState<ReadonlySet<string>>(EMPTY);
  const [copied, setCopied] = useState<ReadonlySet<string>>(EMPTY);
  const busyRef = useRef(new Set<string>());
  const copiedRef = useRef(new Set<string>());
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    const timers = timersRef.current;
    return () => {
      aliveRef.current = false;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  if (visible.length === 0) return null;

  function clearCopied(key: string): void {
    const prevTimer = timersRef.current.get(key);
    if (prevTimer !== undefined) {
      clearTimeout(prevTimer);
      timersRef.current.delete(key);
    }
    if (copiedRef.current.delete(key) && aliveRef.current) {
      setCopied(new Set(copiedRef.current));
    }
  }

  async function run(action: "copy" | "download", item: T, key: string): Promise<void> {
    const k = `${action}:${key}`;
    if (busyRef.current.has(k)) return;
    if (action === "copy") clearCopied(key);
    busyRef.current.add(k);
    setBusy(new Set(busyRef.current));
    let ok = false;
    try {
      ok = (await (action === "copy" ? onCopyFile(item) : onDownload(item))) !== false;
    } catch {
      ok = false;
    } finally {
      busyRef.current.delete(k);
      if (aliveRef.current) setBusy(new Set(busyRef.current));
    }
    if (ok && action === "copy" && aliveRef.current) {
      const prevTimer = timersRef.current.get(key);
      if (prevTimer !== undefined) clearTimeout(prevTimer);
      copiedRef.current.add(key);
      setCopied(new Set(copiedRef.current));
      const timer = setTimeout(() => {
        timersRef.current.delete(key);
        if (copiedRef.current.delete(key) && aliveRef.current) {
          setCopied(new Set(copiedRef.current));
        }
      }, COPIED_FLASH_MS);
      timersRef.current.set(key, timer);
    }
  }

  return (
    <div
      role="list"
      aria-label="交付文件"
      className="mt-2 flex flex-col pt-1.5"
      style={{ background: "var(--bg-elevated)", borderTop: "0.5px solid var(--edge-hairline)" }}
    >
      {visible.map((item, i) => {
        const key = rowKey(item, i);
        const name = displayName(item);
        const Icon = KIND_ICON[resolveKind(item)];
        const size = formatSize(item.sizeBytes);
        const isCopied = copied.has(key);
        return (
          <div
            role="listitem"
            key={key}
            className="group flex h-8 min-w-0 items-center gap-2 rounded-md px-1.5 hover:bg-[var(--bg-hover)]"
          >
            <Icon size={14} aria-hidden className="shrink-0 text-[var(--ink-secondary)]" />
            <span title={item.path} className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--ink-primary)]">
              {name}
            </span>
            {size && (
              <span className="shrink-0 font-[family-name:var(--font-mono)] text-[11px] tabular-nums text-[var(--ink-muted)]">
                {size}
              </span>
            )}
            <div className="flex shrink-0 items-center gap-0.5">
              <ActionBtn
                icon={Eye}
                label="预览"
                aria={`预览 ${name}`}
                onClick={(e) => { stop(e); onPreview(item); }}
              />
              <ActionBtn
                icon={isCopied ? Check : Copy}
                label={isCopied ? "已复制" : "复制"}
                aria={isCopied ? `已复制文件 ${name}` : `复制文件 ${name}`}
                disabled={busy.has(`copy:${key}`)}
                onClick={(e) => { stop(e); void run("copy", item, key); }}
              />
              <ActionBtn
                icon={Download}
                label="下载"
                aria={`下载 ${name}`}
                disabled={busy.has(`download:${key}`)}
                onClick={(e) => { stop(e); void run("download", item, key); }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
