import React, { useMemo, useState } from "react";
import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  Bot,
  DocItem,
  LocalFileNode,
  NeedsYouItem,
} from "@3pace/shared";
import { BotAvatar, Switch } from "@3pace/ui";
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderGit2,
  KeyRound,
  Layers,
  Play,
  Terminal,
  X,
} from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { flattenLocalTree, formatShortTime } from "../format.ts";
import { MobileRootHeader, type CapsuleOption } from "../MobileHeader.tsx";
import { NeedsYouSheet } from "../screens/NeedsYouSheet.tsx";

export interface HubTabProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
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
  onOpenThread?: (threadId: string) => void;
  onOpenMe?: () => void;
}

type HubFilter = "all" | "doc" | "sheet" | "code" | "routines";

export function HubTab({
  snapshot,
  api,
  routineEnabledOverrides,
  routineLastRunOverrides,
  miniAppSignedInOverrides,
  cardStatusOverrides,
  onToggleRoutineLocal,
  onMarkRoutineRanLocal,
  onToggleMiniAppSignedInLocal,
  onResolveCardLocal,
  onOpenDoc,
  onOpenLocalFile,
  onOpenMiniApp,
  onOpenThread,
  onOpenMe,
}: HubTabProps) {
  const [filter, setFilter] = useState<HubFilter>("all");
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [runningRoutineId, setRunningRoutineId] = useState<string | null>(null);
  const [needsYouOpen, setNeedsYouOpen] = useState(false);
  const [liveSheetOpen, setLiveSheetOpen] = useState(false);
  const [expandedFolderId, setExpandedFolderId] = useState<string | null>(null);
  const [treesByFolder, setTreesByFolder] = useState<Record<string, LocalFileNode[]>>({});

  const botMap = useMemo(() => new Map<string, Bot>(snapshot.bots.map((b) => [b.id, b])), [snapshot.bots]);
  const projectMap = useMemo(() => new Map(snapshot.projects.map((p) => [p.id, p.name])), [snapshot.projects]);

  const capsuleOptions = useMemo<CapsuleOption[]>(
    () => [
      { value: "all", label: "全部项目" },
      ...snapshot.projects.map((p) => ({ value: p.id, label: p.name })),
    ],
    [snapshot.projects],
  );
  const activeProjectLabel =
    projectFilter === "all" ? "全部项目" : (projectMap.get(projectFilter) ?? "全部项目");

  const loginCards = useMemo(() => {
    const cards: ActionCardPayload[] = [];
    for (const msgs of Object.values(snapshot.messagesByThread)) {
      for (const m of msgs) {
        if (m.actionCard && m.actionCard.kind === "login_required") {
          const st = cardStatusOverrides[m.actionCard.id] ?? m.actionCard.status;
          if (st === "pending") cards.push({ ...m.actionCard, status: st });
        }
      }
    }
    return cards;
  }, [snapshot.messagesByThread, cardStatusOverrides]);

  const pairedMac = snapshot.me.pairedDevices.find((d) => d.platform === "mac");
  const macName = pairedMac?.name ?? snapshot.bots[0]?.ownerDeviceName ?? "Mac Host";

  const scopedDocs = useMemo(() => {
    return snapshot.docs.filter((d) => (projectFilter === "all" ? true : d.projectId === projectFilter));
  }, [snapshot.docs, projectFilter]);

  const scopedFolders = useMemo(() => {
    return snapshot.mountedFolders.filter((f) =>
      projectFilter === "all" ? true : f.projectId === projectFilter,
    );
  }, [snapshot.mountedFolders, projectFilter]);

  const scopedRoutines = useMemo(() => {
    return snapshot.routines.filter((r) => (projectFilter === "all" ? true : r.projectId === projectFilter));
  }, [snapshot.routines, projectFilter]);

  const docsList = scopedDocs.filter((d) => d.kind !== "sheet" && d.kind !== "code");
  const sheetsList = scopedDocs.filter((d) => d.kind === "sheet");
  const codeDocsList = scopedDocs.filter((d) => d.kind === "code");

  const repoQuickFiles = useMemo(
    () => [
      ...snapshot.reviewDiffs
        .filter((d) => Boolean(d.localFilePath))
        .map((d) => ({
          path: d.localFilePath!,
          title: d.targetTitle,
          badge: `+${d.additions}/-${d.deletions}`,
        })),
      ...snapshot.artifacts
        .filter((a) => Boolean(a.localFilePath))
        .map((a) => ({
          path: a.localFilePath!,
          title: a.title,
          badge: a.kind.toUpperCase(),
        })),
    ],
    [snapshot.reviewDiffs, snapshot.artifacts],
  );

  const toggleFolder = async (folderId: string) => {
    if (expandedFolderId === folderId) {
      setExpandedFolderId(null);
      return;
    }
    setExpandedFolderId(folderId);
    if (!treesByFolder[folderId]) {
      const tree = await api.fetchMountedTree(folderId);
      setTreesByFolder((prev) => ({ ...prev, [folderId]: tree }));
    }
  };

  const handleRunRoutine = async (routineId: string) => {
    setRunningRoutineId(routineId);
    onMarkRoutineRanLocal(routineId);
    await api.runRoutine(routineId);
    setTimeout(() => setRunningRoutineId((cur) => (cur === routineId ? null : cur)), 900);
  };

  const handleToggleRoutine = async (routineId: string, next: boolean) => {
    onToggleRoutineLocal(routineId, next);
    await api.toggleRoutine(routineId, next);
  };

  const handleQuickResolveNeedsYou = async (
    item: NeedsYouItem,
    decision: Exclude<ActionCardPayload["status"], "pending">,
  ) => {
    if (item.actionCardId) {
      onResolveCardLocal(item.actionCardId, decision);
      await api.resolveActionCard(item.actionCardId, decision);
    } else if (item.routineId) {
      await api.runRoutine(item.routineId);
    }
  };

  const renderDocIcon = (doc: DocItem) => {
    if (doc.kind === "sheet") return <FileSpreadsheet size={17} strokeWidth={1.75} />;
    if (doc.kind === "code") return <FileCode2 size={17} strokeWidth={1.75} />;
    if (doc.kind === "board" || doc.kind === "slide") return <Layers size={17} strokeWidth={1.75} />;
    return <FileText size={17} strokeWidth={1.75} />;
  };

  const docsAndCodeCount = snapshot.docs.length + snapshot.mountedFolders.length;
  const busyBotsCount = snapshot.bots.filter((b) => b.busy).length;
  const liveCount = snapshot.processes.length + loginCards.length;

  const filterPills: Array<{ id: HubFilter; label: string }> = [
    { id: "all", label: "全部" },
    { id: "doc", label: "文档" },
    { id: "sheet", label: "表格" },
    { id: "code", label: "代码" },
    { id: "routines", label: "定时任务" },
  ];

  const showDocs = filter === "all" || filter === "doc";
  const showSheets = filter === "all" || filter === "sheet";
  const showCode = filter === "all" || filter === "code";
  const showRoutines = filter === "all" || filter === "routines";

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, background: "var(--m-canvas)" }}>
      <MobileRootHeader
        title="工作台"
        userName={snapshot.me.name}
        p2pOnline={snapshot.me.p2pOnline}
        capsuleLabel={activeProjectLabel}
        capsuleOptions={capsuleOptions}
        capsuleValue={projectFilter}
        onSelectCapsule={setProjectFilter}
        onPressAvatar={onOpenMe}
      />

      <div className="tp-scroll-y" style={{ paddingBottom: 20 }}>
        {/* 1. Deep Charcoal/Black #111317 Rounded-[22px] Hero Card */}
        <div style={{ padding: "4px 16px 0" }}>
          <div
            style={{
              borderRadius: 22,
              background: "var(--m-hero-bg)",
              color: "var(--m-hero-ink)",
              padding: "18px 18px 16px",
              boxShadow: "0 12px 30px rgba(11, 13, 14, 0.14)",
              display: "flex",
              flexDirection: "column",
              gap: 14,
            }}
          >
            {/* Eyebrow + Live P2P Status Pill */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontSize: 12, color: "rgba(255, 255, 255, 0.64)", fontWeight: 500 }}>
                宿主机 · {macName}
              </span>
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  height: 23,
                  padding: "0 9px",
                  borderRadius: 999,
                  background: "rgba(255, 255, 255, 0.12)",
                  color: "#FFFFFF",
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                <span
                  style={{
                    width: 5.5,
                    height: 5.5,
                    borderRadius: 999,
                    background: snapshot.me.p2pOnline ? "#FFFFFF" : "rgba(255,255,255,0.4)",
                  }}
                />
                <span>{snapshot.me.p2pOnline ? "Iroh P2P 直连" : "离线缓存"}</span>
              </span>
            </div>

            {/* Hero Big Metric + 3 Live Counters */}
            <div>
              <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                <span
                  className="tp-tabular"
                  style={{ fontSize: 32, fontWeight: 750, letterSpacing: "-0.03em", lineHeight: 1.05 }}
                >
                  {snapshot.needsYou.length > 0 ? snapshot.needsYou.length : snapshot.bots.length}
                </span>
                <span style={{ fontSize: 13.5, color: "rgba(255, 255, 255, 0.72)", fontWeight: 550 }}>
                  {snapshot.needsYou.length > 0 ? "项待你处理拍板" : "位 AI 成员在线待命"}
                </span>
              </div>

              <div
                className="tp-tabular"
                style={{
                  display: "flex",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 8,
                  marginTop: 7,
                  fontSize: 12.5,
                  color: "rgba(255, 255, 255, 0.78)",
                }}
              >
                <span>
                  待你处理 <strong style={{ color: "#FFFFFF" }}>{snapshot.needsYou.length}</strong>
                </span>
                <span style={{ opacity: 0.4 }}>·</span>
                <span>
                  在线 Bot <strong style={{ color: "#FFFFFF" }}>{snapshot.bots.length}</strong>
                  {busyBotsCount > 0 ? ` (${busyBotsCount} 忙)` : ""}
                </span>
                <span style={{ opacity: 0.4 }}>·</span>
                <span>
                  文档与代码 <strong style={{ color: "#FFFFFF" }}>{docsAndCodeCount}</strong>
                </span>
              </div>
            </div>

            {/* Hero Action Pills */}
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <button
                type="button"
                onClick={() => setNeedsYouOpen(true)}
                className="tp-tap"
                style={{
                  height: 34,
                  minHeight: 34,
                  padding: "0 14px",
                  borderRadius: 11,
                  border: "none",
                  background: "#FFFFFF",
                  color: "#0B0D0E",
                  fontSize: 12.5,
                  fontWeight: 650,
                }}
              >
                {snapshot.needsYou.length > 0 ? `立即拍板 (${snapshot.needsYou.length})` : "查看待办记录"}
              </button>

              <button
                type="button"
                onClick={() => setLiveSheetOpen(true)}
                className="tp-tap"
                style={{
                  height: 34,
                  minHeight: 34,
                  padding: "0 13px",
                  borderRadius: 11,
                  border: "1px solid rgba(255, 255, 255, 0.16)",
                  background: "rgba(255, 255, 255, 0.08)",
                  color: "#FFFFFF",
                  fontSize: 12.5,
                  fontWeight: 550,
                }}
              >
                现场进程 {liveCount > 0 ? `· ${liveCount}` : ""}
              </button>
            </div>

            {/* Subtle Monochrome Rhythm Bars */}
            <div
              style={{
                paddingTop: 11,
                borderTop: "1px solid rgba(255, 255, 255, 0.08)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "rgba(255,255,255,0.5)" }}>
                <span>本地协作活跃度 · 定时任务 {snapshot.routines.length} 个</span>
                <span>Asia/Singapore</span>
              </div>
              <div style={{ display: "flex", alignItems: "flex-end", gap: 4, height: 22 }}>
                {[36, 62, 28, 48, 82, 40, 24, 68, 52, 90, 44, 32, 74, 58, 86, 64].map((h, idx) => (
                  <span
                    key={idx}
                    style={{
                      flex: 1,
                      height: `${h}%`,
                      borderRadius: 2,
                      background: idx >= 13 ? "rgba(255, 255, 255, 0.78)" : "rgba(255, 255, 255, 0.2)",
                    }}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* 2. Horizontal Scrollable Light Cards for Mini-Apps */}
        {snapshot.miniApps.length > 0 && (
          <div style={{ marginTop: 14 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "0 16px 8px",
              }}
            >
              <span style={{ fontSize: 12.5, fontWeight: 650, color: "var(--m-ink-3)" }}>
                受控小应用 · Mini Apps
              </span>
              <span style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>{snapshot.miniApps.length} 个已接入</span>
            </div>

            <div
              className="tp-no-scrollbar"
              style={{
                display: "flex",
                gap: 10,
                overflowX: "auto",
                padding: "2px 16px 8px",
              }}
            >
              {snapshot.miniApps.map((app) => {
                const signedIn = miniAppSignedInOverrides[app.id] ?? app.sessionSignedIn;
                return (
                  <button
                    key={app.id}
                    type="button"
                    onClick={() => onOpenMiniApp(app.id)}
                    className="tp-light-card"
                    style={{
                      minWidth: 158,
                      maxWidth: 174,
                      padding: "13px 14px",
                      textAlign: "left",
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: "space-between",
                      gap: 10,
                      cursor: "pointer",
                      flexShrink: 0,
                      color: "var(--m-ink)",
                    }}
                  >
                    <div>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <span
                          style={{
                            fontSize: 13.5,
                            fontWeight: 700,
                            letterSpacing: "-0.01em",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {app.name}
                        </span>
                        <ArrowUpRight size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                      </div>
                      <div
                        style={{
                          fontSize: 11.5,
                          color: "var(--m-ink-3)",
                          lineHeight: 1.45,
                          marginTop: 5,
                          display: "-webkit-box",
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: "vertical",
                          overflow: "hidden",
                        }}
                      >
                        {app.description}
                      </div>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <span
                        style={{
                          fontSize: 10.5,
                          fontWeight: 600,
                          padding: "2px 7px",
                          borderRadius: 999,
                          background: signedIn ? "var(--m-subtle)" : "var(--m-capsule-bg)",
                          color: signedIn ? "var(--m-ink-2)" : "var(--m-capsule-ink)",
                        }}
                      >
                        {signedIn ? "会话就绪" : "待验证"}
                      </span>
                      <span style={{ fontSize: 10.5, color: "var(--m-ink-3)" }}>
                        {app.kind === "html" ? "HTML" : "Web"}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 3. Capsule Filter Strip (全部 · 文档 · 表格 · 代码 · 定时任务) */}
        <div
          className="tp-no-scrollbar"
          style={{
            padding: "10px 16px 8px",
            overflowX: "auto",
            display: "flex",
            alignItems: "center",
          }}
        >
          <div className="tp-capsule-strip">
            {filterPills.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setFilter(p.id)}
                className={`tp-capsule-pill ${filter === p.id ? "is-active" : ""}`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {/* 4. Crisp Hairline List on Pure #FFFFFF Canvas */}
        <div className="tp-hairline-t">
          {/* Docs */}
          {showDocs &&
            docsList.map((doc) => {
              const projName = doc.projectId ? projectMap.get(doc.projectId) : null;
              return (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() => onOpenDoc(doc.id)}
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
                  <span
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 11,
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    {renderDocIcon(doc)}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span
                        style={{
                          fontSize: 14.5,
                          fontWeight: 600,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {doc.title}
                      </span>
                      {projName && (
                        <span
                          style={{
                            fontSize: 10.5,
                            padding: "1px 6px",
                            borderRadius: 999,
                            background: "var(--m-subtle)",
                            color: "var(--m-ink-2)",
                            flexShrink: 0,
                          }}
                        >
                          {projName}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--m-ink-3)", marginTop: 2 }}>
                      {doc.kind.toUpperCase()} · {doc.visibility === "shared" ? "已共享" : "私密"} ·{" "}
                      {formatShortTime(doc.updatedAt)}
                    </div>
                  </div>
                  <ChevronRight size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                </button>
              );
            })}

          {/* Sheets */}
          {showSheets &&
            sheetsList.map((sheet) => {
              const projName = sheet.projectId ? projectMap.get(sheet.projectId) : null;
              return (
                <button
                  key={sheet.id}
                  type="button"
                  onClick={() => onOpenDoc(sheet.id)}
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
                  <span
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 11,
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <FileSpreadsheet size={17} strokeWidth={1.75} />
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span
                        style={{
                          fontSize: 14.5,
                          fontWeight: 600,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {sheet.title}
                      </span>
                      <span
                        style={{
                          fontSize: 10.5,
                          padding: "1px 6px",
                          borderRadius: 999,
                          background: "var(--m-subtle)",
                          color: "var(--m-ink-2)",
                          flexShrink: 0,
                        }}
                      >
                        表格
                      </span>
                      {projName && (
                        <span
                          style={{
                            fontSize: 10.5,
                            padding: "1px 6px",
                            borderRadius: 999,
                            background: "var(--m-subtle)",
                            color: "var(--m-ink-2)",
                            flexShrink: 0,
                          }}
                        >
                          {projName}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--m-ink-3)", marginTop: 2 }}>
                      首列冻结 · 支持公式计算 · {formatShortTime(sheet.updatedAt)}
                    </div>
                  </div>
                  <ChevronRight size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                </button>
              );
            })}

          {/* Code Docs & Mounted Folders & Repo Quick Diffs */}
          {showCode && (
            <>
              {codeDocsList.map((cd) => (
                <button
                  key={cd.id}
                  type="button"
                  onClick={() => onOpenDoc(cd.id)}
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
                  <span
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 11,
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <FileCode2 size={17} strokeWidth={1.75} />
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14.5, fontWeight: 600 }}>{cd.title}</div>
                    <div style={{ fontSize: 12, color: "var(--m-ink-3)", marginTop: 2 }}>
                      代码片段 · {formatShortTime(cd.updatedAt)}
                    </div>
                  </div>
                  <ChevronRight size={15} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                </button>
              ))}

              {scopedFolders.map((folder) => {
                const expanded = expandedFolderId === folder.id;
                const flatNodes = flattenLocalTree(treesByFolder[folder.id] ?? []).slice(0, 28);
                return (
                  <div key={folder.id} className="tp-hairline-b">
                    <button
                      type="button"
                      onClick={() => void toggleFolder(folder.id)}
                      style={{
                        width: "100%",
                        padding: "12px 16px",
                        border: "none",
                        background: "var(--m-canvas)",
                        color: "var(--m-ink)",
                        display: "flex",
                        alignItems: "center",
                        gap: 12,
                        textAlign: "left",
                        cursor: "pointer",
                      }}
                    >
                      <span
                        style={{
                          width: 36,
                          height: 36,
                          borderRadius: 11,
                          background: "var(--m-subtle)",
                          color: "var(--m-ink)",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                        }}
                      >
                        <FolderGit2 size={17} strokeWidth={1.75} />
                      </span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 14.5, fontWeight: 600 }}>{folder.name}</div>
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
                          {folder.rootPath}
                        </div>
                      </div>
                      <span
                        style={{
                          fontSize: 11.5,
                          fontWeight: 550,
                          padding: "3px 9px",
                          borderRadius: 999,
                          background: "var(--m-subtle)",
                          color: "var(--m-ink)",
                        }}
                      >
                        {expanded ? "收起" : "浏览"}
                      </span>
                    </button>

                    {expanded && (
                      <div style={{ background: "var(--m-card-soft)", padding: "6px 12px 10px" }}>
                        {flatNodes.filter((n) => n.node.kind === "file").length > 0 ? (
                          flatNodes
                            .filter((item) => item.node.kind === "file")
                            .map(({ node, depth }) => (
                              <button
                                key={node.absolutePath}
                                type="button"
                                onClick={() => onOpenLocalFile(node.absolutePath, node.name, folder.id)}
                                style={{
                                  width: "100%",
                                  padding: `7px 8px 7px ${8 + depth * 12}px`,
                                  border: "none",
                                  background: "transparent",
                                  color: "var(--m-ink)",
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  fontSize: 12.5,
                                  fontFamily: "var(--font-mono)",
                                  cursor: "pointer",
                                }}
                              >
                                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {node.relativePath}
                                </span>
                                {node.gitStatus && (
                                  <span style={{ fontSize: 10.5, color: "var(--m-ink-3)" }}>{node.gitStatus}</span>
                                )}
                              </button>
                            ))
                        ) : (
                          <div style={{ padding: "6px 8px", fontSize: 12, color: "var(--m-ink-3)" }}>
                            代码库已挂载，可在下方点击活跃变更审阅 Diff。
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {repoQuickFiles.map((rf, idx) => (
                <button
                  key={`${rf.path}-${idx}`}
                  type="button"
                  onClick={() => onOpenLocalFile(rf.path, rf.title)}
                  className="tp-hairline-b"
                  style={{
                    width: "100%",
                    padding: "11px 16px",
                    borderLeft: "none",
                    borderRight: "none",
                    borderTop: "none",
                    background: "var(--m-canvas)",
                    color: "var(--m-ink)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    textAlign: "left",
                    cursor: "pointer",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
                    <span
                      style={{
                        width: 36,
                        height: 36,
                        borderRadius: 11,
                        background: "var(--m-subtle)",
                        color: "var(--m-ink)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      <FileCode2 size={16} strokeWidth={1.75} />
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 14, fontWeight: 600 }}>{rf.title}</div>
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
                        {rf.path}
                      </div>
                    </div>
                  </div>
                  <span
                    className="tp-tabular"
                    style={{
                      fontSize: 11,
                      fontFamily: "var(--font-mono)",
                      fontWeight: 600,
                      padding: "2px 8px",
                      borderRadius: 999,
                      background: "var(--m-subtle)",
                      color: "var(--m-ink)",
                      flexShrink: 0,
                    }}
                  >
                    {rf.badge}
                  </span>
                </button>
              ))}
            </>
          )}

          {/* Routines (定时任务) */}
          {showRoutines &&
            scopedRoutines.map((rt) => {
              const bot = botMap.get(rt.botId);
              const enabled = routineEnabledOverrides[rt.id] ?? rt.enabled;
              const lastRun = routineLastRunOverrides[rt.id] ?? rt.lastRunAt;
              return (
                <div
                  key={rt.id}
                  className="tp-hairline-b"
                  style={{
                    padding: "13px 16px",
                    background: "var(--m-canvas)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                      <BotAvatar bot={bot} size={30} />
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: 14.5,
                            fontWeight: 650,
                            color: "var(--m-ink)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {rt.name}
                        </div>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 5,
                            fontSize: 11.5,
                            color: "var(--m-ink-3)",
                            marginTop: 2,
                          }}
                        >
                          <Clock size={11.5} />
                          <span>{rt.scheduleLabel}</span>
                          {lastRun ? <span>· 上次 {formatShortTime(lastRun)}</span> : null}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                      <button
                        type="button"
                        disabled={runningRoutineId === rt.id}
                        onClick={() => void handleRunRoutine(rt.id)}
                        className="tp-tap"
                        style={{
                          height: 28,
                          minHeight: 28,
                          padding: "0 10px",
                          borderRadius: 999,
                          border: "1px solid var(--m-border)",
                          background: "var(--m-surface)",
                          color: "var(--m-ink)",
                          fontSize: 11.5,
                          fontWeight: 600,
                          gap: 4,
                        }}
                      >
                        <Play size={10.5} />
                        <span>{runningRoutineId === rt.id ? "运行中" : "运行"}</span>
                      </button>
                      <Switch
                        checked={enabled}
                        onChange={(next) => void handleToggleRoutine(rt.id, next)}
                        label={rt.name}
                      />
                    </div>
                  </div>
                  {rt.lastSummary && (
                    <div style={{ fontSize: 12.5, color: "var(--m-ink-2)", paddingLeft: 40 }}>{rt.lastSummary}</div>
                  )}
                </div>
              );
            })}
        </div>
      </div>

      {/* Needs You Sheet */}
      {needsYouOpen && (
        <NeedsYouSheet
          items={snapshot.needsYou}
          onClose={() => setNeedsYouOpen(false)}
          onResolve={(item, dec) => void handleQuickResolveNeedsYou(item, dec)}
          onOpenThread={(tid) => {
            setNeedsYouOpen(false);
            onOpenThread?.(tid);
          }}
        />
      )}

      {/* Live Processes & Login Assist Sheet */}
      {liveSheetOpen && (
        <div className="tp-sheet-backdrop" onClick={() => setLiveSheetOpen(false)}>
          <div className="tp-sheet-panel tp-safe-bottom" onClick={(e) => e.stopPropagation()}>
            <div
              className="tp-hairline-b"
              style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px 12px" }}
            >
              <span style={{ fontSize: 16, fontWeight: 700 }}>现场进程与会话验证</span>
              <button
                type="button"
                className="tp-tap"
                onClick={() => setLiveSheetOpen(false)}
                style={{ border: "none", background: "transparent", color: "var(--m-ink-3)", minWidth: 32, minHeight: 32 }}
              >
                <X size={18} />
              </button>
            </div>

            <div className="tp-scroll-y" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
              {loginCards.map((card) => (
                <div key={card.id} className="tp-action-card">
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 700 }}>
                    <KeyRound size={13} />
                    <span>登录验证协助 · {card.targetName}</span>
                  </div>
                  <div style={{ fontSize: 13, color: "var(--m-ink-2)" }}>{card.actionSummary}</div>
                  <div>
                    <button
                      type="button"
                      onClick={() => {
                        onResolveCardLocal(card.id, "signed_in");
                        void api.resolveActionCard(card.id, "signed_in");
                      }}
                      className="tp-tap"
                      style={{
                        height: 32,
                        minHeight: 32,
                        padding: "0 14px",
                        borderRadius: 10,
                        border: "none",
                        background: "var(--m-capsule-bg)",
                        color: "var(--m-capsule-ink)",
                        fontSize: 12.5,
                        fontWeight: 600,
                        gap: 5,
                      }}
                    >
                      <CheckCircle2 size={13} />
                      <span>已登录，继续执行</span>
                    </button>
                  </div>
                </div>
              ))}

              {snapshot.miniApps
                .filter((a) => !(miniAppSignedInOverrides[a.id] ?? a.sessionSignedIn))
                .map((a) => (
                  <div
                    key={a.id}
                    className="tp-action-card"
                    style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
                  >
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 650 }}>{a.name} · 待登录会话</div>
                      <div style={{ fontSize: 12, color: "var(--m-ink-3)", marginTop: 2 }}>
                        标记完成后 AI 可持久化复用 Cookie
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onToggleMiniAppSignedInLocal(a.id, true);
                        void api.markMiniAppSignedIn(a.id, true);
                      }}
                      className="tp-tap"
                      style={{
                        height: 30,
                        minHeight: 30,
                        padding: "0 12px",
                        borderRadius: 999,
                        border: "1px solid var(--m-border)",
                        background: "var(--m-surface)",
                        color: "var(--m-ink)",
                        fontSize: 12,
                        fontWeight: 600,
                      }}
                    >
                      标记已登录
                    </button>
                  </div>
                ))}

              {snapshot.processes.length === 0 && loginCards.length === 0 && (
                <div style={{ padding: "24px 12px", textAlign: "center", fontSize: 13, color: "var(--m-ink-3)" }}>
                  当前无运行中的终端进程或待验证会话
                </div>
              )}

              {snapshot.processes.map((proc) => (
                <div key={proc.id} className="tp-action-card" style={{ padding: 0, overflow: "hidden", gap: 0 }}>
                  <div
                    className="tp-hairline-b"
                    style={{
                      padding: "10px 12px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                      <Terminal size={14} />
                      <span
                        style={{
                          fontSize: 13.5,
                          fontWeight: 650,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {proc.title}
                      </span>
                    </div>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        padding: "2px 8px",
                        borderRadius: 999,
                        background: "var(--m-subtle)",
                        color: "var(--m-ink)",
                      }}
                    >
                      {proc.status} {proc.port ? `:${proc.port}` : ""}
                    </span>
                  </div>
                  <div
                    style={{
                      padding: "6px 12px",
                      fontSize: 11,
                      fontFamily: "var(--font-mono)",
                      color: "var(--m-ink-3)",
                    }}
                  >
                    $ {proc.command}
                  </div>
                  <pre
                    style={{
                      margin: 0,
                      padding: "8px 12px 10px",
                      background: "var(--m-subtle)",
                      fontFamily: "var(--font-mono)",
                      fontSize: 11,
                      lineHeight: 1.45,
                      maxHeight: 140,
                      overflow: "auto",
                    }}
                  >
                    {proc.logs.slice(-10).join("\n") || "等待输出…"}
                  </pre>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
