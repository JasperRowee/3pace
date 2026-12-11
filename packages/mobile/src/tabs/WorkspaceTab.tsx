import React, { useEffect, useMemo, useState } from "react";
import type { ActionCardPayload, AppBootstrapSnapshot, DocItem } from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Cpu,
  ExternalLink,
  FileCheck2,
  FileText,
  FolderCode,
  FolderPlus,
  GitBranch,
  Globe,
  Layers,
  Link2,
  Mail,
  Pencil,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { getAuthHeaders, resolveAuthedMediaUrl, type MobileApiClient } from "../api.ts";
import { MobileFileThumb } from "../components/MobileFileThumb.tsx";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";
import { formatShortTime } from "../format.ts";
import { MobileRootHeader, type ConnectionState } from "../MobileHeader.tsx";
import { MobileModelLabSheet } from "./MobileModelLabSheet.tsx";

export interface WorkspaceTabProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  apiBase: string;
  connectionState?: ConnectionState;
  routineEnabledOverrides: Record<string, boolean>;
  routineLastRunOverrides: Record<string, number>;
  miniAppSignedInOverrides: Record<string, boolean>;
  cardStatusOverrides: Record<string, ActionCardPayload["status"]>;
  onToggleRoutineLocal: (routineId: string, enabled: boolean) => void;
  onMarkRoutineRanLocal: (routineId: string) => void;
  onToggleMiniAppSignedInLocal: (appId: string, signedIn: boolean) => void;
  onResolveCardLocal: (cardId: string, status: Exclude<ActionCardPayload["status"], "pending">) => void;
  onOpenDoc: (docId: string) => void;
  onOpenLocalFile: (filePath: string, title: string, folderId?: string) => void;
  onOpenMiniApp: (appId: string) => void;
  onOpenThread: (threadId: string) => void;
  onOpenMe?: () => void;
}

type ActiveSubView = null | "docs" | "model_lab" | "workflows" | "skills" | "mcp" | "miniapps" | "project";

type NativeMailProviderId = "gmail" | "outlook" | "icloud" | "qq" | "163" | "custom";
interface NativeMailPreset {
  id: NativeMailProviderId;
  cardTitle: string;
  subtitle: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  placeholder: string;
  hint: string;
}
interface NativeMailAccount {
  id: string;
  email: string;
  label?: string;
  provider?: string;
  imapHost?: string;
  status?: string;
}

const NATIVE_MAIL_PRESETS: readonly NativeMailPreset[] = [
  {
    id: "gmail",
    cardTitle: "Gmail",
    subtitle: "Google 邮箱直连 · App 密码",
    imapHost: "imap.gmail.com",
    imapPort: 993,
    smtpHost: "smtp.gmail.com",
    smtpPort: 587,
    placeholder: "name@gmail.com",
    hint: "前往 Google 账号 → 安全 → 两步验证 → 应用专用密码",
  },
  {
    id: "outlook",
    cardTitle: "Outlook",
    subtitle: "Microsoft 365 / Hotmail",
    imapHost: "outlook.office365.com",
    imapPort: 993,
    smtpHost: "smtp.office365.com",
    smtpPort: 587,
    placeholder: "name@outlook.com",
    hint: "在 Microsoft 账号安全设置开启 IMAP 并生成应用密码",
  },
  {
    id: "icloud",
    cardTitle: "iCloud 邮箱",
    subtitle: "Apple iCloud · App 专用密码",
    imapHost: "imap.mail.me.com",
    imapPort: 993,
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
    placeholder: "name@icloud.com",
    hint: "前往 appleid.apple.com → 登录与安全 → 生成 App 专用密码",
  },
  {
    id: "qq",
    cardTitle: "QQ 邮箱",
    subtitle: "QQ / 腾讯邮箱 · 授权码",
    imapHost: "imap.qq.com",
    imapPort: 993,
    smtpHost: "smtp.qq.com",
    smtpPort: 465,
    placeholder: "123456@qq.com",
    hint: "QQ 邮箱网页版 → 设置 → 账户 → 开启 IMAP 并获取 16 位授权码",
  },
  {
    id: "163",
    cardTitle: "网易 163",
    subtitle: "163 / 126 邮箱 · 授权密码",
    imapHost: "imap.163.com",
    imapPort: 993,
    smtpHost: "smtp.163.com",
    smtpPort: 465,
    placeholder: "name@163.com",
    hint: "网易邮箱网页版 → 设置 → POP3/SMTP/IMAP → 新增授权密码",
  },
  {
    id: "custom",
    cardTitle: "自定义企业邮",
    subtitle: "飞书 / 腾讯企业邮 / 自建",
    imapHost: "",
    imapPort: 993,
    smtpHost: "",
    smtpPort: 465,
    placeholder: "name@company.com",
    hint: "填写服务商提供的 IMAP / SMTP 主机地址与端口",
  },
];

function matchMailPresetId(acc: NativeMailAccount): NativeMailProviderId {
  const p = String(acc.provider ?? "").toLowerCase();
  const h = String(acc.imapHost ?? "").toLowerCase();
  if (p === "gmail" || h.includes("gmail")) return "gmail";
  if (p === "outlook" || h.includes("office365") || h.includes("outlook")) return "outlook";
  if (p === "icloud" || h.includes("mail.me.com") || h.includes("icloud")) return "icloud";
  if (p === "qq" || h.includes("qq.com")) return "qq";
  if (p === "163" || h.includes("163.com") || h.includes("126.com")) return "163";
  return "custom";
}
type FileScopeFilter = "all" | "folder" | "pdf" | "doc" | "sheet" | "canvas" | "image";

type ExtendedDoc = DocItem & {
  fileUrl?: string;
  fileName?: string;
  fileSizeBytes?: number;
  fileMime?: string;
  pdfUrl?: string;
  pdfSizeBytes?: number;
  deletedAt?: number | null;
};

interface LocalThinkingPreset {
  id: string;
  name: string;
  description?: string;
  slotSkillMap?: Record<string, string | null>;
  isBuiltIn?: boolean;
  updatedAt?: number;
}

type SnapshotExt = AppBootstrapSnapshot & {
  workflowNets?: Array<{
    id: string;
    name: string;
    description?: string;
    enabled?: boolean;
    nodes?: Array<{ id: string; type?: string; label?: string }>;
  }>;
  skills?: Array<{
    id: string;
    name: string;
    description?: string;
    category?: string;
  }>;
};

const TAB_SCROLL_PAD =
  "calc(var(--m-tabbar-h, 88px) + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 16px))";

function isImageDoc(doc: ExtendedDoc): boolean {
  const mime = (doc.fileMime || "").toLowerCase();
  const name = (doc.fileName || doc.title || "").toLowerCase();
  return mime.startsWith("image/") || /\.(png|jpe?g|webp|gif|svg|heic)$/i.test(name);
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function WorkspaceTab({
  snapshot,
  apiBase,
  connectionState,
  onOpenDoc,
  onOpenMiniApp,
  onOpenThread,
  onOpenMe,
}: WorkspaceTabProps) {
  const snapExt = snapshot as SnapshotExt;
  const [subView, setSubView] = useState<ActiveSubView>(null);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);

  // Native Mail Direct-Connect (6 brand cards)
  const [nativeMailAccounts, setNativeMailAccounts] = useState<NativeMailAccount[]>([]);
  const [mailModalPreset, setMailModalPreset] = useState<NativeMailPreset | null>(null);
  const [mailEmail, setMailEmail] = useState("");
  const [mailPassword, setMailPassword] = useState("");
  const [mailImapHost, setMailImapHost] = useState("");
  const [mailImapPort, setMailImapPort] = useState("993");
  const [mailSmtpHost, setMailSmtpHost] = useState("");
  const [mailSmtpPort, setMailSmtpPort] = useState("587");
  const [mailSubmitting, setMailSubmitting] = useState(false);
  const [mailFeedback, setMailFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (subView !== "mcp") return;
    let cancelled = false;
    void fetch(`${apiBase}/api/mail-hub/accounts`, { headers: getAuthHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data && Array.isArray(data.accounts)) {
          setNativeMailAccounts(data.accounts as NativeMailAccount[]);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [subView, apiBase]);

  const openMailPresetModal = (preset: NativeMailPreset) => {
    setMailModalPreset(preset);
    setMailEmail("");
    setMailPassword("");
    setMailImapHost(preset.imapHost);
    setMailImapPort(String(preset.imapPort));
    setMailSmtpHost(preset.smtpHost);
    setMailSmtpPort(String(preset.smtpPort));
    setMailFeedback(null);
  };

  const handleSaveNativeMail = async () => {
    if (!mailModalPreset || mailSubmitting) return;
    const email = mailEmail.trim();
    const password = mailPassword.trim();
    const imapHost = mailImapHost.trim();
    if (!email || !password || !imapHost) {
      setMailFeedback("请填写完整邮箱地址、密码/授权码与 IMAP 主机");
      return;
    }
    setMailSubmitting(true);
    setMailFeedback(null);
    try {
      const res = await fetch(`${apiBase}/api/mail-hub/accounts`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({
          provider: mailModalPreset.id,
          label: mailModalPreset.cardTitle,
          email,
          password,
          imapHost,
          imapPort: Number(mailImapPort) || 993,
          smtpHost: mailSmtpHost.trim() || imapHost.replace(/^imap\./i, "smtp."),
          smtpPort: Number(mailSmtpPort) || 587,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok !== false) {
        const listRes = await fetch(`${apiBase}/api/mail-hub/accounts`, { headers: getAuthHeaders() });
        const listData = await listRes.json().catch(() => null);
        if (listData && Array.isArray(listData.accounts)) {
          setNativeMailAccounts(listData.accounts as NativeMailAccount[]);
        }
        setMailModalPreset(null);
      } else {
        setMailFeedback(data?.error || "连接失败，请检查账号或授权码");
      }
    } catch {
      setMailFeedback("网络异常，连接邮箱失败");
    } finally {
      setMailSubmitting(false);
    }
  };

  const handleDisconnectNativeMail = async (accId: string) => {
    try {
      await fetch(`${apiBase}/api/mail-hub/accounts/${encodeURIComponent(accId)}`, {
        method: "DELETE",
        headers: getAuthHeaders(),
      });
      setNativeMailAccounts((prev) => prev.filter((a) => a.id !== accId));
    } catch {
      // ignore
    }
  };

  // New Mobile Files Center state
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [fileScope, setFileScope] = useState<FileScopeFilter>("all");
  const [fileSearch, setFileSearch] = useState("");
  const [fileAddOpen, setFileAddOpen] = useState(false);

  // Skills & Thinking Presets editing state
  const [skillQuery, setSkillQuery] = useState("");
  const [quickSkillName, setQuickSkillName] = useState("");
  const [localAddedSkills, setLocalAddedSkills] = useState<Array<{ id: string; name: string; description: string }>>([]);
  const [skillEdits, setSkillEdits] = useState<Record<string, { name: string; description: string }>>({});
  const [deletedSkillIds, setDeletedSkillIds] = useState<Record<string, boolean>>({});
  const [editingSkillId, setEditingSkillId] = useState<string | null>(null);
  const [editSkillName, setEditSkillName] = useState("");
  const [editSkillDesc, setEditSkillDesc] = useState("");

  const [localPresetsOverride, setLocalPresetsOverride] = useState<LocalThinkingPreset[] | null>(null);
  const [localActivePresetId, setLocalActivePresetId] = useState<string | null | undefined>(undefined);
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  const [draftPresetName, setDraftPresetName] = useState("");
  const [draftPresetDesc, setDraftPresetDesc] = useState("");
  const [draftSlotMap, setDraftSlotMap] = useState<Record<string, string>>({});
  const [newSlotName, setNewSlotName] = useState("");
  const [slotPickerKey, setSlotPickerKey] = useState<string | null>(null);
  const [slotPickerQuery, setSlotPickerQuery] = useState("");
  const [skillNotice, setSkillNotice] = useState<string | null>(null);

  // GitHub URL + NVIDIA Security Scan state
  const [githubSkillUrl, setGithubSkillUrl] = useState("");
  const [importingSkill, setImportingSkill] = useState(false);
  const [scanResultMap, setScanResultMap] = useState<Record<string, { status: "scanning" | "safe" | "warn" | "error"; label: string }>>({});
  const [importFeedback, setImportFeedback] = useState<{ kind: "ok" | "warn" | "err"; text: string } | null>(null);

  const flashSkillNotice = (msg: string) => {
    setSkillNotice(msg);
    window.setTimeout(() => setSkillNotice((cur) => (cur === msg ? null : cur)), 1500);
  };

  // Live collections
  const allDocs = useMemo<ExtendedDoc[]>(
    () => ((snapshot.docs ?? []) as ExtendedDoc[]).filter((d) => !d.deletedAt),
    [snapshot.docs],
  );
  const docById = useMemo(() => {
    const m = new Map<string, ExtendedDoc>();
    for (const d of allDocs) m.set(d.id, d);
    return m;
  }, [allDocs]);
  const childrenByParent = useMemo(() => {
    const m = new Map<string, ExtendedDoc[]>();
    for (const d of allDocs) {
      const pid = d.parentId || "__root__";
      const arr = m.get(pid);
      if (arr) arr.push(d);
      else m.set(pid, [d]);
    }
    for (const arr of m.values()) {
      arr.sort((a, b) => {
        if (a.kind === "folder" && b.kind !== "folder") return -1;
        if (a.kind !== "folder" && b.kind === "folder") return 1;
        return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
      });
    }
    return m;
  }, [allDocs]);

  const workflowNets = snapExt.workflowNets ?? [];
  const allSkills = useMemo(() => {
    const merged = [...localAddedSkills, ...(snapExt.skills ?? [])];
    return merged
      .filter((s) => !deletedSkillIds[s.id])
      .map((s) => (skillEdits[s.id] ? { ...s, ...skillEdits[s.id]! } : s));
  }, [localAddedSkills, snapExt.skills, skillEdits, deletedSkillIds]);
  const thinkingPresets: LocalThinkingPreset[] = localPresetsOverride ?? (snapshot.thinkingPresets ?? []);
  const activePresetId =
    localActivePresetId !== undefined
      ? localActivePresetId
      : (snapshot.activeThinkingPresetId ?? thinkingPresets[0]?.id ?? null);

  const persistThinkingPresets = async (
    nextPresets: LocalThinkingPreset[],
    nextActiveId: string | null,
    notice: string,
  ) => {
    setLocalPresetsOverride(nextPresets);
    setLocalActivePresetId(nextActiveId);
    flashSkillNotice(notice);
    try {
      await fetch(`${apiBase}/api/thinking-presets`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ thinkingPresets: nextPresets, activeThinkingPresetId: nextActiveId }),
      });
    } catch {
      // keep optimistic
    }
  };

  const startEditPreset = (preset: LocalThinkingPreset) => {
    setEditingPresetId(preset.id);
    setDraftPresetName(preset.name);
    setDraftPresetDesc(preset.description ?? "");
    const cleanSlots: Record<string, string> = {};
    for (const [k, v] of Object.entries(preset.slotSkillMap ?? {})) {
      cleanSlots[k] = v ?? "";
    }
    setDraftSlotMap(cleanSlots);
    setNewSlotName("");
  };

  const handleCreatePreset = () => {
    const baseSlots: Record<string, string | null> = thinkingPresets[0]?.slotSkillMap ?? { 前端: "", 后端: "", 排查调试: "" };
    const created: LocalThinkingPreset = {
      id: `preset_custom_${Date.now()}`,
      name: `自定义模块 ${thinkingPresets.length + 1}`,
      description: "移动端自定义思考模块预设",
      slotSkillMap: { ...baseSlots },
      isBuiltIn: false,
      updatedAt: Date.now(),
    };
    const next = [...thinkingPresets, created];
    void persistThinkingPresets(next, created.id, "已新建思考模块");
    startEditPreset(created);
  };

  const handleSavePresetDraft = () => {
    if (!editingPresetId) return;
    const trimmed = draftPresetName.trim();
    if (!trimmed) return;
    const next = thinkingPresets.map((p) =>
      p.id === editingPresetId
        ? { ...p, name: trimmed, description: draftPresetDesc.trim(), slotSkillMap: { ...draftSlotMap } }
        : p,
    );
    void persistThinkingPresets(next, activePresetId, "思考模块已保存");
    setEditingPresetId(null);
  };

  const handleDeletePreset = (presetId: string) => {
    const next = thinkingPresets.filter((p) => p.id !== presetId);
    const nextActive = activePresetId === presetId ? (next[0]?.id ?? null) : activePresetId;
    if (editingPresetId === presetId) setEditingPresetId(null);
    void persistThinkingPresets(next, nextActive, "已删除预设");
  };

  const handleSaveSkillEdit = async (skillId: string) => {
    const name = editSkillName.trim();
    if (!name) return;
    const description = editSkillDesc.trim();
    setSkillEdits((prev) => ({ ...prev, [skillId]: { name, description } }));
    setEditingSkillId(null);
    flashSkillNotice("技能已更新");
    try {
      await fetch(`${apiBase}/api/skills/${encodeURIComponent(skillId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ name, description }),
      });
    } catch {
      // keep optimistic
    }
  };

  const handleDeleteSkill = async (skillId: string) => {
    setDeletedSkillIds((prev) => ({ ...prev, [skillId]: true }));
    if (editingSkillId === skillId) setEditingSkillId(null);
    flashSkillNotice("已删除技能");
    try {
      await fetch(`${apiBase}/api/skills/${encodeURIComponent(skillId)}`, {
        method: "DELETE",
        headers: getAuthHeaders(),
      });
    } catch {
      // keep optimistic
    }
  };

  const handleScanSkillNvidia = async (skillId: string) => {
    setScanResultMap((prev) => ({ ...prev, [skillId]: { status: "scanning", label: "NVIDIA 扫描中…" } }));
    try {
      const res = await fetch(`${apiBase}/api/skills/${encodeURIComponent(skillId)}/scan`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: "{}",
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        scan?: { safe?: boolean; verdict?: string; riskLevel?: string; summary?: string };
        verdict?: string;
        safe?: boolean;
        riskLevel?: string;
        summary?: string;
      } | null;
      const scan: { safe?: boolean; verdict?: string; riskLevel?: string; summary?: string } | null = json?.scan ?? json;
      const isSafe = scan?.safe === true || scan?.verdict === "safe" || scan?.riskLevel === "low" || scan?.riskLevel === "none";
      setScanResultMap((prev) => ({
        ...prev,
        [skillId]: isSafe
          ? { status: "safe", label: "NVIDIA 安全" }
          : { status: "warn", label: scan?.summary ? `注意：${scan.summary.slice(0, 14)}` : "存在风险项" },
      }));
    } catch {
      setScanResultMap((prev) => ({ ...prev, [skillId]: { status: "error", label: "扫描失败" } }));
    }
  };

  const handleImportGithubSkill = async () => {
    const raw = githubSkillUrl.trim();
    if (!raw || importingSkill) return;
    setImportingSkill(true);
    setImportFeedback(null);
    try {
      const isUrl = /^https?:\/\//i.test(raw);
      const res = await fetch(`${apiBase}/api/skills/install`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify(isUrl ? { url: raw } : { name: raw, description: "通过手机工作台快速添加" }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        skill?: { id: string; name: string; description?: string };
      } | null;
      if (!res.ok || !json?.ok) {
        setImportFeedback({ kind: "err", text: json?.error || `导入失败 (${res.status})` });
        return;
      }
      const created = json.skill;
      if (created?.id) {
        setLocalAddedSkills((prev) => [
          { id: created.id, name: created.name, description: created.description || "GitHub 导入技能" },
          ...prev.filter((s) => s.id !== created.id),
        ]);
        setGithubSkillUrl("");
        setImportFeedback({ kind: "ok", text: `已导入「${created.name}」，正在触发 NVIDIA 安全扫描…` });
        void handleScanSkillNvidia(created.id);
      } else {
        setGithubSkillUrl("");
        setImportFeedback({ kind: "ok", text: "技能已导入" });
      }
    } catch {
      setImportFeedback({ kind: "err", text: "网络异常，导入失败" });
    } finally {
      setImportingSkill(false);
    }
  };

  // Real Top 3 models from snapshot.models + modelDomainPrefs (NO hardcoded Opus 4.6!)
  const topThreeModels = useMemo(() => {
    const rawModels = (snapshot.models ?? []) as Array<{
      id?: string;
      model?: string;
      displayName?: string;
      connected?: boolean;
      aaIntelligence?: number;
    }>;
    const prefs = (snapshot as AppBootstrapSnapshot & { modelDomainPrefs?: { customOrder?: Record<string, string[]> } })
      .modelDomainPrefs;
    const customOrder = prefs?.customOrder?.overall ?? [];
    const orderIdx = new Map<string, number>();
    customOrder.forEach((k, i) => orderIdx.set(k, i));

    const sorted = [...rawModels].sort((a, b) => {
      const ia = a.model && orderIdx.has(a.model) ? orderIdx.get(a.model)! : Number.MAX_SAFE_INTEGER;
      const ib = b.model && orderIdx.has(b.model) ? orderIdx.get(b.model)! : Number.MAX_SAFE_INTEGER;
      if (ia !== ib) return ia - ib;
      if (Boolean(a.connected) !== Boolean(b.connected)) return a.connected ? -1 : 1;
      return (b.aaIntelligence ?? 0) - (a.aaIntelligence ?? 0);
    });

    const tierLabels = ["T1", "T1", "T2"];
    return sorted.slice(0, 3).map((m, idx) => ({
      rank: String(idx + 1),
      name: (m.displayName || m.model || "模型").replace(/\s*\((?:Max|Xhigh|High|Medium|Low)\)\s*$/i, ""),
      tier: tierLabels[idx] ?? "T2",
    }));
  }, [snapshot]);
  const mcpServers = snapExt.mcpServers ?? [];
  const miniApps = snapshot.miniApps ?? [];

  const recentDocs = useMemo(() => {
    return allDocs
      .filter((d) => d.kind !== "folder")
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .slice(0, 4);
  }, [allDocs]);

  // Bot Activity data for the new Mobile Files Center
  const botActivity = useMemo(() => {
    const bots = snapshot.bots ?? [];
    const luna = bots.find((b) => b.name.toLowerCase() === "luna") ?? bots[0] ?? null;
    const latestFile = recentDocs[0] ?? null;
    const rootFolders = (childrenByParent.get("__root__") ?? []).filter((d) => d.kind === "folder");
    const reviewFolder =
      rootFolders.find((f) => (childrenByParent.get(f.id)?.length ?? 0) >= 7) ?? rootFolders[0] ?? null;
    return {
      luna,
      latestFile,
      reviewFolder,
      reviewCount: reviewFolder ? childrenByParent.get(reviewFolder.id)?.length ?? 0 : 0,
      totalFiles: allDocs.filter((d) => d.kind !== "folder").length,
      totalFolders: allDocs.filter((d) => d.kind === "folder").length,
    };
  }, [snapshot.bots, recentDocs, childrenByParent, allDocs]);

  const visibleFiles = useMemo(() => {
    const q = fileSearch.trim().toLowerCase();
    // When filtering by specific file type at root (PDF / 文档 / 表格 / 画布 / 图片), search across all docs so nested PDFs are immediately surfaced!
    const useFlatPool = Boolean(q) || (!currentFolderId && fileScope !== "all" && fileScope !== "folder");
    let pool = useFlatPool
      ? allDocs
      : currentFolderId
        ? childrenByParent.get(currentFolderId) ?? []
        : childrenByParent.get("__root__") ?? [];
    if (q) {
      pool = pool.filter((d) => `${d.title} ${d.fileName || ""}`.toLowerCase().includes(q));
    }
    if (fileScope === "folder") pool = pool.filter((d) => d.kind === "folder");
    else if (fileScope === "pdf") pool = pool.filter((d) => d.kind === "pdf" || /\.pdf$/i.test(d.fileName || d.title || ""));
    else if (fileScope === "doc") pool = pool.filter((d) => d.kind === "doc" || d.kind === "code" || d.kind === "slide");
    else if (fileScope === "sheet") pool = pool.filter((d) => d.kind === "sheet");
    else if (fileScope === "canvas") pool = pool.filter((d) => d.kind === "design" || d.kind === "board");
    else if (fileScope === "image") pool = pool.filter((d) => isImageDoc(d));
    return pool;
  }, [allDocs, childrenByParent, currentFolderId, fileScope, fileSearch]);

  const fileBreadcrumbs = useMemo(() => {
    const trail: ExtendedDoc[] = [];
    let cur = currentFolderId ? docById.get(currentFolderId) : undefined;
    let guard = 0;
    while (cur && guard++ < 8) {
      trail.unshift(cur);
      cur = cur.parentId ? docById.get(cur.parentId) : undefined;
    }
    return trail;
  }, [currentFolderId, docById]);

  const handleQuickAddSkill = async () => {
    const name = quickSkillName.trim();
    if (!name) return;
    setLocalAddedSkills((prev) => [
      { id: `skill_local_${Date.now()}`, name, description: "快速新建的思考技能" },
      ...prev,
    ]);
    setQuickSkillName("");
    try {
      await fetch(`${apiBase}/api/skills`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, description: "通过手机工作台快速添加" }),
      });
    } catch {
      // ignore offline
    }
  };

  /* ------------------------------------------------------------------------ */
  /* Clean Dedicated Sub-View Wrapper (No Duplicate 3pace Logo!)              */
  /* ------------------------------------------------------------------------ */

  const renderDedicatedSubView = (
    title: string,
    body: React.ReactNode,
    rightSlot?: React.ReactNode,
  ) => (
    <SwipeBackScreen onBack={() => setSubView(null)}>
      <div
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 60,
          background: "#FFFFFF",
          color: "#18181B",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <div
          className="tp-safe-top"
          style={{
            background: "#FFFFFF",
            borderBottom: "0.5px solid rgba(15,23,42,0.08)",
            flexShrink: 0,
          }}
        >
          <div
            style={{
              height: 48,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "0 14px",
            }}
          >
            <button
              type="button"
              onClick={() => setSubView(null)}
              className="tp-tap"
              style={{
                height: 30,
                padding: "0 10px",
                borderRadius: 999,
                border: "none",
                background: "#F4F4F5",
                color: "#18181B",
                fontSize: 12,
                fontWeight: 550,
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
              }}
            >
              <ArrowLeft size={13.5} />
              <span>工作台</span>
            </button>
            <span style={{ fontSize: 14.5, fontWeight: 650 }}>{title}</span>
            <div style={{ minWidth: 64, display: "flex", justifyContent: "flex-end" }}>
              {rightSlot ?? null}
            </div>
          </div>
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: "14px 16px calc(32px + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px)))" }}>
          {body}
        </div>
      </div>
    </SwipeBackScreen>
  );

  /* ------------------------------------------------------------------------ */
  /* Main Workspace Home (Asymmetric 1 -> 2 -> 3 Editorial Architecture)      */
  /* ------------------------------------------------------------------------ */

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "#FFFFFF", color: "#18181B" }}>
      <MobileRootHeader
        title="工作台"
        userName={snapshot.me.name}
        connectionState={connectionState}
        onPressAvatar={onOpenMe}
      />

      <div
        style={{
          flex: 1,
          overflowY: "auto",
          padding: `12px 16px ${TAB_SCROLL_PAD}`,
          display: "flex",
          flexDirection: "column",
          gap: 24,
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
          {/* ROW 1: Editorial Duo — Model Lab & Workflows (132px tall, layered micro-graphics) */}
          <div style={{ display: "grid", gridTemplateColumns: "1.14fr 1fr", gap: 11 }}>
            {/* Card 1: Model Lab — Obsidian Gradient + Frosted Tiered Leaderboard Micro-UI */}
            <button
              type="button"
              onClick={() => setSubView("model_lab")}
              className="tp-tap"
              style={{
                position: "relative",
                overflow: "hidden",
                border: "none",
                borderRadius: 22,
                padding: "15px 15px 14px",
                background: "linear-gradient(145deg, #22232A 0%, #111216 100%)",
                color: "#FFFFFF",
                display: "flex",
                flexDirection: "column",
                alignItems: "stretch",
                justifyContent: "space-between",
                textAlign: "left",
                height: 132,
                boxShadow: "0 12px 26px -12px rgba(15,23,42,0.38)",
                cursor: "pointer",
              }}
            >
              {/* Layered translucent ranking cards micro-graphic */}
              <div
                style={{
                  pointerEvents: "none",
                  position: "absolute",
                  top: 8,
                  right: -8,
                  width: 96,
                  height: 82,
                }}
              >
                <div
                  style={{
                    position: "absolute",
                    top: 12,
                    right: 26,
                    width: 58,
                    height: 60,
                    borderRadius: 11,
                    background: "rgba(255,255,255,0.06)",
                    border: "0.5px solid rgba(255,255,255,0.1)",
                    transform: "rotate(-9deg)",
                  }}
                />
                <div
                  style={{
                    position: "absolute",
                    top: 4,
                    right: 12,
                    width: 66,
                    height: 68,
                    borderRadius: 12,
                    background: "rgba(255,255,255,0.12)",
                    border: "0.5px solid rgba(255,255,255,0.18)",
                    backdropFilter: "blur(8px)",
                    padding: "9px 8px",
                    transform: "rotate(4deg)",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <span style={{ width: 6, height: 6, borderRadius: 99, background: "#FFFFFF" }} />
                    <span style={{ height: 3.5, flex: 1, borderRadius: 99, background: "rgba(255,255,255,0.82)" }} />
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <span style={{ width: 5, height: 5, borderRadius: 99, background: "rgba(255,255,255,0.45)" }} />
                    <span style={{ height: 3, width: "74%", borderRadius: 99, background: "rgba(255,255,255,0.36)" }} />
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <span style={{ width: 5, height: 5, borderRadius: 99, background: "rgba(255,255,255,0.28)" }} />
                    <span style={{ height: 3, width: "54%", borderRadius: 99, background: "rgba(255,255,255,0.22)" }} />
                  </div>
                  <div style={{ display: "flex", gap: 3, marginTop: 2 }}>
                    <span style={{ height: 9, flex: 1, borderRadius: 4, background: "rgba(255,255,255,0.18)" }} />
                    <span style={{ height: 9, flex: 1, borderRadius: 4, background: "rgba(255,255,255,0.09)" }} />
                  </div>
                </div>
              </div>

              <span
                style={{
                  position: "relative",
                  zIndex: 2,
                  fontSize: 9.5,
                  fontWeight: 650,
                  letterSpacing: "0.14em",
                  color: "rgba(255,255,255,0.45)",
                }}
              >
                MODEL LAB
              </span>

              <div style={{ position: "relative", zIndex: 2 }}>
                <div style={{ fontSize: 17.5, fontWeight: 650, color: "#FFFFFF", letterSpacing: "-0.025em" }}>
                  模型实验室
                </div>
                <div style={{ marginTop: 5, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 500, color: "rgba(255,255,255,0.72)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    #1 {(topThreeModels[0]?.name) || "Claude Fable 5.2"}
                  </span>
                  <span style={{ fontSize: 9.5, fontWeight: 700, padding: "2px 6px", borderRadius: 6, background: "rgba(255,255,255,0.14)", color: "#FFFFFF", flexShrink: 0 }}>
                    T1–T4
                  </span>
                </div>
              </div>
            </button>

            {/* Card 2: Workflows — Alabaster Dot-Grid + Bezier Node Flow Micro-Graphic */}
            <button
              type="button"
              onClick={() => setSubView("workflows")}
              className="tp-tap"
              style={{
                position: "relative",
                overflow: "hidden",
                border: "none",
                borderRadius: 22,
                padding: "15px 15px 14px",
                background: "linear-gradient(155deg, #FFFFFF 0%, #F3F4F6 100%)",
                boxShadow: "0 8px 20px -12px rgba(15,23,42,0.12), inset 0 0 0 0.5px rgba(15,23,42,0.08)",
                display: "flex",
                flexDirection: "column",
                alignItems: "stretch",
                justifyContent: "space-between",
                textAlign: "left",
                height: 132,
                cursor: "pointer",
              }}
            >
              {/* Subtle dot-grid + 3-node bezier flow SVG */}
              <div
                style={{
                  pointerEvents: "none",
                  position: "absolute",
                  inset: 0,
                  backgroundImage: "radial-gradient(rgba(24,24,27,0.065) 1px, transparent 1px)",
                  backgroundSize: "11px 11px",
                  opacity: 0.7,
                }}
              />
              <svg
                viewBox="0 0 110 74"
                style={{
                  pointerEvents: "none",
                  position: "absolute",
                  top: 8,
                  right: 6,
                  width: 96,
                  height: 64,
                }}
              >
                <path
                  d="M16 44 C 36 44, 38 18, 58 18 C 76 18, 78 40, 96 40"
                  fill="none"
                  stroke="#18181B"
                  strokeOpacity="0.22"
                  strokeWidth="1.5"
                  strokeDasharray="3 3"
                />
                <rect x="6" y="34" width="22" height="20" rx="6" fill="#FFFFFF" stroke="#18181B" strokeOpacity="0.14" />
                <circle cx="17" cy="44" r="3" fill="#18181B" />
                <rect x="46" y="8" width="24" height="20" rx="6" fill="#18181B" />
                <circle cx="58" cy="18" r="3" fill="#FFFFFF" />
                <rect x="82" y="30" width="22" height="20" rx="6" fill="#FFFFFF" stroke="#18181B" strokeOpacity="0.14" />
                <circle cx="93" cy="40" r="3" fill="#71717A" />
              </svg>

              <span
                style={{
                  position: "relative",
                  zIndex: 2,
                  fontSize: 9.5,
                  fontWeight: 650,
                  letterSpacing: "0.14em",
                  color: "#A1A1AA",
                }}
              >
                WORKFLOW
              </span>

              <div style={{ position: "relative", zIndex: 2 }}>
                <div style={{ fontSize: 17.5, fontWeight: 650, color: "#18181B", letterSpacing: "-0.025em" }}>
                  工作流
                </div>
                <div style={{ marginTop: 5, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
                  <span className="tp-tabular" style={{ fontSize: 11.5, color: "#71717A", fontWeight: 500 }}>
                    {workflowNets.length} 条自动链路
                  </span>
                  <ChevronRight size={13} style={{ color: "#A1A1AA" }} />
                </div>
              </div>
            </button>
          </div>

          {/* ROW 2: Three Crafted Architectural Cards (94px tall, subtle tonal depth + micro-graphics) */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 9 }}>
            {/* Card 3: Thinking Modules */}
            <button
              type="button"
              onClick={() => setSubView("skills")}
              className="tp-tap"
              style={{
                position: "relative",
                overflow: "hidden",
                height: 94,
                padding: "12px 11px 11px",
                borderRadius: 18,
                border: "none",
                background: "linear-gradient(155deg, #FFFFFF 0%, #F7F6F2 100%)",
                boxShadow: "0 4px 14px -8px rgba(15,23,42,0.12), inset 0 0 0 0.5px rgba(15,23,42,0.08)",
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                justifyContent: "space-between",
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              {/* Layered mini-cards silhouette */}
              <div style={{ pointerEvents: "none", position: "absolute", top: 8, right: 8, width: 34, height: 34 }}>
                <div style={{ position: "absolute", top: 4, right: 8, width: 22, height: 24, borderRadius: 6, background: "rgba(24,24,27,0.05)", border: "0.5px solid rgba(24,24,27,0.08)", transform: "rotate(-10deg)" }} />
                <div style={{ position: "absolute", top: 2, right: 2, width: 22, height: 24, borderRadius: 6, background: "#FFFFFF", border: "0.5px solid rgba(24,24,27,0.12)", transform: "rotate(5deg)", padding: "5px 4px", display: "flex", flexDirection: "column", gap: 3 }}>
                  <span style={{ height: 2, width: 10, borderRadius: 99, background: "#18181B" }} />
                  <span style={{ height: 2, width: 13, borderRadius: 99, background: "#D4D4D8" }} />
                  <span style={{ height: 2, width: 8, borderRadius: 99, background: "#E4E4E7" }} />
                </div>
              </div>
              <span className="tp-tabular" style={{ position: "relative", zIndex: 2, fontSize: 10, fontWeight: 650, color: "#A1A1AA" }}>
                {allSkills.length} 项
              </span>
              <div style={{ position: "relative", zIndex: 2 }}>
                <div style={{ fontSize: 13.5, fontWeight: 650, color: "#18181B", letterSpacing: "-0.02em" }}>
                  思考模块
                </div>
                <div style={{ fontSize: 10, color: "#71717A", marginTop: 1.5 }}>技能与安全扫描</div>
              </div>
            </button>

            {/* Card 4: MCP & Native Mail */}
            <button
              type="button"
              onClick={() => setSubView("mcp")}
              className="tp-tap"
              style={{
                position: "relative",
                overflow: "hidden",
                height: 94,
                padding: "12px 11px 11px",
                borderRadius: 18,
                border: "none",
                background: "linear-gradient(155deg, #FFFFFF 0%, #F2F4F8 100%)",
                boxShadow: "0 4px 14px -8px rgba(15,23,42,0.12), inset 0 0 0 0.5px rgba(15,23,42,0.08)",
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                justifyContent: "space-between",
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              {/* Dual-ring connector micro-graphic */}
              <svg
                viewBox="0 0 40 32"
                style={{ pointerEvents: "none", position: "absolute", top: 9, right: 8, width: 34, height: 28 }}
              >
                <circle cx="13" cy="16" r="8" fill="#FFFFFF" stroke="#18181B" strokeOpacity="0.16" strokeWidth="1.2" />
                <circle cx="25" cy="16" r="8" fill="rgba(24,24,27,0.06)" stroke="#18181B" strokeOpacity="0.28" strokeWidth="1.2" />
                <circle cx="19" cy="16" r="2.2" fill="#18181B" />
              </svg>
              <span className="tp-tabular" style={{ position: "relative", zIndex: 2, fontSize: 10, fontWeight: 650, color: "#A1A1AA" }}>
                {mcpServers.length || 2} 连接
              </span>
              <div style={{ position: "relative", zIndex: 2 }}>
                <div style={{ fontSize: 13.5, fontWeight: 650, color: "#18181B", letterSpacing: "-0.02em" }}>
                  MCP
                </div>
                <div style={{ fontSize: 10, color: "#71717A", marginTop: 1.5 }}>工具与邮箱直连</div>
              </div>
            </button>

            {/* Card 5: MiniApps */}
            <button
              type="button"
              onClick={() => setSubView("miniapps")}
              className="tp-tap"
              style={{
                position: "relative",
                overflow: "hidden",
                height: 94,
                padding: "12px 11px 11px",
                borderRadius: 18,
                border: "none",
                background: "linear-gradient(155deg, #FFFFFF 0%, #F4F4F6 100%)",
                boxShadow: "0 4px 14px -8px rgba(15,23,42,0.12), inset 0 0 0 0.5px rgba(15,23,42,0.08)",
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                justifyContent: "space-between",
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              {/* 2x2 Frosted App Tiles micro-graphic */}
              <div
                style={{
                  pointerEvents: "none",
                  position: "absolute",
                  top: 10,
                  right: 10,
                  display: "grid",
                  gridTemplateColumns: "11px 11px",
                  gap: 3.5,
                  transform: "rotate(6deg)",
                }}
              >
                <span style={{ width: 11, height: 11, borderRadius: 3.5, background: "#18181B" }} />
                <span style={{ width: 11, height: 11, borderRadius: 3.5, background: "#FFFFFF", border: "0.5px solid rgba(24,24,27,0.16)" }} />
                <span style={{ width: 11, height: 11, borderRadius: 3.5, background: "rgba(24,24,27,0.14)" }} />
                <span style={{ width: 11, height: 11, borderRadius: 3.5, background: "#FFFFFF", border: "0.5px solid rgba(24,24,27,0.16)" }} />
              </div>
              <span className="tp-tabular" style={{ position: "relative", zIndex: 2, fontSize: 10, fontWeight: 650, color: "#A1A1AA" }}>
                {miniApps.length} 个
              </span>
              <div style={{ position: "relative", zIndex: 2 }}>
                <div style={{ fontSize: 13.5, fontWeight: 650, color: "#18181B", letterSpacing: "-0.02em" }}>
                  小程序
                </div>
                <div style={{ fontSize: 10, color: "#71717A", marginTop: 1.5 }}>轻应用与巡检</div>
              </div>
            </button>
          </div>
        </div>

        {/* PLAN A: INLINE FILES HUB DIRECTLY ON WORKSPACE HOME (Real PDF/Doc/Canvas Previews!) */}
        <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
          {/* Files Header + Search + Upload */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "inline-flex", alignItems: "baseline", gap: 6 }}>
              <span style={{ fontSize: 16, fontWeight: 700, color: "#18181B", letterSpacing: "-0.02em" }}>文件</span>
              <span className="tp-tabular" style={{ fontSize: 11.5, color: "#A1A1AA" }}>
                {visibleFiles.length} 项
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 5, height: 28, width: 132, padding: "0 9px", borderRadius: 999, background: "#F4F4F5" }}>
                <Search size={11.5} color="#A1A1AA" />
                <input
                  value={fileSearch}
                  onChange={(e) => setFileSearch(e.target.value)}
                  placeholder="搜索文件…"
                  style={{ flex: 1, minWidth: 0, border: "none", background: "transparent", fontSize: 11.5, outline: "none" }}
                />
                {fileSearch && (
                  <button type="button" onClick={() => setFileSearch("")} style={{ border: "none", background: "transparent", color: "#A1A1AA", padding: 0 }}>
                    <X size={11} />
                  </button>
                )}
              </div>
              <div style={{ position: "relative" }}>
                <button
                  type="button"
                  onClick={() => setFileAddOpen((v) => !v)}
                  style={{ height: 28, padding: "0 10px", borderRadius: 999, border: "none", background: "#18181B", color: "#FFFFFF", fontSize: 11.5, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 3 }}
                >
                  <Plus size={12} /> 上传
                </button>
                {fileAddOpen && (
                  <div style={{ position: "absolute", top: "100%", right: 0, marginTop: 6, width: 168, borderRadius: 14, background: "#FFFFFF", padding: 6, boxShadow: "0 12px 32px rgba(15,23,42,0.14)", border: "0.5px solid rgba(15,23,42,0.08)", zIndex: 90 }}>
                    {[
                      { Icon: Upload, label: "上传本地文件" },
                      { Icon: FolderPlus, label: "新建文件夹" },
                      { Icon: FileText, label: "新建文档 / 表格" },
                    ].map((act) => (
                      <button
                        key={act.label}
                        type="button"
                        onClick={() => setFileAddOpen(false)}
                        style={{ width: "100%", padding: "8px 10px", borderRadius: 9, border: "none", background: "transparent", display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "#18181B" }}
                      >
                        <act.Icon size={13.5} color="#71717A" />
                        <span>{act.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Folder Navigation Bar (when inside a folder) */}
          {currentFolderId && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, overflowX: "auto" }}>
              <button
                type="button"
                onClick={() => setCurrentFolderId(docById.get(currentFolderId)?.parentId ?? null)}
                style={{ height: 26, padding: "0 9px", borderRadius: 999, border: "none", background: "#F4F4F5", color: "#18181B", fontSize: 11.5, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 3, flexShrink: 0 }}
              >
                <ArrowLeft size={12} /> 上一级
              </button>
              <button
                type="button"
                onClick={() => setCurrentFolderId(null)}
                style={{ height: 26, padding: "0 8px", borderRadius: 999, border: "none", background: "transparent", color: "#71717A", fontSize: 11.5, flexShrink: 0 }}
              >
                直接退出
              </button>
              <span style={{ fontSize: 12, fontWeight: 600, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {fileBreadcrumbs[fileBreadcrumbs.length - 1]?.title}
              </span>
            </div>
          )}

          {/* Type Filter Pills: 全部 / 文件夹 / PDF / 文档 / 表格 / 画布 / 图片 */}
          <div style={{ display: "flex", alignItems: "center", gap: 6, overflowX: "auto", scrollbarWidth: "none" }}>
            {(
              [
                { id: "all" as const, label: "全部" },
                { id: "folder" as const, label: "文件夹" },
                { id: "pdf" as const, label: "PDF" },
                { id: "doc" as const, label: "文档" },
                { id: "sheet" as const, label: "表格" },
                { id: "canvas" as const, label: "画布" },
                { id: "image" as const, label: "图片" },
              ] as const
            ).map((t) => {
              const active = fileScope === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setFileScope(t.id)}
                  style={{
                    height: 27,
                    padding: "0 11px",
                    borderRadius: 999,
                    border: active ? "none" : "0.5px solid #E4E4E7",
                    background: active ? "#18181B" : "#FFFFFF",
                    color: active ? "#FFFFFF" : "#52525B",
                    fontSize: 11.5,
                    fontWeight: active ? 600 : 500,
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                    cursor: "pointer",
                  }}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          {/* 3-Column Files Grid with Real PDF Page-1 / Image / Doc / Sheet / Canvas Thumbnails! */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>
            {visibleFiles.map((item) => {
              const isFolder = item.kind === "folder";
              const kids = isFolder ? childrenByParent.get(item.id) ?? [] : [];
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (isFolder) setCurrentFolderId(item.id);
                    else onOpenDoc(item.id);
                  }}
                  className="tp-tap"
                  style={{ border: "none", background: "transparent", padding: 0, textAlign: "left", display: "flex", flexDirection: "column", alignItems: "stretch", minWidth: 0 }}
                >
                  {isFolder ? (
                    <div style={{ position: "relative", height: 84, paddingTop: 8 }}>
                      <div style={{ position: "absolute", top: 0, left: 0, width: "46%", height: 14, borderRadius: "6px 6px 0 0", background: "#E8E9EE" }} />
                      <div style={{ position: "absolute", inset: "8px 0 0 0", borderRadius: "4px 11px 11px 11px", background: "#ECEEF2" }} />
                      {kids.length > 0 && (
                        <div style={{ position: "absolute", top: 12, left: 7, right: 7, height: 30, borderRadius: 6, background: "#FFFFFF", boxShadow: "0 2px 5px rgba(15,23,42,0.05)" }} />
                      )}
                      <div style={{ position: "absolute", inset: "22px 0 0 0", borderRadius: 10, background: "linear-gradient(180deg, #FBFBFD 0%, #F3F4F7 100%)", boxShadow: "inset 0 1px 0 #FFFFFF, 0 1px 2px rgba(15,23,42,0.05)", padding: "7px 8px", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                          <div style={{ display: "flex", gap: 2.5 }}>
                            {kids.some((c) => c.kind === "pdf") && <span style={{ width: 4.5, height: 4.5, borderRadius: 99, background: "#DC2626" }} />}
                            {kids.some((c) => isImageDoc(c)) && <span style={{ width: 4.5, height: 4.5, borderRadius: 99, background: "#7C3AED" }} />}
                          </div>
                          <span className="tp-tabular" style={{ fontSize: 9.5, color: "#71717A", fontWeight: 550 }}>{kids.length} 项</span>
                        </div>
                        <span style={{ fontSize: 9.5, color: "#A1A1AA", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {kids.length === 0 ? "空目录" : `${kids.length} 份`}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <MobileFileThumb item={item} apiBase={apiBase} height={84} />
                  )}
                  <div style={{ marginTop: 5, fontSize: 11.5, fontWeight: 550, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {item.title}
                  </div>
                  <div style={{ fontSize: 9.5, color: "#A1A1AA", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {isFolder ? formatShortTime(item.updatedAt) : `${formatBytes(item.pdfSizeBytes || item.fileSizeBytes) || formatShortTime(item.updatedAt)}`}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* ================================================================== */}
      {/* SUB-VIEW 1: NEW NATIVE MOBILE FILES CENTER (Zero Old DocsTab!)     */}
      {/* ================================================================== */}
      {subView === "docs" &&
        renderDedicatedSubView(
          "文件",
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {/* Compact Single-Screen Bot Activity Summary (Zero Horizontal Scroll!) */}
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <button
                type="button"
                onClick={() => botActivity.latestFile && onOpenDoc(botActivity.latestFile.id)}
                className="tp-tap"
                style={{
                  width: "100%",
                  padding: "10px 12px",
                  borderRadius: 14,
                  border: "0.5px solid #EAEAEF",
                  background: "#FAFAFB",
                  textAlign: "left",
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                }}
              >
                {botActivity.luna ? (
                  <BotAvatar bot={botActivity.luna} size={28} state="idle" />
                ) : (
                  <span style={{ width: 28, height: 28, borderRadius: 9, background: "#18181B", color: "#FFFFFF", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700, flexShrink: 0 }}>
                    L
                  </span>
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                    <span style={{ width: 6, height: 6, borderRadius: 99, background: "#4F46E5", flexShrink: 0 }} />
                    <span style={{ fontSize: 10.5, fontWeight: 600, color: "#52525B" }}>
                      {botActivity.luna?.name || "Luna"} 最新协作
                    </span>
                  </div>
                  <div style={{ fontSize: 12.5, fontWeight: 600, color: "#18181B", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {botActivity.latestFile?.title || "暂无最新文档"}
                  </div>
                </div>
                <ChevronRight size={14} style={{ color: "#A1A1AA", flexShrink: 0 }} />
              </button>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <button
                  type="button"
                  onClick={() => botActivity.reviewFolder && setCurrentFolderId(botActivity.reviewFolder.id)}
                  className="tp-tap"
                  style={{
                    padding: "9px 11px",
                    borderRadius: 13,
                    border: "0.5px solid #EAEAEF",
                    background: "#FFFFFF",
                    textAlign: "left",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    minWidth: 0,
                  }}
                >
                  <span style={{ width: 26, height: 26, borderRadius: 8, background: "#FEF3C7", color: "#B45309", display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                    <FileCheck2 size={13.5} />
                  </span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 10.5, fontWeight: 600, color: "#71717A" }}>待核查</div>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {botActivity.reviewFolder?.title || "全部已核查"}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setCurrentFolderId(null);
                    setFileScope("pdf");
                  }}
                  className="tp-tap"
                  style={{
                    padding: "9px 11px",
                    borderRadius: 13,
                    border: "0.5px solid #EAEAEF",
                    background: "#FFFFFF",
                    textAlign: "left",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    minWidth: 0,
                  }}
                >
                  <span style={{ width: 26, height: 26, borderRadius: 8, background: "#ECFDF5", color: "#047857", display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                    <FileText size={13.5} />
                  </span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 10.5, fontWeight: 600, color: "#71717A" }}>文件总览</div>
                    <div className="tp-tabular" style={{ fontSize: 12, fontWeight: 600, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {botActivity.totalFolders} 目录 · {botActivity.totalFiles} 份
                    </div>
                  </div>
                </button>
              </div>
            </div>

            {/* In-Place Toolbar: Rich Type Filter Strip OR Folder Back + Search */}
            <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingBottom: 8, borderBottom: "0.5px solid rgba(15,23,42,0.08)" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                {currentFolderId ? (
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, overflowX: "auto" }}>
                    <button
                      type="button"
                      onClick={() => setCurrentFolderId(docById.get(currentFolderId)?.parentId ?? null)}
                      style={{ height: 26, padding: "0 9px", borderRadius: 999, border: "none", background: "#F4F4F5", color: "#18181B", fontSize: 11.5, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 3, flexShrink: 0 }}
                    >
                      <ArrowLeft size={12} /> 上一级
                    </button>
                    <button
                      type="button"
                      onClick={() => setCurrentFolderId(null)}
                      style={{ height: 26, padding: "0 8px", borderRadius: 999, border: "none", background: "transparent", color: "#71717A", fontSize: 11.5, flexShrink: 0 }}
                    >
                      直接退出
                    </button>
                    <span style={{ fontSize: 12, fontWeight: 600, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {fileBreadcrumbs[fileBreadcrumbs.length - 1]?.title}
                    </span>
                  </div>
                ) : (
                  <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 600, color: "#71717A" }}>
                    共 {visibleFiles.length} 项
                  </span>
                )}

                <div style={{ display: "flex", alignItems: "center", gap: 6, height: 28, width: 146, padding: "0 9px", borderRadius: 999, background: "#F4F4F5", flexShrink: 0 }}>
                  <Search size={11.5} color="#A1A1AA" />
                  <input
                    value={fileSearch}
                    onChange={(e) => setFileSearch(e.target.value)}
                    placeholder="搜索文件名…"
                    style={{ flex: 1, minWidth: 0, border: "none", background: "transparent", fontSize: 11.5, outline: "none" }}
                  />
                  {fileSearch && (
                    <button type="button" onClick={() => setFileSearch("")} style={{ border: "none", background: "transparent", color: "#A1A1AA", padding: 0 }}>
                      <X size={11} />
                    </button>
                  )}
                </div>
              </div>

              {/* Scrollable Type Filter Pills: 全部 / 文件夹 / PDF / 文档 / 表格 / 画布 / 图片 */}
              <div style={{ display: "flex", alignItems: "center", gap: 6, overflowX: "auto", scrollbarWidth: "none" }}>
                {(
                  [
                    { id: "all" as const, label: "全部" },
                    { id: "folder" as const, label: "文件夹" },
                    { id: "pdf" as const, label: "PDF" },
                    { id: "doc" as const, label: "文档" },
                    { id: "sheet" as const, label: "表格" },
                    { id: "canvas" as const, label: "画布" },
                    { id: "image" as const, label: "图片" },
                  ] as const
                ).map((t) => {
                  const active = fileScope === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setFileScope(t.id)}
                      style={{
                        height: 26,
                        padding: "0 10px",
                        borderRadius: 999,
                        border: active ? "none" : "0.5px solid #E4E4E7",
                        background: active ? "#18181B" : "#FFFFFF",
                        color: active ? "#FFFFFF" : "#52525B",
                        fontSize: 11.5,
                        fontWeight: active ? 600 : 500,
                        whiteSpace: "nowrap",
                        flexShrink: 0,
                        cursor: "pointer",
                      }}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3-Column Sculptural Neutral Folders & Clean File Previews (NO 48-item truncation!) */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>
              {visibleFiles.map((item) => {
                const isFolder = item.kind === "folder";
                const kids = isFolder ? childrenByParent.get(item.id) ?? [] : [];
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (isFolder) setCurrentFolderId(item.id);
                      else onOpenDoc(item.id);
                    }}
                    className="tp-tap"
                    style={{ border: "none", background: "transparent", padding: 0, textAlign: "left", display: "flex", flexDirection: "column", alignItems: "stretch", minWidth: 0 }}
                  >
                    {isFolder ? (
                      <div style={{ position: "relative", height: 78, paddingTop: 8 }}>
                        <div style={{ position: "absolute", top: 0, left: 0, width: "46%", height: 14, borderRadius: "6px 6px 0 0", background: "#E8E9EE" }} />
                        <div style={{ position: "absolute", inset: "8px 0 0 0", borderRadius: "4px 11px 11px 11px", background: "#ECEEF2" }} />
                        {kids.length > 0 && (
                          <div style={{ position: "absolute", top: 12, left: 7, right: 7, height: 28, borderRadius: 6, background: "#FFFFFF", boxShadow: "0 2px 5px rgba(15,23,42,0.05)" }} />
                        )}
                        <div style={{ position: "absolute", inset: "21px 0 0 0", borderRadius: 10, background: "linear-gradient(180deg, #FBFBFD 0%, #F3F4F7 100%)", boxShadow: "inset 0 1px 0 #FFFFFF, 0 1px 2px rgba(15,23,42,0.05)", padding: "7px 8px", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                            <div style={{ display: "flex", gap: 2.5 }}>
                              {kids.some((c) => c.kind === "pdf") && <span style={{ width: 4.5, height: 4.5, borderRadius: 99, background: "#DC2626" }} />}
                              {kids.some((c) => isImageDoc(c)) && <span style={{ width: 4.5, height: 4.5, borderRadius: 99, background: "#7C3AED" }} />}
                            </div>
                            <span className="tp-tabular" style={{ fontSize: 9.5, color: "#71717A", fontWeight: 550 }}>{kids.length} 项</span>
                          </div>
                          <span style={{ fontSize: 9.5, color: "#A1A1AA", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {kids.length === 0 ? "空目录" : `${kids.length} 份`}
                          </span>
                        </div>
                      </div>
                    ) : isImageDoc(item) && item.fileUrl ? (
                      <div style={{ height: 78, borderRadius: 10, overflow: "hidden", background: "#F4F4F5" }}>
                        <img
                          src={resolveAuthedMediaUrl(item.fileUrl, apiBase) || item.fileUrl}
                          alt={item.title}
                          loading="lazy"
                          style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                        />
                      </div>
                    ) : item.kind === "design" || item.kind === "board" ? (
                      <div style={{ height: 78, borderRadius: 10, background: "#FAFAFB", border: "0.5px solid #EAEAEF", padding: 8, display: "flex", flexDirection: "column", justifyContent: "space-between", position: "relative", overflow: "hidden" }}>
                        <span style={{ fontSize: 8.5, fontWeight: 700, color: "#52525B", letterSpacing: "0.04em" }}>
                          {item.kind === "design" ? "UI 画布" : "白板"}
                        </span>
                        <div style={{ display: "grid", gridTemplateColumns: "1.2fr 1fr", gap: 4, alignItems: "end" }}>
                          <div style={{ height: 34, borderRadius: 5, background: "#FFFFFF", border: "0.5px solid #E4E4E7", padding: 4, display: "flex", flexDirection: "column", gap: 3 }}>
                            <div style={{ height: 5, width: "70%", borderRadius: 2, background: "#18181B" }} />
                            <div style={{ height: 3, width: "90%", borderRadius: 2, background: "#E4E4E7" }} />
                            <div style={{ height: 8, width: "100%", borderRadius: 3, background: "#F4F4F5", marginTop: "auto" }} />
                          </div>
                          <div style={{ height: 26, borderRadius: 5, background: "#FFFFFF", border: "0.5px solid #E4E4E7" }} />
                        </div>
                      </div>
                    ) : item.kind === "sheet" ? (
                      <div style={{ height: 78, borderRadius: 10, background: "#F5F5F7", padding: 7, display: "flex", flexDirection: "column", gap: 3 }}>
                        <span style={{ fontSize: 8.5, fontWeight: 700, color: "#059669" }}>表格</span>
                        <div style={{ flex: 1, display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 2 }}>
                          {Array.from({ length: 9 }).map((_, cIdx) => (
                            <div key={cIdx} style={{ borderRadius: 2, background: cIdx < 3 ? "#E4E4E7" : "#FFFFFF" }} />
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div style={{ height: 78, borderRadius: 10, background: "#F5F5F7", padding: "8px 8px 0", display: "flex" }}>
                        <div style={{ flex: 1, borderRadius: "6px 6px 0 0", background: "#FFFFFF", padding: 7, boxShadow: "0 2px 8px rgba(15,23,42,0.05)", display: "flex", flexDirection: "column", justifyContent: "space-between", overflow: "hidden" }}>
                          <span style={{ fontSize: 8.5, fontWeight: 700, color: item.kind === "pdf" ? "#DC2626" : "#71717A" }}>
                            {item.kind === "pdf" ? "PDF" : "文档"}
                          </span>
                          {item.content && item.content.trim() && !item.content.trim().startsWith("{") ? (
                            <div style={{ fontSize: 7.5, lineHeight: 1.35, color: "#52525B", display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                              {item.content.replace(/[#*_`>\[\]]/g, "").trim().slice(0, 70)}
                            </div>
                          ) : (
                            <div style={{ display: "flex", flexDirection: "column", gap: 3, paddingBottom: 4 }}>
                              <div style={{ height: 2.5, width: "80%", borderRadius: 99, background: "#ECECEF" }} />
                              <div style={{ height: 2.5, width: "58%", borderRadius: 99, background: "#F4F4F5" }} />
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                    <div style={{ marginTop: 5, fontSize: 11.5, fontWeight: 550, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {item.title}
                    </div>
                    <div style={{ fontSize: 9.5, color: "#A1A1AA", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {isFolder ? formatShortTime(item.updatedAt) : `${formatBytes(item.pdfSizeBytes || item.fileSizeBytes) || formatShortTime(item.updatedAt)}`}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>,
          <div style={{ position: "relative" }}>
            <button
              type="button"
              onClick={() => setFileAddOpen((v) => !v)}
              style={{ height: 28, padding: "0 10px", borderRadius: 999, border: "none", background: "#18181B", color: "#FFFFFF", fontSize: 11.5, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 4 }}
            >
              <Plus size={12.5} /> 上传
            </button>
            {fileAddOpen && (
              <div style={{ position: "absolute", top: "100%", right: 0, marginTop: 6, width: 170, borderRadius: 14, background: "#FFFFFF", padding: 6, boxShadow: "0 12px 32px rgba(15,23,42,0.14)", border: "0.5px solid rgba(15,23,42,0.08)", zIndex: 90 }}>
                {[
                  { Icon: Upload, label: "上传本地文件" },
                  { Icon: FolderPlus, label: "新建文件夹" },
                  { Icon: FileText, label: "新建文档 / 表格" },
                ].map((act) => (
                  <button
                    key={act.label}
                    type="button"
                    onClick={() => setFileAddOpen(false)}
                    style={{ width: "100%", padding: "8px 10px", borderRadius: 9, border: "none", background: "transparent", display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "#18181B" }}
                  >
                    <act.Icon size={13.5} color="#71717A" />
                    <span>{act.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>,
        )}

      {/* ================================================================== */}
      {/* SUB-VIEW 7: REAL PROJECT COLLABORATION HUB (Not a File Clone!)     */}
      {/* ================================================================== */}
      {subView === "project" && (() => {
        const proj = (snapshot.projects ?? []).find((p) => p.id === activeProjectId);
        if (!proj) return null;
        const projBots = (snapshot.bots ?? []).filter((b) => (proj.botIds ?? []).includes(b.id));
        const projGroups = (snapshot.groups ?? []).filter((g) => g.projectId === proj.id);
        const projDocs = allDocs.filter((d) => d.projectId === proj.id && d.kind !== "folder");
        return renderDedicatedSubView(
          proj.name,
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {/* Project Overview & Shared Markdown */}
            <div style={{ padding: "14px 15px", borderRadius: 16, background: "#FAFAFB", border: "0.5px solid #EAEAEF" }}>
              <div style={{ fontSize: 15, fontWeight: 700, color: "#18181B" }}>{proj.name}</div>
              {proj.description && (
                <div style={{ fontSize: 12.5, color: "#52525B", marginTop: 4, lineHeight: 1.5 }}>{proj.description}</div>
              )}
              {proj.sharedMarkdown && proj.sharedMarkdown.trim() && (
                <div style={{ marginTop: 10, paddingTop: 10, borderTop: "0.5px solid #EAEAEF", fontSize: 12, color: "#3F3F46", lineHeight: 1.55, whiteSpace: "pre-wrap", maxHeight: 120, overflow: "hidden" }}>
                  {proj.sharedMarkdown.trim().slice(0, 260)}
                </div>
              )}
            </div>

            {/* Project Groups & Collaborating Bots */}
            {(projGroups.length > 0 || projBots.length > 0) && (
              <div>
                <div style={{ fontSize: 12, fontWeight: 650, color: "#71717A", marginBottom: 8 }}>
                  项目群聊与协作 Bot ({projGroups.length + projBots.length})
                </div>
                <div style={{ borderRadius: 16, background: "#FFFFFF", border: "0.5px solid #EAEAEF", overflow: "hidden" }}>
                  {projGroups.map((g, idx) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => {
                        setSubView(null);
                        onOpenThread(g.threadId);
                      }}
                      className="tp-tap"
                      style={{ width: "100%", padding: "11px 14px", border: "none", borderTop: idx > 0 ? "0.5px solid #F0F0F2" : "none", background: "transparent", display: "flex", alignItems: "center", justifyContent: "space-between", textAlign: "left" }}
                    >
                      <div>
                        <div style={{ fontSize: 13.5, fontWeight: 600, color: "#18181B" }}># {g.name}</div>
                        <div style={{ fontSize: 11, color: "#A1A1AA", marginTop: 1 }}>项目群聊 · 点击进入对话</div>
                      </div>
                      <ChevronRight size={14} color="#A1A1AA" />
                    </button>
                  ))}
                  {projBots.map((bot, idx) => (
                    <button
                      key={bot.id}
                      type="button"
                      onClick={() => {
                        setSubView(null);
                        onOpenThread(bot.dmThreadId);
                      }}
                      className="tp-tap"
                      style={{ width: "100%", padding: "10px 14px", border: "none", borderTop: projGroups.length > 0 || idx > 0 ? "0.5px solid #F0F0F2" : "none", background: "transparent", display: "flex", alignItems: "center", justifyContent: "space-between", textAlign: "left" }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <BotAvatar bot={bot} size={32} showBusyDot />
                        <div>
                          <div style={{ fontSize: 13.5, fontWeight: 600, color: "#18181B" }}>{bot.name}</div>
                          <div style={{ fontSize: 11, color: "#A1A1AA" }}>{bot.title || "项目协作助理"}</div>
                        </div>
                      </div>
                      <ChevronRight size={14} color="#A1A1AA" />
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Project Linked Documents */}
            <div>
              <div style={{ fontSize: 12, fontWeight: 650, color: "#71717A", marginBottom: 8 }}>
                项目关联资料 ({projDocs.length})
              </div>
              {projDocs.length === 0 ? (
                <div style={{ padding: "20px 0", textAlign: "center", fontSize: 12.5, color: "#A1A1AA", borderRadius: 14, background: "#FAFAFB" }}>
                  该项目暂无关联文档
                </div>
              ) : (
                <div style={{ borderRadius: 16, background: "#FFFFFF", border: "0.5px solid #EAEAEF", overflow: "hidden" }}>
                  {projDocs.slice(0, 20).map((doc, idx) => (
                    <button
                      key={doc.id}
                      type="button"
                      onClick={() => {
                        setSubView(null);
                        onOpenDoc(doc.id);
                      }}
                      className="tp-tap"
                      style={{ width: "100%", padding: "11px 14px", border: "none", borderTop: idx > 0 ? "0.5px solid #F0F0F2" : "none", background: "transparent", display: "flex", alignItems: "center", justifyContent: "space-between", textAlign: "left" }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13.5, fontWeight: 550, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{doc.title}</div>
                        <div style={{ fontSize: 11, color: "#A1A1AA", marginTop: 1 }}>{formatShortTime(doc.updatedAt)}</div>
                      </div>
                      <ChevronRight size={14} color="#A1A1AA" style={{ flexShrink: 0 }} />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>,
        );
      })()}

      {/* ================================================================== */}
      {/* SUB-VIEW 2: MODEL LAB (Instant Open from Snapshot + Tier Routing)  */}
      {/* ================================================================== */}
      {subView === "model_lab" && (
        <MobileModelLabSheet apiBase={apiBase} snapshot={snapshot} onClose={() => setSubView(null)} />
      )}

      {/* ================================================================== */}
      {/* SUB-VIEW 3: ULTRA-MINIMAL WORKFLOW NETWORKS                        */}
      {/* ================================================================== */}
      {subView === "workflows" &&
        renderDedicatedSubView(
          `工作流 (${workflowNets.length})`,
          workflowNets.length === 0 ? (
            <div style={{ padding: "48px 0", textAlign: "center", fontSize: 13, color: "#A1A1AA" }}>
              暂无工作流网络
            </div>
          ) : (
            <div style={{ borderRadius: 18, background: "#FFFFFF", border: "0.5px solid #EAEAEF", overflow: "hidden" }}>
              {workflowNets.map((net, idx) => (
                <div
                  key={net.id}
                  style={{
                    padding: "13px 15px",
                    borderTop: idx > 0 ? "0.5px solid #F0F0F2" : "none",
                    display: "flex",
                    flexDirection: "column",
                    gap: 7,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <span
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: 99,
                          background: net.enabled !== false ? "#18181B" : "#D4D4D8",
                          flexShrink: 0,
                        }}
                      />
                      <span style={{ fontSize: 14, fontWeight: 600, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {net.name}
                      </span>
                    </div>
                    <span style={{ fontSize: 11, color: net.enabled !== false ? "#52525B" : "#A1A1AA", flexShrink: 0 }}>
                      {net.enabled !== false ? "启用" : "停用"}
                    </span>
                  </div>

                  {net.description && (
                    <div style={{ fontSize: 12, color: "#71717A", lineHeight: 1.45, paddingLeft: 15 }}>
                      {net.description}
                    </div>
                  )}

                  {Array.isArray(net.nodes) && net.nodes.length > 0 && (
                    <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap", paddingLeft: 15 }}>
                      {net.nodes.slice(0, 4).map((node, nIdx) => (
                        <React.Fragment key={node.id}>
                          {nIdx > 0 && <span style={{ fontSize: 10, color: "#D4D4D8" }}>→</span>}
                          <span style={{ fontSize: 11, color: "#52525B", background: "#F4F4F5", padding: "2px 7px", borderRadius: 6 }}>
                            {node.label || node.type || "节点"}
                          </span>
                        </React.Fragment>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ),
        )}

      {/* ================================================================== */}
      {/* SUB-VIEW 4: THINKING MODULES & SKILLS + QUICK ADD                  */}
      {/* ================================================================== */}
      {subView === "skills" &&
        renderDedicatedSubView(
          "思考模块与技能",
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {/* GitHub Skill Import + NVIDIA Security Scan (Matches Desktop!) */}
            <div style={{ padding: "12px 13px", borderRadius: 16, background: "#FAFAFB", border: "0.5px solid #EAEAEF", display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ fontSize: 12, fontWeight: 650, color: "#18181B", display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <Link2 size={13} /> 从 GitHub 导入技能
                </span>
                <span style={{ fontSize: 10, fontWeight: 600, color: "#059669", background: "#ECFDF5", padding: "2px 7px", borderRadius: 999, display: "inline-flex", alignItems: "center", gap: 3 }}>
                  <ShieldCheck size={10.5} /> NVIDIA 安全扫描
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  value={githubSkillUrl}
                  onChange={(e) => setGithubSkillUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleImportGithubSkill();
                  }}
                  placeholder="粘贴 GitHub SKILL.md 链接…"
                  style={{ flex: 1, minWidth: 0, height: 34, padding: "0 11px", borderRadius: 10, border: "0.5px solid #E4E4E7", background: "#FFFFFF", fontSize: 12.5, outline: "none" }}
                />
                <button
                  type="button"
                  disabled={!githubSkillUrl.trim() || importingSkill}
                  onClick={() => void handleImportGithubSkill()}
                  style={{
                    height: 34,
                    padding: "0 13px",
                    borderRadius: 10,
                    border: "none",
                    background: githubSkillUrl.trim() && !importingSkill ? "#18181B" : "#D4D4D8",
                    color: "#FFFFFF",
                    fontSize: 12,
                    fontWeight: 600,
                    flexShrink: 0,
                  }}
                >
                  {importingSkill ? "拉取中…" : "导入"}
                </button>
              </div>
              {importFeedback && (
                <div style={{ fontSize: 11.5, color: importFeedback.kind === "err" ? "#DC2626" : "#059669" }}>
                  {importFeedback.text}
                </div>
              )}
            </div>

            {/* Thinking Module Presets (Full Edit + Switch + Slot Mapping) */}
            <div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 650, color: "#71717A" }}>思考模块预设 ({thinkingPresets.length})</span>
                  {skillNotice && (
                    <span style={{ fontSize: 11, fontWeight: 600, color: "#059669", display: "inline-flex", alignItems: "center", gap: 2 }}>
                      <Check size={11} /> {skillNotice}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleCreatePreset}
                  style={{
                    height: 24,
                    padding: "0 9px",
                    borderRadius: 999,
                    border: "none",
                    background: "#18181B",
                    color: "#FFFFFF",
                    fontSize: 11,
                    fontWeight: 600,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 3,
                    cursor: "pointer",
                  }}
                >
                  <Plus size={11} /> 新建预设
                </button>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {thinkingPresets.map((preset) => {
                  const active = preset.id === activePresetId;
                  const isEditing = editingPresetId === preset.id;
                  const slotEntries = Object.entries(preset.slotSkillMap ?? {});
                  return (
                    <div
                      key={preset.id}
                      style={{
                        padding: "12px 13px",
                        borderRadius: 15,
                        background: isEditing ? "#FFFFFF" : active ? "#18181B" : "#F5F6F8",
                        color: isEditing ? "#18181B" : active ? "#FFFFFF" : "#18181B",
                        border: isEditing ? "1px solid #18181B" : "0.5px solid transparent",
                      }}
                    >
                      {isEditing ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                            <span style={{ fontSize: 12, fontWeight: 700 }}>编辑思考模块</span>
                            <div style={{ display: "inline-flex", gap: 6 }}>
                              {!preset.isBuiltIn && (
                                <button
                                  type="button"
                                  onClick={() => handleDeletePreset(preset.id)}
                                  style={{ height: 26, padding: "0 8px", borderRadius: 8, border: "none", background: "#FEE2E2", color: "#DC2626", fontSize: 11, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 3, cursor: "pointer" }}
                                >
                                  <Trash2 size={11} /> 删除
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setEditingPresetId(null)}
                                style={{ height: 26, padding: "0 9px", borderRadius: 8, border: "none", background: "#F4F4F5", color: "#52525B", fontSize: 11, fontWeight: 600, cursor: "pointer" }}
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                onClick={handleSavePresetDraft}
                                style={{ height: 26, padding: "0 10px", borderRadius: 8, border: "none", background: "#18181B", color: "#FFFFFF", fontSize: 11, fontWeight: 600, cursor: "pointer" }}
                              >
                                保存
                              </button>
                            </div>
                          </div>

                          <input
                            value={draftPresetName}
                            onChange={(e) => setDraftPresetName(e.target.value)}
                            placeholder="预设名称"
                            style={{ height: 34, padding: "0 10px", borderRadius: 9, border: "0.5px solid #E4E4E7", background: "#FAFAFB", fontSize: 13, fontWeight: 600, outline: "none" }}
                          />
                          <input
                            value={draftPresetDesc}
                            onChange={(e) => setDraftPresetDesc(e.target.value)}
                            placeholder="简短说明…"
                            style={{ height: 32, padding: "0 10px", borderRadius: 9, border: "0.5px solid #E4E4E7", background: "#FAFAFB", fontSize: 12, outline: "none" }}
                          />

                          {/* Slot -> Skill Bindings (Custom 3pace Picker Trigger, ZERO native <select>!) */}
                          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                            <span style={{ fontSize: 11, fontWeight: 600, color: "#71717A" }}>
                              槽位技能挂载 ({Object.keys(draftSlotMap).length})
                            </span>
                            {Object.entries(draftSlotMap).map(([slotKey, skillId]) => {
                              const boundSkill = allSkills.find((sk) => sk.id === skillId);
                              return (
                                <div key={slotKey} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                  <span style={{ width: 68, fontSize: 11.5, fontWeight: 600, color: "#3F3F46", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flexShrink: 0 }}>
                                    {slotKey}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSlotPickerQuery("");
                                      setSlotPickerKey(slotKey);
                                    }}
                                    style={{
                                      flex: 1,
                                      minWidth: 0,
                                      height: 32,
                                      padding: "0 10px",
                                      borderRadius: 9,
                                      border: "0.5px solid #E4E4E7",
                                      background: "#FFFFFF",
                                      color: boundSkill ? "#18181B" : "#A1A1AA",
                                      fontSize: 12,
                                      fontWeight: boundSkill ? 550 : 400,
                                      display: "flex",
                                      alignItems: "center",
                                      justifyContent: "space-between",
                                      gap: 6,
                                      cursor: "pointer",
                                    }}
                                  >
                                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                      {boundSkill ? boundSkill.name : "点击选择挂载技能…"}
                                    </span>
                                    <ChevronRight size={12.5} style={{ color: "#A1A1AA", flexShrink: 0 }} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setDraftSlotMap((prev) => {
                                        const copy = { ...prev };
                                        delete copy[slotKey];
                                        return copy;
                                      })
                                    }
                                    style={{ width: 26, height: 26, borderRadius: 8, border: "none", background: "#F4F4F5", color: "#71717A", display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer", flexShrink: 0 }}
                                  >
                                    <X size={11.5} />
                                  </button>
                                </div>
                              );
                            })}

                            {/* Add New Slot */}
                            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2 }}>
                              <input
                                value={newSlotName}
                                onChange={(e) => setNewSlotName(e.target.value)}
                                placeholder="新增槽位名（如：安全审计）"
                                style={{ flex: 1, minWidth: 0, height: 30, padding: "0 9px", borderRadius: 8, border: "0.5px solid #E4E4E7", background: "#FAFAFB", fontSize: 11.5, outline: "none" }}
                              />
                              <button
                                type="button"
                                disabled={!newSlotName.trim()}
                                onClick={() => {
                                  const key = newSlotName.trim();
                                  if (!key) return;
                                  setDraftSlotMap((prev) => ({ ...prev, [key]: allSkills[0]?.id ?? "" }));
                                  setNewSlotName("");
                                }}
                                style={{ height: 30, padding: "0 10px", borderRadius: 8, border: "none", background: newSlotName.trim() ? "#18181B" : "#E4E4E7", color: "#FFFFFF", fontSize: 11, fontWeight: 600, cursor: "pointer" }}
                              >
                                + 槽位
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                              <span style={{ fontSize: 13.5, fontWeight: 650, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {preset.name}
                              </span>
                              <span style={{ fontSize: 10, padding: "1px 6px", borderRadius: 999, background: active ? "rgba(255,255,255,0.16)" : "#E4E4E7", color: active ? "#FFFFFF" : "#52525B", flexShrink: 0 }}>
                                {slotEntries.length} 槽位
                              </span>
                            </div>
                            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                              {!active && (
                                <button
                                  type="button"
                                  onClick={() => void persistThinkingPresets(thinkingPresets, preset.id, `已启用「${preset.name}」`)}
                                  style={{ height: 24, padding: "0 8px", borderRadius: 999, border: "none", background: "#18181B", color: "#FFFFFF", fontSize: 10.5, fontWeight: 600, cursor: "pointer" }}
                                >
                                  启用
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => startEditPreset(preset)}
                                style={{
                                  height: 24,
                                  padding: "0 8px",
                                  borderRadius: 999,
                                  border: "none",
                                  background: active ? "rgba(255,255,255,0.16)" : "#FFFFFF",
                                  color: active ? "#FFFFFF" : "#18181B",
                                  fontSize: 10.5,
                                  fontWeight: 600,
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 3,
                                  cursor: "pointer",
                                }}
                              >
                                <Pencil size={10.5} /> 编辑
                              </button>
                            </div>
                          </div>
                          {preset.description && (
                            <div style={{ fontSize: 11.5, opacity: 0.72, marginTop: 4, lineHeight: 1.4 }}>{preset.description}</div>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Searchable & Editable Skills List (79 real skills!) */}
            <div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 650, color: "#71717A" }}>全部技能 ({allSkills.length})</span>
                <input
                  value={skillQuery}
                  onChange={(e) => setSkillQuery(e.target.value)}
                  placeholder="过滤技能…"
                  style={{ width: 120, height: 26, borderRadius: 999, border: "none", background: "#F4F4F5", padding: "0 10px", fontSize: 11.5, outline: "none" }}
                />
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {allSkills
                  .filter((s) => !skillQuery.trim() || `${s.name} ${s.description || ""}`.toLowerCase().includes(skillQuery.toLowerCase()))
                  .slice(0, 30)
                  .map((s) => {
                    const isEditingSkill = editingSkillId === s.id;
                    return (
                      <div key={s.id} style={{ padding: "11px 13px", borderRadius: 14, background: "#FFFFFF", boxShadow: isEditingSkill ? "0 0 0 1px #18181B" : "0 1px 4px rgba(15,23,42,0.045), inset 0 0 0 0.5px rgba(15,23,42,0.05)" }}>
                        {isEditingSkill ? (
                          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                            <input
                              value={editSkillName}
                              onChange={(e) => setEditSkillName(e.target.value)}
                              placeholder="技能名称"
                              style={{ height: 32, padding: "0 9px", borderRadius: 8, border: "0.5px solid #E4E4E7", background: "#FAFAFB", fontSize: 13, fontWeight: 600, outline: "none" }}
                            />
                            <textarea
                              value={editSkillDesc}
                              onChange={(e) => setEditSkillDesc(e.target.value)}
                              rows={2}
                              placeholder="技能描述…"
                              style={{ padding: "7px 9px", borderRadius: 8, border: "0.5px solid #E4E4E7", background: "#FAFAFB", fontSize: 12, outline: "none", resize: "none" }}
                            />
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                              <button
                                type="button"
                                onClick={() => void handleDeleteSkill(s.id)}
                                style={{ height: 26, padding: "0 8px", borderRadius: 8, border: "none", background: "#FEE2E2", color: "#DC2626", fontSize: 11, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 3, cursor: "pointer" }}
                              >
                                <Trash2 size={11} /> 删除
                              </button>
                              <div style={{ display: "inline-flex", gap: 6 }}>
                                <button
                                  type="button"
                                  onClick={() => setEditingSkillId(null)}
                                  style={{ height: 26, padding: "0 9px", borderRadius: 8, border: "none", background: "#F4F4F5", color: "#52525B", fontSize: 11, fontWeight: 600, cursor: "pointer" }}
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleSaveSkillEdit(s.id)}
                                  style={{ height: 26, padding: "0 10px", borderRadius: 8, border: "none", background: "#18181B", color: "#FFFFFF", fontSize: 11, fontWeight: 600, cursor: "pointer" }}
                                >
                                  保存
                                </button>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontSize: 13.5, fontWeight: 600, color: "#18181B" }}>{s.name}</div>
                              {s.description && (
                                <div style={{ fontSize: 11.5, color: "#71717A", marginTop: 3, lineHeight: 1.45, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                                  {s.description}
                                </div>
                              )}
                            </div>
                              <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                                <button
                                  type="button"
                                  onClick={() => void handleScanSkillNvidia(s.id)}
                                  title="NVIDIA 安全扫描"
                                  style={{
                                    height: 26,
                                    padding: "0 7px",
                                    borderRadius: 8,
                                    border: "none",
                                    background:
                                      scanResultMap[s.id]?.status === "safe"
                                        ? "#ECFDF5"
                                        : scanResultMap[s.id]?.status === "warn"
                                          ? "#FEF3C7"
                                          : "#F4F4F5",
                                    color:
                                      scanResultMap[s.id]?.status === "safe"
                                        ? "#059669"
                                        : scanResultMap[s.id]?.status === "warn"
                                          ? "#B45309"
                                          : "#52525B",
                                    fontSize: 10.5,
                                    fontWeight: 600,
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 3,
                                    cursor: "pointer",
                                  }}
                                >
                                  {scanResultMap[s.id]?.status === "warn" ? <ShieldAlert size={11} /> : <ShieldCheck size={11} />}
                                  <span>{scanResultMap[s.id]?.label || "扫描"}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingSkillId(s.id);
                                    setEditSkillName(s.name);
                                    setEditSkillDesc(s.description ?? "");
                                  }}
                                  title="编辑技能"
                                  style={{ width: 26, height: 26, borderRadius: 8, border: "none", background: "#F4F4F5", color: "#52525B", display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}
                                >
                                  <Pencil size={12} />
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
              </div>
            </div>

            {/* Custom 3pace Bottom Sheet Skill Picker (Zero Native Select!) */}
            {slotPickerKey && (
              <div
                onClick={() => setSlotPickerKey(null)}
                style={{
                  position: "fixed",
                  inset: 0,
                  zIndex: 95,
                  background: "rgba(15, 23, 42, 0.34)",
                  display: "flex",
                  alignItems: "flex-end",
                }}
              >
                <div
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    width: "100%",
                    maxHeight: "72%",
                    borderTopLeftRadius: 22,
                    borderTopRightRadius: 22,
                    background: "#FFFFFF",
                    display: "flex",
                    flexDirection: "column",
                    overflow: "hidden",
                    paddingBottom: "max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 16px)",
                  }}
                >
                  <div style={{ padding: "14px 16px 10px", display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: "0.5px solid #F0F0F2" }}>
                    <span style={{ fontSize: 14.5, fontWeight: 700, color: "#18181B" }}>
                      为「{slotPickerKey}」选择技能
                    </span>
                    <button
                      type="button"
                      onClick={() => setSlotPickerKey(null)}
                      style={{ width: 28, height: 28, borderRadius: 999, border: "none", background: "#F4F4F5", color: "#52525B", display: "inline-flex", alignItems: "center", justifyContent: "center" }}
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <div style={{ padding: "10px 16px 8px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, height: 36, padding: "0 11px", borderRadius: 10, background: "#F4F4F5" }}>
                      <Search size={14} color="#A1A1AA" />
                      <input
                        value={slotPickerQuery}
                        onChange={(e) => setSlotPickerQuery(e.target.value)}
                        placeholder="搜索技能…"
                        style={{ flex: 1, border: "none", outline: "none", background: "transparent", fontSize: 13 }}
                      />
                    </div>
                  </div>
                  <div style={{ flex: 1, overflowY: "auto", padding: "0 16px 12px" }}>
                    <button
                      type="button"
                      onClick={() => {
                        setDraftSlotMap((prev) => ({ ...prev, [slotPickerKey]: "" }));
                        setSlotPickerKey(null);
                      }}
                      style={{
                        width: "100%",
                        padding: "11px 8px",
                        border: "none",
                        borderBottom: "0.5px solid #F4F4F5",
                        background: "transparent",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        fontSize: 13,
                        color: "#71717A",
                      }}
                    >
                      <span>不挂载（留空）</span>
                      {!draftSlotMap[slotPickerKey] && <Check size={14} color="#18181B" />}
                    </button>
                    {allSkills
                      .filter((sk) => !slotPickerQuery.trim() || `${sk.name} ${sk.description || ""}`.toLowerCase().includes(slotPickerQuery.toLowerCase()))
                      .map((sk) => {
                        const selected = draftSlotMap[slotPickerKey] === sk.id;
                        return (
                          <button
                            key={sk.id}
                            type="button"
                            onClick={() => {
                              setDraftSlotMap((prev) => ({ ...prev, [slotPickerKey]: sk.id }));
                              setSlotPickerKey(null);
                            }}
                            style={{
                              width: "100%",
                              padding: "11px 8px",
                              border: "none",
                              borderBottom: "0.5px solid #F4F4F5",
                              background: "transparent",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 10,
                              textAlign: "left",
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 13.5, fontWeight: selected ? 650 : 500, color: "#18181B" }}>{sk.name}</div>
                              {sk.description && (
                                <div style={{ fontSize: 11, color: "#A1A1AA", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {sk.description}
                                </div>
                              )}
                            </div>
                            {selected && <Check size={14} color="#18181B" style={{ flexShrink: 0 }} />}
                          </button>
                        );
                      })}
                  </div>
                </div>
              </div>
            )}
          </div>,
        )}

      {/* ================================================================== */}
      {/* SUB-VIEW 5: REAL MCP SERVERS + 6 NATIVE MAIL BRAND CARDS           */}
      {/* ================================================================== */}
      {subView === "mcp" &&
        renderDedicatedSubView(
          "MCP 与邮箱直连",
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {/* Native Mail Direct-Connect: 6 Split Brand Cards */}
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 2px" }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: "#71717A", letterSpacing: "0.02em" }}>
                  原生邮箱直连 (IMAP / SMTP)
                </span>
                <span style={{ fontSize: 11, color: "#A1A1AA" }}>
                  已连 {nativeMailAccounts.length} 个
                </span>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                {NATIVE_MAIL_PRESETS.map((preset) => {
                  const connected = nativeMailAccounts.filter((a) => matchMailPresetId(a) === preset.id);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => openMailPresetModal(preset)}
                      className="tp-tap"
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "flex-start",
                        gap: 6,
                        padding: "12px 13px",
                        borderRadius: 15,
                        border: connected.length > 0 ? "1px solid #18181B" : "0.5px solid rgba(15,23,42,0.08)",
                        background: "#FFFFFF",
                        textAlign: "left",
                        cursor: "pointer",
                        boxShadow: "0 2px 8px rgba(15,23,42,0.04)",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" }}>
                        <span
                          style={{
                            width: 28,
                            height: 28,
                            borderRadius: 8,
                            background: connected.length > 0 ? "#18181B" : "#F4F4F5",
                            color: connected.length > 0 ? "#FFFFFF" : "#18181B",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          <Mail size={14} />
                        </span>
                        {connected.length > 0 ? (
                          <span style={{ fontSize: 10.5, fontWeight: 650, color: "#059669" }}>
                            已连 {connected.length}
                          </span>
                        ) : (
                          <span style={{ fontSize: 10.5, fontWeight: 600, color: "#A1A1AA" }}>配置</span>
                        )}
                      </div>
                      <div style={{ minWidth: 0, width: "100%" }}>
                        <div style={{ fontSize: 13, fontWeight: 650, color: "#18181B" }}>{preset.cardTitle}</div>
                        <div
                          style={{
                            fontSize: 10.5,
                            color: "#71717A",
                            marginTop: 2,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {connected[0]?.email ?? preset.subtitle}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {nativeMailAccounts.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}>
                  {nativeMailAccounts.map((acc) => (
                    <div
                      key={acc.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        padding: "9px 12px",
                        borderRadius: 12,
                        background: "#F9FAFB",
                        border: "0.5px solid rgba(15,23,42,0.06)",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 600, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {acc.email}
                        </div>
                        <div style={{ fontSize: 10.5, color: "#71717A" }}>
                          {acc.imapHost || acc.label || "IMAP 直连"}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDisconnectNativeMail(acc.id)}
                        style={{
                          padding: "4px 9px",
                          borderRadius: 8,
                          border: "0.5px solid #E4E4E7",
                          background: "#FFFFFF",
                          color: "#71717A",
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: "pointer",
                          flexShrink: 0,
                        }}
                      >
                        断开
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* MCP Servers */}
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: "#71717A", padding: "0 2px" }}>
                MCP 服务
              </span>
              {(mcpServers.length > 0
                ? mcpServers
                : [
                    { id: "builtin_collab", name: "threepace_collab", url: "内置协同协议", enabled: true, status: "已连接", toolsCount: 42 },
                    { id: "builtin_chrome", name: "chrome_devtools", url: "本地浏览器控制", enabled: true, status: "已连接", toolsCount: 18 },
                  ]
              ).map((rawSrv, idx) => {
                const srv = rawSrv as { id?: string; name: string; url?: string; command?: string; enabled?: boolean; status?: string; toolsCount?: number };
                return (
                <div
                  key={srv.id || srv.name || idx}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    padding: "14px 15px",
                    borderRadius: 16,
                    background: "#FFFFFF",
                    boxShadow: "0 2px 10px rgba(15,23,42,0.045), inset 0 0 0 0.5px rgba(15,23,42,0.05)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 11, minWidth: 0 }}>
                    <span style={{ width: 34, height: 34, borderRadius: 10, background: "#F4F4F5", color: "#18181B", display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                      <Cpu size={16} />
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 650, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {srv.name}
                      </div>
                      <div style={{ fontSize: 11, color: "#71717A", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {srv.url || srv.command || "本地 MCP Server"}
                        {srv.toolsCount ? ` · ${srv.toolsCount} 工具` : ""}
                      </div>
                    </div>
                  </div>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, fontWeight: 600, color: srv.enabled !== false ? "#059669" : "#A1A1AA", flexShrink: 0 }}>
                    <span style={{ width: 6, height: 6, borderRadius: 99, background: srv.enabled !== false ? "#10B981" : "#D4D4D8" }} />
                    {srv.status || (srv.enabled !== false ? "在线" : "停用")}
                  </span>
                </div>
                );
              })}
            </div>

            {/* Pre-filled Native Mail Connect Sheet */}
            {mailModalPreset && (
              <div
                onClick={() => !mailSubmitting && setMailModalPreset(null)}
                style={{
                  position: "fixed",
                  inset: 0,
                  zIndex: 999,
                  background: "rgba(9, 9, 11, 0.42)",
                  display: "flex",
                  alignItems: "flex-end",
                  justifyContent: "center",
                }}
              >
                <div
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    width: "100%",
                    maxWidth: 460,
                    background: "#FFFFFF",
                    borderTopLeftRadius: 22,
                    borderTopRightRadius: 22,
                    padding: "18px 18px calc(24px + env(safe-area-inset-bottom, 0px))",
                    display: "flex",
                    flexDirection: "column",
                    gap: 12,
                    boxShadow: "0 -12px 36px rgba(15,23,42,0.16)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <div>
                      <div style={{ fontSize: 15.5, fontWeight: 700, color: "#18181B" }}>
                        连接 {mailModalPreset.cardTitle}
                      </div>
                      <div style={{ fontSize: 11.5, color: "#71717A", marginTop: 2 }}>
                        {mailModalPreset.hint}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMailModalPreset(null)}
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 99,
                        border: "none",
                        background: "#F4F4F5",
                        color: "#52525B",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                      }}
                    >
                      <X size={15} />
                    </button>
                  </div>

                  <input
                    type="email"
                    value={mailEmail}
                    onChange={(e) => setMailEmail(e.target.value)}
                    placeholder={mailModalPreset.placeholder}
                    style={{
                      height: 40,
                      padding: "0 12px",
                      borderRadius: 11,
                      border: "0.5px solid #E4E4E7",
                      background: "#FAFAFA",
                      fontSize: 13.5,
                      color: "#18181B",
                      outline: "none",
                    }}
                  />
                  <input
                    type="password"
                    value={mailPassword}
                    onChange={(e) => setMailPassword(e.target.value)}
                    placeholder="应用专用密码 / 授权码"
                    style={{
                      height: 40,
                      padding: "0 12px",
                      borderRadius: 11,
                      border: "0.5px solid #E4E4E7",
                      background: "#FAFAFA",
                      fontSize: 13.5,
                      color: "#18181B",
                      outline: "none",
                    }}
                  />
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 78px", gap: 8 }}>
                    <input
                      type="text"
                      value={mailImapHost}
                      onChange={(e) => setMailImapHost(e.target.value)}
                      placeholder="IMAP 主机 (如 imap.example.com)"
                      style={{
                        height: 38,
                        padding: "0 11px",
                        borderRadius: 10,
                        border: "0.5px solid #E4E4E7",
                        background: "#FAFAFA",
                        fontSize: 12.5,
                        color: "#18181B",
                        outline: "none",
                      }}
                    />
                    <input
                      type="text"
                      value={mailImapPort}
                      onChange={(e) => setMailImapPort(e.target.value)}
                      placeholder="993"
                      style={{
                        height: 38,
                        padding: "0 10px",
                        borderRadius: 10,
                        border: "0.5px solid #E4E4E7",
                        background: "#FAFAFA",
                        fontSize: 12.5,
                        color: "#18181B",
                        outline: "none",
                      }}
                    />
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 78px", gap: 8 }}>
                    <input
                      type="text"
                      value={mailSmtpHost}
                      onChange={(e) => setMailSmtpHost(e.target.value)}
                      placeholder="SMTP 主机 (如 smtp.example.com)"
                      style={{
                        height: 38,
                        padding: "0 11px",
                        borderRadius: 10,
                        border: "0.5px solid #E4E4E7",
                        background: "#FAFAFA",
                        fontSize: 12.5,
                        color: "#18181B",
                        outline: "none",
                      }}
                    />
                    <input
                      type="text"
                      value={mailSmtpPort}
                      onChange={(e) => setMailSmtpPort(e.target.value)}
                      placeholder="587"
                      style={{
                        height: 38,
                        padding: "0 10px",
                        borderRadius: 10,
                        border: "0.5px solid #E4E4E7",
                        background: "#FAFAFA",
                        fontSize: 12.5,
                        color: "#18181B",
                        outline: "none",
                      }}
                    />
                  </div>

                  {mailFeedback && (
                    <div style={{ fontSize: 12, color: "#DC2626", padding: "0 2px" }}>
                      {mailFeedback}
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={mailSubmitting}
                    onClick={() => void handleSaveNativeMail()}
                    className="tp-tap"
                    style={{
                      height: 44,
                      borderRadius: 13,
                      border: "none",
                      background: "#18181B",
                      color: "#FFFFFF",
                      fontSize: 14,
                      fontWeight: 650,
                      cursor: "pointer",
                      opacity: mailSubmitting ? 0.6 : 1,
                    }}
                  >
                    {mailSubmitting ? "正在验证连接…" : "验证并连接邮箱"}
                  </button>
                </div>
              </div>
            )}
          </div>,
        )}

      {/* ================================================================== */}
      {/* SUB-VIEW 6: RICH MINIAPPS LAUNCHER (Real Icons + Status + Actions) */}
      {/* ================================================================== */}
      {subView === "miniapps" &&
        renderDedicatedSubView(
          `小程序 (${miniApps.length})`,
          miniApps.length === 0 ? (
            <div style={{ padding: "48px 0", textAlign: "center", fontSize: 13, color: "#A1A1AA" }}>
              暂无已安装的小程序
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {miniApps.map((app) => {
                const appExt = app as typeof app & {
                  cachedIconDataUrl?: string;
                  description?: string;
                  sessionSignedIn?: boolean;
                  automations?: unknown[];
                };
                return (
                  <button
                    key={app.id}
                    type="button"
                    onClick={() => {
                      setSubView(null);
                      onOpenMiniApp(app.id);
                    }}
                    className="tp-tap"
                    style={{
                      width: "100%",
                      padding: "14px 15px",
                      borderRadius: 18,
                      border: "none",
                      background: "#FFFFFF",
                      boxShadow: "0 2px 12px rgba(15,23,42,0.05), inset 0 0 0 0.5px rgba(15,23,42,0.06)",
                      display: "flex",
                      alignItems: "flex-start",
                      gap: 12,
                      textAlign: "left",
                    }}
                  >
                    {/* Real App Favicon or Clean Globe Badge */}
                    <span
                      style={{
                        width: 44,
                        height: 44,
                        borderRadius: 12,
                        background: "#F5F6F8",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        overflow: "hidden",
                        flexShrink: 0,
                      }}
                    >
                      {appExt.cachedIconDataUrl ? (
                        <img src={appExt.cachedIconDataUrl} alt={app.name} style={{ width: 28, height: 28, objectFit: "contain" }} />
                      ) : (
                        <Globe size={20} color="#52525B" />
                      )}
                    </span>

                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <span style={{ fontSize: 14.5, fontWeight: 650, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {app.name}
                        </span>
                        <ExternalLink size={13} color="#A1A1AA" style={{ flexShrink: 0 }} />
                      </div>
                      {appExt.description && (
                        <div style={{ fontSize: 11.5, color: "#71717A", marginTop: 3, lineHeight: 1.45, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                          {appExt.description}
                        </div>
                      )}
                      <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8 }}>
                        <span style={{ fontSize: 10, fontWeight: 600, padding: "2px 7px", borderRadius: 999, background: appExt.sessionSignedIn ? "#ECFDF5" : "#F4F4F5", color: appExt.sessionSignedIn ? "#059669" : "#71717A" }}>
                          {appExt.sessionSignedIn ? "已登录" : "独立会话"}
                        </span>
                        {Array.isArray(appExt.automations) && appExt.automations.length > 0 && (
                          <span style={{ fontSize: 10, fontWeight: 600, padding: "2px 7px", borderRadius: 999, background: "#EEF2FF", color: "#4F46E5" }}>
                            {appExt.automations.length} 项自动化
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          ),
        )}
    </div>
  );
}
