import type { TtsVoiceOption } from "@3pace/shared";
import { Button, SegmentedControl, SelectMenu, Switch } from "@3pace/ui";
import { Check, RefreshCw, Square, Volume2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { desktopApi, type UserSettingsClient, type VoiceStatusResponse } from "../../lib/api.ts";
import { applyTtsPrefs, getSpeakingMessageId, subscribeTts, toggleSpeakMessage } from "../../lib/tts.ts";
import { isVoiceStreamWsEnabled, setVoiceStreamWsEnabled } from "../../lib/voiceStreamApi.ts";
import { SettingsGroup, SettingsRow } from "./SettingsRow.tsx";

const PREVIEW_ID = "voice_preview";
const PREVIEW_TEXT = "你好，我是 3pace 的语音助手，当前使用自然普通话神经网络音色。";

function formatVoiceEngineLabel(engine?: string): string {
  switch (engine) {
    case "apple-speech":
      return "Apple 原生语音识别（免费免 API）";
    case "local-whisper":
      return "本地内置 Whisper";
    case "faster-whisper":
      return "Faster-Whisper";
    case "whisper-python":
      return "Python Whisper";
    case "whisper-cli":
      return "Whisper CLI";
    case "openai-whisper":
      return "OpenAI Whisper API";
    default:
      return engine || "未知引擎";
  }
}

const FALLBACK_NEURAL_VOICES: TtsVoiceOption[] = [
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
    id: "macos:Tingting",
    name: "婷婷 (离线)",
    lang: "zh-CN",
    gender: "female",
    provider: "macos_say",
    description: "本机离线普通话",
  },
];

export function VoiceSettingsTab({
  settings,
  voiceStatus,
  loading,
  onReload,
  onPatchSettings,
}: {
  settings: UserSettingsClient;
  voiceStatus: VoiceStatusResponse | null;
  loading: boolean;
  onReload: () => void;
  onPatchSettings: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const [neuralVoices, setNeuralVoices] = useState<TtsVoiceOption[]>(FALLBACK_NEURAL_VOICES);
  const [defaultVoiceId, setDefaultVoiceId] = useState<string>("zh-CN-XiaoxiaoNeural");
  const [speakingId, setSpeakingId] = useState<string | null>(() => getSpeakingMessageId());
  const [whisperPath, setWhisperPath] = useState(settings.voice.whisperPythonPath);
  const [savedPath, setSavedPath] = useState(false);
  const [wsStreamEnabled, setWsStreamEnabled] = useState<boolean>(() => isVoiceStreamWsEnabled());

  useEffect(() => {
    setWhisperPath(settings.voice.whisperPythonPath);
  }, [settings.voice.whisperPythonPath]);

  useEffect(() => {
    return subscribeTts(() => {
      setSpeakingId(getSpeakingMessageId());
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    void desktopApi.fetchTtsVoices().then((res) => {
      if (cancelled || !res) return;
      if (Array.isArray(res.voices) && res.voices.length > 0) {
        setNeuralVoices(res.voices);
      }
      if (res.defaultVoice) {
        setDefaultVoiceId(res.defaultVoice);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const effectiveVoiceId = useMemo(() => {
    const saved = (settings.voice.ttsVoice || "").trim();
    if (saved && neuralVoices.some((v) => v.id === saved)) {
      return saved;
    }
    return defaultVoiceId || neuralVoices[0]?.id || "zh-CN-XiaoxiaoNeural";
  }, [settings.voice.ttsVoice, neuralVoices, defaultVoiceId]);

  const selectedVoiceOption = useMemo(
    () => neuralVoices.find((v) => v.id === effectiveVoiceId) ?? neuralVoices[0] ?? null,
    [neuralVoices, effectiveVoiceId],
  );

  const selectOptions = useMemo(
    () =>
      neuralVoices.map((v) => ({
        value: v.id,
        label: `${v.name} · ${v.description}`,
      })),
    [neuralVoices],
  );

  const rateKey = String(
    [0.8, 1.0, 1.2, 1.4].reduce((best, cur) =>
      Math.abs(cur - settings.voice.ttsRate) < Math.abs(best - settings.voice.ttsRate) ? cur : best,
    ),
  );

  const handleVoiceChange = async (nextVoiceId: string) => {
    applyTtsPrefs({ voiceName: nextVoiceId, rate: settings.voice.ttsRate });
    await onPatchSettings({ voice: { ttsVoice: nextVoiceId } });
  };

  const handleRateChange = async (nextRateStr: string) => {
    const rate = Number(nextRateStr);
    applyTtsPrefs({ voiceName: effectiveVoiceId, rate });
    await onPatchSettings({ voice: { ttsRate: rate } });
  };

  const handlePreviewVoice = () => {
    applyTtsPrefs({ voiceName: effectiveVoiceId, rate: settings.voice.ttsRate });
    toggleSpeakMessage(PREVIEW_ID, PREVIEW_TEXT);
  };

  const saveWhisperPath = async () => {
    const trimmed = whisperPath.trim();
    if (trimmed === settings.voice.whisperPythonPath) return;
    await onPatchSettings({ voice: { whisperPythonPath: trimmed } });
    setSavedPath(true);
    setTimeout(() => setSavedPath(false), 1400);
  };

  const isPreviewing = speakingId === PREVIEW_ID;

  return (
    <div className="flex flex-col gap-6">
      <SettingsGroup
        title="神经网络语音朗读"
        hint="默认使用普通话神经网络音色，离线自动回退至本机婷婷普通话"
      >
        <SettingsRow
          title="启用回复朗读"
          description="允许在消息气泡中一键朗读 Bot 回复"
          control={
            <Switch
              checked={settings.voice.ttsEnabled}
              onChange={(v) => {
                window.localStorage.setItem("3pace-tts-enabled", String(v));
                void onPatchSettings({ voice: { ttsEnabled: v } });
              }}
            />
          }
        />
        <SettingsRow
          title="自动朗读最新回复"
          description="Bot 回复完成后自动播报，适合免手操作"
          control={
            <Switch
              checked={settings.voice.ttsAutoRead}
              onChange={(v) => {
                window.localStorage.setItem("3pace-tts-autoread", String(v));
                void onPatchSettings({ voice: { ttsAutoRead: v } });
              }}
            />
          }
        />
        <SettingsRow
          title="语速"
          control={
            <SegmentedControl
              value={rateKey}
              onChange={(v) => void handleRateChange(v)}
              options={[
                { value: "0.8", label: "0.8×" },
                { value: "1", label: "1.0×" },
                { value: "1.2", label: "1.2×" },
                { value: "1.4", label: "1.4×" },
              ]}
            />
          }
        />
        <SettingsRow
          title="神经网络音色"
          description={
            selectedVoiceOption
              ? `${selectedVoiceOption.provider === "macos_say" ? "macOS 本机离线引擎" : "Edge Neural 语音引擎"} · ${selectedVoiceOption.lang}`
              : "选择普通话或英文自然神经网络音色"
          }
          control={
            <div className="flex flex-wrap items-center justify-end gap-2">
              <div style={{ width: 224 }}>
                <SelectMenu
                  value={effectiveVoiceId}
                  onChange={(v) => void handleVoiceChange(v)}
                  options={selectOptions}
                />
              </div>
              <Button
                size="xs"
                variant={isPreviewing ? "primary" : "secondary"}
                onClick={handlePreviewVoice}
              >
                {isPreviewing ? (
                  <>
                    <Square size={11} /> 停止试听
                  </>
                ) : (
                  <>
                    <Volume2 size={12} /> 试听当前音色
                  </>
                )}
              </Button>
            </div>
          }
        />
      </SettingsGroup>

      <SettingsGroup title="语音输入">
        <SettingsRow
          title="语音听写引擎"
          description={
            voiceStatus?.ready
              ? `已就绪 · ${formatVoiceEngineLabel(voiceStatus.engine)}${voiceStatus.pythonPath ? ` (${voiceStatus.pythonPath})` : ""}`
              : voiceStatus?.hasOpenAiFallback
                ? "未检测到本地语音引擎，将回退至 OpenAI 语音识别"
                : "未检测到本机语音识别环境"
          }
          control={
            <Button size="xs" variant="ghost" onClick={onReload} disabled={loading}>
              <RefreshCw size={12} className={loading ? "animate-spin" : ""} /> 重新检测
            </Button>
          }
        />
        <SettingsRow
          title="实时流式语音听写 (WebSocket)"
          description="优先通过 /api/voice/stream 流式传输 PCM16 音频并支持实时 VAD 与打断，不可用时自动回退至批量转写"
          control={
            <Switch
              checked={wsStreamEnabled}
              onChange={(v) => {
                setWsStreamEnabled(v);
                setVoiceStreamWsEnabled(v);
              }}
            />
          }
        />
        <SettingsRow
          title="自定义 Python / Whisper 路径"
          description="留空时自动检测系统路径或虚拟环境"
          control={
            <div className="flex items-center gap-2">
              {savedPath ? (
                <span className="flex items-center gap-0.5" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                  <Check size={12} /> 已保存
                </span>
              ) : null}
              <input
                value={whisperPath}
                onChange={(e) => setWhisperPath(e.target.value)}
                onBlur={() => void saveWhisperPath()}
                onKeyDown={(e) => e.key === "Enter" && void saveWhisperPath()}
                placeholder="/opt/homebrew/bin/python3"
                className="tp-input font-mono-code"
                style={{ width: 230, height: 32, fontSize: 12 }}
              />
            </div>
          }
        />
      </SettingsGroup>
    </div>
  );
}
