// @vitest-environment happy-dom
import type { EditorSelectionCapsule } from "@3pace/shared";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PtyStreamHandlers } from "./ptyTransport.ts";

const terms: FakeTerminal[] = [];
class FakeTerminal {
  written: string[] = [];
  dataHandler: ((d: string) => void) | null = null;
  resizeHandler: ((size: { cols: number; rows: number }) => void) | null = null;
  cols = 80;
  rows = 24;
  resets = 0;
  selection = "";
  disposed = false;
  options: Record<string, unknown>;
  constructor(opts: Record<string, unknown>) {
    this.options = opts;
    terms.push(this);
  }
  open(el: HTMLElement) {
    el.appendChild(document.createElement("div")).className = "xterm";
  }
  loadAddon() {}
  write(s: string) {
    this.written.push(s);
  }
  onData(fn: (d: string) => void) {
    this.dataHandler = fn;
    return { dispose: () => {} };
  }
  onResize(fn: (size: { cols: number; rows: number }) => void) {
    this.resizeHandler = fn;
    return { dispose: () => {} };
  }
  /** what xterm does when FitAddon changes the grid: update cols/rows and fire onResize */
  simulateFit(cols: number, rows: number) {
    if (cols === this.cols && rows === this.rows) return;
    this.cols = cols;
    this.rows = rows;
    this.resizeHandler?.({ cols, rows });
  }
  reset() {
    this.resets += 1;
  }
  getSelection() {
    return this.selection;
  }
  hasSelection() {
    return this.selection.length > 0;
  }
  focus() {}
  clear() {}
  dispose() {
    this.disposed = true;
  }
}

vi.mock("@xterm/xterm", () => ({ Terminal: FakeTerminal }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} proposeDimensions() { return { cols: 80, rows: 24 }; } } }));

const httpDefaults = vi.hoisted(() => ({
  openPtyEventStream: vi.fn(() => ({ close: () => {} })),
  resizePtySession: vi.fn(async () => ({ ok: true })),
}));
vi.mock("./ptyHttp.ts", () => httpDefaults);

const { TerminalPane, isSafeTerminalLink } = await import("./TerminalPane.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  terms.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function makeApi() {
  let seq = 0;
  const out: string[] = [];
  const streams: Array<{ after: number; handlers: PtyStreamHandlers; closed: boolean }> = [];
  const api = {
    create: vi.fn(async () => ({ ok: true, session: { id: "s1", cwd: "/repo/app", alive: true, cols: 80, rows: 24 } })),
    stream: vi.fn((_id: string, after: number, handlers: PtyStreamHandlers) => {
      const s = { after, handlers, closed: false };
      streams.push(s);
      // replay whatever the "server" buffered so far, like the SSE endpoint does
      queueMicrotask(() => {
        for (const data of out.splice(0)) handlers.onChunk({ seq: ++seq, data });
      });
      return {
        close: () => {
          s.closed = true;
        },
      };
    }),
    resize: vi.fn(async () => ({ ok: true })),
    poll: vi.fn(async () => ({})),
    write: vi.fn(async () => ({ ok: true })),
    signal: vi.fn(async () => ({ ok: true })),
    close: vi.fn(async () => true),
  };
  return { out, api, streams, emit: (data: string) => streams.at(-1)!.handlers.onChunk({ seq: ++seq, data }) };
}

async function settle(ms = 50) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

describe("code-ide TerminalPane (xterm.js)", () => {
  it("writes streamed PTY output (ANSI intact) into xterm in order, forwards keystrokes and never polls", async () => {
    const { api, out, emit } = makeApi();
    out.push("\u001b[31mred\u001b[0m", " plain");
    act(() => root.render(<TerminalPane cwd="/repo/app" api={api} />));
    await settle(80);
    const term = terms[0]!;
    expect(api.stream).toHaveBeenCalledWith("s1", 0, expect.anything());
    act(() => emit(" live"));
    expect(term.written.join("")).toBe("\u001b[31mred\u001b[0m plain live");
    await settle(400);
    expect(api.poll).not.toHaveBeenCalled();
    act(() => term.dataHandler?.("l"));
    act(() => term.dataHandler?.("s"));
    await settle(60);
    expect(api.write).toHaveBeenCalledWith("s1", "ls");
  });

  it("does not use a line-input box: the terminal itself owns the keyboard", async () => {
    const { api } = makeApi();
    act(() => root.render(<TerminalPane cwd="/repo/app" api={api} />));
    await settle();
    expect(host.querySelector("input")).toBeNull();
    expect(host.querySelector(".xterm")).toBeTruthy();
  });

  it("only http(s) links are activatable; the OSC 52 clipboard path is not wired", async () => {
    expect(isSafeTerminalLink("https://example.com/a")).toBe(true);
    expect(isSafeTerminalLink("http://localhost:3000")).toBe(true);
    expect(isSafeTerminalLink("javascript:alert(1)")).toBe(false);
    expect(isSafeTerminalLink("file:///etc/passwd")).toBe(false);
    const { api } = makeApi();
    act(() => root.render(<TerminalPane cwd="/repo/app" api={api} />));
    await settle();
    const opts = terms[0]!.options as { linkHandler?: { activate: (e: unknown, uri: string) => void } };
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    opts.linkHandler?.activate({}, "javascript:alert(1)");
    expect(open).not.toHaveBeenCalled();
    opts.linkHandler?.activate({}, "https://example.com");
    expect(open).toHaveBeenCalledWith("https://example.com", "_blank", "noopener,noreferrer");
  });

  it("「报错发给 AI」 turns the selected output into an EditorSelectionCapsule", async () => {
    const { api } = makeApi();
    const sent: EditorSelectionCapsule[] = [];
    act(() => root.render(<TerminalPane cwd="/repo/app" api={api} onSendToAi={(c) => sent.push(c)} />));
    await settle();
    terms[0]!.selection = "\u001b[31mTypeError: x is undefined\u001b[0m";
    const btn = host.querySelector<HTMLButtonElement>('[data-testid="terminal-send-ai"]')!;
    act(() => btn.click());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ source: "local", targetId: "/repo/app", excerpt: "TypeError: x is undefined" });
  });

  it("disposes xterm, aborts the output stream and closes the PTY session on unmount", async () => {
    const { api, streams } = makeApi();
    act(() => root.render(<TerminalPane cwd="/repo/app" api={api} />));
    await settle();
    act(() => root.unmount());
    root = createRoot(host);
    await settle(10);
    expect(terms[0]!.disposed).toBe(true);
    expect(streams[0]!.closed).toBe(true);
    expect(api.close).toHaveBeenCalledWith("s1");
  });

  it("window-size sync: xterm fit/resize → debounced PTY resize with cols/rows; unchanged sizes are ignored", async () => {
    const { api } = makeApi();
    act(() => root.render(<TerminalPane cwd="/repo/app" api={api} />));
    await settle();
    const term = terms[0]!;
    // initial grid equals the created PTY (80x24) → nothing to send
    expect(api.resize).not.toHaveBeenCalled();
    act(() => term.simulateFit(100, 30));
    act(() => term.simulateFit(120, 33));
    act(() => term.simulateFit(132, 40));
    expect(api.resize).not.toHaveBeenCalled();
    await settle(250);
    expect(api.resize).toHaveBeenCalledTimes(1);
    expect(api.resize).toHaveBeenCalledWith("s1", 132, 40);
    // xterm re-firing the same size (e.g. a no-op fit) must not hit the server
    act(() => term.resizeHandler?.({ cols: 132, rows: 40 }));
    await settle(250);
    expect(api.resize).toHaveBeenCalledTimes(1);
  });

  it("a stream `reset` (resume point evicted) clears xterm before the replay", async () => {
    const { api, streams } = makeApi();
    act(() => root.render(<TerminalPane cwd="/repo/app" api={api} />));
    await settle();
    act(() => streams[0]!.handlers.onReset({ firstSeq: 10, latestSeq: 12 }));
    expect(terms[0]!.resets).toBe(1);
  });

  it("falls back to the built-in HTTP SSE stream + resize when the host api only has the legacy methods", async () => {
    const { api } = makeApi();
    const { stream: _s, resize: _r, poll: _p, ...legacy } = api;
    act(() => root.render(<TerminalPane cwd="/repo/app" api={legacy} />));
    await settle();
    expect(httpDefaults.openPtyEventStream).toHaveBeenCalledWith("s1", 0, expect.anything());
    act(() => terms[0]!.simulateFit(90, 30));
    await settle(250);
    expect(httpDefaults.resizePtySession).toHaveBeenCalledWith("s1", 90, 30);
  });
});
