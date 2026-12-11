import { useCallback, useEffect, useRef, useState } from "react";
import { desktopApi } from "../../lib/api.ts";

export const VOICE_POLISH_ENABLED_KEY = "3pace:voice-polish-enabled";
export const VOICE_POLISH_MODEL_KEY = "3pace:voice-polish-model";

export type VoiceDraftState = "idle" | "recording" | "transcribing" | "polishing";

export interface UseVoiceDraftOptions {
  /** Called live while speaking (interim draft) and when final/polished/restored text is ready */
  onDraftChange: (text: string) => void;
  /** Optional callback invoked once final text (raw or polished) is finalized */
  onFinalText?: (
    text: string,
    meta: { rawText: string; polished: boolean; modelUsed: string | null },
  ) => void;
  /** Optional getter returning the existing input text before recording starts, so voice appends cleanly */
  getCurrentDraft?: () => string;
  /** Recognition locale, defaults to "zh-CN" */
  language?: string;
  /** Optional error callback (e.g. to surface toast/hint) */
  onError?: (message: string) => void;
}

export interface UseVoiceDraftResult {
  voiceState: VoiceDraftState;
  isRecording: boolean;
  isTranscribing: boolean;
  isPolishing: boolean;
  /** Human-readable status indicator ("正在聆听…" | "正在转写…" | "梳理润色中…" | null) */
  statusLabel: string | null;
  /** Current live spoken transcript for the active recording session */
  liveTranscript: string;
  /** Unedited raw draft from the last auto-polished voice turn (non-null when 1-click undo is available) */
  lastRawVoiceDraft: string | null;
  /** Model identifier used to polish the last voice turn, if any */
  lastPolishedModel: string | null;
  /** Latest error message, if any */
  error: string | null;
  startRecording: () => Promise<void>;
  stopRecording: () => void;
  cancelRecording: () => void;
  toggleRecording: () => Promise<void>;
  /** 1-click undo back to the unedited raw voice draft */
  restoreRawVoiceDraft: () => void;
  /** Clear undo state (e.g. after sending the message) */
  clearRawVoiceDraft: () => void;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultListLike {
  readonly length: number;
  [index: number]: SpeechRecognitionResultLike;
}

interface SpeechRecognitionEventLike extends Event {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike extends Event {
  readonly error: string;
  readonly message?: string;
}

interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isVoicePolishEnabled(): boolean {
  try {
    return window.localStorage.getItem(VOICE_POLISH_ENABLED_KEY) !== "false";
  } catch {
    return true;
  }
}

export function getVoicePolishModel(): string {
  try {
    return window.localStorage.getItem(VOICE_POLISH_MODEL_KEY)?.trim() || "auto_cheapest";
  } catch {
    return "auto_cheapest";
  }
}

function composeDraft(base: string, spoken: string): string {
  const cleanSpoken = spoken.trim();
  if (!cleanSpoken) return base;
  if (!base.trim()) return cleanSpoken;
  const needsSpace = !/[\s\n]$/.test(base) && /^[A-Za-z0-9]/.test(cleanSpoken);
  return `${base}${needsSpace ? " " : ""}${cleanSpoken}`;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("无法读取录音数据"));
    reader.readAsDataURL(blob);
  });
}

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }
  for (const candidate of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]) {
    if (MediaRecorder.isTypeSupported(candidate)) return candidate;
  }
  return "";
}

export function useVoiceDraft(options: UseVoiceDraftOptions): UseVoiceDraftResult {
  const { onDraftChange, onFinalText, getCurrentDraft, language = "zh-CN", onError } = options;

  const [voiceState, setVoiceState] = useState<VoiceDraftState>("idle");
  const [liveTranscript, setLiveTranscript] = useState("");
  const [lastRawVoiceDraft, setLastRawVoiceDraft] = useState<string | null>(null);
  const [lastPolishedModel, setLastPolishedModel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onDraftChangeRef = useRef(onDraftChange);
  const onFinalTextRef = useRef(onFinalText);
  const getCurrentDraftRef = useRef(getCurrentDraft);
  const onErrorRef = useRef(onError);
  onDraftChangeRef.current = onDraftChange;
  onFinalTextRef.current = onFinalText;
  getCurrentDraftRef.current = getCurrentDraft;
  onErrorRef.current = onError;

  const unmountedRef = useRef(false);
  const sessionIdRef = useRef(0);
  const cancelledRef = useRef(false);
  const baseDraftRef = useRef("");
  const finalSpeechRef = useRef("");
  const interimSpeechRef = useRef("");

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recorderMimeRef = useRef<string>("audio/webm");
  const recorderStoppedPromiseRef = useRef<Promise<Blob | null> | null>(null);

  const reportError = useCallback((msg: string) => {
    if (unmountedRef.current) return;
    setError(msg);
    onErrorRef.current?.(msg);
  }, []);

  const releaseMediaResources = useCallback(() => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        try {
          rec.abort();
        } catch {
          // ignore
        }
      }
    }

    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }

    const stream = mediaStreamRef.current;
    mediaStreamRef.current = null;
    if (stream) {
      stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
    }
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      cancelledRef.current = true;
      releaseMediaResources();
    };
  }, [releaseMediaResources]);

  const startRecording = useCallback(async () => {
    if (voiceState !== "idle") return;

    const SpeechCtor = getSpeechRecognitionCtor();
    const canMediaRecord =
      typeof navigator !== "undefined" &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof MediaRecorder !== "undefined";

    if (!SpeechCtor && !canMediaRecord) {
      reportError("当前环境不支持麦克风录音或语音识别");
      return;
    }

    const sid = ++sessionIdRef.current;
    cancelledRef.current = false;
    baseDraftRef.current = getCurrentDraftRef.current?.() ?? "";
    finalSpeechRef.current = "";
    interimSpeechRef.current = "";
    audioChunksRef.current = [];
    recorderStoppedPromiseRef.current = null;

    setError(null);
    setLiveTranscript("");
    setLastRawVoiceDraft(null);
    setLastPolishedModel(null);

    // 1. Start MediaRecorder in parallel as reliable audio fallback
    if (canMediaRecord) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (unmountedRef.current || cancelledRef.current || sid !== sessionIdRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        mediaStreamRef.current = stream;
        const mime = pickRecorderMimeType();
        const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
        recorderMimeRef.current = recorder.mimeType || mime || "audio/webm";
        mediaRecorderRef.current = recorder;

        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            audioChunksRef.current.push(ev.data);
          }
        };

        recorderStoppedPromiseRef.current = new Promise<Blob | null>((resolve) => {
          recorder.onstop = () => {
            const chunks = audioChunksRef.current;
            audioChunksRef.current = [];
            if (chunks.length === 0) {
              resolve(null);
              return;
            }
            resolve(new Blob(chunks, { type: recorderMimeRef.current || "audio/webm" }));
          };
          recorder.onerror = () => resolve(null);
        });

        recorder.start();
      } catch (err) {
        if (!SpeechCtor) {
          const msg = err instanceof Error ? err.message : "无法获取麦克风权限";
          reportError(msg);
          return;
        }
        // If getUserMedia failed but Web Speech is available, still try Web Speech below
      }
    }

    // 2. Start Web SpeechRecognition for immediate live interim draft while speaking
    if (SpeechCtor) {
      try {
        const recognition = new SpeechCtor();
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.lang = language;

        recognition.onresult = (ev) => {
          if (unmountedRef.current || cancelledRef.current || sid !== sessionIdRef.current) return;
          let finalPart = "";
          let interimPart = "";
          for (let i = 0; i < ev.results.length; i++) {
            const res = ev.results[i];
            if (!res) continue;
            const transcript = res[0]?.transcript ?? "";
            if (!transcript) continue;
            if (res.isFinal) {
              finalPart += transcript;
            } else {
              interimPart += transcript;
            }
          }
          finalSpeechRef.current = finalPart;
          interimSpeechRef.current = interimPart;
          const combinedSpoken = `${finalPart}${interimPart}`.trim();
          setLiveTranscript(combinedSpoken);
          onDraftChangeRef.current(composeDraft(baseDraftRef.current, combinedSpoken));
        };

        recognition.onerror = (ev) => {
          // Benign errors when Web Speech yields no speech or is stopped normally; MediaRecorder fallback handles it
          if (ev.error === "no-speech" || ev.error === "aborted") return;
          if (!mediaRecorderRef.current) {
            reportError(`语音识别出错 (${ev.error})`);
          }
        };

        recognitionRef.current = recognition;
        recognition.start();
      } catch {
        recognitionRef.current = null;
        if (!mediaRecorderRef.current) {
          reportError("启动语音识别失败，请检查麦克风权限");
          return;
        }
      }
    }

    if (!unmountedRef.current && sid === sessionIdRef.current) {
      setVoiceState("recording");
    }
  }, [language, reportError, voiceState]);

  const finalizeRecording = useCallback(async () => {
    const sid = sessionIdRef.current;
    const baseDraft = baseDraftRef.current;
    const stopPromise = recorderStoppedPromiseRef.current;

    // Stop recognition & recorder cleanly
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      try {
        rec.stop();
      } catch {
        // ignore
      }
    }

    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }

    const stream = mediaStreamRef.current;
    mediaStreamRef.current = null;
    if (stream) {
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
    }

    // Collect audio blob if MediaRecorder was active
    let audioBlob: Blob | null = null;
    if (stopPromise) {
      try {
        audioBlob = await stopPromise;
      } catch {
        audioBlob = null;
      }
    }

    if (unmountedRef.current || cancelledRef.current || sid !== sessionIdRef.current) {
      return;
    }

    // Prefer live Web Speech transcript; seamlessly fall back to server transcribeVoice if empty
    let rawSpoken = `${finalSpeechRef.current}${interimSpeechRef.current}`.trim();
    if (!rawSpoken && audioBlob && audioBlob.size > 0) {
      setVoiceState("transcribing");
      try {
        const audioBase64 = await blobToBase64(audioBlob);
        if (unmountedRef.current || cancelledRef.current || sid !== sessionIdRef.current) return;
        const res = await desktopApi.transcribeVoice({
          audioBase64,
          mimeType: audioBlob.type || recorderMimeRef.current || "audio/webm",
          language: language.split("-")[0] || "zh",
        });
        if (unmountedRef.current || cancelledRef.current || sid !== sessionIdRef.current) return;
        if (res.ok && res.text?.trim()) {
          rawSpoken = res.text.trim();
        } else if (res.error) {
          reportError(res.error);
        }
      } catch (err) {
        reportError(err instanceof Error ? err.message : "语音转写失败");
      }
    }

    if (unmountedRef.current || cancelledRef.current || sid !== sessionIdRef.current) {
      return;
    }

    if (!rawSpoken) {
      setVoiceState("idle");
      return;
    }

    const rawFullDraft = composeDraft(baseDraft, rawSpoken);
    setLiveTranscript(rawSpoken);
    onDraftChangeRef.current(rawFullDraft);

    // Auto-polish if enabled (default ON) and transcript is meaningful
    if (isVoicePolishEnabled() && rawSpoken.length >= 4) {
      setVoiceState("polishing");
      try {
        const model = getVoicePolishModel();
        const polishRes = await desktopApi.polishVoiceTranscript({
          text: rawSpoken,
          model,
        });
        if (unmountedRef.current || cancelledRef.current || sid !== sessionIdRef.current) return;

        const finalSpoken =
          polishRes.ok && polishRes.text?.trim() ? polishRes.text.trim() : rawSpoken;
        const didPolish = Boolean(polishRes.polished && finalSpoken !== rawSpoken);
        const finalFullDraft = composeDraft(baseDraft, finalSpoken);

        onDraftChangeRef.current(finalFullDraft);
        if (didPolish) {
          setLastRawVoiceDraft(rawFullDraft);
          setLastPolishedModel(polishRes.modelUsed ?? null);
        } else {
          setLastRawVoiceDraft(null);
          setLastPolishedModel(null);
        }
        onFinalTextRef.current?.(finalSpoken, {
          rawText: rawSpoken,
          polished: didPolish,
          modelUsed: polishRes.modelUsed ?? null,
        });
      } catch {
        if (unmountedRef.current || cancelledRef.current || sid !== sessionIdRef.current) return;
        onFinalTextRef.current?.(rawSpoken, {
          rawText: rawSpoken,
          polished: false,
          modelUsed: null,
        });
      }
    } else {
      onFinalTextRef.current?.(rawSpoken, {
        rawText: rawSpoken,
        polished: false,
        modelUsed: null,
      });
    }

    if (!unmountedRef.current && sid === sessionIdRef.current) {
      setVoiceState("idle");
    }
  }, [language, reportError]);

  const stopRecording = useCallback(() => {
    if (voiceState !== "recording") return;
    void finalizeRecording();
  }, [finalizeRecording, voiceState]);

  const cancelRecording = useCallback(() => {
    cancelledRef.current = true;
    sessionIdRef.current += 1;
    releaseMediaResources();
    setLiveTranscript("");
    setVoiceState("idle");
    onDraftChangeRef.current(baseDraftRef.current);
  }, [releaseMediaResources]);

  const toggleRecording = useCallback(async () => {
    if (voiceState === "recording") {
      stopRecording();
    } else if (voiceState === "idle") {
      await startRecording();
    }
  }, [startRecording, stopRecording, voiceState]);

  const restoreRawVoiceDraft = useCallback(() => {
    if (lastRawVoiceDraft === null) return;
    onDraftChangeRef.current(lastRawVoiceDraft);
    setLastRawVoiceDraft(null);
    setLastPolishedModel(null);
  }, [lastRawVoiceDraft]);

  const clearRawVoiceDraft = useCallback(() => {
    setLastRawVoiceDraft(null);
    setLastPolishedModel(null);
  }, []);

  const statusLabel =
    voiceState === "recording"
      ? "正在聆听…"
      : voiceState === "transcribing"
        ? "正在转写…"
        : voiceState === "polishing"
          ? "梳理润色中…"
          : null;

  return {
    voiceState,
    isRecording: voiceState === "recording",
    isTranscribing: voiceState === "transcribing",
    isPolishing: voiceState === "polishing",
    statusLabel,
    liveTranscript,
    lastRawVoiceDraft,
    lastPolishedModel,
    error,
    startRecording,
    stopRecording,
    cancelRecording,
    toggleRecording,
    restoreRawVoiceDraft,
    clearRawVoiceDraft,
  };
}
