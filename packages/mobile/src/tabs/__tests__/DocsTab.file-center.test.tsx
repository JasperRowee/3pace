// @vitest-environment happy-dom
import type { AppBootstrapSnapshot, DocItem } from "@3pace/shared";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileApiClient } from "../../api.ts";

vi.mock("../../api.ts", async (orig) => ({
  ...(await orig<typeof import("../../api.ts")>()),
  getAuthHeaders: () => ({ Authorization: "Bearer pair_t" }),
}));

const { DocsTab, computeVirtualRange, MOBILE_VIRTUAL_THRESHOLD } = await import("../DocsTab.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const doc = (over: Partial<DocItem> & { id: string }): DocItem =>
  ({ title: over.id, kind: "doc", content: "", createdBy: "me", createdAt: 1, updatedAt: 1, visibility: "private", grants: [], ...over }) as DocItem;

const snapshot = {
  me: { id: "me", name: "我", irohNodeId: "n" },
  docs: [doc({ id: "f1", kind: "folder" as DocItem["kind"], title: "合同" }), doc({ id: "d1", title: "报价单" }), doc({ id: "d2", title: "会议纪要" })],
  projects: [],
  mountedFolders: [],
  skills: [],
  reviewDiffs: [],
  artifacts: [],
  docCategories: [],
} as unknown as AppBootstrapSnapshot;

function makeApi(): MobileApiClient {
  return new Proxy({ baseUrl: "http://mac.local:19300", fetchDocsSlim: async () => null } as Record<string, unknown>, {
    get: (t, k) => (k in t ? t[k as string] : vi.fn(async () => ({ ok: true }))),
  }) as unknown as MobileApiClient;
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
  vi.unstubAllGlobals();
});

async function settle(ms = 0) {
  await act(async () => void (await new Promise((r) => setTimeout(r, ms))));
}

function typeInto(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("mobile DocsTab · Track 9", () => {
  it("renders hosted folders as ≥52px list rows (not a card grid)", async () => {
    act(() => root.render(<DocsTab snapshot={snapshot} api={makeApi()} onOpenDoc={() => {}} onOpenLocalFile={() => {}} />));
    await settle();
    const row = document.querySelector<HTMLElement>('[data-mobile-folder-row="f1"]')!;
    expect(row).not.toBeNull();
    expect(parseInt(row.style.minHeight, 10)).toBeGreaterThanOrEqual(52);
    expect(row.parentElement!.style.display).not.toBe("grid");
  });

  it("queries the server FTS route with the pairing token and shows snippet-only hits", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true, engine: "fts5", hits: [{ docId: "d2", title: "会议纪要", kind: "doc", snippet: "违约<mark>条款</mark>", score: 1 }] })));
    vi.stubGlobal("fetch", fetchMock);
    const onOpenDoc = vi.fn();
    act(() => root.render(<DocsTab snapshot={snapshot} api={makeApi()} onOpenDoc={onOpenDoc} onOpenLocalFile={() => {}} />));
    typeInto(document.querySelector<HTMLInputElement>("input[type=search]")!, "违约条款");
    await settle(320);
    await settle();
    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes("/api/docs/search"))!;
    expect(String(call[0])).toBe("http://mac.local:19300/api/docs/search?q=%E8%BF%9D%E7%BA%A6%E6%9D%A1%E6%AC%BE&limit=50");
    expect((call[1]!.headers as Record<string, string>).Authorization).toBe("Bearer pair_t");
    const hit = document.querySelector<HTMLElement>('[data-fts-hit="d2"]')!;
    expect(hit.textContent).toContain("违约条款");
    act(() => hit.click());
    expect(onOpenDoc).toHaveBeenCalledWith("d2");
  });

  it("has a trash segment: lists groups and restores with the pairing token", async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.endsWith("/api/trash")) {
        return new Response(JSON.stringify({ ok: true, items: [{ docId: "t1", rootDocId: "t1", title: "旧方案", kind: "doc", childCount: 2, originalParentId: null, deletedBy: {}, deletedAt: Date.now(), purgeAt: Date.now() + 5 * 86_400_000 }] }));
      }
      return new Response(JSON.stringify({ ok: true, restoredIds: ["t1"] }));
    });
    vi.stubGlobal("fetch", fetchMock);
    act(() => root.render(<DocsTab snapshot={snapshot} api={makeApi()} onOpenDoc={() => {}} onOpenLocalFile={() => {}} />));
    act(() => document.querySelector<HTMLElement>('[data-docs-segment="trash"]')!.click());
    await settle();
    const row = document.querySelector<HTMLElement>('[data-trash-row="t1"]')!;
    expect(row.textContent).toContain("旧方案");
    expect(row.textContent).toContain("含 2 项");
    expect(row.textContent).toContain("5 天后清除");
    act(() => row.querySelector<HTMLElement>("[data-action=restore]")!.click());
    await settle();
    const restore = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/api/trash/t1/restore"))!;
    expect(restore[1]!.method).toBe("POST");
    expect((restore[1]!.headers as Record<string, string>).Authorization).toBe("Bearer pair_t");
  });

  it("accepts any file type for upload", () => {
    act(() => root.render(<DocsTab snapshot={snapshot} api={makeApi()} onOpenDoc={() => {}} onOpenLocalFile={() => {}} />));
    const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
    expect(input.getAttribute("accept")).toBeNull();
  });

  it("virtualizes long doc lists: only the visible window (plus overscan) is in the DOM", async () => {
    const many = Array.from({ length: 2000 }, (_, i) => doc({ id: `bulk_${i}`, title: `文件 ${String(i).padStart(4, "0")}` }));
    const big = { ...snapshot, docs: many } as unknown as AppBootstrapSnapshot;
    act(() => root.render(<DocsTab snapshot={big} api={makeApi()} onOpenDoc={() => {}} onOpenLocalFile={() => {}} />));
    await settle();
    const rendered = document.querySelectorAll("[data-mobile-doc-row]").length;
    expect(rendered).toBeGreaterThan(5);
    expect(rendered).toBeLessThan(80);
    const spacer = document.querySelector<HTMLElement>("[data-mobile-virtual]")!;
    expect(spacer.style.height).toBe(`${2000 * 64}px`);
  });

  it("small lists render plainly (no virtual container)", async () => {
    act(() => root.render(<DocsTab snapshot={snapshot} api={makeApi()} onOpenDoc={() => {}} onOpenLocalFile={() => {}} />));
    await settle();
    expect(document.querySelector("[data-mobile-virtual]")).toBeNull();
    expect(document.querySelectorAll("[data-mobile-doc-row]").length).toBe(2);
    expect(MOBILE_VIRTUAL_THRESHOLD).toBeGreaterThan(1);
  });
});

describe("computeVirtualRange", () => {
  it("maps the scroll window to a row range with overscan, clamped to the list", () => {
    expect(computeVirtualRange({ scrollTop: 0, viewportHeight: 640, listTop: 100, count: 1000, rowHeight: 64, overscan: 4 })).toEqual({ start: 0, end: 13 });
    expect(computeVirtualRange({ scrollTop: 6500, viewportHeight: 640, listTop: 100, count: 1000, rowHeight: 64, overscan: 4 })).toEqual({ start: 96, end: 114 });
    expect(computeVirtualRange({ scrollTop: 1e7, viewportHeight: 640, listTop: 0, count: 10, rowHeight: 64, overscan: 4 })).toEqual({ start: 10, end: 10 });
  });
});
