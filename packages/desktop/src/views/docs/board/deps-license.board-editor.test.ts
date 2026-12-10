import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Track 4 licence gate: every package the board canvas adds to desktop — direct and transitive (incl. optional) —
 * is MIT / Apache-2.0 / ISC / BSD. Non-qualifying transitive packages are replaced by scoped MIT shims.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../../../../..");
const desktop = path.join(repo, "packages/desktop");
const NEW_DEPS = ["@excalidraw/excalidraw", "@excalidraw/mermaid-to-excalidraw"];
const ALLOWED = new Set(["MIT", "Apache-2.0", "ISC", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "BSD"]);
/** dual-licensed packages: the permissive option 3pace uses */
const DUAL_CHOICE: Record<string, string> = { dompurify: "Apache-2.0" };

interface Pkg {
  name: string;
  version: string;
  licence: string;
  dir: string;
}

function findPkgDir(from: string, name: string): string | null {
  let dir = from;
  for (;;) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) return fs.realpathSync(candidate);
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function licenceOf(pj: Record<string, unknown>, dir: string): string {
  const raw = pj.license ?? pj.licenses;
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return raw.map((l) => (typeof l === "string" ? l : (l as { type?: string }).type)).join(" OR ");
  if (raw && typeof raw === "object") return String((raw as { type?: string }).type ?? "");
  const file = fs.readdirSync(dir).find((f) => /^licen[cs]e(\.md|\.txt)?$/i.test(f));
  const text = file ? fs.readFileSync(path.join(dir, file), "utf8").slice(0, 400) : "";
  return /^\s*(The )?MIT License/i.test(text) ? "MIT" : "";
}

function walk(deps: string[]): Pkg[] {
  const seen = new Map<string, Pkg>();
  const queue: Array<[string, string]> = deps.map((d) => [desktop, d]);
  while (queue.length) {
    const [from, name] = queue.shift()!;
    const dir = findPkgDir(from, name);
    if (!dir || seen.has(dir)) continue;
    const pj = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as Record<string, unknown>;
    seen.set(dir, { name: String(pj.name), version: String(pj.version), licence: licenceOf(pj, dir), dir });
    for (const k of Object.keys({ ...((pj.dependencies as object) ?? {}), ...((pj.optionalDependencies as object) ?? {}) })) queue.push([dir, k]);
  }
  return [...seen.values()];
}

function judge(p: Pick<Pkg, "name" | "licence">): string | null {
  const expr = p.licence.replace(/[()]/g, "").trim();
  if (!expr) return "missing licence";
  if (/\bAND\b/.test(expr)) return expr.split(/\s+AND\s+/).every((t) => ALLOWED.has(t)) ? null : `AND with non-allowed term: ${expr}`;
  const options = expr.split(/\s+OR\s+/);
  if (options.length > 1) {
    if (options.every((o) => ALLOWED.has(o))) return null;
    const choice = DUAL_CHOICE[p.name];
    return choice && options.includes(choice) ? null : `dual licence without a permissive choice: ${expr}`;
  }
  return ALLOWED.has(expr) ? null : `not allowed: ${expr}`;
}

describe("board dependency licences", () => {
  it("the gate rejects CC0, Zlib terms, copyleft and unknown licences", () => {
    expect(judge({ name: "x", licence: "CC0-1.0" })).toBeTruthy();
    expect(judge({ name: "x", licence: "(MIT AND Zlib)" })).toBeTruthy();
    expect(judge({ name: "x", licence: "OFL-1.1" })).toBeTruthy();
    expect(judge({ name: "x", licence: "GPL-3.0" })).toBeTruthy();
    expect(judge({ name: "x", licence: "" })).toBeTruthy();
    expect(judge({ name: "dompurify", licence: "(MPL-2.0 OR Apache-2.0)" })).toBeNull();
  });

  it("declares the board deps (exact versions) in packages/desktop", () => {
    const pj = JSON.parse(fs.readFileSync(path.join(desktop, "package.json"), "utf8")) as { dependencies: Record<string, string> };
    expect(pj.dependencies["@excalidraw/excalidraw"]).toBe("0.18.1");
    expect(pj.dependencies["@excalidraw/mermaid-to-excalidraw"]).toBe("2.2.2");
  });

  it("every direct and transitive package is permissive", () => {
    const pkgs = walk(NEW_DEPS);
    expect(pkgs.length).toBeGreaterThan(100);
    const bad = pkgs.map((p) => ({ p: `${p.name}@${p.version}`, why: judge(p) })).filter((x) => x.why);
    expect(bad).toEqual([]);
    // mermaid stays on 11 (no EPL elkjs in the graph)
    expect(pkgs.some((p) => p.name === "elkjs")).toBe(false);
    expect(pkgs.filter((p) => p.name === "mermaid").every((p) => p.version.startsWith("11."))).toBe(true);
  });

  it("the CC0 / Zlib packages under Excalidraw resolve to the scoped 3pace MIT shims", () => {
    const ex = findPkgDir(desktop, "@excalidraw/excalidraw")!;
    for (const [name, dir] of [
      ["fractional-indexing", "fractional-indexing"],
      ["pako", "pako-zlib"],
    ] as const) {
      const resolved = findPkgDir(ex, name)!;
      const pj = JSON.parse(fs.readFileSync(path.join(resolved, "package.json"), "utf8")) as { license: string; version: string };
      expect(pj.license).toBe("MIT");
      expect(pj.version).toContain("3pace");
      expect(fs.readFileSync(path.join(resolved, "index.js"), "utf8")).toBe(fs.readFileSync(path.join(here, "vendor", dir, "index.js"), "utf8"));
    }
    const ws = fs.readFileSync(path.join(repo, "pnpm-workspace.yaml"), "utf8");
    expect(ws).toContain('"@excalidraw/excalidraw>fractional-indexing": file:packages/desktop/src/views/docs/board/vendor/fractional-indexing');
    expect(ws).toContain('"@excalidraw/excalidraw>pako": file:packages/desktop/src/views/docs/board/vendor/pako-zlib');
    // scoped, never global
    expect(ws).not.toMatch(/^\s+"?fractional-indexing"?:/m);
    expect(ws).not.toMatch(/^\s+"?pako"?:/m);
  });
});
