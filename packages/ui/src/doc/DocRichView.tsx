/**
 * Read-only structured renderer for markdown docs, shared by desktop and mobile
 * (packages/mobile/src/screens/DocAndCodeViewer.tsx doc view).
 *
 * Same markdown-it configuration and render primitives (KaTeX / Mermaid / highlighted code) as the editor.
 * Tokens → React elements only: no markdown is ever turned into an HTML string; raw HTML is shown as source;
 * links / images pass the same allowlists as the editor. Finished blocks are memoised by their source, so an
 * update re-renders only the blocks that changed.
 */
import { Fragment, memo, useMemo, type ReactNode } from "react";
import type { Token } from "markdown-it";
import { isSafeHref, isSafeImageSrc } from "./extensions";
import { splitMarkdownBlocks } from "./markdown/blocks";
import { CodeView } from "./render/CodeView";
import { KatexView } from "./render/KatexView";
import { MermaidView } from "./render/MermaidView";
import "./render/doc-render.css";

export interface DocRichViewProps {
  markdown: string;
  className?: string;
  /** map a (safe) image src to a loadable URL, e.g. add the API origin / auth token on mobile */
  resolveImageSrc?: (src: string) => string | null;
}

interface Ctx {
  resolveImageSrc?: (src: string) => string | null;
}

function renderInline(tokens: Token[], ctx: Ctx, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  const stack: Array<{ tag: string; props: Record<string, unknown>; children: ReactNode[] }> = [];
  const push = (node: ReactNode) => (stack.length ? stack[stack.length - 1]!.children : out).push(node);
  tokens.forEach((t, i) => {
    const key = `${keyBase}-${i}`;
    switch (t.type) {
      case "text":
      case "html_inline":
        push(t.content);
        return;
      case "softbreak":
        push(" ");
        return;
      case "hardbreak":
        push(<br key={key} />);
        return;
      case "code_inline":
        push(<code key={key}>{t.content}</code>);
        return;
      case "math_inline":
        push(<KatexView key={key} latex={t.content} display={false} />);
        return;
      case "image": {
        const src = String(t.attrGet("src") ?? "");
        const alt = t.children?.map((c) => c.content).join("") ?? t.content;
        const resolved = isSafeImageSrc(src) ? (ctx.resolveImageSrc ? ctx.resolveImageSrc(src) : src) : null;
        push(resolved ? <img key={key} src={resolved} alt={alt} loading="lazy" referrerPolicy="no-referrer" /> : `[${alt || "图片"}]`);
        return;
      }
      default:
        break;
    }
    if (t.nesting === 1) {
      const props: Record<string, unknown> = {};
      let tag = t.tag;
      if (t.type === "link_open") {
        const href = String(t.attrGet("href") ?? "");
        if (isSafeHref(href)) Object.assign(props, { href, target: "_blank", rel: "noopener noreferrer nofollow" });
        else tag = "span";
      }
      stack.push({ tag, props, children: [] });
    } else if (t.nesting === -1) {
      const frame = stack.pop();
      if (!frame) return;
      const Tag = frame.tag as "span";
      push(
        <Tag key={key} {...frame.props}>
          {frame.children}
        </Tag>,
      );
    }
  });
  while (stack.length) {
    const frame = stack.pop()!;
    push(<Fragment key={`${keyBase}-u${stack.length}`}>{frame.children}</Fragment>);
  }
  return out;
}

function alignOf(t: Token): "left" | "right" | "center" | undefined {
  const m = /text-align:\s*(left|right|center)/.exec(String(t.attrGet("style") ?? ""));
  return (m?.[1] as "left" | "right" | "center" | undefined) ?? undefined;
}

function renderBlocks(tokens: Token[], ctx: Ctx, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  const stack: Array<{ token: Token; children: ReactNode[] }> = [];
  const push = (node: ReactNode) => (stack.length ? stack[stack.length - 1]!.children : out).push(node);
  tokens.forEach((t, i) => {
    const key = `${keyBase}-${i}`;
    if (t.nesting === 1) {
      stack.push({ token: t, children: [] });
      return;
    }
    if (t.nesting === -1) {
      const frame = stack.pop();
      if (!frame) return;
      const open = frame.token;
      const kids = frame.children;
      switch (open.type) {
        case "paragraph_open":
          push(open.hidden ? <Fragment key={key}>{kids}</Fragment> : <p key={key}>{kids}</p>);
          return;
        case "heading_open": {
          const H = open.tag as "h1";
          push(<H key={key}>{kids}</H>);
          return;
        }
        case "blockquote_open":
          push(<blockquote key={key}>{kids}</blockquote>);
          return;
        case "bullet_list_open":
          push(<ul key={key}>{kids}</ul>);
          return;
        case "ordered_list_open":
          push(
            <ol key={key} start={Number(open.attrGet("start")) || undefined}>
              {kids}
            </ol>,
          );
          return;
        case "list_item_open":
          push(<li key={key}>{kids}</li>);
          return;
        case "task_list_open":
          push(
            <ul key={key} className="tp-doc-tasks">
              {kids}
            </ul>,
          );
          return;
        case "task_item_open": {
          const checked = open.attrGet("checked") === "true";
          push(
            <li key={key} data-checked={checked ? "true" : "false"}>
              <input type="checkbox" checked={checked} disabled readOnly aria-label={checked ? "已完成" : "未完成"} />
              <div>{kids}</div>
            </li>,
          );
          return;
        }
        case "table_open":
          push(
            <div key={key} className="tp-doc-table-wrap">
              <table>{kids}</table>
            </div>,
          );
          return;
        case "thead_open":
          push(<thead key={key}>{kids}</thead>);
          return;
        case "tbody_open":
          push(<tbody key={key}>{kids}</tbody>);
          return;
        case "tr_open":
          push(<tr key={key}>{kids}</tr>);
          return;
        case "th_open":
          push(
            <th key={key} style={{ textAlign: alignOf(open) }}>
              {kids}
            </th>,
          );
          return;
        case "td_open":
          push(
            <td key={key} style={{ textAlign: alignOf(open) }}>
              {kids}
            </td>,
          );
          return;
        default:
          push(<Fragment key={key}>{kids}</Fragment>);
          return;
      }
    }
    switch (t.type) {
      case "inline":
        push(<Fragment key={key}>{renderInline(t.children ?? [], ctx, key)}</Fragment>);
        return;
      case "fence":
      case "code_block": {
        const lang = t.type === "fence" ? t.info.trim().split(/\s+/)[0] || null : null;
        const code = t.content.replace(/\n$/, "");
        push(
          lang === "mermaid" ? (
            <div key={key}>
              <CodeView code={code} language={null} />
              <MermaidView source={code} />
            </div>
          ) : (
            <CodeView key={key} code={code} language={lang} />
          ),
        );
        return;
      }
      case "math_block":
        push(<KatexView key={key} latex={t.content} display />);
        return;
      case "html_block":
        push(
          <pre key={key} className="tp-doc-raw">
            {t.content.replace(/\n$/, "")}
          </pre>,
        );
        return;
      case "hr":
        push(<hr key={key} />);
        return;
      default:
        return;
    }
  });
  return out;
}

const BlockView = memo(
  function BlockView({ tokens, ctx, k }: { src: string; tokens: Token[]; ctx: Ctx; k: string }) {
    return <>{renderBlocks(tokens, ctx, k)}</>;
  },
  (a, b) => a.src === b.src && a.ctx === b.ctx,
);

export function DocRichView({ markdown, className, resolveImageSrc }: DocRichViewProps) {
  const ctx = useMemo<Ctx>(() => ({ resolveImageSrc }), [resolveImageSrc]);
  const split = useMemo(() => splitMarkdownBlocks(markdown), [markdown]);
  return (
    <div className={className ? `tp-doc-rich ${className}` : "tp-doc-rich"} data-doc-rich="">
      {split.blocks.map((b, i) => (
        <BlockView key={`${i}:${b.src.length}`} k={`b${i}`} src={b.src} tokens={split.groups[i]!} ctx={ctx} />
      ))}
    </div>
  );
}
