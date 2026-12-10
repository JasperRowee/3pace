// @vitest-environment happy-dom
import http from "node:http";
import type { AddressInfo } from "node:net";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DocAndCodeViewer } from "../DocAndCodeViewer.tsx";

/**
 * Track 9 final · #1 — opening a ZIP from a FILE DOC (DocAndCodeViewer → MobileRichFileBody) lists the real entries
 * from the raw file bytes (same reader / parser as MobileFilePreviewSheet) and never calls the non-existent
 * `/api/archives/list` route.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Minimal stored (no compression) ZIP with a real central directory. */
function buildZip(names: string[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const name of names) {
    const n = Buffer.from(name, "utf8");
    const data = name.endsWith("/") ? Buffer.alloc(0) : Buffer.from(`content of ${name}`);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt32LE(0, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
    locals.push(lh, n, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt32LE(0, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(names.length, 8); end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

let srv: http.Server;
let origin = "";
let paths: string[] = [];
let host: HTMLDivElement;
let root: Root;
const ZIP = buildZip(["docs/", "docs/readme.md", "src/main.ts"]);

beforeEach(async () => {
  paths = [];
  srv = http.createServer((req, res) => {
    paths.push(req.url ?? "");
    if ((req.url ?? "").startsWith("/api/attachments/att_3-bundle.zip")) {
      res.writeHead(200, { "content-type": "application/zip", "content-length": String(ZIP.length) }).end(ZIP);
      return;
    }
    res.writeHead(404).end("not found");
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    const r = await new Promise<{ status: number; body: Buffer; type: string }>((resolve, reject) => {
      http.get(url, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks), type: String(res.headers["content-type"] ?? "") }));
      }).on("error", reject);
    });
    void init;
    return new Response(new Uint8Array(r.body), { status: r.status, headers: { "content-type": r.type } });
  }));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  await new Promise((r) => srv.close(r));
});

async function settle() {
  for (let i = 0; i < 40; i++) await act(() => new Promise((r) => setTimeout(r, 15)));
}

describe("file doc → ZIP preview", () => {
  it("lists the real archive entries from the raw file; no request to /api/archives/list", async () => {
    const doc = {
      id: "doc_zip", kind: "file", title: "bundle.zip", content: "", ownerId: "u_me", visibility: "private", grants: [],
      fileUrl: "/api/attachments/att_3-bundle.zip", fileName: "bundle.zip", mimeType: "application/zip", createdAt: 1, updatedAt: 1,
    };
    act(() =>
      root.render(
        <DocAndCodeViewer doc={doc as never} api={{ baseUrl: origin } as never} onSaveDocLocal={() => {}} onRevertDiffLocal={() => {}} onBack={() => {}} />,
      ),
    );
    await settle();
    expect(paths.some((p) => p.startsWith("/api/archives/list"))).toBe(false);
    expect(paths.some((p) => p.startsWith("/api/attachments/att_3-bundle.zip"))).toBe(true);
    const text = host.textContent ?? "";
    expect(text).toContain("readme.md");
    expect(text).toContain("main.ts");
    expect(text).not.toContain("无法读取压缩包目录");
  });
});
