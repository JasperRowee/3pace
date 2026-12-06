import {
  normalizeFileAccessLevel,
  type CanonicalFileAccessLevel,
  type FileAccessGrant,
  type Friend,
  type Project,
} from "@3pace/shared";
import { Button, Modal, PersonAvatar, cn } from "@3pace/ui";
import { ArrowRightLeft, Crown, Globe, Loader2, Lock, Plus, Trash2, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { desktopApi } from "../lib/api.ts";

const ACCESS_TIER_OPTIONS: ReadonlyArray<{
  value: CanonicalFileAccessLevel;
  label: string;
  desc: string;
}> = [
  { value: "viewer", label: "查看者", desc: "仅可查看与使用" },
  { value: "maintainer", label: "维护者", desc: "可编辑内容、代码与配置" },
  { value: "admin", label: "管理员", desc: "可编辑并管理协作者权限" },
];

function parseAccessTier(raw: string): CanonicalFileAccessLevel {
  if (raw === "admin") return "admin";
  if (raw === "maintainer" || raw === "write") return "maintainer";
  return "viewer";
}

function normalizeGrants(grants: FileAccessGrant[]): FileAccessGrant[] {
  return grants.map((g) => ({
    ...g,
    access: normalizeFileAccessLevel(g.access),
  }));
}

export interface ShareAccessModalProps {
  open: boolean;
  resourceKind: "doc" | "mini_app";
  resourceId: string;
  resourceTitle: string;
  visibility: "private" | "shared";
  accessGrants: FileAccessGrant[];
  friends: Friend[];
  projects: Project[];
  ownerId?: string;
  ownerName?: string | null;
  sharedByName?: string | null;
  isOwner?: boolean;
  onTransferOwner?: (newOwnerFriendId: string) => Promise<void> | void;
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
  ownerId,
  ownerName,
  sharedByName,
  isOwner,
  onTransferOwner,
  onClose,
  onSaved,
}: ShareAccessModalProps) {
  const [localVisibility, setLocalVisibility] = useState<"private" | "shared">(visibility);
  const [localGrants, setLocalGrants] = useState<FileAccessGrant[]>(() => normalizeGrants(accessGrants));
  const [selectedTarget, setSelectedTarget] = useState("");
  const [selectedAccess, setSelectedAccess] = useState<CanonicalFileAccessLevel>("viewer");
  const [saving, setSaving] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [confirmTransferGrantId, setConfirmTransferGrantId] = useState<string | null>(null);
  const [transferredOwnerName, setTransferredOwnerName] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setLocalVisibility(visibility);
      setLocalGrants(normalizeGrants(accessGrants));
      setConfirmTransferGrantId(null);
      setTransferredOwnerName(null);
      setNotice(null);
      setError(null);
    }
  }, [open, visibility, accessGrants]);

  const effectiveIsOwner = transferredOwnerName ? false : isOwner !== false;
  const effectiveOwnerName = transferredOwnerName ?? (ownerName?.trim() || "我");
  const isBusy = saving || transferring;

  const targetOptions = useMemo(() => {
    const existingKeys = new Set(localGrants.map((g) => `${g.targetKind}:${g.targetId}`));
    const opts: Array<{ value: string; kind: "friend" | "project"; id: string; name: string; label: string }> = [];
    for (const f of friends) {
      if (f.removedByPeer) continue;
      if (ownerId && f.id === ownerId) continue;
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
  }, [friends, projects, localGrants, ownerId]);

  useEffect(() => {
    if (!selectedTarget || !targetOptions.some((o) => o.value === selectedTarget)) {
      setSelectedTarget(targetOptions[0]?.value ?? "");
    }
  }, [targetOptions, selectedTarget]);

  const persistShare = async (
    nextVisibility: "private" | "shared",
    nextGrants: FileAccessGrant[],
  ) => {
    const normalized = normalizeGrants(nextGrants);
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res =
        resourceKind === "doc"
          ? await desktopApi.shareDoc(resourceId, {
              visibility: nextVisibility,
              accessGrants: normalized,
            })
          : await desktopApi.shareMiniApp(resourceId, {
              visibility: nextVisibility,
              accessGrants: normalized,
            });
      if (!res.ok) {
        setError(res.error ?? "更新共享权限失败，请重试");
        return false;
      }
      await onSaved?.({ visibility: nextVisibility, accessGrants: normalized });
      return true;
    } catch {
      setError("无法连接本机服务，请重试");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleToggleVisibility = async (nextVis: "private" | "shared") => {
    if (nextVis === localVisibility || isBusy) return;
    const prev = localVisibility;
    setLocalVisibility(nextVis);
    const ok = await persistShare(nextVis, localGrants);
    if (!ok) setLocalVisibility(prev);
  };

  const handleAddGrant = async () => {
    if (!selectedTarget || isBusy) return;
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

  const handleChangeGrantAccess = async (grantId: string, nextAccess: CanonicalFileAccessLevel) => {
    if (isBusy) return;
    const prev = localGrants;
    const nextGrants = localGrants.map((g) => (g.id === grantId ? { ...g, access: nextAccess } : g));
    setLocalGrants(nextGrants);
    const ok = await persistShare(localVisibility, nextGrants);
    if (!ok) setLocalGrants(prev);
  };

  const handleRemoveGrant = async (grantId: string) => {
    if (isBusy) return;
    const prevGrants = localGrants;
    const prevVis = localVisibility;
    const nextGrants = localGrants.filter((g) => g.id !== grantId);
    const nextVis: "private" | "shared" = nextGrants.length === 0 ? "private" : localVisibility;
    if (confirmTransferGrantId === grantId) setConfirmTransferGrantId(null);
    setLocalGrants(nextGrants);
    setLocalVisibility(nextVis);
    const ok = await persistShare(nextVis, nextGrants);
    if (!ok) {
      setLocalGrants(prevGrants);
      setLocalVisibility(prevVis);
    }
  };

  const handleConfirmTransferOwner = async (grant: FileAccessGrant) => {
    if (isBusy || grant.targetKind !== "friend") return;
    setTransferring(true);
    setError(null);
    setNotice(null);
    try {
      const res =
        resourceKind === "doc"
          ? await desktopApi.transferDocOwner(resourceId, grant.targetId)
          : await desktopApi.transferMiniAppOwner(resourceId, grant.targetId);
      if (!res.ok) {
        setError(res.error ?? "移交主人失败，请重试");
        return;
      }
      setConfirmTransferGrantId(null);
      setTransferredOwnerName(grant.targetName);
      setLocalGrants((prev) => prev.filter((g) => g.id !== grant.id));
      setNotice(`已将主人移交给 ${grant.targetName}，你仍保留维护者权限`);
      await onTransferOwner?.(grant.targetId);
    } catch {
      setError("无法连接本机服务，请重试");
    } finally {
      setTransferring(false);
    }
  };

  const friendMap = useMemo(() => new Map(friends.map((f) => [f.id, f])), [friends]);
  const selectedTierMeta =
    ACCESS_TIER_OPTIONS.find((t) => t.value === selectedAccess) ?? ACCESS_TIER_OPTIONS[0]!;

  return (
    <Modal
      open={open}
      onClose={() => !isBusy && onClose()}
      title={`分享与权限 · ${resourceTitle}`}
      subtitle={
        resourceKind === "doc"
          ? "默认仅自己可见；主动添加协作者或团队后即可按角色点对点共享"
          : "默认仅本机自己可见；主动共享给好友或团队后支持按角色协同使用"
      }
    >
      <div className="flex flex-col gap-4 pt-1">
        {/* Flat Owner & Source Summary Row (NO gray card clutter) */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 pb-3"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="inline-flex items-center gap-1.5 text-[12.5px] text-[var(--ink-primary)]">
            <Crown size={13.5} className="shrink-0 text-[var(--ink-secondary)]" />
            <span className="text-[var(--ink-tertiary)]">主人：</span>
            <span className="font-medium">{effectiveOwnerName}</span>
          </div>
          {sharedByName ? (
            <span className="text-[11.5px] text-[var(--ink-tertiary)]">
              由 {sharedByName} 共享给你
            </span>
          ) : null}
        </div>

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
            disabled={isBusy}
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
            disabled={isBusy}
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
            <>
              <div className="flex items-center gap-1.5">
                <select
                  aria-label="选择好友或团队"
                  value={selectedTarget}
                  disabled={isBusy}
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
                  aria-label="选择协作者角色"
                  value={selectedAccess}
                  disabled={isBusy}
                  onChange={(e) => setSelectedAccess(parseAccessTier(e.target.value))}
                  className="h-9 w-[104px] shrink-0 rounded-[9px] px-2 text-[12.5px] text-[var(--ink-primary)] outline-none cursor-pointer"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  {ACCESS_TIER_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>

                <Button
                  size="sm"
                  variant="primary"
                  disabled={isBusy || !selectedTarget}
                  onClick={() => void handleAddGrant()}
                >
                  {saving ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13.5} />}
                  <span>邀请</span>
                </Button>
              </div>
              <div className="px-0.5 text-[11px] text-[var(--ink-muted)]">
                {selectedTierMeta.label}：{selectedTierMeta.desc}
              </div>
            </>
          ) : (
            <div className="py-1.5 text-[12px] text-[var(--ink-tertiary)]">
              所有好友和项目团队均已在下方授权列表中，或尚未添加好友/团队。
            </div>
          )}
        </div>

        {/* Current Access Grants List (Flat hairline rows, NO gray card clutter) */}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
              已授权协作者
            </span>
            {isBusy ? (
              <span className="inline-flex items-center gap-1 text-[11px] text-[var(--ink-muted)]">
                <Loader2 size={11} className="animate-spin" /> 同步中…
              </span>
            ) : null}
          </div>

          {localGrants.length === 0 ? (
            <div
              className="flex flex-col items-center gap-1 py-6 text-center text-[12px] text-[var(--ink-tertiary)]"
              style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
            >
              <Lock size={15} className="text-[var(--ink-muted)]" />
              <span>当前未共享给任何好友或团队</span>
            </div>
          ) : (
            <div
              className="flex max-h-[260px] flex-col divide-y overflow-y-auto"
              style={{
                borderTop: "0.5px solid var(--edge-hairline)",
                borderBottom: "0.5px solid var(--edge-hairline)",
                borderColor: "var(--edge-hairline)",
              }}
            >
              {localGrants.map((grant) => {
                const friend = grant.targetKind === "friend" ? friendMap.get(grant.targetId) : null;
                const normalizedAccess = normalizeFileAccessLevel(grant.access);
                const tierMeta =
                  ACCESS_TIER_OPTIONS.find((t) => t.value === normalizedAccess) ??
                  ACCESS_TIER_OPTIONS[0]!;
                const isConfirmingTransfer = confirmTransferGrantId === grant.id;
                const canTransferToRow = effectiveIsOwner && grant.targetKind === "friend";

                return (
                  <div
                    key={grant.id}
                    className="flex flex-col gap-2 py-2.5"
                    style={{ borderColor: "var(--edge-hairline)" }}
                  >
                    <div className="flex items-center justify-between gap-2">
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
                              background: "var(--bg-subtle)",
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
                          <div className="truncate text-[11px] text-[var(--ink-muted)]">
                            {grant.targetKind === "friend" ? "好友" : "团队 / 项目"} · {tierMeta.desc}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <select
                          aria-label={`${grant.targetName} 的角色`}
                          value={normalizedAccess}
                          disabled={isBusy}
                          onChange={(e) =>
                            void handleChangeGrantAccess(grant.id, parseAccessTier(e.target.value))
                          }
                          className="h-7 rounded-[7px] px-2 text-[11.5px] text-[var(--ink-primary)] outline-none cursor-pointer"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          {ACCESS_TIER_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>

                        {canTransferToRow ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              setConfirmTransferGrantId((prev) =>
                                prev === grant.id ? null : grant.id,
                              )
                            }
                            className={cn(
                              "inline-flex h-7 items-center gap-1 rounded-[7px] border-0 bg-transparent px-2 text-[11px] transition-colors cursor-pointer outline-none",
                              isConfirmingTransfer
                                ? "bg-[var(--bg-hover)] font-medium text-[var(--ink-primary)]"
                                : "text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
                            )}
                            title={`将主人移交给 ${grant.targetName}`}
                          >
                            <ArrowRightLeft size={11} />
                            <span>移交主人</span>
                          </button>
                        ) : null}

                        <button
                          type="button"
                          title="移除授权"
                          disabled={isBusy}
                          onClick={() => void handleRemoveGrant(grant.id)}
                          className="tp-icon-btn hover:text-red-500"
                          style={{ width: 26, height: 26 }}
                        >
                          <Trash2 size={12.5} />
                        </button>
                      </div>
                    </div>

                    {isConfirmingTransfer ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 pl-[36px] text-[11.5px]">
                        <span className="text-[var(--ink-secondary)]">
                          确认移交主人给 <span className="font-medium text-[var(--ink-primary)]">{grant.targetName}</span>？移交后你仍保留维护者权限
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmTransferGrantId(null)}
                            className="h-6 rounded-[6px] border-0 bg-transparent px-2 text-[11px] text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer outline-none"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleConfirmTransferOwner(grant)}
                            className="tp-press inline-flex h-6 items-center gap-1 rounded-[6px] border-0 bg-[var(--ink-primary)] px-2.5 text-[11px] font-medium text-[var(--bg-canvas)] hover:opacity-90 disabled:opacity-50 cursor-pointer outline-none"
                          >
                            {transferring ? <Loader2 size={11} className="animate-spin" /> : null}
                            <span>确认移交</span>
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {notice ? (
          <div className="text-[12px] text-[var(--ink-secondary)]">{notice}</div>
        ) : null}

        {error ? <div className="text-[12px] text-red-500">{error}</div> : null}

        <div className="flex items-center justify-end">
          <Button size="sm" variant="secondary" onClick={onClose} disabled={isBusy}>
            完成
          </Button>
        </div>
      </div>
    </Modal>
  );
}
