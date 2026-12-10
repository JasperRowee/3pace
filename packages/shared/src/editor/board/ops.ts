/**
 * `board_apply_ops`: the AI's structured edit language for boards. Ops reference live element ids or the
 * `tempId` / `key` of nodes created earlier in the same call. Applying is pure (a new element list); the server
 * turns the difference into a ghost proposal (ghost.ts) — the AI never writes the canvas directly.
 */
import { z } from "zod";
import {
  addBound,
  contentBounds,
  makeArrow,
  makeBoundText,
  placeBoundText,
  removeBound,
  rerouteArrowsOf,
} from "./geometry.ts";
import { layoutLayered, layoutTree, type LayoutEdge } from "./layout.ts";
import {
  BOARD_CONTAINER_TYPES,
  BOARD_FONT_FAMILY,
  BOARD_LINE_HEIGHT,
  BOARD_NOTE_FILL,
  boundTextOf,
  makeElement,
  measureText,
  type BoardElement,
} from "./scene.ts";

export const BOARD_OPS_LIMITS = { maxOps: 200, maxLabel: 500, maxIds: 500, maxGenerateNodes: 200, maxGenerateEdges: 400 } as const;

const ref = z.string().min(1).max(80);
const label = z.string().max(BOARD_OPS_LIMITS.maxLabel);
const num = z.number().finite().min(-1e6).max(1e6);
const size = z.number().finite().min(8).max(4000);
const shape = z.enum(["rect", "pill", "note", "ellipse", "diamond", "text"]);
const ids = z.array(ref).min(1).max(BOARD_OPS_LIMITS.maxIds);

const opSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add_node"), tempId: ref, id: ref.optional(), shape: shape.optional(), label, sublabel: label.optional(), x: num.optional(), y: num.optional(), w: size.optional(), h: size.optional() }).strict(),
  z.object({ op: z.literal("update_node"), id: ref, label: label.optional(), sublabel: label.optional(), x: num.optional(), y: num.optional(), w: size.optional(), h: size.optional() }).strict(),
  z.object({ op: z.literal("move"), ids, dx: num, dy: num }).strict(),
  z.object({ op: z.literal("delete"), ids }).strict(),
  z.object({ op: z.literal("connect"), from: ref, to: ref, label: label.optional(), line: z.enum(["arrow", "line"]).optional(), dashed: z.boolean().optional() }).strict(),
  z.object({ op: z.literal("disconnect"), from: ref.optional(), to: ref.optional(), edgeId: ref.optional() }).strict(),
  z.object({ op: z.literal("group"), ids: z.array(ref).min(2).max(BOARD_OPS_LIMITS.maxIds) }).strict(),
  z.object({ op: z.literal("ungroup"), ids }).strict(),
  z.object({ op: z.literal("auto_layout"), ids: ids.optional(), dir: z.enum(["LR", "TB", "tree"]).optional() }).strict(),
  z
    .object({
      op: z.literal("generate"),
      kind: z.enum(["architecture", "flowchart", "mindmap"]),
      nodes: z
        .array(z.object({ key: ref, label, sublabel: label.optional(), parent: ref.optional(), shape: shape.optional() }).strict())
        .min(1)
        .max(BOARD_OPS_LIMITS.maxGenerateNodes),
      edges: z.array(z.object({ from: ref, to: ref, label: label.optional() }).strict()).max(BOARD_OPS_LIMITS.maxGenerateEdges).optional(),
      x: num.optional(),
      y: num.optional(),
    })
    .strict(),
]);

export type BoardOp = z.infer<typeof opSchema>;

export function parseBoardOps(raw: unknown): { ok: true; ops: BoardOp[] } | { ok: false; code: "BAD_OPS"; reason: string } {
  const parsed = z.array(opSchema).min(1).max(BOARD_OPS_LIMITS.maxOps).safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, code: "BAD_OPS", reason: `ops 无效：${issue?.path.join(".") ?? ""} ${issue?.message ?? ""}`.trim() };
  }
  return { ok: true, ops: parsed.data };
}

export type ApplyResult =
  | { ok: true; elements: BoardElement[]; tempIds: Record<string, string> }
  | { ok: false; code: "BAD_OPS"; reason: string };

class OpError extends Error {}

function bump(e: BoardElement): void {
  e.version += 1;
}

function nodeSize(text: string, kind: string): { w: number; h: number } {
  const m = measureText(text, 16, BOARD_LINE_HEIGHT);
  const w = Math.min(360, Math.max(kind === "diamond" ? 180 : 140, m.width + (kind === "diamond" ? 96 : 48)));
  const h = Math.max(kind === "diamond" ? 96 : 64, m.height + (kind === "diamond" ? 56 : 32));
  return { w, h };
}

/** a caller-chosen element id (add_node `id`) is kept only when it has this shape and is not taken */
export const BOARD_CALLER_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

export function applyBoardOps(
  base: readonly BoardElement[],
  ops: readonly BoardOp[],
  ctx: {
    newId: () => string;
    /** ids that must not be (re)used although they are not in `base` (deleted records, pending ghost layer) */
    reservedIds?: ReadonlySet<string>;
  },
): ApplyResult {
  const els: BoardElement[] = structuredClone(base.filter((e) => !e.isDeleted)) as BoardElement[];
  const tempIds: Record<string, string> = {};
  const get = (id: string): BoardElement | undefined => els.find((e) => e.id === (tempIds[id] ?? id));
  const need = (id: string, what = "节点"): BoardElement => {
    const e = get(id);
    if (!e) throw new OpError(`未找到${what} ${id}`);
    return e;
  };
  const needBox = (id: string) => {
    const e = need(id);
    if (!BOARD_CONTAINER_TYPES.has(e.type) && e.type !== "text") throw new OpError(`${id} 不是节点`);
    return e;
  };
  const fresh = () => {
    let id = ctx.newId();
    while (taken(id)) id = ctx.newId();
    return id;
  };
  const taken = (id: string) => els.some((e) => e.id === id) || Boolean(ctx.reservedIds?.has(id));
  /** the caller's own id when valid and free; otherwise a generated one (the tempId maps to whichever is used) */
  const idFor = (wanted: string | undefined) => (wanted && BOARD_CALLER_ID_RE.test(wanted) && !taken(wanted) ? wanted : fresh());
  // placement cursor for new nodes without coordinates: right of the existing content
  const bounds = contentBounds(els);
  const cursor = { x: bounds ? bounds.maxX + 120 : 0, y: bounds ? bounds.minY : 0 };

  const createNode = (kind: z.infer<typeof shape>, text: string, sub: string | undefined, x?: number, y?: number, w?: number, h?: number, wantedId?: string) => {
    const value = sub ? `${text}\n${sub}` : text;
    const id = idFor(wantedId);
    if (kind === "text") {
      const m = measureText(value, 20);
      const t = makeElement("text", id, {
        x: x ?? cursor.x,
        y: y ?? cursor.y,
        width: m.width,
        height: m.height,
        text: value,
        originalText: value,
        fontSize: 20,
        fontFamily: BOARD_FONT_FAMILY,
        textAlign: "left",
        verticalAlign: "top",
        containerId: null,
        lineHeight: BOARD_LINE_HEIGHT,
        autoResize: true,
      });
      if (x === undefined && y === undefined) cursor.y += m.height + 40;
      els.push(t);
      return t;
    }
    const s = nodeSize(value, kind);
    const box = makeElement(kind === "ellipse" || kind === "diamond" ? kind : "rectangle", id, {
      x: x ?? cursor.x,
      y: y ?? cursor.y,
      width: w ?? s.w,
      height: h ?? s.h,
      roundness: kind === "diamond" ? { type: 2 } : { type: 3 },
      backgroundColor: kind === "note" ? BOARD_NOTE_FILL : "transparent",
      ...(kind === "pill" || kind === "note" ? { customData: { legacy: { kind, ...(sub ? { sublabel: sub } : {}) } } } : {}),
    });
    if (x === undefined && y === undefined) cursor.y += (h ?? s.h) + 40;
    els.push(box);
    if (value) {
      const t = makeBoundText(fresh(), box, value);
      addBound(box, { id: t.id, type: "text" });
      els.push(t);
    }
    return box;
  };

  const setLabel = (box: BoardElement, text: string, sub: string | undefined) => {
    const value = sub ? `${text}\n${sub}` : text;
    if (box.type === "text") {
      Object.assign(box, { text: value, originalText: value });
      bump(box);
      return;
    }
    if (box.customData?.legacy) box.customData = { ...box.customData, legacy: { kind: box.customData.legacy.kind, ...(sub ? { sublabel: sub } : {}) } };
    const t = boundTextOf(els, box.id);
    if (t) {
      Object.assign(t, { text: value, originalText: value });
      placeBoundText(t, box);
      bump(t);
    } else if (value) {
      const nt = makeBoundText(fresh(), box, value);
      addBound(box, { id: nt.id, type: "text" });
      els.splice(els.indexOf(box) + 1, 0, nt);
      bump(box);
    }
  };

  const moveBox = (box: BoardElement, x: number, y: number) => {
    const dx = x - box.x;
    const dy = y - box.y;
    if (!dx && !dy) return;
    box.x = x;
    box.y = y;
    bump(box);
    const t = boundTextOf(els, box.id);
    if (t) {
      t.x += dx;
      t.y += dy;
      bump(t);
    }
    rerouteArrowsOf(els, box.id);
  };

  const remove = (id: string) => {
    const gone = new Set([id]);
    for (const e of els) {
      if (e.type === "text" && e.containerId === id) gone.add(e.id);
      if ((e.type === "arrow" || e.type === "line") && (e.startBinding?.elementId === id || e.endBinding?.elementId === id)) gone.add(e.id);
    }
    for (const e of els) if (e.type === "text" && e.containerId && gone.has(e.containerId)) gone.add(e.id);
    for (let i = els.length - 1; i >= 0; i -= 1) if (gone.has(els[i]!.id)) els.splice(i, 1);
    for (const e of els) for (const g of gone) removeBound(e, g);
  };

  const connect = (src: BoardElement, dst: BoardElement, text?: string, line?: boolean, dashed?: boolean) => {
    const a = makeArrow(fresh(), src, dst, { line, dashed });
    addBound(src, { id: a.id, type: "arrow" });
    addBound(dst, { id: a.id, type: "arrow" });
    els.push(a);
    if (text) {
      const t = makeBoundText(fresh(), a, text);
      addBound(a, { id: t.id, type: "text" });
      els.push(t);
    }
    return a;
  };

  const boxEdges = (set: Set<string>): LayoutEdge[] =>
    els
      .filter((e) => e.type === "arrow" || e.type === "line")
      .map((e) => ({ from: e.startBinding?.elementId ?? "", to: e.endBinding?.elementId ?? "" }))
      .filter((e) => set.has(e.from) && set.has(e.to));

  const layout = (boxIds: string[], dir: "LR" | "TB" | "tree", origin?: { x: number; y: number }) => {
    const boxes = boxIds.map((id) => els.find((e) => e.id === id)!).filter(Boolean);
    if (!boxes.length) return;
    const set = new Set(boxes.map((b) => b.id));
    const input = boxes.map((b) => ({ id: b.id, w: b.width, h: b.height }));
    const pos = dir === "tree" ? layoutTree(input, boxEdges(set)) : layoutLayered(input, boxEdges(set), dir);
    const o = origin ?? { x: Math.min(...boxes.map((b) => b.x)), y: Math.min(...boxes.map((b) => b.y)) };
    for (const b of boxes) {
      const p = pos.get(b.id)!;
      moveBox(b, o.x + p.x, o.y + p.y);
    }
  };

  try {
    for (const op of ops) {
      switch (op.op) {
        case "add_node": {
          if (tempIds[op.tempId]) throw new OpError(`tempId 重复 ${op.tempId}`);
          tempIds[op.tempId] = createNode(op.shape ?? "rect", op.label, op.sublabel, op.x, op.y, op.w, op.h, op.id).id;
          break;
        }
        case "update_node": {
          const box = needBox(op.id);
          if (op.label !== undefined || op.sublabel !== undefined) {
            const cur = box.type === "text" ? (box.text ?? "") : (boundTextOf(els, box.id)?.text ?? "");
            const curSub = box.customData?.legacy?.sublabel;
            const curLabel = curSub && cur.endsWith(`\n${curSub}`) ? cur.slice(0, -(curSub.length + 1)) : cur;
            setLabel(box, op.label ?? curLabel, op.sublabel ?? curSub);
          }
          if (op.w !== undefined || op.h !== undefined) {
            box.width = op.w ?? box.width;
            box.height = op.h ?? box.height;
            bump(box);
            const t = boundTextOf(els, box.id);
            if (t) placeBoundText(t, box);
            rerouteArrowsOf(els, box.id);
          }
          if (op.x !== undefined || op.y !== undefined) moveBox(box, op.x ?? box.x, op.y ?? box.y);
          break;
        }
        case "move":
          for (const id of op.ids) {
            const e = need(id);
            moveBox(e, e.x + op.dx, e.y + op.dy);
          }
          break;
        case "delete":
          for (const id of op.ids) remove(need(id).id);
          break;
        case "connect": {
          const src = needBox(op.from);
          const dst = needBox(op.to);
          if (src.id === dst.id) throw new OpError("不能连接到自身");
          connect(src, dst, op.label, op.line === "line", op.dashed);
          break;
        }
        case "disconnect": {
          const targets = op.edgeId
            ? [need(op.edgeId, "连线")]
            : els.filter(
                (e) =>
                  (e.type === "arrow" || e.type === "line") &&
                  e.startBinding?.elementId === get(op.from ?? "")?.id &&
                  e.endBinding?.elementId === get(op.to ?? "")?.id,
              );
          if (!targets.length) throw new OpError("没有可断开的连线");
          for (const t of targets) remove(t.id);
          break;
        }
        case "group": {
          const gid = fresh();
          for (const id of op.ids) {
            const e = need(id);
            for (const m of [e, boundTextOf(els, e.id)].filter((x): x is BoardElement => Boolean(x))) {
              m.groupIds = [...m.groupIds, gid];
              bump(m);
            }
          }
          break;
        }
        case "ungroup":
          for (const id of op.ids) {
            const e = need(id);
            const gid = e.groupIds[e.groupIds.length - 1];
            if (!gid) continue;
            for (const m of els) {
              if (m.groupIds.includes(gid)) {
                m.groupIds = m.groupIds.filter((g) => g !== gid);
                bump(m);
              }
            }
          }
          break;
        case "auto_layout": {
          const boxIds = op.ids ? op.ids.map((id) => needBox(id).id) : els.filter((e) => BOARD_CONTAINER_TYPES.has(e.type)).map((e) => e.id);
          layout(boxIds, op.dir ?? "LR");
          break;
        }
        case "generate": {
          const keys = new Map<string, string>();
          const origin = { x: op.x ?? cursor.x, y: op.y ?? cursor.y };
          op.nodes.forEach((n, i) => {
            if (keys.has(n.key) || tempIds[n.key]) throw new OpError(`节点 key 重复 ${n.key}`);
            const kind = n.shape ?? (op.kind === "mindmap" ? (i === 0 ? "pill" : "rect") : op.kind === "flowchart" && i === 0 ? "pill" : "rect");
            const box = createNode(kind, n.label, n.sublabel, origin.x, origin.y);
            keys.set(n.key, box.id);
            tempIds[n.key] = box.id;
          });
          const links =
            op.edges && op.edges.length
              ? op.edges
              : op.nodes.filter((n) => n.parent).map((n) => ({ from: n.parent!, to: n.key, label: undefined as string | undefined }));
          for (const l of links) {
            const s = keys.get(l.from) ?? get(l.from)?.id;
            const d = keys.get(l.to) ?? get(l.to)?.id;
            if (!s || !d) throw new OpError(`连线端点不存在 ${l.from} -> ${l.to}`);
            connect(need(s), need(d), l.label);
          }
          layout([...keys.values()], op.kind === "mindmap" ? "tree" : op.kind === "flowchart" ? "TB" : "LR", origin);
          break;
        }
      }
    }
  } catch (err) {
    if (err instanceof OpError) return { ok: false, code: "BAD_OPS", reason: err.message };
    throw err;
  }
  return { ok: true, elements: els, tempIds };
}
