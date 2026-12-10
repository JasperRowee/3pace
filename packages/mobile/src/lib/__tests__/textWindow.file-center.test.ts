import { describe, expect, it } from "vitest";
import { appendWindowPage, decodeAlignedPage, prependWindowPage, windowText, type TextWindow } from "../textWindow.ts";

/** Astra closing #5 — big text / CSV on mobile: a fixed-memory sliding window over UTF-8-aligned pages. */
const enc = (s: string) => new TextEncoder().encode(s);

describe("decodeAlignedPage", () => {
  it("never splits a multi-byte character: the tail is held back, a leading continuation is skipped", () => {
    const bytes = enc("ab中文"); // 2 + 3 + 3 bytes
    const head = decodeAlignedPage(bytes.subarray(0, 5), 0, false); // "ab" + 3/3 of 中
    expect(head).toEqual({ start: 0, end: 5, text: "ab中" });
    const cut = decodeAlignedPage(bytes.subarray(0, 6), 0, false); // 1/3 of 文 held back
    expect(cut).toEqual({ start: 0, end: 5, text: "ab中" });
    const mid = decodeAlignedPage(bytes.subarray(3, 8), 3, true); // starts inside 中
    expect(mid).toEqual({ start: 5, end: 8, text: "文" });
  });
});

describe("sliding window", () => {
  const page = (start: number, text: string) => ({ start, end: start + enc(text).length, text });

  it("keeps at most `cap` bytes: reading forward drops the oldest pages, reading backward drops the newest", () => {
    let w: TextWindow = { pages: [page(0, "aaaa")], eof: false };
    w = appendWindowPage(w, page(4, "bbbb"), false, 8);
    w = appendWindowPage(w, page(8, "cccc"), false, 8);
    expect(w.pages.map((p) => p.text)).toEqual(["bbbb", "cccc"]);
    expect(windowText(w)).toBe("bbbbcccc");
    w = appendWindowPage(w, page(12, "dd"), true, 8);
    expect(w).toMatchObject({ eof: true });
    expect(w.pages[0]!.start).toBe(8);
    w = prependWindowPage(w, page(4, "bbbb"), 8);
    expect(w.pages.map((p) => p.text)).toEqual(["bbbb", "cccc"]);
    expect(w.eof).toBe(false); // the dropped tail can be read again
  });
});
