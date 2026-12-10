/**
 * The single markdown-it configuration for the doc editor (desktop editor, desktop/mobile renderer, block
 * splitter). `html:true` only makes the *parser* recognise HTML blocks so they become verbatim `rawMarkdown`
 * atoms / literal text: no renderer here ever turns tokens into HTML strings. markdown-it's `validateLink` drops
 * `javascript:`, `vbscript:`, `file:` and non-image `data:` URLs.
 *
 * The block rule `math_block` is mirrored byte-for-byte in packages/server/src/tool-doc-ops.ts (block ids must
 * agree between server and client — see blocks-contract.doc-editor.test.ts).
 */
import MarkdownItCtor, { type MarkdownIt, type StateBlock, type StateCore, type StateInline, type Token } from "markdown-it";

/** `$$ … $$` display math (may contain blank lines). Unclosed `$$` is left to the paragraph rule. */
export function mathBlockRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  const start = state.bMarks[startLine]! + state.tShift[startLine]!;
  const max = state.eMarks[startLine]!;
  if (state.sCount[startLine]! - state.blkIndent >= 4) return false;
  if (state.src.slice(start, start + 2) !== "$$") return false;
  const firstRest = state.src.slice(start + 2, max);
  let content: string;
  let next = startLine;
  if (firstRest.trim().endsWith("$$") && firstRest.trim().length >= 2) {
    content = firstRest.trim().slice(0, -2);
  } else {
    const lines: string[] = [firstRest];
    let closed = false;
    for (next = startLine + 1; next < endLine; next++) {
      const ls = state.bMarks[next]! + state.tShift[next]!;
      const le = state.eMarks[next]!;
      const line = state.src.slice(ls, le);
      if (state.sCount[next]! < state.blkIndent && line.trim() !== "") break;
      if (line.trimEnd().endsWith("$$")) {
        lines.push(line.trimEnd().slice(0, -2));
        closed = true;
        break;
      }
      lines.push(state.src.slice(state.bMarks[next]!, le));
    }
    if (!closed) return false;
    content = lines.join("\n").replace(/^\n/, "").replace(/\n$/, "");
  }
  if (silent) return true;
  const token = state.push("math_block", "math", 0);
  token.block = true;
  token.content = content.trim() === "" ? "" : content;
  token.markup = "$$";
  token.map = [startLine, next + 1];
  state.line = next + 1;
  return true;
}

/** `$x$` inline math; `$5 and $6` stays text (opening not followed / closing not preceded by space, no digit after). */
function mathInlineRule(state: StateInline, silent: boolean): boolean {
  const src = state.src;
  const start = state.pos;
  if (src.charCodeAt(start) !== 0x24 /* $ */) return false;
  if (src.charCodeAt(start + 1) === 0x24) return false;
  const first = src[start + 1];
  if (!first || /\s/.test(first)) return false;
  let end = start + 1;
  for (;;) {
    end = src.indexOf("$", end);
    if (end === -1) return false;
    if (src[end - 1] === "\\") {
      end += 1;
      continue;
    }
    break;
  }
  if (end === start + 1) return false;
  if (/\s/.test(src[end - 1]!)) return false;
  if (/\d/.test(src[end + 1] ?? "")) return false;
  if (!silent) {
    const token = state.push("math_inline", "math", 0);
    token.markup = "$";
    token.content = src.slice(start + 1, end);
  }
  state.pos = end + 1;
  return true;
}

const TASK_RE = /^\[([ xX])\][ \t]/;

/** Bullet lists whose every item starts with `[ ] ` / `[x] ` become task lists. Mixed lists stay plain. */
function taskListRule(state: StateCore): void {
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    const open = tokens[i]!;
    if (open.type !== "bullet_list_open") continue;
    const level = open.level;
    let close = i + 1;
    const items: Array<{ open: number; close: number; inline: Token | null }> = [];
    for (; close < tokens.length; close++) {
      const t = tokens[close]!;
      if (t.type === "bullet_list_close" && t.level === level) break;
      if (t.type === "list_item_open" && t.level === level + 1) {
        const para = tokens[close + 1];
        const inline = para?.type === "paragraph_open" ? tokens[close + 2]! : null;
        items.push({ open: close, close: -1, inline });
      }
      if (t.type === "list_item_close" && t.level === level + 1) items[items.length - 1]!.close = close;
    }
    if (items.length === 0 || !items.every((it) => it.inline && TASK_RE.test(it.inline.content))) continue;
    open.type = "task_list_open";
    tokens[close]!.type = "task_list_close";
    for (const it of items) {
      const inline = it.inline!;
      const checked = inline.content[1]!.toLowerCase() === "x";
      tokens[it.open]!.type = "task_item_open";
      tokens[it.open]!.attrSet("checked", checked ? "true" : "false");
      if (it.close >= 0) tokens[it.close]!.type = "task_item_close";
      const prefix = inline.content.match(TASK_RE)![0];
      inline.content = inline.content.slice(prefix.length);
      const firstText = inline.children?.[0];
      if (firstText && firstText.type === "text" && firstText.content.startsWith(prefix)) {
        firstText.content = firstText.content.slice(prefix.length);
      }
    }
  }
}

export function createDocMarkdownIt(): MarkdownIt {
  const md = new MarkdownItCtor("default", { html: true, linkify: false, typographer: false, breaks: false });
  md.block.ruler.before("fence", "math_block", mathBlockRule, { alt: ["paragraph", "reference", "blockquote", "list"] });
  md.inline.ruler.after("escape", "math_inline", mathInlineRule);
  md.core.ruler.after("inline", "task_lists", taskListRule);
  return md;
}

let shared: MarkdownIt | null = null;
export function docMarkdownIt(): MarkdownIt {
  shared ??= createDocMarkdownIt();
  return shared;
}

export type { Token };
