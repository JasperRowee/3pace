/**
 * Applies structured ops to a scene — atomically: either every op applies and the result passes `checkScene` (and the
 * size limit), or nothing changes and the failing op index is reported. The input scene is never mutated (copy on
 * write: untouched node objects are shared with the result).
 */
import { nodeBounds, unionBounds } from "../geometry/bounds.ts";
import { compareZ, isValidZKey, keyBetween, keysBetween } from "../model/fractional-index.ts";
import { NODE_ID_RE } from "../model/ids.ts";
import { DESIGN_LIMITS } from "../model/limits.ts";
import { isContainer, type DesignAsset, type DesignNode, type DesignPage, type DesignScene, type SceneMeta, type SceneMode } from "../model/types.ts";
import { checkScene, validateAsset, validateNode, validatePage, type DesignErrorCode } from "../model/validate.ts";
import { serializeScene } from "../serialize/canonical.ts";
import { IMMUTABLE_PROPS, type DesignOp } from "./schema.ts";

export type { DesignOp } from "./schema.ts";

export type ApplyErrorCode = DesignErrorCode | "NOT_FOUND" | "CONFLICT" | "LOCKED" | "BAD_OPS";
export type ApplyFailure = { ok: false; code: ApplyErrorCode; reason: string; index: number };
export type ApplyResult = { ok: true; scene: DesignScene; touched: string[] } | ApplyFailure;

export interface ApplyOptions {
  /** editor undo / redo: may edit locked nodes */
  force?: boolean;
  /** skip the serialized-size check (hot editor paths); the server always checks */
  skipSizeCheck?: boolean;
}

class OpError extends Error {
  constructor(
    readonly code: ApplyErrorCode,
    reason: string,
  ) {
    super(reason);
  }
}
const fail = (code: ApplyErrorCode, reason: string): never => {
  throw new OpError(code, reason);
};

/** Props that may change on a locked node (layers panel toggles). */
const LOCK_EXEMPT = new Set(["locked", "visible", "name"]);
const META_ID_RE = /^[A-Za-z0-9_.-]{1,200}$/;

interface Work {
  mode: SceneMode;
  meta: SceneMeta;
  pages: Map<string, DesignPage>;
  nodes: Map<string, DesignNode>;
  assets: Map<string, DesignAsset>;
  touched: Set<string>;
  force: boolean;
}

function kids(w: Work, parentId: string): DesignNode[] {
  const out: DesignNode[] = [];
  for (const n of w.nodes.values()) if (n.parentId === parentId) out.push(n);
  return out.sort(compareZ);
}
function subtree(w: Work, id: string): string[] {
  const byParent = new Map<string, string[]>();
  for (const n of w.nodes.values()) {
    const l = byParent.get(n.parentId);
    if (l) l.push(n.id);
    else byParent.set(n.parentId, [n.id]);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (x: string) => {
    if (seen.has(x)) return;
    seen.add(x);
    out.push(x);
    for (const c of byParent.get(x) ?? []) walk(c);
  };
  walk(id);
  return out;
}
function mustNode(w: Work, id: string): DesignNode {
  return w.nodes.get(id) ?? fail("NOT_FOUND", `node ${id} does not exist`);
}
function assertUnlocked(w: Work, n: DesignNode, what: string) {
  if (n.locked && !w.force) fail("LOCKED", `${n.id} is locked; unlock it before ${what}`);
}
function put(w: Work, raw: unknown): DesignNode {
  const r = validateNode(raw);
  if (!r.ok) fail(r.code, r.reason);
  const node = (r as { node: DesignNode }).node;
  w.nodes.set(node.id, node);
  w.touched.add(node.id);
  return node;
}
function isAncestor(w: Work, ancestorId: string, nodeId: string): boolean {
  const seen = new Set<string>();
  let cur = w.nodes.get(nodeId)?.parentId;
  while (cur && w.nodes.has(cur) && !seen.has(cur)) {
    if (cur === ancestorId) return true;
    seen.add(cur);
    cur = w.nodes.get(cur)!.parentId;
  }
  return false;
}

/** z for a node placed under `parentId` just below `beforeId` (null → on top). Renumbers siblings on a z tie. */
function zFor(w: Work, parentId: string, selfId: string, beforeId: string | null | undefined): string {
  const sibs = kids(w, parentId).filter((n) => n.id !== selfId);
  const at = beforeId ? sibs.findIndex((n) => n.id === beforeId) : sibs.length;
  if (beforeId && at < 0) fail("NOT_FOUND", `beforeId ${beforeId} is not a child of ${parentId}`);
  const prev = sibs[at - 1]?.z ?? null;
  const next = sibs[at]?.z ?? null;
  try {
    return keyBetween(prev, next);
  } catch {
    // equal z keys among siblings: give everyone fresh keys around the insertion point
    const keys = keysBetween(null, null, sibs.length + 1);
    sibs.forEach((n, i) => {
      const k = keys[i < at ? i : i + 1]!;
      if (n.z !== k) put(w, { ...n, z: k });
    });
    return keys[at]!;
  }
}

function deleteSubtree(w: Work, id: string) {
  const gone = new Set(subtree(w, id));
  for (const x of gone) w.nodes.delete(x);
  for (const n of [...w.nodes.values()]) {
    if (n.type === "mosaic" && gone.has(n.targetId)) {
      w.nodes.delete(n.id);
      gone.add(n.id);
    }
  }
  for (const n of [...w.nodes.values()]) {
    if ((n.type === "frame" || n.type === "group") && n.maskId && gone.has(n.maskId)) {
      const { maskId: _m, ...rest } = n;
      void _m;
      w.nodes.set(n.id, rest as DesignNode);
      w.touched.add(n.id);
    }
  }
  for (const x of gone) w.touched.add(x);
}

function applyOne(w: Work, op: DesignOp): void {
  switch (op.op) {
    case "create_page": {
      const p = op.page;
      if (typeof p.id === "string" && w.pages.has(p.id)) fail("CONFLICT", `page ${p.id} already exists`);
      const last = [...w.pages.values()].sort(compareZ).at(-1);
      const r = validatePage({ name: "Page", ...p, z: p.z ?? keyBetween(last?.z ?? null, null) });
      if (!r.ok) fail(r.code, r.reason);
      const page = (r as { page: DesignPage }).page;
      w.pages.set(page.id, page);
      return;
    }
    case "update_page": {
      const cur = w.pages.get(op.id) ?? fail("NOT_FOUND", `page ${op.id} does not exist`);
      const r = validatePage({ ...cur, ...(op.name !== undefined ? { name: op.name } : {}), ...(op.z !== undefined ? { z: op.z } : {}) });
      if (!r.ok) fail(r.code, r.reason);
      w.pages.set(op.id, (r as { page: DesignPage }).page);
      return;
    }
    case "delete_page": {
      if (!w.pages.has(op.id)) fail("NOT_FOUND", `page ${op.id} does not exist`);
      if (w.pages.size <= 1) fail("BAD_FIELD", "the last page cannot be deleted");
      for (const n of kids(w, op.id)) deleteSubtree(w, n.id);
      w.pages.delete(op.id);
      return;
    }
    case "create_node": {
      const raw = op.node;
      if (typeof raw.id === "string" && w.nodes.has(raw.id)) fail("CONFLICT", `node ${raw.id} already exists`);
      const parentId = typeof raw.parentId === "string" ? raw.parentId : "";
      const z = raw.z === undefined ? zFor(w, parentId, String(raw.id), null) : raw.z;
      put(w, { ...raw, z });
      return;
    }
    case "set_props": {
      const n = mustNode(w, op.id);
      const keys = Object.keys(op.props);
      const bad = keys.find((k) => IMMUTABLE_PROPS.has(k));
      if (bad) fail("BAD_OPS", `set_props cannot change ${bad}`);
      if (n.locked && !w.force && op.props.locked !== false && keys.some((k) => !LOCK_EXEMPT.has(k))) assertUnlocked(w, n, "editing it");
      const merged: Record<string, unknown> = { ...n };
      for (const k of keys) {
        const v = op.props[k];
        if (v === null) delete merged[k];
        else merged[k] = v;
      }
      put(w, merged);
      return;
    }
    case "set_image_adjust": {
      const n = mustNode(w, op.id);
      if (n.type !== "image") fail("BAD_FIELD", `${op.id} is not an image`);
      assertUnlocked(w, n, "editing it");
      const merged: Record<string, unknown> = { ...n };
      if (op.adjust === null) delete merged.adjust;
      else merged.adjust = op.adjust;
      put(w, merged);
      return;
    }
    case "move": {
      const n = mustNode(w, op.id);
      assertUnlocked(w, n, "moving it");
      if (!w.pages.has(op.parentId)) {
        const parent = w.nodes.get(op.parentId) ?? fail("NOT_FOUND", `parent ${op.parentId} does not exist`);
        if (!isContainer(parent)) fail("BAD_FIELD", `${op.parentId} is a ${parent.type}; only frames and groups hold children`);
        if (op.parentId === n.id || isAncestor(w, n.id, op.parentId)) fail("CYCLE", `${n.id} cannot move inside itself`);
      }
      const z = op.z !== undefined ? (isValidZKey(op.z, DESIGN_LIMITS.maxZKey) ? op.z : fail("BAD_FIELD", "z must be a fractional index key")) : zFor(w, op.parentId, n.id, op.beforeId);
      put(w, { ...w.nodes.get(n.id)!, parentId: op.parentId, z });
      return;
    }
    case "delete_node": {
      const n = mustNode(w, op.id);
      assertUnlocked(w, n, "deleting it");
      deleteSubtree(w, n.id);
      return;
    }
    case "create_frame_from_selection": {
      if (w.nodes.has(op.id)) fail("CONFLICT", `node ${op.id} already exists`);
      const ids = [...new Set(op.ids)];
      const nodes = ids.map((id) => mustNode(w, id));
      const parentId = nodes[0]!.parentId;
      if (nodes.some((n) => n.parentId !== parentId)) fail("BAD_FIELD", "create_frame_from_selection: every node must have the same parent");
      for (const n of nodes) assertUnlocked(w, n, "wrapping it");
      const b = unionBounds(nodes.map(nodeBounds))!;
      const top = [...nodes].sort(compareZ).at(-1)!;
      const kind = op.kind === "group" ? "group" : "frame";
      put(w, {
        id: op.id,
        type: kind,
        parentId,
        z: top.z,
        name: op.name ?? (kind === "group" ? "Group" : "Frame"),
        x: b.x,
        y: b.y,
        w: b.w,
        h: b.h,
        fills: [],
        ...(kind === "frame" ? { clip: false, preset: "free" } : {}),
      });
      for (const n of nodes) put(w, { ...n, parentId: op.id, x: n.x - b.x, y: n.y - b.y });
      return;
    }
    case "duplicate": {
      const src = mustNode(w, op.id);
      if (!NODE_ID_RE.test(op.newId)) fail("BAD_ID", `newId ${op.newId} is not a node id`);
      const ids = subtree(w, src.id);
      const map = new Map(ids.map((id, i) => [id, i === 0 ? op.newId : `${op.newId}_${i.toString(36)}`]));
      for (const nid of map.values()) {
        if (w.nodes.has(nid)) fail("CONFLICT", `node ${nid} already exists`);
        if (!NODE_ID_RE.test(nid)) fail("BAD_ID", `duplicate id ${nid} is too long; use a shorter newId`);
      }
      const sibs = kids(w, src.parentId);
      const next = sibs[sibs.findIndex((s) => s.id === src.id) + 1];
      const rootZ = next && next.z > src.z ? keyBetween(src.z, next.z) : keyBetween(src.z, null);
      const dx = typeof op.dx === "number" && Number.isFinite(op.dx) ? op.dx : 16;
      const dy = typeof op.dy === "number" && Number.isFinite(op.dy) ? op.dy : 16;
      for (const id of ids) {
        const n = w.nodes.get(id)!;
        const copy: Record<string, unknown> = { ...n, id: map.get(id), locked: false };
        if (id === src.id) Object.assign(copy, { z: rootZ, x: n.x + dx, y: n.y + dy, name: n.name ? `${n.name} 副本` : n.name });
        else copy.parentId = map.get(n.parentId) ?? n.parentId;
        if ("maskId" in n && n.maskId) copy.maskId = map.get(n.maskId) ?? n.maskId;
        if (n.type === "mosaic") copy.targetId = map.get(n.targetId) ?? n.targetId;
        put(w, copy);
      }
      return;
    }
    case "add_asset": {
      const r = validateAsset(op.asset);
      if (!r.ok) fail(r.code, r.reason);
      const a = (r as { asset: DesignAsset }).asset;
      if (w.assets.has(a.id)) fail("CONFLICT", `asset ${a.id} already exists`);
      w.assets.set(a.id, a);
      return;
    }
    case "remove_asset": {
      if (!w.assets.has(op.id)) fail("NOT_FOUND", `asset ${op.id} does not exist`);
      const user = [...w.nodes.values()].find((n) => n.type === "image" && n.assetId === op.id);
      if (user) fail("DANGLING_REF", `asset ${op.id} is still used by ${user.id}`);
      w.assets.delete(op.id);
      return;
    }
    case "set_scene": {
      if (op.mode !== undefined) {
        if (op.mode !== "design" && op.mode !== "image") fail("BAD_FIELD", "mode must be design or image");
        w.mode = op.mode;
      }
      if (op.sourceDocId === null) w.meta = {};
      else if (op.sourceDocId !== undefined) {
        if (typeof op.sourceDocId !== "string" || !META_ID_RE.test(op.sourceDocId)) fail("BAD_ID", "sourceDocId is not a doc id");
        w.meta = { sourceDocId: op.sourceDocId };
      }
      return;
    }
    default:
      fail("BAD_OPS", `unknown op ${JSON.stringify((op as { op?: unknown }).op)}`);
  }
}

export function applyDesignOps(scene: DesignScene, ops: readonly DesignOp[], opts: ApplyOptions = {}): ApplyResult {
  const w: Work = {
    mode: scene.mode,
    meta: { ...scene.meta },
    pages: new Map(scene.pages),
    nodes: new Map(scene.nodes),
    assets: new Map(scene.assets),
    touched: new Set(),
    force: Boolean(opts.force),
  };
  for (let i = 0; i < ops.length; i++) {
    try {
      applyOne(w, ops[i]!);
    } catch (e) {
      if (e instanceof OpError) return { ok: false, code: e.code, reason: e.message, index: i };
      throw e;
    }
  }
  const out: DesignScene = { v: 1, mode: w.mode, meta: w.meta, pages: w.pages, nodes: w.nodes, assets: w.assets };
  const check = checkScene(out);
  if (!check.ok) return { ok: false, code: check.code, reason: check.reason, index: ops.length - 1 };
  if (!opts.skipSizeCheck && serializeScene(out).length > DESIGN_LIMITS.maxSceneBytes) {
    return { ok: false, code: "LIMIT", reason: `场景超过 ${DESIGN_LIMITS.maxSceneBytes} 字节上限`, index: ops.length - 1 };
  }
  return { ok: true, scene: out, touched: [...w.touched] };
}
