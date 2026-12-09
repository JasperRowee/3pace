import { describe, expect, it, vi } from "vitest";
import type { ServerEvent } from "@3pace/shared";
import { DocSeqTracker, isDocEvent, routeDocEvent } from "./docEventSeq.ts";

const changed = (docSeq: number): ServerEvent =>
  ({
    type: "doc_changed",
    docSeq,
    docId: "d1",
    headVersionId: `v${docSeq}`,
    bodySha: "x",
    title: "t",
    kind: "doc",
    updatedAt: 1,
    changed: ["body"],
    actor: { kind: "person" },
    at: 1,
  }) as ServerEvent;

describe("DocSeqTracker", () => {
  it("accepts the first event and consecutive ones", () => {
    const t = new DocSeqTracker();
    expect(t.observe(7)).toBe("ok");
    expect(t.observe(8)).toBe("ok");
  });

  it("reports a gap when an event is skipped and then continues from the new position", () => {
    const t = new DocSeqTracker();
    t.observe(1);
    expect(t.observe(3)).toBe("gap");
    expect(t.observe(4)).toBe("ok");
  });

  it("ignores duplicates / replays and resets on reconnect", () => {
    const t = new DocSeqTracker();
    t.observe(5);
    expect(t.observe(5)).toBe("duplicate");
    t.reset();
    expect(t.observe(42)).toBe("ok");
  });
});

describe("routeDocEvent", () => {
  it("recognises the four Track 0 doc events only", () => {
    expect(isDocEvent(changed(1))).toBe(true);
    expect(isDocEvent({ type: "snapshot_updated", reason: "x", at: 1 } as ServerEvent)).toBe(false);
  });

  it("refreshes the snapshot on a gap and always forwards the event", () => {
    const t = new DocSeqTracker();
    const refresh = vi.fn();
    const forward = vi.fn();
    expect(routeDocEvent(changed(1), t, { refresh, forward })).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
    routeDocEvent(changed(3), t, { refresh, forward });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(forward).toHaveBeenCalledTimes(2);
    expect(routeDocEvent({ type: "snapshot_updated", reason: "x", at: 1 } as ServerEvent, t, { refresh, forward })).toBe(false);
  });
});
