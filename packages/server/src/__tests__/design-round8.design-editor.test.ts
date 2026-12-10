import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listSystemFontFamilies } from "../routes.ts";
import { openRegularFileSync } from "../runtime/open-regular-file.ts";

/**
 * 6.2 Astra R8 #1: every synchronous "is this a readable regular file" check opens NON-BLOCKING (keeping O_NOFOLLOW)
 * and rejects non-regular files with fstat — a named pipe without a writer must never block the event loop (the
 * batch-accept dependency check runs inside a store transaction). Route-level regression: design-round7 #2 (FIFO).
 */
const tmp: string[] = [];
const mk = (p: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  tmp.push(d);
  return d;
};
afterEach(() => {
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
/** minimal sfnt with one name record (same as design-round4) */
function sfnt(family: string): Buffer {
  const str = Buffer.from(family, "utf16le").swap16();
  const nameHeader = 6 + 12;
  const nameLen = nameHeader + str.length;
  const dirLen = 12 + 16;
  const buf = Buffer.alloc(dirLen + nameLen);
  buf.writeUInt32BE(0x00010000, 0);
  buf.writeUInt16BE(1, 4);
  buf.write("name", 12, "latin1");
  buf.writeUInt32BE(dirLen, 20);
  buf.writeUInt32BE(nameLen, 24);
  buf.writeUInt16BE(0, dirLen);
  buf.writeUInt16BE(1, dirLen + 2);
  buf.writeUInt16BE(nameHeader, dirLen + 4);
  const q = dirLen + 6;
  buf.writeUInt16BE(3, q);
  buf.writeUInt16BE(1, q + 2);
  buf.writeUInt16BE(0x409, q + 4);
  buf.writeUInt16BE(1, q + 6);
  buf.writeUInt16BE(str.length, q + 8);
  buf.writeUInt16BE(0, q + 10);
  str.copy(buf, dirLen + nameHeader);
  return buf;
}
const fifo = (file: string) => execFileSync("mkfifo", [file]);

describe("openRegularFileSync", () => {
  it("a FIFO without a writer → null, promptly", () => {
    const f = path.join(mk("tp-open-fifo-"), "pipe.png");
    fifo(f);
    const t0 = Date.now();
    expect(openRegularFileSync(f)).toBeNull();
    expect(Date.now() - t0).toBeLessThan(1_000);
  });

  it("a symlink (even to a regular file), a directory, a missing path → null", () => {
    const d = mk("tp-open-kinds-");
    fs.writeFileSync(path.join(d, "real.png"), "x");
    fs.symlinkSync(path.join(d, "real.png"), path.join(d, "link.png"));
    fs.mkdirSync(path.join(d, "dir.png"));
    for (const n of ["link.png", "dir.png", "missing.png"]) expect(openRegularFileSync(path.join(d, n)), n).toBeNull();
  });

  it("a regular file → an open fd plus its stat; reads work normally", () => {
    const f = path.join(mk("tp-open-reg-"), "a.png");
    fs.writeFileSync(f, "hello");
    const opened = openRegularFileSync(f);
    expect(opened).not.toBeNull();
    try {
      expect(opened!.stat.size).toBe(5);
      const buf = Buffer.alloc(5);
      expect(fs.readSync(opened!.fd, buf, 0, 5, 0)).toBe(5);
      expect(buf.toString()).toBe("hello");
    } finally {
      fs.closeSync(opened!.fd);
    }
  });
});

describe("font scan: a font file swapped for a FIFO between the check and the open", () => {
  it("is skipped promptly; the other fonts are still listed", async () => {
    const root = mk("tp-fonts-fifo-");
    fs.writeFileSync(path.join(root, "A.otf"), sfnt("Swapped"));
    fs.writeFileSync(path.join(root, "B.otf"), sfnt("Inter"));
    const t0 = Date.now();
    const opened: string[] = [];
    const out = await listSystemFontFamilies([{ anchor: root, rel: "" }], {
      hooks: {
        beforeOpenFile: (file) => {
          opened.push(path.basename(file));
          if (path.basename(file) === "A.otf") {
            fs.rmSync(file);
            fifo(file);
          }
        },
      },
    });
    expect(opened).toContain("A.otf");
    expect(opened).toContain("B.otf");
    expect(out.families).toEqual(["Inter"]);
    expect(Date.now() - t0).toBeLessThan(5_000);
  });
});
