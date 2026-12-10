// SPDX-License-Identifier: MIT — 3pace replacement for `pako`, scoped to what jszip/lib/flate.js calls:
//   new pako.Deflate({ raw: true, level }) / new pako.Inflate({ raw: true }); .onData = fn; .push(chunk, final)
// Implemented on fflate's streaming raw Deflate / Inflate.
"use strict";
var fflate = require("fflate");

function toBytes(chunk) {
  return chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk || []);
}

function assertRaw(options) {
  if (options && options.raw === false) throw new Error("pako shim: only raw deflate / inflate is supported");
}

function Stream(makeImpl) {
  var self = this;
  this.onData = function () {};
  this.ended = false;
  this._impl = makeImpl(function (data) {
    if (data && data.length) self.onData(data);
  });
}
Stream.prototype.push = function (chunk, final) {
  if (this.ended) throw new Error("pako shim: push after end");
  var last = final === true || final === 4; // pako Z_FINISH = 4
  this._impl.push(toBytes(chunk), last);
  if (last) this.ended = true;
  return true;
};

function Deflate(options) {
  assertRaw(options);
  var level = options && typeof options.level === "number" && options.level >= 0 && options.level <= 9 ? options.level : 6;
  Stream.call(this, function (ondata) {
    return new fflate.Deflate({ level: level }, ondata);
  });
}
Deflate.prototype = Object.create(Stream.prototype);

function Inflate(options) {
  assertRaw(options);
  Stream.call(this, function (ondata) {
    return new fflate.Inflate(ondata);
  });
}
Inflate.prototype = Object.create(Stream.prototype);

module.exports = { Deflate: Deflate, Inflate: Inflate };
