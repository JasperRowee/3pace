import type { DocItem, ProjectContentPolicy } from "@3pace/shared";

function normalizeActorId(raw?: string | null): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  return s.replace(/^iroh:\/\//i, "").split(/[?#]/)[0]?.trim().toLowerCase() ?? "";
}

type ExtendedDocItem = DocItem & {
  isRemoteShared?: boolean;
  sharedByFriendId?: string | null;
  ownerNodeId?: string | null;
};

/**
 * Determines whether the current mobile user has read-only access to a document or sheet.
 * Local owners always retain write access; for remote-shared or non-owned documents,
 * enforces project content policy as well as explicit file-access grants (`doc.grants`).
 */
export function isDocReadOnly(params: {
  doc: DocItem;
  projectPolicy?: ProjectContentPolicy;
  currentUserId?: string;
  currentNodeId?: string;
  userProjectIds?: string[];
}): boolean {
  const { doc, projectPolicy, currentUserId, currentNodeId, userProjectIds = [] } = params;
  const extendedDoc = doc as ExtendedDocItem;

  const normMe = normalizeActorId(currentUserId);
  const normMyNode = normalizeActorId(currentNodeId);
  const normOwnerNode = normalizeActorId(extendedDoc.ownerNodeId);
  const normOwner = normalizeActorId(doc.ownerId);

  const isRemoteSharedDoc =
    extendedDoc.isRemoteShared === true ||
    (typeof extendedDoc.sharedByFriendId === "string" &&
      extendedDoc.sharedByFriendId.trim().length > 0) ||
    (Boolean(normOwnerNode) && (!normMyNode || normOwnerNode !== normMyNode));

  if (!isRemoteSharedDoc) {
    const isOwnerByNode = Boolean(normOwnerNode) && Boolean(normMyNode) && normOwnerNode === normMyNode;
    const isOwnerById =
      !normOwner ||
      normOwner === "me" ||
      (Boolean(normMe) && normOwner === normMe) ||
      (Boolean(normMyNode) && normOwner === normMyNode) ||
      (!normMe && !normMyNode);

    if (isOwnerByNode || isOwnerById) {
      return false;
    }
  }

  if (projectPolicy) {
    if (doc.kind === "sheet" && !projectPolicy.allowMemberSheetWrite) return true;
    if (doc.kind !== "sheet" && !projectPolicy.allowMemberDocEdit) return true;
  }

  const grants = Array.isArray(doc.grants) ? doc.grants : [];
  const matchingSelfGrants = grants.filter((g) => {
    if (g.targetKind !== "friend") return false;
    const normTarget = normalizeActorId(g.targetId);
    return (
      normTarget === "me" ||
      (Boolean(normMe) && normTarget === normMe) ||
      (Boolean(normMyNode) && normTarget === normMyNode)
    );
  });
  if (matchingSelfGrants.length > 0) {
    return !matchingSelfGrants.some((g) => g.access === "write");
  }

  const projectIdSet = new Set(userProjectIds);
  if (doc.projectId) {
    projectIdSet.add(doc.projectId);
  }
  const matchingProjectGrants = grants.filter(
    (g) => g.targetKind === "project" && projectIdSet.has(g.targetId),
  );
  if (matchingProjectGrants.length > 0) {
    return !matchingProjectGrants.some((g) => g.access === "write");
  }

  // Mirror server crud-studio.ts: shared project/group docs are collaboratively editable
  // when projectPolicy permits and no explicit read-only self-grant restricts them.
  if (doc.visibility === "shared" && (Boolean(doc.projectId) || Boolean(doc.groupId))) {
    return false;
  }

  return true;
}
