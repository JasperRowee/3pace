import { desktopApi } from "./api.ts";

type TtsListener = () => void;

let activeSpeakingMessageId: string | null = null;
let activeAudio: HTMLAudioElement | null = null;
let activeRequestSeq = 0;
let preferredRate = 1.0;
let preferredVoiceName = "";
const listeners = new Set<TtsListener>();

export function applyTtsPrefs(prefs: { rate?: number; voiceName?: string }): void {
  if (typeof prefs.rate === "number" && Number.isFinite(prefs.rate)) {
    preferredRate = Math.max(0.6, Math.min(1.8, prefs.rate));
  }
  if (typeof prefs.voiceName === "string") {
    preferredVoiceName = prefs.voiceName.trim();
  }
}

function notifyListeners(): void {
  for (const fn of listeners) {
    fn();
  }
}

export function subscribeTts(listener: TtsListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSpeakingMessageId(): string | null {
  return activeSpeakingMessageId;
}

export function isTtsSupported(): boolean {
  return typeof window !== "undefined" && typeof Audio !== "undefined";
}

export function stripMarkdownForTts(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, (block) => {
      const inner = block.replace(/^```[^\n]*\n?/, "").replace(/```$/, "").trim();
      return inner ? ` ${inner} ` : " ";
    })
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/^[-*_]{3,}\s*$/gm, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/[#*`~|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeVoiceLang(lang?: string): string {
  return (lang || "").replace(/_/g, "-").toLowerCase();
}

export function isCantoneseVoice(v: Pick<SpeechSynthesisVoice, "lang" | "name">): boolean {
  const normLang = normalizeVoiceLang(v.lang);
  return (
    normLang.includes("zh-hk") ||
    normLang.includes("yue") ||
    /sin[- ]?ji|hiugaai|hiumaan|wanlung|善怡|粤|cantonese|hong\s*kong|香港/i.test(v.name || "")
  );
}

/**
 * Only forward valid Edge Neural / macOS server voice identifiers (`zh-*`, `en-*`, `macos:*`).
 * Legacy browser SpeechSynthesis voice names (e.g. "Sinji", "Tingting", "Samantha") return
 * `undefined` so the server automatically selects Mandarin (`zh-CN-XiaoxiaoNeural`) or English
 * (`en-US-AriaNeural`) without ever falling back to Cantonese.
 */
function resolveServerVoice(rawVoice: string): string | undefined {
  const trimmed = rawVoice.trim();
  if (!trimmed) return undefined;
  if (!/^(zh-|en-|macos:)/i.test(trimmed)) return undefined;
  if (/^zh-hk/i.test(trimmed) || /yue|sin[- ]?ji|hiugaai|hiumaan|wanlung|cantonese/i.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

function teardownAudio(): void {
  if (!activeAudio) return;
  const audio = activeAudio;
  activeAudio = null;
  audio.onended = null;
  audio.onerror = null;
  try {
    audio.pause();
    audio.src = "";
  } catch {
    // Ignore audio teardown errors
  }
}

export function stopSpeaking(): void {
  activeRequestSeq += 1;
  teardownAudio();
  if (activeSpeakingMessageId !== null) {
    activeSpeakingMessageId = null;
    notifyListeners();
  }
}

export function toggleSpeakMessage(messageId: string, rawText: string): void {
  if (!isTtsSupported()) return;

  if (activeSpeakingMessageId === messageId) {
    stopSpeaking();
    return;
  }

  const cleaned = stripMarkdownForTts(rawText);
  if (!cleaned) {
    stopSpeaking();
    return;
  }

  teardownAudio();
  const seq = ++activeRequestSeq;
  activeSpeakingMessageId = messageId;
  notifyListeners();

  const clearIfCurrent = () => {
    if (seq !== activeRequestSeq) return;
    teardownAudio();
    if (activeSpeakingMessageId === messageId) {
      activeSpeakingMessageId = null;
      notifyListeners();
    }
  };

  void desktopApi
    .synthesizeTts({
      text: cleaned,
      voice: resolveServerVoice(preferredVoiceName),
      rate: preferredRate,
    })
    .then((res) => {
      if (seq !== activeRequestSeq || activeSpeakingMessageId !== messageId) return;
      if (!res.ok || !res.audioBase64) {
        clearIfCurrent();
        return;
      }

      const mimeType = res.mimeType || "audio/mpeg";
      const audio = new Audio(`data:${mimeType};base64,${res.audioBase64}`);
      activeAudio = audio;
      audio.onended = clearIfCurrent;
      audio.onerror = clearIfCurrent;

      void audio.play().catch(() => {
        clearIfCurrent();
      });
    })
    .catch(() => {
      clearIfCurrent();
    });
}

export function speakText(rawText: string, id = "preview"): void {
  toggleSpeakMessage(id, rawText);
}
