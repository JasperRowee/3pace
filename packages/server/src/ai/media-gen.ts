import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AiEngineId } from "@3pace/shared";
import { loadVaultKeys } from "../runtime/settings-store.ts";
import { loadStoredEngines, resolveApiCredentials } from "./engines.ts";

export type MediaProviderId =
  | "openai"
  | "gemini"
  | "grok"
  | "doubao"
  | "qwen"
  | "minimax"
  | "glm"
  | "hunyuan"
  | "fal"
  | "replicate"
  | "bfl"
  | "kling";

export interface MediaCapabilityItem {
  provider: MediaProviderId;
  kind: "image" | "video";
  model: string;
  label: string;
  available: boolean;
  source: "engine" | "vault" | "env" | null;
}

export interface MediaCapabilitiesReport {
  hasImageGen: boolean;
  hasVideoGen: boolean;
  imageModels: MediaCapabilityItem[];
  videoModels: MediaCapabilityItem[];
  unlockedProviders: MediaProviderId[];
}

export interface GenerateImageInput {
  prompt: string;
  provider?: string;
  model?: string;
  size?: string;
}

export interface GenerateVideoInput {
  prompt: string;
  provider?: string;
  model?: string;
  durationSec?: number;
}

export interface GenerateMediaResult {
  ok: boolean;
  localPath?: string;
  url?: string;
  mimeType?: string;
  provider?: string;
  model?: string;
  error?: string;
}

interface ResolvedProviderKey {
  apiKey: string;
  baseUrl?: string;
  source: "engine" | "vault" | "env";
}

const DEFAULT_HTTP_TIMEOUT_MS = 60_000;
const VIDEO_POLL_MAX_ATTEMPTS = 24;
const VIDEO_POLL_INTERVAL_MS = 3_000;

function resolveVaultOrEnvKey(dataDir: string, envNames: string[]): { apiKey: string; source: "vault" | "env" } | null {
  const vault = loadVaultKeys(dataDir);
  for (const name of envNames) {
    const found = vault.find((k) => k.name.trim().toUpperCase() === name.toUpperCase() && k.value.trim().length > 0);
    if (found) return { apiKey: found.value.trim(), source: "vault" };
  }
  for (const name of envNames) {
    const val = process.env[name]?.trim();
    if (val) return { apiKey: val, source: "env" };
  }
  return null;
}

function resolveEngineKeyForMedia(dataDir: string, engine: AiEngineId): ResolvedProviderKey | null {
  if (engine === "gemini") {
    const stored = loadStoredEngines(dataDir);
    const savedKey = stored.engines.gemini?.apiKey?.trim();
    if (savedKey) {
      return {
        apiKey: savedKey,
        baseUrl: (stored.engines.gemini?.baseUrl || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, ""),
        source: "engine",
      };
    }
    const vaultHit = resolveVaultOrEnvKey(dataDir, ["GEMINI_API_KEY", "GOOGLE_API_KEY"]);
    if (vaultHit) {
      return {
        apiKey: vaultHit.apiKey,
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        source: vaultHit.source,
      };
    }
    return null;
  }

  const stored = loadStoredEngines(dataDir);
  const directSaved = stored.engines[engine]?.apiKey?.trim();
  const creds = resolveApiCredentials(dataDir, engine);
  if (!creds) return null;
  return {
    apiKey: creds.apiKey,
    baseUrl: creds.baseUrl,
    source: directSaved ? "engine" : "env",
  };
}

function resolveProviderCredentials(dataDir: string, provider: MediaProviderId): ResolvedProviderKey | null {
  switch (provider) {
    case "openai":
      return resolveEngineKeyForMedia(dataDir, "openai");
    case "gemini":
      return resolveEngineKeyForMedia(dataDir, "gemini");
    case "grok":
      return resolveEngineKeyForMedia(dataDir, "grok");
    case "doubao":
      return resolveEngineKeyForMedia(dataDir, "doubao");
    case "qwen":
      return resolveEngineKeyForMedia(dataDir, "qwen");
    case "minimax":
      return resolveEngineKeyForMedia(dataDir, "minimax");
    case "glm":
      return resolveEngineKeyForMedia(dataDir, "glm");
    case "hunyuan":
      return resolveEngineKeyForMedia(dataDir, "hunyuan");
    case "fal": {
      const hit = resolveVaultOrEnvKey(dataDir, ["FAL_API_KEY", "FAL_KEY"]);
      return hit ? { apiKey: hit.apiKey, baseUrl: "https://fal.run", source: hit.source } : null;
    }
    case "replicate": {
      const hit = resolveVaultOrEnvKey(dataDir, ["REPLICATE_API_TOKEN"]);
      return hit ? { apiKey: hit.apiKey, baseUrl: "https://api.replicate.com/v1", source: hit.source } : null;
    }
    case "bfl": {
      const hit = resolveVaultOrEnvKey(dataDir, ["BFL_API_KEY"]);
      return hit ? { apiKey: hit.apiKey, baseUrl: "https://api.bfl.ai/v1", source: hit.source } : null;
    }
    case "kling": {
      const hit = resolveVaultOrEnvKey(dataDir, ["KLING_API_KEY"]);
      return hit ? { apiKey: hit.apiKey, baseUrl: "https://api.klingai.com/v1", source: hit.source } : null;
    }
  }
}

const IMAGE_CATALOG: ReadonlyArray<{ provider: MediaProviderId; model: string; label: string }> = [
  { provider: "openai", model: "gpt-image-1", label: "OpenAI GPT Image 1" },
  { provider: "gemini", model: "gemini-2.5-flash-image", label: "Google Gemini Image" },
  { provider: "grok", model: "grok-2-image", label: "xAI Grok 2 Image" },
  { provider: "doubao", model: "doubao-seedream-3-0-t2i", label: "豆包 Seedream 3.0" },
  { provider: "glm", model: "cogview-4", label: "智谱 CogView-4" },
  { provider: "qwen", model: "wanx2.1-t2i-turbo", label: "通义万相 Wanx 2.1" },
  { provider: "hunyuan", model: "hunyuan-image", label: "腾讯混元生图" },
  { provider: "minimax", model: "image-01", label: "MiniMax Image-01" },
  { provider: "bfl", model: "flux-pro-1.1", label: "BFL FLUX Pro 1.1" },
  { provider: "fal", model: "fal-ai/flux/schnell", label: "Fal.ai FLUX Schnell" },
  { provider: "replicate", model: "black-forest-labs/flux-schnell", label: "Replicate FLUX Schnell" },
];

const VIDEO_CATALOG: ReadonlyArray<{ provider: MediaProviderId; model: string; label: string }> = [
  { provider: "openai", model: "sora-2", label: "OpenAI Sora 2" },
  { provider: "gemini", model: "veo-2.0-generate-001", label: "Google Veo 2" },
  { provider: "doubao", model: "doubao-seedance-1-0-pro", label: "豆包 Seedance Pro" },
  { provider: "minimax", model: "MiniMax-Hailuo-02", label: "MiniMax 海螺 Hailuo" },
  { provider: "glm", model: "cogvideox-3", label: "智谱 CogVideoX-3" },
  { provider: "fal", model: "fal-ai/kling-video/v2/master/text-to-video", label: "Fal.ai Kling Video" },
  { provider: "kling", model: "kling-v2-master", label: "可灵 Kling Video" },
  { provider: "replicate", model: "minimax/video-01", label: "Replicate Video-01" },
];

export function listAvailableMediaCapabilities(dataDir: string): MediaCapabilitiesReport {
  const keyCache = new Map<MediaProviderId, ResolvedProviderKey | null>();
  const getKey = (p: MediaProviderId) => {
    if (!keyCache.has(p)) keyCache.set(p, resolveProviderCredentials(dataDir, p));
    return keyCache.get(p)!;
  };

  const imageModels: MediaCapabilityItem[] = IMAGE_CATALOG.map((item) => {
    const resolved = getKey(item.provider);
    return {
      provider: item.provider,
      kind: "image",
      model: item.model,
      label: item.label,
      available: Boolean(resolved),
      source: resolved?.source ?? null,
    };
  });

  const videoModels: MediaCapabilityItem[] = VIDEO_CATALOG.map((item) => {
    const resolved = getKey(item.provider);
    return {
      provider: item.provider,
      kind: "video",
      model: item.model,
      label: item.label,
      available: Boolean(resolved),
      source: resolved?.source ?? null,
    };
  });

  const unlockedSet = new Set<MediaProviderId>();
  for (const item of [...imageModels, ...videoModels]) {
    if (item.available) unlockedSet.add(item.provider);
  }

  return {
    hasImageGen: imageModels.some((m) => m.available),
    hasVideoGen: videoModels.some((m) => m.available),
    imageModels,
    videoModels,
    unlockedProviders: Array.from(unlockedSet),
  };
}

function normalizeProvider(raw?: string | null): MediaProviderId | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (s === "openai" || s === "gpt" || s === "sora") return "openai";
  if (s === "gemini" || s === "google" || s === "imagen" || s === "veo") return "gemini";
  if (s === "grok" || s === "xai") return "grok";
  if (s === "doubao" || s === "bytedance" || s === "seedream" || s === "seedance") return "doubao";
  if (s === "qwen" || s === "alibaba" || s === "wanx") return "qwen";
  if (s === "minimax" || s === "hailuo") return "minimax";
  if (s === "glm" || s === "zhipu" || s === "cogview" || s === "cogvideox") return "glm";
  if (s === "hunyuan" || s === "tencent") return "hunyuan";
  if (s === "fal" || s === "fal.ai") return "fal";
  if (s === "replicate") return "replicate";
  if (s === "bfl" || s === "flux") return "bfl";
  if (s === "kling") return "kling";
  return null;
}

function extFromMime(mimeType: string, fallbackExt: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes("jpeg") || lower.includes("jpg")) return ".jpg";
  if (lower.includes("webp")) return ".webp";
  if (lower.includes("png")) return ".png";
  if (lower.includes("mp4")) return ".mp4";
  if (lower.includes("webm")) return ".webm";
  return fallbackExt;
}

function saveGeneratedMediaBuffer(
  dataDir: string,
  buf: Buffer,
  mimeType: string,
  fallbackExt: ".png" | ".mp4",
): { localPath: string; url: string; mimeType: string } {
  const attDir = path.join(path.resolve(dataDir), "attachments");
  fs.mkdirSync(attDir, { recursive: true });
  const id = crypto.randomBytes(6).toString("hex");
  const ext = extFromMime(mimeType, fallbackExt);
  const filename = `gen_${id}${ext}`;
  const localPath = path.join(attDir, filename);
  fs.writeFileSync(localPath, buf);
  return {
    localPath,
    url: `/api/files/raw?path=${encodeURIComponent(localPath)}`,
    mimeType,
  };
}

async function downloadBinary(
  url: string,
  fallbackMime: string,
  headers?: Record<string, string>,
): Promise<{ buffer: Buffer; mimeType: string }> {
  const res = await fetch(url, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`下载生成媒体失败 (HTTP ${res.status})`);
  }
  const contentType = res.headers.get("content-type")?.split(";")[0]?.trim() || fallbackMime;
  const arr = await res.arrayBuffer();
  return { buffer: Buffer.from(arr), mimeType: contentType };
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callOpenAiCompatImageApi(
  creds: ResolvedProviderKey,
  model: string,
  prompt: string,
  size?: string,
  provider?: MediaProviderId,
): Promise<{ buffer: Buffer; mimeType: string }> {
  const baseUrl = (creds.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  const body: Record<string, unknown> = {
    model,
    prompt,
    n: 1,
    ...(size ? { size } : {}),
  };
  if (provider === "grok") {
    body.response_format = "b64_json";
  }
  const res = await fetch(`${baseUrl}/images/generations`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${creds.apiKey}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
  });
  if (!res.ok) {
    const errText = (await res.text().catch(() => "")).slice(0, 240);
    throw new Error(`生图接口返回 HTTP ${res.status}${errText ? `: ${errText}` : ""}`);
  }
  const json = (await res.json()) as {
    data?: Array<{ b64_json?: string; url?: string }>;
  };
  const first = json.data?.[0];
  if (first?.b64_json) {
    return { buffer: Buffer.from(first.b64_json, "base64"), mimeType: "image/png" };
  }
  if (first?.url) {
    return downloadBinary(first.url, "image/png");
  }
  throw new Error("生图接口未返回有效图片数据");
}

async function callGeminiImageApi(
  creds: ResolvedProviderKey,
  model: string,
  prompt: string,
): Promise<{ buffer: Buffer; mimeType: string }> {
  const baseUrl = (creds.baseUrl || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
  const isImagen = model.toLowerCase().startsWith("imagen");
  if (isImagen) {
    const res = await fetch(`${baseUrl}/models/${encodeURIComponent(model)}:predict?key=${encodeURIComponent(creds.apiKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        instances: [{ prompt }],
        parameters: { sampleCount: 1 },
      }),
      signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
    });
    if (!res.ok) {
      const errText = (await res.text().catch(() => "")).slice(0, 240);
      throw new Error(`Google Imagen HTTP ${res.status}${errText ? `: ${errText}` : ""}`);
    }
    const json = (await res.json()) as {
      predictions?: Array<{ bytesBase64Encoded?: string; mimeType?: string }>;
    };
    const pred = json.predictions?.[0];
    if (!pred?.bytesBase64Encoded) throw new Error("Google Imagen 未返回图片字节");
    return {
      buffer: Buffer.from(pred.bytesBase64Encoded, "base64"),
      mimeType: pred.mimeType || "image/png",
    };
  }

  const res = await fetch(
    `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(creds.apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ["IMAGE", "TEXT"] },
      }),
      signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
    },
  );
  if (!res.ok) {
    const errText = (await res.text().catch(() => "")).slice(0, 240);
    throw new Error(`Google Gemini Image HTTP ${res.status}${errText ? `: ${errText}` : ""}`);
  }
  const json = (await res.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{ inlineData?: { data?: string; mimeType?: string } }>;
      };
    }>;
  };
  for (const cand of json.candidates ?? []) {
    for (const part of cand.content?.parts ?? []) {
      if (part.inlineData?.data) {
        return {
          buffer: Buffer.from(part.inlineData.data, "base64"),
          mimeType: part.inlineData.mimeType || "image/png",
        };
      }
    }
  }
  throw new Error("Google Gemini Image 未返回图片内容");
}

async function callFalImageApi(
  creds: ResolvedProviderKey,
  model: string,
  prompt: string,
): Promise<{ buffer: Buffer; mimeType: string }> {
  const res = await fetch(`https://fal.run/${model}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Key ${creds.apiKey}`,
    },
    body: JSON.stringify({ prompt }),
    signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Fal.ai Image HTTP ${res.status}`);
  const json = (await res.json()) as { images?: Array<{ url?: string; content_type?: string }> };
  const imgUrl = json.images?.[0]?.url;
  if (!imgUrl) throw new Error("Fal.ai 未返回图片 URL");
  return downloadBinary(imgUrl, json.images?.[0]?.content_type || "image/png");
}

async function callBflImageApi(
  creds: ResolvedProviderKey,
  model: string,
  prompt: string,
): Promise<{ buffer: Buffer; mimeType: string }> {
  const res = await fetch(`https://api.bfl.ai/v1/${model}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-key": creds.apiKey,
    },
    body: JSON.stringify({ prompt }),
    signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`BFL Image HTTP ${res.status}`);
  const initJson = (await res.json()) as { polling_url?: string; id?: string };
  const pollUrl = initJson.polling_url || (initJson.id ? `https://api.bfl.ai/v1/get_result?id=${encodeURIComponent(initJson.id)}` : "");
  if (!pollUrl) throw new Error("BFL 未返回轮询地址");
  for (let i = 0; i < 20; i++) {
    await sleepMs(1_500);
    const pollRes = await fetch(pollUrl, {
      headers: { "x-key": creds.apiKey },
      signal: AbortSignal.timeout(15_000),
    });
    if (!pollRes.ok) continue;
    const pollJson = (await pollRes.json()) as { status?: string; result?: { sample?: string } };
    if (pollJson.status === "Ready" && pollJson.result?.sample) {
      return downloadBinary(pollJson.result.sample, "image/png");
    }
    if (pollJson.status === "Error" || pollJson.status === "Failed") {
      throw new Error(`BFL 生图任务失败 (${pollJson.status})`);
    }
  }
  throw new Error("BFL 生图轮询超时");
}

async function callReplicateMediaApi(
  creds: ResolvedProviderKey,
  model: string,
  inputPayload: Record<string, unknown>,
  fallbackMime: string,
): Promise<{ buffer: Buffer; mimeType: string }> {
  const res = await fetch(`https://api.replicate.com/v1/models/${model}/predictions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${creds.apiKey}`,
      Prefer: "wait=60",
    },
    body: JSON.stringify({ input: inputPayload }),
    signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Replicate HTTP ${res.status}`);
  const json = (await res.json()) as { output?: string | string[] };
  const mediaUrl = Array.isArray(json.output) ? json.output[0] : json.output;
  if (!mediaUrl || typeof mediaUrl !== "string") {
    throw new Error("Replicate 未返回媒体 URL");
  }
  return downloadBinary(mediaUrl, fallbackMime);
}

export async function generateImage(
  dataDir: string,
  input: GenerateImageInput,
): Promise<GenerateMediaResult> {
  const prompt = String(input.prompt ?? "").trim();
  if (!prompt) {
    return { ok: false, error: "请提供图片生成提示词 (prompt)。" };
  }

  const caps = listAvailableMediaCapabilities(dataDir);
  const requestedProvider = normalizeProvider(input.provider);
  const chosenEntry = requestedProvider
    ? caps.imageModels.find((m) => m.provider === requestedProvider && m.available)
    : caps.imageModels.find((m) => m.available);

  if (!chosenEntry) {
    return {
      ok: false,
      error: requestedProvider
        ? `未配置 ${requestedProvider} 的 API Key，无法使用该生图渠道。`
        : "未配置支持生图的 API Key（可在「设置 → AI 引擎账号」绑定 OpenAI / Gemini / Grok / 豆包 / GLM / Qwen / 混元，或在密钥保险箱添加 FAL_API_KEY / BFL_API_KEY / REPLICATE_API_TOKEN）。",
    };
  }

  const creds = resolveProviderCredentials(dataDir, chosenEntry.provider);
  if (!creds) {
    return { ok: false, error: `无法读取 ${chosenEntry.provider} 的 API 凭据。` };
  }

  const model = (input.model && input.model.trim()) || chosenEntry.model;
  try {
    let generated: { buffer: Buffer; mimeType: string };
    if (chosenEntry.provider === "gemini") {
      generated = await callGeminiImageApi(creds, model, prompt);
    } else if (chosenEntry.provider === "fal") {
      generated = await callFalImageApi(creds, model, prompt);
    } else if (chosenEntry.provider === "bfl") {
      generated = await callBflImageApi(creds, model, prompt);
    } else if (chosenEntry.provider === "replicate") {
      generated = await callReplicateMediaApi(creds, model, { prompt }, "image/png");
    } else {
      generated = await callOpenAiCompatImageApi(creds, model, prompt, input.size, chosenEntry.provider);
    }

    const saved = saveGeneratedMediaBuffer(dataDir, generated.buffer, generated.mimeType, ".png");
    return {
      ok: true,
      localPath: saved.localPath,
      url: saved.url,
      mimeType: saved.mimeType,
      provider: chosenEntry.provider,
      model,
    };
  } catch (err) {
    return {
      ok: false,
      provider: chosenEntry.provider,
      model,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function pollForVideoUrl(
  pollFn: () => Promise<{ done: boolean; videoUrl?: string; error?: string }>,
): Promise<string> {
  for (let i = 0; i < VIDEO_POLL_MAX_ATTEMPTS; i++) {
    const state = await pollFn();
    if (state.error) throw new Error(state.error);
    if (state.done && state.videoUrl) return state.videoUrl;
    await sleepMs(VIDEO_POLL_INTERVAL_MS);
  }
  throw new Error("视频生成任务轮询超时，请稍后重试。");
}

async function callVideoProviderApi(
  provider: MediaProviderId,
  creds: ResolvedProviderKey,
  model: string,
  prompt: string,
  durationSec?: number,
): Promise<{ buffer: Buffer; mimeType: string }> {
  const duration = typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0
    ? Math.max(2, Math.min(20, Math.round(durationSec)))
    : 5;

  if (provider === "fal") {
    const res = await fetch(`https://fal.run/${model}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Key ${creds.apiKey}`,
      },
      body: JSON.stringify({ prompt, duration: String(duration) }),
      signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Fal.ai Video HTTP ${res.status}`);
    const json = (await res.json()) as { video?: { url?: string } };
    const url = json.video?.url;
    if (!url) throw new Error("Fal.ai 未返回视频 URL");
    return downloadBinary(url, "video/mp4");
  }

  if (provider === "replicate") {
    return callReplicateMediaApi(creds, model, { prompt }, "video/mp4");
  }

  if (provider === "openai") {
    const baseUrl = (creds.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
    const res = await fetch(`${baseUrl}/videos`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${creds.apiKey}`,
      },
      body: JSON.stringify({ model, prompt, seconds: String(duration) }),
      signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
    });
    if (!res.ok) {
      const txt = (await res.text().catch(() => "")).slice(0, 200);
      throw new Error(`OpenAI Sora HTTP ${res.status}${txt ? `: ${txt}` : ""}`);
    }
    const job = (await res.json()) as { id?: string; url?: string; video_url?: string };
    if (job.url || job.video_url) {
      return downloadBinary((job.url || job.video_url)!, "video/mp4");
    }
    if (!job.id) throw new Error("OpenAI Sora 未返回任务 ID");
    const videoUrl = await pollForVideoUrl(async () => {
      const pRes = await fetch(`${baseUrl}/videos/${encodeURIComponent(job.id!)}`, {
        headers: { Authorization: `Bearer ${creds.apiKey}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!pRes.ok) return { done: false };
      const pJson = (await pRes.json()) as { status?: string; url?: string; video_url?: string; error?: { message?: string } };
      if (pJson.status === "failed") return { done: true, error: pJson.error?.message || "Sora 视频生成失败" };
      if (pJson.status === "completed") {
        return {
          done: true,
          videoUrl: pJson.url || pJson.video_url || `${baseUrl}/videos/${encodeURIComponent(job.id!)}/content`,
        };
      }
      return { done: false };
    });
    return downloadBinary(videoUrl, "video/mp4", { Authorization: `Bearer ${creds.apiKey}` });
  }

  if (provider === "gemini") {
    const baseUrl = (creds.baseUrl || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");
    const res = await fetch(
      `${baseUrl}/models/${encodeURIComponent(model)}:predictLongRunning?key=${encodeURIComponent(creds.apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instances: [{ prompt }],
          parameters: { durationSeconds: duration },
        }),
        signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
      },
    );
    if (!res.ok) {
      const txt = (await res.text().catch(() => "")).slice(0, 200);
      throw new Error(`Google Veo HTTP ${res.status}${txt ? `: ${txt}` : ""}`);
    }
    const op = (await res.json()) as { name?: string };
    if (!op.name) throw new Error("Google Veo 未返回长任务操作名");
    const videoUrl = await pollForVideoUrl(async () => {
      const pRes = await fetch(`${baseUrl}/${op.name}?key=${encodeURIComponent(creds.apiKey)}`, {
        signal: AbortSignal.timeout(15_000),
      });
      if (!pRes.ok) return { done: false };
      const pJson = (await pRes.json()) as {
        done?: boolean;
        error?: { message?: string };
        response?: { generateVideoResponse?: { generatedSamples?: Array<{ video?: { uri?: string } }> } };
      };
      if (pJson.error) return { done: true, error: pJson.error.message || "Google Veo 视频生成失败" };
      const uri = pJson.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri;
      if (pJson.done && uri) return { done: true, videoUrl: uri };
      return { done: false };
    });
    const authUrl = videoUrl.includes("key=") ? videoUrl : `${videoUrl}${videoUrl.includes("?") ? "&" : "?"}key=${encodeURIComponent(creds.apiKey)}`;
    return downloadBinary(authUrl, "video/mp4");
  }

  if (provider === "doubao") {
    const baseUrl = (creds.baseUrl || "https://ark.cn-beijing.volces.com/api/v3").replace(/\/+$/, "");
    const res = await fetch(`${baseUrl}/contents/generations/tasks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${creds.apiKey}`,
      },
      body: JSON.stringify({
        model,
        content: [{ type: "text", text: `${prompt} --dur ${duration}` }],
      }),
      signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`豆包 Seedance HTTP ${res.status}`);
    const job = (await res.json()) as { id?: string };
    if (!job.id) throw new Error("豆包 Seedance 未返回任务 ID");
    const videoUrl = await pollForVideoUrl(async () => {
      const pRes = await fetch(`${baseUrl}/contents/generations/tasks/${encodeURIComponent(job.id!)}`, {
        headers: { Authorization: `Bearer ${creds.apiKey}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!pRes.ok) return { done: false };
      const pJson = (await pRes.json()) as { status?: string; content?: { video_url?: string }; error?: { message?: string } };
      if (pJson.status === "failed") return { done: true, error: pJson.error?.message || "Seedance 生成失败" };
      if (pJson.status === "succeeded" && pJson.content?.video_url) {
        return { done: true, videoUrl: pJson.content.video_url };
      }
      return { done: false };
    });
    return downloadBinary(videoUrl, "video/mp4");
  }

  if (provider === "minimax") {
    const baseUrl = (creds.baseUrl || "https://api.minimax.chat/v1").replace(/\/+$/, "");
    const res = await fetch(`${baseUrl}/video_generation`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${creds.apiKey}`,
      },
      body: JSON.stringify({ model, prompt, duration }),
      signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`MiniMax Hailuo HTTP ${res.status}`);
    const job = (await res.json()) as { task_id?: string };
    if (!job.task_id) throw new Error("MiniMax Hailuo 未返回 task_id");
    const videoUrl = await pollForVideoUrl(async () => {
      const pRes = await fetch(`${baseUrl}/query/video_generation?task_id=${encodeURIComponent(job.task_id!)}`, {
        headers: { Authorization: `Bearer ${creds.apiKey}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!pRes.ok) return { done: false };
      const pJson = (await pRes.json()) as { status?: string; file_id?: string; video_url?: string };
      if (pJson.status === "Fail") return { done: true, error: "MiniMax Hailuo 视频生成失败" };
      if (pJson.status === "Success") {
        if (pJson.video_url) return { done: true, videoUrl: pJson.video_url };
        if (pJson.file_id) {
          const fRes = await fetch(`${baseUrl}/files/retrieve?file_id=${encodeURIComponent(pJson.file_id)}`, {
            headers: { Authorization: `Bearer ${creds.apiKey}` },
            signal: AbortSignal.timeout(15_000),
          });
          if (fRes.ok) {
            const fJson = (await fRes.json()) as { file?: { download_url?: string } };
            if (fJson.file?.download_url) return { done: true, videoUrl: fJson.file.download_url };
          }
        }
      }
      return { done: false };
    });
    return downloadBinary(videoUrl, "video/mp4");
  }

  if (provider === "glm") {
    const baseUrl = (creds.baseUrl || "https://open.bigmodel.cn/api/paas/v4").replace(/\/+$/, "");
    const res = await fetch(`${baseUrl}/videos/generations`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${creds.apiKey}`,
      },
      body: JSON.stringify({ model, prompt }),
      signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`GLM CogVideoX HTTP ${res.status}`);
    const job = (await res.json()) as { id?: string };
    if (!job.id) throw new Error("GLM CogVideoX 未返回任务 ID");
    const videoUrl = await pollForVideoUrl(async () => {
      const pRes = await fetch(`${baseUrl}/async-result/${encodeURIComponent(job.id!)}`, {
        headers: { Authorization: `Bearer ${creds.apiKey}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!pRes.ok) return { done: false };
      const pJson = (await pRes.json()) as { task_status?: string; video_result?: Array<{ url?: string }> };
      if (pJson.task_status === "FAIL") return { done: true, error: "GLM CogVideoX 视频生成失败" };
      if (pJson.task_status === "SUCCESS" && pJson.video_result?.[0]?.url) {
        return { done: true, videoUrl: pJson.video_result[0].url };
      }
      return { done: false };
    });
    return downloadBinary(videoUrl, "video/mp4");
  }

  // Kling REST API
  const klingBase = (creds.baseUrl || "https://api.klingai.com/v1").replace(/\/+$/, "");
  const res = await fetch(`${klingBase}/videos/text2video`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${creds.apiKey}`,
    },
    body: JSON.stringify({ model_name: model, prompt, duration: String(duration) }),
    signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Kling Video HTTP ${res.status}`);
  const job = (await res.json()) as { data?: { task_id?: string } };
  const taskId = job.data?.task_id;
  if (!taskId) throw new Error("Kling 未返回 task_id");
  const videoUrl = await pollForVideoUrl(async () => {
    const pRes = await fetch(`${klingBase}/videos/text2video/${encodeURIComponent(taskId)}`, {
      headers: { Authorization: `Bearer ${creds.apiKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!pRes.ok) return { done: false };
    const pJson = (await pRes.json()) as {
      data?: { task_status?: string; task_result?: { videos?: Array<{ url?: string }> } };
    };
    if (pJson.data?.task_status === "failed") return { done: true, error: "Kling 视频生成失败" };
    if (pJson.data?.task_status === "succeed" && pJson.data.task_result?.videos?.[0]?.url) {
      return { done: true, videoUrl: pJson.data.task_result.videos[0].url };
    }
    return { done: false };
  });
  return downloadBinary(videoUrl, "video/mp4");
}

export async function generateVideo(
  dataDir: string,
  input: GenerateVideoInput,
): Promise<GenerateMediaResult> {
  const prompt = String(input.prompt ?? "").trim();
  if (!prompt) {
    return { ok: false, error: "请提供视频生成提示词 (prompt)。" };
  }

  const caps = listAvailableMediaCapabilities(dataDir);
  const requestedProvider = normalizeProvider(input.provider);
  const chosenEntry = requestedProvider
    ? caps.videoModels.find((m) => m.provider === requestedProvider && m.available)
    : caps.videoModels.find((m) => m.available);

  if (!chosenEntry) {
    return {
      ok: false,
      error: requestedProvider
        ? `未配置 ${requestedProvider} 的视频生成 API Key。`
        : "未配置支持视频生成的 API Key（可在「设置 → AI 引擎账号」绑定 OpenAI / Gemini / 豆包 / MiniMax / GLM，或在密钥保险箱添加 FAL_API_KEY / KLING_API_KEY / REPLICATE_API_TOKEN）。",
    };
  }

  const creds = resolveProviderCredentials(dataDir, chosenEntry.provider);
  if (!creds) {
    return { ok: false, error: `无法读取 ${chosenEntry.provider} 的 API 凭据。` };
  }

  const model = (input.model && input.model.trim()) || chosenEntry.model;
  try {
    const generated = await callVideoProviderApi(
      chosenEntry.provider,
      creds,
      model,
      prompt,
      input.durationSec,
    );
    const saved = saveGeneratedMediaBuffer(dataDir, generated.buffer, generated.mimeType, ".mp4");
    return {
      ok: true,
      localPath: saved.localPath,
      url: saved.url,
      mimeType: saved.mimeType,
      provider: chosenEntry.provider,
      model,
    };
  } catch (err) {
    return {
      ok: false,
      provider: chosenEntry.provider,
      model,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
