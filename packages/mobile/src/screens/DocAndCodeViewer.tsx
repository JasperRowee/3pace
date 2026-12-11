import React, { useEffect, useMemo, useRef, useState } from "react";
import { docContentFingerprint, type DocItem, type DocKind, type Friend, type Project, type ProjectContentPolicy, type ReviewDiffItem } from "@3pace/shared";
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileCheck2,
  FileDown,
  FileText,
  Loader2,
  Lock,
  RotateCcw,
  Share2,
  Users,
  Video,
} from "lucide-react";
import { appendAuthTokenToUrl, type MobileApiClient } from "../api.ts";
import { MobileBoardViewer } from "../components/MobileBoardViewer.tsx";
import { MobileSlideViewer } from "../components/MobileSlideViewer.tsx";
import { isSlideContent } from "@3pace/canvas-core";
import { MobileCodeMirrorView } from "../components/MobileCodeMirrorView.tsx";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";
import { computeSimpleDiff } from "../format.ts";
import { isDocReadOnly } from "../lib/docPermissions.ts";
import { buildMobileDownloadUrl, resolveMobileFileUrl, shareExternally } from "../lib/nativeShare.ts";
import { downloadTrustedFile } from "../lib/trustedFileBlob.ts";
import { publicFileUrl } from "../lib/trustedFileUrl.ts";
import { buildDocClipboardItem, copyMobileFilesToClipboard, openDocExportPdf } from "../lib/mobileClipboard.ts";
import { MobileRichFileBody } from "./MobileRichFileBody.tsx";
import { MobileShareSheet } from "./MobileShareSheet.tsx";
// Shared with desktop by path (desktop already depends on @3pace/mobile, so a package dependency would cycle).
import { DocRichView, MobileDocEditor, type MobileDocEditorHandle } from "@3pace/ui/doc";

const KIND_BADGE_LABELS: Record<DocKind, string> = {
  doc: "文档",
  sheet: "表格",
  pdf: "PDF",
  pdf_template: "PDF 模板",
  board: "白板",
  slide: "幻灯片",
  design: "UI 画布",
  code: "代码",
  media: "媒体导演",
  file: "文件",
  folder: "文件夹",
};

interface MobilePdfTemplateParsed {
  preset?: string;
  currency?: string;
  taxRate?: number;
  docTitle?: string;
  docSubtitle?: string;
  docNo?: string;
  issueDate?: string;
  dueDate?: string;
  issuerName?: string;
  issuerMeta?: string;
  recipientName?: string;
  recipientMeta?: string;
  summaryText?: string;
  notes?: string;
  items?: Array<{ id?: string; name?: string; spec?: string; qty?: number; unitPrice?: number }>;
}

interface MobileMediaStoryboardParsed {
  title?: string;
  aspectRatio?: string;
  stylePreset?: string;
  fps?: number;
  characters?: Array<{
    id?: string;
    name?: string;
    traits?: string;
    color?: string;
  }>;
  renderedVideo?: {
    url?: string;
    filename?: string;
    bytes?: number;
    durationSec?: number;
    encoder?: string;
    sceneCount?: number;
  } | null;
  scenes?: Array<{
    id?: string;
    title?: string;
    durationSec?: number;
    shotType?: string;
    visualPrompt?: string;
    narration?: string;
    assetUrl?: string | null;
    themeColor?: string;
  }>;
}

function resolveMobileMediaUrl(rawUrl: string | null | undefined, apiBaseUrl: string): string {
  if (!rawUrl) return "";
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("data:") || trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed;
  }
  const base = apiBaseUrl.replace(/\/+$/, "");
  const path = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return appendAuthTokenToUrl(`${base}${path}`);
}

function fmtMobileBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function buildMobileHtmlSrcDoc(rawHtml: string): string {
  const trimmed = rawHtml.trim();
  if (!trimmed) {
    return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/></head><body style="margin:0;padding:32px;font-family:-apple-system,sans-serif;color:#64748B;text-align:center;">空画布</body></html>`;
  }
  if (/<!doctype\s+html/i.test(trimmed) || /<html[\s>]/i.test(trimmed)) {
    return trimmed;
  }
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><style>*{box-sizing:border-box;}body{margin:0;padding:16px;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;background:#fff;color:#0F172A;}</style></head><body>${trimmed}</body></html>`;
}

function tryParseJson<T>(raw: string): T | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as T) : null;
  } catch {
    return null;
  }
}

function fmtMobileMoney(amount: number, currency?: string): string {
  const sym = currency === "USD" ? "$" : currency === "EUR" ? "€" : "¥";
  return `${sym}${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export interface DocBodyVersion {
  content: string;
  updatedAt: number;
}

/**
 * Latest server body of `doc`: the snapshot body (when the snapshot carries it), the host cache, a refetch or our
 * own confirmed save — whichever has the newest `updatedAt` (the snapshot wins ties, it is the latest delivery).
 * `stale` = the snapshot advanced past every body we hold (slim snapshot) → refetch.
 */
export function resolveServerBody(
  doc: Pick<DocItem, "content" | "updatedAt">,
  others: Array<DocBodyVersion | null | undefined>,
): { body: DocBodyVersion; stale: boolean } {
  const fromSnapshot = typeof doc.content === "string" && doc.content.length > 0 ? { content: doc.content, updatedAt: doc.updatedAt ?? 0 } : null;
  let best: DocBodyVersion | null = fromSnapshot;
  for (const o of others) {
    if (o && (!best || o.updatedAt > best.updatedAt)) best = o;
  }
  if (!best) return { body: { content: doc.content ?? "", updatedAt: doc.updatedAt ?? 0 }, stale: true };
  return { body: best, stale: !fromSnapshot && best.updatedAt < (doc.updatedAt ?? 0) };
}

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
  /**
   * Host cache of the full doc body (slim snapshots carry `content: ""`), tagged with the server `updatedAt` it
   * belongs to. It never masks a newer server body: the newest body by `updatedAt` wins.
   */
  docContentCache?: DocBodyVersion;
  /** body known to be on the server at `updatedAt` (fetched or just saved) — for the host cache */
  onSaveDocLocal: (docId: string, content: string, updatedAt?: number) => void;
  onRevertDiffLocal: (diffId: string, status: ReviewDiffItem["status"]) => void;
  onBack: () => void;
}

/**
 * Doc images on mobile. The pair token is a credential for the paired desktop: it is attached ONLY to attachment
 * URLs whose normalised origin is the API origin and whose normalised path stays under `/api/attachments/`.
 * Third-party http(s) images load without credentials (and without a referrer); anything else is dropped.
 */
export function resolveDocImageUrl(src: string, apiBase: string): string | null {
  const raw = src.trim();
  if (!raw) return null;
  if (/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(raw)) return raw;
  let base: URL;
  let url: URL;
  try {
    base = new URL(apiBase);
    url = new URL(raw, base);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const absolute = /^https?:\/\//i.test(raw);
  const relativeToApi = raw.startsWith("/") && !raw.startsWith("//");
  let decodedSegments: string[] = [];
  try {
    decodedSegments = decodeURIComponent(url.pathname).split("/");
  } catch {
    return null;
  }
  const attachment =
    (absolute || relativeToApi) &&
    url.origin === base.origin &&
    url.pathname.startsWith("/api/attachments/") &&
    !decodedSegments.includes("..") &&
    !decodedSegments.includes(".");
  if (attachment) {
    url.searchParams.delete("token");
    return appendAuthTokenToUrl(url.toString());
  }
  // never credentialed: external images as-is, other server paths are not rendered
  return absolute ? url.toString() : null;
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
  docContentCache,
  onSaveDocLocal,
  onRevertDiffLocal,
  onBack,
}: DocAndCodeViewerProps) {
  /** bodies fetched / confirmed-saved by this viewer (keyed to the doc they belong to) */
  const [fetchedBody, setFetchedBody] = useState<(DocBodyVersion & { docId: string }) | null>(null);
  const [savedBody, setSavedBody] = useState<(DocBodyVersion & { docId: string }) | null>(null);
  const server = useMemo(
    () =>
      doc
        ? resolveServerBody(doc, [
            docContentCache,
            fetchedBody?.docId === doc.id ? fetchedBody : null,
            savedBody?.docId === doc.id ? savedBody : null,
          ])
        : null,
    [doc, docContentCache, fetchedBody, savedBody],
  );
  const serverContent = server?.body.content ?? "";
  const initialText = doc ? serverContent : (matchingDiff?.afterText ?? "");
  const [mode, setMode] = useState<"read" | "edit" | "diff">(matchingDiff && !doc ? "diff" : "read");
  const [draft, setDraft] = useState(initialText);
  const [remoteCode, setRemoteCode] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  /** 保存 was refused because a remote update conflicts with local edits (resolve in the banner first) */
  const [saveBlocked, setSaveBlocked] = useState(false);
  /** the server refused the save (base moved) or it failed — the draft is kept for a retry */
  const [saveFailed, setSaveFailed] = useState(false);
  const [shareSheetOpen, setShareSheetOpen] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [sharingPdf, setSharingPdf] = useState(false);
  const [copiedDoc, setCopiedDoc] = useState(false);
  const [copyingDoc, setCopyingDoc] = useState(false);
  const [pdfFeedback, setPdfFeedback] = useState<string | null>(null);
  const [slideIdx, setSlideIdx] = useState(0);
  const [designSubView, setDesignSubView] = useState<"preview" | "source">("preview");
  const [codeSubView, setCodeSubView] = useState<"code" | "preview">("code");
  const [loadingFullDoc, setLoadingFullDoc] = useState(false);
  const slideTouchStartXRef = useRef<number | null>(null);

  const lastDocIdRef = useRef<string | undefined>(doc?.id);
  const fetchedFullDocIdRef = useRef<string | null>(null);
  const lastSyncedRef = useRef<string>(initialText);
  const draftRef = useRef<string>(draft);
  /** transient status-feedback timers (已保存 / 冲突 / 复制 / PDF); all cancelled on unmount */
  const feedbackTimersRef = useRef(new Set<ReturnType<typeof setTimeout>>());
  const feedbackLater = (fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      feedbackTimersRef.current.delete(id);
      fn();
    }, ms);
    feedbackTimersRef.current.add(id);
  };
  useEffect(() => {
    const timers = feedbackTimersRef.current;
    return () => {
      for (const id of timers) clearTimeout(id);
      timers.clear();
    };
  }, []);
  draftRef.current = draft;
  const docEditorRef = useRef<MobileDocEditorHandle | null>(null);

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
    const incoming = serverContent;
    if (lastDocIdRef.current !== doc.id) {
      lastDocIdRef.current = doc.id;
      lastSyncedRef.current = incoming;
      draftRef.current = incoming;
      setDraft(incoming);
      setSlideIdx(0);
      setDesignSubView("preview");
      setCodeSubView("code");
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
  }, [doc?.id, serverContent]);

  // Slim snapshots carry no body: (re)fetch the full doc whenever the server version moved past every body we hold.
  const needsFetch = Boolean(doc && server?.stale && doc.kind !== "pdf" && doc.kind !== "file" && doc.kind !== "folder");
  const fetchKey = doc ? `${doc.id}@${doc.updatedAt ?? 0}` : "";
  useEffect(() => {
    let active = true;
    if (!doc || !needsFetch) {
      setLoadingFullDoc(false);
      return;
    }
    if (fetchedFullDocIdRef.current === fetchKey) return;
    fetchedFullDocIdRef.current = fetchKey;
    setLoadingFullDoc(true);
    const docId = doc.id;
    const fallbackUpdatedAt = doc.updatedAt ?? 0;
    void api
      .fetchDoc(docId)
      .then((fullDoc) => {
        if (!active || !fullDoc) return;
        const fullContent = typeof fullDoc.content === "string" ? fullDoc.content : "";
        const updatedAt = typeof fullDoc.updatedAt === "number" ? fullDoc.updatedAt : fallbackUpdatedAt;
        // the server body goes to the engine as `serverContent`; local typing is merged, never replaced
        setFetchedBody({ docId, content: fullContent, updatedAt });
        onSaveDocLocal(docId, fullContent, updatedAt);
      })
      .finally(() => {
        if (active) setLoadingFullDoc(false);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, fetchKey, needsFetch, onSaveDocLocal]);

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

  /**
   * Network save with the server base it was edited from. Only an explicit server success advances the local
   * base / cache; a refusal (409 DIFF_STALE: a remote update not merged yet) or failure rejects, so the engine keeps
   * the draft dirty and the next SSE update is merged before a retry.
   */
  const plainSaveRef = useRef<{ content: string; result: Promise<void> } | null>(null);
  const saveWithBase = async (content: string, base: string) => {
    if (!doc) throw new Error("no doc");
    const res = await api.saveDocContent(doc.id, content, docContentFingerprint(base));
    if (!res.ok) throw new Error(res.code ?? res.error ?? "save failed");
    lastSyncedRef.current = content;
    if (typeof res.updatedAt === "number") {
      setSavedBody({ docId: doc.id, content, updatedAt: res.updatedAt });
      onSaveDocLocal(doc.id, content, res.updatedAt);
    }
  };

  /** network save of a structured doc (called by the editor through its conflict gate) */
  const persistDoc = async (markdown: string, base: string) => {
    await saveWithBase(markdown, base);
    draftRef.current = markdown;
    setDraft(markdown);
  };

  const handleSave = async (content: string = draft) => {
    if (!doc || readOnly) return;
    if (doc.kind === "doc" && mode === "edit" && docEditorRef.current) {
      // structured doc editor: same conflict gate as desktop — never serialise over an unmerged remote update
      const res = await docEditorRef.current.save();
      if (!res.ok) {
        setSaveBlocked(res.reason === "conflict");
        setSaveFailed(res.reason === "failed");
        if (res.reason === "conflict") feedbackLater(() => setSaveBlocked(false), 2400);
        return;
      }
      setSaveBlocked(false);
      setSaveFailed(false);
      setSaved(true);
      feedbackLater(() => setSaved(false), 1400);
      return;
    }
    // code editor ⌘S hands its latest text in directly (React state may not have caught up yet)
    const savedDraft = content;
    draftRef.current = savedDraft;
    if (savedDraft !== draft) setDraft(savedDraft);
    // single flight: a click while the same draft is still on its way shares that request's outcome
    const running = plainSaveRef.current;
    const attempt =
      running && running.content === savedDraft
        ? running.result
        : (async () => {
            if (running) await running.result.catch(() => {});
            return saveWithBase(savedDraft, lastSyncedRef.current);
          })();
    if (!running || running.content !== savedDraft) plainSaveRef.current = { content: savedDraft, result: attempt };
    try {
      await attempt;
    } catch {
      setSaveFailed(true); // draft kept; the base is unchanged so a retry after the next update is safe
      return;
    } finally {
      if (plainSaveRef.current?.result === attempt) plainSaveRef.current = null;
    }
    setSaveFailed(false);
    setSaved(true);
    feedbackLater(() => setSaved(false), 1400);
  };

  const handleDiffDecision = async (decision: "reverted" | "accepted") => {
    if (!matchingDiff) return;
    onRevertDiffLocal(matchingDiff.id, decision);
    await api.revertReviewDiff(matchingDiff.id, decision);
  };

  const handleCopyCurrent = async () => {
    if (copyingDoc) return;
    setCopyingDoc(true);
    try {
      const item = doc
        ? buildDocClipboardItem(doc, api.baseUrl, { content: draft })
        : {
            url: "",
            mimeType: "text/plain",
            fileName: localFile?.title || "code.txt",
            fallbackText: effectiveCodeText,
          };
      const res = await copyMobileFilesToClipboard([item], { apiBase: api.baseUrl });
      if (res.ok) {
        setCopiedDoc(true);
        feedbackLater(() => setCopiedDoc(false), 2000);
      }
    } finally {
      setCopyingDoc(false);
    }
  };

  const handleExportPdf = async () => {
    if (!doc || exportingPdf) return;
    setExportingPdf(true);
    setPdfFeedback(null);
    try {
      openDocExportPdf(doc.id, api.baseUrl);
      setPdfFeedback("已导出 PDF");
      feedbackLater(() => setPdfFeedback(null), 2200);
    } finally {
      setExportingPdf(false);
    }
  };

  const canExportPdf = Boolean(doc && doc.kind !== "pdf" && doc.kind !== "folder" && doc.kind !== "file");
  const isPdfDoc = doc?.kind === "pdf";
  const isFileDoc = doc?.kind === "file";
  const isRichFileDoc = isPdfDoc || isFileDoc;
  const docWithFileMeta = doc as (DocItem & { mimeType?: string; fileName?: string; fileUrl?: string; attachmentId?: string }) | undefined;
  const rawPdfCandidate = isRichFileDoc && doc
    ? doc.pdfUrl ||
      docWithFileMeta?.fileUrl ||
      (doc.pdfAttachmentId
        ? `/api/files/raw?attachmentId=${encodeURIComponent(doc.pdfAttachmentId)}`
        : docWithFileMeta?.attachmentId
          ? `/api/files/raw?attachmentId=${encodeURIComponent(docWithFileMeta.attachmentId)}`
          : `/api/files/raw?docId=${encodeURIComponent(doc.id)}`)
    : "";
  const resolveDocImageSrc = React.useCallback((src: string) => resolveDocImageUrl(src, api.baseUrl), [api.baseUrl]);
  // token-free: bytes go through the no-redirect credential gate (see trustedFileBlob)
  const resolvedPdfUrl = rawPdfCandidate ? publicFileUrl(resolveMobileFileUrl(rawPdfCandidate, api.baseUrl), api.baseUrl) : "";
  const downloadPdfUrl = rawPdfCandidate ? publicFileUrl(buildMobileDownloadUrl(rawPdfCandidate, api.baseUrl), api.baseUrl) : "";
  const handleDownloadPdf = async () => {
    try {
      await downloadTrustedFile(downloadPdfUrl || resolvedPdfUrl, { apiBase: api.baseUrl, fileName: pdfFileName });
    } catch {
      setPdfFeedback("下载失败");
      feedbackLater(() => setPdfFeedback(null), 2200);
    }
  };
  const pdfFileName = isRichFileDoc && doc
    ? doc.pdfFileName ||
      docWithFileMeta?.fileName ||
      (isPdfDoc ? `${(doc.title || "document").trim()}.pdf` : (doc.title || "file").trim())
    : "";
  const richFileMimeType = isPdfDoc ? "application/pdf" : (docWithFileMeta?.mimeType || "");
  const pdfSizeLabel = isRichFileDoc && doc ? fmtMobileBytes(doc.pdfSizeBytes ?? undefined) : "";

  const handleOpenOrSharePdf = async () => {
    if (!isRichFileDoc || !resolvedPdfUrl || sharingPdf) return;
    setSharingPdf(true);
    setPdfFeedback(null);
    try {
      const res = await shareExternally({
        title: doc?.title || pdfFileName,
        fileName: pdfFileName,
        mimeType: richFileMimeType || "application/octet-stream",
        fileUrl: rawPdfCandidate,
        apiBase: api.baseUrl,
      });
      if (!res.ok && !res.cancelled && (downloadPdfUrl || resolvedPdfUrl)) {
        await handleDownloadPdf();
      } else if (!res.cancelled && res.message) {
        setPdfFeedback(res.message);
        feedbackLater(() => setPdfFeedback(null), 2200);
      }
    } finally {
      setSharingPdf(false);
    }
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
              {localFile
                ? localFile.filePath
                : `${doc?.visibility === "shared" ? "已共享" : "私密"} · ${doc ? (KIND_BADGE_LABELS[doc.kind] ?? doc.kind.toUpperCase()) : ""}`}
            </div>
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              disabled={copyingDoc}
              onClick={() => void handleCopyCurrent()}
              aria-label="复制"
              className="tp-tap"
              style={{
                height: 30,
                minHeight: 30,
                padding: "0 10px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: copiedDoc ? "rgba(16, 185, 129, 0.14)" : "var(--m-surface)",
                color: copiedDoc ? "#059669" : "var(--m-ink)",
                fontSize: 12,
                fontWeight: 600,
                gap: 4,
                opacity: copyingDoc ? 0.6 : 1,
              }}
            >
              {copyingDoc ? (
                <Loader2 size={12.5} className="animate-spin" />
              ) : copiedDoc ? (
                <Check size={12.5} strokeWidth={2.3} />
              ) : (
                <Copy size={12.5} />
              )}
              <span>{copiedDoc ? "已复制" : "复制"}</span>
            </button>
            {canExportPdf && (
              <button
                type="button"
                disabled={exportingPdf}
                onClick={() => void handleExportPdf()}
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
                  opacity: exportingPdf ? 0.6 : 1,
                }}
              >
                {exportingPdf ? <Loader2 size={12.5} className="animate-spin" /> : <FileDown size={12.5} />}
                <span>{pdfFeedback ?? (exportingPdf ? "导出中" : "导出 PDF")}</span>
              </button>
            )}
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
                <span role={saveBlocked || saveFailed ? "alert" : undefined}>{saveBlocked ? "先处理冲突" : saveFailed ? "未保存，重试" : saved ? "已保存" : "保存"}</span>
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

      {(!isRichFileDoc || Boolean(matchingDiff)) && (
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
            {/* Code docs edit in place through MobileCodeMirrorView (「轻改」), not the textarea mode */}
            {doc && !readOnly && !isRichFileDoc && doc.kind !== "code" && (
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
      )}

      {loadingFullDoc && !draft && mode !== "diff" && !isRichFileDoc ? (
        <div
          className="tp-safe-bottom"
          style={{
            flex: 1,
            minHeight: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            color: "var(--m-ink-3)",
            fontSize: 13,
            background: "var(--m-canvas)",
          }}
        >
          <Loader2 size={15} className="animate-spin" />
          <span>正在加载文档内容…</span>
        </div>
      ) : isRichFileDoc && mode !== "diff" ? (
        <div
          className="tp-safe-bottom"
          style={{
            flex: 1,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
            background: "var(--m-cool-canvas, var(--m-canvas))",
          }}
        >
          {/* File / PDF Top Action Strip */}
          <div
            className="tp-hairline-b"
            style={{
              padding: "10px 14px",
              background: "var(--m-surface)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              flexShrink: 0,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
              <span
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 8,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-subtle)",
                  color: "var(--m-ink-2)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <FileText size={15} strokeWidth={1.85} />
              </span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    color: "var(--m-ink)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {pdfFileName}
                </div>
                <div
                  className="tp-tabular"
                  style={{
                    fontSize: 11,
                    color: "var(--m-ink-3)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {pdfFeedback || [isPdfDoc ? "PDF 文档" : "文件", pdfSizeLabel].filter(Boolean).join(" · ")}
                </div>
              </div>
            </div>

            {resolvedPdfUrl && (
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <button
                  type="button"
                  disabled={sharingPdf}
                  onClick={() => void handleOpenOrSharePdf()}
                  className="tp-tap"
                  style={{
                    height: 30,
                    minHeight: 30,
                    padding: "0 11px",
                    borderRadius: 999,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-surface)",
                    color: "var(--m-ink)",
                    fontSize: 12,
                    fontWeight: 600,
                    gap: 4,
                    opacity: sharingPdf ? 0.65 : 1,
                  }}
                >
                  {sharingPdf ? <Loader2 size={12} className="animate-spin" /> : <ExternalLink size={12} />}
                  <span>分享</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadPdf()}
                  aria-label="下载文件"
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 999,
                    border: "0.5px solid var(--m-border)",
                    background: "var(--m-canvas)",
                    color: "var(--m-ink)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  <Download size={13} />
                </button>
              </div>
            )}
          </div>

          <MobileRichFileBody
            apiBase={api.baseUrl}
            fileName={pdfFileName}
            mimeType={richFileMimeType}
            rawUrl={resolvedPdfUrl}
            downloadUrl={downloadPdfUrl || resolvedPdfUrl}
            docId={doc?.id}
            attachmentId={doc?.pdfAttachmentId ?? docWithFileMeta?.attachmentId}
            sizeBytes={doc?.pdfSizeBytes ?? undefined}
            annotationsJson={doc?.kind === "pdf" ? doc.content : null}
          />
        </div>
      ) : (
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
        ) : mode === "edit" && doc?.kind === "doc" ? (
          <MobileDocEditor
            doc={doc}
            serverContent={serverContent}
            draft={draft}
            draftBase={lastSyncedRef.current}
            readOnly={readOnly}
            onDraft={setDraft}
            onSave={persistDoc}
            handleRef={docEditorRef}
            resolveImageSrc={resolveDocImageSrc}
          />
        ) : mode === "edit" && doc && doc.kind !== "code" ? (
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
          (() => {
            const rawCode = localFile ? effectiveCodeText : draft;
            const isRunnableHtml = !localFile && /<(?:!doctype|html|div|section|canvas|svg|style|script)\b/i.test(rawCode);
            const codeLanguage = localFile
              ? (localFile.filePath.split(".").pop() ?? "").toLowerCase()
              : isRunnableHtml
                ? "html"
                : "tsx";
            return (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {isRunnableHtml && (
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: 12, color: "var(--m-ink-3)" }}>交互演示沙箱</span>
                    <div className="tp-capsule-strip">
                      <button
                        type="button"
                        onClick={() => setCodeSubView("preview")}
                        className={`tp-capsule-pill ${codeSubView === "preview" ? "is-active" : ""}`}
                        style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                      >
                        <Eye size={12} /> 预览
                      </button>
                      <button
                        type="button"
                        onClick={() => setCodeSubView("code")}
                        className={`tp-capsule-pill ${codeSubView === "code" ? "is-active" : ""}`}
                        style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                      >
                        <Code2 size={12} /> 源码
                      </button>
                    </div>
                  </div>
                )}
                {isRunnableHtml && codeSubView === "preview" ? (
                  <div
                    className="tp-light-card"
                    style={{
                      overflow: "hidden",
                      borderRadius: 14,
                      border: "1px solid var(--m-border)",
                      background: "#FFFFFF",
                    }}
                  >
                    <iframe
                      title={`mobile-code-preview-${doc?.id ?? "code"}`}
                      sandbox="allow-scripts"
                      srcDoc={buildMobileHtmlSrcDoc(rawCode)}
                      style={{ width: "100%", height: "64vh", border: 0, display: "block", background: "#FFFFFF" }}
                    />
                  </div>
                ) : (
                  <MobileCodeMirrorView
                    key={doc?.id ?? localFile?.filePath ?? "code"}
                    value={rawCode}
                    language={codeLanguage}
                    readOnly={Boolean(localFile) || readOnly}
                    onChange={localFile || readOnly ? undefined : setDraft}
                    onSave={localFile || readOnly ? undefined : (next) => void handleSave(next)}
                  />
                )}
              </div>
            );
          })()
        ) : doc?.kind === "board" ? (
          // Track 4: vector board view (pinch zoom, light annotation through the ACL-checked annotate route)
          <MobileBoardViewer doc={doc} api={api} readOnly={readOnly} />
        ) : doc?.kind === "design" ? (
          (() => {
            const isJsonlDesign = /^\s*\{"v":\d+,"kind":"3pace-design"/i.test(draft);
            if (isJsonlDesign) {
              return <MobileBoardViewer doc={doc} api={api} readOnly={readOnly} />;
            }
            const hasHtml = /<[a-z][\s\S]*>/i.test(draft);
            return (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span style={{ fontSize: 12, color: "var(--m-ink-3)" }}>AI UI 画布 · 响应式预览</span>
                  <div className="tp-capsule-strip">
                    <button
                      type="button"
                      onClick={() => setDesignSubView("preview")}
                      className={`tp-capsule-pill ${designSubView === "preview" ? "is-active" : ""}`}
                      style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                    >
                      <Eye size={12} /> 画布
                    </button>
                    <button
                      type="button"
                      onClick={() => setDesignSubView("source")}
                      className={`tp-capsule-pill ${designSubView === "source" ? "is-active" : ""}`}
                      style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                    >
                      <Code2 size={12} /> HTML
                    </button>
                  </div>
                </div>
                {designSubView === "preview" && hasHtml ? (
                  <div
                    style={{
                      borderRadius: 16,
                      overflow: "hidden",
                      border: "1px solid var(--m-border)",
                      background: "#FFFFFF",
                      boxShadow: "0 8px 24px rgba(15,23,42,0.08)",
                    }}
                  >
                    <iframe
                      title={`mobile-design-preview-${doc.id}`}
                      sandbox="allow-scripts"
                      srcDoc={buildMobileHtmlSrcDoc(draft)}
                      style={{
                        width: "100%",
                        height: "68vh",
                        border: 0,
                        display: "block",
                        background: "#FFFFFF",
                      }}
                    />
                  </div>
                ) : (
                  <pre
                    style={{
                      margin: 0,
                      padding: 13,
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
                    {draft || "暂无 UI 画布 HTML 内容"}
                  </pre>
                )}
              </div>
            );
          })()
        ) : doc?.kind === "slide" && isSlideContent(doc.content) ? (
          <MobileSlideViewer doc={doc} />
        ) : doc?.kind === "slide" ? (
          (() => {
            const slides = doc.slides && doc.slides.length > 0 ? doc.slides : [];
            if (slides.length === 0) {
              return (
                <div style={{ whiteSpace: "pre-wrap", fontSize: 14.5, lineHeight: 1.7, color: "var(--m-ink)" }}>
                  {draft || "暂无幻灯片内容"}
                </div>
              );
            }
            const safeIdx = Math.min(slideIdx, slides.length - 1);
            const activeSlide = slides[safeIdx]!;
            return (
              <div style={{ display: "flex", flexDirection: "column", gap: 12, userSelect: "text" }}>
                {/* Swipeable 16:9 Slide Card */}
                <div
                  className="tp-light-card"
                  onTouchStart={(e) => {
                    slideTouchStartXRef.current = e.touches[0]?.clientX ?? null;
                  }}
                  onTouchEnd={(e) => {
                    const startX = slideTouchStartXRef.current;
                    slideTouchStartXRef.current = null;
                    if (startX === null) return;
                    const endX = e.changedTouches[0]?.clientX ?? startX;
                    const deltaX = endX - startX;
                    if (deltaX <= -40 && safeIdx < slides.length - 1) {
                      setSlideIdx(safeIdx + 1);
                    } else if (deltaX >= 40 && safeIdx > 0) {
                      setSlideIdx(safeIdx - 1);
                    }
                  }}
                  style={{
                    padding: 18,
                    minHeight: 220,
                    aspectRatio: "16 / 10",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    gap: 12,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11, color: "var(--m-ink-3)" }}>
                    <span>{doc.title}</span>
                    <span style={{ fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>
                      {String(safeIdx + 1).padStart(2, "0")} / {String(slides.length).padStart(2, "0")}
                    </span>
                  </div>

                  <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center" }}>
                    <div style={{ fontSize: 19, fontWeight: 700, letterSpacing: "-0.02em", lineHeight: 1.25 }}>
                      {activeSlide.title}
                    </div>
                    {activeSlide.subtitle ? (
                      <div style={{ fontSize: 13, color: "var(--m-ink-3)", marginTop: 4 }}>{activeSlide.subtitle}</div>
                    ) : null}
                    {activeSlide.bullets.filter((b) => b.trim()).length > 0 ? (
                      <ul
                        style={{
                          margin: "12px 0 0",
                          paddingLeft: 18,
                          fontSize: 13.5,
                          color: "var(--m-ink-2)",
                          lineHeight: 1.65,
                          display: "flex",
                          flexDirection: "column",
                          gap: 4,
                        }}
                      >
                        {activeSlide.bullets
                          .filter((b) => b.trim())
                          .map((b, bi) => (
                            <li key={bi}>{b}</li>
                          ))}
                      </ul>
                    ) : null}
                  </div>

                  <div style={{ fontSize: 10.5, color: "var(--m-ink-3)", textAlign: "center" }}>
                    左右滑动或点击下方按钮切换页面
                  </div>
                </div>

                {/* Prev / Dots / Next Bar */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <button
                    type="button"
                    disabled={safeIdx === 0}
                    onClick={() => setSlideIdx((p) => Math.max(0, p - 1))}
                    className="tp-tap"
                    style={{
                      height: 32,
                      minHeight: 32,
                      padding: "0 12px",
                      borderRadius: 999,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      color: "var(--m-ink)",
                      fontSize: 12,
                      fontWeight: 600,
                      opacity: safeIdx === 0 ? 0.35 : 1,
                      gap: 3,
                    }}
                  >
                    <ChevronLeft size={14} /> 上一页
                  </button>

                  <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap", justifyContent: "center" }}>
                    {slides.map((sl, i) => (
                      <button
                        key={sl.id ?? i}
                        type="button"
                        aria-label={`Slide ${i + 1}`}
                        onClick={() => setSlideIdx(i)}
                        style={{
                          width: i === safeIdx ? 18 : 6,
                          height: 6,
                          borderRadius: 999,
                          border: "none",
                          padding: 0,
                          background: i === safeIdx ? "var(--m-ink)" : "var(--m-border)",
                          transition: "all 0.18s ease",
                        }}
                      />
                    ))}
                  </div>

                  <button
                    type="button"
                    disabled={safeIdx >= slides.length - 1}
                    onClick={() => setSlideIdx((p) => Math.min(slides.length - 1, p + 1))}
                    className="tp-tap"
                    style={{
                      height: 32,
                      minHeight: 32,
                      padding: "0 12px",
                      borderRadius: 999,
                      border: "0.5px solid var(--m-border)",
                      background: "var(--m-surface)",
                      color: "var(--m-ink)",
                      fontSize: 12,
                      fontWeight: 600,
                      opacity: safeIdx >= slides.length - 1 ? 0.35 : 1,
                      gap: 3,
                    }}
                  >
                    下一页 <ChevronRight size={14} />
                  </button>
                </div>

                {/* Speaker Notes */}
                {activeSlide.notes?.trim() ? (
                  <div className="tp-light-card" style={{ padding: 13 }}>
                    <div style={{ fontSize: 11, fontWeight: 600, color: "var(--m-ink-3)", marginBottom: 4 }}>
                      演讲者备注
                    </div>
                    <div style={{ fontSize: 13, color: "var(--m-ink-2)", lineHeight: 1.6, whiteSpace: "pre-wrap" }}>
                      {activeSlide.notes}
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })()
        ) : doc?.kind === "pdf_template" ? (
          (() => {
            const parsed = tryParseJson<MobilePdfTemplateParsed>(draft);
            if (!parsed) {
              return (
                <div style={{ whiteSpace: "pre-wrap", fontSize: 14, lineHeight: 1.65, color: "var(--m-ink)" }}>
                  {draft}
                </div>
              );
            }
            const items = Array.isArray(parsed.items) ? parsed.items : [];
            const subtotal = items.reduce((s, it) => s + (Number(it.qty) || 0) * (Number(it.unitPrice) || 0), 0);
            const taxRate = Number(parsed.taxRate) || 0;
            const total = subtotal + (subtotal * taxRate) / 100;
            const isWeekly = parsed.preset === "weekly_report";
            return (
              <div style={{ display: "flex", flexDirection: "column", gap: 12, userSelect: "text" }}>
                <div className="tp-light-card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, paddingBottom: 10, borderBottom: "1px solid var(--m-border)" }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 10.5, fontWeight: 600, color: "var(--m-ink-3)", letterSpacing: "0.08em" }}>
                        <FileCheck2 size={12} />
                        <span>{parsed.docSubtitle || "A4 VECTOR PDF"}</span>
                      </div>
                      <div style={{ fontSize: 18, fontWeight: 700, marginTop: 3 }}>{parsed.docTitle || doc.title}</div>
                    </div>
                    <div style={{ textAlign: "right", fontSize: 11.5, color: "var(--m-ink-2)", fontVariantNumeric: "tabular-nums" }}>
                      {parsed.docNo && <div style={{ fontWeight: 650, color: "var(--m-ink)" }}>{parsed.docNo}</div>}
                      {parsed.issueDate && <div>{parsed.issueDate}</div>}
                    </div>
                  </div>

                  {(parsed.issuerName || parsed.recipientName) && (
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, fontSize: 12 }}>
                      <div>
                        <div style={{ fontSize: 10.5, color: "var(--m-ink-3)" }}>发起方</div>
                        <div style={{ fontWeight: 600, marginTop: 2 }}>{parsed.issuerName || "—"}</div>
                        {parsed.issuerMeta && <div style={{ fontSize: 11, color: "var(--m-ink-2)", marginTop: 2 }}>{parsed.issuerMeta}</div>}
                      </div>
                      <div>
                        <div style={{ fontSize: 10.5, color: "var(--m-ink-3)" }}>接收方</div>
                        <div style={{ fontWeight: 600, marginTop: 2 }}>{parsed.recipientName || "—"}</div>
                        {parsed.recipientMeta && <div style={{ fontSize: 11, color: "var(--m-ink-2)", marginTop: 2 }}>{parsed.recipientMeta}</div>}
                      </div>
                    </div>
                  )}

                  {parsed.summaryText && (
                    <div style={{ padding: "8px 10px", borderLeft: "2px solid var(--m-ink)", background: "var(--m-card-soft)", fontSize: 12.5, lineHeight: 1.6, whiteSpace: "pre-wrap" }}>
                      {parsed.summaryText}
                    </div>
                  )}

                  {items.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      {items.map((it, idx) => (
                        <div
                          key={it.id ?? idx}
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            gap: 10,
                            paddingBottom: 8,
                            borderBottom: "0.5px solid var(--m-border)",
                            fontSize: 13,
                          }}
                        >
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontWeight: 600 }}>{it.name || `项目 ${idx + 1}`}</div>
                            {it.spec && <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", marginTop: 2 }}>{it.spec}</div>}
                          </div>
                          <div style={{ textAlign: "right", flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>
                            {isWeekly ? (
                              <span style={{ fontWeight: 650 }}>{Math.round(Number(it.qty) || 0)}%</span>
                            ) : (
                              <>
                                <div style={{ fontWeight: 650 }}>
                                  {fmtMobileMoney((Number(it.qty) || 0) * (Number(it.unitPrice) || 0), parsed.currency)}
                                </div>
                                <div style={{ fontSize: 11, color: "var(--m-ink-3)" }}>
                                  {it.qty ?? 0} × {fmtMobileMoney(Number(it.unitPrice) || 0, parsed.currency)}
                                </div>
                              </>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {!isWeekly && (
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", paddingTop: 4, fontVariantNumeric: "tabular-nums" }}>
                      <span style={{ fontSize: 12.5, color: "var(--m-ink-2)" }}>
                        总计 {taxRate > 0 ? `(含税 ${taxRate}%)` : ""}
                      </span>
                      <span style={{ fontSize: 17, fontWeight: 700 }}>{fmtMobileMoney(total, parsed.currency)}</span>
                    </div>
                  )}

                  {parsed.notes && (
                    <div style={{ fontSize: 11.5, color: "var(--m-ink-3)", lineHeight: 1.55, whiteSpace: "pre-wrap", paddingTop: 6, borderTop: "0.5px solid var(--m-border)" }}>
                      {parsed.notes}
                    </div>
                  )}
                </div>
              </div>
            );
          })()
        ) : doc?.kind === "media" ? (
          (() => {
            const sb = tryParseJson<MobileMediaStoryboardParsed>(draft);
            const scenes = Array.isArray(sb?.scenes) ? sb!.scenes : [];
            const characters = Array.isArray(sb?.characters) ? sb!.characters : [];
            const totalSec = scenes.reduce((acc, s) => acc + (Number(s.durationSec) || 0), 0);
            const videoUrl = resolveMobileMediaUrl(sb?.renderedVideo?.url, api.baseUrl);
            const videoBytesLabel = fmtMobileBytes(sb?.renderedVideo?.bytes);
            return (
              <div style={{ display: "flex", flexDirection: "column", gap: 10, userSelect: "text" }}>
                <div className="tp-light-card" style={{ padding: 14, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Clapperboard size={16} />
                    <span style={{ fontSize: 14, fontWeight: 650 }}>{sb?.title || doc.title}</span>
                  </div>
                  <span style={{ fontSize: 11.5, color: "var(--m-ink-3)", fontVariantNumeric: "tabular-nums" }}>
                    {sb?.aspectRatio || "16:9"} · {scenes.length} 镜头 · {totalSec}s
                  </span>
                </div>

                {/* Exported MP4 Video Player Card */}
                {videoUrl ? (
                  <div className="tp-light-card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                        <Video size={14} style={{ color: "#10B981", flexShrink: 0 }} />
                        <span style={{ fontSize: 13, fontWeight: 650, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {sb?.renderedVideo?.filename || "已导出成片 MP4"}
                        </span>
                      </div>
                      <a
                        href={videoUrl}
                        download={sb?.renderedVideo?.filename || `${doc.title || "video"}.mp4`}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: "var(--m-ink)",
                          textDecoration: "none",
                          padding: "4px 10px",
                          borderRadius: 999,
                          border: "0.5px solid var(--m-border)",
                          background: "var(--m-surface)",
                          flexShrink: 0,
                        }}
                      >
                        <Download size={12} /> 下载
                      </a>
                    </div>
                    <video
                      src={videoUrl}
                      controls
                      playsInline
                      style={{
                        width: "100%",
                        maxHeight: 260,
                        borderRadius: 10,
                        background: "#000000",
                        display: "block",
                      }}
                    />
                    {(videoBytesLabel || sb?.renderedVideo?.encoder) && (
                      <div style={{ fontSize: 11, color: "var(--m-ink-3)", fontVariantNumeric: "tabular-nums" }}>
                        {[videoBytesLabel, sb?.renderedVideo?.encoder, sb?.renderedVideo?.durationSec ? `${sb.renderedVideo.durationSec.toFixed(1)}s` : ""]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    )}
                  </div>
                ) : null}

                {/* Character Consistency Chips */}
                {characters.length > 0 ? (
                  <div className="tp-light-card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 600, color: "var(--m-ink-2)" }}>
                      <Users size={13} /> 角色设定 ({characters.length})
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {characters.map((ch, ci) => (
                        <div
                          key={ch.id ?? ci}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 6,
                            padding: "5px 9px",
                            borderRadius: 10,
                            background: "var(--m-card-soft)",
                            border: "0.5px solid var(--m-border)",
                            fontSize: 11.5,
                          }}
                        >
                          <span
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: 999,
                              background: ch.color || "#2563EB",
                              flexShrink: 0,
                            }}
                          />
                          <span style={{ fontWeight: 600 }}>{ch.name || `角色 ${ci + 1}`}</span>
                          {ch.traits ? (
                            <span style={{ color: "var(--m-ink-3)", maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {ch.traits}
                            </span>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {/* Storyboard Scenes */}
                {scenes.map((sc, idx) => {
                  const frameUrl = resolveMobileMediaUrl(sc.assetUrl, api.baseUrl);
                  return (
                    <div key={sc.id ?? idx} className="tp-light-card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 8 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                          <span
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: 999,
                              background: sc.themeColor || "#1E293B",
                              flexShrink: 0,
                            }}
                          />
                          <span style={{ fontSize: 14, fontWeight: 650 }}>
                            {String(idx + 1).padStart(2, "0")}. {sc.title || `分镜 ${idx + 1}`}
                          </span>
                        </div>
                        <span style={{ fontSize: 11.5, color: "var(--m-ink-3)", fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>
                          {sc.durationSec ?? 4}s · {sc.shotType || "Shot"}
                        </span>
                      </div>
                      {frameUrl ? (
                        <img
                          src={frameUrl}
                          alt={sc.title || `分镜 ${idx + 1}`}
                          style={{
                            width: "100%",
                            maxHeight: 200,
                            objectFit: "cover",
                            borderRadius: 10,
                            border: "0.5px solid var(--m-border)",
                          }}
                        />
                      ) : null}
                      {sc.visualPrompt && (
                        <div style={{ fontSize: 12.5, color: "var(--m-ink-2)", lineHeight: 1.55 }}>{sc.visualPrompt}</div>
                      )}
                      {sc.narration && (
                        <div style={{ fontSize: 12.5, color: "var(--m-ink)", paddingTop: 6, borderTop: "0.5px solid var(--m-border)" }}>
                          “{sc.narration}”
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })()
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
            {doc?.kind === "doc" ? (
              // Track 1: structured rich text through the renderer shared with the desktop editor
              <DocRichView markdown={draft} resolveImageSrc={resolveDocImageSrc} />
            ) : (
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
            )}
          </div>
        )}
      </div>
      )}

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
