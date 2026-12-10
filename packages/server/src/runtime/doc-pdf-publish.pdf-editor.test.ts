import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordExportArtifact } from "./pdf-export-access.ts";
import { exportDocToPdf } from "./pdf-export.ts";

/**
 * Astra round 4 · Track 7 #3 — ordinary doc PDFs use the same artifact contract as pdf_template exports:
 * a unique stored name per export (`<attId>-<filename>`, never replacing an older artifact), the source record
 * committed before an exclusive, root-bound publish, and rollback of the record when nothing was published.
 */
let tmp: string;
let dataDir: string;
const prevChrome = process.env.THREE_PACE_CHROME_PATH;
const prevDisable = process.env.THREE_PACE_DISABLE_CHROME_PDF;
const registry = (): Record<string, { docId?: string }> => {
  const f = path.join(dataDir, "export-artifacts.json");
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {};
};
const doc = (id: string, body: string): DocItem =>
  ({ id, kind: "doc", title: id, content: body, ownerId: "u_me", grants: [], visibility: "private", createdAt: 1, updatedAt: 1 }) as unknown as DocItem;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tp-doc-pdf-pub-")));
  dataDir = path.join(tmp, "data");
  fs.mkdirSync(dataDir);
  // fake Chrome: writes a PDF whose body is the input HTML's marker
  const fake = path.join(tmp, "fake-chrome.sh");
  fs.writeFileSync(
    fake,
    `#!/bin/sh\nout=""\nfor a in "$@"; do case "$a" in --print-to-pdf=*) out="\${a#--print-to-pdf=}";; esac; last="$a"; done\nf="\${last#file://}"\nm=$(grep -o 'MARK-[A-Z]*' "$f" | head -1)\nprintf '%%PDF-1.7 %s' "$m" > "$out"\n`,
    { mode: 0o755 },
  );
  delete process.env.THREE_PACE_DISABLE_CHROME_PDF;
  process.env.THREE_PACE_CHROME_PATH = fake;
});
afterEach(() => {
  if (prevChrome === undefined) delete process.env.THREE_PACE_CHROME_PATH;
  else process.env.THREE_PACE_CHROME_PATH = prevChrome;
  if (prevDisable !== undefined) process.env.THREE_PACE_DISABLE_CHROME_PDF = prevDisable;
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("exportDocToPdf · unique, exclusive, recorded publish", () => {
  it("two same-name exports from different sources: two artifacts, each bound to its own source; the first is untouched", async () => {
    const a = await exportDocToPdf(dataDir, doc("doc_a", "MARK-ALPHA"), { filename: "same.pdf" });
    const b = await exportDocToPdf(dataDir, doc("doc_b", "MARK-BRAVO"), { filename: "same.pdf" });
    expect(a.engine).toBe("chrome_pdf");
    expect(b.engine).toBe("chrome_pdf");
    expect(a.filePath).not.toBe(b.filePath);
    expect(a.url).not.toBe(b.url);
    expect(fs.readFileSync(a.filePath!, "utf8")).toContain("MARK-ALPHA");
    expect(fs.readFileSync(b.filePath!, "utf8")).toContain("MARK-BRAVO");
    const reg = registry();
    expect(reg[path.basename(a.filePath!)]?.docId).toBe("doc_a");
    expect(reg[path.basename(b.filePath!)]?.docId).toBe("doc_b");
    expect(a.filename).toBe("same.pdf");
  });

  it("publish refused (attachments dir is a symlink out of the data root): nothing written anywhere, no record; an older artifact keeps its source", async () => {
    const outside = path.join(tmp, "outside");
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(dataDir, "attachments"), "dir");
    recordExportArtifact(dataDir, "att_old-same.pdf", { docId: "doc_old" });
    const before = registry();
    const r = await exportDocToPdf(dataDir, doc("doc_new", "MARK-NEW"), { filename: "same.pdf" });
    expect(r.url).toBeNull();
    expect(r.filePath).toBeNull();
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(registry()).toEqual(before);
    expect(registry()["att_old-same.pdf"]?.docId).toBe("doc_old");
  });
});
