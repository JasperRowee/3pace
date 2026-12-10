// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { docContentFingerprint, type DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MobileApiClient } from "../api.ts";
import { useDocContentCache } from "../lib/docContentCache.ts";
import { DocAndCodeViewer, resolveServerBody } from "./DocAndCodeViewer.tsx";

/**
 * Astra closing #2 (round 2) — the REAL host wiring (MobileApp's `useDocContentCache`) + viewer + a fake server
 * that enforces the base fingerprint exactly like PATCH /api/docs/:id. Slim snapshots carry `content: ""`, so
 * remote updates arrive as a newer `updatedAt` and the body is refetched.
 *
 *   save #1 → remote SSE update → save #2: the second save is merged on top of the remote text, never over it;
 *   a refused save keeps the draft dirty and is retryable after the update is merged.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MD = ["# 标题", "", "第一段", "", "第二段"].join("\n");

class FakeServer {
  content = MD;
  updatedAt = 10;
  saves: Array<{ content: string; accepted: boolean }> = [];
  /** when set, every save waits for this gate before the server decides (request in flight) */
  gate: Promise<void> | null = null;
  remoteWrite(content: string) {
    this.content = content;
    this.updatedAt += 1;
  }
  api(): MobileApiClient {
    const self = this;
    return new Proxy({ baseUrl: "http://127.0.0.1:19300" } as Record<string, unknown>, {
      get: (t, k: string) => {
        if (k in t) return t[k];
        if (k === "fetchDoc") return async () => ({ id: "doc_h", content: self.content, updatedAt: self.updatedAt });
        if (k === "saveDocContent")
          return async (_id: string, content: string, baseFingerprint: string) => {
            if (self.gate) await self.gate;
            if (docContentFingerprint(self.content) !== baseFingerprint) {
              self.saves.push({ content, accepted: false });
              return { ok: false, code: "DIFF_STALE" };
            }
            self.content = content;
            self.updatedAt += 1;
            self.saves.push({ content, accepted: true });
            return { ok: true, updatedAt: self.updatedAt };
          };
        return () => Promise.resolve({ ok: true });
      },
    }) as unknown as MobileApiClient;
  }
}

function Host({ doc, api }: { doc: DocItem; api: MobileApiClient }) {
  const cache = useDocContentCache();
  return (
    <DocAndCodeViewer
      doc={doc}
      api={api}
      currentUserId="u_me"
      docContentCache={cache.cacheFor(doc.id)}
      onSaveDocLocal={cache.remember}
      onRevertDiffLocal={() => {}}
      onBack={() => {}}
    />
  );
}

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

type Ed = { state: { doc: { child(i: number): { textContent: string; nodeSize: number }; childCount: number } }; chain(): any };
const tick = (ms = 20) => act(() => new Promise((r) => setTimeout(r, ms)));

describe("mobile host cache × SSE × save (full flow)", () => {
  it("resolveServerBody: the newest version wins; an old cache never masks a newer snapshot", () => {
    expect(resolveServerBody({ content: "new", updatedAt: 5 }, [{ content: "old", updatedAt: 3 }]).body.content).toBe("new");
    expect(resolveServerBody({ content: "", updatedAt: 5 }, [{ content: "old", updatedAt: 3 }])).toMatchObject({ stale: true });
    expect(resolveServerBody({ content: "", updatedAt: 5 }, [{ content: "cur", updatedAt: 5 }])).toEqual({ body: { content: "cur", updatedAt: 5 }, stale: false });
  });

  it("save → slim SSE update → save again: the remote edit survives; a refused save keeps the draft and retries cleanly", async () => {
    const server = new FakeServer();
    const api = server.api();
    const slim = (): DocItem =>
      ({ id: "doc_h", title: "t", kind: "doc", ownerId: "u_me", ownerName: "我", visibility: "private", grants: [], content: "", createdAt: 1, updatedAt: server.updatedAt }) as unknown as DocItem;
    const render = () => act(() => root.render(<Host doc={slim()} api={api} />));
    render();
    await tick(40); // slim snapshot → full body fetched into the host cache
    act(() => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "编辑")!.click());
    await tick();
    const editor = (host.querySelector("[data-mobile-doc-editor] .ProseMirror") as unknown as { editor: Ed }).editor;
    const endOf = (i: number) => {
      let pos = 0;
      for (let k = 0; k < i; k++) pos += editor.state.doc.child(k).nodeSize;
      return pos + editor.state.doc.child(i).nodeSize - 1;
    };
    const clickSave = async () => {
      const b = [...host.querySelectorAll("button")].find((x) => ["保存", "已保存", "未保存，重试", "先处理冲突"].includes(x.textContent?.trim() ?? ""))!;
      await act(async () => {
        b.click();
        await new Promise((r) => setTimeout(r, 5));
      });
    };

    // 1) first save
    act(() => editor.chain().setTextSelection(endOf(1)).insertContent("（手机1）").run());
    await clickSave();
    expect(server.saves.at(-1)).toEqual({ content: MD.replace("第一段", "第一段（手机1）"), accepted: true });
    render(); // snapshot after our own save (still slim)
    await tick();

    // 2) the phone keeps typing, then a remote update lands on the server BEFORE the phone sees it
    act(() => editor.chain().setTextSelection(endOf(2)).insertContent("（手机2）").run());
    await tick(320);
    server.remoteWrite(server.content.replace("# 标题", "# 标题（远端）"));
    await clickSave(); // base is stale → refused, nothing overwritten
    expect(server.saves.at(-1)!.accepted).toBe(false);
    expect(server.content).toContain("# 标题（远端）");
    expect(host.textContent).toContain("未保存，重试");
    expect(editor.state.doc.child(2).textContent).toBe("第二段（手机2）"); // draft kept

    // 3) the SSE snapshot (slim, newer updatedAt) arrives: the host cache must not mask it → refetch + merge
    render();
    await tick(60);
    expect(editor.state.doc.child(0).textContent).toBe("标题（远端）");
    expect(editor.state.doc.child(2).textContent).toBe("第二段（手机2）");

    // 4) retry: saved on top of the remote text
    await clickSave();
    expect(server.saves.at(-1)!.accepted).toBe(true);
    expect(server.content).toBe(["# 标题（远端）", "", "第一段（手机1）", "", "第二段（手机2）"].join("\n"));
  });
  it("round 4: double-click save while the first request is in flight → server 409 → neither click reports success, draft kept", async () => {
    const server = new FakeServer();
    const api = server.api();
    const slim = (): DocItem =>
      ({ id: "doc_h", title: "t", kind: "doc", ownerId: "u_me", ownerName: "我", visibility: "private", grants: [], content: "", createdAt: 1, updatedAt: server.updatedAt }) as unknown as DocItem;
    act(() => root.render(<Host doc={slim()} api={api} />));
    await tick(40);
    act(() => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "编辑")!.click());
    await tick();
    const editor = (host.querySelector("[data-mobile-doc-editor] .ProseMirror") as unknown as { editor: Ed }).editor;
    const end1 = editor.state.doc.child(0).nodeSize + editor.state.doc.child(1).nodeSize - 1;
    act(() => editor.chain().setTextSelection(end1).insertContent("（手机）").run());
    await tick(320);

    let sawSaved = false;
    const obs = new MutationObserver(() => {
      if ([...host.querySelectorAll("button")].some((b) => b.textContent?.trim() === "已保存")) sawSaved = true;
    });
    obs.observe(host, { subtree: true, childList: true, characterData: true });

    let release!: () => void;
    server.gate = new Promise<void>((r) => (release = r));
    server.remoteWrite(server.content.replace("# 标题", "# 标题（远端）")); // the phone has not seen it yet
    const saveBtn = () => [...host.querySelectorAll("button")].find((x) => ["保存", "已保存", "未保存，重试", "先处理冲突"].includes(x.textContent?.trim() ?? ""))!;
    await act(async () => {
      saveBtn().click();
      await new Promise((r) => setTimeout(r, 5));
    });
    await act(async () => {
      saveBtn().click(); // second click while #1 is still waiting on the server
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(sawSaved).toBe(false); // nothing confirmed yet → never "已保存"
    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 40));
    });
    obs.disconnect();
    expect(sawSaved).toBe(false);
    expect(server.saves.length).toBeGreaterThan(0);
    expect(server.saves.every((x) => !x.accepted)).toBe(true);
    expect(server.content).toBe(MD.replace("# 标题", "# 标题（远端）"));
    expect(host.textContent).toContain("未保存，重试");
    expect(editor.state.doc.child(1).textContent).toBe("第一段（手机）"); // draft kept
  });
  // Wave 2 merge: code docs now edit in place through CodeMirror (Track 4), so the textarea path is exercised with a
  // plain-text kind; the code editor's ⌘S / 保存 goes through the same single-flight handleSave(content).
  it("round 4 · plain-text edit path: a second click joins the in-flight save; a 409 is never reported as saved", async () => {
    const server = new FakeServer();
    const api = server.api();
    const slim = (): DocItem =>
      ({ id: "doc_h", title: "t.md", kind: "board", ownerId: "u_me", ownerName: "我", visibility: "private", grants: [], content: "", createdAt: 1, updatedAt: server.updatedAt }) as unknown as DocItem;
    act(() => root.render(<Host doc={slim()} api={api} />));
    await tick(40);
    act(() => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "编辑")!.click());
    await tick();
    const ta = host.querySelector("textarea") as HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, `${MD}\n本地草稿`);
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    let sawSaved = false;
    const obs = new MutationObserver(() => {
      if ([...host.querySelectorAll("button")].some((b) => b.textContent?.trim() === "已保存")) sawSaved = true;
    });
    obs.observe(host, { subtree: true, childList: true, characterData: true });
    let release!: () => void;
    server.gate = new Promise<void>((r) => (release = r));
    server.remoteWrite(`${MD}\n远端`);
    const saveBtn = () => [...host.querySelectorAll("button")].find((x) => ["保存", "已保存", "未保存，重试"].includes(x.textContent?.trim() ?? ""))!;
    await act(async () => {
      saveBtn().click();
      saveBtn().click();
      await new Promise((r) => setTimeout(r, 20));
    });
    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 30));
    });
    obs.disconnect();
    expect(sawSaved).toBe(false);
    expect(server.saves).toEqual([{ content: `${MD}\n本地草稿`, accepted: false }]); // one request, shared
    expect(server.content).toBe(`${MD}\n远端`);
    expect(host.textContent).toContain("未保存，重试");
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe(`${MD}\n本地草稿`);
  });
});
