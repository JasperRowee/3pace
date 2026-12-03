import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Markdown } from "../../lib/markdown.tsx";

const MemoMarkdownBlock = memo(function MemoMarkdownBlock({ text }: { text: string }) {
  return <Markdown text={text} />;
});

/**
 * Splits Markdown into completed top-level blocks (separated by blank lines outside
 * fenced code blocks) and the trailing active block currently being streamed.
 */
function splitStreamingMarkdownBlocks(text: string): { completed: string[]; active: string } {
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const completed: string[] = [];
  let current: string[] = [];
  let inFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      current.push(line);
      continue;
    }

    if (!inFence && line.trim() === "") {
      if (current.length > 0) {
        completed.push(current.join("\n"));
        current = [];
      }
      continue;
    }

    current.push(line);
  }

  return {
    completed,
    active: current.join("\n"),
  };
}

function isPlainProseBlock(block: string): boolean {
  if (!block || block.includes("\n")) return false;
  if (/^\s*(?:```|#{1,4}\s|>\s?|[-*+]\s|\d+[.)]\s|\|)/.test(block)) return false;
  if (/[`*_~[\]]|https?:\/\/|\/Users\//.test(block)) return false;
  return true;
}

function advanceToWordBoundary(text: string, fromLen: number, rawNextLen: number): number {
  const targetLen = text.length;
  let next = Math.min(targetLen, Math.max(fromLen + 1, rawNextLen));

  // Never split a UTF-16 surrogate pair (emoji, astral CJK)
  if (next < targetLen) {
    const code = text.charCodeAt(next - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      next += 1;
    }
  }

  // Complete a short ASCII word rather than cutting mid-word
  if (next < targetLen && /[A-Za-z0-9]/.test(text[next - 1] ?? "") && /[A-Za-z0-9]/.test(text[next] ?? "")) {
    const maxSnap = Math.min(targetLen, next + 6);
    let probe = next;
    while (probe < maxSnap && /[A-Za-z0-9]/.test(text[probe] ?? "")) {
      probe += 1;
    }
    if (probe < targetLen && !/[A-Za-z0-9]/.test(text[probe] ?? "")) {
      next = probe;
    }
  }

  return Math.min(targetLen, next);
}

export interface StreamingMarkdownProps {
  text: string;
  isStreaming?: boolean;
}

export function StreamingMarkdown({ text, isStreaming = false }: StreamingMarkdownProps) {
  const [revealState, setRevealState] = useState<{
    displayedLen: number;
    prevLen: number;
    tick: number;
  }>(() => ({
    displayedLen: isStreaming && text.length <= 24 ? 0 : text.length,
    prevLen: isStreaming && text.length <= 24 ? 0 : text.length,
    tick: 0,
  }));

  const targetTextRef = useRef(text);
  targetTextRef.current = text;
  const displayedLenRef = useRef(revealState.displayedLen);
  displayedLenRef.current = revealState.displayedLen;
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isStreaming) {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      displayedLenRef.current = text.length;
      setRevealState((prev) =>
        prev.displayedLen === text.length && prev.prevLen === text.length
          ? prev
          : { displayedLen: text.length, prevLen: text.length, tick: prev.tick },
      );
      return;
    }

    // If text was replaced with shorter text, snap immediately
    if (text.length < displayedLenRef.current) {
      displayedLenRef.current = text.length;
      setRevealState((prev) => ({
        displayedLen: text.length,
        prevLen: text.length,
        tick: prev.tick + 1,
      }));
      return;
    }

    if (displayedLenRef.current >= text.length) return;
    if (rafRef.current !== null) return;

    const stepFrame = () => {
      const target = targetTextRef.current;
      const cur = displayedLenRef.current;
      const backlog = target.length - cur;

      if (backlog <= 0) {
        rafRef.current = null;
        return;
      }

      const rawStep =
        backlog <= 6
          ? 1
          : backlog <= 24
            ? Math.ceil(backlog * 0.22)
            : backlog <= 96
              ? Math.ceil(backlog * 0.28)
              : Math.ceil(backlog * 0.4);

      const nextLen = advanceToWordBoundary(target, cur, cur + rawStep);
      displayedLenRef.current = nextLen;
      setRevealState((prev) => ({
        displayedLen: nextLen,
        prevLen: cur,
        tick: prev.tick + 1,
      }));

      if (nextLen < targetTextRef.current.length) {
        rafRef.current = window.requestAnimationFrame(stepFrame);
      } else {
        rafRef.current = null;
      }
    };

    rafRef.current = window.requestAnimationFrame(stepFrame);
  }, [text, isStreaming]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  const visibleText = isStreaming ? text.slice(0, revealState.displayedLen) : text;

  const { completed, active } = useMemo(
    () => (isStreaming ? splitStreamingMarkdownBlocks(visibleText) : { completed: [], active: "" }),
    [isStreaming, visibleText],
  );

  if (!isStreaming) {
    return <Markdown text={text} />;
  }

  const freshChunkLen = Math.max(0, revealState.displayedLen - revealState.prevLen);
  const canFadeInlineTail =
    freshChunkLen > 0 && freshChunkLen < active.length && isPlainProseBlock(active);

  return (
    <div className="tp-stream-md">
      {completed.map((block, idx) => (
        <MemoMarkdownBlock key={idx} text={block} />
      ))}
      {active ? (
        canFadeInlineTail ? (
          <div className="tp-md">
            <p style={{ margin: "6px 0" }}>
              {active.slice(0, active.length - freshChunkLen)}
              <span key={revealState.tick} className="tp-stream-fade">
                {active.slice(active.length - freshChunkLen)}
              </span>
            </p>
          </div>
        ) : (
          <div key={`active-${completed.length}`} className="tp-stream-fade">
            <Markdown text={active} />
          </div>
        )
      ) : null}
    </div>
  );
}
