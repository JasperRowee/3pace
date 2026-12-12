import { Badge, Button, Checkbox } from "@3pace/ui";
import { Check, Copy, Download, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Bot, MiniAppItem, SkillItem } from "@3pace/shared";
import { desktopApi, isFieldOmitted } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";

export function redactSecrets(text?: string | null): string {
  return String(text ?? "")
    .replace(/(sk-[a-zA-Z0-9_-]{8,})/g, "[REDACTED_API_KEY]")
    .replace(/(ak_[a-zA-Z0-9_-]{6,})/g, "[REDACTED_COMPOSIO_KEY]")
    .replace(/(whsec_[a-zA-Z0-9_-]{6,})/g, "[REDACTED_WEBHOOK_SECRET]")
    .replace(/(iroh:\/\/[a-zA-Z0-9_-]+)/g, "iroh://[REDACTED_NODE_ID]")
    .replace(/(Bearer\s+[a-zA-Z0-9._-]+)/gi, "Bearer [REDACTED_TOKEN]");
}

export function SelectiveExportPanel() {
  const { snapshot } = useAppState();
  const [incBots, setIncBots] = useState(true);
  const [incSkills, setIncSkills] = useState(true);
  const [incThinkingPresets, setIncThinkingPresets] = useState(true);
  const [incWorkflows, setIncWorkflows] = useState(true);
  const [incProjects, setIncProjects] = useState(true);
  const [incRoutines, setIncRoutines] = useState(true);
  const [incMiniApps, setIncMiniApps] = useState(false);
  const [copied, setCopied] = useState(false);
  const [hydrating, setHydrating] = useState(false);
  const [hydrationError, setHydrationError] = useState<string | null>(null);
  const [hydratedBots, setHydratedBots] = useState<Record<string, Bot>>({});
  const [hydratedSkills, setHydratedSkills] = useState<Record<string, SkillItem>>({});
  const [hydratedMiniApps, setHydratedMiniApps] = useState<Record<string, MiniAppItem>>({});

  const hydrateMissingForExport = useCallback(async () => {
    const botsToFetch = incBots
      ? (snapshot.bots ?? []).filter(
          (b) =>
            (isFieldOmitted(b, "memoryGeneral") || isFieldOmitted(b, "systemPrompt") || !b.memoryGeneral) &&
            !hydratedBots[b.id],
        )
      : [];
    const skillsToFetch = incSkills
      ? (snapshot.skills ?? []).filter(
          (s) => s.installed && (isFieldOmitted(s, "contentMd") || !s.contentMd) && !hydratedSkills[s.id],
        )
      : [];
    const miniAppsToFetch = incMiniApps
      ? (snapshot.miniApps ?? []).filter(
          (m) =>
            (isFieldOmitted(m, "htmlContent") || (m.kind === "html" && !m.htmlContent)) &&
            !hydratedMiniApps[m.id],
        )
      : [];

    if (botsToFetch.length === 0 && skillsToFetch.length === 0 && miniAppsToFetch.length === 0) {
      setHydrationError(null);
      return {
        bots: hydratedBots,
        skills: hydratedSkills,
        miniApps: hydratedMiniApps,
        failedItems: [] as string[],
      };
    }

    setHydrating(true);
    try {
      const [fetchedBots, fetchedSkills, fetchedMiniApps] = await Promise.all([
        Promise.all(
          botsToFetch.map(async (b) => {
            try {
              const full = await desktopApi.fetchBotById(b.id);
              return { item: b, full };
            } catch {
              return { item: b, full: null };
            }
          }),
        ),
        Promise.all(
          skillsToFetch.map(async (s) => {
            try {
              const full = await desktopApi.fetchSkillById(s.id);
              return { item: s, full };
            } catch {
              return { item: s, full: null };
            }
          }),
        ),
        Promise.all(
          miniAppsToFetch.map(async (m) => {
            try {
              const full = await desktopApi.fetchMiniAppById(m.id);
              return { item: m, full };
            } catch {
              return { item: m, full: null };
            }
          }),
        ),
      ]);

      const failedItems: string[] = [];
      const nextBots: Record<string, Bot> = { ...hydratedBots };
      for (const { item, full } of fetchedBots) {
        if (full && !isFieldOmitted(full, "memoryGeneral") && !isFieldOmitted(full, "systemPrompt")) {
          nextBots[full.id] = full;
        } else {
          failedItems.push(`AI 成员「${item.name}」`);
        }
      }
      const nextSkills: Record<string, SkillItem> = { ...hydratedSkills };
      for (const { item, full } of fetchedSkills) {
        if (full && !isFieldOmitted(full, "contentMd")) {
          nextSkills[full.id] = full;
        } else {
          failedItems.push(`技能「${item.name}」`);
        }
      }
      const nextMiniApps: Record<string, MiniAppItem> = { ...hydratedMiniApps };
      for (const { item, full } of fetchedMiniApps) {
        if (full && !isFieldOmitted(full, "htmlContent")) {
          nextMiniApps[full.id] = full;
        } else {
          failedItems.push(`小程序「${item.name}」`);
        }
      }

      setHydratedBots(nextBots);
      setHydratedSkills(nextSkills);
      setHydratedMiniApps(nextMiniApps);
      if (failedItems.length > 0) {
        setHydrationError(
          `以下所选项目加载完整内容失败，已中止导出以避免生成残缺备份：${failedItems.join("、")}`,
        );
      } else {
        setHydrationError(null);
      }
      return { bots: nextBots, skills: nextSkills, miniApps: nextMiniApps, failedItems };
    } finally {
      setHydrating(false);
    }
  }, [incBots, incSkills, incMiniApps, snapshot.bots, snapshot.skills, snapshot.miniApps, hydratedBots, hydratedSkills, hydratedMiniApps]);

  useEffect(() => {
    void hydrateMissingForExport();
  }, [incBots, incSkills, incMiniApps, snapshot.bots, snapshot.skills, snapshot.miniApps]);

  const buildBundleJson = useCallback(
    (maps: { bots: Record<string, Bot>; skills: Record<string, SkillItem>; miniApps: Record<string, MiniAppItem> }) => {
      const bundle: Record<string, unknown> = {
        schema: "3pace.selective-bundle.v2",
        backupCompatible: true,
        exportedAt: new Date().toISOString(),
        securityNote: "Secrets, API keys, cookies, chat history, and owner-private memory are strictly excluded.",
      };

      if (incBots) {
        const exportedBots = (snapshot.bots ?? []).map((raw) => {
          const b = maps.bots[raw.id] ?? raw;
          return {
            id: b.id,
            name: b.name,
            title: b.title,
            engine: b.engine,
            model: b.model,
            avatarShape: b.avatarShape,
            avatarColor: b.avatarColor,
            memoryGeneral: redactSecrets(b.memoryGeneral),
            systemPrompt: redactSecrets(b.systemPrompt),
          };
        });
        bundle.botTemplates = exportedBots;
      }

      if (incSkills) {
        bundle.skills = (snapshot.skills ?? [])
          .filter((s) => s.installed)
          .map((raw) => {
            const s = maps.skills[raw.id] ?? raw;
            return {
              id: s.id,
              name: s.name,
              slug: s.slug,
              version: s.version,
              author: s.author,
              installed: true,
              description: redactSecrets(s.description),
              category: s.category ?? null,
              isSuperpowerPreset: Boolean(s.isSuperpowerPreset),
              contentMd: redactSecrets(s.contentMd),
              modelRules: (s.modelRules ?? []).map((rule) => ({
                id: rule.id,
                targetType: rule.targetType,
                targetValue: rule.targetValue,
                action: rule.action,
                anchorText: rule.anchorText ? redactSecrets(rule.anchorText) : undefined,
                replacementMd: rule.replacementMd ? redactSecrets(rule.replacementMd) : undefined,
              })),
            };
          });
      }

      if (incThinkingPresets) {
        bundle.activeThinkingPresetId = snapshot.activeThinkingPresetId ?? null;
        bundle.thinkingPresets = {
          activeThinkingPresetId: snapshot.activeThinkingPresetId ?? null,
          presets: (snapshot.thinkingPresets ?? []).map((preset) => ({
            id: preset.id,
            name: preset.name,
            description: preset.description ? redactSecrets(preset.description) : undefined,
            slotSkillMap: preset.slotSkillMap ?? {},
            isBuiltIn: Boolean(preset.isBuiltIn),
          })),
        };
      }

      if (incWorkflows) {
        bundle.workflows = (snapshot.workflows ?? []).map((wf) => ({
          id: wf.id,
          name: wf.name,
          description: wf.description ? redactSecrets(wf.description) : undefined,
          steps: (wf.steps ?? []).map((step) => ({
            id: step.id,
            title: step.title,
            botId: step.botId,
            instruction: redactSecrets(step.instruction),
            requireApproval: Boolean(step.requireApproval),
          })),
        }));
      }

      if (incProjects) {
        const exportedProjects = (snapshot.projects ?? []).map((p) => ({
          id: p.id,
          name: p.name,
          description: redactSecrets(p.description),
          sharedMarkdown: redactSecrets(p.sharedMarkdown),
          contentPolicy: p.contentPolicy,
        }));
        bundle.projectSpecs = exportedProjects;
      }

      if (incRoutines) {
        bundle.routines = (snapshot.routines ?? []).map((r) => ({
          id: r.id,
          name: r.name,
          botId: r.botId,
          projectId: r.projectId ?? null,
          scheduleLabel: r.scheduleLabel,
          cronExpr: r.cronExpr,
          timezone: r.timezone,
          channel: r.channel,
          prompt: redactSecrets(r.prompt),
          enabled: r.enabled,
        }));
      }

      if (incMiniApps) {
        bundle.miniApps = (snapshot.miniApps ?? []).map((raw) => {
          const m = maps.miniApps[raw.id] ?? raw;
          return {
            id: m.id,
            name: m.name,
            description: redactSecrets(m.description),
            kind: m.kind,
            appKind: m.appKind,
            url: m.url ? redactSecrets(m.url) : undefined,
            htmlContent: m.htmlContent ? redactSecrets(m.htmlContent) : undefined,
          };
        });
      }

      return JSON.stringify(bundle, null, 2);
    },
    [snapshot, incBots, incSkills, incThinkingPresets, incWorkflows, incProjects, incRoutines, incMiniApps],
  );

  const exportedJson = useMemo(
    () => buildBundleJson({ bots: hydratedBots, skills: hydratedSkills, miniApps: hydratedMiniApps }),
    [buildBundleJson, hydratedBots, hydratedSkills, hydratedMiniApps],
  );

  const handleCopy = async () => {
    const maps = await hydrateMissingForExport();
    if (maps.failedItems.length > 0) return;
    await navigator.clipboard.writeText(buildBundleJson(maps));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const handleDownload = async () => {
    const maps = await hydrateMissingForExport();
    if (maps.failedItems.length > 0) return;
    const json = buildBundleJson(maps);
    const blob = new Blob([json], { type: "application/json;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "3pace-workspace-template.redacted.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mx-auto flex w-full max-w-[880px] flex-col gap-4 pt-2">
      <div
        className="flex flex-col gap-3.5 rounded-[15px] p-5"
        style={{
          background: "var(--bg-card)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck size={15} style={{ color: "var(--ink-primary)" }} />
            <span style={{ fontSize: 14, fontWeight: 600, color: "var(--ink-primary)" }}>
              选择性脱敏导出
            </span>
          </div>
          <Badge tone="online">自动剥离密钥 / Cookie / 私密记忆 / 聊天记录</Badge>
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-2.5 pt-1">
          <Checkbox checked={incBots} onChange={setIncBots} label="AI 成员模板" />
          <Checkbox checked={incSkills} onChange={setIncSkills} label="技能包 (含模型规则)" />
          <Checkbox checked={incThinkingPresets} onChange={setIncThinkingPresets} label="思考模块方案" />
          <Checkbox checked={incWorkflows} onChange={setIncWorkflows} label="工作流模板" />
          <Checkbox checked={incProjects} onChange={setIncProjects} label="项目规范 .md" />
          <Checkbox checked={incRoutines} onChange={setIncRoutines} label="定时任务" />
          <Checkbox checked={incMiniApps} onChange={setIncMiniApps} label="小程序模板" />
        </div>

        {hydrationError ? (
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-[12px]"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
              color: "var(--status-danger)",
            }}
          >
            <span>{hydrationError}</span>
            <Button
              size="xs"
              variant="secondary"
              disabled={hydrating}
              onClick={() => void hydrateMissingForExport()}
            >
              {hydrating ? "重试中…" : "重试加载"}
            </Button>
          </div>
        ) : null}

        <div
          className="flex flex-wrap items-center justify-between gap-2 pt-3"
          style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
        >
          <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
            导出的 JSON 含标准备份 ID，可直接通过「设置 → 数据 → 导入备份」恢复或分享给团队成员。
          </span>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" disabled={hydrating} onClick={() => void handleCopy()}>
              {copied ? <Check size={13} /> : <Copy size={13} />}
              {hydrating ? "加载完整内容…" : copied ? "已复制 JSON" : "复制 JSON"}
            </Button>
            <Button size="sm" variant="primary" disabled={hydrating} onClick={() => void handleDownload()}>
              <Download size={13} />
              下载模板包
            </Button>
          </div>
        </div>
      </div>

      <pre
        className="font-mono-code max-h-[420px] overflow-auto rounded-[15px] p-4"
        style={{
          margin: 0,
          background: "var(--bg-panel)",
          border: "0.5px solid var(--edge-hairline)",
          fontSize: 11.5,
          color: "var(--ink-secondary)",
          lineHeight: 1.55,
        }}
      >
        {exportedJson}
      </pre>
    </div>
  );
}
