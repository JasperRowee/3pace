import { describe, expect, it } from "vitest";
import type { ServerEvent } from "@3pace/shared";
import { headVersionFromDocEvent } from "./headVersion";

const changed = (docId: string, headVersionId: string | null) =>
  ({ type: "doc_changed", docSeq: 1, docId, headVersionId, bodySha: "s", title: "t", kind: "doc", updatedAt: 1, changed: ["body"], actor: { kind: "person" }, at: 1 }) as ServerEvent;

describe("headVersionFromDocEvent", () => {
  it("follows doc_changed and doc_version_created for the open doc only", () => {
    expect(headVersionFromDocEvent("d1", changed("d1", "v9"))).toBe("v9");
    expect(headVersionFromDocEvent("d1", changed("d2", "v9"))).toBeUndefined();
    const created = { type: "doc_version_created", docSeq: 2, docId: "d1", version: { id: "v10" }, at: 1 } as unknown as ServerEvent;
    expect(headVersionFromDocEvent("d1", created)).toBe("v10");
  });

  it("ignores doc_changed without a version (meta-only change) and unrelated events", () => {
    expect(headVersionFromDocEvent("d1", changed("d1", null))).toBeUndefined();
    expect(headVersionFromDocEvent("d1", { type: "snapshot_updated", reason: "x", at: 1 } as ServerEvent)).toBeUndefined();
    expect(headVersionFromDocEvent(null, changed("d1", "v1"))).toBeUndefined();
  });
});
