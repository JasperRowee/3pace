/** Test fixtures (not part of the public entry). */
import type { DesignAsset, DesignNode, DesignPage, DesignScene, NodeType } from "../model/types.ts";

export function page(id = "pg_1", z = "V", name = "Page 1"): DesignPage {
  return { id, name, z };
}

const BASE = {
  name: "",
  x: 0,
  y: 0,
  w: 100,
  h: 50,
  rotation: 0,
  opacity: 1,
  visible: true,
  locked: false,
  fills: [{ type: "solid" as const, color: "#0d0d0d", alpha: 1 }],
};

export function node<T extends NodeType>(type: T, id: string, parentId: string, z: string, extra: Record<string, unknown> = {}): DesignNode {
  const typeDefaults: Record<NodeType, Record<string, unknown>> = {
    frame: { clip: true, radius: [0, 0, 0, 0], preset: "free", fills: [{ type: "solid", color: "#ffffff", alpha: 1 }] },
    group: { fills: [] },
    rect: { radius: [0, 0, 0, 0] },
    ellipse: {},
    line: { points: [0, 0, 100, 0], fills: [], stroke: { color: "#0d0d0d", width: 2, alpha: 1 } },
    arrow: { points: [0, 0, 100, 0], heads: [false, true], fills: [], stroke: { color: "#0d0d0d", width: 2, alpha: 1 } },
    path: { d: "M0 0 L10 10 Z", vw: 10, vh: 10 },
    text: { text: "Hello", fontFamily: "Geist", fontSize: 16, fontWeight: 400, italic: false, lineHeight: 1.4, letterSpacing: 0, align: "left" },
    image: { assetId: "as_1", fills: [] },
    mosaic: { targetId: "nd_img", cell: 12, fills: [] },
    brush: { d: "M0 0 L10 10", vw: 10, vh: 10, width: 8, role: "annotation", fills: [] },
  };
  return { ...BASE, name: `${type} ${id}`, ...typeDefaults[type], ...extra, id, type, parentId, z } as DesignNode;
}

export function asset(id = "as_1", attachmentId = "att_1"): DesignAsset {
  return { id, attachmentId, name: "photo.png", mime: "image/png", w: 640, h: 480 };
}

export function scene(nodes: DesignNode[] = [], pages: DesignPage[] = [page()], assets: DesignAsset[] = []): DesignScene {
  return {
    v: 1,
    mode: "design",
    meta: {},
    pages: new Map(pages.map((p) => [p.id, p])),
    nodes: new Map(nodes.map((n) => [n.id, n])),
    assets: new Map(assets.map((a) => [a.id, a])),
  };
}

/** A frame with a rect, a text and a nested group with an ellipse. */
export function sampleScene(): DesignScene {
  return scene([
    node("frame", "nd_frame", "pg_1", "V", { name: "Hero", w: 1440, h: 900 }),
    node("rect", "nd_rect", "nd_frame", "V", { x: 40, y: 40, w: 200, h: 120, radius: [0, 8, 16, 24] }),
    node("text", "nd_text", "nd_frame", "k", { x: 40, y: 200, text: "Title <&>" }),
    node("group", "nd_group", "nd_frame", "r", { x: 400, y: 40, w: 300, h: 300 }),
    node("ellipse", "nd_ell", "nd_group", "V", { w: 80, h: 80 }),
  ]);
}

/** Deterministic pseudo random generator. */
export function rng(seed = 7): () => number {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
}

/** n nodes spread over frames (for performance tests). */
export function bigScene(n: number): DesignScene {
  const nodes: DesignNode[] = [];
  const frames = Math.max(1, Math.floor(n / 100));
  for (let f = 0; f < frames; f++) {
    nodes.push(node("frame", `nd_f${f}`, "pg_1", `V${f.toString(36)}V`, { x: (f % 10) * 1600, y: Math.floor(f / 10) * 1000, w: 1440, h: 900 }));
  }
  for (let i = nodes.length; i < n; i++) {
    const f = i % frames;
    nodes.push(node(i % 3 === 0 ? "text" : "rect", `nd_n${i}`, `nd_f${f}`, `V${i.toString(36)}V`, { x: (i * 7) % 1300, y: (i * 13) % 800 }));
  }
  return scene(nodes);
}
