import type { AppBootstrapSnapshot, DocItem, InboxItem, MiniAppItem, SkillItem } from "@3pace/shared";

export function slimSkillForBootstrap(sk: SkillItem) {
  return {
    id: sk.id,
    name: sk.name,
    slug: sk.slug,
    description: sk.description,
    version: sk.version,
    author: sk.author,
    category: sk.category ?? null,
    installed: sk.installed,
    ...(sk.isSuperpowerPreset !== undefined ? { isSuperpowerPreset: sk.isSuperpowerPreset } : {}),
    updatedAt: sk.updatedAt,
    contentMd: "",
  };
}

export function slimBotForBootstrap(b: AppBootstrapSnapshot["bots"][number]) {
  return {
    ...b,
    systemPrompt: "",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
  };
}

export function slimMiniAppForBootstrap(app: MiniAppItem) {
  return {
    ...app,
    stateData: undefined,
    htmlContent: app.htmlContent ? "<!--slim-->" : undefined,
  };
}

export function toSlimDoc(doc: DocItem): DocItem {
  const ext = doc as DocItem & {
    mimeType?: string;
    sizeBytes?: number;
    sharedWith?: unknown;
    mountedPath?: string;
    previewUrl?: string;
  };
  return {
    id: doc.id,
    title: doc.title,
    kind: doc.kind,
    ownerId: doc.ownerId,
    ownerName: doc.ownerName,
    ...(doc.ownerNodeId !== undefined ? { ownerNodeId: doc.ownerNodeId } : {}),
    ...(doc.isRemoteShared !== undefined ? { isRemoteShared: doc.isRemoteShared } : {}),
    ...(doc.projectId !== undefined ? { projectId: doc.projectId } : {}),
    ...(doc.groupId !== undefined ? { groupId: doc.groupId } : {}),
    ...(doc.category !== undefined ? { category: doc.category } : {}),
    ...(doc.parentId !== undefined ? { parentId: doc.parentId } : {}),
    visibility: doc.visibility,
    grants: doc.grants,
    content: "",
    ...(doc.pdfUrl !== undefined ? { pdfUrl: doc.pdfUrl } : {}),
    ...(doc.pdfAttachmentId !== undefined ? { pdfAttachmentId: doc.pdfAttachmentId } : {}),
    ...(doc.pdfFileName !== undefined ? { pdfFileName: doc.pdfFileName } : {}),
    ...(doc.pdfSizeBytes !== undefined ? { pdfSizeBytes: doc.pdfSizeBytes } : {}),
    ...(doc.fileUrl !== undefined ? { fileUrl: doc.fileUrl } : {}),
    ...(doc.fileAttachmentId !== undefined ? { fileAttachmentId: doc.fileAttachmentId } : {}),
    ...(doc.fileName !== undefined ? { fileName: doc.fileName } : {}),
    ...(doc.fileSizeBytes !== undefined ? { fileSizeBytes: doc.fileSizeBytes } : {}),
    ...(doc.fileMime !== undefined ? { fileMime: doc.fileMime } : {}),
    ...(ext.mimeType !== undefined ? { mimeType: ext.mimeType } : {}),
    ...(ext.sizeBytes !== undefined ? { sizeBytes: ext.sizeBytes } : {}),
    ...(ext.sharedWith !== undefined ? { sharedWith: ext.sharedWith } : {}),
    ...(ext.mountedPath !== undefined ? { mountedPath: ext.mountedPath } : {}),
    ...(ext.previewUrl !== undefined ? { previewUrl: ext.previewUrl } : {}),
    createdBy: doc.createdBy,
    ...(doc.createdByBotId !== undefined ? { createdByBotId: doc.createdByBotId } : {}),
    updatedAt: doc.updatedAt,
    createdAt: doc.createdAt,
  } as DocItem;
}

export function slimInboxItemBody<T extends InboxItem>(item: T): T {
  const rec = item as T & { body?: string };
  if (typeof rec.body === "string" && rec.body.length > 600) {
    return { ...rec, body: rec.body.slice(0, 600) };
  }
  return item;
}

function mergeOmitted(existing: unknown, added: string[]): string[] {
  const set = new Set<string>();
  if (Array.isArray(existing)) {
    for (const f of existing) {
      if (typeof f === "string" && f) set.add(f);
    }
  }
  for (const f of added) set.add(f);
  return Array.from(set);
}

/**
 * L1 slimming for `/api/snapshot/lite`: blanks heavy fields that are only needed when opening
 * an editor or rendering an item, and records their names in `item.omitted` so desktop can
 * preserve cached values across lite refreshes and fetch full items on demand.
 */
export function slimLiteHeavyFields<T extends Record<string, unknown>>(lite: T): T {
  const out: Record<string, unknown> = { ...lite };

  if (Array.isArray(lite.miniApps)) {
    out.miniApps = (lite.miniApps as Array<Record<string, unknown>>).map((app) => {
      if (!app || typeof app !== "object") return app;
      const added: string[] = [];
      const next: Record<string, unknown> = { ...app };
      if (app.stateData !== undefined) {
        delete next.stateData;
        added.push("stateData");
      }
      if (typeof app.htmlContent === "string" && app.htmlContent.length > 0) {
        next.htmlContent = "";
        added.push("htmlContent");
      }
      if (added.length > 0) {
        next.omitted = mergeOmitted(app.omitted, added);
      }
      return next;
    });
  }

  if (Array.isArray(lite.skills)) {
    out.skills = (lite.skills as Array<Record<string, unknown>>).map((sk) => {
      if (!sk || typeof sk !== "object") return sk;
      if (typeof sk.contentMd === "string" && sk.contentMd.length > 0) {
        return {
          ...sk,
          contentMd: "",
          omitted: mergeOmitted(sk.omitted, ["contentMd"]),
        };
      }
      return sk;
    });
  }

  if (Array.isArray(lite.bots)) {
    out.bots = (lite.bots as Array<Record<string, unknown>>).map((b) => {
      if (!b || typeof b !== "object") return b;
      const added: string[] = [];
      const next: Record<string, unknown> = { ...b };
      if (typeof b.memoryGeneral === "string" && b.memoryGeneral.length > 0) {
        next.memoryGeneral = "";
        added.push("memoryGeneral");
      }
      if (typeof b.memoryOwnerPrivate === "string" && b.memoryOwnerPrivate.length > 0) {
        next.memoryOwnerPrivate = "";
        added.push("memoryOwnerPrivate");
      }
      if (added.length > 0) {
        next.omitted = mergeOmitted(b.omitted, added);
      }
      return next;
    });
  }

  if (Array.isArray(lite.inbox)) {
    out.inbox = (lite.inbox as Array<Record<string, unknown>>).map((item) => {
      if (!item || typeof item !== "object") return item;
      const hasPreview = typeof item.preview === "string" && item.preview.length > 0;
      if (hasPreview && typeof item.summary === "string" && item.summary.length > 0) {
        const { summary: _summary, ...rest } = item;
        return {
          ...rest,
          omitted: mergeOmitted(item.omitted, ["summary"]),
        };
      }
      return item;
    });
  }

  return out as T;
}
