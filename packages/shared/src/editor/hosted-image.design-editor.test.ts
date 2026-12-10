import { describe, expect, it } from "vitest";
import { hostedImageDocMime, hostedImageMimeOf } from "./hosted-image.ts";

/** Track 5 · Astra 6.2 final #3: the one hosted-image decision (editor + server revision route). */
const doc = (fileMime: string | null, fileName: string) => ({ kind: "file", fileAttachmentId: "att_1", ...(fileMime === null ? {} : { fileMime }), fileName });

describe("hostedImageMimeOf", () => {
  const cases: Array<[string | null, string, string | null]> = [
    [null, "photo.webp", "image/webp"],
    ["", "photo.WEBP", "image/webp"],
    ["IMAGE/WEBP", "photo.bin", "image/webp"],
    ["image/webp; charset=binary", "x", "image/webp"],
    ["application/octet-stream", "a.png", "image/png"],
    ["image/jpg", "a", "image/jpeg"],
    ["image/x-ms-bmp", "a", "image/bmp"],
    [null, "a.avif", "image/avif"],
    ["image/svg+xml", "logo.svg", null],
    ["IMAGE/SVG+XML", "logo.png", null],
    [null, "logo.svg", null],
    ["image/png", "logo.svg", null],
    [null, "logo.svgz", null],
    ["image/heic", "a.heic", null],
    ["image/tiff", "a.tif", null],
    ["text/plain", "a.png", null],
    [null, "noext", null],
    // Object.prototype keys are never formats: own whitelist keys only, never a throw
    [null, "photo.constructor", null],
    [null, "photo.__proto__", null],
    [null, "photo.hasOwnProperty", null],
    ["", "photo.toString", null],
    ["application/octet-stream", "photo.valueOf", null],
    ["constructor", "photo.webp", null],
    ["CONSTRUCTOR", "photo.webp", null],
    ["toString", "a.png", null],
    ["__proto__", "a.png", null],
    ["hasOwnProperty", "a.png", null],
  ];
  for (const [mime, name, want] of cases) {
    it(`${JSON.stringify(mime)} + ${name} → ${want}`, () => {
      expect(() => hostedImageMimeOf({ fileMime: mime, fileName: name })).not.toThrow();
      expect(hostedImageMimeOf({ fileMime: mime, fileName: name })).toBe(want);
    });
  }
  it("only file docs with an attachment", () => {
    expect(hostedImageDocMime(doc("image/png", "a.png"))).toBe("image/png");
    expect(hostedImageDocMime({ ...doc("image/png", "a.png"), kind: "design" })).toBeNull();
    expect(hostedImageDocMime({ ...doc("image/png", "a.png"), fileAttachmentId: null })).toBeNull();
  });
});
