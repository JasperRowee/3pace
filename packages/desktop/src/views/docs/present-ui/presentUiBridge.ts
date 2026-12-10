/**
 * Pure cross-mode projection & artboard preset helpers for `UnifiedPresentUiEditor`.
 *
 * Keeps `SlideDeck` (`3pace-slide`) and `DesignScene` (`3pace-design`) seamlessly interoperable
 * without ever mutating or overwriting the underlying document's native `content` or `slides`.
 */
import {
  applyDesignOps,
  applySlideOps,
  childrenOf,
  defaultSlideMeta,
  emptyDeck,
  keyBetween,
  newId,
  serializeDeck,
  serializeScene,
  slideFrameNode,
  slideOrder,
  sortedPages,
  type DesignNode,
  type DesignOp,
  type DesignScene,
  type FrameNode,
  type FramePreset,
  type SlideDeck,
} from "@3pace/canvas-core";
import type { DocItem } from "@3pace/shared";
import { openDesignContent } from "../design/designSession.ts";
import { openSlideContent } from "../slide/slideSession.ts";

export type PresentUiMode = "slide" | "design";
export type QuickArtboardPreset = "slide-16x9" | "desktop-1440" | "mobile-390";

export interface CompanionArtboardSpec {
  id: string;
  preset: QuickArtboardPreset;
  name: string;
}

export const QUICK_ARTBOARD_META: Record<
  QuickArtboardPreset,
  { label: string; shortLabel: string; w: number; h: number; preset: FramePreset; defaultName: string }
> = {
  "slide-16x9": {
    label: "16:9 演示页",
    shortLabel: "16:9",
    w: 1920,
    h: 1080,
    preset: "slide-16x9",
    defaultName: "16:9 Slide",
  },
  "desktop-1440": {
    label: "Desktop UI",
    shortLabel: "Desktop",
    w: 1440,
    h: 900,
    preset: "desktop-1440",
    defaultName: "Desktop 1440",
  },
  "mobile-390": {
    label: "iPhone UI",
    shortLabel: "iPhone",
    w: 390,
    h: 844,
    preset: "mobile-390",
    defaultName: "iPhone 390",
  },
};

const MAX_PROJECTED_FRAMES = 40;
const ARTBOARD_GAP = 120;

function cloneDesignScene(scene: DesignScene): DesignScene {
  return {
    v: scene.v,
    mode: scene.mode,
    meta: { ...scene.meta },
    pages: new Map(scene.pages),
    nodes: new Map(scene.nodes),
    assets: new Map(scene.assets),
  };
}

function nextFramePlacement(scene: DesignScene, pageId: string): { x: number; y: number } {
  const topNodes = childrenOf(scene, pageId);
  if (topNodes.length === 0) return { x: 0, y: 0 };
  let maxRight = 0;
  let minY = Number.POSITIVE_INFINITY;
  for (const node of topNodes) {
    maxRight = Math.max(maxRight, node.x + node.w);
    minY = Math.min(minY, node.y);
  }
  return {
    x: Math.round(maxRight + ARTBOARD_GAP),
    y: Number.isFinite(minY) ? Math.round(minY) : 0,
  };
}

function createArtboardNodeOp(pageId: string, preset: QuickArtboardPreset, name: string, x: number, y: number, id?: string): DesignOp {
  const spec = QUICK_ARTBOARD_META[preset];
  return {
    op: "create_node",
    node: {
      id: id ?? newId("nd"),
      type: "frame",
      parentId: pageId,
      name,
      x,
      y,
      w: spec.w,
      h: spec.h,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      fills: [{ type: "solid", color: "#ffffff", alpha: 1 }],
      clip: true,
      radius: preset === "mobile-390" ? [36, 36, 36, 36] : [0, 0, 0, 0],
      preset: spec.preset,
    },
  };
}

/**
 * Projects a native `slide` doc into a live `3pace-design` JSONL document (read-only companion view),
 * optionally including companion UI artboards (Desktop / iPhone) placed neatly alongside the slide artboards
 * without touching `doc.content` or `doc.slides`.
 */
export function projectSlideDocToDesign(
  doc: DocItem,
  companionArtboards: readonly CompanionArtboardSpec[] = [],
): { doc: DocItem; slideCount: number; artboardCount: number } {
  const opened = openSlideContent(doc.content, doc.slides);
  const deck = opened.deck;
  const slideIds = slideOrder(deck);
  let scene = cloneDesignScene(deck.scene);

  if (companionArtboards.length > 0) {
    const pages = sortedPages(scene);
    const targetPageId = pages[0]?.id;
    if (targetPageId) {
      for (const spec of companionArtboards) {
        const pos = nextFramePlacement(scene, targetPageId);
        const res = applyDesignOps(scene, [createArtboardNodeOp(targetPageId, spec.preset, spec.name, pos.x, pos.y, spec.id)], {
          skipSizeCheck: true,
        });
        if (res.ok) scene = res.scene;
      }
    }
  }

  let frameCount = 0;
  for (const node of scene.nodes.values()) {
    if (node.type === "frame" && scene.pages.has(node.parentId)) frameCount += 1;
  }

  return {
    doc: {
      ...doc,
      kind: "design",
      content: serializeScene(scene),
    },
    slideCount: slideIds.length,
    artboardCount: frameCount,
  };
}

function collectSubtree(scene: DesignScene, rootId: string): DesignNode[] {
  const out: DesignNode[] = [];
  const stack: string[] = [rootId];
  while (stack.length > 0) {
    const parentId = stack.pop()!;
    const kids = childrenOf(scene, parentId);
    for (const kid of kids) {
      out.push(kid);
      if (kid.type === "frame" || kid.type === "group") {
        stack.push(kid.id);
      }
    }
  }
  return out;
}

/**
 * Projects a native `design` doc into a live `3pace-slide` JSONL deck (read-only presentation view)
 * so every top-level UI artboard can be browsed in the slide rail and presented full-screen in 16:9
 * without mutating the original design `doc.content`.
 */
export function projectDesignDocToSlide(doc: DocItem): { doc: DocItem; slideCount: number; artboardCount: number } {
  const opened = openDesignContent(doc.content);
  if (opened.kind !== "scene") {
    const fallback = emptyDeck();
    return {
      doc: { ...doc, kind: "slide", content: serializeDeck(fallback) },
      slideCount: 1,
      artboardCount: 0,
    };
  }

  const src = opened.scene;
  const topFrames: FrameNode[] = [];
  for (const page of sortedPages(src)) {
    for (const node of childrenOf(src, page.id)) {
      if (node.type === "frame") {
        topFrames.push(node);
        if (topFrames.length >= MAX_PROJECTED_FRAMES) break;
      }
    }
    if (topFrames.length >= MAX_PROJECTED_FRAMES) break;
  }

  if (topFrames.length === 0) {
    const base = emptyDeck();
    const firstPageId = slideOrder(base)[0]!;
    const titleRes = applySlideOps(base, [
      {
        op: "apply_layout",
        id: firstPageId,
        layout: "title",
        title: doc.title || "未命名设计稿",
        subtitle: "添加画板后将自动投影为 16:9 演示页",
      },
    ]);
    const finalDeck = titleRes.ok ? titleRes.deck : base;
    return {
      doc: { ...doc, kind: "slide", content: serializeDeck(finalDeck) },
      slideCount: 1,
      artboardCount: 0,
    };
  }

  const deckSettings = { aspect: "16:9" as const, theme: "mono-light" as const };
  const projectedScene: DesignScene = {
    v: 1,
    mode: "design",
    meta: {},
    pages: new Map(),
    nodes: new Map(),
    assets: new Map(src.assets),
  };
  const slides = new Map<string, ReturnType<typeof defaultSlideMeta>>();

  let prevZ: string | null = null;
  topFrames.forEach((frame, idx) => {
    const pageId = `pg_pui_${idx + 1}`;
    const frameId = `nd_pui_f_${idx + 1}`;
    const z = keyBetween(prevZ, null);
    prevZ = z;

    projectedScene.pages.set(pageId, {
      id: pageId,
      name: frame.name || `画板 ${idx + 1}`,
      z,
    });
    slides.set(pageId, defaultSlideMeta(pageId, "blank"));

    const slideFrame = slideFrameNode(deckSettings, pageId, frameId, "paper");
    slideFrame.name = frame.name || `Slide ${idx + 1}`;
    if (frame.fills.length > 0) {
      slideFrame.fills = frame.fills.map((f) => ({ ...f }));
    }
    projectedScene.nodes.set(frameId, slideFrame);

    const offsetX = frame.w < slideFrame.w ? Math.round((slideFrame.w - frame.w) / 2) : 0;
    const offsetY = frame.h < slideFrame.h ? Math.round((slideFrame.h - frame.h) / 2) : 0;

    const descendants = collectSubtree(src, frame.id);
    const idMap = new Map<string, string>();
    idMap.set(frame.id, frameId);
    descendants.forEach((node, nodeIdx) => {
      idMap.set(node.id, `nd_pui_${idx + 1}_${nodeIdx + 1}`);
    });

    for (const node of descendants) {
      const mappedId = idMap.get(node.id)!;
      const mappedParent = idMap.get(node.parentId) ?? frameId;
      const isDirectChild = node.parentId === frame.id;
      const cloned: DesignNode = {
        ...node,
        id: mappedId,
        parentId: mappedParent,
        x: isDirectChild ? node.x + offsetX : node.x,
        y: isDirectChild ? node.y + offsetY : node.y,
      };
      if ((cloned.type === "frame" || cloned.type === "group") && cloned.maskId) {
        cloned.maskId = idMap.get(cloned.maskId);
      }
      projectedScene.nodes.set(mappedId, cloned);
    }
  });

  const projectedDeck: SlideDeck = {
    v: 1,
    deck: deckSettings,
    slides,
    scene: projectedScene,
  };

  return {
    doc: {
      ...doc,
      kind: "slide",
      content: serializeDeck(projectedDeck),
    },
    slideCount: topFrames.length,
    artboardCount: topFrames.length,
  };
}

/**
 * Appends a real artboard frame (`slide-16x9`, `desktop-1440`, or `mobile-390`) to a native `design` doc's content.
 */
export function appendArtboardToDesignContent(
  content: string | null | undefined,
  preset: QuickArtboardPreset,
): { ok: true; content: string; name: string } | { ok: false; error: string } {
  const opened = openDesignContent(content);
  if (opened.kind !== "scene") {
    return { ok: false, error: "当前旧版 HTML 设计稿为只读，无法直接添加画板" };
  }
  const scene = opened.scene;
  const pages = sortedPages(scene);
  const pageId = pages[0]?.id;
  if (!pageId) {
    return { ok: false, error: "未找到可用画布页面" };
  }

  const existingCount = childrenOf(scene, pageId).filter((n) => n.type === "frame").length;
  const spec = QUICK_ARTBOARD_META[preset];
  const name = `${spec.defaultName} #${existingCount + 1}`;
  const pos = nextFramePlacement(scene, pageId);
  const res = applyDesignOps(scene, [createArtboardNodeOp(pageId, preset, name, pos.x, pos.y)], {
    skipSizeCheck: true,
  });
  if (!res.ok) {
    return { ok: false, error: res.reason };
  }
  return { ok: true, content: serializeScene(res.scene), name };
}

/**
 * Appends a real 16:9 slide to a native `slide` doc's deck content.
 */
export function appendSlideToDeckContent(
  doc: DocItem,
): { ok: true; content: string; totalSlides: number } | { ok: false; error: string } {
  const opened = openSlideContent(doc.content, doc.slides);
  if (opened.losses.length > 0) {
    return { ok: false, error: "旧版只读幻灯片无法直接新增页面" };
  }
  const order = slideOrder(opened.deck);
  const afterId = order[order.length - 1] ?? null;
  const res = applySlideOps(opened.deck, [{ op: "add_slide", afterId, layout: "title_content" }]);
  if (!res.ok) {
    return { ok: false, error: res.reason };
  }
  return {
    ok: true,
    content: serializeDeck(res.deck),
    totalSlides: slideOrder(res.deck).length,
  };
}

/** Lightweight summary counts for the unified bottom studio bar. */
export function summarizePresentUiDoc(
  doc: DocItem,
  companionCount: number,
): { slideCount: number; artboardCount: number } {
  if (doc.kind === "slide") {
    const opened = openSlideContent(doc.content, doc.slides);
    const slides = slideOrder(opened.deck).length;
    return { slideCount: slides, artboardCount: slides + companionCount };
  }
  const opened = openDesignContent(doc.content);
  if (opened.kind !== "scene") return { slideCount: 0, artboardCount: 0 };
  let frames = 0;
  let slideFrames = 0;
  for (const page of sortedPages(opened.scene)) {
    for (const node of childrenOf(opened.scene, page.id)) {
      if (node.type === "frame") {
        frames += 1;
        if (node.preset === "slide-16x9" || node.preset === "slide-4x3") slideFrames += 1;
      }
    }
  }
  return { slideCount: slideFrames > 0 ? slideFrames : frames, artboardCount: frames };
}
