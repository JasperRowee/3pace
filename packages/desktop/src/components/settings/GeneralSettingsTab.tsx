import type { AboutMeCategory, AboutMeMemoryItem, LanguagePackPayload } from "@3pace/shared";
import { Button, SegmentedControl, Switch, cn } from "@3pace/ui";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  Loader2,
  PackageOpen,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  desktopApi,
  type RuntimeActiveJobsResponse,
  type UpdaterDownloadState,
  type UpdaterStatusResponse,
  type UserSettingsClient,
} from "../../lib/api.ts";
import { RestartProtectionModal } from "../RestartProtectionModal.tsx";
import type { ThemeMode } from "../../state/AppStateContext.tsx";
import { useI18n } from "../../state/I18nContext.tsx";
import { SettingsGroup, SettingsRow } from "./SettingsRow.tsx";

const VOICE_POLISH_ENABLED_KEY = "3pace:voice-polish-enabled";
const VOICE_POLISH_MODEL_KEY = "3pace:voice-polish-model";

const VOICE_POLISH_MODEL_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "auto_cheapest", label: "自动选择最便宜快模型 · 最低思考强度（推荐）" },
  { value: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen ($0.75/1M)" },
  { value: "claude-haiku-5-5", label: "Claude Haiku 5.5 ($0.80/1M)" },
  { value: "gpt-6.1-terra", label: "GPT-6.1 Terra ($1.00/1M)" },
];

const TURN_TIMEOUT_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: "不限时（默认 · 手动停止）" },
  { value: 180, label: "3 分钟" },
  { value: 300, label: "5 分钟" },
  { value: 600, label: "10 分钟" },
];

type WorkerDefaultTier = "T1" | "T2" | "T3" | "T4";

const WORKER_DEFAULT_TIER_OPTIONS: Array<{ value: WorkerDefaultTier; label: string }> = [
  { value: "T1", label: "T1 旗舰" },
  { value: "T2", label: "T2 次旗舰" },
  { value: "T3", label: "T3 主力（推荐）" },
  { value: "T4", label: "T4 轻量" },
];

const CATEGORIES: Array<{
  id: AboutMeCategory;
  label: string;
  placeholder: string;
  hint: string;
}> = [
  {
    id: "identity",
    label: "身份与角色",
    placeholder: "例如：我是跨境支付架构负责人，主要负责核心清算与稳定性",
    hint: "你的职责、业务背景与专业领域",
  },
  {
    id: "preference",
    label: "沟通偏好",
    placeholder: "例如：结论先行，优先用精炼中文与要点列表，少说客套话",
    hint: "语气、详略程度、语言与输出格式偏好",
  },
  {
    id: "workspace",
    label: "常用项目与工具",
    placeholder: "例如：主力栈是 TypeScript + pnpm monorepo，默认使用 macOS",
    hint: "技术栈、常用软件、代码仓库约定",
  },
  {
    id: "taboo",
    label: "明确禁忌",
    placeholder: "例如：严禁未经确认执行 git push --force 或改动线上环境变量",
    hint: "绝对禁止 Bot 自行越界或输出的行为",
  },
];

function inferCategoryFromLine(line: string): AboutMeCategory {
  if (/不要|禁止|严禁|不准|忌|切勿|never|don't/i.test(line)) return "taboo";
  if (/偏好|喜欢|精炼|简洁|中文|英文|语气|格式|结论|列表|废话/.test(line)) return "preference";
  if (/项目|目录|仓库|工具|技术栈|pnpm|npm|git|mac|typescript|python|ide/i.test(line)) return "workspace";
  return "identity";
}

function parseAboutMeIntoItems(rawAboutMe: string): AboutMeMemoryItem[] {
  const text = rawAboutMe.trim();
  if (!text) return [];

  const lines = text.split(/\r?\n/);
  const items: AboutMeMemoryItem[] = [];
  let currentCat: AboutMeCategory | null = null;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) continue;

    // Detect section headers compiled earlier: e.g. "[身份与角色]" or "## 沟通偏好"
    const headerClean = trimmed.replace(/^\[|\]$/g, "").replace(/^#+\s*/, "").trim();
    const matchedCat = CATEGORIES.find((c) => headerClean === c.label || headerClean.startsWith(c.label));
    if (matchedCat && (trimmed.startsWith("[") || trimmed.startsWith("#"))) {
      currentCat = matchedCat.id;
      continue;
    }

    const cleanContent = trimmed.replace(/^[-*•]\s+/, "").replace(/^\d+[.)]\s+/, "").trim();
    if (!cleanContent) continue;

    items.push({
      id: `mem_${i}_${Math.random().toString(36).slice(2, 7)}`,
      category: currentCat ?? inferCategoryFromLine(cleanContent),
      content: cleanContent,
      enabled: true,
    });
  }

  return items;
}

function compileAboutMe(items: AboutMeMemoryItem[]): string {
  const sections: string[] = [];
  for (const cat of CATEGORIES) {
    const active = items.filter((it) => it.category === cat.id && it.enabled && it.content.trim().length > 0);
    if (active.length > 0) {
      sections.push(`[${cat.label}]\n${active.map((it) => `- ${it.content.trim()}`).join("\n")}`);
    }
  }
  return sections.join("\n\n");
}

function formatBytesMB(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  return mb >= 100 ? `${mb.toFixed(0)} MB` : `${mb.toFixed(1)} MB`;
}

export function GeneralSettingsTab({
  settings,
  theme,
  onChangeTheme,
  onPatch,
}: {
  settings: UserSettingsClient;
  theme: ThemeMode;
  onChangeTheme: (t: ThemeMode) => void;
  onPatch: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const [name, setName] = useState(settings.profile.name);
  const [activeCategory, setActiveCategory] = useState<AboutMeCategory>("identity");
  const [items, setItems] = useState<AboutMeMemoryItem[]>(() => {
    if (settings.profile.aboutMeItems && settings.profile.aboutMeItems.length > 0) {
      return settings.profile.aboutMeItems;
    }
    return parseAboutMeIntoItems(settings.profile.aboutMe);
  });

  const [addingRule, setAddingRule] = useState(false);
  const [newRuleText, setNewRuleText] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [savedToast, setSavedToast] = useState(false);

  // Voice Input Polish settings (default ON, persisted to localStorage + synced to user settings)
  const [voicePolishEnabled, setVoicePolishEnabled] = useState<boolean>(() => {
    try {
      const stored = window.localStorage.getItem(VOICE_POLISH_ENABLED_KEY);
      if (stored !== null) return stored !== "false";
    } catch {
      // ignore storage errors
    }
    return settings.voice?.polishEnabled ?? true;
  });
  const [voicePolishModel, setVoicePolishModel] = useState<string>(() => {
    try {
      const stored = window.localStorage.getItem(VOICE_POLISH_MODEL_KEY);
      if (stored && stored.trim()) return stored.trim();
    } catch {
      // ignore storage errors
    }
    return settings.voice?.polishModel?.trim() || "auto_cheapest";
  });

  const handleToggleVoicePolish = (next: boolean) => {
    setVoicePolishEnabled(next);
    try {
      window.localStorage.setItem(VOICE_POLISH_ENABLED_KEY, String(next));
    } catch {
      // ignore storage errors
    }
    void onPatch({ voice: { polishEnabled: next } });
  };

  const handleChangeVoicePolishModel = (next: string) => {
    setVoicePolishModel(next);
    try {
      window.localStorage.setItem(VOICE_POLISH_MODEL_KEY, next);
    } catch {
      // ignore storage errors
    }
    void onPatch({ voice: { polishModel: next } });
  };

  const configuredTurnTimeoutSec = (settings.ai as { turnTimeoutSec?: number } | undefined)?.turnTimeoutSec;
  const [turnTimeoutSec, setTurnTimeoutSec] = useState<number>(() =>
    typeof configuredTurnTimeoutSec === "number" &&
    TURN_TIMEOUT_OPTIONS.some((opt) => opt.value === configuredTurnTimeoutSec)
      ? configuredTurnTimeoutSec
      : 0,
  );

  useEffect(() => {
    if (
      typeof configuredTurnTimeoutSec === "number" &&
      TURN_TIMEOUT_OPTIONS.some((opt) => opt.value === configuredTurnTimeoutSec)
    ) {
      setTurnTimeoutSec(configuredTurnTimeoutSec);
    } else if (configuredTurnTimeoutSec === undefined) {
      setTurnTimeoutSec(0);
    }
  }, [configuredTurnTimeoutSec]);

  const handleChangeTurnTimeout = (next: number) => {
    setTurnTimeoutSec(next);
    void onPatch({ ai: { turnTimeoutSec: next } });
  };

  const configuredWorkerTier = settings.ai?.workerDefaultTier;
  const [workerDefaultTier, setWorkerDefaultTier] = useState<WorkerDefaultTier>(() =>
    configuredWorkerTier && WORKER_DEFAULT_TIER_OPTIONS.some((opt) => opt.value === configuredWorkerTier)
      ? configuredWorkerTier
      : "T3",
  );

  useEffect(() => {
    if (
      configuredWorkerTier &&
      WORKER_DEFAULT_TIER_OPTIONS.some((opt) => opt.value === configuredWorkerTier)
    ) {
      setWorkerDefaultTier(configuredWorkerTier);
    } else if (configuredWorkerTier === undefined) {
      setWorkerDefaultTier("T3");
    }
  }, [configuredWorkerTier]);

  const handleChangeWorkerDefaultTier = (next: WorkerDefaultTier) => {
    setWorkerDefaultTier(next);
    void onPatch({ ai: { workerDefaultTier: next } });
  };

  // Language Packs state
  const { locale, packs, switchLocale, importPack, deletePack } = useI18n();
  const [switchingLocale, setSwitchingLocale] = useState<string | null>(null);
  const [busyPackLocale, setBusyPackLocale] = useState<string | null>(null);
  const [importingPack, setImportingPack] = useState(false);
  const [langFeedback, setLangFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const packFileInputRef = useRef<HTMLInputElement | null>(null);

  const availableLanguagePacks = useMemo(
    () => packs.filter((p) => p.installed || p.builtin),
    [packs],
  );

  const handleSelectLocale = async (targetLocale: string) => {
    if (switchingLocale || targetLocale === locale) return;
    setSwitchingLocale(targetLocale);
    setLangFeedback(null);
    try {
      const ok = await switchLocale(targetLocale);
      if (ok) {
        setLangFeedback({
          tone: "ok",
          text: `Switched workspace language to ${targetLocale}`,
        });
      } else {
        setLangFeedback({ tone: "err", text: "Failed to switch language. Please try again." });
      }
    } finally {
      setSwitchingLocale(null);
    }
  };

  const handleDeletePack = async (packLocale: string, nativeName: string) => {
    if (busyPackLocale || packLocale.toLowerCase() === "en-us") return;
    setBusyPackLocale(packLocale);
    setLangFeedback(null);
    try {
      const ok = await deletePack(packLocale);
      setLangFeedback(
        ok
          ? { tone: "ok", text: `Deleted language pack "${nativeName} (${packLocale})"` }
          : { tone: "err", text: `Failed to delete language pack ${packLocale}` },
      );
    } finally {
      setBusyPackLocale(null);
    }
  };

  const handleImportPackFile = async (file: File | null) => {
    if (!file || importingPack) return;
    setImportingPack(true);
    setLangFeedback(null);
    try {
      const rawText = await file.text();
      const parsed = JSON.parse(rawText) as Partial<LanguagePackPayload>;
      if (!parsed || typeof parsed !== "object" || !parsed.locale || !parsed.strings || typeof parsed.strings !== "object") {
        setLangFeedback({
          tone: "err",
          text: "Invalid language pack JSON: must include locale and strings fields",
        });
        return;
      }
      const payload: LanguagePackPayload = {
        locale: String(parsed.locale).trim(),
        name: String(parsed.name ?? parsed.locale).trim(),
        nativeName: String(parsed.nativeName ?? parsed.name ?? parsed.locale).trim(),
        author: typeof parsed.author === "string" ? parsed.author : "Custom",
        version: typeof parsed.version === "string" ? parsed.version : "1.0.0",
        ttsLang: typeof parsed.ttsLang === "string" ? parsed.ttsLang : String(parsed.locale).trim(),
        ...(typeof parsed.systemPrompt === "string" && parsed.systemPrompt.trim()
          ? { systemPrompt: parsed.systemPrompt.trim() }
          : {}),
        ...(parsed.skills && typeof parsed.skills === "object" && !Array.isArray(parsed.skills)
          ? { skills: parsed.skills }
          : {}),
        strings: parsed.strings,
      };
      const res = await importPack(payload);
      if (res.ok) {
        setLangFeedback({
          tone: "ok",
          text: `Imported language pack "${payload.nativeName} (${payload.locale})"`,
        });
      } else {
        setLangFeedback({ tone: "err", text: res.error ?? "Failed to import language pack" });
      }
    } catch {
      setLangFeedback({ tone: "err", text: "Unable to parse JSON file. Please check the language pack format." });
    } finally {
      setImportingPack(false);
      if (packFileInputRef.current) {
        packFileInputRef.current.value = "";
      }
    }
  };

  // Software Updater state
  const [updaterStatus, setUpdaterStatus] = useState<UpdaterStatusResponse | null>(null);
  const [downloadState, setDownloadState] = useState<UpdaterDownloadState>({
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: 0,
    percent: 0,
  });
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingRestart, setInstallingRestart] = useState(false);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);
  const [notesExpanded, setNotesExpanded] = useState(false);

  const loadUpdaterStatus = useCallback(async () => {
    const status = await desktopApi.fetchUpdaterStatus();
    if (status) {
      setUpdaterStatus(status);
      if (status.downloadState) {
        setDownloadState(status.downloadState);
      }
    }
  }, []);

  useEffect(() => {
    void loadUpdaterStatus();
  }, [loadUpdaterStatus]);

  useEffect(() => {
    if (downloadState.phase !== "downloading" && downloadState.phase !== "verifying") return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void desktopApi.getUpdaterDownloadStatus().then((next) => {
        if (!cancelled && next) {
          setDownloadState(next);
        }
      });
    }, 400);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [downloadState.phase]);

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setUpdateMessage(null);
    try {
      const res = await desktopApi.checkUpdater();
      if (res.ok) {
        setUpdateMessage(res.message ?? (res.updateAvailable ? "发现新版本" : "当前已是最新版本"));
      } else {
        setUpdateMessage(res.error ?? "检查更新失败，请稍后重试");
      }
      await loadUpdaterStatus();
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleStartDownload = async () => {
    setUpdateMessage(null);
    const next = await desktopApi.startUpdaterDownload(false);
    setDownloadState(next);
    if (next.phase === "error" && next.error) {
      setUpdateMessage(next.error);
    }
  };

  const [restartModalJobs, setRestartModalJobs] = useState<RuntimeActiveJobsResponse | null>(null);

  const executeInstallAndRestart = async () => {
    setRestartModalJobs(null);
    setInstallingRestart(true);
    setUpdateMessage("正在安装新版并自动重启…");
    const res = await desktopApi.installAndRestartUpdater();
    if (!res.ok) {
      setInstallingRestart(false);
      setUpdateMessage(res.error ?? "安装重启失败，可尝试手动打开安装包");
    } else if (res.message) {
      setUpdateMessage(res.message);
    }
  };

  const handleInstallAndRestart = async () => {
    const jobs = await desktopApi.fetchRuntimeActiveJobs();
    if (!jobs.safeToRestart) {
      setRestartModalJobs(jobs);
      return;
    }
    await executeInstallAndRestart();
  };

  const handleOpenInstaller = async (reveal: boolean) => {
    const res = await desktopApi.openUpdaterInstaller(reveal);
    if (!res.ok && res.error) {
      setUpdateMessage(res.error);
    }
  };

  useEffect(() => {
    setName(settings.profile.name);
  }, [settings.profile.name]);

  useEffect(() => {
    if (settings.profile.aboutMeItems && settings.profile.aboutMeItems.length > 0) {
      setItems(settings.profile.aboutMeItems);
    } else if (settings.profile.aboutMe) {
      setItems((prev) => (prev.length > 0 && compileAboutMe(prev) === settings.profile.aboutMe ? prev : parseAboutMeIntoItems(settings.profile.aboutMe)));
    } else {
      setItems([]);
    }
  }, [settings.profile.aboutMe, settings.profile.aboutMeItems]);

  const persistProfile = async (nextName: string, nextItems: AboutMeMemoryItem[]) => {
    const cleanName = nextName.trim() || settings.profile.name;
    const compiled = compileAboutMe(nextItems);
    setItems(nextItems);
    await onPatch({
      profile: {
        name: cleanName,
        aboutMeItems: nextItems,
        aboutMe: compiled,
      },
    });
    setSavedToast(true);
    window.setTimeout(() => setSavedToast(false), 1500);
  };

  const handleSaveName = () => {
    if (name.trim() === settings.profile.name) return;
    void persistProfile(name, items);
  };

  const handleAddRule = async () => {
    const clean = newRuleText.trim();
    if (!clean) return;
    const created: AboutMeMemoryItem = {
      id: `mem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      category: activeCategory,
      content: clean,
      enabled: true,
    };
    const nextItems = [...items, created];
    setNewRuleText("");
    setAddingRule(false);
    await persistProfile(name, nextItems);
  };

  const handleToggleItem = (id: string, enabled: boolean) => {
    const nextItems = items.map((it) => (it.id === id ? { ...it, enabled } : it));
    void persistProfile(name, nextItems);
  };

  const handleDeleteItem = (id: string) => {
    const nextItems = items.filter((it) => it.id !== id);
    if (editingId === id) setEditingId(null);
    void persistProfile(name, nextItems);
  };

  const handleCommitEdit = (id: string) => {
    const clean = editingText.trim();
    setEditingId(null);
    if (!clean) return;
    const target = items.find((it) => it.id === id);
    if (!target || target.content === clean) return;
    const nextItems = items.map((it) => (it.id === id ? { ...it, content: clean } : it));
    void persistProfile(name, nextItems);
  };

  const categoryItems = useMemo(
    () => items.filter((it) => it.category === activeCategory),
    [items, activeCategory],
  );
  const currentCatMeta = CATEGORIES.find((c) => c.id === activeCategory)!;
  const enabledCount = items.filter((it) => it.enabled).length;
  const isDownloadedForLatest =
    downloadState.phase === "ready" &&
    (!updaterStatus?.latestRelease?.version ||
      downloadState.version === updaterStatus.latestRelease.version);

  return (
    <div className="flex flex-col gap-6">
      <SettingsGroup title="个人">
        <SettingsRow
          title="称呼"
          description="展示在群聊与好友列表中"
          control={
            <input
              value={name}
              maxLength={32}
              onChange={(e) => setName(e.target.value)}
              onBlur={handleSaveName}
              onKeyDown={(e) => e.key === "Enter" && handleSaveName()}
              placeholder="输入你的名字"
              className="tp-input"
              style={{ width: 200, height: 32, fontSize: 13 }}
            />
          }
        />

        {/* Structured "关于我的记忆" Manager */}
        <div className="flex flex-col gap-3 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span style={{ fontSize: 13.5, fontWeight: 560, color: "var(--ink-primary)" }}>关于我的记忆</span>
                <span
                  className="tp-tabular rounded-full px-2 py-0.5"
                  style={{ background: "var(--bg-subtle)", fontSize: 11, color: "var(--ink-secondary)" }}
                >
                  已启用 {enabledCount} 条
                </span>
              </div>
              <div style={{ fontSize: 12, color: "var(--ink-tertiary)", marginTop: 2 }}>
                按维度结构化管理你的背景与禁忌，可逐条开关，Bot 会在合适场景自动参考
              </div>
            </div>

            <div className="flex items-center gap-2">
              {savedToast ? (
                <span className="flex items-center gap-1" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                  <Check size={12} /> 已同步
                </span>
              ) : null}
              <Button
                size="xs"
                variant="primary"
                onClick={() => {
                  setAddingRule(true);
                }}
              >
                <Plus size={12} /> 添加记忆条
              </Button>
            </div>
          </div>

          {/* 4 Category Tabs */}
          <div
            className="flex flex-wrap items-center gap-5"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            {CATEGORIES.map((cat) => {
              const count = items.filter((it) => it.category === cat.id).length;
              const isActive = activeCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => {
                    setActiveCategory(cat.id);
                    setEditingId(null);
                  }}
                  className={cn("tp-tab tp-tabular", isActive && "tp-is-active")}
                  style={{ fontSize: 12.5 }}
                >
                  {cat.label} ({count})
                </button>
              );
            })}
          </div>

          <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>{currentCatMeta.hint}</div>

          {/* Inline Add New Memory Rule */}
          {addingRule ? (
            <div
              className="flex items-center gap-2 rounded-[12px] p-2.5"
              style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-strong)" }}
            >
              <input
                autoFocus
                type="text"
                value={newRuleText}
                onChange={(e) => setNewRuleText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleAddRule();
                  if (e.key === "Escape") {
                    setAddingRule(false);
                    setNewRuleText("");
                  }
                }}
                placeholder={currentCatMeta.placeholder}
                className="tp-input min-w-0 flex-1"
                style={{ height: 32, fontSize: 12.5, background: "var(--bg-elevated)" }}
              />
              <Button size="xs" variant="ghost" onClick={() => setAddingRule(false)}>
                取消
              </Button>
              <Button size="xs" variant="primary" disabled={!newRuleText.trim()} onClick={() => void handleAddRule()}>
                保存
              </Button>
            </div>
          ) : null}

          {/* Memory Items List for Selected Category */}
          {categoryItems.length === 0 ? (
            <div
              className="flex items-center justify-between rounded-[12px] px-3.5 py-3"
              style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
            >
              <span style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                「{currentCatMeta.label}」下还没有记忆条
              </span>
              {!addingRule ? (
                <Button size="xs" variant="secondary" onClick={() => setAddingRule(true)}>
                  <Plus size={11.5} /> 添加第一条
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {categoryItems.map((item) => {
                const isEditing = editingId === item.id;
                return (
                  <div
                    key={item.id}
                    className="group flex items-center justify-between gap-3 rounded-[12px] px-3 py-2"
                    style={{
                      background: "var(--bg-card)",
                      border: "0.5px solid var(--edge-hairline)",
                      opacity: item.enabled ? 1 : 0.62,
                    }}
                  >
                    {isEditing ? (
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <input
                          autoFocus
                          type="text"
                          value={editingText}
                          onChange={(e) => setEditingText(e.target.value)}
                          onBlur={() => handleCommitEdit(item.id)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleCommitEdit(item.id);
                            if (e.key === "Escape") setEditingId(null);
                          }}
                          className="tp-input min-w-0 flex-1"
                          style={{ height: 30, fontSize: 12.5, background: "var(--bg-elevated)" }}
                        />
                        <Button size="xs" variant="primary" onMouseDown={(e) => e.preventDefault()} onClick={() => handleCommitEdit(item.id)}>
                          完成
                        </Button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(item.id);
                          setEditingText(item.content);
                        }}
                        className="min-w-0 flex-1 text-left"
                        style={{
                          fontSize: 12.5,
                          color: "var(--ink-primary)",
                          lineHeight: 1.45,
                          textDecoration: item.enabled ? "none" : "line-through",
                        }}
                        title="点击编辑这条记忆"
                      >
                        {item.content}
                      </button>
                    )}

                    {!isEditing ? (
                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          aria-label="编辑记忆条"
                          title="编辑"
                          onClick={() => {
                            setEditingId(item.id);
                            setEditingText(item.content);
                          }}
                          className="tp-icon-btn tp-icon-btn-sm opacity-0 transition-opacity group-hover:opacity-100"
                        >
                          <Pencil size={12} />
                        </button>
                        <button
                          type="button"
                          aria-label="删除记忆条"
                          title="删除"
                          onClick={() => handleDeleteItem(item.id)}
                          className="tp-icon-btn tp-icon-btn-sm opacity-0 transition-opacity group-hover:opacity-100"
                        >
                          <Trash2 size={12.5} />
                        </button>
                        <Switch
                          checked={item.enabled}
                          onChange={(next) => handleToggleItem(item.id, next)}
                        />
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </SettingsGroup>

      <SettingsGroup
        title="语言与语言包"
        hint="切换语言后将同步界面文案、Bot System Prompts、内置技能与语音设置"
      >
        <div className="flex flex-col gap-3 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <Globe size={13.5} style={{ color: "var(--ink-secondary)" }} />
                <span style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                  可用语言包
                </span>
                <span
                  className="tp-tabular rounded-full px-2 py-0.5"
                  style={{
                    background: "var(--bg-subtle)",
                    fontSize: 11,
                    fontWeight: 400,
                    color: "var(--ink-secondary)",
                  }}
                >
                  {availableLanguagePacks.length}
                </span>
              </div>
              <div style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)", marginTop: 2 }}>
                点击任意语言即可立即切换；也可导入自定义 JSON，或直接让任意 AI Bot 为你编写并安装新语言包
              </div>
            </div>

            <div className="flex items-center gap-2">
              <input
                ref={packFileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => void handleImportPackFile(e.target.files?.[0] ?? null)}
              />
              <Button
                size="xs"
                variant="secondary"
                disabled={importingPack}
                onClick={() => packFileInputRef.current?.click()}
              >
                {importingPack ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Upload size={12} />
                )}
                <span>{importingPack ? "导入中…" : "导入语言包 (.json)"}</span>
              </Button>
            </div>
          </div>

          {langFeedback ? (
            <div
              className="rounded-[10px] px-3 py-2"
              style={{
                background: "var(--bg-card)",
                border: "0.5px solid var(--edge-hairline)",
                fontSize: 12,
                fontWeight: 400,
                color: langFeedback.tone === "err" ? "var(--status-danger)" : "var(--ink-secondary)",
              }}
            >
              {langFeedback.text}
            </div>
          ) : null}

          <div
            className="flex flex-col divide-y overflow-hidden rounded-[12px]"
            style={{
              background: "var(--bg-card)",
              border: "0.5px solid var(--edge-hairline)",
              borderColor: "var(--edge-hairline)",
            }}
          >
            {availableLanguagePacks.map((pack) => {
              const isBusy = busyPackLocale === pack.locale;
              const isSwitching = switchingLocale === pack.locale;
              const isActive = locale.toLowerCase() === pack.locale.toLowerCase();
              const isDefaultEn = pack.locale.toLowerCase() === "en-us";
              return (
                <div
                  key={pack.locale}
                  className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 transition-colors"
                  style={{
                    borderColor: "var(--edge-hairline)",
                    background: isActive ? "var(--bg-subtle)" : "transparent",
                  }}
                >
                  <button
                    type="button"
                    disabled={Boolean(switchingLocale) || isBusy}
                    onClick={() => void handleSelectLocale(pack.locale)}
                    className="flex min-w-0 flex-1 flex-col gap-0.5 text-left cursor-pointer disabled:opacity-60"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      {isSwitching ? (
                        <Loader2 size={12} className="animate-spin" style={{ color: "var(--ink-secondary)" }} />
                      ) : isActive ? (
                        <Check size={12} strokeWidth={2.2} style={{ color: "var(--ink-primary)" }} />
                      ) : null}
                      <span style={{ fontSize: 13, fontWeight: isActive ? 560 : 500, color: "var(--ink-primary)" }}>
                        {pack.nativeName}
                      </span>
                      <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
                        {pack.name}
                      </span>
                      <span
                        className="font-mono-code rounded-full px-2 py-0.5"
                        style={{
                          fontSize: 10.5,
                          fontWeight: 400,
                          background: "var(--bg-subtle)",
                          color: "var(--ink-secondary)",
                        }}
                      >
                        {pack.locale}
                      </span>
                      {isActive ? (
                        <span
                          className="rounded-full px-2 py-0.5"
                          style={{
                            fontSize: 10.5,
                            fontWeight: 500,
                            background: "var(--ink-primary)",
                            color: "var(--bg-canvas)",
                          }}
                        >
                          当前使用
                        </span>
                      ) : null}
                      {isDefaultEn ? (
                        <span
                          className="rounded-full px-2 py-0.5"
                          style={{
                            fontSize: 10.5,
                            fontWeight: 400,
                            background: "var(--bg-subtle)",
                            color: "var(--ink-muted)",
                          }}
                        >
                          默认
                        </span>
                      ) : null}
                    </div>
                    <div className="tp-tabular" style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                      {pack.entryCount} 条词条
                      {pack.skillCount ? ` · ${pack.skillCount} 项技能` : ""}
                      {pack.ttsLang ? ` · TTS ${pack.ttsLang}` : ""}
                      {pack.author ? ` · ${pack.author}` : ""}
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {!isActive ? (
                      <Button
                        size="xs"
                        variant="secondary"
                        disabled={Boolean(switchingLocale) || isBusy}
                        onClick={() => void handleSelectLocale(pack.locale)}
                      >
                        启用
                      </Button>
                    ) : null}
                    {!isDefaultEn ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={isBusy || Boolean(switchingLocale)}
                        onClick={() => void handleDeletePack(pack.locale, pack.nativeName)}
                      >
                        {isBusy ? <Loader2 size={11.5} className="animate-spin" /> : <Trash2 size={11.5} />}
                        <span>删除</span>
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </SettingsGroup>

      <SettingsGroup title="外观与阅读">
        <SettingsRow
          title="外观主题"
          control={
            <SegmentedControl
              value={theme}
              onChange={(next) => {
                onChangeTheme(next);
                void onPatch({ appearance: { theme: next } });
              }}
              options={[
                { value: "light", label: "浅色" },
                { value: "dark", label: "深色" },
              ]}
            />
          }
        />
        <SettingsRow
          title="字号"
          description="调整聊天正文与界面的整体阅读大小"
          control={
            <SegmentedControl
              value={settings.appearance.fontSize}
              onChange={(v) => {
                document.documentElement.dataset.fontSize = v;
                void onPatch({ appearance: { fontSize: v } });
              }}
              options={[
                { value: "sm", label: "小" },
                { value: "md", label: "标准" },
                { value: "lg", label: "大" },
              ]}
            />
          }
        />
        <SettingsRow
          title="消息密度"
          control={
            <SegmentedControl
              value={settings.appearance.density}
              onChange={(v) => {
                document.documentElement.dataset.density = v;
                void onPatch({ appearance: { density: v } });
              }}
              options={[
                { value: "compact", label: "紧凑" },
                { value: "comfortable", label: "舒展" },
              ]}
            />
          }
        />
        <SettingsRow
          title="聊天宽度"
          control={
            <SegmentedControl
              value={settings.appearance.chatWidth}
              onChange={(v) => {
                document.documentElement.dataset.chatWidth = v;
                void onPatch({ appearance: { chatWidth: v } });
              }}
              options={[
                { value: "normal", label: "标准" },
                { value: "wide", label: "宽屏" },
              ]}
            />
          }
        />
      </SettingsGroup>

      <SettingsGroup title="交互与系统">
        <SettingsRow
          title="发送快捷键"
          control={
            <SegmentedControl
              value={settings.appearance.sendKey}
              onChange={(v) => void onPatch({ appearance: { sendKey: v } })}
              options={[
                { value: "enter", label: "Enter" },
                { value: "cmd_enter", label: "⌘+Enter" },
              ]}
            />
          }
        />
        <SettingsRow
          title="桌面通知"
          description="收到新消息或待确认卡片时推送系统通知"
          control={
            <Switch
              checked={settings.appearance.notifications}
              onChange={(v) => {
                window.localStorage.setItem("3pace-notifications", String(v));
                void onPatch({ appearance: { notifications: v } });
              }}
            />
          }
        />
        <SettingsRow
          title="提示音"
          description="收到重要提醒时播放轻提示音"
          control={
            <Switch
              checked={settings.appearance.sound}
              onChange={(v) => {
                window.localStorage.setItem("3pace-sound", String(v));
                void onPatch({ appearance: { sound: v } });
              }}
            />
          }
        />
        <SettingsRow
          title="开机自动启动"
          description="登录 macOS 时自动在后台启动 3pace"
          control={
            <Switch
              checked={settings.profile.launchAtLogin}
              onChange={(v) => {
                void window.threePace?.setLoginItem?.(v);
                void onPatch({ profile: { launchAtLogin: v } });
              }}
            />
          }
        />
        <SettingsRow
          title="任务无响应超时"
          description="单轮任务长时间无新输出时自动停止；设为不限时需手动点击停止"
          control={
            <select
              value={String(turnTimeoutSec)}
              onChange={(e) => handleChangeTurnTimeout(Number(e.target.value))}
              className="tp-input"
              style={{
                width: 220,
                height: 32,
                fontSize: 12.5,
              }}
            >
              {TURN_TIMEOUT_OPTIONS.map((opt) => (
                <option key={opt.value} value={String(opt.value)}>
                  {opt.label}
                </option>
              ))}
            </select>
          }
        />
        <SettingsRow
          title="临时工默认模型等级"
          description="作为并行子任务的基准下限，简单任务可按需微调降档但不会低于基准过多"
          control={
            <select
              value={workerDefaultTier}
              onChange={(e) => handleChangeWorkerDefaultTier(e.target.value as WorkerDefaultTier)}
              className="tp-input"
              style={{
                width: 220,
                height: 32,
                fontSize: 12.5,
              }}
            >
              {WORKER_DEFAULT_TIER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          }
        />
      </SettingsGroup>

      <SettingsGroup
        title="语音输入"
        hint="说话时实时显示草稿；停止录音后可自动去除口语填充词、修正错别字并整理标点"
      >
        <SettingsRow
          title="语音转写后自动梳理润色"
          description="默认开启，100% 保留原意并支持一键还原为原始口语草稿"
          control={
            <Switch
              checked={voicePolishEnabled}
              onChange={handleToggleVoicePolish}
            />
          }
        />
        <SettingsRow
          title="润色模型"
          description="优先选用已连接的最便宜快速模型并以最低思考强度执行"
          control={
            <select
              value={voicePolishModel}
              disabled={!voicePolishEnabled}
              onChange={(e) => handleChangeVoicePolishModel(e.target.value)}
              className="tp-input"
              style={{
                width: 280,
                height: 32,
                fontSize: 12.5,
                opacity: voicePolishEnabled ? 1 : 0.55,
              }}
            >
              {VOICE_POLISH_MODEL_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          }
        />
      </SettingsGroup>

      <SettingsGroup title="软件更新">
        <div className="flex flex-col gap-3 py-3.5">
          {/* Version header + Check button */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <span style={{ fontSize: 13.5, fontWeight: 560, color: "var(--ink-primary)" }}>
                  3pace 桌面端
                </span>
                <span
                  className="tp-tabular rounded-full px-2 py-0.5"
                  style={{
                    background: "var(--bg-subtle)",
                    fontSize: 11,
                    fontWeight: 520,
                    color: "var(--ink-secondary)",
                  }}
                >
                  v{updaterStatus?.currentVersion ?? "1.0.0"}
                </span>
                {updaterStatus?.updateAvailable && updaterStatus.latestRelease ? (
                  <span
                    className="tp-tabular rounded-full px-2 py-0.5"
                    style={{
                      background: "var(--ink-primary)",
                      color: "var(--bg-canvas)",
                      fontSize: 11,
                      fontWeight: 560,
                    }}
                  >
                    发现新版本 v{updaterStatus.latestRelease.version}
                  </span>
                ) : null}
              </div>
              <div style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                发布源：GitHub Releases ({updaterStatus?.githubRepo ?? "JasperRowee/3pace"})
              </div>
            </div>

            <Button
              size="xs"
              variant="secondary"
              disabled={checkingUpdate || downloadState.phase === "downloading" || downloadState.phase === "verifying"}
              onClick={() => void handleCheckUpdate()}
            >
              <RefreshCw size={12} className={checkingUpdate ? "animate-spin" : ""} />
              {checkingUpdate ? "检查中…" : "检查更新"}
            </Button>
          </div>

          {/* Feedback message */}
          {updateMessage ? (
            <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>{updateMessage}</div>
          ) : null}

          {/* Available update card */}
          {updaterStatus?.updateAvailable && updaterStatus.latestRelease ? (
            <div
              className="flex flex-col gap-3 rounded-[12px] p-3.5"
              style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-col gap-0.5">
                  <span style={{ fontSize: 13, fontWeight: 560, color: "var(--ink-primary)" }}>
                    3pace v{updaterStatus.latestRelease.version} 现已发布
                  </span>
                  {updaterStatus.latestRelease.assetName ? (
                    <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                      安装包：{updaterStatus.latestRelease.assetName}
                      {updaterStatus.latestRelease.assetSize
                        ? ` (${formatBytesMB(updaterStatus.latestRelease.assetSize)})`
                        : ""}
                    </span>
                  ) : null}
                </div>

                {updaterStatus.latestRelease.notes ? (
                  <button
                    type="button"
                    onClick={() => setNotesExpanded((prev) => !prev)}
                    className="flex items-center gap-1 rounded-[7px] border-0 bg-transparent px-2 py-1 text-[12px] cursor-pointer hover:bg-[var(--bg-hover)]"
                    style={{ color: "var(--ink-secondary)" }}
                  >
                    <span>更新日志</span>
                    {notesExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </button>
                ) : null}
              </div>

              {notesExpanded && updaterStatus.latestRelease.notes ? (
                <div
                  className="max-h-44 overflow-y-auto whitespace-pre-wrap rounded-[9px] px-3 py-2.5"
                  style={{
                    background: "var(--bg-subtle)",
                    fontSize: 12,
                    lineHeight: 1.55,
                    color: "var(--ink-secondary)",
                  }}
                >
                  {updaterStatus.latestRelease.notes}
                </div>
              ) : null}

              {/* Downloading / Verifying progress bar */}
              {downloadState.phase === "downloading" || downloadState.phase === "verifying" ? (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2" style={{ fontSize: 12 }}>
                    <span style={{ color: "var(--ink-primary)", fontWeight: 520 }}>
                      {downloadState.phase === "verifying"
                        ? "正在校验 SHA-256 完整性…"
                        : "正在下载安装包…"}
                    </span>
                    <span className="tp-tabular" style={{ color: "var(--ink-tertiary)" }}>
                      {downloadState.totalBytes > 0
                        ? `${downloadState.percent}% · ${formatBytesMB(downloadState.downloadedBytes)} / ${formatBytesMB(downloadState.totalBytes)}`
                        : formatBytesMB(downloadState.downloadedBytes)}
                    </span>
                  </div>
                  <div
                    className="h-1.5 w-full overflow-hidden rounded-full"
                    style={{ background: "var(--bg-subtle)" }}
                  >
                    <div
                      className="h-full rounded-full transition-all duration-200"
                      style={{
                        width: `${Math.max(4, Math.min(100, downloadState.percent))}%`,
                        background: "var(--ink-primary)",
                      }}
                    />
                  </div>
                </div>
              ) : null}

              {/* Ready state */}
              {isDownloadedForLatest ? (
                <div className="flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-center gap-2" style={{ fontSize: 12 }}>
                    <span className="flex items-center gap-1" style={{ color: "var(--ink-primary)", fontWeight: 520 }}>
                      <Check size={13} /> 安装包已下载并就绪
                    </span>
                    {downloadState.sha256Verified ? (
                      <span
                        className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                        style={{ background: "var(--bg-subtle)", fontSize: 11, color: "var(--ink-secondary)" }}
                      >
                        <ShieldCheck size={11.5} /> SHA-256 已校验
                      </span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="xs"
                      variant="primary"
                      disabled={installingRestart}
                      onClick={() => void handleInstallAndRestart()}
                    >
                      <RefreshCw size={12} className={installingRestart ? "animate-spin" : ""} />
                      {installingRestart ? "正在安装新版并自动重启…" : "立即安装并重启"}
                    </Button>
                    <Button
                      size="xs"
                      variant="secondary"
                      disabled={installingRestart}
                      onClick={() => void handleOpenInstaller(false)}
                    >
                      <PackageOpen size={12.5} /> 打开安装包
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={installingRestart}
                      onClick={() => void handleOpenInstaller(true)}
                    >
                      <FolderOpen size={12.5} /> 在访达中显示
                    </Button>
                  </div>
                </div>
              ) : null}

              {/* Error state */}
              {downloadState.phase === "error" ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span style={{ fontSize: 12, color: "var(--status-danger, var(--ink-secondary))" }}>
                    {downloadState.error || "下载失败"}
                  </span>
                  <Button size="xs" variant="primary" onClick={() => void handleStartDownload()}>
                    <Download size={12} /> 重新下载
                  </Button>
                </div>
              ) : null}

              {/* Idle action row */}
              {downloadState.phase === "idle" || (downloadState.phase === "ready" && !isDownloadedForLatest) ? (
                <div className="flex flex-wrap items-center gap-2.5">
                  <Button size="xs" variant="primary" onClick={() => void handleStartDownload()}>
                    <Download size={12.5} /> 下载并安装更新
                  </Button>
                  <a
                    href={
                      updaterStatus.latestRelease.htmlUrl ||
                      `https://github.com/${updaterStatus.githubRepo || "JasperRowee/3pace"}/releases/latest`
                    }
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[12px] no-underline hover:underline"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    <span>在 GitHub 查看</span>
                    <ExternalLink size={11.5} />
                  </a>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </SettingsGroup>

      <RestartProtectionModal
        open={Boolean(restartModalJobs)}
        activeJobs={restartModalJobs}
        onClose={() => setRestartModalJobs(null)}
        onProceedRestart={executeInstallAndRestart}
      />
    </div>
  );
}
