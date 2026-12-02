import fs from "node:fs";
import path from "node:path";
import type { SheetCell, SheetTab } from "@3pace/shared";

function cell(raw: string, opts: Partial<Omit<SheetCell, "raw">> = {}): SheetCell {
  return { raw, ...opts };
}

export function buildVaSheetTabs(centeredWithFormulas: boolean): SheetTab[] {
  const align = centeredWithFormulas ? ("center" as const) : ("left" as const);
  const rows: SheetCell[][] = [
    [
      cell("渠道编号", { align: "center", bold: true, tone: "subtle" }),
      cell("VA 收款通道", { align: "center", bold: true, tone: "subtle" }),
      cell("结算币种", { align: "center", bold: true, tone: "subtle" }),
      cell("入金总额 (USD)", { align: "center", bold: true, tone: "subtle" }),
      cell("笔数", { align: "center", bold: true, tone: "subtle" }),
      cell("通道成本 (USD)", { align: "center", bold: true, tone: "subtle" }),
      cell("清算净利 (USD)", { align: "center", bold: true, tone: "subtle" }),
      cell("净利率", { align: "center", bold: true, tone: "subtle" }),
    ],
    [
      cell("SG-DBS-01", { align }),
      cell("星展企银 FAST", { align }),
      cell("SGD -> USD", { align }),
      cell("48200", { align, format: "currency_usd" }),
      cell("142", { align, format: "number" }),
      cell("385.6", { align, format: "currency_usd" }),
      cell(centeredWithFormulas ? "=D2-F2" : "47814.4", { align, format: "currency_usd", bold: centeredWithFormulas }),
      cell(centeredWithFormulas ? "=G2/D2" : "0.992", { align, format: "percent" }),
    ],
    [
      cell("SG-OCBC-02", { align }),
      cell("华侨银行 PayNow", { align }),
      cell("SGD -> USD", { align }),
      cell("36950", { align, format: "currency_usd" }),
      cell("98", { align, format: "number" }),
      cell("295.6", { align, format: "currency_usd" }),
      cell(centeredWithFormulas ? "=D3-F3" : "36654.4", { align, format: "currency_usd", bold: centeredWithFormulas }),
      cell(centeredWithFormulas ? "=G3/D3" : "0.992", { align, format: "percent" }),
    ],
    [
      cell("ID-BCA-01", { align }),
      cell("印尼中亚银行 VA", { align }),
      cell("IDR -> USD", { align }),
      cell("27800", { align, format: "currency_usd" }),
      cell("215", { align, format: "number" }),
      cell("417", { align, format: "currency_usd" }),
      cell(centeredWithFormulas ? "=D4-F4" : "27383", { align, format: "currency_usd", bold: centeredWithFormulas }),
      cell(centeredWithFormulas ? "=G4/D4" : "0.985", { align, format: "percent" }),
    ],
    [
      cell("HK-FPS-03", { align }),
      cell("香港转数快企业户", { align }),
      cell("HKD -> USD", { align }),
      cell("15500", { align, format: "currency_usd" }),
      cell("46", { align, format: "number" }),
      cell("124", { align, format: "currency_usd" }),
      cell(centeredWithFormulas ? "=D5-F5" : "15376", { align, format: "currency_usd", bold: centeredWithFormulas }),
      cell(centeredWithFormulas ? "=G5/D5" : "0.992", { align, format: "percent" }),
    ],
    [
      cell("TOTAL", { align: "center", bold: true, tone: "muted" }),
      cell("11月月度汇总", { align: "center", bold: true, tone: "muted" }),
      cell("USD 口径", { align: "center", bold: true, tone: "muted" }),
      cell(centeredWithFormulas ? "=SUM(D2:D5)" : "128450", { align: "center", bold: true, format: "currency_usd" }),
      cell(centeredWithFormulas ? "=SUM(E2:E5)" : "501", { align: "center", bold: true, format: "number" }),
      cell(centeredWithFormulas ? "=SUM(F2:F5)" : "1222.2", { align: "center", bold: true, format: "currency_usd" }),
      cell(centeredWithFormulas ? "=SUM(G2:G5)" : "127227.8", { align: "center", bold: true, format: "currency_usd" }),
      cell(centeredWithFormulas ? "=G6/D6" : "0.9905", { align: "center", bold: true, format: "percent" }),
    ],
  ];

  return [
    {
      id: "tab_va_nov",
      title: "11月清算台账",
      frozenRows: 1,
      frozenCols: 1,
      colWidths: { 0: 124, 1: 156, 2: 112, 3: 140, 4: 88, 5: 136, 6: 144, 7: 100 },
      rows,
    },
  ];
}

export function serializeSheetSummary(tabs: SheetTab[]): string {
  const first = tabs[0];
  if (!first) return "";
  return first.rows.map((r) => r.map((c) => `${c.raw}[${c.align ?? "left"}]`).join(" | ")).join("\n");
}

export function ensureSeedCodeSandboxFile(dataDir: string): {
  filePath: string;
  beforeText: string;
  afterText: string;
} {
  const sandboxDir = path.join(dataDir, "sandbox");
  fs.mkdirSync(sandboxDir, { recursive: true });
  const filePath = path.join(sandboxDir, "settlement-guard.ts");
  const beforeText = "export function canWriteSettlement(amountUsd: number): boolean {\n  return amountUsd > 0;\n}\n";
  const afterText =
    "export function canWriteSettlement(amountUsd: number, confirmedByCard: boolean): boolean {\n  if (!confirmedByCard) return false;\n  return amountUsd > 0 && amountUsd <= 250_000;\n}\n";
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, afterText, "utf8");
  }
  return { filePath, beforeText, afterText };
}
