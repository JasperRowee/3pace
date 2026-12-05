import type { Bot, DefaultResponderMode, DocItem, ThreadSummary } from "@3pace/shared";
import { Badge, BotAvatar, Button, Checkbox, Modal, PersonAvatar, SelectMenu } from "@3pace/ui";
import {
  AtSign,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Folder,
  Plus,
  Save,
  UserMinus,
  UserPlus,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ThreadFace } from "../../components/ThreadFace.tsx";
import { desktopApi } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { GroupRoutingSegmentedControl } from "./ComposerControls.tsx";
import { formatModelLabel } from "./modelHelpers.ts";

export type ThreadInfoTab = "overview" | "members" | "skills" | "settings";

export interface ThreadInfoModalProps {
  open: boolean;
  initialTab: ThreadInfoTab;
  onClose: () => void;
  thread: ThreadSummary | undefined;
  onMentionBot?: (botName: string) => void;
}

export function ThreadInfoModal({
  open,
  initialTab,
  onClose,
  thread,
  onMentionBot,
}: ThreadInfoModalProps) {
  const {
    snapshot,
    updateGroup,
    updateProject,
    openDocInWorkspace,
    refreshSnapshot,
  } = useAppState();

  const [tab, setTab] = useState<ThreadInfoTab>(initialTab);
  const [mdDraft, setMdDraft] = useState("");
  const [savedToast, setSavedToast] = useState(false);
  const [showAddBots, setShowAddBots] = useState(false);
  const [creatingKind, setCreatingKind] = useState<"doc" | "sheet" | null>(null);
  const [newDocTitle, setNewDocTitle] = useState("");
  const [creatingDoc, setCreatingDoc] = useState(false);

  const group = useMemo(
    () => (thread?.kind === "group" ? snapshot.groups.find((g) => g.id === thread.targetId) : undefined),
    [thread, snapshot.groups],
  );

  const dmBot = useMemo(
    () => (thread?.kind === "bot_dm" ? snapshot.bots.find((b) => b.id === thread.targetId) : undefined),
    [thread, snapshot.bots],
  );

  const dmFriend = useMemo(
    () => (thread?.kind === "friend_dm" ? snapshot.friends.find((f) => f.id === thread.targetId) : undefined),
    [thread, snapshot.friends],
  );

  const resolvedProjectId = group?.projectId ?? thread?.projectId ?? null;
  const project = useMemo(
    () => (resolvedProjectId ? snapshot.projects.find((p) => p.id === resolvedProjectId) : undefined),
    [resolvedProjectId, snapshot.projects],
  );

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setShowAddBots(false);
      setCreatingKind(null);
      setNewDocTitle("");
    }
  }, [open, initialTab]);

  useEffect(() => {
    setMdDraft(project?.sharedMarkdown ?? "");
  }, [project?.id, project?.sharedMarkdown]);

  const botMap = useMemo(() => new Map<string, Bot>(snapshot.bots.map((b) => [b.id, b])), [snapshot.bots]);

  const memberBots = useMemo(
    () => (group ? group.memberBotIds.map((id) => botMap.get(id)).filter((b): b is Bot => Boolean(b)) : []),
    [group, botMap],
  );

  const availableBotsToPull = useMemo(
    () => (group ? snapshot.bots.filter((b) => !group.memberBotIds.includes(b.id)) : []),
    [group, snapshot.bots],
  );

  const projectDocs = useMemo(
    () => (project ? snapshot.docs.filter((d) => d.projectId === project.id) : []),
    [project, snapshot.docs],
  );

  const projectFolders = useMemo(
    () => (project ? snapshot.mountedFolders.filter((f) => f.projectId === project.id) : []),
    [project, snapshot.mountedFolders],
  );

  const threadArtifacts = useMemo(
    () => (thread ? snapshot.artifacts.filter((a) => a.threadId === thread.id) : []),
    [thread, snapshot.artifacts],
  );

  const localThreadDocs = useMemo(() => {
    if (!thread || project) return [];
    const artDocIds = new Set(
      threadArtifacts.map((a) => a.docId).filter((id): id is string => Boolean(id)),
    );
    return snapshot.docs.filter((d) => {
      if (group && d.groupId === group.id) return true;
      if (artDocIds.has(d.id)) return true;
      return false;
    });
  }, [thread, project, group, snapshot.docs, threadArtifacts]);

  if (!thread) return null;

  const responderValue = group
    ? group.defaultResponder.kind === "bot"
      ? `bot:${group.defaultResponder.botId}`
      : group.defaultResponder.kind
    : "auto";

  const responderOptions = [
    ...(memberBots.length > 0 ? memberBots : snapshot.bots).map((b) => ({
      value: `bot:${b.id}`,
      label: `指定主理 Bot: ${b.name}`,
      description: formatModelLabel(b.model),
    })),
    { value: "auto", label: "自动按模型与上下文响应" },
    { value: "mention_only", label: "仅在 @ 点名时响应" },
  ];

  const handleResponderChange = (val: string) => {
    if (!group) return;
    let next: DefaultResponderMode;
    if (val.startsWith("bot:")) {
      next = { kind: "bot", botId: val.slice(4) };
    } else if (val === "mention_only") {
      next = { kind: "mention_only" };
    } else {
      next = { kind: "auto" };
    }
    void updateGroup(group.id, { defaultResponder: next });
  };

  const handleCreateDocSubmit = async () => {
    if (!creatingKind) return;
    const fallbackTitle = creatingKind === "sheet" ? "未命名数据表" : "未命名协作文档";
    const title = newDocTitle.trim() || fallbackTitle;
    setCreatingDoc(true);
    try {
      const created = await desktopApi.createDoc({
        title,
        kind: creatingKind,
        projectId: project ? project.id : null,
        groupId: group ? group.id : null,
        visibility: project ? "shared" : "private",
      });
      await refreshSnapshot();
      setCreatingKind(null);
      setNewDocTitle("");
      if (created?.id) {
        onClose();
        openDocInWorkspace(created.id, { summonThreadId: thread.id });
      }
    } finally {
      setCreatingDoc(false);
    }
  };

  const handleOpenDoc = (doc: DocItem) => {
    onClose();
    openDocInWorkspace(doc.id, { summonThreadId: thread.id });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={thread.title}
      subtitle={
        project
          ? `所属项目 · ${project.name}（项目内所有群聊自动同步文件与记忆）`
          : group
            ? "独立群聊工作空间 · 文件与成员管理"
            : "对话概览与上下文"
      }
      widthClass="max-w-[600px]"
    >
      <div className="flex flex-col gap-4">
        {/* Clean underline tabs: 概览 · 成员 */}
        <div
          className="flex items-center justify-between"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => setTab("overview")}
              className={`tp-tab${tab === "overview" ? " tp-is-active" : ""}`}
            >
              概览
            </button>
            <button
              type="button"
              onClick={() => setTab("members")}
              className={`tp-tab${tab === "members" ? " tp-is-active" : ""}`}
            >
              成员{group ? ` (${memberBots.length + group.memberFriendIds.length})` : ""}
            </button>
          </div>

          <div className="pb-1.5">
            <ThreadFace thread={thread} snapshot={snapshot} size={24} />
          </div>
        </div>

        {/* TAB 1: 概览 (Files-First!) */}
        {tab === "overview" ? (
          <div className="flex flex-col gap-5">
            {project ? (
              <>
                {/* Project Synced Files */}
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="tp-section-title">项目同步文件 · {project.name}</div>
                      <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                        与该项目下全部群聊及成员实时同步 ({projectDocs.length + projectFolders.length})
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => {
                          setCreatingKind("doc");
                          setNewDocTitle(`${project.name} 纪要`);
                        }}
                      >
                        <Plus size={12} /> 新建文档
                      </Button>
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => {
                          setCreatingKind("sheet");
                          setNewDocTitle(`${project.name} 台账`);
                        }}
                      >
                        <Plus size={12} /> 新建表格
                      </Button>
                    </div>
                  </div>

                  {creatingKind ? (
                    <div
                      className="flex items-center gap-2 rounded-[12px] p-2.5"
                      style={{ border: "0.5px solid var(--edge-strong)" }}
                    >
                      {creatingKind === "sheet" ? <FileSpreadsheet size={15} /> : <FileText size={15} />}
                      <input
                        autoFocus
                        value={newDocTitle}
                        onChange={(e) => setNewDocTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void handleCreateDocSubmit();
                          if (e.key === "Escape") setCreatingKind(null);
                        }}
                        placeholder={creatingKind === "sheet" ? "输入新建项目表格名称…" : "输入新建项目文档名称…"}
                        className="min-w-0 flex-1 bg-transparent outline-none"
                        style={{ fontSize: 13, color: "var(--ink-primary)" }}
                      />
                      <Button size="xs" variant="ghost" onClick={() => setCreatingKind(null)}>
                        取消
                      </Button>
                      <Button size="xs" variant="primary" disabled={creatingDoc} onClick={() => void handleCreateDocSubmit()}>
                        {creatingDoc ? "创建中…" : "创建并打开"}
                      </Button>
                    </div>
                  ) : null}

                  {projectDocs.length === 0 && projectFolders.length === 0 ? (
                    <div
                      className="rounded-[12px] px-4 py-6 text-center"
                      style={{ border: "0.5px dashed var(--edge-strong)", fontSize: 12.5, color: "var(--ink-tertiary)" }}
                    >
                      该项目下暂无文档或挂载代码库，点击右上角即可新建同步文档或表格。
                    </div>
                  ) : (
                    <div
                      className="flex flex-col divide-y rounded-[14px]"
                      style={{ border: "0.5px solid var(--edge-hairline)", borderColor: "var(--edge-hairline)" }}
                    >
                      {projectDocs.map((doc) => (
                        <button
                          key={doc.id}
                          type="button"
                          onClick={() => handleOpenDoc(doc)}
                          className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                          style={{ borderColor: "var(--edge-hairline)" }}
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            {doc.kind === "sheet" ? (
                              <FileSpreadsheet size={15} style={{ color: "var(--ink-secondary)" }} className="shrink-0" />
                            ) : (
                              <FileText size={15} style={{ color: "var(--ink-secondary)" }} className="shrink-0" />
                            )}
                            <span className="truncate" style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                              {doc.title}
                            </span>
                            <Badge>{doc.kind.toUpperCase()}</Badge>
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                            <span>协同打开</span>
                            <ExternalLink size={12} />
                          </span>
                        </button>
                      ))}

                      {projectFolders.map((folder) => (
                        <div
                          key={folder.id}
                          className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5"
                          style={{ borderColor: "var(--edge-hairline)" }}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <Folder size={15} style={{ color: "var(--ink-secondary)" }} className="shrink-0" />
                            <div className="min-w-0">
                              <div className="truncate" style={{ fontSize: 13, fontWeight: 500 }}>
                                {folder.name}
                              </div>
                              <div className="font-mono-code truncate" style={{ fontSize: 11, color: "var(--ink-tertiary)" }}>
                                {folder.rootPath}
                              </div>
                            </div>
                          </div>
                          <Badge>本地目录</Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Project Shared Markdown Quick Editor */}
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="tp-section-title">项目共享记忆 · {project.name}.md</div>
                      <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                        自动注入该项目下所有群聊与参与协作的 Bot
                      </div>
                    </div>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={async () => {
                        await updateProject(project.id, { sharedMarkdown: mdDraft });
                        setSavedToast(true);
                        window.setTimeout(() => setSavedToast(false), 1400);
                      }}
                    >
                      <Save size={12} />
                      {savedToast ? "已保存" : "保存记忆"}
                    </Button>
                  </div>
                  <textarea
                    rows={6}
                    value={mdDraft}
                    onChange={(e) => setMdDraft(e.target.value)}
                    placeholder="记录项目背景、统一术语、代码规范或协作禁区…"
                    className="tp-textarea font-mono-code"
                    style={{ fontSize: 12, lineHeight: 1.55 }}
                  />
                </div>
              </>
            ) : (
              /* NO Project: Show 本群 / 本对话文件 */
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="tp-section-title">{group ? "本群关联文件" : "本对话文件与交付物"}</div>
                    <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                      当前未绑定项目，仅展示本对话关联文档与置顶交付物
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => {
                        setCreatingKind("doc");
                        setNewDocTitle(`${thread.title} 文档`);
                      }}
                    >
                      <Plus size={12} /> 新建文档
                    </Button>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => {
                        setCreatingKind("sheet");
                        setNewDocTitle(`${thread.title} 表格`);
                      }}
                    >
                      <Plus size={12} /> 新建表格
                    </Button>
                  </div>
                </div>

                {creatingKind ? (
                  <div
                    className="flex items-center gap-2 rounded-[12px] p-2.5"
                    style={{ border: "0.5px solid var(--edge-strong)" }}
                  >
                    {creatingKind === "sheet" ? <FileSpreadsheet size={15} /> : <FileText size={15} />}
                    <input
                      autoFocus
                      value={newDocTitle}
                      onChange={(e) => setNewDocTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void handleCreateDocSubmit();
                        if (e.key === "Escape") setCreatingKind(null);
                      }}
                      placeholder="输入文件名称…"
                      className="min-w-0 flex-1 bg-transparent outline-none"
                      style={{ fontSize: 13, color: "var(--ink-primary)" }}
                    />
                    <Button size="xs" variant="ghost" onClick={() => setCreatingKind(null)}>
                      取消
                    </Button>
                    <Button size="xs" variant="primary" disabled={creatingDoc} onClick={() => void handleCreateDocSubmit()}>
                      {creatingDoc ? "创建中…" : "创建并打开"}
                    </Button>
                  </div>
                ) : null}

                {localThreadDocs.length === 0 && threadArtifacts.length === 0 ? (
                  <div
                    className="rounded-[12px] px-4 py-8 text-center"
                    style={{ border: "0.5px dashed var(--edge-strong)", fontSize: 12.5, color: "var(--ink-tertiary)" }}
                  >
                    本对话暂无关联文档或交付物。点击右上角可快速创建。
                  </div>
                ) : (
                  <div
                    className="flex flex-col divide-y rounded-[14px]"
                    style={{ border: "0.5px solid var(--edge-hairline)", borderColor: "var(--edge-hairline)" }}
                  >
                    {threadArtifacts.map((art) => (
                      <div
                        key={art.id}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                        style={{ borderColor: "var(--edge-hairline)" }}
                      >
                        <div className="min-w-0">
                          <div className="truncate" style={{ fontSize: 13.5, fontWeight: 550 }}>
                            {art.title}
                          </div>
                          <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                            交付物 · 由 {art.createdByName} 生成 · {art.kind.toUpperCase()}
                          </div>
                        </div>
                        {art.docId ? (
                          <Button
                            size="xs"
                            variant="secondary"
                            onClick={() => {
                              onClose();
                              openDocInWorkspace(art.docId!, { summonThreadId: thread.id });
                            }}
                          >
                            打开 <ExternalLink size={11} />
                          </Button>
                        ) : null}
                      </div>
                    ))}

                    {localThreadDocs.map((doc) => (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => handleOpenDoc(doc)}
                        className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                        style={{ borderColor: "var(--edge-hairline)" }}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          {doc.kind === "sheet" ? <FileSpreadsheet size={15} /> : <FileText size={15} />}
                          <span className="truncate" style={{ fontSize: 13.5, fontWeight: 500 }}>
                            {doc.title}
                          </span>
                        </span>
                        <ExternalLink size={12.5} style={{ color: "var(--ink-tertiary)" }} />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : null}

        {/* TAB 2: 成员 (Members) */}
        {tab === "members" ? (
          <div className="tp-form flex flex-col gap-5">
            {group ? (
              <>
                {/* Group Project & Responder Settings */}
                <div className="flex flex-col gap-3">
                  <div>
                    <label className="tp-label">所属项目</label>
                    <select
                      aria-label="所属项目"
                      value={group.projectId ?? ""}
                      onChange={(e) => {
                        const nextProjId = e.target.value || null;
                        void updateGroup(group.id, { projectId: nextProjId });
                      }}
                      className="tp-input h-9 w-full px-3"
                      style={{ fontSize: 13 }}
                    >
                      <option value="">不归属任何项目</option>
                      {snapshot.projects
                        .filter((p) => !(p as { removedByPeer?: boolean }).removedByPeer)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div>
                    <label className="tp-label">群默认响应机制</label>
                    <SelectMenu
                      value={responderValue}
                      onChange={handleResponderChange}
                      options={responderOptions}
                      className="w-full"
                    />
                  </div>
                  <div>
                    <label className="tp-label">本机群内发送路由</label>
                    <GroupRoutingSegmentedControl group={group} />
                  </div>
                </div>

                {/* AI Bot Members */}
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between">
                    <span className="tp-section-title">群内 AI 成员 ({memberBots.length})</span>
                    {availableBotsToPull.length > 0 ? (
                      <Button size="xs" variant="secondary" onClick={() => setShowAddBots((v) => !v)}>
                        <UserPlus size={12} /> {showAddBots ? "收起" : "拉入新 Bot"}
                      </Button>
                    ) : null}
                  </div>

                  {showAddBots && availableBotsToPull.length > 0 ? (
                    <div
                      className="flex flex-col gap-1.5 rounded-[14px] p-3"
                      style={{ border: "0.5px dashed var(--edge-strong)" }}
                    >
                      <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)", marginBottom: 2 }}>
                        点击将本机或好友共享 Bot 拉入本群：
                      </div>
                      {availableBotsToPull.map((b) => (
                        <div key={b.id} className="flex items-center justify-between gap-2 py-1">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <BotAvatar bot={b} size={24} />
                            <div className="min-w-0">
                              <div className="truncate" style={{ fontSize: 13, fontWeight: 500 }}>
                                {b.name}
                              </div>
                              <div className="truncate" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                                {formatModelLabel(b.model)} · {b.ownerName}
                              </div>
                            </div>
                          </div>
                          <Button
                            size="xs"
                            variant="primary"
                            onClick={() =>
                              void updateGroup(group.id, { memberBotIds: [...group.memberBotIds, b.id] })
                            }
                          >
                            <Plus size={12} /> 拉入
                          </Button>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  <div
                    className="flex flex-col divide-y rounded-[14px]"
                    style={{ border: "0.5px solid var(--edge-hairline)", borderColor: "var(--edge-hairline)" }}
                  >
                    {memberBots.length === 0 ? (
                      <div className="px-4 py-5 text-center" style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>
                        暂未拉入 AI 成员
                      </div>
                    ) : (
                      memberBots.map((bot) => (
                        <div
                          key={bot.id}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                          style={{ borderColor: "var(--edge-hairline)" }}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <BotAvatar bot={bot} size={28} />
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="truncate" style={{ fontSize: 13.5, fontWeight: 600 }}>
                                  {bot.name}
                                </span>
                                {bot.busy ? <Badge tone="online">思考中</Badge> : null}
                              </div>
                              <div className="truncate" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                                {formatModelLabel(bot.model)} · {bot.ownerName}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            {onMentionBot ? (
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={() => {
                                  onMentionBot(bot.name);
                                  onClose();
                                }}
                              >
                                <AtSign size={12} /> 点名
                              </Button>
                            ) : null}
                            <button
                              type="button"
                              aria-label={`移出 ${bot.name}`}
                              title="移出本群"
                              onClick={() =>
                                void updateGroup(group.id, {
                                  memberBotIds: group.memberBotIds.filter((id) => id !== bot.id),
                                })
                              }
                              className="tp-icon-btn tp-icon-btn-sm"
                            >
                              <UserMinus size={13.5} />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* Friend Members */}
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="tp-section-title">协作好友 ({group.memberFriendIds.length})</span>
                    <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                      勾选即拉入本群共享讨论
                    </span>
                  </div>

                  {snapshot.friends.length === 0 ? (
                    <div style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>通讯录暂无好友</div>
                  ) : (
                    <div
                      className="flex flex-col divide-y rounded-[14px]"
                      style={{ border: "0.5px solid var(--edge-hairline)", borderColor: "var(--edge-hairline)" }}
                    >
                      {snapshot.friends.map((fr) => {
                        const checked = group.memberFriendIds.includes(fr.id);
                        return (
                          <div
                            key={fr.id}
                            className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                            style={{ borderColor: "var(--edge-hairline)" }}
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <Checkbox
                                checked={checked}
                                onChange={(next) => {
                                  const ids = next
                                    ? [...group.memberFriendIds, fr.id]
                                    : group.memberFriendIds.filter((id) => id !== fr.id);
                                  void updateGroup(group.id, { memberFriendIds: ids });
                                }}
                              />
                              <PersonAvatar name={fr.name} avatarUrl={fr.avatarUrl} size={24} online={fr.status === "online"} />
                              <span className="truncate" style={{ fontSize: 13.5, fontWeight: 500 }}>
                                {fr.name}
                              </span>
                            </div>
                            <Badge tone={fr.status === "online" ? "online" : "neutral"}>
                              {fr.status === "online" ? "在线" : fr.status === "offline" ? "离线" : "待确认"}
                            </Badge>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            ) : dmBot ? (
              /* Bot DM Member Card */
              <div
                className="flex flex-col gap-3 rounded-[14px] p-4"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex items-center gap-3">
                  <BotAvatar bot={dmBot} size={44} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span style={{ fontSize: 15, fontWeight: 600 }}>{dmBot.name}</span>
                      {dmBot.busy ? <Badge tone="online">思考中</Badge> : <Badge>在线就绪</Badge>}
                    </div>
                    <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                      {dmBot.title} · {formatModelLabel(dmBot.model)}
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                      运行设备：{dmBot.ownerDeviceName} ({dmBot.ownerName})
                    </div>
                  </div>
                </div>
                {dmBot.systemPrompt ? (
                  <div className="pt-2" style={{ borderTop: "0.5px solid var(--edge-hairline)", fontSize: 12.5, color: "var(--ink-secondary)", lineHeight: 1.6 }}>
                    {dmBot.systemPrompt}
                  </div>
                ) : null}
              </div>
            ) : dmFriend ? (
              /* Friend DM Member Card */
              <div
                className="flex items-center justify-between gap-3 rounded-[14px] p-4"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex items-center gap-3">
                  <PersonAvatar name={dmFriend.name} avatarUrl={dmFriend.avatarUrl} size={42} online={dmFriend.status === "online"} />
                  <div>
                    <div style={{ fontSize: 15, fontWeight: 600 }}>{dmFriend.name}</div>
                    <div className="font-mono-code" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                      {dmFriend.irohNodeId}
                    </div>
                  </div>
                </div>
                <Badge tone={dmFriend.status === "online" ? "online" : "neutral"}>
                  {dmFriend.status === "online" ? "P2P 在线" : "离线"}
                </Badge>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
