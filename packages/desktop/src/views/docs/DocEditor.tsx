import type { DocItem } from "@3pace/shared";
import { Button, SegmentedControl } from "@3pace/ui";
import { Bold, Code2, Download, Heading1, Heading2, Info, Printer, Table } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useAppState } from "../../state/AppStateContext.tsx";

function renderMonochromeMarkdown(md: string) {
  const lines = md.split("\n");
  return lines.map((line, i) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("# ")) {
      return (
        <h1 key={i} style={{ fontSize: 21, fontWeight: 700, margin: "14px 0 8px", letterSpacing: "-0.015em" }}>
          {trimmed.slice(2)}
        </h1>
      );
    }
    if (trimmed.startsWith("## ")) {
      return (
        <h2 key={i} style={{ fontSize: 16.5, fontWeight: 650, margin: "12px 0 6px" }}>
          {trimmed.slice(3)}
        </h2>
      );
    }
    if (trimmed.startsWith("> ")) {
      return (
        <blockquote
          key={i}
          className="my-2 rounded-r-md px-3 py-2"
          style={{
            background: "var(--bg-subtle)",
            borderLeft: "2.5px solid var(--ink-primary)",
            fontSize: 13,
            color: "var(--ink-secondary)",
          }}
        >
          {trimmed.slice(2)}
        </blockquote>
      );
    }
    if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
      return (
        <li key={i} className="ml-5 list-disc" style={{ fontSize: 13.5, lineHeight: 1.65 }}>
          {trimmed.slice(2)}
        </li>
      );
    }
    if (trimmed.startsWith("|")) {
      return (
        <div
          key={i}
          className="font-mono-code px-2 py-1"
          style={{
            background: "var(--bg-panel)",
            borderBottom: "0.5px solid var(--edge-hairline)",
            fontSize: 12,
          }}
        >
          {trimmed}
        </div>
      );
    }
    if (!trimmed) return <div key={i} style={{ height: 8 }} />;
    return (
      <p key={i} style={{ fontSize: 13.5, lineHeight: 1.7, margin: "4px 0", color: "var(--ink-primary)" }}>
        {line}
      </p>
    );
  });
}

export function DocEditor({ doc }: { doc: DocItem }) {
  const { updateDocOptimistic, setDocsSelectionLabel } = useAppState();
  const [mode, setMode] = useState<"split" | "edit" | "preview">("split");
  const [text, setText] = useState(doc.content);
  const taRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setText(doc.content);
    setDocsSelectionLabel("全文");
  }, [doc.id, doc.content, setDocsSelectionLabel]);

  const insertSnippet = (snippet: string) => {
    const el = taRef.current;
    const next = el
      ? `${text.slice(0, el.selectionStart)}${snippet}${text.slice(el.selectionEnd)}`
      : `${text}\n${snippet}`;
    setText(next);
    void updateDocOptimistic(doc.id, { content: next });
  };

  const handleExportMarkdown = () => {
    const blob = new Blob([text], { type: "text/markdown;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(doc.title || "document").trim()}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handlePrintPdf = () => {
    window.print();
  };

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <style>{`
        @media print {
          body * {
            visibility: hidden !important;
          }
          .tp-doc-print-area,
          .tp-doc-print-area * {
            visibility: visible !important;
          }
          .tp-doc-print-area {
            display: block !important;
            position: fixed !important;
            top: 0 !important;
            left: 0 !important;
            width: 100% !important;
            height: auto !important;
            overflow: visible !important;
            padding: 24px 32px !important;
            background: #ffffff !important;
            color: #111111 !important;
          }
        }
      `}</style>
      {/* Monochrome Formatting Bar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5"
        style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex flex-wrap items-center gap-1">
          <Button size="xs" variant="ghost" onClick={() => insertSnippet("\n# 一级标题\n")}>
            <Heading1 size={13} /> H1
          </Button>
          <Button size="xs" variant="ghost" onClick={() => insertSnippet("\n## 二级小节\n")}>
            <Heading2 size={13} /> H2
          </Button>
          <Button size="xs" variant="ghost" onClick={() => insertSnippet(" **重点文字** ")}>
            <Bold size={12.5} /> 加粗
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => insertSnippet("\n| 字段 | 说明 | 状态 |\n| --- | --- | --- |\n| 结算单 | 已核对 | OK |\n")}
          >
            <Table size={12.5} /> 表格
          </Button>
          <Button size="xs" variant="ghost" onClick={() => insertSnippet("\n> 提示块：在此填写关键业务约束与校验结论\n")}>
            <Info size={12.5} /> 提示块
          </Button>
          <Button size="xs" variant="ghost" onClick={() => insertSnippet("\n```ts\nconst verified = true;\n```\n")}>
            <Code2 size={12.5} /> 代码块
          </Button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="xs" variant="secondary" onClick={handleExportMarkdown}>
            <Download size={12} /> 导出 Markdown (.md)
          </Button>
          <Button size="xs" variant="secondary" onClick={handlePrintPdf}>
            <Printer size={12} /> 打印 / 导出 PDF
          </Button>
          <SegmentedControl
            value={mode}
            onChange={setMode}
            options={[
              { value: "edit", label: "编辑" },
              { value: "split", label: "分栏" },
              { value: "preview", label: "预览" },
            ]}
          />
        </div>
      </div>

      <div className="flex flex-1 min-h-0 overflow-hidden">
        {mode !== "preview" ? (
          <textarea
            ref={taRef}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              void updateDocOptimistic(doc.id, { content: e.target.value });
            }}
            onSelect={(e) => {
              const t = e.currentTarget;
              if (t.selectionStart !== t.selectionEnd) {
                const startLine = text.slice(0, t.selectionStart).split("\n").length;
                const endLine = text.slice(0, t.selectionEnd).split("\n").length;
                setDocsSelectionLabel(`L${startLine}-L${endLine}`);
              }
            }}
            placeholder="输入 Markdown 文档内容…"
            className="font-mono-code flex-1 resize-none border-0 p-6 outline-none"
            style={{
              background: "var(--bg-canvas)",
              color: "var(--ink-primary)",
              fontSize: 13,
              lineHeight: 1.68,
              borderRight: mode === "split" ? "0.5px solid var(--edge-hairline)" : undefined,
            }}
          />
        ) : null}

        <div
          className={`tp-doc-print-area flex-1 overflow-y-auto px-8 py-6 ${mode === "edit" ? "hidden" : ""}`}
          style={{ background: "var(--bg-canvas)" }}
        >
          <div className="mx-auto max-w-[680px]">
            <div className="hidden print:block mb-4 pb-2" style={{ borderBottom: "1px solid #d4d4d4" }}>
              <div style={{ fontSize: 22, fontWeight: 700 }}>{doc.title}</div>
            </div>
            {renderMonochromeMarkdown(text)}
          </div>
        </div>
      </div>
    </div>
  );
}
