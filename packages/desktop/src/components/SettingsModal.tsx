import type { AiEngineId, EngineAccountStatus } from "@3pace/shared";
import { Modal } from "@3pace/ui";
import { Cloud, Cpu, Database, Mic, Monitor, Shield, ShieldCheck, SlidersHorizontal, Smartphone } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopApi,
  type EnginesStatusResponse,
  type MaskedVaultKeyClient,
  type P2pSyncStatusClient,
  type PairingInfoClient,
  type StorageAndUsageStatsClient,
  type ThreePaceBackupImportResult,
  type UpdaterStatusResponse,
  type UserSettingsClient,
  type VoiceStatusResponse,
} from "../lib/api.ts";
import { applyTtsPrefs } from "../lib/tts.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { useI18n } from "../state/I18nContext.tsx";
import { AiSettingsTab } from "./settings/AiSettingsTab.tsx";
import { CloudSyncSettingsTab } from "./settings/CloudSyncSettingsTab.tsx";
import { ConnectSettingsTab, RemoteControlSettingsTab } from "./settings/ConnectSettingsTab.tsx";
import { DataSettingsTab } from "./settings/DataSettingsTab.tsx";
import { GeneralSettingsTab } from "./settings/GeneralSettingsTab.tsx";
import { SecurityVaultTab } from "./settings/SecurityVaultTab.tsx";
import { SystemPermissionsTab } from "./settings/SystemPermissionsTab.tsx";
import { VoiceSettingsTab } from "./settings/VoiceSettingsTab.tsx";

export type SettingsTab = "general" | "permissions" | "ai" | "connect" | "cloud" | "remote" | "voice" | "security" | "data";

const TABS: Array<{ id: SettingsTab; label: string; Icon: typeof Cpu }> = [
  { id: "general", label: "通用", Icon: SlidersHorizontal },
  { id: "permissions", label: "系统权限", Icon: ShieldCheck },
  { id: "ai", label: "模型与账号", Icon: Cpu },
  { id: "connect", label: "连接与手机", Icon: Smartphone },
  { id: "cloud", label: "云端同步", Icon: Cloud },
  { id: "remote", label: "远程控制", Icon: Monitor },
  { id: "voice", label: "语音", Icon: Mic },
  { id: "security", label: "权限与密钥", Icon: Shield },
  { id: "data", label: "数据", Icon: Database },
];

const FALLBACK_SETTINGS: UserSettingsClient = {
  profile: { name: "", aboutMe: "", launchAtLogin: false },
  appearance: {
    theme: "light",
    sendKey: "enter",
    notifications: true,
    sound: true,
    chatWidth: "normal",
    fontSize: "md",
    density: "comfortable",
  },
  p2p: { relayFallback: true, remoteAccess: true },
  voice: { ttsEnabled: true, ttsAutoRead: false, ttsRate: 1.0, ttsVoice: "", whisperPythonPath: "" },
  security: { readDefaultAllow: true, writeConfirmCard: true, shieldPrivateMem: true },
  ai: { fallbackModel: "", cadencePreview: false, groupTimeoutSec: 90, maxConcurrency: 3 },
};

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

async function fetchEnginesStatusWithForce(force = false): Promise<EnginesStatusResponse | null> {
  if (!force) return desktopApi.fetchEnginesStatus();
  try {
    const res = await fetch(`${API_ORIGIN}/api/engines/status?force=1`);
    if (!res.ok) return null;
    const data = (await res.json()) as EnginesStatusResponse | EngineAccountStatus[];
    if (Array.isArray(data)) return { engines: data };
    return {
      engines: Array.isArray(data.engines) ? data.engines : [],
      defaultEngine: data.defaultEngine,
      telegram: data.telegram,
    };
  } catch {
    return null;
  }
}

function applyAppearancePrefs(appearance: UserSettingsClient["appearance"]): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.fontSize = appearance.fontSize;
  document.documentElement.dataset.density = appearance.density;
  document.documentElement.dataset.chatWidth = appearance.chatWidth;
}

function syncLocalStoragePrefs(settings: UserSettingsClient): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem("3pace-send-key", settings.appearance.sendKey);
  window.localStorage.setItem("3pace-notifications", String(settings.appearance.notifications));
  window.localStorage.setItem("3pace-sound", String(settings.appearance.sound));
  window.localStorage.setItem("3pace-tts-enabled", String(settings.voice.ttsEnabled));
  window.localStorage.setItem("3pace-tts-autoread", String(settings.voice.ttsAutoRead));
}

export function SettingsModal({ defaultTab = "general" }: { defaultTab?: SettingsTab } = {}) {
  const { snapshot, settingsOpen, setSettingsOpen, setMobilePreviewOpen, theme, setTheme, refreshSnapshot } = useAppState();
  const { t } = useI18n();
  const [tab, setTab] = useState<SettingsTab>(defaultTab);

  const [settings, setSettings] = useState<UserSettingsClient>({
    ...FALLBACK_SETTINGS,
    profile: { ...FALLBACK_SETTINGS.profile, name: snapshot.me.name || "" },
    appearance: { ...FALLBACK_SETTINGS.appearance, theme },
  });
  const [vaultKeys, setVaultKeys] = useState<MaskedVaultKeyClient[]>([]);
  const [dataDir, setDataDir] = useState("~/.3pace");
  const [stats, setStats] = useState<StorageAndUsageStatsClient | null>(null);

  // AI state
  const [engines, setEngines] = useState<EngineAccountStatus[]>([]);
  const [enginesLoading, setEnginesLoading] = useState(false);
  const [configEngine, setConfigEngine] = useState<AiEngineId>("claude");
  const configEngineRef = useRef<AiEngineId>("claude");
  const configEngineInitializedRef = useRef(false);
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [defaultModel, setDefaultModel] = useState("");
  const [savingConfig, setSavingConfig] = useState(false);
  const [configFeedback, setConfigFeedback] = useState<string | null>(null);

  // Pairing & P2P Sync state
  const [pairing, setPairing] = useState<PairingInfoClient | null>(null);
  const [p2pSync, setP2pSync] = useState<P2pSyncStatusClient | null>(null);

  // Voice, Updater & Backup Import state
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatusResponse | null>(null);
  const [voiceLoading, setVoiceLoading] = useState(false);
  const [updaterStatus, setUpdaterStatus] = useState<UpdaterStatusResponse | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [updaterFeedback, setUpdaterFeedback] = useState<string | null>(null);
  const [importingBackup, setImportingBackup] = useState(false);
  const [importResult, setImportResult] = useState<ThreePaceBackupImportResult | null>(null);

  // Allow sidebar / menus to open directly to a specific Settings tab (e.g., "connect")
  useEffect(() => {
    const onOpenTab = (ev: Event) => {
      const detail = (ev as CustomEvent<{ tab?: SettingsTab }>).detail;
      if (detail?.tab) setTab(detail.tab);
      setSettingsOpen(true);
    };
    window.addEventListener("3pace:open-settings", onOpenTab);
    return () => window.removeEventListener("3pace:open-settings", onOpenTab);
  }, [setSettingsOpen]);

  const loadCoreSettings = useCallback(async () => {
    const res = await desktopApi.fetchSettings();
    if (res?.settings) {
      setSettings(res.settings);
      setVaultKeys(res.vault ?? []);
      setDataDir(res.dataDir || "~/.3pace");
      setStats(res.stats ?? null);
      applyTtsPrefs({ rate: res.settings.voice.ttsRate, voiceName: res.settings.voice.ttsVoice });
      applyAppearancePrefs(res.settings.appearance);
      syncLocalStoragePrefs(res.settings);
    }
  }, []);

  const loadEnginesStatus = useCallback(async (force = false) => {
    setEnginesLoading(true);
    try {
      const res = await fetchEnginesStatusWithForce(force);
      if (res) {
        setEngines(res.engines);
        let activeEng = configEngineRef.current;
        if (!configEngineInitializedRef.current) {
          configEngineInitializedRef.current = true;
          if (res.defaultEngine) {
            activeEng = res.defaultEngine;
            configEngineRef.current = res.defaultEngine;
            setConfigEngine(res.defaultEngine);
          }
        }
        const matched = res.engines.find((e) => e.engine === activeEng) ?? res.engines[0];
        if (matched) {
          setBaseUrl(matched.baseUrl ?? "");
          setDefaultModel(matched.defaultModel ?? "");
        }
      }
    } finally {
      setEnginesLoading(false);
    }
  }, []);

  const loadPairing = useCallback(async () => {
    const [pInfo, syncSt] = await Promise.all([desktopApi.fetchPairingInfo(), desktopApi.fetchP2pSyncStatus()]);
    if (pInfo) setPairing(pInfo);
    if (syncSt) setP2pSync(syncSt);
  }, []);

  const loadVoice = useCallback(async () => {
    setVoiceLoading(true);
    try {
      const v = await desktopApi.fetchVoiceStatus();
      if (v) setVoiceStatus(v);
    } finally {
      setVoiceLoading(false);
    }
  }, []);

  const loadUpdater = useCallback(async () => {
    const u = await desktopApi.fetchUpdaterStatus();
    if (u) setUpdaterStatus(u);
  }, []);

  useEffect(() => {
    if (!settingsOpen) return;
    void loadCoreSettings();
    if (tab === "ai") void loadEnginesStatus();
    if (tab === "connect") void loadPairing();
    if (tab === "voice") void loadVoice();
    if (tab === "data") void loadUpdater();
  }, [settingsOpen, tab, loadCoreSettings, loadEnginesStatus, loadPairing, loadVoice, loadUpdater]);

  const patchSettings = async (patch: Record<string, unknown>) => {
    const res = await desktopApi.saveSettings(patch);
    if (res.ok && res.settings) {
      setSettings(res.settings);
      applyTtsPrefs({ rate: res.settings.voice.ttsRate, voiceName: res.settings.voice.ttsVoice });
      applyAppearancePrefs(res.settings.appearance);
      syncLocalStoragePrefs(res.settings);
      if ("profile" in patch) await refreshSnapshot();
    }
  };

  const handleSelectEngine = (next: string) => {
    const eng = next as AiEngineId;
    configEngineRef.current = eng;
    configEngineInitializedRef.current = true;
    setConfigEngine(eng);
    const matched = engines.find((e) => e.engine === eng);
    if (matched) {
      setBaseUrl(matched.baseUrl ?? "");
      setDefaultModel(matched.defaultModel ?? "");
    }
    setApiKey("");
    setConfigFeedback(null);
  };

  const handleSaveEngineConfig = async () => {
    setSavingConfig(true);
    setConfigFeedback(null);
    try {
      const res = await desktopApi.saveEngineConfig({
        engine: configEngine,
        defaultEngine: configEngine,
        apiKey: apiKey.trim() || undefined,
        baseUrl: baseUrl.trim() || undefined,
        defaultModel: defaultModel.trim() || undefined,
      });
      if (res.ok) {
        setApiKey("");
        setConfigFeedback("已保存配置并同步到本机引擎服务");
        await loadEnginesStatus(true);
        await refreshSnapshot();
      } else {
        setConfigFeedback(res.error ?? "保存失败，请检查服务端连接");
      }
    } finally {
      setSavingConfig(false);
    }
  };

  const handleExportData = async (): Promise<Record<string, unknown> | null> => {
    const data = await desktopApi.exportRedactedData();
    if (!data) return null;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `3pace-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    return data;
  };

  const handleImportBackup = async (payload: Record<string, unknown>) => {
    setImportingBackup(true);
    setImportResult(null);
    try {
      const result = await desktopApi.importThreePaceBackup(payload);
      setImportResult(result);
      if (result.ok) {
        await Promise.all([refreshSnapshot(), loadCoreSettings()]);
      }
    } finally {
      setImportingBackup(false);
    }
  };

  const handleCheckUpdates = async () => {
    setCheckingUpdate(true);
    setUpdaterFeedback(null);
    try {
      const res = await desktopApi.checkForUpdates();
      setUpdaterFeedback(res.message ?? res.error ?? (res.updateAvailable ? "发现新版本" : "已是最新版本"));
      await loadUpdater();
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleApplyUpdate = async (version?: string) => {
    setApplyingUpdate(true);
    setUpdaterFeedback(null);
    try {
      const res = await desktopApi.applyUpdate(version);
      setUpdaterFeedback(res.message ?? res.error ?? (res.ok ? "更新包已就绪，下次启动生效" : "应用更新失败"));
      await loadUpdater();
    } finally {
      setApplyingUpdate(false);
    }
  };

  const handleResetWorkspace = async () => {
    const ok = await desktopApi.resetLocalData();
    if (ok) {
      setSettingsOpen(false);
      await refreshSnapshot();
    }
  };

  return (
    <Modal open={settingsOpen} onClose={() => setSettingsOpen(false)} title={t("nav.settings", "设置")} widthClass="max-w-[880px]">
      <div className="flex h-[600px] max-h-[80vh] gap-6 overflow-hidden">
        <nav
          className="flex w-[196px] shrink-0 flex-col gap-0.5 pr-4"
          style={{ borderRight: "0.5px solid var(--edge-hairline)" }}
        >
          {TABS.map(({ id, label, Icon }) => {
            const active = tab === id;
            const localizedLabel = id === "general" ? t("settings.general", label) : label;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`tp-row tp-press flex items-center gap-2.5 px-3 py-2 text-left ${active ? "tp-is-active font-medium" : ""}`}
                style={{
                  fontSize: 13.5,
                  fontWeight: active ? 500 : 400,
                  color: active ? "var(--ink-primary)" : "var(--ink-secondary)",
                }}
              >
                <Icon size={15} strokeWidth={1.65} />
                <span>{localizedLabel}</span>
              </button>
            );
          })}
        </nav>

        <div className="flex flex-1 flex-col overflow-y-auto px-2 pb-4">
          {tab === "general" ? (
            <GeneralSettingsTab settings={settings} theme={theme} onChangeTheme={setTheme} onPatch={patchSettings} />
          ) : null}

          {tab === "permissions" ? <SystemPermissionsTab /> : null}

          {tab === "ai" ? (
            <AiSettingsTab
              settings={settings}
              stats={stats}
              engines={engines}
              loading={enginesLoading}
              configEngine={configEngine}
              apiKey={apiKey}
              baseUrl={baseUrl}
              defaultModel={defaultModel}
              saving={savingConfig}
              feedback={configFeedback}
              onReload={(force) => void loadEnginesStatus(Boolean(force))}
              onSelectEngine={handleSelectEngine}
              onApiKeyChange={setApiKey}
              onBaseUrlChange={setBaseUrl}
              onDefaultModelChange={setDefaultModel}
              onSaveEngine={() => void handleSaveEngineConfig()}
              onPatchSettings={patchSettings}
            />
          ) : null}

          {tab === "connect" ? (
            <ConnectSettingsTab
              settings={settings}
              pairing={pairing}
              p2pSync={p2pSync}
              irohNodeId={snapshot.me.irohNodeId}
              onOpenMobilePreview={() => {
                setSettingsOpen(false);
                setMobilePreviewOpen(true);
              }}
              onOpenRemoteControl={() => setTab("remote")}
              onRefreshPairing={() => void loadPairing()}
              onPatchSettings={patchSettings}
            />
          ) : null}

          {tab === "cloud" ? <CloudSyncSettingsTab /> : null}

          {tab === "remote" ? <RemoteControlSettingsTab /> : null}

          {tab === "voice" ? (
            <VoiceSettingsTab
              settings={settings}
              voiceStatus={voiceStatus}
              loading={voiceLoading}
              onReload={() => void loadVoice()}
              onPatchSettings={patchSettings}
            />
          ) : null}

          {tab === "security" ? (
            <SecurityVaultTab
              settings={settings}
              vaultKeys={vaultKeys}
              onPatchSettings={patchSettings}
              onAddKey={async (name, value) => {
                const res = await desktopApi.upsertVaultKey(name, value);
                if (res.ok && res.keys) {
                  setVaultKeys(res.keys);
                  return null;
                }
                return res.error ?? "保存密钥失败";
              }}
              onDeleteKey={async (id) => {
                const res = await desktopApi.deleteVaultKey(id);
                if (res.ok && res.keys) setVaultKeys(res.keys);
              }}
            />
          ) : null}

          {tab === "data" ? (
            <DataSettingsTab
              dataDir={dataDir}
              stats={stats}
              updaterStatus={updaterStatus}
              checkingUpdate={checkingUpdate}
              applyingUpdate={applyingUpdate}
              updaterFeedback={updaterFeedback}
              importing={importingBackup}
              importResult={importResult}
              onExportData={handleExportData}
              onImportBackup={handleImportBackup}
              onCheckUpdates={() => void handleCheckUpdates()}
              onApplyUpdate={(v) => void handleApplyUpdate(v)}
              onResetWorkspace={handleResetWorkspace}
            />
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
