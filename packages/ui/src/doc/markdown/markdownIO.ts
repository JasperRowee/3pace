/**
 * Markdown ⇄ ProseMirror with block-level byte fidelity.
 *
 * - Parse: markdown-it tokens are grouped per top-level block; each group becomes one PM node whose original
 *   source slice is remembered in a WeakMap keyed by the (immutable) node object.
 * - Serialize: an untouched block is the *same object* after any transaction (PM structural sharing), so it
 *   re-emits its original bytes; only edited / new blocks go through the canonical serializer. The resulting
 *   markdown therefore differs from the stored content only inside blocks the user actually changed, which keeps
 *   vault versions, Track 0 line hunks and review staleness checks meaningful.
 * - Anything the schema cannot represent becomes a `rawMarkdown` atom holding the source verbatim.
 */
import { MarkdownParser, MarkdownSerializer, MarkdownSerializerState, defaultMarkdownSerializer } from "prosemirror-markdown";
import type { Token } from "markdown-it";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { splitMarkdownBlocks } from "./blocks";
import { docMarkdownIt } from "./md";

export interface MdFrame {
  /** text before the first block */
  leading: string;
  /** text after the last block */
  trailing: string;
}

export interface ParsedMarkdown extends MdFrame {
  doc: PMNode;
}

interface CachedSource {
  text: string;
  /** true = original bytes from the parsed document; false = canonical serialization */
  orig: boolean;
}

const SOURCE = new WeakMap<PMNode, CachedSource>();

function listIsTight(tokens: Token[], i: number): boolean {
  while (++i < tokens.length) if (!tokens[i]!.type.endsWith("_item_open")) return tokens[i]!.hidden;
  return false;
}

const parsers = new WeakMap<Schema, { parser: MarkdownParser; feed: { tokens: Token[] } }>();

function parserFor(schema: Schema) {
  const hit = parsers.get(schema);
  if (hit) return hit;
  const feed = { tokens: [] as Token[] };
  const tokenizer = { parse: () => feed.tokens } as unknown as ConstructorParameters<typeof MarkdownParser>[1];
  const parser = new MarkdownParser(schema, tokenizer, {
    blockquote: { block: "blockquote" },
    paragraph: { block: "paragraph" },
    list_item: { block: "listItem" },
    bullet_list: { block: "bulletList", getAttrs: (_t, tokens, i) => ({ tight: listIsTight(tokens as Token[], i) }) },
    ordered_list: {
      block: "orderedList",
      getAttrs: (tok, tokens, i) => ({ start: Number(tok.attrGet("start")) || 1, tight: listIsTight(tokens as Token[], i) }),
    },
    task_list: { block: "taskList", getAttrs: (_t, tokens, i) => ({ tight: listIsTight(tokens as Token[], i) }) },
    task_item: { block: "taskItem", getAttrs: (tok) => ({ checked: tok.attrGet("checked") === "true" }) },
    heading: { block: "heading", getAttrs: (tok) => ({ level: Number(tok.tag.slice(1)) }) },
    code_block: { block: "codeBlock", noCloseToken: true },
    fence: {
      block: "codeBlock",
      getAttrs: (tok) => ({ language: tok.info.trim().split(/\s+/)[0] || null }),
      noCloseToken: true,
    },
    hr: { node: "horizontalRule" },
    image: {
      node: "image",
      getAttrs: (tok) => ({
        src: tok.attrGet("src"),
        title: tok.attrGet("title") || null,
        alt: (tok.children?.[0]?.content ?? tok.content) || null,
      }),
    },
    hardbreak: { node: "hardBreak" },
    math_block: { node: "mathBlock", getAttrs: (tok) => ({ latex: tok.content }) },
    math_inline: { node: "mathInline", getAttrs: (tok) => ({ latex: tok.content }) },
    html_block: { node: "rawMarkdown", getAttrs: (tok) => ({ text: tok.content.replace(/\n+$/, "") }) },
    em: { mark: "italic" },
    strong: { mark: "bold" },
    s: { mark: "strike" },
    link: { mark: "link", getAttrs: (tok) => ({ href: tok.attrGet("href"), title: tok.attrGet("title") || null }) },
    code_inline: { mark: "code", noCloseToken: true },
    table: { block: "table" },
    tr: { block: "tableRow" },
    thead: { ignore: true },
    tbody: { ignore: true },
  });
  type ParseState = { openNode(t: unknown, a: unknown): void; closeNode(): unknown; addText(t: string): void };
  const handlers = (parser as unknown as { tokenHandlers: Record<string, (s: ParseState, tok: Token) => void> }).tokenHandlers;
  const cell = (typeName: "tableHeader" | "tableCell") => ({
    open: (s: ParseState) => {
      s.openNode(schema.nodes[typeName], {});
      s.openNode(schema.nodes.paragraph, {});
    },
    close: (s: ParseState) => {
      s.closeNode();
      s.closeNode();
    },
  });
  handlers.th_open = cell("tableHeader").open;
  handlers.th_close = cell("tableHeader").close;
  handlers.td_open = cell("tableCell").open;
  handlers.td_close = cell("tableCell").close;
  // keep soft line breaks as "\n" so canonical re-serialization does not re-flow wrapped paragraphs
  handlers.softbreak = (s) => s.addText("\n");
  // inline HTML is shown as literal text — never interpreted
  handlers.html_inline = (s, tok) => s.addText(tok.content);
  const entry = { parser, feed };
  parsers.set(schema, entry);
  return entry;
}

const hasSepAttr = (node: PMNode) => "mdSep" in (node.type.spec.attrs ?? {});

function rawNode(schema: Schema, src: string, sep: string | null): PMNode {
  return schema.nodes.rawMarkdown!.create({ text: src, mdSep: sep });
}

function withSep(node: PMNode, sep: string | null): PMNode {
  if (!hasSepAttr(node)) return node;
  return node.type.create({ ...node.attrs, mdSep: sep }, node.content, node.marks);
}

export function parseMarkdown(schema: Schema, text: string): ParsedMarkdown {
  const split = splitMarkdownBlocks(text, docMarkdownIt());
  const { parser, feed } = parserFor(schema);
  const nodes: PMNode[] = [];
  split.blocks.forEach((block, i) => {
    const sep = i === 0 ? null : block.sep;
    let node: PMNode | null = null;
    try {
      feed.tokens = split.groups[i]!;
      const doc = parser.parse("");
      if (doc.childCount === 1 && hasSepAttr(doc.firstChild!)) {
        node = withSep(doc.firstChild!, sep);
        node.check();
      }
    } catch {
      node = null;
    }
    node ??= rawNode(schema, block.src, sep);
    SOURCE.set(node, { text: block.src, orig: true });
    nodes.push(node);
  });
  feed.tokens = [];
  if (nodes.length === 0) nodes.push(schema.nodes.paragraph!.create());
  return { doc: schema.nodes.doc!.create(null, nodes), leading: split.leading, trailing: split.trailing };
}

/* ------------------------------------------------------------------ */
/* serializer                                                          */
/* ------------------------------------------------------------------ */

type NodeSer = (state: MarkdownSerializerState, node: PMNode, parent: PMNode, index: number) => void;
const d = defaultMarkdownSerializer.nodes as Record<string, NodeSer>;

function fenceFor(code: string): string {
  const runs = code.match(/`{3,}/g) ?? [];
  const longest = runs.reduce((m, r) => Math.max(m, r.length), 2);
  return "`".repeat(longest + 1);
}

function inlineCellText(serializer: MarkdownSerializer, cell: PMNode, schema: Schema): string {
  const parts: string[] = [];
  cell.forEach((child) => {
    const one = serializer.serialize(schema.nodes.doc!.create(null, [schema.nodes.paragraph!.create(null, child.content)]));
    parts.push(one.replace(/\n+/g, " ").trim());
  });
  const text = parts.join(" ").replace(/\|/g, "\\|");
  return text === "" ? " " : text;
}

const serializers = new WeakMap<Schema, MarkdownSerializer>();

function serializerFor(schema: Schema): MarkdownSerializer {
  const hit = serializers.get(schema);
  if (hit) return hit;
  // eslint-disable-next-line prefer-const
  let serializer: MarkdownSerializer;
  const nodes: Record<string, NodeSer> = {
    doc: (state, node) => state.renderContent(node),
    paragraph: d.paragraph!,
    heading: d.heading!,
    blockquote: d.blockquote!,
    horizontalRule: (state, node) => {
      state.write("---");
      state.closeBlock(node);
    },
    hardBreak: d.hard_break!,
    text: d.text!,
    image: d.image!,
    codeBlock: (state, node) => {
      const code = node.textContent;
      const fence = fenceFor(code);
      state.write(`${fence}${node.attrs.language ?? ""}\n`);
      state.text(code, false);
      state.ensureNewLine();
      state.write(fence);
      state.closeBlock(node);
    },
    bulletList: (state, node) => {
      state.renderList(node, "  ", () => "- ");
    },
    orderedList: (state, node) => {
      const start = Number(node.attrs.start) || 1;
      const maxW = String(start + node.childCount - 1).length;
      const space = state.repeat(" ", maxW + 2);
      state.renderList(node, space, (i) => {
        const n = String(start + i);
        return `${state.repeat(" ", maxW - n.length)}${n}. `;
      });
    },
    listItem: d.list_item!,
    taskList: (state, node) => {
      state.renderList(node, "  ", (i) => `- [${node.child(i).attrs.checked ? "x" : " "}] `);
    },
    taskItem: (state, node) => state.renderContent(node),
    table: (state, node) => {
      const rows: string[][] = [];
      node.forEach((row) => {
        const cells: string[] = [];
        row.forEach((cell) => cells.push(inlineCellText(serializer, cell, schema)));
        rows.push(cells);
      });
      const width = Math.max(1, ...rows.map((r) => r.length));
      const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? " ").join(" | ")} |`;
      const out = [line(rows[0] ?? []), `| ${Array.from({ length: width }, () => "---").join(" | ")} |`, ...rows.slice(1).map(line)];
      state.write(out.join("\n"));
      state.closeBlock(node);
    },
    tableRow: () => {},
    tableHeader: () => {},
    tableCell: () => {},
    mathBlock: (state, node) => {
      state.write(`$$\n${node.attrs.latex}\n$$`);
      state.closeBlock(node);
    },
    mathInline: (state, node) => {
      state.write(`$${node.attrs.latex}$`);
    },
    rawMarkdown: (state, node) => {
      state.write(node.attrs.text);
      state.closeBlock(node);
    },
  };
  const m = defaultMarkdownSerializer.marks;
  serializer = new MarkdownSerializer(nodes, {
    italic: m.em!,
    bold: m.strong!,
    code: m.code!,
    link: m.link!,
    strike: { open: "~~", close: "~~", mixable: true, expelEnclosingWhitespace: true },
  });
  serializers.set(schema, serializer);
  return serializer;
}

/** Canonical markdown of one top-level node (memoised per node object). */
export function serializeBlock(node: PMNode): string {
  const hit = SOURCE.get(node);
  if (hit) return hit.text;
  const schema = node.type.schema;
  const text = serializerFor(schema).serialize(schema.nodes.doc!.create(null, [node])).replace(/\n+$/, "");
  SOURCE.set(node, { text, orig: false });
  return text;
}

function isOriginal(node: PMNode): boolean {
  return SOURCE.get(node)?.orig === true;
}

/** Separator before a block: original bytes between two untouched blocks, otherwise guaranteed paragraph break. */
function separatorFor(prev: PMNode, node: PMNode): string {
  const sep = typeof node.attrs.mdSep === "string" ? (node.attrs.mdSep as string) : null;
  if (sep !== null && isOriginal(prev) && isOriginal(node)) return sep;
  if (sep === null || sep === "") return "\n\n";
  const s = sep.endsWith("\n") ? sep : `${sep}\n`;
  return /\n[ \t]*\n$/.test(s) ? s : `${s}\n`;
}

function isEmptyPlaceholder(doc: PMNode): boolean {
  return doc.childCount === 1 && doc.firstChild!.type.name === "paragraph" && doc.firstChild!.content.size === 0;
}

export interface BlockSpan {
  /** index of the top-level node */
  index: number;
  /** ProseMirror position before the node */
  pos: number;
  node: PMNode;
  /** UTF-16 offsets of the block's markdown in the serialized text */
  from: number;
  to: number;
  /** 1-based inclusive line range of the block's markdown */
  startLine: number;
  endLine: number;
}

const countNewlines = (s: string) => {
  let n = 0;
  for (let i = s.indexOf("\n"); i !== -1; i = s.indexOf("\n", i + 1)) n += 1;
  return n;
};

/** Serialized markdown plus, for every top-level node, where its markdown lives (offsets + lines). */
export function serializeWithSpans(doc: PMNode, frame: MdFrame): { text: string; spans: BlockSpan[] } {
  if (isEmptyPlaceholder(doc)) return { text: frame.leading + frame.trailing, spans: [] };
  let out = frame.leading;
  let line = 1 + countNewlines(frame.leading);
  let prev: PMNode | null = null;
  let pos = 0;
  const spans: BlockSpan[] = [];
  doc.forEach((node, _offset, index) => {
    if (prev) {
      const sep = separatorFor(prev, node);
      out += sep;
      line += countNewlines(sep);
    }
    const text = serializeBlock(node);
    const from = out.length;
    out += text;
    const lines = countNewlines(text);
    spans.push({ index, pos, node, from, to: out.length, startLine: line, endLine: line + lines });
    line += lines;
    pos += node.nodeSize;
    prev = node;
  });
  return { text: out + frame.trailing, spans };
}

export function serializeMarkdown(doc: PMNode, frame: MdFrame, opts: { canonical?: boolean } = {}): string {
  if (!opts.canonical) return serializeWithSpans(doc, frame).text;
  if (isEmptyPlaceholder(doc)) return frame.leading + frame.trailing;
  const parts: string[] = [];
  doc.forEach((node) => parts.push(canonicalBlock(node)));
  return frame.leading + parts.join("\n\n") + frame.trailing;
}

/**
 * The editor builds its own node objects from the initial JSON; adopt the parsed sources for every node that is
 * structurally equal to its parsed counterpart so untouched blocks keep their exact bytes.
 */
export function adoptSources(editorDoc: PMNode, parsed: PMNode): void {
  const n = Math.min(editorDoc.childCount, parsed.childCount);
  let head = 0;
  for (; head < n; head++) {
    const a = editorDoc.child(head);
    const b = parsed.child(head);
    if (!a.eq(b)) break;
    const src = SOURCE.get(b);
    if (src && SOURCE.get(a)?.orig !== true) SOURCE.set(a, src);
  }
  for (let tail = 1; tail <= n - head; tail++) {
    const a = editorDoc.child(editorDoc.childCount - tail);
    const b = parsed.child(parsed.childCount - tail);
    if (!a.eq(b)) break;
    const src = SOURCE.get(b);
    if (src && SOURCE.get(a)?.orig !== true) SOURCE.set(a, src);
  }
}

/**
 * Minimal top-level replacement turning `current` into `next` (external / bot / remote update): the common
 * prefix and suffix keep their node objects (no DOM re-render, no reflow, sources stay cached).
 */
export function diffTopLevel(current: PMNode, next: PMNode): { from: number; to: number; nodes: PMNode[] } | null {
  const a = current.childCount;
  const b = next.childCount;
  let head = 0;
  while (head < a && head < b && current.child(head).eq(next.child(head)) && SOURCE.get(current.child(head))?.text === SOURCE.get(next.child(head))?.text) head += 1;
  let tail = 0;
  while (
    tail < a - head &&
    tail < b - head &&
    current.child(a - 1 - tail).eq(next.child(b - 1 - tail)) &&
    SOURCE.get(current.child(a - 1 - tail))?.text === SOURCE.get(next.child(b - 1 - tail))?.text
  )
    tail += 1;
  if (head === a && head === b) return null;
  let from = 0;
  for (let i = 0; i < head; i++) from += current.child(i).nodeSize;
  let to = from;
  for (let i = head; i < a - tail; i++) to += current.child(i).nodeSize;
  const nodes: PMNode[] = [];
  for (let i = head; i < b - tail; i++) nodes.push(next.child(i));
  return { from, to, nodes };
}

function canonicalBlock(node: PMNode): string {
  const schema = node.type.schema;
  return serializerFor(schema).serialize(schema.nodes.doc!.create(null, [node])).replace(/\n+$/, "");
}

/** Markdown for an arbitrary slice of blocks (used for copy / capsule excerpts / docx export fallbacks). */
export function serializeNodes(nodes: PMNode[]): string {
  return nodes.map((n) => serializeBlock(n)).join("\n\n");
}
