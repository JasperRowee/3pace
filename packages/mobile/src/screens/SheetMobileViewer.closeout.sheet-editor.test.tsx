// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { applySheetWorkbookPatch, type DocItem, type SheetSave, type SheetTab } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMobileApi, type MobileApiClient, type SheetSaveResult } from "../api.ts";
import { SheetMobileViewer } from "./SheetMobileViewer.tsx";

/**
 * 6.2 收口 · #3 phone side: a cell edit is saved as a per-cell patch naming the value it was made from. The desktop's
 * edit of another cell on the same version is kept (and shown); the same cell changed meanwhile is a conflict: the
 * grid shows the server value, the draft stays for a retry and nothing is stored as saved.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tab = (grid: string[][]): SheetTab => ({ id: "s1", title: "S", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))) });
const opened = () => [tab([["a", "1"], ["b", "2"]])];
const doc = (): DocItem => ({ id: "doc_s", title: "表", kind: "sheet", ownerId: "u_me", ownerName: "我", visibility: "private", grants: [], content: "", createdAt: 1, updatedAt: 1, sheets: opened() }) as unknown as DocItem;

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

/** the server: applies base-carrying saves like crud-studio patchDoc */
function serverWith(sheets: SheetTab[]) {
  const server = { sheets, saves: [] as SheetSave[] };
  const saveSheet = vi.fn(async (_id: string, save: SheetSave): Promise<SheetSaveResult> => {
    server.saves.push(save);
    if (!("sheetPatch" in save)) return { ok: false, conflict: false, reason: "expected a patch" };
    const out = applySheetWorkbookPatch(server.sheets, save.sheetPatch);
    if (!out.ok) return { ok: false, conflict: true, conflicts: out.conflicts, sheets: server.sheets, reason: "已被其他端修改" };
    server.sheets = out.sheets;
    return { ok: true, sheets: out.sheets };
  });
  return { server, saveSheet };
}

function mount(saveSheet: MobileApiClient["saveSheet"]) {
  const saved: SheetTab[][] = [];
  const api = new Proxy({ baseUrl: "http://127.0.0.1:19300", saveSheet } as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve(null)),
  }) as unknown as MobileApiClient;
  act(() => root.render(<SheetMobileViewer doc={doc()} api={api} currentUserId="u_me" onSaveSheetsLocal={(_id, s) => saved.push(s)} onBack={() => {}} />));
  const select = (a1: string) => act(() => host.querySelector<HTMLElement>(`[data-cell="${a1}"]`)!.click());
  const input = () => host.querySelector<HTMLInputElement>('[aria-label="编辑单元格"]')!;
  const commit = async (v: string) => {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), v);
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  };
  return { saved, select, input, commit };
}

describe("SheetMobileViewer · saves carry their base", () => {
  it("sends only the edited cell with its base value; the desktop's edit of another cell survives and is shown", async () => {
    // the desktop already changed A2 on the server, after the phone opened the workbook
    const { server, saveSheet } = serverWith([tab([["a", "1"], ["桌面", "2"]])]);
    const { saved, select, commit } = mount(saveSheet);
    select("B2");
    await commit("手机");
    expect(saveSheet).toHaveBeenCalledTimes(1);
    const save = server.saves[0]!;
    expect("sheetPatch" in save && save.sheetPatch.cells).toEqual([{ sheetId: "s1", r: 1, c: 1, before: { raw: "2" }, after: { raw: "手机" } }]);
    expect(server.sheets[0]!.rows[1]!.map((c) => c.raw)).toEqual(["桌面", "手机"]);
    expect(host.querySelector('[data-cell="A2"]')?.textContent).toBe("桌面");
    expect(host.querySelector('[data-cell="B2"]')?.textContent).toBe("手机");
    expect(host.textContent).toContain("已保存");
    expect(saved.at(-1)![0]!.rows[1]!.map((c) => c.raw)).toEqual(["桌面", "手机"]);
  });

  it("the same cell changed on the desktop meanwhile: conflict → latest value shown, draft kept, nothing stored", async () => {
    const { server, saveSheet } = serverWith([tab([["a", "1"], ["b", "桌面改过"]])]);
    const { saved, select, input, commit } = mount(saveSheet);
    select("B2");
    await commit("手机");
    expect(server.sheets[0]!.rows[1]![1]!.raw).toBe("桌面改过");
    expect(host.querySelector('[data-cell="B2"]')?.textContent).toBe("桌面改过");
    expect(host.querySelector('[role="alert"]')?.textContent ?? "").toMatch(/其他端/);
    expect(host.textContent).not.toContain("已保存");
    expect(input().value).toBe("手机");
    expect(saved).toHaveLength(0);
  });
});

describe("api.saveSheet", () => {
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  it("returns the merged workbook on success, the server workbook on a 409 conflict, a failure otherwise", async () => {
    const api = createMobileApi("http://127.0.0.1:1", async () => {});
    const merged = opened();
    const f = vi.fn(async () => reply(200, { ok: true, doc: { id: "d", sheets: merged } }));
    vi.stubGlobal("fetch", f);
    const save: SheetSave = { sheetPatch: { v: 1, cells: [], tabs: [] } };
    expect(await api.saveSheet("d", save)).toEqual({ ok: true, sheets: merged });
    expect(JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual(save);
    f.mockImplementation(async () => reply(409, { ok: false, code: "SHEET_CONFLICT", conflicts: ["S!B2"], reason: "冲突", doc: { sheets: merged } }));
    expect(await api.saveSheet("d", save)).toMatchObject({ ok: false, conflict: true, conflicts: ["S!B2"], sheets: merged });
    f.mockImplementation(async () => reply(200, { ok: false, status: "confirmation_required", reason: "只读" }));
    expect(await api.saveSheet("d", save)).toMatchObject({ ok: false, conflict: false });
    f.mockImplementation(async () => {
      throw new Error("offline");
    });
    expect(await api.saveSheet("d", save)).toMatchObject({ ok: false, conflict: false });
  });
});
