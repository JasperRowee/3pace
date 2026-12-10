"use strict";
/**
 * 3pace MIT replacement for `unzipper` (pnpm override `exceljs>unzipper`). ExcelJS only uses `Parse()` in its
 * streaming WorkbookReader: pipe a zip in, iterate entry streams with `path` / `type`, `autodrain()` the rest.
 *
 * The input is buffered and read through the central directory (sizes are reliable even with data descriptors),
 * stored (0) and deflate (8) entries are supported. Callers that accept untrusted files must bound the input and the
 * inflated size themselves (3pace prescans every upload before it reaches ExcelJS).
 */
const { Transform, PassThrough } = require("node:stream");
const zlib = require("node:zlib");

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

function findEocd(buf) {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  return -1;
}

/** Central directory entries of a zip buffer: { path, method, compressedSize, size, dataStart }. */
function listEntries(buf) {
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error("unzipper shim: not a zip file (no end of central directory)");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CEN_SIG) throw new Error("unzipper shim: corrupt central directory");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString(flags & 0x800 ? "utf8" : "latin1");
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LOC_SIG) throw new Error("unzipper shim: corrupt local header");
    const dataStart = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    out.push({ path: name, method, compressedSize, size, dataStart, encrypted: (flags & 1) === 1 });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function inflateEntry(buf, e) {
  if (e.encrypted) throw new Error(`unzipper shim: encrypted entry ${e.path}`);
  const raw = buf.subarray(e.dataStart, e.dataStart + e.compressedSize);
  if (e.method === 0) return Buffer.from(raw);
  if (e.method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: Math.max(e.size, 1) });
  throw new Error(`unzipper shim: unsupported compression method ${e.method} for ${e.path}`);
}

function makeEntry(e, data) {
  const entry = new PassThrough();
  entry.path = e.path;
  entry.type = e.path.endsWith("/") ? "Directory" : "File";
  entry.vars = { compressedSize: e.compressedSize, uncompressedSize: e.size };
  entry.autodrain = () => {
    entry.resume();
    return { promise: () => new Promise((resolve) => (entry.readableEnded ? resolve() : entry.once("end", resolve))) };
  };
  entry.buffer = () => Promise.resolve(data);
  entry.end(data);
  return entry;
}

class ParseStream extends Transform {
  constructor() {
    super({ readableObjectMode: true });
    this._chunks = [];
  }
  _transform(chunk, _enc, cb) {
    this._chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    cb();
  }
  _flush(cb) {
    try {
      const buf = Buffer.concat(this._chunks);
      this._chunks = [];
      for (const e of listEntries(buf)) this.push(makeEntry(e, inflateEntry(buf, e)));
      cb();
    } catch (err) {
      cb(err);
    }
  }
  promise() {
    return new Promise((resolve, reject) => {
      this.on("finish", resolve);
      this.on("error", reject);
    });
  }
}

function Parse() {
  return new ParseStream();
}

module.exports = { Parse, ParseStream, listEntries };
