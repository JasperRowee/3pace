/**
 * Pure client model of the board editor: doc ⇄ canvas scene, ghost styling, the persisted projection and the
 * pending-ghost list. The canvas (Excalidraw) only ever sees what these helpers hand it; what is saved goes back
 * through `boardPersistNodes` (ghosts are server-owned, unsafe element types never leave the client).
 */
import {
  BOARD_FONT_FAMILY,
  BOARD_INK,
  addBound,
  applyBoardOps,
  boardHunkDecider,
  boardNodesToElements,
  elementsToBoardNodes,
  ghostMark,
  makeBoundText,
  makeElement,
  resolveBoardGhosts,
  sanitizeBoardScene,
  type BoardElement,
  type BoardNode,
  type DocItem,
  type InlineDiffHunk,
  type ReviewDiffItem,
} from "@3pace/shared";

export const GHOST_OPACITY = 40;
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

/** Ghost proposal look: dashed, translucent, locked (not editable until landed). */
export function styleGhost(el: BoardElement): BoardElement {
  return { ...el, strokeStyle: el.type === "text" ? el.strokeStyle : "dashed", opacity: GHOST_OPACITY, locked: true };
}

/** Board reviews of this doc. */
function boardReviewsOf(docId: string, reviews: readonly ReviewDiffItem[]): ReviewDiffItem[] {
  return reviews.filter((r) => r.kind === "board" && r.docId === docId);
}

/** Doc → canvas scene: live elements + still-pending ghosts (decided ghosts settled the same way the server does). */
export function boardSceneFromDoc(doc: DocItem, reviews: readonly ReviewDiffItem[]): BoardElement[] {
  const scene = resolveBoardGhosts(boardNodesToElements(doc.boardNodes), boardHunkDecider(boardReviewsOf(doc.id, reviews)));
  return scene.map((e) => (ghostMark(e) ? styleGhost(e) : e));
}

/** Canvas scene → persisted carrier nodes: ghosts, deleted and non-whitelisted elements stripped, system font pinned. */
export function boardPersistNodes(scene: readonly unknown[]): BoardNode[] {
  const candidates = scene
    .filter((e): e is BoardElement => Boolean(e) && typeof e === "object" && !(e as BoardElement).isDeleted && !ghostMark(e as BoardElement))
    .map((e) => (e.type === "text" ? { ...e, fontFamily: BOARD_FONT_FAMILY } : e));
  const clean = sanitizeBoardScene(candidates, { mode: "lenient" });
  return elementsToBoardNodes(clean.ok ? clean.elements : []);
}

/** Element id → version of the live (non-ghost) scene: the base a save is merged against on the server. */
export function boardBaseVersions(scene: readonly BoardElement[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of scene) if (!e.isDeleted && !ghostMark(e)) out[e.id] = e.version;
  return out;
}

/**
 * Change identity of one element under the server's merge rule (`merge.ts`: higher version, then lower
 * versionNonce) plus its layer position (fractional index): two copies the server tells apart are never "equal" here.
 */
const elementKey = (e: BoardElement) => `${e.id}:${e.version}:${e.versionNonce}:${e.index ?? ""}`;

/**
 * Change key of the live (non-ghost) scene, in layer (array) order. Equal keys → nothing to save; a same-version
 * copy with another nonce or a pure reorder is a change.
 */
export function boardSceneKey(scene: readonly BoardElement[]): string {
  return scene
    .filter((e) => !e.isDeleted && !ghostMark(e))
    .map(elementKey)
    .join("|");
}

/**
 * What an element looks like / means, for the server's last tie-break (`merge.ts` `newest`: same version AND
 * versionNonce → the lexicographically lower JSON wins). EVERY `BoardElement` field is classified here — the
 * `Record<keyof BoardElement, …>` makes a new field a compile error until it is — and every rendered one counts:
 * `seed` (Rough.js strokes), `pressures` / `simulatePressure` (freedraw width), `autoResize`, … Left out: identity
 * and order (already in `elementKey`), the `updated` timestamp and the delete flag (deleted copies are filtered).
 * FNV-1a over the field values keeps the key short.
 */
const FIELD_ROLE = {
  id: "identity", version: "identity", versionNonce: "identity", index: "identity", updated: "bookkeeping", isDeleted: "bookkeeping",
  type: "content", x: "content", y: "content", width: "content", height: "content", angle: "content", strokeColor: "content",
  backgroundColor: "content", fillStyle: "content", strokeWidth: "content", strokeStyle: "content", roughness: "content",
  opacity: "content", groupIds: "content", frameId: "content", roundness: "content", seed: "content", boundElements: "content",
  link: "content", locked: "content", customData: "content", text: "content", originalText: "content", fontSize: "content",
  fontFamily: "content", textAlign: "content", verticalAlign: "content", containerId: "content", lineHeight: "content",
  autoResize: "content", points: "content", startBinding: "content", endBinding: "content", startArrowhead: "content",
  endArrowhead: "content", elbowed: "content", pressures: "content", simulatePressure: "content", name: "content",
} as const satisfies Record<keyof BoardElement, "identity" | "bookkeeping" | "content">;
const CONTENT_FIELDS = (Object.keys(FIELD_ROLE) as Array<keyof BoardElement>).filter((f) => FIELD_ROLE[f] === "content");
function contentHash(e: BoardElement): string {
  const json = JSON.stringify(CONTENT_FIELDS.map((f) => e[f] ?? null));
  let h = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) {
    h ^= json.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * Change key of the whole scene including ghosts, in layer order (decides whether an external doc change must
 * reach the canvas: a conflict the server settled by versionNonce, a layer-order change, or a same version +
 * nonce conflict the server settled by content, must). The live save key (`boardSceneKey`) stays
 * version-based: every local edit bumps the version, and kernel-side normalisation must never look like an edit.
 */
export function boardFullKey(scene: readonly BoardElement[]): string {
  return scene
    .filter((e) => !e.isDeleted)
    .map((e) => `${elementKey(e)}#${contentHash(e)}`)
    .join("|");
}

export interface GhostHunkRow {
  id: string;
  op: InlineDiffHunk["op"];
  summary: string;
}
export interface GhostGroup {
  reviewId: string;
  title: string;
  hunks: GhostHunkRow[];
}

/** Pending AI proposals shown on the canvas, grouped by review (only hunks whose ghosts are still on the canvas). */
export function pendingGhostGroups(scene: readonly BoardElement[], reviews: readonly ReviewDiffItem[]): GhostGroup[] {
  const onCanvas = new Set<string>();
  for (const e of scene) {
    const g = ghostMark(e);
    if (g && !e.isDeleted) onCanvas.add(`${g.reviewId}\u0000${g.hunkId}`);
  }
  const out: GhostGroup[] = [];
  for (const r of reviews) {
    if (r.kind !== "board" || r.status === "accepted" || r.status === "reverted") continue;
    const hunks = (r.hunks ?? [])
      .filter((h) => h.status === "pending" && onCanvas.has(`${r.id}\u0000${h.id}`))
      .map((h) => ({ id: h.id, op: h.op, summary: (h.after || h.before).split("\n")[0] ?? "" }));
    if (hunks.length) out.push({ reviewId: r.id, title: r.summary || `${r.botName || "AI"} 的白板提案`, hunks });
  }
  return out;
}

/** "添加节点": a labelled container centred on `at` (scene coordinates), cascading away from overlapping nodes. */
export function addNodeAt(scene: readonly BoardElement[], at: { x: number; y: number }, label: string, newId: () => string): BoardElement[] {
  const w = 192;
  const h = 72;
  let x = at.x - w / 2;
  let y = at.y - h / 2;
  const liveShapes = scene.filter((e) => !e.isDeleted && !ghostMark(e) && e.type !== "text" && e.type !== "arrow" && e.type !== "line");
  const collides = (cx: number, cy: number) =>
    liveShapes.some((e) => Math.abs((e.x ?? 0) - cx) < 28 && Math.abs((e.y ?? 0) - cy) < 28);
  let step = 0;
  while (collides(x, y) && step < 24) {
    step += 1;
    x += 32;
    y += 32;
  }
  const id = newId();
  const box = makeElement("rectangle", id, { x, y, width: w, height: h, roundness: { type: 3 } });
  const text = makeBoundText(`${id.slice(0, 72)}__label`, box, label);
  addBound(box, { id: text.id, type: "text" });
  return [...scene, box, text];
}

/**
 * Imported elements (Mermaid → canvas): monochrome ink, no fills, system font, fresh safe ids that do not collide
 * with the scene (bindings / containers remapped).
 */
export function normalizeImportedElements(raw: readonly BoardElement[], taken: ReadonlySet<string>, newId: (i: number) => string): BoardElement[] {
  const ids = new Map<string, string>();
  const used = new Set(taken);
  raw.forEach((e, i) => {
    let id = newId(i);
    while (used.has(id) || !SAFE_ID.test(id)) id = `${newId(i)}_${used.size}`;
    used.add(id);
    ids.set(e.id, id);
  });
  const map = (id: string | null | undefined) => (id ? (ids.get(id) ?? null) : null);
  return raw.map((e) => {
    const out: BoardElement = {
      ...structuredClone(e),
      id: ids.get(e.id)!,
      strokeColor: BOARD_INK,
      backgroundColor: "transparent",
      groupIds: [],
      frameId: null,
      link: null,
      locked: false,
      customData: undefined,
    };
    delete out.customData;
    if (out.type === "text") {
      out.fontFamily = BOARD_FONT_FAMILY;
      if (e.containerId) out.containerId = map(e.containerId);
    }
    if (e.boundElements) out.boundElements = e.boundElements.filter((b) => ids.has(b.id)).map((b) => ({ ...b, id: ids.get(b.id)! }));
    if (e.startBinding) out.startBinding = ids.has(e.startBinding.elementId) ? { ...e.startBinding, elementId: ids.get(e.startBinding.elementId)! } : null;
    if (e.endBinding) out.endBinding = ids.has(e.endBinding.elementId) ? { ...e.endBinding, elementId: ids.get(e.endBinding.elementId)! } : null;
    return out;
  });
}

/** Auto layout of the selection (or the whole board) — live elements only, ghosts kept as they are. */
export function autoLayoutScene(scene: readonly BoardElement[], nodeIds: readonly string[], dir: "LR" | "TB" | "tree" = "LR"): BoardElement[] | null {
  const live = scene.filter((e) => !e.isDeleted && !ghostMark(e));
  const ghosts = scene.filter((e) => !e.isDeleted && ghostMark(e));
  const ids = nodeIds.length > 1 ? [...nodeIds] : undefined;
  const r = applyBoardOps(live, [{ op: "auto_layout", dir, ...(ids ? { ids } : {}) }], { newId: () => `n_${Date.now().toString(36)}` });
  return r.ok ? [...r.elements, ...ghosts] : null;
}
