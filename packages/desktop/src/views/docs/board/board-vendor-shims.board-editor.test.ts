import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import type * as FractionalIndexing from "./vendor/fractional-indexing/index.js";
import type * as Pako from "./vendor/pako-zlib/index.js";

/** The shims exactly as Excalidraw resolves them (installed by the scoped overrides). */
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const excalidraw = fs.realpathSync(path.join(desktop, "node_modules/@excalidraw/excalidraw"));
const resolved = (name: string) => pathToFileURL(path.join(fs.realpathSync(path.join(excalidraw, "..", "..", name)), "index.js")).href;
const { generateKeyBetween, generateNKeysBetween } = (await import(resolved("fractional-indexing"))) as typeof FractionalIndexing;
const { deflate, inflate } = (await import(resolved("pako"))) as typeof Pako;

describe("fractional-indexing shim (order keys in element.index)", () => {
  it("matches the reference key format", () => {
    expect(generateKeyBetween(null, null)).toBe("a0");
    expect(generateKeyBetween("a0", null)).toBe("a1");
    expect(generateKeyBetween(null, "a0")).toBe("Zz");
    expect(generateKeyBetween("a0", "a1")).toBe("a0V");
    expect(generateKeyBetween("a1", "a2")).toBe("a1V");
    expect(generateKeyBetween("az", null)).toBe("b00");
    expect(generateKeyBetween("Zy", null)).toBe("Zz");
    expect(generateNKeysBetween(null, null, 3)).toEqual(["a0", "a1", "a2"]);
  });

  it("always produces strictly ordered keys between any neighbours", () => {
    let keys = generateNKeysBetween(null, null, 5);
    let seed = 3;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let i = 0; i < 2000; i += 1) {
      const at = Math.floor(rnd() * (keys.length + 1));
      const n = 1 + Math.floor(rnd() * 4);
      const fresh = generateNKeysBetween(keys[at - 1] ?? null, keys[at] ?? null, n);
      keys = [...keys.slice(0, at), ...fresh, ...keys.slice(at)];
    }
    const sorted = [...keys].sort();
    expect(keys).toEqual(sorted);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("rejects invalid input like the original", () => {
    expect(() => generateKeyBetween("a1", "a0")).toThrow();
    expect(() => generateKeyBetween("a00", null)).toThrow();
  });
});

describe("pako shim (scene encoding)", () => {
  it("zlib round trip for strings and bytes; zlib header present", () => {
    const text = JSON.stringify({ type: "excalidraw", elements: Array.from({ length: 200 }, (_, i) => ({ id: `e${i}`, text: `中文 ${i}` })) });
    const z = deflate(text);
    expect(z[0]).toBe(0x78);
    expect(inflate(z, { to: "string" })).toBe(text);
    const bytes = new Uint8Array([1, 2, 3, 250]);
    expect(Array.from(inflate(deflate(bytes)) as Uint8Array)).toEqual([1, 2, 3, 250]);
    expect(() => deflate("x", { raw: true })).toThrow();
  });
});
