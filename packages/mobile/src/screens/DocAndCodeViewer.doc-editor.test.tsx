// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MobileApiClient } from "../api.ts";
import { DocAndCodeViewer, resolveDocImageUrl } from "./DocAndCodeViewer.tsx";

/**
 * Track 1 · mobile doc view renders structured rich text through the renderer shared with desktop
 * (views/docs/doc/DocRichView) — never raw markdown source.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MD = [
  "# 季度计划",
  "",
  "正文 **重点** 与 [官网](https://example.com) 以及 [危险](javascript:alert(1))",
  "",
  "- [x] 已完成",
  "- [ ] 待办",
  "",
  "| 指标 | 数值 |",
  "|---|--:|",
  "| 转化 | 12% |",
  "",
  "```ts",
  "const a = 1;",
  "```",
  "",
  "<script>alert(1)</script>",
  "",
  "![图](/api/attachments/att_1/a.png)",
].join("\n");

const api = new Proxy({ baseUrl: "http://127.0.0.1:19300" } as Record<string, unknown>, {
  get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve({ ok: true })),
}) as unknown as MobileApiClient;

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

function doc(over: Partial<DocItem> = {}): DocItem {
  return {
    id: "doc_m",
    title: "移动端文档",
    kind: "doc",
    ownerId: "u_me",
    ownerName: "我",
    visibility: "private",
    grants: [],
    content: MD,
    createdAt: 1,
    updatedAt: 1,
    ...over,
  } as DocItem;
}

describe("mobile doc view", () => {
  it("renders headings, emphasis, task lists, tables and code as structure, not markdown source", async () => {
    act(() =>
      root.render(
        <DocAndCodeViewer doc={doc()} api={api} currentUserId="u_me" onSaveDocLocal={() => {}} onRevertDiffLocal={() => {}} onBack={() => {}} />,
      ),
    );
    await act(() => new Promise((r) => setTimeout(r, 20)));
    const view = host.querySelector<HTMLElement>("[data-doc-rich]");
    expect(view).toBeTruthy();
    expect(view!.querySelector("h1")?.textContent).toBe("季度计划");
    expect(view!.querySelector("strong")?.textContent).toBe("重点");
    expect(view!.querySelector("table th")?.textContent).toBe("指标");
    expect(view!.querySelector<HTMLElement>("table td:last-child")?.style.textAlign).toBe("right");
    const boxes = view!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect([...boxes].map((b) => b.checked)).toEqual([true, false]);
    expect(view!.querySelector("pre code")?.textContent).toContain("const a = 1;");
    // no raw markdown markers leak into the reading view
    const text = view!.textContent ?? "";
    for (const marker of ["# 季度", "**", "- [x]", "|---", "```"]) expect(text).not.toContain(marker);
    // safe link kept, javascript: link neutralised, raw HTML shown as inert source
    const links = [...view!.querySelectorAll("a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["https://example.com"]);
    expect(view!.querySelector("script")).toBeNull();
    // attachment images resolve against the paired desktop
    expect(view!.querySelector("img")?.getAttribute("src")).toBe("http://127.0.0.1:19300/api/attachments/att_1/a.png");
  });

  it("non-doc kinds keep their existing view", async () => {
    act(() =>
      root.render(
        <DocAndCodeViewer
          doc={doc({ kind: "slide", content: "# not a doc", slides: [] } as Partial<DocItem>)}
          api={api}
          currentUserId="u_me"
          onSaveDocLocal={() => {}}
          onRevertDiffLocal={() => {}}
          onBack={() => {}}
        />,
      ),
    );
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(host.querySelector("[data-doc-rich]")).toBeNull();
  });

  it("the pair token is only attached to attachment URLs on the paired API origin — never to third-party images", async () => {
    localStorage.setItem("3pace-pair-token", "PAIR_SECRET");
    try {
      const base = "http://127.0.0.1:19300";
      // trusted: server-relative or absolute same-origin attachment
      expect(resolveDocImageUrl("/api/attachments/att_1/a.png", base)).toBe(`${base}/api/attachments/att_1/a.png?token=PAIR_SECRET`);
      expect(resolveDocImageUrl(`${base}/api/attachments/att_2/b.png`, base)).toBe(`${base}/api/attachments/att_2/b.png?token=PAIR_SECRET`);
      // untrusted: other hosts, look-alike hosts, protocol-relative, other ports, traversal out of /api/attachments
      for (const src of [
        "https://evil.example/x.png",
        "http://127.0.0.1:19300.evil.example/api/attachments/x.png",
        "//evil.example/api/attachments/a.png",
        "http://127.0.0.1:8080/api/attachments/a.png",
        "https://127.0.0.1:19300/api/attachments/a.png",
        "/api/attachments/../files/raw?path=/etc/hosts",
        "/api/attachments/%2e%2e/files/raw",
        "/api/files/raw?path=/x.png",
      ]) {
        const out = resolveDocImageUrl(src, base);
        expect(out ?? "", src).not.toContain("PAIR_SECRET");
        expect(out ?? "", src).not.toContain("token=");
      }
      expect(resolveDocImageUrl("https://cdn.example/a.png", base)).toBe("https://cdn.example/a.png");
      expect(resolveDocImageUrl("javascript:alert(1)", base)).toBeNull();

      const md = ["![内](/api/attachments/att_1/a.png)", "", "![外](https://evil.example/x.png)", "", "![伪](//evil.example/api/attachments/a.png)"].join("\n");
      act(() =>
        root.render(<DocAndCodeViewer doc={doc({ content: md })} api={api} currentUserId="u_me" onSaveDocLocal={() => {}} onRevertDiffLocal={() => {}} onBack={() => {}} />),
      );
      await act(() => new Promise((r) => setTimeout(r, 20)));
      const srcs = [...host.querySelectorAll("[data-doc-rich] img")].map((i) => i.getAttribute("src") ?? "");
      expect(srcs.filter((s) => s.includes("PAIR_SECRET"))).toEqual([`${base}/api/attachments/att_1/a.png?token=PAIR_SECRET`]);
      expect(srcs).toContain("https://evil.example/x.png");
    } finally {
      localStorage.removeItem("3pace-pair-token");
    }
  });

  describe("structured editing (no textarea)", () => {
    const EDIT_MD = ["# 标题", "", "第一段", "", "- 列表项", "", "| a | b |", "|---|--:|", "| 1 | 2 |"].join("\n");
    type Ed = { state: { doc: { child(i: number): { textContent: string } } }; commands: { insertContent(c: string): boolean; undo(): boolean }; chain(): any };

    let lastRender: (content: string) => void = () => {};
    /** simulates an SSE snapshot refresh carrying new server content */
    const sse = async (content: string) => {
      lastRender(content);
      await act(() => new Promise((r) => setTimeout(r, 10)));
    };
    const clickSave = async () => {
      const save = [...host.querySelectorAll("button")].find((b) => ["保存", "先处理冲突", "已保存"].includes(b.textContent?.trim() ?? ""))!;
      await act(async () => {
        save.click();
        await new Promise((r) => setTimeout(r, 0));
      });
    };

    async function openEditor(over: Partial<DocItem> = {}, calls: { update: unknown[][]; local: unknown[][] } = { update: [], local: [] }) {
      const spyApi = new Proxy({ baseUrl: "http://127.0.0.1:19300" } as Record<string, unknown>, {
        get: (t, k: string) =>
          k in t
            ? t[k]
            : k === "saveDocContent"
              ? (id: string, content: string) => (calls.update.push([id, { content }]), Promise.resolve({ ok: true, updatedAt: 1 }))
              : () => Promise.resolve({ ok: true }),
      }) as unknown as MobileApiClient;
      const renderWith = (content: string) =>
        act(() =>
          root.render(
            <DocAndCodeViewer
              doc={doc({ content, ...over })}
              api={spyApi}
              currentUserId="u_me"
              onSaveDocLocal={(...a) => calls.local.push(a)}
              onRevertDiffLocal={() => {}}
              onBack={() => {}}
            />,
          ),
        );
      lastRender = renderWith;
      renderWith(over.content ?? EDIT_MD);
      await act(() => new Promise((r) => setTimeout(r, 20)));
      const editBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "编辑");
      expect(editBtn).toBeTruthy();
      act(() => editBtn!.click());
      await act(() => new Promise((r) => setTimeout(r, 20)));
      const pm = host.querySelector<HTMLElement>("[data-mobile-doc-editor] .ProseMirror");
      expect(pm).toBeTruthy();
      const editor = (pm as unknown as { editor: Ed }).editor;
      expect(editor).toBeTruthy();
      return { pm: pm!, editor, calls };
    }
    const endOf = (editor: Ed, index: number) => {
      const d = (editor as unknown as { state: { doc: { child(i: number): { nodeSize: number } } } }).state.doc;
      let pos = 0;
      for (let i = 0; i < index; i++) pos += d.child(i).nodeSize;
      return pos + d.child(index).nodeSize - 1;
    };

    it("edit mode is a structured rich editor, never a bare textarea", async () => {
      const { pm } = await openEditor();
      expect(host.querySelector("textarea")).toBeNull();
      expect(pm.getAttribute("contenteditable")).toBe("true");
      expect(pm.querySelector("h1")?.textContent).toBe("标题");
      expect(pm.querySelector("table")).toBeTruthy();
      expect(pm.textContent ?? "").not.toContain("# ");
      // touch-sized toolbar: undo / redo present and ≥ 44px
      const undo = host.querySelector<HTMLButtonElement>('[data-mobile-doc-editor] button[aria-label="撤销"]');
      expect(undo).toBeTruthy();
      expect(parseInt(undo!.style.minWidth, 10)).toBeGreaterThanOrEqual(44);
      expect(parseInt(undo!.style.minHeight, 10)).toBeGreaterThanOrEqual(44);
    });

    it("Chinese IME composition commits once and undoes as one step via the toolbar", async () => {
      const { pm, editor } = await openEditor();
      act(() => {
        pm.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
        editor.chain().setTextSelection(endOf(editor, 1)).insertContent("中").run();
        editor.commands.insertContent("文");
        editor.commands.insertContent("输入");
        pm.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "中文输入" }));
      });
      expect(editor.state.doc.child(1).textContent).toBe("第一段中文输入");
      const undo = host.querySelector<HTMLButtonElement>('[data-mobile-doc-editor] button[aria-label="撤销"]')!;
      await act(() => new Promise((r) => setTimeout(r, 10)));
      expect(undo.disabled).toBe(false);
      act(() => undo.click());
      expect(editor.state.doc.child(1).textContent).toBe("第一段");
      const redo = host.querySelector<HTMLButtonElement>('[data-mobile-doc-editor] button[aria-label="重做"]')!;
      act(() => redo.click());
      expect(editor.state.doc.child(1).textContent).toBe("第一段中文输入");
    });

    it("保存 writes lossless markdown immediately (no debounce wait) to the server and the local cache", async () => {
      const { editor, calls } = await openEditor();
      act(() => {
        editor.chain().setTextSelection(endOf(editor, 1)).insertContent("追加").run();
      });
      const save = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "保存")!;
      await act(async () => {
        save.click();
        await new Promise((r) => setTimeout(r, 0));
      });
      const expected = EDIT_MD.replace("第一段", "第一段追加");
      expect(calls.update.at(-1)).toEqual(["doc_m", { content: expected }]);
      expect(calls.local.at(-1)).toEqual(["doc_m", expected, 1]);
    });

    it("unmount after 保存 cancels the pending status-reset timer (no state update after teardown)", async () => {
      const { editor } = await openEditor();
      act(() => {
        editor.chain().setTextSelection(endOf(editor, 1)).insertContent("追加").run();
      });
      const realSet = globalThis.setTimeout;
      const realClear = globalThis.clearTimeout;
      const feedback = new Set<unknown>();
      const cleared = new Set<unknown>();
      globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
        const id = realSet(fn, ms, ...rest);
        if ((ms ?? 0) >= 1000) feedback.add(id);
        return id;
      }) as typeof setTimeout;
      globalThis.clearTimeout = ((id?: Parameters<typeof clearTimeout>[0]) => {
        cleared.add(id);
        realClear(id);
      }) as typeof clearTimeout;
      try {
        await clickSave();
        expect(feedback.size).toBeGreaterThan(0);
        act(() => root.unmount());
        root = createRoot(host); // afterEach unmounts again
        expect([...feedback].filter((id) => !cleared.has(id))).toEqual([]);
      } finally {
        globalThis.setTimeout = realSet;
        globalThis.clearTimeout = realClear;
      }
    });

    it("SSE update to another block while typing, then 保存 at once: the saved text keeps BOTH the local and the remote edit", async () => {
      const { editor, calls } = await openEditor();
      act(() => {
        editor.chain().setTextSelection(endOf(editor, 1)).insertContent("（手机）").run();
      });
      await act(() => new Promise((r) => setTimeout(r, 320))); // past the editor's draft debounce
      await sse(EDIT_MD.replace("# 标题", "# 标题（远端）"));
      expect(editor.state.doc.child(0).textContent).toBe("标题（远端）");
      await clickSave();
      expect(calls.update.at(-1)).toEqual(["doc_m", { content: EDIT_MD.replace("# 标题", "# 标题（远端）").replace("第一段", "第一段（手机）") }]);
    });

    it("SSE update with no local typing, then 保存 at once: the remote text is NOT overwritten by a stale serialisation", async () => {
      const { editor, calls } = await openEditor();
      await sse(EDIT_MD.replace("第一段", "第一段（远端）"));
      expect(editor.state.doc.child(1).textContent).toBe("第一段（远端）");
      await clickSave();
      for (const c of calls.update) expect(String((c[1] as { content: string }).content)).toContain("第一段（远端）");
    });

    it("SSE update to the same block while typing: conflict gate — 保存 is refused until a choice is made, then both are kept", async () => {
      const { editor, calls } = await openEditor();
      act(() => {
        editor.chain().setTextSelection(endOf(editor, 1)).insertContent("（手机）").run();
      });
      await act(() => new Promise((r) => setTimeout(r, 320))); // past the editor's draft debounce
      await sse(EDIT_MD.replace("第一段", "第一段（远端）"));
      const banner = host.querySelector<HTMLElement>("[data-mobile-doc-editor] [data-doc-external-conflict]");
      expect(banner, "conflict banner").toBeTruthy();
      await clickSave();
      expect(calls.update).toHaveLength(0);
      expect(host.textContent).toContain("先处理冲突");
      act(() => banner!.querySelector<HTMLButtonElement>('[data-conflict-choice="both"]')!.click());
      await clickSave();
      expect(calls.update.at(-1)).toEqual(["doc_m", { content: EDIT_MD.replace("第一段", "第一段（手机）\n\n第一段（远端）") }]);
    });

    it("paired attachment images resolve the same way in read, edit and after save — and the token never enters the markdown", async () => {
      localStorage.setItem("3pace-pair-token", "PAIR_SECRET");
      try {
        const base = "http://127.0.0.1:19300";
        const IMG_MD = `${EDIT_MD}\n\n![图](/api/attachments/att_1/a.png) ![外](https://cdn.example/x.png)`;
        const { pm, editor, calls } = await openEditor({ content: IMG_MD });
        const imgs = () => [...pm.querySelectorAll("img[data-tp-src]")];
        const srcs = () => imgs().map((im) => im.getAttribute("src"));
        expect(srcs()).toEqual([`${base}/api/attachments/att_1/a.png?token=PAIR_SECRET`, "https://cdn.example/x.png"]);
        expect(imgs().map((im) => im.getAttribute("data-tp-src"))).toEqual(["/api/attachments/att_1/a.png", "https://cdn.example/x.png"]);
        expect(imgs().every((im) => im.getAttribute("referrerpolicy") === "no-referrer")).toBe(true);
        act(() => {
          editor.chain().setTextSelection(endOf(editor, 1)).insertContent("改").run();
        });
        const save = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "保存")!;
        await act(async () => {
          save.click();
          await new Promise((r) => setTimeout(r, 0));
        });
        const saved = (calls.update.at(-1)![1] as { content: string }).content;
        expect(saved).toContain("![图](/api/attachments/att_1/a.png)");
        expect(saved).not.toContain("PAIR_SECRET");
        // still displayed after the save (read view, same resolver)
        await act(() => new Promise((r) => setTimeout(r, 20)));
        const after = [...host.querySelectorAll("img:not(.ProseMirror-separator)")].map((im) => im.getAttribute("src"));
        expect(after).toContain(`${base}/api/attachments/att_1/a.png?token=PAIR_SECRET`);
        expect(after.filter((s) => s?.includes("PAIR_SECRET"))).toHaveLength(1);
      } finally {
        localStorage.removeItem("3pace-pair-token");
      }
    });

    it("read-only docs never mount the editor", async () => {
      act(() =>
        root.render(
          <DocAndCodeViewer
            doc={doc({ content: EDIT_MD, ownerId: "u_other", ownerName: "别人", grants: [] })}
            api={api}
            currentUserId="u_me"
            onSaveDocLocal={() => {}}
            onRevertDiffLocal={() => {}}
            onBack={() => {}}
          />,
        ),
      );
      await act(() => new Promise((r) => setTimeout(r, 20)));
      expect(host.querySelector("[data-mobile-doc-editor]")).toBeNull();
      expect(host.querySelector("textarea")).toBeNull();
    });
  });
});

describe("module boundary", () => {
  it("mobile uses the shared @3pace/ui doc module, never desktop sources", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name) && /from\s+["'][^"']*desktop\/src/.test(fs.readFileSync(p, "utf8"))) offenders.push(p);
      }
    };
    walk(src);
    expect(offenders).toEqual([]);
    expect(fs.readFileSync(path.join(src, "screens/DocAndCodeViewer.tsx"), "utf8")).toContain('from "@3pace/ui/doc"');
  });
});
