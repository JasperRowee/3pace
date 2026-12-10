import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { renderHtmlToPdfFile, renderPdfTemplateAndSend, setPublishRaceHookForTests } from "./pdf-template-render.ts";

/**
 * Astra round 3 · Track 7 #2 — the exclusive publish is bound to the trusted data root and to the identity of the
 * directory that was validated, for the PDF and the HTML fallback alike:
 *  - an output directory reached through an out-of-root ancestor (symlinked component) is refused;
 *  - a directory replaced AFTER the final validation (between staging and link) is detected; nothing remains
 *    published inside the original directory, the replacement, or the outside target.
 */
const pdfArg = (args: string[]) => args.find((a) => a.startsWith("--print-to-pdf="))!.slice("--print-to-pdf=".length);
const writingExec = (body: string) => async (_b: string, args: string[]) => {
  fs.writeFileSync(pdfArg(args), body);
};
const files = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);

/** recorded export artifacts (the record is written before publish and rolled back when nothing was published) */
const registryEntries = (dataDir: string): Record<string, unknown> => {
  const f = path.join(dataDir, "export-artifacts.json");
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, "utf8")) as Record<string, unknown>) : {};
};

let tmp: string;
beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tp-publish-bound-")));
});
afterEach(() => {
  setPublishRaceHookForTests(null);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("renderHtmlToPdfFile · publish bound to the trusted root", () => {
  it("an out-of-root ancestor (symlinked component above a real directory) is refused; nothing written outside", async () => {
    const root = path.join(tmp, "root");
    const outside = path.join(tmp, "outside");
    fs.mkdirSync(root);
    fs.mkdirSync(path.join(outside, "attachments"), { recursive: true });
    fs.symlinkSync(outside, path.join(root, "link"), "dir");
    const dest = path.join(root, "link", "attachments", "x.pdf");
    const diags: string[] = [];
    const ok = await renderHtmlToPdfFile("<p>x</p>", dest, {
      chromePath: "/bin/chrome",
      exec: writingExec("%PDF-1.7 EVIL"),
      trustedRoot: root,
      onDiagnostic: (d) => diags.push(d.stage),
    });
    expect(ok).toBe(false);
    expect(diags).toContain("publish_refused");
    expect(files(path.join(outside, "attachments"))).toEqual([]);
  });

  it("directory replaced after the final validation: refused; nothing published in the old dir, the swap or outside", async () => {
    const root = path.join(tmp, "root");
    const att = path.join(root, "attachments");
    const moved = path.join(root, "attachments.moved");
    const outside = path.join(tmp, "outside");
    fs.mkdirSync(att, { recursive: true });
    fs.mkdirSync(outside);
    setPublishRaceHookForTests(() => {
      fs.renameSync(att, moved);
      fs.symlinkSync(outside, att, "dir");
    });
    const ok = await renderHtmlToPdfFile("<p>x</p>", path.join(att, "x.pdf"), {
      chromePath: "/bin/chrome",
      exec: writingExec("%PDF-1.7 RACE"),
      trustedRoot: root,
      onDiagnostic: () => {},
    });
    expect(ok).toBe(false);
    expect(files(outside)).toEqual([]);
    expect(files(moved)).toEqual([]);
  });
});

describe("render_pdf_template HTML fallback · same bound publish", () => {
  const POLICY = { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false };
  function setup() {
    const store = new ThreePaceStore(path.join(tmp, "data"));
    const ids = store.mutate("seed", (snap) => {
      const bot = { id: "bot_b", name: "b", ownerId: snap.me.id, dmThreadId: "th_dm_b", callPolicy: POLICY, skillIds: [], createdAt: 1 } as unknown as Bot;
      snap.bots.push(bot);
      snap.threads.push({ id: "th_dm_b", kind: "bot_dm", targetId: bot.id, title: "b", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "", lastMessageAt: 0 } as never);
      snap.messagesByThread.th_dm_b = [];
      const doc = { id: "doc_tpl_b", kind: "pdf_template", title: "t", ownerId: snap.me.id, grants: [], visibility: "private", createdAt: 1, updatedAt: 1, content: JSON.stringify({ mode: "custom_html", customHtml: "<h1>B</h1>" }) };
      snap.docs.unshift(doc as never);
      return { botId: bot.id, docId: doc.id };
    });
    return { store, ...ids };
  }

  it("attachments dir swapped while the HTML fallback publishes: refused, no artifact anywhere, nothing recorded or posted", async () => {
    const { store, botId, docId } = setup();
    const att = path.join(store.dataDir, "attachments");
    const moved = path.join(store.dataDir, "attachments.moved");
    const outside = path.join(tmp, "outside");
    fs.mkdirSync(outside);
    setPublishRaceHookForTests(() => {
      fs.renameSync(att, moved);
      fs.symlinkSync(outside, att, "dir");
    });
    const res = await renderPdfTemplateAndSend(store, { docId, botId, threadId: "th_dm_b", renderOptions: { chromePath: null } });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("PUBLISH_REFUSED");
    expect(files(outside)).toEqual([]);
    expect(files(moved).filter((f) => f.endsWith(".html") || f.includes(".partial"))).toEqual([]);
    expect(registryEntries(store.dataDir)).toEqual({});
    expect(store.getSnapshot().messagesByThread.th_dm_b ?? []).toHaveLength(0);
    store.close();
  });
});

describe("Astra round 4 · link bound to the validated directory object (swap AFTER the link)", () => {
  const swapAfterLink = (att: string, moved: string, outside: string) =>
    setPublishRaceHookForTests(() => {
      fs.renameSync(att, moved);
      fs.symlinkSync(outside, att, "dir");
    }, "after_link");

  it("PDF: directory replaced right after the link → refused; no residue in the original, the replacement or outside", async () => {
    const root = path.join(tmp, "root");
    const att = path.join(root, "attachments");
    const moved = path.join(root, "attachments.moved");
    const outside = path.join(tmp, "outside");
    fs.mkdirSync(att, { recursive: true });
    fs.mkdirSync(outside);
    swapAfterLink(att, moved, outside);
    const ok = await renderHtmlToPdfFile("<p>x</p>", path.join(att, "x.pdf"), {
      chromePath: "/bin/chrome",
      exec: writingExec("%PDF-1.7 RACE-AFTER"),
      trustedRoot: root,
      onDiagnostic: () => {},
    });
    expect(ok).toBe(false);
    expect(files(moved)).toEqual([]);
    expect(files(outside)).toEqual([]);
    expect(files(att)).toEqual([]);
  });

  it("HTML fallback: directory replaced right after the link → PUBLISH_REFUSED; no residue anywhere, nothing recorded", async () => {
    const store = new ThreePaceStore(path.join(tmp, "data4"));
    store.mutate("seed", (snap) => {
      snap.bots.push({ id: "bot_c", name: "c", ownerId: snap.me.id, dmThreadId: "th_dm_c", callPolicy: { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false }, skillIds: [], createdAt: 1 } as unknown as Bot);
      snap.threads.push({ id: "th_dm_c", kind: "bot_dm", targetId: "bot_c", title: "c", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "", lastMessageAt: 0 } as never);
      snap.messagesByThread.th_dm_c = [];
      snap.docs.unshift({ id: "doc_tpl_c", kind: "pdf_template", title: "t", ownerId: snap.me.id, grants: [], visibility: "private", createdAt: 1, updatedAt: 1, content: JSON.stringify({ mode: "custom_html", customHtml: "<h1>C</h1>" }) } as never);
    });
    const att = path.join(store.dataDir, "attachments");
    fs.mkdirSync(att, { recursive: true });
    const moved = path.join(store.dataDir, "attachments.moved");
    const outside = path.join(tmp, "outside");
    fs.mkdirSync(outside);
    swapAfterLink(att, moved, outside);
    const res = await renderPdfTemplateAndSend(store, { docId: "doc_tpl_c", botId: "bot_c", threadId: "th_dm_c", renderOptions: { chromePath: null } });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("PUBLISH_REFUSED");
    expect(files(moved).filter((f) => !f.startsWith("."))).toEqual([]);
    expect(files(outside)).toEqual([]);
    expect(registryEntries(store.dataDir)).toEqual({});
    expect(store.getSnapshot().messagesByThread.th_dm_c ?? []).toHaveLength(0);
    store.close();
  });
});
