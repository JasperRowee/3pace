/** Long realistic doc (≈300 KB, ≈5000 blocks) + one pending AI review for the viewport run. */
import { diffLines, type ReviewDiffItem } from "@3pace/shared";

function longDoc(): string {
  const head = [
    "# 季度复盘",
    "",
    "AI 待审的段落：原始版本。",
    "",
    "$$",
    "\\int_0^1 x^2\\,dx = \\frac{1}{3}",
    "$$",
    "",
    "```mermaid",
    "graph TD",
    "  A[需求] --> B[设计]",
    "  B --> C[交付]",
    "```",
    "",
    "| 指标 | 本季 | 上季 |",
    "| --- | --: | --: |",
    "| 转化 | 12% | 9% |",
    "",
    "- [x] 完成编辑器内核",
    "- [ ] 灰度上线",
    "",
    "输入法测试段落。",
  ].join("\n");
  const body: string[] = [];
  for (let i = 0; i < 5000; i++) {
    body.push(i % 25 === 0 ? `## 第 ${i / 25 + 1} 节` : `第 ${i} 段：${"本地优先的多智能体协作文档，需要在长文中保持稳定的输入体验。".repeat(1)}`);
  }
  return `${head}\n\n${body.join("\n\n")}\n`;
}

export const BEFORE = longDoc();
export const AFTER = BEFORE.replace("AI 待审的段落：原始版本。", "AI 待审的段落：经 AI 改写后的版本。");
export const REVIEW: ReviewDiffItem = {
  id: "rev_viewport",
  threadId: "th_viewport",
  docId: "doc_viewport",
  kind: "doc",
  botId: "bot_viewport",
  botName: "Lumi",
  summary: "改写一段",
  additions: 1,
  deletions: 1,
  beforeText: BEFORE,
  afterText: AFTER,
  status: "pending",
  hunks: diffLines(BEFORE, AFTER, "rev_viewport"),
  createdAt: 1,
} as ReviewDiffItem;
