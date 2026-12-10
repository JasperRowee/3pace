/**
 * Marquee selection → structured AI capsule (EditorSelectionCapsule, editorKind "board"). The excerpt is the
 * structured topology of the selection; the server re-renders it from the live doc under ACL and never trusts it.
 */
import {
  BOARD_CONTAINER_TYPES,
  ghostMark,
  serializeBoardTopology,
  type BoardElement,
  type DocItem,
  type EditorSelectionCapsule,
} from "@3pace/shared";

/** Selected element ids → topology node ids (a bound label selects its container; ghosts never count). */
export function selectionNodeIds(scene: readonly BoardElement[], selected: Readonly<Record<string, boolean>>): string[] {
  const byId = new Map(scene.filter((e) => !e.isDeleted && !ghostMark(e)).map((e) => [e.id, e]));
  const out = new Set<string>();
  for (const [id, on] of Object.entries(selected)) {
    if (!on) continue;
    const e = byId.get(id);
    if (!e) continue;
    if (e.type === "text" && e.containerId) {
      const host = byId.get(e.containerId);
      if (host && BOARD_CONTAINER_TYPES.has(host.type)) out.add(host.id);
      continue;
    }
    if (BOARD_CONTAINER_TYPES.has(e.type) || e.type === "text") out.add(e.id);
  }
  return [...out].slice(0, 200);
}

export function buildBoardCapsule(input: {
  doc: DocItem;
  scene: readonly BoardElement[];
  selectedIds: Readonly<Record<string, boolean>>;
  headVersionId: string | null;
}): EditorSelectionCapsule {
  const nodeIds = selectionNodeIds(input.scene, input.selectedIds);
  return {
    v: 1,
    editorKind: "board",
    targetId: input.doc.id,
    source: "doc",
    title: input.doc.title || "白板",
    baseVersionId: input.headVersionId,
    anchor: { kind: "nodes", nodeIds },
    excerpt: serializeBoardTopology(input.scene, { nodeIds: nodeIds.length ? nodeIds : null }),
    label: nodeIds.length ? `${nodeIds.length} 个节点` : "整个白板",
  };
}
