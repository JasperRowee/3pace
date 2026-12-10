/**
 * Lossless bridge between the legacy board model (`BoardNode[]` with `connectToIds`) and canvas elements.
 *
 * Storage: every canvas element rides on one `boardNodes` carrier (`node.el`). The carrier's legacy fields are the
 * element's projection — containers keep id / kind / x / y / w / h / label / sublabel / connectToIds, arrows and
 * bound labels are zero-size and unlabeled — so old clients, the doc card preview, full-text search, the vault and
 * P2P / cloud sync keep working on the field they already know.
 *
 * Reading (`boardNodesToElements`): a carrier's element is re-hydrated; when an old client edited the legacy fields
 * (moved / relabelled a node, changed its connections, added a node without `el`) those edits win.
 */
import type { BoardNode } from "../../models.ts";
import { addBound, makeArrow, makeBoundText, placeBoundText, removeBound, rerouteArrowsOf } from "./geometry.ts";
import {
  BOARD_CONTAINER_TYPES,
  BOARD_NOTE_FILL,
  boundTextOf,
  makeElement,
  sanitizeBoardScene,
  type BoardElement,
  type LegacyBoardKind,
} from "./scene.ts";

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const LEGACY_KINDS = new Set(["rect", "pill", "note"]);

function joinLabel(label: string, sublabel?: string): string {
  return sublabel ? `${label}\n${sublabel}` : label;
}

/** label / sublabel of a container as the legacy model sees it. */
export function projectLabel(els: readonly BoardElement[], container: BoardElement): { label: string; sublabel?: string } {
  const text = boundTextOf(els, container.id)?.text ?? "";
  const sub = container.customData?.legacy?.sublabel;
  if (sub !== undefined && text.endsWith(`\n${sub}`)) return { label: text.slice(0, -(sub.length + 1)), sublabel: sub };
  return { label: text };
}

function legacyKindOf(el: BoardElement): BoardNode["kind"] {
  if (el.customData?.legacy) return el.customData.legacy.kind;
  if (el.type === "rectangle") return "rect";
  if (el.type === "ellipse" || el.type === "diamond" || el.type === "frame") return el.type;
  if (el.type === "text") return "text";
  if (el.type === "freedraw") return "ink";
  return "edge";
}

function migrateNode(n: BoardNode, id: string, taken: Set<string>): BoardElement[] {
  const kind = (LEGACY_KINDS.has(n.kind) ? n.kind : "rect") as LegacyBoardKind;
  const box = makeElement("rectangle", id, {
    x: Number.isFinite(n.x) ? n.x : 0,
    y: Number.isFinite(n.y) ? n.y : 0,
    width: Number.isFinite(n.w) && n.w > 0 ? n.w : 160,
    height: Number.isFinite(n.h) && n.h > 0 ? n.h : 64,
    roundness: { type: 3 },
    backgroundColor: kind === "note" ? BOARD_NOTE_FILL : "transparent",
    customData: { legacy: { kind, ...(n.sublabel ? { sublabel: n.sublabel } : {}) } },
  });
  const value = joinLabel(String(n.label ?? ""), n.sublabel);
  if (!value) return [box];
  const text = makeBoundText(uniqueId(`${id.slice(0, 72)}__label`, taken), box, value);
  addBound(box, { id: text.id, type: "text" });
  return [box, text];
}

function uniqueId(base: string, taken: Set<string>): string {
  let id = base.slice(0, 80);
  for (let i = 2; taken.has(id); i += 1) id = `${base.slice(0, 74)}_${i}`;
  taken.add(id);
  return id;
}

/** Legacy / carrier nodes → canvas elements (old-client edits on the legacy fields win). */
export function boardNodesToElements(nodes: readonly BoardNode[] | null | undefined): BoardElement[] {
  const list = Array.isArray(nodes) ? nodes.filter((n) => n && typeof n === "object" && typeof n.id === "string") : [];
  const carried = sanitizeBoardScene(
    list.filter((n) => n.el).map((n) => n.el),
    { mode: "lenient", allowGhost: true },
  );
  const carriedById = new Map((carried.ok ? carried.elements : []).map((e) => [e.id, e]));
  const taken = new Set<string>(carriedById.keys());
  const idMap = new Map<string, string>();
  const out: BoardElement[] = [];

  // Every real legacy node id is reserved before any derived id (labels, arrows, renamed nodes) is allocated,
  // so a derived id can never take a real node's id whatever the node order.
  const reserved = new Map<BoardNode, string>();
  for (const n of list) {
    if (n.el || !SAFE_ID.test(n.id) || taken.has(n.id)) continue;
    taken.add(n.id);
    reserved.set(n, n.id);
  }
  for (const n of list) {
    const el = n.el ? carriedById.get(n.el.id) : undefined;
    if (el && el.id === n.id) {
      out.push(structuredClone(el));
      idMap.set(n.id, el.id);
      continue;
    }
    if (n.el) continue; // unsafe carrier element was dropped
    // a legacy node (no element yet): migrate it
    const id = reserved.get(n) ?? uniqueId(`node_${idMap.size}`, taken);
    idMap.set(n.id, id);
    for (const e of migrateNode(n, id, taken)) {
      taken.add(e.id);
      out.push(e);
    }
  }

  const byId = new Map(out.map((e) => [e.id, e]));
  // old-client edits on carriers: geometry and label of containers
  for (const n of list) {
    const id = idMap.get(n.id);
    const box = id ? byId.get(id) : undefined;
    if (!box || !n.el || !BOARD_CONTAINER_TYPES.has(box.type)) continue;
    const moved = box.x !== n.x || box.y !== n.y || box.width !== n.w || box.height !== n.h;
    if (moved && [n.x, n.y, n.w, n.h].every((v) => Number.isFinite(v)) && n.w > 0 && n.h > 0) {
      Object.assign(box, { x: n.x, y: n.y, width: n.w, height: n.h, version: box.version + 1 });
      const t = boundTextOf(out, box.id);
      if (t) placeBoundText(t, box);
      rerouteArrowsOf(out, box.id);
    }
    const now = projectLabel(out, box);
    const wanted = { label: String(n.label ?? ""), sublabel: n.sublabel || undefined };
    if (now.label !== wanted.label || (now.sublabel ?? undefined) !== wanted.sublabel) {
      const value = joinLabel(wanted.label, wanted.sublabel);
      if (box.customData?.legacy) {
        box.customData = { ...box.customData, legacy: { kind: box.customData.legacy.kind, ...(wanted.sublabel ? { sublabel: wanted.sublabel } : {}) } };
      }
      let t = boundTextOf(out, box.id);
      if (!t && value) {
        t = makeBoundText(uniqueId(`${box.id.slice(0, 72)}__label`, taken), box, value);
        addBound(box, { id: t.id, type: "text" });
        out.splice(out.indexOf(box) + 1, 0, t);
        byId.set(t.id, t);
      } else if (t) {
        Object.assign(t, { text: value, originalText: value, version: t.version + 1 });
        placeBoundText(t, box);
      }
    }
  }

  // connections: connectToIds is authoritative for arrows between two containers
  const removed = new Set<string>();
  for (const n of list) {
    const srcId = idMap.get(n.id);
    const src = srcId ? byId.get(srcId) : undefined;
    if (!src || !BOARD_CONTAINER_TYPES.has(src.type)) continue;
    const wanted: string[] = (Array.isArray(n.connectToIds) ? n.connectToIds : [])
      .map((t: string) => idMap.get(t))
      .filter((t: string | undefined): t is string => Boolean(t && t !== src.id && byId.get(t) && BOARD_CONTAINER_TYPES.has(byId.get(t)!.type)));
    const existing = out.filter(
      (a) => a.type === "arrow" && !a.isDeleted && a.startBinding?.elementId === src.id && a.endBinding && BOARD_CONTAINER_TYPES.has(byId.get(a.endBinding.elementId)?.type ?? ""),
    );
    if (n.el && Array.isArray(n.connectToIds)) {
      for (const a of existing) {
        if (!wanted.includes(a.endBinding!.elementId)) removed.add(a.id);
      }
    }
    for (const t of [...new Set<string>(wanted)]) {
      if (existing.some((a) => a.endBinding?.elementId === t)) continue;
      const dst = byId.get(t)!;
      const arrow = makeArrow(uniqueId(`edge__${src.id.slice(0, 36)}__${t.slice(0, 36)}`, taken), src, dst);
      addBound(src, { id: arrow.id, type: "arrow" });
      addBound(dst, { id: arrow.id, type: "arrow" });
      out.push(arrow);
      byId.set(arrow.id, arrow);
    }
  }
  if (removed.size === 0) return out;
  for (const id of [...removed]) {
    for (const t of out) if (t.type === "text" && t.containerId === id) removed.add(t.id);
  }
  const kept = out.filter((e) => !removed.has(e.id));
  for (const e of kept) for (const id of removed) removeBound(e, id);
  return kept;
}

/** Canvas elements → carrier nodes (deleted elements are not persisted). */
export function elementsToBoardNodes(elements: readonly BoardElement[]): BoardNode[] {
  const live = elements.filter((e) => !e.isDeleted);
  const byId = new Map(live.map((e) => [e.id, e]));
  return live.map((el) => {
    const kind = legacyKindOf(el);
    const node: BoardNode = { id: el.id, kind, x: el.x, y: el.y, w: 0, h: 0, label: "", el: structuredClone(el) };
    if (BOARD_CONTAINER_TYPES.has(el.type)) {
      const { label, sublabel } = projectLabel(live, el);
      node.w = el.width;
      node.h = el.height;
      node.label = label;
      if (sublabel !== undefined) node.sublabel = sublabel;
      const targets: string[] = [];
      for (const a of live) {
        if (a.type !== "arrow" || a.startBinding?.elementId !== el.id || !a.endBinding) continue;
        const end = byId.get(a.endBinding.elementId);
        if (end && BOARD_CONTAINER_TYPES.has(end.type) && !targets.includes(end.id)) targets.push(end.id);
      }
      node.connectToIds = targets;
    } else if (el.type === "text" && !el.containerId) {
      node.w = el.width;
      node.h = el.height;
      node.label = el.text ?? "";
    } else if (el.type === "freedraw") {
      node.w = el.width;
      node.h = el.height;
    }
    return node;
  });
}
