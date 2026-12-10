/**
 * Real-browser fixture for the Track 1 doc editor: real EditorShell + real DocEditor on a ≈300 KB document with
 * math, Mermaid, a table, a task list and one pending AI review. Driven by ./doc-editor-viewport.mjs.
 */
import { createRoot } from "react-dom/client";
import type { DocItem } from "@3pace/shared";
import "../../../../styles.css";
import { DocEditor } from "../../DocEditor";
import { EditorShell } from "../../shell/EditorShell";
import { useEditorShellHistoryHost } from "../../shell/editorShellBridge";
import { getSchema } from "@tiptap/core";
import { exportDocx, importDocx } from "../docxIO";
import { createDocExtensions } from "@3pace/ui/doc";
import { parseMarkdown } from "@3pace/ui/doc";
import { AFTER } from "./fixtureData";

const params = new URLSearchParams(window.location.search);
const theme = params.get("theme") === "dark" ? "dark" : "light";
document.documentElement.dataset.theme = theme;
document.documentElement.classList.toggle("dark", theme === "dark");
document.body.style.margin = "0";

const doc = {
  id: "doc_viewport",
  title: "季度复盘（长文）",
  kind: "doc",
  ownerId: "u_me",
  ownerName: "我",
  visibility: "private",
  grants: [],
  content: AFTER,
  createdAt: 1,
  updatedAt: 1,
} as unknown as DocItem;

function App() {
  const { history, Provider } = useEditorShellHistoryHost();
  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column", background: "var(--bg-canvas)" }}>
      <EditorShell
        docId={doc.id}
        editorKind="doc"
        kindLabel="文档"
        title={doc.title}
        titleEditable
        readOnly={false}
        save={{ status: history.saving ? "saving" : "saved" }}
        history={history}
        headVersionId="ver_viewport"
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
          <DocEditor doc={doc} />
        </Provider>
      </EditorShell>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);

/** Browser-bundle .docx round trip (docx → fflate, mammoth → jszip sources → pako shim), driven by the runner. */
(window as unknown as { __docxRoundTrip: (md: string) => Promise<string> }).__docxRoundTrip = async (md: string) => {
  const schema = getSchema(createDocExtensions());
  const blob = await exportDocx(parseMarkdown(schema, md).doc, "round trip");
  const back = await importDocx(await blob.arrayBuffer(), schema);
  return back.markdown;
};

