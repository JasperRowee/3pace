/** AI quick actions of the board. Every action asks the bot to answer with `board_apply_ops` (ghost proposal). */
export type BoardAiAction = "architecture" | "flowchart" | "mindmap" | "layout" | "discussion_mindmap" | "explain";

export const BOARD_AI_ACTIONS: Array<{ id: BoardAiAction; label: string; needsInput: boolean }> = [
  { id: "architecture", label: "生成架构图", needsInput: true },
  { id: "flowchart", label: "生成流程图", needsInput: true },
  { id: "mindmap", label: "生成思维导图", needsInput: true },
  { id: "layout", label: "自动整理布局", needsInput: false },
  { id: "discussion_mindmap", label: "整理成思维导图", needsInput: false },
  { id: "explain", label: "解释选区", needsInput: false },
];

const CONTRACT =
  "用 board_apply_ops 提交改动（先 read_doc 取 headVersionId 作为 baseVersionId）；改动会以虚线幽灵层呈现，由我确认落图。";

export function buildBoardAiPrompt(action: BoardAiAction, input = ""): string {
  const ask = input.trim().slice(0, 2000);
  switch (action) {
    case "architecture":
      return `在白板上生成架构图：${ask}\n${CONTRACT}使用 generate(kind: "architecture")，节点为组件，连线为调用关系。`;
    case "flowchart":
      return `在白板上生成流程图：${ask}\n${CONTRACT}使用 generate(kind: "flowchart")，判断节点用 diamond。`;
    case "mindmap":
      return `在白板上生成思维导图：${ask}\n${CONTRACT}使用 generate(kind: "mindmap")，用 parent 表达层级。`;
    case "layout":
      return `整理白板选区（未选中则整板）的布局，避免重叠、对齐层级。\n${CONTRACT}使用 auto_layout，不改动文字。`;
    case "discussion_mindmap":
      return `把本会话里关于白板选区的讨论收敛成一张思维导图，放在现有内容右侧。\n${CONTRACT}使用 generate(kind: "mindmap")。`;
    case "explain":
      return "解释白板选区的结构与关键关系，指出可能缺失的连线或节点（只回答，不改动白板；如需改动，用 board_apply_ops 提案）。";
  }
}
