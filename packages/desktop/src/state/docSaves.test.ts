import { expect, it, vi } from "vitest";
import { DocSaves, settleDocSave } from "./docSaves";
it("keeps failed edits across reload and retries the complete draft", async () => {
  const memory = new Map<string,string>();
  const storage = { getItem: (k:string) => memory.get(k) ?? null, setItem: (k:string,v:string) => memory.set(k,v), removeItem: (k:string) => memory.delete(k) };
  const saves = new DocSaves(storage);
  await saves.write("d", {content:"new"}, async () => false);
  expect(saves.get("d")).toEqual({status:"failed", patch:{content:"new"}});
  const reopened = new DocSaves(storage);
  const send = vi.fn(async () => true);
  await reopened.write("d", {title:"title"}, send);
  expect(send).toHaveBeenCalledWith("d", {content:"new",title:"title"});
  expect(reopened.get("d")).toBeUndefined();
});

it("only acknowledges the revision that was sent", () => {
  const sent = { status: "saving" as const, patch: { content: "first" } };
  const latest = { status: "saving" as const, patch: { content: "second" } };
  expect(settleDocSave(latest, sent, true)).toBe(latest);
  expect(settleDocSave(sent, sent, false)).toEqual({ status: "failed", patch: sent.patch });
  expect(settleDocSave(sent, sent, true)).toBeUndefined();
});
