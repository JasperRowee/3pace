import type { DocKind } from "@3pace/shared";

/**
 * Docs show AI reviews in place (ProseMirror decorations with per-block 接受 / 拒绝 in DocEditor), so the
 * workspace shell must not render its legacy review bar for them: one review entry per editor.
 */
export function docUsesInPlaceReview(kind: DocKind | string | null | undefined): boolean {
  return kind === "doc";
}
