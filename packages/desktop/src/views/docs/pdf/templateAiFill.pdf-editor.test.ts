import { sanitizeEditorCapsules } from "@3pace/shared";
import { describe, expect, it } from "vitest";
import { aiTargetOptions, resolveAiTarget } from "./aiTarget.tsx";
import { buildTemplateFillCapsule, extractFillRows, fillBotCandidates, fillReplyFor, newFillRequestId, resolveFillBot } from "./templateAiFill.ts";

describe("AI target choice", () => {
  const snap = {
    groups: [{ threadId: "th_g", name: "群" }, { threadId: "th_gone", name: "退出的群", removedByPeer: true }],
    bots: [{ dmThreadId: "th_b", name: "Bot" }, { dmThreadId: "th_g", name: "dup" }],
  };
  it("lists groups then bots, skipping removed / duplicate threads", () => {
    expect(aiTargetOptions(snap).map((o) => o.threadId)).toEqual(["th_g", "th_b"]);
  });
  it("only a still-valid explicit choice resolves; never a fallback", () => {
    const opts = aiTargetOptions(snap);
    expect(resolveAiTarget("th_b", opts)).toBe("th_b");
    expect(resolveAiTarget("th_gone", opts)).toBe("");
    expect(resolveAiTarget("", opts)).toBe("");
    expect(resolveAiTarget(undefined, opts)).toBe("");
  });
});

describe("template fill-in", () => {
  it("builds a pdf_template capsule that survives the server sanitizer", () => {
    const cap = buildTemplateFillCapsule({ docId: "doc_tpl", title: "报价单", fields: ["客户", "金额"], baseVersionId: "ver_1" });
    expect(cap).toMatchObject({ editorKind: "pdf_template", targetId: "doc_tpl", excerpt: "客户\n金额", label: "2 个字段" });
    expect(sanitizeEditorCapsules([cap])).toEqual([cap]);
  });

  it("extracts rows from a fenced or bare JSON array, keeps only template fields, drops empty rows", () => {
    const fields = ["客户", "金额"];
    expect(extractFillRows('前言\n```json\n[{"客户":"A","金额":1,"x":"y"},{"x":"only"}]\n```', fields)).toEqual([{ 客户: "A", 金额: "1" }]);
    expect(extractFillRows('[{"客户":"B"}]', fields)).toEqual([{ 客户: "B" }]);
    expect(extractFillRows("没有数据", fields)).toEqual([]);
    expect(extractFillRows("```json\n{not json\n```", fields)).toEqual([]);
  });

  it("binds to the reply of THIS request from the target bot: interleaved JSON replies in one thread never cross", () => {
    const fields = ["客户"];
    const msgs = [
      { id: "msg_reqA", role: "user", text: "A", createdAt: 1 },
      { id: "msg_reqB", role: "user", text: "B", createdAt: 2 },
      { id: "rB", role: "bot", senderBotId: "b1", replyToId: "msg_reqB", text: '```json\n[{"客户":"给B的"}]\n```', createdAt: 3 },
      { id: "rX", role: "bot", senderBotId: "b2", replyToId: "msg_reqA", text: '[{"客户":"别的 Bot"}]', createdAt: 4 },
      { id: "rFree", role: "bot", senderBotId: "b1", text: '[{"客户":"未绑定"}]', createdAt: 5 },
      { id: "rA", role: "bot", senderBotId: "b1", replyToId: "msg_reqA", text: '[{"客户":"给A的"}]', createdAt: 6 },
      { id: "rA2", role: "bot", senderBotId: "b1", replyToId: "msg_reqA", text: '[{"客户":"后来的"}]', createdAt: 7 },
    ];
    expect(fillReplyFor(msgs, { requestId: "msg_reqA", botId: "b1" }, fields)).toEqual({ messageId: "rA", rows: [{ 客户: "给A的" }] });
    expect(fillReplyFor(msgs, { requestId: "msg_reqB", botId: "b1" }, fields)).toEqual({ messageId: "rB", rows: [{ 客户: "给B的" }] });
    // no target bot (Astra round 3): fail closed — never "any bot of the group"
    expect(fillReplyFor(msgs, { requestId: "msg_reqA", botId: null as unknown as string }, fields)).toBeNull();
    expect(fillReplyFor(msgs, { requestId: "msg_reqA", botId: "b2" }, fields)?.messageId).toBe("rX");
    expect(fillReplyFor(msgs, { requestId: "msg_none", botId: "b1" }, fields)).toBeNull();
    expect(fillReplyFor(msgs, null, fields)).toBeNull();
  });

  it("request ids are server-acceptable client message ids", () => {
    const id = newFillRequestId();
    expect(id).toMatch(/^msg_[a-zA-Z0-9_-]{6,32}$/);
    expect(newFillRequestId()).not.toBe(id);
  });
});

describe("fill target bot is fixed when the request is sent (Astra round 3 · #4)", () => {
  const snap = {
    groups: [
      { id: "g1", threadId: "th_g1", memberBotIds: ["b1", "b2"] },
      { id: "g2", threadId: "th_g2", memberBotIds: ["b1"] },
    ],
    bots: [{ id: "b1", name: "填数", dmThreadId: "th_b1" }, { id: "b2", name: "抢答", dmThreadId: "th_b2" }],
  };
  it("bot DM → that bot; group → its member bots", () => {
    expect(fillBotCandidates(snap, "th_b1").map((b) => b.id)).toEqual(["b1"]);
    expect(fillBotCandidates(snap, "th_g1").map((b) => b.id)).toEqual(["b1", "b2"]);
    expect(fillBotCandidates(snap, "th_none")).toEqual([]);
  });
  it("a single candidate is implied; several need an explicit pick; a pick outside the group is ignored", () => {
    expect(resolveFillBot(fillBotCandidates(snap, "th_g2"), "")).toBe("b1");
    expect(resolveFillBot(fillBotCandidates(snap, "th_g1"), "")).toBeNull();
    expect(resolveFillBot(fillBotCandidates(snap, "th_g1"), "b2")).toBe("b2");
    expect(resolveFillBot(fillBotCandidates(snap, "th_g2"), "b2")).toBe("b1");
  });
});
