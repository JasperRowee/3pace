import { hostedImageDocMime } from "@3pace/shared";
import { describe, expect, it } from "vitest";
import { editableImageOf } from "./imageModel.ts";

/**
 * Track 5 · Astra 6.2 final #3: the editor opens exactly the docs the server's `/image-revision` accepts — both go
 * through `hostedImageDocMime` (the server's `editableImageMime` is that function; see design-round7 server test).
 */
describe("image editor entry = shared hosted-image decision", () => {
  const docs = [
    [null, "photo.webp"],
    ["IMAGE/WEBP", "photo.webp"],
    ["image/svg+xml", "logo.svg"],
    ["image/png", "logo.svg"],
    [null, "logo.svg"],
    ["image/heic", "a.heic"],
    ["application/octet-stream", "a.gif"],
    ["image/jpg", "a.jpg"],
    [null, "photo.constructor"],
    [null, "photo.__proto__"],
    ["constructor", "photo.webp"],
    ["toString", "photo.png"],
  ].map(([fileMime, fileName]) => ({ kind: "file", fileAttachmentId: "att_x", ...(fileMime === null ? {} : { fileMime }), fileName: fileName as string, title: "t" }));
  for (const d of docs) {
    it(`${String(d.fileMime)} + ${d.fileName}`, () => {
      expect(editableImageOf(d)?.mime ?? null).toBe(hostedImageDocMime(d));
    });
  }
  it("no fileMime .webp and IMAGE/WEBP open as WebP; SVG never opens", () => {
    expect(editableImageOf(docs[0]!)?.mime).toBe("image/webp");
    expect(editableImageOf(docs[1]!)?.mime).toBe("image/webp");
    expect(editableImageOf(docs[2]!)).toBeNull();
    expect(editableImageOf(docs[3]!)).toBeNull();
  });
  it("Object.prototype keys never open the editor and never throw", () => {
    for (const d of docs.slice(8)) {
      expect(() => editableImageOf(d)).not.toThrow();
      expect(editableImageOf(d)).toBeNull();
    }
  });
});
