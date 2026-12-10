import { describe, expect, it } from "vitest";
import { parseFontFamilies } from "./opentype-name.ts";

interface NameRec {
  platform: number;
  encoding: number;
  language: number;
  nameId: number;
  value: string;
}

function encode(rec: NameRec): Uint8Array {
  if (rec.platform === 1) return new Uint8Array([...rec.value].map((c) => c.charCodeAt(0) & 0xff));
  const out = new Uint8Array(rec.value.length * 2);
  for (let i = 0; i < rec.value.length; i++) {
    out[i * 2] = rec.value.charCodeAt(i) >> 8;
    out[i * 2 + 1] = rec.value.charCodeAt(i) & 0xff;
  }
  return out;
}

/** A minimal sfnt with only a `name` table. */
function sfnt(records: NameRec[], tag = 0x00010000): Uint8Array {
  const strings = records.map(encode);
  const nameHeader = 6 + records.length * 12;
  const nameLen = nameHeader + strings.reduce((a, s) => a + s.length, 0);
  const dirLen = 12 + 16;
  const buf = new Uint8Array(dirLen + nameLen);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, tag);
  dv.setUint16(4, 1);
  // table record
  buf.set([0x6e, 0x61, 0x6d, 0x65], 12); // "name"
  dv.setUint32(20, dirLen);
  dv.setUint32(24, nameLen);
  let p = dirLen;
  dv.setUint16(p, 0);
  dv.setUint16(p + 2, records.length);
  dv.setUint16(p + 4, nameHeader);
  let off = 0;
  records.forEach((r, i) => {
    const q = p + 6 + i * 12;
    dv.setUint16(q, r.platform);
    dv.setUint16(q + 2, r.encoding);
    dv.setUint16(q + 4, r.language);
    dv.setUint16(q + 6, r.nameId);
    dv.setUint16(q + 8, strings[i]!.length);
    dv.setUint16(q + 10, off);
    buf.set(strings[i]!, p + nameHeader + off);
    off += strings[i]!.length;
  });
  return buf;
}

function ttc(fonts: Uint8Array[]): Uint8Array {
  const head = 12 + fonts.length * 4;
  const total = head + fonts.reduce((a, f) => a + f.length, 0);
  const buf = new Uint8Array(total);
  const dv = new DataView(buf.buffer);
  buf.set([0x74, 0x74, 0x63, 0x66], 0); // ttcf
  dv.setUint32(4, 0x00010000);
  dv.setUint32(8, fonts.length);
  let off = head;
  fonts.forEach((f, i) => {
    dv.setUint32(12 + i * 4, off);
    // table offsets inside each font are absolute in a collection
    const copy = f.slice();
    const cdv = new DataView(copy.buffer);
    cdv.setUint32(20, cdv.getUint32(20) + off);
    buf.set(copy, off);
    off += f.length;
  });
  return buf;
}

describe("parseFontFamilies · OpenType name table", () => {
  it("reads the Windows English family name (ID 1)", () => {
    expect(parseFontFamilies(sfnt([{ platform: 3, encoding: 1, language: 0x409, nameId: 1, value: "Geist" }]))).toEqual(["Geist"]);
  });

  it("prefers the typographic family (ID 16) and English over other languages; Mac Roman works", () => {
    const f = sfnt([
      { platform: 3, encoding: 1, language: 0x804, nameId: 1, value: "苹方" },
      { platform: 3, encoding: 1, language: 0x409, nameId: 1, value: "PingFang SC Regular" },
      { platform: 3, encoding: 1, language: 0x409, nameId: 16, value: "PingFang SC" },
    ]);
    expect(parseFontFamilies(f)).toEqual(["PingFang SC"]);
    expect(parseFontFamilies(sfnt([{ platform: 1, encoding: 0, language: 0, nameId: 1, value: "Helvetica" }]))).toEqual(["Helvetica"]);
    expect(parseFontFamilies(sfnt([{ platform: 3, encoding: 1, language: 0x409, nameId: 1, value: "Source Han" }], 0x4f54544f))).toEqual(["Source Han"]); // OTTO
  });

  it("collections (.ttc) list every face's family once", () => {
    const a = sfnt([{ platform: 3, encoding: 1, language: 0x409, nameId: 1, value: "Avenir" }]);
    const b = sfnt([{ platform: 3, encoding: 1, language: 0x409, nameId: 1, value: "Avenir Next" }]);
    const c = sfnt([{ platform: 3, encoding: 1, language: 0x409, nameId: 1, value: "Avenir" }]);
    expect(parseFontFamilies(ttc([a, b, c]))).toEqual(["Avenir", "Avenir Next"]);
  });

  it("truncated, malformed or hostile buffers return [] and never read out of bounds", () => {
    const good = sfnt([{ platform: 3, encoding: 1, language: 0x409, nameId: 1, value: "Geist" }]);
    for (let cut = 0; cut < good.length; cut += 3) expect(parseFontFamilies(good.slice(0, cut))).toEqual(expect.any(Array));
    expect(parseFontFamilies(new Uint8Array(0))).toEqual([]);
    expect(parseFontFamilies(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toEqual([]);
    const hostile = good.slice();
    new DataView(hostile.buffer).setUint32(20, 0xfffffff0); // name table offset far outside
    expect(parseFontFamilies(hostile)).toEqual([]);
    const ttcBomb = new Uint8Array(16);
    ttcBomb.set([0x74, 0x74, 0x63, 0x66], 0);
    new DataView(ttcBomb.buffer).setUint32(8, 0xffffffff);
    expect(parseFontFamilies(ttcBomb)).toEqual([]);
    // control characters / markup in names are dropped
    expect(parseFontFamilies(sfnt([{ platform: 3, encoding: 1, language: 0x409, nameId: 1, value: 'Bad"<x>' }]))).toEqual([]);
  });
});
