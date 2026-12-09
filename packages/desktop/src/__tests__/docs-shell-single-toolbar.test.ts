import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * DESIGN.md §4 single-row 44px editor shell: every editor hosted by DocsWorkspaceView routes its
 * editor-specific tools through <EditorShellToolbar> (portaled into the shell bar) and renders no own
 * Undo/Redo buttons (the shell owns them via useEditorShellHistory).
 */
const docsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../views/docs");

/** editor file → file that renders its tools */
const EDITORS: Record<string, string> = {
  "DocEditor.tsx": "DocEditor.tsx",
  "SheetEditor.tsx": "SheetToolbar.tsx",
  "BoardEditor.tsx": "BoardEditor.tsx",
  "BoardAndSlideEditors.tsx": "BoardAndSlideEditors.tsx",
  "UiDesignCanvas.tsx": "UiDesignCanvas.tsx",
  "CodeInteractiveEditor.tsx": "CodeInteractiveEditor.tsx",
  "MediaDirectorStudio.tsx": "MediaDirectorStudio.tsx",
  "PdfTemplateEditor.tsx": "PdfTemplateEditor.tsx",
};

const read = (f: string) => fs.readFileSync(path.join(docsDir, f), "utf8");

describe("editors use the single shell toolbar", () => {
  for (const [editor, toolsFile] of Object.entries(EDITORS)) {
    it(`${editor} portals its tools into the shell bar`, () => {
      const src = read(toolsFile);
      expect(src).toMatch(/<EditorShellToolbar\b/);
      // No legacy standalone top bar left behind.
      expect(src).not.toMatch(/\{\/\* Top (?:Toolbar|Studio Bar|Director Studio Bar)[^*]*\*\/\}\s*\n\s*<div/);
      expect(src).not.toMatch(/Unified Frameless Swiss Toolbar \*\/\}\s*\n\s*<div/);
    });

    it(`${editor} renders no own undo / redo buttons`, () => {
      const src = read(editor);
      expect(src).not.toMatch(/<(?:button|IconButton)[^>]*(?:title|label|aria-label)="撤销/);
      expect(src).not.toMatch(/<(?:button|IconButton)[^>]*(?:title|label|aria-label)="重做/);
    });

    it(`${editor} tool popovers render outside the scrolling shell slot`, () => {
      const src = read(toolsFile);
      const start = src.indexOf("<EditorShellToolbar");
      const end = src.indexOf("</EditorShellToolbar>", start);
      const tools = src.slice(start, end);
      // An absolutely positioned dropdown inside the horizontally scrolling slot would be clipped:
      // tool dropdowns must use <EditorShellPopover> (portaled into the shell popover layer).
      expect(tools).not.toMatch(/className="[^"]*\babsolute\b[^"]*\btop-full\b/);
    });
  }
});
