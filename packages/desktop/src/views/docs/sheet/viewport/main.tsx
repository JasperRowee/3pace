/**
 * Real-browser fixture for the Track 2 sheet editor: real EditorShell + real SheetEditor (Canvas grid, IME sink,
 * op-based undo) on a 100,000-row workbook. Driven by ./sheet-viewport.mjs.
 */
import { createRoot } from "react-dom/client";
import type { DocItem, SheetTab } from "@3pace/shared";
import "../../../../styles.css";
import { SheetEditor } from "../../SheetEditor";
import { EditorShell } from "../../shell/EditorShell";
import { useEditorShellHistoryHost } from "../../shell/editorShellBridge";

const params = new URLSearchParams(window.location.search);
const theme = params.get("theme") === "dark" ? "dark" : "light";
document.documentElement.dataset.theme = theme;
document.documentElement.classList.toggle("dark", theme === "dark");
document.body.style.margin = "0";

const ROWS = 100_000;
const rows: SheetTab["rows"] = [[{ raw: "编号" }, { raw: "地区" }, { raw: "金额" }, { raw: "税" }, { raw: "备注" }]];
const regions = ["华东", "华南", "华北", "西南", "西北"];
for (let r = 1; r < ROWS; r++) {
  rows.push([{ raw: String(r) }, { raw: regions[r % 5]! }, { raw: String((r * 37) % 1000) }, { raw: `=C${r + 1}*0.1` }, { raw: "" }]);
}
// merged B3:C4: only the anchor holds a value
for (const [r, c] of [[2, 2], [3, 1], [3, 2]] as const) rows[r]![c] = { raw: "" };
rows[2]![1] = { raw: "合并区" };
const readOnly = params.get("readonly") === "1";
const doc = {
  id: "doc_sheet_viewport",
  title: "十万行经营表",
  kind: "sheet",
  ownerId: "u_me",
  ownerName: "我",
  visibility: "private",
  grants: [],
  content: "",
  // wide columns B–E (horizontal scroll for the frozen-column check) and one merged block B3:C4 (anchor B3 only)
  sheets: [{ id: "s1", title: "数据", frozenRows: 1, frozenCols: 1, colWidths: { 1: 360, 2: 360, 3: 360, 4: 360 }, merges: [{ range: "B3:C4" }], rows }],
  createdAt: 1,
  updatedAt: 1,
} as unknown as DocItem;

// the fixture's stand-in server holds this workbook; base-carrying saves are applied to it (appStateMock.ts)
(window as unknown as { __sheetServer: SheetTab[] }).__sheetServer = doc.sheets!;

function App() {
  const { history, Provider } = useEditorShellHistoryHost();
  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column", background: "var(--bg-canvas)" }}>
      <EditorShell
        docId={doc.id}
        editorKind="sheet"
        kindLabel="表格"
        title={doc.title}
        titleEditable
        readOnly={readOnly}
        save={{ status: history.saving ? "saving" : "saved" }}
        history={history}
        headVersionId="ver_sheet_viewport"
        pendingReviewCount={0}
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
          <SheetEditor doc={doc} readOnly={readOnly} />
        </Provider>
      </EditorShell>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
