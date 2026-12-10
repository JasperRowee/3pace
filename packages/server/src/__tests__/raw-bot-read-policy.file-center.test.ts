import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";

/**
 * Astra round 3 · Track 9 #1 — every raw read branch applies the executing bot's read policy, also for files
 * with no doc behind them (plain mounted files, chat attachments). A bot whose policy forbids reading is refused
 * with an approval card BEFORE the file is opened; an allowed bot and the local owner still get the bytes.
 */
let dataDir: string;
let mountedDir: string;
let srv: RunningThreePaceServer;
beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tp-raw-botpol-")));
  mountedDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tp-raw-botpol-mnt-")));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  fs.writeFileSync(path.join(mountedDir, "plan.txt"), "MOUNTED-PLAIN-SECRET");
  fs.mkdirSync(path.join(dataDir, "attachments"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, "attachments", "att_chat01-photo.txt"), "CHAT-ATTACHMENT-SECRET");
  srv.store.mutate("seed", (snap) => {
    snap.mountedFolders = [...(snap.mountedFolders ?? []), { id: "mf_p", name: "m", rootPath: mountedDir, createdAt: Date.now() } as never];
    for (const [id, read] of [["bot_noread", false], ["bot_reader", true]] as const) {
      snap.bots.push({
        id, name: id, ownerId: snap.me.id, dmThreadId: `th_${id}`, busy: false, skillIds: [], createdAt: Date.now(),
        callPolicy: { allowedCallers: ["*"], allowChatAndRead: read, allowDocAndSheetWrite: false, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
      } as never);
    }
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await srv.close();
  for (const d of [dataDir, mountedDir]) fs.rmSync(d, { recursive: true, force: true });
});

const as = (botId: string) => ({ [MCP_SESSION_HEADER]: issueMcpSessionToken(botId, "") });
const get = async (q: string, headers: Record<string, string> = {}) => {
  const res = await fetch(`${srv.baseUrl}/api/files/raw?${q}`, { headers });
  return { status: res.status, text: await res.text() };
};
const forms = () => ({
  mounted: `path=${encodeURIComponent(path.join(mountedDir, "plan.txt"))}`,
  attachmentId: "attachmentId=att_chat01",
  attachmentPath: `path=${encodeURIComponent("attachments/att_chat01-photo.txt")}`,
});

describe("/api/files/raw · bot read policy on doc-less files", () => {
  it("a bot that may not read gets an approval card and the file is never opened", async () => {
    const spy = vi.spyOn(fs, "createReadStream");
    const openSpy = vi.spyOn(fs, "openSync");
    for (const [name, q] of Object.entries(forms())) {
      const r = await get(q, as("bot_noread"));
      expect(r.text, name).not.toContain("SECRET");
      expect(r.text, name).toContain("FORBIDDEN_NEEDS_APPROVAL");
    }
    const touched = [...spy.mock.calls, ...openSpy.mock.calls].map((c) => String(c[0]));
    expect(touched.filter((p) => p.includes("plan.txt") || p.includes("att_chat01"))).toEqual([]);
  });

  it("an allowed bot and the local owner still read the same bytes", async () => {
    for (const q of Object.values(forms())) {
      expect((await get(q, as("bot_reader"))).text).toMatch(/SECRET/);
      expect((await get(q)).text).toMatch(/SECRET/);
    }
  });
});
