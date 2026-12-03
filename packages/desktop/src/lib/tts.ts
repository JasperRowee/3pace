type TtsListener = () => void;

let activeSpeakingMessageId: string | null = null;
let preferredRate = 1.0;
let preferredVoiceName = "";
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

export function applyTtsPrefs(prefs: { rate?: number; voiceName?: string }): void {
  if (typeof prefs.rate === "number" && Number.isFinite(prefs.rate)) {
    preferredRate = Math.max(0.6, Math.min(1.8, prefs.rate));
  }
  if (typeof prefs.voiceName === "string") {
    preferredVoiceName = prefs.voiceName;
  }
}

function notifyListeners() {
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
  return typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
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

export function isCantoneseVoice(v: SpeechSynthesisVoice): boolean {
  const normLang = normalizeVoiceLang(v.lang);
  return (
    normLang.includes("zh-hk") ||
    normLang.includes("yue") ||
    /sin[- ]?ji|善怡|粤|cantonese|hong\s*kong|香港/i.test(v.name || "")
  );
}

function selectVoice(text: string): { lang: string; voice: SpeechSynthesisVoice | null } {
  const isChinese = /[\u4e00-\u9fff]/.test(text);
  const preferredLang = isChinese ? "zh-CN" : "en-US";
  if (!isTtsSupported()) return { lang: preferredLang, voice: null };

  const voices = refreshVoices();
  if (!voices.length) return { lang: preferredLang, voice: null };

  if (preferredVoiceName) {
    const custom = voices.find((v) => v.name === preferredVoiceName);
    if (custom && !isCantoneseVoice(custom)) {
      return { lang: (custom.lang || preferredLang).replace(/_/g, "-"), voice: custom };
    }
  }

  if (isChinese) {
    const nonCantonese = voices.filter((v) => !isCantoneseVoice(v));
    const isMandarinCn = (v: SpeechSynthesisVoice) => {
      const normLang = normalizeVoiceLang(v.lang);
      return normLang === "zh-cn" || normLang.startsWith("zh-cn") || normLang.startsWith("cmn-hans");
    };
    const mandarinExact =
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
      null;
    return {
      lang: mandarinExact ? (mandarinExact.lang || "zh-CN").replace(/_/g, "-") : "zh-CN",
      voice: mandarinExact,
    };
  }

  const enVoice =
    voices.find(
      (v) =>
        normalizeVoiceLang(v.lang) === "en-us" &&
        /samantha|ava|allison|alex/i.test(v.name || ""),
    ) ??
    voices.find((v) => normalizeVoiceLang(v.lang) === "en-us") ??
    voices.find((v) => normalizeVoiceLang(v.lang).startsWith("en")) ??
    null;
  return {
    lang: enVoice ? (enVoice.lang || "en-US").replace(/_/g, "-") : "en-US",
    voice: enVoice,
  };
}

export function stopSpeaking(): void {
  if (isTtsSupported()) {
    window.speechSynthesis.cancel();
  }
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

  window.speechSynthesis.cancel();
  activeSpeakingMessageId = messageId;
  notifyListeners();

  const startUtterance = () => {
    const utterance = new SpeechSynthesisUtterance(cleaned);
    const { lang, voice } = selectVoice(cleaned);
    utterance.lang = lang;
    if (voice) utterance.voice = voice;
    utterance.rate = preferredRate;

    const clearIfCurrent = () => {
      if (activeSpeakingMessageId === messageId) {
        activeSpeakingMessageId = null;
        notifyListeners();
      }
    };

    utterance.onend = clearIfCurrent;
    utterance.onerror = clearIfCurrent;
    window.speechSynthesis.speak(utterance);
  };

  // If voices haven't finished loading on first click, wait briefly for voiceschanged so macOS doesn't fall back to system Cantonese
  if (refreshVoices().length === 0) {
    let fired = false;
    const go = () => {
      if (fired) return;
      fired = true;
      startUtterance();
    };
    window.speechSynthesis.addEventListener?.("voiceschanged", go, { once: true });
    window.setTimeout(go, 120);
  } else {
    startUtterance();
  }
}

export function speakText(rawText: string, id = "preview"): void {
  toggleSpeakMessage(id, rawText);
}
