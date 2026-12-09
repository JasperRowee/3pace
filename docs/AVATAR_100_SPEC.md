# 3pace 100-Avatar Mathematical 3D Design Spec

## Core Aesthetic Rules (STRICT)
1. **Pure Monochrome 3D Body + Bespoke Facial Features ONLY**:
   - The 3D body uses a single primary color (rendered with studio 3D lighting, shading, and specular highlights by `threePaceBotEngine.ts`).
   - ZERO extra rainbow colors, ZERO multicolored stickers, ZERO blush/cheek clutter.
   - Faces use refined obsidian/charcoal or tonal recessed engraved geometry (with optional tiny white catchlight dot).
2. **Every Single Shape Is Individually Designed**:
   - Distinct, unmistakable silhouette even at 24px! Every shape must have a mathematically crafted 2D/3D contour (`loft`, `extrusion`, `gem3d`, `revolve`, or `puffer3d`) inside `[-0.88, 0.88]` normalized bounds so it never clips!
   - Individually tuned `face` (`style`, `eyeGap`, `eyeScale`, `eyeYOffset`, `catchlight`, `microFeature`, optional custom SVG paths) matching that character's personality & anatomy.
   - Individually tuned `motion` (`archetype`, `bobAmp`, `bobSpeed`, `tiltAmp`, `tiltSpeed`, `squashAmp`, `pokeStyle`, `workingStyle`, `thinkingStyle`) tailored to how THAT specific character moves!
3. **File Isolation**:
   - Import types & helpers ONLY from `./types.ts`.
   - Export `export const AVATAR_PACK_N: readonly AvatarBespokeDefinition[] = [...]` (exact 20 items per pack, zero external dependencies, 100% TypeScript strict clean!).
