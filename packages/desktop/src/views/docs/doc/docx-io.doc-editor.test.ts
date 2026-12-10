// @vitest-environment happy-dom
import { getSchema } from "@tiptap/core";
import { Document, ExternalHyperlink, HeadingLevel, ImageRun, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from "docx";
import { describe, expect, it, vi } from "vitest";
import { createDocExtensions } from "@3pace/ui/doc";
import { DOCX_IMPORT_MAX_BYTES, exportDocx, importDocx } from "./docxIO";
import { parseMarkdown } from "@3pace/ui/doc";

/** Track 1 · .docx import (mammoth) / export (docx): structure survives, active content never does. */
const schema = getSchema(createDocExtensions());
// 1×1 transparent PNG
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

async function sampleDocx(): Promise<ArrayBuffer> {
  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("季度报告")] }),
          new Paragraph({ children: [new TextRun("普通 "), new TextRun({ text: "粗体", bold: true }), new TextRun({ text: " 斜体", italics: true })] }),
          new Paragraph({ bullet: { level: 0 }, children: [new TextRun("项目一")] }),
          new Paragraph({ bullet: { level: 0 }, children: [new TextRun("项目二")] }),
          new Paragraph({
            children: [
              new ExternalHyperlink({ link: "javascript:alert(1)", children: [new TextRun("恶意链接")] }),
              new TextRun(" 与 "),
              new ExternalHyperlink({ link: "https://example.com", children: [new TextRun("正常链接")] }),
            ],
          }),
          new Paragraph({ children: [new TextRun("<script>alert(1)</script>")] }),
          new Paragraph({ children: [new ImageRun({ type: "png", data: PNG, transformation: { width: 10, height: 10 } })] }),
          new Table({
            rows: [
              new TableRow({ children: [new TableCell({ children: [new Paragraph("a")] }), new TableCell({ children: [new Paragraph("b")] })] }),
              new TableRow({ children: [new TableCell({ children: [new Paragraph("1")] }), new TableCell({ children: [new Paragraph("2")] })] }),
            ],
          }),
        ],
      },
    ],
  });
  const buf = await Packer.toBuffer(doc);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

describe(".docx import", () => {
  it("keeps headings, emphasis, lists, tables and safe links as markdown", async () => {
    const upload = vi.fn(async () => "/api/attachments/att_1/image.png");
    const res = await importDocx(await sampleDocx(), schema, upload);
    expect(res.markdown).toContain("# 季度报告");
    expect(res.markdown).toContain("**粗体**");
    expect(res.markdown).toMatch(/\*斜体\*|\* 斜体\*|\*\s?斜体\*/);
    expect(res.markdown).toMatch(/- 项目一\n- 项目二/);
    expect(res.markdown).toContain("| a | b |");
    expect(res.markdown).toContain("[正常链接](https://example.com)");
    expect(upload).toHaveBeenCalledWith(expect.objectContaining({ contentType: "image/png" }));
    expect(res.markdown).toContain("](/api/attachments/att_1/image.png)");
  });

  it("drops javascript: links and never turns text into elements", async () => {
    const res = await importDocx(await sampleDocx(), schema, async () => null);
    expect(res.markdown).not.toContain("javascript:");
    expect(res.markdown).toContain("恶意链接");
    let scripts = 0;
    res.doc.descendants((n) => {
      if (n.type.name === "rawMarkdown") scripts += 1;
      return true;
    });
    expect(scripts).toBe(0);
    // the literal text survives as text, not markup
    expect(res.doc.textContent).toContain("<script>alert(1)</script>");
    // failed image upload: skipped with a warning, no data URL inlined
    expect(res.markdown).not.toContain("data:image");
    expect(res.warnings.join(" ")).toContain("图片");
  });

  it("refuses oversized files", async () => {
    await expect(importDocx(new ArrayBuffer(DOCX_IMPORT_MAX_BYTES + 1), schema)).rejects.toThrow(/上限/);
  });
});

describe(".docx export", () => {
  it("produces a valid docx that re-imports with the same structure", async () => {
    const md = "# 标题\n\n正文 **加粗** 与 [链接](https://example.com)\n\n- 一\n- 二\n\n1. 甲\n2. 乙\n\n| h1 | h2 |\n| --- | --- |\n| c1 | c2 |\n\n```ts\nconst x = 1;\n```\n\n$$\nx^2\n$$";
    const blob = await exportDocx(parseMarkdown(schema, md).doc, "测试");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(String.fromCharCode(bytes[0]!, bytes[1]!)).toBe("PK");
    const back = await importDocx(bytes.buffer as ArrayBuffer, schema);
    expect(back.markdown).toContain("# 标题");
    expect(back.markdown).toContain("**加粗**");
    expect(back.markdown).toContain("[链接](https://example.com)");
    expect(back.markdown).toContain("| h1 | h2 |");
    expect(back.markdown).toContain("const x = 1;");
    expect(back.markdown).toContain("x^2");
    expect(back.markdown).toMatch(/一[\s\S]*二[\s\S]*甲[\s\S]*乙/);
  });
});
