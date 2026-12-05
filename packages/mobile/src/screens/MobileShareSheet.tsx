import React, { useEffect, useMemo, useState } from "react";
import type { FileAccessGrant, Friend, Project } from "@3pace/shared";
import { PersonAvatar } from "@3pace/ui";
import { AlertCircle, Check, FolderKanban, Globe, Loader2, Lock, Plus, Share2, Users, X } from "lucide-react";
import { appendAuthTokenToUrl, type MobileApiClient } from "../api.ts";

export interface MobileShareSheetProps {
  open: boolean;
  resourceKind: "doc" | "mini_app";
  resourceId: string;
  resourceTitle: string;
  initialVisibility: "private" | "shared";
  initialGrants: FileAccessGrant[];
  friends: Friend[];
  projects: Project[];
  api: MobileApiClient;
  onSaved?: (visibility: "private" | "shared", accessGrants: FileAccessGrant[]) => void;
  onClose: () => void;
}

function resolveAvatar(raw: string | null | undefined, apiBase: string): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/")) {
    return appendAuthTokenToUrl(`${apiBase.replace(/\/+$/, "")}${trimmed}`);
  }
  return trimmed;
}

export function MobileShareSheet({
  open,
  resourceKind,
  resourceId,
  resourceTitle,
  initialVisibility,
  initialGrants,
  friends,
  projects,
  api,
  onSaved,
  onClose,
}: MobileShareSheetProps) {
  const [visibility, setVisibility] = useState<"private" | "shared">(initialVisibility);
  const [grants, setGrants] = useState<FileAccessGrant[]>(initialGrants);
  const [pickerTab, setPickerTab] = useState<"friend" | "project">("friend");
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setVisibility(initialVisibility);
    setGrants(Array.isArray(initialGrants) ? initialGrants : []);
    setErrorMsg(null);
  }, [open, resourceId, initialVisibility, initialGrants]);

  const acceptedFriends = useMemo(
    () => friends.filter((f) => !f.removedByPeer),
    [friends],
  );

  const grantedKeys = useMemo(
    () => new Set(grants.map((g) => `${g.targetKind}:${g.targetId}`)),
    [grants],
  );

  const availableFriends = useMemo(
    () => acceptedFriends.filter((f) => !grantedKeys.has(`friend:${f.id}`)),
    [acceptedFriends, grantedKeys],
  );

  const availableProjects = useMemo(
    () => projects.filter((p) => !grantedKeys.has(`project:${p.id}`)),
    [projects, grantedKeys],
  );

  if (!open) return null;

  const addGrant = (targetKind: "friend" | "project", targetId: string, targetName: string) => {
    setErrorMsg(null);
    const nextGrant: FileAccessGrant = {
      id: `grant_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      targetKind,
      targetId,
      targetName,
      access: "read",
    };
    setGrants((prev) => [...prev, nextGrant]);
    setVisibility("shared");
  };

  const updateGrantAccess = (grantId: string, access: "read" | "write") => {
    setGrants((prev) => prev.map((g) => (g.id === grantId ? { ...g, access } : g)));
  };

  const removeGrant = (grantId: string) => {
    setGrants((prev) => prev.filter((g) => g.id !== grantId));
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const payload = {
        visibility,
        accessGrants: visibility === "private" ? [] : grants,
      };
      const res =
        resourceKind === "doc"
          ? await api.shareDoc(resourceId, payload)
          : await api.shareMiniApp(resourceId, payload);
      if (res.ok) {
        onSaved?.(payload.visibility, payload.accessGrants);
        onClose();
      } else {
        setErrorMsg(res.error ?? "保存共享设置失败，请重试");
      }
    } catch {
      setErrorMsg("网络异常，保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="tp-sheet-backdrop" style={{ zIndex: 120 }} onClick={onClose}>
      <div
        className="tp-sheet-panel tp-safe-bottom"
        style={{ maxHeight: "86vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="tp-hairline-b"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "14px 14px 12px 16px",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
            <span
              style={{
                width: 30,
                height: 30,
                borderRadius: 9,
                background: "var(--m-subtle)",
                color: "var(--m-ink)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <Share2 size={14} strokeWidth={2} />
            </span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 15.5, fontWeight: 700, color: "var(--m-ink)" }}>共享权限</div>
              <div
                style={{
                  fontSize: 11.5,
                  color: "var(--m-ink-3)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {resourceTitle}
              </div>
            </div>
          </div>
          <button
            type="button"
            aria-label="关闭共享弹窗"
            onClick={onClose}
            className="tp-tap"
            style={{ border: "none", background: "transparent", color: "var(--m-ink-3)", minWidth: 32, minHeight: 32 }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="tp-scroll-y" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
          {/* Google Workspace Style Visibility Switcher */}
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: "var(--m-ink-3)", marginBottom: 8 }}>
              可见范围
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              {(
                [
                  {
                    value: "private" as const,
                    title: "仅自己可见",
                    desc: "默认私密，不对外同步",
                    Icon: Lock,
                  },
                  {
                    value: "shared" as const,
                    title: "已授权共享",
                    desc: "仅下方受邀者可访问",
                    Icon: Globe,
                  },
                ] as const
              ).map((opt) => {
                const active = visibility === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setVisibility(opt.value)}
                    className="tp-tap"
                    style={{
                      padding: "10px 11px",
                      borderRadius: 12,
                      border: active ? "1.5px solid var(--m-ink)" : "0.5px solid var(--m-border)",
                      background: active ? "var(--m-card-soft)" : "var(--m-surface)",
                      color: "var(--m-ink)",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "flex-start",
                      gap: 4,
                      textAlign: "left",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" }}>
                      <opt.Icon size={15} strokeWidth={2} />
                      {active && <Check size={14} strokeWidth={2.4} />}
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{opt.title}</div>
                    <div style={{ fontSize: 11, color: "var(--m-ink-3)", lineHeight: 1.35 }}>{opt.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Active Access Grants */}
          {visibility === "shared" && (
            <>
              <div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    marginBottom: 8,
                  }}
                >
                  <span style={{ fontSize: 12, fontWeight: 600, color: "var(--m-ink-3)" }}>
                    已授权访问（{grants.length}）
                  </span>
                </div>

                {grants.length === 0 ? (
                  <div
                    style={{
                      padding: "12px 13px",
                      borderRadius: 12,
                      border: "0.5px dashed var(--m-border-strong)",
                      background: "var(--m-card-soft)",
                      fontSize: 12,
                      color: "var(--m-ink-3)",
                      textAlign: "center",
                    }}
                  >
                    暂未指定协作者，请在下方添加好友或团队
                  </div>
                ) : (
                  <div
                    style={{
                      borderRadius: 13,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      overflow: "hidden",
                    }}
                  >
                    {grants.map((g, idx) => (
                      <div
                        key={g.id}
                        className={idx > 0 ? "tp-hairline-t" : undefined}
                        style={{
                          padding: "9px 11px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
                          <span
                            style={{
                              width: 28,
                              height: 28,
                              borderRadius: 999,
                              background: "var(--m-subtle)",
                              color: "var(--m-ink-2)",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              flexShrink: 0,
                            }}
                          >
                            {g.targetKind === "project" ? <FolderKanban size={13} /> : <Users size={13} />}
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <div
                              style={{
                                fontSize: 13,
                                fontWeight: 550,
                                color: "var(--m-ink)",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {g.targetName}
                            </div>
                            <div style={{ fontSize: 10.5, color: "var(--m-ink-3)" }}>
                              {g.targetKind === "project" ? "团队成员" : "P2P 好友"}
                            </div>
                          </div>
                        </div>

                        <div style={{ display: "inline-flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
                          <div
                            style={{
                              display: "inline-flex",
                              padding: 2,
                              borderRadius: 999,
                              background: "var(--m-subtle)",
                            }}
                          >
                            {(
                              [
                                { value: "read" as const, label: "可查看" },
                                { value: "write" as const, label: "可编辑" },
                              ] as const
                            ).map((perm) => {
                              const active = g.access === perm.value;
                              return (
                                <button
                                  key={perm.value}
                                  type="button"
                                  onClick={() => updateGrantAccess(g.id, perm.value)}
                                  style={{
                                    height: 24,
                                    padding: "0 8px",
                                    borderRadius: 999,
                                    border: "none",
                                    background: active ? "var(--m-surface)" : "transparent",
                                    color: active ? "var(--m-ink)" : "var(--m-ink-3)",
                                    boxShadow: active ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
                                    fontSize: 11,
                                    fontWeight: active ? 600 : 450,
                                    cursor: "pointer",
                                  }}
                                >
                                  {perm.label}
                                </button>
                              );
                            })}
                          </div>
                          <button
                            type="button"
                            aria-label={`移除 ${g.targetName}`}
                            onClick={() => removeGrant(g.id)}
                            className="tp-tap"
                            style={{
                              width: 26,
                              minWidth: 26,
                              height: 26,
                              minHeight: 26,
                              borderRadius: 999,
                              border: "none",
                              background: "transparent",
                              color: "var(--m-ink-3)",
                            }}
                          >
                            <X size={13.5} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Add Collaborators Picker */}
              <div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: "var(--m-ink-3)" }}>添加协作者</span>
                  <div
                    style={{
                      display: "inline-flex",
                      padding: 2,
                      borderRadius: 999,
                      background: "var(--m-subtle)",
                    }}
                  >
                    {(
                      [
                        { id: "friend" as const, label: `好友 (${availableFriends.length})` },
                        { id: "project" as const, label: `团队 (${availableProjects.length})` },
                      ] as const
                    ).map((tab) => {
                      const active = pickerTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setPickerTab(tab.id)}
                          style={{
                            height: 24,
                            padding: "0 9px",
                            borderRadius: 999,
                            border: "none",
                            background: active ? "var(--m-surface)" : "transparent",
                            color: active ? "var(--m-ink)" : "var(--m-ink-3)",
                            fontSize: 11,
                            fontWeight: active ? 600 : 450,
                            cursor: "pointer",
                          }}
                        >
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div
                  style={{
                    borderRadius: 13,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-surface)",
                    overflow: "hidden",
                    maxHeight: 190,
                    overflowY: "auto",
                  }}
                >
                  {pickerTab === "friend" ? (
                    availableFriends.length === 0 ? (
                      <div style={{ padding: "12px", fontSize: 12, color: "var(--m-ink-3)", textAlign: "center" }}>
                        {acceptedFriends.length === 0 ? "暂无已添加的好友" : "所有好友均已添加"}
                      </div>
                    ) : (
                      availableFriends.map((f, idx) => (
                        <div
                          key={f.id}
                          className={idx > 0 ? "tp-hairline-t" : undefined}
                          style={{
                            padding: "8px 11px",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                            <PersonAvatar
                              name={f.name}
                              avatarUrl={resolveAvatar(f.avatarUrl, api.baseUrl)}
                              size={26}
                              online={f.status === "online"}
                            />
                            <span
                              style={{
                                fontSize: 13,
                                fontWeight: 500,
                                color: "var(--m-ink)",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {f.name}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => addGrant("friend", f.id, f.name)}
                            className="tp-tap"
                            style={{
                              height: 26,
                              minHeight: 26,
                              padding: "0 10px",
                              borderRadius: 999,
                              border: "0.5px solid var(--m-border)",
                              background: "var(--m-card-soft)",
                              color: "var(--m-ink)",
                              fontSize: 11.5,
                              fontWeight: 550,
                              gap: 3,
                            }}
                          >
                            <Plus size={12} />
                            <span>添加</span>
                          </button>
                        </div>
                      ))
                    )
                  ) : availableProjects.length === 0 ? (
                    <div style={{ padding: "12px", fontSize: 12, color: "var(--m-ink-3)", textAlign: "center" }}>
                      {projects.length === 0 ? "暂无团队项目" : "所有团队均已添加"}
                    </div>
                  ) : (
                    availableProjects.map((p, idx) => (
                      <div
                        key={p.id}
                        className={idx > 0 ? "tp-hairline-t" : undefined}
                        style={{
                          padding: "8px 11px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                          <span
                            style={{
                              width: 26,
                              height: 26,
                              borderRadius: 8,
                              background: "var(--m-subtle)",
                              color: "var(--m-ink-2)",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              flexShrink: 0,
                            }}
                          >
                            <FolderKanban size={13} />
                          </span>
                          <span
                            style={{
                              fontSize: 13,
                              fontWeight: 500,
                              color: "var(--m-ink)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {p.name}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => addGrant("project", p.id, p.name)}
                          className="tp-tap"
                          style={{
                            height: 26,
                            minHeight: 26,
                            padding: "0 10px",
                            borderRadius: 999,
                            border: "0.5px solid var(--m-border)",
                            background: "var(--m-card-soft)",
                            color: "var(--m-ink)",
                            fontSize: 11.5,
                            fontWeight: 550,
                            gap: 3,
                          }}
                        >
                          <Plus size={12} />
                          <span>添加</span>
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}

          {errorMsg && (
            <div
              style={{
                padding: "7px 10px",
                borderRadius: 10,
                border: "0.5px solid rgba(220, 38, 38, 0.28)",
                background: "rgba(220, 38, 38, 0.08)",
                color: "#DC2626",
                fontSize: 12,
                display: "flex",
                alignItems: "center",
                gap: 6,
              }}
            >
              <AlertCircle size={13} style={{ flexShrink: 0 }} />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div
          className="tp-hairline-t"
          style={{
            padding: "12px 16px",
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: 8,
            background: "var(--m-canvas)",
          }}
        >
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="tp-tap"
            style={{
              height: 36,
              minHeight: 36,
              padding: "0 15px",
              borderRadius: 999,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-surface)",
              color: "var(--m-ink-2)",
              fontSize: 13,
              fontWeight: 500,
            }}
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="tp-tap"
            style={{
              height: 36,
              minHeight: 36,
              padding: "0 18px",
              borderRadius: 999,
              border: "none",
              background: "var(--m-capsule-bg)",
              color: "var(--m-capsule-ink)",
              fontSize: 13,
              fontWeight: 600,
              gap: 5,
            }}
          >
            {saving && <Loader2 size={13} className="animate-spin" />}
            <span>{saving ? "保存中…" : "保存共享"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
