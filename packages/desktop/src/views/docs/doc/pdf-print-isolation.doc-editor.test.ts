// @vitest-environment node
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM module of the Electron main process
import { isAllowedIsolatedPrintUrl, pdfPrintWebPreferences } from "../../../../electron/pdf-print-isolation.mjs";

/** Astra round 4 · #3: the Electron print window for template exports runs with JS off and a network fence. */
describe("Electron PDF print isolation", () => {
  it("isolated exports disable JavaScript; ordinary exports keep the previous preferences", () => {
    expect(pdfPrintWebPreferences(true)).toEqual({ sandbox: true, javascript: false, partition: expect.stringMatching(/^tp-pdf-print-/) });
    expect(pdfPrintWebPreferences(false)).toEqual({ sandbox: true });
  });

  it("network fence: only the print file itself, data:/blob: and local 3pace attachments", () => {
    const file = "file:///tmp/3pace-pdf-x/print.html";
    expect(isAllowedIsolatedPrintUrl(file, file)).toBe(true);
    expect(isAllowedIsolatedPrintUrl("data:image/png;base64,AA", file)).toBe(true);
    expect(isAllowedIsolatedPrintUrl("blob:file:///x", file)).toBe(true);
    expect(isAllowedIsolatedPrintUrl("http://127.0.0.1:19300/api/attachments/a/b.png", file)).toBe(true);
    expect(isAllowedIsolatedPrintUrl("http://127.0.0.1:19300/api/docs/x", file)).toBe(false);
    expect(isAllowedIsolatedPrintUrl("https://evil.example/x.png", file)).toBe(false);
    expect(isAllowedIsolatedPrintUrl("file:///etc/passwd", file)).toBe(false);
    expect(isAllowedIsolatedPrintUrl("http://127.0.0.1:15300/", file)).toBe(false);
  });
});
