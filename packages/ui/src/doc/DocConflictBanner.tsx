/**
 * Shown while an external update (bot / remote peer) conflicts with unsaved local edits. Autosave is paused until
 * one of the choices is taken; the remote side of each conflicting block is previewed so nothing is hidden.
 */
import type { MergeConflict } from "./markdown/merge";
import type { ConflictChoice } from "./useDocEngine";

const PREVIEW_MAX = 160;
const clip = (s: string) => (s.length > PREVIEW_MAX ? `${s.slice(0, PREVIEW_MAX)}…` : s);

export function DocConflictBanner({
  conflicts,
  onResolve,
}: {
  conflicts: readonly MergeConflict[];
  onResolve: (choice: ConflictChoice) => void;
}) {
  return (
    <div className="tp-doc-notice tp-doc-conflict" role="alert" data-doc-external-conflict>
      <div className="tp-doc-conflict-head">
        {conflicts.length} 处与他人或 AI 的修改冲突，已暂停自动保存。你的版本仍在正文中，对方版本如下：
      </div>
      <ul className="tp-doc-conflict-list">
        {conflicts.map((c, i) => (
          <li key={i} className="tp-doc-conflict-item" data-doc-conflict-theirs>
            {clip(c.theirs) || "（对方删除了这一段）"}
          </li>
        ))}
      </ul>
      <div className="tp-doc-conflict-actions">
        <button type="button" className="tp-doc-notice-dismiss" data-conflict-choice="both" onClick={() => onResolve("both")}>
          两者都保留
        </button>
        <button type="button" className="tp-doc-notice-dismiss" data-conflict-choice="mine" onClick={() => onResolve("mine")}>
          保留我的
        </button>
        <button type="button" className="tp-doc-notice-dismiss" data-conflict-choice="theirs" onClick={() => onResolve("theirs")}>
          采用对方
        </button>
      </div>
    </div>
  );
}
