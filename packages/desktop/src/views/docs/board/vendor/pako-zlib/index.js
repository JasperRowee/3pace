// SPDX-License-Identifier: MIT — 3pace replacement for `pako`, scoped to what @excalidraw/excalidraw calls
// (scene / library / clipboard encoding): deflate(string | bytes) → zlib bytes; inflate(bytes, { to: "string" }).
// Implemented on fflate's zlib (RFC 1950) encoder / decoder, byte-compatible with pako's default zlib format.
import { strFromU8, strToU8, unzlibSync, zlibSync } from "fflate";

function toBytes(data) {
  if (typeof data === "string") return strToU8(data);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new TypeError("pako shim: unsupported input");
}

function level(options) {
  const l = options && typeof options.level === "number" ? options.level : 6;
  return l >= 0 && l <= 9 ? l : 6;
}

export function deflate(data, options) {
  if (options && (options.raw || options.gzip)) throw new Error("pako shim: only zlib deflate is supported");
  return zlibSync(toBytes(data), { level: level(options) });
}

export function inflate(data, options) {
  if (options && options.raw) throw new Error("pako shim: only zlib inflate is supported");
  const out = unzlibSync(toBytes(data));
  return options && options.to === "string" ? strFromU8(out) : out;
}

export default { deflate, inflate };
