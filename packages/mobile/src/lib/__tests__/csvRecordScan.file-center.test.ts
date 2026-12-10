import { describe, expect, it } from "vitest";
import { parseCsvPreview } from "../../screens/MobileFilePreviewSheet.tsx";
import { CSV_SCAN_START, scanCsvPage } from "../csvRecordScan.ts";

/** Record starts according to parseCsvPreview itself (independent reference), as char offsets > 0. */
function referenceStarts(text: string): number[] {
  const count = (q: number) => {
    const p = parseCsvPreview(text.slice(0, q), false);
    return (p.header.length ? 1 : 0) + p.rows.length;
  };
  const out: number[] = [];
  for (let q = 1; q < text.length; q += 1) {
    if (count(q) > count(q - 1)) out.push(text[q - 1] === "\r" && text[q] === "\n" ? q + 1 : q);
  }
  return [...new Set(out)].filter((q) => q < text.length);
}

describe("scanCsvPage · logical record starts with state carried across a page split", () => {
  const text = 'h1,h2\r\n1,"a\r\nb ""x""\n2,fake"\r\n"",""""\n3,"q""\r\n"\r4,z\n5,"",w';
  const ref = referenceStarts(text);
  it("finds the same first record start in the second page for every split position", () => {
    expect(ref.length).toBeGreaterThan(3);
    for (let p = 1; p < text.length; p += 1) {
      const a = scanCsvPage(text.slice(0, p), ",", CSV_SCAN_START);
      const b = scanCsvPage(text.slice(p), ",", a.state);
      const want = ref.find((q) => q >= p);
      expect(b.firstRecordStart, `split at ${p}`).toBe(want === undefined ? -1 : want - p);
    }
  });
});
