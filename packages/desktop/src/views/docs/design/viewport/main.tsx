/**
 * Real-browser fixture for the Track 5 design editor: the real UiDesignCanvas (vector scene) and ImageEditor
 * (raster file doc) mounted inside the real 44px EditorShell over a mocked app state. Driven by
 * ./design-viewport.mjs in headless Chrome.
 */
import type { DocItem, InlineDiffHunk, ReviewDiffItem } from "@3pace/shared";
import { applyDesignOps, parseScene, serializeScene } from "@3pace/canvas-core";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../../../../styles.css";
import { EditorShell } from "../../shell/EditorShell";
import { useEditorShellHistoryHost } from "../../shell/editorShellBridge";
import { UiDesignCanvas } from "../../UiDesignCanvas";
import { ImageEditor } from "../ImageEditor";

const q = new URLSearchParams(window.location.search);
const theme = q.get("theme") === "dark" ? "dark" : "light";
const MODES = ["design", "image", "legacy", "review", "export", "perf"] as const;
type Mode = (typeof MODES)[number];
const mode: Mode = (MODES as readonly string[]).includes(q.get("mode") ?? "") ? (q.get("mode") as Mode) : "design";
document.documentElement.dataset.theme = theme;
document.documentElement.classList.toggle("dark", theme === "dark");
document.body.style.margin = "0";

const SCENE = [
  '{"v":1,"kind":"3pace-design","mode":"design","meta":{}}',
  '{"t":"page","id":"pg_1","z":"V","name":"Page 1"}',
  '{"t":"node","id":"nd_frame","type":"frame","parentId":"pg_1","z":"V","name":"Hero","x":0,"y":0,"w":800,"h":500,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#ffffff","alpha":1}],"clip":true,"radius":[0,0,0,0],"preset":"free"}',
  '{"t":"node","id":"nd_card","type":"rect","parentId":"nd_frame","z":"V","name":"Card","x":40,"y":120,"w":300,"h":200,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#0d0d0d","alpha":1}],"radius":[0,8,16,24]}',
  '{"t":"node","id":"nd_text","type":"text","parentId":"nd_frame","z":"k","name":"Title","x":40,"y":40,"w":400,"h":40,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#0d0d0d","alpha":1}],"text":"Hello 你好","fontFamily":"Geist","fontSize":32,"fontWeight":600,"italic":false,"lineHeight":1.2,"letterSpacing":0,"align":"left"}',
  '{"t":"end"}',
].join("\n");

const base = { ownerId: "u_me", ownerName: "我", visibility: "private", grants: [], createdAt: 1, updatedAt: 1 };
const DOCS: Record<string, DocItem> = {
  design: { ...base, id: "doc_design", title: "落地页", kind: "design", content: SCENE } as unknown as DocItem,
  legacy: { ...base, id: "doc_legacy", title: "旧稿", kind: "design", content: '<!doctype html><html><body><h1 id="x">Legacy</h1><script>parent.__pwned = 1</script></body></html>' } as unknown as DocItem,
  image: { ...base, id: "doc_img", title: "photo.png", kind: "file", content: "", fileName: "photo.png", fileMime: "image/png", fileAttachmentId: "att_img", fileUrl: "/api/attachments/att_img/photo.png" } as unknown as DocItem,
};

/** export safety: hostile title / layer name / text must never become markup or a path in the exported files */
const HOSTILE = serializeScene(
  (() => {
    const r = applyDesignOps(parseScene(SCENE).scene, [
      { op: "set_props", id: "nd_text", props: { text: '<script>window.__pwned=1</script>"><img src=x onerror="window.__pwned=2">', name: '"><svg onload=alert(1)>' } },
    ]);
    if (!r.ok) throw new Error(r.reason);
    return r.scene;
  })(),
);
DOCS.export = { ...base, id: "doc_export", title: "../落地页/<img src=x onerror=alert(1)>", kind: "design", content: HOSTILE } as unknown as DocItem;

/** perf: a 2000-node design (10 artboards × 200 rects) */
function bigScene(): string {
  const lines = ['{"v":1,"kind":"3pace-design","mode":"design","meta":{}}', '{"t":"page","id":"pg_1","z":"V","name":"Page 1"}'];
  for (let f = 0; f < 10; f++) {
    lines.push(`{"t":"node","id":"nd_f${f}","type":"frame","parentId":"pg_1","z":"a${String(f).padStart(3, "0")}","name":"Board ${f}","x":${(f % 5) * 900},"y":${Math.floor(f / 5) * 700},"w":800,"h":600,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#ffffff","alpha":1}],"clip":true,"radius":[0,0,0,0],"preset":"free"}`);
    for (let i = 0; i < 200; i++) {
      lines.push(`{"t":"node","id":"nd_${f}_${i}","type":"rect","parentId":"nd_f${f}","z":"a${String(i).padStart(4, "0")}","name":"R${i}","x":${(i % 20) * 40},"y":${Math.floor(i / 20) * 60},"w":30,"h":40,"rotation":0,"opacity":1,"visible":true,"locked":false,"fills":[{"type":"solid","color":"#3d3d3d","alpha":1}],"radius":[0,0,0,0]}`);
    }
  }
  lines.push('{"t":"end"}');
  return serializeScene(parseScene(lines.join("\n")).scene);
}
if (mode === "perf") {
  DOCS.perf = { ...base, id: "doc_perf", title: "大稿", kind: "design", content: bigScene() } as unknown as DocItem;
  /** best-of-5 parse + serialize of the open body inside the real renderer (after one warm-up) */
  (window as unknown as { __perfParse: () => number }).__perfParse = () => {
    const text = DOCS.perf!.content ?? "";
    serializeScene(parseScene(text).scene);
    let best = Infinity;
    for (let k = 0; k < 5; k++) {
      const t0 = performance.now();
      serializeScene(parseScene(text).scene);
      best = Math.min(best, performance.now() - t0);
    }
    return best;
  };
}

/**
 * review: a pending AI proposal on the design (nothing written): the Card is renamed + moved and a new image (with its
 * bitmap asset — a dependency living in the "页面 / 资源" group) is added to the Hero artboard.
 */
DOCS.review = { ...DOCS.design!, id: "doc_review" } as DocItem;
const review: ReviewDiffItem | null = (() => {
  if (mode !== "review") return null;
  const canon = serializeScene(parseScene(SCENE).scene);
  const applied = applyDesignOps(parseScene(canon).scene, [
    { op: "set_props", id: "nd_card", props: { name: "Card AI", x: 120 } },
    { op: "add_asset", asset: { id: "as_pic", attachmentId: "att_img", name: "photo.png", mime: "image/png", w: 320, h: 200 } },
    { op: "create_node", node: { id: "nd_pic", type: "image", parentId: "nd_frame", name: "Photo", x: 460, y: 120, w: 300, h: 188, fills: [], assetId: "as_pic" } },
  ]);
  if (!applied.ok) throw new Error(applied.reason);
  const after = serializeScene(applied.scene);
  const idOf = (l: string) => /"id":"([^"]+)"/.exec(l)?.[1] ?? l;
  const beforeById = new Map(canon.split("\n").map((l) => [idOf(l), l]));
  const hunks: InlineDiffHunk[] = [];
  for (const line of after.split("\n")) {
    const prev = beforeById.get(idOf(line));
    if (prev === line) continue;
    hunks.push({ id: `rev_vp:h${hunks.length}`, index: hunks.length, before: prev ?? "", after: line, op: prev ? "replace" : "insert", status: "pending", anchor: { kind: "text", from: 0, to: 0, lineStart: 1, lineEnd: 1 }, oldStart: 1, oldLines: prev ? 1 : 0, newStart: 1, newLines: 1 } as unknown as InlineDiffHunk);
  }
  return { id: "rev_vp", threadId: "th_ai", docId: "doc_review", targetTitle: "落地页", kind: "doc", botId: "bot_d", botName: "设计 Bot", summary: "AI 建议", additions: 2, deletions: 1, beforeText: canon, afterText: after, status: "pending", pendingApply: true, hunks, createdAt: 1 } as unknown as ReviewDiffItem;
})();
(window as unknown as { __review: ReviewDiffItem | null }).__review = review;

/** the body the page opened with (the stub server's starting state for the fingerprint guard) */
(window as unknown as { __docSeed: { id: string; content: string; updatedAt: number } }).__docSeed = { id: DOCS[mode]!.id, content: DOCS[mode]!.content, updatedAt: DOCS[mode]!.updatedAt };

function App() {
  const { history, Provider } = useEditorShellHistoryHost();
  const [doc] = useState(DOCS[mode]!);
  return (
    <div data-fixture-root style={{ height: "100vh", display: "flex", flexDirection: "column", background: "var(--bg-canvas)" }}>
      <Provider>
        <EditorShell
          docId={doc.id}
          editorKind={mode === "image" ? "file" : "design"}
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
          moreActions={[]}
        >
          {mode === "image" ? <ImageEditor doc={doc} readOnly={false} /> : <UiDesignCanvas doc={doc} readOnly={false} />}
        </EditorShell>
      </Provider>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
(window as unknown as { __fixtureReady: boolean }).__fixtureReady = true;
