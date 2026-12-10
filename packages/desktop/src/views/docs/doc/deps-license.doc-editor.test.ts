import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Track 1 licence gate: every package reachable from the doc editor's new dependencies (direct + transitive,
 * including optional) must be MIT / Apache-2.0 / ISC / BSD. Dual-licensed packages are accepted only with an
 * explicit, documented choice; a short list of public-domain / permissive non-copyleft exceptions is pinned to
 * exact package names so any new appearance fails the gate.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../../../..");

const NEW_DEPS: Record<string, string[]> = {
  // shared doc engine + renderer (desktop DocEditor and mobile DocAndCodeViewer)
  "packages/ui": [
    "@tiptap/core",
    "@tiptap/pm",
    "@tiptap/react",
    "@tiptap/starter-kit",
    "@tiptap/extension-table",
    "@tiptap/extension-list",
    "@tiptap/extension-image",
    "@tiptap/extensions",
    "@tiptap/extension-code-block-lowlight",
    "lowlight",
    "highlight.js",
    "markdown-it",
    "prosemirror-markdown",
    "katex",
    "mermaid",
  ],
  // desktop-only: editor chrome plugins + .docx import / export
  "packages/desktop": ["@tiptap/core", "@tiptap/pm", "@tiptap/react", "mammoth", "docx"],
  "packages/server": ["markdown-it"],
};

const ALLOWED = new Set(["MIT", "Apache-2.0", "ISC", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "BSD"]);

/** Dual-licensed packages: we take the permissive branch. */
const DUAL_CHOICE: Record<string, string> = {
  dompurify: "Apache-2.0", // (MPL-2.0 OR Apache-2.0)
  jszip: "MIT", // (MIT OR GPL-3.0-or-later)
};

/**
 * No licence exceptions. Packages whose package.json omits the field are judged by their LICENSE file text.
 * The three non-allowlisted transitive packages are replaced by our own MIT shims through pnpm overrides
 * (pnpm-workspace.yaml → overrides → doc/vendor/*):
 *   robust-predicates (Unlicense)   ← delaunator ← d3-delaunay ← d3 ← mermaid
 *   pako ((MIT AND Zlib))           ← jszip ← mammoth
 *   argparse (PSF-2.0)              ← markdown-it / mammoth CLIs
 */
const REPLACED_BY_SHIM = ["robust-predicates", "pako", "argparse"] as const;
/** Overrides are scoped to these parents only (never a global replacement). */
const SHIM_PARENTS: Record<(typeof REPLACED_BY_SHIM)[number], string[]> = {
  "robust-predicates": ["delaunator"],
  pako: ["jszip"],
  argparse: ["markdown-it", "mammoth"],
};

const COPYLEFT = /\b(A?GPL|LGPL|EPL|MPL|CDDL|SSPL|BUSL|Commercial|UNLICENSED)\b/i;

interface Pkg {
  name: string;
  version: string;
  licence: string;
  dir: string;
}

function findPkgDir(from: string, name: string): string | null {
  let dir = from;
  for (;;) {
    const candidate = path.join(dir, "node_modules", name, "package.json");
    if (fs.existsSync(candidate)) return fs.realpathSync(path.dirname(candidate));
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function licenceOf(pj: Record<string, unknown>): string {
  const raw = pj.license ?? pj.licenses;
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return raw.map((l) => (typeof l === "string" ? l : (l as { type?: string }).type)).join(" OR ");
  if (raw && typeof raw === "object") return String((raw as { type?: string }).type ?? "");
  return "";
}

function walk(pkgRoot: string, deps: string[]): Map<string, Pkg> {
  const seen = new Map<string, Pkg>();
  const queue: Array<[string, string]> = deps.map((d) => [pkgRoot, d]);
  while (queue.length) {
    const [from, name] = queue.shift()!;
    const dir = findPkgDir(from, name);
    if (!dir || seen.has(dir)) continue;
    const pj = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as Record<string, unknown>;
    seen.set(dir, { name: String(pj.name), version: String(pj.version), licence: licenceOf(pj), dir });
    for (const k of Object.keys((pj.dependencies as object) ?? {})) queue.push([dir, k]);
    for (const k of Object.keys((pj.optionalDependencies as object) ?? {})) queue.push([dir, k]);
  }
  return seen;
}

/** Only for packages without a licence field: an MIT / ISC LICENSE file is recognised, anything else stays unknown. */
function licenceFromFile(dir: string): string {
  const file = fs.readdirSync(dir).find((f) => /^licen[cs]e(\.md|\.txt)?$/i.test(f));
  if (!file) return "";
  const text = fs.readFileSync(path.join(dir, file), "utf8").slice(0, 400);
  if (/^\s*(The )?MIT License/i.test(text)) return "MIT";
  if (/^\s*ISC License/i.test(text)) return "ISC";
  return "";
}

/** Returns null when acceptable, otherwise the reason. */
export function judgeLicence(pkg: Pick<Pkg, "name" | "licence"> & { dir?: string }): string | null {
  let licence = pkg.licence;
  if (!licence.trim() && pkg.dir) licence = licenceFromFile(pkg.dir);
  const expr = licence.replace(/[()]/g, "").trim();
  if (!expr) return "missing licence";
  if (/\bAND\b/.test(expr)) {
    const parts = expr.split(/\s+AND\s+/);
    return parts.every((p) => ALLOWED.has(p)) ? null : `AND expression with non-allowed term: ${expr}`;
  }
  const options = expr.split(/\s+OR\s+/);
  if (options.length > 1) {
    const choice = DUAL_CHOICE[pkg.name];
    if (options.every((o) => ALLOWED.has(o))) return null;
    if (choice && options.includes(choice) && ALLOWED.has(choice)) return null;
    return `dual licence without an explicit permissive choice: ${expr}`;
  }
  if (ALLOWED.has(expr)) return null;
  return COPYLEFT.test(expr) ? `copyleft / commercial: ${expr}` : `not in allowlist: ${expr}`;
}

describe("doc editor dependency licences", () => {
  it("the gate itself rejects copyleft, unchosen dual and unknown licences", () => {
    expect(judgeLicence({ name: "x", licence: "GPL-3.0" })).toMatch(/copyleft/);
    expect(judgeLicence({ name: "x", licence: "AGPL-3.0-only" })).toMatch(/copyleft/);
    expect(judgeLicence({ name: "elkjs", licence: "EPL-2.0 OR GPL-3.0-or-later" })).toMatch(/dual/);
    expect(judgeLicence({ name: "x", licence: "(MIT OR GPL-3.0)" })).toMatch(/dual/);
    expect(judgeLicence({ name: "x", licence: "" })).toMatch(/missing/);
    expect(judgeLicence({ name: "jszip", licence: "(MIT OR GPL-3.0-or-later)" })).toBeNull();
    expect(judgeLicence({ name: "x", licence: "MIT" })).toBeNull();
    // no pinned exceptions any more: these are rejected by name-independent rules
    expect(judgeLicence({ name: "robust-predicates", licence: "Unlicense" })).toMatch(/not in allowlist/);
    expect(judgeLicence({ name: "pako", licence: "(MIT AND Zlib)" })).toMatch(/AND expression/);
    expect(judgeLicence({ name: "argparse", licence: "PSF-2.0" })).toMatch(/not in allowlist/);
  });

  it("the three replaced packages resolve to our MIT shims everywhere (installed graph + lockfile)", () => {
    const workspace = fs.readFileSync(path.join(repoRoot, "pnpm-workspace.yaml"), "utf8");
    const lock = fs.readFileSync(path.join(repoRoot, "pnpm-lock.yaml"), "utf8");
    for (const name of REPLACED_BY_SHIM) {
      const overrides = workspace.slice(workspace.indexOf("\noverrides:"));
      expect(overrides, `${name} must not be overridden globally`).not.toMatch(new RegExp(`^  ${name}:`, "m"));
      const scoped = [...overrides.matchAll(new RegExp(`^  ([\\w@/.-]+)>${name}: (\\S+)$`, "gm"))];
      expect(scoped.map((m) => m[1]).sort(), `${name} override parents`).toEqual([...SHIM_PARENTS[name]].sort());
      const spec = scoped[0]![2]!;
      expect(new Set(scoped.map((m) => m[2]))).toEqual(new Set([spec]));
      expect(spec, `${name} override`).toMatch(/^file:packages\/desktop\/src\/views\/docs\/doc\/vendor\//);
      const shim = JSON.parse(fs.readFileSync(path.join(repoRoot, spec.slice(5), "package.json"), "utf8")) as { name: string; license: string };
      expect(shim).toMatchObject({ name, license: "MIT" });
      // no registry tarball of the original package is locked anymore
      expect(lock, `${name} from the registry`).not.toMatch(new RegExp(`^  ${name}@\\d`, "m"));
    }
  });

  for (const [pkgDir, deps] of Object.entries(NEW_DEPS)) {
    it(`${pkgDir}: all new deps are declared and every reachable package passes the gate`, () => {
      const root = path.join(repoRoot, pkgDir);
      const pj = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
        dependencies?: Record<string, string>;
      };
      for (const d of deps) expect(pj.dependencies?.[d], `${d} declared in ${pkgDir}`).toBeTruthy();
      const all = walk(root, deps);
      expect(all.size).toBeGreaterThan(deps.length);
      const violations = [...all.values()]
        .map((p) => ({ p, why: judgeLicence(p) }))
        .filter((v) => v.why)
        .map((v) => `${v.p.name}@${v.p.version}: ${v.why}`);
      expect(violations).toEqual([]);
      // mermaid 12 hard-depends on elkjs (EPL-2.0 OR GPL-3.0): it must never be in the graph.
      expect([...all.values()].some((p) => p.name === "elkjs")).toBe(false);
    });
  }

  it("browser bundles resolve jszip from sources so its pako is the shim (prebuilt dist inlines original pako)", async () => {
    const cfg = fs.readFileSync(path.join(repoRoot, "packages/desktop/vite.config.ts"), "utf8");
    expect(cfg).toMatch(/alias:\s*docLicenceAliases\(/);
    const { docLicenceAliases } = await import("./vendor/bundle-aliases");
    const [alias] = docLicenceAliases(path.join(repoRoot, "packages/desktop"));
    expect(alias!.find.test("jszip")).toBe(true);
    expect(alias!.replacement).toMatch(/jszip[\\/]lib[\\/]index\.js$/);
    const src = fs.readFileSync(alias!.replacement.replace(/index\.js$/, "flate.js"), "utf8");
    expect(src).toContain('require("pako")');
  });

  it("no TipTap Pro / Cloud packages", () => {
    const pj = fs.readFileSync(path.join(repoRoot, "packages/desktop/package.json"), "utf8");
    expect(pj).not.toMatch(/@tiptap-pro\/|@tiptap-cloud\/|@hocuspocus\//);
  });
});
