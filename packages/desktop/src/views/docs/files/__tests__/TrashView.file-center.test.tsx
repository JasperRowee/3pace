// @vitest-environment happy-dom
import type { TrashMetadata } from "@3pace/shared";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DOC_EVENT_WINDOW_EVENT } from "../../../../lib/docEventSeq";
import { TrashView, type TrashApi } from "../TrashView";
import { click, flush, mount, type Mounted } from "./harness";

const DAY = 86_400_000;
const item = (id: string, title: string, childCount = 0): TrashMetadata => ({
  docId: id, rootDocId: id, title, kind: "doc", childCount, originalParentId: null,
  deletedBy: { kind: "person", id: "me" } as unknown as TrashMetadata["deletedBy"], deletedAt: Date.now() - DAY, purgeAt: Date.now() + 29 * DAY,
});

let m: Mounted | null = null;
afterEach(() => {
  m?.unmount();
  m = null;
});

function api(items: TrashMetadata[]): TrashApi & { list: TrashMetadata[] } {
  const state = { list: [...items] };
  return Object.assign(state, {
    listTrash: vi.fn(async () => ({ ok: true as const, items: state.list })),
    restoreTrash: vi.fn(async (id: string) => {
      state.list = state.list.filter((i) => i.rootDocId !== id);
      return { ok: true as const, restoredIds: [id], alreadyRestored: false };
    }),
    purgeTrash: vi.fn(async (id: string) => {
      state.list = state.list.filter((i) => i.rootDocId !== id);
      return { ok: true as const, purgedIds: [id] };
    }),
  });
}

const rowTitles = () => Array.from(document.querySelectorAll("[data-trash-row]")).map((r) => r.getAttribute("data-trash-row"));

describe("TrashView", () => {
  it("lists trash groups with child count and days until purge", async () => {
    const a = api([item("a", "旧合同", 3), item("b", "草稿")]);
    m = mount(<TrashView api={a} />);
    await flush();
    expect(rowTitles()).toEqual(["a", "b"]);
    expect(document.body.textContent).toContain("含 3 项");
    expect(document.body.textContent).toContain("29 天后清除");
  });

  it("restores a group and purges only after a second confirming click", async () => {
    const a = api([item("a", "旧合同"), item("b", "草稿")]);
    m = mount(<TrashView api={a} />);
    await flush();
    click(document.querySelector('[data-trash-row="a"] [data-action=restore]')!);
    await flush();
    expect(a.restoreTrash).toHaveBeenCalledWith("a");
    expect(rowTitles()).toEqual(["b"]);
    const purge = document.querySelector('[data-trash-row="b"] [data-action=purge]')!;
    click(purge);
    expect(a.purgeTrash).not.toHaveBeenCalled();
    expect(purge.textContent).toContain("确认");
    click(purge);
    await flush();
    expect(a.purgeTrash).toHaveBeenCalledWith("b");
    expect(rowTitles()).toEqual([]);
    expect(document.body.textContent).toContain("回收站是空的");
  });

  it("refreshes live on doc_trashed / doc_restored window events (no polling)", async () => {
    const a = api([]);
    m = mount(<TrashView api={a} />);
    await flush();
    expect(a.listTrash).toHaveBeenCalledTimes(1);
    a.list.push(item("c", "新删的"));
    act(() => {
      window.dispatchEvent(new CustomEvent(DOC_EVENT_WINDOW_EVENT, { detail: { type: "doc_trashed", docIds: ["c"], docSeq: 1 } }));
    });
    await flush();
    expect(rowTitles()).toEqual(["c"]);
    act(() => {
      window.dispatchEvent(new CustomEvent(DOC_EVENT_WINDOW_EVENT, { detail: { type: "doc_changed", docSeq: 2 } }));
    });
    await flush();
    expect(a.listTrash).toHaveBeenCalledTimes(2);
  });

  it("shows server errors instead of an empty list", async () => {
    const a = api([]);
    a.listTrash = vi.fn(async () => ({ ok: false as const, status: 401, error: "需要配对" }));
    m = mount(<TrashView api={a} />);
    await flush();
    expect(document.body.textContent).toContain("需要配对");
    expect(document.body.textContent).not.toContain("回收站是空的");
  });
});
