import { toLegacyCapsule } from "@3pace/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addFilesToProjectContext, ATTACH_CAPSULES_EVENT, buildAiShareText, buildFileCapsule, deliverFilesToAi, sendFilesToAi } from "../fileCapsules";
import type { FileRow } from "../vfs";

const docRow: FileRow = {
  id: "doc:d1", source: "doc", name: "季度报表.xlsx", isFolder: false, previewKind: "spreadsheet", ext: "xlsx",
  updatedAt: 1, sizeBytes: 10, docId: "d1", docKind: "file",
};
const localRow: FileRow = {
  id: "local:m1:src/a.ts", source: "local", name: "a.ts", isFolder: false, previewKind: "text", ext: "ts",
  updatedAt: null, sizeBytes: null, mountedFolderId: "m1", path: "/Users/x/repo/src/a.ts",
};
const folderRow: FileRow = {
  id: "doc:f1", source: "doc", name: "合同", isFolder: true, previewKind: "folder", ext: "", updatedAt: 1, sizeBytes: null, docId: "f1",
};

describe("file capsules", () => {
  afterEach(() => vi.restoreAllMocks());

  it("builds v1 EditorSelectionCapsules for hosted files, local files and folders", () => {
    expect(buildFileCapsule(docRow, { headVersionId: "v9", pathLabel: "财务/季度报表.xlsx" })).toEqual({
      v: 1, editorKind: "file", targetId: "d1", source: "doc", title: "季度报表.xlsx", baseVersionId: "v9",
      anchor: { kind: "file", relativePath: "财务/季度报表.xlsx" }, excerpt: "", label: "季度报表.xlsx",
    });
    const local = buildFileCapsule(localRow);
    expect(local).toMatchObject({ source: "local", targetId: "/Users/x/repo/src/a.ts", anchor: { kind: "file", relativePath: "src/a.ts" } });
    expect(buildFileCapsule(folderRow)!.label).toBe("合同/");
    expect(toLegacyCapsule(local!)).toEqual({ targetKind: "local_file", targetId: "/Users/x/repo/src/a.ts", title: "a.ts", selectionLabel: "a.ts", editor: expect.objectContaining({ targetId: "/Users/x/repo/src/a.ts" }) });
  });

  it("refuses rows that cannot be addressed (archive entries, missing ids)", () => {
    expect(buildFileCapsule({ ...docRow, docId: undefined })).toBeNull();
    expect(buildFileCapsule({ ...docRow, source: "archive" })).toBeNull();
  });

  it("message text carries the intent and a count only — no names, ids, paths or capsule JSON", () => {
    const caps = [buildFileCapsule(docRow)!, buildFileCapsule(localRow)!];
    const text = buildAiShareText(caps, "audit");
    expect(text).toContain("交叉审计");
    expect(text).toContain("2 个附带文件");
    for (const leak of ["季度报表.xlsx", "a.ts", "d1", "/Users/x/repo/src/a.ts", "3pace-capsules", "targetId", "{"]) {
      expect(text).not.toContain(leak);
    }
    expect(buildAiShareText(caps.slice(0, 1), "convert_sheet")).toContain("可编辑表格");
  });

  it("dispatches both the share event (chat composer) and the capsule event", () => {
    const target = new EventTarget();
    const seen: string[] = [];
    target.addEventListener("3pace:incoming-share", (e) => seen.push((e as CustomEvent).detail.source));
    target.addEventListener(ATTACH_CAPSULES_EVENT, (e) => seen.push(String((e as CustomEvent).detail.capsules.length)));
    expect(sendFilesToAi([docRow], "context", { target })).toEqual({ ok: true, count: 1 });
    expect(seen).toEqual(["file-center", "1"]);
    expect(sendFilesToAi([{ ...docRow, docId: undefined }], "context", { target })).toEqual({ ok: false, count: 0 });
  });
});

describe("deliverFilesToAi · structured delivery to the chat consumer", () => {
  it("sends one message with the Track 0 capsule (head version resolved) instead of a share-text detour", async () => {
    const target = new EventTarget();
    const shares: unknown[] = [];
    target.addEventListener("3pace:incoming-share", (e) => shares.push(e));
    const attached: unknown[] = [];
    target.addEventListener(ATTACH_CAPSULES_EVENT, (e) => attached.push((e as CustomEvent).detail));
    const sendMessage = vi.fn(async () => true);
    const resolveHeadVersion = vi.fn(async (id: string) => (id === "d1" ? "v_head_d1" : null));
    const onOpened = vi.fn();
    const out = await deliverFilesToAi([docRow, localRow, folderRow], "audit", { threadId: "th_ai", sendMessage, resolveHeadVersion, onOpened, target });
    expect(out).toEqual({ ok: true, count: 3, via: "chat" });
    expect(resolveHeadVersion.mock.calls.map((c) => c[0]).sort()).toEqual(["d1", "f1"]);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [threadId, text, opts] = sendMessage.mock.calls[0] as unknown as [string, string, { contextCapsule: unknown }];
    expect(threadId).toBe("th_ai");
    expect(opts.contextCapsule).toEqual(toLegacyCapsule(buildFileCapsule(docRow, { headVersionId: "v_head_d1" })!));
    expect(text).not.toContain("季度报表.xlsx");
    expect(text).not.toContain(localRow.path!);
    const sent = (sendMessage.mock.calls[0] as unknown as [string, string, { contextCapsules: Array<{ baseVersionId: string | null }> }])[2];
    expect(sent.contextCapsules[0]!.baseVersionId).toBe("v_head_d1");
    expect(shares).toHaveLength(0);
    expect(attached).toHaveLength(1);
    expect(onOpened).toHaveBeenCalledWith(expect.stringContaining("3 个文件"));
  });

  it("hands EVERY structured capsule (target + base version) to the chat message, not only the first", async () => {
    const sendMessage = vi.fn(async () => true);
    const resolveHeadVersion = vi.fn(async (id: string) => `v_${id}`);
    await deliverFilesToAi([docRow, localRow, folderRow], "audit", { threadId: "th_ai", sendMessage, resolveHeadVersion, target: new EventTarget() });
    const opts = (sendMessage.mock.calls[0] as unknown as [string, string, { contextCapsules?: Array<{ targetId: string; baseVersionId: string | null }> }])[2];
    expect(opts.contextCapsules?.map((c) => [c.targetId, c.baseVersionId])).toEqual([
      ["d1", "v_d1"],
      [localRow.path, null],
      ["f1", "v_f1"],
    ]);
  });

  it("uses a known live head without a lookup and tolerates a failing resolver", async () => {
    const sendMessage = vi.fn(async () => true);
    const resolveHeadVersion = vi.fn(async () => {
      throw new Error("offline");
    });
    await deliverFilesToAi([docRow], "context", { threadId: "t", sendMessage, resolveHeadVersion, knownHeads: { d1: "v_live" }, target: new EventTarget() });
    expect(resolveHeadVersion).not.toHaveBeenCalled();
    type Call = [string, string, { contextCapsules: Array<{ baseVersionId: string | null }> }];
    expect((sendMessage.mock.calls[0] as unknown as Call)[2].contextCapsules[0]!.baseVersionId).toBe("v_live");
    await deliverFilesToAi([{ ...docRow, docId: "d2" }], "context", { threadId: "t", sendMessage, resolveHeadVersion, target: new EventTarget() });
    expect((sendMessage.mock.calls[1] as unknown as Call)[2].contextCapsules[0]!.baseVersionId).toBeNull();
  });

  it("falls back to the composer share channel only when no AI thread exists", async () => {
    const target = new EventTarget();
    const shares: Array<{ text: string; contextCapsules?: unknown[] }> = [];
    target.addEventListener("3pace:incoming-share", (e) => shares.push((e as CustomEvent).detail));
    const sendMessage = vi.fn();
    const out = await deliverFilesToAi([docRow, localRow], "context", { threadId: null, sendMessage, target });
    expect(out.via).toBe("share");
    expect(sendMessage).not.toHaveBeenCalled();
    expect(shares).toHaveLength(1);
    // the composer channel carries the capsules as a structured field, never inside the text
    expect(shares[0]!.contextCapsules).toHaveLength(2);
    expect(shares[0]!.text).not.toContain(localRow.path!);
    expect(shares[0]!.text).not.toContain("季度报表.xlsx");
  });
});

describe("explicitAiThread · only an explicitly selected session receives files", () => {
  const snap = {
    groups: [{ threadId: "g1" }],
    bots: [{ dmThreadId: "b1" }],
    threads: [{ id: "t1" }],
  };
  it("never falls back to the first group / bot / thread", async () => {
    const { explicitAiThread } = await import("../useFileAiDelivery");
    expect(explicitAiThread("", snap)).toBeNull();
  });
  it("accepts the selected docs-AI thread only while it still exists", async () => {
    const { explicitAiThread } = await import("../useFileAiDelivery");
    expect(explicitAiThread("b1", snap)).toBe("b1");
    expect(explicitAiThread("g1", snap)).toBe("g1");
    expect(explicitAiThread("gone", snap)).toBeNull();
  });
});

describe("addFilesToProjectContext · 加入项目上下文 is a real project write", () => {
  it("posts only hosted docs and reports skipped / approval outcomes", async () => {
    const post = vi.fn(async () => ({ ok: true, added: ["d1"], rejected: [] }));
    const out = await addFilesToProjectContext([docRow, localRow, folderRow], "proj_1", post);
    expect(post).toHaveBeenCalledWith({ projectId: "proj_1", docIds: ["d1"] });
    expect(out).toEqual({ ok: true, added: 1, skipped: 2, skippedReasons: [] });

    const denied = await addFilesToProjectContext([docRow], "proj_1", async () => ({ ok: false, code: "FORBIDDEN_NEEDS_APPROVAL" }));
    expect(denied).toMatchObject({ ok: false, needsApproval: true });
    const none = vi.fn();
    expect(await addFilesToProjectContext([localRow], "proj_1", none)).toMatchObject({ ok: false });
    expect(none).not.toHaveBeenCalled();
  });
});
