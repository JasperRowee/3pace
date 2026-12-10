/**
 * Real terminal: xterm.js on top of the PTY session API (`/api/ide/terminal/sessions`). Output is pushed over the
 * resumable SSE `/stream` endpoint and xterm grid changes (FitAddon on container resize) are synced to the PTY.
 * Every keystroke goes straight to the PTY (full ANSI, cursor apps, Ctrl+C, CJK width) — no line-input box.
 * Security: links open only for http(s) with noopener; no OSC 52 clipboard addon; AI can only *read* the
 * text the user selected (「报错发给 AI」), never type into the shell.
 */
import type { EditorSelectionCapsule } from "@3pace/shared";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { RotateCcw, Sparkles, Square, Terminal as TerminalIcon, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { buildCodeCapsule } from "../ai/selectionCapsule.ts";
import { openPtyEventStream, resizePtySession } from "./ptyHttp.ts";
import { type PtyApi, type PtyStatus, type ResolvedPtyApi, StreamingPtyTransport } from "./ptyTransport.ts";
import { buildTerminalTheme, cssTokenReader } from "./terminalTheme.ts";

export function isSafeTerminalLink(uri: string): boolean {
  try {
    const u = new URL(uri);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** Fill in the streaming/resize calls with the built-in HTTP client when the host api predates them. */
export function resolvePtyApi(api: PtyApi): ResolvedPtyApi {
  return {
    ...api,
    stream: api.stream ? api.stream.bind(api) : (id, after, handlers) => openPtyEventStream(id, after, handlers),
    resize: api.resize ? api.resize.bind(api) : (id, cols, rows) => resizePtySession(id, cols, rows),
  };
}

export interface TerminalPaneProps {
  cwd: string;
  api: PtyApi;
  onSendToAi?: (capsule: EditorSelectionCapsule) => void;
  onClose?: () => void;
  height?: number;
}

const iconBtn =
  "tp-press inline-flex h-6 items-center gap-1 rounded-[7px] border-0 bg-transparent px-1.5 text-[11px] cursor-pointer transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40";

export function TerminalPane({ cwd, api, onSendToAi, onClose, height = 226 }: TerminalPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const transportRef = useRef<StreamingPtyTransport | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const [status, setStatus] = useState<PtyStatus>({ alive: false, exitCode: null, error: null, connecting: true, cwd });
  const [generation, setGeneration] = useState(0);
  const apiRef = useRef(api);
  apiRef.current = api;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const read = cssTokenReader(host);
    const term = new Terminal({
      // canvas measuring needs a concrete font stack, so resolve the token instead of passing var()
      fontFamily: read("--font-mono") || "'SF Mono', Menlo, monospace",
      fontSize: 12,
      lineHeight: 1.25,
      scrollback: 5000,
      cursorBlink: true,
      allowProposedApi: false,
      theme: buildTerminalTheme(read),
      linkHandler: {
        activate: (_event: unknown, uri: string) => {
          if (isSafeTerminalLink(uri)) window.open(uri, "_blank", "noopener,noreferrer");
        },
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    try {
      fit.fit();
    } catch {
      // not laid out yet (tests / hidden drawer)
    }
    termRef.current = term;
    fitRef.current = fit;

    const transport = new StreamingPtyTransport(resolvePtyApi(apiRef.current), {
      onData: (data) => term.write(data),
      onStatus: setStatus,
      onReset: () => term.reset(),
    });
    transportRef.current = transport;
    const input = term.onData((data) => transport.write(data));
    // xterm fires onResize whenever fit() changes the grid; the transport debounces and skips unchanged sizes
    const sizeSync = term.onResize(({ cols, rows }) => transport.resize(cols, rows));
    transport.resize(term.cols, term.rows);
    void transport.start(cwd || undefined);

    const ro =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            try {
              fit.fit();
            } catch {
              // ignore
            }
          })
        : null;
    ro?.observe(host);

    return () => {
      ro?.disconnect();
      input.dispose();
      sizeSync.dispose();
      void transport.dispose();
      term.dispose();
      termRef.current = null;
      transportRef.current = null;
    };
  }, [cwd, generation]);

  const sendSelectionToAi = useCallback(() => {
    const text = termRef.current?.getSelection() ?? "";
    if (!text.trim() || !onSendToAi) return;
    onSendToAi(buildCodeCapsule({ source: "terminal", cwd: status.cwd || cwd, text }));
  }, [cwd, onSendToAi, status.cwd]);

  const dot = status.connecting ? "var(--status-warning)" : status.alive ? "var(--status-online)" : "var(--status-danger)";

  return (
    <div
      className="flex shrink-0 flex-col overflow-hidden"
      style={{ height, background: "var(--bg-canvas)", borderTop: "0.5px solid var(--edge-strong)" }}
    >
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 px-3" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex shrink-0 items-center gap-1.5 text-[11.5px] font-semibold" style={{ color: "var(--ink-primary)" }}>
            <TerminalIcon size={12.5} />
            终端
          </span>
          <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: dot }} title={status.alive ? "运行中" : "已退出"} />
          <span className="font-mono-code truncate text-[10.5px]" style={{ color: "var(--ink-muted)" }}>
            {status.cwd || cwd}
          </span>
          {!status.alive && status.exitCode !== null ? (
            <span className="tp-tabular text-[11px]" style={{ color: "var(--status-danger)" }}>
              已退出 (code {status.exitCode})
            </span>
          ) : null}
          {status.error ? (
            <span className="truncate text-[11px]" style={{ color: "var(--status-danger)" }}>
              {status.error}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5" style={{ color: "var(--ink-secondary)" }}>
          {onSendToAi ? (
            <button type="button" data-testid="terminal-send-ai" className={iconBtn} style={{ color: "var(--ink-secondary)" }} onClick={sendSelectionToAi} title="选中终端报错后发给 AI">
              <Sparkles size={11.5} />
              报错发给 AI
            </button>
          ) : null}
          <button type="button" className={iconBtn} style={{ color: "var(--ink-secondary)" }} disabled={!status.alive} onClick={() => void transportRef.current?.interrupt()} title="发送 Ctrl+C">
            <Square size={9.5} />
            Ctrl+C
          </button>
          <button type="button" className={iconBtn} style={{ color: "var(--ink-secondary)" }} onClick={() => setGeneration((g) => g + 1)} title="重启终端会话">
            <RotateCcw size={11} />
          </button>
          <button type="button" className={iconBtn} style={{ color: "var(--ink-tertiary)" }} onClick={() => termRef.current?.clear()} title="清屏">
            <Trash2 size={11} />
          </button>
          {onClose ? (
            <button type="button" className={iconBtn} style={{ color: "var(--ink-tertiary)" }} onClick={onClose} title="收起终端 (⌘`)">
              <X size={12} />
            </button>
          ) : null}
        </div>
      </div>
      <div ref={hostRef} className="min-h-0 flex-1 overflow-hidden px-2 py-1" onClick={() => termRef.current?.focus()} />
    </div>
  );
}
