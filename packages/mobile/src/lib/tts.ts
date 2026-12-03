type TtsListener = (speakingMessageId: string | null) => void;

let currentSpeakingId: string | null = null;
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

export function isTtsSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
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

function pickVoice(isChinese: boolean): SpeechSynthesisVoice | null {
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

export function stopSpeaking(): void {
  if (!isTtsSupported()) {
    currentSpeakingId = null;
    emitState();
    return;
  }
  window.speechSynthesis.cancel();
  if (currentSpeakingId !== null) {
    currentSpeakingId = null;
    emitState();
  }
}

export function speakMessage(messageId: string, rawText: string): void {
  if (!isTtsSupported()) return;

  if (currentSpeakingId === messageId) {
    stopSpeaking();
    return;
  }

  const clean = stripMarkdownForSpeech(rawText);
  if (!clean) return;

  const synth = window.speechSynthesis;
  synth.cancel();

  currentSpeakingId = messageId;
  emitState();

  const start = () => {
    const isChinese = /[\u4e00-\u9fff]/.test(clean);
    const utterance = new SpeechSynthesisUtterance(clean);
    const voice = pickVoice(isChinese);
    utterance.lang = voice
      ? (voice.lang || (isChinese ? "zh-CN" : "en-US")).replace(/_/g, "-")
      : isChinese
        ? "zh-CN"
        : "en-US";
    utterance.rate = 1.0;
    if (voice) utterance.voice = voice;

    const finalize = () => {
      if (currentSpeakingId === messageId) {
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
