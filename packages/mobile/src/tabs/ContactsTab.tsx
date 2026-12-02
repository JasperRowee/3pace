import React, { useState } from "react";
import type {
  AppBootstrapSnapshot,
  BotCallPolicy,
  Friend,
  Project,
  ProjectContentPolicy,
} from "@3pace/shared";
import { PersonAvatar, Switch } from "@3pace/ui";
import { ChevronRight, Lock, UserPlus } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { MobileRootHeader, type CapsuleOption } from "../MobileHeader.tsx";
import { AddFriendSheet } from "./AddFriendSheet.tsx";
import { ContactsBotsSection } from "./ContactsBotsSection.tsx";

export interface ContactsTabProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  projectPolicyOverrides: Record<string, ProjectContentPolicy>;
  projectMdOverrides: Record<string, string>;
  botPolicyOverrides: Record<string, BotCallPolicy>;
  localFriends: Friend[];
  onUpdateProjectPolicyLocal: (projectId: string, policy: ProjectContentPolicy) => void;
  onUpdateProjectMdLocal: (projectId: string, md: string) => void;
  onUpdateBotPolicyLocal: (botId: string, policy: BotCallPolicy) => void;
  onAddLocalFriend: (friend: Friend) => void;
  onOpenThread: (threadId: string) => void;
  onOpenMe?: () => void;
}

const PROJECT_POLICY_ITEMS: Array<{ key: keyof ProjectContentPolicy; label: string }> = [
  { key: "allowMemberDocEdit", label: "允许成员编辑项目共享文档" },
  { key: "allowMemberSheetWrite", label: "允许成员写入项目共享表格" },
  { key: "allowMemberMiniAppWrite", label: "允许成员写入项目关联小应用" },
  { key: "allowMemberExport", label: "允许成员导出项目内容" },
  { key: "allowExternalShare", label: "允许对外分享项目文件" },
];

export function ContactsTab({
  snapshot,
  api,
  projectPolicyOverrides,
  projectMdOverrides,
  botPolicyOverrides,
  localFriends,
  onUpdateProjectPolicyLocal,
  onUpdateProjectMdLocal,
  onUpdateBotPolicyLocal,
  onAddLocalFriend,
  onOpenThread,
  onOpenMe,
}: ContactsTabProps) {
  const [section, setSection] = useState<"bots" | "projects" | "friends">("bots");
  const [expandedProjectId, setExpandedProjectId] = useState<string | null>(snapshot.projects[0]?.id ?? null);
  const [savedProjectId, setSavedProjectId] = useState<string | null>(null);
  const [addFriendOpen, setAddFriendOpen] = useState(false);

  const allFriends = [
    ...snapshot.friends,
    ...localFriends.filter((lf) => !snapshot.friends.some((sf) => sf.id === lf.id)),
  ];

  const capsuleOptions: CapsuleOption[] = [
    { value: "bots", label: "AI 成员", sublabel: `${snapshot.bots.length}` },
    { value: "projects", label: "项目规范", sublabel: `${snapshot.projects.length}` },
    { value: "friends", label: "P2P 好友", sublabel: `${allFriends.length}` },
  ];
  const activeCapsuleLabel = capsuleOptions.find((o) => o.value === section)?.label ?? "AI 成员";

  const handleToggleProjectPolicy = async (
    project: Project,
    key: keyof ProjectContentPolicy,
    nextVal: boolean,
  ) => {
    const current = projectPolicyOverrides[project.id] ?? project.contentPolicy;
    const updated: ProjectContentPolicy = { ...current, [key]: nextVal };
    onUpdateProjectPolicyLocal(project.id, updated);
    await api.updateProject(project.id, { contentPolicy: updated });
  };

  const handleSaveProjectMd = async (project: Project) => {
    const md = projectMdOverrides[project.id] ?? project.sharedMarkdown;
    await api.updateProject(project.id, { sharedMarkdown: md });
    setSavedProjectId(project.id);
    setTimeout(() => setSavedProjectId(null), 1500);
  };

  const handleCreateFriend = async (name: string, irohNodeId: string) => {
    const optimistic: Friend = {
      id: `friend-${Date.now()}`,
      name,
      irohNodeId,
      status: "online",
      dmThreadId: snapshot.threads.find((t) => t.kind === "friend_dm")?.id ?? "thread-new",
      addedAt: Date.now(),
    };
    onAddLocalFriend(optimistic);
    await api.addFriend({ name, irohNodeId });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, background: "var(--m-canvas)" }}>
      <MobileRootHeader
        title="通讯录"
        userName={snapshot.me.name}
        p2pOnline={snapshot.me.p2pOnline}
        capsuleLabel={activeCapsuleLabel}
        capsuleOptions={capsuleOptions}
        capsuleValue={section}
        onSelectCapsule={(v) => setSection(v as typeof section)}
        onPressAvatar={onOpenMe}
      />

      <div
        className="tp-hairline-b"
        style={{
          padding: "2px 16px 11px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          background: "var(--m-canvas)",
        }}
      >
        <div className="tp-capsule-strip">
          <button
            type="button"
            onClick={() => setSection("bots")}
            className={`tp-capsule-pill ${section === "bots" ? "is-active" : ""}`}
          >
            AI 成员 · {snapshot.bots.length}
          </button>
          <button
            type="button"
            onClick={() => setSection("projects")}
            className={`tp-capsule-pill ${section === "projects" ? "is-active" : ""}`}
          >
            项目 · {snapshot.projects.length}
          </button>
          <button
            type="button"
            onClick={() => setSection("friends")}
            className={`tp-capsule-pill ${section === "friends" ? "is-active" : ""}`}
          >
            好友 · {allFriends.length}
          </button>
        </div>

        <button
          type="button"
          onClick={() => setAddFriendOpen(true)}
          className="tp-tap"
          style={{
            height: 30,
            minHeight: 30,
            padding: "0 11px",
            borderRadius: 999,
            border: "none",
            background: "var(--m-capsule-bg)",
            color: "var(--m-capsule-ink)",
            fontSize: 12,
            fontWeight: 600,
            gap: 4,
            flexShrink: 0,
          }}
        >
          <UserPlus size={12.5} />
          <span>加好友</span>
        </button>
      </div>

      <div className="tp-scroll-y" style={{ padding: section === "friends" ? 0 : 16 }}>
        {section === "bots" && (
          <ContactsBotsSection
            bots={snapshot.bots}
            api={api}
            botPolicyOverrides={botPolicyOverrides}
            onUpdateBotPolicyLocal={onUpdateBotPolicyLocal}
            onOpenThread={onOpenThread}
          />
        )}

        {section === "projects" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {snapshot.projects.map((proj) => {
              const policy = projectPolicyOverrides[proj.id] ?? proj.contentPolicy;
              const md = projectMdOverrides[proj.id] ?? proj.sharedMarkdown;
              const expanded = expandedProjectId === proj.id;
              return (
                <div key={proj.id} className="tp-light-card" style={{ overflow: "hidden" }}>
                  <button
                    type="button"
                    onClick={() => setExpandedProjectId(expanded ? null : proj.id)}
                    style={{
                      width: "100%",
                      padding: "14px 15px",
                      border: "none",
                      background: "transparent",
                      color: "var(--m-ink)",
                      textAlign: "left",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <span style={{ fontSize: 15.5, fontWeight: 700, letterSpacing: "-0.015em" }}>{proj.name}</span>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          padding: "2px 8px",
                          borderRadius: 999,
                          background: "var(--m-subtle)",
                          color: "var(--m-ink-2)",
                        }}
                      >
                        {proj.memberFriendIds.length + 1} 人 · {proj.botIds.length} AI
                      </span>
                    </div>
                    <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", marginTop: 4 }}>{proj.description}</div>
                  </button>

                  {expanded && (
                    <div
                      className="tp-hairline-t"
                      style={{
                        padding: "14px 15px",
                        display: "flex",
                        flexDirection: "column",
                        gap: 12,
                        background: "var(--m-canvas)",
                      }}
                    >
                      <div>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 7 }}>
                          <span style={{ fontSize: 12.5, fontWeight: 650 }}>项目共享 .md 规范</span>
                          <button
                            type="button"
                            onClick={() => void handleSaveProjectMd(proj)}
                            className="tp-tap"
                            style={{
                              height: 28,
                              minHeight: 28,
                              padding: "0 12px",
                              borderRadius: 999,
                              border: "none",
                              background: "var(--m-capsule-bg)",
                              color: "var(--m-capsule-ink)",
                              fontSize: 11.5,
                              fontWeight: 600,
                            }}
                          >
                            {savedProjectId === proj.id ? "已保存" : "保存规范"}
                          </button>
                        </div>
                        <textarea
                          value={md}
                          onChange={(e) => onUpdateProjectMdLocal(proj.id, e.target.value)}
                          rows={5}
                          style={{
                            width: "100%",
                            borderRadius: 12,
                            padding: 11,
                            border: "1px solid var(--m-border)",
                            background: "var(--m-card-soft)",
                            color: "var(--m-ink)",
                            fontFamily: "var(--font-mono)",
                            fontSize: 12,
                            lineHeight: 1.5,
                            outline: "none",
                          }}
                        />
                      </div>

                      <div className="tp-action-card">
                        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 700 }}>
                          <Lock size={13} />
                          <span>项目共享内容限制（对成员自有 Bot 强制生效）</span>
                        </div>
                        <div style={{ display: "flex", flexDirection: "column", gap: 9, marginTop: 4 }}>
                          {PROJECT_POLICY_ITEMS.map((item) => (
                            <div
                              key={item.key}
                              style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}
                            >
                              <span style={{ fontSize: 13, color: "var(--m-ink-2)" }}>{item.label}</span>
                              <Switch
                                checked={policy[item.key]}
                                onChange={(next) => void handleToggleProjectPolicy(proj, item.key, next)}
                              />
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {section === "friends" && (
          <div>
            {allFriends.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => onOpenThread(f.dmThreadId)}
                className="tp-hairline-b"
                style={{
                  width: "100%",
                  padding: "12px 16px",
                  borderLeft: "none",
                  borderRight: "none",
                  borderTop: "none",
                  background: "var(--m-canvas)",
                  color: "var(--m-ink)",
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  textAlign: "left",
                  cursor: "pointer",
                }}
              >
                <PersonAvatar
                  name={f.name}
                  avatarUrl={f.avatarUrl}
                  size={42}
                  online={f.status === "online"}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ fontSize: 14.5, fontWeight: 650 }}>{f.name}</span>
                    {f.note && <span style={{ fontSize: 12, color: "var(--m-ink-3)" }}>({f.note})</span>}
                  </div>
                  <div
                    style={{
                      fontSize: 11.5,
                      fontFamily: "var(--font-mono)",
                      color: "var(--m-ink-3)",
                      marginTop: 2,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {(f.irohNodeId.startsWith("iroh://") ? f.irohNodeId : `iroh://${f.irohNodeId}`).slice(0, 28)}…
                  </div>
                </div>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: f.status === "online" ? "var(--m-capsule-bg)" : "var(--m-subtle)",
                    color: f.status === "online" ? "var(--m-capsule-ink)" : "var(--m-ink-3)",
                    flexShrink: 0,
                  }}
                >
                  {f.status === "online" ? "P2P 在线" : f.status === "offline" ? "离线" : "待验证"}
                </span>
                <ChevronRight size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
              </button>
            ))}
          </div>
        )}
      </div>

      {addFriendOpen && (
        <AddFriendSheet
          myIrohNodeId={snapshot.me.irohNodeId}
          onLookupProfile={(nodeId) => api.lookupP2pProfile(nodeId)}
          onAdd={(name, nodeId) => void handleCreateFriend(name, nodeId)}
          onClose={() => setAddFriendOpen(false)}
        />
      )}
    </div>
  );
}
