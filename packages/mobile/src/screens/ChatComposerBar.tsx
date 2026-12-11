import React, { useEffect, useMemo, useRef, useState } from "react";
import type { Bot, ChatAttachment, DocItem, FileContextCapsule, Message } from "@3pace/shared";
import { BotAvatar, PersonAvatar } from "@3pace/ui";
import { ArrowUp, ChevronDown, FileCode2, FileSpreadsheet, FileText, ImagePlus, Loader2, Mic, Paperclip, Plus, Shield, Square, X } from "lucide-react";
import {
  getAuthHeaders,
  getNativeConfig,
  normalizeMobilePermissionMode,
  type MobilePermissionMode,
} from "../api.ts";

interface ThreePaceNativeVoiceBridge {
  available: boolean;
  start: (locale?: string) => void;
  stop: () => void;
}

interface NativeVoiceEventDetail {
  state?: string;
  text?: string;
  isFinal?: boolean;
  error?: string | null;
}

function getNativeVoiceBridge(): ThreePaceNativeVoiceBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as unknown as { threePaceNativeVoice?: ThreePaceNativeVoiceBridge }).threePaceNativeVoice;
  return bridge?.available ? bridge : null;
}

function mergeVoiceText(prefix: string, spoken: string): string {
  const cleanSpoken = spoken.trim();
  if (!cleanSpoken) return prefix;
  if (!prefix) return cleanSpoken;
  const sep = /\s$/.test(prefix) ? "" : " ";
  return `${prefix}${sep}${cleanSpoken}`;
}

export interface MentionCandidate {
  id: string;
  name: string;
  subtitle: string;
  busyElsewhere?: boolean;
  kind?: "bot" | "friend";
  bot?: Bot;
  avatarUrl?: string | null;
}

export interface StagedComposerShare {
  threadId: string;
  text: string;
  attachments: ChatAttachment[];
  seq: number;
}

export type MobileComposerWorkMode = "chat" | "dispatch";

export interface ExternalMentionInsert {
  id: number;
  name: string;
  rawText?: string;
  replaceDraft?: boolean;
}

export interface ChatComposerBarProps {
  threadTitle: string;
  threadKind?: "bot_dm" | "group" | "friend_dm";
  contextHint?: string;
  docs: DocItem[];
  mentionCandidates?: MentionCandidate[];
  isBotBusy?: boolean;
  stopping?: boolean;
  disabled?: boolean;
  disabledHint?: string;
  pickerOpenExternal?: boolean;
  onPickerOpenChange?: (open: boolean) => void;
  externalMentionInsert?: ExternalMentionInsert | null;
  onConsumeExternalMention?: () => void;
  insertMentionSignal?: { name: string; nonce: number } | null;
  threadId?: string;
  apiBase?: string;
  stagedShare?: StagedComposerShare | null;
  onConsumeStagedShare?: (seq: number) => void;
  replyingTo?: Message | null;
  onCancelReply?: () => void;
  workMode?: MobileComposerWorkMode;
  onWorkModeChange?: (mode: MobileComposerWorkMode) => void;
  /** 4-tier permission selector: discuss (讨论模式) | review_each (每步必审) | default (默认) | full_auto (完全放行) */
  permissionMode?: MobilePermissionMode;
  onOpenPermissionSheet?: () => void;
  loopEnabled?: boolean;
  loopMaxRounds?: number | null;
  onUploadAttachment?: (file: File) => Promise<ChatAttachment | null>;
  onStop?: () => void;
  /** Integrated upward-growing drawer rendered inside the composer rounded card */
  topDrawer?: React.ReactNode;
  /** Fires with the slash query when draft starts with `/` (e.g. "" for `/`, "com" for `/com`), or null otherwise */
  onSlashQueryChange?: (query: string | null) => void;
  /** Increment to clear the current draft (e.g. after executing a slash command) */
  clearDraftSignal?: number;
  recipientBot?: { id: string; name: string; modelLabel: string } | null;
  onPressRecipientModel?: () => void;
  onSend: (
    text: string,
    capsule: FileContextCapsule | null,
    attachments?: ChatAttachment[],
    opts?: {
      replyToId?: string | null;
      workMode?: MobileComposerWorkMode;
      loopEnabled?: boolean;
      loopMaxRounds?: number | null;
    },
  ) => void;
}

function kindMeta(kind: DocItem["kind"] | FileContextCapsule["targetKind"]) {
  if (kind === "sheet") return { label: "表格", Icon: FileSpreadsheet };
  if (kind === "code" || kind === "local_file") return { label: "代码", Icon: FileCode2 };
  return { label: "文档", Icon: FileText };
}

export function ChatComposerBar({
  threadTitle,
  threadKind,
  contextHint = "本地端到端加密",
  docs,
  mentionCandidates = [],
  isBotBusy = false,
  stopping = false,
  disabled = false,
  disabledHint,
  pickerOpenExternal,
  onPickerOpenChange,
  externalMentionInsert,
  onConsumeExternalMention,
  insertMentionSignal = null,
  threadId,
  apiBase,
  stagedShare = null,
  onConsumeStagedShare,
  replyingTo = null,
  onCancelReply,
  workMode: controlledWorkMode,
  onWorkModeChange,
  permissionMode = "default",
  onOpenPermissionSheet,
  loopEnabled = false,
  loopMaxRounds = 10,
  onUploadAttachment,
  onStop,
  topDrawer,
  onSlashQueryChange,
  clearDraftSignal,
  recipientBot = null,
  onPressRecipientModel,
  onSend,
}: ChatComposerBarProps) {
  const [draft, setDraft] = useState("");
  const [internalPickerOpen, setInternalPickerOpen] = useState(false);
  const [internalWorkMode, setInternalWorkMode] = useState<MobileComposerWorkMode>("chat");
  const [attachedCapsule, setAttachedCapsule] = useState<FileContextCapsule | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);
  const [voiceTranscribing, setVoiceTranscribing] = useState(false);
  const [voiceHint, setVoiceHint] = useState<string | null>(null);
  const [polishedUndoRaw, setPolishedUndoRaw] = useState<string | null>(null);
  const voiceLastSpokenRef = useRef("");
  const voiceUndoTimerRef = useRef<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastConsumedMentionIdRef = useRef<number | null>(null);
  const lastMentionNonceRef = useRef<number | null>(null);
  const lastTypingPostAtRef = useRef(0);
  const lastConsumedShareSeqRef = useRef<number | null>(null);
  const lastSubmitAtRef = useRef(0);
  const voiceActiveRef = useRef(false);
  const voicePrefixRef = useRef("");
  const voiceHintTimerRef = useRef<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const isUnmountedRef = useRef(false);

  useEffect(() => {
    voiceActiveRef.current = voiceActive;
  }, [voiceActive]);

  const showTransientVoiceHint = (message: string, durationMs = 2600) => {
    if (voiceHintTimerRef.current !== null) {
      window.clearTimeout(voiceHintTimerRef.current);
      voiceHintTimerRef.current = null;
    }
    setVoiceHint(message);
    voiceHintTimerRef.current = window.setTimeout(() => {
      voiceHintTimerRef.current = null;
      if (!isUnmountedRef.current) setVoiceHint(null);
    }, durationMs);
  };

  const runVoiceAutoPolish = async (prefix: string, rawSpoken: string) => {
    const cleaned = rawSpoken.trim();
    if (cleaned.length < 4) return;
    let enabled = true;
    let preferredModel: string | undefined;
    try {
      if (typeof localStorage !== "undefined") {
        if (localStorage.getItem("3pace:voice-polish-enabled") === "false") enabled = false;
        const m = localStorage.getItem("3pace:voice-polish-model");
        if (m) preferredModel = m;
      }
    } catch {
      // ignore
    }
    if (!enabled) return;

    setVoiceTranscribing(true);
    setVoiceHint("正在自动润色…");
    try {
      const apiBase = (getNativeConfig()?.apiBase || "").replace(/\/+$/, "");
      const res = await fetch(`${apiBase}/api/voice/polish`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...getAuthHeaders(),
        },
        body: JSON.stringify({ text: cleaned, ...(preferredModel ? { model: preferredModel } : {}) }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        text?: string;
        polished?: boolean;
      } | null;
      if (isUnmountedRef.current) return;
      if (data?.ok && data.text?.trim() && data.text.trim() !== cleaned) {
        const rawMerged = mergeVoiceText(prefix, cleaned);
        setDraft(mergeVoiceText(prefix, data.text.trim()));
        setPolishedUndoRaw(rawMerged);
        if (voiceUndoTimerRef.current !== null) window.clearTimeout(voiceUndoTimerRef.current);
        voiceUndoTimerRef.current = window.setTimeout(() => {
          voiceUndoTimerRef.current = null;
          if (!isUnmountedRef.current) setPolishedUndoRaw(null);
        }, 6500);
        setVoiceHint(null);
      } else {
        setVoiceHint(null);
      }
    } catch {
      if (!isUnmountedRef.current) setVoiceHint(null);
    } finally {
      if (!isUnmountedRef.current) setVoiceTranscribing(false);
    }
  };

  // Subscribe to iOS native Apple Speech.framework live dictation events
  useEffect(() => {
    const handleNativeVoice = (ev: Event) => {
      const detail = (ev as CustomEvent<NativeVoiceEventDetail>).detail ?? {};
      const state = detail.state ?? "";
      const spoken = typeof detail.text === "string" ? detail.text : "";

      if (spoken.trim()) {
        voiceLastSpokenRef.current = spoken.trim();
        setDraft(mergeVoiceText(voicePrefixRef.current, spoken));
      }

      if (state === "listening") {
        setVoiceActive(true);
        setVoiceHint("正在聆听…");
        setPolishedUndoRaw(null);
      } else if (state === "error") {
        setVoiceActive(false);
        voiceLastSpokenRef.current = "";
        showTransientVoiceHint(detail.error || "语音识别失败", 3200);
      } else if (state === "idle" || detail.isFinal) {
        setVoiceActive(false);
        const finalSpoken = spoken.trim() || voiceLastSpokenRef.current;
        voiceLastSpokenRef.current = "";
        setVoiceHint(null);
        if (finalSpoken) {
          void runVoiceAutoPolish(voicePrefixRef.current, finalSpoken);
        }
      }
    };

    window.addEventListener("threepace-native-voice", handleNativeVoice as EventListener);
    return () => {
      window.removeEventListener("threepace-native-voice", handleNativeVoice as EventListener);
    };
  }, []);

  // Cleanup active voice recording on unmount
  useEffect(() => {
    isUnmountedRef.current = false;
    return () => {
      isUnmountedRef.current = true;
      if (voiceHintTimerRef.current !== null) {
        window.clearTimeout(voiceHintTimerRef.current);
        voiceHintTimerRef.current = null;
      }
      if (voiceActiveRef.current) {
        getNativeVoiceBridge()?.stop();
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    };
  }, []);

  const pickerOpen = pickerOpenExternal ?? internalPickerOpen;
  const setPickerOpen = (next: boolean) => {
    setInternalPickerOpen(next);
    onPickerOpenChange?.(next);
  };

  const workMode = controlledWorkMode ?? internalWorkMode;
  const setWorkMode = (next: MobileComposerWorkMode) => {
    setInternalWorkMode(next);
    onWorkModeChange?.(next);
  };

  // Controlled external @mention or /skill insertion (prevents duplicate @@)
  useEffect(() => {
    if (!externalMentionInsert || disabled) return;
    if (lastConsumedMentionIdRef.current === externalMentionInsert.id) return;
    lastConsumedMentionIdRef.current = externalMentionInsert.id;
    if (externalMentionInsert.rawText !== undefined) {
      const snippet = externalMentionInsert.rawText;
      setDraft((prev) => {
        if (externalMentionInsert.replaceDraft) return snippet;
        const trimmedEnd = prev.trimEnd();
        if (!trimmedEnd) return snippet;
        const sep = /\s$/.test(prev) ? "" : " ";
        return `${prev}${sep}${snippet}`;
      });
      window.setTimeout(() => textareaRef.current?.focus(), 20);
    } else {
      const cleanName = externalMentionInsert.name.replace(/^@+/, "").trim();
      if (cleanName) {
        setDraft((prev) => {
          if (/(^|\s)@+$/.test(prev)) {
            return prev.replace(/(^|\s)@+$/, `$1@${cleanName} `);
          }
          const trimmedEnd = prev.trimEnd();
          if (!trimmedEnd) return `@${cleanName} `;
          const sep = /\s$/.test(prev) ? "" : " ";
          return `${prev}${sep}@${cleanName} `;
        });
        window.setTimeout(() => textareaRef.current?.focus(), 20);
      }
    }
    onConsumeExternalMention?.();
  }, [externalMentionInsert, disabled, onConsumeExternalMention]);

  useEffect(() => {
    lastTypingPostAtRef.current = 0;
  }, [threadId]);

  useEffect(() => {
    if (!insertMentionSignal || disabled) return;
    if (lastMentionNonceRef.current === insertMentionSignal.nonce) return;
    lastMentionNonceRef.current = insertMentionSignal.nonce;
    const cleanName = insertMentionSignal.name.replace(/^@+/, "").trim();
    if (!cleanName) return;
    setDraft((prev) => {
      if (/(^|\s)@+$/.test(prev)) {
        return prev.replace(/(^|\s)@+$/, `$1@${cleanName} `);
      }
      const trimmedEnd = prev.trimEnd();
      if (!trimmedEnd) return `@${cleanName} `;
      const sep = /\s$/.test(prev) ? "" : " ";
      return `${prev}${sep}@${cleanName} `;
    });
    window.setTimeout(() => textareaRef.current?.focus(), 20);
  }, [insertMentionSignal, disabled]);

  const notifyTyping = () => {
    if (disabled || !threadId || (threadKind !== "friend_dm" && threadKind !== "group")) return;
    const now = Date.now();
    if (now - lastTypingPostAtRef.current < 2500) return;
    lastTypingPostAtRef.current = now;
    const base = (apiBase ?? getNativeConfig()?.apiBase ?? "").replace(/\/+$/, "");
    void fetch(`${base}/api/threads/${encodeURIComponent(threadId)}/typing`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...getAuthHeaders(),
      },
      body: "{}",
    }).catch(() => {});
  };

  useEffect(() => {
    if (!stagedShare) return;
    if (lastConsumedShareSeqRef.current === stagedShare.seq) return;
    lastConsumedShareSeqRef.current = stagedShare.seq;
    if (stagedShare.attachments.length > 0) {
      setPendingAttachments((prev) => {
        const seen = new Set(prev.map((a) => a.id));
        const next = [...prev];
        for (const att of stagedShare.attachments) {
          if (!seen.has(att.id)) {
            seen.add(att.id);
            next.push(att);
          }
        }
        return next;
      });
    }
    if (stagedShare.text.trim()) {
      setDraft((prev) => {
        const existing = prev.trimEnd();
        if (!existing) return stagedShare.text;
        return `${existing}\n\n${stagedShare.text}`;
      });
    }
    if (!disabled) {
      window.setTimeout(() => textareaRef.current?.focus(), 40);
    }
    onConsumeStagedShare?.(stagedShare.seq);
  }, [stagedShare, disabled, onConsumeStagedShare]);

  useEffect(() => {
    if (replyingTo && !disabled) {
      textareaRef.current?.focus();
    }
  }, [replyingTo, disabled]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(108, Math.max(24, el.scrollHeight))}px`;
  }, [draft]);

  const lastClearSignalRef = useRef<number | undefined>(clearDraftSignal);
  useEffect(() => {
    if (clearDraftSignal !== undefined && clearDraftSignal !== lastClearSignalRef.current) {
      lastClearSignalRef.current = clearDraftSignal;
      setDraft("");
    }
  }, [clearDraftSignal]);

  useEffect(() => {
    if (!onSlashQueryChange) return;
    if (disabled) {
      onSlashQueryChange(null);
      return;
    }
    const m = /^\/([^\s]*)$/.exec(draft);
    onSlashQueryChange(m ? (m[1] ?? "") : null);
  }, [draft, disabled, onSlashQueryChange]);

  const mentionMatch = useMemo(() => {
    if (disabled || mentionCandidates.length === 0) return null;
    const m = /(?:^|\s)@+([^\s@]*)$/.exec(draft);
    if (!m) return null;
    const query = (m[1] ?? "").toLowerCase();
    const list = mentionCandidates.filter((c) => !query || c.name.toLowerCase().includes(query));
    return list.length > 0 ? { query, list } : null;
  }, [draft, mentionCandidates, disabled]);

  const insertCanonicalMention = (name: string) => {
    const cleanName = name.replace(/^@+/, "").trim();
    setDraft((prev) => prev.replace(/(^|\s)@+([^\s@]*)$/, `$1@${cleanName} `));
    textareaRef.current?.focus();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!onUploadAttachment || files.length === 0 || disabled) return;
    setUploading(true);
    try {
      for (const f of files) {
        const uploaded = await onUploadAttachment(f);
        if (uploaded) {
          setPendingAttachments((prev) => [...prev, uploaded]);
        }
      }
    } finally {
      setUploading(false);
    }
  };

  const hasText = !disabled && (draft.trim().length > 0 || pendingAttachments.length > 0);

  const submit = () => {
    if (disabled) return;
    const now = Date.now();
    if (now - lastSubmitAtRef.current < 600) return;
    const text = draft.trim().replace(/@{2,}/g, "@");
    if (!text && pendingAttachments.length === 0) return;
    lastSubmitAtRef.current = now;
    if (voiceActiveRef.current) {
      getNativeVoiceBridge()?.stop();
      setVoiceActive(false);
      setVoiceHint(null);
    }
    onSend(text, attachedCapsule, pendingAttachments.length > 0 ? pendingAttachments : undefined, {
      replyToId: replyingTo?.id ?? null,
      workMode,
      loopEnabled,
      loopMaxRounds,
    });
    setDraft("");
    setAttachedCapsule(null);
    setPendingAttachments([]);
    onCancelReply?.();
  };

  const toggleVoiceInput = async () => {
    if (disabled || voiceTranscribing) return;

    // 1. iOS Native App: Apple Speech.framework live streaming dictation (zero API key)
    const nativeVoice = getNativeVoiceBridge();
    if (nativeVoice) {
      if (voiceActive) {
        nativeVoice.stop();
        setVoiceActive(false);
        setVoiceHint(null);
        return;
      }
      if (voiceHintTimerRef.current !== null) {
        window.clearTimeout(voiceHintTimerRef.current);
        voiceHintTimerRef.current = null;
      }
      voicePrefixRef.current = draft;
      setVoiceActive(true);
      setVoiceHint("正在聆听…");
      nativeVoice.start("zh-CN");
      return;
    }

    // 2. Mobile Browser fallback: MediaRecorder -> POST /api/voice/transcribe
    if (voiceActive) {
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          setVoiceActive(false);
          setVoiceHint(null);
        }
      } else {
        setVoiceActive(false);
        setVoiceHint(null);
      }
      return;
    }

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      showTransientVoiceHint("当前浏览器不支持麦克风录音，请使用键盘语音输入");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (isUnmountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      mediaStreamRef.current = stream;
      audioChunksRef.current = [];
      const preferredMime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
          ? "audio/webm"
          : MediaRecorder.isTypeSupported("audio/mp4")
            ? "audio/mp4"
            : "";
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const mimeType = recorder.mimeType || preferredMime || "audio/webm";
        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        audioChunksRef.current = [];
        stream.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
        mediaRecorderRef.current = null;

        if (isUnmountedRef.current) return;
        setVoiceActive(false);

        if (blob.size === 0) {
          showTransientVoiceHint("未录到有效语音");
          return;
        }

        setVoiceTranscribing(true);
        setVoiceHint("正在转文字…");
        const reader = new FileReader();
        reader.onloadend = async () => {
          try {
            const dataUrl = typeof reader.result === "string" ? reader.result : "";
            const audioBase64 = dataUrl.includes(",") ? dataUrl.slice(dataUrl.indexOf(",") + 1) : dataUrl;
            const apiBase = (getNativeConfig()?.apiBase || "").replace(/\/+$/, "");
            const res = await fetch(`${apiBase}/api/voice/transcribe`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                ...getAuthHeaders(),
              },
              body: JSON.stringify({ audioBase64, mimeType, language: "zh-CN" }),
            });
            const data = (await res.json().catch(() => null)) as { ok?: boolean; text?: string; error?: string } | null;
            if (isUnmountedRef.current) return;
            if (data?.ok && data.text?.trim()) {
              const spoken = data.text.trim();
              const prefixBefore = draft;
              setDraft((prev) => mergeVoiceText(prev, spoken));
              setVoiceHint(null);
              textareaRef.current?.focus();
              void runVoiceAutoPolish(prefixBefore, spoken);
            } else if (data?.ok) {
              showTransientVoiceHint("未识别到清晰文字");
            } else {
              showTransientVoiceHint(data?.error || "语音转文字失败", 3200);
            }
          } catch {
            if (!isUnmountedRef.current) {
              showTransientVoiceHint("连接语音服务失败", 2800);
            }
          } finally {
            if (!isUnmountedRef.current) {
              setVoiceTranscribing(false);
            }
          }
        };
        reader.onerror = () => {
          if (!isUnmountedRef.current) {
            setVoiceTranscribing(false);
            showTransientVoiceHint("音频编码失败");
          }
        };
        reader.readAsDataURL(blob);
      };

      recorder.start();
      setVoiceActive(true);
      setVoiceHint("正在录音，再次点击结束…");
    } catch {
      showTransientVoiceHint("无法访问麦克风，请检查浏览器权限");
    }
  };

  const attachedMeta = attachedCapsule ? kindMeta(attachedCapsule.targetKind) : null;

  const replyPreviewText = useMemo(() => {
    if (!replyingTo) return "";
    const sender =
      replyingTo.senderName ??
      (replyingTo.role === "user" ? "我" : replyingTo.role === "bot" ? "AI" : "系统");
    const snippet = (replyingTo.text ?? "").replace(/\s+/g, " ").trim() || "[附件]";
    return `回复 ${sender}：${snippet}`;
  }, [replyingTo]);

  return (
    <div
      className="tp-composer-safe-bottom"
      style={{
        background: "var(--m-canvas)",
        position: "relative",
        zIndex: topDrawer ? 50 : undefined,
      }}
    >
      {/* Context Doc/Sheet Picker Popover */}
      {pickerOpen && !disabled && (
        <div
          style={{
            margin: "0 12px 6px",
            borderRadius: 18,
            padding: 6,
            background: "var(--m-surface)",
            border: "1px solid var(--m-border)",
            boxShadow: "0 8px 24px rgba(0, 0, 0, 0.08)",
            maxHeight: 176,
            overflowY: "auto",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "4px 8px 6px",
              fontSize: 11.5,
              fontWeight: 600,
              color: "var(--m-ink-3)",
            }}
          >
            <span>附加文档或表格上下文</span>
            <button
              type="button"
              onClick={() => setPickerOpen(false)}
              style={{ border: "none", background: "transparent", color: "var(--m-ink-3)", cursor: "pointer" }}
            >
              <X size={13} />
            </button>
          </div>
          {docs.length === 0 ? (
            <div style={{ padding: "8px 10px", fontSize: 12.5, color: "var(--m-ink-3)" }}>暂无可引用文档</div>
          ) : (
            docs.slice(0, 8).map((d) => {
              const meta = kindMeta(d.kind);
              const Icon = meta.Icon;
              return (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => {
                    setAttachedCapsule({
                      targetKind: d.kind === "sheet" ? "sheet" : d.kind === "code" ? "local_file" : "doc",
                      targetId: d.id,
                      title: d.title,
                      selectionLabel: d.kind === "sheet" ? "A1:E8" : undefined,
                    });
                    setPickerOpen(false);
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    width: "100%",
                    padding: "8px 9px",
                    borderRadius: 11,
                    border: "none",
                    background: "transparent",
                    color: "var(--m-ink)",
                    fontSize: 13,
                    textAlign: "left",
                    cursor: "pointer",
                  }}
                >
                  <Icon size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                  <span style={{ fontSize: 11.5, color: "var(--m-ink-3)", flexShrink: 0 }}>{meta.label}</span>
                  <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 500 }}>
                    {d.title}
                  </span>
                </button>
              );
            })
          )}
        </div>
      )}

      {/* Redesigned @Mention Autocomplete Popover (#12) */}
      {mentionMatch && (
        <div
          style={{
            margin: "0 12px 8px",
            borderRadius: 16,
            border: "1px solid var(--m-border)",
            background: "var(--m-surface)",
            boxShadow: "0 10px 30px rgba(0, 0, 0, 0.12), 0 2px 8px rgba(0, 0, 0, 0.05)",
            overflow: "hidden",
            maxHeight: 236,
            overflowY: "auto",
          }}
        >
          {mentionMatch.list.slice(0, 8).map((c, idx) => {
            const busyElsewhere = Boolean(c.busyElsewhere);
            return (
              <button
                key={c.id}
                type="button"
                disabled={busyElsewhere}
                aria-disabled={busyElsewhere}
                onClick={() => {
                  if (busyElsewhere) return;
                  insertCanonicalMention(c.name);
                }}
                className="tp-tap"
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "9px 12px",
                  border: "none",
                  borderTop: idx > 0 ? "0.5px solid var(--m-hairline)" : "none",
                  background: "transparent",
                  color: "var(--m-ink)",
                  textAlign: "left",
                  opacity: busyElsewhere ? 0.45 : 1,
                  cursor: busyElsewhere ? "not-allowed" : "pointer",
                  minHeight: 44,
                }}
              >
                <div style={{ flexShrink: 0, display: "inline-flex" }}>
                  {c.bot ? (
                    <BotAvatar bot={c.bot} size={28} showBusyDot={!busyElsewhere} />
                  ) : (
                    <PersonAvatar name={c.name} avatarUrl={c.avatarUrl} size={28} />
                  )}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 13.5,
                      fontWeight: 620,
                      color: "var(--m-ink)",
                      lineHeight: 1.2,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {c.name}
                  </div>
                  <div
                    style={{
                      fontSize: 11.5,
                      color: "var(--m-ink-3)",
                      lineHeight: 1.25,
                      marginTop: 1.5,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {busyElsewhere ? "在别处忙碌" : c.subtitle}
                  </div>
                </div>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 550,
                    color: "var(--m-ink-3)",
                    flexShrink: 0,
                  }}
                >
                  @{c.name}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Floating Rounded Composer Card (with optional integrated upward-growing drawer) */}
      <div
        className="tp-composer-card"
        style={{
          opacity: disabled ? 0.65 : 1,
          overflow: "hidden",
        }}
      >
        {topDrawer && (
          <div className="tp-hairline-b" style={{ margin: "-2px -2px 4px", paddingBottom: 2 }}>
            {topDrawer}
          </div>
        )}
        {recipientBot && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              margin: topDrawer ? "0 -11px 0 -14px" : "-10px -11px 0 -14px",
              padding: "6px 12px 5px",
              borderBottom: "0.5px solid rgba(15, 23, 42, 0.06)",
            }}
          >
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                minWidth: 0,
                flex: 1,
                overflow: "hidden",
              }}
            >
              <span
                style={{
                  fontSize: 11,
                  color: "#A1A1AA",
                  lineHeight: 1.25,
                  flexShrink: 0,
                }}
              >
                发给
              </span>
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: "#18181B",
                  lineHeight: 1.25,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {recipientBot.name}
              </span>
            </div>
            <button
              type="button"
              aria-label={`切换 ${recipientBot.name} 模型`}
              onClick={(e) => {
                e.stopPropagation();
                onPressRecipientModel?.();
              }}
              className="tp-tap"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 3,
                padding: "2px 8px",
                minHeight: 20,
                borderRadius: 999,
                border: "none",
                background: "#F4F4F5",
                color: "#18181B",
                fontSize: 11,
                fontWeight: 500,
                lineHeight: 1.25,
                flexShrink: 0,
                maxWidth: "56%",
                cursor: "pointer",
              }}
            >
              <span
                style={{
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {recipientBot.modelLabel}
              </span>
              <ChevronDown size={11} strokeWidth={2} style={{ color: "#71717A", flexShrink: 0 }} />
            </button>
          </div>
        )}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          disabled={disabled}
          accept="image/*,.pdf,.txt,.md,.json,.csv,.zip,.ts,.tsx,.js,.py"
          style={{ display: "none" }}
          onChange={(e) => void handleFileChange(e)}
        />

        {/* Compact Reply-To Strip */}
        {replyingTo && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              padding: "3px 8px",
              borderLeft: "2px solid var(--m-ink)",
              color: "var(--m-ink-2)",
              fontSize: 12,
            }}
          >
            <span
              style={{
                flex: 1,
                minWidth: 0,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {replyPreviewText}
            </span>
            <button
              type="button"
              aria-label="取消回复"
              onClick={() => onCancelReply?.()}
              style={{
                border: "none",
                background: "transparent",
                color: "var(--m-ink-3)",
                padding: 0,
                display: "inline-flex",
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <X size={13} />
            </button>
          </div>
        )}

        {/* Pending Uploaded Attachments Strip */}
        {(pendingAttachments.length > 0 || uploading) && (
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {uploading && (
              <span style={{ fontSize: 11.5, color: "var(--m-ink-3)", padding: "2px 6px" }}>正在上传附件…</span>
            )}
            {pendingAttachments.map((att) => (
              <span
                key={att.id}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  height: 26,
                  padding: "0 8px 0 10px",
                  borderRadius: 999,
                  background: "var(--m-subtle)",
                  color: "var(--m-ink)",
                  fontSize: 12,
                  fontWeight: 550,
                  maxWidth: 180,
                }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{att.name}</span>
                <button
                  type="button"
                  onClick={() => setPendingAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                  style={{ border: "none", background: "transparent", color: "var(--m-ink-3)", padding: 0, display: "inline-flex", cursor: "pointer" }}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}

        {/* Detachable Context Pill */}
        {attachedCapsule && attachedMeta && (
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                height: 26,
                padding: "0 9px 0 10px",
                borderRadius: 999,
                background: "var(--m-subtle)",
                color: "var(--m-ink)",
                fontSize: 12,
                fontWeight: 550,
                maxWidth: "100%",
              }}
            >
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                关于 {attachedMeta.label} · {attachedCapsule.title}
                {attachedCapsule.selectionLabel ? ` · ${attachedCapsule.selectionLabel}` : ""}
              </span>
              <button
                type="button"
                aria-label="移除上下文"
                onClick={() => setAttachedCapsule(null)}
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  padding: 0,
                  display: "inline-flex",
                  alignItems: "center",
                  cursor: "pointer",
                }}
              >
                <X size={13} />
              </button>
            </span>

            <button
              type="button"
              aria-label="切换引用文档"
              onClick={() => setPickerOpen(!pickerOpen)}
              style={{
                width: 24,
                height: 24,
                borderRadius: 999,
                border: "none",
                background: "var(--m-subtle)",
                color: "var(--m-ink-2)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <Plus size={13} />
            </button>
          </div>
        )}

        {/* Auto-Growing Textarea */}
        <textarea
          ref={textareaRef}
          rows={1}
          disabled={disabled}
          value={draft}
          onChange={(e) => {
            const nextVal = e.target.value;
            setDraft(nextVal);
            if (nextVal.trim().length > 0) {
              notifyTyping();
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={disabled ? (disabledHint ?? "当前会话仅可查看历史记录") : `给 ${threadTitle} 发消息…`}
          style={{
            width: "100%",
            border: "none",
            outline: "none",
            resize: "none",
            background: "transparent",
            color: "var(--m-ink)",
            fontSize: 15,
            lineHeight: 1.5,
            padding: "2px 0",
            fontFamily: "inherit",
            maxHeight: 108,
          }}
        />

        {/* Bottom Row: Attach / Image / Mic / 讨论·派单 Toggle / Soft-Red Stop / Circular Send */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0, flex: 1 }}>
            <button
              type="button"
              disabled={disabled}
              aria-label="添加文档上下文"
              onClick={() => setPickerOpen(!pickerOpen)}
              style={{
                width: 26,
                height: 26,
                borderRadius: 999,
                border: "none",
                background: pickerOpen ? "var(--m-subtle)" : "transparent",
                color: pickerOpen ? "var(--m-ink)" : "var(--m-ink-3)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 0,
                cursor: disabled ? "default" : "pointer",
                flexShrink: 0,
              }}
            >
              <Paperclip size={15} strokeWidth={1.8} />
            </button>

            {onUploadAttachment && (
              <button
                type="button"
                disabled={disabled}
                aria-label="发送图片或文件"
                onClick={() => fileInputRef.current?.click()}
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 999,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink-3)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  padding: 0,
                  cursor: disabled ? "default" : "pointer",
                  flexShrink: 0,
                }}
              >
                <ImagePlus size={15} strokeWidth={1.8} />
              </button>
            )}

            <button
              type="button"
              disabled={disabled || voiceTranscribing}
              aria-label={voiceActive ? "停止语音输入" : "语音输入"}
              onClick={() => void toggleVoiceInput()}
              style={{
                width: 26,
                height: 26,
                borderRadius: 999,
                border: "none",
                background: voiceActive ? "rgba(220, 38, 38, 0.14)" : "transparent",
                color: voiceActive ? "#DC2626" : "var(--m-ink-3)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 0,
                cursor: disabled || voiceTranscribing ? "default" : "pointer",
                flexShrink: 0,
              }}
            >
              {voiceTranscribing ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Mic size={15} strokeWidth={1.8} />
              )}
            </button>

            {(voiceActive || voiceTranscribing || voiceHint || polishedUndoRaw) && (
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                {(voiceActive || voiceTranscribing || voiceHint) && (
                  <span
                    style={{
                      fontSize: 11,
                      color: voiceActive ? "#DC2626" : "var(--m-ink-3)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {voiceHint ?? (voiceTranscribing ? "正在转文字…" : "正在聆听…")}
                  </span>
                )}
                {!voiceActive && !voiceTranscribing && polishedUndoRaw && (
                  <button
                    type="button"
                    onClick={() => {
                      setDraft(polishedUndoRaw);
                      setPolishedUndoRaw(null);
                    }}
                    style={{
                      padding: "2px 8px",
                      borderRadius: 999,
                      border: "0.5px solid #E4E4E7",
                      background: "#FAFAFA",
                      color: "#52525B",
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                    }}
                  >
                    已润色 · 还原原文
                  </button>
                )}
              </div>
            )}
            {!voiceActive && !voiceTranscribing && !voiceHint && !disabled && threadKind !== "friend_dm" && onOpenPermissionSheet && (() => {
              const effPerm = normalizeMobilePermissionMode(permissionMode);
              const permLabel =
                effPerm === "discuss"
                  ? "讨论模式"
                  : effPerm === "review_each"
                    ? "每步必审"
                    : effPerm === "full_auto"
                      ? "完全放行"
                      : "默认";
              return (
              <button
                type="button"
                aria-label="切换执行权限模式"
                onClick={onOpenPermissionSheet}
                className="tp-tap"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  height: 26,
                  minHeight: 26,
                  padding: "0 9px",
                  borderRadius: 999,
                  border:
                    effPerm === "discuss" || effPerm === "review_each"
                      ? "0.5px solid var(--m-capsule-bg)"
                      : "0.5px solid var(--m-border)",
                  background:
                    effPerm === "discuss"
                      ? "var(--m-capsule-bg)"
                      : effPerm === "full_auto"
                        ? "var(--m-surface)"
                        : "var(--m-subtle)",
                  color:
                    effPerm === "discuss"
                      ? "var(--m-capsule-ink)"
                      : "var(--m-ink)",
                  fontSize: 11.5,
                  fontWeight: 600,
                  whiteSpace: "nowrap",
                  flexShrink: 0,
                  marginLeft: 2,
                  cursor: "pointer",
                }}
              >
                <Shield size={11.5} strokeWidth={1.9} />
                <span>{permLabel}</span>
                <ChevronDown size={11} strokeWidth={2} style={{ opacity: 0.7 }} />
              </button>
              );
            })()}
            {!voiceActive && !voiceTranscribing && !voiceHint && (threadKind === "friend_dm" || !onOpenPermissionSheet) && contextHint && (
              <span
                style={{
                  fontSize: 11,
                  color: "var(--m-ink-3)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  marginLeft: 2,
                }}
              >
                {contextHint}
              </span>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {isBotBusy && onStop && !disabled && (
              <button
                type="button"
                aria-label="停止生成"
                onClick={onStop}
                disabled={stopping}
                className="tp-tap"
                style={{
                  height: 34,
                  minHeight: 34,
                  padding: "0 11px",
                  borderRadius: 999,
                  border: "0.5px solid rgba(220, 38, 38, 0.28)",
                  background: "rgba(220, 38, 38, 0.1)",
                  color: "#DC2626",
                  fontSize: 12,
                  fontWeight: 600,
                  gap: 5,
                  flexShrink: 0,
                  opacity: stopping ? 0.65 : 1,
                }}
              >
                {stopping ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Square size={10} fill="currentColor" />
                )}
                <span>{stopping ? "停止中" : "停止"}</span>
              </button>
            )}
            <button
              type="button"
              aria-label="发送消息"
              onClick={submit}
              disabled={!hasText}
              className="tp-tap"
              style={{
                width: 34,
                minWidth: 34,
                height: 34,
                minHeight: 34,
                borderRadius: 999,
                border: "none",
                background: hasText ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                color: hasText ? "var(--m-capsule-ink)" : "var(--m-ink-muted)",
                flexShrink: 0,
              }}
            >
              <ArrowUp size={16} strokeWidth={2.3} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
