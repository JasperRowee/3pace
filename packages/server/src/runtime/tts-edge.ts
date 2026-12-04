import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import type { TLSSocket } from "node:tls";
import type { TtsVoiceOption } from "@3pace/shared";

export const DEFAULT_CHINESE_TTS_VOICE = "zh-CN-XiaoxiaoNeural";
export const DEFAULT_ENGLISH_TTS_VOICE = "en-US-AriaNeural";
export const DEFAULT_JAPANESE_TTS_VOICE = "ja-JP-NanamiNeural";
export const DEFAULT_KOREAN_TTS_VOICE = "ko-KR-SunHiNeural";
export const MACOS_MANDARIN_VOICE_ID = "macos:Tingting";

export const TTS_VOICES: TtsVoiceOption[] = [
  {
    id: "zh-CN-XiaoxiaoNeural",
    name: "晓晓",
    lang: "zh-CN",
    gender: "female",
    provider: "edge",
    description: "温暖自然女声 · 推荐默认",
  },
  {
    id: "zh-CN-YunxiNeural",
    name: "云希",
    lang: "zh-CN",
    gender: "male",
    provider: "edge",
    description: "清澈自然男声",
  },
  {
    id: "zh-CN-XiaoyiNeural",
    name: "晓伊",
    lang: "zh-CN",
    gender: "female",
    provider: "edge",
    description: "活泼轻快女声",
  },
  {
    id: "zh-CN-YunjianNeural",
    name: "云健",
    lang: "zh-CN",
    gender: "male",
    provider: "edge",
    description: "沉稳播报男声",
  },
  {
    id: "en-US-AriaNeural",
    name: "Aria",
    lang: "en-US",
    gender: "female",
    provider: "edge",
    description: "自然英文女声",
  },
  {
    id: "en-US-GuyNeural",
    name: "Guy",
    lang: "en-US",
    gender: "male",
    provider: "edge",
    description: "自然英文男声",
  },
  {
    id: "zh-TW-HsiaoChenNeural",
    name: "曉臻",
    lang: "zh-TW",
    gender: "female",
    provider: "edge",
    description: "曉臻 · 繁體中文",
  },
  {
    id: "zh-HK-HiuMaanNeural",
    name: "曉曼",
    lang: "zh-HK",
    gender: "female",
    provider: "edge",
    description: "曉曼 · 粵語",
  },
  {
    id: "ja-JP-NanamiNeural",
    name: "Nanami",
    lang: "ja-JP",
    gender: "female",
    provider: "edge",
    description: "Nanami · 日本語",
  },
  {
    id: "ko-KR-SunHiNeural",
    name: "SunHi",
    lang: "ko-KR",
    gender: "female",
    provider: "edge",
    description: "SunHi · 한국어",
  },
  {
    id: "fr-FR-DeniseNeural",
    name: "Denise",
    lang: "fr-FR",
    gender: "female",
    provider: "edge",
    description: "Denise · Français",
  },
  {
    id: "de-DE-KatjaNeural",
    name: "Katja",
    lang: "de-DE",
    gender: "female",
    provider: "edge",
    description: "Katja · Deutsch",
  },
  {
    id: "es-ES-ElviraNeural",
    name: "Elvira",
    lang: "es-ES",
    gender: "female",
    provider: "edge",
    description: "Elvira · Español",
  },
  {
    id: MACOS_MANDARIN_VOICE_ID,
    name: "婷婷 (离线)",
    lang: "zh-CN",
    gender: "female",
    provider: "macos_say",
    description: "本机离线普通话",
  },
];

export interface SynthesizeTtsOptions {
  voice?: string;
  rate?: number;
}

export interface SynthesizeTtsResult {
  audioBuffer: Buffer;
  mimeType: string;
  voice: string;
  provider: "edge" | "macos_say";
}

// ---------------------------------------------------------------------------
// Microsoft Edge Neural TTS v2 DRM (Sec-MS-GEC) — pure Node / zero deps
// ---------------------------------------------------------------------------
const EDGE_HOST = "speech.platform.bing.com";
const EDGE_WS_PATH = "/consumer/speech/synthesize/readaloud/edge/v1";
const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const CHROMIUM_FULL_VERSION = "143.0.3650.75";
const CHROMIUM_MAJOR_VERSION = "143";
const SEC_MS_GEC_VERSION = `2-${CHROMIUM_FULL_VERSION}`;
const WIN_EPOCH_SEC = 11644473600;
const EDGE_TIMEOUT_MS = 14_000;
const MAX_TTS_CHARS = 2_000;
const MAX_CHUNK_CHARS = 520;
const LRU_CACHE_MAX = 24;

const SHA256_INITIAL = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
] as const;

const SHA256_STATE = [
  0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a,
  0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2,
] as const;

const SHA256_SCHEDULE = [
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba,
  0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6,
  0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33,
  0xd258b060, 0x72766564,
] as const;

const SHA256_ROUND_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const;

const SHA256_ADJUSTMENT = 0xc9dc06a7;
const SHA256_BLOCK_CONSTANTS = [
  ...SHA256_ROUND_CONSTANTS.slice(0, 14),
  SHA256_ADJUSTMENT,
  ...SHA256_ROUND_CONSTANTS.slice(15),
];
const SHA256_SIGMA0_ADJUSTMENT = 0x059c0b80;
const SHA256_SIGMA1_ADJUSTMENT = 0x000b92c0;

const CS64_COEFFICIENTS: ReadonlyArray<readonly [number, number]> = [
  [0xe82e91b1, 0xb32700d0],
  [0x44de24c6, 0x88dff51d],
  [0x3beb65bc, 0x29514038],
  [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5],
  [0x314ef5d5, 0x26e55f3c],
  [0xe92491b1, 0x607801c6],
  [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da],
  [0xda79fa60, 0x207cc464],
  [0xbed20560, 0x3c3c74f3],
  [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1],
  [0xcb49e3c6, 0xc5626167],
];

const CS64_FACTOR = 0x82893933;
const CS64_ADJUSTMENT0 = 0xf2f90b1a;
const CS64_ADJUSTMENT1 = 0x0b1a0000;

let clockSkewSeconds = 0;

function u32(v: number): number {
  return v >>> 0;
}

function mul32(a: number, b: number): number {
  return Math.imul(a, b) >>> 0;
}

function rotr32(v: number, n: number): number {
  return ((v >>> n) | (v << (32 - n))) >>> 0;
}

function rol16(v: number): number {
  return ((v << 16) | (v >>> 16)) >>> 0;
}

function sigma0(v: number): number {
  return (rotr32(v, 7) ^ rotr32(v, 18) ^ (v >>> 3)) >>> 0;
}

function sigma1(v: number): number {
  return (rotr32(v, 17) ^ rotr32(v, 19) ^ (v >>> 10)) >>> 0;
}

function expandSha256Schedule(words: number[], firstWord = 16): void {
  for (let i = firstWord; i < 64; i++) {
    const x = words[i - 2]!;
    const y = words[i - 15]!;
    words[i] = u32(sigma1(x) + words[i - 7]! + sigma0(y) + words[i - 16]!);
  }
}

function sha256Rounds(state: readonly number[], words: readonly number[], firstRound = 0): number[] {
  let [a, b, c, d, e, f, g, h] = state as [number, number, number, number, number, number, number, number];
  const constants = firstRound === 14 ? SHA256_BLOCK_CONSTANTS : SHA256_ROUND_CONSTANTS;
  for (let i = firstRound; i < 64; i++) {
    const s1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0;
    const ch = (g ^ (e & (f ^ g))) >>> 0;
    const t1 = u32(h + s1 + ch + constants[i]! + words[i]!);
    const s0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0;
    const maj = ((a & b) | (c & (a | b))) >>> 0;
    const t2 = u32(s0 + maj);
    h = g;
    g = f;
    f = e;
    e = u32(d + t1);
    d = c;
    c = b;
    b = a;
    a = u32(t1 + t2);
  }
  return [a, b, c, d, e, f, g, h];
}

function sha256Init(prefix7: Buffer): number[] {
  const words = new Array<number>(64).fill(0);
  words[14] = ((prefix7[0]! << 16) | (prefix7[1]! << 8) | prefix7[2]!) >>> 0;
  words[15] = prefix7.readUInt32BE(3);

  for (let i = 16; i < 30; i++) {
    let val: number = SHA256_SCHEDULE[i - 16]!;
    if (i - 2 >= 14) {
      const s1 = sigma1(words[i - 2]!);
      val = u32(val + (i === 16 ? (s1 ^ SHA256_SIGMA1_ADJUSTMENT) >>> 0 : s1));
    }
    if (i - 7 >= 14) {
      val = u32(val + words[i - 7]!);
    }
    if (i - 15 >= 14) {
      const s0 = sigma0(words[i - 15]!);
      val = u32(val + (i === 29 ? (s0 ^ SHA256_SIGMA0_ADJUSTMENT) >>> 0 : s0));
    }
    words[i] = val;
  }

  words[30] = u32(
    sigma1(words[28]!) +
      words[23]! +
      sigma0(words[15]!) +
      words[14]! +
      SHA256_ADJUSTMENT -
      SHA256_ROUND_CONSTANTS[14]!,
  );

  expandSha256Schedule(words, 31);
  const working = sha256Rounds(SHA256_STATE, words, 14);
  return SHA256_INITIAL.map((x, idx) => u32(x + working[idx]!));
}

function edgeTokenSha256Digest(data: Buffer): Buffer {
  const totalLen = 57 + data.length;
  const rest = data.subarray(7);
  const zeroPadLen = (((55 - totalLen) % 64) + 64) % 64;
  const padded = Buffer.alloc(rest.length + 1 + zeroPadLen + 8);
  rest.copy(padded, 0);
  padded[rest.length] = 0x80;
  padded.writeBigUInt64BE(BigInt(totalLen) * 8n, padded.length - 8);

  let state = sha256Init(data.subarray(0, 7));
  for (let offset = 0; offset < padded.length; offset += 64) {
    const words = new Array<number>(64);
    for (let j = 0; j < 16; j++) {
      words[j] = padded.readUInt32BE(offset + j * 4);
    }
    expandSha256Schedule(words, 16);
    const working = sha256Rounds(state, words, 0);
    state = state.map((x, idx) => u32(x + working[idx]!));
  }

  const out = Buffer.alloc(32);
  for (let i = 0; i < 8; i++) {
    out.writeUInt32BE(state[i]!, i * 4);
  }
  return out;
}

function wordsLe4Even(data: Buffer): number[] {
  const rem = data.length % 4;
  const padLen = rem === 0 ? 0 : 4 - rem;
  const padded = padLen === 0 ? data : Buffer.concat([data, Buffer.alloc(padLen)]);
  const words: number[] = [];
  for (let i = 0; i < padded.length; i += 4) {
    words.push(padded.readUInt32LE(i));
  }
  if (words.length % 2 === 1) words.push(0);
  return words;
}

function cs64Digest(data: Buffer, digest: Buffer): [number, number] {
  const keyA = (digest.readUInt32LE(0) | 1) >>> 0;
  const keyB = (digest.readUInt32LE(4) | 1) >>> 0;
  const factor0 = mul32(keyA, CS64_FACTOR);
  const factor1 = mul32(keyB, CS64_FACTOR);

  const terms: number[] = [];
  const offsets: number[] = [];
  for (let i = 0; i < CS64_COEFFICIENTS.length; i++) {
    const [coeff, off] = CS64_COEFFICIENTS[i]!;
    terms.push(mul32(coeff, i % 2 === 0 ? factor0 : factor1));
    offsets.push(off);
  }

  const prefixed = Buffer.concat([Buffer.from([0]), data]);
  const dataWords = wordsLe4Even(prefixed);
  for (let i = 0; i < dataWords.length; i++) {
    const word = dataWords[i]!;
    let term = mul32(word, i % 2 === 0 ? keyA : keyB);
    let offset = mul32(rol16(word), i % 2 === 0 ? 0xef0569fb : 0xc31713db);
    if (i === 0) {
      term = u32(term + mul32(CS64_ADJUSTMENT0, factor0));
      offset = u32(offset + CS64_ADJUSTMENT1);
    }
    terms.push(term);
    offsets.push(offset);
  }

  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;

  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i]!;
    const y = terms[i + 1]!;

    let t = rol16(u32(offsets[i]! + x));
    let q = mul32(t, 0x76f50f34);
    swapAcc = u32(swapAcc + u32(mul32(rol16(q), 0xc3efea97) + q));

    t = rol16(u32(offsets[i + 1]! + y));
    q = mul32(t, 0x1881ce3c);
    swapLast = u32(mul32(rol16(q), 0x35bd1ec9) + q);
    swapAcc = u32(swapAcc + swapLast);

    state = u32(mul32(state, keyA) + x);
    state = mul32(rol16(state), 0xcf98b111);
    state = mul32(rol16(state), 0x87085b9f);
    state = mul32(rol16(state), 0x12ceb96d);
    state = mul32(rol16(state), 0x257e1d83);
    acc = u32(acc + state);

    t = u32(mul32(state, keyB) + y);
    t = mul32(rol16(t), 0xa27416f5);
    t = mul32(rol16(t), 0xd38396ff);
    state = mul32(rol16(mul32(rol16(t), 0x7c932b89)), 0xbfa49f69);
    acc = u32(acc + state);
  }

  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0];
}

export function generateSecMsGecV2(unixTimestampSec?: number): string {
  const nowSec = typeof unixTimestampSec === "number" ? unixTimestampSec : Date.now() / 1000 + clockSkewSeconds;
  const roundedSec = BigInt(Math.floor((nowSec + WIN_EPOCH_SEC) / 300)) * 300n;
  const ticks100ns = roundedSec * 10_000_000n;
  const raw = Buffer.from(`${ticks100ns.toString()}${TRUSTED_CLIENT_TOKEN}`, "ascii");
  const digest = edgeTokenSha256Digest(raw);
  const [c0, c1] = cs64Digest(raw, digest);
  const cs64Buf = Buffer.alloc(8);
  cs64Buf.writeUInt32LE(c0, 0);
  cs64Buf.writeUInt32LE(c1, 4);
  return `${cs64Buf.toString("hex").toUpperCase()}-${digest.toString("hex").toUpperCase()}`;
}

// ---------------------------------------------------------------------------
// Text normalization & chunking
// ---------------------------------------------------------------------------

export function cleanTextForTts(raw: string): string {
  let s = raw
    // Strip fenced code blocks completely
    .replace(/```[\s\S]*?```/g, " ")
    // Strip markdown images
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    // Replace markdown links with link label
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    // Strip inline code backticks while keeping label
    .replace(/`([^`]+)`/g, "$1")
    // Strip raw URLs
    .replace(/https?:\/\/[^\s)>\]]+/g, " ")
    // Strip HTML tags
    .replace(/<[^>]+>/g, " ")
    // Strip heading / quote / list markers at line starts
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+\.\s+)/gm, "")
    // Strip markdown emphasis / strike / table pipes
    .replace(/[*_~|]+/g, " ")
    // Remove control chars incompatible with SSML
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, " ")
    // Collapse newlines to natural pause punctuation
    .replace(/\r?\n+/g, "。")
    .replace(/([。！？!?，,；;])\s*。+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  if (s.length > MAX_TTS_CHARS) {
    s = s.slice(0, MAX_TTS_CHARS).trim();
  }
  return s;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function splitIntoChunks(text: string, maxChars = MAX_CHUNK_CHARS): string[] {
  if (text.length <= maxChars) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxChars) {
    const window = remaining.slice(0, maxChars);
    let cut = -1;
    for (const sep of ["。", "！", "？", "\n", ".", "!", "?", "；", ";", "，", ","]) {
      const idx = window.lastIndexOf(sep);
      if (idx >= Math.floor(maxChars * 0.45)) {
        cut = idx + 1;
        break;
      }
    }
    if (cut < 0) {
      const spaceIdx = window.lastIndexOf(" ");
      cut = spaceIdx >= Math.floor(maxChars * 0.5) ? spaceIdx + 1 : maxChars;
    }
    const piece = remaining.slice(0, cut).trim();
    if (piece) chunks.push(piece);
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export function resolveVoice(text: string, requestedVoice?: string): { voice: string; isMacOs: boolean } {
  const trimmed = (requestedVoice ?? "").trim();
  if (trimmed === MACOS_MANDARIN_VOICE_ID || trimmed.startsWith("macos:")) {
    return { voice: MACOS_MANDARIN_VOICE_ID, isMacOs: true };
  }
  if (trimmed && trimmed !== "auto") {
    const known = TTS_VOICES.find((v) => v.id === trimmed);
    if (known) {
      return { voice: known.id, isMacOs: known.provider === "macos_say" };
    }
    // Allow valid Azure/Edge neural voice IDs
    if (/^[a-z]{2,3}-[A-Z]{2}(?:-[a-zA-Z]+)?-[A-Za-z]+Neural$/.test(trimmed)) {
      return { voice: trimmed, isMacOs: false };
    }
  }
  // Auto-detect Japanese (Hiragana / Katakana) before CJK because Japanese also uses Kanji
  if (/[\u3040-\u309f\u30a0-\u30ff]/.test(text)) {
    return { voice: DEFAULT_JAPANESE_TTS_VOICE, isMacOs: false };
  }
  // Auto-detect Korean (Hangul syllables & Jamo)
  if (/[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/.test(text)) {
    return { voice: DEFAULT_KOREAN_TTS_VOICE, isMacOs: false };
  }
  // Auto-detect Chinese (CJK Unified Ideographs)
  if (/[\u4e00-\u9fff]/.test(text)) {
    return { voice: DEFAULT_CHINESE_TTS_VOICE, isMacOs: false };
  }
  return {
    voice: DEFAULT_ENGLISH_TTS_VOICE,
    isMacOs: false,
  };
}

function formatEdgeRate(rate?: number): string {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return "+0%";
  const clamped = Math.max(0.5, Math.min(2.0, rate));
  const pct = Math.round((clamped - 1) * 100);
  return pct >= 0 ? `+${pct}%` : `${pct}%`;
}

function formatSayWpm(rate?: number): number {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return 190;
  const clamped = Math.max(0.5, Math.min(2.0, rate));
  return Math.max(95, Math.min(360, Math.round(190 * clamped)));
}

function voiceLangFromId(voiceId: string): string {
  const parts = voiceId.split("-");
  if (parts.length >= 2) return `${parts[0]}-${parts[1]}`;
  return "zh-CN";
}

// ---------------------------------------------------------------------------
// Minimal RFC 6455 WebSocket client over node:https for Edge Neural TTS
// ---------------------------------------------------------------------------

function buildMaskedWsFrame(opcode: number, payload: Buffer): Buffer {
  const maskKey = crypto.randomBytes(4);
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len <= 65535) headerLen = 4;
  else if (len > 65535) headerLen = 10;

  const frame = Buffer.allocUnsafe(headerLen + 4 + len);
  frame[0] = 0x80 | (opcode & 0x0f);
  let offset = 2;
  if (len < 126) {
    frame[1] = 0x80 | len;
  } else if (len <= 65535) {
    frame[1] = 0x80 | 126;
    frame.writeUInt16BE(len, 2);
    offset = 4;
  } else {
    frame[1] = 0x80 | 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
    offset = 10;
  }
  maskKey.copy(frame, offset);
  offset += 4;
  for (let i = 0; i < len; i++) {
    frame[offset + i] = payload[i]! ^ maskKey[i & 3]!;
  }
  return frame;
}

class EdgeHttpStatusError extends Error {
  statusCode: number;
  dateHeader?: string;
  constructor(statusCode: number, dateHeader?: string) {
    super(`Edge TTS handshake rejected with HTTP ${statusCode}`);
    this.statusCode = statusCode;
    this.dateHeader = dateHeader;
  }
}

function synthesizeEdgeChunkOnce(text: string, voice: string, rateStr: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const connId = crypto.randomUUID().replace(/-/g, "");
    const muid = crypto.randomBytes(16).toString("hex").toUpperCase();
    const gec = generateSecMsGecV2();
    const reqPath =
      `${EDGE_WS_PATH}?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}` +
      `&ConnectionId=${connId}` +
      `&Sec-MS-GEC=${gec}` +
      `&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`;

    const wsKey = crypto.randomBytes(16).toString("base64");
    const req = https.request({
      hostname: EDGE_HOST,
      port: 443,
      path: reqPath,
      method: "GET",
      headers: {
        Upgrade: "websocket",
        Connection: "Upgrade",
        "Sec-WebSocket-Key": wsKey,
        "Sec-WebSocket-Version": "13",
        Pragma: "no-cache",
        "Cache-Control": "no-cache",
        Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
        "User-Agent": `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR_VERSION}.0.0.0`,
        "Accept-Encoding": "gzip, deflate, br",
        "Accept-Language": "en-US,en;q=0.9",
        Cookie: `muid=${muid};`,
      },
    });

    let settled = false;
    let activeSocket: TLSSocket | null = null;
    const audioChunks: Buffer[] = [];
    let rxBuf: Buffer = Buffer.alloc(0);
    let fragOpcode = 0;
    let fragParts: Buffer[] = [];

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { activeSocket?.destroy(); } catch { /* ignore */ }
      try { req.destroy(); } catch { /* ignore */ }
      if (err) {
        reject(err);
      } else {
        const merged = Buffer.concat(audioChunks);
        if (merged.length === 0) {
          reject(new Error("Edge TTS returned empty audio"));
        } else {
          resolve(merged);
        }
      }
    };

    const timer = setTimeout(() => {
      finish(new Error(`Edge TTS timed out after ${EDGE_TIMEOUT_MS}ms`));
    }, EDGE_TIMEOUT_MS);
    timer.unref?.();

    const handleCompleteMessage = (opcode: number, payload: Buffer) => {
      if (opcode === 0x01) {
        const txt = payload.toString("utf8");
        if (txt.includes("Path:turn.end")) {
          finish();
        }
      } else if (opcode === 0x02) {
        if (payload.length >= 2) {
          const headerLen = payload.readUInt16BE(0);
          const headerEnd = 2 + headerLen;
          if (headerEnd <= payload.length) {
            const header = payload.subarray(2, headerEnd).toString("utf8");
            if (header.includes("Path:audio")) {
              const audioSlice = payload.subarray(headerEnd);
              if (audioSlice.length > 0) {
                audioChunks.push(Buffer.from(audioSlice));
              }
            }
          }
        }
      } else if (opcode === 0x09) {
        // Ping -> Pong
        try { activeSocket?.write(buildMaskedWsFrame(0x0a, payload)); } catch { /* ignore */ }
      } else if (opcode === 0x08) {
        // Close
        if (audioChunks.length > 0) finish();
        else finish(new Error("Edge TTS WebSocket closed before audio completed"));
      }
    };

    const drainFrames = () => {
      while (rxBuf.length >= 2) {
        const b0 = rxBuf[0]!;
        const b1 = rxBuf[1]!;
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let headerLen = 2;

        if (payloadLen === 126) {
          if (rxBuf.length < 4) return;
          payloadLen = rxBuf.readUInt16BE(2);
          headerLen = 4;
        } else if (payloadLen === 127) {
          if (rxBuf.length < 10) return;
          payloadLen = Number(rxBuf.readBigUInt64BE(2));
          headerLen = 10;
        }

        const maskLen = masked ? 4 : 0;
        const totalFrameLen = headerLen + maskLen + payloadLen;
        if (rxBuf.length < totalFrameLen) return;

        let payload = rxBuf.subarray(headerLen + maskLen, totalFrameLen);
        if (masked) {
          const maskKey = rxBuf.subarray(headerLen, headerLen + 4);
          const unmasked = Buffer.allocUnsafe(payloadLen);
          for (let i = 0; i < payloadLen; i++) {
            unmasked[i] = payload[i]! ^ maskKey[i & 3]!;
          }
          payload = unmasked;
        } else {
          payload = Buffer.from(payload);
        }

        rxBuf = rxBuf.subarray(totalFrameLen);

        if (opcode >= 0x08) {
          handleCompleteMessage(opcode, payload);
          if (settled) return;
          continue;
        }

        if (opcode !== 0x00) {
          if (fin) {
            handleCompleteMessage(opcode, payload);
          } else {
            fragOpcode = opcode;
            fragParts = [payload];
          }
        } else if (fragOpcode !== 0) {
          fragParts.push(payload);
          if (fin) {
            const full = Buffer.concat(fragParts);
            const op = fragOpcode;
            fragOpcode = 0;
            fragParts = [];
            handleCompleteMessage(op, full);
          }
        }

        if (settled) return;
      }
    };

    req.on("upgrade", (_res, socket, head) => {
      activeSocket = socket as TLSSocket;
      if (head && head.length > 0) {
        rxBuf = Buffer.concat([rxBuf, head]);
      }

      socket.on("data", (chunk: Buffer) => {
        rxBuf = rxBuf.length === 0 ? chunk : Buffer.concat([rxBuf, chunk]);
        drainFrames();
      });
      socket.on("error", (err) => finish(err));
      socket.on("close", () => {
        if (!settled) {
          if (audioChunks.length > 0) finish();
          else finish(new Error("Edge TTS socket closed unexpectedly"));
        }
      });

      const ts = new Date().toUTCString().replace("GMT", "GMT+0000 (Coordinated Universal Time)");
      const configMsg =
        `X-Timestamp:${ts}\r\n` +
        `Content-Type:application/json; charset=utf-8\r\n` +
        `Path:speech.config\r\n\r\n` +
        `{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n`;

      const reqId = crypto.randomUUID().replace(/-/g, "");
      const lang = voiceLangFromId(voice);
      const ssmlBody =
        `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${lang}'>` +
        `<voice name='${voice}'>` +
        `<prosody pitch='+0Hz' rate='${rateStr}' volume='+0%'>${escapeXml(text)}</prosody>` +
        `</voice></speak>`;
      const ssmlMsg =
        `X-RequestId:${reqId}\r\n` +
        `Content-Type:application/ssml+xml\r\n` +
        `X-Timestamp:${ts}Z\r\n` +
        `Path:ssml\r\n\r\n` +
        ssmlBody;

      socket.write(buildMaskedWsFrame(0x01, Buffer.from(configMsg, "utf8")));
      socket.write(buildMaskedWsFrame(0x01, Buffer.from(ssmlMsg, "utf8")));
      drainFrames();
    });

    req.on("response", (res) => {
      res.resume();
      const dateHeader = typeof res.headers.date === "string" ? res.headers.date : undefined;
      finish(new EdgeHttpStatusError(res.statusCode ?? 0, dateHeader));
    });

    req.on("error", (err) => finish(err));
    req.end();
  });
}

async function synthesizeEdgeChunkWithSkewRetry(text: string, voice: string, rateStr: string): Promise<Buffer> {
  try {
    return await synthesizeEdgeChunkOnce(text, voice, rateStr);
  } catch (err) {
    if (err instanceof EdgeHttpStatusError && err.statusCode === 403 && err.dateHeader) {
      const serverMs = Date.parse(err.dateHeader);
      if (Number.isFinite(serverMs)) {
        const clientMs = Date.now() + clockSkewSeconds * 1000;
        const deltaSec = (serverMs - clientMs) / 1000;
        if (Math.abs(deltaSec) >= 1) {
          clockSkewSeconds += deltaSec;
          return synthesizeEdgeChunkOnce(text, voice, rateStr);
        }
      }
    }
    throw err;
  }
}

async function synthesizeWithEdge(text: string, voice: string, rate?: number): Promise<SynthesizeTtsResult> {
  const rateStr = formatEdgeRate(rate);
  const chunks = splitIntoChunks(text, MAX_CHUNK_CHARS);
  const buffers: Buffer[] = [];
  for (const chunk of chunks) {
    buffers.push(await synthesizeEdgeChunkWithSkewRetry(chunk, voice, rateStr));
  }
  return {
    audioBuffer: Buffer.concat(buffers),
    mimeType: "audio/mpeg",
    voice,
    provider: "edge",
  };
}

// ---------------------------------------------------------------------------
// macOS offline fallback — strictly locked to Mandarin (Tingting), NEVER Cantonese
// ---------------------------------------------------------------------------

async function synthesizeWithMacOsSay(text: string, rate?: number): Promise<SynthesizeTtsResult> {
  if (process.platform !== "darwin") {
    throw new Error("macOS offline TTS fallback is only available on macOS");
  }

  const wpm = formatSayWpm(rate);
  const id = `${Date.now()}-${crypto.randomUUID()}`;
  const tmpTxt = path.join(os.tmpdir(), `3pace-tts-${id}.txt`);
  const tmpOut = path.join(os.tmpdir(), `3pace-tts-${id}.m4a`);

  try {
    fs.writeFileSync(tmpTxt, text, "utf8");

    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        "/usr/bin/say",
        ["-v", "Tingting", "-r", String(wpm), "-f", tmpTxt, "-o", tmpOut, "--data-format=aac"],
        { stdio: ["ignore", "ignore", "pipe"] },
      );
      let stderr = "";
      const timer = setTimeout(() => {
        try { child.kill("SIGTERM"); } catch { /* ignore */ }
        reject(new Error("macOS say timed out"));
      }, 30_000);
      timer.unref?.();

      child.stderr.on("data", (d: Buffer) => { stderr += d.toString("utf8"); });
      child.on("error", (err) => { clearTimeout(timer); reject(err); });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`macOS say failed (${code}): ${stderr.slice(0, 200)}`));
      });
    });

    const audioBuffer = fs.readFileSync(tmpOut);
    if (audioBuffer.length === 0) {
      throw new Error("macOS say generated an empty audio file");
    }
    return {
      audioBuffer,
      mimeType: "audio/mp4",
      voice: MACOS_MANDARIN_VOICE_ID,
      provider: "macos_say",
    };
  } finally {
    try { if (fs.existsSync(tmpTxt)) fs.unlinkSync(tmpTxt); } catch { /* ignore */ }
    try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// Small in-memory LRU cache (24 entries)
// ---------------------------------------------------------------------------

const ttsCache = new Map<string, SynthesizeTtsResult>();

function cacheGet(key: string): SynthesizeTtsResult | undefined {
  const hit = ttsCache.get(key);
  if (!hit) return undefined;
  ttsCache.delete(key);
  ttsCache.set(key, hit);
  return hit;
}

function cacheSet(key: string, value: SynthesizeTtsResult): void {
  if (ttsCache.has(key)) ttsCache.delete(key);
  ttsCache.set(key, value);
  while (ttsCache.size > LRU_CACHE_MAX) {
    const oldest = ttsCache.keys().next().value;
    if (oldest !== undefined) ttsCache.delete(oldest);
    else break;
  }
}

export async function synthesizeEdgeTts(
  text: string,
  opts?: SynthesizeTtsOptions,
): Promise<SynthesizeTtsResult> {
  const cleaned = cleanTextForTts(text);
  if (!cleaned) {
    throw new Error("朗读内容为空");
  }

  const { voice, isMacOs } = resolveVoice(cleaned, opts?.voice);
  const rateNorm = typeof opts?.rate === "number" && Number.isFinite(opts.rate)
    ? Math.max(0.5, Math.min(2.0, Number(opts.rate.toFixed(2))))
    : 1;

  const cacheKey = `${voice}|${rateNorm}|${cleaned}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  if (isMacOs) {
    const res = await synthesizeWithMacOsSay(cleaned, rateNorm);
    cacheSet(cacheKey, res);
    return res;
  }

  try {
    const res = await synthesizeWithEdge(cleaned, voice, rateNorm);
    cacheSet(cacheKey, res);
    return res;
  } catch (edgeErr) {
    if (process.platform === "darwin") {
      const fallback = await synthesizeWithMacOsSay(cleaned, rateNorm);
      // Do not cache fallback under the Edge voice key so Edge recovers automatically when online
      return fallback;
    }
    throw edgeErr;
  }
}
