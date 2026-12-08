import { DocSaveStatus } from "./DocSaveStatus";
import type { DocItem } from "@3pace/shared";
import { cn } from "@3pace/ui";
import {
  Bold,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Code,
  Code2,
  Copy,
  Download,
  FileDown,
  Forward,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  List,
  ListOrdered,
  ListTree,
  Loader2,
  Minus,
  Pilcrow,
  Quote,
  Redo2,
  Replace,
  Search,
  Strikethrough,
  Table,
  Undo2,
  X,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { copyItemsToSystemClipboard, desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { ForwardMessageModal, type ForwardMessageTarget } from "../messages/ForwardMessageModal.tsx";
import { buildMarkdownPrintHtml, exportHtmlAsVectorPdf } from "./docTemplates.ts";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

function resolveSafeImageSrc(rawUrl: string): string | null {
  const url = rawUrl.trim();
  if (!url) return null;
  if (/^https?:\/\/[^\s]+$/i.test(url)) return url;
  if (/^\/api\/[^\s]+$/i.test(url)) return `${API_ORIGIN}${url}`;
  if (/^data:image\/(png|jpe?g|gif|webp|svg\+xml|avif|bmp);base64,[A-Za-z0-9+/=]+$/i.test(url)) {
    return url;
  }
  return null;
}

function readImageFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

type DocMode = "edit" | "split" | "preview";
type BlockStyle = "p" | "h1" | "h2" | "h3";

interface HistoryEntry {
  text: string;
  selStart: number;
  selEnd: number;
}

interface OutlineHeading {
  level: 1 | 2 | 3;
  text: string;
  lineIndex: number;
  charOffset: number;
}

const BLOCK_STYLE_OPTIONS: Array<{ value: BlockStyle; label: string; previewSize: number; weight: number }> = [
  { value: "p", label: "正文", previewSize: 13, weight: 400 },
  { value: "h1", label: "标题 1", previewSize: 18, weight: 700 },
  { value: "h2", label: "标题 2", previewSize: 15.5, weight: 650 },
  { value: "h3", label: "标题 3", previewSize: 14, weight: 600 },
];

function extractHeadings(md: string): OutlineHeading[] {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: OutlineHeading[] = [];
  let offset = 0;
  let inFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
    } else if (!inFence) {
      const m = /^(#{1,3})\s+(.+)$/.exec(line);
      if (m?.[1] && m[2]) {
        const clean = m[2]
          .replace(/\*\*(.*?)\*\*/g, "$1")
          .replace(/~~(.*?)~~/g, "$1")
          .replace(/`([^`]+)`/g, "$1")
          .trim();
        if (clean) {
          out.push({
            level: m[1].length as 1 | 2 | 3,
            text: clean,
            lineIndex: i,
            charOffset: offset,
          });
        }
      }
    }
    offset += line.length + 1;
  }
  return out;
}

function detectBlockStyleAt(text: string, pos: number): BlockStyle {
  const lineStart = text.lastIndexOf("\n", Math.max(0, pos - 1)) + 1;
  const lineEndIdx = text.indexOf("\n", pos);
  const line = text.slice(lineStart, lineEndIdx === -1 ? text.length : lineEndIdx);
  if (/^###\s/.test(line)) return "h3";
  if (/^##\s/.test(line)) return "h2";
  if (/^#\s/.test(line)) return "h1";
  return "p";
}

function countWordsAndChars(text: string): { words: number; chars: number; readMins: number } {
  const plain = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#*_~`>|[\]()-]/g, " ")
    .trim();
  const chars = text.replace(/\r?\n/g, "").length;
  if (!plain) return { words: 0, chars, readMins: 0 };
  const cjkMatches = plain.match(/[\u4E00-\u9FFF\u3400-\u4DBF\u3040-\u30FF\uAC00-\uD7AF]/g) ?? [];
  const latinMatches = plain
    .replace(/[\u4E00-\u9FFF\u3400-\u4DBF\u3040-\u30FF\uAC00-\uD7AF]/g, " ")
    .match(/[A-Za-z0-9_]+/g) ?? [];
  const words = cjkMatches.length + latinMatches.length;
  const readMins = words === 0 ? 0 : Math.max(1, Math.ceil(words / 300));
  return { words, chars, readMins };
}

function DocCodeBlock({ lang, code, isDark }: { lang: string; code: string; isDark: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div
      className="my-3 overflow-hidden rounded-[6px]"
      style={{
        background: isDark ? "#151619" : "#F8F9FA",
        border: isDark ? "1px solid rgba(255,255,255,0.09)" : "1px solid #E5E7EB",
      }}
    >
      <div
        className="flex h-7 items-center justify-between px-3"
        style={{
          borderBottom: isDark ? "1px solid rgba(255,255,255,0.07)" : "1px solid #E5E7EB",
          fontSize: 11,
          color: isDark ? "#9CA3AF" : "#6B7280",
        }}
      >
        <span className="font-mono-code">{lang || "code"}</span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(code);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1400);
          }}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-black/5"
          style={{ fontSize: 11, cursor: "pointer" }}
        >
          {copied ? <Check size={11} /> : <Copy size={11} />}
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre
        className="font-mono-code overflow-x-auto px-3.5 py-3"
        style={{
          margin: 0,
          fontSize: 12.5,
          lineHeight: 1.6,
          color: isDark ? "#E5E7EB" : "#1F2937",
        }}
      >
        {code}
      </pre>
    </div>
  );
}

function renderInlineMarkdown(text: string, keyBase: string, isDark: boolean): ReactNode[] {
  const out: ReactNode[] = [];
  const re =
    /(`[^`]+`)|(!\[([^\]]*)\]\(([^)\s]+)\))|(\*\*[^*]+\*\*)|(~~[^~]+~~)|(\*(?!\s|\*)((?:\*\*[^*\n]+\*\*|`[^`\n]+`|[^*\n])+?)(?<!\s)\*)|(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let last = 0;
  let idx = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = `${keyBase}-${idx++}`;
    const tok = m[0];
    if (m[1]) {
      out.push(
        <code
          key={key}
          className="font-mono-code rounded px-1.5 py-0.5"
          style={{
            background: isDark ? "rgba(255,255,255,0.08)" : "#F1F3F4",
            color: isDark ? "#F3F4F6" : "#1F2937",
            fontSize: "0.88em",
          }}
        >
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (m[2] && m[4]) {
      const safeSrc = resolveSafeImageSrc(m[4]);
      const alt = m[3] || "图片";
      if (safeSrc) {
        out.push(
          <img
            key={key}
            src={safeSrc}
            alt={alt}
            loading="lazy"
            className="my-2 block max-w-full rounded-[6px]"
            style={{
              maxHeight: 460,
              objectFit: "contain",
              border: isDark ? "1px solid rgba(255,255,255,0.1)" : "1px solid #E5E7EB",
            }}
          />,
        );
      } else {
        out.push(tok);
      }
    } else if (m[5]) {
      out.push(
        <strong key={key} style={{ fontWeight: 550 }}>
          {renderInlineMarkdown(tok.slice(2, -2), key, isDark)}
        </strong>,
      );
    } else if (m[6]) {
      out.push(
        <del key={key} style={{ opacity: 0.6 }}>
          {renderInlineMarkdown(tok.slice(2, -2), key, isDark)}
        </del>,
      );
    } else if (m[7] && m[8] !== undefined) {
      out.push(
        <em key={key}>
          {renderInlineMarkdown(m[8], key, isDark)}
        </em>,
      );
    } else if (m[9] && m[10] && m[11]) {
      const href = m[11];
      out.push(
        <a
          key={key}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: isDark ? "#60A5FA" : "#1A73E8", textDecoration: "underline", textUnderlineOffset: 3 }}
        >
          {m[10]}
        </a>,
      );
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

interface NestedListItem {
  text: string;
  indent: number;
  children: NestedListItem[];
}

function buildNestedListTree(rawItems: Array<{ indent: number; text: string }>): NestedListItem[] {
  const roots: NestedListItem[] = [];
  const stack: NestedListItem[] = [];
  for (const raw of rawItems) {
    const node: NestedListItem = { text: raw.text, indent: raw.indent, children: [] };
    while (stack.length > 0 && stack[stack.length - 1]!.indent >= node.indent) {
      stack.pop();
    }
    if (stack.length === 0) {
      roots.push(node);
    } else {
      stack[stack.length - 1]!.children.push(node);
    }
    stack.push(node);
  }
  return roots;
}

function renderNestedList(
  nodes: NestedListItem[],
  ordered: boolean,
  keyBase: string,
  isDark: boolean,
  depth = 0,
): ReactNode {
  const Tag = ordered ? "ol" : "ul";
  const listStyle = ordered
    ? depth === 0
      ? "list-decimal"
      : depth === 1
        ? "list-[lower-alpha]"
        : "list-[lower-roman]"
    : depth === 0
      ? "list-disc"
      : depth === 1
        ? "list-[circle]"
        : "list-[square]";
  return (
    <Tag
      key={`${keyBase}-d${depth}`}
      className={cn(depth === 0 ? "my-2 ml-6 space-y-1" : "mt-1 ml-5 space-y-1", listStyle)}
      style={{ fontSize: 14.5, lineHeight: 1.75 }}
    >
      {nodes.map((item, idx) => (
        <li key={`${keyBase}-${idx}`} style={{ color: isDark ? "#E5E7EB" : "#1F2937" }}>
          {renderInlineMarkdown(item.text, `${keyBase}-${idx}`, isDark)}
          {item.children.length > 0
            ? renderNestedList(item.children, ordered, `${keyBase}-${idx}-sub`, isDark, depth + 1)
            : null}
        </li>
      ))}
    </Tag>
  );
}

function splitMdTableRow(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function isMdTableSep(row: string): boolean {
  const trimmed = row.trim();
  if (!trimmed.includes("|") && !trimmed.includes("-")) return false;
  const cells = splitMdTableRow(trimmed);
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function RichDocMarkdown({
  md,
  isDark,
  onToggleChecklistLine,
}: {
  md: string;
  isDark: boolean;
  onToggleChecklistLine?: (lineIndex: number) => void;
}) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let k = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";

    // Fenced code block
    const fence = /^\s*```([\w+-]*)\s*$/.exec(line);
    if (fence) {
      const lang = fence[1] ?? "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i] ?? "")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      blocks.push(<DocCodeBlock key={`code-${k++}`} lang={lang} code={codeLines.join("\n")} isDark={isDark} />);
      continue;
    }

    // Markdown table
    if (line.includes("|") && i + 1 < lines.length && isMdTableSep(lines[i + 1] ?? "")) {
      const headers = splitMdTableRow(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && (lines[i] ?? "").trim().includes("|") && (lines[i] ?? "").trim() !== "") {
        bodyRows.push(splitMdTableRow(lines[i] ?? ""));
        i += 1;
      }
      i -= 1;
      const tKey = `tbl-${k++}`;
      blocks.push(
        <div
          key={tKey}
          className="my-3.5 overflow-x-auto rounded-[4px]"
          style={{ border: isDark ? "1px solid rgba(255,255,255,0.1)" : "1px solid #DADCE0" }}
        >
          <table className="w-full border-collapse text-left" style={{ fontSize: 13.5 }}>
            <thead>
              <tr
                style={{
                  background: isDark ? "rgba(255,255,255,0.04)" : "#F8F9FA",
                  borderBottom: isDark ? "1px solid rgba(255,255,255,0.1)" : "1px solid #DADCE0",
                }}
              >
                {headers.map((h, hi) => (
                  <th
                    key={hi}
                    className="px-3 py-2"
                    style={{
                      fontWeight: 600,
                      borderRight:
                        hi < headers.length - 1
                          ? isDark
                            ? "1px solid rgba(255,255,255,0.08)"
                            : "1px solid #E5E7EB"
                          : undefined,
                    }}
                  >
                    {renderInlineMarkdown(h, `${tKey}-h-${hi}`, isDark)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((r, ri) => (
                <tr
                  key={ri}
                  style={{
                    borderTop:
                      ri > 0 ? (isDark ? "1px solid rgba(255,255,255,0.07)" : "1px solid #E5E7EB") : undefined,
                  }}
                >
                  {headers.map((_, ci) => (
                    <td
                      key={ci}
                      className="px-3 py-2"
                      style={{
                        color: isDark ? "#D1D5DB" : "#374151",
                        borderRight:
                          ci < headers.length - 1
                            ? isDark
                              ? "1px solid rgba(255,255,255,0.07)"
                              : "1px solid #E5E7EB"
                            : undefined,
                      }}
                    >
                      {renderInlineMarkdown(r[ci] ?? "", `${tKey}-r-${ri}-${ci}`, isDark)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Headings
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading?.[1] && heading[2] !== undefined) {
      const level = heading[1].length;
      const lineIdx = i;
      const stylesByLevel: Record<number, { fontSize: number; fontWeight: number; margin: string; borderBottom?: string; paddingBottom?: number }> = {
        1: {
          fontSize: 26,
          fontWeight: 700,
          margin: "20px 0 10px",
          borderBottom: isDark ? "1px solid rgba(255,255,255,0.08)" : "1px solid #F1F3F4",
          paddingBottom: 6,
        },
        2: { fontSize: 20, fontWeight: 550, margin: "18px 0 8px" },
        3: { fontSize: 16.5, fontWeight: 600, margin: "14px 0 6px" },
        4: { fontSize: 14.5, fontWeight: 600, margin: "12px 0 4px" },
      };
      const st = stylesByLevel[level] ?? stylesByLevel[4]!;
      blocks.push(
        <div
          key={`h-${k++}`}
          role="heading"
          aria-level={level}
          id={`doc-h-${lineIdx}`}
          style={{
            ...st,
            letterSpacing: level <= 2 ? "-0.02em" : "-0.01em",
            lineHeight: 1.32,
            color: isDark ? "#F9FAFB" : "#111827",
          }}
        >
          {renderInlineMarkdown(heading[2], `h-${lineIdx}`, isDark)}
        </div>,
      );
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line)) {
      blocks.push(
        <hr
          key={`hr-${k++}`}
          style={{
            border: 0,
            borderTop: isDark ? "1px solid rgba(255,255,255,0.12)" : "1px solid #E5E7EB",
            margin: "18px 0",
          }}
        />,
      );
      continue;
    }

    // Blockquote
    const bq = /^\s*>\s?(.*)$/.exec(line);
    if (bq) {
      const qLines: string[] = [bq[1] ?? ""];
      while (i + 1 < lines.length && /^\s*>\s?/.test(lines[i + 1] ?? "")) {
        i += 1;
        qLines.push((lines[i] ?? "").replace(/^\s*>\s?/, ""));
      }
      const qKey = `q-${k++}`;
      blocks.push(
        <blockquote
          key={qKey}
          className="my-3 rounded-r-[4px] px-4 py-2.5"
          style={{
            background: isDark ? "rgba(255,255,255,0.03)" : "#F8F9FA",
            borderLeft: isDark ? "3px solid #60A5FA" : "3px solid #1A73E8",
            color: isDark ? "#D1D5DB" : "#4B5563",
            fontSize: 14,
            lineHeight: 1.7,
          }}
        >
          {qLines.map((ql, qi) => (
            <Fragment key={qi}>
              {qi > 0 ? <br /> : null}
              {renderInlineMarkdown(ql, `${qKey}-${qi}`, isDark)}
            </Fragment>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Checklist item
    const checkItem = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line);
    if (checkItem) {
      const group: Array<{ checked: boolean; text: string; lineIdx: number }> = [];
      let j = i;
      while (j < lines.length) {
        const cm = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(lines[j] ?? "");
        if (!cm) break;
        group.push({ checked: cm[1]?.toLowerCase() === "x", text: cm[2] ?? "", lineIdx: j });
        j += 1;
      }
      i = j - 1;
      const clKey = `chk-${k++}`;
      blocks.push(
        <div key={clKey} className="my-2 flex flex-col gap-1.5">
          {group.map((item) => (
            <label
              key={item.lineIdx}
              className="flex items-start gap-2.5 cursor-pointer select-none"
              style={{ fontSize: 14.5, lineHeight: 1.7, color: isDark ? "#E5E7EB" : "#1F2937" }}
            >
              <input
                type="checkbox"
                checked={item.checked}
                disabled={!onToggleChecklistLine}
                onChange={() => onToggleChecklistLine?.(item.lineIdx)}
                className={cn(
                  "mt-1.5 h-3.5 w-3.5 shrink-0 accent-[#1A73E8]",
                  onToggleChecklistLine ? "cursor-pointer" : "cursor-default",
                )}
              />
              <span style={{ textDecoration: item.checked ? "line-through" : undefined, opacity: item.checked ? 0.55 : 1 }}>
                {renderInlineMarkdown(item.text, `${clKey}-${item.lineIdx}`, isDark)}
              </span>
            </label>
          ))}
        </div>,
      );
      continue;
    }

    // Bullet list (supports nested indentation)
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: Array<{ indent: number; text: string }> = [];
      let j = i;
      while (j < lines.length) {
        const bm = /^(\s*)[-*+]\s+(.*)$/.exec(lines[j] ?? "");
        if (!bm || /^\[[ xX]\]\s+/.test(bm[2] ?? "")) break;
        const indent = (bm[1] ?? "").replace(/\t/g, "  ").length;
        items.push({ indent, text: bm[2] ?? "" });
        j += 1;
      }
      i = j - 1;
      const ulKey = `ul-${k++}`;
      blocks.push(renderNestedList(buildNestedListTree(items), false, ulKey, isDark));
      continue;
    }

    // Numbered list (supports nested indentation)
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: Array<{ indent: number; text: string }> = [];
      let j = i;
      while (j < lines.length) {
        const om = /^(\s*)\d+[.)]\s+(.*)$/.exec(lines[j] ?? "");
        if (!om) break;
        const indent = (om[1] ?? "").replace(/\t/g, "  ").length;
        items.push({ indent, text: om[2] ?? "" });
        j += 1;
      }
      i = j - 1;
      const olKey = `ol-${k++}`;
      blocks.push(renderNestedList(buildNestedListTree(items), true, olKey, isDark));
      continue;
    }

    if (!line.trim()) {
      blocks.push(<div key={`sp-${k++}`} style={{ height: 10 }} />);
      continue;
    }

    blocks.push(
      <p
        key={`p-${k++}`}
        style={{
          fontSize: 14.5,
          lineHeight: 1.8,
          margin: "5px 0",
          color: isDark ? "#E5E7EB" : "#1F2937",
        }}
      >
        {renderInlineMarkdown(line, `p-${i}`, isDark)}
      </p>,
    );
  }

  return <div>{blocks}</div>;
}

export function DocEditor({ doc, readOnly = false }: { doc: DocItem; readOnly?: boolean }) {
  const { snapshot, theme, updateDocOptimistic, setDocsSelectionLabel, resolveReview } = useAppState();
  const isDark = theme === "dark";

  const [mode, setMode] = useState<DocMode>(readOnly ? "preview" : "split");
  const [text, setText] = useState(doc.content);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [blockMenuOpen, setBlockMenuOpen] = useState(false);
  const [currentBlockStyle, setCurrentBlockStyle] = useState<BlockStyle>("p");
  const [saveState, setSaveState] = useState<"saved" | "saving">("saved");
  const [exportingPdf, setExportingPdf] = useState(false);
  const [uploadingImg, setUploadingImg] = useState(false);
  const [pdfNotice, setPdfNotice] = useState<string | null>(null);
  const [copiedDoc, setCopiedDoc] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [forwardTarget, setForwardTarget] = useState<ForwardMessageTarget | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceQuery, setReplaceQuery] = useState("");
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [past, setPast] = useState<HistoryEntry[]>([]);
  const [future, setFuture] = useState<HistoryEntry[]>([]);
  const pastRef = useRef<HistoryEntry[]>(past);
  pastRef.current = past;
  const futureRef = useRef<HistoryEntry[]>(future);
  futureRef.current = future;

  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const editScrollRef = useRef<HTMLDivElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const blockMenuRef = useRef<HTMLDivElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const selectionRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const textRef = useRef(text);
  textRef.current = text;
  const lastCommittedRef = useRef(doc.content);
  const saveTimerRef = useRef<number | null>(null);
  const inFlightSaveRef = useRef(0);
  const lastTypingPushRef = useRef<number>(0);
  const docIdRef = useRef(doc.id);
  const prevReadOnlyRef = useRef(readOnly);

  // Sync when switching docs or when an external bot updates doc.content
  useEffect(() => {
    if (docIdRef.current !== doc.id) {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        if (!prevReadOnlyRef.current) {
          inFlightSaveRef.current += 1;
          void updateDocOptimistic(docIdRef.current, { content: textRef.current }).finally(() => {
            inFlightSaveRef.current = Math.max(0, inFlightSaveRef.current - 1);
          });
        }
      }
      docIdRef.current = doc.id;
      prevReadOnlyRef.current = readOnly;
      lastCommittedRef.current = doc.content;
      setText(doc.content);
      setPast([]);
      setFuture([]);
      setSaveState("saved");
      setDocsSelectionLabel("全文");
      selectionRef.current = { start: 0, end: 0 };
      setCurrentBlockStyle(detectBlockStyleAt(doc.content, 0));
      if (readOnly) setMode("preview");
      return;
    }

    if (readOnly && !prevReadOnlyRef.current) {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        inFlightSaveRef.current += 1;
        void updateDocOptimistic(docIdRef.current, { content: textRef.current }).finally(() => {
          inFlightSaveRef.current = Math.max(0, inFlightSaveRef.current - 1);
        });
      }
      setMode("preview");
    }
    prevReadOnlyRef.current = readOnly;

    if (
      doc.content !== lastCommittedRef.current &&
      saveTimerRef.current === null &&
      inFlightSaveRef.current === 0
    ) {
      lastCommittedRef.current = doc.content;
      setText(doc.content);
    }
  }, [doc.id, doc.content, readOnly, setDocsSelectionLabel, updateDocOptimistic]);

  // Flush any pending debounced save on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        if (!prevReadOnlyRef.current) {
          void updateDocOptimistic(docIdRef.current, { content: textRef.current });
        }
      }
    };
  }, [updateDocOptimistic]);

  // Auto-resize textarea in single-sheet Google Docs edit mode without scroll jump
  useEffect(() => {
    const el = taRef.current;
    if (!el || mode !== "edit") return;
    const scroller = editScrollRef.current;
    const prevScrollTop = scroller ? scroller.scrollTop : 0;
    el.style.height = "0px";
    el.style.height = `${Math.max(620, el.scrollHeight)}px`;
    if (scroller) {
      scroller.scrollTop = prevScrollTop;
    }
  }, [text, mode]);

  // Global Cmd/Ctrl+F inside DocEditor
  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFindOpen(true);
        window.requestAnimationFrame(() => {
          findInputRef.current?.focus();
          findInputRef.current?.select();
        });
      }
    };
    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, []);

  // Close block style dropdown on outside pointerdown
  useEffect(() => {
    if (!blockMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (blockMenuRef.current?.contains(e.target as Node | null)) return;
      setBlockMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [blockMenuOpen]);

  const scheduleSave = useCallback(
    (nextText: string) => {
      if (readOnly) return;
      setSaveState("saving");
      lastCommittedRef.current = nextText;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      const targetDocId = doc.id;
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        inFlightSaveRef.current += 1;
        void updateDocOptimistic(targetDocId, { content: nextText }).finally(() => {
          inFlightSaveRef.current = Math.max(0, inFlightSaveRef.current - 1);
          if (inFlightSaveRef.current === 0 && saveTimerRef.current === null) {
            setSaveState("saved");
          }
        });
      }, 240);
    },
    [doc.id, readOnly, updateDocOptimistic],
  );

  const restoreSelection = useCallback((start: number, end: number) => {
    selectionRef.current = { start, end };
    window.requestAnimationFrame(() => {
      const el = taRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(start, end);
      setCurrentBlockStyle(detectBlockStyleAt(el.value, start));
    });
  }, []);

  const applyEdit = useCallback(
    (nextText: string, nextStart: number, nextEnd: number, pushHistory = true) => {
      if (readOnly) return;
      if (pushHistory) {
        const prevEntry: HistoryEntry = {
          text: textRef.current,
          selStart: selectionRef.current.start,
          selEnd: selectionRef.current.end,
        };
        setPast((p) => [...p.slice(-99), prevEntry]);
        setFuture([]);
      }
      setText(nextText);
      scheduleSave(nextText);
      restoreSelection(nextStart, nextEnd);
    },
    [readOnly, restoreSelection, scheduleSave],
  );

  const handleUndo = useCallback(() => {
    if (readOnly) return;
    const prevPast = pastRef.current;
    if (prevPast.length === 0) return;
    const last = prevPast[prevPast.length - 1]!;
    const currentEntry: HistoryEntry = {
      text: textRef.current,
      selStart: selectionRef.current.start,
      selEnd: selectionRef.current.end,
    };
    const nextPast = prevPast.slice(0, -1);
    const nextFuture = [currentEntry, ...futureRef.current.slice(0, 99)];
    pastRef.current = nextPast;
    futureRef.current = nextFuture;
    setPast(nextPast);
    setFuture(nextFuture);
    setText(last.text);
    scheduleSave(last.text);
    restoreSelection(last.selStart, last.selEnd);
  }, [readOnly, restoreSelection, scheduleSave]);

  const handleRedo = useCallback(() => {
    if (readOnly) return;
    const prevFuture = futureRef.current;
    if (prevFuture.length === 0) return;
    const next = prevFuture[0]!;
    const currentEntry: HistoryEntry = {
      text: textRef.current,
      selStart: selectionRef.current.start,
      selEnd: selectionRef.current.end,
    };
    const nextPast = [...pastRef.current.slice(-99), currentEntry];
    const nextFuture = prevFuture.slice(1);
    pastRef.current = nextPast;
    futureRef.current = nextFuture;
    setPast(nextPast);
    setFuture(nextFuture);
    setText(next.text);
    scheduleSave(next.text);
    restoreSelection(next.selStart, next.selEnd);
  }, [readOnly, restoreSelection, scheduleSave]);

  const getSelectionRange = (): { start: number; end: number } => {
    const el = taRef.current;
    if (el && document.activeElement === el) {
      return { start: el.selectionStart, end: el.selectionEnd };
    }
    const len = textRef.current.length;
    return {
      start: Math.min(selectionRef.current.start, len),
      end: Math.min(selectionRef.current.end, len),
    };
  };

  const ensureEditableMode = useCallback(() => {
    if (readOnly) return;
    if (mode === "preview") setMode("edit");
  }, [mode, readOnly]);

  const toggleInlineWrap = useCallback(
    (marker: string, placeholder: string) => {
      ensureEditableMode();
      const src = textRef.current;
      const { start, end } = getSelectionRange();
      const selected = src.slice(start, end);
      const mLen = marker.length;

      // Avoid treating bold **...** as italic *...*
      const isSingleStar = marker === "*";
      const beforeStartsWithMarker =
        start >= mLen &&
        src.slice(start - mLen, start) === marker &&
        (!isSingleStar || src.slice(start - 2, start) !== "**" || src.slice(start - 3, start) === "***");
      const afterStartsWithMarker =
        src.slice(end, end + mLen) === marker &&
        (!isSingleStar || src.slice(end, end + 2) !== "**" || src.slice(end, end + 3) === "***");

      if (beforeStartsWithMarker && afterStartsWithMarker) {
        const next = `${src.slice(0, start - mLen)}${selected}${src.slice(end + mLen)}`;
        applyEdit(next, start - mLen, end - mLen);
        return;
      }

      if (
        selected.length >= mLen * 2 &&
        selected.startsWith(marker) &&
        selected.endsWith(marker) &&
        (!isSingleStar || (!selected.startsWith("**") && !selected.endsWith("**")))
      ) {
        const unwrapped = selected.slice(mLen, selected.length - mLen);
        const next = `${src.slice(0, start)}${unwrapped}${src.slice(end)}`;
        applyEdit(next, start, start + unwrapped.length);
        return;
      }

      if (selected.length > 0) {
        const next = `${src.slice(0, start)}${marker}${selected}${marker}${src.slice(end)}`;
        applyEdit(next, start + mLen, end + mLen);
      } else {
        const next = `${src.slice(0, start)}${marker}${placeholder}${marker}${src.slice(end)}`;
        applyEdit(next, start + mLen, start + mLen + placeholder.length);
      }
    },
    [applyEdit, ensureEditableMode],
  );

  const applyBlockStyle = useCallback(
    (style: BlockStyle) => {
      ensureEditableMode();
      setBlockMenuOpen(false);
      const src = textRef.current;
      const { start, end } = getSelectionRange();
      const lineStart = src.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
      const lineEndRaw = src.indexOf("\n", end);
      const lineEnd = lineEndRaw === -1 ? src.length : lineEndRaw;

      const block = src.slice(lineStart, lineEnd);
      const lines = block.split("\n");
      const prefix = style === "h1" ? "# " : style === "h2" ? "## " : style === "h3" ? "### " : "";

      let firstLineDelta = 0;
      const transformed = lines.map((line, idx) => {
        const stripped = line.replace(/^#{1,6}\s+/, "");
        const nextLine = `${prefix}${stripped}`;
        if (idx === 0) firstLineDelta = nextLine.length - line.length;
        return nextLine;
      });

      const replacement = transformed.join("\n");
      const nextText = `${src.slice(0, lineStart)}${replacement}${src.slice(lineEnd)}`;
      const nextStart = Math.max(lineStart, start + firstLineDelta);
      const nextEnd = start === end ? nextStart : lineStart + replacement.length;
      setCurrentBlockStyle(style);
      applyEdit(nextText, nextStart, nextEnd);
    },
    [applyEdit, ensureEditableMode],
  );

  const toggleLinePrefix = useCallback(
    (kind: "bullet" | "ordered" | "checklist" | "quote") => {
      ensureEditableMode();
      const src = textRef.current;
      const { start, end } = getSelectionRange();
      const lineStart = src.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
      const lineEndRaw = src.indexOf("\n", end);
      const lineEnd = lineEndRaw === -1 ? src.length : lineEndRaw;

      const block = src.slice(lineStart, lineEnd);
      const lines = block.split("\n");

      const matchesKind = (l: string) => {
        if (kind === "bullet") return /^\s*-\s+(?!\[[ xX]\])/.test(l);
        if (kind === "ordered") return /^\s*\d+\.\s+/.test(l);
        if (kind === "checklist") return /^\s*-\s+\[[ xX]\]\s+/.test(l);
        return /^\s*>\s?/.test(l);
      };

      const nonEmpty = lines.filter((l) => l.trim().length > 0);
      const allMatched = nonEmpty.length > 0 && nonEmpty.every(matchesKind);

      let firstDelta = 0;
      const transformed = lines.map((line, idx) => {
        let nextLine: string;
        if (allMatched) {
          if (kind === "bullet") nextLine = line.replace(/^(\s*)-\s+/, "$1");
          else if (kind === "ordered") nextLine = line.replace(/^(\s*)\d+\.\s+/, "$1");
          else if (kind === "checklist") nextLine = line.replace(/^(\s*)-\s+\[[ xX]\]\s+/, "$1");
          else nextLine = line.replace(/^(\s*)>\s?/, "$1");
        } else {
          // Strip other list/quote prefix cleanly before applying new prefix
          const cleaned =
            kind === "quote"
              ? line.replace(/^(\s*)>\s?/, "$1")
              : line.replace(/^(\s*)(?:-\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+)/, "$1");
          const indent = /^(\s*)/.exec(cleaned)?.[1] ?? "";
          const rest = cleaned.slice(indent.length);
          const prefix =
            kind === "bullet"
              ? "- "
              : kind === "ordered"
                ? `${idx + 1}. `
                : kind === "checklist"
                  ? "- [ ] "
                  : "> ";
          nextLine = `${indent}${prefix}${rest}`;
        }
        if (idx === 0) firstDelta = nextLine.length - line.length;
        return nextLine;
      });

      const replacement = transformed.join("\n");
      const nextText = `${src.slice(0, lineStart)}${replacement}${src.slice(lineEnd)}`;
      const nextStart = Math.max(lineStart, start + firstDelta);
      const nextEnd = start === end ? nextStart : lineStart + replacement.length;
      applyEdit(nextText, nextStart, nextEnd);
    },
    [applyEdit, ensureEditableMode],
  );

  const insertCodeBlock = useCallback(() => {
    ensureEditableMode();
    const src = textRef.current;
    const { start, end } = getSelectionRange();
    const selected = src.slice(start, end);
    const needLeadingNl = start > 0 && src[start - 1] !== "\n";
    const needTrailingNl = end < src.length && src[end] !== "\n";
    const prefix = `${needLeadingNl ? "\n" : ""}\`\`\`ts\n`;
    const body = selected || "// 在此输入代码";
    const suffix = `\n\`\`\`${needTrailingNl ? "\n" : ""}`;
    const nextText = `${src.slice(0, start)}${prefix}${body}${suffix}${src.slice(end)}`;
    const bodyStart = start + prefix.length;
    applyEdit(nextText, bodyStart, bodyStart + body.length);
  }, [applyEdit, ensureEditableMode]);

  const insertTable = useCallback(() => {
    ensureEditableMode();
    const src = textRef.current;
    const { start, end } = getSelectionRange();
    const needLeadingNl = start > 0 && src[start - 1] !== "\n";
    const tableSnippet = [
      "| 列 1 | 列 2 | 列 3 |",
      "| --- | --- | --- |",
      "| 数据 1 | 数据 2 | 数据 3 |",
      "| 数据 4 | 数据 5 | 数据 6 |",
    ].join("\n");
    const prefix = needLeadingNl ? "\n\n" : start > 0 ? "\n" : "";
    const suffix = "\n\n";
    const nextText = `${src.slice(0, start)}${prefix}${tableSnippet}${suffix}${src.slice(end)}`;
    const firstCellStart = start + prefix.length + 2;
    applyEdit(nextText, firstCellStart, firstCellStart + 3);
  }, [applyEdit, ensureEditableMode]);

  const insertHorizontalRule = useCallback(() => {
    ensureEditableMode();
    const src = textRef.current;
    const { start, end } = getSelectionRange();
    const needLeadingNl = start > 0 && src[start - 1] !== "\n";
    const snippet = `${needLeadingNl ? "\n\n" : "\n"}---\n\n`;
    const nextText = `${src.slice(0, start)}${snippet}${src.slice(end)}`;
    const caret = start + snippet.length;
    applyEdit(nextText, caret, caret);
  }, [applyEdit, ensureEditableMode]);

  const handleUploadImage = useCallback(
    async (file: File) => {
      if (readOnly || uploadingImg) return;
      ensureEditableMode();
      setUploadingImg(true);
      try {
        const dataBase64 = await readImageFileAsBase64(file);
        const mimeType = file.type || "image/png";
        let imgUrl: string | null = null;
        try {
          const uploaded = await desktopApi.uploadAttachment({
            name: file.name || "image.png",
            mimeType,
            sizeBytes: file.size,
            dataBase64,
          });
          if (uploaded?.url) {
            imgUrl = uploaded.url;
          } else if (uploaded?.id) {
            imgUrl = `/api/attachments/${encodeURIComponent(uploaded.id)}/${encodeURIComponent(uploaded.name || file.name || "image.png")}`;
          }
        } catch {
          // Fall back to inline data URL below for small images
        }
        if (!imgUrl && file.size <= 2 * 1024 * 1024) {
          imgUrl = `data:${mimeType};base64,${dataBase64}`;
        }
        if (!imgUrl) {
          setPdfNotice("图片上传失败，请重试");
          window.setTimeout(() => setPdfNotice((c) => (c === "图片上传失败，请重试" ? null : c)), 2600);
          return;
        }
        const alt = (file.name || "image").replace(/\.[^.]+$/, "").replace(/[[\]]/g, "");
        const src = textRef.current;
        const { start, end } = getSelectionRange();
        const needLeadingNl = start > 0 && src[start - 1] !== "\n";
        const snippet = `${needLeadingNl ? "\n" : ""}![${alt}](${imgUrl})\n`;
        const nextText = `${src.slice(0, start)}${snippet}${src.slice(end)}`;
        const caret = start + snippet.length;
        applyEdit(nextText, caret, caret);
      } finally {
        setUploadingImg(false);
      }
    },
    [applyEdit, ensureEditableMode, readOnly, uploadingImg],
  );

  const handleToggleChecklistLine = useCallback(
    (lineIndex: number) => {
      if (readOnly) return;
      const lines = textRef.current.replace(/\r\n/g, "\n").split("\n");
      const line = lines[lineIndex];
      if (!line) return;
      const toggled = line.replace(/^(\s*[-*+]\s+\[)([ xX])(\]\s+)/, (_m, pre: string, state: string, post: string) =>
        `${pre}${state.toLowerCase() === "x" ? " " : "x"}${post}`,
      );
      if (toggled === line) return;
      lines[lineIndex] = toggled;
      const next = lines.join("\n");
      applyEdit(next, selectionRef.current.start, selectionRef.current.end);
    },
    [applyEdit, readOnly],
  );

  const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    if (readOnly) return;
    const nextVal = e.target.value;
    const now = Date.now();
    const prevVal = textRef.current;
    const shouldPushSnapshot =
      now - lastTypingPushRef.current > 450 ||
      Math.abs(nextVal.length - prevVal.length) > 1 ||
      nextVal.endsWith("\n");

    if (shouldPushSnapshot) {
      lastTypingPushRef.current = now;
      setPast((p) => [
        ...p.slice(-99),
        { text: prevVal, selStart: selectionRef.current.start, selEnd: selectionRef.current.end },
      ]);
      setFuture([]);
    }

    selectionRef.current = { start: e.target.selectionStart, end: e.target.selectionEnd };
    setText(nextVal);
    setCurrentBlockStyle(detectBlockStyleAt(nextVal, e.target.selectionStart));
    scheduleSave(nextVal);
  };

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();

    if (mod && key === "f") {
      e.preventDefault();
      setFindOpen(true);
      window.requestAnimationFrame(() => {
        findInputRef.current?.focus();
        findInputRef.current?.select();
      });
      return;
    }

    if (readOnly) return;

    if (mod && key === "z") {
      e.preventDefault();
      if (e.shiftKey) handleRedo();
      else handleUndo();
      return;
    }
    if (mod && key === "y") {
      e.preventDefault();
      handleRedo();
      return;
    }
    if (mod && key === "b") {
      e.preventDefault();
      toggleInlineWrap("**", "加粗文字");
      return;
    }
    if (mod && key === "i") {
      e.preventDefault();
      toggleInlineWrap("*", "斜体文字");
      return;
    }
    if (mod && key === "e") {
      e.preventDefault();
      toggleInlineWrap("`", "code");
      return;
    }
    if (mod && e.shiftKey && key === "x") {
      e.preventDefault();
      toggleInlineWrap("~~", "删除线文字");
      return;
    }

    // Tab / Shift+Tab 2-space indent
    if (e.key === "Tab") {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const src = textRef.current;
      if (start === end && !e.shiftKey) {
        const next = `${src.slice(0, start)}  ${src.slice(end)}`;
        applyEdit(next, start + 2, start + 2);
        return;
      }
      const lineStart = src.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
      const lineEndRaw = src.indexOf("\n", end);
      const lineEnd = lineEndRaw === -1 ? src.length : lineEndRaw;
      const lines = src.slice(lineStart, lineEnd).split("\n");
      let firstDelta = 0;
      const updated = lines.map((l, idx) => {
        const nl = e.shiftKey ? l.replace(/^ {1,2}/, "") : `  ${l}`;
        if (idx === 0) firstDelta = nl.length - l.length;
        return nl;
      });
      const rep = updated.join("\n");
      const next = `${src.slice(0, lineStart)}${rep}${src.slice(lineEnd)}`;
      applyEdit(next, Math.max(lineStart, start + firstDelta), lineStart + rep.length);
      return;
    }

    // Smart list continuation on Enter
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      const el = e.currentTarget;
      const pos = el.selectionStart;
      if (pos === el.selectionEnd) {
        const src = textRef.current;
        const lineStart = src.lastIndexOf("\n", Math.max(0, pos - 1)) + 1;
        const currentLine = src.slice(lineStart, pos);

        const checkMatch = /^(\s*)-\s+\[[ xX]\]\s+(.*)$/.exec(currentLine);
        const bulletMatch = /^(\s*)([-*+])\s+(.*)$/.exec(currentLine);
        const numMatch = /^(\s*)(\d+)\.\s+(.*)$/.exec(currentLine);
        const quoteMatch = /^(\s*)>\s+(.*)$/.exec(currentLine);

        if (checkMatch) {
          e.preventDefault();
          if (!checkMatch[2]?.trim()) {
            const next = `${src.slice(0, lineStart)}${src.slice(pos)}`;
            applyEdit(next, lineStart, lineStart);
          } else {
            const ins = `\n${checkMatch[1]}- [ ] `;
            applyEdit(`${src.slice(0, pos)}${ins}${src.slice(pos)}`, pos + ins.length, pos + ins.length);
          }
          return;
        }
        if (bulletMatch) {
          e.preventDefault();
          if (!bulletMatch[3]?.trim()) {
            const next = `${src.slice(0, lineStart)}${src.slice(pos)}`;
            applyEdit(next, lineStart, lineStart);
          } else {
            const ins = `\n${bulletMatch[1]}${bulletMatch[2]} `;
            applyEdit(`${src.slice(0, pos)}${ins}${src.slice(pos)}`, pos + ins.length, pos + ins.length);
          }
          return;
        }
        if (numMatch) {
          e.preventDefault();
          if (!numMatch[3]?.trim()) {
            const next = `${src.slice(0, lineStart)}${src.slice(pos)}`;
            applyEdit(next, lineStart, lineStart);
          } else {
            const nextNum = Number.parseInt(numMatch[2] ?? "1", 10) + 1;
            const ins = `\n${numMatch[1]}${nextNum}. `;
            applyEdit(`${src.slice(0, pos)}${ins}${src.slice(pos)}`, pos + ins.length, pos + ins.length);
          }
          return;
        }
        if (quoteMatch && !quoteMatch[2]?.trim()) {
          e.preventDefault();
          const next = `${src.slice(0, lineStart)}${src.slice(pos)}`;
          applyEdit(next, lineStart, lineStart);
        }
      }
    }
  };

  const handleSelectSync = (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
    const t = e.currentTarget;
    selectionRef.current = { start: t.selectionStart, end: t.selectionEnd };
    setCurrentBlockStyle(detectBlockStyleAt(textRef.current, t.selectionStart));
    if (t.selectionStart !== t.selectionEnd) {
      const startLine = textRef.current.slice(0, t.selectionStart).split("\n").length;
      const endLine = textRef.current.slice(0, t.selectionEnd).split("\n").length;
      setDocsSelectionLabel(`L${startLine}-L${endLine}`);
    } else {
      setDocsSelectionLabel("全文");
    }
  };

  const headings = useMemo(() => extractHeadings(text), [text]);
  const stats = useMemo(() => countWordsAndChars(text), [text]);

  // Find & Replace matches
  const findMatches = useMemo<Array<{ start: number; end: number }>>(() => {
    if (!findOpen || !findQuery) return [];
    const haystack = findCaseSensitive ? text : text.toLowerCase();
    const needle = findCaseSensitive ? findQuery : findQuery.toLowerCase();
    if (!needle) return [];
    const results: Array<{ start: number; end: number }> = [];
    let pos = 0;
    while (pos <= haystack.length - needle.length && results.length < 5000) {
      const found = haystack.indexOf(needle, pos);
      if (found === -1) break;
      results.push({ start: found, end: found + needle.length });
      pos = found + Math.max(1, needle.length);
    }
    return results;
  }, [findOpen, findQuery, findCaseSensitive, text]);

  const scrollTextareaToOffset = useCallback(
    (charOffset: number, selectEnd = charOffset) => {
      const el = taRef.current;
      if (!el) return;
      const src = textRef.current;
      const totalLines = Math.max(1, src.split("\n").length);
      const lineIdx = src.slice(0, charOffset).split("\n").length - 1;
      selectionRef.current = { start: charOffset, end: selectEnd };
      el.focus({ preventScroll: true });
      el.setSelectionRange(charOffset, selectEnd);
      if (mode === "split") {
        const approxY = Math.max(0, (lineIdx / totalLines) * el.scrollHeight - el.clientHeight * 0.3);
        el.scrollTo({ top: approxY, behavior: "smooth" });
      } else if (mode === "edit" && editScrollRef.current) {
        const approxY = Math.max(0, (lineIdx / totalLines) * el.scrollHeight - 80);
        editScrollRef.current.scrollTo({ top: approxY, behavior: "smooth" });
      }
    },
    [mode],
  );

  const navigateMatch = useCallback(
    (delta: number) => {
      if (findMatches.length === 0) return;
      const nextIdx = (activeMatchIdx + delta + findMatches.length) % findMatches.length;
      setActiveMatchIdx(nextIdx);
      const match = findMatches[nextIdx]!;
      if (mode === "preview" && !readOnly) {
        setMode("split");
      }
      window.requestAnimationFrame(() => scrollTextareaToOffset(match.start, match.end));
    },
    [activeMatchIdx, findMatches, mode, readOnly, scrollTextareaToOffset],
  );

  const handleReplaceCurrent = useCallback(() => {
    if (readOnly || findMatches.length === 0) return;
    const idx = Math.min(activeMatchIdx, findMatches.length - 1);
    const match = findMatches[idx]!;
    const src = textRef.current;
    const nextText = `${src.slice(0, match.start)}${replaceQuery}${src.slice(match.end)}`;
    applyEdit(nextText, match.start, match.start + replaceQuery.length);
  }, [activeMatchIdx, applyEdit, findMatches, readOnly, replaceQuery]);

  const handleReplaceAll = useCallback(() => {
    if (readOnly || findMatches.length === 0) return;
    const src = textRef.current;
    let out = "";
    let cursor = 0;
    for (const m of findMatches) {
      out += src.slice(cursor, m.start) + replaceQuery;
      cursor = m.end;
    }
    out += src.slice(cursor);
    setActiveMatchIdx(0);
    applyEdit(out, 0, 0);
  }, [applyEdit, findMatches, readOnly, replaceQuery]);

  const jumpToHeading = (h: OutlineHeading) => {
    if (mode !== "preview") {
      const lineEndRaw = textRef.current.indexOf("\n", h.charOffset);
      const lineEnd = lineEndRaw === -1 ? textRef.current.length : lineEndRaw;
      scrollTextareaToOffset(h.charOffset, lineEnd);
    }
    if (mode !== "edit") {
      const targetEl = document.getElementById(`doc-h-${h.lineIndex}`);
      targetEl?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  const handleExportMarkdown = () => {
    const blob = new Blob([text], { type: "text/markdown;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(doc.title || "document").trim()}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (exportMenuRef.current?.contains(e.target as Node | null)) return;
      setExportMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExportMenuOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [exportMenuOpen]);

  const handleCopyDoc = async () => {
    const res = await copyItemsToSystemClipboard({
      docIds: [doc.id],
      fallbackText: textRef.current || doc.title,
    });
    if (res.ok) {
      setCopiedDoc(true);
      window.setTimeout(() => setCopiedDoc(false), 1800);
    }
  };

  const handleOpenForwardDoc = () => {
    const preview = (textRef.current || "").trim();
    setForwardTarget({
      title: doc.title || "未命名文档",
      text: preview ? `# ${doc.title || "未命名文档"}\n\n${preview.slice(0, 2400)}` : doc.title || "未命名文档",
    });
  };

  const handleExportPdf = async () => {
    if (exportingPdf) return;
    setExportingPdf(true);
    setPdfNotice(null);
    try {
      const html = buildMarkdownPrintHtml(doc.title || "文档", textRef.current);
      const res = await exportHtmlAsVectorPdf({
        docId: doc.id,
        html,
        landscape: false,
        filename: `${(doc.title || "document").trim()}.pdf`,
      });
      if (res.ok) {
        const msg = res.savedPath ? "已导出 PDF" : "PDF 已开始下载";
        setPdfNotice(msg);
        window.setTimeout(() => setPdfNotice((c) => (c === msg ? null : c)), 2600);
      } else if (!res.canceled) {
        // Fallback to native browser print dialog when offline
        window.print();
      }
    } finally {
      setExportingPdf(false);
    }
  };

  const pendingReview = useMemo(
    () => snapshot.reviewDiffs.find((d) => d.docId === doc.id && d.status === "pending"),
    [snapshot.reviewDiffs, doc.id],
  );

  const currentStyleMeta = BLOCK_STYLE_OPTIONS.find((o) => o.value === currentBlockStyle) ?? BLOCK_STYLE_OPTIONS[0]!;

  const toolBtnClass = cn(
    "inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed",
    isDark ? "text-[#D1D5DB] hover:bg-white/10 hover:text-white" : "text-[#4B5563] hover:bg-black/[0.06] hover:text-[#111827]",
  );

  const divider = (
    <span
      className="mx-1 h-3.5 w-[1px] shrink-0"
      style={{ background: isDark ? "rgba(255,255,255,0.10)" : "rgba(0,0,0,0.08)" }}
    />
  );

  return (
    <div
      className="flex flex-1 min-h-0 flex-col overflow-hidden"
      style={{ background: isDark ? "#131416" : "#FAF9F7" }}
    >
      <style>{`
        @media print {
          body * {
            visibility: hidden !important;
          }
          .tp-doc-print-area,
          .tp-doc-print-area * {
            visibility: visible !important;
          }
          .tp-doc-print-area {
            display: block !important;
            position: fixed !important;
            top: 0 !important;
            left: 0 !important;
            width: 100% !important;
            height: auto !important;
            overflow: visible !important;
            padding: 24px 36px !important;
            background: #ffffff !important;
            color: #111111 !important;
          }
        }
      `}</style>

      {/* Clean Paper Airy Header & Compact Toolbar */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2"
        style={{
          background: isDark ? "var(--bg-panel)" : "#FFFFFF",
          borderBottom: isDark ? "0.5px solid rgba(255,255,255,0.08)" : "0.5px solid rgba(0,0,0,0.06)",
        }}
      >
        {/* Subtle Neutral Formatting Pill Bar (hidden when readOnly) */}
        {readOnly ? (
          <div
            className="inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium"
            style={{
              background: isDark ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.04)",
              color: "var(--ink-tertiary)",
            }}
          >
            <span>只读文档 · 仅支持阅读与导出</span>
          </div>
        ) : (
        <div
          className="flex flex-wrap items-center gap-0.5 rounded-full px-1.5 py-0.5"
          style={{
            background: isDark ? "rgba(255,255,255,0.04)" : "rgba(0,0,0,0.028)",
            border: isDark ? "0.5px solid rgba(255,255,255,0.08)" : "0.5px solid rgba(0,0,0,0.06)",
          }}
        >
          {/* Undo / Redo */}
          <button
            type="button"
            title="撤销 (⌘Z)"
            disabled={past.length === 0}
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleUndo}
            className={toolBtnClass}
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            title="重做 (⇧⌘Z)"
            disabled={future.length === 0}
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleRedo}
            className={toolBtnClass}
          >
            <Redo2 size={14} />
          </button>

          {divider}

          {/* Block Style Selector */}
          <div ref={blockMenuRef} className="relative">
            <button
              type="button"
              title="段落样式"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setBlockMenuOpen((v) => !v)}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium transition-colors cursor-pointer",
                isDark
                  ? "text-[#E5E7EB] hover:bg-white/10"
                  : "text-[#1F1F1F] hover:bg-[#D3E3FD]/60",
              )}
              style={{ minWidth: 78 }}
            >
              <span className="truncate">{currentStyleMeta.label}</span>
              <ChevronDown size={12} className="shrink-0 opacity-70" />
            </button>
            {blockMenuOpen ? (
              <div
                className="tp-popover absolute left-0 top-full z-50 mt-1.5 w-44 py-1"
                style={{ borderRadius: 10 }}
              >
                {BLOCK_STYLE_OPTIONS.map((opt) => {
                  const active = opt.value === currentBlockStyle;
                  const Icon =
                    opt.value === "h1"
                      ? Heading1
                      : opt.value === "h2"
                        ? Heading2
                        : opt.value === "h3"
                          ? Heading3
                          : Pilcrow;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => applyBlockStyle(opt.value)}
                      className="tp-menu-item"
                      style={{
                        background: active ? (isDark ? "rgba(255,255,255,0.08)" : "#EDF2FA") : undefined,
                      }}
                    >
                      <span className="flex items-center gap-2">
                        <Icon size={13} className="opacity-65" />
                        <span style={{ fontSize: opt.previewSize * 0.85, fontWeight: opt.weight }}>{opt.label}</span>
                      </span>
                      {active ? <Check size={12} style={{ color: "#1A73E8" }} /> : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>

          {divider}

          {/* Quick H1 / H2 / H3 Heading Buttons */}
          <button
            type="button"
            title="一级标题 (H1)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyBlockStyle(currentBlockStyle === "h1" ? "p" : "h1")}
            className={cn(toolBtnClass, currentBlockStyle === "h1" && (isDark ? "bg-white/15 text-white" : "bg-[#D3E3FD] text-[#041E49]"))}
          >
            <Heading1 size={14} />
          </button>
          <button
            type="button"
            title="二级标题 (H2)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyBlockStyle(currentBlockStyle === "h2" ? "p" : "h2")}
            className={cn(toolBtnClass, currentBlockStyle === "h2" && (isDark ? "bg-white/15 text-white" : "bg-[#D3E3FD] text-[#041E49]"))}
          >
            <Heading2 size={14} />
          </button>
          <button
            type="button"
            title="三级标题 (H3)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyBlockStyle(currentBlockStyle === "h3" ? "p" : "h3")}
            className={cn(toolBtnClass, currentBlockStyle === "h3" && (isDark ? "bg-white/15 text-white" : "bg-[#D3E3FD] text-[#041E49]"))}
          >
            <Heading3 size={14} />
          </button>

          {divider}

          {/* Inline Formatting */}
          <button
            type="button"
            title="加粗 (⌘B)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => toggleInlineWrap("**", "加粗文字")}
            className={toolBtnClass}
          >
            <Bold size={14} />
          </button>
          <button
            type="button"
            title="斜体 (⌘I)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => toggleInlineWrap("*", "斜体文字")}
            className={toolBtnClass}
          >
            <Italic size={14} />
          </button>
          <button
            type="button"
            title="删除线 (⇧⌘X)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => toggleInlineWrap("~~", "删除线文字")}
            className={toolBtnClass}
          >
            <Strikethrough size={14} />
          </button>
          <button
            type="button"
            title="行内代码 (⌘E)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => toggleInlineWrap("`", "code")}
            className={toolBtnClass}
          >
            <Code size={14} />
          </button>

          {divider}

          {/* List & Block Formatting */}
          <button
            type="button"
            title="无序列表"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => toggleLinePrefix("bullet")}
            className={toolBtnClass}
          >
            <List size={14} />
          </button>
          <button
            type="button"
            title="有序列表"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => toggleLinePrefix("ordered")}
            className={toolBtnClass}
          >
            <ListOrdered size={14} />
          </button>
          <button
            type="button"
            title="待办清单 (- [ ])"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => toggleLinePrefix("checklist")}
            className={toolBtnClass}
          >
            <CheckSquare size={13.5} />
          </button>
          <button
            type="button"
            title="引用块"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => toggleLinePrefix("quote")}
            className={toolBtnClass}
          >
            <Quote size={13.5} />
          </button>

          {divider}

          {/* Inserts */}
          <button
            type="button"
            title="插入代码块"
            onMouseDown={(e) => e.preventDefault()}
            onClick={insertCodeBlock}
            className={toolBtnClass}
          >
            <Code2 size={14} />
          </button>
          <button
            type="button"
            title="插入 3×3 表格"
            onMouseDown={(e) => e.preventDefault()}
            onClick={insertTable}
            className={toolBtnClass}
          >
            <Table size={14} />
          </button>
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleUploadImage(file);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            title="插入图片"
            disabled={uploadingImg}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => imageInputRef.current?.click()}
            className={toolBtnClass}
          >
            {uploadingImg ? <Loader2 size={14} className="animate-spin" /> : <ImagePlus size={14} />}
          </button>
          <button
            type="button"
            title="插入分割线"
            onMouseDown={(e) => e.preventDefault()}
            onClick={insertHorizontalRule}
            className={toolBtnClass}
          >
            <Minus size={14} />
          </button>
        </div>
        )}

        {/* Right Controls: Find, Outline, Mode Switch, Export & Print */}
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            title="查找与替换 (⌘F)"
            onClick={() => {
              setFindOpen((v) => {
                const next = !v;
                if (next) {
                  window.requestAnimationFrame(() => findInputRef.current?.focus());
                }
                return next;
              });
            }}
            className={cn(
              "inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors cursor-pointer",
              findOpen
                ? isDark
                  ? "bg-white/12 text-white"
                  : "bg-[#D3E3FD] text-[#041E49]"
                : isDark
                  ? "text-[#9CA3AF] hover:bg-white/8 hover:text-white"
                  : "text-[#444746] hover:bg-[#F1F3F4]",
            )}
          >
            <Search size={13.5} />
          </button>
          <button
            type="button"
            title="文档大纲"
            onClick={() => setOutlineOpen((v) => !v)}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium transition-colors cursor-pointer",
              outlineOpen
                ? isDark
                  ? "bg-white/12 text-white"
                  : "bg-[#D3E3FD] text-[#041E49]"
                : isDark
                  ? "text-[#9CA3AF] hover:bg-white/8 hover:text-white"
                  : "text-[#444746] hover:bg-[#F1F3F4]",
            )}
          >
            <ListTree size={13.5} />
            <span>大纲</span>
            {headings.length > 0 ? (
              <span className="tp-tabular text-[10.5px] opacity-75">{headings.length}</span>
            ) : null}
          </button>

          {/* Mode Switch: 富文本预览 / 分屏双栏 / Markdown 源码 */}
          <div
            role="tablist"
            aria-label="文档视图模式"
            className="inline-flex items-center rounded-full p-0.5"
            style={{
              background: isDark ? "var(--bg-subtle)" : "#F1F3F4",
              border: isDark ? "0.5px solid var(--edge-hairline)" : "0.5px solid #E5E7EB",
            }}
          >
            {(
              [
                { value: "preview", label: "富文本预览" },
                { value: "split", label: "分屏双栏" },
                { value: "edit", label: "Markdown 源码" },
              ] as const
            ).map((opt) => {
              const active = mode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setMode(opt.value)}
                  className="rounded-full px-2.5 py-1 text-[11.5px] transition-all cursor-pointer whitespace-nowrap"
                  style={{
                    background: active ? (isDark ? "var(--bg-elevated)" : "#FFFFFF") : "transparent",
                    color: active ? (isDark ? "#F9FAFB" : "#1F1F1F") : isDark ? "#9CA3AF" : "#5F6368",
                    fontWeight: active ? 600 : 450,
                    boxShadow: active ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            title={copiedDoc ? "已复制，可直接 ⌘V 粘贴" : "复制文档文件或内容"}
            onClick={() => void handleCopyDoc()}
            className="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer"
            style={{
              background: copiedDoc
                ? isDark
                  ? "rgba(34, 197, 94, 0.16)"
                  : "rgba(22, 163, 74, 0.10)"
                : isDark
                  ? "rgba(255,255,255,0.05)"
                  : "rgba(0,0,0,0.03)",
              border: copiedDoc
                ? "0.5px solid rgba(22, 163, 74, 0.35)"
                : isDark
                  ? "0.5px solid rgba(255,255,255,0.08)"
                  : "0.5px solid rgba(0,0,0,0.06)",
              color: copiedDoc ? "var(--status-online)" : "var(--ink-primary)",
            }}
          >
            {copiedDoc ? <Check size={12} strokeWidth={2.2} /> : <Copy size={12} />}
            <span>{copiedDoc ? "已复制" : "复制"}</span>
          </button>

          <button
            type="button"
            title="转发到聊天"
            onClick={handleOpenForwardDoc}
            className="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
            style={{
              background: "transparent",
              border: isDark ? "0.5px solid rgba(255,255,255,0.08)" : "0.5px solid rgba(0,0,0,0.06)",
              color: "var(--ink-secondary)",
            }}
          >
            <Forward size={12} />
            <span>转发</span>
          </button>

          <div ref={exportMenuRef} className="relative inline-flex items-center">
            <button
              type="button"
              title="导出矢量 PDF"
              disabled={exportingPdf}
              onClick={() => void handleExportPdf()}
              className={cn(
                "inline-flex h-7 items-center gap-1 rounded-l-full px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-50",
                isDark
                  ? "border border-r-0 border-white/10 bg-white/10 text-[#F9FAFB] hover:bg-white/15"
                  : "border border-r-0 border-[#1F1F1F]/15 bg-[#1F1F1F] text-white hover:bg-[#111111]",
              )}
            >
              {exportingPdf ? <Loader2 size={12} className="animate-spin" /> : <FileDown size={12} />}
              <span>{pdfNotice ?? (exportingPdf ? "导出中…" : "导出 PDF")}</span>
            </button>
            <button
              type="button"
              aria-label="更多导出格式"
              title="更多导出格式"
              onClick={() => setExportMenuOpen((v) => !v)}
              className={cn(
                "inline-flex h-7 w-6 items-center justify-center rounded-r-full transition-colors cursor-pointer",
                isDark
                  ? "border border-white/10 bg-white/10 text-[#F9FAFB] hover:bg-white/18"
                  : "border border-[#1F1F1F]/15 bg-[#1F1F1F] text-white hover:bg-[#2A2A2A]",
              )}
            >
              <ChevronDown size={11.5} />
            </button>
            {exportMenuOpen ? (
              <div
                role="menu"
                className="tp-popover absolute right-0 top-full z-50 mt-1.5 w-44 rounded-[11px] p-1"
                style={{
                  background: "var(--bg-elevated)",
                  border: isDark ? "0.5px solid rgba(255,255,255,0.10)" : "0.5px solid rgba(0,0,0,0.08)",
                  boxShadow: "var(--shadow-popover)",
                }}
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setExportMenuOpen(false);
                    void handleExportPdf();
                  }}
                  className="tp-menu-item flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <FileDown size={13} className="opacity-75" />
                  <span>导出 PDF (.pdf)</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setExportMenuOpen(false);
                    handleExportMarkdown();
                  }}
                  className="tp-menu-item flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <Download size={13} className="opacity-75" />
                  <span>导出 Markdown (.md)</span>
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* Inline Find & Replace Bar (⌘F) */}
      {findOpen ? (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3.5 py-1.5"
          style={{
            background: isDark ? "var(--bg-subtle)" : "#F8FAFC",
            borderBottom: isDark ? "1px solid var(--edge-hairline)" : "1px solid #E5E7EB",
            fontSize: 12,
          }}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <div
              className="flex h-7 items-center gap-1.5 rounded-[7px] px-2"
              style={{
                background: isDark ? "var(--bg-panel)" : "#FFFFFF",
                border: isDark ? "0.5px solid var(--edge-hairline)" : "0.5px solid #D1D5DB",
              }}
            >
              <Search size={12.5} style={{ color: "var(--ink-tertiary)" }} />
              <input
                ref={findInputRef}
                type="text"
                value={findQuery}
                onChange={(e) => {
                  setFindQuery(e.target.value);
                  setActiveMatchIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    navigateMatch(e.shiftKey ? -1 : 1);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setFindOpen(false);
                  }
                }}
                placeholder="查找内容…"
                className="w-[168px] border-0 bg-transparent text-[12px] outline-none"
                style={{ color: "var(--ink-primary)" }}
              />
              <span className="tp-tabular shrink-0 text-[11px]" style={{ color: "var(--ink-muted)" }}>
                {findQuery ? `${findMatches.length > 0 ? Math.min(activeMatchIdx + 1, findMatches.length) : 0}/${findMatches.length}` : ""}
              </span>
            </div>
            <button
              type="button"
              title="区分大小写"
              onClick={() => setFindCaseSensitive((v) => !v)}
              className={cn(
                "inline-flex h-7 items-center justify-center rounded-[7px] px-2 font-mono-code text-[11px] font-semibold cursor-pointer border-0",
                findCaseSensitive
                  ? "bg-[#1A73E8] text-white"
                  : isDark
                    ? "bg-white/5 text-[#9CA3AF] hover:bg-white/10"
                    : "bg-white text-[#4B5563] hover:bg-black/5",
              )}
            >
              Aa
            </button>
            <button
              type="button"
              title="上一个匹配"
              disabled={findMatches.length === 0}
              onClick={() => navigateMatch(-1)}
              className={toolBtnClass}
            >
              <ChevronUp size={14} />
            </button>
            <button
              type="button"
              title="下一个匹配"
              disabled={findMatches.length === 0}
              onClick={() => navigateMatch(1)}
              className={toolBtnClass}
            >
              <ChevronDown size={14} />
            </button>

            {!readOnly ? (
              <>
                <span className="mx-1 h-4 w-[1px]" style={{ background: isDark ? "rgba(255,255,255,0.12)" : "#D1D5DB" }} />
                <div
                  className="flex h-7 items-center gap-1.5 rounded-[7px] px-2"
                  style={{
                    background: isDark ? "var(--bg-panel)" : "#FFFFFF",
                    border: isDark ? "0.5px solid var(--edge-hairline)" : "0.5px solid #D1D5DB",
                  }}
                >
                  <Replace size={12.5} style={{ color: "var(--ink-tertiary)" }} />
                  <input
                    type="text"
                    value={replaceQuery}
                    onChange={(e) => setReplaceQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleReplaceCurrent();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        setFindOpen(false);
                      }
                    }}
                    placeholder="替换为…"
                    className="w-[148px] border-0 bg-transparent text-[12px] outline-none"
                    style={{ color: "var(--ink-primary)" }}
                  />
                </div>
                <button
                  type="button"
                  disabled={findMatches.length === 0}
                  onClick={handleReplaceCurrent}
                  className="inline-flex h-7 items-center rounded-[7px] px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-40"
                  style={{
                    background: isDark ? "var(--bg-elevated)" : "#FFFFFF",
                    border: "0.5px solid var(--edge-hairline)",
                    color: "var(--ink-primary)",
                  }}
                >
                  替换
                </button>
                <button
                  type="button"
                  disabled={findMatches.length === 0}
                  onClick={handleReplaceAll}
                  className="inline-flex h-7 items-center rounded-[7px] px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-40"
                  style={{
                    background: isDark ? "var(--bg-elevated)" : "#FFFFFF",
                    border: "0.5px solid var(--edge-hairline)",
                    color: "var(--ink-primary)",
                  }}
                >
                  全部替换
                </button>
              </>
            ) : null}
          </div>

          <button
            type="button"
            aria-label="关闭查找栏"
            onClick={() => setFindOpen(false)}
            className={toolBtnClass}
          >
            <X size={13.5} />
          </button>
        </div>
      ) : null}

      {/* Pending AI ReviewDiff Banner (if any) */}
      {pendingReview ? (
        <div
          className="flex shrink-0 items-center justify-between gap-3 px-4 py-2"
          style={{
            background: isDark ? "rgba(26,115,232,0.14)" : "#EDF2FA",
            borderBottom: isDark ? "1px solid rgba(96,165,250,0.25)" : "1px solid #D3E3FD",
            fontSize: 12,
          }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="font-semibold" style={{ color: isDark ? "#93C5FD" : "#1A73E8" }}>
              AI 待确认改动
            </span>
            <span className="truncate" style={{ color: "var(--ink-secondary)" }}>
              {pendingReview.botName}：{pendingReview.summary}
            </span>
            <span className="font-mono-code shrink-0 text-[11px]">
              <span style={{ color: "var(--status-online)" }}>+{pendingReview.additions}</span>{" "}
              <span style={{ color: "var(--status-danger)" }}>-{pendingReview.deletions}</span>
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void resolveReview(pendingReview.id, "accepted")}
              className="rounded-full px-2.5 py-0.5 text-[11.5px] font-medium text-white cursor-pointer"
              style={{ background: "#1A73E8" }}
            >
              接受改动
            </button>
            <button
              type="button"
              onClick={() => void resolveReview(pendingReview.id, "reverted")}
              className="rounded-full px-2.5 py-0.5 text-[11.5px] font-medium cursor-pointer"
              style={{
                background: isDark ? "rgba(255,255,255,0.08)" : "#FFFFFF",
                border: isDark ? "0.5px solid rgba(255,255,255,0.15)" : "0.5px solid #DADCE0",
                color: "var(--ink-secondary)",
              }}
            >
              撤销
            </button>
          </div>
        </div>
      ) : null}

      {/* Main Content Area: Optional Outline Drawer + Paper Canvas */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Outline / TOC Drawer */}
        {outlineOpen ? (
          <aside
            className="flex w-[224px] shrink-0 flex-col overflow-hidden"
            style={{
              background: isDark ? "var(--bg-panel)" : "#FFFFFF",
              borderRight: isDark ? "1px solid var(--edge-hairline)" : "1px solid #E5E7EB",
            }}
          >
            <div
              className="flex items-center justify-between px-3.5 py-2.5"
              style={{ borderBottom: isDark ? "1px solid var(--edge-hairline)" : "1px solid #F1F3F4" }}
            >
              <span className="text-[12px] font-semibold" style={{ color: isDark ? "#E5E7EB" : "#3C4043" }}>
                文档大纲
              </span>
              <button
                type="button"
                aria-label="关闭大纲"
                onClick={() => setOutlineOpen(false)}
                className="inline-flex h-6 w-6 items-center justify-center rounded-full hover:bg-black/5 cursor-pointer"
                style={{ color: "var(--ink-tertiary)" }}
              >
                <X size={13} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-2 py-2 space-y-0.5">
              {headings.length === 0 ? (
                <div className="px-2.5 py-4 text-[12px] leading-relaxed" style={{ color: "var(--ink-muted)" }}>
                  使用 <code className="font-mono-code"># 标题</code> 添加章节后，这里会自动生成可点击跳转的大纲。
                </div>
              ) : (
                headings.map((h) => (
                  <button
                    key={`${h.lineIndex}-${h.charOffset}`}
                    type="button"
                    onClick={() => jumpToHeading(h)}
                    className="flex w-full items-center rounded-md py-1.5 pr-2 text-left text-[12.5px] transition-colors cursor-pointer hover:bg-black/[0.045]"
                    style={{
                      paddingLeft: h.level === 1 ? 10 : h.level === 2 ? 22 : 34,
                      fontWeight: h.level === 1 ? 600 : h.level === 2 ? 500 : 400,
                      color: h.level === 1 ? (isDark ? "#F3F4F6" : "#1F1F1F") : isDark ? "#9CA3AF" : "#5F6368",
                    }}
                  >
                    <span className="truncate">{h.text}</span>
                  </button>
                ))
              )}
            </div>
          </aside>
        ) : null}

        {/* Edit / Split / Preview Canvas */}
        {mode === "edit" ? (
          <div
            ref={editScrollRef}
            className="flex-1 overflow-y-auto px-6 py-8"
            style={{ background: isDark ? "#131416" : "#FAF9F7" }}
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                taRef.current?.focus();
              }
            }}
          >
            <div
              className="mx-auto w-full max-w-[780px] min-h-[720px] rounded-[14px] px-12 py-11"
              style={{
                background: isDark ? "#1B1C1F" : "#FFFFFF",
                border: isDark ? "0.5px solid rgba(255,255,255,0.08)" : "0.5px solid rgba(0,0,0,0.06)",
                boxShadow: isDark ? "0 2px 12px rgba(0,0,0,0.32)" : "0 1px 6px rgba(15,23,42,0.04)",
              }}
              onClick={() => taRef.current?.focus()}
            >
              <textarea
                ref={taRef}
                value={text}
                readOnly={readOnly}
                onChange={handleTextareaChange}
                onKeyDown={handleTextareaKeyDown}
                onSelect={handleSelectSync}
                onKeyUp={handleSelectSync}
                onClick={handleSelectSync}
                placeholder="开始撰写文档… 支持 Markdown 语法与快捷键（⌘B 加粗、⌘I 斜体、⌘Z 撤销）"
                className="w-full resize-none overflow-hidden border-0 bg-transparent outline-none"
                style={{
                  minHeight: 620,
                  color: isDark ? "#F3F4F6" : "#1F1F1F",
                  fontFamily: "var(--font-sans)",
                  fontSize: 15,
                  lineHeight: 1.82,
                }}
              />
            </div>

            {/* Hidden print target when printing from edit mode */}
            <div className="tp-doc-print-area hidden">
              <div className="mb-4 pb-2" style={{ borderBottom: "1px solid #d4d4d4" }}>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{doc.title}</div>
              </div>
              <RichDocMarkdown md={text} isDark={false} />
            </div>
          </div>
        ) : mode === "split" ? (
          <div className="flex flex-1 min-h-0 overflow-hidden">
            {/* Left Markdown Source Pane */}
            <div
              className="flex flex-1 min-w-0 flex-col overflow-hidden"
              style={{
                background: isDark ? "#17181B" : "#FFFFFF",
                borderRight: isDark ? "1px solid var(--edge-hairline)" : "1px solid #E5E7EB",
              }}
            >
              <div
                className="flex h-7 shrink-0 items-center justify-between px-4 text-[11px] font-medium"
                style={{
                  background: isDark ? "var(--bg-panel)" : "#F8F9FA",
                  borderBottom: isDark ? "1px solid var(--edge-hairline)" : "1px solid #F1F3F4",
                  color: "var(--ink-tertiary)",
                }}
              >
                <span>Markdown 原文</span>
                <span className="font-mono-code">⌘B / ⌘I / ⌘Z</span>
              </div>
              <textarea
                ref={taRef}
                value={text}
                readOnly={readOnly}
                onChange={handleTextareaChange}
                onKeyDown={handleTextareaKeyDown}
                onSelect={handleSelectSync}
                onKeyUp={handleSelectSync}
                onClick={handleSelectSync}
                placeholder="输入 Markdown 文档内容…"
                className="font-mono-code flex-1 resize-none border-0 bg-transparent px-6 py-5 outline-none"
                style={{
                  color: isDark ? "#E5E7EB" : "#1F2937",
                  fontSize: 13,
                  lineHeight: 1.75,
                }}
              />
            </div>

            {/* Right Paper Preview Pane */}
            <div
              className="tp-doc-print-area flex-1 min-w-0 overflow-y-auto px-6 py-7"
              style={{ background: isDark ? "#131416" : "#FAF9F7" }}
            >
              <div
                className="mx-auto w-full max-w-[780px] min-h-[680px] rounded-[14px] px-11 py-10"
                style={{
                  background: isDark ? "#1B1C1F" : "#FFFFFF",
                  border: isDark ? "0.5px solid rgba(255,255,255,0.08)" : "0.5px solid rgba(0,0,0,0.06)",
                  boxShadow: isDark ? "0 2px 12px rgba(0,0,0,0.32)" : "0 1px 6px rgba(15,23,42,0.04)",
                }}
              >
                <div className="hidden print:block mb-4 pb-2" style={{ borderBottom: "1px solid #d4d4d4" }}>
                  <div style={{ fontSize: 22, fontWeight: 700 }}>{doc.title}</div>
                </div>
                {text.trim() ? (
                  <RichDocMarkdown
                    md={text}
                    isDark={isDark}
                    onToggleChecklistLine={readOnly ? undefined : handleToggleChecklistLine}
                  />
                ) : (
                  <div className="py-12 text-center text-[13.5px]" style={{ color: "var(--ink-muted)" }}>
                    在左侧输入内容，这里将实时渲染为排版文档…
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : (
          /* Reading / Preview Mode: Centered Clean Paper */
          <div
            className="tp-doc-print-area flex-1 overflow-y-auto px-6 py-8"
            style={{ background: isDark ? "#131416" : "#FAF9F7" }}
          >
            <div
              className="mx-auto w-full max-w-[780px] min-h-[720px] rounded-[14px] px-12 py-11"
              style={{
                background: isDark ? "#1B1C1F" : "#FFFFFF",
                border: isDark ? "0.5px solid rgba(255,255,255,0.08)" : "0.5px solid rgba(0,0,0,0.06)",
                boxShadow: isDark ? "0 2px 12px rgba(0,0,0,0.32)" : "0 1px 6px rgba(15,23,42,0.04)",
              }}
            >
              <div className="hidden print:block mb-4 pb-2" style={{ borderBottom: "1px solid #d4d4d4" }}>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{doc.title}</div>
              </div>
              {text.trim() ? (
                <RichDocMarkdown md={text} isDark={isDark} onToggleChecklistLine={handleToggleChecklistLine} />
              ) : (
                <div className="py-16 text-center text-[14px]" style={{ color: "var(--ink-muted)" }}>
                  空白文档 · 切换到「编辑」模式开始撰写
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Status Footer: Word/Char count + Live Saved Status */}
      <div
        className="flex h-7 shrink-0 items-center justify-between px-4 text-[11.5px]"
        style={{
          background: isDark ? "var(--bg-panel)" : "#FFFFFF",
          borderTop: isDark ? "0.5px solid rgba(255,255,255,0.08)" : "0.5px solid rgba(0,0,0,0.06)",
          color: isDark ? "#9CA3AF" : "#6B7280",
        }}
      >
        <div className="tp-tabular flex items-center gap-3">
          <span>字数 {stats.words}</span>
          <span>字符 {stats.chars}</span>
          {stats.readMins > 0 ? <span>约 {stats.readMins} 分钟阅读</span> : null}
        </div>
        <div className="flex items-center gap-1.5">
          <DocSaveStatus id={doc.id} pending={saveState === "saving"} readOnly={readOnly} />
        </div>
      </div>

      <ForwardMessageModal
        target={forwardTarget}
        onClose={() => setForwardTarget(null)}
      />
    </div>
  );
}
