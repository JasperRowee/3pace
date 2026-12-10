/**
 * Viewport stand-in for AppStateContext (aliased by sheet-viewport.mjs). Sheet saves (PATCH /api/docs/:id carrying a
 * per-cell patch) are applied to an in-page stand-in server and recorded on window, as are AI sends; nothing talks to
 * a 3pace server.
 */
import { applySheetWorkbookPatch, type SheetTab, type SheetWorkbookPatch } from "@3pace/shared";
import { EMPTY_SNAPSHOT } from "../../../../state/appTypes";

const theme = new URLSearchParams(window.location.search).get("theme") === "dark" ? "dark" : "light";
const w = window as unknown as { __sheetSaves: SheetTab[][]; __sheetServer: SheetTab[]; __sends: unknown[]; __reviewCalls: Array<{ url: string; body: unknown }> };
w.__sheetSaves = [];
w.__sends = [];
w.__reviewCalls = [];
// review decisions never leave the page: recorded for the acceptance script
const realFetch = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.includes("/api/reviews/")) {
    w.__reviewCalls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ ok: true, review: {} }), { status: 200, headers: { "content-type": "application/json" } });
  }
  // sheet saves (base-carrying patches) land on the in-page stand-in server; each saved workbook is recorded
  if (init?.method === "PATCH" && /\/api\/docs\/[^/]+$/.test(url)) {
    const body = JSON.parse(String(init.body)) as { sheetPatch?: SheetWorkbookPatch; sheets?: SheetTab[] };
    const out = body.sheetPatch ? applySheetWorkbookPatch(w.__sheetServer, body.sheetPatch) : { ok: true as const, sheets: body.sheets! };
    if (!out.ok) return new Response(JSON.stringify({ ok: false, code: "SHEET_CONFLICT", conflicts: out.conflicts, doc: { sheets: w.__sheetServer } }), { status: 409 });
    w.__sheetServer = out.sheets;
    w.__sheetSaves.push(out.sheets);
    return new Response(JSON.stringify({ ok: true, doc: { sheets: out.sheets } }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return realFetch(input, init);
}) as typeof window.fetch;

/** A pending AI review on column D (税): the AI changed =C*0.2 → =C*0.1 in D2:D4 (ghost diff fixture). */
const ghostReview = {
  id: "rv_vp",
  threadId: "th_viewport",
  docId: "doc_sheet_viewport",
  targetTitle: "十万行经营表",
  kind: "sheet",
  botId: "bot_vp",
  botName: "表格 Bot",
  summary: "税率改为 10%",
  additions: 3,
  deletions: 3,
  beforeText: "",
  afterText: "",
  status: "pending",
  createdAt: 1,
  hunks: [2, 3, 4].map((n) => ({
    id: `rv_vp:D${n}`,
    anchor: { kind: "cells", sheetId: "s1", range: `D${n}` },
    before: `=C${n}*0.2`,
    after: `=C${n}*0.1`,
    status: "pending",
    op: "replace",
    beforeStart: 0,
    beforeLines: 0,
    afterStart: 0,
    afterLines: 0,
  })),
};
const base: Record<string, unknown> = {
  snapshot: { ...EMPTY_SNAPSHOT, reviewDiffs: [ghostReview] },
  theme,
  docsAiThreadId: "th_viewport",
  sendMessage: async (...args: unknown[]) => {
    w.__sends.push(args);
  },
};
// stable no-op functions: a fresh function per access would re-run effects that depend on them
const noops = new Map<string, () => Promise<undefined>>();
const state = new Proxy(base, {
  get: (t, k: string) => {
    if (k in t) return t[k];
    if (!noops.has(k)) noops.set(k, () => Promise.resolve(undefined));
    return noops.get(k);
  },
});

export function useAppState() {
  return state;
}
