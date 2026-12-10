import { diffLines } from "@3pace/shared";
import { getSchema } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { blockIdsForMarkdown, splitMarkdownBlocks } from "./markdown/blocks";
import { createDocExtensions } from "./extensions";
import { parseMarkdown, serializeMarkdown } from "./markdown/markdownIO";

const schema = getSchema(createDocExtensions());

export const FIXTURES: Record<string, string> = {
  empty: "",
  plain: "hello",
  trailingNewline: "# 标题\n\n正文\n",
  crlf: "# A\r\n\r\nline one\r\nline two\r\n",
  headingThenPara: "# H\ntext right after",
  nestedLists: "- a\n  - b\n    - c\n- d\n\n1. one\n2. two\n   - nested\n",
  looseList: "- a\n\n- b\n\n\n- c",
  gfmTable: "| a | b |\n|:--|--:|\n| 1 | 2 |\n| x \\| y | `z` |\n",
  tasks: "- [ ] todo\n- [x] done\n",
  mathBlock: "intro\n\n$$\n\\int_0^1 x\\,dx\n\n= 1/2\n$$\n\nafter $a^2$ inline",
  mermaid: "```mermaid\ngraph TD\n  A-->B\n```\n",
  code: "```ts\nconst a = `x`;\n```\n\n    indented code\n",
  rawHtml: "<div align=\"center\">\n  <b>hi</b>\n</div>\n\nok",
  frontMatter: "---\ntitle: x\n---\n\n# Doc",
  referenceLinks: "see [x][1]\n\n[1]: https://example.com \"t\"\n\nend",
  extraBlankLines: "a\n\n\n\nb\n\n\n",
  emphasis: "**bold** *it* ~~del~~ `code` [link](https://a.b) ![img](/api/attachments/x.png)\\\nhard",
  blockquote: "> quote\n> more\n>\n> - list in quote",
  footnoteLike: "text[^1]\n\n[^1]: note",
  hr: "a\n\n---\n\n***\n\nb",
};

describe("markdown ⇄ ProseMirror round-trip", () => {
  for (const [name, src] of Object.entries(FIXTURES)) {
    it(`${name}: parse → serialize is byte-identical`, () => {
      const parsed = parseMarkdown(schema, src);
      expect(serializeMarkdown(parsed.doc, parsed)).toBe(src);
    });
  }

  it("maps markdown structures to real nodes (not raw text)", () => {
    const types = (md: string) => {
      const out: string[] = [];
      parseMarkdown(schema, md).doc.descendants((n) => {
        out.push(n.type.name);
        return true;
      });
      return out;
    };
    expect(types(FIXTURES.gfmTable!)).toEqual(expect.arrayContaining(["table", "tableRow", "tableHeader", "tableCell"]));
    expect(types(FIXTURES.tasks!)).toEqual(expect.arrayContaining(["taskList", "taskItem"]));
    expect(types(FIXTURES.mathBlock!)).toEqual(expect.arrayContaining(["mathBlock", "mathInline"]));
    expect(types(FIXTURES.nestedLists!)).toEqual(expect.arrayContaining(["bulletList", "orderedList", "listItem"]));
    expect(types(FIXTURES.rawHtml!)).toContain("rawMarkdown");
    const mermaid = parseMarkdown(schema, FIXTURES.mermaid!).doc.firstChild!;
    expect(mermaid.type.name).toBe("codeBlock");
    expect(mermaid.attrs.language).toBe("mermaid");
    const marks = new Set<string>();
    parseMarkdown(schema, FIXTURES.emphasis!).doc.descendants((n) => {
      n.marks.forEach((m) => marks.add(m.type.name));
      return true;
    });
    expect([...marks].sort()).toEqual(["bold", "code", "italic", "link", "strike"]);
  });

  it("editing one block re-serializes only that block: diffLines yields exactly one hunk", () => {
    const src = "# Title\n\nfirst  paragraph with  odd   spacing\n\n* star bullet\n* second\n\nlast para\n";
    const parsed = parseMarkdown(schema, src);
    const kids: import("@tiptap/pm/model").Node[] = [];
    parsed.doc.forEach((n) => kids.push(n));
    kids[kids.length - 1] = schema.nodes.paragraph!.create(kids[kids.length - 1]!.attrs, schema.text("last para edited"));
    const edited = schema.nodes.doc!.create(null, kids);
    const out = serializeMarkdown(edited, parsed);
    expect(out).toBe("# Title\n\nfirst  paragraph with  odd   spacing\n\n* star bullet\n* second\n\nlast para edited\n");
    expect(diffLines(src, out, "r1")).toHaveLength(1);
  });

  it("canonical serialization is idempotent", () => {
    for (const src of Object.values(FIXTURES)) {
      const once = serializeMarkdown(parseMarkdown(schema, src).doc, { leading: "", trailing: "" }, { canonical: true });
      const twice = serializeMarkdown(parseMarkdown(schema, once).doc, { leading: "", trailing: "" }, { canonical: true });
      expect(twice).toBe(once);
    }
  });

  it("canonical serialization keeps structure (tables, tasks, math, mermaid)", () => {
    const md = (s: string) => serializeMarkdown(parseMarkdown(schema, s).doc, { leading: "", trailing: "" }, { canonical: true });
    expect(md("| a | b |\n|---|---|\n| 1 | 2 |")).toBe("| a | b |\n| --- | --- |\n| 1 | 2 |");
    expect(md("- [ ] todo\n- [x] done")).toBe("- [ ] todo\n- [x] done");
    expect(md("$$\nx^2\n$$")).toBe("$$\nx^2\n$$");
    expect(md("a $x$ b")).toBe("a $x$ b");
    expect(md("```mermaid\ngraph TD\n```")).toBe("```mermaid\ngraph TD\n```");
  });

  it("a split paragraph never fuses with its neighbour (separator normalisation)", () => {
    const src = "# H\ntext";
    const parsed = parseMarkdown(schema, src);
    // replace the paragraph (2nd block) with two paragraphs, both carrying the original "\n" separator attr
    const para = parsed.doc.child(1);
    const two = [
      schema.nodes.paragraph!.create(para.attrs, schema.text("one")),
      schema.nodes.paragraph!.create(para.attrs, schema.text("two")),
    ];
    const doc = schema.nodes.doc!.create(null, [parsed.doc.child(0), ...two]);
    const out = serializeMarkdown(doc, parsed);
    expect(out).toBe("# H\n\none\n\ntwo");
    expect(parseMarkdown(schema, out).doc.childCount).toBe(3);
  });
});

describe("top-level blocks and deterministic block ids", () => {
  it("splits into blocks whose pieces reassemble the source exactly", () => {
    for (const src of Object.values(FIXTURES)) {
      const s = splitMarkdownBlocks(src);
      const rebuilt = s.leading + s.blocks.map((b, i) => (i === 0 ? "" : b.sep) + b.src).join("") + s.trailing;
      expect(rebuilt).toBe(src);
      for (const b of s.blocks) expect(src.slice(b.from, b.to)).toBe(b.src);
    }
  });

  it("math block with a blank line inside is one block", () => {
    const s = splitMarkdownBlocks(FIXTURES.mathBlock!);
    expect(s.blocks.map((b) => b.type)).toEqual(["paragraph", "math_block", "paragraph"]);
  });

  it("ids are stable when other blocks change and disambiguate duplicates", () => {
    const a = blockIdsForMarkdown("# T\n\nsame\n\nmiddle\n\nsame");
    expect(a[1]).toMatch(/^blk_[0-9a-z]+$/);
    expect(a[3]).toBe(`${a[1]}_2`);
    const b = blockIdsForMarkdown("# T changed\n\nsame\n\nmiddle edited\n\nsame");
    expect(b[1]).toBe(a[1]);
    expect(b[3]).toBe(a[3]);
    expect(b[0]).not.toBe(a[0]);
    // whitespace-only / CRLF differences do not change ids
    expect(blockIdsForMarkdown("# T\r\n\r\nsame  ")[1]).toBe(a[1]);
  });
});
