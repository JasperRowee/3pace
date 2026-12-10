/**
 * Canvas selection → Track 0 EditorSelectionCapsule (`editorKind: "design"`). Layers / artboards travel as node ids
 * (+ page / top artboard); a brush selection mask travels as its page-space bbox and outline — the server re-reads
 * the live nodes and enforces the doc ACL before anything reaches a bot.
 */
import { EDITOR_CAPSULE_EXCERPT_MAX, type EditorSelectionCapsule } from "@3pace/shared";
import { absoluteOrigin, entityJson, subtreeIds, topFrameOf, type BrushNode, type DesignScene } from "@3pace/canvas-core";

export interface DesignCapsuleInput {
  doc: { id: string; title: string };
  scene: DesignScene;
  pageId: string | null;
  selection: string[];
  headVersionId: string | null;
}

export function buildDesignCapsule(input: DesignCapsuleInput): EditorSelectionCapsule | null {
  const { scene } = input;
  const nodes = input.selection.map((id) => scene.nodes.get(id)).filter((n): n is NonNullable<typeof n> => !!n);
  if (nodes.length === 0) return null;
  const masks = nodes.filter((n): n is BrushNode => n.type === "brush" && n.role === "selection-mask");
  const layers = nodes.filter((n) => !(n.type === "brush" && n.role === "selection-mask"));
  const first = layers[0] ?? masks[0]!;
  const frameId = topFrameOf(scene, first.id) ?? undefined;
  const frame = frameId ? scene.nodes.get(frameId) : undefined;
  const anchor: Extract<EditorSelectionCapsule["anchor"], { kind: "nodes" }> = { kind: "nodes", nodeIds: layers.map((n) => n.id) };
  if (input.pageId) anchor.pageId = input.pageId;
  if (frameId) anchor.frameId = frameId;
  if (masks.length) {
    const m = masks[0]!;
    const o = absoluteOrigin(scene, m.parentId);
    const pad = m.width / 2;
    const r = (v: number) => Math.round(v * 100) / 100;
    anchor.mask = { bbox: { x: r(o.x + m.x - pad), y: r(o.y + m.y - pad), w: r(m.w + m.width), h: r(m.h + m.width) }, pathD: m.d };
  }
  const label =
    layers.length === 1 && layers[0]!.type === "frame"
      ? `画板 ${layers[0]!.name}`
      : layers.length
        ? `${frame ? `${frame.name} · ` : ""}${layers.length === 1 ? layers[0]!.name : `${layers.length} 个图层`}${masks.length ? " + 画笔选区" : ""}`
        : `${frame ? `${frame.name} · ` : ""}画笔选区`;
  const ids = new Set(layers.flatMap((n) => subtreeIds(scene, n.id)));
  const excerpt = [...ids]
    .map((id) => entityJson({ t: "node", ...scene.nodes.get(id)! }))
    .join("\n")
    .slice(0, EDITOR_CAPSULE_EXCERPT_MAX);
  return {
    v: 1,
    editorKind: "design",
    targetId: input.doc.id,
    source: "doc",
    title: input.doc.title,
    baseVersionId: input.headVersionId,
    anchor,
    excerpt,
    label: label.slice(0, 200),
  };
}

export function buildDesignAiPrompt(instruction: string, cap: EditorSelectionCapsule): string {
  const what = cap.label || "选区";
  const ask = instruction.trim() || "请根据选区给出改进建议并直接修改";
  return `${ask}\n\n（设计稿《${cap.title}》· ${what}。请通过 design_apply_ops 以结构化节点操作写回，修改会进入逐节点审阅。）`;
}
