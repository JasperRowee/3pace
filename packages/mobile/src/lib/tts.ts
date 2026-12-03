import { getAuthHeaders, getNativeConfig } from "../api.ts";

type TtsListener = (speakingMessageId: string | null) => void;

let currentSpeakingId: string | null = null;
let currentAudio: HTMLAudioElement | null = null;
let currentAudioUrl: string | null = null;
let playbackSeq = 0;
let cachedVoices: SpeechSynthesisVoice[] = [];
const listeners = new Set<TtsListener>();

function refreshVoices(): SpeechSynthesisVoice[] {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return [];
  const list = window.speechSynthesis.getVoices();
  if (list.length > 0) cachedVoices = list;
  return cachedVoices;
}

if (typeof window !== "undefined" && "speechSynthesis" in window) {
  refreshVoices();
  window.speechSynthesis.addEventListener?.("voiceschanged", () => {
    refreshVoices();
  });
}

function emitState() {
  for (const listener of listeners) {
    listener(currentSpeakingId);
  }
}

function cleanupAudio() {
  if (currentAudio) {
    try {
      currentAudio.onended = null;
      currentAudio.onerror = null;
      currentAudio.pause();
      currentAudio.src = "";
    } catch {
      // ignore cleanup errors
    }
    currentAudio = null;
  }
  if (currentAudioUrl) {
    try {
      URL.revokeObjectURL(currentAudioUrl);
    } catch {
      // ignore revoke errors
    }
    currentAudioUrl = null;
  }
}

export function isTtsSupported(): boolean {
  return typeof window !== "undefined";
}

export function getSpeakingMessageId(): string | null {
  return currentSpeakingId;
}

export function subscribeTts(listener: TtsListener): () => void {
  listeners.add(listener);
  listener(currentSpeakingId);
  return () => {
    listeners.delete(listener);
  };
}

export function stripMarkdownForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " 代码片段 ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/^[-*_]{3,}\s*$/gm, "")
    .replace(/(\*\*|__|\*|_|~~)/g, "")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeVoiceLang(lang?: string): string {
  return (lang || "").replace(/_/g, "-").toLowerCase();
}

function isCantoneseVoice(v: SpeechSynthesisVoice): boolean {
  const normLang = normalizeVoiceLang(v.lang);
  return (
    normLang.includes("zh-hk") ||
    normLang.includes("yue") ||
    /sin[- ]?ji|善怡|粤|cantonese|hong\s*kong|香港/i.test(v.name || "")
  );
}

function pickFallbackWebVoice(isChinese: boolean): SpeechSynthesisVoice | null {
  const voices = refreshVoices();
  if (!voices.length) return null;
  if (isChinese) {
    const nonCantonese = voices.filter((v) => !isCantoneseVoice(v));
    const isMandarinCn = (v: SpeechSynthesisVoice) => {
      const normLang = normalizeVoiceLang(v.lang);
      return normLang === "zh-cn" || normLang.startsWith("zh-cn") || normLang.startsWith("cmn-hans");
    };
    return (
      nonCantonese.find(
        (v) =>
          isMandarinCn(v) &&
          /ting[- ]?ting|婷婷|xiaoxiao|晓晓|yunjian|yunxi|siri|li-mu|yu-shu/i.test(v.name || ""),
      ) ??
      nonCantonese.find(isMandarinCn) ??
      nonCantonese.find((v) => {
        const normLang = normalizeVoiceLang(v.lang);
        return normLang.startsWith("zh-tw") || normLang.startsWith("zh-sg");
      }) ??
      nonCantonese.find((v) => normalizeVoiceLang(v.lang).startsWith("zh")) ??
      null
    );
  }
  return (
    voices.find(
      (v) =>
        normalizeVoiceLang(v.lang) === "en-us" &&
        /samantha|ava|allison|alex/i.test(v.name || ""),
    ) ??
    voices.find((v) => normalizeVoiceLang(v.lang) === "en-us") ??
    voices.find((v) => normalizeVoiceLang(v.lang).startsWith("en")) ??
    null
  );
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || "audio/mpeg" });
}

function speakWithWebSpeechFallback(messageId: string, clean: string, seq: number): void {
  if (
    typeof window === "undefined" ||
    !("speechSynthesis" in window) ||
    typeof SpeechSynthesisUtterance === "undefined"
  ) {
    if (playbackSeq === seq && currentSpeakingId === messageId) {
      currentSpeakingId = null;
      emitState();
    }
    return;
  }

  const synth = window.speechSynthesis;
  synth.cancel();

  const start = () => {
    if (playbackSeq !== seq || currentSpeakingId !== messageId) return;
    const isChinese = /[\u4e00-\u9fff]/.test(clean);
    const utterance = new SpeechSynthesisUtterance(clean);
    const voice = pickFallbackWebVoice(isChinese);
    utterance.lang = voice
      ? (voice.lang || (isChinese ? "zh-CN" : "en-US")).replace(/_/g, "-")
      : isChinese
        ? "zh-CN"
        : "en-US";
    utterance.rate = 1.0;
    if (voice) utterance.voice = voice;

    const finalize = () => {
      if (playbackSeq === seq && currentSpeakingId === messageId) {
        currentSpeakingId = null;
        emitState();
      }
    };
    utterance.onend = finalize;
    utterance.onerror = finalize;
    synth.speak(utterance);
  };

  if (refreshVoices().length === 0) {
    let fired = false;
    const go = () => {
      if (fired) return;
      fired = true;
      start();
    };
    synth.addEventListener?.("voiceschanged", go, { once: true });
    window.setTimeout(go, 120);
  } else {
    start();
  }
}

export function stopSpeaking(): void {
  playbackSeq += 1;
  cleanupAudio();
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
  if (currentSpeakingId !== null) {
    currentSpeakingId = null;
    emitState();
  }
}

export interface SpeakMessageOptions {
  apiBase?: string;
  voice?: string;
  rate?: number;
}

export function speakMessage(
  messageId: string,
  rawText: string,
  options?: SpeakMessageOptions,
): void {
  if (typeof window === "undefined") return;

  if (currentSpeakingId === messageId) {
    stopSpeaking();
    return;
  }

  const clean = stripMarkdownForSpeech(rawText);
  if (!clean) return;

  stopSpeaking();
  const seq = ++playbackSeq;
  currentSpeakingId = messageId;
  emitState();

  const resolvedBase = (
    options?.apiBase?.trim() ||
    getNativeConfig()?.apiBase?.trim() ||
    ""
  ).replace(/\/+$/, "");

  const canUseRelative =
    window.location.protocol === "http:" || window.location.protocol === "https:";
  const ttsUrl = resolvedBase
    ? `${resolvedBase}/api/voice/tts`
    : canUseRelative
      ? "/api/voice/tts"
      : "";

  if (!ttsUrl) {
    speakWithWebSpeechFallback(messageId, clean, seq);
    return;
  }

  void (async () => {
    try {
      const res = await fetch(ttsUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...getAuthHeaders(),
        },
        body: JSON.stringify({
          text: clean.slice(0, 4000),
          ...(options?.voice ? { voice: options.voice } : {}),
          ...(typeof options?.rate === "number" ? { rate: options.rate } : {}),
        }),
      });
      if (playbackSeq !== seq) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        ok?: boolean;
        mimeType?: string;
        audioBase64?: string;
      };
      if (playbackSeq !== seq) return;
      if (!data.ok || !data.audioBase64) throw new Error("Empty TTS audio");

      const blob = base64ToBlob(data.audioBase64, data.mimeType || "audio/mpeg");
      const url = URL.createObjectURL(blob);
      if (playbackSeq !== seq) {
        URL.revokeObjectURL(url);
        return;
      }

      const audio = new Audio(url);
      audio.preload = "auto";
      currentAudio = audio;
      currentAudioUrl = url;

      const finalize = () => {
        if (playbackSeq === seq && currentSpeakingId === messageId) {
          cleanupAudio();
          currentSpeakingId = null;
          emitState();
        }
      };

      audio.onended = finalize;
      audio.onerror = () => {
        if (playbackSeq !== seq) return;
        cleanupAudio();
        speakWithWebSpeechFallback(messageId, clean, seq);
      };

      await audio.play();
    } catch {
      if (playbackSeq !== seq) return;
      cleanupAudio();
      speakWithWebSpeechFallback(messageId, clean, seq);
    }
  })();
}
