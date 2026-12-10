/** Viewport fixture data: a large legacy board (old-client shape, no `el`) plus one pending AI ghost proposal. */
import { boardNodesToElements, buildGhostProposal, elementsToBoardNodes, applyBoardOps, type BoardNode, type ReviewDiffItem } from "@3pace/shared";

export const NODE_COUNT = 300;

export const LEGACY: BoardNode[] = Array.from({ length: NODE_COUNT }, (_, i) => ({
  id: `n_${i}`,
  kind: (["rect", "pill", "note"] as const)[i % 3]!,
  x: (i % 20) * 220,
  y: Math.floor(i / 20) * 140,
  w: 160,
  h: 64,
  label: i === 0 ? "网关" : `模块 ${i}`,
  ...(i % 4 === 0 ? { sublabel: "说明" } : {}),
  ...(i % 20 !== 19 ? { connectToIds: [`n_${i + 1}`] } : {}),
}));

const live = boardNodesToElements(LEGACY);
let k = 0;
const after = applyBoardOps(live, [{ op: "add_node", tempId: "c", label: "缓存层", x: 0, y: -160 }, { op: "connect", from: "c", to: "n_0" }], { newId: () => `ai_${(k += 1)}` });
if (!after.ok) throw new Error(after.reason);
const proposal = buildGhostProposal(live, after.elements, "rev_vp");

export const BOARD_NODES: BoardNode[] = elementsToBoardNodes([...live, ...proposal.ghosts]);
export const REVIEW = {
  id: "rev_vp",
  threadId: "th_viewport",
  docId: "doc_board_vp",
  targetTitle: "架构白板",
  kind: "board",
  botId: "bot_vp",
  botName: "Nova",
  summary: "加一层缓存",
  additions: 1,
  deletions: 0,
  beforeText: "",
  afterText: "",
  status: "pending",
  hunks: proposal.hunks,
} as unknown as ReviewDiffItem;
