/**
 * TipTap (MIT) extension set = the doc editor schema. React-free so the markdown round-trip can be unit-tested
 * in node; node views are injected by the editor (`views`).
 */
import { Extension, Node, mergeAttributes, type AnyExtension, type NodeViewRenderer } from "@tiptap/core";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import Image from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import StarterKit from "@tiptap/starter-kit";
import { docLowlight } from "./render/highlight";

/** Top-level block types that may carry the markdown separator attr. */
export const TOP_LEVEL_TYPES = [
  "paragraph",
  "heading",
  "blockquote",
  "bulletList",
  "orderedList",
  "taskList",
  "codeBlock",
  "horizontalRule",
  "table",
  "mathBlock",
  "rawMarkdown",
] as const;

/** `mdSep` = source text between the previous block and this one; `tight` = markdown tight list. */
const MarkdownAttrs = Extension.create({
  name: "tpMarkdownAttrs",
  addGlobalAttributes() {
    return [
      {
        types: [...TOP_LEVEL_TYPES],
        attributes: { mdSep: { default: null, rendered: false, keepOnSplit: false } },
      },
      {
        types: ["bulletList", "orderedList", "taskList"],
        attributes: { tight: { default: true, rendered: false } },
      },
    ];
  },
});

export const MathBlock = Node.create({
  name: "mathBlock",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return { latex: { default: "" } };
  },
  parseHTML() {
    return [{ tag: "div[data-tp-math-block]", getAttrs: (el) => ({ latex: (el as HTMLElement).getAttribute("data-latex") ?? "" }) }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-tp-math-block": "", "data-latex": node.attrs.latex }), node.attrs.latex];
  },
});

export const MathInline = Node.create({
  name: "mathInline",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { latex: { default: "" } };
  },
  parseHTML() {
    return [{ tag: "span[data-tp-math-inline]", getAttrs: (el) => ({ latex: (el as HTMLElement).getAttribute("data-latex") ?? "" }) }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes, { "data-tp-math-inline": "", "data-latex": node.attrs.latex }), node.attrs.latex];
  },
});

/** Markdown the editor does not model (raw HTML, footnotes …) — kept verbatim, shown as monospace source. */
export const RawMarkdown = Node.create({
  name: "rawMarkdown",
  group: "block",
  atom: true,
  selectable: true,
  addAttributes() {
    return { text: { default: "" } };
  },
  parseHTML() {
    return [{ tag: "pre[data-tp-raw-md]", getAttrs: (el) => ({ text: (el as HTMLElement).textContent ?? "" }) }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ["pre", mergeAttributes(HTMLAttributes, { "data-tp-raw-md": "", class: "tp-doc-raw" }), node.attrs.text];
  },
});

/** Only http(s) / mailto / in-page anchors / local attachments are linkable. */
export function isSafeHref(href: string): boolean {
  const h = href.trim();
  if (h.startsWith("#") || h.startsWith("/api/attachments/")) return true;
  return /^(https?:|mailto:)/i.test(h);
}

/** Images: http(s), local attachments, or raster data URLs. */
export function isSafeImageSrc(src: string): boolean {
  const s = src.trim();
  if (s.startsWith("/api/attachments/")) return true;
  if (/^https?:\/\//i.test(s)) return true;
  return /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(s);
}

export interface DocExtensionOptions {
  placeholder?: string;
  /**
   * Maps a stored image src to the URL actually loaded (mobile: paired-origin attachments get the auth token).
   * Only the rendered <img> changes: the node attribute — and therefore the saved markdown — keeps the original
   * src, which is also mirrored in `data-tp-src` so copy / paste inside the editor never persists a resolved URL.
   * Returning null renders no src.
   */
  resolveImageSrc?: (src: string) => string | null;
  views?: Partial<Record<"mathBlock" | "mathInline" | "codeBlock" | "rawMarkdown", NodeViewRenderer>>;
  extra?: AnyExtension[];
}

export function createDocExtensions(opts: DocExtensionOptions = {}): AnyExtension[] {
  const v = opts.views ?? {};
  const withView = <T extends Node>(node: T, view: NodeViewRenderer | undefined): T =>
    (view ? node.extend({ addNodeView: () => view }) : node) as T;
  return [
    StarterKit.configure({
      codeBlock: false,
      underline: false,
      trailingNode: false,
      undoRedo: { depth: 200, newGroupDelay: 500 },
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      link: {
        openOnClick: false,
        autolink: false,
        linkOnPaste: true,
        protocols: [],
        isAllowedUri: (url) => isSafeHref(url),
        HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
      },
    }),
    MarkdownAttrs,
    withView(CodeBlockLowlight.configure({ lowlight: docLowlight, defaultLanguage: null }) as unknown as Node, v.codeBlock),
    Image.configure({ inline: true, allowBase64: true }).extend({
      addAttributes() {
        const parent = this.parent?.() ?? {};
        return {
          ...parent,
          src: {
            default: null,
            // the stored (unresolved) src wins over the rendered one
            parseHTML: (el: HTMLElement) => el.getAttribute("data-tp-src") ?? el.getAttribute("src"),
          },
        };
      },
      parseHTML() {
        return [
          {
            tag: "img[src]",
            getAttrs: (el) => {
              const raw = (el as HTMLElement).getAttribute("data-tp-src") ?? (el as HTMLElement).getAttribute("src") ?? "";
              return isSafeImageSrc(raw) ? null : false;
            },
          },
        ];
      },
      renderHTML({ HTMLAttributes }) {
        const { src: rawSrc, ...rest } = HTMLAttributes as Record<string, unknown>;
        const stored = typeof rawSrc === "string" ? rawSrc : "";
        const shown = stored && isSafeImageSrc(stored) ? (opts.resolveImageSrc ? opts.resolveImageSrc(stored) : stored) : null;
        return [
          "img",
          {
            ...rest,
            ...(shown ? { src: shown } : {}),
            "data-tp-src": stored,
            referrerpolicy: "no-referrer",
          },
        ];
      },
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: false } }),
    withView(MathBlock, v.mathBlock),
    withView(MathInline, v.mathInline),
    withView(RawMarkdown, v.rawMarkdown),
    ...(opts.placeholder !== undefined ? [Placeholder.configure({ placeholder: opts.placeholder })] : []),
    ...(opts.extra ?? []),
  ];
}
