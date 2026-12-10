// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DocItem, SheetTab } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMobileApi, type MobileApiClient } from "../api.ts";
import { SheetMobileViewer } from "./SheetMobileViewer.tsx";

/**
 * Astra REJECT round 3 · #5 mobile: a cell edit counts as saved only when the server confirms it. A refusal
 * (HTTP error, network failure or a 200 `ok:false` approval card) keeps the draft for a retry, shows the error and
 * never shows "已保存" nor stores the edit locally as if it were saved.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tab = (grid: string[][]): SheetTab => ({ id: "s1", title: "S", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))) });
const doc = (): DocItem => ({ id: "doc_s", title: "表", kind: "sheet", ownerId: "u_me", ownerName: "我", visibility: "private", grants: [], content: "", createdAt: 1, updatedAt: 1, sheets: [tab([["a", "1"], ["b", "2"]])] }) as unknown as DocItem;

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

function mountWith(updateDoc: (...a: unknown[]) => Promise<boolean>) {
  const saved: SheetTab[][] = [];
  // the viewer saves through api.saveSheet (base-carrying patch, 6.2 收口 #3); `updateDoc` here stands for the
  // server's confirmation: false / throw = not confirmed
  const saveSheet = async (...a: unknown[]) => ((await updateDoc(...a)) ? { ok: true, sheets: null } : { ok: false, conflict: false, reason: "refused" });
  const api = new Proxy({ baseUrl: "http://127.0.0.1:19300", updateDoc, saveSheet } as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve(null)),
  }) as unknown as MobileApiClient;
  act(() => root.render(<SheetMobileViewer doc={doc()} api={api} currentUserId="u_me" onSaveSheetsLocal={(_id, s) => saved.push(s)} onBack={() => {}} />));
  act(() => host.querySelector<HTMLElement>('[data-cell="B2"]')!.click());
  const input = host.querySelector<HTMLInputElement>('[aria-label="编辑单元格"]')!;
  const commit = async (v: string) => {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, v);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  };
  return { saved, input, commit };
}

describe("SheetMobileViewer · save succeeds only on server confirmation", () => {
  it("a refused save keeps the draft, shows an error, never shows 已保存 and stores nothing locally", async () => {
    const updateDoc = vi.fn(async () => false);
    const { saved, input, commit } = mountWith(updateDoc);
    await commit("999");
    expect(updateDoc).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain("已保存");
    expect(host.querySelector('[role="alert"]')?.textContent ?? "").toMatch(/保存失败/);
    expect(input.value).toBe("999"); // draft kept for a retry
    expect(saved).toHaveLength(0);
    expect(host.querySelector('[data-cell="B2"]')?.textContent).toBe("2"); // the grid shows what the server has
  });

  it("a thrown save (network) is a failure too; the retry succeeds and only then shows 已保存", async () => {
    let fail = true;
    const updateDoc = vi.fn(async () => {
      if (fail) throw new Error("offline");
      return true;
    });
    const { saved, input, commit } = mountWith(updateDoc);
    await commit("999");
    expect(host.textContent).not.toContain("已保存");
    expect(input.value).toBe("999");
    fail = false;
    await commit("999");
    expect(host.textContent).toContain("已保存");
    expect(saved.at(-1)![0]!.rows[1]![1]!.raw).toBe("999");
    expect(host.querySelector('[data-cell="B2"]')?.textContent).toBe("999");
  });
});

describe("api.updateDoc · server confirmation", () => {
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  it("false for a 200 that is not ok (approval card / policy refusal), for HTTP errors and network failures", async () => {
    const api = createMobileApi("http://127.0.0.1:1", async () => {});
    const f = vi.fn(async () => reply(200, { ok: false, status: "confirmation_required", code: "FILE_ACCESS_REQUIRED" }));
    vi.stubGlobal("fetch", f);
    expect(await api.updateDoc("d", { sheets: [] })).toBe(false);
    f.mockImplementation(async () => reply(409, { ok: false, code: "DIFF_STALE" }));
    expect(await api.updateDoc("d", { sheets: [] })).toBe(false);
    f.mockImplementation(async () => {
      throw new Error("offline");
    });
    expect(await api.updateDoc("d", { sheets: [] })).toBe(false);
    f.mockImplementation(async () => reply(200, { ok: true, doc: { id: "d" } }));
    expect(await api.updateDoc("d", { sheets: [] })).toBe(true);
  });
});
