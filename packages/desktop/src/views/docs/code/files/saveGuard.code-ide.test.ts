import { describe, expect, it } from "vitest";
import { HUGE_FILE_CHARS } from "./fileGuards.ts";
import { saveBlockReason } from "./saveGuard.ts";

describe("code-ide save guard (single entry for button + ⌘S)", () => {
  it("allows a normal loaded text tab", () => {
    expect(saveBlockReason({ loading: false, originalContent: "a\n", review: null })).toBeNull();
  });
  it("blocks while loading", () => {
    expect(saveBlockReason({ loading: true, originalContent: "", review: null })?.code).toBe("loading");
  });
  it("blocks binary files: the decoded text would corrupt the raw bytes on a UTF-8 write", () => {
    const r = saveBlockReason({ loading: false, originalContent: "PNG\u0000\u0001", review: null });
    expect(r?.code).toBe("binary");
    expect(r?.message).toContain("二进制");
  });
  it("blocks read-only huge files", () => {
    const r = saveBlockReason({ loading: false, originalContent: "x".repeat(HUGE_FILE_CHARS + 1), review: null });
    expect(r?.code).toBe("read_only");
  });
  it("blocks plain saves while an AI review of this file is open (inline or stale)", () => {
    expect(saveBlockReason({ loading: false, originalContent: "a", review: "inline" })?.code).toBe("review_pending");
    expect(saveBlockReason({ loading: false, originalContent: "a", review: "stale" })?.code).toBe("review_pending");
  });
});
