import ExcelJS from "exceljs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DocItem } from "@3pace/shared";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import { writeZip } from "../runtime/xlsx-codec.ts";

/** Track 2 · /api/docs/import-xlsx and /api/docs/:id/export-xlsx run on ExcelJS: all sheets, formulas, guards, export ACL. */
const tempDirs: string[] = [];
const servers: RunningThreePaceServer[] = [];

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-sheet-xlsx-"));
  tempDirs.push(dir);
  const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir: dir });
  servers.push(srv);
  const base = `http://127.0.0.1:${srv.port}`;
  const post = async (p: string, body: unknown) => {
    const r = await fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  return { srv, base, post, crud: handleAssetAndStudioMutations(srv.store) };
}

async function twoSheetXlsx(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const a = wb.addWorksheet("收入");
  a.addRow(["月份", "金额"]);
  a.addRow(["1月", 100]);
  a.addRow(["2月", 250]);
  a.getCell("B4").value = { formula: "SUM(B2:B3)*参数!A1", result: 35 } as ExcelJS.CellFormulaValue;
  a.views = [{ state: "frozen", ySplit: 1, xSplit: 0 }];
  wb.addWorksheet("参数").getCell("A1").value = 0.1;
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("POST /api/docs/import-xlsx (ExcelJS)", () => {
  it("imports every sheet with formulas and freeze panes", async () => {
    const { post } = await boot();
    const out = await post("/api/docs/import-xlsx", { filename: "预算.xlsx", base64: (await twoSheetXlsx()).toString("base64") });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body).toMatchObject({ ok: true, format: "xlsx", sheetCount: 2, sheetName: "收入" });
    const doc = out.body.doc as DocItem;
    expect(doc).toMatchObject({ kind: "sheet", title: "预算", visibility: "private" });
    expect(doc.sheets!.map((s) => s.title)).toEqual(["收入", "参数"]);
    expect(doc.sheets![0]!.rows[3]![1]!.raw).toBe("=SUM(B2:B3)*参数!A1");
    expect(doc.sheets![0]!.frozenRows).toBe(1);
  });

  it("refuses a hostile container with a coded 400 and creates nothing", async () => {
    const { srv, post } = await boot();
    const before = srv.store.getSnapshot().docs.length;
    const evil = writeZip([{ name: "../../escape.xml", data: Buffer.from("x") }]);
    const out = await post("/api/docs/import-xlsx", { filename: "evil.xlsx", base64: evil.toString("base64") });
    expect(out.status).toBe(400);
    expect(out.body).toMatchObject({ ok: false, code: "UNSAFE_ENTRY" });
    expect(srv.store.getSnapshot().docs.length).toBe(before);
  });
});

describe("POST /api/docs/:docId/export-xlsx (ExcelJS)", () => {
  it("exports all sheets with formulas and cached results", async () => {
    const { base, post, crud } = await boot();
    const doc = crud.createDoc({
      title: "导出", kind: "sheet",
      sheets: [
        { id: "s1", title: "A", frozenRows: 1, frozenCols: 0, colWidths: {}, rows: [[{ raw: "x" }], [{ raw: "2" }], [{ raw: "=A2*B!A1" }]] },
        { id: "s2", title: "B", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: [[{ raw: "5" }]] },
      ],
    }).doc;
    const r = await fetch(`${base}/api/docs/${doc.id}/export-xlsx?download=1`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await r.arrayBuffer()) as ExcelJS.Buffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["A", "B"]);
    expect(wb.getWorksheet("A")!.getCell("A3").value).toMatchObject({ formula: "A2*B!A1", result: 10 });
    const saved = await post(`/api/docs/${doc.id}/export-xlsx`, {});
    expect(saved.body).toMatchObject({ ok: true });
    expect(String(saved.body.filename)).toMatch(/\.xlsx$/);
  });

  it("enforces the project export policy: a non-owner member gets an ActionCard, never the file", async () => {
    const { srv, base, crud } = await boot();
    const doc = crud.createDoc({ title: "别人的表", kind: "sheet", sheets: [{ id: "s1", title: "A", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: [[{ raw: "secret" }]] }] }).doc;
    srv.store.mutate("p2p_doc_sync", (snap) => {
      snap.projects.push({
        id: "prj_noexport", name: "禁导出项目", memberFriendIds: ["friend_x"], createdAt: Date.now(),
        contentPolicy: { allowMemberDocEdit: true, allowMemberSheetWrite: true, allowMemberMiniAppWrite: true, allowMemberExport: false, allowExternalShare: true },
      } as never);
      const d = snap.docs.find((x) => x.id === doc.id)!;
      d.projectId = "prj_noexport";
      d.ownerId = "friend_x";
      d.ownerName = "Friend";
      d.ownerNodeId = "friendnode00000000000000000000000000000000000000000000000000000001";
      d.visibility = "shared";
      d.grants = [{ id: "g_me", targetKind: "friend", targetId: snap.me.id, targetName: snap.me.name, access: "read" }] as never;
    });
    const r = await fetch(`${base}/api/docs/${doc.id}/export-xlsx?download=1`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(r.status).not.toBe(403);
    expect(r.headers.get("content-type") ?? "").toMatch(/json/);
    const body = (await r.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: false, status: "confirmation_required" });
    expect(body.actionCard).toBeTruthy();
  });
});
