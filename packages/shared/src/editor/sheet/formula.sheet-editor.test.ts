import { describe, expect, it } from "vitest";
import type { SheetTab } from "../../models.ts";
import { createSheetEngine } from "./engine.ts";
import { SheetError } from "./values.ts";

function tab(id: string, title: string, grid: string[][]): SheetTab {
  return { id, title, frozenRows: 0, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))) };
}
/** evaluate a formula placed in an empty cell far away from the data */
function calc(formula: string, grid: string[][] = [], extra: SheetTab[] = []): unknown {
  const t = tab("s1", "Sheet1", grid);
  const engine = createSheetEngine([t, ...extra]);
  engine.setCell("s1", 99, 25, formula);
  const v = engine.getValue("s1", 99, 25);
  return v instanceof SheetError ? v.code : v;
}

const DATA = [
  ["名称", "数量", "单价", "地区"],
  ["苹果", "10", "3.5", "华东"],
  ["香蕉", "20", "2", "华南"],
  ["橙子", "5", "4", "华东"],
  ["葡萄", "8", "10", "华北"],
];

describe("parser & operators", () => {
  it.each([
    ["=1+2*3", 7],
    ["=(1+2)*3", 9],
    ["=2^3^2", 64], // Excel is left-associative: (2^3)^2
    ["=-2^2", 4], // unary minus binds tighter than ^ in Excel
    ["=10%", 0.1],
    ["=50%*200", 100],
    ['="a"&"b"&1', "ab1"],
    ['="say ""hi"""', 'say "hi"'],
    ["=1=1", true],
    ["=1<>1", false],
    ['="b">"a"', true],
    ["=3>=3", true],
    ["=TRUE+1", 2],
    ["=1/0", "#DIV/0!"],
    ["=NOPE(1)", "#NAME?"],
    ["=1+", "#ERROR!"],
    ['=1+"x"', "#VALUE!"],
    ["=sum(1,2)", 3],
  ])("%s → %s", (f, want) => {
    expect(calc(f)).toEqual(want);
  });

  it("reads references, absolute refs and ranges; empty cells are 0 / empty", () => {
    expect(calc("=B2*C2", DATA)).toBe(35);
    expect(calc("=$B$2+B3", DATA)).toBe(30);
    expect(calc("=SUM(B2:B5)", DATA)).toBe(43);
    expect(calc("=Z1+1", DATA)).toBe(1);
    expect(calc('=Z1&"x"', DATA)).toBe("x");
  });

  it("resolves cross-sheet references, quoted names included", () => {
    const other = tab("s2", "销售 Q1", [["1", "2"], ["3", "4"]]);
    const plain = tab("s3", "Data", [["100"]]);
    expect(calc("='销售 Q1'!A1+'销售 Q1'!B2", DATA, [other, plain])).toBe(5);
    expect(calc("=SUM('销售 Q1'!A1:B2)*Data!A1", DATA, [other, plain])).toBe(1000);
    expect(calc("=Missing!A1", DATA, [other])).toBe("#REF!");
  });

  it("rejects external workbook references", () => {
    expect(calc("=[Book.xlsx]Sheet1!A1", DATA)).toBe("#REF!");
  });
});

describe("functions (Excel golden values)", () => {
  it.each([
    // aggregate / math
    ["=SUM(B2:B5,1)", 44],
    ["=AVERAGE(B2:B5)", 10.75],
    ["=COUNT(A1:D5)", 8],
    ["=COUNTA(A1:A5)", 5],
    ["=COUNTBLANK(A1:A7)", 2],
    ["=MIN(C2:C5)", 2],
    ["=MAX(C2:C5)", 10],
    ["=ROUND(2.345,2)", 2.35],
    ["=ROUND(-2.5,0)", -3],
    ["=ROUNDUP(2.341,2)", 2.35],
    ["=ROUNDDOWN(2.349,2)", 2.34],
    ["=INT(-2.5)", -3],
    ["=MOD(-3,2)", 1],
    ["=ABS(-4)", 4],
    ["=POWER(2,10)", 1024],
    ["=SQRT(16)", 4],
    ["=SQRT(-1)", "#NUM!"],
    ["=SUMPRODUCT(B2:B5,C2:C5)", 175],
    // conditional aggregates
    ['=SUMIF(D2:D5,"华东",B2:B5)', 15],
    ['=SUMIF(B2:B5,">=10")', 30],
    ['=SUMIFS(B2:B5,D2:D5,"华*",C2:C5,"<5")', 35],
    ['=COUNTIF(D2:D5,"华东")', 2],
    ['=COUNTIF(B2:B5,">8")', 2],
    ['=COUNTIF(A2:A5,"?蕉")', 1],
    ['=COUNTIFS(D2:D5,"华东",B2:B5,">5")', 1],
    ['=AVERAGEIF(D2:D5,"华东",C2:C5)', 3.75],
    ['=AVERAGEIFS(B2:B5,D2:D5,"<>华东")', 14],
    ['=MAXIFS(B2:B5,D2:D5,"华东")', 10],
    ['=MINIFS(B2:B5,D2:D5,"华东")', 5],
    // statistics
    ["=MEDIAN(B2:B5)", 9],
    ["=STDEV.S(1,2,3,4)", 1.2909944487358056],
    ["=STDEV.P(1,2,3,4)", 1.118033988749895],
    ["=VAR.S(1,2,3,4)", 1.6666666666666667],
    ["=VAR.P(1,2,3,4)", 1.25],
    ["=LARGE(B2:B5,2)", 10],
    ["=SMALL(B2:B5,1)", 5],
    ["=RANK.EQ(10,B2:B5)", 2],
    ["=RANK.EQ(10,B2:B5,1)", 3],
    ["=PERCENTILE.INC(B2:B5,0.5)", 9],
    ["=PERCENTILE.INC(B2:B5,0.25)", 7.25],
    // finance
    ["=ROUND(PMT(0.05/12,360,300000),2)", -1610.46],
    ["=ROUND(PV(0.08/12,240,-500),2)", 59777.15],
    ["=ROUND(FV(0.06/12,120,-100),2)", 16387.93],
    ["=ROUND(NPV(0.1,-10000,3000,4200,6800),2)", 1188.44],
    ["=ROUND(IRR({-70000,12000,15000,18000,21000,26000}),6)", 0.086631],
    ["=ROUND(RATE(48,-200,8000),6)", 0.007701],
    ["=IRR({1,2,3})", "#NUM!"],
    // lookup
    ['=VLOOKUP("橙子",A1:D5,2,FALSE)', 5],
    ['=VLOOKUP("西瓜",A1:D5,2,FALSE)', "#N/A"],
    ["=VLOOKUP(15,{0,\"低\";10,\"中\";20,\"高\"},2)", "中"],
    ["=VLOOKUP(15,{0,\"低\";10,\"中\";20,\"高\"},2,TRUE)", "中"],
    ['=VLOOKUP("苹果",A1:D5,9,FALSE)', "#REF!"],
    ['=HLOOKUP("单价",A1:D5,3,FALSE)', 2],
    ['=XLOOKUP("葡萄",A2:A5,C2:C5)', 10],
    ['=XLOOKUP("西瓜",A2:A5,C2:C5,"无")', "无"],
    ['=XLOOKUP("西瓜",A2:A5,C2:C5)', "#N/A"],
    ["=XLOOKUP(7,B2:B5,A2:A5,,-1)", "橙子"], // exact or next smaller
    ["=XLOOKUP(7,B2:B5,A2:A5,,1)", "葡萄"], // exact or next larger
    ['=XLOOKUP("香*",A2:A5,B2:B5,,2)', 20], // wildcard
    ['=XLOOKUP("华东",D2:D5,A2:A5,,0,-1)', "橙子"], // search last-to-first
    ['=INDEX(A1:D5,3,1)', "香蕉"],
    ['=INDEX(B2:B5,MATCH("葡萄",A2:A5,0))', 8],
    ['=MATCH("橙子",A2:A5,0)', 3],
    ["=MATCH(15,{0,10,20},1)", 2],
    ["=MATCH(15,{30,20,10},-1)", 2],
    ['=XMATCH("香蕉",A2:A5)', 2],
    ['=CHOOSE(2,"a","b","c")', "b"],
    ["=SUM(OFFSET(B2,1,0,2,1))", 25],
    // logic
    ['=IF(B2>5,"多","少")', "多"],
    ['=IFS(B2>50,"A",B2>5,"B",TRUE,"C")', "B"],
    ["=IFERROR(1/0,-1)", -1],
    ['=IFNA(VLOOKUP("x",A1:B5,2,FALSE),"none")', "none"],
    ["=AND(TRUE,1>0)", true],
    ["=OR(FALSE,0)", false],
    ["=NOT(FALSE)", true],
    ['=SWITCH(2,1,"一",2,"二","其他")', "二"],
    ['=SWITCH(9,1,"一","其他")', "其他"],
    // text
    ['=CONCAT(A2,"-",B2)', "苹果-10"],
    ['=TEXTJOIN("、",TRUE,A2:A5)', "苹果、香蕉、橙子、葡萄"],
    ['=LEFT("hello",2)', "he"],
    ['=RIGHT("hello",3)', "llo"],
    ['=MID("hello",2,3)', "ell"],
    ['=LEN("你好")', 2],
    ['=TRIM("  a   b ")', "a b"],
    ['=UPPER("ab")', "AB"],
    ['=LOWER("AB")', "ab"],
    ['=SUBSTITUTE("a-b-c","-","+")', "a+b+c"],
    ['=FIND("b","abcb")', 2],
    ['=SEARCH("B","abcb")', 2],
    ['=FIND("x","abc")', "#VALUE!"],
    ['=TEXT(1234.567,"#,##0.00")', "1,234.57"],
    ['=TEXT(0.256,"0.0%")', "25.6%"],
    ['=TEXT(DATE(2026,3,9),"yyyy-mm-dd")', "2026-03-09"],
    // dates (1900 system serials)
    ["=DATE(2026,1,31)", 46053],
    ["=YEAR(46053)", 2026],
    ["=MONTH(46053)", 1],
    ["=DAY(46053)", 31],
    ["=EOMONTH(DATE(2026,1,15),1)", 46081],
    ['=DATEDIF(DATE(2020,5,10),DATE(2026,3,9),"Y")', 5],
    ['=DATEDIF(DATE(2026,1,10),DATE(2026,3,9),"M")', 1],
    ['=DATEDIF(DATE(2026,1,10),DATE(2026,3,9),"D")', 58],
    ["=NETWORKDAYS(DATE(2026,3,2),DATE(2026,3,13))", 10],
  ])("%s → %s", (f, want) => {
    const got = calc(f, DATA);
    if (typeof want === "number" && typeof got === "number") expect(got).toBeCloseTo(want, 6);
    else expect(got).toEqual(want);
  });

  it("volatile TODAY / NOW return serials near the current date", () => {
    const today = calc("=TODAY()") as number;
    const now = calc("=NOW()") as number;
    expect(Number.isInteger(today)).toBe(true);
    expect(now).toBeGreaterThanOrEqual(today);
    expect(now - today).toBeLessThan(1);
  });
});
