import React, { useEffect, useRef, useState } from "react";
import type { DocItem, Friend, Project, ProjectContentPolicy, ReviewDiffItem } from "@3pace/shared";
import { ArrowLeft, Check, Lock, RotateCcw, Share2 } from "lucide-react";
import type { MobileApiClient } from "../api.ts";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";
import { computeSimpleDiff } from "../format.ts";
import { isDocReadOnly } from "../lib/docPermissions.ts";
import { MobileShareSheet } from "./MobileShareSheet.tsx";

export interface DocAndCodeViewerProps {
  doc?: DocItem;
  localFile?: { filePath: string; title: string; folderId?: string };
  projectPolicy?: ProjectContentPolicy;
  currentUserId?: string;
  currentNodeId?: string;
  userProjectIds?: string[];
  friends?: Friend[];
  projects?: Project[];
  matchingDiff?: ReviewDiffItem;
  api: MobileApiClient;
  docContentOverride?: string;
  onSaveDocLocal: (docId: string, content: string) => void;
  onRevertDiffLocal: (diffId: string, status: ReviewDiffItem["status"]) => void;
  onBack: () => void;
}

export function DocAndCodeViewer({
  doc,
  localFile,
  projectPolicy,
  currentUserId,
  currentNodeId,
  userProjectIds,
  friends = [],
  projects = [],
  matchingDiff,
  api,
  docContentOverride,
  onSaveDocLocal,
  onRevertDiffLocal,
  onBack,
}: DocAndCodeViewerProps) {
  const initialText = doc ? (docContentOverride ?? doc.content) : (matchingDiff?.afterText ?? "");
  const [mode, setMode] = useState<"read" | "edit" | "diff">(matchingDiff && !doc ? "diff" : "read");
  const [draft, setDraft] = useState(initialText);
  const [remoteCode, setRemoteCode] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [shareSheetOpen, setShareSheetOpen] = useState(false);

  const lastDocIdRef = useRef<string | undefined>(doc?.id);
  const lastSyncedRef = useRef<string>(initialText);
  const draftRef = useRef<string>(draft);
  draftRef.current = draft;

  const readOnly = doc
    ? isDocReadOnly({
        doc,
        projectPolicy,
        currentUserId,
        currentNodeId,
        userProjectIds,
      })
    : true;

  useEffect(() => {
    if (readOnly && mode === "edit") {
      setMode("read");
    }
  }, [readOnly, mode]);

  useEffect(() => {
    if (!doc) return;
    const incoming = docContentOverride ?? doc.content;
    if (lastDocIdRef.current !== doc.id) {
      lastDocIdRef.current = doc.id;
      lastSyncedRef.current = incoming;
      draftRef.current = incoming;
      setDraft(incoming);
      return;
    }
    // Preserve active local typing across background SSE snapshot refreshes
    if (draftRef.current === lastSyncedRef.current) {
      lastSyncedRef.current = incoming;
      if (draftRef.current !== incoming) {
        draftRef.current = incoming;
        setDraft(incoming);
      }
    }
  }, [doc?.id, doc?.content, docContentOverride]);

  useEffect(() => {
    let active = true;
    if (localFile) {
      void api.fetchLocalFileContent(localFile.filePath, localFile.folderId).then((res) => {
        if (active && res !== null) setRemoteCode(res);
      });
    }
    return () => {
      active = false;
    };
  }, [api, localFile]);

  const handleSave = async () => {
    if (!doc || readOnly) return;
    const savedDraft = draft;
    lastSyncedRef.current = savedDraft;
    onSaveDocLocal(doc.id, savedDraft);
    await api.updateDoc(doc.id, { content: savedDraft });
    setSaved(true);
    setTimeout(() => setSaved(false), 1400);
  };

  const handleDiffDecision = async (decision: "reverted" | "accepted") => {
    if (!matchingDiff) return;
    onRevertDiffLocal(matchingDiff.id, decision);
    await api.revertReviewDiff(matchingDiff.id, decision);
  };

  const title = doc?.title ?? localFile?.title ?? "文件预览";
  const effectiveCodeText =
    remoteCode ?? matchingDiff?.afterText ?? `// ${localFile?.filePath ?? ""}\n// 已通过本地挂载代码库读取`;
  const diffLines = matchingDiff ? computeSimpleDiff(matchingDiff.beforeText, matchingDiff.afterText) : [];

  return (
    <SwipeBackScreen onBack={onBack}>
      <div className="tp-safe-top tp-hairline-b" style={{ background: "var(--m-canvas)" }}>
        <div
          style={{
            height: 52,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 14px 0 8px",
            gap: 8,
          }}
        >
          <button
            type="button"
            onClick={onBack}
            className="tp-tap"
            style={{
              width: 34,
              minWidth: 34,
              height: 34,
              minHeight: 34,
              borderRadius: 10,
              border: "none",
              background: "transparent",
              color: "var(--m-ink)",
            }}
          >
            <ArrowLeft size={19} strokeWidth={2} />
          </button>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              style={{
                fontSize: 15.5,
                fontWeight: 700,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {title}
            </div>
            <div style={{ fontSize: 11, color: "var(--m-ink-3)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {localFile ? localFile.filePath : `${doc?.visibility === "shared" ? "已共享" : "私密"} · ${doc?.kind.toUpperCase()}`}
            </div>
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {doc && !doc.isRemoteShared && (
              <button
                type="button"
                onClick={() => setShareSheetOpen(true)}
                className="tp-tap"
                style={{
                  height: 30,
                  minHeight: 30,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink)",
                  fontSize: 12,
                  fontWeight: 600,
                  gap: 4,
                }}
              >
                <Share2 size={12.5} />
                <span>共享</span>
              </button>
            )}
            {doc && !readOnly && mode === "edit" ? (
              <button
                type="button"
                onClick={() => void handleSave()}
                className="tp-tap"
                style={{
                  height: 32,
                  minHeight: 32,
                  padding: "0 13px",
                  borderRadius: 999,
                  border: "none",
                  background: "var(--m-capsule-bg)",
                  color: "var(--m-capsule-ink)",
                  fontSize: 12.5,
                  fontWeight: 600,
                  gap: 4,
                }}
              >
                {saved ? <Check size={13} /> : null}
                <span>{saved ? "已保存" : "保存"}</span>
              </button>
            ) : readOnly && doc ? (
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  fontSize: 11.5,
                  padding: "3px 9px",
                  borderRadius: 999,
                  background: "var(--m-subtle)",
                  color: "var(--m-ink-2)",
                }}
              >
                <Lock size={11} /> 只读
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <div
        className="tp-hairline-b"
        style={{
          padding: "8px 16px",
          background: "var(--m-canvas)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <div className="tp-capsule-strip">
          <button
            type="button"
            onClick={() => setMode("read")}
            className={`tp-capsule-pill ${mode === "read" ? "is-active" : ""}`}
          >
            {localFile ? "代码阅读" : "阅读"}
          </button>
          {doc && !readOnly && (
            <button
              type="button"
              onClick={() => setMode("edit")}
              className={`tp-capsule-pill ${mode === "edit" ? "is-active" : ""}`}
            >
              编辑
            </button>
          )}
          {matchingDiff && (
            <button
              type="button"
              onClick={() => setMode("diff")}
              className={`tp-capsule-pill ${mode === "diff" ? "is-active" : ""}`}
            >
              变更 (+{matchingDiff.additions}/-{matchingDiff.deletions})
            </button>
          )}
        </div>

        {matchingDiff && matchingDiff.status === "pending" && (
          <button
            type="button"
            onClick={() => void handleDiffDecision("reverted")}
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
            <RotateCcw size={11.5} /> 撤回
          </button>
        )}
      </div>

      <div className="tp-scroll-y tp-safe-bottom" style={{ padding: 16 }}>
        {mode === "diff" && matchingDiff ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div className="tp-action-card">
              <div style={{ fontSize: 13.5, fontWeight: 650 }}>
                {matchingDiff.botName} · {matchingDiff.summary}
              </div>
              {matchingDiff.status === "pending" ? (
                <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
                  <button
                    type="button"
                    onClick={() => void handleDiffDecision("accepted")}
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
                    }}
                  >
                    确认保留
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDiffDecision("reverted")}
                    className="tp-tap"
                    style={{
                      height: 32,
                      minHeight: 32,
                      padding: "0 12px",
                      borderRadius: 10,
                      border: "1px solid var(--m-border)",
                      background: "var(--m-surface)",
                      color: "var(--m-ink-2)",
                      fontSize: 12.5,
                      fontWeight: 550,
                      gap: 4,
                    }}
                  >
                    <RotateCcw size={12} /> 撤回变更
                  </button>
                </div>
              ) : (
                <div style={{ fontSize: 12, color: "var(--m-ink-3)" }}>
                  {matchingDiff.status === "reverted" ? "已撤回该变更" : "已接受该变更"}
                </div>
              )}
            </div>

            <pre
              style={{
                margin: 0,
                padding: 12,
                borderRadius: 14,
                border: "1px solid var(--m-border)",
                background: "var(--m-card-soft)",
                fontFamily: "var(--font-mono)",
                fontSize: 12,
                lineHeight: 1.55,
                overflowX: "auto",
                userSelect: "text",
              }}
            >
              {diffLines.map((line, i) => (
                <div
                  key={i}
                  style={{
                    opacity: line.type === "del" ? 0.55 : 1,
                    fontWeight: line.type === "add" ? 600 : 400,
                    borderLeft: line.type === "add" ? "2px solid var(--m-ink)" : "2px solid transparent",
                    paddingLeft: 6,
                  }}
                >
                  {line.type === "add" ? "+ " : line.type === "del" ? "- " : "  "}
                  {line.text}
                </div>
              ))}
            </pre>
          </div>
        ) : mode === "edit" && doc ? (
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={18}
            style={{
              width: "100%",
              borderRadius: 14,
              padding: 13,
              border: "1px solid var(--m-border)",
              background: "var(--m-card-soft)",
              color: "var(--m-ink)",
              fontFamily: "var(--font-mono)",
              fontSize: 13,
              lineHeight: 1.6,
              outline: "none",
            }}
          />
        ) : localFile || doc?.kind === "code" ? (
          <pre
            style={{
              margin: 0,
              padding: 13,
              borderRadius: 14,
              border: "1px solid var(--m-border)",
              background: "var(--m-card-soft)",
              fontFamily: "var(--font-mono)",
              fontSize: 12,
              lineHeight: 1.6,
              overflowX: "auto",
              userSelect: "text",
            }}
          >
            {(localFile ? effectiveCodeText : draft).split("\n").map((ln, idx) => (
              <div key={idx} style={{ display: "flex", gap: 12 }}>
                <span style={{ minWidth: 28, textAlign: "right", color: "var(--m-ink-3)", userSelect: "none" }}>
                  {idx + 1}
                </span>
                <span>{ln}</span>
              </div>
            ))}
          </pre>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 14, userSelect: "text" }}>
            {doc?.slides && doc.slides.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {doc.slides.map((sl, idx) => (
                  <div key={sl.id} className="tp-light-card" style={{ padding: 15 }}>
                    <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>Slide {idx + 1}</div>
                    <div style={{ fontSize: 15.5, fontWeight: 700, marginTop: 2 }}>{sl.title}</div>
                    <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: 13.5, color: "var(--m-ink-2)", lineHeight: 1.55 }}>
                      {sl.bullets.map((b, bi) => (
                        <li key={bi}>{b}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
            <div
              style={{
                whiteSpace: "pre-wrap",
                fontSize: 15,
                lineHeight: 1.7,
                color: "var(--m-ink)",
              }}
            >
              {draft}
            </div>
          </div>
        )}
      </div>

      {doc && (
        <MobileShareSheet
          open={shareSheetOpen}
          resourceKind="doc"
          resourceId={doc.id}
          resourceTitle={doc.title}
          initialVisibility={doc.visibility}
          initialGrants={doc.grants ?? []}
          friends={friends}
          projects={projects}
          api={api}
          onClose={() => setShareSheetOpen(false)}
        />
      )}
    </SwipeBackScreen>
  );
}
