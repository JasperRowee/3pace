/**
 * Structured design edits — ONE vocabulary for the editor (every user gesture is a list of ops on the command stack)
 * and for AI (`design_apply_ops`). The request shape is checked here; every node / asset / page goes through the
 * scene validators when it is applied.
 */
import { DESIGN_LIMITS } from "../model/limits.ts";

export type DesignOp =
  | { op: "create_page"; page: { id: string; name?: string; z?: string } }
  | { op: "update_page"; id: string; name?: string; z?: string }
  | { op: "delete_page"; id: string }
  | { op: "create_node"; node: Record<string, unknown> }
  | { op: "set_props"; id: string; props: Record<string, unknown> }
  | { op: "set_image_adjust"; id: string; adjust: Record<string, unknown> | null }
  | { op: "move"; id: string; parentId: string; beforeId?: string | null; z?: string }
  | { op: "delete_node"; id: string }
  | { op: "create_frame_from_selection"; ids: string[]; id: string; name?: string; kind?: "frame" | "group" }
  | { op: "duplicate"; id: string; newId: string; dx?: number; dy?: number }
  | { op: "add_asset"; asset: Record<string, unknown> }
  | { op: "remove_asset"; id: string }
  | { op: "set_scene"; mode?: "design" | "image"; sourceDocId?: string | null };

export const DESIGN_OP_NAMES = [
  "create_page",
  "update_page",
  "delete_page",
  "create_node",
  "set_props",
  "set_image_adjust",
  "move",
  "delete_node",
  "create_frame_from_selection",
  "duplicate",
  "add_asset",
  "remove_asset",
  "set_scene",
] as const;

/** Structural keys a set_props can never change (use move / create / delete). */
export const IMMUTABLE_PROPS = new Set(["id", "type", "parentId", "z"]);

export type DesignOpsFailure = { ok: false; code: "BAD_OPS"; reason: string; index?: number };

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown, max = 200): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

function shapeProblem(o: Record<string, unknown>): string | null {
  switch (o.op) {
    case "create_page":
      return isObj(o.page) ? null : "create_page needs page";
    case "update_page":
    case "delete_page":
    case "delete_node":
    case "remove_asset":
      return isStr(o.id) ? null : `${String(o.op)} needs id`;
    case "create_node":
      return isObj(o.node) ? null : "create_node needs node";
    case "set_props": {
      if (!isStr(o.id) || !isObj(o.props)) return "set_props needs id and props";
      const bad = Object.keys(o.props).find((k) => IMMUTABLE_PROPS.has(k));
      return bad ? `set_props cannot change ${bad} (use move / create_node / delete_node)` : null;
    }
    case "set_image_adjust":
      return isStr(o.id) && (o.adjust === null || isObj(o.adjust)) ? null : "set_image_adjust needs id and adjust";
    case "move":
      return isStr(o.id) && isStr(o.parentId) ? null : "move needs id and parentId";
    case "create_frame_from_selection":
      return Array.isArray(o.ids) && o.ids.length > 0 && o.ids.length <= 500 && o.ids.every((x) => isStr(x)) && isStr(o.id)
        ? null
        : "create_frame_from_selection needs ids[] and id";
    case "duplicate":
      return isStr(o.id) && isStr(o.newId) ? null : "duplicate needs id and newId";
    case "add_asset":
      return isObj(o.asset) ? null : "add_asset needs asset";
    case "set_scene":
      return null;
    default:
      return `unknown op ${JSON.stringify(o.op)}（可用：${DESIGN_OP_NAMES.join(" / ")}）`;
  }
}

export function parseDesignOps(raw: unknown): { ok: true; ops: DesignOp[] } | DesignOpsFailure {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, code: "BAD_OPS", reason: "ops 必须是非空数组" };
  if (raw.length > DESIGN_LIMITS.maxOps) return { ok: false, code: "BAD_OPS", reason: `一次最多 ${DESIGN_LIMITS.maxOps} 个操作` };
  for (let i = 0; i < raw.length; i++) {
    const o = raw[i];
    if (!isObj(o)) return { ok: false, code: "BAD_OPS", reason: `ops[${i}] 必须是对象`, index: i };
    let size: number;
    try {
      size = JSON.stringify(o).length;
    } catch {
      return { ok: false, code: "BAD_OPS", reason: `ops[${i}] 无法序列化`, index: i };
    }
    if (size > DESIGN_LIMITS.maxOpBytes) return { ok: false, code: "BAD_OPS", reason: `ops[${i}] 超过 ${DESIGN_LIMITS.maxOpBytes} 字节`, index: i };
    const problem = shapeProblem(o);
    if (problem) return { ok: false, code: "BAD_OPS", reason: `ops[${i}]: ${problem}`, index: i };
  }
  return { ok: true, ops: raw as DesignOp[] };
}
