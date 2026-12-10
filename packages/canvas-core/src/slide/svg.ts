/** One slide as an inert SVG (thumbnails, presenter mode, mobile viewer, PDF export) — `sceneToSvg` of its artboard. */
import type { DesignAsset, ImageNode } from "../model/types.ts";
import { sceneToSvg } from "../serialize/svg.ts";
import { slideFrameOf, type SlideDeck } from "./deck.ts";

export function slideToSvg(
  deck: SlideDeck,
  pageId: string,
  opts: { assetHref?: (a: DesignAsset) => string | null | undefined; bakedImageHref?: (n: ImageNode) => string | null | undefined } = {},
): string {
  const f = slideFrameOf(deck, pageId);
  return f ? sceneToSvg(deck.scene, { frameId: f.id, ...opts }) : sceneToSvg(deck.scene, { pageId, ...opts });
}
