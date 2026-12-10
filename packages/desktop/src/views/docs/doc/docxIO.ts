/**
 * .docx import (mammoth, BSD-2-Clause) and export (docx, MIT). Both libraries are loaded on demand.
 *
 * Import safety: mammoth's HTML is parsed into an *inert* document (DOMParser — scripts never run) and then
 * through the editor schema's ProseMirror DOMParser, which keeps only nodes / marks / attributes the schema
 * defines; links and images are additionally filtered by isSafeHref / isSafeImageSrc. Embedded images are uploaded
 * as attachments instead of being inlined.
 */
import type { Mark, Node as PMNode, Schema } from "@tiptap/pm/model";
import { DOMParser as PMDOMParser } from "@tiptap/pm/model";
import { isSafeHref, isSafeImageSrc } from "@3pace/ui/doc";
import { serializeMarkdown } from "@3pace/ui/doc";

export const DOCX_IMPORT_MAX_BYTES = 20 * 1024 * 1024;

export type UploadImage = (img: { contentType: string; base64: string }) => Promise<string | null>;

export interface DocxImportResult {
  doc: PMNode;
  markdown: string;
  warnings: string[];
}

export async function importDocx(data: ArrayBuffer, schema: Schema, uploadImage?: UploadImage): Promise<DocxImportResult> {
  if (data.byteLength > DOCX_IMPORT_MAX_BYTES) throw new Error(`文件超过 ${DOCX_IMPORT_MAX_BYTES / 1024 / 1024}MB 上限`);
  const mammoth = (await import("mammoth")).default as typeof import("mammoth");
  const warnings: string[] = [];
  // browser build of mammoth reads `arrayBuffer`, the node build (tests) reads `buffer`
  const NodeBuffer = (globalThis as { Buffer?: { from(b: ArrayBuffer): unknown } }).Buffer;
  const input = NodeBuffer ? { buffer: NodeBuffer.from(data), arrayBuffer: data } : { arrayBuffer: data };
  const result = await mammoth.convertToHtml(
    input as never,
    {
      convertImage: mammoth.images.imgElement(async (image) => {
        if (!uploadImage) return { src: "" };
        try {
          const base64 = await image.read("base64");
          const src = await uploadImage({ contentType: image.contentType, base64 });
          if (!src) warnings.push("有图片上传失败，已跳过");
          return { src: src ?? "" };
        } catch {
          warnings.push("有图片无法读取，已跳过");
          return { src: "" };
        }
      }),
    },
  );
  for (const m of result.messages) if (m.type === "warning") warnings.push(m.message);
  const html = new DOMParser().parseFromString(result.value, "text/html");
  // belt and braces: strip anything active before the schema parser even sees it
  html.querySelectorAll("script,style,iframe,object,embed,link,meta").forEach((el) => el.remove());
  html.querySelectorAll("a[href]").forEach((a) => {
    if (!isSafeHref(a.getAttribute("href") ?? "")) a.removeAttribute("href");
  });
  html.querySelectorAll("img").forEach((img) => {
    if (!isSafeImageSrc(img.getAttribute("src") ?? "")) img.remove();
  });
  const doc = PMDOMParser.fromSchema(schema).parse(html.body);
  const markdown = serializeMarkdown(doc, { leading: "", trailing: "\n" }, { canonical: true });
  return { doc, markdown, warnings };
}

/* ------------------------------------------------------------------ */
/* export                                                              */
/* ------------------------------------------------------------------ */

type Docx = typeof import("docx");

const MONO = "Menlo";

function inlineRuns(d: Docx, node: PMNode, extra: { italics?: boolean } = {}): Array<InstanceType<Docx["TextRun"]> | InstanceType<Docx["ExternalHyperlink"]>> {
  const out: Array<InstanceType<Docx["TextRun"]> | InstanceType<Docx["ExternalHyperlink"]>> = [];
  node.forEach((child) => {
    if (child.type.name === "hardBreak") {
      out.push(new d.TextRun({ text: "", break: 1 }));
      return;
    }
    if (child.type.name === "mathInline") {
      out.push(new d.TextRun({ text: `$${child.attrs.latex}$`, font: MONO }));
      return;
    }
    if (child.type.name === "image") {
      out.push(new d.TextRun({ text: `[图片${child.attrs.alt ? `：${child.attrs.alt}` : ""}]`, italics: true }));
      return;
    }
    if (!child.isText) return;
    const has = (name: string) => child.marks.some((m: Mark) => m.type.name === name);
    const parts = (child.text ?? "").split("\n");
    const runs = parts.map(
      (text, i) =>
        new d.TextRun({
          text,
          bold: has("bold"),
          italics: has("italic") || extra.italics,
          strike: has("strike"),
          font: has("code") ? MONO : undefined,
          break: i > 0 ? 1 : undefined,
        }),
    );
    const link = child.marks.find((m: Mark) => m.type.name === "link");
    const href = link ? String(link.attrs.href ?? "") : "";
    if (link && isSafeHref(href) && !href.startsWith("#")) out.push(new d.ExternalHyperlink({ link: href, children: runs }));
    else out.push(...runs);
  });
  return out;
}

type Block = InstanceType<Docx["Paragraph"]> | InstanceType<Docx["Table"]>;

function blocksOf(d: Docx, node: PMNode, ctx: { listLevel: number; quote: boolean }): Block[] {
  const para = (opts: ConstructorParameters<Docx["Paragraph"]>[0] & object) =>
    new d.Paragraph({ ...(ctx.quote ? { indent: { left: 720 } } : {}), ...opts });
  switch (node.type.name) {
    case "paragraph":
      return [para({ children: inlineRuns(d, node, { italics: ctx.quote }) })];
    case "heading": {
      const levels = [d.HeadingLevel.HEADING_1, d.HeadingLevel.HEADING_2, d.HeadingLevel.HEADING_3, d.HeadingLevel.HEADING_4, d.HeadingLevel.HEADING_5, d.HeadingLevel.HEADING_6];
      return [para({ heading: levels[Math.min(5, Math.max(0, Number(node.attrs.level) - 1))], children: inlineRuns(d, node) })];
    }
    case "blockquote": {
      const out: Block[] = [];
      node.forEach((c) => out.push(...blocksOf(d, c, { ...ctx, quote: true })));
      return out;
    }
    case "bulletList":
    case "orderedList":
    case "taskList": {
      const out: Block[] = [];
      node.forEach((item) => {
        let first = true;
        item.forEach((c) => {
          if (c.type.name === "paragraph" && first) {
            first = false;
            const prefix = node.type.name === "taskList" ? (item.attrs.checked ? "☑ " : "☐ ") : "";
            const runs = inlineRuns(d, c);
            if (prefix) runs.unshift(new d.TextRun({ text: prefix }));
            out.push(
              node.type.name === "orderedList"
                ? para({ numbering: { reference: "tp-ordered", level: Math.min(ctx.listLevel, 8) }, children: runs })
                : node.type.name === "bulletList"
                  ? para({ bullet: { level: Math.min(ctx.listLevel, 8) }, children: runs })
                  : para({ indent: { left: 360 * (ctx.listLevel + 1) }, children: runs }),
            );
          } else {
            out.push(...blocksOf(d, c, { ...ctx, listLevel: ctx.listLevel + 1 }));
          }
        });
      });
      return out;
    }
    case "codeBlock":
    case "rawMarkdown": {
      const text = node.type.name === "codeBlock" ? node.textContent : String(node.attrs.text ?? "");
      return text.split("\n").map((line) => para({ children: [new d.TextRun({ text: line, font: MONO, size: 20 })] }));
    }
    case "mathBlock":
      return [para({ alignment: d.AlignmentType.CENTER, children: [new d.TextRun({ text: String(node.attrs.latex ?? ""), font: MONO })] })];
    case "horizontalRule":
      return [para({ thematicBreak: true, children: [] })];
    case "table": {
      const rows: InstanceType<Docx["TableRow"]>[] = [];
      node.forEach((row) => {
        const cells: InstanceType<Docx["TableCell"]>[] = [];
        row.forEach((cell) => {
          const children: InstanceType<Docx["Paragraph"]>[] = [];
          cell.forEach((c) => children.push(new d.Paragraph({ children: inlineRuns(d, c) })));
          cells.push(new d.TableCell({ children: children.length ? children : [new d.Paragraph("")] }));
        });
        rows.push(new d.TableRow({ children: cells, tableHeader: rows.length === 0 }));
      });
      return [new d.Table({ rows, width: { size: 100, type: d.WidthType.PERCENTAGE } })];
    }
    default:
      return node.isTextblock ? [para({ children: inlineRuns(d, node) })] : [];
  }
}

export async function exportDocx(doc: PMNode, title: string): Promise<Blob> {
  const d = (await import("docx")) as Docx;
  const children: Block[] = [];
  doc.forEach((node) => children.push(...blocksOf(d, node, { listLevel: 0, quote: false })));
  const document = new d.Document({
    title,
    creator: "3pace",
    numbering: {
      config: [
        {
          reference: "tp-ordered",
          levels: Array.from({ length: 9 }, (_, level) => ({
            level,
            format: d.LevelFormat.DECIMAL,
            text: `%${level + 1}.`,
            alignment: d.AlignmentType.START,
            style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
          })),
        },
      ],
    },
    sections: [{ children }],
  });
  return d.Packer.toBlob(document);
}
