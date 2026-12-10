/**
 * Client for `/api/docs/:docId/media/*`. Never throws: every call resolves to a structured result. Approval
 * payloads (FORBIDDEN_NEEDS_APPROVAL, HTTP 200 + ActionCard) come back as `ok: false` with `needsApproval`.
 */
import type { MediaAsset, MediaMacro, MediaOp, MediaProjectV2, ReviewDiffItem } from "@3pace/shared";

const API_ORIGIN = typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

export type MediaApiResult<T> = ({ ok: true } & T) | { ok: false; status: number; code?: string; error: string; needsApproval?: boolean; project?: unknown; headVersionId?: string | null };

async function call<T>(path: string, init?: RequestInit): Promise<MediaApiResult<T>> {
  try {
    const res = await fetch(`${API_ORIGIN}${path}`, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
    const text = await res.text();
    const data = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
    if (!res.ok || data.ok === false) {
      return {
        ok: false,
        status: res.status,
        code: typeof data.code === "string" ? data.code : undefined,
        error: String(data.message ?? data.error ?? `请求失败 (${res.status})`),
        needsApproval: data.code === "FORBIDDEN_NEEDS_APPROVAL",
        ...("headVersionId" in data ? { headVersionId: (data.headVersionId as string | null) ?? null } : {}),
      };
    }
    return { ok: true, ...(data as T) };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : "连不上本机服务" };
  }
}

const enc = encodeURIComponent;
const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

export interface MediaCapabilities {
  ffmpegAvailable?: boolean;
  ffprobeAvailable?: boolean;
  subtitlesAvailable?: boolean;
  ffmpegPath?: string | null;
}

export const mediaApi = {
  capabilities: () => call<MediaCapabilities>("/api/media/capabilities"),
  addAsset: (docId: string, body: { src: string; name?: string; durationMs?: number; hasAudio?: boolean; hasVideo?: boolean; place?: boolean }) =>
    call<{ assetId: string; asset: MediaAsset; project: MediaProjectV2; headVersionId: string | null }>(`/api/docs/${enc(docId)}/media/assets`, post(body)),
  peaks: (docId: string, assetId: string, pps = 100) =>
    call<{ peaksPerSecond: number; values: number[] }>(`/api/docs/${enc(docId)}/media/assets/${enc(assetId)}/peaks?pps=${pps}`),
  transcribe: (docId: string, assetId: string, language?: string) =>
    call<{ engine: string; precision: "word" | "segment"; wordCount: number; project: MediaProjectV2 }>(`/api/docs/${enc(docId)}/media/transcribe`, post({ assetId, ...(language ? { language } : {}) })),
  render: (docId: string, body: { format: "mp4" | "mov"; subtitlesTrackId?: string }) =>
    call<{ url: string; filename: string; bytes: number; durationMs: number; subtitles: "burned" | "soft" | "none"; mode: "lossless" | "reencode" }>(`/api/docs/${enc(docId)}/media/render`, post(body)),
  aiOps: (docId: string, body: { baseVersionId: string | null; summary?: string; botId?: string; ops?: MediaOp[]; macros?: MediaMacro[] }) =>
    call<{ reviewDiff: ReviewDiffItem; project: MediaProjectV2; headVersionId: string | null }>(`/api/docs/${enc(docId)}/media/ai-ops`, post({ ops: [], ...body })),
  /** AI dub → a pending proposal (reviewDiff); `project` is the unchanged formal project */
  tts: (docId: string, body: { text: string; startMs?: number; endMs?: number; sceneId?: string; clipId?: string; voice?: string }) =>
    call<{ assetId: string; reviewDiff: ReviewDiffItem; project: MediaProjectV2 }>(`/api/docs/${enc(docId)}/media/tts`, post(body)),
  generate: (body: { kind: "image" | "video"; prompt: string; docId?: string; aspect?: string; size?: string; durationSec?: number; style?: string }) =>
    call<{ url?: string; imageUrl?: string; videoUrl?: string; imageDataUrl?: string; dataUrl?: string; filename?: string; durationSec?: number; provider?: string }>("/api/media/generate", post(body)),
  generateFrame: (body: { docId?: string; prompt: string; style?: string; aspect?: string }) =>
    call<{ imageDataUrl?: string; dataUrl?: string; imageUrl?: string; provider?: string; width?: number; height?: number }>("/api/media/generate-frame", post(body)),
};
