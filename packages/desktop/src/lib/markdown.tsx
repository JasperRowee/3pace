import { Check, Copy, ExternalLink, FolderOpen } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";

/* Rich, safe Markdown renderer for 3pace chat & docs:
   - GFM tables (| col | col |)
   - Fenced code blocks with language label + one-click Copy button
   - Headings, blockquotes, nested bullet/numbered lists, horizontal rules
   - Bold, italic, strikethrough, inline code
   - Markdown links, bare https:// URLs (opened safely via Electron shell), and clickable /Users/... local paths */

function openUrlSafely(url: string) {
  if (window.threePace?.openExternal) {
    void window.threePace.openExternal(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

function revealPathSafely(absPath: string) {
  if (window.threePace?.revealInFinder) {
    void window.threePace.revealInFinder(absPath);
  }
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };
  return (
    <div
      className="my-2 overflow-hidden rounded-[12px]"
      style={{ background: "var(--bg-panel)", border: "0.5px solid var(--edge-hairline)" }}
    >
      <div
        className="flex h-[30px] items-center justify-between px-3"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)", fontSize: 11, color: "var(--ink-tertiary)" }}
      >
        <span className="font-mono-code">{lang || "code"}</span>
        <button
          type="button"
          onClick={copy}
          className="tp-press inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          style={{ fontSize: 11 }}
        >
          {copied ? <Check size={11} /> : <Copy size={11} />}
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre
        className="font-mono-code"
        style={{
          margin: 0,
          padding: "10px 12px",
          fontSize: 12.5,
          lineHeight: 1.55,
          overflowX: "auto",
          whiteSpace: "pre",
          color: "var(--ink-primary)",
        }}
      >
        {code}
      </pre>
    </div>
  );
}

function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re =
    /(`[^`]+`)|(\*\*[^*]+\*\*)|(~~[^~]+~~)|(\*[^*\s][^*]*\*)|(\[[^\]]+\]\((https?:\/\/[^\s)]+|file:\/\/[^\s)]+)\))|(https?:\/\/[^\s<>()]+)|(\/Users\/[^\s,，。；;)"'`<>]+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = `${keyBase}-${i++}`;
    const tok = m[0];
    if (m[1]) {
      const inner = tok.slice(1, -1);
      if (inner.startsWith("/Users/")) {
        out.push(
          <button
            key={key}
            type="button"
            title="在 Finder 中显示"
            onClick={() => revealPathSafely(inner.replace(/#L\d+.*$/, ""))}
            className="font-mono-code inline-flex items-center gap-1 rounded px-1.5 py-0.5 align-baseline transition-colors hover:bg-[var(--bg-hover)]"
            style={{ background: "var(--bg-subtle)", fontSize: "0.9em", color: "var(--ink-primary)" }}
          >
            <FolderOpen size={11} className="shrink-0 opacity-65" />
            {inner}
          </button>,
        );
      } else {
        out.push(<code key={key}>{inner}</code>);
      }
    } else if (m[2]) {
      out.push(<strong key={key} style={{ fontWeight: 600 }}>{inline(tok.slice(2, -2), key)}</strong>);
    } else if (m[3]) {
      out.push(<del key={key} style={{ opacity: 0.65 }}>{inline(tok.slice(2, -2), key)}</del>);
    } else if (m[4]) {
      out.push(<em key={key}>{tok.slice(1, -1)}</em>);
    } else if (m[5]) {
      const label = tok.slice(1, tok.indexOf("]("));
      const href = m[6]!;
      if (href.startsWith("file:///")) {
        const absPath = decodeURIComponent(href.replace(/^file:\/\//, "").replace(/#L\d+.*$/, ""));
        out.push(
          <button
            key={key}
            type="button"
            title={absPath}
            onClick={() => revealPathSafely(absPath)}
            className="inline-flex items-center gap-1 underline underline-offset-3 opacity-90 hover:opacity-100"
          >
            {label}
          </button>,
        );
      } else {
        out.push(
          <button
            key={key}
            type="button"
            onClick={() => openUrlSafely(href)}
            className="inline-flex items-center gap-0.5 underline underline-offset-3 opacity-90 hover:opacity-100"
          >
            {label}
            <ExternalLink size={11} className="shrink-0 opacity-60" />
          </button>,
        );
      }
    } else if (m[7]) {
      const url = m[7].replace(/[.,;:!?)]+$/, "");
      const trailing = m[7].slice(url.length);
      out.push(
        <button
          key={key}
          type="button"
          onClick={() => openUrlSafely(url)}
          className="inline-flex items-center gap-0.5 underline underline-offset-3 opacity-90 hover:opacity-100 break-all text-left"
        >
          {url}
        </button>,
      );
      if (trailing) out.push(trailing);
    } else if (m[8]) {
      const p = m[8];
      out.push(
        <button
          key={key}
          type="button"
          title="在 Finder 中显示该路径"
          onClick={() => revealPathSafely(p.replace(/#L\d+.*$/, ""))}
          className="font-mono-code inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)]"
          style={{ background: "var(--bg-subtle)", fontSize: "0.9em" }}
        >
          <FolderOpen size={11} className="shrink-0 opacity-65" />
          {p}
        </button>,
      );
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

type ListItem = { indent: number; ordered: boolean; text: string };

function renderList(items: ListItem[], key: string): ReactNode {
  const base = items[0]!.indent;
  const ordered = items[0]!.ordered;
  const groups: { item: ListItem; children: ListItem[] }[] = [];
  for (const it of items) {
    if (it.indent > base && groups.length > 0) groups[groups.length - 1]!.children.push(it);
    else groups.push({ item: it, children: [] });
  }
  const Tag = ordered ? "ol" : "ul";
  return (
    <Tag key={key} style={{ margin: "4px 0", paddingLeft: 22, listStyle: ordered ? "decimal" : "disc" }}>
      {groups.map((g, i) => (
        <li key={`${key}-${i}`} style={{ margin: "3px 0", paddingLeft: 2 }}>
          {inline(g.item.text, `${key}-${i}`)}
          {g.children.length > 0 ? renderList(g.children, `${key}-${i}-c`) : null}
        </li>
      ))}
    </Tag>
  );
}

function splitTableCells(row: string): string[] {
  const trimmed = row.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

function isTableSeparator(row: string): boolean {
  const trimmed = row.trim();
  if (!trimmed.includes("|") && !trimmed.includes("-")) return false;
  const cells = splitTableCells(trimmed);
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let para: string[] = [];
  let list: ListItem[] = [];
  let k = 0;

  const flushPara = () => {
    if (para.length) {
      const key = `p${k++}`;
      blocks.push(
        <p key={key} style={{ margin: "6px 0" }}>
          {para.map((l, i) => (
            <Fragment key={i}>
              {i > 0 ? <br /> : null}
              {inline(l, `${key}-${i}`)}
            </Fragment>
          ))}
        </p>,
      );
      para = [];
    }
  };

  const flushList = () => {
    if (list.length) {
      blocks.push(renderList(list, `l${k++}`));
      list = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = line.match(/^\s*```([\w+-]*)\s*$/);
    if (fence) {
      flushPara();
      flushList();
      const lang = fence[1] ?? "";
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i]!)) code.push(lines[i++]!);
      blocks.push(<CodeBlock key={`c${k++}`} lang={lang} code={code.join("\n")} />);
      continue;
    }

    // GFM Table detection: header line with | followed by | --- | --- |
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      flushPara();
      flushList();
      const headers = splitTableCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().includes("|") && lines[i]!.trim() !== "") {
        rows.push(splitTableCells(lines[i]!));
        i++;
      }
      i--; // step back one line for outer loop
      const tKey = `tbl${k++}`;
      blocks.push(
        <div
          key={tKey}
          className="my-2.5 overflow-x-auto rounded-[10px]"
          style={{ border: "0.5px solid var(--edge-hairline)" }}
        >
          <table className="w-full border-collapse text-left" style={{ fontSize: 13 }}>
            <thead>
              <tr style={{ background: "var(--bg-panel)", borderBottom: "0.5px solid var(--edge-hairline)" }}>
                {headers.map((h, hi) => (
                  <th key={hi} className="px-3 py-2" style={{ fontWeight: 600, color: "var(--ink-primary)" }}>
                    {inline(h, `${tKey}-h-${hi}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri} style={{ borderTop: ri > 0 ? "0.5px solid var(--edge-hairline)" : undefined }}>
                  {headers.map((_, ci) => (
                    <td key={ci} className="px-3 py-1.5" style={{ color: "var(--ink-secondary)" }}>
                      {inline(r[ci] ?? "", `${tKey}-r-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    const blockquote = line.match(/^\s*>\s?(.*)$/);
    if (blockquote) {
      flushPara();
      flushList();
      const qLines: string[] = [blockquote[1]!];
      while (i + 1 < lines.length && /^\s*>\s?/.test(lines[i + 1]!)) {
        i++;
        qLines.push(lines[i]!.replace(/^\s*>\s?/, ""));
      }
      const qKey = `q${k++}`;
      blocks.push(
        <blockquote
          key={qKey}
          style={{
            margin: "8px 0",
            paddingLeft: 12,
            borderLeft: "2px solid var(--edge-strong)",
            color: "var(--ink-secondary)",
          }}
        >
          {qLines.map((ql, qi) => (
            <Fragment key={qi}>
              {qi > 0 ? <br /> : null}
              {inline(ql, `${qKey}-${qi}`)}
            </Fragment>
          ))}
        </blockquote>,
      );
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      flushPara();
      flushList();
      const level = heading[1]!.length;
      blocks.push(
        <div key={`h${k++}`} style={{ margin: "14px 0 6px", fontSize: level <= 2 ? 16 : 14.5, fontWeight: 600 }}>
          {inline(heading[2]!, `h${k}`)}
        </div>,
      );
      continue;
    }
    if (/^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line)) {
      flushPara();
      flushList();
      blocks.push(<hr key={`r${k++}`} style={{ border: 0, borderTop: "0.5px solid var(--edge-strong)", margin: "12px 0" }} />);
      continue;
    }
    const item = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (item) {
      flushPara();
      list.push({ indent: item[1]!.replace(/\t/g, "  ").length, ordered: /\d/.test(item[2]!), text: item[3]! });
      continue;
    }
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    if (list.length && /^\s{2,}/.test(line)) {
      list[list.length - 1]!.text += ` ${line.trim()}`;
      continue;
    }
    flushList();
    para.push(line);
  }
  flushPara();
  flushList();
  return <div className="tp-md">{blocks}</div>;
}
