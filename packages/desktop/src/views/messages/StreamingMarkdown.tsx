import type { Bot } from "@3pace/shared";
import {
  BotAvatar,
  InteractiveUiCard,
  PersonAvatar,
  botInk,
  type InteractiveUiActionEvent,
} from "@3pace/ui";
import {
  Check,
  Copy,
  ExternalLink,
  Eye,
  FileArchive,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Forward,
  Play,
} from "lucide-react";
import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Markdown } from "../../lib/markdown.tsx";

export interface InlineMemberEntity {
  id: string;
  name: string;
  kind: "bot" | "human";
  bot?: Bot;
  avatarUrl?: string | null;
}

interface CompiledInlineMemberMatcher {
  regex: RegExp;
  byLowerName: Map<string, InlineMemberEntity>;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileInlineMemberMatcher(
  members?: InlineMemberEntity[],
): CompiledInlineMemberMatcher | null {
  if (!members || members.length === 0) return null;
  const byLowerName = new Map<string, InlineMemberEntity>();
  for (const raw of members) {
    const cleanName = raw.name.trim();
    if (!cleanName) continue;
    const key = cleanName.toLowerCase();
    if (!byLowerName.has(key)) {
      byLowerName.set(key, { ...raw, name: cleanName });
    }
  }
  if (byLowerName.size === 0) return null;
  const sortedNames = Array.from(byLowerName.values())
    .map((m) => m.name)
    .sort((a, b) => b.length - a.length);
  const pattern = `(@?)(${sortedNames.map(escapeRegExp).join("|")})`;
  return {
    regex: new RegExp(pattern, "gi"),
    byLowerName,
  };
}

function isValidInlineMemberMatch(
  text: string,
  start: number,
  end: number,
  hasAt: boolean,
  matchedName: string,
  member: InlineMemberEntity,
): boolean {
  const prevChar = start > 0 ? text[start - 1]! : "";
  const nextChar = end < text.length ? text[end]! : "";
  const isAsciiOnly = /^[\x00-\x7F]+$/.test(member.name);
  const startsAsciiWord = /^[A-Za-z0-9_]/.test(member.name);
  const endsAsciiWord = /[A-Za-z0-9_]$/.test(member.name);

  if (hasAt) {
    if (prevChar && /[A-Za-z0-9_.]/.test(prevChar)) return false;
    if (endsAsciiWord && nextChar && /[A-Za-z0-9_-]/.test(nextChar)) return false;
    return true;
  }

  if (isAsciiOnly && member.name.length < 2) return false;
  if (isAsciiOnly && matchedName !== member.name) return false;
  if (startsAsciiWord && prevChar && /[A-Za-z0-9_./-]/.test(prevChar)) return false;
  if (endsAsciiWord && nextChar && /[A-Za-z0-9_./-]/.test(nextChar)) return false;
  return true;
}

function InlineMemberChip({
  member,
  onMentionBot,
}: {
  member: InlineMemberEntity;
  onMentionBot?: (name: string) => void;
  variant?: "default" | "on-user-bubble";
}) {
  const nameColor =
    member.kind === "bot"
      ? botInk(member.bot ?? { id: member.id, name: member.name })
      : "var(--ink-primary)";
  const baseClassName =
    "inline-flex items-center gap-1.5 align-middle p-0 m-0 mx-[2px] border-0 bg-transparent font-medium leading-none whitespace-nowrap";

  const inner = (
    <>
      <span
        className="inline-flex shrink-0 items-center justify-center leading-none"
        style={{ transform: "translateY(-0.5px)" }}
      >
        {member.kind === "bot" ? (
          <BotAvatar
            bot={member.bot ?? { id: member.id, name: member.name }}
            size={18}
            staticOnly
            bleed
            title={null}
          />
        ) : (
          <PersonAvatar
            name={member.name}
            avatarUrl={member.avatarUrl ?? undefined}
            size={16}
          />
        )}
      </span>
      <span className="leading-[1.2] group-hover/mchip:underline underline-offset-[3px]" style={{ color: nameColor }}>
        {member.name}
      </span>
    </>
  );

  if (onMentionBot) {
    return (
      <button
        type="button"
        title={`提及 @${member.name}`}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onMentionBot(member.name);
        }}
        className={`group/mchip ${baseClassName} cursor-pointer`}
      >
        {inner}
      </button>
    );
  }

  return (
    <span className={baseClassName}>
      {inner}
    </span>
  );
}

function renderTextWithMatcher(
  text: string,
  keyBase: string,
  matcher: CompiledInlineMemberMatcher | null,
  onMentionBot?: (name: string) => void,
  variant: "default" | "on-user-bubble" = "default",
): ReactNode[] {
  if (!text || !matcher) return text ? [text] : [];
  const out: ReactNode[] = [];
  const re = new RegExp(matcher.regex.source, matcher.regex.flags);
  let last = 0;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = re.exec(text))) {
    const start = m.index;
    const end = start + m[0].length;
    const hasAt = m[1] === "@";
    const matchedName = m[2] ?? "";
    const member = matcher.byLowerName.get(matchedName.toLowerCase());
    if (!member || !isValidInlineMemberMatch(text, start, end, hasAt, matchedName, member)) {
      re.lastIndex = start + 1;
      continue;
    }
    if (start > last) {
      out.push(text.slice(last, start));
    }
    out.push(
      <InlineMemberChip
        key={`${keyBase}-m-${idx++}`}
        member={member}
        onMentionBot={onMentionBot}
        variant={variant}
      />,
    );
    last = end;
  }
  if (last === 0) return [text];
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function renderTextWithInlineMembers(
  text: string,
  keyBase: string,
  inlineMembers?: InlineMemberEntity[],
  onMentionBot?: (name: string) => void,
  variant: "default" | "on-user-bubble" = "default",
): ReactNode[] {
  const matcher = compileInlineMemberMatcher(inlineMembers);
  return renderTextWithMatcher(text, keyBase, matcher, onMentionBot, variant);
}

const LOCAL_FILE_EXT_RE =
  /\.(pdf|png|jpe?g|webp|gif|svg|md|markdown|html?|csv|tsv|json|tsx?|jsx?|py|txt|docx?|xlsx?|pptx?|zip|tar|gz|log|yaml|yml|xml|sql|sh)$/i;

const LOCAL_PREFIX_RE = /^(?:\/Users\/|\/Volumes\/|\/tmp\/|~\/|file:\/\/)/i;

function isLocalFileHref(rawHref: string): boolean {
  const href = rawHref.trim();
  if (!href) return false;
  if (/^(?:https?:|mailto:|tel:|data:|javascript:|#)/i.test(href)) return false;
  if (LOCAL_PREFIX_RE.test(href)) return true;
  const withoutHash = href.replace(/#L?\d+.*$/i, "").replace(/\?.*$/, "");
  return LOCAL_FILE_EXT_RE.test(withoutHash);
}

function safeDecodeUriPath(raw: string): string {
  let current = raw;
  for (let pass = 0; pass < 2; pass += 1) {
    if (!/%[0-9A-Fa-f]{2}/.test(current)) break;
    try {
      const decoded = decodeURIComponent(current);
      if (decoded === current) break;
      current = decoded;
    } catch {
      const decoded = current.replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
        try {
          return decodeURIComponent(seq);
        } catch {
          return seq;
        }
      });
      if (decoded === current) break;
      current = decoded;
    }
  }
  return current;
}

function normalizeLocalFilePath(rawHref: string): string {
  let cleaned = rawHref.trim().replace(/#L?\d+.*$/i, "");
  if (/^file:\/\//i.test(cleaned)) {
    cleaned = cleaned.replace(/^file:\/\/localhost/i, "").replace(/^file:\/\//i, "");
  }
  return safeDecodeUriPath(cleaned);
}

function basenameFromPath(filePath: string): string {
  const clean = filePath.replace(/[\\/]+$/, "");
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

function openUrlSafely(url: string) {
  if (window.threePace?.openExternal) {
    void window.threePace.openExternal(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

function revealPathSafely(absPath: string) {
  if (window.threePace?.revealInFinder) {
    void window.threePace.revealInFinder(absPath);
  }
}

interface LocalFileHandlers {
  onPreviewLocalFile?: (filePath: string, label: string) => void;
  onForwardLocalFile?: (filePath: string, label: string) => void;
  onSendToTerminal?: (command: string) => void;
  onInteractiveUiAction?: (event: InteractiveUiActionEvent) => void;
  memberMatcher?: CompiledInlineMemberMatcher | null;
  onMentionBot?: (name: string) => void;
}

const INTERACTIVE_UI_FENCE_RE = /^(?:3pace-ui|openui)$/i;

function isInteractiveUiFence(lang: string): boolean {
  return INTERACTIVE_UI_FENCE_RE.test(lang.trim());
}

const HAS_INTERACTIVE_UI_BLOCK_RE = /^\s*```(?:3pace-ui|openui)\s*$/im;

const RUNNABLE_TERMINAL_LANG_RE =
  /^(?:sh|shell|bash|zsh|console|cmd|powershell|ps1|fish|terminal|shellsession)$/i;

const SHELL_CMD_LINE_RE =
  /^(?:\$\s+|(?:git|npm|pnpm|yarn|bun|npx|node|python3?|pip3?|uv|curl|wget|cd|ls|ll|pwd|cat|echo|printf|mkdir|rm|cp|mv|touch|chmod|chown|export|source|brew|docker|podman|kubectl|cargo|go|make|cmake|ssh|scp|rsync|tar|zip|unzip|grep|rg|find|sed|awk|tail|head|ps|kill|lsof|open|pbcopy|env|sudo|which|whoami|uname)\b)/;

function isRunnableTerminalBlock(lang: string, code: string): boolean {
  const trimmedCode = code.trim();
  if (!trimmedCode) return false;
  const cleanLang = lang.trim();
  if (cleanLang && RUNNABLE_TERMINAL_LANG_RE.test(cleanLang)) return true;
  if (!cleanLang || cleanLang.toLowerCase() === "text" || cleanLang.toLowerCase() === "txt") {
    const activeLines = trimmedCode
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith("#"));
    return activeLines.length > 0 && SHELL_CMD_LINE_RE.test(activeLines[0]!);
  }
  return false;
}

function normalizeCommandForTerminal(raw: string): string {
  const lines = raw.replace(/\r\n/g, "\n").trim().split("\n");
  const activeLines = lines.filter((l) => l.trim().length > 0 && !l.trim().startsWith("#"));
  const allPrefixedWithDollar =
    activeLines.length > 0 && activeLines.every((l) => /^\s*\$\s+/.test(l));
  if (!allPrefixedWithDollar) return lines.join("\n");
  return lines.map((l) => l.replace(/^\s*\$\s+/, "")).join("\n");
}

function getInlineFileVisual(filePath: string, label: string): {
  color: string;
  Icon: typeof FileText;
} {
  const sample = `${label} ${filePath}`.toLowerCase();
  if (/\.pdf(\b|$)/.test(sample)) return { color: "#C84B31", Icon: FileText };
  if (/\.(png|jpe?g|webp|gif|svg|avif|bmp|ico)(\b|$)/.test(sample)) {
    return { color: "#7C3AED", Icon: FileImage };
  }
  if (/\.(xlsx?|csv|numbers)(\b|$)/.test(sample)) {
    return { color: "#15803D", Icon: FileSpreadsheet };
  }
  if (/\.(zip|tar|gz|tgz|rar|7z)(\b|$)/.test(sample)) {
    return { color: "#B45309", Icon: FileArchive };
  }
  if (/\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|json|yaml|yml|css|html|sh|sql)(\b|$)/.test(sample)) {
    return { color: "#0369A1", Icon: FileCode };
  }
  return { color: "#2563EB", Icon: FileText };
}

function InlineLocalFileChip({
  filePath,
  label,
  onPreviewLocalFile,
  onForwardLocalFile,
}: {
  filePath: string;
  label: string;
} & LocalFileHandlers) {
  const displayLabel = label.trim() || basenameFromPath(filePath);
  const { color, Icon } = getInlineFileVisual(filePath, displayLabel);
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(ev.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const hasMenuActions = Boolean(onPreviewLocalFile && onForwardLocalFile);

  return (
    <span ref={wrapRef} className="relative mx-[2px] inline-flex max-w-full align-baseline">
      <button
        type="button"
        title={filePath}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (hasMenuActions) {
            setMenuOpen((v) => !v);
          } else if (onPreviewLocalFile) {
            onPreviewLocalFile(filePath, displayLabel);
          } else {
            revealPathSafely(filePath);
          }
        }}
        className="group/fchip inline-flex max-w-full cursor-pointer items-center gap-1 border-0 bg-transparent p-0 align-baseline font-medium leading-none"
        style={{ color, verticalAlign: "baseline" }}
      >
        <Icon
          size={13.5}
          strokeWidth={1.9}
          className="shrink-0"
          style={{ transform: "translateY(1px)" }}
        />
        <span className="max-w-[280px] truncate leading-[1.3] underline-offset-[3px] group-hover/fchip:underline">
          {displayLabel}
        </span>
      </button>

      {menuOpen && hasMenuActions ? (
        <span
          className="absolute left-0 top-full z-50 mt-1 inline-flex items-center gap-0.5 rounded-[9px] bg-[var(--bg-elevated)] p-1 shadow-lg"
          style={{ border: "0.5px solid var(--edge-hairline)" }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              onPreviewLocalFile?.(filePath, displayLabel);
            }}
            className="inline-flex h-[24px] cursor-pointer items-center gap-1 whitespace-nowrap rounded-[6px] border-0 bg-transparent px-2 text-[11.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Eye size={11.5} />
            <span>预览</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              onForwardLocalFile?.(filePath, displayLabel);
            }}
            className="inline-flex h-[24px] cursor-pointer items-center gap-1 whitespace-nowrap rounded-[6px] border-0 bg-transparent px-2 text-[11.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Forward size={11.5} />
            <span>转发</span>
          </button>
        </span>
      ) : null}
    </span>
  );
}

function CodeBlock({
  lang,
  code,
  onSendToTerminal,
}: {
  lang: string;
  code: string;
  onSendToTerminal?: (command: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [sent, setSent] = useState(false);
  const canSendToTerminal = Boolean(onSendToTerminal && isRunnableTerminalBlock(lang, code));

  const copy = () => {
    void navigator.clipboard.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  const sendToTerminal = () => {
    if (!onSendToTerminal) return;
    const normalized = normalizeCommandForTerminal(code);
    if (!normalized.trim()) return;
    onSendToTerminal(normalized);
    setSent(true);
    window.setTimeout(() => setSent(false), 1400);
  };

  return (
    <div
      className="my-2 overflow-hidden rounded-[12px]"
      style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
    >
      <div
        className="flex h-[30px] items-center justify-between gap-2 px-3"
        style={{
          borderBottom: "0.5px solid var(--edge-hairline)",
          fontSize: 11,
          color: "var(--ink-tertiary)",
        }}
      >
        <span className="font-mono-code truncate">{lang || "code"}</span>
        <div className="flex shrink-0 items-center gap-1">
          {canSendToTerminal ? (
            <button
              type="button"
              onClick={sendToTerminal}
              title="在右侧持久化终端一键运行"
              className="tp-press inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer border-0 bg-transparent"
              style={{ fontSize: 11, color: sent ? "var(--status-online)" : "var(--ink-secondary)" }}
            >
              {sent ? <Check size={11} /> : <Play size={10} fill="currentColor" />}
              {sent ? "已运行" : "一键运行"}
            </button>
          ) : null}
          <button
            type="button"
            onClick={copy}
            className="tp-press inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer border-0 bg-transparent"
            style={{ fontSize: 11 }}
          >
            {copied ? <Check size={11} /> : <Copy size={11} />}
            {copied ? "已复制" : "复制"}
          </button>
        </div>
      </div>
      <pre
        className="font-mono-code"
        style={{
          margin: 0,
          padding: "10px 12px",
          fontSize: 12.5,
          lineHeight: 1.55,
          overflowX: "auto",
          whiteSpace: "pre",
          color: "var(--ink-primary)",
        }}
      >
        {code}
      </pre>
    </div>
  );
}

function renderInlineWithFiles(
  text: string,
  keyBase: string,
  handlers: LocalFileHandlers,
): ReactNode[] {
  const out: ReactNode[] = [];
  const re =
    /(`[^`]+`)|(\*\*[^*]+\*\*)|(~~[^~]+~~)|(\*[^*\s][^*]*\*)|(\[([^\]]+)\]\(([^)\s]+)\))|(https?:\/\/[^\s<>()]+)|((?:file:\/\/\/|\/Users\/|\/Volumes\/|\/tmp\/)[^\s,，。；;)"'`<>]+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) {
      out.push(
        ...renderTextWithMatcher(
          text.slice(last, m.index),
          `${keyBase}-t-${i++}`,
          handlers.memberMatcher ?? null,
          handlers.onMentionBot,
        ),
      );
    }
    const key = `${keyBase}-${i++}`;
    const tok = m[0];
    if (m[1]) {
      const inner = tok.slice(1, -1);
      if (isLocalFileHref(inner)) {
        const filePath = normalizeLocalFilePath(inner);
        out.push(
          <InlineLocalFileChip
            key={key}
            filePath={filePath}
            label={basenameFromPath(filePath)}
            onPreviewLocalFile={handlers.onPreviewLocalFile}
            onForwardLocalFile={handlers.onForwardLocalFile}
          />,
        );
      } else {
        out.push(<code key={key}>{inner}</code>);
      }
    } else if (m[2]) {
      out.push(
        <strong key={key} style={{ fontWeight: 600 }}>
          {renderInlineWithFiles(tok.slice(2, -2), key, handlers)}
        </strong>,
      );
    } else if (m[3]) {
      out.push(
        <del key={key} style={{ opacity: 0.65 }}>
          {renderInlineWithFiles(tok.slice(2, -2), key, handlers)}
        </del>,
      );
    } else if (m[4]) {
      out.push(<em key={key}>{renderInlineWithFiles(tok.slice(1, -1), key, handlers)}</em>);
    } else if (m[5]) {
      const label = m[6] ?? "";
      const href = m[7] ?? "";
      if (isLocalFileHref(href)) {
        const filePath = normalizeLocalFilePath(href);
        out.push(
          <InlineLocalFileChip
            key={key}
            filePath={filePath}
            label={label}
            onPreviewLocalFile={handlers.onPreviewLocalFile}
            onForwardLocalFile={handlers.onForwardLocalFile}
          />,
        );
      } else if (/^https?:\/\//i.test(href)) {
        out.push(
          <button
            key={key}
            type="button"
            onClick={() => openUrlSafely(href)}
            className="inline-flex items-center gap-0.5 underline underline-offset-3 opacity-90 hover:opacity-100 border-0 bg-transparent p-0 text-inherit cursor-pointer"
          >
            {label}
            <ExternalLink size={11} className="shrink-0 opacity-60" />
          </button>,
        );
      } else {
        out.push(tok);
      }
    } else if (m[8]) {
      const url = m[8].replace(/[.,;:!?)]+$/, "");
      const trailing = m[8].slice(url.length);
      out.push(
        <button
          key={key}
          type="button"
          onClick={() => openUrlSafely(url)}
          className="inline-flex items-center gap-0.5 underline underline-offset-3 opacity-90 hover:opacity-100 break-all text-left border-0 bg-transparent p-0 text-inherit cursor-pointer"
        >
          {url}
        </button>,
      );
      if (trailing) out.push(trailing);
    } else if (m[9]) {
      const rawPath = m[9];
      const filePath = normalizeLocalFilePath(rawPath);
      const isExplicitFileUrl = /^file:\/\//i.test(rawPath);
      if (
        (isExplicitFileUrl || LOCAL_FILE_EXT_RE.test(filePath)) &&
        (handlers.onPreviewLocalFile || handlers.onForwardLocalFile)
      ) {
        out.push(
          <InlineLocalFileChip
            key={key}
            filePath={filePath}
            label={basenameFromPath(filePath)}
            onPreviewLocalFile={handlers.onPreviewLocalFile}
            onForwardLocalFile={handlers.onForwardLocalFile}
          />,
        );
      } else {
        out.push(
          <button
            key={key}
            type="button"
            title="在访达中显示该路径"
            onClick={() => revealPathSafely(filePath)}
            className="font-mono-code inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)] border-0 cursor-pointer"
            style={{ background: "var(--bg-subtle)", fontSize: "0.9em", color: "var(--ink-primary)" }}
          >
            <FolderOpen size={11} className="shrink-0 opacity-65" />
            {rawPath}
          </button>,
        );
      }
    }
    last = m.index + tok.length;
  }
  if (last < text.length) {
    out.push(
      ...renderTextWithMatcher(
        text.slice(last),
        `${keyBase}-tail`,
        handlers.memberMatcher ?? null,
        handlers.onMentionBot,
      ),
    );
  }
  return out;
}

type ListItem = { indent: number; ordered: boolean; text: string };

function renderListWithFiles(
  items: ListItem[],
  key: string,
  handlers: LocalFileHandlers,
): ReactNode {
  const base = items[0]!.indent;
  const ordered = items[0]!.ordered;
  const groups: { item: ListItem; children: ListItem[] }[] = [];
  for (const it of items) {
    if (it.indent > base && groups.length > 0) groups[groups.length - 1]!.children.push(it);
    else groups.push({ item: it, children: [] });
  }
  const Tag = ordered ? "ol" : "ul";
  return (
    <Tag key={key} style={{ margin: "4px 0", paddingLeft: 22, listStyle: ordered ? "decimal" : "disc" }}>
      {groups.map((g, i) => (
        <li key={`${key}-${i}`} style={{ margin: "3px 0", paddingLeft: 2 }}>
          {renderInlineWithFiles(g.item.text, `${key}-${i}`, handlers)}
          {g.children.length > 0 ? renderListWithFiles(g.children, `${key}-${i}-c`, handlers) : null}
        </li>
      ))}
    </Tag>
  );
}

function splitTableCells(row: string): string[] {
  const trimmed = row.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

function isTableSeparator(row: string): boolean {
  const trimmed = row.trim();
  if (!trimmed.includes("|") && !trimmed.includes("-")) return false;
  const cells = splitTableCells(trimmed);
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function RichMarkdownWithLocalFiles({
  text,
  trailingSpacer,
  isBlockStreaming = false,
  onPreviewLocalFile,
  onForwardLocalFile,
  onSendToTerminal,
  onInteractiveUiAction,
  memberMatcher,
  onMentionBot,
}: {
  text: string;
  trailingSpacer?: ReactNode;
  isBlockStreaming?: boolean;
} & LocalFileHandlers) {
  const handlers: LocalFileHandlers = {
    onPreviewLocalFile,
    onForwardLocalFile,
    onSendToTerminal,
    onInteractiveUiAction,
    memberMatcher,
    onMentionBot,
  };
  const lines = text.replace(/\r\n/g, "\n").trimEnd().split("\n");
  const blocks: ReactNode[] = [];
  let para: string[] = [];
  let list: ListItem[] = [];
  let k = 0;

  const flushPara = (appendSpacer?: ReactNode) => {
    if (para.length) {
      const key = `p${k++}`;
      blocks.push(
        <p key={key} style={{ margin: "6px 0" }}>
          {para.map((l, i) => (
            <Fragment key={i}>
              {i > 0 ? <br /> : null}
              {renderInlineWithFiles(l, `${key}-${i}`, handlers)}
            </Fragment>
          ))}
          {appendSpacer ?? null}
        </p>,
      );
      para = [];
    }
  };

  const flushList = () => {
    if (list.length) {
      blocks.push(renderListWithFiles(list, `l${k++}`, handlers));
      list = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = line.match(/^\s*```([\w+-]*)\s*$/);
    if (fence) {
      flushPara();
      flushList();
      const lang = fence[1] ?? "";
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i]!)) code.push(lines[i++]!);
      const fenceClosed = i < lines.length && /^\s*```/.test(lines[i]!);
      if (isInteractiveUiFence(lang)) {
        blocks.push(
          <InteractiveUiCard
            key={`ui${k++}`}
            rawJson={code.join("\n")}
            isStreaming={isBlockStreaming && !fenceClosed}
            onAction={onInteractiveUiAction}
          />,
        );
      } else {
        blocks.push(
          <CodeBlock
            key={`c${k++}`}
            lang={lang}
            code={code.join("\n")}
            onSendToTerminal={onSendToTerminal}
          />,
        );
      }
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      flushPara();
      flushList();
      const headers = splitTableCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().includes("|") && lines[i]!.trim() !== "") {
        rows.push(splitTableCells(lines[i]!));
        i++;
      }
      i--;
      const tKey = `tbl${k++}`;
      blocks.push(
        <div
          key={tKey}
          className="my-2.5 overflow-x-auto rounded-[10px]"
          style={{ border: "0.5px solid var(--edge-hairline)" }}
        >
          <table className="w-full border-collapse text-left" style={{ fontSize: 13 }}>
            <thead>
              <tr
                style={{
                  background: "var(--bg-panel)",
                  borderBottom: "0.5px solid var(--edge-hairline)",
                }}
              >
                {headers.map((h, hi) => (
                  <th
                    key={hi}
                    className="px-3 py-2"
                    style={{ fontWeight: 500, color: "var(--ink-primary)" }}
                  >
                    {renderInlineWithFiles(h, `${tKey}-h-${hi}`, handlers)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr
                  key={ri}
                  style={{ borderTop: ri > 0 ? "0.5px solid var(--edge-hairline)" : undefined }}
                >
                  {headers.map((_, ci) => (
                    <td key={ci} className="px-3 py-1.5" style={{ color: "var(--ink-secondary)" }}>
                      {renderInlineWithFiles(r[ci] ?? "", `${tKey}-r-${ri}-${ci}`, handlers)}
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

    const blockquote = line.match(/^\s*>\s?(.*)$/);
    if (blockquote) {
      flushPara();
      flushList();
      const qLines: string[] = [blockquote[1]!];
      while (i + 1 < lines.length && /^\s*>\s?/.test(lines[i + 1]!)) {
        i++;
        qLines.push(lines[i]!.replace(/^\s*>\s?/, ""));
      }
      const qKey = `q${k++}`;
      blocks.push(
        <blockquote
          key={qKey}
          style={{
            margin: "8px 0",
            paddingLeft: 12,
            borderLeft: "2px solid var(--edge-strong)",
            color: "var(--ink-secondary)",
          }}
        >
          {qLines.map((ql, qi) => (
            <Fragment key={qi}>
              {qi > 0 ? <br /> : null}
              {renderInlineWithFiles(ql, `${qKey}-${qi}`, handlers)}
            </Fragment>
          ))}
        </blockquote>,
      );
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      flushPara();
      flushList();
      const level = heading[1]!.length;
      blocks.push(
        <div
          key={`h${k++}`}
          style={{ margin: "14px 0 6px", fontSize: level <= 2 ? 16 : 14.5, fontWeight: 500 }}
        >
          {renderInlineWithFiles(heading[2]!, `h${k}`, handlers)}
        </div>,
      );
      continue;
    }
    if (/^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line)) {
      flushPara();
      flushList();
      blocks.push(
        <hr
          key={`r${k++}`}
          style={{ border: 0, borderTop: "0.5px solid var(--edge-strong)", margin: "12px 0" }}
        />,
      );
      continue;
    }
    const item = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (item) {
      flushPara();
      list.push({
        indent: item[1]!.replace(/\t/g, "  ").length,
        ordered: /\d/.test(item[2]!),
        text: item[3]!,
      });
      continue;
    }
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    if (list.length && /^\s{2,}/.test(line)) {
      list[list.length - 1]!.text += ` ${line.trim()}`;
      continue;
    }
    flushList();
    para.push(line);
  }
  flushPara(list.length === 0 ? trailingSpacer : undefined);
  flushList();
  return <div className="tp-md">{blocks}</div>;
}

const MemoMarkdownBlock = memo(function MemoMarkdownBlock({
  text,
  trailingSpacer,
  isBlockStreaming = false,
  onPreviewLocalFile,
  onForwardLocalFile,
  onSendToTerminal,
  onInteractiveUiAction,
  memberMatcher,
  onMentionBot,
}: {
  text: string;
  trailingSpacer?: ReactNode;
  isBlockStreaming?: boolean;
} & LocalFileHandlers) {
  if (
    onPreviewLocalFile ||
    onForwardLocalFile ||
    onSendToTerminal ||
    onInteractiveUiAction ||
    memberMatcher ||
    trailingSpacer ||
    HAS_INTERACTIVE_UI_BLOCK_RE.test(text)
  ) {
    return (
      <RichMarkdownWithLocalFiles
        text={text}
        trailingSpacer={trailingSpacer}
        isBlockStreaming={isBlockStreaming}
        onPreviewLocalFile={onPreviewLocalFile}
        onForwardLocalFile={onForwardLocalFile}
        onSendToTerminal={onSendToTerminal}
        onInteractiveUiAction={onInteractiveUiAction}
        memberMatcher={memberMatcher}
        onMentionBot={onMentionBot}
      />
    );
  }
  return <Markdown text={text} />;
});

/**
 * Streamdown-style stabilization for an actively-streaming Markdown block:
 * - Auto-closes unclosed fenced code blocks (preserving open interactive UI blocks so
 *   InteractiveUiCard can show its calm streaming state).
 * - Stabilizes partial Markdown table separator & trailing incomplete data rows.
 * - Auto-closes unclosed inline code backticks and inline bold/strikethrough delimiters.
 */
function stabilizeStreamingMarkdownBlock(raw: string): string {
  if (!raw) return raw;
  const lines = raw.replace(/\r\n/g, "\n").split("\n");

  let inFence = false;
  let fenceLang = "";
  for (const line of lines) {
    const openMatch = !inFence ? line.match(/^\s*```([\w+-]*)\s*$/) : null;
    if (openMatch) {
      inFence = true;
      fenceLang = openMatch[1] ?? "";
    } else if (inFence && /^\s*```/.test(line)) {
      inFence = false;
      fenceLang = "";
    }
  }

  // Unclosed fenced code block: leave `3pace-ui`/`openui` open so InteractiveUiCard knows it's streaming,
  // and auto-close regular code blocks so they never flash raw backticks.
  if (inFence) {
    if (isInteractiveUiFence(fenceLang)) {
      return raw;
    }
    return `${raw}\n\`\`\``;
  }

  // Stabilize incomplete Markdown tables in the active block
  if (lines.length >= 2 && lines[0]!.includes("|")) {
    const headerCells = splitTableCells(lines[0]!);
    if (headerCells.length >= 2) {
      const sepRaw = lines[1]!.trim();
      const looksLikePartialSep =
        sepRaw.length > 0 &&
        /^[|\s:-]+$/.test(sepRaw) &&
        sepRaw.includes("-");
      if (looksLikePartialSep && !isTableSeparator(lines[1]!)) {
        lines[1] = `| ${headerCells.map(() => "---").join(" | ")} |`;
      }
      if (isTableSeparator(lines[1]!)) {
        const lastIdx = lines.length - 1;
        if (lastIdx >= 2) {
          const lastLine = lines[lastIdx]!;
          if (lastLine.trim().length > 0 && lastLine.includes("|")) {
            const cells = splitTableCells(lastLine);
            if (cells.length < headerCells.length) {
              const padded = [
                ...cells,
                ...Array.from({ length: headerCells.length - cells.length }, () => ""),
              ];
              lines[lastIdx] = `| ${padded.join(" | ")} |`;
            }
          }
        }
      }
    }
  }

  // Auto-close unclosed inline code backticks and ** / ~~ on the trailing line
  const lastIdx = lines.length - 1;
  if (lastIdx >= 0) {
    let tail = lines[lastIdx]!;
    if (tail && !/^\s*```/.test(tail)) {
      const singleTicks = (tail.match(/(?<!`)`(?!`)/g) ?? []).length;
      if (singleTicks % 2 === 1) {
        tail += "`";
      } else {
        // Only close ** or ~~ outside inline code segments
        const strippedInlineCode = tail.replace(/`[^`]*`/g, "");
        const boldTokens = (strippedInlineCode.match(/\*\*/g) ?? []).length;
        if (boldTokens % 2 === 1 && !/\*\*\s*$/.test(strippedInlineCode)) {
          tail += "**";
        }
        const strikeTokens = (strippedInlineCode.match(/~~/g) ?? []).length;
        if (strikeTokens % 2 === 1 && !/~~\s*$/.test(strippedInlineCode)) {
          tail += "~~";
        }
      }
      lines[lastIdx] = tail;
    }
  }

  return lines.join("\n");
}

/**
 * Splits Markdown into completed top-level blocks (separated by blank lines outside
 * fenced code blocks, or immediately after a closing fence) and the trailing active
 * block currently being streamed.
 */
function splitStreamingMarkdownBlocks(text: string): { completed: string[]; active: string } {
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const completed: string[] = [];
  let current: string[] = [];
  let inFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      if (!inFence) {
        if (current.length > 0) {
          completed.push(current.join("\n"));
          current = [];
        }
        inFence = true;
        current.push(line);
      } else {
        inFence = false;
        current.push(line);
        // Once a fenced block closes and there is more content (or a trailing newline),
        // settle it immediately so it memoizes and never re-renders.
        if (i < lines.length - 1) {
          completed.push(current.join("\n"));
          current = [];
        }
      }
      continue;
    }

    if (!inFence && line.trim() === "") {
      if (current.length > 0) {
        completed.push(current.join("\n"));
        current = [];
      }
      continue;
    }

    current.push(line);
  }

  return {
    completed,
    active: current.join("\n"),
  };
}

function isPlainProseBlock(block: string): boolean {
  if (!block || block.includes("\n")) return false;
  if (/^\s*(?:```|#{1,4}\s|>\s?|[-*+]\s|\d+[.)]\s|\|)/.test(block)) return false;
  if (/[`*_~[\]]|https?:\/\/|\/Users\/|\/Volumes\/|\/tmp\/|file:\/\//.test(block)) return false;
  return true;
}

function advanceToWordBoundary(text: string, fromLen: number, rawNextLen: number): number {
  const targetLen = text.length;
  let next = Math.min(targetLen, Math.max(fromLen + 1, rawNextLen));

  // Never split a UTF-16 surrogate pair (emoji, astral CJK)
  if (next < targetLen) {
    const code = text.charCodeAt(next - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      next += 1;
    }
  }

  // Complete a short ASCII word rather than cutting mid-word
  if (
    next < targetLen &&
    /[A-Za-z0-9]/.test(text[next - 1] ?? "") &&
    /[A-Za-z0-9]/.test(text[next] ?? "")
  ) {
    const maxSnap = Math.min(targetLen, next + 6);
    let probe = next;
    while (probe < maxSnap && /[A-Za-z0-9]/.test(text[probe] ?? "")) {
      probe += 1;
    }
    if (probe < targetLen && !/[A-Za-z0-9]/.test(text[probe] ?? "")) {
      next = probe;
    }
  }

  return Math.min(targetLen, next);
}

export interface StreamingMarkdownProps {
  text: string;
  isStreaming?: boolean;
  trailingSpacer?: ReactNode;
  inlineMembers?: InlineMemberEntity[];
  onMentionBot?: (name: string) => void;
  onPreviewLocalFile?: (filePath: string, label: string) => void;
  onForwardLocalFile?: (filePath: string, label: string) => void;
  onSendToTerminal?: (command: string) => void;
  onInteractiveUiAction?: (event: InteractiveUiActionEvent) => void;
}

export function StreamingMarkdown({
  text,
  isStreaming = false,
  trailingSpacer,
  inlineMembers,
  onMentionBot,
  onPreviewLocalFile,
  onForwardLocalFile,
  onSendToTerminal,
  onInteractiveUiAction,
}: StreamingMarkdownProps) {
  const memberMatcher = useMemo(
    () => compileInlineMemberMatcher(inlineMembers),
    [inlineMembers],
  );
  const [revealState, setRevealState] = useState<{
    displayedLen: number;
    prevLen: number;
    tick: number;
  }>(() => ({
    displayedLen: isStreaming && text.length <= 24 ? 0 : text.length,
    prevLen: isStreaming && text.length <= 24 ? 0 : text.length,
    tick: 0,
  }));

  const targetTextRef = useRef(text);
  targetTextRef.current = text;
  const displayedLenRef = useRef(revealState.displayedLen);
  displayedLenRef.current = revealState.displayedLen;
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isStreaming) {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      displayedLenRef.current = text.length;
      setRevealState((prev) =>
        prev.displayedLen === text.length && prev.prevLen === text.length
          ? prev
          : { displayedLen: text.length, prevLen: text.length, tick: prev.tick },
      );
      return;
    }

    if (text.length < displayedLenRef.current) {
      displayedLenRef.current = text.length;
      setRevealState((prev) => ({
        displayedLen: text.length,
        prevLen: text.length,
        tick: prev.tick + 1,
      }));
      return;
    }

    if (displayedLenRef.current >= text.length) return;
    if (rafRef.current !== null) return;

    const stepFrame = () => {
      const target = targetTextRef.current;
      const cur = displayedLenRef.current;
      const backlog = target.length - cur;

      if (backlog <= 0) {
        rafRef.current = null;
        return;
      }

      const rawStep =
        backlog <= 6
          ? 1
          : backlog <= 24
            ? Math.ceil(backlog * 0.22)
            : backlog <= 96
              ? Math.ceil(backlog * 0.28)
              : Math.ceil(backlog * 0.4);

      const nextLen = advanceToWordBoundary(target, cur, cur + rawStep);
      displayedLenRef.current = nextLen;
      setRevealState((prev) => ({
        displayedLen: nextLen,
        prevLen: cur,
        tick: prev.tick + 1,
      }));

      if (nextLen < targetTextRef.current.length) {
        rafRef.current = window.requestAnimationFrame(stepFrame);
      } else {
        rafRef.current = null;
      }
    };

    rafRef.current = window.requestAnimationFrame(stepFrame);
  }, [text, isStreaming]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  const visibleText = isStreaming ? text.slice(0, revealState.displayedLen) : text;

  const { completed, active } = useMemo(
    () => (isStreaming ? splitStreamingMarkdownBlocks(visibleText) : { completed: [], active: "" }),
    [isStreaming, visibleText],
  );

  const stabilizedActive = useMemo(
    () => (isStreaming && active ? stabilizeStreamingMarkdownBlock(active) : active),
    [isStreaming, active],
  );

  if (!isStreaming) {
    return (
      <MemoMarkdownBlock
        text={text}
        trailingSpacer={trailingSpacer}
        onPreviewLocalFile={onPreviewLocalFile}
        onForwardLocalFile={onForwardLocalFile}
        onSendToTerminal={onSendToTerminal}
        onInteractiveUiAction={onInteractiveUiAction}
        memberMatcher={memberMatcher}
        onMentionBot={onMentionBot}
      />
    );
  }

  const freshChunkLen = Math.max(0, revealState.displayedLen - revealState.prevLen);
  const activeHasMemberToken = Boolean(
    memberMatcher &&
      (() => {
        const probe = new RegExp(memberMatcher.regex.source, memberMatcher.regex.flags);
        return probe.test(active);
      })(),
  );
  const canFadeInlineTail =
    freshChunkLen > 0 &&
    freshChunkLen < active.length &&
    isPlainProseBlock(active) &&
    !activeHasMemberToken;

  return (
    <div className="tp-stream-md">
      {completed.map((block, idx) => (
        <MemoMarkdownBlock
          key={idx}
          text={block}
          onPreviewLocalFile={onPreviewLocalFile}
          onForwardLocalFile={onForwardLocalFile}
          onSendToTerminal={onSendToTerminal}
          onInteractiveUiAction={onInteractiveUiAction}
          memberMatcher={memberMatcher}
          onMentionBot={onMentionBot}
        />
      ))}
      {stabilizedActive ? (
        canFadeInlineTail ? (
          <div className="tp-md">
            <p style={{ margin: "6px 0" }}>
              {active.slice(0, active.length - freshChunkLen)}
              <span key={revealState.tick} className="tp-stream-fade">
                {active.slice(active.length - freshChunkLen)}
              </span>
            </p>
          </div>
        ) : (
          <MemoMarkdownBlock
            text={stabilizedActive}
            isBlockStreaming
            onPreviewLocalFile={onPreviewLocalFile}
            onForwardLocalFile={onForwardLocalFile}
            onSendToTerminal={onSendToTerminal}
            onInteractiveUiAction={onInteractiveUiAction}
            memberMatcher={memberMatcher}
            onMentionBot={onMentionBot}
          />
        )
      ) : null}
    </div>
  );
}
