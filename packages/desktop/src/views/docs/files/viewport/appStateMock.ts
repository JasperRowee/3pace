/**
 * Viewport stand-in for AppStateContext (aliased by file-center-viewport.mjs): a realistic file-center snapshot
 * (folders, docs of every preview kind, a mounted repo) and recorded AI deliveries (`window.__sends`).
 * Nothing here talks to a 3pace server.
 */
import type { DocItem } from "@3pace/shared";
import { EMPTY_SNAPSHOT } from "../../../../state/appTypes";

const theme = new URLSearchParams(window.location.search).get("theme") === "dark" ? "dark" : "light";
const now = Date.UTC(2026, 11, 9, 10);
const doc = (id: string, title: string, over: Record<string, unknown> = {}): DocItem =>
  ({
    id,
    title,
    kind: "doc",
    ownerId: "u_me",
    ownerName: "我",
    ownerNodeId: "node_me",
    projectId: null,
    groupId: null,
    parentId: null,
    visibility: "private",
    grants: [],
    content: "",
    createdBy: "user",
    createdAt: now - 86_400_000,
    updatedAt: now - Number(id.replace(/\D/g, "") || 0) * 3_600_000,
    ...over,
  }) as unknown as DocItem;
const file = (id: string, name: string, mime: string, size: number) =>
  doc(id, name, { kind: "file", fileName: name, fileMime: mime, fileSizeBytes: size, fileUrl: `/api/attachments/att_${id}/${encodeURIComponent(name)}`, fileAttachmentId: `att_${id}` });

const docs: DocItem[] = [
  doc("doc_1", "合同归档（2026 年度供应商与客户框架协议）", { kind: "folder" }),
  doc("doc_2", "财务报表", { kind: "folder" }),
  doc("doc_3", "季度经营复盘 · 超长标题用于验证截断与横向滚动是否正常工作的文档"),
  doc("doc_4", "线下 VA 账本", { kind: "sheet" }),
  doc("doc_5", "产品路线图", { kind: "slide" }),
  file("doc_6", "供应商报价单.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 482_133),
  file("doc_7", "服务协议.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 91_442),
  file("doc_8", "发布会.mp4", "video/mp4", 182_337_000),
  file("doc_9", "server.log", "text/plain", 1_288_000_000),
  file("doc_10", "源码备份.tar.gz", "application/gzip", 22_400_000),
  doc("doc_11", "会议纪要"),
  ...Array.from({ length: 400 }, (_, i) => doc(`doc_${100 + i}`, `批量文档 ${i + 1}`)),
];

const sends: unknown[] = [];
(window as unknown as { __sends: unknown[] }).__sends = sends;

const base: Record<string, unknown> = {
  snapshot: {
    ...EMPTY_SNAPSHOT,
    me: { ...EMPTY_SNAPSHOT.me, id: "u_me", name: "我", irohNodeId: "node_me" },
    docs,
    mountedFolders: [{ id: "m1", name: "3pace", rootPath: "/Users/demo/Code/3pace", addedAt: now }],
    // the explicitly selected docs-AI session must exist (no implicit first-thread fallback)
    bots: [{ ...({} as (typeof EMPTY_SNAPSHOT.bots)[number]), id: "bot_ai", name: "审计 Bot", dmThreadId: "th_ai" }],
  },
  theme,
  docsAiThreadId: "th_ai",
  sendMessage: async (threadId: string, text: string, opts: unknown) => {
    sends.push({ threadId, text, opts });
    return true;
  },
};
const state = new Proxy(base, {
  get: (t, k: string) => (k in t ? t[k] : () => Promise.resolve(undefined)),
});

export function useAppState() {
  return state;
}
export function AppStateProvider({ children }: { children: unknown }) {
  return children;
}
