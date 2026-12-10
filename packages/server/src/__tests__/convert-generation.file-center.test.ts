import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, EditorSelectionCapsule } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { postThreadMessage } from "../chat-engine.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Astra round 3 · #4: "convert to doc / sheet / slide" must produce REAL editable docs. The bot gets the source
 * through the execution-time capsule block and generates each target kind through create_doc.
 */
let dataDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-fc-convert-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
});

afterEach(async () => {
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function waitFor(pred: () => boolean, ms = 8000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("file-center · AI conversion generates real doc / sheet / slide documents", () => {
  it("create_doc stores real slides (titles, bullets, notes) instead of a placeholder page", () => {
    const out = invokeRegisteredTool(srv.store, {
      tool: "create_doc",
      args: {
        title: "Q4 汇报",
        kind: "slide",
        slides: [
          { title: "背景", bullets: ["营收 +12%", "成本 -3%"], notes: "先讲结论" },
          { title: "计划", subtitle: "2027 H1", bullets: ["扩张两城"] },
          { title: "", bullets: ["无标题页被丢弃"] },
          "junk",
        ],
      },
    });
    expect(out.ok).toBe(true);
    const id = (out.data as { doc: { id: string } }).doc.id;
    const doc = srv.store.getSnapshot().docs.find((d) => d.id === id)!;
    expect(doc.kind).toBe("slide");
    expect(doc.slides?.map((s) => [s.title, s.bullets, s.notes ?? null, s.subtitle ?? null])).toEqual([
      ["背景", ["营收 +12%", "成本 -3%"], "先讲结论", null],
      ["计划", ["扩张两城"], null, "2027 H1"],
    ]);
    expect(doc.slides!.every((s) => typeof s.id === "string" && s.id.length > 0)).toBe(true);
  });

  it("bounds generated slides (page count, bullet count, text length)", () => {
    const out = invokeRegisteredTool(srv.store, {
      tool: "create_doc",
      args: {
        title: "大",
        kind: "slide",
        slides: Array.from({ length: 500 }, (_, i) => ({ title: `第 ${i} 页`.repeat(100), bullets: Array.from({ length: 80 }, () => "x".repeat(5000)) })),
      },
    });
    const id = (out.data as { doc: { id: string } }).doc.id;
    const doc = srv.store.getSnapshot().docs.find((d) => d.id === id)!;
    expect(doc.slides!.length).toBe(200);
    expect(doc.slides![0]!.bullets.length).toBe(30);
    expect(doc.slides![0]!.title.length).toBeLessThanOrEqual(200);
    expect(doc.slides![0]!.bullets[0]!.length).toBeLessThanOrEqual(1000);
  });

  it("end to end: a convert request resolves the source capsule and the bot generates doc, sheet and slide", async () => {
    const res = await fetch(`${srv.baseUrl}/api/bots`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "转换 Bot", title: "Convert", engine: "claude", model: "claude-sonnet-4-5" }),
    });
    const bot = ((await res.json()) as { bot: Bot }).bot;
    const src = invokeRegisteredTool(srv.store, { tool: "create_doc", args: { title: "原始报告.md", kind: "doc", content: "# 收入\n- 北区 100\n- 南区 80" } });
    const srcId = (src.data as { doc: { id: string } }).doc.id;
    const capsule: EditorSelectionCapsule = {
      v: 1, editorKind: "file", targetId: srcId, source: "doc", title: "原始报告.md", baseVersionId: null,
      anchor: { kind: "file", relativePath: "原始报告.md" }, excerpt: "", label: "原始报告.md",
    };
    const created: Record<string, string> = {};
    postThreadMessage(
      srv.store,
      bot.dmThreadId,
      { text: "请转换为文档、表格和幻灯片", contextCapsules: [capsule] },
      {
        customRunner: async (ctx) => {
          const docId = /docId=(\S+)/.exec(ctx.userPrompt)?.[1];
          const read = invokeRegisteredTool(srv.store, { tool: "read_doc", botId: bot.id, threadId: bot.dmThreadId, args: { docId } });
          const content = String((read.data as { doc: { content?: string } }).doc.content ?? "");
          const rows = content.split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(2).split(" "));
          const mk = (args: Record<string, unknown>) =>
            (invokeRegisteredTool(srv.store, { tool: "create_doc", botId: bot.id, threadId: bot.dmThreadId, args }).data as { doc: { id: string } }).doc.id;
          created.doc = mk({ title: "收入（文档）", kind: "doc", content });
          created.sheet = mk({ title: "收入（表格）", kind: "sheet", sheets: [{ title: "收入", rows: [["区域", "金额"], ...rows] }] });
          created.slide = mk({ title: "收入（幻灯片）", kind: "slide", slides: [{ title: "收入", bullets: rows.map((r) => r.join(" ")) }] });
          return "已生成三种格式";
        },
      },
    );
    await waitFor(() => Object.keys(created).length === 3);
    const docs = srv.store.getSnapshot().docs;
    const byId = (id: string) => docs.find((d) => d.id === id)!;
    expect(byId(created.doc!).kind).toBe("doc");
    expect(byId(created.doc!).content).toContain("北区 100");
    expect(byId(created.sheet!).kind).toBe("sheet");
    const tab = byId(created.sheet!).sheets![0]!;
    expect(tab.rows.map((r) => r.map((c) => c.raw))).toEqual([["区域", "金额"], ["北区", "100"], ["南区", "80"]]);
    expect(byId(created.slide!).slides?.[0]?.bullets).toEqual(["北区 100", "南区 80"]);
    for (const k of ["doc", "sheet", "slide"] as const) expect(byId(created[k]!).createdByBotId).toBe(bot.id);
  });
});
