// @vitest-environment happy-dom
import { Editor } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { createDocExtensions } from "./extensions";
import { parseMarkdown, serializeMarkdown } from "./markdown/markdownIO";

describe("editor image src resolution never leaks into stored markdown", () => {
  const resolve = (src: string) => (src.startsWith("/api/attachments/") ? `http://h${src}?token=SECRET` : src);

  it("renders the resolved URL but stores the original; pasted editor HTML keeps the original too", () => {
    const el = document.createElement("div");
    const editor = new Editor({ element: el, extensions: createDocExtensions({ resolveImageSrc: resolve }) });
    const parsed = parseMarkdown(editor.schema, "![a](/api/attachments/att_1/a.png)\n");
    editor.commands.setContent(parsed.doc.toJSON());
    const img = el.querySelector("img[data-tp-src]")!;
    expect(img.getAttribute("src")).toBe("http://h/api/attachments/att_1/a.png?token=SECRET");
    expect(serializeMarkdown(editor.state.doc, parsed)).toContain("(/api/attachments/att_1/a.png)");

    // copy / paste of the rendered node: the data-tp-src original wins over the resolved src
    editor.commands.setContent(`<p>${img.outerHTML}</p>`);
    const out = serializeMarkdown(editor.state.doc, { leading: "", trailing: "\n" });
    expect(out).toContain("/api/attachments/att_1/a.png");
    expect(out).not.toContain("SECRET");
    editor.destroy();
  });

  it("unsafe sources render without src", () => {
    const el = document.createElement("div");
    const editor = new Editor({ element: el, extensions: createDocExtensions({ resolveImageSrc: () => null }) });
    editor.commands.setContent(parseMarkdown(editor.schema, "![a](https://x/a.png)\n").doc.toJSON());
    expect(el.querySelector("img[data-tp-src]")!.hasAttribute("src")).toBe(false);
    editor.destroy();
  });
});
