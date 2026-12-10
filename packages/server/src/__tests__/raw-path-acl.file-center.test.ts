import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";

/**
 * Astra closing #1 — /api/files/raw and /api/files/preview-html resolve the final target ONCE (attachment id,
 * absolute path, path relative to the data dir / a mounted root, symlink) and run the sensitive-path check and the
 * doc / attachment ACL on that same real path before streaming it. Every way of naming a protected attachment is
 * denied the same way; every way of naming a readable one serves the same bytes.
 *
 * The denied principal is a signed bot session whose call policy forbids reading (`allowChatAndRead: false`).
 */
let dataDir: string;
let mountedDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tp-raw-acl-")));
  mountedDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tp-raw-mnt-")));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
});
afterEach(async () => {
  await srv.close();
  for (const d of [dataDir, mountedDir]) fs.rmSync(d, { recursive: true, force: true });
});

function addBot(allowRead: boolean): Record<string, string> {
  const id = allowRead ? "bot_reader" : "bot_noread";
  srv.store.mutate("bot", (snap) => {
    snap.bots = snap.bots.filter((b) => b.id !== id);
    snap.bots.push({
      id, name: id, ownerId: snap.me.id, dmThreadId: `th_${id}`, busy: false, skillIds: [], createdAt: Date.now(),
      callPolicy: { allowedCallers: ["*"], allowChatAndRead: allowRead, allowDocAndSheetWrite: false, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
    } as never);
  });
  return { [MCP_SESSION_HEADER]: issueMcpSessionToken(id, "") };
}

function seed(attId: string, body: string, foreign: boolean): string {
  const attDir = path.join(dataDir, "attachments");
  fs.mkdirSync(attDir, { recursive: true });
  const file = `${attId}-note.txt`;
  fs.writeFileSync(path.join(attDir, file), body, "utf8");
  srv.store.mutate("seed", (snap) => {
    snap.docs.unshift({
      id: `doc_${attId}`, title: foreign ? "好友私有附件" : "我的附件", kind: "file",
      ownerId: foreign ? "u_friend" : snap.me.id, ownerNodeId: foreign ? "node_friend" : undefined, isRemoteShared: foreign,
      ownerName: foreign ? "Friend" : snap.me.name, projectId: null, groupId: null, parentId: null, visibility: "private", grants: [],
      content: "", fileUrl: `/api/attachments/${attId}/note.txt`, fileAttachmentId: attId, fileName: "note.txt",
      createdBy: "user", createdAt: Date.now(), updatedAt: Date.now(),
    } as unknown as DocItem);
    snap.mountedFolders = [...(snap.mountedFolders ?? []), { id: "mf_raw", name: "m", rootPath: mountedDir, createdAt: Date.now() } as never];
  });
  try {
    fs.symlinkSync(path.join(attDir, file), path.join(mountedDir, `${attId}-link.txt`));
  } catch {
    /* exists */
  }
  return file;
}

const raw = async (q: string, headers: Record<string, string> = {}) => {
  const res = await fetch(`${srv.baseUrl}/api/files/raw?${q}`, { headers });
  return { status: res.status, text: await res.text() };
};

function forms(attId: string, file: string): Record<string, string> {
  return {
    id: `attachmentId=${attId}`,
    absolute: `path=${encodeURIComponent(path.join(dataDir, "attachments", file))}`,
    relative: `path=${encodeURIComponent(`attachments/${file}`)}`,
    dotdot: `path=${encodeURIComponent(`attachments/../attachments/${file}`)}`,
    symlink: `path=${encodeURIComponent(path.join(mountedDir, `${attId}-link.txt`))}`,
  };
}

describe("raw file ACL runs on the same real path that is served", () => {
  it("a protected attachment is denied via id, absolute, relative, ../ and symlinked paths alike", async () => {
    const file = seed("att_foreign", "FOREIGN-SECRET", false);
    const noRead = addBot(false);
    for (const [name, q] of Object.entries(forms("att_foreign", file))) {
      const r = await raw(q, noRead);
      // project rule: no silent 403 — denied reads come back as an approval request, never as the bytes
      expect(r.text, name).not.toContain("FOREIGN-SECRET");
      expect(JSON.parse(r.text), name).toMatchObject({ ok: false, code: "FORBIDDEN_NEEDS_APPROVAL" });
    }
  });

  it("a readable attachment is served identically via every form", async () => {
    const file = seed("att_mine", "MINE-OK", false);
    const reader = addBot(true);
    for (const [name, q] of Object.entries(forms("att_mine", file))) {
      const r = await raw(q, reader);
      expect(r.status, `${name}: ${r.text.slice(0, 120)}`).toBe(200);
      expect(r.text, name).toBe("MINE-OK");
    }
  });

  it("preview-html applies the same rule to relative and symlinked paths", async () => {
    const file = seed("att_foreign2", "FOREIGN-2", false);
    const noRead = addBot(false);
    for (const q of [forms("att_foreign2", file).relative, forms("att_foreign2", file).symlink]) {
      const res = await fetch(`${srv.baseUrl}/api/files/preview-html?${q}`, { headers: noRead });
      expect(await res.json()).toMatchObject({ ok: false, code: "FORBIDDEN_NEEDS_APPROVAL" });
    }
  });
});
