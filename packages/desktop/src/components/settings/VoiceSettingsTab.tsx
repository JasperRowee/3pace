import { Button, SegmentedControl, SelectMenu, Switch } from "@3pace/ui";
import { Check, RefreshCw, Volume2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { UserSettingsClient, VoiceStatusResponse } from "../../lib/api.ts";
import { isCantoneseVoice, normalizeVoiceLang, speakText } from "../../lib/tts.ts";
import { SettingsGroup, SettingsRow } from "./SettingsRow.tsx";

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
  const [voices, setVoices] = useState<Array<{ value: string; label: string }>>([{ value: "", label: "系统默认" }]);
  const [whisperPath, setWhisperPath] = useState(settings.voice.whisperPythonPath);
  const [savedPath, setSavedPath] = useState(false);

  useEffect(() => {
    setWhisperPath(settings.voice.whisperPythonPath);
  }, [settings.voice.whisperPythonPath]);

  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const load = () => {
      const list = window.speechSynthesis.getVoices();
      const scoreVoice = (v: SpeechSynthesisVoice): number => {
        const normLang = normalizeVoiceLang(v.lang);
        const isMandarinCn =
          normLang === "zh-cn" || normLang.startsWith("zh-cn") || normLang.startsWith("cmn-hans");
        if (
          isMandarinCn &&
          /ting[- ]?ting|婷婷|xiaoxiao|晓晓|yunjian|yunxi|siri|li-mu|yu-shu/i.test(v.name || "")
        ) {
          return 0;
        }
        if (isMandarinCn) return 1;
        if (normLang.startsWith("zh-tw") || normLang.startsWith("zh-sg")) return 2;
        if (normLang.startsWith("zh")) return 3;
        return 4;
      };

      const filtered = list
        .filter((v) => {
          const normLang = normalizeVoiceLang(v.lang);
          return /^(zh|cmn|en)\b/i.test(normLang) && !isCantoneseVoice(v);
        })
        .sort((a, b) => scoreVoice(a) - scoreVoice(b) || a.name.localeCompare(b.name))
        .slice(0, 24);

      setVoices([
        { value: "", label: "系统默认 (普通话优先)" },
        ...filtered.map((v) => {
          const normLang = normalizeVoiceLang(v.lang);
          const displayLang = (v.lang || "").replace(/_/g, "-");
          const isMandarinCn =
            normLang === "zh-cn" || normLang.startsWith("zh-cn") || normLang.startsWith("cmn-hans");
          return {
            value: v.name,
            label: isMandarinCn
              ? `${v.name} · 普通话 (${displayLang})`
              : `${v.name} (${displayLang})`,
          };
        }),
      ]);
    };
    load();
    window.speechSynthesis.addEventListener?.("voiceschanged", load);
    return () => {
      window.speechSynthesis.removeEventListener?.("voiceschanged", load);
    };
  }, []);

  const rateKey = String(
    [0.8, 1.0, 1.2, 1.4].reduce((best, cur) =>
      Math.abs(cur - settings.voice.ttsRate) < Math.abs(best - settings.voice.ttsRate) ? cur : best,
    ),
  );

  const saveWhisperPath = async () => {
    const trimmed = whisperPath.trim();
    if (trimmed === settings.voice.whisperPythonPath) return;
    await onPatchSettings({ voice: { whisperPythonPath: trimmed } });
    setSavedPath(true);
    setTimeout(() => setSavedPath(false), 1400);
  };

  return (
    <div className="flex flex-col gap-6">
      <SettingsGroup title="语音朗读">
        <SettingsRow
          title="启用回复朗读"
          description="允许在消息气泡中一键朗读 Bot 回复"
          control={
            <Switch
              checked={settings.voice.ttsEnabled}
              onChange={(v) => void onPatchSettings({ voice: { ttsEnabled: v } })}
            />
          }
        />
        <SettingsRow
          title="自动朗读最新回复"
          description="Bot 回复完成后自动播报，适合免手操作"
          control={
            <Switch
              checked={settings.voice.ttsAutoRead}
              onChange={(v) => void onPatchSettings({ voice: { ttsAutoRead: v } })}
            />
          }
        />
        <SettingsRow
          title="语速"
          control={
            <SegmentedControl
              value={rateKey}
              onChange={(v) => void onPatchSettings({ voice: { ttsRate: Number(v) } })}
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
          title="音色"
          control={
            <div className="flex items-center gap-2">
              <div style={{ width: 200 }}>
                <SelectMenu
                  value={settings.voice.ttsVoice}
                  onChange={(v) => void onPatchSettings({ voice: { ttsVoice: v } })}
                  options={voices}
                />
              </div>
              <Button size="xs" variant="secondary" onClick={() => speakText("你好，这是 3pace 语音朗读试听。", "settings-preview")}>
                <Volume2 size={12} /> 试听
              </Button>
            </div>
          }
        />
      </SettingsGroup>

      <SettingsGroup title="语音输入">
        <SettingsRow
          title="本地 Whisper 听写"
          description={
            voiceStatus?.ready
              ? `已就绪 · ${voiceStatus.engine}${voiceStatus.pythonPath ? ` (${voiceStatus.pythonPath})` : ""}`
              : voiceStatus?.hasOpenAiFallback
                ? "未检测到本地 Whisper，将回退至 OpenAI 语音识别"
                : "未检测到本机 Whisper 环境"
          }
          control={
            <Button size="xs" variant="ghost" onClick={onReload} disabled={loading}>
              <RefreshCw size={12} className={loading ? "animate-spin" : ""} /> 重新检测
            </Button>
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
