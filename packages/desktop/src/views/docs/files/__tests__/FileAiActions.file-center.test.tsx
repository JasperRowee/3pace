// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileAiActions } from "../FileAiActions";

const app = vi.hoisted(() => ({
  sendMessage: vi.fn(async () => true),
  setDocsAiPanelOpen: vi.fn(),
  setCapsuleDetached: vi.fn(),
  setDocsSelectionLabel: vi.fn(),
  docsAiThreadId: "th_ai",
  snapshot: { bots: [{ dmThreadId: "th_ai" }] },
}));
const conv = vi.hoisted(() => ({ importAsDoc: vi.fn(), importAsSheet: vi.fn() }));
vi.mock("../../../../state/AppStateContext.tsx", () => ({ useAppState: () => app }));
const vault = vi.hoisted(() => ({ addToProjectContext: vi.fn(async () => ({ ok: true, added: ["d_pdf"], rejected: [] })) }));
vi.mock("../../../../lib/docVaultApi", () => ({ docVaultApi: { listVersions: vi.fn(async () => ({ ok: true, versions: [] })), ...vault } }));
vi.mock("../convertActions", async (orig) => ({ ...(await orig<typeof import("../convertActions")>()), ...conv }));
import type { FileRow } from "../vfs";
import { click, flush, key, mount, type Mounted } from "./harness";

const row = (name: string, previewKind: FileRow["previewKind"], ext: string): FileRow => ({
  id: `doc:d_${ext}`, source: "doc", name, isFolder: false, previewKind, ext, updatedAt: 1, sizeBytes: 10, docId: `d_${ext}`,
});

let m: Mounted | null = null;
afterEach(() => {
  m?.unmount();
  m = null;
  vi.clearAllMocks();
});

const menuIds = () => Array.from(document.querySelectorAll("[role=menu] [data-ai-action]")).map((e) => e.getAttribute("data-ai-action"));

describe("FileAiActions · conversion menu", () => {
  it("collapses all conversion targets into one menu button (keeps the 44px bar compact)", () => {
    m = mount(<FileAiActions rows={[row("brief.pdf", "pdf", "pdf")]} rawUrl="/raw" />);
    expect(document.querySelectorAll("[data-ai-action^=convert_]").length).toBe(0);
    click(document.querySelector("[data-ai-action=convert]")!);
    expect(menuIds()).toEqual(["convert_doc", "convert_sheet", "convert_slide"]);
    key(document.querySelector("[role=menu]")!, "Escape");
    expect(document.querySelector("[role=menu]")).toBeNull();
  });

  it("native text import creates a doc and reports it", async () => {
    conv.importAsDoc.mockResolvedValue({ ok: true, docId: "doc_new" });
    const onImported = vi.fn();
    m = mount(<FileAiActions rows={[row("notes.md", "text", "md")]} rawUrl="/raw/notes.md" projectId="p1" onImported={onImported} />);
    click(document.querySelector("[data-ai-action=convert]")!);
    expect(menuIds()).toEqual(["import_doc", "convert_doc", "convert_sheet", "convert_slide"]);
    click(document.querySelector("[role=menu] [data-ai-action=import_doc]")!);
    await flush(4);
    expect(conv.importAsDoc).toHaveBeenCalledWith(expect.objectContaining({ url: "/raw/notes.md", fileName: "notes.md", ext: "md", projectId: "p1" }));
    expect(onImported).toHaveBeenCalledWith("doc_new");
  });

  it("AI conversion targets go to the explicitly selected session with the capsule", async () => {
    m = mount(<FileAiActions rows={[row("deck.pptx", "office", "pptx")]} />);
    click(document.querySelector("[data-ai-action=convert]")!);
    click(document.querySelector("[role=menu] [data-ai-action=convert_slide]")!);
    await flush(6);
    const [threadId, text] = app.sendMessage.mock.calls[0] as unknown as [string, string];
    expect(threadId).toBe("th_ai");
    expect(text).toContain("幻灯片");
  });

  it("no menu for non-convertible files", () => {
    m = mount(<FileAiActions rows={[row("a.zip", "zip", "zip")]} />);
    expect(document.querySelector("[data-ai-action=convert]")).toBeNull();
  });
});

describe("FileAiActions · 加入项目上下文", () => {
  it("only offered inside a project; writes through the project-context API and reports the result", async () => {
    m = mount(<FileAiActions rows={[row("brief.pdf", "pdf", "pdf")]} />);
    expect(document.querySelector("[data-ai-action=project-context]")).toBeNull();
    m.unmount();
    const onNotice = vi.fn();
    m = mount(<FileAiActions rows={[row("brief.pdf", "pdf", "pdf")]} projectId="proj_1" onNotice={onNotice} />);
    click(document.querySelector("[data-ai-action=project-context]")!);
    await flush(6);
    expect(vault.addToProjectContext).toHaveBeenCalledWith("proj_1", ["d_pdf"]);
    expect(app.sendMessage).not.toHaveBeenCalled();
    expect(onNotice).toHaveBeenCalledWith("已加入项目上下文 1 个文件");
  });
});
