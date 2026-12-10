/**
 * Structured, bounded text view of a board (or of a selection of it) for the AI: one line per node with its id,
 * shape, label and geometry, one line per connection. Used for the selection capsule excerpt and — re-rendered by
 * the server from the live doc, never from client text — for the bot turn context. Nodes outside the selection are
 * never named (their labels can be private context the user did not hand over).
 */
import { projectLabel } from "./legacy.ts";
import { BOARD_CONTAINER_TYPES, boundTextOf, ghostMark, type BoardElement } from "./scene.ts";

export const BOARD_TOPOLOGY_MAX = 4000;

function kindName(el: BoardElement): string {
  if (el.customData?.legacy) return el.customData.legacy.kind;
  if (el.type === "rectangle") return "rect";
  return el.type;
}

const r = (v: number) => Math.round(v);

export function nodeLine(els: readonly BoardElement[], el: BoardElement): string {
  const label = el.type === "text" ? (el.text ?? "") : (() => {
    const p = projectLabel(els, el);
    return p.sublabel ? `${p.label}\n${p.sublabel}` : p.label;
  })();
  const group = el.groupIds.length ? ` g:${el.groupIds[el.groupIds.length - 1]}` : "";
  return `#${el.id} ${kindName(el)} ${JSON.stringify(label)} @${r(el.x)},${r(el.y)} ${r(el.width)}×${r(el.height)}${group}`;
}

/** Topology nodes: containers and free text (ghost proposals excluded). */
export function topologyNodes(els: readonly BoardElement[]): BoardElement[] {
  return els.filter((e) => !e.isDeleted && !ghostMark(e) && (BOARD_CONTAINER_TYPES.has(e.type) || (e.type === "text" && !e.containerId)));
}

export function topologyEdges(els: readonly BoardElement[]): BoardElement[] {
  return els.filter((e) => !e.isDeleted && !ghostMark(e) && (e.type === "arrow" || e.type === "line") && (e.startBinding || e.endBinding));
}

export function serializeBoardTopology(
  els: readonly BoardElement[],
  opts: { nodeIds?: readonly string[] | null; max?: number } = {},
): string {
  const max = opts.max ?? BOARD_TOPOLOGY_MAX;
  const nodes = topologyNodes(els);
  const selected = opts.nodeIds && opts.nodeIds.length ? new Set(opts.nodeIds) : null;
  const picked = selected ? nodes.filter((n) => selected.has(n.id)) : nodes;
  const pickedIds = new Set(picked.map((n) => n.id));
  const edges = topologyEdges(els).filter(
    (e) => pickedIds.has(e.startBinding?.elementId ?? "") || pickedIds.has(e.endBinding?.elementId ?? "") || (selected?.has(e.id) ?? false),
  );
  const end = (id: string | undefined) => (id && pickedIds.has(id) ? id : "(选区外)");
  const lines = [`[board] ${picked.length} 个节点 · ${edges.length} 条连线`];
  for (const n of picked) lines.push(nodeLine(els, n));
  for (const e of edges) {
    const label = boundTextOf(els, e.id)?.text;
    lines.push(`#${e.id} ${end(e.startBinding?.elementId)} -> ${end(e.endBinding?.elementId)}${label ? ` ${JSON.stringify(label)}` : ""}${e.type === "line" ? " (无箭头)" : ""}`);
  }
  let out = "";
  for (let i = 0; i < lines.length; i += 1) {
    const next = `${out}${i ? "\n" : ""}${lines[i]}`;
    if (next.length > max - 40) {
      out += `\n…（已截断，共 ${picked.length} 个节点 / ${edges.length} 条连线）`;
      break;
    }
    out = next;
  }
  return out.slice(0, max);
}
