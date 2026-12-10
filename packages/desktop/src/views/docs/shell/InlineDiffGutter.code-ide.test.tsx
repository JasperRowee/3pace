// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { diffLines } from "@3pace/shared";

vi.mock("../../../lib/docVaultApi", () => ({ docVaultApi: { decideHunk: vi.fn() } }));
const { InlineDiffGutter } = await import("./InlineDiffGutter.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const BEFORE = "a\nb\n";
const AFTER = "a\nB\n";
const review = {
  id: "rv", threadId: "t", docId: "d1", targetTitle: "Demo", kind: "code", botId: "b", botName: "Bot", summary: "",
  additions: 1, deletions: 1, beforeText: BEFORE, afterText: AFTER, status: "pending", createdAt: 1,
  hunks: diffLines(BEFORE, AFTER, "rv"),
} as never;

describe("code-ide shell InlineDiffGutter · no duplicate per-hunk review for code docs", () => {
  it("renders nothing for code docs: CodeInteractiveEditor reviews hunks inside CodeMirror", () => {
    act(() => root.render(<InlineDiffGutter reviews={[review]} docKind="code" />));
    expect(host.querySelector('section[aria-label="待审 AI 修改"]')).toBeNull();
  });

  it("still renders for kinds without an in-editor hunk review (doc / sheet)", () => {
    act(() => root.render(<InlineDiffGutter reviews={[review]} docKind="doc" />));
    expect(host.querySelector('section[aria-label="待审 AI 修改"]')).toBeTruthy();
    act(() => root.render(<InlineDiffGutter reviews={[review]} docKind="sheet" />));
    expect(host.querySelector('section[aria-label="待审 AI 修改"]')).toBeTruthy();
  });

  it("DocsWorkspaceView passes the active doc kind to the gutter", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = fs.readFileSync(path.join(here, "../../DocsWorkspaceView.tsx"), "utf8");
    const uses = src.match(/<InlineDiffGutter\b[^>]*\/>/g) ?? [];
    expect(uses.length).toBeGreaterThan(0);
    for (const use of uses) expect(use).toMatch(/docKind=\{activeDoc\.kind\}/);
  });

  it("DocsWorkspaceView hands the live head version to the code doc editor (Track 0 capsule base)", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = fs.readFileSync(path.join(here, "../../DocsWorkspaceView.tsx"), "utf8");
    expect(src).toMatch(/<CodeInteractiveEditor\b[^>]*headVersionId=\{headVersionId\}[^>]*\/>/);
  });
});
