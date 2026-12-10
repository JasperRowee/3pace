import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import type { Bot, SheetTab } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { activeXlsxImportTasks, importWorkbookXlsx } from "../runtime/sheet/xlsx-exceljs.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Astra REJECT round 2 · #5 server:
 *  - the WHOLE import (prescan + ExcelJS parse + worksheet conversion) runs in a terminable task: the timeout
 *    terminates it (nothing keeps burning CPU), and the server's event loop is never blocked meanwhile;
 *  - the post-write workbook cap of sheet_apply_ops is in UTF-8 bytes.
 */
let big: Buffer;
beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  if (!big) {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("大表");
    for (let r = 0; r < 60_000; r++) ws.addRow([`行${r}`, r, r * 2, `=B${r + 1}+C${r + 1}`, "备注文本"]);
    big = Buffer.from(await wb.xlsx.writeBuffer());
  }
}, 120_000);

describe("XLSX import · terminable task", () => {
  it("a timeout terminates the running import task and reports TIMEOUT", async () => {
    const started = Date.now();
    const out = await importWorkbookXlsx(big, { timeoutMs: 60 });
    expect(out).toMatchObject({ ok: false, code: "TIMEOUT" });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(activeXlsxImportTasks()).toBe(0);
  }, 30_000);

  it("the event loop keeps ticking while a large workbook is imported", async () => {
    let ticks = 0;
    let maxGap = 0;
    let last = Date.now();
    const iv = setInterval(() => {
      const now = Date.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
      ticks += 1;
    }, 10);
    const out = await importWorkbookXlsx(big, { timeoutMs: 60_000 });
    clearInterval(iv);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.sheets[0]!.rows.length).toBe(60_000);
    expect(ticks).toBeGreaterThan(3);
    // the parse + conversion run off the main thread: no long synchronous stall
    expect(maxGap).toBeLessThan(400);
    expect(activeXlsxImportTasks()).toBe(0);
  }, 120_000);
});

describe("sheet_apply_ops · workbook cap in UTF-8 bytes", () => {
  let dir: string;
  let store: ThreePaceStore;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-sheet-bytes-"));
    store = new ThreePaceStore(dir);
    store.mutate("bot", (snap) => {
      snap.bots.push({
        id: "bot_b", name: "b", ownerId: snap.me.id, dmThreadId: "th_b", busy: false, skillIds: [], createdAt: Date.now(),
        callPolicy: { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
      } as unknown as Bot);
    });
  });
  afterEach(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it("a Chinese workbook under 16M UTF-16 units but over 16 MB UTF-8 is refused, unchanged", () => {
    const cell = "汉".repeat(30_000);
    const rows = Array.from({ length: 190 }, () => [{ raw: cell }]); // 5.7M chars ≈ 17.1 MB UTF-8
    const sheets: SheetTab[] = [{ id: "s1", title: "S", frozenRows: 0, frozenCols: 0, colWidths: {}, rows }];
    const doc = handleAssetAndStudioMutations(store).createDoc({ title: "大", kind: "sheet", sheets }).doc;
    const head = store.vault?.getHead(doc.id)?.versionId ?? null;
    const res = invokeRegisteredTool(store, { tool: "sheet_apply_ops", botId: "bot_b", args: { docId: doc.id, baseVersionId: head, ops: [{ op: "set_cells", sheet: { id: "s1" }, range: "B1", values: [["x"]] }] } } as never);
    expect(res).toMatchObject({ ok: false, code: "LIMIT" });
    expect(store.getSnapshot().docs.find((d) => d.id === doc.id)!.sheets![0]!.rows[0]![1]).toBeUndefined();
  }, 60_000);
});
