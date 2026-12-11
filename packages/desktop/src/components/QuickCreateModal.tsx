import { Button, Modal } from "@3pace/ui";
import { useCallback, useEffect, useState } from "react";
import { AddFriendForm } from "./create/AddFriendForm.tsx";
import { CreateBotForm } from "./create/CreateBotForm.tsx";
import { CreateGroupForm } from "./create/CreateGroupForm.tsx";
import { CreateProjectForm } from "./create/CreateProjectForm.tsx";

export type QuickCreateMode = "group" | "friend" | "bot" | "project";

const MODAL_META: Record<
  QuickCreateMode,
  { title: string; subtitle: string; submitLabel: string; widthClass: string }
> = {
  bot: {
    title: "新建机器人",
    subtitle: "选一个模型与形象，创建后可随时在详情里添加专属斜杠命令。",
    submitLabel: "创建机器人",
    widthClass: "max-w-[540px]",
  },
  group: {
    title: "新建群聊",
    subtitle: "选择归属项目、好友成员与群内机器人，即刻开启协作。",
    submitLabel: "创建群聊",
    widthClass: "max-w-[560px]",
  },
  project: {
    title: "新建项目",
    subtitle: "定义项目成员、机器人与共享规范，项目内群聊将自动继承规则。",
    submitLabel: "创建项目",
    widthClass: "max-w-[560px]",
  },
  friend: {
    title: "添加好友",
    subtitle: "通过 iroh 节点名片建立点对点直连，交换名片后即可开始对话。",
    submitLabel: "添加好友",
    widthClass: "max-w-[480px]",
  },
};

const FORM_ID = "tp-quick-create-form";

/** New group / add friend / new bot / new project, opened from the sidebar's + button. */
export function QuickCreateModal({ mode, onClose }: { mode: QuickCreateMode | null; onClose: () => void }) {
  const [canSubmit, setCanSubmit] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!mode) {
      setCanSubmit(false);
      setSubmitting(false);
    }
  }, [mode]);

  const handleValidityChange = useCallback((valid: boolean) => {
    setCanSubmit(valid);
  }, []);

  const handleSubmittingChange = useCallback((next: boolean) => {
    setSubmitting(next);
  }, []);

  const meta = mode ? MODAL_META[mode] : MODAL_META.bot;

  return (
    <Modal
      open={Boolean(mode)}
      onClose={onClose}
      title={meta.title}
      subtitle={meta.subtitle}
      widthClass={meta.widthClass}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button variant="primary" type="submit" form={FORM_ID} disabled={!canSubmit || submitting}>
            {submitting ? "正在提交…" : meta.submitLabel}
          </Button>
        </>
      }
    >
      {mode === "bot" ? (
        <CreateBotForm
          key="bot"
          formId={FORM_ID}
          onClose={onClose}
          onValidityChange={handleValidityChange}
          onSubmittingChange={handleSubmittingChange}
        />
      ) : null}
      {mode === "group" ? (
        <CreateGroupForm
          key="group"
          formId={FORM_ID}
          onClose={onClose}
          onValidityChange={handleValidityChange}
          onSubmittingChange={handleSubmittingChange}
        />
      ) : null}
      {mode === "project" ? (
        <CreateProjectForm
          key="project"
          formId={FORM_ID}
          onClose={onClose}
          onValidityChange={handleValidityChange}
          onSubmittingChange={handleSubmittingChange}
        />
      ) : null}
      {mode === "friend" ? (
        <AddFriendForm
          key="friend"
          formId={FORM_ID}
          onClose={onClose}
          onValidityChange={handleValidityChange}
          onSubmittingChange={handleSubmittingChange}
        />
      ) : null}
    </Modal>
  );
}
