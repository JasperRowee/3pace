import type { FileAccessGrant, Friend, Project } from "@3pace/shared";
import { Button, Modal, PersonAvatar, cn } from "@3pace/ui";
import { Globe, Loader2, Lock, Plus, Trash2, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { desktopApi } from "../lib/api.ts";

export interface ShareAccessModalProps {
  open: boolean;
  resourceKind: "doc" | "mini_app";
  resourceId: string;
  resourceTitle: string;
  visibility: "private" | "shared";
  accessGrants: FileAccessGrant[];
  friends: Friend[];
  projects: Project[];
  onClose: () => void;
  onSaved?: (next: { visibility: "private" | "shared"; accessGrants: FileAccessGrant[] }) => Promise<void> | void;
}

export function ShareAccessModal({
  open,
  resourceKind,
  resourceId,
  resourceTitle,
  visibility,
  accessGrants,
  friends,
  projects,
  onClose,
  onSaved,
}: ShareAccessModalProps) {
  const [localVisibility, setLocalVisibility] = useState<"private" | "shared">(visibility);
  const [localGrants, setLocalGrants] = useState<FileAccessGrant[]>(accessGrants);
  const [selectedTarget, setSelectedTarget] = useState("");
  const [selectedAccess, setSelectedAccess] = useState<"read" | "write">("read");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setLocalVisibility(visibility);
      setLocalGrants(accessGrants);
      setError(null);
    }
  }, [open, visibility, accessGrants]);

  const targetOptions = useMemo(() => {
    const existingKeys = new Set(localGrants.map((g) => `${g.targetKind}:${g.targetId}`));
    const opts: Array<{ value: string; kind: "friend" | "project"; id: string; name: string; label: string }> = [];
    for (const f of friends) {
      if (f.removedByPeer) continue;
      const key = `friend:${f.id}`;
      if (!existingKeys.has(key)) {
        opts.push({ value: key, kind: "friend", id: f.id, name: f.name, label: `好友 · ${f.name}` });
      }
    }
    for (const p of projects) {
      const key = `project:${p.id}`;
      if (!existingKeys.has(key)) {
        opts.push({ value: key, kind: "project", id: p.id, name: p.name, label: `团队 / 项目 · ${p.name}` });
      }
    }
    return opts;
  }, [friends, projects, localGrants]);

  useEffect(() => {
    if (!selectedTarget || !targetOptions.some((o) => o.value === selectedTarget)) {
      setSelectedTarget(targetOptions[0]?.value ?? "");
    }
  }, [targetOptions, selectedTarget]);

  const persistShare = async (
    nextVisibility: "private" | "shared",
    nextGrants: FileAccessGrant[],
  ) => {
    setSaving(true);
    setError(null);
    try {
      const res =
        resourceKind === "doc"
          ? await desktopApi.shareDoc(resourceId, {
              visibility: nextVisibility,
              accessGrants: nextGrants,
            })
          : await desktopApi.shareMiniApp(resourceId, {
              visibility: nextVisibility,
              accessGrants: nextGrants,
            });
      if (!res.ok) {
        setError(res.error ?? "更新共享权限失败，请重试");
        return false;
      }
      await onSaved?.({ visibility: nextVisibility, accessGrants: nextGrants });
      return true;
    } catch {
      setError("无法连接本机服务，请重试");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleToggleVisibility = async (nextVis: "private" | "shared") => {
    if (nextVis === localVisibility || saving) return;
    const prev = localVisibility;
    setLocalVisibility(nextVis);
    const ok = await persistShare(nextVis, localGrants);
    if (!ok) setLocalVisibility(prev);
  };

  const handleAddGrant = async () => {
    if (!selectedTarget || saving) return;
    const match = targetOptions.find((o) => o.value === selectedTarget);
    if (!match) return;
    const newGrant: FileAccessGrant = {
      id: `grant_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      targetKind: match.kind,
      targetId: match.id,
      targetName: match.name,
      access: selectedAccess,
    };
    const nextGrants = [...localGrants, newGrant];
    const nextVis: "private" | "shared" = "shared";
    setLocalGrants(nextGrants);
    setLocalVisibility(nextVis);
    const ok = await persistShare(nextVis, nextGrants);
    if (!ok) {
      setLocalGrants(localGrants);
      setLocalVisibility(localVisibility);
    }
  };

  const handleChangeGrantAccess = async (grantId: string, nextAccess: "read" | "write") => {
    if (saving) return;
    const prev = localGrants;
    const nextGrants = localGrants.map((g) => (g.id === grantId ? { ...g, access: nextAccess } : g));
    setLocalGrants(nextGrants);
    const ok = await persistShare(localVisibility, nextGrants);
    if (!ok) setLocalGrants(prev);
  };

  const handleRemoveGrant = async (grantId: string) => {
    if (saving) return;
    const prevGrants = localGrants;
    const prevVis = localVisibility;
    const nextGrants = localGrants.filter((g) => g.id !== grantId);
    const nextVis: "private" | "shared" = nextGrants.length === 0 ? "private" : localVisibility;
    setLocalGrants(nextGrants);
    setLocalVisibility(nextVis);
    const ok = await persistShare(nextVis, nextGrants);
    if (!ok) {
      setLocalGrants(prevGrants);
      setLocalVisibility(prevVis);
    }
  };

  const friendMap = useMemo(() => new Map(friends.map((f) => [f.id, f])), [friends]);

  return (
    <Modal
      open={open}
      onClose={() => !saving && onClose()}
      title={`分享与权限 · ${resourceTitle}`}
      subtitle={
        resourceKind === "doc"
          ? "默认仅自己可见；主动添加协作者或团队后即可按权限点对点共享"
          : "默认仅本机自己可见；主动共享给好友或团队后支持按权限协同使用"
      }
    >
      <div className="flex flex-col gap-4 pt-1">
        {/* Private vs Shared Segmented Switch */}
        <div
          className="grid grid-cols-2 gap-1.5 rounded-[12px] p-1"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleToggleVisibility("private")}
            className={cn(
              "tp-press flex items-center justify-center gap-1.5 rounded-[9px] border-0 py-2 text-[12.5px] font-medium cursor-pointer transition-all",
              localVisibility === "private"
                ? "bg-[var(--bg-elevated)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
            )}
          >
            <Lock size={13} strokeWidth={2} />
            <span>仅自己可见（私密）</span>
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleToggleVisibility("shared")}
            className={cn(
              "tp-press flex items-center justify-center gap-1.5 rounded-[9px] border-0 py-2 text-[12.5px] font-medium cursor-pointer transition-all",
              localVisibility === "shared"
                ? "bg-[var(--bg-elevated)] text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
            )}
          >
            <Globe size={13} strokeWidth={2} />
            <span>已主动共享（{localGrants.length}）</span>
          </button>
        </div>

        {/* + 邀请协作者或团队 */}
        <div className="flex flex-col gap-1.5">
          <div className="text-[12px] font-medium text-[var(--ink-secondary)]">
            邀请协作者或团队
          </div>
          {targetOptions.length > 0 ? (
            <div className="flex items-center gap-1.5">
              <select
                aria-label="选择好友或团队"
                value={selectedTarget}
                disabled={saving}
                onChange={(e) => setSelectedTarget(e.target.value)}
                className="h-9 min-w-0 flex-1 rounded-[9px] px-2.5 text-[12.5px] text-[var(--ink-primary)] outline-none cursor-pointer"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                {targetOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <select
                aria-label="选择访问权限"
                value={selectedAccess}
                disabled={saving}
                onChange={(e) => setSelectedAccess(e.target.value === "write" ? "write" : "read")}
                className="h-9 w-[96px] shrink-0 rounded-[9px] px-2 text-[12.5px] text-[var(--ink-primary)] outline-none cursor-pointer"
                style={{
                  background: "var(--bg-subtle)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <option value="read">可查看</option>
                <option value="write">可编辑</option>
              </select>

              <Button
                size="sm"
                variant="primary"
                disabled={saving || !selectedTarget}
                onClick={() => void handleAddGrant()}
              >
                {saving ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13.5} />}
                <span>邀请</span>
              </Button>
            </div>
          ) : (
            <div
              className="rounded-[10px] px-3 py-2 text-[12px] text-[var(--ink-tertiary)]"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              所有好友和项目团队均已在下方授权列表中，或尚未添加好友/团队。
            </div>
          )}
        </div>

        {/* Current Access Grants List */}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
              已授权访问列表
            </span>
            {saving ? (
              <span className="inline-flex items-center gap-1 text-[11px] text-[var(--ink-muted)]">
                <Loader2 size={11} className="animate-spin" /> 同步中…
              </span>
            ) : null}
          </div>

          {localGrants.length === 0 ? (
            <div
              className="flex flex-col items-center gap-1 rounded-[12px] py-6 text-center text-[12px] text-[var(--ink-tertiary)]"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <Lock size={16} className="text-[var(--ink-muted)]" />
              <span>当前未共享给任何好友或团队</span>
            </div>
          ) : (
            <div className="flex max-h-[220px] flex-col gap-1.5 overflow-y-auto">
              {localGrants.map((grant) => {
                const friend = grant.targetKind === "friend" ? friendMap.get(grant.targetId) : null;
                return (
                  <div
                    key={grant.id}
                    className="flex items-center justify-between gap-2 rounded-[10px] px-3 py-2"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {grant.targetKind === "friend" ? (
                        <PersonAvatar
                          name={grant.targetName}
                          avatarUrl={friend?.avatarUrl}
                          size={26}
                        />
                      ) : (
                        <span
                          className="inline-flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-[8px]"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <Users size={13} className="text-[var(--ink-secondary)]" />
                        </span>
                      )}
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                          {grant.targetName}
                        </div>
                        <div className="text-[11px] text-[var(--ink-muted)]">
                          {grant.targetKind === "friend" ? "好友" : "团队 / 项目"}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <select
                        aria-label={`${grant.targetName} 的权限`}
                        value={grant.access}
                        disabled={saving}
                        onChange={(e) =>
                          void handleChangeGrantAccess(
                            grant.id,
                            e.target.value === "write" ? "write" : "read",
                          )
                        }
                        className="h-7 rounded-[7px] px-2 text-[11.5px] text-[var(--ink-primary)] outline-none cursor-pointer"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        <option value="read">可查看</option>
                        <option value="write">可编辑</option>
                      </select>
                      <button
                        type="button"
                        title="移除授权"
                        disabled={saving}
                        onClick={() => void handleRemoveGrant(grant.id)}
                        className="tp-icon-btn hover:text-red-500"
                        style={{ width: 26, height: 26 }}
                      >
                        <Trash2 size={12.5} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {error ? <div className="text-[12px] text-red-500">{error}</div> : null}

        <div className="flex items-center justify-end">
          <Button size="sm" variant="secondary" onClick={onClose} disabled={saving}>
            完成
          </Button>
        </div>
      </div>
    </Modal>
  );
}
