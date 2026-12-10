/**
 * Real-browser fixture for the 44px EditorShell: the real shell + the real SheetEditor toolbar (the widest
 * editor toolbar) under a long title. Driven by ../editor-shell-viewport.mjs in headless Chrome.
 */
import { createRoot } from "react-dom/client";
import type { DocItem } from "@3pace/shared";
import "../../src/styles.css";
import { EditorShell } from "../../src/views/docs/shell/EditorShell";
import { SheetEditor } from "../../src/views/docs/SheetEditor";

const params = new URLSearchParams(window.location.search);
const theme = params.get("theme") === "dark" ? "dark" : "light";
const titleEditable = params.get("editable") === "1";
document.documentElement.dataset.theme = theme;
document.documentElement.classList.toggle("dark", theme === "dark");
document.body.style.margin = "0";

const doc = {
  id: "doc_viewport",
  title: "超长标题".repeat(30),
  kind: "sheet",
  ownerId: "u_me",
  ownerName: "我",
  visibility: "private",
  grants: [],
  content: "",
  createdAt: 1,
  updatedAt: 1,
  sheets: [{ id: "s1", title: "Sheet1", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: [[{ raw: "a" }, { raw: "b" }]] }],
} as unknown as DocItem;

function App() {
  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column", background: "var(--bg-canvas)" }}>
      <EditorShell
        docId={doc.id}
        editorKind="sheet"
        kindLabel="表格"
        title={doc.title}
        titleEditable={titleEditable}
        readOnly={false}
        save={{ status: "saved" }}
        history={{ canUndo: true, canRedo: false, onUndo: () => {}, onRedo: () => {} }}
        headVersionId={null}
        pendingReviewCount={2}
        aiPanelOpen={false}
        treeOpen
        onTitleCommit={() => {}}
        onToggleTree={() => {}}
        onBack={() => {}}
        onToggleAi={() => {}}
        onOpenVersions={() => {}}
        moreActions={[]}
      >
        <SheetEditor doc={doc} />
      </EditorShell>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
(window as unknown as { __fixtureReady: boolean }).__fixtureReady = true;
