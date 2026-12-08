import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const MAX_CONCURRENT_QLMANAGE = 4;
const QLMANAGE_TIMEOUT_MS = 10_000;
const THUMBNAIL_SIZE_PX = "640";

const inflightByCacheKey = new Map<string, Promise<string | null>>();
let activeGenerators = 0;
const generatorQueue: Array<() => void> = [];

export interface PdfThumbnailDocInput {
  id: string;
  kind?: string;
  pdfAttachmentId?: string | null;
  pdfUrl?: string | null;
  pdfFileName?: string | null;
}

async function withConcurrencyLimit<T>(fn: () => Promise<T>): Promise<T> {
  if (activeGenerators >= MAX_CONCURRENT_QLMANAGE) {
    await new Promise<void>((resolve) => {
      generatorQueue.push(resolve);
    });
  }
  activeGenerators += 1;
  try {
    return await fn();
  } finally {
    activeGenerators -= 1;
    const next = generatorQueue.shift();
    if (next) next();
  }
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function hasPdfMagicHeader(filePath: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(5);
    const bytesRead = fs.readSync(fd, buf, 0, 5, 0);
    return bytesRead >= 5 && buf.toString("ascii") === "%PDF-";
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function validatePdfCandidate(candidatePath: string, realAttDir: string): string | null {
  try {
    const realCandidate = fs.realpathSync(candidatePath);
    if (!realCandidate.startsWith(realAttDir + path.sep)) {
      return null;
    }
    const stat = fs.statSync(realCandidate);
    if (!stat.isFile() || stat.size <= 0) {
      return null;
    }
    if (realCandidate.toLowerCase().endsWith(".pdf") || hasPdfMagicHeader(realCandidate)) {
      return realCandidate;
    }
    return null;
  } catch {
    return null;
  }
}

function resolveAttachmentPdfPath(dataDir: string, doc: PdfThumbnailDocInput): string | null {
  const attDir = path.resolve(dataDir, "attachments");
  let realAttDir: string;
  try {
    realAttDir = fs.realpathSync(attDir);
  } catch {
    return null;
  }

  let attEntries: string[] | null = null;
  const getAttEntries = (): string[] => {
    if (attEntries === null) {
      try {
        attEntries = fs.readdirSync(realAttDir);
      } catch {
        attEntries = [];
      }
    }
    return attEntries;
  };

  const findByAttachmentId = (rawAttId: string, preferredFileName?: string | null): string | null => {
    const safeId = rawAttId.trim().replace(/[^a-zA-Z0-9_-]/g, "");
    if (!safeId) return null;

    // 1. <attId>/<filename> or <attId>/*.pdf inside subdirectory
    const subDirPath = path.join(realAttDir, safeId);
    try {
      const subStat = fs.statSync(subDirPath);
      if (subStat.isDirectory()) {
        if (preferredFileName) {
          const base = path.basename(preferredFileName);
          if (base && base !== "." && base !== "..") {
            const found = validatePdfCandidate(path.join(subDirPath, base), realAttDir);
            if (found) return found;
          }
        }
        const subFiles = fs.readdirSync(subDirPath);
        const pdfSubFile = subFiles.find((f) => f.toLowerCase().endsWith(".pdf")) ?? subFiles[0];
        if (pdfSubFile) {
          const found = validatePdfCandidate(path.join(subDirPath, pdfSubFile), realAttDir);
          if (found) return found;
        }
      } else if (subStat.isFile()) {
        // 2. Exact <attId> file
        const found = validatePdfCandidate(subDirPath, realAttDir);
        if (found) return found;
      }
    } catch {
      // not a direct file or subdirectory
    }

    // 3. <attId>-* prefix in attachments/
    const prefix = `${safeId}-`;
    const entries = getAttEntries();
    const pdfMatch = entries.find((f) => f.startsWith(prefix) && f.toLowerCase().endsWith(".pdf"));
    if (pdfMatch) {
      const found = validatePdfCandidate(path.join(realAttDir, pdfMatch), realAttDir);
      if (found) return found;
    }
    const anyMatch = entries.find((f) => f.startsWith(prefix));
    if (anyMatch) {
      const found = validatePdfCandidate(path.join(realAttDir, anyMatch), realAttDir);
      if (found) return found;
    }

    // 4. Exact <attId>.pdf
    const directPdf = validatePdfCandidate(path.join(realAttDir, `${safeId}.pdf`), realAttDir);
    if (directPdf) return directPdf;

    return null;
  };

  // (a) Match via doc.pdfAttachmentId
  if (typeof doc.pdfAttachmentId === "string" && doc.pdfAttachmentId.trim()) {
    const found = findByAttachmentId(doc.pdfAttachmentId, doc.pdfFileName);
    if (found) return found;
  }

  // (b) Match via doc.pdfUrl (/api/attachments/<attId>/<filename> or /api/attachments/<filename>)
  if (typeof doc.pdfUrl === "string" && doc.pdfUrl.trim()) {
    let urlPath = doc.pdfUrl.trim();
    try {
      if (/^https?:\/\//i.test(urlPath)) {
        urlPath = new URL(urlPath).pathname;
      } else {
        urlPath = urlPath.split(/[?#]/, 1)[0] ?? urlPath;
      }
    } catch {
      urlPath = urlPath.split(/[?#]/, 1)[0] ?? urlPath;
    }

    const twoSegMatch = /^\/api\/attachments\/([^/]+)\/([^/]+)$/.exec(urlPath);
    if (twoSegMatch) {
      const attId = safeDecodeURIComponent(twoSegMatch[1]!);
      const fileName = safeDecodeURIComponent(twoSegMatch[2]!);
      const byId = findByAttachmentId(attId, fileName);
      if (byId) return byId;
      const base = path.basename(fileName);
      if (base && base !== "." && base !== "..") {
        const direct = validatePdfCandidate(path.join(realAttDir, base), realAttDir);
        if (direct) return direct;
      }
    }

    const oneSegMatch = /^\/api\/attachments\/([^/]+)$/.exec(urlPath);
    if (oneSegMatch) {
      const segment = safeDecodeURIComponent(oneSegMatch[1]!);
      const base = path.basename(segment);
      if (base && base !== "." && base !== "..") {
        const direct = validatePdfCandidate(path.join(realAttDir, base), realAttDir);
        if (direct) return direct;
      }
      const byId = findByAttachmentId(segment, doc.pdfFileName);
      if (byId) return byId;
    }
  }

  // (c) Fallback: direct filename in attachments/
  if (typeof doc.pdfFileName === "string" && doc.pdfFileName.trim()) {
    const base = path.basename(doc.pdfFileName.trim());
    if (base && base !== "." && base !== "..") {
      const direct = validatePdfCandidate(path.join(realAttDir, base), realAttDir);
      if (direct) return direct;
    }
  }

  return null;
}

async function generateThumbnailWithQlmanage(pdfPath: string, cacheDir: string, cachePath: string): Promise<string | null> {
  if (process.platform !== "darwin") {
    return null;
  }

  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "3pace-pdf-thumb-"));
  let stagedCacheTmp: string | null = null;
  try {
    await execFileAsync(
      "qlmanage",
      ["-t", "-s", THUMBNAIL_SIZE_PX, "-o", tmpDir, pdfPath],
      { timeout: QLMANAGE_TIMEOUT_MS },
    );

    const files = await fs.promises.readdir(tmpDir);
    const pngName = files.find((f) => f.toLowerCase().endsWith(".png"));
    if (!pngName) {
      return null;
    }

    const generatedPngPath = path.join(tmpDir, pngName);
    const pngStat = await fs.promises.stat(generatedPngPath);
    if (!pngStat.isFile() || pngStat.size <= 0) {
      return null;
    }

    await fs.promises.mkdir(cacheDir, { recursive: true });
    stagedCacheTmp = path.join(
      cacheDir,
      `${path.basename(cachePath)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`,
    );
    await fs.promises.copyFile(generatedPngPath, stagedCacheTmp);
    await fs.promises.rename(stagedCacheTmp, cachePath);
    stagedCacheTmp = null;
    return cachePath;
  } catch {
    return null;
  } finally {
    if (stagedCacheTmp) {
      await fs.promises.rm(stagedCacheTmp, { force: true }).catch(() => {});
    }
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function getOrGenerateDocPdfThumbnail(
  dataDir: string,
  doc: PdfThumbnailDocInput,
): Promise<string | null> {
  const pdfPath = resolveAttachmentPdfPath(dataDir, doc);
  if (!pdfPath) {
    return null;
  }

  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(pdfPath);
    if (!stat.isFile() || stat.size <= 0) {
      return null;
    }
  } catch {
    return null;
  }

  const safeDocId = (doc.id || "doc").replace(/[^a-zA-Z0-9_-]/g, "_") || "doc";
  const cacheDir = path.join(dataDir, "doc-thumbnails");
  const cachePath = path.join(cacheDir, `${safeDocId}-${Math.floor(stat.mtimeMs)}.png`);

  try {
    const cachedStat = await fs.promises.stat(cachePath);
    if (cachedStat.isFile() && cachedStat.size > 0) {
      return cachePath;
    }
  } catch {
    // cache miss
  }

  const existing = inflightByCacheKey.get(cachePath);
  if (existing) {
    return existing;
  }

  const task = withConcurrencyLimit(async () => {
    // Re-check cache after waiting in concurrency queue
    try {
      const cachedStat = await fs.promises.stat(cachePath);
      if (cachedStat.isFile() && cachedStat.size > 0) {
        return cachePath;
      }
    } catch {
      // continue to generate
    }
    return generateThumbnailWithQlmanage(pdfPath, cacheDir, cachePath);
  }).finally(() => {
    inflightByCacheKey.delete(cachePath);
  });

  inflightByCacheKey.set(cachePath, task);
  return task;
}
