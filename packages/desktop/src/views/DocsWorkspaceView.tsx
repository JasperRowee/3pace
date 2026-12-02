import type { FileAccessGrant } from "@3pace/shared";
import { Badge, Button, IconButton, Modal, SelectMenu, SplitPane, cn } from "@3pace/ui";
import { ArrowLeft, ExternalLink, FileText, Globe, Lock, MessageSquareShare, Trash2 } from "lucide-react";
import { EmptyState } from "../components/Page.tsx";
import { useState } from "react";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { BoardEditor, SlideEditor } from "./docs/BoardAndSlideEditors.tsx";
import { CodeIdeEditor } from "./docs/CodeIdeEditor.tsx";
import { DocEditor } from "./docs/DocEditor.tsx";
import { DocsAiSidePanel } from "./docs/DocsAiSidePanel.tsx";
import { DocsCardWall } from "./docs/DocsCardWall.tsx";
import { DocsLeftTree } from "./docs/DocsLeftTree.tsx";
import { SheetEditor } from "./docs/SheetEditor.tsx";

const KIND_LABEL: Record<string, string> = { doc: "文档", sheet: "表格", board: "白板", slide: "幻灯片" };

export function DocsWorkspaceView() {
  const {
    snapshot,
    activeDocId,
    activeLocalFile,
    openDocInWorkspace,
    docsAiPanelOpen,
    setDocsAiPanelOpen,
    updateDocOptimistic,
    createNewDoc,
  } = useAppState();

  const [inWall, setInWall] = useState(!activeLocalFile);
  const [aiWidth, setAiWidth] = useState(344);
  const [shareOpen, setShareOpen] = useState(false);
  const [grantTarget, setGrantTarget] = useState<string>("");
  const [grantAccess, setGrantAccess] = useState<"read" | "write">("write");

  const activeDoc = snapshot.docs.find((d) => d.id === activeDocId) ?? snapshot.docs[0];

  if (inWall) {
    return (
      <DocsCardWall
        onOpenDoc={(doc) => {
          openDocInWorkspace(doc.id);
          setInWall(false);
        }}
        onOpenFolder={() => {
          setInWall(false);
        }}
      />
    );
  }

  const shareCandidates = [
    ...snapshot.projects.map((p) => ({ value: `project:${p.id}:${p.name}`, label: `项目 · ${p.name}` })),
    ...snapshot.friends.map((f) => ({ value: `friend:${f.id}:${f.name}`, label: `好友 · ${f.name}` })),
  ];

  const handleAddGrant = () => {
    if (!activeDoc || !grantTarget) return;
    const [kind, id, name] = grantTarget.split(":");
    if (!kind || !id || !name) return;
    const nextGrant: FileAccessGrant = {
      id: `grant-${Date.now()}`,
      targetKind: kind === "project" ? "project" : "friend",
      targetId: id,
      targetName: name,
      access: grantAccess,
    };
    const nextGrants = [...activeDoc.grants.filter((g) => g.targetId !== id), nextGrant];
    void updateDocOptimistic(activeDoc.id, { visibility: "shared", grants: nextGrants });
  };

  return (
    <div className="flex h-full w-full overflow-hidden">
      <DocsLeftTree />

      <div className="flex flex-1 min-w-0 flex-col h-full overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
        <header className="app-drag-region flex h-[52px] shrink-0 items-center justify-between gap-3 pr-3 pl-4" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
          <div className="app-no-drag flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
            <Button
              size="xs"
              variant="ghost"
              className="shrink-0 whitespace-nowrap"
              onClick={() => {
                if (activeDoc) openDocInWorkspace(activeDoc.id);
                setInWall(true);
              }}
            >
              <ArrowLeft size={13} /> 全部文档
            </Button>
            {activeLocalFile ? (
              <>
                <span className="min-w-0 truncate" style={{ fontSize: 15, fontWeight: 600, letterSpacing: "-0.01em" }}>
                  {activeLocalFile.node.name}
                </span>
                <span className="shrink-0" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                  代码 · {activeLocalFile.folderName}
                </span>
              </>
            ) : activeDoc ? (
              <>
                <input
                  type="text"
                  aria-label="标题"
                  value={activeDoc.title}
                  onChange={(e) => void updateDocOptimistic(activeDoc.id, { title: e.target.value })}
                  size={Math.max(4, Math.min(28, activeDoc.title.length + 2))}
                  className="min-w-0 shrink truncate rounded-md border-0 bg-transparent px-1 -mx-1 outline-none hover:bg-[var(--bg-hover)] focus:bg-[var(--bg-hover)]"
                  style={{ fontSize: 15, fontWeight: 600, letterSpacing: "-0.01em", color: "var(--ink-primary)", maxWidth: 320 }}
                />
                <span className="shrink-0" style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                  {KIND_LABEL[activeDoc.kind] ?? activeDoc.kind}
                </span>
              </>
            ) : null}
          </div>

          <div className="app-no-drag flex shrink-0 items-center gap-1">
            {activeLocalFile ? (
              <button
                type="button"
                className="tp-chip"
                onClick={() =>
                  void desktopApi.execProcess({
                    command: `open "${activeLocalFile.node.absolutePath}"`,
                    title: `打开 ${activeLocalFile.node.name}`,
                  })
                }
              >
                <ExternalLink size={14} strokeWidth={1.7} /> 用别的程序打开
              </button>
            ) : activeDoc ? (
              <button type="button" className="tp-chip" onClick={() => setShareOpen(true)}>
                {activeDoc.visibility === "shared" ? <Globe size={14} strokeWidth={1.7} /> : <Lock size={14} strokeWidth={1.7} />}
                {activeDoc.visibility === "shared" ? `已分享给 ${activeDoc.grants.length} 个` : "只有我"}
              </button>
            ) : null}
            {activeLocalFile || activeDoc ? (
              <button type="button" className={cn("tp-chip", docsAiPanelOpen && "tp-is-active")} onClick={() => setDocsAiPanelOpen(!docsAiPanelOpen)}>
                <MessageSquareShare size={14} strokeWidth={1.7} /> 问 AI
              </button>
            ) : null}
          </div>
        </header>

        {activeLocalFile ? (
          <CodeIdeEditor selected={activeLocalFile} />
        ) : activeDoc ? (
          activeDoc.kind === "sheet" ? (
            <SheetEditor doc={activeDoc} />
          ) : activeDoc.kind === "board" ? (
            <BoardEditor doc={activeDoc} />
          ) : activeDoc.kind === "slide" ? (
            <SlideEditor doc={activeDoc} />
          ) : (
            <DocEditor doc={activeDoc} />
          )
        ) : (
          <div className="flex-1 overflow-y-auto">
            <EmptyState
              icon={<FileText size={24} strokeWidth={1.6} />}
              title="还没有文档"
              body="文档、表格、白板和幻灯片都放在这里，也可以把电脑上的代码文件夹挂进来。Bot 能直接读写，改动先给你过目。"
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  {(["doc", "sheet", "board", "slide"] as const).map((kind) => (
                    <Button key={kind} variant={kind === "doc" ? "primary" : "secondary"} onClick={() => void createNewDoc(kind, `未命名${KIND_LABEL[kind]}`)}>
                      新建{KIND_LABEL[kind]}
                    </Button>
                  ))}
                </div>
              }
            />
          </div>
        )}
      </div>

      {/* Right Side AI Panel (Directly Summon ANY Group or Bot DM!) */}
      {docsAiPanelOpen ? (
        <SplitPane side="right" width={aiWidth} minWidth={300} maxWidth={540} onWidthChange={setAiWidth}>
          <DocsAiSidePanel activeDoc={activeLocalFile ? undefined : activeDoc} activeLocalFile={activeLocalFile} />
        </SplitPane>
      ) : null}

      {/* Google Workspace Style File Access Modal */}
      {activeDoc ? (
        <Modal
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          title={`分享「${activeDoc.title}」`}
          subtitle="新建的文件只有你能看。加上谁，谁才能看或改。"
          footer={
            <Button variant="primary" onClick={() => setShareOpen(false)}>
              完成
            </Button>
          }
        >
          <div className="flex flex-col gap-3.5">
            <div className="flex items-center gap-2">
              <SelectMenu
                value={grantTarget || (shareCandidates[0]?.value ?? "")}
                onChange={setGrantTarget}
                options={shareCandidates}
                placeholder="选好友或项目…"
                className="flex-1"
              />
              <SelectMenu
                value={grantAccess}
                onChange={setGrantAccess}
                options={[
                  { value: "read", label: "能看" },
                  { value: "write", label: "能改" },
                ]}
              />
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  if (!grantTarget && shareCandidates[0]) {
                    const [kind, id, name] = shareCandidates[0].value.split(":");
                    if (kind && id && name) {
                      const g: FileAccessGrant = {
                        id: `grant-${Date.now()}`,
                        targetKind: kind === "project" ? "project" : "friend",
                        targetId: id,
                        targetName: name,
                        access: grantAccess,
                      };
                      void updateDocOptimistic(activeDoc.id, {
                        visibility: "shared",
                        grants: [...activeDoc.grants.filter((x) => x.targetId !== id), g],
                      });
                    }
                  } else {
                    handleAddGrant();
                  }
                }}
              >
                加上
              </Button>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between rounded-[12px] px-3 py-2.5" style={{ background: "var(--bg-card)" }}>
                <span style={{ fontSize: 13.5, fontWeight: 550 }}>{activeDoc.ownerName}</span>
                <span style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>所有者</span>
              </div>
              {activeDoc.grants.map((g) => (
                <div
                  key={g.id}
                  className="flex items-center justify-between rounded-[12px] px-3 py-2.5"
                  style={{ background: "var(--bg-card)" }}
                >
                  <div>
                    <span style={{ fontSize: 12.5, fontWeight: 550 }}>{g.targetName}</span>
                    <span style={{ fontSize: 11, color: "var(--ink-tertiary)", marginLeft: 6 }}>
                      ({g.targetKind === "project" ? "项目全员" : "好友"})
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span style={{ fontSize: 12.5, color: "var(--ink-tertiary)" }}>{g.access === "write" ? "能改" : "能看"}</span>
                    <IconButton
                      label="移除"
                      size="sm"
                      onClick={() => {
                        const rem = activeDoc.grants.filter((x) => x.id !== g.id);
                        void updateDocOptimistic(activeDoc.id, {
                          grants: rem,
                          visibility: rem.length === 0 ? "private" : "shared",
                        });
                      }}
                    >
                      <Trash2 size={12.5} />
                    </IconButton>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
