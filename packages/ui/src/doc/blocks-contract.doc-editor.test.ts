import { describe, expect, it } from "vitest";
import { blockIdsForMarkdown, splitMarkdownBlocks } from "./markdown/blocks";
import { FIXTURES } from "./markdown-io.doc-editor.test";
import { applyBlockOpsToMarkdown, docBlocksWithIds } from "../../../server/src/tool-doc-ops.ts";

/**
 * Contract: the server's block model (doc_apply_ops) and the editor's block model (capsules, inline diff) are
 * separate copies; they must address exactly the same blocks for every document.
 */
const EXTRA = [
  "# A\n\n$$\nx\n\ny\n$$\n\n- [ ] t\n- [x] u\n\n| a |\n|---|\n| 1 |\n\n<div>\nraw\n</div>\n\n```mermaid\ngraph TD\n```",
  "para\n$$\ninterrupts\n$$\nnext",
  "> q\n\n    code\n\n1. a\n2. b\n\n---\n\n![i](/api/attachments/x.png)",
  "中文段落一\n\n中文段落一\n\n中文段落一",
];

describe("server ↔ client block contract", () => {
  for (const [name, src] of [...Object.entries(FIXTURES), ...EXTRA.map((s, i) => [`extra${i}`, s] as const)]) {
    it(`${name}: identical ranges and ids`, () => {
      const client = splitMarkdownBlocks(src).blocks;
      const ids = blockIdsForMarkdown(src);
      const server = docBlocksWithIds(src);
      expect(server.map((b) => [b.from, b.to, b.type, b.sep])).toEqual(client.map((b) => [b.from, b.to, b.type, b.sep]));
      expect(server.map((b) => b.id)).toEqual(ids);
    });
  }

  it("ops addressed by client ids apply on the server", () => {
    const src = "# T\n\none\n\ntwo\n";
    const ids = blockIdsForMarkdown(src);
    const res = applyBlockOpsToMarkdown(src, [{ op: "replace", blockId: ids[2]!, markdown: "TWO" }]);
    expect(res).toEqual({ ok: true, content: "# T\n\none\n\nTWO\n" });
  });
});
