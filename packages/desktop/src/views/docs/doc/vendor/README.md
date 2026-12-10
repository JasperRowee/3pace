# doc editor · licence shims

The doc editor's dependency graph must contain only MIT / Apache-2.0 / ISC / BSD packages. Three transitive
packages did not qualify, so `pnpm-workspace.yaml` `overrides` point them at these 3pace-authored MIT packages.
Every override is **parent-scoped** (`parent>child`), never global: other packages in the monorepo that depend on the
same names keep the registry version. Each shim implements the surface its consumers actually use.

| Override | Replaces | Consumer | Surface |
|---|---|---|---|
| `robust-predicates` | Unlicense | `delaunator` ← `d3-delaunay` ← `d3` ← `mermaid` | `orient2d`: an exact sign (float filter + exact BigInt fallback) |
| `pako` | MIT AND Zlib | `jszip/lib/flate.js` ← `mammoth` | `Deflate` / `Inflate` (raw) with `push(chunk, final)` + `onData`, on `fflate` (MIT) |
| `argparse` | PSF-2.0 | `markdown-it>argparse`, `mammoth>argparse` (their CLIs only) | Working `ArgumentParser` subset: positionals, `-x` / `--long[=v]`, `store` / `store_true` / `store_false` / `version` / `help`, `nargs "?"`, `default`, `choices`, `type`, `required`, mutually-exclusive + argument groups, `--`; usage errors exit 2. Both CLIs run end to end (tested). |

Covered by `../vendor-shims.doc-editor.test.ts` and `../deps-license.doc-editor.test.ts`.

Scoped overrides in `pnpm-workspace.yaml`:

```
delaunator>robust-predicates: file:packages/desktop/src/views/docs/doc/vendor/robust-predicates
jszip>pako:                   file:packages/desktop/src/views/docs/doc/vendor/pako
markdown-it>argparse:         file:packages/desktop/src/views/docs/doc/vendor/argparse
mammoth>argparse:             file:packages/desktop/src/views/docs/doc/vendor/argparse
```

The `jszip` alias in `packages/desktop/vite.config.ts` only affects the desktop browser bundle (it resolves jszip's
browser entry, which then picks up the scoped `pako` shim); Node / server code is unaffected.

The shared rich-doc engine (TipTap kernel, markdown IO, renderer, mobile editor) lives in `packages/ui/src/doc`
(`@3pace/ui/doc`); its editor dependencies are declared in `packages/ui/package.json`.
