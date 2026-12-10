// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SheetToolbar, type SheetToolbarProps } from "./SheetToolbar.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const here = path.dirname(fileURLToPath(import.meta.url));
const tokensCss = fs.readFileSync(path.resolve(here, "../../../../ui/src/tokens.css"), "utf8");
const toolbarSrc = fs.readFileSync(path.join(here, "SheetToolbar.tsx"), "utf8");

/** Same palette check as scripts/editor-shell-viewport.mjs: anything noticeably blue (incl. rgb(176,198,223)). */
const BLUE = /#1A73E8|#0A84FF|#007AFF|\bblue-\d|ring-blue|outline-blue|rgb\(\s*176\s*,\s*198\s*,\s*223\s*\)/i;

let host: HTMLDivElement;
let root: Root;

function props(): SheetToolbarProps {
  const noop = vi.fn();
  return {
    viewMode: "table",
    onChangeViewMode: noop,
    coordLabel: "A1",
    primaryCell: { value: "" } as never,
    formulaValue: "",
    frozenFirstRow: false,
    canDeleteRow: true,
    canDeleteCol: true,
    onFormulaFocus: noop,
    onFormulaChange: noop,
    onFormulaCommit: noop,
    onFormulaCancel: noop,
    onApplyStyle: noop,
    onToggleFreezeRow: noop,
    onSortCol: noop,
    onInsertRow: noop,
    onInsertCol: noop,
    onDeleteSelectedRows: noop,
    onDeleteSelectedCols: noop,
    onImportFile: noop,
    onExportXlsx: noop,
    onExportCsv: noop,
  };
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("code-ide SheetToolbar · monochrome keyboard focus ring", () => {
  it("every toolbar button (incl. the rightmost 导出 / 更多) carries the shared tp-focus-ring class", () => {
    act(() => root.render(<SheetToolbar {...props()} isDark />));
    const buttons = [...host.querySelectorAll("button")];
    expect(buttons.length).toBeGreaterThan(10);
    const missing = buttons.filter((b) => !b.classList.contains("tp-focus-ring")).map((b) => b.title || b.textContent);
    expect(missing).toEqual([]);
    const rightmost = buttons.find((b) => b.title === "导出、导入与转发")!;
    expect(rightmost.classList.contains("tp-focus-ring")).toBe(true);
    for (const b of buttons) expect(b.className).not.toMatch(BLUE);
  });

  it("tp-focus-ring:focus-visible draws a neutral-token outline (replacing the native ring), never blue", () => {
    const rule = tokensCss.match(/[^}]*\.tp-focus-ring:focus-visible\s*\{([^}]*)\}/);
    expect(rule).toBeTruthy();
    const body = rule![1]!;
    expect(body).toMatch(/outline:\s*[\d.]+px\s+solid\s+var\(--(?:edge-strong|ink-primary)\)/);
    expect(body).toMatch(/outline-offset:/);
    expect(body).not.toMatch(BLUE);
    expect(toolbarSrc).not.toMatch(BLUE);
  });
});
