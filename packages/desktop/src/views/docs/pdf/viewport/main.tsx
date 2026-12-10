/**
 * Real-browser fixture (Track 7) driven by ./pdf-viewport.mjs in headless Chrome:
 *   ?view=reader   — the real EditorShell + PdfFileViewer (pdf.js pages, text layer, search, page jump) on a
 *                    multi-page fixture PDF; used for the narrow-window (640px) PDF toolbar check.
 *   ?view=template — the real PdfTemplateEditor with a cross-page table + margins + header / footer; used to
 *                    check that the sandboxed preview pages == the printed PDF pages.
 */
import { createRoot } from "react-dom/client";
import type { DocItem } from "@3pace/shared";
import "../../../../styles.css";
import { EditorShell } from "../../shell/EditorShell";
import { PdfFileViewer } from "../../PdfFileViewer";
import { PdfTemplateEditor } from "../../PdfTemplateEditor";

const params = new URLSearchParams(window.location.search);
const theme = params.get("theme") === "dark" ? "dark" : "light";
const view = params.get("view") === "template" ? "template" : "reader";
document.documentElement.dataset.theme = theme;
document.documentElement.classList.toggle("dark", theme === "dark");
document.body.style.margin = "0";

const rows = Array.from({ length: 48 }, (_, i) => `<tr><td>物料 ${i + 1}</td><td style="text-align:right">${(i + 1) * 3}</td></tr>`).join("");
const templateHtml = `<!DOCTYPE html><html><head><title>采购合同</title><style>
body{font-family:-apple-system,"PingFang SC",sans-serif;font-size:13px;color:#111}
h1{font-size:22px;margin:0 0 12px}
table{width:100%;border-collapse:collapse}
th,td{border-bottom:0.5px solid #ccc;padding:6px 4px;text-align:left}
p{line-height:1.7;margin:10px 0}
</style></head><body>
<h1>采购合同 · {{客户}}</h1>
<p>${"本合同由双方在平等自愿基础上签订，约定如下条款。".repeat(6)}</p>
<table><thead><tr><th>品名</th><th style="text-align:right">数量</th></tr></thead><tbody>${rows}</tbody></table>
<p>${"付款方式：验收合格后三十日内付清。".repeat(5)}</p>
<p>签署页：甲方 ______ 乙方 ______</p>
</body></html>`;

const base = { ownerId: "u_me", ownerName: "我", visibility: "private", grants: [], createdAt: 1, updatedAt: 1 };
const readerDoc = {
  ...base,
  id: "doc_pdf_viewport",
  kind: "pdf",
  title: "超长的 PDF 文件标题 · 年度财务审计报告（含附注与补充资料）".repeat(3),
  content: "",
  pdfUrl: `${window.location.origin}/fixture.pdf`,
  pdfFileName: "fixture.pdf",
} as unknown as DocItem;
const templateDoc = {
  ...base,
  id: "doc_tpl_viewport",
  kind: "pdf_template",
  title: "采购合同模板",
  content: JSON.stringify({
    version: 1,
    mode: "custom_html",
    customHtml: templateHtml,
    preset: "invoice",
    layout: { v: 1, marginsMm: { top: 18, right: 16, bottom: 18, left: 16 }, headerText: "ACME 采购合同", footerText: "机密", variables: { 客户: "ACME 有限公司" } },
  }),
} as unknown as DocItem;

function App() {
  const doc = view === "template" ? templateDoc : readerDoc;
  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column", background: "var(--bg-canvas)" }}>
      <EditorShell
        docId={doc.id}
        editorKind={view === "template" ? "pdf_template" : "file"}
        kindLabel="PDF"
        title={doc.title}
        titleEditable={false}
        readOnly={false}
        save={{ status: "saved" }}
        history={{ canUndo: false, canRedo: false, onUndo: () => {}, onRedo: () => {} }}
        headVersionId={null}
        pendingReviewCount={0}
        aiPanelOpen={false}
        treeOpen
        onTitleCommit={() => {}}
        onToggleTree={() => {}}
        onBack={() => {}}
        onToggleAi={() => {}}
        onOpenVersions={() => {}}
        moreActions={[]}
      >
        {view === "template" ? <PdfTemplateEditor doc={doc} /> : <PdfFileViewer doc={doc} />}
      </EditorShell>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
(window as unknown as { __fixtureReady: boolean }).__fixtureReady = true;
