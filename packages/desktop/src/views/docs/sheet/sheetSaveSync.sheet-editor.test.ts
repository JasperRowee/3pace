import { applySheetWorkbookPatch, sheetWorkbookFingerprint, type SheetSave, type SheetTab } from "@3pace/shared";
import { describe, expect, it } from "vitest";
import { SheetSaveSync, type SheetSaveResponse } from "./sheetSaveSync.ts";

/**
 * 6.2 收口 · #3 desktop side: the editor saves per-cell patches against the last server-confirmed base and rebases
 * onto whatever the server answers, so another device's edits to other cells are kept on both sides.
 */
const tab = (grid: string[][]): SheetTab => ({ id: "s1", title: "数据", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))) });
const raw = (t: SheetTab[], r: number, c: number) => t[0]!.rows[r]?.[c]?.raw ?? "";
const edit = (t: SheetTab[], r: number, c: number, v: string): SheetTab[] => {
  const rows = [...t[0]!.rows];
  const row = [...(rows[r] ?? [])];
  while (row.length <= c) row.push({ raw: "" });
  row[c] = { raw: v };
  rows[r] = row;
  return [{ ...t[0]!, rows }];
};

/** a server that applies saves exactly like crud-studio patchDoc */
function fakeServer(initial: SheetTab[]) {
  const state = { sheets: structuredClone(initial), saves: [] as SheetSave[], refuse: 0 };
  const send = async (save: SheetSave): Promise<SheetSaveResponse> => {
    state.saves.push(structuredClone(save));
    if (state.refuse > 0) {
      state.refuse -= 1;
      return { status: 200, data: { ok: false, status: "confirmation_required", reason: "只读" } };
    }
    if ("sheetPatch" in save) {
      const out = applySheetWorkbookPatch(state.sheets, save.sheetPatch);
      if (!out.ok) return { status: 409, data: { ok: false, code: "SHEET_CONFLICT", conflicts: out.conflicts, doc: { sheets: structuredClone(state.sheets) } } };
      state.sheets = out.sheets;
    } else {
      if (sheetWorkbookFingerprint(state.sheets) !== save.baseSheetsFingerprint) return { status: 409, data: { ok: false, code: "SHEET_CONFLICT", doc: { sheets: structuredClone(state.sheets) } } };
      state.sheets = structuredClone(save.sheets);
    }
    return { status: 200, data: { ok: true, doc: { sheets: structuredClone(state.sheets) } } };
  };
  return { state, send };
}

describe("SheetSaveSync", () => {
  it("desktop and phone edit different cells of the same version: neither overwrites the other, desktop shows both", async () => {
    const base = [tab([["a", "b"], ["1", "2"], ["3", "4"]])];
    const server = fakeServer(base);
    const seen: SheetTab[][] = [];
    const sync = new SheetSaveSync({ base, send: server.send, onLocal: (s) => seen.push(s), onNotice: () => {} });
    // the phone saved C... B3 first (straight to the server, same base)
    const phone = applySheetWorkbookPatch(server.state.sheets, { v: 1, cells: [{ sheetId: "s1", r: 2, c: 1, before: { raw: "4" }, after: { raw: "手机" } }], tabs: [] });
    if (!phone.ok) throw new Error("phone");
    server.state.sheets = phone.sheets;
    // desktop edits A2 from the old base
    const local = edit(base, 1, 0, "桌面");
    sync.setLocal(local);
    await sync.idle();
    expect([raw(server.state.sheets, 1, 0), raw(server.state.sheets, 2, 1)]).toEqual(["桌面", "手机"]);
    const shown = seen.at(-1)!;
    expect([raw(shown, 1, 0), raw(shown, 2, 1)]).toEqual(["桌面", "手机"]);
    // only the one changed cell travelled
    expect(server.state.saves).toHaveLength(1);
    expect("sheetPatch" in server.state.saves[0]! && server.state.saves[0]!.sheetPatch.cells.length).toBe(1);
  });

  it("edits made while a save is in flight go out in a second save holding only the new cells", async () => {
    const base = [tab([["a", "b"]])];
    const server = fakeServer(base);
    const sync = new SheetSaveSync({ base, send: server.send, onLocal: () => {}, onNotice: () => {} });
    const l1 = edit(base, 0, 0, "x");
    sync.setLocal(l1);
    sync.setLocal(edit(l1, 0, 1, "y"));
    await sync.idle();
    expect([raw(server.state.sheets, 0, 0), raw(server.state.sheets, 0, 1)]).toEqual(["x", "y"]);
    const cells = server.state.saves.map((s) => ("sheetPatch" in s ? s.sheetPatch.cells.length : -1));
    expect(cells.reduce((a, b) => a + b, 0)).toBe(2);
  });

  it("a conflict on the same cell rebases (my edit wins, the rest of the server state is kept) and retries", async () => {
    const base = [tab([["a", "b"]])];
    const server = fakeServer(base);
    const sync = new SheetSaveSync({ base, send: server.send, onLocal: () => {}, onNotice: () => {} });
    // another device changed A1 and B1 after our base
    server.state.sheets = edit(edit(server.state.sheets, 0, 0, "他"), 0, 1, "他B");
    sync.setLocal(edit(base, 0, 0, "我"));
    await sync.idle();
    expect([raw(server.state.sheets, 0, 0), raw(server.state.sheets, 0, 1)]).toEqual(["我", "他B"]);
    expect(server.state.saves).toHaveLength(2);
  });

  it("a refused save (approval card) keeps the local draft and reports it without looping", async () => {
    const base = [tab([["a"]])];
    const server = fakeServer(base);
    server.state.refuse = 5;
    const notices: string[] = [];
    const sync = new SheetSaveSync({ base, send: server.send, onLocal: () => {}, onNotice: (m) => notices.push(m) });
    sync.setLocal(edit(base, 0, 0, "草稿"));
    await sync.idle();
    expect(server.state.saves).toHaveLength(1);
    expect(notices.join()).toMatch(/未保存|只读/);
    expect(raw(sync.current(), 0, 0)).toBe("草稿");
    expect(raw(server.state.sheets, 0, 0)).toBe("a");
  });

  it("a server push of someone else's change rebases pending local edits onto it", async () => {
    const base = [tab([["a", "b"]])];
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const server = fakeServer(base);
    const slowSend = async (save: SheetSave) => {
      await gate;
      return server.send(save);
    };
    const seen: SheetTab[][] = [];
    const sync = new SheetSaveSync({ base, send: slowSend, onLocal: (s) => seen.push(s), onNotice: () => {} });
    sync.setLocal(edit(base, 0, 0, "我"));
    // meanwhile another device's change arrives over SSE
    const pushed = edit(base, 0, 1, "推送");
    server.state.sheets = pushed;
    sync.receive(pushed);
    expect([raw(sync.current(), 0, 0), raw(sync.current(), 0, 1)]).toEqual(["我", "推送"]);
    release();
    await sync.idle();
    expect([raw(server.state.sheets, 0, 0), raw(server.state.sheets, 0, 1)]).toEqual(["我", "推送"]);
    expect(seen.length).toBeGreaterThan(0);
  });

  it("an SSE echo of my own earlier save, arriving while I keep typing, is not treated as a foreign change", async () => {
    const base = [tab([["a", "b"]])];
    const server = fakeServer(base);
    const seen: SheetTab[][] = [];
    const sync = new SheetSaveSync({ base, send: server.send, onLocal: (s) => seen.push(s), onNotice: () => {} });
    const l1 = edit(base, 0, 0, "1");
    sync.setLocal(l1);
    await sync.idle();
    const echo = structuredClone(server.state.sheets); // SSE refresh of the first save
    sync.setLocal(edit(l1, 0, 1, "2"));
    sync.receive(echo);
    expect(seen).toHaveLength(0);
    expect(raw(sync.current(), 0, 1)).toBe("2");
    await sync.idle();
    expect([raw(server.state.sheets, 0, 0), raw(server.state.sheets, 0, 1)]).toEqual(["1", "2"]);
  });
});
