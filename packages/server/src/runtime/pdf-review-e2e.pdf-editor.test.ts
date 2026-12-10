import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, DocItem, ReviewDiffItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Astra rework #4 · Track 0 end-to-end for PDF surfaces:
 *   AI write (doc_edit tool) → one INDEPENDENT review hunk per annotation id / per template field path →
 *   Vault decision over HTTP (/api/reviews/:id/hunks/:hunkId) → doc content stays valid JSON with exactly that
 *   item reverted / kept. Plus: the PDF Q&A message keeps its full EditorSelectionCapsule on the server.
 */
const BOT = "bot_pdf_review";
let srv: RunningThreePaceServer;
let dataDir: string;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-pdf-review-e2e-"));
  srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir });
  srv.store.mutate("bot_policy", (snap) => {
    snap.bots.push({
      id: BOT,
      name: "审阅 Bot",
      ownerId: snap.me.id,
      dmThreadId: `th_dm_${BOT}`,
      busy: false,
      skillIds: [],
      callPolicy: {
        allowedCallers: ["*"],
        allowChatAndRead: true,
        allowDocAndSheetWrite: true,
        allowShellExecution: false,
        allowMiniAppWrite: false,
        allowBrowserControl: false,
        exposeOwnerPrivateMemoryInGroups: false,
      },
      createdAt: Date.now(),
    } as unknown as Bot);
  });
});
afterEach(async () => {
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function addDoc(d: Partial<DocItem> & { id: string; kind: DocItem["kind"]; content: string }): DocItem {
  return srv.store.mutate("test_seed", (snap) => {
    const doc = { title: d.id, ownerId: snap.me.id, createdAt: 1, updatedAt: 1, grants: [], visibility: "private", ...d } as DocItem;
    snap.docs.unshift(doc);
    return doc;
  });
}
function aiWrite(docId: string, content: string): ReviewDiffItem {
  const r = invokeRegisteredTool(srv.store, { tool: "doc_edit", botId: BOT, threadId: `th_dm_${BOT}`, args: { docId, content, summary: "AI 调整" } });
  expect(r).toMatchObject({ ok: true, status: "executed" });
  return (r.data as { reviewDiff: ReviewDiffItem }).reviewDiff;
}
async function decide(review: ReviewDiffItem, hunkId: string, decision: "accept" | "reject") {
  const res = await fetch(`${srv.baseUrl}/api/reviews/${review.id}/hunks/${encodeURIComponent(hunkId)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ decision }),
  });
  return { status: res.status, body: (await res.json()) as { ok: boolean; review?: ReviewDiffItem; code?: string } };
}
const docNow = (id: string) => srv.store.getSnapshot().docs.find((d) => d.id === id)!;

/* --------------------------------------------------------------- annotations --------------------------------------------------------------- */

const ann = (id: string, page: number, extra: Record<string, unknown> = {}) => ({
  id,
  page,
  type: "highlight",
  rects: [[72, 700, 200, 712]],
  tone: "neutral",
  author: "我",
  createdAt: 1,
  ...extra,
});
const annDoc = (items: unknown[]) => ['{"v":1,"kind":"pdf-annotations","items":[', ...items.map((a) => `${JSON.stringify(a)},`), "null]}"].join("\n");
const itemsOf = (content: string) => (JSON.parse(content) as { items: ({ id: string } | null)[] }).items.filter(Boolean) as Array<Record<string, unknown>>;

describe("AI write on PDF annotations → one hunk per annotation id → Vault decisions", () => {
  it("two ADJACENT changed annotations plus an added one become three independent hunks", async () => {
    const before = annDoc([ann("ann_a", 1), ann("ann_b", 1), ann("ann_keep", 2)]);
    const doc = addDoc({ id: "doc_pdf_rev", kind: "pdf", content: before, pdfUrl: "/api/attachments/att_x/a.pdf" });
    const after = annDoc([ann("ann_a", 1, { note: "AI：金额有误" }), ann("ann_b", 1, { tone: "danger" }), ann("ann_keep", 2), ann("ann_c", 3, { note: "AI 新增" })]);
    const review = aiWrite(doc.id, after);

    expect(review.hunks).toHaveLength(3);
    const idsPerHunk = review.hunks!.map((h) => [...`${h.before}\n${h.after}`.matchAll(/"id":"(ann_[a-z]+)"/g)].map((m) => m[1]));
    expect(idsPerHunk.map((ids) => [...new Set(ids)])).toEqual([["ann_a"], ["ann_b"], ["ann_c"]]);
    expect(review.baseVersionId).toBeTruthy();
    expect(review.afterVersionId).toBeTruthy();

    // reject only B → B back to its original, A's change and C stay
    const hB = review.hunks!.find((h) => h.after.includes('"ann_b"'))!;
    const r1 = await decide(review, hB.id, "reject");
    expect(r1.status).toBe(200);
    let items = itemsOf(docNow(doc.id).content);
    expect(items.find((a) => a.id === "ann_b")).not.toHaveProperty("tone", "danger");
    expect(items.find((a) => a.id === "ann_a")).toHaveProperty("note", "AI：金额有误");
    expect(items.map((a) => a.id)).toEqual(["ann_a", "ann_b", "ann_keep", "ann_c"]);

    // accept A, reject C (the addition) → C removed, JSON still valid
    const hA = review.hunks!.find((h) => h.after.includes('"ann_a"'))!;
    const hC = review.hunks!.find((h) => h.after.includes('"ann_c"'))!;
    expect((await decide(review, hA.id, "accept")).status).toBe(200);
    const r3 = await decide(review, hC.id, "reject");
    expect(r3.status).toBe(200);
    expect(r3.body.review?.status).toBe("partial");
    items = itemsOf(docNow(doc.id).content);
    expect(items.map((a) => a.id)).toEqual(["ann_a", "ann_b", "ann_keep"]);
    expect(r3.body.review?.hunks?.map((h) => h.status)).toEqual(["accepted", "rejected", "rejected"]);
  });

  it("a deleted annotation next to a changed one: rejecting the delete restores it in place", async () => {
    const doc = addDoc({ id: "doc_pdf_del", kind: "pdf", content: annDoc([ann("ann_a", 1), ann("ann_b", 1), ann("ann_z", 4)]) });
    const review = aiWrite(doc.id, annDoc([ann("ann_b", 1, { note: "改" }), ann("ann_z", 4)]));
    expect(review.hunks).toHaveLength(2);
    const del = review.hunks!.find((h) => h.before.includes('"ann_a"') && !h.after)!;
    const chg = review.hunks!.find((h) => h.after.includes('"ann_b"'))!;
    expect((await decide(review, chg.id, "reject")).status).toBe(200);
    expect((await decide(review, del.id, "reject")).status).toBe(200);
    expect(docNow(doc.id).content).toBe(annDoc([ann("ann_a", 1), ann("ann_b", 1), ann("ann_z", 4)]));
  });

  it("a human edit after the AI write makes decisions stale (409 DIFF_STALE), nothing is written", async () => {
    const doc = addDoc({ id: "doc_pdf_stale", kind: "pdf", content: annDoc([ann("ann_a", 1)]) });
    const review = aiWrite(doc.id, annDoc([ann("ann_a", 1, { note: "AI" })]));
    srv.store.mutate("human_edit", (snap) => {
      snap.docs.find((d) => d.id === doc.id)!.content = annDoc([ann("ann_a", 1, { note: "人工" })]);
    });
    const r = await decide(review, review.hunks![0]!.id, "reject");
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("DIFF_STALE");
    expect(itemsOf(docNow(doc.id).content)[0]).toHaveProperty("note", "人工");
  });
});

/* ------------------------------------------------------------- template fields ------------------------------------------------------------- */

describe("AI write on a pdf_template → one hunk per field path → Vault decisions", () => {
  const tpl = (vars: Record<string, string>, docTitle: string) =>
    JSON.stringify({ version: 1, mode: "custom_html", customHtml: "<h1>{{客户}}</h1><p>{{金额}}</p>", preset: "invoice", docTitle, layout: { v: 1, marginsMm: { top: 0, right: 0, bottom: 0, left: 0 }, variables: vars } });

  it("adjacent variable changes + a title change are independent; rejecting one restores just that field", async () => {
    const doc = addDoc({ id: "doc_tpl_rev", kind: "pdf_template", content: tpl({ 客户: "ACME", 金额: "100" }, "报价单") });
    const review = aiWrite(doc.id, tpl({ 客户: "Beta 有限公司", 金额: "200" }, "正式报价单"));
    expect(review.hunks).toHaveLength(3);
    const paths = review.hunks!.map((h) => (h.anchor.kind === "text" ? h.after : "")).map((t) => /"([^"]+)":/.exec(t)?.[1]);
    expect(paths.sort()).toEqual(["docTitle", "客户", "金额"].sort());

    const h金额 = review.hunks!.find((h) => h.after.includes('"金额"'))!;
    expect((await decide(review, h金额.id, "reject")).status).toBe(200);
    const now = JSON.parse(docNow(doc.id).content) as { docTitle: string; layout: { variables: Record<string, string> } };
    expect(now.layout.variables).toEqual({ 客户: "Beta 有限公司", 金额: "100" });
    expect(now.docTitle).toBe("正式报价单");

    const hTitle = review.hunks!.find((h) => h.after.includes('"docTitle"'))!;
    const r = await decide(review, hTitle.id, "reject");
    expect(r.status).toBe(200);
    expect(JSON.parse(docNow(doc.id).content)).toMatchObject({ docTitle: "报价单", layout: { variables: { 客户: "Beta 有限公司", 金额: "100" } } });
  });
});

/* ------------------------------------------------------------------ capsule ------------------------------------------------------------------ */

describe("PDF Q&A message keeps the full EditorSelectionCapsule on the server", () => {
  it("stores page anchor + baseVersionId; drops malformed capsules", async () => {
    const doc = addDoc({ id: "doc_pdf_ask", kind: "pdf", content: "" });
    const capsule = {
      v: 1,
      editorKind: "file",
      targetId: doc.id,
      source: "doc",
      title: "合同",
      baseVersionId: "ver_123",
      anchor: { kind: "file", relativePath: "合同.pdf#page=2-3", lineStart: 2, lineEnd: 3 },
      excerpt: "[P2]\n第2页",
      label: "P2–3",
    };
    const threadId = `th_dm_${BOT}`;
    srv.store.mutate("thread", (snap) => {
      if (!snap.threads.some((t) => t.id === threadId)) snap.threads.push({ id: threadId, kind: "bot_dm", botId: BOT, title: "审阅 Bot" } as never);
    });
    const res = await fetch(`${srv.baseUrl}/api/threads/${threadId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "这两页讲了什么？", contextCapsule: { targetKind: "doc", targetId: doc.id, title: "合同", selectionLabel: "P2–3" }, contextCapsules: [capsule, { v: 9 }] }),
    });
    expect(res.status).toBe(200);
    const msg = (await res.json()) as { message: { contextCapsules?: unknown[] } };
    expect(msg.message.contextCapsules).toEqual([capsule]);
    const stored = srv.store.getSnapshot().messagesByThread[threadId]!.find((m) => m.text === "这两页讲了什么？")!;
    expect(stored.contextCapsules).toEqual([capsule]);
  });
});
