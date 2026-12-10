/**
 * Track 9 inline AI entries for a single file (viewer toolbar) or a selection (batch bar):
 * add to AI context, cross-file audit, and one "转换为…" menu (native doc / sheet import + AI doc / sheet / slide).
 */
import { BookmarkPlus, ChevronDown, FileSpreadsheet, FileText, Loader2, ScanSearch, Sparkles, Wand2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { convertOptionsFor, importAsDoc, importAsSheet, type ConvertOptionId } from "./convertActions";
import { docVaultApi } from "../../../lib/docVaultApi";
import { addFilesToProjectContext, type FileAiIntent } from "./fileCapsules";
import { useFileAiDelivery } from "./useFileAiDelivery";
import type { FileRow } from "./vfs";

const ghost = {
  fontSize: 12,
  fontWeight: 500,
  color: "var(--ink-primary)",
  background: "var(--bg-elevated)",
  border: "0.5px solid var(--edge-hairline)",
} as const;
const btn = "tp-press inline-flex h-[28px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-2.5 disabled:cursor-not-allowed disabled:opacity-45";

export function FileAiActions({
  rows,
  rawUrl,
  projectId,
  onImported,
  onNotice,
  knownHeads,
}: {
  rows: readonly FileRow[];
  /** Original file URL (single-file mode) for native import */
  rawUrl?: string;
  projectId?: string | null;
  onImported?: (docId: string) => void;
  onNotice?: (msg: string) => void;
  /** Live head versions the caller already tracks (single open file) */
  knownHeads?: Record<string, string | null | undefined>;
}) {
  const deliver = useFileAiDelivery({ knownHeads });
  const [busy, setBusy] = useState(false);
  const single = rows.length === 1 ? rows[0]! : null;
  const options = single && !single.isFolder ? convertOptionsFor(single.previewKind, single.ext) : [];

  const share = async (intent: FileAiIntent) => {
    const res = await deliver(rows, intent);
    onNotice?.(
      !res.ok ? "所选项目无法加入 AI 上下文" : res.via === "chat" ? `已把 ${res.count} 个文件胶囊发给 AI` : `已生成 ${res.count} 个文件胶囊，选择对话后发送`,
    );
  };

  const addToProject = async () => {
    if (!projectId) return;
    setBusy(true);
    const res = await addFilesToProjectContext(rows, projectId, async ({ projectId: pid, docIds }) => {
      const out = await docVaultApi.addToProjectContext(pid, docIds);
      return out.ok ? { ...out, ok: true } : { ok: false, code: out.code, message: out.error };
    });
    setBusy(false);
    onNotice?.(
      !res.ok
        ? res.error
        : res.skipped > 0
          ? `已加入项目上下文 ${res.added} 个，${res.skipped} 个未加入`
          : `已加入项目上下文 ${res.added} 个文件`,
    );
  };

  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  const runOption = async (id: ConvertOptionId) => {
    setMenuOpen(false);
    if (id !== "import_sheet" && id !== "import_doc") return share(id);
    if (!single || !rawUrl) return;
    setBusy(true);
    const res =
      id === "import_sheet"
        ? await importAsSheet({ url: rawUrl, fileName: single.name, sizeBytes: single.sizeBytes, projectId })
        : await importAsDoc({ url: rawUrl, fileName: single.name, ext: single.ext, sizeBytes: single.sizeBytes, projectId });
    setBusy(false);
    if (res.ok) {
      onNotice?.(id === "import_sheet" ? "已导入为可编辑表格" : "已导入为可编辑文档");
      onImported?.(res.docId);
    } else onNotice?.(res.error);
  };

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <button type="button" data-ai-action="context" className={btn} style={ghost} onClick={() => void share("context")} title="把文件作为上下文胶囊交给 AI">
        <Sparkles size={13} strokeWidth={1.7} /> 加入 AI 上下文
      </button>
      {projectId ? (
        <button
          type="button"
          data-ai-action="project-context"
          disabled={busy}
          className={btn}
          style={ghost}
          onClick={() => void addToProject()}
          title="把文件固定到项目知识库，项目内的 Bot 每次都会读取"
        >
          <BookmarkPlus size={13} strokeWidth={1.7} /> 加入项目上下文
        </button>
      ) : null}
      {rows.length > 1 ? (
        <button type="button" data-ai-action="audit" className={btn} style={ghost} onClick={() => void share("audit")}>
          <ScanSearch size={13} strokeWidth={1.7} /> 交叉审计
        </button>
      ) : null}
      {options.length > 0 ? (
        <div ref={menuRef} className="relative">
          <button
            type="button"
            data-ai-action="convert"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            disabled={busy}
            className={btn}
            style={ghost}
            onClick={() => setMenuOpen((v) => !v)}
          >
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Wand2 size={13} strokeWidth={1.7} />} 转换为… <ChevronDown size={12} />
          </button>
          {menuOpen ? (
            <div
              role="menu"
              className="absolute right-0 top-[calc(100%+6px)] z-50 flex min-w-[188px] flex-col py-1"
              style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-strong)", borderRadius: 12 }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setMenuOpen(false);
                }
              }}
            >
              {options.map((o) => {
                const native = !o.viaAi;
                const disabled = native && !rawUrl;
                return (
                  <button
                    key={o.id}
                    type="button"
                    role="menuitem"
                    data-ai-action={o.id}
                    disabled={disabled}
                    className="tp-press flex h-8 cursor-pointer items-center gap-2 border-0 bg-transparent px-3 text-left disabled:cursor-not-allowed disabled:opacity-45"
                    style={{ fontSize: 12.5, color: "var(--ink-primary)" }}
                    onClick={() => void runOption(o.id)}
                  >
                    {o.id === "import_sheet" ? <FileSpreadsheet size={13} strokeWidth={1.7} /> : o.id === "import_doc" ? <FileText size={13} strokeWidth={1.7} /> : <Sparkles size={13} strokeWidth={1.7} />}
                    {o.label}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
