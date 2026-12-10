// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useEditorShellHistoryHost, type EditorShellHistoryRegistration } from "../../shell/editorShellBridge.tsx";
import { CodeMirrorEditor, type CodeMirrorHandle } from "./CodeMirrorEditor.tsx";
import { TabStateStore } from "./tabStates.ts";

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

let published: EditorShellHistoryRegistration | null = null;
function Harness(props: { tabKey: string; value: string; store: TabStateStore; handle: { current: CodeMirrorHandle | null }; onChange?: (t: string) => void }) {
  const { history, Provider } = useEditorShellHistoryHost();
  published = history;
  return (
    <Provider>
      <CodeMirrorEditor
        ref={(h) => {
          props.handle.current = h;
        }}
        tabKey={props.tabKey}
        value={props.value}
        fileName="a.ts"
        store={props.store}
        publishHistory
        onChange={props.onChange}
      />
    </Provider>
  );
}

function typeInto(handle: CodeMirrorHandle, text: string) {
  const view = handle.view!;
  const pos = view.state.doc.length;
  view.dispatch({ changes: { from: pos, insert: text }, selection: { anchor: pos + text.length }, userEvent: "input.type" });
}

describe("code-ide CodeMirrorEditor", () => {
  it("renders a CodeMirror editor (no textarea) and publishes undo to the EditorShell", () => {
    const store = new TabStateStore();
    const handle = { current: null as CodeMirrorHandle | null };
    const changes: string[] = [];
    act(() => root.render(<Harness tabKey="a" value="const a = 1;" store={store} handle={handle} onChange={(t) => changes.push(t)} />));
    expect(host.querySelector(".cm-editor")).toBeTruthy();
    expect(host.querySelector("textarea")).toBeNull();
    expect(published?.canUndo).toBe(false);
    act(() => typeInto(handle.current!, "2"));
    expect(changes.at(-1)).toBe("const a = 1;2");
    expect(published?.canUndo).toBe(true);
    act(() => published!.onUndo());
    expect(handle.current!.view!.state.doc.toString()).toBe("const a = 1;");
    expect(published?.canRedo).toBe(true);
  });

  it("switching tabs swaps EditorState and keeps each tab's undo history", () => {
    const store = new TabStateStore();
    const handle = { current: null as CodeMirrorHandle | null };
    act(() => root.render(<Harness tabKey="a" value="A" store={store} handle={handle} />));
    act(() => typeInto(handle.current!, "1"));
    act(() => root.render(<Harness tabKey="b" value="B" store={store} handle={handle} />));
    expect(handle.current!.view!.state.doc.toString()).toBe("B");
    expect(published?.canUndo).toBe(false);
    act(() => typeInto(handle.current!, "2"));
    act(() => root.render(<Harness tabKey="a" value="A1" store={store} handle={handle} />));
    expect(handle.current!.view!.state.doc.toString()).toBe("A1");
    expect(published?.canUndo).toBe(true);
    act(() => published!.onUndo());
    expect(handle.current!.view!.state.doc.toString()).toBe("A");
    act(() => root.render(<Harness tabKey="b" value="B2" store={store} handle={handle} />));
    expect(handle.current!.view!.state.doc.toString()).toBe("B2");
  });

  it("an external value change (reload from disk) replaces the doc without recreating the view", () => {
    const store = new TabStateStore();
    const handle = { current: null as CodeMirrorHandle | null };
    act(() => root.render(<Harness tabKey="a" value="old" store={store} handle={handle} />));
    const view = handle.current!.view;
    act(() => root.render(<Harness tabKey="a" value="new from disk" store={store} handle={handle} />));
    expect(handle.current!.view).toBe(view);
    expect(view!.state.doc.toString()).toBe("new from disk");
  });

  it("binary content is shown as a placeholder, never in the editor", () => {
    const store = new TabStateStore();
    const handle = { current: null as CodeMirrorHandle | null };
    act(() => root.render(<Harness tabKey="bin" value={"\u0000\u0001PNG"} store={store} handle={handle} />));
    expect(host.querySelector(".cm-editor")).toBeNull();
    expect(host.textContent).toContain("二进制文件");
  });
});
