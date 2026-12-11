import {
  Eye, File, FileArchive, FileAudio, FileCode2, FileImage, FileSpreadsheet, FileText,
  FileType, FileVideo, Forward, Globe, Presentation, type LucideIcon,
} from "lucide-react";
import {
  useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type JSX, type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { classifyDeliverable } from "@3pace/kernel/deliverables";

/** Equals kernel DeliverableKind (the package root has no type barrel). */
export type PureFileKind = ReturnType<typeof classifyDeliverable>;

export interface PureFileLinkFile {
  readonly name: string;
  readonly path: string;
  readonly kind?: PureFileKind | null;
}
export interface PureFileLinkProps<T extends PureFileLinkFile = PureFileLinkFile> {
  readonly file: T;
  readonly onPreview?: (file: T, label: string) => void;
  readonly onForward?: (file: T, label: string) => void;
}
export interface FileTypeVisual { readonly Icon: LucideIcon; readonly color: string; readonly label: string; }

const VISUALS = Object.freeze({
  pdf: { Icon: FileText, hue: "#C84B31", label: "PDF" },
  document: { Icon: FileText, hue: "#2563EB", label: "文档" },
  spreadsheet: { Icon: FileSpreadsheet, hue: "#15803D", label: "表格" },
  presentation: { Icon: Presentation, hue: "#C2410C", label: "演示文稿" },
  image: { Icon: FileImage, hue: "#7C3AED", label: "图片" },
  markdown: { Icon: FileType, hue: "#0F766E", label: "Markdown" },
  html: { Icon: Globe, hue: "#0369A1", label: "网页" },
  code: { Icon: FileCode2, hue: "#0369A1", label: "代码" },
  archive: { Icon: FileArchive, hue: "#B45309", label: "压缩包" },
  audio: { Icon: FileAudio, hue: "#DB2777", label: "音频" },
  video: { Icon: FileVideo, hue: "#4F46E5", label: "视频" },
  other: { Icon: File, hue: "var(--ink-secondary)", label: "文件" },
}) satisfies Record<PureFileKind, { readonly Icon: LucideIcon; readonly hue: string; readonly label: string }>;

const URL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const BASE_CLASS =
  "group/pfl mx-[2px] inline-flex max-w-full items-center gap-1 whitespace-nowrap border-0 bg-transparent p-0 align-middle font-medium leading-none";

export function fileTypeIcon(kind: PureFileKind): FileTypeVisual {
  const v = VISUALS[kind] ?? VISUALS.other;
  return { Icon: v.Icon, label: v.label, color: `color-mix(in srgb, ${v.hue} 88%, var(--ink-primary))` };
}

function fileLabel(file: PureFileLinkFile): string {
  const name = file.name.trim();
  if (name) return name;
  const trimmed = file.path.trim();
  const raw = (URL_SCHEME.test(trimmed) ? trimmed.replace(/[?#].*$/, "") : trimmed).replace(/[\\/]+$/, "");
  const tail = raw.slice(Math.max(raw.lastIndexOf("/"), raw.lastIndexOf("\\")) + 1);
  try { return decodeURIComponent(tail).trim(); } catch { return tail.trim(); }
}

function resolveKind(file: PureFileLinkFile, label: string): PureFileKind {
  if (file.kind) return file.kind;
  const k = classifyDeliverable(label);
  return k === "other" && file.path ? classifyDeliverable(file.path) : k;
}

export function PureFileLink<T extends PureFileLinkFile>(props: PureFileLinkProps<T>): JSX.Element | null {
  const { file, onPreview, onForward } = props;
  const label = fileLabel(file);
  const { Icon, color, label: kindLabel } = fileTypeIcon(resolveKind(file, label));
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ readonly top: number; readonly left: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);

  const actions: { readonly text: string; readonly Icon: LucideIcon; readonly fn: (f: T, l: string) => void }[] = [];
  if (onPreview) actions.push({ text: "预览", Icon: Eye, fn: onPreview });
  if (onForward) actions.push({ text: "转发", Icon: Forward, fn: onForward });
  const hasMenu = actions.length > 1;
  const menuOpen = open && hasMenu && label.length > 0;

  useLayoutEffect(() => {
    if (!menuOpen) {
      if (open) setOpen(false);
      setPos(null);
      return;
    }
    const trigger = triggerRef.current;
    const pop = popRef.current;
    if (!trigger || !pop) return;
    const t = trigger.getBoundingClientRect();
    const { width: w, height: h } = pop.getBoundingClientRect();
    const top = t.bottom + h + 8 > window.innerHeight ? Math.max(8, t.top - h - 6) : t.bottom + 6;
    const left = Math.max(8, Math.min(t.left, window.innerWidth - w - 8));
    pop.style.visibility = "visible";
    setPos({ top, left });
    pop.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [menuOpen, open]);

  useEffect(() => {
    if (!menuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (!t || (!triggerRef.current?.contains(t) && !popRef.current?.contains(t))) setOpen(false);
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    };
    const close = () => setOpen(false);
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [menuOpen]);

  if (!label) return null;

  const run = (fn: (f: T, l: string) => void) => { setOpen(false); fn(file, label); };
  const onMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Tab") { setOpen(false); return; }
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step || !popRef.current) return;
    e.preventDefault();
    const items = Array.from(popRef.current.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    if (!items.length) return;
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    items[idx === -1 ? (step > 0 ? 0 : items.length - 1) : (idx + step + items.length) % items.length]?.focus({ preventScroll: true });
  };

  const tooltip = file.path.trim() || label;
  const content = (
    <>
      <Icon size={14} strokeWidth={1.9} aria-hidden className="shrink-0" style={{ transform: "translateY(-0.5px)" }} />
      <span className="max-w-[280px] truncate leading-[1.2] underline-offset-[3px] group-hover/pfl:underline">{label}</span>
    </>
  );

  if (actions.length === 0) return <span title={tooltip} className={BASE_CLASS} style={{ color }}>{content}</span>;

  const popStyle: CSSProperties = {
    position: "fixed", top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos ? "visible" : "hidden",
    zIndex: "var(--z-popover)" as unknown as number, background: "var(--bg-elevated)",
    border: "0.5px solid var(--edge-hairline)", boxShadow: "var(--shadow-popover)", borderRadius: 10, padding: 4,
  };

  return (
    <>
      <button
        ref={triggerRef} type="button" title={tooltip} aria-label={`${kindLabel} ${label}`}
        aria-haspopup={hasMenu ? "menu" : undefined} aria-expanded={hasMenu ? menuOpen : undefined}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!hasMenu) { if (actions[0]) run(actions[0].fn); } else setOpen((v) => !v);
        }}
        className={`${BASE_CLASS} cursor-pointer rounded-[4px] outline-offset-2 focus-visible:outline-1 focus-visible:outline-solid focus-visible:outline-current`}
        style={{ color }}
      >{content}</button>
      {menuOpen && typeof document !== "undefined" ? createPortal(
        <div
          ref={popRef} role="menu" aria-label={label} onClick={(e) => e.stopPropagation()}
          onKeyDown={onMenuKeyDown} className="inline-flex items-center gap-0.5" style={popStyle}
        >
          {actions.map((a) => (
            <button
              key={a.text} type="button" role="menuitem" onClick={() => run(a.fn)}
              className="tp-press inline-flex h-[26px] cursor-pointer items-center gap-1 whitespace-nowrap rounded-[7px] border-0 bg-transparent px-2 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)] focus-visible:outline-none"
            ><a.Icon size={12} strokeWidth={1.9} aria-hidden />{a.text}</button>
          ))}
        </div>,
        document.body,
      ) : null}
    </>
  );
}
