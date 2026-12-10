import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ReviewDiffItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { postThreadMessage } from "../chat-engine.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";

/**
 * Astra round 3 · Track 9 #4 — `propose_file_ops` through the real MCP tool entry (POST /api/tools/invoke with a
 * signed bot session) authorises sources and target folders for the VERIFIED initiator of the bot turn (the sender
 * of the message that started it), not for the local owner. A body `callerUserId` is never an identity.
 */
let dataDir: string;
let srv: RunningThreePaceServer;
beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-fo-tool-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  srv.store.mutate("seed", (snap) => {
    snap.friends.push({ id: "fr_remote", name: "Remote", dmThreadId: "th_fr_remote", status: "online" } as never);
    snap.bots.push({
      id: "bot_arch", name: "归档 Bot", ownerId: snap.me.id, dmThreadId: "th_dm_arch", busy: false, skillIds: [], createdAt: Date.now(),
      callPolicy: { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
    } as never);
    snap.groups.push({ id: "grp_mix", name: "混合群", threadId: "th_grp_mix", memberFriendIds: ["fr_remote"], memberBotIds: ["bot_arch"], createdAt: Date.now() } as never);
    snap.threads.push({ id: "th_grp_mix", kind: "group", targetId: "grp_mix", title: "混合群", createdAt: Date.now(), updatedAt: Date.now() } as never);
    snap.messagesByThread.th_grp_mix = [];
    const base = { kind: "doc", content: "正文", ownerId: snap.me.id, parentId: null, createdAt: Date.now(), updatedAt: Date.now() };
    snap.docs.push({ ...base, id: "doc_private", title: "我的私密合同", visibility: "private", grants: [] } as never);
    snap.docs.push({ ...base, id: "doc_shared", title: "共享草稿", visibility: "shared", grants: [{ targetKind: "friend", targetId: "fr_remote", access: "read" }] } as never);
    snap.docs.push({ ...base, id: "fld_private", title: "私密文件夹", kind: "folder", content: "", visibility: "private", grants: [] } as never);
  });
});
afterEach(async () => {
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function proposeDuringRemoteTurn(ops: unknown[]) {
  let out: { ok: boolean; review?: ReviewDiffItem | null; rejected?: Array<{ docId: string; reason: string }>; data?: Record<string, unknown> } | null = null;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("turn timeout")), 8000);
    postThreadMessage(
      srv.store,
      "th_grp_mix",
      { text: "@归档 Bot 帮我整理", senderUserId: "fr_remote", targetBotId: "bot_arch" },
      {
        customRunner: async () => {
          const res = await fetch(`${srv.baseUrl}/api/tools/invoke`, {
            method: "POST",
            headers: { "Content-Type": "application/json", [MCP_SESSION_HEADER]: issueMcpSessionToken("bot_arch", "th_grp_mix") },
            // a forged body identity must not widen anything
            body: JSON.stringify({ tool: "propose_file_ops", callerUserId: srv.store.getSnapshotReadOnly().me.id, args: { ops } }),
          });
          out = (await res.json()) as typeof out;
          clearTimeout(timer);
          resolve();
          return "ok";
        },
      },
    );
  });
  const o = out as unknown as { data?: Record<string, unknown> } & Record<string, unknown>;
  return (o.data ?? o) as { review?: ReviewDiffItem | null; rejected?: Array<{ docId: string; reason: string }> };
}

describe("propose_file_ops via the MCP tool entry · verified initiator", () => {
  it("a remote initiator who cannot read the source or the target folder gets no op for it (and no leaked title)", async () => {
    const out = await proposeDuringRemoteTurn([
      { docId: "doc_private", newTitle: "改名" },
      { docId: "doc_shared", newParentId: "fld_private" },
      { docId: "doc_shared", newTitle: "共享草稿-整理" },
    ]);
    const opDocs = (out.review?.fileOps ?? []).map((o) => `${o.docId}:${o.afterTitle ?? ""}:${o.afterParentId ?? ""}`);
    expect(opDocs.some((o) => o.startsWith("doc_private"))).toBe(false);
    expect(opDocs.some((o) => o.endsWith(":fld_private"))).toBe(false);
    expect(opDocs.some((o) => o.startsWith("doc_shared:共享草稿-整理"))).toBe(true);
    expect(JSON.stringify(out)).not.toContain("我的私密合同");
    expect(JSON.stringify(out)).not.toContain("私密文件夹");
  });
});
