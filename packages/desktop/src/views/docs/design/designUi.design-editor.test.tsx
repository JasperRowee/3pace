import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { parseScene } from "@3pace/canvas-core";
import { describe, expect, it } from "vitest";
import { LayerTree } from "./LayerTree.tsx";
import { Inspector, INSPECTOR_WIDTH } from "./Inspector.tsx";

const here = path.dirname(fileURLToPath(import.meta.url));
const docsDir = path.resolve(here, "..");
const read = (f: string) => fs.readFileSync(f, "utf8");
const designFiles = () =>
  [path.join(docsDir, "UiDesignCanvas.tsx"), ...fs.readdirSync(here).filter((f) => /\.(tsx?|css)$/.test(f) && !f.includes(".design-editor.test.")).map((f) => path.join(here, f))];

const SCENE = [
  '{"v":1,"kind":"3pace-design","mode":"design","meta":{}}',
  '{"t":"page","id":"pg_1","z":"V","name":"Page 1"}',
  '{"t":"node","id":"nd_frame","type":"frame","parentId":"pg_1","z":"V","name":"Hero","x":0,"y":0,"w":1440,"h":900,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#ffffff","alpha":1}],"clip":true,"radius":[0,0,0,0],"preset":"desktop-1440"}',
  '{"t":"node","id":"nd_card","type":"rect","parentId":"nd_frame","z":"V","name":"Card <b>","x":40,"y":120,"w":300,"h":200,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#f4f4f4","alpha":1}],"radius":[0,8,16,24]}',
  '{"t":"node","id":"nd_text","type":"text","parentId":"nd_frame","z":"k","name":"Title","x":40,"y":40,"w":400,"h":40,"rotation":0,"opacity":1,"visible":false,"locked":true,"fills":[{"type":"solid","color":"#0d0d0d","alpha":1}],"text":"Hello","fontFamily":"Geist","fontSize":32,"fontWeight":600,"italic":false,"lineHeight":1.2,"letterSpacing":0,"align":"left"}',
  '{"t":"end"}',
].join("\n");
const scene = parseScene(SCENE).scene;
const noop = () => {};

describe("design editor static guards", () => {
  it("the old DOMParser → outerHTML rewrite path is gone", () => {
    for (const f of designFiles()) {
      const src = read(f);
      expect(src, f).not.toMatch(/DOMParser|outerHTML|innerHTML\s*=|document\.write|postMessage\([^)]*"\*"\)/);
    }
  });

  it("Swiss monochrome: no #1A73E8 / Apple system blues in the design editor or canvas-core", () => {
    const core = path.resolve(here, "../../../../../canvas-core/src");
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    const files = [...designFiles(), ...walk(core).filter((f) => f.endsWith(".ts") && !f.includes(".design-editor.test."))];
    for (const f of files) expect(read(f), f).not.toMatch(/#(?:1a73e8|007aff|0a84ff|0071e3|0066cc|2997ff)\b/i);
  });

  it("legacy HTML is shown in a script-less sandbox only", () => {
    const src = read(path.join(here, "LegacyHtmlDesignView.tsx"));
    expect(src).toMatch(/sandbox=""/);
    expect(src).not.toMatch(/allow-scripts|allow-same-origin/);
  });

  it("UiDesignCanvas portals tools into the shell and publishes history (no own undo buttons)", () => {
    const src = read(path.join(docsDir, "UiDesignCanvas.tsx"));
    expect(src).toMatch(/<EditorShellToolbar\b/);
    expect(src).toMatch(/useEditorShellHistory\(/);
    expect(src).toMatch(/@3pace\/canvas-core/);
    const img = read(path.join(here, "ImageEditor.tsx"));
    expect(img).toMatch(/<EditorShellToolbar\b/);
    expect(img).toMatch(/useEditorShellHistory\(/);
  });
});

describe("LayerTree (SSR)", () => {
  it("renders the page tree with escaped names, hidden / locked state and an accessible tree role", () => {
    const html = renderToStaticMarkup(
      <LayerTree scene={scene} pageId="pg_1" selection={["nd_card"]} collapsed={new Set()} onSelect={noop} onToggleCollapse={noop} onOps={noop} onPage={noop} readOnly={false} />,
    );
    expect(html).toContain('role="tree"');
    expect(html).toContain("Hero");
    expect(html).toContain("Card &lt;b&gt;");
    expect(html).not.toContain("<b>");
    expect(html).toMatch(/aria-selected="true"[^>]*>[\s\S]*Card/);
    expect(html).toContain('aria-label="显示 Title"');
    expect(html).toContain('aria-label="解锁 Title"');
  });
});

describe("Inspector (SSR, 260px)", () => {
  it("is exactly 260px wide and shows four independent corner radii for a rect", () => {
    expect(INSPECTOR_WIDTH).toBe(260);
    const html = renderToStaticMarkup(<Inspector scene={scene} selection={["nd_card"]} onOps={noop} readOnly={false} fonts={[]} onExport={noop} />);
    expect(html).toContain("width:260px");
    for (const k of ["左上", "右上", "右下", "左下"]) expect(html).toContain(`aria-label="圆角 ${k}"`);
    expect(html).toContain('value="16"');
  });

  it("text selection shows typography with the font picker; nothing selected shows the page hint", () => {
    const html = renderToStaticMarkup(<Inspector scene={scene} selection={["nd_text"]} onOps={noop} readOnly={false} fonts={["Geist", "PingFang SC"]} onExport={noop} />);
    expect(html).toContain("字体");
    expect(html).toContain("Geist");
    expect(html).toContain('aria-label="字号"');
    expect(renderToStaticMarkup(<Inspector scene={scene} selection={[]} onOps={noop} readOnly={false} fonts={[]} onExport={noop} />)).toContain("选择图层");
  });
});
