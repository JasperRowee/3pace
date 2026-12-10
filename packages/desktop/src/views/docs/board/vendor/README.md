# board · licence shims

The board canvas (`@excalidraw/excalidraw`, MIT) pulls two transitive packages whose licence is outside the
MIT / Apache-2.0 / ISC / BSD set. `pnpm-workspace.yaml` overrides them — **scoped to that parent only**
(`@excalidraw/excalidraw>name`) — with these 3pace-authored MIT packages. Each implements exactly the surface
Excalidraw calls and was checked against the original before the override (see the tests).

| Override | Replaces | Surface used by Excalidraw | Compatibility |
|---|---|---|---|
| `fractional-indexing` | CC0-1.0 | `generateNKeysBetween` (+ `generateKeyBetween`) for `element.index` | Same key format; identical output to 3.2.0 on 10,300 differential cases (one-off check before the override); ordering / known-vector tests in `../board-vendor-shims.board-editor.test.ts` |
| `pako` (→ `pako-zlib/`) | MIT AND Zlib | `deflate(string)` / `inflate(bytes, { to: "string" })` (zlib format) for scene / library encoding | On `fflate` (MIT); round-trips with pako 2.0.3 both ways (checked before the override) |

```
"@excalidraw/excalidraw>fractional-indexing": file:packages/desktop/src/views/docs/board/vendor/fractional-indexing
"@excalidraw/excalidraw>pako":                file:packages/desktop/src/views/docs/board/vendor/pako-zlib
```

Excalidraw's bundled font files (OFL) are never loaded: the board uses the system font family (Helvetica) and
no asset path points at them (`../excalidrawTheme.ts`, viewport check "no external / font requests").
