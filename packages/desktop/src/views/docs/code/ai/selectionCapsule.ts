/**
 * Track 3 → Track 0 contract: every AI entry point in the code IDE (selection, symbol, terminal error, ⌘K)
 * produces one `EditorSelectionCapsule`. Sending still goes through the legacy `FileContextCapsule`
 * (`toLegacyCapsule`) plus a fenced excerpt in the prompt, so the message protocol is unchanged.
 */
import {
  deriveSelectionLabel,
  EDITOR_CAPSULE_EXCERPT_MAX,
  type EditorSelectionCapsule,
} from "@3pace/shared";

export type CodeCapsuleInput =
  | { source: "local_file"; absolutePath: string; relativePath: string; title: string; text: string; from: number; to: number }
  | { source: "symbol"; absolutePath: string; relativePath: string; title: string; text: string; from: number; to: number; symbol: string }
  | { source: "code_doc"; docId: string; title: string; text: string; from: number; to: number; baseVersionId: string | null }
  | { source: "terminal"; cwd: string; text: string };

// CSI, OSC (BEL or ST terminated) and the remaining two-byte escapes
const ANSI_RE = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

function lineOf(text: string, offset: number): number {
  let line = 1;
  const end = Math.min(Math.max(0, offset), text.length);
  for (let i = 0; i < end; i += 1) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

function lineStartOffset(text: string, offset: number): number {
  return text.lastIndexOf("\n", Math.max(0, offset - 1)) + 1;
}

function lineEndOffset(text: string, offset: number): number {
  const idx = text.indexOf("\n", offset);
  return idx === -1 ? text.length : idx;
}

/** Normalizes a selection; an empty selection (or a symbol) expands to its full line(s). */
function resolveRange(text: string, from: number, to: number, expandToLines: boolean) {
  let a = Math.max(0, Math.min(from, to, text.length));
  let b = Math.min(text.length, Math.max(from, to));
  if (a === b || expandToLines) {
    a = lineStartOffset(text, a);
    b = lineEndOffset(text, b === a ? a : b);
  }
  const lineStart = lineOf(text, a);
  const lineEnd = lineOf(text, Math.max(a, b - (b > a && text[b - 1] === "\n" ? 1 : 0)));
  return { from: a, to: b, lineStart, lineEnd, excerpt: text.slice(a, b) };
}

function cap(excerpt: string): string {
  return excerpt.length > EDITOR_CAPSULE_EXCERPT_MAX ? excerpt.slice(0, EDITOR_CAPSULE_EXCERPT_MAX) : excerpt;
}

function basename(p: string): string {
  const parts = p.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || p;
}

export function buildCodeCapsule(input: CodeCapsuleInput): EditorSelectionCapsule {
  if (input.source === "terminal") {
    const excerpt = cap(stripAnsi(input.text).replace(/\r\n?/g, "\n").replace(/\s+$/, ""));
    const anchor = { kind: "text" as const, from: 0, to: excerpt.length, lineStart: 1, lineEnd: excerpt.split("\n").length };
    return {
      v: 1,
      editorKind: "code",
      targetId: input.cwd,
      source: "local",
      title: `终端 · ${basename(input.cwd)}`,
      baseVersionId: null,
      anchor,
      excerpt,
      label: "终端输出",
    };
  }
  const r = resolveRange(input.text, input.from, input.to, input.source === "symbol");
  if (input.source === "code_doc") {
    const anchor = { kind: "text" as const, from: r.from, to: r.to, lineStart: r.lineStart, lineEnd: r.lineEnd };
    return {
      v: 1,
      editorKind: "code",
      targetId: input.docId,
      source: "doc",
      title: input.title,
      baseVersionId: input.baseVersionId,
      anchor,
      excerpt: cap(r.excerpt),
      label: deriveSelectionLabel(anchor) ?? "",
    };
  }
  const anchor = { kind: "file" as const, relativePath: input.relativePath, lineStart: r.lineStart, lineEnd: r.lineEnd };
  const lines = deriveSelectionLabel(anchor) ?? "";
  return {
    v: 1,
    editorKind: "code",
    targetId: input.absolutePath,
    source: "local",
    title: input.title,
    baseVersionId: null,
    anchor,
    excerpt: cap(r.excerpt),
    label: input.source === "symbol" ? `${input.symbol} · ${lines}` : lines,
  };
}

/** Prompt body sent alongside the legacy capsule: instruction + target + fenced excerpt. */
export function capsulePrompt(capsule: EditorSelectionCapsule, instruction: string, fence: string): string {
  const target = capsule.anchor.kind === "file" ? capsule.anchor.relativePath : capsule.title;
  const label = capsule.label || deriveSelectionLabel(capsule.anchor) || "";
  // Vault docs: the version the selection was taken from, so a write-back can be checked against the head.
  const base = capsule.source === "doc" && capsule.baseVersionId ? `\n基线版本：\`${capsule.baseVersionId}\`` : "";
  const head = `${instruction.trim()}\n\n目标：\`${target}\`${label ? ` (${label})` : ""}${base}`;
  return capsule.excerpt ? `${head}\n\`\`\`${fence}\n${capsule.excerpt}\n\`\`\`` : head;
}
