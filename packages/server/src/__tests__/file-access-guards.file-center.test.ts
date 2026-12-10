import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import type { Bot, DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "../runtime/mcp-session.ts";
import { MOUNTED_FILE_MAX_BYTES } from "../file-center-guards.ts";

/**
 * Track 9 merge preconditions (Astra rework #1 / #2): file bytes are only served to trusted callers
 * (loopback / paired / signed bot session), mounted reads are bounded and never expose credentials,
 * upload-local cannot copy files outside the allowed roots, and batch delete authorizes every target.
 *
 * Unpaired LAN callers pass the outer gate with the default `requireLanAuth: false`; the test simulates one by
 * rewriting the socket address before the server's own request listener runs.
 */
const LAN_HEADER = "x-test-lan-ip";
let dataDir: string;
let outsideDir: string;
let mountedDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-fc-data-"));
  outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-fc-outside-"));
  mountedDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-fc-mounted-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  srv.server.prependListener("request", (req: IncomingMessage) => {
    const ip = req.headers[LAN_HEADER];
    // keep-alive reuses sockets: always reset to the real address first
    delete (req.socket as unknown as Record<string, unknown>).remoteAddress;
    if (typeof ip === "string") Object.defineProperty(req.socket, "remoteAddress", { value: ip, configurable: true });
  });
});

afterEach(async () => {
  await srv.close();
  for (const d of [dataDir, outsideDir, mountedDir]) fs.rmSync(d, { recursive: true, force: true });
});

const lan = (extra: Record<string, string> = {}) => ({ [LAN_HEADER]: "192.168.1.20", ...extra });
const paired = (extra: Record<string, string> = {}) =>
  lan({ authorization: `Bearer ${srv.remoteAccess.getConfig().pairToken}`, ...extra });

async function get(p: string, headers: Record<string, string> = {}, method = "GET") {
  const res = await fetch(`${srv.baseUrl}${p}`, { method, headers });
  const text = method === "HEAD" ? "" : await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // binary / text body
  }
  return { status: res.status, text, json, headers: res.headers };
}

async function post(p: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${srv.baseUrl}${p}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

function seedAttachmentDoc(): { attId: string; file: string; doc: DocItem } {
  const attDir = path.join(dataDir, "attachments");
  fs.mkdirSync(attDir, { recursive: true });
  const attId = "att_fc_secret";
  const file = `${attId}-report.txt`;
  fs.writeFileSync(path.join(attDir, file), "0123456789", "utf8");
  const doc = srv.store.mutate("test_seed", (snap) => {
    const d = {
      id: "doc_fc_att",
      title: "季度报告",
      kind: "file",
      ownerId: snap.me.id,
      ownerName: snap.me.name,
      projectId: null,
      groupId: null,
      parentId: null,
      visibility: "private",
      grants: [],
      content: "",
      fileUrl: `/api/attachments/${attId}/report.txt`,
      fileAttachmentId: attId,
      fileName: "report.txt",
      createdBy: "user",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    } as unknown as DocItem;
    snap.docs.unshift(d);
    return structuredClone(d);
  });
  return { attId, file, doc };
}

function addBot(allowWrite: boolean): string {
  return srv.store.mutate("test_bot", (snap) => {
    const bot = {
      id: "bot_fc_test",
      name: "归档 Bot",
      ownerId: snap.me.id,
      dmThreadId: "th_dm_bot_fc_test",
      busy: false,
      skillIds: [],
      callPolicy: {
        allowedCallers: ["*"],
        allowChatAndRead: true,
        allowDocAndSheetWrite: allowWrite,
        allowShellExecution: false,
        allowMiniAppWrite: false,
        allowBrowserControl: false,
        exposeOwnerPrivateMemoryInGroups: false,
      },
      createdAt: Date.now(),
    } as unknown as Bot;
    snap.bots = snap.bots.filter((b) => b.id !== bot.id);
    snap.bots.push(bot);
    return bot.id;
  });
}

function setCardStatus(cardId: string, status: string): void {
  srv.store.mutate("test_card", (snap) => {
    for (const msgs of Object.values(snap.messagesByThread)) {
      const m = msgs.find((x) => x.actionCard?.id === cardId);
      if (m?.actionCard) (m.actionCard as { status: string }).status = status;
    }
  });
}

describe("file-center · attachment and archive reads need a trusted caller", () => {
  it("unpaired LAN callers get PAIRING_REQUIRED for GET, HEAD and Range on both attachment routes", async () => {
    const { attId, file } = seedAttachmentDoc();
    for (const p of [`/api/attachments/${attId}/report.txt`, `/api/attachments/${file}`]) {
      const g = await get(p, lan());
      expect(g.status).toBe(401);
      expect(g.json).toMatchObject({ ok: false, code: "PAIRING_REQUIRED" });
      expect(g.text).not.toContain("0123456789");
      expect((await get(p, lan(), "HEAD")).status).toBe(401);
      const r = await get(p, lan({ range: "bytes=0-3" }));
      expect(r.status).toBe(401);
      expect(r.text).not.toContain("0123");
    }
  });

  it("paired and loopback callers still stream (incl. Range); a rotated pair token is revoked immediately", async () => {
    const { attId, file } = seedAttachmentDoc();
    expect((await get(`/api/attachments/${attId}/report.txt`)).text).toBe("0123456789");
    const ranged = await get(`/api/attachments/${file}`, paired({ range: "bytes=2-4" }));
    expect(ranged.status).toBe(206);
    expect(ranged.text).toBe("234");
    const oldToken = srv.remoteAccess.getConfig().pairToken;
    srv.remoteAccess.updateConfig({ rotateToken: true });
    const revoked = await get(`/api/attachments/${attId}/report.txt`, lan({ authorization: `Bearer ${oldToken}` }));
    expect(revoked.status).toBe(401);
    expect(revoked.text).not.toContain("0123456789");
  });

  it("zip listing and entry reads are authorized before the archive is touched", async () => {
    const { doc } = seedAttachmentDoc();
    const list = await get(`/api/docs/${doc.id}/archive`, lan());
    expect(list.status).toBe(401);
    expect(list.json.code).toBe("PAIRING_REQUIRED");
    const entry = await get(`/api/docs/${doc.id}/archive/entry?path=a.txt`, lan());
    expect(entry.status).toBe(401);
    // trusted callers reach the archive handler (this doc is not a zip → handler-level error, not 401)
    expect((await get(`/api/docs/${doc.id}/archive`)).status).not.toBe(401);
    // unknown docs do not leak existence to untrusted callers
    expect((await get(`/api/docs/doc_missing/archive`, lan())).status).toBe(401);
  });
});

describe("file-center · mounted folder reads", () => {
  async function mount(): Promise<string> {
    const out = await post("/api/folders", { name: "FC", rootPath: mountedDir });
    expect(out.status).toBe(200);
    return (out.json.folder as { id: string }).id;
  }

  it("serves small files, rejects credential paths, symlink escapes and oversize reads with structured codes", async () => {
    const id = await mount();
    fs.writeFileSync(path.join(mountedDir, "ok.md"), "# hi", "utf8");
    fs.writeFileSync(path.join(mountedDir, ".env"), "SECRET=1", "utf8");
    fs.mkdirSync(path.join(mountedDir, "deploy", ".ssh"), { recursive: true });
    fs.writeFileSync(path.join(mountedDir, "deploy", ".ssh", "config"), "Host x", "utf8");
    fs.writeFileSync(path.join(outsideDir, "outside.txt"), "OUTSIDE", "utf8");
    fs.symlinkSync(path.join(outsideDir, "outside.txt"), path.join(mountedDir, "link.txt"));
    fs.symlinkSync(path.join(mountedDir, ".env"), path.join(mountedDir, "innocent.txt"));
    fs.writeFileSync(path.join(mountedDir, "big.log"), Buffer.alloc(MOUNTED_FILE_MAX_BYTES + 1, 97));

    const ok = await get(`/api/folders/${id}/file?path=ok.md`);
    expect(ok.status).toBe(200);
    expect(ok.json.content).toBe("# hi");

    for (const p of [".env", "deploy/.ssh/config", "innocent.txt"]) {
      const r = await get(`/api/folders/${id}/file?path=${encodeURIComponent(p)}`);
      expect(r.status, p).toBe(403);
      expect(r.json.code, p).toBe("SENSITIVE_PATH_BLOCKED");
      expect(r.text).not.toContain("SECRET");
    }
    // symlink escape: refused by the mounted-path resolver before any byte is read
    const esc = await get(`/api/folders/${id}/file?path=link.txt`);
    expect(esc.status).toBe(403);
    expect(esc.text).not.toContain("OUTSIDE");

    const big = await get(`/api/folders/${id}/file?path=big.log`);
    expect(big.status).toBe(413);
    expect(big.json).toMatchObject({ ok: false, code: "FILE_TOO_LARGE", maxBytes: MOUNTED_FILE_MAX_BYTES });
    expect(String(big.json.rawUrl)).toContain("/api/files/raw?path=");
  });

  it("tree, file and raw reads of local files require a trusted caller", async () => {
    const id = await mount();
    fs.writeFileSync(path.join(mountedDir, "ok.md"), "# hi", "utf8");
    expect((await get(`/api/folders/${id}/tree`, lan())).status).toBe(401);
    const f = await get(`/api/folders/${id}/file?path=ok.md`, lan());
    expect(f.status).toBe(401);
    expect(f.text).not.toContain("# hi");
    const raw = await get(`/api/files/raw?path=${encodeURIComponent(path.join(mountedDir, "ok.md"))}`, lan());
    expect(raw.status).toBe(401);
    expect((await get(`/api/folders/${id}/file?path=ok.md`, paired())).json.content).toBe("# hi");
  });
});

describe("file-center · upload-local stays inside the allowed roots", () => {
  const docCount = () => srv.store.getSnapshot().docs.length;

  it("copies files from mounted roots, refuses files outside them and credential files anywhere", async () => {
    await post("/api/folders", { name: "FC", rootPath: mountedDir });
    fs.writeFileSync(path.join(mountedDir, "plan.md"), "# plan", "utf8");
    fs.writeFileSync(path.join(mountedDir, ".env.local"), "TOKEN=1", "utf8");
    fs.writeFileSync(path.join(outsideDir, "secret.txt"), "nope", "utf8");

    const ok = await post("/api/docs/upload-local", { filePath: path.join(mountedDir, "plan.md") });
    expect(ok.status).toBe(200);
    expect(ok.json.ok).toBe(true);

    const before = docCount();
    const outside = await post("/api/docs/upload-local", { filePath: path.join(outsideDir, "secret.txt") });
    expect(outside.status).toBe(403);
    expect(outside.json).toMatchObject({ ok: false, code: "UPLOAD_LOCAL_OUTSIDE_ROOTS" });
    const sensitive = await post("/api/docs/upload-local", { filePath: path.join(mountedDir, ".env.local") });
    expect(sensitive.status).toBe(403);
    expect(sensitive.json.code).toBe("SENSITIVE_PATH_BLOCKED");
    // symlink inside a root pointing outside it is judged by its real path
    fs.symlinkSync(path.join(outsideDir, "secret.txt"), path.join(mountedDir, "alias.txt"));
    expect((await post("/api/docs/upload-local", { filePath: path.join(mountedDir, "alias.txt") })).json.code).toBe(
      "UPLOAD_LOCAL_OUTSIDE_ROOTS",
    );
    expect(docCount()).toBe(before);
    const lanOut = await post("/api/docs/upload-local", { filePath: path.join(mountedDir, "plan.md") }, lan());
    expect(lanOut.status).toBe(401);
    expect(docCount()).toBe(before);
  });

  it("a bot importing from outside the roots gets an ActionCard; one approval releases exactly one retry", async () => {
    const botId = addBot(true);
    fs.writeFileSync(path.join(outsideDir, "export.csv"), "a,b\n1,2\n", "utf8");
    const headers = { [MCP_SESSION_HEADER]: issueMcpSessionToken(botId, "") };
    const filePath = path.join(outsideDir, "export.csv");
    const before = docCount();

    const first = await post("/api/docs/upload-local", { filePath }, headers);
    expect(first.json).toMatchObject({ ok: false, status: "confirmation_required", code: "FORBIDDEN_NEEDS_APPROVAL" });
    const cardId = (first.json.actionCard as { id: string }).id;
    expect(docCount()).toBe(before);

    const pending = await post("/api/docs/upload-local", { filePath, approvedCardId: cardId }, headers);
    expect(pending.json.code).toBe("APPROVAL_PENDING");
    setCardStatus(cardId, "approved_once");
    const approved = await post("/api/docs/upload-local", { filePath, approvedCardId: cardId }, headers);
    expect(approved.json.ok).toBe(true);
    expect(docCount()).toBe(before + 1);
    const reused = await post("/api/docs/upload-local", { filePath, approvedCardId: cardId }, headers);
    expect(reused.json.ok).toBe(false);
    expect(docCount()).toBe(before + 1);
  });
});

describe("file-center · batch delete authorizes every target (incl. children) with the trusted identity", () => {
  function seedTree() {
    return srv.store.mutate("test_tree", (snap) => {
      const base = {
        kind: "doc",
        ownerName: "",
        projectId: null,
        groupId: null,
        visibility: "private",
        grants: [],
        content: "",
        createdBy: "user",
        createdAt: 1,
        updatedAt: 1,
      };
      const mine = { ...base, id: "doc_fc_mine", title: "我的文件夹", kind: "folder", ownerId: snap.me.id, parentId: null };
      const child = {
        ...base,
        id: "doc_fc_child",
        title: "好友共享子文档",
        ownerId: "u_friend",
        ownerNodeId: "node_friend",
        isRemoteShared: true,
        parentId: "doc_fc_mine",
      };
      const foreign = { ...base, id: "doc_fc_foreign", title: "好友文档", ownerId: "u_friend", ownerNodeId: "node_friend", isRemoteShared: true, parentId: null };
      const plain = { ...base, id: "doc_fc_plain", title: "普通", ownerId: snap.me.id, parentId: null };
      snap.docs.unshift(...([mine, child, foreign, plain] as unknown as DocItem[]));
    });
  }
  const has = (id: string) => srv.store.getSnapshot().docs.some((d) => d.id === id);

  it("unpaired LAN callers cannot delete; a spoofed actorUserId is ignored", async () => {
    seedTree();
    const out = await post("/api/docs/batch", { action: "delete", ids: ["doc_fc_plain"], actorUserId: "u_friend" }, lan());
    expect(out.status).toBe(401);
    expect(has("doc_fc_plain")).toBe(true);
  });

  it("any denied target (direct or descendant) turns the whole batch into one approval card; nothing is deleted", async () => {
    seedTree();
    const mixed = await post("/api/docs/batch", { action: "delete", ids: ["doc_fc_plain", "doc_fc_foreign"] });
    expect(mixed.json).toMatchObject({ ok: false, status: "confirmation_required", code: "FORBIDDEN_NEEDS_APPROVAL" });
    expect(String(mixed.json.message)).toContain("好友文档");
    expect(has("doc_fc_plain") && has("doc_fc_foreign")).toBe(true);

    const withChildren = await post("/api/docs/batch", { action: "delete", ids: ["doc_fc_mine"], deleteChildren: true });
    expect(withChildren.json.status).toBe("confirmation_required");
    expect(has("doc_fc_mine") && has("doc_fc_child")).toBe(true);

    const ok = await post("/api/docs/batch", { action: "delete", ids: ["doc_fc_plain"], actorUserId: "u_friend" });
    expect(ok.json.ok).toBe(true);
    expect(has("doc_fc_plain")).toBe(false);
    const trashed = srv.store.vault!.getTrashGroup("doc_fc_plain")[0]!;
    expect(JSON.stringify(trashed)).not.toContain("u_friend");
  });

  it("a bot without doc-write permission needs approval to batch delete its owner's docs", async () => {
    seedTree();
    const botId = addBot(false);
    const out = await post(
      "/api/docs/batch",
      { action: "delete", ids: ["doc_fc_plain"] },
      { [MCP_SESSION_HEADER]: issueMcpSessionToken(botId, "") },
    );
    expect(out.json.status).toBe("confirmation_required");
    expect(has("doc_fc_plain")).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Astra rework round 2 · #1 bot doc-write inside the roots, #2 approval spent at commit, #3 reparented children */
/* ------------------------------------------------------------------ */

const attachmentFiles = () => {
  const dir = path.join(dataDir, "attachments");
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
};

describe("file-center · upload-local inside the roots still needs the bot's doc-write right", () => {
  it("a bot without doc-write gets an ActionCard first; pending / denied write neither attachment nor doc", async () => {
    await post("/api/folders", { name: "FC", rootPath: mountedDir });
    fs.writeFileSync(path.join(mountedDir, "plan.md"), "# plan", "utf8");
    const botId = addBot(false);
    const headers = { [MCP_SESSION_HEADER]: issueMcpSessionToken(botId, "") };
    const filePath = path.join(mountedDir, "plan.md");
    const docsBefore = srv.store.getSnapshot().docs.length;
    const attsBefore = attachmentFiles();

    const first = await post("/api/docs/upload-local", { filePath }, headers);
    expect(first.json).toMatchObject({ ok: false, status: "confirmation_required", code: "FORBIDDEN_NEEDS_APPROVAL" });
    const cardId = (first.json.actionCard as { id: string }).id;
    expect(attachmentFiles()).toEqual(attsBefore);
    expect(srv.store.getSnapshot().docs.length).toBe(docsBefore);

    expect((await post("/api/docs/upload-local", { filePath, approvedCardId: cardId }, headers)).json.code).toBe("APPROVAL_PENDING");
    expect(attachmentFiles()).toEqual(attsBefore);

    setCardStatus(cardId, "denied");
    const denied = await post("/api/docs/upload-local", { filePath, approvedCardId: cardId }, headers);
    expect(denied.status).toBe(409);
    expect(denied.json.code).toBe("APPROVAL_DENIED");
    expect(attachmentFiles()).toEqual(attsBefore);
    expect(srv.store.getSnapshot().docs.length).toBe(docsBefore);
  });

  it("approved once → exactly one import; a bot with doc-write imports from a root directly", async () => {
    await post("/api/folders", { name: "FC", rootPath: mountedDir });
    fs.writeFileSync(path.join(mountedDir, "plan.md"), "# plan", "utf8");
    const botId = addBot(false);
    const headers = { [MCP_SESSION_HEADER]: issueMcpSessionToken(botId, "") };
    const filePath = path.join(mountedDir, "plan.md");
    const cardId = ((await post("/api/docs/upload-local", { filePath }, headers)).json.actionCard as { id: string }).id;
    setCardStatus(cardId, "approved_once");
    const docsBefore = srv.store.getSnapshot().docs.length;
    expect((await post("/api/docs/upload-local", { filePath, approvedCardId: cardId }, headers)).json.ok).toBe(true);
    expect(srv.store.getSnapshot().docs.length).toBe(docsBefore + 1);
    const atts = attachmentFiles();
    const reused = await post("/api/docs/upload-local", { filePath, approvedCardId: cardId }, headers);
    expect(reused.json.ok).toBe(false);
    expect(attachmentFiles()).toEqual(atts);

    const writer = addBot(true);
    const direct = await post("/api/docs/upload-local", { filePath }, { [MCP_SESSION_HEADER]: issueMcpSessionToken(writer, "") });
    expect(direct.json.ok).toBe(true);
  });
});

describe("file-center · a one-time import approval is spent only when the doc commits", () => {
  async function approvedOutsideImport() {
    const botId = addBot(true);
    fs.writeFileSync(path.join(outsideDir, "export.csv"), "a,b\n1,2\n", "utf8");
    const headers = { [MCP_SESSION_HEADER]: issueMcpSessionToken(botId, "") };
    const filePath = path.join(outsideDir, "export.csv");
    const cardId = ((await post("/api/docs/upload-local", { filePath }, headers)).json.actionCard as { id: string }).id;
    setCardStatus(cardId, "approved_once");
    return { headers, filePath, cardId };
  }

  it("a failed copy leaves the card usable and no attachment behind", async () => {
    const { headers, filePath, cardId } = await approvedOutsideImport();
    const attDir = path.join(dataDir, "attachments");
    fs.mkdirSync(attDir, { recursive: true });
    const docsBefore = srv.store.getSnapshot().docs.length;
    fs.chmodSync(attDir, 0o500);
    try {
      const failed = await post("/api/docs/upload-local", { filePath, approvedCardId: cardId }, headers);
      expect(failed.json.ok).toBe(false);
    } finally {
      fs.chmodSync(attDir, 0o700);
    }
    expect(attachmentFiles()).toEqual([]);
    expect(srv.store.getSnapshot().docs.length).toBe(docsBefore);
    const retry = await post("/api/docs/upload-local", { filePath, approvedCardId: cardId }, headers);
    expect(retry.json.ok).toBe(true);
    expect(srv.store.getSnapshot().docs.length).toBe(docsBefore + 1);
  });

  it("a failed doc transaction removes only this import's attachment and keeps the card usable", async () => {
    const { headers, filePath, cardId } = await approvedOutsideImport();
    fs.mkdirSync(path.join(dataDir, "attachments"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "attachments", "att_keep-other.txt"), "other", "utf8");
    const docsBefore = srv.store.getSnapshot().docs.length;
    const store = srv.store as unknown as { mutate: (label: string, fn: unknown) => unknown };
    const original = store.mutate.bind(store);
    store.mutate = (label: string, fn: unknown) => {
      if (label === "doc_uploaded_local") throw new Error("simulated commit failure");
      return original(label, fn);
    };
    try {
      const failed = await post("/api/docs/upload-local", { filePath, approvedCardId: cardId }, headers);
      expect(failed.json.ok).toBe(false);
    } finally {
      store.mutate = original;
    }
    expect(attachmentFiles()).toEqual(["att_keep-other.txt"]);
    expect(srv.store.getSnapshot().docs.length).toBe(docsBefore);
    const retry = await post("/api/docs/upload-local", { filePath, approvedCardId: cardId }, headers);
    expect(retry.json.ok).toBe(true);
    expect(srv.store.getSnapshot().docs.length).toBe(docsBefore + 1);
  });
});

describe("file-center · batch delete without children authorizes the re-parented survivors", () => {
  function seed() {
    srv.store.mutate("test_reparent", (snap) => {
      const base = { kind: "doc", ownerName: "", projectId: null, groupId: null, visibility: "private", grants: [], content: "", createdBy: "user", createdAt: 1, updatedAt: 1 };
      snap.docs.unshift(
        ...([
          { ...base, id: "doc_rp_folder", title: "我的文件夹", kind: "folder", ownerId: snap.me.id, parentId: null },
          { ...base, id: "doc_rp_foreign", title: "好友共享子文档", ownerId: "u_friend", ownerNodeId: "node_friend", isRemoteShared: true, parentId: "doc_rp_folder" },
          { ...base, id: "doc_rp_folder2", title: "我的文件夹二", kind: "folder", ownerId: snap.me.id, parentId: null },
          { ...base, id: "doc_rp_mine", title: "我的子文档", ownerId: snap.me.id, parentId: "doc_rp_folder2" },
        ] as unknown as DocItem[]),
      );
    });
  }
  const doc = (id: string) => srv.store.getSnapshot().docs.find((d) => d.id === id);

  it("a survivor the caller cannot write blocks the batch; nothing is deleted or moved", async () => {
    seed();
    const out = await post("/api/docs/batch", { action: "delete", ids: ["doc_rp_folder"], deleteChildren: false });
    expect(out.json).toMatchObject({ ok: false, status: "confirmation_required", code: "FORBIDDEN_NEEDS_APPROVAL" });
    expect(String(out.json.message)).toContain("好友共享子文档");
    expect(doc("doc_rp_folder")).toBeTruthy();
    expect(doc("doc_rp_foreign")?.parentId).toBe("doc_rp_folder");
  });

  it("writable survivors are re-parented as before", async () => {
    seed();
    const out = await post("/api/docs/batch", { action: "delete", ids: ["doc_rp_folder2"], deleteChildren: false });
    expect(out.json.ok).toBe(true);
    expect(doc("doc_rp_folder2")).toBeUndefined();
    expect(doc("doc_rp_mine")?.parentId).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* Astra rework round 3 · #2 every byte route: identity + doc ACL + real path + inert active content          */
/* ------------------------------------------------------------------ */

describe("file-center · preview-html and raw reads are gated like attachments", () => {
  it("Office preview HTML needs a trusted caller (doc, attachment and path forms)", async () => {
    const { attId, doc } = seedAttachmentDoc();
    for (const q of [`docId=${doc.id}`, `attachmentId=${attId}`]) {
      const out = await get(`/api/files/preview-html?${q}`, lan());
      expect(out.status, q).toBe(401);
      expect(out.json.code).toBe("PAIRING_REQUIRED");
    }
  });

  it("an attachment served by id must really live inside the attachments directory (no symlink escape)", async () => {
    const attDir = path.join(dataDir, "attachments");
    fs.mkdirSync(attDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, "secret.txt"), "TOP-SECRET", "utf8");
    fs.symlinkSync(path.join(outsideDir, "secret.txt"), path.join(attDir, "att_evil-note.txt"));
    const byId = await get("/api/attachments/att_evil/note.txt");
    expect(byId.status).toBe(404);
    expect(byId.text).not.toContain("TOP-SECRET");
    const raw = await get("/api/files/raw?attachmentId=att_evil");
    expect(raw.text).not.toContain("TOP-SECRET");
  });
});

describe("file-center · active content is never rendered from a file route", () => {
  function seedActive() {
    const attDir = path.join(dataDir, "attachments");
    fs.mkdirSync(attDir, { recursive: true });
    fs.writeFileSync(path.join(attDir, "att_html1-page.html"), "<script>alert(1)</script>", "utf8");
    fs.writeFileSync(path.join(attDir, "att_svg1-logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "utf8");
    fs.writeFileSync(path.join(attDir, "att_png1-pic.png"), "png", "utf8");
  }
  const inert = (h: Headers) => {
    expect(h.get("x-content-type-options")).toBe("nosniff");
    expect(h.get("content-security-policy") ?? "").toMatch(/sandbox/);
  };

  it("HTML / SVG attachments come back as downloads with nosniff + CSP sandbox; images stay inline", async () => {
    seedActive();
    const html = await get("/api/attachments/att_html1/page.html");
    expect(html.status).toBe(200);
    expect(html.headers.get("content-disposition") ?? "").toMatch(/^attachment/);
    inert(html.headers);
    const svg = await get("/api/attachments/att_svg1/logo.svg");
    inert(svg.headers);
    expect(svg.headers.get("content-disposition") ?? "").toMatch(/^attachment/);
    const png = await get("/api/attachments/att_png1/pic.png");
    expect(png.headers.get("x-content-type-options")).toBe("nosniff");
    expect(png.headers.get("content-disposition") ?? "inline").not.toMatch(/^attachment/);
    const direct = await get("/api/attachments/att_html1-page.html");
    expect(direct.headers.get("content-disposition") ?? "").toMatch(/^attachment/);
    inert(direct.headers);
  });

  it("raw reads of HTML / SVG from a mounted folder are forced to attachment even without download=1", async () => {
    await post("/api/folders", { name: "FC", rootPath: mountedDir });
    fs.writeFileSync(path.join(mountedDir, "index.html"), "<script>alert(1)</script>", "utf8");
    const out = await get(`/api/files/raw?path=${encodeURIComponent(path.join(mountedDir, "index.html"))}`);
    expect(out.status).toBe(200);
    expect(out.headers.get("content-disposition") ?? "").toMatch(/^attachment/);
    inert(out.headers);
    const ranged = await get(`/api/files/raw?path=${encodeURIComponent(path.join(mountedDir, "index.html"))}`, { range: "bytes=0-3" });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-disposition") ?? "").toMatch(/^attachment/);
    inert(ranged.headers);
  });
});
