import type { SkillItem } from "@3pace/shared";
import { Button, Modal, SelectMenu } from "@3pace/ui";
import { useMemo, useState } from "react";
import { useAppState } from "../state/AppStateContext.tsx";
import { ConnectAppsPanel } from "./studio/ConnectAppsPanel.tsx";
import { SelectiveExportPanel } from "./studio/SelectiveExportPanel.tsx";
import { SkillEditorModal } from "./studio/SkillEditorModal.tsx";
import { ThinkingModulesPanel } from "./studio/ThinkingModulesPanel.tsx";
import {
  deriveThinkingCategories,
  formatSkillDescription,
  formatSkillDisplayName,
  normalizeThinkingCategory,
} from "./studio/thinkingConstants.ts";

type StudioTab = "apps" | "thinking" | "export";

export function StudioView() {
  const { snapshot, refreshSnapshot, sendMessage, openThread } = useAppState();
  const [tab, setTab] = useState<StudioTab>("apps");

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState<SkillItem | null>(null);
  const [initialCategory, setInitialCategory] = useState<string | null>(null);

  const [shareSkill, setShareSkill] = useState<SkillItem | null>(null);
  const [shareThreadId, setShareThreadId] = useState<string>(snapshot.threads[0]?.id ?? "");

  const existingCategories = useMemo(
    () =>
      deriveThinkingCategories(
        snapshot.skills ?? [],
        snapshot.thinkingPresets ?? [],
        snapshot.customThinkingCategories ?? [],
      ),
    [snapshot.skills, snapshot.thinkingPresets, snapshot.customThinkingCategories],
  );

  const shareTargets = useMemo(
    () =>
      snapshot.threads
        .filter((t) => t.kind === "group" || t.kind === "friend_dm")
        .map((t) => ({
          value: t.id,
          label: `${t.kind === "group" ? "群聊" : "好友"} · ${t.title}`,
        })),
    [snapshot.threads],
  );

  const handleConfirmShare = async () => {
    const tid = shareThreadId || shareTargets[0]?.value;
    if (!shareSkill || !tid) return;
    const cleanShareSkill: SkillItem = {
      ...shareSkill,
      name: formatSkillDisplayName(shareSkill.name),
      description: formatSkillDescription(shareSkill.description),
    };
    await sendMessage(tid, `推荐一个技能「${cleanShareSkill.name}」，点卡片就能装上：`, {
      skillShare: cleanShareSkill,
    });
    setShareSkill(null);
    openThread(tid);
  };

  const handleOpenCreateSkill = (category: string | null = null) => {
    setEditingSkill(null);
    setInitialCategory(category ? normalizeThinkingCategory(category) || null : null);
    setEditorOpen(true);
  };

  const handleOpenEditSkill = (skill: SkillItem) => {
    setEditingSkill({
      ...skill,
      name: formatSkillDisplayName(skill.name),
      description: formatSkillDescription(skill.description),
      category: normalizeThinkingCategory(skill.category) || null,
    });
    setInitialCategory(null);
    setEditorOpen(true);
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <header className="app-drag-region shrink-0 px-8 pt-7 pb-3">
        <div className="mx-auto flex w-full max-w-[880px] flex-col">
          <div>
            <h1 className="tp-title" style={{ fontSize: 22, fontWeight: 500, lineHeight: 1.2 }}>
              连接应用与技能
            </h1>
            <p className="mt-1.5" style={{ fontSize: 13, fontWeight: 400, color: "var(--ink-tertiary)" }}>
              连接常用外部应用与本地服务，一页配置思考模块方案与自适应技能。
            </p>
          </div>

          <div
            className="app-no-drag mt-5 flex items-center gap-6"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            {(
              [
                ["apps", "连接应用"],
                ["thinking", `思考与技能 (${snapshot.skills.length})`],
                ["export", "导出配置"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setTab(val)}
                className={`tp-tab${tab === val ? " tp-is-active" : ""}`}
                style={{ fontWeight: tab === val ? 500 : 400 }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="w-full flex-1 overflow-y-auto px-8 pb-12">
        <div className="mx-auto w-full max-w-[880px]">
          {tab === "apps" ? <ConnectAppsPanel /> : null}

          {tab === "thinking" ? (
            <ThinkingModulesPanel
              onEditSkill={handleOpenEditSkill}
              onOpenAdvancedCreate={(category) => handleOpenCreateSkill(category ?? null)}
              canShare={shareTargets.length > 0}
              onShareSkill={(sk) => {
                setShareThreadId(shareTargets[0]?.value ?? "");
                setShareSkill(sk);
              }}
            />
          ) : null}

          {tab === "export" ? <SelectiveExportPanel /> : null}
        </div>
      </div>

      <SkillEditorModal
        open={editorOpen}
        skill={editingSkill}
        initialCategory={initialCategory}
        existingCategories={existingCategories}
        onClose={() => setEditorOpen(false)}
        onSaved={refreshSnapshot}
      />

      <Modal
        open={Boolean(shareSkill)}
        onClose={() => setShareSkill(null)}
        title={`分享「${shareSkill ? formatSkillDisplayName(shareSkill.name) : ""}」`}
        subtitle="对方在聊天里点一下卡片就能装上。"
        footer={
          <>
            <Button variant="ghost" onClick={() => setShareSkill(null)}>
              取消
            </Button>
            <Button variant="primary" onClick={() => void handleConfirmShare()}>
              发送
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <span className="tp-label">发给谁</span>
          <SelectMenu
            value={shareThreadId || (shareTargets[0]?.value ?? "")}
            onChange={setShareThreadId}
            options={shareTargets}
            className="w-full"
          />
        </div>
      </Modal>
    </div>
  );
}
