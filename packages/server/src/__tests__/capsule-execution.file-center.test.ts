import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, EditorSelectionCapsule } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { postThreadMessage } from "../chat-engine.ts";
import { resolveExecutionCapsules } from "../file-center-guards.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Astra round 3 · #3: multi-file capsules reach bot EXECUTION — each target is authorized for the sender at run
 * time, resolved to its current head version (stale base flagged), and denied targets never reach the prompt.
 * The bot then reads every resolved file (cross-file tool calls) and writes the result into the knowledge base.
 */
let dataDir: string;
let mountDir: string;
let outsideDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-fc-capexec-"));
  mountDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tp-fc-mount-")));
  outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tp-fc-outside-")));
  fs.writeFileSync(path.join(mountDir, "附件.csv"), "a,b\n1,2\n");
  fs.writeFileSync(path.join(mountDir, ".env"), "SECRET_TOKEN=leak-me\n");
  fs.writeFileSync(path.join(outsideDir, "secret.txt"), "OUTSIDE-SECRET-CONTENT");
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  srv.store.mutate("test_mount", (snap) => {
    snap.mountedFolders.push({ id: "mf_test", name: "合同库", rootPath: mountDir, addedAt: Date.now() });
  });
});

afterEach(async () => {
  await srv.close();
  for (const d of [dataDir, mountDir, outsideDir]) fs.rmSync(d, { recursive: true, force: true });
});

async function createBot(): Promise<Bot> {
  const res = await fetch(`${srv.baseUrl}/api/bots`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "审计 Bot", title: "Audit", engine: "claude", model: "claude-sonnet-4-5" }),
  });
  return ((await res.json()) as { bot: Bot }).bot;
}

function createDoc(title: string, content: string): string {
  const out = invokeRegisteredTool(srv.store, { tool: "create_doc", args: { title, kind: "doc", content } });
  expect(out.ok).toBe(true);
  return (out.data as { doc: { id: string } }).doc.id;
}

const docCap = (id: string, title: string, baseVersionId: string | null): EditorSelectionCapsule => ({
  v: 1, editorKind: "file", targetId: id, source: "doc", title, baseVersionId,
  anchor: { kind: "file", relativePath: title }, excerpt: "", label: title,
});
const localCap = (p: string): EditorSelectionCapsule => ({
  v: 1, editorKind: "file", targetId: p, source: "local", title: path.basename(p), baseVersionId: null,
  anchor: { kind: "file", relativePath: path.basename(p) }, excerpt: "", label: path.basename(p),
});

async function waitFor(pred: () => boolean, ms = 8000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 20));
  }
}

function headOf(docId: string): string | null {
  return srv.store.vault?.getHead(docId)?.versionId ?? null;
}

describe("file-center · capsules are authorized and resolved at bot execution", () => {
  it("resolves every target (head / stale / missing / denied) and the bot reads them all, then writes the knowledge base", async () => {
    const bot = await createBot();
    const docA = createDoc("合同 A", "甲方：Alpha\n金额：100");
    const docB = createDoc("合同 B", "甲方：Beta\n金额：200");
    const headA = headOf(docA);
    const capsules = [
      docCap(docA, "合同 A", headA),
      docCap(docB, "合同 B", "ver_old_base"),
      docCap("doc_missing_x", "已删除", null),
      localCap(path.join(mountDir, "附件.csv")),
      localCap(path.join(mountDir, ".env")),
      localCap(path.join(outsideDir, "secret.txt")),
    ];

    const seen: Array<{ userPrompt: string; dynamicContext?: string }> = [];
    const toolReads: string[] = [];
    let kbDocId = "";
    postThreadMessage(
      srv.store,
      bot.dmThreadId,
      {
        text: "请交叉审计这些合同并把结论写入知识库",
        contextCapsule: { targetKind: "local_file", targetId: path.join(outsideDir, "secret.txt"), title: "secret.txt" },
        contextCapsules: capsules,
      },
      {
        customRunner: async (ctx) => {
          seen.push({ userPrompt: ctx.userPrompt, dynamicContext: ctx.dynamicContext });
          // Cross-file tool calls: the bot reads every authorized hosted target from the resolved block.
          for (const m of ctx.userPrompt.matchAll(/docId=(\S+)/g)) {
            const read = invokeRegisteredTool(srv.store, { tool: "read_doc", botId: bot.id, threadId: bot.dmThreadId, args: { docId: m[1] } });
            if (read.ok) toolReads.push(String((read.data as { doc: { content?: string } }).doc.content ?? ""));
          }
          const kb = invokeRegisteredTool(srv.store, {
            tool: "create_doc",
            botId: bot.id,
            threadId: bot.dmThreadId,
            args: { title: "合同审计结论", kind: "doc", category: "知识库", content: `审计：\n${toolReads.join("\n---\n")}` },
          });
          kbDocId = (kb.data as { doc: { id: string } }).doc.id;
          return "已完成交叉审计并写入知识库";
        },
      },
    );
    await waitFor(() => seen.length === 1 && Boolean(kbDocId));

    const prompt = seen[0]!.userPrompt;
    expect(prompt).toContain("[附带文件 · 执行时解析]");
    expect(prompt).toContain(`docId=${docA} `);
    expect(prompt).toMatch(new RegExp(`docId=${docA} .*状态=最新`));
    expect(prompt).toMatch(new RegExp(`docId=${docB} .*状态=基线已过期.*当前版本=${headOf(docB) ?? "未知"}`));
    expect(prompt).toContain(`path=${path.join(mountDir, "附件.csv")}`);
    // Denied / missing targets are named for the user but never exposed as an addressable target or content.
    expect(prompt).not.toContain("doc_missing_x");
    expect(prompt).not.toContain(path.join(outsideDir, "secret.txt"));
    expect(prompt).not.toContain(path.join(mountDir, ".env"));
    expect(prompt).toMatch(/已排除 3 个/);
    expect(`${prompt}\n${seen[0]!.dynamicContext ?? ""}`).not.toContain("OUTSIDE-SECRET-CONTENT");
    expect(`${prompt}\n${seen[0]!.dynamicContext ?? ""}`).not.toContain("leak-me");

    expect(toolReads).toHaveLength(2);
    const kb = srv.store.getSnapshot().docs.find((d) => d.id === kbDocId)!;
    expect(kb.createdByBotId).toBe(bot.id);
    expect(kb.content).toContain("Alpha");
    expect(kb.content).toContain("Beta");
  });

  it("a remote member's capsules cannot reach the owner's private docs or local paths", () => {
    const docP = createDoc("私密合同", "机密");
    const snap = srv.store.getSnapshot();
    const resolved = resolveExecutionCapsules(srv.store, { senderUserId: "fr_remote_peer", botId: null }, [
      docCap(docP, "私密合同", null),
      localCap(path.join(mountDir, "附件.csv")),
    ]);
    expect(snap.docs.some((d) => d.id === docP)).toBe(true);
    expect(resolved.map((r) => r.status)).toEqual(["denied", "denied"]);
  });

  it("a bot whose chat/read policy is off does not get hosted targets resolved", () => {
    const docA = createDoc("合同 C", "x");
    srv.store.mutate("test_policy", (snap) => {
      snap.bots.push({ ...(snap.bots[0] ?? ({} as Bot)), id: "bot_noread", callPolicy: { ...(snap.bots[0]?.callPolicy as Bot["callPolicy"]), allowChatAndRead: false } } as Bot);
    });
    const resolved = resolveExecutionCapsules(srv.store, { senderUserId: srv.store.getSnapshot().me.id, botId: "bot_noread" }, [docCap(docA, "合同 C", null)]);
    expect(resolved[0]!.status).toBe("denied");
  });
});
