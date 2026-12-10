// @vitest-environment happy-dom
import type { DocItem } from "@3pace/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArchiveFileViewer } from "../../ArchiveFileViewer";
import { EditorShell, type EditorShellViewProps } from "../../shell/EditorShell";
import { flush, mount, type Mounted } from "./harness";

const app = vi.hoisted(() => ({
  sendMessage: vi.fn(async () => true),
  setDocsAiPanelOpen: vi.fn(),
  setCapsuleDetached: vi.fn(),
  setDocsSelectionLabel: vi.fn(),
  docsAiThreadId: "th_docs_ai",
  snapshot: { groups: [], bots: [{ dmThreadId: "th_docs_ai" }], threads: [] },
}));
vi.mock("../../../../state/AppStateContext.tsx", () => ({ useAppState: () => app }));
vi.mock("../../../../lib/docVaultApi.ts", () => ({
  docVaultApi: { listVersions: vi.fn(async () => ({ ok: true, versions: [{ id: "v_head_7" }] })) },
}));

vi.mock("../../../../lib/api.ts", () => ({
  desktopApi: {
    fetchFilePreviewHtml: vi.fn(async () => ({ ok: true, html: '<p>正文</p><img src="https://tracker.example/x.png">' })),
    listDocArchive: vi.fn(async () => ({ ok: true, entries: [] })),
  },
}));

let m: Mounted | null = null;
afterEach(() => {
  m?.unmount();
  m = null;
  vi.unstubAllGlobals();
});

function fileDoc(fileName: string, extra: Record<string, unknown> = {}): DocItem {
  return {
    id: "doc_f", title: fileName, kind: "file", content: "", createdBy: "me", createdAt: 1, updatedAt: 1,
    visibility: "private", grants: [], fileName, fileUrl: `/api/attachments/att_1-${fileName}`, fileSizeBytes: 4096, ...extra,
  } as unknown as DocItem;
}

describe("ArchiveFileViewer (Track 9 preview matrix)", () => {
  it("renders Office HTML in a script-less, origin-less sandbox with a no-network CSP", async () => {
    m = mount(<ArchiveFileViewer doc={fileDoc("brief.docx")} />);
    await flush();
    const iframe = document.querySelector("iframe")!;
    expect(iframe.getAttribute("sandbox")).toBe("");
    expect(iframe.getAttribute("srcdoc")).toContain("Content-Security-Policy");
    expect(iframe.getAttribute("srcdoc")).toContain("default-src 'none'");
  });

  it("streams .log files through Range reads instead of downloading the whole file", async () => {
    const fetchMock = vi.fn(async (_u: string, init?: RequestInit) => {
      const range = (init?.headers as Record<string, string> | undefined)?.Range;
      if (!range) throw new Error("full download attempted");
      return new Response("line1\nline2", { status: 206, headers: { "Content-Range": "bytes 0-10/11" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    m = mount(<ArchiveFileViewer doc={fileDoc("server.log", { fileSizeBytes: 11 })} />);
    await flush(10);
    expect(document.querySelectorAll("[data-text-line]").length).toBe(2);
  });

  it("routes .csv to the virtual grid and .tar.gz to the in-browser tree", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("a,b\n1,2")));
    m = mount(<ArchiveFileViewer doc={fileDoc("data.csv")} />);
    await flush(10);
    expect(Array.from(document.querySelectorAll("[role=columnheader]")).map((h) => h.textContent)).toEqual(["#", "a", "b"]);
    m.unmount();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(1024))));
    m = mount(<ArchiveFileViewer doc={fileDoc("src.tar.gz")} />);
    await flush(10);
    expect(document.body.textContent).toContain("0 项");
  });

  it("AI entries send a structured capsule (with the live head version) straight to the docs AI thread", async () => {
    app.sendMessage.mockClear();
    const shares: string[] = [];
    const onShare = (e: Event) => shares.push((e as CustomEvent).detail.text);
    window.addEventListener("3pace:incoming-share", onShare);
    m = mount(<ArchiveFileViewer doc={fileDoc("brief.docx")} />);
    await flush(6);
    (document.querySelector("[data-ai-action=context]") as HTMLElement).click();
    await flush(6);
    window.removeEventListener("3pace:incoming-share", onShare);
    expect(shares).toHaveLength(0);
    expect(app.sendMessage).toHaveBeenCalledTimes(1);
    const [threadId, text, opts] = app.sendMessage.mock.calls[0] as unknown as [
      string,
      string,
      { contextCapsule: Record<string, unknown>; contextCapsules: Array<{ baseVersionId: string | null }> },
    ];
    expect(threadId).toBe("th_docs_ai");
    expect(opts.contextCapsule).toMatchObject({ targetKind: "doc", targetId: "doc_f", title: "brief.docx" });
    // the live head travels in the structured capsule; the body names no file / id
    expect(opts.contextCapsules[0]!.baseVersionId).toBe("v_head_7");
    expect(text).not.toContain("doc_f");
    expect(text).not.toContain("brief.docx");
    expect(app.setDocsAiPanelOpen).toHaveBeenCalledWith(true);
    (document.querySelector("[data-ai-action=convert]") as HTMLElement).click();
    await flush(2);
    expect(document.querySelector("[role=menu] [data-ai-action=convert_doc]")).not.toBeNull();
  });

  it("puts download / AI actions into the single 44px EditorShell bar (no second toolbar row)", async () => {
    const shellProps: EditorShellViewProps = {
      docId: "doc_f", editorKind: "file", title: "brief.docx", titleEditable: false, readOnly: false, save: { status: "saved" },
      history: { canUndo: false, canRedo: false, onUndo: () => {}, onRedo: () => {} }, headVersionId: null, pendingReviewCount: 0,
      aiPanelOpen: false, treeOpen: false, onTitleCommit: () => {}, onToggleTree: () => {}, onBack: () => {}, onToggleAi: () => {},
      onOpenVersions: () => {}, moreActions: [],
    };
    m = mount(
      <EditorShell {...shellProps}>
        <ArchiveFileViewer doc={fileDoc("brief.docx")} />
      </EditorShell>,
    );
    await flush(6);
    const bar = document.querySelector("[data-editor-shell-bar]")!;
    expect(document.querySelectorAll("[data-editor-shell-bar]")).toHaveLength(1);
    expect(bar.querySelector("[data-editor-shell-tools] [data-ai-action=context]")).not.toBeNull();
    expect(bar.querySelector("[data-editor-shell-tools]")!.textContent).toContain("下载原文件");
    expect(document.querySelector(".h-\\[42px\\]")).toBeNull();
  });
});
