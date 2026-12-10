// @vitest-environment happy-dom
import { EditorView } from "@codemirror/view";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DocAndCodeViewer } from "./DocAndCodeViewer.tsx";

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

function makeApi() {
  return {
    updateDoc: vi.fn(async () => ({})),
    // Wave 2 merge: saves carry the base fingerprint (Track 1 optimistic concurrency; 409 keeps the draft)
    saveDocContent: vi.fn(async () => ({ ok: true as const, updatedAt: 5 })),
    fetchDoc: vi.fn(async () => null),
    fetchLocalFileContent: vi.fn(async () => null),
  };
}

const CODE = "export const a = 1;\n";
const ownDoc = { id: "c1", title: "util.ts", kind: "code", content: CODE, ownerId: "me", createdAt: 0, updatedAt: 0 };
const sharedDoc = {
  ...ownDoc,
  id: "c2",
  ownerId: "friend",
  ownerNodeId: "friend-node",
  isRemoteShared: true,
  sharedByFriendId: "friend",
  grants: [],
};

function mount(doc: Record<string, unknown>, api = makeApi(), onSaveDocLocal = vi.fn()) {
  act(() =>
    root.render(
      <DocAndCodeViewer
        doc={doc as never}
        api={api as never}
        currentUserId="me"
        currentNodeId="my-node"
        onSaveDocLocal={onSaveDocLocal}
        onRevertDiffLocal={() => {}}
        onBack={() => {}}
      />,
    ),
  );
  return { api, onSaveDocLocal };
}

function cmView(): EditorView {
  const v = EditorView.findFromDOM(host.querySelector(".cm-editor") as HTMLElement);
  if (!v) throw new Error("no CodeMirror view");
  return v;
}

describe("code-ide mobile DocAndCodeViewer · code docs use MobileCodeMirrorView", () => {
  it("mounts CodeMirror read-only by default (no textarea / legacy <pre> line list)", () => {
    mount(ownDoc);
    expect(host.querySelector(".cm-editor")).toBeTruthy();
    expect(host.querySelector(".cm-content")?.getAttribute("contenteditable")).toBe("false");
    expect(host.querySelector("textarea")).toBeNull();
    expect(cmView().state.doc.toString()).toBe(CODE);
  });

  it("writable doc: 「轻改」 → edit → 保存 sends the new content through the mobile doc API", async () => {
    const { api, onSaveDocLocal } = mount(ownDoc);
    const toggle = host.querySelector<HTMLButtonElement>('[data-testid="mobile-code-edit-toggle"]')!;
    expect(toggle).toBeTruthy();
    act(() => toggle.click());
    expect(host.querySelector(".cm-content")?.getAttribute("contenteditable")).toBe("true");
    act(() => cmView().dispatch({ changes: { from: CODE.indexOf("1"), to: CODE.indexOf("1") + 1, insert: "2" }, userEvent: "input.type" }));
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="mobile-code-save"]')!.click();
      await Promise.resolve();
    });
    expect(api.saveDocContent).toHaveBeenCalledWith("c1", "export const a = 2;\n", expect.any(String));
    expect(onSaveDocLocal).toHaveBeenCalledWith("c1", "export const a = 2;\n", 5);
  });

  it("code docs have a single edit affordance (no extra textarea 「编辑」 mode)", () => {
    mount(ownDoc);
    const pills = Array.from(host.querySelectorAll("button")).map((b) => b.textContent?.trim());
    expect(pills).not.toContain("编辑");
  });

  it("doc the user cannot write stays read-only: no edit toggle, no save", () => {
    const { api } = mount(sharedDoc);
    expect(host.querySelector(".cm-editor")).toBeTruthy();
    expect(host.querySelector(".cm-content")?.getAttribute("contenteditable")).toBe("false");
    expect(host.querySelector('[data-testid="mobile-code-edit-toggle"]')).toBeNull();
    expect(host.querySelector('[data-testid="mobile-code-save"]')).toBeNull();
    expect(host.textContent).toContain("只读");
    expect(api.updateDoc).not.toHaveBeenCalled();
  });
});
