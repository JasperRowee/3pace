import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deckToLegacySlides, isSlideContent, legacyToDeck, serializeDeck } from "@3pace/canvas-core";
import { applySheetWorkbookPatch, docContentFingerprint, sheetWorkbookFingerprint, validateSheetWorkbookPatch, workbookNewConditionalFormatsProblem } from "@3pace/shared";
import {
  type AppBootstrapSnapshot,
  type Bot,
  type CoreWorkflowRhythm,
  type DocItem,
  type FileAccessGrant,
  type FileAccessLevel,
  type McpServerItem,
  type Message,
  type MiniAppItem,
  type MountedFolder,
  type RoutineItem,
  type SheetTab,
  type SkillItem,
  type SkillModelRule,
  type SkillOverrideAction,
  type ThinkingModulePreset,
  type UnifiedDocPage,
  type UnifiedDocPageKind,
  type WorkflowDefinition,
  type WorkflowStepDef,
  canFileAccessManage,
  canFileAccessWrite,
  inferMiniAppKind,
  normalizeDesignFirstMode,
  normalizeFileAccessLevel,
} from "@3pace/shared";
import type { StoreHelpers, ThreePaceStore } from "./db.ts";
import { serializeSheetSummary } from "./seed-sheets.ts";
import { isLegacyWorkbenchPath } from "./legacy-paths.ts";
import { redactSecrets, redactSecretsInText } from "./fs-ops.ts";
import {
  checkFileAccess,
  checkProjectContentPolicy,
  createActionCardAndNeedsYou,
  getUserProjectIds,
  makeId,
  normalizeNodeId,
} from "./permissions.ts";
import { notifyPairedMobiles } from "./runtime/push-notify.ts";
import { loadUserSettings } from "./runtime/settings-store.ts";
import { createDefaultCoreWorkflows } from "./seed-studio.ts";

export { redactSecrets, redactSecretsInText };

function slugifySkillName(raw: string): string {
  const ascii = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return ascii || makeId("skill").replace(/_/g, "-");
}

function sanitizeSkillModelRules(raw: unknown): SkillModelRule[] {
  if (!Array.isArray(raw)) return [];
  const validActions = new Set<SkillOverrideAction>(["replace", "omit", "append"]);
  const out: SkillModelRule[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Partial<SkillModelRule>;
    const targetValue = String(item.targetValue ?? "").trim();
    if (!targetValue) continue;
    const targetType = item.targetType === "model" ? "model" : "family";
    const action: SkillOverrideAction = validActions.has(item.action as SkillOverrideAction)
      ? (item.action as SkillOverrideAction)
      : "append";
    out.push({
      id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : makeId("mr"),
      targetType,
      targetValue,
      action,
      ...(item.anchorText !== undefined ? { anchorText: String(item.anchorText) } : {}),
      ...(item.replacementMd !== undefined ? { replacementMd: String(item.replacementMd) } : {}),
    });
  }
  return out;
}

function sanitizeWorkflowSteps(raw: unknown): WorkflowStepDef[] {
  if (!Array.isArray(raw)) return [];
  const out: WorkflowStepDef[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Partial<WorkflowStepDef>;
    const botId = String(item.botId ?? "").trim();
    const title = String(item.title ?? "").trim() || "执行步骤";
    if (!botId) continue;
    out.push({
      id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : makeId("wfst"),
      title,
      botId,
      instruction: String(item.instruction ?? ""),
      ...(typeof item.requireApproval === "boolean" ? { requireApproval: item.requireApproval } : {}),
    });
  }
  return out;
}

/**
 * Board fields generic assignment may never change: the doc kind, ownership, and EVERY input of the effective access
 * decision (`evaluateDocAccess` / `checkFileAccess`): grants, visibility and the project / group membership.
 */
const BOARD_LOCKED_FIELDS = ["kind", "ownerId", "ownerName", "ownerNodeId", "isRemoteShared", "grants", "visibility", "projectId", "groupId"] as const;

export function resolveSafeBot(snap: AppBootstrapSnapshot, botId?: string | null): Bot {
  const found = (botId ? snap.bots.find((b) => b.id === botId) : undefined) ?? snap.bots[0];
  if (found) return found;
  const fallbackId = botId || snap.me.assistantBotId || "bot_system";
  return {
    id: fallbackId,
    name: "系统助手",
    title: "工作区守卫",
    ownerId: snap.me.id,
    ownerName: snap.me.name || "Owner",
    ownerDeviceName: snap.me.deviceName || "Mac",
    engine: "claude",
    model: "claude-opus-4-6",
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
    currentActivity: null,
    dmThreadId: `thr_${fallbackId}`,
    createdAt: Date.now(),
  };
}

function sanitizeFileAccessLevel(raw: unknown): FileAccessLevel {
  if (
    raw === "viewer" ||
    raw === "maintainer" ||
    raw === "admin" ||
    raw === "read" ||
    raw === "write"
  ) {
    return raw;
  }
  return normalizeFileAccessLevel(undefined);
}

function sanitizeFileAccessGrants(raw: unknown): FileAccessGrant[] {
  if (!Array.isArray(raw)) return [];
  const out: FileAccessGrant[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Partial<FileAccessGrant>;
    const targetId = typeof obj.targetId === "string" ? obj.targetId.trim() : "";
    if (!targetId) continue;
    const targetKind: FileAccessGrant["targetKind"] = obj.targetKind === "project" ? "project" : "friend";
    const access: FileAccessGrant["access"] = sanitizeFileAccessLevel(obj.access);
    out.push({
      id: typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : makeId("grant"),
      targetKind,
      targetId,
      targetName: typeof obj.targetName === "string" && obj.targetName.trim() ? obj.targetName.trim() : targetId,
      access,
    });
  }
  return out;
}

function validateParentFolderId(
  docs: DocItem[],
  rawParentId: unknown,
): { ok: true; parentId: string | null } | { ok: false; error: string } {
  if (rawParentId === undefined || rawParentId === null || rawParentId === "") {
    return { ok: true, parentId: null };
  }
  if (typeof rawParentId !== "string") {
    return { ok: false, error: "parentId must be a string or null" };
  }
  const trimmed = rawParentId.trim();
  if (!trimmed) {
    return { ok: true, parentId: null };
  }
  const parent = docs.find((d) => d.id === trimmed);
  if (!parent) {
    return { ok: false, error: `Parent folder not found: ${trimmed}` };
  }
  if (parent.kind !== "folder") {
    return { ok: false, error: `Parent doc is not a folder: ${trimmed}` };
  }
  return { ok: true, parentId: parent.id };
}

function wouldCreateFolderCycle(docs: DocItem[], docId: string, candidateParentId: string | null): boolean {
  if (!candidateParentId) return false;
  if (candidateParentId === docId) return true;
  const byId = new Map(docs.map((d) => [d.id, d]));
  const visited = new Set<string>([docId]);
  let curr: string | null | undefined = candidateParentId;
  while (curr) {
    if (visited.has(curr)) return true;
    visited.add(curr);
    curr = byId.get(curr)?.parentId ?? null;
  }
  return false;
}

/**
 * Track 0: stages docs that are about to be removed from snap.docs into the 30-day trash
 * (same transaction as the removal). Must be called BEFORE the caller filters snap.docs / snap.artifacts.
 */
function stageDocsIntoTrash(
  snap: AppBootstrapSnapshot,
  helpers: StoreHelpers,
  removeIds: Set<string>,
  rootOf: (docId: string) => string,
  deletedBy: { kind: "person" | "bot" | "system" | "p2p"; id?: string | null },
): void {
  if (!helpers.vaultEnabled || removeIds.size === 0) return;
  const entries = [];
  for (let idx = 0; idx < snap.docs.length; idx += 1) {
    const doc = snap.docs[idx]!;
    if (!removeIds.has(doc.id)) continue;
    entries.push({
      doc,
      rootDocId: rootOf(doc.id),
      originalParentId: doc.parentId ?? null,
      originalPosition: idx,
      artifacts: snap.artifacts.filter((a) => a.docId === doc.id),
      deletedBy,
    });
  }
  helpers.trashDocs(entries);
}

function collectDescendantDocIds(docs: DocItem[], rootIds: Iterable<string>): Set<string> {
  const result = new Set<string>();
  const frontier: string[] = [];
  for (const id of rootIds) {
    if (!result.has(id)) {
      result.add(id);
      frontier.push(id);
    }
  }
  while (frontier.length > 0) {
    const parentId = frontier.pop()!;
    for (const d of docs) {
      if (d.parentId === parentId && !result.has(d.id)) {
        result.add(d.id);
        frontier.push(d.id);
      }
    }
  }
  return result;
}

export const MAX_UNIFIED_DOC_PAGES = 50;

const VALID_UNIFIED_PAGE_KINDS = new Set<UnifiedDocPageKind>(["doc", "sheet", "pdf", "pdf_template"]);

export function sanitizeUnifiedPages(raw: unknown): UnifiedDocPage[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: UnifiedDocPage[] = [];
  const seenIds = new Set<string>();
  for (const entry of raw) {
    if (out.length >= MAX_UNIFIED_DOC_PAGES) break;
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Partial<UnifiedDocPage>;
    if (typeof item.kind !== "string" || !VALID_UNIFIED_PAGE_KINDS.has(item.kind as UnifiedDocPageKind)) {
      continue;
    }
    const kind = item.kind as UnifiedDocPageKind;
    let id = typeof item.id === "string" && item.id.trim() ? item.id.trim().slice(0, 128) : makeId("upage");
    if (seenIds.has(id)) {
      id = makeId("upage");
    }
    seenIds.add(id);
    const title = typeof item.title === "string" && item.title.trim() ? item.title.trim().slice(0, 200) : "未命名页面";
    const page: UnifiedDocPage = { id, kind, title };
    if (item.sourceDocId === null) {
      page.sourceDocId = null;
    } else if (typeof item.sourceDocId === "string" && item.sourceDocId.trim()) {
      page.sourceDocId = item.sourceDocId.trim().slice(0, 128);
    }
    if (typeof item.content === "string") {
      page.content = item.content;
    }
    if (Array.isArray(item.sheets)) {
      const validSheets: SheetTab[] = [];
      for (const tabEntry of item.sheets) {
        if (!tabEntry || typeof tabEntry !== "object") continue;
        const tab = tabEntry as Partial<SheetTab>;
        validSheets.push({
          ...tab,
          id: typeof tab.id === "string" && tab.id.trim() ? tab.id.trim() : makeId("tab"),
          title: typeof tab.title === "string" && tab.title.trim() ? tab.title.trim() : "Sheet1",
          frozenRows: typeof tab.frozenRows === "number" && Number.isFinite(tab.frozenRows) ? tab.frozenRows : 0,
          frozenCols: typeof tab.frozenCols === "number" && Number.isFinite(tab.frozenCols) ? tab.frozenCols : 0,
          colWidths: tab.colWidths && typeof tab.colWidths === "object" && !Array.isArray(tab.colWidths) ? tab.colWidths : {},
          rows: Array.isArray(tab.rows) ? tab.rows : [],
        });
      }
      page.sheets = validSheets;
    }
    if (item.pdfUrl === null) {
      page.pdfUrl = null;
    } else if (typeof item.pdfUrl === "string" && item.pdfUrl.trim()) {
      page.pdfUrl = item.pdfUrl.trim();
    }
    if (item.pdfFileName === null) {
      page.pdfFileName = null;
    } else if (typeof item.pdfFileName === "string" && item.pdfFileName.trim()) {
      page.pdfFileName = item.pdfFileName.trim();
    }
    if (item.pdfSizeBytes === null) {
      page.pdfSizeBytes = null;
    } else if (typeof item.pdfSizeBytes === "number" && Number.isFinite(item.pdfSizeBytes) && item.pdfSizeBytes >= 0) {
      page.pdfSizeBytes = item.pdfSizeBytes;
    }
    if (item.icon === null) {
      page.icon = null;
    } else if (typeof item.icon === "string" && item.icon.trim()) {
      page.icon = item.icon.trim().slice(0, 64);
    }
    if (item.coverId === null) {
      page.coverId = null;
    } else if (typeof item.coverId === "string" && item.coverId.trim()) {
      page.coverId = item.coverId.trim().slice(0, 128);
    }
    if (item.subtitle === null) {
      page.subtitle = null;
    } else if (typeof item.subtitle === "string") {
      page.subtitle = item.subtitle.slice(0, 500);
    }
    if (typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt)) {
      page.updatedAt = item.updatedAt;
    }
    out.push(page);
  }
  return out;
}

export function handleAssetAndStudioMutations(store: ThreePaceStore) {
  return {
    createDoc(body: Partial<DocItem> & { category?: string | null; accessGrants?: FileAccessGrant[] }) {
      return store.mutate("doc_created", (snap) => {
        const now = Date.now();
        const parentCheck = validateParentFolderId(snap.docs, body.parentId);
        if (!parentCheck.ok) {
          const err = new Error(parentCheck.error) as Error & { status?: number };
          err.status = 400;
          throw err;
        }
        const rawCategory = typeof body.category === "string" ? body.category.trim() : "";
        const rawGrants = body.accessGrants !== undefined ? body.accessGrants : body.grants;
        const grants = sanitizeFileAccessGrants(rawGrants);
        const hasAccessGrants = Array.isArray(body.accessGrants) && grants.length > 0;
        const hasWorkspaceGrant = grants.some(
          (g) => g.targetKind === "project" || (g.targetKind as string) === "group",
        );
        // Google Workspace model: default private unless explicitly set to "shared" or accessGrants/workspace grants provided
        const defaultVisibility: "private" | "shared" =
          hasAccessGrants || hasWorkspaceGrant ? "shared" : "private";
        const visibility: "private" | "shared" =
          body.visibility === "shared"
            ? "shared"
            : body.visibility === "private"
              ? "private"
              : defaultVisibility;
        let initialContent = body.content ?? "";
        let initialSlides = body.slides;
        if (body.kind === "slide" && body.content === undefined && body.slides === undefined) {
          const starterDeck = legacyToDeck({
            content: "",
            slides: [{ id: makeId("sl"), title: body.title ?? "封面", bullets: ["核心议题"] }],
          }).deck;
          initialContent = serializeDeck(starterDeck);
          initialSlides = deckToLegacySlides(starterDeck);
        } else if (body.kind === "slide" && initialSlides === undefined) {
          initialSlides = [{ id: makeId("sl"), title: body.title ?? "封面", bullets: ["核心议题"] }];
        }
        const sanitizedUnifiedPages =
          body.unifiedPages !== undefined ? sanitizeUnifiedPages(body.unifiedPages) : undefined;
        const doc: DocItem = {
          id: body.id ?? makeId("doc"),
          title: body.title ?? "未命名文稿",
          kind: body.kind ?? "doc",
          ownerId: body.ownerId ?? snap.me.id,
          ownerName: body.ownerName ?? snap.me.name,
          ...(body.sharedByName !== undefined ? { sharedByName: body.sharedByName } : {}),
          ...(body.sharedByFriendId !== undefined ? { sharedByFriendId: body.sharedByFriendId } : {}),
          ...(body.ownerNodeId !== undefined
            ? { ownerNodeId: body.ownerNodeId }
            : snap.me.irohNodeId && !body.isRemoteShared && (!body.ownerId || body.ownerId === snap.me.id)
              ? { ownerNodeId: snap.me.irohNodeId }
              : {}),
          ...(body.isRemoteShared !== undefined ? { isRemoteShared: body.isRemoteShared } : {}),
          projectId: body.projectId ?? null,
          groupId: body.groupId ?? null,
          parentId: parentCheck.parentId,
          ...(rawCategory ? { category: rawCategory } : {}),
          visibility,
          grants,
          content: initialContent,
          sheets: body.sheets ?? (body.kind === "sheet" ? [{ id: makeId("tab"), title: "Sheet1", frozenRows: 1, frozenCols: 0, colWidths: {}, rows: [[{ raw: "A1" }, { raw: "B1" }], [{ raw: "" }, { raw: "" }]] }] : undefined),
          boardNodes: body.boardNodes ?? (body.kind === "board" ? [] : undefined),
          slides: initialSlides,
          ...(sanitizedUnifiedPages !== undefined ? { unifiedPages: sanitizedUnifiedPages } : {}),
          ...(body.pdfUrl !== undefined ? { pdfUrl: typeof body.pdfUrl === "string" && body.pdfUrl.trim() ? body.pdfUrl.trim() : null } : {}),
          ...(body.pdfAttachmentId !== undefined
            ? { pdfAttachmentId: typeof body.pdfAttachmentId === "string" && body.pdfAttachmentId.trim() ? body.pdfAttachmentId.trim() : null }
            : {}),
          ...(body.pdfFileName !== undefined
            ? { pdfFileName: typeof body.pdfFileName === "string" && body.pdfFileName.trim() ? body.pdfFileName.trim() : null }
            : {}),
          ...(body.pdfSizeBytes !== undefined
            ? { pdfSizeBytes: typeof body.pdfSizeBytes === "number" && Number.isFinite(body.pdfSizeBytes) ? body.pdfSizeBytes : null }
            : {}),
          ...(typeof body.fileUrl === "string" && body.fileUrl.trim() ? { fileUrl: body.fileUrl.trim() } : {}),
          ...(typeof body.fileAttachmentId === "string" && body.fileAttachmentId.trim()
            ? { fileAttachmentId: body.fileAttachmentId.trim() }
            : {}),
          ...(typeof body.fileName === "string" && body.fileName.trim() ? { fileName: body.fileName.trim() } : {}),
          ...(typeof body.fileSizeBytes === "number" && Number.isFinite(body.fileSizeBytes)
            ? { fileSizeBytes: body.fileSizeBytes }
            : {}),
          ...(typeof body.fileMime === "string" && body.fileMime.trim() ? { fileMime: body.fileMime.trim() } : {}),
          createdBy: body.createdBy ?? "person",
          createdByBotId: body.createdByBotId ?? null,
          createdAt: now,
          updatedAt: now,
        };
        snap.docs.unshift(doc);
        if (rawCategory) {
          const cats = (snap.docCategories ??= []);
          if (!cats.includes(rawCategory)) {
            cats.push(rawCategory);
          }
        }
        return { ok: true, doc };
      });
    },

    shareDoc(
      docId: string,
      body: {
        visibility?: "private" | "shared";
        accessGrants?: FileAccessGrant[];
        grants?: FileAccessGrant[];
        actorUserId?: string;
      },
    ) {
      return store.mutate("doc_shared", (snap) => {
        const doc = snap.docs.find((d) => d.id === docId);
        if (!doc) {
          const err = new Error(`Doc not found: ${docId}`) as Error & { status?: number };
          err.status = 404;
          throw err;
        }
        const actorId = typeof body.actorUserId === "string" && body.actorUserId.trim()
          ? body.actorUserId.trim()
          : snap.me.id;
        const isLocalActor = actorId === snap.me.id || actorId === "me";
        const normMyNode = normalizeNodeId(snap.me.irohNodeId);
        const normDocOwnerNode = normalizeNodeId(doc.ownerNodeId);
        const isRemoteOwnedDoc =
          doc.isRemoteShared === true ||
          (Boolean(normDocOwnerNode) && (!normMyNode || normDocOwnerNode !== normMyNode));
        const isOwner = isLocalActor
          ? !isRemoteOwnedDoc && (doc.ownerId === actorId || doc.ownerId === snap.me.id)
          : doc.ownerId === actorId;
        if (!isOwner) {
          const userProjectIds = getUserProjectIds(snap, actorId);
          const manageCheck = checkFileAccess({ doc, userId: actorId, userProjectIds, requiredAccess: "admin" });
          const nodeAdminGrant =
            isLocalActor &&
            Boolean(normMyNode) &&
            (doc.grants ?? []).some(
              (g) => g.targetKind === "friend" && canFileAccessManage(g.access) && normalizeNodeId(g.targetId) === normMyNode,
            );
          if (!manageCheck.allowed && !nodeAdminGrant) {
            const err = new Error("仅文件所有者或管理员 (admin) 可修改共享权限") as Error & { status?: number };
            err.status = 403;
            throw err;
          }
        }
        const incomingGrants = body.accessGrants !== undefined ? body.accessGrants : body.grants;
        if (incomingGrants !== undefined) {
          doc.grants = sanitizeFileAccessGrants(incomingGrants);
        }
        if (body.visibility === "private" || body.visibility === "shared") {
          doc.visibility = body.visibility;
        } else if (incomingGrants !== undefined) {
          const hasWorkspaceGrant = doc.grants.some(
            (g) => g.targetKind === "project" || (g.targetKind as string) === "group",
          );
          if (hasWorkspaceGrant) {
            doc.visibility = "shared";
          } else if (doc.grants.length === 0) {
            doc.visibility = "private";
          }
        }
        if (!doc.ownerName) doc.ownerName = snap.me.name;
        doc.updatedAt = Date.now();
        return { ok: true, doc: structuredClone(doc) };
      });
    },

    transferDocOwner(docId: string, body: { newOwnerFriendId?: string }) {
      const targetFriendId = typeof body.newOwnerFriendId === "string" ? body.newOwnerFriendId.trim() : "";
      if (!targetFriendId) {
        const err = new Error("newOwnerFriendId is required") as Error & { status?: number };
        err.status = 400;
        throw err;
      }
      return store.mutate("doc_owner_transferred", (snap) => {
        const doc = snap.docs.find((d) => d.id === docId);
        if (!doc) {
          const err = new Error(`Doc not found: ${docId}`) as Error & { status?: number };
          err.status = 404;
          throw err;
        }
        const normMyNode = normalizeNodeId(snap.me.irohNodeId);
        const normDocOwnerNode = normalizeNodeId(doc.ownerNodeId);
        const normDocOwner = normalizeNodeId(doc.ownerId);
        const isRemoteOwnedDoc =
          doc.isRemoteShared === true ||
          (Boolean(normDocOwnerNode) && (!normMyNode || normDocOwnerNode !== normMyNode));
        const isCurrentOwner =
          !isRemoteOwnedDoc &&
          (doc.ownerId === snap.me.id ||
            doc.ownerId === "me" ||
            Boolean(normMyNode && normDocOwner && normMyNode === normDocOwner) ||
            Boolean(normMyNode && normDocOwnerNode && normMyNode === normDocOwnerNode));
        if (!isCurrentOwner) {
          const err = new Error("仅当前文档所有者可转让所有权") as Error & { status?: number };
          err.status = 403;
          throw err;
        }
        const targetFriend = snap.friends.find((f) => f.id === targetFriendId);
        if (!targetFriend) {
          const err = new Error(`Target friend not found: ${targetFriendId}`) as Error & { status?: number };
          err.status = 404;
          throw err;
        }

        const targetNormNode = normalizeNodeId(targetFriend.irohNodeId);
        // Remove target friend's old grant and previous owner's duplicate grant if any
        doc.grants = (doc.grants ?? []).filter((g) => {
          if (g.targetKind !== "friend") return true;
          if (g.targetId === targetFriend.id) return false;
          if (targetNormNode && normalizeNodeId(g.targetId) === targetNormNode) return false;
          if (g.targetId === snap.me.id || g.targetId === "me") return false;
          if (normMyNode && normalizeNodeId(g.targetId) === normMyNode) return false;
          return true;
        });

        // Retain previous owner as explicit maintainer so they keep edit/maintenance rights
        doc.grants.push({
          id: makeId("grant"),
          targetKind: "friend",
          targetId: snap.me.id,
          targetName: snap.me.name || "我",
          access: "maintainer",
        });

        doc.ownerId = targetFriend.id;
        doc.ownerName = targetFriend.name;
        doc.ownerNodeId = targetFriend.irohNodeId || null;
        doc.isRemoteShared = true;
        doc.sharedByName = targetFriend.name;
        doc.sharedByFriendId = targetFriend.id;
        doc.updatedAt = Date.now();
        return { ok: true, doc: structuredClone(doc) };
      });
    },

    appendDocSection(
      docId: string,
      body: { heading: string; content: string; dedupeKey?: string },
    ) {
      const rawHeading = String(body.heading ?? "").trim();
      const rawContent = String(body.content ?? "").trim();
      const dedupeKey = typeof body.dedupeKey === "string" ? body.dedupeKey.trim() : "";
      if (!rawHeading && !rawContent) {
        const err = new Error("heading or content is required") as Error & { status?: number };
        err.status = 400;
        throw err;
      }

      return store.mutate("doc_appended", (snap) => {
        const doc = snap.docs.find((d) => d.id === docId);
        if (!doc) {
          const err = new Error(`Doc not found: ${docId}`) as Error & { status?: number };
          err.status = 404;
          throw err;
        }
        const existing = doc.content ?? "";
        const dedupeMarker = dedupeKey ? `<!-- 3pace-dedupe:${dedupeKey} -->` : "";
        if (dedupeMarker && existing.includes(dedupeMarker)) {
          return { ok: true, doc: structuredClone(doc), appended: false, deduplicated: true };
        }

        const headingLine = rawHeading
          ? /^#{1,6}\s/.test(rawHeading)
            ? rawHeading
            : `## ${rawHeading}`
          : "";
        const sectionParts = [dedupeMarker, headingLine, rawContent].filter(Boolean);
        const sectionBlock = sectionParts.join("\n\n");

        if (!dedupeMarker && sectionBlock && existing.includes(sectionBlock)) {
          return { ok: true, doc: structuredClone(doc), appended: false, deduplicated: true };
        }

        doc.content = existing.trim() ? `${existing.trimEnd()}\n\n${sectionBlock}` : sectionBlock;
        doc.updatedAt = Date.now();
        return { ok: true, doc: structuredClone(doc), appended: true, deduplicated: false };
      });
    },

    patchDoc(
      docId: string,
      body: Partial<Omit<DocItem, "category">> & {
        category?: string | null;
        actorUserId?: string;
        botId?: string;
        threadId?: string;
      },
    ) {
      const result = store.mutate("doc_patched", (snap, helpers) => {
        const doc = snap.docs.find((d) => d.id === docId);
        if (!doc) throw new Error(`Doc not found: ${docId}`);

        const actorId = (typeof body.actorUserId === "string" && body.actorUserId.trim())
          ? body.actorUserId.trim()
          : (snap.me.id || snap.me.irohNodeId || "u_me");
        const isLocalActor =
          actorId === snap.me.id ||
          actorId === "me" ||
          (Boolean(snap.me.irohNodeId) && normalizeNodeId(actorId) === normalizeNodeId(snap.me.irohNodeId));
        const normMyNode = normalizeNodeId(snap.me.irohNodeId);
        const normDocOwner = normalizeNodeId(doc.ownerId);
        const normDocOwnerNode = normalizeNodeId(doc.ownerNodeId ?? "");

        const bot = resolveSafeBot(snap, body.botId);
        const threadId = body.threadId ?? snap.threads.find((t) => t.id === bot.dmThreadId)?.id ?? snap.threads[0]?.id ?? bot.dmThreadId;
        if (doc.projectId) {
          const proj = snap.projects.find((p) => p.id === doc.projectId);
          if (proj) {
            const action = doc.kind === "sheet" ? "sheet_write" : "doc_edit";
            const pp = checkProjectContentPolicy({ project: proj, actorUserId: actorId, bot, action });
            if (!pp.allowed) {
              const created = createActionCardAndNeedsYou(snap, helpers, {
                threadId,
                bot,
                kind: "permission_confirm",
                surface: "file_share",
                targetName: doc.title,
                actionSummary: pp.reason,
                pendingOp: {
                  kind: "project_policy_override",
                  docId: doc.id,
                  projectId: proj.id,
                  botId: bot.id,
                  callerUserId: actorId,
                  blockedCode: "PROJECT_CONTENT_POLICY",
                  blockedProjectAction: action,
                  summary: pp.reason,
                },
              });
              return { ok: false, status: "confirmation_required", reason: pp.reason, actionCard: created.card, needsYou: created.needsYou };
            }
          }
        }

        const isRemoteOwnedDoc =
          doc.isRemoteShared === true ||
          (Boolean(normDocOwnerNode) && (!normMyNode || normDocOwnerNode !== normMyNode));
        const isOwner = isLocalActor
          ? !isRemoteOwnedDoc &&
            (doc.ownerId === actorId ||
              Boolean(normMyNode && normDocOwner && normMyNode === normDocOwner) ||
              Boolean(normMyNode && normDocOwnerNode && normMyNode === normDocOwnerNode))
          : doc.ownerId === actorId ||
            (Boolean(normDocOwnerNode) && normalizeNodeId(actorId) === normDocOwnerNode);
        const userProjectIds = getUserProjectIds(snap, actorId);
        const explicitSelfGrants = (doc.grants ?? []).filter(
          (g) =>
            g.targetKind === "friend" &&
            (g.targetId === actorId ||
              (isLocalActor && (g.targetId === snap.me.id || g.targetId === "me" || (normMyNode && normalizeNodeId(g.targetId) === normMyNode)))),
        );
        const hasExplicitReadOnlySelfGrant =
          explicitSelfGrants.length > 0 && !explicitSelfGrants.some((g) => canFileAccessWrite(g.access));
        const isSharedWorkspaceDocForLocal =
          isLocalActor &&
          doc.visibility === "shared" &&
          !hasExplicitReadOnlySelfGrant &&
          (Boolean(doc.projectId && snap.projects.some((p) => p.id === doc.projectId)) ||
            Boolean(doc.groupId && snap.groups.some((g) => g.id === doc.groupId && !g.removedByPeer)));

        if (!isOwner && !isSharedWorkspaceDocForLocal) {
          let fa = checkFileAccess({ doc, userId: actorId, userProjectIds, requiredAccess: "write" });
          if (!fa.allowed && isLocalActor && normMyNode) {
            const nodeGrant = (doc.grants ?? []).some(
              (g) => g.targetKind === "friend" && canFileAccessWrite(g.access) && normalizeNodeId(g.targetId) === normMyNode,
            );
            if (nodeGrant) {
              fa = { allowed: true, requiresConfirmation: false, code: "OK", surface: "file_share", reason: "Granted" };
            }
          }
          if (!fa.allowed) {
            const created = createActionCardAndNeedsYou(snap, helpers, {
              threadId,
              bot,
              kind: "permission_confirm",
              surface: "file_share",
              targetName: doc.title,
              actionSummary: fa.reason,
              pendingOp: {
                kind: "file_share_grant",
                docId: doc.id,
                targetKind: "friend",
                targetId: actorId,
                callerUserId: actorId,
                projectId: doc.projectId ?? null,
                botId: bot.id,
                blockedCode: "FILE_ACCESS_REQUIRED",
                requiredAccess: "write",
                access: "write",
                summary: fa.reason,
              },
            });
            return { ok: false, status: "confirmation_required", reason: fa.reason, actionCard: created.card, needsYou: created.needsYou };
          }
        }

        // Track 1: optimistic base guard — the client names the server text it edited from; a moved base is refused
        // (nothing written) so an unmerged remote update is never overwritten.
        const baseFingerprint = (body as { baseFingerprint?: unknown }).baseFingerprint;
        if (typeof baseFingerprint === "string" && typeof body.content === "string") {
          const currentContent = doc.content ?? "";
          if (body.content !== currentContent && docContentFingerprint(currentContent) !== baseFingerprint) {
            // Slide autosave resilience:
            // 1) A legacy slide opened in the editor may report the fingerprint of its in-memory migrated deck.
            // 2) A local human editor that mounted from a slim doc (content="") sends docContentFingerprint("") on
            //    its first autosave after creation/slide-add; allow it when no AI/remote edits exist on the deck.
            let slideBaseMatches = false;
            if (doc.kind === "slide") {
              if (!isSlideContent(currentContent)) {
                const migrated = legacyToDeck({ content: currentContent, slides: doc.slides });
                if (migrated.losses.length === 0 && docContentFingerprint(serializeDeck(migrated.deck)) === baseFingerprint) {
                  slideBaseMatches = true;
                }
              } else if (
                baseFingerprint === docContentFingerprint("") &&
                isLocalActor &&
                !body.botId &&
                !isRemoteOwnedDoc &&
                doc.createdBy === "person"
              ) {
                slideBaseMatches = true;
              }
            }
            if (!slideBaseMatches) {
              return { ok: false as const, code: "DIFF_STALE" as const, reason: "文档已被其他端更新，请合并后再保存", doc: structuredClone(doc) };
            }
          }
        }

        // 6.2 收口 #3: workbook saves carry their base. A per-cell patch applies only where cells still hold the
        // values it was made from (another device's edits to other cells survive); a full workbook save with a base
        // fingerprint is refused once anything moved. Conflicts write nothing.
        const sheetPatch = (body as { sheetPatch?: unknown }).sheetPatch;
        const baseSheetsFingerprint = (body as { baseSheetsFingerprint?: unknown }).baseSheetsFingerprint;
        let patchedSheets: SheetTab[] | null = null;
        if (sheetPatch !== undefined) {
          if (doc.kind !== "sheet" || !validateSheetWorkbookPatch(sheetPatch)) {
            const err = new Error("Invalid sheetPatch") as Error & { status?: number };
            err.status = 400;
            throw err;
          }
          const applied = applySheetWorkbookPatch(doc.sheets ?? [], sheetPatch);
          if (!applied.ok) {
            return { ok: false as const, code: "SHEET_CONFLICT" as const, reason: "这些单元格已被其他端修改，未保存", conflicts: applied.conflicts, doc: structuredClone(doc) };
          }
          patchedSheets = applied.sheets;
        } else if (doc.kind === "sheet" && Array.isArray(body.sheets) && workbookNewConditionalFormatsProblem(doc.sheets ?? [], body.sheets)) {
          // R11: a full-workbook save obeys the same conditional-format write cap as PATCH / panel / ops
          const err = new Error(`Invalid sheets: ${workbookNewConditionalFormatsProblem(doc.sheets ?? [], body.sheets)}`) as Error & { status?: number };
          err.status = 400;
          throw err;
        } else if (typeof baseSheetsFingerprint === "string" && Array.isArray(body.sheets)) {
          if (sheetWorkbookFingerprint(doc.sheets ?? []) !== baseSheetsFingerprint) {
            return { ok: false as const, code: "SHEET_CONFLICT" as const, reason: "表格已被其他端更新，整本保存未写入", conflicts: [] as string[], doc: structuredClone(doc) };
          }
        }

        const { actorUserId: _a, botId: _b, threadId: _t, category: rawPatchCategory, parentId: rawPatchParentId, unifiedPages: rawPatchUnifiedPages, baseFingerprint: _bf, sheetPatch: _sp, baseSheetsFingerprint: _bsf, ...patch } = body as typeof body & { baseFingerprint?: unknown; sheetPatch?: unknown; baseSheetsFingerprint?: unknown; unifiedPages?: unknown };
        const hasUnifiedPagesField = Object.prototype.hasOwnProperty.call(body, "unifiedPages");
        let resolvedUnifiedPages: UnifiedDocPage[] | null | undefined;
        if (hasUnifiedPagesField) {
          if (rawPatchUnifiedPages === null || rawPatchUnifiedPages === undefined) {
            resolvedUnifiedPages = null;
          } else if (Array.isArray(rawPatchUnifiedPages)) {
            resolvedUnifiedPages = sanitizeUnifiedPages(rawPatchUnifiedPages);
          } else {
            const err = new Error("Invalid unifiedPages: expected array") as Error & { status?: number };
            err.status = 400;
            throw err;
          }
        }
        if (patchedSheets) {
          patch.sheets = patchedSheets;
          patch.content = serializeSheetSummary(patchedSheets);
        }
        const hasCategoryField = Object.prototype.hasOwnProperty.call(body, "category");
        const hasParentIdField = Object.prototype.hasOwnProperty.call(body, "parentId");
        let resolvedParentId: string | null = doc.parentId ?? null;
        if (hasParentIdField) {
          const parentCheck = validateParentFolderId(snap.docs, rawPatchParentId);
          if (!parentCheck.ok) {
            const err = new Error(parentCheck.error) as Error & { status?: number };
            err.status = 400;
            throw err;
          }
          if (wouldCreateFolderCycle(snap.docs, doc.id, parentCheck.parentId)) {
            const err = new Error("Cannot move a folder into itself or one of its descendants") as Error & { status?: number };
            err.status = 400;
            throw err;
          }
          resolvedParentId = parentCheck.parentId;
        }
        // Track 4 · board: generic assignment never converts a doc to / from a board, nor rewrites a board's
        // ownership or access (share / transfer-owner have their own checked routes). Refused before anything is
        // assigned, so the doc, its versions, ownership and grants stay exactly as they were.
        if (doc.kind === "board" || (patch as { kind?: unknown }).kind === "board") {
          const changed = BOARD_LOCKED_FIELDS.filter(
            (k) => Object.prototype.hasOwnProperty.call(patch, k) && JSON.stringify((patch as Record<string, unknown>)[k] ?? null) !== JSON.stringify((doc as unknown as Record<string, unknown>)[k] ?? null),
          );
          if (changed.length) {
            return { ok: false as const, code: "BOARD_FIELD_FORBIDDEN" as const, reason: `白板不允许通过通用接口修改：${changed.join(", ")}`, fields: changed };
          }
          // same-value locked fields are dropped too: they never reach assignment nor the grants → visibility
          // derivation below (an unchanged `grants: []` would otherwise flip a shared board to private)
          for (const k of BOARD_LOCKED_FIELDS) delete (patch as Record<string, unknown>)[k];
        }
        Object.assign(doc, patch, { id: doc.id, updatedAt: Date.now() });
        if (hasParentIdField) {
          doc.parentId = resolvedParentId;
        }
        if (hasUnifiedPagesField) {
          if (resolvedUnifiedPages === null || resolvedUnifiedPages === undefined) {
            delete doc.unifiedPages;
          } else {
            doc.unifiedPages = resolvedUnifiedPages;
          }
        }
        for (const field of ["fileUrl", "fileAttachmentId", "fileName", "fileMime"] as const) {
          if (Object.prototype.hasOwnProperty.call(patch, field)) {
            const rawVal = patch[field];
            if (typeof rawVal === "string" && rawVal.trim()) {
              doc[field] = rawVal.trim();
            } else {
              delete doc[field];
            }
          }
        }
        if (Object.prototype.hasOwnProperty.call(patch, "fileSizeBytes")) {
          if (typeof patch.fileSizeBytes === "number" && Number.isFinite(patch.fileSizeBytes)) {
            doc.fileSizeBytes = patch.fileSizeBytes;
          } else {
            delete doc.fileSizeBytes;
          }
        }
        if (hasCategoryField) {
          const trimmedCat = typeof rawPatchCategory === "string" ? rawPatchCategory.trim() : "";
          if (trimmedCat) {
            doc.category = trimmedCat;
            const cats = (snap.docCategories ??= []);
            if (!cats.includes(trimmedCat)) {
              cats.push(trimmedCat);
            }
          } else {
            delete doc.category;
          }
        }
        if (patch.grants && !patch.visibility) {
          const hasWorkspaceGrant = patch.grants.some(
            (g) => g.targetKind === "project" || (g.targetKind as string) === "group",
          );
          if (hasWorkspaceGrant) {
            doc.visibility = "shared";
          } else if (patch.grants.length === 0) {
            doc.visibility = "private";
          }
        }
        return { ok: true, doc };
      });
      if ("actionCard" in result && result.actionCard) {
        const targetThreadId = result.needsYou?.threadId ?? body.threadId;
        void notifyPairedMobiles({ kind: "approval", threadId: targetThreadId }, { baseDir: store.dataDir }).catch(() => {});
      }
      return result;
    },

    deleteDoc(docId: string, opts?: { deleteChildren?: boolean }) {
      return store.mutate("doc_deleted", (snap, helpers) => {
        const deletedDoc = snap.docs.find((d) => d.id === docId) ?? null;
        if (!deletedDoc) {
          return { ok: true, deletedId: docId, deletedIds: [] as string[], deletedDoc: null, deletedDocs: [] as DocItem[], reparentedDocs: [] as DocItem[] };
        }
        const now = Date.now();
        const deleteChildren = opts?.deleteChildren === true;
        if (deletedDoc.kind === "folder") {
          if (deleteChildren) {
            const deleteIdSet = collectDescendantDocIds(snap.docs, [docId]);
            stageDocsIntoTrash(snap, helpers, deleteIdSet, () => docId, { kind: "person", id: snap.me.id });
            const deletedDocs = snap.docs.filter((d) => deleteIdSet.has(d.id)).map((d) => structuredClone(d));
            const deletedIds = deletedDocs.map((d) => d.id);
            snap.docs = snap.docs.filter((d) => !deleteIdSet.has(d.id));
            snap.artifacts = snap.artifacts.filter((a) => !a.docId || !deleteIdSet.has(a.docId));
            return { ok: true, deletedId: docId, deletedIds, deletedDoc: structuredClone(deletedDoc), deletedDocs, reparentedDocs: [] as DocItem[] };
          }
          const fallbackParentId = deletedDoc.parentId ?? null;
          const reparentedDocs: DocItem[] = [];
          for (const child of snap.docs) {
            if (child.id !== docId && child.parentId === docId) {
              child.parentId = fallbackParentId;
              child.updatedAt = now;
              reparentedDocs.push(structuredClone(child));
            }
          }
          stageDocsIntoTrash(snap, helpers, new Set([docId]), () => docId, { kind: "person", id: snap.me.id });
          snap.docs = snap.docs.filter((d) => d.id !== docId);
          snap.artifacts = snap.artifacts.filter((a) => a.docId !== docId);
          return {
            ok: true,
            deletedId: docId,
            deletedIds: [docId],
            deletedDoc: structuredClone(deletedDoc),
            deletedDocs: [structuredClone(deletedDoc)],
            reparentedDocs,
          };
        }
        stageDocsIntoTrash(snap, helpers, new Set([docId]), () => docId, { kind: "person", id: snap.me.id });
        snap.docs = snap.docs.filter((d) => d.id !== docId);
        snap.artifacts = snap.artifacts.filter((a) => a.docId !== docId);
        return {
          ok: true,
          deletedId: docId,
          deletedIds: [docId],
          deletedDoc: structuredClone(deletedDoc),
          deletedDocs: [structuredClone(deletedDoc)],
          reparentedDocs: [] as DocItem[],
        };
      });
    },

    batchDocs(body: {
      ids: string[];
      action: "move_category" | "move_folder" | "delete";
      category?: string | null;
      parentId?: string | null;
      deleteChildren?: boolean;
      actorUserId?: string;
    }) {
      const uniqueIds = Array.from(
        new Set(
          (Array.isArray(body.ids) ? body.ids : [])
            .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
            .map((id) => id.trim()),
        ),
      );
      if (uniqueIds.length === 0) {
        const err = new Error("ids (non-empty array) is required") as Error & { status?: number };
        err.status = 400;
        throw err;
      }
      if (body.action === "move_category") {
        const trimmedCat = typeof body.category === "string" ? body.category.trim() : "";
        return store.mutate("docs_batch_moved", (snap) => {
          const actorId =
            typeof body.actorUserId === "string" && body.actorUserId.trim()
              ? body.actorUserId.trim()
              : snap.me.id || snap.me.irohNodeId || "u_me";
          const isLocalActor =
            actorId === snap.me.id ||
            actorId === "me" ||
            (Boolean(snap.me.irohNodeId) && normalizeNodeId(actorId) === normalizeNodeId(snap.me.irohNodeId));
          const normMyNode = normalizeNodeId(snap.me.irohNodeId);
          const userProjectIds = getUserProjectIds(snap, actorId);
          const idSet = new Set(uniqueIds);
          const now = Date.now();
          const updatedIds: string[] = [];
          const updatedDocs: DocItem[] = [];

          for (const doc of snap.docs) {
            if (!idSet.has(doc.id)) continue;
            const normDocOwner = normalizeNodeId(doc.ownerId);
            const normDocOwnerNode = normalizeNodeId(doc.ownerNodeId ?? "");
            const isRemoteOwnedDoc =
              doc.isRemoteShared === true ||
              (Boolean(normDocOwnerNode) && (!normMyNode || normDocOwnerNode !== normMyNode));
            const isOwner = isLocalActor
              ? !isRemoteOwnedDoc &&
                (doc.ownerId === actorId ||
                  doc.ownerId === snap.me.id ||
                  Boolean(normMyNode && normDocOwner && normMyNode === normDocOwner) ||
                  Boolean(normMyNode && normDocOwnerNode && normMyNode === normDocOwnerNode))
              : doc.ownerId === actorId ||
                (Boolean(normDocOwnerNode) && normalizeNodeId(actorId) === normDocOwnerNode);
            const explicitSelfGrants = (doc.grants ?? []).filter(
              (g) =>
                g.targetKind === "friend" &&
                (g.targetId === actorId ||
                  (isLocalActor &&
                    (g.targetId === snap.me.id ||
                      g.targetId === "me" ||
                      (normMyNode && normalizeNodeId(g.targetId) === normMyNode)))),
            );
            const hasExplicitReadOnlySelfGrant =
              explicitSelfGrants.length > 0 && !explicitSelfGrants.some((g) => canFileAccessWrite(g.access));
            const isSharedWorkspaceDocForLocal =
              isLocalActor &&
              doc.visibility === "shared" &&
              !hasExplicitReadOnlySelfGrant &&
              (Boolean(doc.projectId && snap.projects.some((p) => p.id === doc.projectId)) ||
                Boolean(doc.groupId && snap.groups.some((g) => g.id === doc.groupId && !g.removedByPeer)));

            let writable = isOwner || isSharedWorkspaceDocForLocal;
            if (!writable) {
              const fa = checkFileAccess({ doc, userId: actorId, userProjectIds, requiredAccess: "write" });
              if (fa.allowed) {
                writable = true;
              } else if (isLocalActor && normMyNode) {
                writable = (doc.grants ?? []).some(
                  (g) => g.targetKind === "friend" && canFileAccessWrite(g.access) && normalizeNodeId(g.targetId) === normMyNode,
                );
              }
            }
            if (!writable) continue;

            if (trimmedCat) {
              doc.category = trimmedCat;
            } else {
              delete doc.category;
            }
            doc.updatedAt = now;
            updatedIds.push(doc.id);
            updatedDocs.push(structuredClone(doc));
          }

          if (trimmedCat) {
            const cats = (snap.docCategories ??= []);
            if (!cats.includes(trimmedCat)) {
              cats.push(trimmedCat);
            }
          }

          return {
            ok: true as const,
            updatedIds,
            updatedDocs,
            categories: [...(snap.docCategories ?? [])],
          };
        });
      }

      if (body.action === "move_folder") {
        return store.mutate("docs_batch_moved_folder", (snap) => {
          const parentCheck = validateParentFolderId(snap.docs, body.parentId);
          if (!parentCheck.ok) {
            const err = new Error(parentCheck.error) as Error & { status?: number };
            err.status = 400;
            throw err;
          }
          const targetParentId = parentCheck.parentId;
          const actorId =
            typeof body.actorUserId === "string" && body.actorUserId.trim()
              ? body.actorUserId.trim()
              : snap.me.id || snap.me.irohNodeId || "u_me";
          const isLocalActor =
            actorId === snap.me.id ||
            actorId === "me" ||
            (Boolean(snap.me.irohNodeId) && normalizeNodeId(actorId) === normalizeNodeId(snap.me.irohNodeId));
          const normMyNode = normalizeNodeId(snap.me.irohNodeId);
          const userProjectIds = getUserProjectIds(snap, actorId);
          const idSet = new Set(uniqueIds);
          const now = Date.now();
          const updatedIds: string[] = [];
          const updatedDocs: DocItem[] = [];

          for (const doc of snap.docs) {
            if (!idSet.has(doc.id)) continue;
            if (wouldCreateFolderCycle(snap.docs, doc.id, targetParentId)) continue;
            const normDocOwner = normalizeNodeId(doc.ownerId);
            const normDocOwnerNode = normalizeNodeId(doc.ownerNodeId ?? "");
            const isRemoteOwnedDoc =
              doc.isRemoteShared === true ||
              (Boolean(normDocOwnerNode) && (!normMyNode || normDocOwnerNode !== normMyNode));
            const isOwner = isLocalActor
              ? !isRemoteOwnedDoc &&
                (doc.ownerId === actorId ||
                  doc.ownerId === snap.me.id ||
                  Boolean(normMyNode && normDocOwner && normMyNode === normDocOwner) ||
                  Boolean(normMyNode && normDocOwnerNode && normMyNode === normDocOwnerNode))
              : doc.ownerId === actorId ||
                (Boolean(normDocOwnerNode) && normalizeNodeId(actorId) === normDocOwnerNode);
            const explicitSelfGrants = (doc.grants ?? []).filter(
              (g) =>
                g.targetKind === "friend" &&
                (g.targetId === actorId ||
                  (isLocalActor &&
                    (g.targetId === snap.me.id ||
                      g.targetId === "me" ||
                      (normMyNode && normalizeNodeId(g.targetId) === normMyNode)))),
            );
            const hasExplicitReadOnlySelfGrant =
              explicitSelfGrants.length > 0 && !explicitSelfGrants.some((g) => canFileAccessWrite(g.access));
            const isSharedWorkspaceDocForLocal =
              isLocalActor &&
              doc.visibility === "shared" &&
              !hasExplicitReadOnlySelfGrant &&
              (Boolean(doc.projectId && snap.projects.some((p) => p.id === doc.projectId)) ||
                Boolean(doc.groupId && snap.groups.some((g) => g.id === doc.groupId && !g.removedByPeer)));

            let writable = isOwner || isSharedWorkspaceDocForLocal;
            if (!writable) {
              const fa = checkFileAccess({ doc, userId: actorId, userProjectIds, requiredAccess: "write" });
              if (fa.allowed) {
                writable = true;
              } else if (isLocalActor && normMyNode) {
                writable = (doc.grants ?? []).some(
                  (g) => g.targetKind === "friend" && canFileAccessWrite(g.access) && normalizeNodeId(g.targetId) === normMyNode,
                );
              }
            }
            if (!writable) continue;

            doc.parentId = targetParentId;
            doc.updatedAt = now;
            updatedIds.push(doc.id);
            updatedDocs.push(structuredClone(doc));
          }

          return {
            ok: true as const,
            updatedIds,
            updatedDocs,
          };
        });
      }

      if (body.action === "delete") {
        const deleteChildren = body.deleteChildren === true;
        return store.mutate("docs_batch_deleted", (snap, helpers) => {
          const now = Date.now();
          const initialSet = new Set(uniqueIds);
          const deleteIdSet = deleteChildren
            ? collectDescendantDocIds(snap.docs, initialSet)
            : initialSet;
          const reparentedDocs: DocItem[] = [];
          if (!deleteChildren) {
            const byId = new Map(snap.docs.map((d) => [d.id, d]));
            const resolveSurvivingParent = (startParentId: string | null | undefined): string | null => {
              let curr: string | null | undefined = startParentId ?? null;
              const seen = new Set<string>();
              while (curr && deleteIdSet.has(curr) && !seen.has(curr)) {
                seen.add(curr);
                curr = byId.get(curr)?.parentId ?? null;
              }
              return curr && !deleteIdSet.has(curr) ? curr : null;
            };
            for (const doc of snap.docs) {
              if (deleteIdSet.has(doc.id)) continue;
              if (doc.parentId && deleteIdSet.has(doc.parentId)) {
                doc.parentId = resolveSurvivingParent(doc.parentId);
                doc.updatedAt = now;
                reparentedDocs.push(structuredClone(doc));
              }
            }
          }
          const deletedDocs = snap.docs.filter((d) => deleteIdSet.has(d.id));
          const deletedIds = deletedDocs.map((d) => d.id);
          const actualDeletedSet = new Set(deletedIds);
          {
            const byId = new Map(snap.docs.map((d) => [d.id, d]));
            const rootOf = (id: string): string => {
              let curr = id;
              const seen = new Set<string>();
              while (!seen.has(curr)) {
                seen.add(curr);
                const parent = byId.get(curr)?.parentId;
                if (!parent || !actualDeletedSet.has(parent) || !deleteChildren) break;
                curr = parent;
              }
              return curr;
            };
            const actorId =
              typeof body.actorUserId === "string" && body.actorUserId.trim() ? body.actorUserId.trim() : snap.me.id;
            stageDocsIntoTrash(snap, helpers, actualDeletedSet, rootOf, { kind: "person", id: actorId });
          }
          snap.docs = snap.docs.filter((d) => !actualDeletedSet.has(d.id));
          snap.artifacts = snap.artifacts.filter((a) => !a.docId || !actualDeletedSet.has(a.docId));
          return {
            ok: true as const,
            deletedIds,
            deletedDocs: deletedDocs.map((d) => structuredClone(d)),
            reparentedDocs,
          };
        });
      }

      const err = new Error(`Unsupported batch action: ${String(body.action)}`) as Error & { status?: number };
      err.status = 400;
      throw err;
    },

    createFolder(body: Partial<MountedFolder>) {
      if (typeof body.rootPath === "string" && isLegacyWorkbenchPath(body.rootPath)) {
        const err = new Error(`LEGACY_WORKBENCH_BLOCKED: ~/.harness3 cannot be mounted (${body.rootPath})`) as Error & {
          status?: number;
          code?: string;
        };
        err.status = 422;
        err.code = "LEGACY_WORKBENCH_BLOCKED";
        throw err;
      }
      return store.mutate("folder_mounted", (snap) => {
        const folder: MountedFolder = {
          id: body.id ?? makeId("fld"),
          name: body.name ?? "Mounted Workspace",
          rootPath: body.rootPath ?? store.dataDir,
          projectId: body.projectId ?? null,
          addedAt: Date.now(),
        };
        snap.mountedFolders.push(folder);
        return { ok: true, folder };
      });
    },

    deleteFolder(folderId: string) {
      return store.mutate("folder_unmounted", (snap) => {
        const idx = snap.mountedFolders.findIndex((f) => f.id === folderId);
        if (idx === -1) {
          const err = new Error(`Folder not found: ${folderId}`) as Error & { status?: number };
          err.status = 404;
          throw err;
        }
        snap.mountedFolders.splice(idx, 1);
        return { ok: true, deletedId: folderId };
      });
    },

    processAction(processId: string, action: "stop" | "restart") {
      return store.mutate(`process_${action}`, (snap) => {
        const proc = snap.processes.find((p) => p.id === processId);
        if (!proc) throw new Error(`Process not found: ${processId}`);
        proc.status = action === "stop" ? "stopped" : "running";
        if (action === "restart") proc.startedAt = Date.now();
        proc.logs.push(`[${new Date().toISOString()}] Process ${action === "stop" ? "stopped" : "restarted"}`);
        return { ok: true, process: proc };
      });
    },

    createMiniApp(body: Partial<MiniAppItem>) {
      const sec = loadUserSettings(store).security;
      return store.mutate("mini_app_created", (snap) => {
        const accessGrants = sanitizeFileAccessGrants(body.accessGrants);
        const visibility: "private" | "shared" =
          body.visibility === "shared"
            ? "shared"
            : body.visibility === "private"
              ? "private"
              : accessGrants.length > 0
                ? "shared"
                : "private";
        const validPolicy = (v: unknown): "normal" | "automation_only" | "readonly_locked" | undefined =>
          v === "normal" || v === "automation_only" || v === "readonly_locked" ? v : undefined;
        const resolvedAccessPolicy = validPolicy(body.accessPolicy) ?? validPolicy(body.permissions?.accessPolicy);
        const app: MiniAppItem = {
          id: body.id ?? makeId("app"),
          name: body.name ?? "新小程序",
          description: body.description ?? "",
          kind: body.kind ?? "url",
          url: body.url,
          htmlContent: body.htmlContent ?? (body as { html?: string }).html,
          readDefaultAllow: body.readDefaultAllow ?? sec.readDefaultAllow,
          writeRequiresConfirmCard: body.writeRequiresConfirmCard ?? sec.writeConfirmCard,
          sessionSignedIn: body.sessionSignedIn ?? true,
          ...(body.permissions ? { permissions: body.permissions } : {}),
          ...(resolvedAccessPolicy ? { accessPolicy: resolvedAccessPolicy } : {}),
          visibility,
          accessGrants,
          ownerName: body.ownerName ?? snap.me.name,
          ...(body.sharedByName !== undefined ? { sharedByName: body.sharedByName } : {}),
          ...(body.sharedByFriendId !== undefined ? { sharedByFriendId: body.sharedByFriendId } : {}),
          updatedAt: Date.now(),
        };
        snap.miniApps.push(app);
        return { ok: true, miniApp: app };
      });
    },

    patchMiniApp(appId: string, body: Partial<MiniAppItem> & { html?: string }) {
      return store.mutate("mini_app_patched", (snap) => {
        const app = snap.miniApps.find((a) => a.id === appId);
        if (!app) throw new Error(`MiniApp not found: ${appId}`);
        const prevKind = app.kind;
        const { html, ...rest } = body;
        Object.assign(app, rest, { id: app.id, updatedAt: Date.now() });
        if (typeof html === "string" && body.htmlContent === undefined) {
          app.htmlContent = html;
        }
        if (body.pinnedToNav !== undefined) {
          app.pinnedToNav = Boolean(body.pinnedToNav);
        }
        if (body.navIcon !== undefined) {
          app.navIcon = body.navIcon === null ? null : String(body.navIcon);
        }
        if (body.storeSlug !== undefined) {
          app.storeSlug = body.storeSlug === null ? null : String(body.storeSlug);
        }
        if (body.accessGrants !== undefined) {
          app.accessGrants = sanitizeFileAccessGrants(body.accessGrants);
        }
        if (body.accessPolicy !== undefined || body.permissions?.accessPolicy !== undefined) {
          const rawPolicy = body.accessPolicy ?? body.permissions?.accessPolicy;
          if (rawPolicy === "normal" || rawPolicy === "automation_only" || rawPolicy === "readonly_locked") {
            app.accessPolicy = rawPolicy;
            if (app.permissions) {
              app.permissions = { ...app.permissions, accessPolicy: rawPolicy };
            }
          }
        }
        if (body.kind && body.kind !== prevKind && body.appKind === undefined) {
          app.appKind = inferMiniAppKind({ kind: app.kind, url: app.url });
        } else {
          app.appKind = inferMiniAppKind(app);
        }
        return { ok: true, miniApp: app };
      });
    },

    runRoutine(routineId: string) {
      return store.mutate("routine_ran", (snap, helpers) => {
        const routine = snap.routines.find((r) => r.id === routineId);
        if (!routine) throw new Error(`Routine not found: ${routineId}`);
        const now = Date.now();
        const bot = resolveSafeBot(snap, routine.botId);
        const group = routine.targetGroupId ? snap.groups.find((g) => g.id === routine.targetGroupId) : null;
        const threadId = group?.threadId ?? snap.threads.find((t) => t.id === bot.dmThreadId)?.id ?? snap.threads[0]?.id ?? bot.dmThreadId;

        routine.lastRunAt = now;
        routine.lastStatus = "ok";
        routine.lastSummary = `[${routine.timezone}] ${routine.name} 执行完毕：各项指标正常。`;

        const msg: Message = {
          id: makeId("msg"), threadId, role: "bot", senderBotId: bot.id, senderName: bot.name,
          kind: "text", text: `定时巡检报告 · **${routine.name}**：${routine.lastSummary}`, createdAt: now,
        };
        (snap.messagesByThread[threadId] ??= []).push(msg);
        const thread = snap.threads.find((t) => t.id === threadId);
        if (thread) { thread.hidden = false; thread.lastMessagePreview = msg.text; thread.lastMessageAt = now; }
        helpers.emitMessage(msg);
        return { ok: true, routine, message: msg };
      });
    },

    patchRoutine(routineId: string, body: Partial<RoutineItem>) {
      return store.mutate("routine_patched", (snap) => {
        const routine = snap.routines.find((r) => r.id === routineId);
        if (!routine) throw new Error(`Routine not found: ${routineId}`);
        Object.assign(routine, body, { id: routine.id });
        return { ok: true, routine };
      });
    },

    createRoutine(body: Partial<RoutineItem>) {
      return store.mutate("routine_created", (snap) => {
        const notifyTarget =
          body.notifyTarget === "owner_only" ||
          body.notifyTarget === "room_all" ||
          body.notifyTarget === "specific_members"
            ? body.notifyTarget
            : undefined;
        const notifyMemberIds = Array.isArray(body.notifyMemberIds)
          ? Array.from(
              new Set(
                body.notifyMemberIds
                  .map((id) => (typeof id === "string" ? id.trim() : ""))
                  .filter((id) => id.length > 0),
              ),
            )
          : undefined;
        const routine: RoutineItem = {
          id: body.id ?? makeId("rtn"),
          name: body.name ?? "新巡检任务",
          botId: body.botId ?? snap.bots[0]?.id ?? snap.me.assistantBotId ?? "bot_system",
          projectId: body.projectId ?? null,
          targetGroupId: body.targetGroupId ?? null,
          scheduleLabel: body.scheduleLabel ?? "每日 09:00",
          cronExpr: body.cronExpr ?? "0 9 * * *",
          timezone: body.timezone ?? "Asia/Singapore",
          channel: body.channel ?? "in_app",
          prompt: body.prompt ?? "",
          enabled: body.enabled ?? true,
          ...(notifyTarget ? { notifyTarget } : {}),
          ...(notifyMemberIds ? { notifyMemberIds } : {}),
          lastRunAt: null,
          lastStatus: null,
          lastSummary: null,
        };
        snap.routines.push(routine);
        return { ok: true, routine };
      });
    },

    createMcpServer(body: Partial<McpServerItem>) {
      return store.mutate("mcp_created", (snap) => {
        const id = body.id ?? makeId("mcp");
        const existing = snap.mcpServers.find((m) => m.id === id || m.name.toLowerCase() === String(body.name ?? "").toLowerCase());
        if (existing) {
          Object.assign(existing, body, { id: existing.id, enabled: body.enabled ?? true });
          return { ok: true, mcpServer: existing };
        }
        const srv: McpServerItem = {
          id,
          name: body.name ?? "自定义连接",
          transport: body.transport ?? "http",
          commandOrUrl: body.commandOrUrl ?? "",
          enabled: body.enabled ?? true,
          toolCount: body.toolCount ?? 4,
        };
        snap.mcpServers.unshift(srv);
        return { ok: true, mcpServer: srv };
      });
    },

    patchMcpServer(serverId: string, body: Partial<McpServerItem>) {
      return store.mutate("mcp_patched", (snap) => {
        const srv = snap.mcpServers.find((m) => m.id === serverId);
        if (!srv) throw new Error(`MCP server not found: ${serverId}`);
        Object.assign(srv, body, { id: srv.id });
        return { ok: true, mcpServer: srv };
      });
    },

    deleteMcpServer(serverId: string) {
      return store.mutate("mcp_deleted", (snap) => {
        const idx = snap.mcpServers.findIndex((m) => m.id === serverId);
        if (idx === -1) {
          const err = new Error(`MCP server not found: ${serverId}`) as Error & { status?: number };
          err.status = 404;
          throw err;
        }
        snap.mcpServers.splice(idx, 1);
        return { ok: true, deletedId: serverId };
      });
    },

    createSkill(body: Partial<SkillItem>) {
      return store.mutate("skill_created", (snap) => {
        const now = Date.now();
        const name = String(body.name ?? "未命名技能").trim() || "未命名技能";
        const rawCategory = body.category === undefined || body.category === null ? null : String(body.category).trim() || null;
        const skill: SkillItem = {
          id: typeof body.id === "string" && body.id.trim() ? body.id.trim() : makeId("sk"),
          name,
          slug: typeof body.slug === "string" && body.slug.trim() ? body.slug.trim() : slugifySkillName(name),
          description: String(body.description ?? ""),
          version: typeof body.version === "string" && body.version.trim() ? body.version.trim() : "1.0.0",
          author: typeof body.author === "string" && body.author.trim() ? body.author.trim() : (snap.me.name || "Local"),
          installed: typeof body.installed === "boolean" ? body.installed : true,
          contentMd: String(body.contentMd ?? ""),
          category: rawCategory,
          modelRules: sanitizeSkillModelRules(body.modelRules),
          ...(typeof body.isSuperpowerPreset === "boolean" ? { isSuperpowerPreset: body.isSuperpowerPreset } : {}),
          updatedAt: now,
        };
        snap.skills.unshift(skill);
        return { ok: true, skill };
      });
    },

    patchSkill(skillId: string, body: Partial<SkillItem>) {
      return store.mutate("skill_patched", (snap) => {
        const skill = snap.skills.find((s) => s.id === skillId);
        if (!skill) throw new Error(`Skill not found: ${skillId}`);
        if (typeof body.installed === "boolean") skill.installed = body.installed;
        if (typeof body.name === "string" && body.name.trim()) skill.name = body.name.trim();
        if (typeof body.slug === "string" && body.slug.trim()) skill.slug = body.slug.trim();
        if (typeof body.description === "string") skill.description = body.description;
        if (typeof body.version === "string" && body.version.trim()) skill.version = body.version.trim();
        if (typeof body.author === "string" && body.author.trim()) skill.author = body.author.trim();
        if (typeof body.contentMd === "string") skill.contentMd = body.contentMd;
        if ("category" in body) {
          skill.category = body.category === null || body.category === undefined ? null : String(body.category).trim() || null;
        }
        if (Array.isArray(body.modelRules)) {
          skill.modelRules = sanitizeSkillModelRules(body.modelRules);
        }
        if (typeof body.isSuperpowerPreset === "boolean") {
          skill.isSuperpowerPreset = body.isSuperpowerPreset;
        }
        skill.updatedAt = Date.now();
        return { ok: true, skill };
      });
    },

    deleteSkill(skillId: string) {
      const removed = store.mutate("skill_deleted", (snap) => {
        const idx = snap.skills.findIndex((s) => s.id === skillId);
        if (idx < 0) throw new Error(`Skill not found: ${skillId}`);
        const [removedSkill] = snap.skills.splice(idx, 1);
        for (const bot of snap.bots) {
          if (Array.isArray(bot.skillIds)) {
            bot.skillIds = bot.skillIds.filter((id) => id !== skillId);
          }
        }
        for (const preset of snap.thinkingPresets ?? []) {
          if (preset.slotSkillMap) {
            for (const [slot, mappedId] of Object.entries(preset.slotSkillMap)) {
              if (mappedId === skillId) {
                preset.slotSkillMap[slot] = null;
              }
            }
          }
        }
        return { ok: true, deletedId: skillId, slug: removedSkill?.slug };
      });

      const skillDirs = [
        path.join(os.homedir(), ".3pace", "skills"),
        path.join(store.dataDir, "skills"),
      ];
      const segments = [skillId, removed.slug].filter(
        (seg): seg is string =>
          typeof seg === "string" &&
          seg.trim().length > 0 &&
          !seg.includes("/") &&
          !seg.includes("\\") &&
          !seg.includes("..") &&
          seg !== "." &&
          seg !== "..",
      );
      for (const baseDir of skillDirs) {
        const resolvedBase = path.resolve(baseDir);
        if (!fs.existsSync(resolvedBase)) continue;
        for (const seg of segments) {
          for (const candidateName of [seg, `${seg}.md`]) {
            const candidatePath = path.resolve(resolvedBase, candidateName);
            if (!candidatePath.startsWith(resolvedBase + path.sep)) continue;
            try {
              if (fs.existsSync(candidatePath)) {
                fs.rmSync(candidatePath, { recursive: true, force: true });
              }
            } catch {
              // ignore local cleanup errors
            }
          }
        }
      }

      return { ok: true, deletedId: skillId };
    },

    installSkill(skillId: string, installed?: boolean) {
      return store.mutate("skill_installed", (snap) => {
        const skill = snap.skills.find((s) => s.id === skillId);
        if (!skill) throw new Error(`Skill not found: ${skillId}`);
        skill.installed = typeof installed === "boolean" ? installed : true;
        skill.updatedAt = Date.now();
        return { ok: true, skill };
      });
    },

    saveThinkingPresets(body: {
      presets?: ThinkingModulePreset[];
      activeThinkingPresetId?: string | null;
      customThinkingCategories?: string[];
    }) {
      return store.mutate("thinking_presets_updated", (snap) => {
        const now = Date.now();
        snap.thinkingPresets ??= [];
        if (Array.isArray(body.presets)) {
          snap.thinkingPresets = body.presets
            .filter((p): p is ThinkingModulePreset => Boolean(p && typeof p === "object"))
            .map((p) => {
              const slotSkillMap: Record<string, string | null> = {};
              if (p.slotSkillMap && typeof p.slotSkillMap === "object") {
                for (const [k, v] of Object.entries(p.slotSkillMap)) {
                  const key = String(k).trim();
                  if (!key) continue;
                  slotSkillMap[key] = typeof v === "string" && v.trim() ? v.trim() : null;
                }
              }
              return {
                id: typeof p.id === "string" && p.id.trim() ? p.id.trim() : makeId("preset"),
                name: String(p.name ?? "未命名思维预设").trim() || "未命名思维预设",
                ...(typeof p.description === "string" ? { description: p.description } : {}),
                slotSkillMap,
                ...(typeof p.isBuiltIn === "boolean" ? { isBuiltIn: p.isBuiltIn } : {}),
                updatedAt: typeof p.updatedAt === "number" ? p.updatedAt : now,
              };
            });
        }
        if ("activeThinkingPresetId" in body) {
          const rawId = body.activeThinkingPresetId;
          snap.activeThinkingPresetId =
            typeof rawId === "string" && rawId.trim() && rawId.trim() !== "none" ? rawId.trim() : null;
        }
        if (Array.isArray(body.customThinkingCategories)) {
          const seen = new Set<string>();
          const cats: string[] = [];
          for (const raw of body.customThinkingCategories) {
            const c = typeof raw === "string" ? raw.trim() : "";
            if (!c || seen.has(c)) continue;
            seen.add(c);
            cats.push(c);
          }
          snap.customThinkingCategories = cats;
        }
        return {
          ok: true,
          thinkingPresets: snap.thinkingPresets,
          activeThinkingPresetId: snap.activeThinkingPresetId ?? null,
          customThinkingCategories: snap.customThinkingCategories ?? [],
        };
      });
    },

    saveCoreWorkflows(body: { coreWorkflows?: CoreWorkflowRhythm[] }) {
      return store.mutate("core_workflows_updated", (snap) => {
        const now = Date.now();
        const rawList = Array.isArray(body.coreWorkflows) ? body.coreWorkflows : [];
        const sanitized: CoreWorkflowRhythm[] = rawList
          .filter((r): r is CoreWorkflowRhythm => Boolean(r && typeof r === "object"))
          .map((r) => {
            const workMode = r.workMode ?? "auto";
            const specSplit = workMode === "self_claim" ? "on" : (r.specSplit ?? "auto");
            const designFirst = normalizeDesignFirstMode({
              designFirst: r.designFirst,
              specSplit,
            });
            const effortLevel = r.effortLevel ?? r.defaultEffort ?? "auto";
            return {
              id: typeof r.id === "string" && r.id.trim() ? r.id.trim() : makeId("rhythm"),
              ...(typeof r.builtIn === "boolean" ? { builtIn: r.builtIn } : {}),
              name: String(r.name ?? "未命名节奏").trim() || "未命名节奏",
              ...(typeof r.description === "string" ? { description: r.description } : {}),
              workMode,
              specSplit,
              designFirst,
              ...(r.approvalMode ? { approvalMode: r.approvalMode } : {}),
              execution: r.execution ?? "auto",
              effortLevel,
              defaultEffort: r.defaultEffort ?? effortLevel,
              dispatchStrategy: r.dispatchStrategy ?? "auto",
              modelTier: r.modelTier ?? "auto",
              verification: r.verification ?? "auto",
              ...(typeof r.verifierModel === "string" && r.verifierModel.trim()
                ? { verifierModel: r.verifierModel.trim() }
                : {}),
              ...(typeof r.requirePlanApproval === "boolean"
                ? { requirePlanApproval: r.requirePlanApproval }
                : {}),
              updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : now,
            };
          });
        snap.coreWorkflows = sanitized.length > 0 ? sanitized : createDefaultCoreWorkflows(now);
        return { ok: true, coreWorkflows: snap.coreWorkflows };
      });
    },

    saveWorkflows(body: { workflows?: WorkflowDefinition[] }) {
      return store.mutate("workflows_updated", (snap) => {
        const now = Date.now();
        const rawList = Array.isArray(body.workflows) ? body.workflows : [];
        snap.workflows = rawList
          .filter((w): w is WorkflowDefinition => Boolean(w && typeof w === "object"))
          .map((w) => ({
            id: typeof w.id === "string" && w.id.trim() ? w.id.trim() : makeId("wf"),
            name: String(w.name ?? "未命名工作流").trim() || "未命名工作流",
            ...(typeof w.description === "string" ? { description: w.description } : {}),
            groupId: typeof w.groupId === "string" && w.groupId.trim() ? w.groupId.trim() : null,
            steps: sanitizeWorkflowSteps(w.steps),
            updatedAt: typeof w.updatedAt === "number" ? w.updatedAt : now,
          }));
        const validIds = new Set(snap.workflows.map((w) => w.id));
        for (const grp of snap.groups) {
          if (grp.activeWorkflowId && !validIds.has(grp.activeWorkflowId)) {
            grp.activeWorkflowId = null;
          }
        }
        return { ok: true, workflows: snap.workflows };
      });
    },
  };
}
