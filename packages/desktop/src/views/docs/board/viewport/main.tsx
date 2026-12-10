/**
 * Real-browser fixture for the Track 4 board: real EditorShell + real BoardEditor (Excalidraw kernel) on a
 * 300-node legacy board with one pending AI ghost proposal. Driven by ./board-viewport.mjs.
 */
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import {
  BOARD_PAPER,
  boardLayerOrder,
  boardNodesToElements,
  elementsToBoardNodes,
  ghostMark,
  mergeBoardReplicas,
  mergeClientBoardScene,
  type BoardNode,
  type DocItem,
} from "@3pace/shared";
import "../../../../styles.css";
import { BoardEditor } from "../../BoardEditor";
import { EditorShell } from "../../shell/EditorShell";
import { useEditorShellHistoryHost } from "../../shell/editorShellBridge";
import { BOARD_NODES } from "./fixture";

const params = new URLSearchParams(window.location.search);
const theme = params.get("theme") === "dark" ? "dark" : "light";
document.documentElement.dataset.theme = theme;
document.documentElement.classList.toggle("dark", theme === "dark");
document.body.style.margin = "0";

// board review route stand-in (records decisions)
const w = window as unknown as { __decisions: unknown[]; __downloads: Array<{ type: string; size: number; text?: string; sha?: string }>; __vp: unknown };
w.__decisions = [];
w.__downloads = [];
const realFetch = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("/board/reviews/")) {
    w.__decisions.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify({ ok: true, applied: [], stale: [] }), { status: 200 });
  }
  return realFetch(input, init);
}) as typeof fetch;
const realCreate = URL.createObjectURL.bind(URL);
URL.createObjectURL = (obj: Blob | MediaSource) => {
  if (obj instanceof Blob) {
    const rec: { type: string; size: number; text?: string; sha?: string } = { type: obj.type, size: obj.size };
    w.__downloads.push(rec);
    if (obj.type.includes("svg")) void obj.text().then((t) => (rec.text = t));
    else void sha256(obj).then((h) => (rec.sha = h));
  }
  return realCreate(obj);
};
HTMLAnchorElement.prototype.click = function () {};

async function sha256(blob: Blob): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Reference export of a SERVER scene, with the exact options of BoardCanvas.exportSvg / exportPng, so the script
 * can compare what the canvas exports after an external change against what the server holds.
 */
async function referenceExport(nodes: BoardNode[]) {
  const { exportToSvg, exportToBlob, restoreElements } = await import("@excalidraw/excalidraw");
  const live = boardNodesToElements(nodes).filter((e) => !e.isDeleted && !ghostMark(e));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const elements = restoreElements(live as any, null, { refreshDimensions: false, repairBindings: true }) as any;
  const svg = await exportToSvg({ elements, appState: { exportBackground: true, viewBackgroundColor: BOARD_PAPER, exportWithDarkMode: false }, files: null, exportPadding: 24, skipInliningFonts: true });
  const png = await exportToBlob({
    elements,
    appState: { exportBackground: true, viewBackgroundColor: BOARD_PAPER, exportWithDarkMode: false, exportScale: 3 },
    files: null,
    mimeType: "image/png",
    exportPadding: 24,
    getDimensions: (wd: number, ht: number) => ({ width: wd * 3, height: ht * 3, scale: 3 }),
  });
  return { svg: new XMLSerializer().serializeToString(svg), pngSha: await sha256(png) };
}
let pushDoc: (nodes: BoardNode[]) => void = () => {};
// server / peer stand-in for the script: push an external doc version, merge like the server does
w.__vp = {
  push: (nodes: BoardNode[]) => pushDoc(nodes),
  merge: (a: BoardNode[], b: BoardNode[]) => mergeBoardReplicas({ boardNodes: a }, { boardNodes: b }).boardNodes,
  // the server's client-save merge (tool-doc-ops mergeClientBoardWrite: live elements against the element-version base)
  clientSave: (server: BoardNode[], saved: BoardNode[], base: Record<string, number> | null) =>
    elementsToBoardNodes(
      mergeClientBoardScene(
        boardNodesToElements(server).filter((e) => !ghostMark(e)),
        boardNodesToElements(saved).filter((e) => !ghostMark(e)),
        base,
      ),
    ),
  els: (nodes: BoardNode[]) => boardNodesToElements(nodes),
  nodes: (els: Parameters<typeof elementsToBoardNodes>[0]) => elementsToBoardNodes(els),
  layerOrder: boardLayerOrder,
  referenceExport,
};

const doc = {
  id: "doc_board_vp",
  title: "架构白板",
  kind: "board",
  ownerId: "u_me",
  ownerName: "我",
  visibility: "private",
  grants: [],
  content: "",
  boardNodes: BOARD_NODES,
  createdAt: 1,
  updatedAt: 1,
} as unknown as DocItem;

function App() {
  const { history, Provider } = useEditorShellHistoryHost();
  const [current, setCurrent] = useState(doc);
  useEffect(() => {
    pushDoc = (nodes) => setCurrent((d) => ({ ...d, boardNodes: nodes, updatedAt: d.updatedAt + 1 }));
  }, []);
  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column", background: "var(--bg-canvas)" }}>
      <EditorShell
        docId={doc.id}
        editorKind="board"
        kindLabel="白板"
        title={doc.title}
        titleEditable
        readOnly={false}
        save={{ status: history.saving ? "saving" : "saved" }}
        history={history}
        headVersionId="ver_board_vp"
        pendingReviewCount={1}
        aiPanelOpen={false}
        treeOpen={false}
        onTitleCommit={() => {}}
        onToggleTree={() => {}}
        onBack={() => {}}
        onToggleAi={() => {}}
        onOpenVersions={() => {}}
        moreActions={[]}
      >
        <Provider>
          <BoardEditor doc={current} />
        </Provider>
      </EditorShell>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
