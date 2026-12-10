/**
 * Real-browser fixture for the media cut workspace: the real EditorShell + MediaEditorRoot (剪辑) on a 10-minute
 * project (two clips, 600 subtitle cues, a cut, a long title). Driven by ../media-timeline-viewport.mjs in headless
 * Chrome. Server calls (capabilities / peaks) go to the fixture origin and fail gracefully; nothing reaches 3pace.
 */
import { createRoot } from "react-dom/client";
import { applyMediaOps, createDefaultMediaProject, serializeMediaProject, type DocItem } from "@3pace/shared";
import "../../src/styles.css";
import { EditorShell } from "../../src/views/docs/shell/EditorShell";
import { MediaEditorRoot } from "../../src/views/docs/media/MediaEditorRoot";

const params = new URLSearchParams(window.location.search);
const theme = params.get("theme") === "dark" ? "dark" : "light";
document.documentElement.dataset.theme = theme;
document.documentElement.classList.toggle("dark", theme === "dark");
document.body.style.margin = "0";

const TEN_MIN = 600_000;
const built = applyMediaOps(
  createDefaultMediaProject("长访谈"),
  [
    { op: "add_asset", asset: { id: "ast_long", kind: "video", src: "/api/attachments/att_l/long.mp4", name: "长访谈-机位A.mp4", durationMs: TEN_MIN, hasAudio: false, hasVideo: true } },
    { op: "insert_clip", clip: { id: "clp_a", trackId: "trk_v1", assetId: "ast_long", startMs: 0, inMs: 0, outMs: 120_000 } },
    { op: "insert_clip", clip: { id: "clp_b", trackId: "trk_v1", assetId: "ast_long", startMs: 120_000, inMs: 120_000, outMs: TEN_MIN } },
    { op: "set_subtitle_cues", trackId: "trk_s1", mode: "replace", cues: Array.from({ length: 600 }, (_, i) => ({ id: `cue_${i}`, startMs: i * 1000 + 100, endMs: i * 1000 + 800, text: `第 ${i} 句字幕` })) },
    { op: "cut_ranges", assetId: "ast_long", ranges: [{ startMs: 500_200, endMs: 500_600 }], reason: "silence", cutIds: ["cut_mid"] },
  ],
  { trusted: true },
);
if (!built.ok) throw new Error(built.reason);

// ?project=12h → a 12-hour project (final micro-fix #3: the tail at max zoom must stay reachable)
const TWELVE_H = 12 * 3_600_000;
const built12 = applyMediaOps(
  createDefaultMediaProject("十二小时直播回放"),
  [
    { op: "add_asset", asset: { id: "ast_12h", kind: "video", src: "/api/attachments/att_12/12h.mp4", name: "直播回放-12h.mp4", durationMs: TWELVE_H, hasAudio: false, hasVideo: true } },
    { op: "insert_clip", clip: { id: "clp_head", trackId: "trk_v1", assetId: "ast_12h", startMs: 0, inMs: 0, outMs: TWELVE_H - 60_000 } },
    { op: "insert_clip", clip: { id: "clp_tail", trackId: "trk_v1", assetId: "ast_12h", startMs: TWELVE_H - 60_000, inMs: TWELVE_H - 60_000, outMs: TWELVE_H } },
    { op: "set_subtitle_cues", trackId: "trk_s1", mode: "replace", cues: Array.from({ length: 60 }, (_, i) => ({ id: `cue_t${i}`, startMs: TWELVE_H - 60_000 + i * 1000 + 100, endMs: TWELVE_H - 60_000 + i * 1000 + 800, text: `尾声第 ${i} 句` })) },
  ],
  { trusted: true },
);
if (!built12.ok) throw new Error(built12.reason);
const project = params.get("project") === "12h" ? built12.project : built.project;

const doc = {
  id: params.get("project") === "12h" ? "doc_media_viewport_12h" : "doc_media_viewport",
  title: "超长媒体工程标题".repeat(12),
  kind: "media",
  ownerId: "u_me",
  ownerName: "我",
  visibility: "private",
  grants: [],
  content: serializeMediaProject(project),
  createdAt: 1,
  updatedAt: 1,
} as unknown as DocItem;

function App() {
  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column", background: "var(--bg-canvas)" }}>
      <EditorShell
        docId={doc.id}
        editorKind="media"
        kindLabel="媒体"
        title={doc.title}
        titleEditable={false}
        readOnly={false}
        save={{ status: "saved" }}
        history={{ canUndo: false, canRedo: false, onUndo: () => {}, onRedo: () => {} }}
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
        <MediaEditorRoot doc={doc} readOnly={false} headVersionId={null} />
      </EditorShell>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
