/**
 * Real-browser fixture for the Track 6 slide editor: the real SlideEditorRoot inside the real 44px EditorShell over
 * a mocked app state. Driven by ./slide-viewport.mjs in headless Chrome.
 */
import type { DocItem, InlineDiffHunk, ReviewDiffItem } from "@3pace/shared";
import { applySlideOps, emptyDeck, serializeDeck, slideFrameOf } from "@3pace/canvas-core";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../../../../styles.css";
import { EditorShell } from "../../shell/EditorShell";
import { useEditorShellHistoryHost } from "../../shell/editorShellBridge";
import { SlideEditorRoot, requestSlideExport } from "../SlideEditorRoot";

const q = new URLSearchParams(window.location.search);
const theme = q.get("theme") === "dark" ? "dark" : "light";
const MODES = ["edit", "review", "legacy"] as const;
type Mode = (typeof MODES)[number];
const mode: Mode = (MODES as readonly string[]).includes(q.get("mode") ?? "") ? (q.get("mode") as Mode) : "edit";
document.documentElement.dataset.theme = theme;
document.documentElement.classList.toggle("dark", theme === "dark");
document.body.style.margin = "0";

/** three slides: cover, bullets, and a blank slide with a label + a dark card (drag / snap target) */
const DECK = (() => {
  const r = applySlideOps(emptyDeck(), [
    { op: "apply_layout", id: "pg_s1", layout: "title", title: "封面标题", subtitle: "副标题" },
    { op: "set_slide_meta", id: "pg_s1", notes: "开场：先讲背景" },
    { op: "add_slide", id: "pg_2", title: "第二页", bullets: ["要点一", "要点二"], notes: "第二页备注" },
    { op: "add_slide", id: "pg_3", layout: "blank", notes: "第三页备注" },
  ]);
  if (!r.ok) throw new Error(r.reason);
  const frame = slideFrameOf(r.deck, "pg_3")!.id;
  const solid = [{ type: "solid" as const, color: "#0d0d0d" as const, alpha: 1 }];
  const r2 = applySlideOps(r.deck, [
    {
      op: "scene",
      ops: [
        { op: "create_node", node: { id: "nd_label", type: "text", parentId: frame, name: "Label", x: 160, y: 80, w: 600, h: 60, fills: solid, text: "Label", fontSize: 40 } as never },
        { op: "create_node", node: { id: "nd_card", type: "rect", parentId: frame, name: "Card", x: 160, y: 400, w: 600, h: 400, fills: solid } as never },
      ],
    },
  ]);
  if (!r2.ok) throw new Error(r2.reason);
  return serializeDeck(r2.deck);
})();

const base = { ownerId: "u_me", ownerName: "我", visibility: "private", grants: [], createdAt: 1, updatedAt: 1, docRev: 1 };
const DOCS: Record<Mode, DocItem> = {
  edit: { ...base, id: "doc_slide", title: "季度简报", kind: "slide", content: DECK } as unknown as DocItem,
  review: { ...base, id: "doc_review", title: "季度简报", kind: "slide", content: DECK } as unknown as DocItem,
  legacy: { ...base, id: "doc_legacy", title: "旧版简报", kind: "slide", content: "<section><h1>旧版封面</h1></section>", slides: [{ id: "s1", title: "旧版封面", bullets: ["旧要点"] }, { id: "s2", title: "旧版第二页", bullets: [] }] } as unknown as DocItem,
};

/** review: a pending AI proposal (nothing written): slide 1's title text + slide 2's notes */
const review: ReviewDiffItem | null = (() => {
  if (mode !== "review") return null;
  const before = DECK.split("\n");
  const after = before.map((l) => (l.includes('"text":"封面标题"') ? l.replace("封面标题", "AI 改写的标题") : l.includes('"t":"slide"') && l.includes('"id":"pg_2"') ? l.replace("第二页备注", "AI 补充的备注") : l));
  const hunks: InlineDiffHunk[] = [];
  after.forEach((line, i) => {
    if (line === before[i]) return;
    hunks.push({ id: `rev_vp:h${hunks.length}`, index: hunks.length, before: before[i]!, after: line, op: "replace", status: "pending", anchor: { kind: "text", from: 0, to: 0, lineStart: i + 1, lineEnd: i + 1 }, oldStart: i + 1, oldLines: 1, newStart: i + 1, newLines: 1 } as unknown as InlineDiffHunk);
  });
  return { id: "rev_vp", threadId: "th_ai", docId: "doc_review", targetTitle: "季度简报", kind: "doc", botId: "bot_s", botName: "幻灯片 Bot", summary: "AI 建议", additions: 2, deletions: 2, beforeText: DECK, afterText: after.join("\n"), status: "pending", pendingApply: true, hunks, createdAt: 1 } as unknown as ReviewDiffItem;
})();
(window as unknown as { __review: ReviewDiffItem | null }).__review = review;
(window as unknown as { __docSeed: { id: string; content: string; updatedAt: number } }).__docSeed = { id: DOCS[mode].id, content: DOCS[mode].content, updatedAt: 1 };

function App() {
  const { history, Provider } = useEditorShellHistoryHost();
  const [doc] = useState(DOCS[mode]);
  return (
    <div data-fixture-root style={{ height: "100vh", display: "flex", flexDirection: "column", background: "var(--bg-canvas)" }}>
      <Provider>
        <EditorShell
          docId={doc.id}
          editorKind="slide"
          title={doc.title}
          titleEditable
          readOnly={false}
          save={{ status: "saved" }}
          history={history ?? { canUndo: false, canRedo: false, onUndo: () => {}, onRedo: () => {} }}
          headVersionId={null}
          pendingReviewCount={0}
          aiPanelOpen={false}
          treeOpen={false}
          onTitleCommit={() => {}}
          onToggleTree={() => {}}
          onBack={() => {}}
          onToggleAi={() => {}}
          onOpenVersions={() => {}}
          moreActions={[
            { id: "download", label: "导出 PPTX", onSelect: () => requestSlideExport(doc.id, "pptx") },
            { id: "export_pdf", label: "导出 PDF", onSelect: () => requestSlideExport(doc.id, "pdf") },
          ]}
        >
          <SlideEditorRoot doc={doc} readOnly={false} />
        </EditorShell>
      </Provider>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
(window as unknown as { __fixtureReady: boolean }).__fixtureReady = true;
