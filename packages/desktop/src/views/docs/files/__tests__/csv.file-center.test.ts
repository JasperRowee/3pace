import { describe, expect, it } from "vitest";
import { CsvStreamParser, detectDelimiter } from "../csv";

describe("CsvStreamParser", () => {
  it("parses RFC 4180 quoting, escaped quotes and quoted newlines across chunk boundaries", () => {
    const p = new CsvStreamParser(",");
    const rows = [...p.push('name,note\n"Smith, J","He said ""hi""\nbye"\nlast,'), ...p.push("row\n"), ...p.flush()];
    expect(rows).toEqual([
      ["name", "note"],
      ["Smith, J", 'He said "hi"\nbye'],
      ["last", "row"],
    ]);
  });
  it("splits a quote across chunks", () => {
    const p = new CsvStreamParser(",");
    const rows = [...p.push('a,"x'), ...p.push('""y"\r\n'), ...p.flush()];
    expect(rows).toEqual([["a", 'x"y']]);
  });
  it("detects tab vs comma vs semicolon", () => {
    expect(detectDelimiter("a\tb\tc\n1\t2\t3")).toBe("\t");
    expect(detectDelimiter("a;b;c")).toBe(";");
    expect(detectDelimiter("a,b")).toBe(",");
  });
});
