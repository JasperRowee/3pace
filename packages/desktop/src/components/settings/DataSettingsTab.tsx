import { Button } from "@3pace/ui";
import { Check, FileDown, FileUp, RefreshCw, RotateCcw } from "lucide-react";
import { useRef, useState } from "react";
import type {
  StorageAndUsageStatsClient,
  ThreePaceBackupImportResult,
  UpdaterStatusResponse,
} from "../../lib/api.ts";
import { SettingsGroup, SettingsRow } from "./SettingsRow.tsx";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function summarizeImport(res: ThreePaceBackupImportResult): string {
  if (!res.ok) return `导入失败：${res.error ?? "文件格式无效"}`;
  const imp = res.imported;
  if (!imp) return "导入完成";
  const parts: string[] = [];
  if (imp.bots > 0) parts.push(`${imp.bots} 个 Bot`);
  if (imp.groups > 0) parts.push(`${imp.groups} 个群聊`);
  if (imp.projects > 0) parts.push(`${imp.projects} 个项目`);
  if (imp.docs > 0) parts.push(`${imp.docs} 篇文档`);
  if (imp.miniApps > 0) parts.push(`${imp.miniApps} 个小程序`);
  if (imp.routines > 0) parts.push(`${imp.routines} 条定时任务`);
  if (imp.friends > 0) parts.push(`${imp.friends} 位好友`);
  return parts.length > 0 ? `已合并导入：${parts.join(" · ")}` : "检查完成，备份中所有项目均已存在";
}

export function DataSettingsTab({
  dataDir,
  stats,
  updaterStatus,
  checkingUpdate,
  applyingUpdate,
  updaterFeedback,
  importing,
  importResult,
  onExportData,
  onImportBackup,
  onCheckUpdates,
  onApplyUpdate,
  onResetWorkspace,
}: {
  dataDir: string;
  stats: StorageAndUsageStatsClient | null;
  updaterStatus: UpdaterStatusResponse | null;
  checkingUpdate: boolean;
  applyingUpdate: boolean;
  updaterFeedback: string | null;
  importing: boolean;
  importResult: ThreePaceBackupImportResult | null;
  onExportData: () => Promise<Record<string, unknown> | boolean | null | void>;
  onImportBackup: (payload: Record<string, unknown>) => Promise<void>;
  onCheckUpdates: () => void;
  onApplyUpdate: (version?: string) => void;
  onResetWorkspace: () => Promise<void>;
}) {
  const [exporting, setExporting] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    setParseError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        setParseError("所选文件不是有效的 3pace JSON 备份");
        return;
      }
      await onImportBackup(parsed as Record<string, unknown>);
    } catch {
      setParseError("无法解析 JSON 文件，请确认选择的是 3pace-backup-*.json");
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const counts = stats?.counts;

  return (
    <div className="flex flex-col gap-6">
      <SettingsGroup title="本地存储与占用">
        <SettingsRow
          title="数据目录"
          description={dataDir || "~/.3pace"}
          control={
            <div className="text-right">
              <div className="font-mono-code" style={{ fontSize: 13, fontWeight: 600, color: "var(--ink-primary)" }}>
                {formatBytes(stats?.dbBytes ?? 0)}
              </div>
              <div style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                目录总计 {formatBytes(stats?.totalBytes ?? 0)}
              </div>
            </div>
          }
        />
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 py-3">
          {[
            { label: "Bot", value: counts?.bots ?? 0 },
            { label: "群聊", value: counts?.groups ?? 0 },
            { label: "文档", value: counts?.docs ?? 0 },
            { label: "小程序", value: counts?.miniApps ?? 0 },
            { label: "定时任务", value: counts?.routines ?? 0 },
          ].map((item) => (
            <div key={item.label} className="flex items-baseline gap-1.5">
              <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>{item.label}</span>
              <span className="font-mono-code" style={{ fontSize: 13.5, fontWeight: 600, color: "var(--ink-primary)" }}>
                {item.value}
              </span>
            </div>
          ))}
        </div>
      </SettingsGroup>

      <SettingsGroup title="备份与迁移">
        <SettingsRow
          title="导出 3pace 备份"
          description={
            exportFeedback ? (
              <span style={{ color: exportFeedback.ok ? "var(--ink-secondary)" : "var(--status-danger)" }}>
                {exportFeedback.text}
              </span>
            ) : (
              "导出脱敏后的 JSON 备份文件（3pace-backup-*.json），含 Bot、项目、小程序与规则"
            )
          }
          control={
            <div className="flex items-center gap-2">
              {exportFeedback?.ok ? (
                <span className="flex items-center gap-0.5" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                  <Check size={12} /> 已导出
                </span>
              ) : null}
              <Button
                size="xs"
                variant="secondary"
                disabled={exporting}
                onClick={async () => {
                  setExporting(true);
                  setExportFeedback(null);
                  try {
                    const res = await onExportData();
                    if (res === null || res === false) {
                      setExportFeedback({
                        ok: false,
                        text: "导出失败：无法从本机服务读取备份数据，请检查连接后重试",
                      });
                    } else {
                      setExportFeedback({
                        ok: true,
                        text: `已成功导出脱敏备份（3pace-backup-${new Date().toISOString().slice(0, 10)}.json）`,
                      });
                    }
                  } catch {
                    setExportFeedback({
                      ok: false,
                      text: "导出失败：生成备份文件时发生异常",
                    });
                  } finally {
                    setExporting(false);
                  }
                }}
              >
                <FileDown size={12} /> {exporting ? "导出中…" : "导出备份"}
              </Button>
            </div>
          }
        />
        <SettingsRow
          title="从 3pace 备份导入"
          description={
            parseError
              ? parseError
              : importResult
                ? summarizeImport(importResult)
                : "选择 3pace-backup-*.json 文件，按 ID 安全合并而不覆盖现有数据"
          }
          control={
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => void handleFileChange(e.target.files?.[0])}
              />
              <Button
                size="xs"
                variant="secondary"
                disabled={importing}
                onClick={() => fileInputRef.current?.click()}
              >
                <FileUp size={12} /> {importing ? "导入中…" : "选择备份文件"}
              </Button>
            </>
          }
        />
      </SettingsGroup>

      <SettingsGroup title="版本与热更新">
        <SettingsRow
          title={`3pace v${updaterStatus?.currentVersion ?? "0.1.0"}`}
          description={
            updaterFeedback ??
            (updaterStatus?.activeBundle
              ? `已激活热包 v${updaterStatus.activeBundle.version}`
              : "当前运行内置稳定版本")
          }
          control={
            <div className="flex items-center gap-1.5">
              <Button size="xs" variant="secondary" onClick={onCheckUpdates} disabled={checkingUpdate}>
                <RefreshCw size={12} className={checkingUpdate ? "animate-spin" : ""} /> 检查更新
              </Button>
              {updaterStatus?.updateAvailable && updaterStatus.latestRelease ? (
                <Button
                  size="xs"
                  variant="primary"
                  onClick={() => onApplyUpdate(updaterStatus.latestRelease?.version)}
                  disabled={applyingUpdate}
                >
                  {applyingUpdate ? "应用中…" : "应用更新"}
                </Button>
              ) : null}
            </div>
          }
        />
      </SettingsGroup>

      <SettingsGroup title="重置">
        <SettingsRow
          title="清空本地数据并重走引导"
          description="仅清空本机 3pace 数据目录，不影响你的本地代码目录"
          control={
            confirmReset ? (
              <div className="flex items-center gap-1.5">
                <Button size="xs" variant="ghost" onClick={() => setConfirmReset(false)} disabled={resetting}>
                  取消
                </Button>
                <Button
                  size="xs"
                  variant="primary"
                  disabled={resetting}
                  onClick={async () => {
                    setResetting(true);
                    try {
                      await onResetWorkspace();
                      setConfirmReset(false);
                    } finally {
                      setResetting(false);
                    }
                  }}
                >
                  {resetting ? "清空中…" : "确认清空"}
                </Button>
              </div>
            ) : (
              <Button size="xs" variant="secondary" onClick={() => setConfirmReset(true)}>
                <RotateCcw size={12} /> 重置
              </Button>
            )
          }
        />
      </SettingsGroup>
    </div>
  );
}
