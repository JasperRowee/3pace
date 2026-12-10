import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Licence shims (vendor/*) must behave like the packages they replace for their single consumer:
 * delaunator's orient2d sign, jszip's raw deflate / inflate stream, and the markdown-it / mammoth CLIs' argparse.
 */
/** Resolves a package the way its real consumer does: (ui) mermaid → d3 → d3-delaunay → delaunator, (desktop) mammoth → jszip. */
const DESKTOP = path.dirname(new URL(import.meta.url).pathname);
/** the shared doc engine (mermaid, markdown-it) is a dependency of @3pace/ui */
const UI = path.resolve(DESKTOP, "../../../../../ui/src/doc");
function requireFrom(chain: string[], start: string = chain[0] === "mermaid" || chain[0] === "markdown-it" ? UI : DESKTOP): { dir: string; require: NodeRequire } {
  let from = start;
  for (const name of chain) {
    let dir = from;
    for (;;) {
      const candidate = path.join(dir, "node_modules", name);
      if (fs.existsSync(path.join(candidate, "package.json"))) {
        from = fs.realpathSync(candidate);
        break;
      }
      if (path.dirname(dir) === dir) throw new Error(`cannot resolve ${name} from ${from}`);
      dir = path.dirname(dir);
    }
  }
  return { dir: from, require: createRequire(path.join(from, "package.json")) };
}
const delaunay = requireFrom(["mermaid", "d3", "d3-delaunay"]);
const delaunator = requireFrom(["mermaid", "d3", "d3-delaunay", "delaunator"]);
const jszip = requireFrom(["mammoth", "jszip"]);
const mammoth = requireFrom(["mammoth"]);

describe("robust-predicates shim · orient2d", async () => {
  const predicatesDir = requireFrom(["mermaid", "d3", "d3-delaunay", "delaunator", "robust-predicates"]).dir;
  const { orient2d } = (await import(pathToFileURL(path.join(predicatesDir, "index.js")).href)) as { orient2d: (...n: number[]) => number };
  const naive = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => (ay - cy) * (bx - cx) - (ax - cx) * (by - cy);

  it("is the overridden 3pace package", () => {
    const shimDir = requireFrom(["mermaid", "d3", "d3-delaunay", "delaunator", "robust-predicates"]).dir;
    expect(JSON.parse(fs.readFileSync(path.join(shimDir, "package.json"), "utf8"))).toMatchObject({ license: "MIT", version: expect.stringContaining("3pace") });
  });

  it("matches the determinant sign for well-conditioned triangles", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 200 - 100;
    for (let i = 0; i < 2000; i++) {
      const p = [rnd(), rnd(), rnd(), rnd(), rnd(), rnd()] as const;
      expect(Math.sign(orient2d(...p))).toBe(Math.sign(naive(...p)));
    }
  });

  it("decides near-collinear points exactly where floating point fails", () => {
    // exactly collinear points on y = x with non-representable steps: naive gets noise, exact gives 0
    const a = 0.1, b = 0.2, c = 0.30000000000000004;
    expect(orient2d(a, a, b, b, c, c)).toBe(0);
    // classic Shewchuk example: a point a few ulps off a long line
    const x = 12, y = 12;
    for (let k = 1; k <= 64; k++) {
      const px = 0.5 + k * 2 ** -53;
      const exactSign = Math.sign(orient2d(px, 0.5, x, y, 24, 24));
      // reference: exact rational sign via BigInt scaling of the inputs (all are dyadic rationals here)
      const big = (v: number) => BigInt(Math.round(v * 2 ** 60));
      const [ax, ay, bx, by, cx, cy] = [big(px), big(0.5), big(x), big(y), big(24), big(24)] as const;
      const det = (ay - cy) * (bx - cx) - (ax - cx) * (by - cy);
      expect(exactSign, `k=${k}`).toBe(det > 0n ? 1 : det < 0n ? -1 : 0);
    }
  });

  it("delaunator (via d3-delaunay) triangulates with the shim", async () => {
    // the ESM sources the browser bundle uses (d3-delaunay → delaunator → robust-predicates)
    const { Delaunay } = (await import(pathToFileURL(path.join(delaunay.dir, "dist/d3-delaunay.mjs")).href)) as unknown as { Delaunay: { from(p: number[][]): { triangles: Uint32Array } } };
    const grid: number[][] = [];
    for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) grid.push([i, j]);
    expect(Delaunay.from(grid).triangles.length / 3).toBe(2 * 9 * 9);
  });
});

describe("pako shim · jszip raw deflate / inflate", () => {
  it("is the overridden 3pace package and round-trips through jszip (DEFLATE)", async () => {
    expect(jszip.require("pako/package.json")).toMatchObject({ license: "MIT", version: expect.stringContaining("3pace") });
    // jszip is a transitive dep (via mammoth / docx): minimal local type instead of importing its declarations
    type ZipFile = { async(t: "string"): Promise<string> };
    type Zip = {
      file(name: string, data: string): Zip;
      file(name: string): ZipFile | null;
      generateAsync(o: { type: "uint8array"; compression: "DEFLATE"; compressionOptions: { level: number } }): Promise<Uint8Array>;
    };
    const JSZip = mammoth.require("jszip") as { new (): Zip; loadAsync(b: Uint8Array): Promise<Zip> };
    const zip = new JSZip();
    const text = "第一段原文。\n".repeat(5000) + Array.from({ length: 2000 }, (_, i) => `row ${i} ${Math.sin(i)}`).join("\n");
    zip.file("word/document.xml", text);
    zip.file("empty.txt", "");
    const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 9 } });
    expect(bytes.length).toBeLessThan(text.length / 3);
    const back = await JSZip.loadAsync(bytes);
    expect(await back.file("word/document.xml")!.async("string")).toBe(text);
    expect(await back.file("empty.txt")!.async("string")).toBe("");
  });

  it("supports chunked pushes and refuses non-raw streams", () => {
    const pako = jszip.require("pako") as { Deflate: new (o: object) => { onData: (d: Uint8Array) => void; push(c: unknown, f: boolean): boolean }; Inflate: new (o: object) => { onData: (d: Uint8Array) => void; push(c: unknown, f: boolean): boolean } };
    const input = new TextEncoder().encode("abc".repeat(10_000));
    const out: Uint8Array[] = [];
    const d = new pako.Deflate({ raw: true, level: -1 });
    d.onData = (c) => out.push(c);
    for (let i = 0; i < input.length; i += 4096) d.push(input.subarray(i, i + 4096), false);
    d.push([], true);
    const inflated: Uint8Array[] = [];
    const inf = new pako.Inflate({ raw: true });
    inf.onData = (c) => inflated.push(c);
    for (const c of out) inf.push(c, false);
    inf.push([], true);
    expect(new TextDecoder().decode(Buffer.concat(inflated))).toBe("abc".repeat(10_000));
    expect(() => new pako.Deflate({ raw: false })).toThrow(/raw/);
  });
});

describe("argparse shim · working CLI subset for its only consumers (markdown-it / mammoth bins)", () => {
  const markdownIt = requireFrom(["markdown-it"]);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tp-argparse-"));
  const run = (bin: string, args: string[], input?: string) =>
    spawnSync(process.execPath, [bin, ...args], { input, encoding: "utf8", cwd: tmp, env: { PATH: process.env.PATH ?? "" } });

  it("is the MIT 3pace package for both consumers", () => {
    for (const c of [mammoth, markdownIt]) {
      expect(c.require("argparse/package.json")).toMatchObject({ license: "MIT", version: expect.stringContaining("3pace") });
    }
  });

  it("parses flags, store_true, positionals with nargs ? / defaults, choices and dest names", () => {
    const { ArgumentParser } = mammoth.require("argparse") as { ArgumentParser: new (o?: object) => any };
    const p = new ArgumentParser({ prog: "t", add_help: true });
    p.add_argument("docx-path", { type: "str" });
    const g = p.add_mutually_exclusive_group();
    g.add_argument("output-path", { nargs: "?" });
    g.add_argument("--output-dir", {});
    p.add_argument("--no-html", { action: "store_true" });
    p.add_argument("-l", "--linkify", { action: "store_true" });
    p.add_argument("--output-format", { default: "html", choices: ["html", "markdown"] });
    p.add_argument("-n", "--count", { type: "int", default: 1 });
    expect(p.parse_args(["in.docx", "--no-html", "-l", "--output-format=markdown", "-n", "3"])).toEqual({
      "docx-path": "in.docx", "output-path": null, output_dir: null, no_html: true, linkify: true, output_format: "markdown", count: 3,
    });
    expect(p.parse_args(["a.docx", "out.html"])).toMatchObject({ "output-path": "out.html", no_html: false, output_format: "html", count: 1 });
    const errors: string[] = [];
    const strict = new ArgumentParser({ prog: "t", exit_on_error: false });
    strict.add_argument("x");
    strict.add_argument("--fmt", { choices: ["a", "b"] });
    for (const argv of [[], ["v", "--fmt", "c"], ["v", "--nope"], ["v", "extra"]]) {
      try {
        strict.parse_args(argv);
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
    expect(errors).toHaveLength(4);
    expect(errors[1]).toMatch(/invalid choice/);
  });

  it("the markdown-it CLI renders a file (store_true + positional + -o)", () => {
    fs.writeFileSync(path.join(tmp, "a.md"), "# 标题\n\n<b>x</b>");
    const bin = path.join(markdownIt.dir, "bin/markdown-it.mjs");
    const out = run(bin, ["--no-html", "a.md", "-o", "a.html"]);
    expect(out.status, out.stderr).toBe(0);
    expect(fs.readFileSync(path.join(tmp, "a.html"), "utf8")).toBe("<h1>标题</h1>\n<p>&lt;b&gt;x&lt;/b&gt;</p>\n");
    expect(run(bin, ["--version"]).stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
    expect(run(bin, ["--help"]).stdout).toContain("--linkify");
    expect(run(bin, ["--bogus"]).status).toBe(2);
  });

  it("the mammoth CLI converts a .docx to markdown", async () => {
    const { Document, Packer, Paragraph, HeadingLevel } = await import("docx");
    const buf = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph({ text: "报告", heading: HeadingLevel.HEADING_1 }), new Paragraph("正文")] }] }));
    fs.writeFileSync(path.join(tmp, "r.docx"), buf);
    const out = run(path.join(mammoth.dir, "bin/mammoth"), ["r.docx", "--output-format=markdown"]);
    expect(out.status, out.stderr).toBe(0);
    expect(out.stdout).toContain("# 报告");
    expect(out.stdout).toContain("正文");
  });
});
