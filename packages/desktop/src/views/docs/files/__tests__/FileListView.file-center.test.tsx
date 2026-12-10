// @vitest-environment happy-dom
import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileListView, LIST_ROW_HEIGHT } from "../FileListView";
import type { FileRow, SortSpec } from "../vfs";
import { click, key, mount, type Mounted } from "./harness";

function rows(n: number): FileRow[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `doc:d${i}`, source: "doc", name: `文件 ${i}`, isFolder: i === 0, previewKind: i === 0 ? "folder" : "text",
    ext: "", updatedAt: 1_700_000_000_000 + i, sizeBytes: i * 100, docId: `d${i}`,
  }) as FileRow);
}

let m: Mounted | null = null;
afterEach(() => {
  m?.unmount();
  m = null;
});

function Harness({ data, onActivate = () => {}, onDelete = () => {}, onRename = () => {}, onQuickLook = () => {} }: {
  data: FileRow[];
  onActivate?: (r: FileRow) => void;
  onDelete?: (ids: string[]) => void;
  onRename?: (r: FileRow) => void;
  onQuickLook?: (r: FileRow) => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<SortSpec>({ key: "updatedAt", dir: "desc" });
  return (
    <div style={{ height: 600 }}>
      <FileListView
        rows={data}
        selectedIds={selected}
        onSelectionChange={setSelected}
        sort={sort}
        onSortChange={setSort}
        onActivate={onActivate}
        onDelete={onDelete}
        onRename={onRename}
        onQuickLook={onQuickLook}
        viewportHeightFallback={600}
      />
    </div>
  );
}

const rowEls = () => Array.from(document.querySelectorAll<HTMLElement>("[data-file-row]"));

describe("FileListView", () => {
  it("virtualizes 10k rows: only a window of rows is in the DOM", () => {
    m = mount(<Harness data={rows(10_000)} />);
    const count = rowEls().length;
    expect(count).toBeGreaterThan(10);
    expect(count).toBeLessThan(80);
    const grid = document.querySelector<HTMLElement>("[role=grid]")!;
    const spacer = grid.querySelector<HTMLElement>("[data-list-spacer]")!;
    expect(spacer.style.height).toBe(`${10_000 * LIST_ROW_HEIGHT}px`);
    act(() => {
      grid.scrollTop = 5000 * LIST_ROW_HEIGHT;
      grid.dispatchEvent(new Event("scroll"));
    });
    expect(rowEls().some((r) => r.dataset.fileRow === "doc:d5000")).toBe(true);
    expect(rowEls().length).toBeLessThan(80);
  });

  it("renders monochrome columns with tabular numbers and aria-sort headers", () => {
    m = mount(<Harness data={rows(3)} />);
    const header = document.querySelector('[role=columnheader][aria-sort="descending"]');
    expect(header?.textContent).toContain("修改时间");
    expect(rowEls()[1]!.querySelector(".tp-tabular")).not.toBeNull();
    click(document.querySelector('[data-sort-key="name"]')!);
    expect(document.querySelector('[data-sort-key="name"]')!.getAttribute("aria-sort")).toBe("ascending");
  });

  it("keyboard: arrows move focus, Enter opens, Space quick-looks, ⌘A selects all, ⌘⌫ deletes, F2 renames", () => {
    const onActivate = vi.fn();
    const onDelete = vi.fn();
    const onRename = vi.fn();
    const onQuickLook = vi.fn();
    const data = rows(5);
    m = mount(<Harness data={data} onActivate={onActivate} onDelete={onDelete} onRename={onRename} onQuickLook={onQuickLook} />);
    const grid = document.querySelector<HTMLElement>("[role=grid]")!;
    key(grid, "ArrowDown");
    key(grid, "ArrowDown");
    expect(document.querySelector("[data-file-row][data-focused=true]")!.getAttribute("data-file-row")).toBe("doc:d1");
    key(grid, "Enter");
    expect(onActivate).toHaveBeenCalledWith(data[1]);
    key(grid, " ");
    expect(onQuickLook).toHaveBeenCalledWith(data[1]);
    key(grid, "F2");
    expect(onRename).toHaveBeenCalledWith(data[1]);
    key(grid, "a", { metaKey: true });
    expect(document.querySelectorAll('[data-file-row][aria-selected="true"]').length).toBe(5);
    key(grid, "Backspace", { metaKey: true });
    expect(onDelete).toHaveBeenCalledWith(data.map((r) => r.id));
  });

  it("click selects, ⌘-click toggles, shift-click selects a range, double-click opens", () => {
    const onActivate = vi.fn();
    const data = rows(6);
    m = mount(<Harness data={data} onActivate={onActivate} />);
    const byId = (id: string) => document.querySelector(`[data-file-row="${id}"]`)!;
    click(byId("doc:d1"));
    click(byId("doc:d4"), { shiftKey: true });
    expect(document.querySelectorAll('[aria-selected="true"]').length).toBe(4);
    click(byId("doc:d2"), { metaKey: true });
    expect(document.querySelectorAll('[aria-selected="true"]').length).toBe(3);
    act(() => {
      byId("doc:d3").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(onActivate).toHaveBeenCalledWith(data[3]);
  });
});
