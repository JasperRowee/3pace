import { cn } from "@3pace/ui";
import { CornerDownLeft, Loader2, RotateCcw, Square, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { desktopApi } from "../../lib/api.ts";

interface AnsiSegment {
  text: string;
  color?: string;
  bold?: boolean;
  dim?: boolean;
}

const ANSI_FG_COLORS: Record<number, string> = {
  30: "#52525b",
  31: "#ef4444",
  32: "#22c55e",
  33: "#eab308",
  34: "#3b82f6", // tp-allow-color: ANSI terminal palette (content color)
  35: "#a855f7",
  36: "#06b6d4",
  37: "var(--ink-primary)",
  90: "#71717a",
  91: "#f87171",
  92: "#4ade80",
  93: "#facc15",
  94: "#60a5fa", // tp-allow-color: ANSI terminal palette (content color)
  95: "#c084fc",
  96: "#22d3ee",
  97: "var(--ink-primary)",
};

function stripNonSgrEscapes(raw: string): string {
  // Remove OSC sequences (\x1b]...(\x07|\x1b\\)) and non-SGR CSI sequences
  return raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[A-LN-Za-ln-z]/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "");
}

function parseAnsiLine(line: string): AnsiSegment[] {
  const cleaned = stripNonSgrEscapes(line);
  const regex = /\x1b\[([0-9;]*)m/g;
  const segments: AnsiSegment[] = [];
  let lastIndex = 0;
  let color: string | undefined;
  let bold = false;
  let dim = false;

  let match: RegExpExecArray | null;
  while ((match = regex.exec(cleaned)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: cleaned.slice(lastIndex, match.index), color, bold, dim });
    }
    const codes = (match[1] || "0")
      .split(";")
      .map((n) => Number.parseInt(n || "0", 10));
    for (const code of codes) {
      if (code === 0) {
        color = undefined;
        bold = false;
        dim = false;
      } else if (code === 1) {
        bold = true;
      } else if (code === 2) {
        dim = true;
      } else if (code === 22) {
        bold = false;
        dim = false;
      } else if (code === 39) {
        color = undefined;
      } else if (ANSI_FG_COLORS[code]) {
        color = ANSI_FG_COLORS[code];
      }
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < cleaned.length) {
    segments.push({ text: cleaned.slice(lastIndex), color, bold, dim });
  }
  return segments.length > 0 ? segments : [{ text: "" }];
}

export interface LivePtyTerminalPanelProps {
  threadId: string;
  cwd?: string;
  active?: boolean;
  pendingCommand?: { id: number; command: string } | null;
  onConsumePendingCommand?: () => void;
}

export function LivePtyTerminalPanel({
  threadId,
  cwd,
  active = true,
  pendingCommand,
  onConsumePendingCommand,
}: LivePtyTerminalPanelProps) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [alive, setAlive] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outputLines, setOutputLines] = useState<string[]>([]);
  const [cmdInput, setCmdInput] = useState("");
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);

  const sessionIdRef = useRef<string | null>(null);
  sessionIdRef.current = sessionId;
  const aliveRef = useRef(false);
  aliveRef.current = alive;
  const seqRef = useRef(0);
  const lastConsumedCmdIdRef = useRef<number | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const appendText = useCallback((chunk: string) => {
    const normalized = stripNonSgrEscapes(chunk);
    if (!normalized) return;
    setOutputLines((prev) => {
      const parts = normalized.split("\n");
      const next = prev.length > 0 ? [...prev] : [""];
      next[next.length - 1] = (next[next.length - 1] ?? "") + (parts[0] ?? "");
      for (let i = 1; i < parts.length; i += 1) {
        next.push(parts[i] ?? "");
      }
      return next.length > 500 ? next.slice(-500) : next;
    });
  }, []);

  const startPromiseRef = useRef<Promise<string | null> | null>(null);
  const attemptedThreadRef = useRef<string | null>(null);

  const startSession = useCallback(
    async (force = false): Promise<string | null> => {
      if (!force && startPromiseRef.current) {
        return startPromiseRef.current;
      }
      if (!force && sessionIdRef.current && aliveRef.current) {
        return sessionIdRef.current;
      }

      const promise = (async (): Promise<string | null> => {
        setConnecting(true);
        setError(null);
        setExitCode(null);

        const oldId = sessionIdRef.current;
        if (oldId) {
          sessionIdRef.current = null;
          setSessionId(null);
          void desktopApi.closeIdeTerminalSession(oldId);
        }

        seqRef.current = 0;
        const res = await desktopApi.createIdeTerminalSession(cwd || undefined);
        setConnecting(false);
        if (res.ok && res.session) {
          sessionIdRef.current = res.session.id;
          aliveRef.current = Boolean(res.session.alive);
          setSessionId(res.session.id);
          setAlive(Boolean(res.session.alive));
          setOutputLines([
            `\x1b[90m$ 持久化 PTY 终端已连接 (${res.session.id.slice(0, 8)})${res.session.cwd ? ` · ${res.session.cwd}` : ""}\x1b[0m`,
            "",
          ]);
          return res.session.id;
        }
        setAlive(false);
        setError(res.error || "无法启动本机 PTY 终端会话");
        return null;
      })();

      startPromiseRef.current = promise;
      try {
        return await promise;
      } finally {
        if (startPromiseRef.current === promise) {
          startPromiseRef.current = null;
        }
      }
    },
    [cwd],
  );

  // Auto-start PTY session ONCE per (active, threadId) transition (no connecting dep -> zero reconnect loop)
  useEffect(() => {
    if (!active) {
      attemptedThreadRef.current = null;
      return;
    }
    if (attemptedThreadRef.current === threadId) return;
    attemptedThreadRef.current = threadId;
    if (!sessionIdRef.current) {
      void startSession();
    }
  }, [active, threadId, startSession]);

  // Poll PTY output every 350ms while active and session exists
  useEffect(() => {
    if (!active || !sessionId) return;
    let cancelled = false;
    const poll = async () => {
      if (cancelled) return;
      const res = await desktopApi.pollIdeTerminalOutput(sessionId, seqRef.current);
      if (cancelled) return;
      if (res.ok) {
        if (res.chunks.length > 0) {
          const combined = res.chunks.map((c) => c.data).join("");
          appendText(combined);
        }
        if (res.latestSeq > seqRef.current) {
          seqRef.current = res.latestSeq;
        }
        setAlive(res.alive);
        setExitCode(res.exitCode);
      } else if (res.error) {
        setAlive(false);
        setError(res.error);
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 350);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [active, sessionId, appendText]);

  // Clean up PTY session on unmount
  useEffect(() => {
    return () => {
      if (sessionIdRef.current) {
        void desktopApi.closeIdeTerminalSession(sessionIdRef.current);
      }
    };
  }, []);

  // Auto-scroll to bottom on new output
  useEffect(() => {
    const el = viewportRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [outputLines]);

  const executeCommand = useCallback(
    async (rawCmd: string) => {
      const trimmed = rawCmd.trim();
      if (!trimmed) return;
      setCmdHistory((prev) => [trimmed, ...prev.filter((c) => c !== trimmed)].slice(0, 50));
      setHistoryIdx(-1);
      setError(null);

      let sid = sessionIdRef.current;
      if (!sid || !aliveRef.current) {
        sid = await startSession();
      }
      if (!sid) return;

      const res = await desktopApi.writeIdeTerminal(sid, `${trimmed}\n`);
      if (!res.ok) {
        setError(res.error || "写入终端失败");
      }
    },
    [startSession],
  );

  // Consume 1-click "▶ 一键运行" commands immediately
  useEffect(() => {
    if (!pendingCommand) return;
    if (lastConsumedCmdIdRef.current === pendingCommand.id) return;
    lastConsumedCmdIdRef.current = pendingCommand.id;
    const cmd = pendingCommand.command;
    onConsumePendingCommand?.();
    void executeCommand(cmd);
  }, [pendingCommand, onConsumePendingCommand, executeCommand]);

  const handleSubmit = () => {
    const raw = cmdInput.trim();
    if (!raw) return;
    setCmdInput("");
    void executeCommand(raw);
  };

  const handleInterrupt = async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    const res = await desktopApi.signalIdeTerminal(sid, "SIGINT");
    if (res.ok) {
      appendText("\x1b[33m^C\x1b[0m\n");
    } else if (res.error) {
      setError(res.error);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Compact Flat Header */}
      <div
        className="flex shrink-0 items-center justify-between gap-2 px-2.5 py-1.5"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-[var(--ink-tertiary)]">
          <span
            className={cn("h-1.5 w-1.5 shrink-0 rounded-full", alive && "animate-pulse")}
            style={{
              background: connecting
                ? "var(--status-warning)"
                : alive
                  ? "var(--status-online)"
                  : "var(--ink-muted)",
            }}
          />
          <span className="truncate font-medium text-[var(--ink-primary)]">
            {connecting ? "连接中…" : alive ? "PTY 就绪" : exitCode !== null ? `已退出 (${exitCode})` : "已断开"}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={!alive}
            onClick={() => void handleInterrupt()}
            title="发送 Ctrl+C 停止当前命令"
            className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[10.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--status-danger)] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <Square size={9} fill="currentColor" />
            <span>Ctrl+C</span>
          </button>

          <button
            type="button"
            disabled={connecting}
            onClick={() => void startSession(true)}
            title="重启持久化终端"
            className="tp-press inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-1.5 text-[10.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] disabled:opacity-40"
          >
            {connecting ? <Loader2 size={10.5} className="animate-spin" /> : <RotateCcw size={10.5} />}
            <span>重启终端</span>
          </button>

          <button
            type="button"
            onClick={() => setOutputLines([])}
            title="清空屏幕"
            aria-label="清空屏幕"
            className="tp-press inline-flex h-[22px] w-[22px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-tertiary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
          >
            <Trash2 size={11} />
          </button>
        </div>
      </div>

      {error ? (
        <div
          className="flex shrink-0 items-center justify-between gap-2 px-2.5 py-1.5 text-[10.5px]"
          style={{
            borderBottom: "0.5px solid var(--edge-hairline)",
            color: "var(--status-danger)",
          }}
        >
          <span className="min-w-0 flex-1 truncate" title={error}>
            {error}
          </span>
          <button
            type="button"
            disabled={connecting}
            onClick={() => {
              attemptedThreadRef.current = threadId;
              void startSession(true);
            }}
            className="tp-press inline-flex h-[20px] shrink-0 cursor-pointer items-center gap-1 rounded-[5px] bg-transparent px-1.5 text-[10px] font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-40"
            style={{ border: "0.5px solid var(--edge-hairline)" }}
          >
            {connecting ? <Loader2 size={9.5} className="animate-spin" /> : <RotateCcw size={9.5} />}
            <span>重试连接</span>
          </button>
        </div>
      ) : null}

      {/* ANSI Output Viewport */}
      <div
        ref={viewportRef}
        onClick={() => inputRef.current?.focus()}
        className="font-mono-code min-h-[190px] flex-1 overflow-y-auto px-2.5 py-2 text-[11px] leading-[1.55] text-[var(--ink-primary)] select-text [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {outputLines.length === 0 ? (
          <div className="py-6 text-center text-[11px] text-[var(--ink-muted)]">
            输入命令开始执行（支持持久化 cd 与 ANSI 彩色输出）
          </div>
        ) : (
          outputLines.map((line, i) => {
            const segments = parseAnsiLine(line);
            return (
              <div key={i} className="min-h-[1.55em] whitespace-pre-wrap break-all">
                {segments.map((seg, j) => (
                  <span
                    key={j}
                    style={{
                      color: seg.color,
                      fontWeight: seg.bold ? 600 : undefined,
                      opacity: seg.dim ? 0.65 : undefined,
                    }}
                  >
                    {seg.text}
                  </span>
                ))}
              </div>
            );
          })
        )}
      </div>

      {/* Interactive Command Input */}
      <div
        className="flex shrink-0 items-center gap-1.5 px-2.5 py-1.5"
        style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
      >
        <span className="font-mono-code shrink-0 text-[11.5px] font-medium text-[var(--ink-muted)]">
          $
        </span>
        <input
          ref={inputRef}
          type="text"
          value={cmdInput}
          onChange={(e) => setCmdInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              handleSubmit();
            } else if (e.key === "c" && e.ctrlKey) {
              e.preventDefault();
              void handleInterrupt();
            } else if (e.key === "ArrowUp") {
              if (cmdHistory.length === 0) return;
              e.preventDefault();
              const nextIdx = Math.min(cmdHistory.length - 1, historyIdx + 1);
              setHistoryIdx(nextIdx);
              setCmdInput(cmdHistory[nextIdx] ?? "");
            } else if (e.key === "ArrowDown") {
              if (historyIdx <= 0) {
                setHistoryIdx(-1);
                setCmdInput("");
              } else {
                const nextIdx = historyIdx - 1;
                setHistoryIdx(nextIdx);
                setCmdInput(cmdHistory[nextIdx] ?? "");
              }
            }
          }}
          placeholder="输入命令后回车…"
          className="font-mono-code min-w-0 flex-1 border-0 bg-transparent text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
        />
        <button
          type="button"
          onClick={handleSubmit}
          disabled={!cmdInput.trim()}
          aria-label="运行命令"
          className="tp-press inline-flex h-[22px] w-[22px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] disabled:opacity-30"
        >
          <CornerDownLeft size={12} />
        </button>
      </div>
    </div>
  );
}
