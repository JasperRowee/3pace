/**
 * Board review / annotation routes. The caller identity is decided by the server (loopback user / pair token /
 * MCP session) and every write is ACL-checked there; a denial comes back as an approval card, never a silent 403.
 */
const API_ORIGIN = typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

export type BoardDecisionResult =
  | { ok: true; applied: string[]; stale: string[] }
  | { ok: false; code: string; message: string; needsApproval: boolean };

export async function decideBoardReview(docId: string, reviewId: string, decision: "accept" | "reject", hunkIds?: string[]): Promise<BoardDecisionResult> {
  try {
    const res = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(docId)}/board/reviews/${encodeURIComponent(reviewId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // explicit scope: a hunk list, or the whole proposal — the server refuses anything implicit
      body: JSON.stringify(hunkIds ? { decision, hunkIds } : { decision, scope: "all" }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; applied?: string[]; stale?: string[]; code?: string; message?: string; error?: string };
    if (res.ok && data.ok) return { ok: true, applied: data.applied ?? [], stale: data.stale ?? [] };
    const code = data.code ?? `HTTP_${res.status}`;
    const needsApproval = code === "FORBIDDEN_NEEDS_APPROVAL";
    return { ok: false, code, needsApproval, message: needsApproval ? "需要所有者审批，已发送审批卡" : (data.message ?? data.error ?? "操作失败") };
  } catch {
    return { ok: false, code: "NETWORK", needsApproval: false, message: "连不上本机服务" };
  }
}
