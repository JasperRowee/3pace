import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachmentRefFor } from "../file-center-guards.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { P2pSyncCoordinator } from "../p2p/sync.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";

/**
 * Astra round 4 · Track 9 #1 —
 *  - the P2P proxy branch of /api/files/raw (peer cache hit or remote fetch) applies the same read gate: a bot that
 *    may not read never opens the cache nor triggers a remote request;
 *  - legacy attachments stored as `<attachments>/<attId>/<filename>` resolve to the SAME attachment id by absolute
 *    path, relative path and id, so all three forms get the same authorization.
 */
let dataDir: string;
let srv: RunningThreePaceServer;
const policy = (read: boolean) => ({ allowedCallers: ["*"], allowChatAndRead: read, allowDocAndSheetWrite: false, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false });
beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tp-raw-unified-")));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  fs.mkdirSync(path.join(dataDir, "attachments", "att_legacy1"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, "attachments", "att_legacy1", "photo.txt"), "LEGACY-ATTACHMENT-SECRET");
  srv.store.mutate("seed", (snap) => {
    for (const [id, read] of [["bot_noread", false], ["bot_reader", true]] as const) {
      snap.bots.push({ id, name: id, ownerId: snap.me.id, dmThreadId: `th_${id}`, busy: false, skillIds: [], createdAt: 1, callPolicy: policy(read) } as never);
    }
    snap.docs.push({ id: "doc_legacy", kind: "file", title: "旧附件", content: "", ownerId: snap.me.id, parentId: null, visibility: "private", grants: [], fileAttachmentId: "att_legacy1", createdAt: 1, updatedAt: 1 } as never);
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});
const as = (botId: string) => ({ [MCP_SESSION_HEADER]: issueMcpSessionToken(botId, "") });
const get = async (q: string, headers: Record<string, string> = {}) => {
  const res = await fetch(`${srv.baseUrl}/api/files/raw?${q}`, { headers });
  return { status: res.status, text: await res.text() };
};

describe("legacy <attId>/<filename> layout · one resolution for every form", () => {
  it("attachmentRefFor derives the attachment id from the legacy directory for absolute and relative paths", () => {
    const abs = path.join(dataDir, "attachments", "att_legacy1", "photo.txt");
    expect(attachmentRefFor(dataDir, { path: abs })).toMatchObject({ attId: "att_legacy1", filename: "photo.txt" });
    expect(attachmentRefFor(dataDir, { path: "attachments/att_legacy1/photo.txt" })).toMatchObject({ attId: "att_legacy1" });
  });

  it("absolute path, relative path and id get the same decision (denied bot, allowed bot)", async () => {
    const forms = [
      `path=${encodeURIComponent(path.join(dataDir, "attachments", "att_legacy1", "photo.txt"))}`,
      `path=${encodeURIComponent("attachments/att_legacy1/photo.txt")}`,
      "attachmentId=att_legacy1",
    ];
    const denied = await Promise.all(forms.map((q) => get(q, as("bot_noread"))));
    for (const r of denied) {
      expect(r.text).not.toContain("SECRET");
      expect(r.text).toContain("FORBIDDEN_NEEDS_APPROVAL");
    }
    // same approval target for every form: the doc behind the attachment
    expect(new Set(denied.map((r) => JSON.parse(r.text).actionCard?.title ?? JSON.parse(r.text).code)).size).toBe(1);
    const allowed = await Promise.all(forms.map((q) => get(q, as("bot_reader"))));
    for (const r of allowed) expect(r.text).toBe("LEGACY-ATTACHMENT-SECRET");
  });
});

describe("P2P proxy branch · same read gate before cache or remote fetch", () => {
  it("a bot that may not read: approval card, peer cache never opened, no remote request", async () => {
    const peer = "node_peer_x";
    const hash = crypto.createHash("sha256").update(`${peer}:msg_1:/remote/a.txt`).digest("hex").slice(0, 32);
    const cacheDir = path.join(dataDir, "attachments", "peer-cache");
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, `${hash}.txt`), "PEER-CACHE-SECRET");
    const fetchSpy = vi.spyOn(P2pSyncCoordinator.prototype, "fetchPeerMessageFile");
    const readSpy = vi.spyOn(fs, "readFileSync");
    const q = `peerNodeId=${peer}&messageId=msg_1&path=${encodeURIComponent("/remote/a.txt")}`;
    const r = await get(q, as("bot_noread"));
    expect(r.text).not.toContain("SECRET");
    expect(r.text).toContain("FORBIDDEN_NEEDS_APPROVAL");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(readSpy.mock.calls.filter((c) => String(c[0]).includes("peer-cache")).length).toBe(0);

    const ok = await get(q, as("bot_reader"));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(ok.text).toBe("PEER-CACHE-SECRET");
  });
});
