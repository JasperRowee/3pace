import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TaskLineItem } from "@3pace/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  extractDocRefsFromToolResult,
  mergeDocRefs,
  mirrorStepsToLiveTaskCardInDraft,
  syncToolEventToTaskLineInDraft,
} from "../ai/runner.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { rewriteMiniAppProxyHtml } from "../routes-p2p-miniapp.ts";
import {
  createWorkspaceDoc,
  importLocalFilesToDocs,
  listWorkspaceDocs,
  updateWorkspaceDoc,
} from "../tool-registry.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

describe("Track 4 Wave — Native Folders, AI DocRefs, MiniApp Duo SDK, Subagent TaskCard Sync", () => {
  it("1. Folder creation, nested folders, cycle guard, batch move_folder, and safe vs recursive delete", () => {
    const dir = makeTempDir("3pace-folders-");
    const store = new ThreePaceStore(dir);
    const crud = handleAssetAndStudioMutations(store);

    // Create root folder & nested folder & doc inside nested folder
    const rootRes = crud.createDoc({ title: "Root Folder", kind: "folder" });
    expect(rootRes.ok).toBe(true);
    expect(rootRes.doc.kind).toBe("folder");
    expect(rootRes.doc.parentId).toBeNull();

    const childFolderRes = crud.createDoc({
      title: "Nested Folder",
      kind: "folder",
      parentId: rootRes.doc.id,
    });
    expect(childFolderRes.ok).toBe(true);
    expect(childFolderRes.doc.parentId).toBe(rootRes.doc.id);

    const leafDocRes = crud.createDoc({
      title: "Spec Doc",
      kind: "doc",
      parentId: childFolderRes.doc.id,
      content: "hello",
    });
    expect(leafDocRes.ok).toBe(true);
    expect(leafDocRes.doc.parentId).toBe(childFolderRes.doc.id);

    // Reject creating a doc with a non-folder parentId
    expect(() =>
      crud.createDoc({ title: "Bad Child", kind: "doc", parentId: leafDocRes.doc.id }),
    ).toThrow(/not a folder/i);

    // Cycle guard: cannot move root folder into itself or its descendant
    expect(() => crud.patchDoc(rootRes.doc.id, { parentId: rootRes.doc.id })).toThrow(/descendant|itself/i);
    expect(() => crud.patchDoc(rootRes.doc.id, { parentId: childFolderRes.doc.id })).toThrow(/descendant|itself/i);

    // Batch move_folder: moves leaf doc to root, skips invalid circular move of root into childFolder
    const batchMove = crud.batchDocs({
      ids: [rootRes.doc.id, leafDocRes.doc.id],
      action: "move_folder",
      parentId: childFolderRes.doc.id,
    });
    expect(batchMove.ok).toBe(true);
    expect("updatedIds" in batchMove && batchMove.updatedIds).toEqual([leafDocRes.doc.id]);

    // Safe folder deletion (deleteChildren: false by default): reparents children to deleted folder's parentId
    const safeDelete = crud.deleteDoc(childFolderRes.doc.id);
    expect(safeDelete.ok).toBe(true);
    expect(safeDelete.deletedIds).toEqual([childFolderRes.doc.id]);
    const snapAfterSafe = store.getSnapshot();
    const reparentedLeaf = snapAfterSafe.docs.find((d) => d.id === leafDocRes.doc.id);
    expect(reparentedLeaf).toBeDefined();
    expect(reparentedLeaf?.parentId).toBe(rootRes.doc.id);

    // Recursive folder deletion (deleteChildren: true): deletes folder AND descendants
    const sub2 = crud.createDoc({ title: "Sub 2", kind: "folder", parentId: rootRes.doc.id });
    const deepDoc = crud.createDoc({ title: "Deep Doc", kind: "doc", parentId: sub2.doc.id });
    const recDelete = crud.deleteDoc(rootRes.doc.id, { deleteChildren: true });
    expect(recDelete.ok).toBe(true);
    expect(new Set(recDelete.deletedIds)).toEqual(
      new Set([rootRes.doc.id, leafDocRes.doc.id, sub2.doc.id, deepDoc.doc.id]),
    );
    const snapAfterRec = store.getSnapshot();
    expect(snapAfterRec.docs.find((d) => d.id === rootRes.doc.id)).toBeUndefined();
    expect(snapAfterRec.docs.find((d) => d.id === deepDoc.doc.id)).toBeUndefined();

    // Local directory import preserves subdirectory hierarchy as native folders
    const importRoot = makeTempDir("3pace-import-tree-");
    fs.mkdirSync(path.join(importRoot, "design", "v2"), { recursive: true });
    fs.writeFileSync(path.join(importRoot, "top.md"), "# Top", "utf8");
    fs.writeFileSync(path.join(importRoot, "design", "v2", "notes.md"), "# Notes", "utf8");
    const targetFolder = createWorkspaceDoc(store, { title: "Imported Root", kind: "folder" });
    expect(targetFolder.ok).toBe(true);
    if (!targetFolder.ok) return;
    const imported = importLocalFilesToDocs(store, {
      paths: [importRoot],
      parentId: targetFolder.fullDoc.id,
    });
    expect(imported.ok).toBe(true);
    expect(imported.importedCount).toBe(2);
    expect(imported.docRefs && imported.docRefs.length).toBeGreaterThanOrEqual(2);
    const allDocs = listWorkspaceDocs(store, { limit: 100 });
    const designFolder = allDocs.docs.find((d) => d.kind === "folder" && d.title === "design");
    const v2Folder = allDocs.docs.find((d) => d.kind === "folder" && d.title === "v2");
    const notesDoc = allDocs.docs.find((d) => d.kind === "doc" && d.title === "notes");
    expect(designFolder?.parentId).toBe(targetFolder.fullDoc.id);
    expect(v2Folder?.parentId).toBe(designFolder?.id);
    expect(notesDoc?.parentId).toBe(v2Folder?.id);
  });

  it("2. create_doc / update_doc return docRef and extractDocRefsFromToolResult / mergeDocRefs dedupe", () => {
    const dir = makeTempDir("3pace-docrefs-");
    const store = new ThreePaceStore(dir);

    const created = createWorkspaceDoc(store, {
      title: "Release Notes",
      kind: "doc",
      content: "v1",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.payload.docRef).toEqual({
      docId: created.fullDoc.id,
      title: "Release Notes",
      kind: "doc",
      action: "created",
    });

    const updated = updateWorkspaceDoc(store, {
      docId: created.fullDoc.id,
      newTitle: "Release Notes v2",
      appendContent: "v2",
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.payload.docRef).toEqual({
      docId: created.fullDoc.id,
      title: "Release Notes v2",
      kind: "doc",
      action: "updated",
    });

    // Extract from JSON string & wrapper object
    const fromCreate = extractDocRefsFromToolResult(JSON.stringify({ ok: true, data: created.payload }));
    const fromUpdate = extractDocRefsFromToolResult(updated.payload);
    expect(fromCreate).toHaveLength(1);
    expect(fromUpdate).toHaveLength(1);

    // Dedupe by docId: prefers "created" over "updated" while updating title
    const merged = mergeDocRefs(fromCreate, fromUpdate);
    expect(merged).toEqual([
      {
        docId: created.fullDoc.id,
        title: "Release Notes v2",
        kind: "doc",
        action: "created",
      },
    ]);
  });

  it("3. rewriteMiniAppProxyHtml injects valid ES5 window.threePaceApp.duo SDK shim", () => {
    const html = "<!doctype html><html><head><title>App</title></head><body>Hi</body></html>";
    const rewritten = rewriteMiniAppProxyHtml(html, "/api/mini-apps/app_duo_1/proxy", "tok_123", "app_duo_1");

    expect(rewritten).toContain("window.threePaceApp=");
    expect(rewritten).toContain("duo:{");
    expect(rewritten).toContain("getLayout:function()");
    expect(rewritten).toContain("onLayoutChange:function(cb)");
    expect(rewritten).toContain("setRailItems:function(items,opts)");
    expect(rewritten).toContain("clearRailItems:function()");
    expect(rewritten).toContain("onRailSelect:function(cb)");
    expect(rewritten).toContain('type:"3pace:duo:ready"');
    expect(rewritten).toContain("3pace:duo:layout");
    expect(rewritten).toContain("3pace:duo:railSelect");
    expect(rewritten).toContain("--tp-duo-rail-width");
    expect(rewritten).toContain("data-3pace-duo");

    // Verify injected inline script has zero syntax errors
    const scriptMatch = rewritten.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeTruthy();
    expect(() => new Function(scriptMatch![1]!)).not.toThrow();
  });

  it("4. mirrorStepsToLiveTaskCardInDraft mirrors subagents into liveTaskCard.workers & P2P thread lazily creates card", () => {
    const dir = makeTempDir("3pace-subagents-");
    const store = new ThreePaceStore(dir);
    const snap = store.getSnapshot();
    const bot = {
      id: "bot_lead_1",
      name: "LeadBot",
      title: "Lead",
      ownerId: snap.me.id,
      ownerName: snap.me.name,
      ownerDeviceName: snap.me.deviceName,
      engine: "codex" as const,
      model: "gpt-5.3-codex",
      memoryGeneral: "",
      memoryOwnerPrivate: "",
      systemPrompt: "",
      callPolicy: {
        allowedCallers: ["*"],
        allowChatAndRead: true,
        allowDocAndSheetWrite: true,
        allowShellExecution: false,
        allowMiniAppWrite: false,
        allowBrowserControl: false,
        exposeOwnerPrivateMemoryInGroups: false,
      },
      skillIds: [],
      busy: false,
      dmThreadId: "th_dm_lead_1",
      createdAt: Date.now(),
    };
    snap.bots.push(bot);
    const groupThreadId = "th_p2p_grp_1";

    snap.groups.push({
      id: "grp_p2p_1",
      name: "Shared Group",
      memberFriendIds: ["fr_alice"],
      memberBotIds: [bot.id],
      defaultResponder: { kind: "bot", botId: bot.id },
      threadId: groupThreadId,
      createdAt: Date.now(),
    });
    snap.threads.push({
      id: groupThreadId,
      kind: "group",
      targetId: "grp_p2p_1",
      title: "Shared Group",
      pinned: false,
      hidden: false,
      unreadCount: 0,
      lastMessagePreview: "",
      lastMessageAt: Date.now(),
    });

    // Lazily creates liveTaskCard + task_card message in P2P-shared group when subagent starts
    const synced = syncToolEventToTaskLineInDraft(snap, groupThreadId, null, bot.id, {
      name: "invoke_subagent",
      state: "running",
      toolUseId: "tu_sub_1",
      input: { Role: "Researcher", Prompt: "Check API docs" },
    });
    expect(synced).toBe(true);
    const tl = snap.taskLines.find((t) => t.threadId === groupThreadId) as TaskLineItem;
    expect(tl).toBeDefined();
    expect(tl.liveTaskCard).toBeTruthy();
    expect(tl.liveTaskCard?.workers).toHaveLength(1);
    expect(tl.liveTaskCard?.workers?.[0]).toMatchObject({
      id: "subagent_tu_sub_1",
      role: "Researcher",
      status: "running",
    });
    const cardMsg = (snap.messagesByThread[groupThreadId] ?? []).find(
      (m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === tl.id,
    );
    expect(cardMsg).toBeDefined();
    expect(cardMsg?.liveTaskCard?.workers).toHaveLength(1);

    // Preserves existing workflow/parallel workers when mirroring subagents
    tl.liveTaskCard!.workers!.unshift({
      id: "wf_worker_1",
      role: "Architect",
      engine: bot.engine,
      model: bot.model,
      task: "Design schema",
      status: "done",
    });
    tl.subagents[0]!.status = "done";
    const updatedCard = mirrorStepsToLiveTaskCardInDraft(snap, groupThreadId, tl, Date.now());
    expect(updatedCard).toBeDefined();
    expect(updatedCard?.liveTaskCard?.workers?.map((w) => w.id)).toEqual([
      "wf_worker_1",
      "subagent_tu_sub_1",
    ]);
    expect(updatedCard?.liveTaskCard?.workers?.[1]?.status).toBe("done");
  });
});
