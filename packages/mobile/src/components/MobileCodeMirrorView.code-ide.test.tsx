// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EditorView } from "@codemirror/view";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileCodeMirrorView } from "./MobileCodeMirrorView.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function view(): EditorView {
  const view = EditorView.findFromDOM(host.querySelector(".cm-editor") as HTMLElement);
  if (!view) throw new Error("no CodeMirror view");
  return view;
}

describe("code-ide MobileCodeMirrorView", () => {
  it("is read-only by default with soft wrapping", () => {
    act(() => root.render(<MobileCodeMirrorView value={"const a = 1;"} language="ts" />));
    expect(host.querySelector(".cm-content")?.getAttribute("contenteditable")).toBe("false");
    expect(host.querySelector(".cm-lineWrapping")).toBeTruthy();
  });

  it("「轻改」 toggle enables editing and reports changes; save fires onSave", () => {
    const onChange = vi.fn();
    const onSave = vi.fn();
    act(() => root.render(<MobileCodeMirrorView value={"x"} language="py" onChange={onChange} onSave={onSave} />));
    const toggle = host.querySelector<HTMLButtonElement>('[data-testid="mobile-code-edit-toggle"]')!;
    expect(toggle.getBoundingClientRect).toBeTruthy();
    act(() => toggle.click());
    expect(host.querySelector(".cm-content")?.getAttribute("contenteditable")).toBe("true");
    act(() => view().dispatch({ changes: { from: 1, insert: "y" }, userEvent: "input.type" }));
    expect(onChange).toHaveBeenLastCalledWith("xy");
    const save = host.querySelector<HTMLButtonElement>('[data-testid="mobile-code-save"]')!;
    act(() => save.click());
    expect(onSave).toHaveBeenCalledWith("xy");
  });

  it("hides the edit toggle when the caller forces readOnly", () => {
    act(() => root.render(<MobileCodeMirrorView value="x" language="md" readOnly onChange={() => {}} />));
    expect(host.querySelector('[data-testid="mobile-code-edit-toggle"]')).toBeNull();
  });

  it("uses only design tokens (no color literals)", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = fs.readFileSync(path.join(here, "MobileCodeMirrorView.tsx"), "utf8");
    expect(src).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});
