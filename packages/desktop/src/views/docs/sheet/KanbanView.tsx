/** Kanban view of a sheet: rows grouped by one column; moving a card writes that cell (one undoable op). */
import type { SheetEngine, SheetTab } from "@3pace/shared";
import { colToLetters, usedSize } from "@3pace/shared";
import { useMemo, useState } from "react";

const LANE_HINT = /状态|阶段|分类|进度|优先级|看板|status|stage|category|lane|phase|state/i;

export function defaultKanbanColumn(tab: SheetTab): number {
  const header = tab.rows[0] ?? [];
  const hit = header.findIndex((c) => LANE_HINT.test(c?.raw ?? ""));
  return hit >= 0 ? hit : Math.min(1, Math.max(0, header.length - 1));
}

export function KanbanView({ tab, engine, readOnly, onMove }: { tab: SheetTab; engine: SheetEngine; readOnly: boolean; onMove: (row: number, col: number, value: string) => void }) {
  const { rows, cols } = usedSize(tab);
  const [groupCol, setGroupCol] = useState(() => defaultKanbanColumn(tab));
  const lanes = useMemo(() => {
    const map = new Map<string, number[]>();
    for (let r = 1; r < rows; r++) {
      const key = engine.display(tab.id, r, groupCol) || "未分组";
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(r);
    }
    return [...map.entries()];
  }, [engine, groupCol, rows, tab.id]);
  const header = (c: number) => engine.display(tab.id, 0, c) || colToLetters(c);

  return (
    <div className="flex min-h-0 flex-1 flex-col" style={{ background: "var(--bg-canvas)" }}>
      <div className="flex h-10 shrink-0 items-center gap-2 px-4 text-[12px]" style={{ color: "var(--ink-secondary)", borderBottom: "0.5px solid var(--edge-hairline)" }}>
        分组列
        {Array.from({ length: Math.min(cols, 12) }, (_, c) => (
          <button
            key={c}
            type="button"
            aria-pressed={groupCol === c}
            onClick={() => setGroupCol(c)}
            className="tp-focus-ring h-7 rounded-full px-2.5 text-[11.5px]"
            style={{ background: groupCol === c ? "var(--bg-raised)" : "transparent", color: groupCol === c ? "var(--ink-primary)" : "var(--ink-secondary)" }}
          >
            {header(c)}
          </button>
        ))}
      </div>
      <div className="flex min-h-0 flex-1 gap-3 overflow-auto p-4">
        {lanes.map(([lane, rowIdx]) => (
          <section key={lane} className="flex w-64 shrink-0 flex-col gap-2 rounded-[18px] p-2" style={{ background: "var(--bg-panel)" }}>
            <h3 className="m-0 flex items-center justify-between px-2 pt-1 text-[12px] font-semibold" style={{ color: "var(--ink-primary)" }}>
              <span className="truncate">{lane}</span>
              <span className="tp-tabular font-normal" style={{ color: "var(--ink-tertiary)" }}>{rowIdx.length}</span>
            </h3>
            {rowIdx.slice(0, 300).map((r) => (
              <article key={r} className="rounded-[12px] p-3 text-[12px]" style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}>
                <p className="m-0 font-medium" style={{ color: "var(--ink-primary)" }}>{engine.display(tab.id, r, groupCol === 0 ? 1 : 0) || `第 ${r + 1} 行`}</p>
                {!readOnly ? (
                  <select
                    aria-label="移动到"
                    value={lane}
                    onChange={(e) => onMove(r, groupCol, e.target.value === "未分组" ? "" : e.target.value)}
                    className="mt-2 h-7 w-full rounded-[7px] px-1 text-[11.5px]"
                    style={{ background: "var(--bg-subtle)", color: "var(--ink-secondary)", border: "none" }}
                  >
                    {lanes.map(([l]) => (
                      <option key={l} value={l}>{l}</option>
                    ))}
                  </select>
                ) : null}
              </article>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
