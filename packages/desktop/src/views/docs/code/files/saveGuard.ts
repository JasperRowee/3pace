import { classifyFileText } from "./fileGuards.ts";

export type SaveBlockCode = "loading" | "binary" | "read_only" | "review_pending";

export interface SaveGuardInput {
  loading: boolean;
  /** Text as loaded from disk: the file profile is decided on it, never on the editable buffer. */
  originalContent: string;
  /** Local AI review currently open on this tab. */
  review: "inline" | "stale" | null;
}

/**
 * Single gate for every plain-save entry (toolbar button, ⌘S). Returns why a save must not run, or null.
 *  - binary: the client only holds decoded text; a UTF-8 write-back would corrupt the raw bytes
 *  - read_only: > 8MB profile
 *  - review_pending: the per-hunk review commit is the only writer (it re-checks disk drift and settles the review)
 */
export function saveBlockReason(input: SaveGuardInput): { code: SaveBlockCode; message: string } | null {
  if (input.loading) return { code: "loading", message: "文件仍在读取" };
  const profile = classifyFileText(input.originalContent);
  if (profile.kind === "binary") return { code: "binary", message: "二进制文件为只读，不能在代码编辑器中保存" };
  if (profile.readOnly) return { code: "read_only", message: "文件超过 8MB，已按只读打开" };
  if (input.review) {
    return {
      code: "review_pending",
      message: input.review === "inline" ? "请先逐块处理 AI 改动，全部决定后会自动写回" : "AI 改动已过期，请先全部接受或回滚后再保存",
    };
  }
  return null;
}
