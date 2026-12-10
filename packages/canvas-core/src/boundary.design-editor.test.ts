import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(pkgRoot, "src");

function walkFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walkFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

const sources = walkFiles(srcRoot).filter((f) => f.endsWith(".ts") && !f.includes(".design-editor.test."));
const importsOf = (f: string) => [...fs.readFileSync(f, "utf8").matchAll(/^\s*(?:import|export)[^"']*from\s+["']([^"']+)["']/gm)].map((m) => m[1]!);

describe("canvas-core package boundary", () => {
  it("never imports react, the desktop, the server or other app packages", () => {
    for (const f of sources) {
      for (const spec of importsOf(f)) {
        expect(spec, `${path.relative(pkgRoot, f)} → ${spec}`).not.toMatch(/^(react|react-dom|react-konva|@3pace\/|\.\.\/\.\.\/\.\.\/)/);
      }
    }
  });

  it("only the browser render entry imports konva; the pure entry is node-safe", async () => {
    for (const f of sources) {
      const usesKonva = importsOf(f).some((s) => s === "konva" || s.startsWith("konva/"));
      if (usesKonva) expect(path.relative(srcRoot, f)).toBe(path.join("render", "stage.ts"));
    }
    const mod = await import("./index.ts");
    expect(typeof mod.applyDesignOps).toBe("function");
    expect(typeof mod.sceneToSvg).toBe("function");
    expect("mountDesignStage" in mod).toBe(false);
  });

  it("no network, process or filesystem access in library code", () => {
    for (const f of sources) {
      const text = fs.readFileSync(f, "utf8");
      expect(text, f).not.toMatch(/\b(fetch\(|XMLHttpRequest|child_process|node:fs|require\(|eval\(|new Function\()/);
    }
  });
});

const ALLOWED = new Set(["MIT", "Apache-2.0", "ISC", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "BSD"]);

function licenceOf(dir: string): string {
  const pj = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as Record<string, unknown>;
  const l = pj.license ?? (pj.licenses as Array<{ type?: string }> | undefined)?.[0]?.type;
  if (typeof l === "string") return l;
  if (l && typeof l === "object" && typeof (l as { type?: unknown }).type === "string") return (l as { type: string }).type;
  return "UNKNOWN";
}

describe("canvas-core licence gate (direct + transitive, incl. optional)", () => {
  it("every reachable package is MIT / Apache-2.0 / ISC / BSD", () => {
    const seen = new Map<string, string>();
    const visit = (fromDir: string, name: string) => {
      let dir: string;
      try {
        dir = path.dirname(createRequire(path.join(fromDir, "package.json")).resolve(`${name}/package.json`));
      } catch {
        return; // optional dependency not installed
      }
      const real = fs.realpathSync(dir);
      if (seen.has(real)) return;
      const lic = licenceOf(real);
      seen.set(real, `${name}@${lic}`);
      const pj = JSON.parse(fs.readFileSync(path.join(real, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
      for (const dep of Object.keys({ ...pj.dependencies, ...pj.optionalDependencies })) visit(real, dep);
    };
    const own = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8")) as { license: string; dependencies: Record<string, string> };
    expect(own.license).toBe("MIT");
    for (const dep of Object.keys(own.dependencies)) visit(pkgRoot, dep);
    expect(seen.size).toBeGreaterThan(0);
    const bad = [...seen.values()].filter((v) => !ALLOWED.has(v.slice(v.lastIndexOf("@") + 1)));
    expect(bad).toEqual([]);
  });
});
