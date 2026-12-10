/**
 * Track 2 · terminable XLSX import task (worker thread). Runs the whole untrusted import — prescan, ExcelJS parse
 * and worksheet conversion — off the server's event loop; the parent terminates it on timeout.
 */
import { parentPort, workerData } from "node:worker_threads";
import { importWorkbookXlsxInProcess } from "./xlsx-exceljs.ts";

// handshake: every import above loaded — from here on a failure is about the workbook, not the worker
parentPort?.postMessage({ ready: true });
const { bytes } = workerData as { bytes: Uint8Array };
importWorkbookXlsxInProcess(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)).then(
  (r) => parentPort?.postMessage(r),
  (err: unknown) => parentPort?.postMessage({ ok: false, code: "BAD_FILE", message: `无法解析 .xlsx：${err instanceof Error ? err.message.slice(0, 200) : String(err)}` }),
);
