import { describe, expect, it } from "vitest";
import { classifyPreviewKind, isTarArchiveName } from "../previewKind";

describe("classifyPreviewKind", () => {
  it.each([
    ["photo.JPG", undefined, "image"],
    ["clip.mov", undefined, "video"],
    ["voice.m4a", undefined, "audio"],
    ["paper.pdf", undefined, "pdf"],
    ["brief.docx", undefined, "office"],
    ["deck.pptx", undefined, "office"],
    ["book.xlsx", undefined, "spreadsheet"],
    ["data.csv", undefined, "csv"],
    ["data.tsv", undefined, "csv"],
    ["config.json", undefined, "json"],
    ["server.log", undefined, "text"],
    ["main.ts", undefined, "text"],
    ["bundle.zip", undefined, "zip"],
    ["src.tar", undefined, "tar"],
    ["src.tar.gz", undefined, "tar"],
    ["src.tgz", undefined, "tar"],
    ["blob.bin", undefined, "binary"],
    ["noext", "text/plain", "text"],
    ["noext", "application/zip", "zip"],
    ["noext", "video/mp4", "video"],
  ] as const)("%s (%s) → %s", (name, mime, expected) => {
    expect(classifyPreviewKind(name, mime)).toBe(expected);
  });

  it("never classifies HTML or SVG as a renderable document (XSS boundary)", () => {
    expect(classifyPreviewKind("page.html")).toBe("text");
    expect(classifyPreviewKind("page.htm", "text/html")).toBe("text");
    expect(classifyPreviewKind("noext", "text/html")).toBe("text");
    // SVG is only ever shown through <img>, which never executes scripts.
    expect(classifyPreviewKind("logo.svg", "image/svg+xml")).toBe("image");
  });

  it("detects tar names", () => {
    expect(isTarArchiveName("a.tar.gz")).toBe(true);
    expect(isTarArchiveName("a.gz")).toBe(false);
  });
});
